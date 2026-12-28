import test from "node:test";
import assert from "node:assert/strict";
import { buildFirestoreSnapshotQuery, parseFirestoreSnapshotPage, validateSnapshotReadTime } from "../worker/firestore-snapshot.js";

const now = Date.parse("2026-12-28T00:30:00.000Z");
const readTime = "2026-12-28T00:00:00.123456Z";
const projectId = "farmfresh-85d51";
const collection = "customers";
const doc = id => ({ name: `projects/${projectId}/databases/(default)/documents/${collection}/${id}`, fields: {} });

test("builds first-page query with a fixed readTime, stable name ordering and bounded limit", () => {
  const query = buildFirestoreSnapshotQuery({ projectId, collection, readTime, nowMs: now });
  assert.equal(query.readTime, readTime);
  assert.deepEqual(query.structuredQuery.from, [{ collectionId: collection }]);
  assert.deepEqual(query.structuredQuery.orderBy, [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }]);
  assert.equal(query.structuredQuery.limit, 100);
  assert.equal("startAt" in query.structuredQuery, false);
});

test("builds an exclusive cursor using the last full document resource name", () => {
  const cursor = doc("cust-100").name;
  const query = buildFirestoreSnapshotQuery({ projectId, collection, readTime, cursorName: cursor, nowMs: now });
  assert.deepEqual(query.structuredQuery.startAt, { values: [{ referenceValue: cursor }], before: false });
  assert.equal(query.readTime, readTime);
});

test("rejects stale, future, malformed and non-microsecond snapshot timestamps", () => {
  assert.throws(() => validateSnapshotReadTime("not-a-time", now), /RFC3339/);
  assert.throws(() => validateSnapshotReadTime("2026-12-28T00:00:00Z", now), /microsecond/);
  assert.throws(() => validateSnapshotReadTime("2026-12-28T00:31:00.000000Z", now), /expired/);
  assert.throws(() => validateSnapshotReadTime("2026-12-27T22:00:00.000000Z", now), /expired/);
  assert.throws(() => validateSnapshotReadTime("2026-02-31T00:00:00.000000Z", now), /expired/);
  assert.throws(() => validateSnapshotReadTime(readTime, Number.NaN), /clock or maximum age/);
  assert.throws(() => validateSnapshotReadTime(readTime, now, 0), /clock or maximum age/);
});

test("rejects invalid project, collection, cursor and page size", () => {
  assert.throws(() => buildFirestoreSnapshotQuery({ projectId: "bad", collection, readTime, nowMs: now }), /project ID/);
  assert.throws(() => buildFirestoreSnapshotQuery({ projectId, collection: "customers;drop", readTime, nowMs: now }), /collection/);
  assert.throws(() => buildFirestoreSnapshotQuery({ projectId, collection, readTime, pageSize: 101, nowMs: now }), /between 1 and 100/);
  assert.throws(() => buildFirestoreSnapshotQuery({ projectId, collection, readTime, cursorName: "other/path", nowMs: now }), /full document name/);
  assert.throws(() => buildFirestoreSnapshotQuery({ projectId, collection, readTime, cursorName: doc("parent/child").name, nowMs: now }), /full document name/);
});

test("parses terminal page and returns exclusive resume cursor", () => {
  const page = parseFirestoreSnapshotPage([{ document: doc("a") }, { document: doc("b") }, { done: true, readTime }], { projectId, collection, readTime, pageSize: 100 });
  assert.equal(page.documents.length, 2);
  assert.equal(page.nextCursor, "");
  assert.equal(page.scanComplete, true);
  assert.equal(page.readTime, readTime);
});

test("full page retains last name as next exclusive cursor", () => {
  const rows = Array.from({ length: 2 }, (_, i) => ({ document: doc(String(i)) }));
  const page = parseFirestoreSnapshotPage([...rows, { done: true, readTime }], { projectId, collection, pageSize: 2, readTime });
  assert.equal(page.nextCursor, doc("1").name);
  assert.equal(page.scanComplete, false);
  assert.equal(page.readTime, readTime);
});

