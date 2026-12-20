"""Reproducible evaluation and ablation benchmark for LostLoop Phase 8."""

from __future__ import annotations

import asyncio
import json
import math
import time
from pathlib import Path

from app.core.config import get_settings
from app.services.embeddings.registry import get_image_embedder, get_text_embedder
from eval.dataset import (
    HELD_OUT_CANDIDATES,
    HELD_OUT_QUERIES,
    EvalReport,
    render_synthetic_item_image,
)


def _cosine(a: list[float], b: list[float]) -> float:
    return max(0.0, min(1.0, sum(x * y for x, y in zip(a, b))))


def _l2_normalize(vec: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vec))
    return [v / norm for v in vec] if norm > 1e-12 else vec


def _compose_text(rep: EvalReport) -> str:
    parts = [rep.title]
    if rep.description:
        parts.append(rep.description)
    parts.append(f"category {rep.category.lower().replace('_', ' ')}")
    if rep.brand:
        parts.append(f"brand {rep.brand}")
    if rep.color:
        parts.append(f"color {rep.color}")
    return " . ".join(parts)


def _metadata_scores(q: EvalReport, c: EvalReport) -> tuple[float, float | None, float | None, float, int]:
    if q.category == c.category:
        cat_score = 1.0
    elif q.category == "OTHER" or c.category == "OTHER":
        cat_score = 0.4
    else:
        cat_score = 0.0

    comparable = 0
    matches = 0
    contradictions = 0
    if q.brand and c.brand:
        comparable += 1
        if q.brand.lower() == c.brand.lower():
            matches += 1
        else:
            contradictions += 1
    if q.color and c.color:
        comparable += 1
        if q.color.lower() == c.color.lower():
            matches += 1
        else:
            contradictions += 1
    attr_score = (matches / comparable) if comparable > 0 else None

    geo_score = None
    if q.distance_km is not None and c.distance_km is not None:
        dist_km = abs(q.distance_km - c.distance_km)
        geo_score = math.exp(-dist_km / 2.0)

    if q.days_offset is not None and c.days_offset is not None:
        diff = abs(q.days_offset - c.days_offset)
        temp_score = 1.0 if diff <= 1 else (0.85 if diff <= 3 else 0.5)
    else:
        temp_score = 0.5

    return cat_score, attr_score, geo_score, temp_score, contradictions


def _score_mode(
    mode: str,
    text_sim: float,
    img_sim: float | None,
    cat_score: float,
    attr_score: float | None,
    geo_score: float | None,
    temp_score: float,
    contradictions: int,
) -> float:
    if mode == "text_only":
        return text_sim
    if mode == "image_only":
        return img_sim if img_sim is not None else 0.0
    if mode == "metadata_only":
        signals: list[tuple[float, float]] = [(cat_score, 0.45), (temp_score, 0.15)]
        if attr_score is not None:
            signals.append((attr_score, 0.25))
        if geo_score is not None:
            signals.append((geo_score, 0.15))
        w_sum = sum(w for _, w in signals)
        raw = sum(v * w for v, w in signals) / w_sum
        return max(0.0, raw - contradictions * 0.12)
    if mode == "text_plus_image":
        if img_sim is None:
            return text_sim
        return 0.55 * text_sim + 0.45 * img_sim
    if mode == "hybrid_hypothesis_35_35":
        signals = [(text_sim, 0.35), (cat_score, 0.15), (temp_score, 0.05)]
        if img_sim is not None:
            signals.append((img_sim, 0.35))
        if geo_score is not None:
            signals.append((geo_score, 0.10))
        w_sum = sum(w for _, w in signals)
        raw = sum(v * w for v, w in signals) / w_sum
        return max(0.0, raw - contradictions * 0.12)

    # Default: hybrid-v1 (text 0.45, image 0.20, category 0.15, attribute 0.10, geo 0.05, temporal 0.05)
    signals = [(text_sim, 0.45), (cat_score, 0.15), (temp_score, 0.05)]
    if img_sim is not None:
        signals.append((img_sim, 0.20))
    if attr_score is not None:
        signals.append((attr_score, 0.10))
    if geo_score is not None:
        signals.append((geo_score, 0.05))
    w_sum = sum(w for _, w in signals)
    raw = sum(v * w for v, w in signals) / w_sum
    return max(0.0, raw - contradictions * 0.12)


