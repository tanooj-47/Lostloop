from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    """Health check payload for the AI service."""

    status: Literal["ok", "degraded"]
    service: str
    version: str
    environment: str
    timestamp: datetime
    capabilities: dict[str, str] = Field(
        description="Status of future embedding modules in Phase 1"
    )
