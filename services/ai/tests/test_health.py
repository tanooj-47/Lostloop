from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.main import app
from app.services.embeddings.registry import reset_model_cache


def test_health_endpoint_returns_ok(monkeypatch) -> None:
    monkeypatch.setenv("AI_TEXT_PROVIDER", "local_semantic")
    monkeypatch.setenv("AI_IMAGE_PROVIDER", "local_visual")
    get_settings.cache_clear()
    reset_model_cache()

    client = TestClient(app)
    response = client.get("/health")
    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["service"] == "lostloop-ai"
    assert "capabilities" in payload

    get_settings.cache_clear()
    reset_model_cache()


def test_embedding_request_schema_validates_non_empty_title() -> None:
    client = TestClient(app)
    response = client.post(
        "/embeddings/text",
        json={
            "title": "",
            "description": "Sample description",
            "category": "OTHER",
        },
    )
    assert response.status_code == 422
