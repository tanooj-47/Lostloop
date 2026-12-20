from datetime import datetime, timezone

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.core.config import get_settings
from app.schemas.health import HealthResponse
from app.services.embeddings.registry import get_model_status

router = APIRouter(tags=["health"])


@router.get("/health/live")
async def liveness_check() -> dict[str, str]:
    """Return lightweight process liveness status."""
    settings = get_settings()
    return {
        "status": "ok",
        "service": settings.service_name,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


def _build_health_payload() -> tuple[HealthResponse, bool]:
    settings = get_settings()
    model_status = get_model_status()
    has_errors = bool(model_status.get("errors"))
    models_loaded = bool(model_status.get("text_loaded")) and (
        settings.image_provider == "none" or bool(model_status.get("image_loaded"))
    )
    payload = HealthResponse(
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
            "models_loaded": str(models_loaded).lower(),
        },
    )
    return payload, (not has_errors and models_loaded)


@router.get("/health", response_model=HealthResponse)
async def health_check() -> HealthResponse:
    """Return operational health and model readiness status for the AI service."""
    payload, _ = _build_health_payload()
    return payload


@router.get("/health/ready")
async def readiness_check() -> JSONResponse:
    """Return 200 only when configured models are loaded without errors; otherwise 503."""
    payload, is_ready = _build_health_payload()
    return JSONResponse(
        status_code=200 if is_ready else 503,
        content=payload.model_dump(mode="json"),
    )
