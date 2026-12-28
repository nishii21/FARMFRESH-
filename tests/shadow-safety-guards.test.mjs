import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
const copier = readFileSync(new URL("../worker/shadow-replication.js", import.meta.url), "utf8");
const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");

test("shadow replication remains explicitly non-authoritative", () => {
  assert.match(copier, /fallbackEligible:\s*false/);
  assert.match(copier, /copied_unverified/);
  assert.match(copier, /deletion reconciliation and consistency verification are not implemented/i);
  assert.doesNotMatch(copier, /DELETE\s+FROM\s+firestore_shadow_documents/i);
});

test("all shadow collections remain blocked until field-level projection and redaction are reviewed", () => {
  assert.match(copier, /APPROVED_SHADOW_COLLECTIONS\s*=\s*new Set\(\s*\)/);
  assert.match(copier, /isShadowCollectionApproved\(collection\)/);
  assert.match(copier, /field-level projection and redaction tests are approved/i);
  for (const name of ["customers", "farmers", "deliveryDrivers", "deliveryVerifications", "orders", "products", "deliveryWalletTransactions", "deliveryWithdrawals", "codCollections"]) {
    assert.doesNotMatch(copier, new RegExp('new Set\\(\\[[^\\]]*"' + name + '"'));
  }
  const allowlists = [...worker.matchAll(/const allowed = new Set\(\[([^\]]+)\]\)/g)].map(match => match[1]);
  assert.ok(allowlists.length >= 2, "both internal shadow routes must have explicit collection allowlists");
  for (const list of allowlists) {
    for (const name of ["deliveryWalletTransactions", "deliveryWithdrawals", "codCollections"]) {
      assert.doesNotMatch(list, new RegExp(name));
    }
  }
});

test("internal shadow endpoints require server-to-server secret and reject browser Origin", () => {
  assert.match(worker, /isShadowInternalRoute\s*&&\s*origin/);
  assert.match(worker, /supplied\s*!==\s*expected/);
  assert.match(worker, /!expected/);
  assert.match(worker, /isServerToServerPost/);
});

test("only the isolated test Worker has the shadow D1 binding", () => {
  assert.match(wrangler, /\[env\.test\]/);
  assert.match(wrangler, /name\s*=\s*"farmfresh-api-test"/);
  assert.match(wrangler, /binding\s*=\s*"SHADOW_DB"/);
  assert.match(wrangler, /database_name\s*=\s*"farmfresh_shadow"/);
  const production = wrangler.split(/\[env\.test\]/)[0];
  assert.doesNotMatch(production, /binding\s*=\s*"SHADOW_DB"/);
});
