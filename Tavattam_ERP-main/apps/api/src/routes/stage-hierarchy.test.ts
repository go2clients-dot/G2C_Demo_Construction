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
    "0050_client_portal_permissions.sql",
    "0051_dynamic_project_approval.sql",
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
        async run(): Promise<{ success: boolean; meta: { changes: number } }> {
          const stmt = db.prepare(this._query);
          const info = stmt.run(...this._bindings);
          return { success: true, meta: { changes: Number(info.changes) } };
        },
      };
    },
    async batch(statements: any[]) {
      db.exec("BEGIN TRANSACTION;");
      try {
        const results = [];
        for (const s of statements) {
          const stmt = db.prepare(s._query);
          const info = stmt.run(...s._bindings);
          results.push({ success: true, meta: { changes: Number(info.changes) } });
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
  return { cookie, csrfToken: json.csrfToken };
}

async function createPmEmployee(env: any, adminHeaders: any) {
  const pmRes = await app.request(
    "http://localhost/api/admin/users",
    {
      method: "POST",
      headers: adminHeaders,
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
  expect(pmRes.status).toBe(201);
  return await pmRes.json<any>();
}


async function internalApproveProject(env: any, superAdminHeaders: Record<string, string>, projectId: string) {
  const email = `reviewer.${crypto.randomUUID().slice(0, 8)}@local.test`;
  await app.request("http://localhost/api/admin/users", {
    method: "POST",
    headers: superAdminHeaders,
    body: JSON.stringify({
      fullName: "Internal Reviewer",
      email,
      role: "ADMIN",
      password: "Reviewer-Admin-2026!",
      mustChangePassword: false,
    }),
  }, env);
  const loginRes = await requestFixtureLogin(app, env, { identifier: email, password: "Reviewer-Admin-2026!", portal: "ADMIN" });
  const revCookie = parseCookie(loginRes.headers.get("Set-Cookie"));
  const revCsrf = ((await loginRes.json()) as any).csrfToken;
  const res = await app.request(`http://localhost/api/projects/${projectId}/admin-approve`, {
    method: "POST",
    headers: { Cookie: `tavattam_session=${revCookie}`, "X-CSRF-Token": revCsrf, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "Internal review approved", idempotencyKey: crypto.randomUUID() }),
  }, env);
  expect(res.status).toBe(200);
}

async function loginClient(env: any, email: string, password: string) {
  env.DB.raw.exec(`UPDATE users SET must_change_password = 0 WHERE email = '${email}'`);
  env.DB.raw.prepare(`UPDATE client_portal_permissions SET enabled = 1
    WHERE client_id = (SELECT c.id FROM clients c JOIN users u ON u.id = c.user_id WHERE u.email = ?)
      AND permission_key = 'project_approval'`).run(email);
  const res = await requestFixtureLogin(app, env, {
        identifier: email,
        password,
        portal: "CLIENT",
      });
  expect(res.status).toBe(200);
  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json = (await res.json()) as { csrfToken: string };
  return { cookie, csrfToken: json.csrfToken };
}

describe("Phase 2: Master Stages, Sub-Stages & Project Types", () => {
  it("1. Admin can perform full CRUD, reordering, and status toggle on Master Stages and Sub-Stages", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = {
      Cookie: `tavattam_session=${cookie}`,
      "X-CSRF-Token": csrfToken,
      "Content-Type": "application/json",
    };

    // Get an existing department id to associate
    const depts = env.DB.raw.prepare("SELECT id FROM departments LIMIT 1").get() as any;
    expect(depts?.id).toBeDefined();

    // 1a. Create a new master stage with department
    const createStageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Structural Framing",
          code: "STRUCT_FRAME",
          description: "Erecting primary structural frame",
          defaultOrder: 1,
          departmentId: depts.id,
        }),
      },
      env,
    );
    expect(createStageRes.status).toBe(201);
    const createdStage = await createStageRes.json<any>();
    expect(createdStage.id).toBeDefined();
    expect(createdStage.name).toBe("Structural Framing");
    expect(createdStage.departmentId).toBe(depts.id);
    expect(createdStage.subStages).toEqual([]);

    // 1b. List existing stage templates and check structure
    const listRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      { headers },
      env,
    );
    expect(listRes.status).toBe(200);
    const listData = await listRes.json<any>();
    expect(Array.isArray(listData.items)).toBe(true);
    expect(listData.items.length).toBeGreaterThanOrEqual(1);
    expect(listData.items[0]).toHaveProperty("subStages");

    // 1c. Create sub-stages under the master stage
    const createSub1Res = await app.request(
      `http://localhost/api/admin/stage-templates/${createdStage.id}/sub-stages`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Column Reinforcement",
          code: "COL_REINF",
          description: "Steel bar placement and tie-offs",
          defaultOrder: 1,
          departmentId: depts.id,
        }),
      },
      env,
    );
    expect(createSub1Res.status).toBe(201);
    const sub1 = await createSub1Res.json<any>();
    expect(sub1.id).toBeDefined();
    expect(sub1.masterStageId).toBe(createdStage.id);
    expect(sub1.name).toBe("Column Reinforcement");
    expect(sub1.defaultOrder).toBe(1);

    const createSub2Res = await app.request(
      `http://localhost/api/admin/stage-templates/${createdStage.id}/sub-stages`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Slab Concreting",
          code: "SLAB_CONC",
          description: "Concrete pour and curing",
          defaultOrder: 2,
        }),
      },
      env,
    );
    expect(createSub2Res.status).toBe(201);
    const sub2 = await createSub2Res.json<any>();
    expect(sub2.id).toBeDefined();

    // 1d. Update sub-stage
    const patchSubRes = await app.request(
      `http://localhost/api/admin/sub-stage-templates/${sub1.id}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          name: "Column Reinforcement & Shuttering",
        }),
      },
      env,
    );
    expect(patchSubRes.status).toBe(200);
    const updatedSub = await patchSubRes.json<any>();
    expect(updatedSub.name).toBe("Column Reinforcement & Shuttering");

    // 1e. Reorder sub-stages
    const reorderSubRes = await app.request(
      `http://localhost/api/admin/stage-templates/${createdStage.id}/sub-stages/reorder`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({
          items: [
            { id: sub2.id, defaultOrder: 1 },
            { id: sub1.id, defaultOrder: 2 },
          ],
        }),
      },
      env,
    );
    expect(reorderSubRes.status).toBe(200);

    // 1f. Toggle sub-stage status
    const statusSubRes = await app.request(
      `http://localhost/api/admin/sub-stage-templates/${sub2.id}/status`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ isActive: false }),
      },
      env,
    );
    expect(statusSubRes.status).toBe(200);
    const toggledSub = await statusSubRes.json<any>();
    expect(toggledSub.isActive).toBe(false);

    // 1g. Reorder master stages
    const reorderMasterRes = await app.request(
      "http://localhost/api/admin/stage-templates/reorder",
      {
        method: "PUT",
        headers,
        body: JSON.stringify({
          items: [{ id: createdStage.id, defaultOrder: 1 }],
        }),
      },
      env,
    );
    expect(reorderMasterRes.status).toBe(200);

    // 1h. Toggle master stage status
    const statusMasterRes = await app.request(
      `http://localhost/api/admin/stage-templates/${createdStage.id}/status`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ isActive: false }),
      },
      env,
    );
    expect(statusMasterRes.status).toBe(200);
    const toggledMaster = await statusMasterRes.json<any>();
    expect(toggledMaster.isActive).toBe(false);
  });

  it("2. Admin can create and manage Project Types with associated Stage Templates", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = {
      Cookie: `tavattam_session=${cookie}`,
      "X-CSRF-Token": csrfToken,
      "Content-Type": "application/json",
    };

    // 2a. List existing backfilled project types
    const listRes = await app.request(
      "http://localhost/api/admin/project-types",
      { headers },
      env,
    );
    expect(listRes.status).toBe(200);
    const listData = await listRes.json<any>();
    expect(listData.items.length).toBeGreaterThanOrEqual(4);
    const residential = listData.items.find((pt: any) => pt.code === "RESIDENTIAL");
    expect(residential).toBeDefined();
    expect(Array.isArray(residential.stageTemplateIds)).toBe(true);

    // 2b. Public/Project user list endpoint
    const typesRes = await app.request("http://localhost/api/projects/types", { headers }, env);
    expect(typesRes.status).toBe(200);
    const typesData = await typesRes.json<any>();
    expect(typesData.items.length).toBeGreaterThanOrEqual(4);

    // Create a stage template to link
    const stageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Industrial Foundation",
          code: "IND_FOUNDATION",
          defaultOrder: 1,
        }),
      },
      env,
    );
    const stage = await stageRes.json<any>();

    // 2c. Create a new custom Project Type
    const createRes = await app.request(
      "http://localhost/api/admin/project-types",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Industrial Warehouse",
          code: "INDUSTRIAL_WAREHOUSE",
          description: "Heavy duty industrial fabrication and storage",
          stageTemplateIds: [stage.id],
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json<any>();
    expect(created.id).toBeDefined();
    expect(created.name).toBe("Industrial Warehouse");
    expect(created.stageTemplateIds).toEqual([stage.id]);

    // 2d. Update Project Type
    const patchRes = await app.request(
      `http://localhost/api/admin/project-types/${created.id}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          name: "Industrial Logistics Hub",
          stageTemplateIds: [stage.id],
        }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    const updated = await patchRes.json<any>();
    expect(updated.name).toBe("Industrial Logistics Hub");
    expect(updated.stageTemplateIds).toEqual([stage.id]);

    // 2e. Toggle Project Type status
    const statusRes = await app.request(
      `http://localhost/api/admin/project-types/${created.id}/status`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ isActive: false }),
      },
      env,
    );
    expect(statusRes.status).toBe(200);
    const toggled = await statusRes.json<any>();
    expect(toggled.isActive).toBe(false);

    // 2f. Create Project Type without providing code (should auto-generate code from name)
    const autoCodeRes = await app.request(
      "http://localhost/api/admin/project-types",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Modern Farmhouse",
          description: "Rural luxury residential construction",
        }),
      },
      env,
    );
    expect(autoCodeRes.status).toBe(201);
    const autoCreated = await autoCodeRes.json<any>();
    expect(autoCreated.name).toBe("Modern Farmhouse");
    expect(autoCreated.code).toBe("MODERN_FARMHOUSE");

    // 2g. Manual code clash should return 409
    const manualCodeClashRes = await app.request(
      "http://localhost/api/admin/project-types",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Modern Farmhouse Phase 2",
          code: "MODERN_FARMHOUSE",
        }),
      },
      env,
    );
    expect(manualCodeClashRes.status).toBe(409);

    // 2h. Create another without code whose sanitized name produces the same base (auto-generates unique suffix)
    const autoCodeCollisionRes = await app.request(
      "http://localhost/api/admin/project-types",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Modern-Farmhouse",
        }),
      },
      env,
    );
    expect(autoCodeCollisionRes.status).toBe(201);
    const autoCollisionCreated = await autoCodeCollisionRes.json<any>();
    expect(autoCollisionCreated.code).toMatch(/^MODERN_FARMHOUSE_\d+$/);

    // 2i. Query associated projects for unassigned project type
    const unusedProjectsRes = await app.request(
      `http://localhost/api/admin/project-types/${autoCreated.id}/projects`,
      { method: "GET", headers },
      env,
    );
    expect(unusedProjectsRes.status).toBe(200);
    const unusedProjectsData = await unusedProjectsRes.json<any>();
    expect(unusedProjectsData.count).toBe(0);
    expect(unusedProjectsData.items).toEqual([]);

    // 2j. When assigned to a project, returns associated projects
    const adminUser = (await env.DB.prepare("SELECT id FROM users LIMIT 1").first()) as { id: string } | null;
    await env.DB.prepare(
      "INSERT INTO projects (id, project_code, name, project_type, project_type_id, status, address, agreed_value_paise, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind("p_test_reassign", "PRJ-TEST", "Sunrise Apartments", autoCreated.name, autoCreated.id, "ACTIVE", "123 Main St", 50000000, adminUser?.id || "usr_admin").run();

    const usedProjectsRes = await app.request(
      `http://localhost/api/admin/project-types/${autoCreated.id}/projects`,
      { method: "GET", headers },
      env,
    );
    expect(usedProjectsRes.status).toBe(200);
    const usedProjectsData = await usedProjectsRes.json<any>();
    expect(usedProjectsData.count).toBe(1);
    expect(usedProjectsData.items[0].name).toBe("Sunrise Apartments");

    // 2k. Reassign project to another active project type
    const reassignRes = await app.request(
      `http://localhost/api/admin/project-types/${autoCreated.id}/reassign`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ targetProjectTypeId: autoCollisionCreated.id }),
      },
      env,
    );
    expect(reassignRes.status).toBe(200);
    const reassignData = await reassignRes.json<any>();
    expect(reassignData.success).toBe(true);

    // Verify source project type now has 0 references and can be deleted
    const postReassignProjectsRes = await app.request(
      `http://localhost/api/admin/project-types/${autoCreated.id}/projects`,
      { method: "GET", headers },
      env,
    );
    const postReassignData = await postReassignProjectsRes.json<any>();
    expect(postReassignData.count).toBe(0);

    const deleteRes = await app.request(
      `http://localhost/api/admin/project-types/${autoCreated.id}`,
      { method: "DELETE", headers },
      env,
    );
    expect(deleteRes.status).toBe(200);
  });

  it("3. Project creation snapshot creates nested project_sub_stages from active sub_stage_templates", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = {
      Cookie: `tavattam_session=${cookie}`,
      "X-CSRF-Token": csrfToken,
      "Content-Type": "application/json",
    };

    const pm = await createPmEmployee(env, headers);

    // Create a master stage
    const stageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Civil Earthwork",
          code: "EARTHWORK",
          defaultOrder: 1,
        }),
      },
      env,
    );
    const stage1 = await stageRes.json<any>();

    // Add 2 sub-stages to it
    await app.request(
      `http://localhost/api/admin/stage-templates/${stage1.id}/sub-stages`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Site Clearing & Leveling",
          code: "CLEAR_LEVEL",
          defaultOrder: 1,
        }),
      },
      env,
    );

    await app.request(
      `http://localhost/api/admin/stage-templates/${stage1.id}/sub-stages`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Excavation and Marking",
          code: "EXCAVATION",
          defaultOrder: 2,
        }),
      },
      env,
    );

    // Create project with projectTypeId
    const projectTypes = (await (await app.request("http://localhost/api/projects/types", { headers }, env)).json<any>()).items;
    const projRes = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Villa Hierarchical Phase 2",
          projectType: "RESIDENTIAL",
          projectTypeId: projectTypes[0].id,
          address: "Site 10, Sector 4",
          siteLatitude: 12.9716,
          siteLongitude: 77.5946,
          siteInformation: "Corner plot",
          clientRequirements: "Residential luxury villa",
          clientBudgetPaise: 800000000,
          estimatedCostPaise: 750000000,
          agreedValuePaise: 780000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          stageTemplateIds: [stage1.id],
          assignments: [{ employeeId: pm.employeeId, role: "PROJECT_MANAGER" }],
          client: {
            fullName: "Hierarchical Test Client",
            email: "client.hierarchical@example.com",
            contactNumber: "+91 98888 77777",
            temporaryPassword: "Client-Pass-1234!",
          },
        }),
      },
      env,
    );
    expect(projRes.status).toBe(201);
    const project = await projRes.json<any>();
    expect(project.id).toBeDefined();

    // Verify project detail returns nested sub-stages
    const detailRes = await app.request(
      `http://localhost/api/projects/${project.id}`,
      { headers },
      env,
    );
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json<any>();
    expect(detail.stages.length).toBe(1);
    expect(detail.stages[0].status).toBe("LOCKED");
    expect(detail.stages[0].subStages.length).toBe(2);
    expect(detail.stages[0].subStages[0].name).toBe("Site Clearing & Leveling");
    expect(detail.stages[0].subStages[0].status).toBe("LOCKED");
    expect(detail.stages[0].subStages[1].name).toBe("Excavation and Marking");
    expect(detail.stages[0].subStages[1].status).toBe("LOCKED");
  });

  it("4. Sequential progression enforces completing all sub-stages before master stage completion", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = {
      Cookie: `tavattam_session=${cookie}`,
      "X-CSRF-Token": csrfToken,
      "Content-Type": "application/json",
    };

    const pm = await createPmEmployee(env, headers);

    // Create 2 stage templates
    const stage1 = await (
      await app.request(
        "http://localhost/api/admin/stage-templates",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Stage 1 Substructure",
            code: "STAGE_1",
            defaultOrder: 1,
          }),
        },
        env,
      )
    ).json<any>();

    const stage2 = await (
      await app.request(
        "http://localhost/api/admin/stage-templates",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Stage 2 Superstructure",
            code: "STAGE_2",
            defaultOrder: 2,
          }),
        },
        env,
      )
    ).json<any>();

    // Add 2 sub-stages to stage 1
    await app.request(
      `http://localhost/api/admin/stage-templates/${stage1.id}/sub-stages`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Sub 1.1 Foundation Layout",
          defaultOrder: 1,
        }),
      },
      env,
    );

    await app.request(
      `http://localhost/api/admin/stage-templates/${stage1.id}/sub-stages`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Sub 1.2 Soil Compaction",
          defaultOrder: 2,
        }),
      },
      env,
    );

    // Add 1 sub-stage to stage 2
    await app.request(
      `http://localhost/api/admin/stage-templates/${stage2.id}/sub-stages`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Sub 2.1 Plinth Beam",
          defaultOrder: 1,
        }),
      },
      env,
    );

    const clientEmail = "client.wf@example.com";
    const clientPass = "Client-Pass-1234!";

    const project = await (
      await app.request(
        "http://localhost/api/projects",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Sequential Workflow Project",
            projectType: "RESIDENTIAL",
            projectTypeId: "pt_residential",
            address: "Workflow Site 42",
            siteLatitude: 12.9716,
            siteLongitude: 77.5946,
            clientBudgetPaise: 800000000,
            estimatedCostPaise: 750000000,
            agreedValuePaise: 780000000,
            expectedStartDate: "2026-11-01",
            expectedCompletionDate: "2027-11-01",
            stageTemplateIds: [stage1.id, stage2.id],
            assignments: [{ employeeId: pm.employeeId, role: "PROJECT_MANAGER" }],
            client: {
              fullName: "Workflow Test Client",
              email: clientEmail,
              contactNumber: "+91 97777 66666",
              temporaryPassword: clientPass,
            },
          }),
        },
        env,
      )
    ).json<any>();

    // 4a. Internal approval followed by Client approval -> unlocks Stage 1 and Sub-stage 1.1
    const clientAuth = await loginClient(env, clientEmail, clientPass);
    const approveRes = await app.request(
      `http://localhost/api/projects/${project.id}/approve`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${clientAuth.cookie}`,
          "X-CSRF-Token": clientAuth.csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approved scope and schedule",
        }),
      },
      env,
    );
    expect(approveRes.status).toBe(200);

    const check1 = await (
      await app.request(
        `http://localhost/api/projects/${project.id}`,
        { headers },
        env,
      )
    ).json<any>();

    const projStage1 = check1.stages[0];
    const projStage2 = check1.stages[1];
    expect(projStage1.status).toBe("ACTIVE");
    expect(projStage1.subStages[0].status).toBe("ACTIVE");
    expect(projStage1.subStages[1].status).toBe("LOCKED");
    expect(projStage2.status).toBe("LOCKED");

    // 4b. Attempting to complete master stage 1 directly while sub-stages are pending should return 409 SUB_STAGES_PENDING
    const prematureComplete = await app.request(
      `http://localhost/api/projects/${project.id}/stages/${projStage1.id}/complete`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          completionDate: "2026-10-24",
          notes: "Trying to complete early",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(prematureComplete.status).toBe(409);
    const prematureErr = await prematureComplete.json<any>();
    expect(prematureErr.error?.code).toBe("SUB_STAGES_PENDING");

    const clientHeaders = {
      Cookie: `tavattam_session=${clientAuth.cookie}`,
      "X-CSRF-Token": clientAuth.csrfToken,
      "Content-Type": "application/json",
    };
    const approveSubIfNeeded = async (res: Response) => {
      const data = await res.json<any>();
      if (data.submissionId) {
        const cRes = await app.request(
          `http://localhost/api/site/reviews/stages/${data.submissionId}`,
          {
            method: "POST",
            headers: clientHeaders,
            body: JSON.stringify({
              decision: "APPROVE",
              remarks: "Client approved sub-stage completion",
              idempotencyKey: crypto.randomUUID(),
            }),
          },
          env,
        );
        expect(cRes.status).toBe(200);
      }
    };

    // 4c. Complete sub-stage 1.1 -> activates sub-stage 1.2
    const completeSub1Res = await app.request(
      `http://localhost/api/projects/${project.id}/stages/${projStage1.id}/sub-stages/${projStage1.subStages[0].id}/complete`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          completionDate: "2026-10-24",
          notes: "Completed Sub 1.1 successfully",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(completeSub1Res.status).toBe(200);
    await approveSubIfNeeded(completeSub1Res);

    const check2 = await (
      await app.request(
        `http://localhost/api/projects/${project.id}`,
        { headers },
        env,
      )
    ).json<any>();
    expect(check2.stages[0].status).toBe("ACTIVE");
    expect(check2.stages[0].subStages[0].status).toBe("COMPLETED");
    expect(check2.stages[0].subStages[1].status).toBe("ACTIVE");

    // 4d. Complete sub-stage 1.2 (last sub-stage of Stage 1)
    // -> completes Stage 1, activates Stage 2, and activates Sub-stage 2.1
    const completeSub2Res = await app.request(
      `http://localhost/api/projects/${project.id}/stages/${projStage1.id}/sub-stages/${projStage1.subStages[1].id}/complete`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          completionDate: "2026-10-24",
          notes: "Completed Sub 1.2 successfully",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(completeSub2Res.status).toBe(200);
    await approveSubIfNeeded(completeSub2Res);

    const check3 = await (
      await app.request(
        `http://localhost/api/projects/${project.id}`,
        { headers },
        env,
      )
    ).json<any>();
    expect(check3.stages[0].status).toBe("COMPLETED");
    expect(check3.stages[0].subStages[1].status).toBe("COMPLETED");
    expect(check3.stages[1].status).toBe("ACTIVE");
    expect(check3.stages[1].subStages[0].status).toBe("ACTIVE");

    // 4e. Complete sub-stage 2.1 (final stage's final sub-stage)
    // -> completes Stage 2 and marks project constructionCompletedAt
    const completeFinalRes = await app.request(
      `http://localhost/api/projects/${project.id}/stages/${projStage2.id}/sub-stages/${check3.stages[1].subStages[0].id}/complete`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          completionDate: "2026-10-24",
          notes: "Completed final sub-stage",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(completeFinalRes.status).toBe(200);
    await approveSubIfNeeded(completeFinalRes);

    const checkFinal = await (
      await app.request(
        `http://localhost/api/projects/${project.id}`,
        { headers },
        env,
      )
    ).json<any>();
    expect(checkFinal.stages[1].status).toBe("COMPLETED");
    expect(checkFinal.project.constructionCompletedAt).toBeTruthy();
  });

  it("5. Backward Compatibility: Projects without sub-stages complete normally without errors", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = {
      Cookie: `tavattam_session=${cookie}`,
      "X-CSRF-Token": csrfToken,
      "Content-Type": "application/json",
    };

    const pm = await createPmEmployee(env, headers);

    // Create stage templates with NO sub-stages
    const tpl1 = await (
      await app.request(
        "http://localhost/api/admin/stage-templates",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Flat Stage 1",
            code: "FLAT_1",
            defaultOrder: 1,
          }),
        },
        env,
      )
    ).json<any>();

    const clientEmail = "client.flat@example.com";
    const clientPass = "Client-Pass-1234!";

    const proj = await (
      await app.request(
        "http://localhost/api/projects",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Flat Stages Project",
            projectType: "COMMERCIAL",
            projectTypeId: "pt_commercial",
            address: "Flat Site 1",
            siteLatitude: 12.9716,
            siteLongitude: 77.5946,
            clientBudgetPaise: 800000000,
            estimatedCostPaise: 750000000,
            agreedValuePaise: 780000000,
            expectedStartDate: "2026-11-01",
            expectedCompletionDate: "2027-11-01",
            stageTemplateIds: [tpl1.id],
            assignments: [{ employeeId: pm.employeeId, role: "PROJECT_MANAGER" }],
            client: {
              fullName: "Flat Stages Client",
              email: clientEmail,
              contactNumber: "+91 96666 55555",
              temporaryPassword: clientPass,
            },
          }),
        },
        env,
      )
    ).json<any>();

    // Internal approval followed by Client approval
    const clientAuth = await loginClient(env, clientEmail, clientPass);
    const approveRes = await app.request(
      `http://localhost/api/projects/${proj.id}/approve`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${clientAuth.cookie}`,
          "X-CSRF-Token": clientAuth.csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approved flat stage project",
        }),
      },
      env,
    );
    expect(approveRes.status).toBe(200);

    const projDetail = await (
      await app.request(
        `http://localhost/api/projects/${proj.id}`,
        { headers },
        env,
      )
    ).json<any>();
    expect(projDetail.stages[0].status).toBe("ACTIVE");
    expect(projDetail.stages[0].subStages).toEqual([]);

    // Direct completion of master stage forwards to client when stage_approval is enabled, then client approves
    const completeRes = await app.request(
      `http://localhost/api/projects/${proj.id}/stages/${projDetail.stages[0].id}/complete`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          completionDate: "2026-10-24",
          notes: "Completed flat stage",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(completeRes.status).toBe(200);
    const completeData = await completeRes.json<any>();
    if (completeData.submissionId) {
      const clientStageApprove = await app.request(
        `http://localhost/api/site/reviews/stages/${completeData.submissionId}`,
        {
          method: "POST",
          headers: {
            Cookie: `tavattam_session=${clientAuth.cookie}`,
            "X-CSRF-Token": clientAuth.csrfToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            decision: "APPROVE",
            remarks: "Client verified flat stage completion",
            idempotencyKey: crypto.randomUUID(),
          }),
        },
        env,
      );
      expect(clientStageApprove.status).toBe(200);
    }

    const afterDetail = await (
      await app.request(
        `http://localhost/api/projects/${proj.id}`,
        { headers },
        env,
      )
    ).json<any>();
    expect(afterDetail.stages[0].status).toBe("COMPLETED");
    expect(afterDetail.project.constructionCompletedAt).toBeTruthy();
  });

  it("6. Site Supervisor submits sub-stage completion and Civil Engineer reviews and approves it", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const adminHeaders = {
      Cookie: `tavattam_session=${cookie}`,
      "X-CSRF-Token": csrfToken,
      "Content-Type": "application/json",
    };

    // Create Site Supervisor and Civil Engineer employees
    const supRes = await app.request(
      "http://localhost/api/admin/users",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Site Supervisor Suresh",
          email: "supervisor.suresh@local.test",
          role: "SITE_SUPERVISOR",
          department: "Site Operations",
          contactNumber: "9876543222",
          designation: "Site Supervisor",
          joiningDate: "2026-10-12",
        }),
      },
      env,
    );
    expect(supRes.status).toBe(201);
    const supervisor = await supRes.json<any>();

    const engRes = await app.request(
      "http://localhost/api/admin/users",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Civil Engineer Chandran",
          email: "engineer.chandran@local.test",
          role: "CIVIL_ENGINEER",
          department: "Engineering",
          contactNumber: "9876543233",
          designation: "Civil Engineer",
          joiningDate: "2026-10-12",
        }),
      },
      env,
    );
    expect(engRes.status).toBe(201);
    const engineer = await engRes.json<any>();

    // Create Master stage with 2 sub-stages
    const stageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Site Works & Foundation",
          code: "FOUNDATION_WORKS",
          defaultOrder: 1,
        }),
      },
      env,
    );
    const stage = await stageRes.json<any>();

    await app.request(
      `http://localhost/api/admin/stage-templates/${stage.id}/sub-stages`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Sub 1: Footing Concreting",
          code: "FOOTING_CONC",
          defaultOrder: 1,
        }),
      },
      env,
    );

    await app.request(
      `http://localhost/api/admin/stage-templates/${stage.id}/sub-stages`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Sub 2: Plinth Wall",
          code: "PLINTH_WALL",
          defaultOrder: 2,
        }),
      },
      env,
    );

    const clientEmail = "client.siteops@example.com";
    const clientPass = "Client-Pass-1234!";

    // Create project with both assignments
    const projRes = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Site Operations Stage Hierarchy Project",
          projectType: "RESIDENTIAL",
          projectTypeId: "pt_residential",
          address: "Site 99, Sector 2",
          siteLatitude: 12.9716,
          siteLongitude: 77.5946,
          clientBudgetPaise: 800000000,
          estimatedCostPaise: 750000000,
          agreedValuePaise: 780000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          stageTemplateIds: [stage.id],
          assignments: [
            { employeeId: supervisor.employeeId, role: "SITE_SUPERVISOR" },
            { employeeId: engineer.employeeId, role: "CIVIL_ENGINEER" },
          ],
          client: {
            fullName: "Site Operations Client",
            email: clientEmail,
            contactNumber: "+91 95555 44444",
            temporaryPassword: clientPass,
          },
        }),
      },
      env,
    );
    expect(projRes.status).toBe(201);
    const proj = await projRes.json<any>();

    // Internal approval followed by Client approval
    const clientAuth = await loginClient(env, clientEmail, clientPass);
    const clientApproveProjRes = await app.request(
      `http://localhost/api/projects/${proj.id}/approve`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${clientAuth.cookie}`,
          "X-CSRF-Token": clientAuth.csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approved site ops project",
        }),
      },
      env,
    );

    expect(clientApproveProjRes.status).toBe(200);

    // Supervisor logs in and views stage hierarchy
    env.DB.raw.exec(`UPDATE users SET must_change_password = 0 WHERE email = 'supervisor.suresh@local.test'`);
    const supLogin = await requestFixtureLogin(app, env, {
          identifier: "supervisor.suresh@local.test",
          password: supervisor.temporaryPassword,
          portal: "EMPLOYEE",
        });
    expect(supLogin.status).toBe(200);
    const supCookie = parseCookie(supLogin.headers.get("Set-Cookie"));
    const supCsrf = ((await supLogin.json()) as any).csrfToken;
    const supHeaders = {
      Cookie: `tavattam_session=${supCookie}`,
      "X-CSRF-Token": supCsrf,
    };

    // GET /api/site/stages/:projectId
    const siteStagesRes = await app.request(
      `http://localhost/api/site/stages/${proj.id}`,
      { headers: supHeaders },
      env,
    );
    expect(siteStagesRes.status).toBe(200);
    const siteStages = await siteStagesRes.json<any>();
    expect(siteStages.stages.length).toBe(1);
    const masterStage = siteStages.stages[0];
    expect(masterStage.subStages.length).toBe(2);
    expect(masterStage.subStages[0].displayStatus).toBe("IN_PROGRESS");
    expect(masterStage.subStages[1].displayStatus).toBe("PENDING");

    env.DB.raw.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES (?, ?, ?)")
      .run(crypto.randomUUID(), supervisor.employeeId, stage.id);

    // Supervisor submits completion for Sub 1
    const form = new FormData();
    form.set("actualCompletionDate", "2026-10-24");
    form.set("remarks", "Footing concreting completed and cured for 7 days");
    form.set("idempotencyKey", crypto.randomUUID());
    form.set("subStageId", masterStage.subStages[0].id);

    const submitRes = await app.request(
      `http://localhost/api/site/stages/${proj.id}/${masterStage.id}/submissions`,
      {
        method: "POST",
        headers: supHeaders,
        body: form,
      },
      env,
    );
    expect(submitRes.status).toBe(201);
    const submission = await submitRes.json<any>();
    expect(submission.status).toBe("AWAITING_APPROVAL");

    // Engineer logs in and reviews pending submission
    env.DB.raw.exec(`UPDATE users SET must_change_password = 0 WHERE email = 'engineer.chandran@local.test'`);
    const engLogin = await requestFixtureLogin(app, env, {
          identifier: "engineer.chandran@local.test",
          password: engineer.temporaryPassword,
          portal: "EMPLOYEE",
        });
    expect(engLogin.status).toBe(200);
    const engCookie = parseCookie(engLogin.headers.get("Set-Cookie"));
    const engCsrf = ((await engLogin.json()) as any).csrfToken;
    const engHeaders = {
      Cookie: `tavattam_session=${engCookie}`,
      "X-CSRF-Token": engCsrf,
      "Content-Type": "application/json",
    };

    // Non-admin engineer cannot access admin stage review queue (403), while Admin sees pending submission
    const engReviewsRes = await app.request(
      "http://localhost/api/site/reviews/stages",
      { headers: engHeaders },
      env,
    );
    expect(engReviewsRes.status).toBe(403);

    const reviewsRes = await app.request(
      "http://localhost/api/site/reviews/stages",
      { headers: adminHeaders },
      env,
    );
    expect(reviewsRes.status).toBe(200);
    const reviewsData = await reviewsRes.json<any>();
    expect(reviewsData.items.length).toBe(1);
    expect(reviewsData.items[0].id).toBe(submission.id);
    expect(reviewsData.items[0].subStageName).toBe("Sub 1: Footing Concreting");

    // Administrator approves the sub-stage submission (on behalf of client)
    const decideRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submission.id}`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          decision: "APPROVE",
          onBehalfOfClient: true,
          remarks: "Verified footing dimensions and concrete cube test results",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(decideRes.status).toBe(200);

    // Verify sub-stage 1 is COMPLETED and sub-stage 2 is now ACTIVE / IN_PROGRESS
    const afterReviewRes = await app.request(
      `http://localhost/api/site/stages/${proj.id}`,
      { headers: supHeaders },
      env,
    );
    const afterReview = await afterReviewRes.json<any>();
    expect(afterReview.stages[0].subStages[0].status).toBe("COMPLETED");
    expect(afterReview.stages[0].subStages[0].displayStatus).toBe("COMPLETED");
    expect(afterReview.stages[0].subStages[1].status).toBe("ACTIVE");
    expect(afterReview.stages[0].subStages[1].displayStatus).toBe("IN_PROGRESS");
    expect(afterReview.stages[0].status).toBe("ACTIVE");
  });
});
