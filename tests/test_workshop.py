import base64
import json
from collections import Counter
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
from pydantic import ValidationError

PHOTO_FIXTURES = Path(__file__).parent / "fixtures" / "photos"


def grid(*columns):
    result = [[""] * 8 for _ in range(8)]
    for x, z, value in columns:
        result[z][x] = value
    return {"status": "ok", "name": "测试模型", "columns": result}


@pytest.mark.parametrize("payload", [
    grid(), grid((0, 0, "Z")), grid((0, 0, "R" * 7)),
    grid((0, 0, "R R")), {**grid((0, 0, "R")), "columns": [["R"]]},
    {**grid((0, 0, "R")), "extra": True},
])
def test_invalid_sketches_are_rejected(payload):
    from workshop.bricks import sketch_adapter

    with pytest.raises(ValidationError):
        sketch_adapter.validate_python(payload)


def test_greedy_merges_and_orientation():
    from workshop.bricks import assemble, sketch_adapter

    payload = grid((0, 0, "R"), (1, 0, "R"), (0, 1, "R"), (1, 1, "R"),
                   (2, 0, "B"), (2, 1, "B"), (4, 0, "Y"), (5, 0, "Y"),
                   (6, 0, "W"))
    result = assemble(sketch_adapter.validate_python(payload))
    assert [(p.type, p.color, p.rotation) for p in result.parts] == [
        ("baseplate", "S", 0), ("2x2", "R", 0), ("1x2", "B", 90),
        ("1x2", "Y", 0), ("1x1", "W", 0),
    ]


def test_layers_support_step_chunks_and_inventory():
    from workshop.bricks import assemble, footprint, sketch_adapter

    payload = grid(*[(x, z, ("R" if (x + z) % 2 else "Y") + ("B" if z < 2 else ""))
                     for z in range(8) for x in range(8)])
    sketch = sketch_adapter.validate_python(payload)
    result = assemble(sketch)
    assert result == assemble(sketch)
    assert result.steps[0].partIds == [result.parts[0].id]
    assert [s.index for s in result.steps] == list(range(len(result.steps)))
    assert Counter(pid for step in result.steps for pid in step.partIds) == Counter(
        p.id for p in result.parts
    )
    assert Counter({(row.type, row.color): row.quantity for row in result.billOfMaterials}) == (
        Counter((p.type, p.color) for p in result.parts)
    )
    part_by_id = {part.id: part for part in result.parts}
    covered = {}
    for step in result.steps[1:]:
        assert 1 <= len(step.partIds) <= 6
        assert len({part_by_id[pid].y for pid in step.partIds}) == 1
        for pid in step.partIds:
            part = part_by_id[pid]
            for x, y, z in footprint(part):
                assert (x, y, z) not in covered
                assert y == 0 or (x, y - 1, z) in covered
                covered[x, y, z] = part.color
    assert covered == {(x, y, z): color for z, row in enumerate(sketch.columns)
                       for x, column in enumerate(row) for y, color in enumerate(column)}


@pytest.mark.parametrize("duplicate", [False, True])
def test_assembly_check_rejects_missing_support_and_overlap(duplicate):
    from workshop.bricks import Part, assemble, sketch_adapter, validate_coverage

    result = assemble(sketch_adapter.validate_python(grid((0, 0, "R"))))
    base, brick = result.parts
    if duplicate:
        parts = [base, brick, brick.model_copy(update={"id": "duplicate"})]
        expected = {(0, 0, 0): "R"}
    else:
        parts = [base, Part(id="floating", type="1x1", color="R", x=0, y=1, z=0)]
        expected = {(0, 1, 0): "R"}
    with pytest.raises(ValueError, match="overlap" if duplicate else "unsupported"):
        validate_coverage(parts, expected)


def test_packaged_samples_use_the_same_assembler():
    from workshop.sample_models import generate_samples

    fixtures = Path(__file__).resolve().parents[1] / "src" / "samples.json"
    packaged = json.loads(fixtures.read_text(encoding="utf-8"))
    assert [model["name"] for model in packaged] == ["小屋", "小鸭", "机器人"]
    assert packaged == [assembly.model_dump() for assembly in generate_samples()]


