"""Project-scoped synchronization and immutable version artifacts."""

import hashlib
import json
import logging
import re
import secrets
import sqlite3
import subprocess
from contextlib import closing, contextmanager
from datetime import datetime
from io import BytesIO
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, TypeAdapter, ValidationError
from pypdf import PdfReader
from pypdf.errors import PyPdfError
from starlette.concurrency import run_in_threadpool

LOGGER = logging.getLogger("uvicorn.error")
PROJECT_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
REQUEST_KEY = re.compile(r"[A-Za-z0-9_-]{8,100}")
TOKEN = re.compile(r"[A-Za-z0-9_-]{32,200}")
MAX_ARCHIVE = 64 * 1024 * 1024
MAX_ARTIFACT = 96 * 1024 * 1024
RULES = Path(__file__).resolve().parents[1] / "dist-sync" / "project-sync.js"
Kind = Literal["pdf", "csv"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, version INTEGER NOT NULL,
    revision INTEGER NOT NULL, archive TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS projects_by_update ON projects(archived, updated_at DESC, id);
CREATE TABLE IF NOT EXISTS project_files (
    project_id TEXT NOT NULL REFERENCES projects(id),
    version INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('pdf','csv')), content BLOB NOT NULL,
    PRIMARY KEY(project_id, version, kind)
);
CREATE TABLE IF NOT EXISTS project_requests (
    project_id TEXT NOT NULL REFERENCES projects(id), actor TEXT NOT NULL,
    request_key TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(project_id, actor, request_key)
);
"""


class Account(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    token: str = Field(min_length=32, max_length=200)
    role: Literal["design", "review", "publish"]
    projects: list[str] = Field(min_length=1)


def unavailable():
    return HTTPException(503, "共享项目服务暂时不可用，请保留本地草稿后重试。")


def rules(payload: dict[str, Any]) -> dict[str, Any]:
    try:
        result = subprocess.run(
            ["node", str(RULES)], input=json.dumps(payload, ensure_ascii=False).encode(),
            capture_output=True, check=True, timeout=20,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        data: dict[str, Any] = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        LOGGER.warning("Project validation unavailable: %s", type(exc).__name__)
        raise unavailable() from exc
    if "error" in data:
        raise HTTPException(422, data["error"])
    return data


def draft_pdf_title(body: bytes) -> str:
    try:
        if not body.startswith(b"%PDF-") or not body.rstrip().endswith(b"%%EOF"):
            raise ValueError
        document = PdfReader(BytesIO(body), strict=True)
        metadata = document.metadata
        if document.is_encrypted or not metadata or metadata["/Subject"] != "试拼稿" or not metadata.title or len(document.pages) < 1:
            raise ValueError
        return metadata.title
    except (ValueError, PyPdfError, KeyError, RecursionError, TypeError) as exc:
        raise HTTPException(422, "请上传工作台导出的完整试拼稿 PDF。") from exc


class ProjectStore:
    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def connect(self):
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with closing(sqlite3.connect(self.path, timeout=8)) as connection, connection:
                connection.row_factory = sqlite3.Row
                connection.execute("PRAGMA busy_timeout=8000")
                connection.execute("PRAGMA journal_mode=WAL")
                connection.execute("PRAGMA foreign_keys=ON")
                connection.executescript(SCHEMA)
                yield connection
        except (OSError, sqlite3.Error) as exc:
            LOGGER.warning("Project database unavailable: %s", type(exc).__name__)
            raise unavailable() from exc

    @staticmethod
    def active(connection: sqlite3.Connection, project_id: str):
        project = connection.execute("SELECT * FROM projects WHERE id = ? AND archived = 0", (project_id,)).fetchone()
        if project is None:
            raise HTTPException(404, "找不到共享项目。")
        return project

    @staticmethod
    def detail(row: sqlite3.Row) -> dict[str, Any]:
        return {"id": row["id"], "revision": row["revision"], "archive": json.loads(row["archive"])}

    def list(self, account: Account):
        with self.connect() as connection:
            rows = connection.execute(
                "SELECT id, name, version, revision, updated_at FROM projects WHERE archived = 0 ORDER BY updated_at DESC, id"
            )
            return [dict(row) for row in rows if "*" in account.projects or row["id"] in account.projects]

    def get(self, project_id: str):
        with self.connect() as connection:
            return self.detail(self.active(connection, project_id))

    def file(self, project_id: str, version: int, kind: Kind):
        with self.connect() as connection:
            self.active(connection, project_id)
            row = connection.execute(
                "SELECT content FROM project_files WHERE project_id = ? AND version = ? AND kind = ?",
                (project_id, version, kind),
            ).fetchone()
            if row is None:
                raise HTTPException(404, "这个版本尚无共享的试拼文件。")
            return row["content"]

    def has_publication(self, project_id: str, version: int):
        with self.connect() as connection:
            row = self.active(connection, project_id)
            versions = json.loads(row["archive"])["library"]["projects"][0]["versions"]
            snapshot = next((item for item in versions if item["number"] == version), None)
            if snapshot is None:
                raise HTTPException(404, "找不到指定的项目版本。")
            count = connection.execute(
                "SELECT count(*) FROM project_files WHERE project_id = ? AND version = ?", (project_id, version),
            ).fetchone()[0]
            return bool(snapshot.get("publishedAt") and count == 2)

    def write(self, project_id: str, actor: Account, action: str, key: str, expected: int, version: int,
              body: bytes, kind: Kind | None = None):
        fingerprint = hashlib.sha256(f"{action}:{expected}:{version}:{kind}:".encode())
        fingerprint.update(body)
        digest = fingerprint.hexdigest()
        actor_key = hashlib.sha256(actor.token.encode()).hexdigest()
        pdf_title = draft_pdf_title(body) if kind == "pdf" else None
        now = datetime.now().astimezone().isoformat()
        with self.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
            replay = connection.execute(
                "SELECT digest FROM project_requests WHERE project_id = ? AND actor = ? AND request_key = ?",
                (project_id, actor_key, key),
            ).fetchone()
            if replay is not None:
                if replay["digest"] != digest:
                    raise HTTPException(409, "请求编号已用于不同的操作。")
                return self.detail(row), False
            if row is not None and row["archived"]:
                raise HTTPException(404, "共享项目已归档。")
            if (row["revision"] if row else 0) != expected or (row and row["version"] != version):
                raise HTTPException(409, "共享项目已更新，请刷新或保留本地副本。")
            if row is None and action != "edit":
                raise HTTPException(404, "找不到共享项目。")
            if action == "archive":
                connection.execute("UPDATE projects SET archived = 1, revision = revision + 1 WHERE id = ?", (project_id,))
            else:
                files = {item["kind"] for item in connection.execute(
                    "SELECT kind FROM project_files WHERE project_id = ? AND version = ?", (project_id, version),
                )}
                if (action in {"review", "publish"} and "pdf" not in files) or (action == "publish" and "csv" not in files):
                    raise HTTPException(409, "当前版本需要先保存试拼稿 PDF 和 BOM。")
                if kind and kind in files:
                    raise HTTPException(409, "当前版本的该文件已存在，请下载已保存的文件。")
                result = rules({
                    "id": project_id, "action": "create" if row is None else action,
                    "version": version, "now": now, "reviewer": actor.name, "kind": kind,
                    "previous": json.loads(row["archive"]) if row else None,
                    "incoming": json_body(body) if action == "edit" else None,
                    "review": json_body(body) if action == "review" else None,
                })
                archive = json.dumps(result["archive"], ensure_ascii=False, separators=(",", ":"))
                if len(archive.encode()) > MAX_ARCHIVE:
                    raise HTTPException(413, "共享项目存档超过 64 MiB。")
                if row is None:
                    connection.execute(
                        "INSERT INTO projects (id, name, version, revision, archive, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
                        (project_id, result["name"], result["version"], archive, now),
                    )
                else:
                    changed = connection.execute(
                        "UPDATE projects SET name = ?, version = ?, revision = revision + 1, archive = ?, updated_at = ?"
                        " WHERE id = ? AND revision = ?",
                        (result["name"], result["version"], archive, now, project_id, expected),
                    )
                    if changed.rowcount != 1:
                        raise HTTPException(409, "共享项目已更新。")
                if kind:
                    if kind == "csv" and body != result["csv"].encode():
                        raise HTTPException(422, "BOM 内容与当前版本不一致。")
                    if kind == "pdf" and pdf_title != f"{result['name']} · {project_id}-V{version:03}":
                        raise HTTPException(422, "PDF 标题的项目或版本编号与当前版本不一致。")
                    connection.execute("INSERT INTO project_files VALUES (?, ?, ?, ?)", (project_id, version, kind, body))
            connection.execute("INSERT INTO project_requests VALUES (?, ?, ?, ?)", (project_id, actor_key, key, digest))
            return self.detail(connection.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()), row is None


def json_body(data: bytes):
    try:
        return json.loads(data)
    except (ValueError, UnicodeError) as exc:
        raise HTTPException(422, "项目请求需要有效的 JSON。") from exc


async def read_body(request: Request, limit: int) -> bytes:
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > limit:
            raise HTTPException(413, "共享项目或试拼文件超过允许大小。")
        body.extend(chunk)
    return bytes(body)


def projects_router(path: Path, access: str) -> APIRouter:
    store = ProjectStore(path)
    accounts: list[Account] = []
    try:
        accounts = TypeAdapter(list[Account]).validate_json(access or "[]")
        if len({account.token for account in accounts}) != len(accounts) or any(
            not TOKEN.fullmatch(account.token) for account in accounts
        ):
            raise ValueError("invalid project accounts")
    except (ValidationError, ValueError):
        LOGGER.warning("BRICK_PROJECT_ACCESS is invalid. Project sync is disabled.")
        accounts = []
    router = APIRouter(prefix="/api/projects")

    def authorize(request: Request, project_id: str | None = None, role: str | None = None) -> Account:
        if not accounts:
            raise HTTPException(503, "服务器尚未配置共享项目权限。")
        scheme, _, supplied = request.headers.get("authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not TOKEN.fullmatch(supplied):
            raise HTTPException(401, "请输入有效的项目访问密钥。")
        account = next((item for item in accounts if secrets.compare_digest(supplied, item.token)), None)
        if account is None:
            raise HTTPException(401, "项目访问密钥无效。")
        if project_id is not None and (not PROJECT_ID.fullmatch(project_id)
                                       or "*" not in account.projects and project_id not in account.projects):
            raise HTTPException(404, "找不到共享项目。")
        if role is not None and account.role != role:
            raise HTTPException(403, "当前账号没有此操作的权限。")
        return account

    async def mutate(request: Request, project_id: str, role: str, action: str, *, kind: Kind | None = None):
        account = authorize(request, project_id, role)
        key = request.headers.get("idempotency-key", "")
        revision = request.headers.get("if-match", "")
        version = request.headers.get("x-project-version", "")
        if not REQUEST_KEY.fullmatch(key) or not re.fullmatch(r"[0-9]{1,15}", revision) or not re.fullmatch(r"[1-9][0-9]{0,14}", version):
            raise HTTPException(428, "写入共享项目需要预期修订号、业务版本和请求编号。")
        limit = MAX_ARTIFACT if kind == "pdf" else MAX_ARCHIVE if action in {"edit", "export"} else 512 * 1024
        body = await read_body(request, limit)
        result, created = await run_in_threadpool(store.write, project_id, account, action, key, int(revision), int(version), body, kind)
        return JSONResponse(result, status_code=201 if created else 200, headers={"Cache-Control": "no-store"})

    @router.get("")
    def list_projects(request: Request, response: Response):
        account = authorize(request)
        response.headers["Cache-Control"] = "no-store"
        return {"role": account.role, "name": account.name, "projects": store.list(account)}

    @router.get("/{project_id}")
    def get_project(project_id: str, request: Request, response: Response):
        authorize(request, project_id)
        response.headers["Cache-Control"] = "no-store"
        return store.get(project_id)

    @router.get("/{project_id}/versions/{version}")
    def get_version(project_id: str, version: int, request: Request, response: Response):
        authorize(request, project_id)
        response.headers["Cache-Control"] = "no-store"
        detail = store.get(project_id)
        library = detail["archive"]["library"]
        project = library["projects"][0]
        snapshot = next((item for item in project["versions"] if item["number"] == version), None)
        if snapshot is None:
            raise HTTPException(404, "找不到指定的项目版本。")
        project["versions"] = [snapshot]
        project.pop("checkpoints", None)
        model_ids = {project["modelRef"], snapshot.get("modelRef")}
        library["pool"]["models"] = {key: value for key, value in library["pool"]["models"].items() if key in model_ids}
        library["pool"]["catalogs"] = {snapshot["catalogRef"]: library["pool"]["catalogs"][snapshot["catalogRef"]]}
        return detail

    @router.get("/{project_id}/versions/{version}/files/{kind}")
    def get_file(project_id: str, version: int, kind: Kind, request: Request):
        authorize(request, project_id)
        media = "application/pdf" if kind == "pdf" else "text/csv; charset=utf-8"
        return Response(store.file(project_id, version, kind), media_type=media, headers={
            "Content-Disposition": f'attachment; filename="{project_id}-V{version:03}.{kind}"',
            "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
        })

    @router.get("/{project_id}/versions/{version}/files")
    def publication(project_id: str, version: int, request: Request, response: Response):
        authorize(request, project_id)
        response.headers["Cache-Control"] = "no-store"
        return {"published": store.has_publication(project_id, version)}

    @router.put("/{project_id}")
    async def save_project(project_id: str, request: Request):
        return await mutate(request, project_id, "design", "edit")

    @router.post("/{project_id}/exports/{kind}")
    async def export_file(project_id: str, kind: Kind, request: Request):
        return await mutate(request, project_id, "design", "export", kind=kind)

    @router.post("/{project_id}/reviews")
    async def review(project_id: str, request: Request):
        return await mutate(request, project_id, "review", "review")

    @router.post("/{project_id}/publish")
    async def publish_project(project_id: str, request: Request):
        return await mutate(request, project_id, "publish", "publish")

    @router.delete("/{project_id}")
    async def archive(project_id: str, request: Request):
        return await mutate(request, project_id, "design", "archive")

    return router
