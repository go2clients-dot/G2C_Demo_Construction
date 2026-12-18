import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  const migrationFiles = readdirSync(resolve(process.cwd(), "packages/database/migrations"))
    .filter((file) => file.endsWith(".sql")).sort();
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

  db.exec(`INSERT INTO attendance_settings (id, attendance_mode) VALUES ('default', 'MANUAL')
    ON CONFLICT(id) DO UPDATE SET attendance_mode = 'MANUAL'`);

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
          if (/^\s*SELECT\b/i.test(s._query)) {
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

// Helper to seed a regular employee
function seedEmployee(env: any, employeeId: string, userId: string, code: string, name: string, salaryPaise: number) {
  env.DB.raw.exec(`
    INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
    VALUES ('${userId}', '${code.toLowerCase()}@test.com', 'dummy_hash', 'EMPLOYEE', '${name}', 1, 0);
  `);
  env.DB.raw.exec(`
    INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, salary_paise, joining_date, employment_status)
    VALUES ('${employeeId}', '${code}', '${userId}', '${name}', '${code.toLowerCase()}@test.com', '9876543210', 'Site Engineer', ${salaryPaise}, '2024-01-01', 'ACTIVE');
  `);
}

// Archived attendance inputs are valid in Business payroll. An empty Business
// attendance period remains blocked by the automated attendance safeguards.
function seedHistoricalAttendance(env: ReturnType<typeof createTestEnv>, employeeId: string, year: number, month: number) {
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  env.DB.raw.prepare(`INSERT OR IGNORE INTO payroll_attendance
    (id, employee_id, year, month, total_month_days, present_days, paid_leave_days, unpaid_leave_days, payable_days)
    VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)`).run(crypto.randomUUID(), employeeId, year, month, days, days, days);
}

describe("Payroll Management Module Verification", () => {
  it("1. Rejects unauthenticated and unauthorized access to payroll endpoints", async () => {
    const env = createTestEnv();

    // No credentials
    const unauthRes = await app.request("http://localhost/api/payroll/employees", { method: "GET" }, env);
    expect(unauthRes.status).toBe(401);
  });

  it("2. Loads regular employees and excludes daily-wage labours", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Seed regular employee
    seedEmployee(env, "emp_1", "usr_emp_1", "EMP-001", "Vikram Sharma", 4000000); // 40,000 INR

    const adminUser = env.DB.raw.prepare("SELECT id FROM users LIMIT 1").get() as any;

    // Seed construction daily-wage labour (should be excluded)
    env.DB.raw.exec(`
      INSERT INTO labours (id, name, phone_number, daily_wage_paise, labour_type, created_by)
      VALUES ('lab_1', 'Ramesh Labourer', '9123456780', 70000, 'MASON', '${adminUser.id}');
    `);

    const res = await app.request("http://localhost/api/payroll/employees", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);

    expect(res.status).toBe(200);
    const body = await res.json() as { items: any[] };
    expect(body.items.some((i) => i.employeeCode === "EMP-001")).toBe(true);
    expect(body.items.some((i) => i.fullName === "Ramesh Labourer")).toBe(false);
  });

  it("3. Saves salary configuration, records audit history, and synchronizes employee salary", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_2", "usr_emp_2", "EMP-002", "Priya Nair", 3000000);

    const configPayload = {
      employeeId: "emp_2",
      monthlyGrossPaise: 3500000, // 35,000 INR
      basicSalaryPaise: 1750000, // 17,500 INR
      daPaise: 250000, // 2,500 INR
      hraPaise: 1000000, // 10,000 INR
      otherAllowancesPaise: 500000, // 5,000 INR
      effectiveDate: "2026-01-01",
      payrollStatus: "ACTIVE",
      pfMode: "STATUTORY",
      fixedPfPaise: 0,
      esiMode: "STATUTORY",
      ptApplicable: true,
      otherDeductionsPaise: 0,
      salaryAdvanceRecoveryPaise: 0,
      remarks: "Annual increment",
      changeReason: "Promotion to Senior Engineer",
    };

    const saveRes = await app.request("http://localhost/api/payroll/employees/emp_2/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(configPayload),
    }, env);

    expect(saveRes.status).toBe(200);

    // Verify history and employee master sync
    const checkRes = await app.request("http://localhost/api/payroll/employees/emp_2/config", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);

    expect(checkRes.status).toBe(200);
    const body = await checkRes.json() as any;
    expect(body.config.monthlyGrossPaise).toBe(3500000);
    expect(body.history.length).toBe(1);
    expect(body.history[0].change_reason).toBe("Promotion to Senior Engineer");

    // Employee master table updated
    const empMaster = env.DB.raw.prepare("SELECT salary_paise FROM employees WHERE id = 'emp_2'").get() as any;
    expect(empMaster.salary_paise).toBe(3500000);
  });

  it("4. Calculates Statutory PF with statutory wage ceiling and tracks Employer PF separately without taking it from take-home", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Employee with Basic = 20,000 (exceeds statutory ceiling 15,000)
    seedEmployee(env, "emp_3", "usr_emp_3", "EMP-003", "Anand Verma", 5000000);
    seedHistoricalAttendance(env, "emp_3", 2026, 11);

    await app.request("http://localhost/api/payroll/employees/emp_3/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_3",
        monthlyGrossPaise: 5000000, // 50,000
        basicSalaryPaise: 2500000, // 25,000
        daPaise: 0,
        hraPaise: 1500000,
        otherAllowancesPaise: 1000000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "STATUTORY",
        fixedPfPaise: 0,
        esiMode: "STATUTORY", // Gross 50k > 21k, so ESI will be exempt
        ptApplicable: true,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    // Calculate payroll for November 2026 (month 11)
    const calcRes = await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_3" }),
    }, env);

    expect(calcRes.status).toBe(200);

    const checkRes = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);

    const body = await checkRes.json() as any;
    const entry = body.items.find((i: any) => i.employeeId === "emp_3");
    expect(entry).toBeDefined();

    // PF ceiling test: 12% of 15,000 (1,500,000 paise) = 1,800 INR (180,000 paise)
    expect(entry.pfWagePaise).toBe(1500000);
    expect(entry.employeePfPaise).toBe(180000);
    expect(entry.employerPfPaise).toBe(180000);

    // ESI should be 0 because Gross (50k) > 21k
    expect(entry.employeeEsiPaise).toBe(0);
    expect(entry.esiApplicable).toBe(0);

    // Professional Tax: Gross > 20,000 -> 200 INR (20,000 paise)
    expect(entry.professionalTaxPaise).toBe(20000);

    // Total deductions = 180,000 (PF) + 20,000 (PT) = 200,000 paise (2,000 INR)
    expect(entry.totalDeductionsPaise).toBe(200000);

    // Net payable = 50,000 - 2,000 = 48,000 INR (4,800,000 paise)
    expect(entry.netPayablePaise).toBe(4800000);
    // Crucial check: Employer PF was NOT deducted from Net Payable!
  });

  it("5. Verifies Fixed PF mode and ESI eligibility calculation for wage <= 21,000", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Employee with Gross = 20,000 (eligible for ESI) and Fixed PF = 1,500
    seedEmployee(env, "emp_4", "usr_emp_4", "EMP-004", "Kavita Rao", 2000000);
    seedHistoricalAttendance(env, "emp_4", 2026, 11);

    await app.request("http://localhost/api/payroll/employees/emp_4/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_4",
        monthlyGrossPaise: 2000000, // 20,000
        basicSalaryPaise: 1000000,
        daPaise: 0,
        hraPaise: 500000,
        otherAllowancesPaise: 500000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "FIXED",
        fixedPfPaise: 150000, // 1,500 INR fixed PF
        esiMode: "STATUTORY",
        ptApplicable: true,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_4" }),
    }, env);

    const checkRes = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);

    const body = await checkRes.json() as any;
    const entry = body.items.find((i: any) => i.employeeId === "emp_4");

    // Fixed PF matches exactly
    expect(entry.pfMode).toBe("FIXED");
    expect(entry.employeePfPaise).toBe(150000);

    // ESI should be applicable: 0.75% of 20,000 = 150 INR (15,000 paise)
    expect(entry.esiApplicable).toBe(1);
    expect(entry.employeeEsiPaise).toBe(15000);
    // Employer ESI: 3.25% of 20,000 = 650 INR (65,000 paise)
    expect(entry.employerEsiPaise).toBe(65000);

    // PT for 20,000 gross = 150 INR (15,000 paise)
    expect(entry.professionalTaxPaise).toBe(15000);

    // Total deductions = 1,500 (PF) + 150 (ESI) + 150 (PT) = 1,800 INR (180,000 paise)
    expect(entry.totalDeductionsPaise).toBe(180000);
    // Net salary = 20,000 - 1,800 = 18,200 INR (1,820,000 paise)
    expect(entry.netPayablePaise).toBe(1820000);
  });

  it("6. Ignores legacy weekly-off input and calculates salary from recorded attendance statuses", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_5", "usr_emp_5", "EMP-005", "Rohit Gupta", 3000000); // 30,000 INR

    await app.request("http://localhost/api/payroll/employees/emp_5/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_5",
        monthlyGrossPaise: 3000000,
        basicSalaryPaise: 1500000,
        daPaise: 0,
        hraPaise: 1000000,
        otherAllowancesPaise: 500000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "NOT_APPLICABLE",
        fixedPfPaise: 0,
        esiMode: "NOT_APPLICABLE",
        ptApplicable: false,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    // In November (30 days), record:
    // Present = 20, Paid Leaves = 3, Holidays = 2, legacy Weekly Offs = 3.
    // Weekly offs are ignored, leaving 3 unmarked days in addition to 2 unpaid days.
    await app.request("http://localhost/api/payroll/attendance", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_5",
        year: 2026,
        month: 11,
        presentDays: 20,
        paidLeaveDays: 3,
        unpaidLeaveDays: 2,
        halfDays: 0,
        holidayDays: 2,
        weeklyOffDays: 3,
        otherPaidDays: 0,
      }),
    }, env);

    // Calculate
    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_5" }),
    }, env);

    const checkRes = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);

    const body = await checkRes.json() as any;
    const entry = body.items.find((i: any) => i.employeeId === "emp_5");

    // Daily rate for 30,000 / 30 = 1,000 INR (100,000 paise)
    expect(entry.dailySalaryPaise).toBe(100000);
    expect(entry.weeklyOffDays).toBe(0);
    // Two unpaid and three unmarked days reduce salary; weekly-off input adds no credit.
    expect(entry.unpaidDeductionPaise).toBe(500000);
    expect(entry.earnedGrossPaise).toBe(2500000);
    expect(entry.payableDays).toBe(25);
    expect(entry.netPayablePaise).toBe(2500000);
  });

  it("7. Prevents silent recalculation of approved payroll", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_6", "usr_emp_6", "EMP-006", "Deepak Joshi", 2500000);
    seedHistoricalAttendance(env, "emp_6", 2026, 11);

    await app.request("http://localhost/api/payroll/employees/emp_6/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_6",
        monthlyGrossPaise: 2500000,
        basicSalaryPaise: 1250000,
        daPaise: 0,
        hraPaise: 750000,
        otherAllowancesPaise: 500000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "NOT_APPLICABLE",
        fixedPfPaise: 0,
        esiMode: "NOT_APPLICABLE",
        ptApplicable: false,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    // Calculate
    const calcRes = await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11 }),
    }, env);
    const { runId } = await calcRes.json() as any;

    // Approve the run
    const appRes = await app.request(`http://localhost/api/payroll/runs/${runId}/approve`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    expect(appRes.status).toBe(200);

    // Attempting recalculation must be rejected
    const recalcRes = await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11 }),
    }, env);

    expect(recalcRes.status).toBe(400);
    const errBody = await recalcRes.json() as any;
    expect(errBody.error.code).toBe("RUN_LOCKED");
  });

  it("8. Processes partial payment, prevents overpayment, and marks fully paid when balance is 0", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_7", "usr_emp_7", "EMP-007", "Sunita Patel", 2000000);
    seedHistoricalAttendance(env, "emp_7", 2026, 11);

    await app.request("http://localhost/api/payroll/employees/emp_7/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_7",
        monthlyGrossPaise: 2000000,
        basicSalaryPaise: 1000000,
        daPaise: 0,
        hraPaise: 500000,
        otherAllowancesPaise: 500000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "NOT_APPLICABLE",
        fixedPfPaise: 0,
        esiMode: "NOT_APPLICABLE",
        ptApplicable: false,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    const calcRes = await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11 }),
    }, env);
    const { runId } = await calcRes.json() as any;

    // Approve
    await app.request(`http://localhost/api/payroll/runs/${runId}/approve`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);

    // Get entry id
    const recRes = await app.request("http://localhost/api/payroll/records?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const { items } = await recRes.json() as any;
    const entry = items.find((i: any) => i.employeeId === "emp_7");
    expect(entry.balancePaise).toBe(2000000); // 20,000 INR

    // 1. Overpayment rejection test: Attempt to pay 25,000 INR
    const overpayRes = await app.request("http://localhost/api/payroll/payments", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        payrollEntryId: entry.id,
        amountPaise: 2500000, // 25,000 exceeds 20,000
        paymentDate: "2026-11-30",
        paymentMethod: "BANK_TRANSFER",
        referenceNumber: "TXN123",
      }),
    }, env);
    expect(overpayRes.status).toBe(400);

    // 2. Partial payment test: Pay 10,000 INR
    const partialRes = await app.request("http://localhost/api/payroll/payments", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        payrollEntryId: entry.id,
        amountPaise: 1000000, // 10,000
        paymentDate: "2026-11-30",
        paymentMethod: "BANK_TRANSFER",
        referenceNumber: "TXN-PARTIAL-1",
      }),
    }, env);
    expect(partialRes.status).toBe(200);
    const partBody = await partialRes.json() as any;
    expect(partBody.balancePaise).toBe(1000000);
    expect(partBody.status).toBe("PARTIALLY_PAID");

    // 3. Final payment test: Pay remaining 10,000 INR
    const fullRes = await app.request("http://localhost/api/payroll/payments", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        payrollEntryId: entry.id,
        amountPaise: 1000000, // 10,000
        paymentDate: "2026-12-01",
        paymentMethod: "UPI",
        referenceNumber: "TXN-FINAL-2",
      }),
    }, env);
    expect(fullRes.status).toBe(200);
    const fullBody = await fullRes.json() as any;
    expect(fullBody.balancePaise).toBe(0);
    expect(fullBody.status).toBe("PAID");

    // 4. Payslip verification
    const slipRes = await app.request(`http://localhost/api/payroll/entries/${entry.id}/payslip`, {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    expect(slipRes.status).toBe(200);
    const slipJson = await slipRes.json() as any;
    expect(slipJson.payslip.summary.status).toBe("PAID");
    expect(slipJson.payslip.summary.paidAmountPaise).toBe(2000000);
    expect(slipJson.payslip.payments.length).toBe(2);
  });

  it("9. Non-admin roles (e.g. EMPLOYEE) are rejected with 403 Forbidden", async () => {
    const env = createTestEnv();

    // Bootstrap and create employee user session
    seedEmployee(env, "emp_nonadmin", "usr_nonadmin", "EMP-999", "Regular Worker", 2000000);

    const sessionId = "sess_employee";
    const token = "employee-secret-token";
    const { sha256 } = await import("../lib/crypto");
    const tokenHash = await sha256(`${token}:${env.SESSION_PEPPER}`);

    env.DB.raw.exec(`
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('${sessionId}', 'usr_nonadmin', '${tokenHash}', 'csrf-emp-token', CURRENT_TIMESTAMP, datetime('now', '+2 hours'));
    `);

    const res = await app.request("http://localhost/api/payroll/employees", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${token}`,
        "X-CSRF-Token": "csrf-emp-token",
      },
    }, env);

    expect(res.status).toBe(403);
    const body = await res.json() as any;
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("10. Safely handles missing attendance and prevents duplicate entries", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_no_att", "usr_no_att", "EMP-NOATT", "Auto Present", 3000000);

    await app.request("http://localhost/api/payroll/employees/emp_no_att/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_no_att",
        monthlyGrossPaise: 3000000,
        basicSalaryPaise: 1500000,
        daPaise: 0,
        hraPaise: 1000000,
        otherAllowancesPaise: 500000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "NOT_APPLICABLE",
        fixedPfPaise: 0,
        esiMode: "NOT_APPLICABLE",
        ptApplicable: false,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    // Calculate without submitting any attendance
    const calcRes = await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11 }),
    }, env);
    expect(calcRes.status).toBe(200);

    expect(await calcRes.json()).toMatchObject({ count: 0, blockedCount: 1 });
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM payroll_entries WHERE employee_id = 'emp_no_att'").get())
      .toMatchObject({ n: 0 });
    const attendance = await app.request("http://localhost/api/payroll/attendance", {
      method: "POST",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" },
      body: JSON.stringify({ employeeId: "emp_no_att", year: 2026, month: 11, presentDays: 30 }),
    }, env);
    expect(attendance.status).toBe(200);
    const calculate = () => app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_no_att" }),
    }, env);
    expect((await calculate()).status).toBe(200);

    const checkRes = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const body = await checkRes.json() as any;
    const entry = body.items.find((i: any) => i.employeeId === "emp_no_att");
    expect(entry).toBeDefined();
    expect(entry.payableDays).toBe(entry.calendarDays);
    expect(entry.earnedGrossPaise).toBe(3000000);
    expect(entry.netPayablePaise).toBe(3000000);

    // Re-running calculation updates existing draft entry rather than duplicating
    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11 }),
    }, env);

    const countRes = env.DB.raw.prepare("SELECT COUNT(*) c FROM payroll_entries WHERE employee_id = 'emp_no_att' AND year = 2026 AND month = 11").get() as any;
    expect(countRes.c).toBe(1);
  });

  it("11. Supports working days and leave days in payroll employee configuration across multiple months", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_att_test", "usr_att_test", "EMP-ATT", "Kiran Verma", 2500000);

    // Before a monthly aggregate is supplied, Business uses the default Mon–Sat shift.
    const resNov = await app.request("http://localhost/api/payroll/employees?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    expect(resNov.status).toBe(200);
    const bodyNov = await resNov.json() as any;
    expect(bodyNov.daysInMonth).toBe(30);
    const empNov = bodyNov.items.find((i: any) => i.id === "emp_att_test");
    expect(empNov).toBeDefined();
    expect(empNov.totalWorkingDays).toBe(25);
    expect(empNov.calculationBlocked).toBe(true);
    expect(empNov.leaveDays).toBe(0);

    // Save attendance for Nov 2026: 23 present, 2 unpaid leave, legacy weekly-off input ignored.
    const attRes = await app.request("http://localhost/api/payroll/attendance", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_att_test",
        year: 2026,
        month: 11,
        presentDays: 23,
        paidLeaveDays: 0,
        unpaidLeaveDays: 2,
        halfDays: 0,
        holidayDays: 0,
        weeklyOffDays: 5,
        otherPaidDays: 0,
        notes: "Configured: 25 working days, 2 unpaid leave days",
      }),
    }, env);
    expect(attRes.status).toBe(200);

    // Verify Nov 2026 now returns 2 leave days
    const resNovUpdated = await app.request("http://localhost/api/payroll/employees?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const bodyNovUpdated = await resNovUpdated.json() as any;
    const empNovUpdated = bodyNovUpdated.items.find((i: any) => i.id === "emp_att_test");
    expect(empNovUpdated.leaveDays).toBe(2);
    expect(empNovUpdated.unpaidLeaveDays).toBe(2);
    expect(empNovUpdated.totalWorkingDays).toBe(30);

    // Verify another month (Dec 2026) displays its own attendance values (0 leave days)
    const resDec = await app.request("http://localhost/api/payroll/employees?year=2026&month=12", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const bodyDec = await resDec.json() as any;
    expect(bodyDec.daysInMonth).toBe(31);
    const empDec = bodyDec.items.find((i: any) => i.id === "emp_att_test");
    expect(empDec.leaveDays).toBe(0);

    // Configure employee salary & calculate payroll for Nov 2026
    await app.request("http://localhost/api/payroll/employees/emp_att_test/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_att_test",
        monthlyGrossPaise: 3000000,
        basicSalaryPaise: 1500000,
        daPaise: 0,
        hraPaise: 1000000,
        otherAllowancesPaise: 500000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "NOT_APPLICABLE",
        fixedPfPaise: 0,
        esiMode: "NOT_APPLICABLE",
        ptApplicable: false,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_att_test" }),
    }, env);

    const calcCheck = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const calcBody = await calcCheck.json() as any;
    const calcEntry = calcBody.items.find((i: any) => i.employeeId === "emp_att_test");
    expect(calcEntry).toBeDefined();
    expect(calcEntry.unpaidLeaveDays).toBe(2);
    expect(calcEntry.presentDays).toBe(23);
    // 2 days unpaid absence reduces gross from 30,000 INR
    expect(calcEntry.unpaidDeductionPaise).toBeGreaterThan(0);
    expect(calcEntry.earnedGrossPaise).toBeLessThan(3000000);
  });

  it("12. Other Deductions, Advance Recovery, and Net Salary integration across Configuration and Calculation", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_ded_test", "usr_ded_test", "EMP-DED", "Deepak Sharma", 4000000);
    seedHistoricalAttendance(env, "emp_ded_test", 2026, 11);

    // Save config with Other Deductions (50,000 paise = 500 INR), Advance Recovery (100,000 paise = 1000 INR), PT enabled
    const configRes = await app.request("http://localhost/api/payroll/employees/emp_ded_test/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_ded_test",
        monthlyGrossPaise: 4000000,
        basicSalaryPaise: 2000000,
        daPaise: 0,
        hraPaise: 1000000,
        otherAllowancesPaise: 1000000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "STATUTORY",
        fixedPfPaise: 0,
        esiMode: "STATUTORY",
        ptApplicable: true,
        otherDeductionsPaise: 50000,
        salaryAdvanceRecoveryPaise: 100000,
        year: 2026,
        month: 11,
      }),
    }, env);
    expect(configRes.status).toBe(200);

    // Calculate payroll for Nov 2026
    const calcRes = await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_ded_test" }),
    }, env);
    expect(calcRes.status).toBe(200);

    // Check Calculation page entry
    const calcPageRes = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const calcBody = await calcPageRes.json() as any;
    const calcEntry = calcBody.items.find((i: any) => i.employeeId === "emp_ded_test");
    expect(calcEntry).toBeDefined();
    expect(calcEntry.otherDeductionsPaise).toBe(50000);
    expect(calcEntry.advanceRecoveryPaise).toBe(100000);
    expect(calcEntry.professionalTaxPaise).toBe(20000); // 200 INR PT for >20k gross
    expect(calcEntry.employeePfPaise).toBe(180000); // 12% of 15k ceiling = 1,800 INR

    // Net Payable: 40,000 - (1800 + 0 [ESI exempt > 21k] + 200 [PT] + 1000 [Adv] + 500 [Other]) = 40,000 - 3,500 = 36,500 INR (3,650,000 paise)
    expect(calcEntry.totalDeductionsPaise).toBe(350000);
    expect(calcEntry.netPayablePaise).toBe(3650000);

    // Verify GET /payroll/employees returns the same deductions and net payable
    const empListRes = await app.request("http://localhost/api/payroll/employees?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const empListBody = await empListRes.json() as any;
    const empRow = empListBody.items.find((i: any) => i.id === "emp_ded_test");
    expect(empRow).toBeDefined();
    expect(empRow.otherDeductionsPaise).toBe(50000);
    expect(empRow.salaryAdvanceRecoveryPaise).toBe(100000);
    expect(empRow.professionalTaxPaise).toBe(20000);
    expect(empRow.netPayablePaise).toBe(3650000);
  });

  it("13. Professional Tax is disabled by default (no automatic ₹200 deduction for 23,000 gross) and only applies when explicitly enabled", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_no_pt", "usr_no_pt", "EMP-23K", "Sunil Rawat", 2300000);
    seedHistoricalAttendance(env, "emp_no_pt", 2026, 11);

    // 1. Initial employee list check: unconfigured employee defaults to ptApplicable: false
    const empListRes = await app.request("http://localhost/api/payroll/employees?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const empListBody = await empListRes.json() as any;
    const empRow = empListBody.items.find((i: any) => i.id === "emp_no_pt");
    expect(empRow).toBeDefined();
    expect(empRow.ptApplicable).toBe(false);

    // 2. Configure salary without PT (PF: 0 / not applicable, ESI: not applicable, Other deductions: 0)
    await app.request("http://localhost/api/payroll/employees/emp_no_pt/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_no_pt",
        monthlyGrossPaise: 2300000,
        basicSalaryPaise: 1150000,
        daPaise: 0,
        hraPaise: 690000,
        otherAllowancesPaise: 460000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "NOT_APPLICABLE",
        fixedPfPaise: 0,
        esiMode: "NOT_APPLICABLE",
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    // 3. Calculate payroll
    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_no_pt" }),
    }, env);

    // 4. Verify Calculation Page: Net Salary MUST be exactly ₹23,000, NOT ₹22,800
    const calcRes1 = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const calcBody1 = await calcRes1.json() as any;
    const entry1 = calcBody1.items.find((i: any) => i.employeeId === "emp_no_pt");
    expect(entry1).toBeDefined();
    expect(entry1.monthlyGrossPaise).toBe(2300000);
    expect(entry1.earnedGrossPaise).toBe(2300000);
    expect(entry1.professionalTaxPaise).toBe(0); // NO hidden automatic PT deduction
    expect(entry1.totalDeductionsPaise).toBe(0);
    expect(entry1.netPayablePaise).toBe(2300000); // Exactly ₹23,000!

    // 5. Now explicitly enable PT
    await app.request("http://localhost/api/payroll/employees/emp_no_pt/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_no_pt",
        monthlyGrossPaise: 2300000,
        basicSalaryPaise: 1150000,
        daPaise: 0,
        hraPaise: 690000,
        otherAllowancesPaise: 460000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "NOT_APPLICABLE",
        fixedPfPaise: 0,
        esiMode: "NOT_APPLICABLE",
        ptApplicable: true,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_no_pt" }),
    }, env);

    const calcRes2 = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
      },
    }, env);
    const calcBody2 = await calcRes2.json() as any;
    const entry2 = calcBody2.items.find((i: any) => i.employeeId === "emp_no_pt");
    expect(entry2.professionalTaxPaise).toBe(20000); // Explicitly enabled PT is applied: ₹200
    expect(entry2.totalDeductionsPaise).toBe(20000);
    expect(entry2.netPayablePaise).toBe(2280000); // ₹22,800
  });

  it("14. Correctly saves and calculates manual and statutory PF and ESI configurations, preserving employee take-home pay", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_pf_esi", "usr_emp_pf_esi", "EMP-PFESI", "Ananya Verma", 2000000);
    seedHistoricalAttendance(env, "emp_pf_esi", 2026, 10);
    seedHistoricalAttendance(env, "emp_pf_esi", 2026, 11);
    seedHistoricalAttendance(env, "emp_pf_esi", 2026, 12);

    // 1. Statutory PF & ESI
    await app.request("http://localhost/api/payroll/employees/emp_pf_esi/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_pf_esi",
        monthlyGrossPaise: 2000000, // ₹20,000
        basicSalaryPaise: 1000000,  // ₹10,000
        daPaise: 0,
        hraPaise: 500000,
        otherAllowancesPaise: 500000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "STATUTORY",
        fixedPfPaise: 0,
        esiMode: "STATUTORY",
        fixedEsiPaise: 0,
        ptApplicable: false,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    const empRes1 = await app.request("http://localhost/api/payroll/employees?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const empData1 = await empRes1.json() as any;
    const emp1 = empData1.items.find((i: any) => i.id === "emp_pf_esi");
    expect(emp1.pfMode).toBe("STATUTORY");
    expect(emp1.esiMode).toBe("STATUTORY");
    expect(emp1.fixedPfPaise).toBe(0);
    expect(emp1.fixedEsiPaise).toBe(0);

    // Calculate statutory:
    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_pf_esi" }),
    }, env);

    const calcRes1 = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const entry1 = (await calcRes1.json() as any).items.find((i: any) => i.employeeId === "emp_pf_esi");
    expect(entry1.employeePfPaise).toBe(120000); // 12% of 10,000 = ₹1,200
    expect(entry1.employeeEsiPaise).toBe(15000);  // 0.75% of 20,000 = ₹150
    expect(entry1.totalDeductionsPaise).toBe(135000); // ₹1,350
    expect(entry1.netPayablePaise).toBe(1865000); // ₹20,000 - ₹1,350 = ₹18,650

    // 2. Manual Fixed PF & Manual Fixed ESI
    await app.request("http://localhost/api/payroll/employees/emp_pf_esi/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_pf_esi",
        monthlyGrossPaise: 2000000,
        basicSalaryPaise: 1000000,
        daPaise: 0,
        hraPaise: 500000,
        otherAllowancesPaise: 500000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "FIXED",
        fixedPfPaise: 180000, // ₹1,800
        esiMode: "FIXED",
        fixedEsiPaise: 25000,  // ₹250
        ptApplicable: false,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    const empRes2 = await app.request("http://localhost/api/payroll/employees?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const empData2 = await empRes2.json() as any;
    const emp2 = empData2.items.find((i: any) => i.id === "emp_pf_esi");
    expect(emp2.pfMode).toBe("FIXED");
    expect(emp2.fixedPfPaise).toBe(180000);
    expect(emp2.esiMode).toBe("FIXED");
    expect(emp2.fixedEsiPaise).toBe(25000);

    // Recalculate with manual amounts:
    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_pf_esi" }),
    }, env);

    const calcRes2 = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const entry2 = (await calcRes2.json() as any).items.find((i: any) => i.employeeId === "emp_pf_esi");
    expect(entry2.employeePfPaise).toBe(180000); // Fixed ₹1,800
    expect(entry2.employeeEsiPaise).toBe(25000);  // Fixed ₹250
    expect(entry2.totalDeductionsPaise).toBe(205000); // ₹2,050
    expect(entry2.netPayablePaise).toBe(1795000); // ₹20,000 - ₹2,050 = ₹17,950

    // 3. Disabled PF & ESI
    await app.request("http://localhost/api/payroll/employees/emp_pf_esi/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_pf_esi",
        monthlyGrossPaise: 2000000,
        basicSalaryPaise: 1000000,
        daPaise: 0,
        hraPaise: 500000,
        otherAllowancesPaise: 500000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "NOT_APPLICABLE",
        fixedPfPaise: 0,
        esiMode: "NOT_APPLICABLE",
        fixedEsiPaise: 0,
        ptApplicable: false,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_pf_esi" }),
    }, env);

    const calcRes3 = await app.request("http://localhost/api/payroll/calculation?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const entry3 = (await calcRes3.json() as any).items.find((i: any) => i.employeeId === "emp_pf_esi");
    expect(entry3.employeePfPaise).toBe(0);
    expect(entry3.employeeEsiPaise).toBe(0);
    expect(entry3.totalDeductionsPaise).toBe(0);
    expect(entry3.netPayablePaise).toBe(2000000); // Full ₹20,000!
  });

  it("13. Saves and retrieves payroll settings including column visibility toggles", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Initial default settings
    const getRes1 = await app.request("http://localhost/api/payroll/settings", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    expect(getRes1.status).toBe(200);
    const body1 = (await getRes1.json()) as any;
    expect(body1.settings.showPfColumn).toBe(true);
    expect(body1.settings.showEsiColumn).toBe(true);
    expect(body1.settings.showPtColumn).toBe(true);

    // Update settings: disable ESI and PT column visibility
    const putRes = await app.request("http://localhost/api/payroll/settings", {
      method: "PUT",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...body1.settings,
        showPfColumn: true,
        showEsiColumn: false,
        showPtColumn: false,
      }),
    }, env);
    expect(putRes.status).toBe(200);

    // Retrieve again to confirm persistence
    const getRes2 = await app.request("http://localhost/api/payroll/settings", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    expect(getRes2.status).toBe(200);
    const body2 = (await getRes2.json()) as any;
    expect(body2.settings.showPfColumn).toBe(true);
    expect(body2.settings.showEsiColumn).toBe(false);
    expect(body2.settings.showPtColumn).toBe(false);

    // Second update with same effectiveFrom: disable PF, enable PT
    const putRes2 = await app.request("http://localhost/api/payroll/settings", {
      method: "PUT",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...body2.settings,
        showPfColumn: false,
        showEsiColumn: false,
        showPtColumn: true,
      }),
    }, env);
    expect(putRes2.status).toBe(200);

    const getRes3 = await app.request("http://localhost/api/payroll/settings", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const body3 = (await getRes3.json()) as any;
    expect(body3.settings.showPfColumn).toBe(false);
    expect(body3.settings.showEsiColumn).toBe(false);
    expect(body3.settings.showPtColumn).toBe(true);
  });

  it("14. Adjusts Net Payable with financial integrity, balance consistency, and audit preservation", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_adj", "usr_emp_adj", "EMP-ADJ", "Kiran Rao", 2300000);
    seedHistoricalAttendance(env, "emp_adj", 2026, 11);

    await app.request("http://localhost/api/payroll/employees/emp_adj/config", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        employeeId: "emp_adj",
        monthlyGrossPaise: 2300000,
        basicSalaryPaise: 1150000,
        daPaise: 0,
        hraPaise: 690000,
        otherAllowancesPaise: 460000,
        effectiveDate: "2026-01-01",
        payrollStatus: "ACTIVE",
        pfMode: "NOT_APPLICABLE",
        fixedPfPaise: 0,
        esiMode: "NOT_APPLICABLE",
        fixedEsiPaise: 0,
        ptApplicable: true,
        otherDeductionsPaise: 0,
        salaryAdvanceRecoveryPaise: 0,
      }),
    }, env);

    // Calculate payroll (23,000 gross - 200 PT = 22,800 net = 2,280,000 paise)
    await app.request("http://localhost/api/payroll/calculation/calculate", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ year: 2026, month: 11, employeeId: "emp_adj" }),
    }, env);

    const recRes1 = await app.request("http://localhost/api/payroll/records?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const recBody1 = (await recRes1.json()) as any;
    const item1 = recBody1.items.find((i: any) => i.employeeId === "emp_adj");
    expect(item1.netPayablePaise).toBe(2280000);
    expect(item1.originalNetPayablePaise).toBe(2280000);

    // Approve entry and disburse partial payment of ₹10,000 (1,000,000 paise)
    await app.request(`http://localhost/api/payroll/entries/${item1.id}/approve`, {
      method: "POST",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);

    await app.request("http://localhost/api/payroll/payments", {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        payrollEntryId: item1.id,
        amountPaise: 1000000,
        paymentDate: "2026-11-05",
        paymentMethod: "BANK_TRANSFER",
        referenceNumber: "UTR-100",
      }),
    }, env);

    // Reject revised Net Payable lower than already paid amount (e.g. ₹9,000 < ₹10,000 paid)
    const badPatch = await app.request(`http://localhost/api/payroll/entries/${item1.id}/net-payable`, {
      method: "PATCH",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        netPayablePaise: 900000,
        reason: "Invalid reduction below paid amount",
      }),
    }, env);
    expect(badPatch.status).toBe(400);

    // Valid adjustment: revise Net Payable to ₹24,000 (2,400,000 paise)
    const okPatch = await app.request(`http://localhost/api/payroll/entries/${item1.id}/net-payable`, {
      method: "PATCH",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        netPayablePaise: 2400000,
        reason: "Special performance incentive adjustment",
      }),
    }, env);
    expect(okPatch.status).toBe(200);
    const patchBody = (await okPatch.json()) as any;
    expect(patchBody.originalNetPayablePaise).toBe(2280000);
    expect(patchBody.netPayablePaise).toBe(2400000);
    expect(patchBody.netPayableAdjustmentPaise).toBe(120000);
    expect(patchBody.paidAmountPaise).toBe(1000000);
    expect(patchBody.balancePaise).toBe(1400000);
    expect(patchBody.status).toBe("PARTIALLY_PAID");

    // Verify summary and payslip reflect the revised Net Payable and preserve original Gross & Deductions
    const sumRes = await app.request("http://localhost/api/payroll/summary?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const sumBody = (await sumRes.json()) as any;
    expect(sumBody.totalGrossPaise).toBe(2300000);
    expect(sumBody.totalDeductionsPaise).toBe(20000);
    expect(sumBody.totalNetPaise).toBe(2400000);
    expect(sumBody.totalPaidPaise).toBe(1000000);
    expect(sumBody.totalBalancePaise).toBe(1400000);

    const slipRes = await app.request(`http://localhost/api/payroll/entries/${item1.id}/payslip`, {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const slipBody = (await slipRes.json()) as any;
    expect(slipBody.payslip.summary.originalNetPayablePaise).toBe(2280000);
    expect(slipBody.payslip.summary.netPayablePaise).toBe(2400000);
    expect(slipBody.payslip.summary.netPayableAdjustmentPaise).toBe(120000);
    expect(slipBody.payslip.summary.adjustmentReason).toBe("Special performance incentive adjustment");
  });

  it("15. GET /payroll/records automatically calculates and saves payroll on load without duplicates, preserves existing/approved/paid entries, flags missing salary as NEEDS_CONFIGURATION, and skips future months", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Seed two regular employees with salary and one without salary (0 paise)
    seedEmployee(env, "emp_arch", "usr_arch", "EMP-ARCH", "Architecture", 3500000);
    seedHistoricalAttendance(env, "emp_arch", 2026, 11);
    seedEmployee(env, "emp_civil", "usr_civil", "EMP-CIVIL", "Civil Engineer", 2800000);
    seedHistoricalAttendance(env, "emp_civil", 2026, 11);
    seedEmployee(env, "emp_nosal", "usr_nosal", "EMP-NOSAL", "Unconfigured Trainee", 0);

    // Seed a daily-wage construction labour record (must be excluded)
    const adminUser = env.DB.raw.prepare("SELECT id FROM users LIMIT 1").get() as any;
    env.DB.raw.exec(`
      INSERT INTO labours (id, name, phone_number, daily_wage_paise, labour_type, created_by)
      VALUES ('lab_99', 'Daily Wage Mason', '9123456789', 90000, 'MASON', '${adminUser.id}');
    `);

    // 1. Fetch /payroll/records for current month (2026-11) — must automatically calculate & persist emp_arch and emp_civil as CALCULATED
    const recRes1 = await app.request("http://localhost/api/payroll/records?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    expect(recRes1.status).toBe(200);
    const body1 = (await recRes1.json()) as any;

    expect(body1.totalRegularEmployees).toBe(3);
    expect(body1.calculatedEmployeesCount).toBe(2);
    expect(body1.items.length).toBe(3);

    const arch1 = body1.items.find((i: any) => i.employeeId === "emp_arch");
    const civil1 = body1.items.find((i: any) => i.employeeId === "emp_civil");
    const nosal1 = body1.items.find((i: any) => i.employeeId === "emp_nosal");

    expect(arch1.hasPayrollRecord).toBe(true);
    expect(arch1.status).toBe("CALCULATED");
    expect(arch1.monthlyGrossPaise).toBe(3500000);
    expect(arch1.earnedGrossPaise).toBe(3500000);
    expect(arch1.netPayablePaise).toBeGreaterThan(0);

    expect(civil1.hasPayrollRecord).toBe(true);
    expect(civil1.status).toBe("CALCULATED");
    expect(civil1.monthlyGrossPaise).toBe(2800000);
    expect(civil1.earnedGrossPaise).toBe(2800000);

    // Employee without salary is NOT invented as ₹0 calculated — flagged as NEEDS_CONFIGURATION
    expect(nosal1.hasPayrollRecord).toBe(false);
    expect(nosal1.status).toBe("NEEDS_CONFIGURATION");
    expect(nosal1.configurationIssue).toContain("Monthly salary");
    expect(nosal1.netPayablePaise).toBeNull();

    // Daily-wage labour is excluded
    expect(body1.items.some((i: any) => i.fullName === "Daily Wage Mason")).toBe(false);

    // Summary returned in /payroll/records matches the 2 calculated employees
    expect(body1.summary.totalEmployees).toBe(2);
    expect(body1.summary.totalGrossPaise).toBe(3500000 + 2800000);

    // 2. Adjust Net Payable on emp_arch and approve emp_civil, then refresh /payroll/records multiple times
    await app.request(`http://localhost/api/payroll/entries/${arch1.id}/net-payable`, {
      method: "PATCH",
      headers: {
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        netPayablePaise: 3400000,
        reason: "Manual net adjustment preserved across refreshes",
      }),
    }, env);

    await app.request(`http://localhost/api/payroll/entries/${civil1.id}/approve`, {
      method: "POST",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);

    // Refresh twice to verify idempotency and zero duplicate records
    await app.request("http://localhost/api/payroll/records?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const recRes2 = await app.request("http://localhost/api/payroll/records?year=2026&month=11", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    const body2 = (await recRes2.json()) as any;
    expect(body2.items.length).toBe(3);

    const arch2 = body2.items.find((i: any) => i.employeeId === "emp_arch");
    const civil2 = body2.items.find((i: any) => i.employeeId === "emp_civil");
    expect(arch2.id).toBe(arch1.id);
    expect(arch2.netPayablePaise).toBe(3400000); // Manual adjustment preserved!
    expect(civil2.id).toBe(civil1.id);
    expect(civil2.status).toBe("APPROVED"); // Approved status preserved!

    const entryCount = env.DB.raw
      .prepare("SELECT COUNT(*) AS c FROM payroll_entries WHERE year = 2026 AND month = 11")
      .get() as any;
    expect(entryCount.c).toBe(2);

    // 3. Future month (e.g. 2028-05) must NOT automatically create payroll entries
    const futureRes = await app.request("http://localhost/api/payroll/records?year=2028&month=5", {
      method: "GET",
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken },
    }, env);
    expect(futureRes.status).toBe(200);
    const futureBody = (await futureRes.json()) as any;
    expect(futureBody.isFuturePeriod).toBe(true);
    expect(futureBody.calculatedEmployeesCount).toBe(0);
    expect(futureBody.items.every((i: any) => i.hasPayrollRecord === false && i.status === "FUTURE_PERIOD")).toBe(true);

    const futureEntryCount = env.DB.raw
      .prepare("SELECT COUNT(*) AS c FROM payroll_entries WHERE year = 2028 AND month = 5")
      .get() as any;
    expect(futureEntryCount.c).toBe(0);
  });
});

