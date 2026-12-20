-- Phase 8.1 Completion: Pre-filtered per-category HNSW retrieval
-- Denormalizes report_type, category, report_status, deleted_at onto report_embedding_versions
-- with automatic triggers so HNSW indexes eliminate category post-filtering at 50k+ scale.

ALTER TABLE report_embedding_versions
  ADD COLUMN IF NOT EXISTS report_type TEXT,
  ADD COLUMN IF NOT EXISTS category TEXT,
  ADD COLUMN IF NOT EXISTS report_status TEXT,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

UPDATE report_embedding_versions v
SET report_type = r.report_type,
    category = r.category,
    report_status = r.status,
    deleted_at = r.deleted_at
FROM item_reports r
WHERE v.report_id = r.id
  AND (
    v.report_type IS DISTINCT FROM r.report_type
    OR v.category IS DISTINCT FROM r.category
    OR v.report_status IS DISTINCT FROM r.status
    OR v.deleted_at IS DISTINCT FROM r.deleted_at
  );

CREATE OR REPLACE FUNCTION sync_embedding_version_report_meta()
RETURNS TRIGGER AS $$
BEGIN
  SELECT r.report_type, r.category, r.status, r.deleted_at
  INTO NEW.report_type, NEW.category, NEW.report_status, NEW.deleted_at
  FROM item_reports r
  WHERE r.id = NEW.report_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_rev_meta_from_report ON report_embedding_versions;
CREATE TRIGGER trg_sync_rev_meta_from_report
  BEFORE INSERT OR UPDATE OF report_id ON report_embedding_versions
  FOR EACH ROW
  EXECUTE FUNCTION sync_embedding_version_report_meta();

CREATE OR REPLACE FUNCTION propagate_report_meta_to_embeddings()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE report_embedding_versions
  SET report_type = NEW.report_type,
      category = NEW.category,
      report_status = NEW.status,
      deleted_at = NEW.deleted_at
  WHERE report_id = NEW.id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_propagate_report_meta_to_rev ON item_reports;
CREATE TRIGGER trg_propagate_report_meta_to_rev
  AFTER UPDATE OF report_type, category, status, deleted_at ON item_reports
  FOR EACH ROW
  EXECUTE FUNCTION propagate_report_meta_to_embeddings();

DO $$
DECLARE
  cat TEXT;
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
BEGIN
  FOREACH cat IN ARRAY cats LOOP
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON report_embedding_versions USING hnsw ((vector_data::vector(384)) vector_cosine_ops) WHERE modality = ''TEXT'' AND model = ''sentence-transformers/all-MiniLM-L6-v2'' AND status = ''READY'' AND is_active = TRUE AND report_status = ''OPEN'' AND deleted_at IS NULL AND category = %L',
      'idx_rev_text_minilm_hnsw_' || lower(cat),
      cat
    );
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON report_embedding_versions USING hnsw ((vector_data::vector(512)) vector_cosine_ops) WHERE modality = ''IMAGE'' AND model = ''openai/clip-vit-base-patch32'' AND status = ''READY'' AND is_active = TRUE AND report_status = ''OPEN'' AND deleted_at IS NULL AND category = %L',
      'idx_rev_image_clip_hnsw_' || lower(cat),
      cat
    );
  END LOOP;
END $$;
