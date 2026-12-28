# FARMFRESH-
FarmFresh – Agricultural Marketplace

## Test-only Firestore quota resilience status

The branch `farmfresh-quota-failover-test-20261227` contains quota/error handling and isolated D1 shadow groundwork only. It is **not approved for merge or production deployment**.

### Current safeguards
- Firestore quota exhaustion is classified as HTTP 429; transient upstream/network failures are classified as HTTP 503 with `Retry-After`.
- Automatic retries are restricted to read-only GET and Firestore `:runQuery` requests. Mutations are not automatically retried.
- Shadow replication has an empty approved-collection allowlist. No collection is currently copied into D1 by the replication path.
- Snapshot generation fails closed before D1 access for every collection. Product snapshot records pass through a strict allowlisted field projection; unknown, contact, location, image, payment, and other unreviewed fields are rejected before serialization.
- Test-only snapshot entry points require a collection-scoped lease and matching fencing token. Every snapshot D1 insert/upsert, checkpoint, reconciliation, and promotion statement also checks the exact owner/token/expiry in SQL against D1's current time; a stale or expired worker cannot advance the candidate. Staging still fails closed until privacy projection and same-readTime verification are implemented and reviewed.
- Financial collections, including `deliveryWalletTransactions`, `deliveryWithdrawals`, and `codCollections`, remain explicitly excluded.
- The isolated test Worker and Pages branch previews are not production cutovers.

### Required gates before any D1 snapshot staging
1. Define and review a strict field-level projection for each proposed collection. Reject unknown fields and test that personal/contact/location/payment fields cannot enter D1.
2. Read every page using one immutable Firestore `readTime`; the query parser now rejects mismatched per-item timestamps and requires the final `done` marker to confirm the exact requested `readTime`. The caller must persist and reuse that same timestamp for every page.
3. Add a per-collection lease with monotonically increasing fencing tokens. Every D1 write, checkpoint, reconciliation, and promotion must prove the current unexpired token.
4. Verify the complete candidate snapshot and its freshness before reconciling deletions or promoting a generation. Partial, stale, failed, or mismatched scans must leave the active generation untouched.
5. Add adversarial tests for stale workers, lease expiry, duplicate/out-of-order pages, readTime mismatch, incomplete scans, projection leaks, and failed promotion.
6. Run isolated D1 integration tests and review the resulting data before considering any production read path.

### Production restrictions
- Do not merge this test branch or deploy its Worker to production without explicit release approval.
- Do not enable D1 fallback or route order, payment, wallet, COD, settlement, or other mutations to D1.
- A passing test suite does not prove live Firestore-to-D1 replication, snapshot consistency, or quota failover. Production remains on its existing primary data path.
