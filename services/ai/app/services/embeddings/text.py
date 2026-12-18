import hashlib
import math
import re
from typing import Sequence

import httpx

from app.services.embeddings.base import TextEmbedder

TEXT_EMBEDDING_DIMENSIONS = 384

STOPWORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "are",
        "at",
        "by",
        "for",
        "found",
        "from",
        "has",
        "have",
        "help",
        "i",
        "in",
        "is",
        "it",
        "lost",
        "my",
        "near",
        "of",
        "on",
        "or",
        "please",
        "the",
        "this",
        "to",
        "was",
        "with",
    }
)

# Downweight overly generic terms so words like "bag" or "black" alone do not dominate.
GENERIC_TERMS = frozenset({"item", "thing", "object", "bag", "phone", "black", "blue", "white"})

SYNONYM_GROUPS: dict[str, str] = {
    "wallet": "concept_wallet",
    "billfold": "concept_wallet",
    "cardholder": "concept_wallet",
    "purse": "concept_wallet",
    "laptop": "concept_laptop",
    "macbook": "concept_laptop",
    "thinkpad": "concept_laptop",
    "notebook": "concept_laptop",
    "chromebook": "concept_laptop",
    "earbuds": "concept_audio",
    "airpods": "concept_audio",
    "headphones": "concept_audio",
    "earphones": "concept_audio",
    "backpack": "concept_bag",
    "rucksack": "concept_bag",
    "satchel": "concept_bag",
    "tote": "concept_bag",
    "keys": "concept_keys",
    "keychain": "concept_keys",
    "fob": "concept_keys",
    "watch": "concept_watch",
    "timepiece": "concept_watch",
    "smartwatch": "concept_watch",
    "glasses": "concept_eyewear",
    "eyeglasses": "concept_eyewear",
    "spectacles": "concept_eyewear",
    "sunglasses": "concept_eyewear",
    "bottle": "concept_bottle",
    "flask": "concept_bottle",
    "hydroflask": "concept_bottle",
    "thermos": "concept_bottle",
    "phone": "concept_phone",
    "iphone": "concept_phone",
    "smartphone": "concept_phone",
    "android": "concept_phone",
    "id": "concept_document",
    "passport": "concept_document",
    "license": "concept_document",
    "card": "concept_document",
}


def _hash_feature(feature: str, dims: int) -> tuple[int, float]:
    digest = hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest()
    index = int.from_bytes(digest[:4], "little") % dims
    sign = 1.0 if (digest[4] & 1) == 0 else -1.0
    return index, sign


def _l2_normalize(vec: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vec))
    if norm <= 1e-12:
        return vec
    return [round(v / norm, 6) for v in vec]


class LocalSemanticTextEmbedder(TextEmbedder):
    """Deterministic zero-external-dependency semantic & n-gram text embedder."""

    provider_name = "local_semantic"
    model_name = "lostloop-semantic-hash-v1"
    dimensions = TEXT_EMBEDDING_DIMENSIONS

    async def embed_text(self, text: str) -> Sequence[float]:
        normalized = re.sub(r"[^a-z0-9\s]", " ", text.lower())
        tokens = [t for t in normalized.split() if len(t) > 1 and t not in STOPWORDS]

        vec = [0.0] * self.dimensions
        if not tokens:
            return vec

        # Unigrams + domain concept expansion
        for token in tokens:
            weight = 0.45 if token in GENERIC_TERMS else 1.35
            idx, sign = _hash_feature(f"u:{token}", self.dimensions)
            vec[idx] += sign * weight

            concept = SYNONYM_GROUPS.get(token)
            if concept:
                c_idx, c_sign = _hash_feature(f"c:{concept}", self.dimensions)
                vec[c_idx] += c_sign * 1.5

            # Character 3-grams for morphological/brand/typo resilience
            if len(token) >= 4:
                for i in range(len(token) - 2):
                    gram = token[i : i + 3]
                    g_idx, g_sign = _hash_feature(f"g:{gram}", self.dimensions)
                    vec[g_idx] += g_sign * 0.25

        # Bigrams for multi-word phrases like "leather wallet" or "silver logo"
        for i in range(len(tokens) - 1):
            bigram = f"{tokens[i]}_{tokens[i + 1]}"
            b_idx, b_sign = _hash_feature(f"b:{bigram}", self.dimensions)
            vec[b_idx] += b_sign * 1.1

        return _l2_normalize(vec)


class OpenAICompatibleTextEmbedder(TextEmbedder):
    """Optional external OpenAI-compatible embeddings provider."""

    provider_name = "openai_compatible"

    def __init__(self, base_url: str, api_key: str, model: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model_name = model

    async def embed_text(self, text: str) -> Sequence[float]:
        if not self.base_url or not self.api_key:
            raise RuntimeError("External embedding provider requires base_url and api_key.")
        async with httpx.AsyncClient(timeout=15.0) as client:
            res = await client.post(
                f"{self.base_url}/embeddings",
                headers={"Authorization": f"Bearer {self.api_key}"},
                json={"model": self.model_name, "input": text},
            )
            res.raise_for_status()
            payload = res.json()
            return [float(x) for x in payload["data"][0]["embedding"]]
