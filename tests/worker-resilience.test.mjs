import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../worker/index.js", import.meta.url), "utf8");
const shadowSource = await readFile(new URL("../worker/shadow-replication.js", import.meta.url), "utf8");
const shadowUrl = "data:text/javascript;base64," + Buffer.from(shadowSource).toString("base64");
const workerSource = source.replace(
  'import { replicateShadowPage } from "./shadow-replication.js";',
  'const { replicateShadowPage } = await import("' + shadowUrl + '");'
);
const worker = await import("data:text/javascript;base64," + Buffer.from(workerSource).toString("base64"));
const { isRetryableFirestoreRead, shouldRetryFirestoreRead, classifyWorkerError, isGoogleTokenUsable, assertCollectionReadComplete, isValidUserSessionPayload } = worker;

test("only GET and Firestore read-only runQuery are retryable", () => {
  assert.equal(isRetryableFirestoreRead("GET", "orders"), true);
  assert.equal(isRetryableFirestoreRead("POST", ":runQuery"), true);
  assert.equal(isRetryableFirestoreRead("POST", "orders"), false);
  assert.equal(isRetryableFirestoreRead("PATCH", "orders/123"), false);
  assert.equal(isRetryableFirestoreRead("DELETE", "orders/123"), false);
});

test("retryable reads retry only transient server errors", () => {
  for (const status of [500, 502, 503, 504]) {
    assert.equal(shouldRetryFirestoreRead("GET", "orders", status), true);
    assert.equal(shouldRetryFirestoreRead("POST", ":runQuery", status), true);
  }
  for (const status of [400, 401, 403, 404, 409, 429]) {
    assert.equal(shouldRetryFirestoreRead("GET", "orders", status), false);
  }
  assert.equal(shouldRetryFirestoreRead("POST", "orders", 503), false);
  assert.equal(shouldRetryFirestoreRead("PATCH", "orders/123", 503), false);
});

test("Firestore quota exhaustion maps to 429 even when Google returns 403", () => {
  assert.deepEqual(classifyWorkerError(new Error("Firestore HTTP 403 (RESOURCE_EXHAUSTED): quota exceeded")), {
    message: "Firestore HTTP 403 (RESOURCE_EXHAUSTED): quota exceeded",
    status: 429,
    category: "quota",
    retryAfter: "30"
  });
});

test("transient upstream failures map to 503 with Retry-After", () => {
  const result = classifyWorkerError(new Error("Firestore HTTP 503: backend unavailable"));
  assert.equal(result.status, 503);
  assert.equal(result.category, "upstream_unavailable");
  assert.equal(result.retryAfter, "10");
});

test("authentication and permission errors remain distinct", () => {
  assert.equal(classifyWorkerError(new Error("Secure session expired")).status, 401);
  assert.equal(classifyWorkerError(new Error("PERMISSION_DENIED")).status, 403);
});

test("ordinary application errors are not mislabeled as quota or outage", () => {
  const result = classifyWorkerError(new Error("Invalid order status"));
  assert.equal(result.status, 400);
  assert.equal(result.category, "application_error");
  assert.equal(result.retryAfter, null);
});

test("Google OAuth token cache refreshes before expiry with a safety margin", () => {
  const now = 1_000_000;
  assert.equal(isGoogleTokenUsable(now + 60_001, now), true);
  assert.equal(isGoogleTokenUsable(now + 60_000, now), false);
  assert.equal(isGoogleTokenUsable(now + 30_000, now), false);
  assert.equal(isGoogleTokenUsable(0, now), false);
  assert.equal(isGoogleTokenUsable(Number.NaN, now), false);
});

test("Worker error response defines authentication and permission category flags", () => {
  assert.match(source, /const authFailure = category === "authentication";/);
  assert.match(source, /const permissionFailure = category === "permission";/);
});


test("large collection reads fail closed instead of silently truncating after 2000 documents", () => {
  assert.equal(assertCollectionReadComplete("", "orders"), undefined);
  assert.throws(
    () => assertCollectionReadComplete("next-page-token", "orders"),
    /orders exceeds the safe 2000-document read limit; refusing to return incomplete results/
  );
});


test("shadow replication rejects browser-originated requests before reading secrets or D1", async () => {
  const response = await worker.default.fetch(new Request("https://test.example/internal/shadow/replicate", {
    method: "POST",
    headers: { Origin: "https://farmfresh.pages.dev", "Content-Type": "application/json" },
    body: JSON.stringify({ collection: "products" })
  }), {});
  assert.equal(response.status, 403);
  const payload = await response.json();
  assert.match(payload.error, /server-to-server only/i);
});

