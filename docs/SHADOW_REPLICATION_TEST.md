## Bounded shadow replication prototype (test branch)

A manually invoked, server-to-server endpoint copies at most 100 Firestore documents per call and persists a page token. D1 page upserts and checkpoint advancement are committed in one D1 batch; replaying a page is idempotent by collection/document ID.

Safety boundaries:
- Route requires both SHADOW_DB and SHADOW_REPLICATION_SECRET; neither is configured in the root/production Worker.
- Route rejects browser Origin requests and requires X-Shadow-Replication-Secret.
- Only allowlisted collections can be copied. Apps and Firestore are not modified.
- It never deletes rows. Firestore list pagination is not a consistent snapshot; deleting records from one scan could erase documents changed during scanning.
- A completed scan is explicitly marked non-ready with a reconciliation warning. No read/write fallback, order/payment/COD/wallet failover, or scheduled trigger is enabled.
- Repeated reconciliation, change/deletion capture, freshness checks, and data comparison are still required.

Before testing, apply migrations 0001, 0002, and new migration 0003 to farmfresh_shadow. Set SHADOW_REPLICATION_SECRET only on the isolated test Worker, never production. Firebase service-account credentials must also be present in the test environment. Never commit secret values.
