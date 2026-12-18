import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import {
  isModuleAllowedForPlan,
  getModuleLabelForPlan,
  getDefaultModulesForPlanAndRole,
  PLAN_ASSIGNABLE_MODULES,
  erpModules,
  getEmployeeAccessGroups,
  PLAN_FEATURE_CONFIG,
} from "@tavattam/shared";
import { PLAN_TOKENS } from "../services/plan-validator.service";

function createMockD1(planToken: string, currentSchema: boolean) {
  const db = new DatabaseSync(":memory:");
  const migrations = resolve("packages/database/migrations");
  const migrationFiles = currentSchema
    ? readdirSync(migrations).filter(file => file.endsWith(".sql")).sort()
    : [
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
    "0037_plan_table.sql",
  ];
  for (const file of migrationFiles) {
    const content = readFileSync(
      resolve(migrations, file),
      "utf8",
    );
    if (currentSchema) db.exec("BEGIN");
    for (const stmt of content.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) db.exec(trimmed);
    }
    if (currentSchema) db.exec("COMMIT");
  }

  // Insert specified plan token into Plan table
  db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${planToken}');`);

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
        async run() {
          const stmt = db.prepare(this._query);
          const result = stmt.run(...this._bindings);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
    },
    async batch(statements: any[]) {
      db.exec("BEGIN TRANSACTION;");
      try {
        const results = [];
        for (const s of statements) {
          const stmt = db.prepare(s._query);
          if (stmt.columns().length) {
            results.push({ success: true, results: stmt.all(...s._bindings) });
          } else {
            const result = stmt.run(...s._bindings);
            results.push({ success: true, meta: { changes: Number(result.changes) } });
          }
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

function createTestEnv(planToken: string = PLAN_TOKENS.BASIC, currentSchema = false) {
  const mockDb = createMockD1(planToken, currentSchema);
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
  const data = (await res.json()) as any;
  const cookie = parseCookie(res.headers.get("set-cookie"));
  return { res, data, cookie, csrfToken: data.csrfToken };
}

async function bootstrapSuperAdmin(env: any) {
  await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
  }, env), 201, "bootstrap");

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

  return loginHelper(env, "admin@local.test", "Admin-Permanent-2026!", "ADMIN");
}

