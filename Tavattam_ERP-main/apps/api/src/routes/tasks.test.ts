import { requestFixtureLogin } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";

const validTestPng = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),
  (character) => character.charCodeAt(0),
);
import { PLAN_TOKENS } from "../services/plan-validator.service";
import { hashPassword } from "../lib/crypto";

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
          return row as T;
        },
        async all<T = any>(): Promise<{ results: T[] }> {
          const stmt = db.prepare(this._query);
          const results = stmt.all(...this._bindings) as T[];
          return { results };
        },
        async run(): Promise<{ meta: { changes: number } }> {
          const stmt = db.prepare(this._query);
          const info = stmt.run(...this._bindings);
          return { meta: { changes: Number(info.changes) } };
        },
      };
    },
    async batch(statements: any[]): Promise<any[]> {
      const results: any[] = [];
      for (const statement of statements) {
        const stmt = db.prepare(statement._query);
        const binds = (statement._bindings ?? []).map((v: any) =>
          typeof v === "boolean" ? (v ? 1 : 0) : v,
        );
        if (
          statement._query.trim().toUpperCase().startsWith("SELECT") ||
          statement._query.trim().toUpperCase().startsWith("PRAGMA")
        ) {
          results.push({ results: stmt.all(...binds) });
        } else {
          const info = stmt.run(...binds);
          results.push({ meta: { changes: Number(info.changes) } });
        }
      }
      return results;
    },
    async exec(sql: string): Promise<void> {
      db.exec(sql);
    },
  };
}

