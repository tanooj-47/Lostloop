-- Gate 2: EmbeddingGemma 2 (512d) HNSW Indexes & Durable PostgreSQL Matching Outbox
-- Additive, idempotent, and backward-compatible: preserves all existing MiniLM (384d) and CLIP (512d)
-- embeddings and HNSW indexes for zero-downtime staging, evaluation, and instant rollback.

-- 1. Partial HNSW indexes for @cf/google/embeddinggemma-2 (512-dim) matching 0011 prefilter query pattern
DO $$
DECLARE
  cat TEXT;
  rtype TEXT;
  mod TEXT;
  cats TEXT[] := ARRAY[
    'ELECTRONICS',
    'DOCUMENTS',
    'KEYS',
    'WALLET_BAG',
    'CLOTHING',
    'ACCESSORIES',
    'BOOKS',
    'OTHER'
  ];
  rtypes TEXT[] := ARRAY['LOST', 'FOUND'];
  mods TEXT[] := ARRAY['TEXT', 'IMAGE'];
BEGIN
  FOREACH mod IN ARRAY mods LOOP
    FOREACH cat IN ARRAY cats LOOP
      FOREACH rtype IN ARRAY rtypes LOOP
        EXECUTE format(
          'CREATE INDEX IF NOT EXISTS %I ON report_embedding_versions USING hnsw ((vector_data::vector(512)) vector_cosine_ops) WHERE modality = %L AND model = ''@cf/google/embeddinggemma-2'' AND status = ''READY'' AND is_active = TRUE AND report_status = ''OPEN'' AND deleted_at IS NULL AND category = %L AND report_type = %L',
          'idx_rev_' || lower(mod) || '_gemma2_hnsw_' || lower(cat) || '_' || lower(rtype),
          mod,
          cat,
          rtype
        );
      END LOOP;
    END LOOP;
  END LOOP;
END $$;

-- 2. Durable PostgreSQL-backed matching jobs outbox (survives Redis/BullMQ outages & worker restarts)
CREATE TABLE IF NOT EXISTS matching_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  modality VARCHAR(10) NOT NULL DEFAULT 'BOTH' CHECK (modality IN ('TEXT', 'IMAGE', 'BOTH')),
  force BOOLEAN NOT NULL DEFAULT FALSE,
  dedupe_key VARCHAR(200) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')
  ),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_at TIMESTAMPTZ NULL,
  locked_by VARCHAR(100) NULL,
  last_error TEXT NULL,
  processing_ms INTEGER NULL,
  matches_upserted INTEGER NOT NULL DEFAULT 0,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_matching_jobs_active_dedupe
  ON matching_jobs (dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('PENDING', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_matching_jobs_claim
  ON matching_jobs (status, next_run_at, created_at)
  WHERE status IN ('PENDING', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_matching_jobs_report_id
  ON matching_jobs (report_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_matching_jobs_updated_at ON matching_jobs;
CREATE TRIGGER trg_matching_jobs_updated_at
  BEFORE UPDATE ON matching_jobs
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
