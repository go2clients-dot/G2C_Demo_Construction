import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const script = resolve(root, "scripts/create-release-backup.mjs");

function run(...args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

test("development dry-run selects the dev database and backup bucket", () => {
  const result = run("--environment", "dev", "--branch", "dev");
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.deepEqual(plan, {
    mode: "dry-run",
    environment: "dev",
    branch: "dev",
    database: "g2c-demo-construction-db-dev",
    backupBucket: "tavattam-erp-backups-dev",
    releaseId: plan.releaseId,
  });
});

test("production dry-run selects the production database and backup bucket", () => {
  const result = run("--environment", "production", "--branch", "main");
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.mode, "dry-run");
  assert.equal(plan.environment, "production");
  assert.equal(plan.branch, "main");
  assert.equal(plan.database, "g2c-construction-db");
  assert.equal(plan.backupBucket, "g2c-construction-backups");
});

test("missing and invalid arguments fail before execution", () => {
  const missingBranch = run("--environment", "dev");
  assert.notEqual(missingBranch.status, 0);
  assert.match(missingBranch.stderr, /requires branch dev; received undefined/);

  const unknownFlag = run("--environment", "dev", "--branch", "dev", "--invalid");
  assert.notEqual(unknownFlag.status, 0);
  assert.match(unknownFlag.stderr, /unknown argument: --invalid/);

  const incorrectMapping = run("--environment", "dev", "--branch", "main");
  assert.notEqual(incorrectMapping.status, 0);
  assert.match(incorrectMapping.stderr, /requires branch dev; received main/);

  const invalidEnvironment = run("--environment", "staging", "--branch", "dev");
  assert.notEqual(invalidEnvironment.status, 0);
  assert.match(invalidEnvironment.stderr, /must be dev or production/);
});
