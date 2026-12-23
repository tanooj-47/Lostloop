# LostLoop â€” Gate 3: Zero-Cost Public Production Deployment & Blocker Closure Report

**Date:** December 21, 2026
**Base Commit (`HEAD`):** `a72990a3171dea2cb58da4970c462e95de5a473e` (`main...origin/main`)
**Overall Readiness:** **LOCALLY VERIFIED â€” Ready for GitHub Push & Manual Dashboard Provisioning ($0/month, No Credit Card)**

---

## 1. Status Summary (Exact Labels)

| Component / Capability | Status | Evidence / Notes |
| :--- | :--- | :--- |
| **Neon PostgreSQL (`morning-grass-64368392`)** | **LIVE VERIFIED** | PG `16.16`, `pgvector 0.8.7`, `PostGIS 3.3.10`; migrations `0001`â€“`0015` applied; `32` EmbeddingGemma 512d HNSW indexes + `matching_jobs` verified; `18 MB / 1,024 MB`; `0` rows (clean DB). |
| **Cloudflare Workers AI (`@cf/google/embeddinggemma-2`)** | **LIVE VERIFIED** | Live `WorkersAiClient` text (`1,079.66 ms`) & image (`849.32 ms`) smoke tests + `401` secret-safety check passed in Gate 2. |
| **Cloudflare Cron Worker (`infrastructure/cloudflare-cron`)** | **LOCALLY VERIFIED** | `wrangler.toml` (`*/10 * * * *`), `src/index.ts`, `typecheck`, `vitest` (`4/4`) + API `/internal/cron/drain` overlap guard & `internal.routes.test.ts` (`3/3`). Not yet deployed (`wrangler deploy`). |
| **Neon Object Storage (`lostloop-uploads`)** | **BLOCKED ON CREDENTIALS** | Bucket `lostloop-uploads` (`private`) exists on `br-divine-brook-bmagntvl`; `S3StorageProvider` + `404` mapping + `s3-storage-provider.test.ts` (`2/2`) **LOCALLY VERIFIED**. `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` not in local `.env`. |
| **First-Admin Bootstrap (`db:bootstrap-admin`)** | **LOCALLY VERIFIED** | `apps/api/src/db/bootstrap-admin.ts` promotes an existing verified user via `BOOTSTRAP_ADMIN_EMAIL` only when zero `ADMIN` users exist. |
| **Render Free API (`render.yaml`)** | **BLOCKED ON DASHBOARD ACTION** | `render.yaml` (`free`, `dockerCommand: sh -c "node dist/db/migrate.js && node dist/server.js"`) **LOCALLY VERIFIED**; requires GitHub push + Render Blueprint creation. |
| **Vercel Hobby Frontend (`vercel.json`)** | **BLOCKED ON DASHBOARD ACTION** | Root `vercel.json` + Vite production build **LOCALLY VERIFIED**; local Windows CLI hit `EPERM` symlink error in `builders-vlt` cache â€” deploy via Git-connected Vercel Dashboard once Render URL is live. |
| **Resend Free Email (`ResendEmailProvider` / `DeferredEmailProvider`)** | **DEFERRED (NO DOMAIN)** | `EMAIL_PROVIDER=deferred` is active in `render.yaml` so API starts with $0 and zero email credentials/domain; `ResendEmailProvider` remains preserved for future activation. |

---

## 2. Implemented Changes & Files Created/Modified

- **Cloudflare Cron Worker (`infrastructure/cloudflare-cron/`):**
  - [src/index.ts](../../infrastructure/cloudflare-cron/src/index.ts) â€” Lightweight `scheduled` handler (`AbortController` timeout `25s`, Bearer `INTERNAL_CRON_SECRET`, propagates non-2xx errors, zero secrets in logs, no DB/AI work inside Worker).
  - [wrangler.toml](../../infrastructure/cloudflare-cron/wrangler.toml) â€” `crons = ["*/10 * * * *"]` (144 calls/day).
  - [src/index.test.ts](../../infrastructure/cloudflare-cron/src/index.test.ts), [package.json](../../infrastructure/cloudflare-cron/package.json), [tsconfig.json](../../infrastructure/cloudflare-cron/tsconfig.json).
- **API Cron Overlap Guard & Tests:**
  - [internal.routes.ts](../../apps/api/src/routes/v1/internal.routes.ts) â€” Added `isDraining` overlap guard; drains `matching_jobs`, `detection_jobs` (+ `scheduleRecurringReconciliation`), and `notification_outbox`.
  - [internal.routes.test.ts](../../apps/api/src/routes/v1/internal.routes.test.ts) â€” 3 tests (`503` unconfigured, `401` unauthorized, `200` authorized drain).
