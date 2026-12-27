# FarmFresh Free-Quota Resilience Plan

Status: test-branch groundwork in progress; production remains unchanged and no production deployment has occurred.

## Non-negotiable constraints
- Preserve all four existing app UIs, routes, PWA install identity, login/session behavior, alerts, order lifecycle, COD controls, wallets, and farmer settlements.
- Keep Firebase on Spark and use only genuinely free service tiers.
- Do not route financial/order writes to a second database until replication, idempotency, conflict handling, and recovery are proven.
- Do not deploy from this branch to production.

## Current architecture findings
- Customer, Farmer, Delivery Partner, and Admin apps call the same Cloudflare Worker API.
- The Worker uses Firestore as its shared operational database.
- The Worker now caches the short-lived Google OAuth access token in isolate memory, refreshes it with a one-minute safety margin, and coalesces concurrent refreshes. This reduces repeated OAuth token exchanges; it does not reduce Firestore document reads/writes or remove Firestore quota limits.
- The Worker classifies caught quota errors as HTTP 429, transient upstream/network errors as HTTP 503, authentication failures as HTTP 401/403, and other application errors as HTTP 400.
- The Worker has a full-collection pagination helper (up to 20 pages x 100 docs). Several Admin views call it for orders, wallet transactions, withdrawals, drivers, and settlement-related data. This can create avoidable read volume as collections grow.
- Partner offer dispatch reads online drivers and performs per-driver COD collection queries. This can fan out into many Firestore reads.
- The customer app polls active order data, the farmer app polls orders, and the delivery app polls offers. These are business-critical and must not be slowed indiscriminately.

## Safe implementation phases

### Phase 1 — Diagnose and reduce Firestore consumption
1. Introduce typed error classification for Firestore HTTP status and Google error status (RESOURCE_EXHAUSTED, permission/authentication, transient 5xx, network).
2. Return correct API statuses: quota/rate limit as 429 (with Retry-After), transient upstream failure as 503, auth as 401/403, validation as 4xx.
3. Implemented on the test branch: bounded retries (up to 3 attempts, short fixed delays) for Firestore GET requests after network failures and HTTP 5xx only. Quota responses are not retried. Non-idempotent writes are never automatically retried. Also implemented: per-isolate Google OAuth token caching with a one-minute expiry safety margin and concurrent refresh coalescing. Unit tests cover the expiry boundary; live credential/runtime behavior still needs test-environment verification. Jitter is not yet implemented.
4. Replace Admin full-collection reads with bounded, filtered, paginated queries and indexes where supported; preserve the current response shape expected by each Admin page.
5. Reduce partner-dispatch fan-out with a query strategy that preserves the COD-block rule and offer fairness.
6. Cache only safe, non-sensitive reference/configuration data at the Worker edge with short TTLs; do not cache live order status, balances, COD state, or payment confirmation.
7. Add privacy-safe counters for route, status class, latency, and read/write operation counts. Never log OTPs, tokens, customer data, phone numbers, addresses, payment references, or document contents.

### Phase 2 — Build and validate a D1 shadow data model
1. Completed foundation: created the Cloudflare D1 database `farmfresh_shadow`, ran the initial schema, and verified the document table plus both secondary indexes. The database is currently empty.
2. Completed isolation: `wrangler.toml` binds `SHADOW_DB` only in `[env.test]` under the separate Worker name `farmfresh-api-test`; root/production has no D1 binding. CI checks this isolation and runs a Wrangler dry-run only.
3. Keep D1 as a test/shadow store only; do not make it a live fallback for writes.
4. Define normalized tables and indexes for orders, order events, products/stock, farmer/driver profiles, COD collections, wallet transactions, withdrawals, settlements, and verification metadata.
5. Use stable Firestore document IDs as external IDs and add idempotency keys/version fields.
6. Design a reliable replication/reconciliation mechanism. Firestore and D1 do not share a transaction, so naive dual writes can diverge. Reconciliation must detect missing, duplicate, stale, and conflicting records.
7. Compare D1 shadow reads against Firestore results without changing app responses. Report mismatches before any cutover.
8. Exclude private selfie/photo blobs from D1; preserve existing storage/security handling.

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
## API retry audit (test branch, read-only inspection)
- Customer app: API calls are made directly from multiple functions; no shared bounded retry wrapper is present. Product loading has a local cache fallback, but order/status/support/OTP paths handle errors individually.
- Farmer app: a shared `api(path, opts)` helper exists, but the inspected helper performs one fetch and does not implement bounded 429/503 retry. Other customer/farmer registration flows in the shared customer page also use direct fetch calls.
- Delivery Partner app: wallet and most route calls use direct fetch/helper calls. Offer/order polling catches quota errors and applies a 30-second polling backoff; this is not a general API retry policy.
- Admin app: the shared `api(path, options)` helper performs one fetch and throws on non-success; no bounded retry/backoff is present.
- Safety decision: do not automatically retry POST/PATCH/DELETE mutations (including order creation, offer acceptance, COD, wallet, payout, or settlement). Only explicitly read-only operations may be retried, and only after confirming the route is read-only and idempotent.
- No frontend retry changes were made during this audit because the apps contain direct fetch calls and mixed GET/POST semantics; a blanket wrapper could replay financial or order mutations.
- D1 `farmfresh_shadow` has now been created in Cloudflare, and its document and replication-bookkeeping schemas were applied manually in the D1 Console. The `[env.test]` Worker configuration has a test-only D1 binding; production/root configuration has no D1 binding. No data replication or fallback routing is active.
- This audit is source inspection, not runtime/CI verification. Test branch remains unmerged and not deployed.


