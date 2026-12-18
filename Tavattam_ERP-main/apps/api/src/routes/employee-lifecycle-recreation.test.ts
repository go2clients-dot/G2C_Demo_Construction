import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { ApiError } from "../lib/http";
import { adminRoutes } from "./admin";
import { authRoutes } from "./auth";

interface MockPreparedStatement {
  _query: string;
  _bindings: any[];
  bind(...values: any[]): MockPreparedStatement;
  first<T = any>(colName?: string): Promise<T | null>;
  all<T = any>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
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
    "0079_user_bank_account_holder.sql",
    "0080_employee_drafts.sql",
    "0069_remove_internal_project_approval.sql",
    "0037_plan_table.sql",
    "0040_department_active_unique_index.sql",
    "0115_project_stage_employee_assignments.sql",
  ];
  for (const file of migrationFiles) {
    try {
      const content = readFileSync(
        resolve(process.cwd(), `packages/database/migrations/${file}`),
        "utf8",
      );
      for (const stmt of content.split("--> statement-breakpoint")) {
        const trimmed = stmt.trim();
        if (trimmed) db.exec(trimmed);
      }
    } catch (err) {
      console.error(`Error in migration ${file}:`, err);
    }
  }

  return {
    raw: db,
    prepare(query: string): MockPreparedStatement {
      return {
        _query: query,
        _bindings: [] as any[],
        bind(...values: any[]): MockPreparedStatement {
          const s = Object.create(this) as MockPreparedStatement;
          s._bindings = values.map((v: any) => typeof v === "boolean" ? (v ? 1 : 0) : v);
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
  };
}

function buildApp(db: ReturnType<typeof createMockD1>, user: any = null, documents = new Map<string, ArrayBuffer>()) {
  const app = new Hono<{ Bindings: any; Variables: any }>();
  app.use("*", async (c, next) => {
    c.env = {
      DB: db,
      APP_URL: "https://test.tavattam.com",
      DOCUMENTS: {
        get: async (key: string) => documents.has(key) ? { body: documents.get(key) } : null,
        put: async (key: string, body: ArrayBuffer) => { documents.set(key, body); },
        delete: async (key: string) => { documents.delete(key); },
      },
      DOCUMENTS_BUCKET: {
        delete: async () => {},
        get: async () => null,
        put: async () => {},
      },
    };
    c.set("user", user);
    await next();
  });

  app.onError((error, context) => {
    if (error instanceof ApiError) {
      return context.json(
        {
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
          },
        },
        error.status as any,
      );
    }
    return context.json({ error: { message: error.message } }, 500);
  });

  app.route("/admin", adminRoutes);
  app.route("/auth", authRoutes);
  return app;
}

async function setupSuperAdmin(db: ReturnType<typeof createMockD1>) {
  await db.prepare(`
    INSERT OR IGNORE INTO users (id, email, password_hash, role, display_name, is_active)
    VALUES ('usr_admin', 'admin@tavattam.com', 'hash', 'SUPER_ADMIN', 'Super Administrator', 1)
  `).run();
  await db.prepare(`
    INSERT INTO "Plan" (plan_token) VALUES ('TVT-BUSINESS@2026#X303')
  `).run();
}

describe("Employee Lifecycle & Email Recreation Verification", () => {
  it("blocks eligibility removal and deactivation for unfinished explicit stage assignments while allowing valid edits", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    db.raw.exec(`
      INSERT INTO departments (id, name, code, is_active)
      VALUES ('dept_test', 'Conflict Architecture', 'ARCH-TEST', 1);
      INSERT INTO stage_templates (id, name, description, default_order, is_active)
      VALUES ('stage_template_test', 'Template Stage Name', '', 1, 1);
      INSERT INTO stage_template_departments (stage_template_id, department_id)
      VALUES ('stage_template_test', 'dept_test');
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, department, department_id)
      VALUES ('usr_employee_test', 'employee-conflict@test.test', 'hash', 'EMPLOYEE', 'Conflict Employee', 1, 'Conflict Architecture', 'dept_test');
      INSERT INTO employees (id, employee_code, user_id, department_id, full_name, email, contact_number, designation, salary_paise, joining_date)
      VALUES ('employee_test', 'EMP-CONFLICT', 'usr_employee_test', 'dept_test', 'Conflict Employee', 'employee-conflict@test.test', '9999999999', 'Architect', 5000000, '2026-01-01');
      INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id)
      VALUES ('employee_stage_test', 'employee_test', 'stage_template_test');
      INSERT INTO projects (id, project_code, name, description, project_type, address, site_information, client_requirements, agreed_value_paise, status, created_by)
      VALUES ('project_test', 'PRJ-CONFLICT', 'Frozen Snapshot Project', '', 'RESIDENTIAL', 'Test address', '', '', 10000000, 'IN_PROGRESS', 'usr_admin');
      UPDATE projects SET stage_assignment_mode = 'EXPLICIT' WHERE id = 'project_test';
      INSERT INTO project_stages (id, project_id, stage_template_id, name_snapshot, description_snapshot, sequence, status)
      VALUES ('project_stage_test', 'project_test', 'stage_template_test', 'Frozen Stage Snapshot', '', 1, 'IN_PROGRESS');
      INSERT INTO project_stage_employee_assignments (id, project_id, project_stage_id, employee_id, assignment_type, assigned_by)
      VALUES ('project_stage_assignment_test', 'project_test', 'project_stage_test', 'employee_test', 'PRIMARY', 'usr_admin');
    `);

    const admin = {
      id: "usr_admin",
      role: "SUPER_ADMIN",
      modules: ["user_management"],
      permissions: ["users.update", "users.disable"],
    };
    const app = buildApp(db, admin);
    const patchJson = (path: string, fields: Record<string, unknown>) => app.request(path, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });

    const removeEligibility = await patchJson("/admin/users/usr_employee_test", { stageTemplateIds: [] });
    expect(removeEligibility.status).toBe(409);
    expect(await removeEligibility.json()).toMatchObject({
      error: {
        code: "EMPLOYEE_STAGE_ASSIGNMENT_CONFLICT",
        message: "Cannot remove this eligibility while Frozen Snapshot Project still assigns the employee to Frozen Stage Snapshot.",
      },
    });

    const deactivate = await patchJson("/admin/employees/employee_test/status", { employmentStatus: "INACTIVE" });
    expect(deactivate.status).toBe(409);
    expect(await deactivate.json()).toMatchObject({
      error: {
        code: "EMPLOYEE_STAGE_ASSIGNMENT_CONFLICT",
        message: "Complete or reassign Frozen Stage Snapshot in Frozen Snapshot Project before deactivating this employee.",
      },
    });

    const validEdit = await patchJson("/admin/users/usr_employee_test", { designation: "Senior Architect" });
    expect(validEdit.status).toBe(200);
    expect(db.raw.prepare("SELECT designation FROM employees WHERE id='employee_test'").get()).toMatchObject({
      designation: "Senior Architect",
    });
  });

  it("saves and prefills employee bank details through the authorized editor", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const admin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.create", "users.read", "users.update"] };
    const app = buildApp(db, admin);
    const json = (method: string, fields: Record<string, unknown>) => ({
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    const created = await app.request("/admin/users", json("POST", {
      fullName: "Asha Kumar",
      email: "asha@example.test",
      bankAccountHolderName: "  Asha R Kumar  ",
      bankAccountNumber: "00123456789",
      salaryPaise: 4500050,
      joiningDate: "2025-01-15",
    }));
    expect(created.status).toBe(201);
    const { id } = await created.json<{ id: string }>();
    const path = `/admin/users/${id}/employee-form`;
    const read = await app.request(path);
    expect(read.headers.get("Cache-Control")).toBe("no-store");
    expect(await read.json()).toMatchObject({
      bankAccountHolderName: "Asha R Kumar", salaryPaise: 4500050, joiningDate: "2025-01-15",
    });

    const projectReader = buildApp(db, { id: "project_reader", role: "EMPLOYEE", permissions: ["users.read"], modules: ["projects"] });
    expect((await projectReader.request(path)).status).toBe(403);
    expect((await projectReader.request(`/admin/users/${id}`, json("PATCH", { bankAccountHolderName: null }))).status).toBe(403);

    expect((await app.request(`/admin/users/${id}`, json("PATCH", { bankAccountHolderName: null }))).status).toBe(200);
    expect(await (await app.request(path)).json()).toMatchObject({ bankAccountHolderName: null, salaryPaise: 4500050 });
    expect(await db.prepare("SELECT bank_account_number FROM users WHERE id=?").bind(id).first("bank_account_number")).toBe("00123456789");
  });

  it("keeps document records and stored files consistent when a batch fails and is retried", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const admin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.read", "users.update"] };
    const documents = new Map<string, ArrayBuffer>();
    const app = buildApp(db, admin, documents);
    const path = "/admin/users/usr_admin/documents";
    const upload = (validSecondFile: boolean) => {
      const body = new FormData();
      body.append("file", new File(["%PDF-1.7"], "first.pdf", { type: "application/pdf" }));
      body.append("file", new File([validSecondFile ? "%PDF-1.7" : "invalid"], "second.pdf", { type: "application/pdf" }));
      return app.request(path, { method: "POST", body });
    };

    expect((await upload(false)).status).toBe(422);
    expect(documents.size).toBe(0);
    expect(await (await app.request(path)).json()).toEqual({ items: [] });
    expect((await upload(true)).status).toBe(201);
    expect(documents.size).toBe(2);
    const result = await (await app.request(path)).json<{ items: { fileName: string }[] }>();
    expect(result.items.map(({ fileName }) => fileName).sort()).toEqual(["first.pdf", "second.pdf"]);
  });

  it("requires a single department and preserves legacy assignments until one is explicitly selected", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    db.raw.exec(`
      INSERT INTO departments (id, name, code) VALUES ('ops', 'Operations', 'OPS'),
        ('design', 'Design', 'DSGN'), ('comma', 'Research, Design', 'RND');
      INSERT INTO stage_templates (id, name, default_order, department_id) VALUES
        ('planning', 'Employee planning', 1, 'ops'), ('review', 'Employee review', 2, 'design'),
        ('shared', 'Shared stage', 3, 'ops');
      INSERT INTO stage_template_departments (stage_template_id, department_id) VALUES ('shared', 'ops'), ('shared', 'design');
      INSERT INTO sub_stage_templates (id, master_stage_id, name, department_id) VALUES
        ('internal', 'shared', 'Internal drawing', 'ops'), ('general', 'shared', 'General drawing', NULL);
    `);
    const admin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.create", "users.read", "users.update"] };
    const app = buildApp(db, admin);
    const send = (path: string, method: string, fields: Record<string, unknown>) => app.request(path, {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields),
    });
    const profile = { fullName: "Stage Tester", email: "stage-tester@example.test", salaryPaise: 100000 };
    expect((await send("/admin/users", "POST", { ...profile, departmentIds: ["ops", "design"] })).status).toBe(422);
    expect((await send("/admin/users", "POST", { ...profile, department: "Operations, Design" })).status).toBe(422);
    expect((await send("/admin/employees", "POST", {
      ...profile, contactNumber: "1234567890", designation: "Engineer", joiningDate: "2025-01-15",
      departmentIds: ["ops", "design"],
    })).status).toBe(422);
    const added = await send("/admin/users", "POST", {
      ...profile, departmentId: "ops", stageTemplateIds: ["planning", "shared"], subStageTemplateIds: ["internal", "general"],
    });
    expect(added.status).toBe(201);
    const { id, employeeId } = await added.json<{ id: string; employeeId: string }>();
    const path = `/admin/users/${id}`;
    const stagePath = `/admin/employees/${employeeId}/stages`;
    db.raw.prepare("UPDATE users SET department = 'Operations, Design' WHERE id = ?").run(id);
    const getForm = async () => (await app.request(`${path}/employee-form`)).json();
    const getStages = async () => (await app.request(stagePath)).json();
    const legacyStages = await getStages();
    expect(await getForm()).toMatchObject({ departmentNames: "Operations, Design", requiresDepartmentSelection: true });
    const blocked = await send(path, "PATCH", { designation: "Planner" });
    expect(await blocked.json()).toMatchObject({ error: { code: "EMPLOYEE_DEPARTMENT_SELECTION_REQUIRED" } });
    expect((await send(path, "PATCH", { departmentId: null })).status).toBe(422);
    expect((await send(path, "PATCH", { departmentId: "ops", departmentIds: ["design"] })).status).toBe(422);
    expect((await send(stagePath, "PUT", { stageTemplateIds: [] })).status).toBe(422);
    expect((await send(path, "PATCH", { departmentId: "design", subStageTemplateIds: ["internal"] })).status).toBe(400);
    expect(await getStages()).toEqual(legacyStages);
    expect(await getForm()).toMatchObject({ departmentNames: "Operations, Design", requiresDepartmentSelection: true });

    expect((await send(path, "PATCH", { departmentId: "design" })).status).toBe(200);
    expect(await getForm()).toMatchObject({ departmentId: "design", departmentNames: "Design", requiresDepartmentSelection: false });
    const remaining = await getStages();
    expect(remaining).toMatchObject({ assignedStageTemplateIds: ["shared", "shared"], assignedSubStageTemplateIds: ["general"] });
    expect((await send(stagePath, "PUT", { stageTemplateIds: ["review", "shared"], subStageTemplateIds: ["general"] })).status).toBe(200);
    expect((await send(path, "PATCH", { department: "Research, Design" })).status).toBe(200);
    expect(await getForm()).toMatchObject({ departmentId: "comma", requiresDepartmentSelection: false });
  });

  it("saves incomplete employee drafts privately and completes them once with their retained documents", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const owner = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.create", "users.read", "users.update"] };
    const files = new Map<string, ArrayBuffer>();
    const app = buildApp(db, owner, files);
    const root = "/admin/employee-drafts";
    const employees = () => db.prepare("SELECT COUNT(*) count FROM employees").first("count");
    const userCount = () => db.prepare("SELECT COUNT(*) count FROM users").first("count");
    const multipart = (draft: unknown, file?: File) => {
      const data = new FormData();
      data.set("draft", JSON.stringify(draft));
      if (file) data.append("file", file);
      return data;
    };
    const create = (email: string, draftCompletion: { id: string; version: number; documentIds: string[] }, salaryPaise: number | null = 4250025) =>
      app.request("/admin/users", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName: "Draft Employee", email, salaryPaise, bankAccountNumber: "000111", moduleIds: ["projects"], draftCompletion }),
      });
    const form = {
      fullName: "Draft Employee", email: "incomplete", bankAccountNumber: "000111",
      attendanceConfiguration: { shiftId: "draft-shift" }, moduleIds: ["projects"],
      attendanceVerificationDefaultsOff: true,
    };
    const saved = await app.request(root, {
      method: "POST", body: multipart({ form }, new File(["%PDF-1.7"], "draft.pdf", { type: "application/pdf" })),
    });
    expect(saved.status).toBe(201);
    const draft = await saved.json<{ id: string; version: number; documents: { id: string; fileName: string }[] }>();
    const path = `${root}/${draft.id}`;
    const documentId = draft.documents[0]!.id;
    expect(await employees()).toBe(0);
    expect(await userCount()).toBe(1);
    expect(await db.prepare("SELECT COUNT(*) count FROM user_module_permissions").first("count")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) count FROM user_documents").first("count")).toBe(0);
    expect(await (await app.request(root)).json()).toEqual({ items: [{ id: draft.id, name: "Draft Employee" }] });
    const read = await app.request(path);
    expect(read.headers.get("Cache-Control")).toBe("no-store");
    expect(await read.json()).toMatchObject({ ...draft, form });
    expect(await (await app.request(`${path}/documents/${documentId}/download`)).text()).toBe("%PDF-1.7");

    const readOnly = buildApp(db, { ...owner, permissions: ["users.read"] });
    expect((await readOnly.request(root)).status).toBe(403);
    expect((await readOnly.request(path)).status).toBe(403);
    expect((await readOnly.request(`${path}/documents/${documentId}/download`)).status).toBe(403);

    const changed = await app.request(path, {
      method: "PUT", body: multipart({ version: draft.version, form: { ...form, email: "" }, documentIds: [documentId] }),
    });
    expect(changed.status).toBe(200);
    const { version } = await changed.json<{ version: number }>();
    const stale = await create("old@example.test", { id: draft.id, version: draft.version, documentIds: [documentId] });
    expect(stale.status).toBe(409);
    expect((await create("not-an-email", { id: draft.id, version, documentIds: [documentId] })).status).toBe(422);
    expect((await app.request(path)).status).toBe(200);

    const completion = { id: draft.id, version, documentIds: [documentId] };
    expect((await create("employee@example.test", completion, null)).status).toBe(422);
    expect((await app.request(path)).status).toBe(200);
    const attempts = await Promise.all([create("employee@example.test", completion), create("retry@example.test", completion)]);
    expect(attempts.map((response) => response.status).sort()).toEqual([200, 201]);
    const results = await Promise.all(attempts.map((response) => response.json<{ id: string }>()));
    expect(results[0]?.id).toBe(results[1]?.id);
    expect(await employees()).toBe(1);
    expect(await userCount()).toBe(2);
    expect(await (await app.request(root)).json()).toEqual({ items: [] });
    expect(await db.prepare("SELECT form_data FROM employee_drafts WHERE id = ?").bind(draft.id).first("form_data")).toBeNull();
    expect(await db.prepare("SELECT bank_account_number FROM users WHERE id = ?").bind(results[0]?.id).first("bank_account_number")).toBe("000111");
    expect(await (await app.request(`/admin/users/${results[0]?.id}/documents/${documentId}/download`)).text()).toBe("%PDF-1.7");

    const disposable = await app.request(root, {
      method: "POST", body: multipart({ form: {} }, new File(["%PDF-1.7"], "discard.pdf", { type: "application/pdf" })),
    });
    const { id: disposableId } = await disposable.json<{ id: string }>();
    expect(files.size).toBe(2);
    expect((await app.request(`${root}/${disposableId}`, { method: "DELETE" })).status).toBe(204);
    expect(files.size).toBe(1);
    expect((await app.request(`${root}/${disposableId}`)).status).toBe(404);
  });

  it("requires positive whole paise on employee creation and profile saves without rewriting legacy salaries", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const admin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.create", "users.read", "users.update"] };
    const app = buildApp(db, admin);
    const send = (path: string, method: string, fields: Record<string, unknown>) => app.request(path, {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields),
    });
    const details = {
      fullName: "Salary Tester", email: "salary-tester@example.test",
      contactNumber: "1234567890", designation: "Engineer", joiningDate: "2025-01-15",
    };
    for (const salaryPaise of [undefined, null, 0, -1, "100", 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      for (const path of ["/admin/users", "/admin/employees"]) {
        expect((await send(path, "POST", { ...details, salaryPaise })).status).toBe(422);
      }
    }
    const created = await send("/admin/users", "POST", { ...details, salaryPaise: 1 });
    expect(created.status).toBe(201);
    const { id, employeeId } = await created.json<{ id: string; employeeId: string }>();
    const path = `/admin/users/${id}`;
    expect((await send(path, "PATCH", { designation: "Senior Engineer" })).status).toBe(200);
    expect((await send(path, "PATCH", { salaryPaise: 0 })).status).toBe(422);
    expect(await db.prepare("SELECT salary_paise FROM employees WHERE id = ?").bind(employeeId).first("salary_paise")).toBe(1);

    db.raw.prepare("UPDATE employees SET salary_paise = NULL WHERE id = ?").run(employeeId);
    expect((await send(path, "PATCH", { designation: "Planner" })).status).toBe(422);
    expect(await db.prepare("SELECT salary_paise FROM employees WHERE id = ?").bind(employeeId).first("salary_paise")).toBeNull();
    expect((await send(path, "PATCH", { salaryPaise: 4250025 })).status).toBe(200);
    expect(await db.prepare("SELECT salary_paise FROM employees WHERE id = ?").bind(employeeId).first("salary_paise")).toBe(4250025);
  });

  it("1 to 4: Create employee -> Delete employee -> Recreate with same email -> Repeat deletion & creation", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.create", "users.read", "users.update", "users.disable", "settings.manage", "*"] };
    const app = buildApp(db, superAdmin);

    const testEmail = "engineer.vikram@tavattam.com";

    // Step 1: Create Employee (first time)
    const resCreate1 = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Vikram Kumar",
        salaryPaise: 100000,
        email: testEmail,
        role: "EMPLOYEE",
        contactNumber: "9876543210",
        designation: "Site Engineer",
        department: "dept_civil",
        moduleIds: ["projects", "labour_attendance"],
      }),
    });
    expect(resCreate1.status).toBe(201);
    const body1 = (await resCreate1.json()) as any;
    expect(body1.id).toBeDefined();
    expect(body1.employeeId).toBeDefined();
    const firstUserId = body1.id;
    const firstEmpId = body1.employeeId;

    // Verify employee and user exist in DB
    const emp1 = await db.prepare("SELECT id, user_id, email, employee_code, employment_status FROM employees WHERE id = ?").bind(firstEmpId).first<any>();
    expect(emp1).toBeDefined();
    expect(emp1.email).toBe(testEmail);
    expect(emp1.employment_status).toBe("ACTIVE");

    const user1 = await db.prepare("SELECT id, email, is_active FROM users WHERE id = ?").bind(firstUserId).first<any>();
    expect(user1).toBeDefined();
    expect(user1.email).toBe(testEmail);
    expect(user1.is_active).toBe(1);

    // Step 2: Delete Employee (employee without dependent records -> permanent delete)
    const resDel1 = await app.request(`/admin/employees/${firstEmpId}`, {
      method: "DELETE",
    });
    expect(resDel1.status).toBe(200);
    const delBody1 = (await resDel1.json()) as any;
    expect(delBody1.success).toBe(true);

    // Verify record was permanently deleted from DB since it had zero dependencies
    const checkEmp1Deleted = await db.prepare("SELECT id FROM employees WHERE id = ?").bind(firstEmpId).first();
    expect(checkEmp1Deleted).toBeNull();
    const checkUser1Deleted = await db.prepare("SELECT id FROM users WHERE id = ?").bind(firstUserId).first();
    expect(checkUser1Deleted).toBeNull();

    // Step 3: Create employee using the same email — must succeed!
    const resCreate2 = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Vikram Kumar New",
        salaryPaise: 100000,
        email: testEmail,
        role: "EMPLOYEE",
        contactNumber: "9876543211",
        designation: "Senior Engineer",
        department: "dept_civil",
        moduleIds: ["projects"],
      }),
    });
    expect(resCreate2.status).toBe(201);
    const body2 = (await resCreate2.json()) as any;
    expect(body2.id).toBeDefined();
    expect(body2.id).not.toBe(firstUserId);
    expect(body2.employeeId).toBeDefined();
    expect(body2.employeeId).not.toBe(firstEmpId);
    const secondUserId = body2.id;
    const secondEmpId = body2.employeeId;

    // Verify new employee has fresh IDs and active status
    const emp2 = await db.prepare("SELECT id, user_id, email, employee_code, employment_status FROM employees WHERE id = ?").bind(secondEmpId).first<any>();
    expect(emp2).toBeDefined();
    expect(emp2.email).toBe(testEmail);
    expect(emp2.employment_status).toBe("ACTIVE");

    // Step 4: Repeat deletion and creation process
    const resDel2 = await app.request(`/admin/employees/${secondEmpId}`, {
      method: "DELETE",
    });
    expect(resDel2.status).toBe(200);

    const resCreate3 = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Vikram Kumar Third",
        salaryPaise: 100000,
        email: testEmail,
        role: "EMPLOYEE",
        contactNumber: "9876543212",
        designation: "Project Head",
        department: "dept_civil",
      }),
    });
    expect(resCreate3.status).toBe(201);
    const body3 = (await resCreate3.json()) as any;
    expect(body3.id).not.toBe(secondUserId);
    expect(body3.employeeId).not.toBe(secondEmpId);
  });

  it("5. Duplicate active emails are prevented", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.create", "users.read", "users.update", "users.disable", "settings.manage", "*"] };
    const app = buildApp(db, superAdmin);

    const activeEmail = "active.user@tavattam.com";

    // Create an active employee
    const res1 = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Active User",
        salaryPaise: 100000,
        email: activeEmail,
        role: "EMPLOYEE",
        contactNumber: "9111111111",
        designation: "Engineer",
      }),
    });
    expect(res1.status).toBe(201);

    // Attempting to create another employee with same active email must fail with 409
    const resDuplicate = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Duplicate User",
        salaryPaise: 100000,
        email: activeEmail,
        role: "EMPLOYEE",
        contactNumber: "9222222222",
        designation: "Engineer",
      }),
    });
    expect(resDuplicate.status).toBe(409);
    const errBody = (await resDuplicate.json()) as any;
    expect(errBody.error.code).toBe("USER_ALREADY_EXISTS");

    // Also verify duplicate against Super Admin email
    const resAdminDuplicate = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Admin Impersonator",
        email: "admin@tavattam.com",
        role: "EMPLOYEE",
        contactNumber: "9333333333",
        designation: "Engineer",
      }),
    });
    expect(resAdminDuplicate.status).toBe(409);
  });

  it("6. Deleted employee login access and active sessions are revoked", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.create", "users.read", "users.update", "users.disable", "settings.manage", "*"] };
    const app = buildApp(db, superAdmin);

    // Create employee
    const res = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Login Test Employee",
        salaryPaise: 100000,
        email: "login.test@tavattam.com",
        role: "EMPLOYEE",
        contactNumber: "9888888888",
        designation: "Officer",
      }),
    });
    expect(res.status).toBe(201);
    const user = (await res.json()) as any;

    // Simulate active session
    await db.prepare("INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, last_seen_at) VALUES ('sess_test', ?, 'hash', 'csrf', '2099-01-01', '2026-11-25')").bind(user.id).run();

    // Verify session exists
    const sessBefore = await db.prepare("SELECT id FROM sessions WHERE user_id = ?").bind(user.id).first();
    expect(sessBefore).toBeDefined();

    // Delete employee
    const delRes = await app.request(`/admin/employees/${user.employeeId}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);

    // Verify session was revoked immediately
    const sessAfter = await db.prepare("SELECT id FROM sessions WHERE user_id = ?").bind(user.id).first();
    expect(sessAfter).toBeNull();
  });

  it("7. Preserves historical records with archive and ensures new employee has isolated permissions", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.create", "users.read", "users.update", "users.disable", "settings.manage", "*"] };
    const app = buildApp(db, superAdmin);

    const historyEmail = "history.emp@tavattam.com";

    // 1. Create employee
    const resCreate = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Historical Emp",
        salaryPaise: 100000,
        email: historyEmail,
        role: "EMPLOYEE",
        contactNumber: "9777777777",
        designation: "Supervisor",
        moduleIds: ["projects", "money_management", "labour_attendance"],
      }),
    });
    expect(resCreate.status).toBe(201);
    const oldEmp = (await resCreate.json()) as any;

    // 2. Attach a historical operational record (daily site report created by this user)
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by, status) VALUES ('prj_h', 'PRJ-H', 'Hist Villa', 'RESIDENTIAL', 'Addr', 50000000, 'usr_admin', 'ACTIVE')").run();
    await db.prepare("INSERT INTO daily_site_reports (id, project_id, report_date, work_completed, work_in_progress, next_day_plan, status, created_by) VALUES ('dsr_h1', 'prj_h', '2026-11-20', 'Done', 'Progress', 'Next', 'SUBMITTED', ?)").bind(oldEmp.id).run();

    // 3. Delete employee -> must NOT hard-delete because historical records exist
    const delRes = await app.request(`/admin/employees/${oldEmp.employeeId}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);

    // Verify historical report still references old user ID intact
    const report = await db.prepare("SELECT id, created_by FROM daily_site_reports WHERE id = 'dsr_h1'").first<any>();
    expect(report).toBeDefined();
    expect(report.created_by).toBe(oldEmp.id);

    // Verify old user and employee records have status INACTIVE and archived email
    const archivedEmp = await db.prepare("SELECT id, email, employment_status FROM employees WHERE id = ?").bind(oldEmp.employeeId).first<any>();
    expect(archivedEmp).toBeDefined();
    expect(archivedEmp.employment_status).toBe("INACTIVE");
    expect(archivedEmp.email).toContain("_deleted_");

    const archivedUser = await db.prepare("SELECT id, email, is_active FROM users WHERE id = ?").bind(oldEmp.id).first<any>();
    expect(archivedUser).toBeDefined();
    expect(archivedUser.is_active).toBe(0);
    expect(archivedUser.email).toContain("_deleted_");

    // 4. Now create a new employee with the exact same original email historyEmail
    const resRecreate = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "New Emp Same Email",
        salaryPaise: 100000,
        email: historyEmail,
        role: "EMPLOYEE",
        contactNumber: "9555555555",
        designation: "Assistant Engineer",
        moduleIds: ["update_task"], // completely different permissions
      }),
    });
    expect(resRecreate.status).toBe(201);
    const newEmp = (await resRecreate.json()) as any;

    expect(newEmp.id).not.toBe(oldEmp.id);
    expect(newEmp.employeeId).not.toBe(oldEmp.employeeId);

    // Verify new employee has ONLY their assigned permission (update_task), not old ones
    const newPerms = await db.prepare("SELECT module_id FROM user_module_permissions WHERE user_id = ?").bind(newEmp.id).all<{ module_id: string }>();
    const permList = (newPerms.results || []).map((p: any) => p.module_id);
    expect(permList).toContain("update_task");
    expect(permList).not.toContain("money_management");
    expect(permList).not.toContain("labour_attendance");

    // Verify historical report STILL belongs to the old user ID, not the new user ID
    const reportCheck = await db.prepare("SELECT id, created_by FROM daily_site_reports WHERE id = 'dsr_h1'").first<any>();
    expect(reportCheck.created_by).toBe(oldEmp.id);
    expect(reportCheck.created_by).not.toBe(newEmp.id);

    // Foreign key check passes 100%
    const fkCheck = await db.prepare("PRAGMA foreign_key_check").all();
    expect(fkCheck.results.length).toBe(0);
  });

  it("8. Self-heals pre-existing soft-deleted records from prior bug", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: ["users.create", "users.read", "users.update", "users.disable", "settings.manage", "*"] };
    const app = buildApp(db, superAdmin);

    const legacyEmail = "legacy.deleted@tavattam.com";

    // Manually insert an inactive employee row with old un-archived email (as created by previous soft-delete)
    await db.prepare("INSERT INTO users (id, email, password_hash, role, display_name, is_active) VALUES ('usr_legacy', ?, 'h', 'EMPLOYEE', 'Legacy Old', 0)").bind(legacyEmail).run();
    await db.prepare("INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, employment_status) VALUES ('emp_legacy', 'TAV-E-LEGACY', 'usr_legacy', 'Legacy Old', ?, '9999999999', 'Old Role', '2026-01-01', 'INACTIVE')").bind(legacyEmail).run();

    // Now an admin tries to create an employee with that legacy email
    const resCreate = await app.request("/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Fresh Employee",
        salaryPaise: 100000,
        email: legacyEmail,
        role: "EMPLOYEE",
        contactNumber: "9444444444",
        designation: "Fresh Role",
      }),
    });

    if (resCreate.status !== 201) console.log("RES_CREATE_7_ERR:", await resCreate.json());
    expect(resCreate.status).toBe(201);
    const freshEmp = (await resCreate.json()) as any;
    expect(freshEmp.id).toBeDefined();
    expect(freshEmp.id).not.toBe("usr_legacy");

    const empCheck = await db.prepare("SELECT id, email, employment_status FROM employees WHERE id = ?").bind(freshEmp.employeeId).first<any>();
    expect(empCheck.email).toBe(legacyEmail);
    expect(empCheck.employment_status).toBe("ACTIVE");
  });
});
