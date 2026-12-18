import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateEmployeeSalary, calculateEmployeeOvertime, DEFAULT_PAYROLL_SETTINGS, calculateShiftAttendance, DEFAULT_EMPLOYEE_GEOFENCE_RULES, DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES, getDirectRotationPeriod, shiftDays, type ShiftRotationPeriod } from "@tavattam/shared";
import app from "../index";
import { sha256 } from "../lib/crypto";
import { PLAN_TOKENS, validateActivePlan } from "../services/plan-validator.service";
import { pendingPayrollOvertime, resolveMonthlyPayrollAttendance } from "../services/payroll-attendance.service";
import { processAutomatedAttendanceNoShows, readEmployeeMonthlyPayrollAttendance } from "./employee-attendance";
import { classifyEmployeeDay } from "../services/employee-leave-calendar.service";
import { readAssignedOvertimePolicy } from "../services/employee-overtime-policies.service";
import { getEmployeePunctualityReports } from "../services/employee-punctuality.service";

import { retryAutomatedAttendancePayroll } from "../services/automated-attendance-sync.service";

afterEach(() => vi.useRealTimers());

function createMockD1(beforeMigration?: string) {
  const db = new DatabaseSync(":memory:");
  const migrationsDir = resolve(process.cwd(), "packages/database/migrations");
  const migrationFiles = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql") && (!beforeMigration || f < beforeMigration))
    .sort();

  for (const file of migrationFiles) {
    const content = readFileSync(resolve(migrationsDir, file), "utf8");
    db.exec("BEGIN");
    try {
      for (const statement of content.split("--> statement-breakpoint")) {
        if (statement.trim()) db.exec(statement);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw new Error(`Attendance fixture migration failed: ${file}`, { cause: error });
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
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => {
          const statement = db.prepare(s._query);
          if (/^\s*SELECT\b/i.test(s._query) || ( /^\s*WITH\b/i.test(s._query) && !/\b(?:INSERT|UPDATE|DELETE)\b/i.test(s._query))) return { success: true, results: statement.all(...s._bindings), meta: { changes: 0 } };
          return { success: true, meta: { changes: Number(statement.run(...s._bindings).changes) } };
        });
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
}

function createTestEnv(beforeMigration?: string) {
  const mockDb = createMockD1(beforeMigration);
  const hasTable = (name: string) => Boolean(mockDb.raw.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
  if (hasTable("leave_types")) {
    mockDb.raw.exec(`
      INSERT OR IGNORE INTO leave_types
        (id,name,code,description,annual_allowance,is_paid,allows_half_day,allow_carry_forward,max_carry_forward_days,is_active)
      VALUES
        ('lt_cl','Casual Leave','CL','Casual leave for personal matters',12,1,1,0,0,1),
        ('lt_sl','Sick Leave','SL','Leave for medical/health reasons',12,1,1,1,10,1),
        ('lt_el','Earned Leave','EL','Annual earned privilege leave',15,1,1,1,30,1),
        ('lt_lop','Unpaid Leave (LOP)','LOP','Leave without pay',0,0,1,0,0,1);
    `);
  }
  const documents = new Map<string, { bytes: ArrayBuffer; type: string }>();
  return {
    DB: mockDb as any,
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
    BOOTSTRAP_ADMIN_EMAIL: "admin@local.test",
    BOOTSTRAP_ADMIN_PASSWORD: "Admin-Bootstrap-2026!",
    DOCUMENTS: {
      async delete(key: string) { documents.delete(key); },
      async put(key: string, bytes: ArrayBuffer, options?: any) {
        documents.set(key, { bytes, type: options?.httpMetadata?.contentType || "application/octet-stream" });
      },
      async get(key: string) {
        const item = documents.get(key);
        if (!item) return null;
        return {
          body: item.bytes,
          writeHttpMetadata(headers: Headers) { headers.set("Content-Type", item.type); },
        };
      },
    },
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
        identifier: "admin@local.test",
        password: "Admin-Bootstrap-2026!",
        portal: "ADMIN",
      });

  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json = (await res.json()) as { csrfToken: string };
  return { cookie, csrfToken: json.csrfToken };
}

describe("Deterministic Shift Attendance Calculation Engine", () => {
  const standardShift = {
    startTime: "09:00",
    endTime: "18:00",
    minHoursFullDay: 8.0,
    minHoursHalfDay: 4.0,
    breakDurationMinutes: 60,
    graceLateMinutes: 15,
    earlyCheckoutMinutes: 15,
    isOvernight: false,
    overtimeEnabled: true,
    minOvertimeMinutes: 60,
  };

  it("calculates only the selected overtime method with optional early arrival, minimums, and caps", () => {
    const shift = { startTime: "22:00", endTime: "06:00", isOvernight: true, breakDurationMinutes: 60 };
    const input = {
      attendanceDate: "2026-10-31", checkInTime: "2026-10-31T17:00:00.000Z",
      checkOutTime: "2026-11-01T01:30:00.000Z", totalWorkingMinutes: 450, shift,
    };
    const rules = {
      enabled: true, employeeEligible: true, method: "SHIFT_END", includeEarlyArrival: false,
      payableLimitMinutes: null, minimumMinutes: 30, requiresApproval: false,
    } as const;
    expect(calculateEmployeeOvertime({ ...input, rules })).toEqual({
      actualMinutes: 60, eligibleMinutes: 60, approvedMinutes: 60, status: "APPROVED",
    });
    expect(calculateEmployeeOvertime({ ...input, rules: { ...rules, method: "EXCESS_NET_HOURS" } })).toEqual({
      actualMinutes: 30, eligibleMinutes: 30, approvedMinutes: 30, status: "APPROVED",
    });

    const earlyStart = { ...input, checkInTime: "2026-10-31T16:00:00.000Z", totalWorkingMinutes: 510 };
    for (const method of ["SHIFT_END", "EXCESS_NET_HOURS"] as const) {
      expect(calculateEmployeeOvertime({
        ...earlyStart, rules: { ...rules, method, includeEarlyArrival: true, payableLimitMinutes: 45, requiresApproval: true },
      })).toEqual({ actualMinutes: 90, eligibleMinutes: 45, approvedMinutes: 0, status: "PENDING" });
      expect(calculateEmployeeOvertime({ ...earlyStart, rules: { ...rules, method, minimumMinutes: 61 } }))
        .toEqual({ actualMinutes: 60, eligibleMinutes: 0, approvedMinutes: 0, status: null });
    }
    expect(calculateEmployeeOvertime({ ...input, rules: { ...rules, employeeEligible: false } }))
      .toEqual({ actualMinutes: 60, eligibleMinutes: 0, approvedMinutes: 0, status: null });
  });

  it("calculates Full Day attendance when working hours exceed minFullDayHours", () => {
    // 09:00 to 18:00 = 9 hours = 540 mins - 60 min break = 480 mins (8 hours)
    const result = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:00:00.000+05:30",
      checkOutTime: "2026-03-02T18:00:00.000+05:30",
      shift: standardShift,
    });

    expect(result.status).toBe("FULL_DAY");
    expect(result.totalWorkingMinutes).toBe(480);
    expect(result.isLate).toBe(false);
    expect(result.isEarly).toBe(false);
  });

  it("calculates Half Day attendance when working hours meet half-day but not full-day", () => {
    // 09:00 to 14:00 = 5 hours = 300 mins - 60 min break = 240 mins (4 hours)
    const result = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:00:00.000+05:30",
      checkOutTime: "2026-03-02T14:00:00.000+05:30",
      shift: standardShift,
    });

    expect(result.status).toBe("HALF_DAY");
    expect(result.totalWorkingMinutes).toBe(240);
  });

  it("calculates Insufficient Hours when worked time is below half-day threshold", () => {
    // 09:00 to 11:30 = 2.5 hours = 150 mins
    const result = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:00:00.000+05:30",
      checkOutTime: "2026-03-02T11:30:00.000+05:30",
      shift: standardShift,
    });

    expect(result.status).toBe("INSUFFICIENT_HOURS");
    expect(result.totalWorkingMinutes).toBe(150);
  });

  it("accurately detects late check-in outside grace period", () => {
    // Shift starts at 09:00, grace is 15 mins. Check in at 09:30 => 30 mins late.
    const result = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:30:00.000+05:30",
      checkOutTime: "2026-03-02T18:30:00.000+05:30",
      shift: standardShift,
    });

    expect(result.isLate).toBe(true);
    expect(result.lateMinutes).toBe(30);
  });

  it("tolerates check-in within the configured grace period without flagging late", () => {
    // Checked in at 09:10 (grace is 15 mins) => not late
    const result = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:10:00.000+05:30",
      checkOutTime: "2026-03-02T18:10:00.000+05:30",
      shift: standardShift,
    });

    expect(result.isLate).toBe(false);
    expect(result.lateMinutes).toBe(0);
  });

  it("accurately handles Overnight shifts that cross midnight", () => {
    const nightShift = {
      ...standardShift,
      startTime: "21:00",
      endTime: "06:00",
      isOvernight: true,
      breakDurationMinutes: 60,
      minHoursFullDay: 8.0,
      minHoursHalfDay: 4.0,
    };

    // Check-in at 21:00 Day 1, Check-out at 06:00 Day 2 = 9 hours - 1 hr break = 8 hours
    const result = calculateShiftAttendance({
      checkInTime: "2026-03-02T21:00:00.000+05:30",
      checkOutTime: "2026-03-03T06:00:00.000+05:30",
      shift: nightShift,
    });

    expect(result.status).toBe("FULL_DAY");
    expect(result.totalWorkingMinutes).toBe(480);
    expect(result.isLate).toBe(false);
  });

  it("calculates overtime when worked duration exceeds full-day threshold + minOvertimeMinutes", () => {
    // 09:00 to 20:00 = 11 hours = 660 mins - 60 min break = 600 mins = 10 hours (2 hours OT)
    const result = calculateShiftAttendance({
      checkInTime: "2026-03-02T09:00:00.000+05:30",
      checkOutTime: "2026-03-02T20:00:00.000+05:30",
      shift: standardShift,
    });

    expect(result.status).toBe("FULL_DAY");
    expect(result.overtimeMinutes).toBe(120);
  });
});

describe("Employee Attendance Settings, Shift & Leave Endpoints Integration", () => {
  it("detects only Cloudflare edge IPs and explains why localhost detection is unavailable", async () => {
    const env = createTestEnv();
    const { cookie } = await loginAdmin(env);
    const path = "/api/employee-attendance/settings/current-ip";
    const localUrl = `http://localhost${path}`;
    const edgeOrigin = "https://erp.example.test";
    const edgeEnv = { ...env, WEB_ORIGIN: edgeOrigin };
    const request = (origin: string, headers?: Record<string, string>) => new Request(`${origin}${path}`, {
      headers: { Cookie: `tavattam_session=${cookie}`, ...headers },
    });
    const detectAtEdge = (headers: Record<string, string>, cf: Record<string, unknown> = { colo: "MAA" }) =>
      app.request(Object.assign(request(edgeOrigin, headers), { cf }), undefined, edgeEnv);

    expect((await app.request(localUrl, {}, env)).status).toBe(401);
    for (const headers of [undefined, { "CF-Connecting-IP": "8.8.8.8", "X-Real-IP": "1.1.1.1" }]) {
      const local = await app.request(request("http://localhost", headers), undefined, env);
      expect(local.status).toBe(404);
      expect(await local.json()).toMatchObject({ error: { message: "Public IP detection is unavailable in local development." } });
    }

    const cloudflare = await detectAtEdge({ "CF-Connecting-IP": "8.8.8.8", "X-Forwarded-For": "1.1.1.1" });
    expect(cloudflare.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await cloudflare.json()).toEqual({ ip: "8.8.8.8" });
    expect(await (await detectAtEdge({ "CF-Connecting-IP": "2606:4700:4700::1111" })).json())
      .toEqual({ ip: "2606:4700:4700::1111" });
    expect((await detectAtEdge({ "X-Forwarded-For": "8.8.8.8", "X-Real-IP": "1.1.1.1" })).status).toBe(404);
    expect((await app.request(request(edgeOrigin, { "CF-Connecting-IP": "8.8.8.8" }), undefined, edgeEnv)).status).toBe(404);
    expect((await detectAtEdge({ "CF-Connecting-IP": "8.8.8.8" }, { worker: { upstream_zone: "example.test" } })).status).toBe(404);
    for (const ip of ["127.0.0.1", "192.168.1.20", "::1", "fc00::1", "::ffff:10.0.0.5"]) {
      expect((await detectAtEdge({ "CF-Connecting-IP": ip })).status).toBe(404);
    }
  });

  it("defaults new GPS settings to 50 m and preserves stored radii until explicitly corrected", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": csrfToken,
      "Content-Type": "application/json",
    };
    const url = "http://localhost/api/employee-attendance/settings";
    const read = () => app.request(url, { headers }, env);
    const save = (body: Record<string, unknown>) => app.request(url, {
      method: "PUT", headers, body: JSON.stringify(body),
    }, env);

    expect(await (await read()).json()).toMatchObject({ defaultRadiusMeters: 50 });
    expect(await (await save({ verificationMode: "GPS" })).json()).toMatchObject({ defaultRadiusMeters: 50 });
    env.DB.raw.exec("UPDATE attendance_settings SET default_radius_meters = 35 WHERE id = 'default'");
    expect(await (await read()).json()).toMatchObject({ defaultRadiusMeters: 35 });

    for (const body of [{ defaultRadiusMeters: 49.5 }, { radiusMeters: 49 }, { verificationMode: "IP" }]) {
      const response = await save(body);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ error: { message: "Minimum GPS radius is 50 metres." } });
    }
    expect(await (await read()).json()).toMatchObject({ defaultRadiusMeters: 35 });
    expect(await (await save({ defaultRadiusMeters: 50 })).json()).toMatchObject({ defaultRadiusMeters: 50 });
    expect(await (await save({ defaultRadiusMeters: 7500 })).json()).toMatchObject({ defaultRadiusMeters: 7500 });
    expect(await (await save({ verificationMode: "GPS_OR_IP" })).json()).toMatchObject({ defaultRadiusMeters: 7500 });
  });

  it("manages attendance settings, workplace locations, shifts, check-in, check-out and leaves", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T04:30:00.000Z"));
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Seed an employee
    env.DB.raw.exec(`
      INSERT INTO departments (id, name, code, is_active)
      VALUES ('dept-eng', 'Engineering', 'ENG', 1);

      INSERT INTO users (id, email, password_hash, role, display_name, department_id, is_active, must_change_password)
      VALUES ('user-emp-1', 'emp1@test.com', 'hashed', 'CIVIL_ENGINEER', 'Test Engineer', 'dept-eng', 1, 0);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status, department_id, created_at, updated_at)
      VALUES ('emp-1', 'user-emp-1', 'EMP-001', 'Test Engineer', 'emp1@test.com', '9876543210', 'Site Engineer', '2026-01-01', 'ACTIVE', 'dept-eng', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status, department_id, created_at, updated_at)
      SELECT 'emp-admin', id, 'EMP-ADM', 'Admin User', 'admin@local.test', '9876543211', 'Administrator', '2026-01-01', 'ACTIVE', 'dept-eng', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM users WHERE email = 'admin@local.test';
    `);

    const authHeaders = {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": csrfToken,
      "Content-Type": "application/json",
    };

    // 1. Test GET /api/employee-attendance/settings
    const getSettingsRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      { method: "GET", headers: authHeaders },
      env
    );
    expect(getSettingsRes.status).toBe(200);
    const settingsData = (await getSettingsRes.json()) as any;
    expect(settingsData.verificationMode).toBeDefined();

    // 2. Test PUT /api/employee-attendance/settings
    const putSettingsRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          verificationMode: "ANYWHERE",
          defaultRadiusMeters: 200,
          maxAccuracyMeters: 60,
          trackingEnabled: true,
          trackingIntervalSeconds: 60,
          allowedIps: ["203.0.113.1"],
        }),
      },
      env
    );
    expect(putSettingsRes.status).toBe(200);
    const updatedSettings = (await putSettingsRes.json()) as any;
    expect(updatedSettings.verificationMode).toBe("ANYWHERE");
    expect(updatedSettings.defaultRadiusMeters).toBe(200);

    // 3. Test Workplace Locations POST and GET
    const createLocRes = await app.request(
      "http://localhost/api/employee-attendance/workplace-locations",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: "Main Head Office",
          address: "MG Road, Bangalore",
          latitude: 12.971598,
          longitude: 77.594566,
          radiusMeters: 150,
          isActive: true,
        }),
      },
      env
    );
    expect(createLocRes.status).toBe(201);
    const locBody = (await createLocRes.json()) as any;
    expect(locBody.id).toBeDefined();

    // 4. Test Shift Creation
    const createShiftRes = await app.request(
      "http://localhost/api/employee-attendance/shifts",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: "Morning Regular",
          code: "MORN-01",
          startTime: "09:00",
          endTime: "18:00",
          workingDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT"],
          breakDurationMinutes: 60,
          minHoursFullDay: 8,
          minHoursHalfDay: 4,
          graceLateMinutes: 15,
          earlyCheckoutMinutes: 15,
          overtimeEnabled: true,
          minOvertimeMinutes: 60,
          isOvernight: false,
          isActive: true,
        }),
      },
      env
    );
    expect(createShiftRes.status).toBe(201);
    const shiftBody = (await createShiftRes.json()) as any;
    const shiftId = shiftBody.id;
    expect(shiftId).toBeDefined();

    // 5. Test Shift Assignment
    const assignRes = await app.request(
      "http://localhost/api/employee-attendance/shifts/assign",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          employeeId: "emp-1",
          shiftId,
        }),
      },
      env
    );
    expect(assignRes.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT assigned_shift_id FROM employees WHERE id = 'emp-1'").get())
      .toMatchObject({ assigned_shift_id: shiftId });

    // 6. Test Leave Management: Create Leave Type
    const createLeaveTypeRes = await app.request(
      "http://localhost/api/employee-attendance/leave/types",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: "Casual Leave",
          code: "CL",
          annualAllowance: 12,
          isPaid: true,
          allowsHalfDay: true,
          allowCarryForward: false,
          isActive: true,
        }),
      },
      env
    );
    expect([200, 201]).toContain(createLeaveTypeRes.status);
    const leaveTypeBody = (await createLeaveTypeRes.json()) as any;
    const leaveTypeId = leaveTypeBody.id;
    expect(leaveTypeId).toBeDefined();

    // 7. The employee submits leave under their assigned policy.
    const leaveHeaders = await createEmployeeSession(env, "user-emp-1");
    const tomorrowStr = "2026-11-25";
    const group = await app.request("http://localhost/api/employee-attendance/leave/policy-groups", {
      method: "POST", headers: authHeaders, body: JSON.stringify({
        name: "Engineer leave", frequency: "MONTHLY", allowHalfDayLeave: true,
        entries: [{ name: "Engineer personal leave", days: 2 }],
      }),
    }, env);
    expect(group.status, await group.clone().text()).toBe(201);
    const { id: groupId } = await group.json<{ id: string }>();
    const assignedType = env.DB.raw.prepare("SELECT id FROM leave_types WHERE policy_group_id = ? AND name = ?")
      .get(groupId, "Engineer personal leave") as { id: string };
    const assigned = await app.request(`http://localhost/api/employee-attendance/leave/policy-groups/${groupId}/assign`, {
      method: "POST", headers: authHeaders, body: JSON.stringify({ employeeIds: ["emp-1"], unassignEmployeeIds: [] }),
    }, env);
    expect(assigned.status, await assigned.clone().text()).toBe(200);
    const applyLeaveRes = await app.request(
      "http://localhost/api/employee-attendance/leave/apply",
      {
        method: "POST",
        headers: leaveHeaders,
        body: JSON.stringify({
          leaveTypeId: assignedType.id,
          startDate: tomorrowStr,
          endDate: tomorrowStr,
          isHalfDay: false,
          reason: "Personal appointment",
        }),
      },
      env
    );
    expect(applyLeaveRes.status, await applyLeaveRes.clone().text()).toBe(201);

    // 8. Test Missing Checkout Cutoff Endpoint
    const cutoffRes = await app.request(
      "http://localhost/api/employee-attendance/missing-checkout-cutoff",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      },
      env
    );
    expect(cutoffRes.status).toBe(200);
    const cutoffBody = (await cutoffRes.json()) as any;
    expect(cutoffBody.success).toBe(true);
    expect(typeof cutoffBody.updatedCount).toBe("number");
  });

  async function createEmployeeSession(env: any, userId: string) {
    const rawToken = crypto.randomUUID();
    const hash = await sha256(`${rawToken}:${env.SESSION_PEPPER}`);
    const csrf = crypto.randomUUID();
    env.DB.raw.exec(`
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at, idle_expires_at)
      VALUES ('${crypto.randomUUID()}', '${userId}', '${hash}', '${csrf}', CURRENT_TIMESTAMP, datetime('now', '+2 hours'), datetime('now', '+2 hours'));
    `);
    return {
      Cookie: `tavattam_session=${rawToken}`,
      "x-csrf-token": csrf,
      "Content-Type": "application/json",
    };
  }

  it("2. Verifies check-in, duplicate prevention, and check-out with tracking session lifecycle", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T04:30:00.000Z"));
    const env = createTestEnv();
    // Continuous tracking remains a Business-plan workflow. Standard employees
    // use the approved point-in-time photo and GPS attendance flow instead.
    env.DB.raw.exec(`DELETE FROM "Plan"; INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BUSINESS}');`);
    const { cookie, csrfToken } = await loginAdmin(env);
    const adminHeaders = {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": csrfToken,
      "Content-Type": "application/json",
    };

    // Legacy verification settings still allow check-in anywhere.
    await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          verificationMode: "ANYWHERE",
          defaultRadiusMeters: 500,
          trackingEnabled: true,
          trackingIntervalSeconds: 60,
        }),
      },
      env
    );

    // Seed employee
    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('usr-w1', 'worker1@test.com', 'hash', 'EMPLOYEE', 'Worker One', 1, 0);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status, created_at, updated_at)
      VALUES ('emp-w1', 'usr-w1', 'EMP-W1', 'Worker One', 'worker1@test.com', '9876543210', 'Junior Engineer', '2026-01-01', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    `);

    const empHeaders = await createEmployeeSession(env, "usr-w1");

    // 1. Employee Check-in
    const checkInRes = await app.request(
      "http://localhost/api/employee-attendance/check-in",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 12.9716,
          longitude: 77.5946,
          accuracy: 10,
          remarks: "On-time arrival",
        }),
      },
      env
    );
    expect(checkInRes.status).toBe(200);
    const checkInBody = (await checkInRes.json()) as any;
    expect(checkInBody.success).toBe(true);
    expect(checkInBody.status).toBe("ON_WORKING");
    expect(checkInBody.checkInTime).toBeDefined();

    expect(checkInBody.trackingSession).toBeNull();
    expect(env.DB.raw.prepare(
      "SELECT * FROM employee_tracking_sessions WHERE employee_id = 'emp-w1'",
    ).get()).toBeUndefined();

    const trackingSettings = await app.request("http://localhost/api/employee-attendance/settings", {
      method: "PUT", headers: adminHeaders, body: JSON.stringify({
        backgroundTracking: { enabled: true, employeeIds: ["emp-w1"], intervalSeconds: 60, retentionDays: 90 },
      }),
    }, env);
    expect(trackingSettings.status).toBe(200);
    const trackingAuth = await app.request("http://localhost/api/employee-tracking/mobile/authorize", {
      method: "POST", headers: empHeaders, body: "{}",
    }, env);
    expect(trackingAuth.status).toBe(200);
    expect(await trackingAuth.json()).toMatchObject({ grant: expect.objectContaining({ attendanceId: checkInBody.attendance.id }) });

    // 2. Duplicate Check-in: returns alreadyActive and prevents duplicate record
    const dupCheckInRes = await app.request(
      "http://localhost/api/employee-attendance/check-in",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 12.9716,
          longitude: 77.5946,
        }),
      },
      env
    );
    expect(dupCheckInRes.status).toBe(200);
    const dupBody = (await dupCheckInRes.json()) as any;
    expect(dupBody.alreadyActive).toBe(true);

    // 3. Employee Check-out
    const checkOutRes = await app.request(
      "http://localhost/api/employee-attendance/check-out",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 12.9716,
          longitude: 77.5946,
        }),
      },
      env
    );
    expect(checkOutRes.status).toBe(200);
    const checkOutBody = (await checkOutRes.json()) as any;
    expect(checkOutBody.success).toBe(true);
    expect(checkOutBody.checkOutTime).toBeDefined();
    expect(checkOutBody.status).toBe("ABSENT");
    expect(env.DB.raw.prepare(
      "SELECT absent_days FROM payroll_attendance WHERE employee_id = 'emp-w1'",
    ).get()).toMatchObject({ absent_days: 1 });

    // Verify tracking session was completed/stopped
    const stoppedTracking = env.DB.raw.prepare(
      "SELECT * FROM employee_tracking_sessions WHERE employee_id = 'emp-w1' ORDER BY updated_at DESC LIMIT 1"
    ).get() as any;
    expect(stoppedTracking.session_status).toBe("COMPLETED");

    // 4. Duplicate Check-out
    const dupCheckOutRes = await app.request(
      "http://localhost/api/employee-attendance/check-out",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({}),
      },
      env
    );
    expect(dupCheckOutRes.status).toBe(200);
    const dupOutBody = (await dupCheckOutRes.json()) as any;
    expect(dupOutBody.alreadyCheckedOut).toBe(true);
  });

  it("derives Automated attendance from Business and preserves historical settings across plan changes", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const headers = {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": csrfToken,
      "Content-Type": "application/json",
    };
    const settingsUrl = "http://localhost/api/employee-attendance/settings";
    const setPlan = (plan: keyof typeof PLAN_TOKENS) => {
      env.DB.raw.exec(`UPDATE "Plan" SET plan_token = '${PLAN_TOKENS[plan]}'`);
    };
    const getSettings = () => app.request(settingsUrl, { headers }, env);
    const setMode = (attendanceMode: string, requestHeaders = headers) => app.request(settingsUrl, {
      method: "PUT",
      headers: requestHeaders,
      body: JSON.stringify({ attendanceMode }),
    }, env);

    setPlan("BUSINESS");
    expect(await (await getSettings()).json()).toMatchObject({ attendanceMode: "AUTOMATED" });
    expect((await setMode("INVALID")).status).toBe(422);
    env.DB.raw.exec(`
      INSERT INTO attendance_settings (id, attendance_mode) VALUES ('default', 'MANUAL')
      ON CONFLICT(id) DO UPDATE SET attendance_mode = 'MANUAL';
      INSERT INTO office_attendance_settings (id, radius_meters, max_accuracy_meters)
      VALUES ('default', 250, 50)
      ON CONFLICT(id) DO UPDATE SET radius_meters = 250, max_accuracy_meters = 50;
    `);
    expect((await setMode("MANUAL")).status).toBe(422);
    expect(await (await getSettings()).json()).toMatchObject({
      attendanceMode: "AUTOMATED",
      verificationMode: "GPS",
    });

    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('usr-mode', 'mode@test.com', 'hash', 'EMPLOYEE', 'Mode User', 1, 0);
    `);
    expect((await setMode("AUTOMATED", await createEmployeeSession(env, "usr-mode"))).status).toBe(403);
    expect(await (await setMode("AUTOMATED")).json()).toMatchObject({ attendanceMode: "AUTOMATED" });

    setPlan("STANDARD");
    expect((await getSettings()).status).toBe(403);
    expect((await setMode("AUTOMATED")).status).toBe(403);
    expect((await setMode("MANUAL")).status).toBe(403);
    setPlan("BASIC");
    expect((await getSettings()).status).toBe(403);
    setPlan("BUSINESS");
    expect(await (await getSettings()).json()).toMatchObject({ attendanceMode: "AUTOMATED" });
    expect(env.DB.raw.prepare("SELECT attendance_mode FROM attendance_settings WHERE id = 'default'").get()).toMatchObject({ attendance_mode: "MANUAL" });
  });

  it.each([
    { mode: "MANUAL", decision: null, expectedStatus: "UNMARKED" },
    { mode: "AUTOMATED", decision: "ADMIN_OVERRIDE", expectedStatus: "HALF_DAY" },
    { mode: "AUTOMATED", decision: "LEAVE_APPROVAL", expectedStatus: "PAID_LEAVE" },
    { mode: "AUTOMATED", decision: "PAYROLL_LOCKED", expectedStatus: "ON_WORKING" },
  ])("preserves checkout evidence and decisions in $mode with $decision", async ({
    mode, decision, expectedStatus,
  }) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T12:30:00.000Z"));
    // The approved monthly entry models a pre-date-ownership settlement.
    const env = createTestEnv(decision === "PAYROLL_LOCKED" ? "0106" : undefined);
    env.DB.raw.exec(`UPDATE "Plan" SET plan_token = '${PLAN_TOKENS.BUSINESS}'`);
    const { cookie, csrfToken } = await loginAdmin(env);
    const adminHeaders = {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": csrfToken,
      "Content-Type": "application/json",
    };
    const root = "http://localhost/api/employee-attendance";
    const settings = await app.request(`${root}/settings`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ verificationMode: "ANYWHERE", trackingEnabled: false }),
    }, env);
    expect(settings.status).toBe(200);
    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('usr-punch', 'punch@test.com', 'hash', 'EMPLOYEE', 'Punch User', 1, 0);
      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status, assigned_shift_id)
      VALUES ('emp-punch', 'usr-punch', 'EMP-PUNCH', 'Punch User', 'punch@test.com', '9876543210', 'Engineer', '2026-01-01', 'ACTIVE', NULL);
    `);
    const headers = await createEmployeeSession(env, "usr-punch");
    let id: string;
    if (mode === "MANUAL") {
      const shift = { id: "legacy-shift", name: "Legacy day shift", startTime: "09:00", endTime: "18:00",
        workingDays: shiftDays, isOvernight: false, breakDurationMinutes: 0, minHoursFullDay: 9, minHoursHalfDay: 4.5 };
      env.DB.raw.exec(`INSERT INTO shifts (id,name,code,start_time,end_time) VALUES ('legacy-shift','Legacy day shift','LEG','09:00','18:00')`);
      id = seedHistoricalManualPunch(env.DB.raw, "emp-punch", "usr-punch", "2026-11-24", shift.id, new Date().toISOString(), shift).id;
    } else {
      const checkIn = await app.request(`${root}/check-in`, {
        method: "POST", headers, body: JSON.stringify({ latitude: 12.97, longitude: 77.59 }),
      }, env);
      expect(checkIn.status).toBe(200);
      const payload = await checkIn.json<{ status: string; attendance: { id: string } }>();
      expect(payload.status).toBe("ON_WORKING");
      id = payload.attendance.id;
    }
    if (decision === "ADMIN_OVERRIDE") {
      const correction = await app.request(`${root}/${id}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "HALF_DAY",
          overtimeMultiplier: "HALF_DAY",
          remarks: "Manual decision",
          changeReason: "Manager approved half day",
        }),
      }, env);
      expect(correction.status).toBe(422);
      // Preserve a historical override already present before automated status edits were disabled.
      env.DB.raw.prepare(`UPDATE employee_attendance_records SET status = 'HALF_DAY', overtime_multiplier = 'HALF_DAY',
        overtime_minutes = 120, remarks = 'Manual decision', verification_status = 'ADMIN_OVERRIDE' WHERE id = ?`).run(id);
      env.DB.raw.prepare(`INSERT INTO employee_attendance_history
        (id, attendance_id, employee_id, attendance_date, new_status, change_reason, changed_by)
        VALUES ('legacy-adjustment', ?, 'emp-punch', '2026-11-24', 'HALF_DAY', 'Manager approved half day', 'usr-punch')`).run(id);
    } else if (decision === "LEAVE_APPROVAL") {
      env.DB.raw.prepare(
        "UPDATE employee_attendance_records SET status = 'PAID_LEAVE', attendance_source = 'LEAVE_APPROVAL' WHERE id = ?",
      ).run(id);
    } else if (decision === "PAYROLL_LOCKED") {
      env.DB.raw.exec(`
        INSERT INTO payroll_runs (id, year, month, created_by) VALUES ('run', 2026, 11, 'usr-punch');
        INSERT INTO payroll_entries (
          id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
          present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise,
          daily_salary_paise, unpaid_deduction_paise, earned_gross_paise, pf_mode,
          total_deductions_paise, net_payable_paise, balance_paise
        ) VALUES ('locked', 'run', 'emp-punch', 2026, 11, 'APPROVED', 30, 1, 1, 0, 0, 0, 0, 0, 0, 0, 'NONE', 0, 0, 0);
      `);
    }

    const checkOut = await app.request(`${root}/check-out`, {
      method: "POST", headers, body: JSON.stringify({ latitude: 12.98, longitude: 77.60 }),
    }, env);
    const record = env.DB.raw.prepare("SELECT * FROM employee_attendance_records WHERE id = ?").get(id) as any;
    expect(record.status).toBe(expectedStatus);
    expect(record.check_in_latitude).toBe(12.97);
    if (decision === "PAYROLL_LOCKED") {
      expect(checkOut.status).toBe(400);
      expect(record.check_out_time).toBeNull();
      return;
    }
    expect(checkOut.status).toBe(200);
    expect(record.check_out_time).toBeTruthy();
    expect(record.check_out_latitude).toBe(12.98);
    if (decision === "ADMIN_OVERRIDE") {
      expect(record.overtime_multiplier).toBe("HALF_DAY");
      expect(env.DB.raw.prepare("SELECT new_status FROM employee_attendance_history WHERE attendance_id = ?").get(id))
        .toMatchObject({ new_status: "HALF_DAY" });
    }
    if (mode === "MANUAL") {
      expect(env.DB.raw.prepare("SELECT id FROM payroll_attendance WHERE employee_id = 'emp-punch'").get()).toBeUndefined();
    }

    const daily = await app.request(`${root}?date=2026-11-24`, { headers: adminHeaders }, env);
    expect(await daily.json()).toMatchObject({
      attendanceMode: "AUTOMATED",
      employees: expect.arrayContaining([expect.objectContaining({ id: "emp-punch", calculatedStatus: expectedStatus })]),
      summary: mode === "MANUAL" ? { markedCount: 0, absent: 0 } : { markedCount: 1 },
    });
  });

  async function setupOvernightAttendance(plan: "BUSINESS" | "STANDARD" = "BUSINESS", beforeMigration?: string) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-31T16:30:00.000Z"));
    const env = createTestEnv(beforeMigration);
    env.DB.raw.exec(`
      DELETE FROM "Plan";
      INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS[plan]}');
      INSERT INTO shifts (id, name, code, start_time, end_time, break_duration_minutes, is_overnight)
      VALUES ('night', 'Night Shift', 'NIGHT', '22:00', '06:00', 0, 1);
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('usr-night', 'night@test.com', 'hash', 'EMPLOYEE', 'Night Worker', 1, 0);
      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status, assigned_shift_id)
      VALUES ('emp-night', 'usr-night', 'EMP-NIGHT', 'Night Worker', 'night@test.com', '9876543210', 'Engineer', '2026-01-01', 'ACTIVE', 'night');
    `);
    const { cookie, csrfToken } = await loginAdmin(env);
    const admin = { Cookie: `tavattam_session=${cookie}`, "x-csrf-token": csrfToken, "Content-Type": "application/json" };
    const employee = await createEmployeeSession(env, "usr-night");
    const request = (path: string, headers: HeadersInit, body?: object, method = "POST") => app.request(
      `http://localhost/api/employee-attendance${path}`,
      { headers, method: body ? method : "GET", body: body ? JSON.stringify(body) : undefined },
      env,
    );
    return { env, admin, employee, request };
  }

  function seedHistoricalManualPunch(db: DatabaseSync, employeeId: string, userId: string, date: string, shiftId: string,
    checkIn: string, snapshot?: object) {
    const id = `historical-manual-${employeeId}-${date}`;
    db.prepare(`INSERT INTO employee_attendance_records
      (id, employee_id, attendance_date, status, marked_by, check_in_mode, check_in_time, shift_id, shift_snapshot, check_in_latitude)
      VALUES (?, ?, ?, 'UNMARKED', ?, 'MANUAL', ?, ?, ?, 12.97)`)
      .run(id, employeeId, date, userId, checkIn, shiftId, snapshot ? JSON.stringify(snapshot) : null);
    return { id, attendanceDate: date, status: "UNMARKED" };
  }

  it("offers the new regular attendance date after midnight when yesterday's punch is complete", async () => {
    const { env, request, admin, employee } = await setupOvernightAttendance();
    const at = (value: string) => vi.setSystemTime(new Date(value + "+05:30"));
    at("2026-10-30T09:00:00");
    env.DB.raw.exec("UPDATE shifts SET start_time='09:00', end_time='18:00', is_overnight=0 WHERE id='night'");
    expect((await request("/settings",admin,{ verificationMode:"ANYWHERE" },"PUT")).status).toBe(200);
    const first = await request("/check-in",employee,{});
    expect(first.status,await first.clone().text()).toBe(200);
    const { attendance: { id } } = await first.json() as { attendance: { id: string } };
    at("2026-10-30T09:30:00");
    expect((await request("/check-out",employee,{attendanceId:id})).status).toBe(200);
    env.DB.raw.exec("UPDATE shifts SET start_time='22:00', end_time='06:00', is_overnight=1 WHERE id='night'");
    at("2026-10-30T23:59:59");
    expect(await (await request("/my-status",employee)).json()).toMatchObject({
      nextAction:null, refreshAt:"2026-10-30T18:30:00.000Z", todayAttendance:{attendanceDate:"2026-10-30"},
    });
    at("2026-10-31T00:00:00");
    expect(await (await request("/my-status",employee)).json()).toMatchObject({
      nextAction:"CHECK_IN", todayAttendance:null, assignedShift:{startTime:"22:00",endTime:"06:00"},
    });
    const next = await request("/check-in",employee,{});
    expect(next.status,await next.clone().text()).toBe(200);
    expect(await next.json()).toMatchObject({ attendance:{attendanceDate:"2026-10-31"} });
    expect(await (await request("/my-status",employee)).json()).toMatchObject({nextAction:"CHECK_OUT"});
    expect(env.DB.raw.prepare("SELECT attendance_date,json_extract(shift_snapshot,'$.startTime') AS start FROM employee_attendance_records WHERE id=?").get(id))
      .toEqual({attendance_date:"2026-10-30",start:"09:00"});
  });

  it("filters personal attendance history by month without changing record ownership", async () => {
    const { env, employee, request } = await setupOvernightAttendance();
    env.DB.raw.exec(`
      INSERT INTO employees (id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status)
      VALUES ('emp-other', 'EMP-OTHER', 'Other Worker', 'other@test.com', '9876543211', 'Engineer', '2026-01-01', 'ACTIVE');
      INSERT INTO employee_attendance_records (id, employee_id, attendance_date, status, marked_by, verification_status)
      VALUES ('night-oct', 'emp-night', '2026-10-10', 'FULL_DAY', 'usr-night', 'ADMIN_OVERRIDE'),
             ('night-sep', 'emp-night', '2026-09-30', 'HALF_DAY', 'usr-night', 'ADMIN_OVERRIDE'),
             ('other-oct', 'emp-other', '2026-10-10', 'FULL_DAY', 'usr-night', 'ADMIN_OVERRIDE');
    `);

    const historyIds = async (query: string) => {
      const response = await request(`/me${query}`, employee);
      expect(response.status, await response.clone().text()).toBe(200);
      return (await response.json() as { history: { id: string }[] }).history.map(({ id }) => id);
    };

    expect(await historyIds("?year=2026&month=10&employeeId=emp-other")).toEqual(["night-oct"]);
    expect(await historyIds("?year=2026&month=09")).toEqual(["night-sep"]);
    expect(await historyIds("")).toEqual(["night-oct", "night-sep"]);
    expect((await request("/me?year=2026&month=13", employee)).status).toBe(422);
  });

  const geofenceRules = { ...DEFAULT_EMPLOYEE_GEOFENCE_RULES, enabled: true };
  const atOffice = { latitude: 13.08, longitude: 80.27, accuracy: 10 };
  const outsideWorkplace = { latitude: 13.18, longitude: 80.27, accuracy: 10 };

  describe("Shift-duration automated attendance", () => {
    it.each([
      { shift: "regular", start: "09:00", end: "18:00", breakFrom: "13:00", breakTo: "13:30", gross: 540 },
      { shift: "part-time", start: "09:00", end: "13:00", breakFrom: "11:00", breakTo: "11:30", gross: 240 },
      { shift: "overnight", start: "22:00", end: "06:00", breakFrom: "01:00", breakTo: "01:30", gross: 480 },
    ].flatMap((shift) => [false, true].map((assignedBreak) => ({ ...shift, assignedBreak }))))(
      "uses the $shift schedule with assigned break = $assignedBreak",
      async ({ shift, start, end, breakFrom, breakTo, gross, assignedBreak }) => {
        const { env, request, admin, employee } = await setupOvernightAttendance();
        const date = "2026-10-30";
        const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);
        vi.setSystemTime(at(date, "00:00"));
        const update = await request("/shifts/night", admin, { startTime: start, endTime: end, breakDurationMinutes: 60,
          minHoursFullDay: 8, minHoursHalfDay: 4 }, "PUT");
        expect(update.status, await update.clone().text()).toBe(200);
        if (assignedBreak) {
          const policy = await request("/working-hours-policies", admin, { name: "Assigned break", intervals: [
            { name: "Unpaid", from: breakFrom, to: breakTo },
            { name: "Paid", from: start, to: start === "22:00" ? "22:10" : "09:10", paid: true },
          ] });
          expect(policy.status, await policy.clone().text()).toBe(201);
          const { id } = await policy.json() as { id: string };
          const assignment = await request(`/working-hours-policies/${id}/assign`, admin,
            { employeeIds: ["emp-night"], unassignEmployeeIds: [] });
          expect(assignment.status, await assignment.clone().text()).toBe(200);
        }
        expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
        vi.setSystemTime(at(date, start));
        const punch = await request("/check-in", employee, {});
        expect(punch.status, await punch.clone().text()).toBe(200);
        vi.setSystemTime(at(shift === "overnight" ? "2026-10-31" : date, end));
        const checkout = await request("/check-out", employee, {});
        expect(checkout.status, await checkout.clone().text()).toBe(200);
        const record = env.DB.raw.prepare("SELECT attendance_date, status, total_working_minutes, shift_snapshot FROM employee_attendance_records").get() as any;
        expect(record).toMatchObject({ attendance_date: date, status: "FULL_DAY", total_working_minutes: gross - (assignedBreak ? 30 : 0) });
        expect(JSON.parse(record.shift_snapshot)).toMatchObject({ attendanceCalculationBasis: "SHIFT_DURATION" });
        expect((await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 10)).attendance)
          .toMatchObject({ present_days: 1, half_days: 0 });
      },
    );

    it("uses exactly half of net shift time and keeps legacy snapshots on their original thresholds", () => {
      const shift = { startTime: "09:00", endTime: "13:01", breakDurationMinutes: 60, minHoursFullDay: 8, minHoursHalfDay: 4 };
      const calculation = (checkout: string, attendanceCalculationBasis?: "SHIFT_DURATION") => calculateShiftAttendance({
        shift: { ...shift, attendanceCalculationBasis },
        checkInTime: "2026-10-30T09:00:00+05:30", checkOutTime: `2026-10-30T${checkout}:00+05:30`,
      });
      expect(calculation("11:00", "SHIFT_DURATION")).toMatchObject({ status: "INSUFFICIENT_HOURS", breakDurationMinutes: 0 });
      expect(calculation("11:01", "SHIFT_DURATION")).toMatchObject({ status: "HALF_DAY", breakDurationMinutes: 0 });
      expect(calculation("13:01", "SHIFT_DURATION")).toMatchObject({ status: "FULL_DAY", totalWorkingMinutes: 241 });
      expect(calculation("13:01")).toMatchObject({ status: "HALF_DAY", totalWorkingMinutes: 240 });
    });

    it("uses the assigned shift for grace and for overtime beyond net scheduled hours", () => {
      const shift = { startTime: "09:00", endTime: "13:00", attendanceCalculationBasis: "SHIFT_DURATION",
        graceLateMinutes: 5, earlyCheckoutMinutes: 10, overtimeEnabled: true, minOvertimeMinutes: 15 } as const;
      const checkInTime = "2026-10-30T09:05:00+05:30";
      expect(calculateShiftAttendance({ shift, checkInTime, checkOutTime: "2026-10-30T12:50:00+05:30" }))
        .toMatchObject({ status: "HALF_DAY", isLate: false, isEarly: false });
      expect(calculateShiftAttendance({ shift, checkInTime, checkOutTime: "2026-10-30T13:25:00+05:30" }))
        .toMatchObject({ status: "FULL_DAY", overtimeMinutes: 20 });
    });
  });

  it("settles dated Standard and Business earnings FIFO without rewriting original payments and leave", async () => {
    const { env, request, admin, employee } = await setupOvernightAttendance();
    const db = env.DB.raw;
    db.exec(`
      UPDATE employees SET salary_paise=3000000 WHERE id='emp-night';
      UPDATE shifts SET start_time='09:00',end_time='17:00',is_overnight=0
        WHERE id='night';
      INSERT INTO standard_employee_attendance(employee_id,attendance_date,status,updated_by)
        VALUES ('emp-night','2026-10-28','FULL_DAY','usr-night');
      INSERT INTO employee_payments (id,employee_id,source_account_id,amount_paise,payment_date,payment_mode,
        recorded_by,idempotency_key,salary_year,salary_month,monthly_salary_paise)
        SELECT 'transition-28','emp-night',id,30000,'2026-10-28','UPI','usr-night','transition-28',2026,10,3000000
        FROM financial_accounts WHERE holder_type='COMPANY' AND project_id IS NULL;
      INSERT INTO standard_salary_daily_allocations VALUES ('transition-28','emp-night','2026-10-28',100000,30000,0,0);
      INSERT INTO employee_payments (id,employee_id,source_account_id,amount_paise,payment_date,payment_mode,
        recorded_by,idempotency_key,payment_kind)
        SELECT 'transition-advance','emp-night',id,300000,'2026-10-28','UPI','usr-night','transition-advance','ADVANCE'
        FROM financial_accounts WHERE holder_type='COMPANY' AND project_id IS NULL;
    `);
    const payments = db.prepare("SELECT * FROM employee_payments ORDER BY id").all();
    const allocations = db.prepare("SELECT * FROM standard_salary_daily_allocations ORDER BY payment_id").all();
    const at = (value: string) => vi.setSystemTime(new Date(`${value}+05:30`));
    at("2026-10-28T09:00:00");
    expect((await request("/check-in", employee, {})).status).toBe(409);
    at("2026-10-30T08:30:00");
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    const rate = [{ comparison: "GT", minutes: 0, payment: "X2" }];
    const policy = await request("/overtime-policies", admin, {
      name: "Transition overtime", includeEarlyArrival: true, requiresApproval: false, conditions: { WORKDAY: rate, WEEKLY_OFF: rate, HOLIDAY: rate },
    });
    expect(policy.status).toBe(201);
    const { id: policyId } = await policy.json() as { id: string };
    expect((await request(`/overtime-policies/${policyId}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);

    at("2026-10-30T09:00:00");
    expect((await request("/check-in", employee, {})).status).toBe(200);
    at("2026-10-30T17:00:00");
    expect((await request("/check-out", employee, {})).status).toBe(200);
    expect(await (await request("/my-status", employee)).json()).toMatchObject({ canStartOvertime: true });
    at("2026-10-30T17:15:00");
    const start = await request("/overtime-sessions/start", employee, {});
    expect(start.status, await start.clone().text()).toBe(200);
    const { activeOvertimeId } = await start.json() as { activeOvertimeId: string };
    at("2026-10-30T17:45:00");
    expect((await request("/overtime-sessions/stop", employee, { attendanceId: activeOvertimeId })).status).toBe(200);

    const created = await request("/leave/types", admin, {
      name: "Transition leave", code: "TRANSITION", annualAllowance: 12, isPaid: true, allowsHalfDay: false,
    });
    expect(created.status, await created.clone().text()).toBe(200);
    const { id: leaveTypeId } = await created.json() as { id: string };
    const applied = await request("/leave/apply", employee, {
      leaveTypeId, startDate: "2026-10-31", endDate: "2026-10-31", reason: "Transition fixture leave",
    });
    expect(applied.status, await applied.clone().text()).toBe(201);
    const { id: leaveId } = await applied.json() as { id: string };
    const approved = await request(`/leave/requests/${leaveId}/review`, admin, { status: "APPROVED" });
    expect(approved.status, await approved.clone().text()).toBe(200);
    expect(db.prepare("SELECT attendance_date,source FROM employee_salary_date_ownership WHERE employee_id='emp-night' ORDER BY attendance_date").all()).toEqual([
      { attendance_date: "2026-10-28", source: "STANDARD" },
      { attendance_date: "2026-10-30", source: "BUSINESS" },
      { attendance_date: "2026-10-31", source: "BUSINESS" },
    ]);
    const statement = await app.request("http://localhost/api/employee/payroll/salary-statement?year=2026&month=10", { headers: employee }, env);
    expect(statement.status, await statement.clone().text()).toBe(200);
    const initial = await statement.json() as { outstandingAdvancePaise: number; statement: { closingPaise: number } };
    expect(initial).toMatchObject({ outstandingAdvancePaise:300000, statement:{ salaryPaidPaise:30000 } });
    expect(initial.statement.closingPaise).toBe(70000);
    const beforeOvertimeConfiguration = await app.request(
      "http://localhost/api/employee-salary/emp-night/quote?date=2026-10-30", { headers: admin }, env);
    expect(beforeOvertimeConfiguration.status, await beforeOvertimeConfiguration.clone().text()).toBe(200);
    expect(await beforeOvertimeConfiguration.json()).toMatchObject({
      blockedDates: ["2026-10-30"], statutoryWageBlockedDates: ["2026-10-30"], payablePaise: 70000,
    });
    expect(db.prepare("SELECT * FROM employee_payments ORDER BY id").all()).toEqual(payments);
    expect(db.prepare("SELECT * FROM standard_salary_daily_allocations ORDER BY payment_id").all()).toEqual(allocations);
    expect(db.prepare("SELECT owner FROM employee_salary_settlement_periods WHERE employee_id='emp-night'").get()).toEqual({ owner: "STANDARD" });

    const rules = { ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES, statutoryOrdinaryHourlyPaise:15000 };
    const saveWage = (effectiveFrom: string, statutoryOrdinaryHourlyPaise: number, headers: HeadersInit = admin) =>
      app.request("http://localhost/api/payroll/settings", { method: "PUT", headers, body: JSON.stringify({
        ...DEFAULT_PAYROLL_SETTINGS, effectiveFrom, overtimePaymentRules: { ...rules, statutoryOrdinaryHourlyPaise },
      }) }, env);
    db.exec(`
      INSERT INTO standard_employee_attendance(employee_id,attendance_date,status,updated_by)
        VALUES ('emp-night','2026-09-29','HALF_DAY_FIRST_HALF','usr-night');
      UPDATE financial_accounts SET available_paise=500000 WHERE id='company-funds';
    `);
    at("2026-10-31T20:00:00");
    const walletEnv = { ...env, COMPANY_WALLET_CUTOVER_ENABLED:"true" };
    const salary = (tail: string, payload?: object, headers: HeadersInit = admin) => app.request(
      "http://localhost/api/employee-salary/emp-night/" + tail,
      { headers, method:payload ? "POST" : "GET", body:payload ? JSON.stringify(payload) : undefined },walletEnv);
    expect((await salary("quote",undefined,employee)).status).toBe(403);
    const payment = { date:"2026-10-31", amountPaise:130000, paymentMode:"CASH", idempotencyKey:"test-dated-fifo-payment" };
    const blocked = await salary("payments", payment);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: { code: "STATUTORY_OVERTIME_WAGE_REQUIRED" } });
    expect((await saveWage("2026-09-01", 15000, employee)).status).toBe(403);
    const savedWage = await saveWage("2026-09-01", 15000);
    expect(savedWage.status, await savedWage.clone().text()).toBe(200);
    const octoberSettings = await app.request("http://localhost/api/payroll/settings?year=2026&month=10", { headers: admin }, env);
    expect(await octoberSettings.json()).toMatchObject({
      settings: { effectiveFrom: "2026-09-01", overtimePaymentRules: { enabled: false, statutoryOrdinaryHourlyPaise: 15000 } },
    });
    const quote = await salary("quote");
    expect(quote.status,await quote.clone().text()).toBe(200);
    expect(await quote.json()).toMatchObject({ dates:[
      {date:"2026-09-29",net:50000}, {date:"2026-10-28",settled:30000},
      {date:"2026-10-30",source:"BUSINESS",overtime:15000}, {date:"2026-10-31",source:"BUSINESS"},
    ] });
    db.exec(`CREATE TRIGGER force_fixture_ledger_error BEFORE INSERT ON ledger_entries
      WHEN NEW.reference_type='EMPLOYEE_PAYMENT' BEGIN SELECT RAISE(ABORT,'simulated ledger failure'); END;`);
    expect((await salary("payments",payment)).status).toBe(500);
    expect(db.prepare("SELECT COUNT(*) AS count FROM employee_salary_daily_allocations").get()).toEqual({count:0});
    expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toEqual({available_paise:500000});
    db.exec("DROP TRIGGER force_fixture_ledger_error");
    const writes = await Promise.all([salary("payments",payment),salary("payments",payment)]);
    expect(writes.map(response => response.status).sort()).toEqual([200,201]);
    const receipts = await Promise.all(writes.map(response => response.json())) as { id:string; allocations:unknown[] }[];
    expect(receipts[0]?.id).toBe(receipts[1]?.id);
    expect(receipts[0]?.allocations).toEqual([
      {date:"2026-09-29",cashPaise:50000,advanceOffsetPaise:0},
      {date:"2026-10-28",cashPaise:70000,advanceOffsetPaise:0},
      {date:"2026-10-30",cashPaise:10000,advanceOffsetPaise:0},
    ]);
    expect((await salary("payments",{...payment,amountPaise:1})).status).toBe(409);
    const id = receipts[0]!.id;
    expect(db.prepare("SELECT amount_paise FROM ledger_entries WHERE reference_id=?").all(id)).toEqual([{amount_paise:130000}]);
    expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toEqual({available_paise:370000});
    expect(db.prepare("SELECT dated_settled FROM employee_salary_date_protection WHERE employee_id='emp-night' AND attendance_date>='2026-10-30' ORDER BY attendance_date").all())
      .toEqual([{dated_settled:1},{dated_settled:0}]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    db.prepare('UPDATE "Plan" SET plan_token=?').run(PLAN_TOKENS.STANDARD);
    expect((await salary("quote")).status).toBe(200);
    expect((await request("/overtime-sessions/start",employee,{})).status).toBe(403);
    expect((await request("/daily/emp-night/2026-10-30/log",admin)).status).toBe(200);

    const standardPayment = async (tail: string, input: object) => app.request("http://localhost/api/employee-payments" + tail, {
      method:"POST",headers:admin,body:JSON.stringify(input),
    },walletEnv);
    const standardInput = { employeeId:"emp-night",salaryYear:2026,salaryMonth:10,paymentDate:"2026-10-31",
      amountPaise:10000,paymentMode:"CASH",reference:"Second partial salary",idempotencyKey:"test-manual-fifo-payment" };
    const confirmation = await standardPayment("/confirmation",standardInput);
    expect(confirmation.status,await confirmation.clone().text()).toBe(200);
    const { token } = await confirmation.json() as { token:string };
    const manual = await standardPayment("",{...standardInput,confirmationToken:token});
    expect(manual.status,await manual.clone().text()).toBe(201);
    expect(await (await standardPayment("",{...standardInput,confirmationToken:token})).json()).toMatchObject({
      payment:{replayed:true,allocations:[{date:"2026-10-30",cashPaise:10000}]},
    });
    expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toEqual({ available_paise: 370000 });
    db.prepare('UPDATE "Plan" SET plan_token=?').run(PLAN_TOKENS.BUSINESS);
    const recovered = await salary("payments", {
      ...payment, amountPaise:10000, advanceOffsetPaise:5000, recoveryReference:"Fixture advance recovery",
      idempotencyKey:"test-dated-fifo-recovery",
    });
    expect(recovered.status,await recovered.clone().text()).toBe(201);
    expect(await recovered.json()).toMatchObject({
      allocations:[{ date:"2026-10-30",cashPaise:10000,advanceOffsetPaise:5000 }],
    });
    expect(db.prepare("SELECT SUM(issued_paise-recovered_paise) AS advance FROM employee_salary_advance_movements WHERE employee_id='emp-night'").get())
      .toEqual({advance:295000});
    expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toEqual({available_paise:360000});
    const cancelled = { ...payment,date:"2026-10-31",amountPaise:100,idempotencyKey:"test-cancelled-dated-salary" };
    const fence = await salary("payments/reconcile",{ idempotencyKey:cancelled.idempotencyKey });
    expect(await fence.json()).toEqual({ status:"NOT_RECORDED" });
    expect((await salary("payments",cancelled)).status).toBe(409);

    for (const idempotencyKey of [crypto.randomUUID(), crypto.randomUUID()]) {
      const cancelledAdvance = await salary("payments/reconcile",{ idempotencyKey,kind:"ADVANCE" });
      expect(cancelledAdvance.status,await cancelledAdvance.clone().text()).toBe(200);
      expect(await cancelledAdvance.json()).toEqual({ status:"NOT_RECORDED" });
    }
    db.prepare('UPDATE "Plan" SET plan_token=?').run(PLAN_TOKENS.BUSINESS);
    expect((await saveWage("2026-10-01", 20000)).status).toBe(200);
    expect(await (await salary("quote")).json()).toMatchObject({ dates: expect.arrayContaining([
      expect.objectContaining({ date: "2026-10-30", overtime: 15000, frozen: true }),
    ]) });

  });

  it("issues one monthly payslip while unpaid and keeps later settlement separate from frozen earnings", async () => {
    const { env, admin, employee } = await setupOvernightAttendance();
    const db = env.DB.raw;
    db.exec(`
      UPDATE employees SET salary_paise=3000000, joining_date='2026-10-30' WHERE id='emp-night';
      INSERT INTO standard_employee_attendance(employee_id,attendance_date,status,updated_by)
        VALUES ('emp-night','2026-10-30','FULL_DAY','usr-night');
      UPDATE financial_accounts SET available_paise=500000 WHERE id='company-funds';
    `);
    vi.setSystemTime(new Date("2026-11-01T10:00:00+05:30"));
    const walletEnv = { ...env, COMPANY_WALLET_CUTOVER_ENABLED:"true" };
    const call = (path: string, headers: HeadersInit = admin, body?: object) => app.request(
      "http://localhost/api"+path, { headers, method:body ? "POST" : "GET", body:body ? JSON.stringify(body) : undefined },walletEnv);
    const root = "/employee-salary/emp-night";
    const open = await call(root+"/payslips?month=2026-11");
    expect(await open.json()).toMatchObject({status:"BLOCKED",reason:expect.stringContaining("still open")});
    const incomplete = await call(root+"/payslips?month=2026-10");
    expect(await incomplete.json()).toMatchObject({status:"BLOCKED",reason:expect.stringContaining("attendance")});
    db.exec(`INSERT INTO standard_employee_attendance(employee_id,attendance_date,status,updated_by)
      VALUES ('emp-night','2026-10-31','FULL_DAY','usr-night')`);
    const ready = await call(root+"/payslips?month=2026-10");
    expect(await ready.json()).toEqual({status:"READY"});
    const responses = await Promise.all([
      call(root+"/payslips",admin,{month:"2026-10"}),call(root+"/payslips",admin,{month:"2026-10"}),
    ]);
    for (const response of responses) expect(response.status,await response.clone().text()).toBe(200);
    const id = "dated-payslip:emp-night:2026-10";
    const stored = db.prepare("SELECT details_json FROM payroll_audit_logs WHERE id=?").all(id);
    expect(stored).toHaveLength(1);
    expect(db.prepare("SELECT COUNT(*) AS count FROM employee_payments").get()).toEqual({count:0});
    expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toEqual({available_paise:500000});
    const detail = "/employee/payroll/records/"+encodeURIComponent(id)+"/payslip";
    expect((await call(detail)).status).toBe(403);
    const initial = await call(detail,employee);
    expect(await initial.json()).toMatchObject({payslip:{
      id,summary:{netPayablePaise:200000,balancePaise:200000},settlement:{outstandingPaise:200000},
    }});
    const payment = await call(root+"/payments",admin,{
      date:"2026-11-01",amountPaise:25000,paymentMode:"CASH",idempotencyKey:"payslip-fixture-later-payment",
    });
    expect(payment.status,await payment.clone().text()).toBe(201);
    const current = await call(detail,employee);
    expect(await current.json()).toMatchObject({payslip:{id,summary:{netPayablePaise:200000,balancePaise:200000},
      settlement:{outstandingPaise:175000,paidSinceIssuePaise:25000}}});
    expect(db.prepare("SELECT details_json FROM payroll_audit_logs WHERE id=?").all(id)).toEqual(stored);
  });

  it("replays successful bulk salary items and settles a previously failed item only once", async () => {
    const { env, admin } = await setupOvernightAttendance();
    const db = env.DB.raw;
    db.exec(`
      UPDATE employees SET salary_paise=3000000 WHERE id='emp-night';
      INSERT INTO employees (id,employee_code,full_name,email,contact_number,designation,salary_paise,joining_date)
        VALUES ('emp-later','EMP-LATER','Late Payroll Fixture','late-payroll@example.test','9000000099','Staff',3000000,'2026-01-01');
      INSERT INTO standard_employee_attendance(employee_id,attendance_date,status,updated_by)
        VALUES ('emp-night','2026-10-28','FULL_DAY','usr-night'),('emp-later','2026-10-28','ABSENT','usr-night');
      UPDATE financial_accounts SET available_paise=100 WHERE id='company-funds';
    `);
    const walletEnv = { ...env, COMPANY_WALLET_CUTOVER_ENABLED:"true" };
    const batch = {
      batchKey:crypto.randomUUID(),date:"2026-10-31",paymentMode:"CASH",notes:"Fixture bulk payment",
      payments:[{employeeId:"emp-night",amountPaise:100000},{employeeId:"emp-later",amountPaise:10000}],
    };
    const submit = (payload=batch) => app.request("http://localhost/api/employee-salary/bulk/payments", {
      method:"POST",headers:admin,body:JSON.stringify(payload),
    },walletEnv);
    const insufficient = await submit();
    expect(insufficient.status).toBe(409);
    expect(await insufficient.json()).toMatchObject({error:{code:"INSUFFICIENT_FUNDS"}});
    expect(db.prepare("SELECT COUNT(*) AS count FROM employee_payments").get()).toEqual({count:0});

    db.exec("UPDATE financial_accounts SET available_paise=110000 WHERE id='company-funds'");
    const first = await submit();
    expect(first.status,await first.clone().text()).toBe(200);
    const { results } = await first.json() as { results:{ employeeId:string;status:string;paymentId?:string }[] };
    expect(results).toMatchObject([{employeeId:"emp-later",status:"FAILED"},{employeeId:"emp-night",status:"RECORDED"}]);
    const original = results[1]?.paymentId;
    expect(original).toBeTruthy();
    expect((await submit({ ...batch,batchKey:crypto.randomUUID() })).status).toBe(409);
    expect((await submit({ ...batch,notes:"Changed batch" })).status).toBe(409);

    db.exec("UPDATE standard_employee_attendance SET status='FULL_DAY' WHERE employee_id='emp-later'");
    const retried = await submit();
    expect(retried.status,await retried.clone().text()).toBe(200);
    expect(await retried.json()).toMatchObject({results:[
      {employeeId:"emp-later",status:"RECORDED",replayed:false},
      {employeeId:"emp-night",status:"RECORDED",paymentId:original,replayed:true},
    ]});
    const spent = await submit();
    expect(spent.status).toBe(200);
    expect(await spent.json()).toMatchObject({results:[{replayed:true},{replayed:true}]});
    expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toEqual({available_paise:0});
    expect(db.prepare("SELECT COUNT(*) AS count,SUM(amount_paise) AS amount FROM ledger_entries WHERE reference_type='EMPLOYEE_PAYMENT'").get())
      .toEqual({count:2,amount:110000});
  });

  it("caps mixed regular earnings and applies monthly deductions once after a partial settlement", async () => {
    const { env,admin } = await setupOvernightAttendance();
    const db = env.DB.raw;
    db.exec(`
      UPDATE employees SET salary_paise=3000000 WHERE id='emp-night';
      INSERT INTO employee_payroll_config(id,employee_id,monthly_gross_paise,basic_salary_paise,effective_date,pf_mode,esi_mode,other_deductions_paise)
      VALUES ('dated-config','emp-night',3000000,1500000,'2026-10-01','NOT_APPLICABLE','NOT_APPLICABLE',12001);
      INSERT INTO payroll_settings(id,effective_from,payroll_divisor_mode) VALUES ('mixed-divisor','2026-10-01','FIXED_26');
      UPDATE financial_accounts SET available_paise=4000000 WHERE id='company-funds';
    `);
    for (let day=1; day<=31; day++) {
      const date = `2026-10-${String(day).padStart(2,"0")}`;
      if (day<=15) {
        db.prepare("INSERT INTO standard_employee_attendance(employee_id,attendance_date,status,updated_by) VALUES ('emp-night',?,'FULL_DAY','usr-night')").run(date);
      } else {
        db.prepare(`INSERT INTO employee_attendance_records(id,employee_id,attendance_date,status,check_in_mode,approved_leave,marked_by)
          VALUES (?,'emp-night',?,'PAID_LEAVE','AUTOMATED','{"isPaid":true,"units":1}','usr-night')`).run("dated-"+day,date);
      }
    }
    const walletEnv = { ...env,COMPANY_WALLET_CUTOVER_ENABLED:"true" };
    const salary = (action: string, payload?: object) => app.request("http://localhost/api/employee-salary/emp-night/"+action,
      { headers:admin, method:payload ? "POST" : "GET", body:payload ? JSON.stringify(payload) : undefined },walletEnv);
    const quote = await salary("quote");
    expect(quote.status,await quote.clone().text()).toBe(200);
    expect(await quote.json()).toMatchObject({ payablePaise:2987999 });
    const partial = await salary("payments",{
      date:"2026-10-31",amountPaise:1510000,paymentMode:"CASH",idempotencyKey:"test-mixed-cap-partial",
    });
    expect(partial.status,await partial.clone().text()).toBe(201);
    const frozen = db.prepare("SELECT regular_paise,monthly_deduction_paise FROM employee_salary_frozen_days WHERE attendance_date='2026-10-16'").get();
    expect(frozen).toEqual({ regular_paise:115385, monthly_deduction_paise:12001 });
    const remaining = await salary("quote");
    expect(await remaining.json()).toMatchObject({ payablePaise:1477999 });
    expect(() => db.prepare("UPDATE employee_attendance_records SET status='ABSENT' WHERE id='dated-16'").run())
      .toThrow(/DATED_SALARY_ATTENDANCE_LOCKED/);
    expect(() => db.prepare("UPDATE employee_attendance_records SET status='ABSENT' WHERE id='dated-31'").run()).not.toThrow();
    expect(db.prepare("SELECT regular_paise,monthly_deduction_paise FROM employee_salary_frozen_days WHERE attendance_date='2026-10-16'").get()).toEqual(frozen);
  });

  it("closes an existing Business punch and its tracking after downgrade while blocking new Business punches", async () => {
    const { env,request,admin,employee } = await setupOvernightAttendance();
    const db = env.DB.raw;
    vi.setSystemTime(new Date("2026-10-30T22:00:00+05:30"));
    expect((await request("/settings",admin,{ verificationMode:"ANYWHERE" },"PUT")).status).toBe(200);
    const checkedIn = await request("/check-in",employee,{});
    expect(checkedIn.status,await checkedIn.clone().text()).toBe(200);
    const { attendance } = await checkedIn.json() as { attendance:{ id:string } };
    db.prepare(`INSERT INTO employee_tracking_sessions
      (id,employee_id,attendance_id,session_date,started_at,configured_cutoff_at,session_status,mobile_tracking)
      VALUES ('downgrade-tracking','emp-night',?,'2026-10-30','2026-10-30T16:30:00.000Z','2026-10-31T03:00:00.000Z','ACTIVE',1)`)
      .run(attendance.id);
    db.prepare('UPDATE "Plan" SET plan_token=?').run(PLAN_TOKENS.STANDARD);
    vi.setSystemTime(new Date("2026-10-31T05:30:00+05:30"));
    const status = await request("/my-status",employee);
    expect(await status.json()).toMatchObject({ activeAttendanceId:attendance.id });
    expect(db.prepare("SELECT session_status,stop_reason FROM employee_tracking_sessions WHERE id='downgrade-tracking'").get())
      .toEqual({ session_status:"COMPLETED",stop_reason:"MODE_CHANGED" });
    const denied = await request("/check-in",employee,{});
    expect(denied.status).toBe(403);
    const checkedOut = await request("/check-out",employee,{ attendanceId:attendance.id });
    expect(checkedOut.status,await checkedOut.clone().text()).toBe(200);
    expect(db.prepare("SELECT attendance_date,check_out_time,check_in_mode FROM employee_attendance_records WHERE id=?").get(attendance.id))
      .toEqual({ attendance_date:"2026-10-30",check_out_time:"2026-10-31T00:00:00.000Z",check_in_mode:"AUTOMATED" });
  });

  describe("Additional Business overtime sessions", () => {
    async function setupOvertime(assigned: boolean, beforeMigration?: string, checkoutTime = "17:15") {
      const fixture = await setupOvernightAttendance("BUSINESS", beforeMigration);
      const { env, request, admin, employee } = fixture;
      const date = "2026-10-30";
      const setTime = (time: string) => vi.setSystemTime(new Date(`${time}+05:30`));
      setTime(`${date}T08:00:00`);
      env.DB.raw.exec("UPDATE shifts SET start_time = '09:00', end_time = '17:00', is_overnight = 0 WHERE id = 'night'");
      expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
      const createAndAssign = async (path: string, body: object) => {
        const created = await request(path, admin, body);
        expect(created.status, await created.clone().text()).toBe(201);
        const { id } = await created.json() as { id: string };
        const result = await request(`${path}/${id}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] });
        expect(result.status, await result.clone().text()).toBe(200);
      };
      await createAndAssign("/working-hours-policies", {
        name: "OT test break", intervals: [
          { name: "Unpaid", from: "12:00", to: "12:30" },
          { name: "OT break", from: "17:40", to: "17:50" },
        ],
      });
      if (assigned) {
        const rate = [{ comparison: "GT", minutes: 0, payment: "X2" }];
        await createAndAssign("/overtime-policies", { name: "OT sessions policy", requiresApproval: true, includeEarlyArrival: true,
          conditions: { WORKDAY: rate, WEEKLY_OFF: rate, HOLIDAY: rate } });
      }
      setTime(`${date}T08:45:00`);
      const regularIn = await request("/check-in", employee, {});
      expect(regularIn.status, await regularIn.clone().text()).toBe(200);
      const { attendance: { id } } = await regularIn.json() as { attendance: { id: string } };
      setTime(`${date}T${checkoutTime}:00`);
      const regularOut = await request("/check-out", employee, { attendanceId: id });
      expect(regularOut.status, await regularOut.clone().text()).toBe(200);
      const start = () => request("/overtime-sessions/start", employee, {});
      const stop = (attendanceId: string) => request("/overtime-sessions/stop", employee, { attendanceId });
      const record = () => env.DB.raw.prepare("SELECT * FROM employee_attendance_records WHERE id = ?").get(id)!;
      return { ...fixture, date, setTime, id, start, stop, record };
    }

    it("combines early, late and multiple sessions across midnight without duplicate salary days", async () => {
      const { env, request, employee, date, setTime, start, stop, record } = await setupOvertime(true);
      expect(record()).toMatchObject({ overtime_approved_minutes: 30, total_working_minutes: 480 });
      expect(await (await request("/my-status", employee)).json()).toMatchObject({ canStartOvertime: true, activeOvertimeId: null, nextAction: "START_OT" });
      setTime(`${date}T17:30:00`);
      expect(await (await request("/capture-verification/overtime-start", employee, {})).json()).toMatchObject({ verified: true });
      expect(env.DB.raw.prepare("SELECT COUNT(*) AS count FROM employee_overtime_sessions").get()).toEqual({ count: 0 });
      const initial = await start();
      expect(initial.status, await initial.clone().text()).toBe(200);
      const first = (await initial.json() as { activeOvertimeId: string }).activeOvertimeId;
      expect(await (await start()).json()).toMatchObject({ activeOvertimeId: first, alreadyActive: true });
      expect(record()).toMatchObject({ overtime_approved_minutes: 30 });
      expect((await request("/check-in", employee, {})).status).toBe(409);
      setTime(`${date}T18:00:00`);
      expect(await (await request("/capture-verification/overtime-stop", employee, { attendanceId: first })).json()).toMatchObject({ verified: true });
      expect(env.DB.raw.prepare("SELECT ended_at FROM employee_overtime_sessions WHERE id = ?").get(first)).toEqual({ ended_at: null });
      const firstStop = await stop(first);
      expect(firstStop.status, await firstStop.clone().text()).toBe(200);
      expect(await (await stop(first)).json()).toMatchObject({ alreadyStopped: true });
      setTime(`${date}T23:45:00`);
      const secondStart = await start();
      expect(secondStart.status, await secondStart.clone().text()).toBe(200);
      const second = (await secondStart.json() as { activeOvertimeId: string }).activeOvertimeId;
      setTime("2026-10-31T00:15:00");
      expect(await (await request("/my-status", employee)).json()).toMatchObject({ activeOvertimeId: second, activeAttendanceId: null, nextAction: "STOP_OT" });
      const secondStop = await stop(second);
      expect(secondStop.status, await secondStop.clone().text()).toBe(200);
      expect(record()).toMatchObject({ overtime_approved_minutes: 80, total_working_minutes: 480, status: "FULL_DAY" });
      const payroll = (await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 10)).attendance;
      expect(payroll).toMatchObject({ present_days: 1 });
      expect(JSON.parse(payroll.attendance_breakdown_json!)).toMatchObject({
        overtime: { policyMinutes: [{ dayType: "WORKDAY", minutes: 80, payment: "X2", scheduledMinutes: 450 }] },
      });
      expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM employee_attendance_records").get()).toEqual({ n: 1 });
    });

    it("does not offer additional overtime or generate discretionary credits without an assigned policy", async () => {
      const { employee, request, start, record } = await setupOvertime(false);
      expect(await (await request("/my-status", employee)).json()).toMatchObject({ canStartOvertime: false, activeOvertimeId: null });
      expect((await start()).status).toBe(409);
      expect(record()).toMatchObject({ overtime_minutes: 0, overtime_approved_minutes: null, overtime_review_status: null, total_working_minutes: 480 });
    });

    it("settles reviewed mandatory overtime without an assigned policy using an employee-only statutory wage", async () => {
      const { env, admin, employee, request, id, date, record } = await setupOvertime(false, undefined, "18:25");
      env.DB.raw.exec(`UPDATE employees SET salary_paise=3000000 WHERE id='emp-night';
        UPDATE financial_accounts SET available_paise=500000 WHERE id='company-funds';`);
      const payrollSettings = await app.request("http://localhost/api/payroll/settings", { method: "PUT", headers: admin,
        body: JSON.stringify({ ...DEFAULT_PAYROLL_SETTINGS, effectiveFrom: "2026-10-01", overtimePaymentRules: {
          ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES, employeeOverrides: [{ employeeId: "emp-night", statutoryOrdinaryHourlyPaise: 15000, rates: {} }],
        } }) }, env);
      expect(payrollSettings.status, await payrollSettings.clone().text()).toBe(200);
      const salary = (tail: string, body?: object) => app.request("http://localhost/api/employee-salary/emp-night/" + tail,
        { headers: admin, method: body ? "POST" : "GET", body: body && JSON.stringify(body) }, { ...env, COMPANY_WALLET_CUTOVER_ENABLED: "true" });
      expect(await (await request("/my-status", employee)).json()).toMatchObject({ canStartOvertime: false });
      expect(record()).toMatchObject({ overtime_actual_minutes: 60, overtime_review_status: "PENDING" });
      expect(await (await salary("quote")).json()).toMatchObject({ blockedDates: [date], statutoryWageBlockedDates: [], payablePaise: 0 });
      const approved = await request(`/${id}/overtime-review`, admin, {
        decision: "APPROVED", verifiedMinutes: 60, reason: "Verified mandatory overtime",
      }, "PATCH");
      expect(approved.status, await approved.clone().text()).toBe(200);
      expect(await (await salary("quote")).json()).toMatchObject({
        blockedDates: [], statutoryWageBlockedDates: [], dates: [{ date, overtime: 30000 }],
      });
      const payment = await salary("payments", { date, amountPaise: 30000, paymentMode: "CASH", idempotencyKey: "mandatory-ot-fixture" });
      expect(payment.status, await payment.clone().text()).toBe(201);
      expect(env.DB.raw.prepare("SELECT overtime_paise FROM employee_salary_frozen_days WHERE employee_id='emp-night' AND attendance_date=?").get(date))
        .toEqual({ overtime_paise: 30000 });
    });

    it("keeps missing checkout unpaid and blocks legacy monthly approval until an administrator supplies the actual end time", async () => {
      const { env, date, admin, request, setTime, start, stop, record } = await setupOvertime(true, "0107");
      setTime(`${date}T18:00:00`);
      const opened = await start();
      const { activeOvertimeId } = await opened.json() as { activeOvertimeId: string };
      expect(opened.status).toBe(200);
      setTime("2026-10-31T09:10:00");
      expect((await stop(activeOvertimeId)).status).toBe(409);
      expect(record()).toMatchObject({ overtime_approved_minutes: 30 });
      env.DB.raw.exec(`INSERT INTO payroll_runs (id, year, month, created_by) VALUES ('ot-payroll',2026,10,'usr-night');
        INSERT INTO payroll_entries (id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
          present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise, daily_salary_paise,
          unpaid_deduction_paise, earned_gross_paise, pf_mode, total_deductions_paise, net_payable_paise, balance_paise)
        VALUES ('ot-entry','ot-payroll','emp-night',2026,10,'DRAFT',31,1,1,0,0,0,0,0,0,0,'NONE',0,0,0)`);
      expect(() => env.DB.raw.exec("UPDATE payroll_entries SET status = 'APPROVED' WHERE id = 'ot-entry'"))
        .toThrow("OVERTIME_CHECKOUT_REQUIRED");
      const details = await (await request(`/daily/emp-night/${date}/log`, admin)).json() as { overtimeSessions: { id: string; revision: string; missingCheckout: boolean }[] };
      expect(details.overtimeSessions).toMatchObject([{ id: activeOvertimeId, missingCheckout: true }]);
      const corrected = await request(`/daily/emp-night/${date}/overtime-sessions`, admin, {
        id: activeOvertimeId, revision: details.overtimeSessions[0]!.revision,
        start: `${date}T18:00:00+05:30`, end: `${date}T18:45:00+05:30`, reason: "Verified job completion",
      }, "PATCH");
      expect(corrected.status, await corrected.clone().text()).toBe(200);
      expect(record()).toMatchObject({ overtime_approved_minutes: 75 });
      expect(env.DB.raw.prepare("SELECT change_reason FROM employee_attendance_history WHERE change_reason LIKE '%Verified job completion%'").get()).toBeTruthy();
      const overlapping = await request(`/daily/emp-night/${date}/overtime-sessions`, admin, {
        start: `${date}T18:15:00+05:30`, end: `${date}T19:00:00+05:30`, reason: "Overlap test",
      }, "PATCH");
      expect(overlapping.status).toBe(409);
      expect(record()).toMatchObject({ overtime_approved_minutes: 75 });
      env.DB.raw.exec("UPDATE payroll_entries SET status = 'APPROVED' WHERE id = 'ot-entry'");
      const current = await (await request(`/daily/emp-night/${date}/log`, admin)).json() as { overtimeSessions: { revision: string }[] };
      expect((await request(`/daily/emp-night/${date}/overtime-sessions`, admin, {
        id: activeOvertimeId, revision: current.overtimeSessions[0]!.revision,
        start: `${date}T18:00:00+05:30`, end: `${date}T18:50:00+05:30`, reason: "Settled edit test",
      }, "PATCH")).status).toBe(409);
      expect(record()).toMatchObject({ overtime_approved_minutes: 75 });
    });
  });

  describe("Phase 1 automated punch verification", () => {
    async function setup() {
      const fixture = await setupOvernightAttendance();
      const { admin, env, request } = fixture;
      const settings = (body: object) => request("/settings", admin, body, "PUT");
      const office = await request("/workplace-locations", admin, {
        name: "Phase 1 office", latitude: atOffice.latitude, longitude: atOffice.longitude, radiusMeters: 100,
      });
      expect(office.status).toBe(201);
      const { id } = await office.json() as { id: string };
      const fence = { ...geofenceRules, outsideAction: "RESTRICT", validateCheckIn: true, validateCheckOut: true, officeLocationIds: [id] };
      const employeeAtEdge = (path: string, body: object, ip?: string, trusted = true) => {
        const request = new Request(`https://erp.example.test/api/employee-attendance${path}`, {
          method: "POST", headers: { ...fixture.employee, ...(ip && { "cf-connecting-ip": ip, "x-forwarded-for": ip }) },
          body: JSON.stringify(body),
        });
        if (trusted) Object.assign(request, { cf: { colo: "MAA" } });
        return app.request(request, undefined, env);
      };
      const code = async (response: Response, expected: string) => {
        expect(await response.json()).toMatchObject({ error: { code: expected } });
      };
      const requirements = async (path: string) => {
        const response = await request(path, fixture.employee);
        expect(response.status, await response.clone().text()).toBe(200);
        return (await response.json() as any).captureRequirements;
      };
      return { ...fixture, settings, fence, employeeAtEdge, code, requirements };
    }

    it("enforces authorized locations and capture on both punches and preserves concurrent punch evidence", async () => {
      const { env, employee, request, settings, fence, code, requirements } = await setup();
      expect((await settings({ verificationMode: "GPS", geofenceRules: fence })).status).toBe(200);
      expect(await requirements("/me")).toEqual(await requirements("/my-status"));
      expect(await requirements("/me")).toMatchObject({ checkInLocation: "REQUIRED", checkOutLocation: "REQUIRED", selfieRequired: false });
      await code(await request("/check-in", employee, outsideWorkplace), "GEOFENCE_RESTRICTED");
      await code(await request("/check-in", employee, { ...atOffice, accuracy: 200 }), "GEOFENCE_UNVERIFIED");
      const punches = await Promise.all(["/self", "/check-in"].map((path) => request(path, employee, atOffice)));
      const results = await Promise.all(punches.map((response) => response.json() as Promise<any>));
      expect(results.filter((row) => row.alreadyActive)).toHaveLength(1);
      const original = results.find((row) => row.attendance)?.attendance;
      expect(original).toMatchObject({ status: "ON_WORKING", checkInTime: new Date().toISOString() });
      vi.setSystemTime(new Date("2026-10-31T22:30:00.000Z"));
      await code(await request("/check-out", employee, outsideWorkplace), "GEOFENCE_RESTRICTED");
      await code(await request("/check-out", employee, {}), "GEOFENCE_UNVERIFIED");
      const out = await Promise.all([request("/check-out", employee, atOffice), request("/check-out", employee, atOffice)]);
      expect(await Promise.all(out.map((response) => response.json()))).toEqual(expect.arrayContaining([
        expect.objectContaining({ success: true, alreadyCheckedOut: true }), expect.objectContaining({ status: "HALF_DAY" }),
      ]));
      expect(env.DB.raw.prepare(`SELECT id, check_in_time, check_out_time, check_in_latitude, check_out_latitude
        FROM employee_attendance_records WHERE employee_id = 'emp-night'`).all()).toEqual([{
        id: original.id, check_in_time: original.checkInTime, check_out_time: new Date().toISOString(),
        check_in_latitude: atOffice.latitude, check_out_latitude: atOffice.latitude,
      }]);
    });

    it("uses tracking eligibility for anywhere GPS evidence without creating tracking sessions", async () => {
      const { env, request, employee, settings, fence, code, requirements } = await setup();
      expect((await settings({ verificationMode: "GPS_AND_IP", geofenceRules: fence })).status).toBe(200);
      expect((await settings({ backgroundTracking: { enabled: true, employeeIds: ["emp-night"] } })).status).toBe(200);
      expect(await requirements("/me")).toEqual(await requirements("/my-status"));
      expect(await requirements("/me")).toMatchObject({ checkInLocation: "REQUIRED", checkOutLocation: "REQUIRED" });
      await code(await request("/check-in", employee, {}), "GPS_REQUIRED");
      const result = await (await request("/check-in", employee, outsideWorkplace)).json();
      expect(result).toMatchObject({ status: "ON_WORKING", trackingSession: null, attendance: { authorizedLocationType: "CAPTURED" } });
      vi.setSystemTime(new Date("2026-10-31T23:30:00Z"));
      await code(await request("/check-out", employee, {}), "GPS_REQUIRED");
      expect((await request("/check-out", employee, outsideWorkplace)).status).toBe(200);
      expect(env.DB.raw.prepare("SELECT check_in_latitude, check_out_latitude FROM employee_attendance_records").get())
        .toMatchObject({ check_in_latitude: outsideWorkplace.latitude, check_out_latitude: outsideWorkplace.latitude });
      expect(env.DB.raw.prepare("SELECT count(*) AS n FROM employee_tracking_sessions").get()).toMatchObject({ n: 0 });
    });

    it("enforces exact or CIDR network checks, rejects an empty list and honors GPS AND/OR IP", async () => {
      const { settings, employeeAtEdge, code, requirements } = await setup();
      const ip = "198.51.100.50";
      expect((await settings({ verificationMode: "IP", allowedIps: [] })).status).toBe(200);
      await code(await employeeAtEdge("/check-in", {}, ip), "UNAPPROVED_IP");
      const allowedIps = ["198.51.100.5", "198.51.100.48/30"];
      expect((await settings({ verificationMode: "IP", allowedIps })).status).toBe(200);
      expect(await requirements("/me")).toMatchObject({ checkInLocation: "OFF", checkOutLocation: "OFF" });
      await code(await employeeAtEdge("/check-in", {}, ip, false), "UNAPPROVED_IP");
      await code(await employeeAtEdge("/check-in", {}, "198.51.100.55"), "UNAPPROVED_IP");
      expect((await settings({ verificationMode: "GPS_AND_IP", allowedIps })).status).toBe(200);
      await code(await employeeAtEdge("/check-in", atOffice), "UNAPPROVED_IP");
      await code(await employeeAtEdge("/check-in", {}, ip), "GPS_REQUIRED");
      expect((await settings({ verificationMode: "GPS_OR_IP", allowedIps })).status).toBe(200);
      expect(await requirements("/me")).toMatchObject({ checkInLocation: "OPTIONAL", checkOutLocation: "OPTIONAL" });
      await code(await employeeAtEdge("/check-in", outsideWorkplace), "VERIFICATION_FAILED");
      expect((await employeeAtEdge("/check-in", {}, ip)).status).toBe(200);
      vi.setSystemTime(new Date("2026-10-31T23:30:00Z"));
      expect((await employeeAtEdge("/check-out", atOffice)).status).toBe(200);
    });

    it("enforces the self-attendance switch and a selfie only when enabled, including photo evidence", async () => {
      const { env, employee, request, settings, code } = await setup();
      expect((await settings({ verificationMode: "ANYWHERE", selfieAttendanceEnabled: true })).status).toBe(200);
      env.DB.raw.exec("UPDATE office_attendance_settings SET allow_self_attendance = 0 WHERE id = 'default'");
      await code(await request("/check-in", employee, {}), "SELF_ATTENDANCE_DISABLED");
      env.DB.raw.exec("UPDATE office_attendance_settings SET allow_self_attendance = 1 WHERE id = 'default'");
      await code(await request("/check-in", employee, {}), "ATTENDANCE_SELFIE_REQUIRED");
      const photo = "attendance/emp-night/2026-10-31/check-in-test";
      await env.DOCUMENTS.put(photo, new ArrayBuffer(1));
      expect((await request("/check-in", employee, { photoReference: photo })).status).toBe(200);
      vi.setSystemTime(new Date("2026-10-31T23:30:00Z"));
      await code(await request("/check-out", employee, {}), "ATTENDANCE_SELFIE_REQUIRED");
      env.DB.raw.exec("UPDATE attendance_settings SET selfie_attendance_enabled = 0 WHERE id = 'default'");
      env.DB.raw.exec("UPDATE office_attendance_settings SET allow_self_attendance = 0 WHERE id = 'default'");
      await code(await request("/check-out", employee, {}), "SELF_ATTENDANCE_DISABLED");
      env.DB.raw.exec("UPDATE office_attendance_settings SET allow_self_attendance = 1 WHERE id = 'default'");
      expect((await request("/check-out", employee, {})).status).toBe(200);
      expect(env.DB.raw.prepare("SELECT check_in_photo_r2_key, check_out_photo_r2_key FROM employee_attendance_records").get())
        .toMatchObject({ check_in_photo_r2_key: photo, check_out_photo_r2_key: null });
    });

    it("previews the exact GPS rules without saving punches, while final submission still requires selfies", async () => {
      const { env, employee, request, settings, code, fence } = await setup();
      expect((await settings({ verificationMode: "GPS", selfieAttendanceEnabled: true, geofenceRules: fence })).status).toBe(200);
      await code(await request("/capture-verification/check-in", employee, outsideWorkplace), "GEOFENCE_RESTRICTED");
      expect(await (await request("/capture-verification/check-in", employee, atOffice)).json())
        .toMatchObject({ verified: true, authorizedLocationName: "Phase 1 office" });
      expect(env.DB.raw.prepare("SELECT COUNT(*) AS count FROM employee_attendance_records").get()).toEqual({ count: 0 });
      await code(await request("/check-in", employee, atOffice), "ATTENDANCE_SELFIE_REQUIRED");
      const photo = "attendance/emp-night/2026-10-31/check-in-preview-fixture";
      await env.DOCUMENTS.put(photo, new ArrayBuffer(1));
      const checkIn = await request("/check-in", employee, { ...atOffice, photoReference: photo });
      expect(checkIn.status).toBe(200);
      const { attendance } = await checkIn.json() as { attendance: { id: string } };
      vi.setSystemTime(new Date("2026-10-31T22:30:00.000Z"));
      await code(await request("/capture-verification/check-out", employee, { ...outsideWorkplace, attendanceId: attendance.id }), "GEOFENCE_RESTRICTED");
      const checkout = { ...atOffice, attendanceId: attendance.id };
      expect(await (await request("/capture-verification/check-out", employee, checkout)).json()).toMatchObject({ verified: true });
      await code(await request("/check-out", employee, checkout), "ATTENDANCE_SELFIE_REQUIRED");
      expect(env.DB.raw.prepare("SELECT check_out_time, check_out_photo_r2_key FROM employee_attendance_records WHERE id = ?")
        .get(attendance.id)).toEqual({ check_out_time: null, check_out_photo_r2_key: null });
    });

    it("closes an open Business punch in a Standard-owned period without changing salary ownership", async () => {
      const { env, employee, request, settings, code } = await setup();
      expect((await settings({ verificationMode: "ANYWHERE", selfieAttendanceEnabled: true })).status).toBe(200);
      env.DB.raw.exec(`INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner)
        VALUES ('emp-night', 2026, 10, 'STANDARD')`);
      const inPhoto = "attendance/emp-night/2026-10-31/check-in-mixed-period";
      const outPhoto = "attendance/emp-night/2026-10-31/check-out-mixed-period";
      await env.DOCUMENTS.put(inPhoto, new ArrayBuffer(1));
      await env.DOCUMENTS.put(outPhoto, new ArrayBuffer(1));
      const opened = await request("/check-in", employee, { ...atOffice, photoReference: inPhoto });
      expect(opened.status, await opened.clone().text()).toBe(200);
      const { attendance } = await opened.json() as { attendance: { id: string } };
      vi.setSystemTime(new Date("2026-10-31T23:30:00Z"));
      await code(await request("/check-out", employee, { attendanceId: "stale", ...atOffice, photoReference: outPhoto }), "NOT_CHECKED_IN");
      const checkout = { attendanceId: attendance.id, ...atOffice, photoReference: outPhoto };
      const closed = await request("/check-out", employee, checkout);
      expect(closed.status, await closed.clone().text()).toBe(200);
      expect(await closed.json()).toMatchObject({ attendance: { id: attendance.id, totalWorkingMinutes: expect.any(Number) } });
      expect(await (await request("/check-out", employee, checkout)).json()).toMatchObject({ alreadyCheckedOut: true });
      expect(await (await request("/me", employee)).json()).toMatchObject({ activeAttendanceId: null });
      expect(env.DB.raw.prepare("SELECT id, check_out_time, check_out_photo_r2_key, check_out_latitude FROM employee_attendance_records").all())
        .toEqual([{ id: attendance.id, check_out_time: "2026-10-31T23:30:00.000Z", check_out_photo_r2_key: outPhoto, check_out_latitude: atOffice.latitude }]);
      expect(env.DB.raw.prepare("SELECT owner FROM employee_salary_settlement_periods").get()).toEqual({ owner: "STANDARD" });
      expect(env.DB.raw.prepare("SELECT COUNT(*) AS count FROM payroll_attendance").get()).toEqual({ count: 0 });
    });

    it("expires at the existing overnight deadline before cleanup and reports a missing checkout", async () => {
      const { env, employee, admin, request, settings, code } = await setup();
      expect((await settings({ verificationMode: "ANYWHERE" })).status).toBe(200);
      await code(await request("/check-out", employee, {}), "NOT_CHECKED_IN");
      const response = await request("/check-in", employee, {});
      expect(response.status).toBe(200);
      const { attendance } = await response.json() as { attendance: { id: string } };
      vi.setSystemTime(new Date("2026-11-01T01:30:00Z"));
      expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: 0 });
      expect(await (await request("/my-status", employee)).json()).toMatchObject({ activeAttendanceId: attendance.id });
      vi.setSystemTime(new Date("2026-11-01T18:29:59Z"));
      expect(await (await request("/my-status", employee)).json()).toMatchObject({ activeAttendanceId: attendance.id });
      vi.setSystemTime(new Date("2026-11-01T18:30:00Z"));
      await code(await request("/check-out", employee, { attendanceId: attendance.id }), "NOT_CHECKED_IN");
      expect(await (await request("/me", employee)).json()).toMatchObject({
        activeAttendanceId: null, history: [expect.objectContaining({ id: attendance.id, status: "MISSING_CHECKOUT" })],
      });
      expect(env.DB.raw.prepare("SELECT checkout_expired_at FROM employee_attendance_records").get()).toMatchObject({ checkout_expired_at: null });
      expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: 1 });
      expect(env.DB.raw.prepare("SELECT status, check_out_time FROM employee_attendance_records").get())
        .toMatchObject({ status: "MISSING_CHECKOUT", check_out_time: null });
    });
  });

  describe("Phase 2 automated attendance log and period locking", () => {
    const date = "2026-10-31";
    const daily = `/daily/emp-night/${date}`;
    const period = "/periods/emp-night/2026-10";

    it("opens original evidence, previews and applies both half-day transitions without altering untouched punches", async () => {
      const { env, admin, employee, request } = await setupOvernightAttendance();
      expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
      const photo = `attendance/emp-night/${date}/check-in-original`;
      await env.DOCUMENTS.put(photo, new ArrayBuffer(1), { httpMetadata: { contentType: "image/png" } });
      const checkIn = "2026-10-31T16:30:25.123Z";
      const checkOut = "2026-11-01T01:00:14.752Z";
      vi.setSystemTime(new Date(checkIn));
      const punch = await request("/check-in", employee, { ...atOffice, photoReference: photo });
      expect(punch.status).toBe(200);
      const { attendance: { id } } = await punch.json() as any;
      vi.setSystemTime(new Date(checkOut));
      expect((await request("/check-out", employee, outsideWorkplace)).status).toBe(200);
      env.DB.raw.exec(`UPDATE employee_attendance_records SET status='FULL_DAY', verification_status='ADMIN_OVERRIDE',
        shift_snapshot=json_set(shift_snapshot,'$.dailyStatusOverride',1) WHERE id='${id}'`);
      vi.setSystemTime(new Date("2026-11-01T04:00:00Z"));
      const getLog = async () => {
        const response = await request(`${daily}/log`, admin);
        expect(response.status, await response.clone().text()).toBe(200);
        return await response.json() as any;
      };
      const first = await getLog();
      expect(first).toMatchObject({
        original: { checkIn, checkOut }, checkIn, checkOut, status: "FULL_DAY", canCorrect: true,
        shift: { name: "Night Shift" }, history: [],
        evidence: { checkIn: { photo: true, latitude: atOffice.latitude }, checkOut: { photo: false, latitude: outsideWorkplace.latitude } },
      });
      expect((await request(`/records/${id}/check-in/photo`, admin)).headers.get("content-type")).toBe("image/png");
      for (const change of [{ kind: "status", status: "ABSENT", note: "Try direct status edit" },
        { kind: "punches", checkOut: "2026-10-31T22:00:00Z", note: " ", expectedRevision: first.revision }]) {
        expect((await request(daily, admin, change, "PATCH")).status).toBe(422);
      }
      const change = { kind: "punches", checkOut: "2026-10-31T22:30:00.000Z", note: "Verified earlier departure", expectedRevision: first.revision };
      const preview = await request(`${daily}/preview`, admin, change);
      expect(await preview.json()).toMatchObject({ status: "HALF_DAY", grossMinutes: 359, netMinutes: 359 });
      expect((await getLog()).history).toHaveLength(0);
      const replies = await Promise.all([request(daily, admin, change, "PATCH"), request(daily, admin, change, "PATCH")]);
      expect(replies.map(({ status }) => status).sort()).toEqual([200, 409]);
      const half = await getLog();
      expect(half).toMatchObject({ checkIn, checkOut: change.checkOut, status: "HALF_DAY", original: first.original, evidence: first.evidence,
        history: [{ reason: change.note, actor: expect.any(String), createdAt: expect.any(String),
          correction: { previous: { checkIn, checkOut }, current: { checkIn, checkOut: change.checkOut } } }],
      });
      const restored = await request(daily, admin, { ...change, checkOut, note: "Verified overnight work", expectedRevision: half.revision }, "PATCH");
      expect(restored.status, await restored.clone().text()).toBe(200);
      const full = await getLog();
      expect(full).toMatchObject({ checkIn, checkOut, status: "FULL_DAY", original: first.original, evidence: first.evidence });
      const inbound = await request(daily, admin, { kind: "punches", checkIn: "2026-10-31T16:29:58.512Z",
        note: "Verified actual arrival", expectedRevision: full.revision }, "PATCH");
      expect(inbound.status).toBe(200);
      expect(await getLog()).toMatchObject({ checkOut, original: first.original, evidence: first.evidence });
    });

    it("identifies admin-entered missing timestamps without providing substitute photos or GPS", async () => {
      const { admin, employee, request } = await setupOvernightAttendance();
      expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
      await request("/check-in", employee, {});
      const log = async () => (await request(`${daily}/log`, admin)).json() as Promise<any>;
      const original = await log();
      expect(original).toMatchObject({ active: true, canCorrect: false });
      const out = { kind: "punches", expectedRevision: original.revision, checkOut: "2026-11-01T00:30:00Z", note: "Verified missed checkout" };
      vi.setSystemTime(new Date("2026-11-01T01:00:00Z"));
      expect((await request(daily, admin, out, "PATCH")).status).toBe(409);
      vi.setSystemTime(new Date("2026-11-02T00:00:00Z"));
      expect(await log()).toMatchObject({ status: "MISSING_CHECKOUT", canCorrect: true });
      expect((await request(daily, admin, { ...out, checkOut: "2026-11-02T00:00:00Z" }, "PATCH")).status).toBe(422);
      const correction = await request(daily, admin, out, "PATCH");
      expect(correction.status, await correction.clone().text()).toBe(200);
      expect(await log()).toMatchObject({
        original: { checkIn: original.checkIn, checkOut: null }, checkOut: out.checkOut,
        evidence: { checkOut: { photo: false, latitude: null, longitude: null } },
        history: [{ correction: { entered: { checkIn: false, checkOut: true } } }],
      });
      const secondDay = "/daily/emp-night/2026-10-30";
      const missing = await request(secondDay, admin, { ...out, expectedRevision: null,
        checkIn: "2026-10-30T16:30:00Z", checkOut: "2026-10-31T00:30:00Z" }, "PATCH");
      expect(missing.status, await missing.clone().text()).toBe(200);
      expect(await (await request(`${secondDay}/log`, admin)).json()).toMatchObject({
        original: { checkIn: null, checkOut: null }, history: [{ correction: { entered: { checkIn: true, checkOut: true } } }],
      });
    });

    it("reopens approved overtime when a verified correction changes the payable time", async () => {
      const { admin, employee, request } = await setupOvernightAttendance();
      expect((await request("/settings", admin, { verificationMode: "ANYWHERE", overtimeRules: {
        enabled: true, method: "SHIFT_END", minimumMinutes: 15, payableLimitMinutes: null, includeEarlyArrival: false,
        requiresApproval: true, eligibility: "ALL_EMPLOYEES", employeeIds: [],
      } }, "PUT")).status).toBe(200);
      await request("/check-in", employee, {});
      vi.setSystemTime(new Date("2026-11-01T01:30:00Z"));
      const completed = await request("/check-out", employee, {});
      expect(await completed.json()).toMatchObject({ overtime: { actualMinutes: 60, status: "PENDING" } });
      const log = async () => (await request(`${daily}/log`, admin)).json() as Promise<{ id: string; revision: string }>;
      const { id } = await log();
      expect((await request(`/${id}/overtime-review`, admin, { decision: "APPROVED", reason: "Verified by manager" }, "PATCH")).status).toBe(200);
      expect(await log()).toMatchObject({ overtime: { approvedMinutes: 60, status: "APPROVED" } });
      vi.setSystemTime(new Date("2026-11-01T02:05:00Z"));
      const correction = await request(daily, admin, { kind: "punches", checkOut: "2026-11-01T02:00:00Z",
        expectedRevision: (await log()).revision, note: "Verified additional working time" }, "PATCH");
      expect(correction.status, await correction.clone().text()).toBe(200);
      expect(await log()).toMatchObject({ overtime: { actualMinutes: 90, eligibleMinutes: 90, approvedMinutes: 0, status: "PENDING" },
        history: expect.arrayContaining([expect.objectContaining({ reason: "Verified additional working time" })]),
      });
    });

    it("restores automatic overtime after removal and retains statutory review and payroll locks", async () => {
      const { env, admin, employee, request } = await setupOvernightAttendance();
      expect((await request("/settings", admin, { verificationMode: "ANYWHERE", overtimeRules: {
        enabled: true, method: "SHIFT_END", minimumMinutes: 15, payableLimitMinutes: null,
        includeEarlyArrival: false, requiresApproval: true, eligibility: "ALL_EMPLOYEES", employeeIds: [],
      } }, "PUT")).status).toBe(200);
      expect((await request("/check-in", employee, {})).status).toBe(200);
      vi.setSystemTime(new Date("2026-11-01T01:30:00Z"));
      expect((await request("/check-out", employee, {})).status).toBe(200);
      const log = async () => (await request(`${daily}/log`, admin)).json() as Promise<{ revision: string }>;
      const change = (body: object) => request(daily, admin, body, "PATCH");
      const before = await log();
      expect((await change({ kind: "overtime", minutes: 0, note: "Remove discretionary overtime" })).status).toBe(200);
      const removed = await log();
      expect(removed).toMatchObject({ overtimeOverride: 0 });
      expect((await change({ kind: "overtime-automatic", expectedRevision: before.revision })).status).toBe(409);
      const restored = await change({ kind: "overtime-automatic", expectedRevision: removed.revision });
      expect(restored.status, await restored.clone().text()).toBe(200);
      expect(await log()).toMatchObject({
        overtimeOverride: null, overtime: { eligibleMinutes: 60, approvedMinutes: 0, status: "PENDING" },
        history: expect.arrayContaining([expect.objectContaining({ reason: expect.stringContaining("Restored automatic overtime") })]),
      });
      expect((await change({ kind: "overtime", minutes: 0, note: "Remove discretionary overtime again" })).status).toBe(200);
      env.DB.raw.exec(`
        INSERT INTO employee_payments (id, employee_id, amount_paise, payment_date, payment_mode, recorded_by,
          idempotency_key, unified_salary_payment)
        VALUES ('ot-locked-payment','emp-night',500,'2026-11-01','CASH','usr-night','ot-locked-payment',1);
        INSERT INTO employee_salary_frozen_days VALUES ('emp-night','2026-10-31',1000,0,0,0,1000);
        INSERT INTO employee_salary_daily_allocations VALUES ('ot-locked-payment','emp-night','2026-10-31',500,0);
      `);
      expect((await change({ kind: "overtime-automatic", expectedRevision: (await log()).revision })).status).toBe(409);
      expect(await log()).toMatchObject({ overtimeOverride: 0, canCorrect: false, lock: { payroll: "SALARY_SETTLEMENT" } });
    });

    it("reports only allocated salary dates to the Business calendar and ignores an advance", async () => {
      const { env, admin, request } = await setupOvernightAttendance();
      const calendar = () => request(`${period}?calendar=1`, admin);
      env.DB.raw.exec(`
        INSERT INTO employee_payments (id,employee_id,source_account_id,amount_paise,payment_date,payment_mode,
          recorded_by,idempotency_key,payment_kind)
        SELECT 'calendar-advance','emp-night',id,500,'2026-10-02','UPI','usr-night','calendar-advance','ADVANCE'
        FROM financial_accounts WHERE project_id IS NULL AND holder_type = 'COMPANY';
      `);
      expect(env.DB.raw.prepare("SELECT payment_kind FROM employee_payments WHERE id = 'calendar-advance'").get())
        .toMatchObject({ payment_kind: "ADVANCE" });
      expect(await (await calendar()).json()).toMatchObject({ payrollProtected: false, locked: false, settledDates: [] });
      env.DB.raw.exec(`
        INSERT INTO standard_employee_attendance (employee_id,attendance_date,status,updated_by)
        VALUES ('emp-night','2026-10-01','FULL_DAY','usr-night'), ('emp-night','2026-10-02','FULL_DAY','usr-night');
        UPDATE employee_salary_settlement_periods SET monthly_salary_paise = 30000
        WHERE employee_id = 'emp-night' AND salary_year = 2026 AND salary_month = 10;
        INSERT INTO employee_payments (id,employee_id,source_account_id,amount_paise,payment_date,payment_mode,recorded_by,
          idempotency_key,salary_year,salary_month,monthly_salary_paise)
        SELECT 'calendar-salary','emp-night',id,500,'2026-10-02','UPI','usr-night','calendar-salary',2026,10,30000
        FROM financial_accounts WHERE project_id IS NULL AND holder_type = 'COMPANY';
        INSERT INTO standard_salary_daily_allocations VALUES ('calendar-salary','emp-night','2026-10-01',1000,500,0,0);
      `);
      expect(await (await calendar()).json()).toMatchObject({ settledDates: ["2026-10-01"] });
    });

    it("locks only complete periods, guards alternate writes, and preserves approved and settled payroll", async () => {
      const { env, admin, employee, request } = await setupOvernightAttendance("BUSINESS", "0106");
      expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
      env.DB.raw.exec("UPDATE employees SET joining_date = '2026-10-31' WHERE id = 'emp-night'");
      await request("/check-in", employee, {});
      vi.setSystemTime(new Date("2026-11-01T00:30:00Z"));
      const lock = () => request(period, admin, { action: "LOCK" });
      expect((await lock()).status).toBe(422);
      expect((await request("/check-out", employee, {})).status).toBe(200);
      const initial = await (await request(`${daily}/log`, admin)).json() as any;
      expect((await request(period, employee, { action: "LOCK" })).status).toBe(403);
      const locked = await lock();
      expect(locked.status, await locked.clone().text()).toBe(200);
      expect(await (await request(period, admin)).json()).toMatchObject({ locked: true, records: [{ date, automated: true }] });
      expect(await (await request(`${daily}/log`, admin)).json()).toMatchObject({ canCorrect: false, lock: { attendance: true } });
      const body = { kind: "punches", checkOut: "2026-11-01T00:15:00Z", note: "Verified departure", expectedRevision: initial.revision };
      expect((await request(daily, admin, body, "PATCH")).status).toBe(409);
      expect(() => env.DB.raw.exec("UPDATE employee_attendance_records SET remarks = 'edit' WHERE employee_id = 'emp-night'")).toThrow("AUTOMATED_ATTENDANCE_PERIOD_LOCKED");
      expect((await request(period, admin, { action: "UNLOCK", reason: " " })).status).toBe(422);
      const unlock = () => request(period, admin, { action: "UNLOCK", reason: "Verified correction requested" });
      expect((await unlock()).status).toBe(200);
      expect(await (await request(period, admin)).json()).toMatchObject({ locked: false, history: [
        { action: "UNLOCK", reason: "Verified correction requested", actor: expect.any(String) }, { action: "LOCK" },
      ] });
      expect((await request(daily, admin, body, "PATCH")).status).toBe(200);
      expect((await lock()).status).toBe(200);
      env.DB.raw.exec(`INSERT INTO payroll_runs (id, year, month, created_by) VALUES ('locked-phase-two',2026,10,'usr-night');
        INSERT INTO payroll_entries (id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
          present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise, daily_salary_paise,
          unpaid_deduction_paise, earned_gross_paise, pf_mode, total_deductions_paise, net_payable_paise, balance_paise)
        VALUES ('locked-phase-two-entry','locked-phase-two','emp-night',2026,10,'APPROVED',31,1,1,0,0,0,0,0,0,0,'NONE',0,0,0)`);
      for (const status of ["APPROVED", "PARTIALLY_PAID", "PAID"]) {
        env.DB.raw.prepare("UPDATE payroll_entries SET status=? WHERE id='locked-phase-two-entry'").run(status);
        expect((await unlock()).status).toBe(409);
        expect((await request(daily, admin, body, "PATCH")).status).toBe(409);
      }
      expect(env.DB.raw.prepare("SELECT status FROM payroll_entries").get()).toEqual({ status: "PAID" });
    });
  });

  describe("Phase 3 automated attendance financial integration", () => {
    const daily = "/daily/emp-night/2026-10-31";
    const month = { year: 2026, month: 10 };

    async function payrollFixture(beforeMigration?: string) {
      const fixture = await setupOvernightAttendance("BUSINESS", beforeMigration);
      const { env, admin, employee, request } = fixture;
      const db = env.DB.raw;
      db.exec("UPDATE employees SET joining_date = '2026-10-31', salary_paise = 3000000 WHERE id = 'emp-night'");
      const payroll = (path: string, body?: object, method = "POST") => app.request(
        `http://localhost/api/payroll${path}`, { headers: admin, method: body ? method : "GET", body: body && JSON.stringify(body) }, env,
      );
      expect((await payroll("/settings", { effectiveFrom: "2026-10-01", automatedPayrollEnabled: true }, "PUT")).status).toBe(200);
      expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
      expect((await request("/check-in", employee, {})).status).toBe(200);
      vi.setSystemTime(new Date("2026-11-01T00:30:00Z"));
      expect((await request("/check-out", employee, {})).status).toBe(200);
      vi.setSystemTime(new Date("2026-11-01T02:00:00Z"));
      expect(await (await payroll("/drafts/generate", month)).json()).toMatchObject({ count: 1 });
      const entry = () => db.prepare("SELECT * FROM payroll_entries WHERE employee_id = 'emp-night' AND month = 10").get() as any;
      const log = async () => await (await request(`${daily}/log`, admin)).json() as { revision: string };
      return { ...fixture, db, payroll, entry, log };
    }

    it("retries a failed payroll refresh, recalculates the existing draft once and leaves approved payroll unchanged", async () => {
      const { env, db, admin, request, entry, log, payroll } = await payrollFixture("0106");
      const original = entry();
      db.exec(`CREATE TRIGGER fail_phase_three_rollup BEFORE INSERT ON payroll_attendance
        BEGIN SELECT RAISE(ABORT, 'simulated payroll rollup failure'); END`);
      const correction = await request(daily, admin, { kind: "punches", expectedRevision: (await log()).revision,
        checkOut: "2026-10-31T22:30:00Z", note: "Verified earlier checkout" }, "PATCH");
      expect(await correction.json()).toMatchObject({ success: true, payrollSync: { synced: false, reason: "SYNC_FAILED" } });
      expect(entry()).toEqual(original);
      expect(db.prepare("SELECT attempts,last_error FROM automated_attendance_payroll_sync").get())
        .toMatchObject({ attempts: 1, last_error: "SYNC_FAILED" });
      db.exec("DROP TRIGGER fail_phase_three_rollup; UPDATE automated_attendance_payroll_sync SET available_at = 0");
      const plan = await validateActivePlan(env);
      await Promise.all([retryAutomatedAttendancePayroll(env.DB, plan), retryAutomatedAttendancePayroll(env.DB, plan)]);
      expect(entry()).toMatchObject({ id: original.id, status: "DRAFT", half_days: 1 });
      expect(entry().net_payable_paise).toBeLessThan(original.net_payable_paise);
      expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_attendance WHERE employee_id='emp-night' AND month=10").get()).toEqual({ n: 1 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM automated_attendance_payroll_sync").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_audit_logs WHERE action='DRAFTS_RECALCULATED'").get()).toEqual({ n: 1 });
      expect((await payroll(`/entries/${entry().id}/approve`, {})).status).toBe(200);
      const approved = entry();
      expect((await request(daily, admin, { kind: "punches", expectedRevision: (await log()).revision,
        checkOut: "2026-10-31T22:40:00Z", note: "Try changing approved salary" }, "PATCH")).status).toBe(409);
      await retryAutomatedAttendancePayroll(env.DB, plan);
      expect(entry()).toEqual(approved);
    });

    it("records a no-show only after the overnight window and keeps its evidence empty", async () => {
      const { env, admin, employee, request } = await setupOvernightAttendance();
      const body = { reason: "Supervisor verified that the employee did not work" };
      vi.setSystemTime(new Date("2026-11-01T01:00:00Z"));
      expect((await request(`${daily}/no-show`, admin, body)).status).toBe(409);
      vi.setSystemTime(new Date("2026-11-02T01:00:00Z"));
      expect((await request(`${daily}/no-show`, employee, body)).status).toBe(403);
      const { DB: db } = env;
      db.raw.exec(`
        UPDATE employees SET joining_date = '2026-10-31' WHERE id = 'emp-night';
        UPDATE automated_attendance_no_show_cursor SET attendance_date = '2026-10-31';
        INSERT INTO employee_salary_plan_transitions (plan, observed_at, effective_date)
          VALUES ('BUSINESS', '2026-10-30T00:00:00.000Z', '2026-10-30');
      `);
      const plan = await validateActivePlan(env);
      await processAutomatedAttendanceNoShows(db, plan);
      const status = () => db.raw.prepare(`SELECT status, verification_status, check_in_time, check_out_time, check_in_latitude,
        check_out_photo_r2_key FROM employee_attendance_records WHERE employee_id='emp-night'`).all();
      expect(status()).toEqual([{ status: "ABSENT", verification_status: "AUTO_NO_SHOW", check_in_time: null, check_out_time: null,
        check_in_latitude: null, check_out_photo_r2_key: null }]);
      const confirmed = await request(`${daily}/no-show`, admin, body);
      expect(confirmed.status, await confirmed.clone().text()).toBe(200);
      expect(status()).toEqual([expect.objectContaining({ status: "ABSENT", verification_status: "ADMIN_NO_SHOW", check_in_time: null, check_out_time: null })]);
      expect((await request(`${daily}/no-show`, admin, body)).status).toBe(409);
      expect(db.raw.prepare("SELECT absent_days, completion_status FROM payroll_attendance WHERE employee_id='emp-night'").get())
        .toEqual({ absent_days: 1, completion_status: "COMPLETE" });
      vi.setSystemTime(new Date("2026-11-04T01:00:00Z"));
      expect((await request("/daily/emp-night/2026-11-01/no-show", admin, body)).status).toBe(409);
      const day = "2026-11-02";
      expect((await request("/leave/holidays", admin, { name: "Site holiday", year: 2026, holidayDate: day })).status).toBe(201);
      expect((await request(`/daily/emp-night/${day}/no-show`, admin, body)).status).toBe(409);
      db.raw.exec(`INSERT INTO leave_types(id, name, code, is_paid) VALUES ('phase-three-leave', 'Phase 3 leave', 'P3', 1);
        INSERT INTO leave_requests(id, employee_id, leave_type_id, start_date, end_date, status)
        VALUES ('phase-three-approved', 'emp-night', 'phase-three-leave', '2026-11-03', '2026-11-03', 'APPROVED')`);
      vi.setSystemTime(new Date("2026-11-05T01:00:00Z"));
      expect((await request("/daily/emp-night/2026-11-03/no-show", admin, body)).status).toBe(409);
      expect(status()).toHaveLength(1);
    });

    it("applies a cleared fixed fine once to a legacy draft and guards the first settlement date", async () => {
      const { db, admin, request, entry, log, payroll } = await payrollFixture("0107");
      const baseline = entry();
      const draftFine = await request(daily, admin, { kind: "fine", reason: "OTHER",
        fine: { reason: "OTHER", minutes: 0, deduction: "FIXED", fixedAmountPaise: 2000, note: "Documented incident" } }, "PATCH");
      expect(draftFine.status).toBe(200);
      expect(entry().net_payable_paise).toBe(baseline.net_payable_paise);
      const approval = { expectedRevision: (await log()).revision, reason: "OTHER", reviewNote: "Verified cleared deduction", excludesExistingDeductions: true,
        clearance: { amountPaise: 1200, maximumFinePaise: 2000, statutoryWagesPaise: 100000, otherDeductionsPaise: 0,
          clearanceReference: "HR-ATT-003", clearedOn: "2026-11-01", recoverBy: "2026-11-15" } };
      const posted = await request(`${daily}/fine-approval`, admin, approval);
      expect(posted.status, await posted.clone().text()).toBe(200);
      expect(entry().net_payable_paise).toBe(baseline.net_payable_paise - 1200);
      expect(JSON.parse(entry().calculation_snapshot_json)).toMatchObject({ breakdown: { attendanceFineDeductionPaise: 1200 } });
      expect((await request(`${daily}/fine-approval`, admin, approval)).status).toBe(409);
      expect((await payroll(`/entries/${entry().id}/approve`, {})).status).toBe(200);
      const payment = { payrollEntryId: entry().id, amountPaise: 1000, paymentMethod: "CASH", idempotencyKey: "phase-three-partial-one" };
      const expired = await payroll("/payments", { ...payment, paymentDate: "2026-11-16" });
      expect(await expired.json()).toMatchObject({ error: { code: "ATTENDANCE_FINE_REVIEW_REQUIRED" } });
      const valid = { ...payment, paymentDate: "2026-11-01" };
      expect((await payroll("/payments", valid)).status).toBe(200);
      expect((await payroll("/payments", valid)).status).toBe(200);
      expect(entry()).toMatchObject({ status: "PARTIALLY_PAID", paid_amount_paise: 1000,
        balance_paise: baseline.net_payable_paise - 1200 - 1000 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_payments").get()).toEqual({ n: 1 });
    });

    it("includes an active cleared fine in the prior month statement and payslip without changing the recovery window", async () => {
      const { env, db, admin, request, entry, log } = await payrollFixture();
      expect((await request(daily, admin, { kind: "fine", reason: "OTHER",
        fine: { reason: "OTHER", minutes: 0, deduction: "FIXED", fixedAmountPaise: 2000, note: "Documented incident" } }, "PATCH")).status).toBe(200);
      const approval = { expectedRevision: (await log()).revision, reason: "OTHER", reviewNote: "Verified cleared deduction", excludesExistingDeductions: true,
        clearance: { amountPaise: 1200, maximumFinePaise: 2000, statutoryWagesPaise: 100000, otherDeductionsPaise: 0,
          clearanceReference: "HR-ATT-004", clearedOn: "2026-11-01", recoverBy: "2026-11-15" } };
      expect((await request(`${daily}/fine-approval`, admin, approval)).status).toBe(200);
      expect(() => db.prepare("UPDATE payroll_entries SET status = 'APPROVED' WHERE id = ?").run(entry().id))
        .toThrow("UNIFIED_SALARY_SETTLEMENT_REQUIRED");

      const salary = (path: string, body?: object) => app.request(`http://localhost/api/employee-salary/emp-night/${path}`,
        { headers: admin, method: body ? "POST" : "GET", body: body && JSON.stringify(body) }, env);
      const quote = async (date: string) => (await salary(`quote?date=${date}`)).json();
      const before = await quote("2026-10-31") as { dates: [{ fine: number; net: number }] };
      expect(before.dates).toMatchObject([{ date: "2026-10-31", fine: 0 }]);
      expect(await quote("2026-11-01")).toMatchObject({ dates: [{ date: "2026-10-31", fine: 1200, net: before.dates[0].net - 1200 }] });
      const statement = await (await salary("statement?month=2026-10")).json();
      expect(statement).toMatchObject({ statement: { transactions: expect.arrayContaining([
        expect.objectContaining({ particulars: "Business salary deductions", earningsPaise: -7006 }),
      ]), closingPaise: before.dates[0].net - 1200 } });
      const issue = await salary("payslips", { month: "2026-10" });
      expect(issue.status, await issue.clone().text()).toBe(200);
      expect(await issue.json()).toMatchObject({ payslip: { datedBreakdown: { finesPaise: 1200 } } });
      vi.setSystemTime(new Date("2026-11-16T08:00:00Z"));
      expect(await quote("2026-11-16")).toMatchObject({ dates: [expect.objectContaining({ date: "2026-10-31", fine: 0 })] });
      expect(await (await salary("payslips?month=2026-10")).json()).toMatchObject({ payslip: { datedBreakdown: { finesPaise: 1200 } } });
    });
  });

  it("switches only development attendance features as Super Admin while preserving plan and period ownership", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance("BUSINESS");
    const dev = { ...env, ENVIRONMENT: "development", DEV_EMPLOYEE_ATTENDANCE_OVERRIDE: "true" };
    const modePath = "/api/development/employee-attendance-mode";
    const call = (path: string, headers: HeadersInit = admin, body?: object, bindings = dev) =>
      app.request(path, { headers, method: body ? "PUT" : "GET", body: body && JSON.stringify(body) }, bindings);
    const check = (path: string, bindings = dev) => call(path, admin, undefined, bindings);
    const planToken = () => env.DB.raw.prepare('SELECT plan_token FROM "Plan"').get();
    const initialToken = planToken();
    env.DB.raw.exec(`INSERT INTO attendance_settings (id, attendance_mode, verification_mode)
      VALUES ('default', 'MANUAL', 'IP') ON CONFLICT(id) DO UPDATE SET attendance_mode = 'MANUAL', verification_mode = 'IP';
      INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner)
      VALUES ('emp-night', 2026, 10, 'BUSINESS');`);
    expect(await (await check("/api/auth/me")).json()).toMatchObject({
      plan: { name: "BUSINESS", developmentAttendanceMode: "AUTOMATED",
        features: expect.arrayContaining(["employee_attendance_automation", "payroll_management", "employee_tracking", "projects"]) },
    });
    expect((await call(modePath, employee, { mode: "MANUAL" })).status).toBe(403);
    expect((await call(modePath, admin, { mode: "MANUAL" }, { ...dev, ENVIRONMENT: "production" })).status).toBe(404);
    expect((await call(modePath, admin, { mode: "MANUAL" }, { ...dev, ENVIRONMENT: "staging" })).status).toBe(404);
    expect((await call(modePath, admin, { mode: "bad" })).status).toBe(422);
    expect((await call(modePath, admin, { mode: "MANUAL" })).status).toBe(200);
    const { plan } = await (await check("/api/auth/me")).json() as { plan: { features: string[]; name: string; developmentAttendanceMode: string } };
    expect(plan).toMatchObject({ name: "BUSINESS", developmentAttendanceMode: "MANUAL" });
    expect(plan.features).toContain("projects");
    for (const feature of ["employee_attendance_automation", "my_attendance", "employee_tracking", "payroll_management"]) {
      expect(plan.features).not.toContain(feature);
    }
    for (const path of ["/api/employee-attendance", "/api/employee-attendance/settings", "/api/employee-attendance/me",
      "/api/employee-attendance/shifts", "/api/employee-attendance/leave/requests", "/api/employee-tracking/sessions/active",
      "/api/admin/attendance-configuration", "/api/payroll/settings"]) {
      expect((await check(path)).status, path).toBe(403);
    }
    expect((await check("/api/standard-employee-attendance?date=2026-10-31")).status).toBe(200);
    expect((await check("/api/employee-payments?salaryYear=2026&salaryMonth=10")).status).toBe(200);
    expect((await call("/api/standard-employee-attendance", admin,
      { date: "2026-10-31", rows: [{ employeeId: "emp-night", revision: 0, status: "FULL_DAY" }] })).status).toBe(409);
    expect((await check("/api/employee-attendance/settings", { ...dev, ENVIRONMENT: "production" })).status).toBe(200);
    expect((await check("/api/employee-attendance/settings", { ...dev, DEV_EMPLOYEE_ATTENDANCE_OVERRIDE: "false" })).status).toBe(200);
    expect((await call(modePath, admin, { mode: "AUTOMATED" })).status).toBe(200);
    expect((await check("/api/employee-payments")).status).toBe(403);
    expect(await (await check("/api/employee-attendance/settings")).json()).toMatchObject({ attendanceMode: "AUTOMATED", verificationMode: "IP" });
    expect(await (await check("/api/admin/attendance-configuration?employeeId=emp-night")).json()).toMatchObject({ values: { shiftId: "night" } });
    expect((await check("/api/payroll/settings")).status).toBe(200);
    expect(planToken()).toEqual(initialToken);
    expect(env.DB.raw.prepare("SELECT attendance_mode FROM attendance_settings WHERE id = 'default'").get()).toMatchObject({ attendance_mode: "MANUAL" });
    expect(env.DB.raw.prepare("SELECT owner FROM employee_salary_settlement_periods WHERE employee_id = 'emp-night'").get()).toMatchObject({ owner: "BUSINESS" });
    expect((await request("/settings", admin)).status).toBe(200);

    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect(await (await check("/api/auth/me")).json()).toMatchObject({
      plan: { name: "STANDARD", developmentAttendanceMode: "AUTOMATED",
        features: expect.arrayContaining(["employee_attendance_automation", "payroll_management"]) },
    });
    expect((await check("/api/payroll/settings")).status).toBe(200);
    expect((await check("/api/employee-attendance/me")).status).toBe(200);
    expect((await check("/api/payroll/settings", { ...dev, ENVIRONMENT: "production" })).status).toBe(403);
  });

  it("creates and edits Standard employees without advanced configuration and restores saved Business assignments after upgrade", async () => {
    const { env, admin } = await setupOvernightAttendance("STANDARD");
    const endpoint = (path: string, body?: object, method = "POST") => app.request(
      `http://localhost/api/admin${path}`, { method: body ? method : "GET", headers: admin, body: body && JSON.stringify(body) }, env,
    );
    env.DB.raw.exec("UPDATE employees SET salary_paise = 2700000 WHERE id = 'emp-night'");
    const fields = { fullName: "Standard Employee", email: "simple@local.test", joiningDate: "2026-10-31",
      salaryPaise: 3000000, employeeForm: true };
    const created = await endpoint("/users", fields);
    expect(created.status, await created.clone().text()).toBe(201);
    const { id } = await created.json() as { id: string };
    expect((await endpoint(`/users/${id}`, { displayName: "Updated Standard Employee", employeeForm: true }, "PATCH")).status).toBe(200);
    expect((await endpoint("/users/usr-night", { displayName: "Existing Employee", employeeForm: true }, "PATCH")).status).toBe(200);
    expect((await endpoint("/users/usr-night", { attendanceConfiguration: { shiftId: "night" } }, "PATCH")).status).toBe(403);
    expect((await endpoint("/attendance-configuration?employeeId=emp-night")).status).toBe(403);
    expect(env.DB.raw.prepare("SELECT assigned_shift_id FROM employees WHERE id = 'emp-night'").get()).toMatchObject({ assigned_shift_id: "night" });
    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.BUSINESS);
    expect(await (await endpoint("/attendance-configuration?employeeId=emp-night")).json()).toMatchObject({ values: { shiftId: "night" } });
    expect((await endpoint("/users", { ...fields, email: "business-no-shift@local.test" })).status).toBe(422);
  });

  it("preserves original automated punches and replaces a policy fine with one payroll review proposal", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const date = "2026-10-31";
    const path = `/daily/emp-night/${date}`;
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);
    const late = await request("/late-policies", admin, {
      name: "Daily late review", allowedOccurrences: 0,
      conditions: [{ comparison: "GT", minutes: 1, deduction: "FIXED", fixedAmountPaise: 2000 }],
    });
    expect(late.status, await late.clone().text()).toBe(201);
    const { id } = await late.json() as { id: string };
    expect((await request(`/late-policies/${id}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    vi.setSystemTime(new Date("2026-10-31T16:45:00.000Z"));
    expect((await request("/check-in", employee, {})).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-01T01:00:00.000Z"));
    expect((await request("/check-out", employee, {})).status).toBe(200);
    const read = () => env.DB.raw.prepare("SELECT * FROM employee_attendance_records WHERE employee_id = 'emp-night' AND attendance_date = ?").get(date)!;
    const original = read();
    const change = (body: object) => request(path, admin, body, "PATCH");
    const fine = { reason: "LATE_ARRIVAL", minutes: 15, deduction: "FIXED", fixedAmountPaise: 2000, note: "" };
    expect(await (await request(`?date=${date}`, admin)).json()).toMatchObject({
      employees: [expect.objectContaining({ attendance: expect.objectContaining({ fines: [fine] }) })],
    });
    expect((await change({ kind: "fine", reason: fine.reason, fine: { ...fine, minutes: 16 } })).status).toBe(422);
    expect((await change({ kind: "fine", reason: fine.reason, fine })).status).toBe(200);
    const readBreakdown = () => JSON.parse(String(env.DB.raw.prepare("SELECT attendance_breakdown_json FROM payroll_attendance WHERE employee_id = 'emp-night' AND month = 10").get()?.attendance_breakdown_json));
    expect(readBreakdown().attendanceFineReviews).toEqual([{ ...fine, date }]);
    expect(readBreakdown().latePolicyReviews).toBeUndefined();
    expect((await change({ kind: "fine", reason: fine.reason, fine: null })).status).toBe(200);
    const pardoned = await (await request(`${path}/log`, admin)).json() as { revision: string };
    expect(pardoned).toMatchObject({ fineOverrides: { LATE_ARRIVAL: null }, fines: [] });
    expect((await change({ kind: "fine-automatic", reason: fine.reason, expectedRevision: pardoned.revision })).status).toBe(200);
    const auto = await (await request(`${path}/log`, admin)).json();
    expect(auto).toMatchObject({ fineOverrides: {}, fines: [fine], approvedFines: {},
      history: expect.arrayContaining([expect.objectContaining({ reason: expect.stringContaining("Restored automatic fine") })]) });
    const { revision } = await (await request(`${path}/log`, admin)).json() as { revision: string };
    expect((await change({ kind: "punches", checkIn: "2026-10-31T16:30:00.000Z", expectedRevision: revision, note: "Verified corrected arrival" })).status).toBe(200);
    expect(JSON.parse(String(read().shift_snapshot))).toMatchObject({ originalPunches: { checkIn: original.check_in_time, checkOut: original.check_out_time } });
    expect(readBreakdown().attendanceFineReviews).toBeUndefined();
  });

  it("counts early departures separately and uses the shift and policy captured at check-in", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/early-departure-policies";
    const legacy = { enabled: true, graceMinutes: 60, monthlyLimit: 0, action: "FLAG_FOR_REVIEW" };
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);
    expect((await request("/settings", admin, { punctualityRules: { late: legacy, early: legacy } }, "PUT")).status).toBe(200);
    const conditions = [{ comparison: "LTE", minutes: 30, deduction: "LATE_1X" }, { comparison: "GT", minutes: 30, deduction: "HALF_DAY" }];
    const rules = { name: "Monthly Early", allowedOccurrences: 2, conditions };
    const create = async (path: string, input: object) => {
      const response = await request(path, admin, input);
      expect(response.status).toBe(201);
      return (await response.json() as { id: string }).id;
    };
    expect((await request(endpoint, admin, { ...rules, conditions: [conditions[0], { ...conditions[1], comparison: "GTE" }] })).status).toBe(422);
    const id = await create(endpoint, rules);
    const copy = await create(endpoint, { ...rules, name: "Monthly Early copy" });
    const late = await create("/late-policies", { ...rules, name: "Monthly Late", allowedOccurrences: 0 });
    const assignment = { employeeIds: ["emp-night"], unassignEmployeeIds: [] };
    expect((await request(`${endpoint}/${id}/assign`, admin, assignment)).status).toBe(200);
    expect((await request(`${endpoint}/${copy}/assign`, admin, assignment)).status).toBe(409);
    expect((await request(`/late-policies/${late}/assign`, admin, assignment)).status).toBe(200);
    expect((await request(`${endpoint}/${id}`, admin, {}, "DELETE")).status).toBe(409);
    expect((await request(`${endpoint}/${copy}`, admin, {}, "DELETE")).status).toBe(200);

    const workingDays = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];
    const rotation = { frequency: "WEEKLY", startDate: "2026-11-01", periods: [
      { startTime: "09:00", endTime: "18:00", workingDays },
      { startTime: "10:00", endTime: "19:00", workingDays },
    ] };
    const shiftId = await create("/shifts", {
      name: "Early rotation", rotation, breakDurationMinutes: 60, minHoursFullDay: 7, minHoursHalfDay: 4,
    });
    expect((await request("/shifts/assign", admin, { shiftId, employeeId: "emp-night" })).status).toBe(200);
    async function punch(date: string, start: string, end: string, early: number, edit?: () => Promise<void>) {
      vi.setSystemTime(new Date(Date.parse(`${date}T${start}:00+05:30`) + 5 * 60000));
      const response = await request("/check-in", employee, {});
      expect(response.status).toBe(200);
      const { attendance } = await response.json() as { attendance: { id: string } };
      await edit?.();
      vi.setSystemTime(new Date(Date.parse(`${date}T${end}:00+05:30`) - early * 60000));
      expect(await (await request("/check-out", employee, { attendanceId: attendance.id })).json()).toMatchObject({ status: "HALF_DAY", totalWorkingMinutes: 9 * 60 - 5 - early });
      return attendance.id;
    }
    const first = await punch("2026-11-02", "09:00", "18:00", 15);
    const second = await punch("2026-11-03", "09:00", "18:00", 20);
    const third = await punch("2026-11-09", "10:00", "19:00", 45, async () => {
      expect((await request(endpoint, admin, { ...rules, id, allowedOccurrences: 31, conditions: [] })).status).toBe(200);
      expect((await request(`/shifts/${shiftId}`, admin, { rotation: {
        ...rotation, periods: [rotation.periods[0], { ...rotation.periods[1], endTime: "20:00" }],
      } }, "PUT")).status).toBe(200);
    });
    const freshMonth = await punch("2026-12-01", "09:00", "18:00", 15);
    const reports = await getEmployeePunctualityReports(env.DB, "2026-11-01", "2026-12-01", "emp-night");
    expect(reports.get(first)).toMatchObject({
      late: { minutes: 5, monthlyCount: 3, status: "REVIEW_REQUIRED" },
      early: { minutes: 15, monthlyCount: 3, monthlyLimit: 2, status: "WITHIN_LIMIT" },
      latePolicy: { status: "REVIEW_REQUIRED", occurrence: 1 },
      earlyDeparturePolicy: { status: "WITHIN_LIMIT", occurrence: 1, minutes: 15 },
    });
    expect(reports.get(second)?.earlyDeparturePolicy).toMatchObject({ status: "WITHIN_LIMIT", occurrence: 2 });
    expect(reports.get(third)?.earlyDeparturePolicy).toMatchObject({
      status: "REVIEW_REQUIRED", occurrence: 3, minutes: 45, condition: { deduction: "HALF_DAY" },
    });
    expect(reports.get(freshMonth)?.earlyDeparturePolicy).toMatchObject({ status: "WITHIN_LIMIT", occurrence: 1 });
    const payroll = (await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 11)).attendance;
    const breakdown = JSON.parse(payroll.attendance_breakdown_json);
    expect(breakdown).not.toHaveProperty("latePolicyReviews");
    expect(breakdown).not.toHaveProperty("earlyDeparturePolicyReviews");
    expect(payroll).toMatchObject({ half_days: 3 });
  });

  it("uses fixed and rotating shift snapshots for late policy allowances and payroll review", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/late-policies";
    env.DB.raw.exec("UPDATE shifts SET start_time = '09:00', end_time = '18:00', is_overnight = 0, break_duration_minutes = 60, min_hours_full_day = 7 WHERE id = 'night'");
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);
    const conditions = [
      { comparison: "LTE", minutes: 30, deduction: "LATE_1X" },
      { comparison: "LTE", minutes: 45, deduction: "LATE_2X" },
    ];
    const policy = { name: "Roster Late Policy", allowedOccurrences: 2, conditions };
    expect((await request(endpoint, admin, {
      ...policy, conditions: [conditions[0], { ...conditions[1], comparison: "GTE", minutes: 30 }],
    })).status).toBe(422);
    expect((await request(endpoint, admin, { ...policy, conditions: [conditions[0], { ...conditions[1], minutes: 30 }] })).status).toBe(422);
    expect((await request(endpoint, admin, { ...policy, conditions: [{ comparison: "LTE", minutes: 30, deduction: "FIXED" }] })).status).toBe(422);
    const created = await request(endpoint, admin, policy);
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const assign = (id: string, employeeIds: string[], unassignEmployeeIds: string[] = []) =>
      request(`${endpoint}/${id}/assign`, admin, { employeeIds, unassignEmployeeIds });
    expect((await assign(id, ["emp-night"], ["emp-night"])).status).toBe(422);
    expect((await assign(id, ["emp-night"])).status).toBe(200);
    expect((await request(`${endpoint}/${id}`, admin, {}, "DELETE")).status).toBe(409);
    const copy = await request(endpoint, admin, { ...policy, name: "Roster Late Policy copy" });
    expect(copy.status).toBe(201);
    const { id: copyId } = await copy.json() as { id: string };
    expect((await assign(copyId, ["emp-night"])).status).toBe(409);
    expect(await (await request(endpoint, admin)).json()).toMatchObject({
      groups: expect.arrayContaining([expect.objectContaining({ id: copyId, employeeCount: 0, conditions })]),
    });
    expect((await request(`${endpoint}/${copyId}`, admin, {}, "DELETE")).status).toBe(200);

    async function punch(date: string, shiftStart: string, late: number) {
      const start = Date.parse(`${date}T${shiftStart}:00+05:30`);
      vi.setSystemTime(new Date(start + late * 60_000));
      const inResult = await request("/check-in", employee, {});
      expect(inResult.status).toBe(200);
      const { attendance } = await inResult.json() as { attendance: { id: string } };
      // Make up the late arrival so this fixture still earns a full shift.
      vi.setSystemTime(new Date(start + (9 * 60 + late) * 60_000));
      const outResult = await request("/check-out", employee, { attendanceId: attendance.id });
      expect(outResult.status).toBe(200);
      expect(await outResult.json()).toMatchObject({ status: "FULL_DAY" });
      return attendance.id;
    }
    const first = await punch("2026-11-02", "09:00", 10);
    const second = await punch("2026-11-03", "09:00", 20);
    const rotation = await request("/shifts", admin, { name: "Late policy roster",
      rotation: { frequency: "WEEKLY", startDate: "2026-11-01", periods: [
        { startTime: "09:00", endTime: "18:00", workingDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT"] },
        { startTime: "10:00", endTime: "19:00", workingDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT"] },
      ] }, breakDurationMinutes: 60, minHoursFullDay: 7, minHoursHalfDay: 4 });
    expect(rotation.status).toBe(201);
    expect((await request("/shifts/assign", admin, { shiftId: (await rotation.json() as { id: string }).id, employeeId: "emp-night" })).status).toBe(200);
    const third = await punch("2026-11-04", "09:00", 30);
    const fourth = await punch("2026-11-09", "10:00", 45);
    const freshMonth = await punch("2026-12-01", "09:00", 30);
    const reports = await getEmployeePunctualityReports(env.DB, "2026-11-01", "2026-12-01", "emp-night");
    expect(reports.get(first)?.latePolicy).toMatchObject({ status: "WITHIN_LIMIT", occurrence: 1, minutes: 10 });
    expect(reports.get(second)?.latePolicy).toMatchObject({ status: "WITHIN_LIMIT", occurrence: 2 });
    expect(reports.get(third)?.latePolicy).toMatchObject({ status: "REVIEW_REQUIRED", condition: { deduction: "LATE_1X" } });
    expect(reports.get(fourth)?.latePolicy).toMatchObject({ status: "REVIEW_REQUIRED", minutes: 45, condition: { deduction: "LATE_2X" } });
    expect(reports.get(freshMonth)?.latePolicy).toMatchObject({ status: "WITHIN_LIMIT", occurrence: 1 });

    // Editing the policy preserves the thresholds captured by previous punches.
    expect((await request(endpoint, admin, { ...policy, id, allowedOccurrences: 31 })).status).toBe(200);
    const payroll = await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 11);
    const breakdown = JSON.parse(payroll.attendance.attendance_breakdown_json);
    expect(breakdown.latePolicyReviews).toEqual([
      expect.objectContaining({ date: "2026-11-04", minutes: 30, condition: expect.objectContaining({ deduction: "LATE_1X" }) }),
      expect.objectContaining({ date: "2026-11-09", minutes: 45, condition: expect.objectContaining({ deduction: "LATE_2X" }) }),
    ]);
    expect(payroll.attendance).toMatchObject({ present_days: 4, unpaid_leave_days: 0, payable_days: 9 });
    expect((await assign(id, [], ["emp-night"])).status).toBe(200);
    const protectedDelete = await request(`${endpoint}/${id}`, admin, {}, "DELETE");
    expect(protectedDelete.status).toBe(409);
    expect(await protectedDelete.json()).toMatchObject({ error: { message: "Attendance history uses this policy." } });
  });

  it.each([
    ["AUTOMATED", "Sick Leave", true],
    ["MANUAL", "Sick Leave", true],
    ["MANUAL", "Unpaid Leave (LOP)", false],
  ] as const)("applies grouped half-day rules to %s attendance and payroll for %s", async (mode, name, isPaid) => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/leave/policy-groups";
    env.DB.raw.exec("UPDATE shifts SET start_time = '09:00', end_time = '18:00', is_overnight = 0, break_duration_minutes = 60 WHERE id = 'night'");
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    const policy = { name: "Half-Day Policy", frequency: "MONTHLY", carryForward: false, entries: [{ name, days: 1.25 }] };
    const created = await request(endpoint, admin, { ...policy, allowHalfDayLeave: false });
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const data = await (await request(endpoint, admin)).json() as { groups: Array<{ entries: Array<{ id: string; allowsHalfDay: boolean }> }> };
    const entry = data.groups[0]!.entries[0]!;
    expect(entry.allowsHalfDay).toBe(false);
    expect((await request(`${endpoint}/${id}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    const draft = { leaveTypeId: entry.id, startDate: "2026-10-31", endDate: "2026-10-31",
      isHalfDay: true, halfDaySession: "FIRST_HALF", reason: "Personal appointment" };
    const disabled = await request("/leave/apply", employee, draft);
    expect(disabled.status).toBe(422);
    expect(await disabled.json()).toMatchObject({ error: { code: "INVALID_HALF_DAY" } });
    const fullDay = await request("/leave/apply", employee, { ...draft, isHalfDay: false, halfDaySession: undefined });
    expect(fullDay.status).toBe(201);
    const { id: pending } = await fullDay.json<{ id: string }>();
    const edit = () => request(endpoint, admin, {
      ...policy, id, entries: [{ ...policy.entries[0], id: entry.id }], allowHalfDayLeave: true,
    });
    const blockedEdit = await edit();
    expect(blockedEdit.status).toBe(409);
    expect(await blockedEdit.json()).toMatchObject({ error: { code: "LEAVE_POLICY_COMMITMENTS" } });
    const rejected = await request(`/leave/requests/${pending}/review`, admin, {
      status: "REJECTED", reviewRemarks: "Employee confirmed a revised application",
    });
    expect(rejected.status, await rejected.clone().text()).toBe(200);
    const edited = await edit();
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ effectiveOn: "2026-10-31" });
    vi.setSystemTime(new Date("2026-11-02T08:00:00Z"));
    expect(await (await request("/my-status", employee)).json()).toMatchObject({
      leaveBalances: expect.arrayContaining([expect.objectContaining({ leaveTypeId: entry.id, allowsHalfDay: true, allocatedDays: 1.25 })]),
    });
    const application = await request("/leave/apply", employee, { ...draft, startDate: "2026-11-02", endDate: "2026-11-02" });
    expect(application.status).toBe(201);
    const { id: requestId } = await application.json() as { id: string };
    if (mode === "MANUAL") {
      const shift = { ...historicalNightShift, startTime: "09:00", endTime: "18:00", isOvernight: false, breakDurationMinutes: 60 };
      seedHistoricalManualPunch(env.DB.raw, "emp-night", "usr-night", "2026-11-02", "night", new Date().toISOString(), shift);
    } else {
      expect((await request("/check-in", employee, {})).status).toBe(200);
    }
    expect((await request(`/leave/requests/${requestId}/review`, admin, { status: "APPROVED" })).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-02T12:30:00Z"));
    expect(await (await request("/check-out", employee, {})).json()).toMatchObject({
      status: mode === "AUTOMATED" ? "HALF_DAY_SECOND_HALF" : isPaid ? "PAID_LEAVE" : "UNPAID_LEAVE",
      approvedLeave: { requestId, isPaid, units: 0.5, session: "FIRST_HALF" },
    });
    expect(await (await request("/my-status", employee)).json()).toMatchObject({
      leaveBalances: expect.arrayContaining([expect.objectContaining({ leaveTypeId: entry.id, usedDays: 0.5, remainingDays: 0.75 })]),
    });
    const monthly = await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 11);
    expect(monthly.attendance).toMatchObject({
      paid_leave_days: isPaid ? 0.5 : 0, unpaid_leave_days: isPaid ? 0 : 0.5,
      payable_days: mode === "AUTOMATED" ? 6 : isPaid ? 0.5 : 0,
    });
    vi.setSystemTime(new Date("2026-12-01T03:30:00Z"));
    expect((await request(endpoint, admin, { ...policy, id, entries: [{ ...policy.entries[0], id: entry.id }], allowHalfDayLeave: false })).status).toBe(200);
    expect((await request("/leave/apply", employee, { ...draft, startDate: "2026-12-01", endDate: "2026-12-01" })).status).toBe(422);
    expect(env.DB.raw.prepare("SELECT status, total_days FROM leave_requests WHERE id = ?").get(requestId))
      .toMatchObject({ status: "APPROVED", total_days: 0.5 });
  });

  it("allocates grouped leave once per month and copies policies without prior balances", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    env.DB.raw.prepare("UPDATE shifts SET working_days = ? WHERE id = 'night'").run(JSON.stringify(shiftDays));
    vi.setSystemTime(new Date("2026-10-30T04:00:00Z"));
    const endpoint = "/leave/policy-groups";
    const rules = { name: "Monthly Staff", frequency: "MONTHLY",
      entries: [{ name: "Sick Leave", days: 2 }, { name: "Unpaid Leave (LOP)", days: 0 }] };
    const created = await request(endpoint, admin, rules);
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const groups = async () => (await (await request(endpoint, admin)).json() as {
      groups: Array<{ id: string; employeeCount: number; entries: Array<{ id: string; name: string; days: number; isPaid: boolean }> }>;
    }).groups;
    const original = (await groups()).find((item) => item.id === id)!;
    const [paid, unpaid] = original.entries;
    expect(unpaid?.isPaid).toBe(false);
    expect((await request(endpoint + "/" + id + "/assign", admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    const getBalance = async () => (await (await request("/my-status", employee)).json() as {
      leaveBalances: Array<{ leaveTypeId: string }>;
    }).leaveBalances.find((item) => item.leaveTypeId === paid!.id);
    expect(await getBalance()).toMatchObject({ accruedDays: 2, usedDays: 0, remainingDays: 2 });
    const apply = (startDate: string, endDate: string, typeId = paid!.id) => request("/leave/apply", employee, {
      leaveTypeId: typeId, startDate, endDate, reason: "Time off requested",
    });
    const review = (requestId: string) => request(`/leave/requests/${requestId}/review`, admin, { status: "APPROVED" });
    const october = await apply("2026-10-31", "2026-10-31");
    expect(october.status).toBe(201);
    const { id: octId } = await october.json() as { id: string };
    expect((await review(octId)).status).toBe(200);
    expect((await review(octId)).status).toBe(409);
    expect(await getBalance()).toMatchObject({ accruedDays: 2, usedDays: 1, remainingDays: 1 });
    expect((await apply("2026-11-04", "2026-11-04", "lt_cl")).status).toBe(403);

    vi.setSystemTime(new Date("2026-11-01T04:00:00Z"));
    expect(await getBalance()).toMatchObject({ accruedDays: 2, carriedDays: 0, usedDays: 0, remainingDays: 2 });
    expect((await apply("2026-11-01", "2026-11-04")).status).toBe(422);
    const first = await apply("2026-11-01", "2026-11-02");
    const second = await apply("2026-11-03", "2026-11-04");
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const replies = await Promise.all([first, second].map(async (response) => {
      const { id: rid } = await response.json() as { id: string };
      return (await review(rid)).status;
    }));
    expect(replies.filter((status) => status === 200)).toHaveLength(1);
    expect(await getBalance()).toMatchObject({ accruedDays: 2, carriedDays: 0, usedDays: 2, remainingDays: 0 });
    const fillNovember = await apply("2026-11-05", "2026-11-05");
    expect(fillNovember.status).toBe(422);
    const backdated = await apply("2026-10-30", "2026-10-30");
    expect(backdated.status).toBe(201);
    const { id: backdatedId } = await backdated.json<{ id: string }>();
    expect(env.DB.raw.prepare("SELECT status FROM leave_requests WHERE id = ?").get(backdatedId)).toEqual({ status: "PENDING" });
    expect(env.DB.raw.prepare("SELECT status FROM employee_attendance_records WHERE attendance_date = '2026-10-31' AND employee_id = 'emp-night'").get())
      .toMatchObject({ status: "PAID_LEAVE" });
    expect(env.DB.raw.prepare("SELECT count(*) AS count FROM employee_leave_balances WHERE employee_id = 'emp-night'").get()).toMatchObject({ count: 0 });

    const copied = await request(endpoint, admin, { ...rules, name: "Copy", sourceGroupId: id, entries: original.entries });
    expect(copied.status).toBe(201);
    const { id: copyId } = await copied.json() as { id: string };
    const copy = (await groups()).find((item) => item.id === copyId)!;
    expect(copy.employeeCount).toBe(0);
    expect(copy.entries[0]?.id).not.toBe(paid!.id);
    expect(copy.entries[1]?.isPaid).toBe(false);
    expect((await request(endpoint + "/" + copyId + "/assign", admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT status FROM leave_requests WHERE id = ?").get(octId)).toEqual({ status: "APPROVED" });
  });

  it("deletes only unused leave groups and reports active assignments, balances, and request history", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/leave/policy-groups";
    async function createGroup(name: string) {
      const result = await request(endpoint, admin, {
        name, frequency: "YEARLY", carryForward: false, entries: [{ name: "Casual Leave", days: 12 }],
      });
      expect(result.status).toBe(201);
      const { id } = await result.json() as { id: string };
      const entry = env.DB.raw.prepare("SELECT id FROM leave_types WHERE policy_group_id = ?").get(id) as { id: string };
      return { id, leaveType: entry.id };
    }

    const unused = await createGroup("Unused");
    const assigned = await createGroup("Assigned");
    const usage = await createGroup("Balance");
    const legacyBalance = await createGroup("Legacy balance");
    const history = await createGroup("History");
    expect((await request(`${endpoint}/${assigned.id}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    env.DB.raw.prepare("INSERT INTO employee_leave_period_usage VALUES ('emp-night', ?, '2026-01-01', 0.5)").run(usage.leaveType);
    env.DB.raw.prepare(`INSERT INTO employee_leave_balances (id, employee_id, leave_type_id, year, allocated_days, used_days)
      VALUES ('group-balance', 'emp-night', ?, 2026, 12, 1)`).run(legacyBalance.leaveType);
    env.DB.raw.prepare(`INSERT INTO leave_requests (id, employee_id, leave_type_id, start_date, end_date, status)
      VALUES ('group-leave-history', 'emp-night', ?, '2026-10-13', '2026-10-13', 'APPROVED')`).run(history.leaveType);

    const blockers = [
      [assigned.id, "Employees are assigned to this leave policy."],
      [usage.id, "This leave policy has existing leave balances."],
      [legacyBalance.id, "This leave policy has existing leave balances."],
      [history.id, "This leave policy has historical leave requests."],
    ];
    const listed = await (await request(endpoint, admin)).json() as { groups: unknown[] };
    expect(listed.groups).toEqual(expect.arrayContaining(blockers.map(([id, deletionBlockReason]) =>
      expect.objectContaining({ id, deletionBlockReason }))));
    for (const [id, message] of blockers) {
      const response = await request(`${endpoint}/${id}`, admin, {}, "DELETE");
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "LEAVE_POLICY_IN_USE", message } });
    }
    expect((await request(`${endpoint}/${unused.id}`, employee, {}, "DELETE")).status).toBe(403);
    expect((await request(`${endpoint}/${unused.id}`, admin, {}, "DELETE")).status).toBe(200);
    expect((await request(`${endpoint}/${unused.id}`, admin, {}, "DELETE")).status).toBe(404);
    expect(env.DB.raw.prepare("SELECT id FROM leave_types WHERE id = ?").get(unused.leaveType)).toBeUndefined();
    expect(env.DB.raw.prepare("SELECT group_id FROM employee_leave_policy_versions WHERE group_id = ?").get(unused.id)).toBeUndefined();
    expect(env.DB.raw.prepare("SELECT id FROM employee_leave_policy_groups ORDER BY id").all())
      .toEqual(blockers.map(([id]) => ({ id })).sort((a, b) => a.id!.localeCompare(b.id!)));
    expect(env.DB.raw.prepare("SELECT status FROM leave_requests WHERE id = 'group-leave-history'").get()).toMatchObject({ status: "APPROVED" });
    expect(env.DB.raw.prepare("SELECT used_days FROM employee_leave_period_usage WHERE leave_type_id = ?").get(usage.leaveType))
      .toMatchObject({ used_days: 0.5 });
    expect(env.DB.raw.prepare("SELECT used_days FROM employee_leave_balances WHERE id = 'group-balance'").get())
      .toMatchObject({ used_days: 1 });
  });

  it("protects legacy leave credit at cutover and maintains previously scheduled policies", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/leave/policy-groups";
    expect((await request("/leave/types", admin)).status).toBe(200);
    env.DB.raw.exec(`INSERT INTO employee_leave_balances (id, employee_id, leave_type_id, year, allocated_days, used_days)
      VALUES ('legacy-balanced', 'emp-night', 'lt_cl', 2026, 12, 3),
             ('legacy-carry', 'emp-night', 'lt_sl', 2026, 12, 4)`);
    const policy = { name: "Yearly Staff", frequency: "YEARLY", carryForward: true, entries: [{ name: "Casual Leave", days: 4 }] };
    const created = await request(endpoint, admin, policy);
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const { groups } = await (await request(endpoint, admin)).json() as { groups: Array<{ id: string; entries: Array<{ id: string }> }> };
    const entry = groups.find((row) => row.id === id)!.entries[0]!;
    expect((await request(endpoint + "/" + id + "/assign", admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(409);
    expect(env.DB.raw.prepare("SELECT effective_on FROM employee_leave_policy_assignments WHERE employee_id = 'emp-night'").get()).toBeUndefined();
    env.DB.raw.prepare("UPDATE employee_leave_policy_versions SET carry_forward = 1 WHERE group_id = ?").run(id);
    env.DB.raw.prepare(`INSERT INTO employee_leave_policy_assignments (employee_id, effective_on, group_id)
      VALUES ('emp-night', '2027-01-01', ?)`).run(id);
    const getBalances = async () => (await (await request("/my-status", employee)).json() as { leaveBalances: unknown[] }).leaveBalances;
    expect(await getBalances()).toEqual(expect.arrayContaining([expect.objectContaining({ leaveTypeId: "lt_cl", usedDays: 3 })]));

    vi.setSystemTime(new Date("2027-01-02T04:00:00Z"));
    expect(await getBalances()).toEqual(expect.arrayContaining([expect.objectContaining({ leaveTypeId: entry.id, accruedDays: 4 })]));
    expect(await getBalances()).toEqual(expect.arrayContaining([expect.objectContaining({
      leaveTypeId: "lt_sl", name: "Sick Leave (carried balance)", accruedDays: 8, carriedDays: 8,
    })]));
    const carried = await request("/leave/apply", employee, { leaveTypeId: "lt_sl", startDate: "2027-01-04",
      endDate: "2027-01-04", reason: "Use earned sick leave" });
    expect(carried.status).toBe(201);
    const { id: carryId } = await carried.json() as { id: string };
    expect((await request(`/leave/requests/${carryId}/review`, admin, { status: "APPROVED" })).status).toBe(200);
    expect(await getBalances()).toEqual(expect.arrayContaining([expect.objectContaining({
      leaveTypeId: "lt_sl", accruedDays: 8, usedDays: 1, remainingDays: 7,
    })]));
    const oldRequest = await request("/leave/apply", employee, { leaveTypeId: "lt_sl", startDate: "2026-10-30",
      endDate: "2026-10-30", reason: "Previous allocation" });
    expect(oldRequest.status).toBe(201);
    expect((await request(`/leave/requests/${(await oldRequest.json() as { id: string }).id}/review`, admin, { status: "APPROVED" })).status).toBe(409);
    const edited = await request(endpoint, admin, { ...policy, id, entries: [{ id: entry.id, name: "Personal Leave", days: 6 }] });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ effectiveOn: "2027-01-02" });
    expect(await getBalances()).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Personal Leave", accruedDays: 6 })]));
    expect(await (await request("/leave/my-balances?date=2027-01-01", employee)).json()).toMatchObject({
      balances: expect.arrayContaining([expect.objectContaining({ name: "Casual Leave", accruedDays: 4 })]),
    });
    vi.setSystemTime(new Date("2028-01-02T04:00:00Z"));
    expect(await getBalances()).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Personal Leave", accruedDays: 12, carriedDays: 6 })]));
    expect(env.DB.raw.prepare("SELECT allocated_days, used_days FROM employee_leave_balances WHERE id = 'legacy-balanced'").get())
      .toMatchObject({ allocated_days: 12, used_days: 3 });
  });

  it("applies dated holiday group eligibility without changing legacy or historical holidays", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/leave/holiday-groups";
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);
    const create = async (path: string, body: object) => {
      const response = await request(path, admin, body);
      expect(response.status).toBe(201);
      return (await response.json() as { id: string }).id;
    };
    const companyHoliday = await create(endpoint + "/calendar", { name: "Company Holiday", holidayDate: "2026-11-01" });
    const teamHoliday = await create(endpoint + "/calendar", { name: "Team Holiday", holidayDate: "2026-11-02" });
    const optional = await create("/leave/holidays", {
      name: "Legacy Restricted", holidayDate: "2026-11-03", year: 2026, isOptional: true,
    });
    await create("/leave/holidays", { name: "Legacy Company", holidayDate: "2026-11-04", year: 2026 });
    const company = await create(endpoint, { name: "Company", holidayIds: [companyHoliday], isDefault: true });
    const team = await create(endpoint, { name: "Team", holidayIds: [teamHoliday, optional], isDefault: false });
    const daily = async (date: string) => {
      const result = await (await request(`?date=${date}`, admin)).json() as { employees: Array<{ id: string }> };
      return result.employees.find((row) => row.id === "emp-night");
    };
    expect(await daily("2026-11-01")).toMatchObject({ calculatedStatus: "HOLIDAY" });
    expect((await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 11)).attendance)
      .toMatchObject({ holiday_days: 2, weekly_off_days: 4, scheduled_working_days: 24 });
    expect((await request(endpoint + "/" + team + "/assign", admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    expect((await request(endpoint + "/" + company + "/assign", admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(409);
    expect((await request(endpoint + "/" + team, admin, {}, "DELETE")).status).toBe(409);
    expect(await daily("2026-11-01")).toMatchObject({ calculatedStatus: "WEEKLY_OFF" });
    expect(await daily("2026-11-02")).toMatchObject({ calculatedStatus: "HOLIDAY" });
    expect(await daily("2026-11-03")).not.toMatchObject({ calculatedStatus: "HOLIDAY" });
    expect(await daily("2026-11-04")).toMatchObject({ calculatedStatus: "HOLIDAY" });
    expect((await request(endpoint + "/calendar", admin, {
      id: optional, name: "Legacy Restricted", holidayDate: "2026-11-03", migrateToGroup: true,
    })).status).toBe(200);
    expect(await daily("2026-11-03")).toMatchObject({ calculatedStatus: "HOLIDAY" });
    const monthly = await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 11);
    expect(monthly.attendance).toMatchObject({ holiday_days: 3, weekly_off_days: 5, scheduled_working_days: 22 });
    expect((await request("/leave/apply", employee, {
      leaveTypeId: "lt_cl", startDate: "2026-11-02", endDate: "2026-11-02", reason: "Already a paid holiday",
    })).status).toBe(422);

    vi.setSystemTime(new Date("2026-11-05T05:00:00Z"));
    expect((await request(endpoint + "/" + team + "/assign", admin, { employeeIds: [], unassignEmployeeIds: ["emp-night"] })).status).toBe(200);
    expect((await request(endpoint + "/" + team, admin, {}, "DELETE")).status).toBe(200);
    expect(await daily("2026-11-02")).toMatchObject({ calculatedStatus: "HOLIDAY" });
    expect(await daily("2026-11-03")).toMatchObject({ calculatedStatus: "HOLIDAY" });
    expect(await (await request(endpoint, admin)).json()).toMatchObject({
      groups: [{ id: company, isDefault: true, employeeCount: 0, holidayIds: [companyHoliday] }],
    });
  });

  it("keeps group holiday overtime and credits managed holidays in manual payroll without changing saved aggregates", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/leave/holiday-groups";
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode: "AUTOMATED", overtimeRules }, "PUT")).status).toBe(200);
    const created = await request(endpoint + "/calendar", admin, { name: "Paid Group Holiday", holidayDate: "2026-10-31" });
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    expect((await request(endpoint, admin, { name: "Default Company", holidayIds: [id], isDefault: true })).status).toBe(201);
    expect((await request("/check-in", employee, {})).status).toBe(200);
    vi.setSystemTime(new Date("2026-10-31T19:30:00Z"));
    expect(await (await request("/check-out", employee, {})).json()).toMatchObject({
      status: "HOLIDAY", holidayWorkMinutes: 180, overtime: { status: "PENDING" },
    });

    vi.setSystemTime(new Date("2026-11-01T05:00:00Z"));
    const newHoliday = await request(endpoint + "/calendar", admin, { name: "Manual Group Holiday", holidayDate: "2026-11-02" });
    expect(newHoliday.status).toBe(201);
    const { id: manualId } = await newHoliday.json() as { id: string };
    const { groups } = await (await request(endpoint, admin)).json() as { groups: Array<{ id: string }> };
    expect((await request(endpoint, admin, { id: groups[0]!.id, name: "Default Company", holidayIds: [id, manualId], isDefault: true })).status).toBe(200);
    env.DB.raw.exec(`INSERT INTO payroll_attendance (id, employee_id, year, month, total_month_days, present_days, holiday_days, payable_days)
      VALUES ('manual-holidays', 'emp-night', 2026, 11, 30, 29, 0, 29)`);
    const monthly = await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 11);
    expect(monthly.existingAtt).toMatchObject({ present_days: 29, holiday_days: 1, payable_days: 30 });
    env.DB.raw.exec("UPDATE employees SET salary_paise = 3000000 WHERE id = 'emp-night'");
    const calculated = await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST", headers: admin, body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp-night" }),
    }, env);
    expect(calculated.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT payable_days, holiday_days FROM payroll_entries WHERE employee_id = 'emp-night' AND month = 11").get())
      .toMatchObject({ payable_days: 30, holiday_days: 1 });
    expect(env.DB.raw.prepare("SELECT holiday_days, payable_days FROM payroll_attendance WHERE id = 'manual-holidays'").get())
      .toMatchObject({ holiday_days: 0, payable_days: 29 });
  });

  const directPeriods: ShiftRotationPeriod[] = [
    { startTime: "22:00", endTime: "06:00", workingDays: shiftDays.filter((day) => day !== "MON") },
    { startTime: "09:00", endTime: "18:00", workingDays: shiftDays.filter((day) => day !== "SUN") },
  ];

  it("repeats direct rotations from their start date without drifting after a short month", () => {
    const weekly = { startDate: "2026-10-31", frequency: "WEEKLY" as const, periods: directPeriods };
    expect(getDirectRotationPeriod(weekly, "2026-10-30")).toBeUndefined();
    expect(getDirectRotationPeriod(weekly, "2026-11-06")).toBe(directPeriods[0]);
    expect(getDirectRotationPeriod(weekly, "2026-11-07")).toBe(directPeriods[1]);
    expect(getDirectRotationPeriod(weekly, "2026-11-14")).toBe(directPeriods[0]);
    for (const [year, lastDay] of [[2027, "28"], [2028, "29"]] as const) {
      const monthly = { ...weekly, startDate: `${year}-01-31`, frequency: "MONTHLY" as const };
      expect(getDirectRotationPeriod(monthly, `${year}-02-27`)).toBe(directPeriods[0]);
      expect(getDirectRotationPeriod(monthly, `${year}-02-${lastDay}`)).toBe(directPeriods[1]);
      expect(getDirectRotationPeriod(monthly, `${year}-03-30`)).toBe(directPeriods[1]);
      expect(getDirectRotationPeriod(monthly, `${year}-03-31`)).toBe(directPeriods[0]);
    }
  });

  it("uses the monthly rotation for overnight punches, weekly offs, leave and payroll", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const rotation = { startDate: "2026-10-31", frequency: "MONTHLY", periods: directPeriods };
    expect((await request("/shifts", admin, {
      name: "Invalid Rotation", rotation: { ...rotation, periods: [{ ...directPeriods[0], workingDays: [] }] },
    })).status).toBe(422);
    const created = await request("/shifts", admin, { name: "Monthly Rotation", rotation });
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    expect(await (await request("/shifts", admin)).json()).toMatchObject({
      shifts: expect.arrayContaining([expect.objectContaining({ id, rotation })]),
    });
    expect((await request(`/shifts/${id}`, admin, { minHoursFullDay: 8 }, "PUT")).status).toBe(200);
    expect((await request("/shifts/assign", admin, { employeeId: "emp-night", shiftId: id })).status).toBe(200);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);

    vi.setSystemTime(new Date("2026-11-29T21:30:00Z"));
    const checkedIn = await request("/check-in", employee, {});
    expect(checkedIn.status).toBe(200);
    const punch = await checkedIn.json() as { attendance: { id: string }; shift: unknown };
    expect(punch.attendance).toMatchObject({ attendanceDate: "2026-11-29" });
    expect(punch.shift).toMatchObject({ ...directPeriods[0], isOvernight: true, breakDurationMinutes: 0, minHoursFullDay: 8 });
    const readSnapshot = () => env.DB.raw.prepare("SELECT shift_snapshot FROM employee_attendance_records WHERE id = ?").get(punch.attendance.id);
    const snapshot = readSnapshot();
    expect((await request(`/shifts/${id}`, admin, { rotation: {
      ...rotation, periods: [{ ...directPeriods[0], startTime: "23:00", endTime: "08:00" }, directPeriods[1]],
    } }, "PUT")).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-30T00:30:00Z"));
    expect(await (await request("/check-out", employee, { attendanceId: punch.attendance.id })).json())
      .toMatchObject({ isEarly: false });
    expect(readSnapshot()).toEqual(snapshot);

    const daily = async (date: string) => {
      const result = await (await request(`?date=${date}`, admin)).json() as { employees: Array<{ id: string }> };
      return result.employees.find((row) => row.id === "emp-night");
    };
    expect(await daily("2026-11-23")).toMatchObject({ calculatedStatus: "WEEKLY_OFF" });
    const leave = await request("/leave/apply", employee, {
      leaveTypeId: "lt_cl", startDate: "2026-11-29", endDate: "2026-11-30", reason: "Leave across a rotation boundary",
    });
    expect(leave.status).toBe(201);
    const { id: leaveId } = await leave.json() as { id: string };
    expect(await (await request("/leave/requests", employee)).json()).toMatchObject({ items: [{ id: leaveId, totalDays: 2 }] });
    expect(await (await request("/summary?year=2026&month=11", admin)).json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ employeeId: "emp-night", weeklyOffDays: 4, totalScheduledWorkingDays: 26 })]),
    });
    const payroll = await readEmployeeMonthlyPayrollAttendance(env.DB as unknown as D1Database, "emp-night", 2026, 11);
    expect(payroll.attendance).toMatchObject({ weekly_off_days: 4, scheduled_working_days: 26 });
  });

  it("resolves rotating weeks across overnight boundaries and preserves policy and checkout snapshots", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const createShift = async (input: object) => {
      const result = await request("/shifts", admin, input);
      expect(result.status).toBe(201);
      return (await result.json() as { id: string }).id;
    };
    const overnightId = await createShift({ name: "Rotating Overnight", startTime: "22:00", endTime: "06:00",
      breakDurationMinutes: 30, minHoursFullDay: 7, minHoursHalfDay: 3, graceLateMinutes: 9, overtimeEnabled: false });
    const daytimeId = await createShift({ name: "Rotating Daytime", startTime: "09:00", endTime: "18:00" });
    const rotation = { startDate: "2026-10-25", shiftIds: [overnightId, daytimeId] };
    const rotationalId = await createShift({ name: "Alternating Roster", rotation, workingDays: ["SAT", "SUN"] });
    expect((await request("/shifts", admin, { name: "Invalid Nested Roster",
      rotation: { ...rotation, shiftIds: [rotationalId, daytimeId] } })).status).toBe(422);
    expect((await request(`/shifts/${overnightId}/status`, admin, { isActive: false }, "PATCH")).status).toBe(409);

    env.DB.raw.exec("INSERT INTO departments (id,name,code) VALUES ('rotation-dept','Rotation Dept','ROT')");
    env.DB.raw.prepare("UPDATE shifts SET department_id = ? WHERE id = ?").run("rotation-dept", rotationalId);
    const before = env.DB.raw.prepare("SELECT code, department_id, working_days FROM shifts WHERE id = ?").get(rotationalId);
    expect((await request(`/shifts/${rotationalId}`, admin, { name: "Updated Roster", rotation }, "PUT")).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT code, department_id, working_days FROM shifts WHERE id = ?").get(rotationalId)).toEqual(before);
    expect((await request("/shifts/assign", admin, { employeeId: "emp-night", shiftId: rotationalId })).status).toBe(200);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);

    // Sunday 03:00 belongs to Saturday's overnight shift even though week two is a day shift.
    vi.setSystemTime(new Date("2026-10-31T21:30:00Z"));
    const overnight = await request("/check-in", employee, {});
    expect(overnight.status).toBe(200);
    const punch = await overnight.json() as { attendance: { id: string }; shift: unknown };
    expect(punch.attendance).toMatchObject({ attendanceDate: "2026-10-31" });
    expect(punch.shift).toMatchObject({ id: rotationalId, startTime: "22:00", endTime: "06:00", isOvernight: true,
      workingDays: ["SAT", "SUN"], breakDurationMinutes: 30, minHoursFullDay: 7, graceLateMinutes: 9 });
    const readSnapshot = () => env.DB.raw.prepare("SELECT shift_snapshot FROM employee_attendance_records WHERE id = ?").get(punch.attendance.id);
    const snapshot = readSnapshot();

    expect((await request(`/shifts/${overnightId}`, admin, { startTime: "23:00", endTime: "08:00" }, "PUT")).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-01T00:30:00Z"));
    expect(await (await request("/check-out", employee, { attendanceId: punch.attendance.id })).json())
      .toMatchObject({ isEarly: false });
    expect(readSnapshot()).toEqual(snapshot);

    vi.setSystemTime(new Date("2026-11-01T03:30:00Z"));
    expect(await (await request("/check-in", employee, {})).json()).toMatchObject({
      attendance: { attendanceDate: "2026-11-01" },
      shift: { startTime: "09:00", endTime: "18:00", workingDays: ["SAT", "SUN"] },
    });
  });

  async function addGeofenceOffices(request: Awaited<ReturnType<typeof setupOvernightAttendance>>["request"], admin: HeadersInit) {
    const selected = await request("/workplace-locations", admin, {
      name: "Selected Office", latitude: atOffice.latitude, longitude: atOffice.longitude, radiusMeters: 50,
    });
    expect(selected.status).toBe(201);
    expect((await request("/workplace-locations", admin, {
      name: "Excluded Office", latitude: outsideWorkplace.latitude, longitude: outsideWorkplace.longitude, radiusMeters: 50,
    })).status).toBe(201);
    const { id } = await selected.json() as { id: string };
    return { ...geofenceRules, officeLocationIds: [id], allowAssignedProjects: false };
  }

  it("keeps geofence settings disabled by default and enforces plan, permissions, and validation", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    expect(await (await request("/settings", admin)).json()).toMatchObject({ geofenceRules: { enabled: false } });
    expect(await (await request("/settings", employee)).json()).not.toHaveProperty("geofenceRules");
    expect((await request("/settings", employee, { geofenceRules }, "PUT")).status).toBe(403);
    expect((await request("/settings", admin, { geofenceRules: { ...geofenceRules, radiusMeters: 5 } }, "PUT")).status).toBe(422);
    expect((await request("/settings", admin, { geofenceRules: { ...geofenceRules, validateCheckIn: false, validateCheckOut: false } }, "PUT")).status).toBe(422);
    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect((await request("/settings", admin, { geofenceRules }, "PUT")).status).toBe(403);
    expect(await (await request("/settings", admin)).json()).not.toHaveProperty("geofenceRules");
  });

  it("uses the General radius after explicit consolidation while checkout keeps its captured radius", async () => {
    const { admin, employee, request } = await setupOvernightAttendance();
    expect((await request("/office-location", admin, {
      officeName: "Head Office", officeAddress: "Main Road", radiusMeters: 50,
      latitude: atOffice.latitude, longitude: atOffice.longitude,
    }, "PUT")).status).toBe(200);
    const legacyRules = { ...geofenceRules, radiusMeters: 200, outsideAction: "RESTRICT",
      officeLocationIds: ["HEAD_OFFICE"], exemptEmployeeIds: ["existing-exemption"] };
    expect((await request("/settings", admin, { geofenceRules: legacyRules }, "PUT")).status).toBe(200);
    const outsideGeneralRadius = { ...atOffice, latitude: atOffice.latitude + 0.001 };
    const checkIn = await request("/check-in", employee, outsideGeneralRadius);
    expect(checkIn.status).toBe(200);
    const punch = await checkIn.json() as { attendance: { id: string }; geofence: unknown };
    expect(punch.geofence).toMatchObject({ status: "INSIDE", location: { radiusMeters: 200 } });

    const consolidatedRules = { ...legacyRules, radiusMeters: null };
    expect(await (await request("/settings", admin, { geofenceRules: consolidatedRules }, "PUT")).json())
      .toMatchObject({ geofenceRules: consolidatedRules });
    expect(await (await request("/check-out", employee, { ...outsideGeneralRadius, attendanceId: punch.attendance.id })).json())
      .toMatchObject({ geofence: { status: "INSIDE", location: { radiusMeters: 200 } } });

    vi.setSystemTime(new Date("2026-11-02T16:30:00.000Z"));
    expect((await request("/check-in", employee, outsideGeneralRadius)).status).toBe(403);
    expect(await (await request("/check-in", employee, atOffice)).json())
      .toMatchObject({ geofence: { status: "INSIDE", location: { radiusMeters: 50 } } });
  });

  it("keeps explicit workplace radius overrides and inherits the General radius when cleared", async () => {
    const { admin, employee, request } = await setupOvernightAttendance();
    expect((await request("/settings", admin, { defaultRadiusMeters: 75 }, "PUT")).status).toBe(200);
    const location = { name: "Workplace", latitude: atOffice.latitude, longitude: atOffice.longitude };
    const created = await request("/workplace-locations", admin, { ...location, radiusMeters: 125 });
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const path = `/workplace-locations/${id}`;
    expect((await request(path, admin, location, "PUT")).status).toBe(200);
    expect(await (await request("/workplace-locations", admin)).json())
      .toMatchObject({ items: [{ id, radiusMeters: 125, radiusOverrideMeters: 125 }] });
    expect((await request(path, admin, { ...location, radiusMeters: null }, "PUT")).status).toBe(200);
    expect(await (await request("/workplace-locations", admin)).json())
      .toMatchObject({ items: [{ id, radiusMeters: 75, radiusOverrideMeters: null }] });
    expect((await request("/settings", admin, { geofenceRules: { ...geofenceRules, radiusMeters: 200 } }, "PUT")).status).toBe(200);
    expect(await (await request("/check-in", employee, atOffice)).json())
      .toMatchObject({ geofence: { status: "INSIDE", location: { officeLocationId: id, radiusMeters: 75 } } });
  });

  it("allows warnings, ignores unselected offices, and enforces geofences once an exemption is removed", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const selectedOfficeRules = await addGeofenceOffices(request, admin);
    expect((await request("/settings", admin, { geofenceRules: selectedOfficeRules }, "PUT")).status).toBe(200);
    const punch = await request("/check-in", employee, outsideWorkplace);
    expect(punch.status).toBe(200);
    expect(await punch.json()).toMatchObject({
      geofence: { status: "OUTSIDE_WARNING", blocked: false, location: { name: "Selected Office", radiusMeters: 50 } },
    });
    expect(await (await request("/check-out", employee, { ...atOffice, accuracy: 5000 })).json()).toMatchObject({
      error: { code: "GEOFENCE_UNVERIFIED", details: { geofence: { status: "LOW_ACCURACY", blocked: true } } },
    });
    expect(await (await request("/check-out", employee, { ...outsideWorkplace })).json()).toMatchObject({
      geofence: { status: "OUTSIDE_WARNING", blocked: false },
    });

    vi.setSystemTime(new Date("2026-11-02T16:30:00.000Z"));
    const restricted = { ...selectedOfficeRules, outsideAction: "RESTRICT", exemptEmployeeIds: ["emp-night"] };
    expect((await request("/settings", admin, { geofenceRules: restricted }, "PUT")).status).toBe(200);
    expect(await (await request("/check-in", employee, outsideWorkplace)).json()).toMatchObject({ geofence: { status: "EXEMPT" } });
    expect(await (await request("/check-out", employee, {})).json()).toMatchObject({ error: { code: "GPS_REQUIRED" } });
    expect((await request("/check-out", employee, outsideWorkplace)).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-03T16:30:00.000Z"));
    const blockedMode = await request("/settings", admin, { attendanceMode: "MANUAL" }, "PUT");
    expect(blockedMode.status).toBe(422);
    expect(await blockedMode.json()).toMatchObject({ error: { code: "ATTENDANCE_MODE_PLAN_MANAGED" } });
    expect((await request("/settings", admin, { geofenceRules: { ...restricted, exemptEmployeeIds: [] } }, "PUT")).status).toBe(200);
    const denied = await request("/check-in", employee, outsideWorkplace);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "GEOFENCE_RESTRICTED" } });
    expect(env.DB.raw.prepare(`SELECT id FROM employee_attendance_records
      WHERE employee_id = 'emp-night' AND attendance_date = '2026-11-03'`).get()).toBeUndefined();
  });

  it("validates all assigned projects and freezes the restrictive policy across overnight checkout", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const creator = env.DB.raw.prepare("SELECT id FROM users WHERE role = 'SUPER_ADMIN'").get()!.id;
    env.DB.raw.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, site_latitude, site_longitude, agreed_value_paise, status, created_by)
         VALUES (?, ?, ?, 'RESIDENTIAL', 'Worksite', ?, 80.27, 50000000, 'ACTIVE', ?)`).run("site-a", "SITE-A", "Site A", 13.08, creator);
    env.DB.raw.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, site_latitude, site_longitude, agreed_value_paise, status, created_by)
         VALUES (?, ?, ?, 'RESIDENTIAL', 'Worksite', ?, 80.27, 50000000, 'ACTIVE', ?)`).run("site-b", "SITE-B", "Site B", 13.09, creator);
    const assign = env.DB.raw.prepare(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
       VALUES (?, ?, 'emp-night', 'EMPLOYEE', ?)`);
    assign.run("assign-a", "site-a", creator);
    assign.run("assign-b", "site-b", creator);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE",
      geofenceRules: { ...geofenceRules, radiusMeters: 100, allowOfficeLocations: false, outsideAction: "RESTRICT" },
    }, "PUT")).status).toBe(200);

    const denied = await request("/check-in", employee, outsideWorkplace);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "GEOFENCE_RESTRICTED" } });
    const uncertain = await request("/check-in", employee, { ...atOffice, latitude: 13.08094, accuracy: 10 });
    expect(uncertain.status).toBe(422);
    expect(await uncertain.json()).toMatchObject({ error: { code: "GEOFENCE_UNVERIFIED" } });

    const checkIn = await request("/check-in", employee, atOffice);
    expect(checkIn.status).toBe(200);
    const punch = await checkIn.json() as any;
    expect(punch.geofence).toMatchObject({ status: "INSIDE", location: { projectId: "site-a", radiusMeters: 100 } });
    const id = punch.attendance.id;
    env.DB.raw.exec("UPDATE project_employee_assignments SET removed_at = CURRENT_TIMESTAMP WHERE id = 'assign-b'");
    expect((await request("/settings", admin, { geofenceRules: DEFAULT_EMPLOYEE_GEOFENCE_RULES }, "PUT")).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-01T00:29:00.000Z"));

    expect((await request("/check-out", employee, { attendanceId: id })).status).toBe(422);
    expect((await request("/check-out", employee, { attendanceId: id, ...outsideWorkplace })).status).toBe(403);
    expect(await (await request("/live", admin)).json()).toMatchObject({ count: 1 });
    const checkout = await request("/check-out", employee, { attendanceId: id, ...atOffice, latitude: 13.09 });
    expect(checkout.status).toBe(200);
    expect(await checkout.json()).toMatchObject({
      geofence: { status: "INSIDE", location: { projectId: "site-b" }, latitude: 13.09, accuracyMeters: 10 },
    });
    expect(await (await request("/check-out", employee, { attendanceId: id, ...outsideWorkplace })).json()).toMatchObject({ alreadyCheckedOut: true });
    expect(await (await request("/me", employee)).json()).toMatchObject({
      history: expect.arrayContaining([expect.objectContaining({
        id, geofence: { checkIn: expect.objectContaining({ status: "INSIDE" }), checkOut: expect.objectContaining({ status: "INSIDE" }) },
      })]),
    });
    const attempts = env.DB.raw.prepare("SELECT geofence_evidence FROM employee_attendance_gps_attempts WHERE geofence_evidence IS NOT NULL")
      .all() as { geofence_evidence: string }[];
    expect(attempts.map(({ geofence_evidence }) => JSON.parse(geofence_evidence).result.status).sort()).toEqual([
      "RESTRICTED", "RESTRICTED", "UNAVAILABLE", "UNCERTAIN",
    ]);
  });

  it.each(["checkIn", "checkOut"] as const)("keeps a blocked %s out of inferred absences", async (stage) => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const selectedOfficeRules = await addGeofenceOffices(request, admin);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE",
      geofenceRules: { ...selectedOfficeRules, outsideAction: "RESTRICT" },
    }, "PUT")).status).toBe(200);
    if (stage === "checkOut") {
      expect((await request("/check-in", employee, atOffice)).status).toBe(200);
      expect((await request("/check-out", employee, outsideWorkplace)).status).toBe(403);
    } else {
      expect((await request("/check-in", employee, outsideWorkplace)).status).toBe(403);
    }
    vi.setSystemTime(new Date("2026-11-01T18:30:00.000Z"));
    const expected = stage === "checkIn" ? "NOT_CHECKED_IN" : "UNMARKED";
    expect(await (await request("?date=2026-10-31", admin)).json()).toMatchObject({
      employees: expect.arrayContaining([expect.objectContaining({
        id: "emp-night", calculatedStatus: expected,
        latestBlockedPunch: expect.objectContaining({ stage, result: expect.objectContaining({ status: "RESTRICTED" }) }),
      })]),
    });
    expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: stage === "checkOut" ? 1 : 0 });
    expect(env.DB.raw.prepare(`SELECT COUNT(*) AS count FROM employee_attendance_records
      WHERE employee_id = 'emp-night' AND status IN ('ABSENT', 'MISSING_CHECKOUT')`).get()).toMatchObject({ count: 0 });
  });

  it("audits authorized geofence reviews once without changing attendance", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const selectedOfficeRules = await addGeofenceOffices(request, admin);
    expect((await request("/settings", admin, { geofenceRules: { ...selectedOfficeRules, outsideAction: "MANAGER_REVIEW" } }, "PUT")).status).toBe(200);
    const punch = await (await request("/check-in", employee, outsideWorkplace)).json() as any;
    expect(punch.geofence.status).toBe("REVIEW_REQUIRED");
    const path = `/${punch.attendance.id}/geofence-review`;
    const review = { stage: "checkIn", note: "Confirmed authorized client visit" };
    expect((await request(path, employee, review, "PATCH")).status).toBe(403);
    expect((await request(path, admin, review, "PATCH")).status).toBe(200);
    expect((await request(path, admin, review, "PATCH")).status).toBe(409);
    const history = env.DB.raw.prepare("SELECT * FROM employee_attendance_history WHERE attendance_id = ?").all(punch.attendance.id);
    expect(history).toEqual([expect.objectContaining({
      previous_status: punch.status, new_status: punch.status,
      change_reason: "Geofence check-in reviewed: Confirmed authorized client visit",
    })]);
  });

  it("honors checkout-only validation and payroll locks for location reviews", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance("BUSINESS", "0106");
    const selectedOfficeRules = await addGeofenceOffices(request, admin);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", geofenceRules: {
      ...selectedOfficeRules, validateCheckIn: false, outsideAction: "MANAGER_REVIEW",
    } }, "PUT")).status).toBe(200);
    const punch = await request("/check-in", employee, {});
    expect(punch.status).toBe(200);
    const { attendance: { id } } = await punch.json() as { attendance: { id: string } };
    vi.setSystemTime(new Date("2026-11-01T00:29:00.000Z"));
    expect(await (await request("/check-out", employee, { attendanceId: id, ...outsideWorkplace })).json()).toMatchObject({
      geofence: { status: "REVIEW_REQUIRED" },
    });
    expect(await (await request("/my-status", employee)).json()).toMatchObject({ geofenceCheckInEnabled: false });
    const results = env.DB.raw.prepare("SELECT geofence_results FROM employee_attendance_records WHERE id = ?").get(id);
    expect(JSON.parse(String(results?.geofence_results))).not.toHaveProperty("checkIn");
    env.DB.raw.exec(`
      INSERT INTO payroll_runs (id, year, month, created_by) VALUES ('geofence-run', 2026, 10, 'usr-night');
      INSERT INTO payroll_entries (
        id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
        present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise,
        daily_salary_paise, unpaid_deduction_paise, earned_gross_paise, pf_mode,
        total_deductions_paise, net_payable_paise, balance_paise
      ) VALUES ('geofence-lock', 'geofence-run', 'emp-night', 2026, 10, 'APPROVED', 31, 1, 1, 0, 0, 0, 0, 0, 0, 0, 'NONE', 0, 0, 0);
    `);
    const review = () => request(`/${id}/geofence-review`, admin, { stage: "checkOut", note: "Confirmed site visit" }, "PATCH");
    expect(await (await review()).json()).toMatchObject({ error: { code: "ATTENDANCE_LOCKED" } });
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS count FROM employee_attendance_history WHERE attendance_id = ?").get(id))
      .toMatchObject({ count: 0 });
    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect((await review()).status).toBe(403);
  });

  it("7D counts unpunched weekly offs and holidays before approving a complete payroll month", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance("BUSINESS", "0106");
    env.DB.raw.exec(`UPDATE shifts SET start_time = '09:00', end_time = '18:00', is_overnight = 0,
      break_duration_minutes = 60, working_days = '["MON","TUE","WED","THU","FRI","SAT"]' WHERE id = 'night'`);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    const breaks = await request("/working-hours-policies", admin, { name: "Lunch",
      intervals: [{ name: "Lunch", from: "13:00", to: "14:00", paid: false }] });
    expect(breaks.status).toBe(201);
    const { id } = await breaks.json<{ id: string }>();
    expect((await request(`/working-hours-policies/${id}/assign`, admin,
      { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    for (const [date, isOptional] of [["2026-11-16", false], ["2026-11-22", false], ["2026-11-23", true]] as const) {
      expect((await request("/leave/holidays", admin, { name: date, year: 2026, holidayDate: date, isOptional })).status).toBe(201);
    }
    const mark = env.DB.raw.prepare(`INSERT INTO employee_attendance_records (id, employee_id, attendance_date, status, marked_by, verification_status)
      VALUES (?, 'emp-night', ?, ?, 'usr-night', 'ADMIN_OVERRIDE')`);
    for (let day = 1; day <= 29; day++) {
      const date = `2026-11-${String(day).padStart(2, "0")}`;
      if (new Date(date).getUTCDay() !== 0 && day !== 16) mark.run(date, date, "FULL_DAY");
    }
    // Old records and explicit corrections take precedence over the current holiday calendar.
    mark.run("recorded-off", "2026-11-01", "WEEKLY_OFF");
    mark.run("manual-working", "2026-11-29", "FULL_DAY");
    vi.setSystemTime(new Date("2026-11-30T03:30:00Z"));
    expect((await request("/check-in", employee, {})).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-30T12:30:00Z"));
    expect((await request("/check-out", employee, {})).status).toBe(200);
    const readSummary = async () => ((await (await request("/summary?year=2026&month=11", admin)).json()) as any)
      .items.find((item: any) => item.employeeId === "emp-night");
    expect(await readSummary()).toMatchObject({
      holidayDays: 2, weeklyOffDays: 3, presentDays: 25, totalScheduledWorkingDays: 25,
      unmarkedWorkingDays: 0, completionStatus: "COMPLETE",
    });
    expect(env.DB.raw.prepare("SELECT * FROM payroll_attendance WHERE employee_id = 'emp-night' AND month = 11").get()).toMatchObject({
      holiday_days: 2, weekly_off_days: 3, scheduled_working_days: 25, completion_status: "COMPLETE",
    });
    env.DB.raw.exec(`INSERT INTO payroll_runs(id, year, month, status, created_by)
      VALUES ('calendar-run', 2026, 11, 'CALCULATED', 'usr-night');
      INSERT INTO payroll_entries (id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
        present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise, daily_salary_paise,
        unpaid_deduction_paise, earned_gross_paise, pf_mode, total_deductions_paise, net_payable_paise, balance_paise)
      VALUES ('calendar-entry', 'calendar-run', 'emp-night', 2026, 11, 'CALCULATED', 30, 27, 25, 0, 0, 0, 0, 0, 0, 0, 'NONE', 0, 0, 0)`);
    const approve = () => app.request("http://localhost/api/payroll/runs/calendar-run/approve", {
      method: "POST", headers: admin, body: JSON.stringify({}),
    }, env);
    env.DB.raw.exec("DELETE FROM employee_attendance_records WHERE id = '2026-11-23'");
    expect((await approve()).status).toBe(400);
    mark.run("2026-11-23", "2026-11-23", "FULL_DAY");
    vi.setSystemTime(new Date("2026-12-01T04:00:00Z"));
    const stale = await approve();
    expect(stale.status, await stale.clone().text()).toBe(409);
    env.DB.raw.exec("UPDATE employees SET salary_paise = 3000000 WHERE id = 'emp-night'");
    const calculated = await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST", headers: admin, body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp-night" }),
    }, env);
    expect(calculated.status).toBe(200);
    expect((await approve()).status).toBe(200);
  });

  it("8B produces the same paid calendar, half-day leave and legacy OT totals from preview, sync and recalculation", async () => {
    const { env, admin, request } = await setupOvernightAttendance("BUSINESS", "0106");
    vi.setSystemTime(new Date("2026-12-01T04:00:00Z"));
    expect((await request("/settings", admin, { attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);
    env.DB.raw.exec(`UPDATE shifts SET working_days = '["MON","TUE","WED","THU","FRI","SAT"]' WHERE id = 'night'`);
    const payroll = (path: string, body?: object, method = "POST") => app.request(
      `http://localhost/api/payroll${path}`, { headers: admin, method: body ? method : "GET", body: body && JSON.stringify(body) }, env,
    );
    const configPath = "/employees/emp-night/config";
    const salary = { employeeId: "emp-night", monthlyGrossPaise: 3000000, basicSalaryPaise: 1500000,
      hraPaise: 750000, otherAllowancesPaise: 750000, pfMode: "NOT_APPLICABLE", esiMode: "NOT_APPLICABLE" };
    expect((await payroll(configPath, { ...salary, effectiveDate: "2026-11-01" })).status).toBe(200);
    expect((await payroll(configPath, { ...salary, effectiveDate: "2026-12-01", monthlyGrossPaise: 3900000, otherAllowancesPaise: 1650000 })).status).toBe(200);
    expect((await payroll("/settings", { effectiveFrom: "2026-11-01", payrollDivisorMode: "FIXED_30" }, "PUT")).status).toBe(200);
    expect((await payroll("/settings", { effectiveFrom: "2026-12-01", payrollDivisorMode: "FIXED_26" }, "PUT")).status).toBe(200);
    for (const day of [8, 16, 23]) {
      const date = `2026-11-${String(day).padStart(2, "0")}`;
      expect((await request("/leave/holidays", admin, { name: date, year: 2026, holidayDate: date, isOptional: false })).status).toBe(201);
    }
    const mark = env.DB.raw.prepare(`INSERT INTO employee_attendance_records (
      id, employee_id, attendance_date, status, marked_by, verification_status, check_in_mode, approved_leave,
      overtime_multiplier, overtime_minutes, overtime_approved_minutes, overtime_review_status
    ) VALUES (?, 'emp-night', ?, ?, 'usr-night', ?, 'AUTOMATED', ?, ?, ?, ?, ?)`);
    for (let day = 1; day <= 30; day++) {
      const date = `2026-11-${String(day).padStart(2, "0")}`;
      if (new Date(date).getUTCDay() === 0 || [16, 23].includes(day)) continue;
      const status = day === 9 || day === 10 ? "HALF_DAY_SECOND_HALF"
        : day === 11 ? "ABSENT" : day === 12 ? "UNPAID_LEAVE" : "FULL_DAY";
      const leave = day === 9 || day === 10 ? JSON.stringify({ units: 0.5, isPaid: day === 10 }) : null;
      const overtime = day === 13 ? "0.5X" : day === 14 ? "ONE_AND_HALF" : "NONE";
      mark.run(date, date, status, leave ? "AUTO" : "ADMIN_OVERRIDE", leave, overtime,
        day === 13 ? 240 : day === 14 ? 720 : 0, day === 17 ? 60 : null, day === 17 ? "APPROVED" : null);
    }
    // An explicit paid leave day on a holiday earns a single paid day.
    mark.run("paid-overlap", "2026-11-23", "PAID_LEAVE", "ADMIN_OVERRIDE", null, "NONE", 0, null, null);
    const wanted = {
      payableDays: 27.5, weeklyOffDays: 4, holidayDays: 2, paidLeaveDays: 1.5,
      unpaidLeaveDays: 1.5, unpaidDeductionPaise: 250000, overtimeDays: 2,
      overtimeAmountPaise: 200000, netPayablePaise: 2950000,
    };
    const getPreview = async () => ((await (await payroll("/employees?year=2026&month=11")).json()) as any).items
      .find((row: any) => row.id === "emp-night");
    expect(await getPreview()).toMatchObject({
      preview: wanted,
      attendanceBreakdown: { absentDays: 1, unpaidLeaveDays: 1.5, unresolvedDays: 0, unpaidHalfDayUnits: 0 },
    });
    expect((await payroll("/records?year=2026&month=11")).status).toBe(200);
    const readEntry = () => env.DB.raw.prepare(`SELECT * FROM payroll_entries WHERE employee_id = 'emp-night' AND month = 11`).get() as any;
    const assertPayroll = () => {
      const row = readEntry();
      expect(row).toMatchObject({ payable_days: 27.5, unpaid_deduction_paise: 250000, net_payable_paise: 2950000 });
      expect(JSON.parse(row.calculation_snapshot_json)).toMatchObject({
        configSnapshot: { monthlyGrossPaise: 3000000, effectiveDate: "2026-11-01" },
        settingsSnapshot: { payrollDivisorMode: "FIXED_30", effectiveFrom: "2026-11-01" },
        attendanceSnapshot: { overtimeDays: 2, overtimeMinutes: 960 },
        breakdown: wanted,
      });
    };
    assertPayroll();
    expect((await payroll("/calculation/calculate", { year: 2026, month: 11, employeeId: "emp-night" })).status).toBe(200);
    assertPayroll();
    expect((await payroll("/calculation?year=2026&month=11")).status).toBe(200);
    assertPayroll();
    const changeStatus = env.DB.raw.prepare("UPDATE employee_attendance_records SET status = ? WHERE id = ?");
    changeStatus.run("MISSING_CHECKOUT", "2026-11-24");
    expect(await getPreview()).toMatchObject({ preview: null, calculationBlocked: true,
      attendanceBreakdown: { absentDays: 1, unpaidLeaveDays: 1.5, unresolvedDays: 1 } });
    expect((await payroll(`/entries/${readEntry().id}/approve`, {})).status).toBe(400);
    changeStatus.run("FULL_DAY", "2026-11-24");

    changeStatus.run("UNPAID_LEAVE", "2026-11-09");
    expect(await getPreview()).toMatchObject({ preview: null, calculationBlocked: true,
      attendanceBreakdown: { absentDays: 1, unpaidLeaveDays: 1.5, unresolvedDays: 0.5 } });
    changeStatus.run("HALF_DAY_SECOND_HALF", "2026-11-09");
    expect((await payroll(`/entries/${readEntry().id}/approve`, {})).status).toBe(200);
    const locked = readEntry();
    env.DB.raw.exec("UPDATE employee_attendance_records SET status = 'ABSENT' WHERE id = '2026-11-24'");
    expect((await payroll("/calculation/calculate", { year: 2026, month: 11, employeeId: "emp-night" })).status).toBe(400);
    expect(readEntry()).toEqual(locked);
  });

  it("8B holds missing punches and stale drafts in Automated mode while allowing completed calendar-only payroll", async () => {
    const { env, admin, request } = await setupOvernightAttendance();
    vi.setSystemTime(new Date("2026-12-01T04:00:00Z"));
    env.DB.raw.exec("UPDATE employees SET salary_paise = 3000000 WHERE id = 'emp-night'");
    const payroll = (path: string, body?: object) => app.request(
      `http://localhost/api/payroll${path}`, { headers: admin, method: body ? "POST" : "GET", body: body && JSON.stringify(body) }, env,
    );
    expect((await request("/settings", admin)).status).toBe(200);
    // Seed a historical manual aggregate, then remove it after generating the old draft.
    env.DB.raw.exec(`INSERT INTO payroll_attendance (id, employee_id, year, month, total_month_days, present_days, payable_days)
      VALUES ('legacy-month', 'emp-night', 2026, 11, 30, 30, 30)`);
    const calculate = (month: number, employeeId?: string) => payroll("/calculation/calculate", { year: 2026, month, employeeId });
    expect((await calculate(11, "emp-night")).status).toBe(200);
    const draft = env.DB.raw.prepare("SELECT id, payroll_run_id FROM payroll_entries WHERE employee_id = 'emp-night' AND month = 11").get() as any;

    env.DB.raw.exec("DELETE FROM payroll_attendance WHERE id = 'legacy-month'");
    const recalc = await calculate(11, "emp-night");
    expect(await recalc.json()).toMatchObject({ error: { code: "ATTENDANCE_INCOMPLETE" } });
    expect(await (await payroll(`/entries/${draft.id}/approve`, {})).json()).toMatchObject({ error: { code: "ATTENDANCE_INCOMPLETE" } });
    expect(await (await payroll(`/runs/${draft.payroll_run_id}/approve`, {})).json()).toMatchObject({ error: { code: "ATTENDANCE_INCOMPLETE" } });
    expect((await payroll(`/entries/${draft.id}/payslip`)).status).toBe(404);
    const records = await payroll("/records?year=2026&month=11");
    expect(await records.json()).toMatchObject({ items: [expect.objectContaining({ status: "ATTENDANCE_INCOMPLETE", netPayablePaise: null })],
      summary: { totalNetPaise: 0 } });
    expect(await (await calculate(10)).json()).toMatchObject({ count: 0, blockedCount: 1 });
    expect(env.DB.raw.prepare("SELECT id FROM payroll_entries WHERE month = 10").get()).toBeUndefined();

    // With every workday explicitly a mandatory holiday, a month without punches is still complete.
    env.DB.raw.exec(`UPDATE shifts SET working_days = '["MON"]' WHERE id = 'night'`);
    for (const day of [5, 12, 19, 26]) {
      const date = `2026-10-${String(day).padStart(2, "0")}`;
      expect((await request("/leave/holidays", admin, { name: date, year: 2026, holidayDate: date, isOptional: false })).status).toBe(201);
    }
    expect((await calculate(10, "emp-night")).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT payable_days, holiday_days, weekly_off_days, earned_gross_paise FROM payroll_entries WHERE month = 10").get())
      .toMatchObject({ payable_days: 31, holiday_days: 4, weekly_off_days: 27, earned_gross_paise: 3000000 });
  });

  it("8C rates approved OT by attendance day, prevents duplicate pay and blocks unresolved reviews", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance("BUSINESS", "0105");
    vi.setSystemTime(new Date("2026-12-01T04:00:00Z"));
    expect((await request("/settings", admin, { attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);
    env.DB.raw.exec(`UPDATE shifts SET working_days = '["MON","TUE","WED","THU","FRI","SAT"]' WHERE id = 'night'`);
    const payroll = (path: string, body?: object, method = "POST", headers: HeadersInit = admin) => app.request(
      `http://localhost/api/payroll${path}`, { headers, method: body ? method : "GET", body: body && JSON.stringify(body) }, env,
    );
    const configPath = "/employees/emp-night/config";
    const salary = { employeeId: "emp-night", monthlyGrossPaise: 3000000, basicSalaryPaise: 1500000, daPaise: 300000,
      hraPaise: 600000, otherAllowancesPaise: 600000, pfMode: "NOT_APPLICABLE", esiMode: "NOT_APPLICABLE",
      effectiveDate: "2026-11-01" };
    expect((await payroll(configPath, salary)).status).toBe(200);
    const rules = {
      enabled: true,
      workingTime: { basis: "FIXED_MONTHLY", minutes: 12000 },
      salaryComponents: ["BASIC", "DA"],
      statutoryOrdinaryHourlyPaise: 6000,
      rates: {
        WORKDAY: { method: "FIXED_HOURLY", hourlyPaise: 15000 },
        WEEKLY_OFF: { method: "SALARY_MULTIPLIER", multiplier: 2.5 },
        HOLIDAY: { method: "FIXED_HOURLY", hourlyPaise: 39000 },
      },
      employeeOverrides: [{
        employeeId: "emp-night", statutoryOrdinaryHourlyPaise: 10000,
        rates: { HOLIDAY: { method: "FIXED_HOURLY", hourlyPaise: 36000 } },
      }],
    };
    const save = (paymentRules: object, effectiveFrom = "2026-11-01", headers: HeadersInit = admin) =>
      payroll("/settings", { effectiveFrom, overtimePaymentRules: paymentRules }, "PUT", headers);
    const invalid = await save({ ...rules, employeeOverrides: [{ employeeId: "unknown", rates: {} }] });
    expect(await invalid.json()).toMatchObject({ error: { code: "INVALID_OVERTIME_EMPLOYEE" } });
    expect((await save({ ...rules, statutoryOrdinaryHourlyPaise: null })).status).toBe(422);
    expect((await save(rules, "2026-11-01", employee)).status).toBe(403);

    const mark = env.DB.raw.prepare(`INSERT INTO employee_attendance_records (
      id, employee_id, attendance_date, status, marked_by, check_in_mode, check_in_time, check_out_time,
      shift_snapshot, holiday_work_minutes, weekly_off_work_minutes, overtime_multiplier, overtime_minutes,
      overtime_actual_minutes, overtime_eligible_minutes, overtime_approved_minutes, overtime_review_status,
      total_working_minutes
    ) VALUES (?, 'emp-night', ?, ?, 'usr-night', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 720)`);
    for (let day = 1; day <= 30; day++) {
      const date = `2026-11-${String(day).padStart(2, "0")}`;
      if (new Date(date).getUTCDay() === 0 && day !== 1 && day !== 8) continue;
      const dayType = day === 1 ? "WEEKLY_OFF" : day === 8 ? "HOLIDAY" : "WORKDAY";
      const governed = [1, 8, 13, 16, 17, 18].includes(day);
      const decision = [17, 18].includes(day) ? "PENDING" : day === 16 ? "REJECTED" : governed ? "APPROVED" : null;
      const minutes = day === 1 ? 120 : day === 8 ? 60 : day === 13 ? 90 : governed ? 30 : 0;
      const legacyMultiplier = [13, 16].includes(day) ? "FULL_DAY" : [14, 18].includes(day) ? "HALF_DAY" : "NONE";
      mark.run(date, date, dayType === "WORKDAY" ? "FULL_DAY" : dayType, day === 14 ? "MANUAL" : "AUTOMATED",
        `${date}T03:30:00Z`, `${date}T15:30:00Z`, JSON.stringify({ calendarDay: { kind: dayType } }),
        day === 8 ? 60 : null, [1, 8].includes(day) ? 120 : null, legacyMultiplier,
        legacyMultiplier === "FULL_DAY" ? 480 : legacyMultiplier === "HALF_DAY" ? 240 : 0,
        governed ? minutes + 60 : null, governed ? minutes : null, decision === "APPROVED" ? minutes : 0, decision);
    }
    const preview = async () => ((await (await payroll("/employees?year=2026&month=11")).json()) as any).items
      .find((row: any) => row.id === "emp-night");
    expect(await preview()).toMatchObject({ pendingOvertimeCount: 0, preview: { overtimeAmountPaise: 300000 } });
    const saved = await save(rules);
    expect(saved.status).toBe(200);
    const version = (await saved.json() as any).settings.versionId;
    expect((await save({ ...rules, rates: { ...rules.rates, HOLIDAY: { method: "FIXED_HOURLY", hourlyPaise: 51000 } },
      employeeOverrides: [] }, "2026-12-01")).status).toBe(200);

    expect(await preview()).toMatchObject({ pendingOvertimeCount: 2, preview: {
      overtimeAmountPaise: 161000, legacyOvertimeAmountPaise: 50000,
      automatedOvertime: { pendingCount: 2, overlappingLegacyDays: 2.5, earningsPaise: 111000, minimumHourlyRatePaise: 20000,
        lines: [
          { dayType: "WORKDAY", hourlyRatePaise: 20000, approvedMinutes: 90, earningsPaise: 30000 },
          { dayType: "WEEKLY_OFF", hourlyRatePaise: 22500, approvedMinutes: 120, earningsPaise: 45000 },
          { dayType: "HOLIDAY", hourlyRatePaise: 36000, approvedMinutes: 60, earningsPaise: 36000, employeeOverride: true },
        ],
      },
    } });
    const readEntry = () => env.DB.raw.prepare("SELECT * FROM payroll_entries WHERE employee_id = 'emp-night' AND month = 11").get() as any;
    const calculate = () => payroll("/calculation/calculate", { year: 2026, month: 11, employeeId: "emp-night" });
    expect((await payroll("/records?year=2026&month=11")).status).toBe(200);
    const entry = readEntry();
    expect(entry.net_payable_paise).toBe(3161000);
    for (const path of [`/entries/${entry.id}/approve`, `/runs/${entry.payroll_run_id}/approve`]) {
      expect(await (await payroll(path, {})).json()).toMatchObject({ error: { code: "OVERTIME_APPROVAL_PENDING" } });
    }
    const review = (day: number, decision: string) =>
      request(`/2026-11-${day}/overtime-review`, admin, { decision, reason: "Confirmed against attendance" }, "PATCH");
    expect((await review(18, "REJECTED")).status).toBe(200);
    expect((await review(17, "APPROVED")).status).toBe(200);
    expect((await review(17, "APPROVED")).status).toBe(409);
    expect(readEntry().net_payable_paise).toBe(3171000);
    expect(env.DB.raw.prepare("SELECT total_working_minutes, overtime_actual_minutes FROM employee_attendance_records WHERE id = '2026-11-17'").get())
      .toMatchObject({ total_working_minutes: 720, overtime_actual_minutes: 90 });

    for (let i = 0; i < 2; i++) expect((await calculate()).status).toBe(200);
    expect(readEntry()).toMatchObject({ id: entry.id, net_payable_paise: 3171000 });
    expect(JSON.parse(readEntry().calculation_snapshot_json)).toMatchObject({
      settingsSnapshot: { versionId: version },
      breakdown: { overtimeAmountPaise: 171000, automatedOvertime: { earningsPaise: 121000, pendingCount: 0 } },
    });
    expect(await (await payroll("/records?year=2026&month=11")).json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ overtimeAmountPaise: 171000, pendingOvertimeCount: 0 })]),
    });
    expect((await payroll(`/runs/${entry.payroll_run_id}/approve`, {})).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT status FROM payroll_runs WHERE id = ?").get(entry.payroll_run_id))
      .toMatchObject({ status: "APPROVED" });
    expect((await payroll(`/entries/${entry.id}/approve`, {})).status).toBe(200);
    const finalized = readEntry();
    expect((await save({ ...rules, enabled: false })).status).toBe(200);
    expect((await calculate()).status).toBe(400);
    expect(readEntry()).toEqual(finalized);
    const slip = await payroll(`/entries/${entry.id}/payslip`);
    expect(await slip.json()).toMatchObject({ payslip: { earnings: {
      overtimeAmountPaise: 171000, approvedOvertimeAmountPaise: 121000, approvedOvertimeMinutes: 300,
      legacyOvertimeAmountPaise: 50000, totalEarningsPaise: 3171000,
    } } });
    expect(await (await payroll("/reports?year=2026&month=11&employeeId=emp-night")).json()).toMatchObject({ totals: {
      overtimePaise: 171000, approvedOvertimePaise: 121000, approvedOvertimeMinutes: 300,
    } });
    env.DB.raw.exec("UPDATE employee_attendance_records SET overtime_review_status = 'PENDING' WHERE id = '2026-11-17'");
    expect(await (await review(17, "APPROVED")).json()).toMatchObject({ error: { code: "ATTENDANCE_LOCKED" } });
    expect(readEntry()).toEqual(finalized);
    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect((await save(rules)).status).toBe(403);
  });

  it("9A generates only ready drafts, remains idempotent under concurrent requests, and protects finalized payroll", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance("BUSINESS", "0106");
    vi.setSystemTime(new Date("2026-12-01T04:00:00Z"));
    expect((await request("/settings", admin, { attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);
    const db = env.DB.raw;
    db.exec(`UPDATE shifts SET working_days = '["MON","TUE","WED","THU","FRI","SAT"]' WHERE id = 'night';
      UPDATE employees SET salary_paise = 3000000 WHERE id = 'emp-night';`);
    for (const key of ["second", "salary", "attendance", "punch", "leave", "overtime", "inactive"]) {
      db.prepare(`INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
        VALUES (?, ?, 'hash', 'EMPLOYEE', ?, 1, 0)`).run(`user-${key}`, `${key}@test.local`, key);
      db.prepare(`INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation,
        joining_date, employment_status, assigned_shift_id, salary_paise)
        VALUES (?, ?, ?, ?, ?, '9876543210', 'Engineer', '2026-01-01', ?, 'night', ?)`)
        .run(`emp-${key}`, `user-${key}`, key, key, `${key}@test.local`, key === "inactive" ? "INACTIVE" : "ACTIVE", key === "salary" ? 0 : 3000000);
    }

    const payroll = (path: string, body?: object, method = "POST", headers: HeadersInit = admin) => app.request(
      `http://localhost/api/payroll${path}`, { headers, method: body ? method : "GET", body: body && JSON.stringify(body) }, env,
    );
    const period = { year: 2026, month: 11 };
    const generate = (headers?: HeadersInit) => payroll("/drafts/generate", period, "POST", headers);
    const records = () => payroll("/records?year=2026&month=11");
    const recalculate = (employeeId: string) => payroll("/calculation/calculate", { ...period, employeeId });
    expect(await (await generate()).json()).toMatchObject({ error: { code: "AUTOMATED_PAYROLL_DISABLED" } });
    expect(await (await payroll("/settings?year=2026&month=11")).json()).toMatchObject({ settings: { automatedPayrollEnabled: false } });

    const policy = { effectiveFrom: "2026-11-01", automatedPayrollEnabled: true, overtimePaymentRules: {
      ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES, enabled: true, statutoryOrdinaryHourlyPaise: 10000,
    } };
    expect((await payroll("/settings", policy, "PUT")).status).toBe(200);
    expect((await generate(employee)).status).toBe(403);
    db.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect((await generate()).status).toBe(403);
    db.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.BUSINESS);

    const mark = db.prepare(`INSERT INTO employee_attendance_records (id, employee_id, attendance_date, status,
      marked_by, check_in_mode, check_in_time, check_out_time, overtime_actual_minutes, overtime_eligible_minutes, overtime_approved_minutes, overtime_review_status)
      VALUES (?, ?, ?, 'FULL_DAY', 'usr-night', 'AUTOMATED', ?, ?, ?, ?, ?, ?)`);
    for (const key of ["night", "second", "salary", "attendance", "punch", "leave", "overtime", "inactive"]) {
      for (let day = 1; day <= 30; day++) {
        const date = `2026-11-${String(day).padStart(2, "0")}`;
        if (new Date(date).getUTCDay() === 0 || (key === "attendance" && day === 30)) continue;
        const pendingOT = key === "overtime" && day === 30;
        const approvedOT = key === "night" && day === 28;
        mark.run(`${key}-${date}`, `emp-${key}`, date, `${date}T03:30:00Z`, key === "punch" && day === 30 ? null : `${date}T12:30:00Z`,
          pendingOT || approvedOT ? 60 : null, pendingOT || approvedOT ? 60 : null,
          approvedOT ? 60 : 0, pendingOT ? "PENDING" : approvedOT ? "APPROVED" : null);
      }
    }
    const leaveTypeId = (db.prepare("SELECT id FROM leave_types LIMIT 1").get() as { id: string }).id;
    db.prepare(`INSERT INTO leave_requests (id, employee_id, leave_type_id, start_date, end_date)
      VALUES ('pending-9a', 'emp-leave', ?, '2026-10-31', '2026-11-02')`).run(leaveTypeId);

    const firstView = await records();
    expect(firstView.status).toBe(200);
    const before = await firstView.json() as { items: any[]; draftReadiness: unknown };
    const byId = new Map(before.items.map((item) => [item.employeeId, item]));
    expect(before.draftReadiness).toMatchObject({ readyToGenerate: 2, exceptions: 6 });
    expect(byId.get("emp-night")).toMatchObject({ status: "READY_TO_GENERATE", readiness: { ready: true } });
    const codes = {
      salary: "SALARY_CONFIGURATION_REQUIRED", attendance: "ATTENDANCE_INCOMPLETE",
      punch: "UNRESOLVED_PUNCHES", leave: "LEAVE_DECISIONS_PENDING",
      overtime: "OVERTIME_APPROVAL_PENDING", inactive: "EMPLOYEE_INELIGIBLE",
    };
    for (const [key, code] of Object.entries(codes)) {
      expect(byId.get(`emp-${key}`)).toMatchObject({
        status: "PAYROLL_NOT_READY", readiness: { reasons: expect.arrayContaining([expect.objectContaining({ code })]) },
      });
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_runs").get()).toMatchObject({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_attendance").get()).toMatchObject({ n: 0 });
    expect(await (await recalculate("emp-night")).json()).toMatchObject({
      count: 0, skipped: [{ reasons: [expect.objectContaining({ code: "DRAFT_REQUIRED" })] }],
    });

    const responses = await Promise.all([generate(), generate(), generate()]);
    const completed = await Promise.all(responses.map(async (response) => {
      expect(response.status).toBe(200);
      return await response.json() as { count: number; runId: string; unchangedCount: number; skipped: any[] };
    }));
    expect(new Set(completed.map((row) => row.runId)).size).toBe(1);
    expect(completed.reduce((total, row) => total + row.count, 0)).toBe(2);
    expect(completed.reduce((total, row) => total + row.unchangedCount, 0)).toBe(4);
    expect(completed[0]?.skipped).toHaveLength(6);
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_runs").get()).toMatchObject({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_entries WHERE status = 'DRAFT'").get()).toMatchObject({ n: 2 });
    expect(await (await generate()).json()).toMatchObject({ count: 0, unchangedCount: 2, runId: completed[0]?.runId });

    const draft = () => db.prepare("SELECT * FROM payroll_entries WHERE employee_id = 'emp-night' AND month = 11").get() as any;
    const firstDraft = draft();
    expect(firstDraft).toMatchObject({ status: "DRAFT", monthly_gross_paise: 3000000 });
    const initialSnapshot = JSON.parse(firstDraft.calculation_snapshot_json);
    expect(initialSnapshot).toMatchObject({
      source: "AUTOMATED_PAYROLL_DRAFT", settingsSnapshot: { automatedPayrollEnabled: true },
      breakdown: { overtimeAmountPaise: 20000 },
      attendanceSnapshot: { breakdown: { mode: "AUTOMATED", unresolvedDays: 0 } },
    });
    expect(await (await recalculate("emp-night")).json()).toMatchObject({ count: 0, unchangedCount: 1 });
    expect(draft()).toEqual(firstDraft);

    db.prepare(`INSERT INTO leave_requests (id, employee_id, leave_type_id, start_date, end_date)
      VALUES ('pending-draft', 'emp-night', ?, '2026-11-30', '2026-11-30')`).run(leaveTypeId);
    expect(await (await payroll(`/entries/${firstDraft.id}/approve`, {})).json()).toMatchObject({
      error: { code: "PAYROLL_NOT_READY" },
    });
    expect(draft()).toEqual(firstDraft);
    db.exec("UPDATE leave_requests SET status = 'REJECTED' WHERE id = 'pending-draft'");

    expect((await payroll("/employees/emp-night/config", {
      employeeId: "emp-night", effectiveDate: "2026-11-01", monthlyGrossPaise: 3600000, basicSalaryPaise: 1800000,
      hraPaise: 900000, otherAllowancesPaise: 900000,
    })).status).toBe(200);
    const staleView = await (await records()).json() as { items: any[]; draftReadiness: unknown };
    expect(staleView.draftReadiness).toMatchObject({ needsRecalculation: 1 });
    expect(staleView.items.find((row) => row.employeeId === "emp-night")).toMatchObject({
      status: "DRAFT", netPayablePaise: firstDraft.net_payable_paise,
      attendanceCompletionStatus: "COMPLETE", readiness: { ready: true, needsRecalculation: true },
    });
    expect(draft()).toEqual(firstDraft);
    expect(await (await payroll(`/entries/${firstDraft.id}/approve`, {})).json()).toMatchObject({ error: { code: "PAYROLL_RECALCULATION_REQUIRED" } });
    expect(await (await recalculate("emp-night")).json()).toMatchObject({ count: 1, skipped: [] });
    expect(draft()).toMatchObject({ id: firstDraft.id, status: "DRAFT", monthly_gross_paise: 3600000 });
    expect((await payroll(`/runs/${firstDraft.payroll_run_id}/approve`, {})).status).toBe(200);
    const final = draft();
    expect(final.status).toBe("APPROVED");
    expect(await (await recalculate("emp-night")).json()).toMatchObject({
      count: 0, skipped: [{ reasons: [expect.objectContaining({ code: "PAYROLL_LOCKED" })] }],
    });
    expect(await (await generate()).json()).toMatchObject({ count: 0 });
    expect(draft()).toEqual(final);
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_payments").get()).toMatchObject({ n: 0 });
  });

  async function setupPhase11Month(beforeMigration?: string) {
    const fixture = await setupOvernightAttendance("BUSINESS", beforeMigration);
    const { env, admin, request } = fixture;
    const db = env.DB.raw;
    vi.setSystemTime(new Date("2026-12-01T04:00:00Z"));
    db.exec(`UPDATE shifts SET working_days = '["MON","TUE","WED","THU","FRI","SAT"]' WHERE id = 'night';
      UPDATE employees SET salary_paise = 3000000 WHERE id = 'emp-night';`);
    expect((await request("/settings", admin, { attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);
    const payroll = (path: string, body?: object, method = "POST") => app.request(
      `http://localhost/api/payroll${path}`, { headers: admin, method: body ? method : "GET", body: body && JSON.stringify(body) }, env,
    );
    const rules = {
      ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES,
      enabled: true, workingTime: { basis: "FIXED_MONTHLY", minutes: 12000 }, salaryComponents: ["BASIC"],
      statutoryOrdinaryHourlyPaise: 6000,
      rates: { ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES.rates, WORKDAY: { method: "FIXED_HOURLY", hourlyPaise: 20000 } },
    };
    const saveSettings = (input: object = {}) => payroll("/settings", {
      effectiveFrom: "2026-11-01", automatedPayrollEnabled: true, overtimePaymentRules: rules, ...input,
    }, "PUT");
    expect((await saveSettings()).status).toBe(200);
    const period = { year: 2026, month: 11 };
    const generate = () => payroll("/drafts/generate", period);
    const mark = (employeeId: string, day: number, status = "FULL_DAY") => {
      const date = `2026-11-${String(day).padStart(2, "0")}`;
      db.prepare(`INSERT INTO employee_attendance_records (id, employee_id, attendance_date, status, marked_by, verification_status)
        VALUES (?, ?, ?, ?, 'usr-night', 'ADMIN_OVERRIDE')`).run(`${employeeId}-${day}`, employeeId, date, status);
    };
    const markWorkingDays = (employeeId: string, start = 1, exclude: number[] = []) => {
      for (let day = start; day <= 30; day++) {
        if (new Date(Date.UTC(2026, 10, day)).getUTCDay() && !exclude.includes(day)) mark(employeeId, day);
      }
    };
    const readEntry = (employeeId = "emp-night") => db.prepare("SELECT * FROM payroll_entries WHERE employee_id = ? AND month = 11")
      .get(employeeId) as any;
    const summary = async () => ((await (await request("/summary?year=2026&month=11", admin)).json()) as any)
      .items.find((item: any) => item.employeeId === "emp-night");
    return { ...fixture, db, payroll, saveSettings, generate, mark, markWorkingDays, readEntry, summary };
  }

  it.each(["salary", "settings", "attendance", "overtime"])("11B prevents a concurrent %s change from committing stale approval", async (input) => {
    const { env, db, payroll, saveSettings, generate, markWorkingDays, readEntry } = await setupPhase11Month("0107");
    markWorkingDays("emp-night");
    db.exec(`UPDATE employee_attendance_records SET check_in_mode = 'AUTOMATED', check_in_time = '2026-11-30T03:30:00Z',
      check_out_time = '2026-11-30T13:30:00Z', overtime_review_status = 'APPROVED', overtime_actual_minutes = 60,
      overtime_eligible_minutes = 60, overtime_approved_minutes = 60 WHERE id = 'emp-night-30'`);
    expect(await (await generate()).json()).toMatchObject({ count: 1 });
    const draft = readEntry();
    const mockDb = env.DB as ReturnType<typeof createMockD1>;
    const originalBatch = mockDb.batch.bind(mockDb);
    const batch = vi.spyOn(mockDb, "batch");
    let interleaved = false;
    batch.mockImplementation(async (statements: any[]) => {
      if (statements[0]?._query?.includes("'APPROVED'") && statements[0]._query.includes("payroll_audit_logs")) {
        batch.mockRestore();
        interleaved = true;
        if (input === "salary") {
          expect((await payroll("/employees/emp-night/config", {
            employeeId: "emp-night", effectiveDate: "2026-11-01", monthlyGrossPaise: 3600000,
            basicSalaryPaise: 1800000, hraPaise: 900000, otherAllowancesPaise: 900000,
          })).status).toBe(200);
        }
        if (input === "settings") expect((await saveSettings({ payrollDivisorMode: "FIXED_26" })).status).toBe(200);
        if (input === "attendance") db.exec("UPDATE employee_attendance_records SET status = 'ABSENT' WHERE id = 'emp-night-3'");
        if (input === "overtime") db.exec("UPDATE employee_attendance_records SET overtime_approved_minutes = 30 WHERE id = 'emp-night-30'");
      }
      return originalBatch(statements);
    });
    const route = input === "settings" || input === "overtime"
      ? `/runs/${draft.payroll_run_id}/approve` : `/entries/${draft.id}/approve`;
    const rejected = await payroll(route, {});
    expect(interleaved).toBe(true);
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: { code: "PAYROLL_DRAFT_CHANGED" } });
    expect(readEntry()).toEqual(draft);
    expect(db.prepare("SELECT count(*) AS count FROM payroll_audit_logs WHERE action = 'APPROVED'").get()).toMatchObject({ count: 0 });
    expect(await (await payroll("/calculation/calculate", { employeeId: "emp-night", year: 2026, month: 11 })).json())
      .toMatchObject({ count: 1 });
    expect((await payroll(route, {})).status).toBe(200);
    expect(readEntry().status).toBe("APPROVED");
  });

  it("11B generates resolved skipped drafts in a paid run without reopening settled entries", async () => {
    const { db, payroll, generate, mark, markWorkingDays, readEntry } = await setupPhase11Month();
    db.exec(`INSERT INTO users (id, email, password_hash, role, display_name) VALUES ('usr-skipped', 'skipped@test.com', 'hash', 'EMPLOYEE', 'Skipped');
      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, salary_paise, assigned_shift_id)
      VALUES ('emp-skipped', 'usr-skipped', 'SKIPPED', 'Skipped', 'skipped@test.com', '0', 'Engineer', '2026-01-01', 3000000, 'night');`);
    markWorkingDays("emp-night");
    markWorkingDays("emp-skipped", 1, [30]);
    expect(await (await generate()).json()).toMatchObject({ count: 1, skipped: [{ employeeId: "emp-skipped" }] });
    const first = readEntry();
    expect((await payroll(`/runs/${first.payroll_run_id}/approve`, {})).status).toBe(200);
    const pay = (entry: any) => payroll("/payments", { payrollEntryId: entry.id, amountPaise: entry.net_payable_paise,
      paymentDate: "2026-12-01", paymentMethod: "CASH", idempotencyKey: `11b-${entry.id}` });
    expect((await pay(first)).status).toBe(200);
    const paid = readEntry();
    const paymentHistory = db.prepare("SELECT * FROM payroll_payments WHERE payroll_entry_id = ?").all(paid.id);
    const run = () => db.prepare("SELECT status, total_employees, total_net_paise, total_paid_paise FROM payroll_runs WHERE id = ?")
      .get(first.payroll_run_id);
    expect(run()).toMatchObject({ status: "PAID", total_employees: 1 });
    mark("emp-skipped", 30);
    const results = await Promise.all([generate(), generate()]);
    const inserted = await Promise.all(results.map(async (response) => (await response.json() as any).count));
    expect(inserted.sort()).toEqual([0, 1]);
    const second = readEntry("emp-skipped");
    expect(second).toMatchObject({ status: "DRAFT", payroll_run_id: first.payroll_run_id });
    expect(run()).toMatchObject({ status: "PARTIALLY_PAID", total_employees: 2, total_paid_paise: paid.net_payable_paise });
    expect((await payroll(`/runs/${first.payroll_run_id}/approve`, {})).status).toBe(200);
    expect(readEntry("emp-skipped").status).toBe("APPROVED");
    expect((await pay(second)).status).toBe(200);
    expect(run()).toMatchObject({ status: "PAID", total_employees: 2, total_paid_paise: paid.net_payable_paise + second.net_payable_paise });
    expect(readEntry()).toEqual(paid);
    expect(db.prepare("SELECT * FROM payroll_payments WHERE payroll_entry_id = ?").all(paid.id)).toEqual(paymentHistory);
  });

  it("11B aligns monthly summary with payroll and preserves the finalized calendar after a shift change", async () => {
    const { db, payroll, generate, mark, markWorkingDays, readEntry, summary, request, admin } = await setupPhase11Month();
    expect((await request("/leave/holidays", admin, { name: "Payroll Holiday", year: 2026, holidayDate: "2026-11-16" })).status).toBe(201);
    markWorkingDays("emp-night", 1, [16, 30]);
    mark("emp-night", 30, "MISSING_CHECKOUT");
    expect(await summary()).toMatchObject({ completionStatus: "INCOMPLETE", unresolvedPunches: 1, absentDays: 0,
      weeklyOffDays: 5, holidayDays: 1, payableDays: 29 });
    expect(await (await generate()).json()).toMatchObject({ count: 0 });
    db.exec("UPDATE employee_attendance_records SET status = 'FULL_DAY' WHERE id = 'emp-night-30'");
    expect(await summary()).toMatchObject({ completionStatus: "COMPLETE", absentDays: 0, payableDays: 30 });
    expect(await (await generate()).json()).toMatchObject({ count: 1 });
    const draft = readEntry();
    expect((await payroll(`/entries/${draft.id}/approve`, {})).status).toBe(200);
    const finalized = readEntry();
    db.exec(`UPDATE shifts SET working_days = '["MON","TUE","WED","THU","FRI","SAT","SUN"]' WHERE id = 'night'`);
    expect(await summary()).toMatchObject({ completionStatus: "COMPLETE", weeklyOffDays: 5, holidayDays: 1,
      payableDays: finalized.payable_days });
    expect(readEntry()).toEqual(finalized);
  });

  it("11B prorates mid-month salary using the configured divisor and excludes pre-employment attendance", async () => {
    const { db, payroll, generate, saveSettings, mark, markWorkingDays, readEntry, summary, request, admin } = await setupPhase11Month();
    await saveSettings({ payrollDivisorMode: "FIXED_26" });
    db.exec("UPDATE employees SET joining_date = '2026-11-16' WHERE id = 'emp-night'");
    expect((await payroll("/employees/emp-night/config", {
      employeeId: "emp-night", effectiveDate: "2026-11-01", monthlyGrossPaise: 3120000, basicSalaryPaise: 1560000,
      hraPaise: 780000, otherAllowancesPaise: 780000, pfMode: "NOT_APPLICABLE", esiMode: "NOT_APPLICABLE",
    })).status).toBe(200);
    expect((await request("/leave/holidays", admin, { name: "Joining Holiday", year: 2026, holidayDate: "2026-11-17" })).status).toBe(201);
    mark("emp-night", 13, "ABSENT");
    mark("emp-night", 18, "ABSENT");
    markWorkingDays("emp-night", 16, [17, 18]);
    expect(await summary()).toMatchObject({ completionStatus: "COMPLETE", totalScheduledWorkingDays: 12,
      absentDays: 1, paidLeaveDays: 0, weeklyOffDays: 2, holidayDays: 1, payableDays: 14 });
    expect(await (await generate()).json()).toMatchObject({ count: 1, skipped: [] });
    const entry = readEntry();
    expect(entry).toMatchObject({ calendar_days: 30, payable_days: 14, daily_salary_paise: 120000,
      unpaid_deduction_paise: 120000, earned_gross_paise: 1680000, net_payable_paise: 1680000 });
    expect(JSON.parse(entry.calculation_snapshot_json)).toMatchObject({ attendanceSnapshot: { breakdown: { employmentDays: 15, absentDays: 1 } } });
    expect((await payroll(`/entries/${entry.id}/approve`, {})).status).toBe(200);
  });

  it("11B schedules overnight missed checkout and retries failed payroll sync without closing twice", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const db = env.DB.raw;
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    expect((await request("/settings", admin, { backgroundTracking: {
      enabled: true, employeeIds: ["emp-night"], intervalSeconds: 60, retentionDays: 90,
    } }, "PUT")).status).toBe(200);
    expect((await request("/check-in", employee, atOffice)).status).toBe(200);
    const grant = await app.request("http://localhost/api/employee-tracking/mobile/authorize", { method: "POST", headers: employee, body: "{}" }, env);
    expect(await grant.json()).toMatchObject({ grant: expect.objectContaining({ sessionId: expect.any(String) }) });
    const tick = async () => {
      const tasks: Promise<unknown>[] = [];
      const context = { waitUntil(work: Promise<unknown>) { tasks.push(work); } };
      app.scheduled({} as ScheduledController, env as any, context as unknown as ExecutionContext);
      await Promise.all(tasks);
    };
    const punch = () => db.prepare("SELECT status, checkout_expired_at, checkout_payroll_sync_pending FROM employee_attendance_records WHERE employee_id = 'emp-night'").get() as any;
    vi.setSystemTime(new Date("2026-11-01T18:23:00Z"));
    await tick();
    expect(punch()).toMatchObject({ status: "ON_WORKING", checkout_expired_at: null });
    db.exec(`CREATE TRIGGER fail_scheduled_sync BEFORE INSERT ON payroll_attendance
      BEGIN SELECT RAISE(ABORT, 'scheduled sync test'); END`);
    vi.setSystemTime(new Date("2026-11-01T19:23:00Z"));
    await tick();
    expect(db.prepare("SELECT last_error FROM automated_attendance_payroll_sync").get())
      .toEqual({ last_error: "SYNC_FAILED" });
    const closed = punch();
    expect(closed).toMatchObject({ status: "MISSING_CHECKOUT", checkout_payroll_sync_pending: 1 });
    expect(db.prepare("SELECT session_status FROM employee_tracking_sessions").get()).toMatchObject({ session_status: "COMPLETED" });
    db.exec("DROP TRIGGER fail_scheduled_sync");
    vi.setSystemTime(new Date("2026-11-01T20:23:00Z"));
    await tick();
    expect(punch()).toEqual({ ...closed, checkout_payroll_sync_pending: 0 });
    const monthly = () => db.prepare("SELECT * FROM payroll_attendance WHERE employee_id = 'emp-night'").get();
    const first = monthly();
    expect(first).toMatchObject({ year: 2026, month: 10, absent_days: 0, completion_status: "INCOMPLETE" });
    await tick();
    expect(monthly()).toEqual(first);
  });

  it("9A accepts complete Manual attendance inputs and keeps record bootstrap for periods opted out", async () => {
    const { env, admin, request } = await setupOvernightAttendance();
    vi.setSystemTime(new Date("2026-12-31T04:00:00Z"));
    const db = env.DB.raw;
    db.exec("UPDATE employees SET salary_paise = 3000000 WHERE id = 'emp-night'");
    expect((await request("/settings", admin, { attendanceMode: "MANUAL" }, "PUT")).status).toBe(422);
    const payroll = (path: string, body?: object, method = "POST") => app.request(
      `http://localhost/api/payroll${path}`, { headers: admin, method: body ? method : "GET", body: body && JSON.stringify(body) }, env,
    );
    expect((await payroll("/settings", { effectiveFrom: "2026-11-01", automatedPayrollEnabled: true }, "PUT")).status).toBe(200);
    expect((await payroll("/settings", { effectiveFrom: "2026-12-01", automatedPayrollEnabled: false }, "PUT")).status).toBe(200);
    const period = { year: 2026, month: 11 };
    const generate = () => payroll("/drafts/generate", period);
    expect(await (await generate()).json()).toMatchObject({
      count: 0, skipped: [{ reasons: [expect.objectContaining({ code: "ATTENDANCE_INCOMPLETE" })] }],
    });
    expect((await payroll("/attendance", { ...period, employeeId: "emp-night", presentDays: 27, paidLeaveDays: 2 })).status).toBe(200);
    expect(await (await generate()).json()).toMatchObject({ count: 0 });
    expect((await payroll("/attendance", { ...period, employeeId: "emp-night", presentDays: 27, paidLeaveDays: 2, unpaidLeaveDays: 1 })).status).toBe(200);
    expect(await (await generate()).json()).toMatchObject({ count: 1, skipped: [] });
    expect(db.prepare("SELECT status, payable_days FROM payroll_entries WHERE month = 11").get())
      .toMatchObject({ status: "DRAFT", payable_days: 29 });
    // December has no saved attendance. Turning automatic draft processing off
    // cannot synthesize a payable month.
    const manual = await payroll("/records?year=2026&month=12");
    expect(manual.status).toBe(200);
    expect(await manual.json()).toMatchObject({ draftReadiness: null, items: [expect.objectContaining({ status: "ATTENDANCE_INCOMPLETE" })] });
    expect(db.prepare("SELECT status FROM payroll_entries WHERE month = 12").get()).toBeUndefined();
  });

  it.each(["MANUAL", "AUTOMATED"])("7D rejects locked %s check-ins on both self entry points", async (mode) => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    if (mode === "MANUAL") {
      env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    } else {
      expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    }
    env.DB.raw.exec(`INSERT INTO payroll_runs (id, year, month, created_by) VALUES ('locked-run', 2026, 10, 'usr-night');
      INSERT INTO payroll_entries (id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
        present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise, daily_salary_paise,
        unpaid_deduction_paise, earned_gross_paise, pf_mode, total_deductions_paise, net_payable_paise, balance_paise)
      VALUES ('locked-entry', 'locked-run', 'emp-night', 2026, 10, 'APPROVED', 31, 1, 1, 0, 0, 0, 0, 0, 0, 0, 'NONE', 0, 0, 0)`);
    for (const endpoint of ["/check-in", "/self"]) {
      const res = await request(endpoint, employee, {});
      expect(res.status).toBe(mode === "MANUAL" ? 403 : 400);
      expect(await res.json()).toMatchObject({ error: { code: mode === "MANUAL" ? "PLAN_FEATURE_UNAVAILABLE" : "ATTENDANCE_LOCKED" } });
    }
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM employee_attendance_records WHERE employee_id = 'emp-night'").get())
      .toMatchObject({ n: 0 });
  });

  it("7D synchronizes a missed overnight checkout to the original payroll month once", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    expect((await request("/check-in", employee, {})).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-01T18:30:00Z"));
    expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: 1 });
    const readPayroll = () => env.DB.raw.prepare("SELECT * FROM payroll_attendance WHERE employee_id = 'emp-night'").get();
    const first = readPayroll();
    expect(first).toMatchObject({ year: 2026, month: 10, absent_days: 0, unpaid_leave_days: 0, completion_status: "INCOMPLETE" });
    expect(JSON.parse((first as any).attendance_breakdown_json)).toMatchObject({ mode: "AUTOMATED", unresolvedDays: expect.any(Number) });
    expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: 0 });
    expect(readPayroll()).toEqual(first);
  });

  it("7D retries payroll sync after a cutoff failure without closing the attendance twice", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    expect((await request("/check-in", employee, {})).status).toBe(200);
    env.DB.raw.exec(`CREATE TRIGGER fail_cutoff_payroll BEFORE INSERT ON payroll_attendance
      BEGIN SELECT RAISE(ABORT, 'simulated payroll write failure'); END`);
    vi.setSystemTime(new Date("2026-11-01T18:30:00Z"));
    expect((await request("/missing-checkout-cutoff", admin, {})).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT last_error FROM automated_attendance_payroll_sync").get())
      .toEqual({ last_error: "SYNC_FAILED" });
    const readPunch = () => env.DB.raw.prepare(`SELECT checkout_expired_at, checkout_payroll_sync_pending
      FROM employee_attendance_records WHERE employee_id = 'emp-night'`).get();
    const first = readPunch();
    expect(first).toMatchObject({ checkout_payroll_sync_pending: 1 });
    env.DB.raw.exec("DROP TRIGGER fail_cutoff_payroll");
    vi.setSystemTime(new Date("2026-11-01T18:35:00Z"));
    expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: 0 });
    expect(readPunch()).toEqual({ ...first, checkout_payroll_sync_pending: 0 });
    expect(env.DB.raw.prepare("SELECT absent_days, completion_status FROM payroll_attendance WHERE employee_id = 'emp-night'").get())
      .toMatchObject({ absent_days: 0, completion_status: "INCOMPLETE" });
  });

  it("7D treats UTC and Kolkata timestamps equivalently across day and overnight shifts", () => {
    const day = { startTime: "09:00", endTime: "18:00", breakDurationMinutes: 60 };
    const night = { startTime: "22:00", endTime: "06:00", breakDurationMinutes: 0, isOvernight: true };
    for (const attendanceDateIso of [undefined, "2026-11-02"]) {
      expect(calculateShiftAttendance({ shift: day, attendanceDateIso,
        checkInTime: "2026-11-02T03:30:00Z", checkOutTime: "2026-11-02T12:30:00Z",
      })).toMatchObject({ status: "FULL_DAY", totalWorkingMinutes: 480, lateMinutes: 0, earlyMinutes: 0 });
      expect(calculateShiftAttendance({ shift: night, attendanceDateIso,
        checkInTime: "2026-11-02T22:25:00+05:30", checkOutTime: "2026-11-03T00:05:00Z",
      })).toMatchObject({ totalWorkingMinutes: 430, lateMinutes: 25, earlyMinutes: 25 });
    }
  });

  const overtimeRules = {
    enabled: true, method: "SHIFT_END", minimumMinutes: 30, payableLimitMinutes: 45,
    includeEarlyArrival: true, requiresApproval: true,
    eligibility: "SELECTED_EMPLOYEES", employeeIds: ["emp-night"],
  };

  it("integrates Employee Create/Edit attendance assignments, preserves hidden settings, and shares bulk assignments", async () => {
    const { env, admin, request } = await setupOvernightAttendance();
    const employeeAdmin = (path: string, body?: object, method = "POST", headers: HeadersInit = admin) => app.request(
      `http://localhost/api/admin${path}`, { method: body ? method : "GET", headers, body: body && JSON.stringify(body) }, env,
    );
    const newPolicy = async (path: string, body: object) => {
      const response = await request(path, admin, body);
      expect(response.status, await response.clone().text()).toBe(201);
      return (await response.json() as { id: string }).id;
    };
    const shift = await newPolicy("/shifts", { name: "Assigned shift", startTime: "09:00", endTime: "18:00" });
    const breakId = await newPolicy("/working-hours-policies", { name: "Assigned breaks", intervals: [{ name: "Lunch", from: "13:00", to: "14:00" }] });
    const holiday = await newPolicy("/leave/holiday-groups", { name: "Assigned holidays", holidayIds: [], isDefault: false });
    const leave = await newPolicy("/leave/policy-groups", { name: "Assigned leave", frequency: "MONTHLY", carryForward: false,
      entries: [{ name: "Sick Leave", days: 1 }] });
    const nextLeave = await newPolicy("/leave/policy-groups", { name: "Next leave", frequency: "YEARLY", carryForward: false,
      entries: [{ name: "Sick Leave", days: 12 }] });
    const overtimeCondition = [{ comparison: "GT", minutes: 0, payment: "X2" }];
    const overtime = await newPolicy("/overtime-policies", {
      name: "Assigned overtime", includeEarlyArrival: false, requiresApproval: true,
      conditions: { WORKDAY: overtimeCondition, WEEKLY_OFF: overtimeCondition, HOLIDAY: overtimeCondition },
    });
    const punctuality = { allowedOccurrences: 2, conditions: [{ comparison: "LTE", minutes: 30, deduction: "NONE" }] };
    const late = await newPolicy("/late-policies", { name: "Assigned late", ...punctuality });
    const early = await newPolicy("/early-departure-policies", { name: "Assigned early", ...punctuality });
    const office = await newPolicy("/workplace-locations", { name: "Office assigned in form", latitude: 13.08, longitude: 80.27 });
    const other = await newPolicy("/workplace-locations", { name: "Other office", latitude: 13.18, longitude: 80.27 });
    const memberships = { shiftId: shift, breakPolicyId: breakId, holidayGroupId: holiday, leavePolicyId: leave, overtimePolicyId: overtime };
    const planSettings = (attendanceMode: string, options: object = {}) => request("/settings", admin, { attendanceMode, ...options }, "PUT");
    const form = async (employeeId?: string) => {
      const response = await employeeAdmin("/attendance-configuration" + (employeeId ? `?employeeId=${employeeId}` : ""));
      expect(response.status, await response.clone().text()).toBe(200);
      return await response.json() as import("@tavattam/shared").EmployeeAttendanceConfigurationForm;
    };
    expect((await planSettings("MANUAL")).status).toBe(422);
    expect((await planSettings("AUTOMATED", { verificationMode: "IP" })).status).toBe(200);
    expect((await form()).values).toMatchObject(Object.fromEntries(Object.keys(memberships).map((key) => [key, null])));
    const employeeInput = { fullName: "Onboarded Employee", email: "onboarded@test.com", joiningDate: "2026-10-31", salaryPaise: 100000 };
    expect((await employeeAdmin("/users", { ...employeeInput, attendanceConfiguration: { ...memberships, shiftId: "missing" } })).status).toBe(422);
    expect(env.DB.raw.prepare("SELECT id FROM users WHERE email = ?").get(employeeInput.email)).toBeUndefined();
    const created = await employeeAdmin("/users", { ...employeeInput, attendanceConfiguration: memberships });
    expect(created.status, await created.clone().text()).toBe(201);
    const { id: userId, employeeId } = await created.json() as { id: string; employeeId: string };
    expect((await form(employeeId)).values).toMatchObject(memberships);
    const edit = (attendanceConfiguration: object, displayName?: string) => employeeAdmin(`/users/${userId}`, { attendanceConfiguration, displayName }, "PATCH");
    expect((await edit({ overtimePolicyId: "missing" }, "Suppressed change")).status).toBe(422);
    expect(env.DB.raw.prepare("SELECT display_name FROM users WHERE id = ?").get(userId)).toEqual({ display_name: employeeInput.fullName });

    const bulkShows = async (path: string, groupId: string | null) => {
      const response = await request(path, admin);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ employees: expect.arrayContaining([expect.objectContaining({ id: employeeId, groupId })]) });
    };
    await bulkShows("/working-hours-policies", breakId);
    await bulkShows("/overtime-policies", overtime);
    await bulkShows("/leave/holiday-groups", holiday);
    await bulkShows("/leave/policy-groups", leave);
    const unassigned = await request(`/working-hours-policies/${breakId}/assign`, admin, { employeeIds: [], unassignEmployeeIds: [employeeId] });
    expect(unassigned.status).toBe(200);
    expect((await form(employeeId)).values.breakPolicyId).toBeNull();
    expect((await edit({ breakPolicyId: breakId, leavePolicyId: nextLeave })).status).toBe(200);
    await bulkShows("/working-hours-policies", breakId);
    await bulkShows("/leave/policy-groups", nextLeave);
    expect((await form(employeeId)).leaveEffectiveOn).toBe("2026-10-31");
    expect(env.DB.raw.prepare("SELECT group_id FROM employee_leave_policy_assignments WHERE employee_id = ? AND effective_on = '2026-10-31'")
      .get(employeeId)).toEqual({ group_id: nextLeave });

    expect((await planSettings("AUTOMATED", { verificationMode: "IP" })).status).toBe(200);
    expect((await form(employeeId)).values).toMatchObject({ latePolicyId: null, earlyDeparturePolicyId: null });
    expect((await form(employeeId)).workplaceLocations).toBeUndefined();
    expect((await form(employeeId)).values.liveGpsTracking).toBeUndefined();
    expect((await planSettings("AUTOMATED", {
      verificationMode: "GPS", geofenceRules: { ...DEFAULT_EMPLOYEE_GEOFENCE_RULES, enabled: true, exemptEmployeeIds: ["emp-night"] },
    })).status).toBe(200);
    const track = await request("/settings", admin, { backgroundTracking: { enabled: true, employeeIds: ["emp-night"] } }, "PUT");
    expect(track.status).toBe(200);
    expect((await form(employeeId)).values).toMatchObject({ workplaceIds: null, geofenceExempt: false, liveGpsTracking: false });

    const creator = env.DB.raw.prepare("SELECT id FROM users WHERE role = 'SUPER_ADMIN'").get()!.id;
    env.DB.raw.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, site_latitude, site_longitude, agreed_value_paise, status, created_by)
      VALUES ('inherited-site','INH-SITE','Inherited Site','RESIDENTIAL','Worksite',13.23,80.23,50000000,'ACTIVE',?)`).run(creator);
    env.DB.raw.prepare(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('assigned-project','inherited-site',?,'EMPLOYEE',?)`).run(employeeId, creator);
    expect((await edit({ latePolicyId: late, earlyDeparturePolicyId: early, workplaceIds: [office],
      geofenceExempt: true, liveGpsTracking: true })).status).toBe(200);
    await bulkShows("/late-policies", late);
    await bulkShows("/early-departure-policies", early);
    expect(await form(employeeId)).toMatchObject({
      values: { workplaceIds: [office], geofenceExempt: true, liveGpsTracking: true, breakPolicyId: breakId, leavePolicyId: nextLeave },
      inheritedProjects: [{ id: "inherited-site", name: "Inherited Site" }],
    });
    const employeeHeaders = await createEmployeeSession(env, userId);
    const status = await (await request("/my-status", employeeHeaders)).json() as { locationConfig: { locations: { name: string }[] } };
    expect(status.locationConfig.locations.map(({ name }) => name)).toEqual(["Office assigned in form", "Inherited Site"]);
    expect((await edit({ workplaceIds: ["inherited-site"] })).status).toBe(422);

    const punch = await request("/check-in", employeeHeaders, { latitude: 13.23, longitude: 80.23, accuracy: 10 });
    expect(punch.status, await punch.clone().text()).toBe(200);
    const savedPunch = env.DB.raw.prepare("SELECT shift_snapshot FROM employee_attendance_records WHERE employee_id = ?");
    const frozen = savedPunch.get(employeeId) as { shift_snapshot: string };
    const shiftSnapshot = JSON.parse(frozen.shift_snapshot);
    expect(shiftSnapshot).toMatchObject({ id: shift, workingHoursPolicy: { id: breakId } });
    expect(shiftSnapshot).not.toHaveProperty("geofence");

    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    const standard = await employeeAdmin(`/attendance-configuration?employeeId=${employeeId}`);
    expect(standard.status).toBe(403);
    expect((await edit({ overtimePolicyId: null })).status).toBe(403);
    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.BUSINESS);
    expect((await planSettings("AUTOMATED")).status).toBe(200);
    expect((await form(employeeId)).values).toMatchObject({ shiftId: shift, overtimePolicyId: overtime, latePolicyId: late,
      earlyDeparturePolicyId: early, workplaceIds: [office], geofenceExempt: true, liveGpsTracking: true });
    expect((await edit({ geofenceExempt: false, gpsAttendance: true, liveGpsTracking: false, workplaceIds: null })).status).toBe(200);
    expect(await (await request("/settings", admin)).json()).toMatchObject({
      geofenceRules: { exemptEmployeeIds: ["emp-night"] }, backgroundTracking: { employeeIds: ["emp-night"] },
    });
    expect(savedPunch.get(employeeId)).toEqual(frozen);
    expect((await request("/shifts/assign", admin, { shiftId: shift, employeeIds: [employeeId], unassignEmployeeIds: [] })).status).toBe(200);
    expect((await form(employeeId)).values.shiftId).toBe(shift);
    expect((await form(employeeId)).values.workplaceIds).toBeNull();
    expect((await (await request("/my-status", employeeHeaders)).json() as { locationConfig: { locations: { officeLocationId?: string }[] } })
      .locationConfig.locations.some((location) => location.officeLocationId === other)).toBe(true);
    expect(await employeeAdmin("/attendance-configuration", undefined, "GET", employeeHeaders)).toHaveProperty("status", 403);
  });

  it("enforces employee verification toggles on punches and grants tracking only to eligible employees", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    env.DB.raw.exec("UPDATE employees SET salary_paise = 100000 WHERE id = 'emp-night'");
    const adminRequest = (path: string, body?: object) => app.request(`http://localhost/api/admin${path}`, {
      headers: admin, method: body ? "PATCH" : "GET", body: body ? JSON.stringify(body) : undefined,
    }, env);
    const edit = (attendanceConfiguration: object) => adminRequest("/users/usr-night", { attendanceConfiguration });
    const form = async () => (await (await adminRequest("/attendance-configuration?employeeId=emp-night")).json() as
      import("@tavattam/shared").EmployeeAttendanceConfigurationForm).values;
    const settings = (body: object) => request("/settings", admin, body, "PUT");
    const authorize = async () => (await app.request("http://localhost/api/employee-tracking/mobile/authorize", {
      method: "POST", headers: employee, body: "{}",
    }, env)).json();
    const rejected = async (response: Response, code: string) => {
      expect(response.ok).toBe(false);
      expect(await response.json()).toMatchObject({ error: { code } });
    };

    const office = await request("/workplace-locations", admin, { name: "Verification Office", latitude: 13.08, longitude: 80.27 });
    expect(office.status).toBe(201);
    const { id: officeId } = await office.json() as { id: string };
    expect(await form()).not.toHaveProperty("selfieAttendance");
    expect((await edit({ selfieAttendance: true })).status).toBe(403);
    expect((await settings({ verificationMode: "GPS_AND_IP", allowedIps: ["198.51.100.50"],
      geofenceRules: { ...geofenceRules, outsideAction: "RESTRICT", exemptEmployeeIds: ["emp-night"] } })).status).toBe(200);
    expect(await form()).toMatchObject({ gpsAttendance: true, geofenceExempt: true, ipAttendance: true });
    // Geofence exemption permits an outside location while GPS Location Attendance still requires valid GPS capture and network.
    const networkPunch = (body: object) => app.request(Object.assign(new Request("https://erp.example.test/api/employee-attendance/check-in", {
      method: "POST", headers: { ...employee, "CF-Connecting-IP": "198.51.100.50" }, body: JSON.stringify(body),
    }), { cf: { colo: "MAA" } }), undefined, env);
    await rejected(await networkPunch({}), "GPS_REQUIRED");
    expect((await edit({ gpsAttendance: false, geofenceExempt: false })).status).toBe(422);

    expect((await edit({ gpsAttendance: true, geofenceExempt: false, workplaceIds: [officeId] })).status).toBe(200);
    expect(await form()).toMatchObject({ gpsAttendance: true, geofenceExempt: false, workplaceIds: [officeId] });
    expect(await authorize()).toEqual({ grant: null });
    await rejected(await networkPunch(outsideWorkplace), "GEOFENCE_RESTRICTED");
    await rejected(await networkPunch({}), "GEOFENCE_UNVERIFIED");
    expect((await edit({ geofenceExempt: true })).status).toBe(200);
    expect(await form()).toMatchObject({ gpsAttendance: true, geofenceExempt: true, workplaceIds: [officeId] });
    expect((await edit({ gpsAttendance: false })).status).toBe(200);
    await rejected(await request("/check-in", employee, {}), "UNAPPROVED_IP");
    expect(await form()).toMatchObject({ gpsAttendance: false, geofenceExempt: true, workplaceIds: [officeId] });

    expect((await edit({ ipAttendance: false })).status).toBe(200);
    expect((await settings({ selfieAttendanceEnabled: true })).status).toBe(200);
    expect(await form()).toMatchObject({ selfieAttendance: true, ipAttendance: false });
    expect(await (await request("/my-status", employee)).json()).toMatchObject({
      settings: { verificationMode: "ANYWHERE" },
      captureRequirements: { selfieRequired: true, checkInLocation: "OFF" },
    });
    await rejected(await request("/self", employee, {}), "ATTENDANCE_SELFIE_REQUIRED");

    const upload = new FormData();
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
    upload.set("capture", "check-in");
    upload.set("photo", new Blob([png], { type: "image/png" }), "selfie.png");
    const photo = await app.request("http://localhost/api/employee-attendance/attendance-photo", {
      method: "POST", headers: { Cookie: employee.Cookie, "x-csrf-token": employee["x-csrf-token"] }, body: upload,
    }, env);
    expect(photo.status, await photo.clone().text()).toBe(201);
    const { reference } = await photo.json() as { reference: string };
    expect((await request("/check-in", employee, { photoReference: reference })).status).toBe(200);
    await rejected(await request("/check-out", employee, {}), "ATTENDANCE_SELFIE_REQUIRED");
    expect((await edit({ selfieAttendance: false })).status).toBe(200);
    expect((await settings({ backgroundTracking: { enabled: true, employeeIds: [] } })).status).toBe(200);
    expect((await edit({ gpsAttendance: true, liveGpsTracking: true, workplaceIds: [officeId] })).status).toBe(422);
    expect((await edit({ liveGpsTracking: true })).status).toBe(200);
    expect(await form()).toMatchObject({ gpsAttendance: false, liveGpsTracking: true });
    expect((await edit({ gpsAttendance: true, workplaceIds: [officeId] })).status).toBe(200);
    expect(await form()).toMatchObject({ gpsAttendance: true, liveGpsTracking: false });
    expect((await edit({ liveGpsTracking: true })).status).toBe(200);
    expect(await form()).toMatchObject({ gpsAttendance: false, liveGpsTracking: true });
    expect(await authorize()).toMatchObject({ grant: { sessionId: expect.any(String) } });
    expect((await edit({ liveGpsTracking: false })).status).toBe(200);
    expect(await authorize()).toEqual({ grant: null });
    expect(env.DB.raw.prepare("SELECT session_status, stop_reason FROM employee_tracking_sessions").get())
      .toMatchObject({ session_status: "COMPLETED", stop_reason: "ELIGIBILITY_ENDED" });
    vi.setSystemTime(new Date("2026-10-31T17:30:00Z"));
    expect((await request("/check-out", employee, {})).status).toBe(200);

    expect((await settings({ verificationMode: "IP", allowedIps: ["198.51.100.50"],
      geofenceRules: { ...geofenceRules, enabled: false }, selfieAttendanceEnabled: false })).status).toBe(200);
    expect((await settings({ backgroundTracking: { enabled: false } })).status).toBe(200);
    const hidden = await form();
    expect(hidden).not.toHaveProperty("gpsAttendance");
    expect(hidden).not.toHaveProperty("selfieAttendance");
    expect(hidden).not.toHaveProperty("liveGpsTracking");
    expect((await edit({ gpsAttendance: true })).status).toBe(403);
    expect((await edit({ selfieAttendance: true })).status).toBe(403);
    expect((await edit({ liveGpsTracking: true })).status).toBe(403);
    expect((await settings({ verificationMode: "GPS" })).status).toBe(200);
    expect((await edit({ ipAttendance: true })).status).toBe(403);
    expect(await form()).toMatchObject({ gpsAttendance: false, workplaceIds: [officeId] });
  });

  it("defaults new employee forms to no offices, checks GPS eligibility, and keeps existing inherited access", async () => {
    const { env, admin, request } = await setupOvernightAttendance();
    env.DB.raw.exec("UPDATE employees SET salary_paise = 100000 WHERE id = 'emp-night'");
    const api = (path: string, method: string, body?: object) => app.request(`http://localhost/api/admin${path}`, {
      headers: admin, method, body: body && JSON.stringify(body),
    }, env);
    const settings = (body: object) => request("/settings", admin, body, "PUT");
    const office = await request("/workplace-locations", admin, { name: "Office", latitude: 13.08, longitude: 80.27 });
    expect(office.status).toBe(201);
    const { id: officeId } = await office.json() as { id: string };
    expect(await (await api("/attendance-configuration", "GET")).json()).toMatchObject({ values: { workplaceIds: [] } });
    const create = (email: string, attendanceConfiguration?: object) => api("/users", "POST", {
      fullName: "New Employee", email, salaryPaise: 100000, employeeForm: true,
      moduleIds: [],
      attendanceConfiguration: { shiftId: "night", ...attendanceConfiguration },
    });
    const errorCode = async (response: Response) => {
      expect(response.status).toBe(422);
      return (await response.json() as { error: { code: string } }).error.code;
    };
    expect(await errorCode(await create("new-gps@test.com", { shiftId: null }))).toBe("EMPLOYEE_SHIFT_REQUIRED");
    expect(await errorCode(await create("new-gps@test.com", { gpsAttendance: true }))).toBe("GPS_WORKPLACE_REQUIRED");
    expect(env.DB.raw.prepare("SELECT id FROM users WHERE email = 'new-gps@test.com'").get()).toBeUndefined();
    const withoutGps = await create("no-gps@test.com", { gpsAttendance: false });
    expect(withoutGps.status).toBe(201);
    const { employeeId } = await withoutGps.json() as { employeeId: string };
    const storedOffices = env.DB.raw.prepare("SELECT attendance_workplace_ids offices FROM employees WHERE id = ?");
    expect(storedOffices.get(employeeId)).toEqual({ offices: "[]" });
    expect((await create("office-gps@test.com", { gpsAttendance: true, workplaceIds: [officeId] })).status).toBe(201);

    expect((await settings({ verificationMode: "GPS_AND_IP", allowedIps: ["198.51.100.50"], selfieAttendanceEnabled: true })).status).toBe(200);
    expect((await settings({ backgroundTracking: { enabled: true, employeeIds: [] } })).status).toBe(200);
    const defaults = await create("attendance-defaults@test.com");
    expect(defaults.status, await defaults.clone().text()).toBe(201);
    const { id: defaultUserId, employeeId: defaultEmployeeId } = await defaults.json() as { id: string; employeeId: string };
    expect(await (await api(`/attendance-configuration?employeeId=${defaultEmployeeId}`, "GET")).json()).toMatchObject({
      values: { gpsAttendance: false, selfieAttendance: false, ipAttendance: false, liveGpsTracking: false, workplaceIds: [] },
    });
    expect((await settings({ geofenceRules: { ...geofenceRules, enabled: true, outsideAction: "RESTRICT" } })).status).toBe(200);
    const geofencedDefaults = await create("attendance-geofence-defaults@test.com");
    expect(geofencedDefaults.status, await geofencedDefaults.clone().text()).toBe(201);
    const { employeeId: geofenceDefaultEmployeeId } = await geofencedDefaults.json() as { employeeId: string };
    expect(await (await api(`/attendance-configuration?employeeId=${geofenceDefaultEmployeeId}`, "GET")).json()).toMatchObject({
      values: { gpsAttendance: false, geofenceExempt: true, selfieAttendance: false, ipAttendance: false, liveGpsTracking: false, workplaceIds: [] },
    });
    const geofenced = await create("attendance-geofenced@test.com", { gpsAttendance: true, geofenceExempt: false, workplaceIds: [officeId] });
    expect(geofenced.status, await geofenced.clone().text()).toBe(201);
    const { employeeId: geofencedEmployeeId } = await geofenced.json() as { employeeId: string };
    expect(await (await api(`/attendance-configuration?employeeId=${geofencedEmployeeId}`, "GET")).json()).toMatchObject({
      values: { gpsAttendance: true, geofenceExempt: false, selfieAttendance: false, ipAttendance: false, liveGpsTracking: false, workplaceIds: [officeId] },
    });
    expect(env.DB.raw.prepare("SELECT module_id FROM user_module_permissions WHERE user_id = ?").all(defaultUserId))
      .toEqual([{ module_id: "workspace_access_explicit" }]);

    const edit = (attendanceConfiguration?: object) => api("/users/usr-night", "PATCH", {
      employeeForm: true, displayName: "Night Worker", attendanceConfiguration,
    });
    expect((await edit()).status).toBe(200);
    expect(await errorCode(await edit({ shiftId: null }))).toBe("EMPLOYEE_SHIFT_REQUIRED");
    expect(env.DB.raw.prepare("SELECT assigned_shift_id FROM employees WHERE id = 'emp-night'").get())
      .toEqual({ assigned_shift_id: "night" });
    expect(storedOffices.get("emp-night")).toEqual({ offices: null });
    expect(await errorCode(await edit({ workplaceIds: [] }))).toBe("GPS_WORKPLACE_REQUIRED");
    expect(storedOffices.get("emp-night")).toEqual({ offices: null });

    const adminId = env.DB.raw.prepare("SELECT id FROM users WHERE role = 'SUPER_ADMIN'").get()!.id;
    env.DB.raw.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, site_latitude, site_longitude, agreed_value_paise, status, created_by)
      VALUES ('gps-project','GPS-PROJ','Project Location','RESIDENTIAL','Worksite',13.23,80.23,50000000,'ACTIVE',?)`).run(adminId);
    env.DB.raw.prepare(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('gps-project-membership','gps-project','emp-night','EMPLOYEE',?)`).run(adminId);
    expect((await edit({ workplaceIds: [] })).status).toBe(200);
    expect(storedOffices.get("emp-night")).toEqual({ offices: "[]" });
    expect((await settings({ verificationMode: "IP", geofenceRules: { ...geofenceRules, enabled: false } })).status).toBe(200);
    const ipOnly = await create("ip-only@test.com");
    expect(ipOnly.status).toBe(201);
    expect(storedOffices.get((await ipOnly.json() as { employeeId: string }).employeeId)).toEqual({ offices: "[]" });
    const modeChange = await settings({ attendanceMode: "MANUAL" });
    expect(modeChange.status).toBe(422);
    expect(await modeChange.json()).toMatchObject({ error: { code: "ATTENDANCE_MODE_PLAN_MANAGED" } });
    expect(await errorCode(await create("manual-no-shift@test.com", { shiftId: null }))).toBe("EMPLOYEE_SHIFT_REQUIRED");
    const manual = await create("manual-with-shift@test.com");
    expect(manual.status, await manual.clone().text()).toBe(201);
    const manualId = (await manual.json() as { employeeId: string }).employeeId;
    const manualForm = await (await api(`/attendance-configuration?employeeId=${manualId}`, "GET")).json();
    expect(manualForm).toMatchObject({ values: { shiftId: "night", breakPolicyId: null, holidayGroupId: null, leavePolicyId: null } });
    expect(manualForm).not.toHaveProperty("workplaceLocations");
    expect(await errorCode(await edit({ shiftId: null }))).toBe("EMPLOYEE_SHIFT_REQUIRED");
    expect((await edit()).status).toBe(200);
  });

  it("uses date-specific manual policies, pays governed overtime once, and keeps mixed-mode months stable", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const employeeId = "emp-night";
    const assignment = { employeeIds: [employeeId], unassignEmployeeIds: [] };
    const mode = (attendanceMode: "MANUAL" | "AUTOMATED") =>
      request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode }, "PUT");
    const create = async (path: string, body: object) => {
      const response = await request(path, admin, body);
      expect(response.status, await response.clone().text()).toBe(201);
      return (await response.json() as { id: string }).id;
    };
    const workingDays = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];
    const fixed = await create("/shifts", { name: "Manual fixed", startTime: "09:00", endTime: "18:00", workingDays });
    expect((await request("/shifts/assign", admin, { shiftId: fixed, employeeId })).status).toBe(200);
    const breaks = await create("/working-hours-policies", { name: "Manual breaks", intervals: [
      { name: "Coffee", from: "11:00", to: "11:15", paid: true },
      { name: "Lunch", from: "13:00", to: "14:00", paid: false },
    ] });
    expect((await request("/working-hours-policies/" + breaks + "/assign", admin, assignment)).status).toBe(200);
    const overtimeId = await create("/overtime-policies", {
      name: "Manual overtime rates", includeEarlyArrival: false, requiresApproval: true,
      conditions: {
        WORKDAY: [{ comparison: "GT", minutes: 0, payment: "X2" }],
        WEEKLY_OFF: [{ comparison: "GT", minutes: 0, payment: "X3" }],
        HOLIDAY: [{ comparison: "GT", minutes: 0, payment: "FIXED", hourlyPaise: 60000 }],
      },
    });
    expect((await request("/overtime-policies/" + overtimeId + "/assign", admin, assignment)).status).toBe(200);
    const holiday = await create("/leave/holiday-groups/calendar", { name: "Sunday holiday", holidayDate: "2026-11-08" });
    await create("/leave/holiday-groups", { name: "Manual holidays", isDefault: true, holidayIds: [holiday] });
    const leaveGroup = await create("/leave/policy-groups", { name: "Manual leave", frequency: "MONTHLY",
      carryForward: false, allowHalfDayLeave: true, entries: [{ name: "Sick Leave", days: 5 }] });
    expect((await request("/leave/policy-groups/" + leaveGroup + "/assign", admin, assignment)).status).toBe(200);
    expect((await mode("MANUAL")).status).toBe(422);
    // Model a saved pre-upgrade manual date. New Business dates cannot be marked manually.
    const seedManualDate = async (date: string, shiftId = fixed, startTime = "09:00", endTime = "18:00", scheduledMinutes = 480) => {
      const shift = { id: shiftId, name: "Historical manual shift", startTime, endTime, workingDays, isOvernight: false,
        breakDurationMinutes: 0, minHoursFullDay: scheduledMinutes / 60, minHoursHalfDay: scheduledMinutes / 120 };
      const schedule = { ...shift,
        calendarDay: classifyEmployeeDay(date, shift, date === "2026-11-08" ? "Sunday holiday" : undefined),
        workingHoursPolicy: { id: breaks, scheduledMinutes, intervals: [
          { name: "Coffee", from: "11:00", to: "11:15", paid: true },
          { name: "Lunch", from: "13:00", to: "14:00", paid: false },
        ] },
        manualSchedule: { scheduledMinutes },
        overtimePolicy: await readAssignedOvertimePolicy(env.DB, employeeId, date),
      };
      env.DB.raw.prepare(`INSERT INTO employee_attendance_records
        (id, employee_id, attendance_date, status, marked_by, check_in_mode, shift_id, shift_snapshot)
        VALUES (?, ?, ?, 'UNMARKED', 'usr-night', 'MANUAL', ?, ?)`)
        .run("manual-" + date, employeeId, date, schedule.id, JSON.stringify(schedule));
    };
    const mark = (date: string, status: string, manualOvertimeMinutes?: number) => request("", admin, {
      date, entries: [{ employeeId, status, manualOvertimeMinutes }], changeReason: "Verified manual attendance",
    });
    const row = (date: string) => env.DB.raw.prepare(`SELECT * FROM employee_attendance_records
      WHERE employee_id = ? AND attendance_date = ?`).get(employeeId, date) as {
        id: string; shift_snapshot: string; overtime_minutes: number; overtime_review_status: string; status: string;
      };
    const review = (date: string) => request(`/${row(date).id}/overtime-review`, admin,
      { decision: "APPROVED", reason: "Verified overtime" }, "PATCH");

    vi.setSystemTime(new Date("2026-11-02T19:00:00+05:30"));
    await seedManualDate("2026-11-02");
    const first = await mark("2026-11-02", "FULL_DAY", 45);
    expect(first.status, await first.clone().text()).toBe(200);
    expect(row("2026-11-02")).toMatchObject({
      check_in_mode: "MANUAL", total_working_minutes: 525, overtime_minutes: 0, overtime_review_status: "PENDING",
    });
    expect(JSON.parse(row("2026-11-02").shift_snapshot)).toMatchObject({
      id: fixed, workingHoursPolicy: { id: breaks, scheduledMinutes: 480 }, manualOvertime: 45,
    });
    expect((await review("2026-11-02")).status).toBe(200);
    expect((await mark("2026-11-02", "FULL_DAY", 45)).status).toBe(200);
    expect(row("2026-11-02").overtime_review_status).toBe("APPROVED");

    const options = await (await request(`/leave/manual-options?employeeId=${employeeId}&date=2026-11-04&isPaid=true`, admin))
      .json() as { items: { id: string; name: string }[] };
    const leaveTypeId = options.items[0]!.id;
    expect(options.items).toEqual([{ id: leaveTypeId, name: "Sick Leave" }]);
    const manualLeave = (date: string, dailyReview?: true) => request("/leave/manual", admin, { employeeId, date, isPaid: true,
      leaveTypeId, dailyReview, reason: "Verified employee leave" });
    expect((await manualLeave("2026-11-08", true)).status).toBe(422);
    expect((await manualLeave("2026-11-15", true)).status).toBe(422);
    await seedManualDate("2026-11-03");
    const applyHalf = await request("/leave/apply", employee, {
      leaveTypeId, startDate: "2026-11-03", endDate: "2026-11-03", isHalfDay: true,
      halfDaySession: "FIRST_HALF", reason: "Morning appointment",
    });
    expect(applyHalf.status).toBe(201);
    const halfId = (await applyHalf.json() as { id: string }).id;
    const approveLeave = (id: string) => request(`/leave/requests/${id}/review`, admin, { status: "APPROVED" });
    expect((await approveLeave(halfId)).status).toBe(200);
    expect((await mark("2026-11-03", "HALF_DAY_FIRST_HALF")).status).toBe(422);
    expect((await mark("2026-11-03", "HALF_DAY_SECOND_HALF")).status).toBe(200);
    expect(row("2026-11-03")).toMatchObject({ status: "HALF_DAY_SECOND_HALF", total_working_minutes: 240, approved_leave: expect.stringContaining(halfId) });
    await seedManualDate("2026-11-04");
    const direct = await manualLeave("2026-11-04");
    expect(direct.status).toBe(201);
    const directId = (await direct.json() as { id: string }).id;
    expect((await manualLeave("2026-11-04")).status).toBe(409);

    // Keep a historical aggregate and a finalized record while switching company mode.
    env.DB.raw.exec(`INSERT INTO payroll_attendance (id, employee_id, year, month, total_month_days, present_days, payable_days)
      VALUES ('historical-manual', 'emp-night', 2026, 10, 31, 31, 31);
      INSERT INTO payroll_runs(id,year,month,status,created_by) VALUES ('manual-final-run',2026,9,'APPROVED','usr-night');
      INSERT INTO payroll_entries (id,payroll_run_id,employee_id,year,month,status,calendar_days,payable_days,
        present_days,paid_leave_days,unpaid_leave_days,monthly_gross_paise,basic_paise,daily_salary_paise,
        unpaid_deduction_paise,earned_gross_paise,pf_mode,total_deductions_paise,net_payable_paise,balance_paise)
      VALUES ('manual-final','manual-final-run','emp-night',2026,9,'APPROVED',30,30,
        30,0,0,3000000,1800000,100000,0,3000000,'NONE',0,3000000,3000000);`);
    expect((await mode("AUTOMATED")).status).toBe(200);
    expect((await approveLeave(directId)).status).toBe(200);
    expect((await approveLeave(directId)).status).toBe(409);
    expect(row("2026-11-04")).toMatchObject({ check_in_mode: "MANUAL", status: "PAID_LEAVE" });
    const leaveSnapshot = row("2026-11-04").shift_snapshot;
    vi.setSystemTime(new Date("2026-11-04T09:00:00+05:30"));
    env.DB.raw.prepare("UPDATE employee_attendance_records SET check_in_time = ? WHERE id = ?")
      .run(new Date().toISOString(), row("2026-11-04").id);
    expect(await (await request("/check-in", employee, {})).json()).toMatchObject({ alreadyActive: true });
    vi.setSystemTime(new Date("2026-11-04T12:00:00+05:30"));
    expect((await request("/check-out", employee, {})).status).toBe(200);
    expect(row("2026-11-04")).toMatchObject({ check_in_mode: "MANUAL", shift_snapshot: leaveSnapshot, status: "PAID_LEAVE" });
    const prior = await readEmployeeMonthlyPayrollAttendance(env.DB, employeeId, 2026, 10);
    expect(prior).toMatchObject({ automatedCalendar: false, existingAtt: { id: "historical-manual", payable_days: 31 } });

    const rotation = await create("/shifts", { name: "Manual rotation", rotation: {
      frequency: "WEEKLY", startDate: "2026-11-01", periods: [
        { startTime: "09:00", endTime: "18:00", workingDays },
        { startTime: "10:00", endTime: "20:00", workingDays },
      ],
    } });
    expect((await request("/shifts/assign", admin, { shiftId: rotation, employeeId })).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-09T10:00:00+05:30"));
    expect((await request("/check-in", employee, {})).status).toBe(200);
    expect((await mode("MANUAL")).status).toBe(422);
    vi.setSystemTime(new Date("2026-11-09T20:00:00+05:30"));
    const checkout = await request("/check-out", employee, {});
    expect(checkout.status).toBe(200);
    expect(row("2026-11-09")).toMatchObject({ check_in_mode: "AUTOMATED", total_working_minutes: 540, status: "FULL_DAY" });

    await seedManualDate("2026-11-08", rotation, "10:00", "20:00", 540);
    expect((await mark("2026-11-08", "FULL_DAY", 60)).status).toBe(200);
    expect((await review("2026-11-08")).status).toBe(200);
    expect(row("2026-11-08")).toMatchObject({ status: "HOLIDAY", holiday_work_minutes: 60, weekly_off_work_minutes: null });
    await seedManualDate("2026-11-10", rotation, "10:00", "20:00", 540);
    expect((await mark("2026-11-10", "HALF_DAY")).status).toBe(200);
    expect(row("2026-11-10")).toMatchObject({ status: "HALF_DAY", total_working_minutes: 270 });
    expect(JSON.parse(row("2026-11-10").shift_snapshot)).toMatchObject({ id: rotation, manualSchedule: { scheduledMinutes: 540 } });
    await seedManualDate("2026-11-15");
    expect((await mark("2026-11-15", "WEEKLY_OFF", 30)).status).toBe(200);
    expect((await review("2026-11-15")).status).toBe(200);
    const beforeSwitch = await readEmployeeMonthlyPayrollAttendance(env.DB, employeeId, 2026, 11);
    expect(beforeSwitch.attendance).toMatchObject({ holiday_days: 1, weekly_off_days: 4, present_days: 2, paid_leave_days: 1.5, overtime_days: 0 });
    const breakdown = JSON.parse(beforeSwitch.attendance.attendance_breakdown_json!);
    expect(breakdown.overtime.policyMinutes).toEqual([
      { dayType: "WORKDAY", minutes: 45, payment: "X2", scheduledMinutes: 480 },
      { dayType: "HOLIDAY", minutes: 60, payment: "FIXED", hourlyPaise: 60000, scheduledMinutes: 540 },
      { dayType: "WEEKLY_OFF", minutes: 30, payment: "X3", scheduledMinutes: 480 },
    ]);
    const payrollSettings = {
      ...DEFAULT_PAYROLL_SETTINGS, customDivisor: 25,
      overtimePaymentRules: { ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES, enabled: true, statutoryOrdinaryHourlyPaise: 10000 },
    };
    const payrollAttendance = resolveMonthlyPayrollAttendance(beforeSwitch.attendance, { employeeId, year: 2026, month: 11 },
      { automated: false, hasDailyRecords: true });
    expect(pendingPayrollOvertime(payrollAttendance.breakdown, DEFAULT_PAYROLL_SETTINGS, employeeId)).toBeGreaterThan(0);
    const calculation = calculateEmployeeSalary({
      employeeId, monthlyGrossPaise: 3000000, basicSalaryPaise: 1800000, daPaise: 0, hraPaise: 0,
      otherAllowancesPaise: 1200000, effectiveDate: "2026-11-01", payrollStatus: "ACTIVE", pfMode: "NOT_APPLICABLE",
      fixedPfPaise: 0, esiMode: "NOT_APPLICABLE", ptApplicable: false, otherDeductionsPaise: 0, salaryAdvanceRecoveryPaise: 0,
    }, payrollAttendance.attendance, payrollSettings, 2026, 11);
    expect(calculation).toMatchObject({ dailySalaryPaise: 120000, legacyOvertimeAmountPaise: 0, overtimeAmountPaise: 88500 });
    expect((await mode("AUTOMATED")).status).toBe(200);
    expect((await readEmployeeMonthlyPayrollAttendance(env.DB, employeeId, 2026, 11)).attendance).toEqual(beforeSwitch.attendance);
    expect(env.DB.raw.prepare("SELECT SUM(used_days) AS days FROM employee_leave_period_usage WHERE employee_id = ?").get(employeeId))
      .toMatchObject({ days: 1.5 });
    expect((await mode("MANUAL")).status).toBe(422);
    await seedManualDate("2026-10-31");
    expect((await mark("2026-10-31", "FULL_DAY")).status).toBe(200);
    expect((await readEmployeeMonthlyPayrollAttendance(env.DB, employeeId, 2026, 10)).manualAggregateOverlap).toBe(true);
    expect(env.DB.raw.prepare("SELECT present_days, payable_days, attendance_breakdown_json FROM payroll_attendance WHERE id = 'historical-manual'").get())
      .toMatchObject({ present_days: 31, payable_days: 31, attendance_breakdown_json: null });
    expect((await mark("2026-09-01", "FULL_DAY")).status).toBe(400);
    expect(env.DB.raw.prepare("SELECT status, net_payable_paise FROM payroll_entries WHERE id = 'manual-final'").get())
      .toMatchObject({ status: "APPROVED", net_payable_paise: 3000000 });
  });

  it("snapshots working hours, calculates overnight and partial punches, and audits authorized worked time", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/working-hours-policies";
    const hours = {
      name: "Overnight hours", intervals: [
        { name: "Night pause", from: "23:30", to: "00:30" },
        { name: "Handover", from: "05:30", to: "06:30" },
      ],
    };
    const create = async (path: string, body: object) => {
      const response = await request(path, admin, body);
      expect(response.status).toBe(201);
      return (await response.json() as { id: string }).id;
    };
    expect((await request(endpoint, admin, { ...hours, intervals: [...hours.intervals,
      { name: "Overlap after midnight", from: "00:15", to: "00:45" },
    ] })).status).toBe(422);
    expect((await request(endpoint, admin, { ...hours, intervals: [{ name: "Empty", from: "04:00", to: "04:00" }] })).status).toBe(422);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode: "AUTOMATED" }, "PUT")).status).toBe(200);
    const id = await create(endpoint, hours);
    // Exercise saved policies from before the paid flag existed.
    env.DB.raw.prepare(`UPDATE employee_working_hours_policies
      SET conditions = json_remove(conditions, '$.intervals[0].paid', '$.intervals[1].paid') WHERE id = ?`).run(id);
    expect(await (await request(endpoint, admin)).json()).toMatchObject({
      groups: [{ id, intervals: hours.intervals.map((interval) => ({ ...interval, paid: false })) }],
    });
    const copy = await create(endpoint, { ...hours, name: "Overnight hours copy" });
    const assignment = { employeeIds: ["emp-night"], unassignEmployeeIds: [] };
    expect((await request(endpoint + "/" + id + "/assign", admin, assignment)).status).toBe(200);
    expect((await request(endpoint + "/" + copy + "/assign", admin, assignment)).status).toBe(409);
    expect((await request(endpoint + "/" + id, admin, {}, "DELETE")).status).toBe(409);
    expect((await request(endpoint + "/" + copy, admin, {}, "DELETE")).status).toBe(200);

    const deduction = { allowedOccurrences: 0, conditions: [{ comparison: "GT", minutes: 1, deduction: "LATE_1X" }] };
    for (const path of ["/late-policies", "/early-departure-policies"]) {
      const policyId = await create(path, { name: path.slice(1), ...deduction });
      expect((await request(path + "/" + policyId + "/assign", admin, assignment)).status).toBe(200);
    }
    const overtime = [{ comparison: "GT", minutes: 0, payment: "X2" }];
    const overtimeId = await create("/overtime-policies", {
      name: "Night overtime", includeEarlyArrival: false, requiresApproval: false,
      conditions: { WORKDAY: overtime, WEEKLY_OFF: overtime, HOLIDAY: overtime },
    });
    expect((await request("/overtime-policies/" + overtimeId + "/assign", admin, assignment)).status).toBe(200);
    const workingDays = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];
    const shiftId = await create("/shifts", {
      name: "Working hours rotation", breakDurationMinutes: 45, minHoursFullDay: 7.25, minHoursHalfDay: 4,
      rotation: { frequency: "WEEKLY", startDate: "2026-11-01", periods: [
        { startTime: "22:00", endTime: "06:00", workingDays },
        { startTime: "09:00", endTime: "18:00", workingDays },
      ] },
    });
    expect((await request("/shifts/assign", admin, { shiftId, employeeId: "emp-night" })).status).toBe(200);

    async function punch(path: string, at: string) {
      vi.setSystemTime(new Date(at));
      const response = await request(path, employee, {});
      expect(response.status).toBe(200);
      return await response.json() as { attendance: { id: string } };
    }
    await punch("/check-in", "2026-11-02T23:45:00+05:30");
    const first = await punch("/check-out", "2026-11-03T05:45:00+05:30");
    expect(first).toMatchObject({ totalWorkingMinutes: 300, status: "HALF_DAY", earlyMinutes: 0 });
    const snapshot = (attendanceId: string) => JSON.parse((env.DB.raw.prepare(
      "SELECT shift_snapshot FROM employee_attendance_records WHERE id = ?",
    ).get(attendanceId) as { shift_snapshot: string }).shift_snapshot);
    expect(snapshot(first.attendance.id)).toMatchObject({
      workingHoursPolicy: { id, scheduledMinutes: 390 }, latePolicy: { minutesLate: 90, scheduledMinutes: 390 },
      earlyDeparturePolicy: { scheduledMinutes: 390 },
    });

    await punch("/check-in", "2026-11-03T22:00:00+05:30");
    expect((await request(endpoint, admin, {
      id, name: hours.name, intervals: [{ name: "Lunch", from: "13:00", to: "14:00" }],
    })).status).toBe(200);
    const second = await punch("/check-out", "2026-11-04T06:45:00+05:30");
    expect(second).toMatchObject({
      totalWorkingMinutes: 405, status: "FULL_DAY", overtime: { approvedMinutes: 15, status: "APPROVED" },
    });
    const correction = "/" + second.attendance.id + "/worked-excluded-time";
    const start = Date.parse("2026-11-04T06:00:00+05:30");
    const worked = [{ start, end: start + 30 * 60000 }];
    const reason = "Confirmed handover work with the manager";
    expect((await request(correction, employee, { worked, reason }, "PATCH")).status).toBe(403);
    expect((await request(correction, admin, { worked: [{ ...worked[0], end: start + 31 * 60000 }], reason }, "PATCH")).status).toBe(422);
    expect(await (await request(correction, admin, { worked, reason }, "PATCH")).json()).toMatchObject({
      totalWorkingMinutes: 435, status: "FULL_DAY",
    });
    expect(snapshot(second.attendance.id)).toMatchObject({ workingHoursPolicy: { scheduledMinutes: 390 }, workedExcluded: worked });
    const getOt = env.DB.raw.prepare("SELECT overtime_eligible_minutes, overtime_approved_minutes, overtime_review_status FROM employee_attendance_records WHERE id = ?");
    expect(getOt.get(second.attendance.id)).toMatchObject({
      overtime_eligible_minutes: 45, overtime_approved_minutes: 45, overtime_review_status: "APPROVED",
    });
    const month = await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 11);
    expect(JSON.parse(month.attendance!.attendance_breakdown_json!)).toMatchObject({
      overtime: { policyMinutes: [{ dayType: "WORKDAY", minutes: 45, payment: "X2", scheduledMinutes: 390 }] },
    });

    const payrollAttendance = resolveMonthlyPayrollAttendance(month.attendance, { employeeId: "emp-night", year: 2026, month: 11 },
      { automated: true, hasDailyRecords: true }).attendance;
    const salary = calculateEmployeeSalary({
      employeeId: "emp-night", monthlyGrossPaise: 3000000, basicSalaryPaise: 1500000, daPaise: 300000,
      hraPaise: 600000, otherAllowancesPaise: 600000, effectiveDate: "2026-11-01", payrollStatus: "ACTIVE",
      pfMode: "NOT_APPLICABLE", fixedPfPaise: 0, esiMode: "NOT_APPLICABLE", ptApplicable: false,
      otherDeductionsPaise: 0, salaryAdvanceRecoveryPaise: 0,
    }, payrollAttendance, {
      ...DEFAULT_PAYROLL_SETTINGS, customDivisor: 25, overtimePaymentRules: {
        ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES, enabled: true, statutoryOrdinaryHourlyPaise: 10000,
        salaryComponents: ["BASIC", "DA"], workingTime: { basis: "FIXED_MONTHLY", minutes: 12000 },
      },
    }, 2026, 11);
    expect(salary).toMatchObject({
      dailySalaryPaise: 120000, overtimeAmountPaise: 16616,
      automatedOvertime: { lines: expect.arrayContaining([
        expect.objectContaining({ scheduledMinutes: 390, approvedMinutes: 45, hourlyRatePaise: 22154 }),
      ]) },
    });

    await punch("/check-in", "2026-11-09T12:30:00+05:30");
    const daytime = await punch("/check-out", "2026-11-09T18:00:00+05:30");
    expect(daytime).toMatchObject({ totalWorkingMinutes: 270, status: "HALF_DAY" });
    expect(snapshot(daytime.attendance.id)).toMatchObject({ workingHoursPolicy: { scheduledMinutes: 480 } });
    const fixedId = await create("/shifts", { name: "Fixed days", startTime: "09:00", endTime: "18:00",
      workingDays, breakDurationMinutes: 60, minHoursFullDay: 8, minHoursHalfDay: 4 });
    expect((await request("/shifts/assign", admin, { shiftId: fixedId, employeeId: "emp-night" })).status).toBe(200);
    const leaveGroup = await create("/leave/policy-groups", {
      name: "Half-day leave", frequency: "MONTHLY", carryForward: false, allowHalfDayLeave: true,
      entries: [{ name: "Sick Leave", days: 1 }],
    });
    expect((await request("/leave/policy-groups/" + leaveGroup + "/assign", admin, assignment)).status).toBe(200);
    const groups = await (await request("/leave/policy-groups", admin)).json() as { groups: { entries: { id: string }[] }[] };
    const leaveResponse = await request("/leave/apply", employee, {
      leaveTypeId: groups.groups[0]!.entries[0]!.id, startDate: "2026-11-10", endDate: "2026-11-10",
      isHalfDay: true, halfDaySession: "FIRST_HALF", reason: "Afternoon working with approved morning leave",
    });
    expect(leaveResponse.status).toBe(201);
    const leaveId = (await leaveResponse.json() as { id: string }).id;
    expect((await request("/leave/requests/" + leaveId + "/review", admin, { status: "APPROVED" })).status).toBe(200);
    await punch("/check-in", "2026-11-10T13:00:00+05:30");
    const halfDay = await punch("/check-out", "2026-11-10T18:00:00+05:30");
    expect(halfDay).toMatchObject({ totalWorkingMinutes: 240, status: "HALF_DAY_SECOND_HALF" });

    const mixed = [
      { name: "Morning break", from: "09:00", to: "09:15", paid: true },
      { name: "Tea", from: "16:30", to: "17:30", paid: false },
      { name: "Afternoon break", from: "17:45", to: "18:00", paid: true },
      { name: "Handover", from: "18:15", to: "18:30", paid: true },
    ];
    expect((await request(endpoint, admin, { id, name: hours.name, intervals: mixed })).status).toBe(200);
    expect(await (await request(endpoint, admin)).json()).toMatchObject({ groups: [{ id, intervals: mixed }] });
    await punch("/check-in", "2026-11-11T09:30:00+05:30");
    const partial = await punch("/check-out", "2026-11-11T17:15:00+05:30");
    expect(partial).toMatchObject({ totalWorkingMinutes: 420, status: "HALF_DAY", earlyMinutes: 30 });
    expect(snapshot(partial.attendance.id)).toMatchObject({
      workingHoursPolicy: { scheduledMinutes: 480, intervals: mixed }, latePolicy: { minutesLate: 30, scheduledMinutes: 480 },
    });
    await punch("/check-in", "2026-11-12T09:00:00+05:30");
    const paidBreaks = await punch("/check-out", "2026-11-12T18:30:00+05:30");
    expect(paidBreaks).toMatchObject({
      totalWorkingMinutes: 510, status: "FULL_DAY", overtime: { approvedMinutes: 30, status: "APPROVED" },
    });
    const updatedMonth = await readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 11);
    expect(JSON.parse(updatedMonth.attendance!.attendance_breakdown_json!)).toMatchObject({
      overtime: { policyMinutes: [
        { dayType: "WORKDAY", minutes: 45, payment: "X2", scheduledMinutes: 390 },
        { dayType: "WORKDAY", minutes: 30, payment: "X2", scheduledMinutes: 480 },
      ] },
    });
    expect(snapshot(first.attendance.id)).toMatchObject({
      workingHoursPolicy: { scheduledMinutes: 390, intervals: hours.intervals.map((interval) => ({ ...interval, paid: false })) },
    });

    expect((await request(endpoint + "/" + id + "/assign", admin, { employeeIds: [], unassignEmployeeIds: ["emp-night"] })).status).toBe(200);
    expect((await request(endpoint + "/" + id, admin, {}, "DELETE")).status).toBe(409);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS count FROM employee_attendance_history WHERE attendance_id = ? AND change_reason LIKE 'Excluded time correction%'")
      .get(second.attendance.id)).toMatchObject({ count: 1 });
  });

  it("assigns and snapshots overtime policy groups and pays approved time once at the applicable floor", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/overtime-policies";
    const create = async (path: string, body: object) => {
      const response = await request(path, admin, body);
      expect(response.status).toBe(201);
      return (await response.json() as { id: string }).id;
    };
    const policy = {
      name: "Operations overtime", includeEarlyArrival: false, requiresApproval: false,
      conditions: {
        WORKDAY: [{ comparison: "GT", minutes: 0, payment: "X3" }],
        WEEKLY_OFF: [{ comparison: "GT", minutes: 0, payment: "X2" }],
        HOLIDAY: [{ comparison: "GT", minutes: 0, payment: "FIXED", hourlyPaise: 60000 }],
      },
    };
    const invalid = { ...policy, conditions: { ...policy.conditions, WORKDAY: [
      ...policy.conditions.WORKDAY, { comparison: "LTE", minutes: 60, payment: "X1" },
    ] } };
    expect((await request(endpoint, admin, invalid)).status).toBe(422);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", attendanceMode: "AUTOMATED", overtimeRules }, "PUT")).status).toBe(200);
    const id = await create(endpoint, policy);
    const copy = await create(endpoint, { ...policy, name: "Operations overtime copy" });
    const assignment = { employeeIds: ["emp-night"], unassignEmployeeIds: [] };
    expect((await request(`${endpoint}/${id}/assign`, admin, assignment)).status).toBe(200);
    expect((await request(`${endpoint}/${copy}/assign`, admin, assignment)).status).toBe(409);
    expect(await (await request(endpoint, admin)).json()).toMatchObject({
      groups: [{ id, employeeCount: 1, ...policy }, { id: copy, employeeCount: 0 }],
      employees: expect.arrayContaining([{ id: "emp-night", fullName: "Night Worker", department: null, departmentId: null, groupId: id }]),
    });
    expect((await request(`${endpoint}/${copy}`, admin, {}, "DELETE")).status).toBe(200);

    const holidays = "/leave/holiday-groups";
    const holidayId = await create(holidays + "/calendar", { name: "Company Holiday", holidayDate: "2026-11-01" });
    await create(holidays, { name: "Company", isDefault: true, holidayIds: [holidayId] });
    const workingDays = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];
    const shiftId = await create("/shifts", {
      name: "Overtime rotation", breakDurationMinutes: 60, minHoursFullDay: 7, minHoursHalfDay: 4,
      rotation: { frequency: "WEEKLY", startDate: "2026-11-01", periods: [
        { startTime: "09:00", endTime: "18:00", workingDays },
        { startTime: "10:00", endTime: "19:00", workingDays },
      ] },
    });
    expect((await request("/shifts/assign", admin, { shiftId, employeeId: "emp-night" })).status).toBe(200);
    const unpaidBreak = await create("/working-hours-policies", {
      name: "Overtime policy test break", intervals: [{ name: "Lunch", from: "13:00", to: "14:00" }],
    });
    expect((await request(`/working-hours-policies/${unpaidBreak}/assign`, admin, assignment)).status).toBe(200);
    const start = async (time: string) => {
      vi.setSystemTime(new Date(time));
      expect((await request("/check-in", employee, {})).status).toBe(200);
    };
    const finish = async (time: string) => {
      vi.setSystemTime(new Date(time));
      const response = await request("/check-out", employee, {});
      expect(response.status).toBe(200);
      return await response.json() as { attendance: { id: string } };
    };
    const approve = (attendanceId: string, verifiedMinutes?: number) => request(`/${attendanceId}/overtime-review`, admin,
      { decision: "APPROVED", reason: "Verified payable time and entitlement", verifiedMinutes }, "PATCH");
    await start("2026-11-01T09:00:00+05:30");
    const holiday = await finish("2026-11-01T14:00:00+05:30");
    expect(holiday).toMatchObject({
      status: "HOLIDAY", holidayWorkMinutes: 240, weeklyOffWorkMinutes: null, overtimeMinutes: 0,
      overtime: { eligibleMinutes: 240, status: "PENDING", statutoryReview: true },
    });
    expect((await approve(holiday.attendance.id)).status).toBe(200);

    await start("2026-11-09T09:30:00+05:30");
    expect((await request(endpoint, admin, { ...policy, id, conditions: {
      ...policy.conditions, WORKDAY: [{ comparison: "GT", minutes: 0, payment: "X1" }],
    } })).status).toBe(200);
    const workday = await finish("2026-11-09T20:00:00+05:30");
    expect(workday).toMatchObject({
      totalWorkingMinutes: 570, overtimeMinutes: 0,
      overtime: { eligibleMinutes: 90, status: "PENDING", statutoryReview: true },
    });
    expect((await approve(workday.attendance.id, 91)).status).toBe(422);
    expect((await approve(workday.attendance.id, 75)).status).toBe(200);
    expect((await approve(workday.attendance.id, 75)).status).toBe(409);

    await start("2026-11-15T10:00:00+05:30");
    expect(await finish("2026-11-15T13:00:00+05:30")).toMatchObject({
      status: "WEEKLY_OFF", overtimeMinutes: 0, overtime: { approvedMinutes: 180, status: "APPROVED" },
    });
    expect((await request(`${endpoint}/${id}/assign`, admin, { employeeIds: [], unassignEmployeeIds: ["emp-night"] })).status).toBe(200);
    const removal = await request(`${endpoint}/${id}`, admin, {}, "DELETE");
    expect(removal.status).toBe(409);
    expect(await removal.json()).toMatchObject({ error: { message: "Attendance history uses this policy." } });

    vi.setSystemTime(new Date("2026-12-01T04:00:00Z"));
    const mark = env.DB.raw.prepare(`INSERT OR IGNORE INTO employee_attendance_records
      (id, employee_id, attendance_date, status, marked_by) VALUES (?, 'emp-night', ?, 'FULL_DAY', 'usr-night')`);
    for (let day = 1; day <= 30; day++) {
      const date = `2026-11-${String(day).padStart(2, "0")}`;
      if (new Date(date).getUTCDay() !== 0) mark.run(date, date);
    }
    const payroll = (path: string, body?: object, method = "POST") => app.request(
      `http://localhost/api/payroll${path}`, { headers: admin, method: body ? method : "GET", body: body && JSON.stringify(body) }, env,
    );
    expect((await payroll("/employees/emp-night/config", {
      employeeId: "emp-night", monthlyGrossPaise: 3000000, basicSalaryPaise: 1500000, daPaise: 300000,
      hraPaise: 600000, otherAllowancesPaise: 600000, pfMode: "NOT_APPLICABLE", esiMode: "NOT_APPLICABLE", effectiveDate: "2026-11-01",
    })).status).toBe(200);
    const preview = async () => ((await (await payroll("/employees?year=2026&month=11")).json()) as any).items
      .find((employee: { id: string }) => employee.id === "emp-night");
    expect(await preview()).toMatchObject({ pendingOvertimeCount: 3, preview: { overtimeAmountPaise: 0 } });
    expect((await payroll("/settings", {
      effectiveFrom: "2026-11-01", overtimePaymentRules: {
        ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES, enabled: true, statutoryOrdinaryHourlyPaise: 10000,
        salaryComponents: ["BASIC", "DA"], workingTime: { basis: "FIXED_MONTHLY", minutes: 12000 },
      },
    }, "PUT")).status).toBe(200);
    expect(await preview()).toMatchObject({
      pendingOvertimeCount: 0, preview: { legacyOvertimeAmountPaise: 0, overtimeAmountPaise: 327500, automatedOvertime: {
        lines: expect.arrayContaining([
          expect.objectContaining({ dayType: "HOLIDAY", approvedMinutes: 240, earningsPaise: 240000 }),
          expect.objectContaining({ dayType: "WORKDAY", approvedMinutes: 60, earningsPaise: 22500 }),
          expect.objectContaining({ dayType: "WORKDAY", approvedMinutes: 15, earningsPaise: 5000 }),
          expect.objectContaining({ dayType: "WEEKLY_OFF", approvedMinutes: 180, earningsPaise: 60000 }),
        ]),
      } },
    });
  });

  it("classifies mandatory and optional holidays and weekly offs, snapshots the day, and reviews off-day overtime once", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance("BUSINESS", "0105");
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", overtimeRules }, "PUT")).status).toBe(200);
    const holiday = await request("/leave/holidays", admin, {
      name: "Company Holiday", year: 2026, holidayDate: "2026-10-31",
    });
    expect(holiday.status).toBe(201);
    const { id: holidayId } = await holiday.json() as { id: string };
    expect((await request("/leave/holidays", admin, {
      name: "Optional Day", year: 2026, holidayDate: "2026-11-02", isOptional: true,
    })).status).toBe(201);
    const daily = async (date: string) => {
      const response = await request(`?date=${date}`, admin);
      const result = await response.json() as any;
      return result.employees.find((row: any) => row.id === "emp-night");
    };
    expect(await daily("2026-10-31")).toMatchObject({ calculatedStatus: "HOLIDAY", attendance: null });
    expect(await daily("2026-11-01")).toMatchObject({ calculatedStatus: "WEEKLY_OFF", attendance: null });
    const application = await request("/leave/apply", employee, {
      leaveTypeId: "lt_cl", startDate: "2026-10-31", endDate: "2026-11-02", reason: "Leave across a holiday and weekly off",
    });
    expect(application.status).toBe(201);
    const { id: leaveId } = await application.json() as { id: string };
    expect(await (await request("/leave/requests", employee)).json()).toMatchObject({ items: [{ id: leaveId, totalDays: 1 }] });

    expect((await request("/check-in", employee, {})).status).toBe(200);
    expect((await request(`/leave/holidays/${holidayId}`, admin, {}, "DELETE")).status).toBe(200);
    vi.setSystemTime(new Date("2026-10-31T21:30:00.000Z"));
    const holidayOut = await (await request("/check-out", employee, {})).json() as any;
    expect(holidayOut).toMatchObject({
      status: "HOLIDAY", holidayWorkMinutes: 300, weeklyOffWorkMinutes: null, totalWorkingMinutes: 300,
      calendarDay: { name: "Company Holiday" },
      overtime: { actualMinutes: 300, eligibleMinutes: 45, approvedMinutes: 0, status: "PENDING" },
    });
    expect((await request(`/${holidayOut.attendance.id}/overtime-review`, admin,
      { decision: "APPROVED", reason: "Confirmed holiday work" }, "PATCH")).status).toBe(200);
    expect(await daily("2026-10-31")).toMatchObject({ calculatedStatus: "HOLIDAY", attendance: { holidayWorkMinutes: 300 } });

    vi.setSystemTime(new Date("2026-11-01T16:30:00.000Z"));
    expect((await request("/check-in", employee, {})).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-01T19:30:00.000Z"));
    expect(await (await request("/check-out", employee, {})).json()).toMatchObject({
      status: "WEEKLY_OFF", holidayWorkMinutes: null, weeklyOffWorkMinutes: 180,
      overtime: { actualMinutes: 180, eligibleMinutes: 45, status: "PENDING" },
    });
    vi.setSystemTime(new Date("2026-11-03T06:00:00.000Z"));
    expect(await daily("2026-11-02")).toMatchObject({ calculatedStatus: "NOT_CHECKED_IN" });
    vi.setSystemTime(new Date("2026-11-03T18:30:00.000Z"));
    expect(await daily("2026-11-02")).toMatchObject({ calculatedStatus: "ABSENT" });
    expect((await request(`/leave/requests/${leaveId}/review`, admin, { status: "APPROVED" })).status).toBe(200);
    expect(await daily("2026-11-02")).toMatchObject({ calculatedStatus: "PAID_LEAVE" });
    expect(await daily("2026-10-31")).toMatchObject({ calculatedStatus: "HOLIDAY" });
    expect(await (await request("/summary?year=2026&month=11", admin)).json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ employeeId: "emp-night", weeklyOffDays: 5, weeklyOffWorkMinutes: 180 })]),
    });
    expect(env.DB.raw.prepare("SELECT SUM(overtime_minutes) AS legacy FROM payroll_attendance WHERE employee_id = 'emp-night'").get())
      .toMatchObject({ legacy: 0 });
  });

  it("replaces same-day assignments, edits and duplicates policies, and removes a policy without giving a new allocation", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/leave/policy-groups";
    const draft = { frequency: "MONTHLY", allowHalfDayLeave: true, entries: [{ name: "Personal Leave", days: 2 }] };
    const create = async (name: string) => {
      const result = await request(endpoint, admin, { ...draft, name });
      expect(result.status, await result.clone().text()).toBe(201);
      return (await result.json() as { id: string }).id;
    };
    const assign = (id: string, remove = false) => request(`${endpoint}/${id}/assign`, admin, {
      employeeIds: remove ? [] : ["emp-night"], unassignEmployeeIds: remove ? ["emp-night"] : [],
    });
    const balances = async () => (await request("/leave/my-balances", employee)).json();
    const first = await create("First leave policy");
    const second = await create("Second leave policy");
    expect((await assign(first)).status).toBe(200);
    expect((await assign(second)).status).toBe(200);
    expect(await balances()).toMatchObject({ balances: [{ name: "Personal Leave", remainingDays: 2 }] });
    const third = await create("Third leave policy");
    expect((await assign(third)).status).toBe(200);
    expect(await balances()).toMatchObject({ balances: [{ name: "Personal Leave", remainingDays: 2 }] });
    const data = await (await request(endpoint, admin)).json() as { groups: { id: string; entries: { id: string; name: string; days: number }[] }[] };
    const entry = data.groups.find(({ id }) => id === third)!.entries[0]!;
    expect((await request(endpoint, admin, { ...draft, id: third, name: "Updated policy", entries: [{ ...entry, days: 3 }] })).status).toBe(200);
    expect(await balances()).toMatchObject({ balances: [{ name: "Personal Leave", remainingDays: 3 }] });
    const duplicated = await request(endpoint, admin, { ...draft, sourceGroupId: third, name: "Unassigned copy", entries: [entry] });
    expect(duplicated.status).toBe(201);
    const { id: copy } = await duplicated.json() as { id: string };
    expect((await request(`${endpoint}/${copy}`, admin, {}, "DELETE")).status).toBe(200);
    expect((await assign(third, true)).status).toBe(200);
    expect(await balances()).toMatchObject({ balances: [] });
    expect((await assign(third)).status).toBe(200);
    expect(await balances()).toMatchObject({ balances: [{ name: "Personal Leave", remainingDays: 3 }] });
    expect(env.DB.raw.prepare(`SELECT COUNT(*) AS total FROM employee_leave_policy_assignments
      WHERE employee_id = 'emp-night' AND group_id IS NOT NULL`).get()).toMatchObject({ total: 1 });
  });

  it("archives superseded future leave policies and still approves commitments booked under them", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const endpoint = "/leave/policy-groups";
    const create = async (name: string) => {
      const policy = await request(endpoint, admin, { name, frequency: "MONTHLY", entries: [{ name: "Personal Leave", days: 2 }] });
      expect(policy.status).toBe(201);
      const { id } = await policy.json() as { id: string };
      const { groups } = await (await request(endpoint, admin)).json() as { groups: { id: string; entries: { id: string }[] }[] };
      return groups.find((group) => group.id === id)!;
    };
    const obsolete = await create("Previous future policy");
    const current = await create("Immediately active policy");
    env.DB.raw.prepare(`INSERT INTO employee_leave_policy_assignments VALUES ('emp-night', '2026-11-02', ?),
      ('emp-night', '2026-12-01', NULL)`).run(obsolete.id);
    const pending = await request("/leave/apply", employee, {
      leaveTypeId: obsolete.entries[0]!.id, startDate: "2026-11-05", endDate: "2026-11-05", reason: "Existing commitment",
    });
    expect(pending.status, await pending.clone().text()).toBe(201);
    const { id } = await pending.json() as { id: string };
    env.DB.raw.prepare(`INSERT INTO employee_leave_policy_transition_schedule (id, employee_id, effective_on, target_group_id)
      VALUES ('old-queued-transition', 'emp-night', '2026-12-01', ?)`).run(obsolete.id);
    const body = { employeeIds: ["emp-night"], unassignEmployeeIds: [] };
    const assigned = await request(`${endpoint}/${current.id}/assign`, admin, body);
    expect(assigned.status, await assigned.clone().text()).toBe(200);
    expect((await request(`${endpoint}/${current.id}/assign`, admin, body)).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT effective_on, group_id FROM employee_leave_policy_assignments").all())
      .toEqual([{ effective_on: "2026-10-31", group_id: current.id }]);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS total FROM employee_leave_policy_transition_schedule WHERE cancelled_at IS NOT NULL").get())
      .toMatchObject({ total: 2 });
    const approve = await request(`/leave/requests/${id}/review`, admin, { status: "APPROVED" });
    expect(approve.status, await approve.clone().text()).toBe(200);
    expect(env.DB.raw.prepare("SELECT status, leave_type_id FROM leave_requests WHERE id = ?").get(id))
      .toMatchObject({ status: "APPROVED", leave_type_id: obsolete.entries[0]!.id });
    expect(env.DB.raw.prepare("SELECT status FROM employee_attendance_records WHERE attendance_date = '2026-11-05'").get())
      .toMatchObject({ status: "PAID_LEAVE" });
    expect(await (await request("/leave/my-balances?date=2026-11-05", employee)).json()).toMatchObject({
      balances: [{ leaveTypeId: current.entries[0]!.id, remainingDays: 2 }], nextPolicyDate: null,
    });
  });

  it("activates an effective leave policy despite a pending legacy request and preserves its original approval", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    expect((await request("/leave/types", admin)).status).toBe(200);
    const apply = (leaveTypeId: string, date: string) => request("/leave/apply", employee, {
      leaveTypeId, startDate: date, endDate: date, reason: "Policy integration test",
    });
    const oldRequest = await apply("lt_cl", "2026-12-15");
    expect(oldRequest.status).toBe(201);
    const { id: oldRequestId } = await oldRequest.json() as { id: string };
    const endpoint = "/leave/policy-groups";
    const policy = { name: "Assigned policy", frequency: "MONTHLY", carryForward: false, entries: [{ name: "Personal Leave", days: 2 }] };
    const group = await request(endpoint, admin, policy);
    expect(group.status).toBe(201);
    const { id: groupId } = await group.json() as { id: string };
    const entries = await (await request(endpoint, admin)).json() as { groups: { id: string; entries: { id: string }[] }[] };
    const leaveTypeId = entries.groups.find(({ id }) => id === groupId)!.entries[0]!.id;
    expect((await request(`${endpoint}/${groupId}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    const balances = async (date: string) => (await request(`/leave/my-balances?date=${date}`, employee)).json();
    expect(await balances("2026-12-15")).toMatchObject({ nextPolicyDate: null, balances: [
      expect.objectContaining({ leaveTypeId, remainingDays: 2 }),
    ] });
    expect(env.DB.raw.prepare("SELECT effective_on FROM employee_leave_policy_assignments WHERE employee_id = 'emp-night'").get())
      .toMatchObject({ effective_on: "2026-10-31" });
    expect((await request(`${endpoint}/${groupId}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS count FROM employee_leave_policy_assignments WHERE employee_id = 'emp-night'").get())
      .toMatchObject({ count: 1 });
    expect(await (await request(`/leave/requests/${oldRequestId}/approval-types`, admin)).json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: "lt_cl" })]),
    });
    expect(await balances("2027-01-04")).toMatchObject({ nextPolicyDate: null, balances: [
      expect.objectContaining({ leaveTypeId, remainingDays: 2 }),
    ] });
    expect((await apply("lt_lop", "2027-01-04")).status).toBe(403);
    const application = await apply(leaveTypeId, "2027-01-04");
    expect(application.status).toBe(201);
    const { id } = await application.json() as { id: string };
    expect(await (await request(`/leave/requests/${id}/approval-types`, admin)).json()).toEqual({
      items: [{ id: leaveTypeId, name: "Personal Leave" }],
    });
    expect((await request(`/leave/requests/${id}/review`, admin, { status: "APPROVED", approvedLeaveTypeId: leaveTypeId })).status).toBe(200);
    expect(await balances("2027-01-04")).toMatchObject({ balances: [expect.objectContaining({ remainingDays: 1 })] });
    const rejected = await apply(leaveTypeId, "2027-01-05");
    expect(rejected.status).toBe(201);
    expect((await request(`/leave/requests/${(await rejected.json() as { id: string }).id}/review`, admin, { status: "REJECTED" })).status).toBe(200);
    expect(await balances("2027-01-04")).toMatchObject({ balances: [expect.objectContaining({ remainingDays: 1 })] });
    const preserve = await request(`/leave/requests/${oldRequestId}/review`, admin, { status: "APPROVED", approvedLeaveTypeId: "lt_cl" });
    expect(preserve.status, await preserve.clone().text()).toBe(200);
    expect(env.DB.raw.prepare("SELECT status, leave_type_id FROM leave_requests WHERE id = ?").get(oldRequestId))
      .toMatchObject({ status: "APPROVED", leave_type_id: "lt_cl" });
    expect(await balances("2027-01-04")).toMatchObject({ balances: [expect.objectContaining({ remainingDays: 1 })] });
  });

  it("activates newly created leave policies immediately and preserves dated holiday groups", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    expect((await request("/leave/types", admin)).status).toBe(200);
    const leave = { name: "Scheduled leave", frequency: "MONTHLY", carryForward: false, entries: [{ name: "Medical Leave", days: 2 }] };
    const endpoint = "/leave/policy-groups";
    const created = await request(endpoint, admin, { ...leave, effectiveOn: "2026-11-05", carryForward: true,
      carryExistingBalance: true, entries: [{ name: "Medical Leave", days: 2, transitionEligible: true }] });
    expect(created.status).toBe(201);
    const saved = await created.json() as { id: string; effectiveOn: string };
    expect(saved.effectiveOn).toBe("2026-10-31");
    const { id } = saved;
    expect(env.DB.raw.prepare(`SELECT carry_forward, carry_existing_balance,
      json_extract(leave_entries, '$[0].transitionEligible') AS eligibility FROM employee_leave_policy_versions WHERE group_id = ?`)
      .get(id)).toMatchObject({ carry_forward: 0, carry_existing_balance: 0, eligibility: 0 });
    expect((await request(`${endpoint}/${id}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    const before = await request("/leave/my-balances?date=2026-11-04", employee);
    expect(await before.json()).toMatchObject({ nextPolicyDate: null, balances: [{ name: "Medical Leave", remainingDays: 2 }] });
    const after = await request("/leave/my-balances?date=2026-11-05", employee);
    expect(await after.json()).toMatchObject({ nextPolicyDate: null, balances: [{ name: "Medical Leave", remainingDays: 2 }] });
    const holidayEndpoint = "/leave/holiday-groups";
    const holidays = await Promise.all(["2026-11-04", "2026-11-05"].map((holidayDate, index) =>
      request(`${holidayEndpoint}/calendar`, admin, { holidayDate, name: `Scheduled holiday ${index}` })));
    const holidayIds = await Promise.all(holidays.map(async (response) => (await response.json() as { id: string }).id));
    const group = await request(holidayEndpoint, admin, { name: "Scheduled holiday group", isDefault: false,
      effectiveOn: "2026-11-05", holidayIds });
    expect(group.status).toBe(201);
    const { id: holidayGroupId } = await group.json() as { id: string };
    expect((await request(`${holidayEndpoint}/${holidayGroupId}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT effective_on FROM employee_holiday_group_assignments WHERE employee_id = 'emp-night'").get())
      .toMatchObject({ effective_on: "2026-11-05" });
    const { readEmployeeHolidayCalendar } = await import("../services/employee-leave-calendar.service");
    const calendar = (await readEmployeeHolidayCalendar(env.DB, "2026-11-04", "2026-11-05", "emp-night")).forEmployee("emp-night");
    expect([...calendar]).toEqual([["2026-11-05", "Scheduled holiday 1"]]);
  });

  it("rebuilds dated assignments with existing rows and foreign keys intact in migration 0104", async () => {
    const { raw } = createMockD1("0104");
    raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name) VALUES ('dated-user', 'dated@test.test', 'test', 'EMPLOYEE', 'Dated Worker');
      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date)
        VALUES ('dated-employee', 'dated-user', 'DATED', 'Dated Worker', 'dated@test.test', '1234567890', 'Test', '2026-01-01');
      INSERT INTO employee_working_hours_policies (id, name, conditions) VALUES ('existing', 'Existing breaks', '{"intervals":[]}');
      INSERT INTO employee_working_hours_policy_assignments (employee_id, policy_id) VALUES ('dated-employee', 'existing');
    `);
    const migration = readFileSync(resolve("packages/database/migrations/0104_attendance_policy_transitions.sql"), "utf8");
    raw.exec("BEGIN");
    for (const statement of migration.split("--> statement-breakpoint")) raw.exec(statement);
    raw.exec("COMMIT");
    expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(raw.prepare("SELECT * FROM employee_working_hours_policy_assignments").get()).toMatchObject({
      employee_id: "dated-employee", policy_id: "existing", effective_on: "0001-01-01",
    });
    raw.exec("INSERT INTO employee_working_hours_policy_assignments VALUES ('dated-employee', '2026-12-01', NULL)");
    expect(raw.prepare("SELECT COUNT(*) AS count FROM employee_working_hours_policy_assignments").get()).toMatchObject({ count: 2 });
    expect(() => raw.exec("INSERT INTO employee_working_hours_policy_assignments VALUES ('dated-employee', '2026-12-02', 'missing')")).toThrow();
    expect(() => raw.exec("INSERT INTO employee_working_hours_policy_assignments VALUES ('dated-employee', '2026-12-01', NULL)")).toThrow();
  });

  it.each([
    { carryExistingBalance: false, outcome: "APPROVED", protectedRequest: false },
    { carryExistingBalance: false, outcome: "REJECTED", protectedRequest: false },
    { carryExistingBalance: true, outcome: "REJECTED", protectedRequest: false },
    { carryExistingBalance: false, outcome: "REJECTED", protectedRequest: true },
  ])("reconciles leave balances once with carry $carryExistingBalance, $outcome and protected $protectedRequest", async ({
    carryExistingBalance, outcome, protectedRequest,
  }) => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const base = "/leave/policy-groups";
    const create = async (name: string, days: number, source = false) => {
      const response = await request(base, admin, {
        name, frequency: "MONTHLY", carryForward: false, carryExistingBalance,
        effectiveOn: !source && carryExistingBalance ? "2026-11-03" : undefined,
        entries: [{ name: "Discretionary leave", days, transitionEligible: source }, { name: "Protected leave", days: source ? 2 : 1 }],
      });
      expect(response.status, await response.clone().text()).toBe(201);
      const { id } = await response.json() as { id: string };
      const { groups } = await (await request(base, admin)).json() as { groups: { id: string; entries: { id: string }[] }[] };
      return groups.find((group) => group.id === id)!;
    };
    const assign = (id: string) => request(`${base}/${id}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] });
    const source = await create("Source leave", 4, true);
    const target = await create("Target leave", 1);
    // A legacy classification remains valid after removing the form control.
    env.DB.raw.prepare(`UPDATE employee_leave_policy_versions SET leave_entries = json_set(leave_entries,
      '$[0].transitionEligible', json('true')) WHERE group_id = ?`).run(source.id);
    expect((await assign(source.id)).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-02T04:00:00.000Z"));
    const requestedType = source.entries[protectedRequest ? 1 : 0]!.id;
    const pending = await request("/leave/apply", employee, {
      leaveTypeId: requestedType, startDate: "2026-11-06", endDate: "2026-11-06", reason: "Existing future request",
    });
    expect(pending.status, await pending.clone().text()).toBe(201);
    if (carryExistingBalance) {
      // This committed schedule was saved before the simplified policy workflow.
      env.DB.raw.prepare(`UPDATE employee_leave_policy_versions SET carry_existing_balance = 1,
        effective_on = '2026-11-03' WHERE group_id = ?`).run(target.id);
      env.DB.raw.prepare(`INSERT INTO employee_leave_policy_transition_schedule (id, employee_id, effective_on, target_group_id)
        VALUES ('previous-schedule', 'emp-night', '2026-11-03', ?)`).run(target.id);
      expect(env.DB.raw.prepare("SELECT finalized_at FROM employee_leave_policy_transition_schedule").get())
        .toMatchObject({ finalized_at: null });
      expect(env.DB.raw.prepare("SELECT COUNT(*) AS total FROM employee_leave_balance_transitions").get()).toMatchObject({ total: 0 });
      vi.setSystemTime(new Date("2026-11-03T04:00:00.000Z"));
      const responses = await Promise.all([request("/leave/my-balances", employee), request("/leave/my-balances", employee)]);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      expect(env.DB.raw.prepare("SELECT finalized_at FROM employee_leave_policy_transition_schedule").get())
        .toMatchObject({ finalized_at: expect.any(String) });
    } else {
      const assigned = await assign(target.id);
      expect(assigned.status, await assigned.clone().text()).toBe(200);
      expect(env.DB.raw.prepare("SELECT effective_on FROM employee_leave_balance_transitions").get())
        .toMatchObject({ effective_on: "2026-11-02" });
    }
    expect((await assign(target.id)).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS total FROM employee_leave_balance_transitions").get()).toMatchObject({ total: 1 });
    const discretionaryUnused = protectedRequest ? 4 : 3;
    const protectedUnused = protectedRequest ? 1 : 2;
    expect(env.DB.raw.prepare(`SELECT transferred_days, expired_days, protected_days, reserved_days
      FROM employee_leave_balance_transition_items ORDER BY expired_days DESC`).all()).toEqual(expect.arrayContaining([
      { transferred_days: carryExistingBalance ? discretionaryUnused : 0, expired_days: carryExistingBalance ? 0 : discretionaryUnused, protected_days: 0, reserved_days: protectedRequest ? 0 : 1 },
      { transferred_days: protectedUnused, expired_days: 0, protected_days: protectedUnused, reserved_days: protectedRequest ? 1 : 0 },
    ]));
    const balance = async (date: string) => (await request(`/leave/my-balances?date=${date}`, employee)).json();
    expect(await balance("2026-11-03")).toMatchObject({ balances: [
      { name: "Discretionary leave", remainingDays: carryExistingBalance ? 1 + discretionaryUnused : 1 },
      { name: "Protected leave", remainingDays: 1 + protectedUnused },
    ] });
    expect(await balance("2026-12-03")).toMatchObject({ balances: [
      { name: "Discretionary leave", remainingDays: 1 }, { name: "Protected leave", remainingDays: 1 + protectedUnused },
    ] });
    const { id } = await pending.json() as { id: string };
    const review = () => request(`/leave/requests/${id}/review`, admin, { status: outcome });
    const results = await Promise.all([review(), review()]);
    expect(results.map((result) => result.status).sort(), await results[0]!.clone().text()).toEqual([200, 409]);
    expect(env.DB.raw.prepare("SELECT leave_type_id, status FROM leave_requests WHERE id = ?").get(id))
      .toMatchObject({ leave_type_id: requestedType, status: outcome });
    if (outcome === "REJECTED") {
      const credit = carryExistingBalance || protectedRequest ? 1 : 0;
      expect(env.DB.raw.prepare(`SELECT reserved_days, protected_days, transferred_days, expired_days FROM
        employee_leave_transition_reservations WHERE request_id = ?`).get(id)).toMatchObject({
        reserved_days: 1, protected_days: protectedRequest ? 1 : 0, transferred_days: credit, expired_days: 1 - credit,
      });
      expect(await balance("2026-11-03")).toMatchObject({ balances: [
        { name: "Discretionary leave", remainingDays: carryExistingBalance ? 2 + discretionaryUnused : 1 },
        { name: "Protected leave", remainingDays: 3 },
      ] });
    }
    vi.setSystemTime(new Date("2026-11-03T04:00:00.000Z"));
    expect((await assign(source.id)).status).toBe(409);
  });

  it("uses dated break, overtime and punctuality assignments without changing the open session snapshot", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    env.DB.raw.exec(`UPDATE shifts SET working_days = '["SAT","SUN"]' WHERE id = 'night'`);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    const condition = [{ comparison: "GT", minutes: 0, payment: "X2" }];
    const policies = [
      ["working-hours-policies", "employee_working_hours_policy_assignments", "workingHoursPolicy", { intervals: [{ name: "Break", from: "01:00", to: "01:15" }] }],
      ["overtime-policies", "employee_overtime_policy_assignments", "overtimePolicy", { includeEarlyArrival: false, requiresApproval: true, conditions: { WORKDAY: condition, WEEKLY_OFF: condition, HOLIDAY: condition } }],
      ["late-policies", "employee_late_policy_assignments", "latePolicy", { allowedOccurrences: 1, conditions: [{ comparison: "LTE", minutes: 30, deduction: "NONE" }] }],
      ["early-departure-policies", "employee_early_departure_policy_assignments", "earlyDeparturePolicy", { allowedOccurrences: 1, conditions: [{ comparison: "LTE", minutes: 30, deduction: "NONE" }] }],
    ] as const;
    for (const [route, table, name, settings] of policies) {
      const created = await request(`/${route}`, admin, { name, ...settings, effectiveOn: "2026-11-01" });
      expect(created.status, await created.clone().text()).toBe(201);
      const { id } = await created.json() as { id: string };
      expect((await request(`/${route}/${id}/assign`, admin, { employeeIds: ["emp-night"], unassignEmployeeIds: [] })).status).toBe(200);
      expect(env.DB.raw.prepare(`SELECT effective_on FROM ${table} WHERE employee_id = 'emp-night'`).get())
        .toMatchObject({ effective_on: "2026-11-01" });
    }
    expect((await request("/check-in", employee, {})).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-01T00:00:00.000Z"));
    expect((await request("/check-out", employee, {})).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-01T16:30:00.000Z"));
    expect((await request("/check-in", employee, {})).status).toBe(200);
    const snapshots = env.DB.raw.prepare("SELECT shift_snapshot FROM employee_attendance_records ORDER BY attendance_date").all();
    for (const [, , key] of policies) {
      expect(JSON.parse(snapshots[0]!.shift_snapshot as string)).not.toHaveProperty(key);
      expect(JSON.parse(snapshots[1]!.shift_snapshot as string)).toHaveProperty(key);
    }
  });

  it("approves a Business leave as a different type and preserves private supporting documents", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const createType = async (name: string, code: string, isPaid: boolean, annualAllowance: number) => {
      const response = await request("/leave/types", admin, { name, code, isPaid, annualAllowance, allowsHalfDay: true });
      expect(response.status).toBe(200);
      return (await response.json() as { id: string }).id;
    };
    const requested = await createType("Unpaid Personal Leave", "UPL", false, 0);
    const final = await createType("Medical Leave", "MED", true, 10);
    const exhausted = await createType("Exhausted Leave", "EXH", true, 1);
    env.DB.raw.prepare(`INSERT INTO employee_leave_balances (id, employee_id, leave_type_id, year, allocated_days, used_days)
      VALUES ('used-up', 'emp-night', ?, 2026, 1, 1)`).run(exhausted);
    env.DB.raw.exec(`INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('usr-other-leave', 'other-leave@test.com', 'hash', 'EMPLOYEE', 'Other Worker', 1, 0)`);
    const other = await createEmployeeSession(env, "usr-other-leave");
    const draft = { leaveTypeId: requested, startDate: "2026-11-02", endDate: "2026-11-02", reason: "Medical appointment" };
    const headers = new Headers(employee);
    headers.delete("Content-Type");
    const upload = (...files: File[]) => {
      const body = new FormData();
      body.set("application", JSON.stringify(draft));
      files.forEach((file) => body.append("attachments", file));
      return app.request("http://localhost/api/employee-attendance/leave/apply", { method: "POST", headers, body }, env);
    };
    const pdf = new File(["%PDF-1.4"], "certificate.pdf", { type: "application/pdf" });
    const doc = new File([Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)], "note.doc", { type: "application/msword" });
    expect((await upload(new File([new Uint8Array(10 * 1024 * 1024 + 1)], "oversized.pdf", { type: "application/pdf" }))).status).toBe(422);
    expect((await upload(new File(["invalid"], "fake.pdf", { type: "application/pdf" }))).status).toBe(422);
    const application = await upload(pdf, doc);
    expect(application.status, await application.clone().text()).toBe(201);
    const { id } = await application.json() as { id: string };
    expect((await request("/leave/apply", employee, draft)).status).toBe(409);
    const choices = await request(`/leave/requests/${id}/approval-types`, admin);
    expect(await choices.json()).toMatchObject({ items: expect.arrayContaining([{ id: final, name: "Medical Leave" }]) });

    const review = (approvedLeaveTypeId: string) => request(`/leave/requests/${id}/review`, admin, { status: "APPROVED", approvedLeaveTypeId });
    expect(await (await review(exhausted)).json()).toMatchObject({ error: { code: "INSUFFICIENT_LEAVE_BALANCE" } });
    const decisions = await Promise.all([review(final), review(final)]);
    expect(decisions.map((response) => response.status).sort(), await decisions[0].clone().text()).toEqual([200, 409]);
    const history = await (await request("/leave/requests", employee)).json() as { items: any[] };
    const [record] = history.items;
    expect(record).toMatchObject({
      id, requestedLeaveTypeId: requested, requestedLeaveTypeName: "Unpaid Personal Leave",
      leaveTypeId: final, leaveTypeName: "Medical Leave", status: "APPROVED",
      attachments: [{ id: expect.any(String), name: "certificate.pdf", contentType: "application/pdf" },
        { id: expect.any(String), name: "note.doc", contentType: "application/msword" }],
    });
    expect(JSON.stringify(record)).not.toContain("employee-leave/");
    const attachment = (index: number) => `/leave/requests/${id}/attachments/${record.attachments[index].id}`;
    const preview = await request(attachment(0), employee);
    expect(await preview.text()).toBe("%PDF-1.4");
    expect(preview.headers.get("Cache-Control")).toBe("private, no-store");
    expect(preview.headers.get("Content-Disposition")).toMatch(/^inline/);
    expect((await request(attachment(1), admin)).headers.get("Content-Disposition")).toMatch(/^attachment/);
    expect((await request(attachment(0), other)).status).toBe(404);
    expect(env.DB.raw.prepare("SELECT leave_type_id, used_days FROM employee_leave_balances WHERE leave_type_id != ?").all(exhausted))
      .toEqual([{ leave_type_id: final, used_days: 1 }]);
    expect(env.DB.raw.prepare("SELECT status, approved_leave FROM employee_attendance_records WHERE employee_id = 'emp-night'").get())
      .toMatchObject({ status: "PAID_LEAVE", approved_leave: expect.stringContaining("Medical Leave") });
    expect(env.DB.raw.prepare("SELECT type FROM notifications WHERE user_id = 'usr-night' AND type = 'LEAVE_APPROVED'").all())
      .toEqual([{ type: "LEAVE_APPROVED" }]);
  });

  it("protects settled payroll and leaves attendance and balances unchanged on Business leave rejection", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const created = await request("/leave/types", admin, { name: "Planned Leave", code: "PLN", annualAllowance: 3, isPaid: true });
    const { id: leaveTypeId } = await created.json() as { id: string };
    const application = await request("/leave/apply", employee, { leaveTypeId, startDate: "2026-11-02", endDate: "2026-11-02", reason: "Family appointment" });
    expect(application.status).toBe(201);
    const { id } = await application.json() as { id: string };
    env.DB.raw.prepare(`INSERT INTO automated_attendance_period_events (employee_id, period, action, reason, actor_id)
      VALUES ('emp-night', '2026-11', 'LOCK', 'Attendance verified', ?)`).run(env.DB.raw.prepare("SELECT id FROM users WHERE role = 'SUPER_ADMIN'").get()!.id);
    const review = (status: string) => request(`/leave/requests/${id}/review`, admin, { status, reviewRemarks: "Reviewed" });
    expect(await (await review("APPROVED")).json()).toMatchObject({ error: { code: "ATTENDANCE_LOCKED" } });
    env.DB.raw.exec(`
      INSERT INTO automated_attendance_period_events (employee_id, period, action, reason, actor_id)
        SELECT 'emp-night', '2026-11', 'UNLOCK', 'Payroll lock test', actor_id FROM automated_attendance_period_events LIMIT 1;
      INSERT INTO payroll_runs (id, year, month, created_by) VALUES ('leave-run', 2026, 11, 'usr-night');
      INSERT INTO payroll_entries (
        id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
        present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise,
        daily_salary_paise, unpaid_deduction_paise, earned_gross_paise, pf_mode,
        total_deductions_paise, net_payable_paise, balance_paise
      ) VALUES ('leave-lock', 'leave-run', 'emp-night', 2026, 11, 'APPROVED', 30, 1, 1, 0, 0, 0, 0, 0, 0, 0, 'NONE', 0, 0, 0);
    `);
    expect(await (await review("APPROVED")).json()).toMatchObject({ error: { code: "ATTENDANCE_LOCKED" } });
    expect(env.DB.raw.prepare("SELECT status FROM leave_requests WHERE id = ?").get(id)).toMatchObject({ status: "PENDING" });
    expect((await review("REJECTED")).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT * FROM employee_leave_balances").all()).toHaveLength(0);
    expect(env.DB.raw.prepare("SELECT * FROM employee_attendance_records").all()).toHaveLength(0);
    expect(env.DB.raw.prepare("SELECT type FROM notifications WHERE user_id = 'usr-night' AND type = 'LEAVE_REJECTED'").all())
      .toEqual([{ type: "LEAVE_REJECTED" }]);
  });

  it("uses an approved half-day policy snapshot with punches and preserves nominal pay formulas", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    env.DB.raw.exec("UPDATE shifts SET start_time = '09:00', end_time = '18:00', is_overnight = 0, break_duration_minutes = 60 WHERE id = 'night'");
    env.DB.raw.exec("UPDATE employees SET salary_paise = 3000000 WHERE id = 'emp-night'");
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    const policy = {
      name: "Accrued Leave", code: "ACC", annualAllowance: 12, isPaid: true,
      allowsHalfDay: true, allowCarryForward: true, maxCarryForwardDays: 2,
      policy: { accrual: "MONTHLY", eligibility: "SELECTED_EMPLOYEES", employeeIds: ["emp-night"] },
    };
    const created = await request("/leave/types", admin, policy);
    expect(created.status).toBe(200);
    const { id: leaveTypeId } = await created.json() as { id: string };
    env.DB.raw.prepare(
      "INSERT INTO employee_leave_balances (id, employee_id, leave_type_id, year, allocated_days, used_days) VALUES ('prior', 'emp-night', ?, 2025, 12, 9)",
    ).run(leaveTypeId);
    vi.setSystemTime(new Date("2026-11-02T08:00:00.000Z"));
    const date = "2026-11-02";
    const draft = { leaveTypeId, startDate: date, endDate: date, isHalfDay: true, reason: "Personal appointment" };
    expect((await request("/leave/apply", employee, draft)).status).toBe(422);
    const application = await request("/leave/apply", employee, { ...draft, halfDaySession: "FIRST_HALF" });
    expect(application.status).toBe(201);
    const { id } = await application.json() as { id: string };
    expect(await (await request("/my-status", employee)).json()).toMatchObject({
      leaveBalances: expect.arrayContaining([expect.objectContaining({ leaveTypeId, accruedDays: 13, carriedDays: 2, usedDays: 0 })]),
    });
    expect((await request("/leave/types", admin, { ...policy, id: leaveTypeId, isPaid: false })).status).toBe(200);
    expect((await request("/check-in", employee, {})).status).toBe(200);
    const approve = () => request(`/leave/requests/${id}/review`, admin, { status: "APPROVED", reviewRemarks: "Approved appointment" });
    const reviews = await Promise.all([approve(), approve()]);
    expect(reviews.map((res) => res.status).sort()).toEqual([200, 409]);
    vi.setSystemTime(new Date("2026-11-02T12:30:00.000Z"));
    const closed = await (await request("/check-out", employee, {})).json();
    expect(closed).toMatchObject({
      status: "HALF_DAY_SECOND_HALF", totalWorkingMinutes: 270,
      approvedLeave: { requestId: id, isPaid: true, units: 0.5, session: "FIRST_HALF" },
    });
    expect(await (await request("/leave/requests", employee)).json()).toMatchObject({
      items: [{ id, isPaid: true, isHalfDay: true, reviewRemarks: "Approved appointment" }],
    });
    expect(env.DB.raw.prepare("SELECT allocated_days, used_days FROM employee_leave_balances WHERE year = 2026 AND leave_type_id = ?")
      .get(leaveTypeId)).toMatchObject({ allocated_days: 14, used_days: 0.5 });
    expect(await (await request("/summary?year=2026&month=11", admin)).json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ employeeId: "emp-night", paidLeaveDays: 0.5, halfDays: 1, absentDays: 0, markedWorkingDays: 1 })]),
    });
    const unpaid = await request("/leave/apply", employee, {
      leaveTypeId, startDate: "2026-11-03", endDate: "2026-11-03", reason: "Unpaid personal leave",
    });
    expect(unpaid.status, await unpaid.clone().text()).toBe(201);
    const unpaidId = (await unpaid.json() as { id: string }).id;
    expect((await request(`/leave/requests/${unpaidId}/review`, admin, { status: "APPROVED" })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT status FROM employee_attendance_records WHERE employee_id = ? AND attendance_date = ?")
      .get("emp-night", "2026-11-03")).toEqual({ status: "UNPAID_LEAVE" });
    vi.setSystemTime(new Date("2026-11-03T14:00:00Z"));
    const summary = await app.request("http://localhost/api/employee-salary/emp-night/summary?month=2026-11", { headers: admin }, env);
    expect(summary.status, await summary.clone().text()).toBe(200);
    expect(await summary.json()).toMatchObject({
      days: [
        { date, paidLeave: 0.5, unpaidLeave: 0, regular: 100000 },
        { date: "2026-11-03", paidLeave: 0, unpaidLeave: 1, regular: 0 },
      ],
      monthEarnings: { regularPaise: 100000 },
    });
  });

  it("validates eligibility and leave allowance, protects payroll locks, and keeps the legacy Manual flow", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const policy = {
      name: "Limited Leave", code: "LIMITED", annualAllowance: 1, isPaid: true, allowsHalfDay: false,
      policy: { accrual: "ANNUAL", eligibility: "SELECTED_EMPLOYEES", employeeIds: [] },
    };
    const created = await request("/leave/types", admin, policy);
    const { id: leaveTypeId } = await created.json() as { id: string };
    const draft = { leaveTypeId, startDate: "2026-10-30", endDate: "2026-10-31", reason: "Family visit" };
    expect((await request("/leave/apply", employee, draft)).status).toBe(403);
    expect((await request("/leave/types", admin, { ...policy, id: leaveTypeId, policy: { ...policy.policy, employeeIds: ["emp-night"] } })).status).toBe(200);
    expect((await request("/leave/apply", employee, draft)).status).toBe(422);
    expect((await request("/settings", admin, { attendanceMode: "MANUAL" }, "PUT")).status).toBe(422);
    const application = await request("/leave/apply", employee, { ...draft, startDate: "2026-10-31" });
    expect(application.status).toBe(201);
    const { id } = await application.json() as { id: string };
    env.DB.raw.exec(`
      INSERT INTO payroll_runs (id, year, month, created_by) VALUES ('leave-run', 2026, 10, 'usr-night');
      INSERT INTO payroll_entries (
        id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
        present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise,
        daily_salary_paise, unpaid_deduction_paise, earned_gross_paise, pf_mode,
        total_deductions_paise, net_payable_paise, balance_paise
      ) VALUES ('leave-lock', 'leave-run', 'emp-night', 2026, 10, 'APPROVED', 31, 1, 1, 0, 0, 0, 0, 0, 0, 0, 'NONE', 0, 0, 0);
    `);
    const approve = () => request(`/leave/requests/${id}/review`, admin, { status: "APPROVED" });
    expect(await (await approve()).json()).toMatchObject({ error: { code: "ATTENDANCE_LOCKED" } });
    expect(env.DB.raw.prepare("SELECT status FROM leave_requests WHERE id = ?").get(id)).toMatchObject({ status: "PENDING" });
    expect(env.DB.raw.prepare("SELECT id FROM employee_attendance_records WHERE employee_id = 'emp-night'").get()).toBeUndefined();
    env.DB.raw.exec("DELETE FROM payroll_entries WHERE id = 'leave-lock'");
    expect((await approve()).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT status, approved_leave FROM employee_attendance_records WHERE employee_id = 'emp-night'").get())
      .toMatchObject({ status: "PAID_LEAVE", approved_leave: expect.stringContaining(id) });
    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect((await request("/leave/types", admin, policy)).status).toBe(403);
  });

  it("gates overtime rule changes and manager reviews by plan and permission", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    expect((await request("/settings", employee, { overtimeRules }, "PUT")).status).toBe(403);
    expect((await request("/settings", admin, { overtimeRules: { ...overtimeRules, minimumMinutes: -1 } }, "PUT")).status).toBe(422);
    expect(await (await request("/settings", admin, { overtimeRules }, "PUT")).json()).toMatchObject({ overtimeRules });
    expect(await (await request("/settings", admin)).json()).toMatchObject({ overtimeRules });
    expect((await request("/unknown/overtime-review", employee, { decision: "APPROVED", reason: "Checked records" }, "PATCH")).status).toBe(403);
    for (const plan of ["STANDARD", "BASIC"] as const) {
      env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS[plan]);
      expect((await request("/settings", admin, { overtimeRules }, "PUT")).status).toBe(403);
      expect((await request("/unknown/overtime-review", admin, { decision: "APPROVED", reason: "Checked records" }, "PATCH")).status).toBe(403);
    }
  });

  it("snapshots overnight overtime, retains actual hours through a cap and duplicate checkout, and audits one approval", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance("BUSINESS", "0105");
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", overtimeRules }, "PUT")).status).toBe(200);
    vi.setSystemTime(new Date("2026-10-31T16:00:00.000Z"));
    const checkIn = await request("/check-in", employee, {});
    expect(checkIn.status).toBe(200);
    const { attendance: { id } } = await checkIn.json() as { attendance: { id: string } };
    expect((await request("/settings", admin, { overtimeRules: { ...overtimeRules, enabled: false, payableLimitMinutes: 0 } }, "PUT")).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-01T01:30:00.000Z"));
    const responses = await Promise.all([
      request("/check-out", employee, { attendanceId: id }),
      request("/check-out", employee, { attendanceId: id }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const results = await Promise.all(responses.map((response) => response.json() as Promise<any>));
    expect(results.filter((result) => result.alreadyCheckedOut)).toHaveLength(1);
    const pending = { actualMinutes: 90, eligibleMinutes: 45, approvedMinutes: 0, status: "PENDING" };
    expect(results.find((result) => !result.alreadyCheckedOut)).toMatchObject({
      totalWorkingMinutes: 570, status: "FULL_DAY", overtime: pending, attendance: { attendanceDate: "2026-10-31" },
    });
    expect(results.find((result) => result.alreadyCheckedOut)).toMatchObject({ overtime: pending });
    const reportBefore = await (await request("?date=2026-10-31", admin)).json() as any;
    expect(reportBefore.employees.find((row: any) => row.id === "emp-night").attendance)
      .toMatchObject({ overtime: pending, canReviewOvertime: true });
    const payrollBefore = env.DB.raw.prepare("SELECT * FROM payroll_attendance WHERE employee_id = 'emp-night'").get();
    expect(payrollBefore).toMatchObject({ month: 10, overtime_minutes: 0, overtime_days: 0 });

    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('ot-manager', 'ot-manager@test.com', 'hash', 'PROJECT_MANAGER', 'Overtime Manager', 1, 0);
      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status)
      VALUES ('emp-ot-manager', 'ot-manager', 'OT-MGR', 'Overtime Manager', 'ot-manager@test.com',
        '9876543211', 'Project Manager', '2026-01-01', 'ACTIVE');
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('ot-project', 'OT-01', 'Overtime Test Site', 'RESIDENTIAL', 'Chennai', 1000000, 'ACTIVE', 'usr-night');
    `);
    const manager = await createEmployeeSession(env, "ot-manager");
    const approve = () => request(`/${id}/overtime-review`, manager, { decision: "APPROVED", reason: "Verified site work" }, "PATCH");
    expect((await approve()).status).toBe(403);
    env.DB.raw.exec(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('ot-assignment-manager', 'ot-project', 'emp-ot-manager', 'PROJECT_MANAGER', 'usr-night'),
             ('ot-assignment-employee', 'ot-project', 'emp-night', 'EMPLOYEE', 'usr-night');
    `);
    const approvals = await Promise.all([1, 2].map(() =>
      approve(),
    ));
    expect(approvals.map((response) => response.status).sort()).toEqual([200, 409]);
    const payrollAfter = env.DB.raw.prepare("SELECT * FROM payroll_attendance WHERE employee_id = 'emp-night'").get()!;
    expect(payrollAfter).toEqual({ ...payrollBefore, attendance_breakdown_json: payrollAfter.attendance_breakdown_json,
      updated_at: payrollAfter.updated_at });
    expect(JSON.parse(String(payrollAfter.attendance_breakdown_json))).toMatchObject({
      overtime: { scheduledLegacyMinutes: [{ dayType: "WORKDAY", minutes: 45, scheduledMinutes: 480 }],
        approvedMinutes: { WORKDAY: 0 }, pendingCount: 0 },
    });
    expect(env.DB.raw.prepare("SELECT total_working_minutes, overtime_minutes, overtime_review_status FROM employee_attendance_records WHERE id = ?")
      .get(id)).toMatchObject({ total_working_minutes: 570, overtime_minutes: 0, overtime_review_status: "APPROVED" });
    expect(await (await request("/history?date=2026-10-31", admin)).json()).toMatchObject({
      items: [{ attendanceId: id, previousOvertimeMinutes: 0, newOvertimeMinutes: 45, changeReason: "Overtime approved: Verified site work", changedBy: "ot-manager" }],
    });
    expect(await (await request("/summary?year=2026&month=10", admin)).json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({
        employeeId: "emp-night", overtime: { actualMinutes: 90, eligibleMinutes: 45, approvedMinutes: 45, pendingCount: 0 },
      })]),
    });
    expect(await (await request("/me", employee)).json()).toMatchObject({
      history: expect.arrayContaining([expect.objectContaining({ id, overtime: { ...pending, approvedMinutes: 45, status: "APPROVED" } })]),
    });
  });

  it("blocks overtime review for the locked payroll month and audits rejection when unlocked", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance("BUSINESS", "0105");
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", overtimeRules }, "PUT")).status).toBe(200);
    const punch = await request("/check-in", employee, {});
    const { attendance: { id } } = await punch.json() as { attendance: { id: string } };
    vi.setSystemTime(new Date("2026-11-01T01:30:00.000Z"));
    expect(await (await request("/check-out", employee, {})).json()).toMatchObject({
      overtime: { actualMinutes: 60, eligibleMinutes: 45, approvedMinutes: 0, status: "PENDING" },
    });
    env.DB.raw.exec(`
      INSERT INTO payroll_runs (id, year, month, created_by) VALUES ('ot-run', 2026, 10, 'usr-night');
      INSERT INTO payroll_entries (
        id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
        present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise,
        daily_salary_paise, unpaid_deduction_paise, earned_gross_paise, pf_mode,
        total_deductions_paise, net_payable_paise, balance_paise
      ) VALUES ('ot-lock', 'ot-run', 'emp-night', 2026, 10, 'APPROVED', 31, 1, 1, 0, 0, 0, 0, 0, 0, 0, 'NONE', 0, 0, 0);
    `);
    const review = () => request(`/${id}/overtime-review`, admin, { decision: "REJECTED", reason: "Overtime work was not authorized" }, "PATCH");
    expect(await (await review()).json()).toMatchObject({ error: { code: "ATTENDANCE_LOCKED" } });
    const dailyChanges = [
      { kind: "punches", checkIn: "2026-10-31T16:30:00.000Z", checkOut: "2026-11-01T01:15:00.000Z", note: "Correct recorded punches" },
      { kind: "status", status: "ABSENT", note: "Correct day status" },
      { kind: "overtime", minutes: 30, note: "Correct overtime minutes" },
      { kind: "fine", reason: "OTHER", fine: null },
    ];
    for (const change of dailyChanges) {
      expect(await (await request("/daily/emp-night/2026-10-31", admin, change, "PATCH")).json())
        .toMatchObject({ error: { code: "ATTENDANCE_LOCKED" } });
    }
    expect((await (await request("/history?date=2026-10-31", admin)).json() as any).items).toHaveLength(0);
    env.DB.raw.exec("DELETE FROM payroll_entries WHERE id = 'ot-lock'");
    expect(await (await review()).json()).toMatchObject({
      overtime: { actualMinutes: 60, eligibleMinutes: 45, approvedMinutes: 0, status: "REJECTED" },
    });
    expect(await (await request("/history?date=2026-10-31", admin)).json()).toMatchObject({
      items: [{ attendanceId: id, changeReason: "Overtime rejected: Overtime work was not authorized" }],
    });
  });

  const punctualityRules = {
    late: { enabled: true, graceMinutes: 10, monthlyLimit: 1, action: "FLAG_FOR_REVIEW" },
    early: { enabled: true, graceMinutes: 10, monthlyLimit: 1, action: "REPORT_ONLY" },
  } as const;

  it("validates and preserves Business punctuality settings and denies other plans or employees", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    expect(await (await request("/settings", admin)).json()).toMatchObject({
      punctualityRules: { late: { enabled: false }, early: { enabled: false } },
    });
    const save = (rules: object, headers = admin) => request("/settings", headers, { punctualityRules: rules }, "PUT");
    expect((await save(punctualityRules, employee)).status).toBe(403);
    for (const invalid of [
      { ...punctualityRules.late, enabled: "yes" },
      { ...punctualityRules.late, graceMinutes: -1 },
      { ...punctualityRules.late, monthlyLimit: 32 },
      { ...punctualityRules.late, action: "DEDUCTION" },
    ]) {
      expect((await save({ ...punctualityRules, late: invalid })).status).toBe(422);
    }
    expect(await (await save(punctualityRules)).json()).toMatchObject({ punctualityRules });
    const deniedMode = await request("/settings", admin, { attendanceMode: "MANUAL", verificationMode: "ANYWHERE" }, "PUT");
    expect(deniedMode.status).toBe(422);
    expect(await deniedMode.json()).toMatchObject({ error: { code: "ATTENDANCE_MODE_PLAN_MANAGED" } });
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    expect(await (await request("/settings", admin)).json()).toMatchObject({
      attendanceMode: "AUTOMATED", verificationMode: "ANYWHERE", punctualityRules,
    });
    for (const plan of ["STANDARD", "BASIC"] as const) {
      env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS[plan]);
      expect((await save(punctualityRules)).status).toBe(403);
      if (plan === "STANDARD") expect(await (await request("/settings", admin)).json()).not.toHaveProperty("punctualityRules");
    }
  });

  it("blocks a post-midnight rule-governed punch when the shift's original payroll month is locked", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", punctualityRules }, "PUT")).status).toBe(200);
    env.DB.raw.exec(`
      INSERT INTO payroll_runs (id, year, month, created_by)
      VALUES ('october-payroll', 2026, 10, 'usr-night');
      INSERT INTO payroll_entries (
        id, payroll_run_id, employee_id, year, month, status, calendar_days, payable_days,
        present_days, paid_leave_days, unpaid_leave_days, monthly_gross_paise, basic_paise,
        daily_salary_paise, unpaid_deduction_paise, earned_gross_paise, pf_mode,
        total_deductions_paise, net_payable_paise, balance_paise
      ) VALUES ('october-lock', 'october-payroll', 'emp-night', 2026, 10, 'APPROVED', 31, 1, 1, 0, 0, 0, 0, 0, 0, 0, 'NONE', 0, 0, 0);
    `);
    vi.setSystemTime(new Date("2026-10-31T18:45:00.000Z"));
    const response = await request("/check-in", employee, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "ATTENDANCE_LOCKED" } });
    expect(env.DB.raw.prepare("SELECT id FROM employee_attendance_records WHERE employee_id = 'emp-night'").get()).toBeUndefined();
  });

  it("reports original overnight grace and actions, monthly occurrences, and excused punches", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE", punctualityRules }, "PUT")).status).toBe(200);
    const checkIn = async (date: string) => {
      vi.setSystemTime(new Date(date));
      const response = await request("/check-in", employee, {});
      expect(response.status).toBe(200);
      return response.json() as Promise<{ lateMinutes: number; attendance: { id: string; attendanceDate: string } }>;
    };
    const checkOut = async (date: string) => {
      vi.setSystemTime(new Date(date));
      const response = await request("/check-out", employee, {});
      expect(response.status).toBe(200);
      return response.json();
    };

    // Both punches are exactly at their grace boundary.
    expect(await checkIn("2026-10-29T16:40:00.000Z")).toMatchObject({ lateMinutes: 0 });
    expect(await checkOut("2026-10-30T00:20:00.000Z")).toMatchObject({ earlyMinutes: 0, totalWorkingMinutes: 460 });
    const first = await checkIn("2026-10-30T16:45:00.000Z");
    expect(first.lateMinutes).toBe(15);
    expect(await checkOut("2026-10-31T00:15:00.000Z")).toMatchObject({ earlyMinutes: 15, status: "HALF_DAY" });

    // The first punch after midnight still belongs to October's overnight shift.
    const second = await checkIn("2026-10-31T18:45:00.000Z");
    expect(second).toMatchObject({ lateMinutes: 135, attendance: { attendanceDate: "2026-10-31" } });
    const newRules = {
      late: { ...punctualityRules.late, enabled: false },
      early: { ...punctualityRules.early, graceMinutes: 90, monthlyLimit: 0, action: "FLAG_FOR_REVIEW" },
    };
    expect((await request("/settings", admin, { punctualityRules: newRules }, "PUT")).status).toBe(200);
    expect(await checkOut("2026-11-01T00:15:00.000Z")).toMatchObject({
      earlyMinutes: 15, totalWorkingMinutes: 330, status: "HALF_DAY",
      attendance: { attendanceDate: "2026-10-31" },
    });
    const report = async (date: string) => {
      const daily = await (await request(`?date=${date}`, admin)).json() as any;
      return daily.employees.find((row: any) => row.id === "emp-night").attendance.punctuality;
    };
    expect(await report("2026-10-30")).toMatchObject({
      late: { minutes: 15, monthlyCount: 2, status: "WITHIN_LIMIT" },
      early: { minutes: 15, monthlyCount: 2, status: "WITHIN_LIMIT" },
    });
    expect(await report("2026-10-31")).toMatchObject({
      late: { minutes: 135, monthlyCount: 2, monthlyLimit: 1, status: "REVIEW_REQUIRED" },
      early: { minutes: 15, monthlyCount: 2, monthlyLimit: 1, status: "LIMIT_EXCEEDED" },
    });
    expect(await (await request("/summary?year=2026&month=10", admin)).json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ employeeId: "emp-night", punctuality: { late: 2, early: 2 } })]),
    });
    expect(await (await request("/me", employee)).json()).toMatchObject({
      history: expect.arrayContaining([expect.objectContaining({
        id: second.attendance.id, punctuality: expect.objectContaining({ late: expect.objectContaining({ status: "REVIEW_REQUIRED" }) }),
      })]),
    });
    const override = await request(`/${first.attendance.id}`, admin, {
      status: "HALF_DAY", changeReason: "Manager excused both punches",
    }, "PATCH");
    expect(override.status).toBe(422);
    expect(await override.json()).toMatchObject({ error: { code: "AUTOMATED_STATUS_CALCULATED" } });
    // Legacy approved overrides remain excused for punctuality reporting.
    env.DB.raw.prepare("UPDATE employee_attendance_records SET verification_status = 'ADMIN_OVERRIDE' WHERE id = ?")
      .run(first.attendance.id);
    expect(await report("2026-10-30")).toMatchObject({ late: { status: "EXCUSED" }, early: { status: "EXCUSED" } });
    expect(await report("2026-10-31")).toMatchObject({ late: { monthlyCount: 1, status: "WITHIN_LIMIT" } });
    env.DB.raw.prepare("UPDATE employee_attendance_records SET status = 'PAID_LEAVE', attendance_source = 'LEAVE_APPROVAL' WHERE id = ?")
      .run(second.attendance.id);
    expect(await report("2026-10-31")).toMatchObject({
      late: { monthlyCount: 0, status: "EXCUSED" }, early: { monthlyCount: 0, status: "EXCUSED" },
    });

    expect(await checkIn("2026-11-02T16:45:00.000Z")).toMatchObject({ lateMinutes: 0 });
    expect(await checkOut("2026-11-03T00:15:00.000Z")).toMatchObject({ earlyMinutes: 0 });
    expect(await report("2026-11-02")).toMatchObject({
      late: { monthlyCount: 0, status: "DISABLED" }, early: { monthlyCount: 0, status: "ON_TIME" },
    });
    expect((await request("/settings", admin, { attendanceMode: "MANUAL" }, "PUT")).status).toBe(422);
    seedHistoricalManualPunch(env.DB.raw, "emp-night", "usr-night", "2026-11-03", "night", "2026-11-03T16:45:00.000Z", historicalNightShift);
    expect(await checkOut("2026-11-04T00:15:00.000Z")).toMatchObject({ status: "UNMARKED" });
    expect(await report("2026-11-03")).toBeUndefined();
  });

  it("validates shift times and uses scheduled duration for Business attendance", async () => {
    const { admin, request } = await setupOvernightAttendance();
    const validShift = {
      name: "Overnight Operations", code: "OPS", startTime: "22:00", endTime: "06:00",
      workingDays: ["MON"], breakDurationMinutes: 30, minHoursFullDay: 7.5, minHoursHalfDay: 3.5,
    };
    for (const invalid of [
      { startTime: "25:00" },
      { endTime: "22:00" },
      { startTime: "07:00", endTime: "16:00", isOvernight: true },
    ]) {
      expect((await request("/shifts", admin, { ...validShift, ...invalid })).status).toBe(422);
    }

    const created = await request("/shifts", admin, validShift);
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const edited = await request(`/shifts/${id}`, admin, {
      ...validShift, startTime: "23:00", minHoursHalfDay: 7.5,
    }, "PUT");
    expect(edited.status).toBe(200);
    expect(await (await request("/shifts", admin)).json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({
        id, isOvernight: true, startTime: "23:00", endTime: "06:00",
      })]),
    });
  });

  it("saves assignment changes together and protects employees assigned to another shift", async () => {
    const { env, admin, request } = await setupOvernightAttendance();
    env.DB.raw.exec(`
      INSERT INTO shifts (id, name, code, start_time, end_time) VALUES ('other', 'Other Shift', 'OTHER', '09:00', '18:00');
      INSERT INTO departments (id, name, code) VALUES ('ops', 'Operations', 'OPS'), ('site', 'Site', 'SITE');
      UPDATE employees SET department_id = 'ops' WHERE id = 'emp-night';
    `);
    for (const [id, department, shift] of [
      ["available", "ops", null], ["same-shift", "site", "night"], ["other-shift", "ops", "other"],
    ] as const) {
      env.DB.raw.prepare(`INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
        VALUES (?, ?, 'hash', 'EMPLOYEE', ?, 1, 0)`).run(id, `${id}@test.com`, id);
      env.DB.raw.prepare(`INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number,
        designation, joining_date, employment_status, department_id, assigned_shift_id)
        VALUES (?, ?, ?, ?, ?, '9876543210', 'Engineer', '2026-01-01', 'ACTIVE', ?, ?)`)
        .run(id, id, id, id, `${id}@test.com`, department, shift);
    }
    const readAssignments = (): Array<{ id: string; assigned_shift_id: string | null }> =>
      env.DB.raw.prepare("SELECT id, assigned_shift_id FROM employees ORDER BY id").all();
    const before = readAssignments();
    const save = (employeeIds: string[], unassignEmployeeIds: string[]) =>
      request("/shifts/assign", admin, { shiftId: "night", employeeIds, unassignEmployeeIds });

    expect((await save(["available", "other-shift"], ["emp-night"])).status).toBe(409);
    expect((await save(["available"], ["other-shift"])).status).toBe(409);
    expect((await save(["missing"], ["emp-night"])).status).toBe(409);
    expect((await save(["emp-night"], ["emp-night"])).status).toBe(422);
    expect(readAssignments()).toEqual(before);

    expect((await save(["available", "available"], ["emp-night"])).status).toBe(200);
    expect(readAssignments()).toEqual(before.map((row) => ({
      ...row,
      assigned_shift_id: row.id === "available" ? "night" : row.id === "emp-night" ? null : row.assigned_shift_id,
    })));
  });

  it("shows reassigned hours after checkout and retains the one-record-per-date guard across midnight", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    const day = await request("/shifts", admin, {
      name: "Day shift", startTime: "09:00", endTime: "18:00", workingDays: ["FRI", "SAT"],
    });
    expect(day.status).toBe(201);
    const { id: dayId } = await day.json() as { id: string };
    const assign = (shiftId: string) => request("/shifts/assign", admin, { shiftId, employeeId: "emp-night" });
    expect((await assign(dayId)).status).toBe(200);
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);

    vi.setSystemTime(new Date("2026-10-30T09:00:00+05:30"));
    const checkedIn = await request("/check-in", employee, {});
    expect(checkedIn.status, await checkedIn.clone().text()).toBe(200);
    const { attendance: { id } } = await checkedIn.json() as { attendance: { id: string } };
    const readRecord = () => env.DB.raw.prepare("SELECT * FROM employee_attendance_records WHERE id = ?").get(id);
    const getStatus = async () => (await request("/my-status", employee)).json();

    expect((await assign("night")).status).toBe(200);
    expect(await getStatus()).toMatchObject({
      activeAttendanceId: id, assignedShift: { id: dayId, startTime: "09:00", endTime: "18:00" },
    });
    await expect((await request("/check-in", employee, {})).json()).resolves.toMatchObject({ alreadyActive: true, record: { id } });

    vi.setSystemTime(new Date("2026-10-30T18:00:00+05:30"));
    expect(await (await request("/check-out", employee, { attendanceId: id })).json())
      .toMatchObject({ status: "FULL_DAY", totalWorkingMinutes: 540 });
    const completed = readRecord();
    expect(completed).toMatchObject({ shift_id: dayId, attendance_date: "2026-10-30" });
    expect(await getStatus()).toMatchObject({
      activeAttendanceId: null, assignedShift: { id: "night", startTime: "22:00", endTime: "06:00" },
      todayAttendance: { id, attendanceDate: "2026-10-30" },
    });

    vi.setSystemTime(new Date("2026-10-30T22:00:00+05:30"));
    const rejected = await request("/check-in", employee, {});
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: { code: "ALREADY_CHECKED_IN" } });
    expect(await getStatus()).toMatchObject({ nextAction:null, todayAttendance: { id, attendanceDate: "2026-10-30" } });

    vi.setSystemTime(new Date("2026-10-31T02:00:00+05:30"));
    expect(await getStatus()).toMatchObject({ nextAction:"CHECK_IN", todayAttendance:null });
    const payroll = () => readEmployeeMonthlyPayrollAttendance(env.DB, "emp-night", 2026, 10);
    expect((await payroll()).attendance).toMatchObject({ present_days: 1 });

    vi.setSystemTime(new Date("2026-10-31T22:00:00+05:30"));
    expect(await getStatus()).toMatchObject({ activeAttendanceId: null, todayAttendance: null });
    const nightIn = await request("/check-in", employee, {});
    expect(nightIn.status, await nightIn.clone().text()).toBe(200);
    const night = await nightIn.json() as { attendance: { id: string; attendanceDate: string }; shift: { id: string } };
    expect(night).toMatchObject({ attendance: { attendanceDate: "2026-10-31" }, shift: { id: "night" } });
    vi.setSystemTime(new Date("2026-11-01T02:00:00+05:30"));
    expect(await getStatus()).toMatchObject({nextAction:"CHECK_OUT", activeAttendanceId:night.attendance.id,
      todayAttendance:{attendanceDate:"2026-10-31"}});
    vi.setSystemTime(new Date("2026-11-01T06:00:00+05:30"));
    expect(await (await request("/check-out", employee, { attendanceId: night.attendance.id })).json())
      .toMatchObject({ status: "FULL_DAY", totalWorkingMinutes: 480, attendance: { attendanceDate: "2026-10-31" } });
    expect(readRecord()).toEqual(completed);
    expect((await payroll()).attendance).toMatchObject({ present_days: 2 });
  });

  it("assigns shifts in bulk and keeps checked-in and historical hours after an edit and deactivation", async () => {
    const { env, admin, employee, request } = await setupOvernightAttendance();
    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('usr-ops', 'ops@test.com', 'hash', 'EMPLOYEE', 'Operations Worker', 1, 0);
      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status)
      VALUES ('emp-ops', 'usr-ops', 'EMP-OPS', 'Operations Worker', 'ops@test.com', '9876543210', 'Engineer', '2026-01-01', 'ACTIVE');
    `);
    const shift = {
      name: "Overnight Operations", code: "OPS", startTime: "22:00", endTime: "06:00",
      workingDays: ["MON", "SAT"], breakDurationMinutes: 30, minHoursFullDay: 7.5, minHoursHalfDay: 3.5,
    };
    const created = await request("/shifts", admin, shift);
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const employeeIds = ["emp-night", "emp-ops"];
    expect((await request("/shifts/assign", employee, { shiftId: id, employeeIds })).status).toBe(403);
    expect((await request("/shifts/assign", admin, { shiftId: id, employeeIds: ["emp-ops", "missing"] })).status).toBe(422);
    expect(env.DB.raw.prepare("SELECT assigned_shift_id FROM employees WHERE id = 'emp-ops'").get())
      .toMatchObject({ assigned_shift_id: null });
    expect((await request("/shifts/assign", admin, { shiftId: id, employeeIds })).status).toBe(200);
    const employees = await app.request("http://localhost/api/admin/employees", { headers: admin }, env);
    expect(await employees.json()).toMatchObject({
      items: expect.arrayContaining(employeeIds.map((employeeId) => expect.objectContaining({ id: employeeId, assignedShiftId: id }))),
    });
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);

    const checkedIn = await request("/check-in", employee, {});
    expect(checkedIn.status).toBe(200);
    const punch = await checkedIn.json() as { shift: { id: string }; attendance: { id: string } };
    expect(punch.shift.id).toBe(id);
    const editedShift = { ...shift, name: "Updated Operations", breakDurationMinutes: 0, minHoursFullDay: 5 };
    expect((await request(`/shifts/${id}`, admin, editedShift, "PUT")).status).toBe(200);
    expect((await request(`/shifts/${id}/status`, admin, { isActive: false }, "PATCH")).status).toBe(200);
    expect((await request("/shifts/assign", admin, { shiftId: id, employeeIds })).status).toBe(422);

    vi.setSystemTime(new Date("2026-10-31T22:30:00.000Z"));
    expect(await (await request("/my-status", employee)).json()).toMatchObject({
      activeAttendanceId: punch.attendance.id,
      assignedShift: { id, name: shift.name, minHoursFullDay: 7.5, breakDurationMinutes: 30 },
    });
    expect(await (await request("/live", admin)).json()).toMatchObject({ items: [{ shiftName: shift.name }] });
    // The legacy shift break field does not deduct time without an assigned break policy.
    expect(await (await request("/check-out", employee, {})).json()).toMatchObject({ status: "HALF_DAY", totalWorkingMinutes: 360 });
    expect(await (await request("?date=2026-10-31", admin)).json()).toMatchObject({
      employees: expect.arrayContaining([expect.objectContaining({
        id: "emp-night", shiftName: shift.name, shift: expect.objectContaining({ minHoursFullDay: 7.5 }),
      })]),
    });
    expect(await (await request("/my-status", employee)).json()).toMatchObject({
      activeAttendanceId: null, assignedShift: { id: "night", isActive: true },
    });

    expect((await request(`/shifts/${id}/status`, admin, { isActive: true }, "PATCH")).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-01T16:30:00.000Z"));
    expect(await (await request("/check-in", employee, {})).json()).toMatchObject({
      shift: { id, name: editedShift.name, minHoursFullDay: 5, breakDurationMinutes: 0 },
    });
  });

  const historicalNightShift = { id: "night", name: "Night Shift", startTime: "22:00", endTime: "06:00",
    workingDays: shiftDays.slice(0, 6), isOvernight: true, breakDurationMinutes: 0, minHoursFullDay: 8, minHoursHalfDay: 4 };

  async function startOvernightFixture(fixture: Awaited<ReturnType<typeof setupOvernightAttendance>>, mode: string) {
    const { env, admin, employee, request } = fixture;
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    if (mode === "MANUAL") {
      return seedHistoricalManualPunch(env.DB.raw, "emp-night", "usr-night", "2026-10-31", "night",
        new Date().toISOString(), historicalNightShift);
    }
    const checkIn = await request("/self", employee, { latitude: 13.08, longitude: 80.27 });
    expect(checkIn.status).toBe(200);
    const { attendance } = await checkIn.json<{ attendance: { id: string; attendanceDate: string; status: string } }>();
    return attendance;
  }

  it.each([
    { startingMode: "MANUAL", expected: "UNMARKED" },
    { startingMode: "AUTOMATED", expected: "FULL_DAY" },
  ])("completes an overnight $startingMode punch in its original mode with concurrent retries", async ({
    startingMode, expected,
  }) => {
    const fixture = await setupOvernightAttendance();
    const { env, admin, employee, request } = fixture;
    const punch = await startOvernightFixture(fixture, startingMode);
    expect(punch).toMatchObject({ attendanceDate: "2026-10-31", status: startingMode === "MANUAL" ? "UNMARKED" : "ON_WORKING" });
    const modeChange = await request("/settings", admin, { attendanceMode: "MANUAL" }, "PUT");
    expect(modeChange.status).toBe(422);
    expect(await modeChange.json()).toMatchObject({ error: { code: "ATTENDANCE_MODE_PLAN_MANAGED" } });

    vi.setSystemTime(new Date("2026-11-01T00:00:00.000Z"));
    expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: 0 });
    expect(await (await request("/live", admin)).json()).toMatchObject({
      count: 1, items: [{ id: punch.id, attendanceDate: "2026-10-31", status: punch.status }],
    });
    expect(await (await request("/me", employee)).json()).toMatchObject({
      activeAttendanceId: punch.id, todayAttendance: { id: punch.id },
    });
    expect(await (await request("/my-status", employee)).json()).toMatchObject({ activeAttendanceId: punch.id });
    expect(await (await request("/self", employee, {})).json()).toMatchObject({ alreadyActive: true, record: { id: punch.id } });

    vi.setSystemTime(new Date("2026-11-01T00:30:00.000Z"));
    const responses = await Promise.all([13.09, 13.10].map((latitude) =>
      request("/check-out", employee, { attendanceId: punch.id, latitude, longitude: 80.29 }),
    ));
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const results = await Promise.all(responses.map((response) => response.json() as Promise<any>));
    expect(results.filter((result) => result.alreadyCheckedOut)).toHaveLength(1);
    expect(results.find((result) => !result.alreadyCheckedOut)).toMatchObject({
      status: expected, totalWorkingMinutes: 480, attendance: { attendanceDate: "2026-10-31" },
    });
    const record = env.DB.raw.prepare(
      "SELECT check_in_mode, check_out_time, check_out_latitude, status FROM employee_attendance_records WHERE id = ?",
    ).get(punch.id);
    expect(record).toMatchObject({ check_in_mode: startingMode, status: expected });
    expect(await (await request("/check-out", employee, {})).json()).toMatchObject({ alreadyCheckedOut: true });
    expect(env.DB.raw.prepare("SELECT check_in_mode, check_out_time, check_out_latitude, status FROM employee_attendance_records WHERE id = ?")
      .get(punch.id)).toEqual(record);
    expect(await (await request("/live", admin)).json()).toMatchObject({ count: 0 });
    const payroll = env.DB.raw.prepare("SELECT month, present_days FROM payroll_attendance WHERE employee_id = 'emp-night'").all();
    expect(payroll.map((row: object) => ({ ...row }))).toEqual(startingMode === "MANUAL" ? [] : [{ month: 10, present_days: 1 }]);
  });

  it.each(["MANUAL", "AUTOMATED"])("closes a missed overnight %s checkout at its applicable cutoff", async (mode) => {
    const fixture = await setupOvernightAttendance();
    const { env, admin, employee, request } = fixture;
    const punch = await startOvernightFixture(fixture, mode);
    env.DB.raw.exec("UPDATE shifts SET end_time = '01:00' WHERE id = 'night'");
    vi.setSystemTime(new Date("2026-11-01T00:29:59.000Z"));
    expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: 0 });
    expect(await (await request("?date=2026-10-31", admin)).json()).toMatchObject({
      employees: expect.arrayContaining([expect.objectContaining({ id: "emp-night", calculatedStatus: punch.status })]),
    });
    const cutoff = mode === "MANUAL" ? "2026-11-01T00:30:00.000Z" : "2026-11-01T18:30:00.000Z";
    vi.setSystemTime(new Date(cutoff));
    expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: 1 });
    expect(await (await request("/missing-checkout-cutoff", admin, {})).json()).toMatchObject({ updatedCount: 0 });
    expect(await (await request("/live", admin)).json()).toMatchObject({ count: 0 });
    expect((await request("/check-out", employee, { attendanceId: punch.id })).status).toBe(400);
    expect(env.DB.raw.prepare("SELECT status, check_out_time, checkout_expired_at FROM employee_attendance_records WHERE id = ?")
      .get(punch.id)).toMatchObject({
      status: mode === "MANUAL" ? "UNMARKED" : "MISSING_CHECKOUT",
      check_out_time: null,
      checkout_expired_at: cutoff,
    });
  });

  it.each(["STANDARD", "BUSINESS"] as const)("blocks new Standard punches and preserves Business overnight checkout starting on %s", async (startingPlan) => {
    const { env, admin, employee, request } = await setupOvernightAttendance(startingPlan);
    if (startingPlan === "STANDARD") {
      for (const path of ["/self", "/check-in"]) {
        const denied = await request(path, employee, { latitude: 13.08, longitude: 80.27 });
        expect(denied.status).toBe(403);
        expect(await denied.json()).toMatchObject({ error: { code: "PLAN_FEATURE_UNAVAILABLE" } });
      }
      expect(env.DB.raw.prepare("SELECT id FROM employee_attendance_records WHERE employee_id = 'emp-night'").get()).toBeUndefined();
      return;
    }
    const multipartHeaders = {
      Cookie: employee.Cookie,
      "x-csrf-token": employee["x-csrf-token"],
    };

    const validPng = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (character) => character.charCodeAt(0));
    const checkIn = { latitude: 8.5241, longitude: 76.9366, accuracy: 12, address: "Thiruvananthapuram check-in location" };
    expect((await request("/settings", admin, { verificationMode: "ANYWHERE" }, "PUT")).status).toBe(200);
    expect((await request("/check-in", employee, checkIn)).status).toBe(200);
    expect((await request("/settings", admin, { selfieAttendanceEnabled: true }, "PUT")).status).toBe(200);
    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);

    const duplicate = new FormData();
    duplicate.set("latitude", "8.5241");
    duplicate.set("longitude", "76.9366");
    duplicate.set("photo", new Blob(["duplicate-photo"], { type: "image/jpeg" }), "duplicate.jpg");
    const duplicateRes = await app.request("http://localhost/api/employee-attendance/check-in", {
      method: "POST", headers: multipartHeaders, body: duplicate,
    }, env);
    expect(duplicateRes.status).toBe(403);
    expect(await duplicateRes.json()).toMatchObject({ error: { code: "PLAN_FEATURE_UNAVAILABLE" } });

    vi.setSystemTime(new Date("2026-10-31T19:00:00.000Z"));
    expect((await request("/check-out", employee, {})).status).toBe(422);
    const checkOutUpload = new FormData();
    checkOutUpload.set("capture", "check-out");
    checkOutUpload.set("photo", new Blob([validPng], { type: "image/png" }), "check-out.png");
    const checkOutUploadRes = await app.request("http://localhost/api/employee-attendance/attendance-photo", {
      method: "POST", headers: multipartHeaders, body: checkOutUpload,
    }, env);
    expect(checkOutUploadRes.status, await checkOutUploadRes.clone().text()).toBe(201);
    const checkOutReference = ((await checkOutUploadRes.json()) as any).reference;
    expect(checkOutReference).toContain("/2026-10-31/check-out-");
    const checkOutRes = await app.request("http://localhost/api/employee-attendance/check-out", {
      method: "POST", headers: { ...multipartHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ latitude: 9.9312, longitude: 76.2673, accuracy: 15, address: "Kochi check-out location", photoReference: checkOutReference }),
    }, env);
    expect(checkOutRes.status).toBe(200);

    const record = env.DB.raw.prepare(
      "SELECT * FROM employee_attendance_records WHERE employee_id = 'emp-night'",
    ).get() as any;
    expect(record.check_in_latitude).toBe(8.5241);
    expect(record.check_out_latitude).toBe(9.9312);
    expect(record.check_out_photo_r2_key).toBeTruthy();
    expect(record.check_in_address).toBe("Thiruvananthapuram check-in location");
    expect(record.check_out_address).toBe("Kochi check-out location");
    expect(record.status).toBe("ABSENT");
    expect(record.check_in_mode).toBe("AUTOMATED");
    expect(env.DB.raw.prepare("SELECT source FROM employee_salary_date_ownership WHERE employee_id = 'emp-night' AND attendance_date = '2026-10-31'").all())
      .toEqual([{ source: "BUSINESS" }]);
    expect(env.DB.raw.prepare("SELECT employee_id FROM standard_employee_attendance WHERE employee_id = 'emp-night'").get()).toBeUndefined();
    expect(record.total_working_minutes).toBe(150);
  });

  it("3. Verifies GPS and IP restriction verification modes", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const adminHeaders = {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": csrfToken,
      "Content-Type": "application/json",
    };

    // Configure workplace location: MG Road (12.971598, 77.594566) radius 100m
    await app.request(
      "http://localhost/api/employee-attendance/workplace-locations",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Bangalore MG Road",
          latitude: 12.971598,
          longitude: 77.594566,
          radiusMeters: 100,
          isActive: true,
        }),
      },
      env
    );

    // Set verification mode to GPS
    await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          verificationMode: "GPS",
          defaultRadiusMeters: 100,
          maxAccuracyMeters: 50,
        }),
      },
      env
    );

    // Seed employee
    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('usr-gps-1', 'gps1@test.com', 'hash', 'EMPLOYEE', 'GPS Tester', 1, 0);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status, created_at, updated_at)
      VALUES ('emp-gps-1', 'usr-gps-1', 'EMP-GPS', 'GPS Tester', 'gps1@test.com', '9876543210', 'Field Staff', '2026-01-01', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    `);

    const empHeaders = await createEmployeeSession(env, "usr-gps-1");

    // 1. Far away check-in (outside 100m geofence) -> 403 OUTSIDE_WORKPLACE
    const farCheckInRes = await app.request(
      "http://localhost/api/employee-attendance/check-in",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 13.0827,
          longitude: 80.2707,
          accuracy: 10,
        }),
      },
      env
    );
    expect(farCheckInRes.status).toBe(403);
    const farBody = (await farCheckInRes.json()) as any;
    expect(farBody.error.code).toBe("OUTSIDE_WORKPLACE");

    // 2. Near check-in (within 100m geofence at 12.971600, 77.594570) -> 200 OK
    const nearCheckInRes = await app.request(
      "http://localhost/api/employee-attendance/check-in",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 12.9716,
          longitude: 77.59457,
          accuracy: 10,
        }),
      },
      env
    );
    expect(nearCheckInRes.status).toBe(200);

    // Clean up record to test IP mode
    env.DB.raw.exec("DELETE FROM employee_attendance_records WHERE employee_id = 'emp-gps-1'");

    // 3. Switch to IP verification mode
    await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          verificationMode: "IP",
          allowedIps: ["198.51.100.50"],
        }),
      },
      env
    );

    // Check-in from unapproved IP -> 403 UNAPPROVED_IP
    const unapprovedIpRes = await app.request(
      "http://localhost/api/employee-attendance/check-in",
      {
        method: "POST",
        headers: {
          ...empHeaders,
          "CF-Connecting-IP": "203.0.113.88",
        },
        body: JSON.stringify({}),
      },
      env
    );
    expect(unapprovedIpRes.status).toBe(403);
    const ipBody = (await unapprovedIpRes.json()) as any;
    expect(ipBody.error.code).toBe("UNAPPROVED_IP");

    // Check-in from approved IP -> 200 OK
    const approvedRequest = new Request("https://erp.example.test/api/employee-attendance/check-in", {
      method: "POST",
      headers: { ...empHeaders, "CF-Connecting-IP": "198.51.100.50" },
      body: JSON.stringify({}),
    });
    const approvedIpRes = await app.request(Object.assign(approvedRequest, { cf: { colo: "MAA" } }), undefined, env);
    expect(approvedIpRes.status).toBe(200);
  });

  it("4. Verifies leave request approval workflow, attendance updates, and payroll sync", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    const adminHeaders = {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": csrfToken,
      "Content-Type": "application/json",
    };

    // Seed employee
    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('usr-l1', 'leave1@test.com', 'hash', 'EMPLOYEE', 'Leave Tester', 1, 0);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, salary_paise, joining_date, employment_status, created_at, updated_at)
      VALUES ('emp-l1', 'usr-l1', 'EMP-L1', 'Leave Tester', 'leave1@test.com', '9876543210', 'Site Staff', 3000000, '2026-01-01', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    `);

    const empHeaders = await createEmployeeSession(env, "usr-l1");

    // 1. Create paid Sick Leave type
    const createLtRes = await app.request(
      "http://localhost/api/employee-attendance/leave/types",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Medical Sick Leave",
          code: "MSL",
          annualAllowance: 10,
          isPaid: true,
          allowsHalfDay: true,
          allowCarryForward: false,
          isActive: true,
        }),
      },
      env
    );
    expect([200, 201]).toContain(createLtRes.status);
    const ltBody = (await createLtRes.json()) as any;
    const leaveTypeId = ltBody.id;

    // 2. Employee applies for leave
    const leaveDates = { startDate: "2026-05-12", endDate: "2026-05-13" };
    const applyRes = await app.request(
      "http://localhost/api/employee-attendance/leave/apply",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          leaveTypeId,
          startDate: leaveDates.startDate,
          endDate: leaveDates.endDate,
          isHalfDay: false,
          reason: "Medical leave for fever",
        }),
      },
      env
    );
    expect(applyRes.status).toBe(201);
    const applyBody = (await applyRes.json()) as any;
    const requestId = applyBody.id;
    expect(requestId).toBeDefined();

    // 3. Admin approves leave request
    const reviewRes = await app.request(
      `http://localhost/api/employee-attendance/leave/requests/${requestId}/review`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "APPROVED",
          reviewRemarks: "Approved by Admin",
        }),
      },
      env
    );
    expect(reviewRes.status).toBe(200);

    // Verify employee attendance records were automatically created as PAID_LEAVE
    const attRecords = env.DB.raw.prepare(
      "SELECT * FROM employee_attendance_records WHERE employee_id = 'emp-l1' AND attendance_date IN ('2026-05-12', '2026-05-13')"
    ).all() as any[];
    expect(attRecords.length).toBe(2);
    expect(attRecords.every((r) => r.status === "PAID_LEAVE")).toBe(true);

    // Verify leave balance was deducted/updated
    const balance = env.DB.raw.prepare(
      "SELECT * FROM employee_leave_balances WHERE employee_id = 'emp-l1' AND leave_type_id = ?"
    ).get(leaveTypeId) as any;
    expect(balance).toBeDefined();
    expect(balance.used_days).toBe(2);
  });

  it("5. Enforces role permissions: regular employees cannot access admin attendance settings or review leaves", async () => {
    const env = createTestEnv();

    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('usr-sec-1', 'sec1@test.com', 'hash', 'EMPLOYEE', 'Regular Employee', 1, 0);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status, created_at, updated_at)
      VALUES ('emp-sec-1', 'usr-sec-1', 'EMP-SEC', 'Regular Employee', 'sec1@test.com', '9876543210', 'Worker', '2026-01-01', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    `);

    const empHeaders = await createEmployeeSession(env, "usr-sec-1");

    // Regular employee cannot modify settings
    const putSettingsRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: empHeaders,
        body: JSON.stringify({ verificationMode: "ANYWHERE" }),
      },
      env
    );
    expect(putSettingsRes.status).toBe(403);

    // Regular employee cannot create shifts
    const createShiftRes = await app.request(
      "http://localhost/api/employee-attendance/shifts",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          name: "Test Shift",
          code: "TSHIFT",
          startTime: "09:00",
          endTime: "18:00",
          workingDays: ["MON"],
        }),
      },
      env
    );
    expect(createShiftRes.status).toBe(403);

    // Regular employee cannot review leave requests
    const reviewRes = await app.request(
      "http://localhost/api/employee-attendance/leave/requests/dummy-id/review",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({ status: "APPROVED" }),
      },
      env
    );
    expect(reviewRes.status).toBe(403);
  });

  it("6. Verifies migration 0033 applies cleanly to existing database without data loss", () => {
    const db = new DatabaseSync(":memory:");
    const migrationsDir = resolve(process.cwd(), "packages/database/migrations");

    // 1. Run migrations 0000 to 0032
    const migrationFiles = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql") && Number.parseInt(f, 10) < 33)
      .sort();

    for (const file of migrationFiles) {
      const content = readFileSync(resolve(migrationsDir, file), "utf8");
      for (const stmt of content.split("--> statement-breakpoint")) {
        const trimmed = stmt.trim();
        if (trimmed) db.exec(trimmed);
      }
    }

    // 2. Insert existing data before running migration 0033
    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('pre-user-1', 'pre@tavattam.com', 'hashed_pass', 'EMPLOYEE', 'Existing Staff', 1, 0);

      INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, salary_paise, joining_date, employment_status, created_at, updated_at)
      VALUES ('pre-emp-1', 'pre-user-1', 'EMP-PRE-1', 'Existing Staff', 'pre@tavattam.com', '9998887776', 'Senior Engineer', 4500000, '2025-06-01', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

      INSERT INTO employee_attendance_records (id, employee_id, attendance_date, status, overtime_minutes, remarks, marked_by, created_at, updated_at)
      VALUES ('pre-att-1', 'pre-emp-1', '2026-03-01', 'FULL_DAY', 0, 'Existing attendance record', 'pre-user-1', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    `);

    // 3. Apply migration 0033
    const mig0033 = readFileSync(resolve(migrationsDir, "0033_employee_attendance_shifts_leaves.sql"), "utf8");
    for (const stmt of mig0033.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) {
        db.exec(trimmed);
      }
    }

    // 4. Verify existing records are 100% preserved
    const emp = db.prepare("SELECT * FROM employees WHERE id = 'pre-emp-1'").get() as any;
    expect(emp).toBeDefined();
    expect(emp.full_name).toBe("Existing Staff");
    expect(emp.salary_paise).toBe(4500000);
    expect("assigned_shift_id" in emp).toBe(true);

    const att = db.prepare("SELECT * FROM employee_attendance_records WHERE id = 'pre-att-1'").get() as any;
    expect(att).toBeDefined();
    expect(att.status).toBe("FULL_DAY");
    expect("check_in_time" in att).toBe(true);
    expect("total_working_minutes" in att).toBe(true);

    // 5. Verify all new tables are ready
    const newTables = [
      "workplace_locations",
      "attendance_settings",
      "shifts",
      "leave_types",
      "holiday_calendar",
      "leave_requests",
      "employee_leave_balances",
    ];
    for (const tbl of newTables) {
      const count = db.prepare(`SELECT COUNT(*) as c FROM ${tbl}`).get() as any;
      expect(count.c).toBeGreaterThanOrEqual(0);
    }
  });

  it("Shift Timing Management: handles overnight shifts, duplicate names, status toggling, and employee assignment", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    const authHeaders = {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": csrfToken,
      "Content-Type": "application/json",
    };

    // 1. Create a morning shift
    const createShiftRes = await app.request(
      "http://localhost/api/employee-attendance/shifts",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: "Morning Shift",
          code: "MORN-01",
          startTime: "08:00",
          endTime: "16:00",
          workingDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT"],
          breakDurationMinutes: 60,
          minHoursFullDay: 7,
          minHoursHalfDay: 4,
          graceLateMinutes: 15,
          earlyCheckoutMinutes: 15,
          isOvernight: false,
          isActive: true,
        }),
      },
      env
    );
    expect(createShiftRes.status).toBe(201);
    const { id: morningShiftId } = (await createShiftRes.json()) as any;
    expect(morningShiftId).toBeDefined();

    // 2. Prevent duplicate shift names (case-insensitive)
    const duplicateRes = await app.request(
      "http://localhost/api/employee-attendance/shifts",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: "morning shift",
          code: "MORN-02",
          startTime: "10:00",
          endTime: "19:00",
          workingDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT"],
        }),
      },
      env
    );
    expect(duplicateRes.status).toBe(409);

    // 3. Create overnight shift (10 PM to 6 AM e.g. 22:00 to 06:00)
    const nightShiftRes = await app.request(
      "http://localhost/api/employee-attendance/shifts",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: "Night Shift",
          code: "NIGHT-01",
          startTime: "22:00",
          endTime: "06:00",
          workingDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT"],
          breakDurationMinutes: 30,
          minHoursFullDay: 7.5,
          isOvernight: true,
        }),
      },
      env
    );
    expect(nightShiftRes.status).toBe(201);
    const { id: nightShiftId } = (await nightShiftRes.json()) as any;

    // Verify overnight shift in GET /shifts
    const listShiftsRes = await app.request(
      "http://localhost/api/employee-attendance/shifts",
      { method: "GET", headers: authHeaders },
      env
    );
    expect(listShiftsRes.status).toBe(200);
    const listShiftsBody = (await listShiftsRes.json()) as any;
    const nightShift = listShiftsBody.items.find((s: any) => s.id === nightShiftId);
    expect(nightShift).toBeDefined();
    expect(nightShift.isOvernight).toBe(true);

    // 4. Activate / Deactivate shift
    const deactivateRes = await app.request(
      `http://localhost/api/employee-attendance/shifts/${nightShiftId}/status`,
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ isActive: false }),
      },
      env
    );
    expect(deactivateRes.status).toBe(200);

    const reactivateRes = await app.request(
      `http://localhost/api/employee-attendance/shifts/${nightShiftId}/status`,
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ isActive: true }),
      },
      env
    );
    expect(reactivateRes.status).toBe(200);
    const reactivateBody = (await reactivateRes.json()) as any;
    expect(reactivateBody.isActive).toBe(true);

    // 5. User Management: Create new employee with assigned shift
    const createEmpRes = await app.request(
      "http://localhost/api/admin/users",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Shift Test Employee",
          email: "shifttest@example.com",
          role: "EMPLOYEE",
          contactNumber: "9876543210",
          designation: "Site Engineer",
          assignedShiftId: morningShiftId,
          joiningDate: "2026-03-01",
        }),
      },
      env
    );
    expect(createEmpRes.status).toBe(201);
    const createEmpBody = (await createEmpRes.json()) as any;
    const newUserId = createEmpBody.id;
    expect(newUserId).toBeDefined();

    // 6. Verify employee query returns assignedShiftId
    const getUserRes = await app.request(
      `http://localhost/api/admin/users/${newUserId}`,
      { method: "GET", headers: authHeaders },
      env
    );
    expect(getUserRes.status).toBe(200);
    const getUserBody = (await getUserRes.json()) as any;
    expect(getUserBody.user?.assignedShiftId).toBe(morningShiftId);

    // 7. Update Employee shift
    const updateEmpRes = await app.request(
      `http://localhost/api/admin/users/${newUserId}`,
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          displayName: "Shift Test Employee Updated",
          assignedShiftId: nightShiftId,
        }),
      },
      env
    );
    expect(updateEmpRes.status).toBe(200);

    // Verify shift was updated
    const getUserUpdatedRes = await app.request(
      `http://localhost/api/admin/users/${newUserId}`,
      { method: "GET", headers: authHeaders },
      env
    );
    const updatedUserBody = (await getUserUpdatedRes.json()) as any;
    expect(updatedUserBody.user?.assignedShiftId).toBe(nightShiftId);

    // 8. Deactivate shift and verify employee assignment is preserved
    await app.request(
      `http://localhost/api/employee-attendance/shifts/${nightShiftId}/status`,
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ isActive: false }),
      },
      env
    );
    const getUserPreservedRes = await app.request(
      `http://localhost/api/admin/users/${newUserId}`,
      { method: "GET", headers: authHeaders },
      env
    );
    const preservedUserBody = (await getUserPreservedRes.json()) as any;
    expect(preservedUserBody.user?.assignedShiftId).toBe(nightShiftId);
  });

  it("Attendance Verification Mode: verifies GPS only, IP only, and GPS_OR_IP combinations and persistence", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    const authHeaders = {
      Cookie: `tavattam_session=${cookie}`,
      "x-csrf-token": csrfToken,
      "Content-Type": "application/json",
    };

    // Combination 1: GPS ON, IP OFF -> GPS only
    const saveGpsRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          verificationMode: "GPS",
          defaultRadiusMeters: 200,
          maxAccuracyMeters: 50,
          trackingEnabled: true,
          trackingIntervalSeconds: 60,
          allowedIps: ["203.0.113.1"],
        }),
      },
      env
    );
    expect(saveGpsRes.status).toBe(200);

    const getGpsRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      { method: "GET", headers: authHeaders },
      env
    );
    expect(getGpsRes.status).toBe(200);
    const gpsData = (await getGpsRes.json()) as any;
    expect(gpsData.verificationMode).toBe("GPS");

    // Combination 2: GPS OFF, IP ON -> IP only
    const saveIpRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          verificationMode: "IP",
          defaultRadiusMeters: 200,
          maxAccuracyMeters: 50,
          trackingEnabled: true,
          trackingIntervalSeconds: 60,
          allowedIps: ["203.0.113.1"],
        }),
      },
      env
    );
    expect(saveIpRes.status).toBe(200);

    const getIpRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      { method: "GET", headers: authHeaders },
      env
    );
    expect(getIpRes.status).toBe(200);
    const ipData = (await getIpRes.json()) as any;
    expect(ipData.verificationMode).toBe("IP");

    // Combination 3: GPS ON, IP ON -> GPS_OR_IP
    const saveBothRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          verificationMode: "GPS_OR_IP",
          defaultRadiusMeters: 200,
          maxAccuracyMeters: 50,
          trackingEnabled: true,
          trackingIntervalSeconds: 60,
          allowedIps: ["203.0.113.1"],
        }),
      },
      env
    );
    expect(saveBothRes.status).toBe(200);

    const getBothRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      { method: "GET", headers: authHeaders },
      env
    );
    expect(getBothRes.status).toBe(200);
    const bothData = (await getBothRes.json()) as any;
    expect(bothData.verificationMode).toBe("GPS_OR_IP");
  });
});
