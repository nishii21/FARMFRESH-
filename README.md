# FARMFRESH-
FarmFresh – Agricultural Marketplace

## Test-only Firestore quota resilience status

The branch `farmfresh-quota-failover-test-20261227` contains quota/error handling and isolated D1 shadow groundwork only. It is **not approved for merge or production deployment**.

### Current safeguards
- Firestore quota exhaustion is classified as HTTP 429; transient upstream/network failures are classified as HTTP 503 with `Retry-After`.
- Automatic retries are restricted to read-only GET and Firestore `:runQuery` requests. Mutations are not automatically retried.
- Shadow replication has an empty approved-collection allowlist. No collection is currently copied into D1 by the replication path.
- Snapshot generation fails closed before D1 access for every collection. Product snapshot records pass through a strict allowlisted field projection; unknown, contact, location, image, payment, and other unreviewed fields are rejected before serialization.
- Test-only snapshot entry points require a collection-scoped lease and matching fencing token. Every snapshot D1 insert/upsert, checkpoint, reconciliation, and promotion statement also checks the exact owner/token/expiry in SQL against D1's current time; a stale or expired worker cannot advance the candidate. Staging still fails closed: the products projection and fixed-readTime parser exist, but the multi-page orchestration, full D1 integration, and privacy review are not approved.
- Financial collections, including `deliveryWalletTransactions`, `deliveryWithdrawals`, and `codCollections`, remain explicitly excluded.
- The isolated test Worker and Pages branch previews are not production cutovers.

### Required gates before any D1 snapshot staging
1. Extend and review the strict field-level projection for every proposed collection. A products-only projection exists and rejects unknown, personal/contact/location/image/payment fields; no collection is approved yet.
2. Wire the Firestore page reader to snapshot generation and prove every page reuses one immutable `readTime`. The parser requires the final `done` marker to confirm that exact timestamp and returns the same timestamp with each parsed page. It is not yet wired into an end-to-end snapshot runner.
3. Per-collection leases use monotonically increasing fencing tokens. Snapshot inserts/upserts, checkpoints, reconciliation, and promotion SQL each check exact owner/token/expiry against D1's current time.
4. Candidate freshness and fixed `readTime` are rechecked before reconciliation and promotion. Failed candidate generation numbers are never reused. Full D1 integration proof is still pending.
5. Expand adversarial D1-backed tests to cover lease expiry during a batch, duplicate/out-of-order pages, incomplete scans, projection leaks, failed promotion, and full-page pagination edge cases. Existing tests cover stale owner/token rejection and incomplete candidate non-promotion.
6. Run isolated D1 integration tests against the actual `farmfresh_shadow` schema and review results before considering any production read path. CI now includes an optional read-only remote schema query when Cloudflare credentials are already configured as GitHub Actions secrets; it performs no D1 writes.

### Production restrictions
- Do not merge this test branch or deploy its Worker to production without explicit release approval.
- Do not enable D1 fallback or route order, payment, wallet, COD, settlement, or other mutations to D1.
- A passing test suite does not prove live Firestore-to-D1 replication, snapshot consistency, or quota failover. Production remains on its existing primary data path.
