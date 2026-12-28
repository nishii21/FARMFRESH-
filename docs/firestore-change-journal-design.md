# Firestore change journal and safe D1 reconciliation design

Status: DESIGN ONLY — test branch; not implemented; no production behavior changes.

## Decision

Do not infer deletion from a document being absent in a later paginated collection scan. Firestore's paginated list API does not provide a collection-wide snapshot that spans page requests. A second scan is not an atomic snapshot either.

The only acceptable path to deletion-aware replication is an authoritative change journal written atomically with every source mutation. The D1 shadow remains ineligible for fallback until journal coverage is proven complete.

## Proposed protocol

1. Introduce a Firestore collection named `_shadowChangeJournal`. Each journal document has a globally unique event ID and immutable fields: collection, documentId, operation (upsert/delete), source update/version marker, event time, schema version, and (for upsert) the exact post-write document payload or a reference that can be read while still retained.
2. Every create/update/delete must write the business document and its journal event in the SAME Firestore Commit transaction/batch. A journal event must never be written before or after the business mutation in a separate request. If the atomic commit fails, neither change may be visible.
3. Deletes must write a tombstone journal event in that same commit. Never create a tombstone merely because a document was not seen in a list scan.
4. The D1 consumer reads journal events in a stable ordered sequence using a durable checkpoint. Apply each event idempotently in one D1 batch: upsert the exact payload, or delete/mark the exact document tombstoned; advance the checkpoint in that same batch.
5. Retain journal events until D1 has acknowledged them and a separately defined recovery/retention window has elapsed. A missing checkpoint, expired cursor, journal gap, malformed event, unknown schema, or failed batch must stop replication and keep fallback disabled.
6. Use a monotonic sequence allocated by a single serialized writer/allocator or another Firestore-supported ordering mechanism with a proven no-gap contract. Do not assume event timestamps alone are unique or totally ordered.
7. Keep a periodic full inventory comparison as an independent audit, not as the deletion authority. Any mismatch blocks readiness and triggers repair/replay from an authoritative source.

## Critical migration requirement

The current Worker has many independent Firestore mutation paths (orders, products/stock, farmer and delivery-partner records, COD, wallets, withdrawals, verification, and admin actions). All of them must be routed through one audited mutation helper or individually converted to atomic Firestore commits. A partial journal is worse than no journal because it can make D1 look current while silently omitting writes.

Before coding this protocol, inventory every Firestore write call and prove that no direct PATCH/DELETE/create path bypasses the journal. Read-only operations must not emit events. Existing data needs a controlled baseline plus a cutover barrier so events cannot be missed between baseline scan and journal consumption.

## Required tests before any readiness claim

- Atomicity: business write and journal event both commit, or neither commits.
- Create/update/delete: each operation yields exactly one durable event.
- Idempotency: replaying an event does not change the final result.
- Ordering: concurrent writes to the same document cannot be applied out of order.
- Gap detection: missing, duplicated, malformed, or expired sequence/checkpoint fails closed.
- Crash recovery: crash before D1 batch, during batch, and after batch but before response.
- Baseline cutover: writes/deletes concurrent with initial inventory are neither lost nor resurrected.
- Coverage: static inventory and runtime tests prove every mutation route uses the journal.
- Quota/outage: Firestore 429/503, D1 failure, and recovery never advance checkpoints incorrectly.
- Security: journal writes and consumer endpoint are server-only; clients cannot forge events.

## Explicit non-goals

- No journal collection is created by this document.
- No Firestore write path is modified.
- No D1 row is deleted or marked as a tombstone.
- No fallback/read routing is enabled.
- No production Worker, Pages app, order, payment, COD, wallet, or settlement behavior changes.

## Readiness rule

Until every gate above passes on isolated test infrastructure, report replication as copied-but-unverified and keep `fallbackEligible: false`. A design document or green syntax test is not proof of complete replication.
