import { getPermissionsForUser } from "../lib/permissions";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { ApiError } from "../lib/http";
import { adminRoutes } from "./admin";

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
          s._bindings = values.map((v: any) => (typeof v === "boolean" ? (v ? 1 : 0) : v));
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
  return app;
}

async function setupTestData(db: any) {
  await db.prepare(`
    INSERT OR IGNORE INTO users (id, email, password_hash, role, display_name)
    VALUES ('usr_admin', 'admin@tavattam.com', 'hash', 'SUPER_ADMIN', 'Super Administrator')
  `).run();

  await db.prepare(`
    INSERT OR IGNORE INTO users (id, email, password_hash, role, display_name)
    VALUES ('usr_regular', 'reg@tavattam.com', 'hash', 'ADMIN', 'Regular Admin')
  `).run();

  await db.prepare(`
    INSERT OR IGNORE INTO departments (id, name, code, is_active)
    VALUES ('dept_1', 'Design Department', 'DES', 1)
  `).run();

  await db.prepare(`
    INSERT OR IGNORE INTO project_types (id, name, code, is_active)
    VALUES ('pt_villa', 'Villa Project', 'VILLA', 1)
  `).run();

  await db.prepare(`
    INSERT OR IGNORE INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, department_id)
    VALUES ('emp_1', 'usr_admin', 'EMP-001', 'Test Emp', 'emp@tavattam.com', '9876543210', 'Engineer', '2026-01-01', 'dept_1')
  `).run();
}

