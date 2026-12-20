# LostLoop Phase 8 & 8.1 — Multimodal AI Retrieval, Safe Versioned Re-Embedding & Evaluation

This document describes the LostLoop multimodal matching engine (`hybrid-v1`), upgraded in Phase 8 with pretrained Sentence Transformers & CLIP models and in Phase 8.1 with independent multimodal pgvector candidate retrieval, safe atomic embedding activation, and expanded held-out + PostgreSQL retrieval evaluation.

## 1. Selected Pretrained Models & Measured CPU Latency

| Modality | Default Provider | Model | Model Version | Dimensions | CPU Latency (Measured) | Why Selected |
|---|---|---|---|---|---|---|
| **Text** | `sentence_transformers` | `sentence-transformers/all-MiniLM-L6-v2` | `all-MiniLM-L6-v2@v1` | `384` | `10.32 ms` mean | Compact (~90 MB), strong semantic paraphrase/synonym retrieval (`wallet` ↔ `billfold`, `earbuds` ↔ `AirPods`), fast CPU inference, 384-dim unit L2 vectors. |
| **Image** | `clip_transformers` | `openai/clip-vit-base-patch32` | `clip-vit-base-patch32@v1` | `512` | `49.22 ms` mean | Standard multimodal vision encoder (`CLIPVisionModelWithProjection`) feasible on CPU without GPU, captures object shape/material/color across multiple report images. |

- **Model Loading & Startup**: Models are loaded once at FastAPI startup (`AI_PRELOAD_MODELS=true`) via `services/ai/app/services/embeddings/registry.py` and cached in memory across requests.
- **Explicit Fallback Policy**: `local_semantic` (`local-hash-v1`) and `local_visual` (`local-hist-v1`) remain available *only* when explicitly configured via `AI_TEXT_PROVIDER` / `AI_IMAGE_PROVIDER`. Model load failures return HTTP `502` and mark `/health` as `"degraded"` rather than silently masquerading a fallback vector as a pretrained model embedding.
- **No Facial Recognition**: CLIP is used strictly for lost/found object similarity; no biometric or facial recognition is implemented.

## 2. Genuine Multimodal Candidate Retrieval (`apps/api/src/services/matching/retrieval.ts`)

Instead of retrieving candidates by text similarity alone and only using image similarity during reranking, `processReportMatching` runs **two independent pgvector retrieval paths** against `report_embedding_versions`:

1. **Path A — Text Candidate Retrieval**: Retrieves up to `textCandidateLimit = 50` eligible opposite-type `OPEN` reports matching the active text `model`, `model_version`, and `dimensions` ordered by cosine distance (`(vector_data::vector(384)) <=> $1::vector(384)`).
2. **Path B — Image Candidate Retrieval**: Retrieves up to `imageCandidateLimit = 50` eligible opposite-type `OPEN` reports matching the active image `model`, `model_version`, and `dimensions` ordered by cosine distance (`(vector_data::vector(512)) <=> $1::vector(512)`).
3. **Deterministic Multimodal Union (`mergeMultimodalCandidates`)**: Deduplicates by report ID up to `mergedCandidateLimit = 75`, preserving `retrievalSource` (`TEXT_ONLY`, `IMAGE_ONLY`, or `BOTH`) so visually strong matches with sparse or non-overlapping text are never dropped before hybrid scoring. Complementary similarities (e.g., text similarity for `IMAGE_ONLY` leads when available) are filled in one batched query prior to `scoreMatchCandidate`.

## 3. Safe Versioned Re-Embedding & Atomic Activation (`0009_versioned_embeddings_safe.sql`)

