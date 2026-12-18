import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const output = resolve(root, "tmp", "phase3-isolated-migrations.sqlite");
const migrationsDir = resolve(root, "packages", "database", "migrations");

mkdirSync(resolve(root, "tmp"), { recursive: true });
rmSync(output, { force: true });
const db = new DatabaseSync(output);
const migrations = readdirSync(migrationsDir)
  .filter((file) => /^\d+_.*\.sql$/.test(file))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

for (const migration of migrations) {
  const sql = readFileSync(resolve(migrationsDir, migration), "utf8");
  try {
    db.exec("BEGIN");
    for (const statement of sql.split(/--> statement-breakpoint/g)) {
      const trimmed = statement.trim();
      if (trimmed) db.exec(trimmed);
    }
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    console.error(`Migration failed: ${migration}`);
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
    db.close();
    process.exit();
  }
}

const requiredNames = [
  "users",
  "expenses",
  "vendor_payments",
  "ledger_entries",
  "financial_accounts",
  "employee_wallet_consolidation",
  "employee_salary_date_ownership",
  "employee_salary_frozen_days",
  "employee_salary_daily_allocations",
  "erp_reset_jobs",
  "erp_plan_change_jobs",
];
const placeholders = requiredNames.map((name) => `'${name}'`).join(", ");
const requiredTables = db.prepare(`
  SELECT name
  FROM sqlite_master
  WHERE type = 'table'
    AND name IN (${placeholders})
  ORDER BY name
`).all();
const found = new Set(requiredTables.map((row) => row.name));
const missing = requiredNames.filter((name) => !found.has(name));
if (missing.length) {
  console.error(`Isolated migration verification missing required tables: ${missing.join(", ")}`);
  db.close();
  process.exit(1);
}
const foreignKeyViolations = db.prepare("PRAGMA foreign_key_check").all();
if (foreignKeyViolations.length) {
  console.error(`Isolated migration verification found ${foreignKeyViolations.length} foreign-key violations.`);
  db.close();
  process.exit(1);
}

console.log(JSON.stringify({
  database: output,
  migrationCount: migrations.length,
  lastMigration: migrations.at(-1),
  requiredTables,
  foreignKeyViolations: foreignKeyViolations.length,
}, null, 2));
db.close();
