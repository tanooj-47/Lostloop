# LostLoop Phase 5 — AI-Powered Matching Engine

This document describes the hybrid AI matching architecture, scoring formula, embedding providers, background orchestration, privacy guarantees, and REST API endpoints implemented in Phase 5.

## 1. Architecture & Separation of Concerns

- **Python FastAPI (`services/ai`)**: Generates normalized vector embeddings for text (`POST /embeddings/text`) and images (`POST /embeddings/image`). No database access or business authorization lives here.
- **Express API (`apps/api`)**: Owns authorization, privacy filtering, report lifecycle hooks, BullMQ background orchestration (`lostloop-matching`), pgvector persistence/retrieval, and hybrid scoring (`hybrid-v1`).
- **PostgreSQL 16 + pgvector + PostGIS**: Stores `report_embeddings` (text + image vectors, content hashes, provider/model metadata) and `report_matches` (component scores, relevance score, explainable reasons, lifecycle status).
- **React Frontend (`apps/web`)**: Provides Match Discovery (`/matches`), Match Detail Comparison (`/matches/:id`), and Report Detail Potential AI Matches (`/reports/:id`).

## 2. Embedding Providers

### Text Embeddings (`services/ai/app/services/embeddings/text.py`)
- Default (`AI_TEXT_PROVIDER=local_semantic`): `LocalSemanticTextEmbedder` produces 384-dimensional L2-normalized vectors using hashed character/word n-grams, domain synonym expansion (e.g., `wallet`/`billfold`/`cardholder`, `phone`/`smartphone`/`iphone`, `laptop`/`macbook`), and downweighting of generic lost-and-found stopwords (`lost`, `found`, `item`, `black`, `phone`, `bag`).
- Optional external provider (`AI_TEXT_PROVIDER=openai_compatible`): `OpenAICompatibleTextEmbedder` calls `${AI_EXTERNAL_API_BASE_URL}/embeddings` when configured via `.env`.

### Image Embeddings (`services/ai/app/services/embeddings/image.py`)
- Default (`AI_IMAGE_PROVIDER=local_visual`): `LocalVisualImageEmbedder` produces 128-dimensional L2-normalized perceptual spatial color & luminance histograms (2×2 grid via Pillow).
- **Honesty Note:** The local visual provider is a lightweight perceptual spatial color/luminance descriptor—not a deep neural vision model (such as CLIP)—so no large model weights are downloaded at startup.

## 3. Hybrid Scoring Formula (`hybrid-v1`)

Candidate retrieval queries `OPEN`, non-deleted opposite-type reports (`LOST` ↔ `FOUND`), excluding the same report, incompatible categories (when both have specific non-`OTHER` categories), and previously `DISMISSED` pairs whose content has not changed.

Default signal weights (`DEFAULT_SIGNAL_WEIGHTS` in `apps/api/src/services/matching/scoring.ts`):

| Signal | Default Weight | Availability Condition |
| --- | --- | --- |
| Text semantic similarity | `0.45` | Text embeddings available |
| Visual image similarity | `0.20` | Both reports have image embeddings |
| Category compatibility | `0.15` | Both reports have category metadata |
| Attribute compatibility (brand/color) | `0.10` | Both reports specify brand and/or color |
| Geographic compatibility (PostGIS) | `0.05` | Both reports have `approximate_location` coordinates |
| Temporal compatibility | `0.05` | Both reports have `incident_date` |

- **Dynamic Weight Re-normalization:** Only signals present for a pair contribute to the denominator. Missing images, coordinates, or optional attributes never fabricate compatibility and never automatically disqualify a candidate.
- **Contradiction Penalty:** Conflicting brand or color values incur a `-0.12` penalty (clamped to `[0, 1]`).
- **Threshold & Cap:** Configurable via `MATCH_MIN_SCORE` (default `0.35`) and `MATCH_MAX_SUGGESTIONS` (default `10`).

## 4. Background Execution & Idempotency

- Queue: BullMQ (`lostloop-matching`) backed by Redis (`ioredis`) with 3 attempts and exponential backoff (`2000ms` base).
- Report creation, report updates, and image uploads/deletions enqueue matching asynchronously so HTTP requests never block if `services/ai` or Redis is temporarily unavailable.
- Content hashing (`content_hash` and `image_content_hash` in `report_embeddings`) skips redundant embedding generation when report text or images have not changed.
- Closing or deleting a report marks active `SUGGESTED`/`VIEWED` matches as `RESOLVED`. Approving a claim marks matches for that report as `RESOLVED`. Submitting a claim linked to an opposing report marks the match as `CLAIM_SUBMITTED`.

## 5. Privacy & Security Guarantees

- `item_identifiers`, private `claims`, and `claim_evidence_attachments` are **never** included in embeddings, match records, or match explanations.
- Embeddings are never returned by API endpoints.
- Users can only view, mark viewed, or dismiss matches involving their own reports (`ADMIN`/`MODERATOR` retain staff access).

## 6. REST Endpoints (`/api/v1`)

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/matches` | Paginated matches for the authenticated user (`status`, `sort`, `page`, `limit`). |
| `GET` | `/api/v1/matches/:id` | Detailed side-by-side match with component scores and explanations. |
| `PATCH` | `/api/v1/matches/:id/viewed` | Mark a `SUGGESTED` match as `VIEWED`. |
| `PATCH` | `/api/v1/matches/:id/dismiss` | Dismiss a match (`DISMISSED`); prevents resurfacing unless content changes. |
| `GET` | `/api/v1/reports/:id/matches` | List matches associated with a specific owned report. |
| `POST` | `/api/v1/reports/:id/matches/refresh` | Trigger synchronous/controlled reprocessing for an owned `OPEN` report (rate-limited). |