- `report_embedding_versions` stores per-modality rows `(report_id, modality, provider, model, model_version, dimensions, content_hash, vector_data, status, is_active, error_message)` with a partial unique index `uq_rev_active_per_modality` enforcing at most one `is_active = TRUE` row per `(report_id, modality)`.
- **Two-Phase Atomic Swap (`stageAndActivateEmbedding`)**:
  1. Validates that the vector is finite (no `NaN`/`Infinity`) and matches `dimensions`.
  2. Stages the new version with `status = 'STAGED', is_active = FALSE` outside the swap.
  3. Inside a database transaction (`BEGIN` ... `COMMIT`), deactivates the previous `is_active = TRUE` row for `(report_id, modality)` and sets the new version to `status = 'READY', is_active = TRUE`.
  4. If inference, validation, or DB staging fails, the existing active `READY` embedding remains `is_active = TRUE` and usable for matching.
- **Independent Modality Upgrades & Notification Safety**:
  - `POST /api/v1/reports/reembed` (`requireAuth`, `requireCsrf`, `requireRole("MODERATOR", "ADMIN")`) calls `reembedOutdatedReports({ batchSize, modality })` supporting `"TEXT"`, `"IMAGE"`, or `"BOTH"`.
  - Re-embedding passes `skipNotifications: true` so model upgrades and resumable batch runs emit **zero duplicate user notifications**.
- **pgvector Partial HNSW Indexes**:
  - `idx_rev_text_minilm_hnsw` (384-dim `sentence-transformers/all-MiniLM-L6-v2`) and `idx_rev_image_clip_hnsw` (512-dim `openai/clip-vit-base-patch32`) on `report_embedding_versions`, plus `idx_rev_lookup` for exact active-version filtering.

## 4. Expanded Evaluation & Live PostgreSQL/pgvector Benchmark (`services/ai/eval/`)

### 4.1 Dataset Splits & Visual Corpus Disclosure

- `DEV`: 2 queries, 4 candidates (`services/ai/eval/dataset.py`).
- `VALIDATION`: 24 queries, 100 candidates.
- `HELD_OUT_TEST`: **120 queries, 520 candidates** across all 8 valid LostLoop categories (`ELECTRONICS`, `DOCUMENTS`, `KEYS`, `WALLET_BAG`, `CLOTHING`, `ACCESSORIES`, `BOOKS`, `OTHER`), including `strong_multimodal` (60), `image_only_sparse_text` (24), `text_only_no_image` (24), and `partial_metadata_multimodal` (12), plus 400 near-miss/cross-item distractors.
- **Visual Corpus**: All images are deterministic synthetic renders (`synthetic_pil_224x224` generated via `render_synthetic_item_image`) for 100% reproducibility and zero third-party licensing ambiguity; real-world smartphone photos with cluttered backgrounds and lighting variations will have higher variance than synthetic renders.

### 4.2 Ranking Ablation Results (`services/ai/eval/results.json`, 120 Held-Out Queries × 520 Candidates)

| Mode | Precision@1 | Precision@3 | Recall@3 | Recall@5 | MRR |
|---|---|---|---|---|---|
| `text_only` | `0.3333` | `0.2361` | `0.7083` | `0.8833` | `0.5557` |
| `image_only` | `0.1417` | `0.1361` | `0.4083` | `0.6833` | `0.3461` |
| `metadata_only` | `0.1333` | `0.1333` | `0.4000` | `0.5750` | `0.3214` |
| `text_plus_image` | `0.3417` | `0.2417` | `0.7250` | `0.9333` | `0.5686` |
| `hybrid_v1_45_20` | `0.3167` | `0.2306` | `0.6917` | `0.9000` | `0.5445` |
| `hybrid_hypothesis_35_35` | `0.3167` | `0.2306` | `0.6917` | `0.9000` | `0.5450` |

### 4.3 Live PostgreSQL/pgvector Retrieval Evaluation (`apps/api/src/eval/run-pgvector-eval.ts`, `pgvector-results.json`)

