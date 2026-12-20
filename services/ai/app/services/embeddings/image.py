from __future__ import annotations

import io
import math
from abc import ABC, abstractmethod
from collections.abc import Sequence

from PIL import Image, UnidentifiedImageError


def _l2_normalize(vector: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vector))
    if norm <= 1e-12:
        return vector
    return [v / norm for v in vector]


def _validate_and_open_rgb(image_bytes: bytes) -> Image.Image:
    if not image_bytes:
        raise ValueError("Image payload is empty")
    try:
        with Image.open(io.BytesIO(image_bytes)) as probe:
            probe.verify()
        with Image.open(io.BytesIO(image_bytes)) as img:
            return img.convert("RGB")
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ValueError(f"Invalid or corrupted image file: {exc}") from exc


class ImageEmbedder(ABC):
    """Abstract interface for image embedding providers."""

    provider_name: str
    model_name: str
    model_version: str
    dimensions: int

    @abstractmethod
    async def embed_image_bytes(self, image_bytes: bytes) -> Sequence[float]:
        """Generate a normalized visual embedding vector from raw image bytes."""


class ClipImageEmbedder(ImageEmbedder):
    """Pretrained CLIP visual encoder (default: openai/clip-vit-base-patch32, 512 dims)."""

    def __init__(self, model_name: str, model_version: str) -> None:
        from transformers import CLIPImageProcessorPil, CLIPVisionModelWithProjection

        self.provider_name = "clip_transformers"
        self.model_name = model_name
        self.model_version = model_version
        self._processor = CLIPImageProcessorPil.from_pretrained(model_name)
        self._model = CLIPVisionModelWithProjection.from_pretrained(model_name)
        self._model.eval()
        self.dimensions = int(self._model.config.projection_dim)

    async def embed_image_bytes(self, image_bytes: bytes) -> Sequence[float]:
        import torch

        rgb = _validate_and_open_rgb(image_bytes)
        inputs = self._processor(images=rgb, return_tensors="pt")
        with torch.no_grad():
            outputs = self._model(**inputs)
            embeds = torch.nn.functional.normalize(outputs.image_embeds, p=2, dim=-1)
        return [float(x) for x in embeds[0].cpu().tolist()]


class LocalVisualImageEmbedder(ImageEmbedder):
    """Explicit lightweight perceptual spatial color & luminance descriptor fallback (not CLIP)."""

    def __init__(self, dimensions: int = 128) -> None:
        self.provider_name = "local_visual"
        self.model_name = "lostloop-visual-spatial-hist-v1"
        self.model_version = "local-hist-v1"
        self.dimensions = dimensions

    async def embed_image_bytes(self, image_bytes: bytes) -> Sequence[float]:
        rgb = _validate_and_open_rgb(image_bytes).resize((64, 64), Image.Resampling.BILINEAR)
        vec = [0.0] * self.dimensions
        cells = [(0, 0), (32, 0), (0, 32), (32, 32)]

        for cell_idx, (ox, oy) in enumerate(cells):
            cell_offset = cell_idx * 32
            crop = rgb.crop((ox, oy, ox + 32, oy + 32))
            pixels = (
                list(crop.get_flattened_data())
                if hasattr(crop, "get_flattened_data")
                else list(crop.getdata())
            )
            count = float(len(pixels) or 1)
            for r, g, b in pixels:
                r_bin = min(7, r // 32)
                g_bin = min(7, g // 32)
                b_bin = min(7, b // 32)
                lum = int((0.299 * r + 0.587 * g + 0.114 * b) // 32)
                lum_bin = min(7, lum)
                vec[cell_offset + r_bin] += 1.0 / count
                vec[cell_offset + 8 + g_bin] += 1.0 / count
                vec[cell_offset + 16 + b_bin] += 1.0 / count
                vec[cell_offset + 24 + lum_bin] += 1.0 / count

        return _l2_normalize(vec)
