import test from "node:test";
import assert from "node:assert/strict";
import { replicateShadowPage, compareShadowDocuments } from "../worker/shadow-replication.js";

function fakeDb(state, clock = () => Date.parse("2026-12-27T01:00:00.000Z")) {
  const calls = [];
  let lease = null;
  let nextFence = 0;
  const db = {
    calls,
    get lease() { return lease; },
    prepare(sql) {
      return {
        sql, values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (this.sql.includes("INSERT INTO firestore_shadow_replication_leases")) {
            const [collection, owner, expires, updated, now] = this.values;
            if (lease && lease.expires > now) return null;
            lease = { collection, owner, token: ++nextFence, expires };
            return { fencing_token: lease.token };
          }
          if (this.sql.includes("SELECT run_id")) return { run_id: "run-1" };
          return state;
        },
        async run() {
          if (this.sql.includes("UPDATE firestore_shadow_replication_leases")) {
            const [, collection, owner, token] = this.values;
            if (lease?.collection === collection && lease.owner === owner && lease.token === token) lease.expires = "1970-01-01T00:00:00.000Z";
          }
          return { meta: { changes: 1 } };
        }
      };
    },
    async batch(items) {
      calls.push(...items);
      return items.map(item => {
        if (item.sql.includes("UPDATE firestore_shadow_collection_state")) {
          const values = item.values;
          const [collection, owner, token, at] = [values[7], values[8], values[9], values[10]];
          const valid = lease?.collection === collection && lease.owner === owner &&
            lease.token === token && lease.expires > at;
          return { meta: { changes: valid ? 1 : 0 } };
        }
        return { meta: { changes: 1 } };
      });
    }
  };
  return db;
}

const fixedClock = () => Date.parse("2026-12-27T01:00:00.000Z");
const scanningState = (generation = 2, token = "cursor") => ({
  active_generation: generation, scan_status: "scanning", next_page_token: token
});

test("resumes a bounded page and stores generation marker/checkpoint under a lease", async () => {
  const db = fakeDb(scanningState());
  const result = await replicateShadowPage({
    db, collection: "orders", clock: fixedClock, createOwner: () => "owner-1",
    listPage: async (token, size) => { assert.equal(token, "cursor"); assert.equal(size, 100); return { documents: [{ name: "orders/o1" }], nextPageToken: "next" }; },
    decodeDocument: () => ({ id: "o1", updateTime: "t1", data: { status: "delivered" } })
  });
  assert.equal(result.generation, 2); assert.equal(result.fencingToken, 1);
  assert.equal(result.documentsCopiedThisPage, 1); assert.equal(result.hasMore, true);
  assert.equal(result.fallbackEligible, false); assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
  assert.ok(db.calls.some(x => x.sql.includes("last_seen_generation")));
  assert.ok(db.calls.some(x => x.sql.includes("lease_owner") && x.sql.includes("fencing_token")));
  assert.ok(db.calls.some(x => x.sql.includes("next_page_token")));
});

test("completed scan remains explicitly ineligible for fallback", async () => {
  const db = fakeDb(scanningState(1, "last"));
  const result = await replicateShadowPage({
    db, collection: "products", clock: fixedClock, createOwner: () => "owner-1",
    listPage: async () => ({ documents: [], nextPageToken: "" }), decodeDocument: () => ({})
  });
  assert.equal(result.scanComplete, true); assert.equal(result.status, "copied_unverified");
  assert.match(result.message, /snapshot consistency and deletion reconciliation are not verified/);
  assert.equal(result.fallbackEligible, false);
  const runUpdate = db.calls.find(x => x.sql.includes("UPDATE firestore_shadow_replication_runs"));
  assert.equal(runUpdate.values[2], "failed");
  assert.match(runUpdate.values[4], /snapshot consistency and deletion reconciliation are not verified/);
  assert.equal(db.calls.some(x => /DELETE FROM firestore_shadow_documents/i.test(x.sql)), false);
});

