import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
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
          s._bindings = values.map((v: any) =>
            typeof v === "boolean" ? (v ? 1 : 0) : v === undefined ? null : v,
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
    DOCUMENTS: {
      put: async () => {},
      get: async () => null,
      delete: async () => {},
    },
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

async function loginAdmin(env: any) {
  await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
  }, env), 201, "bootstrap");

  env.DB.raw.exec("UPDATE users SET must_change_password = 0 WHERE email = 'admin@local.test'");

  const res = await requestFixtureLogin(app, env, { identifier: "admin@local.test", password: "Admin-Bootstrap-2026!", portal: "ADMIN" });

  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json = await res.json() as { csrfToken: string };

  return { cookie, csrfToken: json.csrfToken };
}

async function createAndLoginUser(
  env: any,
  adminAuth: { cookie: string; csrfToken: string },
  role: string,
  email: string,
  departmentId?: string | null,
) {
  const endpoint = (role === "ADMIN" || role === "SUPER_ADMIN" || role === "CLIENT")
    ? "http://localhost/api/admin/users"
    : "http://localhost/api/admin/employees";

  const createRes = await app.request(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${adminAuth.cookie}`,
      "X-CSRF-Token": adminAuth.csrfToken,
    },
    body: JSON.stringify({
      fullName: `User ${role}`,
      email,
      role,
      designation: role,
      departmentId: departmentId ?? null,
      contactNumber: "9876543210",
      salary: "50000",
      salaryPaise: 5000000,
      joiningDate: "2026-01-01",
    }),
  }, env);

  const createBody = await createRes.json() as { temporaryPassword: string };
  const tempPassword = createBody.temporaryPassword;

  // Clear must_change_password
  env.DB.raw.exec(`UPDATE users SET must_change_password = 0 WHERE email = '${email}'`);

  const loginRes = await requestFixtureLogin(app, env, { identifier: email, password: tempPassword, portal: "EMPLOYEE" });

  const cookie = parseCookie(loginRes.headers.get("Set-Cookie"));
  const json = await loginRes.json() as { csrfToken: string; user?: any };
  const user = json.user || (env.DB.raw.prepare("SELECT id FROM users WHERE email = ?").get(email) as any);
  const employee = env.DB.raw.prepare("SELECT id FROM employees WHERE user_id = ?").get(user.id) as any;

  return { cookie, csrfToken: json.csrfToken, user, employeeId: employee?.id };
}

function createDirectProject(env: any, name = "Test Villa", createdBy?: string) {
  const projectId = crypto.randomUUID();
  const acctId = crypto.randomUUID();
  const creator = createdBy || (env.DB.raw.prepare("SELECT id FROM users LIMIT 1").get() as { id: string }).id;
  env.DB.raw.exec(`
    INSERT INTO projects (
      id, project_code, name, project_type, address,
      agreed_value_paise, status, expected_start_date, expected_completion_date, created_by
    ) VALUES (
      '${projectId}', 'PRJ-TEST', '${name}', 'Residential', '123 Test St',
      500000000, 'IN_PROGRESS', '2026-03-01', '2026-12-31', '${creator}'
    );
    INSERT INTO financial_accounts (
      id, project_id, holder_type, name, available_paise, reserved_paise
    ) VALUES (
      '${acctId}', '${projectId}', 'COMPANY', 'Company Project Account', 10000000, 0
    );
  `);
  return { id: projectId, accountId: acctId };
}

describe("Phase 3: Department-Based Expense Types", () => {
  it("1. Baseline seeded expense types exist and are mapped to departments", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    const res = await app.request("http://localhost/api/admin/expense-types", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);

    expect(res.status).toBe(200);
    const body = await res.json() as { items: any[] };
    expect(body.items.length).toBeGreaterThanOrEqual(9);

    const labour = body.items.find((t) => t.code === "LABOUR");
    expect(labour).toBeDefined();
    expect(labour.isActive).toBe(true);
    expect(labour.departments.some((d: any) => d.code === "CIVIL")).toBe(true);

    const archSupplies = body.items.find((t) => t.code === "ARCH_SUPPLIES");
    expect(archSupplies).toBeDefined();
    expect(archSupplies.departments.some((d: any) => d.code === "ARCH")).toBe(true);

    const rent = body.items.find((t) => t.code === "OFFICE_RENT");
    expect(rent).toBeDefined();
    expect(rent.departmentIds.length).toBe(0); // Global
  });

  it("2. Admin can create, edit, and deactivate/activate expense types", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Get departments
    const deptRes = await app.request("http://localhost/api/admin/departments", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const depts = (await deptRes.json() as { items: any[] }).items;
    const civilDept = depts.find((d) => d.code === "CIVIL");

    // 2a. Create expense type
    const createRes = await app.request("http://localhost/api/admin/expense-types", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        name: "Survey Equipment",
        code: "SURVEY_EQ",
        description: "Laser levels, total stations and GPS tools",
        departmentIds: [civilDept.id],
      }),
    }, env);

    expect(createRes.status).toBe(201);
    const created = await createRes.json() as any;
    expect(created.name).toBe("Survey Equipment");
    expect(created.code).toBe("SURVEY_EQ");

    // 2b. Conflict on duplicate name
    const dupRes = await app.request("http://localhost/api/admin/expense-types", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        name: "survey equipment",
        code: "SURVEY_EQ_2",
      }),
    }, env);
    expect(dupRes.status).toBe(409);

    // 2c. Update expense type
    const updateRes = await app.request(`http://localhost/api/admin/expense-types/${created.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        name: "Survey Tools & Instruments",
        description: "Updated description for surveying equipment",
      }),
    }, env);
    expect(updateRes.status).toBe(200);
    const updated = await updateRes.json() as any;
    expect(updated.name).toBe("Survey Tools & Instruments");

    // 2d. Deactivate expense type
    const deactivateRes = await app.request(`http://localhost/api/admin/expense-types/${created.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ isActive: false }),
    }, env);
    expect(deactivateRes.status).toBe(200);
    const deactivated = await deactivateRes.json() as any;
    expect(deactivated.isActive).toBe(false);

    // 2e. Reactivate expense type
    const reactivateRes = await app.request(`http://localhost/api/admin/expense-types/${created.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ isActive: true }),
    }, env);
    expect(reactivateRes.status).toBe(200);
    const reactivated = await reactivateRes.json() as any;
    expect(reactivated.isActive).toBe(true);
  });

  it("3. Non-admins cannot create or modify expense types", async () => {
    const env = createTestEnv();
    const adminAuth = await loginAdmin(env);
    const employee = await createAndLoginUser(env, adminAuth, "CIVIL_ENGINEER", "ce@local.test");

    const res = await app.request("http://localhost/api/admin/expense-types", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${employee.cookie}`,
        "X-CSRF-Token": employee.csrfToken,
      },
      body: JSON.stringify({
        name: "Hacked Expense Type",
        code: "HACKED",
      }),
    }, env);

    expect(res.status).toBe(403);
  });

  it("4. GET /api/expense-types strictly filters by employee department", async () => {
    const env = createTestEnv();
    const adminAuth = await loginAdmin(env);

    // Find Civil & Arch dept IDs
    const depts = (await (await app.request("http://localhost/api/admin/departments", {
      headers: { Cookie: `tavattam_session=${adminAuth.cookie}`, "X-CSRF-Token": adminAuth.csrfToken },
    }, env)).json() as any).items;
    const civilDept = depts.find((d: any) => d.code === "CIVIL");
    const archDept = depts.find((d: any) => d.code === "ARCH");

    // Create Civil employee and Arch employee
    const civilUser = await createAndLoginUser(env, adminAuth, "CIVIL_ENGINEER", "civil.eng@local.test", civilDept.id);
    const archUser = await createAndLoginUser(env, adminAuth, "SITE_SUPERVISOR", "arch.sup@local.test", archDept.id);

    // 4a. Admin sees all expense types
    const adminTypesRes = await app.request("http://localhost/api/expense-types", {
      headers: { Cookie: `tavattam_session=${adminAuth.cookie}`, "X-CSRF-Token": adminAuth.csrfToken },
    }, env);
    const adminTypes = (await adminTypesRes.json() as any).items;
    expect(adminTypes.some((t: any) => t.code === "LABOUR")).toBe(true);
    expect(adminTypes.some((t: any) => t.code === "ARCH_SUPPLIES")).toBe(true);
    expect(adminTypes.some((t: any) => t.code === "OFFICE_RENT")).toBe(true);

    // 4b. Civil employee sees Civil + Global, but NOT Architecture-only
    const civilTypesRes = await app.request("http://localhost/api/expense-types", {
      headers: { Cookie: `tavattam_session=${civilUser.cookie}`, "X-CSRF-Token": civilUser.csrfToken },
    }, env);
    const civilTypes = (await civilTypesRes.json() as any).items;
    expect(civilTypes.some((t: any) => t.code === "LABOUR")).toBe(true);
    expect(civilTypes.some((t: any) => t.code === "OFFICE_RENT")).toBe(true);
    expect(civilTypes.some((t: any) => t.code === "ARCH_SUPPLIES")).toBe(false);

    // 4c. Arch employee sees Arch + Global, but NOT Civil-only (Labour, Equipment Rental)
    const archTypesRes = await app.request("http://localhost/api/expense-types", {
      headers: { Cookie: `tavattam_session=${archUser.cookie}`, "X-CSRF-Token": archUser.csrfToken },
    }, env);
    const archTypes = (await archTypesRes.json() as any).items;
    expect(archTypes.some((t: any) => t.code === "ARCH_SUPPLIES")).toBe(true);
    expect(archTypes.some((t: any) => t.code === "OFFICE_RENT")).toBe(true);
    expect(archTypes.some((t: any) => t.code === "LABOUR")).toBe(false);
  });

  it("5. Backend blocks expense recording when expense type does not match employee department", async () => {
    const env = createTestEnv();
    const adminAuth = await loginAdmin(env);

    const depts = (await (await app.request("http://localhost/api/admin/departments", {
      headers: { Cookie: `tavattam_session=${adminAuth.cookie}`, "X-CSRF-Token": adminAuth.csrfToken },
    }, env)).json() as any).items;
    const civilDept = depts.find((d: any) => d.code === "CIVIL");
    const archDept = depts.find((d: any) => d.code === "ARCH");

    // Fetch expense types to get IDs
    const typesRes = await app.request("http://localhost/api/expense-types", {
      headers: { Cookie: `tavattam_session=${adminAuth.cookie}`, "X-CSRF-Token": adminAuth.csrfToken },
    }, env);
    const allTypes = (await typesRes.json() as any).items;
    const labourType = allTypes.find((t: any) => t.code === "LABOUR"); // Civil-only
    const archType = allTypes.find((t: any) => t.code === "ARCH_SUPPLIES"); // Arch-only
    const rentType = allTypes.find((t: any) => t.code === "OFFICE_RENT"); // Global

    // Create a project
    const proj = createDirectProject(env, "Test Villa Project");

    // Create an employee in Architecture department with CIVIL_ENGINEER role
    const archEmployee = await createAndLoginUser(env, adminAuth, "CIVIL_ENGINEER", "arch.ce@local.test", archDept.id);

    // Assign employee to project
    const adminId = (env.DB.raw.prepare("SELECT id FROM users WHERE email = 'admin@local.test'").get() as { id: string }).id;
    env.DB.raw.exec(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by) VALUES ('${crypto.randomUUID()}', '${proj.id}', '${archEmployee.employeeId}', 'CIVIL_ENGINEER', '${adminId}')`);

    // 5a. Arch employee attempting to record expense with Civil-only expense type is rejected with 403
    const failRes = await app.request(`http://localhost/api/projects/${proj.id}/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${archEmployee.cookie}`,
        "X-CSRF-Token": archEmployee.csrfToken,
      },
      body: JSON.stringify({
        expenseTypeId: labourType.id,
        category: "LABOUR",
        description: "Unauthorized labour charge",
        amountPaise: 100000,
        paymentStatus: "UNPAID",
        expenseDate: "2026-03-15",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);

    expect(failRes.status).toBe(403);
    const failJson = await failRes.json() as any;
    expect(failJson.error.code).toBe("EXPENSE_TYPE_DEPARTMENT_MISMATCH");

    // 5b. Arch employee recording expense with Arch-allowed expense type succeeds
    const successRes = await app.request(`http://localhost/api/projects/${proj.id}/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${archEmployee.cookie}`,
        "X-CSRF-Token": archEmployee.csrfToken,
      },
      body: JSON.stringify({
        expenseTypeId: archType.id,
        description: "Blueprint drafting supplies",
        amountPaise: 250000,
        paymentStatus: "UNPAID",
        expenseDate: "2026-03-15",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);

    expect(successRes.status).toBe(201);
    const successJson = await successRes.json() as any;
    expect(successJson.id).toBeDefined();

    // 5c. Arch employee recording expense with Global expense type succeeds
    const globalRes = await app.request(`http://localhost/api/projects/${proj.id}/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${archEmployee.cookie}`,
        "X-CSRF-Token": archEmployee.csrfToken,
      },
      body: JSON.stringify({
        expenseTypeId: rentType.id,
        description: "Site cabin rent",
        amountPaise: 500000,
        paymentStatus: "UNPAID",
        expenseDate: "2026-03-15",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);

    expect(globalRes.status).toBe(201);

    // 5d. Query project details to verify expenseTypeName is populated
    const projDetailRes = await app.request(`http://localhost/api/projects/${proj.id}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${adminAuth.cookie}`,
        "X-CSRF-Token": adminAuth.csrfToken,
      },
    }, env);
    expect(projDetailRes.status).toBe(200);
    const projDetail = await projDetailRes.json() as any;
    expect(projDetail.expenses.length).toBe(2);
    const recordedArchExpense = projDetail.expenses.find((e: any) => e.expenseTypeId === archType.id);
    expect(recordedArchExpense).toBeDefined();
    expect(recordedArchExpense.expenseTypeName).toBe("Architectural Supplies");
  });

  it("6. Rejects inactive expense types with 422", async () => {
    const env = createTestEnv();
    const adminAuth = await loginAdmin(env);

    // Create and deactivate an expense type
    const createRes = await app.request("http://localhost/api/admin/expense-types", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminAuth.cookie}`,
        "X-CSRF-Token": adminAuth.csrfToken,
      },
      body: JSON.stringify({
        name: "Temporary Obsolete Type",
        code: "OBSOLETE",
      }),
    }, env);
    const created = await createRes.json() as any;

    await app.request(`http://localhost/api/admin/expense-types/${created.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminAuth.cookie}`,
        "X-CSRF-Token": adminAuth.csrfToken,
      },
      body: JSON.stringify({ isActive: false }),
    }, env);

    // Create project
    const proj = createDirectProject(env, "Test Project 2");

    // Try to record with inactive expense type
    const inactiveRes = await app.request(`http://localhost/api/projects/${proj.id}/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminAuth.cookie}`,
        "X-CSRF-Token": adminAuth.csrfToken,
      },
      body: JSON.stringify({
        expenseTypeId: created.id,
        description: "Attempting inactive type",
        amountPaise: 100000,
        paymentStatus: "UNPAID",
        expenseDate: "2026-03-15",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);

    expect(inactiveRes.status).toBe(422);
    const inactiveJson = await inactiveRes.json() as any;
    expect(inactiveJson.error.code).toBe("EXPENSE_TYPE_INACTIVE");
  });

  it("7. Backward compatibility: legacy expense recording without expenseTypeId succeeds", async () => {
    const env = createTestEnv();
    const adminAuth = await loginAdmin(env);

    // Create project
    const proj = createDirectProject(env, "Legacy Compatibility Project");

    // Record legacy expense with only category
    const legacyRes = await app.request(`http://localhost/api/projects/${proj.id}/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminAuth.cookie}`,
        "X-CSRF-Token": adminAuth.csrfToken,
      },
      body: JSON.stringify({
        category: "MATERIAL",
        description: "Legacy bulk cement purchase",
        amountPaise: 800000,
        paymentStatus: "UNPAID",
        expenseDate: "2026-03-15",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);

    expect(legacyRes.status).toBe(201);
    const expRow = env.DB.raw.prepare("SELECT * FROM expenses WHERE project_id = ?").get(proj.id) as any;
    expect(expRow).toBeDefined();
    expect(expRow.category).toBe("MATERIAL");
    expect(expRow.expense_type_id).toBeDefined(); // Automatically resolved
  });

  it("8. Site operations expense enforcement checks employee department", async () => {
    const env = createTestEnv();
    const adminAuth = await loginAdmin(env);

    const depts = (await (await app.request("http://localhost/api/admin/departments", {
      headers: { Cookie: `tavattam_session=${adminAuth.cookie}`, "X-CSRF-Token": adminAuth.csrfToken },
    }, env)).json() as any).items;
    const archDept = depts.find((d: any) => d.code === "ARCH");
    const civilDept = depts.find((d: any) => d.code === "CIVIL");

    const typesRes = await app.request("http://localhost/api/expense-types", {
      headers: { Cookie: `tavattam_session=${adminAuth.cookie}`, "X-CSRF-Token": adminAuth.csrfToken },
    }, env);
    const allTypes = (await typesRes.json() as any).items;
    const labourType = allTypes.find((t: any) => t.code === "LABOUR"); // Civil-only
    const archType = allTypes.find((t: any) => t.code === "ARCH_SUPPLIES"); // Arch-only

    // Create a project
    const proj = createDirectProject(env, "Supervisor Site Project");

    // Create Site Supervisor in Architecture department
    const supUser = await createAndLoginUser(env, adminAuth, "SITE_SUPERVISOR", "arch.supervisor@local.test", archDept.id);

    // Assign supervisor to project
    const adminId = (env.DB.raw.prepare("SELECT id FROM users WHERE email = 'admin@local.test'").get() as { id: string }).id;
    env.DB.raw.exec(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('${crypto.randomUUID()}', '${proj.id}', '${supUser.employeeId}', 'SITE_SUPERVISOR', '${adminId}');
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES ('${crypto.randomUUID()}', '${proj.id}', 'EMPLOYEE', '${supUser.employeeId}', 'Supervisor Account', 5000000, 0);
    `);

    // 8a. Supervisor attempts to submit site expense with Civil-only expense type -> 403
    const formDataFail = new FormData();
    formDataFail.set("amountPaise", "100000");
    formDataFail.set("expenseTypeId", labourType.id);
    formDataFail.set("description", "Supervisor invalid labour charge");
    formDataFail.set("expenseDate", "2026-03-15");
    formDataFail.set("idempotencyKey", crypto.randomUUID());

    const supFailRes = await app.request(`http://localhost/api/site/expenses/${proj.id}`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${supUser.cookie}`,
        "X-CSRF-Token": supUser.csrfToken,
      },
      body: formDataFail,
    }, env);

    expect(supFailRes.status).toBe(403);
    const supFailJson = await supFailRes.json() as any;
    expect(supFailJson.error.code).toBe("EXPENSE_TYPE_DEPARTMENT_MISMATCH");

    // 8b. Supervisor submits site expense with matching department expense type -> 201
    const formDataSuccess = new FormData();
    formDataSuccess.set("amountPaise", "150000");
    formDataSuccess.set("expenseTypeId", archType.id);
    formDataSuccess.set("description", "Drafting prints and foam board");
    formDataSuccess.set("expenseDate", "2026-03-15");
    formDataSuccess.set("idempotencyKey", crypto.randomUUID());

    const supSuccessRes = await app.request(`http://localhost/api/site/expenses/${proj.id}`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${supUser.cookie}`,
        "X-CSRF-Token": supUser.csrfToken,
      },
      body: formDataSuccess,
    }, env);

    expect(supSuccessRes.status).toBe(201);

    // 8c. GET /api/site/expenses/:projectId returns expenseTypeName
    const siteExpensesRes = await app.request(`http://localhost/api/site/expenses/${proj.id}`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${supUser.cookie}`,
        "X-CSRF-Token": supUser.csrfToken,
      },
    }, env);

    expect(siteExpensesRes.status).toBe(200);
    const siteData = await siteExpensesRes.json() as any;
    expect(siteData.expenses.length).toBe(1);
    expect(siteData.expenses[0].expenseTypeId).toBe(archType.id);
    expect(siteData.expenses[0].expenseTypeName).toBe("Architectural Supplies");
  });

  it("9. Simplified Expense Type creation generates internal code automatically and is available globally", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Create with only name and optional description
    const res = await app.request("http://localhost/api/admin/expense-types", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        name: "Crane & Rigging Services",
        description: "Heavy lifting and crane operations",
      }),
    }, env);

    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.name).toBe("Crane & Rigging Services");
    expect(body.code).toBe("CRANE_RIGGING_SERVICES");
    expect(body.description).toBe("Heavy lifting and crane operations");
    expect(body.isActive).toBe(true);
    expect(body.departmentIds).toEqual([]);

    // Edit with only name and description (preserving auto-generated code)
    const editRes = await app.request(`http://localhost/api/admin/expense-types/${body.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        name: "Crane & Heavy Rigging Services",
        description: "Updated description",
      }),
    }, env);

    expect(editRes.status).toBe(200);
    const editBody = (await editRes.json()) as any;
    expect(editBody.name).toBe("Crane & Heavy Rigging Services");
    expect(editBody.code).toBe("CRANE_RIGGING_SERVICES");

    // Accessible in global /api/expense-types
    const listRes = await app.request("http://localhost/api/expense-types", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
    }, env);

    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as any;
    const found = listData.items.find((i: any) => i.id === body.id);
    expect(found).toBeDefined();
    expect(found.name).toBe("Crane & Heavy Rigging Services");
  });
});
