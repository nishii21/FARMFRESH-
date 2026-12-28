# Firestore mutation-path inventory (test-branch audit)

**Scope:** `worker/index.js` on `farmfresh-quota-failover-test-20261227` at the audit commit's parent revision. This is a source-code inventory only. It does not change runtime behavior, Firestore data, D1 data, or production deployment.

**Write mechanism:** All business-document writes found in this Worker flow through `saveDocument()` or `saveDocumentIfUnchanged()`, which issue individual Firestore REST `PATCH` requests. The only direct `fetch()` calls outside that helper are OAuth/MSG91/email-provider network calls. No Firestore `:commit` or batchWrite implementation was found in the Worker source. Therefore, a journal event cannot currently be made atomic with the corresponding business write by adding a separate later write.

## Mutation entry points

| Route / trigger | Collections written | Behavior / audit note |
|---|---|---|
| `POST /register` (role-specific registration branches) | `farmers`, `deliveryDrivers`, `customers` | Three role-specific profile creation/update paths. |
| `POST /products` | `products` | Creates or updates a farmer product. |
| `POST /seller/profile` | `farmers` | Farmer profile update. |
| `POST /seller/store-location` | `farmers` | Store map/location update. |
| `POST /seller/products/update` | `products` | Product/stock details update. |
| `POST /seller/products/delete` | `products` | Soft delete (`status: deleted`); not a Firestore document delete. |
| `POST /seller/orders/cancel-decision` | `products`, `orders` | May restock each order item, then records cancellation decision. These are separate PATCHes. |
| `POST /delivery/profile` | `deliveryDrivers` | Partner profile update. |
| `POST /delivery/verification-photo` | `deliveryVerifications`, sometimes `deliveryDrivers` | Verification record and, for selfie path, driver online/approval fields are separate PATCHes. |
| `POST /delivery/settings` | `deliveryDrivers` | Online/service-area settings. |
| `GET /delivery/offers` | `orders` | Side effect: expires timed-out offers and dispatches the next partner. GET is not read-only. |
| `POST /delivery/offer-response` | `orders` | Accept/reject offer; rejection may dispatch next partner. |
| `POST /delivery/pickup` | `orders` | Marks order out for delivery. |
| `POST /delivery/complete` | `orders`, `codCollections`, `deliveryWalletTransactions` | Marks delivered, creates COD collection and base/milestone earning entries. Multiple independent PATCHes; partial completion is possible. |
| `POST /delivery/cod-remittance` | `codRemittances`, `codCollections` | Creates remittance, then marks individual COD rows submitted. |
| `POST /delivery/cod-remittance-photo` | `codRemittances`, `codCollections` | Same multi-document pattern with proof image data. |
| `POST /delivery/bank` | `deliveryDrivers` | Saves bank details. |
| `POST /delivery/withdraw` | `deliveryWithdrawals` | Creates withdrawal request. |
| `POST /delivery/location` | `orders` | Updates delivery/order location fields. |
| `POST /orders/status` | `orders` | Farmer order status update. |
| `POST /support/email-ingest` | `supportMessages` | Creates or updates email-ingested support records. |
| `POST /support/messages` | `supportMessages` | Creates customer/farmer/partner support ticket. |
| `POST /admin/support-reply` | `supportMessages` | Adds admin reply/status; email send is a separate external side effect. |
| `POST /admin/support-status` | `supportMessages` | Changes support ticket status. |
| `POST /admin/farmer-settlement-status` | `farmerSettlements` | Records farmer settlement as paid. |
| `POST /admin/cod-archive-test` | `codCollections` | Archives selected test COD records, one conditional PATCH per row. |
| `POST /admin/cod-settlement-status` | `codRemittances`, `codCollections` | Marks remittance received, then updates linked COD rows individually. |
| `POST /admin/orders/cancellation-request` | `orders` | Admin creates cancellation request. |
| `POST /admin/verification-status` | `deliveryVerifications`, sometimes `deliveryDrivers` | Updates verification and driver status as separate PATCHes. |
| `POST /admin/withdrawal-status` | `deliveryWithdrawals` | Approves/pays/rejects withdrawal. |
| `POST /admin/assign-delivery` | `orders` | Admin assignment using updateTime precondition. |
| `POST /orders` | `products`, `orders` | Deducts each product's stock, then creates order; these are separate PATCHes and are not atomic together. |
| `POST /orders/cancel-request` | `orders` | Customer cancellation request. |

## Shared helper writes and indirect trigger

- `saveDocument(env, collection, id, data)` at approximately lines 287–291 performs a plain PATCH.
- `saveDocumentIfUnchanged(env, collection, id, data, updateTime)` at approximately lines 298–303 performs a PATCH with Firestore `currentDocument.updateTime` precondition.
- `dispatchNextDeliveryPartner()` writes `orders` using the conditional helper. It is called after farmer packing / offer dispatch paths and from delivery-offer timeout/rejection handling. It must be included in the route-to-write graph even though it is not itself a public route.
- `GET /delivery/offers` performs writes while processing timeouts; it must be treated as a mutation trigger despite its HTTP verb.

## Collections observed as write targets

`customers`, `farmers`, `deliveryDrivers`, `products`, `orders`, `deliveryVerifications`, `codCollections`, `deliveryWalletTransactions`, `codRemittances`, `deliveryWithdrawals`, `supportMessages`, `farmerSettlements`.

## Blocking gaps before a journal can be enabled

1. The current shared write helpers send one PATCH per document; no atomic business-document-plus-journal commit exists.
2. Several user actions span multiple documents/collections (order + stock, delivered order + COD + wallet, COD remittance + collection rows, verification + driver status). A failure between PATCHes can leave a partial business operation. Journal work must preserve and explicitly model these partial outcomes; it must not pretend they are one transaction.
3. `GET /delivery/offers` is state-changing and can be called repeatedly. Its writes need idempotent event identities and explicit coverage.
4. Some routes write multiple records in loops; every successful record mutation needs a durable event, and retries must not duplicate effects.
5. Soft-delete of products is an update event, not a physical delete. The current Worker inventory did not reveal a Firestore document DELETE path, but this is not proof that no other client (PWA, scripts, console, or other service) can delete or mutate documents.
6. The audit is limited to this repository's Worker source. Direct Firestore writes from customer/farmer/partner/admin frontends, Firebase SDK clients, scripts, and external integrations must be separately inventoried before claiming project-wide coverage.
7. No change-journal write, tombstone, D1 fallback, or production behavior is implemented by this document.

## Required next gate

Before implementation, inspect all four app source trees and every external/scripted writer, map each collection and mutation to an owner, then design a single atomic Firestore commit path (business writes plus immutable journal event) with idempotency and sequence/checkpoint rules. Add tests for every route above, partial failures, duplicate/reordered delivery, crash/replay, and baseline cutover. Keep `fallbackEligible: false` until the entire write surface and deletion evidence are proven complete.
