-- Phase 9 Corrective: Durable Detection Jobs Outbox, User Activity Timestamp, and Analytics Indexes

-- 1. Track genuine authenticated user activity separately from registration created_at
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ NULL;

-- Backfill only from genuine prior logins; never fabricate from created_at
UPDATE users
SET last_activity_at = last_login_at
WHERE last_activity_at IS NULL
  AND last_login_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_last_activity_at
  ON users (last_activity_at DESC)
  WHERE is_active = TRUE;

-- 2. Durable PostgreSQL-backed detection jobs queue / outbox
CREATE TABLE IF NOT EXISTS detection_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type VARCHAR(40) NOT NULL CHECK (
    event_type IN (
      'REPORT_CREATED',
      'REPORT_UPDATED',
      'CLAIM_SUBMITTED',
      'CLAIM_REJECTED',
      'REPORT_FLAGGED',
      'SCHEDULED_RECONCILIATION',
      'MANUAL_SCAN'
    )
  ),
  rule_codes TEXT[] NOT NULL DEFAULT '{}'::text[],
  target_user_id UUID NULL REFERENCES users(id) ON DELETE CASCADE,
  target_report_id UUID NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  dedupe_key VARCHAR(200) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')
  ),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_at TIMESTAMPTZ NULL,
  locked_by VARCHAR(100) NULL,
  last_error TEXT NULL,
  processing_ms INTEGER NULL,
  alerts_created INTEGER NOT NULL DEFAULT 0,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_detection_jobs_active_dedupe
  ON detection_jobs (dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('PENDING', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_detection_jobs_claim
  ON detection_jobs (status, next_run_at, created_at)
  WHERE status IN ('PENDING', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_detection_jobs_created_at
  ON detection_jobs (created_at DESC);

-- 3. Analytics resolution-timestamp indexes
CREATE INDEX IF NOT EXISTS idx_item_handovers_resolved_at
  ON item_handovers (resolved_at)
  WHERE status = 'RESOLVED' AND resolved_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_moderation_cases_resolved_at
  ON moderation_cases (resolved_at)
  WHERE resolved_at IS NOT NULL;

ALTER TABLE suspicious_activity_alerts
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ NULL;

UPDATE suspicious_activity_alerts
SET resolved_at = reviewed_at
WHERE resolved_at IS NULL
  AND status IN ('RESOLVED', 'DISMISSED')
  AND reviewed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_suspicious_alerts_created_at
  ON suspicious_activity_alerts (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_suspicious_alerts_resolved_at
  ON suspicious_activity_alerts (resolved_at)
  WHERE resolved_at IS NOT NULL;
