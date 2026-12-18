import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { hashPassword } from "../apps/api/src/lib/crypto";

function readVars(file: string): Record<string, string> {
  const values: Record<string, string> = {};
  if (!existsSync(file)) return values;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2]!.trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[match[1]!] = value;
  }
  return values;
}

function runWrangler(args: string[]): string {
  const result = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args], {
    cwd: process.cwd(),
    env: { ...process.env, XDG_CONFIG_HOME: resolve(".wrangler-config") },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`Local D1 operation failed:\n${result.stderr || result.stdout}`);
  }
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`.replace(/\x1b\[[0-9;]*m/g, "");
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--remote") || argv.includes("-e") || argv.includes("--env")) {
    console.error("Refusing to operate on non-local configuration. setup:admin runs only against local D1.");
    process.exit(1);
  }

  const baseArgs = [
    "d1",
    "execute",
    "g2c-construction-db-local",
    "--local",
    "--config",
    "apps/api/wrangler.jsonc",
    "--persist-to",
    "apps/api/.wrangler/state",
  ];

  // 1. Verify migrations exist
  try {
    const migrationCheck = runWrangler([...baseArgs, "--command", "SELECT name FROM d1_migrations;"]);
    if (!migrationCheck.includes("0000_watery_venom.sql") || !migrationCheck.includes("0001_slimy_lilith.sql")) {
      console.warn("Required migrations are not fully applied. Run 'npm run db:migrate:local' first.");
      process.exit(1);
    }
  } catch (err) {
    console.error("Failed to verify migrations. Run 'npm run db:migrate:local' first.");
    process.exit(1);
  }

  // 2. Check for existing Super Admin
  const countOutput = runWrangler([
    ...baseArgs,
    "--command",
    "SELECT COUNT(*) AS count FROM users WHERE role = 'SUPER_ADMIN';",
  ]);
  const countMatch = countOutput.match(/"count"\s*:\s*(\d+)/);
  const count = countMatch ? Number(countMatch[1]) : 0;
  if (count > 0) {
    console.log("A Super Administrator already exists. No changes were made.");
    process.exit(0);
  }

  // 3. Obtain credentials from local config
  const devVars = readVars("apps/api/.dev.vars");
  const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || devVars.BOOTSTRAP_ADMIN_EMAIL)?.trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || devVars.BOOTSTRAP_ADMIN_PASSWORD;

  if (!email || !password) {
    console.error("Bootstrap credentials not found. Configure BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD in apps/api/.dev.vars.");
    process.exit(1);
  }

  // 4. Securely hash password and initialize
  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  const safeEmail = email.replaceAll("'", "''");
  const safeHash = passwordHash.replaceAll("'", "''");

  const sqlPath = join(tmpdir(), `tavattam-setup-admin-${process.pid}.sql`);
  try {
    writeFileSync(
      sqlPath,
      `INSERT INTO users (id, email, password_hash, password_version, password_changed_at, role, display_name, must_change_password, is_active)
       VALUES ('${userId}', '${safeEmail}', '${safeHash}', 1, CURRENT_TIMESTAMP, 'SUPER_ADMIN', 'Administrator', 1, 1);
       INSERT INTO security_audit_logs (id, actor_id, action, target_type, target_id, outcome, context_json)
       VALUES (lower(hex(randomblob(16))), '${userId}', 'AUTH_BOOTSTRAP', 'USER', '${userId}', 'SUCCESS', '{"source":"setup:admin-cli"}');
      `,
      { encoding: "utf8", flag: "wx" },
    );

    const execOutput = runWrangler([...baseArgs, "--file", sqlPath]);
    if (!execOutput.includes("commands executed successfully")) {
      throw new Error("Failed to execute admin setup query.");
    }
    console.log(`Initial Super Administrator setup completed for ${email}. Mandatory first-login password change is enabled.`);
  } finally {
    if (existsSync(sqlPath)) unlinkSync(sqlPath);
  }
}

void main();
