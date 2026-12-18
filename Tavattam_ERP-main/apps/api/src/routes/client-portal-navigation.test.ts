import { attemptFixtureLogin, requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { clientPortalPermissionKeys } from "@tavattam/shared";
import app from "../index";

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
    "0022_construction_stage_progress_evidence.sql",
    "0023_project_tasks_and_daily_updates.sql",
    "0056_user_address.sql",
    "0057_user_profile_details_and_documents.sql",
    "0050_client_portal_permissions.sql",
    "0051_dynamic_project_approval.sql",
    "0052_project_activation_guard.sql",
    "0053_project_internal_approval_default.sql",
    "0054_stage_completion_guard.sql",
    "0055_permission_reconciliation.sql",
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
    prepare(query: string): any {
      return {
        _query: query,
        _bindings: [] as any[],
        bind(...values: any[]) {
          const s = Object.create(this);
          s._bindings = values.map((v: any) =>
            typeof v === "boolean" ? (v ? 1 : 0) : v,
          );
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

function parseCookie(cookieHeader: string | null): string {
  if (!cookieHeader) return "";
  const match = cookieHeader.match(/tavattam_session=([^;]+)/);
  return match ? match[1]! : "";
}

async function loginHelper(
  env: any,
  identifier: string,
  password: string,
  portal?: "ADMIN" | "EMPLOYEE" | "CLIENT",
) {
  const res = await requestFixtureLogin(app, env, { identifier, password, portal });
  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json =
    res.status === 200
      ? ((await res.json()) as { csrfToken: string })
      : null;
  return {
    status: res.status,
    res,
    cookie,
    csrfToken: json?.csrfToken ?? "",
  };
}

describe("Client Portal Navigation & Optional Password Change", () => {
  async function setupFixture() {
    const env = createTestEnv();

    // Bootstrap initial admin
    await requireFixtureStatus(await app.request(
      "http://localhost/api/auth/bootstrap",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "admin@local.test",
          password: "Admin-Bootstrap-2026!",
        }),
      },
      env,
    ), 201, "bootstrap");
    const bLogin = await loginHelper(
      env,
      "admin@local.test",
      "Admin-Bootstrap-2026!",
      "ADMIN",
    );
    await app.request(
      "http://localhost/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${bLogin.cookie}`,
          "X-CSRF-Token": bLogin.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: "Admin-Bootstrap-2026!",
          newPassword: "Admin-Permanent-2026!",
        }),
      },
      env,
    );
    const admin = await loginHelper(
      env,
      "admin@local.test",
      "Admin-Permanent-2026!",
      "ADMIN",
    );

    const projectTypeRes = await app.request("http://localhost/api/admin/project-types", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ name: "Residential Navigation", code: "RES_NAV", description: "Navigation test projects" }),
    }, env);
    expect(projectTypeRes.status).toBe(201);
    const projectType = await projectTypeRes.json<any>();

    // Create a stage template
    const stageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          name: "Civil Structure",
          description: "Structure work",
          defaultOrder: 1,
        }),
      },
      env,
    );
    const stage = (await stageRes.json()) as any;

    // Create Site Supervisor
    const empRes = await app.request(
      "http://localhost/api/admin/users",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Engineer Ganesh",
          email: "ganesh@local.test",
          role: "CIVIL_ENGINEER",
          contactNumber: "9876543201",
          designation: "Civil Engineer",
          joiningDate: "2026-01-01",
        }),
      },
      env,
    );
    const empData = (await empRes.json()) as any;

    // Create Project 1 for Client Priya
    const proj1Res = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          name: "Priya Residency",
          description: "4BHK Contemporary Villa",
          projectType: "RESIDENTIAL",
          projectTypeId: projectType.id,
          address: "42 Sunrise Ave, Bangalore",
          siteLatitude: 12.9716,
          siteLongitude: 77.5946,
          siteInformation: "Gated residential layout",
          clientRequirements: "High-end fixtures",
          clientBudgetPaise: 800000000,
          estimatedCostPaise: 700000000,
          agreedValuePaise: 750000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          departmentIds: [],
          stageTemplateIds: [stage.id],
          assignments: [{ employeeId: empData.employeeId, role: "CIVIL_ENGINEER" }],
          client: {
            fullName: "Priya Sharma",
            email: "priya.client@local.test",
            contactNumber: "9876543211",
            temporaryPassword: "Client-Pass-2026!",
          },
        }),
      },
      env,
    );
    expect(proj1Res.status).toBe(201);
    const proj1 = (await proj1Res.json()) as any;
    // Priya represents an existing client whose administrator granted full access.
    env.DB.raw.prepare("UPDATE client_portal_permissions SET enabled=1 WHERE client_id=(SELECT client_id FROM project_clients WHERE project_id=?)").run(proj1.id);

    // This suite's baseline project represents a previously internally-reviewed project.
    env.DB.raw.prepare("UPDATE projects SET status='AWAITING_CLIENT_APPROVAL',internal_approved_at=CURRENT_TIMESTAMP,internal_approved_by=? WHERE id=?").run(empData.id, proj1.id);

    // Create standalone Client Bob without any projects assigned
    const bobRes = await app.request(
      "http://localhost/api/admin/clients",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          fullName: "Bob Unassigned",
          email: "bob.unassigned@local.test",
          contactNumber: "9876543212",
        }),
      },
      env,
    );
    expect(bobRes.status).toBe(201);
    const bobData = (await bobRes.json()) as any;

    return { env, admin, proj1, empData, bobData, stage, projectType };
  }

  it("1 & 2. Active client logs in and lands with optional password change (mustChangePassword: false)", async () => {
    const { env } = await setupFixture();

    const clientLogin = await loginHelper(
      env,
      "priya.client@local.test",
      "Client-Pass-2026!",
      "CLIENT",
    );
    expect(clientLogin.status).toBe(200);
    expect(clientLogin.cookie).toBeTruthy();
    expect(clientLogin.csrfToken).toBeTruthy();

    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as any;
    expect(meData.user.role).toBe("CLIENT");
    expect(meData.user.mustChangePassword).toBe(false);
  });

  it("3 & 4. Client navigates to My Project and Payments successfully without 403 PASSWORD_CHANGE_REQUIRED", async () => {
    const { env, proj1 } = await setupFixture();

    const clientLogin = await loginHelper(
      env,
      "priya.client@local.test",
      "Client-Pass-2026!",
      "CLIENT",
    );

    // My Project listing
    const projListRes = await app.request("http://localhost/api/projects?pageSize=100", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(projListRes.status).toBe(200);
    const projList = (await projListRes.json()) as any;
    expect(projList.items.length).toBe(1);
    expect(projList.items[0].id).toBe(proj1.id);
    expect(projList.items[0].name).toBe("Priya Residency");

    // My Project detail
    const detailRes = await app.request(`http://localhost/api/projects/${proj1.id}`, {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as any;
    expect(detail.project.id).toBe(proj1.id);
    expect(Array.isArray(detail.payments)).toBe(true);
    expect(Array.isArray(detail.stages)).toBe(true);

    // Documents
    const docsRes = await app.request(`http://localhost/api/projects/${proj1.id}/documents`, {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(docsRes.status).toBe(403);
  });

  it("5. Client navigates to My Profile and updates details voluntarily", async () => {
    const { env } = await setupFixture();

    const clientLogin = await loginHelper(
      env,
      "priya.client@local.test",
      "Client-Pass-2026!",
      "CLIENT",
    );

    const updateRes = await app.request("http://localhost/api/auth/profile", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${clientLogin.cookie}`,
        "X-CSRF-Token": clientLogin.csrfToken,
      },
      body: JSON.stringify({
        displayName: "Priya S.",
        contactNumber: "9988776655",
      }),
    }, env);
    expect(updateRes.status).toBe(200);

    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    const meData = (await meRes.json()) as any;
    expect(meData.user.displayName).toBe("Priya S.");
    expect(meData.user.contactNumber).toBe("9988776655");
  });

  it("6 & 7. Unassigned client produces clean empty state without redirection or error", async () => {
    const { env, bobData } = await setupFixture();

    // In dev, bob's temporary password is bob.unassigned@local.test
    const bobLogin = await loginHelper(
      env,
      "bob.unassigned@local.test",
      bobData.temporaryPassword,
      "CLIENT",
    );
    expect(bobLogin.status).toBe(200);

    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${bobLogin.cookie}` },
    }, env);
    const meData = (await meRes.json()) as any;
    expect(meData.user.mustChangePassword).toBe(false);

    // /api/projects returns empty items array (empty state)
    const listRes = await app.request("http://localhost/api/projects?pageSize=100", {
      headers: { Cookie: `tavattam_session=${bobLogin.cookie}` },
    }, env);
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as any;
    expect(listData.items).toEqual([]);
    expect(listData.totalItems).toBe(0);
  });

  it("8 & 9. Optional Change Password still works when voluntarily used", async () => {
    const { env } = await setupFixture();

    const clientLogin = await loginHelper(
      env,
      "priya.client@local.test",
      "Client-Pass-2026!",
      "CLIENT",
    );

    // Voluntary password change
    const changeRes = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${clientLogin.cookie}`,
        "X-CSRF-Token": clientLogin.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: "Client-Pass-2026!",
        newPassword: "Priya-New-Strong-Pass-2026!",
      }),
    }, env);
    expect(changeRes.status).toBe(200);

    // Old password no longer works
    const oldLogin = await attemptFixtureLogin(app, env, {
      identifier: "priya.client@local.test",
      password: "Client-Pass-2026!",
      portal: "CLIENT",
    });
    expect(oldLogin.status).toBe(401);

    // New password succeeds
    const newLogin = await loginHelper(
      env,
      "priya.client@local.test",
      "Priya-New-Strong-Pass-2026!",
      "CLIENT",
    );
    expect(newLogin.status).toBe(200);

    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${newLogin.cookie}` },
    }, env);
    const meData = (await meRes.json()) as any;
    expect(meData.user.mustChangePassword).toBe(false);
  });

  it("10. Legitimate forced-password-change security cases remain protected (Admin Password Reset)", async () => {
    const { env, admin } = await setupFixture();

    // Find Priya's user ID
    const priyaUser = await env.DB.prepare(
      "SELECT id FROM users WHERE email = 'priya.client@local.test'"
    ).first() as any;

    // Admin resets Priya's password due to security concern
    const resetRes = await app.request(`http://localhost/api/admin/users/${priyaUser.id}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({ temporaryPassword: "Reset-Temporary-Pass-999!" }),
    }, env);
    expect(resetRes.status).toBe(200);

    // Client logs in with reset temporary password
    const resetLogin = await loginHelper(
      env,
      "priya.client@local.test",
      "Reset-Temporary-Pass-999!",
      "CLIENT",
    );
    expect(resetLogin.status).toBe(200);

    // /auth/me returns mustChangePassword: true because of the security reset
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${resetLogin.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as any;
    expect(meData.user.mustChangePassword).toBe(true);

    // Calling /api/projects is blocked until password is changed
    const blockedRes = await app.request("http://localhost/api/projects", {
      headers: { Cookie: `tavattam_session=${resetLogin.cookie}` },
    }, env);
    expect(blockedRes.status).toBe(403);
    const blockedJson = (await blockedRes.json()) as any;
    expect(blockedJson.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

    // Client changes password
    const changeRes = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${resetLogin.cookie}`,
        "X-CSRF-Token": resetLogin.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: "Reset-Temporary-Pass-999!",
        newPassword: "Priya-Permanent-After-Reset-2026!",
      }),
    }, env);
    expect(changeRes.status).toBe(200);

    // Post-change login works and unblocks access
    const unblockedLogin = await loginHelper(
      env,
      "priya.client@local.test",
      "Priya-Permanent-After-Reset-2026!",
      "CLIENT",
    );
    expect(unblockedLogin.status).toBe(200);

    const allowedRes = await app.request("http://localhost/api/projects", {
      headers: { Cookie: `tavattam_session=${unblockedLogin.cookie}` },
    }, env);
    expect(allowedRes.status).toBe(200);
  });

  it("11. Client cannot access another client's records (Client Isolation)", async () => {
    const { env, admin, proj1, stage, empData, projectType } = await setupFixture();

    // Create Project 2 for Client Karan
    const proj2Res = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          name: "Karan Towers",
          description: "Commercial Building",
          projectType: "COMMERCIAL",
          projectTypeId: projectType.id,
          address: "100 MG Road, Bangalore",
          siteLatitude: 12.975,
          siteLongitude: 77.606,
          siteInformation: "Commercial site",
          clientRequirements: "Shell and core",
          clientBudgetPaise: 900000000,
          estimatedCostPaise: 800000000,
          agreedValuePaise: 850000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          departmentIds: [],
          stageTemplateIds: [stage.id],
          assignments: [{ employeeId: empData.employeeId, role: "CIVIL_ENGINEER" }],
          client: {
            fullName: "Karan Malhotra",
            email: "karan.client@local.test",
            contactNumber: "9876543299",
            temporaryPassword: "Karan-Pass-2026!",
          },
        }),
      },
      env,
    );
    expect(proj2Res.status).toBe(201);
    const proj2 = (await proj2Res.json()) as any;

    // Login as Priya
    const priyaLogin = await loginHelper(
      env,
      "priya.client@local.test",
      "Client-Pass-2026!",
      "CLIENT",
    );

    // Priya tries to access Karan's project details -> returns 404 (isolated)
    const crossProjRes = await app.request(`http://localhost/api/projects/${proj2.id}`, {
      headers: { Cookie: `tavattam_session=${priyaLogin.cookie}` },
    }, env);
    expect(crossProjRes.status).toBe(404);

    // Priya's project list contains only Priya Residency, not Karan Towers
    const listRes = await app.request("http://localhost/api/projects", {
      headers: { Cookie: `tavattam_session=${priyaLogin.cookie}` },
    }, env);
    const listData = (await listRes.json()) as any;
    expect(listData.items.some((p: any) => p.id === proj1.id)).toBe(true);
    expect(listData.items.some((p: any) => p.id === proj2.id)).toBe(false);
  });

  it("12. Client cannot access internal employee or admin modules", async () => {
    const { env } = await setupFixture();

    const clientLogin = await loginHelper(
      env,
      "priya.client@local.test",
      "Client-Pass-2026!",
      "CLIENT",
    );

    // Employees / User management -> 403
    const empRes = await app.request("http://localhost/api/admin/users", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(empRes.status).toBe(403);

    // Departments -> 403
    const deptRes = await app.request("http://localhost/api/admin/departments", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(deptRes.status).toBe(403);

    // Money management accounts -> 403
    const moneyRes = await app.request("http://localhost/api/money-management/accounts", {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(moneyRes.status).toBe(403);
  });

  it("13. Existing Super Admin and Employee flows remain unchanged", async () => {
    const { env, admin, empData } = await setupFixture();

    // Admin has full access
    const adminMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    expect(adminMe.status).toBe(200);
    const adminMeData = (await adminMe.json()) as any;
    expect(adminMeData.user.role).toBe("SUPER_ADMIN");

    // Employee created with temporary credentials has mustChangePassword: true
    const empLogin = await loginHelper(
      env,
      "ganesh@local.test",
      empData.temporaryPassword,
      "EMPLOYEE",
    );
    expect(empLogin.status).toBe(200);

    const empMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${empLogin.cookie}` },
    }, env);
    const empMeData = (await empMe.json()) as any;
    expect(["CIVIL_ENGINEER", "EMPLOYEE"]).toContain(empMeData.user.role);
    expect(empMeData.user.mustChangePassword).toBe(false);
  });

  it("14. Admin provisions CLIENT with permanent password -> must_change_password=0 and accesses dashboard without 403", async () => {
    const { env, admin } = await setupFixture();

    // 1. Admin creates client via POST /api/admin/clients with permanent password
    const client1Res = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": admin.csrfToken,
        Cookie: `tavattam_session=${admin.cookie}`,
      },
      body: JSON.stringify({
        fullName: "Rahul Verma",
        email: "rahul.verma@client.test",
        contactNumber: "9876500001",
        password: "RahulPermanentPassword123!",
      }),
    }, env);
    expect(client1Res.status).toBe(201);

    // Verify DB user record has must_change_password = 0
    const u1 = await env.DB.prepare("SELECT must_change_password FROM users WHERE email = ?").bind("rahul.verma@client.test").first();
    expect(u1.must_change_password).toBe(0);

    // 2. Client logs in with permanent password
    const rahulLogin = await loginHelper(env, "rahul.verma@client.test", "RahulPermanentPassword123!", "CLIENT");
    expect(rahulLogin.status).toBe(200);

    // Verify /auth/me returns mustChangePassword: false
    const rahulMe = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${rahulLogin.cookie}` },
    }, env);
    expect(rahulMe.status).toBe(200);
    const rahulMeData = (await rahulMe.json()) as any;
    expect(rahulMeData.user.mustChangePassword).toBe(false);

    // 3. Client loads Client Dashboard API without 403 PASSWORD_CHANGE_REQUIRED
    const rahulDash = await app.request("http://localhost/api/client/dashboard", {
      headers: { Cookie: `tavattam_session=${rahulLogin.cookie}` },
    }, env);
    expect(rahulDash.status).toBe(200);

    const clientExpenseTypes = await app.request("http://localhost/api/expense-types", {
      headers: { Cookie: `tavattam_session=${rahulLogin.cookie}` },
    }, env);
    expect(clientExpenseTypes.status).toBe(403);
    expect((await clientExpenseTypes.json() as any).error.code).toBe("CLIENT_EXPENSE_ACCESS_FORBIDDEN");

    const clientProjectExpenses = await app.request("http://localhost/api/projects/not-owned/expenses", {
      headers: { Cookie: `tavattam_session=${rahulLogin.cookie}` },
    }, env);
    expect(clientProjectExpenses.status).toBe(403);

    // 4. Admin creates client via POST /api/admin/users with permanent password
    const client2Res = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": admin.csrfToken,
        Cookie: `tavattam_session=${admin.cookie}`,
      },
      body: JSON.stringify({
        fullName: "Anita Desai",
        email: "anita.desai@client.test",
        contactNumber: "9876500002",
        role: "CLIENT",
        password: "AnitaPermanentPassword123!",
      }),
    }, env);
    expect(client2Res.status).toBe(201);

    // Verify DB user record has must_change_password = 0
    const u2 = await env.DB.prepare("SELECT must_change_password FROM users WHERE email = ?").bind("anita.desai@client.test").first();
    expect(u2.must_change_password).toBe(0);

    // 5. Anita logs in and accesses dashboard API cleanly
    const anitaLogin = await loginHelper(env, "anita.desai@client.test", "AnitaPermanentPassword123!", "CLIENT");
    expect(anitaLogin.status).toBe(200);

    const anitaDash = await app.request("http://localhost/api/client/dashboard", {
      headers: { Cookie: `tavattam_session=${anitaLogin.cookie}` },
    }, env);
    expect(anitaDash.status).toBe(200);
  });

  it("15. Client Dashboard displays project approval in pendingActions, client approves project, counts refresh, and client isolation prevents unauthorized approvals", async () => {
    const { env, admin, empData, stage, bobData, projectType } = await setupFixture();

    // Create a new project for Client Priya with status AWAITING_CLIENT_APPROVAL
    const priyaProjRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        name: "Priya Heights",
        description: "Luxury Apartments",
        projectType: "RESIDENTIAL",
        projectTypeId: projectType.id,
        address: "50 MG Road, Bangalore",
        siteLatitude: 12.974,
        siteLongitude: 77.609,
        siteInformation: "Residential plot",
        clientRequirements: "Modern finish",
        clientBudgetPaise: 500000000,
        estimatedCostPaise: 450000000,
        agreedValuePaise: 480000000,
        expectedStartDate: "2026-12-01",
        expectedCompletionDate: "2027-12-01",
        departmentIds: [],
        stageTemplateIds: [stage.id],
        assignments: [{ employeeId: empData.employeeId, role: "CIVIL_ENGINEER" }],
        client: {
          fullName: "Priya Sharma",
          email: "priya.client@local.test",
          contactNumber: "9876543211",
          password: "Client-Pass-2026!",
        },
      }),
    }, env);
    expect(priyaProjRes.status).toBe(201);
    const priyaProj = (await priyaProjRes.json()) as any;

    expect(env.DB.raw.prepare("SELECT status FROM projects WHERE id=?").get(priyaProj.id)).toMatchObject({ status: "AWAITING_CLIENT_APPROVAL" });
    expect((env.DB.raw.prepare("SELECT COUNT(*) count FROM approval_requests WHERE project_id=?").get(priyaProj.id) as any).count).toBe(0);
    expect((env.DB.raw.prepare("SELECT COUNT(*) count FROM notifications WHERE project_id=? AND type='PROJECT_CLIENT_APPROVAL_REQUIRED'").get(priyaProj.id) as any).count).toBe(0);
    // Login as Priya
    const priyaLogin = await loginHelper(env, "priya.client@local.test", "Client-Pass-2026!", "CLIENT");
    expect(priyaLogin.status).toBe(200);

    // 1. Fetch Client Dashboard before approval
    const dashBeforeRes = await app.request("http://localhost/api/client/dashboard", {
      headers: { Cookie: `tavattam_session=${priyaLogin.cookie}` },
    }, env);
    expect(dashBeforeRes.status).toBe(200);
    const dashBefore = (await dashBeforeRes.json()) as any;

    // Verify awaitingApproval count is at least 1 and pendingActions contains the project approval action
    expect(dashBefore.projectSummary.awaitingApprovalProjects).toBeGreaterThanOrEqual(1);
    const projApprovalAction = dashBefore.pendingActions.find(
      (a: any) => a.actionType === "PROJECT_APPROVAL" && a.projectId === priyaProj.id
    );
    expect(projApprovalAction).toBeDefined();
    expect(projApprovalAction.projectName).toBe("Priya Heights");
    expect(projApprovalAction.amountPaise).toBe(480000000);
    expect(projApprovalAction.status).toBe("AWAITING_CLIENT_APPROVAL");

    const clientApprovals = (cookie: string) => app.request("/api/projects/client-approvals", {
      headers: { Cookie: `tavattam_session=${cookie}` },
    }, env);
    const ownedApprovals = await clientApprovals(priyaLogin.cookie);
    expect(ownedApprovals.status).toBe(200);
    const ownedApprovalItems = (await ownedApprovals.json<any>()).items;
    expect(ownedApprovalItems.find((item: any) => item.projectId === priyaProj.id)).toMatchObject({
      projectId: priyaProj.id, projectName: "Priya Heights",
      type: "PROJECT_ACTIVATION", title: "Priya Heights", status: "PENDING", date: expect.any(String),
    });
    expect((await clientApprovals(admin.cookie)).status).toBe(403);
    const assignedRequestId = crypto.randomUUID();
    const internalRequestId = crypto.randomUUID();
    await env.DB.prepare(`
      INSERT INTO approval_requests (id, project_id, type, requested_by, assigned_approver_id, notes)
      SELECT ?, ?, 'CHANGE_REQUEST', owner.id, reviewer.id, 'Review the requested change'
      FROM users owner JOIN users reviewer ON reviewer.email = ? WHERE owner.email = 'admin@local.test'
    `).bind(assignedRequestId, priyaProj.id, "priya.client@local.test").run();
    await env.DB.prepare(`
      INSERT INTO approval_requests (id, project_id, type, requested_by, assigned_approver_id, notes)
      SELECT ?, ?, 'CHANGE_REQUEST', id, id, 'Internal review' FROM users WHERE email = 'admin@local.test'
    `).bind(internalRequestId, priyaProj.id).run();
    const listed = (await (await clientApprovals(priyaLogin.cookie)).json() as any).items;
    expect(listed.some((item: any) => item.id === assignedRequestId)).toBe(false);
    expect(listed.some((item: any) => item.id === internalRequestId)).toBe(false);
    const decision = await app.request(`/api/projects/${priyaProj.id}/approvals/${assignedRequestId}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${priyaLogin.cookie}`, "X-CSRF-Token": priyaLogin.csrfToken },
      body: JSON.stringify({ status: "REJECTED", notes: "Please revise this change", idempotencyKey: crypto.randomUUID() }),
    }, env);
    expect(decision.status).toBe(403);
    expect(env.DB.raw.prepare("SELECT status FROM approval_requests WHERE id=?").get(assignedRequestId))
      .toEqual({ status: "PENDING" });

    // 2. Client B (Bob) attempts to approve Priya's project -> Rejected (404 isolation)
    const bobLogin = await loginHelper(env, "bob.unassigned@local.test", bobData.temporaryPassword, "CLIENT");
    const bobApprovals = await clientApprovals(bobLogin.cookie);
    expect(bobApprovals.status).toBe(200);
    expect((await bobApprovals.json() as any).items.some((item: any) => item.projectId === priyaProj.id)).toBe(false);
    const bobApproveRes = await app.request(`http://localhost/api/projects/${priyaProj.id}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": bobLogin.csrfToken,
        Cookie: `tavattam_session=${bobLogin.cookie}`,
      },
      body: JSON.stringify({
        idempotencyKey: crypto.randomUUID(),
        reason: "Unauthorized attempt",
      }),
    }, env);
    expect(bobApproveRes.status).toBe(404);

    // 3. Employee attempts to approve via client approval endpoint -> Rejected (403 forbidden)
    const empLogin = await loginHelper(env, "ganesh@local.test", empData.temporaryPassword, "EMPLOYEE");
    const empApproveRes = await app.request(`http://localhost/api/projects/${priyaProj.id}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": empLogin.csrfToken,
        Cookie: `tavattam_session=${empLogin.cookie}`,
      },
      body: JSON.stringify({
        idempotencyKey: crypto.randomUUID(),
        reason: "Employee cannot use client approve endpoint",
      }),
    }, env);
    expect(empApproveRes.status).toBe(403);

    // 4. Authorized client Priya approves her own project via the approval endpoint
    const approveKey = crypto.randomUUID();
    const priyaApproveRes = await app.request(`http://localhost/api/projects/${priyaProj.id}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": priyaLogin.csrfToken,
        Cookie: `tavattam_session=${priyaLogin.cookie}`,
      },
      body: JSON.stringify({
        idempotencyKey: approveKey,
        reason: "Approved by client via Client Dashboard",
      }),
    }, env);
    expect(priyaApproveRes.status).toBe(200);
    const approveData = (await priyaApproveRes.json()) as any;
    expect(approveData.status).toBe("ACTIVE");
    expect(env.DB.raw.prepare("SELECT status FROM project_stages WHERE project_id=? AND sequence=1").get(priyaProj.id)).toMatchObject({ status: "ACTIVE" });
    expect((env.DB.raw.prepare("SELECT COUNT(*) count FROM project_activation_records WHERE project_id=?").get(priyaProj.id) as any).count).toBe(1);

    // 5. Repeated approval is rejected (already active)
    const repeatApproveRes = await app.request(`http://localhost/api/projects/${priyaProj.id}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": priyaLogin.csrfToken,
        Cookie: `tavattam_session=${priyaLogin.cookie}`,
      },
      body: JSON.stringify({
        idempotencyKey: crypto.randomUUID(),
        reason: "Trying to approve again",
      }),
    }, env);
    expect(repeatApproveRes.status).toBe(409);

    // 6. Fetch Client Dashboard after approval
    const dashAfterRes = await app.request("http://localhost/api/client/dashboard", {
      headers: { Cookie: `tavattam_session=${priyaLogin.cookie}` },
    }, env);
    expect(dashAfterRes.status).toBe(200);
    const dashAfter = (await dashAfterRes.json()) as any;

    // Verify project has transitioned to active and is removed from pending actions
    const approvedProjInDash = dashAfter.projects.find((p: any) => p.id === priyaProj.id);
    expect(approvedProjInDash).toBeDefined();
    expect(approvedProjInDash.status).toBe("ACTIVE");
    expect((await (await clientApprovals(priyaLogin.cookie)).json() as any).items
      .some((item: any) => item.id === priyaProj.id && item.status === "PENDING")).toBe(false);

    const projApprovalActionAfter = dashAfter.pendingActions.find(
      (a: any) => a.actionType === "PROJECT_APPROVAL" && a.projectId === priyaProj.id
    );
    expect(projApprovalActionAfter).toBeUndefined();
  });

  it("activates directly after independent internal approval when client project approval is disabled", async () => {
    const { env, admin, empData, stage, proj1, projectType } = await setupFixture();
    const client = env.DB.raw.prepare("SELECT c.id FROM clients c JOIN project_clients pc ON pc.client_id=c.id WHERE pc.project_id=?").get(proj1.id) as { id: string };
    env.DB.raw.prepare("UPDATE client_portal_permissions SET enabled=0 WHERE client_id=? AND permission_key='project_approval'").run(client.id);
    const created = await app.request("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Direct Internal Activation", description: "No client project approval", projectType: projectType.name,
        projectTypeId: projectType.id, address: "88 Workflow Road, Bangalore", siteLatitude: 12.97, siteLongitude: 77.59,
        siteInformation: "Test site", clientRequirements: "Standard", agreedValuePaise: 100000000,
        expectedStartDate: "2026-12-01", expectedCompletionDate: "2027-12-01", departmentIds: [],
        stageTemplateIds: [stage.id], assignments: [{ employeeId: empData.employeeId, role: "CIVIL_ENGINEER" }],
        client: { existingClientId: client.id, fullName: "Priya Sharma", email: "priya.client@local.test", contactNumber: "9876543211" },
      }),
    }, env);
    expect(created.status).toBe(201);
    const project = await created.json<any>();
    env.DB.raw.prepare("UPDATE projects SET created_by=? WHERE id=?").run(empData.id, project.id);
    const approved = await app.request(`/api/projects/${project.id}/admin-approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), reason: "Internal approval" }),
    }, env);
    expect(approved.status).toBe(200);
    expect((env.DB.raw.prepare("SELECT status FROM projects WHERE id=?").get(project.id) as any).status).toBe("ACTIVE");
    expect(env.DB.raw.prepare("SELECT status FROM project_stages WHERE project_id=? AND sequence=1").get(project.id)).toMatchObject({ status: "ACTIVE" });
    expect((env.DB.raw.prepare("SELECT COUNT(*) count FROM approval_requests WHERE project_id=?").get(project.id) as any).count).toBe(0);
    expect((env.DB.raw.prepare("SELECT COUNT(*) count FROM notifications WHERE project_id=? AND type='PROJECT_CLIENT_APPROVAL_REQUIRED'").get(project.id) as any).count).toBe(0);
  });

  it("starts new clients with all portal permissions disabled and keeps legacy financial permissions independent", async () => {
    const { env, admin, proj1, bobData } = await setupFixture();
    const adminCookie = { Cookie: `tavattam_session=${admin.cookie}` };
    const defaults = await app.request(`/api/admin/clients/${bobData.clientId}/permissions`, { headers: adminCookie }, env);
    expect(defaults.status).toBe(200);
    expect((await defaults.json<any>()).permissions).toEqual(
      Object.fromEntries(clientPortalPermissionKeys.map((key) => [key, false])),
    );

    const clientLogin = await loginHelper(env, "priya.client@local.test", "Client-Pass-2026!", "CLIENT");
    const headers = { Cookie: `tavattam_session=${clientLogin.cookie}` };
    const path = `/api/projects/${proj1.id}`;
    const update = env.DB.raw.prepare("UPDATE client_portal_permissions SET enabled=? WHERE permission_key=? AND client_id=(SELECT client_id FROM project_clients WHERE project_id=?)");

    update.run(0, "payment_history", proj1.id);
    expect((await app.request(`${path}/payments-breakdown`, { headers }, env)).status).toBe(403);
    for (const key of ["financial_summary", "outstanding_payments", "make_payments_submit_proof"]) update.run(0, key, proj1.id);
    update.run(1, "payment_history", proj1.id);
    const history = await app.request(`${path}/payments-breakdown`, { headers }, env);
    expect(history.status).toBe(200);
    const { summary } = await history.json<any>();
    expect(summary).not.toHaveProperty("agreedValuePaise");
    expect(summary).not.toHaveProperty("outstandingReceivablePaise");
    expect((await app.request(`${path}/documents`, { headers }, env)).status).toBe(403);
    expect((await app.request(`${path}/documents`, { headers: adminCookie }, env)).status).toBe(200);
    const clientDetail = await app.request(path, { headers }, env);
    expect(clientDetail.status).toBe(200);
    const detail = await clientDetail.json<any>();
    expect(detail.project).not.toHaveProperty("expected_start_date");
    expect(detail.activity).toEqual([]);
  });

  it("authorizes permission-management APIs and persists custom client defaults", async () => {
    const { env, admin } = await setupFixture();
    const permissions = Object.fromEntries(clientPortalPermissionKeys.map((key) => [key, true])) as Record<string, boolean>;
    permissions.stage_redo_request = false;
    const created = await app.request("/api/admin/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ fullName: "Permission Client", email: "permission.client@test.local", contactNumber: "9876543999", permissions }),
    }, env);
    expect(created.status).toBe(201);
    const client = await created.json<any>();

    const prefill = await app.request(`/api/admin/clients/${client.clientId}/permissions`, { headers: { Cookie: `tavattam_session=${admin.cookie}` } }, env);
    expect(prefill.status).toBe(200);
    expect((await prefill.json<any>()).permissions.stage_redo_request).toBe(false);

    permissions.gallery_images = false;
    const updated = await app.request(`/api/admin/clients/${client.clientId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ fullName: "Permission Client Updated", contactNumber: "9876543998", permissions }),
    }, env);
    expect(updated.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT enabled FROM client_portal_permissions WHERE client_id=? AND permission_key='gallery_images'").get(client.clientId)).toEqual({ enabled: 0 });

    const clientLogin = await loginHelper(env, "permission.client@test.local", "permission.client@test.local", "CLIENT");
    const forbidden = await app.request(`/api/admin/clients/${client.clientId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${clientLogin.cookie}`, "X-CSRF-Token": clientLogin.csrfToken },
      body: JSON.stringify({ fullName: "Unauthorized", contactNumber: "9876543998", permissions }),
    }, env);
    expect(forbidden.status).toBe(403);
  });

  it("creates, modifies, and atomically resets project client overrides", async () => {
    const { env, admin, proj1 } = await setupFixture();
    const client = env.DB.raw.prepare("SELECT c.id FROM clients c JOIN project_clients pc ON pc.client_id=c.id WHERE pc.project_id=?").get(proj1.id) as { id: string };
    const headers = { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken };
    const created = await app.request(`/api/admin/projects/${proj1.id}/clients/${client.id}/permissions`, {
      method: "PATCH", headers,
      body: JSON.stringify({ overrides: { gallery_images: false }, inherit: clientPortalPermissionKeys.filter((key) => key !== "gallery_images") }),
    }, env);
    expect(created.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT enabled FROM project_client_permission_overrides WHERE project_id=? AND client_id=? AND permission_key='gallery_images'").get(proj1.id, client.id)).toEqual({ enabled: 0 });

    const modified = await app.request(`/api/admin/projects/${proj1.id}/clients/${client.id}/permissions`, {
      method: "PATCH", headers,
      body: JSON.stringify({ overrides: { gallery_images: true }, inherit: clientPortalPermissionKeys.filter((key) => key !== "gallery_images") }),
    }, env);
    expect(modified.status).toBe(200);
    const reset = await app.request(`/api/admin/projects/${proj1.id}/clients/${client.id}/permissions`, {
      method: "PATCH", headers,
      body: JSON.stringify({ overrides: {}, inherit: clientPortalPermissionKeys }),
    }, env);
    expect(reset.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT COUNT(*) count FROM project_client_permission_overrides WHERE project_id=? AND client_id=?").get(proj1.id, client.id)).toEqual({ count: 0 });

    const unrelated = env.DB.raw.prepare("SELECT id FROM clients WHERE id!=? LIMIT 1").get(client.id) as { id: string } | undefined;
    if (unrelated) {
      const denied = await app.request(`/api/admin/projects/${proj1.id}/clients/${unrelated.id}/permissions`, {
        method: "PATCH", headers, body: JSON.stringify({ overrides: { gallery_images: false }, inherit: [] }),
      }, env);
      expect(denied.status).toBe(403);
    }
  });

  it("reconciles pending approvals through the client management endpoint and rolls back invalid saves", async () => {
    const { env, admin, proj1 } = await setupFixture();
    const client = env.DB.raw.prepare("SELECT c.id,c.user_id userId,c.full_name fullName,c.contact_number contactNumber FROM clients c JOIN project_clients pc ON pc.client_id=c.id WHERE pc.project_id=?").get(proj1.id) as any;
    const adminUser = env.DB.raw.prepare("SELECT id FROM users WHERE email='admin@local.test'").get() as { id: string };
    env.DB.raw.prepare("UPDATE projects SET status='AWAITING_CLIENT_APPROVAL',internal_approved_at=CURRENT_TIMESTAMP,internal_approved_by=? WHERE id=?").run(adminUser.id, proj1.id);
    env.DB.raw.prepare("INSERT INTO approval_requests(id,project_id,type,status,requested_by,assigned_approver_id,notes) VALUES (?,?,?,?,?,?,?)")
      .run(crypto.randomUUID(), proj1.id, "INITIAL_PROJECT_APPROVAL", "PENDING", adminUser.id, client.userId, "Pending client approval");
    const current = Object.fromEntries(clientPortalPermissionKeys.map((key) => [key, true])) as Record<string, boolean>;
    current.project_approval = false;
    const headers = { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken };
    const updated = await app.request(`/api/admin/clients/${client.id}`, {
      method: "PATCH", headers,
      body: JSON.stringify({ fullName: client.fullName, contactNumber: client.contactNumber, permissions: current }),
    }, env);
    expect(updated.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT status FROM projects WHERE id=?").get(proj1.id)).toEqual({ status: "AWAITING_CLIENT_APPROVAL" });

    const beforeName = (env.DB.raw.prepare("SELECT full_name fullName FROM clients WHERE id=?").get(client.id) as any).fullName;
    current.project_details = false;
    const invalid = await app.request(`/api/admin/clients/${client.id}`, {
      method: "PATCH", headers,
      body: JSON.stringify({ fullName: "Must Roll Back", contactNumber: client.contactNumber, permissions: current }),
    }, env);
    expect(invalid.status).toBe(422);
    expect(env.DB.raw.prepare("SELECT full_name fullName FROM clients WHERE id=?").get(client.id)).toEqual({ fullName: beforeName });
  });
});
