import { replicateShadowPage } from "./shadow-replication.js";

function stableShadowJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableShadowJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stableShadowJson(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
async function compareShadowDocuments({ db, collection, documentIds, readPrimaryDocument }) {
  if (!db || typeof db.prepare !== 'function') throw new Error('D1 shadow binding is unavailable.');
  if (!Array.isArray(documentIds) || documentIds.length < 1 || documentIds.length > 25) throw new Error('Provide between 1 and 25 document IDs.');
  if (new Set(documentIds).size !== documentIds.length || documentIds.some(id => typeof id !== 'string' || !id || id.length > 1500)) throw new Error('Document IDs must be unique, non-empty strings.');
  const mismatches=[]; let matched=0, missingInShadow=0, missingInPrimary=0;
  for (const id of documentIds) {
    const primary=await readPrimaryDocument(id);
    const shadow=await db.prepare('SELECT source_update_time, payload_json FROM firestore_shadow_documents WHERE source_collection=? AND source_document_id=?').bind(collection,id).first();
    if (!primary) { missingInPrimary++; mismatches.push({id,reason:'missing_in_primary'}); continue; }
    if (!shadow) { missingInShadow++; mismatches.push({id,reason:'missing_in_shadow'}); continue; }
    let shadowPayload; try { shadowPayload=stableShadowJson(JSON.parse(shadow.payload_json)); } catch { mismatches.push({id,reason:'invalid_shadow_payload'}); continue; }
    if ((primary.updateTime||null)!==(shadow.source_update_time||null) || stableShadowJson(primary.data)!==shadowPayload) mismatches.push({id,reason:'content_or_version_mismatch'}); else matched++;
  }
  return {success:true,collection,checked:documentIds.length,matched,missingInShadow,missingInPrimary,mismatchCount:mismatches.length,mismatches,readOnly:true,fallbackEligible:false};
}
// FarmFresh Worker — COD remittance and farmer settlement enabled.
const PROJECT_ID = "farmfresh-85d51";
const ALLOWED_ORIGINS = new Set([
  "https://farmfresh.pages.dev",
  "https://farmfresh-partner.pages.dev",
  "https://farmfresh-farmer.pages.dev",
  "https://farmfresh-admin.pages.dev",
  "https://nishii21.github.io"
]);

// Allow only this Farmer app's own Cloudflare Pages preview deployments.
function isAllowedOrigin(origin) {
  try {
    const url = new URL(origin);
    return ALLOWED_ORIGINS.has(origin) ||
      (url.protocol === "https:" &&
       (url.hostname === "farmfresh-farmer.pages.dev" ||
        url.hostname.endsWith(".farmfresh-farmer.pages.dev") ||
       url.hostname === "farmfresh.pages.dev" ||
       url.hostname.endsWith(".farmfresh.pages.dev")));
  } catch {
    return false;
  }
}

function json(data, status = 200, origin = "") {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Pragma": "no-cache",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Vary": "Origin"
    }
  });
}

function b64url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function toFirestore(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") return Number.isInteger(value)
    ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toFirestore) } };
  if (typeof value === "object") {
    const fields = {};
    for (const [key, val] of Object.entries(value)) fields[key] = toFirestore(val);
    return { mapValue: { fields } };
  }
  return { nullValue: null };
}

function fromFirestore(value) {
  if (!value) return null;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(fromFirestore);
  if ("mapValue" in value) return Object.fromEntries(
    Object.entries(value.mapValue.fields || {}).map(([k, v]) => [k, fromFirestore(v)])
  );
  if ("timestampValue" in value) return value.timestampValue;
  return null;
}

// Cloudflare Worker isolates are reused across requests. Cache the short-lived
// Google OAuth token in isolate memory to avoid one token exchange per Firestore call.
// Keep a one-minute safety margin and coalesce concurrent refreshes.
let cachedGoogleAccessToken = "";
let cachedGoogleAccessTokenExpiresAt = 0;
let googleAccessTokenRefresh = null;

export function isGoogleTokenUsable(expiresAt, now = Date.now()) {
  return Number.isFinite(expiresAt) && expiresAt - now > 60_000;
}

async function googleAccessToken(env) {
  if (isGoogleTokenUsable(cachedGoogleAccessTokenExpiresAt) && cachedGoogleAccessToken) {
    return cachedGoogleAccessToken;
  }
  if (googleAccessTokenRefresh) return googleAccessTokenRefresh;

  googleAccessTokenRefresh = (async () => {
    const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claim = b64url(JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600
    }));
    const unsigned = header + "." + claim;
    const pem = account.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
    const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey(
      "pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
    );
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
    const assertion = unsigned + "." + b64url(new Uint8Array(signature));
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion
      })
    });
    const data = await response.json();
    if (!response.ok || !data.access_token) throw new Error("Firebase service authentication failed");
    cachedGoogleAccessToken = data.access_token;
    cachedGoogleAccessTokenExpiresAt = Date.now() + Math.max(0, Number(data.expires_in) || 3600) * 1000;
    return cachedGoogleAccessToken;
  })();

  try {
    return await googleAccessTokenRefresh;
  } finally {
    googleAccessTokenRefresh = null;
  }
}

async function verifyMsg91(accessToken, env) {
  if (!accessToken) throw new Error("OTP verification token missing");
  const response = await fetch("https://api.msg91.com/api/v5/widget/verifyAccessToken", {
    method: "POST",
    headers: { authkey: env.MSG91_AUTHKEY, "Content-Type": "application/json" },
    body: JSON.stringify({ "access-token": accessToken })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.type !== "success" || !data.message) {
    const detail = data.message || data.errors || data.error || "No error details returned";
    const code = data.code ? " (code " + data.code + ")" : "";
    throw new Error("MSG91 token check failed: " + String(detail).slice(0, 140) + code + " [HTTP " + response.status + "]");
  }
  return String(data.message).replace(/\D/g, "");
}

async function createUserSession(mobile, role, env) {
  const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const keyBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(account.private_key));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const payload = b64url(JSON.stringify({ sub: mobile, role, exp: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60 }));
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return payload + "." + b64url(new Uint8Array(signature));
}

export function isValidUserSessionPayload(payload, expectedRole, nowSeconds = Math.floor(Date.now() / 1000)) {
  return Boolean(
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    typeof payload.sub === "string" &&
    /^[0-9]{10,15}$/.test(payload.sub) &&
    payload.role === expectedRole &&
    Number.isSafeInteger(payload.exp) &&
    payload.exp > nowSeconds
  );
}

async function verifyUserSession(token, env, expectedRole) {
  if (!token || typeof token !== "string") throw new Error("Secure session missing. Please login again with OTP.");
  const parts = token.split(".");
  if (parts.length !== 2) throw new Error("Invalid secure session. Please login again.");
  const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const keyBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(account.private_key));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  let payload;
  try {
    payload = JSON.parse(atob(parts[0].replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - parts[0].length % 4) % 4)));
  } catch { throw new Error("Invalid secure session. Please login again."); }
  let signature;
  try {
    signature = Uint8Array.from(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - parts[1].length % 4) % 4)), ch => ch.charCodeAt(0));
  } catch { throw new Error("Invalid secure session. Please login again."); }
  const valid = await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(parts[0]));
  if (!valid || !isValidUserSessionPayload(payload, expectedRole)) {
    throw new Error("Secure session expired or invalid. Please login again.");
  }
  return payload.sub;
}

async function createCustomerSession(mobile, env) {
  return createUserSession(mobile, "customer", env);
}

async function verifyCustomerSession(token, env) {
  return verifyUserSession(token, env, "customer");
}

async function createFarmerSession(mobile, env) {
  return createUserSession(mobile, "farmer", env);
}

async function verifyFarmerSession(token, env) {
  return verifyUserSession(token, env, "farmer");
}

async function createDeliverySession(mobile, env) {
  return createUserSession(mobile, "delivery", env);
}

async function verifyDeliverySession(token, env) {
  return verifyUserSession(token, env, "delivery");
}

// Keep retry policy pure and independently testable. Quota (429/403) and
// application/auth failures are deliberately never retried here.
export function isRetryableFirestoreRead(method, path) {
  const verb = String(method || "GET").toUpperCase();
  return verb === "GET" || (verb === "POST" && path === ":runQuery");
}

export function shouldRetryFirestoreRead(method, path, status) {
  return isRetryableFirestoreRead(method, path) &&
    [500, 502, 503, 504].includes(Number(status));
}

export function classifyWorkerError(error) {
  const message = String(error?.message || error || "Request failed");
  // Quota takes precedence because Google can report RESOURCE_EXHAUSTED with HTTP 403.
  const quotaFailure = /RESOURCE_EXHAUSTED|quota(?:\s+|_)?exceeded|rate.?limit|Firestore HTTP 429/i.test(message);
  const authFailure = /Secure session (?:missing|expired|invalid)|UNAUTHENTICATED|Firestore HTTP 401/i.test(message);
  const permissionFailure = /PERMISSION_DENIED|Firestore HTTP 403/i.test(message);
  const upstreamUnavailable = /Firestore HTTP 5\d\d|fetch failed|failed to fetch|network(?: connection)? (?:error|failed|lost)|connection reset|timed? out|timeout|temporarily unavailable|upstream/i.test(message);
  const status = quotaFailure ? 429 : upstreamUnavailable ? 503 : authFailure ? 401 : permissionFailure ? 403 : 400;
  const category = quotaFailure ? "quota" : upstreamUnavailable ? "upstream_unavailable" : authFailure ? "authentication" : permissionFailure ? "permission" : "application_error";
  return { message, status, category, retryAfter: quotaFailure ? "30" : upstreamUnavailable ? "10" : null };
}

async function firestoreRequest(env, path, method = "GET", body) {
  const token = await googleAccessToken(env);
  const url = "https://firestore.googleapis.com/v1/projects/" +
    PROJECT_ID + "/databases/(default)/documents/" + path;
  const requestOptions = {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  };

  // Reads are safe to retry after transient transport/server failures.
  // Never automatically retry writes: order, COD, and wallet mutations must
  // not be replayed without an operation-level idempotency guarantee.
  // Firestore :runQuery uses POST but is read-only; retry it like GET.
  const retryableRead = isRetryableFirestoreRead(method, path);
  let response;
  let lastNetworkError;
  for (let attempt = 0; attempt < (retryableRead ? 3 : 1); attempt++) {
    try {
      response = await fetch(url, requestOptions);
      if (response.ok || !shouldRetryFirestoreRead(method, path, response.status) || attempt === 2) break;
    } catch (error) {
      lastNetworkError = error;
      if (!retryableRead || attempt === 2) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 250 : 750));
  }
  if (!response && lastNetworkError) throw lastNetworkError;
  const responseText = await response.text();
  let data = {};
  try { data = responseText ? JSON.parse(responseText) : {}; } catch {}
  if (!response.ok) {
    const detail = data.error?.message || responseText || "No response details";
    const code = data.error?.status ? " (" + data.error.status + ")" : "";
    throw new Error("Firestore HTTP " + response.status + code + ": " + String(detail).slice(0, 220));
  }
  return data;
}

async function saveDocument(env, collection, id, data) {
  const fields = {};
  for (const [key, value] of Object.entries(data)) fields[key] = toFirestore(value);
  return firestoreRequest(env, collection + "/" + encodeURIComponent(id), "PATCH", { fields });
}


async function readDocumentWithVersion(env, collection, id) {
  const doc = await firestoreRequest(env, collection + "/" + encodeURIComponent(id));
  return { id, updateTime: doc.updateTime, data: Object.fromEntries(Object.entries(doc.fields || {}).map(([k,v])=>[k,fromFirestore(v)])) };
}
async function saveDocumentIfUnchanged(env, collection, id, data, updateTime) {
  if (!updateTime) throw new Error("Order version missing; retry.");
  const fields = {};
  for (const [key,value] of Object.entries(data)) fields[key]=toFirestore(value);
  return firestoreRequest(env, collection + "/" + encodeURIComponent(id) + "?currentDocument.updateTime=" + encodeURIComponent(updateTime), "PATCH", {fields});
}
async function dispatchNextDeliveryPartner(env, orderId) {
  for (let attempt=0; attempt<4; attempt++) {
    let current;
    try { current=await readDocumentWithVersion(env,"orders",orderId); } catch { return {success:false,reason:"order_not_found"}; }
    const order=current.data;
    if (order.deliveryMobile || ["delivered","cancelled"].includes(order.status) || String(order.sellerStatus || "") !== "packed") return {success:false,reason:order.sellerStatus === "packed" ? "already_assigned_or_closed" : "waiting_for_farmer_to_pack"};
    const tried=Array.isArray(order.deliveryOfferTried)?order.deliveryOfferTried:[];
    const onlineDrivers=(await readCollectionByField(env,"deliveryDrivers","isOnline",true))
      .filter(d=>d.active!==false && d.mobile && d.selfieApprovedDate===new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()) && !tried.includes(d.mobile));
    const codChecks=await Promise.all(onlineDrivers.map(async d=>{
      const cod=await readCollectionByField(env,"codCollections","deliveryMobile",d.mobile);
      return {driver:d,blocked:cod.some(x=>String(x.status||"pending")==="submitted")};
    }));
    const drivers=codChecks.filter(x=>!x.blocked).map(x=>x.driver);
    drivers.sort((a,b)=>String(a.createdAt||"").localeCompare(String(b.createdAt||"")));
    if (!drivers.length) {
      const next={...order,deliveryOfferStatus:"waiting",deliveryOfferMobile:"",deliveryOfferExpiresAt:null,deliveryOfferUpdatedAt:new Date().toISOString()};
      try { await saveDocumentIfUnchanged(env,"orders",orderId,next,current.updateTime); return {success:false,reason:"no_online_partner"}; }
      catch(e) { if (/FAILED_PRECONDITION|precondition/i.test(e.message)) continue; throw e; }
    }
    const driver=drivers[0],now=Date.now(),expiresAt=new Date(now+30000).toISOString();
    const next={...order,deliveryOfferTried:[...tried,driver.mobile],deliveryOfferMobile:driver.mobile,deliveryOfferStatus:"offered",deliveryOfferExpiresAt:expiresAt,deliveryOfferUpdatedAt:new Date(now).toISOString()};
    try { await saveDocumentIfUnchanged(env,"orders",orderId,next,current.updateTime); return {success:true,offeredTo:driver.mobile,expiresAt}; }
    catch(e) { if (/FAILED_PRECONDITION|precondition/i.test(e.message)) continue; throw e; }
  }
  return {success:false,reason:"concurrent_update_retry"};
}

async function readCollectionByField(env, collection, field, value) {
  const result = await firestoreRequest(env, ":runQuery", "POST", {
    structuredQuery: {
      from: [{ collectionId: collection }],
      where: {
        fieldFilter: {
          field: { fieldPath: field },
          op: "EQUAL",
          value: toFirestore(value)
        }
      }
    }
  });
  return (result || []).filter(row => row.document).map(row => ({
    id: row.document.name.split("/").pop(),
    ...Object.fromEntries(Object.entries(row.document.fields || {}).map(([k, v]) => [k, fromFirestore(v)]))
  }));
}

export function assertCollectionReadComplete(pageToken, collection) {
  if (pageToken) {
    throw new Error("Firestore collection " + collection +
      " exceeds the safe 2000-document read limit; refusing to return incomplete results.");
  }
}