| Metric | Measured Value |
|---|---|
| `Text Recall@10` / `Recall@25` / `Recall@50` | `1.0000` / `1.0000` / `1.0000` |
| `Image Recall@10` / `Recall@25` / `Recall@50` (96 image queries) | `1.0000` / `1.0000` / `1.0000` |
| `Merged Recall@75` (120 queries) | `1.0000` |
| Discovery breakdown (`TEXT_ONLY` / `IMAGE_ONLY` / `BOTH` / `MISSED`) | `20.0%` (24) / `0.0%` (0) / `80.0%` (96) / `0.0%` (0) |
| Mean candidate counts (`text` / `image` / `merged`) | `50.0` / `50.0` / `65.53` |
| Live PostgreSQL query latency (`text mean / p95`, `image mean / p95`) | `2.23 ms / 3.06 ms`, `2.98 ms / 4.59 ms` |

- **Query Planner Observation (`EXPLAIN (ANALYZE, BUFFERS)`)**: On the 520-candidate corpus (with default `enable_seqscan = on`, as well as with `enable_seqscan = off`), PostgreSQL's planner chose `Bitmap Index Scan on idx_rev_lookup` + `top-N heapsort` (`Execution Time: 1.417 ms`–`1.532 ms` for image, `0.756 ms` for text) because scanning ~400–520 filtered rows in shared buffers is faster than HNSW graph traversal at this table size. The partial HNSW indexes (`idx_rev_text_minilm_hnsw`, `idx_rev_image_clip_hnsw`) are present and aligned with the query predicates for larger production row counts.
- **Live PostgreSQL `IMAGE_ONLY` Verification (`retrieval_and_reembed.integration.test.ts`)**: Verified with 55 `WALLET_BAG` text distractors saturating `textCandidateLimit = 50` plus an orthogonal-text target `FOUND` report with a matching image; Path A omitted the target (`50/50` distractors), Path B retrieved it, `mergeMultimodalCandidates` tagged it `IMAGE_ONLY`, and `report_matches` persisted `text_score = 0`, `image_score = 1`, `relevance_score = 0.526` (> `0.4`).

### 4.4 Pre-Filtered Per-Category/Type HNSW Scalability Benchmark (`apps/api/src/eval/run-hnsw-tuning.ts`, `hnsw-tuning-results.json`)

Migrations `0010_retrieval_prefilter_hnsw.sql` and `0011_retrieval_prefilter_hnsw_by_type.sql` denormalize `(report_type, category, report_status, deleted_at)` onto `report_embedding_versions` (kept in sync via DB triggers) and partition partial HNSW indexes per `(modality, category, report_type)`, eliminating post-filtering completely.

Measured using deterministic synthetic unit vectors (`seed = 20261220`, 20 queries/scale, `LIMIT 50`) against PostgreSQL `16.16` + `pgvector 1.0.0`.

- **Exact Recall@K Definition (`apps/api/src/eval/metrics.ts`)**: For every query, the ground-truth set `GT` is the fixed top-10 exact filtered cosine neighbors (`enable_indexscan = off`, `enable_bitmapscan = off`) under identical SQL filters. `Recall@K = |retrieved[:K] ∩ GT| / |GT|` for `K ∈ {10, 25, 50}`, enforcing `0 <= Recall@10 <= Recall@25 <= Recall@50 <= 1`.

