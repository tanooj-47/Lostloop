# LostLoop Production Deployment, Operations & Recovery Guide

## 1. Deployment Topology

```mermaid
flowchart LR
  User["Browser (HTTPS)"] --> Web["Web Nginx (SPA + /api proxy)"]
  Web --> API["Express API (RUN_WORKERS_IN_API=false)"]
  API --> PG["PostgreSQL 16 (pgvector + PostGIS)"]
  API --> Redis["Redis 7 (AOF)"]
  API --> Uploads["Persistent Uploads Volume"]
  API --> AI["FastAPI AI Service (MiniLM + CLIP)"]
  Worker["Standalone Worker (dist/worker.js)"] --> PG
  Worker --> Redis
  Worker --> AI
  Worker --> Uploads
```

- **Production Compose:** [docker-compose.prod.yml](file:///c:/Users/TANOOJ/OneDrive/Desktop/Lost%20Found/docker-compose.prod.yml)
- **Dockerfiles:**
  - `infrastructure/docker/postgres/Dockerfile` (PostgreSQL 16 + `pgvector` + `postgis`)
  - `infrastructure/docker/api/Dockerfile` (shared by `api` and `worker`)
  - `infrastructure/docker/ai/Dockerfile` (FastAPI + Sentence Transformers + CLIP)
  - `infrastructure/docker/web/Dockerfile` + `infrastructure/docker/web/nginx.conf`
- **CI Pipeline:** `.github/workflows/ci.yml`

## 2. Production Environment Configuration

Copy `.env.example` and supply real production values (never commit `.env`). In `NODE_ENV=production`, startup validation (`apps/api/src/config/env.ts`) fails fast unless:
- `JWT_ACCESS_SECRET` is a unique 32+ character secret (not the dev default).
- `EMAIL_PROVIDER` is `smtp` (never `memory`).
- `CORS_ORIGIN` does not contain `*`.
- `APP_BASE_URL` starts with `https://` and `COOKIE_SECURE=true` (unless `ALLOW_HTTP_IN_PROD=true` for internal staging).
- `TRUST_PROXY=1` when behind Nginx or a TLS-terminating load balancer.
- `RUN_WORKERS_IN_API=false` when running the dedicated `worker` container (`node dist/worker.js`).

### Database Pool & Timeouts
- `DB_POOL_MAX` (default `10`)
- `DB_STATEMENT_TIMEOUT_MS` (default `15000`)
- `DB_QUERY_TIMEOUT_MS` (default `20000`)
- `API_REQUEST_TIMEOUT_MS` (default `30000`)

## 3. Health Checks (Liveness vs. Readiness)

- **API Liveness:** `GET /api/v1/health/live` (200 when Express process is alive).
- **API Readiness:** `GET /api/v1/health` and `GET /api/v1/health/ready` (200 when PostgreSQL + `vector`/`postgis`, Redis, and writable `UPLOAD_DIR` are up; reports AI status safely; omits raw error details in production).
- **AI Liveness / Readiness:** `GET /health/live` (200) and `GET /health/ready` (200 only once MiniLM/CLIP models are loaded without errors; 503 otherwise).

## 4. Database Migrations, Backup & Restore

- **Apply migrations safely:**
  ```bash
  docker compose -f docker-compose.prod.yml run --rm api pnpm db:migrate
  ```
- **Backup (`pg_dump -Fc`):**
  ```bash
  ./infrastructure/scripts/backup-db.sh
  ```
- **Restore & Verify into an isolated database:**
  ```bash
  ./infrastructure/scripts/restore-db.sh ./backups/lostloop_<timestamp>.dump lostloop_restore_verify
  ```
- **Forward-Recovery Policy:** LostLoop migrations (`0001`–`0014`) are transactional and idempotent. Never edit applied migrations; fix forward with a new numbered migration or restore from the latest verified `pg_dump` snapshot.

## 5. Worker Operations

The standalone worker (`pnpm --filter @lostloop/api start:worker` / `node dist/worker.js`) runs:
1. BullMQ AI matching worker (`lostloop-matching`)
2. BullMQ transactional-outbox notification worker (`lostloop-notifications`) with 60s DB recovery
3. Phase 9 suspicious-activity detection worker (`lostloop-detection`) with 30s PostgreSQL `FOR UPDATE SKIP LOCKED` polling/stale-lock recovery (`> 5m`) and 15m UTC-bucketed reconciliation.

Staff can monitor detection queue metrics via `GET /api/v1/admin/suspicious-activity/status`.

## 6. Storage Persistence Note

Report images and private claim evidence use `LocalStorageProvider` (`UPLOAD_DIR`, `EVIDENCE_UPLOAD_DIR`). In container/cloud deployments, mount a durable persistent volume (`lostloop_uploads`) shared between `api` and `worker` (or swap `StorageProvider` for an object-store implementation before multi-host horizontal scaling).
