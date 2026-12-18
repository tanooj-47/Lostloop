-- Phase 7: Item Return & Two-Party Handover Workflow

-- 1. Expand item_reports.status to distinguish PENDING_RETURN from CLOSED (returned/closed)
ALTER TABLE item_reports DROP CONSTRAINT IF EXISTS item_reports_status_check;
ALTER TABLE item_reports
  ADD CONSTRAINT item_reports_status_check
  CHECK (status IN ('OPEN', 'PENDING_RETURN', 'CLOSED'));

-- 2. Expand notifications & notification_outbox event types for handover lifecycle
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (
    type IN (
      'NEW_POTENTIAL_MATCH',
      'NEW_CLAIM',
      'CLAIM_APPROVED',
      'CLAIM_REJECTED',
      'CLAIM_WITHDRAWN',
      'MATCH_RESOLVED',
      'HANDOVER_REQUIRED',
      'HANDOVER_CONFIRMED',
      'HANDOVER_COMPLETED',
      'HANDOVER_DISPUTED',
      'HANDOVER_RESOLVED',
      'HANDOVER_CANCELLED'
    )
  );

ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_event_type_check;
ALTER TABLE notification_outbox
  ADD CONSTRAINT notification_outbox_event_type_check
  CHECK (
    event_type IN (
      'NEW_POTENTIAL_MATCH',
      'NEW_CLAIM',
      'CLAIM_APPROVED',
      'CLAIM_REJECTED',
      'CLAIM_WITHDRAWN',
      'MATCH_RESOLVED',
      'HANDOVER_REQUIRED',
      'HANDOVER_CONFIRMED',
      'HANDOVER_COMPLETED',
      'HANDOVER_DISPUTED',
      'HANDOVER_RESOLVED',
      'HANDOVER_CANCELLED'
    )
  );

-- 3. Create item_handovers table
CREATE TABLE IF NOT EXISTS item_handovers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id UUID NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  report_id UUID NOT NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  finder_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claimant_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING_HANDOVER' CHECK (
    status IN ('PENDING_HANDOVER', 'CONFIRMED', 'DISPUTED', 'CANCELLED', 'RESOLVED')
  ),
  finder_confirmed_at TIMESTAMPTZ NULL,
  claimant_confirmed_at TIMESTAMPTZ NULL,
  proposed_handover_at TIMESTAMPTZ NULL,
  handover_notes TEXT NULL,
  dispute_reason TEXT NULL,
  disputed_by_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  disputed_at TIMESTAMPTZ NULL,
  resolved_by_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  resolution_notes TEXT NULL,
  resolution_outcome VARCHAR(20) NULL CHECK (
    resolution_outcome IN ('COMPLETED', 'CANCELLED')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_item_handovers_active_claim
  ON item_handovers (claim_id)
  WHERE status IN ('PENDING_HANDOVER', 'CONFIRMED', 'DISPUTED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_item_handovers_resolved_claim
  ON item_handovers (claim_id)
  WHERE status = 'RESOLVED';

CREATE INDEX IF NOT EXISTS idx_item_handovers_finder
  ON item_handovers (finder_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_item_handovers_claimant
  ON item_handovers (claimant_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_item_handovers_status
  ON item_handovers (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_item_handovers_report
  ON item_handovers (report_id);

DROP TRIGGER IF EXISTS trg_item_handovers_updated_at ON item_handovers;
CREATE TRIGGER trg_item_handovers_updated_at
  BEFORE UPDATE ON item_handovers
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 4. Link notifications directly to item_handovers where applicable
ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS related_handover_id UUID NULL REFERENCES item_handovers(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_related_handover
  ON notifications (related_handover_id)
  WHERE related_handover_id IS NOT NULL;
