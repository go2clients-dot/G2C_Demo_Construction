import { getPermissionsForUser } from "../lib/permissions";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { ApiError } from "../lib/http";
import { adminRoutes } from "./admin";
import { projectRoutes } from "./projects";
import { vendorRoutes } from "./vendors";
import { labourAttendanceRoutes } from "./labour-attendance";
import { siteOperationsRoutes } from "./site-operations";
import { moneyManagementRoutes } from "./money-management";
import { documentRoutes } from "./documents";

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
    "0069_remove_internal_project_approval.sql",
    "0040_department_active_unique_index.sql",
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
  };
}

function buildApp(db: any, user: any = null) {
  const app = new Hono<{ Bindings: any; Variables: any }>();
  app.use("*", async (c, next) => {
    c.env = {
      DB: db,
      APP_URL: "https://test.tavattam.com",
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
  app.route("/projects", projectRoutes);
  app.route("/vendors", vendorRoutes);
  app.route("/labour", labourAttendanceRoutes);
  app.route("/site", siteOperationsRoutes);
  app.route("/money", moneyManagementRoutes);
  app.route("/documents", documentRoutes);
  return app;
}

async function setupSuperAdmin(db: any) {
  await db.prepare(`
    INSERT OR IGNORE INTO users (id, email, password_hash, role, display_name)
    VALUES ('usr_admin', 'admin@tavattam.com', 'hash', 'SUPER_ADMIN', 'Super Administrator')
  `).run();
}

describe("Cross-Module Delete Functionality & Safety Tests", () => {
  it("1. Blocks non-SUPER_ADMIN users with 403 Forbidden", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const employeeUser = {
      id: "usr_emp1",
      role: "CIVIL_ENGINEER",
      employeeId: "emp_1",
      permissions: ["departments.read"],
    };
    const app = buildApp(db, employeeUser);

    const res = await app.request("/admin/departments/dept_custom", {
      method: "DELETE",
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("2. Departments: Permanently deletes unreferenced departments from database", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    // Unreferenced dept_arch can be permanently deleted by SUPER_ADMIN
    const resArch = await app.request("/admin/departments/dept_arch", {
      method: "DELETE",
    });
    expect(resArch.status).toBe(200);
    const bodyArch = (await resArch.json()) as any;
    expect(bodyArch.success).toBe(true);

    // Verify record is physically removed from the database
    const deletedCheck = await db.prepare("SELECT id FROM departments WHERE id = 'dept_arch'").first();
    expect(deletedCheck).toBeNull();
  });

  it("3. Departments: Protects departments with existing dependencies from deletion", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    // Create a custom dept, an employee in it, and stage template mapping
    await db.prepare("INSERT INTO departments (id, name, code, is_active) VALUES ('dept_test', 'Test Dept', 'TEST', 1)").run();
    await db.prepare("INSERT INTO users (id, email, password_hash, role, display_name) VALUES ('u_emp_t', 'emp@t.com', 'hash', 'CIVIL_ENGINEER', 'Tester')").run();
    await db.prepare("INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, department_id) VALUES ('emp_test', 'EMP-T1', 'u_emp_t', 'Tester', 'emp@t.com', '9999999999', 'Engineer', '2026-01-01', 'dept_test')").run();
    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('st_dept_1', 'Stage D1', 1)").run();
    await db.prepare("INSERT INTO stage_template_departments (stage_template_id, department_id) VALUES ('st_dept_1', 'dept_test')").run();

    // Deletion must be blocked because employee and stage dependencies exist
    const res = await app.request("/admin/departments/dept_test", {
      method: "DELETE",
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe("DEPARTMENT_IN_USE");
    expect(body.error.message).toContain("Cannot delete department");
    expect(body.error.message).toContain("employee(s)");

    // Verify department record is preserved and still active
    const dept = await db.prepare("SELECT id, is_active FROM departments WHERE id = 'dept_test'").first<{ id: string; is_active: number }>();
    expect(dept).toBeDefined();
    expect(dept?.is_active).toBe(1);

    // Verify employee record and foreign key to department remain intact
    const emp = await db.prepare("SELECT id, department_id FROM employees WHERE id = 'emp_test'").first<{ id: string; department_id: string }>();
    expect(emp).toBeDefined();
    expect(emp?.department_id).toBe("dept_test");

    // Verify stage template mapping is preserved
    const mapping = await db.prepare("SELECT * FROM stage_template_departments WHERE department_id = 'dept_test'").first();
    expect(mapping).toBeDefined();

    // Verify foreign key integrity remains 100% valid
    const fkCheck = await db.prepare("PRAGMA foreign_key_check").all();
    expect(fkCheck.results.length).toBe(0);
  });

  it("4. Employees: Blocks primary SUPER_ADMIN deletion", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date) VALUES ('emp_sa', 'EMP-SA', 'usr_admin', 'Super Admin', 'admin@tavattam.com', '9888888888', 'Director', '2026-01-01')").run();

    const res = await app.request("/admin/employees/emp_sa", {
      method: "DELETE",
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.message).toContain("Super Administrator accounts cannot be deleted");
  });

  it("5. Projects: Blocks deletion if posted ledger transactions exist", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO users (id, email, password_hash, role, display_name) VALUES ('u_cl', 'c@t.com', 'h', 'CLIENT', 'Client 1')").run();
    await db.prepare("INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES ('cl_1', 'CL-001', 'u_cl', 'Client 1', 'c@t.com', '9777777777')").run();
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by) VALUES ('prj_ledger', 'PRJ-L', 'Prj Ledger', 'RESIDENTIAL', 'Site 1', 100000000, 'usr_admin')").run();
    await db.prepare("INSERT INTO financial_accounts (id, project_id, name, holder_type) VALUES ('acc_p', 'prj_ledger', 'Prj Acc', 'COMPANY')").run();
    await db.prepare("INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, description, created_by) VALUES ('led_1', 'prj_ledger', 'acc_p', 'PAYMENT', 'CREDIT', 100000, 'CLIENT_PAYMENT', 'ref_1', 'Client payment', 'usr_admin')").run();

    const res = await app.request("/projects/prj_ledger", {
      method: "DELETE",
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.message).toContain("posted ledger entries");

    const fkCheck = await db.prepare("PRAGMA foreign_key_check").all();
    expect(fkCheck.results.length).toBe(0);
  });

  it("6. Projects: Deletes clean/draft test projects without ledger entries", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO users (id, email, password_hash, role, display_name) VALUES ('u_c2', 'c2@t.com', 'h', 'CLIENT', 'Client 2')").run();
    await db.prepare("INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES ('cl_2', 'CL-002', 'u_c2', 'Client 2', 'c2@t.com', '9666666666')").run();
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by) VALUES ('prj_clean', 'PRJ-C', 'Prj Clean', 'RESIDENTIAL', 'Site 2', 50000000, 'usr_admin')").run();
    await db.prepare("INSERT INTO project_stages (id, project_id, name_snapshot, sequence) VALUES ('ps_1', 'prj_clean', 'Stage 1', 1)").run();

    const res = await app.request("/projects/prj_clean", {
      method: "DELETE",
    });
    expect(res.status).toBe(200);

    const prjExists = await db.prepare("SELECT id FROM projects WHERE id = 'prj_clean'").first();
    expect(prjExists).toBeNull();

    const fkCheck = await db.prepare("PRAGMA foreign_key_check").all();
    expect(fkCheck.results.length).toBe(0);
  });

  it("7. Project Expenses: Blocks deletion of approved or paid expenses", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO users (id, email, password_hash, role, display_name) VALUES ('u_c3', 'c3@t.com', 'h', 'CLIENT', 'Client 3')").run();
    await db.prepare("INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES ('cl_3', 'CL-003', 'u_c3', 'Client 3', 'c3@t.com', '9555555555')").run();
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by) VALUES ('prj_exp', 'PRJ-E', 'Prj Exp', 'RESIDENTIAL', 'Site 3', 80000000, 'usr_admin')").run();
    await db.prepare("INSERT INTO expense_types (id, name, code) VALUES ('et_1', 'General', 'GEN')").run();

    await db.prepare(`
      INSERT INTO expenses (id, project_id, expense_type_id, amount_paise, expense_date, description, payment_status, created_by, category)
      VALUES ('exp_paid', 'prj_exp', 'et_1', 50000, '2026-01-01', 'Paid cement', 'PAID', 'usr_admin', 'MATERIALS')
    `).run();

    const resPaid = await app.request("/projects/prj_exp/expenses/exp_paid", {
      method: "DELETE",
    });
    expect(resPaid.status).toBe(400);
    const bodyPaid = (await resPaid.json()) as any;
    expect(bodyPaid.error.message).toContain("Approved or paid expenses cannot be deleted");

    // Unpaid expense can be deleted
    await db.prepare(`
      INSERT INTO expenses (id, project_id, expense_type_id, amount_paise, expense_date, description, payment_status, created_by, category)
      VALUES ('exp_unpaid', 'prj_exp', 'et_1', 20000, '2026-01-01', 'Pending bill', 'UNPAID', 'usr_admin', 'MATERIALS')
    `).run();

    const resUnpaid = await app.request("/projects/prj_exp/expenses/exp_unpaid", {
      method: "DELETE",
    });
    expect(resUnpaid.status).toBe(200);

    const expExists = await db.prepare("SELECT id FROM expenses WHERE id = 'exp_unpaid'").first();
    expect(expExists).toBeNull();
  });

  it("8. Vendors: Blocks deletion of vendor with existing payments or expenses", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO vendors (id, name, vendor_type, created_by) VALUES ('v_busy', 'Busy Vendor', 'SUPPLIER', 'usr_admin')").run();
    await db.prepare("INSERT INTO users (id, email, password_hash, role, display_name) VALUES ('u_c4', 'c4@t.com', 'h', 'CLIENT', 'Client 4')").run();
    await db.prepare("INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES ('cl_4', 'CL-004', 'u_c4', 'Client 4', 'c4@t.com', '9444444444')").run();
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by) VALUES ('prj_v', 'PRJ-V', 'Prj V', 'RESIDENTIAL', 'Site 4', 40000000, 'usr_admin')").run();
    await db.prepare("INSERT INTO expense_types (id, name, code) VALUES ('et_2', 'Materials', 'MAT')").run();
    await db.prepare(`
      INSERT INTO expenses (id, project_id, expense_type_id, vendor_id, amount_paise, expense_date, description, payment_status, created_by, category)
      VALUES ('exp_v', 'prj_v', 'et_2', 'v_busy', 10000, '2026-01-01', 'Bricks', 'UNPAID', 'usr_admin', 'MATERIALS')
    `).run();

    const res = await app.request("/vendors/api/vendors/v_busy", {
      method: "DELETE",
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.message).toContain("associated purchase records, payments, or project assignments");

    // Clean vendor can be deleted
    await db.prepare("INSERT INTO vendors (id, name, vendor_type, created_by) VALUES ('v_clean', 'Clean Vendor', 'SUPPLIER', 'usr_admin')").run();
    const resClean = await app.request("/vendors/api/vendors/v_clean", {
      method: "DELETE",
    });
    expect(resClean.status).toBe(200);
  });

  it("9. Labour & Attendance: Blocks deletion when finalized wage payments exist", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO labours (id, name, phone_number, daily_wage_paise, created_by) VALUES ('lab_1', 'Ramesh', '9333333333', 60000, 'usr_admin')").run();
    await db.prepare("INSERT INTO users (id, email, password_hash, role, display_name) VALUES ('u_c5', 'c5@t.com', 'h', 'CLIENT', 'Client 5')").run();
    await db.prepare("INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES ('cl_5', 'CL-005', 'u_c5', 'Client 5', 'c5@t.com', '9222222222')").run();
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by) VALUES ('prj_att', 'PRJ-A', 'Prj Att', 'RESIDENTIAL', 'Site 5', 70000000, 'usr_admin')").run();

    // Create an attendance record
    await db.prepare(`
      INSERT INTO project_labour_attendance (id, project_id, labour_id, attendance_date, attendance_session, daily_wage_paise_snapshot, base_wage_paise, total_wage_paise, recorded_by, created_at)
      VALUES ('att_fin', 'prj_att', 'lab_1', '2026-01-01', 'FULL_DAY', 60000, 60000, 60000, 'usr_admin', '2026-01-01 10:00:00')
    `).run();

    // Create a labour payment for this labour on or after this date
    await db.prepare(`
      INSERT INTO labour_payments (id, labour_id, project_id, amount_paise, payment_date, payment_mode, recorded_by, idempotency_key, created_at)
      VALUES ('pay_1', 'lab_1', 'prj_att', 60000, '2026-01-01', 'CASH', 'usr_admin', 'idem_1', '2026-01-01 18:00:00')
    `).run();

    const resFin = await app.request("/labour/api/projects/prj_att/attendance/att_fin", {
      method: "DELETE",
    });
    expect(resFin.status).toBe(400);
    const bodyFin = (await resFin.json()) as any;
    expect(bodyFin.error.message).toContain("Cannot delete attendance");

    // Draft / unpaid attendance without wage payment can be deleted
    await db.prepare(`
      INSERT INTO labours (id, name, phone_number, daily_wage_paise, created_by) VALUES ('lab_2', 'Suresh', '9333333334', 60000, 'usr_admin')
    `).run();
    await db.prepare(`
      INSERT INTO project_labour_attendance (id, project_id, labour_id, attendance_date, attendance_session, daily_wage_paise_snapshot, base_wage_paise, total_wage_paise, recorded_by, created_at)
      VALUES ('att_draft', 'prj_att', 'lab_2', '2026-01-02', 'FULL_DAY', 60000, 60000, 60000, 'usr_admin', '2026-01-02 10:00:00')
    `).run();

    const resDraft = await app.request("/labour/api/projects/prj_att/attendance/att_draft", {
      method: "DELETE",
    });
    expect(resDraft.status).toBe(200);

    const attExists = await db.prepare("SELECT id FROM project_labour_attendance WHERE id = 'att_draft'").first();
    expect(attExists).toBeNull();
  });

  it("10. Security Audit: Verifies audit log is created on deletion", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    // Create a standalone expense type and delete it
    await db.prepare("INSERT INTO expense_types (id, name, code) VALUES ('et_audit', 'Audit Type', 'AUD')").run();
    const res = await app.request("/admin/expense-types/et_audit", {
      method: "DELETE",
    });
    expect(res.status).toBe(200);

    const auditLog = await db.prepare("SELECT * FROM security_audit_logs WHERE action = 'EXPENSE_TYPE_DELETED' AND target_id = 'et_audit'").first<{ action: string; target_id: string }>();
    expect(auditLog).toBeDefined();
    expect(auditLog?.action).toBe("EXPENSE_TYPE_DELETED");
  });

  it("11. Employee Deletion: Safely soft-deletes employee with reports/history, revokes access, and preserves records", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    // Setup employee "Manu"
    await db.prepare("INSERT INTO users (id, email, password_hash, role, display_name, is_active) VALUES ('usr_manu', 'manu@tavattam.com', 'h', 'EMPLOYEE', 'Manu', 1)").run();
    await db.prepare("INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, department_id, employment_status) VALUES ('emp_manu', 'EMP-MANU', 'usr_manu', 'Manu', 'manu@tavattam.com', '9888888881', 'Engineer', '2026-01-01', 'dept_civil', 'ACTIVE')").run();

    // Add sessions and notifications
    await db.prepare("INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, last_seen_at) VALUES ('sess_manu_1', 'usr_manu', 'hash123', 'csrf123', '2099-01-01', '2026-11-03')").run();
    await db.prepare("INSERT INTO notifications (id, user_id, title, message, type) VALUES ('notif_manu_1', 'usr_manu', 'Welcome', 'Welcome to ERP', 'SYSTEM')").run();

    // Add stage assignments
    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('mst_1', 'Stage 1', 1)").run();
    await db.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES ('esa_manu_1', 'emp_manu', 'mst_1')").run();

    // Add project assignment
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by, status) VALUES ('prj_1', 'PRJ-001', 'Active Villa', 'RESIDENTIAL', 'Addr', 50000000, 'usr_admin', 'ACTIVE')").run();
    await db.prepare("INSERT INTO project_employee_assignments (id, project_id, employee_id, assigned_by, role) VALUES ('pea_manu_1', 'prj_1', 'emp_manu', 'usr_admin', 'CIVIL_ENGINEER')").run();

    // Add site reports created by Manu (historical operational record)
    await db.prepare("INSERT INTO daily_site_reports (id, project_id, report_date, work_completed, work_in_progress, next_day_plan, status, created_by) VALUES ('dsr_manu_1', 'prj_1', '2026-11-20', 'Done', 'Progress', 'Next', 'SUBMITTED', 'usr_manu')").run();

    // Perform deletion
    const empRes = await app.request("/admin/employees/emp_manu", { method: "DELETE" });
    expect(empRes.status).toBe(200);
    const body = (await empRes.json()) as any;
    expect(body.success).toBe(true);
    expect(body.message).toBe("Employee deleted successfully.");

    // Verify employee record is preserved with INACTIVE status
    const empRecord = await db.prepare("SELECT id, full_name, employment_status FROM employees WHERE id = 'emp_manu'").first<any>();
    expect(empRecord).toBeDefined();
    expect(empRecord.full_name).toBe("Manu");
    expect(empRecord.employment_status).toBe("INACTIVE");

    // Verify user account is preserved with is_active = 0
    const userRecord = await db.prepare("SELECT id, is_active FROM users WHERE id = 'usr_manu'").first<any>();
    expect(userRecord).toBeDefined();
    expect(userRecord.is_active).toBe(0);

    // Verify session was immediately revoked
    expect(await db.prepare("SELECT id FROM sessions WHERE id = 'sess_manu_1'").first()).toBeNull();

    // Verify unassigned from assignments
    expect(await db.prepare("SELECT id FROM project_employee_assignments WHERE id = 'pea_manu_1'").first()).toBeNull();
    expect(await db.prepare("SELECT id FROM employee_stage_assignments WHERE id = 'esa_manu_1'").first()).toBeNull();

    // Verify historical site report is preserved with original creator intact
    const reportRecord = await db.prepare("SELECT id, created_by FROM daily_site_reports WHERE id = 'dsr_manu_1'").first<any>();
    expect(reportRecord).toBeDefined();
    expect(reportRecord.created_by).toBe("usr_manu");

    // Verify foreign key integrity remains 100% valid
    const fkCheck = await db.prepare("PRAGMA foreign_key_check").all();
    expect(fkCheck.results.length).toBe(0);
  });

  it("11a. Employee Deletion: Protected Super Admin account cannot be deleted", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, employment_status) VALUES ('emp_sa_test', 'EMP-SAT', 'usr_admin', 'Super Admin', 'admin@tavattam.com', '9888888880', 'Director', '2026-01-01', 'ACTIVE')").run();

    const res = await app.request("/admin/employees/emp_sa_test", { method: "DELETE" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe("CANNOT_DELETE_SUPER_ADMIN");
  });

  it("11c. Client Deletion: Validates clean deletion and cascade unlinking", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO users (id, email, password_hash, role, display_name) VALUES ('u_cli_clean', 'clean_cli@t.com', 'h', 'CLIENT', 'Clean Cli')").run();
    await db.prepare("INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES ('cli_clean', 'CLI-CLEAN', 'u_cli_clean', 'Clean Cli', 'clean_cli@t.com', '9888888882')").run();

    const cliRes = await app.request("/admin/clients/cli_clean", { method: "DELETE" });
    expect(cliRes.status).toBe(200);
    expect(await db.prepare("SELECT id FROM clients WHERE id = 'cli_clean'").first()).toBeNull();
    expect(await db.prepare("SELECT id FROM users WHERE id = 'u_cli_clean'").first()).toBeNull();
  });

  it("12. Project Stages & Sub-stages: Correctly queries name_snapshot without SQL error", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by) VALUES ('prj_stg', 'PRJ-STG', 'Project Stages', 'RESIDENTIAL', 'Addr', 50000000, 'usr_admin')").run();
    await db.prepare("INSERT INTO project_stages (id, project_id, name_snapshot, sequence, status) VALUES ('stg_del', 'prj_stg', 'Foundation', 1, 'ACTIVE')").run();
    await db.prepare("INSERT INTO project_sub_stages (id, project_id, project_stage_id, name_snapshot, sequence, status) VALUES ('sub_del', 'prj_stg', 'stg_del', 'Excavation', 1, 'ACTIVE')").run();

    // Delete sub-stage
    const subRes = await app.request("/projects/prj_stg/sub-stages/sub_del", { method: "DELETE" });
    expect(subRes.status).toBe(200);
    expect(await db.prepare("SELECT id FROM project_sub_stages WHERE id = 'sub_del'").first()).toBeNull();

    // Delete stage
    const stgRes = await app.request("/projects/prj_stg/stages/stg_del", { method: "DELETE" });
    expect(stgRes.status).toBe(200);
    expect(await db.prepare("SELECT id FROM project_stages WHERE id = 'stg_del'").first()).toBeNull();
  });

  it("13. Project Attendance Deletion directly via projectRoutes", async () => {
    const db = createMockD1();
    await setupSuperAdmin(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO labours (id, name, phone_number, daily_wage_paise, created_by) VALUES ('lab_att', 'Att Labour', '9999999990', 50000, 'usr_admin')").run();
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by) VALUES ('prj_att_dir', 'PRJ-ATT', 'Att Dir', 'RESIDENTIAL', 'Addr', 50000000, 'usr_admin')").run();
    await db.prepare(`
      INSERT INTO project_labour_attendance (id, project_id, labour_id, attendance_date, attendance_session, daily_wage_paise_snapshot, base_wage_paise, total_wage_paise, recorded_by)
      VALUES ('att_dir', 'prj_att_dir', 'lab_att', '2026-03-01', 'FULL_DAY', 50000, 50000, 50000, 'usr_admin')
    `).run();

    const res = await app.request("/projects/prj_att_dir/attendance/att_dir", { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(await db.prepare("SELECT id FROM project_labour_attendance WHERE id = 'att_dir'").first()).toBeNull();
  });
});
