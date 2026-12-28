# Shadow replication consistency gate (test-only)

## Current behavior

- Each invocation copies at most 100 Firestore documents into D1.
- A single D1 batch atomically commits that page's document upserts and pagination cursor.
- A completed pagination pass is recorded as `copied_unverified`; collection state is `error`, run status is `failed`, and `fallbackEligible` remains `false`.
- The copier does not delete or tombstone D1 rows.
- The bounded comparison endpoint checks only explicitly supplied IDs. It is diagnostic sampling, not collection-wide proof.

## Why deletion reconciliation is not enabled

Firestore's paginated list operation does not provide a collection-wide snapshot token reusable across every page request. While a scan runs, documents may be created, updated, or deleted. Therefore, absence from one pass is not sufficient evidence that a D1 row is obsolete. A second successful pass is not, by itself, an atomic snapshot guarantee.

The `last_seen_generation` field is currently an observation marker only. It must not be used to delete or hide rows, or treated as proof of completeness.

## Candidate snapshot design\n\nA proposed fixed-\`readTime\` + stable \`__name__\` cursor protocol is documented in [firestore-point-in-time-shadow-snapshot-protocol.md](./firestore-point-in-time-shadow-snapshot-protocol.md). It is design-only and must be validated against the actual Firebase project before code is written.\n\n## Required gates before fallback can be considered

1. Define a consistency protocol that detects concurrent writes/deletes across the collection, or document a bounded-staleness model with a safe recovery procedure.
2. Prove all supported collections can be enumerated within free-tier limits and pagination resumes without gaps.
3. Reconcile deletes only from authoritative deletion evidence; never infer deletion solely from absence in a paginated scan.
4. Compare all required records and versions, not a small sample; fail closed on mismatch, permission error, quota error, timeout, or incomplete scan.
5. Test concurrent create/update/delete cases, interrupted pages, repeated runs, empty collections, and D1 write failures.
6. Keep order, stock, COD, wallet, payout, and settlement mutations on Firestore until an independently reviewed consistency and recovery design exists.

## Deployment boundary

This work is test-only. It must not be merged into `main` or deployed to the production Worker. No production app or business workflow is changed.


## Additional race and failure gates

7. Do not run two replication workers for the same collection/generation concurrently. The current copier has no lease or compare-and-swap claim around the page cursor; two invocations can read the same cursor and race to advance it. A D1 batch makes one invocation's page writes atomic, but does not serialize separate invocations.
8. Treat upstream pagination errors, document decode errors, and D1 batch errors as failed invocations. The cursor must not advance unless the matching page writes and checkpoint commit together.
9. Before introducing concurrent workers, add a per-collection lease/fencing token and conditional checkpoint update, then test expired leases, stale workers, duplicate page replay, and out-of-order completion.
10. A generation marker must remain diagnostic until a complete, race-safe inventory protocol exists. Never use `last_seen_generation` to infer deletes while writes can occur during the scan.