- **Neon Object Storage (`S3StorageProvider`):**
  - [s3-storage-provider.ts](../../apps/api/src/services/storage/s3-storage-provider.ts) â€” Maps S3 `NoSuchKey`/`404` to `AppError(404, "IMAGE_NOT_FOUND")`; strict key regex; never falls back to local disk when `STORAGE_PROVIDER=s3`.
  - [s3-storage-provider.test.ts](../../apps/api/src/services/storage/s3-storage-provider.test.ts) â€” 2 tests.
- **Database Initialization & Admin Bootstrap:**
  - [bootstrap-admin.ts](../../apps/api/src/db/bootstrap-admin.ts) & [apps/api/package.json](../../apps/api/package.json) (`db:bootstrap-admin`).
- **Resend & Render:**
  - [resend-email-provider.ts](../../apps/api/src/services/email/resend-email-provider.ts) â€” Added `AbortSignal.timeout(10_000)`.
  - [render.yaml](../../render.yaml) â€” Added `dockerCommand: sh -c "node dist/db/migrate.js && node dist/server.js"`.

---

## 3. Verification Commands & Results

| Command | Result | Details |
| :--- | :---: | :--- |
| `pnpm --dir infrastructure/cloudflare-cron typecheck` | âœ… **Pass** | Zero TypeScript errors |
| `pnpm --dir infrastructure/cloudflare-cron test` | âœ… **Pass** | `4/4` tests passed (`41ms`) |
| `pnpm -r typecheck` | âœ… **Pass** | `shared`, `api`, `web` |
| `pnpm -r lint` | âœ… **Pass** | `shared`, `api`, `web` |
| `pnpm -r build` | âœ… **Pass** | `shared`, `api`, `web` (`dist/` built) |
| `pnpm --filter @lostloop/shared test` | âœ… **Pass** | `1/1` file, `1/1` test passed |
| `pnpm --filter @lostloop/web exec vitest run --no-file-parallelism` | âœ… **Pass** | `8/8` files, `23/23` tests passed (default parallel run hit 1 jsdom timeout in `ClaimsPages.test.tsx`; sequential pass verified) |
| `pnpm --filter @lostloop/api test` (`vitest run --no-file-parallelism`) | âœ… **Pass** | `18/18` files, `90/90` tests passed against local Postgres + Redis |
| `HF_HUB_OFFLINE=1 services/ai/.venv/Scripts/pytest.exe services/ai/tests` | âœ… **Pass** | `3/3` files, `8/8` tests passed |

---

## 4. Database Initialization & First-Admin Workflow (Task 3)

- **Why Neon Has 0 Rows:** Intentionally a clean production database (`0001`â€“`0015` applied, `0` fake/demo users or reports). The app starts and operates cleanly with an empty database.
- **Migrations on Startup:** `render.yaml` runs `node dist/db/migrate.js && node dist/server.js` so migrations apply idempotently before Express binds.
- **First-Admin Creation Workflow:**
  1. Register your admin user normally via the public UI (`/register`) and verify their email.
  2. Run once with `BOOTSTRAP_ADMIN_EMAIL=<your_email>` against `DATABASE_URL`:
     ```bash
     pnpm --filter @lostloop/api db:bootstrap-admin
     ```
  3. It promotes that verified user to `ADMIN` **only if** zero `ADMIN` users exist.

---

## 5. Vercel Root Cause & Render / Neon S3 / Resend Details (Tasks 2, 4, 5, 6)

