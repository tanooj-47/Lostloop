from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.api.routes.embeddings import router as embeddings_router
from app.api.routes.health import router as health_router
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.services.embeddings.registry import preload_configured_models


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    logger = configure_logging(settings.log_level)
    logger.info(
        "LostLoop AI service starting (environment=%s, version=%s, text_provider=%s, image_provider=%s)",
        settings.environment,
        settings.service_version,
        settings.text_provider,
        settings.image_provider,
    )
    if settings.preload_models:
        preload_configured_models()
    yield
    logger.info("LostLoop AI service shutting down")


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="LostLoop AI Service",
        version=settings.service_version,
        description="AI embedding and matching service for LostLoop",
        lifespan=lifespan,
    )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={
                "success": False,
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "Request validation failed",
                    "details": exc.errors(),
                },
            },
        )

    app.include_router(health_router)
    app.include_router(embeddings_router)
    return app


app = create_app()
