import io
import math

from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import get_settings
from app.main import app
from app.services.embeddings.registry import reset_model_cache


def _cosine(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


def _make_png_bytes(color: tuple[int, int, int], size: tuple[int, int] = (96, 96)) -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGB", size, color=color)
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_pretrained_text_model_ranks_semantic_match_higher_and_normalizes(monkeypatch) -> None:
    monkeypatch.setenv("AI_TEXT_PROVIDER", "sentence_transformers")
    monkeypatch.setenv("AI_TEXT_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
    monkeypatch.setenv("AI_TEXT_MODEL_VERSION", "all-MiniLM-L6-v2@v1")
    get_settings.cache_clear()
    reset_model_cache()

    client = TestClient(app)

    r1 = client.post(
        "/embeddings/text",
        json={
            "title": "Black leather wallet",
            "description": "Lost my black leather bifold wallet with a small silver logo near the library.",
            "category": "WALLET_BAG",
            "item_brand": "Fossil",
            "item_color": "Black",
        },
    )
    r2 = client.post(
        "/embeddings/text",
        json={
            "title": "Dark leather billfold",
            "description": "Found a dark leather billfold with a metallic emblem by the central library.",
            "category": "WALLET_BAG",
            "item_brand": "Fossil",
            "item_color": "Black",
        },
    )
    r3 = client.post(
        "/embeddings/text",
        json={
            "title": "Lost item stainless steel bottle",
            "description": "Lost item blue insulated water bottle near the gym.",
            "category": "OTHER",
            "item_color": "Blue",
        },
    )

    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r3.status_code == 200

    d1, d2, d3 = r1.json(), r2.json(), r3.json()
    assert d1["provider"] == "sentence_transformers"
    assert d1["model"] == "sentence-transformers/all-MiniLM-L6-v2"
    assert d1["model_version"] == "all-MiniLM-L6-v2@v1"
    assert d1["dimensions"] == 384

    norm1 = math.sqrt(sum(v * v for v in d1["vector"]))
    assert abs(norm1 - 1.0) < 1e-4

    sim_match = _cosine(d1["vector"], d2["vector"])
    sim_unrelated = _cosine(d1["vector"], d3["vector"])
    assert sim_match > sim_unrelated
    assert sim_match > 0.65

    get_settings.cache_clear()
    reset_model_cache()


def test_pretrained_clip_image_model_validates_and_normalizes(monkeypatch) -> None:
    monkeypatch.setenv("AI_IMAGE_PROVIDER", "clip_transformers")
    monkeypatch.setenv("AI_IMAGE_MODEL", "openai/clip-vit-base-patch32")
    monkeypatch.setenv("AI_IMAGE_MODEL_VERSION", "clip-vit-base-patch32@v1")
    get_settings.cache_clear()
    reset_model_cache()

    client = TestClient(app)

    ok_res = client.post(
        "/embeddings/image",
        files={"file": ("wallet.png", _make_png_bytes((20, 20, 20)), "image/png")},
    )
    assert ok_res.status_code == 200
    data = ok_res.json()
    assert data["provider"] == "clip_transformers"
    assert data["model"] == "openai/clip-vit-base-patch32"
    assert data["model_version"] == "clip-vit-base-patch32@v1"
    assert data["dimensions"] == 512

    norm = math.sqrt(sum(v * v for v in data["vector"]))
    assert abs(norm - 1.0) < 1e-4

    bad_res = client.post(
        "/embeddings/image",
        files={"file": ("corrupt.png", b"not-an-image", "image/png")},
    )
    assert bad_res.status_code == 400

    empty_res = client.post(
        "/embeddings/image",
        files={"file": ("empty.png", b"", "image/png")},
    )
    assert empty_res.status_code == 400

    get_settings.cache_clear()
    reset_model_cache()


def test_model_load_failure_does_not_silently_fallback_and_disabled_provider_returns_501(
    monkeypatch,
) -> None:
    monkeypatch.setenv("AI_TEXT_PROVIDER", "sentence_transformers")
    monkeypatch.setenv("AI_TEXT_MODEL", "nonexistent/invalid-lostloop-model-id")
    monkeypatch.setenv("AI_IMAGE_PROVIDER", "none")
    get_settings.cache_clear()
    reset_model_cache()

    client = TestClient(app)

    text_res = client.post(
        "/embeddings/text",
        json={
            "title": "Black wallet",
            "description": "Leather wallet",
            "category": "WALLET_BAG",
        },
    )
    assert text_res.status_code == 502

    health_res = client.get("/health")
    assert health_res.status_code == 200
    assert health_res.json()["status"] == "degraded"

    img_res = client.post(
        "/embeddings/image",
        files={"file": ("img.png", _make_png_bytes((255, 0, 0)), "image/png")},
    )
    assert img_res.status_code == 501

    get_settings.cache_clear()
    reset_model_cache()
