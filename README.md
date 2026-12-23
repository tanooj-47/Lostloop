# LostLoop

**Find what was lost. Return what was found.**

LostLoop is an AI-powered lost-and-found platform designed to help people report lost and found items and identify potential matches using semantic vector search and geospatial filtering.

> **Current Status:** Phase 8.1 — Multimodal pgvector Retrieval, Safe Versioned Re-Embedding & Expanded Evaluation

## Repository Structure

```text
lostloop/
├── apps/
│   ├── api/                 # Express + TypeScript REST API (/api/v1)
│   └── web/                 # React + TypeScript + Vite frontend
├── services/
│   └── ai/                  # Python + FastAPI AI service foundation
├── packages/
│   └── shared/              # Shared TypeScript types and constants
├── infrastructure/
│   └── docker/
│       └── postgres/        # Custom PostgreSQL 16 Dockerfile (pgvector + PostGIS)
├── docs/
│   ├── architecture.md      # System architecture notes
│   ├── api-matching.md      # Phase 5 AI matching engine & scoring docs
│   ├── api-notifications.md # Phase 6 notifications, outbox & preferences docs
│   └── api-handovers.md     # Phase 7 two-party handover & dispute workflow docs
├── docker-compose.yml       # Local PostgreSQL (pgvector + PostGIS) and Redis
├── package.json             # Root workspace scripts & tooling
├── pnpm-workspace.yaml      # pnpm workspace configuration
├── tsconfig.base.json       # Strict TypeScript base configuration
├── .env.example             # Environment variable template
└── .gitignore
```

## Prerequisites

- **Node.js** >= 20
- **pnpm** >= 9 (`npm install -g pnpm`)
- **Python** >= 3.11
- **Docker** and **Docker Compose** (Docker Desktop on Windows/macOS)

## Quick Start

### 1. Configure Environment Variables

Copy `.env.example` to `.env` at the repository root:

```bash
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

### 2. Start Infrastructure (PostgreSQL + Redis + Mailpit)

Start PostgreSQL (with `pgvector` and `postgis`), Redis, and Mailpit (local SMTP + Web UI for inspecting verification and password-reset emails):

```bash
docker compose up -d
```

Mailpit Web UI is available at `http://localhost:8025` (SMTP on `localhost:1025`).

To check container health:

```bash
docker compose ps
```

To stop the infrastructure:

```bash
docker compose down
```

### 3. Install JavaScript / TypeScript Dependencies

```bash
pnpm install
```

### 4. Build Shared Package & Run Database Migrations

```bash
pnpm --filter @lostloop/shared build
pnpm db:migrate
```

Verify both extensions in PostgreSQL:

```bash
docker exec -it lostloop-postgres psql -U lostloop -d lostloop -c "SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'postgis');"
```

### 5. Set Up and Run the Python AI Service

Create a virtual environment and install dependencies:

```bash
cd services/ai
python -m venv .venv
```

Activate the virtual environment:

- **Windows PowerShell:** `.\.venv\Scripts\Activate.ps1`
- **macOS / Linux:** `source .venv/bin/activate`

Install dependencies and start the FastAPI server:

```bash
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

AI health endpoint: `GET http://localhost:8000/health`

### 6. Run Backend API and Frontend Web App

From the repository root:

```bash
pnpm dev
```

Or run them individually:

```bash
pnpm dev:api   # Express API on http://localhost:4000
pnpm dev:web   # Vite React app on http://localhost:5173
```

API health endpoint: `GET http://localhost:4000/api/v1/health`

## Verification Commands

Run from the repository root:

```bash
pnpm build       # Build all TypeScript packages and Vite bundle
pnpm typecheck   # Strict TypeScript check across all workspaces
pnpm lint        # ESLint across all workspaces
pnpm test        # Vitest suites across shared, api, and web
```

Run Python AI service tests (inside `services/ai` with `.venv` active):

```bash
pytest
```

## Phase 4 Scope & Documentation

- Authentication & User Management API specification: [docs/api-auth.md](docs/api-auth.md)
- Lost & Found Reporting API & Image Storage specification: [docs/api-reports.md](docs/api-reports.md)
- Claims & Ownership Verification API specification: [docs/api-claims.md](docs/api-claims.md)
- AI Matching, pgvector Retrieval & Evaluation specification: [docs/api-matching.md](docs/api-matching.md)
- Admin Moderation, Trust & Operational Analytics API specification: [docs/api-admin.md](docs/api-admin.md)
- Production Deployment, Operations & Recovery guide: [docs/deployment.md](docs/deployment.md)
- Architecture overview: [docs/architecture.md](docs/architecture.md)

## Troubleshooting

- **Port `5432` already allocated when running `docker compose up -d`:**
  Another PostgreSQL instance or container is already bound to `5432`. Update `POSTGRES_PORT` (for example, `5434`) and the port in `DATABASE_URL` inside your root `.env` file, then re-run `docker compose up -d` and `pnpm db:migrate`.
- **Docker daemon pipe not found on Windows:**
  Ensure Docker Desktop is running and the Linux engine is active before running `docker compose up -d`.
- **API `/api/v1/health` returns HTTP `503`:**
  Verify `lostloop-postgres` and `lostloop-redis` are healthy (`docker compose ps`) and that `pnpm db:migrate` has been run so `vector` and `postgis` extensions are enabled.

## Demonstration Access & Seeding

- See [docs/DEMO_ENVIRONMENT.md](docs/DEMO_ENVIRONMENT.md) for supported roles (`USER`, `MODERATOR`, `ADMIN`), login credential suggestions configuration (`VITE_DEMO_ACCOUNTS_ENABLED`), and idempotent demo seeding (`pnpm --filter @lostloop/api db:seed-demo`).
