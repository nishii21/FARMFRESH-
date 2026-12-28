// Test-only bounded Firestore -> D1 copier. Never deletes rows or enables fallback.
const DEFAULT_LEASE_MS = 5 * 60 * 1000;

// Replication is fail-closed until a reviewed field-level projection and
// redaction tests exist. The previous raw products-document copy was too broad:
// product documents may contain farmer contact or other personal fields.
const APPROVED_SHADOW_COLLECTIONS = new Set();

// Products-only projection for future review. Contact details, farmer identity,
// shop address/location, images, and unknown fields are intentionally excluded.
const PRODUCT_SHADOW_STRING_FIELDS = [
  "name", "qty", "stockUnit", "village", "category",
  "status", "createdAt", "updatedAt"
];
const PRODUCT_SHADOW_NUMBER_FIELDS = ["price", "stockQuantity", "availableStock"];

export function projectShadowDocument(collection, data) {
  if (collection !== "products") {
    throw new Error("No reviewed shadow projection exists for this collection.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Product shadow document must be an object.");
  }
  if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 120) {
    throw new Error("Product shadow document has an invalid name.");
  }
  if (typeof data.price !== "number" || !Number.isFinite(data.price) || data.price < 0) {
    throw new Error("Product shadow document has an invalid price.");
  }
  const projected = { name: data.name.trim(), price: data.price };
  for (const key of PRODUCT_SHADOW_STRING_FIELDS) {
    if (key === "name" || data[key] === undefined || data[key] === null) continue;
    if (typeof data[key] !== "string" || data[key].length > 600) {
      throw new Error("Product shadow document has an invalid " + key + " field.");
    }
    projected[key] = data[key];
  }
  for (const key of PRODUCT_SHADOW_NUMBER_FIELDS) {
    if (data[key] === undefined || data[key] === null) continue;
    if (typeof data[key] !== "number" || !Number.isFinite(data[key]) || data[key] < 0) {
      throw new Error("Product shadow document has an invalid " + key + " field.");
    }
    projected[key] = data[key];
  }
  return projected;
}

export function isShadowCollectionApproved(collection) {
  return typeof collection === "string" && APPROVED_SHADOW_COLLECTIONS.has(collection);
}

function isoAt(clock) {
  const value = clock();
  if (!Number.isFinite(value)) throw new Error("Replication lease clock is invalid.");
  return new Date(value).toISOString();
}

async function acquireLease(db, collection, owner, clock, leaseMs) {
  const nowMs = clock();
  if (!Number.isFinite(nowMs)) throw new Error("Replication lease clock is invalid.");
  const now = new Date(nowMs).toISOString();
  const expires = new Date(nowMs + leaseMs).toISOString();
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
  if (!isShadowCollectionApproved(collection)) {
    throw new Error("Shadow replication is disabled until a reviewed field-level projection and redaction tests are approved.");
  }
  if (typeof listPage !== "function" || typeof decodeDocument !== "function") throw new Error("Replication adapters are unavailable.");
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 15 * 60 * 1000) throw new Error("Lease duration must be between 1000 and 900000 ms.");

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
        db.prepare("INSERT INTO firestore_shadow_replication_runs (run_id, source_collection, generation, status, started_at) SELECT ?, ?, ?, 'scanning', ? WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))").bind(runId, collection, generation, startedAt, collection, owner, fencingToken),
        db.prepare("INSERT INTO firestore_shadow_collection_state (source_collection, active_generation, scan_status, scan_started_at, scan_completed_at, next_page_token, last_error, updated_at) SELECT ?, ?, 'scanning', ?, NULL, NULL, NULL, ? WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(source_collection) DO UPDATE SET active_generation=excluded.active_generation, scan_status='scanning', scan_started_at=excluded.scan_started_at, scan_completed_at=NULL, next_page_token=NULL, last_error=NULL, updated_at=excluded.updated_at WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))").bind(collection, generation, startedAt, startedAt, collection, owner, fencingToken, collection, owner, fencingToken)
      ]);
      if (!Array.isArray(init) || init.length !== 2 || init.some(result => !result?.meta || Number(result.meta.changes) !== 1)) throw new Error("Could not initialize the leased replication run under the current fencing token.");
    } else {
      const run = await db.prepare("SELECT run_id FROM firestore_shadow_replication_runs WHERE source_collection=? AND generation=? AND status='scanning' ORDER BY started_at DESC LIMIT 1").bind(collection, generation).first();
      runId = run?.run_id || "";
    }
    if (!runId) throw new Error("Active shadow replication run is missing.");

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
          WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(source_collection, source_document_id) DO UPDATE SET
          source_update_time=excluded.source_update_time,
          payload_json=excluded.payload_json,
          replicated_at=excluded.replicated_at,
          schema_version=1,
          last_seen_generation=excluded.last_seen_generation
        WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases
          WHERE source_collection=? AND lease_owner=? AND fencing_token=?
            AND lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      `).bind(collection, item.id, item.updateTime || null, JSON.stringify(projectShadowDocument(collection, item.data)), statementTime, generation, collection, owner, fencingToken, collection, owner, fencingToken));
    }
    const checkpointTime = isoAt(clock);
    writes.push(db.prepare(`
      UPDATE firestore_shadow_collection_state
      SET next_page_token=?, scan_status=?, scan_completed_at=?, last_error=?, updated_at=?
      WHERE source_collection=? AND active_generation=? AND EXISTS (
        SELECT 1 FROM firestore_shadow_replication_leases
        WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      )
    `).bind(nextToken || null, nextToken ? "scanning" : "error", nextToken ? null : checkpointTime,
      nextToken ? null : "Scan copied; deletion reconciliation and consistency verification are not implemented. Fallback remains disabled.",
      checkpointTime, collection, generation, collection, owner, fencingToken));
    writes.push(db.prepare(`
      UPDATE firestore_shadow_replication_runs
      SET documents_seen=documents_seen+?, documents_written=documents_written+?, status=?, completed_at=?, error_message=?
      WHERE run_id=? AND status='scanning' AND EXISTS (
        SELECT 1 FROM firestore_shadow_replication_leases
        WHERE source_collection=? AND lease_owner=? AND fencing_token=? AND lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      )
    `).bind(documents.length, documents.length, nextToken ? "scanning" : "failed", nextToken ? null : checkpointTime,
      nextToken ? null : "Paged copy completed but snapshot consistency and deletion reconciliation are not verified; fallback disabled.",
      runId, collection, owner, fencingToken));

    const results = await db.batch(writes);
    if (!Array.isArray(results) || results.length !== writes.length || results.slice(0, documents.length).some(result => !result?.meta || Number(result.meta.changes) !== 1)) {
      throw new Error("One or more document writes were rejected by the current replication lease.");
    }
    const checkpointResult = results[documents.length];
    const runResult = results[documents.length + 1];
    if (!checkpointResult?.meta || Number(checkpointResult.meta.changes) !== 1 || !runResult?.meta || Number(runResult.meta.changes) !== 1) {
      throw new Error("Replication lease was lost before checkpoint or run accounting; page was not committed.");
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
    await releaseLease(db, collection, owner, fencingToken, clock).catch(() => {});
  }
}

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
