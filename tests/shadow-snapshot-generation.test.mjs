import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planSnapshotReconciliation, beginSnapshotGeneration, stageSnapshotPage, finalizeSnapshotGeneration } from "../worker/shadow-snapshot-generation.js";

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
  assert.match(source, /Raw Firestore document persistence is disabled/);
});

test("snapshot generation entry points require the current collection-scoped fencing lease", () => {
  const source = readFileSync(new URL("../worker/shadow-snapshot-generation.js", import.meta.url), "utf8");
  assert.match(source, /import \{ assertSnapshotLease \} from "\.\/shadow-snapshot-lease\.js"/);
  assert.match(source, /function requireCurrentLease/);
  assert.match(source, /beginSnapshotGeneration\(\{[^}]*lease/);
  assert.match(source, /stageSnapshotPage\(\{[^}]*lease/);
  assert.match(source, /finalizeSnapshotGeneration\(\{[^}]*lease/);
  assert.equal((source.match(/await requireCurrentLease\(\{ db, collection, lease \}\)/g) || []).length, 3);
});
