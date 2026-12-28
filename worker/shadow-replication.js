// Test-only bounded Firestore -> D1 copier. Never deletes rows or enables fallback.
const DEFAULT_LEASE_MS = 5 * 60 * 1000;

// Explicit opt-in: only catalog products are approved until a reviewed, tested
// field-level projection exists for each additional collection.
const APPROVED_SHADOW_COLLECTIONS = new Set(["products"]);
export function isShadowCollectionApproved(collection) {
  return typeof collection === "string" && APPROVED_SHADOW_COLLECTIONS.has(collection);
}

function isoAt(clock) { return new Date(clock()).toISOString(); }

async function acquireLease(db, collection, owner, clock, leaseMs) {
  const now = isoAt(clock);
  const expires = new Date(clock() + leaseMs).toISOString();
  // Atomic compare-and-swap: a live lease owned by another invocation cannot be stolen.
  return db.prepare(`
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
}

async function releaseLease(db, collection, owner, token, clock) {
  // Retain the row so fencing_token remains monotonic across normal releases.
  const releasedAt = isoAt(clock);
  await db.prepare(`
    UPDATE firestore_shadow_replication_leases
    SET lease_expires_at='1970-01-01T00:00:00.000Z', updated_at=?
    WHERE source_collection=? AND lease_owner=? AND fencing_token=?
  `).bind(releasedAt, collection, owner, token).run();
}

export async function replicateShadowPage({
  db, collection, listPage, decodeDocument, now = new Date().toISOString(),
  clock = () => Date.now(), leaseMs = DEFAULT_LEASE_MS,
  createOwner = () => crypto.randomUUID()
}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("D1 shadow binding is unavailable.");
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(collection)) throw new Error("Invalid collection.");
  // Customer, farmer, driver, verification, order, and financial collections remain blocked.
  if (!isShadowCollectionApproved(collection)) {
    throw new Error("Shadow replication is disabled for this collection until its field-level allowlist and redaction tests are approved.");
  }
  if (typeof listPage !== "function" || typeof decodeDocument !== "function") throw new Error("Replication adapters are unavailable.");
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000) throw new Error("Lease duration must be at least 1000 ms.");

  const owner = createOwner();
  const lease = await acquireLease(db, collection, owner, clock, leaseMs);
  if (!lease?.fencing_token) throw new Error("Another replication worker holds the live collection lease.");
  const fencingToken = Number(lease.fencing_token);

  try {
    const state = await db.prepare("SELECT active_generation, scan_status, next_page_token FROM firestore_shadow_collection_state WHERE source_collection = ?").bind(collection).first();
    let generation = Number(state?.active_generation || 0);
    let pageToken = state?.next_page_token || "";
    const startNew = !state || state.scan_status !== "scanning";
    let runId = "";
    if (startNew) {
      generation += 1;
      pageToken = "";
      runId = createOwner();
      const startedAt = isoAt(clock);
      const init = await db.batch([
        db.prepare("INSERT INTO firestore_shadow_replication_runs (run_id, source_collection, generation, status, started_at) SELECT ?, ?, ?, 'scanning', ? WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>?)").bind(runId, collection, generation, startedAt, collection, owner, fencingToken, startedAt),
        db.prepare("INSERT INTO firestore_shadow_collection_state (source_collection, active_generation, scan_status, scan_started_at, scan_completed_at, next_page_token, last_error, updated_at) SELECT ?, ?, 'scanning', ?, NULL, NULL, NULL, ? WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>?) ON CONFLICT(source_collection) DO UPDATE SET active_generation=excluded.active_generation, scan_status='scanning', scan_started_at=excluded.scan_started_at, scan_completed_at=NULL, next_page_token=NULL, last_error=NULL, updated_at=excluded.updated_at").bind(collection, generation, startedAt, startedAt, collection, owner, fencingToken, startedAt)
      ]);
      if (init?.some(result => result?.success === false)) throw new Error("Could not initialize the leased replication run.");
    } else {
      const run = await db.prepare("SELECT run_id FROM firestore_shadow_replication_runs WHERE source_collection=? AND generation=? AND status='scanning' ORDER BY started_at DESC LIMIT 1").bind(collection, generation).first();
      runId = run?.run_id || "";
    }
    if (!runId) throw new Error("Active shadow replication run is missing.");

    // Firestore pagination is not a repeatable collection snapshot. Even a complete
    // scan cannot prove deletion reconciliation or enable fallback.
    const page = await listPage(pageToken, 100);
    const documents = Array.isArray(page?.documents) ? page.documents : [];
    if (documents.length > 100) throw new Error("Firestore page exceeded the 100-document safety limit.");
    const nextToken = String(page?.nextPageToken || "");
    const writes = [];
    for (const doc of documents) {
      const item = decodeDocument(doc);
      if (!item?.id) throw new Error("Firestore document ID is missing.");
      const statementTime = isoAt(clock);
      writes.push(db.prepare(`
        INSERT INTO firestore_shadow_documents
          (source_collection, source_document_id, source_update_time, payload_json, replicated_at, schema_version, last_seen_generation)
        SELECT ?, ?, ?, ?, ?, 1, ?
        WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases
          WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>?)
        ON CONFLICT(source_collection, source_document_id) DO UPDATE SET
          source_update_time=excluded.source_update_time,
          payload_json=excluded.payload_json,
          replicated_at=excluded.replicated_at,
          schema_version=1,
          last_seen_generation=excluded.last_seen_generation
      `).bind(collection, item.id, item.updateTime || null, JSON.stringify(item.data), statementTime, generation, collection, owner, fencingToken, statementTime));
    }
    const checkpointTime = isoAt(clock);
    writes.push(db.prepare(`
      UPDATE firestore_shadow_collection_state
      SET next_page_token=?, scan_status=?, scan_completed_at=?, last_error=?, updated_at=?
      WHERE source_collection=? AND active_generation=? AND EXISTS (
        SELECT 1 FROM firestore_shadow_replication_leases
        WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>?
      )
    `).bind(nextToken || null, nextToken ? "scanning" : "error", nextToken ? null : checkpointTime,
      nextToken ? null : "Scan copied; deletion reconciliation and consistency verification are not implemented. Fallback remains disabled.",
      checkpointTime, collection, generation, collection, owner, fencingToken, checkpointTime));
    writes.push(db.prepare(`
      UPDATE firestore_shadow_replication_runs
      SET documents_seen=documents_seen+?, documents_written=documents_written+?, status=?, completed_at=?, error_message=?
      WHERE run_id=? AND status='scanning' AND EXISTS (
        SELECT 1 FROM firestore_shadow_replication_leases
        WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>?
      )
    `).bind(documents.length, documents.length, nextToken ? "scanning" : "failed", nextToken ? null : checkpointTime,
      nextToken ? null : "Paged copy completed but snapshot consistency and deletion reconciliation are not verified; fallback disabled.",
      runId, collection, owner, fencingToken, checkpointTime));

    const results = await db.batch(writes);
    // D1 batch is atomic. A zero-change checkpoint means the lease was lost or expired;
    // never report success in that case. The SQL guards also prevent stale page upserts.
    const checkpointResult = results?.[documents.length];
    if (checkpointResult?.meta && Number(checkpointResult.meta.changes) !== 1) {
      throw new Error("Replication lease was lost before checkpoint; page was not committed.");
    }
    return {
      success: true, collection, generation, fencingToken,
      documentsCopiedThisPage: documents.length, hasMore: Boolean(nextToken),
      scanComplete: !nextToken, status: nextToken ? "scanning" : "copied_unverified",
      message: nextToken ? "Page copied under a fenced lease; fallback is disabled." :
        "Pages copied, but snapshot consistency and deletion reconciliation are not verified. Fallback is disabled.",
      fallbackEligible: false
    };
  } finally {
    // Owner + fencing token ensure an old invocation cannot release a successor's lease.
    await releaseLease(db, collection, owner, fencingToken, clock).catch(() => {});
  }
}

// Bounded, read-only sample comparison. It never changes shadow data or enables fallback.
function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
  return JSON.stringify(value);
}

export async function compareShadowDocuments({ db, collection, documentIds, readPrimaryDocument }) {
  if (!db || typeof db.prepare !== 'function') throw new Error('D1 shadow binding is unavailable.');
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(collection)) throw new Error('Invalid collection.');
  if (!Array.isArray(documentIds) || documentIds.length < 1 || documentIds.length > 25) throw new Error('Provide between 1 and 25 document IDs.');
  if (new Set(documentIds).size !== documentIds.length || documentIds.some(id => typeof id !== 'string' || !id || id.length > 1500)) throw new Error('Document IDs must be unique, non-empty strings.');
  if (typeof readPrimaryDocument !== 'function') throw new Error('Primary document reader is unavailable.');
  const mismatches = []; let matched = 0; let missingInShadow = 0; let missingInPrimary = 0;
  for (const id of documentIds) {
    const primary = await readPrimaryDocument(id);
    const shadow = await db.prepare('SELECT source_update_time, payload_json FROM firestore_shadow_documents WHERE source_collection=? AND source_document_id=?').bind(collection, id).first();
    if (!primary) { missingInPrimary++; mismatches.push({id, reason:'missing_in_primary'}); continue; }
    if (!shadow) { missingInShadow++; mismatches.push({id, reason:'missing_in_shadow'}); continue; }
    let shadowPayload; try { shadowPayload = stableJson(JSON.parse(shadow.payload_json)); } catch { mismatches.push({id, reason:'invalid_shadow_payload'}); continue; }
    if ((primary.updateTime || null) !== (shadow.source_update_time || null) || stableJson(primary.data) !== shadowPayload) mismatches.push({id, reason:'content_or_version_mismatch'});
    else matched++;
  }
  return {success:true, collection, checked:documentIds.length, matched, missingInShadow, missingInPrimary, mismatchCount:mismatches.length, mismatches, readOnly:true, fallbackEligible:false};
}