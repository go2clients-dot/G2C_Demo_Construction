import { hashPassword } from "../lib/crypto";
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

describe("Project Drafts & Client Auto-Fill API", () => {
  it("supports saving drafts on every step, auto-filling clients, removing passwords, and finalizing drafts", async () => {
    const env = createTestEnv();

    // 1. Setup admin and login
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

    const adminLogin = await loginHelper(
      env,
      "admin@local.test",
      "Admin-Permanent-2026!",
      "ADMIN",
    );
    expect(adminLogin.res.status).toBe(200);

    const headers = {
      Cookie: `tavattam_session=${adminLogin.cookie}`,
      "X-CSRF-Token": adminLogin.csrfToken,
      "Content-Type": "application/json",
    };

    // Seed stage templates, employees, clients
    const dept = await env.DB.prepare("SELECT id FROM departments LIMIT 1").first() as any;
    const deptId = dept?.id || "dept-1";
    await env.DB.prepare(
      "INSERT INTO stage_templates (id, name, code, default_order, department_id, is_active) VALUES ('stage-1', 'Foundation Drafting', 'FND', 1, ?, 1)"
    ).bind(deptId).run();
    await env.DB.prepare(
      "INSERT INTO users (id, email, password_hash, role, display_name, is_active) VALUES ('user-emp-1', 'emp1@test.local', 'hash', 'SITE_ENGINEER', 'Emp One', 1)"
    ).run();
    const empId = "11111111-1111-4111-8111-111111111111";
    await env.DB.prepare(
      "INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, department_id, employment_status) VALUES (?, 'EMP-001', 'user-emp-1', 'Emp One', 'emp1@test.local', '9876543211', 'Engineer', '2026-01-01', ?, 'ACTIVE')"
    ).bind(empId, deptId).run();

    // Existing client
    const clientPassword = "Client-Password-2026!";
    const clientPasswordHash = await hashPassword(clientPassword);
    await env.DB.prepare(
      "INSERT INTO users (id, email, password_hash, role, display_name, is_active) VALUES ('user-client-1', 'client1@test.local', ?, 'CLIENT', 'Alice Client', 1)"
    ).bind(clientPasswordHash).run();
    await env.DB.prepare(
      "INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES ('client-1', 'CL-001', 'user-client-1', 'Alice Client', 'client1@test.local', '9876543210')"
    ).run();

    // 2. Test GET /api/projects/clients
    const clientsRes = await app.request("http://localhost/api/projects/clients", { method: "GET", headers }, env);
    expect(clientsRes.status).toBe(200);
    const clientsData = (await clientsRes.json()) as any;
    expect(clientsData.items.length).toBeGreaterThanOrEqual(1);
    const foundClient = clientsData.items.find((c: any) => c.email === "client1@test.local");
    expect(foundClient).toBeTruthy();
    expect(foundClient.fullName).toBe("Alice Client");
    expect(foundClient.contactNumber).toBe("9876543210");

    // 3. Save Draft on Step 1 (Project Details) with incomplete data
    const step1DraftRes = await app.request("http://localhost/api/projects/drafts", {
      method: "POST",
      headers,
      body: JSON.stringify({
        step: 0,
        formData: {
          name: "Villa Oceanview",
          projectType: "Residential",
          agreedValue: "5000000",
        },
      }),
    }, env);
    expect(step1DraftRes.status).toBe(201);
    const step1DraftData = (await step1DraftRes.json()) as any;
    expect(step1DraftData.id).toBeTruthy();
    const draftId = step1DraftData.id;

    // 4. Update Draft on Step 2 (Departments & Team) — same draftId, no duplicates!
    const step2DraftRes = await app.request(`http://localhost/api/projects/drafts/${draftId}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        step: 1,
        formData: {
          name: "Villa Oceanview",
          projectType: "Residential",
          agreedValue: "5000000",
          address: "123 Beach Road, Goa",
          departmentIds: [deptId],
          assignments: [{ employeeId: empId, role: "SITE_ENGINEER" }],
        },
      }),
    }, env);
    expect(step2DraftRes.status).toBe(200);

    // Verify only ONE draft exists with this id
    const draftInDb = await env.DB.prepare("SELECT * FROM project_drafts WHERE id = ?").bind(draftId).first() as any;
    expect(draftInDb).toBeTruthy();
    expect(draftInDb.name).toBe("Villa Oceanview");
    expect(draftInDb.step).toBe(1);

    // 5. Update Draft on Step 3 (Stages)
    const step3DraftRes = await app.request(`http://localhost/api/projects/drafts/${draftId}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        step: 2,
        formData: {
          name: "Villa Oceanview",
          projectType: "Residential",
          agreedValue: "5000000",
          address: "123 Beach Road, Goa",
          departmentIds: [deptId],
          assignments: [{ employeeId: empId, role: "SITE_ENGINEER" }],
          stageTemplateIds: ["stage-1"],
        },
      }),
    }, env);
    expect(step3DraftRes.status).toBe(200);

    // 6. Update Draft on Step 4 (Client selection - existing client auto-filled)
    const step4DraftRes = await app.request(`http://localhost/api/projects/drafts/${draftId}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        step: 3,
        formData: {
          name: "Villa Oceanview",
          projectType: "Residential",
          agreedValue: "5000000",
          address: "123 Beach Road, Goa",
          departmentIds: [deptId],
          assignments: [{ employeeId: empId, role: "SITE_ENGINEER" }],
          stageTemplateIds: ["stage-1"],
          existingClientId: "client-1",
          clientName: "Alice Client",
          clientEmail: "client1@test.local",
          clientContact: "9876543210",
        },
      }),
    }, env);
    expect(step4DraftRes.status).toBe(200);

    // 7. Verify GET /api/projects/drafts/:id restores all data
    const getDraftRes = await app.request(`http://localhost/api/projects/drafts/${draftId}`, { method: "GET", headers }, env);
    expect(getDraftRes.status).toBe(200);
    const getDraftData = (await getDraftRes.json()) as any;
    expect(getDraftData.draft.id).toBe(draftId);
    expect(getDraftData.draft.step).toBe(3);
    expect(getDraftData.draft.formData.clientName).toBe("Alice Client");
    expect(getDraftData.draft.formData.existingClientId).toBe("client-1");

    // 8. Verify draft appears in GET /api/projects and GET /api/projects?status=DRAFT
    const projectsListRes = await app.request("http://localhost/api/projects", { method: "GET", headers }, env);
    expect(projectsListRes.status).toBe(200);
    const projectsListData = (await projectsListRes.json()) as any;
    const draftInList = projectsListData.items.find((p: any) => p.id === draftId);
    expect(draftInList).toBeTruthy();
    expect(draftInList.status).toBe("DRAFT");
    expect(draftInList.name).toBe("Villa Oceanview");

    const draftFilteredRes = await app.request("http://localhost/api/projects?status=DRAFT", { method: "GET", headers }, env);
    expect(draftFilteredRes.status).toBe(200);
    const draftFilteredData = (await draftFilteredRes.json()) as any;
    expect(draftFilteredData.items.length).toBeGreaterThanOrEqual(1);
    expect(draftFilteredData.items[0].status).toBe("DRAFT");

    // 9. Verify client CANNOT see drafts
    const clientLogin = await loginHelper(env, "client1@test.local", clientPassword, "CLIENT");
    const clientHeaders = {
      Cookie: `tavattam_session=${clientLogin.cookie}`,
      "X-CSRF-Token": clientLogin.csrfToken,
    };
    const clientProjectsRes = await app.request("http://localhost/api/projects", { method: "GET", headers: clientHeaders }, env);
    const clientProjectsData = (await clientProjectsRes.json()) as any;
    const draftFoundByClient = (clientProjectsData.items || []).find((p: any) => p.id === draftId || p.status === "DRAFT");
    expect(draftFoundByClient).toBeFalsy();

    // 10. Complete project from draft (Step 5 Review -> Create Project)
    const createRes = await app.request("http://localhost/api/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({
        draftId,
        name: "Villa Oceanview",
        projectType: "Residential",
        projectTypeId: "pt_residential",
        address: "123 Beach Road, Goa",
        siteLatitude: 15.2993,
        siteLongitude: 74.124,
        agreedValuePaise: 500000000,
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        departmentIds: [deptId],
        stageTemplateIds: ["stage-1"],
        assignments: [{ employeeId: empId, role: "SITE_ENGINEER" }],
        client: {
          existingClientId: "client-1",
          fullName: "Alice Client",
          email: "client1@test.local",
          contactNumber: "9876543210",
        },
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const createData = (await createRes.json()) as any;
    expect(createData.id).toBeTruthy();

    // Verify draft was deleted after project creation
    const draftCheckAfterCreate = await env.DB.prepare("SELECT * FROM project_drafts WHERE id = ?").bind(draftId).first();
    expect(draftCheckAfterCreate).toBeNull();

    // Saved drafts coexist with completed projects in both listing paths.
    const draftCases = [
      { name: "Grouped budget", agreedValue: "50,00,000", expectedPaise: 500000000 },
      { name: "Plain budget", agreedValue: "5000000", expectedPaise: 500000000 },
      { name: "Incomplete budget", expectedPaise: 0 },
      { name: "Null budget", agreedValue: null, expectedPaise: 0 },
      { name: "Invalid budget", agreedValue: "50,0,000", expectedPaise: null },
    ];
    const savedDrafts: Array<{ id: string; expectedPaise: number | null }> = [];
    for (const draftCase of draftCases) {
      const save = await app.request("http://localhost/api/projects/drafts", {
        method: "POST", headers,
        body: JSON.stringify({ step: 0, formData: { name: draftCase.name, agreedValue: draftCase.agreedValue } }),
      }, env);
      expect(save.status).toBe(201);
      savedDrafts.push({ id: ((await save.json()) as any).id, expectedPaise: draftCase.expectedPaise });
    }
    for (const url of ["http://localhost/api/projects", "http://localhost/api/projects?status=DRAFT"]) {
      const response = await app.request(url, { method: "GET", headers }, env);
      expect(response.status).toBe(200);
      const listing = (await response.json()) as any;
      for (const draft of savedDrafts) {
        expect(listing.items.find((item: any) => item.id === draft.id)).toMatchObject({
          status: "DRAFT", agreedValuePaise: draft.expectedPaise, balancePaise: draft.expectedPaise,
        });
      }
      if (!url.includes("status=DRAFT")) {
        expect(listing.items.some((item: any) => item.id === createData.id)).toBe(true);
      }
    }

    // Verify existing client's password was NOT changed or corrupted
    const clientUserCheck = await env.DB.prepare("SELECT password_hash FROM users WHERE id = 'user-client-1'").first() as any;
    expect(clientUserCheck.password_hash).toBe(clientPasswordHash);

    // 11. Test standalone draft creation and deletion
    const draftToDeleteRes = await app.request("http://localhost/api/projects/drafts", {
      method: "POST",
      headers,
      body: JSON.stringify({
        step: 0,
        formData: { name: "Temporary Scratch Project" },
      }),
    }, env);
    expect(draftToDeleteRes.status).toBe(201);
    const deleteTargetId = ((await draftToDeleteRes.json()) as any).id;

    const deleteRes = await app.request(`http://localhost/api/projects/drafts/${deleteTargetId}`, {
      method: "DELETE",
      headers,
    }, env);
    expect(deleteRes.status).toBe(200);

    const deletedCheck = await env.DB.prepare("SELECT * FROM project_drafts WHERE id = ?").bind(deleteTargetId).first();
    expect(deletedCheck).toBeNull();
  });
});
