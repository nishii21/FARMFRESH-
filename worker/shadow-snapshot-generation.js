// Test-only point-in-time snapshot staging and reconciliation primitives.
// This module is intentionally not wired to production reads or fallback.
import { validateSnapshotReadTime } from "./firestore-snapshot.js";
import { assertSnapshotLease } from "./shadow-snapshot-lease.js";
import { projectFirestoreSnapshotDocuments } from "./shadow-snapshot-projection.js";

const COLLECTION_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const BLOCKED = new Set(["deliveryWalletTransactions", "deliveryWithdrawals", "codCollections"]);
// A product projection and fixed-readTime parser exist, but no complete snapshot has
// passed isolated D1 integration, adversarial completeness, and privacy review yet.
// Keep all snapshot persistence disabled until those gates are completed and approved.

export function verifySnapshotPageBatchResults(results, documentWriteCount) {
  if (!Number.isSafeInteger(documentWriteCount) || documentWriteCount < 0) {
    throw new Error("Snapshot document write count is invalid.");
  }
  if (!Array.isArray(results) || results.length !== documentWriteCount + 1) {
    throw new Error("Snapshot page batch returned an incomplete result set; candidate remains unpromoted.");
  }
  if (results.slice(0, documentWriteCount).some(result =>
    !result?.meta || Number(result.meta.changes) !== 1
  )) {
    throw new Error("One or more snapshot document writes were rejected; candidate remains unpromoted.");
  }
  const checkpoint = results[documentWriteCount];
  if (!checkpoint?.meta || Number(checkpoint.meta.changes) !== 1) {
    throw new Error("Snapshot checkpoint was not committed; candidate remains unpromoted.");
  }
  return true;
}

export function verifySnapshotFinalizationBatchResults(results) {
  if (!Array.isArray(results) || results.length !== 2 ||
      !results[0]?.meta || !Number.isFinite(Number(results[0].meta.changes)) ||
      Number(results[0].meta.changes) < 0) {
    throw new Error("Snapshot reconciliation result could not be verified; active generation was not advanced.");
  }
  if (!results[1]?.meta || Number(results[1].meta.changes) !== 1) {
    throw new Error("Snapshot promotion checkpoint failed; active generation was not advanced.");
  }
  return true;
}

export function nextSnapshotGeneration(activeGeneration = 0, candidateGeneration = null) {
  const active = Number(activeGeneration || 0);
  const candidate = Number(candidateGeneration || 0);
  if (!Number.isSafeInteger(active) || active < 0 || !Number.isSafeInteger(candidate) || candidate < 0) {
    throw new Error("Snapshot generation counters must be non-negative safe integers.");
  }
  const next = Math.max(active, candidate) + 1;
  if (!Number.isSafeInteger(next)) throw new Error("Snapshot generation counter overflow.");
  return next;
}

export function planSnapshotReconciliation(previousIds, candidateIds) {
  if (!Array.isArray(previousIds) || !Array.isArray(candidateIds)) throw new Error("Snapshot ID sets must be arrays.");
  const candidate = new Set(candidateIds);
  return [...new Set(previousIds)].filter(id => !candidate.has(id)).sort();
}

function validateCollection(collection) {
  if (typeof collection !== "string" || !COLLECTION_RE.test(collection)) throw new Error("Invalid snapshot collection.");
  if (BLOCKED.has(collection)) throw new Error("Financial collection snapshot staging is disabled pending schema review.");
  throw new Error("Snapshot staging is fail-closed: no collection is approved until full-scan integrity, isolated D1 integration, and privacy review gates are completed.");
}

async function requireCurrentLease({ db, collection, lease, now = new Date().toISOString() }) {
  if (!lease || lease.collection !== collection ||
      typeof lease.owner !== "string" ||
      !Number.isSafeInteger(lease.fencingToken) || lease.fencingToken < 1 ||
      typeof lease.expiresAt !== "string" || !Number.isFinite(Date.parse(lease.expiresAt))) {
    throw new Error("A valid collection-scoped snapshot lease is required.");
  }
  await assertSnapshotLease({
    db, collection, owner: lease.owner, fencingToken: lease.fencingToken,
    clock: () => Date.parse(now)
  });
  if (Date.parse(lease.expiresAt) <= Date.parse(now)) {
    throw new Error("Snapshot lease is expired before the D1 operation.");
  }
}

function validateDocuments(collection, documents) {
  // Only the strict products projection is currently implemented. Snapshot staging
  // remains globally fail-closed until full-scan and privacy review gates are approved.
  return projectFirestoreSnapshotDocuments(collection, documents);
}

