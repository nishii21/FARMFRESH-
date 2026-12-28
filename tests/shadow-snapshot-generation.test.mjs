import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextSnapshotGeneration, planSnapshotReconciliation, beginSnapshotGeneration, stageSnapshotPage, finalizeSnapshotGeneration, verifySnapshotPageBatchResults, verifySnapshotFinalizationBatchResults } from "../worker/shadow-snapshot-generation.js";

const readTime = "2026-12-28T03:00:00.123456Z";

function untouchedDb() {
  const calls = [];
  return {
    calls,
    prepare() { calls.push("prepare"); throw new Error("DB must not be accessed"); },
    batch() { calls.push("batch"); throw new Error("DB must not be accessed"); }
  };
}

test("create/update/delete reconciliation identifies only documents absent from the new snapshot", () => {
  assert.deepEqual(planSnapshotReconciliation(["a","b","c","c"], ["a","c","d"]), ["b"]);
});

test("reconciliation is deterministic", () => {
  assert.deepEqual(planSnapshotReconciliation(["z","b","a"], ["b","c"]), ["a","z"]);
});

test("rejects malformed ID sets", () => {
  assert.throws(() => planSnapshotReconciliation("a", []), /arrays/);
});

test("snapshot generation start fails closed before touching D1 for ordinary collections", async () => {
  const db = untouchedDb();
  await assert.rejects(beginSnapshotGeneration({db,collection:"customers",readTime,now:"2026-12-28T03:01:00.000Z"}), /fail-closed/);
  assert.deepEqual(db.calls, []);
});

test("snapshot page staging fails closed before touching D1", async () => {
  const db = untouchedDb();
  const page = {documents:[{name:"projects/farmfresh-85d51/databases/(default)/documents/products/p1",fields:{name:{stringValue:"Tomato"}}}],nextCursor:"cursor-a",scanComplete:false};
  await assert.rejects(stageSnapshotPage({db,collection:"products",generation:1,readTime,page}), /fail-closed/);
  assert.deepEqual(db.calls, []);
});

test("snapshot finalization fails closed before touching D1", async () => {
  const db = untouchedDb();
  await assert.rejects(finalizeSnapshotGeneration({db,collection:"orders",generation:1}), /fail-closed/);
  assert.deepEqual(db.calls, []);
});

test("financial collections remain explicitly blocked", async () => {
  const db = untouchedDb();
  await assert.rejects(beginSnapshotGeneration({db,collection:"deliveryWalletTransactions",readTime,now:"2026-12-28T03:01:00.000Z"}), /Financial collection/);
  assert.deepEqual(db.calls, []);
});

