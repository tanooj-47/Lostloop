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
