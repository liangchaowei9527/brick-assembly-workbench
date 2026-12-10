"""FastAPI entry point for local photo generation."""

import logging
import os
from pathlib import Path
from time import perf_counter
from typing import Annotated

import httpx
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi import Path as PathParam
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from python_multipart.exceptions import MultipartParseError
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.requests import ClientDisconnect

from .bricks import Assembly
from .history import HistoryPage, HistoryUnavailable, PhotoHistory
from .projects import projects_router
from .vision import (
    MAX_IMAGE_BYTES,
    WorkshopError,
    generate_draft,
    image_too_large,
    invalid_image,
    normalize_image,
)

logger = logging.getLogger("uvicorn.error")
MAX_BODY_BYTES = MAX_IMAGE_BYTES + 64 * 1024
ROOT = Path(__file__).resolve().parents[1]
DEFAULT_HISTORY_DB = ROOT / ".local-data" / "photo-history.sqlite3"
DEFAULT_PROJECT_DB = ROOT / ".local-data" / "projects.sqlite3"
HistoryId = Annotated[int, PathParam(ge=1, le=2**63 - 1)]


class MemoryFormParser(MultiPartParser):
    # Stay in RAM even for the final multipart chunk containing an oversized photo.
    spool_max_size = MAX_BODY_BYTES
    max_file_size = MAX_BODY_BYTES  # Starlette 0.41 uses this name for the spool threshold.


async def photo_from_request(request: Request) -> bytes:
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "multipart/form-data":
        raise invalid_image()

    async def limited_stream():
        received = 0
        try:
            async for chunk in request.stream():
                received += len(chunk)
                if received > MAX_BODY_BYTES:
                    # The parser closes its active upload buffers on MultiPartException.
                    raise MultiPartException("body_limit")
                yield chunk
        except ClientDisconnect as exc:
            raise MultiPartException("client_disconnected") from exc

    try:
        data = await MemoryFormParser(request.headers, limited_stream(), max_files=1, max_fields=0).parse()
    except MultiPartException as exc:
        if exc.message == "body_limit":
            raise image_too_large() from exc
        raise invalid_image() from exc
    except (MultipartParseError, ValueError) as exc:
        raise invalid_image() from exc
    try:
        photo = data.get("image")
        if not isinstance(photo, UploadFile):
            raise invalid_image()
        if photo.size is not None and photo.size > MAX_IMAGE_BYTES:
            raise image_too_large()
        return await photo.read(MAX_IMAGE_BYTES + 1)
    finally:
        await data.close()


def create_app(transport: httpx.AsyncBaseTransport | None = None, *, history_path: Path | None = None,
               project_path: Path | None = None) -> FastAPI:
    app = FastAPI(title="积木 3D 搭建助手", version="0.1.0")
    history = PhotoHistory(history_path or Path(os.getenv("PHOTO_HISTORY_DB") or DEFAULT_HISTORY_DB))
    app.include_router(projects_router(project_path or Path(os.getenv("BRICK_PROJECT_DB") or DEFAULT_PROJECT_DB),
                                       os.getenv("BRICK_PROJECT_ACCESS", "")))
    request_body = {"required": True, "content": {"multipart/form-data": {"schema": {
        "type": "object", "required": ["image"],
        "properties": {"image": {"type": "string", "format": "binary"}},
    }}}}

    @app.exception_handler(HistoryUnavailable)
    async def history_unavailable(_request: Request, exc: HistoryUnavailable):
        logger.warning("Photo history database unavailable: %s", exc.__cause__)
        return JSONResponse(status_code=503, content={
            "code": "history_unavailable", "message": "本地历史记录暂时无法读取或写入。",
        })

    @app.get("/api/history", response_model=HistoryPage)
    def list_history(limit: Annotated[int, Query(ge=1, le=100)] = 20,
                     offset: Annotated[int, Query(ge=0, le=1_000_000_000)] = 0):
        return history.list(limit, offset)

    @app.get("/api/history/{record_id}", response_model=Assembly)
    def open_history(record_id: HistoryId):
        record = history.get(record_id)
        if record is None:
            raise HTTPException(status_code=404, detail="找不到这条历史记录。")
        return record

    @app.delete("/api/history/{record_id}", status_code=204)
    def delete_history(record_id: HistoryId):
        if not history.delete(record_id):
            raise HTTPException(status_code=404, detail="找不到这条历史记录。")
        return Response(status_code=204)

    @app.post("/api/generate", response_model=Assembly, openapi_extra={"requestBody": request_body})
    async def generate(request: Request, response: Response, allow_flat: bool = False, upright: bool = False):
        started = perf_counter()
        try:
            photo = await photo_from_request(request)
            jpeg = await run_in_threadpool(normalize_image, photo)
            result = await generate_draft(jpeg, transport, allow_flat=allow_flat, upright=upright)
        except WorkshopError as exc:
            logger.info("generate status=%s code=%s elapsed_ms=%.0f", exc.status, exc.code,
                        (perf_counter() - started) * 1000)
            return JSONResponse(status_code=exc.status, content={"code": exc.code, "message": exc.message})
        try:
            await run_in_threadpool(history.save, result)
        except HistoryUnavailable as exc:
            logger.warning("Generated assembly could not be saved to photo history: %s", exc.__cause__)
            response.headers["X-Photo-History"] = "unavailable"
        logger.info("generate status=200 elapsed_ms=%.0f", (perf_counter() - started) * 1000)
        return result

    if (ROOT / "dist" / "index.html").is_file():
        app.mount("/", StaticFiles(directory=ROOT / "dist", html=True), name="workbench")
    return app


app = create_app()
