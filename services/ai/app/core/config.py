from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT_ENV = Path(__file__).resolve().parents[4] / ".env"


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

    text_provider: Literal["local_semantic", "openai_compatible"] = Field(
        default="local_semantic",
        validation_alias="AI_TEXT_PROVIDER",
    )
    image_provider: Literal["local_visual", "none"] = Field(
        default="local_visual",
        validation_alias="AI_IMAGE_PROVIDER",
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
        env_file=(str(REPO_ROOT_ENV), ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
