# LostLoop API — Phase 4 Claims & Ownership Verification

Base path: `/api/v1`

## Claim Lifecycle

`PENDING -> APPROVED | REJECTED | WITHDRAWN`

- Only `PENDING` claims can be approved, rejected, or withdrawn.
- `APPROVED`, `REJECTED`, and `WITHDRAWN` claims are immutable with respect to their final decision.
- **Approval Policy:** Approving a `PENDING` claim atomically (inside a `FOR UPDATE` transaction) marks the claim `APPROVED`, closes the associated `FOUND` report (`status = 'CLOSED'`), and automatically marks any other `PENDING` claims on the same `FOUND` report as `REJECTED`.
- **Rejection Policy:** Rejecting a `PENDING` claim marks it `REJECTED` and preserves the `FOUND` report as `OPEN`.

## Privacy & Access Rules

- Claim evidence (`description`, `identifyingDetails`, `reviewerNotes`, and `claim_evidence_attachments`) is **never** included in public report endpoints (`GET /reports`, `GET /reports/:id`).
- Private evidence attachments are stored in `EVIDENCE_UPLOAD_DIR` (`./uploads/evidence`) using generated UUID filenames and validated via magic-byte inspection.
- Every claim and evidence endpoint requires `Authorization: Bearer <token>` and authorizes only the claimant, the `FOUND` report owner, `MODERATOR`, or `ADMIN`.

## Endpoints

### `POST /api/v1/claims`
- **Auth:** `Authorization: Bearer <token>` (Verified email required, Rate-limited)
- **Body:** `{ reportId, description, identifyingDetails, linkedLostReportId? }`
- **Rules:** Target report must be `OPEN` and `FOUND`; claimant cannot own the target `FOUND` report; cannot have another `PENDING` claim for the same `FOUND` report; optional `linkedLostReportId` must be an existing `LOST` report owned by the claimant.
- **Response `201`:** `ClaimDetail`

### `GET /api/v1/claims/mine`
- **Auth:** `Authorization: Bearer <token>`
- **Query Params:** `status` (`PENDING`|`APPROVED`|`REJECTED`|`WITHDRAWN`)
- **Response `200`:** `ClaimSummary[]`

### `GET /api/v1/claims/received`
- **Auth:** `Authorization: Bearer <token>`
- **Query Params:** `status` (`PENDING`|`APPROVED`|`REJECTED`|`WITHDRAWN`)
- **Response `200`:** `ClaimSummary[]` for all `FOUND` reports owned by the authenticated user.

### `GET /api/v1/reports/:id/claims`
- **Auth:** `Authorization: Bearer <token>` (`FOUND` report owner, `MODERATOR`, or `ADMIN`)
- **Response `200`:** `ClaimSummary[]`

### `GET /api/v1/claims/:id`
- **Auth:** `Authorization: Bearer <token>` (Claimant, `FOUND` report owner, `MODERATOR`, or `ADMIN`)
- **Response `200`:** `ClaimDetail`

### `GET /api/v1/claims/:id/evidence`
- **Auth:** `Authorization: Bearer <token>` (Claimant, `FOUND` report owner, `MODERATOR`, or `ADMIN`)
- **Response `200`:** `ClaimEvidencePayload`

### `POST /api/v1/claims/:id/evidence`
- **Auth:** `Authorization: Bearer <token>` (Claimant only, while `PENDING`, Rate-limited)
- **Content-Type:** `multipart/form-data` (`attachments` field, up to `MAX_EVIDENCE_FILES_PER_CLAIM`)
- **Response `201`:** `ClaimEvidenceAttachment[]`

### `GET /api/v1/claims/:id/evidence/:attachmentId`
- **Auth:** `Authorization: Bearer <token>` (Claimant, `FOUND` report owner, `MODERATOR`, or `ADMIN`)
- **Response `200`:** Binary image stream with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.

### `PATCH /api/v1/claims/:id/withdraw`
- **Auth:** `Authorization: Bearer <token>` (Claimant only, `PENDING` claims only)
- **Response `200`:** `ClaimDetail`

### `PATCH /api/v1/claims/:id/decision`
- **Auth:** `Authorization: Bearer <token>` (`FOUND` report owner, `MODERATOR`, or `ADMIN`; claimant cannot decide their own claim)
- **Body:** `{ decision: "APPROVED" | "REJECTED", reviewerNotes?: string | null }`
- **Response `200`:** `ClaimDetail`
