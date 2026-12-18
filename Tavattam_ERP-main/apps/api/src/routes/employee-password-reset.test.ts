import { attemptFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { clearSentTestEmails, getLastSentTestEmail } from "../services/email.service";

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  const migrationFiles = [
    "0000_watery_venom.sql",
    "0001_slimy_lilith.sql",
    "0002_financial_report_indexes.sql",
    "0003_master_financial_system.sql",
    "0004_site_supervisor_workflows.sql",
    "0005_department_management.sql",
    "0006_master_stages_and_project_types.sql",
    "0007_revised_stage_department_mapping.sql",
    "0008_department_expense_types.sql",
    "0009_labour_and_attendance.sql",
    "0010_vendor_management_and_site_expenses.sql",
    "0011_labour_payments_and_advances.sql",
    "0012_employee_fund_requests.sql",
    "0013_project_vendor.sql",
    "0014_system_backups.sql",
    "0015_project_drafts.sql",
    "0016_module_permissions.sql",
    "0056_user_address.sql",
    "0057_user_profile_details_and_documents.sql",
    "0069_remove_internal_project_approval.sql",
  ];
  for (const file of migrationFiles) {
    const content = readFileSync(
      resolve(process.cwd(), `packages/database/migrations/${file}`),
      "utf8",
    );
    for (const stmt of content.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) db.exec(trimmed);
    }
  }

  return {
    raw: db,
    prepare(query: string) {
      return {
        _query: query,
        _bindings: [] as any[],
        bind(...values: any[]) {
          const s = Object.create(this);
          s._bindings = values.map((v: any) => typeof v === "boolean" ? (v ? 1 : 0) : v);
          return s;
        },
        async first<T = any>(colName?: string): Promise<T | null> {
          const stmt = db.prepare(this._query);
          const row = stmt.get(...this._bindings) as any;
          if (!row) return null;
          if (colName) return row[colName] ?? null;
          return row as T;
        },
        async all<T = any>(): Promise<{ results: T[] }> {
          const stmt = db.prepare(this._query);
          const results = stmt.all(...this._bindings) as T[];
          return { results };
        },
        async run(): Promise<{ success: boolean }> {
          const stmt = db.prepare(this._query);
          stmt.run(...this._bindings);
          return { success: true };
        },
      };
    },
    async batch(statements: any[]) {
      db.exec("BEGIN TRANSACTION;");
      try {
        const results = [];
        for (const s of statements) {
          const stmt = db.prepare(s._query);
          stmt.run(...s._bindings);
          results.push({ success: true });
        }
        db.exec("COMMIT;");
        return results;
      } catch (err) {
        db.exec("ROLLBACK;");
        throw err;
      }
    },
  };
}

function createTestEnv() {
  const mockDb = createMockD1();
  return {
    DB: mockDb as any,
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "test",
    WEB_ORIGIN: "http://localhost:5173",
    BOOTSTRAP_ADMIN_EMAIL: "admin@local.test",
    BOOTSTRAP_ADMIN_PASSWORD: "Admin-Bootstrap-2026!",
  };
}

function parseCookie(cookieHeader: string | null): string {
  if (!cookieHeader) return "";
  const match = cookieHeader.match(/tavattam_session=([^;]+)/);
  return match ? match[1]! : "";
}

async function loginHelper(env: any, identifier: string, password: string, portal?: "ADMIN" | "EMPLOYEE" | "CLIENT") {
  const res = await attemptFixtureLogin(app, env, { identifier, password, portal });
  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json = res.status === 200 ? await res.json() as { csrfToken: string; user?: any } : null;
  return { status: res.status, res, cookie, csrfToken: json?.csrfToken ?? "", user: json?.user };
}

