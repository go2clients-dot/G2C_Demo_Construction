import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { hashPassword } from "../lib/crypto";
import { PLAN_TOKENS } from "../services/plan-validator.service";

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
    "0023_project_tasks_and_daily_updates.sql",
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
    async exec(query: string) {
      db.exec(query);
      return { count: 1, duration: 0 };
    },
  };
}

function createTestEnv() {
  const mockDb = createMockD1();
  return {
    DB: mockDb as any,
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
    BOOTSTRAP_ADMIN_EMAIL: "admin@local.test",
    BOOTSTRAP_ADMIN_PASSWORD: "Admin-Bootstrap-2026!",
  };
}

async function linkAdminEmployee(env: ReturnType<typeof createTestEnv>, id: string, email: string) {
  await env.DB.prepare(`INSERT INTO employees (id,user_id,employee_code,full_name,email,contact_number,designation,joining_date,salary_paise)
    VALUES (?,?,?,?,?,'9000000000','Manager','2026-01-01',1200000)`)
    .bind(`employee-${id}`, id, `code-${id}`, id, email).run();
}

function parseCookie(cookieHeader: string | null): string {
  if (!cookieHeader) return "";
  const match = cookieHeader.match(/tavattam_session=([^;]+)/);
  return match ? match[1]! : "";
}

async function loginHelper(env: any, identifier: string, password: string, portal?: "ADMIN" | "EMPLOYEE" | "CLIENT") {
  return submitLogin(env, "/login", { identifier, password, portal });
}

async function superAdminLogin(env: any, email: string, password: string) {
  return submitLogin(env, "/super-admin/login", { email, password });
}

async function submitLogin(env: any, entry: string, input: object) {
  const res = await app.request("http://localhost/api/auth" + entry, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }, env);
  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const rawSetCookie = res.headers.get("Set-Cookie");
  const json = res.status === 200 ? await res.json() as { csrfToken: string } : null;
  return { status: res.status, res, cookie, rawSetCookie, csrfToken: json?.csrfToken ?? "" };
}

