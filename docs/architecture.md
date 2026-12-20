# LostLoop Architecture (Phase 1)

## Overview

LostLoop is structured as a modular monorepo with clear service boundaries:

1. **Web Client (`apps/web`)**: React + TypeScript + Vite SPA with a dark-navy brand shell, light workspace surfaces, reusable UI primitives (`Button`, `Input`, `Card`, `Badge`, `Navbar`, `AppShell`), and Phase 6 `NotificationBell` + profile notification preferences.
2. **API Gateway (`apps/api`)**: Node.js + Express + TypeScript REST API under `/api/v1`, featuring Zod environment validation, Pino structured logging, Helmet, CORS, centralized error handling, PostgreSQL connection pooling, Redis health checks (`ioredis`), Argon2id + JWT + HttpOnly refresh cookie auth, `LocalStorageProvider` for report images (`item_reports`, `report_images`), private evidence storage for ownership verification (`claims`, `claim_evidence_attachments`), Phase 5/8/8.1 hybrid AI matching (`report_embedding_versions`, `report_embeddings`, `report_matches`, independent text+image pgvector candidate retrieval & atomic embedding swap, BullMQ `lostloop-matching` worker), Phase 6 transactional-outbox notifications (`notifications`, `notification_preferences`, `notification_outbox`, BullMQ `lostloop-notifications` worker), Phase 7 two-party item handover & moderator dispute resolution (`item_handovers`), and Phase 9 admin moderation, suspicious activity detection, operational analytics, and immutable audit logging (`moderation_cases`, `suspicious_activity_alerts`, `admin_audit_logs`).
3. **AI Service (`services/ai`)**: Python + FastAPI service exposing `/health`, `/embeddings/text`, and `/embeddings/image`, structured JSON logging, Pydantic configuration/validation, and cached pretrained model embedders (`SentenceTransformerTextEmbedder` with `sentence-transformers/all-MiniLM-L6-v2` 384-dim, and `ClipImageEmbedder` with `openai/clip-vit-base-patch32` 512-dim), plus explicit `local_semantic`/`local_visual` and `OpenAICompatibleTextEmbedder` fallbacks.
4. **Shared Package (`packages/shared`)**: Shared TypeScript contracts (`HealthReport`, `ApiSuccessResponse`, `ApiErrorResponse`, `BRAND`) consumed by both `apps/api` and `apps/web`.
5. **Infrastructure (`docker-compose.yml`, `infrastructure/docker/postgres/Dockerfile`)**:
   - PostgreSQL 16 built on `pgvector/pgvector:pg16` with `postgresql-16-postgis-3` installed so both `vector` and `postgis` extensions are available in a single primary database.
   - Redis 7 (`redis:7-alpine`) for future BullMQ background job queues.
