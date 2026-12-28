# Firestore point-in-time shadow snapshot protocol (design only)

Status: proposed test-branch design. No Worker implementation, D1 mutation, fallback, or production deployment is authorized by this document.

## Decision

Do not use `documents.list` page tokens for a deletion-safe snapshot. The candidate protocol is Firestore REST `documents:runQuery` with one fixed `readTime` for every page and an explicit stable `ORDER BY __name__ ASC` plus `startAt` cursor. The query must be tested against the actual FarmFresh Firestore database before implementation.

Official API references:
- RunQuery request supports `readTime`; without Point-in-Time Recovery (PITR), it must be within the past one hour: https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/runQuery
- StructuredQuery supports `orderBy`, `startAt`, and `limit`; cursors avoid offset-based pagination: https://firebase.google.com/docs/firestore/reference/rest/v1/StructuredQuery
- Firestore query cursor pagination overview: https://firebase.google.com/docs/firestore/query-data/query-cursors

## Proposed scan protocol

1. **Start a candidate generation.** Acquire the existing per-collection lease/fencing token. Create a candidate generation distinct from the currently promoted generation. Record a single RFC 3339 `readTime` with microsecond precision, scan start time, and a hard expiry before the one-hour API window ends. Do not change the active generation.
2. **Read deterministic pages.** For every page call `runQuery` against exactly one collection, with `readTime` unchanged, `orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }]`, `limit: 100`, and (after page one) a `startAt` cursor containing the last returned document reference with `before: false`. Persist the last full document resource name as the cursor. Never use offset pagination.
3. **Validate every page.** Require a successful response, valid document names, strictly increasing names, no duplicate IDs, at most 100 returned documents, and the same requested readTime. Treat malformed/empty/truncated responses, a changed cursor, lease loss, timeout, quota, or permission failure as a failed candidate. The page writes and cursor checkpoint must commit atomically in D1.
4. **Enforce snapshot expiry.** Every page must reuse the original readTime. If the scan cannot finish while that timestamp is still accepted by Firestore, abandon the candidate and restart from page one with a new generation/readTime. Never continue a partially copied generation using a newer readTime.
5. **Reconcile deletions only after complete snapshot.** Because every page represents the same point in time and the scan reached the terminal page, rows in the previous promoted generation that were not seen in the candidate snapshot can be marked as absent-at-readTime (tombstones). Do not physically delete rows during the scan. Tombstone generation, readTime, and prior version metadata must be retained for audit/rollback.
6. **Verify before promotion.** Run full candidate-vs-Firestore verification using the same readTime, not a sample. Verify counts, unique IDs, document updateTime and canonical payload hash; require zero missing, extra, duplicate, or mismatched records. If the API cannot verify at the same readTime, the candidate is not promotable.
7. **Promote atomically.** In one D1 transaction/batch guarded by the current lease and fencing token, mark the candidate verified and switch the active-generation pointer. Keep the prior generation available for rollback. A partial or failed candidate must never become active.
8. **Freshness gate.** A promoted snapshot is still only a historical snapshot. Before any read-only fallback, enforce a maximum age and a clearly documented stale-data policy per endpoint. Do not use stale snapshots for live order status, stock, customer balances, COD, wallet, payouts, settlements, OTP, or delivery assignment.

## Required implementation and test gates

- Confirm Firestore Standard/edition behavior and `readTime` acceptance with a harmless test collection on the actual project. Do not assume PITR is enabled; design for the one-hour limit.
- Confirm the REST `runQuery` response parsing and reference-value encoding in the Worker runtime.
- Test empty collection, exactly 100 documents, 101 documents, multiple pages, IDs with special characters, concurrent create/update/delete during scan, and a document deleted after readTime.
- Test interruption/resume with the same readTime, readTime expiry, lease expiry/takeover, stale worker fencing, duplicate page replay, D1 batch failure, malformed Firestore response, and quota exhaustion.
- Prove the query is complete and deterministic for every allowlisted collection. Collection-specific query constraints or unsupported data shapes must fail closed.
- Measure Firestore reads, D1 writes, Worker duration, and the one-hour completion margin at realistic collection sizes. If a full snapshot cannot finish safely inside the window, this protocol is not usable without a separately reviewed PITR/trigger/export design.
- Review sensitive fields before any collection is copied. Financial collections remain blocked until a field-level schema and redaction review is approved.
- Keep all mutations on Firestore. This design does not create dual-write, replay, idempotency, or write failover.

## Non-goals

This design does not promise unlimited free capacity, zero downtime, or automatic quota bypass. A snapshot may be too old for live operations, and Firestore quota exhaustion may prevent both replication and verification. In those cases the safe behavior is to fail closed and report temporary unavailability, not to claim an order/payment succeeded.
