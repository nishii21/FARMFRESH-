import test from "node:test";
import assert from "node:assert/strict";
import { planSnapshotReconciliation, beginSnapshotGeneration, stageSnapshotPage, finalizeSnapshotGeneration } from "../worker/shadow-snapshot-generation.js";

const readTime = "2026-12-28T03:00:00.123456Z";
function fakeDb(state = null) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { sql, args: [], bind(...args) { this.args=args; return this; },
        async first() { return state; },
        async run() { calls.push({sql,args:this.args}); return {meta:{changes:1}}; } };
    },
    async batch(stmts) { calls.push(...stmts.map(s=>({sql:s.sql,args:s.args}))); return stmts.map(()=>({meta:{changes:1}})); }
  };
}

test("create/update/delete reconciliation identifies only documents absent from the new snapshot", () => {
  assert.deepEqual(planSnapshotReconciliation(["a","b","c","c"], ["a","c","d"]), ["b"]);
});

test("reconciliation is deterministic and does not mark updated or newly created IDs deleted", () => {
  assert.deepEqual(planSnapshotReconciliation(["z","b","a"], ["b","c"]), ["a","z"]);
});

test("rejects malformed ID sets", () => {
  assert.throws(() => planSnapshotReconciliation("a", []), /arrays/);
});

test("starts a new candidate generation without changing active generation", async () => {
  const db = fakeDb({active_generation:4,candidate_generation:null,status:"complete"});
  const result = await beginSnapshotGeneration({db,collection:"customers",readTime,now:"2026-12-28T03:01:00.000Z"});
  assert.equal(result.generation,5);
  assert.equal(result.fallbackEligible,false);
  assert.match(db.calls[0].sql,/candidate_generation/);
});

test("does not start another generation while a candidate is in progress", async () => {
  const db = fakeDb({active_generation:4,candidate_generation:5,status:"scanning"});
  await assert.rejects(beginSnapshotGeneration({db,collection:"customers",readTime,now:"2026-12-28T03:01:00.000Z"}),/already in progress/);
});

test("stages page writes and checkpoint under the same candidate and readTime", async () => {
  const db = fakeDb({candidate_generation:5,snapshot_read_time:readTime,status:"scanning"});
  const page = {documents:[{name:"projects/farmfresh-85d51/databases/(default)/documents/customers/a",fields:{name:{stringValue:"A"}}}],nextCursor:"cursor-a",scanComplete:false};
  const result = await stageSnapshotPage({db,collection:"customers",generation:5,readTime,page});
  assert.equal(result.documentsStaged,1);
  assert.equal(result.status,"scanning");
  assert.match(db.calls.at(-1).sql,/snapshot_cursor/);
  assert.equal(result.fallbackEligible,false);
});

test("rejects a page for the wrong candidate or readTime", async () => {
  const db = fakeDb({candidate_generation:5,snapshot_read_time:readTime,status:"scanning"});
  await assert.rejects(stageSnapshotPage({db,collection:"customers",generation:6,readTime,page:{documents:[],scanComplete:true}}),/does not match/);
});

test("only a complete scan can reconcile and promote; tombstones are generation-scoped", async () => {
  const db = fakeDb({active_generation:4,candidate_generation:5,status:"ready_to_reconcile"});
  const result = await finalizeSnapshotGeneration({db,collection:"customers",generation:5});
  assert.equal(result.generation,5);
  assert.equal(result.fallbackEligible,false);
  assert.match(db.calls[0].sql,/NOT EXISTS/);
  assert.match(db.calls[0].sql,/candidate_generation=\?/);
  assert.match(db.calls[0].sql,/status='ready_to_reconcile'/);
  assert.match(db.calls[0].sql,/is_deleted=1/);
  assert.match(db.calls[1].sql,/active_generation=candidate_generation/);
});

test("refuses incomplete generations and financial collections", async () => {
  const incomplete = fakeDb({active_generation:4,candidate_generation:5,status:"scanning"});
  await assert.rejects(finalizeSnapshotGeneration({db:incomplete,collection:"customers",generation:5}),/fully scanned/);
  await assert.rejects(beginSnapshotGeneration({db:fakeDb(),collection:"deliveryWalletTransactions",readTime,now:"2026-12-28T03:01:00.000Z"}),/Financial collection/);
});


test("rejects expired fixed readTime before starting a generation", async () => {
  const db = fakeDb({active_generation:4,candidate_generation:null,status:"complete"});
  await assert.rejects(beginSnapshotGeneration({db,collection:"customers",readTime,now:"2026-12-28T05:00:00.000Z"}),/expired/);
});

test("requires the expected persisted cursor before staging the next page", async () => {
  const db = fakeDb({candidate_generation:5,snapshot_read_time:readTime,snapshot_cursor:"cursor-a",status:"scanning"});
  const page = {documents:[],nextCursor:"cursor-b",scanComplete:false};
  await assert.rejects(stageSnapshotPage({db,collection:"customers",generation:5,readTime,page,expectedCursor:""}),/does not match/);
});

test("rejects a cursor that does not advance", async () => {
  const db = fakeDb({candidate_generation:5,snapshot_read_time:readTime,snapshot_cursor:"cursor-a",status:"scanning"});
  const page = {documents:[],nextCursor:"cursor-a",scanComplete:false};
  await assert.rejects(stageSnapshotPage({db,collection:"customers",generation:5,readTime,page,expectedCursor:"cursor-a"}),/advance monotonically/);
});
