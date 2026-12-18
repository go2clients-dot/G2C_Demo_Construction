import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { readMigrationNames, getMigrationPlan, validateMigrationPlan } from "./migration-plan.mjs";
import { targets } from "./deployment-targets.mjs";

const ACCOUNT_ID = "86e8f3461770ae3ead1208da169dfec8";
const target = targets.production;

function fail(message) {
  console.error(`Production migration safeguard failed: ${message}`);
  process.exit(1);
}

if (process.env.CLOUDFLARE_ACCOUNT_ID !== ACCOUNT_ID) fail("CLOUDFLARE_ACCOUNT_ID must target the approved new account");
if (!process.env.CLOUDFLARE_API_TOKEN) fail("CLOUDFLARE_API_TOKEN is required");

const wrangler = resolve("node_modules", "wrangler", "bin", "wrangler.js");
function runWrangler(args) {
  const result = spawnSync(process.execPath, [wrangler, ...args], {
    cwd: resolve("."),
    encoding: "utf8",
    env: process.env,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) fail(result.stderr?.trim() || result.stdout?.trim() || "Wrangler command failed");
  return result.stdout ?? "";
}

const ledger = JSON.parse(runWrangler([
  "d1", "execute", target.databaseName, "--remote", "--env", "production",
  "--config", "apps/api/wrangler.jsonc", "--command", "SELECT name FROM d1_migrations ORDER BY id;", "--json",
]));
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
  process.exit(0);
}
if (process.env.RELEASE_APPROVED !== "true") fail("pending production migrations require RELEASE_APPROVED=true");

runWrangler(["d1", "migrations", "apply", target.databaseName, "--remote", "--env", "production", "--config", "apps/api/wrangler.jsonc"]);
