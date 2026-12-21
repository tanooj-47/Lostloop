# LostLoop â€” Gate 2 Final Acceptance & Defect Closure Report

**Date:** December 21, 2026
**Base Commit (`HEAD`):** `a72990a3171dea2cb58da4970c462e95de5a473e` (`main...origin/main`)
**Final Acceptance Status:** **ACCEPTED**
*(All required checks passed: implementation, DB migrations `0001`â€“`0015`, outbox durability, backfill, rollback, 32-HNSW index query plans, unit/build/lint/typecheck suites, **5/5 Playwright E2E tests**, and **live TypeScript `WorkersAiClient` text + image + auth-error smoke tests** against Cloudflare Workers AI `@cf/google/embeddinggemma-2`.)*

---

## 1. Defect Closure & `app.test.ts` Root Cause

1. **`app.test.ts` `beforeAll` 10s Timeout (Resolved):**
   - **Root Cause:** Running `vitest run` without `--no-file-parallelism` caused 5 Vitest worker threads to concurrently transform and import `app.ts` (all v1 routes, `argon2`, `bullmq`, `zod`, `multer`, `nodemailer`), saturating Windows CPU/disk I/O and pushing `await import("./app.js")` past Vitest's 10,000 ms `hookTimeout`.
   - **Verification:** Running with `--no-file-parallelism` (matching `apps/api/package.json`) passes `src/app.test.ts` (`4/4` tests) in `6.17s`â€“`7.77s`, and all 5 API unit/app files (`28/28` tests) pass cleanly.
2. **PostgreSQL Parameter Type Inference Defect in `matching/queue.ts` (Found & Fixed):**
   - **Root Cause:** During live isolated PostgreSQL testing, `UPDATE matching_jobs SET status = $2, next_run_at = CASE WHEN $2 = 'PENDING' ...` failed with a PostgreSQL parameter type mismatch when `executeClaimedMatchingJob` handled a failure, leaving the failed job in `PROCESSING`.
   - **Fix:** Explicitly cast `$2::text` in `apps/api/src/services/matching/queue.ts` (`SET status = $2::text` and `CASE WHEN $2::text = 'PENDING'`), rebuilt `@lostloop/api`, and re-verified retry (`PENDING`) and dead-letter (`FAILED`) transitions in PostgreSQL.

---

## 2. Database Integration, Backfill & Rollback Evidence (Isolated DB `lostloop_gate2_verify`)

Executed `verify_gate2_db.mjs` against a disposable PostgreSQL 16 + pgvector + PostGIS database (`lostloop_gate2_verify`, dropped cleanly after completion; running `lostloop` DB untouched):

- **Migrations & Idempotency:** Applied `0001`â€“`0015` (`15` migrations); re-running `runMigrations()` applied `0` migrations.
- **Matching Outbox (`matching_jobs`):**
  - Duplicate `dedupe_key` prevented (`jA` created, `jB === null`).
  - Concurrent `Promise.all([processNextMatchingJob("w1"), processNextMatchingJob("w2")])` claimed distinct jobs via `FOR UPDATE SKIP LOCKED` and completed both.
  - Stale-lock recovery reclaimed a `PROCESSING` job locked 10 minutes ago and completed it.
  - Transient `503` error transitioned job `attempts=1` â†’ `PENDING` with backoff, then `attempts=2` â†’ `FAILED` (dead-letter) with `last_error = "Simulated 503"`.
- **Controlled Backfill (`runControlledBackfill`):**
  - Keyset-paginated (`batchSize=2`, `activate=false`): Batch 1 (`scanned=2, staged=1, failed=1` on simulated 503), Batch 2 (`scanned=2, staged=2, failed=0, hasMore=false`), Recovery Batch 3 (`scanned=1, staged=1, failed=0`), Batch 4 (`scanned=0` â€” resumable).
  - Existing active `all-MiniLM-L6-v2@v1` embeddings (`4/4`) remained `is_active = TRUE` throughout shadow backfill.
- **Version Isolation & Complete Rollback:**
  - Inactive `@cf/google/embeddinggemma-2` rows returned `0` hits before activation.
  - Activating `embeddinggemma-2@v1-512d` (`4` rows) returned both `FOUND` reports via `retrieveMultimodalCandidates`.
  - Rolling back via `activateEmbeddingModelVersion` to `all-MiniLM-L6-v2@v1` (`4` rows) restored MiniLM retrieval (`2` `FOUND` hits) with zero contamination from 512d records.

### Operational Rollback Procedure
1. Set `AI_PROVIDER=http` in server environment and restart API/worker.
2. Run `activateEmbeddingModelVersion` for `TEXT` (`sentence-transformers/all-MiniLM-L6-v2`, `all-MiniLM-L6-v2@v1`) and `IMAGE` (`openai/clip-vit-base-patch32`, `clip-vit-base-patch32@v1`).
3. Pending `matching_jobs` automatically re-process under the restored MiniLM + CLIP provider.

---

## 3. 32 HNSW Indexes Audit (`EXPLAIN (ANALYZE, BUFFERS)` & Storage)

