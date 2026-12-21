# LostLoop â€” Zero-Cost Cloud Deployment Feasibility Report

**Date:** December 21, 2026
**Repository Commit (`HEAD`):** `a72990a3171dea2cb58da4970c462e95de5a473e` (`main...origin/main`, clean working tree)
**Scope:** Investigation and architecture decision only. No application code, dependencies, database schemas, or cloud resources were modified or provisioned.

---

## 1. Executive Conclusion

**Verdict: CONDITIONAL GO (Feasible at $0/month with strict quotas and two non-trivial caveats; NO-GO for 500 reports/day or unverified AI model swap without Phase 8.1 re-evaluation).**

LostLoop **can** be deployed publicly at a genuine **$0/month without a credit card** for low-to-moderate traffic (**10â€“50 reports/day**, and up to **~100 reports/day** if email notifications are budgeted), **provided** the architecture is adapted to eliminate three $0-tier blockers in the current stack:

1. **Local Disk Uploads (`LocalStorageProvider`)**: Render Free has an ephemeral filesystem. Persistent uploads require implementing an S3-compatible `StorageProvider` targeting **Backblaze B2** (10 GB always free, no credit card for private buckets).
2. **Self-Hosted Python AI Service (`services/ai`)**: Running `sentence-transformers/all-MiniLM-L6-v2` + `openai/clip-vit-base-patch32` requires ~1.5â€“2+ GB RAM, which exceeds all genuine $0 no-card container tiers (Render Free is 512 MB RAM). Replacing it with **Cloudflare Workers AI (`@cf/google/embeddinggemma-2`)** fits easily inside the 10,000 Neurons/day free quota (no card), **but its retrieval quality on LostLoop's matching tasks is currently UNVERIFIED** and requires running the Phase 8.1 evaluation harness before cutover.
3. **BullMQ + Upstash Redis Free**: BullMQ's idle polling across 3 queues (`lostloop-matching`, `lostloop-notifications`, `lostloop-detection`) consumes ~150kâ€“500k+ Redis commands/month even with zero users, risking exhaustion of Upstash's 500,000 commands/month cap. Furthermore, `notification_outbox` and `detection_jobs` are **already** backed by durable PostgreSQL outbox tables. Removing BullMQ in favor of PostgreSQL-backed outboxes + a free external/Cloudflare Worker cron trigger (or Cloudflare Queues) eliminates Redis entirely from the critical path.

**Hard Free-Tier Ceilings:**
- **Resend Free** hard-caps at **100 emails/UTC day** and **3,000 emails/month** â€” this is the **first quota to break** (around ~50â€“100 reports/day).
- **Render Free** spins down after **15 minutes of inactivity** (~30â€“60s cold start) and pools **750 instance hours/month** (enough for 1 service 24/7, not separate `api` + `worker` services).
- **Neon Free** caps at **1 GB storage** and **100 CU-hours/month** â€” 50,000 reports with HNSW indexes (~712 MB for embeddings + indexes alone) approaches the 1 GB ceiling.

---

## 2. Existing Architecture Findings

Inspected directly from the repository (`HEAD` `a72990a3`):

### 2.1 Runtime Stack & Deployment Topology
- **Monorepo (`pnpm` workspaces, Node `>=20.0.0`, `pnpm >=9.0.0`)**:
  - `apps/web`: React 19 + Vite 6 SPA (`@lostloop/web`), served via Nginx in `docker-compose.prod.yml`.
  - `apps/api`: Express 4.21 API (`@lostloop/api`, ESM TypeScript), `pg` 8.13, `argon2` 0.41 (native C++ addon), `jsonwebtoken`, `multer` 1.4, `nodemailer` 6.10, `ioredis` 5.4, `bullmq` 5.34, `express-rate-limit`, `helmet`, `zod`.
  - `packages/shared`: Shared TypeScript types and constants (`@lostloop/shared`).
  - `services/ai`: FastAPI + Uvicorn + PyTorch (`>=2.2.0`) + `sentence-transformers` (`>=3.0.0`) + `transformers` (`>=4.45.0`) + `Pillow`.
