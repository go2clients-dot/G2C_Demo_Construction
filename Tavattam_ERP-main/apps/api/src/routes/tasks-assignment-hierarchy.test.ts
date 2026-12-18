import { requestFixtureLogin } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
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
    "0039_labour_roles.sql",
    "0043_task_assignment_hierarchy.sql",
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
        httpMetadata: { contentType: "image/jpeg" },
        customMetadata: item.metadata,
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

describe("Stage Task Assignment Hierarchy & Role-based Permissions", () => {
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

    const labour1Id = crypto.randomUUID();
    const labour2Id = crypto.randomUUID();
    const otherLabourId = crypto.randomUUID();

    const projectId = crypto.randomUUID();
    const otherProjectId = crypto.randomUUID();
    const stageId = crypto.randomUUID();
    const stageTemplateId = crypto.randomUUID();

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
        ('${tonyEmpId}', '${tonyUserId}', 'EMP-TONY', 'Tony', 'Site Engineer', 'tony@test.com', '9876543210', '2026-01-01', 'ACTIVE'),
        ('${ritaEmpId}', '${ritaUserId}', 'EMP-RITA', 'Rita', 'Supervisor', 'rita@test.com', '9876543211', '2026-01-01', 'ACTIVE'),
        ('${unassignedEmpId}', '${unassignedUserId}', 'EMP-OTHER', 'Unassigned User', 'Helper', 'unassigned@test.com', '9876543212', '2026-01-01', 'ACTIVE');
    `);

    // Insert Projects
    mockDb.raw.exec(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by)
      VALUES
        ('${projectId}', 'PRJ-MAIN', 'Main Office Complex', 'Corporate building', 'COMMERCIAL', 'Chennai', 500000000, 'ACTIVE', '${adminUserId}'),
        ('${otherProjectId}', 'PRJ-OTHER', 'Residential Villa', 'Villa project', 'RESIDENTIAL', 'Goa', 300000000, 'ACTIVE', '${adminUserId}');
    `);

    // Insert Stage Template & Project Stage
    mockDb.raw.exec(`
      INSERT INTO stage_templates (id, name, default_order, is_active)
      VALUES ('${stageTemplateId}', 'Foundation & Plinth', 1, 1);

      INSERT INTO project_stages (id, project_id, stage_template_id, name_snapshot, sequence, status)
      VALUES ('${stageId}', '${projectId}', '${stageTemplateId}', 'Foundation & Plinth', 1, 'LOCKED');
    `);

    // Assign Tony & Rita to Project
    mockDb.raw.exec(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES
        ('${crypto.randomUUID()}', '${projectId}', '${tonyEmpId}', 'SITE_ENGINEER', '${adminUserId}'),
        ('${crypto.randomUUID()}', '${projectId}', '${ritaEmpId}', 'SUPERVISOR', '${adminUserId}');
    `);

    // Assign Tony to Stage Template (Rita is NOT assigned to this stage template)
    mockDb.raw.exec(`
      INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id)
      VALUES ('${crypto.randomUUID()}', '${tonyEmpId}', '${stageTemplateId}');
    `);

    // Insert Labours
    mockDb.raw.exec(`
      INSERT INTO labours (id, name, phone_number, daily_wage_paise, created_by, status)
      VALUES
        ('${labour1Id}', 'Ramesh Kumar', '9876500001', 50000, '${adminUserId}', 'ACTIVE'),
        ('${labour2Id}', 'Suresh Patel', '9876500002', 60000, '${adminUserId}', 'ACTIVE'),
        ('${otherLabourId}', 'Other Labourer', '9876500003', 50000, '${adminUserId}', 'ACTIVE');

      INSERT INTO labour_project_assignments (id, project_id, labour_id, assigned_by, is_active)
      VALUES
        ('${crypto.randomUUID()}', '${projectId}', '${labour1Id}', '${adminUserId}', 1),
        ('${crypto.randomUUID()}', '${projectId}', '${labour2Id}', '${adminUserId}', 1),
        ('${crypto.randomUUID()}', '${otherProjectId}', '${otherLabourId}', '${adminUserId}', 1);
    `);

    // Module permissions
    mockDb.raw.exec(`
      INSERT INTO user_module_permissions (id, user_id, module_id)
      VALUES
        ('${crypto.randomUUID()}', '${tonyUserId}', 'projects'),
        ('${crypto.randomUUID()}', '${tonyUserId}', 'update_task'),
        ('${crypto.randomUUID()}', '${ritaUserId}', 'projects'),
        ('${crypto.randomUUID()}', '${ritaUserId}', 'update_task');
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

    const admin = await login("admin@test.com");
    const tony = await login("tony@test.com");
    const rita = await login("rita@test.com");
    const unassigned = await login("unassigned@test.com");

    return {
      env,
      mockDb,
      admin,
      tony,
      rita,
      unassigned,
      adminUserId,
      tonyUserId,
      ritaUserId,
      tonyEmpId,
      ritaEmpId,
      unassignedEmpId,
      labour1Id,
      labour2Id,
      otherLabourId,
      projectId,
      otherProjectId,
      stageId,
    };
  }

  it("1. GET /api/tasks/assignee-options returns stage employees for Admin, and Myself + project labourers for Employee", async () => {
    const fix = await setupFixture();

    // Admin request
    const adminRes = await app.request(
      `http://localhost/api/tasks/assignee-options?projectId=${fix.projectId}&stageId=${fix.stageId}`,
      { headers: { Cookie: `tavattam_session=${fix.admin.cookie}` } },
      fix.env,
    );
    expect(adminRes.status).toBe(200);
    const adminData = await adminRes.json<any>();
    expect(adminData.isAdmin).toBe(true);
    // Only Tony is assigned to this stage template (Rita is not assigned to this stage)
    expect(adminData.employees.some((e: any) => e.id === fix.tonyEmpId)).toBe(true);
    expect(adminData.employees.some((e: any) => e.id === fix.ritaEmpId)).toBe(false);

    // Tony (Employee assigned to stage) request
    const tonyRes = await app.request(
      `http://localhost/api/tasks/assignee-options?projectId=${fix.projectId}&stageId=${fix.stageId}`,
      { headers: { Cookie: `tavattam_session=${fix.tony.cookie}` } },
      fix.env,
    );
    expect(tonyRes.status).toBe(200);
    const tonyData = await tonyRes.json<any>();
    expect(tonyData.isAdmin).toBe(false);
    expect(tonyData.myself?.id).toBe(fix.tonyEmpId);
    // Active project labourers
    expect(tonyData.labourers.some((l: any) => l.id === fix.labour1Id)).toBe(true);
    expect(tonyData.labourers.some((l: any) => l.id === fix.labour2Id)).toBe(true);
    // Does not include otherProjectId labourer
    expect(tonyData.labourers.some((l: any) => l.id === fix.otherLabourId)).toBe(false);

    // Rita (Employee NOT assigned to stage) request
    const ritaRes = await app.request(
      `http://localhost/api/tasks/assignee-options?projectId=${fix.projectId}&stageId=${fix.stageId}`,
      { headers: { Cookie: `tavattam_session=${fix.rita.cookie}` } },
      fix.env,
    );
    expect(ritaRes.status).toBe(403);
  });

  it("2. Admin can create task and assign to stage employee; rejects unassigned employee", async () => {
    const fix = await setupFixture();

    // Assign to Tony
    const res = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.admin.cookie}`,
          "X-CSRF-Token": fix.admin.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Admin Assigned Task to Tony",
          assignedType: "EMPLOYEE",
          assignedEmployeeId: fix.tonyEmpId,
        }),
      },
      fix.env,
    );
    expect(res.status).toBe(201);
    const body = await res.json<any>();
    expect(body.status).toBe("IN_PROGRESS");

    // The first assigned task starts only its parent stage.
    const stageRow = fix.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id = ?").get(fix.stageId) as any;
    expect(stageRow.status).toBe("IN_PROGRESS");

    // Task record retains creator separately from assignee
    const taskRow = fix.mockDb.raw.prepare(
      "SELECT created_by, assigned_to_type, assigned_employee_id, assigned_labour_id FROM project_tasks WHERE id = ?"
    ).get(body.id) as any;
    expect(taskRow.created_by).toBe(fix.adminUserId);
    expect(taskRow.assigned_to_type).toBe("EMPLOYEE");
    expect(taskRow.assigned_employee_id).toBe(fix.tonyEmpId);
    expect(taskRow.assigned_labour_id).toBeNull();

    // project_task_assignments row inserted
    const asgnRow = fix.mockDb.raw.prepare(
      "SELECT employee_id FROM project_task_assignments WHERE task_id = ?"
    ).get(body.id) as any;
    expect(asgnRow.employee_id).toBe(fix.tonyEmpId);

    // Reject assigning unassigned employee
    const badRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.admin.cookie}`,
          "X-CSRF-Token": fix.admin.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Invalid Employee Task",
          assignedType: "EMPLOYEE",
          assignedEmployeeId: fix.unassignedEmpId,
        }),
      },
      fix.env,
    );
    expect(badRes.status).toBe(422);
  });

  it("3. Employee can create task for Myself or assign to active project labourer; cannot assign other employees", async () => {
    const fix = await setupFixture();

    // 1. Tony creates task for Myself
    const myselfRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Tony Self Task",
          assignedType: "EMPLOYEE",
          assignedEmployeeId: fix.tonyEmpId,
        }),
      },
      fix.env,
    );
    expect(myselfRes.status).toBe(201);
    const myselfTask = await myselfRes.json<any>();
    expect(myselfTask.title).toBe("Tony Self Task");

    // 2. Tony creates task for project labourer (Ramesh Kumar)
    const labourRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Excavation Work for Ramesh",
          assignedType: "LABOUR",
          assignedLabourId: fix.labour1Id,
        }),
      },
      fix.env,
    );
    expect(labourRes.status).toBe(201);
    const labourTask = await labourRes.json<any>();

    // Verify database record for labour task
    const labourTaskRow = fix.mockDb.raw.prepare(
      "SELECT created_by, assigned_to_type, assigned_employee_id, assigned_labour_id FROM project_tasks WHERE id = ?"
    ).get(labourTask.id) as any;
    expect(labourTaskRow.created_by).toBe(fix.tonyUserId);
    expect(labourTaskRow.assigned_to_type).toBe("LABOUR");
    expect(labourTaskRow.assigned_employee_id).toBe(fix.tonyEmpId);
    expect(labourTaskRow.assigned_labour_id).toBe(fix.labour1Id);

    // Labour metadata coexists with the employee owner responsible for the task.
    const noAsgn = fix.mockDb.raw.prepare(
      "SELECT COUNT(*) c FROM project_task_assignments WHERE task_id = ?"
    ).get(labourTask.id) as any;
    expect(noAsgn.c).toBe(1);

    // 3. Tony tries to assign Rita (another employee) -> 403 FORBIDDEN
    const forbiddenRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Tony Assigning Rita",
          assignedType: "EMPLOYEE",
          assignedEmployeeId: fix.ritaEmpId,
        }),
      },
      fix.env,
    );
    expect(forbiddenRes.status).toBe(403);

    // 4. Tony tries to assign otherProject labourer -> 422 LABOUR_NOT_ASSIGNED_TO_PROJECT
    const invalidLabourRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Assign Unrelated Labourer",
          assignedType: "LABOUR",
          assignedLabourId: fix.otherLabourId,
        }),
      },
      fix.env,
    );
    expect(invalidLabourRes.status).toBe(422);

    // 5. Unassigned employee cannot create tasks on this stage -> 403 or 404
    const unassignedRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.unassigned.cookie}`,
          "X-CSRF-Token": fix.unassigned.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Unassigned Creation",
        }),
      },
      fix.env,
    );
    expect([403, 404].includes(unassignedRes.status)).toBe(true);
  });

  it("4. Task list returns assigned labourer name and creator separately; allows authorized employee to complete labour task with photo proof", async () => {
    const fix = await setupFixture();

    // Tony creates labour task
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Ramesh Masonry Task",
          assignedType: "LABOUR",
          assignedLabourId: fix.labour1Id,
        }),
      },
      fix.env,
    );
    expect(createRes.status).toBe(201);
    const { id: taskId } = await createRes.json<any>();

    // GET /api/tasks lists the task with labour info
    const listRes = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&stageId=${fix.stageId}`,
      { headers: { Cookie: `tavattam_session=${fix.tony.cookie}` } },
      fix.env,
    );
    expect(listRes.status).toBe(200);
    const listData = await listRes.json<any>();
    const taskItem = listData.items.find((t: any) => t.id === taskId);
    expect(taskItem).toBeTruthy();
    expect(taskItem.assignedToType).toBe("LABOUR");
    expect(taskItem.assignedLabourName).toBe("Ramesh Kumar");
    expect(taskItem.assignedNames).toEqual(["Ramesh Kumar (Labour)"]);
    expect(taskItem.createdByName).toBe("Tony");
    expect(taskItem.totalAssigneesCount).toBe(1);

    // Attempting completion without photo evidence throws 422
    const failCompleteRes = await app.request(
      `http://localhost/api/tasks/${taskId}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
      },
      fix.env,
    );
    expect(failCompleteRes.status).toBe(422);

    // Add required photo proof
    const dailyUpdateId = crypto.randomUUID();
    const photoId = crypto.randomUUID();
    fix.mockDb.raw.exec(`
      INSERT INTO daily_task_updates (id, task_id, project_id, project_stage_id, title, remarks, submission_date, employee_id, employee_name, created_by)
      VALUES ('${dailyUpdateId}', '${taskId}', '${fix.projectId}', '${fix.stageId}', 'Task progress', 'Work completed', '2026-11-26', '${fix.tonyEmpId}', 'Tony', '${fix.tonyUserId}');

      INSERT INTO daily_task_photos (id, daily_task_id, project_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by)
      VALUES ('${photoId}', '${dailyUpdateId}', '${fix.projectId}', 'photos/${photoId}.jpg', 'evidence.jpg', 'image/jpeg', 1024, 'chk123', '${fix.tonyUserId}');
    `);

    // Tony (stage authorized employee) completes labour task
    const completeRes = await app.request(
      `http://localhost/api/tasks/${taskId}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
      },
      fix.env,
    );
    expect(completeRes.status).toBe(200);
    const completeBody = await completeRes.json<any>();
    expect(completeBody.status).toBe("COMPLETED");

    // Task is now COMPLETED in database
    const dbTask = fix.mockDb.raw.prepare("SELECT status, completed_by FROM project_tasks WHERE id = ?").get(taskId) as any;
    expect(dbTask.status).toBe("COMPLETED");
    expect(dbTask.completed_by).toBe(fix.tonyUserId);
  });

  it("5. Incomplete labour task blocks stage completion submission; clients are blocked from viewing tasks", async () => {
    const fix = await setupFixture();

    // 1. Create a task assigned to labourer
    const createRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Incomplete Labour Task",
          assignedType: "LABOUR",
          assignedLabourId: fix.labour1Id,
        }),
      },
      fix.env,
    );
    expect(createRes.status).toBe(201);
    const { id: taskId } = await createRes.json<any>();

    // Stage was transitioned to IN_PROGRESS upon task creation.
    const stageRow = fix.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id = ?").get(fix.stageId) as any;
    expect(stageRow.status).toBe("IN_PROGRESS");

    // Give Tony SITE_SUPERVISOR role on project to test stage completion request
    fix.mockDb.raw.exec(`
      UPDATE project_employee_assignments SET role = 'SITE_SUPERVISOR' WHERE employee_id = '${fix.tonyEmpId}';
      INSERT INTO user_module_permissions (id, user_id, module_id) VALUES ('${crypto.randomUUID()}', '${fix.tonyUserId}', 'site_reviews');
    `);

    // Attempting to submit stage completion while labour task is incomplete throws 409 STAGE_TASKS_PENDING
    const formData = new FormData();
    formData.append("actualCompletionDate", "2026-11-20");
    formData.append("remarks", "Ready for inspection");
    formData.append("idempotencyKey", crypto.randomUUID());
    formData.append("evidence", new File([new Uint8Array([1, 2, 3])], "stage.jpg", { type: "image/jpeg" }));

    const submitRes = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stageId}/submissions`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
        body: formData,
      },
      fix.env,
    );
    expect(submitRes.status).toBe(409);
    const submitErr = await submitRes.json<any>();
    expect(submitErr.error.code).toBe("STAGE_TASKS_PENDING");

    // 2. Client role verification: clients cannot view tasks
    const clientUserId = crypto.randomUUID();
    const clientPassHash = await hashPassword("Password123!");
    fix.mockDb.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('${clientUserId}', 'client@test.com', '${clientPassHash}', 'CLIENT', 'Client User', 1, 0);
    `);
    const clientLoginRes = await requestFixtureLogin(app, fix.env, { email: "client@test.com", password: "Password123!" });
    const clientCookie = (clientLoginRes.headers.get("set-cookie") ?? "").match(/tavattam_session=([^;]+)/)?.[1] ?? "";

    const clientViewTasksRes = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}`,
      { headers: { Cookie: `tavattam_session=${clientCookie}` } },
      fix.env,
    );
    expect([401, 403].includes(clientViewTasksRes.status)).toBe(true);
  });

  it("7. Task Labour Selection: Multiple labourers assignment and auto-assign to employee when none selected", async () => {
    const fix = await setupFixture();

    // 1. Tony creates a task selecting multiple labourers (labour1 and labour2)
    const multiLabourRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Multi-Labour Joint Concrete Work",
          assignedType: "LABOUR",
          assignedLabourIds: [fix.labour1Id, fix.labour2Id],
        }),
      },
      fix.env,
    );
    expect(multiLabourRes.status).toBe(201);
    const multiTask = await multiLabourRes.json<any>();

    // Verify database record
    const taskRow = fix.mockDb.raw.prepare(
      "SELECT assigned_to_type, assigned_labour_id FROM project_tasks WHERE id = ?"
    ).get(multiTask.id) as any;
    expect(taskRow.assigned_to_type).toBe("LABOUR");
    expect(taskRow.assigned_labour_id).toBe(fix.labour1Id);

    // Verify project_task_labour_assignments table has both labourers
    const labourRows = fix.mockDb.raw.prepare(
      "SELECT labour_id FROM project_task_labour_assignments WHERE task_id = ?"
    ).all(multiTask.id) as any[];
    expect(labourRows.map((r: any) => r.labour_id).sort()).toEqual([fix.labour1Id, fix.labour2Id].sort());

    // Verify GET /tasks returns both labour names and total count = 2
    const listRes = await app.request(
      `http://localhost/api/tasks?projectId=${fix.projectId}&stageId=${fix.stageId}`,
      { headers: { Cookie: `tavattam_session=${fix.tony.cookie}` } },
      fix.env,
    );
    expect(listRes.status).toBe(200);
    const listData = await listRes.json<any>();
    const foundTask = listData.items.find((t: any) => t.id === multiTask.id);
    expect(foundTask).toBeDefined();
    expect(foundTask.assignedLabourName).toContain("Ramesh Kumar");
    expect(foundTask.assignedLabourName).toContain("Suresh Patel");
    expect(foundTask.totalAssigneesCount).toBe(2);

    // 2. Tony creates a task with NO labourer selected -> Automatically assigned to Tony (logged-in employee)
    const noLabourRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${fix.tony.cookie}`,
          "X-CSRF-Token": fix.tony.csrfToken,
        },
        body: JSON.stringify({
          projectId: fix.projectId,
          projectStageId: fix.stageId,
          title: "Self Task with No Labourers Checked",
          assignedLabourIds: [],
        }),
      },
      fix.env,
    );
    expect(noLabourRes.status).toBe(201);
    const selfTask = await noLabourRes.json<any>();

    const selfTaskRow = fix.mockDb.raw.prepare(
      "SELECT assigned_to_type, assigned_employee_id, assigned_labour_id FROM project_tasks WHERE id = ?"
    ).get(selfTask.id) as any;
    expect(selfTaskRow.assigned_to_type).toBe("EMPLOYEE");
    expect(selfTaskRow.assigned_employee_id).toBe(fix.tonyEmpId);
    expect(selfTaskRow.assigned_labour_id).toBeNull();

    // Verify project_task_assignments row inserted for Tony
    const selfAsgn = fix.mockDb.raw.prepare(
      "SELECT employee_id FROM project_task_assignments WHERE task_id = ?"
    ).get(selfTask.id) as any;
    expect(selfAsgn.employee_id).toBe(fix.tonyEmpId);
  });
});
