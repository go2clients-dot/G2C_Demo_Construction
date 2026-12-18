import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const wrangler = resolve(root, "node_modules", "wrangler", "bin", "wrangler.js");
const database = "g2c-construction-db-local";
const persistTo = resolve(root, "apps", "api", ".wrangler", "state");
const canonicalConfig = resolve(root, "apps", "api", "wrangler.jsonc");
const migrationDir = resolve(root, "packages", "database", "migrations");
const legacyPermissionNames = [
  "0044_client_portal_permissions.sql",
  "0045_dynamic_project_approval.sql",
  "0046_project_activation_guard.sql",
  "0047_project_internal_approval_default.sql",
  "0048_stage_completion_guard.sql",
  "0049_permission_reconciliation.sql",
];
const canonicalPermissionNames = new Set([
  "0050_client_portal_permissions.sql",
  "0051_dynamic_project_approval.sql",
  "0052_project_activation_guard.sql",
  "0053_project_internal_approval_default.sql",
  "0054_stage_completion_guard.sql",
  "0055_permission_reconciliation.sql",
]);

function run(args, options = {}) {
  const result = spawnSync(process.execPath, [wrangler, ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.status !== 0) {
    if (options.allowFailure) return null;
    if (result.stderr) process.stderr.write(result.stderr);
    process.exit(result.status ?? 1);
  }
  return result.stdout ?? "";
}

const ledgerOutput = run([
  "d1", "execute", database,
  "--local", "--persist-to", persistTo,
  "--config", canonicalConfig,
  "--command", "SELECT name FROM d1_migrations ORDER BY id",
  "--json",
], { capture: true, allowFailure: true });
const ledger = ledgerOutput ? JSON.parse(ledgerOutput) : [];
const applied = new Set((ledger[0]?.results ?? []).map((row) => row.name));
const legacyCount = legacyPermissionNames.filter((name) => applied.has(name)).length;

if (legacyCount !== 0 && legacyCount !== legacyPermissionNames.length) {
  throw new Error(`Incomplete legacy permission migration set (${legacyCount}/${legacyPermissionNames.length}); refusing automatic migration`);
}

if (legacyCount === 0) {
  run(["d1", "migrations", "apply", database, "--local", "--persist-to", persistTo, "--config", canonicalConfig]);
  process.exit(0);
}

const compatibilityRoot = resolve(root, ".tmp", "local-migration-compat");
const compatibilityMigrations = resolve(compatibilityRoot, "migrations");
const compatibilityConfig = resolve(compatibilityRoot, "wrangler.jsonc");
rmSync(compatibilityRoot, { recursive: true, force: true });
mkdirSync(compatibilityMigrations, { recursive: true });

for (const name of readdirSync(migrationDir).filter((name) => name.endsWith(".sql")).sort()) {
  if (!canonicalPermissionNames.has(name)) copyFileSync(resolve(migrationDir, name), resolve(compatibilityMigrations, name));
}

writeFileSync(compatibilityConfig, JSON.stringify({
  name: "g2c-construction-local-migration-compat",
  main: "../../../apps/api/src/index.ts",
  compatibility_date: "2026-10-01",
  d1_databases: [{
    binding: "DB",
    database_name: database,
    database_id: "local-development-placeholder",
    migrations_dir: "./migrations",
  }],
}, null, 2));

console.log("Detected the complete legacy 0044-0049 permission ledger; applying BOQ and later migrations without replaying equivalent 0050-0055 files.");
run(["d1", "migrations", "apply", database, "--local", "--persist-to", persistTo, "--config", compatibilityConfig]);