export async function beginSnapshotGeneration({ db, collection, readTime, lease, now = new Date().toISOString() }) {
  validateCollection(collection);
  await requireCurrentLease({ db, collection, lease, now });
  if (!db?.prepare || !db?.batch) throw new Error("D1 snapshot binding is unavailable.");
  validateSnapshotReadTime(readTime, Date.parse(now));
  const state = await db.prepare("SELECT active_generation, candidate_generation, snapshot_read_time, status FROM firestore_shadow_snapshot_state WHERE source_collection=?").bind(collection).first();
  if (state?.status === "scanning" || state?.status === "ready_to_reconcile") throw new Error("A snapshot generation is already in progress.");
  const generation = nextSnapshotGeneration(state?.active_generation, state?.candidate_generation);
  const result = await db.prepare(`
    INSERT INTO firestore_shadow_snapshot_state
      (source_collection, active_generation, candidate_generation, snapshot_read_time, snapshot_cursor, status, updated_at)
    SELECT ?, ?, ?, ?, NULL, 'scanning', ?
    WHERE EXISTS (
      SELECT 1 FROM firestore_shadow_replication_leases lease
      WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
        AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    )
    ON CONFLICT(source_collection) DO UPDATE SET
      candidate_generation=excluded.candidate_generation,
      snapshot_read_time=excluded.snapshot_read_time,
      snapshot_cursor=NULL, status='scanning', updated_at=excluded.updated_at
    WHERE firestore_shadow_snapshot_state.status NOT IN ('scanning', 'ready_to_reconcile')
      AND EXISTS (
        SELECT 1 FROM firestore_shadow_replication_leases lease
        WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
          AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      )
  `).bind(collection, Number(state?.active_generation || 0), generation, readTime, now,
    collection, lease.owner, lease.fencingToken, lease.expiresAt,
    collection, lease.owner, lease.fencingToken, lease.expiresAt).run();
  if (!result?.meta || Number(result.meta.changes) !== 1) {
    throw new Error("Another snapshot generation started concurrently; this candidate was not created.");
  }
  return { collection, generation, readTime, status: "scanning", fallbackEligible: false };
}

export async function stageSnapshotPage({ db, collection, generation, readTime, page, lease, expectedCursor = "", now = new Date().toISOString() }) {
  validateCollection(collection);
  await requireCurrentLease({ db, collection, lease, now });
  if (!db?.prepare || !db?.batch) throw new Error("D1 snapshot binding is unavailable.");
  if (!page || !Array.isArray(page.documents) || page.documents.length > 100 || typeof page.scanComplete !== "boolean" || page.readTime !== readTime) throw new Error("A validated Firestore snapshot page with the exact fixed readTime and at most 100 documents is required.");
  if (typeof expectedCursor !== "string" || typeof (page.nextCursor || "") !== "string") throw new Error("Snapshot cursors must be strings.");
  if (page.scanComplete && page.nextCursor) throw new Error("A completed snapshot page cannot retain a next cursor.");
  if (!page.scanComplete && (!page.nextCursor || page.nextCursor !== page.documents.at(-1)?.name)) throw new Error("An incomplete snapshot page must advance to its final document name.");
  if (page.nextCursor && page.nextCursor <= expectedCursor) throw new Error("Snapshot cursor must advance monotonically.");
  const rows = validateDocuments(collection, page.documents);
  const state = await db.prepare("SELECT candidate_generation, snapshot_read_time, snapshot_cursor, status FROM firestore_shadow_snapshot_state WHERE source_collection=?").bind(collection).first();
  if (!state || Number(state.candidate_generation) !== Number(generation) || state.snapshot_read_time !== readTime || (state.snapshot_cursor || "") !== expectedCursor || state.status !== "scanning") throw new Error("Snapshot generation or fixed readTime does not match the active candidate.");
  const statements = rows.map(row => db.prepare(`
    INSERT INTO firestore_shadow_snapshot_documents
      (source_collection, generation, source_document_id, source_update_time, payload_json, is_deleted)
    SELECT ?, ?, ?, ?, ?, 0
    WHERE EXISTS (
      SELECT 1 FROM firestore_shadow_replication_leases lease
      WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
        AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    )
      AND EXISTS (SELECT 1 FROM firestore_shadow_snapshot_state state WHERE state.source_collection=? AND state.candidate_generation=? AND state.snapshot_read_time=? AND state.status='scanning')
    ON CONFLICT(source_collection, generation, source_document_id) DO UPDATE SET
      source_update_time=excluded.source_update_time, payload_json=excluded.payload_json, is_deleted=0
      WHERE EXISTS (
        SELECT 1 FROM firestore_shadow_replication_leases lease
        WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
          AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      )
      AND EXISTS (SELECT 1 FROM firestore_shadow_snapshot_state state WHERE state.source_collection=? AND state.candidate_generation=? AND state.snapshot_read_time=? AND state.status='scanning')
  `).bind(collection, generation, row.id, row.updateTime, row.payload,
    collection, lease.owner, lease.fencingToken, lease.expiresAt,
    collection, generation, readTime,
    collection, lease.owner, lease.fencingToken, lease.expiresAt,
    collection, generation, readTime));
  statements.push(db.prepare(`
    UPDATE firestore_shadow_snapshot_state SET snapshot_cursor=?, status=?, updated_at=?
    WHERE source_collection=? AND candidate_generation=? AND snapshot_read_time=? AND snapshot_cursor IS ? AND status='scanning'
      AND EXISTS (
        SELECT 1 FROM firestore_shadow_replication_leases lease
        WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
          AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      )
  `).bind(page.nextCursor || null, page.scanComplete ? "ready_to_reconcile" : "scanning", now,
    collection, generation, readTime, expectedCursor || null,
    collection, lease.owner, lease.fencingToken, lease.expiresAt));
  const results = await db.batch(statements);
  verifySnapshotPageBatchResults(results, rows.length);
  return { success: true, documentsStaged: rows.length, scanComplete: page.scanComplete, status: page.scanComplete ? "ready_to_reconcile" : "scanning", fallbackEligible: false };
}

