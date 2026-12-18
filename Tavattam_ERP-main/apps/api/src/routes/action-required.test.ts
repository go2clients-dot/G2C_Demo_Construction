import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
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
    "0056_user_address.sql",
    "0057_user_profile_details_and_documents.sql",
    "0069_remove_internal_project_approval.sql",
    "0017_payroll_management.sql",
    "0018_manual_esi_configuration.sql",
    "0019_payroll_column_visibility_settings.sql",
    "0020_employee_attendance.sql",
    "0021_gps_employee_attendance.sql",
    "0028_simple_payment_module.sql",
    "0030_system_settings.sql",
    "0031_employee_location_tracking.sql",
    "0033_employee_attendance_shifts_leaves.sql",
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
    } catch {
      // Optional migration in testing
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
        async run(): Promise<{ success: boolean; meta: { changes: number } }> {
          const stmt = db.prepare(this._query);
          const res = stmt.run(...this._bindings);
          return { success: true, meta: { changes: Number(res.changes ?? 0) } };
        },
      };
    },
    async batch(statements: any[]) {
      db.exec("BEGIN TRANSACTION;");
      try {
        const results = [];
        for (const s of statements) {
          const stmt = db.prepare(s._query);
          const res = stmt.run(...s._bindings);
          results.push({
            success: true,
            meta: { changes: Number(res.changes ?? 0) },
          });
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
    DB: mockDb as unknown as D1Database & { raw: DatabaseSync },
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
  await requireFixtureStatus(await app.request(
    "http://localhost/api/auth/bootstrap",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@local.test",
        password: "Admin-Bootstrap-2026!",
      }),
    },
    env,
  ), 201, "bootstrap");

  env.DB.raw.exec(
    "UPDATE users SET must_change_password = 0 WHERE email = 'admin@local.test'",
  );

  const res = await requestFixtureLogin(app, env, {
        email: "admin@local.test",
        password: "Admin-Bootstrap-2026!",
      });

  return parseCookie(res.headers.get("set-cookie"));
}

