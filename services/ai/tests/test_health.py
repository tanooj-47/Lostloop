import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.schemas.embedding import TextEmbeddingRequest


def test_health_endpoint_returns_ok() -> None:
    app = create_app()
    client = TestClient(app)

    response = client.get("/health")
    assert response.status_code == 200

    body = response.json()
    assert body["status"] == "ok"
    assert body["service"] == "lostloop-ai"
    assert body["capabilities"]["text_embeddings"] == "not_implemented_phase_1"
    assert body["capabilities"]["image_embeddings"] == "not_implemented_phase_1"


def test_embedding_request_schema_validates_non_empty_text() -> None:
    valid = TextEmbeddingRequest(text="Black leather wallet near library")
    assert valid.text == "Black leather wallet near library"

    with pytest.raises(ValueError):
        TextEmbeddingRequest(text="")
