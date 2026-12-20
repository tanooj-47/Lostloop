from fastapi import APIRouter, File, HTTPException, UploadFile

from app.core.config import get_settings
from app.schemas.embedding import EmbeddingVectorResponse, TextEmbeddingRequest
from app.services.embeddings.registry import get_image_embedder, get_text_embedder

router = APIRouter(prefix="/embeddings", tags=["embeddings"])

MAX_IMAGE_BYTES = 5 * 1024 * 1024


def _compose_report_text(payload: TextEmbeddingRequest) -> str:
    parts = [payload.title.strip()]
    desc = payload.description.strip()
    if desc:
        parts.append(desc)
    parts.append(f"category {payload.category.lower().replace('_', ' ')}")
    if payload.item_brand and payload.item_brand.strip():
        parts.append(f"brand {payload.item_brand.strip()}")
    if payload.item_color and payload.item_color.strip():
        parts.append(f"color {payload.item_color.strip()}")
    return " . ".join(parts)


@router.post("/text", response_model=EmbeddingVectorResponse)
async def create_text_embedding(payload: TextEmbeddingRequest) -> EmbeddingVectorResponse:
    """Generate a normalized semantic embedding from public report attributes."""
    composed = _compose_report_text(payload)

    try:
        embedder = get_text_embedder()
        vector = list(await embedder.embed_text(composed))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Text embedding model inference failed: {exc}",
        ) from exc

    return EmbeddingVectorResponse(
        provider=embedder.provider_name,
        model=embedder.model_name,
        model_version=embedder.model_version,
        dimensions=len(vector),
        vector=vector,
    )


@router.post("/image", response_model=EmbeddingVectorResponse)
async def create_image_embedding(file: UploadFile = File(...)) -> EmbeddingVectorResponse:
    """Generate a normalized visual embedding from an uploaded report image."""
    settings = get_settings()
    if settings.image_provider == "none":
        raise HTTPException(
            status_code=501,
            detail="Image embedding provider is disabled (AI_IMAGE_PROVIDER=none).",
        )

    raw_bytes = await file.read()
    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail="Image exceeds maximum allowed size (5MB).")

    try:
        embedder = get_image_embedder()
        if embedder is None:
            raise HTTPException(status_code=501, detail="Image embedding provider is disabled.")
        vector = list(await embedder.embed_image_bytes(raw_bytes))
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Image embedding model inference failed: {exc}",
        ) from exc

    return EmbeddingVectorResponse(
        provider=embedder.provider_name,
        model=embedder.model_name,
        model_version=embedder.model_version,
        dimensions=len(vector),
        vector=vector,
    )
