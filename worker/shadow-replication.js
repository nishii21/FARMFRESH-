// Test-only bounded Firestore -> D1 copier. Never deletes rows or enables fallback.
export async function replicateShadowPage({ db, collection, listPage, decodeDocument, now = new Date().toISOString() }) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("D1 shadow binding is unavailable.");
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(collection)) throw new Error("Invalid collection.");
  const state = await db.prepare("SELECT active_generation, scan_status, next_page_token FROM firestore_shadow_collection_state WHERE source_collection = ?").bind(collection).first();
  let generation = Number(state?.active_generation || 0);
  let pageToken = state?.next_page_token || "";
  const startNew = !state || state.scan_status !== "scanning";
  let runId = "";
  if (startNew) {
    generation += 1;
    pageToken = "";
    runId = crypto.randomUUID();
    await db.batch([
      db.prepare("INSERT INTO firestore_shadow_replication_runs (run_id, source_collection, generation, status, started_at) VALUES (?, ?, ?, 'scanning', ?)").bind(runId, collection, generation, now),
      db.prepare("INSERT INTO firestore_shadow_collection_state (source_collection, active_generation, scan_status, scan_started_at, scan_completed_at, next_page_token, last_error, updated_at) VALUES (?, ?, 'scanning', ?, NULL, NULL, NULL, ?) ON CONFLICT(source_collection) DO UPDATE SET active_generation=excluded.active_generation, scan_status='scanning', scan_started_at=excluded.scan_started_at, scan_completed_at=NULL, next_page_token=NULL, last_error=NULL, updated_at=excluded.updated_at").bind(collection, generation, now, now)
    ]);
  } else {
    const run = await db.prepare("SELECT run_id FROM firestore_shadow_replication_runs WHERE source_collection=? AND generation=? AND status='scanning' ORDER BY started_at DESC LIMIT 1").bind(collection, generation).first();
    runId = run?.run_id || "";
  }
  if (!runId) throw new Error("Active shadow replication run is missing.");

  // A paginated Firestore collection scan is NOT a repeatable snapshot:
  // documents can be added, changed, or deleted between page requests. The D1
  // batch is atomic only for this page's rows and cursor; it does not make the
  // whole collection scan consistent. Replaying a cursor is idempotent for
  // document upserts, but it is not proof that no documents were missed.
  const page = await listPage(pageToken, 100);
  const documents = Array.isArray(page?.documents) ? page.documents : [];
  // Enforce the page bound even if the upstream adapter ignores pageSize.
  // This prevents unexpectedly large D1 batches and keeps each invocation bounded.
  if (documents.length > 100) throw new Error("Firestore page exceeded the 100-document safety limit.");
  const nextToken = String(page?.nextPageToken || "");
  const writes = documents.map(doc => {
    const item = decodeDocument(doc);
    if (!item?.id) throw new Error("Firestore document ID is missing.");
    return db.prepare("INSERT INTO firestore_shadow_documents (source_collection, source_document_id, source_update_time, payload_json, replicated_at, schema_version, last_seen_generation) VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT(source_collection, source_document_id) DO UPDATE SET source_update_time=excluded.source_update_time, payload_json=excluded.payload_json, replicated_at=excluded.replicated_at, schema_version=1, last_seen_generation=excluded.last_seen_generation").bind(collection, item.id, item.updateTime || null, JSON.stringify(item.data), now, generation);
  });
  writes.push(db.prepare("UPDATE firestore_shadow_collection_state SET next_page_token=?, scan_status=?, scan_completed_at=?, last_error=?, updated_at=? WHERE source_collection=? AND active_generation=?").bind(nextToken || null, nextToken ? "scanning" : "error", nextToken ? null : now, nextToken ? null : "Scan copied; deletion reconciliation and consistency verification are not implemented. Fallback remains disabled.", now, collection, generation));
  // A fully paged scan is NOT a verified snapshot: documents may change or be deleted
  // while pagination is in progress. Keep the collection in error and the run failed
  // until a separate consistency/deletion-reconciliation phase is implemented.
  writes.push(db.prepare("UPDATE firestore_shadow_replication_runs SET documents_seen=documents_seen+?, documents_written=documents_written+?, status=?, completed_at=?, error_message=? WHERE run_id=? AND status='scanning'").bind(documents.length, documents.length, nextToken ? "scanning" : "failed", nextToken ? null : now, nextToken ? null : "Paged copy completed but snapshot consistency and deletion reconciliation are not verified; fallback disabled.", runId));
  await db.batch(writes);
  return { success: true, collection, generation, documentsCopiedThisPage: documents.length, hasMore: Boolean(nextToken), scanComplete: !nextToken, status: nextToken ? "scanning" : "copied_unverified", message: nextToken ? "Page copied; continue the bounded scan. Fallback is disabled." : "Pages copied, but snapshot consistency and deletion reconciliation are not verified. Fallback is disabled.", fallbackEligible: false };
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