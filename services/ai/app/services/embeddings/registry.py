from __future__ import annotations

import logging
import threading

from app.core.config import get_settings
from app.services.embeddings.image import ClipImageEmbedder, ImageEmbedder, LocalVisualImageEmbedder
from app.services.embeddings.text import (
    LocalSemanticTextEmbedder,
    OpenAICompatibleTextEmbedder,
    SentenceTransformerTextEmbedder,
    TextEmbedder,
)

logger = logging.getLogger("lostloop.ai")

_lock = threading.Lock()
_text_embedder: TextEmbedder | None = None
_image_embedder: ImageEmbedder | None = None
_startup_errors: dict[str, str] = {}


def reset_model_cache() -> None:
    """Clear cached embedders (used in tests or settings reload)."""
    global _text_embedder, _image_embedder, _startup_errors
    with _lock:
        _text_embedder = None
        _image_embedder = None
        _startup_errors = {}


def get_text_embedder() -> TextEmbedder:
    """Return the cached configured text embedder, loading once if needed."""
    global _text_embedder
    if _text_embedder is not None:
        return _text_embedder

    with _lock:
        if _text_embedder is not None:
            return _text_embedder
        settings = get_settings()
        try:
            if settings.text_provider == "sentence_transformers":
                _text_embedder = SentenceTransformerTextEmbedder(
                    model_name=settings.text_model,
                    model_version=settings.text_model_version,
                )
            elif settings.text_provider == "openai_compatible":
                _text_embedder = OpenAICompatibleTextEmbedder(
                    base_url=settings.external_api_base_url,
                    api_key=settings.external_api_key,
                    model=settings.external_text_model,
                )
            else:
                _text_embedder = LocalSemanticTextEmbedder()
            _startup_errors.pop("text", None)
            return _text_embedder
        except Exception as exc:
            _startup_errors["text"] = str(exc)
            raise


def get_image_embedder() -> ImageEmbedder | None:
    """Return the cached configured image embedder, or None when disabled."""
    global _image_embedder
    settings = get_settings()
    if settings.image_provider == "none":
        return None
    if _image_embedder is not None:
        return _image_embedder

    with _lock:
        if _image_embedder is not None:
            return _image_embedder
        settings = get_settings()
        try:
            if settings.image_provider == "clip_transformers":
                _image_embedder = ClipImageEmbedder(
                    model_name=settings.image_model,
                    model_version=settings.image_model_version,
                )
            elif settings.image_provider == "local_visual":
                _image_embedder = LocalVisualImageEmbedder()
            else:
                return None
            _startup_errors.pop("image", None)
            return _image_embedder
        except Exception as exc:
            _startup_errors["image"] = str(exc)
            raise


def preload_configured_models() -> None:
    """Eagerly load configured models at service startup so requests avoid cold-start delays."""
    settings = get_settings()
    try:
        embedder = get_text_embedder()
        logger.info(
            "Loaded text model provider=%s model=%s version=%s dims=%s",
            embedder.provider_name,
            embedder.model_name,
            embedder.model_version,
            embedder.dimensions,
        )
    except Exception as exc:
        logger.error("Failed to load configured text embedding model: %s", exc)

    if settings.image_provider != "none":
        try:
            img_embedder = get_image_embedder()
            if img_embedder is not None:
                logger.info(
                    "Loaded image model provider=%s model=%s version=%s dims=%s",
                    img_embedder.provider_name,
                    img_embedder.model_name,
                    img_embedder.model_version,
                    img_embedder.dimensions,
                )
        except Exception as exc:
            logger.error("Failed to load configured image embedding model: %s", exc)


def get_model_status() -> dict[str, object]:
    """Return current model readiness and active provider/version metadata."""
    settings = get_settings()
    return {
        "text_provider": settings.text_provider,
        "text_model": settings.text_model if settings.text_provider == "sentence_transformers" else None,
        "text_model_version": settings.text_model_version if settings.text_provider == "sentence_transformers" else None,
        "text_loaded": _text_embedder is not None,
        "image_provider": settings.image_provider,
        "image_model": settings.image_model if settings.image_provider == "clip_transformers" else None,
        "image_model_version": settings.image_model_version if settings.image_provider == "clip_transformers" else None,
        "image_loaded": _image_embedder is not None,
        "errors": dict(_startup_errors),
    }
