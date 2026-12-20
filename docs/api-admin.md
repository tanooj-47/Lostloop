# LostLoop Phase 9 — Admin Moderation, Trust & Operational Analytics API

All administrative endpoints are mounted under `/api/v1/admin` and require a valid authenticated session (`requireAuth`) with role `MODERATOR` or `ADMIN`. All state-changing mutations enforce CSRF protection (`requireCsrf`), request rate limiting, mandatory audit reasons, and append-only persistence in `admin_audit_logs`.

## Role Authorization Matrix

| Capability | USER | MODERATOR | ADMIN |
| --- | --- | --- | --- |
| Flag a report (`POST /api/v1/reports/:id/flag`) | Yes (non-owner) | Yes (non-owner) | Yes (non-owner) |
| View admin analytics (`GET /api/v1/admin/analytics`) | No (403) | Yes | Yes |
| Search/inspect reports & moderation history | No (403) | Yes | Yes |
| Moderate reports (`APPROVE`, `HIDE`, `RESTORE`, `REJECT`, `REMOVE`) | No (403) | Yes | Yes |
| Manage moderation queue (`IN_REVIEW`, `RESOLVED`, `DISMISSED`) | No (403) | Yes | Yes |
| Search/inspect user accounts | No (403) | Yes | Yes |
| Suspend / reinstate user accounts (`PATCH /api/v1/admin/users/:id/status`) | No (403) | No (403) | Yes (cannot target `ADMIN`) |
| View detection worker status (`GET /api/v1/admin/suspicious-activity/status`) | No (403) | Yes | Yes |
| Run suspicious activity scan & review/resolve/dismiss alerts | No (403) | Yes | Yes |
| View immutable audit logs (`GET /api/v1/admin/audit-logs`) | No (403) | Yes | Yes |

## Automatic Suspicious Activity Detection & Durable Worker

### Event-to-Rule Architecture
Every detection job is persisted transactionally into PostgreSQL `detection_jobs` inside the originating business transaction, then dispatched via BullMQ (`lostloop-detection`) with a 30-second PostgreSQL `FOR UPDATE SKIP LOCKED` polling/recovery loop (handling Redis outages and stale worker locks `> 5 minutes`) plus a 15-minute UTC-bucketed recurring reconciliation scheduler:

| Application Event | Detection Rules Triggered |
| --- | --- |
| `REPORT_CREATED` (`createReport`) | `DUPLICATE_REPORT_FLOOD`, `BURST_REPORT_CREATION`, `MANIPULATED_OR_MISLEADING_REPORT` |
| `REPORT_UPDATED` (`updateReport`) | `DUPLICATE_REPORT_FLOOD`, `MANIPULATED_OR_MISLEADING_REPORT` |
| `CLAIM_SUBMITTED` (`submitClaim`) | `BROAD_MULTI_CATEGORY_CLAIMS` |
| `CLAIM_REJECTED` (`decideClaim` manual `REJECTED`) | `EXCESSIVE_REJECTED_CLAIMS` |
| `REPORT_FLAGGED` (`flagReportForModeration`) | `REPEATED_USER_FLAGS` |
| `SCHEDULED_RECONCILIATION` (recurring every 15m, hourly UTC dedupe) | All 6 rules |
| `MANUAL_SCAN` (`POST /api/v1/admin/suspicious-activity/scan`) | All 6 rules |

### Six Detection Rules & Thresholds
1. `DUPLICATE_REPORT_FLOOD` (`MEDIUM`): Same user, same `category`, active non-deleted & non-`REJECTED`/`REMOVED` reports within 7 days matching exact normalized title or Jaccard token similarity `>= 0.75` (`>= 3` reports). Unrelated users reporting common objects are not flagged.
2. `BURST_REPORT_CREATION` (`HIGH`): Same user creating `>= 5` non-deleted reports within `60` minutes.
3. `EXCESSIVE_REJECTED_CLAIMS` (`HIGH`): `>= 3` manually rejected claims (`status = 'REJECTED'` with `reviewed_at` in last `30` days, excluding `PENDING`, `WITHDRAWN`, `APPROVED`, and auto-closed competing claims).
4. `BROAD_MULTI_CATEGORY_CLAIMS` (`MEDIUM`): Broad investigation indicator — `>= 3` non-withdrawn unlinked claims (`linked_lost_report_id IS NULL`) across `>= 3` distinct categories within `24` hours. Requires human review; does not prove fraud.
5. `REPEATED_USER_FLAGS` (`CRITICAL`): Open/in-review `USER_FLAG` moderation cases targeting an account's reports from `>= 2` distinct reporters within `14` days (dismissed/withdrawn flags excluded).
6. `MANIPULATED_OR_MISLEADING_REPORT` (`LOW`): Deterministic off-platform payment/contact bait phrase check (`wire transfer`, `western union`, `send reward first`, `gift card`, `crypto fee`, `whatsapp me`) on active reports within `30` days.

