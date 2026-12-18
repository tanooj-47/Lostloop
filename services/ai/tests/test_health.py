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
    assert body["capabilities"]["text_embeddings"] == "local_semantic"
    assert body["capabilities"]["image_embeddings"] == "local_visual"


def test_embedding_request_schema_validates_non_empty_text() -> None:
    valid = TextEmbeddingRequest(
        title="Black leather wallet",
        description="Black leather wallet near library",
        category="WALLET_BAG",
    )
    assert valid.title == "Black leather wallet"

    with pytest.raises(ValueError):
        TextEmbeddingRequest(title="", description="", category="")
