# LostLoop — Browser QA & End-to-End Verification Report

## Routes Audited
- `/` (`OverviewPage`) — Public
- `/reports` (`ReportsExplorerPage`) — Public
- `/reports/new` (`CreateReportPage`) — Protected
- `/reports/mine` (`MyReportsPage`) — Protected
- `/reports/:id` (`ReportDetailPage`) — Public (owner-scoped actions & private identifiers)
- `/reports/:id/claim` (`SubmitClaimPage`) — Protected
- `/claims/mine` (`MyClaimsPage`) — Protected
- `/claims/received` (`ClaimsReceivedPage`) — Protected
- `/claims/:id` (`ClaimDetailPage`) — Protected (participant/staff authorized)
- `/login`, `/register`, `/verify-email`, `/forgot-password`, `/reset-password` — Public
- `/profile` (`ProfilePage`) — Protected
- `*` (`NotFoundPage`) — 404 fallback

## Browser & Viewport Coverage
- **Browser:** Chromium (`160.0.8195.19` via `@playwright/test`)
- **Viewports verified with zero horizontal overflow:** `1440×900` (Desktop), `1366×768` (Laptop), `768×1024` (Tablet), `390×844` (Mobile, including mobile navigation menu toggle).

## Defects Discovered & Fixed
1. **Critical — React StrictMode Double-Verification Consumed Single-Use Token (`VerifyEmailPage.tsx`):**
   - *Root Cause:* `useEffect` fired `POST /auth/verify-email` twice in React 19 `StrictMode`, causing the second call to fail with `400 VERIFICATION_TOKEN_USED` after the first call consumed the token.
   - *Fix:* Deduplicated verification requests per token using a single-flight `Map<string, Promise<MessageResponse>>`.
2. **Medium — Unauthenticated `401` Console Noise on Every Page Load (`csrf.ts`, `AuthContext.tsx`):**
   - *Root Cause:* `AuthContext` unconditionally called `POST /api/v1/auth/refresh` on mount even when no session existed, generating `401 Unauthorized` console errors on public routes.
   - *Fix:* Added non-sensitive `lostloop_has_session` cookie set on login/refresh and cleared on logout/401, so `AuthContext` only invokes `/auth/refresh` when a session cookie exists.
3. **Medium — Missing 404 Fallback Route (`App.tsx`, `NotFoundPage.tsx`):**
   - *Root Cause:* Unknown URLs rendered an empty `<main>` area.
   - *Fix:* Added `NotFoundPage` on `<Route path="*">`.
4. **Medium — Missing Password Confirmation & Report Date/Clear Filters (`RegisterPage.tsx`, `ResetPasswordPage.tsx`, `ReportsExplorerPage.tsx`):**
   - *Fix:* Added `Confirm Password` mismatch validation on registration and password reset, and added `dateFrom`/`dateTo` filters, `Clear Filters`, and URL query-param persistence on `ReportsExplorerPage`.

## Regression Tests Added
- Playwright E2E suite: [e2e/lostloop.spec.ts](file:///c:/Users/TANOOJ/OneDrive/Desktop/Lost%20Found/e2e/lostloop.spec.ts) (`playwright.config.ts`)
- React `StrictMode` single-flight email verification test in [AuthPages.test.tsx](file:///c:/Users/TANOOJ/OneDrive/Desktop/Lost%20Found/apps/web/src/pages/AuthPages.test.tsx)
