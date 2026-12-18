from typing import Sequence

from app.services.embeddings.base import TextEmbedder


class TextEmbeddingService(TextEmbedder):
    """Placeholder for Phase 1. Text embedding generation is deferred to a later phase."""

    async def embed_text(self, text: str) -> Sequence[float]:
        raise NotImplementedError("Text embedding generation is not implemented in Phase 1.")
