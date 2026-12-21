# LostLoop â€” Final Public Deployment Plan ($0/Month Evaluation)

**Date:** December 21, 2026
**Repository Commit (`HEAD`):** `a72990a3171dea2cb58da4970c462e95de5a473e` (`main...origin/main`)
**Scope:** Deployment planning only. No application code, dependencies, database schemas, or cloud resources were modified or provisioned.

---

## 1. Executive Decision: **NO-GO** (at strict $0/month with unmodified AI service)

Following the CareerOS / HostelFlow deployment model (**Cloudflare Pages or Vercel + Render Free + Neon Free**) **cannot** deploy the complete, unmodified LostLoop application at **$0/month without a credit card**:

- **Frontend (`apps/web`), Database (`Neon Free`), and Email (`Resend Free`)** fit cleanly within $0/month no-card limits.
- **Backend API (`apps/api`)** can run on **Render Free** (512 MB RAM), **but** requires replacing `LocalStorageProvider` (ephemeral disk) and addressing BullMQ/Upstash Redis idle polling + Render 15-minute spin-down.
- **Hard Unresolved Blocker â€” `services/ai` (`all-MiniLM-L6-v2` + `openai/clip-vit-base-patch32`):** Loading PyTorch CPU + SentenceTransformers + CLIP requires **~1.2â€“1.8 GB RAM** and a ~2 GB Docker image. **No genuine $0/month, no-credit-card cloud host exists** that provides â‰¥1.5 GB RAM for a persistent Docker API (Render Free is 512 MB â†’ OOM; Hugging Face Docker Spaces now require **$9/month PRO**; Koyeb/Fly.io/Oracle/AWS/GCP require a credit card).

Because LostLoop must not be called deployed if AI matching, image storage, matching jobs, or notifications are unavailable, the current unmodified stack is **NO-GO at $0/month**.

---

## 2. Recommended Architecture & Service Allocation

If keeping the CareerOS / HostelFlow pattern as closely as possible (with minimal, non-degrading adjustments noted in Section 9):

| Component | Source in Repo | Recommended Free Service | Free-Tier Limits | Card Required? | Sleep / Cold Start | RAM / CPU | Persistent Storage | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Frontend** | `apps/web` (React 19 + Vite 6) | **Cloudflare Pages** (over Vercel Hobby) | Unlimited static bandwidth, 500 builds/mo, commercial OK | **No** | None (global CDN) | N/A (static) | Static build artifacts | âœ… Ready |
| **Database** | `apps/api/src/db/migrations` | **Neon Free** (already provisioned) | 1 GB storage, 100 CU-hrs/mo, 5 GB egress | **No** | Auto-suspends at 5 min idle (~0.5â€“2s wake) | Max 2 CU (1 CU = 1 vCPU, 4 GB) | 1 GB PostgreSQL 16.16 (`pgvector 0.8.7`, `PostGIS 3.3.10`) | âœ… Ready |
| **Backend API** | `apps/api` (`dist/server.js`) | **Render Free Web Service** | 750 hrs/mo pooled, 100 GB egress | **No** | Spins down at 15 min idle (~30â€“60s cold start) | **512 MB RAM**, 0.1 vCPU | **Ephemeral** (wiped on restart/sleep) | âš ï¸ Needs B2 adapter |
| **Background Workers** | `apps/api/src/worker.ts` | **Render Free does NOT support Background Workers** ($7/mo min) | N/A | N/A | N/A | N/A | N/A | âš ï¸ Must run in-process or via PG outbox + Cron |
| **Redis (BullMQ)** | `ioredis` + `bullmq` (3 queues) | **Upstash Redis Free** | 500k cmds/mo, 250 MB, 10 GB egress | **No** | None | Shared | 250 MB | âš ï¸ BullMQ idle polling risks 500k/mo cap |
| **Object Storage** | `StorageProvider` (`LocalStorageProvider`) | **Backblaze B2** (Private Bucket) | 10 GB always free, 3Ã— egress free | **No** (private bucket) | None | N/A | 10 GB durable S3-compatible | âš ï¸ Needs `S3StorageProvider` |
| **Email** | `SmtpEmailProvider` (`nodemailer`) | **Resend Free** (`smtp.resend.com`) | 3,000/mo, **100/UTC day hard cap** | **No** | None | N/A | 30-day logs | âœ… Ready (â‰¤100/day) |
| **AI Service** | `services/ai` (FastAPI + PyTorch + MiniLM + CLIP) | **NONE at $0 no-card** (HF Docker Spaces = $9/mo PRO; Render Free = 512 MB OOM) | â€” | â€” | â€” | Needs **~1.5â€“2 GB RAM** | Ephemeral cache | âŒ **BLOCKED** |

