-- FarmFresh D1 shadow-store foundation only.
-- This migration is intentionally not bound or deployed. Firestore remains the
-- sole source of truth until replication, reconciliation, and cutover are tested.
CREATE TABLE IF NOT EXISTS firestore_shadow_documents (
  source_collection TEXT NOT NULL,
  source_document_id TEXT NOT NULL,
  source_update_time TEXT,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  replicated_at TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (source_collection, source_document_id)
);

CREATE INDEX IF NOT EXISTS idx_shadow_collection_update
  ON firestore_shadow_documents (source_collection, source_update_time);

CREATE INDEX IF NOT EXISTS idx_shadow_replicated_at
  ON firestore_shadow_documents (replicated_at);
