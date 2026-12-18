import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { calculateShiftAttendance } from "@tavattam/shared";
import app from "../index";
import { sha256 } from "../lib/crypto";

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  const migrationsDir = resolve(process.cwd(), "packages/database/migrations");
  const migrationFiles = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of migrationFiles) {
    const content = readFileSync(resolve(migrationsDir, file), "utf8");
    for (const stmt of content.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) {
        try {
          db.exec(trimmed);
        } catch {
          // Ignore syntax variation in mock memory sqlite
        }
      }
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
          return row;
        },
        async all<T = any>(): Promise<{ results: T[] }> {
          const stmt = db.prepare(this._query);
          const results = stmt.all(...this._bindings) as T[];
          return { results };
        },
        async run(): Promise<{ success: boolean; meta: { changes: number } }> {
          const stmt = db.prepare(this._query);
          const result = stmt.run(...this._bindings);
          return {
            success: true,
            meta: { changes: Number(result.changes) },
          };
        },
      };
    },
    async batch(statements: any[]) {
      const results = [];
      for (const s of statements) {
        const stmt = db.prepare(s._query);
        const result = stmt.run(...s._bindings);
        results.push({ success: true, meta: { changes: Number(result.changes) } });
      }
      return results;
    },
  };
}

function createTestEnv() {
  const d1 = createMockD1();
  return {
    DB: d1 as any,
    JWT_SECRET: "test-secret-at-least-32-chars-long!!",
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
    BOOTSTRAP_ADMIN_EMAIL: "admin@local.test",
    BOOTSTRAP_ADMIN_PASSWORD: "Admin-Bootstrap-2026!",
  };
}

