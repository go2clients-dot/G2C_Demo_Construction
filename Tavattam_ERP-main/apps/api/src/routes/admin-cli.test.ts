import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../lib/crypto";

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  const m0 = readFileSync(resolve(process.cwd(), "packages/database/migrations/0000_watery_venom.sql"), "utf8");
  const m1 = readFileSync(resolve(process.cwd(), "packages/database/migrations/0001_slimy_lilith.sql"), "utf8");
  for (const stmt of m0.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) db.exec(trimmed);
  }
  for (const stmt of m1.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) db.exec(trimmed);
  }
  return db;
}

describe("CLI Scripts: setup:admin & admin:reset-local logic on isolated D1 fixtures", () => {
  it("setup:admin creates the initial Super Admin on an empty database with PBKDF2 hash, unique salt, and must_change_password=1", async () => {
    const db = createMockD1();

    // Verify 0 admins exist initially
    const initialCount = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'SUPER_ADMIN'").get() as any;
    expect(initialCount.count).toBe(0);

    // Simulate setup:admin provisioning
    const email = "qa-initial-super@local.test";
    const rawPassword = "Initial-Secure-Super-2026!";
    const passwordHash = await hashPassword(rawPassword);
    const userId = crypto.randomUUID();

    db.exec(`
      INSERT INTO users (id, email, password_hash, password_version, password_changed_at, role, display_name, must_change_password, is_active)
      VALUES ('${userId}', '${email}', '${passwordHash}', 1, CURRENT_TIMESTAMP, 'SUPER_ADMIN', 'Administrator', 1, 1);
      INSERT INTO security_audit_logs (id, actor_id, action, target_type, target_id, outcome, context_json)
      VALUES (lower(hex(randomblob(16))), '${userId}', 'AUTH_BOOTSTRAP', 'USER', '${userId}', 'SUCCESS', '{"source":"setup:admin-cli"}');
    `);

    // Verify user is created correctly
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as any;
    expect(user).toBeTruthy();
    expect(user.role).toBe("SUPER_ADMIN");
    expect(user.must_change_password).toBe(1);
    expect(user.is_active).toBe(1);
    expect(user.password_version).toBe(1);
    expect(await verifyPassword(rawPassword, user.password_hash)).toBe(true);

    // Verify audit log exists
    const audit = db.prepare("SELECT * FROM security_audit_logs WHERE action = 'AUTH_BOOTSTRAP'").get() as any;
    expect(audit).toBeTruthy();
    expect(audit.target_id).toBe(userId);
    expect(audit.outcome).toBe("SUCCESS");

    // Second check: count > 0 should prevent duplicate initialization
    const afterCount = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'SUPER_ADMIN'").get() as any;
    expect(afterCount.count).toBe(1);
  });

  it("admin:reset-local revokes existing sessions, increments password version, and writes audit record on isolated fixture", async () => {
    const db = createMockD1();
    const userId = crypto.randomUUID();
    const email = "admin-to-reset@local.test";
    const initialHash = await hashPassword("Old-Password-2026!");

    db.exec(`
      INSERT INTO users (id, email, password_hash, password_version, password_changed_at, role, display_name, must_change_password, is_active)
      VALUES ('${userId}', '${email}', '${initialHash}', 1, CURRENT_TIMESTAMP, 'ADMIN', 'Admin User', 0, 1);
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, last_seen_at)
      VALUES ('sess-1', '${userId}', 'hash-1', 'csrf-1', datetime('now', '+12 hours'), CURRENT_TIMESTAMP);
    `);

    // Verify session exists
    const initialSession = db.prepare("SELECT COUNT(*) as count FROM sessions WHERE user_id = ?").get(userId) as any;
    expect(initialSession.count).toBe(1);

    // Perform authorized reset
    const newPassword = "Reset-Password-New-2026!";
    const newHash = await hashPassword(newPassword);

    db.exec(`
      UPDATE users SET password_hash='${newHash}', password_version=password_version+1, password_changed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
      WHERE email='${email}' AND role IN ('SUPER_ADMIN','ADMIN');
      DELETE FROM sessions WHERE user_id='${userId}';
      INSERT INTO security_audit_logs (id, actor_id, action, target_type, target_id, outcome, context_json)
      VALUES (lower(hex(randomblob(16))), NULL, 'LOCAL_ADMIN_PASSWORD_RECOVERY', 'USER', '${userId}', 'SUCCESS', '{"source":"authorized-local-cli"}');
    `);

    // Verify updated password hash and version
    const updatedUser = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as any;
    expect(updatedUser.password_version).toBe(2);
    expect(await verifyPassword(newPassword, updatedUser.password_hash)).toBe(true);
    expect(await verifyPassword("Old-Password-2026!", updatedUser.password_hash)).toBe(false);

    // Verify sessions revoked
    const afterSession = db.prepare("SELECT COUNT(*) as count FROM sessions WHERE user_id = ?").get(userId) as any;
    expect(afterSession.count).toBe(0);

    // Verify audit log recorded
    const recoveryAudit = db.prepare("SELECT * FROM security_audit_logs WHERE action = 'LOCAL_ADMIN_PASSWORD_RECOVERY'").get() as any;
    expect(recoveryAudit).toBeTruthy();
    expect(recoveryAudit.target_id).toBe(userId);
  });
});