test("blocks all unreviewed financial collections before acquiring a lease", async () => {
  const db = fakeDb(null);
  for (const collection of ["deliveryWalletTransactions", "deliveryWithdrawals", "codCollections"]) {
    await assert.rejects(() => replicateShadowPage({
      db, collection,
      listPage: async () => ({ documents: [] }),
      decodeDocument: () => ({ id: "financial-record", data: { amount: 10 } })
    }), /Financial collection replication is disabled/);
  }
  assert.equal(db.calls.length, 0);
});


  const db = fakeDb(null);
  await assert.rejects(() => replicateShadowPage({
    db, collection: "deliveryWalletTransactions",
    listPage: async () => ({ documents: [] }),
    decodeDocument: () => ({ id: "wallet-1", data: { amount: 10 } })
  }), /Financial wallet replication is disabled/);
  assert.equal(db.calls.length, 0);
});

test("rejects invalid collection identifiers without acquiring a lease", async () => {
  const db = fakeDb(null);
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders; DROP", listPage: async () => ({}), decodeDocument: () => ({})
  }), /Invalid collection/);
  assert.equal(db.calls.length, 0);
});

test("rejects an upstream page larger than the 100-document safety limit", async () => {
  const db = fakeDb(scanningState(3));
  const documents = Array.from({ length: 101 }, (_, i) => ({ name: "orders/o" + i }));
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock,
    listPage: async () => ({ documents, nextPageToken: "next" }), decodeDocument: () => ({ id: "x", data: {} })
  }), /100-document safety limit/);
  assert.equal(db.calls.length, 0);
  assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("sample comparison is read-only and reports stale/missing documents", async () => {
  const rows = new Map([["a", { source_update_time: "v1", payload_json: '{"x":1,"y":2}' }], ["b", { source_update_time: "old", payload_json: '{"state":"old"}' }]]);
  const queries = [];
  const db = { prepare(sql) { return { sql, values: [], bind(...v) { this.values = v; return this; }, async first() { queries.push(this.sql); return rows.get(this.values[1]) || null; } }; } };
  const result = await compareShadowDocuments({
    db, collection: "orders", documentIds: ["a", "b", "c", "d"],
    readPrimaryDocument: async id => ({ a: { updateTime: "v1", data: { y: 2, x: 1 } }, b: { updateTime: "new", data: { state: "new" } } })[id] || (id === "d" ? { updateTime: "v1", data: { newer: true } } : null)
  });
  assert.equal(result.checked, 4); assert.equal(result.matched, 1);
  assert.equal(result.missingInShadow, 1); assert.equal(result.missingInPrimary, 1);
  assert.equal(result.mismatchCount, 3); assert.equal(result.readOnly, true);
  assert.equal(result.fallbackEligible, false); assert.equal(queries.length, 4);
  assert.ok(queries.every(q => q.startsWith("SELECT")));
});

test("sample comparison bounds and validates document IDs", async () => {
  const db = { prepare() { throw new Error("unexpected query"); } };
  await assert.rejects(() => compareShadowDocuments({ db, collection: "orders", documentIds: Array(26).fill("x"), readPrimaryDocument: async () => null }), /between 1 and 25/);
  await assert.rejects(() => compareShadowDocuments({ db, collection: "orders", documentIds: ["x", "x"], readPrimaryDocument: async () => null }), /unique/);
});

