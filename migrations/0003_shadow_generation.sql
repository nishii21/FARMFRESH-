-- Add a generation marker for idempotent resumable shadow page accounting.
-- This does not authorize deletion reconciliation or D1 fallback.
ALTER TABLE firestore_shadow_documents ADD COLUMN last_seen_generation INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_shadow_collection_generation ON firestore_shadow_documents (source_collection, last_seen_generation);
