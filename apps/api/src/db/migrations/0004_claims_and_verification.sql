-- Phase 4: Claims & Ownership Verification schema

CREATE TABLE IF NOT EXISTS claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  claimant_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  linked_lost_report_id UUID NULL REFERENCES item_reports(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  identifying_details TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')
  ),
  reviewer_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewer_notes TEXT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_claims_updated_at ON claims;
CREATE TRIGGER trg_claims_updated_at
  BEFORE UPDATE ON claims
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_claims_report_id ON claims(report_id);
CREATE INDEX IF NOT EXISTS idx_claims_claimant_user_id ON claims(claimant_user_id);
CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status);

-- Prevent duplicate pending claims from the same claimant on the same FOUND report
-- while preserving historical REJECTED / WITHDRAWN claim records.
CREATE UNIQUE INDEX IF NOT EXISTS uq_claims_pending_per_claimant_report
  ON claims(report_id, claimant_user_id)
  WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS claim_evidence_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id UUID NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_claim_evidence_claim_id
  ON claim_evidence_attachments(claim_id);
