import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { ApiError } from "../lib/http";
import { handleEmployeeDashboard } from "./employee-dashboard";
import { PLAN_TOKENS } from "../services/plan-validator.service";
import type { AppBindings } from "../types";

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  const migrationsDir = resolve(process.cwd(), "packages/database/migrations");
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const content = readFileSync(resolve(migrationsDir, file), "utf8");
    for (const stmt of content.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) {
        try {
          db.exec(trimmed);
        } catch {
          // Ignore migration recreation quirks in test runner
        }
      }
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
        async run() {
          const result = db.prepare(this._query).run(...this._bindings);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
    },
    async batch(statements: any[]) {
      db.exec("BEGIN TRANSACTION;");
      try {
        const results = [];
        for (const s of statements) {
          const stmt = db.prepare(s._query);
          if (stmt.columns().length) {
            results.push({ success: true, results: stmt.all(...s._bindings), meta: { changes: 0 } });
          } else {
            const result = stmt.run(...s._bindings);
            results.push({ success: true, meta: { changes: Number(result.changes) } });
          }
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

function buildTestApp(db: any, user: any = null) {
  const app = new Hono<AppBindings>();
  app.use("*", async (c, next) => {
    (c as any).env = {
      DB: db,
      APP_URL: "https://test.tavattam.com",
      ALLOWED_ORIGIN: "http://localhost:3000",
    };
    if (user) {
      c.set("user", user);
    }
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
    return context.json(
      { error: { code: "INTERNAL_ERROR", message: error.message } },
      500,
    );
  });

  app.get("/api/employee/dashboard", handleEmployeeDashboard);
  return app;
}

describe("Employee Dashboard API (/api/employee/dashboard)", () => {
  it("rejects unauthenticated requests and client accounts", async () => {
    const db = createMockD1();

    // Unauthenticated
    const appUnauth = buildTestApp(db, null);
    const resUnauth = await appUnauth.request("/api/employee/dashboard");
    expect(resUnauth.status).toBe(401);

    // Client role
    const appClient = buildTestApp(db, {
      id: "client_1",
      role: "CLIENT",
      displayName: "Client User",
    });
    const resClient = await appClient.request("/api/employee/dashboard");
    expect(resClient.status).toBe(403);
  });

  it("returns dashboard metrics properly for an employee on a plan with attendance & projects", async () => {
    const db = createMockD1();

    // Seed test users & employee
    db.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active)
      VALUES ('user_emp_1', 'emp1@example.com', 'hash', 'SITE_ENGINEER', 'Ravi Kumar', 1);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, department_id, employment_status, joining_date)
      VALUES ('emp_1', 'user_emp_1', 'EMP001', 'Ravi Kumar', 'emp1@example.com', '9876543210', 'Site Engineer', 'dept_civil', 'ACTIVE', '2026-01-01');

      INSERT INTO projects (id, project_code, name, status, project_type, address, agreed_value_paise, created_by)
      VALUES ('proj_1', 'PRJ001', 'Sunrise Villa', 'ACTIVE', 'RESIDENTIAL', '123 Site Rd', 10000000, 'user_emp_1');

      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea_1', 'proj_1', 'emp_1', 'SITE_ENGINEER', 'user_emp_1');

      INSERT INTO stage_templates (id, name, default_order)
      VALUES ('st_1', 'Foundation', 1);

      INSERT INTO project_stages (id, project_id, stage_template_id, name_snapshot, sequence, status)
      VALUES ('ps_1', 'proj_1', 'st_1', 'Foundation Work', 1, 'IN_PROGRESS');

      INSERT INTO expenses (id, project_id, description, category, payment_status, amount_paise, expense_date, created_by)
       VALUES ('exp_1', 'proj_1', 'Cement Bags', 'MATERIAL', 'PAID', 500000, '2026-12-01', 'user_emp_1');

      DELETE FROM "Plan";
      INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BUSINESS}');
    `);

    const app = buildTestApp(db, {
      id: "user_emp_1",
      role: "SITE_ENGINEER",
      employeeId: "emp_1",
      displayName: "Ravi Kumar",
      permissions: ["projects.read"],
    });

    const res = await app.request("/api/employee/dashboard");

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.employee).not.toBeNull();
    expect(body.employee.fullName).toBe("Ravi Kumar");
    expect(body.employee.employeeCode).toBe("EMP001");

    // Projects
    expect(body.projects).toHaveLength(1);
    expect(body.projects[0].name).toBe("Sunrise Villa");

    // Stages
    expect(body.stages).toHaveLength(1);
    expect(body.stages[0].stageName).toBe("Foundation Work");
    expect(body.assignedStagesCount).toBe(1);

    // Expenses
    expect(body.monthExpensesTotalPaise).toBe(500000);
    expect(body.recentExpenses).toHaveLength(1);
    expect(body.recentExpenses[0].description).toBe("Cement Bags");

    // Entitlements
    expect(body.entitlements.hasProjects).toBe(true);
    expect(body.entitlements.hasExpenses).toBe(true);
  });

  it("correctly hides attendance features on BASIC plan", async () => {
    const db = createMockD1();

    db.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active)
      VALUES ('user_emp_2', 'emp2@example.com', 'hash', 'EMPLOYEE', 'Sunil Das', 1);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, employment_status, joining_date)
      VALUES ('emp_2', 'user_emp_2', 'EMP002', 'Sunil Das', 'emp2@example.com', '9876543211', 'Site Helper', 'ACTIVE', '2026-01-01');

      DELETE FROM "Plan";
      INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BASIC}');
    `);

    const app = buildTestApp(db, {
      id: "user_emp_2",
      role: "EMPLOYEE",
      employeeId: "emp_2",
      displayName: "Sunil Das",
      permissions: [],
    });

    const res = await app.request("/api/employee/dashboard");

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.entitlements.hasAttendance).toBe(false);
    expect(body.todayAttendance).toBeNull();
  });
});
