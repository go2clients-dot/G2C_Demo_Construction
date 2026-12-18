import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { readMigrationNames, getMigrationPlan, validateMigrationPlan } from "./migration-plan.mjs";
import { targets } from "./deployment-targets.mjs";

const ACCOUNT_ID = "59e886148cd47e39851b7157b02627f6";
const target = targets.production;

function fail(message) {
  console.error(`Production migration safeguard failed: ${message}`);
  process.exit(1);
}

if (process.env.CLOUDFLARE_ACCOUNT_ID !== ACCOUNT_ID) fail("CLOUDFLARE_ACCOUNT_ID must target the approved new account");
if (!process.env.CLOUDFLARE_API_TOKEN) fail("CLOUDFLARE_API_TOKEN is required");

const wrangler = resolve("node_modules", "wrangler", "bin", "wrangler.js");
function runWrangler(args) {
  return new Promise((resolveOutput, rejectOutput) => {
    const child = spawn(process.execPath, [wrangler, ...args], {
      cwd: resolve("."),
      env: process.env,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const maxBuffer = 32 * 1024 * 1024;
    let overflowed = false;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > maxBuffer) overflowed = true;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > maxBuffer) overflowed = true;
    });
    child.once("error", rejectOutput);
    child.once("close", (code) => {
      if (overflowed) {
        rejectOutput(new Error("Wrangler command output exceeded the 32 MiB limit"));
      } else if (code !== 0) {
        rejectOutput(new Error(stderr.trim() || stdout.trim() || "Wrangler command failed"));
      } else {
        resolveOutput(stdout);
      }
    });
  }).catch((error) => fail(error instanceof Error ? error.message : String(error)));
}

async function main() {
  const schema = JSON.parse(await runWrangler([
    "d1", "execute", target.databaseName, "--remote", "--env", "production",
    "--config", "apps/api/wrangler.jsonc", "--command",
    "SELECT name FROM sqlite_master WHERE type='table' AND name='d1_migrations';", "--json",
  ]));
  const hasMigrationLedger = (schema[0]?.results ?? []).some((row) => row.name === "d1_migrations");
  const ledger = hasMigrationLedger
    ? JSON.parse(await runWrangler([
      "d1", "execute", target.databaseName, "--remote", "--env", "production",
      "--config", "apps/api/wrangler.jsonc", "--command", "SELECT name FROM d1_migrations ORDER BY id;", "--json",
    ]))
    : [{ results: [] }];
  const appliedNames = (ledger[0]?.results ?? []).map((row) => row.name);
  const plan = getMigrationPlan({ localNames: readMigrationNames(), appliedNames });
  const planErrors = validateMigrationPlan(plan).filter((error) => !error.includes("Duplicate migration prefixes"));
  if (planErrors.length) fail(planErrors.join("; "));

  console.log(JSON.stringify({
    database: target.databaseName,
    databaseId: target.databaseId,
    appliedMigrations: appliedNames.length,
    pendingMigrations: plan.pending,
    duplicatePrefixes: plan.duplicatePrefixes,
  }, null, 2));

  if (plan.pending.length === 0) {
    console.log("No pending production migrations; skipped Wrangler migration execution.");
    return;
  }
  if (process.env.RELEASE_APPROVED !== "true") fail("pending production migrations require RELEASE_APPROVED=true");

  await runWrangler(["d1", "migrations", "apply", target.databaseName, "--remote", "--env", "production", "--config", "apps/api/wrangler.jsonc"]);
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