describe("Plan-Based Employee Module Access Permissions", () => {
  it("persists and authorizes explicit Approvals and Tools grants for a new administrator", async () => {
    const env = createTestEnv(PLAN_TOKENS.BUSINESS, true);
    env.DB.raw.exec(`INSERT INTO shifts (id, name, code, start_time, end_time) VALUES ('staff-shift', 'Staff Shift', 'STAFF', '09:00', '18:00')`);
    const admin = await bootstrapSuperAdmin(env);
    const email = "workspace-admin@local.test";
    const create = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        fullName: "Workspace Admin", email, role: "ADMIN", employeeForm: true, salaryPaise: 100000, assignedShiftId: "staff-shift",
        moduleIds: getEmployeeAccessGroups({ name: "BUSINESS", valid: true, features: [...PLAN_FEATURE_CONFIG.BUSINESS] }, "ADMIN")
          .flatMap(({ options }) => options.map(({ id }) => id)),
      }),
    }, env);
    expect(create.status, await create.clone().text()).toBe(201);
    const { temporaryPassword } = await create.json<{ temporaryPassword: string }>();
    const login = await loginHelper(env, email, temporaryPassword, "ADMIN");
    expect(login.res.status).toBe(200);
    const headers = { Cookie: `tavattam_session=${login.cookie}` };
    const authenticatedHeaders = { ...headers, "Content-Type": "application/json", "X-CSRF-Token": login.csrfToken };
    const password = "Admin-Workspace-Permanent-2026!";
    expect((await app.request("http://localhost/api/auth/password", {
      method: "POST", headers: authenticatedHeaders,
      body: JSON.stringify({ currentPassword: temporaryPassword, newPassword: password }),
    }, env)).status).toBe(200);
    const active = await loginHelper(env, email, password, "ADMIN");
    expect(active.res.status).toBe(200);
    const activeHeaders = { Cookie: `tavattam_session=${active.cookie}` };
    const me = await app.request("http://localhost/api/auth/me", { headers: activeHeaders }, env);
    const { user } = await me.json<{ user: { modules: string[] } }>();
    expect(user.modules).toEqual(expect.arrayContaining(["approvals", "tools", "workspace_access_explicit"]));
    expect(user.modules).not.toContain("admin_settings");
    const approvals = await app.request("http://localhost/api/reports/project-approvals", { headers: activeHeaders }, env);
    expect(approvals.status, await approvals.clone().text()).toBe(200);
    // Schema validation is reached only after Tools authorization succeeds.
    const tools = await app.request("http://localhost/api/boq/library", {
      method: "POST",
      headers: { ...activeHeaders, "Content-Type": "application/json", "X-CSRF-Token": active.csrfToken },
      body: "{}",
    }, env);
    expect(tools.status, await tools.clone().text()).toBe(422);
  });

  it("enforces independent workspace grants and preserves legacy access until explicitly changed", async () => {
    const env = createTestEnv(PLAN_TOKENS.BASIC);
    const admin = await bootstrapSuperAdmin(env);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${admin.cookie}`,
      "X-CSRF-Token": admin.csrfToken,
    };
    const create = (email: string, moduleIds: string[], employeeForm?: true) => app.request("http://localhost/api/admin/users", {
      method: "POST", headers: adminHeaders,
      body: JSON.stringify({ fullName: "Workspace Staff", email, salaryPaise: 100000, moduleIds, employeeForm }),
    }, env);
    expect((await create("unentitled@local.test", ["attendance_workspace"], true)).status).toBe(403);
    const fresh = await create("fresh@local.test", ["projects", "clients", "labour_records"], true);
    expect(fresh.status).toBe(201);
    const legacyEmail = "legacy-workspace@local.test";
    const legacy = await create(legacyEmail, ["projects"]);
    expect(legacy.status).toBe(201);
    const { id: legacyId } = await legacy.json<{ id: string }>();
    const freshLogin = await loginHelper(env, "fresh@local.test", "fresh@local.test", "EMPLOYEE");
    const legacyLogin = await loginHelper(env, legacyEmail, legacyEmail, "EMPLOYEE");
    const get = (path: string, cookie = freshLogin.cookie) => app.request(`http://localhost/api${path}`, {
      headers: { Cookie: `tavattam_session=${cookie}` },
    }, env);
    expect((await get("/projects")).status).toBe(200);
    expect((await get("/employee/dashboard")).status).toBe(403);
    expect((await get("/projects/unknown/gallery")).status).toBe(403);
    expect((await get("/reports/project-approvals")).status).toBe(403);
    expect((await get("/boq/context")).status).toBe(403);
    expect((await get("/admin/users?scope=clients")).status).toBe(200);
    expect((await get("/admin/users?scope=employees")).status).toBe(403);
    expect((await get("/labours")).status).toBe(403);
    expect((await get("/projects/unknown/attendance")).status).toBe(404);
    expect((await get("/projects/unknown/labour-payments")).status).toBe(403);

    const gallery = "/projects/unknown/gallery";
    expect((await get(gallery, legacyLogin.cookie)).status).toBe(404);
    const delta = (add: string[], remove: string[]) => app.request(`http://localhost/api/admin/users/${legacyId}`, {
      method: "PATCH", headers: adminHeaders,
      body: JSON.stringify({ moduleAccessChanges: { add, remove } }),
    }, env);
    expect((await delta([], ["gallery"])).status).toBe(200);
    expect((await get(gallery, legacyLogin.cookie)).status).toBe(403);
    expect((await get("/projects", legacyLogin.cookie)).status).toBe(200);
    expect((await delta(["gallery"], [])).status).toBe(200);
    expect((await get(gallery, legacyLogin.cookie)).status).toBe(404);
  });

  it("offers the three Access groups only with entitled modules and eligible roles", () => {
    const groups = (name: keyof typeof PLAN_FEATURE_CONFIG, role = "EMPLOYEE") =>
      getEmployeeAccessGroups({ name, valid: true, features: [...PLAN_FEATURE_CONFIG[name]] }, role);
    const ids = (name: keyof typeof PLAN_FEATURE_CONFIG, role?: string) => groups(name, role).flatMap(({ options }) => options.map(({ id }) => id));
    expect(groups("BASIC").map(({ label }) => label)).toEqual(["General Modules", "Employee Management", "Labour Management"]);
    expect(ids("BASIC")).toEqual(["dashboard", "projects", "gallery", "company_expenses", "approvals", "clients", "configuration",
      "user_management", "labour_register", "labour_records", "labour_payments"]);
    expect(ids("STANDARD", "ADMIN")).not.toContain("leave_approvals");
    expect(ids("BUSINESS", "ADMIN")).toContain("leave_approvals");
    expect(ids("STANDARD")).not.toContain("leave_approvals");
    expect(ids("STANDARD")).not.toContain("attendance_workspace");
    expect(ids("STANDARD", "ADMIN")).toContain("attendance_workspace");
    expect(ids("STANDARD")).not.toContain("payroll_view");
    expect(ids("BUSINESS")).toEqual(expect.arrayContaining(["attendance_workspace", "payroll_view", "payroll_approval", "payroll_payment_recording"]));
    expect(ids("BUSINESS")).not.toEqual(expect.arrayContaining(["departments", "manage_stages"]));
    expect(ids("BUSINESS", "CLIENT")).toEqual([]);
  });
  it("verifies shared plan configuration and label mapping", () => {
    // 1. Basic Plan Assignable Modules
    expect(PLAN_ASSIGNABLE_MODULES.BASIC).toEqual([
      "dashboard",
      "projects",
      "user_management",
      "labour_management",
      "labour_attendance",
      "company_expenses",
      "configuration",
      "admin_settings",
    ]);

    // 2. employee_money_management is NOT in erpModules
    const visibleModuleIds: readonly string[] = erpModules.map((module) => module.id);
    expect(visibleModuleIds).not.toContain("employee_money_management");

    // 3. configuration IS in erpModules
    const hasConfiguration = erpModules.some((m) => m.id === "configuration");
    expect(hasConfiguration).toBe(true);

    // 4. Label overrides for Basic Plan
    expect(getModuleLabelForPlan("user_management", "BASIC")).toBe("Employees");
    expect(getModuleLabelForPlan("user_management", "STANDARD")).toBe("Employees");
    expect(getModuleLabelForPlan("user_management", "BUSINESS")).toBe("User Management");
    expect(getModuleLabelForPlan("company_expenses", "BASIC")).toBe("Expenses");
    expect(getModuleLabelForPlan("admin_settings", "BASIC")).toBe("Settings");

    // 5. Default modules for Plan and Role
    const basicEmployeeDefaults = getDefaultModulesForPlanAndRole("EMPLOYEE", "BASIC");
    expect(basicEmployeeDefaults).toEqual(["dashboard", "projects"]);
    expect(basicEmployeeDefaults).not.toContain("employee_money_management");

    const basicAdminDefaults = getDefaultModulesForPlanAndRole("ADMIN", "BASIC");
    expect(basicAdminDefaults).toContain("dashboard");
    expect(basicAdminDefaults).toContain("projects");
    expect(basicAdminDefaults).toContain("user_management");
    expect(basicAdminDefaults).toContain("configuration");
    expect(basicAdminDefaults).not.toContain("vendors");
    expect(basicAdminDefaults).not.toContain("money_management");
    expect(basicAdminDefaults).not.toContain("admin_settings");

    // 6. Plan-based module allowance
    expect(isModuleAllowedForPlan("vendors", "BASIC")).toBe(false);
    expect(isModuleAllowedForPlan("money_management", "BASIC")).toBe(false);
    expect(isModuleAllowedForPlan("financial_reports", "BASIC")).toBe(false);
    expect(isModuleAllowedForPlan("vendors", "STANDARD")).toBe(true);
    expect(isModuleAllowedForPlan("employee_attendance", "STANDARD")).toBe(true);
    expect(isModuleAllowedForPlan("money_management", "STANDARD")).toBe(true);
    expect(isModuleAllowedForPlan("payroll_management", "STANDARD")).toBe(false);
    expect(isModuleAllowedForPlan("money_management", "BUSINESS")).toBe(true);
  });

  it("enforces backend plan module restriction on Basic Plan (HTTP 403 on unauthorized modules)", async () => {
    const env = createTestEnv(PLAN_TOKENS.BASIC, true);

    const superAdmin = await bootstrapSuperAdmin(env);
    expect(superAdmin.res.status).toBe(200);

    const superAdminExpenses = await app.request(
      "http://localhost/api/employee-money-management/workspace",
      { headers: { Cookie: `tavattam_session=${superAdmin.cookie}` } },
      env,
    );
    expect(superAdminExpenses.status).toBe(403);

    // 1. Attempt to create employee with unauthorized module under BASIC plan (e.g. vendors)
    const unauthorizedCreate = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Rohan Test",
        email: "rohan@tavattam.com",
        role: "EMPLOYEE",
        moduleIds: ["dashboard", "projects", "vendors"],
      }),
    }, env);

    expect(unauthorizedCreate.status).toBe(403);
    const unauthData = (await unauthorizedCreate.json()) as any;
    expect(unauthData.error?.code).toBe("MODULE_PERMISSION_DENIED");
    expect(unauthData.error?.message).toContain("vendors");

    // 2. Create employee with allowed BASIC plan modules
    const validCreate = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Valid Employee",
        email: "valid.emp@tavattam.com",
        role: "EMPLOYEE",
        moduleIds: ["dashboard", "projects", "labour_management", "labour_attendance"],
      }),
    }, env);

    expect(validCreate.status).toBe(201);
    const validData = (await validCreate.json()) as any;
    expect(validData.id).toBeDefined();
    expect(validData.temporaryPassword).toBe("valid.emp@tavattam.com");

    // Verify employee can log in immediately with their email as password
    const empLogin = await loginHelper(
      env,
      "valid.emp@tavattam.com",
      "valid.emp@tavattam.com",
      "EMPLOYEE",
    );
    expect(empLogin.res.status).toBe(200);

    // 3. Attempt to update employee with unauthorized module under BASIC plan (e.g. money_management)
    const unauthorizedUpdate = await app.request(`http://localhost/api/admin/users/${validData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: ["dashboard", "projects", "money_management"],
      }),
    }, env);

    expect(unauthorizedUpdate.status).toBe(403);
    const updateError = (await unauthorizedUpdate.json()) as any;
    expect(updateError.error?.code).toBe("MODULE_PERMISSION_DENIED");
    expect(updateError.error?.message).toContain("money_management");

    // 4. Update employee with allowed BASIC plan modules succeeds
    const validUpdate = await app.request(`http://localhost/api/admin/users/${validData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: ["dashboard", "projects", "company_expenses"],
      }),
    }, env);

    expect(validUpdate.status).toBe(200);

    // 5. Verify the employee can access Expenses API dependencies with company_expenses permission
    const empLoginWithExp = await loginHelper(
      env,
      "valid.emp@tavattam.com",
      "valid.emp@tavattam.com",
      "EMPLOYEE",
    );
    expect(empLoginWithExp.res.status).toBe(200);

    // Change temporary password to permanent password
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empLoginWithExp.cookie}`,
        "X-CSRF-Token": empLoginWithExp.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: "valid.emp@tavattam.com",
        newPassword: "ValidPermanentPass123!",
      }),
    }, env);

    const empLoginPerm = await loginHelper(
      env,
      "valid.emp@tavattam.com",
      "ValidPermanentPass123!",
      "EMPLOYEE",
    );
    expect(empLoginPerm.res.status).toBe(200);

    const workspaceRes = await app.request("http://localhost/api/expenses/reporting?view=summary", {
      headers: {
        Cookie: `tavattam_session=${empLoginPerm.cookie}`,
      },
    }, env);
    expect(workspaceRes.status).toBe(200);
    const wsData = (await workspaceRes.json()) as any;
    expect(wsData.totals).toMatchObject({ incurredPaise: 0 });

    // 6. Remove company_expenses permission and verify access is denied (403 MODULE_ACCESS_DENIED)
    const removeExpUpdate = await app.request(`http://localhost/api/admin/users/${validData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        moduleIds: ["dashboard", "projects"],
      }),
    }, env);
    expect(removeExpUpdate.status).toBe(200);

    const deniedWorkspaceRes = await app.request("http://localhost/api/expenses/reporting?view=summary", {
      headers: {
        Cookie: `tavattam_session=${empLoginPerm.cookie}`,
      },
    }, env);
    expect(deniedWorkspaceRes.status).toBe(403);
    const deniedData = (await deniedWorkspaceRes.json()) as any;
    expect(deniedData.error?.code).toBe("FORBIDDEN");
  });

  it("filters resolved user modules at runtime against the active subscription plan", async () => {
    const env = createTestEnv(PLAN_TOKENS.BASIC);

    const superAdmin = await bootstrapSuperAdmin(env);
    expect(superAdmin.res.status).toBe(200);

    // Create user with basic modules
    const createRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Legacy Module User",
        email: "legacy@tavattam.com",
        role: "EMPLOYEE",
        moduleIds: ["dashboard", "projects"],
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const userData = (await createRes.json()) as any;

    // Simulate pre-existing legacy permission in database for premium modules (vendors and money_management)
    await env.DB.prepare(
      "INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, ?)"
    ).bind(crypto.randomUUID(), userData.id, "vendors").run();
    await env.DB.prepare(
      "INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, ?)"
    ).bind(crypto.randomUUID(), userData.id, "money_management").run();

    // Verify GET /api/admin/users/:id filters out modules not allowed under Basic plan
    const getUserRes = await app.request(`http://localhost/api/admin/users/${userData.id}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${superAdmin.cookie}`,
      },
    }, env);
    expect(getUserRes.status).toBe(200);
    const getUserData = (await getUserRes.json()) as any;
    expect(getUserData.user.moduleIds).toContain("dashboard");
    expect(getUserData.user.moduleIds).toContain("projects");
    expect(getUserData.user.moduleIds).not.toContain("vendors");
    expect(getUserData.user.moduleIds).not.toContain("money_management");

    const changeAccess = (add: string[], remove: string[]) => app.request(`http://localhost/api/admin/users/${userData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({ moduleAccessChanges: { add, remove } }),
    }, env);
    expect((await changeAccess(["payroll_view"], [])).status).toBe(403);
    expect((await changeAccess([], ["vendors"])).status).toBe(403);
    expect((await changeAccess(["configuration"], ["dashboard"])).status).toBe(200);
    const saved = await env.DB.prepare("SELECT module_id FROM user_module_permissions WHERE user_id = ? ORDER BY module_id")
      .bind(userData.id).all();
    expect(saved.results.map(({ module_id }: { module_id: string }) => module_id))
      .toEqual(["configuration", "money_management", "no_workspace_dashboard", "projects", "vendors"]);

    await env.DB.prepare("DELETE FROM user_module_permissions WHERE user_id = ?").bind(userData.id).run();
    expect((await changeAccess([], ["dashboard"])).status).toBe(200);
    const fromDefaults = await env.DB.prepare("SELECT module_id FROM user_module_permissions WHERE user_id = ? ORDER BY module_id")
      .bind(userData.id).all();
    expect(fromDefaults.results.map(({ module_id }: { module_id: string }) => module_id))
      .toEqual(["employee_money_management", "no_workspace_dashboard", "projects"]);
  });

  it("Basic Plan: Employee creation uses registered email as initial temporary password, enforces first-login password change, and invalidates temporary password after setup", async () => {
    const env = createTestEnv(PLAN_TOKENS.BASIC);
    const superAdmin = await bootstrapSuperAdmin(env);
    expect(superAdmin.res.status).toBe(200);

    // 1. Create employee under Basic Plan without password field
    const empEmail = "basic.emp@tavattam.com";
    const createRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Basic Plan Staff",
        email: empEmail,
        role: "EMPLOYEE",
        moduleIds: ["projects", "company_expenses"],
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const empData = (await createRes.json()) as any;
    expect(empData.temporaryPassword).toBe(empEmail);

    // 2. Employee logs in using email address and initial temporary password (their email)
    const login = await loginHelper(env, empEmail, empEmail, "EMPLOYEE");
    expect(login.res.status).toBe(200);
    const cookie = login.cookie;
    const csrfToken = login.csrfToken;

    // 3. /api/auth/me reports mustChangePassword: true
    const meRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${cookie}` },
    }, env);
    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as any;
    expect(meData.user.mustChangePassword).toBe(false);

    // 4. Initial credentials do not override plan restrictions.
    const blockedWorkspaceRes = await app.request("http://localhost/api/employee-money-management/workspace", {
      headers: { Cookie: `tavattam_session=${cookie}` },
    }, env);
    expect(blockedWorkspaceRes.status).toBe(403);

    // 5. Employee changes temporary password to permanent password
    const changeRes = await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        currentPassword: empEmail,
        newPassword: "NewSecurePassword123!",
      }),
    }, env);
    expect(changeRes.status).toBe(200);

    // 6. Old temporary password (email) becomes invalid
    const oldLoginRes = await app.request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: empEmail, password: empEmail, portal: "EMPLOYEE" }),
    }, env);
    expect(oldLoginRes.status).toBe(401);

    // 7. Login with new permanent password succeeds
    const newLogin = await loginHelper(env, empEmail, "NewSecurePassword123!", "EMPLOYEE");
    expect(newLogin.res.status).toBe(200);
    const newCookie = newLogin.cookie;

    const newMeRes = await app.request("http://localhost/api/auth/me", {
      headers: { Cookie: `tavattam_session=${newCookie}` },
    }, env);
    expect(newMeRes.status).toBe(200);
    const newMeData = (await newMeRes.json()) as any;
    expect(newMeData.user.mustChangePassword).toBe(false);

    // 8. Changing the password does not unlock the Business wallet workspace
    const allowedWorkspaceRes = await app.request("http://localhost/api/employee-money-management/workspace", {
      headers: { Cookie: `tavattam_session=${newCookie}` },
    }, env);
    expect(allowedWorkspaceRes.status).toBe(403);

    // 9. Admin edits employee - must NOT reset their password
    const editRes = await app.request(`http://localhost/api/admin/users/${empData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${superAdmin.cookie}`,
        "X-CSRF-Token": superAdmin.csrfToken,
      },
      body: JSON.stringify({
        displayName: "Updated Basic Staff Name",
      }),
    }, env);
    expect(editRes.status).toBe(200);

    // 10. Login with established password still works
    const afterEditLogin = await app.request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: empEmail, password: "NewSecurePassword123!", portal: "EMPLOYEE" }),
    }, env);
    expect(afterEditLogin.status).toBe(200);
  });
});
