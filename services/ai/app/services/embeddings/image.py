import io
import math
from typing import Sequence

from PIL import Image, UnidentifiedImageError

from app.services.embeddings.base import ImageEmbedder

IMAGE_EMBEDDING_DIMENSIONS = 128


class LocalVisualImageEmbedder(ImageEmbedder):
    """Lightweight perceptual spatial color & luminance descriptor using Pillow.

    This does not run a deep neural vision model (e.g. CLIP); it extracts a deterministic
    128-dimensional L2-normalized color/luminance grid histogram from validated image bytes.
    """

    provider_name = "local_visual"
    model_name = "lostloop-visual-histogram-v1"
    dimensions = IMAGE_EMBEDDING_DIMENSIONS

    async def embed_image_bytes(self, raw_bytes: bytes) -> Sequence[float]:
        if not raw_bytes:
            raise ValueError("Image payload is empty.")

        try:
            with Image.open(io.BytesIO(raw_bytes)) as img:
                img.verify()
            with Image.open(io.BytesIO(raw_bytes)) as img:
                rgb_img = img.convert("RGB").resize((64, 64))
        except (UnidentifiedImageError, OSError) as exc:
            raise ValueError("Invalid or corrupted image file.") from exc

        # 2x2 spatial quadrants x 32 bins (8 bins per R, G, B, Luminance) = 128 dims
        vec = [0.0] * self.dimensions
        pixels = list(
            rgb_img.get_flattened_data()
            if hasattr(rgb_img, "get_flattened_data")
            else rgb_img.getdata()
        )

        for y in range(64):
            q_y = 0 if y < 32 else 1
            for x in range(64):
                q_x = 0 if x < 32 else 1
                quadrant = q_y * 2 + q_x
                offset = quadrant * 32
                r, g, b = pixels[y * 64 + x]
                lum = int(0.299 * r + 0.587 * g + 0.114 * b)

                vec[offset + (r >> 5)] += 1.0
                vec[offset + 8 + (g >> 5)] += 1.0
                vec[offset + 16 + (b >> 5)] += 1.0
                vec[offset + 24 + (lum >> 5)] += 1.0

        norm = math.sqrt(sum(v * v for v in vec))
        if norm <= 1e-12:
            return vec
        return [round(v / norm, 6) for v in vec]

    async def embed_image(self, image_uri: str) -> Sequence[float]:
        with open(image_uri, "rb") as handle:
            return await self.embed_image_bytes(handle.read())