def photo():
    buffer = BytesIO()
    image = Image.new("RGB", (1200, 600), "red")
    exif = image.getexif()
    exif[274] = 6
    image.save(buffer, "JPEG", exif=exif)
    return buffer.getvalue()


@pytest.fixture
def app_factory(monkeypatch, tmp_path):
    from workshop.main import create_app

    monkeypatch.setenv("LOCAL_API_URL", "http://127.0.0.1:11434")
    monkeypatch.setenv("LOCAL_API_PROVIDER", "ollama")
    monkeypatch.setenv("LOCAL_VISION_MODEL", "sample-vision")
    monkeypatch.setenv("LOCAL_API_TIMEOUT_SECONDS", "5")
    monkeypatch.delenv("LOCAL_API_KEY", raising=False)
    def build_client(handler, *, history_path=tmp_path / "history.sqlite3"):
        return TestClient(create_app(httpx.MockTransport(handler), history_path=history_path))

    return build_client


@pytest.mark.parametrize("provider", ["ollama", "openai"])
def test_image_round_trip(app_factory, monkeypatch, provider):
    monkeypatch.setenv("LOCAL_API_PROVIDER", provider)
    monkeypatch.setenv("LOCAL_API_KEY", "test-token")
    if provider == "openai":
        monkeypatch.setenv("LOCAL_API_URL", "http://127.0.0.1:1234/v1")

    def inference(request):
        assert request.headers["Authorization"] == "Bearer test-token"
        payload = json.loads(request.content)
        assert payload["model"] == "sample-vision"
        assert payload["stream"] is False
        message = payload["messages"][0]
        result = {"content": json.dumps(grid((1, 2, "RG")))}
        if provider == "ollama":
            assert request.url.path == "/api/chat"
            assert isinstance(payload["format"], dict)
            image_data = message["images"][0]
            response = {"message": result}
        else:
            assert request.url.path == "/v1/chat/completions"
            prefix, image_data = message["content"][1]["image_url"]["url"].split(",", 1)
            assert prefix == "data:image/jpeg;base64"
            response = {"choices": [{"message": result}]}
        with Image.open(BytesIO(base64.b64decode(image_data))) as image:
            assert image.size == (512, 1024)
            assert image.format == "JPEG"
        return httpx.Response(200, json=response)

    response = app_factory(inference).post("/api/generate", files={"image": ("test.jpg", photo())})
    assert response.status_code == 200
    result = response.json()
    assert result["source"] == "ai"
    assert len(result["parts"]) == len(result["steps"]) == 3


def test_invalid_and_oversized_uploads(app_factory):
    client = app_factory(lambda _: pytest.fail("Invalid uploads must not reach inference"))
    assert client.post("/api/generate").status_code == 400
    invalid = client.post("/api/generate", files={"image": ("bad.png", b"bad")})
    assert invalid.status_code == 400
    assert invalid.json()["code"] == "invalid_image"
    large = client.post("/api/generate", files={"image": ("large.png", b"0" * (8 * 1024**2 + 1))})
    assert large.status_code == 413


@pytest.mark.parametrize(("mode", "status", "code"), [
    ("missing", 503, "model_missing"), ("offline", 503, "model_unreachable"),
    ("timeout", 504, "model_timeout"), ("redirect", 503, "model_unavailable"),
    ("unsupported", 422, "unsupported_subject"), ("invalid", 502, "invalid_model_response"),
    ("no-outline", 422, "outline_unavailable"),
])
def test_model_error_codes(app_factory, mode, status, code):
    def inference(request):
        if mode == "missing":
            return httpx.Response(404, json={"error": "model not found"})
        if mode == "offline":
            raise httpx.ConnectError("offline", request=request)
        if mode == "timeout":
            raise httpx.ReadTimeout("slow", request=request)
        if mode == "redirect":
            return httpx.Response(307, headers={"Location": "https://example.com/"})
        if mode == "unsupported":
            result = {"status": "unsupported", "reason": "请补拍"}
        elif mode == "invalid":
            result = {**grid(), "columns": [["R"]]}
        else:
            result = grid()
        return httpx.Response(200, json={"message": {"content": json.dumps(result)}})

    response = app_factory(inference).post("/api/generate", files={"image": ("test.jpg", photo())})
    assert response.status_code == status
    assert response.json()["code"] == code


