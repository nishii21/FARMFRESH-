-- Durable replication bookkeeping for the inactive D1 shadow store.
-- This migration adds metadata only. It does not copy data or enable fallback.
CREATE TABLE IF NOT EXISTS firestore_shadow_collection_state (
  source_collection TEXT PRIMARY KEY,
  active_generation INTEGER NOT NULL DEFAULT 0 CHECK (active_generation >= 0),
  scan_status TEXT NOT NULL DEFAULT 'never'
    CHECK (scan_status IN ('never', 'scanning', 'reconciling', 'ready', 'error')),
  scan_started_at TEXT,
  scan_completed_at TEXT,
  next_page_token TEXT,
  last_successful_reconcile_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS firestore_shadow_replication_runs (
  run_id TEXT PRIMARY KEY,
  source_collection TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  status TEXT NOT NULL
    CHECK (status IN ('scanning', 'reconciling', 'completed', 'failed')),
  started_at TEXT NOT NULL,
  completed_at TEXT,
  documents_seen INTEGER NOT NULL DEFAULT 0 CHECK (documents_seen >= 0),
  documents_written INTEGER NOT NULL DEFAULT 0 CHECK (documents_written >= 0),
  documents_tombstoned INTEGER NOT NULL DEFAULT 0 CHECK (documents_tombstoned >= 0),
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_shadow_runs_collection_started
  ON firestore_shadow_replication_runs (source_collection, started_at);

-- Tombstones are kept separately so the existing document table remains
-- backward-compatible with the already-created Cloudflare D1 database.
CREATE TABLE IF NOT EXISTS firestore_shadow_tombstones (
  source_collection TEXT NOT NULL,
  source_document_id TEXT NOT NULL,
  deleted_generation INTEGER NOT NULL CHECK (deleted_generation > 0),
  detected_at TEXT NOT NULL,
  PRIMARY KEY (source_collection, source_document_id)
);

CREATE INDEX IF NOT EXISTS idx_shadow_tombstones_detected
  ON firestore_shadow_tombstones (detected_at);
