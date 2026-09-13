CREATE TABLE IF NOT EXISTS processed_files (
  id SERIAL PRIMARY KEY,
  filename TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  row_count INTEGER DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('success','failed','skipped_duplicate')),
  csv_import_id INTEGER REFERENCES csv_imports(id),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_processed_files_sha256 ON processed_files (sha256);
