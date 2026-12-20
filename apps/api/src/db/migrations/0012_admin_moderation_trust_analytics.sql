-- Phase 9: Admin Moderation, Trust & Operational Analytics schema

ALTER TABLE item_reports
  ADD COLUMN IF NOT EXISTS moderation_status TEXT NOT NULL DEFAULT 'APPROVED'
    CHECK (moderation_status IN ('PENDING_REVIEW', 'APPROVED', 'HIDDEN', 'REJECTED', 'REMOVED')),
  ADD COLUMN IF NOT EXISTS moderation_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS moderated_by_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_item_reports_moderation_status
  ON item_reports(moderation_status)
  WHERE deleted_at IS NULL;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS suspension_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS policy_violation_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS moderation_cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type TEXT NOT NULL CHECK (
    source_type IN ('NEW_REPORT', 'USER_FLAG', 'AUTO_FLAG', 'SUSPICIOUS_ACTIVITY')
  ),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (
    status IN ('OPEN', 'IN_REVIEW', 'RESOLVED', 'DISMISSED')
  ),
  priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (
    priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')
  ),
  target_report_id UUID NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  target_user_id UUID NULL REFERENCES users(id) ON DELETE CASCADE,
  reported_by_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  assigned_to_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  resolution_notes TEXT NULL,
  resolved_by_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_moderation_cases_updated_at ON moderation_cases;
CREATE TRIGGER trg_moderation_cases_updated_at
  BEFORE UPDATE ON moderation_cases
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_moderation_cases_status_priority
  ON moderation_cases(status, priority, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_moderation_cases_target_report
  ON moderation_cases(target_report_id)
  WHERE target_report_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_mod_case_open_flag
  ON moderation_cases(target_report_id, reported_by_user_id)
  WHERE source_type = 'USER_FLAG' AND status IN ('OPEN', 'IN_REVIEW');

CREATE TABLE IF NOT EXISTS suspicious_activity_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_code TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (
    status IN ('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED')
  ),
  dedupe_key TEXT NOT NULL UNIQUE,
  target_user_id UUID NULL REFERENCES users(id) ON DELETE CASCADE,
  target_report_id UUID NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  explanation TEXT NOT NULL,
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  investigation_notes TEXT NULL,
  reviewed_by_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_suspicious_alerts_updated_at ON suspicious_activity_alerts;
CREATE TRIGGER trg_suspicious_alerts_updated_at
  BEFORE UPDATE ON suspicious_activity_alerts
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_suspicious_alerts_status_severity
  ON suspicious_activity_alerts(status, severity, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_suspicious_alerts_target_user
  ON suspicious_activity_alerts(target_user_id)
  WHERE target_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (
    target_type IN ('REPORT', 'USER', 'MODERATION_CASE', 'SUSPICIOUS_ALERT')
  ),
  target_id UUID NOT NULL,
  reason TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_at
  ON admin_audit_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_target
  ON admin_audit_logs(target_type, target_id, created_at DESC);

CREATE OR REPLACE FUNCTION prevent_admin_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_logs is append-only and immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON admin_audit_logs;
CREATE TRIGGER trg_admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON admin_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_admin_audit_log_mutation();
