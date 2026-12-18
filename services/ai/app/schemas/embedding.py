from pydantic import BaseModel, Field


class TextEmbeddingRequest(BaseModel):
    """Input contract reserved for future text embedding generation."""

    text: str = Field(min_length=1, max_length=5000)


class ImageEmbeddingRequest(BaseModel):
    """Input contract reserved for future image embedding generation."""

    image_uri: str = Field(min_length=1)
