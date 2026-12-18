import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { isModuleAvailableForRole, getModuleRoleRestriction, erpModuleIds, getDefaultModulesForRole, isModuleAllowedForPlan } from "@tavattam/shared";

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
  const bootstrapAccount = identifier === env.BOOTSTRAP_ADMIN_EMAIL;
  const res = await app.request(
    bootstrapAccount ? "http://localhost/api/auth/super-admin/login" : "http://localhost/api/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bootstrapAccount ? { email: identifier, password } : { identifier, password, portal }),
    },
    env,
  );
  const data = (await res.json()) as any;
  const cookie = parseCookie(res.headers.get("set-cookie"));
  return { res, data, cookie, csrfToken: data.csrfToken };
}

describe("Employee Module-Based Access Permissions", () => {
  it("enforces granular module-level access control on API endpoints", async () => {
    const env = createTestEnv();

    // 1. Bootstrap super admin
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    const bLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!", "ADMIN");
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${bLogin.cookie}`,
        "X-CSRF-Token": bLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);

    const superAdminAuth = await loginHelper(env, "admin@local.test", "Admin-Permanent-2026!", "ADMIN");
    expect(superAdminAuth.res.status).toBe(200);

    // 2. Create an employee with specific modules: ["dashboard", "projects", "vendors"]
    const createEmpRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
        "X-CSRF-Token": superAdminAuth.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Rohan Engineer",
        email: "rohan@local.test",
        role: "EMPLOYEE",
        designation: "Site Engineer",
        contactNumber: "9876543210",
        moduleIds: ["dashboard", "projects", "vendors"],
      }),
    }, env);

    expect(createEmpRes.status).toBe(201);
    const createdEmpData = (await createEmpRes.json()) as any;
    expect(createdEmpData.id).toBeDefined();
    const empUserId = createdEmpData.id;

    // 3. Verify user module permissions persisted in DB
    const savedPerms = await env.DB.prepare(
      "SELECT module_id FROM user_module_permissions WHERE user_id = ?"
    ).bind(empUserId).all();
    const savedModIds = savedPerms.results.map((r: any) => r.module_id);
    expect(savedModIds).toEqual(expect.arrayContaining(["dashboard", "projects", "vendors"]));
    expect(savedModIds).not.toContain("financial_reports");

    // 4. Verify GET /api/admin/users returns moduleIds
    const getUsersRes = await app.request("http://localhost/api/admin/users", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
      },
    }, env);
    expect(getUsersRes.status).toBe(200);
    const usersList = ((await getUsersRes.json()) as any).items;
    const rohanUser = usersList.find((u: any) => u.id === empUserId);
    expect(rohanUser).toBeDefined();
    expect(rohanUser.moduleIds).toEqual(expect.arrayContaining(["dashboard", "projects", "vendors"]));

    // Verify GET /api/admin/users/:id returns moduleIds
    const getUserDetailRes = await app.request(`http://localhost/api/admin/users/${empUserId}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
      },
    }, env);
    expect(getUserDetailRes.status).toBe(200);
    const userDetail = ((await getUserDetailRes.json()) as any).user;
    expect(userDetail.moduleIds).toEqual(expect.arrayContaining(["dashboard", "projects", "vendors"]));

    // 5. Login as Rohan (change password so mustChangePassword clears)
    const empInitialPass = createdEmpData.temporaryPassword || createdEmpData.password;
    const empTempAuth = await loginHelper(env, "rohan@local.test", empInitialPass, "EMPLOYEE");
    expect(empTempAuth.res.status).toBe(200);

    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empTempAuth.cookie}`,
        "X-CSRF-Token": empTempAuth.csrfToken,
      },
      body: JSON.stringify({ currentPassword: empInitialPass, newPassword: "Rohan-Permanent-2026!" }),
    }, env);

    const empAuth = await loginHelper(env, "rohan@local.test", "Rohan-Permanent-2026!", "EMPLOYEE");
    expect(empAuth.res.status).toBe(200);

    // Verify GET /api/auth/me returns modules
    const meRes = await app.request("http://localhost/api/auth/me", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empAuth.cookie}`,
      },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as any;
    expect(meData.user.modules).toEqual(expect.arrayContaining(["dashboard", "projects", "vendors"]));

    // 6. Test permitted modules for Rohan:
    // GET /api/projects -> 200
    const projectsRes = await app.request("http://localhost/api/projects", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empAuth.cookie}`,
      },
    }, env);
    expect(projectsRes.status).toBe(200);

    // GET /api/vendors -> 200
    const vendorsRes = await app.request("http://localhost/api/vendors", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empAuth.cookie}`,
      },
    }, env);
    expect(vendorsRes.status).toBe(200);

    // 7. Test unpermitted modules for Rohan:
    // GET /api/reports/summary -> 403 MODULE_ACCESS_DENIED
    const reportsRes = await app.request("http://localhost/api/reports/summary", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empAuth.cookie}`,
      },
    }, env);
    expect(reportsRes.status).toBe(403);
    const reportsErr = (await reportsRes.json()) as any;
    expect(reportsErr.error.code).toBe("MODULE_ACCESS_DENIED");

    // GET /api/money-management/summary -> 403
    const moneyRes = await app.request("http://localhost/api/money-management/summary", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empAuth.cookie}`,
      },
    }, env);
    expect(moneyRes.status).toBe(403);

    // 8. Test least privilege default when moduleIds is omitted
    const createEmp2Res = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
        "X-CSRF-Token": superAdminAuth.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Default Employee",
        email: "default@local.test",
        role: "EMPLOYEE",
        designation: "Assistant",
        contactNumber: "9876543211",
      }),
    }, env);
    expect(createEmp2Res.status).toBe(201);
    const defaultEmpData = ((await createEmp2Res.json()) as any);
    const defaultEmpId = defaultEmpData.id;
    const defaultEmployeeRecordId = defaultEmpData.employeeId;

    const defaultPerms = await env.DB.prepare(
      "SELECT module_id FROM user_module_permissions WHERE user_id = ?"
    ).bind(defaultEmpId).all();
    const defaultModIds = defaultPerms.results.map((r: any) => r.module_id);
    expect(defaultModIds).toEqual(["dashboard", "employee_money_management", "projects"]);

    // 9. Update Rohan's modules: revoke "projects" and grant "financial_reports"
    const updateRes = await app.request(`http://localhost/api/admin/users/${empUserId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
        "X-CSRF-Token": superAdminAuth.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: ["dashboard", "financial_reports", "vendors"],
      }),
    }, env);
    expect(updateRes.status).toBe(200);

    // Live session revalidation check: Rohan immediately loses access to projects management without re-logging in
    const projectsRevokedRes = await app.request("http://localhost/api/projects/drafts", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empAuth.cookie}`,
      },
    }, env);
    expect(projectsRevokedRes.status).toBe(403);
    const projectsErr = (await projectsRevokedRes.json()) as any;
    expect(projectsErr.error.code).toBe("MODULE_ACCESS_DENIED");

    // Check DB updated
    const updatedPerms = await env.DB.prepare(
      "SELECT module_id FROM user_module_permissions WHERE user_id = ?"
    ).bind(empUserId).all();
    expect(updatedPerms.results.map((r: any) => r.module_id)).toEqual(
      expect.arrayContaining(["dashboard", "financial_reports", "vendors"])
    );

    // 10. Privilege boundary: Admin cannot grant "admin_settings"
    const createAdminRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
        "X-CSRF-Token": superAdminAuth.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Department Admin",
        email: "deptadmin@local.test",
        role: "ADMIN",
        salaryPaise: 100000,
        moduleIds: ["dashboard", "projects", "user_management"],
      }),
    }, env);
    expect(createAdminRes.status).toBe(201);
    const createAdminData = ((await createAdminRes.json()) as any);
    const adminUserId = createAdminData.id;
    const adminTempPassword = createAdminData.temporaryPassword;

    // Login as Department Admin and clear mustChangePassword
    const adminTempAuth = await loginHelper(env, "deptadmin@local.test", adminTempPassword, "ADMIN");
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminTempAuth.cookie}`,
        "X-CSRF-Token": adminTempAuth.csrfToken,
      },
      body: JSON.stringify({ currentPassword: adminTempPassword, newPassword: "Admin-Permanent-2026-2!" }),
    }, env);

    const adminAuth = await loginHelper(env, "deptadmin@local.test", "Admin-Permanent-2026-2!", "ADMIN");
    expect(adminAuth.res.status).toBe(200);

    // Admin attempts to grant "admin_settings" to Rohan -> must return 403 FORBIDDEN
    const adminTamperRes = await app.request(`http://localhost/api/admin/users/${empUserId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminAuth.cookie}`,
        "X-CSRF-Token": adminAuth.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: ["dashboard", "projects", "admin_settings"],
      }),
    }, env);
    expect(adminTamperRes.status).toBe(403);

    // The technical module is role-reserved even when a Super Admin makes the request.
    const superAdminGrantRes = await app.request(`http://localhost/api/admin/users/${empUserId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
        "X-CSRF-Token": superAdminAuth.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: ["dashboard", "projects", "admin_settings"],
      }),
    }, env);
    expect(superAdminGrantRes.status).toBe(403);

    // 12. Explicit zero modules ("Clear All"): DB stores '__NONE__', does not restore defaults
    const clearAllRes = await app.request(`http://localhost/api/admin/users/${empUserId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
        "X-CSRF-Token": superAdminAuth.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: [],
      }),
    }, env);
    expect(clearAllRes.status).toBe(200);

    // Verify DB stored __NONE__
    const nonePerms = await env.DB.prepare(
      "SELECT module_id FROM user_module_permissions WHERE user_id = ?"
    ).bind(empUserId).all();
    expect(nonePerms.results.map((r: any) => r.module_id)).toEqual(["__NONE__"]);

    // Verify GET /api/admin/users/:id returns empty array []
    const getClearedUserRes = await app.request(`http://localhost/api/admin/users/${empUserId}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
      },
    }, env);
    expect(getClearedUserRes.status).toBe(200);
    const clearedUser = ((await getClearedUserRes.json()) as any).user;
    expect(clearedUser.moduleIds).toEqual([]);

    // Verify active session now has zero modules and cannot access even default modules
    const clearedMeRes = await app.request("http://localhost/api/auth/me", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empAuth.cookie}`,
      },
    }, env);
    expect(clearedMeRes.status).toBe(200);
    expect(((await clearedMeRes.json()) as any).user.modules).toEqual([]);

    // 13. Grant single module 'labour_attendance' to verify supporting calls
    await app.request(`http://localhost/api/admin/users/${empUserId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
        "X-CSRF-Token": superAdminAuth.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: ["labour_attendance"],
      }),
    }, env);

    // Supporting call: GET /api/projects list for attendance dropdown is allowed
    const dropdownListRes = await app.request("http://localhost/api/projects", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empAuth.cookie}`,
      },
    }, env);
    expect(dropdownListRes.status).toBe(200);

    // Direct project details call without 'projects' module is denied (403)
    const directProjectDetailRes = await app.request("http://localhost/api/projects/dummy-proj-id", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empAuth.cookie}`,
      },
    }, env);
    expect(directProjectDetailRes.status).toBe(403);
    expect(((await directProjectDetailRes.json()) as any).error.code).toBe("MODULE_ACCESS_DENIED");

    // 14. Delete employee cleanly cleans up user_module_permissions
    const deleteEmpRes = await app.request(`http://localhost/api/admin/employees/${defaultEmployeeRecordId}`, {
      method: "DELETE",
      headers: {
        Cookie: `tavattam_session=${superAdminAuth.cookie}`,
        "X-CSRF-Token": superAdminAuth.csrfToken,
      },
    }, env);
    expect(deleteEmpRes.status).toBe(200);

    const deletedPerms = (await env.DB.prepare(
      "SELECT COUNT(*) as count FROM user_module_permissions WHERE user_id = ?"
    ).bind(defaultEmpId).first()) as any;
    expect(deletedPerms?.count).toBe(0);
  });
  it("verifies user creation workflows, automatic role-based module selection, and edge case validations", async () => {
    const env = createTestEnv();

    // Bootstrap super admin
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);

    const bLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!", "ADMIN");
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${bLogin.cookie}`,
        "X-CSRF-Token": bLogin.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: "Admin-Bootstrap-2026!",
        newPassword: "SuperAdmin-Changed-2026!",
      }),
    }, env);
    const superAdmin = await loginHelper(env, "admin@local.test", "SuperAdmin-Changed-2026!", "ADMIN");

    // 1. Employee creation with valid data and default modules
    const empCreateRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Standard Employee",
        email: "std.emp@tavattam.com",
        role: "EMPLOYEE",
        designation: "Site Staff",
        contactNumber: "9876543210",
      }),
    }, env);
    expect(empCreateRes.status).toBe(201);
    const empData = await empCreateRes.json() as any;
    expect(empData.id).toBeDefined();

    // Check saved modules for employee: default is dashboard and projects
    const empUserRes = await app.request(`http://localhost/api/admin/users/${empData.id}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${superAdmin.cookie}`,
      },
    }, env);
    expect(empUserRes.status).toBe(200);
    const empUser = await empUserRes.json() as any;
    expect(empUser.user.moduleIds).toEqual(["dashboard", "employee_money_management", "projects"]);

    // 2. Admin creation with valid data and role-based default modules
    const adminCreateRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Secondary Admin",
        email: "sec.admin@tavattam.com",
        role: "ADMIN",
        salaryPaise: 100000,
      }),
    }, env);
    expect(adminCreateRes.status).toBe(201);
    const adminData = await adminCreateRes.json() as any;

    const adminUserRes = await app.request(`http://localhost/api/admin/users/${adminData.id}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${superAdmin.cookie}`,
      },
    }, env);
    const adminUser = await adminUserRes.json() as any;
    // Admin default includes all modules excluding admin_settings
    expect(adminUser.user.moduleIds).not.toContain("admin_settings");
    expect(adminUser.user.moduleIds).toContain("configuration");
    expect(adminUser.user.moduleIds).toHaveLength(getDefaultModulesForRole("ADMIN").filter((id) => isModuleAllowedForPlan(id, "BUSINESS")).length);
    expect(adminUser.user.moduleIds).toContain("user_management");
    expect(adminUser.user.moduleIds).toContain("money_management");

    // 3. Client creation through client workflow
    const clientCreateRes = await app.request("http://localhost/api/admin/clients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Test Client",
        email: "client@test.com",
        contactNumber: "9123456789",
      }),
    }, env);
    expect(clientCreateRes.status).toBe(201);
    const clientData = await clientCreateRes.json() as any;

    // Client via GET /admin/users has empty business moduleIds
    const clientUserRes = await app.request(`http://localhost/api/admin/users/${clientData.id}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${superAdmin.cookie}`,
      },
    }, env);
    const clientUser = await clientUserRes.json() as any;
    expect(clientUser.user.moduleIds).toEqual([]);

    // 4. Admin customizes permissions (unchecks defaults, adds custom modules)
    const customEmpRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Custom Perm Employee",
        email: "custom.emp@tavattam.com",
        role: "EMPLOYEE",
        designation: "Site Staff",
        contactNumber: "9876543211",
        moduleIds: ["projects", "vendors"],
      }),
    }, env);
    expect(customEmpRes.status).toBe(201);
    const customEmpData = await customEmpRes.json() as any;

    const customUserRes = await app.request(`http://localhost/api/admin/users/${customEmpData.id}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${superAdmin.cookie}`,
      },
    }, env);
    expect(((await customUserRes.json()) as any).user.moduleIds).toEqual(["projects", "vendors"]);

    // 5. Clear All: persisting zero modules (__NONE__)
    const clearRes = await app.request(`http://localhost/api/admin/users/${customEmpData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: [],
      }),
    }, env);
    expect(clearRes.status).toBe(200);

    const reloadedZeroRes = await app.request(`http://localhost/api/admin/users/${customEmpData.id}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${superAdmin.cookie}`,
      },
    }, env);
    expect(((await reloadedZeroRes.json()) as any).user.moduleIds).toEqual([]);

    // 6. Role change updates user and permissions
    const roleChangeRes = await app.request(`http://localhost/api/admin/users/${customEmpData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        role: "CIVIL_ENGINEER",
        moduleIds: ["dashboard", "projects", "site_reviews", "company_expenses", "labour_management", "labour_attendance", "vendors"],
      }),
    }, env);
    expect(roleChangeRes.status).toBe(200);

    // 7. Non-super admin cannot grant admin_settings (403 FORBIDDEN)
    // Login as secondary admin
    const secFirst = await loginHelper(env, "sec.admin@tavattam.com", adminData.temporaryPassword, "ADMIN");
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${secFirst.cookie}`,
        "X-CSRF-Token": secFirst.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: adminData.temporaryPassword,
        newPassword: "Admin-Changed-2026!",
      }),
    }, env);
    const secAdminLogin = await loginHelper(env, "sec.admin@tavattam.com", "Admin-Changed-2026!", "ADMIN");

    const grantSettingsRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${secAdminLogin.cookie}`,
        "X-CSRF-Token": secAdminLogin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Another Employee",
        email: "another@tavattam.com",
        role: "EMPLOYEE",
        contactNumber: "9876543212",
        designation: "Tech",
        moduleIds: ["dashboard", "admin_settings"],
      }),
    }, env);
    expect(grantSettingsRes.status).toBe(403);
    expect(((await grantSettingsRes.json()) as any).error.code).toBe("FORBIDDEN");

    // 8. Inactive department validation returns 400 DEPARTMENT_INACTIVE
    await env.DB.prepare("INSERT INTO departments (id, name, code, is_active) VALUES ('dept_inact', 'Inactive Dept', 'INACT', 0)").run();
    const inactDeptRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Dept Test",
        email: "dept.test@tavattam.com",
        role: "EMPLOYEE",
        departmentId: "dept_inact",
        contactNumber: "9876543213",
        designation: "Engineer",
      }),
    }, env);
    expect(inactDeptRes.status).toBe(400);
    expect(((await inactDeptRes.json()) as any).error.code).toBe("DEPARTMENT_INACTIVE");

    // 9. Non-existent department returns 404 DEPARTMENT_NOT_FOUND
    const badDeptRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Bad Dept Test",
        email: "bad.dept@tavattam.com",
        role: "EMPLOYEE",
        departmentId: "non_existent_id",
        contactNumber: "9876543214",
        designation: "Engineer",
      }),
    }, env);
    expect(badDeptRes.status).toBe(404);
    expect(((await badDeptRes.json()) as any).error.code).toBe("DEPARTMENT_NOT_FOUND");

    // 10. Duplicate email check returns 409 USER_ALREADY_EXISTS
    const dupRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Duplicate User",
        email: "std.emp@tavattam.com", // already created above
        role: "EMPLOYEE",
        contactNumber: "9876543215",
        designation: "Engineer",
      }),
    }, env);
    expect(dupRes.status).toBe(409);
  });

  it("3. Employee module synchronization, role-based module availability, and dual-layer security enforcement", async () => {
    // A. Verify role availability utility
    expect(isModuleAvailableForRole("dashboard", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("projects", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("vendors", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("money_management", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("financial_reports", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("site_reviews", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("user_management", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("departments", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("manage_stages", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("company_expenses", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("expense_types", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("labour_management", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("labour_attendance", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("payroll_management", "EMPLOYEE")).toBe(true);
    expect(isModuleAvailableForRole("admin_settings", "EMPLOYEE")).toBe(false);
    expect(getModuleRoleRestriction("admin_settings", "EMPLOYEE")).toBe("Super Administrator only");

    // Verify other roles
    expect(isModuleAvailableForRole("financial_reports", "PROJECT_MANAGER")).toBe(true);
    expect(isModuleAvailableForRole("labour_management", "PROJECT_MANAGER")).toBe(true);
    expect(isModuleAvailableForRole("money_management", "PROJECT_MANAGER")).toBe(true);
    expect(isModuleAvailableForRole("site_reviews", "CIVIL_ENGINEER")).toBe(true);
    expect(isModuleAvailableForRole("admin_settings", "SUPER_ADMIN")).toBe(true);
    expect(isModuleAvailableForRole("admin_settings", "ADMIN")).toBe(false);

    // B. Live Employee Lifecycle Test: Tony Electrician
    const env = createTestEnv();
    await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env);
    const bLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!", "ADMIN");
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${bLogin.cookie}`,
        "X-CSRF-Token": bLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "SuperAdmin-Changed-2026!" }),
    }, env);
    const superAdmin = await loginHelper(env, "admin@local.test", "SuperAdmin-Changed-2026!", "ADMIN");

    // 1. Create Tony Electrician with EMPLOYEE role
    const tonyCreateRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Tony Electrician",
        email: "tony@electrician.local",
        role: "EMPLOYEE",
        designation: "Electrician",
        contactNumber: "9876500001",
      }),
    }, env);
    expect(tonyCreateRes.status).toBe(201);
    const tonyData = await tonyCreateRes.json() as any;

    // 2. Admin assigns 8 modules to Tony
    const assigned8 = [
      "dashboard",
      "projects",
      "money_management",
      "site_reviews",
      "financial_reports",
      "manage_stages",
      "user_management",
      "departments",
    ];
    const updateRes = await app.request(`http://localhost/api/admin/users/${tonyData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: assigned8,
      }),
    }, env);
    expect(updateRes.status).toBe(200);

    // 3. Verify database preserves all 8 assigned modules without silently discarding them
    const getTonyAdminRes = await app.request(`http://localhost/api/admin/users/${tonyData.id}`, {
      headers: { Cookie: `tavattam_session=${superAdmin.cookie}` },
    }, env);
    const getTonyAdminData = await getTonyAdminRes.json() as any;
    expect(getTonyAdminData.user.moduleIds.sort()).toEqual(assigned8.sort());

    // 4. Tony logs in and clears initial temporary password
    const tonyFirstLogin = await loginHelper(env, "tony@electrician.local", tonyData.temporaryPassword, "EMPLOYEE");
    expect(tonyFirstLogin.res.status).toBe(200);
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${tonyFirstLogin.cookie}`,
        "X-CSRF-Token": tonyFirstLogin.csrfToken,
      },
      body: JSON.stringify({ currentPassword: tonyData.temporaryPassword, newPassword: "Tony-Changed-Password-2026!" }),
    }, env);
    const tonyLogin = await loginHelper(env, "tony@electrician.local", "Tony-Changed-Password-2026!", "EMPLOYEE");
    expect(tonyLogin.res.status).toBe(200);

    // 5. GET /api/auth/me returns all 8 modules and resolved operational permissions for Tony
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${tonyLogin.cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = await meRes.json() as any;
    expect(meData.user.modules.sort()).toEqual(assigned8.sort());
    expect(meData.user.permissions).toContain("reports.read");
    expect(meData.user.permissions).toContain("users.read");
    expect(meData.user.permissions).toContain("settings.manage");

    // 6. Authorized module operations succeed for Tony:
    // Money Management API -> 200 OK
    const moneyRes = await app.request("http://localhost/api/money-management/summary", {
      headers: { Cookie: `tavattam_session=${tonyLogin.cookie}` },
    }, env);
    expect(moneyRes.status).toBe(200);

    // User Management API -> 200 OK
    const usersRes = await app.request("http://localhost/api/admin/users", {
      headers: { Cookie: `tavattam_session=${tonyLogin.cookie}` },
    }, env);
    expect(usersRes.status).toBe(200);

    // Departments API -> 200 OK
    const deptsRes = await app.request("http://localhost/api/admin/departments", {
      headers: { Cookie: `tavattam_session=${tonyLogin.cookie}` },
    }, env);
    expect(deptsRes.status).toBe(200);

    // Manage Stages API -> 201 Created (since settings.manage is granted by manage_stages)
    const stagesRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${tonyLogin.cookie}`,
        "X-CSRF-Token": tonyLogin.csrfToken,
      },
      body: JSON.stringify({ name: "Permitted Stage", code: "PRM", defaultOrder: 99 }),
    }, env);
    expect(stagesRes.status).toBe(201);

    // 7. Security verification: Unassigned modules remain inaccessible
    // Labour Management was not assigned to Tony -> 403 MODULE_ACCESS_DENIED
    const labourRes = await app.request("http://localhost/api/labours", {
      headers: { Cookie: `tavattam_session=${tonyLogin.cookie}` },
    }, env);
    expect(labourRes.status).toBe(403);
    expect(((await labourRes.json()) as any).error.code).toBe("MODULE_ACCESS_DENIED");

    // Super Admin privilege boundaries are never bypassed:
    // DELETE /api/admin/users/:id requires SUPER_ADMIN -> 403 FORBIDDEN
    const delRes = await app.request(`http://localhost/api/admin/users/${tonyData.id}`, {
      method: "DELETE",
      headers: { Cookie: `tavattam_session=${tonyLogin.cookie}` },
    }, env);
    expect(delRes.status).toBe(403);

    // Tony cannot assign administrator roles -> 403 ROLE_ASSIGNMENT_FORBIDDEN
    const roleEscalateRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${tonyLogin.cookie}`,
        "X-CSRF-Token": tonyLogin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Escalated Admin",
        email: "escalated@admin.local",
        role: "ADMIN",
        contactNumber: "9876500009",
      }),
    }, env);
    expect(roleEscalateRes.status).toBe(403);

    // 8. Revocation verification: If admin revokes "projects" module from Tony
    await app.request(`http://localhost/api/admin/users/${tonyData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: ["dashboard", "vendors"],
      }),
    }, env);

    // Next request to /api/auth/me reflects updated permissions immediately
    const meAfterRevoke = await (await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${tonyLogin.cookie}` },
    }, env)).json() as any;
    expect(meAfterRevoke.user.modules).toEqual(["dashboard", "vendors"]);

    // Projects list API is now denied (403 MODULE_ACCESS_DENIED)
    const projRes = await app.request("http://localhost/api/projects", {
      headers: { Cookie: `tavattam_session=${tonyLogin.cookie}` },
    }, env);
    expect(projRes.status).toBe(403);
    expect(((await projRes.json()) as any).error.code).toBe("MODULE_ACCESS_DENIED");
  });
});
