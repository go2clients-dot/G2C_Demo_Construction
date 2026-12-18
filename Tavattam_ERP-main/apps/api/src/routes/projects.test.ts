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

describe("Project Details View & Edit Functionality", () => {
  async function setupProjectFixture() {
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

    // Login bootstrap admin and set permanent password
    const bLogin = await loginHelper(
      env,
      "admin@local.test",
      "Admin-Bootstrap-2026!",
      "ADMIN",
    );
    await app.request(
      "http://localhost/api/auth/password",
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
    );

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
          name: "Framing Stage",
          description: "Structure and framing",
          defaultOrder: 1,
        }),
      },
      env,
    );
    const stage = (await stageRes.json()) as any;

    // Create an employee (PROJECT_MANAGER)
    const pmRes = await app.request(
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
          fullName: "Project Manager One",
          email: "pm1@local.test",
          role: "PROJECT_MANAGER",
          department: "Projects",
          contactNumber: "9876543211",
          designation: "Lead PM",
          joiningDate: "2026-10-12",
        }),
      },
      env,
    );
    const pmData = (await pmRes.json()) as any;

    // Create an unassigned employee
    const unassignedRes = await app.request(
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
          fullName: "Unassigned Engineer",
          email: "unassigned@local.test",
          role: "SITE_ENGINEER",
          department: "Field",
          contactNumber: "9876543299",
          designation: "Field Engineer",
          joiningDate: "2026-10-12",
        }),
      },
      env,
    );
    const unassignedData = (await unassignedRes.json()) as any;

    // Create a project
    const projectRes = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          name: "Green Villa Residence",
          description: "Eco-friendly 3-bedroom villa",
          projectType: "Residential Villa",
          projectTypeId: "pt_residential",
          address: "123 Palm Avenue, Kochi, Kerala",
          siteLatitude: 9.9312,
          siteLongitude: 76.2673,
          siteInformation: "Gated community, corner plot",
          clientRequirements: "Rainwater harvesting, solar ready",
          clientBudgetPaise: 800000000,
          estimatedCostPaise: 750000000,
          agreedValuePaise: 780000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          stageTemplateIds: [stage.id],
          assignments: [
            { employeeId: pmData.employeeId, role: "PROJECT_MANAGER" },
          ],
          client: {
            fullName: "Ramesh Sharma",
            email: "ramesh@client.local",
            contactNumber: "9876543210",
            temporaryPassword: "Client-Pass-1234!",
          },
        }),
      },
      env,
    );
    expect(projectRes.status).toBe(201);
    const project = (await projectRes.json()) as { id: string };

    return {
      env: env as any,
      admin,
      pmData,
      unassignedData,
      projectId: project.id,
    };
  }

  it("1. GET /api/projects/:id returns all project schema fields and client details", async () => {
    const { env, admin, projectId, pmData } = await setupProjectFixture();

    const res = await app.request(
      `http://localhost/api/projects/${projectId}`,
      {
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
        },
      },
      env,
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.project).toBeDefined();
    expect(data.project.id).toBe(projectId);
    expect(data.project.name).toBe("Green Villa Residence");
    expect(data.project.description).toBe("Eco-friendly 3-bedroom villa");
    expect(data.project.project_type).toBe("Residential Villa");
    expect(data.project.address).toBe("123 Palm Avenue, Kochi, Kerala");
    expect(data.project.site_information).toBe("Gated community, corner plot");
    expect(data.project.client_requirements).toBe(
      "Rainwater harvesting, solar ready",
    );
    expect(data.project.agreed_value_paise).toBe(780000000);
    expect(data.project.client_budget_paise).toBe(800000000);
    expect(data.project.estimated_cost_paise).toBe(750000000);
    expect(data.project.status).toBe("AWAITING_CLIENT_APPROVAL");
    expect(data.project.expected_start_date).toBe("2026-11-01");
    expect(data.project.expected_completion_date).toBe("2027-11-01");
    expect(data.project.client_name).toBe("Ramesh Sharma");
    expect(data.project.client_email).toBe("ramesh@client.local");
    expect(data.project.client_contact).toBe("9876543210");
    expect(data.project.project_code).toMatch(/^TAV-P-/);
    expect(data.project.created_at).toBeDefined();
    expect(data.project.updated_at).toBeDefined();

    // Verify assigned team contact information is returned
    expect(data.assignments).toBeDefined();
    expect(data.assignments.length).toBeGreaterThan(0);
    const assignedPm = data.assignments.find((a: any) => a.employeeId === pmData.employeeId);
    expect(assignedPm).toBeDefined();
    expect(assignedPm.contactNumber).toBeDefined();
    expect(assignedPm.email).toBeDefined();
  });

  it("2. PATCH /api/projects/:id updates project fields, updates timestamp, and creates audit log", async () => {
    const { env, admin, projectId } = await setupProjectFixture();

    const updatePayload = {
      name: "Green Villa Residence (Phase 1)",
      description: "Updated description for phase 1",
      projectType: "Luxury Villa",
      address: "123 Palm Avenue Ext, Kochi",
      siteInformation: "Updated site access via North gate",
      clientRequirements: "Added smart home automation",
      agreedValuePaise: 820000000,
      clientBudgetPaise: 850000000,
      estimatedCostPaise: 790000000,
      expectedStartDate: "2026-12-01",
      expectedCompletionDate: "2027-12-01",
      client: {
        fullName: "Ramesh Sharma Jr",
        contactNumber: "9876543299",
      },
    };

    const patchRes = await app.request(
      `http://localhost/api/projects/${projectId}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify(updatePayload),
      },
      env,
    );

    expect(patchRes.status).toBe(200);
    const patchData = (await patchRes.json()) as any;
    expect(patchData.id).toBe(projectId);
    expect(patchData.message).toBe("Project updated successfully");
    expect(patchData.project.name).toBe("Green Villa Residence (Phase 1)");
    expect(patchData.project.agreed_value_paise).toBe(820000000);
    expect(patchData.project.status).toBe("AWAITING_CLIENT_APPROVAL");
    expect(patchData.project.client_name).toBe("Ramesh Sharma Jr");
    expect(patchData.project.client_contact).toBe("9876543299");

    // Verify activity_logs audit record was written
    const logs = await env.DB.prepare(
      "SELECT * FROM activity_logs WHERE project_id = ? AND action_type = 'PROJECT_UPDATED'",
    )
      .bind(projectId)
      .all();
    expect(logs.results.length).toBe(1);
    const log = logs.results[0] as any;
    expect(log.action_type).toBe("PROJECT_UPDATED");
    expect(log.target_type).toBe("PROJECT");
    expect(log.target_id).toBe(projectId);

    // Verify project record in database was updated in-place without duplicating
    const count = (await env.DB.prepare("SELECT COUNT(*) AS total FROM projects")
      .first()) as { total: number } | null;
    expect(count?.total).toBe(1);

    // Verify project code and created_by were preserved
    const row = (await env.DB.prepare(
      "SELECT project_code, created_by, created_at, updated_at FROM projects WHERE id = ?",
    )
      .bind(projectId)
      .first()) as any;
    expect(row.project_code).toMatch(/^TAV-P-/);
    expect(row.created_by).toBeDefined();
    expect(row.created_at).toBeDefined();
  });

  it("reconciles project employee assignments without duplicates or financial data loss", async () => {
    const { env, admin, pmData, unassignedData, projectId } = await setupProjectFixture();
    const requestAsAdmin = (method: string, body?: unknown) =>
      app.request(
        `http://localhost/api/projects/${projectId}`,
        {
          method,
          headers: {
            ...(body ? { "Content-Type": "application/json" } : {}),
            Cookie: `tavattam_session=${admin.cookie}`,
            "X-CSRF-Token": admin.csrfToken,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        env,
      );

    const initialRes = await requestAsAdmin("GET");
    expect(initialRes.status).toBe(200);
    const initialDetail = (await initialRes.json()) as any;
    expect(initialDetail.assignments).toEqual([
      expect.objectContaining({
        employeeId: pmData.employeeId,
        role: "PROJECT_MANAGER",
      }),
    ]);

    const employeesRes = await app.request(
      `http://localhost/api/projects/${projectId}/assignable-employees`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(employeesRes.status).toBe(200);
    const employees = ((await employeesRes.json()) as any).items;
    expect(employees.map((employee: any) => employee.id)).toEqual(
      expect.arrayContaining([pmData.employeeId, unassignedData.employeeId]),
    );

    await env.DB.prepare(
      "UPDATE financial_accounts SET available_paise = 12345, reserved_paise = 678 WHERE project_id = ? AND holder_employee_id = ?",
    ).bind(projectId, pmData.employeeId).run();

    const assignments = [
      { employeeId: pmData.employeeId, role: "PROJECT_MANAGER" },
      { employeeId: unassignedData.employeeId, role: "SITE_ENGINEER" },
    ];
    const addRes = await requestAsAdmin("PATCH", { assignments });
    expect(addRes.status).toBe(200);

    const repeatRes = await requestAsAdmin("PATCH", { assignments });
    expect(repeatRes.status).toBe(200);
    const assignmentCount = (await env.DB.prepare(
      "SELECT COUNT(*) total FROM project_employee_assignments WHERE project_id = ?",
    ).bind(projectId).first()) as { total: number } | null;
    expect(Number(assignmentCount?.total)).toBe(2);

    const unrelatedEditRes = await requestAsAdmin("PATCH", {
      description: "Assignment-preserving edit",
    });
    expect(unrelatedEditRes.status).toBe(200);
    const activeAfterUnrelatedEdit = (await env.DB.prepare(
      "SELECT COUNT(*) total FROM project_employee_assignments WHERE project_id = ? AND removed_at IS NULL",
    ).bind(projectId).first()) as { total: number } | null;
    expect(Number(activeAfterUnrelatedEdit?.total)).toBe(2);

    const firstPmLogin = await loginHelper(
      env,
      "pm1@local.test",
      pmData.temporaryPassword,
      "EMPLOYEE",
    );
    await app.request(
      "http://localhost/api/auth/password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${firstPmLogin.cookie}`,
          "X-CSRF-Token": firstPmLogin.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: pmData.temporaryPassword,
          newPassword: "Project-Manager-2026!",
        }),
      },
      env,
    );
    const pm = await loginHelper(
      env,
      "pm1@local.test",
      "Project-Manager-2026!",
      "EMPLOYEE",
    );

    const removeRes = await requestAsAdmin("PATCH", {
      assignments: [
        { employeeId: unassignedData.employeeId, role: "SITE_ENGINEER" },
      ],
    });
    expect(removeRes.status).toBe(200);

    const reopenedRes = await requestAsAdmin("GET");
    const reopenedDetail = (await reopenedRes.json()) as any;
    expect(reopenedDetail.assignments).toEqual([
      expect.objectContaining({
        employeeId: unassignedData.employeeId,
        role: "SITE_ENGINEER",
      }),
    ]);
    const removedAssignment = (await env.DB.prepare(
      "SELECT removed_at removedAt FROM project_employee_assignments WHERE project_id = ? AND employee_id = ?",
    ).bind(projectId, pmData.employeeId).first()) as { removedAt: string | null } | null;
    expect(removedAssignment?.removedAt).not.toBeNull();

    const removedEmployeeAccess = await app.request(
      `http://localhost/api/projects/${projectId}`,
      { headers: { Cookie: `tavattam_session=${pm.cookie}` } },
      env,
    );
    expect(removedEmployeeAccess.status).toBe(404);

    const accounts = (await env.DB.prepare(
      "SELECT holder_employee_id holderEmployeeId, available_paise availablePaise, reserved_paise reservedPaise FROM financial_accounts WHERE project_id = ?",
    ).bind(projectId).all()) as { results: any[] };
    expect(accounts.results).toHaveLength(3);
    expect(accounts.results).toContainEqual(
      expect.objectContaining({
        holderEmployeeId: pmData.employeeId,
        availablePaise: 12345,
        reservedPaise: 678,
      }),
    );

    const reassignRes = await requestAsAdmin("PATCH", { assignments });
    expect(reassignRes.status).toBe(200);
    const rowsAfterReassign = (await env.DB.prepare(
      "SELECT COUNT(*) total FROM project_employee_assignments WHERE project_id = ?",
    ).bind(projectId).first()) as { total: number } | null;
    expect(Number(rowsAfterReassign?.total)).toBe(2);
  });

  it("3. PUT /api/projects/:id also works and supports partial updates", async () => {
    const { env, admin, projectId } = await setupProjectFixture();

    const putRes = await app.request(
      `http://localhost/api/projects/${projectId}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          name: "Villa via PUT",
        }),
      },
      env,
    );

    expect(putRes.status).toBe(200);
    const putData = (await putRes.json()) as any;
    expect(putData.project.name).toBe("Villa via PUT");
  });

  it("4. Prevents unassigned staff from viewing or editing the project", async () => {
    const { env, unassignedData, projectId } = await setupProjectFixture();

    // Set permanent password for unassigned employee and log in
    const firstLogin = await loginHelper(
      env,
      "unassigned@local.test",
      unassignedData.temporaryPassword,
      "EMPLOYEE",
    );
    await app.request(
      "http://localhost/api/auth/password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${firstLogin.cookie}`,
          "X-CSRF-Token": firstLogin.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: unassignedData.temporaryPassword,
          newPassword: "Unassigned-Pass-2026!",
        }),
      },
      env,
    );
    const unassignedUser = await loginHelper(
      env,
      "unassigned@local.test",
      "Unassigned-Pass-2026!",
      "EMPLOYEE",
    );

    // Attempt to view
    const viewRes = await app.request(
      `http://localhost/api/projects/${projectId}`,
      {
        headers: {
          Cookie: `tavattam_session=${unassignedUser.cookie}`,
        },
      },
      env,
    );
    expect(viewRes.status).toBe(404);

    // Attempt to edit
    const editRes = await app.request(
      `http://localhost/api/projects/${projectId}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${unassignedUser.cookie}`,
          "X-CSRF-Token": unassignedUser.csrfToken,
        },
        body: JSON.stringify({ name: "Malicious Edit Attempt" }),
      },
      env,
    );
    expect([403, 404].includes(editRes.status)).toBe(true);
  });

});