test("snapshot module contains no raw Firestore document serialization", () => {
  const source = readFileSync(new URL("../worker/shadow-snapshot-generation.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /JSON\\.stringify\\(doc\\)/);
  assert.match(source, /projectFirestoreSnapshotDocuments/);
  assert.match(source, /function validateDocuments\(collection, documents\)/);
});

test("snapshot generation entry points require the current collection-scoped fencing lease", () => {
  const source = readFileSync(new URL("../worker/shadow-snapshot-generation.js", import.meta.url), "utf8");
  assert.match(source, /import \{ assertSnapshotLease \} from "\.\/shadow-snapshot-lease\.js"/);
  assert.match(source, /function requireCurrentLease/);
  assert.match(source, /beginSnapshotGeneration\(\{[^}]*lease/);
  assert.match(source, /stageSnapshotPage\(\{[^}]*lease/);
  assert.match(source, /finalizeSnapshotGeneration\(\{[^}]*lease/);
  assert.equal((source.match(/await requireCurrentLease\(\{ db, collection, lease, now \}\)/g) || []).length, 3);
});

test("every snapshot D1 write is fenced by the exact live lease in SQL", () => {
  const source = readFileSync(new URL("../worker/shadow-snapshot-generation.js", import.meta.url), "utf8");
  assert.equal((source.match(/lease_expires_at>strftime\('%Y-%m-%dT%H:%M:%fZ','now'\)/g) || []).length, 8);
  assert.equal((source.match(/lease\.lease_owner=\?/g) || []).length, 8);
  assert.equal((source.match(/lease\.fencing_token=\?/g) || []).length, 8);
  assert.match(source, /ON CONFLICT\(source_collection, generation, source_document_id\) DO UPDATE SET[\s\S]*?WHERE EXISTS \([\s\S]*?lease\.fencing_token=\?/);
  assert.match(source, /state\.candidate_generation=\?/);
  assert.match(source, /state\.status=\x27scanning\x27/);
  assert.match(source, /UPDATE firestore_shadow_snapshot_state SET snapshot_cursor[\s\S]*?AND EXISTS \([\s\S]*?lease\.fencing_token=\?/);
  assert.match(source, /SET active_generation=candidate_generation[\s\S]*?AND EXISTS \([\s\S]*?lease\.fencing_token=\?/);
});

test("snapshot staging and promotion retain one readTime and reject stale candidates", () => {
  const source = readFileSync(new URL("../worker/shadow-snapshot-generation.js", import.meta.url), "utf8");
  assert.match(source, /page\.readTime !== readTime/);
  assert.match(source, /page\.scanComplete && page\.nextCursor/);
  assert.match(source, /!page\.scanComplete && \(!page\.nextCursor/);
  assert.match(source, /page\.documents\.length > 100/);
  assert.match(source, /SELECT active_generation, candidate_generation, snapshot_read_time, status/);
  assert.match(source, /validateSnapshotReadTime\(state\.snapshot_read_time, Date\.parse\(now\)\)/);
  assert.match(source, /state\.snapshot_read_time=\?/);
  assert.match(source, /candidate_generation=\? AND snapshot_read_time=\? AND status='ready_to_reconcile'/);
});

test("snapshot page requires a confirmed result for every staged document and its checkpoint", () => {
  const source = readFileSync(new URL("../worker/shadow-snapshot-generation.js", import.meta.url), "utf8");
  assert.match(source, /verifySnapshotPageBatchResults\(results, rows\.length\)/);
  assert.match(source, /results\.slice\(0, documentWriteCount\)/);
  assert.match(source, /Number\(result\.meta\.changes\) !== 1/);
  assert.match(source, /const checkpoint = results\[documentWriteCount\]/);
});

test("snapshot reconciliation result is verified before promotion is accepted", () => {
  const source = readFileSync(new URL("../worker/shadow-snapshot-generation.js", import.meta.url), "utf8");
  assert.match(source, /verifySnapshotFinalizationBatchResults\(results\)/);
  assert.match(source, /Snapshot reconciliation result could not be verified/);
  assert.match(source, /Number\(results\[1\]\.meta\.changes\) !== 1/);
});

test("failed candidate generations are never reused", () => {
  assert.equal(nextSnapshotGeneration(7, 8), 9);
  assert.equal(nextSnapshotGeneration(8, null), 9);
  assert.equal(nextSnapshotGeneration(0, 12), 13);
  assert.throws(() => nextSnapshotGeneration(-1, 2), /non-negative/);
  assert.throws(() => nextSnapshotGeneration(Number.MAX_SAFE_INTEGER, null), /overflow/);
});

test("snapshot page result guard rejects missing, partial, and failed document writes", () => {
  assert.equal(verifySnapshotPageBatchResults([{ meta: { changes: 1 } }, { meta: { changes: 1 } }], 1), true);
  assert.throws(() => verifySnapshotPageBatchResults([], 0), /incomplete result set/);
  assert.throws(() => verifySnapshotPageBatchResults([{ meta: { changes: 1 } }], 1), /incomplete result set/);
  assert.throws(() => verifySnapshotPageBatchResults([{ meta: { changes: 0 } }, { meta: { changes: 1 } }], 1), /document writes were rejected/);
  assert.throws(() => verifySnapshotPageBatchResults([{ meta: { changes: 1 } }, { meta: { changes: 0 } }], 1), /checkpoint was not committed/);
  assert.throws(() => verifySnapshotPageBatchResults([{ meta: { changes: 1 } }], -1), /write count is invalid/);
});

test("snapshot finalization guard refuses unverifiable reconciliation or failed promotion", () => {
  assert.equal(verifySnapshotFinalizationBatchResults([{ meta: { changes: 2 } }, { meta: { changes: 1 } }]), true);
  assert.throws(() => verifySnapshotFinalizationBatchResults([]), /reconciliation result could not be verified/);
  assert.throws(() => verifySnapshotFinalizationBatchResults([{ meta: {} }, { meta: { changes: 1 } }]), /reconciliation result could not be verified/);
  assert.throws(() => verifySnapshotFinalizationBatchResults([{ meta: { changes: -1 } }, { meta: { changes: 1 } }]), /reconciliation result could not be verified/);
  assert.throws(() => verifySnapshotFinalizationBatchResults([{ meta: { changes: 2 } }, { meta: { changes: 0 } }]), /promotion checkpoint failed/);
});