describe("Master Stage & Sub-Stage Template Deletion", () => {
  it("1. Unused master stage deletes successfully and returns safe message", async () => {
    const db = createMockD1();
    await setupTestData(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('mst_1', '3D drawing', 1)").run();

    const res = await app.request("/admin/stage-templates/mst_1", { method: "DELETE" });
    expect(res.status).toBe(200);
    const json = await res.json() as any;
    expect(json.success).toBe(true);
    expect(json.message).toBe("Stage deleted successfully.");

    const row = await db.prepare("SELECT id FROM stage_templates WHERE id = 'mst_1'").first();
    expect(row).toBeNull();
  });

  it("2. Master stage with removable configuration associations deletes safely", async () => {
    const db = createMockD1();
    await setupTestData(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('mst_2', 'Architectural Layout', 1)").run();
    await db.prepare("INSERT INTO project_type_stages (project_type_id, stage_template_id) VALUES ('pt_villa', 'mst_2')").run();
    await db.prepare("INSERT INTO stage_template_departments (stage_template_id, department_id) VALUES ('mst_2', 'dept_1')").run();
    await db.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES ('esa_1', 'emp_1', 'mst_2')").run();

    const res = await app.request("/admin/stage-templates/mst_2", { method: "DELETE" });
    expect(res.status).toBe(200);

    expect(await db.prepare("SELECT id FROM stage_templates WHERE id = 'mst_2'").first()).toBeNull();
    expect(await db.prepare("SELECT * FROM project_type_stages WHERE stage_template_id = 'mst_2'").first()).toBeNull();
    expect(await db.prepare("SELECT * FROM stage_template_departments WHERE stage_template_id = 'mst_2'").first()).toBeNull();
    expect(await db.prepare("SELECT id FROM employee_stage_assignments WHERE stage_template_id = 'mst_2'").first()).toBeNull();
    // Project type itself remains intact
    expect(await db.prepare("SELECT id FROM project_types WHERE id = 'pt_villa'").first()).not.toBeNull();
  });

  it("3. Stage used by an active project cannot be deleted (returns 400 and actionable message)", async () => {
    const db = createMockD1();
    await setupTestData(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('mst_proj', 'Site Foundation', 1)").run();
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by) VALUES ('prj_1', 'PRJ-101', 'Beach Villa', 'RESIDENTIAL', 'Goa', 10000000, 'usr_admin')").run();
    await db.prepare("INSERT INTO project_stages (id, project_id, stage_template_id, name_snapshot, sequence) VALUES ('ps_1', 'prj_1', 'mst_proj', 'Site Foundation', 1)").run();

    const res = await app.request("/admin/stage-templates/mst_proj", { method: "DELETE" });
    expect(res.status).toBe(400);
    const json = await res.json() as any;
    expect(json.error.code).toBe("CANNOT_DELETE_REFERENCED");
    expect(json.error.message).toContain("This stage is used by an existing project (PRJ-101) and cannot be deleted. Deactivate it instead.");

    // Data remains unchanged
    expect(await db.prepare("SELECT id FROM stage_templates WHERE id = 'mst_proj'").first()).not.toBeNull();
  });

  it("4. Stage with sub-stage templates handles dependencies correctly", async () => {
    const db = createMockD1();
    await setupTestData(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('mst_parent', 'Structural Work', 1)").run();
    await db.prepare("INSERT INTO sub_stage_templates (id, master_stage_id, name, default_order) VALUES ('sub_1', 'mst_parent', 'Pillar Casting', 1)").run();
    await db.prepare("INSERT INTO sub_stage_template_departments (sub_stage_template_id, department_id) VALUES ('sub_1', 'dept_1')").run();
    await db.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id, sub_stage_template_id) VALUES ('esa_sub', 'emp_1', 'mst_parent', 'sub_1')").run();

    // When sub-stage is unused by projects, master stage deletion cascades safely
    const res = await app.request("/admin/stage-templates/mst_parent", { method: "DELETE" });
    expect(res.status).toBe(200);

    expect(await db.prepare("SELECT id FROM stage_templates WHERE id = 'mst_parent'").first()).toBeNull();
    expect(await db.prepare("SELECT id FROM sub_stage_templates WHERE id = 'sub_1'").first()).toBeNull();
    expect(await db.prepare("SELECT id FROM employee_stage_assignments WHERE id = 'esa_sub'").first()).toBeNull();

    // Now test when a sub-stage IS used by a project
    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('mst_with_active_sub', 'Finishing', 1)").run();
    await db.prepare("INSERT INTO sub_stage_templates (id, master_stage_id, name, default_order) VALUES ('sub_active', 'mst_with_active_sub', 'Painting', 1)").run();
    await db.prepare("INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by) VALUES ('prj_2', 'PRJ-102', 'City Apartment', 'RESIDENTIAL', 'Pune', 10000000, 'usr_admin')").run();
    await db.prepare("INSERT INTO project_stages (id, project_id, name_snapshot, sequence) VALUES ('ps_2', 'prj_2', 'Stage Ref', 1)").run();
    await db.prepare("INSERT INTO project_sub_stages (id, project_id, project_stage_id, sub_stage_template_id, name_snapshot, sequence) VALUES ('pss_2', 'prj_2', 'ps_2', 'sub_active', 'Painting', 1)").run();

    const blockedRes = await app.request("/admin/stage-templates/mst_with_active_sub", { method: "DELETE" });
    expect(blockedRes.status).toBe(400);
    const blockedJson = await blockedRes.json() as any;
    expect(blockedJson.error.message).toContain("This stage is used by an existing project (PRJ-102) and cannot be deleted.");
  });

  it("5. Stage deletion updates ordering without gaps", async () => {
    const db = createMockD1();
    await setupTestData(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('st_1', 'Stage 1', 1)").run();
    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('st_2', 'Stage 2', 2)").run();
    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('st_3', 'Stage 3', 3)").run();
    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('st_4', 'Stage 4', 4)").run();

    // Delete stage 2
    const res = await app.request("/admin/stage-templates/st_2", { method: "DELETE" });
    expect(res.status).toBe(200);

    const remaining = await db.prepare("SELECT id, name, default_order FROM stage_templates ORDER BY default_order ASC").all<any>();
    expect(remaining.results).toEqual([
      { id: "st_1", name: "Stage 1", default_order: 1 },
      { id: "st_3", name: "Stage 3", default_order: 2 },
      { id: "st_4", name: "Stage 4", default_order: 3 },
    ]);
  });

  it("6. Sub-stage deletion updates ordering without gaps", async () => {
    const db = createMockD1();
    await setupTestData(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('mst_order', 'Stage', 1)").run();
    await db.prepare("INSERT INTO sub_stage_templates (id, master_stage_id, name, default_order) VALUES ('sub_o1', 'mst_order', 'Sub 1', 1)").run();
    await db.prepare("INSERT INTO sub_stage_templates (id, master_stage_id, name, default_order) VALUES ('sub_o2', 'mst_order', 'Sub 2', 2)").run();
    await db.prepare("INSERT INTO sub_stage_templates (id, master_stage_id, name, default_order) VALUES ('sub_o3', 'mst_order', 'Sub 3', 3)").run();

    const res = await app.request("/admin/sub-stage-templates/sub_o2", { method: "DELETE" });
    expect(res.status).toBe(200);

    const remainingSubs = await db.prepare("SELECT id, name, default_order FROM sub_stage_templates WHERE master_stage_id = 'mst_order' ORDER BY default_order ASC").all<any>();
    expect(remainingSubs.results).toEqual([
      { id: "sub_o1", name: "Sub 1", default_order: 1 },
      { id: "sub_o3", name: "Sub 3", default_order: 2 },
    ]);
  });

  it("7. Foreign key integrity remains completely valid after deletion", async () => {
    const db = createMockD1();
    await setupTestData(db);
    const superAdmin = { id: "usr_admin", role: "SUPER_ADMIN", permissions: getPermissionsForUser("SUPER_ADMIN") };
    const app = buildApp(db, superAdmin);

    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('st_fk', 'FK Test Stage', 1)").run();
    await db.prepare("INSERT INTO sub_stage_templates (id, master_stage_id, name, default_order) VALUES ('sub_fk', 'st_fk', 'FK Sub', 1)").run();
    await db.prepare("INSERT INTO stage_template_departments (stage_template_id, department_id) VALUES ('st_fk', 'dept_1')").run();

    const res = await app.request("/admin/stage-templates/st_fk", { method: "DELETE" });
    expect(res.status).toBe(200);

    const fkCheck = db.raw.prepare("PRAGMA foreign_key_check;").all();
    expect(fkCheck).toEqual([]);
  });

  it("8. Deletion without settings access is rejected with 403 Forbidden", async () => {
    const db = createMockD1();
    await setupTestData(db);
    const regularAdmin = { id: "usr_regular", role: "ADMIN", permissions: getPermissionsForUser("ADMIN").filter((permission) => permission !== "settings.manage") };
    const app = buildApp(db, regularAdmin);

    await db.prepare("INSERT INTO stage_templates (id, name, default_order) VALUES ('st_perm', 'Perm Stage', 1)").run();

    const res = await app.request("/admin/stage-templates/st_perm", { method: "DELETE" });
    expect(res.status).toBe(403);
    // Data remains intact
    expect(await db.prepare("SELECT id FROM stage_templates WHERE id = 'st_perm'").first()).not.toBeNull();
  });
});
