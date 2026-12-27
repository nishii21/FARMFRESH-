# FarmFresh Free-Quota Resilience Plan

Status: test-branch implementation in progress; no production runtime changes or deployment.

## Non-negotiable constraints
- Preserve all four existing app UIs, routes, PWA install identity, login/session behavior, alerts, order lifecycle, COD controls, wallets, and farmer settlements.
- Keep Firebase on Spark and use only genuinely free service tiers.
- Do not route financial/order writes to a second database until replication, idempotency, conflict handling, and recovery are proven.
- Do not deploy from this branch to production.

## Current architecture findings
- Customer, Farmer, Delivery Partner, and Admin apps call the same Cloudflare Worker API.
- The Worker uses Firestore as its shared operational database.
- Firestore access obtains a Google OAuth access token for each Worker request path that calls Firestore; token acquisition itself makes an external request.
- The Worker classifies caught quota errors as HTTP 429, transient upstream/network errors as HTTP 503, authentication failures as HTTP 401/403, and other application errors as HTTP 400.
- The Worker has a full-collection pagination helper (up to 20 pages x 100 docs). Several Admin views call it for orders, wallet transactions, withdrawals, drivers, and settlement-related data. This can create avoidable read volume as collections grow.
- Partner offer dispatch reads online drivers and performs per-driver COD collection queries. This can fan out into many Firestore reads.
- The customer app polls active order data, the farmer app polls orders, and the delivery app polls offers. These are business-critical and must not be slowed indiscriminately.

## Safe implementation phases

### Phase 1 — Diagnose and reduce Firestore consumption
1. Introduce typed error classification for Firestore HTTP status and Google error status (RESOURCE_EXHAUSTED, permission/authentication, transient 5xx, network).
2. Return correct API statuses: quota/rate limit as 429 (with Retry-After), transient upstream failure as 503, auth as 401/403, validation as 4xx.
3. Implemented on the test branch: bounded retries (up to 3 attempts, short fixed delays) for Firestore GET requests after network failures and HTTP 5xx only. Quota responses are not retried. Non-idempotent writes are never automatically retried. Remaining: validate route-level behavior and add targeted tests; jitter is not yet implemented.
4. Replace Admin full-collection reads with bounded, filtered, paginated queries and indexes where supported; preserve the current response shape expected by each Admin page.
5. Reduce partner-dispatch fan-out with a query strategy that preserves the COD-block rule and offer fairness.
6. Cache only safe, non-sensitive reference/configuration data at the Worker edge with short TTLs; do not cache live order status, balances, COD state, or payment confirmation.
7. Add privacy-safe counters for route, status class, latency, and read/write operation counts. Never log OTPs, tokens, customer data, phone numbers, addresses, payment references, or document contents.

### Phase 2 — Build and validate a D1 shadow data model
1. Create D1 only as a test/shadow store first; do not make it a live fallback for writes.
2. Define normalized tables and indexes for orders, order events, products/stock, farmer/driver profiles, COD collections, wallet transactions, withdrawals, settlements, and verification metadata.
3. Use stable Firestore document IDs as external IDs and add idempotency keys/version fields.
4. Design a reliable replication/reconciliation mechanism. Firestore and D1 do not share a transaction, so naive dual writes can diverge. Reconciliation must detect missing, duplicate, stale, and conflicting records.
5. Compare D1 shadow reads against Firestore results without changing app responses. Report mismatches before any cutover.
6. Exclude private selfie/photo blobs from D1; preserve existing storage/security handling.

### Phase 3 — Controlled failover and automatic recovery
1. Permit read-only fallback only for endpoints proven safe and only when the shadow data is fresh enough.
2. Do not accept order, stock, COD, wallet, settlement, cancellation, or delivery-state writes on D1 until durable write capture and replay/reconciliation are proven end-to-end.
3. Use a circuit breaker with cooldown and health checks; automatically prefer Firestore again only after successful checks and reconciliation.
4. If both providers are unavailable or data freshness cannot be guaranteed, show a clear temporary-unavailable response rather than claim success or risk financial/order data loss.
5. Test duplicate requests, concurrent order updates, stock races, COD settlement, partner acceptance, farmer payout, quota reset, and rollback before enabling production failover.

## Current test-branch implementation\n- Worker error classification returns 429 for quota, 503 for transient upstream/network failures, 401/403 for auth/permission errors, and 400 for other application errors.\n- Firestore GET operations retry up to two times after network failures or HTTP 500/502/503/504. Writes are attempted once. This protects only transient read failures; it is not database failover and cannot overcome exhausted Firestore quota.\n- No D1 database, replication, frontend retry layer, or automatic provider switching has been implemented.\n\n## Release gates
- No changes to app HTML/UI or PWA manifests are needed for Worker-only optimizations.
- Run static checks and route contract tests against all four apps.
- Verify customer order placement/cancellation/tracking, farmer accept/pack, partner offer/accept/deliver, Admin COD receipt, wallet and settlement flows.
- Deploy only after review, explicit release approval, and a documented rollback path.
- The GitHub workflow deploys the Worker on pushes to main; commits on this test branch do not deploy the Worker.

## Limitations
A free-tier secondary database does not create unlimited capacity or guaranteed uptime. If both providers exhaust their quotas, if the shadow copy is stale, or if the replication path is unavailable, safe automatic write failover cannot be guaranteed. The goal is lower usage, clearer diagnosis, safe read resilience where proven, and automatic return to the primary after quota recovery—not an unsafe promise of 100% uptime.