export async function finalizeSnapshotGeneration({ db, collection, generation, lease, now = new Date().toISOString() }) {
  validateCollection(collection);
  await requireCurrentLease({ db, collection, lease, now });
  if (!db?.prepare || !db?.batch) throw new Error("D1 snapshot binding is unavailable.");
  const state = await db.prepare("SELECT active_generation, candidate_generation, snapshot_read_time, status FROM firestore_shadow_snapshot_state WHERE source_collection=?").bind(collection).first();
  if (!state || Number(state.candidate_generation) !== Number(generation) || state.status !== "ready_to_reconcile" || !state.snapshot_read_time) throw new Error("Only a fully scanned candidate can be reconciled.");
  validateSnapshotReadTime(state.snapshot_read_time, Date.parse(now));
  const previous = Number(state.active_generation || 0);
  const reconcile = db.prepare(`
    INSERT INTO firestore_shadow_snapshot_documents
      (source_collection, generation, source_document_id, source_update_time, payload_json, is_deleted)
    SELECT old.source_collection, ?, old.source_document_id, old.source_update_time, NULL, 1
    FROM firestore_shadow_snapshot_documents old
    WHERE old.source_collection=? AND old.generation=? AND old.is_deleted=0
      AND NOT EXISTS (
        SELECT 1 FROM firestore_shadow_snapshot_documents fresh
        WHERE fresh.source_collection=old.source_collection AND fresh.generation=?
          AND fresh.source_document_id=old.source_document_id AND fresh.is_deleted=0
      )
      AND EXISTS (
        SELECT 1 FROM firestore_shadow_snapshot_state state
        WHERE state.source_collection=? AND state.candidate_generation=? AND state.snapshot_read_time=? AND state.status='ready_to_reconcile'
      )
      AND EXISTS (
        SELECT 1 FROM firestore_shadow_replication_leases lease
        WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
          AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      )
    ON CONFLICT(source_collection, generation, source_document_id) DO UPDATE SET
      payload_json=NULL, is_deleted=1
    WHERE EXISTS (SELECT 1 FROM firestore_shadow_snapshot_state state WHERE state.source_collection=? AND state.candidate_generation=? AND state.snapshot_read_time=? AND state.status='ready_to_reconcile')
      AND EXISTS (SELECT 1 FROM firestore_shadow_replication_leases lease WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=? AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  `).bind(generation, collection, previous, generation, collection, generation, state.snapshot_read_time,
    collection, lease.owner, lease.fencingToken, lease.expiresAt,
    collection, generation, state.snapshot_read_time,
    collection, lease.owner, lease.fencingToken, lease.expiresAt);
  const promote = db.prepare(`
    UPDATE firestore_shadow_snapshot_state
    SET active_generation=candidate_generation, candidate_generation=NULL,
        snapshot_cursor=NULL, status='complete', updated_at=?
    WHERE source_collection=? AND candidate_generation=? AND snapshot_read_time=? AND status='ready_to_reconcile'
      AND EXISTS (
        SELECT 1 FROM firestore_shadow_replication_leases lease
        WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
          AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      )
  `).bind(now, collection, generation, state.snapshot_read_time,
    collection, lease.owner, lease.fencingToken, lease.expiresAt);
  const results = await db.batch([reconcile, promote]);
  verifySnapshotFinalizationBatchResults(results);
  return { success: true, generation, previousGeneration: previous, status: "complete", fallbackEligible: false,
    message: "Snapshot generation staged and reconciled for testing only; production fallback remains disabled." };
}
