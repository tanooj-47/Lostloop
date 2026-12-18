import io
import math

from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import get_settings
from app.main import create_app


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na > 0 and nb > 0 else 0.0


def _make_png_bytes(color: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), color=color).save(buf, format="PNG")
    return buf.getvalue()


def test_text_embeddings_rank_matching_items_higher_than_unrelated() -> None:
    app = create_app()
    client = TestClient(app)

    res_lost_wallet = client.post(
        "/embeddings/text",
        json={
            "title": "Black leather wallet",
            "description": "Lost black leather billfold with silver logo near library",
            "category": "WALLET_BAG",
            "item_color": "Black",
        },
    )
    res_found_wallet = client.post(
        "/embeddings/text",
        json={
            "title": "Found black leather wallet",
            "description": "Black leather wallet found outside main library",
            "category": "WALLET_BAG",
            "item_color": "Black",
        },
    )
    res_laptop = client.post(
        "/embeddings/text",
        json={
            "title": "Silver MacBook Pro 14",
            "description": "Laptop left in engineering lab",
            "category": "ELECTRONICS",
            "item_brand": "Apple",
            "item_color": "Silver",
        },
    )

    assert res_lost_wallet.status_code == 200
    assert res_found_wallet.status_code == 200
    assert res_laptop.status_code == 200

    v_lost = res_lost_wallet.json()["vector"]
    v_found = res_found_wallet.json()["vector"]
    v_laptop = res_laptop.json()["vector"]

    assert len(v_lost) == 384
    assert _cosine(v_lost, v_found) > _cosine(v_lost, v_laptop)
    assert _cosine(v_lost, v_found) > 0.55


def test_image_embedding_validates_and_rejects_corrupt_files() -> None:
    app = create_app()
    client = TestClient(app)

    png_bytes = _make_png_bytes((20, 40, 80))
    ok_res = client.post(
        "/embeddings/image",
        files={"file": ("wallet.png", png_bytes, "image/png")},
    )
    assert ok_res.status_code == 200
    body = ok_res.json()
    assert body["dimensions"] == 128
    assert len(body["vector"]) == 128

    bad_res = client.post(
        "/embeddings/image",
        files={"file": ("evil.png", b"not-a-valid-image", "image/png")},
    )
    assert bad_res.status_code == 400


def test_external_provider_failure_and_disabled_image_provider(monkeypatch) -> None:
    monkeypatch.setenv("AI_IMAGE_PROVIDER", "none")
    monkeypatch.setenv("AI_TEXT_PROVIDER", "openai_compatible")
    monkeypatch.setenv("AI_EXTERNAL_API_KEY", "")
    get_settings.cache_clear()

    try:
        app = create_app()
        client = TestClient(app)

        img_res = client.post(
            "/embeddings/image",
            files={"file": ("wallet.png", _make_png_bytes((0, 0, 0)), "image/png")},
        )
        assert img_res.status_code == 501

        txt_res = client.post(
            "/embeddings/text",
            json={
                "title": "Black wallet",
                "description": "Black leather wallet",
                "category": "WALLET_BAG",
            },
        )
        assert txt_res.status_code == 502
    finally:
        get_settings.cache_clear()