describe("Project Creation Robustness, Validation, and Client/Vendor Integration", () => {
  async function setupCreationFixture() {
    const env = createTestEnv();

    // Bootstrap initial admin
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");

    const bLogin = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!", "ADMIN");
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${bLogin.cookie}`, "X-CSRF-Token": bLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const admin = await loginHelper(env, "admin@local.test", "Admin-Permanent-2026!");

    // Create 2 departments
    const dept1Res = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ name: "Civil Architecture", code: "CIV" }),
    }, env);
    const dept1 = (await dept1Res.json()) as any;

    const dept2Res = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ name: "Electrical Works", code: "ELE" }),
    }, env);
    const dept2 = (await dept2Res.json()) as any;

    // Create 2 stage templates
    const stage1Res = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ name: "Foundation & Excavation", code: "STG-FND", defaultOrder: 1, departmentId: dept1.id }),
    }, env);
    const stage1 = (await stage1Res.json()) as any;

    const stage2Res = await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ name: "Structural Framing", code: "STG-STR", defaultOrder: 2, departmentId: dept2.id }),
    }, env);
    const stage2 = (await stage2Res.json()) as any;

    // Create 2 employees
    const emp1Res = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Rajesh Sharma",
        email: "rajesh.pm@local.test",
        contactNumber: "9111111111",
        designation: "Project Manager",
        role: "PROJECT_MANAGER",
        departmentId: dept1.id,
        joiningDate: "2026-10-10",
      }),
    }, env);
    expect(emp1Res.status).toBe(201);
    const emp1 = (await emp1Res.json()) as any;

    const emp2Res = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Suresh Patel",
        email: "suresh.eng@local.test",
        contactNumber: "9222222222",
        designation: "Site Supervisor",
        role: "SITE_SUPERVISOR",
        departmentId: dept2.id,
        joiningDate: "2026-10-10",
      }),
    }, env);
    expect(emp2Res.status).toBe(201);
    const emp2 = (await emp2Res.json()) as any;

    // Create a Vendor
    const adminUser = (await env.DB.prepare("SELECT id FROM users WHERE email = 'admin@local.test'").first()) as any;
    const vendorId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO vendors (id, name, vendor_type, description, is_active, created_by) VALUES (?, 'Apex Cement Supplies', 'MATERIAL_SUPPLIER', 'Supplier', 1, ?)"
    ).bind(vendorId, adminUser?.id).run();

    return { env, admin, dept1, dept2, stage1, stage2, emp1, emp2, vendorId };
  }

  it("allows authorized draft deletion without deleting submitted, active or completed projects", async () => {
    const { env, admin, emp1 } = await setupCreationFixture();
    const manager = await loginHelper(env, "rajesh.pm@local.test", emp1.temporaryPassword, "EMPLOYEE");
    expect(manager.status).toBe(200);

    const base = "http://localhost/api/projects";
    const headersFor = (session: typeof admin) => ({
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${session.cookie}`,
      "X-CSRF-Token": session.csrfToken,
    });
    const createDraft = async (session: typeof admin, name: string) => {
      const response = await app.request(`${base}/drafts`, {
        method: "POST", headers: headersFor(session), body: JSON.stringify({ formData: { name } }),
      }, env);
      expect(response.status).toBe(201);
      return (await response.json() as { id: string }).id;
    };
    const deleteDraft = (session: typeof admin, id: string) => app.request(`${base}/drafts/${id}`, {
      method: "DELETE", headers: headersFor(session),
    }, env);

    const adminDraft = await createDraft(admin, "Admin setup draft");
    const managerDraft = await createDraft(manager, "Employee setup draft");
    expect((await deleteDraft(manager, adminDraft)).status).toBe(404);
    expect((await deleteDraft(manager, managerDraft)).status).toBe(200);
    for (const query of ["", "?status=DRAFT"]) {
      const response = await app.request(`${base}${query}`, { headers: headersFor(admin) }, env);
      expect(response.status).toBe(200);
      const { items } = await response.json() as { items: { id: string; canDeleteDraft?: boolean }[] };
      expect(items.find((item) => item.id === adminDraft)?.canDeleteDraft).toBe(true);
      expect(items.some((item) => item.id === managerDraft)).toBe(false);
    }
    expect((await deleteDraft(admin, adminDraft)).status).toBe(200);
    expect((await deleteDraft(admin, adminDraft)).status).toBe(404);

    for (const status of ["AWAITING_CLIENT_APPROVAL", "ACTIVE", "COMPLETED"]) {
      const projectId = crypto.randomUUID();
      await env.DB.prepare(`
        INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by)
        SELECT ?, ?, 'Submitted Project', '', 'TEST', '', 0, ?, id FROM users WHERE email = 'admin@local.test'
      `).bind(projectId, `DRAFT-DELETE-${status}`, status).run();
      expect((await deleteDraft(admin, projectId)).status).toBe(404);
      expect(await env.DB.prepare("SELECT status FROM projects WHERE id = ?").bind(projectId).first())
        .toEqual({ status });
    }
  });

  it("1. Successfully creates project with new client, vendor, multiple departments, stages, and employees", async () => {
    const { env, admin, dept1, dept2, stage1, stage2, emp1, emp2, vendorId } = await setupCreationFixture();

    const createRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Emerald Heights Villa",
        projectType: "RESIDENTIAL",
        projectTypeId: "pt_residential",
        vendorId,
        address: "Plot 42, Palm Meadows, Bangalore",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        agreedValuePaise: 50000000,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        client: {
          fullName: "Anand Verma",
          email: "anand.verma@local.test",
          contactNumber: "9123456789",
          temporaryPassword: "anand.verma@local.test",
        },
        departmentIds: [dept1.id, dept2.id],
        stageTemplateIds: [stage1.id, stage2.id],
        assignments: [
          { employeeId: emp1.id, role: "PROJECT_MANAGER" },
          { employeeId: emp2.id, role: "SITE_SUPERVISOR" },
        ],
      }),
    }, env);

    expect(createRes.status).toBe(201);
    const createData = (await createRes.json()) as any;
    expect(createData.id).toBeDefined();

    // Verify project appears in list
    const listRes = await app.request("http://localhost/api/projects", {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as any;
    expect(listData.items.some((p: any) => p.id === createData.id)).toBe(true);

    // Verify project has financial company account
    const accounts = await env.DB.prepare("SELECT * FROM financial_accounts WHERE project_id = ?").bind(createData.id).all();
    expect(accounts.results.length).toBeGreaterThanOrEqual(1);

    // Verify new client user was created and can authenticate
    const clientLogin = await loginHelper(env, "anand.verma@local.test", "anand.verma@local.test", "CLIENT");
    expect(clientLogin.status).toBe(200);
  });

  it("2. Successfully creates second project with existing client without resetting password or duplicating user", async () => {
    const { env, admin, dept1, stage1, emp1, vendorId } = await setupCreationFixture();

    // Project 1
    const p1Res = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "First Client Project",
        projectType: "RESIDENTIAL",
        projectTypeId: "pt_residential",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        vendorId,
        address: "Site A, Bangalore",
        agreedValuePaise: 40000000,
        client: {
          fullName: "Multi-Project Client",
          email: "multi.client@local.test",
          contactNumber: "9123456780",
          temporaryPassword: "multi.client@local.test",
        },
        departmentIds: [dept1.id],
        stageTemplateIds: [stage1.id],
        assignments: [{ employeeId: emp1.id, role: "PROJECT_MANAGER" }],
      }),
    }, env);
    expect(p1Res.status).toBe(201);

    // Client logs in and changes password to permanent
    const cLogin = await loginHelper(env, "multi.client@local.test", "multi.client@local.test", "CLIENT");
    expect(cLogin.status).toBe(200);
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${cLogin.cookie}`, "X-CSRF-Token": cLogin.csrfToken },
      body: JSON.stringify({ currentPassword: "multi.client@local.test", newPassword: "PermanentClient2026!" }),
    }, env);

    // Check user count before Project 2
    const userCountBefore = ((await env.DB.prepare("SELECT COUNT(*) count FROM users WHERE LOWER(email) = 'multi.client@local.test'").first()) as any).count;
    expect(userCountBefore).toBe(1);

    // Project 2 with same client email
    const p2Res = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Second Client Project",
        projectType: "COMMERCIAL",
        projectTypeId: "pt_residential",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        address: "Site B, Bangalore",
        agreedValuePaise: 60000000,
        client: {
          fullName: "Multi-Project Client",
          email: "multi.client@local.test",
          contactNumber: "9123456780",
        },
        departmentIds: [dept1.id],
        stageTemplateIds: [stage1.id],
        assignments: [{ employeeId: emp1.id, role: "PROJECT_MANAGER" }],
      }),
    }, env);
    expect(p2Res.status).toBe(201);
    const p2Data = (await p2Res.json()) as any;
    expect(p2Data.id).toBeDefined();

    // Verify user count did NOT increase (no duplicate client/user created)
    const userCountAfter = ((await env.DB.prepare("SELECT COUNT(*) count FROM users WHERE LOWER(email) = 'multi.client@local.test'").first()) as any).count;
    expect(userCountAfter).toBe(1);

    // Verify permanent password still works (was NOT reset by second project creation)
    const cLoginAfter = await loginHelper(env, "multi.client@local.test", "PermanentClient2026!", "CLIENT");
    expect(cLoginAfter.status).toBe(200);
  });

  it("3. Successfully creates project without vendor (vendor is optional)", async () => {
    const { env, admin, dept1, stage1, emp1 } = await setupCreationFixture();

    const res = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Vendorless Project",
        projectType: "RESIDENTIAL",
        projectTypeId: "pt_residential",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        address: "Site C, Bangalore",
        agreedValuePaise: 30000000,
        client: {
          fullName: "Solo Client",
          email: "solo@local.test",
          contactNumber: "9123456781",
        },
        departmentIds: [dept1.id],
        stageTemplateIds: [stage1.id],
        assignments: [{ employeeId: emp1.id, role: "PROJECT_MANAGER" }],
      }),
    }, env);
    expect(res.status).toBe(201);
  });

  it("4. Rejects invalid vendor ID with 422 VENDOR_INVALID and leaves no partial records", async () => {
    const { env, admin, dept1, stage1, emp1 } = await setupCreationFixture();

    const badVendorId = crypto.randomUUID();
    const res = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Bad Vendor Project",
        projectType: "RESIDENTIAL",
        projectTypeId: "pt_residential",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        vendorId: badVendorId,
        address: "Site D, Bangalore",
        agreedValuePaise: 30000000,
        client: {
          fullName: "Ghost Client",
          email: "ghost@local.test",
          contactNumber: "9123456782",
        },
        departmentIds: [dept1.id],
        stageTemplateIds: [stage1.id],
        assignments: [{ employeeId: emp1.id, role: "PROJECT_MANAGER" }],
      }),
    }, env);

    expect(res.status).toBe(422);
    const json = (await res.json()) as any;
    expect(json.error.code).toBe("VENDOR_INVALID");

    // Verify no partial project or client record was created
    const projectCheck = await env.DB.prepare("SELECT * FROM projects WHERE name = 'Bad Vendor Project'").first();
    expect(projectCheck).toBeNull();
    const clientCheck = await env.DB.prepare("SELECT * FROM clients WHERE email = 'ghost@local.test'").first();
    expect(clientCheck).toBeNull();
  });

  it("5. Rejects duplicate submission within 2 minutes with 409 PROJECT_ALREADY_EXISTS", async () => {
    const { env, admin, dept1, stage1, emp1 } = await setupCreationFixture();

    const projectPayload = {
      name: "Duplicate Prevention Project",
      projectType: "RESIDENTIAL",
      projectTypeId: "pt_residential",
      address: "Site E, Bangalore",
      siteLatitude: 12.9716,
      siteLongitude: 77.5946,
      agreedValuePaise: 35000000,
      expectedStartDate: "2026-11-01",
      expectedCompletionDate: "2027-11-01",
      client: {
        fullName: "Dup Client",
        email: "dup@local.test",
        contactNumber: "9123456783",
      },
      departmentIds: [dept1.id],
      stageTemplateIds: [stage1.id],
      assignments: [{ employeeId: emp1.id, role: "PROJECT_MANAGER" }],
    };

    const firstRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify(projectPayload),
    }, env);
    expect(firstRes.status).toBe(201);

    const dupRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify(projectPayload),
    }, env);
    expect(dupRes.status).toBe(409);
    const dupJson = (await dupRes.json()) as any;
    expect(dupJson.error.code).toBe("PROJECT_ALREADY_EXISTS");
  });

  it("6. Backward compatibility: Project creation succeeds on database without vendor_id column", async () => {
    const { env, admin, dept1, stage1, emp1 } = await setupCreationFixture();

    // Drop vendor_id column to simulate pre-0013 migration database
    env.DB.raw.exec("DROP INDEX IF EXISTS projects_vendor_id_idx;");
    env.DB.raw.exec("ALTER TABLE projects DROP COLUMN vendor_id;");

    const res = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Legacy Schema Project",
        projectType: "RESIDENTIAL",
        projectTypeId: "pt_residential",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        address: "Site F, Bangalore",
        agreedValuePaise: 45000000,
        client: {
          fullName: "Legacy Client",
          email: "legacy@local.test",
          contactNumber: "9123456784",
        },
        departmentIds: [dept1.id],
        stageTemplateIds: [stage1.id],
        assignments: [{ employeeId: emp1.id, role: "PROJECT_MANAGER" }],
      }),
    }, env);

    expect(res.status).toBe(201);
    const data = (await res.json()) as any;
    expect(data.id).toBeDefined();

    // Verify detail endpoint also loads cleanly without vendor_id column
    const getRes = await app.request(`http://localhost/api/projects/${data.id}`, {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    expect(getRes.status).toBe(200);
  });
  it.each(["SUPER_ADMIN", "ADMIN"])("7. %s creator can approve with a reason and activate the first stage", async (role) => {
    const { env, admin, dept1, stage1, emp1 } = await setupCreationFixture();

    let approver = admin;
    let approverName = "Administrator";
    if (role === "ADMIN") {
      const regularResponse = await app.request("http://localhost/api/admin/users", {
        method: "POST", headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
        body: JSON.stringify({ fullName: "Project Creator Admin", email: "reviewer.admin7@local.test", role: "ADMIN", salaryPaise: 100000,
          password: "Reviewer-Admin-2026!", mustChangePassword: false }),
      }, env);
      expect(regularResponse.status).toBe(201);
      const regularAdmin = await loginHelper(env, "reviewer.admin7@local.test", "Reviewer-Admin-2026!", "ADMIN");
      expect(regularAdmin.status).toBe(200);
      approver = regularAdmin;
      approverName = "Project Creator Admin";
    }

    // 1. Create a project with status AWAITING_CLIENT_APPROVAL
    const createRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${approver.cookie}`, "X-CSRF-Token": approver.csrfToken },
      body: JSON.stringify({
        name: "Admin Approval Test Project",
        projectType: "RESIDENTIAL",
        projectTypeId: "pt_residential",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        address: "Site Admin Test, Bangalore",
        agreedValuePaise: 50000000,
        client: {
          fullName: "Admin Approval Client",
          email: "admin.client@local.test",
          contactNumber: "9123456799",
          temporaryPassword: "admin.client@local.test",
        },
        departmentIds: [dept1.id],
        stageTemplateIds: [stage1.id],
        assignments: [{ employeeId: emp1.id, role: "PROJECT_MANAGER" }],
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const projData = (await createRes.json()) as any;
    const projectId = projData.id;

    // Verify initial status is AWAITING_CLIENT_APPROVAL
    const detailBefore = await (await app.request(`http://localhost/api/projects/${projectId}`, {
      headers: { Cookie: `tavattam_session=${approver.cookie}` },
    }, env)).json() as any;
    expect(detailBefore.project.status).toBe("AWAITING_CLIENT_APPROVAL");

    // 2. Unauthorized attempt by an employee -> 403 Forbidden
    const empLogin = await loginHelper(env, "rajesh.pm@local.test", emp1.temporaryPassword, "EMPLOYEE");
    expect(empLogin.status).toBe(200);
    const empApproveRes = await app.request(`http://localhost/api/projects/${projectId}/approve-by-admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empLogin.cookie}`,
        "X-CSRF-Token": empLogin.csrfToken,
      },
      body: JSON.stringify({
        idempotencyKey: crypto.randomUUID(),
        reason: "Unauthorized employee attempt",
      }),
    }, env);
    expect(empApproveRes.status).toBe(403);

    // 3. Unauthorized attempt by a client -> 403 Forbidden
    const clientLogin = await loginHelper(env, "admin.client@local.test", "admin.client@local.test", "CLIENT");
    const clientApproveRes = await app.request(`http://localhost/api/projects/${projectId}/approve-by-admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${clientLogin.cookie}`,
        "X-CSRF-Token": clientLogin.csrfToken,
      },
      body: JSON.stringify({
        idempotencyKey: crypto.randomUUID(),
        reason: "Client attempting to use admin approval endpoint",
      }),
    }, env);
    expect(clientApproveRes.status).toBe(403);

    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${approver.cookie}`,
      "X-CSRF-Token": approver.csrfToken,
    };
    for (const endpoint of ["approve-by-admin", "admin-approve"]) {
      const noReason = await app.request(`http://localhost/api/projects/${projectId}/${endpoint}`, {
        method: "POST", headers: adminHeaders, body: JSON.stringify({ reason: "   " }),
      }, env);
      expect(noReason.status).toBe(422);
      expect(await noReason.json()).toMatchObject({ error: { code: "APPROVAL_REASON_REQUIRED" } });
    }
    expect(env.DB.raw.prepare("SELECT status FROM project_stages WHERE project_id=? AND sequence=1").get(projectId))
      .toMatchObject({ status: "LOCKED" });

    const creator = env.DB.raw.prepare("SELECT created_by FROM projects WHERE id=?").get(projectId) as { created_by: string };

    const overrideReason = "Client authorized the project start by phone";
    const adminApproveRes = await app.request(`http://localhost/api/projects/${projectId}/approve-by-admin`, {
      method: "POST", headers: adminHeaders,
      body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), reason: overrideReason }),
    }, env);
    expect(adminApproveRes.status).toBe(200);
    const approveJson = (await adminApproveRes.json()) as any;
    expect(approveJson.status).toBe("ACTIVE");

    // 5. Verify project status is now ACTIVE and approved_at is populated
    const detailAfter = await (await app.request(`http://localhost/api/projects/${projectId}`, {
      headers: { Cookie: `tavattam_session=${approver.cookie}` },
    }, env)).json() as any;
    expect(detailAfter.project.status).toBe("ACTIVE");
    expect(detailAfter.project.approvalStatus).toBe("APPROVED");
    const dbProj = env.DB.raw.prepare("SELECT approved_at FROM projects WHERE id = ?").get(projectId) as any;
    expect(dbProj.approved_at).toBeDefined();

    // 6. Verify Stage 1 and Sub-stage 1 are activated
    const stageOne = detailAfter.stages.find((s: any) => s.sequence === 1);
    expect(stageOne?.status).toBe("ACTIVE");
    const dbStage = env.DB.raw.prepare("SELECT status FROM project_stages WHERE project_id = ? AND sequence = 1").get(projectId) as any;
    expect(dbStage.status).toBe("ACTIVE");
    const dbSubStage = env.DB.raw.prepare("SELECT status FROM project_sub_stages WHERE project_stage_id = (SELECT id FROM project_stages WHERE project_id = ? AND sequence = 1) AND sequence = 1").get(projectId) as any;
    if (dbSubStage) {
      expect(dbSubStage.status).toBe("ACTIVE");
    }

    const log = env.DB.raw.prepare(
      "SELECT actor_id, notes, after_json, created_at FROM activity_logs WHERE project_id=? AND action_type='PROJECT_ACTIVATED'"
    ).get(projectId) as {actor_id:string;notes:string;after_json:string;created_at:string};
    expect(log).toMatchObject({actor_id:creator.created_by,notes:overrideReason,created_at:dbProj.approved_at});
    expect(JSON.parse(log.after_json)).toMatchObject({source:"ADMIN",status:"ACTIVE"});
    expect(env.DB.raw.prepare("SELECT activated_by,activation_source FROM project_activation_records WHERE project_id=?").get(projectId))
      .toMatchObject({activated_by:creator.created_by,activation_source:"ADMIN"});
    expect(detailAfter.activity).toEqual(expect.arrayContaining([
      expect.objectContaining({actionType:"PROJECT_ACTIVATED",actorRole:role,notes:overrideReason}),
    ]));
    const clientHistory = await app.request("http://localhost/api/projects/client-approvals", {
      headers: {Cookie: `tavattam_session=${clientLogin.cookie}`},
    }, env);
    expect(clientHistory.status).toBe(200);
    expect(await clientHistory.json()).toMatchObject({items:expect.arrayContaining([expect.objectContaining({
      projectId,approvalMethod:"ADMIN_ON_BEHALF_OF_CLIENT",approvalReason:overrideReason,
      approvalDate:dbProj.approved_at,approvedBy:approverName,
    })])});

    // 8. Attempt duplicate approval on already approved project -> 409 Conflict
    const dupApproveRes = await app.request(`http://localhost/api/projects/${projectId}/approve-by-admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${approver.cookie}`,
        "X-CSRF-Token": approver.csrfToken,
      },
      body: JSON.stringify({
        idempotencyKey: crypto.randomUUID(),
        reason: "Duplicate approval attempt",
      }),
    }, env);
    expect(dupApproveRes.status).toBe(409);

    // 9. Verify client portal can see the updated ACTIVE status
    const clientProjRes = await app.request(`http://localhost/api/projects/${projectId}`, {
      headers: { Cookie: `tavattam_session=${clientLogin.cookie}` },
    }, env);
    expect(clientProjRes.status).toBe(200);
    const clientProjData = (await clientProjRes.json()) as any;
    expect(clientProjData.project.status).toBe("ACTIVE");
  });

  it("returns stages on projects list with NOT_STARTED, IN_PROGRESS on task completion, and COMPLETED when finished", async () => {
    const { env, admin, dept1, stage1, stage2, emp1 } = await setupCreationFixture();

    const createRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Stage Status Verification Project",
        projectType: "RESIDENTIAL",
        projectTypeId: "pt_residential",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        address: "123 Stage Status Road",
        agreedValuePaise: 10000000,
        client: {
          fullName: "Stage Status Client",
          email: "stage.client@local.test",
          contactNumber: "9123456701",
          temporaryPassword: "password123!",
        },
        departmentIds: [dept1.id],
        stageTemplateIds: [stage1.id, stage2.id],
        assignments: [{ employeeId: emp1.id, role: "PROJECT_MANAGER" }],
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const projData = (await createRes.json()) as any;
    const projectId = projData.id;

    // 1. Fetch project list - initially both stages should be NOT_STARTED (Grey)
    const listRes1 = await app.request(`http://localhost/api/projects?q=Stage+Status+Verification`, {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    expect(listRes1.status).toBe(200);
    const listData1 = (await listRes1.json()) as any;
    const projectItem1 = listData1.items.find((p: any) => p.id === projectId);
    expect(projectItem1).toBeDefined();
    expect(projectItem1.stages).toBeDefined();
    expect(projectItem1.stages.length).toBe(2);
    expect(projectItem1.stages[0].status).toBe("NOT_STARTED");
    expect(projectItem1.stages[1].status).toBe("NOT_STARTED");

    const stage1Id = projectItem1.stages[0].id;
    const stage2Id = projectItem1.stages[1].id;

    // 2. Add and complete a task for stage 1 -> stage 1 must immediately become IN_PROGRESS (Orange)
    env.DB.raw.exec(`
      CREATE TABLE IF NOT EXISTS project_tasks (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL,
        project_stage_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
        completed_at TEXT
      );
      INSERT INTO project_tasks (id, project_id, project_stage_id, title, status, completed_at, created_by)
      VALUES ('task_1', '${projectId}', '${stage1Id}', 'Complete soil test', 'COMPLETED', CURRENT_TIMESTAMP, (SELECT id FROM users WHERE email='admin@local.test'));
    `);

    const listRes2 = await app.request(`http://localhost/api/projects?q=Stage+Status+Verification`, {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    const listData2 = (await listRes2.json()) as any;
    const projectItem2 = listData2.items.find((p: any) => p.id === projectId);
    expect(projectItem2.stages[0].status).toBe("IN_PROGRESS");
    expect(projectItem2.stages[1].status).toBe("NOT_STARTED");

    // 3. Officially completing stage 2 -> stage 2 must become COMPLETED (Green)
    env.DB.raw.exec(`
      UPDATE project_stages SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP WHERE id = '${stage2Id}';
    `);

    const listRes3 = await app.request(`http://localhost/api/projects?q=Stage+Status+Verification`, {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    const listData3 = (await listRes3.json()) as any;
    const projectItem3 = listData3.items.find((p: any) => p.id === projectId);
    expect(projectItem3.stages[0].status).toBe("IN_PROGRESS");
    expect(projectItem3.stages[1].status).toBe("COMPLETED");
  });

  it("enforces complete project authorization, stage completion validation, and status transition", async () => {
    const { env, admin, dept1, stage1, stage2, emp1 } = await setupCreationFixture();

    const createRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({
        name: "Project Completion Workflow Project",
        projectType: "RESIDENTIAL",
        projectTypeId: "pt_residential",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        address: "789 Completion Way",
        agreedValuePaise: 15000000,
        client: {
          fullName: "Completion Test Client",
          email: "complete.client@local.test",
          contactNumber: "9123456799",
          temporaryPassword: "password123!",
        },
        departmentIds: [dept1.id],
        stageTemplateIds: [stage1.id, stage2.id],
        assignments: [{ employeeId: emp1.id, role: "PROJECT_MANAGER" }],
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const { id: projectId } = (await createRes.json()) as any;

    // 1. Unauthorized attempt by an employee -> 403 Forbidden
    const empLogin = await loginHelper(env, "rajesh.pm@local.test", emp1.temporaryPassword, "EMPLOYEE");
    const empCompleteRes = await app.request(`http://localhost/api/projects/${projectId}/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empLogin.cookie}`,
        "X-CSRF-Token": empLogin.csrfToken,
      },
    }, env);
    expect(empCompleteRes.status).toBe(403);

    // 2. Project is in AWAITING_CLIENT_APPROVAL -> 400 Bad Request
    const adminPrematureRes = await app.request(`http://localhost/api/projects/${projectId}/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
    }, env);
    expect(adminPrematureRes.status).toBe(400);

    // 3. Independent Reviewer Admin performs internal approval and activates project -> ACTIVE
    await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
      body: JSON.stringify({ fullName: "Reviewer Admin", email: "reviewer.admin9@local.test", role: "ADMIN", salaryPaise: 100000, password: "Reviewer-Admin-2026!", mustChangePassword: false }),
    }, env);
    const reviewerAdmin = await loginHelper(env, "reviewer.admin9@local.test", "Reviewer-Admin-2026!", "ADMIN");
    const activateRes = await app.request(`http://localhost/api/projects/${projectId}/approve-by-admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${reviewerAdmin.cookie}`,
        "X-CSRF-Token": reviewerAdmin.csrfToken,
      },
      body: JSON.stringify({ reason: "Admin approval" }),
    }, env);
    expect(activateRes.status).toBe(200);

    // 4. Incomplete stages -> 400 STAGES_INCOMPLETE
    const incompleteRes = await app.request(`http://localhost/api/projects/${projectId}/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
    }, env);
    expect(incompleteRes.status).toBe(400);
    const incompleteJson = await incompleteRes.json() as any;
    expect(incompleteJson.error.message).toContain("Complete all 2 stages");

    // 5. Complete all stages in DB
    env.DB.raw.exec(`
      UPDATE project_stages SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP WHERE project_id = '${projectId}';
    `);

    // 6. Authorized Admin completes project -> 200 OK
    const completeRes = await app.request(`http://localhost/api/projects/${projectId}/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({ reason: "All work verified and finalized" }),
    }, env);
    expect(completeRes.status).toBe(200);
    const completeJson = await completeRes.json() as any;
    expect(completeJson.status).toBe("COMPLETED");

    // 7. Verify project in DB has status='COMPLETED' and completed_at is populated
    const checkDb = env.DB.raw.prepare("SELECT status, completed_at FROM projects WHERE id = ?").get(projectId) as any;
    expect(checkDb.status).toBe("COMPLETED");
    expect(checkDb.completed_at).toBeDefined();

    // 8. Verify activity log recorded PROJECT_COMPLETED
    const log = env.DB.raw.prepare("SELECT action_type FROM activity_logs WHERE project_id = ? AND action_type = 'PROJECT_COMPLETED'").get(projectId) as any;
    expect(log).toBeDefined();
    expect(log.action_type).toBe("PROJECT_COMPLETED");

    // 9. Duplicate completion request is handled safely
    const dupRes = await app.request(`http://localhost/api/projects/${projectId}/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
    }, env);
    expect(dupRes.status).toBe(200);
  });

  it("deletes an isolated non-financial project and its project vault accounts without touching the client", async () => {
    const env = createTestEnv();
    await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
    }, env), 201, "bootstrap");
    const bootstrap = await loginHelper(env, "admin@local.test", "Admin-Bootstrap-2026!", "ADMIN");
    await app.request("http://localhost/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${bootstrap.cookie}`, "X-CSRF-Token": bootstrap.csrfToken },
      body: JSON.stringify({ currentPassword: "Admin-Bootstrap-2026!", newPassword: "Admin-Permanent-2026!" }),
    }, env);
    const admin = await loginHelper(env, "admin@local.test", "Admin-Permanent-2026!", "ADMIN");
    const createdBy = (env.DB.raw.prepare("SELECT id FROM users WHERE email = ?").get("admin@local.test") as { id: string }).id;
    const projectId = crypto.randomUUID();
    const clientId = crypto.randomUUID();
    env.DB.raw.exec(`
      INSERT INTO clients (id, client_code, full_name, email, contact_number)
      VALUES ('${clientId}', 'CLI-DELETE-TEST', 'Deletion Test Client', 'delete-test-client@example.com', '9000000000');
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('${projectId}', 'TST-DELETE-001', 'Isolated Deletion Test', '', 'TEST', '', 0, 'DRAFT', '${createdBy}');
      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES ('${projectId}', '${clientId}', 1);
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES ('${crypto.randomUUID()}', '${projectId}', 'COMPANY', NULL, 'Test company account', 0, 0);
    `);
    const before = env.DB.raw.prepare(
      "SELECT client_id FROM project_clients WHERE project_id = ? LIMIT 1",
    ).get(projectId) as { client_id: string };

    const deleteRes = await app.request(`http://localhost/api/projects/${projectId}`, {
      method: "DELETE",
      headers: {
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
    }, env);

    expect(deleteRes.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId)).toBeUndefined();
    expect(env.DB.raw.prepare("SELECT 1 FROM financial_accounts WHERE project_id = ?").get(projectId)).toBeUndefined();
    expect(env.DB.raw.prepare("SELECT 1 FROM clients WHERE id = ?").get(before.client_id)).toBeDefined();
  });
});