| Scale | Modality | Configuration | R@10 | R@25 | R@50 | Mean | p50 | p95 | Planner |
|---|---|---|---|---|---|---|---|---|---|
| 520 | Text | `exact (seq scan)` | `1.000` | `1.000` | `1.000` | `58.53 ms` | `59.60 ms` | `96.13 ms` | `Seq Scan` |
| 520 | Text | `ef_search=40` | `1.000` | `1.000` | `1.000` | `2.66 ms` | `2.65 ms` | `3.35 ms` | `HNSW (idx_rev_text_minilm_hnsw_*)` |
| 520 | Image | `exact (seq scan)` | `1.000` | `1.000` | `1.000` | `58.85 ms` | `56.38 ms` | `102.29 ms` | `Seq Scan` |
| 520 | Image | `ef_search=40` | `1.000` | `1.000` | `1.000` | `3.09 ms` | `3.04 ms` | `4.63 ms` | `HNSW (idx_rev_image_clip_hnsw_*)` |
| 10,000 | Text | `exact (seq scan)` | `1.000` | `1.000` | `1.000` | `82.37 ms` | `86.30 ms` | `138.06 ms` | `Seq Scan` |
| 10,000 | Text | `ef_search=400 + relaxed_order` | `1.000` | `1.000` | `1.000` | `6.10 ms` | `6.09 ms` | `8.47 ms` | `HNSW (idx_rev_text_minilm_hnsw_*)` |
| 10,000 | Image | `exact (seq scan)` | `1.000` | `1.000` | `1.000` | `93.09 ms` | `94.06 ms` | `127.88 ms` | `Seq Scan` |
| 10,000 | Image | `ef_search=400 + relaxed_order` | `1.000` | `1.000` | `1.000` | `13.17 ms` | `8.80 ms` | `63.04 ms` | `HNSW (idx_rev_image_clip_hnsw_*)` |
| 50,000 | Text | `exact (seq scan)` | `1.000` | `1.000` | `1.000` | `55.66 ms` | `58.16 ms` | `66.67 ms` | `Seq Scan` |
| 50,000 | Text | `ef_search=40` | `0.655` | `0.655` | `0.655` | `5.17 ms` | `5.16 ms` | `8.75 ms` | `HNSW (idx_rev_text_minilm_hnsw_*)` |
| 50,000 | Text | `ef_search=100` | `0.800` | `0.800` | `0.800` | `8.08 ms` | `7.96 ms` | `10.87 ms` | `HNSW (idx_rev_text_minilm_hnsw_*)` |
| 50,000 | Text | `ef_search=200` | `0.910` | `0.910` | `0.910` | `8.89 ms` | `8.70 ms` | `15.91 ms` | `HNSW (idx_rev_text_minilm_hnsw_*)` |
| 50,000 | Text | `ef_search=400` | `0.970` | `0.970` | `0.970` | `12.62 ms` | `12.35 ms` | `24.23 ms` | `HNSW (idx_rev_text_minilm_hnsw_*)` |
| 50,000 | Text | `ef_search=400 + relaxed_order` | `0.970` | `0.970` | `0.970` | `13.99 ms` | `12.53 ms` | `25.17 ms` | `HNSW (idx_rev_text_minilm_hnsw_*)` |
| 50,000 | Image | `exact (seq scan)` | `1.000` | `1.000` | `1.000` | `73.76 ms` | `73.38 ms` | `84.81 ms` | `Seq Scan` |
| 50,000 | Image | `ef_search=40` | `0.585` | `0.585` | `0.585` | `5.68 ms` | `5.59 ms` | `7.75 ms` | `HNSW (idx_rev_image_clip_hnsw_*)` |
| 50,000 | Image | `ef_search=100` | `0.770` | `0.770` | `0.770` | `11.59 ms` | `9.63 ms` | `26.94 ms` | `HNSW (idx_rev_image_clip_hnsw_*)` |
| 50,000 | Image | `ef_search=200` | `0.890` | `0.890` | `0.890` | `11.69 ms` | `11.60 ms` | `18.86 ms` | `HNSW (idx_rev_image_clip_hnsw_*)` |
| 50,000 | Image | `ef_search=400` | `0.965` | `0.965` | `0.965` | `16.94 ms` | `15.69 ms` | `30.33 ms` | `HNSW (idx_rev_image_clip_hnsw_*)` |
| 50,000 | Image | `ef_search=400 + relaxed_order` | `0.965` | `0.965` | `0.965` | `16.14 ms` | `15.54 ms` | `26.42 ms` | `HNSW (idx_rev_image_clip_hnsw_*)` |

