from abc import ABC, abstractmethod
from typing import Sequence


class TextEmbedder(ABC):
    """Contract for future text embedding providers."""

    @abstractmethod
    async def embed_text(self, text: str) -> Sequence[float]:
        """Generate a dense vector representation for input text."""


class ImageEmbedder(ABC):
    """Contract for future image embedding providers."""

    @abstractmethod
    async def embed_image(self, image_uri: str) -> Sequence[float]:
        """Generate a dense vector representation for an image resource."""
