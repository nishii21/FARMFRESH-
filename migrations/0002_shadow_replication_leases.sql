-- Test-only per-collection replication lease.
-- Apply only to the isolated farmfresh_shadow D1 database after review.
-- A monotonically increasing fencing_token distinguishes lease owners.
CREATE TABLE IF NOT EXISTS firestore_shadow_replication_leases (
  source_collection TEXT PRIMARY KEY,
  lease_owner TEXT NOT NULL,
  fencing_token INTEGER NOT NULL,
  lease_expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shadow_replication_lease_expiry
  ON firestore_shadow_replication_leases (lease_expires_at);
