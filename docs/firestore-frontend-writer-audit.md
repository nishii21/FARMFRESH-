# Frontend Firestore writer audit

Audit scope: active customer, farmer, delivery-partner, and admin app source paths on `farmfresh-quota-failover-test-20261227`.

## Findings and changes

- The customer app previously wrote live delivery-location updates directly to Firestore from `startDeliverySharing()`. This was moved to authenticated Worker route `POST /orders/delivery-location`.
- The customer root `index.html` no longer initializes Firebase Firestore/Auth SDKs or exposes `farmFreshDB`, `farmFreshAuth`, or `farmFreshFirestore`. The live delivery-location function sends the customer session as an Authorization Bearer token.
- The Worker route verifies a customer-role HMAC session using `verifyCustomerSession()`, confirms the order's `customerMobile` matches the session subject, validates latitude/longitude, and performs a conditional Firestore PATCH using the document `updateTime` precondition. It changes only the delivery-location fields and does not change order status.
- **Follow-up bug found during authentication audit (2026-12-28):** the route's Authorization parser used an incorrectly escaped whitespace expression, so a normal `Bearer <token>` header could be passed to session verification with the scheme still attached. Fixed the parser to use the whitespace matcher and added a regression assertion. GitHub Actions run #52201377246 completed successfully, including the Worker tests and Wrangler test-environment dry-run.
- Farmer, delivery-partner, and inspected admin app source paths use Worker API routes for business mutations; no active direct Firestore SDK mutation calls were found in those inspected pages.
- `index-backup.html` remains a historical backup containing old Firebase SDK examples. It is not a deployment source and should be clearly archived or removed only after backup-retention requirements are confirmed.

## Remaining security and consistency gaps

- No `firebase.json`, `firestore.rules`, or other checked-in Firestore Security Rules file was found in the repository audit. The currently deployed Firebase Security Rules have **not** been verified; do not assume browser writes are blocked by rules.
- The Worker business-write paths still use individual Firestore REST PATCH requests. Several multi-document business operations can partially complete; a complete atomic change-journal integration has not been implemented.
- The proposed Firestore change journal, deletion tombstones, gap detection, durable D1 checkpointing, baseline cutover, and full write-path coverage remain design/implementation work.
- A paginated Firestore collection scan and the `last_seen_generation` marker do not prove a consistent collection snapshot or authoritative deletion. The D1 shadow is not a safe failover source yet.

## Safety status

- All changes described here are on the test branch only.
- No Firestore rules/data, D1 data, or production deployment was changed by this audit.
- Keep `fallbackEligible:false`; do not route reads or writes to D1 as a production fallback until the consistency and recovery gates are proven.

## Customer session issuance audit (2026-12-28)

- The earlier concern that customer sessions might never be issued is **not a confirmed bug**. The customer OTP flow calls `POST /` after MSG91 OTP verification; the Worker verifies the MSG91 access token, saves the customer profile, creates a customer-role HMAC session with `createUserSession(mobile, "customer", env)`, and returns `sessionToken`. The customer frontend stores that token as `farmfreshCustomerSessionToken` and sends it as a Bearer token to `POST /orders/delivery-location`.
- `POST /otp/verify` intentionally returns the MSG91 access token, not the FarmFresh session. The FarmFresh session is issued only after the customer details are submitted to `POST /`.
- The delivery-location route verifies the customer-role session and compares its mobile subject with the order's normalized `customerMobile` before writing. The previous Bearer whitespace parser regression is fixed and the source-level regression test passed.
- Validation limitation: the current GitHub tests assert source patterns and Worker helper behavior; they do **not** perform a live MSG91 OTP → customer session → authenticated order-location request end-to-end. Do not describe this as end-to-end verified.
- No production code, Firebase Security Rules, or live data was changed during this follow-up audit.
