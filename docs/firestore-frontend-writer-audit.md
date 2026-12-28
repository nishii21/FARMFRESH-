# Frontend Firestore writer audit addendum

This addendum extends `firestore-mutation-path-inventory.md`. The four application source areas were inspected on branch `farmfresh-quota-failover-test-20261227`.

## Direct client-side Firestore mutation found

- **Customer app:** root `index.html`, function `startDeliverySharing()` (around line 1381) imports and exposes Firebase Firestore `doc` and `updateDoc`, then directly calls `updateDoc(doc(window.farmFreshDB, "orders", id), ...)` to write live delivery-location data to the `orders` collection.
- This bypasses the Worker `saveDocument()` / `saveDocumentIfUnchanged()` helpers. A Worker-only change journal would miss these customer-browser writes.
- The root page initializes Firestore SDK and exposes `addDoc`, `getDocs`, `onSnapshot`, and `updateDoc` globally. In the inspected source, the concrete direct mutation call found is the delivery-location `updateDoc`. The unused `addDoc` exposure should be removed or justified during any future client-write lockdown.

## Other app areas inspected

- `farmer/app.js`: observed business mutations call Worker API routes; no direct Firestore SDK mutation call detected.
- `delivery/index.html`: observed business mutations call Worker API routes; no direct Firestore SDK mutation call detected.
- `admin/index.html` and the small admin pages `admin/farmer-payouts.html`, `admin/withdrawals.html`, `admin/verification.html`: observed business mutations call Worker API routes; no direct Firestore SDK mutation call detected.
- The root customer `index.html` sends order, cancellation, support, farmer product/status, and seller location mutations to Worker routes, but the live delivery-location sharing function is a direct Firestore exception.

## Required action before journal implementation

Route the direct customer delivery-location update through an authenticated Worker endpoint (or another controlled atomic commit boundary) and remove direct client Firestore write capability. Then search all remaining repository files, deployment scripts, and external integrations for Firestore SDK writes and verify Firestore Security Rules prevent unjournaled client writes. Do not enable fallback until this gap is closed and tested.

**Safety:** documentation-only audit. No application code, Firestore rules/data, D1 data, or production deployment changed.

## Follow-up verification — 2026-12-28

- Customer live delivery-location sharing now calls `POST /orders/delivery-location` on the Worker with the customer session token. The Worker verifies the customer role, checks that the order belongs to that customer, validates coordinates, and uses `saveDocumentIfUnchanged()` before updating only the location fields.
- The live customer `index.html` no longer imports or initializes Firebase Firestore/Auth SDKs and no longer exposes `farmFreshDB`, `farmFreshAuth`, or `farmFreshFirestore` on `window`. Its unused Firebase-ready wait path was removed.
- Repository-wide app-source review of the farmer, delivery-partner, admin, and customer app pages found no other active frontend Firestore SDK write calls in the inspected application files.
- `index-backup.html` is a historical backup file and still contains old Firebase SDK code, including direct write examples. It must not be used as a deployment source; consider removing or clearly archiving it separately after confirming repository backup-retention requirements.
- The repository tree contains no `firebase.json`, `firestore.rules`, or other checked-in Firestore Security Rules file. The currently deployed Firebase Security Rules therefore remain unverified by this repository audit; do not assume client writes are blocked solely from this code review.
- Worker-side business writes still use multiple independent Firestore PATCH operations for some multi-document actions. The atomic change-journal design is not implemented yet; this frontend cleanup alone does not make D1 fallback safe.

**Code changes are test-branch-only.** No Firestore rules/data, D1 data, or production deployment was changed. Shadow fallback remains disabled.
