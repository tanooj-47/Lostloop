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
| Run suspicious activity scan & review/resolve/dismiss alerts | No (403) | Yes | Yes |
| View immutable audit logs (`GET /api/v1/admin/audit-logs`) | No (403) | Yes | Yes |

## Endpoints

### User Report Flagging
- `POST /api/v1/reports/:id/flag` — Authenticated non-owners submit a `USER_FLAG` moderation case (`{ reason }`, 5–1000 chars). Duplicate open flags by the same user on the same report return `409`.

### Report Moderation & Queue
- `GET /api/v1/admin/reports` — Search/filter across all reports (`q`, `reportType`, `category`, `status`, `moderationStatus`, `ownerId`, `dateFrom`, `dateTo`, `includeDeleted`, `page`, `limit`).
- `GET /api/v1/admin/reports/:id` — Full report detail, images, and `admin_audit_logs` moderation history.
- `PATCH /api/v1/admin/reports/:id/moderation` — `{ action: "APPROVE" | "HIDE" | "RESTORE" | "REJECT" | "REMOVE", reason }`.
  - `HIDE`, `REJECT`, and `REMOVE` exclude the report from public browsing (`moderation_status` filtering). `REJECT` and `REMOVE` increment `policy_violation_count`. Open `moderation_cases` for the report are automatically resolved.
- `GET /api/v1/admin/moderation-queue` — Centralized queue (`status`: `OPEN | IN_REVIEW | RESOLVED | DISMISSED`, `sourceType`, `priority`, pagination).
- `PATCH /api/v1/admin/moderation-queue/:id` — Transition `OPEN` or `IN_REVIEW` cases to `IN_REVIEW`, `RESOLVED`, or `DISMISSED` with `notes`. Terminal cases (`RESOLVED` / `DISMISSED`) reject further transitions (`409`).

### User Account Governance
- `GET /api/v1/admin/users` — Search/filter users (`q`, `role`, `isActive`, `minViolations`, pagination).
- `GET /api/v1/admin/users/:id` — User summary, recent reports, and audit history.
- `PATCH /api/v1/admin/users/:id/status` — `ADMIN`-only (`{ action: "SUSPEND" | "REINSTATE", reason, suspendedUntil? }`).
  - `SUSPEND` sets `is_active = FALSE`, stores `suspended_until`/`suspension_reason`, and immediately revokes all active `refresh_sessions` (`requireAuth` immediately rejects suspended accounts).
  - `REINSTATE` sets `is_active = TRUE` and clears suspension fields.

### Suspicious Activity Detection
- `POST /api/v1/admin/suspicious-activity/scan` — Runs the 6-rule deterministic heuristic scanner and inserts deduplicated `OPEN` alerts (`dedupe_key`):
  1. `DUPLICATE_REPORT_FLOOD` (`MEDIUM`): `>= 3` reports with identical normalized title by the same user within 7 days.
  2. `BURST_REPORT_CREATION` (`HIGH`): `>= 5` reports created by the same user within 60 minutes.
  3. `EXCESSIVE_REJECTED_CLAIMS` (`HIGH`): `>= 3` `REJECTED` claims by the same claimant.
  4. `UNRELATED_MULTI_CATEGORY_CLAIMS` (`MEDIUM`): claims across `>= 3` distinct categories by the same user within 24 hours.
  5. `REPEATED_USER_FLAGS` (`CRITICAL`): open `USER_FLAG` reports from `>= 2` distinct reporters targeting the same account.
  6. `MANIPULATED_OR_MISLEADING_REPORT` (`LOW`): off-platform payment/contact bait phrases (`wire transfer`, `western union`, `send reward first`, `gift card`, `crypto fee`, `whatsapp me`).
- **Human-in-the-loop safeguard:** Heuristic alerts never auto-suspend or auto-punish accounts.
- `GET /api/v1/admin/suspicious-activity` — Filter by `status` (`OPEN | UNDER_REVIEW | RESOLVED | DISMISSED`), `severity`, `ruleCode`, `targetUserId`.
- `GET /api/v1/admin/suspicious-activity/:id` — Alert detail with explainable `evidence`.
- `PATCH /api/v1/admin/suspicious-activity/:id` — Transition `OPEN | UNDER_REVIEW` to `UNDER_REVIEW | RESOLVED | DISMISSED` with `notes`.

### Operational Analytics & Audit Logs
- `GET /api/v1/admin/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD` — SQL aggregates for users, reports (Lost/Found/Open/Pending Return/Closed/Hidden/Flagged), claims, reunifications (`item_handovers.status = 'RESOLVED'`), moderation queue SLA, open alerts by severity, category/status distributions, daily trends, and match-to-claim conversion.
- `GET /api/v1/admin/audit-logs` — Query append-only `admin_audit_logs` protected by PostgreSQL trigger `trg_admin_audit_logs_immutable` (rejects `UPDATE` and `DELETE`).