test("rejects nonterminal, malformed, out-of-collection, duplicate and unordered pages", () => {
  assert.throws(() => parseFirestoreSnapshotPage([{ document: doc("a") }], { projectId, collection, readTime }), /terminal done/);
  assert.throws(() => parseFirestoreSnapshotPage([{ document: { name: "bad/path" } }, { done: true }], { projectId, collection, readTime }), /outside/);
  assert.throws(() => parseFirestoreSnapshotPage([{ document: doc("b") }, { document: doc("a") }, { done: true, readTime }], { projectId, collection, readTime }), /strictly increasing/);
  assert.throws(() => parseFirestoreSnapshotPage([{ error: { code: 8 } }], { projectId, collection, readTime }), /invalid or failed/);
  assert.throws(() => parseFirestoreSnapshotPage([{ readTime: "2026-12-28T00:00:01.123456Z", done: true }], { projectId, collection, readTime }), /did not match/);
  assert.throws(() => parseFirestoreSnapshotPage([{ document: doc("a") }, { document: doc("b") }, { done: true, readTime }], { projectId, collection, pageSize: 1, readTime }), /exceeded/);
});

import { fetchFirestoreSnapshotPage } from "../worker/firestore-snapshot.js";

test("executes the exact authenticated Firestore REST runQuery contract", async () => {
  let captured;
  const page = await fetchFirestoreSnapshotPage({
    projectId, collection, readTime, pageSize: 10,
    accessToken: "test-only-token", nowMs: now,
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return { ok: true, json: async () => [{ document: doc("a") }, { done: true, readTime }] };
    }
  });
  assert.equal(captured.url, `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`);
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers.Authorization, "Bearer test-only-token");
  assert.equal(captured.options.headers["Content-Type"], "application/json");
  const body = JSON.parse(captured.options.body);
  assert.equal(body.readTime, readTime);
  assert.equal(body.structuredQuery.limit, 10);
  assert.deepEqual(page.documents.map(x => x.name), [doc("a").name]);
  assert.equal(page.scanComplete, true);
});

test("does not call Firestore when token or snapshot inputs are invalid", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error("must not call"); };
  await assert.rejects(fetchFirestoreSnapshotPage({ projectId, collection, readTime, accessToken: "", fetchImpl, nowMs: now }), /access token/);
  await assert.rejects(fetchFirestoreSnapshotPage({ projectId, collection, readTime: "bad", accessToken: "token", fetchImpl, nowMs: now }), /RFC3339/);
  assert.equal(called, false);
});

test("surfaces Firestore HTTP errors without treating them as empty pages", async () => {
  await assert.rejects(fetchFirestoreSnapshotPage({
    projectId, collection, readTime, accessToken: "token", nowMs: now,
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => "temporarily unavailable" })
  }), /HTTP 503/);
});

test("requires exact readTime on the terminal marker and rejects trailing items", () => {
  assert.throws(() => parseFirestoreSnapshotPage([{ document: doc("a") }, { done: true }], { projectId, collection, readTime }), /exact requested readTime/);
  assert.throws(() => parseFirestoreSnapshotPage([{ document: doc("a") }, { done: true, readTime }, { readTime }], { projectId, collection, readTime }), /final response item/);
  assert.throws(() => parseFirestoreSnapshotPage([{ document: doc("a") }, { done: true, readTime: "2026-12-28T00:00:01.123456Z" }], { projectId, collection, readTime }), /did not match/);
});

test("a full final page is completed by a terminal empty page without retaining its cursor", () => {
  const rows = Array.from({ length: 2 }, (_, i) => ({ document: doc(String(i)) }));
  const first = parseFirestoreSnapshotPage([...rows, { done: true, readTime }], {
    projectId, collection, pageSize: 2, readTime
  });
  assert.equal(first.scanComplete, false);
  assert.equal(first.nextCursor, doc("1").name);
  const last = parseFirestoreSnapshotPage([{ done: true, readTime }], {
    projectId, collection, pageSize: 2, readTime, previousCursor: first.nextCursor
  });
  assert.equal(last.scanComplete, true);
  assert.equal(last.nextCursor, "");
  assert.equal(last.documents.length, 0);
});