async function readCollection(env, collection) {
  const all = [];
  let pageToken = "";
  for (let page = 0; page < 20; page++) {
    const query = "?pageSize=100" + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
    const result = await firestoreRequest(env, collection + query);
    all.push(...(result.documents || []).map(doc => ({
      id: doc.name.split("/").pop(),
      ...Object.fromEntries(Object.entries(doc.fields || {}).map(([k, v]) => [k, fromFirestore(v)]))
    })));
    pageToken = result.nextPageToken || "";
    if (!pageToken) break;
  }
  // Never silently omit older orders or financial ledger records.
  assertCollectionReadComplete(pageToken, collection);
  return all;
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const requestUrl = new URL(request.url);
    if (request.method === "GET" && requestUrl.pathname === "/health" && !origin) {
      return json({ success: true, service: "FarmFresh API" }, 200, "");
    }
    if (request.method === "OPTIONS") {
      if (!isAllowedOrigin(origin)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin"
      }});
    }
    // Apps Script UrlFetchApp is a server-to-server request and sends no Origin header.
    // Permit only the email-ingest POST without Origin; the route still requires the shared secret.
    const normalizedPath = requestUrl.pathname.replace(/\/$/, "");
    const isShadowInternalRoute = ["/internal/shadow/replicate", "/internal/shadow/compare"].includes(normalizedPath) && request.method === "POST";
    // Shadow replication is intentionally server-to-server only. Never expose
    // the replication secret to browser JavaScript or weaken CORS for this route.
    if (isShadowInternalRoute && origin) {
      return json({ success: false, error: "Shadow replication is server-to-server only; do not call it from a browser." }, 403, "");
    }
    const isServerToServerPost = !origin && request.method === "POST" &&
      ["/support/email-ingest", "/internal/shadow/replicate", "/internal/shadow/compare"].includes(normalizedPath);
    if (!isAllowedOrigin(origin) && !isServerToServerPost) {
      return json({ success: false, error: "Origin not allowed" }, 403, origin);
    }
    if (request.method !== "POST" && request.method !== "GET") {
      return json({ success: false, error: "Method not allowed" }, 405, origin);
    }

    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/$/, "") || "/";
      if (path === "/internal/shadow/compare" && request.method === "POST") {
        const supplied = request.headers.get("X-Shadow-Replication-Secret") || "";
        const expected = env.SHADOW_REPLICATION_SECRET || "";
        if (origin || !expected || supplied !== expected) return json({ success: false, error: "Not found" }, 404, "");
        if (!env.SHADOW_DB) return json({ success: false, error: "Shadow database is not configured." }, 503, "");
        const comparisonRequest = await request.clone().json().catch(() => ({}));
        const collection = String(comparisonRequest.collection || "");
        const allowed = new Set(["customers", "deliveryDrivers", "deliveryVerifications", "deliveryWalletTransactions", "farmers", "orders", "products", "deliveryWithdrawals", "codCollections"]);
        if (!allowed.has(collection)) return json({ success: false, error: "Collection is not allowlisted." }, 400, "");
        // Aggregate-only sample mode: choose IDs from the current D1 generation
        // internally and never return/log document IDs or customer payloads.
        let documentIds = comparisonRequest.documentIds;
        const aggregateOnly = comparisonRequest.sample === true;
        let sampleGeneration = null;
        if (aggregateOnly) {
          const state = await env.SHADOW_DB.prepare(
            "SELECT active_generation FROM firestore_shadow_collection_state WHERE source_collection=?"
          ).bind(collection).first();
          sampleGeneration = Number(state?.active_generation || 0);
          if (!sampleGeneration) return json({ success: false, error: "No completed shadow generation exists for this collection." }, 409, "");
          const sample = await env.SHADOW_DB.prepare(
            "SELECT source_document_id FROM firestore_shadow_documents WHERE source_collection=? AND last_seen_generation=? ORDER BY source_document_id LIMIT 25"
          ).bind(collection, sampleGeneration).all();
          documentIds = (sample?.results || []).map(row => row.source_document_id);
          if (!documentIds.length) return json({ success: false, error: "No shadow documents are available for comparison." }, 409, "");
        }
        const result = await compareShadowDocuments({
          db: env.SHADOW_DB, collection, documentIds,
          readPrimaryDocument: async id => {
            try {
              const doc = await firestoreRequest(env, collection + "/" + encodeURIComponent(id), "GET");
              return {updateTime: doc.updateTime || null, data: Object.fromEntries(Object.entries(doc.fields || {}).map(([key, value]) => [key, fromFirestore(value)]))};
            } catch (error) {
              if (error?.status === 404 || error?.code === 404) return null;
              throw error;
            }
          }
        });
        if (aggregateOnly) {
          const reasons = {};
          for (const mismatch of result.mismatches || []) reasons[mismatch.reason] = (reasons[mismatch.reason] || 0) + 1;
          return json({
            success: result.success, collection, generation: sampleGeneration,
            checked: result.checked, matched: result.matched,
            missingInShadow: result.missingInShadow,
            missingInPrimary: result.missingInPrimary,
            mismatchCount: result.mismatchCount, mismatchReasons: reasons,
            readOnly: true, fallbackEligible: false
          }, 200, "");
        }
        return json(result, 200, "");
      }
      if (path === "/internal/shadow/replicate" && request.method === "POST") {
        const supplied = request.headers.get("X-Shadow-Replication-Secret") || "";
        const expected = env.SHADOW_REPLICATION_SECRET || "";
        if (origin || !expected || supplied !== expected) return json({ success: false, error: "Not found" }, 404, "");
        if (!env.SHADOW_DB) return json({ success: false, error: "Shadow database is not configured." }, 503, "");
        const replicationRequest = await request.clone().json().catch(() => ({}));
        const collection = String(replicationRequest.collection || "");
        const allowed = new Set(["customers", "deliveryDrivers", "deliveryVerifications", "deliveryWalletTransactions", "farmers", "orders", "products", "deliveryWithdrawals", "codCollections"]);
        if (!allowed.has(collection)) return json({ success: false, error: "Collection is not allowlisted." }, 400, "");
        const result = await replicateShadowPage({
          db: env.SHADOW_DB, collection,
          listPage: async (pageToken, pageSize) => {
            const query = "?pageSize=" + pageSize + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
            return firestoreRequest(env, collection + query, "GET");
          },
          decodeDocument: doc => ({
            id: String(doc.name || "").split("/").pop(),
            updateTime: doc.updateTime || null,
            data: Object.fromEntries(Object.entries(doc.fields || {}).map(([key, value]) => [key, fromFirestore(value)]))
          })
        });
        return json(result, 200, "");
      }
      if (request.method === "GET" && path === "/health") {
        return json({ success: true, service: "FarmFresh API" }, 200, origin);
      }

      const body = request.method === "POST" && !["/delivery/verification-photo","/delivery/cod-remittance-photo"].includes(requestUrl.pathname) ? await request.json() : {};

      // Multilingual voice-command normalization. AI only interprets speech; it never places orders.
      if (path === "/assistant/interpret" && request.method === "POST") {
        const speech = String(body.text || "").trim().slice(0, 500);
        if (!speech) return json({ success: false, error: "Voice text is empty." }, 400, origin);
        if (!env.AI || typeof env.AI.run !== "function") {
          return json({ success: false, fallback: true, error: "AI binding is unavailable." }, 503, origin);
        }
        const language = String(body.language || "auto").slice(0, 20);
        const pendingOrder = body.pendingOrder === true;
        const productNames = Array.isArray(body.products)
          ? body.products.slice(0, 80).map(x => String(x).slice(0, 80)).join(", ")
          : "";
        const prompt = [
          "You are the natural-language understanding brain for FarmFresh, a multilingual grocery shopping assistant. Interpret the user's complete meaning like a helpful human assistant, not like a keyword matcher.",
          "Understand everyday conversational Telugu script, Telugu typed in English letters, English, Hindi, and mixed-language sentences. Handle spelling variations, informal speech, polite requests, indirect questions, context, synonyms, and different sentence structures.",
          "Return ONLY valid JSON in this exact shape: {\"command\":\"...\"}. No markdown, no explanation, no extra keys.",
          "Allowed commands: open home; open shop; open cart; my orders; open delivery address; open map; use current location; open profile; open farmer dashboard; open help; open menu; close menu; open search; scroll up; scroll down; refresh products; refresh orders; clear cart; increase quantity; decrease quantity; change language Telugu; change language English; change language Hindi; show <product> products; add <product> to cart; order <product>; price of <product>; show <category> products; yes; cancel; unknown.",
          "Decide what the user WANTS DONE, not which exact words they used. A question such as 'what do I need for...', 'can you get me...', 'I am planning to cook...', 'anything available for...', or 'show me things related to...' is a product-discovery request when it refers to shopping or food.",
          "Use the supplied real product list as the ONLY source of available products. Match the user's purpose to the closest available items. If several items from one category fit, show that category. If the purpose needs multiple categories, choose the most useful available category first. Never claim unavailable ingredients are available and never invent products.",
          "Examples of equivalent milk intent: Milk products chupinchu; paalu kavali; naaku dairy items kaavali; show me milk; doodh dikhao; పాల పదార్థాలు చూపించు; నాకు పాలు ఇస్తావా. Return show Milk & Dairy products.",
          "Examples of equivalent vegetable intent: ఏమైనా కూరగాయలు ఉన్నాయా; fresh veggies kavali; sabzi dikhao; కూర వండుకోవాలి. When the real list contains vegetables, return show Vegetables products.",
          "Examples: ఏ పండ్లు ఉన్నాయి / fruit items chupinchu => show Fruits products. గుడ్లు కావాలి / anda dikhao => show Eggs & Poultry products. చేపలు ఉన్నాయా / fish chupinchu => show Fish & Seafood products. బియ్యం కావాలి / rice items => show Grains & Pulses products.",
          "Purpose examples: 'టీ చేసుకోవడానికి ఏం కావాలి', 'I want to make tea', 'chai banani hai' => select the closest actually available tea-related product category from the real list (for example Milk & Dairy if milk exists; do not invent tea powder or sugar). 'కూర వండాలి', 'need vegetables for curry', 'sabzi banana hai' => show Vegetables products if available. 'breakfast ki kuch chahiye' => choose the closest available food category from the real list.",
          "For named product requests, return show <product> products using the exact product name or a matching category. For add/order/price requests, preserve the user's requested action and product. Do not turn a general discovery request into an order.",
          "For navigation and app-control requests, map the meaning to the closest allowed navigation command.",
          "Understand intent through synonyms and natural variations, not exact trigger phrases. Examples: 'show me what you have', 'emaina unnaya', 'em em dorukutayi', 'naaku kavalsinavi chupinchu', 'konchem manchi vegetables ivvu', 'intlo curry cheyyali', 'what can I cook today', 'ghar ke liye sabzi chahiye', 'daily use items kavali', 'fresh ga unnavi chupinchu'. Use context and the real product list to select the closest relevant products or category.",
          "Category vocabulary: vegetables/veg/veggies/greens/kooralu/kooragayalu/kura/sabzi; fruits/pandlu/pallu/phal; milk/dairy/paalu/palu/doodh; eggs/egg/chicken/poultry/gudlu/kodi gudlu/anda; fish/seafood/chepalu/meen/machhli; rice/grains/pulses/biyyam/ biyyam/pappulu/dal/chawal. Map only to categories that actually exist in the supplied product list.",
          "When a user asks for all products, what's available, today's items, fresh items, or products in general, return show <category> products for the broadest useful category supported by the real list; if no category can be inferred, return open shop. When a user asks a purpose such as cooking, breakfast, tea, snacks, or dinner, select only relevant available products and do not invent missing ingredients.",
          "Treat polite and indirect requests as commands when the intent is clear: 'can you show', 'would you get', 'I need', 'I am looking for', 'is there any', 'emaina kavala', 'konchem chupistava', 'ivvagalava'. Do not require the user to say a fixed wake phrase or exact command.",
          "Never reject a sensible request only because its wording is new or absent from examples. Infer from the whole sentence and context. Use unknown only if the meaning is genuinely unclear or unrelated to FarmFresh.",
          "Never invent a product, price, quantity, or seller. Only output yes when the speech clearly confirms a pending order and pendingOrder is true. Only output cancel for cancelling a pending, not-yet-placed order.",
          "Never place an order or perform an action. This endpoint only interprets speech; the website handles actions and asks for explicit order confirmation.",
          "Actual products currently available: " + productNames,
          "Selected speech language: " + language + ". Pending order confirmation is active: " + String(pendingOrder) + ".",
          "User's exact speech: " + speech
        ].join("\n");
        let aiResult;
        try {
          aiResult = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
            prompt, max_tokens: 180, temperature: 0.1
          });
        } catch (aiError) {
          return json({ success: false, fallback: true, error: "AI temporarily unavailable. Use basic voice commands." }, 503, origin);
        }
        const raw = String(aiResult?.response || aiResult?.output_text || "").trim();
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        let command = "";
        if (jsonMatch) {
          try { command = String(JSON.parse(jsonMatch[0]).command || "").trim(); } catch {}
        }
        const allowed = /^(open home|open shop|open cart|my orders|open delivery address|open map|use current location|open profile|open farmer dashboard|open help|open menu|close menu|open search|scroll up|scroll down|refresh products|refresh orders|clear cart|increase quantity|decrease quantity|change language (telugu|english|hindi)|show .{1,100} products|add .{1,100} to cart|order .{1,100}|price of .{1,100}|yes|cancel|unknown)$/i;
        if (!allowed.test(command)) {
          return json({ success: false, fallback: true, error: "AI returned an unsupported command." }, 422, origin);
        }
        if (!command || command.length > 250) {
          return json({ success: false, fallback: true, error: "AI could not interpret this request." }, 422, origin);
        }
        return json({ success: true, command }, 200, origin);
      }


      // Multilingual AI support chat for all FarmFresh apps.
      if (path === "/support/chat" && request.method === "POST") {
        const message = String(body.message || "").trim().slice(0, 1200);
        const role = String(body.role || "Customer").slice(0, 40);
        if (!message) return json({ success:false, error:"Please describe your issue." },400,origin);
        if (!env.AI || typeof env.AI.run !== "function") return json({ success:false, error:"AI Support unavailable. Email farmfreshcontactsupport@gmail.com." },503,origin);
        const prompt = [
          "You are FarmFresh support for the "+role+" app. Reply in the same language as the user: Telugu script, Telugu typed in English letters, English, Hindi, or mixed language.",
          "Understand the problem, be kind, concise, and give safe step-by-step troubleshooting. Ask one focused question if essential.",
          "You cannot inspect accounts, orders, payments, maps, emails, or databases and cannot perform actions. Never claim you have changed or fixed anything.",
          "Never ask for OTPs, passwords, admin keys, card details, or full bank details. Do not promise refunds, payment reversals, cancellations, account changes, or delivery reassignment.",
          "For payment/refund, security, suspected fraud, personal-data, urgent, uncertain, or unresolved issues set escalate=true and say a human support agent must review it.",
          "For ordinary issues provide troubleshooting only. If it does not work, ask the user to email farmfreshcontactsupport@gmail.com with details and screenshot.",
          "Return only JSON with keys reply and escalate, where escalate is boolean.",
          "Customer message: "+message
        ].join("\n");
        try {
          let result;
          try {
            result = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { messages:[{role:"user",content:prompt}], max_tokens:360, temperature:0.2 });
          } catch (primaryError) {
            console.warn("FarmFresh primary support model failed; trying fallback:", primaryError?.message || primaryError);
            result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", { messages:[{role:"user",content:prompt}], max_tokens:360, temperature:0.2 });
          }
          const extractText = (value, depth = 0) => {
            if (depth > 7 || value == null) return "";
            if (typeof value === "string") return value.trim();
            if (typeof value === "number" || typeof value === "boolean") return String(value);
            if (Array.isArray(value)) {
              for (const item of value) { const found = extractText(item, depth + 1); if (found) return found; }
              return "";
            }
            if (typeof value === "object") {
              for (const key of ["response","output_text","text","content","reply","message","answer","result","data","choices"]) {
                if (value[key] !== undefined) { const found = extractText(value[key], depth + 1); if (found) return found; }
              }
              return "";
            }
            return "";
          };
          const raw = extractText(result);
          if (!raw) throw new Error("Empty AI response");
          const start = raw.indexOf("{"); const end = raw.lastIndexOf("}");
          let parsed = {};
          if (start >= 0 && end > start) {
            try { parsed = JSON.parse(raw.slice(start,end+1)); } catch {}
          }
          const reply = (extractText(parsed.reply) || raw.replace(/^\x60{3}[^\n]*\n?|\n?\x60{3}$/g, "").trim()).slice(0,1800);
          if (!reply || reply === "[object Object]") throw new Error("AI response was not readable text");
          return json({success:true,reply,escalate:parsed.escalate===true},200,origin);
        } catch (e) {
          console.warn("FarmFresh support AI unavailable:",e?.message || e);
          return json({success:false,error:"AI service is temporarily unavailable. Please retry shortly or email farmfreshcontactsupport@gmail.com."},503,origin);
        }
      }
      // MSG91 OTP Widget proxy: keep the account authkey on the Worker, never in the browser.
      if (path === "/otp/send" && request.method === "POST") {
        const mobile = String(body.mobile || "").replace(/\D/g, "");
        if (!/^[6-9]\d{9}$/.test(mobile)) {
          return json({ success: false, error: "Enter a valid 10 digit Indian mobile number." }, 400, origin);
        }
        if (!env.MSG91_AUTHKEY) return json({ success: false, error: "MSG91 server key is not configured." }, 500, origin);
        const upstream = await fetch("https://control.msg91.com/api/v5/widget/sendOtp", {
          method: "POST",
          headers: { authkey: env.MSG91_AUTHKEY, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ widgetId: "366c6665326d303435363634", identifier: "91" + mobile })
        });
        const data = await upstream.json().catch(() => ({}));
        if (!upstream.ok || data.type !== "success" || !data.message) {
          return json({ success: false, error: data.message || data.error || data.errors || "MSG91 could not send OTP.", details: data }, 502, origin);
        }
        return json({ success: true, message: data.message }, 200, origin);
      }

      if (path === "/otp/verify" && request.method === "POST") {
        const mobile = String(body.mobile || "").replace(/\D/g, "");
        const otp = String(body.otp || "").trim();
        const reqId = String(body.reqId || "").trim();
        if (!/^[6-9]\d{9}$/.test(mobile) || !/^\d{4,9}$/.test(otp) || !reqId) {
          return json({ success: false, error: "Enter the mobile number and valid OTP." }, 400, origin);
        }
        if (!env.MSG91_AUTHKEY) return json({ success: false, error: "MSG91 server key is not configured." }, 500, origin);
        const upstream = await fetch("https://control.msg91.com/api/v5/widget/verifyOtp", {
          method: "POST",
          headers: { authkey: env.MSG91_AUTHKEY, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ widgetId: "366c6665326d303435363634", reqId, otp })
        });
        const data = await upstream.json().catch(() => ({}));
        if (!upstream.ok || data.type !== "success" || !data.message) {
          return json({ success: false, error: data.message || data.error || data.errors || "OTP verification failed.", details: data }, 400, origin);
        }
        return json({ success: true, accessToken: data.message }, 200, origin);
      }

      if (path === "/otp/retry" && request.method === "POST") {
        const reqId = String(body.reqId || "").trim();
        if (!reqId) return json({ success: false, error: "Send OTP first." }, 400, origin);
        if (!env.MSG91_AUTHKEY) return json({ success: false, error: "MSG91 server key is not configured." }, 500, origin);
        const upstream = await fetch("https://control.msg91.com/api/v5/widget/retryOtp", {
          method: "POST",
          headers: { authkey: env.MSG91_AUTHKEY, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ widgetId: "366c6665326d303435363634", reqId })
        });
        const data = await upstream.json().catch(() => ({}));
        if (!upstream.ok || data.type !== "success") {
          return json({ success: false, error: data.message || data.error || data.errors || "Could not resend OTP.", details: data }, 400, origin);
        }
        return json({ success: true, message: data.message || "OTP resent." }, 200, origin);
      }

      if (path === "/delivery/session" && request.method === "POST") {
        const mobile = await verifyMsg91(body.accessToken, env);
        const driverDoc = await firestoreRequest(env, "deliveryDrivers/" + encodeURIComponent(mobile)).catch(() => null);
        const sessionToken = await createDeliverySession(mobile, env);
        if (!driverDoc?.fields?.name?.stringValue) {
          return json({ success: true, registered: false, mobile, sessionToken }, 200, origin);
        }
        return json({ success: true, registered: true, driver: {
          name: driverDoc.fields.name.stringValue,
          mobile,
          vehicleType: driverDoc.fields.vehicleType?.stringValue || "",
          vehicleNumber: driverDoc.fields.vehicleNumber?.stringValue || ""
        }, sessionToken }, 200, origin);
      }

      if (path === "/farmer/session" && request.method === "POST") {
        const verifiedMobile = await verifyMsg91(body.accessToken, env);
        const digits = String(verifiedMobile || "").replace(/\D/g, "");
        const last10 = digits.slice(-10);
        // Older farmer profiles may have been saved with or without India's 91 prefix.
        // Try the verified value first, then compatible document-ID formats.
        const candidates = [...new Set([digits, last10, last10 ? "91" + last10 : ""])].filter(Boolean);
        let farmerDoc = null;
        let farmerMobile = "";
        for (const candidate of candidates) {
          try {
            const found = await firestoreRequest(env, "farmers/" + encodeURIComponent(candidate));
            if (found?.fields?.name?.stringValue) {
              farmerDoc = found;
              farmerMobile = candidate;
              break;
            }
          } catch (error) {
            // Only continue on a missing document. Surface Firebase/auth/network errors.
            if (!/NOT_FOUND|not found/i.test(String(error?.message || error))) throw error;
          }
        }
        if (!farmerDoc) {
          return json({ success: false, registered: false, error: "Farmer account not found for this mobile number. Please check the registered number or contact support." }, 404, origin);
        }
        const farmer = Object.fromEntries(Object.entries(farmerDoc.fields || {}).map(([k,v]) => [k,fromFirestore(v)]));
        // Use the actual Firestore document ID for all future farmer API requests.
        farmer.mobile = farmer.mobile || farmerMobile;
        const sessionToken = await createFarmerSession(farmerMobile, env);
        return json({ success: true, registered: true, mobile: farmerMobile, farmer, sessionToken }, 200, origin);
      }

      if (path === "/" || path === "/register") {
        const bearer = request.headers.get("Authorization") || "";
        const deliveryMatch = bearer.match(/^Bearer\s+(.+)$/i);
        const mobile = body.role === "delivery"
          ? await verifyDeliverySession(deliveryMatch?.[1], env)
          : await verifyMsg91(body.accessToken, env);
        if (body.role === "farmer") {
          if (!body.name || !body.address || !body.farmName) {
            return json({ success: false, error: "Farmer details are incomplete" }, 400, origin);
          }
          await saveDocument(env, "farmers", mobile, {
            name: body.name, mobile, farmName: body.farmName,
            address: body.address, category: body.category || "",
            role: "farmer", createdAt: new Date().toISOString()
          });
          const sessionToken = await createFarmerSession(mobile, env);
          return json({ success: true, mobile, role: "farmer", sessionToken }, 200, origin);
        }
        if (body.role === "delivery") {
          if (!body.name) return json({ success: false, error: "Delivery partner name is required" }, 400, origin);
          await saveDocument(env, "deliveryDrivers", mobile, {
            name: String(body.name).slice(0, 80), mobile,
            vehicleType: String(body.vehicleType || "Bike").slice(0, 40),
            vehicleNumber: String(body.vehicleNumber || "").slice(0, 30),
            active: true, createdAt: new Date().toISOString()
          });
          const sessionToken = await createDeliverySession(mobile, env);
          return json({ success: true, mobile, role: "delivery", sessionToken }, 200, origin);
        }
        if (!body.name || !body.address) {
          return json({ success: false, error: "Customer name and address are required" }, 400, origin);
        }
        await saveDocument(env, "customers", mobile, {
          name: body.name, mobile, address: body.address,
          role: "customer", createdAt: new Date().toISOString()
        });
        const sessionToken = await createUserSession(mobile, "customer", env);
        return json({ success: true, mobile, role: "customer", sessionToken }, 200, origin);
      }

      if (path === "/products" && request.method === "GET") {
        const products = (await readCollection(env, "products")).filter(product => product.status !== "deleted");
        return json({ success: true, products }, 200, origin);
      }

      if (path === "/products" && request.method === "POST") {
        const mobile = await verifyFarmerSession(body.sessionToken, env);
        const farmer = await firestoreRequest(env, "farmers/" + encodeURIComponent(mobile));
        if (!farmer.fields?.name?.stringValue) return json({ success: false, error: "Farmer registration required" }, 403, origin);
        const incoming = body.product || {};
        const name = String(incoming.name || "").trim();
        const stockAdd = Number(incoming.stockQuantity ?? incoming.availableStock ?? 0);
        const stockUnit = String(incoming.stockUnit || incoming.unit || "kg").trim().toLowerCase();
        if (!name || !Number.isFinite(stockAdd) || stockAdd < 0 || stockAdd > 100000000) return json({success:false,error:"Enter a valid product name and available stock."},400,origin);
        const farmerData=Object.fromEntries(Object.entries(farmer.fields||{}).map(([k,v])=>[k,fromFirestore(v)]));
        const photo = incoming.image;
        if (photo && (typeof photo !== "string" || photo.length > 600000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(photo))) {
          return json({ success: false, error: "Please select a supported product photo." }, 400, origin);
        }
        const catalog = await readCollectionByField(env, "products", "farmerMobile", mobile);
        const normalized = value => String(value || "").trim().toLocaleLowerCase().replace(/\s+/g," ");
        const existing = catalog.find(p => normalized(p.name) === normalized(name));
        const now = new Date().toISOString();
        if (existing) {
          const currentStock = Number(existing.stockQuantity ?? existing.availableStock ?? 0);
          const updated = {...existing,...incoming,
            image: photo || existing.image || "",
            stockQuantity: currentStock + stockAdd, availableStock: currentStock + stockAdd, stockUnit,
            qty: incoming.qty || existing.qty,
            farmerMobile:mobile,farmerName:farmerData.name||body.farmerName||"",
            shopName:farmerData.farmName||farmerData.name||"FarmFresh Shop",
            shopAddress:farmerData.address||"",storeLocation:farmerData.storeLocation||null,
            updatedAt:now,status:"active"};
          await saveDocument(env,"products",existing.id,updated);
          return json({success:true,id:existing.id,updated:true,product:{id:existing.id,...updated}},200,origin);
        }
        if (typeof photo !== "string" || !photo) return json({success:false,error:"For a new product, please select a photo from Camera or Gallery."},400,origin);
        const id = crypto.randomUUID();
        const product = {...incoming,stockQuantity:stockAdd,availableStock:stockAdd,stockUnit,
          farmerMobile: mobile, farmerName: farmerData.name||body.farmerName||"",
          shopName:farmerData.farmName||farmerData.name||"FarmFresh Shop",
          shopAddress:farmerData.address||"",storeLocation:farmerData.storeLocation||null,
          createdAt:now,status:"active"};
        await saveDocument(env,"products",id,product);
        return json({success:true,id,updated:false,product:{id,...product}},200,origin);
      }

      if(path==="/seller/settlements" && request.method==="GET"){
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const farmerMobile=await verifyFarmerSession(token,env);
        const orders=(await readCollectionByField(env,"orders","farmerMobile",farmerMobile)).filter(o=>String(o.status||"").toLowerCase()==="delivered");
        const settlements=await readCollection(env,"farmerSettlements");
        const rows=orders.map(o=>{const record=settlements.find(x=>x.orderId===o.id);return {orderId:o.id,amount:Math.max(0,(Number(o.productTotal??o.total)||0)-(Number(o.platformFee)||0)),deliveredAt:o.deliveredAt||null,status:record?.status||"pending",paidAt:record?.paidAt||null,reference:record?.reference||""};}).sort((a,b)=>String(b.deliveredAt||"").localeCompare(String(a.deliveredAt||"")));
        return json({success:true,orders:rows,total:rows.reduce((n,x)=>n+x.amount,0),pending:rows.filter(x=>x.status!=="paid").reduce((n,x)=>n+x.amount,0),paid:rows.filter(x=>x.status==="paid").reduce((n,x)=>n+x.amount,0)},200,origin);
      }
      if (path === "/seller/profile" && request.method === "GET") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const farmerMobile=await verifyFarmerSession(token,env);
        const doc=await firestoreRequest(env,"farmers/"+encodeURIComponent(farmerMobile));
        const farmer=Object.fromEntries(Object.entries(doc.fields||{}).map(([k,v])=>[k,fromFirestore(v)]));
        return json({success:true,farmer:{...farmer,mobile:farmer.mobile||farmerMobile}},200,origin);
      }
      if (path === "/seller/profile" && request.method === "POST") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const farmerMobile=await verifyFarmerSession(token,env);
        const name=String(body.name||"").trim(),farmName=String(body.farmName||"").trim(),address=String(body.address||"").trim(),category=String(body.category||"").trim();
        if(!name||!farmName||!address||!category) return json({success:false,error:"Enter farmer name, shop name, complete address and category."},400,origin);
        if(name.length>100||farmName.length>120||address.length>600||category.length>120) return json({success:false,error:"One or more profile fields are too long."},400,origin);
        const current=await firestoreRequest(env,"farmers/"+encodeURIComponent(farmerMobile));
        const farmer=Object.fromEntries(Object.entries(current.fields||{}).map(([k,v])=>[k,fromFirestore(v)]));
        const updated={...farmer,name,farmName,address,category,mobile:farmer.mobile||farmerMobile,profileUpdatedAt:new Date().toISOString()};
        if(updated.storeLocation) updated.storeLocation={...updated.storeLocation,storeName:farmName,address:updated.storeLocation.address||address};
        await saveDocument(env,"farmers",farmerMobile,updated);
        return json({success:true,farmer:updated},200,origin);
      }

      if (path === "/seller/store-location" && request.method === "GET") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const farmerMobile=await verifyFarmerSession(token,env);
        const doc=await firestoreRequest(env,"farmers/"+encodeURIComponent(farmerMobile)).catch(()=>null);
        const farmer=doc?.fields?Object.fromEntries(Object.entries(doc.fields).map(([k,v])=>[k,fromFirestore(v)])):{};
        const storeLocation=farmer.storeLocation?{...farmer.storeLocation,storeName:farmer.farmName||farmer.name||"FarmFresh Shop",address:farmer.storeLocation.address||farmer.address||""}:null;
        return json({success:true,storeLocation,shopName:farmer.farmName||farmer.name||"",address:farmer.address||""},200,origin);
      }
      if (path === "/seller/store-location" && request.method === "POST") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const farmerMobile=await verifyFarmerSession(token,env);
        const latitude=Number(body.latitude),longitude=Number(body.longitude);
        if(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180)
          return json({success:false,error:"Select a valid Farm / Shop map location."},400,origin);
        const current=await firestoreRequest(env,"farmers/"+encodeURIComponent(farmerMobile));
        const farmer=Object.fromEntries(Object.entries(current.fields||{}).map(([k,v])=>[k,fromFirestore(v)]));
        const address=String(body.address||"").trim();
        if(!address) return json({success:false,error:"Enter the complete shop address before saving the map location."},400,origin);
        const storeLocation={latitude,longitude,address:address.slice(0,600),storeName:farmer.farmName||farmer.name||"FarmFresh Shop",updatedAt:new Date().toISOString()};
        await saveDocument(env,"farmers",farmerMobile,{...farmer,storeLocation});
        return json({success:true,storeLocation,shopName:farmer.farmName||farmer.name||"FarmFresh Shop"},200,origin);
      }

      if (path === "/seller/products/update" && request.method === "POST") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"") || body.sessionToken;
        const farmerMobile=await verifyFarmerSession(token,env);
        const productId=String(body.productId||"").trim();
        if(!productId) return json({success:false,error:"Product ID is required."},400,origin);
        const doc=await firestoreRequest(env,"products/"+encodeURIComponent(productId)).catch(()=>null);
        if(!doc?.fields) return json({success:false,error:"Product not found."},404,origin);
        const current=Object.fromEntries(Object.entries(doc.fields).map(([k,v])=>[k,fromFirestore(v)]));
        if(current.farmerMobile!==farmerMobile) return json({success:false,error:"You can only edit your own products."},403,origin);
        const incoming=body.product||{};
        const updated={...current};
        if(incoming.image!==undefined){
          if(typeof incoming.image!=="string"||incoming.image.length>600000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(incoming.image))
            return json({success:false,error:"Please select a supported product photo."},400,origin);
          updated.image=incoming.image;
        }
        if(Object.keys(incoming).some(k=>k!=="image")){
          const name=String(incoming.name||"").trim(),price=Number(incoming.price),qty=String(incoming.qty||"").trim(),stock=Number(incoming.stockQuantity??incoming.availableStock),unit=String(incoming.stockUnit||"kg").trim().toLowerCase(),village=String(incoming.village||"").trim();
          if(!name||name.length>120||!Number.isFinite(price)||price<1||!qty||!village||!Number.isFinite(stock)||stock<0||stock>100000000)
            return json({success:false,error:"Enter valid product name, price, unit and stock."},400,origin);
          Object.assign(updated,{name,price,qty,stockQuantity:stock,availableStock:stock,stockUnit:unit,village,category:String(incoming.category||current.category||"Other"),details:String(incoming.details||""),status:"active"});
        }
        updated.updatedAt=new Date().toISOString();
        await saveDocument(env,"products",productId,updated);
        return json({success:true,product:{id:productId,...updated}},200,origin);
      }
      if (path === "/seller/products/delete" && request.method === "POST") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"") || body.sessionToken;
        const farmerMobile=await verifyFarmerSession(token,env);
        const productId=String(body.productId||"").trim();
        if(!productId) return json({success:false,error:"Product ID is required."},400,origin);
        const doc=await firestoreRequest(env,"products/"+encodeURIComponent(productId)).catch(()=>null);
        if(!doc?.fields) return json({success:false,error:"Product not found."},404,origin);
        const current=Object.fromEntries(Object.entries(doc.fields).map(([k,v])=>[k,fromFirestore(v)]));
        if(current.farmerMobile!==farmerMobile) return json({success:false,error:"You can only delete your own products."},403,origin);
        const updated={...current,status:"deleted",deletedAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
        await saveDocument(env,"products",productId,updated);
        return json({success:true,deleted:true,productId},200,origin);
      }
      if (path === "/seller/products" && request.method === "GET") {
        const farmerToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "") || body.sessionToken;
        const farmerMobile = await verifyFarmerSession(farmerToken, env);
        const farmerProducts = (await readCollectionByField(env, "products", "farmerMobile", farmerMobile))
          .filter(product => product.status !== "deleted");
        return json({ success: true, products: farmerProducts }, 200, origin);
      }

      if (path === "/seller/orders/cancel-decision" && request.method === "POST") {
        const farmerToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "") || body.sessionToken;
        const farmerMobile = await verifyFarmerSession(farmerToken, env);
        const orderId = String(body.orderId || "").trim();
        const decision = String(body.decision || "").toLowerCase();
        if (!orderId || !["accept","reject"].includes(decision)) return json({success:false,error:"Order ID and valid decision are required."},400,origin);
        const current = await readDocumentWithVersion(env,"orders",orderId);
        if (!current?.data) return json({success:false,error:"Order not found."},404,origin);
        const order = current.data;
        if (String(order.farmerMobile || "") !== String(farmerMobile)) return json({success:false,error:"This order is not assigned to your shop."},403,origin);
        if (order.cancellationRequest?.status !== "pending") return json({success:false,error:"No pending cancellation request for this order."},409,origin);
        const now = new Date().toISOString();
        if (decision === "accept") {
          const adminInitiated = String(order.cancellationRequest?.source||"") === "admin";
          if ((adminInitiated && (order.deliveryMobile || order.pickupConfirmedAt || String(order.status||"").toLowerCase()==="out_for_delivery")) || (!adminInitiated && (["packed","out_for_delivery","delivered","cancelled"].includes(String(order.status||"").toLowerCase()) || order.packedAt || order.deliveryMobile || order.pickupConfirmedAt))) {
            return json({success:false,error:"This order has already moved to packing or delivery. Please reject the cancellation request and contact the customer."},409,origin);
          }
          for (const item of (Array.isArray(order.items)?order.items:[])) {
            if (!item.productId) continue;
            const productDoc = await firestoreRequest(env,"products/"+encodeURIComponent(item.productId)).catch(()=>null);
            if (!productDoc?.fields) continue;
            const product = Object.fromEntries(Object.entries(productDoc.fields).map(([k,v])=>[k,fromFirestore(v)]));
            const stock = Number(product.stockQuantity ?? product.availableStock);
            const qty = Number(item.quantity || 1);
            if (Number.isFinite(stock) && Number.isFinite(qty) && qty > 0) await saveDocument(env,"products",item.productId,{...product,stockQuantity:stock+qty,availableStock:stock+qty,updatedAt:now});
          }
        }
        const cancellationRequest = {...order.cancellationRequest,status:decision==="accept"?"accepted":"rejected",reviewedAt:now,reviewedBy:farmerMobile};
        await saveDocument(env,"orders",orderId,{...order,cancellationRequest,...(decision==="accept"?{status:"cancelled",sellerStatus:"cancelled",cancelledAt:now}:{}),updatedAt:now});
        return json({success:true,orderId,status:cancellationRequest.status,orderStatus:decision==="accept"?"cancelled":order.status},200,origin);
      }

      if (path === "/seller/orders" && request.method === "GET") {
        const farmerToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "") || body.sessionToken;
        const farmerMobile = await verifyFarmerSession(farmerToken, env);

        // Query only this farmer's orders and products instead of downloading
        // every order/product document in the project on each refresh.
        const [sellerOrders, farmerProducts, farmerDoc] = await Promise.all([
          readCollectionByField(env, "orders", "farmerMobile", farmerMobile),
          readCollectionByField(env, "products", "farmerMobile", farmerMobile),
          firestoreRequest(env, "farmers/" + encodeURIComponent(farmerMobile)).catch(() => null)
        ]);
        const farmerProductIds = new Set(farmerProducts.map(product => product.id));
        const savedStoreLocation = farmerDoc?.fields?.storeLocation
          ? fromFirestore(farmerDoc.fields.storeLocation) : null;
        const farmerData = farmerDoc?.fields
          ? Object.fromEntries(Object.entries(farmerDoc.fields).map(([k, v]) => [k, fromFirestore(v)]))
          : {};
        const filteredOrders = sellerOrders.filter(order =>
          order.cancellationRequest?.status === "pending" ||
          (Array.isArray(order.items) && order.items.some(item => item.productId && farmerProductIds.has(item.productId)))
        ).map(order => {
          const enrichedOrder = { ...order, farmerMobile };
          enrichedOrder.shopName = farmerData.farmName || farmerData.name || "FarmFresh Shop";
          enrichedOrder.shopAddress = farmerData.address || "";
          if (!enrichedOrder.storeLocation && savedStoreLocation) {
            enrichedOrder.storeLocation = { ...savedStoreLocation, storeName: enrichedOrder.shopName, address: enrichedOrder.shopAddress };
          }
          return enrichedOrder;
        });
        filteredOrders.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
        return json({ success: true, orders: filteredOrders }, 200, origin);
      }

      if (path === "/delivery/profile" && request.method === "POST") {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const mobile = await verifyDeliverySession(token, env);
        const current = await firestoreRequest(env, "deliveryDrivers/" + encodeURIComponent(mobile)).catch(() => null);
        if (!current?.fields?.name?.stringValue) return json({ success: false, error: "Register your delivery profile first." }, 404, origin);
        const name = String(body.name || "").trim();
        const vehicleType = String(body.vehicleType || "Bike").trim();
        const vehicleNumber = String(body.vehicleNumber || "").trim();
        if (!name || name.length > 80 || !vehicleType || vehicleType.length > 40 || vehicleNumber.length > 30) {
          return json({ success: false, error: "Enter a valid name and vehicle details." }, 400, origin);
        }
        const existingDriver = Object.fromEntries(Object.entries(current.fields || {}).map(([k,v]) => [k,fromFirestore(v)]));
        const driver = {
          ...existingDriver, name, mobile, vehicleType, vehicleNumber,
          active: current.fields.active?.booleanValue !== false,
          isOnline: current.fields.isOnline?.booleanValue === true,
          serviceArea: current.fields.serviceArea ? fromFirestore(current.fields.serviceArea) : null,
          createdAt: current.fields.createdAt?.stringValue || new Date().toISOString(),
          profileUpdatedAt: new Date().toISOString()
        };
        await saveDocument(env, "deliveryDrivers", mobile, driver);
        return json({ success: true, driver }, 200, origin);
      }

      if (path === "/delivery/verification-photo" && request.method === "POST") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const mobile=await verifyDeliverySession(token,env);
        const kind=String(url.searchParams.get("kind")||"");
        const date=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
        if(!["selfie","profile","id"].includes(kind)) return json({success:false,error:"Invalid verification photo type."},400,origin);
        const type=request.headers.get("Content-Type")||"";
        if(!/^image\/(jpeg|png|webp)$/.test(type)) return json({success:false,error:"Upload a JPG, PNG or WEBP image."},400,origin);
        const bytes=new Uint8Array(await request.arrayBuffer());
        if(!bytes.byteLength||bytes.byteLength>500*1024) return json({success:false,error:"Compressed photo must be 500 KB or smaller."},400,origin);
        let binary="";for(let i=0;i<bytes.length;i++)binary+=String.fromCharCode(bytes[i]);
        const photoData=btoa(binary);
        const key="delivery-verification/"+mobile+"/"+date+"/"+kind+"-"+Date.now();
        const recordId=mobile+"__"+date;
        const current=await firestoreRequest(env,"deliveryVerifications/"+encodeURIComponent(recordId)).catch(()=>null);
        const existing=current?.fields?Object.fromEntries(Object.entries(current.fields).map(([k,v])=>[k,fromFirestore(v)])):{};
        const checkedAt=new Date().toISOString();
        const next={...existing,mobile,date,[kind+"Key"]:key,[kind+"Data"]:photoData,[kind+"ContentType"]:type,[kind+"Status"]:kind==="selfie"?"approved":"pending",...(kind==="selfie"?{selfieStatus:"approved"}:{}),updatedAt:checkedAt};
        if(kind==="selfie") {
          // Automatic approval here means upload/format checks only, not face identity or liveness verification.
          next.status="approved";
          next.reviewedAt=checkedAt;
          next.reviewMode="automatic_upload_checks_only";
          next.uploadChecks={status:"passed",contentType:type,bytes:bytes.byteLength,checkedAt,checks:["supported_image_type","non_empty_file","maximum_500kb"]};
        } else next.initialStatus="pending";
        await saveDocument(env,"deliveryVerifications",recordId,next);
        if(kind==="selfie"){
          const driverDoc=await firestoreRequest(env,"deliveryDrivers/"+encodeURIComponent(mobile));
          if(!driverDoc?.fields?.name?.stringValue) throw new Error("Delivery profile not found. Please save your profile before uploading today's selfie.");
          const driverData=Object.fromEntries(Object.entries(driverDoc.fields).map(([k,v])=>[k,fromFirestore(v)]));
          await saveDocument(env,"deliveryDrivers",mobile,{...driverData,isOnline:true,selfieApprovedDate:date,selfiePendingDate:""});
          // Both awaited PATCH requests above must succeed before reporting success.
          // Avoid two extra Firestore reads: successful writes already confirm persistence.
        }
        return json({success:true,status:kind==="selfie"?"approved":"pending",uploadChecks:"passed",date,isOnline:kind==="selfie",message:kind==="selfie"?"Selfie upload checks passed. Today's verification and driver profile were confirmed in Firestore.":"Photo uploaded."},200,origin);
      }

      if (path === "/delivery/settings" && request.method === "GET") {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const mobile = await verifyDeliverySession(token, env);
        const doc = await firestoreRequest(env, "deliveryDrivers/" + encodeURIComponent(mobile)).catch(() => null);
        const fields = doc?.fields || {};
        const today = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
        const verification = await firestoreRequest(env,"deliveryVerifications/"+encodeURIComponent(mobile+"__"+today)).catch(()=>null);
        const selfieApprovedToday = verification?.fields?.status?.stringValue === "approved" && verification?.fields?.selfieStatus?.stringValue === "approved";
        return json({ success: true, driver: {
          name: fields.name?.stringValue || "",
          mobile,
          vehicleType: fields.vehicleType?.stringValue || "",
          vehicleNumber: fields.vehicleNumber?.stringValue || "",
          isOnline: fields.isOnline?.booleanValue === true && selfieApprovedToday,
          selfieApprovedToday,
          selfieStatus: verification?.fields?.selfieStatus?.stringValue || "not_submitted",
          serviceArea: fields.serviceArea ? fromFirestore(fields.serviceArea) : null
        } }, 200, origin);
      }
      if (path === "/delivery/settings" && request.method === "POST") {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const mobile = await verifyDeliverySession(token, env);
        const isOnline = body.isOnline === true;
        const current = await firestoreRequest(env, "deliveryDrivers/" + encodeURIComponent(mobile)).catch(() => null);
        const indiaDate=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
        if(isOnline){
          const verification=await firestoreRequest(env,"deliveryVerifications/"+encodeURIComponent(mobile+"__"+indiaDate)).catch(()=>null);
          if(verification?.fields?.status?.stringValue!=="approved" || verification?.fields?.selfieStatus?.stringValue!=="approved")
            return json({success:false,code:"SELFIE_REQUIRED",error:"Today's selfie is not approved yet. Submit a selfie and wait for Admin approval."},403,origin);
        }
        if (!current?.fields?.name?.stringValue) return json({ success: false, error: "Register your delivery profile first." }, 404, origin);
        let serviceArea = current.fields.serviceArea ? fromFirestore(current.fields.serviceArea) : null;
        if (body.serviceArea !== undefined) {
          const area = body.serviceArea || {};
          const latitude = Number(area.latitude), longitude = Number(area.longitude), radiusKm = Number(area.radiusKm);
          if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
              !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
              (radiusKm < 1 || radiusKm > 50 || Math.round(radiusKm * 2) !== radiusKm * 2)) {
            return json({ success: false, error: "Choose a valid map location and range (1 to 50 km, in 0.5 km steps)." }, 400, origin);
          }
          serviceArea = { latitude, longitude, radiusKm, address: String(area.address || "").slice(0, 500) };
        }
        const existingDriver = Object.fromEntries(Object.entries(current.fields || {}).map(([k,v]) => [k,fromFirestore(v)]));
        const update = {
          ...existingDriver,
          name: current.fields.name.stringValue, mobile,
          vehicleType: current.fields.vehicleType?.stringValue || "",
          vehicleNumber: current.fields.vehicleNumber?.stringValue || "",
          active: true, isOnline,
          settingsUpdatedAt: new Date().toISOString()
        };
        if (serviceArea) update.serviceArea = serviceArea;
        await saveDocument(env, "deliveryDrivers", mobile, update);
        return json({ success: true, isOnline, serviceArea }, 200, origin);
      }


      if (path === "/delivery/offers" && request.method === "GET") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const mobile=await verifyDeliverySession(token,env), now=Date.now();
        // Do not scan every packed order on each partner poll. Packed orders are
        // dispatched by the seller pack action; polling only checks this partner's offers.
        // Query only offers assigned to this partner instead of downloading all orders.
        const orders=await readCollectionByField(env,"orders","deliveryOfferMobile",mobile);
        const expired=orders.filter(o=>o.deliveryOfferStatus==="offered" && Date.parse(o.deliveryOfferExpiresAt||"")<=now);
        for (const item of expired) {
          try {
            const current=await readDocumentWithVersion(env,"orders",item.id), o=current.data;
            if(o.deliveryOfferStatus!=="offered" || o.deliveryOfferMobile!==mobile) continue;
            const notAcceptedBy=Array.isArray(o.deliveryOfferNotAccepted)?o.deliveryOfferNotAccepted:[];
            const timed={...o,deliveryOfferNotAccepted:notAcceptedBy.includes(mobile)?notAcceptedBy:[...notAcceptedBy,mobile],deliveryOfferStatus:"timed_out",deliveryOfferMobile:"",deliveryOfferUpdatedAt:new Date().toISOString()};
            await saveDocumentIfUnchanged(env,"orders",item.id,timed,current.updateTime);
            await dispatchNextDeliveryPartner(env,item.id);
          } catch(e) { if(!/FAILED_PRECONDITION|precondition/i.test(e.message)) throw e; }
        }
        return json({success:true,offers:orders.filter(o=>o.deliveryOfferMobile===mobile && o.deliveryOfferStatus==="offered" && Date.parse(o.deliveryOfferExpiresAt||"")>now)},200,origin);
      }

      if (path === "/delivery/not-accepted" && request.method === "GET") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const mobile=await verifyDeliverySession(token,env);
        const allOrders=await readCollection(env,"orders");
        const orders=allOrders.filter(o=>Array.isArray(o.deliveryOfferNotAccepted)&&o.deliveryOfferNotAccepted.includes(mobile)
          && !o.deliveryMobile && !["delivered","cancelled"].includes(String(o.status||"").toLowerCase()))
          .sort((a,b)=>String(b.deliveryOfferUpdatedAt||"").localeCompare(String(a.deliveryOfferUpdatedAt||"")));
        return json({success:true,orders:orders.slice(0,100)},200,origin);
      }
      if (path === "/delivery/offer-response" && request.method === "POST") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const mobile=await verifyDeliverySession(token,env), orderId=String(body.orderId||"").trim(), decision=String(body.decision||"");
        if(!orderId || !["accept","reject"].includes(decision)) return json({success:false,error:"Valid order and accept/reject response required."},400,origin);
        const current=await readDocumentWithVersion(env,"orders",orderId), o=current.data;
        const isOwnLiveOffer=o.deliveryOfferMobile===mobile && o.deliveryOfferStatus==="offered" && Date.parse(o.deliveryOfferExpiresAt||"")>Date.now();
        const isHeldForPartner=decision==="accept" && Array.isArray(o.deliveryOfferNotAccepted) && o.deliveryOfferNotAccepted.includes(mobile)
          && !o.deliveryMobile && !["delivered","cancelled"].includes(String(o.status||"").toLowerCase())
          && !(o.deliveryOfferStatus==="offered" && Date.parse(o.deliveryOfferExpiresAt||"")>Date.now());
        if(!isOwnLiveOffer && !isHeldForPartner) return json({success:false,error:"This order is no longer available in Hold."},409,origin);
        // Read partner eligibility and COD balance in parallel; reuse the driver
        // profile below instead of fetching it a second time.
        const [partnerDoc,unpaidCod]=await Promise.all([
          firestoreRequest(env,"deliveryDrivers/"+encodeURIComponent(mobile)).catch(()=>null),
          readCollectionByField(env,"codCollections","deliveryMobile",mobile)
        ]);
        const indiaDateNow=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
        if(!partnerDoc?.fields || partnerDoc.fields.selfieApprovedDate?.stringValue!==indiaDateNow) return json({success:false,error:"Today's selfie approval is required before accepting orders."},403,origin);
        if(isOwnLiveOffer && Date.parse(o.deliveryOfferExpiresAt||"")<=Date.now()) return json({success:false,error:"Offer expired. Refresh your offers."},409,origin);
        if(unpaidCod.some(x=>String(x.status||"pending")==="submitted")) return json({success:false,error:"మీ COD బకాయి Admin‌కు settle అయ్యే వరకు కొత్త order accept చేయలేరు."},409,origin);
        const driver=partnerDoc;
        if(driver.fields?.isOnline?.booleanValue!==true) return json({success:false,error:"You are Offline. Turn Online before responding."},409,origin);
        if(decision==="reject") {
          const rejected={...o,deliveryOfferStatus:"rejected",deliveryOfferMobile:"",deliveryOfferUpdatedAt:new Date().toISOString()};
          await saveDocumentIfUnchanged(env,"orders",orderId,rejected,current.updateTime);
          const next=await dispatchNextDeliveryPartner(env,orderId);
          return json({success:true,decision:"rejected",nextPartnerOffered:!!next.success,waiting:next.reason==="no_online_partner"},200,origin);
        }
        const acceptedAt=new Date().toISOString();
        const accepted={...o,deliveryMobile:mobile,deliveryName:driver.fields.name?.stringValue||"",deliveryVehicleType:driver.fields.vehicleType?.stringValue||"",acceptedAt,deliveryAssignedAt:acceptedAt,deliveryOfferStatus:"accepted",deliveryOfferMobile:"",deliveryOfferNotAccepted:[],deliveryAssignmentMethod:isHeldForPartner?"hold_manual":"automatic"};
        try { await saveDocumentIfUnchanged(env,"orders",orderId,accepted,current.updateTime); return json({success:true,decision:"accepted",orderId},200,origin); }
        catch(e) { if(/FAILED_PRECONDITION|precondition/i.test(e.message)) return json({success:false,error:"Another partner or Admin updated this order first."},409,origin); throw e; }
      }

      if (path === "/delivery/orders" && request.method === "GET") {
        const deliveryToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const deliveryMobile = await verifyDeliverySession(deliveryToken, env);
        const orders = await readCollectionByField(env, "orders", "deliveryMobile", deliveryMobile);
        for (const order of orders) {
          const validStore = loc => !!loc &&
            Number.isFinite(Number(loc.latitude)) && Number(loc.latitude) >= -90 && Number(loc.latitude) <= 90 &&
            Number.isFinite(Number(loc.longitude)) && Number(loc.longitude) >= -180 && Number(loc.longitude) <= 180;
          // Orders created by FarmFresh already contain the shop details and map pin.
          // Skip repeated farmer profile reads during frequent partner order refreshes.
          if(validStore(order.storeLocation) && (order.shopName || order.storeLocation.storeName)) continue;
          try {
            let farmerMobile = String(order.farmerMobile || order.sellerMobile || order.seller?.mobile || "");
            const product = Array.isArray(order.items) ? order.items.find(item => item && item.productId) : null;
            if (!farmerMobile && product) {
              const productDoc = await firestoreRequest(env, "products/" + encodeURIComponent(product.productId));
              farmerMobile = productDoc.fields?.farmerMobile?.stringValue || "";
            }
            if (!farmerMobile) continue;
            const farmerDoc = await firestoreRequest(env, "farmers/" + encodeURIComponent(farmerMobile)).catch(() => null);
            if (farmerDoc?.fields) {
              const farmerData=Object.fromEntries(Object.entries(farmerDoc.fields).map(([k,v])=>[k,fromFirestore(v)]));
              order.shopName=farmerData.farmName||farmerData.name||order.shopName||"FarmFresh Shop";
              order.shopAddress=farmerData.address||order.shopAddress||"";
              if(farmerData.storeLocation){const candidate={...farmerData.storeLocation,storeName:order.shopName,address:order.shopAddress};if(validStore(candidate))order.storeLocation=candidate;}
            }
          } catch (e) { console.warn("Delivery order store location lookup skipped:", e.message); }
        }
        return json({ success: true, orders }, 200, origin);
      }

      if (path === "/delivery/pickup" && request.method === "POST") {
        const deliveryToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const deliveryMobile = await verifyDeliverySession(deliveryToken, env);
        const orderId = String(body.orderId || "").trim();
        if (!orderId) return json({ success: false, error: "Order ID is required." }, 400, origin);
        const current = await readDocumentWithVersion(env, "orders", orderId);
        const order = { id: orderId, ...current.data };
        if (!order || order.deliveryMobile !== deliveryMobile) return json({ success: false, error: "This order is not assigned to your account." }, 403, origin);
        if (order.pickupConfirmedAt) return json({ success: true, orderId, status: order.status || "out_for_delivery", alreadyPickedUp: true }, 200, origin);
        const { id: ignoredOrderId, ...existingOrderFields } = order;
        const pickupConfirmedAt = new Date().toISOString();
        await saveDocument(env, "orders", orderId, { ...existingOrderFields, status: "out_for_delivery", pickupConfirmedAt, updatedAt: pickupConfirmedAt });
        return json({ success: true, orderId, status: "out_for_delivery", pickupConfirmedAt }, 200, origin);
      }

      if (path === "/delivery/complete" && request.method === "POST") {
        const deliveryToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const deliveryMobile = await verifyDeliverySession(deliveryToken, env);
        const orderId = String(body.orderId || "").trim();
        if (!orderId) return json({ success: false, error: "Order ID is required." }, 400, origin);
        const current = await readDocumentWithVersion(env, "orders", orderId);
        const order = { id: orderId, ...current.data };
        if (!order || order.deliveryMobile !== deliveryMobile) return json({ success: false, error: "This order is not assigned to your account." }, 403, origin);
        if (!order.pickupConfirmedAt) return json({ success: false, error: "Confirm pickup before completing delivery." }, 409, origin);
        if (String(order.status || "").toLowerCase() === "delivered") {
          return json({ success: true, orderId, status: "delivered", deliveredAt: order.deliveredAt || null, alreadyCompleted: true }, 200, origin);
        }
        const { id: ignoredOrderId, ...existingOrderFields } = order;
        const deliveredAt = new Date().toISOString();
        const baseFee = 25;
        await saveDocument(env, "orders", orderId, { ...existingOrderFields, status: "delivered", deliveredAt, updatedAt: deliveredAt });
        // The customer-visible Delivered state is saved above. Finish COD and wallet
        // bookkeeping in the Worker background so the partner gets an immediate success response.
        const accounting = (async () => {
          const paymentMethod=String(order.paymentMethod||order.paymentMode||"cod").toLowerCase();
          if(paymentMethod==="cod"){
            const codId=orderId;
            const existingCod=await firestoreRequest(env,"codCollections/"+encodeURIComponent(codId)).catch(()=>null);
            if(!existingCod?.fields){
              const amount=Math.max(0,Number(order.total)||0);
              const indiaDate=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(deliveredAt));
              await saveDocument(env,"codCollections",codId,{id:codId,orderId,deliveryMobile,deliveryName:order.deliveryName||"",customerMobile:order.customerMobile||"",amount,paymentMethod:"cod",status:"pending",collectionDate:indiaDate,collectedAt:deliveredAt,createdAt:deliveredAt});
            }
          }
          const baseTxnId=deliveryMobile+"_"+orderId+"_base";
          const existingBase=await firestoreRequest(env,"deliveryWalletTransactions/"+encodeURIComponent(baseTxnId)).catch(()=>null);
          if(!existingBase?.fields?.amount) await saveDocument(env,"deliveryWalletTransactions",baseTxnId,{
            id:baseTxnId,mobile:deliveryMobile,orderId,type:"earning",
            title:"Delivery completed · "+orderId,amount:baseFee,createdAt:deliveredAt
          });
          const deliveredOrders=(await readCollectionByField(env,"orders","deliveryMobile",deliveryMobile)).filter(x=>String(x.status||"").toLowerCase()==="delivered");
          const completedCount=deliveredOrders.length;
          const milestone=completedCount%10===0?{amount:120,title:"10-order milestone bonus"}:completedCount%5===0?{amount:50,title:"5-order milestone bonus"}:null;
          if(milestone){
            const bonusId=deliveryMobile+"_milestone_"+completedCount;
            const existingBonus=await firestoreRequest(env,"deliveryWalletTransactions/"+encodeURIComponent(bonusId)).catch(()=>null);
            if(!existingBonus?.fields?.amount) await saveDocument(env,"deliveryWalletTransactions",bonusId,{
              id:bonusId,mobile:deliveryMobile,orderId,type:"bonus",title:milestone.title,amount:milestone.amount,createdAt:deliveredAt
            });
          }
        })().catch(error=>console.error("FarmFresh delivery accounting background task failed:",error));
        if(ctx?.waitUntil) ctx.waitUntil(accounting); else await accounting;
        return json({ success: true, orderId, status: "delivered", deliveredAt, earning: baseFee }, 200, origin);
      }

      if (path === "/delivery/wallet" && request.method === "GET") {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const mobile = await verifyDeliverySession(token, env);
        const transactions = (await readCollectionByField(env, "deliveryWalletTransactions", "mobile", mobile))
          .sort((a,b) => String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
        const withdrawals = (await readCollectionByField(env, "deliveryWithdrawals", "mobile", mobile))
          .sort((a,b) => String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
        const earned = transactions.reduce((sum,x) => sum + (Number(x.amount)||0), 0);
        const reserved = withdrawals.filter(x => ["pending","approved","paid"].includes(x.status)).reduce((sum,x) => sum + (Number(x.amount)||0), 0);
        const driverDoc = await firestoreRequest(env, "deliveryDrivers/" + encodeURIComponent(mobile)).catch(() => null);
        const bank = driverDoc?.fields?.bankDetails ? fromFirestore(driverDoc.fields.bankDetails) : null;
        const codCollections=(await readCollectionByField(env,"codCollections","deliveryMobile",mobile)).sort((a,b)=>String(b.collectedAt||"").localeCompare(String(a.collectedAt||"")));
        const codPending=codCollections.filter(x=>["pending","submitted"].includes(String(x.status||"pending")));
        const codPendingAmount=codPending.reduce((sum,x)=>sum+(Number(x.amount)||0),0);
        const remittances=(await readCollectionByField(env,"codRemittances","deliveryMobile",mobile)).sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
        return json({ success:true, balance:Math.max(0,earned-reserved), totalEarned:earned, transactions, withdrawals, bank, baseFee:25,
          codCollections,codPending,codPendingAmount,remittances,
          offers:[{title:"Complete 5 deliveries",reward:50,description:"5 completed orders bonus"},{title:"Complete 10 deliveries",reward:120,description:"10 completed orders bonus"}] },200,origin);
      }

      if (path === "/delivery/cod-remittance" && request.method === "POST") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const mobile=await verifyDeliverySession(token,env);
        const reference=String(body.reference||"").trim().slice(0,80);
        if(!reference)return json({success:false,error:"UPI transaction reference / UTR నమోదు చేయండి."},400,origin);
        const records=(await readCollectionByField(env,"codCollections","deliveryMobile",mobile)).filter(x=>String(x.status||"pending")==="pending");
        if(!records.length)return json({success:false,error:"చెల్లించాల్సిన COD బకాయి లేదు."},409,origin);
        const amount=records.reduce((sum,x)=>sum+(Number(x.amount)||0),0);
        const id=crypto.randomUUID(),createdAt=new Date().toISOString();
        const remittance={id,deliveryMobile:mobile,amount,reference,status:"submitted",collectionIds:records.map(x=>x.id),createdAt};
        await saveDocument(env,"codRemittances",id,remittance);
        for(const item of records){const current=await readDocumentWithVersion(env,"codCollections",item.id);if(current.data.status==="pending")await saveDocumentIfUnchanged(env,"codCollections",item.id,{...current.data,status:"submitted",remittanceId:id,remittanceReference:reference,submittedAt:createdAt},current.updateTime);}
        return json({success:true,id,amount,status:"submitted",message:"COD చెల్లింపు వివరాలు Admin‌కు పంపబడ్డాయి. Admin confirm చేసే వరకు బకాయి pendingగానే ఉంటుంది."},200,origin);
      }

      if (path === "/delivery/cod-remittance-photo" && request.method === "POST") {
        const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
        const mobile=await verifyDeliverySession(token,env);
        const type=request.headers.get("Content-Type")||"";
        if(!/^image\/(jpeg|png|webp)$/.test(type))return json({success:false,error:"JPG, PNG లేదా WEBP screenshot మాత్రమే పంపండి."},400,origin);
        const bytes=new Uint8Array(await request.arrayBuffer());
        if(!bytes.byteLength||bytes.byteLength>500*1024)return json({success:false,error:"Screenshot 500 KB లోపు ఉండాలి."},400,origin);
        const records=(await readCollectionByField(env,"codCollections","deliveryMobile",mobile)).filter(x=>String(x.status||"pending")==="pending");
        if(!records.length)return json({success:false,error:"చెల్లించాల్సిన COD బకాయి లేదు."},409,origin);
        const amount=records.reduce((sum,x)=>sum+(Number(x.amount)||0),0);
        let binary="";for(let i=0;i<bytes.length;i++)binary+=String.fromCharCode(bytes[i]);
        const id=crypto.randomUUID(),createdAt=new Date().toISOString();
        const remittance={id,deliveryMobile:mobile,amount,reference:"Screenshot proof",proofData:btoa(binary),proofContentType:type,status:"submitted",collectionIds:records.map(x=>x.id),createdAt};
        await saveDocument(env,"codRemittances",id,remittance);
        for(const item of records){const current=await readDocumentWithVersion(env,"codCollections",item.id);if(current.data.status==="pending")await saveDocumentIfUnchanged(env,"codCollections",item.id,{...current.data,status:"submitted",remittanceId:id,remittanceReference:"Screenshot proof",submittedAt:createdAt},current.updateTime);}
        return json({success:true,id,amount,status:"submitted",message:"Payment screenshot Admin‌కు పంపించాం. Admin verify చేసి confirm చేసే వరకు COD pendingగానే ఉంటుంది."},200,origin);
      }

      if (path === "/delivery/bank" && request.method === "POST") {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const mobile = await verifyDeliverySession(token, env);
        const accountName = String(body.accountName||"").trim().slice(0,80);
        const accountNumber = String(body.accountNumber||"").replace(/\s/g,"");
        const ifsc = String(body.ifsc||"").trim().toUpperCase();
        const bankName = String(body.bankName||"").trim().slice(0,80);
        if (!accountName || !/^\d{8,20}$/.test(accountNumber) || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
          return json({success:false,error:"Enter account holder name, valid account number and IFSC."},400,origin);
        }
        const current = await firestoreRequest(env,"deliveryDrivers/"+encodeURIComponent(mobile));
        const driver = Object.fromEntries(Object.entries(current.fields||{}).map(([k,v])=>[k,fromFirestore(v)]));
        driver.bankDetails = {accountName,accountNumber,ifsc,bankName};
        await saveDocument(env,"deliveryDrivers",mobile,driver);
        return json({success:true,message:"Bank details saved securely."},200,origin);
      }

      if (path === "/delivery/withdraw" && request.method === "POST") {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const mobile = await verifyDeliverySession(token, env);
        const amount = Math.floor(Number(body.amount));
        if (!Number.isFinite(amount) || amount < 100) return json({success:false,error:"Minimum withdrawal is ₹100."},400,origin);
        const driverDoc = await firestoreRequest(env,"deliveryDrivers/"+encodeURIComponent(mobile)).catch(()=>null);
        if (!driverDoc?.fields?.bankDetails) return json({success:false,error:"Add your bank account details first."},409,origin);
        const tx = await readCollectionByField(env,"deliveryWalletTransactions","mobile",mobile);
        const requests = await readCollectionByField(env,"deliveryWithdrawals","mobile",mobile);
        const earned = tx.reduce((sum,x)=>sum+(Number(x.amount)||0),0);
        const reserved = requests.filter(x=>["pending","approved","paid"].includes(x.status)).reduce((sum,x)=>sum+(Number(x.amount)||0),0);
        if (amount > earned-reserved) return json({success:false,error:"Insufficient available wallet balance."},409,origin);
        const id = crypto.randomUUID(), createdAt = new Date().toISOString();
        await saveDocument(env,"deliveryWithdrawals",id,{id,mobile,amount,status:"pending",createdAt,
          bankDetails:fromFirestore(driverDoc.fields.bankDetails)});
        return json({success:true,id,status:"pending",message:"Withdrawal request submitted. Admin will process the bank transfer."},200,origin);
      }

      if (path === "/orders/delivery-location" && request.method === "POST") {
        const customerToken = body.sessionToken || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const customerMobile = await verifyCustomerSession(customerToken, env);
        const orderId = String(body.orderId || "").trim();
        const latitude = Number(body.latitude), longitude = Number(body.longitude);
        if (!orderId || !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
            latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
          return json({success:false,error:"Order ID and valid coordinates are required."},400,origin);
        }
        const currentOrder = await readDocumentWithVersion(env,"orders",orderId);
        const order = currentOrder?.data ? {id:orderId,...currentOrder.data} : null;
        if (!order || normalizeMobile(order.customerMobile) !== normalizeMobile(customerMobile)) {
          return json({success:false,error:"Order not found for this customer."},404,origin);
        }
        const {id: ignoredOrderId,...existingOrderFields}=order;
        await saveDocumentIfUnchanged(env,"orders",orderId,{
          ...existingOrderFields,
          deliveryLocation:{latitude,longitude},
          deliveryUpdatedAt:new Date().toISOString()
        },currentOrder.updateTime);
        return json({success:true,orderId},200,origin);
      }

      if (path === "/delivery/location" && request.method === "POST") {
        const deliveryToken = body.sessionToken || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const deliveryMobile = await verifyDeliverySession(deliveryToken, env);
        const orderId = String(body.orderId || "");
        const latitude = Number(body.latitude), longitude = Number(body.longitude);
        if (!orderId || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          return json({ success: false, error: "Order ID and valid coordinates are required" }, 400, origin);
        }
        if (body.status === "cancelled") return json({success:false,error:"Customer cancellation must be reviewed through the cancellation request."},409,origin);
        const currentOrder = await readDocumentWithVersion(env, "orders", orderId);
        const order = currentOrder?.data ? { id: orderId, ...currentOrder.data } : null;
        if (!order || order.deliveryMobile !== deliveryMobile) {
          return json({ success: false, error: "This order is not assigned to your account" }, 403, origin);
        }
        const { id: ignoredOrderId, ...existingOrderFields } = order;
        await saveDocument(env, "orders", orderId, {
          ...existingOrderFields,
          deliveryLocation: { latitude, longitude },
          deliveryUpdatedAt: new Date().toISOString()
        });
        return json({ success: true, orderId }, 200, origin);
      }

      if (path === "/orders/status" && request.method === "POST") {
        const farmerToken = body.sessionToken || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const farmerMobile = await verifyFarmerSession(farmerToken, env);
        const orderId = String(body.orderId || "");
        const allowedStatuses = new Set(["accepted", "packed", "cancelled"]);
        if (!orderId || !allowedStatuses.has(body.status)) {
          return json({ success: false, error: "Valid order ID and status are required" }, 400, origin);
        }
        const currentOrder = await readDocumentWithVersion(env, "orders", orderId);
        const order = currentOrder?.data ? { id: orderId, ...currentOrder.data } : null;
        if (!order) return json({ success: false, error: "Order not found" }, 404, origin);
        let ownsItem = false;
        for (const item of (Array.isArray(order.items) ? order.items : [])) {
          if (!item.productId) continue;
          try {
            const productDoc = await firestoreRequest(env, "products/" + encodeURIComponent(item.productId));
            if (productDoc.fields?.farmerMobile?.stringValue === farmerMobile) { ownsItem = true; break; }
          } catch {}
        }
        if (!ownsItem) return json({ success: false, error: "You can update only orders containing your products" }, 403, origin);
        const { id: ignoredOrderId, ...existingOrderFields } = order;
        const statusTime = new Date().toISOString();
        const statusTimestamps = body.status === "accepted" ? { acceptedAt: existingOrderFields.acceptedAt || statusTime }
          : body.status === "packed" ? { packedAt: existingOrderFields.packedAt || statusTime }
          : { cancelledAt: existingOrderFields.cancelledAt || statusTime };
        if (body.status === "packed" && String(existingOrderFields.sellerStatus || existingOrderFields.status || "placed") !== "accepted") {
          return json({ success: false, error: "Please accept this order before marking it Packed." }, 409, origin);
        }
        if (body.status === "accepted" && String(existingOrderFields.sellerStatus || existingOrderFields.status || "placed") !== "placed") {
          return json({ success: false, error: "This order is no longer waiting for acceptance." }, 409, origin);
        }
        await saveDocument(env, "orders", orderId, {
          ...existingOrderFields,
          ...statusTimestamps,
          status: body.status === "cancelled" ? "cancelled" : (existingOrderFields.pickupConfirmedAt ? "out_for_delivery" : (existingOrderFields.status === "delivered" ? "delivered" : body.status)),
          sellerStatus: body.status,
          updatedAt: statusTime
        });
        // Only the farmer's successful Packed update starts automatic delivery dispatch.
        const deliveryAssignment = body.status === "packed"
          ? await dispatchNextDeliveryPartner(env, orderId)
          : null;
        return json({
          success: true,
          orderId,
          status: body.status,
          deliveryAssignment: body.status === "packed"
            ? (deliveryAssignment?.success ? "offered" : "waiting")
            : "not_started"
        }, 200, origin);
      }

      // Secure Gmail-to-Admin Support Inbox bridge. Configure FARMFRESH_EMAIL_SYNC_SECRET as a Worker secret.
      if (path === "/support/email-ingest" && request.method === "POST") {
        const expected = String(env.FARMFRESH_EMAIL_SYNC_SECRET || "");
        const supplied = String(request.headers.get("X-FarmFresh-Mail-Secret") || "");
        if (!expected || !supplied || supplied !== expected) {
          return json({success:false,error:"Email sync authentication failed."},401,origin);
        }
        const gmailMessageId = String(body.gmailMessageId || "").trim().slice(0,180);
        const emailFrom = String(body.emailFrom || "").trim().slice(0,254);
        const emailTo = String(body.emailTo || "").trim().slice(0,500);
        const subject = String(body.subject || "Email Support").trim().slice(0,160);
        const message = String(body.message || "").trim().slice(0,10000);
        const receivedAt = String(body.receivedAt || "").trim();
        if (!gmailMessageId || !emailFrom || !message || !emailTo.toLowerCase().includes("farmfreshcontactsupport@gmail.com")) {
          return json({success:false,error:"A valid FarmFresh Support recipient, Gmail message ID, sender and message are required."},400,origin);
        }
        const id = "email_" + gmailMessageId.replace(/[^A-Za-z0-9_-]/g,"").slice(0,160);
        // Firestore GET returns a document with updateTime when it exists.
        // Use that explicit marker rather than the data object (which can be empty).
        const existing = await readDocumentWithVersion(env,"supportMessages",id).catch(()=>null);
        if (existing?.updateTime) {
          // Older sync runs may have stored the ticket before emailTo was included.
          // Backfill the recipient so Admin Email Support can display that existing ticket.
          if (!String(existing.data?.emailTo || "").toLowerCase().includes("farmfreshcontactsupport@gmail.com")) {
            await saveDocument(env,"supportMessages",id,{...existing.data,emailFrom,emailTo,channel:"email",role:"email"});
          }
          return json({success:true,id,duplicate:true,stored:true},200,origin);
        }
        const parsedDate = Date.parse(receivedAt);
        const createdAt = Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : new Date().toISOString();
        await saveDocument(env,"supportMessages",id,{
          role:"email",channel:"email",mobile:"",senderName:emailFrom,emailFrom,emailTo,
          subject,message,status:"pending",replies:[],sourceMessageId:gmailMessageId,
          createdAt,updatedAt:new Date().toISOString()
        });
        // Read back the saved ticket so a 2xx response never falsely reports success.
        const saved = await readDocumentWithVersion(env,"supportMessages",id);
        if (!saved?.updateTime || saved.data?.sourceMessageId !== gmailMessageId) {
          throw new Error("Email support ticket could not be verified after saving.");
        }
        return json({success:true,id,status:"pending",stored:true},200,origin);
      }

      // Shared support inbox: authenticated customers, farmers and delivery partners.
      if (path === "/support/messages" && request.method === "POST") {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const role = String(body.role || "");
        if (!["customer","farmer","delivery"].includes(role)) return json({success:false,error:"Invalid support role."},400,origin);
        let mobile = "";
        if (role === "customer") mobile = await verifyUserSession(token,env,"customer");
        else if (role === "farmer") mobile = await verifyFarmerSession(token,env);
        else mobile = await verifyDeliverySession(token,env);
        const message = String(body.message || "").trim().slice(0,2000);
        const subject = String(body.subject || "General Support").trim().slice(0,100);
        if (!message) return json({success:false,error:"Please enter your message."},400,origin);
        let senderName = "";
        if (role === "customer") {
          const doc = await firestoreRequest(env,"customers/"+encodeURIComponent(mobile)).catch(()=>null);
          senderName = doc?.fields?.name?.stringValue || "";
        } else if (role === "farmer") {
          const doc = await firestoreRequest(env,"farmers/"+encodeURIComponent(mobile)).catch(()=>null);
          senderName = doc?.fields?.name?.stringValue || "";
        } else {
          const doc = await firestoreRequest(env,"deliveryDrivers/"+encodeURIComponent(mobile)).catch(()=>null);
          senderName = doc?.fields?.name?.stringValue || "";
        }
        const id = crypto.randomUUID(), createdAt = new Date().toISOString();
        await saveDocument(env,"supportMessages",id,{role,mobile,senderName,subject,message,status:"pending",replies:[],createdAt,updatedAt:createdAt});
        // Verify the exact document before telling the app that Admin received it.
        const saved = await readDocumentWithVersion(env,"supportMessages",id);
        if (!saved?.updateTime || saved.data?.mobile !== mobile || saved.data?.role !== role || saved.data?.message !== message) {
          throw new Error("Support message could not be verified in Firestore.");
        }
        return json({success:true,id,status:"pending",stored:true},200,origin);
      }
      if (path === "/support/messages" && request.method === "GET") {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const role = String(url.searchParams.get("role") || "");
        if (!["customer","farmer","delivery"].includes(role)) return json({success:false,error:"Invalid support role."},400,origin);
        let mobile = role === "customer" ? await verifyUserSession(token,env,"customer") : role === "farmer" ? await verifyFarmerSession(token,env) : await verifyDeliverySession(token,env);
        const rows = await readCollectionByField(env,"supportMessages","mobile",mobile);
        return json({success:true,messages:rows.filter(x=>x.role===role).sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||""))).slice(0,50)},200,origin);
      }

      // Admin-only order and delivery-partner management. Configure FARMFRESH_ADMIN_KEY as a Worker secret.
      const adminToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (path.startsWith("/admin/")) {
        if (!env.FARMFRESH_ADMIN_KEY || !adminToken || adminToken !== env.FARMFRESH_ADMIN_KEY) {
          return json({ success: false, error: "Admin authentication required." }, 401, origin);
        }
        if (path === "/admin/support-messages" && request.method === "GET") {
          const messages = await readCollection(env,"supportMessages");
          // Email Support is a strict server-side view: only email-role tickets addressed to the exact FarmFresh mailbox.
          const emailOnly = url.searchParams.get("role") === "email";
          const isFarmFreshRecipient = value => String(value || "").toLowerCase().includes("farmfreshcontactsupport@gmail.com");
          const visibleMessages = emailOnly
            ? messages.filter(item => String(item.role || "").trim().toLowerCase() === "email" && isFarmFreshRecipient(item.emailTo))
            : messages.filter(item => String(item.role || "").trim().toLowerCase() !== "email" || isFarmFreshRecipient(item.emailTo));
          return json({success:true,messages:visibleMessages.sort((a,b)=>String(b.updatedAt||b.createdAt||"").localeCompare(String(a.updatedAt||a.createdAt||""))).slice(0,300)},200,origin);
        }
        if (path === "/admin/support-reply" && request.method === "POST") {
          const id=String(body.id||"").trim(), reply=String(body.message||"").trim().slice(0,2000);
          if(!id||!reply)return json({success:false,error:"Message and ticket ID are required."},400,origin);
          const current=await readDocumentWithVersion(env,"supportMessages",id).catch(()=>null);
          if(!current?.data)return json({success:false,error:"Support message not found."},404,origin);
          const ticket=current.data, replies=Array.isArray(ticket.replies)?ticket.replies:[];
          // Email tickets must be delivered through the authenticated Apps Script Gmail bridge
          // before the Admin UI reports a successful reply.
          let emailSent = false;
          if (String(ticket.role || "").trim().toLowerCase() === "email") {
            const replyUrl = String(env.FARMFRESH_EMAIL_REPLY_URL || "").trim();
            const mailSecret = String(env.FARMFRESH_EMAIL_SYNC_SECRET || "").trim();
            const from = String(ticket.emailFrom || ticket.senderName || "");
            const recipient = from.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
            if (!replyUrl || !mailSecret || !recipient) {
              return json({success:false,error:"Gmail reply is not configured or the sender email is invalid."},503,origin);
            }
            const mailResponse = await fetch(replyUrl, {
              method:"POST",
              headers:{"Content-Type":"application/json"},
              body:JSON.stringify({
                action:"sendReply",
                secret:mailSecret,
                to:recipient[0],
                subject:String(ticket.subject || "FarmFresh Support").slice(0,180),
                message:reply
              })
            });
            const mailText = await mailResponse.text();
            let mailResult = {};
            try { mailResult = JSON.parse(mailText); } catch {}
            if (!mailResponse.ok || mailResult.success !== true || mailResult.sent !== true) {
              return json({success:false,error:"Gmail could not send the reply. " + String(mailResult.error || ("HTTP " + mailResponse.status)).slice(0,180)},502,origin);
            }
            emailSent = true;
          }
          replies.push({senderRole:"admin",message:reply,createdAt:new Date().toISOString(),emailSent});
          await saveDocument(env,"supportMessages",id,{...ticket,replies,status:"replied",updatedAt:new Date().toISOString()});
          return json({success:true,id,status:"replied",emailSent},200,origin);
        }
        if (path === "/admin/support-status" && request.method === "POST") {
          const id=String(body.id||"").trim(),status=String(body.status||"");
          if(!id||!["pending","replied","resolved"].includes(status))return json({success:false,error:"Invalid ticket status."},400,origin);
          const current=await readDocumentWithVersion(env,"supportMessages",id).catch(()=>null);
          if(!current?.data)return json({success:false,error:"Support message not found."},404,origin);
          await saveDocument(env,"supportMessages",id,{...current.data,status,updatedAt:new Date().toISOString()});
          return json({success:true,id,status},200,origin);
        }
        if(path==="/admin/farmfresh-income" && request.method==="GET"){
          const orders=(await readCollection(env,"orders")).filter(o=>String(o.status||"").toLowerCase()==="delivered");
          const rows=orders.filter(o=>Number(o.platformFee)>0).map(o=>({orderId:o.id,amount:Number(o.platformFee)||0,deliveredAt:o.deliveredAt||null}));
          return json({success:true,total:rows.reduce((sum,x)=>sum+x.amount,0),orders:rows.sort((x,y)=>String(y.deliveredAt||"").localeCompare(String(x.deliveredAt||"")))},200,origin);
        }
        if(path==="/admin/farmer-settlements" && request.method==="GET"){
          const orders=(await readCollection(env,"orders")).filter(o=>String(o.status||"").toLowerCase()==="delivered"&&o.farmerMobile);
          const ledger=await readCollection(env,"farmerSettlements");
          const cod=await readCollection(env,"codCollections");
          const rows=[];
          for(const o of orders){
            const record=ledger.find(x=>x.orderId===o.id),collection=cod.find(x=>x.orderId===o.id);
            const farmerDoc=await firestoreRequest(env,"farmers/"+encodeURIComponent(o.farmerMobile)).catch(()=>null);
            const farmer=farmerDoc?.fields?Object.fromEntries(Object.entries(farmerDoc.fields).map(([k,v])=>[k,fromFirestore(v)])):{};
            rows.push({orderId:o.id,farmerMobile:o.farmerMobile,farmerName:farmer.farmName||farmer.name||"",amount:Math.max(0,(Number(o.productTotal??o.total)||0)-(Number(o.platformFee)||0)),deliveredAt:o.deliveredAt||null,codReceived:collection?.status==="received",status:record?.status||"pending",paidAt:record?.paidAt||null,reference:record?.reference||""});
          }
          return json({success:true,settlements:rows.sort((a,b)=>String(b.deliveredAt||"").localeCompare(String(a.deliveredAt||"")))},200,origin);
        }
        if(path==="/admin/farmer-settlement-status" && request.method==="POST"){
          const orderId=String(body.orderId||"").trim(),reference=String(body.reference||"").trim().slice(0,80);
          if(!orderId||!reference)return json({success:false,error:"Order ID and payout UTR / reference are required."},400,origin);
          const order=await readDocumentWithVersion(env,"orders",orderId).catch(()=>null);
          if(!order?.data||String(order.data.status||"").toLowerCase()!=="delivered"||!order.data.farmerMobile)return json({success:false,error:"Delivered farmer order not found."},404,origin);
          const codDoc=await firestoreRequest(env,"codCollections/"+encodeURIComponent(orderId)).catch(()=>null);
          if(codDoc?.fields?.status?.stringValue!=="received")return json({success:false,error:"Admin COD receipt must be confirmed before farmer payout."},409,origin);
          const current=await readDocumentWithVersion(env,"farmerSettlements",orderId).catch(()=>null);
          if(current?.data?.status==="paid")return json({success:true,orderId,status:"paid",alreadyPaid:true},200,origin);
          const paidAt=new Date().toISOString(),record={orderId,farmerMobile:order.data.farmerMobile,amount:Math.max(0,(Number(order.data.productTotal??order.data.total)||0)-(Number(order.data.platformFee)||0)),status:"paid",reference,paidAt,updatedAt:paidAt};
          await saveDocument(env,"farmerSettlements",orderId,record);
          return json({success:true,orderId,status:"paid",paidAt},200,origin);
        }
        if(path==="/admin/cod-settlements" && request.method==="GET"){
          const records=await readCollection(env,"codCollections");
          const remittances=await readCollection(env,"codRemittances");
          return json({success:true,records:records.sort((a,b)=>String(b.collectedAt||"").localeCompare(String(a.collectedAt||""))),remittances:remittances.sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||"")))},200,origin);
        }
        if(path==="/admin/cod-archive-test" && request.method==="POST"){
          const ids=Array.isArray(body.ids)?[...new Set(body.ids.map(x=>String(x||"").trim()).filter(Boolean))]:[];
          if(!ids.length||ids.length>50)return json({success:false,error:"Select 1 to 50 COD test orders."},400,origin);
          const currentRows=[];
          for(const id of ids){
            const current=await readDocumentWithVersion(env,"codCollections",id).catch(()=>null);
            if(!current?.data)return json({success:false,error:"COD record not found: "+id},404,origin);
            if(String(current.data.status||"pending")!=="pending"||current.data.remittanceId)return json({success:false,error:"Only unsubmitted pending COD records can be archived: "+id},409,origin);
            currentRows.push({id,current});
          }
          const archivedAt=new Date().toISOString();
          for(const row of currentRows)await saveDocumentIfUnchanged(env,"codCollections",row.id,{...row.current.data,status:"archived",archivedAt,archiveReason:"test_trial"},row.current.updateTime);
          return json({success:true,archivedIds:ids,archivedCount:ids.length,archivedAt,message:"Selected COD test records archived; order history remains unchanged."},200,origin);
        }
        if(path==="/admin/cod-settlement-status" && request.method==="POST"){
          const id=String(body.id||"").trim(),status=String(body.status||"");
          if(!id||status!=="received")return json({success:false,error:"Valid COD remittance and received status required."},400,origin);
          const current=await readDocumentWithVersion(env,"codRemittances",id).catch(()=>null);
          if(!current?.data)return json({success:false,error:"COD remittance not found."},404,origin);
          if(current.data.status==="received")return json({success:true,id,status:"received",alreadyConfirmed:true},200,origin);
          if(current.data.status!=="submitted")return json({success:false,error:"Only submitted remittances can be confirmed."},409,origin);
          const receivedAt=new Date().toISOString();
          await saveDocumentIfUnchanged(env,"codRemittances",id,{...current.data,status:"received",receivedAt},current.updateTime);
          for(const collectionId of (current.data.collectionIds||[])){
            const item=await readDocumentWithVersion(env,"codCollections",collectionId).catch(()=>null);
            if(item?.data&&item.data.remittanceId===id)await saveDocumentIfUnchanged(env,"codCollections",collectionId,{...item.data,status:"received",receivedAt},item.updateTime);
          }
          return json({success:true,id,status:"received",receivedAt},200,origin);
        }
        if (path === "/admin/orders" && request.method === "GET") {
          const orders = await readCollection(env, "orders");
          return json({ success: true, orders: orders.sort((a,b) => String(b.createdAt||"").localeCompare(String(a.createdAt||""))) }, 200, origin);
        }
        if (path === "/admin/orders/cancellation-request" && request.method === "POST") {
          const orderId=String(body.orderId||"").trim();
          if(!orderId)return json({success:false,error:"Order ID is required."},400,origin);
          const current=await readDocumentWithVersion(env,"orders",orderId);
          if(!current?.data)return json({success:false,error:"Order not found."},404,origin);
          const order=current.data,status=String(order.status||"").toLowerCase();
          if(["cancelled","delivered"].includes(status))return json({success:false,error:"This order is already cancelled or delivered."},409,origin);
          if(order.cancellationRequest?.status==="pending"&&order.cancellationRequest?.source==="admin")return json({success:true,orderId,status:"pending"},200,origin);
          const now=new Date().toISOString();
          const cancellationRequest={status:"pending",source:"admin",reason:String(body.reason||"Farmer requested Admin cancellation").slice(0,500),requestedAt:now,requestedBy:"admin"};
          await saveDocument(env,"orders",orderId,{...order,cancellationRequest,updatedAt:now});
          return json({success:true,orderId,status:"pending"},200,origin);
        }
        if (path === "/admin/delivery-verifications" && request.method === "GET") {
          const records=await readCollection(env,"deliveryVerifications");
          return json({success:true,verifications:records.filter(x=>x.selfieKey&&x.selfieStatus!=="approved").sort((a,b)=>String(b.updatedAt||"").localeCompare(String(a.updatedAt||"")))},200,origin);
        }
        if (path === "/admin/verification-photo" && request.method === "GET") {
          const key=String(url.searchParams.get("key")||"");
          const parts=key.split("/");
          if(parts.length!==4||parts[0]!=="delivery-verification"||!/^\\d{8,15}$/.test(parts[1])||parts[2].includes(".."))return json({success:false,error:"Photo not found."},404,origin);
          const record=await firestoreRequest(env,"deliveryVerifications/"+encodeURIComponent(parts[1]+"__"+parts[2])).catch(()=>null);
          if(!record?.fields)return json({success:false,error:"Photo not found."},404,origin);
          const values=Object.fromEntries(Object.entries(record.fields).map(([k,v])=>[k,fromFirestore(v)]));
          const kind=parts[3].split("-")[0];
          if(!["selfie","profile","id"].includes(kind)||values[kind+"Key"]!==key||!values[kind+"Data"])return json({success:false,error:"Photo not found."},404,origin);
          const binary=atob(values[kind+"Data"]),bytes=new Uint8Array(binary.length);
          for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
          return new Response(bytes,{headers:{"Content-Type":values[kind+"ContentType"]||"application/octet-stream","Cache-Control":"private, no-store","Access-Control-Allow-Origin":origin,"Vary":"Origin"}});
        }
        if (path === "/admin/verification-status" && request.method === "POST") {
          const mobile=String(body.mobile||"").trim(),date=String(body.date||"").trim(),status=String(body.status||"");
          if(!mobile||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!["approved","rejected"].includes(status))return json({success:false,error:"Invalid verification decision."},400,origin);
          const id=mobile+"__"+date,doc=await firestoreRequest(env,"deliveryVerifications/"+encodeURIComponent(id)).catch(()=>null);
          if(!doc?.fields?.selfieKey?.stringValue)return json({success:false,error:"Selfie request not found."},404,origin);
          const record=Object.fromEntries(Object.entries(doc.fields).map(([k,v])=>[k,fromFirestore(v)]));
          await saveDocument(env,"deliveryVerifications",id,{...record,status,selfieStatus:status,reviewedAt:new Date().toISOString()});
          const driverDoc=await firestoreRequest(env,"deliveryDrivers/"+encodeURIComponent(mobile)).catch(()=>null);
          if(driverDoc?.fields){const data=Object.fromEntries(Object.entries(driverDoc.fields).map(([k,v])=>[k,fromFirestore(v)]));await saveDocument(env,"deliveryDrivers",mobile,{...data,isOnline:false,selfieApprovedDate:status==="approved"?date:""});}
          return json({success:true,status},200,origin);
        }
        if (path === "/admin/partner-earnings" && request.method === "GET") {
          const [transactions,withdrawals,drivers]=await Promise.all([
            readCollection(env,"deliveryWalletTransactions"),
            readCollection(env,"deliveryWithdrawals"),
            readCollection(env,"deliveryDrivers")
          ]);
          const grouped=new Map();
          for(const tx of transactions){
            const mobile=String(tx.mobile||"");if(!mobile)continue;
            const row=grouped.get(mobile)||{mobile,totalEarned:0,transactions:0};
            row.totalEarned+=Number(tx.amount)||0;row.transactions++;grouped.set(mobile,row);
          }
          for(const wd of withdrawals){
            const mobile=String(wd.mobile||"");if(!mobile)continue;
            const row=grouped.get(mobile)||{mobile,totalEarned:0,transactions:0};
            row.withdrawalReserved=(row.withdrawalReserved||0)+(["pending","approved","paid"].includes(String(wd.status||""))?(Number(wd.amount)||0):0);
            row.totalPaid=(row.totalPaid||0)+(wd.status==="paid"?(Number(wd.amount)||0):0);
            grouped.set(mobile,row);
          }
          const names=new Map(drivers.map(x=>[String(x.mobile||""),String(x.name||"")]));
          const rows=[...grouped.values()].map(x=>({...x,name:names.get(x.mobile)||"",availableBalance:Math.max(0,x.totalEarned-(x.withdrawalReserved||0))}))
            .sort((x,y)=>y.totalEarned-x.totalEarned);
          return json({success:true,partners:rows},200,origin);
        }
        if (path === "/admin/withdrawals" && request.method === "GET") {
          const withdrawals = await readCollection(env,"deliveryWithdrawals");
          return json({success:true,withdrawals:withdrawals.sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||"")))},200,origin);
        }
        if (path === "/admin/withdrawal-status" && request.method === "POST") {
          const id = String(body.id||"").trim(), status = String(body.status||"");
          if (!id || !["approved","paid","rejected"].includes(status)) return json({success:false,error:"Valid withdrawal and status required."},400,origin);
          const itemDoc = await readDocumentWithVersion(env,"deliveryWithdrawals",id).catch(()=>null);
          const item = itemDoc?.data;
          if (!item) return json({success:false,error:"Withdrawal request not found."},404,origin);
          if (item.status==="paid" || item.status==="rejected") return json({success:false,error:"This request is already closed."},409,origin);
          if (status==="paid" && item.status!=="approved") return json({success:false,error:"Approve the request before marking it paid."},409,origin);
          await saveDocument(env,"deliveryWithdrawals",id,{...item,status,updatedAt:new Date().toISOString()});
          return json({success:true,id,status},200,origin);
        }
        if (path === "/admin/delivery-drivers" && request.method === "GET") {
          const drivers = await readCollection(env, "deliveryDrivers");
          return json({ success: true, drivers: drivers.filter(d => d.active !== false).map(d => ({
            name: d.name || "", mobile: d.mobile || "", vehicleType: d.vehicleType || "",
            vehicleNumber: d.vehicleNumber || "", isOnline: d.isOnline === true, serviceArea: d.serviceArea || null
          })) }, 200, origin);
        }
        if (path === "/admin/assign-delivery" && request.method === "POST") {
          const orderId = String(body.orderId || "").trim();
          const deliveryMobile = String(body.deliveryMobile || "").trim();
          if (!orderId || !deliveryMobile) return json({ success: false, error: "Order ID and delivery partner are required." }, 400, origin);
          let current;
          try { current = await readDocumentWithVersion(env, "orders", orderId); }
          catch { return json({ success: false, error: "Order not found." }, 404, origin); }
          const order = current.data;
          if (order.deliveryMobile || order.deliveryOfferStatus === "offered") return json({ success: false, error: "This order already has an active assignment or offer." }, 409, origin);
          const unpaidCod=await readCollectionByField(env,"codCollections","deliveryMobile",deliveryMobile);
          if(unpaidCod.some(x=>["pending","submitted"].includes(String(x.status||"pending"))))return json({success:false,error:"ఈ Delivery Partner COD బకాయి settle చేయలేదు. ముందుగా COD payment confirm చేయండి."},409,origin);
          const driver = await firestoreRequest(env, "deliveryDrivers/" + encodeURIComponent(deliveryMobile)).catch(() => null);
          if (!driver?.fields?.name?.stringValue) return json({ success: false, error: "Delivery partner is not registered." }, 404, origin);
          if (driver.fields.isOnline?.booleanValue !== true) return json({ success: false, error: "This delivery partner is Offline. Select an Online partner." }, 409, origin);
          const acceptedAt = new Date().toISOString();
          const assigned = { ...order, deliveryMobile, deliveryName: driver.fields.name.stringValue,
            deliveryVehicleType: driver.fields.vehicleType?.stringValue || "", acceptedAt, deliveryAssignedAt: acceptedAt,
            deliveryOfferStatus: "admin_assigned", deliveryOfferMobile: "" };
          try { await saveDocumentIfUnchanged(env, "orders", orderId, assigned, current.updateTime); }
          catch (e) { if (/FAILED_PRECONDITION|precondition/i.test(e.message)) return json({ success: false, error: "Order changed just now. Refresh and try again." }, 409, origin); throw e; }
          return json({ success: true, orderId, deliveryMobile, deliveryName: driver.fields.name.stringValue }, 200, origin);
        }
        return json({ success: false, error: "Admin route not found." }, 404, origin);
      }

      const sessionToken = body.sessionToken || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const mobile = await verifyUserSession(sessionToken, env, "customer");
      if (path === "/orders/status" && request.method === "GET") {
        const orderId=String(url.searchParams.get("orderId")||"").trim();
        if(!orderId)return json({success:false,error:"Order ID is required."},400,origin);
        const current=await readDocumentWithVersion(env,"orders",orderId);
        const order=current?.data;
        const normalizeMobile=value=>String(value||"").replace(/\D/g,"").slice(-10);
        if(!order||normalizeMobile(order.customerMobile)!==normalizeMobile(mobile))return json({success:false,error:"Order not found."},404,origin);
        return json({success:true,order:{id:orderId,status:order.status||"placed",sellerStatus:order.sellerStatus||"",deliveredAt:order.deliveredAt||null,pickupConfirmedAt:order.pickupConfirmedAt||null,deliveryMobile:order.deliveryMobile||"",deliveryAssignedAt:order.deliveryAssignedAt||null,deliveryOfferStatus:order.deliveryOfferStatus||"",cancellationRequest:order.cancellationRequest||null,updatedAt:order.updatedAt||order.deliveredAt||null}},200,origin);
      }
      if (path === "/orders" && request.method === "POST") {
        const id=crypto.randomUUID();
        const orderCreatedAt=new Date().toISOString();
        const orderData={...body.order,customerMobile:mobile,createdAt:orderCreatedAt,status:"accepted",sellerStatus:"accepted",acceptedAt:orderCreatedAt};
        // FarmFresh launch pricing: ₹25 delivery fee + 5% service fee on product subtotal.
        const FARMFRESH_DELIVERY_FEE=25;
        const FARMFRESH_PLATFORM_RATE=0.05;
        const productSubtotal=(Array.isArray(orderData.items)?orderData.items:[]).reduce((sum,item)=>{
          const price=Number(item.price),quantity=Number(item.quantity||1);
          return sum+(Number.isFinite(price)&&price>0&&Number.isFinite(quantity)&&quantity>0?price*quantity:0);
        },0);
        if(productSubtotal<100)return json({success:false,error:"Minimum product order is ₹100."},400,origin);
        orderData.productTotal=Number(productSubtotal.toFixed(2));
        orderData.deliveryFee=FARMFRESH_DELIVERY_FEE;
        orderData.platformFee=Number((productSubtotal*FARMFRESH_PLATFORM_RATE).toFixed(2));
        orderData.total=Number((productSubtotal+FARMFRESH_DELIVERY_FEE).toFixed(2));
        const firstProduct=Array.isArray(orderData.items)?orderData.items.find(item=>item.productId):null;
        if(firstProduct?.productId){
          try{
            const productDoc=await firestoreRequest(env,"products/"+encodeURIComponent(firstProduct.productId));
            const farmerMobile=productDoc.fields?.farmerMobile?.stringValue||"";
            if(farmerMobile){
              orderData.farmerMobile=farmerMobile;
              const farmerDoc=await firestoreRequest(env,"farmers/"+encodeURIComponent(farmerMobile)).catch(()=>null);
              if(farmerDoc?.fields){
                const farmerData=Object.fromEntries(Object.entries(farmerDoc.fields).map(([k,v])=>[k,fromFirestore(v)]));
                orderData.shopName=farmerData.farmName||farmerData.name||"FarmFresh Shop";
                orderData.shopAddress=farmerData.address||"";
                if(farmerData.storeLocation)orderData.storeLocation={...farmerData.storeLocation,storeName:orderData.shopName,address:orderData.shopAddress};
              }
            }
          }catch(e){console.warn("Could not attach seller store location:",e.message);}
        }
        // Validate and deduct stock before accepting an order.
        const requestedItems=Array.isArray(orderData.items)?orderData.items:[];
        const deductions=[];
        for (const item of requestedItems) {
          if (!item.productId) continue;
          let doc;
          try { doc=await firestoreRequest(env,"products/"+encodeURIComponent(item.productId)); }
          catch { return json({success:false,error:"This product is not available in the farmer's live product list. Please refresh the Shop and add an available product."},409,origin); }
          if(!doc?.fields) return json({success:false,error:"This product is no longer available. Please refresh the Shop and choose another product."},409,origin);
          const product=Object.fromEntries(Object.entries(doc.fields||{}).map(([k,v])=>[k,fromFirestore(v)]));
          const available=Number(product.stockQuantity ?? product.availableStock);
          if (!Number.isFinite(available)) continue;
          const quantity=Number(item.quantity||1);
          if (quantity<=0 || available<quantity) return json({success:false,error:"Stock unavailable for "+String(product.name||item.name||"this product")+". Available: "+available+" "+String(product.stockUnit||"units")},409,origin);
          deductions.push({id:item.productId,product,next:available-quantity});
        }
        for (const deduction of deductions) {
          await saveDocument(env,"products",deduction.id,{...deduction.product,stockQuantity:deduction.next,availableStock:deduction.next,updatedAt:new Date().toISOString()});
        }
        await saveDocument(env,"orders",id,orderData);
        // Delivery partners are contacted only after the farmer manually marks the order Packed.
        return json({success:true,id,status:"accepted",sellerStatus:"accepted",acceptedAt:orderCreatedAt,deliveryAssignment:"waiting_for_farmer_to_pack",storeLocation:orderData.storeLocation||null},200,origin);
      }
      if (path === "/orders/cancel-request" && request.method === "POST") {
        const orderId = String(body.orderId || "").trim();
        const reason = String(body.reason || "").trim().slice(0,500);
        if (!orderId) return json({success:false,error:"Please select an order."},400,origin);
        const current = await readDocumentWithVersion(env,"orders",orderId);
        if (!current?.data) return json({success:false,error:"Order not found."},404,origin);
        const order = current.data;
        const normalizeMobile = value => String(value||"").replace(/\D/g,"").slice(-10);
        if (normalizeMobile(order.customerMobile) !== normalizeMobile(mobile)) return json({success:false,error:"You can request cancellation only for your own order."},403,origin);
        if (["cancelled","delivered"].includes(String(order.status||"").toLowerCase())) return json({success:false,error:"This order is already completed or cancelled."},409,origin);
        if (order.cancellationRequest?.status === "pending") return json({success:true,status:"pending",message:"Your cancellation request is already waiting for the farmer."},200,origin);
        const now = new Date().toISOString();
        const cancellationRequest = {status:"pending",reason,requestedAt:now};
        await saveDocument(env,"orders",orderId,{...order,cancellationRequest,updatedAt:now});
        return json({success:true,status:"pending",orderId},200,origin);
      }
      if (path === "/orders" && request.method === "GET") {
        const normalizeMobile=value=>String(value||"").replace(/\D/g,"").slice(-10);
        // Customer tracking only needs this customer's orders. Farmer orders are
        // loaded separately through /seller/orders, so avoid scanning the full
        // project-wide orders collection on every tracking refresh.
        const customerOrders=await readCollectionByField(env,"orders","customerMobile",mobile);
        const legacyMobile=normalizeMobile(mobile);
        const legacyOrders=legacyMobile && legacyMobile!==mobile
          ? await readCollectionByField(env,"orders","customerMobile",legacyMobile)
          : [];
        const orderMap=new Map();
        for(const order of [...customerOrders,...legacyOrders]) orderMap.set(order.id,order);
        const mine=[...orderMap.values()].filter(o=>normalizeMobile(o.customerMobile)===normalizeMobile(mobile));
        for(const order of mine){
          const savedStore=order.storeLocation;
          const hasValidStore=savedStore&&savedStore.latitude!==null&&savedStore.latitude!==undefined&&savedStore.longitude!==null&&savedStore.longitude!==undefined&&Number.isFinite(Number(savedStore.latitude))&&Number.isFinite(Number(savedStore.longitude))&&Math.abs(Number(savedStore.latitude))<=90&&Math.abs(Number(savedStore.longitude))<=180;
          // New orders already store the shop name and valid map pin. Avoid repeated
          // seller/product reads on every two-second customer tracking poll.
          if(hasValidStore && order.shopName) continue;
          try{
            // Prefer the seller mobile already saved on the order. Older orders may
            // not have productId in every item, so use product lookup only as fallback.
            let farmerMobile=String(order.farmerMobile||order.sellerMobile||order.seller?.mobile||"").replace(/\D/g,"");
            if(!farmerMobile&&Array.isArray(order.items)){
              const product=order.items.find(item=>item?.productId);
              if(product?.productId){
                const productDoc=await firestoreRequest(env,"products/"+encodeURIComponent(product.productId)).catch(()=>null);
                farmerMobile=String(productDoc?.fields?.farmerMobile?.stringValue||"").replace(/\D/g,"");
              }
            }
            // Older cart/order records may not carry a usable productId.
            // Resolve the seller by an exact product-name match only when it identifies one seller.
            if(!farmerMobile&&Array.isArray(order.items)){
              const sellerMatches=new Set();
              for(const item of order.items){
                const itemName=String(item?.name||"").trim();
                if(!itemName)continue;
                const matchingProducts=await readCollectionByField(env,"products","name",itemName).catch(()=>[]);
                for(const product of matchingProducts){
                  if(product.farmerMobile)sellerMatches.add(String(product.farmerMobile).replace(/\D/g,""));
                }
              }
              if(sellerMatches.size===1)farmerMobile=[...sellerMatches][0];
            }
            if(farmerMobile){
              order.farmerMobile=order.farmerMobile||farmerMobile;
              let farmerDoc=await firestoreRequest(env,"farmers/"+encodeURIComponent(farmerMobile)).catch(()=>null);
              // Keep the original full mobile for Firestore document IDs (MSG91 may include country code).
              // Try the last 10 digits only as a compatibility fallback for older profiles.
              if(!farmerDoc?.fields?.storeLocation&&farmerMobile.length>10){
                farmerDoc=await firestoreRequest(env,"farmers/"+encodeURIComponent(farmerMobile.slice(-10))).catch(()=>null);
              }
              if(farmerDoc?.fields){
                const farmerData=Object.fromEntries(Object.entries(farmerDoc.fields).map(([k,v])=>[k,fromFirestore(v)]));
                order.shopName=farmerData.farmName||farmerData.name||order.shopName||"FarmFresh Shop";
                order.shopAddress=farmerData.address||order.shopAddress||"";
                if(farmerData.storeLocation&&!hasValidStore)order.storeLocation={...farmerData.storeLocation,storeName:order.shopName,address:order.shopAddress};
              }
            }
          }catch(e){console.warn("Store location lookup skipped:",e.message);}
        }
        return json({success:true,orders:mine},200,origin);
      }
      return json({ success: false, error: "Route not found" }, 404, origin);
    } catch (error) {
      const { message, status, category, retryAfter } = classifyWorkerError(error);
      const quotaFailure = category === "quota";
      const upstreamUnavailable = category === "upstream_unavailable";
      const authFailure = category === "authentication";
      const permissionFailure = category === "permission";
      console.error("FarmFresh Worker request failed", {
        path: requestUrl.pathname,
        method: request.method,
        category,
        status,
        message: message.slice(0, 220)
      });
      const response = json({
        success: false,
        error: quotaFailure
          ? "FarmFresh service quota is temporarily exhausted. Please retry shortly."
          : upstreamUnavailable
            ? "FarmFresh service is temporarily unavailable. Please retry shortly."
            : authFailure
              ? "Your secure session is no longer valid. Please login again."
              : permissionFailure
                ? "This action is not permitted."
                : message
      }, status, origin);
      if (retryAfter) response.headers.set("Retry-After", retryAfter);
      return response;
    }
  }
};
