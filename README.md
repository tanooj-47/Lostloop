# LostLoop

**Find what was lost. Return what was found.**

LostLoop is an AI-powered lost-and-found platform designed to help people report lost and found items and identify potential matches using semantic vector search and geospatial filtering.

> **Current Status:** Phase 1 — Foundation and Repository Setup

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
│   └── architecture.md      # Phase 1 architecture notes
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

### 2. Start Infrastructure (PostgreSQL + Redis)

Start PostgreSQL (with `pgvector` and `postgis`) and Redis:

```bash
docker compose up -d
```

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

## Phase 1 Scope Boundary

Phase 1 establishes the foundational architecture, tooling, health checks, and local infrastructure only. Authentication, report CRUD, image uploads, AI embeddings, vector matching, claims, and notifications are deferred to subsequent phases.

## Troubleshooting

- **Port `5432` already allocated when running `docker compose up -d`:**
  Another PostgreSQL instance or container is already bound to `5432`. Update `POSTGRES_PORT` (for example, `5434`) and the port in `DATABASE_URL` inside your root `.env` file, then re-run `docker compose up -d` and `pnpm db:migrate`.
- **Docker daemon pipe not found on Windows:**
  Ensure Docker Desktop is running and the Linux engine is active before running `docker compose up -d`.
- **API `/api/v1/health` returns HTTP `503`:**
  Verify `lostloop-postgres` and `lostloop-redis` are healthy (`docker compose ps`) and that `pnpm db:migrate` has been run so `vector` and `postgis` extensions are enabled.
