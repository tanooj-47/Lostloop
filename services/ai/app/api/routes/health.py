from datetime import datetime, timezone

from fastapi import APIRouter

from app.core.config import get_settings
from app.schemas.health import HealthResponse
from app.services.embeddings.registry import get_model_status

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse)
async def health_check() -> HealthResponse:
    """Return operational health and model readiness status for the AI service."""
    settings = get_settings()
    model_status = get_model_status()
    has_errors = bool(model_status.get("errors"))

    return HealthResponse(
        status="degraded" if has_errors else "ok",
        service=settings.service_name,
        version=settings.service_version,
        environment=settings.environment,
        timestamp=datetime.now(timezone.utc),
        capabilities={
            "text_embeddings": settings.text_provider,
            "image_embeddings": settings.image_provider,
            "text_model": str(model_status.get("text_model") or settings.text_provider),
            "image_model": str(model_status.get("image_model") or settings.image_provider),
            "models_loaded": str(
                bool(model_status.get("text_loaded"))
                and (settings.image_provider == "none" or bool(model_status.get("image_loaded")))
            ).lower(),
        },
    )
