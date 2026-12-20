# LostLoop API — Phase 2 Authentication & User Management

Base path: `/api/v1`

All responses follow the standard envelope:

- Success: `{ "success": true, "data": ..., "requestId": "..." }`
- Error: `{ "success": false, "error": { "code": "...", "message": "...", "details"?: [...], "requestId": "..." } }`

## Cookie & CSRF Model

- **Access Token:** Short-lived JWT (`15m` default) returned in JSON response bodies and sent by clients in `Authorization: Bearer <token>`. Kept in memory only on the frontend (never `localStorage`).
- **Refresh Token:** Cryptographically random opaque token stored as a SHA-256 hash in `refresh_sessions`, issued via `HttpOnly`, `SameSite=Lax` (configurable), `Path=/api/v1/auth` cookie (`lostloop_refresh_token`).
- **CSRF Protection:** Cookie-authenticated endpoints (`POST /auth/refresh`, `POST /auth/logout`, `POST /auth/logout-all`) validate `Origin` against `CORS_ORIGIN` and require `X-CSRF-Token` header matching the `lostloop_csrf_token` cookie.

## Endpoints

### `GET /api/v1/auth/csrf`
- **Auth:** Public
- **Response `200`:** `{ "csrfToken": "..." }` and sets `lostloop_csrf_token` cookie.

### `POST /api/v1/auth/register`
- **Auth:** Public (Rate-limited)
- **Body:** `{ "email": string, "password": string, "fullName": string }`
  - Password requires 8–128 chars, 1 uppercase, 1 lowercase, 1 number.
  - Role is always assigned `USER` server-side.
- **Response `201`:** `{ "user": UserProfile, "message": "..." }`
- **Errors:** `400 VALIDATION_ERROR`, `409 EMAIL_ALREADY_EXISTS`, `429 RATE_LIMITED`

### `POST /api/v1/auth/verify-email`
- **Auth:** Public
- **Body:** `{ "token": string }`
- **Response `200`:** `{ "message": "Email address verified successfully. You can now sign in." }`
- **Errors:** `400 INVALID_VERIFICATION_TOKEN`, `400 VERIFICATION_TOKEN_USED`, `400 VERIFICATION_TOKEN_EXPIRED`

### `POST /api/v1/auth/resend-verification`
- **Auth:** Public (Rate-limited)
- **Body:** `{ "email": string }`
- **Response `200`:** Generic non-enumerating success message.

### `POST /api/v1/auth/login`
- **Auth:** Public (Rate-limited)
- **Body:** `{ "email": string, "password": string }`
- **Policy:** Unverified accounts are rejected with `403 EMAIL_NOT_VERIFIED`; inactive accounts with `403 ACCOUNT_INACTIVE`.
- **Response `200`:** `{ "accessToken": string, "expiresInSeconds": number, "user": UserProfile }` + sets `lostloop_refresh_token` (`HttpOnly`) and `lostloop_csrf_token` cookies.
- **Errors:** `401 INVALID_CREDENTIALS`, `403 EMAIL_NOT_VERIFIED`, `403 ACCOUNT_INACTIVE`, `429 RATE_LIMITED`

### `POST /api/v1/auth/refresh`
- **Auth:** `lostloop_refresh_token` cookie + `X-CSRF-Token` header
- **Behavior:** Rotates refresh token and revokes previous token. If a revoked token is replayed, revokes the entire token family (`401 REFRESH_TOKEN_REUSE`).
- **Response `200`:** `{ "accessToken": string, "expiresInSeconds": number, "user": UserProfile }` + rotated cookies.
- **Errors:** `401 MISSING_REFRESH_TOKEN`, `401 INVALID_REFRESH_TOKEN`, `401 REFRESH_TOKEN_REUSE`, `401 REFRESH_TOKEN_EXPIRED`, `403 CSRF_INVALID`

### `POST /api/v1/auth/logout`
- **Auth:** `X-CSRF-Token` header (idempotent; does not leak token validity if token is unknown/expired/already revoked)
- **Behavior:** Serializes on the owning `users` row (`users FOR UPDATE → refresh_sessions FOR UPDATE / UPDATE → COMMIT`) and revokes the supplied token's `token_family_id`, including any replacement descendants if the token was already rotated. Unrelated session families for the same user remain active. Ordinary logout does not trigger `REFRESH_TOKEN_REUSE` security alerts.
- **Response `200`:** `{ "message": "Logged out successfully." }` + clears `lostloop_refresh_token`.

### `POST /api/v1/auth/logout-all`
- **Auth:** `Authorization: Bearer <token>` + `X-CSRF-Token` header
- **Behavior:** Acquires `users FOR UPDATE` first and atomically revokes all active `refresh_sessions` for that user, serializing cleanly with concurrent `login`, `refresh`, `logout`, `reset-password`, and admin suspension transactions.
- **Response `200`:** `{ "message": "Logged out from all active sessions." }` + revokes all active user refresh sessions.

### Session Concurrency & Access-Token Invalidation Semantics
- **User-First Serialization:** `loginUser`, `refreshSession`, `logoutSession`, `logoutAllSessions`, `updateUserRestriction`, and `resetPassword` all acquire `users FOR UPDATE` before locking or mutating `refresh_sessions`.
- **Stateless Access Tokens:** Access tokens are short-lived stateless JWTs verified via `verifyAccessToken`. `logout` and `logout-all` revoke `refresh_sessions` immediately so no new access tokens can be minted, while already-issued access tokens remain valid until their TTL expires (no server-side JWT blacklist is used). Account suspension (`is_suspended`) and deactivation (`is_active = FALSE`) are enforced immediately on every `requireAuth` request.

### `POST /api/v1/auth/forgot-password`
- **Auth:** Public (Rate-limited)
- **Body:** `{ "email": string }`
- **Response `200`:** Generic non-enumerating success message. Sends 30-minute single-use reset link if user exists and is active.

### `POST /api/v1/auth/reset-password`
- **Auth:** Public (Rate-limited)
- **Body:** `{ "token": string, "newPassword": string }`
- **Behavior:** Validates single-use token, updates Argon2id password hash, revokes all active refresh sessions for the user.
- **Response `200`:** `{ "message": "Password reset successful. Please sign in with your new password." }`

### `GET /api/v1/users/me`
- **Auth:** `Authorization: Bearer <token>`
- **Response `200`:** `UserProfile`

### `PATCH /api/v1/users/me`
- **Auth:** `Authorization: Bearer <token>`
- **Body:** `{ "fullName"?: string, "avatarUrl"?: string | null }` (strict schema; `role`, `isActive`, and `emailVerifiedAt` cannot be modified).
- **Response `200`:** Updated `UserProfile`

### `GET /api/v1/users/roles/moderator` & `GET /api/v1/users/roles/admin`
- **Auth:** `Authorization: Bearer <token>` + `requireRole(...)`
- **Response `200`:** `{ "authorized": true, "role": "..." }` or `403 FORBIDDEN`.