describe("Phase 12: Authentication & Authorization Verification", () => {
  it("1. Dedicated Super Admin login succeeds with cookie and CSRF token", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    const login = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    expect(login.status).toBe(200);
    expect(login.cookie).toBeTruthy();
    expect(login.csrfToken).toBeTruthy();

    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${login.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const me = await meRes.json() as any;
    expect(me.user.email).toBe("admin@local.test");
    expect(me.user.role).toBe("SUPER_ADMIN");
  });

  it("2. Correct employee login works with email or employee code", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");

    // First change admin password so admin can access protected creation endpoints
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    // Create employee
    const createRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Rohan Engineer",
        email: "rohan@local.test",
        role: "SITE_ENGINEER",
        department: "Site Operations",
        contactNumber: "9876543210",
        designation: "Site Engineer",
        joiningDate: "2026-10-12",
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const empData = await createRes.json() as any;
    expect(empData.temporaryPassword).toBeTruthy();
    expect(empData.employeeCode).toBeTruthy();

    // Login using email
    const loginByEmail = await loginHelper(env, "rohan@local.test", empData.temporaryPassword, "EMPLOYEE");
    expect(loginByEmail.status).toBe(200);

    // Login using employee code
    const loginByCode = await loginHelper(env, empData.employeeCode, empData.temporaryPassword, "EMPLOYEE");
    expect(loginByCode.status).toBe(200);
  });

  it("3. Invalid password returns generic 401 without timing or detailed leakage", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    const fail = await superAdminLogin(env, "admin@local.test", "Wrong-Password-999!");
    expect(fail.status).toBe(401);
    const json = await fail.res.json() as any;
    expect(json.error.code).toBe("INVALID_CREDENTIALS");
    expect(json.error.message).toBe("Email or password is incorrect");
  });

  it("4. Disabled account cannot authenticate", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const createRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Disabled Test",
        email: "disabled@local.test",
        role: "EMPLOYEE",
        department: "General",
        joiningDate: "2026-10-12",
      }),
    }, env);
    const empData = await createRes.json() as any;

    // Disable the account
    const disableRes = await app.request(`http://localhost/api/admin/users/${empData.id}/disable`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ disabled: true }),
    }, env);
    expect(disableRes.status).toBe(200);

    // Attempt login returns generic 401
    const attempt = await loginHelper(env, "disabled@local.test", empData.temporaryPassword);
    expect(attempt.status).toBe(401);
    const json = await attempt.res.json() as any;
    expect(json.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("5. Nonexistent account returns generic 401 identical to invalid credentials", async () => {
    const env = createTestEnv();
    const attempt = await loginHelper(env, "ghost@doesnotexist.test", "Random-Password-123!");
    expect(attempt.status).toBe(401);
    const json = await attempt.res.json() as any;
    expect(json.error.code).toBe("INVALID_CREDENTIALS");
    expect(json.error.message).toBe("Email or password is incorrect");
  });

  it("6. Invalid or expired session is rejected with 401", async () => {
    const env = createTestEnv();
    const res = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: "tavattam_session=invalid-forged-session-token-12345" },
    }, env);
    expect(res.status).toBe(401);
  });

  it("touches session idle expiry only when due and still rejects an expired session", async () => {
    const env = createTestEnv();
    const password = "P2-Session-Verification!";
    env.DB.raw.prepare(`INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES ('session-timing','session-timing@example.invalid',?,'SUPER_ADMIN','Session Timing',0)`)
      .run(await hashPassword(password));
    const login = await superAdminLogin(env, "session-timing@example.invalid", password);
    expect(login.status).toBe(200);
    const headers = { Cookie: `tavattam_session=${login.cookie}` };
    const read = () => env.DB.raw.prepare("SELECT last_seen_at, idle_expires_at FROM sessions WHERE user_id='session-timing'").get();
    env.DB.raw.exec(`UPDATE sessions SET last_seen_at=datetime('now','-1 minute'),
      idle_expires_at=datetime('now','+30 minutes') WHERE user_id='session-timing'`);
    const fresh = read();
    expect((await app.request("/api/auth/me", { headers }, env)).status).toBe(200);
    expect(read()).toEqual(fresh);

    env.DB.raw.exec("UPDATE sessions SET last_seen_at=datetime('now','-6 minutes') WHERE user_id='session-timing'");
    expect((await app.request("/api/auth/me", { headers }, env)).status).toBe(200);
    expect(read()).not.toEqual(fresh);
    expect(env.DB.raw.prepare(`SELECT last_seen_at >= datetime('now','-10 seconds') AS touched
      FROM sessions WHERE user_id='session-timing'`).get()).toEqual({ touched: 1 });

    env.DB.raw.exec("UPDATE sessions SET idle_expires_at=datetime('now','-1 second') WHERE user_id='session-timing'");
    expect((await app.request("/api/auth/me", { headers }, env)).status).toBe(401);
  });

  it("7. Logout immediately revokes session in database", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const login = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");

    const logoutRes = await app.request("http://localhost/api/auth/logout", {
      method: "POST",
      headers: { Cookie: `tavattam_session=${login.cookie}`, "X-CSRF-Token": login.csrfToken },
    }, env);
    expect(logoutRes.status).toBe(204);

    // Subsequent access with revoked session cookie fails
    const check = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${login.cookie}` },
    }, env);
    expect(check.status).toBe(401);
  });

  it("8. Password reset invalidates active sessions and rejects old password", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const createRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Reset Target",
        email: "target@local.test",
        role: "EMPLOYEE",
        department: "General",
        joiningDate: "2026-10-12",
      }),
    }, env);
    const targetData = await createRes.json() as any;
    const oldPassword = targetData.temporaryPassword;

    // Login employee once
    const empLogin = await loginHelper(env, "target@local.test", oldPassword);
    expect(empLogin.status).toBe(200);

    // Employee changes password to a permanent one
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${empLogin.cookie}`, "X-CSRF-Token": empLogin.csrfToken },
      body: JSON.stringify({ currentPassword: oldPassword, newPassword: "Permanent-Target-2026!" }),
    }, env);
    const activePassword = "Permanent-Target-2026!";

    // Admin resets employee's password
    const resetRes = await app.request(`http://localhost/api/admin/users/${targetData.id}/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({}),
    }, env);
    expect(resetRes.status).toBe(200);
    const resetData = await resetRes.json() as any;
    expect(resetData.success).toBe(true);

    const newPassword = resetData.password || resetData.temporaryPassword;
    expect(newPassword).toBeDefined();

    // Prior session was revoked
    const checkOldSession = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empLogin.cookie}` },
    }, env);
    expect(checkOldSession.status).toBe(401);

    // Login with old permanent password fails
    const oldLoginAttempt = await loginHelper(env, "target@local.test", activePassword);
    expect(oldLoginAttempt.status).toBe(401);

    // Login with new password succeeds
    const newLoginAttempt = await loginHelper(env, "target@local.test", newPassword);
    expect(newLoginAttempt.status).toBe(200);
  });

  it("9. First-login password change is enforced on protected workspace endpoints", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");

    // Admin has mustChangePassword = true, trying to access /api/admin/users is blocked
    const blockedRes = await app.request("http://localhost/api/admin/users", {
      headers: { Cookie: `tavattam_session=${adminLogin.cookie}` },
    }, env);
    expect(blockedRes.status).toBe(403);
    const blockedJson = await blockedRes.json() as any;
    expect(blockedJson.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

    // Admin changes temporary password
    const changeRes = await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    expect(changeRes.status).toBe(200);

    // Sign in with new password
    const nextAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");
    const allowedRes = await app.request("http://localhost/api/admin/users", {
      headers: { Cookie: `tavattam_session=${nextAdmin.cookie}` },
    }, env);
    expect(allowedRes.status).toBe(200);
  });

  it("10. Admin-only endpoints are denied to employees", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const createRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Plain Employee",
        email: "plain@local.test",
        role: "EMPLOYEE",
        department: "Site",
        joiningDate: "2026-10-12",
      }),
    }, env);
    const empData = await createRes.json() as any;

    const empLogin = await loginHelper(env, "plain@local.test", empData.temporaryPassword);
    // Change password so employee isn't blocked by mustChangePassword
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${empLogin.cookie}`, "X-CSRF-Token": empLogin.csrfToken },
      body: JSON.stringify({ currentPassword: empData.temporaryPassword, newPassword: "Employee-Permanent-2026!" }),
    }, env);
    const activeEmp = await loginHelper(env, "plain@local.test", "Employee-Permanent-2026!");

    // Accessing admin endpoint /api/admin/users is denied with 403
    const deniedRes = await app.request("http://localhost/api/admin/users", {
      headers: { Cookie: `tavattam_session=${activeEmp.cookie}` },
    }, env);
    expect(deniedRes.status).toBe(403);
    const deniedJson = await deniedRes.json() as any;
    expect(deniedJson.error.code).toBe("FORBIDDEN");
  });

  it("11. Project-scoped authorization denies unassigned employees", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    // Create stage template
    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ name: "Stage 1", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    // Create assigned employee
    const assignedRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ salaryPaise: 100000, fullName: "Assigned Dev", email: "assigned@local.test", role: "SITE_ENGINEER", department: "Eng", contactNumber: "9000000011", designation: "SE", joiningDate: "2026-10-12" }),
    }, env);
    const assignedData = await assignedRes.json() as any;

    // Create unassigned employee
    const unassignedRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ salaryPaise: 100000, fullName: "Unassigned Dev", email: "unassigned@local.test", role: "SITE_ENGINEER", department: "Eng", contactNumber: "9000000022", designation: "SE", joiningDate: "2026-10-12" }),
    }, env);
    const unassignedData = await unassignedRes.json() as any;

    // Create project assigning only 'assigned' employee
    const projectRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "Test Villa", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419,
        description: "Villa project",
        projectType: "Residential",
        address: "Site A, Kerala",
        siteInformation: "Site info",
        clientRequirements: "All good",
        clientBudgetPaise: 15000000,
        estimatedCostPaise: 14000000,
        agreedValuePaise: 14500000,
        expectedStartDate: "2026-10-13",
        expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: assignedData.employeeId, role: "SITE_ENGINEER" }],
        client: { fullName: "Client Test", email: "client@test.local", contactNumber: "9000000003", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);
    const project = await projectRes.json() as any;

    // Employee logins after changing password
    const unassignedLogin = await loginHelper(env, "unassigned@local.test", unassignedData.temporaryPassword);
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${unassignedLogin.cookie}`, "X-CSRF-Token": unassignedLogin.csrfToken },
      body: JSON.stringify({ currentPassword: unassignedData.temporaryPassword, newPassword: "Unassigned-Perm-2026!" }),
    }, env);
    const activeUnassigned = await loginHelper(env, "unassigned@local.test", "Unassigned-Perm-2026!");

    // Unassigned employee accessing project receives 404 (PROJECT_NOT_FOUND)
    const unassignedAccessRes = await app.request(`http://localhost/api/projects/${project.id}`, {
      headers: { Cookie: `tavattam_session=${activeUnassigned.cookie}` },
    }, env);
    expect(unassignedAccessRes.status).toBe(404);

    // Assigned employee accessing project succeeds with 200
    const assignedLogin = await loginHelper(env, "assigned@local.test", assignedData.temporaryPassword);
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${assignedLogin.cookie}`, "X-CSRF-Token": assignedLogin.csrfToken },
      body: JSON.stringify({ currentPassword: assignedData.temporaryPassword, newPassword: "Assigned-Perm-2026!" }),
    }, env);
    const activeAssigned = await loginHelper(env, "assigned@local.test", "Assigned-Perm-2026!");

    const assignedAccessRes = await app.request(`http://localhost/api/projects/${project.id}`, {
      headers: { Cookie: `tavattam_session=${activeAssigned.cookie}` },
    }, env);
    expect(assignedAccessRes.status).toBe(200);
  });

  it("11b. Project creation succeeds with EMPLOYEE role assignment", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ name: "Foundation Stage", description: "Stage 1", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ salaryPaise: 100000, fullName: "General Staff", email: "general.staff@local.test", role: "EMPLOYEE", department: "Field", contactNumber: "9000000033", designation: "Field Staff", joiningDate: "2026-10-12" }),
    }, env);
    const empData = await empRes.json() as any;

    const projectRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "General Project", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419,
        description: "General project test",
        projectType: "Commercial",
        address: "Site B, Kerala",
        siteInformation: "Site info",
        clientRequirements: "All good",
        clientBudgetPaise: 10000000,
        estimatedCostPaise: 9000000,
        agreedValuePaise: 9500000,
        expectedStartDate: "2026-10-13",
        expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "EMPLOYEE" }],
        client: { fullName: "General Client", email: "genclient@test.local", contactNumber: "9000000034", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);
    expect(projectRes.status).toBe(201);
    const project = await projectRes.json() as any;
    expect(project.id).toBeDefined();

    // 11c. Creating second project with same client email reuses client without UNIQUE constraint error
    const secondProjectRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "Second Project Same Client", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419,
        description: "Second project test",
        projectType: "Commercial",
        address: "Site C, Kerala",
        siteInformation: "Site info",
        clientRequirements: "All good",
        clientBudgetPaise: 10000000,
        estimatedCostPaise: 9000000,
        agreedValuePaise: 9500000,
        expectedStartDate: "2026-10-13",
        expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "EMPLOYEE" }],
        client: { fullName: "General Client", email: "genclient@test.local", contactNumber: "9000000034" },
      }),
    }, env);
    expect(secondProjectRes.status).toBe(201);
    const secondProject = await secondProjectRes.json() as any;
    expect(secondProject.id).toBeDefined();

    // 11d. Creating project with email of an employee rejects with clear conflict error
    const conflictRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "Conflicting Client Project", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419,
        description: "Conflict test",
        projectType: "Commercial",
        address: "Site D, Kerala",
        siteInformation: "Site info",
        clientRequirements: "All good",
        clientBudgetPaise: 10000000,
        estimatedCostPaise: 9000000,
        agreedValuePaise: 9500000,
        expectedStartDate: "2026-10-13",
        expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "EMPLOYEE" }],
        client: { fullName: "Staff Client", email: "general.staff@local.test", contactNumber: "9000000033", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);
    expect(conflictRes.status).toBe(409);
    const conflictBody = await conflictRes.json() as any;
    expect(conflictBody.error.code).toBe("CLIENT_EMAIL_CONFLICT");
  });

  it("12. Privilege escalation attempts are prevented", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const superAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    // Super Admin creates a standard ADMIN user
    const createAdminRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${superAdmin.cookie}`, "X-CSRF-Token": superAdmin.csrfToken },
      body: JSON.stringify({
        fullName: "Standard Admin",
        email: "standard-admin@local.test",
        role: "ADMIN",
        salaryPaise: 1200000,
        department: "Administration",
      }),
    }, env);
    expect(createAdminRes.status).toBe(201);
    const adminData = await createAdminRes.json() as any;

    const stdLogin = await loginHelper(env, "standard-admin@local.test", adminData.temporaryPassword);
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${stdLogin.cookie}`, "X-CSRF-Token": stdLogin.csrfToken },
      body: JSON.stringify({ currentPassword: adminData.temporaryPassword, newPassword: "Standard-Admin-Perm-2026!" }),
    }, env);
    const activeStdAdmin = await loginHelper(env, "standard-admin@local.test", "Standard-Admin-Perm-2026!");

    // 1. Standard Admin cannot self-promote to SUPER_ADMIN
    const selfPromote = await app.request(`http://localhost/api/admin/users/${adminData.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeStdAdmin.cookie}`, "X-CSRF-Token": activeStdAdmin.csrfToken },
      body: JSON.stringify({ role: "SUPER_ADMIN" }),
    }, env);
    expect(selfPromote.status).toBe(403);

    // 2. Standard Admin cannot create another ADMIN or SUPER_ADMIN
    const createElevated = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeStdAdmin.cookie}`, "X-CSRF-Token": activeStdAdmin.csrfToken },
      body: JSON.stringify({ fullName: "New Super", email: "newsuper@local.test", role: "SUPER_ADMIN" }),
    }, env);
    expect(createElevated.status).toBe(403);

    // 3. Standard Admin cannot disable the SUPER_ADMIN
    const meSuper = await (await app.request("http://localhost/api/auth/me", { headers: { Cookie: `tavattam_session=${superAdmin.cookie}` } }, env)).json() as any;
    const disableSuper = await app.request(`http://localhost/api/admin/users/${meSuper.user.id}/disable`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeStdAdmin.cookie}`, "X-CSRF-Token": activeStdAdmin.csrfToken },
      body: JSON.stringify({ disabled: true }),
    }, env);
    expect(disableSuper.status).toBe(404);
  });

  it("13. CSRF and cookie protections are enforced", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const login = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");

    // Verify cookie security attributes
    expect(login.rawSetCookie).toContain("HttpOnly");
    expect(login.rawSetCookie).toContain("SameSite=Strict");
    expect(login.rawSetCookie).toContain("Path=/");

    // Mutation request without CSRF token is rejected with 403
    const missingCsrf = await app.request("http://localhost/api/auth/logout", {
      method: "POST",
      headers: { Cookie: `tavattam_session=${login.cookie}` },
    }, env);
    expect(missingCsrf.status).toBe(403);
    const jsonMissing = await missingCsrf.json() as any;
    expect(jsonMissing.error.code).toBe("CSRF_INVALID");

    // Mutation request with wrong CSRF token is rejected with 403
    const wrongCsrf = await app.request("http://localhost/api/auth/logout", {
      method: "POST",
      headers: { Cookie: `tavattam_session=${login.cookie}`, "X-CSRF-Token": "bogus-csrf-token" },
    }, env);
    expect(wrongCsrf.status).toBe(403);
  });

  it("14. No password or hash leakage in API responses", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const login = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${login.cookie}`, "X-CSRF-Token": login.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const meText = await (await app.request("http://localhost/api/auth/me", { headers: { Cookie: `tavattam_session=${activeAdmin.cookie}` } }, env)).text();
    expect(meText.toLowerCase()).not.toContain("password_hash");
    expect(meText.toLowerCase()).not.toContain("pbkdf2");

    const usersText = await (await app.request("http://localhost/api/admin/users", { headers: { Cookie: `tavattam_session=${activeAdmin.cookie}` } }, env)).text();
    expect(usersText.toLowerCase()).not.toContain("password_hash");
    expect(usersText.toLowerCase()).not.toContain("pbkdf2");
  });

  it("15. Login rate limiting triggers after repeated failed attempts", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    for (let i = 0; i < 8; i++) {
      const res = await superAdminLogin(env, "admin@local.test", `Wrong-${i}!`);
      expect(res.status).toBe(401);
    }

    // 9th attempt should be rate limited (429)
    const rateLimitedRes = await superAdminLogin(env, "admin@local.test", "Wrong-9!");
    expect(rateLimitedRes.status).toBe(429);
    const json = await rateLimitedRes.res.json() as any;
    expect(json.error.code).toBe("LOGIN_RATE_LIMITED");
  });

  it("16. Local bootstrap consistency: rejects duplicate or unauthorized attempts", async () => {
    const env = createTestEnv();
    // 1. Invalid credentials denied with 403
    const badRes = await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Wrong-Bootstrap-Password-123!" }),
    }, env);
    expect(badRes.status).toBe(403);

    // 2. Valid credentials succeed with 201
    const goodRes = await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    expect(goodRes.status).toBe(201);

    // 3. Second bootstrap call fails with 409 ALREADY_BOOTSTRAPPED
    const dupRes = await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    expect(dupRes.status).toBe(409);
    const dupJson = await dupRes.json() as any;
    expect(dupJson.error.code).toBe("ALREADY_BOOTSTRAPPED");
  });

  it("17. Password change validation: enforces minimum 8 characters and allows letters-only, digits-only, and mixed passwords", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");

    // 1. Password shorter than 8 characters is rejected
    const resShort = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "short7!" }),
    }, env);
    expect(resShort.status).toBe(422);
    const jsonShort = await resShort.json() as any;
    expect(jsonShort.error.code).toBe("VALIDATION_ERROR");
    expect(jsonShort.error.message).toBe("Password must contain at least 8 characters");

    // 2. Incorrect current password is rejected
    const resWrongCurrent = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "WrongCurrentPassword123", newPassword: "ValidNewPass1" }),
    }, env);
    expect(resWrongCurrent.status).toBe(401);

    // 3. New password identical to current password is rejected
    const resIdentical = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Bootstrap-2026!" }),
    }, env);
    expect(resIdentical.status).toBe(422);
    const jsonIdentical = await resIdentical.json() as any;
    expect(jsonIdentical.error.code).toBe("VALIDATION_ERROR");
    expect(jsonIdentical.error.message).toBe("New password must be different");

    // 4. Eight-letter password without uppercase, digits, or symbols is accepted
    const resLetters = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "onlyletters" }),
    }, env);
    expect(resLetters.status).toBe(200);

    // Login with new letters-only password works
    const lettersLogin = await superAdminLogin(env, "admin@local.test", "onlyletters");
    expect(lettersLogin.status).toBe(200);

    // 5. Eight-digit password is accepted
    const resDigits = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${lettersLogin.cookie}`, "X-CSRF-Token": lettersLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "onlyletters", newPassword: "12345678" }),
    }, env);
    expect(resDigits.status).toBe(200);

    // Login with 8-digit password works
    const digitsLogin = await superAdminLogin(env, "admin@local.test", "12345678");
    expect(digitsLogin.status).toBe(200);

    // 6. Mixed-character password is accepted
    const resMixed = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${digitsLogin.cookie}`, "X-CSRF-Token": digitsLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "12345678", newPassword: "FinalMixedPass2026!" }),
    }, env);
    expect(resMixed.status).toBe(200);

    // Old passwords no longer work
    const oldLogin1 = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    expect(oldLogin1.status).toBe(401);
    const oldLogin2 = await superAdminLogin(env, "admin@local.test", "12345678");
    expect(oldLogin2.status).toBe(401);

    // New password logs in successfully
    const newLogin = await superAdminLogin(env, "admin@local.test", "FinalMixedPass2026!");
    expect(newLogin.status).toBe(200);
  });

  it("18. Client login succeeds with registered email and Client Code in CLIENT portal", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ name: "Client Stage", description: "Stage 1", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Assigned Engineer", email: "engineer@local.test", role: "SITE_ENGINEER",
        contactNumber: "9000000001", designation: "Site Engineer", joiningDate: "2026-01-01",
      }),
    }, env);
    const empData = await empRes.json() as any;

    const projectRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "Client Villa", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419, description: "Villa desc", projectType: "Residential", address: "Kochi Site, Kerala",
        siteInformation: "Site info", clientRequirements: "All good", clientBudgetPaise: 50000000, estimatedCostPaise: 45000000, agreedValuePaise: 50000000,
        expectedStartDate: "2026-10-13", expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "SITE_ENGINEER" }],
        client: { fullName: "Client One", email: "client1@test.local", contactNumber: "9000000002", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);
    const projectJson = await projectRes.json() as any;
    expect(projectJson.error).toBeUndefined();
    expect(projectRes.status).toBe(201);

    const clientRow = await env.DB.prepare("SELECT client_code, user_id FROM clients WHERE email = 'client1@test.local'").first() as any;
    expect(clientRow?.client_code).toBeTruthy();

    // 1. Client login via registered email + CLIENT portal
    const emailLogin = await loginHelper(env, "client1@test.local", "Client-Pass-1234!", "CLIENT");
    expect(emailLogin.status).toBe(200);
    expect(emailLogin.cookie).toBeTruthy();
    expect(emailLogin.csrfToken).toBeTruthy();

    // Verify /auth/me returns role CLIENT and clientId
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${emailLogin.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = await meRes.json() as any;
    expect(meData.user.role).toBe("CLIENT");
    expect(meData.user.clientId).toBeTruthy();
    expect(meData.user.mustChangePassword).toBe(false);

    // 2. Client login via Client Code + CLIENT portal
    const codeLogin = await loginHelper(env, clientRow.client_code, "Client-Pass-1234!", "CLIENT");
    expect(codeLogin.status).toBe(200);
    expect(codeLogin.cookie).toBeTruthy();

    // Case-insensitivity check on Client Code
    const lowerCodeLogin = await loginHelper(env, clientRow.client_code.toLowerCase(), "Client-Pass-1234!", "CLIENT");
    expect(lowerCodeLogin.status).toBe(200);
  });

  it("19. Portal isolation prevents cross-portal authentication and denies invalid credentials", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ name: "Stage X", description: "Desc", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Staff Member", email: "staff@local.test", role: "EMPLOYEE",
        contactNumber: "9000000005", designation: "Staff", joiningDate: "2026-01-01",
      }),
    }, env);
    const empData = await empRes.json() as any;

    const projRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "Test Scope", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419, description: "Scope desc", projectType: "Commercial", address: "Site A, Kerala",
        siteInformation: "Site info", clientRequirements: "All good", clientBudgetPaise: 40000000, estimatedCostPaise: 38000000, agreedValuePaise: 40000000,
        expectedStartDate: "2026-10-13", expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "EMPLOYEE" }],
        client: { fullName: "Gated Client", email: "gated.client@test.local", contactNumber: "9000000006", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);
    expect(projRes.status).toBe(201);

    // 1. Client attempting ADMIN portal is rejected
    const clientAsAdmin = await loginHelper(env, "gated.client@test.local", "Client-Pass-1234!", "ADMIN");
    expect(clientAsAdmin.status).toBe(401);
    expect((await clientAsAdmin.res.json() as any).error.details.portal).toBe("CLIENT");

    // 2. Client attempting EMPLOYEE portal is rejected
    const clientAsEmp = await loginHelper(env, "gated.client@test.local", "Client-Pass-1234!", "EMPLOYEE");
    expect(clientAsEmp.status).toBe(401);
    expect((await clientAsEmp.res.json() as any).error.details.portal).toBe("CLIENT");

    // 3. Employee attempting CLIENT portal is rejected
    const empAsClient = await loginHelper(env, "staff@local.test", empData.temporaryPassword, "CLIENT");
    expect(empAsClient.status).toBe(401);
    expect((await empAsClient.res.json() as any).error.details.portal).toBe("EMPLOYEE");

    // 4. Admin attempting CLIENT portal is rejected
    const customerHash = await hashPassword("Customer-Admin-Password!");
    await env.DB.prepare(`INSERT INTO users(id,email,password_hash,role,display_name,must_change_password)
      VALUES ('customer-admin','customer-admin@example.test',?,'ADMIN','Customer Admin',0)`).bind(customerHash).run();
    await linkAdminEmployee(env, "customer-admin", "customer-admin@example.test");
    const adminAsClient = await loginHelper(env, "customer-admin@example.test", "Customer-Admin-Password!", "CLIENT");
    expect(adminAsClient.status).toBe(401);
    expect((await adminAsClient.res.json() as any).error.details.portal).toBe("EMPLOYEE");

    // 5. Wrong password in CLIENT portal is rejected
    const wrongPass = await loginHelper(env, "gated.client@test.local", "Wrong-Password-999!", "CLIENT");
    expect(wrongPass.status).toBe(401);
  });

  it("20. Client first-login enforces password change and updates credentials", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ name: "Stage 1", description: "Desc", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Worker", email: "worker@local.test", role: "EMPLOYEE",
        contactNumber: "9000000007", designation: "Worker", joiningDate: "2026-01-01",
      }),
    }, env);
    const empData = await empRes.json() as any;

    const projRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "Villa Change", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419, description: "Desc", projectType: "Villa", address: "Site A, Kerala",
        siteInformation: "Site info", clientRequirements: "All good", clientBudgetPaise: 40000000, estimatedCostPaise: 38000000, agreedValuePaise: 40000000,
        expectedStartDate: "2026-10-13", expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "EMPLOYEE" }],
        client: { fullName: "Change Client", email: "change.client@test.local", contactNumber: "9000000008", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);
    expect(projRes.status).toBe(201);

    const initialLogin = await loginHelper(env, "change.client@test.local", "Client-Pass-1234!", "CLIENT");
    expect(initialLogin.status).toBe(200);

    // Client changes password
    const changeRes = await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${initialLogin.cookie}`, "X-CSRF-Token": initialLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Client-Pass-1234!", newPassword: "Client-Permanent-2026!" }),
    }, env);
    expect(changeRes.status).toBe(200);

    // Old temporary password is invalidated
    const oldLogin = await loginHelper(env, "change.client@test.local", "Client-Pass-1234!", "CLIENT");
    expect(oldLogin.status).toBe(401);

    // New permanent password succeeds
    const permanentLogin = await loginHelper(env, "change.client@test.local", "Client-Permanent-2026!", "CLIENT");
    expect(permanentLogin.status).toBe(200);

    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${permanentLogin.cookie}` },
    }, env);
    const meData = await meRes.json() as any;
    expect(meData.user.mustChangePassword).toBe(false);
  });

  it("21. Cross-client project access is denied and financial accounts are hidden from clients", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ name: "Stage", description: "Desc", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Supervisor", email: "sup@local.test", role: "SITE_SUPERVISOR",
        contactNumber: "9000000009", designation: "Supervisor", joiningDate: "2026-01-01",
      }),
    }, env);
    const empData = await empRes.json() as any;

    // Create Project A for Client A
    const projARes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "Project Alpha", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419, description: "Desc A", projectType: "Residential", address: "Site A, Kerala",
        siteInformation: "Site info", clientRequirements: "All good", clientBudgetPaise: 50000000, estimatedCostPaise: 48000000, agreedValuePaise: 50000000,
        expectedStartDate: "2026-10-13", expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "SITE_SUPERVISOR" }],
        client: { fullName: "Client Alpha", email: "client.a@test.local", contactNumber: "9000000010", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);
    expect(projARes.status).toBe(201);
    const projA = await projARes.json() as any;

    // Create Project B for Client B
    const projBRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "Project Beta", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419, description: "Desc B", projectType: "Commercial", address: "Site B, Kerala",
        siteInformation: "Site info", clientRequirements: "All good", clientBudgetPaise: 90000000, estimatedCostPaise: 88000000, agreedValuePaise: 90000000,
        expectedStartDate: "2026-10-13", expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "SITE_SUPERVISOR" }],
        client: { fullName: "Client Beta", email: "client.b@test.local", contactNumber: "9000000011", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);
    expect(projBRes.status).toBe(201);
    const projB = await projBRes.json() as any;

    // This authorization scenario begins after internal approval. Dedicated
    // workflow tests cover the approval transition itself.
    env.DB.raw.prepare("UPDATE projects SET status='AWAITING_CLIENT_APPROVAL' WHERE id IN (?,?)")
      .run(projA.id, projB.id);

    const clientALogin = await loginHelper(env, "client.a@test.local", "Client-Pass-1234!", "CLIENT");
    expect(clientALogin.status).toBe(200);

    // Password change is optional for active clients - access succeeds and sees only Project Alpha
    const blockedRes = await app.request("http://localhost/api/projects", {
      headers: { Cookie: `tavattam_session=${clientALogin.cookie}` },
    }, env);
    expect(blockedRes.status).toBe(200);

    // Client A changes password to permanent password
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${clientALogin.cookie}`, "X-CSRF-Token": clientALogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Client-Pass-1234!", newPassword: "Client-Perm-2026!" }),
    }, env);
    const activeClientA = await loginHelper(env, "client.a@test.local", "Client-Perm-2026!", "CLIENT");
    expect(activeClientA.status).toBe(200);

    // Client A queries /api/projects -> sees only Project Alpha
    const listRes = await app.request("http://localhost/api/projects", {
      headers: { Cookie: `tavattam_session=${activeClientA.cookie}` },
    }, env);
    expect(listRes.status).toBe(200);
    const listData = await listRes.json() as any;
    expect(listData.items.length).toBe(1);
    expect(listData.items[0].id).toBe(projA.id);

    // Client A queries Project A detail -> succeeds, but internal financial accounts/expenses/transfers are hidden
    const detailARes = await app.request(`http://localhost/api/projects/${projA.id}`, {
      headers: { Cookie: `tavattam_session=${activeClientA.cookie}` },
    }, env);
    expect(detailARes.status).toBe(200);
    const detailA = await detailARes.json() as any;
    expect(detailA.accounts).toEqual([]);
    expect(detailA.transfers).toEqual([]);
    expect(detailA.expenses).toEqual([]);

    // Client A accessing Project B is denied with 404
    const crossAccessRes = await app.request(`http://localhost/api/projects/${projB.id}`, {
      headers: { Cookie: `tavattam_session=${activeClientA.cookie}` },
    }, env);
    expect(crossAccessRes.status).toBe(404);

    // Client A attempting admin-only user endpoint is forbidden (403)
    const adminEndpointRes = await app.request("http://localhost/api/admin/users", {
      headers: { Cookie: `tavattam_session=${activeClientA.cookie}` },
    }, env);
    expect(adminEndpointRes.status).toBe(403);
  });

  it("22. Admin User Management lists clients with Client Code and supports password reset", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ name: "Stage Z", description: "Desc", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Engineer", email: "eng@local.test", role: "SITE_ENGINEER",
        contactNumber: "9000000012", designation: "Engineer", joiningDate: "2026-01-01",
      }),
    }, env);
    const empData = await empRes.json() as any;

    const projRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        name: "Managed Project", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419, description: "Desc", projectType: "Residential", address: "Site A, Kerala",
        siteInformation: "Site info", clientRequirements: "All good", clientBudgetPaise: 60000000, estimatedCostPaise: 58000000, agreedValuePaise: 60000000,
        expectedStartDate: "2026-10-13", expectedCompletionDate: "2027-10-13",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "SITE_ENGINEER" }],
        client: { fullName: "Managed Client", email: "managed.client@test.local", contactNumber: "9000000013", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);
    expect(projRes.status).toBe(201);

    // Admin fetches /api/admin/users
    const usersRes = await app.request("http://localhost/api/admin/users", {
      headers: { Cookie: `tavattam_session=${activeAdmin.cookie}` },
    }, env);
    expect(usersRes.status).toBe(200);
    const usersData = await usersRes.json() as any;
    const clientUser = usersData.items.find((u: any) => u.email === "managed.client@test.local");
    expect(clientUser).toBeDefined();
    expect(clientUser.role).toBe("CLIENT");
    expect(clientUser.clientCode).toMatch(/^TAV-/);

    // Admin resets client password
    const resetRes = await app.request(`http://localhost/api/admin/users/${clientUser.id}/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({}),
    }, env);
    expect(resetRes.status).toBe(200);
    const resetData = await resetRes.json() as any;
    expect(resetData.success).toBe(true);

    const newClientPass = resetData.password || resetData.temporaryPassword;
    expect(newClientPass).toBeDefined();

    // Client signs in with new password
    const resetLogin = await loginHelper(env, "managed.client@test.local", newClientPass, "CLIENT");
    expect(resetLogin.status).toBe(200);
  });

  it("23. Client session includes clientCode and contactNumber in /api/auth/me", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const admin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ name: "Stage 1", description: "Desc", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Engineer Test", email: "engineer.test@test.local", role: "CIVIL_ENGINEER",
        contactNumber: "9123456789", designation: "Civil Engineer", joiningDate: "2026-01-01",
      }),
    }, env);
    const empData = await empRes.json() as any;

    await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Client House", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419, description: "Desc", projectType: "Villa", address: "Kochi, Kerala",
        siteInformation: "Site info", clientRequirements: "Requirements", clientBudgetPaise: 50000000, estimatedCostPaise: 48000000, agreedValuePaise: 50000000,
        expectedStartDate: "2026-10-15", expectedCompletionDate: "2027-10-15",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "CIVIL_ENGINEER" }],
        client: { fullName: "Karthik Client", email: "karthik.client@test.local", contactNumber: "9876543210", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);

    const clientLogin = await loginHelper(env, "karthik.client@test.local", "Client-Pass-1234!", "CLIENT");
    expect(clientLogin.status).toBe(200);

    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = await meRes.json() as any;
    expect(meData.user.role).toBe("CLIENT");
    expect(meData.user.displayName).toBe("Karthik Client");
    expect(meData.user.contactNumber).toBe("9876543210");
    expect(meData.user.clientCode).toMatch(/^TAV-/);
  });

  it("24. Client updates permitted personal info via PATCH /api/auth/profile", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const admin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ name: "Stage A", description: "Desc", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Engineer Two", email: "engineer.two@test.local", role: "CIVIL_ENGINEER",
        contactNumber: "9123456788", designation: "Civil Engineer", joiningDate: "2026-01-01",
      }),
    }, env);
    const empData = await empRes.json() as any;

    await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Profile Update Project", projectTypeId: "pt_residential", siteLatitude: 10.0159, siteLongitude: 76.3419, description: "Desc", projectType: "Commercial", address: "Trivandrum",
        clientBudgetPaise: 40000000, estimatedCostPaise: 38000000, agreedValuePaise: 40000000,
        expectedStartDate: "2026-10-15", expectedCompletionDate: "2027-10-15",
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "CIVIL_ENGINEER" }],
        client: { fullName: "Initial Client Name", email: "initial.client@test.local", contactNumber: "9111111111", temporaryPassword: "Client-Pass-1234!" },
      }),
    }, env);

    const clientLogin = await loginHelper(env, "initial.client@test.local", "Client-Pass-1234!", "CLIENT");

    // Attempt update without CSRF -> 403
    const noCsrfRes = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${clientLogin.cookie}` },
      body: JSON.stringify({ displayName: "Updated Client Name", contactNumber: "9222222222" }),
    }, env);
    expect(noCsrfRes.status).toBe(403);

    // Update with CSRF token
    const updateRes = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${clientLogin.cookie}`,
        "X-CSRF-Token": clientLogin.csrfToken,
      },
      body: JSON.stringify({ displayName: "Updated Client Name", contactNumber: "9222222222" }),
    }, env);
    expect(updateRes.status).toBe(200);

    // Verify /api/auth/me reflects update
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    const meData = await meRes.json() as any;
    expect(meData.user.displayName).toBe("Updated Client Name");
    expect(meData.user.contactNumber).toBe("9222222222");
  });
  it("26. Development-only email-as-initial-password policy and rotation lifecycle", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const admin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    // 1. Create an unrelated client to verify account isolation
    const unrelatedRes = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ fullName: "Unrelated Client", email: "unrelated@local.test", contactNumber: "9111111111" }),
    }, env);
    const unrelatedData = await unrelatedRes.json() as any;
    const unrelatedHashBefore = ((await env.DB.prepare("SELECT password_hash FROM users WHERE id=?").bind(unrelatedData.id).first()) as any)?.password_hash;

    // 2. Admin creates disposable test client client@gmail.com in development
    const createRes = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Disposable Client",
        email: "client@gmail.com",
        contactNumber: "9876543210",
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const createData = await createRes.json() as any;
    // Client default password is the registered email
    expect(createData.temporaryPassword).toBe("client@gmail.com");

    // 3. Client logs in using default password (registered email)
    const login1 = await loginHelper(env, "client@gmail.com", createData.temporaryPassword, "CLIENT");
    expect(login1.status).toBe(200);

    // 4. Verify password change status
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${login1.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = await meRes.json() as any;
    expect(meData.user.mustChangePassword).toBe(false);

    // 5. Client changes password to a secure permanent password
    const changeRes = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${login1.cookie}`,
        "X-CSRF-Token": login1.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: createData.temporaryPassword,
        newPassword: "ClientNewPassword2026!",
      }),
    }, env);
    expect(changeRes.status).toBe(200);

    // 6. Verify email is NO LONGER accepted as password (no bypass shortcut)
    const emailLoginAfterChange = await loginHelper(env, "client@gmail.com", "client@gmail.com", "CLIENT");
    expect(emailLoginAfterChange.status).toBe(401);

    // 7. Verify new permanent password works
    const permLogin = await loginHelper(env, "client@gmail.com", "ClientNewPassword2026!", "CLIENT");
    expect(permLogin.status).toBe(200);

    // 8. Admin resets the test client's password
    const resetRes = await app.request(`http://localhost/api/admin/users/${createData.clientId}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({}),
    }, env);
    expect(resetRes.status).toBe(200);
    const resetData = await resetRes.json() as any;
    expect(resetData.success).toBe(true);
    expect(resetData.message).toBe("Password reset successfully. The user can log in directly.");

    const newClientPass = resetData.password || resetData.temporaryPassword;
    expect(newClientPass).toBeDefined();

    // 9. Verify new password works after reset
    const tempLoginAfterReset = await loginHelper(env, "client@gmail.com", newClientPass, "CLIENT");
    expect(tempLoginAfterReset.status).toBe(200);

    // 10. Verify unrelated client accounts remain completely unchanged
    const unrelatedHashAfter = ((await env.DB.prepare("SELECT password_hash FROM users WHERE id=?").bind(unrelatedData.id).first()) as any)?.password_hash;
    expect(unrelatedHashAfter).toBe(unrelatedHashBefore);

    // 11. Verify client default password is email
    const prodEnv = { ...env, ENVIRONMENT: "production" };
    const prodClientRes = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ fullName: "Prod Client", email: "prod.client@local.test", contactNumber: "9222222222" }),
    }, prodEnv);
    expect(prodClientRes.status).toBe(201);
    const prodClientData = await prodClientRes.json() as any;
    expect(prodClientData.temporaryPassword).toBe("prod.client@local.test");

    // 12. Security Check: Privileged administrator accounts never use email as default password even in dev
    const adminUserRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ fullName: "New Admin", email: "new.admin@local.test", role: "ADMIN", salaryPaise: 1200000 }),
    }, env);
    expect(adminUserRes.status).toBe(201);
    const adminUserData = await adminUserRes.json() as any;
    expect(adminUserData.temporaryPassword).not.toBe("new.admin@local.test");
  });

  it("27. Successful authentication clears failed login attempt counters", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    // 5 failed attempts
    for (let i = 0; i < 5; i++) {
      const res = await superAdminLogin(env, "admin@local.test", `Wrong-${i}!`);
      expect(res.status).toBe(401);
    }

    // Successful login clears previous failed attempts
    const goodLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    expect(goodLogin.status).toBe(200);

    // Verify in DB that failed attempts for this email were cleared
    const failedRow = (await env.DB.prepare("SELECT COUNT(*) as count FROM login_attempts WHERE email = 'admin@local.test' AND succeeded = 0").first()) as any;
    expect(failedRow?.count).toBe(0);

    // 5 more failed attempts should NOT trigger rate limiting (since prior were cleared)
    for (let i = 0; i < 5; i++) {
      const res = await superAdminLogin(env, "admin@local.test", `Wrong-Again-${i}!`);
      expect(res.status).toBe(401);
    }
  });

  it("28. Rate limit returns Retry-After header and clear retry duration message", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    for (let i = 0; i < 8; i++) {
      await superAdminLogin(env, "admin@local.test", `Wrong-${i}!`);
    }

    const rateLimitedRes = await superAdminLogin(env, "admin@local.test", "Wrong-9!");
    expect(rateLimitedRes.status).toBe(429);
    expect(rateLimitedRes.res.headers.get("Retry-After")).toBeTruthy();
    const json = await rateLimitedRes.res.json() as any;
    expect(json.error.code).toBe("LOGIN_RATE_LIMITED");
    expect(json.error.message).toMatch(/Too many sign-in attempts\. Please try again in \d+ minute/);
    expect(json.error.details?.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("29. Valid credentials authenticate successfully across roles without requiring portal", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    // Super Admin login uses its dedicated route
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    expect(adminLogin.status).toBe(200);

    // Change admin password to activate session
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");
    expect(activeAdmin.status).toBe(200);

    // Create Employee
    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Field Supervisor",
        email: "supervisor@local.test",
        role: "SITE_SUPERVISOR",
        contactNumber: "9000000008",
        designation: "Site Supervisor",
        joiningDate: "2026-01-01",
      }),
    }, env);
    expect(empRes.status).toBe(201);
    const empData = await empRes.json() as any;

    // Supervisor logs in without portal parameter
    const empLogin = await loginHelper(env, "supervisor@local.test", empData.temporaryPassword);
    expect(empLogin.status).toBe(200);
  });
  it("30. Employee and Admin password provisioning with optional password change and security reset preservation", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    // Initial super admin login & setup
    const saLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${saLogin.cookie}`, "X-CSRF-Token": saLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeSA = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");
    expect(activeSA.status).toBe(200);

    // 1. Create EMPLOYEE with assigned permanent password
    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Rohan Gupta",
        email: "rohan.emp@local.test",
        role: "EMPLOYEE",
        contactNumber: "9123456780",
        designation: "Site Engineer",
        joiningDate: "2026-02-01",
        password: "Rohan-Permanent-2026!",
        moduleIds: ["dashboard", "projects", "vendors"],
      }),
    }, env);
    expect(empRes.status).toBe(201);

    // Verify DB user record has must_change_password = 0
    const empUser = await env.DB.prepare("SELECT must_change_password FROM users WHERE email = ?").bind("rohan.emp@local.test").first();
    expect(empUser.must_change_password).toBe(0);

    // Employee logs in immediately without being forced to change password
    const empLogin = await loginHelper(env, "rohan.emp@local.test", "Rohan-Permanent-2026!");
    expect(empLogin.status).toBe(200);

    // Verify /api/auth/me returns mustChangePassword = false
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empLogin.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = await meRes.json() as any;
    expect(meData.user.mustChangePassword).toBe(false);
    expect(meData.user.modules).toContain("dashboard");
    expect(meData.user.modules).toContain("projects");
    expect(meData.user.modules).toContain("vendors");

    // 2. Create ADMIN with assigned permanent password
    const adminRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Neha Verma",
        email: "neha.admin@local.test",
        role: "ADMIN",
        salaryPaise: 1200000,
        password: "Neha-Permanent-2026!",
      }),
    }, env);
    expect(adminRes.status).toBe(201);

    const adminUser = await env.DB.prepare("SELECT must_change_password FROM users WHERE email = ?").bind("neha.admin@local.test").first();
    expect(adminUser.must_change_password).toBe(0);

    const adminLogin = await loginHelper(env, "neha.admin@local.test", "Neha-Permanent-2026!");
    expect(adminLogin.status).toBe(200);
    const adminMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${adminLogin.cookie}` },
    }, env);
    const adminMeData = await adminMe.json() as any;
    expect(adminMeData.user.mustChangePassword).toBe(false);

    // 3. Create ADMIN in production WITHOUT assigned password -> must_change_password = 1 (temporary)
    const prodEnv = { ...env, ENVIRONMENT: "production" };
    const tempAdminRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Temp Admin",
        email: "temp.admin@production.test",
        role: "ADMIN",
        salaryPaise: 1200000,
      }),
    }, prodEnv);
    expect(tempAdminRes.status).toBe(201);
    const tempAdminData = await tempAdminRes.json() as any;
    expect(tempAdminData.temporaryPassword).toBeDefined();

    const tempUser = await env.DB.prepare("SELECT must_change_password FROM users WHERE email = ?").bind("temp.admin@production.test").first();
    expect(tempUser.must_change_password).toBe(1);

    // 4. Voluntary password change works for employee
    const changeRes = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empLogin.cookie}`,
        "X-CSRF-Token": empLogin.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: "Rohan-Permanent-2026!",
        newPassword: "Rohan-Updated-2026!",
      }),
    }, env);
    expect(changeRes.status).toBe(200);

    const empRelogin = await loginHelper(env, "rohan.emp@local.test", "Rohan-Updated-2026!");
    expect(empRelogin.status).toBe(200);

    // 5. Genuine security reset requires password change
    const resetRes = await app.request(`http://localhost/api/admin/users/${empUser.id || meData.user.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({ temporaryPassword: "Reset-Security-2026!", isPermanent: false }),
    }, env);
    expect(resetRes.status).toBe(200);
    const resetData = await resetRes.json() as any;

    const resetEmpLogin = await loginHelper(env, "rohan.emp@local.test", resetData.temporaryPassword);
    expect(resetEmpLogin.status).toBe(200);
    const resetEmpMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${resetEmpLogin.cookie}` },
    }, env);
    const resetEmpMeData = await resetEmpMe.json() as any;
    // Because a security reset occurred, mustChangePassword remains true!
    expect(resetEmpMeData.user.mustChangePassword).toBe(true);
  });

  it("31. Employee Creation: simplified flow automatically assigns EMPLOYEE role, prevents role escalation, provisions secure temporary password, and logs in", async () => {
    const env = createTestEnv();
    const db = env.DB.raw;

    // Bootstrap initial super admin
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const saLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${saLogin.cookie}`, "X-CSRF-Token": saLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeSA = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    // Create an active admin
    await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Active Admin",
        email: "active.admin@local.test",
        role: "ADMIN",
        salaryPaise: 1200000,
        password: "Admin-Pass-2026!",
      }),
    }, env);
    const activeAdmin = await loginHelper(env, "active.admin@local.test", "Admin-Pass-2026!");

    // 1. Create employee without specifying a role or password (simplified Add Employee form payload)
    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeAdmin.cookie}`,
        "X-CSRF-Token": activeAdmin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Rahul Kumar",
        email: "rahul.kumar@local.test",
        contactNumber: "9123456780",
        designation: "Site Supervisor",
        department: "Civil",
        joiningDate: "2026-11-01",
        salaryPaise: 4500000,
        moduleIds: ["projects", "update_task"],
      }),
    }, env);
    expect(empRes.status).toBe(201);
    const empData = await empRes.json() as any;
    expect(empData.temporaryPassword).toBeTruthy();

    // Verify DB user record: fixed EMPLOYEE role and must_change_password = 0 (permanent credentials)
    const userRow = db.prepare("SELECT role, must_change_password FROM users WHERE email=?").get("rahul.kumar@local.test") as any;
    expect(userRow.role).toBe("EMPLOYEE");
    expect(userRow.must_change_password).toBe(0);

    // Verify employee record created with designation and salary
    const empRow = db.prepare("SELECT designation, salary_paise FROM employees WHERE user_id=?").get(empData.id) as any;
    expect(empRow.designation).toBe("Site Supervisor");
    expect(empRow.salary_paise).toBe(4500000);

    // Verify module permissions granted
    const userModules = db.prepare("SELECT module_id FROM user_module_permissions WHERE user_id=?").all(empData.id) as any[];
    const modIds = userModules.map((m) => m.module_id);
    expect(modIds).toContain("projects");
    expect(modIds).toContain("update_task");

    // 2. Client-supplied role other than EMPLOYEE on employee creation is normalized to EMPLOYEE
    const emp2Res = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeAdmin.cookie}`,
        "X-CSRF-Token": activeAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Sneha Nair",
        email: "sneha.nair@local.test",
        role: "CIVIL_ENGINEER", // client supplies non-EMPLOYEE role
        contactNumber: "9123456781",
        designation: "Chief Engineer",
        department: "Civil",
        joiningDate: "2026-11-01",
      }),
    }, env);
    expect(emp2Res.status).toBe(201);
    const snehaRow = db.prepare("SELECT role, must_change_password FROM users WHERE email=?").get("sneha.nair@local.test") as any;
    expect(snehaRow.role).toBe("EMPLOYEE");
    expect(snehaRow.must_change_password).toBe(0);

    // 3. Employee creation endpoint rejects escalation to ADMIN/SUPER_ADMIN
    const escalateRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeAdmin.cookie}`,
        "X-CSRF-Token": activeAdmin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Hacker User",
        email: "hacker@local.test",
        role: "ADMIN",
        contactNumber: "9123456799",
        designation: "Escalator",
        joiningDate: "2026-11-01",
      }),
    }, env);
    expect([403, 422]).toContain(escalateRes.status);

    // 4. Newly created employee logs in with permanent password, completes voluntary password change
    const loginRes = await loginHelper(env, "rahul.kumar@local.test", empData.temporaryPassword || empData.password);
    expect(loginRes.status).toBe(200);

    // me endpoint confirms mustChangePassword is false
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${loginRes.cookie}` },
    }, env);
    const meData = await meRes.json() as any;
    expect(meData.user.role).toBe("EMPLOYEE");
    expect(meData.user.mustChangePassword).toBe(false);

    // Employee changes password
    const pwdRes = await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${loginRes.cookie}`,
        "X-CSRF-Token": loginRes.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: empData.temporaryPassword,
        newPassword: "Rahul-NewPassword-2026!",
      }),
    }, env);
    expect(pwdRes.status).toBe(200);

    // Re-login with new permanent password
    const relogin = await loginHelper(env, "rahul.kumar@local.test", "Rahul-NewPassword-2026!");
    expect(relogin.status).toBe(200);
    const afterMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${relogin.cookie}` },
    }, env);
    const afterMeData = await afterMeRes.json() as any;
    expect(afterMeData.user.mustChangePassword).toBe(false);

    // 5. Administrator creation and Client creation workflows remain untouched
    const newAdminRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeSA.cookie}`,
        "X-CSRF-Token": activeSA.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Secondary Admin",
        email: "sec.admin2@local.test",
        role: "ADMIN",
        salaryPaise: 1200000,
        password: "Admin-Assigned-2026!",
      }),
    }, env);
    expect(newAdminRes.status).toBe(201);
    const adminRow = db.prepare("SELECT role, must_change_password FROM users WHERE email=?").get("sec.admin2@local.test") as any;
    expect(adminRow.role).toBe("ADMIN");
    expect(adminRow.must_change_password).toBe(0); // assigned password active immediately

    const newClientRes = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeAdmin.cookie}`,
        "X-CSRF-Token": activeAdmin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Direct Client",
        email: "direct.client@local.test",
        contactNumber: "9123456788",
        password: "Client-Assigned-2026!",
      }),
    }, env);
    expect(newClientRes.status).toBe(201);
    const clientRow = db.prepare("SELECT role, must_change_password FROM users WHERE email=?").get("direct.client@local.test") as any;
    expect(clientRow.role).toBe("CLIENT");
    expect(clientRow.must_change_password).toBe(0);
  });

  it("32. Client credentials created as email:email, password:email can log in successfully", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const adminLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${adminLogin.cookie}`, "X-CSRF-Token": adminLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");

    // 1. Create a project with a new client (no password specified in frontend form)
    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ name: "Foundation Stage", description: "Stage 1", defaultOrder: 1 }),
    }, env);
    const stage = await stageRes.json() as any;

    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${activeAdmin.cookie}`, "X-CSRF-Token": activeAdmin.csrfToken },
      body: JSON.stringify({ salaryPaise: 100000, fullName: "Staff One", email: "staff.one@local.test", role: "EMPLOYEE", department: "Civil", contactNumber: "9000000055", designation: "Engineer", joiningDate: "2026-10-12" }),
    }, env);
    const empData = await empRes.json() as any;

    const projectRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeAdmin.cookie}`,
        "X-CSRF-Token": activeAdmin.csrfToken,
      },
      body: JSON.stringify({
        name: "Client Credential Project",
        projectType: "Residential",
        projectTypeId: "pt_residential",
        address: "789 Main Rd, Chennai",
        siteLatitude: 13.0827,
        siteLongitude: 80.2707,
        agreedValuePaise: 50000000,
        expectedStartDate: "2026-10-15",
        expectedCompletionDate: "2027-10-15",
        client: {
          fullName: "Ravi Shankar",
          email: "ravi.client@tavattam.test",
          contactNumber: "9876543299",
        },
        departmentIds: ["dept_civil"],
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "EMPLOYEE" }],
      }),
    }, env);
    const projectJson = await projectRes.json() as any;
    expect(projectJson.error).toBeUndefined();
    expect(projectRes.status).toBe(201);

    // 2. Client logs in with email:email and password:email in CLIENT portal
    const clientLogin = await loginHelper(env, "ravi.client@tavattam.test", "ravi.client@tavattam.test", "CLIENT");
    expect(clientLogin.status).toBe(200);

    // Verify /auth/me returns client role and client details
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = await meRes.json() as any;
    expect(meData.user.role).toBe("CLIENT");
    expect(meData.user.email).toBe("ravi.client@tavattam.test");

    // 3. Client attempting to sign in on ADMIN portal gets helpful mismatch notice
    const mismatchRes = await loginHelper(env, "ravi.client@tavattam.test", "ravi.client@tavattam.test", "ADMIN");
    expect(mismatchRes.status).toBe(401);
    const mismatchJson = await mismatchRes.res.json() as any;
    expect(mismatchJson.error.code).toBe("PORTAL_MISMATCH");
    expect(mismatchJson.error.message).toContain("Client tab");

    // 4. Client created via /admin/clients with empty password also logs in with email:email, password:email
    const client2Res = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeAdmin.cookie}`,
        "X-CSRF-Token": activeAdmin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Priya Client",
        email: "priya.client@tavattam.test",
        contactNumber: "9876543288",
      }),
    }, env);
    expect(client2Res.status).toBe(201);

    const client2Login = await loginHelper(env, "priya.client@tavattam.test", "priya.client@tavattam.test", "CLIENT");
    expect(client2Login.status).toBe(200);
  });

  it("33. Profile Email Editing: requires current password, validates uniqueness, updates records and allows login with new email", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    const saLogin = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${saLogin.cookie}`,
        "X-CSRF-Token": saLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);

    const activeAdmin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");
    expect(activeAdmin.status).toBe(200);

    // Create an employee
    const empRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeAdmin.cookie}`,
        "X-CSRF-Token": activeAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Test Engineer",
        email: "engineer.initial@local.test",
        role: "CIVIL_ENGINEER",
        contactNumber: "9123456780",
        designation: "Civil Engineer",
        joiningDate: "2026-01-01",
      }),
    }, env);
    expect(empRes.status).toBe(201);
    const empData = await empRes.json() as any;

    // Login as employee
    const empLogin = await loginHelper(env, "engineer.initial@local.test", empData.temporaryPassword);
    expect(empLogin.status).toBe(200);

    // Set permanent password for employee
    const permPass = "Engineer-Pass-2026!";
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empLogin.cookie}`,
        "X-CSRF-Token": empLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: empData.temporaryPassword, newPassword: permPass }),
    }, env);

    const activeEmp = await loginHelper(env, "engineer.initial@local.test", permPass);
    expect(activeEmp.status).toBe(200);

    // 1. Updating name only (no email change) succeeds without current password
    const nameUpdateRes = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeEmp.cookie}`,
        "X-CSRF-Token": activeEmp.csrfToken,
      },
      body: JSON.stringify({
        displayName: "Test Engineer Updated",
        contactNumber: "9123456789",
      }),
    }, env);
    expect(nameUpdateRes.status).toBe(200);
    const nameUpdateJson = await nameUpdateRes.json() as any;
    expect(nameUpdateJson.displayName).toBe("Test Engineer Updated");
    expect(nameUpdateJson.email).toBe("engineer.initial@local.test");

    // 2. Changing email without currentPassword fails with 400 CURRENT_PASSWORD_REQUIRED
    const noPassRes = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeEmp.cookie}`,
        "X-CSRF-Token": activeEmp.csrfToken,
      },
      body: JSON.stringify({
        displayName: "Test Engineer Updated",
        email: "engineer.new@local.test",
      }),
    }, env);
    expect(noPassRes.status).toBe(400);
    const noPassJson = await noPassRes.json() as any;
    expect(noPassJson.error.code).toBe("CURRENT_PASSWORD_REQUIRED");

    // 3. Changing email with wrong currentPassword fails with 401 PASSWORD_INCORRECT
    const wrongPassRes = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeEmp.cookie}`,
        "X-CSRF-Token": activeEmp.csrfToken,
      },
      body: JSON.stringify({
        displayName: "Test Engineer Updated",
        email: "engineer.new@local.test",
        currentPassword: "Wrong-Password-123!",
      }),
    }, env);
    expect(wrongPassRes.status).toBe(401);
    const wrongPassJson = await wrongPassRes.json() as any;
    expect(wrongPassJson.error.code).toBe("PASSWORD_INCORRECT");

    // 4. Changing email to an already-existing email fails with 409 EMAIL_ALREADY_EXISTS
    const dupRes = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeEmp.cookie}`,
        "X-CSRF-Token": activeEmp.csrfToken,
      },
      body: JSON.stringify({
        displayName: "Test Engineer Updated",
        email: "admin@local.test",
        currentPassword: permPass,
      }),
    }, env);
    expect(dupRes.status).toBe(409);
    const dupJson = await dupRes.json() as any;
    expect(dupJson.error.code).toBe("EMAIL_ALREADY_EXISTS");

    // 5. Changing email with correct currentPassword succeeds and updates records
    const successRes = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${activeEmp.cookie}`,
        "X-CSRF-Token": activeEmp.csrfToken,
      },
      body: JSON.stringify({
        displayName: "Test Engineer Final",
        email: "engineer.new@local.test",
        contactNumber: "9123456789",
        currentPassword: permPass,
      }),
    }, env);
    expect(successRes.status).toBe(200);
    const successJson = await successRes.json() as any;
    expect(successJson.email).toBe("engineer.new@local.test");

    // Verify /auth/me returns new email on existing session
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${activeEmp.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meJson = await meRes.json() as any;
    expect(meJson.user.email).toBe("engineer.new@local.test");

    // Verify user can now log in with the new email
    const newLogin = await loginHelper(env, "engineer.new@local.test", permPass);
    expect(newLogin.status).toBe(200);

    // Old email should no longer log in
    const oldLogin = await loginHelper(env, "engineer.initial@local.test", permPass);
    expect(oldLogin.status).toBe(401);
  });

  it("34. Super Admin recovery verification: updated email/password login, invalid password rejection, and profile password change", async () => {
    const env = createTestEnv();
    const tempEmail = "admin@gmail.com";
    const tempPassword = "admin@123";
    const newPermanentPassword = "Admin-SecurePermanent-2026!";

    // Bootstrap initial admin
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    // Simulate recovery update on existing SUPER_ADMIN: update email & PBKDF2 password_hash
      const newHash = await hashPassword(tempPassword);
    await env.DB.prepare(
      "UPDATE users SET email = ?, password_hash = ?, password_version = password_version + 1, updated_at = CURRENT_TIMESTAMP WHERE role = 'SUPER_ADMIN'"
    ).bind(tempEmail, newHash).run();

    // 1. Confirm account exists, is active, and retains SUPER_ADMIN role
    const adminRecord = (await env.DB.prepare(
      "SELECT id, email, role, is_active FROM users WHERE lower(email) = ?"
    ).bind(tempEmail).first()) as any;
    expect(adminRecord).toBeTruthy();
    expect(adminRecord.role).toBe("SUPER_ADMIN");
    expect(adminRecord.is_active).toBe(1);

    // 2. Incorrect password rejected with 401 INVALID_CREDENTIALS
    const badLogin = await superAdminLogin(env, tempEmail, "WrongPassword123!");
    expect(badLogin.status).toBe(401);

    // 3. Old bootstrap email rejected
    const oldEmailLogin = await superAdminLogin(env, "admin@local.test", tempPassword);
    expect(oldEmailLogin.status).toBe(401);

    // 4. Correct login with updated email and temporary password succeeds
    const tempLogin = await superAdminLogin(env, tempEmail, tempPassword);
    expect(tempLogin.status).toBe(200);
    expect(tempLogin.cookie).toBeTruthy();
    expect(tempLogin.csrfToken).toBeTruthy();

    // 5. User can change password through change-password endpoint
    const changeRes = await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${tempLogin.cookie}`,
        "X-CSRF-Token": tempLogin.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: tempPassword,
        newPassword: newPermanentPassword,
      }),
    }, env);
    expect(changeRes.status).toBe(200);

    // 6. User can log in with new password
    const newLogin = await superAdminLogin(env, tempEmail, newPermanentPassword);
    expect(newLogin.status).toBe(200);

    // 7. Temporary password is now rejected
    const expiredTempLogin = await superAdminLogin(env, tempEmail, tempPassword);
    expect(expiredTempLogin.status).toBe(401);
  });
  it("enforces login entry roles for direct requests, preserves customer login, and audits privileged attempts", async () => {
    const env = createTestEnv();
    const password = "Portal-Verification-Password!";
    const hash = await hashPassword(password);
    for (const role of ["SUPER_ADMIN", "OWNER", "ADMIN", "EMPLOYEE", "CLIENT"]) {
      await env.DB.prepare(`INSERT INTO users (id,email,password_hash,role,display_name,must_change_password)
        VALUES (?,?,?,?,?,0)`).bind(role, role.toLowerCase() + "@example.test", hash, role, role).run();
      if (role === "ADMIN") await linkAdminEmployee(env, role, "admin@example.test");
    }
    const superEmail = "super_admin@example.test";
    const sensitiveFailure = { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect" };
    for (const request of [
      { identifier: superEmail, password },
      { email: superEmail, password, portal: "ADMIN" },
      { identifier: "SUPER_ADMIN", password, portal: "EMPLOYEE" },
    ]) {
      const denied = await submitLogin(env, "/login", request);
      expect(denied.status).toBe(401);
      expect(denied.rawSetCookie).toBeNull();
      expect((await denied.res.json() as any).error).toEqual(sensitiveFailure);
    }
    expect((await submitLogin(env, "/login", { identifier: superEmail, password, portal: "SUPER_ADMIN" })).status).toBe(422);
    expect((await submitLogin(env, "/super-admin/login", { email: superEmail, password, portal: "ADMIN" })).status).toBe(422);

    for (const role of ["OWNER", "ADMIN", "EMPLOYEE", "CLIENT"] as const) {
      const email = role.toLowerCase() + "@example.test";
      const denied = await superAdminLogin(env, email, password);
      expect(denied.status).toBe(401);
      expect(denied.rawSetCookie).toBeNull();
      expect((await denied.res.json() as any).error).toEqual(sensitiveFailure);
      const customer = await loginHelper(env, email, password, role === "OWNER" ? "ADMIN" : role);
      expect(customer.status).toBe(200);
      // Expo uses the same endpoint, session cookie and CSRF response.
      const me = await app.request("http://localhost/api/auth/me", {
        headers: { Cookie: `tavattam_session=${customer.cookie}` },
      }, env);
      expect((await me.json() as any).user.role).toBe(role);
    }

    const wrong = await superAdminLogin(env, superEmail, "Wrong password");
    const unknown = await superAdminLogin(env, "unknown@example.test", password);
    expect((await wrong.res.json() as any).error).toEqual((await unknown.res.json() as any).error);
    await env.DB.prepare("UPDATE users SET is_active=0 WHERE id='SUPER_ADMIN'").run();
    const inactive = await superAdminLogin(env, superEmail, password);
    expect((await inactive.res.json() as any).error).toEqual(sensitiveFailure);
    await env.DB.prepare("UPDATE users SET is_active=1 WHERE id='SUPER_ADMIN'").run();

    const privileged = await superAdminLogin(env, superEmail, password);
    expect(privileged.status).toBe(200);
    const headers = { Cookie: `tavattam_session=${privileged.cookie}`, "X-CSRF-Token": privileged.csrfToken };
    const signedOut = await app.request("http://localhost/api/auth/logout", { method: "POST", headers }, env);
    expect(signedOut.status).toBe(204);
    const audit = env.DB.raw.prepare(`SELECT action,outcome FROM security_audit_logs
      WHERE json_extract(context_json,'$.portal')='SUPER_ADMIN'`).all();
    expect(audit).toEqual(expect.arrayContaining([
      { action: "AUTH_LOGIN", outcome: "SUCCESS" },
      { action: "AUTH_LOGIN", outcome: "FAILURE" },
      { action: "AUTH_LOGOUT", outcome: "SUCCESS" },
    ]));
  });

  it("separates customer administration from privileged accounts and recovery APIs", async () => {
    const env = createTestEnv();
    const password = "Boundary-Verification-Password!";
    const hash = await hashPassword(password);
    for (const [id, role] of [["owner", "SUPER_ADMIN"], ["admin", "ADMIN"], ["other", "ADMIN"], ["worker", "EMPLOYEE"]] as const) {
      await env.DB.prepare(`INSERT INTO users (id,email,password_hash,role,display_name,must_change_password)
        VALUES (?,?,?,?,?,0)`).bind(id, id + "@example.test", hash, role, id).run();
      if (role === "ADMIN") await linkAdminEmployee(env, id, id + "@example.test");
    }
    for (const module of ["admin_settings", "projects", "gallery", "payroll_management", "clients", "labour_management", "configuration", "user_management"]) {
      await env.DB.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,'admin',?)").bind(module, module).run();
    }
    const admin = await loginHelper(env, "admin@example.test", password, "ADMIN");
    const owner = await superAdminLogin(env, "owner@example.test", password);
    const worker = await loginHelper(env, "worker@example.test", password, "EMPLOYEE");
    expect([admin.status, owner.status, worker.status]).toEqual([200, 200, 200]);
    function request(session: typeof admin, path: string, method = "GET", body?: object) {
      return app.request("http://localhost/api" + path, { method,
        headers: { Cookie: `tavattam_session=${session.cookie}`, "X-CSRF-Token": session.csrfToken, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body) }, env);
    }
    const me = await (await request(admin, "/auth/me")).json() as any;
    expect(me.user.modules).toEqual(expect.arrayContaining(["projects", "gallery", "payroll_management", "clients", "labour_management", "configuration"]));
    expect(me.user.modules).not.toContain("admin_settings");
    expect(me.user.permissions).toContain("settings.manage");
    const list = await (await request(admin, "/admin/users")).json() as any;
    expect(list.items.map((item: any) => item.id)).not.toContain("owner");
    expect((await request(admin, "/admin/users?scope=admins")).status).toBe(403);
    expect((await request(admin, "/admin/users/owner")).status).toBe(404);
    expect((await request(admin, "/admin/users/owner/login-history")).status).toBe(404);
    expect((await request(admin, "/users/owner/avatar", "DELETE")).status).toBe(404);
    expect((await request(admin, "/users/other/avatar", "DELETE")).status).toBe(403);
    expect((await request(admin, "/admin/users/other", "PATCH", { displayName: "Unauthorized" })).status).toBe(403);
    expect((await request(admin, "/admin/users/other", "DELETE")).status).toBe(403);
    expect((await request(admin, "/admin/users/worker", "PATCH", { role: "ADMIN" })).status).toBe(403);
    for (const role of ["ADMIN", "SUPER_ADMIN"]) {
      expect((await request(admin, "/admin/users", "POST", { fullName: "Elevated", email: "elevated@example.test", role, password })).status).toBe(403);
    }
    for (const path of ["/admin/backups", "/admin/backups/restore/active", "/admin/backups/placeholder/download"]) {
      expect((await request(admin, path)).status, path).toBe(404);
    }
    expect((await request(admin, "/admin/backups/restore/start", "POST", {})).status).toBe(404);
    expect((await request(admin, "/admin/reset-data/active")).status).toBe(403);
    expect((await request(admin, "/admin/reset-data", "POST", {})).status).toBe(403);
    expect((await request(admin, "/admin/sidebar-order", "PUT", {})).status).toBe(403);
    expect((await request(owner, "/admin/reset-data/active")).status).toBe(200);
    expect((await request(owner, "/admin/backups")).status).toBe(404);
    expect((await request(owner, "/admin/users?scope=admins")).status).toBe(200);
    expect((await request(owner, "/admin/users/owner/login-history")).status).toBe(200);
    expect((await request(owner, "/admin/users", "POST", { fullName: "New Admin", email: "new-admin@example.test", role: "ADMIN", password, salaryPaise: 1200000 })).status).toBe(201);
    expect((await request(owner, "/admin/users/other", "PATCH", { displayName: "Updated Admin" })).status).toBe(200);
    expect((await request(owner, "/admin/users/other/disable", "POST", { disabled: true })).status).toBe(200);
    expect((await request(admin, "/admin/branding", "POST", { companyName: "Customer Company" })).status).toBe(200);
    expect((await request(admin, "/admin/project-types", "POST", { name: "Customer Type" })).status).toBe(201);
    expect((await request(worker, "/admin/users?scope=admins")).status).toBe(403);
    await env.DB.prepare(`INSERT INTO expenses(id,category,description,amount_paise,payment_status,expense_date,created_by)
      VALUES ('settled-expense','MATERIAL','Settled',100,'PAID','2026-12-06','owner')`).run();
    for (const actor of [admin, owner]) {
      const blocked = await request(actor, "/admin/company-expenses/settled-expense", "DELETE");
      expect((await blocked.json() as any).error.code).toBe("CANNOT_DELETE_FINANCIAL_RECORD");
    }
    await env.DB.prepare('UPDATE "Plan" SET plan_token=?').bind(PLAN_TOKENS.BASIC).run();
    for (const actor of [admin, owner]) {
      const blocked = await request(actor, "/money-management/summary");
      expect((await blocked.json() as any).error.code).toBe("PLAN_FEATURE_UNAVAILABLE");
    }
  });

  it("Super Admin email update synchronizes login credentials, revokes other sessions, and rejects invalid/duplicate/unauthorized updates", async () => {
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    const session1 = await superAdminLogin(env, "admin@local.test", "Admin-Bootstrap-2026!");
    expect(session1.status).toBe(200);
    await app.request("http://localhost/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${session1.cookie}`, "X-CSRF-Token": session1.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);

    const active1 = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");
    const active2 = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");
    expect(active1.status).toBe(200);
    expect(active2.status).toBe(200);

    // Seed an unlinked employee row (user_id IS NULL) to verify duplicate check catches it too
    await env.DB.prepare(
      "INSERT INTO employees (id, employee_code, full_name, email, contact_number, designation, joining_date, salary_paise) VALUES ('emp-unlinked', 'EMP-UNL', 'Unlinked Emp', 'taken-emp@local.test', '9000000099', 'Site Engineer', '2026-01-01', 100000)",
    ).run();

    // 1. Unauthenticated email update rejected
    const unauth = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "Super Admin", email: "newadmin@gmail.com", currentPassword: "Admin-Permanent-2026!" }),
    }, env);
    expect(unauth.status).toBe(401);

    // 2. Missing current password rejected
    const missingPw = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${active1.cookie}`, "X-CSRF-Token": active1.csrfToken },
      body: JSON.stringify({ displayName: "Super Admin", email: "newadmin@gmail.com" }),
    }, env);
    expect(missingPw.status).toBe(400);

    // 3. Wrong current password rejected
    const wrongPw = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${active1.cookie}`, "X-CSRF-Token": active1.csrfToken },
      body: JSON.stringify({ displayName: "Super Admin", email: "newadmin@gmail.com", currentPassword: "WrongPassword123!" }),
    }, env);
    expect(wrongPw.status).toBe(401);

    // 4. Invalid email format rejected
    const invalidEmail = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${active1.cookie}`, "X-CSRF-Token": active1.csrfToken },
      body: JSON.stringify({ displayName: "Super Admin", email: "not-an-email", currentPassword: "Admin-Permanent-2026!" }),
    }, env);
    expect(invalidEmail.status).toBe(422);

    // 5. Duplicate email (including unlinked employee) rejected
    const dupEmail = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${active1.cookie}`, "X-CSRF-Token": active1.csrfToken },
      body: JSON.stringify({ displayName: "Super Admin", email: "taken-emp@local.test", currentPassword: "Admin-Permanent-2026!" }),
    }, env);
    expect(dupEmail.status).toBe(409);

    // 6. Valid Super Admin email update succeeds
    const updateRes = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${active1.cookie}`, "X-CSRF-Token": active1.csrfToken },
      body: JSON.stringify({ displayName: "Super Admin", email: "NewAdmin@Gmail.com", currentPassword: "Admin-Permanent-2026!" }),
    }, env);
    expect(updateRes.status).toBe(200);
    const updateBody = await updateRes.json() as any;
    expect(updateBody.email).toBe("newadmin@gmail.com");

    // 7. Current session remains valid with refreshed email and unchanged role
    const me1 = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${active1.cookie}` },
    }, env);
    expect(me1.status).toBe(200);
    const me1Body = await me1.json() as any;
    expect(me1Body.user.email).toBe("newadmin@gmail.com");
    expect(me1Body.user.role).toBe("SUPER_ADMIN");

    // 8. Other active session is revoked
    const me2 = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${active2.cookie}` },
    }, env);
    expect(me2.status).toBe(401);

    // 9. Old email can no longer log in; new email + existing password succeeds
    const oldLogin = await superAdminLogin(env, "admin@local.test", "Admin-Permanent-2026!");
    expect(oldLogin.status).toBe(401);

    const newLogin = await superAdminLogin(env, "newadmin@gmail.com", "Admin-Permanent-2026!");
    expect(newLogin.status).toBe(200);
  });

});
