import app from "../apps/api/src/index";
import { Hono } from "hono";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PLAN_TOKENS } from "../apps/api/src/services/plan-validator.service";

let migration0037 = "";
try {
  migration0037 = readFileSync(
    resolve(process.cwd(), "packages/database/migrations/0037_plan_table.sql"),
    "utf8"
  );
} catch {
  // If reading fails in alternate working directory
}

export function ensureTestPlanDb(db: any, token: string = PLAN_TOKENS.BUSINESS) {
  if (!db) return;
  const rawDb = db.raw || db;
  try {
    if (rawDb && typeof rawDb.prepare === "function") {
      // 1. Ensure table "Plan" and single-record trigger exist
      const check = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='Plan'").get();
      if (!check) {
        if (migration0037) {
          for (const stmt of migration0037.split("--> statement-breakpoint")) {
            const trimmed = stmt.trim();
            if (trimmed) rawDb.exec(trimmed);
          }
        } else {
          rawDb.exec('CREATE TABLE IF NOT EXISTS "Plan" (plan_token TEXT NOT NULL);');
        }
      }

      const existingRecord = rawDb.prepare('SELECT plan_token FROM "Plan" LIMIT 1').get();
      if (!existingRecord) {
        rawDb.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${token}')`);
      }

      // 2. Ensure legacy test fixtures have columns introduced in later migrations
      const empCheck = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='employees'").get();
      if (empCheck) {
        const empCols = (rawDb.prepare("PRAGMA table_info(employees)").all() as any[]).map((c: any) => c.name);
        if (!empCols.includes("assigned_shift_id")) {
          rawDb.exec("ALTER TABLE employees ADD COLUMN assigned_shift_id TEXT;");
        }
      }

      const userCheck = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
      if (userCheck) {
        const userCols = (rawDb.prepare("PRAGMA table_info(users)").all() as any[]).map((c: any) => c.name);
        if (!userCols.includes("avatar_url")) {
          rawDb.exec("ALTER TABLE users ADD COLUMN avatar_url TEXT;");
        }
        if (!userCols.includes("avatar_r2_key")) {
          rawDb.exec("ALTER TABLE users ADD COLUMN avatar_r2_key TEXT;");
        }
      }

      const expCheck = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='expenses'").get();
      if (expCheck) {
        const expCols = (rawDb.prepare("PRAGMA table_info(expenses)").all() as any[]).map((c: any) => c.name);
        if (!expCols.includes("expense_type")) {
          rawDb.exec("ALTER TABLE expenses ADD COLUMN expense_type TEXT DEFAULT 'MATERIAL' NOT NULL;");
        }
        if (!expCols.includes("payment_type")) {
          rawDb.exec("ALTER TABLE expenses ADD COLUMN payment_type TEXT DEFAULT 'EXPENSE' NOT NULL;");
        }
        if (!expCols.includes("payment_method")) {
          rawDb.exec("ALTER TABLE expenses ADD COLUMN payment_method TEXT DEFAULT 'CASH';");
        }
        if (!expCols.includes("notes")) {
          rawDb.exec("ALTER TABLE expenses ADD COLUMN notes TEXT DEFAULT '';");
        }
      }

      const vendorCheck = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='vendors'").get();
      if (vendorCheck) {
        const vendorCols = (rawDb.prepare("PRAGMA table_info(vendors)").all() as any[]).map((c: any) => c.name);
        if (!vendorCols.includes("shop_name")) {
          rawDb.exec("ALTER TABLE vendors ADD COLUMN shop_name TEXT;");
        }
        if (!vendorCols.includes("address")) {
          rawDb.exec("ALTER TABLE vendors ADD COLUMN address TEXT;");
        }
      }

      const projCheck = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='projects'").get();
      if (projCheck) {
        const ptCheck = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='project_types'").get();
        if (!ptCheck) {
          rawDb.exec(`
            CREATE TABLE IF NOT EXISTS project_types (
              id TEXT PRIMARY KEY NOT NULL,
              name TEXT COLLATE NOCASE NOT NULL,
              code TEXT COLLATE NOCASE NOT NULL,
              description TEXT DEFAULT '' NOT NULL,
              is_active INTEGER DEFAULT 1 NOT NULL,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
            );
            INSERT OR IGNORE INTO project_types (id, name, code, description, is_active) VALUES
              ('pt_residential', 'Residential', 'RESIDENTIAL', 'Residential homes, villas, and apartments', 1),
              ('pt_commercial', 'Commercial', 'COMMERCIAL', 'Commercial complexes, retail, and offices', 1),
              ('pt_renovation', 'Renovation', 'RENOVATION', 'Remodeling, additions, and restorations', 1),
              ('pt_interior', 'Interior', 'INTERIOR', 'Interior architectural fit-outs', 1);
          `);
        }

        const projCols = (rawDb.prepare("PRAGMA table_info(projects)").all() as any[]).map((c: any) => c.name);
        if (!projCols.includes("project_type_id")) {
          rawDb.exec("ALTER TABLE projects ADD COLUMN project_type_id TEXT;");
        }
        if (!projCols.includes("site_latitude")) {
          rawDb.exec("ALTER TABLE projects ADD COLUMN site_latitude REAL;");
        }
        if (!projCols.includes("site_longitude")) {
          rawDb.exec("ALTER TABLE projects ADD COLUMN site_longitude REAL;");
        }
        if (!projCols.includes("internal_approved_at")) {
          rawDb.exec("ALTER TABLE projects ADD COLUMN internal_approved_at TEXT;");
        }
        if (!projCols.includes("internal_approved_by")) {
          rawDb.exec("ALTER TABLE projects ADD COLUMN internal_approved_by TEXT;");
        }

        rawDb.exec(`
          CREATE TABLE IF NOT EXISTS project_activation_records (
            project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            activated_by TEXT NOT NULL REFERENCES users(id),
            activation_source TEXT NOT NULL,
            activated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
          );
        `);
      }

      const stageCheck = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='project_stages'").get();
      if (projCheck && stageCheck) {
        rawDb.exec(`
          CREATE TABLE IF NOT EXISTS project_sub_stages (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            project_stage_id TEXT NOT NULL REFERENCES project_stages(id) ON DELETE CASCADE,
            sub_stage_template_id TEXT,
            department_id TEXT,
            sequence INTEGER NOT NULL,
            name_snapshot TEXT NOT NULL,
            description_snapshot TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'LOCKED',
            started_at TEXT,
            completed_at TEXT,
            completed_by TEXT,
            completion_notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          CREATE TABLE IF NOT EXISTS project_tasks (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            project_stage_id TEXT NOT NULL REFERENCES project_stages(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            due_date TEXT,
            priority TEXT NOT NULL DEFAULT 'MEDIUM',
            status TEXT NOT NULL DEFAULT 'PENDING',
            assigned_to_type TEXT NOT NULL DEFAULT 'EMPLOYEE',
            assigned_employee_id TEXT,
            assigned_labour_id TEXT,
            created_by TEXT NOT NULL,
            completed_at TEXT,
            completed_by TEXT,
            reopened_at TEXT,
            reopened_by TEXT,
            reopened_reason TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          CREATE TABLE IF NOT EXISTS project_task_assignments (
            id TEXT PRIMARY KEY NOT NULL,
            task_id TEXT NOT NULL REFERENCES project_tasks(id) ON DELETE CASCADE,
            employee_id TEXT NOT NULL,
            assigned_by TEXT NOT NULL,
            assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            completed_at TEXT
          );
          CREATE TABLE IF NOT EXISTS project_task_labour_assignments (
            id TEXT PRIMARY KEY NOT NULL,
            task_id TEXT NOT NULL REFERENCES project_tasks(id) ON DELETE CASCADE,
            labour_id TEXT NOT NULL,
            assigned_by TEXT NOT NULL,
            assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          CREATE TABLE IF NOT EXISTS daily_task_updates (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL,
            project_stage_id TEXT NOT NULL,
            task_id TEXT,
            employee_id TEXT NOT NULL,
            employee_name TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            remarks TEXT NOT NULL DEFAULT '',
            submission_date TEXT NOT NULL,
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          CREATE TABLE IF NOT EXISTS daily_task_photos (
            id TEXT PRIMARY KEY NOT NULL,
            daily_task_id TEXT NOT NULL REFERENCES daily_task_updates(id) ON DELETE CASCADE,
            project_id TEXT NOT NULL,
            r2_key TEXT NOT NULL,
            file_name TEXT NOT NULL,
            content_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            checksum TEXT NOT NULL DEFAULT '',
            uploaded_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
        `);
      }

      const subCheck = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='stage_completion_submissions'").get();
      if (projCheck && subCheck) {
        rawDb.exec(`
          CREATE TABLE IF NOT EXISTS stage_completion_records (
            submission_id TEXT PRIMARY KEY NOT NULL REFERENCES stage_completion_submissions(id) ON DELETE CASCADE,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            completed_by TEXT NOT NULL REFERENCES users(id),
            completion_source TEXT NOT NULL,
            completed_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
          );
        `);
      }

      const arCheck = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='approval_requests'").get();
      if (arCheck) {
        const arCols = (rawDb.prepare("PRAGMA table_info(approval_requests)").all() as any[]).map((c: any) => c.name);
        if (!arCols.includes("superseded_by_request_id")) {
          rawDb.exec("ALTER TABLE approval_requests ADD COLUMN superseded_by_request_id TEXT;");
        }
      }
    } else if (typeof db.exec === "function") {
      db.exec('CREATE TABLE IF NOT EXISTS "Plan" (plan_token TEXT NOT NULL);');
      db.exec(`INSERT OR IGNORE INTO "Plan" (plan_token) VALUES ('${token}');`);
    }
  } catch {
    // Non-blocking for custom mock DB fixtures
  }
}

// Intercept Hono.prototype.route so sub-apps / custom test apps ensure DB has test plan record
const origRoute = Hono.prototype.route;
Hono.prototype.route = function (this: any, ...args: any[]) {
  if (!this.__testEnvConfigured) {
    this.__testEnvConfigured = true;
    this.use("*", async (c: any, next: any) => {
      if (c.env && typeof c.env === "object" && c.env.DB) {
        ensureTestPlanDb(c.env.DB, PLAN_TOKENS.BUSINESS);
      }
      await next();
    });
  }
  return origRoute.apply(this, args);
};

// Wrap app.request for test environments
const originalRequest = app.request.bind(app);
app.request = function (input: any, init?: any, env?: any, executionCtx?: any) {
  if (env && typeof env === "object" && env.DB) {
    ensureTestPlanDb(env.DB, PLAN_TOKENS.BUSINESS);
  }
  return originalRequest(input, init, env, executionCtx);
};