describe("Automatic Employee Attendance & Check-In/Out Workflow", () => {
  const standardShift = {
    startTime: "09:00",
    endTime: "18:00",
    breakDurationMinutes: 60,
    minHoursFullDay: 8.0,
    minHoursHalfDay: 4.0,
    graceLateMinutes: 15,
    earlyCheckoutMinutes: 15,
    isOvernight: false,
    overtimeEnabled: true,
    minOvertimeMinutes: 30,
  };

  it("Task 3: calculateShiftAttendance assigns ON_WORKING when check-in exists without checkout", () => {
    const res = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:00:00.000+05:30",
      shift: standardShift,
    });
    expect(res.status).toBe("ON_WORKING");
    expect(res.totalWorkingMinutes).toBe(0);
    expect(res.isLate).toBe(false);
  });

  it("Task 3: calculateShiftAttendance marks FULL_DAY when duration meets minimum Full Day hours", () => {
    // 09:00 to 18:00 = 9h = 540m - 60m break = 480m = 8h
    const res = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:00:00.000Z",
      checkOutTime: "2026-03-02T18:00:00.000Z",
      shift: standardShift,
    });
    expect(res.status).toBe("FULL_DAY");
    expect(res.totalWorkingMinutes).toBe(480);
    expect(res.workingHours).toBe(8);
  });

  it("Task 3: calculateShiftAttendance marks HALF_DAY when meeting half day but not full day", () => {
    // 09:00 to 14:00 = 5h = 300m - 60m break = 240m = 4h
    const res = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:00:00.000Z",
      checkOutTime: "2026-03-02T14:00:00.000Z",
      shift: standardShift,
    });
    expect(res.status).toBe("HALF_DAY");
    expect(res.totalWorkingMinutes).toBe(240);
    expect(res.workingHours).toBe(4);
  });

  it("Task 3: calculateShiftAttendance flags INSUFFICIENT_HOURS when below half day threshold", () => {
    // 09:00 to 11:00 = 2h = 120m
    const res = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:00:00.000Z",
      checkOutTime: "2026-03-02T11:00:00.000Z",
      shift: standardShift,
    });
    expect(res.status).toBe("INSUFFICIENT_HOURS");
    expect(res.totalWorkingMinutes).toBe(120);
  });

  it("keeps a historical IN timestamp exact while resolving a missed OUT through an audited correction", async () => {
    const env = createTestEnv();

    // Bootstrap and login as admin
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
    const loginRes = await requestFixtureLogin(app, env, {
          identifier: "admin@local.test",
          password: "Admin-Bootstrap-2026!",
          portal: "ADMIN",
        });
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers.get("Set-Cookie") || "";
    const csrfToken = ((await loginRes.json()) as any).csrfToken;
    const adminHeaders = {
      Cookie: cookie,
      "X-CSRF-Token": csrfToken,
      "Content-Type": "application/json",
    };

    // Insert employee user, profile & shift
    const empPassHash = await sha256("EmpPass123!");
    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, display_name, role, is_active)
      VALUES ('user_emp', 'tony@tavattam.com', '${empPassHash}', 'Tony Stark', 'EMPLOYEE', 1);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status)
      VALUES ('emp_tony', 'user_emp', 'EMP-TONY', 'Tony Stark', 'tony@tavattam.com', '9876543210', 'Engineer', '2025-01-01', 'ACTIVE');

      INSERT INTO shifts (id, name, code, start_time, end_time, working_days, min_hours_full_day, min_hours_half_day, is_active)
      VALUES ('shift_std', 'Standard Shift', 'STD', '09:00', '18:00', '["MON","TUE","WED","THU","FRI","SAT"]', 8.0, 4.0, 1);
    `);

    // 1. GET / on a past date without attendance records should calculate "ABSENT"
    const pastRes = await app.request(
      "http://localhost/api/employee-attendance?date=2026-01-15",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(pastRes.status).toBe(200);
    const pastData = (await pastRes.json()) as any;
    const tonyPast = pastData.employees.find((e: any) => e.fullName === "Tony Stark");
    expect(tonyPast).toBeDefined();
    expect(tonyPast.calculatedStatus).toBe("ABSENT");
    expect(tonyPast.shift).toBeDefined();

    // 2. Insert check-in record for Tony for 2026-01-16 (past date) with ON_WORKING -> should calculate MISSING_CHECKOUT
    env.DB.raw.exec(`
      INSERT INTO employee_attendance_records (
        id, employee_id, attendance_date, status, check_in_time, verification_status, marked_by
      ) VALUES (
        'ear_tony_1', 'emp_tony', '2026-01-16', 'ON_WORKING', '2026-01-16T09:00:00.000Z', 'VERIFIED', 'user_emp'
      );
    `);
    const missingRes = await app.request(
      "http://localhost/api/employee-attendance?date=2026-01-16",
      { method: "GET", headers: adminHeaders },
      env,
    );
    const missingData = (await missingRes.json()) as any;
    const tonyMissing = missingData.employees.find((e: any) => e.fullName === "Tony Stark");
    expect(tonyMissing.calculatedStatus).toBe("MISSING_CHECKOUT");

    // 3. Admin manually corrects attendance for Tony with reason
    const patchRes = await app.request(
      "http://localhost/api/employee-attendance/ear_tony_1",
      {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "HALF_DAY",
          overtimeMultiplier: "NONE",
          remarks: "Left early with site approval",
          changeReason: "Manager approved half day",
        }),
      },
      env,
    );
    expect(patchRes.status).toBe(422);
    const path = "http://localhost/api/employee-attendance/daily/emp_tony/2026-01-16";
    const log = await app.request(`${path}/log`, { headers: adminHeaders }, env);
    const { revision } = await log.json() as { revision: string };
    const corrected = await app.request(path, {
      method: "PATCH", headers: adminHeaders,
      body: JSON.stringify({ kind: "punches", checkOut: "2026-01-16T14:00:00Z", expectedRevision: revision, note: "Verified missed checkout" }),
    }, env);
    expect(corrected.status, await corrected.clone().text()).toBe(200);

    const record = env.DB.raw.prepare("SELECT * FROM employee_attendance_records WHERE id = 'ear_tony_1'").get() as any;
    expect(record).toMatchObject({ status: "HALF_DAY", check_in_time: "2026-01-16T09:00:00.000Z",
      check_out_time: "2026-01-16T14:00:00Z", verification_status: "VERIFIED" });
    const history = env.DB.raw.prepare("SELECT * FROM employee_attendance_history WHERE attendance_id = 'ear_tony_1'").get() as any;
    expect(history).toMatchObject({ previous_status: "ON_WORKING", new_status: "HALF_DAY", change_reason: "Verified missed checkout",
      changed_by: expect.any(String) });
    expect(JSON.parse(history.punch_correction)).toMatchObject({ entered: { checkIn: false, checkOut: true } });

    // Cleanup keeps the closed attendance and its original verification.
    const cutoffRes = await app.request(
      "http://localhost/api/employee-attendance/missing-checkout-cutoff",
      { method: "POST", headers: adminHeaders },
      env,
    );
    expect(cutoffRes.status).toBe(200);

    const recordAfterCutoff = env.DB.raw.prepare(
      "SELECT * FROM employee_attendance_records WHERE id = 'ear_tony_1'",
    ).get() as any;
    expect(recordAfterCutoff.status).toBe("HALF_DAY");
    expect(recordAfterCutoff.verification_status).toBe("VERIFIED");
  });
});
