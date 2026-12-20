"""Unit and leakage-guard tests for the real-photograph evaluation harness."""

from __future__ import annotations

import asyncio
import io
import json
from pathlib import Path

import pytest
from PIL import Image

from eval.real_photo_eval import evaluate_manifest


def _write_png(path: Path, color: tuple[int, int, int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (64, 64), color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    path.write_bytes(buf.getvalue())


def test_real_photo_eval_rejects_path_traversal_and_duplicate_hash_leakage(tmp_path: Path) -> None:
    _write_png(tmp_path / "photos" / "a.png", (20, 20, 25))
    _write_png(tmp_path / "photos" / "b.png", (200, 30, 30))

    # 1. Path traversal must be rejected
    bad_manifest = tmp_path / "bad_traversal.json"
    bad_manifest.write_text(
        json.dumps(
            {
                "candidates": [
                    {
                        "id": "c1",
                        "title": "Black wallet",
                        "category": "WALLET_BAG",
                        "image_paths": ["../secret.png"],
                    }
                ],
                "queries": [
                    {
                        "id": "q1",
                        "title": "Black wallet",
                        "category": "WALLET_BAG",
                        "image_paths": ["photos/a.png"],
                        "relevant_ids": ["c1"],
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Path traversal"):
        asyncio.run(evaluate_manifest(bad_manifest))

    # 2. Exact image hash leakage across query and candidate must be rejected
    leak_manifest = tmp_path / "leak.json"
    leak_manifest.write_text(
        json.dumps(
            {
                "candidates": [
                    {
                        "id": "c1",
                        "title": "Black wallet",
                        "category": "WALLET_BAG",
                        "image_paths": ["photos/a.png"],
                    }
                ],
                "queries": [
                    {
                        "id": "q1",
                        "title": "Black wallet",
                        "category": "WALLET_BAG",
                        "image_paths": ["photos/a.png"],
                        "relevant_ids": ["c1"],
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Data leakage"):
        asyncio.run(evaluate_manifest(leak_manifest))


def test_real_photo_eval_computes_metrics_on_valid_manifest(tmp_path: Path) -> None:
    _write_png(tmp_path / "photos" / "c_wallet.png", (18, 18, 22))
    _write_png(tmp_path / "photos" / "c_red.png", (210, 25, 25))
    _write_png(tmp_path / "photos" / "q_wallet.png", (22, 22, 28))

    manifest = tmp_path / "valid.json"
    manifest.write_text(
        json.dumps(
            {
                "dataset_name": "fixture_test",
                "license": "CC0",
                "candidates": [
                    {
                        "id": "c1",
                        "title": "Black leather wallet",
                        "category": "WALLET_BAG",
                        "image_paths": ["photos/c_wallet.png"],
                    },
                    {
                        "id": "c2",
                        "title": "Red umbrella",
                        "category": "OTHER",
                        "image_paths": ["photos/c_red.png"],
                    },
                ],
                "queries": [
                    {
                        "id": "q1",
                        "title": "Dark leather wallet",
                        "category": "WALLET_BAG",
                        "image_paths": ["photos/q_wallet.png"],
                        "relevant_ids": ["c1"],
                    }
                ],
            }
        ),
        encoding="utf-8",
    )

    result = asyncio.run(evaluate_manifest(manifest))
    assert result["num_queries"] == 1
    assert result["num_candidates"] == 2
    assert result["metrics"]["hybrid_v1"]["precision_at_1"] == 1.0
    assert result["metrics"]["hybrid_v1"]["recall_at_5"] == 1.0
