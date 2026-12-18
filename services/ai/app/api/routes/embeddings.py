from fastapi import APIRouter, File, HTTPException, UploadFile

from app.core.config import get_settings
from app.schemas.embedding import EmbeddingVectorResponse, TextEmbeddingRequest
from app.services.embeddings.image import LocalVisualImageEmbedder
from app.services.embeddings.text import LocalSemanticTextEmbedder, OpenAICompatibleTextEmbedder

router = APIRouter(prefix="/embeddings", tags=["embeddings"])

MAX_IMAGE_BYTES = 5 * 1024 * 1024


def _compose_report_text(payload: TextEmbeddingRequest) -> str:
    parts = [
        payload.title.strip(),
        payload.description.strip(),
        f"category {payload.category.lower().replace('_', ' ')}",
    ]
    if payload.item_brand:
        parts.append(f"brand {payload.item_brand.strip()}")
    if payload.item_color:
        parts.append(f"color {payload.item_color.strip()}")
    return " . ".join(parts)


@router.post("/text", response_model=EmbeddingVectorResponse)
async def create_text_embedding(payload: TextEmbeddingRequest) -> EmbeddingVectorResponse:
    """Generate a normalized semantic embedding from public report attributes."""
    settings = get_settings()
    composed = _compose_report_text(payload)

    if settings.text_provider == "openai_compatible":
        embedder = OpenAICompatibleTextEmbedder(
            base_url=settings.external_api_base_url,
            api_key=settings.external_api_key,
            model=settings.external_text_model,
        )
        try:
            vector = list(await embedder.embed_text(composed))
            return EmbeddingVectorResponse(
                provider=embedder.provider_name,
                model=embedder.model_name,
                dimensions=len(vector),
                vector=vector,
            )
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail=f"External text embedding provider failed: {exc}",
            ) from exc

    local_embedder = LocalSemanticTextEmbedder()
    vector = list(await local_embedder.embed_text(composed))
    return EmbeddingVectorResponse(
        provider=local_embedder.provider_name,
        model=local_embedder.model_name,
        dimensions=len(vector),
        vector=vector,
    )


@router.post("/image", response_model=EmbeddingVectorResponse)
async def create_image_embedding(file: UploadFile = File(...)) -> EmbeddingVectorResponse:
    """Generate a normalized visual descriptor embedding from an uploaded report image."""
    settings = get_settings()
    if settings.image_provider == "none":
        raise HTTPException(
            status_code=501,
            detail="Image embedding provider is disabled (AI_IMAGE_PROVIDER=none).",
        )

    raw_bytes = await file.read()
    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail="Image exceeds maximum allowed size (5MB).")

    embedder = LocalVisualImageEmbedder()
    try:
        vector = list(await embedder.embed_image_bytes(raw_bytes))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return EmbeddingVectorResponse(
        provider=embedder.provider_name,
        model=embedder.model_name,
        dimensions=len(vector),
        vector=vector,
    )
