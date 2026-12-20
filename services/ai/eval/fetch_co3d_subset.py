"""Fetch a compact, identity-labeled multi-view real-photograph subset from Meta AI CO3Dv2
using HTTP Range requests (never downloading multi-GB archives, never committing photos to Git).

License note: CO3Dv2 (`https://github.com/facebookresearch/co3d`) is licensed under
Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0).
It is used strictly for local non-commercial evaluation and is stored only in %TEMP%.
"""

from __future__ import annotations

import io
import json
import os
import pathlib
import urllib.request
import zipfile
from collections import defaultdict

BASE_URL = "https://dl.fbaipublicfiles.com/co3dv2_231130"
CATEGORIES = {
    "backpack": "WALLET_BAG",
    "handbag": "WALLET_BAG",
    "laptop": "ELECTRONICS",
    "cellphone": "ELECTRONICS",
}


class HttpRangeFile(io.RawIOBase):
    """Seekable read-only file backed by HTTP Range requests."""

    def __init__(self, url: str) -> None:
        self.url = url
        req = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(req, timeout=30) as resp:
            self.size = int(resp.headers["Content-Length"])
        self.pos = 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        if whence == io.SEEK_SET:
            self.pos = offset
        elif whence == io.SEEK_CUR:
            self.pos += offset
        elif whence == io.SEEK_END:
            self.pos = self.size + offset
        self.pos = max(0, min(self.size, self.pos))
        return self.pos

    def tell(self) -> int:
        return self.pos

    def read(self, size: int = -1) -> bytes:
        if self.pos >= self.size:
            return b""
        if size is None or size < 0:
            end = self.size - 1
        else:
            end = min(self.size - 1, self.pos + size - 1)
        if end < self.pos:
            return b""
        req = urllib.request.Request(
            self.url, headers={"Range": f"bytes={self.pos}-{end}"}
        )
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = resp.read()
        self.pos += len(data)
        return data


def build_subset(out_dir: pathlib.Path, identities_per_co3d_cat: int = 10) -> pathlib.Path:
    photos_dir = out_dir / "photos"
    photos_dir.mkdir(parents=True, exist_ok=True)

    candidates = []
    queries = []

    for co3d_cat, lostloop_cat in CATEGORIES.items():
        url = f"{BASE_URL}/{co3d_cat}_001.zip"
        print(f"Inspecting remote central directory: {url}")
        rf = HttpRangeFile(url)
        with zipfile.ZipFile(rf, "r") as zf:
            by_seq: dict[str, list[str]] = defaultdict(list)
            for name in zf.namelist():
                parts = name.split("/")
                # Expected: <cat>/<seq_id>/images/frame000001.jpg
                if (
                    len(parts) == 4
                    and parts[2] == "images"
                    and parts[3].endswith(".jpg")
                ):
                    by_seq[parts[1]].append(name)

            picked = 0
            for seq_id in sorted(by_seq.keys()):
                frames = sorted(by_seq[seq_id])
                if len(frames) < 30:
                    continue
                # Pick two widely separated viewpoints from the same physical object
                q_frame = frames[0]
                c_frame = frames[min(len(frames) - 1, len(frames) // 2)]

                q_rel = f"photos/{co3d_cat}_{seq_id}_q.jpg"
                c_rel = f"photos/{co3d_cat}_{seq_id}_c.jpg"
                q_dst = out_dir / q_rel
                c_dst = out_dir / c_rel

                if not q_dst.exists():
                    q_dst.write_bytes(zf.read(q_frame))
                if not c_dst.exists():
                    c_dst.write_bytes(zf.read(c_frame))

                cand_id = f"co3d_found_{co3d_cat}_{seq_id}"
                q_id = f"co3d_lost_{co3d_cat}_{seq_id}"

                # Intentionally use generic category-level text so visual instance matching is tested!
                candidates.append(
                    {
                        "id": cand_id,
                        "identity_id": f"{co3d_cat}:{seq_id}",
                        "title": f"Found {co3d_cat}",
                        "description": f"Found {co3d_cat} on campus",
                        "category": lostloop_cat,
                        "image_paths": [c_rel],
                    }
                )
                queries.append(
                    {
                        "id": q_id,
                        "identity_id": f"{co3d_cat}:{seq_id}",
                        "title": f"Lost {co3d_cat}",
                        "description": f"Lost {co3d_cat} on campus",
                        "category": lostloop_cat,
                        "image_paths": [q_rel],
                        "relevant_ids": [cand_id],
                    }
                )

                picked += 1
                if picked >= identities_per_co3d_cat:
                    break
            print(f"  -> extracted {picked} identities ({picked * 2} photos) for {co3d_cat}")

    manifest = {
        "dataset_name": "CO3Dv2 Multi-View Real-Photograph Subset",
        "license": "CC BY-NC 4.0 (Meta AI CO3Dv2; non-commercial evaluation only)",
        "source_url": "https://github.com/facebookresearch/co3d",
        "identities": len(candidates),
        "photographs": len(candidates) + len(queries),
        "candidates": candidates,
        "queries": queries,
    }
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest_path


if __name__ == "__main__":
    target = pathlib.Path(os.environ["TEMP"]) / "lostloop_co3d"
    path = build_subset(target, identities_per_co3d_cat=10)
    print(f"Wrote manifest: {path}")
