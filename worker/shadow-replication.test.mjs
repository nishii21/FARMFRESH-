import test from "node:test";
import assert from "node:assert/strict";
import { isShadowCollectionApproved, projectShadowDocument, replicateShadowPage } from "./shadow-replication.js";

test("no collection is approved until a field-level projection and redaction tests exist", () => {
  for (const collection of [
    "products", "customers", "farmers", "deliveryDrivers", "deliveryVerifications",
    "orders", "deliveryWalletTransactions", "deliveryWithdrawals", "codCollections",
    "codRemittances", "farmerSettlements", "supportMessages"
  ]) {
    assert.equal(isShadowCollectionApproved(collection), false, collection + " must remain blocked");
  }
});

test("blocked collections are rejected before any D1 operation or Firestore read", async () => {
  let d1Calls = 0;
  let firestoreCalls = 0;
  const db = {
    prepare() { d1Calls++; throw new Error("D1 must not be touched for a blocked collection"); },
    batch() { d1Calls++; throw new Error("D1 must not be touched for a blocked collection"); }
  };
  for (const collection of ["products", "customers", "farmers", "deliveryDrivers", "deliveryVerifications", "orders", "codCollections"]) {
    await assert.rejects(
      replicateShadowPage({
        db,
        collection,
        listPage: async () => { firestoreCalls++; return { documents: [] }; },
        decodeDocument: doc => doc
      }),
      /field-level projection and redaction tests are approved/
    );
  }
  assert.equal(d1Calls, 0);
  assert.equal(firestoreCalls, 0);
});

test("unknown and malformed collection names are not approved", () => {
  for (const collection of ["", "Products", "../products", "products/../orders", null, 7]) {
    assert.equal(isShadowCollectionApproved(collection), false);
  }
});

test("products projection keeps only approved catalog fields and strips identity/contact/location data", () => {
  const projected = projectShadowDocument("products", {
    name: "Tomato", price: 35, qty: "1 kg", stockQuantity: 12,
    availableStock: 12, stockUnit: "kg", village: "Posanipeta",
    category: "Vegetables", status: "active",
    createdAt: "2026-12-28T00:00:00.000Z", updatedAt: "2026-12-28T00:00:00.000Z",
    farmerMobile: "9999999999", farmerName: "Seller Name",
    shopName: "Private Shop Name", shopAddress: "Full home address",
    storeLocation: { latitude: 17.0, longitude: 78.0, address: "private" },
    image: "data:image/jpeg;base64,AAAA", secret: "unexpected"
  });
  assert.deepEqual(projected, {
    name: "Tomato", price: 35, qty: "1 kg", stockQuantity: 12,
    availableStock: 12, stockUnit: "kg", village: "Posanipeta",
    category: "Vegetables", status: "active",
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

// Keep the isolated safety workflow triggered alongside repository-level regression tests.