- **Vercel (`EPERM: operation not permitted, symlink`):** Caused by Windows local filesystem symlink restrictions in Vercel CLI's `%LOCALAPPDATA%\com.vercel.cli\Cache\builders-vlt` cache. Resolution: Deploy via **Git-connected Vercel Dashboard** (Linux build container) using root [vercel.json](../../vercel.json) (`pnpm --filter @lostloop/shared build && pnpm --filter @lostloop/web build`, output `apps/web/dist`, `VITE_API_BASE_URL` set in Vercel env).
- **Render Free Limitations:** `512 MB` RAM, `0.1` vCPU, `750 hrs/mo` pooled, `15m` idle spin-down (~30â€“60s cold start), ephemeral disk (mitigated by `STORAGE_PROVIDER=s3` + Neon Object Storage; background jobs drained by `RUN_WORKERS_IN_API=true` + Cloudflare Cron Worker).
- **Neon Object Storage:** Bucket `lostloop-uploads` (`private`) exists; `Default object storage credential` (`<neon-access-key-id>`) exists on Neon, but its secret is only shown at creation timeâ€”generate/copy S3 credentials in **Neon Console â†’ `lostloop` â†’ Storage** when configuring Render.
- **Resend & Deferred Email Mode:**
  - Resend requires `RESEND_API_KEY` and a verified sending domain; because no domain is purchased for the $0 deployment, `render.yaml` sets `EMAIL_PROVIDER=deferred` (and `PORT=4000` for Render's port scanner) so no paid email service or Resend credentials are required to start the API.
  - **What works now:** In-app notifications (`notifications` table) and `notification_outbox` event creation work normally; `DeferredEmailProvider` throws `EmailDeferredError` (`503 EMAIL_DEFERRED`), `processOutboxEvent` preserves outbox rows as `PENDING` with `attempts = 0` and pushes `next_retry_at` `+24h`, `/api/v1/internal/cron/drain` skips outbox draining when `EMAIL_PROVIDER=deferred` (avoiding retry storms), and `/api/v1/health/ready` reports `checks.email = { status: "down", configured: false, mode: "deferred" }` while keeping the API ready (`200`).
  - **What requires an email provider:** Outbound match/claim email delivery, email verification emails, and password-reset emails (not silently bypassed or marked sent).
  - **Enabling Resend later:** Create a free `resend.com` account, verify a sending domain, and set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM` in Render Environment Variables.

---

## 6. Cost & Credit-Card Summary ($0/Month)

| Service | Plan | Fixed Monthly Cost | Free Quota | Card Required? |
| :--- | :--- | ---: | :--- | :--- |
| Vercel | Hobby | $0 | 100 GB/mo bandwidth (personal/non-commercial) | No |
| Render | Free Web Service | $0 | 750 hrs/mo pooled, 512 MB RAM, 15m sleep | No |
| Neon | Free (DB + Storage) | $0 | 1 GB DB storage, 100 CU-hrs/mo, 5 GB egress | No |
| Cloudflare Workers & AI | Free | $0 | 100k req/day (10ms CPU), 10k Neurons/day | No |
| Resend | Free | $0 | 100 emails/UTC day, 3,000/mo | No |

---

## 7. Explicitly Unverified Until Credentials & Dashboard Deploy

1. Live `S3StorageProvider` read/write/delete against Neon `lostloop-uploads` (blocked on `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`).
2. Live `ResendEmailProvider` delivery (blocked on `RESEND_API_KEY` + verified domain).
3. Live `lostloop-cron` Worker invocation against deployed Render URL (`wrangler deploy` + `wrangler secret put INTERNAL_CRON_SECRET`).
4. Live cross-origin `https://*.vercel.app` â†” `https://*.onrender.com` cookie/CORS/E2E acceptance tests.

---

## 8. Final Pre-Push Readiness Audit & GO / NO-GO Decision

1. **Git Diff & Secret Integrity:**
   - Verified `git diff --check` exits `0` with no whitespace/conflict errors.
   - Verified `.env`, `infrastructure/cloudflare-cron/node_modules`, and `.vercel` are ignored via `git check-ignore -v`.
   - Scanned all new/modified deployment and provider files for personal paths (personal Windows paths) and secret prefixes (`nak_live`, `AKIA`, `sk_live`, `re_`): `0` matches.
   - Preserved all Gate 2 & Gate 3 files, including `services/ai/eval/results.json`.
2. **Cron Correctness & Locking Decision:**
   - `infrastructure/cloudflare-cron` triggers every 10 minutes (`144` invocations/day vs `100,000`/day free limit, `<1 ms` CPU, `25 s` `AbortController` timeout, `Bearer INTERNAL_CRON_SECRET` via Cloudflare secret).
   - `POST /api/v1/internal/cron/drain` uses `crypto.timingSafeEqual`, an in-memory `isDraining` overlap guard, and delegates to `matching_jobs`, `detection_jobs` (+ hourly UTC `dedupe_key` reconciliation), and `notification_outbox`, all of which already claim rows with `FOR UPDATE SKIP LOCKED`. A separate PostgreSQL advisory lock on the HTTP drain endpoint is not required.
3. **Admin Bootstrap Safety:**
   - [bootstrap-admin.ts](../../apps/api/src/db/bootstrap-admin.ts) runs inside `BEGIN ... COMMIT` with `pg_advisory_xact_lock(918273645)`, requires `email_verified_at IS NOT NULL AND is_active = TRUE`, refuses promotion if any `ADMIN` already exists, is idempotent, and creates no default admin account.
4. **Remaining External Credential Requirements:**
   - `S3_ACCESS_KEY_ID` & `S3_SECRET_ACCESS_KEY` (Neon Object Storage `lostloop-uploads`).
   - `RESEND_API_KEY` & verified sender domain (Resend Free).
   - `INTERNAL_CRON_SECRET` (shared between Render API and Cloudflare Cron Worker secret).
   - Platform provisioning via Render Blueprint (`render.yaml`), Vercel Git-connected Dashboard (`vercel.json`), and `wrangler deploy`.
5. **Final Decision:**
   - **GitHub Push:** **GO** â€” All workspace packages (`shared`, `api`, `web`), `infrastructure/cloudflare-cron`, and `services/ai` pass typecheck, lint, build, and full test suites with zero secrets or local artifacts staged.
   - **Public Deployment Live Status:** **NO-GO (Pending Dashboard Provisioning & Credentials)** â€” Not yet live-deployed; proceed to GitHub push, then provision Render, Vercel, Neon S3 keys, Resend, and Cloudflare Cron Worker before running live E2E acceptance tests.