- **Production Setting**: `retrieveMultimodalCandidates` executes Path A and Path B inside `BEGIN READ ONLY` transactions with `SET LOCAL hnsw.ef_search = 400` and `SET LOCAL hnsw.iterative_scan = relaxed_order` against the per-`(category, report_type)` partial HNSW indexes (`UNION ALL` with `'OTHER'`), achieving **`Recall@50 = 0.970`** (TEXT, `25.17 ms` p95) and **`0.965`** (IMAGE, `26.42 ms` p95) at 50,000 candidates with zero connection-pool leakage.

### 4.5 Real-Photograph Instance-Level Evaluation (`services/ai/eval/real_photo_eval.py`, `co3d-real-photo-results.json`)

- **Dataset**: **Meta AI CO3Dv2 Multi-View Subset** (`https://github.com/facebookresearch/co3d`, **CC BY-NC 4.0** non-commercial evaluation license; fetched via `services/ai/eval/fetch_co3d_subset.py` into `%TEMP%\lostloop_co3d`, never redistributed in Git).
- **Composition & Leakage Controls**: **40 distinct physical object identities** across 4 everyday lost-and-found classes (`backpack`, `handbag`, `laptop`, `cellphone` — 10 physical instances each) × 2 widely separated camera viewpoints per instance (**80 real-world smartphone photographs**), with SHA-256 duplicate-hash rejection across query/candidate splits and intentionally generic text (`"Lost <type>"` vs `"Found <type>"`) so same-instance visual discrimination is isolated.
- **Measured Real-Photo Retrieval Results (`co3d-real-photo-results.json`)**:
  - `image_only` (`openai/clip-vit-base-patch32`): **`Precision@1 = 0.800`**, `Recall@3 = 0.925`, **`Recall@5 = 0.975`**, **`MRR = 0.8732`** (`WALLET_BAG` `R@5 = 1.000`, `ELECTRONICS` `R@5 = 0.950`).
  - `text_only` (generic category text): `Precision@1 = 0.100`, `Recall@5 = 0.500`, `MRR = 0.2929`.
  - `hybrid_v1`: **`Precision@1 = 0.825`**, `Recall@3 = 0.950`, **`Recall@5 = 0.975`**, **`MRR = 0.8919`**.
- **Failure Analysis**: The 7 top-1 errors (`co3d_lost_handbag_20_717_1427`, `co3d_lost_laptop_112_13260_23180`, etc.) occur when two different instances of the same item type share nearly identical color/silhouette under extreme 180° viewpoint changes; all but 1 (`97.5%`) still appear in the top 5 candidates. Note: CO3Dv2 is **CC BY-NC 4.0** (non-commercial evaluation only); any future commercial fine-tuning requires commercially licensed or user-consented photographs.

### 4.6 Missing-Signal vs. Measured-Zero Scoring Behavior

- `scoreMatchCandidate` distinguishes **`textSimilarity = null`** (unavailable text embedding -> `text` weight `0.45` excluded from normalization, `"text_similarity"` added to `missingSignals`, `scores.textScore = 0` for DB compatibility) from **measured `textSimilarity = 0`** (two orthogonal text embeddings -> `text` weight `0.45` included, `"text_similarity"` absent from `missingSignals`).
- In the persisted `IMAGE_ONLY` saturation test (`0.526`), both reports had active `TEXT` embeddings, so similarity enrichment measured `textSimilarity = 0` (`(0*0.45 + 1.0*0.20 + 1.0*0.15 + 1.0*0.10 + 1.0*0.05) / 0.95 = 0.526`). In the standalone test (`0.975`), `textSimilarity` was explicitly `null` (`(0.95*0.20 + 1.0*0.15 + 1.0*0.05) / 0.40 = 0.975`). Both behaviors are verified by unit and PostgreSQL integration tests.

