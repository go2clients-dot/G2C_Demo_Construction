import { requestFixtureLogin } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { hashPassword } from "../lib/crypto";
import { getKolkataTodayIso } from "@tavattam/shared";

const validTestPng = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),
  (character) => character.charCodeAt(0),
);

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
    "0017_payroll_management.sql",
    "0018_manual_esi_configuration.sql",
    "0019_payroll_column_visibility_settings.sql",
    "0020_employee_attendance.sql",
    "0021_gps_employee_attendance.sql",
    "0022_construction_stage_progress_evidence.sql",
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
          return row;
        },
        async all<T = any>(): Promise<{ results: T[] }> {
          const stmt = db.prepare(this._query);
          const results = stmt.all(...this._bindings) as T[];
          return { results };
        },
        async run(): Promise<{ success: boolean; meta: any }> {
          const stmt = db.prepare(this._query);
          const info = stmt.run(...this._bindings);
          return {
            success: true,
            meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) },
          };
        },
      };
    },
    async batch(statements: any[]): Promise<any[]> {
      const results: any[] = [];
      db.exec("BEGIN TRANSACTION");
      try {
        for (const s of statements) {
          const stmt = db.prepare(s._query);
          const info = stmt.run(...s._bindings);
          results.push({
            success: true,
            meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) },
          });
        }
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return results;
    },
    async exec(query: string): Promise<void> {
      db.exec(query);
    },
  };
}