---

## 3. Required Environment Variables

### Frontend (`apps/web` on Cloudflare Pages)
- `VITE_API_BASE_URL=https://<render-api-subdomain>.onrender.com/api/v1`

### Backend API (`apps/api` on Render Free)
- `NODE_ENV=production`
- `API_HOST=0.0.0.0`, `API_PORT=4000`, `TRUST_PROXY=1`
- `RUN_WORKERS_IN_API=true` (required if no separate worker service; stops when Render sleeps)
- `ALLOW_HTTP_IN_PROD=false`
- `DATABASE_URL=<neon-pooled-or-direct-postgres-url>`
- `REDIS_URL=<upstash-rediss-url>`
- `AI_SERVICE_URL=https://<ai-service-url>` *(blocked until AI host is resolved)*
- `CORS_ORIGIN=https://<cf-pages-subdomain>.pages.dev`
- `APP_BASE_URL=https://<cf-pages-subdomain>.pages.dev`
- `JWT_ACCESS_SECRET=<unique-64-char-random-secret>`
- `COOKIE_SECURE=true`, `COOKIE_SAMESITE=none` *(required for cross-origin `pages.dev` â†” `onrender.com` cookies)*
- `EMAIL_PROVIDER=smtp`, `EMAIL_FROM=LostLoop <no-reply@<verified-resend-domain>>`
- `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER=resend`, `SMTP_PASS=<resend-api-key>`
- `UPLOAD_DIR=/app/uploads`, `EVIDENCE_UPLOAD_DIR=/app/uploads/evidence` *(only for health check until `S3StorageProvider` is added)*

---

## 4. Database Migration & Initialization Plan

- **Neon Compatibility:** Verified `PostgreSQL 16.16`, `pgvector 0.8.7`, and `PostGIS 3.3.10` support all 14 migrations (`0001`â€“`0014`), `vector(384)`, `vector(512)`, `hnsw.ef_search = 400`, `hnsw.iterative_scan`, `geography(Point, 4326)`, and `ST_Distance`.
- **Initialization Command (from CI or local operator shell against `DATABASE_URL`):**
  ```bash
  pnpm --filter @lostloop/api db:migrate
  ```
- **Storage Guardrail:** At 50,000 reports, embeddings + 32 partial HNSW indexes consume ~712 MB of Neon's 1 GB limit.

---

## 5. Deployment Sequence (Blocked Until Section 9 Resolved)

1. **Provision Database:** Verify existing Neon Free project & run `pnpm --filter @lostloop/api db:migrate`.
2. **Provision Storage & Email:** Create Backblaze B2 private bucket + Application Key; configure Resend Free SMTP credentials.
3. **Deploy AI Service:** *(Blocked â€” requires selecting a paid â‰¥2 GB host or an external inference alternative).*
4. **Deploy Backend API:** Deploy `infrastructure/docker/api/Dockerfile` (or Node build) on Render Free with production env vars.
5. **Deploy Frontend:** Connect `apps/web` to Cloudflare Pages (`pnpm --filter @lostloop/shared build && pnpm --filter @lostloop/web build`, output `apps/web/dist`) with `VITE_API_BASE_URL`.
6. **Verify Health:** Confirm `GET /api/v1/health/ready` returns HTTP `200` (`database`, `redis`, `storage`, and `ai.modelsLoaded === true`).

---

## 6. Storage & Worker Strategy