### 4.7 Model Training Decision & Score Calibration

- **Decision (Retain Pretrained Models)**: Retain `sentence-transformers/all-MiniLM-L6-v2` (384-dim) and `openai/clip-vit-base-patch32` (512-dim) with structured metadata + hybrid reranking rather than fine-tuning on synthetic data. Fine-tuning without a large, legally licensed corpus of paired lost-and-found smartphone photographs risks overfitting to synthetic renders and degrading open-vocabulary generalization.
- **Future Fine-Tuning Requirements**: Contrastive / triplet fine-tuning (e.g., LoRA on CLIP vision projection + bi-encoder hard negatives) requires >= 2,000–5,000 verified same-instance lost/found object pairs across diverse lighting, angles, and occlusions, with session-disjoint train/validation/test splits.
- **Score Calibration**: `relevanceScore` (`[0, 1]`) is a **heuristic weighted ranking score**, *not* a statistically calibrated probability. Frontend surfaces label it `"Match Relevance Score"` / `"Match Score"` rather than `"Confidence"`. Calibration (e.g., Platt scaling / isotonic regression) requires labeled production match outcomes (`CLAIM_APPROVED` vs `DISMISSED`).

## 5. REST Endpoints (`/api/v1`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/matches` | Paginated matches for the authenticated user (`status`, `sort`, `page`, `limit`). |
| `GET` | `/api/v1/matches/:id` | Detailed side-by-side match with component scores and explanations. |
| `PATCH` | `/api/v1/matches/:id/viewed` | Mark a `SUGGESTED` match as `VIEWED`. |
| `PATCH` | `/api/v1/matches/:id/dismiss` | Dismiss a match (`DISMISSED`). |
| `GET` | `/api/v1/reports/:id/matches` | List matches associated with an owned report. |
| `POST` | `/api/v1/reports/:id/matches/refresh` | Trigger controlled reprocessing for an owned `OPEN` report. |
| `POST` | `/api/v1/reports/reembed` | (`MODERATOR`/`ADMIN`) Resumable batch re-embedding (`batchSize`, `modality`). |

## 6. AI Matching Operations Guide

- **Build, Typecheck & Lint**: `pnpm build && pnpm typecheck && pnpm lint`
- **Unit & PostgreSQL Integration Tests**:
  - `pnpm --filter @lostloop/shared test`
  - `pnpm --filter @lostloop/api test`
  - `pnpm --filter @lostloop/web test`
  - `.\services\ai\.venv\Scripts\python.exe -m pytest services\ai\tests -v`
- **Synthetic Model Evaluation (120 queries / 520 candidates)**:
  - `PYTHONPATH=services/ai .\services\ai\.venv\Scripts\python.exe -m eval.run_eval`
- **Live PostgreSQL Retrieval & HNSW Tuning Benchmarks**:
  - `pnpm --filter @lostloop/api exec tsx src/eval/run-pgvector-eval.ts`
  - `pnpm --filter @lostloop/api exec tsx src/eval/run-hnsw-tuning.ts`
- **User-Provided Real-Photograph Evaluation**:
  - `PYTHONPATH=services/ai .\services\ai\.venv\Scripts\python.exe -m eval.real_photo_eval --manifest path/to/manifest.json`
- **Model Upgrade & Recovery**:
  - Deploy new model version in `services/ai`, then invoke `POST /api/v1/reports/reembed` (`{ "batchSize": 25, "modality": "TEXT" | "IMAGE" | "BOTH" }`) repeatedly until `scanned: 0`. Failed reports leave prior `is_active = TRUE` rows intact and can be retried safely without emitting duplicate notifications.
- **High-Scale Roadmap (>25k Open Reports)**:
  - If open reports exceed ~25k–50k, denormalize `category`, `report_type`, and `status` onto `report_embedding_versions` (or partition partial HNSW indexes by category) to eliminate post-filter HNSW recall loss.
