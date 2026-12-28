import test from "node:test";
import assert from "node:assert/strict";
import { isShadowCollectionApproved, projectShadowDocument, replicateShadowPage, compareShadowDocuments } from "../worker/shadow-replication.js";

function fakeDb() {
  let calls = 0;
  return {
    get calls() { return calls; },
    prepare() { calls++; throw new Error("D1 must not be accessed for blocked collections"); },
    batch() { calls++; throw new Error("D1 must not be accessed for blocked collections"); }
  };
}

test("shadow replication remains disabled for every collection until field projection and redaction review", () => {
  for (const collection of [
    "products", "customers", "farmers", "deliveryDrivers", "deliveryVerifications",
    "orders", "deliveryWalletTransactions", "deliveryWithdrawals", "codCollections",
    "codRemittances", "farmerSettlements", "supportMessages"
  ]) assert.equal(isShadowCollectionApproved(collection), false, collection);
});

test("all collections fail closed before D1 access or Firestore reads", async () => {
  const db = fakeDb();
  let firestoreCalls = 0;
  for (const collection of ["products", "customers", "farmers", "deliveryDrivers", "deliveryVerifications", "orders", "deliveryWalletTransactions", "codCollections"]) {
    await assert.rejects(() => replicateShadowPage({
      db, collection,
      listPage: async () => { firestoreCalls++; return { documents: [] }; },
      decodeDocument: doc => doc
    }), /Shadow replication is disabled/);
  }
  assert.equal(db.calls, 0);
  assert.equal(firestoreCalls, 0);
});

test("invalid collection identifiers are rejected before D1 access", async () => {
  const db = fakeDb();
  await assert.rejects(() => replicateShadowPage({
    db, collection: "orders; DROP", listPage: async () => ({}), decodeDocument: () => ({})
  }), /Invalid collection/);
  assert.equal(db.calls, 0);
});

test("sample comparison is read-only and reports stale and missing documents", async () => {
  const rows = new Map([
    ["a", { source_update_time: "v1", payload_json: '{"x":1,"y":2}' }],
    ["b", { source_update_time: "old", payload_json: '{"state":"old"}' }]
  ]);
  const queries = [];
  const db = { prepare(sql) { return { values: [], bind(...v) { this.values = v; return this; }, async first() { queries.push(sql); return rows.get(this.values[1]) || null; } }; } };
  const result = await compareShadowDocuments({
    db, collection: "products", documentIds: ["a", "b", "c", "d"],
    readPrimaryDocument: async id => ({
      a: { updateTime: "v1", data: { y: 2, x: 1 } },
      b: { updateTime: "new", data: { state: "new" } },
      d: { updateTime: "v1", data: { newer: true } }
    })[id] || null
  });
  assert.equal(result.checked, 4);
  assert.equal(result.matched, 1);
  assert.equal(result.missingInShadow, 1);
  assert.equal(result.missingInPrimary, 1);
  assert.equal(result.mismatchCount, 3);
  assert.equal(result.readOnly, true);
  assert.equal(result.fallbackEligible, false);
  assert.equal(queries.length, 4);
  assert.ok(queries.every(sql => sql.startsWith("SELECT")));
});

test("sample comparison rejects oversized and duplicate ID sets without querying", async () => {
  const db = { prepare() { throw new Error("unexpected query"); } };
  await assert.rejects(() => compareShadowDocuments({
    db, collection: "products", documentIds: Array(26).fill("x"), readPrimaryDocument: async () => null
  }), /between 1 and 25/);
  await assert.rejects(() => compareShadowDocuments({
    db, collection: "products", documentIds: ["x", "x"], readPrimaryDocument: async () => null
  }), /unique/);
});

test("products projection keeps only approved catalog fields and strips identity/contact/location data", () => {
  const projected = projectShadowDocument("products", {
    name: "Tomato", price: 35, qty: "1 kg", stockQuantity: 12,
    availableStock: 12, stockUnit: "kg", village: "Posanipeta",
    category: "Vegetables", details: "Fresh", status: "active",
    createdAt: "2026-12-28T00:00:00.000Z", updatedAt: "2026-12-28T00:00:00.000Z",
    farmerMobile: "9999999999", farmerName: "Seller Name",
    shopName: "Private Shop Name", shopAddress: "Full home address",
    storeLocation: { latitude: 17.0, longitude: 78.0, address: "private" },
    image: "data:image/jpeg;base64,AAAA", secret: "unexpected"
  });
  assert.deepEqual(projected, {
    name: "Tomato", price: 35, qty: "1 kg", stockQuantity: 12,
    availableStock: 12, stockUnit: "kg", village: "Posanipeta",
    category: "Vegetables", details: "Fresh", status: "active",
    createdAt: "2026-12-28T00:00:00.000Z", updatedAt: "2026-12-28T00:00:00.000Z"
  });
  for (const forbidden of ["farmerMobile", "farmerName", "shopName", "shopAddress", "storeLocation", "image", "secret"]) {
    assert.equal(Object.hasOwn(projected, forbidden), false, forbidden + " must be excluded");
  }
});

test("products projection rejects malformed records and unreviewed collections", () => {
  assert.throws(() => projectShadowDocument("customers", { name: "Customer", price: 1 }), /No reviewed shadow projection/);
  assert.throws(() => projectShadowDocument("products", { name: "", price: 1 }), /invalid name/);
  assert.throws(() => projectShadowDocument("products", { name: "Tomato", price: "35" }), /invalid price/);
  assert.throws(() => projectShadowDocument("products", { name: "Tomato", price: 35, stockQuantity: "12" }), /invalid stockQuantity/);
});
