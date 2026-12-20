from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

_CONFIG_PARENTS = Path(__file__).resolve().parents
REPO_ROOT_ENV = _CONFIG_PARENTS[4] / ".env" if len(_CONFIG_PARENTS) > 4 else None


class Settings(BaseSettings):
    """Validated runtime configuration for the LostLoop AI service."""

    service_name: str = Field(default="lostloop-ai")
    service_version: str = Field(default="0.1.0")
    environment: Literal["development", "test", "production"] = Field(
        default="development",
        validation_alias="AI_ENVIRONMENT",
    )
    host: str = Field(default="0.0.0.0", validation_alias="AI_SERVICE_HOST")
    port: int = Field(default=8000, ge=1, le=65535, validation_alias="AI_SERVICE_PORT")
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = Field(
        default="INFO",
        validation_alias="AI_LOG_LEVEL",
    )

    text_provider: Literal["sentence_transformers", "local_semantic", "openai_compatible"] = Field(
        default="sentence_transformers",
        validation_alias="AI_TEXT_PROVIDER",
    )
    text_model: str = Field(
        default="sentence-transformers/all-MiniLM-L6-v2",
        validation_alias="AI_TEXT_MODEL",
    )
    text_model_version: str = Field(
        default="all-MiniLM-L6-v2@v1",
        validation_alias="AI_TEXT_MODEL_VERSION",
    )

    image_provider: Literal["clip_transformers", "local_visual", "none"] = Field(
        default="clip_transformers",
        validation_alias="AI_IMAGE_PROVIDER",
    )
    image_model: str = Field(
        default="openai/clip-vit-base-patch32",
        validation_alias="AI_IMAGE_MODEL",
    )
    image_model_version: str = Field(
        default="clip-vit-base-patch32@v1",
        validation_alias="AI_IMAGE_MODEL_VERSION",
    )

    preload_models: bool = Field(
        default=True,
        validation_alias="AI_PRELOAD_MODELS",
    )

    external_api_base_url: str = Field(
        default="",
        validation_alias="AI_EXTERNAL_API_BASE_URL",
    )
    external_api_key: str = Field(
        default="",
        validation_alias="AI_EXTERNAL_API_KEY",
    )
    external_text_model: str = Field(
        default="text-embedding-3-small",
        validation_alias="AI_EXTERNAL_TEXT_MODEL",
    )

    model_config = SettingsConfigDict(
        env_file=tuple(str(p) for p in (REPO_ROOT_ENV, Path(".env")) if p is not None),
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
