import { randomUUID } from "node:crypto";

const expectedBranch = "farmfresh-quota-failover-test-20261227";
if (process.env.GITHUB_REF !== `refs/heads/${expectedBranch}`) {
  throw new Error("Refusing to run: this smoke test is restricted to the isolated test branch.");
}

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const databaseId = "36ba727c-e08b-4863-b766-86178ebfaa7d";
if (!accountId || !token) throw new Error("Cloudflare credentials are not configured.");

const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}`;
async function api(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const body = await response.json();
  if (!response.ok || body.success !== true) {
    throw new Error(`Cloudflare D1 API failed (${response.status}): ${JSON.stringify(body.errors || body)}`);
  }
  return body.result;
}
async function query(sql, params = []) {
  const result = await api("/query", { method: "POST", body: JSON.stringify({ sql, params }) });
  const first = Array.isArray(result) ? result[0] : result;
  if (!first?.success) throw new Error(`D1 SQL failed: ${JSON.stringify(first)}`);
  return first;
}
function assert(condition, message) { if (!condition) throw new Error(message); }

const metadata = await api("");
assert(metadata?.name === "farmfresh_shadow", "Database ID does not resolve to farmfresh_shadow; refusing to write.");
const suffix = randomUUID().replaceAll("-", "");
const collection = `RuntimeProbe_${suffix}`;
const now = new Date().toISOString();
let inserted = false;

try {
  const tables = await query(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('firestore_shadow_snapshot_state','firestore_shadow_snapshot_documents') ORDER BY name"
  );
  const tableNames = new Set((tables.results || []).map(row => row.name));
  assert(tableNames.has("firestore_shadow_snapshot_state") && tableNames.has("firestore_shadow_snapshot_documents"),
    "Snapshot staging tables are missing. Apply migration 0004 to farmfresh_shadow first.");

  await query(
    "INSERT INTO firestore_shadow_snapshot_state (source_collection, active_generation, candidate_generation, snapshot_read_time, snapshot_cursor, status, updated_at) VALUES (?, 7, 8, ?, NULL, 'ready_to_reconcile', ?)",
    [collection, "2026-12-28T03:00:00.123456Z", now]
  );
  inserted = true;

  for (const [generation, id, payload] of [
    ["7", "keep", '{"v":"old"}'], ["7", "gone", '{"v":"old"}'],
    ["8", "keep", '{"v":"new"}'], ["8", "new", '{"v":"new"}']
  ]) {
    await query(
      "INSERT INTO firestore_shadow_snapshot_documents (source_collection, generation, source_document_id, source_update_time, payload_json, is_deleted) VALUES (?, ?, ?, ?, ?, 0)",
      [collection, generation, id, now, payload]
    );
  }

  await query(`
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
    ON CONFLICT(source_collection, generation, source_document_id) DO UPDATE SET
      payload_json=NULL, is_deleted=1
  `, ["8", collection, "7", "8"]);

  const tombstone = await query(
    "SELECT is_deleted, payload_json FROM firestore_shadow_snapshot_documents WHERE source_collection=? AND generation=8 AND source_document_id='gone'",
    [collection]
  );
  assert(tombstone.results?.[0]?.is_deleted === 1 && tombstone.results?.[0]?.payload_json === null,
    "Deletion reconciliation did not create the expected tombstone.");

  const promote = await query(
    "UPDATE firestore_shadow_snapshot_state SET active_generation=candidate_generation, candidate_generation=NULL, snapshot_cursor=NULL, status='complete', updated_at=? WHERE source_collection=? AND candidate_generation=8 AND status='ready_to_reconcile'",
    [new Date().toISOString(), collection]
  );
  assert(Number(promote.meta?.changes) === 1, "Candidate generation promotion did not update exactly one row.");

  const promoted = await query(
    "SELECT active_generation, candidate_generation, status FROM firestore_shadow_snapshot_state WHERE source_collection=?",
    [collection]
  );
  assert(Number(promoted.results?.[0]?.active_generation) === 8 &&
    promoted.results?.[0]?.candidate_generation === null &&
    promoted.results?.[0]?.status === "complete", "Promoted state did not match expected values.");

  const rollback = await query(
    "UPDATE firestore_shadow_snapshot_state SET active_generation=7, status='rollback_verified', updated_at=? WHERE source_collection=? AND active_generation=8 AND status='complete'",
    [new Date().toISOString(), collection]
  );
  assert(Number(rollback.meta?.changes) === 1, "Rollback simulation did not update exactly one row.");

  const restored = await query(
    "SELECT active_generation, status FROM firestore_shadow_snapshot_state WHERE source_collection=?",
    [collection]
  );
  assert(Number(restored.results?.[0]?.active_generation) === 7 &&
    restored.results?.[0]?.status === "rollback_verified", "Previous generation could not be restored.");

  console.log(JSON.stringify({
    success: true,
    database: "farmfresh_shadow",
    checks: ["snapshot tables exist", "candidate rows staged", "missing prior document tombstoned", "candidate generation promoted", "previous generation restored"],
    isolatedProbe: true,
    productionTouched: false
  }));
} finally {
  if (inserted) {
    await query("DELETE FROM firestore_shadow_snapshot_documents WHERE source_collection=?", [collection]);
    await query("DELETE FROM firestore_shadow_snapshot_state WHERE source_collection=?", [collection]);
  }
}
