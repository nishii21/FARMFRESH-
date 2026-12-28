// Test-only snapshot lease helpers. These helpers are not wired to snapshot staging
// or any production read/fallback path. They reuse the isolated D1 lease table.
const DEFAULT_LEASE_MS = 5 * 60 * 1000;

function validCollection(collection) {
  if (typeof collection !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(collection)) {
    throw new Error("Invalid snapshot collection.");
  }
}

function validDb(db) {
  if (!db || typeof db.prepare !== "function") throw new Error("D1 snapshot binding is unavailable.");
}

function validOwner(owner) {
  if (typeof owner !== "string" || !owner.trim() || owner.length > 200) {
    throw new Error("Snapshot lease owner is invalid.");
  }
}

function validLeaseMs(leaseMs) {
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 15 * 60 * 1000) {
    throw new Error("Snapshot lease duration must be between 1000 and 900000 ms.");
  }
}

function isoAt(clock) {
  const value = clock();
  if (!Number.isFinite(value)) throw new Error("Snapshot lease clock is invalid.");
  return new Date(value).toISOString();
}

export async function acquireSnapshotLease({
  db, collection, owner, clock = () => Date.now(), leaseMs = DEFAULT_LEASE_MS
}) {
  validDb(db);
  validCollection(collection);
  validOwner(owner);
  validLeaseMs(leaseMs);
  const nowMs = clock();
  if (!Number.isFinite(nowMs)) throw new Error("Snapshot lease clock is invalid.");
  const now = new Date(nowMs).toISOString();
  const expires = new Date(nowMs + leaseMs).toISOString();
  const lease = await db.prepare(`
    INSERT INTO firestore_shadow_replication_leases
      (source_collection, lease_owner, fencing_token, lease_expires_at, updated_at)
    VALUES (?, ?, 1, ?, ?)
    ON CONFLICT(source_collection) DO UPDATE SET
      lease_owner=excluded.lease_owner,
      fencing_token=firestore_shadow_replication_leases.fencing_token + 1,
      lease_expires_at=excluded.lease_expires_at,
      updated_at=excluded.updated_at
    WHERE firestore_shadow_replication_leases.lease_expires_at <= ?
    RETURNING fencing_token
  `).bind(collection, owner, expires, now, now).first();
  if (!lease?.fencing_token) return null;
  return { collection, owner, fencingToken: Number(lease.fencing_token), expiresAt: expires };
}

export async function assertSnapshotLease({ db, collection, owner, fencingToken, clock = () => Date.now() }) {
  validDb(db);
  validCollection(collection);
  validOwner(owner);
  if (!Number.isSafeInteger(fencingToken) || fencingToken < 1) throw new Error("Snapshot fencing token is invalid.");
  const now = isoAt(clock);
  const lease = await db.prepare(`
    SELECT fencing_token FROM firestore_shadow_replication_leases
    WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>?
  `).bind(collection, owner, fencingToken, now).first();
  if (!lease || Number(lease.fencing_token) !== fencingToken) {
    throw new Error("Snapshot lease is expired or fenced by a newer owner.");
  }
  return true;
}

export async function releaseSnapshotLease({ db, collection, owner, fencingToken, clock = () => Date.now() }) {
  validDb(db);
  validCollection(collection);
  validOwner(owner);
  if (!Number.isSafeInteger(fencingToken) || fencingToken < 1) throw new Error("Snapshot fencing token is invalid.");
  const now = isoAt(clock);
  const result = await db.prepare(`
    UPDATE firestore_shadow_replication_leases
    SET lease_expires_at='1970-01-01T00:00:00.000Z', updated_at=?
    WHERE source_collection=? AND lease_owner=? AND fencing_token=?
  `).bind(now, collection, owner, fencingToken).run();
  if (!result?.meta || !Number.isFinite(Number(result.meta.changes))) {
    throw new Error("Snapshot lease release result could not be verified.");
  }
  return Number(result.meta.changes) === 1;
}