describe("Global Sidebar Action Required Badges", () => {
  it("returns zero badges when there are no pending actionable items", async () => {
    const env = createTestEnv();
    const cookie = await loginAdmin(env);

    const res = await app.request(
      "http://localhost/api/action-required/counts",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${cookie}` },
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body.counts).toEqual({});
  });

  it("calculates Projects badge count correctly and deduplicates overdue + awaiting approval on the same project", async () => {
    const env = createTestEnv();
    const cookie = await loginAdmin(env);

    // Insert 1 project that is both Awaiting Approval and Overdue
    const pastDate = "2026-01-01";
    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, expected_completion_date, created_by)
      VALUES ('proj-1', 'PRJ-001', 'Riverside Villa', 'RESIDENTIAL', '123 River Rd', 50000000, 'AWAITING_CLIENT_APPROVAL', '${pastDate}', (SELECT id FROM users LIMIT 1));
    `);

    // Fetch counts
    const res = await app.request(
      "http://localhost/api/action-required/counts",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${cookie}` },
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = await res.json<any>();
    // Requirement 3: Must count distinct actionable records -> Projects [1], NOT 2!
    expect(body.counts.projects).toBe(1);

    // Fetch detailed items for projects
    const detailRes = await app.request(
      "http://localhost/api/action-required/projects",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${cookie}` },
      },
      env,
    );
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json<any>();
    expect(detail.total).toBe(1);
    expect(detail.items[0].title).toBe("Riverside Villa");
    expect(detail.items[0].urgency).toBe("overdue");
    expect(detail.items[0].targetPath).toBe("/projects/proj-1");
  });

  it("increments badge when multiple distinct projects need action and decrements when resolved", async () => {
    const env = createTestEnv();
    const cookie = await loginAdmin(env);

    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, expected_completion_date, created_by)
      VALUES
        ('proj-1', 'PRJ-001', 'Riverside Villa', 'RESIDENTIAL', '123 River Rd', 50000000, 'AWAITING_CLIENT_APPROVAL', '2026-12-31', (SELECT id FROM users LIMIT 1)),
        ('proj-2', 'PRJ-002', 'Ocean Horizon', 'COMMERCIAL', '456 Coastal Rd', 80000000, 'ACTIVE', '2026-01-01', (SELECT id FROM users LIMIT 1));
    `);

    // Counts should be 2
    let res = await app.request(
      "http://localhost/api/action-required/counts",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${cookie}` },
      },
      env,
    );
    let body = await res.json<any>();
    expect(body.counts.projects).toBe(2);

    // Resolve proj-1 (approve it to ACTIVE with future date)
    env.DB.raw.exec("UPDATE projects SET status = 'ACTIVE', expected_completion_date = '2027-01-01' WHERE id = 'proj-1'");

    // Counts should decrease to 1
    res = await app.request(
      "http://localhost/api/action-required/counts",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${cookie}` },
      },
      env,
    );
    body = await res.json<any>();
    expect(body.counts.projects).toBe(1);

    // Resolve proj-2 (mark COMPLETED)
    env.DB.raw.exec("UPDATE projects SET status = 'COMPLETED' WHERE id = 'proj-2'");

    // Counts should decrease to 0 (empty object)
    res = await app.request(
      "http://localhost/api/action-required/counts",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${cookie}` },
      },
      env,
    );
    body = await res.json<any>();
    expect(body.counts.projects).toBeUndefined();
  });

  it("aggregates actions across Site Reviews, Attendance, and Payroll modules", async () => {
    const env = createTestEnv();
    const cookie = await loginAdmin(env);

    // 1. Site Reviews: pending daily site report
    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('proj-1', 'P1', 'Project 1', 'RESIDENTIAL', '123 Site Rd', 10000000, 'ACTIVE', (SELECT id FROM users LIMIT 1));

      INSERT INTO daily_site_reports (id, project_id, report_date, work_completed, work_in_progress, next_day_plan, status, created_by)
      VALUES ('report-1', 'proj-1', '2026-11-20', 'Foundation', 'Walls', 'Curing', 'SUBMITTED', (SELECT id FROM users LIMIT 1));
    `);

    // 2. Attendance: missing checkout from previous day
    env.DB.raw.exec(`
      INSERT INTO departments (id, code, name) VALUES ('dept-1', 'ENG', 'Engineering');
      INSERT INTO employees (id, full_name, employee_code, department_id, designation, joining_date, email, contact_number, employment_status)
      VALUES ('emp-1', 'John Doe', 'EMP-001', 'dept-1', 'Site Engineer', '2026-01-01', 'john@test.com', '9876543210', 'ACTIVE');
      INSERT INTO employee_attendance_records (id, employee_id, attendance_date, status, marked_by)
      VALUES ('att-1', 'emp-1', '2026-01-01', 'ON_WORKING', (SELECT id FROM users LIMIT 1));
    `);

    // 3. Payroll: calculated run
    env.DB.raw.exec(`
      INSERT INTO payroll_runs (id, year, month, status, created_by)
      VALUES ('run-1', 2026, 11, 'CALCULATED', (SELECT id FROM users LIMIT 1));
    `);

    const res = await app.request(
      "http://localhost/api/action-required/counts",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${cookie}` },
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body.counts.site_reviews).toBe(1);
    expect(body.counts.employee_attendance).toBe(1);
    expect(body.counts.payroll_management).toBe(1);

    // Verify detail endpoint for site_reviews
    const siteDetailRes = await app.request(
      "http://localhost/api/action-required/site_reviews",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${cookie}` },
      },
      env,
    );
    const siteDetail = await siteDetailRes.json<any>();
    expect(siteDetail.items.length).toBe(1);
    expect(siteDetail.items[0].actionType).toBe("Site Report Review");
    expect(siteDetail.items[0].targetPath).toBe("/site-reviews");
  });

  it("restricts client role to zero actionable items and counts", async () => {
    const env = createTestEnv();
    await loginAdmin(env);

    const pwHash = await hashPassword("ClientPassword123!");
    // Create client user
    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES ('client-user-1', 'client@test.com', '${pwHash}', 'CLIENT', 'Client User', 0);
    `);

    const loginRes = await requestFixtureLogin(app, env, { identifier: "client@test.com", password: "ClientPassword123!" });
    expect(loginRes.status).toBe(200);
    const clientCookie = parseCookie(loginRes.headers.get("Set-Cookie"));

    const res = await app.request(
      "http://localhost/api/action-required/counts",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${clientCookie}` },
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body.counts).toEqual({});
  });
});
