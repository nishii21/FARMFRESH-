-- Isolated point-in-time snapshot staging. This is NOT a fallback/read path.
CREATE TABLE IF NOT EXISTS firestore_shadow_snapshot_state (
  source_collection TEXT PRIMARY KEY,
  active_generation INTEGER NOT NULL DEFAULT 0,
  candidate_generation INTEGER,
  snapshot_read_time TEXT,
  snapshot_cursor TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS firestore_shadow_snapshot_documents (
  source_collection TEXT NOT NULL,
  generation INTEGER NOT NULL,
  source_document_id TEXT NOT NULL,
  source_update_time TEXT,
  payload_json TEXT,
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0,1)),
  PRIMARY KEY (source_collection, generation, source_document_id)
);
CREATE INDEX IF NOT EXISTS idx_snapshot_generation_live
  ON firestore_shadow_snapshot_documents (source_collection, generation, is_deleted);
