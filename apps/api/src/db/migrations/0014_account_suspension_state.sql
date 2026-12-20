-- Phase 9 Final Hardening: Explicit Account Suspension State (Separating Independent Deactivation from Suspension)

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE;

-- Migrate any previously suspended accounts (is_active = FALSE with suspension metadata)
-- without altering independently deactivated accounts (where suspension_reason and suspended_until are both NULL).
UPDATE users
SET is_suspended = TRUE,
    is_active = TRUE
WHERE is_active = FALSE
  AND (suspension_reason IS NOT NULL OR suspended_until IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_users_eligibility
  ON users (is_active, is_suspended, suspended_until);
