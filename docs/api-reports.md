# LostLoop API — Phase 3 Lost & Found Reporting System

Base path: `/api/v1`

## Privacy & Authorization Rules

- **Public vs Owner Fields:** `itemIdentifiers` (private verification details) and `approximate_location` (PostGIS point) are **never** exposed in public endpoints (`GET /reports` or unauthenticated/non-owner `GET /reports/:id`). Only the report owner, `MODERATOR`, or `ADMIN` receives `itemIdentifiers`.
- **No Account Leakage:** Report responses never expose the reporter's email address or internal user metadata.
- **Ownership Enforcement:** `PATCH /reports/:id`, `PATCH /reports/:id/status`, `DELETE /reports/:id`, `POST /reports/:id/images`, and `DELETE /reports/:id/images/:imageId` require the authenticated report owner (or `MODERATOR`/`ADMIN`).

## Report Endpoints

### `GET /api/v1/reports`
- **Auth:** Public
- **Query Params:** `q`, `reportType` (`LOST`|`FOUND`), `category`, `status` (`OPEN`|`CLOSED`), `dateFrom`, `dateTo`, `sort` (`newest`|`oldest`), `page`, `limit` (max 50)
- **Response `200`:** `{ items: PublicItemReport[], pagination: { page, limit, total, totalPages } }`

### `GET /api/v1/reports/mine`
- **Auth:** `Authorization: Bearer <token>`
- **Query Params:** `status` (`OPEN`|`CLOSED`)
- **Response `200`:** `OwnerItemReport[]`

### `POST /api/v1/reports`
- **Auth:** `Authorization: Bearer <token>` (Rate-limited)
- **Body:** `{ reportType, title, description, category, itemBrand?, itemColor?, itemIdentifiers?, locationDescription, approximateLat?, approximateLng?, incidentDate }`
- **Response `201`:** `OwnerItemReport`

### `GET /api/v1/reports/:id`
- **Auth:** Optional (`Authorization: Bearer <token>`)
- **Response `200`:** `OwnerItemReport` (if owner/moderator/admin) or `PublicItemReport`

### `PATCH /api/v1/reports/:id`
- **Auth:** `Authorization: Bearer <token>` (Owner / Moderator / Admin)
- **Response `200`:** `OwnerItemReport`

### `PATCH /api/v1/reports/:id/status`
- **Auth:** `Authorization: Bearer <token>` (Owner / Moderator / Admin)
- **Body:** `{ "status": "OPEN" | "CLOSED" }`
- **Response `200`:** `OwnerItemReport`

### `DELETE /api/v1/reports/:id`
- **Auth:** `Authorization: Bearer <token>` (Owner / Moderator / Admin)
- **Behavior:** Soft-deletes `item_reports` (`deleted_at = NOW()`), deletes `report_images` rows inside a transaction, and removes stored image files.

## Image Endpoints & Storage

### `POST /api/v1/reports/:id/images`
- **Auth:** `Authorization: Bearer <token>` (Owner / Moderator / Admin, Rate-limited)
- **Content-Type:** `multipart/form-data` (`images` field, up to `MAX_IMAGES_PER_REPORT`, max `MAX_IMAGE_SIZE_BYTES` each)
- **Validation:** Magic-byte inspection for JPEG, PNG, and WebP (spoofed MIME types and executables are rejected).
- **Response `201`:** `ReportImageInfo[]`

### `GET /api/v1/reports/:id/images/:imageId`
- **Auth:** Public (only for non-deleted reports and valid `report_id` + `image_id` pairs)
- **Headers:** `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, `Cross-Origin-Resource-Policy: cross-origin`

### `DELETE /api/v1/reports/:id/images/:imageId`
- **Auth:** `Authorization: Bearer <token>` (Owner / Moderator / Admin)
- **Response `200`:** `{ "message": "Report image removed successfully." }`

## Local Storage Limitations

- Images are stored in `UPLOAD_DIR` (default `./uploads`) using generated UUID filenames via `LocalStorageProvider`.
- Local disk storage is ephemeral across container rebuilds unless backed by a persistent volume, and is not shared across multiple API replicas; production multi-instance deployments should implement an S3-compatible `StorageProvider`.
