import test from "node:test";
import assert from "node:assert/strict";
import { isShadowCollectionApproved, replicateShadowPage } from "./shadow-replication.js";

test("only the explicitly approved products collection can be shadow replicated", () => {
  assert.equal(isShadowCollectionApproved("products"), true);
  for (const collection of [
    "customers",
    "farmers",
    "deliveryDrivers",
    "deliveryVerifications",
    "orders",
    "deliveryWalletTransactions",
    "deliveryWithdrawals",
    "codCollections",
    "codRemittances",
    "farmerSettlements"
  ]) {
    assert.equal(isShadowCollectionApproved(collection), false, collection + " must remain blocked");
  }
});

test("blocked collections are rejected before any D1 operation or Firestore read", async () => {
  let d1Calls = 0;
  let firestoreCalls = 0;
  const db = {
    prepare() {
      d1Calls++;
      throw new Error("D1 must not be touched for a blocked collection");
    },
    batch() {
      d1Calls++;
      throw new Error("D1 must not be touched for a blocked collection");
    }
  };
  for (const collection of ["customers", "farmers", "deliveryDrivers", "deliveryVerifications", "orders", "codCollections"]) {
    await assert.rejects(
      replicateShadowPage({
        db,
        collection,
        listPage: async () => { firestoreCalls++; return { documents: [] }; },
        decodeDocument: doc => doc
      }),
      /field-level allowlist and redaction tests are approved/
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
