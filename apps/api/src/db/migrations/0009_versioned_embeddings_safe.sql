-- Phase 8.1: Safe Independent Versioned Embeddings & Atomic Activation

CREATE TABLE IF NOT EXISTS report_embedding_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  modality TEXT NOT NULL CHECK (modality IN ('TEXT', 'IMAGE')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  model_version TEXT NOT NULL,
  dimensions INTEGER NOT NULL CHECK (dimensions > 0),
  content_hash TEXT NOT NULL,
  vector_data vector NOT NULL,
  status TEXT NOT NULL DEFAULT 'STAGED' CHECK (status IN ('STAGED', 'READY', 'FAILED')),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  error_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_rev_report_modality_model_ver UNIQUE (report_id, modality, model, model_version)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rev_active_per_modality
  ON report_embedding_versions (report_id, modality)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_rev_lookup
  ON report_embedding_versions (modality, model, model_version, status, is_active);

CREATE INDEX IF NOT EXISTS idx_rev_report_id
  ON report_embedding_versions (report_id);

CREATE INDEX IF NOT EXISTS idx_rev_text_minilm_hnsw
  ON report_embedding_versions
  USING hnsw ((vector_data::vector(384)) vector_cosine_ops)
  WHERE modality = 'TEXT'
    AND model = 'sentence-transformers/all-MiniLM-L6-v2'
    AND status = 'READY'
    AND is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_rev_image_clip_hnsw
  ON report_embedding_versions
  USING hnsw ((vector_data::vector(512)) vector_cosine_ops)
  WHERE modality = 'IMAGE'
    AND model = 'openai/clip-vit-base-patch32'
    AND status = 'READY'
    AND is_active = TRUE;

DROP TRIGGER IF EXISTS trg_report_embedding_versions_updated_at ON report_embedding_versions;
CREATE TRIGGER trg_report_embedding_versions_updated_at
  BEFORE UPDATE ON report_embedding_versions
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- Non-destructive backfill of any existing READY embeddings
INSERT INTO report_embedding_versions (
  report_id, modality, provider, model, model_version, dimensions,
  content_hash, vector_data, status, is_active
)
SELECT
  report_id, 'TEXT', text_provider, text_model, text_model_version, text_dimensions,
  content_hash, text_embedding, 'READY', TRUE
FROM report_embeddings
WHERE embedding_status = 'READY'
ON CONFLICT (report_id, modality, model, model_version) DO NOTHING;

INSERT INTO report_embedding_versions (
  report_id, modality, provider, model, model_version, dimensions,
  content_hash, vector_data, status, is_active
)
SELECT
  report_id, 'IMAGE', image_provider, image_model, COALESCE(image_model_version, 'legacy-v1'),
  image_dimensions, COALESCE(image_content_hash, content_hash), image_embedding, 'READY', TRUE
FROM report_embeddings
WHERE embedding_status = 'READY'
  AND image_embedding IS NOT NULL
  AND image_provider IS NOT NULL
  AND image_model IS NOT NULL
  AND image_dimensions IS NOT NULL
ON CONFLICT (report_id, modality, model, model_version) DO NOTHING;