**Human-in-the-loop safeguard:** Alerts follow `OPEN -> UNDER_REVIEW -> RESOLVED | DISMISSED` and never automatically suspend users or remove reports.

### Worker Observability
- `GET /api/v1/admin/suspicious-activity/status` — Returns `{ workerRunning, pendingJobs, processingJobs, completedJobs, failedJobs, totalRetries, lastSuccessAt, lastFailureAt, lastScheduledRunAt, avgProcessingMs }` (staff-only).

## Account State, Suspension Expiry & Activity Measurement

- **Account State Model:** `is_active` represents independent account activation/deactivation; `is_suspended` + `suspended_until` represent administrative suspension (`suspended_until IS NULL` = permanent suspension; `suspended_until > NOW()` = active temporary suspension; `suspended_until <= NOW()` = automatically expired temporary suspension).
- **Suspension & Session Revocation:** `PATCH /api/v1/admin/users/:id/status` (`ADMIN`-only) sets `is_suspended = TRUE`, `suspended_until` (must be in the future if provided), and `suspension_reason` without altering `is_active`, and revokes all active `refresh_sessions`. Previously revoked sessions remain invalid even after temporary suspension expiry, requiring fresh login. `REINSTATE` clears `is_suspended`, `suspended_until`, and `suspension_reason` without altering `is_active` (an independently deactivated account with `is_active = FALSE` remains blocked even after suspension expiry or reinstatement).
- **Activity Measurement (`last_activity_at`):** Updated on successful login and on response completion (`res.once("finish")` with `2xx`/`3xx`, non-aborted, throttled 5m, monotonic `GREATEST`), excluding `/health`, `/notifications` polling, `/suspicious-activity/status`, 4xx/5xx, and anonymous requests. Never falls back to `created_at`.

## Analytics Metric Definitions & UTC Timezone Contract

- **Canonical Timezone:** All analytics queries interpret `from` and `to` (`YYYY-MM-DD`) in **UTC** using a **half-open interval** `[from 00:00:00Z, (to + 1 day) 00:00:00Z)`. Malformed dates or reversed ranges (`from > to`) return `400`.
- **Account Deletion Note:** `users` uses `is_active` (independent deactivation) and `is_suspended`/`suspended_until` (suspension); account deletion is not implemented in `users`.

| Metric Group | Metric | Timestamp / State Semantics |
| --- | --- | --- |
| Users | `totalRegistered` | Period: `users.created_at` in UTC interval |
| Users | `activeLast7d` / `activeLast30d` | Snapshot: `is_active = TRUE` AND `(is_suspended = FALSE OR suspended_until <= NOW())` AND `last_activity_at IS NOT NULL` within trailing 7d / 30d |
| Users | `suspendedCount` | Snapshot: `is_suspended = TRUE AND (suspended_until IS NULL OR suspended_until > NOW())` (excludes expired temporary suspensions and does not conflate `is_active = FALSE` deactivation with suspension) |
| Users | `currentlyEligibleCount` | Snapshot: `is_active = TRUE AND (is_suspended = FALSE OR suspended_until <= NOW())` |
| Reports | `totalLost`, `totalFound`, `openCount`, `pendingReturnCount`, `closedCount` | Period (`created_at`): non-deleted and `moderation_status NOT IN ('HIDDEN', 'REJECTED', 'REMOVED')` |
| Reports | `rejectedCount`, `moderatedHiddenOrRemovedCount` | Period (`created_at`): rejected / moderated or deleted reports |
| Claims | `totalSubmitted`, `pendingCount`, `approvedCount`, `rejectedCount`, `withdrawnCount` | Period (`claims.submitted_at`) |
| Reunifications | `resolvedHandoversCount` | Period (`item_handovers.resolved_at`): `status = 'RESOLVED'` attributed to actual resolution time |
| Reunifications | `disputedHandoversCount` | Period (`item_handovers.disputed_at`): `status = 'DISPUTED'` |
| Moderation | `openCasesCount`, `inReviewCasesCount` | Current-state snapshot |
| Moderation | `resolvedCasesCount`, `dismissedCasesCount`, `avgResolutionHours` | Period (`moderation_cases.resolved_at`): completed cases only |
| Alerts | `openAlertsCount`, `underReviewAlertsCount`, `bySeverity` | Current-state snapshot (`OPEN` / `UNDER_REVIEW`) |
| Alerts | `createdInRangeCount`, `resolvedInRangeCount`, `dismissedInRangeCount`, `avgResolutionHours` | Period (`created_at` for created; `resolved_at` for resolved/dismissed & avg resolution time) |
