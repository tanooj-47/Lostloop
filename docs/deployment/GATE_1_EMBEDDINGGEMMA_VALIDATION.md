# LostLoop â€” Gate 1 Final Benchmark Audit (`@cf/google/embeddinggemma-2`)

**Date:** December 21, 2026
**Repository Commit (`HEAD`):** `a72990a3171dea2cb58da4970c462e95de5a473e` (`main...origin/main`)
**Scope:** Evaluation and audit only. No production code, dependencies, schemas, migrations, or cloud resources were modified.

---

## 1. Fair Synthetic Hybrid Comparison & Methodology Audit

Inspected [eval_embeddinggemma2.py](<scratch>/eval_embeddinggemma2.py), [real_photo_eval.py](../../services/ai/eval/real_photo_eval.py), [run_eval.py](../../services/ai/eval/run_eval.py), and [dataset.py](../../services/ai/eval/dataset.py):

- **CO3D Real-Photo Protocol (`40q / 40c`):** Identical across `real_photo_eval.py` and `eval_embeddinggemma2.py` (`title . description . category <cat>`, L2-normalized cosine, `hybrid_v1` weights `0.45 / 0.20 / 0.15`).
- **Synthetic Protocol (`120q / 520c`) Alignment Fix:**
  - Previously, `eval_embeddinggemma2.py` omitted category pre-filtering, `attribute (0.10)`, `geo (0.05)`, `temporal (0.05)`, and `-0.12 * contradictions` when scoring Synthetic `hybrid_v1`.
  - `eval_embeddinggemma2.py` has now been updated to import and call `_eval_queries` directly from [run_eval.py](../../services/ai/eval/run_eval.py#L172-L233) with `["text_only", "image_only", "text_plus_image", "hybrid_v1_45_20"]`.
  - **Execution Status:** `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are not set in this agent session's environment, so the updated `--synthetic-only` run could not be executed from here. Run this command in your terminal with Cloudflare env vars set to obtain the exact apples-to-apples `hybrid_v1_45_20` score:
    ```powershell
    & "services\ai\.venv\Scripts\python.exe" "<scratch>/eval_embeddinggemma2.py" --dims 512 --synthetic-only
    ```

---

## 2. Leakage and Data-Integrity Findings (CO3D `1.000` Investigation)

Audited `%TEMP%\lostloop_co3d\manifest.json` and all 80 `.jpg` files in `%TEMP%\lostloop_co3d\photos`:

| Check | Observed Value | Finding |
| :--- | :---: | :--- |
| Queries / Candidates | `40` / `40` | 10 identities Ã— 4 CO3D categories (`backpack`, `handbag`, `laptop`, `cellphone`) |
| Exact SHA-256 overlap (Q âˆ© C) | **`0`** | Zero exact-image leakage (40 unique Q + 40 unique C hashes) |
| `relevant_ids` per query | `min=1`, `max=1`, `missing=0` | Every query has exactly 1 valid ground-truth candidate |
| Identity overlap (`identity_id`) | `40` | Expected by design: `frames[0]` (query) vs `frames[len//2]` (candidate) |
| 32Ã—32 RGB pixel cosine (paired) | `mean=0.8793` (`0.5627`â€“`0.9941`) | Multi-view photos of the same object; **not** identical frames |

---

## 3. Apples-to-Apples Baseline Comparison

Baseline (`all-MiniLM-L6-v2@v1` 384d + `clip-vit-base-patch32@v1` 512d) was re-run locally (`HF_HUB_OFFLINE=1`) and matched the accepted Phase 8.1 baselines identically.

### A. CO3Dv2 Real-Photo Subset (`40q / 40c`) â€” Apples-to-Apples

| Mode | Model | P@1 | P@3 | R@1 | R@3 | R@5 | MRR |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `image_only` | CLIP 512d (Baseline) | 0.8000 | 0.3083 | 0.8000 | 0.9250 | 0.9750 | 0.8732 |
| `image_only` | **EmbeddingGemma 2 (512d)** | **1.0000** | **0.3333** | **1.0000** | **1.0000** | **1.0000** | **1.0000** |
| `text_only` | MiniLM 384d (Baseline) | 0.1000 | 0.1000 | 0.1000 | 0.3000 | 0.5000 | 0.2929 |
| `text_only` | EmbeddingGemma 2 (512d) | 0.1000 | â€” | â€” | â€” | 0.5000 | 0.2929 |
| `hybrid_v1` | MiniLM + CLIP (Baseline) | 0.8250 | 0.3167 | 0.8250 | 0.9500 | 0.9750 | 0.8919 |
| `hybrid_v1` | **EmbeddingGemma 2 (512d)** | **1.0000** | **0.3333** | **1.0000** | **1.0000** | **1.0000** | **1.0000** |

### B. Synthetic Held-Out Split (`120q / 520c`)

| Mode | Model | P@1 | R@5 | MRR | Status |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `text_only` | MiniLM 384d (Baseline) | **0.3333** | **0.8833** | **0.5557** | âœ… Apples-to-apples |
| `text_only` | EmbeddingGemma 2 (512d) | 0.3167 | **0.8833** | 0.5377 | âœ… Apples-to-apples |
| `image_only` | CLIP 512d (Baseline) | **0.1417** | **0.6833** | **0.3461** | âœ… Apples-to-apples |
| `image_only` | EmbeddingGemma 2 (512d) | 0.1333 | 0.6667 | 0.3317 | âœ… Apples-to-apples |
| `hybrid_v1_45_20` | MiniLM + CLIP (Baseline) | 0.3167 | 0.9000 | 0.5445 | âœ… Verified baseline |
| `hybrid_v1_45_20` | EmbeddingGemma 2 (512d) | *Pending `--synthetic-only` run* | *Pending* | *Pending* | Aligned in `eval_embeddinggemma2.py` |

---

## 4. Cross-Modal Quality Analysis

| Dataset | `text_to_image` (P@1 / R@5 / MRR) | `image_to_text` (P@1 / R@5 / MRR) | Baseline (MiniLM + CLIP) |
| :--- | :---: | :---: | :---: |
| **CO3D (40q / 40c)** | `0.1000` / `0.4000` / `0.2533` | `0.1000` / `0.5250` / `0.2806` | Not possible (disjoint spaces) |
| **Synthetic (120q / 520c)** | `0.0917` / `0.4167` / `0.2205` | `0.0667` / `0.2667` / `0.1543` | Not possible (disjoint spaces) |

Cross-modal scores are weak because CO3D uses generic category-level text and `eval_embeddinggemma2.py` did not apply task prefixes. Production `hybrid-v1` uses same-modality `TEXT`â†”`TEXT` and `IMAGE`â†”`IMAGE` retrieval, so cross-modal matching should **not** be enabled in production without dedicated task-prefix validation.

---

## 5. HNSW Scale Results (Measured on Local Docker PostgreSQL 16 + pgvector)

Executed `scratch/hnsw_eval_512d.mjs` in an isolated temporary database (`lostloop_gate1_hnsw_eval`, dropped cleanly after completion; `lostloop` DB untouched) using **512 dimensions for both TEXT and IMAGE** across 32 partial HNSW indexes (`8 categories Ã— 2 types Ã— 2 modalities`), `SEED = 20261220` (seeded unit-normalized 512d vectors, matching `run-hnsw-tuning.ts` methodology; 100k live Workers AI calls were not run).

- **10k Index Build Time (32 partial HNSW indexes):** `11.71 s`
- **50k Storage Footprint (100,000 Ã— 512d vectors):** Table `272 MB` + Indexes `263 MB` = **`535 MB` total** (fits within Neon Free's 1 GB limit for â‰¤50k reports).

| Scale | Modality | Config | Recall@10 | Recall@25 | Recall@50 | p50 (ms) | p95 (ms) | p99 (ms) |
| :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **10,000** | TEXT (512d) | Exact (seq scan) | 1.000 | 1.000 | 1.000 | 21.83 | 28.29 | 28.29 |
| **10,000** | TEXT (512d) | `ef_search = 400` | 1.000 | 1.000 | 1.000 | 26.06 | 61.48 | 61.48 |
| **10,000** | IMAGE (512d) | Exact (seq scan) | 1.000 | 1.000 | 1.000 | 35.23 | 86.54 | 86.54 |
| **10,000** | IMAGE (512d) | `ef_search = 400` | 1.000 | 1.000 | 1.000 | 20.53 | 24.94 | 24.94 |
| **50,000** | TEXT (512d) | Exact (seq scan) | 1.000 | 1.000 | 1.000 | 91.68 | 160.46 | 160.46 |
| **50,000** | TEXT (512d) | `ef_search = 40` | 0.670 | 0.588 | 0.524 | 9.35 | 13.07 | 13.07 |
| **50,000** | TEXT (512d) | `ef_search = 200` | 0.920 | 0.896 | 0.878 | 16.27 | 22.10 | 22.10 |
| **50,000** | TEXT (512d) | **`ef_search = 400`** | **0.995** | **0.988** | **0.989** | **60.17** | **79.62** | **79.62** |
| **50,000** | IMAGE (512d) | Exact (seq scan) | 1.000 | 1.000 | 1.000 | 84.04 | 128.50 | 128.50 |
| **50,000** | IMAGE (512d) | `ef_search = 40` | 0.715 | 0.582 | 0.552 | 9.76 | 17.28 | 17.28 |
| **50,000** | IMAGE (512d) | `ef_search = 200` | 0.955 | 0.916 | 0.904 | 16.71 | 30.95 | 30.95 |
| **50,000** | IMAGE (512d) | **`ef_search = 400`** | **1.000** | **1.000** | **1.000** | **90.00** | **171.24** | **171.24** |

**Comparison to Phase 8.1 Baseline (50k, `ef_search = 400`):** Text 512d (`0.989` Recall@50) exceeds the 384d MiniLM baseline (`0.970`), and Image 512d (`1.000` Recall@50) exceeds the 512d CLIP baseline (`0.965`).

---

## 6. Embedding Compatibility & Migration Strategy (Design Only)

Replacing `all-MiniLM-L6-v2@v1` (384d) + `clip-vit-base-patch32@v1` (512d) with unified `@cf/google/embeddinggemma-2` (512d):

1. **Versioning (`report_embedding_versions`):** `report_embedding_versions` stores `vector_data vector` (unconstrained) with `(report_id, modality, model, model_version)` unique key and `is_active` boolean. Use `model = '@cf/google/embeddinggemma-2'`, `model_version = 'embeddinggemma-2@v1-512d'`, `dimensions = 512` for both `TEXT` and `IMAGE` modalities.
2. **HNSW Index Strategy (New Migration `0015`):** `0011_retrieval_prefilter_hnsw_by_type.sql` hardcodes `model = 'sentence-transformers/all-MiniLM-L6-v2'` (`vector(384)`) and `model = 'openai/clip-vit-base-patch32'` (`vector(512)`). Migration `0015` must create **32 new partial HNSW indexes** (`vector(512)`, `vector_cosine_ops`) filtered on `model = '@cf/google/embeddinggemma-2'` across the 8 categories Ã— 2 report types Ã— 2 modalities.
3. **Re-Embedding & Zero-Downtime Cutover:** Use `stageAndActivateEmbedding()` ([retrieval.ts](../../apps/api/src/services/matching/retrieval.ts#L90)) to backfill active reports without disturbing current `is_active = TRUE` rows until ready. On Neon Free (1 GB), drop legacy MiniLM/CLIP HNSW indexes once cutover is verified to stay well below 1 GB.
4. **Retrieval & Scoring:** Keep `TEXT`â†”`TEXT` and `IMAGE`â†”`IMAGE` queries separate in `matching.service.ts` (matching `vector(512)` cast) and recalibrate `MATCH_MIN_SCORE` / `MATCH_NOTIFY_MIN_SCORE` against EmbeddingGemma 2's cosine distribution.

---

## 7. Latency, Neurons & Zero-Cost Capacity Assessment

- **Measured Run:** `313` text (`9,056` tokens, `28.93/req`), `109` image (`28,872` tokens, `264.88/req`), total `37,928` tokens = **`5.8409` Neurons**, `0` retries, `0` failures, `p50 = 1,237.27 ms`, `p95 = 3,718.30 ms`, `mean = 1,589.30 ms`.
- **Capacity:** `~0.045â€“0.091` Neurons/report (<0.5% of 10,000/day cap even at 500 reports/day). Resend (100 emails/day) and Neon (1 GB / 100 CU-hrs) are the real $0 limits (~40 reports/day).
- **Async Requirement:** `1.2â€“3.7s` REST latency requires keeping embedding calls strictly asynchronous in background matching.

---

## 8. Git Integrity Note

- `git diff services/ai/eval/results.json` shows **only** `latency_ms.text_mean_ms` (`10.32` â†’ `79.69`) and `latency_ms.image_mean_ms` (`49.22` â†’ `394.0`) changed from running `run_eval.py` locally; all evaluation metrics are identical. Preserved without resetting.

---

## 9. Final Gate 1 Recommendation: **CONDITIONAL GO**

- **Model quality & 512d HNSW scale are validated** (`1.000` CO3D P@1/R@5/MRR; `0.989` TEXT & `1.000` IMAGE 50k HNSW Recall@50 at `ef_search=400`; `535 MB` 50k DB footprint).
- **Remaining pre-migration checks:** (1) Run the 1-line `--synthetic-only` command above to confirm aligned `hybrid_v1_45_20` on Synthetic, and (2) calibrate `MATCH_MIN_SCORE` / `MATCH_NOTIFY_MIN_SCORE` before production cutover.

**Awaiting your approval before beginning Gate 2 implementation.**

---

## 10. Transition to Gate 2

Gate 2 implementation was approved and completed in [GATE_2_AI_MIGRATION_REPORT.md](../../docs/deployment/GATE_2_AI_MIGRATION_REPORT.md). Production remains on `AI_PROVIDER=http` (MiniLM + CLIP) until shadow backfill and final cutover approval.
