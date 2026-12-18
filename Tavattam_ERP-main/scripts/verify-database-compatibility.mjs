import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { readMigrationNames } from "./migration-plan.mjs";
import { validateDeploymentRequest, validateMigrationCompatibility } from "./deployment-guards.mjs";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index], process.argv[index + 1]);
function fail(message) { console.error(`Cloudflare Builds safeguard failed: ${message}`); process.exit(1); }

const environment = args.get("--environment");
const branch = args.get("--branch");
try {
  const target = validateDeploymentRequest({ component: "api", environment, branch, accountId: process.env.CLOUDFLARE_ACCOUNT_ID });
  const result = spawnSync(process.execPath, [
    resolve("node_modules", "wrangler", "bin", "wrangler.js"), "d1", "execute", target.databaseName,
    "--remote", "--env", environment, "--config", "apps/api/wrangler.jsonc",
    "--command", "SELECT name FROM d1_migrations ORDER BY id;", "--json",
  ], { encoding: "utf8", env: process.env, maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) fail(result.stderr?.trim() || "read-only D1 migration query failed");
  const payload = JSON.parse(result.stdout);
  if (!payload[0]?.success) fail("read-only D1 migration query was unsuccessful");
  const appliedNames = (payload[0].results ?? []).map((row) => row.name);
  const plan = validateMigrationCompatibility(readMigrationNames(), appliedNames);
  console.log(JSON.stringify({ environment, database: target.databaseName, appliedMigrations: plan.appliedCount, pendingMigrations: plan.pending }, null, 2));
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