describe("Effective-dated payroll configuration", () => {
  const salary = {
    employeeId: "emp_version",
    monthlyGrossPaise: 4000000,
    basicSalaryPaise: 2000000,
    hraPaise: 1000000,
    otherAllowancesPaise: 1000000,
    effectiveDate: "2026-02-01",
    pfMode: "NOT_APPLICABLE",
    esiMode: "NOT_APPLICABLE",
  };
  const configPath = "/employees/emp_version/config";

  async function setup() {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    seedEmployee(env, salary.employeeId, "usr_version", "EMP-VERSION", "Salary Revision", 3000000);
    const request = (path: string, method = "GET", body?: unknown) => app.request(`http://localhost/api/payroll${path}`, {
      method,
      headers: { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, env);
    return { env, request };
  }

  it("rejects invalid effective dates, salary component totals and deductions before persisting a revision", async () => {
    const { env, request } = await setup();
    const invalid = [
      [{ effectiveDate: "2026-02-28" }, "INVALID_EFFECTIVE_DATE"],
      [{ effectiveDate: "2026-13-01" }, "INVALID_EFFECTIVE_DATE"],
      [{ hraPaise: 1000001 }, "INVALID_SALARY_BREAKDOWN"],
      [{ hraPaise: 999999 }, "INVALID_SALARY_BREAKDOWN"],
      [{ fixedPfPaise: 100 }, "INVALID_SALARY_DEDUCTIONS"],
      [{ esiMode: "FIXED" }, "INVALID_SALARY_DEDUCTIONS"],
      [{ salaryAdvanceRecoveryPaise: 3000000, otherDeductionsPaise: 1000001 }, "INVALID_SALARY_DEDUCTIONS"],
      [{ employeeId: "other-employee" }, "EMPLOYEE_MISMATCH"],
    ] as const;
    for (const [override, code] of invalid) {
      const response = await request(configPath, "POST", { ...salary, ...override });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ error: { code } });
    }
    expect((await request("/settings", "PUT", { effectiveFrom: "2026-02-01", ptRulesJson: "{}" })).status).toBe(422);
    expect((await request("/settings", "PUT", { effectiveFrom: "2026-02-02" })).status).toBe(422);
    expect(env.DB.raw.prepare("SELECT * FROM employee_payroll_config_history").all()).toEqual([]);
    expect(env.DB.raw.prepare("SELECT salary_paise FROM employees WHERE id = ?").get(salary.employeeId)).toMatchObject({ salary_paise: 3000000 });
  });

  it("resolves legacy, historical and future versions, snapshots drafts, and protects finalized entries", async () => {
    const { env, request } = await setup();
    seedHistoricalAttendance(env, salary.employeeId, 2026, 1);
    seedHistoricalAttendance(env, salary.employeeId, 2026, 2);
    // Simulate a version superseded under the pre-8A settings API and a legacy mid-month effective date.
    env.DB.raw.exec(`INSERT INTO payroll_settings (id, effective_from, payroll_divisor_mode, is_active)
      VALUES ('legacy', '2026-01-15', 'FIXED_30', 0)`);
    expect((await request(configPath, "POST", salary)).status).toBe(200);
    expect((await request("/settings", "PUT", { effectiveFrom: "2026-02-01", payrollDivisorMode: "FIXED_26" })).status).toBe(200);
    const past = await request("/records?year=2026&month=1");
    expect(past.status).toBe(200);
    const pastEntry = env.DB.raw.prepare("SELECT * FROM payroll_entries WHERE employee_id = ? AND year = 2026 AND month = 1").get(salary.employeeId) as any;
    expect(pastEntry.monthly_gross_paise).toBe(3000000);
    expect(JSON.parse(pastEntry.calculation_snapshot_json)).toMatchObject({
      configSnapshot: { versionId: null, basicSalaryPaise: 1500000, hraPaise: 750000 },
      settingsSnapshot: { versionId: "legacy", payrollDivisorMode: "FIXED_30" },
    });

    const calculate = (year: number, month: number) => request("/calculation/calculate", "POST", { year, month, employeeId: salary.employeeId });
    const readEntry = (year: number, month: number) => env.DB.raw.prepare(
      "SELECT * FROM payroll_entries WHERE employee_id = ? AND year = ? AND month = ?",
    ).get(salary.employeeId, year, month) as any;
    expect((await calculate(2026, 2)).status).toBe(200);
    const february = readEntry(2026, 2);
    const original = JSON.parse(february.calculation_snapshot_json);
    expect(original).toMatchObject({
      configSnapshot: { effectiveDate: "2026-02-01", monthlyGrossPaise: 4000000 },
      settingsSnapshot: { effectiveFrom: "2026-02-01", payrollDivisorMode: "FIXED_26" },
    });
    expect(typeof original.configSnapshot.versionId).toBe("string");
    expect(typeof original.settingsSnapshot.versionId).toBe("string");
    expect((await request(`/entries/${february.id}/approve`, "POST")).status).toBe(200);
    const finalized = readEntry(2026, 2);

    const laterSalary = {
      ...salary, monthlyGrossPaise: 5000000, otherAllowancesPaise: 2000000,
      effectiveDate: "2099-03-01", pfMode: "FIXED", fixedPfPaise: 120000,
      esiMode: "FIXED", fixedEsiPaise: 40000, ptApplicable: true,
      salaryAdvanceRecoveryPaise: 70000, otherDeductionsPaise: 10000,
    };
    expect((await request(configPath, "POST", laterSalary)).status).toBe(200);
    expect((await request("/settings", "PUT", { effectiveFrom: "2099-03-01", customDivisor: 28 })).status).toBe(200);

    const feb = await request(`${configPath}?year=2026&month=2`);
    expect(await feb.json()).toMatchObject({ config: { monthlyGrossPaise: 4000000, versionId: original.configSnapshot.versionId } });
    const future = await request("/employees?year=2099&month=3");
    expect(await future.json()).toMatchObject({ items: [expect.objectContaining(laterSalary)] });
    const futureSettings = await request("/settings?year=2099&month=3");
    expect(await futureSettings.json()).toMatchObject({ settings: { customDivisor: 28 } });
    expect(env.DB.raw.prepare("SELECT salary_paise FROM employees WHERE id = ?").get(salary.employeeId)).toMatchObject({ salary_paise: 4000000 });

    expect((await calculate(2026, 2)).status).toBe(400);
    expect((await request("/records?year=2026&month=2")).status).toBe(200);
    expect(readEntry(2026, 2)).toEqual(finalized);
    const slip = await request(`/entries/${finalized.id}/payslip`);
    expect(await slip.json()).toMatchObject({ payslip: { summary: { status: "APPROVED", netPayablePaise: finalized.net_payable_paise } } });
  });

  it("enforces the payroll module and Business plan when saving salary", async () => {
    const { env, request } = await setup();
    const { sha256 } = await import("../lib/crypto");
    const { PLAN_TOKENS } = await import("../services/plan-validator.service");
    const token = "version-test-session";
    const tokenHash = await sha256(`${token}:${env.SESSION_PEPPER}`);
    env.DB.raw.prepare(`INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('salary-session', 'usr_version', ?, 'csrf-salary', CURRENT_TIMESTAMP, datetime('now', '+2 hours'))`).run(tokenHash);
    const employeeSave = () => app.request(`http://localhost/api/payroll${configPath}`, {
      method: "POST",
      headers: { Cookie: `tavattam_session=${token}`, "X-CSRF-Token": "csrf-salary", "Content-Type": "application/json" },
      body: JSON.stringify(salary),
    }, env);
    const forbidden = await employeeSave();
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ error: { code: "FORBIDDEN" } });

    env.DB.raw.exec("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES ('grant-payroll', 'usr_version', 'payroll_management')");
    expect((await employeeSave()).status).toBe(200);
    for (const plan of [PLAN_TOKENS.STANDARD, PLAN_TOKENS.BASIC]) {
      env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(plan);
      const blocked = await request(configPath, "POST", salary);
      expect(blocked.status).toBe(403);
      expect(await blocked.json()).toMatchObject({ error: { code: "PLAN_FEATURE_UNAVAILABLE" } });
    }
  });
});