async def run_evaluation() -> dict[str, object]:
    settings = get_settings()
    text_embedder = get_text_embedder()
    image_embedder = get_image_embedder()

    all_reports = list(HELD_OUT_CANDIDATES) + [q.query for q in HELD_OUT_QUERIES]
    text_vecs: dict[str, list[float]] = {}
    img_vecs: dict[str, list[float]] = {}
    text_latencies_ms: list[float] = []
    img_latencies_ms: list[float] = []

    for rep in all_reports:
        t0 = time.perf_counter()
        text_vecs[rep.report_id] = list(await text_embedder.embed_text(_compose_text(rep)))
        text_latencies_ms.append((time.perf_counter() - t0) * 1000.0)

        if image_embedder is not None and rep.image_specs:
            per_img: list[list[float]] = []
            for spec in rep.image_specs:
                raw_bytes = render_synthetic_item_image(spec)
                t1 = time.perf_counter()
                per_img.append(list(await image_embedder.embed_image_bytes(raw_bytes)))
                img_latencies_ms.append((time.perf_counter() - t1) * 1000.0)
            avg = [sum(col) / len(per_img) for col in zip(*per_img)]
            img_vecs[rep.report_id] = _l2_normalize(avg)

    modes = [
        "text_only",
        "image_only",
        "metadata_only",
        "text_plus_image",
        "hybrid_v1_45_20",
        "hybrid_hypothesis_35_35",
    ]
    ablations: dict[str, dict[str, float]] = {}

    for mode in modes:
        p_at_1 = 0.0
        p_at_3 = 0.0
        p_at_5 = 0.0
        r_at_3 = 0.0
        r_at_5 = 0.0
        mrr = 0.0
        n = float(len(HELD_OUT_QUERIES))

        for item in HELD_OUT_QUERIES:
            q = item.query
            rel = set(item.relevant_ids)
            scored: list[tuple[str, float]] = []
            for cand in HELD_OUT_CANDIDATES:
                if cand.category != q.category and cand.category != "OTHER" and q.category != "OTHER":
                    continue
                t_sim = _cosine(text_vecs[q.report_id], text_vecs[cand.report_id])
                i_sim = (
                    _cosine(img_vecs[q.report_id], img_vecs[cand.report_id])
                    if q.report_id in img_vecs and cand.report_id in img_vecs
                    else None
                )
                cat_s, attr_s, geo_s, temp_s, contr = _metadata_scores(q, cand)
                score = _score_mode(mode, t_sim, i_sim, cat_s, attr_s, geo_s, temp_s, contr)
                scored.append((cand.report_id, score))

            scored.sort(key=lambda x: x[1], reverse=True)
            ranked_ids = [cid for cid, _ in scored]

            if ranked_ids[:1] and ranked_ids[0] in rel:
                p_at_1 += 1.0
            hits_3 = sum(1 for cid in ranked_ids[:3] if cid in rel)
            hits_5 = sum(1 for cid in ranked_ids[:5] if cid in rel)
            p_at_3 += hits_3 / 3.0
            p_at_5 += hits_5 / 5.0
            r_at_3 += hits_3 / len(rel)
            r_at_5 += hits_5 / len(rel)

            for idx, cid in enumerate(ranked_ids, start=1):
                if cid in rel:
                    mrr += 1.0 / idx
                    break

        ablations[mode] = {
            "precision_at_1": round(p_at_1 / n, 4),
            "precision_at_3": round(p_at_3 / n, 4),
            "precision_at_5": round(p_at_5 / n, 4),
            "recall_at_3": round(r_at_3 / n, 4),
            "recall_at_5": round(r_at_5 / n, 4),
            "mrr": round(mrr / n, 4),
        }

    report = {
        "models": {
            "text_provider": settings.text_provider,
            "text_model": text_embedder.model_name,
            "text_model_version": text_embedder.model_version,
            "text_dimensions": text_embedder.dimensions,
            "image_provider": settings.image_provider,
            "image_model": image_embedder.model_name if image_embedder else None,
            "image_model_version": image_embedder.model_version if image_embedder else None,
            "image_dimensions": image_embedder.dimensions if image_embedder else None,
        },
        "held_out_queries": len(HELD_OUT_QUERIES),
        "held_out_candidates": len(HELD_OUT_CANDIDATES),
        "latency_ms": {
            "text_mean_ms": round(sum(text_latencies_ms) / len(text_latencies_ms), 2),
            "image_mean_ms": round(sum(img_latencies_ms) / len(img_latencies_ms), 2)
            if img_latencies_ms
            else 0.0,
        },
        "ablations": ablations,
    }

    out_path = Path(__file__).resolve().parent / "results.json"
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    result = asyncio.run(run_evaluation())
    print(json.dumps(result, indent=2))
