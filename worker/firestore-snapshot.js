// Firestore fixed-readTime query primitives for the test-only shadow snapshot path.
// Not wired to production routes. Callers must persist readTime and cursor per generation.
const COLLECTION_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const MAX_PAGE_SIZE = 100;

export function validateSnapshotReadTime(readTime, nowMs = Date.now(), maxAgeMs = 55 * 60 * 1000) {
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1) throw new Error("Snapshot clock or maximum age is invalid.");
  if (typeof readTime !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(readTime)) {
    throw new Error("Snapshot readTime must be RFC3339 UTC with microsecond precision.");
  }
  const parsed = Date.parse(readTime);
  const calendarValid = Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === readTime.slice(0, 19);
  if (!calendarValid || parsed > nowMs || nowMs - parsed > maxAgeMs) {
    throw new Error("Snapshot readTime is expired or outside the safe execution window.");
  }
  return readTime;
}

export function buildFirestoreSnapshotQuery({ projectId, collection, readTime, cursorName = "", pageSize = 100, nowMs = Date.now() }) {
  if (typeof projectId !== "string" || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new Error("Invalid Firestore project ID.");
  if (typeof collection !== "string" || !COLLECTION_RE.test(collection)) throw new Error("Invalid Firestore collection.");
  validateSnapshotReadTime(readTime, nowMs);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) throw new Error("Snapshot page size must be between 1 and 100.");
  const query = {
    structuredQuery: {
      from: [{ collectionId: collection }],
      orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
      limit: pageSize
    },
    readTime
  };
  if (cursorName) {
    const prefix = `projects/${projectId}/databases/(default)/documents/${collection}/`;
    if (typeof cursorName !== "string" || !cursorName.startsWith(prefix) || cursorName.length <= prefix.length || cursorName.slice(prefix.length).includes("/")) {
      throw new Error("Snapshot cursor must be a full document name in the selected collection.");
    }
    query.structuredQuery.startAt = {
      values: [{ referenceValue: cursorName }],
      before: false
    };
  }
  return query;
}

export function parseFirestoreSnapshotPage(response, { projectId, collection, readTime, previousCursor = "", pageSize = 100 }) {
  if (!Array.isArray(response)) throw new Error("Firestore runQuery response must be an array.");
  if (typeof readTime !== "string") throw new Error("A fixed Firestore snapshot readTime is required.");
  const prefix = `projects/${projectId}/databases/(default)/documents/${collection}/`;
  const documents = [];
  let done = false;
  for (let index = 0; index < response.length; index++) {
    const item = response[index];
    if (!item || typeof item !== "object" || item.error) throw new Error("Firestore runQuery returned an invalid or failed response item.");
    if (item.readTime && item.readTime !== readTime) throw new Error("Firestore snapshot response readTime did not match the requested snapshot.");
    if (done) throw new Error("Firestore snapshot returned data after its terminal done marker.");
    if (item.document) {
      const name = item.document.name;
      if (typeof name !== "string" || !name.startsWith(prefix) || name.length <= prefix.length || name.slice(prefix.length).includes("/")) {
        throw new Error("Firestore snapshot returned a document outside the requested collection.");
      }
      if (documents.length >= pageSize) throw new Error("Firestore snapshot page exceeded its requested limit.");
      const previous = documents.at(-1)?.name || previousCursor;
      if (previous && name <= previous) throw new Error("Firestore snapshot document names are not strictly increasing.");
      documents.push(item.document);
    }
    if (item.done === true) {
      if (index !== response.length - 1) throw new Error("Firestore snapshot terminal done marker must be the final response item.");
      if (item.readTime !== readTime) throw new Error("Firestore snapshot terminal marker must confirm the exact requested readTime.");
      done = true;
    }
  }
  if (!done) throw new Error("Firestore runQuery response did not include its terminal done marker.");
  const lastName = documents.at(-1)?.name || previousCursor;
  return { documents, nextCursor: documents.length === pageSize ? lastName : "", scanComplete: documents.length < pageSize, readTime };
}


// Executes one read-only runQuery page. Fetch and token creation are injected so
// tests can verify the exact REST contract without credentials or network access.
export async function fetchFirestoreSnapshotPage({
  projectId, collection, readTime, cursorName = "", pageSize = 100,
  accessToken, fetchImpl = fetch, nowMs = Date.now()
}) {
  if (typeof accessToken !== "string" || !accessToken.trim()) throw new Error("Firestore access token is required.");
  if (typeof fetchImpl !== "function") throw new Error("Firestore fetch adapter is unavailable.");
  const query = buildFirestoreSnapshotQuery({ projectId, collection, readTime, cursorName, pageSize, nowMs });
  const endpoint = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(query)
  });
  if (!response?.ok) {
    const detail = await response?.text?.().catch(() => "") || "";
    throw new Error(`Firestore snapshot runQuery failed with HTTP ${response?.status || 0}: ${detail.slice(0, 240)}`);
  }
  const payload = await response.json();
  return parseFirestoreSnapshotPage(payload, { projectId, collection, readTime, previousCursor: cursorName, pageSize });
}