function createMockR2() {
  const store = new Map<string, { bytes: Uint8Array; metadata: any }>();
  return {
    async put(key: string, value: any, options?: any) {
      const bytes = new Uint8Array(value);
      store.set(key, { bytes, metadata: options?.customMetadata ?? {} });
      return { key, size: bytes.length };
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: item.bytes,
        httpMetadata: { contenttype: "image/png" },
        customMetadata: item.metadata,
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

describe("Daily Task Updates & Task Assignment System", () => {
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
    const ritaUserId = crypto.randomUUID();
    const unassignedUserId = crypto.randomUUID();

    const tonyEmpId = crypto.randomUUID();
    const ritaEmpId = crypto.randomUUID();
    const unassignedEmpId = crypto.randomUUID();

    const projectId = crypto.randomUUID();
    const otherProjectId = crypto.randomUUID();
    const stage1Id = crypto.randomUUID();
    const stage2Id = crypto.randomUUID();

    const passwordHash = await hashPassword("Password123!");

    // Insert Users
    mockDb.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES
        ('${adminUserId}', 'admin@test.com', '${passwordHash}', 'SUPER_ADMIN', 'Super Admin', 1, 0),
        ('${tonyUserId}', 'tony@test.com', '${passwordHash}', 'EMPLOYEE', 'Tony', 1, 0),
        ('${ritaUserId}', 'rita@test.com', '${passwordHash}', 'EMPLOYEE', 'Rita', 1, 0),
        ('${unassignedUserId}', 'unassigned@test.com', '${passwordHash}', 'EMPLOYEE', 'Unassigned User', 1, 0);
    `);

    // Insert Employees
    mockDb.raw.exec(`
      INSERT INTO employees (id, user_id, employee_code, full_name, designation, email, contact_number, joining_date, employment_status)
      VALUES
        ('${tonyEmpId}', '${tonyUserId}', 'EMP-TONY', 'Tony', 'Site Technician', 'tony@test.com', '9876543210', '2026-01-01', 'ACTIVE'),
        ('${ritaEmpId}', '${ritaUserId}', 'EMP-RITA', 'Rita', 'Electrician', 'rita@test.com', '9876543211', '2026-01-01', 'ACTIVE'),
        ('${unassignedEmpId}', '${unassignedUserId}', 'EMP-OTHER', 'Unassigned User', 'Helper', 'unassigned@test.com', '9876543212', '2026-01-01', 'ACTIVE');
    `);

    // Insert Projects
    mockDb.raw.exec(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by)
      VALUES
        ('${projectId}', 'PRJ-VILLA', 'Seaside Villa', 'Luxury villa', 'RESIDENTIAL', 'Goa', 500000000, 'ACTIVE', '${adminUserId}'),
        ('${otherProjectId}', 'PRJ-OTHER', 'Urban Towers', 'Commercial tower', 'COMMERCIAL', 'Mumbai', 800000000, 'ACTIVE', '${adminUserId}');
    `);

    // Insert Stages
    mockDb.raw.exec(`
      INSERT INTO project_stages (id, project_id, name_snapshot, sequence, status)
      VALUES
        ('${stage1Id}', '${projectId}', 'Foundation & Plinth', 1, 'ACTIVE'),
        ('${stage2Id}', '${projectId}', 'Brick Masonry', 2, 'ACTIVE');
    `);

    // Assign Tony and Rita to project, but NOT unassignedEmpId
    mockDb.raw.exec(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES
        ('${crypto.randomUUID()}', '${projectId}', '${tonyEmpId}', 'EMPLOYEE', '${adminUserId}'),
        ('${crypto.randomUUID()}', '${projectId}', '${ritaEmpId}', 'EMPLOYEE', '${adminUserId}');
    `);

    // Operational tests use explicitly assigned stages. Individual tests can replace or remove these assignments.
    for (const [sequence, stageId] of [stage1Id, stage2Id].entries()) {
      const templateId = crypto.randomUUID();
      mockDb.raw.prepare("INSERT INTO stage_templates (id, name, default_order, is_active) VALUES (?, ?, ?, 1)")
        .run(templateId, `Fixture stage ${sequence + 1}`, sequence + 1);
      mockDb.raw.prepare("UPDATE project_stages SET stage_template_id=? WHERE id=?").run(templateId, stageId);
      for (const employeeId of [tonyEmpId, ritaEmpId]) {
        mockDb.raw.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES (?, ?, ?)")
          .run(crypto.randomUUID(), employeeId, templateId);
      }
    }

    // Grant update_task module to Tony and Rita
    mockDb.raw.exec(`
      INSERT INTO user_module_permissions (id, user_id, module_id)
      VALUES
        ('${crypto.randomUUID()}', '${tonyUserId}', 'update_task'),
        ('${crypto.randomUUID()}', '${tonyUserId}', 'projects'),
        ('${crypto.randomUUID()}', '${ritaUserId}', 'update_task'),
        ('${crypto.randomUUID()}', '${ritaUserId}', 'projects');
    `);

    async function login(email: string) {
      const res = await requestFixtureLogin(app, env, { email, password: "Password123!" });
      const cookie = res.headers.get("set-cookie") ?? "";
      const match = cookie.match(/tavattam_session=([^;]+)/);
      const sessionCookie = match ? match[1] : "";
      const body = (await res.json()) as any;
      return {
        cookie: sessionCookie,
        csrfToken: body.csrfToken,
        user: body.user,
      };
    }

    return {
      env,
      mockDb,
      mockR2,
      projectId,
      otherProjectId,
      stage1Id,
      stage2Id,
      adminUserId,
      tonyUserId,
      tonyEmpId,
      ritaEmpId,
      unassignedEmpId,
      login,
    };
  }

  it("1. allows authorized user to create tasks, and rejects assigning employees outside the project", async () => {
    const { env, mockDb, login, projectId, stage1Id, stage2Id, tonyEmpId, ritaEmpId, unassignedEmpId } = await setupFixture();
    const admin = await login("admin@test.com");

    // Case A: Assign valid employees (Tony and Rita)
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Install Electrical Conduits",
          description: "Lay conduits according to drawing revision 2",
          employeeIds: [tonyEmpId, ritaEmpId],
          dueDate: "2026-11-20",
          priority: "HIGH",
        }),
      },
      env,
    );

    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as any;
    expect(createBody.status).toBe("IN_PROGRESS");
    expect(createBody.title).toBe("Install Electrical Conduits");

    // Case A2: Create task with title only (no employeeIds) - auto-assigns via project/user context
    const quickCreateRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Quick Stage Task",
        }),
      },
      env,
    );
    expect(quickCreateRes.status).toBe(201);
    const quickCreateBody = (await quickCreateRes.json()) as any;
    expect(quickCreateBody.title).toBe("Quick Stage Task");
    expect(quickCreateBody.status).toBe("IN_PROGRESS");

    // Case B: Attempt assigning an employee who is not assigned to the project
    const invalidAssignRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Invalid Assignment Task",
          employeeIds: [unassignedEmpId],
          priority: "MEDIUM",
        }),
      },
      env,
    );

    expect(invalidAssignRes.status).toBe(422);
    const errBody = (await invalidAssignRes.json()) as any;
    expect(errBody.error.code).toBe("EMPLOYEE_NOT_ASSIGNED_TO_PROJECT");

    // Case C: Rejects creating task on completed or locked stage
    mockDb.raw.exec(`UPDATE project_stages SET status = 'COMPLETED' WHERE id = '${stage2Id}'`);
    const completedStageRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage2Id,
          title: "Task on Completed Stage",
        }),
      },
      env,
    );
    expect(completedStageRes.status).toBe(400);
    const completedErr = (await completedStageRes.json()) as any;
    expect(completedErr.error.code).toBe("STAGE_INELIGIBLE");
  });

  it.each(["BASIC", "STANDARD", "BUSINESS"] as const)("2. allows assigned employee to create authorized stage tasks on %s", async (plan) => {
    const { env, mockDb, login, projectId, otherProjectId, stage1Id, stage2Id, tonyEmpId } = await setupFixture();
    const tony = await login("tony@test.com");
    const unassigned = await login("unassigned@test.com");
    mockDb.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS[plan]);

    const templateId = crypto.randomUUID();
    mockDb.raw.prepare("INSERT INTO stage_templates (id, name, default_order, is_active) VALUES (?, 'Authorized Stage', 1, 1)").run(templateId);
    mockDb.raw.prepare("UPDATE project_stages SET stage_template_id = ?, status = 'LOCKED' WHERE id = ?").run(templateId, stage1Id);
    mockDb.raw.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES (?, ?, ?)").run(crypto.randomUUID(), tonyEmpId, templateId);

    // 1. Tony creates task under authorized project and stage with title only
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Tony Authorized Stage Task",
        }),
      },
      env,
    );

    expect(createRes.status).toBe(201);
    const createData = (await createRes.json()) as any;
    expect(createData.title).toBe("Tony Authorized Stage Task");
    expect(createData.status).toBe("IN_PROGRESS");
    expect(mockDb.raw.prepare("SELECT status FROM project_stages WHERE id = ?").get(stage1Id)).toEqual({ status: "IN_PROGRESS" });
    const detailRes = await app.request(
      `http://localhost/api/projects/${projectId}`,
      { headers: { Cookie: `tavattam_session=${tony.cookie}` } },
      env,
    );
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json<{ stages: { id: string; status: string; assignedToStage: number }[] }>();
    expect(detail.stages.find((stage) => stage.id === stage1Id)).toMatchObject({ status: "IN_PROGRESS", assignedToStage: 1 });

    const assignments = mockDb.raw.prepare("SELECT employee_id employeeId FROM project_task_assignments WHERE task_id = ?").all(createData.id) as any[];
    expect(assignments.some((e: any) => e.employeeId === tonyEmpId)).toBe(true);

    // 2. Tony is restricted from creating tasks on an unrelated project where Tony is not assigned
    const unrelatedRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: JSON.stringify({
          projectId: otherProjectId,
          projectStageId: stage1Id,
          title: "Unauthorized Project Task",
        }),
      },
      env,
    );
    expect([403, 404].includes(unrelatedRes.status)).toBe(true);

    // 3. Unassigned employee cannot create tasks on the project
    const unassignedRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${unassigned.cookie}`,
          "X-CSRF-Token": unassigned.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Unassigned User Task",
        }),
      },
      env,
    );
    expect([403, 404].includes(unassignedRes.status)).toBe(true);

    // 4. Stage-level assignment restrictions are enforced
    // Configure stage templates and restrict Tony to only template A
    const templateAId = crypto.randomUUID();
    const templateBId = crypto.randomUUID();
    mockDb.raw.exec(`
      INSERT INTO stage_templates (id, name, default_order, is_active)
      VALUES
        ('${templateAId}', 'Template A', 1, 1),
        ('${templateBId}', 'Template B', 2, 1);
      UPDATE project_stages SET stage_template_id = '${templateAId}' WHERE id = '${stage1Id}';
      UPDATE project_stages SET stage_template_id = '${templateBId}', status = 'LOCKED' WHERE id = '${stage2Id}';
      INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id)
      VALUES ('${crypto.randomUUID()}', '${tonyEmpId}', '${templateAId}');
    `);

    // Tony creating on stage2 (templateB) should be rejected with 403 STAGE_INELIGIBLE
    const restrictedStageRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage2Id,
          title: "Restricted Stage Task",
        }),
      },
      env,
    );
    expect(restrictedStageRes.status).toBe(403);
    expect(mockDb.raw.prepare("SELECT status FROM project_stages WHERE id = ?").get(stage2Id)).toEqual({ status: "LOCKED" });
    const errBody = (await restrictedStageRes.json()) as any;
    expect(errBody.error.code).toBe("STAGE_INELIGIBLE");

    // 5. Tony creating a task on an Available / unstarted stage succeeds
    const stage3Id = crypto.randomUUID();
    const templateCId = crypto.randomUUID();
    mockDb.raw.exec(`
      INSERT INTO stage_templates (id, name, default_order, is_active)
      VALUES ('${templateCId}', 'Template C', 3, 1);
      INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id)
      VALUES ('${crypto.randomUUID()}', '${tonyEmpId}', '${templateCId}');
      INSERT INTO project_stages (id, project_id, stage_template_id, name_snapshot, sequence, status)
      VALUES ('${stage3Id}', '${projectId}', '${templateCId}', 'Stage 3 Available', 3, 'LOCKED');
    `);
    const availableStageRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage3Id,
          title: "Available Stage Task",
        }),
      },
      env,
    );
    expect(availableStageRes.status).toBe(201);

    // 6. Completed stage blocks task creation
    mockDb.raw.exec(`
      UPDATE project_stages SET status = 'COMPLETED' WHERE id = '${stage3Id}';
    `);
    const completedRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage3Id,
          title: "Completed Stage Task Attempt",
        }),
      },
      env,
    );
    expect(completedRes.status).toBe(400);
    const compBody = (await completedRes.json()) as any;
    expect(compBody.error.code).toBe("STAGE_INELIGIBLE");
  });

  it.each(["BASIC", "STANDARD", "BUSINESS"] as const)("3. saves employee task updates with photo evidence on %s", async (plan) => {
    const { env, mockDb, login, projectId, stage1Id, tonyEmpId } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");
    mockDb.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS[plan]);

    // Create a task for Tony
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Excavation Quality Check",
          employeeIds: [tonyEmpId],
          priority: "MEDIUM",
        }),
      },
      env,
    );
    const task = (await createRes.json()) as any;
    expect(task.status).toBe("IN_PROGRESS");

    // Case A: Submit daily task update WITHOUT photo -> must fail with 422
    const formNoPhoto = new FormData();
    formNoPhoto.append("projectId", projectId);
    formNoPhoto.append("projectStageId", stage1Id);
    formNoPhoto.append("taskId", task.id);
    formNoPhoto.append("remarks", "Trying to submit without photo");

    const noPhotoRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: formNoPhoto,
      },
      env,
    );

    expect(noPhotoRes.status).toBe(422);
    const noPhotoErr = (await noPhotoRes.json()) as any;
    expect(noPhotoErr.error.code).toBe("PHOTO_REQUIRED");

    // Case B: Submit daily task update WITH photo and blank title -> must generate "Tony - DD-MM-YYYY"
    const photoFile = new File([validTestPng], "site_work.png", {
      type: "image/png",
    });

    const formWithPhoto = new FormData();
    formWithPhoto.append("projectId", projectId);
    formWithPhoto.append("projectStageId", stage1Id);
    formWithPhoto.append("taskId", task.id);
    formWithPhoto.append("remarks", "Foundation trenches inspected and approved");
    formWithPhoto.append("photos", photoFile);

    const submitRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: formWithPhoto,
      },
      env,
    );

    expect(submitRes.status).toBe(201);
    const submitBody = (await submitRes.json()) as any;
    expect(submitBody.employeeName).toBe("Tony");
    // Title auto-generated format: "Tony - DD-MM-YYYY"
    expect(submitBody.title).toMatch(/^Tony - \d{2}-\d{2}-\d{4}$/);
    expect(submitBody.photoCount).toBe(1);

    const taskGetRes = await app.request(
      `http://localhost/api/tasks/${task.id}`,
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
        },
      },
      env,
    );
    const taskGet = (await taskGetRes.json()) as any;
    expect(taskGet.task.status).toBe("IN_PROGRESS");
    expect(taskGet.dailyUpdates.length).toBe(1);
    expect(taskGet.dailyUpdates[0].photos.length).toBe(1);

    const completeRes = await app.request(
      `http://localhost/api/tasks/${task.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
      },
      env,
    );
    expect(completeRes.status).toBe(200);
    const taskAfterCompleteRes = await app.request(
      `http://localhost/api/tasks/${task.id}`,
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${tony.cookie}` },
      },
      env,
    );
    const taskAfterComplete = (await taskAfterCompleteRes.json()) as any;
    expect(taskAfterComplete.task.status).toBe("COMPLETED");
    expect(taskAfterComplete.task.completedAt).toBeTruthy();
  });

  it("keeps unassigned stages and evidence visible without granting write or rework access", async () => {
    const { env, mockDb, login, projectId, stage1Id, stage2Id, tonyEmpId, tonyUserId, ritaEmpId } = await setupFixture();
    mockDb.raw.prepare("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'manage_stages')")
      .run(crypto.randomUUID(), tonyUserId);
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");
    const outsider = await login("unassigned@test.com");
    const request = (session: typeof tony, path: string, method = "GET", body?: Record<string, unknown> | FormData) =>
      app.request(`http://localhost/api${path}`, {
        method,
        headers: {
          Cookie: `tavattam_session=${session.cookie}`,
          "X-CSRF-Token": session.csrfToken,
          ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
        },
        body: body instanceof FormData ? body : body && JSON.stringify(body),
      }, env);
    const create = async (stageId: string, title: string, employeeIds: string[]) => {
      const response = await request(admin, "/tasks", "POST", { projectId, projectStageId: stageId, title, employeeIds });
      expect(response.status).toBe(201);
      return (await response.json() as { id: string }).id;
    };
    const upload = (stageId: string, taskId: string) => {
      const form = new FormData();
      form.set("projectId", projectId);
      form.set("projectStageId", stageId);
      form.set("taskId", taskId);
      form.set("photos", new File([validTestPng], "evidence.png", { type: "image/png" }));
      return request(tony, "/tasks/daily-updates", "POST", form);
    };

    const assignedTask = await create(stage1Id, "Inspect footing", [tonyEmpId]);
    expect((await upload(stage1Id, assignedTask)).status).toBe(201);
    expect((await request(tony, `/tasks/${assignedTask}/complete`, "POST")).status).toBe(200);
    expect((await request(tony, `/tasks/${assignedTask}/reopen`, "POST", { reason: "Try rework" })).status).toBe(403);
    expect((await request(tony, `/projects/${projectId}/stages/${stage1Id}/rework`, "POST", { reason: "Try rework" })).status).toBe(403);

    const unassignedTask = await create(stage2Id, "Inspect brickwork", [tonyEmpId]);
    const teammateTask = await create(stage2Id, "Check brick alignment", [ritaEmpId]);
    expect((await upload(stage2Id, teammateTask)).status).toBe(403);
    expect((await upload(stage2Id, unassignedTask)).status).toBe(201);
    mockDb.raw.prepare(
      "DELETE FROM employee_stage_assignments WHERE employee_id=? AND stage_template_id=(SELECT stage_template_id FROM project_stages WHERE id=?)",
    ).run(tonyEmpId, stage2Id);

    const project = await request(tony, `/projects/${projectId}`);
    expect(project.status).toBe(200);
    expect(await project.json()).toMatchObject({ stages: [
      expect.objectContaining({ id: stage1Id, assignedToStage: 1 }),
      expect.objectContaining({ id: stage2Id, assignedToStage: 0 }),
    ] });
    const query = `?projectId=${projectId}&stageId=${stage2Id}`;
    const stageTasks = await request(tony, `/tasks${query}`);
    expect(stageTasks.status).toBe(200);
    expect(await stageTasks.json()).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ id: unassignedTask }),
      expect.objectContaining({ id: teammateTask, assignedEmployees: [expect.objectContaining({ fullName: "Rita" })] }),
    ]) });
    const gallery = await request(tony, `/tasks/daily-updates${query}&stageGallery=true`);
    expect(gallery.status).toBe(200);
    const { items } = await gallery.json() as { items: { taskId: string; photos: { id: string }[] }[] };
    expect(items).toHaveLength(1);
    expect(items[0]?.taskId).toBe(unassignedTask);
    expect(items[0]?.photos).toHaveLength(1);
    const photoPath = `/tasks/photos/${items[0]?.photos[0]?.id}`;
    expect((await request(tony, photoPath)).status).toBe(200);
    expect(await (await request(outsider, `/tasks${query}`)).json()).toEqual({ items: [] });
    expect((await request(outsider, photoPath)).status).toBe(404);

    expect((await upload(stage2Id, unassignedTask)).status).toBe(403);
    expect((await request(tony, photoPath, "DELETE")).status).toBe(403);
    expect((await request(tony, `/tasks/${unassignedTask}/complete`, "POST")).status).toBe(403);
    expect((await request(tony, `/tasks/${unassignedTask}`, "PATCH", { status: "COMPLETED" })).status).toBe(403);
    expect((await request(tony, `/tasks/${unassignedTask}`, "DELETE")).status).toBe(403);
    const submission = new FormData();
    submission.set("actualCompletionDate", "2026-12-07");
    submission.set("remarks", "Attempt to submit unassigned stage");
    submission.set("idempotencyKey", crypto.randomUUID());
    expect((await request(tony, `/site/stages/${projectId}/${stage2Id}/submissions`, "POST", submission)).status).toBe(403);
  });

  it.each(["OWNER", "ADMIN"] as const)("allows %s to reopen completed stages and tasks", async role => {
    const { env, mockDb, login, adminUserId, projectId, stage1Id } = await setupFixture();
    const managerId = crypto.randomUUID();
    const email = `${role.toLowerCase()}-manager@test.com`;
    mockDb.raw.prepare(
      "INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password) SELECT ?, ?, password_hash, ?, ?, 1, 0 FROM users WHERE id=?",
    ).run(managerId, email, role, role, adminUserId);
    if (role === "ADMIN") {
      mockDb.raw.prepare(
        "INSERT INTO employees (id, user_id, employee_code, full_name, designation, email, contact_number, joining_date, employment_status) VALUES (?, ?, 'EMP-ADMIN', 'Site Admin', 'Administrator', ?, '9876543213', '2026-01-01', 'ACTIVE')",
      ).run(crypto.randomUUID(), managerId, email);
    }
    mockDb.raw.prepare("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'projects'), (?, ?, 'update_task')")
      .run(crypto.randomUUID(), managerId, crypto.randomUUID(), managerId);
    const manager = await login(email);
    const headers = {
      Cookie: `tavattam_session=${manager.cookie}`,
      "X-CSRF-Token": manager.csrfToken,
      "Content-Type": "application/json",
    };
    const project = await app.request(`/api/projects/${projectId}`, { headers }, env);
    expect(project.status).toBe(200);
    const created = await app.request("/api/tasks", {
      method: "POST", headers, body: JSON.stringify({ projectId, projectStageId: stage1Id, title: "Review footing" }),
    }, env);
    expect(created.status).toBe(201);
    const { id: taskId } = await created.json() as { id: string };
    mockDb.raw.prepare("UPDATE project_tasks SET status='COMPLETED' WHERE id=?").run(taskId);
    mockDb.raw.prepare("UPDATE project_stages SET status='COMPLETED' WHERE id=?").run(stage1Id);
    const rework = await app.request(`/api/projects/${projectId}/stages/${stage1Id}/rework`, {
      method: "POST", headers, body: JSON.stringify({ reason: "Inspect again", idempotencyKey: crypto.randomUUID() }),
    }, env);
    expect(rework.status).toBe(200);
    const reopened = await app.request(`/api/tasks/${taskId}/reopen`, {
      method: "POST", headers, body: JSON.stringify({ reason: "Inspect again" }),
    }, env);
    expect(reopened.status).toBe(200);
  });

  it("4. preserves multiple daily updates on the same day without overwriting history", async () => {
    const { env, login, projectId, stage1Id } = await setupFixture();
    const tony = await login("tony@test.com");

    const photo1 = new File([validTestPng], "morning.png", { type: "image/png" });
    const photo2 = new File([validTestPng], "evening.png", { type: "image/png" });

    // Update 1 (morning)
    const form1 = new FormData();
    form1.append("projectId", projectId);
    form1.append("projectStageId", stage1Id);
    form1.append("title", "Morning Steel Reinforcement");
    form1.append("remarks", "Morning shift progress");
    form1.append("photos", photo1);

    const res1 = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: form1,
      },
      env,
    );
    expect(res1.status).toBe(201);

    // Update 2 (evening)
    const form2 = new FormData();
    form2.append("projectId", projectId);
    form2.append("projectStageId", stage1Id);
    form2.append("title", "Evening Concrete Pouring");
    form2.append("remarks", "Evening shift completion");
    form2.append("photos", photo2);

    const res2 = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: form2,
      },
      env,
    );
    expect(res2.status).toBe(201);

    // Verify history contains both records
    const historyRes = await app.request(
      `http://localhost/api/tasks/daily-updates?projectId=${projectId}`,
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
        },
      },
      env,
    );

    expect(historyRes.status).toBe(200);
    const history = (await historyRes.json()) as any;
    expect(history.items.length).toBe(2);
    const titles = history.items.map((i: any) => i.title);
    expect(titles).toContain("Morning Steel Reinforcement");
    expect(titles).toContain("Evening Concrete Pouring");
  });

  it("5. explicit task completion does not automatically complete the parent stage", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId, mockDb } = await setupFixture();
    const admin = await login("admin@test.com");

    // Create task
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Complete Formwork",
          employeeIds: [tonyEmpId],
          priority: "HIGH",
        }),
      },
      env,
    );
    const task = (await createRes.json()) as any;

    // Completing without photo evidence must be rejected (both /complete and PATCH)
    const completeWithoutPhoto = await app.request(
      `http://localhost/api/tasks/${task.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
      },
      env,
    );
    expect(completeWithoutPhoto.status).toBe(422);

    const patchWithoutPhoto = await app.request(
      `http://localhost/api/tasks/${task.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({ status: "COMPLETED" }),
      },
      env,
    );
    expect(patchWithoutPhoto.status).toBe(422);

    // Upload photo evidence via daily-updates, then explicitly complete the task
    const photoForm = new FormData();
    photoForm.append("projectId", projectId);
    photoForm.append("projectStageId", stage1Id);
    photoForm.append("taskId", task.id);
    photoForm.append("title", "Formwork evidence");
    photoForm.append(
      "photos",
      new File([validTestPng], "formwork.png", { type: "image/png" }),
    );
    const uploadRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: photoForm,
      },
      env,
    );
    expect(uploadRes.status).toBe(201);

    // Explicitly complete the task (idempotent / with photo evidence present)
    const completeRes = await app.request(
      `http://localhost/api/tasks/${task.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
      },
      env,
    );
    expect(completeRes.status).toBe(200);

    // Verify task status is COMPLETED
    const taskRecord = await mockDb.prepare("SELECT status FROM project_tasks WHERE id = ?").bind(task.id).first();
    expect(taskRecord.status).toBe("COMPLETED");

    // Verify stage remains in progress and was NOT automatically completed.
    const stageRecord = await mockDb.prepare("SELECT status FROM project_stages WHERE id = ?").bind(stage1Id).first();
    expect(stageRecord.status).toBe("IN_PROGRESS");
  });

  it("6. employee sees only their assigned tasks when filtering or viewing as employee", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId, ritaEmpId } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");
    const rita = await login("rita@test.com");

    // Task 1: assigned exclusively to Tony
    await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Tony's Secret Task",
          employeeIds: [tonyEmpId],
          priority: "LOW",
        }),
      },
      env,
    );

    // Task 2: assigned exclusively to Rita
    await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Rita's Plumbing Task",
          employeeIds: [ritaEmpId],
          priority: "MEDIUM",
        }),
      },
      env,
    );

    // Tony queries tasks
    const tonyRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
        },
      },
      env,
    );
    const tonyTasks = (await tonyRes.json()) as any;
    expect(tonyTasks.items.length).toBe(1);
    expect(tonyTasks.items[0].title).toBe("Tony's Secret Task");

    // Rita queries tasks
    const ritaRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${rita.cookie}`,
        },
      },
      env,
    );
    const ritaTasks = (await ritaRes.json()) as any;
    expect(ritaTasks.items.length).toBe(1);
    expect(ritaTasks.items[0].title).toBe("Rita's Plumbing Task");

    // Admin queries tasks -> sees both
    const adminRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
        },
      },
      env,
    );
    const adminTasks = (await adminRes.json()) as any;
    expect(adminTasks.items.length).toBe(2);
  });

  it("7. allows authorized manager to edit task details and reassign employees", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId, ritaEmpId } = await setupFixture();
    const admin = await login("admin@test.com");

    // Create task
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Initial Masonry",
          employeeIds: [tonyEmpId],
          priority: "LOW",
        }),
      },
      env,
    );
    const task = (await createRes.json()) as any;

    // Edit task: update title, priority to HIGH, and reassign to Rita
    const patchRes = await app.request(
      `http://localhost/api/tasks/${task.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          title: "Updated Masonry Blockwork",
          priority: "HIGH",
          employeeIds: [ritaEmpId],
        }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);

    // Fetch task details
    const getRes = await app.request(
      `http://localhost/api/tasks/${task.id}`,
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
        },
      },
      env,
    );
    const body = (await getRes.json()) as any;
    expect(body.task.title).toBe("Updated Masonry Blockwork");
    expect(body.task.priority).toBe("HIGH");
    expect(body.task.assignedEmployees.length).toBe(1);
    expect(body.task.assignedEmployees[0].employeeId).toBe(ritaEmpId);
  });

  it("8. serves daily task photographs from R2 storage", async () => {
    const { env, login, projectId, stage1Id, mockDb } = await setupFixture();
    const tony = await login("tony@test.com");

    const photo = new File([validTestPng], "proof.png", {
      type: "image/png",
    });

    const form = new FormData();
    form.append("projectId", projectId);
    form.append("projectStageId", stage1Id);
    form.append("title", "Work Proof Photo Test");
    form.append("photos", photo);

    const submitRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: form,
      },
      env,
    );
    expect(submitRes.status).toBe(201);
    const submitBody = (await submitRes.json()) as any;

    // Get photo record
    const photoRecord = await mockDb.prepare(
      "SELECT id FROM daily_task_photos WHERE daily_task_id = ?"
    ).bind(submitBody.id).first();
    expect(photoRecord).toBeTruthy();

    // Fetch photo via API
    const photoRes = await app.request(
      `http://localhost/api/tasks/photos/${photoRecord.id}`,
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
        },
      },
      env,
    );
    expect(photoRes.status).toBe(200);
    expect(photoRes.headers.get("content-type")).toBe("image/png");
    const bytes = await photoRes.arrayBuffer();
    expect(bytes.byteLength).toBe(validTestPng.byteLength);
  });

  it("9. loads authorized projects for non-supervisor roles without 403 error", async () => {
    const { env, login, projectId } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");
    const unassigned = await login("unassigned@test.com");

    // Admin should see active projects
    const adminRes = await app.request("http://localhost/api/tasks/projects", {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    expect(adminRes.status).toBe(200);
    const adminData = (await adminRes.json()) as any;
    expect(adminData.items.length).toBeGreaterThanOrEqual(1);
    expect(adminData.items.some((p: any) => p.id === projectId && p.projectCode === "PRJ-VILLA")).toBe(true);

    // Tony (EMPLOYEE assigned to PRJ-VILLA) can load projects without SITE_SUPERVISOR_REQUIRED
    const tonyRes = await app.request("http://localhost/api/tasks/projects", {
      headers: { Cookie: `tavattam_session=${tony.cookie}` },
    }, env);
    expect(tonyRes.status).toBe(200);
    const tonyData = (await tonyRes.json()) as any;
    expect(tonyData.items.length).toBe(1);
    expect(tonyData.items[0].id).toBe(projectId);
    expect(tonyData.items[0].projectCode).toBe("PRJ-VILLA");

    // Unassigned employee should have an empty project list
    const unassignedRes = await app.request("http://localhost/api/tasks/projects", {
      headers: { Cookie: `tavattam_session=${unassigned.cookie}` },
    }, env);
    expect(unassignedRes.status).toBe(200);
    const unassignedData = (await unassignedRes.json()) as any;
    expect(unassignedData.items.length).toBe(0);
  });

  it("10. loads project context with stages and assigned employees including departments", async () => {
    const { env, login, projectId, mockDb } = await setupFixture();
    const admin = await login("admin@test.com");
    const unassigned = await login("unassigned@test.com");

    // Add a department and assign Tony to it
    const deptId = crypto.randomUUID();
    mockDb.raw.exec(`
      INSERT INTO departments (id, name, code, is_active)
      VALUES ('${deptId}', 'Civil Engineering Dept', 'CIVIL-${deptId.slice(0, 6)}', 1);
      UPDATE employees SET department_id = '${deptId}' WHERE employee_code = 'EMP-TONY';
    `);

    // Fetch project context as Admin
    const contextRes = await app.request(
      `http://localhost/api/tasks/project-context/${projectId}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env
    );
    expect(contextRes.status).toBe(200);
    const contextData = (await contextRes.json()) as any;

    // Verify stages loaded
    expect(contextData.stages.length).toBe(2);
    expect(contextData.stages[0].name).toBe("Foundation & Plinth");
    expect(contextData.stages[0].status).toBe("ACTIVE");

    // Verify employees loaded with departments
    expect(contextData.employees.length).toBe(2);
    const tonyEmp = contextData.employees.find((e: any) => e.employeeCode === "EMP-TONY");
    expect(tonyEmp).toBeTruthy();
    expect(tonyEmp.fullName).toBe("Tony");
    expect(tonyEmp.departmentName).toBe("Civil Engineering Dept");

    // Unassigned employee cannot access project context
    const forbiddenRes = await app.request(
      `http://localhost/api/tasks/project-context/${projectId}`,
      { headers: { Cookie: `tavattam_session=${unassigned.cookie}` } },
      env
    );
    expect(forbiddenRes.status).toBe(404);
  });

  it("11. automatically sets newly created tasks to IN_PROGRESS and normalizes legacy tasks", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId, adminUserId, mockDb } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");

    // 1. Create a task (starts IN_PROGRESS directly)
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Plinth Beam Formwork",
          employeeIds: [tonyEmpId],
          priority: "HIGH",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const createdTask = (await createRes.json()) as any;
    expect(createdTask.status).toBe("IN_PROGRESS");

    // Verify DB record status is IN_PROGRESS
    const taskRecord = (await mockDb.prepare(
      "SELECT status FROM project_tasks WHERE id = ?"
    ).bind(createdTask.id).first()) as any;
    expect(taskRecord?.status).toBe("IN_PROGRESS");

    // Verify existing legacy tasks with status PENDING are normalized
    const legacyTaskId = crypto.randomUUID();
    mockDb.raw.exec(`
      INSERT INTO project_tasks (id, project_id, project_stage_id, title, status, created_by)
      VALUES ('${legacyTaskId}', '${projectId}', '${stage1Id}', 'Legacy Pending Task', 'PENDING', '${adminUserId}');
      INSERT INTO project_task_assignments (id, task_id, employee_id, assigned_by)
      VALUES ('${crypto.randomUUID()}', '${legacyTaskId}', '${tonyEmpId}', '${adminUserId}');
    `);

    const legacyGetRes = await app.request(
      `http://localhost/api/tasks/${legacyTaskId}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(legacyGetRes.status).toBe(200);
    const legacyBody = (await legacyGetRes.json()) as any;
    expect(legacyBody.task.status).toBe("IN_PROGRESS");

    // 2. Tony submits a daily task update against this task
    const photo = new File([validTestPng], "beam-work.png", {
      type: "image/png",
    });
    const form = new FormData();
    form.append("projectId", projectId);
    form.append("projectStageId", stage1Id);
    form.append("taskId", createdTask.id);
    form.append("title", "Formwork progress update");
    form.append("photos", photo);

    const updateRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: form,
      },
      env,
    );
    expect(updateRes.status).toBe(201);

    const completeRes = await app.request(
      `http://localhost/api/tasks/${createdTask.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
      },
      env,
    );
    expect(completeRes.status).toBe(200);

    // 3. Verify activity history has CREATED, DAILY_UPDATE_SUBMITTED, and TASK_COMPLETED
    const historyRes = await app.request(
      `http://localhost/api/tasks/${createdTask.id}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(historyRes.status).toBe(200);
    const historyBody = (await historyRes.json()) as any;
    expect(historyBody.task.status).toBe("COMPLETED");
    expect(historyBody.activityHistory.some((a: any) => a.action === "CREATED")).toBe(true);
    expect(historyBody.activityHistory.some((a: any) => a.action === "DAILY_UPDATE_SUBMITTED")).toBe(true);
    expect(historyBody.activityHistory.some((a: any) => a.action === "TASK_COMPLETED")).toBe(true);
  });

  it("12. supports shared multi-employee updates and completes task for all assignees when one completes it", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId, ritaEmpId } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");
    const rita = await login("rita@test.com");

    // 1. Create task assigned to both Tony and Rita
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Sweeping",
          employeeIds: [tonyEmpId, ritaEmpId],
          priority: "HIGH",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const task = (await createRes.json()) as any;
    expect(task.status).toBe("IN_PROGRESS");

    // 2. Tony uploads a progress photo with description -> task remains IN_PROGRESS
    const tonyPhotoForm = new FormData();
    tonyPhotoForm.append("projectId", projectId);
    tonyPhotoForm.append("projectStageId", stage1Id);
    tonyPhotoForm.append("taskId", task.id);
    tonyPhotoForm.append("title", "Tony sweeping progress");
    tonyPhotoForm.append("remarks", "First-floor cleaning completed.");
    tonyPhotoForm.append(
      "photos",
      new File([validTestPng], "tony-sweep.png", { type: "image/png" }),
    );
    const tonyUploadRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: tonyPhotoForm,
      },
      env,
    );
    expect(tonyUploadRes.status).toBe(201);

    // 3. Rita uploads another progress photo with her own description -> both photos retained, task still IN_PROGRESS
    const ritaPhotoForm = new FormData();
    ritaPhotoForm.append("projectId", projectId);
    ritaPhotoForm.append("projectStageId", stage1Id);
    ritaPhotoForm.append("taskId", task.id);
    ritaPhotoForm.append("title", "Rita sweeping progress");
    ritaPhotoForm.append("remarks", "Second-floor cleaning work in progress.");
    ritaPhotoForm.append(
      "photos",
      new File([validTestPng], "rita-sweep.png", { type: "image/png" }),
    );
    const ritaUploadRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${rita.cookie}`,
          "X-CSRF-Token": rita.csrfToken,
        },
        body: ritaPhotoForm,
      },
      env,
    );
    expect(ritaUploadRes.status).toBe(201);

    const getRes1 = await app.request(
      `http://localhost/api/tasks/${task.id}`,
      { headers: { Cookie: `tavattam_session=${rita.cookie}` } },
      env,
    );
    const body1 = (await getRes1.json()) as any;
    expect(body1.task.status).toBe("IN_PROGRESS");
    expect(body1.dailyUpdates.length).toBe(2);
    expect(body1.dailyUpdates.map((u: any) => u.employeeName).sort()).toEqual(["Rita", "Tony"]);

    // Both employees can see each other's updates on the shared task via daily-updates
    const historyForRita = await app.request(
      `http://localhost/api/tasks/daily-updates?projectId=${projectId}&taskId=${task.id}`,
      { headers: { Cookie: `tavattam_session=${rita.cookie}` } },
      env,
    );
    expect(historyForRita.status).toBe(200);
    const historyBody = (await historyForRita.json()) as any;
    expect(historyBody.items.length).toBe(2);
    const tonyUpdate = historyBody.items.find((u: any) => u.employeeName === "Tony");
    const ritaUpdate = historyBody.items.find((u: any) => u.employeeName === "Rita");
    expect(tonyUpdate?.remarks).toBe("First-floor cleaning completed.");
    expect(ritaUpdate?.remarks).toBe("Second-floor cleaning work in progress.");

    // Both Tony and Rita receive the task in GET /api/tasks with their actual employeeId & userId
    const listForTony = await app.request(
      `http://localhost/api/tasks?projectId=${projectId}&projectStageId=${stage1Id}`,
      { headers: { Cookie: `tavattam_session=${tony.cookie}` } },
      env,
    );
    expect(listForTony.status).toBe(200);
    const listTonyBody = (await listForTony.json()) as any;
    const tonyTaskRow = listTonyBody.items.find((t: any) => t.id === task.id);
    expect(tonyTaskRow).toBeTruthy();
    expect(tonyTaskRow.assignedEmployees.map((e: any) => e.employeeId).sort()).toEqual(
      [tonyEmpId, ritaEmpId].sort(),
    );
    expect(tonyTaskRow.assignedEmployees.every((e: any) => Boolean(e.userId))).toBe(true);

    // 4. Tony completes the shared task -> marks COMPLETED for all assigned employees
    const tonyCompleteRes = await app.request(
      `http://localhost/api/tasks/${task.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
      },
      env,
    );
    expect(tonyCompleteRes.status).toBe(200);
    const tonyCompleteBody = (await tonyCompleteRes.json()) as any;
    expect(tonyCompleteBody.status).toBe("COMPLETED");
    expect(tonyCompleteBody.isFullyCompleted).toBe(true);
    expect(tonyCompleteBody.completedCount).toBe(2);
    expect(tonyCompleteBody.totalCount).toBe(2);

    // 5. Rita cannot complete the task again (409 TASK_ALREADY_COMPLETED)
    const ritaDuplicateRes = await app.request(
      `http://localhost/api/tasks/${task.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${rita.cookie}`,
          "X-CSRF-Token": rita.csrfToken,
        },
      },
      env,
    );
    expect(ritaDuplicateRes.status).toBe(409);
    const ritaDupJson = (await ritaDuplicateRes.json()) as any;
    expect(ritaDupJson.error?.code).toBe("TASK_ALREADY_COMPLETED");

    // 5b. Completed task cannot receive additional progress updates (does not reopen)
    const postCompleteUpdateForm = new FormData();
    postCompleteUpdateForm.append("projectId", projectId);
    postCompleteUpdateForm.append("projectStageId", stage1Id);
    postCompleteUpdateForm.append("taskId", task.id);
    postCompleteUpdateForm.append("title", "Late upload");
    postCompleteUpdateForm.append(
      "photos",
      new File([validTestPng], "late.png", { type: "image/png" }),
    );
    const postCompleteRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${rita.cookie}`,
          "X-CSRF-Token": rita.csrfToken,
        },
        body: postCompleteUpdateForm,
      },
      env,
    );
    expect(postCompleteRes.status).toBe(409);
    const postCompleteJson = (await postCompleteRes.json()) as any;
    expect(postCompleteJson.error?.code).toBe("TASK_ALREADY_COMPLETED");

    // 6. Check task via GET: COMPLETED for all assignees
    const getRes2 = await app.request(
      `http://localhost/api/tasks/${task.id}`,
      { headers: { Cookie: `tavattam_session=${rita.cookie}` } },
      env,
    );
    const body2 = (await getRes2.json()) as any;
    expect(body2.task.status).toBe("COMPLETED");
    expect(body2.task.completedAssigneesCount).toBe(2);
    expect(body2.task.totalAssigneesCount).toBe(2);
    expect(body2.task.assignedEmployees.every((e: any) => Boolean(e.completedAt))).toBe(true);
  });

  it("13. allows authorized manager to reopen completed tasks and records the reason without losing history", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId, mockDb } = await setupFixture();
    const admin = await login("admin@test.com");

    // 1. Create and complete a task
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Plumbing Pressure Test",
          employeeIds: [tonyEmpId],
          priority: "MEDIUM",
        }),
      },
      env,
    );
    const task = (await createRes.json()) as any;

    // Upload photo evidence & complete task
    const reopenPhotoForm = new FormData();
    reopenPhotoForm.append("projectId", projectId);
    reopenPhotoForm.append("projectStageId", stage1Id);
    reopenPhotoForm.append("taskId", task.id);
    reopenPhotoForm.append("title", "Wall plastering photo");
    reopenPhotoForm.append("completeAll", "true");
    reopenPhotoForm.append(
      "photos",
      new File([validTestPng], "plaster.png", { type: "image/png" }),
    );
    const completeWithPhotoRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: reopenPhotoForm,
      },
      env,
    );
    expect(completeWithPhotoRes.status).toBe(201);

    const explicitCompleteRes = await app.request(
      `http://localhost/api/tasks/${task.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
      },
      env,
    );
    expect(explicitCompleteRes.status).toBe(200);

    // Verify task is COMPLETED
    const completedTask = (await mockDb.prepare(
      "SELECT status FROM project_tasks WHERE id = ?"
    ).bind(task.id).first()) as any;
    expect(completedTask?.status).toBe("COMPLETED");

    // 2. Reopen task with reason
    const reopenRes = await app.request(
      `http://localhost/api/tasks/${task.id}/reopen`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({ reason: "Pressure drop observed during client walkthrough" }),
      },
      env,
    );
    expect(reopenRes.status).toBe(200);
    const reopenBody = (await reopenRes.json()) as any;
    expect(reopenBody.status).toBe("IN_PROGRESS");

    // 3. Verify task status is IN_PROGRESS and reason is recorded
    const reopenedTask = (await mockDb.prepare(
      "SELECT status, reopened_reason FROM project_tasks WHERE id = ?"
    ).bind(task.id).first()) as any;
    expect(reopenedTask?.status).toBe("IN_PROGRESS");
    expect(reopenedTask?.reopened_reason).toBe("Pressure drop observed during client walkthrough");

    // 4. Verify task assignment completed_at was reset
    const assignment = (await mockDb.prepare(
      "SELECT completed_at FROM project_task_assignments WHERE task_id = ?"
    ).bind(task.id).first()) as any;
    expect(assignment?.completed_at).toBeNull();

    // 5. Verify activity history contains REOPENED log
    const detailRes = await app.request(
      `http://localhost/api/tasks/${task.id}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    const detailBody = (await detailRes.json()) as any;
    const reopenLog = detailBody.activityHistory.find((a: any) => a.action === "REOPENED");
    expect(reopenLog).toBeTruthy();
    expect(reopenLog.details).toContain("Pressure drop observed during client walkthrough");
  });

  it("14. prevents unassigned employees from completing tasks", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId } = await setupFixture();
    const admin = await login("admin@test.com");
    const rita = await login("rita@test.com"); // Rita is on project, but NOT assigned to this task

    // Create task assigned only to Tony
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Only Tony Work",
          employeeIds: [tonyEmpId],
          priority: "LOW",
        }),
      },
      env,
    );
    const task = (await createRes.json()) as any;

    // Rita tries to complete Tony's task
    const ritaTryRes = await app.request(
      `http://localhost/api/tasks/${task.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${rita.cookie}`,
          "X-CSRF-Token": rita.csrfToken,
        },
      },
      env,
    );
    expect(ritaTryRes.status).toBe(403);
  });

  it("15. automatically marks task and assignment completed upon successful photo submission in daily update", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId, ritaEmpId } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");
    const rita = await login("rita@test.com");

    // 1. Single-employee task: Tony only
    const createSingleRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Electrical Works",
          employeeIds: [tonyEmpId],
          priority: "HIGH",
        }),
      },
      env,
    );
    const singleTask = (await createSingleRes.json()) as any;
    expect(singleTask.status).toBe("IN_PROGRESS");

    // Case A: Failed upload with 0 photos does not complete task
    const emptyForm = new FormData();
    emptyForm.append("projectId", projectId);
    emptyForm.append("projectStageId", stage1Id);
    emptyForm.append("taskId", singleTask.id);
    const failRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${tony.cookie}`, "X-CSRF-Token": tony.csrfToken },
        body: emptyForm,
      },
      env,
    );
    expect(failRes.status).toBe(422);

    // Verify task is still IN_PROGRESS
    const checkAfterFail = await app.request(
      `http://localhost/api/tasks/${singleTask.id}`,
      { headers: { Cookie: `tavattam_session=${tony.cookie}` } },
      env,
    );
    expect(((await checkAfterFail.json()) as any).task.status).toBe("IN_PROGRESS");

    // Case B: Successful photo submission automatically completes single-employee task
    const validPng = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (character) => character.charCodeAt(0));
    const photo1 = new File([validPng], "wiring.png", { type: "image/png" });
    const validForm1 = new FormData();
    validForm1.append("projectId", projectId);
    validForm1.append("projectStageId", stage1Id);
    validForm1.append("taskId", singleTask.id);
    validForm1.append("remarks", "All conduit wires routed and tested");
    validForm1.append("photos", photo1);

    const successRes1 = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${tony.cookie}`, "X-CSRF-Token": tony.csrfToken },
        body: validForm1,
      },
      env,
    );
    expect(successRes1.status).toBe(201);
    const successBody1 = (await successRes1.json()) as any;
    expect(successBody1.taskStatus).toBe("IN_PROGRESS");
    expect(successBody1.isTaskCompleted).toBe(false);

    // Explicit completion now marks the task COMPLETED
    const completeSingleRes = await app.request(
      `http://localhost/api/tasks/${singleTask.id}/complete`,
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${tony.cookie}`, "X-CSRF-Token": tony.csrfToken },
      },
      env,
    );
    expect(completeSingleRes.status).toBe(200);

    // Verify task record is COMPLETED and Tony's assignment has completedAt
    const checkAfterComplete = await app.request(
      `http://localhost/api/tasks/${singleTask.id}`,
      { headers: { Cookie: `tavattam_session=${tony.cookie}` } },
      env,
    );
    const singleTaskDone = (await checkAfterComplete.json()) as any;
    expect(singleTaskDone.task.status).toBe("COMPLETED");
    expect(singleTaskDone.task.completedAt).toBeTruthy();
    expect(singleTaskDone.task.assignedEmployees[0].completedAt).toBeTruthy();

    // 2. Multi-employee task: Tony and Rita
    const createMultiRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Plumbing Inspection",
          employeeIds: [tonyEmpId, ritaEmpId],
          priority: "MEDIUM",
        }),
      },
      env,
    );
    const multiTask = (await createMultiRes.json()) as any;

    // Tony submits progress photo -> task stays IN_PROGRESS
    const photo2 = new File([validPng], "tony_pipe.png", { type: "image/png" });
    const formTony = new FormData();
    formTony.append("projectId", projectId);
    formTony.append("projectStageId", stage1Id);
    formTony.append("taskId", multiTask.id);
    formTony.append("photos", photo2);

    const resTony = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${tony.cookie}`, "X-CSRF-Token": tony.csrfToken },
        body: formTony,
      },
      env,
    );
    expect(resTony.status).toBe(201);
    const bodyTony = (await resTony.json()) as any;
    expect(bodyTony.taskStatus).toBe("IN_PROGRESS");
    expect(bodyTony.isTaskCompleted).toBe(false);

    // Rita submits progress photo -> task still IN_PROGRESS until explicitly completed
    const photo3 = new File([validPng], "rita_drain.png", { type: "image/png" });
    const formRita = new FormData();
    formRita.append("projectId", projectId);
    formRita.append("projectStageId", stage1Id);
    formRita.append("taskId", multiTask.id);
    formRita.append("photos", photo3);

    const resRita = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${rita.cookie}`, "X-CSRF-Token": rita.csrfToken },
        body: formRita,
      },
      env,
    );
    expect(resRita.status).toBe(201);
    const bodyRita = (await resRita.json()) as any;
    expect(bodyRita.taskStatus).toBe("IN_PROGRESS");
    expect(bodyRita.isTaskCompleted).toBe(false);

    // Explicit completion by Rita marks shared task COMPLETED for all assignees
    const completeMultiRes = await app.request(
      `http://localhost/api/tasks/${multiTask.id}/complete`,
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${rita.cookie}`, "X-CSRF-Token": rita.csrfToken },
      },
      env,
    );
    expect(completeMultiRes.status).toBe(200);

    // Final verification: task is COMPLETED in DB
    const checkMulti2 = await app.request(
      `http://localhost/api/tasks/${multiTask.id}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    const multiData2 = (await checkMulti2.json()) as any;
    expect(multiData2.task.status).toBe("COMPLETED");
    expect(multiData2.task.completedAt).toBeTruthy();

    // 3. General stage update (no taskId) does NOT complete any task
    const generalPhoto = new File([validPng], "general.png", { type: "image/png" });
    const generalForm = new FormData();
    generalForm.append("projectId", projectId);
    generalForm.append("projectStageId", stage1Id);
    generalForm.append("photos", generalPhoto);

    const generalRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${tony.cookie}`, "X-CSRF-Token": tony.csrfToken },
        body: generalForm,
      },
      env,
    );
    expect(generalRes.status).toBe(201);
    const generalBody = (await generalRes.json()) as any;
    expect(generalBody.taskId).toBeNull();
  });

  it("16. scopes GET /api/tasks/daily-updates so employees see only their own submissions while admins see all, and preserves independent daily tasks", async () => {
    const { env, login, projectId, stage1Id } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");
    const rita = await login("rita@test.com");

    // 1. Tony submits an independent daily task (no taskId)
    const tonyPhoto = new File([validTestPng], "tony_wall.png", { type: "image/png" });
    const tonyForm = new FormData();
    tonyForm.append("projectId", projectId);
    tonyForm.append("projectStageId", stage1Id);
    tonyForm.append("title", "Masonry Wall Alignment");
    tonyForm.append("remarks", "Completed first 4 courses of brickwork");
    tonyForm.append("photos", tonyPhoto);

    const tonyRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${tony.cookie}`, "X-CSRF-Token": tony.csrfToken },
        body: tonyForm,
      },
      env,
    );
    expect(tonyRes.status).toBe(201);
    const tonyData = (await tonyRes.json()) as any;
    expect(tonyData.taskId).toBeNull();
    expect(tonyData.title).toBe("Masonry Wall Alignment");

    // 2. Rita submits an independent daily task (no taskId)
    const ritaPhoto = new File([validTestPng], "rita_pipes.png", { type: "image/png" });
    const ritaForm = new FormData();
    ritaForm.append("projectId", projectId);
    ritaForm.append("projectStageId", stage1Id);
    ritaForm.append("title", "Conduit Laying");
    ritaForm.append("remarks", "Layed PVC conduits on floor 1");
    ritaForm.append("photos", ritaPhoto);

    const ritaRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${rita.cookie}`, "X-CSRF-Token": rita.csrfToken },
        body: ritaForm,
      },
      env,
    );
    expect(ritaRes.status).toBe(201);

    // 3. Tony queries GET /api/tasks/daily-updates
    const tonyGet = await app.request(
      `http://localhost/api/tasks/daily-updates?projectId=${projectId}`,
      { headers: { Cookie: `tavattam_session=${tony.cookie}` } },
      env,
    );
    expect(tonyGet.status).toBe(200);
    const tonyList = (await tonyGet.json()) as any;
    expect(tonyList.items.length).toBe(1);
    expect(tonyList.items[0].title).toBe("Masonry Wall Alignment");
    expect(tonyList.items[0].taskId).toBeNull();
    expect(tonyList.items[0].photos.length).toBe(1);

    // 4. Rita queries GET /api/tasks/daily-updates
    const ritaGet = await app.request(
      `http://localhost/api/tasks/daily-updates?projectId=${projectId}`,
      { headers: { Cookie: `tavattam_session=${rita.cookie}` } },
      env,
    );
    expect(ritaGet.status).toBe(200);
    const ritaList = (await ritaGet.json()) as any;
    expect(ritaList.items.length).toBe(1);
    expect(ritaList.items[0].title).toBe("Conduit Laying");
    expect(ritaList.items[0].taskId).toBeNull();
    expect(ritaList.items[0].photos.length).toBe(1);

    // 5. Admin queries GET /api/tasks/daily-updates
    const adminGet = await app.request(
      `http://localhost/api/tasks/daily-updates?projectId=${projectId}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(adminGet.status).toBe(200);
    const adminList = (await adminGet.json()) as any;
    expect(adminList.items.length).toBe(2);
    const titles = adminList.items.map((i: any) => i.title);
    expect(titles).toContain("Masonry Wall Alignment");
    expect(titles).toContain("Conduit Laying");
  });

  it("17. GET /api/tasks/:taskId returns task details and daily updates with taskId and photos", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");

    // 1. Create task
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Electrical works",
          employeeIds: [tonyEmpId],
          priority: "HIGH",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const taskJson = (await createRes.json()) as any;
    const taskId = taskJson.id;

    // 2. Submit photo update for this task
    const photo = new File([validTestPng], "electrical.png", {
      type: "image/png",
    });
    const form = new FormData();
    form.append("projectId", projectId);
    form.append("projectStageId", stage1Id);
    form.append("taskId", taskId);
    form.append("title", "Wiring Inspection");
    form.append("remarks", "All conduit runs verified");
    form.append("photos", photo);

    const updateRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: form,
      },
      env,
    );
    expect(updateRes.status).toBe(201);

    // 3. GET /api/tasks/:taskId
    const detailRes = await app.request(
      `http://localhost/api/tasks/${taskId}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as any;
    expect(detail.task.id).toBe(taskId);
    expect(detail.task.title).toBe("Electrical works");
    expect(detail.dailyUpdates.length).toBe(1);
    expect(detail.dailyUpdates[0].taskId).toBe(taskId);
    expect(detail.dailyUpdates[0].photos.length).toBe(1);
    expect(detail.dailyUpdates[0].photos[0].fileName).toBe("electrical.png");
  });

  it("18. GET /api/tasks/:taskId retrieves images for completed tasks and independent daily updates", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");

    // 1. Create task "Painting work" and complete it with photo evidence
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Painting work",
          employeeIds: [tonyEmpId],
          priority: "MEDIUM",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const taskJson = (await createRes.json()) as any;
    const paintingTaskId = taskJson.id;

    // Submit photo update while completing task
    const photo1 = new File([validTestPng], "painting_progress.png", { type: "image/png" });
    const form1 = new FormData();
    form1.append("projectId", projectId);
    form1.append("projectStageId", stage1Id);
    form1.append("taskId", paintingTaskId);
    form1.append("title", "First Coat Finished");
    form1.append("remarks", "Prime coat complete");
    form1.append("photos", photo1);

    const update1Res = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${tony.cookie}`, "X-CSRF-Token": tony.csrfToken },
        body: form1,
      },
      env,
    );
    expect(update1Res.status).toBe(201);

    // Mark task completed
    const completeRes = await app.request(
      `http://localhost/api/tasks/${paintingTaskId}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({ completeAll: true }),
      },
      env,
    );
    expect(completeRes.status).toBe(200);

    // GET /api/tasks/:taskId for the completed task
    const taskDetailRes = await app.request(
      `http://localhost/api/tasks/${paintingTaskId}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(taskDetailRes.status).toBe(200);
    const taskDetail = (await taskDetailRes.json()) as any;
    expect(taskDetail.task.status).toBe("COMPLETED");
    expect(taskDetail.dailyUpdates.length).toBe(1);
    expect(taskDetail.dailyUpdates[0].photos.length).toBe(1);
    expect(taskDetail.dailyUpdates[0].photos[0].fileName).toBe("painting_progress.png");

    // 2. Submit independent daily update "Painting completed" (no taskId)
    const photo2 = new File([validTestPng], "painting_final.png", { type: "image/png" });
    const form2 = new FormData();
    form2.append("projectId", projectId);
    form2.append("projectStageId", stage1Id);
    form2.append("title", "Painting completed");
    form2.append("remarks", "All coats finished and dried");
    form2.append("photos", photo2);

    const update2Res = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: { Cookie: `tavattam_session=${tony.cookie}`, "X-CSRF-Token": tony.csrfToken },
        body: form2,
      },
      env,
    );
    expect(update2Res.status).toBe(201);
    const update2Json = (await update2Res.json()) as any;
    const independentUpdateId = update2Json.id;

    // Query independent update via /tasks/:id
    const indepDetailRes = await app.request(
      `http://localhost/api/tasks/${independentUpdateId}`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(indepDetailRes.status).toBe(200);
    const indepDetail = (await indepDetailRes.json()) as any;
    expect(indepDetail.task.title).toBe("Painting completed");
    expect(indepDetail.dailyUpdates.length).toBe(1);
    expect(indepDetail.dailyUpdates[0].photos.length).toBe(1);
    expect(indepDetail.dailyUpdates[0].photos[0].fileName).toBe("painting_final.png");
  });

  it("19. preserves admin task checks for direct completion and completion submissions", async () => {
    const { env, mockDb, login, projectId, stage1Id, tonyUserId, tonyEmpId } = await setupFixture();
    const templateId = crypto.randomUUID();
    mockDb.raw.prepare("INSERT INTO stage_templates (id, name, default_order, is_active) VALUES (?, 'Authorized Stage', 1, 1)").run(templateId);
    mockDb.raw.prepare("UPDATE project_stages SET stage_template_id = ? WHERE id = ?").run(templateId, stage1Id);
    mockDb.raw.prepare("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'manage_stages')").run(crypto.randomUUID(), tonyUserId);
    mockDb.raw.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES (?, ?, ?)").run(crypto.randomUUID(), tonyEmpId, templateId);
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");

    // 1. Create a task on the active stage
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Pour Concrete Footing",
          employeeIds: [tonyEmpId],
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const task = (await createRes.json()) as any;

    // 2. Direct stage completion must be rejected while task is incomplete
    const directCompleteBlocked = await app.request(
      `http://localhost/api/projects/${projectId}/stages/${stage1Id}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          completionDate: "2026-11-12",
          notes: "Attempt stage completion",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(directCompleteBlocked.status).toBe(409);
    const directBlockedJson = (await directCompleteBlocked.json()) as any;
    expect(directBlockedJson.error?.code).toBe("STAGE_TASKS_PENDING");
    expect(directBlockedJson.error?.message).toContain(
      "Complete all pending tasks before requesting stage completion.",
    );
    expect(directBlockedJson.error?.message).toContain("Pour Concrete Footing");

    // 3. Admin completion submission still checks for incomplete tasks
    const submissionForm = new FormData();
    submissionForm.append("actualCompletionDate", "2026-11-12");
    submissionForm.append("remarks", "Requesting stage completion");
    submissionForm.append("idempotencyKey", crypto.randomUUID());
    submissionForm.append(
      "evidence",
      new File([validTestPng], "stage.png", { type: "image/png" }),
    );
    const submitBlocked = await app.request(
      `http://localhost/api/site/stages/${projectId}/${stage1Id}/submissions`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: submissionForm,
      },
      env,
    );
    expect(submitBlocked.status).toBe(409);
    const submitBlockedJson = (await submitBlocked.json()) as any;
    expect(submitBlockedJson.error?.code).toBe("STAGE_TASKS_PENDING");

    // 3b. Assigned employee completion submission is also blocked for incomplete tasks
    const empSubmissionForm = new FormData();
    empSubmissionForm.append("actualCompletionDate", "2026-11-12");
    empSubmissionForm.append("remarks", "Employee requesting stage completion");
    empSubmissionForm.append("idempotencyKey", crypto.randomUUID());
    empSubmissionForm.append(
      "evidence",
      new File([validTestPng], "stage.png", { type: "image/png" }),
    );
    const empSubmitBlocked = await app.request(
      `http://localhost/api/site/stages/${projectId}/${stage1Id}/submissions`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: empSubmissionForm,
      },
      env,
    );
    expect(empSubmitBlocked.status).toBe(409);
    const empSubmitBlockedJson = (await empSubmitBlocked.json()) as any;
    expect(empSubmitBlockedJson.error?.code).toBe("STAGE_TASKS_PENDING");
    expect(empSubmitBlockedJson.error?.message).toContain(
      "Complete all pending tasks before requesting stage completion.",
    );

    // 4. Complete the pending task with required photo evidence
    const taskPhotoForm = new FormData();
    taskPhotoForm.append("projectId", projectId);
    taskPhotoForm.append("projectStageId", stage1Id);
    taskPhotoForm.append("taskId", task.id);
    taskPhotoForm.append("title", "Pour Concrete Footing");
    taskPhotoForm.append(
      "photos",
      new File([validTestPng], "footing.png", { type: "image/png" }),
    );
    const completeTaskRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
        body: taskPhotoForm,
      },
      env,
    );
    expect(completeTaskRes.status).toBe(201);

    const markTaskComplete = await app.request(
      `http://localhost/api/tasks/${task.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${tony.cookie}`,
          "X-CSRF-Token": tony.csrfToken,
        },
      },
      env,
    );
    expect(markTaskComplete.status).toBe(200);

    // 5. With all tasks complete, the stage workflow advances to its next
    // independent guard: an active designated client approver is required.
    const directCompleteAllowed = await app.request(
      `http://localhost/api/projects/${projectId}/stages/${stage1Id}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          completionDate: "2026-11-12",
          notes: "All tasks done",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(directCompleteAllowed.status).toBe(409);
    expect((await directCompleteAllowed.json() as any).error?.code).toBe("CLIENT_APPROVER_MISSING");
  });

  it("21. blocks unassigned employee (even with tasks.create) from completing or uploading evidence against a task", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId } = await setupFixture();
    const admin = await login("admin@test.com");
    const rita = await login("rita@test.com");

    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          projectId,
          projectStageId: stage1Id,
          title: "Tony Exclusive Rebar Check",
          employeeIds: [tonyEmpId],
          priority: "MEDIUM",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const task = (await createRes.json()) as any;

    const evidenceForm = new FormData();
    evidenceForm.append("projectId", projectId);
    evidenceForm.append("projectStageId", stage1Id);
    evidenceForm.append("taskId", task.id);
    evidenceForm.append("title", "Unauthorized Evidence");
    evidenceForm.append(
      "photos",
      new File([validTestPng], "unauth.png", { type: "image/png" }),
    );

    const uploadRes = await app.request(
      "http://localhost/api/tasks/daily-updates",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${rita.cookie}`,
          "X-CSRF-Token": rita.csrfToken,
        },
        body: evidenceForm,
      },
      env,
    );
    expect(uploadRes.status).toBe(403);
    const uploadJson = (await uploadRes.json()) as any;
    expect(uploadJson.error?.code).toBe("NOT_ASSIGNED_TO_TASK");

    const completeRes = await app.request(
      `http://localhost/api/tasks/${task.id}/complete`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${rita.cookie}`,
          "X-CSRF-Token": rita.csrfToken,
        },
      },
      env,
    );
    expect(completeRes.status).toBe(403);
    const completeJson = (await completeRes.json()) as any;
    expect(completeJson.error?.code).toBe("NOT_ASSIGNED_TO_TASK");
  });

  it("22. reports exact incomplete task count (3 completed + 1 incomplete -> 1) when checking stage completion", async () => {
    const { env, login, projectId, stage1Id, tonyEmpId } = await setupFixture();
    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");

    const titles = ["Excavation", "PCC Bed", "Footing Rebar", "Curing Check"];
    const taskIds: string[] = [];
    for (const title of titles) {
      const res = await app.request(
        "http://localhost/api/tasks",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `tavattam_session=${admin.cookie}`,
            "X-CSRF-Token": admin.csrfToken,
          },
          body: JSON.stringify({
            projectId,
            projectStageId: stage1Id,
            title,
            employeeIds: [tonyEmpId],
          }),
        },
        env,
      );
      expect(res.status).toBe(201);
      taskIds.push(((await res.json()) as any).id);
    }

    // Complete first 3 tasks with photo evidence
    for (let i = 0; i < 3; i++) {
      const form = new FormData();
      form.append("projectId", projectId);
      form.append("projectStageId", stage1Id);
      form.append("taskId", taskIds[i]!);
      form.append("title", titles[i]!);
      form.append(
        "photos",
        new File([validTestPng], `task-${i}.png`, { type: "image/png" }),
      );
      const res = await app.request(
        "http://localhost/api/tasks/daily-updates",
        {
          method: "POST",
          headers: {
            Cookie: `tavattam_session=${tony.cookie}`,
            "X-CSRF-Token": tony.csrfToken,
          },
          body: form,
        },
        env,
      );
      expect(res.status).toBe(201);

      const completeRes = await app.request(
        `http://localhost/api/tasks/${taskIds[i]}/complete`,
        {
          method: "POST",
          headers: {
            Cookie: `tavattam_session=${tony.cookie}`,
            "X-CSRF-Token": tony.csrfToken,
          },
        },
        env,
      );
      expect(completeRes.status).toBe(200);
    }

    const blockedRes = await app.request(
      `http://localhost/api/projects/${projectId}/stages/${stage1Id}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          completionDate: "2026-11-12",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(blockedRes.status).toBe(409);
    const blockedJson = (await blockedRes.json()) as any;
    expect(blockedJson.error?.code).toBe("STAGE_TASKS_PENDING");
    expect(blockedJson.error?.details?.incompleteCount).toBe(1);
    expect(blockedJson.error?.details?.incompleteTasks?.map((t: any) => t.title)).toEqual([
      "Curing Check",
    ]);
  });
});
