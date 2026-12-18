-- Phase 3: Lost & Found Reporting System schema

CREATE TABLE IF NOT EXISTS item_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_type TEXT NOT NULL CHECK (report_type IN ('LOST', 'FOUND')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL CHECK (
    category IN (
      'ELECTRONICS',
      'DOCUMENTS',
      'KEYS',
      'WALLET_BAG',
      'CLOTHING',
      'ACCESSORIES',
      'BOOKS',
      'OTHER'
    )
  ),
  item_brand TEXT NULL,
  item_color TEXT NULL,
  item_identifiers TEXT NULL,
  location_description TEXT NOT NULL,
  approximate_location geography(Point, 4326) NULL,
  incident_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ NULL
);

DROP TRIGGER IF EXISTS trg_item_reports_updated_at ON item_reports;
CREATE TRIGGER trg_item_reports_updated_at
  BEFORE UPDATE ON item_reports
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_item_reports_user_id
  ON item_reports(user_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_item_reports_type_status
  ON item_reports(report_type, status)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_item_reports_category
  ON item_reports(category)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_item_reports_incident_date
  ON item_reports(incident_date DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_item_reports_created_at
  ON item_reports(created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_item_reports_approx_location
  ON item_reports USING GIST (approximate_location)
  WHERE deleted_at IS NULL AND approximate_location IS NOT NULL;

CREATE TABLE IF NOT EXISTS report_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES item_reports(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_images_report_order
  ON report_images(report_id, display_order);
