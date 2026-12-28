# Replication lease and fencing (test-only)

## Implemented in the isolated test branch
- One lease row per source collection in `firestore_shadow_replication_leases`.
- Atomic lease acquisition with `INSERT ... ON CONFLICT ... WHERE lease_expires_at <= now RETURNING fencing_token`.
- A new owner increments the previous fencing token. Normal release expires the row instead of deleting it, preserving monotonic fencing tokens.
- Every shadow document upsert and collection/run checkpoint is conditional on the current owner, fencing token, and unexpired lease.
- Checkpoint result metadata is inspected; a zero-change checkpoint is treated as a lost lease, never as success.
- Release is conditional on owner + fencing token, so a stale invocation cannot release a successor's lease.
- Lease release happens in `finally`; failed Firestore fetch/decode and D1 batch errors do not advance the cursor.
- Page size remains capped at 100 documents.

## Concurrency behavior
A second invocation cannot acquire a live lease. An expired lease can be reclaimed, which increments the fencing token. If the old invocation later resumes, its conditional document writes/checkpoint no longer match the current owner/token; it fails closed. Lease expiry is checked again by SQL at write time.

## Tests added
- normal bounded page and fenced checkpoint
- completed scan remains ineligible for fallback
- invalid collection and oversized page rejection
- Firestore fetch/decode/D1 batch failure handling
- live lease exclusion
- expired lease takeover, fencing-token increment, stale checkpoint rejection, and stale release protection
- read-only sample comparison behavior

## Remaining verification and safety gates
- These are unit/fake-D1 tests; they do not substitute for running the actual Cloudflare D1 migration and concurrency test against the isolated `farmfresh_shadow` database.
- The migration `migrations/0002_shadow_replication_leases.sql` has been added but has NOT been applied to D1.
- Verify Cloudflare D1 supports the exact conditional `RETURNING` and `INSERT ... SELECT ... ON CONFLICT` statements under the deployed SQLite version before any real test invocation.
- Firestore paginated scans are still not repeatable snapshots; deletion reconciliation and a durable change journal remain unimplemented.
- No fallback reads/writes, orders, payments, wallets, or settlements are enabled.
- Do not apply this migration to production, merge the test branch, or deploy the production Worker without the remaining verification and explicit release approval.