test("does not checkpoint a page when Firestore pagination fails", async () => {
  const db = fakeDb(scanningState(4));
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock,
    listPage: async () => { throw new Error("upstream unavailable"); }, decodeDocument: () => ({})
  }), /upstream unavailable/);
  assert.equal(db.calls.length, 0); assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("does not checkpoint a page when a document cannot be decoded", async () => {
  const db = fakeDb(scanningState(4));
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock,
    listPage: async () => ({ documents: [{ name: "orders/o1" }], nextPageToken: "next" }),
    decodeDocument: () => { throw new Error("decode failed"); }
  }), /decode failed/);
  assert.equal(db.calls.length, 0); assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("surfaces D1 batch failure and releases its lease", async () => {
  const db = fakeDb(scanningState(4));
  db.batch = async () => { throw new Error("D1 batch failed"); };
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock,
    listPage: async () => ({ documents: [{ name: "orders/o1" }], nextPageToken: "next" }),
    decodeDocument: () => ({ id: "o1", data: { status: "new" } })
  }), /D1 batch failed/);
  assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("a second invocation cannot acquire a live collection lease", async () => {
  const db = fakeDb(scanningState(4));
  let resume;
  const waiting = new Promise(resolve => { resume = resolve; });
  let entered;
  const inside = new Promise(resolve => { entered = resolve; });
  const first = replicateShadowPage({
    db, collection: "orders", clock: fixedClock, createOwner: () => "owner-1",
    listPage: async () => { entered(); await waiting; return { documents: [], nextPageToken: "next" }; },
    decodeDocument: () => ({})
  });
  await inside;
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock, createOwner: () => "owner-2",
    listPage: async () => ({ documents: [], nextPageToken: "" }), decodeDocument: () => ({})
  }), /live collection lease/);
  resume();
  await first;
  assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("expired lease takeover increments fencing token and stale owner cannot checkpoint or release successor", async () => {
  let time = Date.parse("2026-12-27T01:00:00.000Z");
  const clock = () => time;
  const db = fakeDb(scanningState(4));
  let resumeOld;
  const oldPage = new Promise(resolve => { resumeOld = resolve; });
  let oldEntered;
  const oldInside = new Promise(resolve => { oldEntered = resolve; });
  const oldRun = replicateShadowPage({
    db, collection: "orders", clock, leaseMs: 1000, createOwner: () => "old-owner",
    listPage: async () => { oldEntered(); await oldPage; return { documents: [], nextPageToken: "old-next" }; },
    decodeDocument: () => ({ id: "old-doc", data: { stale: true } })
  });
  await oldInside;
  time += 1001;
  const newRun = await replicateShadowPage({
    db, collection: "orders", clock, leaseMs: 1000, createOwner: () => "new-owner",
    listPage: async () => ({ documents: [], nextPageToken: "new-next" }), decodeDocument: () => ({})
  });
  assert.equal(newRun.fencingToken, 2);
  resumeOld();
  await assert.rejects(() => oldRun, /lease was lost before checkpoint/);
  assert.equal(db.lease.owner, "new-owner");
  assert.equal(db.lease.token, 2);
  const checkpoint = db.calls.filter(x => x.sql.includes("UPDATE firestore_shadow_collection_state")).at(-1);
  assert.ok(checkpoint.sql.includes("lease_owner=?") && checkpoint.sql.includes("fencing_token=?"));
});

  const db = fakeDb(null);
  await assert.rejects(() => replicateShadowPage({
    db, collection: "deliveryWalletTransactions",
    listPage: async () => ({ documents: [] }),
    decodeDocument: () => ({ id: "wallet-1", data: { amount: 10 } })
  }), /Financial wallet replication is disabled/);
  assert.equal(db.calls.length, 0);
});

test("rejects invalid collection identifiers without acquiring a lease", async () => {
  const db = fakeDb(null);
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders; DROP", listPage: async () => ({}), decodeDocument: () => ({})
  }), /Invalid collection/);
  assert.equal(db.calls.length, 0);
});

test("rejects an upstream page larger than the 100-document safety limit", async () => {
  const db = fakeDb(scanningState(3));
  const documents = Array.from({ length: 101 }, (_, i) => ({ name: "orders/o" + i }));
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock,
    listPage: async () => ({ documents, nextPageToken: "next" }), decodeDocument: () => ({ id: "x", data: {} })
  }), /100-document safety limit/);
  assert.equal(db.calls.length, 0);
  assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("sample comparison is read-only and reports stale/missing documents", async () => {
  const rows = new Map([["a", { source_update_time: "v1", payload_json: '{"x":1,"y":2}' }], ["b", { source_update_time: "old", payload_json: '{"state":"old"}' }]]);
  const queries = [];
  const db = { prepare(sql) { return { sql, values: [], bind(...v) { this.values = v; return this; }, async first() { queries.push(this.sql); return rows.get(this.values[1]) || null; } }; } };
  const result = await compareShadowDocuments({
    db, collection: "orders", documentIds: ["a", "b", "c", "d"],
    readPrimaryDocument: async id => ({ a: { updateTime: "v1", data: { y: 2, x: 1 } }, b: { updateTime: "new", data: { state: "new" } } })[id] || (id === "d" ? { updateTime: "v1", data: { newer: true } } : null)
  });
  assert.equal(result.checked, 4); assert.equal(result.matched, 1);
  assert.equal(result.missingInShadow, 1); assert.equal(result.missingInPrimary, 1);
  assert.equal(result.mismatchCount, 3); assert.equal(result.readOnly, true);
  assert.equal(result.fallbackEligible, false); assert.equal(queries.length, 4);
  assert.ok(queries.every(q => q.startsWith("SELECT")));
});

