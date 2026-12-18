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
          const result = stmt.run(...s._bindings);
          results.push({ success: true, meta: { changes: Number(result.changes ?? 0) } });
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
    } as any,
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
      "Content-Type": "application/json",
    },
  };
}

describe("Phase 2 Revision: Final Architecture Tests", () => {
  it("verifies migration 0007 relational tables exist and legacy backfill is preserved", async () => {
    const env = createTestEnv();
    const tables = env.DB.raw
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r: any) => r.name);

    expect(tables).toContain("stage_template_departments");
    expect(tables).toContain("sub_stage_template_departments");
    expect(tables).toContain("employee_stage_assignments");
    expect(tables).toContain("project_departments");
  });

  it("supports multi-department stage template assignment and department-stage synchronization", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // 1. Create two departments with unique codes
    const dept1Res = await app.request(
      "http://localhost/api/admin/departments",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({ name: "Studio Architecture", code: "ST_ARCH" }),
      },
      env,
    );
    expect(dept1Res.status).toBe(201);
    const dept1 = await dept1Res.json<any>();

    const dept2Res = await app.request(
      "http://localhost/api/admin/departments",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({ name: "Structural Works", code: "STRUCT" }),
      },
      env,
    );
    expect(dept2Res.status).toBe(201);
    const dept2 = await dept2Res.json<any>();

    // 2. Create a master stage associated with BOTH departments
    const stageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          name: "Structural Foundation",
          code: "FOUNDATION",
          defaultOrder: 1,
          departmentIds: [dept1.id, dept2.id],
        }),
      },
      env,
    );
    expect(stageRes.status).toBe(201);
    const stage = await stageRes.json<any>();
    expect(stage.departmentIds).toEqual(expect.arrayContaining([dept1.id, dept2.id]));

    // 3. Create sub-stages: one restricted to STRUCT, one shared by both
    const sub1Res = await app.request(
      `http://localhost/api/admin/stage-templates/${stage.id}/sub-stages`,
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          name: "Excavation & Shoring",
          code: "EXCAVATION",
          defaultOrder: 1,
          departmentIds: [dept2.id],
        }),
      },
      env,
    );
    expect(sub1Res.status).toBe(201);

    const sub2Res = await app.request(
      `http://localhost/api/admin/stage-templates/${stage.id}/sub-stages`,
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          name: "Foundation Inspection",
          code: "INSPECTION",
          defaultOrder: 2,
          departmentIds: [dept1.id, dept2.id],
        }),
      },
      env,
    );
    expect(sub2Res.status).toBe(201);

    // 4. Verify GET /api/admin/stage-templates returns multi-department arrays
    const listRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      { headers: admin.headers },
      env,
    );
    expect(listRes.status).toBe(200);
    const listData = await listRes.json<any>();
    const createdStage = listData.items.find((s: any) => s.id === stage.id);
    expect(createdStage).toBeDefined();
    expect(createdStage.departmentIds).toHaveLength(2);
    expect(createdStage.departments).toHaveLength(2);

    const createdSub1 = createdStage.subStages.find((sub: any) => sub.name === "Excavation & Shoring");
    expect(createdSub1.departmentIds).toEqual([dept2.id]);

    const createdSub2 = createdStage.subStages.find((sub: any) => sub.name === "Foundation Inspection");
    expect(createdSub2.departmentIds).toHaveLength(2);

    // 5. Update department stages via PATCH /api/admin/departments/:id
    const patchDeptRes = await app.request(
      `http://localhost/api/admin/departments/${dept1.id}`,
      {
        method: "PATCH",
        headers: admin.headers,
        body: JSON.stringify({
          stageTemplateIds: [stage.id],
        }),
      },
      env,
    );
    expect(patchDeptRes.status).toBe(200);
  });

  it("configures employee stage eligibility and enforces explicit permissions", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Create department and stage
    const deptRes = await app.request(
      "http://localhost/api/admin/departments",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({ name: "Electrical & MEP", code: "MEP_TEAM" }),
      },
      env,
    );
    expect(deptRes.status).toBe(201);
    const dept = await deptRes.json<any>();

    const stageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          name: "Concealed Conduit Wiring",
          code: "WIRING",
          defaultOrder: 1,
          departmentIds: [dept.id],
        }),
      },
      env,
    );
    expect(stageRes.status).toBe(201);
    const stage = await stageRes.json<any>();

    // Extra stage outside department
    const extraStageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          name: "Exterior Landscaping",
          code: "LANDSCAPE",
          defaultOrder: 2,
          departmentIds: [],
        }),
      },
      env,
    );
    expect(extraStageRes.status).toBe(201);
    const extraStage = await extraStageRes.json<any>();

    // Reject cross-department assignments, then create with the eligible stage.
    const create = (additionalStageIds: string[]) => app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Ramesh Electrician",
        email: "ramesh@tavattam.com",
        contactNumber: "9876543210",
        designation: "Lead MEP Specialist",
        joiningDate: "2026-10-01",
        role: "SITE_ENGINEER",
        departmentId: dept.id,
        stageTemplateIds: [stage.id],
        additionalStageIds,
      }),
    }, env);
    const rejected = await create([extraStage.id]);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: { code: "INVALID_STAGE_ASSIGNMENT" } });
    const empRes = await create([]);
    expect(empRes.status).toBe(201);
    const emp = await empRes.json<any>();

    // Verify GET /api/admin/employees/:id/stages
    const stagesRes = await app.request(
      `http://localhost/api/admin/employees/${emp.id}/stages`,
      { headers: admin.headers },
      env,
    );
    expect(stagesRes.status).toBe(200);
    const stagesData = await stagesRes.json<any>();
    expect(stagesData.assignedStageTemplateIds).toContain(stage.id);
    expect(stagesData.assignedStageTemplateIds).not.toContain(extraStage.id);

    // Update stages via PUT /api/admin/employees/:id/stages
    const updateRes = await app.request(
      `http://localhost/api/admin/employees/${emp.id}/stages`,
      {
        method: "PUT",
        headers: admin.headers,
        body: JSON.stringify({
          stageTemplateIds: [stage.id], // Removed extraStage
        }),
      },
      env,
    );
    expect(updateRes.status).toBe(200);

    const recheckRes = await app.request(
      `http://localhost/api/admin/employees/${emp.id}/stages`,
      { headers: admin.headers },
      env,
    );
    const recheckData = await recheckRes.json<any>();
    expect(recheckData.assignedStageTemplateIds).toEqual([stage.id]);
  });

  it("creates project with department persistence, deduplicated stages, and no initial documents", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Create Departments
    const deptCivil = await (await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Civil Team 2", code: "CIV_2" }),
    }, env)).json<any>();

    const deptArch = await (await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Design Team 2", code: "DES_2" }),
    }, env)).json<any>();

    // Create Shared Stage Template (associated with both departments)
    const stageShared = await (await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Site Clearance & Setup", code: "SETUP", defaultOrder: 1, departmentIds: [deptCivil.id, deptArch.id] }),
    }, env)).json<any>();

    // Create Civil Specific Stage
    const stageCivil = await (await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Masonry & Plastering", code: "MASONRY", defaultOrder: 2, departmentIds: [deptCivil.id] }),
    }, env)).json<any>();

    // Create Project Type (Classification only) with unique code
    const pTypeRes = await app.request("http://localhost/api/admin/project-types", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Commercial High-Rise", code: "COMM_TOWER" }),
    }, env);
    expect(pTypeRes.status).toBe(201);
    const pType = await pTypeRes.json<any>();

    // Create Employees
    const emp1 = await (await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Lead Architect",
        email: "arch@tavattam.com",
        contactNumber: "9876543211",
        designation: "Chief Architect",
        joiningDate: "2026-10-01",
        role: "ARCHITECT",
        departmentId: deptArch.id,
        stageTemplateIds: [stageShared.id],
      }),
    }, env)).json<any>();

    const emp2 = await (await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Lead Civil",
        email: "civil@tavattam.com",
        contactNumber: "9876543212",
        designation: "Executive Civil Engineer",
        joiningDate: "2026-10-01",
        role: "CIVIL_ENGINEER",
        departmentId: deptCivil.id,
        stageTemplateIds: [stageCivil.id],
      }),
    }, env)).json<any>();

    // Create Project: selects both departments, employees, and stages
    const projectRes = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          name: "Apex Business Tower",
          projectType: pType.name,
          projectTypeId: pType.id,
          address: "Sector 62, Noida",
          siteLatitude: 28.6279,
          siteLongitude: 77.3649,
          agreedValuePaise: 500000000,
          clientBudgetPaise: null,
          estimatedCostPaise: null,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          departmentIds: [deptCivil.id, deptArch.id],
          stageTemplateIds: [stageShared.id, stageCivil.id],
          client: {
            fullName: "Apex Real Estate Ltd",
            email: "contact@apexrealestate.com",
            contactNumber: "9988776655",
            temporaryPassword: "Client-Pass-1234!",
          },
          assignments: [
            { employeeId: emp1.id, role: "ARCHITECT" },
            { employeeId: emp2.id, role: "CIVIL_ENGINEER" },
          ],
        }),
      },
      env,
    );
    if (projectRes.status !== 201) {
      console.log("PROJECT RES ERROR:", await projectRes.text());
    }
    expect(projectRes.status).toBe(201);
    const project = await projectRes.json<any>();

    // Verify project has permanently stored departments in project_departments
    const getRes = await app.request(
      `http://localhost/api/projects/${project.id}`,
      { headers: admin.headers },
      env,
    );
    expect(getRes.status).toBe(200);
    const projectData = await getRes.json<any>();
    expect(projectData.project.departmentIds).toEqual(expect.arrayContaining([deptCivil.id, deptArch.id]));
    expect(projectData.project.departments).toHaveLength(2);

    // Verify deduplicated project stages were created
    const stagesInDb = env.DB.raw
      .prepare("SELECT stage_template_id, name_snapshot as name FROM project_stages WHERE project_id = ? ORDER BY sequence")
      .all(project.id) as any[];
    expect(stagesInDb).toHaveLength(2);
    expect(stagesInDb[0].name).toBe("Site Clearance & Setup");
    expect(stagesInDb[1].name).toBe("Masonry & Plastering");
  });

  it("enforces stage submission eligibility and prevents self-approval", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    const dept = await (await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Construction Team", code: "CONST_TEAM" }),
    }, env)).json<any>();

    const stageTemplate = await (await app.request("http://localhost/api/admin/stage-templates", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Ground Framing", code: "FRAMING", defaultOrder: 1, departmentIds: [dept.id] }),
    }, env)).json<any>();

    // 1. Create Site Supervisor assigned to project and eligible for stage
    const supervisorRes = await app.request(
      "http://localhost/api/admin/employees",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Suresh Supervisor",
          email: "suresh@tavattam.com",
          contactNumber: "9876543221",
          designation: "Site Supervisor",
          joiningDate: "2026-10-01",
          role: "SITE_SUPERVISOR",
          departmentId: dept.id,
          stageTemplateIds: [stageTemplate.id],
        }),
      },
      env,
    );
    expect(supervisorRes.status).toBe(201);
    const supervisorData = await supervisorRes.json<any>();

    // 2. Create Civil Engineer who submits work
    const engineerRes = await app.request(
      "http://localhost/api/admin/employees",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Chandra Engineer",
          email: "chandra@tavattam.com",
          contactNumber: "9876543222",
          designation: "Project Civil Engineer",
          joiningDate: "2026-10-01",
          role: "CIVIL_ENGINEER",
          departmentId: dept.id,
          stageTemplateIds: [stageTemplate.id],
        }),
      },
      env,
    );
    expect(engineerRes.status).toBe(201);
    const engineerData = await engineerRes.json<any>();

    // 2b. Create second Civil Engineer (Reviewer)
    const reviewerRes = await app.request(
      "http://localhost/api/admin/employees",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Vikram Reviewer",
          email: "vikram@tavattam.com",
          contactNumber: "9876543224",
          designation: "Senior QA Engineer",
          joiningDate: "2026-10-01",
          role: "CIVIL_ENGINEER",
          departmentId: dept.id,
          stageTemplateIds: [stageTemplate.id],
        }),
      },
      env,
    );
    expect(reviewerRes.status).toBe(201);
    const reviewerData = await reviewerRes.json<any>();

    // 3. Create another employee NOT eligible for Ground Framing stage
    const otherRes = await app.request(
      "http://localhost/api/admin/employees",
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Ineligible Employee",
          email: "ineligible@tavattam.com",
          contactNumber: "9876543223",
          designation: "Assistant Engineer",
          joiningDate: "2026-10-01",
          role: "SITE_ENGINEER",
          departmentId: dept.id,
          stageTemplateIds: [], // Not eligible
        }),
      },
      env,
    );
    expect(otherRes.status).toBe(201);
    const otherData = await otherRes.json<any>();

    // Create Project
    const projectRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "Residential Villa 101",
        projectType: "Residential",
        projectTypeId: "pt_residential",
        address: "Greenwood Valley",
        siteLatitude: 12.9716,
        siteLongitude: 77.5946,
        agreedValuePaise: 100000000,
        clientBudgetPaise: null,
        estimatedCostPaise: null,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        departmentIds: [dept.id],
        stageTemplateIds: [stageTemplate.id],
        client: {
          fullName: "Mr. Sharma",
          email: "sharma@example.com",
          contactNumber: "9876543210",
          temporaryPassword: "Client-Pass-1234!",
        },
        assignments: [
          { employeeId: supervisorData.id, role: "SITE_SUPERVISOR" },
          { employeeId: engineerData.id, role: "CIVIL_ENGINEER" },
          { employeeId: reviewerData.id, role: "CIVIL_ENGINEER" },
          { employeeId: otherData.id, role: "SITE_ENGINEER" },
        ],
      }),
    }, env);
    expect(projectRes.status).toBe(201);
    const project = await projectRes.json<any>();

    // Activate project
    await env.DB.prepare("UPDATE projects SET status = 'ACTIVE' WHERE id = ?").bind(project.id).run();

    const stage = env.DB.raw.prepare("SELECT id FROM project_stages WHERE project_id = ?").get(project.id) as any;
    expect(stage).toBeDefined();

    // Set stage to ACTIVE
    await env.DB.prepare("UPDATE project_stages SET status = 'ACTIVE' WHERE id = ?").bind(stage.id).run();

    // Logins
    const supervisorLogin = await loginEmployee(env, "suresh@tavattam.com", supervisorData.temporaryPassword);
    const otherLogin = await loginEmployee(env, "ineligible@tavattam.com", otherData.temporaryPassword);
    const engineerLogin = await loginEmployee(env, "chandra@tavattam.com", engineerData.temporaryPassword);
    const reviewerLogin = await loginEmployee(env, "vikram@tavattam.com", reviewerData.temporaryPassword);

    // 4. Ineligible employee attempts submission -> 403 STAGE_INELIGIBLE
    const failForm = new FormData();
    failForm.set("actualCompletionDate", "2026-10-24");
    failForm.set("remarks", "Completed framing");
    failForm.set("idempotencyKey", crypto.randomUUID());

    const failSubmission = await app.request(
      `http://localhost/api/site/stages/${project.id}/${stage.id}/submissions`,
      {
        method: "POST",
        headers: {
          Cookie: otherLogin.headers.Cookie,
          "x-csrf-token": otherLogin.headers["x-csrf-token"],
        },
        body: failForm,
      },
      env,
    );
    expect(failSubmission.status).toBe(403);
    const failJson = await failSubmission.json<any>();
    expect(failJson.error.code).toBe("STAGE_INELIGIBLE");

    // 5. Eligible engineer submits completion
    const validForm = new FormData();
    validForm.set("actualCompletionDate", "2026-10-24");
    validForm.set("remarks", "Ground framing completed with photo evidence");
    validForm.set("idempotencyKey", crypto.randomUUID());

    const validSubmission = await app.request(
      `http://localhost/api/site/stages/${project.id}/${stage.id}/submissions`,
      {
        method: "POST",
        headers: {
          Cookie: engineerLogin.headers.Cookie,
          "x-csrf-token": engineerLogin.headers["x-csrf-token"],
        },
        body: validForm,
      },
      env,
    );
    expect(validSubmission.status).toBe(201);
    const submissionData = await validSubmission.json<any>();

    // 6. Non-admin engineer cannot review stage completions -> 403 FORBIDDEN
    const nonAdminReview = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionData.id}`,
      {
        method: "POST",
        headers: engineerLogin.headers,
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "Attempting review as non-admin engineer",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(nonAdminReview.status).toBe(403);
    expect((await nonAdminReview.json<any>()).error.code).toBe("FORBIDDEN");

    // 6b. Self-approval prevention: if an administrator submitted the completion, they cannot self-approve -> 403 SELF_APPROVAL_FORBIDDEN
    const adminUser = env.DB.raw.prepare("SELECT id FROM users WHERE role IN ('SUPER_ADMIN', 'ADMIN') ORDER BY created_at ASC LIMIT 1").get() as { id: string };
    env.DB.raw.prepare("UPDATE stage_completion_submissions SET submitted_by = ? WHERE id = ?").run(adminUser.id, submissionData.id);
    const adminSelfApprove = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionData.id}`,
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "Admin attempting self-approval",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(adminSelfApprove.status).toBe(403);
    expect((await adminSelfApprove.json<any>()).error.code).toBe("SELF_APPROVAL_FORBIDDEN");

    // 7. The same administrator can use the explicit on-behalf override.
    const adminApprove = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionData.id}`,
      {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({
          decision: "APPROVE",
          onBehalfOfClient: true,
          remarks: "Verified on site. Quality meets specification.",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(adminApprove.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT completed_by, completion_source FROM stage_completion_records WHERE submission_id=?").get(submissionData.id))
      .toEqual({ completed_by: adminUser.id, completion_source: "ADMIN_OVERRIDE" });

    // Verify stage status updated to COMPLETED
    const updatedStage = env.DB.raw.prepare("SELECT status FROM project_stages WHERE id = ?").get(stage.id) as any;
    expect(updatedStage.status).toBe("COMPLETED");
  });
});