describe("Phase 9B payroll approval and payment safety", () => {
  const period = { year: 2026, month: 11 };
  async function setup() {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);
    seedEmployee(env, "emp-safety", "usr-safety", "EMP-SAFETY", "Payroll Safety", 3000000);
    seedHistoricalAttendance(env, "emp-safety", 2026, 11);
    const admin = { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };
    const db = env.DB.raw;
    const request = (path: string, method = "GET", body?: object, headers: HeadersInit = admin) =>
      app.request(`http://localhost/api/payroll${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    const readEntry = () => db.prepare("SELECT * FROM payroll_entries WHERE employee_id = 'emp-safety' AND month = 11").get() as any;
    const calculate = () => request("/calculation/calculate", "POST", { ...period, employeeId: "emp-safety" });
    const approve = (entryId: string, reason = "Checked the payroll calculation") => request(`/entries/${entryId}/approve`, "POST", { reason });
    return { env, db, request, calculate, readEntry, approve };
  }

  it("excludes drafts from the unified salary balance and displays finalized pay without altering records", async () => {
    const { db, request, calculate, readEntry, approve } = await setup();
    expect((await calculate()).status).toBe(200);
    const entry = readEntry();
    const statement = "/employees/emp-safety/salary-statement?year=2026&month=11";
    const getStatement = () => request(statement);
    const denied = await request(statement, "GET", undefined, {});
    expect(denied.status).toBe(401);

    const recordedBy = (db.prepare("SELECT id FROM users WHERE email = ?").get("admin@local.test") as { id: string }).id;
    db.prepare(`INSERT INTO employee_payments
      (id, employee_id, payment_kind, amount_paise, payment_date, payment_mode, reference, recorded_by, source_account_id, idempotency_key)
      VALUES ('historical-advance', 'emp-safety', 'ADVANCE', 15000, '2026-10-29', 'CASH', 'Historic', ?, 'company-funds', 'statement-advance-historical'),
             ('period-advance', 'emp-safety', 'ADVANCE', 5000, '2026-11-03', 'CASH', 'This month', ?, 'company-funds', 'statement-advance-period')`)
      .run(recordedBy, recordedBy);

    const draft = await getStatement();
    expect(draft.status).toBe(200);
    expect(draft.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await draft.json()).toMatchObject({
      payroll: null,
      outstandingAdvancePaise: 20000,
      statement: { openingPaise: 0, advancePaidPaise: 5000, salaryPaidPaise: 0, closingPaise: 0 },
    });
    const payment = { payrollEntryId: entry.id, amountPaise: 2000, paymentDate: "2026-11-30",
      paymentMethod: "CASH", referenceNumber: "Statement partial", idempotencyKey: "salary-statement-test-1" };
    expect((await request("/payments", "POST", payment)).status).toBe(400);
    expect((await approve(entry.id)).status).toBe(200);
    expect((await request("/payments", "POST", payment)).status).toBe(200);
    expect((await request("/payments", "POST", payment)).status).toBe(200);
    const result = await getStatement();
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      payroll: { status: "PARTIALLY_PAID", paidPaise: 2000, balancePaise: entry.net_payable_paise - 2000 },
      statement: { salaryPaidPaise: 2000, closingPaise: entry.net_payable_paise - 2000,
        transactions: expect.arrayContaining([expect.objectContaining({ particulars: "Salary payment (2026-11)", paymentsPaise: 2000 })]) },
    });
    expect(db.prepare("SELECT count(*) AS total FROM payroll_payments WHERE employee_id = 'emp-safety'").get())
      .toMatchObject({ total: 1 });
    expect(db.prepare("SELECT count(*) AS total FROM employee_payments WHERE employee_id = 'emp-safety'").get())
      .toMatchObject({ total: 2 });
  });

  it("separates Business payroll permissions and keeps administrator and full-access grants", async () => {
    const { env, db, request, readEntry } = await setup();
    const { sha256 } = await import("../lib/crypto");
    const { PLAN_TOKENS } = await import("../services/plan-validator.service");
    const token = "payroll-safety-delegate-session";
    const hash = await sha256(`${token}:${env.SESSION_PEPPER}`);
    db.prepare(`INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('session-safety', 'usr-safety', ?, 'csrf-safety', CURRENT_TIMESTAMP, datetime('now', '+2 hours'))`).run(hash);
    const delegate = { Cookie: `tavattam_session=${token}`, "X-CSRF-Token": "csrf-safety", "Content-Type": "application/json" };
    const grant = (moduleId: string) => {
      db.exec("DELETE FROM user_module_permissions WHERE user_id = 'usr-safety'");
      db.prepare("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES ('grant-safety', 'usr-safety', ?)").run(moduleId);
    };
    const call = (path: string, method = "GET", body?: object) => request(path, method, body, delegate);
    grant("payroll_view");
    expect((await call("/records?year=2026&month=11")).status).toBe(200);
    const statement = await call("/employees/emp-safety/salary-statement?year=2026&month=11");
    expect(statement.status).toBe(200);
    expect(await statement.json()).toMatchObject({ payroll: null, canRecordAdvance: false });
    expect(readEntry()).toBeUndefined();
    for (const [path, method] of [
      ["/settings", "PUT"], ["/employees/emp-safety/config", "POST"], ["/drafts/generate", "POST"],
      ["/calculation/calculate", "POST"], ["/attendance", "POST"], ["/entries/no-entry/approve", "POST"],
      ["/runs/no-run/approve", "POST"], ["/entries/no-entry/net-payable", "PATCH"], ["/payments", "POST"],
    ]) {
      expect((await call(path!, method, {})).status).toBe(403);
    }
    grant("payroll_configuration");
    expect((await call("/settings", "PUT", { effectiveFrom: "2026-11-01" })).status).toBe(200);
    expect((await call("/calculation/calculate", "POST", period)).status).toBe(403);
    grant("payroll_drafts");
    expect((await call("/calculation/calculate", "POST", { ...period, employeeId: "emp-safety" })).status).toBe(200);
    const id = readEntry().id;
    expect((await call(`/entries/${id}/approve`, "POST", {})).status).toBe(403);
    expect((await call("/payments", "POST", {})).status).toBe(403);
    grant("payroll_approval");
    expect((await call(`/entries/${id}/approve`, "POST", { reason: "Checked by payroll approver" })).status).toBe(200);
    expect((await call("/payments", "POST", {})).status).toBe(403);
    expect((await call(`/entries/${id}/net-payable`, "PATCH", { netPayablePaise: 2800000, reason: "Authorized correction" })).status).toBe(200);
    grant("payroll_payment_recording");
    expect((await call(`/entries/${id}/payments`)).status).toBe(200);
    expect((await call(`/entries/${id}/net-payable`, "PATCH", {})).status).toBe(403);
    expect((await call("/payments", "POST", {
      payrollEntryId: id, amountPaise: 10, paymentDate: "2026-11-30", paymentMethod: "CASH", idempotencyKey: "delegate-payment",
    })).status).toBe(403);
    expect((await request("/payments", "POST", {
      payrollEntryId: id, amountPaise: 10, paymentDate: "2026-11-30", paymentMethod: "CASH", idempotencyKey: "admin-payment",
    })).status).toBe(200);
    db.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect((await call("/records?year=2026&month=11")).status).toBe(403);
    db.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.BUSINESS);
    grant("payroll_management");
    expect((await call("/settings", "PUT", { effectiveFrom: "2026-12-01" })).status).toBe(200);
    grant("__NONE__");
    db.exec("UPDATE users SET role = 'ADMIN' WHERE id = 'usr-safety'");
    expect((await call("/settings", "PUT", { effectiveFrom: "2026-12-01" })).status).toBe(200);
  });

  it("rejects stale Manual snapshots, audits the authorized approval, and blocks routine finalized edits", async () => {
    const { db, request, calculate, readEntry, approve } = await setup();
    expect((await calculate()).status).toBe(200);
    const draft = readEntry();
    const path = "/employees/emp-safety/config";
    expect((await request(path, "POST", {
      employeeId: "emp-safety", monthlyGrossPaise: 3200000, basicSalaryPaise: 1600000, hraPaise: 800000,
      otherAllowancesPaise: 800000, effectiveDate: "2026-11-01",
    })).status).toBe(200);
    expect(await (await approve(draft.id)).json()).toMatchObject({ error: { code: "PAYROLL_RECALCULATION_REQUIRED" } });
    expect(readEntry()).toEqual(draft);
    expect((await calculate()).status).toBe(200);
    const recalculated = readEntry();
    db.exec(`CREATE TRIGGER fail_payroll_approval BEFORE UPDATE OF status ON payroll_entries WHEN NEW.status = 'APPROVED'
      BEGIN SELECT RAISE(ABORT, 'test approval update failure'); END`);
    expect((await approve(draft.id)).status).toBe(500);
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_audit_logs WHERE action = 'APPROVED'").get()).toMatchObject({ n: 0 });
    expect(readEntry()).toEqual(recalculated);
    db.exec("DROP TRIGGER fail_payroll_approval");

    const approvals = await Promise.all([approve(draft.id), approve(draft.id)]);
    expect(approvals.map((response) => response.status)).toEqual([200, 200]);
    const finalized = readEntry();
    expect(finalized).toMatchObject({ status: "APPROVED", calculation_snapshot_json: recalculated.calculation_snapshot_json });
    const audit = db.prepare("SELECT * FROM payroll_audit_logs WHERE action = 'APPROVED' AND entity_id = ?").all(draft.id) as any[];
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_id: expect.any(String), created_at: expect.any(String) });
    expect(JSON.parse(audit[0].details_json)).toMatchObject({
      reason: "Checked the payroll calculation", amountPaise: finalized.net_payable_paise, approvedAt: expect.any(String),
    });
    expect((await calculate()).status).toBe(400);
    expect(await (await request("/attendance", "POST", { ...period, employeeId: "emp-safety", presentDays: 30 })).json())
      .toMatchObject({ error: { code: "ATTENDANCE_LOCKED" } });
    expect(readEntry()).toEqual(finalized);
  });

  it("replays payment requests, serializes concurrent debits, and records full and partial payments", async () => {
    const { db, request, calculate, readEntry, approve } = await setup();
    expect((await calculate()).status).toBe(200);
    const draft = readEntry();
    const payload = { payrollEntryId: draft.id, amountPaise: 1000000, paymentDate: "2026-11-30",
      paymentMethod: "BANK_TRANSFER", referenceNumber: "PAY-1", notes: "First installment", idempotencyKey: "request-safety-one" };
    const pay = (override = {}) => request("/payments", "POST", { ...payload, ...override });
    expect(await (await pay()).json()).toMatchObject({ error: { code: "APPROVAL_REQUIRED" } });
    expect((await approve(draft.id)).status).toBe(200);
    const originalBalance = readEntry().balance_paise;
    for (const override of [{ amountPaise: 0 }, { amountPaise: -1 }, { amountPaise: 1.2 }, { amountPaise: 2 ** 53 },
      { paymentDate: "2026-02-30" }]) expect((await pay(override)).status).toBe(422);
    const partials = await Promise.all([pay(), pay(), pay()]);
    expect(partials.map((response) => response.status)).toEqual([200, 200, 200]);
    const results = await Promise.all(partials.map(async (response) => await response.json() as any));
    expect(new Set(results.map(({ paymentId }) => paymentId)).size).toBe(1);
    expect(results.filter(({ replayed }) => !replayed)).toHaveLength(1);
    const partial = results[0];
    expect(partial).toMatchObject({ status: "PARTIALLY_PAID", paidAmountPaise: 1000000, balancePaise: originalBalance - 1000000 });
    expect((await pay({ amountPaise: 100 })).status).toBe(409);
    expect(await (await pay({ idempotencyKey: "other-request-with-same-ref", referenceNumber: "pay-1" })).json())
      .toMatchObject({ error: { code: "DUPLICATE_PAYMENT_REFERENCE" } });

    const amountPaise = partial.balancePaise - 100;
    const competing = await Promise.all([
      pay({ amountPaise, idempotencyKey: "competing-payment-one", referenceNumber: "PAY-2" }),
      pay({ amountPaise, idempotencyKey: "competing-payment-two", referenceNumber: "PAY-3" }),
    ]);
    expect(competing.map((response) => response.status).sort()).toEqual([200, 400]);
    expect(readEntry().balance_paise).toBe(100);
    expect(await (await pay({ amountPaise: 100, idempotencyKey: "last-installment", referenceNumber: "PAY-4" })).json())
      .toMatchObject({ status: "PAID", balancePaise: 0, paidAmountPaise: originalBalance });
    expect(await (await pay()).json()).toMatchObject({ ...partial, replayed: true });
    expect(await (await pay({ amountPaise: 1, idempotencyKey: "no-more-balance", referenceNumber: "" })).json())
      .toMatchObject({ error: { code: "NO_OUTSTANDING_BALANCE" } });
    expect(db.prepare("SELECT COUNT(*) AS count, SUM(amount_paise) AS amount FROM payroll_payments").get())
      .toMatchObject({ count: 3, amount: originalBalance });
    expect(db.prepare("SELECT status, total_paid_paise FROM payroll_runs").get()).toMatchObject({ status: "PAID", total_paid_paise: originalBalance });
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_audit_logs WHERE action = 'PAYMENT_RECORDED'").get()).toMatchObject({ n: 3 });
    const audit = db.prepare("SELECT actor_id, details_json FROM payroll_audit_logs WHERE entity_id = ?").get(partial.paymentId) as any;
    expect(audit.actor_id).toEqual(expect.any(String));
    expect(JSON.parse(audit.details_json)).toMatchObject({ amountPaise: 1000000, reason: "First installment", recordedAt: expect.any(String) });
    const history = await request(`/entries/${draft.id}/payments`);
    expect((await history.json() as any).items).toHaveLength(3);
  });

  it("rolls back payment, entry, and run writes if auditing fails and accepts a safe retry", async () => {
    const { db, request, calculate, readEntry, approve } = await setup();
    expect((await calculate()).status).toBe(200);
    const id = readEntry().id;
    expect((await approve(id)).status).toBe(200);
    const entryBefore = readEntry();
    const runBefore = db.prepare("SELECT * FROM payroll_runs").get();
    db.exec(`CREATE TRIGGER fail_payroll_audit BEFORE INSERT ON payroll_audit_logs WHEN NEW.action = 'PAYMENT_RECORDED'
      BEGIN SELECT RAISE(ABORT, 'test payment audit failure'); END`);
    const pay = () => request("/payments", "POST", { payrollEntryId: id, amountPaise: 2500, paymentDate: "2026-11-30",
      paymentMethod: "CASH", idempotencyKey: "failure-recovery-payment" });
    expect((await pay()).status).toBe(500);
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_payments").get()).toMatchObject({ n: 0 });
    expect(db.prepare("SELECT * FROM payroll_runs").get()).toEqual(runBefore);
    expect(readEntry()).toEqual(entryBefore);
    db.exec("DROP TRIGGER fail_payroll_audit");
    expect(await (await pay()).json()).toMatchObject({ paidAmountPaise: 2500, replayed: false });
    expect(await (await pay()).json()).toMatchObject({ paidAmountPaise: 2500, replayed: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_payments").get()).toMatchObject({ n: 1 });
    expect(readEntry()).toMatchObject({ status: "PARTIALLY_PAID", balance_paise: entryBefore.balance_paise - 2500 });
    const legacyPay = () => request("/payments", "POST", { payrollEntryId: id, amountPaise: 500, paymentDate: "2026-11-30",
      paymentMethod: "CASH", notes: "Legacy client" });
    const legacy = await (await legacyPay()).json() as { paymentId: string };
    expect(await (await legacyPay()).json()).toMatchObject({ paymentId: legacy.paymentId, replayed: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM payroll_payments").get()).toMatchObject({ n: 2 });

  });

  it("11B reconciles a lost payment response and fences an unrecorded request against delayed writes", async () => {
    const { db, request, calculate, readEntry, approve } = await setup();
    expect((await calculate()).status).toBe(200);
    const draft = readEntry();
    expect((await approve(draft.id)).status).toBe(200);
    const payment = { payrollEntryId: draft.id, amountPaise: 10000, paymentDate: "2026-12-01", paymentMethod: "CASH" };
    const send = (idempotencyKey: string) => request("/payments", "POST", { ...payment, idempotencyKey });
    const reconcile = (idempotencyKey: string) => request("/payments/reconcile", "POST", { payrollEntryId: draft.id, idempotencyKey });

    const original = await (await send("first-payment")).json() as any;
    expect(await (await reconcile("first-payment")).json()).toEqual({ status: "RECORDED", paymentId: original.paymentId });
    expect(await (await send("first-payment")).json()).toMatchObject({ paymentId: original.paymentId, replayed: true });
    expect(await (await reconcile("unknown-payment")).json()).toEqual({ status: "NOT_RECORDED" });
    expect(await (await reconcile("unknown-payment")).json()).toEqual({ status: "NOT_RECORDED" });
    const rejected = await send("unknown-payment");
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: { code: "PAYMENT_REQUEST_CANCELLED" } });
    expect(readEntry()).toMatchObject({ paid_amount_paise: 10000 });

    const separate = await (await send("separate-payment")).json() as any;
    expect(separate.paymentId).not.toEqual(original.paymentId);
    expect(readEntry()).toMatchObject({ paid_amount_paise: 20000, balance_paise: draft.net_payable_paise - 20000 });
    expect(db.prepare("SELECT count(*) AS count FROM payroll_payments WHERE payroll_entry_id = ?").get(draft.id)).toMatchObject({ count: 2 });
    expect(db.prepare("SELECT count(*) AS count FROM payroll_audit_logs WHERE action = 'PAYMENT_RECORDED'").get()).toMatchObject({ count: 2 });

    const [racedPayment, racedReconciliation] = await Promise.all([send("racing-payment"), reconcile("racing-payment")]);
    const outcome = await racedReconciliation.json() as { status: string; paymentId?: string };
    const recorded = outcome.status === "RECORDED";
    expect(racedPayment.status).toBe(recorded ? 200 : 409);
    expect(readEntry()).toMatchObject({ paid_amount_paise: recorded ? 30000 : 20000 });
    expect(await (await reconcile("racing-payment")).json()).toEqual(outcome);
  });

  it("keeps amounts consistent when an authorized adjustment races payment recording", async () => {
    const { db, request, calculate, readEntry, approve } = await setup();
    expect((await calculate()).status).toBe(200);
    const id = readEntry().id;
    expect((await approve(id)).status).toBe(200);
    const [pay, adjustment] = await Promise.all([
      request("/payments", "POST", { payrollEntryId: id, amountPaise: 1000000, paymentDate: "2026-11-30",
        paymentMethod: "CASH", idempotencyKey: "payment-with-adjustment" }),
      request(`/entries/${id}/net-payable`, "PATCH", { netPayablePaise: 800000, reason: "Authorized net correction" }),
    ]);
    expect([200, 400]).toContain(pay.status);
    expect([200, 400, 409]).toContain(adjustment.status);
    expect([pay.status, adjustment.status].filter((status) => status === 200)).toHaveLength(1);
    const entry = readEntry();
    const paid = db.prepare("SELECT COALESCE(SUM(amount_paise), 0) AS amount FROM payroll_payments").get() as { amount: number };
    expect(entry.paid_amount_paise).toBe(paid.amount);
    expect(entry.balance_paise).toBe(entry.net_payable_paise - paid.amount);
    expect(entry.balance_paise).toBeGreaterThanOrEqual(0);
    expect(db.prepare("SELECT total_paid_paise, total_net_paise FROM payroll_runs").get())
      .toMatchObject({ total_paid_paise: paid.amount, total_net_paise: entry.net_payable_paise });
  });

});

describe("Phase 10 finalized payslips and reports", () => {
  it("uses saved salary and department snapshots, protects employee ownership, and exports read-only filtered totals", async () => {
    const env = createTestEnv();
    const db = env.DB.raw;
    const { cookie, csrfToken } = await loginAdmin(env);
    seedEmployee(env, "salary-owner", "user-salary-owner", "EMP-OWNER", "=Original name", 3000000);
    seedHistoricalAttendance(env, "salary-owner", 2026, 10);
    seedEmployee(env, "salary-other", "user-salary-other", "EMP-OTHER", "Another Employee", 4100000);
    seedHistoricalAttendance(env, "salary-other", 2026, 11);
    db.exec(`INSERT INTO departments (id, name, code) VALUES ('old-dept', 'Original department', 'OLD'), ('new-dept', 'New department', 'NEW');
      UPDATE employees SET department_id = 'old-dept' WHERE id = 'salary-owner';
      UPDATE employees SET department_id = 'new-dept' WHERE id = 'salary-other';`);
    const admin = { Cookie: `tavattam_session=${cookie}`, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };
    const request = (path: string, method = "GET", body?: object, headers: HeadersInit = admin) =>
      app.request(`http://localhost/api${path}`, { method, headers, body: body && JSON.stringify(body) }, env);
    const entry = (employeeId: string, month: number) => db.prepare(
      "SELECT * FROM payroll_entries WHERE employee_id = ? AND year = 2026 AND month = ?",
    ).get(employeeId, month) as any;

    expect((await request("/payroll/attendance", "POST", {
      employeeId: "salary-owner", year: 2026, month: 11, presentDays: 27, paidLeaveDays: 1, unpaidLeaveDays: 1, holidayDays: 1,
    })).status).toBe(200);
    for (const [employeeId, month, finalized] of [
      ["salary-owner", 11, true], ["salary-other", 11, true], ["salary-owner", 10, false],
    ] as const) {
      expect((await request("/payroll/calculation/calculate", "POST", { employeeId, year: 2026, month })).status).toBe(200);
      if (finalized) expect((await request(`/payroll/entries/${entry(employeeId, month).id}/approve`, "POST", {})).status).toBe(200);
    }
    const november = entry("salary-owner", 11);
    const other = entry("salary-other", 11);
    const draft = entry("salary-owner", 10);
    for (let index = 1; index <= 2; index++) {
      expect((await request("/payroll/payments", "POST", {
        payrollEntryId: november.id, amountPaise: index * 50000, paymentDate: `2026-12-0${index}`,
        paymentMethod: "BANK_TRANSFER", referenceNumber: index === 1 ? '=REF,"sensitive"' : "REF2",
        notes: "Internal payment note", idempotencyKey: `phase10-test-${index}`,
      })).status).toBe(200);
    }
    expect((await request("/payroll/employees/salary-owner/config", "POST", {
      employeeId: "salary-owner", monthlyGrossPaise: 5000000, basicSalaryPaise: 2500000, hraPaise: 1250000,
      otherAllowancesPaise: 1250000, effectiveDate: "2026-11-01",
    })).status).toBe(200);
    db.exec(`UPDATE employees SET department_id = 'new-dept' WHERE id = 'salary-owner';
      UPDATE employees SET user_id = NULL WHERE id = 'salary-other';
      UPDATE payroll_entries SET calculation_snapshot_json = json_remove(calculation_snapshot_json, '$.employeeSnapshot') WHERE employee_id = 'salary-other';
      UPDATE users SET display_name = 'New employee name' WHERE id = 'user-salary-owner';`);

    const { sha256 } = await import("../lib/crypto");
    const token = "phase10-employee-session";
    const hash = await sha256(`${token}:${env.SESSION_PEPPER}`);
    db.prepare(`INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('phase10-session', 'user-salary-owner', ?, 'phase10-csrf', CURRENT_TIMESTAMP, datetime('now', '+2 hours'))`).run(hash);
    const employee = { Cookie: `tavattam_session=${token}` };
    const getOwn = (path: string) => request(`/employee/payroll${path}`, "GET", undefined, employee);
    const state = () => [
      db.prepare("SELECT * FROM payroll_runs ORDER BY id").all(),
      db.prepare("SELECT * FROM payroll_entries ORDER BY id").all(),
      db.prepare("SELECT * FROM payroll_payments ORDER BY id").all(),
      db.prepare("SELECT * FROM payroll_audit_logs ORDER BY id").all(),
    ];
    const before = state();
    const list = await getOwn("/records?year=2026&employeeId=salary-other");
    expect(list.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await list.json()).toMatchObject({ items: [{
      id: november.id, approvedSalaryPaise: november.net_payable_paise, recordedPaymentsPaise: 150000, paymentStatus: "PARTIALLY_PAID",
      outstandingPaise: november.net_payable_paise - 150000,
    }] });
    expect((await getOwn(`/records/${other.id}/payslip`)).status).toBe(404);
    expect((await getOwn(`/records/${draft.id}/payslip`)).status).toBe(404);
    expect((await request(`/payroll/entries/${draft.id}/payslip`)).status).toBe(404);
    expect((await request("/payroll/reports?format=csv", "GET", undefined, employee)).status).toBe(403);
    expect((await request(`/payroll/entries/${november.id}/payslip`, "GET", undefined, employee)).status).toBe(403);
    const owned = await (await getOwn(`/records/${november.id}/payslip`)).json();
    expect(owned).toMatchObject({ payslip: {
      employee: { name: "=Original name", department: "Original department" }, identitySource: "SNAPSHOT",
      period: { payableDays: 29, unpaidLeaveDays: 1, paidLeaveDays: 1, holidayDays: 1 },
      earnings: { basicPaise: november.basic_paise, unpaidDeductionPaise: november.unpaid_deduction_paise, monthlyGrossPaise: 3000000 },
      deductions: { employeePfPaise: november.employee_pf_paise },
      summary: { netPayablePaise: november.net_payable_paise, paidAmountPaise: 150000, paymentHistoryMatches: true },
      payments: [{ amount_paise: 50000 }, { amount_paise: 100000 }],
    } });
    expect(JSON.stringify(owned)).not.toContain("Internal payment note");
    expect(JSON.stringify(owned)).not.toContain("salary-other");
    expect(JSON.stringify(owned)).not.toContain("configSnapshot");

    const report = await (await request("/payroll/reports?year=2026&month=11")).json() as any;
    expect(report.totals).toMatchObject({
      entryCount: 2, grossPaise: 7100000, recordedPaymentsPaise: 150000,
      approvedSalaryPaise: november.net_payable_paise + other.net_payable_paise,
      outstandingPaise: november.net_payable_paise + other.net_payable_paise - 150000,
    });
    expect(report.months).toHaveLength(1);
    expect(report.departments).toHaveLength(2);
    expect(report.payments).toHaveLength(2);
    expect(report.items).toEqual(expect.arrayContaining([expect.objectContaining({
      id: other.id, employeeName: "Another Employee", identitySource: "DIRECTORY",
    })]));
    const scoped = await (await request("/payroll/reports?year=2026&month=11&employeeId=salary-owner&departmentId=old-dept&paymentStatus=PARTIALLY_PAID")).json() as any;
    expect(scoped.items).toHaveLength(1);
    expect(scoped.departments[0]).toMatchObject({ departmentId: "old-dept", department: "Original department" });
    expect(scoped.items[0]).toMatchObject({
      id: november.id, payableDays: 29, pfPaise: november.employee_pf_paise, attendanceDeductionsPaise: november.unpaid_deduction_paise,
    });
    expect((await (await request("/payroll/reports?year=2026&month=10")).json() as any).items).toEqual([]);
    expect((await (await request("/payroll/reports?year=2026&paymentStatus=PAID")).json() as any).items).toEqual([]);
    expect((await request("/payroll/reports?month=13")).status).toBe(422);
    for (const view of ["salary", "monthly", "department", "payments"]) {
      const response = await request(`/payroll/reports?year=2026&month=11&departmentId=old-dept&format=csv&view=${view}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toContain("text/csv");
      expect(response.headers.get("Content-Disposition")).toContain(`payroll-${view}-2026.csv`);
      const csv = await response.text();
      expect(csv).not.toContain("Another Employee");
      if (view === "salary") expect(csv).toContain("\"'=Original name\"");
      if (view === "payments") expect(csv).toContain("\"'=REF,\"\"sensitive\"\"\"");
    }
    expect(state()).toEqual(before);
    const { PLAN_TOKENS } = await import("../services/plan-validator.service");
    db.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect(await (await getOwn("/records")).json()).toMatchObject({ items: [{ id: november.id }] });
    expect((await getOwn(`/records/${november.id}/payslip`)).status).toBe(200);
    expect((await getOwn(`/records/${other.id}/payslip`)).status).toBe(404);
    expect((await request("/payroll/reports", "GET")).status).toBe(403);
  });
});
