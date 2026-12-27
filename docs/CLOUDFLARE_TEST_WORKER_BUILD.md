# Isolated test Worker build

This documentation-only commit triggers the Cloudflare Git integration for the dedicated `farmfresh-api-test` Worker.

- Cloudflare production branch for this test Worker: `farmfresh-quota-failover-test-20261227`
- Deploy command: `npx wrangler deploy --env test`
- The Wrangler `test` environment targets the separate Worker name `farmfresh-api-test` and the `farmfresh_shadow` D1 binding.
- The root `farmfresh-api` Worker and the `main` branch are not changed by this commit.

This build does not configure secrets, copy Firestore data, or enable fallback. Those steps remain gated on a successful isolated deployment and verification.
