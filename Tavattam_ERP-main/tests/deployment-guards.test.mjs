import test from "node:test";
import assert from "node:assert/strict";
import { ACCOUNT_ID } from "../scripts/deployment-targets.mjs";
import { validateDeploymentRequest, validateMigrationCompatibility } from "../scripts/deployment-guards.mjs";

test("valid Workers Builds dev deployment passes account and branch guards", () => {
  const target = validateDeploymentRequest({ component: "api", environment: "dev", branch: "dev", accountId: ACCOUNT_ID });
  assert.equal(target.apiWorker, "g2c-demo-construction-api-dev");
});

test("incorrect account is rejected", () => {
  assert.throws(() => validateDeploymentRequest({ component: "api", environment: "dev", branch: "dev", accountId: "00000000000000000000000000000000" }), /Cloudflare account/);
});

test("incorrect branch and environment combination is rejected", () => {
  assert.throws(() => validateDeploymentRequest({ component: "web", environment: "dev", branch: "main", accountId: ACCOUNT_ID }), /requires branch dev/);
});

test("incompatible database schemas are rejected", () => {
  assert.throws(() => validateMigrationCompatibility(["0000_initial.sql", "0001_next.sql"], ["0000_initial.sql"]), /incompatible/);
  assert.throws(() => validateMigrationCompatibility(["0000_initial.sql"], ["0000_initial.sql", "0001_unknown.sql"]), /missing from the repository|incompatible/);
});

test("matching migration ledger passes without release orchestration flags", () => {
  const plan = validateMigrationCompatibility(["0000_initial.sql"], ["0000_initial.sql"]);
  assert.deepEqual(plan.pending, []);
  assert.deepEqual(plan.unknownApplied, []);
});