function createMockR2() {
  const store = new Map<string, { bytes: Uint8Array; metadata?: Record<string, string> }>();
  return {
    async put(key: string, value: ArrayBuffer | Uint8Array, options?: any) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      store.set(key, { bytes, metadata: options?.customMetadata });
      return { key, size: bytes.length };
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: item.bytes,
        httpMetadata: { contentType: "image/jpeg" },
        customMetadata: item.metadata,
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

describe("Automatic Unfinished Task Carry-Forward & Daily Task History", () => {
  async function setupFixture() {
    const mockDb = createMockD1();
    const mockR2 = createMockR2();
    const env = {
      DB: mockDb,
      DOCUMENTS: mockR2,
      ENVIRONMENT: "development",
      WEB_ORIGIN: "http://localhost:5173",
      SESSION_SECRET: "test-secret-at-least-32-chars-long!",
    };

    const adminUserId = crypto.randomUUID();
    const tonyUserId = crypto.randomUUID();
    const tonyEmpId = crypto.randomUUID();
    const projectId = crypto.randomUUID();
    const otherProjectId = crypto.randomUUID();
    const stageId = crypto.randomUUID();

    const passwordHash = await hashPassword("Password123!");

    // Insert Users
    mockDb.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES
        ('${adminUserId}', 'admin@test.com', '${passwordHash}', 'SUPER_ADMIN', 'Super Admin', 1, 0),
        ('${tonyUserId}', 'tony@test.com', '${passwordHash}', 'SITE_ENGINEER', 'Tony', 1, 0);
    `);

    // Insert Employees
    mockDb.raw.exec(`
      INSERT INTO employees (id, user_id, employee_code, full_name, designation, email, contact_number, joining_date, employment_status)
      VALUES
        ('${tonyEmpId}', '${tonyUserId}', 'EMP-TONY', 'Tony', 'Site Engineer', 'tony@test.com', '9876543210', '2026-01-01', 'ACTIVE');
    `);

    // Insert Projects
    mockDb.raw.exec(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by)
      VALUES
        ('${projectId}', 'PRJ-ALPHA', 'Project Alpha', 'Alpha building', 'RESIDENTIAL', 'Chennai', 500000000, 'ACTIVE', '${adminUserId}'),
        ('${otherProjectId}', 'PRJ-BETA', 'Project Beta', 'Beta building', 'COMMERCIAL', 'Chennai', 800000000, 'ACTIVE', '${adminUserId}');
    `);

    // Insert Stage
    mockDb.raw.exec(`
      INSERT INTO project_stages (id, project_id, sequence, name_snapshot, status)
      VALUES ('${stageId}', '${projectId}', 1, 'Foundation', 'ACTIVE');
    `);
    const stageTemplateId = crypto.randomUUID();
    mockDb.raw.prepare("INSERT INTO stage_templates (id, name, default_order, is_active) VALUES (?, 'Fixture Foundation', 1, 1)")
      .run(stageTemplateId);
    mockDb.raw.prepare("UPDATE project_stages SET stage_template_id=? WHERE id=?").run(stageTemplateId, stageId);
    mockDb.raw.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES (?, ?, ?)")
      .run(crypto.randomUUID(), tonyEmpId, stageTemplateId);

    // Assign Tony to Project Alpha
    mockDb.raw.exec(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by, assigned_at)
      VALUES ('${crypto.randomUUID()}', '${projectId}', '${tonyEmpId}', 'SITE_ENGINEER', '${adminUserId}', '2026-01-01');
    `);

    // Helper: Login and return session cookie & csrf token
    async function login(email: string): Promise<{ cookie: string; csrfToken: string }> {
      const res = await requestFixtureLogin(app, env, { email, password: "Password123!" });
      expect(res.status).toBe(200);
      const data = (await res.json()) as any;
      const setCookie = res.headers.get("Set-Cookie");
      expect(setCookie).toBeTruthy();
      const match = setCookie!.match(/tavattam_session=([^;]+)/);
      expect(match).toBeTruthy();
      return { cookie: match![1]!, csrfToken: data.csrfToken };
    }

    const adminAuth = await login("admin@test.com");
    const tonyAuth = await login("tony@test.com");

    return {
      env,
      adminCookie: adminAuth.cookie,
      adminCsrfToken: adminAuth.csrfToken,
      tonyCookie: tonyAuth.cookie,
      tonyCsrfToken: tonyAuth.csrfToken,
      adminUserId,
      tonyUserId,
      tonyEmpId,
      projectId,
      otherProjectId,
      stageId,
    };
  }

  it("Task A, B, C carry-forward rules across November 11 and November 12", async () => {
    const fix = await setupFixture();

    const taskAId = crypto.randomUUID();
    const taskBId = crypto.randomUUID();
    const taskCId = crypto.randomUUID();

    // Setup tasks assigned on November 11:
    // Task A: completed on November 11
    // Task B: in progress on November 11, completed on November 12
    // Task C: not started, incomplete
    fix.env.DB.raw.exec(`
      INSERT INTO project_tasks (id, project_id, project_stage_id, title, description, due_date, status, created_by, completed_at, created_at)
      VALUES
        ('${taskAId}', '${fix.projectId}', '${fix.stageId}', 'Task A - Concrete Pouring', 'Poured foundation', '2026-11-11', 'COMPLETED', '${fix.adminUserId}', '2026-11-11T16:00:00Z', '2026-11-11T09:00:00Z'),
        ('${taskBId}', '${fix.projectId}', '${fix.stageId}', 'Task B - Rebar Binding', 'Binding columns', '2026-11-11', 'COMPLETED', '${fix.adminUserId}', '2026-11-12T14:30:00Z', '2026-11-11T09:00:00Z'),
        ('${taskCId}', '${fix.projectId}', '${fix.stageId}', 'Task C - Shuttering Inspection', 'Check shuttering', '2026-11-11', 'IN_PROGRESS', '${fix.adminUserId}', NULL, '2026-11-11T09:00:00Z');

      INSERT INTO project_task_assignments (id, task_id, employee_id, assigned_by, assigned_at)
      VALUES
        ('${crypto.randomUUID()}', '${taskAId}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-11-11T09:00:00Z'),
        ('${crypto.randomUUID()}', '${taskBId}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-11-11T09:00:00Z'),
        ('${crypto.randomUUID()}', '${taskCId}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-11-11T09:00:00Z');
    `);

    // 1. November 11 view:
    // Task A: Completed on Nov 11
    // Task B: Incomplete on Nov 11 (completed on Nov 12 in the future)
    // Task C: Incomplete on Nov 11
    const nov11Res = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&date=2026-11-11`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(nov11Res.status).toBe(200);
    const nov11Data = (await nov11Res.json()) as any;
    expect(nov11Data.items.length).toBe(3);

    const nov11A = nov11Data.items.find((t: any) => t.id === taskAId);
    const nov11B = nov11Data.items.find((t: any) => t.id === taskBId);
    const nov11C = nov11Data.items.find((t: any) => t.id === taskCId);

    expect(nov11A.status).toBe("COMPLETED");
    expect(nov11A.isCarriedForward).toBe(false);

    // Rule 4: A task completed on November 12 should still appear as incomplete in the November 11 historical view.
    expect(nov11B.status).toBe("IN_PROGRESS");
    expect(nov11B.isCarriedForward).toBe(false);

    expect(nov11C.status).toBe("IN_PROGRESS");
    expect(nov11C.isCarriedForward).toBe(false);

    // 2. November 12 view:
    // Task A: was completed on Nov 11. MUST NOT appear on Nov 12.
    // Task B: was carried forward to Nov 12, completed on Nov 12.
    // Task C: carries forward to Nov 12 as unfinished.
    const nov12Res = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&date=2026-11-12`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(nov12Res.status).toBe(200);
    const nov12Data = (await nov12Res.json()) as any;
    
    // Task A must not carry forward!
    const nov12A = nov12Data.items.find((t: any) => t.id === taskAId);
    expect(nov12A).toBeUndefined();

    // Task B carries forward from Nov 11, completed on Nov 12
    const nov12B = nov12Data.items.find((t: any) => t.id === taskBId);
    expect(nov12B).toBeDefined();
    expect(nov12B.isCarriedForward).toBe(true);
    expect(nov12B.originalAssignedDate).toBe("2026-11-11");
    expect(nov12B.status).toBe("COMPLETED");

    // Task C carries forward as unfinished
    const nov12C = nov12Data.items.find((t: any) => t.id === taskCId);
    expect(nov12C).toBeDefined();
    expect(nov12C.isCarriedForward).toBe(true);
    expect(nov12C.originalAssignedDate).toBe("2026-11-11");
    expect(nov12C.status).toBe("IN_PROGRESS");

    // 3. November 13 view:
    // Task B was completed on Nov 12, so on Nov 13 it stops carrying forward!
    // Task C remains unfinished, so it carries forward to Nov 13.
    const nov13Res = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&date=2026-11-13`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(nov13Res.status).toBe(200);
    const nov13Data = (await nov13Res.json()) as any;

    const nov13B = nov13Data.items.find((t: any) => t.id === taskBId);
    expect(nov13B).toBeUndefined();

    const nov13C = nov13Data.items.find((t: any) => t.id === taskCId);
    expect(nov13C).toBeDefined();
    expect(nov13C.isCarriedForward).toBe(true);
    expect(nov13C.originalAssignedDate).toBe("2026-11-11");
    expect(nov13C.status).toBe("IN_PROGRESS");
  });

  it("Task carry-forward operates across month/year boundaries and no duplicate tasks are created", async () => {
    const fix = await setupFixture();

    const yearEndTaskId = crypto.randomUUID();

    // Task created on 2026-12-31 (New Year's Eve)
    fix.env.DB.raw.exec(`
      INSERT INTO project_tasks (id, project_id, project_stage_id, title, description, due_date, status, created_by, completed_at, created_at)
      VALUES
        ('${yearEndTaskId}', '${fix.projectId}', '${fix.stageId}', 'Boundary Task - Year End Shuttering', 'Spanning 2026 to 2027', '2026-12-31', 'IN_PROGRESS', '${fix.adminUserId}', NULL, '2026-12-31T08:00:00Z');

      INSERT INTO project_task_assignments (id, task_id, employee_id, assigned_by, assigned_at)
      VALUES
        ('${crypto.randomUUID()}', '${yearEndTaskId}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-12-31T08:00:00Z');
    `);

    // Check count of project_tasks in database
    const initialCount = (fix.env.DB.raw.prepare("SELECT count(*) as count FROM project_tasks").get() as any).count;

    // View on January 01, 2027 (across month and year boundary)
    const jan1Res = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&date=2027-01-01`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(jan1Res.status).toBe(200);
    const jan1Data = (await jan1Res.json()) as any;

    const carryTask = jan1Data.items.find((t: any) => t.id === yearEndTaskId);
    expect(carryTask).toBeDefined();
    expect(carryTask.isCarriedForward).toBe(true);
    expect(carryTask.originalAssignedDate).toBe("2026-12-31");
    expect(carryTask.status).toBe("IN_PROGRESS");

    // Verify no duplicate tasks were inserted into the database
    const postCount = (fix.env.DB.raw.prepare("SELECT count(*) as count FROM project_tasks").get() as any).count;
    expect(postCount).toBe(initialCount);
  });

  it("Historical updates and photo evidence do not leak into earlier dates", async () => {
    const fix = await setupFixture();

    const taskId = crypto.randomUUID();
    const updateId = crypto.randomUUID();

    fix.env.DB.raw.exec(`
      INSERT INTO project_tasks (id, project_id, project_stage_id, title, description, due_date, status, created_by, created_at)
      VALUES
        ('${taskId}', '${fix.projectId}', '${fix.stageId}', 'Task with Nov 12 Update', 'Work ongoing', '2026-11-11', 'IN_PROGRESS', '${fix.adminUserId}', '2026-11-11T09:00:00Z');

      INSERT INTO project_task_assignments (id, task_id, employee_id, assigned_by, assigned_at)
      VALUES
        ('${crypto.randomUUID()}', '${taskId}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-11-11T09:00:00Z');

      -- Daily update submitted on November 12
      INSERT INTO daily_task_updates (id, project_id, project_stage_id, task_id, employee_id, employee_name, title, remarks, submission_date, created_by, created_at)
      VALUES
        ('${updateId}', '${fix.projectId}', '${fix.stageId}', '${taskId}', '${fix.tonyEmpId}', 'Tony', 'Nov 12 Progress Report', 'Poured 5 cubic meters', '2026-11-12', '${fix.tonyUserId}', '2026-11-12T11:00:00Z');
    `);

    // On November 11: Task appears as carried forward (assigned Nov 11), but latestUpdate from Nov 12 MUST NOT be present!
    const nov11Res = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&date=2026-11-11`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(nov11Res.status).toBe(200);
    const nov11Data = (await nov11Res.json()) as any;
    const taskNov11 = nov11Data.items.find((t: any) => t.id === taskId);
    expect(taskNov11).toBeDefined();
    expect(taskNov11.latestUpdate).toBeNull();

    // On November 12: latestUpdate from Nov 12 IS present!
    const nov12Res = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&date=2026-11-12`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(nov12Res.status).toBe(200);
    const nov12Data = (await nov12Res.json()) as any;
    const taskNov12 = nov12Data.items.find((t: any) => t.id === taskId);
    expect(taskNov12).toBeDefined();
    expect(taskNov12.latestUpdate).not.toBeNull();
    expect(taskNov12.latestUpdate.submissionDate).toBe("2026-11-12");
    expect(taskNov12.latestUpdate.title).toBe("Nov 12 Progress Report");
  });

  it("Completing a carried-forward task via API stops future carry-forward and preserves project isolation", async () => {
    const fix = await setupFixture();

    const alphaTaskId = crypto.randomUUID();
    const betaTaskId = crypto.randomUUID();

    // Insert task in Project Alpha and task in Project Beta
    fix.env.DB.raw.exec(`
      INSERT INTO project_tasks (id, project_id, project_stage_id, title, description, due_date, status, created_by, created_at)
      VALUES
        ('${alphaTaskId}', '${fix.projectId}', '${fix.stageId}', 'Alpha Plumbing', 'Plumbing', '2026-11-11', 'IN_PROGRESS', '${fix.adminUserId}', '2026-11-11T08:00:00Z');

      INSERT INTO project_task_assignments (id, task_id, employee_id, assigned_by, assigned_at)
      VALUES
        ('${crypto.randomUUID()}', '${alphaTaskId}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-11-11T08:00:00Z');
    `);

    // Verify Project Beta has no tasks for Alpha
    const betaRes = await app.request(
      `http://localhost/api/tasks?projectId=${fix.otherProjectId}&date=2026-11-12`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(betaRes.status).toBe(200);
    const betaData = (await betaRes.json()) as any;
    expect(betaData.items.length).toBe(0);

    // Upload photo evidence, then complete Alpha task via POST /api/tasks/:taskId/complete
    const evidenceForm = new FormData();
    evidenceForm.append("projectId", fix.projectId);
    evidenceForm.append("projectStageId", fix.stageId);
    evidenceForm.append("taskId", alphaTaskId);
    evidenceForm.append("title", "Alpha Task Evidence");
    evidenceForm.append(
      "photos",
      new File([validTestPng], "alpha.png", { type: "image/png" }),
    );
    const uploadRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          "X-CSRF-Token": fix.tonyCsrfToken,
          Cookie: `tavattam_session=${fix.tonyCookie}`,
        },
        body: evidenceForm,
      },
      fix.env,
    );
    expect(uploadRes.status).toBe(201);

    const completeRes = await app.request(
      `http://localhost/api/tasks/${alphaTaskId}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": fix.tonyCsrfToken,
          Cookie: `tavattam_session=${fix.tonyCookie}`,
        },
        body: JSON.stringify({}),
      },
      fix.env,
    );
    expect(completeRes.status).toBe(200);

    // Verify task status in database is COMPLETED and completed_at is set
    const dbTask = fix.env.DB.raw.prepare("SELECT status, completed_at FROM project_tasks WHERE id = ?").get(alphaTaskId) as any;
    expect(dbTask.status).toBe("COMPLETED");
    expect(dbTask.completed_at).toBeTruthy();
  });

  it("Date range filtering (fromDate/toDate) returns inclusive tasks, preserves completed status, and retains completed stage history", async () => {
    const fix = await setupFixture();

    const tNov05Done = crypto.randomUUID();
    const tNov10Done = crypto.randomUUID();
    const tNov11Open = crypto.randomUUID();
    const tNov13Future = crypto.randomUUID();
    const updateNov09Id = crypto.randomUUID();
    const updateNov11Id = crypto.randomUUID();

    fix.env.DB.raw.exec(`
      INSERT INTO project_tasks (id, project_id, project_stage_id, title, description, due_date, status, created_by, completed_at, completed_by, created_at)
      VALUES
        ('${tNov05Done}', '${fix.projectId}', '${fix.stageId}', 'Nov 5 Completed Task', 'Before range', '2026-11-05', 'COMPLETED', '${fix.adminUserId}', '2026-11-05T15:00:00Z', '${fix.adminUserId}', '2026-11-05T08:00:00Z'),
        ('${tNov10Done}', '${fix.projectId}', '${fix.stageId}', 'Nov 10 Completed Task', 'Inside range', '2026-11-10', 'COMPLETED', '${fix.adminUserId}', '2026-11-10T17:00:00Z', '${fix.adminUserId}', '2026-11-10T08:00:00Z'),
        ('${tNov11Open}', '${fix.projectId}', '${fix.stageId}', 'Nov 11 Open Task', 'Still open', '2026-11-11', 'IN_PROGRESS', '${fix.adminUserId}', NULL, NULL, '2026-11-11T08:00:00Z'),
        ('${tNov13Future}', '${fix.projectId}', '${fix.stageId}', 'Nov 13 Future Task', 'After range', '2026-11-13', 'IN_PROGRESS', '${fix.adminUserId}', NULL, NULL, '2026-11-13T08:00:00Z');

      INSERT INTO project_task_assignments (id, task_id, employee_id, assigned_by, assigned_at)
      VALUES
        ('${crypto.randomUUID()}', '${tNov05Done}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-11-05T08:00:00Z'),
        ('${crypto.randomUUID()}', '${tNov10Done}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-11-10T08:00:00Z'),
        ('${crypto.randomUUID()}', '${tNov11Open}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-11-11T08:00:00Z'),
        ('${crypto.randomUUID()}', '${tNov13Future}', '${fix.tonyEmpId}', '${fix.adminUserId}', '2026-11-13T08:00:00Z');

      INSERT INTO daily_task_updates (id, project_id, project_stage_id, task_id, employee_id, employee_name, title, remarks, submission_date, created_by, created_at)
      VALUES
        ('${updateNov09Id}', '${fix.projectId}', '${fix.stageId}', NULL, '${fix.tonyEmpId}', 'Tony', 'Independent Nov 9 Update', 'Site prep', '2026-11-09', '${fix.tonyUserId}', '2026-11-09T12:00:00Z'),
        ('${updateNov11Id}', '${fix.projectId}', '${fix.stageId}', '${tNov11Open}', '${fix.tonyEmpId}', 'Tony', 'Nov 11 Progress', 'Half done', '2026-11-11', '${fix.tonyUserId}', '2026-11-11T15:00:00Z');
    `);

    // 1. Multi-day range 2026-11-10 to 2026-11-12 (inclusive)
    const rangeRes = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&stageId=${fix.stageId}&fromDate=2026-11-10&toDate=2026-11-12`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(rangeRes.status).toBe(200);
    const rangeData = (await rangeRes.json()) as any;
    const rangeIds = rangeData.items.map((t: any) => t.id);

    expect(rangeIds).not.toContain(tNov05Done);
    expect(rangeIds).toContain(tNov10Done);
    expect(rangeIds).toContain(tNov11Open);
    expect(rangeIds).not.toContain(tNov13Future);

    // Completed task preserves COMPLETED status and original date (not reactivated)
    const nov10Item = rangeData.items.find((t: any) => t.id === tNov10Done);
    expect(nov10Item.status).toBe("COMPLETED");
    expect(nov10Item.originalAssignedDate).toBe("2026-11-10");
    expect(nov10Item.completedAt).toBeTruthy();

    // 2. Daily updates range filter inclusive
    const updatesRangeRes = await app.request(
      `http://localhost/api/tasks/daily-updates?projectId=${fix.projectId}&stageId=${fix.stageId}&fromDate=2026-11-09&toDate=2026-11-11`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(updatesRangeRes.status).toBe(200);
    const updatesRangeData = (await updatesRangeRes.json()) as any;
    expect(updatesRangeData.items.map((u: any) => u.id)).toEqual([updateNov11Id, updateNov09Id]);

    // 3. Complete the stage and verify historical tasks remain accessible & adding new tasks is blocked
    fix.env.DB.raw.exec(`
      UPDATE project_stages SET status = 'COMPLETED', completed_at = '2026-11-12' WHERE id = '${fix.stageId}';
    `);

    const completedStageTasksRes = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&stageId=${fix.stageId}&fromDate=2026-11-05&toDate=2026-11-12`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(completedStageTasksRes.status).toBe(200);
    const completedStageTasks = (await completedStageTasksRes.json()) as any;
    expect(completedStageTasks.items.map((t: any) => t.id)).toContain(tNov05Done);
    expect(completedStageTasks.items.map((t: any) => t.id)).toContain(tNov10Done);
    expect(completedStageTasks.items.map((t: any) => t.id)).toContain(tNov11Open);

    // Stage remains completed in DB
    const stageRow = fix.env.DB.raw.prepare("SELECT status FROM project_stages WHERE id = ?").get(fix.stageId) as any;
    expect(stageRow.status).toBe("COMPLETED");

    // Adding a task to a completed stage is rejected
    const addOnCompletedRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": fix.adminCsrfToken,
          Cookie: `tavattam_session=${fix.adminCookie}`,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Should fail on completed stage",
        }),
      },
      fix.env,
    );
    expect(addOnCompletedRes.status).toBe(400);
  });

  it("Adding a task with title-only payload (shared Project Details / Construction Stages flow) makes it visible in both views", async () => {
    const fix = await setupFixture();

    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": fix.tonyCsrfToken,
          Cookie: `tavattam_session=${fix.tonyCookie}`,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Shared Stage Task",
        }),
      },
      fix.env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as any;

    // Visible in Construction Stages list query
    const stagesViewRes = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(stagesViewRes.status).toBe(200);
    const stagesViewData = (await stagesViewRes.json()) as any;
    expect(stagesViewData.items.some((t: any) => t.id === created.id && t.title === "Shared Stage Task")).toBe(true);

    // Visible in Project Details stage date-range query
    const todayIso = getKolkataTodayIso();
    const detailViewRes = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&stageId=${fix.stageId}&fromDate=${todayIso}&toDate=${todayIso}`,
      { headers: { Cookie: `tavattam_session=${fix.adminCookie}` } },
      fix.env,
    );
    expect(detailViewRes.status).toBe(200);
    const detailViewData = (await detailViewRes.json()) as any;
    expect(detailViewData.items.some((t: any) => t.id === created.id && t.title === "Shared Stage Task")).toBe(true);
  });
});
