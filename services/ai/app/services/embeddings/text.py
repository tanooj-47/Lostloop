from __future__ import annotations

import hashlib
import math
import re
from abc import ABC, abstractmethod
from collections.abc import Sequence

import httpx

_GENERIC_BOILERPLATE_RE = re.compile(
    r"\b(lost\s+item|found\s+item|lost\s+my|found\s+a|found\s+an|please\s+help|if\s+found|reward\s+offered)\b",
    re.IGNORECASE,
)

# Generic lost-and-found words downweighted in the local fallback embedder
_STOPWORDS = frozenset(
    {
        "the", "and", "for", "with", "near", "from", "this", "that", "was", "were",
        "item", "lost", "found", "missing", "left", "around", "inside", "outside",
        "please", "help", "return", "contact", "reward", "color", "brand", "category",
    }
)
_GENERIC_ITEM_WORDS = frozenset({"phone", "bag", "black", "white", "small", "large", "new", "old"})

_SYNONYM_GROUPS: tuple[tuple[str, ...], ...] = (
    ("wallet", "billfold", "cardholder", "purse"),
    ("phone", "smartphone", "iphone", "android", "mobile", "cellphone"),
    ("laptop", "macbook", "notebook", "ultrabook"),
    ("keys", "keychain", "keyring", "fob", "keyfob"),
    ("earbuds", "airpods", "headphones", "earphones"),
    ("backpack", "rucksack", "knapsack", "daypack"),
    ("glasses", "eyeglasses", "spectacles", "sunglasses"),
    ("watch", "smartwatch", "wristwatch", "timepiece"),
    ("card", "badge", "passport", "license"),
    ("leather", "suede", "hide"),
    ("silver", "metallic", "chrome", "steel"),
    ("gold", "golden", "brass"),
)

_SYNONYM_MAP: dict[str, tuple[str, ...]] = {}
for _group in _SYNONYM_GROUPS:
    for _word in _group:
        _SYNONYM_MAP[_word] = _group


def preprocess_report_text(text: str) -> str:
    """Strip generic lost/found boilerplate while keeping meaningful item descriptors."""
    cleaned = _GENERIC_BOILERPLATE_RE.sub(" ", text)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or text.strip()


def _l2_normalize(vector: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vector))
    if norm <= 1e-12:
        return vector
    return [v / norm for v in vector]


class TextEmbedder(ABC):
    """Abstract interface for text embedding providers."""

    provider_name: str
    model_name: str
    model_version: str
    dimensions: int

    @abstractmethod
    async def embed_text(self, text: str) -> Sequence[float]:
        """Generate a normalized embedding vector for the input text."""


class SentenceTransformerTextEmbedder(TextEmbedder):
    """Pretrained Sentence Transformers encoder (default: all-MiniLM-L6-v2, 384 dims)."""

    def __init__(self, model_name: str, model_version: str) -> None:
        from sentence_transformers import SentenceTransformer

        self.provider_name = "sentence_transformers"
        self.model_name = model_name
        self.model_version = model_version
        self._model = SentenceTransformer(model_name, device="cpu")
        dim = (
            self._model.get_embedding_dimension()
            if hasattr(self._model, "get_embedding_dimension")
            else self._model.get_sentence_embedding_dimension()
        )
        self.dimensions = int(dim) if dim else 384

    async def embed_text(self, text: str) -> Sequence[float]:
        cleaned = preprocess_report_text(text)
        if not cleaned:
            raise ValueError("Input text must not be empty")
        vec = self._model.encode(cleaned, normalize_embeddings=True)
        return [float(x) for x in vec.tolist()]


class LocalSemanticTextEmbedder(TextEmbedder):
    """Explicit lightweight deterministic fallback embedder (not a pretrained neural model)."""

    def __init__(self, dimensions: int = 384) -> None:
        self.provider_name = "local_semantic"
        self.model_name = "lostloop-semantic-hash-v1"
        self.model_version = "local-hash-v1"
        self.dimensions = dimensions

    def _add_feature(self, vec: list[float], feature: str, weight: float) -> None:
        digest = hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest()
        idx = int.from_bytes(digest[:4], "little") % self.dimensions
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vec[idx] += sign * weight

    async def embed_text(self, text: str) -> Sequence[float]:
        cleaned = preprocess_report_text(text).lower()
        tokens = re.findall(r"[a-z0-9]+", cleaned)
        if not tokens:
            raise ValueError("Input text must contain at least one alphanumeric token")

        vec = [0.0] * self.dimensions
        meaningful: list[str] = []
        for token in tokens:
            if token in _STOPWORDS or len(token) < 2:
                continue
            weight = 0.45 if token in _GENERIC_ITEM_WORDS else 1.0
            meaningful.append(token)
            self._add_feature(vec, f"w:{token}", weight)
            if len(token) >= 4:
                for i in range(len(token) - 2):
                    self._add_feature(vec, f"c3:{token[i:i + 3]}", weight * 0.35)
            for syn in _SYNONYM_MAP.get(token, ()):
                if syn != token:
                    self._add_feature(vec, f"syn:{syn}", weight * 0.65)

        for i in range(len(meaningful) - 1):
            self._add_feature(vec, f"bg:{meaningful[i]}_{meaningful[i + 1]}", 0.75)

        if sum(abs(v) for v in vec) <= 1e-12:
            for token in tokens:
                self._add_feature(vec, f"fb:{token}", 0.5)

        return _l2_normalize(vec)


class OpenAICompatibleTextEmbedder(TextEmbedder):
    """External OpenAI-compatible /embeddings provider configured via environment."""

    def __init__(self, base_url: str, api_key: str, model: str) -> None:
        if not base_url or not api_key:
            raise ValueError(
                "AI_EXTERNAL_API_BASE_URL and AI_EXTERNAL_API_KEY must be set for openai_compatible provider"
            )
        self.provider_name = "openai_compatible"
        self.model_name = model
        self.model_version = f"openai-compatible@{model}"
        self.dimensions = 0
        self._base_url = base_url.rstrip("/")
        self._api_key = api_key

    async def embed_text(self, text: str) -> Sequence[float]:
        cleaned = preprocess_report_text(text)
        if not cleaned:
            raise ValueError("Input text must not be empty")
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(
                f"{self._base_url}/embeddings",
                headers={"Authorization": f"Bearer {self._api_key}"},
                json={"model": self.model_name, "input": cleaned},
            )
            response.raise_for_status()
            payload = response.json()
            raw_vec = [float(x) for x in payload["data"][0]["embedding"]]
            self.dimensions = len(raw_vec)
            return _l2_normalize(raw_vec)