test("sample comparison bounds and validates document IDs", async () => {
  const db = { prepare() { throw new Error("unexpected query"); } };
  await assert.rejects(() => compareShadowDocuments({ db, collection: "orders", documentIds: Array(26).fill("x"), readPrimaryDocument: async () => null }), /between 1 and 25/);
  await assert.rejects(() => compareShadowDocuments({ db, collection: "orders", documentIds: ["x", "x"], readPrimaryDocument: async () => null }), /unique/);
});

test("does not checkpoint a page when Firestore pagination fails", async () => {
  const db = fakeDb(scanningState(4));
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock,
    listPage: async () => { throw new Error("upstream unavailable"); }, decodeDocument: () => ({})
  }), /upstream unavailable/);
  assert.equal(db.calls.length, 0); assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("does not checkpoint a page when a document cannot be decoded", async () => {
  const db = fakeDb(scanningState(4));
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock,
    listPage: async () => ({ documents: [{ name: "orders/o1" }], nextPageToken: "next" }),
    decodeDocument: () => { throw new Error("decode failed"); }
  }), /decode failed/);
  assert.equal(db.calls.length, 0); assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("surfaces D1 batch failure and releases its lease", async () => {
  const db = fakeDb(scanningState(4));
  db.batch = async () => { throw new Error("D1 batch failed"); };
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock,
    listPage: async () => ({ documents: [{ name: "orders/o1" }], nextPageToken: "next" }),
    decodeDocument: () => ({ id: "o1", data: { status: "new" } })
  }), /D1 batch failed/);
  assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("a second invocation cannot acquire a live collection lease", async () => {
  const db = fakeDb(scanningState(4));
  let resume;
  const waiting = new Promise(resolve => { resume = resolve; });
  let entered;
  const inside = new Promise(resolve => { entered = resolve; });
  const first = replicateShadowPage({
    db, collection: "orders", clock: fixedClock, createOwner: () => "owner-1",
    listPage: async () => { entered(); await waiting; return { documents: [], nextPageToken: "next" }; },
    decodeDocument: () => ({})
  });
  await inside;
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders", clock: fixedClock, createOwner: () => "owner-2",
    listPage: async () => ({ documents: [], nextPageToken: "" }), decodeDocument: () => ({})
  }), /live collection lease/);
  resume();
  await first;
  assert.equal(db.lease.expires, "1970-01-01T00:00:00.000Z");
});

test("expired lease takeover increments fencing token and stale owner cannot checkpoint or release successor", async () => {
  let time = Date.parse("2026-12-27T01:00:00.000Z");
  const clock = () => time;
  const db = fakeDb(scanningState(4));
  let resumeOld;
  const oldPage = new Promise(resolve => { resumeOld = resolve; });
  let oldEntered;
  const oldInside = new Promise(resolve => { oldEntered = resolve; });
  const oldRun = replicateShadowPage({
    db, collection: "orders", clock, leaseMs: 1000, createOwner: () => "old-owner",
    listPage: async () => { oldEntered(); await oldPage; return { documents: [], nextPageToken: "old-next" }; },
    decodeDocument: () => ({ id: "old-doc", data: { stale: true } })
  });
  await oldInside;
  time += 1001;
  const newRun = await replicateShadowPage({
    db, collection: "orders", clock, leaseMs: 1000, createOwner: () => "new-owner",
    listPage: async () => ({ documents: [], nextPageToken: "new-next" }), decodeDocument: () => ({})
  });
  assert.equal(newRun.fencingToken, 2);
  resumeOld();
  await assert.rejects(() => oldRun, /lease was lost before checkpoint/);
  assert.equal(db.lease.owner, "new-owner");
  assert.equal(db.lease.token, 2);
  const checkpoint = db.calls.filter(x => x.sql.includes("UPDATE firestore_shadow_collection_state")).at(-1);
  assert.ok(checkpoint.sql.includes("lease_owner=?") && checkpoint.sql.includes("fencing_token=?"));
});
