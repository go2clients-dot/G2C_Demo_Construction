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
    "0022_construction_stage_progress_evidence.sql",
    "0023_project_tasks_and_daily_updates.sql",
    "0056_user_address.sql",
    "0057_user_profile_details_and_documents.sql",
    "0069_remove_internal_project_approval.sql",
    "0050_client_portal_permissions.sql",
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

describe("Client Portal Project Details (/my-project)", () => {
  async function setupClientPortalFixture() {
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
      body: JSON.stringify({ name: "Residential Portal", code: "RES_PORTAL", description: "Client portal test projects" }),
    }, env);
    expect(projectTypeRes.status).toBe(201);
    const projectType = await projectTypeRes.json<any>();

    // Create Stage Template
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
          name: "Foundation Stage",
          description: "Earthwork and foundation",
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
          fullName: "Site Supervisor",
          email: "supervisor@local.test",
          role: "SITE_SUPERVISOR",
          department: "Field Ops",
          contactNumber: "9876543200",
          designation: "Site Supervisor",
          joiningDate: "2026-01-01",
        }),
      },
      env,
    );
    const empData = (await empRes.json()) as any;

    // Create Project 1 with new Client A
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
          name: "Rajesh Luxury Villa",
          description: "Residential 3BHK villa construction",
          projectType: "RESIDENTIAL",
          projectTypeId: projectType.id,
          address: "12 Palm Grove, Chennai",
          siteLatitude: 13.0827,
          siteLongitude: 80.2707,
          siteInformation: "Gated community, clear plot",
          clientRequirements: "Standard finishes",
          clientBudgetPaise: 1000000000,
          estimatedCostPaise: 800000000,
          agreedValuePaise: 950000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          departmentIds: [],
          stageTemplateIds: [stage.id],
          assignments: [{ employeeId: empData.employeeId, role: "SITE_SUPERVISOR" }],
          client: {
            fullName: "Client Rajesh",
            email: "rajesh.client@local.test",
            contactNumber: "9876543210",
            temporaryPassword: "ClientA-Pass-1234!",
          },
        }),
      },
      env,
    );
    expect(proj1Res.status).toBe(201);
    const proj1Data = (await proj1Res.json()) as any;
    env.DB.raw.prepare("UPDATE projects SET status='ACTIVE' WHERE id=?").run(proj1Data.id);

    // Client A sets permanent password and logs in
    const clientAInitial = await loginHelper(
      env,
      "rajesh.client@local.test",
      "ClientA-Pass-1234!",
      "CLIENT",
    );
    await app.request(
      "http://localhost/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${clientAInitial.cookie}`,
          "X-CSRF-Token": clientAInitial.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: "ClientA-Pass-1234!",
          newPassword: "ClientA-Permanent-2026!",
        }),
      },
      env,
    );
    const clientA = await loginHelper(
      env,
      "rajesh.client@local.test",
      "ClientA-Permanent-2026!",
      "CLIENT",
    );

    // Create Project 2 with new Client B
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
          name: "Suresh Commercial Complex",
          description: "Retail plaza",
          projectType: "COMMERCIAL",
          projectTypeId: projectType.id,
          address: "44 OMR Road, Chennai",
          siteLatitude: 13.0475,
          siteLongitude: 80.209,
          siteInformation: "Commercial zone",
          clientRequirements: "Reinforced frame",
          clientBudgetPaise: 2000000000,
          estimatedCostPaise: 1600000000,
          agreedValuePaise: 1900000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          departmentIds: [],
          stageTemplateIds: [stage.id],
          assignments: [{ employeeId: empData.employeeId, role: "SITE_SUPERVISOR" }],
          client: {
            fullName: "Client Suresh",
            email: "suresh.client@local.test",
            contactNumber: "9876543212",
            temporaryPassword: "ClientB-Pass-1234!",
          },
        }),
      },
      env,
    );
    expect(proj2Res.status).toBe(201);
    const proj2Data = (await proj2Res.json()) as any;
    env.DB.raw.prepare("UPDATE projects SET status='ACTIVE' WHERE id=?").run(proj2Data.id);

    const clientBInitial = await loginHelper(
      env,
      "suresh.client@local.test",
      "ClientB-Pass-1234!",
      "CLIENT",
    );
    await app.request(
      "http://localhost/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${clientBInitial.cookie}`,
          "X-CSRF-Token": clientBInitial.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: "ClientB-Pass-1234!",
          newPassword: "ClientB-Permanent-2026!",
        }),
      },
      env,
    );
    const clientB = await loginHelper(
      env,
      "suresh.client@local.test",
      "ClientB-Permanent-2026!",
      "CLIENT",
    );

    env.DB.raw.prepare(`UPDATE client_portal_permissions SET enabled = 1
      WHERE client_id = (SELECT client_id FROM project_clients WHERE project_id = ? AND is_primary = 1)
        AND permission_key IN ('project_details', 'project_progress', 'stage_progress', 'financial_summary', 'payment_history')`)
      .run(proj1Data.id);

    return {
      env,
      admin,
      clientA,
      clientB,
      proj1Id: proj1Data.id,
      proj2Id: proj2Data.id,
    };
  }

  it("1. Client loads assigned project details successfully via /api/projects/:projectId", async () => {
    const { env, clientA, proj1Id } = await setupClientPortalFixture();

    const listRes = await app.request(
      "http://localhost/api/projects?pageSize=100",
      {
        headers: { Cookie: `tavattam_session=${clientA.cookie}` },
      },
      env,
    );
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as any;
    expect(listData.items.length).toBe(1);
    expect(listData.items[0].id).toBe(proj1Id);

    const detailRes = await app.request(
      `http://localhost/api/projects/${proj1Id}`,
      {
        headers: { Cookie: `tavattam_session=${clientA.cookie}` },
      },
      env,
    );
    expect(detailRes.status).toBe(200);
    const detailData = (await detailRes.json()) as any;

    expect(detailData.project.id).toBe(proj1Id);
    expect(detailData.project.name).toBe("Rajesh Luxury Villa");
    expect(detailData.project.project_type).toBe("RESIDENTIAL");
    expect(detailData.project.address).toBe("12 Palm Grove, Chennai");
    expect(detailData.project.agreed_value_paise).toBe(950000000);
    expect(Array.isArray(detailData.stages)).toBe(true);
    expect(Array.isArray(detailData.payments)).toBe(true);
    expect(Array.isArray(detailData.assignments)).toBe(true);
    expect(detailData.assignments.length).toBe(1);
    expect(detailData.assignments[0].fullName).toBe("Site Supervisor");
    expect(detailData.assignments[0].contactNumber).toBe("9876543200");
    expect(detailData.assignments[0].email).toBe("supervisor@local.test");
    expect(detailData.assignments[0].departmentName).toBe("Field Ops");
  });

  it("2. Client A is strictly forbidden from accessing Client B's project (404 isolation)", async () => {
    const { env, clientA, proj2Id } = await setupClientPortalFixture();

    // Client A requests Client B's project
    const res = await app.request(
      `http://localhost/api/projects/${proj2Id}`,
      {
        headers: { Cookie: `tavattam_session=${clientA.cookie}` },
      },
      env,
    );

    expect(res.status).toBe(404);
    const err = (await res.json()) as any;
    expect(err.error.code).toBe("PROJECT_NOT_FOUND");
  });

  it("3. Handles missing payments, assignments, and empty activity without error", async () => {
    const { env, clientA, proj1Id } = await setupClientPortalFixture();

    const detailRes = await app.request(
      `http://localhost/api/projects/${proj1Id}`,
      {
        headers: { Cookie: `tavattam_session=${clientA.cookie}` },
      },
      env,
    );
    expect(detailRes.status).toBe(200);
    const detailData = (await detailRes.json()) as any;
    expect(detailData.payments).toEqual([]);
    expect(detailData.transfers).toEqual([]); // internal finance hidden from client
    expect(detailData.expenses).toEqual([]); // internal finance hidden from client
    expect(detailData.accounts).toEqual([]); // internal finance hidden from client
  });

  it("4. Unauthenticated request is rejected with 401 AUTH_REQUIRED", async () => {
    const { env, proj1Id } = await setupClientPortalFixture();

    const res = await app.request(
      `http://localhost/api/projects/${proj1Id}`,
      {},
      env,
    );
    expect(res.status).toBe(401);
  });

  it("5. Falls back cleanly without 500 error when DB schema lacks vendor_id column", async () => {
    const { env, clientA, proj1Id } = await setupClientPortalFixture();

    // Drop vendor_id column to simulate pre-migration database
    env.DB.raw.exec("DROP INDEX IF EXISTS projects_vendor_id_idx;");
    env.DB.raw.exec("ALTER TABLE projects DROP COLUMN vendor_id;");

    const detailRes = await app.request(
      `http://localhost/api/projects/${proj1Id}`,
      {
        headers: { Cookie: `tavattam_session=${clientA.cookie}` },
      },
      env,
    );

    // Primary query fails due to missing vendor_id, but fallback succeeds with 200 OK
    expect(detailRes.status).toBe(200);
    const detailData = (await detailRes.json()) as any;
    expect(detailData.project.id).toBe(proj1Id);
    expect(detailData.project.name).toBe("Rajesh Luxury Villa");
    expect(detailData.project.vendorName).toBeUndefined();
  });

  it("6. Admin can register standalone client via POST /api/admin/clients", async () => {
    const { env, admin } = await setupClientPortalFixture();

    const createRes = await app.request(
      "http://localhost/api/admin/clients",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          fullName: "Standalone Client Meera",
          email: "meera.client@local.test",
          contactNumber: "9123456780",
          address: "100 Marine Drive, Kochi",
        }),
      },
      env,
    );

    expect(createRes.status).toBe(201);
    const createdData = (await createRes.json()) as any;
    expect(createdData.temporaryPassword).toBeTruthy();
    expect(createdData.clientCode).toMatch(/^TAV-/);

    // Verify duplicate email is rejected
    const dupRes = await app.request(
      "http://localhost/api/admin/clients",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          fullName: "Duplicate Meera",
          email: "meera.client@local.test",
          contactNumber: "9123456789",
        }),
      },
      env,
    );
    expect(dupRes.status).toBe(409);

    // Verify the new client can log in with temporary credentials
    const clientLogin = await loginHelper(
      env,
      "meera.client@local.test",
      createdData.temporaryPassword,
      "CLIENT",
    );
    expect(clientLogin.status).toBe(200);

    // Verify GET /api/admin/users lists the new client
    const usersRes = await app.request(
      "http://localhost/api/admin/users",
      {
        headers: { Cookie: `tavattam_session=${admin.cookie}` },
      },
      env,
    );
    const usersData = (await usersRes.json()) as any;
    const meera = usersData.items.find((u: any) => u.email === "meera.client@local.test");
    expect(meera).toBeDefined();
    expect(meera.role).toBe("CLIENT");
    expect(meera.clientCode).toBe(createdData.clientCode);
    expect(meera.clientContactNumber).toBe("9123456780");
  });
});