@pytest.mark.parametrize(("filename", "name", "colors"), [
    ("lego-heart-photo.jpg", "积木爱心", {"B", "W"}),
    ("mini-display.png", "迷你展台", {"B", "R", "Y"}),
])
def test_empty_model_grid_recovers_the_visible_photo_outline(app_factory, filename, name, colors):
    from workshop.bricks import Part, footprint

    path = PHOTO_FIXTURES / filename
    empty = {**grid(), "name": name}
    result = {"message": {"content": json.dumps(empty)}}
    with app_factory(lambda _: httpx.Response(200, json=result)) as client:
        image = {"image": (path.name, path.read_bytes())}
        refused = client.post("/api/generate", files=image)
        assert refused.status_code == 422
        assert refused.json()["code"] == "flat_outline_available"
        assert client.get("/api/history").json()["items"] == []
        generated = client.post("/api/generate", params={"allow_flat": "true"}, files=image)
        assert generated.status_code == 200
        model = generated.json()
        assert model["name"] == f"{name}（轮廓平铺）"
        bricks = [Part.model_validate(part) for part in model["parts"] if part["type"] != "baseplate"]
        assert {brick.y for brick in bricks} == {0}
        assert colors <= {brick.color for brick in bricks}
        if name == "积木爱心":
            cells = {cell for brick in bricks for cell in footprint(brick)}
            back = max(z for _, _, z in cells)
            front = min(z for _, _, z in cells)
            assert (1, 0, back) in cells and (6, 0, back) in cells and (3, 0, back) not in cells
            assert {x for x, _, z in cells if z == front} == {3, 4}
        record, = client.get("/api/history").json()["items"]
        assert client.get(f"/api/history/{record['id']}").json() == model


def test_other_invalid_grid_is_not_replaced_with_a_photo_outline(app_factory):
    path = PHOTO_FIXTURES / "lego-heart-photo.jpg"
    malformed = {**grid(), "name": ""}
    result = {"message": {"content": json.dumps(malformed)}}
    with app_factory(lambda _: httpx.Response(200, json=result)) as client:
        generated = client.post("/api/generate", files={"image": (path.name, path.read_bytes())})
        assert generated.status_code == 502
        assert client.get("/api/history").json()["items"] == []


@pytest.mark.parametrize("subject", ["mixed-background", "plain-background"])
def test_empty_grid_uses_a_supported_upright_draft_for_clear_tall_subjects(app_factory, subject):
    from workshop.bricks import Part, footprint

    if subject == "mixed-background":
        path = PHOTO_FIXTURES / "cactus-official-image.png"
        picture = path.read_bytes()
    else:
        image = Image.new("RGB", (240, 360), "white")
        draw = ImageDraw.Draw(image)
        draw.rectangle((76, 242, 165, 327), fill=(223, 108, 24))
        draw.rectangle((96, 50, 145, 241), fill=(23, 96, 205))
        draw.rectangle((54, 151, 145, 188), fill=(23, 96, 205))
        buffer = BytesIO()
        image.save(buffer, "PNG")
        picture = buffer.getvalue()

    response = {"message": {"content": json.dumps(grid())}}
    with app_factory(lambda _: httpx.Response(200, json=response)) as client:
        result = client.post("/api/generate", files={"image": ("subject.png", picture)})
        assert result.status_code == 200
        model = result.json()
        assert model["name"].endswith("（竖直轮廓）")
        assert sorted({part["y"] for part in model["parts"]}) == list(range(-1, 10))
        assert len({part["color"] for part in model["parts"] if part["y"] >= 0}) >= 2
        covered = set()
        for raw in model["parts"]:
            part = Part.model_validate(raw)
            cells = footprint(part)
            assert not covered.intersection(cells)
            if part.y >= 0:
                assert 2 * sum((x, y - 1, z) in covered for x, y, z in cells) >= len(cells)
            covered.update(cells)
        assert sum(row["quantity"] for row in model["billOfMaterials"]) == len(model["parts"])
        saved, = client.get("/api/history").json()["items"]
        assert client.get(f"/api/history/{saved['id']}").json() == model


