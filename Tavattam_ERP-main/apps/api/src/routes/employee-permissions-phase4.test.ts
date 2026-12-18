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

async function loginAdmin(env: any) {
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

  env.DB.raw.exec(
    "UPDATE users SET must_change_password = 0 WHERE email = 'admin@local.test'",
  );

  const res = await requestFixtureLogin(app, env, {
        identifier: "admin@local.test",
        password: "Admin-Bootstrap-2026!",
        portal: "ADMIN",
      });
  expect(res.status).toBe(200);
  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json = (await res.json()) as { csrfToken: string };
  return {
    headers: {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": json.csrfToken,
      "Content-Type": "application/json",
    },
  };
}

async function loginEmployee(env: any, email: string, pass: string) {
  env.DB.raw.exec(
    `UPDATE users SET must_change_password = 0 WHERE email = '${email}'`,
  );

  const res = await requestFixtureLogin(app, env, {
        identifier: email,
        password: pass,
        portal: "EMPLOYEE",
      });
  expect(res.status).toBe(200);
  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json = (await res.json()) as { csrfToken: string };
  return {
    headers: {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": json.csrfToken,
    },
    jsonHeaders: {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": json.csrfToken,
      "Content-Type": "application/json",
    },
  };
}

describe("Phase 4: Employee Management and Permissions", () => {
  it("1. Provisions employee with department, master stages, and sub-stages", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Create a department
    const deptRes = await app.request(
      "http://localhost/api/admin/departments",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          name: "Architecture Dept",
          code: "ARCH_DEPT",
          description: "Design and Planning",
        }),
      },
      env,
    );
    expect(deptRes.status).toBe(201);
    const dept = await deptRes.json<any>();

    // Create a stage template
    const stageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          name: "Concept Design",
          code: "ARCH_CD",
          defaultOrder: 1,
          departmentIds: [dept.id],
        }),
      },
      env,
    );
    expect(stageRes.status).toBe(201);
    const stage = await stageRes.json<any>();

    // Create a sub-stage
    const subStageRes = await app.request(
      `http://localhost/api/admin/stage-templates/${stage.id}/sub-stages`,
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          name: "Site Survey & Drafting",
          code: "SSD_01",
          defaultOrder: 1,
          departmentId: dept.id,
        }),
      },
      env,
    );
    expect(subStageRes.status).toBe(201);
    const subStage = await subStageRes.json<any>();

    // Create employee with stage and sub-stage
    const empRes = await app.request(
      "http://localhost/api/admin/employees",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Ananya Architect",
          email: "ananya@tavattam.com",
          contactNumber: "9876543299",
          designation: "Lead Architect",
          role: "ARCHITECT",
          joiningDate: "2026-10-01",
          departmentId: dept.id,
          stageTemplateIds: [stage.id],
          subStageTemplateIds: [subStage.id],
        }),
      },
      env,
    );
    expect(empRes.status).toBe(201);
    const emp = await empRes.json<any>();

    // Fetch employee stages
    const stagesRes = await app.request(
      `http://localhost/api/admin/employees/${emp.id}/stages`,
      {
        method: "GET",
        headers: admin.headers,
      },
      env,
    );
    expect(stagesRes.status).toBe(200);
    const stagesData = await stagesRes.json<any>();
    expect(stagesData.assignedStageTemplateIds).toContain(stage.id);
    expect(stagesData.assignedSubStageTemplateIds).toContain(subStage.id);
  });

  it("2. Rejects stage assignments outside the employee's active department", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Dept 1: Civil, Dept 2: Electrical
    const dept1Res = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Civil Engineering", code: "CIVIL_P4" }),
    }, env);
    const dept1 = await dept1Res.json<any>();

    const dept2Res = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Electrical Engineering", code: "ELEC_P4" }),
    }, env);
    const dept2 = await dept2Res.json<any>();

    // Stage 1 for Civil, Stage 2 for Electrical
    const stage1Res = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Foundation", code: "FND", defaultOrder: 1, departmentIds: [dept1.id] }),
    }, env);
    const stage1 = await stage1Res.json<any>();

    const stage2Res = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Concealed Wiring", code: "ELEC_WIRING", defaultOrder: 2, departmentIds: [dept2.id] }),
    }, env);
    const stage2 = await stage2Res.json<any>();

    // Create employee in Civil Dept
    const empRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Rahul Civil",
        email: "rahul@tavattam.com",
        contactNumber: "9876543291",
        designation: "Civil Engineer",
        role: "CIVIL_ENGINEER",
        joiningDate: "2026-10-01",
        departmentId: dept1.id,
        stageTemplateIds: [stage1.id],
      }),
    }, env);
    const emp = await empRes.json<any>();

    // Cross-department stage assignment is invalid unless the employee's
    // selected departments are updated first.
    const updateRes = await app.request(`http://localhost/api/admin/employees/${emp.id}/stages`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({
        stageTemplateIds: [stage1.id, stage2.id],
      }),
    }, env);
    expect(updateRes.status).toBe(400);
    expect((await updateRes.json() as any).error?.code).toBe("INVALID_STAGE_ASSIGNMENT");

    const checkRes = await app.request(`http://localhost/api/admin/employees/${emp.id}/stages`, {
      method: "GET",
      headers: admin.headers,
    }, env);
    const checkData = await checkRes.json<any>();
    expect(checkData.assignedStageTemplateIds).toContain(stage1.id);
    expect(checkData.assignedStageTemplateIds).not.toContain(stage2.id);
  });

  it("3. Enforces employee stage access restriction during completion submission", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Setup dept, stage, supervisor
    const deptRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "General Site Works", code: "GSW" }),
    }, env);
    const dept = await deptRes.json<any>();

    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Excavation", code: "EXC", defaultOrder: 1, departmentIds: [dept.id] }),
    }, env);
    const stageTemplate = await stageRes.json<any>();

    // Create eligible supervisor with stageTemplate assigned
    const supRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Kiran Supervisor",
        email: "kiran@tavattam.com",
        contactNumber: "9876543292",
        designation: "Site Supervisor",
        role: "SITE_SUPERVISOR",
        joiningDate: "2026-10-01",
        departmentId: dept.id,
        stageTemplateIds: [stageTemplate.id],
      }),
    }, env);
    const sup = await supRes.json<any>();

    // Create ineligible engineer without stageTemplate assigned
    const ineligRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Ineligible Sup",
        email: "inelig@tavattam.com",
        contactNumber: "9876543293",
        designation: "Assistant Engineer",
        role: "SITE_ENGINEER",
        joiningDate: "2026-10-01",
        departmentId: dept.id,
        stageTemplateIds: [],
      }),
    }, env);
    const inelig = await ineligRes.json<any>();

    // Create civil engineer
    const ceRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Arun Engineer",
        email: "arun@tavattam.com",
        contactNumber: "9876543294",
        designation: "Civil Engineer",
        role: "CIVIL_ENGINEER",
        joiningDate: "2026-10-01",
        departmentId: dept.id,
        stageTemplateIds: [stageTemplate.id],
      }),
    }, env);
    const ce = await ceRes.json<any>();

    // Create project
    const projRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "Phase 4 Test Villa",
        projectType: "Residential",
        projectTypeId: "pt_residential",
        address: "Site 44, Bengaluru",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        agreedValuePaise: 50000000,
        clientBudgetPaise: null,
        estimatedCostPaise: null,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        departmentIds: [dept.id],
        stageTemplateIds: [stageTemplate.id],
        client: {
          fullName: "Client 4",
          email: "client4@example.com",
          contactNumber: "9876543295",
          temporaryPassword: "Client-Pass-4444!",
        },
        assignments: [
          { employeeId: sup.id, role: "SITE_SUPERVISOR" },
          { employeeId: inelig.id, role: "SITE_ENGINEER" },
          { employeeId: ce.id, role: "CIVIL_ENGINEER" },
        ],
      }),
    }, env);
    expect(projRes.status).toBe(201);
    const proj = await projRes.json<any>();

    // Activate stage
    const dbStage = env.DB.raw.prepare("SELECT id FROM project_stages WHERE project_id = ?").get(proj.id) as any;
    env.DB.raw.prepare("UPDATE project_stages SET status = 'ACTIVE' WHERE id = ?").run(dbStage.id);
    env.DB.raw.prepare("UPDATE projects SET status = 'ACTIVE' WHERE id = ?").run(proj.id);

    // Ineligible supervisor attempt -> 403 STAGE_INELIGIBLE
    const ineligLogin = await loginEmployee(env, "inelig@tavattam.com", inelig.temporaryPassword);
    const failForm = new FormData();
    failForm.set("actualCompletionDate", "2026-10-26");
    failForm.set("remarks", "Attempted excavation completion");
    failForm.set("idempotencyKey", crypto.randomUUID());

    const failRes = await app.request(
      `http://localhost/api/site/stages/${proj.id}/${dbStage.id}/submissions`,
      {
        method: "POST",
        headers: ineligLogin.headers,
        body: failForm,
      },
      env,
    );
    expect(failRes.status).toBe(403);
    const failJson = await failRes.json<any>();
    expect(failJson.error.code).toBe("STAGE_INELIGIBLE");

    // Eligible supervisor attempt -> 201 Created
    const supLogin = await loginEmployee(env, "kiran@tavattam.com", sup.temporaryPassword);
    const validForm = new FormData();
    validForm.set("actualCompletionDate", "2026-10-26");
    validForm.set("remarks", "Excavation completed successfully with documentation");
    validForm.set("idempotencyKey", crypto.randomUUID());

    const successRes = await app.request(
      `http://localhost/api/site/stages/${proj.id}/${dbStage.id}/submissions`,
      {
        method: "POST",
        headers: supLogin.headers,
        body: validForm,
      },
      env,
    );
    expect(successRes.status).toBe(201);
  });

  it("4. Enforces department-based expense type permission during expense creation", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Dept 1: Civil, Dept 2: Architecture
    const civilDeptRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Civil Dept Exp", code: "CIV_EXP" }),
    }, env);
    const civilDept = await civilDeptRes.json<any>();

    const archDeptRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Arch Dept Exp", code: "ARCH_EXP" }),
    }, env);
    const archDept = await archDeptRes.json<any>();

    // Expense type restricted ONLY to Architecture
    const archExpenseTypeRes = await app.request("http://localhost/api/admin/expense-types", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "3D CAD Software Licensing",
        code: "CAD_LIC",
        departmentIds: [archDept.id],
      }),
    }, env);
    expect(archExpenseTypeRes.status).toBe(201);
    const archExpenseType = await archExpenseTypeRes.json<any>();

    // Create Civil employee
    const civilEmpRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Civil Worker",
        email: "civilworker@tavattam.com",
        contactNumber: "9876543297",
        designation: "Civil Engineer",
        role: "CIVIL_ENGINEER",
        joiningDate: "2026-10-01",
        departmentId: civilDept.id,
      }),
    }, env);
    const civilEmp = await civilEmpRes.json<any>();

    // Create stage & project
    const stageRes = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Site Prep", code: "SP", defaultOrder: 1, departmentIds: [civilDept.id] }),
    }, env);
    const st = await stageRes.json<any>();

    const projRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "Expense Restriction Project",
        projectType: "Commercial",
        projectTypeId: "pt_commercial",
        address: "Indiranagar, Bengaluru",
        siteLatitude: 12.9784,
        siteLongitude: 77.6408,
        agreedValuePaise: 10000000,
        clientBudgetPaise: null,
        estimatedCostPaise: null,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        departmentIds: [civilDept.id],
        stageTemplateIds: [st.id],
        client: {
          fullName: "Client Exp",
          email: "clientexp@example.com",
          contactNumber: "9876543298",
          temporaryPassword: "Client-Pass-Exp1!",
        },
        assignments: [{ employeeId: civilEmp.id, role: "CIVIL_ENGINEER" }],
      }),
    }, env);
    expect(projRes.status).toBe(201);
    const proj = await projRes.json<any>();
    env.DB.raw.prepare("UPDATE projects SET status = 'ACTIVE' WHERE id = ?").run(proj.id);

    // Civil worker attempts to submit project expense using Architecture-restricted expense type -> 403 EXPENSE_TYPE_DEPARTMENT_MISMATCH
    const civilLogin = await loginEmployee(env, "civilworker@tavattam.com", civilEmp.temporaryPassword);
    const expFailRes = await app.request(
      `http://localhost/api/projects/${proj.id}/expenses`,
      {
        method: "POST",
        headers: civilLogin.jsonHeaders,
        body: JSON.stringify({
          expenseTypeId: archExpenseType.id,
          amountPaise: 500000,
          description: "Unauthorized CAD software license attempt",
          payeeName: "Vendor Inc",
          expenseDate: "2026-10-26",
          paymentStatus: "UNPAID",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(expFailRes.status).toBe(403);
    const expFailJson = await expFailRes.json<any>();
    expect(expFailJson.error.code).toBe("EXPENSE_TYPE_DEPARTMENT_MISMATCH");
  });
});
