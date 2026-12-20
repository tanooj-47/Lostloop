from pydantic import BaseModel, Field


class TextEmbeddingRequest(BaseModel):
    """Public report attributes used to compute a semantic text embedding."""

    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=3000)
    category: str = Field(min_length=1, max_length=64)
    item_brand: str | None = Field(default=None, max_length=100)
    item_color: str | None = Field(default=None, max_length=100)


class EmbeddingVectorResponse(BaseModel):
    """Normalized embedding vector returned by the AI service."""

    provider: str
    model: str
    model_version: str = Field(default="v1")
    dimensions: int
    vector: list[float]
