# LostLoop Architecture (Phase 1)

## Overview

LostLoop is structured as a modular monorepo with clear service boundaries:

1. **Web Client (`apps/web`)**: React + TypeScript + Vite SPA with a dark-navy brand shell, light workspace surfaces, and reusable UI primitives (`Button`, `Input`, `Card`, `Badge`, `Navbar`, `AppShell`).
2. **API Gateway (`apps/api`)**: Node.js + Express + TypeScript REST API under `/api/v1`, featuring Zod environment validation, Pino structured logging, Helmet, CORS, centralized error handling, PostgreSQL connection pooling, Redis health checks (`ioredis`), Argon2id + JWT + HttpOnly refresh cookie auth, `LocalStorageProvider` for report images (`item_reports`, `report_images`), private evidence storage for ownership verification (`claims`, `claim_evidence_attachments`), and Phase 5 hybrid AI matching (`report_embeddings`, `report_matches`, BullMQ `lostloop-matching` worker).
3. **AI Service (`services/ai`)**: Python + FastAPI service exposing `/health`, `/embeddings/text`, and `/embeddings/image`, structured JSON logging, Pydantic configuration/validation, and modular `TextEmbedder`/`ImageEmbedder` implementations (`LocalSemanticTextEmbedder`, `OpenAICompatibleTextEmbedder`, `LocalVisualImageEmbedder`).
4. **Shared Package (`packages/shared`)**: Shared TypeScript contracts (`HealthReport`, `ApiSuccessResponse`, `ApiErrorResponse`, `BRAND`) consumed by both `apps/api` and `apps/web`.
5. **Infrastructure (`docker-compose.yml`, `infrastructure/docker/postgres/Dockerfile`)**:
   - PostgreSQL 16 built on `pgvector/pgvector:pg16` with `postgresql-16-postgis-3` installed so both `vector` and `postgis` extensions are available in a single primary database.
   - Redis 7 (`redis:7-alpine`) for future BullMQ background job queues.