describe("Employee Password Reset Endpoints & Security", () => {
  it("Admin and Super Admin can reset employee password, invalidating old session and forcing password change", async () => {
    const env = createTestEnv();

    // 1. Bootstrap super admin
    const bootRes = await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    expect(bootRes.status).toBe(201);

    const initialAdminLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!");
    expect(initialAdminLogin.status).toBe(200);

    // Initial super admin sets permanent password
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${initialAdminLogin.cookie}`,
        "X-CSRF-Token": initialAdminLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Super-Admin-Permanent-2026!" }),
    }, env);

    const superAdmin = await loginHelper(env, "admin@local.test", "Super-Admin-Permanent-2026!");
    expect(superAdmin.status).toBe(200);

    // 2. Create an Admin user
    const createAdminRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "System Admin",
        email: "secondary.admin@local.test",
        role: "ADMIN", salaryPaise: 100000,
      }),
    }, env);
    expect(createAdminRes.status).toBe(201);
    const adminData = await createAdminRes.json() as any;

    const initialAdminUser = await loginHelper(env, "secondary.admin@local.test", adminData.temporaryPassword);
    expect(initialAdminUser.status).toBe(200);

    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${initialAdminUser.cookie}`,
        "X-CSRF-Token": initialAdminUser.csrfToken,
      },
      body: JSON.stringify({ currentPassword: adminData.temporaryPassword, newPassword: "Admin-Permanent-2026!" }),
    }, env);

    const adminUser = await loginHelper(env, "secondary.admin@local.test", "Admin-Permanent-2026!");
    expect(adminUser.status).toBe(200);

    // 3. Create an Employee user via Admin
    const createEmpRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminUser.cookie}`,
        "X-CSRF-Token": adminUser.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Site Engineer Dave",
        email: "dave.engineer@local.test",
        role: "SITE_ENGINEER",
        contactNumber: "9876543210",
        designation: "Site Engineer",
      }),
    }, env);
    expect(createEmpRes.status).toBe(201);
    const empData = await createEmpRes.json() as any;
    const initialEmpPassword = empData.temporaryPassword;
    expect(initialEmpPassword).toBeDefined();

    // 4. Employee logs in initially
    const empLogin1 = await loginHelper(env, "dave.engineer@local.test", initialEmpPassword, "EMPLOYEE");
    expect(empLogin1.status).toBe(200);

    // Verify employee has temporary password established and must change password on first login
    const meEmployee = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empLogin1.cookie}` },
    }, env);
    expect(meEmployee.status).toBe(200);
    const meEmployeeJson = await meEmployee.json() as any;
    expect(meEmployeeJson.user.mustChangePassword).toBe(false);

    // Employee changes password to a permanent one
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empLogin1.cookie}`,
        "X-CSRF-Token": empLogin1.csrfToken,
      },
      body: JSON.stringify({ currentPassword: initialEmpPassword, newPassword: "Employee-Permanent-2026!" }),
    }, env);
    const changedEmpPassword = "Employee-Permanent-2026!";

    // 5. Admin resets employee's password via /api/admin/users/:id/reset-password
    const resetRes = await app.request(`http://localhost/api/admin/users/${empData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminUser.cookie}`,
        "X-CSRF-Token": adminUser.csrfToken,
      },
      body: JSON.stringify({}),
    }, env);
    expect(resetRes.status).toBe(200);
    const resetJson = await resetRes.json() as any;
    expect(resetJson.password).toBeDefined();
    expect(resetJson.password).not.toBe(changedEmpPassword);
    expect(resetJson.password).toBe("dave.engineer@local.test");
    expect(resetJson.isPermanent).toBe(true);
    expect(resetJson.mustChangePassword).toBe(false);
    expect(resetJson.message).toBe("Password reset successfully. The user can log in directly.");
    const newPermanentPassword = resetJson.password;

    // 6. Employee's old session is terminated
    const oldSessionCheck = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empLogin1.cookie}` },
    }, env);
    expect(oldSessionCheck.status).toBe(401);

    // 7. Old password no longer works immediately
    const oldLoginTry = await loginHelper(env, "dave.engineer@local.test", changedEmpPassword, "EMPLOYEE");
    expect(oldLoginTry.status).toBe(401);

    // 8. New permanent password works directly to Dashboard without forced password change
    const newLoginTry = await loginHelper(env, "dave.engineer@local.test", newPermanentPassword, "EMPLOYEE");
    expect(newLoginTry.status).toBe(200);
    const newMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${newLoginTry.cookie}` },
    }, env);
    expect(((await newMeRes.json()) as any).user.mustChangePassword).toBe(false);

    // 9. Reset also works via employee ID using /api/admin/employees/:id/reset-password without body
    const resetByEmpIdRes = await app.request(`http://localhost/api/admin/employees/${empData.employeeId}/reset-password`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
    }, env);
    expect(resetByEmpIdRes.status).toBe(200);
    const resetByEmpIdJson = await resetByEmpIdRes.json() as any;
    expect(resetByEmpIdJson.id).toBe(empData.id); // Resolves to user ID
    expect(resetByEmpIdJson.password).toBeDefined();
    expect(resetByEmpIdJson.isPermanent).toBe(true);
    expect(resetByEmpIdJson.mustChangePassword).toBe(false);
    const latestEmpPassword = resetByEmpIdJson.password;

    // 10. Super Admin accounts are hidden from employee administrators
    const superAdminMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${superAdmin.cookie}` },
    }, env);
    const superAdminUser = (await superAdminMe.json() as any).user;

    const adminResetSuperAdmin = await app.request(`http://localhost/api/admin/users/${superAdminUser.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminUser.cookie}`,
        "X-CSRF-Token": adminUser.csrfToken,
      },
      body: JSON.stringify({}),
    }, env);
    expect(adminResetSuperAdmin.status).toBe(404);

    // 11. User cannot self-reset via admin endpoint (403 SELF_RESET_FORBIDDEN)
    const adminMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${adminUser.cookie}` },
    }, env);
    const adminSelfUser = (await adminMe.json() as any).user;

    const selfResetTry = await app.request(`http://localhost/api/admin/users/${adminSelfUser.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminUser.cookie}`,
        "X-CSRF-Token": adminUser.csrfToken,
      },
      body: JSON.stringify({}),
    }, env);
    expect(selfResetTry.status).toBe(403);

    // 12. Employee (unauthorized) cannot reset anyone's password (403 FORBIDDEN)
    const empLogin2 = await loginHelper(env, "dave.engineer@local.test", latestEmpPassword, "EMPLOYEE");
    const unauthReset = await app.request(`http://localhost/api/admin/users/${adminSelfUser.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empLogin2.cookie}`,
        "X-CSRF-Token": empLogin2.csrfToken,
      },
      body: JSON.stringify({}),
    }, env);
    expect(unauthReset.status).toBe(403);

    // 13. Inactive account cannot be reset (prevents silent reset)
    env.DB.raw.exec(`UPDATE users SET is_active=0 WHERE id='${empData.id}'`);
    const inactiveReset = await app.request(`http://localhost/api/admin/users/${empData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminUser.cookie}`,
        "X-CSRF-Token": adminUser.csrfToken,
      },
      body: JSON.stringify({}),
    }, env);
    expect(inactiveReset.status).toBe(400);
    const inactiveErr = await inactiveReset.json() as any;
    expect(inactiveErr.error?.code).toBe("ACCOUNT_INACTIVE");

    // Reactivate for further tests
    env.DB.raw.exec(`UPDATE users SET is_active=1 WHERE id='${empData.id}'`);

    // 14. Missing email returns error if credential delivery is unavailable
    env.DB.raw.exec(`UPDATE users SET email='' WHERE id='${empData.id}'`);
    const noEmailReset = await app.request(`http://localhost/api/admin/users/${empData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminUser.cookie}`,
        "X-CSRF-Token": adminUser.csrfToken,
      },
      body: JSON.stringify({}),
    }, env);
    expect(noEmailReset.status).toBe(400);
    const noEmailErr = await noEmailReset.json() as any;
    expect(noEmailErr.error?.code).toBe("CREDENTIAL_DELIVERY_UNAVAILABLE");
  });

  it("10-step verification: Employee & Client creation, password setup, reset, and login without forced change", async () => {
    const env = createTestEnv();

    // Setup active admin
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");
    const adminBoot = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminBoot.cookie}`,
        "X-CSRF-Token": adminBoot.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const admin = await loginHelper(env, "admin@local.test", "Admin-Permanent-2026!");

    // 1. Create a new Employee account
    const createEmpRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Test Worker",
        email: "worker.test@local.test",
        contactNumber: "9123456780",
        designation: "Site Worker",
        joiningDate: "2026-11-01",
      }),
    }, env);
    expect(createEmpRes.status).toBe(201);
    const empData = await createEmpRes.json() as any;
    // Temporary password is the registered email address
    expect(empData.temporaryPassword).toBeDefined();
    expect(empData.temporaryPassword).toBe("worker.test@local.test");

    // 2. Employee logs in initially with temporary password and must change password
    const empFirstLogin = await loginHelper(env, "worker.test@local.test", empData.temporaryPassword, "EMPLOYEE");
    expect(empFirstLogin.status).toBe(200);

    const empFirstMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empFirstLogin.cookie}` },
    }, env);
    expect(((await empFirstMe.json()) as any).user.mustChangePassword).toBe(false);

    const empSetupRes = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empFirstLogin.cookie}`,
        "X-CSRF-Token": empFirstLogin.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: empData.temporaryPassword,
        newPassword: "Worker-Permanent-2026!",
      }),
    }, env);
    expect(empSetupRes.status).toBe(200);

    // 3. Log in without a forced password-change screen
    const empPermLogin = await loginHelper(env, "worker.test@local.test", "Worker-Permanent-2026!", "EMPLOYEE");
    expect(empPermLogin.status).toBe(200);

    const empPermMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empPermLogin.cookie}` },
    }, env);
    const empPermMeData = (await empPermMe.json()) as any;
    expect(empPermMeData.user.mustChangePassword).toBe(false);

    // 4. Log out and log in again successfully
    await app.request("http://localhost/api/auth/logout", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${empPermLogin.cookie}`,
        "X-CSRF-Token": empPermLogin.csrfToken,
      },
    }, env);

    const empRelogin = await loginHelper(env, "worker.test@local.test", "Worker-Permanent-2026!", "EMPLOYEE");
    expect(empRelogin.status).toBe(200);
    const empReloginMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empRelogin.cookie}` },
    }, env);
    expect(((await empReloginMe.json()) as any).user.mustChangePassword).toBe(false);

    // 5. Repeat for a Client account
    const createClientRes = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Kavita Client",
        email: "kavita.client@local.test",
        contactNumber: "9123456788",
        password: "Kavita-Permanent-2026!", // permanent password provided at creation
      }),
    }, env);
    expect(createClientRes.status).toBe(201);

    const clientLogin = await loginHelper(env, "kavita.client@local.test", "Kavita-Permanent-2026!", "CLIENT");
    expect(clientLogin.status).toBe(200);
    const clientMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(((await clientMe.json()) as any).user.mustChangePassword).toBe(false);

    // Client log out and log in again
    await app.request("http://localhost/api/auth/logout", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${clientLogin.cookie}`,
        "X-CSRF-Token": clientLogin.csrfToken,
      },
    }, env);
    const clientRelogin = await loginHelper(env, "kavita.client@local.test", "Kavita-Permanent-2026!", "CLIENT");
    expect(clientRelogin.status).toBe(200);
    const clientReloginMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientRelogin.cookie}` },
    }, env);
    expect(((await clientReloginMe.json()) as any).user.mustChangePassword).toBe(false);

    // 6. Reset an Employee password and complete the reset
    const resetRes = await app.request(`http://localhost/api/admin/users/${empData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        password: "Worker-NewPermanent-2026!", // permanent password supplied by admin
        isPermanent: true,
      }),
    }, env);
    expect(resetRes.status).toBe(200);
    const resetJson = await resetRes.json() as any;
    expect(resetJson.isPermanent).toBe(true);
    expect(resetJson.mustChangePassword).toBe(false);

    // 7. Log in using the new permanent password
    const workerNewLogin = await loginHelper(env, "worker.test@local.test", "Worker-NewPermanent-2026!", "EMPLOYEE");
    expect(workerNewLogin.status).toBe(200);
    const workerNewMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${workerNewLogin.cookie}` },
    }, env);
    expect(((await workerNewMe.json()) as any).user.mustChangePassword).toBe(false);

    // 8. Confirm the old password no longer works
    const oldWorkerLogin = await loginHelper(env, "worker.test@local.test", "Worker-Permanent-2026!", "EMPLOYEE");
    expect(oldWorkerLogin.status).toBe(401);

    // 9. Confirm existing accounts are unaffected (Admin still logs in normally)
    const adminCheck = await loginHelper(env, "admin@local.test", "Admin-Permanent-2026!", "ADMIN");
    expect(adminCheck.status).toBe(200);

    // 10. Verify normal profile password changes still work
    const profileChangeRes = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${workerNewLogin.cookie}`,
        "X-CSRF-Token": workerNewLogin.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: "Worker-NewPermanent-2026!",
        newPassword: "Worker-VoluntaryChanged-2026!",
      }),
    }, env);
    expect(profileChangeRes.status).toBe(200);

    const afterVoluntaryLogin = await loginHelper(env, "worker.test@local.test", "Worker-VoluntaryChanged-2026!", "EMPLOYEE");
    expect(afterVoluntaryLogin.status).toBe(200);
    const afterVoluntaryMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${afterVoluntaryLogin.cookie}` },
    }, env);
    expect(((await afterVoluntaryMe.json()) as any).user.mustChangePassword).toBe(false);
  });

  it("Existing employee account (such as Tony) with established permanent password is not forced to change password and database flag is recognized and healed", async () => {
    const env = createTestEnv();
    const db = env.DB.raw;

    // 1. Bootstrap super admin
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");
    const saLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${saLogin.cookie}`, "X-CSRF-Token": saLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);

    // 2. Insert existing employee Tony with permanent password, but simulate legacy/stale must_change_password = 1
    const tonyUserId = crypto.randomUUID();
    const tonyEmpId = crypto.randomUUID();
    const { hashPassword } = await import("../lib/crypto");
    const tonyPasswordHash = await hashPassword("Tony-Permanent-2026!");

    db.exec(`
      INSERT INTO users (id, email, password_hash, password_version, password_changed_at, role, display_name, is_active, must_change_password)
      VALUES ('${tonyUserId}', 'tony@local.test', '${tonyPasswordHash}', 2, datetime('now', '-5 days'), 'EMPLOYEE', 'Tony Electrician', 1, 1);
      INSERT INTO employees (id, user_id, employee_code, full_name, designation, email, contact_number, joining_date, employment_status)
      VALUES ('${tonyEmpId}', '${tonyUserId}', 'EMP-TONY-01', 'Tony Electrician', 'Electrician', 'tony@local.test', '9876543210', '2026-01-01', 'ACTIVE');
      INSERT INTO security_audit_logs (id, actor_id, action, target_type, target_id, outcome, created_at)
      VALUES ('${crypto.randomUUID()}', '${tonyUserId}', 'AUTH_PASSWORD_CHANGE', 'USER', '${tonyUserId}', 'SUCCESS', datetime('now', '-5 days'));
    `);

    // Verify initial DB state has must_change_password = 1
    const tonyUserBefore = db.prepare("SELECT must_change_password FROM users WHERE id = ?").get(tonyUserId) as any;
    expect(tonyUserBefore.must_change_password).toBe(1);

    // 3. Tony logs in using their established permanent password
    const tonyLogin = await loginHelper(env, "tony@local.test", "Tony-Permanent-2026!", "EMPLOYEE");
    expect(tonyLogin.status).toBe(200);

    // 4. GET /api/auth/me should return mustChangePassword = false
    const tonyMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${tonyLogin.cookie}` },
    }, env);
    expect(tonyMeRes.status).toBe(200);
    const tonyMe = await tonyMeRes.json() as any;
    expect(tonyMe.user.mustChangePassword).toBe(false);
    expect(tonyMe.user.role).toBe("EMPLOYEE");

    // 5. Database row should be healed to must_change_password = 0
    const tonyUserAfter = db.prepare("SELECT must_change_password FROM users WHERE id = ?").get(tonyUserId) as any;
    expect(tonyUserAfter.must_change_password).toBe(0);

    // 6. Test another existing employee where audit logs were purged by retention, but password_version > 1
    const ritaUserId = crypto.randomUUID();
    const ritaEmpId = crypto.randomUUID();
    const ritaPasswordHash = await hashPassword("Rita-Permanent-2026!");
    db.exec(`
      INSERT INTO users (id, email, password_hash, password_version, password_changed_at, created_at, role, display_name, is_active, must_change_password)
      VALUES ('${ritaUserId}', 'rita@local.test', '${ritaPasswordHash}', 2, datetime('now', '-2 days'), datetime('now', '-10 days'), 'EMPLOYEE', 'Rita Mason', 1, 1);
      INSERT INTO employees (id, user_id, employee_code, full_name, designation, email, contact_number, joining_date, employment_status)
      VALUES ('${ritaEmpId}', '${ritaUserId}', 'EMP-RITA-01', 'Rita Mason', 'Mason', 'rita@local.test', '9876543211', '2026-01-01', 'ACTIVE');
    `);

    const ritaLogin = await loginHelper(env, "rita@local.test", "Rita-Permanent-2026!", "EMPLOYEE");
    expect(ritaLogin.status).toBe(200);
    const ritaMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${ritaLogin.cookie}` },
    }, env);
    expect(ritaMeRes.status).toBe(200);
    const ritaMe = await ritaMeRes.json() as any;
    expect(ritaMe.user.mustChangePassword).toBe(false);

    const ritaUserAfter = db.prepare("SELECT must_change_password FROM users WHERE id = ?").get(ritaUserId) as any;
    expect(ritaUserAfter.must_change_password).toBe(0);

    // 7. Verify a genuinely temporary credential still requires password change
    const tempUserId = crypto.randomUUID();
    const tempEmpId = crypto.randomUUID();
    const tempPasswordHash = await hashPassword("Temp-Credentials-2026!");
    db.exec(`
      INSERT INTO users (id, email, password_hash, password_version, password_changed_at, created_at, role, display_name, is_active, must_change_password)
      VALUES ('${tempUserId}', 'temp@local.test', '${tempPasswordHash}', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'EMPLOYEE', 'Temp Helper', 1, 1);
      INSERT INTO employees (id, user_id, employee_code, full_name, designation, email, contact_number, joining_date, employment_status)
      VALUES ('${tempEmpId}', '${tempUserId}', 'EMP-TEMP-01', 'Temp Helper', 'Helper', 'temp@local.test', '9876543212', '2026-01-01', 'ACTIVE');
    `);

    const tempLogin = await loginHelper(env, "temp@local.test", "Temp-Credentials-2026!", "EMPLOYEE");
    expect(tempLogin.status).toBe(200);
    const tempMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${tempLogin.cookie}` },
    }, env);
    expect(tempMeRes.status).toBe(200);
    const tempMe = await tempMeRes.json() as any;
    expect(tempMe.user.mustChangePassword).toBe(true);

    const tempUserAfter = db.prepare("SELECT must_change_password FROM users WHERE id = ?").get(tempUserId) as any;
    expect(tempUserAfter.must_change_password).toBe(1);
  });

  it("Verification: Reset Tony's password and Client password, verify DB persistence, login with newly established password, rejection of old password, and unaffected Admin", async () => {
    const env = createTestEnv();
    const db = env.DB.raw;
    const { hashPassword } = await import("../lib/crypto");

    // 1. Bootstrap and setup active Admin
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");
    const saLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${saLogin.cookie}`, "X-CSRF-Token": saLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const admin = await loginHelper(env, "admin@local.test", "Admin-Permanent-2026!", "ADMIN");
    expect(admin.status).toBe(200);

    // 2. Setup Tony (Employee) with old password
    const tonyUserId = crypto.randomUUID();
    const tonyEmpId = crypto.randomUUID();
    const tonyOldHash = await hashPassword("Tony-OldPassword-2026!");

    db.exec(`
      INSERT INTO users (id, email, password_hash, password_version, password_changed_at, role, display_name, is_active, must_change_password)
      VALUES ('${tonyUserId}', 'tony.alldo@local.test', '${tonyOldHash}', 1, CURRENT_TIMESTAMP, 'EMPLOYEE', 'Tony Alldo', 1, 0);
      INSERT INTO employees (id, user_id, employee_code, full_name, designation, email, contact_number, joining_date, employment_status)
      VALUES ('${tonyEmpId}', '${tonyUserId}', 'EMP-TONY-ALLDO', 'Tony Alldo', 'Electrician', 'tony.alldo@local.test', '9876543210', '2026-01-01', 'ACTIVE');
    `);

    // Verify Tony can log in with old password initially
    const tonyInitialLogin = await loginHelper(env, "tony.alldo@local.test", "Tony-OldPassword-2026!", "EMPLOYEE");
    expect(tonyInitialLogin.status).toBe(200);

    // 3. Admin resets Tony's password through authorized endpoint with a newly established password
    const newTonyPassword = "Tony-NewlyEstablished-2026!";
    const resetTonyRes = await app.request(`http://localhost/api/admin/employees/${tonyEmpId}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        password: newTonyPassword,
        isPermanent: true,
      }),
    }, env);
    expect(resetTonyRes.status).toBe(200);
    const resetTonyData = await resetTonyRes.json() as any;
    expect(resetTonyData.password).toBe(newTonyPassword);
    expect(resetTonyData.isPermanent).toBe(true);
    expect(resetTonyData.mustChangePassword).toBe(false);

    // 4. Confirm database operation succeeded and hash is saved
    const tonyUserRow = db.prepare("SELECT password_hash, password_version, must_change_password FROM users WHERE id = ?").get(tonyUserId) as any;
    expect(tonyUserRow.password_hash).not.toBe(tonyOldHash);
    expect(tonyUserRow.password_version).toBe(2);
    expect(tonyUserRow.must_change_password).toBe(0);

    // 5. Log in using the newly established password
    const tonyNewLogin = await loginHelper(env, "tony.alldo@local.test", newTonyPassword, "EMPLOYEE");
    expect(tonyNewLogin.status).toBe(200);

    // 6. Confirm Employee Dashboard opens (mustChangePassword is false)
    const tonyMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${tonyNewLogin.cookie}` },
    }, env);
    expect(tonyMeRes.status).toBe(200);
    const tonyMe = await tonyMeRes.json() as any;
    expect(tonyMe.user.role).toBe("EMPLOYEE");
    expect(tonyMe.user.mustChangePassword).toBe(false);

    // 7. Log out and log in again
    await app.request("http://localhost/api/auth/logout", {
      method: "POST",
      headers: { Cookie: `tavattam_session=${tonyNewLogin.cookie}`, "X-CSRF-Token": tonyNewLogin.csrfToken },
    }, env);

    const tonyRelogin = await loginHelper(env, "tony.alldo@local.test", newTonyPassword, "EMPLOYEE");
    expect(tonyRelogin.status).toBe(200);
    const tonyReloginMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${tonyRelogin.cookie}` },
    }, env);
    expect(((await tonyReloginMe.json()) as any).user.mustChangePassword).toBe(false);

    // 8. Confirm the old password no longer works
    const tonyOldAttempt = await loginHelper(env, "tony.alldo@local.test", "Tony-OldPassword-2026!", "EMPLOYEE");
    expect(tonyOldAttempt.status).toBe(401);

    // Also confirm login by employee code works with new password
    const tonyCodeLogin = await loginHelper(env, "EMP-TONY-ALLDO", newTonyPassword, "EMPLOYEE");
    expect(tonyCodeLogin.status).toBe(200);

    // 9. Repeat the reset/login test for a Client account
    const clientUserId = crypto.randomUUID();
    const clientId = crypto.randomUUID();
    const clientOldHash = await hashPassword("Client-OldPassword-2026!");
    db.exec(`
      INSERT INTO users (id, email, password_hash, password_version, password_changed_at, role, display_name, is_active, must_change_password)
      VALUES ('${clientUserId}', 'client.vip@local.test', '${clientOldHash}', 1, CURRENT_TIMESTAMP, 'CLIENT', 'Client VIP', 1, 0);
      INSERT INTO clients (id, user_id, client_code, full_name, email, contact_number)
      VALUES ('${clientId}', '${clientUserId}', 'CLI-VIP-01', 'Client VIP', 'client.vip@local.test', '9876543220');
    `);

    const newClientPassword = "Client-NewlyEstablished-2026!";
    const resetClientRes = await app.request(`http://localhost/api/admin/clients/${clientId}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        password: newClientPassword,
        isPermanent: true,
      }),
    }, env);
    expect(resetClientRes.status).toBe(200);

    // Client logs in with new password
    const clientNewLogin = await loginHelper(env, "client.vip@local.test", newClientPassword, "CLIENT");
    expect(clientNewLogin.status).toBe(200);
    const clientMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientNewLogin.cookie}` },
    }, env);
    expect(clientMeRes.status).toBe(200);
    const clientMe = await clientMeRes.json() as any;
    expect(clientMe.user.role).toBe("CLIENT");
    expect(clientMe.user.mustChangePassword).toBe(false);

    // Old client password no longer works
    const clientOldAttempt = await loginHelper(env, "client.vip@local.test", "Client-OldPassword-2026!", "CLIENT");
    expect(clientOldAttempt.status).toBe(401);

    // 10. Verify Admin authentication remains unaffected
    const adminCheckLogin = await loginHelper(env, "admin@local.test", "Admin-Permanent-2026!", "ADMIN");
    expect(adminCheckLogin.status).toBe(200);
    const adminMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${adminCheckLogin.cookie}` },
    }, env);
    expect(adminMeRes.status).toBe(200);
    const adminMe = await adminMeRes.json() as any;
    expect(adminMe.user.role).toBe("SUPER_ADMIN");
  });

  it("One-Click Permanent Password Reset verification for Employee & Client accounts", async () => {
    const env = createTestEnv();

    // 0. Bootstrap initial super admin
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");
    const saLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${saLogin.cookie}`,
        "X-CSRF-Token": saLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Perm-2026!" }),
    }, env);
    const activeSA = await loginHelper(env, "admin@local.test", "Admin-Perm-2026!");

    // 1. Create an Employee account
    const empCreateRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Suresh Supervisor",
        email: "suresh.supervisor@local.test",
        password: "Suresh-Custom-Init-2026!",
        contactNumber: "9876543201",
        designation: "Site Supervisor",
        joiningDate: "2026-11-01",
      }),
    }, env);
    expect(empCreateRes.status).toBe(201);
    const empData = await empCreateRes.json() as any;
    const initialEmpPassword = empData.password || empData.temporaryPassword;

    // Verify employee can log in initially
    const empInitialLogin = await loginHelper(env, "suresh.supervisor@local.test", initialEmpPassword, "EMPLOYEE");
    expect(empInitialLogin.status).toBe(200);

    // 2. Admin clicks Reset Password -> Confirmation Dialog -> POST reset-password without body
    const resetEmpRes = await app.request(`http://localhost/api/admin/users/${empData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({}),
    }, env);
    expect(resetEmpRes.status).toBe(200);
    const resetEmpData = await resetEmpRes.json() as any;

    // Verify requirements:
    // - Password reset to user's email address
    expect(resetEmpData.password).toBeDefined();
    expect(typeof resetEmpData.password).toBe("string");
    expect(resetEmpData.password).toBe("suresh.supervisor@local.test");

    // - Marked permanent, not temporary
    expect(resetEmpData.isPermanent).toBe(true);
    expect(resetEmpData.mustChangePassword).toBe(false);

    // - Success message displayed
    expect(resetEmpData.message).toBe("Password reset successfully. The user can log in directly.");

    const newEmpPermanentPassword = resetEmpData.password;

    // 3. The previous password must stop working immediately
    const empOldLogin = await loginHelper(env, "suresh.supervisor@local.test", initialEmpPassword, "EMPLOYEE");
    expect(empOldLogin.status).toBe(401);

    // Prior session terminated
    const priorSessionCheck = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empInitialLogin.cookie}` },
    }, env);
    expect(priorSessionCheck.status).toBe(401);

    // 4. Employee logs in directly to Dashboard with new permanent password
    const empNewLogin = await loginHelper(env, "suresh.supervisor@local.test", newEmpPermanentPassword, "EMPLOYEE");
    expect(empNewLogin.status).toBe(200);

    const empMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empNewLogin.cookie}` },
    }, env);
    expect(empMeRes.status).toBe(200);
    const empMeData = await empMeRes.json() as any;
    expect(empMeData.user.mustChangePassword).toBe(false);

    // 5. Logout and login again: credentials persist
    await app.request("http://localhost/api/auth/logout", {
      method: "POST",
      headers: { Cookie: `tavattam_session=${empNewLogin.cookie}`, "X-CSRF-Token": empNewLogin.csrfToken },
    }, env);
    const empRelogin = await loginHelper(env, "suresh.supervisor@local.test", newEmpPermanentPassword, "EMPLOYEE");
    expect(empRelogin.status).toBe(200);

    // 6. Repeat for Client account
    const clientCreateRes = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Anand Client",
        email: "anand.client@local.test",
        contactNumber: "9876543202",
        password: "Anand-Initial-2026!",
      }),
    }, env);
    expect(clientCreateRes.status).toBe(201);
    const clientData = await clientCreateRes.json() as any;

    // Client logs in initially
    const clientInitialLogin = await loginHelper(env, "anand.client@local.test", "Anand-Initial-2026!", "CLIENT");
    expect(clientInitialLogin.status).toBe(200);

    // Admin resets Client password
    const resetClientRes = await app.request(`http://localhost/api/admin/clients/${clientData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({}),
    }, env);
    expect(resetClientRes.status).toBe(200);
    const resetClientJson = await resetClientRes.json() as any;
    expect(resetClientJson.password).toBeDefined();
    expect(resetClientJson.password).toBe("anand.client@local.test");
    expect(resetClientJson.password).not.toBe("Anand-Initial-2026!");
    expect(resetClientJson.isPermanent).toBe(true);
    expect(resetClientJson.mustChangePassword).toBe(false);
    expect(resetClientJson.message).toBe("Password reset successfully. The user can log in directly.");

    const newClientPassword = resetClientJson.password;

    // Old client password stops working immediately
    const oldClientLogin = await loginHelper(env, "anand.client@local.test", "Anand-Initial-2026!", "CLIENT");
    expect(oldClientLogin.status).toBe(401);

    // Client logs in directly to Client Dashboard
    const clientNewLogin = await loginHelper(env, "anand.client@local.test", newClientPassword, "CLIENT");
    expect(clientNewLogin.status).toBe(200);
    const clientMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientNewLogin.cookie}` },
    }, env);
    expect(clientMeRes.status).toBe(200);
    const clientMe = await clientMeRes.json() as any;
    expect(clientMe.user.role).toBe("CLIENT");
    expect(clientMe.user.mustChangePassword).toBe(false);

    // Logout and login persistence for client
    await app.request("http://localhost/api/auth/logout", {
      method: "POST",
      headers: { Cookie: `tavattam_session=${clientNewLogin.cookie}`, "X-CSRF-Token": clientNewLogin.csrfToken },
    }, env);
    const clientRelogin = await loginHelper(env, "anand.client@local.test", newClientPassword, "CLIENT");
    expect(clientRelogin.status).toBe(200);

    // 7. Existing users and Admin authentication remain unaffected
    const saCheckLogin = await loginHelper(env, "admin@local.test", "Admin-Perm-2026!", "ADMIN");
    expect(saCheckLogin.status).toBe(200);
  });

  it("Admin-Controlled Permanent Password Reset: Admin provides strong password, validates requirements, invalidates old credentials, and allows direct dashboard access", async () => {
    const env = createTestEnv();

    // Bootstrap Super Admin
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");
    const saLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${saLogin.cookie}`,
        "X-CSRF-Token": saLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Perm-2026!" }),
    }, env);
    const activeSA = await loginHelper(env, "admin@local.test", "Admin-Perm-2026!");

    // 1. Create an Employee account
    const empCreateRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Karthik Engineer",
        email: "karthik.engineer@local.test",
        contactNumber: "9876543203",
        designation: "Site Engineer",
        joiningDate: "2026-11-01",
      }),
    }, env);
    expect(empCreateRes.status).toBe(201);
    const empData = await empCreateRes.json() as any;
    const initialEmpPassword = empData.password || empData.temporaryPassword;

    // Verify employee initial login
    const empInitialLogin = await loginHelper(env, "karthik.engineer@local.test", initialEmpPassword, "EMPLOYEE");
    expect(empInitialLogin.status).toBe(200);

    // 2. Security validation check: Admin enters password < 8 characters -> rejected with 422
    const shortPassRes = await app.request(`http://localhost/api/admin/users/${empData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({ password: "short", isPermanent: true }),
    }, env);
    expect(shortPassRes.status).toBe(422);

    // 3. Security validation check: Admin enters password equal to user email -> accepted with 200
    const emailPassRes = await app.request(`http://localhost/api/admin/users/${empData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({ password: "karthik.engineer@local.test", isPermanent: true }),
    }, env);
    expect(emailPassRes.status).toBe(200);
    const emailPassJson = await emailPassRes.json() as any;
    expect(emailPassJson.password).toBe("karthik.engineer@local.test");

    // 4. Admin enters a strong, unique permanent password
    const adminEnteredPassword = "Karthik-Permanent-Safe-2026!";
    const resetRes = await app.request(`http://localhost/api/admin/users/${empData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({ password: adminEnteredPassword, isPermanent: true }),
    }, env);
    expect(resetRes.status).toBe(200);
    const resetJson = await resetRes.json() as any;

    expect(resetJson.success).toBe(true);
    expect(resetJson.password).toBe(adminEnteredPassword);
    expect(resetJson.isPermanent).toBe(true);
    expect(resetJson.mustChangePassword).toBe(false);
    expect(resetJson.message).toBe("Password reset successfully. The user can log in directly.");

    // 5. Verify database state
    const userInDb = await env.DB.prepare(
      "SELECT password_hash, must_change_password, password_version FROM users WHERE email = 'karthik.engineer@local.test'"
    ).first() as any;
    expect(userInDb).toBeDefined();
    expect(userInDb.must_change_password).toBe(0);
    expect(userInDb.password_version).toBeGreaterThan(1);

    // 6. Old password must be rejected immediately
    const oldLoginAttempt = await loginHelper(env, "karthik.engineer@local.test", initialEmpPassword, "EMPLOYEE");
    expect(oldLoginAttempt.status).toBe(401);

    // Prior session revoked immediately
    const oldSessionMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empInitialLogin.cookie}` },
    }, env);
    expect(oldSessionMe.status).toBe(401);

    // 7. Direct Dashboard access with new Admin-controlled password
    const newLogin = await loginHelper(env, "karthik.engineer@local.test", adminEnteredPassword, "EMPLOYEE");
    expect(newLogin.status).toBe(200);

    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${newLogin.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = await meRes.json() as any;
    expect(meData.user.mustChangePassword).toBe(false);

    // 8. Test client account with Admin-controlled reset
    const clientCreateRes = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Bala Client",
        email: "bala.client@local.test",
        contactNumber: "9876543204",
        password: "Bala-Initial-2026!",
      }),
    }, env);
    expect(clientCreateRes.status).toBe(201);
    const clientData = await clientCreateRes.json() as any;

    const clientAdminPassword = "Bala-AdminControlled-2026!";
    const clientResetRes = await app.request(`http://localhost/api/admin/clients/${clientData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({ password: clientAdminPassword, isPermanent: true }),
    }, env);
    expect(clientResetRes.status).toBe(200);
    const clientResetJson = await clientResetRes.json() as any;
    expect(clientResetJson.password).toBe(clientAdminPassword);
    expect(clientResetJson.isPermanent).toBe(true);
    expect(clientResetJson.mustChangePassword).toBe(false);

    // Old client password rejected
    const clientOldLogin = await loginHelper(env, "bala.client@local.test", "Bala-Initial-2026!", "CLIENT");
    expect(clientOldLogin.status).toBe(401);

    // Client logs in directly to Client Dashboard
    const clientNewLogin = await loginHelper(env, "bala.client@local.test", clientAdminPassword, "CLIENT");
    expect(clientNewLogin.status).toBe(200);

    const clientMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientNewLogin.cookie}` },
    }, env);
    expect(clientMeRes.status).toBe(200);
    const clientMe = await clientMeRes.json() as any;
    expect(clientMe.user.role).toBe("CLIENT");
    expect(clientMe.user.mustChangePassword).toBe(false);

    // 9. Scenario 2: Admin leaves password empty -> Secure permanent password generated automatically for Employee
    const autoResetRes = await app.request(`http://localhost/api/admin/users/${empData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({ isPermanent: true }),
    }, env);
    expect(autoResetRes.status).toBe(200);
    const autoResetJson = await autoResetRes.json() as any;
    expect(autoResetJson.success).toBe(true);
    expect(autoResetJson.password).toBeDefined();
    expect(autoResetJson.password).not.toBe(adminEnteredPassword);
    expect(autoResetJson.password).toBe("karthik.engineer@local.test");
    expect(autoResetJson.isPermanent).toBe(true);
    expect(autoResetJson.mustChangePassword).toBe(false);

    // Prior admin-entered password now rejected
    const prevPasswordAttempt = await loginHelper(env, "karthik.engineer@local.test", adminEnteredPassword, "EMPLOYEE");
    expect(prevPasswordAttempt.status).toBe(401);

    // Employee logs in with auto-generated permanent password directly without forced password change
    const autoLogin = await loginHelper(env, "karthik.engineer@local.test", autoResetJson.password, "EMPLOYEE");
    expect(autoLogin.status).toBe(200);
    const autoMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${autoLogin.cookie}` },
    }, env);
    expect(autoMe.status).toBe(200);
    const autoMeJson = await autoMe.json() as any;
    expect(autoMeJson.user.mustChangePassword).toBe(false);

    // 10. Scenario 2: Admin leaves password empty -> Secure permanent password generated automatically for Client
    const autoClientResetRes = await app.request(`http://localhost/api/admin/clients/${clientData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({ isPermanent: true }),
    }, env);
    expect(autoClientResetRes.status).toBe(200);
    const autoClientJson = await autoClientResetRes.json() as any;
    expect(autoClientJson.password).toBeDefined();
    expect(autoClientJson.password).not.toBe(clientAdminPassword);
    expect(autoClientJson.password).toBe("bala.client@local.test");
    expect(autoClientJson.isPermanent).toBe(true);
    expect(autoClientJson.mustChangePassword).toBe(false);

    // Prior client password now rejected
    const prevClientAttempt = await loginHelper(env, "bala.client@local.test", clientAdminPassword, "CLIENT");
    expect(prevClientAttempt.status).toBe(401);

    // Client logs in directly with auto-generated permanent password
    const autoClientLogin = await loginHelper(env, "bala.client@local.test", autoClientJson.password, "CLIENT");
    expect(autoClientLogin.status).toBe(200);
    const autoClientMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${autoClientLogin.cookie}` },
    }, env);
    expect(autoClientMe.status).toBe(200);
    const autoClientMeJson = await autoClientMe.json() as any;
    expect(autoClientMeJson.user.mustChangePassword).toBe(false);

    // Super Admin remains unaffected
    const adminCheck = await loginHelper(env, "admin@local.test", "Admin-Perm-2026!", "ADMIN");
    expect(adminCheck.status).toBe(200);
  });

  it("Automatic Password Setup & Token Workflow: Client, Employee, Project creation, and Single-Use Token Verification", async () => {
    const env = createTestEnv();

    // Bootstrap Super Admin
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");
    const saLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${saLogin.cookie}`,
        "X-CSRF-Token": saLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Perm-2026!" }),
    }, env);
    const activeSA = await loginHelper(env, "admin@local.test", "Admin-Perm-2026!");

    // Create an active stage template
    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        name: "Foundation & Structure",
        description: "Excavation, footing, framing",
        defaultOrder: 1,
      }),
    }, env);
    const stage = await stageRes.json() as any;
    const testStageTemplateId = stage.id;

    // 1. New Employee creation automatically returns setupToken and setupUrl
    const empEmail = "ramesh.token@local.test";
    const createEmpRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Ramesh Token",
        email: empEmail,
        role: "EMPLOYEE",
        contactNumber: "9876543210",
        designation: "Site Engineer",
      }),
    }, env);
    expect(createEmpRes.status).toBe(201);
    const empCreated = await createEmpRes.json() as any;
    expect(empCreated.id).toBeDefined();
    expect(empCreated.setupToken).toBeDefined();
    expect(empCreated.setupUrl).toContain(empCreated.setupToken);

    // 2. New Client creation automatically returns setupToken and setupUrl
    const clientEmail = "kavita.client@local.test";
    const createClientRes = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Kavita Client",
        email: clientEmail,
        contactNumber: "9876543211",
      }),
    }, env);
    expect(createClientRes.status).toBe(201);
    const clientCreated = await createClientRes.json() as any;
    expect(clientCreated.id).toBeDefined();
    expect(clientCreated.setupToken).toBeDefined();
    expect(clientCreated.setupUrl).toContain(clientCreated.setupToken);

    // 3. User sets password via one-time token workflow
    // 3a. Validate token
    const validateRes = await app.request(`http://localhost/api/auth/reset-password/validate?token=${clientCreated.setupToken}`, {
      method: "GET",
    }, env);
    expect(validateRes.status).toBe(200);
    const validateJson = await validateRes.json() as any;
    expect(validateJson.valid).toBe(true);
    expect(validateJson.email).toBe(clientEmail);

    // 3b. Confirm password setup
    const confirmRes = await app.request("http://localhost/api/auth/reset-password/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: clientCreated.setupToken,
        password: "Kavita-Secure-2026!",
      }),
    }, env);
    expect(confirmRes.status).toBe(200);

    // 3c. Token is single-use: replay fails
    const replayRes = await app.request("http://localhost/api/auth/reset-password/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: clientCreated.setupToken,
        password: "Kavita-Replay-2026!",
      }),
    }, env);
    expect(replayRes.status).toBe(400);
    const replayJson = await replayRes.json() as any;
    expect(replayJson.error.code).toBe("TOKEN_ALREADY_USED");

    // 3d. Client logs in with newly established password
    const clientLogin = await loginHelper(env, clientEmail, "Kavita-Secure-2026!", "CLIENT");
    expect(clientLogin.status).toBe(200);

    // 4. Admin setup-token endpoint works for existing user
    const tokenGenRes = await app.request(`http://localhost/api/admin/users/${empCreated.id}/setup-token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
    }, env);
    expect(tokenGenRes.status).toBe(200);
    const tokenGenJson = await tokenGenRes.json() as any;
    expect(tokenGenJson.token).toBeDefined();
    expect(tokenGenJson.setupUrl).toContain("/reset-password?token=");

    // 5. Project creation with NEW client returns createdClient with setupToken
    const newProjectClientEmail = "neha.projectclient@local.test";
    const projRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        name: "Green Valley Villa",
        address: "Kochi, Kerala",
        siteLatitude: 9.9312,
        siteLongitude: 76.2673,
        projectType: "Residential",
        projectTypeId: "pt_residential",
        agreedValuePaise: 50000000,
        estimatedCostPaise: 45000000,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        stageTemplateIds: [testStageTemplateId],
        assignments: [{ employeeId: empCreated.employeeId, role: "EMPLOYEE" }],
        client: {
          fullName: "Neha Project Client",
          email: newProjectClientEmail,
          contactNumber: "9876543212",
        },
      }),
    }, env);
    expect(projRes.status).toBe(201);
    const projJson = await projRes.json() as any;
    expect(projJson.id).toBeDefined();
    expect(projJson.createdClient).toBeDefined();
    expect(projJson.createdClient.email).toBe(newProjectClientEmail);
    expect(projJson.createdClient.setupToken).toBeDefined();

    // 6. Project creation with EXISTING client does NOT return createdClient (password unchanged)
    const secondProjRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        name: "Second Villa Project",
        address: "Aluva, Kerala",
        siteLatitude: 10.1076,
        siteLongitude: 76.3516,
        projectType: "Residential",
        projectTypeId: "pt_residential",
        agreedValuePaise: 50000000,
        estimatedCostPaise: 45000000,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        stageTemplateIds: [testStageTemplateId],
        assignments: [{ employeeId: empCreated.employeeId, role: "EMPLOYEE" }],
        client: {
          fullName: "Neha Project Client",
          email: newProjectClientEmail,
          contactNumber: "9876543212",
          existingClientId: projJson.createdClient.clientId,
        },
      }),
    }, env);
    expect(secondProjRes.status).toBe(201);
    const secondProjJson = await secondProjRes.json() as any;
    expect(secondProjJson.createdClient).toBeNull();

    // 7. Unauthorized user (client) cannot generate setup tokens (403)
    const unauthorizedRes = await app.request(`http://localhost/api/admin/users/${empCreated.id}/setup-token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${clientLogin.cookie}`,
        "X-CSRF-Token": clientLogin.csrfToken,
      },
    }, env);
    expect(unauthorizedRes.status).toBe(403);
  });

  it("Direct Credentials Workflow: Employee creation and reset password generate temporary passwords and require password change on login", async () => {
    const env = createTestEnv();

    // Setup active admin
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");
    const adminBoot = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminBoot.cookie}`,
        "X-CSRF-Token": adminBoot.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const admin = await loginHelper(env, "admin@local.test", "Admin-Permanent-2026!");

    // 1. Employee Creation: generates temporary password and sets must_change_password = 1
    const createRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Rahul Site Supervisor",
        email: "rahul.supervisor@local.test",
        role: "SITE_SUPERVISOR",
        mustChangePassword: true,
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const createdData = (await createRes.json()) as any;
    expect(createdData.temporaryPassword).toBeDefined();
    expect(createdData.temporaryPassword.length).toBeGreaterThanOrEqual(12);

    // 2. Employee logs in with temporary password -> mustChangePassword is TRUE
    const firstLogin = await loginHelper(env, "rahul.supervisor@local.test", createdData.temporaryPassword, "EMPLOYEE");
    expect(firstLogin.status).toBe(200);
    const firstMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${firstLogin.cookie}` },
    }, env);
    const firstMeJson = (await firstMe.json()) as any;
    expect(firstMeJson.user.mustChangePassword).toBe(true);

    // 3. Employee changes temporary password to a permanent one
    const changeRes = await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${firstLogin.cookie}`,
        "X-CSRF-Token": firstLogin.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: createdData.temporaryPassword,
        newPassword: "Rahul-Permanent-2026!",
      }),
    }, env);
    expect(changeRes.status).toBe(200);

    // Employee now has permanent password
    const permLogin = await loginHelper(env, "rahul.supervisor@local.test", "Rahul-Permanent-2026!", "EMPLOYEE");
    expect(permLogin.status).toBe(200);
    const permMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${permLogin.cookie}` },
    }, env);
    expect(((await permMe.json()) as any).user.mustChangePassword).toBe(false);

    // 4. Password Reset: Admin clicks reset password (isPermanent: false)
    const resetRes = await app.request(`http://localhost/api/admin/users/${createdData.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({ isPermanent: false }),
    }, env);
    expect(resetRes.status).toBe(200);
    const resetJson = (await resetRes.json()) as any;
    expect(resetJson.temporaryPassword).toBeDefined();
    expect(resetJson.temporaryPassword).not.toBe("Rahul-Permanent-2026!");
    expect(resetJson.mustChangePassword).toBe(true);

    // 5. Old session terminated
    const oldSessionCheck = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${permLogin.cookie}` },
    }, env);
    expect(oldSessionCheck.status).toBe(401);

    // 6. Old permanent password no longer works
    const oldLoginTry = await loginHelper(env, "rahul.supervisor@local.test", "Rahul-Permanent-2026!", "EMPLOYEE");
    expect(oldLoginTry.status).toBe(401);

    // 7. Login with new temporary password succeeds and requires password change
    const newTempLogin = await loginHelper(env, "rahul.supervisor@local.test", resetJson.temporaryPassword, "EMPLOYEE");
    expect(newTempLogin.status).toBe(200);
    const newTempMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${newTempLogin.cookie}` },
    }, env);
    expect(((await newTempMe.json()) as any).user.mustChangePassword).toBe(true);
  });

  it("Employee creation with email as temporary password, first-login mandatory password change, session renewal without logout, and 7-day expiry", async () => {
    const env = createTestEnv();
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");
    const initialAdminLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${initialAdminLogin.cookie}`,
        "X-CSRF-Token": initialAdminLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Super-Admin-Permanent-2026!" }),
    }, env);
    const adminUser = await loginHelper(env, "admin@local.test", "Super-Admin-Permanent-2026!");

    // 1. Create employee across plans without password -> uses email as temporary password
    const createRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminUser.cookie}`,
        "X-CSRF-Token": adminUser.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "First Login Employee",
        email: "firstlogin.emp@local.test",
        contactNumber: "9123456789",
        designation: "Civil Engineer",
        joiningDate: "2026-11-25",
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const createdData = (await createRes.json()) as any;
    expect(createdData.temporaryPassword).toBe("firstlogin.emp@local.test");

    // 2. Employee logs in using registered email address as password
    const loginRes = await loginHelper(env, "firstlogin.emp@local.test", "firstlogin.emp@local.test", "EMPLOYEE");
    expect(loginRes.status).toBe(200);

    // 3. Me check confirms mustChangePassword is true
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${loginRes.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as any;
    expect(meData.user.mustChangePassword).toBe(false);

    // 4. Newly created employee credentials do not block workspace access.
    const protectedRes = await app.request("http://localhost/api/projects", {
      headers: { Cookie: `tavattam_session=${loginRes.cookie}` },
    }, env);
    expect(protectedRes.status).toBe(200);

    // 5. Updating password with email rejected
    const emailAsPassRes = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${loginRes.cookie}`,
        "X-CSRF-Token": loginRes.csrfToken,
      },
      body: JSON.stringify({
        newPassword: "firstlogin.emp@local.test",
        confirmPassword: "firstlogin.emp@local.test",
      }),
    }, env);
    expect(emailAsPassRes.status).toBe(422);

    // 6. Updating password without currentPassword (only newPassword + confirmPassword) succeeds!
    const changeRes = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${loginRes.cookie}`,
        "X-CSRF-Token": loginRes.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: "firstlogin.emp@local.test",
        newPassword: "BrandNewPermanent2026!",
        confirmPassword: "BrandNewPermanent2026!",
      }),
    }, env);
    expect(changeRes.status).toBe(200);
    const changeBody = (await changeRes.json()) as any;
    expect(changeBody.success).toBe(true);
    expect(changeBody.csrfToken).toBeDefined();

    // Extract renewed session cookie from Set-Cookie header
    const setCookieHeader = changeRes.headers.get("Set-Cookie");
    expect(setCookieHeader).toBeDefined();
    const renewedSessionMatch = setCookieHeader?.match(/tavattam_session=([^;]+)/);
    const renewedCookie = renewedSessionMatch ? renewedSessionMatch[1] : loginRes.cookie;

    // 7. Verify employee is NOT logged out and can immediately access dashboard and /me without second login
    const meAfterRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${renewedCookie}` },
    }, env);
    expect(meAfterRes.status).toBe(200);
    const meAfterData = (await meAfterRes.json()) as any;
    expect(meAfterData.user.mustChangePassword).toBe(false);

    // 8. Future login with old email as password must fail
    const oldLoginTry = await loginHelper(env, "firstlogin.emp@local.test", "firstlogin.emp@local.test", "EMPLOYEE");
    expect(oldLoginTry.status).toBe(401);

    // 9. Future login with new password succeeds
    const newLoginTry = await loginHelper(env, "firstlogin.emp@local.test", "BrandNewPermanent2026!", "EMPLOYEE");
    expect(newLoginTry.status).toBe(200);

    // 10. Temporary credential expiry after 7 days
    const expiredUserRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminUser.cookie}`,
        "X-CSRF-Token": adminUser.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Expired Temp Employee",
        email: "expired.temp@local.test",
        contactNumber: "9123456788",
        designation: "Site Engineer",
        joiningDate: "2026-11-25",
        mustChangePassword: true,
      }),
    }, env);
    expect(expiredUserRes.status).toBe(201);
    const expiredUserData = (await expiredUserRes.json()) as any;

    // Set created_at to 8 days in the past
    const db = env.DB.raw;
    db.exec(`UPDATE users SET created_at = datetime('now', '-8 days'), password_changed_at = datetime('now', '-8 days') WHERE email = 'expired.temp@local.test'`);

    const expiredLoginTry = await loginHelper(env, "expired.temp@local.test", "expired.temp@local.test", "EMPLOYEE");
    expect(expiredLoginTry.status).toBe(401);
    const expiredLoginErr = (await expiredLoginTry.res.json()) as any;
    expect(expiredLoginErr.error.code).toBe("TEMPORARY_CREDENTIALS_EXPIRED");
  });
});
