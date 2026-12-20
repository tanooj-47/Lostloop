"""User-provided real-photograph evaluation harness for LostLoop Phase 8.1.

Accepts a JSON manifest pointing to legally obtained local photographs
(never bundled or committed to Git), enforces path safety and split leakage
checks (SHA-256 deduplication across queries and candidates), and evaluates
image_only, text_only, and hybrid_v1 retrieval quality.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
from pathlib import Path
from typing import Any

from app.services.embeddings.registry import get_image_embedder, get_text_embedder


def _safe_resolve(base_dir: Path, rel_path: str) -> Path:
    if Path(rel_path).is_absolute():
        raise ValueError(f"Absolute image paths are not allowed: {rel_path}")
    resolved = (base_dir / rel_path).resolve()
    if not resolved.is_relative_to(base_dir.resolve()):
        raise ValueError(f"Path traversal detected outside manifest directory: {rel_path}")
    if not resolved.is_file():
        raise FileNotFoundError(f"Image file not found: {resolved}")
    return resolved


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _cosine(a: list[float], b: list[float]) -> float:
    return max(0.0, min(1.0, sum(x * y for x, y in zip(a, b))))


def _l2_normalize(vec: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vec))
    return [v / norm for v in vec] if norm > 1e-12 else vec


def _compose_text(item: dict[str, Any]) -> str:
    parts = [str(item["title"])]
    if item.get("description"):
        parts.append(str(item["description"]))
    parts.append(f"category {str(item.get('category', 'OTHER')).lower().replace('_', ' ')}")
    if item.get("brand"):
        parts.append(f"brand {item['brand']}")
    if item.get("color"):
        parts.append(f"color {item['color']}")
    return " . ".join(parts)


async def evaluate_manifest(manifest_path: Path) -> dict[str, Any]:
    base_dir = manifest_path.parent.resolve()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    candidates: list[dict[str, Any]] = manifest.get("candidates", [])
    queries: list[dict[str, Any]] = manifest.get("queries", [])
    if not candidates or not queries:
        raise ValueError("Manifest must contain non-empty 'candidates' and 'queries' lists.")

    text_embedder = get_text_embedder()
    image_embedder = get_image_embedder()
    if image_embedder is None:
        raise RuntimeError("Image embedder is disabled; enable AI_IMAGE_PROVIDER to run photo evaluation.")

    cand_hashes: set[str] = set()
    cand_text: dict[str, list[float]] = {}
    cand_img: dict[str, list[float]] = {}

    for cand in candidates:
        cid = str(cand["id"])
        cand_text[cid] = list(await text_embedder.embed_text(_compose_text(cand)))
        img_paths = cand.get("image_paths", [])
        if img_paths:
            vecs: list[list[float]] = []
            for rp in img_paths:
                raw = _safe_resolve(base_dir, str(rp)).read_bytes()
                cand_hashes.add(_sha256_bytes(raw))
                vecs.append(list(await image_embedder.embed_image_bytes(raw)))
            avg = [sum(col) / len(vecs) for col in zip(*vecs)]
            cand_img[cid] = _l2_normalize(avg)

    query_text: dict[str, list[float]] = {}
    query_img: dict[str, list[float]] = {}

    for q in queries:
        qid = str(q["id"])
        query_text[qid] = list(await text_embedder.embed_text(_compose_text(q)))
        img_paths = q.get("image_paths", [])
        if img_paths:
            vecs = []
            for rp in img_paths:
                raw = _safe_resolve(base_dir, str(rp)).read_bytes()
                digest = _sha256_bytes(raw)
                if digest in cand_hashes:
                    raise ValueError(
                        f"Data leakage detected: query '{qid}' shares exact image hash with a candidate ({rp})."
                    )
                vecs.append(list(await image_embedder.embed_image_bytes(raw)))
            avg = [sum(col) / len(vecs) for col in zip(*vecs)]
            query_img[qid] = _l2_normalize(avg)

    modes = ("image_only", "text_only", "hybrid_v1")
    metrics: dict[str, dict[str, Any]] = {}
    by_category: dict[str, dict[str, float]] = {}
    failure_cases: list[dict[str, Any]] = []

    for mode in modes:
        p_at_1 = 0.0
        p_at_3 = 0.0
        r_at_1 = 0.0
        r_at_3 = 0.0
        r_at_5 = 0.0
        mrr = 0.0
        n = float(len(queries))

        for q in queries:
            qid = str(q["id"])
            rel = set(str(x) for x in q.get("relevant_ids", []))
            if not rel:
                raise ValueError(f"Query '{qid}' has no relevant_ids.")

            scored: list[tuple[str, float]] = []
            for c in candidates:
                cid = str(c["id"])
                t_sim = _cosine(query_text[qid], cand_text[cid])
                i_sim = (
                    _cosine(query_img[qid], cand_img[cid])
                    if qid in query_img and cid in cand_img
                    else None
                )
                if mode == "image_only":
                    s = i_sim if i_sim is not None else 0.0
                elif mode == "text_only":
                    s = t_sim
                else:
                    # hybrid_v1 approximation over available signals
                    cat_s = 1.0 if q.get("category") == c.get("category") else 0.0
                    sigs = [(t_sim, 0.45), (cat_s, 0.15)]
                    if i_sim is not None:
                        sigs.append((i_sim, 0.20))
                    w = sum(wt for _, wt in sigs)
                    s = sum(val * wt for val, wt in sigs) / w
                scored.append((cid, s))

            scored.sort(key=lambda x: x[1], reverse=True)
            ranked = [cid for cid, _ in scored]

            if ranked[0] in rel:
                p_at_1 += 1.0
                r_at_1 += 1.0 / len(rel)
            elif mode == "hybrid_v1" and len(failure_cases) < 5:
                failure_cases.append(
                    {
                        "query_id": qid,
                        "expected_ids": sorted(rel),
                        "top_predicted_id": ranked[0],
                        "top_predicted_score": round(scored[0][1], 4),
                    }
                )

            hits_3 = sum(1 for cid in ranked[:3] if cid in rel)
            hits_5 = sum(1 for cid in ranked[:5] if cid in rel)
            p_at_3 += hits_3 / 3.0
            r_at_3 += hits_3 / len(rel)
            r_at_5 += hits_5 / len(rel)

            rr = 0.0
            for idx, cid in enumerate(ranked, start=1):
                if cid in rel:
                    rr = 1.0 / idx
                    mrr += rr
                    break

            if mode == "image_only":
                cat_key = str(q.get("category", "OTHER"))
                bucket = by_category.setdefault(
                    cat_key, {"queries": 0.0, "recall_at_5_sum": 0.0, "mrr_sum": 0.0}
                )
                bucket["queries"] += 1.0
                bucket["recall_at_5_sum"] += hits_5 / len(rel)
                bucket["mrr_sum"] += rr

        metrics[mode] = {
            "precision_at_1": round(p_at_1 / n, 4),
            "precision_at_3": round(p_at_3 / n, 4),
            "recall_at_1": round(r_at_1 / n, 4),
            "recall_at_3": round(r_at_3 / n, 4),
            "recall_at_5": round(r_at_5 / n, 4),
            "mrr": round(mrr / n, 4),
        }

    category_summary = {
        cat: {
            "queries": int(b["queries"]),
            "image_only_recall_at_5": round(b["recall_at_5_sum"] / b["queries"], 4),
            "image_only_mrr": round(b["mrr_sum"] / b["queries"], 4),
        }
        for cat, b in by_category.items()
    }

    return {
        "dataset_name": manifest.get("dataset_name", "custom_real_photos"),
        "license": manifest.get("license", "unspecified"),
        "num_queries": len(queries),
        "num_candidates": len(candidates),
        "metrics": metrics,
        "by_category": category_summary,
        "failure_cases": failure_cases,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()
    out = asyncio.run(evaluate_manifest(args.manifest))
    payload = json.dumps(out, indent=2)
    if args.output:
        args.output.write_text(payload, encoding="utf-8")
    print(payload)
