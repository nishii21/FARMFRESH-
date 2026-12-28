# Shadow replication consistency gate (test-only)

## Current verified behavior

- Each invocation copies at most 100 Firestore documents into D1.
- A single D1 batch atomically commits that page's document upserts and pagination cursor.
- A completed pagination pass is recorded as `copied_unverified`; the collection state is `error`, the run is `failed`, and `fallbackEligible` remains `false`.
- The copier does not delete or tombstone D1 rows.
- The bounded comparison endpoint checks only explicitly supplied document IDs. It is a diagnostic sample, not a collection-wide proof.

## Why deletion reconciliation is not enabled

Firestore's paginated list operation does not provide a collection-wide snapshot token that can be reused across all page requests. While a scan is running, a document may be created, updated, or deleted. Therefore, a missing ID in one pass is not sufficient evidence that a D1 row is obsolete, and a successful second pass is not by itself an atomic snapshot guarantee.

The `last_seen_generation` field is currently an observation marker only. It must not be used to delete or hide rows, and it must not be treated as proof of completeness.

## Required gates before any fallback can be considered

1. Define a consistency protocol that can detect concurrent writes/deletes for the entire collection, or explicitly accept and quantify a bounded-staleness model with a safe recovery procedure.
2. Prove that every supported collection can be enumerated within free-tier limits and that pagination resumes without gaps.
3. Reconcile deletes only from authoritative deletion evidence; never infer deletion solely from absence in a paginated scan.
4. Compare all required records and versions, not a small sample, and fail closed on any mismatch, permission error, quota error, timeout, or incomplete scan.
5. Test concurrent create/update/delete cases, interrupted pages, repeated runs, empty collections, and D1 write failures.
6. Keep all order, stock, COD, wallet, payout, and settlement mutations on Firestore until an independently reviewed consistency and recovery design exists.

## Deployment boundary

This branch is test-only. It must not be merged into `main` or deployed to the production Worker as part of this work. No production app or business workflow is changed.
