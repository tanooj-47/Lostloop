-- Phase 8: Versioned Pretrained Embeddings & pgvector HNSW Indexes

ALTER TABLE report_embeddings
  ADD COLUMN IF NOT EXISTS text_model_version TEXT NOT NULL DEFAULT 'legacy-v1',
  ADD COLUMN IF NOT EXISTS image_model_version TEXT NULL,
  ADD COLUMN IF NOT EXISTS embedding_status TEXT NOT NULL DEFAULT 'READY';

ALTER TABLE report_embeddings DROP CONSTRAINT IF EXISTS report_embeddings_embedding_status_check;
ALTER TABLE report_embeddings
  ADD CONSTRAINT report_embeddings_embedding_status_check
  CHECK (embedding_status IN ('PENDING', 'READY', 'FAILED'));

CREATE INDEX IF NOT EXISTS idx_report_embeddings_model_version_status
  ON report_embeddings (text_model, text_model_version, embedding_status);

CREATE INDEX IF NOT EXISTS idx_report_embeddings_text_minilm_hnsw
  ON report_embeddings
  USING hnsw ((text_embedding::vector(384)) vector_cosine_ops)
  WHERE text_dimensions = 384
    AND text_model = 'sentence-transformers/all-MiniLM-L6-v2'
    AND embedding_status = 'READY';

CREATE INDEX IF NOT EXISTS idx_report_embeddings_image_clip_hnsw
  ON report_embeddings
  USING hnsw ((image_embedding::vector(512)) vector_cosine_ops)
  WHERE image_dimensions = 512
    AND image_model = 'openai/clip-vit-base-patch32'
    AND embedding_status = 'READY';