- **Production Docker Compose ([docker-compose.prod.yml](../../docker-compose.prod.yml))**: Runs 6 services (`postgres`, `redis`, `ai`, `api`, `worker`, `web`). `api` sets `RUN_WORKERS_IN_API=false` and `worker` runs `node dist/worker.js` sharing the `lostloop_uploads` volume.

### 2.2 AI Service, Embeddings & Matching
- **Current Models ([services/ai/app/core/config.py](../../services/ai/app/core/config.py))**:
  - Text: `sentence-transformers/all-MiniLM-L6-v2` (`all-MiniLM-L6-v2@v1`), **384 dimensions**, L2-normalized. Input composed as `title . description . category <cat> . brand <brand> . color <color>` with boilerplate stripping ([text.py](../../services/ai/app/services/embeddings/text.py)).
  - Image: `openai/clip-vit-base-patch32` (`clip-vit-base-patch32@v1`), **512 dimensions**, L2-normalized, max 5 MB upload, RGB-converted ([image.py](../../services/ai/app/services/embeddings/image.py)).
- **API Client ([apps/api/src/services/ai-client.ts](../../apps/api/src/services/ai-client.ts))**: Clean `AiClient` interface (`embedText`, `embedImage`) with 10s timeout.
- **Database Versioning & HNSW Indexes**:
  - `report_embedding_versions` ([0009_versioned_embeddings_safe.sql](../../apps/api/src/db/migrations/0009_versioned_embeddings_safe.sql)) supports atomic staging/activation (`is_active`, `model`, `model_version`, `dimensions`).
  - [0011_retrieval_prefilter_hnsw_by_type.sql](../../apps/api/src/db/migrations/0011_retrieval_prefilter_hnsw_by_type.sql) creates **32 partial HNSW indexes** (8 categories Ã— 2 report types Ã— 2 models) hardcoded to `vector(384)` for MiniLM and `vector(512)` for CLIP.
  - Retrieval ([matching.service.ts](../../apps/api/src/services/matching/matching.service.ts#L268)) sets `SET LOCAL hnsw.ef_search = 400`, retrieves top 50 text + top 50 image candidates, merges to 75 (`BOTH` gets +0.15 merge boost), and scores with `hybrid-v1` ([scoring.ts](../../apps/api/src/services/matching/scoring.ts)): weights `text=0.45`, `image=0.20`, `category=0.15`, `attribute=0.10`, `geo=0.05` (exponential decay on PostGIS `ST_Distance`), `temporal=0.05`, re-normalized over available signals minus `0.12` per brand/color contradiction.

### 2.3 Workers, Redis, Storage & Email
- **Background Workers ([apps/api/src/worker.ts](../../apps/api/src/worker.ts))**:
  1. `lostloop-matching` ([matching/queue.ts](../../apps/api/src/services/matching/queue.ts)): BullMQ queue, concurrency 2, 3 attempts, exponential backoff (2s), 5s-bucket `jobId` deduplication. **No PostgreSQL outbox table.**
  2. `lostloop-notifications` ([notifications/queue.ts](../../apps/api/src/services/notifications/queue.ts)): BullMQ queue, concurrency 3, 4 attempts, **backed by PostgreSQL `notification_outbox`** with a 60s recovery sweep (`recoverPendingOutboxEvents`).
  3. `lostloop-detection` ([detection-queue.service.ts](../../apps/api/src/services/admin/detection-queue.service.ts)): BullMQ queue, concurrency 2, **backed by PostgreSQL `detection_jobs`** using `FOR UPDATE SKIP LOCKED`, 30s polling, 5-minute stale-lock recovery, and 15-minute `SCHEDULED_RECONCILIATION` (hourly UTC dedupe).
- **Redis Usage**: Used **only** for BullMQ queues and `GET /api/v1/health/ready` ([redis.ts](../../apps/api/src/config/redis.ts)). Not used for sessions, rate limiting (`express-rate-limit` uses in-memory store), or caching.
- **Storage ([storage-provider.ts](../../apps/api/src/services/storage/storage-provider.ts))**: Clean 3-method interface (`saveImage`, `readImage`, `deleteImage`) used by `report.service.ts` and `claim.service.ts`. Currently `LocalStorageProvider` only.
- **Email ([email-provider.ts](../../apps/api/src/services/email/email-provider.ts))**: Clean `EmailProvider.sendEmail` interface, currently `SmtpEmailProvider` (`nodemailer`) or `InMemoryEmailProvider` (blocked in `NODE_ENV=production` by [env.ts](../../apps/api/src/config/env.ts#L87-L93)).
- **Production Environment Variables**: `NODE_ENV=production`, `DATABASE_URL`, `REDIS_URL`, `AI_SERVICE_URL`, `CORS_ORIGIN`, `APP_BASE_URL` (must be `https://`), `JWT_ACCESS_SECRET` (32+ chars, non-default), `COOKIE_SECURE=true`, `COOKIE_SAMESITE` (`none` if cross-origin frontend/API), `TRUST_PROXY=1`, `RUN_WORKERS_IN_API`, `EMAIL_PROVIDER=smtp`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `UPLOAD_DIR`, `EVIDENCE_UPLOAD_DIR`, `VITE_API_BASE_URL`.

---

## 3. Provider Comparison & Free-Tier Verification

| Component | Candidate Provider | Free Tier Allowance | Credit Card Required? | Auto-Billed Overages? | Suitability & Key Caveat |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Frontend** | **Cloudflare Pages** | Unlimited static bandwidth, 500 builds/mo | **No** | No (hard limits on Functions) | **Best choice.** Commercial use allowed; unlimited static egress. ([Docs](https://developers.cloudflare.com/pages/platform/limits/)) |
| **Frontend** | Vercel Hobby | 100 GB/mo bandwidth, 10 GB origin transfer | No | No (pauses/throttles) | **Not recommended.** Strictly non-commercial/personal use only. ([Docs](https://vercel.com/docs/limits/overview)) |
| **Database** | **Neon Free** | 1 GB storage, 100 CU-hours/mo (max 2 CU), 5 GB egress/mo | **No** | No (suspends on cap) | **Viable up to ~50k reports.** Auto-suspends after 5 min idle (~0.5â€“2s cold start). ([Docs](https://neon.tech/docs/introduction/plans)) |
| **AI Inference** | **Cloudflare Workers AI** (`@cf/google/embeddinggemma-2`) | 10,000 Neurons/day (resets 00:00 UTC); 154 Neurons / 1M tokens | **No** | No (fails with error until reset) | **Extremely generous quota**, accessible via REST API. **Retrieval quality unverified.** ([Docs](https://developers.cloudflare.com/workers-ai/platform/pricing/)) |
| **AI Inference** | Google Gemini API (AI Studio) | Free tier with RPM/RPD rate limits | No | No | Text embeddings only (no unified image+text embedding space for CLIP replacement). |
| **AI Inference** | Hugging Face Inference API | **$0 free tier discontinued** (requires PRO $9/mo or credits) | N/A | N/A | **Not free.** |
| **API Hosting** | **Render Free** | 512 MB RAM, 0.1 vCPU, 750 hrs/mo pooled, 100 GB egress | **No** | No (suspends at 750h) | **Best zero-rewrite API host.** Spins down after 15 min idle (~30â€“60s cold start); ephemeral disk. ([Docs](https://render.com/docs/free)) |
| **API Hosting** | Cloudflare Workers | 100k req/day, 10 ms CPU/req, 128 MB RAM | No | No | **Cannot run Express + `argon2` + `pg` + `multer` + `nodemailer` without full rewrite.** |
| **API Hosting** | Koyeb / Fly.io | Koyeb: 512 MB, 0.1 vCPU; Fly: $5/mo credit | **Yes** (Koyeb $29 hold; Fly card for monthly) | Fly: Yes (PAYG) | **Fails no-card / no-auto-bill requirement.** |
| **Background** | **Cloudflare Queues Free** | 10,000 ops/day, 24h retention, 128 KB max msg | **No** | No | **Not a BullMQ drop-in.** 24h retention drops messages if API/DB is down >24h; 10ms Worker CPU limit. ([Docs](https://developers.cloudflare.com/queues/platform/pricing/)) |
| **Redis** | Upstash Redis Free | 500k commands/mo, 250 MB, 10 GB bandwidth | **No** | No (rejects commands) | **Poor fit for BullMQ.** BullMQ idle polling exhausts 500k cmds/mo. ([Docs](https://upstash.com/docs/redis/overall/pricing)) |
| **Storage** | **Backblaze B2** | 10 GB always free, S3-compatible, egress free up to 3Ã— storage | **No** (for private buckets) | No if private/capped | **Best choice.** Private bucket accessed via API preserves no-card rule. ([Pricing](https://www.backblaze.com/cloud-storage/pricing)) |
| **Storage** | Cloudflare R2 | 10 GB/mo, 1M Class A, 10M Class B | **Yes** | **Yes** (PAYG) | **Fails no-card & no-auto-billing rules.** |
| **Email** | **Resend Free** | 3,000 emails/mo, **100 emails/UTC day hard cap** | **No** | No (rejects sends) | **Viable for 10â€“40 reports/day.** Supports SMTP & HTTP API. |

### 3.1 Neon Database Version Compatibility Audit
- **Neon Provisioned**: PostgreSQL **16.16**, pgvector **0.8.7**, PostGIS **3.3.10**.
- **Local Production Stack**: PostgreSQL 16.16, pgvector **1.0.0**, PostGIS **3.7.0**.
- **Compatibility Assessment**:
  - **pgvector 0.8.7 vs 1.0.0**: All LostLoop SQL migrations (`0001`â€“`0014`) and queries use `vector(384)`, `vector(512)`, `vector_cosine_ops`, `hnsw`, `SET LOCAL hnsw.ef_search = 400`, and `hnsw.iterative_scan` (introduced in pgvector **0.8.0**). These are **100% supported** in pgvector 0.8.7.
  - **PostGIS 3.3.10 vs 3.7.0**: LostLoop uses `geography(Point, 4326)`, `GIST (approximate_location)`, `ST_Distance`, `ST_MakePoint`, and `ST_SetSRID`. All are core PostGIS 3.x features **100% supported** in PostGIS 3.3.10.
  - **Real Bottleneck â€” Storage & Compute**: In [scalability-results.json](../../services/ai/eval/scalability-results.json), 50,000 candidate embeddings + HNSW indexes consumed **712 MB** (`484 MB` table + `98 MB` text HNSW + `130 MB` image HNSW). Neon Free's **1 GB** storage limit leaves <300 MB for all relational tables, audit logs, and WAL/bloatâ€”and a dual-model transition at 50k scale would **exceed 1 GB**.

---

## 4. Critical AI Evaluation (`@cf/google/embeddinggemma-2` vs MiniLM + CLIP)

### 4.1 Accepted Phase 8.1 Baseline
From the repository's existing evaluation artifacts:
- **Real-Photo Evaluation ([co3d-real-photo-results.json](../../services/ai/eval/co3d-real-photo-results.json))**: 40 CO3Dv2 queries / 40 candidates (80 images across `WALLET_BAG` and `ELECTRONICS`):
  - `image_only`: P@1 = `0.800`, P@3 = `0.3083`, R@1 = `0.800`, R@3 = `0.925`, R@5 = `0.975`, MRR = `0.8732`.
  - `text_only`: P@1 = `0.100`, R@1 = `0.100`, R@3 = `0.300`, R@5 = `0.500`, MRR = `0.2929`.
  - `hybrid_v1`: P@1 = `0.825`, P@3 = `0.3167`, R@1 = `0.825`, R@3 = `0.950`, R@5 = `0.975`, MRR = `0.8919`.
- **Synthetic Multimodal Held-Out Evaluation ([results.json](../../services/ai/eval/results.json))**: 120 queries / 520 candidates (`text_mean_ms = 10.32 ms`, `image_mean_ms = 49.22 ms`):
  - `hybrid_v1_45_20`: P@1 = `0.3167`, R@3 = `0.6917`, R@5 = `0.900`, MRR = `0.5445`.
  - `text_only`: R@5 = `0.8833`, MRR = `0.5557`. `image_only`: R@5 = `0.6833`, MRR = `0.3461`.
- **50,000-Candidate HNSW Benchmark ([hnsw-tuning-results.json](../../services/ai/eval/hnsw-tuning-results.json))**:
  - At `ef_search = 400`: **Text Recall@50 = `0.970`**, **Image Recall@50 = `0.965`**.

### 4.2 `@cf/google/embeddinggemma-2` Technical Profile & Unverified Metrics
- **Capabilities**: Unified multimodal embedding space (text + image via base64 data URI), **768 dimensions default** (Matryoshka Representation Learning supports **128, 256, 512**), 8,192-token context window (~260 tokens/image), 3,000 req/min rate limit, **154 Neurons / 1M input tokens**.
- **Why Metrics Cannot Be Measured Yet**: Per the strict execution boundaries of this study, no Cloudflare account/API token was provisioned and the CO3Dv2 real-photo dataset is not committed to Git ([real_photo_eval.py](../../services/ai/eval/real_photo_eval.py)). **No benchmark numbers for EmbeddingGemma 2 are fabricated.**
- **Required Verification Experiment (Before Any Migration)**:
  1. Provision a free Cloudflare account + Workers AI API token.
  2. Add a temporary isolated eval provider calling `POST https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/run/@cf/google/embeddinggemma-2` at 512 dims (and 768 dims).
  3. Run `services/ai/eval/run_eval.py` (120 synthetic queries / 520 candidates) and `services/ai/eval/real_photo_eval.py` (40 CO3Dv2 identities / 80 images) to measure: Text/Image/Hybrid Recall@1,3,5, Precision@1,3,5, MRR, `IMAGE_ONLY` discovery, cross-modal text-to-image / image-to-text retrieval, p50/p95 REST latency, and exact Neuron consumption.
  4. Re-run `apps/api/src/eval/run-hnsw-tuning.ts` at 50k candidates with 512-dim (and 768-dim) vectors to verify HNSW Recall@50 â‰¥ 0.965 at `ef_search = 400`.

### 4.3 Migration Impact of Switching to EmbeddingGemma 2
Adopting `@cf/google/embeddinggemma-2` **requires**:
1. **New embedding version**: e.g., `model = '@cf/google/embeddinggemma-2'`, `model_version = 'embeddinggemma-2@v1-512d'`.
2. **Database migration**: New partial HNSW indexes on `report_embedding_versions` (16 per-category/type indexes for `TEXT` and 16 for `IMAGE`, or unified) matching the chosen dimension (`512` or `768`).
3. **Re-embedding existing reports**: Backfill script over active `item_reports` (note: 50,000 reports Ã— ~380 tokens = ~19M tokens â‰ˆ **2,926 Neurons**, which fits in a single day's 10,000-Neuron free quota!).
4. **Scoring re-calibration**: Cosine similarity distributions of EmbeddingGemma 2 will differ from MiniLM + CLIP; `MATCH_MIN_SCORE` (`0.35`), `MATCH_NOTIFY_MIN_SCORE` (`0.60`), and `DEFAULT_SIGNAL_WEIGHTS` must be re-validated.
5. **Dual-model transition**: Supported natively by `report_embedding_versions.is_active`, but watch Neon's 1 GB storage cap during backfill.

---

## 5. Capacity & Quota Calculations

Assumptions per report: 1 text embedding (~100 tokens) + 1 image embedding (~280 tokens) = **~380 tokens/report** (~500 tokens conservative); 2 MB average image upload; ~2.5 transactional emails/report (match alerts, claim/handover, verification); ~50 API requests/report lifecycle.

| Metric / Resource | Free Quota (Hard Cap) | 10 Reports/Day (300/mo) | 50 Reports/Day (1.5k/mo) | 100 Reports/Day (3k/mo) | 500 Reports/Day (15k/mo) | Exhaustion Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Workers AI Neurons** | 10,000 / day | ~5 Neurons/day (0.05%) | ~25 Neurons/day (0.25%) | ~50 Neurons/day (0.5%) | ~250 Neurons/day (2.5%) | HTTP 429/quota error until 00:00 UTC; matching pauses. |
| **Cloudflare Queues** | 10,000 ops / day | ~120 ops/day (1.2%) | ~600 ops/day (6%) | ~1,200 ops/day (12%) | ~6,000 ops/day (60%) | Enqueue fails; 24h retention drops unconsumed msgs. |
| **API Requests (Render)** | 750 hrs/mo, 100 GB egress | ~500 req/day (~0.1 GB) | ~2.5k req/day (~0.5 GB) | ~5k req/day (~1 GB) | ~25k req/day (~5 GB) | Spins down at 15m idle; suspends if >750 hrs/mo. |
| **Neon Storage (1 yr)** | **1 GB** | ~3.6k reports (~60 MB) | ~18.2k reports (~270 MB) | ~36.5k reports (~540 MB) | ~182k reports (**~2.6 GB âŒ**) | **Writes fail** once 1 GB is reached (~100 days at 500/d). |
| **Neon Compute** | **100 CU-hrs/mo** | ~20â€“40 CU-hrs/mo | ~40â€“80 CU-hrs/mo | ~70â€“100 CU-hrs/mo (âš ï¸) | **>100 CU-hrs/mo âŒ** | **DB suspends** until next month! |
| **Upstash Redis (BullMQ)** | 500k cmds/mo | **~150kâ€“500k+ idle âŒ** | **Exceeds âŒ** | **Exceeds âŒ** | **Exceeds âŒ** | Commands rejected; BullMQ crashes/stalls. |
| **Backblaze B2 Storage** | **10 GB** (30 GB/mo egress) | ~600 MB/mo (~7.2 GB/yr) | ~3 GB/mo (36 GB/yr âŒ) | ~6 GB/mo (**Exceeds âŒ**) | ~30 GB/mo (**Exceeds âŒ**) | Requires paid tier >10 GB; private bucket blocks >cap. |
| **Resend Email** | **100/day, 3,000/mo** | ~25/day, ~750/mo âœ… | ~125/day (**Hits 100/d âŒ**) | ~250/day, ~7.5k/mo âŒ | ~1,250/day, ~37.5k/mo âŒ | Emails rejected; `notification_outbox` marks `FAILED`. |

---

## 6. Architecture Alternatives

### Option A â€” Minimal Changes (Render API + Render Worker + Upstash + External AI)
- **Topology**: Cloudflare Pages (`web`) â†’ Render Free (`api`) + Render Free (`worker`) + Upstash Redis (`BullMQ`) + Neon Free (`pg`) + Backblaze B2 (`S3`) + Resend (`SMTP`) + Workers AI (`@cf/google/embeddinggemma-2`).
- **Diagram**:
```mermaid
flowchart LR
  Web["Cloudflare Pages (SPA)"] --> API["Render Free: Express API"]
  API --> Neon["Neon Free (PG 16 + pgvector + PostGIS)"]
  API --> B2["Backblaze B2 (Private S3)"]
  API --> Upstash["Upstash Redis Free (BullMQ)"]
  Worker["Render Free: Worker"] --> Upstash
  Worker --> Neon
  Worker --> CF_AI["Cloudflare Workers AI (EmbeddingGemma 2)"]
  Worker --> Resend["Resend Free (SMTP)"]
```
- **Required Code Changes**: `S3StorageProvider` for Backblaze B2; `WorkersAiClient` implementing `AiClient`; HNSW migration for EmbeddingGemma 2.
- **Why It Fails $0/Month**:
  1. Running 2 Render Free services (`api` + `worker`) consumes **1,488 hrs/mo** vs **750 hrs/mo** limit (services suspend mid-month).
  2. Upstash Redis Free (500k cmds/mo) is exhausted by BullMQ idle polling.
- **Cost**: **$0/mo for ~15 days**, then **broken/suspended**. **NOT VIABLE.**

### Option B â€” Serverless-First (Cloudflare Workers + Queues + Workers AI + Neon + B2)
- **Topology**: Cloudflare Pages (`web`) â†’ Cloudflare Workers (`API` + `Queue Consumer` + `Cron Trigger`) â†’ Cloudflare Queues + Workers AI + Neon Free + Backblaze B2 + Resend HTTP API.
- **Diagram**:
```mermaid
flowchart LR
  Web["Cloudflare Pages (SPA)"] --> WorkerAPI["Cloudflare Worker (Hono API)"]
  WorkerAPI --> Neon["Neon Free (@neondatabase/serverless)"]
  WorkerAPI --> B2["Backblaze B2 (S3 REST)"]
  WorkerAPI --> CFQ["Cloudflare Queues Free"]
  CFQ --> WorkerConsumer["Cloudflare Worker (Consumer + Cron)"]
  WorkerConsumer --> CF_AI["Workers AI (EmbeddingGemma 2)"]
  WorkerConsumer --> Neon
  WorkerConsumer --> Resend["Resend HTTP API"]
```
- **Required Code Changes**: **Massive rewrite.** Must replace Express, `multer`, `argon2` (native C++ â†’ WebCrypto/PBKDF2 or WASM), `pg` (`@neondatabase/serverless`), `nodemailer` (Resend `fetch`), `LocalStorageProvider` (B2 S3), and all 3 BullMQ queues (CF Queues + Cron).
- **Compatibility & Security Risks**: 10 ms CPU limit per Worker request can be breached by Argon2 hashing or image base64 encoding; 24h Queue retention loses jobs on >24h Neon outage; high regression risk across all 11 integration test suites.
- **Latency & Capacity**: Near-zero API cold start (~5â€“20ms), Neon cold start ~0.5â€“2s. Capacity: 100k req/day, 10k queue ops/day.
- **Cost**: **$0/mo**, but **6â€“10 weeks of rewrite effort** and 10 ms CPU risk on password hashing.

### Option C â€” Hybrid (Recommended: Cloudflare Pages + Render Single-Service API w/ PG Outboxes + Workers AI + CF Worker Cron + B2 + Resend)
- **Topology**: Cloudflare Pages (`web`) â†’ Render Free (`api` with `RUN_WORKERS_IN_API=true` OR PG-outbox drain endpoint) + **Cloudflare Worker Cron** (pings `/api/v1/internal/cron/drain` every 5â€“15 min to keep DB outboxes drained even when Render sleeps) + Neon Free + Backblaze B2 + Cloudflare Workers AI + Resend.
- **Diagram**:
```mermaid
flowchart LR
  Web["Cloudflare Pages (SPA)"] --> API["Render Free: Express API (512MB, 750h/mo)"]
  Cron["Cloudflare Worker Cron (Free, 100k/d)"] -->|"Every 5m (wakes/drains)"| API
  API --> Neon["Neon Free (PG 16 + pgvector + PostGIS)"]
  API --> B2["Backblaze B2 (Private S3, 10GB Free)"]
  API --> CF_AI["Cloudflare Workers AI (EmbeddingGemma 2)"]
  API --> Resend["Resend Free (SMTP/API, 100/d)"]
```
- **Required Code Changes**:
  1. Implement `S3StorageProvider` (Backblaze B2) behind `StorageProvider`.
  2. Implement `WorkersAiClient` behind `AiClient` (calling Cloudflare Workers AI REST API).
  3. Add `matching_jobs` PostgreSQL outbox table (matching `notification_outbox` and `detection_jobs`), remove `bullmq`/`ioredis` dependency from critical path (keep Redis optional).
  4. Add authenticated internal cron/drain endpoint triggered by a tiny Cloudflare Worker Cron (so scheduled detection & outbox recovery still run reliably).
  5. Add migration for EmbeddingGemma 2 partial HNSW indexes (after benchmark validation).
- **Compatibility & Security**: Preserves Express, `argon2`, `pg`, `multer` (memoryStorage), `zod`, `helmet`, and all existing routes/auth/CSRF/cookies (`COOKIE_SAMESITE=none`, `COOKIE_SECURE=true` if cross-origin, or proxy `/api` via Cloudflare Pages Functions/redirects).
- **Latency & Cold Starts**: **30â€“60s cold start** on Render Free after 15 min idle (or mitigated if CF Cron pings every 10â€“14 min, though note Render's 750 hrs/mo = 24/7 for 1 service!).
- **Cost**: **$0/month** (no credit card required on any provider).

---

## 7. Exact Risks & Unresolved Questions

1. **Unverified AI Quality (Highest Risk)**: `@cf/google/embeddinggemma-2` has **not** been benchmarked on LostLoop's CO3Dv2 40-identity/80-image dataset or 120-query synthetic dataset. If `IMAGE_ONLY` discovery or `hybrid_v1` MRR drops significantly below CLIP+MiniLM (`0.8919` MRR on CO3Dv2), matching quality is compromised.
2. **Resend 100/day Email Cap**: Exhausted at ~50 reports/day; registration verification and password reset emails would fail until UTC midnight.
3. **Render Free Cold Starts & Memory**: 512 MB RAM is sufficient for Express + `multer` (5 MB max upload) if concurrency is bounded, but 30â€“60s cold starts degrade UX if Render sleeps.
4. **Neon 1 GB Storage & 100 CU-hours/mo**: 50k reports + HNSW indexes (~712 MB) approaches 1 GB; dual-model transition at 50k scale will exceed 1 GB.
5. **Cross-Origin Cookies**: Deploying `web` on `*.pages.dev` and `api` on `*.onrender.com` requires `COOKIE_SAMESITE=none` + `COOKIE_SECURE=true` (or proxying `/api/*` through Cloudflare Pages Functions so cookies remain first-party).

---

## 8. Recommended Architecture & GO / NO-GO Decision

- **Recommended Architecture**: **Option C (Hybrid)** â€” Cloudflare Pages + Render Free (single Express service) + PostgreSQL Outboxes (replacing BullMQ/Redis) + Cloudflare Worker Cron + Neon Free + Backblaze B2 (private S3) + Cloudflare Workers AI (`@cf/google/embeddinggemma-2`) + Resend Free.
- **GO / NO-GO Decision**:
  - **GO** for **10â€“40 reports/day** (campus/pilot/early production) at **$0/month without a credit card**, **gated on** passing the Phase 8.1 EmbeddingGemma 2 benchmark.
  - **NO-GO** for **100â€“500 reports/day** at $0/month (Resend 100/day email cap, Neon 100 CU-hrs/mo & 1 GB storage, and Render 512 MB/0.1 vCPU will fail).

---

## 9. Required Implementation Steps (In Dependency Order)

*(Do not execute until explicit user approval is given.)*

1. **Gate 1 â€” AI Benchmark Validation**: Create a free Cloudflare account, run `real_photo_eval.py` (CO3Dv2) and `run_eval.py` against `@cf/google/embeddinggemma-2` (512d & 768d), and run `run-hnsw-tuning.ts` at 50k scale. Verify Recall/MRR meets acceptance criteria.
2. **S3 Storage Adapter**: Implement `S3StorageProvider` (`@aws-sdk/client-s3`) for Backblaze B2; switch `multer` to `memoryStorage` where needed; add `STORAGE_PROVIDER=local|s3` env config.
3. **Workers AI Client & Migration**: Implement `WorkersAiClient` in `apps/api/src/services/ai-client.ts`; add migration `0015` for EmbeddingGemma 2 partial HNSW indexes; calibrate `MATCH_MIN_SCORE` / weights if needed.
4. **PG-Backed Matching Outbox**: Add `matching_jobs` table (mirroring `detection_jobs` with `FOR UPDATE SKIP LOCKED`), make Redis/BullMQ optional (`QUEUE_DRIVER=pg|bullmq`), and add an authenticated `/api/v1/internal/cron/drain` endpoint.
5. **Resend Provider & Cookie/Proxy Config**: Configure `SmtpEmailProvider` for Resend SMTP (or add `ResendEmailProvider` via HTTP) and configure Cloudflare Pages `/api/*` proxy or `COOKIE_SAMESITE=none`.
6. **Deploy & Verify**: Deploy `web` to Cloudflare Pages, `api` to Render Free, `cron` to Cloudflare Workers, and run production smoke + health checks.

---

## 10. User Actions & Account Setup Requirements

To proceed with Option C at **$0/month (no credit card)**:
1. **Cloudflare Account** (no card): Enable Pages, Workers, and Workers AI; generate an Account ID + Workers AI API Token.
2. **Render Account** (no card): Connect GitHub repo for `@lostloop/api` Web Service.
3. **Backblaze B2 Account** (no card): Create **1 private bucket** and an Application Key (`readFiles`, `writeFiles`, `deleteFiles`).
4. **Resend Account** (no card): Verify a sending domain (or use Resend's sandbox for initial testing) and generate an API key.
5. **Neon Account**: Keep existing Neon Free project intact; supply `DATABASE_URL` to Render.