## Test-only follow-up (2026-12-27)
- Extracted the Worker read-retry decision and error classification into pure named helpers so their policy can be tested without live Firebase credentials.
- Added Node built-in tests covering GET and read-only :runQuery retries, exclusion of POST/PATCH/DELETE writes, transient 5xx handling, quota 429 precedence (including RESOURCE_EXHAUSTED reported with HTTP 403), and distinct auth/permission/application errors.
- Added a dedicated GitHub Actions workflow that runs Worker syntax validation and the resilience tests. It does not deploy the Worker.
- Added migrations/0001_shadow_documents.sql as the D1 shadow-store schema foundation. The user provisioned `farmfresh_shadow` and applied its initial document schema in Cloudflare; it remains empty and unused for app traffic.
- Admin read reduction is not yet implemented: changing collection reads requires cursor pagination and matching Admin UI handling, plus response-contract and financial-ledger tests. A silent cap would hide historical orders or money records and is unsafe.
- D1 replication and automatic failover remain blocked on a verified replication trigger/queue, replay and reconciliation tests, and an explicit safe read-only endpoint allowlist. No order, stock, COD, wallet, payout, cancellation, or settlement writes may be failed over.
- Release status: test branch only; do not merge or deploy to production. The new tests must pass before the next implementation phase.


## OAuth request reduction (test branch, 2026-12-27)
- Added an in-memory per-Worker-isolate cache for the Firebase Google OAuth access token.
- Refresh starts when the token has one minute or less remaining; concurrent requests share one refresh promise.
- This reduces calls to Google's OAuth token endpoint, not Firestore reads/writes. It does not extend token lifetime, bypass quotas, or provide database failover.
- No app UI, routes, Firestore write semantics, D1 data mirroring, or production deployment were changed.
- The helper's expiry boundary is covered by the Worker resilience unit tests. A live test Worker deployment and authenticated runtime test have not yet been performed.


## Replication bookkeeping schema (test branch, 2026-12-27)
- Added migration `0002_replication_bookkeeping.sql` with per-collection scan state, durable run records, and separate tombstones. The original document table is not altered. The user subsequently applied the corresponding SQL successfully in the Cloudflare D1 Console on 2026-12-27.
- Added schema tests for allowed scan states, unique run/tombstone identities, and required indexes.
- This is metadata groundwork only: there is still no Firestore copier, scheduled trigger, durable page processor, reconciliation algorithm, or D1 fallback reader/writer. The user confirmed that both the document schema and bookkeeping tables/indexes were successfully applied in the Cloudflare D1 Console on 2026-12-27. D1 remains empty of Firestore data.
- A collection is not eligible for fallback merely because a scan says ready. A safe implementation still needs repeated full-scan reconciliation, race/deletion handling, freshness thresholds, and proof against Firestore before any read route can use D1.


## Collection completeness guard (test branch, 2026-12-27)
- The Worker previously stopped after 20 pages (2,000 documents) and returned the partial array even when Firestore supplied another page token. That could silently omit older order or financial history in Admin collection reads.
- Updated the helper to fail closed with an explicit error whenever a next-page token remains after the safe 2,000-document request budget. It no longer reports an incomplete collection as complete.
- Added a unit test for both complete and truncated collection states.
- This is a safety guard, not full cursor pagination. Large collections still need endpoint-specific cursor pagination and matching Admin UI support before they can be read completely within Worker request limits. No production deploy or database failover is enabled.


## Latest verified state (2026-12-27)
- Cloudflare D1 Console confirmed successful execution of the bookkeeping SQL (query time 0.37 ms). Both the document table/indexes and the three bookkeeping tables/two indexes are present according to the user's console screenshots/text.
- GitHub Actions run `52068822902` completed successfully: Worker syntax, resilience policy tests, D1 schema tests, test-only binding isolation, and Wrangler test-environment dry-run all passed.
- This CI run validates syntax/policy/schema/configuration only. It does not prove authenticated Firestore-to-D1 replication, live test Worker behavior, quota-exhaustion recovery, or end-to-end app flows.
- Cloudflare created preview deployments for the PR branch; these are previews only and are not evidence that D1 replication is active. Production app data and financial writes remain on Firestore.
