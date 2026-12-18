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
        async first<T = any>(): Promise<T | null> {
          const stmt = db.prepare(this._query);
          const result = stmt.get(...this._bindings) as T | undefined;
          return result ?? null;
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
    async batch(statements: any[]): Promise<any[]> {
      db.exec("BEGIN;");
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

async function loginClient(env: any, email: string, password: string) {
  env.DB.raw.exec(`UPDATE users SET must_change_password = 0 WHERE email = '${email}'`);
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

async function createEmployeeAndLogin(
  env: any,
  adminHeaders: any,
  name: string,
  email: string,
  role: string,
) {
  const createRes = await app.request(
    "http://localhost/api/admin/employees",
    {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        fullName: name,
        email,
        role,
        designation: role,
        contactNumber: "9876543200",
        salaryPaise: 5000000,
        joiningDate: "2026-01-01",
      }),
    },
    env,
  );
  expect(createRes.status).toBe(201);
  const data = await createRes.json<any>();

  env.DB.raw.exec(`UPDATE users SET must_change_password = 0 WHERE email = '${email}'`);

  const loginRes = await requestFixtureLogin(app, env, {
        identifier: email,
        password: data.temporaryPassword,
        portal: "EMPLOYEE",
      });
  expect(loginRes.status).toBe(200);
  const cookie = parseCookie(loginRes.headers.get("Set-Cookie"));
  const csrf = ((await loginRes.json()) as any).csrfToken;
  return {
    employeeId: data.id,
    userId: data.userId,
    cookie,
    csrfToken: csrf,
    headers: {
      Cookie: `tavattam_session=${cookie}`,
      "X-CSRF-Token": csrf,
    },
  };
}

describe("Security Review: Project Assignment Scoping & Privilege Isolation", () => {
  it("strictly enforces project assignment role, cross-project boundaries, and immediate revocation", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const adminHeaders = {
      Cookie: `tavattam_session=${admin.cookie}`,
      "X-CSRF-Token": admin.csrfToken,
      "Content-Type": "application/json",
    };

    // 1. Create employees:
    // - supA: Site Supervisor on Project A
    // - engA: Civil Engineer on Project A
    // - supB: Site Supervisor on Project B
    // - unassigned: Generic employee with zero assignments
    const supA = await createEmployeeAndLogin(env, adminHeaders, "Supervisor A", "sup.a@example.com", "SITE_SUPERVISOR");
    const engA = await createEmployeeAndLogin(env, adminHeaders, "Engineer A", "eng.a@example.com", "CIVIL_ENGINEER");
    const supB = await createEmployeeAndLogin(env, adminHeaders, "Supervisor B", "sup.b@example.com", "SITE_SUPERVISOR");
    const unassigned = await createEmployeeAndLogin(env, adminHeaders, "Ordinary Staff", "staff@example.com", "EMPLOYEE");

    // Create a master stage template for projects
    const stageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Substructure & Foundation",
          code: "FOUNDATION",
          defaultOrder: 1,
        }),
      },
      env,
    );
    expect(stageRes.status).toBe(201);
    const stageTemplate = await stageRes.json<any>();

    // Create Project A
    const projARes = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Security Alpha Project",
          projectType: "RESIDENTIAL",
          projectTypeId: "pt_residential",
          address: "Site A, Sector 1",
          siteLatitude: 12.9716,
          siteLongitude: 77.5946,
          clientBudgetPaise: 500000000,
          estimatedCostPaise: 450000000,
          agreedValuePaise: 480000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          stageTemplateIds: [stageTemplate.id],
          assignments: [
            { employeeId: supA.employeeId, role: "SITE_SUPERVISOR" },
            { employeeId: engA.employeeId, role: "CIVIL_ENGINEER" },
          ],
          client: {
            fullName: "Client Alpha",
            email: "client.a@example.com",
            contactNumber: "+91 91111 11111",
            temporaryPassword: "Client-Pass-1234!",
          },
        }),
      },
      env,
    );
    expect(projARes.status).toBe(201);
    const projA = await projARes.json<any>();

    // Create Project B
    const projBRes = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Security Beta Project",
          projectType: "COMMERCIAL",
          projectTypeId: "pt_commercial",
          address: "Site B, Sector 2",
          siteLatitude: 13.0827,
          siteLongitude: 80.2707,
          clientBudgetPaise: 900000000,
          estimatedCostPaise: 850000000,
          agreedValuePaise: 880000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          stageTemplateIds: [stageTemplate.id],
          assignments: [
            { employeeId: supB.employeeId, role: "SITE_SUPERVISOR" },
          ],
          client: {
            fullName: "Client Beta",
            email: "client.b@example.com",
            contactNumber: "+91 92222 22222",
            temporaryPassword: "Client-Pass-5678!",
          },
        }),
      },
      env,
    );
    expect(projBRes.status).toBe(201);
    const projB = await projBRes.json<any>();

    // Create independent Reviewer Admin (separation of duties prevents creator self-approval)
    const revCreateRes = await app.request("http://localhost/api/admin/users", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        fullName: "Reviewer Admin",
        email: "reviewer.admin@local.test",
        role: "ADMIN", salaryPaise: 100000,
        password: "Reviewer-Admin-2026!",
        mustChangePassword: false,
      }),
    }, env);
    expect(revCreateRes.status).toBe(201);
    const revLoginRes = await requestFixtureLogin(app, env, { identifier: "reviewer.admin@local.test", password: "Reviewer-Admin-2026!", portal: "ADMIN" });
    expect(revLoginRes.status).toBe(200);
    const revHeaders = {
      Cookie: `tavattam_session=${parseCookie(revLoginRes.headers.get("Set-Cookie"))}`,
      "X-CSRF-Token": ((await revLoginRes.json()) as any).csrfToken,
      "Content-Type": "application/json",
    };

    // Client approves Project A to activate Stage 1
    const grantProjectApproval = env.DB.raw.prepare(`UPDATE client_portal_permissions SET enabled = 1
      WHERE client_id = (SELECT client_id FROM project_clients WHERE project_id = ? AND is_primary = 1)
        AND permission_key = 'project_approval'`);
    grantProjectApproval.run(projA.id);
    grantProjectApproval.run(projB.id);
    const clientA = await loginClient(env, "client.a@example.com", "Client-Pass-1234!");
    const appA = await app.request(
      `http://localhost/api/projects/${projA.id}/approve`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${clientA.cookie}`,
          "X-CSRF-Token": clientA.csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approve A",
        }),
      },
      env,
    );
    expect(appA.status).toBe(200);

    // Client approves Project B to activate Stage 1
    const clientB = await loginClient(env, "client.b@example.com", "Client-Pass-5678!");
    const appB = await app.request(
      `http://localhost/api/projects/${projB.id}/approve`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${clientB.cookie}`,
          "X-CSRF-Token": clientB.csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approve B",
        }),
      },
      env,
    );
    expect(appB.status).toBe(200);

    // Retrieve created stages for Project A
    const stagesARes = await app.request(
      `http://localhost/api/site/stages/${projA.id}`,
      { headers: supA.headers },
      env,
    );
    expect(stagesARes.status).toBe(200);
    const stagesA = await stagesARes.json<any>();
    const stageA1 = stagesA.stages[0];

    // Retrieve created stages for Project B
    const stagesBRes = await app.request(
      `http://localhost/api/site/stages/${projB.id}`,
      { headers: supB.headers },
      env,
    );
    expect(stagesBRes.status).toBe(200);
    const stagesB = await stagesBRes.json<any>();
    const stageB1 = stagesB.stages[0];

    // =========================================================================
    // CHECK 1: Ordinary employee without assignment cannot access supervisor ops
    // =========================================================================
    const unassignedProjectRes = await app.request(
      `http://localhost/api/site/projects/${projA.id}`,
      { headers: unassigned.headers },
      env,
    );
    expect([403, 404]).toContain(unassignedProjectRes.status);

    const form = new FormData();
    form.set("actualCompletionDate", "2026-11-02");
    form.set("remarks", "Attempted by unassigned user");
    form.set("idempotencyKey", crypto.randomUUID());

    const unassignedSubmitRes = await app.request(
      `http://localhost/api/site/stages/${projA.id}/${stageA1.id}/submissions`,
      {
        method: "POST",
        headers: unassigned.headers,
        body: form,
      },
      env,
    );
    expect(unassignedSubmitRes.status).toBe(403);
    const unassignedSubmitErr = await unassignedSubmitRes.json<any>();
    expect(unassignedSubmitErr.error.code).toBe("NOT_ASSIGNED_TO_PROJECT");

    // =========================================================================
    // CHECK 2: Having user.role === "EMPLOYEE" alone never grants elevated access
    // =========================================================================
    const unassignedReviewRes = await app.request(
      `http://localhost/api/site/reviews/stages/${crypto.randomUUID()}`,
      {
        method: "POST",
        headers: unassigned.headers,
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "Illegitimate approval attempt",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect([403, 404]).toContain(unassignedReviewRes.status);

    // =========================================================================
    // CHECK 3: Cross-Project Isolation (Site Supervisor on A cannot access B)
    // =========================================================================
    const supAonProjB = await app.request(
      `http://localhost/api/site/projects/${projB.id}`,
      { headers: supA.headers },
      env,
    );
    expect(supAonProjB.status).toBe(404);
    const supAonProjBErr = await supAonProjB.json<any>();
    expect(supAonProjBErr.error.code).toBe("PROJECT_NOT_FOUND");

    const supAReportB = await app.request(
      "http://localhost/api/site/reports",
      {
        method: "POST",
        headers: { ...supA.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: projB.id,
          projectStageId: stageB1.id,
          reportDate: "2026-11-02",
          workCompleted: "Excavation",
          workInProgress: "Footing",
          labourCount: 5,
          nextDayPlan: "Concrete pour",
          status: "SUBMITTED",
        }),
      },
      env,
    );
    expect(supAReportB.status).toBe(404);
    const supAReportBErr = await supAReportB.json<any>();
    expect(supAReportBErr.error.code).toBe("PROJECT_NOT_FOUND");

    // =========================================================================
    // CHECK 4: Cross-Project Isolation (Civil Engineer on A cannot approve B)
    // =========================================================================
    // Submit stage completion on Project B legitimately as supB (authorized for stageTemplate)
    env.DB.raw.prepare(
      "INSERT OR IGNORE INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES (?, ?, ?)",
    ).run(crypto.randomUUID(), supB.employeeId, stageTemplate.id);

    const formB = new FormData();
    formB.set("actualCompletionDate", "2026-11-02");
    formB.set("remarks", "Project B Stage 1 done");
    formB.set("idempotencyKey", crypto.randomUUID());

    const submitBRes = await app.request(
      `http://localhost/api/site/stages/${projB.id}/${stageB1.id}/submissions`,
      {
        method: "POST",
        headers: supB.headers,
        body: formB,
      },
      env,
    );
    expect(submitBRes.status).toBe(201);
    const submissionB = await submitBRes.json<any>();

    // Engineer on Project A attempts to approve Project B's submission -> denied (403 FORBIDDEN, admin-only review)
    const engAonBRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionB.id}`,
      {
        method: "POST",
        headers: { ...engA.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "Unauthorized cross-project approval attempt",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(engAonBRes.status).toBe(403);
    const engAonBErr = await engAonBRes.json<any>();
    expect(engAonBErr.error.code).toBe("FORBIDDEN");

    // Engineer on Project A also cannot view Project B's stage hierarchy -> 404 PROJECT_NOT_FOUND
    const engAStagesB = await app.request(
      `http://localhost/api/site/stages/${projB.id}`,
      { headers: engA.headers },
      env,
    );
    expect(engAStagesB.status).toBe(404);
    expect((await engAStagesB.json<any>()).error.code).toBe("PROJECT_NOT_FOUND");

    // =========================================================================
    // CHECK 5: Removed or Inactive assignment immediately revokes access
    // =========================================================================
    // Verify supA has access to Project A before removal
    const beforeRemoval = await app.request(
      `http://localhost/api/site/projects/${projA.id}`,
      { headers: supA.headers },
      env,
    );
    expect(beforeRemoval.status).toBe(200);

    // Remove supA's assignment from Project A (set removed_at)
    env.DB.raw.exec(
      `UPDATE project_employee_assignments SET removed_at = CURRENT_TIMESTAMP WHERE project_id = '${projA.id}' AND employee_id = '${supA.employeeId}'`,
    );

    // supA attempts to access Project A now that assignment is removed
    const afterRemoval = await app.request(
      `http://localhost/api/site/projects/${projA.id}`,
      { headers: supA.headers },
      env,
    );
    expect(afterRemoval.status).toBe(404);
    const afterRemovalErr = await afterRemoval.json<any>();
    expect(afterRemovalErr.error.code).toBe("PROJECT_NOT_FOUND");

    // =========================================================================
    // CHECK 7: Wrong assignment role (assigned as SITE_ENGINEER, not SITE_SUPERVISOR)
    // =========================================================================
    const engUser = await createEmployeeAndLogin(env, adminHeaders, "Site Eng", "site.eng@example.com", "SITE_ENGINEER");
    // Assign to Project A as SITE_ENGINEER
    const adminUser = env.DB.raw.prepare("SELECT id FROM users WHERE email = 'admin@local.test'").get() as any;
    env.DB.raw.exec(
      `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
       VALUES ('${crypto.randomUUID()}', '${projA.id}', '${engUser.employeeId}', 'SITE_ENGINEER', '${adminUser.id}')`
    );

    // Attempt to access Supervisor-specific endpoint on Project A
    const wrongRoleRes = await app.request(
      `http://localhost/api/site/projects/${projA.id}`,
      { headers: engUser.headers },
      env,
    );
    expect([403, 404]).toContain(wrongRoleRes.status);

    // =========================================================================
    // CHECK 8: Admin roles retain full administrative access
    // =========================================================================
    const adminStages = await app.request(
      `http://localhost/api/site/stages/${projA.id}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(adminStages.status).toBe(200);
  });
});
