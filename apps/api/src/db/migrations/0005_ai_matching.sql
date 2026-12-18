-- Phase 5: AI-Powered Matching Engine schema

CREATE TABLE IF NOT EXISTS report_embeddings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL UNIQUE REFERENCES item_reports(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  text_provider TEXT NOT NULL,
  text_model TEXT NOT NULL,
  text_dimensions INTEGER NOT NULL CHECK (text_dimensions > 0),
  text_embedding vector NOT NULL,
  image_provider TEXT NULL,
  image_model TEXT NULL,
  image_dimensions INTEGER NULL CHECK (image_dimensions IS NULL OR image_dimensions > 0),
  image_embedding vector NULL,
  image_content_hash TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_report_embeddings_updated_at ON report_embeddings;
CREATE TRIGGER trg_report_embeddings_updated_at
  BEFORE UPDATE ON report_embeddings
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_report_embeddings_report_id
  ON report_embeddings(report_id);

CREATE TABLE IF NOT EXISTS report_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lost_report_id UUID NOT NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  found_report_id UUID NOT NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  text_score REAL NOT NULL DEFAULT 0,
  image_score REAL NULL,
  category_score REAL NOT NULL DEFAULT 0,
  attribute_score REAL NULL,
  geo_score REAL NULL,
  temporal_score REAL NOT NULL DEFAULT 0,
  relevance_score REAL NOT NULL,
  algorithm_version TEXT NOT NULL,
  explanations JSONB NOT NULL DEFAULT '[]'::jsonb,
  missing_signals JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'SUGGESTED' CHECK (
    status IN ('SUGGESTED', 'VIEWED', 'DISMISSED', 'CLAIM_SUBMITTED', 'RESOLVED')
  ),
  lost_content_hash TEXT NOT NULL,
  found_content_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_report_matches_pair UNIQUE (lost_report_id, found_report_id),
  CONSTRAINT chk_report_matches_distinct CHECK (lost_report_id <> found_report_id)
);

DROP TRIGGER IF EXISTS trg_report_matches_updated_at ON report_matches;
CREATE TRIGGER trg_report_matches_updated_at
  BEFORE UPDATE ON report_matches
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_report_matches_lost_report_id ON report_matches(lost_report_id);
CREATE INDEX IF NOT EXISTS idx_report_matches_found_report_id ON report_matches(found_report_id);
CREATE INDEX IF NOT EXISTS idx_report_matches_status ON report_matches(status);
CREATE INDEX IF NOT EXISTS idx_report_matches_relevance ON report_matches(relevance_score DESC);
