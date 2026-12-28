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