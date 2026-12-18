import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateDepartmentCode } from "@tavattam/shared";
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
    "0040_department_active_unique_index.sql",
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
    prepare(query: string) {
      return {
        _query: query,
        _bindings: [] as any[],
        bind(...values: any[]) {
          const s = Object.create(this);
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

async function loginAdmin(env: any) {
  await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
  }, env), 201, "bootstrap");

  env.DB.raw.exec("UPDATE users SET must_change_password = 0 WHERE email = 'admin@local.test'");

  const res = await requestFixtureLogin(app, env, { identifier: "admin@local.test", password: "Admin-Bootstrap-2026!", portal: "ADMIN" });

  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json = await res.json() as { csrfToken: string };

  return { cookie, csrfToken: json.csrfToken };
}

describe("Phase 1: Department Management & Foundation Tests", () => {
  it("1. Baseline departments Architecture and Civil are present after migration", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    const res = await app.request("http://localhost/api/admin/departments", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);

    expect(res.status).toBe(200);
    const body = await res.json() as { items: any[] };
    expect(body.items.length).toBeGreaterThanOrEqual(2);

    const arch = body.items.find((d) => d.code === "ARCH");
    const civil = body.items.find((d) => d.code === "CIVIL");

    expect(arch).toBeDefined();
    expect(arch.name).toBe("Architecture");
    expect(arch.isActive).toBe(true);

    expect(civil).toBeDefined();
    expect(civil.name).toBe("Civil");
    expect(civil.isActive).toBe(true);
  });

  it("2. Creating a department works and rejects duplicate names and codes", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Create a new department
    const createRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        name: "Electrical",
        code: "ELEC",
        description: "Electrical systems and wiring",
      }),
    }, env);

    expect(createRes.status).toBe(201);
    const created = await createRes.json() as any;
    expect(created.name).toBe("Electrical");
    expect(created.code).toBe("ELEC");
    expect(created.isActive).toBe(true);

    // Duplicate name (case-insensitive and trimmed)
    const dupNameRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        name: "  electrical  ",
        code: "ELEC2",
      }),
    }, env);
    expect(dupNameRes.status).toBe(409);
    const dupNameError = await dupNameRes.json() as any;
    expect(dupNameError.error.code).toBe("DEPARTMENT_NAME_EXISTS");

    // Duplicate code (case-insensitive and trimmed)
    const dupCodeRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        name: "Electronics",
        code: "elec",
      }),
    }, env);
    expect(dupCodeRes.status).toBe(409);
    const dupCodeError = await dupCodeRes.json() as any;
    expect(dupCodeError.error.code).toBe("DEPARTMENT_CODE_EXISTS");
  });

  it("3. Department editing and activation/deactivation work correctly", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Create Plumbing department
    const createRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        name: "Plumbing",
        code: "PLUMB",
        description: "Water supply and drainage",
      }),
    }, env);
    const created = await createRes.json() as any;
    const deptId = created.id;

    // Edit name and description
    const editRes = await app.request(`http://localhost/api/admin/departments/${deptId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        name: "Plumbing & Sanitation",
        description: "Updated piping and drainage",
      }),
    }, env);
    expect(editRes.status).toBe(200);
    const edited = await editRes.json() as any;
    expect(edited.name).toBe("Plumbing & Sanitation");
    expect(edited.description).toBe("Updated piping and drainage");

    // Deactivate department
    const deactRes = await app.request(`http://localhost/api/admin/departments/${deptId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        isActive: false,
      }),
    }, env);
    expect(deactRes.status).toBe(200);
    const deact = await deactRes.json() as any;
    expect(deact.isActive).toBe(false);

    // Verify activeOnly filter excludes inactive department
    const activeListRes = await app.request("http://localhost/api/admin/departments?activeOnly=true", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const activeList = await activeListRes.json() as { items: any[] };
    expect(activeList.items.some((d) => d.id === deptId)).toBe(false);

    // Reactivate department
    const reactRes = await app.request(`http://localhost/api/admin/departments/${deptId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        isActive: true,
      }),
    }, env);
    expect(reactRes.status).toBe(200);
    expect((await reactRes.json() as any).isActive).toBe(true);
  });

  it("4. Employee creation and editing save and preserve relational department", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Create an employee with departmentId: 'dept_arch'
    const empRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        fullName: "Senior Architect Dave",
        email: "dave.arch@local.test",
        contactNumber: "9876543210",
        designation: "Lead Architect",
        role: "ARCHITECT",
        departmentId: "dept_arch",
        salaryPaise: 8000000,
        joiningDate: "2026-01-15",
      }),
    }, env);

    expect(empRes.status).toBe(201);

    // Fetch employees list
    const listRes = await app.request("http://localhost/api/admin/employees", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);

    const list = await listRes.json() as { items: any[] };
    const emp = list.items.find((item) => item.email === "dave.arch@local.test");
    expect(emp).toBeDefined();
    expect(emp.departmentId).toBe("dept_arch");
    expect(emp.department).toBe("Architecture");
    expect(emp.departmentCode).toBe("ARCH");

    // Edit employee's department to Civil ('dept_civil')
    const updateRes = await app.request(`http://localhost/api/admin/users/${emp.userId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        departmentId: "dept_civil",
      }),
    }, env);

    expect(updateRes.status).toBe(200);
    const updated = await updateRes.json() as any;
    expect(updated.departmentId).toBe("dept_civil");
    expect(updated.department).toBe("Civil");

    // Verify database state for consistency between users and employees
    const userRow = env.DB.raw.prepare("SELECT department, department_id FROM users WHERE id = ?").get(emp.userId) as any;
    const empRow = env.DB.raw.prepare("SELECT department_id FROM employees WHERE user_id = ?").get(emp.userId) as any;
    expect(userRow.department_id).toBe("dept_civil");
    expect(userRow.department).toBe("Civil");
    expect(empRow.department_id).toBe("dept_civil");
  });

  it("5. Unauthorized non-admin roles cannot access or modify department endpoints", async () => {
    const env = createTestEnv();
    const { cookie: adminCookie, csrfToken: adminCsrf } = await loginAdmin(env);

    // Create an employee account
    const createEmpRes = await app.request("http://localhost/api/admin/employees", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminCookie}`,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({
        salaryPaise: 100000,
        fullName: "Standard Worker",
        email: "worker@local.test",
        contactNumber: "9988776655",
        designation: "Worker",
        role: "EMPLOYEE",
        departmentId: "dept_civil",
        joiningDate: "2026-02-01",
      }),
    }, env);
    const { temporaryPassword } = await createEmpRes.json() as any;

    env.DB.raw.exec("UPDATE users SET must_change_password = 0 WHERE email = 'worker@local.test'");

    // Login as employee
    const loginRes = await requestFixtureLogin(app, env, { identifier: "worker@local.test", password: temporaryPassword, portal: "EMPLOYEE" });
    const empCookie = parseCookie(loginRes.headers.get("Set-Cookie"));
    const empJson = await loginRes.json() as { csrfToken: string };

    // Employee tries to GET departments
    const getRes = await app.request("http://localhost/api/admin/departments", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${empCookie}`,
        "X-CSRF-Token": empJson.csrfToken,
      },
    }, env);
    expect(getRes.status).toBe(403);

    // Employee tries to POST department
    const postRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empCookie}`,
        "X-CSRF-Token": empJson.csrfToken,
      },
      body: JSON.stringify({ name: "Hacked", code: "HACK" }),
    }, env);
    expect(postRes.status).toBe(403);

    // Employee tries to PATCH department
    const patchRes = await app.request("http://localhost/api/admin/departments/dept_arch", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${empCookie}`,
        "X-CSRF-Token": empJson.csrfToken,
      },
      body: JSON.stringify({ name: "Hacked" }),
    }, env);
    expect(patchRes.status).toBe(403);
  });

  it("6. Pre-existing custom departments safely backfill without data loss or duplicate corruption", async () => {
    const rawDb = new DatabaseSync(":memory:");
    const m0 = readFileSync(resolve(process.cwd(), "packages/database/migrations/0000_watery_venom.sql"), "utf8");
    const m1 = readFileSync(resolve(process.cwd(), "packages/database/migrations/0001_slimy_lilith.sql"), "utf8");
    const m2 = readFileSync(resolve(process.cwd(), "packages/database/migrations/0002_financial_report_indexes.sql"), "utf8");
    const m3 = readFileSync(resolve(process.cwd(), "packages/database/migrations/0003_master_financial_system.sql"), "utf8");
    const m4 = readFileSync(resolve(process.cwd(), "packages/database/migrations/0004_site_supervisor_workflows.sql"), "utf8");

    for (const m of [m0, m1, m2, m3, m4]) {
      for (const stmt of m.split("--> statement-breakpoint")) {
        const trimmed = stmt.trim();
        if (trimmed) rawDb.exec(trimmed);
      }
    }

    // Seed diverse legacy data
    rawDb.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, department) VALUES
        ('u_arch', 'arch@example.com', 'h', 'ARCHITECT', 'Arch User', 'Architecture'),
        ('u_civil', 'civil@example.com', 'h', 'CIVIL_ENGINEER', 'Civil User', 'Civil'),
        ('u_field1', 'field1@example.com', 'h', 'SITE_ENGINEER', 'Field One', 'Field Operations'),
        ('u_field2', 'field2@example.com', 'h', 'SITE_SUPERVISOR', 'Field Two', 'Field Operations'),
        ('u_empty', 'empty@example.com', 'h', 'EMPLOYEE', 'No Dept User', NULL);

      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date) VALUES
        ('e_arch', 'TAV-1', 'u_arch', 'Arch User', 'arch@example.com', '123', 'Architect', '2026-01-01'),
        ('e_civil', 'TAV-2', 'u_civil', 'Civil User', 'civil@example.com', '124', 'Engineer', '2026-01-01'),
        ('e_field1', 'TAV-3', 'u_field1', 'Field One', 'field1@example.com', '125', 'SE', '2026-01-01'),
        ('e_field2', 'TAV-4', 'u_field2', 'Field Two', 'field2@example.com', '126', 'SS', '2026-01-01'),
        ('e_empty', 'TAV-5', 'u_empty', 'No Dept User', 'empty@example.com', '127', 'Worker', '2026-01-01');
    `);

    // Run migration 0005
    const m5 = readFileSync(resolve(process.cwd(), "packages/database/migrations/0005_department_management.sql"), "utf8");
    for (const stmt of m5.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) rawDb.exec(trimmed);
    }

    // Check custom department was backfilled
    const fieldDept = rawDb.prepare("SELECT * FROM departments WHERE name = 'Field Operations'").get() as any;
    expect(fieldDept).toBeDefined();
    expect(fieldDept.code).toBe("FIELD_OPERATIONS");

    // Both field employees point to the same department_id
    const user1 = rawDb.prepare("SELECT department_id FROM users WHERE id = 'u_field1'").get() as any;
    const user2 = rawDb.prepare("SELECT department_id FROM users WHERE id = 'u_field2'").get() as any;
    expect(user1.department_id).toBe(fieldDept.id);
    expect(user2.department_id).toBe(fieldDept.id);

    const emp1 = rawDb.prepare("SELECT department_id FROM employees WHERE id = 'e_field1'").get() as any;
    const emp2 = rawDb.prepare("SELECT department_id FROM employees WHERE id = 'e_field2'").get() as any;
    expect(emp1.department_id).toBe(fieldDept.id);
    expect(emp2.department_id).toBe(fieldDept.id);

    // Empty department user remains null
    const emptyUser = rawDb.prepare("SELECT department_id FROM users WHERE id = 'u_empty'").get() as any;
    expect(emptyUser.department_id).toBeNull();
  });

  it("7. Reapplying migration logic does not introduce duplicate departments or corrupt data", async () => {
    const rawDb = new DatabaseSync(":memory:");
    const mFiles = [
      "0000_watery_venom.sql",
      "0001_slimy_lilith.sql",
      "0002_financial_report_indexes.sql",
      "0003_master_financial_system.sql",
      "0004_site_supervisor_workflows.sql",
      "0005_department_management.sql",
    ];
    for (const f of mFiles) {
      const content = readFileSync(resolve(process.cwd(), `packages/database/migrations/${f}`), "utf8");
      for (const stmt of content.split("--> statement-breakpoint")) {
        const trimmed = stmt.trim();
        if (trimmed) rawDb.exec(trimmed);
      }
    }

    const initialCount = (rawDb.prepare("SELECT COUNT(*) as count FROM departments").get() as any).count;
    expect(initialCount).toBeGreaterThanOrEqual(2);

    // Reapply data backfill from migration 0005
    const reapplyStatements = [
      "INSERT OR IGNORE INTO `departments` (`id`, `name`, `code`, `description`, `is_active`) VALUES ('dept_arch', 'Architecture', 'ARCH', 'Design and planning', 1);",
      "INSERT OR IGNORE INTO `departments` (`id`, `name`, `code`, `description`, `is_active`) VALUES ('dept_civil', 'Civil', 'CIVIL', 'Construction work and site engineering', 1);",
      `INSERT OR IGNORE INTO \`departments\` (\`id\`, \`name\`, \`code\`, \`description\`, \`is_active\`)
       SELECT 'dept_' || lower(hex(randomblob(8))), TRIM(u.department), UPPER(SUBSTR(REPLACE(TRIM(u.department), ' ', '_'), 1, 20)), '', 1
       FROM users u WHERE u.department IS NOT NULL AND TRIM(u.department) != ''
       AND NOT EXISTS (SELECT 1 FROM departments d WHERE LOWER(TRIM(d.name)) = LOWER(TRIM(u.department)))
       GROUP BY LOWER(TRIM(u.department));`,
      `UPDATE users SET department_id = (SELECT d.id FROM departments d WHERE LOWER(TRIM(d.name)) = LOWER(TRIM(users.department)) LIMIT 1) WHERE department IS NOT NULL AND TRIM(department) != '' AND department_id IS NULL;`,
      `UPDATE employees SET department_id = (SELECT u.department_id FROM users u WHERE u.id = employees.user_id) WHERE department_id IS NULL AND user_id IS NOT NULL;`,
    ];

    for (const stmt of reapplyStatements) {
      rawDb.exec(stmt);
    }

    const afterCount = (rawDb.prepare("SELECT COUNT(*) as count FROM departments").get() as any).count;
    expect(afterCount).toBe(initialCount);
  });

  it("8. Empty or invalid department names and codes are rejected with validation error", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Name too short
    const resShortName = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ name: "A", code: "CODE" }),
    }, env);
    expect(resShortName.status).toBe(422);

    // Code too short
    const resShortCode = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ name: "Valid Name", code: "C" }),
    }, env);
    expect(resShortCode.status).toBe(422);

    // Empty whitespace name
    const resWhitespace = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ name: "   ", code: "CODE" }),
    }, env);
    expect(resWhitespace.status).toBe(422);
  });

  it("9. Code and description are optional; internal codes are generated uniquely; edit preserves code and stage mappings", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = { "Content-Type": "application/json", Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken };
    const post = (body: any) => app.request("http://localhost/api/admin/departments", { method: "POST", headers, body: JSON.stringify(body) }, env);

    const a = await post({ name: "Plumbing" });
    expect(a.status).toBe(201);
    const aj = await a.json() as any;
    expect(aj.code).toMatch(/^DEPT-[0-9A-F]{8}$/);
    expect(aj.description).toBe("");

    const b = await post({ name: "Landscaping", code: "", description: "" });
    expect(b.status).toBe(201);
    const bj = await b.json() as any;
    expect(bj.code).toMatch(/^DEPT-[0-9A-F]{8}$/);
    expect(bj.code).not.toBe(aj.code);

    // Provided code still validated for uniqueness
    expect((await post({ name: "Plumbing Two", code: "plum" })).status).toBe(201);
    expect((await post({ name: "Plumbing Three", code: "PLUM" })).status).toBe(409);

    // Edit with empty code keeps existing code and does not touch stage mappings
    const stageId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES (?, 'Plumb Stage', 99)").bind(stageId).run();
    await env.DB.prepare("INSERT INTO stage_template_departments (stage_template_id, department_id) VALUES (?, ?)").bind(stageId, aj.id).run();
    const edit = await app.request(`http://localhost/api/admin/departments/${aj.id}`, {
      method: "PATCH", headers, body: JSON.stringify({ name: "Plumbing Works", code: "", description: "" }),
    }, env);
    expect(edit.status).toBe(200);
    const ej = await edit.json() as any;
    expect(ej.code).toBe(aj.code);
    const mapping = await env.DB.prepare("SELECT 1 x FROM stage_template_departments WHERE stage_template_id = ? AND department_id = ?").bind(stageId, aj.id).first();
    expect(mapping).not.toBeNull();
  });

  it("10. generateDepartmentCode correctly generates sequential codes, handles short names and sequences > 99", () => {
    // Basic examples from spec
    expect(generateDepartmentCode("Civil", ["ARCH", "CIVIL"])).toBe("CIV01");
    expect(generateDepartmentCode("Architecture", ["ARCH", "CIVIL"])).toBe("ARC01");
    expect(generateDepartmentCode("Electrical", ["ARCH", "CIVIL"])).toBe("ELE01");

    // Subsequent departments with the same prefix
    expect(generateDepartmentCode("Civil", ["CIV01"])).toBe("CIV02");
    expect(generateDepartmentCode("Civil", ["CIV01", "CIV02"])).toBe("CIV03");

    // Existing codes with different case or padding
    expect(generateDepartmentCode("Civil", ["civ01", "CIV02"])).toBe("CIV03");

    // Short names
    expect(generateDepartmentCode("IT", [])).toBe("ITX01");
    expect(generateDepartmentCode("A", [])).toBe("AXX01");
    expect(generateDepartmentCode("", [])).toBe("");
    expect(generateDepartmentCode("   ", [])).toBe("");

    // Sequences beyond 99
    expect(generateDepartmentCode("Civil", ["CIV99"])).toBe("CIV100");
    expect(generateDepartmentCode("Civil", ["CIV100"])).toBe("CIV101");
  });

  it("11. Concurrent department creation safely allocates next sequential code without collisions", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = { "Content-Type": "application/json", Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken };

    // Request 1 sends Civil with preview code CIV01
    const res1 = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Civil Works", code: "CIV01", description: "First civil dept" }),
    }, env);
    expect(res1.status).toBe(201);
    const d1 = await res1.json() as any;
    expect(d1.code).toBe("CIV01");

    // Request 2 (concurrent client with stale preview CIV01) also tries to submit CIV01
    const res2 = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Civil Structures", code: "CIV01", description: "Second civil dept" }),
    }, env);
    expect(res2.status).toBe(201);
    const d2 = await res2.json() as any;
    expect(d2.code).toBe("CIV02");
    expect(d2.code).not.toBe(d1.code);

    // Editing department name preserves the original code
    const editRes = await app.request(`http://localhost/api/admin/departments/${d2.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ name: "Civil Infrastructure & Bridges" }),
    }, env);
    expect(editRes.status).toBe(200);
    const edited = await editRes.json() as any;
    expect(edited.code).toBe("CIV02");

    // Deactivate and activate inside edit
    const deactRes = await app.request(`http://localhost/api/admin/departments/${d2.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ isActive: false }),
    }, env);
    expect(deactRes.status).toBe(200);
    expect((await deactRes.json() as any).isActive).toBe(false);

    const reactRes = await app.request(`http://localhost/api/admin/departments/${d2.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ isActive: true }),
    }, env);
    expect(reactRes.status).toBe(200);
    expect((await reactRes.json() as any).isActive).toBe(true);
  });

  it("12. Permanent deletion and recreation of departments with dependency protection and conflict handling", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${cookie}`,
      "X-CSRF-Token": csrfToken,
    };

    // Step 1: Initial state - Baseline Civil department exists
    const getRes1 = await app.request("http://localhost/api/admin/departments", { method: "GET", headers }, env);
    expect(getRes1.status).toBe(200);
    const initialDepts = ((await getRes1.json()) as any).items;
    const civilOld = initialDepts.find((d: any) => d.name === "Civil");
    expect(civilOld).toBeDefined();
    expect(civilOld.isActive).toBe(true);
    const civilOldId = civilOld.id;

    // Step 2: Prevent duplicate creation when active Civil exists
    const dupRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Civil", code: "CIVIL", description: "Duplicate Civil dept" }),
    }, env);
    expect(dupRes.status).toBe(409);
    expect(((await dupRes.json()) as any).error.code).toBe("DEPARTMENT_NAME_EXISTS");

    // Step 3: Verify departments with existing dependencies are protected from deletion
    await env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, department_id, is_active)
      VALUES ('u_civ_emp1', 'civemp@tavattam.com', 'h', 'EMPLOYEE', 'Civil Engineer A', '${civilOldId}', 1);
      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, department_id, employment_status)
      VALUES ('emp_civ_1', 'EMP-CIV1', 'u_civ_emp1', 'Civil Engineer A', 'civemp@tavattam.com', '9876543210', 'Site Engineer', '2026-01-01', '${civilOldId}', 'ACTIVE');
    `);

    const delBlockedRes = await app.request(`http://localhost/api/admin/departments/${civilOldId}`, {
      method: "DELETE",
      headers,
    }, env);
    expect(delBlockedRes.status).toBe(409);
    const blockedBody = (await delBlockedRes.json()) as any;
    expect(blockedBody.error.code).toBe("DEPARTMENT_IN_USE");
    expect(blockedBody.error.message).toContain("referenced by 2 employee(s)");

    // Step 4: Remove dependencies and permanently delete Civil
    await env.DB.raw.exec(`
      DELETE FROM employees WHERE department_id = '${civilOldId}';
      DELETE FROM users WHERE department_id = '${civilOldId}';
    `);

    const delRes = await app.request(`http://localhost/api/admin/departments/${civilOldId}`, {
      method: "DELETE",
      headers,
    }, env);
    expect(delRes.status).toBe(200);

    // Confirm its record is PHYSICALLY REMOVED from the database
    const oldDeptCheck = await env.DB.prepare("SELECT id FROM departments WHERE id = ?").bind(civilOldId).first();
    expect(oldDeptCheck).toBeNull();

    // Step 5: Create Civil again successfully
    const createAgainRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Civil", code: "CIVIL", description: "Newly created Civil department" }),
    }, env);
    expect(createAgainRes.status).toBe(201);
    const civilNew = (await createAgainRes.json()) as any;
    expect(civilNew.name).toBe("Civil");
    expect(civilNew.code).toBe("CIVIL");
    expect(civilNew.isActive).toBe(true);
    expect(civilNew.id).not.toBe(civilOldId);

    // Verify duplicate active departments are prevented
    const dupNewRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Civil", code: "CIVIL2", description: "Duplicate" }),
    }, env);
    expect(dupNewRes.status).toBe(409);
    expect(((await dupNewRes.json()) as any).error.code).toBe("DEPARTMENT_NAME_EXISTS");

    // Step 6: Repeat the delete and recreate process
    const delAgainRes = await app.request(`http://localhost/api/admin/departments/${civilNew.id}`, {
      method: "DELETE",
      headers,
    }, env);
    expect(delAgainRes.status).toBe(200);

    // Confirm physically removed again
    const newDeptCheck = await env.DB.prepare("SELECT id FROM departments WHERE id = ?").bind(civilNew.id).first();
    expect(newDeptCheck).toBeNull();

    // Create Civil a third time successfully
    const createThirdRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Civil", code: "CIVIL", description: "Civil recreated third time" }),
    }, env);
    expect(createThirdRes.status).toBe(201);
    const civilThird = (await createThirdRes.json()) as any;
    expect(civilThird.name).toBe("Civil");
    expect(civilThird.id).not.toBe(civilNew.id);

    // Step 7: Verify handling of legacy soft-deleted records blocking name reuse
    await env.DB.raw.exec(`
      INSERT INTO departments (id, name, code, description, is_active)
      VALUES ('legacy_soft_del', 'Mechanical', 'MECH', 'Legacy soft-deleted dept', 0);
    `);

    // Creating "Mechanical" must handle the legacy soft-deleted record and succeed
    const createLegacyRes = await app.request("http://localhost/api/admin/departments", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Mechanical", code: "MECH", description: "Fresh Mechanical Dept" }),
    }, env);
    expect(createLegacyRes.status).toBe(201);
    const mechNew = (await createLegacyRes.json()) as any;
    expect(mechNew.name).toBe("Mechanical");
    expect(mechNew.code).toBe("MECH");
    expect(mechNew.id).not.toBe("legacy_soft_del");
  });
});