- **Storage:** `LocalStorageProvider` cannot persist uploads on Render Free's ephemeral disk. A `S3StorageProvider` implementing `StorageProvider` (`saveImage`, `readImage`, `deleteImage`) against Backblaze B2's S3-compatible endpoint is required (~120 LOC). All image reads remain proxied through authenticated Express routes, keeping the B2 bucket private (no credit card required).
- **Workers:** Render Free does not support Background Workers. With `RUN_WORKERS_IN_API=true`, BullMQ workers run inside the Express process, **but** pause whenever Render spins down after 15 minutes of inactivity. `notification_outbox` and `detection_jobs` already recover from PostgreSQL on wake; `lostloop-matching` relies on Redis/BullMQ (`Upstash Free` 500k cmds/mo cap is threatened by BullMQ idle polling).

---

## 7. End-to-End Production Acceptance Tests

A deployment is **not** complete until all of the following pass against the public URLs:
1. `GET /api/v1/health/ready` returns `200` with `database: up`, `storage: up`, `ai: up` (`modelsLoaded: true`).
2. User registration, email verification delivery via Resend, login, and JWT/cookie refresh across `pages.dev` â†” `onrender.com`.
3. Create LOST and FOUND reports with real image uploads; verify image persists across a Render service restart.
4. Verify asynchronous matching generates real text + image + hybrid scores (`report_matches`) and sends match notification email.
5. Submit claim with evidence upload, complete handover, and verify admin moderation/detection endpoints.

---

## 8. Estimated Monthly Cost

- **Current Unmodified Stack on Free Tiers:** **$0/month is NOT achievable** (AI service cannot run).
- **Minimum Viable Cost for Unmodified Stack:** **$9/month** (Hugging Face PRO for 16 GB CPU Basic Docker Space for `services/ai`, with Pages + Render Free + Neon Free + Backblaze B2 + Resend Free at $0).
- **Optional Worker Reliability Upgrade:** +**$7/month** on Render Starter if dedicated 24/7 background worker + persistent disk is desired without code changes.

---

## 9. Unresolved Blockers & Evidence

1. **Blocker 1 (Hard): No $0 No-Card Host for `services/ai`**
   - *Evidence:* `services/ai/requirements.txt` + `infrastructure/docker/ai/Dockerfile` load PyTorch CPU + `sentence-transformers/all-MiniLM-L6-v2` + `openai/clip-vit-base-patch32` (~1.2â€“1.8 GB RAM). Render Free is 512 MB RAM; Hugging Face Docker Spaces require $9/mo PRO; Koyeb/Fly.io/Oracle/AWS/GCP require a credit card.
2. **Blocker 2 (Requires Small Adapter): Ephemeral Disk on Render Free**
   - *Evidence:* `apps/api/src/services/storage/local-storage-provider.ts` writes to `UPLOAD_DIR`, which Render Free wipes on 15-min idle spin-down or redeploy.
3. **Blocker 3 (Reliability Risk): BullMQ Idle Polling on Upstash Free + Render Spin-Down**
   - *Evidence:* 3 BullMQ queues (`apps/api/src/worker.ts`) continuously poll Redis even when idle, risking exhaustion of Upstash's 500k commands/month cap, and Render Free sleeps after 15 min idle.

---

## 10. Clear GO / NO-GO Decision

- **Decision: NO-GO** for deploying the unmodified LostLoop stack at **$0/month without a credit card**.
- **Two Concrete Paths to Unblock:**
  - **Path A (Unmodified AI Models, $9/month):** Approve a **$9/month** Hugging Face PRO subscription to host `services/ai` on 16 GB CPU Basic, plus a small `S3StorageProvider` adapter for Backblaze B2 ($0).
  - **Path B (Strict $0/month, No Credit Card):** Keep the existing architecture/frontend/DB/Render API, implement `S3StorageProvider` (Backblaze B2) + PostgreSQL outbox for matching, and either (1) host `services/ai` locally behind a free **Cloudflare Tunnel** (only if you can keep a local machine running), or (2) use a free external embedding API after validating quality.

**Awaiting your approval on which path to take before making any code or cloud changes.**
