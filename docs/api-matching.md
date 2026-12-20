# LostLoop Phase 8 — Pretrained AI Models, pgvector Retrieval & Evaluation

This document describes the upgraded Phase 8 multimodal matching engine: pretrained Sentence Transformers & CLIP models, versioned pgvector HNSW retrieval, resumable re-embedding, and measured evaluation results.

## 1. Selected Pretrained Models & Why

| Modality | Default Provider | Model | Model Version | Dimensions | CPU Latency (Measured) | Why Selected |
|---|---|---|---|---|---|---|
| **Text** | `sentence_transformers` | `sentence-transformers/all-MiniLM-L6-v2` | `all-MiniLM-L6-v2@v1` | `384` | `18.51 ms` mean | Compact (~90 MB), strong semantic paraphrase/synonym retrieval (`wallet` ↔ `billfold`, `earbuds` ↔ `AirPods`), fast CPU inference, 384-dim unit L2 vectors. |
| **Image** | `clip_transformers` | `openai/clip-vit-base-patch32` | `clip-vit-base-patch32@v1` | `512` | `96.54 ms` mean | Standard multimodal vision encoder (`CLIPVisionModelWithProjection`) feasible on 16-thread CPU without GPU, captures object shape/material/color across multiple report images. |

- **Model Loading & Startup**: Models are loaded once at FastAPI startup (`AI_PRELOAD_MODELS=true`) via `services/ai/app/services/embeddings/registry.py` and cached in memory across requests.
- **Explicit Fallback Policy**: `local_semantic` (`local-hash-v1`) and `local_visual` (`local-hist-v1`) remain available *only* when explicitly configured via `AI_TEXT_PROVIDER` / `AI_IMAGE_PROVIDER`. Model load failures return HTTP `502` and mark `/health` as `"degraded"` rather than silently masquerading a fallback vector as a pretrained model embedding.
- **No Facial Recognition**: CLIP is used strictly for lost/found object similarity; no biometric or facial recognition is implemented.

## 2. Embedding Versioning, Multi-Image Pooling & HNSW Retrieval (`0008_ai_versioned_embeddings.sql`)

- `report_embeddings` tracks `text_provider`, `text_model`, `text_model_version`, `text_dimensions`, `image_provider`, `image_model`, `image_model_version`, `image_dimensions`, and `embedding_status` (`PENDING`, `READY`, `FAILED`).
- **Version Isolation**: Candidate retrieval strictly filters on `re.text_model`, `re.text_model_version`, `re.text_dimensions`, and `re.embedding_status = 'READY'` (and likewise `image_model` + `image_model_version` + `image_dimensions` for image similarity) so legacy prototype vectors (`legacy-v1`) and new pretrained vectors are never mixed.
- **pgvector Partial HNSW Indexes**:
  - `idx_report_embeddings_text_minilm_hnsw`: HNSW cosine index on `(text_embedding::vector(384))` where `text_model = 'sentence-transformers/all-MiniLM-L6-v2'`.
  - `idx_report_embeddings_image_clip_hnsw`: HNSW cosine index on `(image_embedding::vector(512))` where `image_model = 'openai/clip-vit-base-patch32'`.
  - Verified with `EXPLAIN` (`SET enable_seqscan = off`) to use `Index Scan using idx_report_embeddings_text_minilm_hnsw`.
- **Multi-Image Pooling**: Reports with multiple photos embed each image via CLIP, average the L2-normalized vectors, and re-normalize to unit length, keyed by `sha256(storage_keys.join("|"))` in `image_content_hash`.

## 3. Controlled Resumable Re-Embedding

- `POST /api/v1/reports/reembed` (protected by `requireAuth`, `requireCsrf`, `requireRole("MODERATOR", "ADMIN")`) triggers `reembedOutdatedReports({ batchSize })`.
- Processes `OPEN`, non-deleted reports whose `report_embeddings` row is missing, not `READY`, or uses an older `text_model` / `text_model_version`. Repeated runs are idempotent (`scanned: 0` once caught up) and safe to resume after interruption.

## 4. Hybrid Ranking & Ablation Evaluation (`services/ai/eval/`)

Evaluation dataset (`services/ai/eval/dataset.py`) separates a development split (`DEV_QUERIES`) from a held-out evaluation split (`HELD_OUT_QUERIES`, 6 queries × 9 candidates) using deterministic synthetic item images and anonymized descriptions covering synonyms, hard negatives, missing images, incomplete descriptions, and missing metadata.

Measured held-out ablation results (`services/ai/eval/results.json`):

| Mode | Precision@1 | Precision@3 | Recall@3 | MRR |
|---|---|---|---|---|
| `text_only` | `1.0000` | `0.3333` | `1.0000` | `1.0000` |
| `image_only` | `0.8333` | `0.2778` | `0.8333` | `0.8667` |
| `metadata_only` | `1.0000` | `0.3333` | `1.0000` | `1.0000` |
| `text_plus_image` | `1.0000` | `0.3333` | `1.0000` | `1.0000` |
| `hybrid_v1_45_20` (`text 0.45, img 0.20, cat 0.15, attr 0.10, geo 0.05, temp 0.05`) | `1.0000` | `0.3333` | `1.0000` | `1.0000` |
| `hybrid_hypothesis_35_35` (`text 0.35, img 0.35, cat 0.15, geo 0.10, temp 0.05`) | `1.0000` | `0.3333` | `1.0000` | `1.0000` |

- **Limitations**: Synthetic evaluation split is small (6 held-out queries, 9 candidates) and uses rendered geometric item icons rather than real-world cluttered photographs; real-world noise, lighting, and occlusion will lower `image_only` and `text_only` scores compared to synthetic benchmarks. `hybrid-v1` is retained over the `35/35` hypothesis because it preserves explicit brand/color contradiction penalties (`-0.12`).

## 5. REST Endpoints (`/api/v1`)

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/matches` | Paginated matches for the authenticated user (`status`, `sort`, `page`, `limit`). |
| `GET` | `/api/v1/matches/:id` | Detailed side-by-side match with component scores and explanations. |
| `PATCH` | `/api/v1/matches/:id/viewed` | Mark a `SUGGESTED` match as `VIEWED`. |
| `PATCH` | `/api/v1/matches/:id/dismiss` | Dismiss a match (`DISMISSED`). |
| `GET` | `/api/v1/reports/:id/matches` | List matches associated with an owned report. |
| `POST` | `/api/v1/reports/:id/matches/refresh` | Trigger controlled reprocessing for an owned `OPEN` report. |
| `POST` | `/api/v1/reports/reembed` | (`MODERATOR`/`ADMIN`) Resumable batch re-embedding for outdated/missing report vectors. |