test("shadow replication without the server secret remains inaccessible", async () => {
  const response = await worker.default.fetch(new Request("https://test.example/internal/shadow/replicate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ collection: "products" })
  }), {});
  assert.equal(response.status, 404);
});


test("customer delivery-location updates are authenticated and ownership-scoped in the Worker", () => {
  assert.ok(source.includes('path === "/orders/delivery-location" && request.method === "POST"'));
  assert.match(source, /verifyCustomerSession\(customerToken, env\)/);
  assert.ok(source.includes('replace(/^Bearer\\s+/i, "")'), "Authorization Bearer parsing must strip the scheme and whitespace");
  assert.match(source, /normalizeMobile\(order\.customerMobile\) !== normalizeMobile\(customerMobile\)/);
  assert.match(source, /saveDocumentIfUnchanged\(env,"orders",orderId/);
  assert.match(source, /deliveryLocation:\{latitude,longitude\}/);
});

test("customer delivery-location sharing no longer writes directly through Firebase SDK", async () => {
  const page = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const start = page.indexOf("function startDeliverySharing()");
  const end = page.indexOf("function stopDeliverySharing()", start);
  assert.ok(start >= 0 && end > start, "delivery sharing function should exist");
  const sharingFunction = page.slice(start, end);
  assert.ok(sharingFunction.includes('"/orders/delivery-location"'));
  assert.doesNotMatch(sharingFunction, /updateDoc|farmFreshFirestore|farmFreshDB/);
});

test("customer app does not initialize or expose direct Firebase client access", async () => {
  const page = await readFile(new URL("../index.html", import.meta.url), "utf8");
  for (const forbidden of ["firebase-firestore.js","firebase-auth.js","getFirestore(","getAuth(","farmFreshFirestore","farmFreshDB","farmFreshAuth","farmfresh-firebase-ready"]) {
    assert.equal(page.includes(forbidden), false, `unexpected direct Firebase client access: ${forbidden}`);
  }
});


test("session claims require a numeric mobile, exact role, and future integer expiry", () => {
  const now = 1_800_000_000;
  const valid = { sub: "9876543210", role: "customer", exp: now + 60 };
  assert.equal(isValidUserSessionPayload(valid, "customer", now), true);
  assert.equal(isValidUserSessionPayload({ ...valid, exp: now }, "customer", now), false);
  assert.equal(isValidUserSessionPayload({ ...valid, exp: "1800000060" }, "customer", now), false);
  assert.equal(isValidUserSessionPayload({ ...valid, exp: Number.NaN }, "customer", now), false);
  assert.equal(isValidUserSessionPayload({ ...valid, exp: Number.MAX_SAFE_INTEGER + 1 }, "customer", now), false);
  assert.equal(isValidUserSessionPayload({ ...valid, sub: "" }, "customer", now), false);
  assert.equal(isValidUserSessionPayload({ ...valid, sub: "abc1234567" }, "customer", now), false);
  assert.equal(isValidUserSessionPayload({ ...valid, sub: "123456789" }, "customer", now), false);
  assert.equal(isValidUserSessionPayload({ ...valid, role: "farmer" }, "customer", now), false);
  assert.equal(isValidUserSessionPayload(null, "customer", now), false);
  assert.equal(isValidUserSessionPayload([], "customer", now), false);
});


test("CORS preflight permits only configured FarmFresh app origins", async () => {
  const allowed = await worker.default.fetch(new Request("https://test.example/orders", {
    method: "OPTIONS",
    headers: { Origin: "https://farmfresh.pages.dev", "Access-Control-Request-Method": "POST" }
  }), {});
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), "https://farmfresh.pages.dev");
  assert.match(allowed.headers.get("Access-Control-Allow-Methods") || "", /POST/);
  assert.match(allowed.headers.get("Access-Control-Allow-Headers") || "", /Authorization/);

  const denied = await worker.default.fetch(new Request("https://test.example/orders", {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" }
  }), {});
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("Access-Control-Allow-Origin"), null);
});

test("CORS does not treat a Pages lookalike hostname as an allowed origin", async () => {
  for (const origin of [
    "https://farmfresh.pages.dev.evil.example",
    "https://not-farmfresh.pages.dev",
    "http://farmfresh.pages.dev"
  ]) {
    const response = await worker.default.fetch(new Request("https://test.example/orders", {
      method: "OPTIONS", headers: { Origin: origin }
    }), {});
    assert.equal(response.status, 403, origin);
  }
});