@pytest.mark.parametrize("filename", ["lego-heart-photo.jpg", "mini-display.png"])
def test_upright_option_can_fit_clear_wider_subjects(app_factory, filename):
    path = PHOTO_FIXTURES / filename
    inference = {"message": {"content": json.dumps(grid())}}
    with app_factory(lambda _: httpx.Response(200, json=inference)) as client:
        result = client.post("/api/generate", params={"upright": "true"},
                             files={"image": (path.name, path.read_bytes())})
        assert result.status_code == 200
        model = result.json()
        assert model["name"].endswith("（竖直轮廓）")
        assert max(part["y"] for part in model["parts"]) >= 3


@pytest.mark.parametrize("url", ["https://example.com", "http://localhost.example.com",
                                 "http://127.0.0.1@evil.example", "http://127.0.0.1?q=unsafe"])
def test_non_local_or_ambiguous_url_never_receives_photo(app_factory, monkeypatch, url):
    monkeypatch.setenv("LOCAL_API_URL", url)
    client = app_factory(lambda _: pytest.fail("Invalid model URL received the image"))
    response = client.post("/api/generate", files={"image": ("test.jpg", photo())})
    assert response.status_code == 503
    assert response.json()["code"] == "model_config_invalid"


def test_photo_history_persists_pages_reopens_and_deletes(app_factory):
    def inference(_):
        return httpx.Response(200, json={
            "message": {"content": json.dumps(grid((1, 2, "RG")))},
        })

    with app_factory(inference) as client:
        assert client.get("/api/history").json() == {"items": [], "hasMore": False}
        for _ in range(2):
            generated = client.post("/api/generate", files={"image": ("private.jpg", photo())})
            assert generated.status_code == 200

    with app_factory(lambda _: pytest.fail("History must not call inference")) as client:
        page = client.get("/api/history", params={"limit": 1}).json()
        latest, = page["items"]
        assert page["hasMore"]
        assert latest["name"] == "测试模型"
        assert latest["partCount"] == latest["stepCount"] == 3
        assert latest["createdAt"].endswith("Z")
        assert "private.jpg" not in json.dumps(latest)
        older_page = client.get("/api/history", params={"limit": 1, "offset": 1}).json()
        older, = older_page["items"]
        assert older["id"] != latest["id"]
        assert not older_page["hasMore"]
        url = f"/api/history/{latest['id']}"
        assert client.get(url).json() == generated.json()
        assert client.delete(url).status_code == 204
        assert client.get(url).status_code == 404
        assert client.delete(url).status_code == 404
        assert client.get("/api/history").json() == {"items": [older], "hasMore": False}


def test_invalid_photo_is_excluded_from_history(app_factory):
    with app_factory(lambda _: pytest.fail("Invalid upload reached inference")) as client:
        assert client.post("/api/generate", files={"image": ("broken.png", b"broken")}).status_code == 400
        assert client.get("/api/history").json() == {"items": [], "hasMore": False}


def test_history_storage_failure_preserves_generated_assembly(app_factory, tmp_path):
    history_file = tmp_path / "not-a-database"
    history_file.write_text("invalid SQLite file", encoding="utf-8")
    def inference(_):
        return httpx.Response(200, json={"message": {"content": json.dumps(grid((1, 2, "R")))}})

    with app_factory(inference, history_path=history_file) as client:
        result = client.post("/api/generate", files={"image": ("test.jpg", photo())})
        assert result.status_code == 200
        assert result.headers["X-Photo-History"] == "unavailable"
        assert result.json()["source"] == "ai"
        assert client.get("/api/history").status_code == 503
