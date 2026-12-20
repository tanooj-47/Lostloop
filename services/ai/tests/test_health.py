from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.main import app
from app.services.embeddings.registry import preload_configured_models, reset_model_cache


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


def test_liveness_and_readiness_endpoints(monkeypatch) -> None:
    monkeypatch.setenv("AI_TEXT_PROVIDER", "local_semantic")
    monkeypatch.setenv("AI_IMAGE_PROVIDER", "local_visual")
    get_settings.cache_clear()
    reset_model_cache()

    client = TestClient(app)
    live = client.get("/health/live")
    assert live.status_code == 200
    assert live.json()["status"] == "ok"

    # Before models are loaded, /health/ready returns 503
    ready_before = client.get("/health/ready")
    assert ready_before.status_code == 503

    # Trigger model initialization via preload_configured_models, then /health/ready returns 200
    preload_configured_models()
    ready_after = client.get("/health/ready")
    assert ready_after.status_code == 200
    assert ready_after.json()["capabilities"]["models_loaded"] == "true"

    get_settings.cache_clear()
    reset_model_cache()
