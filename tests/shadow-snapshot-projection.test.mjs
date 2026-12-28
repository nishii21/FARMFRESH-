import test from "node:test";
import assert from "node:assert/strict";
import { projectFirestoreSnapshotDocuments } from "../worker/shadow-snapshot-projection.js";

const doc = (id, fields) => ({
  name: `projects/farmfresh-85d51/databases/(default)/documents/products/${id}`,
  updateTime: "2026-12-28T04:00:00.000000Z",
  fields
});

test("projects only reviewed public catalogue fields from Firestore typed values", () => {
  const rows = projectFirestoreSnapshotDocuments("products", [doc("tomato-1", {
    name: { stringValue: "Tomato" },
    price: { integerValue: "35" },
    qty: { stringValue: "1 kg" },
    stockQuantity: { doubleValue: 12.5 },
    stockUnit: { stringValue: "kg" },
    village: { stringValue: "Posanipeta" },
    category: { stringValue: "Vegetables" },
    status: { stringValue: "active" },
    updatedAt: { timestampValue: "2026-12-28T04:00:00.000000Z" }
  })]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "tomato-1");
  assert.equal(rows[0].updateTime, "2026-12-28T04:00:00.000000Z");
  assert.deepEqual(JSON.parse(rows[0].payload), {
    name: "Tomato", price: 35, qty: "1 kg", stockQuantity: 12.5,
    stockUnit: "kg", village: "Posanipeta", category: "Vegetables",
    status: "active", updatedAt: "2026-12-28T04:00:00.000000Z"
  });
});

test("rejects personal, location, image, payment and unknown product fields", () => {
  for (const key of ["farmerMobile", "farmerName", "shopAddress", "latitude", "longitude", "image", "paymentDetails", "secret"]) {
    assert.throws(() => projectFirestoreSnapshotDocuments("products", [doc("p1", {
      name: { stringValue: "Tomato" }, price: { integerValue: "10" },
      [key]: { stringValue: "private" }
    })]), new RegExp("Unreviewed product field rejected: " + key));
  }
});

test("rejects malformed document names, unsupported Firestore values and unsafe numbers", () => {
  assert.throws(() => projectFirestoreSnapshotDocuments("products", [{ name: "bad/path", fields: {} }]), /outside the products collection/);
  assert.throws(() => projectFirestoreSnapshotDocuments("products", [doc("p1", {
    name: { stringValue: "Tomato" }, price: { mapValue: { fields: {} } }
  })]), /Unsupported Firestore value type/);
  assert.throws(() => projectFirestoreSnapshotDocuments("products", [doc("p1", {
    name: { stringValue: "Tomato" }, price: { integerValue: "9007199254740993" }
  })]), /Unsafe integer/);
});

test("does not project unreviewed collections or invalid product rows", () => {
  assert.throws(() => projectFirestoreSnapshotDocuments("orders", []), /No reviewed snapshot projection/);
  assert.throws(() => projectFirestoreSnapshotDocuments("products", [doc("p1", {
    name: { stringValue: "" }, price: { integerValue: "10" }
  })]), /invalid name/);
  assert.throws(() => projectFirestoreSnapshotDocuments("products", [doc("p1", {
    name: { stringValue: "Tomato" }, price: { stringValue: "10" }
  })]), /invalid price/);
});

test("rejects ambiguous typed values, malformed scalar values and missing updateTime", () => {
  assert.throws(() => projectFirestoreSnapshotDocuments("products", [doc("p1", {
    name: { stringValue: "Tomato", integerValue: "1" }, price: { integerValue: "10" }
  })]), /exactly one typed value/);
  assert.throws(() => projectFirestoreSnapshotDocuments("products", [doc("p1", {
    name: { stringValue: 42 }, price: { integerValue: "10" }
  })]), /Invalid string/);
  assert.throws(() => projectFirestoreSnapshotDocuments("products", [doc("p1", {
    name: { stringValue: "Tomato" }, price: { integerValue: "1.5" }
  })]), /Invalid integer/);
  const invalid = { ...doc("p1", { name: { stringValue: "Tomato" }, price: { integerValue: "10" } }), updateTime: null };
  assert.throws(() => projectFirestoreSnapshotDocuments("products", [invalid]), /updateTime is missing or invalid/);
});
