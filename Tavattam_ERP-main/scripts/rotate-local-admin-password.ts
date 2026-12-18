import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { hashPassword } from "../apps/api/src/lib/crypto";

function readVars(file: string): Record<string, string> {
  const values: Record<string, string> = {};
  if (!existsSync(file)) return values;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2]!.trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    values[match[1]!] = value;
  }
  return values;
}

function findLocalD1SqlitePath(): string | null {
  const dir = resolve("apps/api/.wrangler/state/v3/d1/miniflare-D1DatabaseObject");
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  return files.length > 0 ? join(dir, files[0]!) : null;
}

function runWrangler(args: string[]): string {
  const result = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args], {
    cwd: process.cwd(),
    env: { ...process.env, XDG_CONFIG_HOME: resolve(".wrangler-config") },
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error("Local D1 operation failed");
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`.replace(/\x1b\[[0-9;]*m/g, "");
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--remote") || argv.includes("-e") || argv.includes("--env")) {
    throw new Error("Refusing to operate on non-local configuration. admin:reset-local runs only against local D1.");
  }
  if (argv.includes("--password") || argv.includes("-p")) {
    throw new Error("Do not supply plaintext passwords via command-line arguments. Use ADMIN_RESET_PASSWORD env var or apps/api/.dev.vars.");
  }

  const authorized = argv.includes("--authorize");
  if (!authorized) {
    throw new Error("Operator authorization required: pass --authorize flag.");
  }

  const emailIndex = argv.indexOf("--email");
  const requestedEmail = emailIndex !== -1 ? argv[emailIndex + 1]?.trim().toLowerCase() : undefined;
  const newEmailIndex = argv.indexOf("--new-email");
  const newEmail = newEmailIndex !== -1 ? argv[newEmailIndex + 1]?.trim().toLowerCase() : undefined;
  const targetSuperAdmin = argv.includes("--super-admin") || (!requestedEmail && !newEmail);

  if (newEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
    throw new Error("Invalid format for --new-email");
  }

  const vars = readVars("apps/api/.dev.vars");
  const configuredPassword = process.env.ADMIN_RESET_PASSWORD || vars.BOOTSTRAP_ADMIN_PASSWORD;
  if (!configuredPassword) {
    throw new Error("Password not configured. Set ADMIN_RESET_PASSWORD environment variable or BOOTSTRAP_ADMIN_PASSWORD in apps/api/.dev.vars.");
  }

  const localSqlitePath = findLocalD1SqlitePath();
  if (!localSqlitePath) {
    throw new Error("Local D1 SQLite database file not found. Ensure local database migrations are initialized.");
  }

  const db = new DatabaseSync(localSqlitePath);

  // Identify qualifying administrator
  let user: { id: string; email: string; role: string } | undefined;
  if (requestedEmail) {
    const row = db.prepare("SELECT id, email, role FROM users WHERE lower(email) = ? AND role IN ('SUPER_ADMIN', 'ADMIN')").get(requestedEmail) as any;
    if (row) user = row;
  } else if (targetSuperAdmin) {
    const rows = db.prepare("SELECT id, email, role FROM users WHERE role = 'SUPER_ADMIN'").all() as any[];
    if (rows.length === 1) {
      user = rows[0];
    } else if (rows.length > 1) {
      throw new Error("Multiple SUPER_ADMIN accounts found. Please specify --email to select the exact account.");
    }
  }

  if (!user) {
    throw new Error("Qualifying administrator account not found.");
  }

  const finalEmail = newEmail || user.email;

  // If changing email, verify uniqueness
  if (newEmail && newEmail !== user.email.toLowerCase()) {
    const collision = db.prepare("SELECT id FROM users WHERE lower(email) = ? AND id != ?").get(newEmail, user.id);
    if (collision) {
      throw new Error(`Email ${newEmail} is already in use by another account.`);
    }
  }

  const passwordHash = await hashPassword(configuredPassword);

  // Perform atomic update
  db.exec("BEGIN TRANSACTION;");
  try {
    const updateStmt = db.prepare(`
      UPDATE users
      SET email = ?,
          password_hash = ?,
          password_version = password_version + 1,
          password_changed_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP,
          is_active = 1
      WHERE id = ? AND role IN ('SUPER_ADMIN', 'ADMIN')
    `);
    updateStmt.run(finalEmail, passwordHash, user.id);

    const revokeStmt = db.prepare("DELETE FROM sessions WHERE user_id = ?");
    revokeStmt.run(user.id);

    const auditStmt = db.prepare(`
      INSERT INTO security_audit_logs (id, actor_id, action, target_type, target_id, outcome, context_json)
      VALUES (lower(hex(randomblob(16))), NULL, 'LOCAL_ADMIN_PASSWORD_RECOVERY', 'USER', ?, 'SUCCESS', ?)
    `);
    auditStmt.run(user.id, JSON.stringify({
      source: "authorized-local-cli",
      emailChanged: Boolean(newEmail && newEmail !== user.email.toLowerCase()),
      role: user.role,
    }));

    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }

  console.log(`Authorized local administrator credentials update completed successfully (User ID: ${user.id}). Existing sessions were revoked.`);
}

main().catch((err) => {
  console.error("Recovery failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});

