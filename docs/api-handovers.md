# LostLoop Phase 7 — Item Return & Handover Workflow

This document describes the two-party physical handover lifecycle, database schema, claim approval semantics, moderator dispute resolution, notifications, and REST API implemented in Phase 7.

## 1. Handover Lifecycle & State Transitions

Approving a claim no longer marks an item as returned. Instead:

- `decideClaim("APPROVED")` transitions the `FOUND` report to `PENDING_RETURN` (reserving it against new claims and matching) and creates an `item_handovers` row in `PENDING_HANDOVER`.
- Both parties must confirm physical handover before the item is marked returned (`CLOSED`).

### Permitted Transitions

| From | To | Trigger | Side Effect |
|---|---|---|---|
| *(Claim Approved)* | `PENDING_HANDOVER` | `decideClaim("APPROVED")` | Report → `PENDING_RETURN`; competing claims → `REJECTED` |
| `PENDING_HANDOVER` | `CONFIRMED` | First party (`FINDER` or `CLAIMANT`) confirms | Notifies other party (`HANDOVER_CONFIRMED`) |
| `CONFIRMED` | `RESOLVED` | Second party confirms | Report → `CLOSED` (returned); notifies both (`HANDOVER_COMPLETED`) |
| `PENDING_HANDOVER` | `CANCELLED` | Either participant cancels before any confirmation | Report → `OPEN` |
| `PENDING_HANDOVER` / `CONFIRMED` | `DISPUTED` | Either participant reports a problem | Blocks normal completion; visible in Moderator Dispute Queue |
| `DISPUTED` | `RESOLVED` | Moderator resolves with `COMPLETED` | Report → `CLOSED`; notifies both (`HANDOVER_RESOLVED`) |
| `DISPUTED` | `CANCELLED` | Moderator resolves with `CANCELLED` | Report → `OPEN`; notifies both (`HANDOVER_RESOLVED`) |

## 2. Database Schema & Historical Compatibility (`0007_handovers.sql`)

- `item_reports.status`: expanded CHECK constraint to `('OPEN', 'PENDING_RETURN', 'CLOSED')`.
- `item_handovers`: stores `claim_id`, `report_id`, `finder_user_id`, `claimant_user_id`, `status`, `finder_confirmed_at`, `claimant_confirmed_at`, `proposed_handover_at`, `handover_notes`, `dispute_reason`, `disputed_by_user_id`, `disputed_at`, `resolved_by_user_id`, `resolution_notes` (moderator-only), `resolution_outcome`, `resolved_at`.
- Partial unique indexes:
  - `uq_item_handovers_active_claim`: prevents multiple active (`PENDING_HANDOVER`, `CONFIRMED`, `DISPUTED`) handovers per claim.
  - `uq_item_handovers_resolved_claim`: prevents multiple `RESOLVED` handovers per claim.
- **Historical Compatibility**: Existing historical `APPROVED` claims (created prior to Phase 7) are preserved as-is without fabricating physical handover confirmations.

## 3. REST API Endpoints (`/api/v1/handovers`)

All endpoints require authentication (`requireAuth`); state-changing `PATCH` routes enforce CSRF (`requireCsrf`).

| Method | Path | Access | Description |
|---|---|---|---|
| `GET` | `/api/v1/handovers/mine` | Participant | List user's handovers (optional `?status=` filter). |
| `GET` | `/api/v1/handovers/moderation/disputes` | `MODERATOR` / `ADMIN` | List all `DISPUTED` handovers for review. |
| `GET` | `/api/v1/handovers/:id` | Participant or Staff | Retrieve handover details (strips `resolutionNotes` for non-staff). |
| `PATCH` | `/api/v1/handovers/:id/confirm` | Finder or Claimant | Role-validated, idempotent, row-locked (`FOR UPDATE`) confirmation. |
| `PATCH` | `/api/v1/handovers/:id/dispute` | Finder or Claimant | Mark handover `DISPUTED` with reason. |
| `PATCH` | `/api/v1/handovers/:id/cancel` | Finder or Claimant | Cancel `PENDING_HANDOVER` (no prior confirmations) and reopen report. |
| `PATCH` | `/api/v1/handovers/:id/resolve` | `MODERATOR` / `ADMIN` | Resolve a `DISPUTED` handover (`COMPLETED` or `CANCELLED`). |
