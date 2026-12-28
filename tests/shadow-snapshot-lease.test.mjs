import test from "node:test";
import assert from "node:assert/strict";
import { acquireSnapshotLease, assertSnapshotLease, releaseSnapshotLease } from "../worker/shadow-snapshot-lease.js";

function fakeDb(firstResult = null, runResult = { meta: { changes: 1 } }) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const call = { sql, values: [] };
      calls.push(call);
      return {
        bind(...values) { call.values = values; return this; },
        async first() { return firstResult; },
        async run() { return runResult; }
      };
    }
  };
}

const now = Date.parse("2026-12-28T04:00:00.000Z");

test("acquires a per-collection lease and returns its monotonic fencing token", async () => {
  const db = fakeDb({ fencing_token: 9 });
  const lease = await acquireSnapshotLease({ db, collection: "products", owner: "worker-a", clock: () => now, leaseMs: 30000 });
  assert.deepEqual(lease, { collection: "products", owner: "worker-a", fencingToken: 9, expiresAt: "2026-12-28T04:00:30.000Z" });
  assert.match(db.calls[0].sql, /fencing_token=firestore_shadow_replication_leases\.fencing_token \+ 1/);
  assert.match(db.calls[0].sql, /lease_expires_at <= \?/);
  assert.match(db.calls[0].sql, /RETURNING fencing_token/);
});

test("returns null when another unexpired lease owns the collection", async () => {
  const db = fakeDb(null);
  assert.equal(await acquireSnapshotLease({ db, collection: "products", owner: "worker-b", clock: () => now }), null);
});

test("validates the current owner, token and expiry before protected work", async () => {
  const db = fakeDb({ fencing_token: 9 });
  assert.equal(await assertSnapshotLease({ db, collection: "products", owner: "worker-a", fencingToken: 9, clock: () => now }), true);
  assert.match(db.calls[0].sql, /lease_owner=\?/);
  assert.match(db.calls[0].sql, /fencing_token=\?/);
  assert.match(db.calls[0].sql, /lease_expires_at>\?/);
});

test("rejects stale fencing tokens and expired leases", async () => {
  const db = fakeDb(null);
  await assert.rejects(assertSnapshotLease({ db, collection: "products", owner: "worker-a", fencingToken: 8, clock: () => now }), /expired or fenced/);
});

test("release is scoped to the exact owner and fencing token", async () => {
  const db = fakeDb(null);
  assert.equal(await releaseSnapshotLease({ db, collection: "products", owner: "worker-a", fencingToken: 9, clock: () => now }), true);
  assert.match(db.calls[0].sql, /WHERE source_collection=\? AND lease_owner=\? AND fencing_token=\?/);
});

test("rejects invalid collection, owner, token and lease duration before D1 access", async () => {
  const db = fakeDb();
  await assert.rejects(acquireSnapshotLease({ db, collection: "products;drop", owner: "worker-a", clock: () => now }), /Invalid snapshot collection/);
  await assert.rejects(acquireSnapshotLease({ db, collection: "products", owner: "", clock: () => now }), /owner is invalid/);
  await assert.rejects(acquireSnapshotLease({ db, collection: "products", owner: "worker-a", clock: () => now, leaseMs: 10 }), /duration/);
  await assert.rejects(assertSnapshotLease({ db, collection: "products", owner: "worker-a", fencingToken: 0, clock: () => now }), /token is invalid/);
  assert.equal(db.calls.length, 0);
});