- **Justification:** `retrieveMultimodalCandidates` ([matching.service.ts](../../apps/api/src/services/matching/matching.service.ts#L310-L357)) filters by `modality` (`TEXT|IMAGE`), `category` (`8` values), `report_type` (`LOST|FOUND`), `model = '@cf/google/embeddinggemma-2'`, `status = 'READY'`, `is_active = TRUE`, `report_status = 'OPEN'`, and `deleted_at IS NULL`. Splitting across `2 Ã— 8 Ã— 2 = 32` partial indexes matches `0011` and guarantees 0% post-filtering.
- **Query Plan (`EXPLAIN (ANALYZE, BUFFERS)`):** Selected `Index Scan using idx_rev_text_gemma2_hnsw_wallet_bag_found on report_embedding_versions v` (`Buffers: shared hit=4`, `Execution Time: 0.359 ms`).
- **Storage (Measured vs. Estimated):**
  - *Measured (empty 32 indexes in `lostloop_gate2_verify`):* **`512 kB`** (`16 kB` Ã— 32).
  - *Measured (50k synthetic 512d TEXT+IMAGE benchmark from Gate 1):* Table `272 MB` + 32 HNSW indexes `263 MB` = **`535 MB`**.
  - *Neon Free 1 GB Impact (Estimated):* Retaining both MiniLM+CLIP (~`484 MB` + `228 MB` indexes at 50k) and EmbeddingGemma 2 (`535 MB` at 50k) simultaneously **exceeds 1 GB**. On Neon Free, shadow backfill must either run well below 50k reports or drop legacy MiniLM/CLIP HNSW indexes once cutover is verified.

---

## 4. Live Workers AI Compatibility (`WorkersAiClient` Smoke Test â€” PASSED)

- **Credentials:** `CLOUDFLARE_ACCOUNT_ID`: **present**, `CLOUDFLARE_API_TOKEN`: **present** (loaded from local `.env`, values never printed or committed).
- **Live Text Request (`WorkersAiClient.embedText`):**
  - `provider`: `"cloudflare_workers_ai"`, `model`: `"@cf/google/embeddinggemma-2"`, `modelVersion`: `"embeddinggemma-2@v1-512d"`
  - `dimensions`: `512`, `norm`: `1`, `allFinite`: `true`, **latency: `1,079.66 ms`**
- **Live Image Request (`WorkersAiClient.embedImage` on `cellphone_112_13311_26025_c.jpg`, `1,192 B`):**
  - `provider`: `"cloudflare_workers_ai"`, `model`: `"@cf/google/embeddinggemma-2"`, `modelVersion`: `"embeddinggemma-2@v1-512d"`
  - `dimensions`: `512`, `norm`: `1`, `allFinite`: `true`, **latency: `849.32 ms`**
- **Error Handling Check:** Invalid-token probe returned `WorkersAiError` with `code: "AUTH_ERROR"`, `statusCode: 401`, `retryable: false` (1 attempt, no retries), and `leaksSecrets: false`.

---

## 5. Regression & E2E Test Summary

| Suite | Result | Count / Details |
| :--- | :---: | :--- |
| `pnpm -r typecheck` | âœ… **Pass** | `shared`, `api`, `web` |
| `pnpm -r lint` | âœ… **Pass** | `shared`, `api`, `web` |
| `pnpm -r build` | âœ… **Pass** | `shared`, `api`, `web` |
| `packages/shared` (`vitest`) | âœ… **Pass** | `1/1` (`constants.test.ts`) |
| `apps/web` (`vitest`) | âœ… **Pass** | `23/23` across 8 test files |
| `apps/api` (`vitest --no-file-parallelism`) | âœ… **Pass** | `28/28` across 5 files (`app.test.ts` 4, `workers-ai-client.test.ts` 7, `env.test.ts` 9, `scoring.test.ts` 6, `metrics.test.ts` 2) |
| `services/ai` (`pytest`, `HF_HUB_OFFLINE=1`) | âœ… **Pass** | `8/8` (`test_embeddings.py`, `test_health.py`, `test_real_photo_eval.py`) |
| Isolated DB `verify_gate2_db.mjs` | âœ… **Pass** | Migrations `0001`â€“`0015`, idempotency, backfill, rollback, `matching_jobs`, `EXPLAIN` |
| **Playwright E2E (`lostloop-e2e-verify`)** | âœ… **5/5 Pass (`45.6s`)** | Isolated Compose stack on `:18088` (`AUTH_RATE_LIMIT_MAX=200`, `PG_CONTAINER=lostloop-e2e-verify-postgres-1`, `PG_USER=lostloop`, `PG_DB=lostloop`, `PLAYWRIGHT_API_URL=http://localhost:18088/api/v1`, `MAILPIT_URL=http://localhost:8025/api/v1`); torn down cleanly (`down -v`). Production `AUTH_RATE_LIMIT_MAX=20` untouched. |

---

## 6. Final Git Status

`## main...origin/main`
Modified: `.env.example`, `apps/api/src/config/env.test.ts`, `apps/api/src/config/env.ts`, `apps/api/src/routes/v1/health.routes.ts`, `apps/api/src/services/ai-client.ts`, `apps/api/src/services/matching/matching.service.ts`, `apps/api/src/services/matching/queue.ts`, `apps/api/src/services/matching/retrieval.ts`, `services/ai/eval/results.json` (preserved).
Untracked: `0015_embeddinggemma_and_matching_outbox.sql`, `gate2_migration.integration.test.ts`, `backfill.ts`, `workers-ai-client.test.ts`, `workers-ai-client.ts`, `docs/deployment/`.

**Stopping here. Awaiting your approval before Gate 3 or live Cloudflare `WorkersAiClient` smoke verification.**
