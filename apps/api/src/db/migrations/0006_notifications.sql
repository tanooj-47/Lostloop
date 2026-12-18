-- Phase 6: Notifications, Preferences & Transactional Outbox

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type VARCHAR(40) NOT NULL CHECK (
    type IN (
      'NEW_POTENTIAL_MATCH',
      'NEW_CLAIM',
      'CLAIM_APPROVED',
      'CLAIM_REJECTED',
      'CLAIM_WITHDRAWN',
      'MATCH_RESOLVED'
    )
  ),
  title VARCHAR(180) NOT NULL,
  message TEXT NOT NULL,
  related_report_id UUID NULL REFERENCES item_reports(id) ON DELETE SET NULL,
  related_claim_id UUID NULL REFERENCES claims(id) ON DELETE SET NULL,
  related_match_id UUID NULL REFERENCES report_matches(id) ON DELETE SET NULL,
  dedupe_key VARCHAR(200) NULL,
  read_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_created
  ON notifications (recipient_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON notifications (recipient_user_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_related_entities
  ON notifications (related_report_id, related_claim_id, related_match_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_recipient_dedupe
  ON notifications (recipient_user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  in_app_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  match_email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  claim_email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_notification_preferences_updated_at ON notification_preferences;
CREATE TRIGGER trg_notification_preferences_updated_at
  BEFORE UPDATE ON notification_preferences
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id UUID NULL REFERENCES notifications(id) ON DELETE CASCADE,
  recipient_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type VARCHAR(40) NOT NULL CHECK (
    event_type IN (
      'NEW_POTENTIAL_MATCH',
      'NEW_CLAIM',
      'CLAIM_APPROVED',
      'CLAIM_REJECTED',
      'CLAIM_WITHDRAWN',
      'MATCH_RESOLVED'
    )
  ),
  dedupe_key VARCHAR(200) NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'DISPATCHED', 'SKIPPED', 'FAILED')
  ),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dispatched_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_notification_outbox_dedupe UNIQUE (dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_notification_outbox_pending
  ON notification_outbox (status, next_retry_at)
  WHERE status IN ('PENDING', 'FAILED');

DROP TRIGGER IF EXISTS trg_notification_outbox_updated_at ON notification_outbox;
CREATE TRIGGER trg_notification_outbox_updated_at
  BEFORE UPDATE ON notification_outbox
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
