## Bounded shadow replication prototype (test branch)

A manually invoked, server-to-server endpoint copies at most 100 Firestore documents per call and persists a page token. D1 page upserts and checkpoint advancement are committed in one D1 batch; replaying a page is idempotent by collection/document ID.

Safety boundaries:
- Route requires both SHADOW_DB and SHADOW_REPLICATION_SECRET; neither is configured in the root/production Worker.
- Route rejects browser Origin requests and requires X-Shadow-Replication-Secret.
- Only allowlisted collections can be copied. Apps and Firestore are not modified.
- It never deletes rows. Firestore list pagination is not a consistent snapshot; deleting records from one scan could erase documents changed during scanning.
- A completed scan is explicitly marked non-ready with a reconciliation warning. No read/write fallback, order/payment/COD/wallet failover, or scheduled trigger is enabled.
- Repeated reconciliation, change/deletion capture, freshness checks, and data comparison are still required.

Migration status (2026-12-27): the user confirmed that migrations 0001, 0002, and 0003 were successfully applied in the Cloudflare D1 Console for `farmfresh_shadow`. The generation marker column and index are present.

Before live testing, configure the isolated `farmfresh-api-test` Worker only:
1. Add `SHADOW_REPLICATION_SECRET` as a Worker secret. Generate a long random value locally; do not send it in chat or commit it.
2. Add `FIREBASE_SERVICE_ACCOUNT_JSON` as a Worker secret containing the Firebase service-account JSON for project `farmfresh-85d51`. Use a narrowly scoped service account with only the Firestore access required for the test. Do not reuse or expose a private key in GitHub/code.
3. Deploy only with `wrangler deploy --env test` after verifying the active environment and D1 binding. Never deploy the root/production Worker as part of this test.
4. Invoke one page for a low-risk allowlisted collection first, then verify D1 row count, page checkpoint, run status, and source document IDs. Do not start a full collection sweep until this passes.
5. The route is manual only. Do not configure a cron trigger.

Never commit secret values. The test Worker and D1 copy remain non-production; no fallback is enabled.

## Read-only primary/shadow sample comparison (test branch)
- Added POST /internal/shadow/compare for a server-to-server comparison of 1–25 explicit document IDs in an allowlisted collection.
- The route reads current Firestore documents and matching D1 rows, then reports exact content/version matches, missing rows, and mismatch reasons without returning document payloads.
- It uses the existing SHADOW_REPLICATION_SECRET header and rejects browser Origin requests. Never put the secret in browser or app code.
- This is a bounded sample only. It does not alter D1, create tombstones, change scan state, or make any collection eligible for fallback.
- Example JSON body: {"collection":"products","documentIds":["known-product-id-1","known-product-id-2"]}.