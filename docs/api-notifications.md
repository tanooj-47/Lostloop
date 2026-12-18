# LostLoop Phase 6 — Notifications & Communication System

This document describes the notification events, transactional outbox, BullMQ delivery worker, email templates, user preferences, and REST API implemented in Phase 6.

## 1. Notification Events & Recipient Rules

| Event Type | Trigger | Recipient(s) | Link Target |
|---|---|---|---|
| `NEW_POTENTIAL_MATCH` | New match persisted with `relevance_score >= MATCH_NOTIFY_MIN_SCORE` (`0.60`) | Both LOST and FOUND report owners (when distinct users) | `/matches/:matchId` |
| `NEW_CLAIM` | User submits a claim on an `OPEN` `FOUND` report | FOUND report owner | `/claims/:claimId` |
| `CLAIM_APPROVED` | Claim decision is `APPROVED` | Claimant | `/claims/:claimId` |
| `CLAIM_REJECTED` | Claim decision is `REJECTED` or auto-closed by a competing approval | Claimant | `/claims/:claimId` |
| `CLAIM_WITHDRAWN` | Pending claim is withdrawn by claimant | FOUND report owner | `/claims/:claimId` |

### Match Threshold Rationale
`MATCH_MIN_SCORE` (`0.35`) controls broad candidate retrieval so users can inspect borderline matches in `/matches`. `MATCH_NOTIFY_MIN_SCORE` (`0.60`) gates proactive notifications so users are only alerted for strong candidates, avoiding alert fatigue on low-confidence or contradictory-attribute pairs. Notifications are also capped at 5 newly notified matches per matching run.

## 2. Transactional Outbox, BullMQ Queue & Idempotency

- **Database Tables (`0006_notifications.sql`)**:
  - `notifications`: In-app notification records with partial unread index `(recipient_user_id, created_at DESC) WHERE read_at IS NULL` and unique `(recipient_user_id, dedupe_key)` index.
  - `notification_preferences`: Per-user flags (`in_app_enabled`, `email_enabled`, `match_email_enabled`, `claim_email_enabled`), all defaulting to `TRUE`.
  - `notification_outbox`: Transactional outbox rows with unique `dedupe_key` (`PENDING`, `DISPATCHED`, `SKIPPED`, `FAILED`).
- **Transactional Consistency**: Notifications and outbox rows are inserted inside the same PostgreSQL transaction as the business event (`submitClaim`, `decideClaim`, `withdrawClaim`, `processReportMatching`). Email is **never** sent inside a database transaction.
- **BullMQ Worker (`lostloop-notifications`)**:
  - Enqueues `{ outboxId }` after commit (`jobId: outbox_<outboxId>`).
  - Retries up to 4 attempts with exponential backoff (`2000ms` base).
  - Uses `FOR UPDATE SKIP LOCKED` and checks `DISPATCHED`/`SKIPPED` status so retries are strictly idempotent.
  - If email delivery fails, the outbox row records `attempts`, `last_error`, and `next_retry_at` while the in-app `notifications` row remains intact.
  - A periodic recovery sweep (`recoverPendingOutboxEvents`) re-enqueues `PENDING` outbox rows if Redis was temporarily unavailable during commit.

## 3. Email Templates & Privacy

- Clean responsive HTML + plain-text emails via `buildNotificationEmail` (`apps/api/src/services/email/templates.ts`), tested locally with Mailpit (`http://localhost:8025`).
- All dynamic text is HTML-escaped and action links are restricted to safe relative paths (`APP_BASE_URL + actionPath`).
- Private `itemIdentifiers`, private claim `description`, `identifyingDetails`, `reviewerNotes`, and exact coordinates are **never** included in notification payloads or emails.

## 4. REST API Endpoints (`/api/v1/notifications`)

All endpoints require authentication (`requireAuth`); state-changing `PATCH`/`DELETE` routes enforce CSRF (`requireCsrf`) and strict recipient ownership (`403` on cross-user access).

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/notifications` | Paginated notifications (`unreadOnly`, `page`, `limit`), newest first, plus `unreadCount`. |
| `GET` | `/api/v1/notifications/unread-count` | Current unread notification count. |
| `PATCH` | `/api/v1/notifications/:id/read` | Mark a single owned notification as read. |
| `PATCH` | `/api/v1/notifications/read-all` | Mark all unread notifications for the current user as read. |
| `DELETE` | `/api/v1/notifications/:id` | Delete an owned notification. |
| `GET` | `/api/v1/notifications/preferences` | Retrieve (or initialize default) user notification preferences. |
| `PATCH` | `/api/v1/notifications/preferences` | Update user in-app and email notification preferences. |
