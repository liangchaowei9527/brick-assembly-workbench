import json
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path

from fastapi.testclient import TestClient
from pypdf import PdfWriter
from workshop.main import create_app

ROOT = Path(__file__).resolve().parents[1]
PROJECT_ID = "TEST-M4"
URL = f"/api/projects/{PROJECT_ID}"


def headers(role, key="request-00000000", revision=0, version=1):
    return {
        "Authorization": f"Bearer {'a' * 32}{role}",
        "Idempotency-Key": key,
        "If-Match": str(revision),
        "X-Project-Version": str(version),
    }


def demo_archive():
    fixtures = ROOT / "src" / "pilot" / "fixtures"
    model = json.loads((fixtures / "mini-display.json").read_text(encoding="utf-8"))
    catalog = json.loads((fixtures / "demo-catalog.json").read_text(encoding="utf-8"))
    current = {
        "number": 1, "steps": [
            [part["id"] for part in model["parts"] if part["y"] == y]
            for y in sorted({part["y"] for part in model["parts"]})
        ], "catalog": catalog, "reviews": [],
    }
    return {"format": "brick-pilot-backup", "schemaVersion": 1, "library": {"projects": [{
        "id": PROJECT_ID, "kind": "demo", "model": model, "versions": [current],
    }]}}


def demo_pdf(archive):
    writer = PdfWriter()
    writer.add_blank_page(width=595, height=842)
    name = archive["library"]["projects"][0]["model"]["name"]
    writer.add_metadata({"/Title": f"{name} · {PROJECT_ID}-V001", "/Subject": "试拼稿"})
    data = BytesIO()
    writer.write(data)
    return data.getvalue()


def test_shared_projects_restart_roles_revision_and_retry(tmp_path, monkeypatch):
    accounts = [
        {"name": role, "token": "a" * 32 + role, "role": role, "projects": ["*"]}
        for role in ["design", "review", "publish"]
    ]
    accounts.append({"name": "outsider", "token": "a" * 32 + "outsider", "role": "review", "projects": ["OTHER"]})
    monkeypatch.setenv("BRICK_PROJECT_ACCESS", json.dumps(accounts))
    path = tmp_path / "projects.sqlite3"
    with TestClient(create_app(project_path=path)) as client:
        assert client.get("/api/projects").status_code == 401
        assert client.put(URL, json=demo_archive(), headers=headers("review")).status_code == 403
        created = client.put(URL, json=demo_archive(), headers=headers("design"))
        assert created.status_code == 201, created.text
        assert created.json()["revision"] == 1
        assert client.get(URL, headers=headers("outsider")).status_code == 404
        assert client.get("/api/projects", headers=headers("review")).json()["projects"][0]["id"] == PROJECT_ID
        assert client.get(URL + "/versions/1", headers=headers("review")).status_code == 200
        assert client.post(URL + "/publish", headers=headers("publish", revision=1)).status_code == 409
        assert client.put(URL, json=demo_archive(), headers=headers("design")).json()["revision"] == 1

        proposal = demo_archive()
        forged = demo_archive()
        forged["library"]["projects"][0]["versions"][0]["publishedAt"] = "2026-12-09T11:00:00Z"
        rejected = client.put(URL, json=forged, headers=headers("design", "forged-request", 1))
        assert rejected.status_code == 422, rejected.text
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda index: client.put(
                URL, json=proposal, headers=headers("design", f"edit-request-{index}", 1),
            ), range(2)))
        assert sorted(result.status_code for result in results) == [200, 409]
        assert client.post(URL + "/exports/pdf", content=b"%PDF-1.7\n%%EOF", headers=headers("review", "review-export", 2)).status_code == 403
        assert client.post(URL + "/exports/pdf", content=b"%PDF-1.7\n%%EOF", headers=headers("design", "invalid-pdf", 2)).status_code == 422
        contents = demo_pdf(proposal)
        pdf = client.post(URL + "/exports/pdf", content=contents, headers=headers("design", "export-pdf", 2))
        assert pdf.status_code == 200, pdf.text
        assert client.post(URL + "/reviews", json={}, headers=headers("review", "stale-review", 3, 2)).status_code == 409
        assert client.get(URL + "/versions/1/files/pdf", headers=headers("review")).content == contents
        assert client.get(URL + "/versions/1/files", headers=headers("review")).json() == {"published": False}
        review = {"reviewer": "untrusted name", "outcome": "pass", "date": "2020-01-01", "notes": "", "confirmedIds": []}
        assert client.post(URL + "/reviews", json=review, headers=headers("design", "forged-review", 3)).status_code == 403
        review_headers = headers("review", "first-review", 3)
        for _ in range(2):
            saved = client.post(URL + "/reviews", json=review, headers=review_headers)
            assert saved.status_code == 200, saved.text
            version = saved.json()["archive"]["library"]["projects"][0]["versions"][0]
            assert len(version["reviews"]) == 1 and version["reviews"][0]["reviewer"] == "review"
        assert client.post(URL + "/publish", headers=headers("publish", "stale-publish", 3)).status_code == 409
        assert client.post(URL + "/publish", headers=headers("publish", "needs-bom", 4)).status_code == 409

    with TestClient(create_app(project_path=path)) as restarted:
        assert restarted.get(URL, headers=headers("review")).json()["revision"] == 4
        assert restarted.delete(URL, headers=headers("design", "archive-project", 4)).status_code == 200
        assert restarted.get(URL, headers=headers("review")).status_code == 404
