from typing import Sequence

from app.services.embeddings.base import ImageEmbedder


class ImageEmbeddingService(ImageEmbedder):
    """Placeholder for Phase 1. Image embedding generation is deferred to a later phase."""

    async def embed_image(self, image_uri: str) -> Sequence[float]:
        raise NotImplementedError("Image embedding generation is not implemented in Phase 1.")
