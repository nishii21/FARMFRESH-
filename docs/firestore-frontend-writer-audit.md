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


## Session token, secret, and CORS audit (2026-12-28)

- `createUserSession()` signs a compact two-part token with HMAC-SHA-256. Its payload contains `sub` (verified mobile), `role`, and an expiry set to 30 days. `verifyUserSession()` verifies the HMAC signature and checks the expected role, a truthy subject, and expiry before returning the subject. Customer, farmer, and delivery sessions use role-specific wrappers.
- The HMAC key is currently derived as SHA-256 of `FIREBASE_SERVICE_ACCOUNT_JSON.private_key`. This means session signing is coupled to the Firebase service-account private key rather than a dedicated session-signing secret. Rotating/replacing that private key will invalidate existing sessions; compromise of the service-account key also compromises session signing. Recommend a separate high-entropy `SESSION_SIGNING_SECRET` with a planned key-version/rotation strategy before production hardening.
- Expiry validation currently uses `payload.exp < now` and does not explicitly require `exp` to be a finite numeric timestamp. HMAC integrity prevents an unauthenticated caller from editing a valid token, but strict claim validation should reject missing, non-numeric, or malformed expiry and malformed subject values. This is a hardening gap, not evidence that an ordinary valid issued token bypasses expiry.
- Tokens have a 30-day lifetime and no server-side revocation/session-version lookup was found in this code path. A copied, unexpired token therefore remains usable until expiry or signing-key rotation. Logout appears to be client-side token removal unless a separate revocation mechanism is added.
- CORS returns an origin only for the allowlist and the app's Cloudflare Pages preview host patterns; `https://nishii21.github.io` is also allowed as a whole origin. CORS is a browser-origin boundary, not user authentication; protected Worker routes must continue verifying role sessions and resource ownership independently. Review whether the entire GitHub Pages origin is still required.
- The Worker expects `FIREBASE_SERVICE_ACCOUNT_JSON` for both Firestore OAuth and HMAC session operations. Missing/malformed configuration causes token operations to fail; deployment configuration was not independently inspected through GitHub, and no secret values were read or exposed in this audit.
- Static source audit only: no live MSG91 OTP, token issuance, token tampering, expiry, role-confusion, revocation, or cross-origin browser test was run. Add deterministic unit tests for valid signature, modified payload/signature, wrong role, expired/missing/non-numeric expiry, and subject validation before treating session security as fully tested.
- No code, secret, Firebase rule, D1 data, or production deployment was changed by this audit update. PR remains test-only and unmerged.
