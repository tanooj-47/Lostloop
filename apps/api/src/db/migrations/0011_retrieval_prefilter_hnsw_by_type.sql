-- Phase 8.1 Completion: Eliminate report_type post-filtering in per-category HNSW indexes
-- Splits each per-category partial HNSW index by report_type ('LOST' / 'FOUND') so 100%
-- of rows in each HNSW graph satisfy the retrieval WHERE clause (0% post-filtering).

DO $$
DECLARE
  cat TEXT;
  rtype TEXT;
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
BEGIN
  FOREACH cat IN ARRAY cats LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', 'idx_rev_text_minilm_hnsw_' || lower(cat));
    EXECUTE format('DROP INDEX IF EXISTS %I', 'idx_rev_image_clip_hnsw_' || lower(cat));

    FOREACH rtype IN ARRAY rtypes LOOP
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON report_embedding_versions USING hnsw ((vector_data::vector(384)) vector_cosine_ops) WHERE modality = ''TEXT'' AND model = ''sentence-transformers/all-MiniLM-L6-v2'' AND status = ''READY'' AND is_active = TRUE AND report_status = ''OPEN'' AND deleted_at IS NULL AND category = %L AND report_type = %L',
        'idx_rev_text_minilm_hnsw_' || lower(cat) || '_' || lower(rtype),
        cat,
        rtype
      );
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON report_embedding_versions USING hnsw ((vector_data::vector(512)) vector_cosine_ops) WHERE modality = ''IMAGE'' AND model = ''openai/clip-vit-base-patch32'' AND status = ''READY'' AND is_active = TRUE AND report_status = ''OPEN'' AND deleted_at IS NULL AND category = %L AND report_type = %L',
        'idx_rev_image_clip_hnsw_' || lower(cat) || '_' || lower(rtype),
        cat,
        rtype
      );
    END LOOP;
  END LOOP;
END $$;
