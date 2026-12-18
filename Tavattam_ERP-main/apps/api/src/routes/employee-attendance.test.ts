import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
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
    "0023_project_tasks_and_daily_updates.sql",
    "0056_user_address.sql",
    "0057_user_profile_details_and_documents.sql",
    "0069_remove_internal_project_approval.sql",
    "0017_payroll_management.sql",
    "0018_manual_esi_configuration.sql",
    "0019_payroll_column_visibility_settings.sql",
    "0020_employee_attendance.sql",
    "0021_gps_employee_attendance.sql",
    "0031_employee_location_tracking.sql",
    "0033_employee_attendance_shifts_leaves.sql",
    "0056_employee_attendance_mode.sql",
    "0057_employee_attendance_sessions.sql",
    "0059_employee_overtime_automation.sql",
    "0060_employee_leave_calendar.sql",
    "0061_employee_attendance_geofencing.sql",
    "0062_employee_background_tracking.sql",
    "0063_employee_attendance_integration.sql",
    "0064_payroll_attendance_breakdown.sql",
    "0065_payroll_overtime_payment_rules.sql",
    "0037_plan_table.sql",
    "0066_automated_employee_payroll.sql",
    "0067_payroll_payment_safety.sql",
    "0068_payroll_integration_guards.sql",
    "0041_employee_payments.sql",
    "0042_employee_payment_salary_period.sql",
    "0082_standard_employee_attendance.sql",
    "0102_automated_attendance_locking.sql",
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

function seedDepartment(env: any, id: string, name: string, code: string) {
  env.DB.raw.exec(`
    INSERT INTO departments (id, name, code, is_active)
    VALUES ('${id}', '${name}', '${code}', 1);
  `);
}

function seedEmployee(
  env: any,
  employeeId: string,
  userId: string,
  code: string,
  name: string,
  salaryPaise: number,
  departmentId?: string,
  role = "EMPLOYEE",
) {
  const deptVal = departmentId ? `'${departmentId}'` : "NULL";
  env.DB.raw.exec(`
    INSERT INTO users (id, email, password_hash, role, display_name, department_id, is_active, must_change_password)
    VALUES ('${userId}', '${code.toLowerCase()}@test.com', 'dummy_hash', '${role}', '${name}', ${deptVal}, 1, 0);
  `);
  env.DB.raw.exec(`
    INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, department_id, designation, salary_paise, joining_date, employment_status)
    VALUES ('${employeeId}', '${code}', '${userId}', '${name}', '${code.toLowerCase()}@test.com', '9876543210', ${deptVal}, 'Civil Engineer', ${salaryPaise}, '2025-01-01', 'ACTIVE');
  `);
}

describe("Employee Attendance Module & Payroll Integration", () => {
  it("1. Lists active regular employees, supports department & search filters, and excludes daily-wage labours", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedDepartment(env, "dept_eng", "Engineering", "ENG");
    seedDepartment(env, "dept_acc", "Accounts", "ACC");

    seedEmployee(env, "emp_1", "usr_1", "EMP-101", "Arjun Mehta", 3000000, "dept_eng");
    seedEmployee(env, "emp_2", "usr_2", "EMP-102", "Neha Kapoor", 3600000, "dept_acc");

    // Seed daily-wage construction labourer (must be excluded from Employee Attendance)
    const adminUser = env.DB.raw.prepare("SELECT id FROM users LIMIT 1").get() as any;
    env.DB.raw.exec(`
      INSERT INTO labours (id, name, phone_number, daily_wage_paise, labour_type, created_by)
      VALUES ('lab_101', 'Suresh Mason', '9111222333', 80000, 'MASON', '${adminUser.id}');
    `);

    const res = await app.request(
      "http://localhost/api/employee-attendance?date=2026-11-02",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
        },
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.employees.some((e: any) => e.employeeCode === "EMP-101")).toBe(true);
    expect(body.employees.some((e: any) => e.employeeCode === "EMP-102")).toBe(true);
    expect(body.employees.some((e: any) => e.fullName === "Suresh Mason")).toBe(false);

    // Unmarked employees must have null attendance (not assumed absent or present)
    const emp1 = body.employees.find((e: any) => e.employeeCode === "EMP-101");
    expect(emp1.attendance).toBeNull();
    expect(body.summary.absent).toBe(0);
    expect(body.summary.unmarkedCount).toBeGreaterThanOrEqual(2);

    // Filter by department
    const deptRes = await app.request(
      "http://localhost/api/employee-attendance?date=2026-11-02&departmentId=dept_eng",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
        },
      },
      env,
    );
    const deptBody = (await deptRes.json()) as any;
    expect(deptBody.employees.length).toBe(1);
    expect(deptBody.employees[0].employeeCode).toBe("EMP-101");

    // Search by employee code / name
    const searchRes = await app.request(
      "http://localhost/api/employee-attendance?date=2026-11-02&search=Neha",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
        },
      },
      env,
    );
    const searchBody = (await searchRes.json()) as any;
    expect(searchBody.employees.length).toBe(1);
    expect(searchBody.employees[0].employeeCode).toBe("EMP-102");
  });

  it("2. Saves Full Day, Half Day, Absent, Paid Leave, Unpaid Leave, and Overtime (Save Individual & Save All), and prevents duplicate daily records", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    seedEmployee(env, "emp_a", "usr_a", "EMP-201", "Rohan Das", 3000000);
    seedEmployee(env, "emp_b", "usr_b", "EMP-202", "Pooja Iyer", 3000000);
    seedEmployee(env, "emp_c", "usr_c", "EMP-203", "Karthik Rao", 3000000);
    seedEmployee(env, "emp_d", "usr_d", "EMP-204", "Divya Menon", 3000000);
    seedEmployee(env, "emp_e", "usr_e", "EMP-205", "Sanjay Gupta", 3000000);

    // Existing Manual records remain editable after a Business upgrade.
    env.DB.raw.exec(`INSERT INTO employee_attendance_records
      (id, employee_id, attendance_date, status, check_in_mode, marked_by)
      SELECT 'legacy-' || id, id, '2026-11-03', 'UNMARKED', 'MANUAL', user_id
      FROM employees WHERE id IN ('emp_a','emp_b','emp_c','emp_d','emp_e')`);
    // Save All Attendance for 2026-11-03 with all 5 statuses + Overtime
    const saveAllRes = await app.request(
      "http://localhost/api/employee-attendance",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          date: "2026-11-03",
          entries: [
            { employeeId: "emp_a", status: "FULL_DAY", overtimeMinutes: 90, remarks: "Site inspection OT" },
            { employeeId: "emp_b", status: "HALF_DAY", overtimeMinutes: 30, remarks: "Morning session" },
            { employeeId: "emp_c", status: "ABSENT", overtimeMinutes: 0, remarks: "Uninformed absence" },
            { employeeId: "emp_d", status: "PAID_LEAVE", overtimeMinutes: 0, remarks: "Approved casual leave" },
            { employeeId: "emp_e", status: "UNPAID_LEAVE", overtimeMinutes: 0, remarks: "Loss of pay leave" },
          ],
        }),
      },
      env,
    );

    expect(saveAllRes.status).toBe(200);

    // Reject duplicate employee entries in the same request payload
    const dupPayloadRes = await app.request(
      "http://localhost/api/employee-attendance",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          date: "2026-11-03",
          entries: [
            { employeeId: "emp_a", status: "FULL_DAY", overtimeMinutes: 0 },
            { employeeId: "emp_a", status: "ABSENT", overtimeMinutes: 0 },
          ],
        }),
      },
      env,
    );
    expect(dupPayloadRes.status).toBe(400);

    // Re-saving for the same date updates in-place (1 record per employee per date, no duplicates)
    await app.request(
      "http://localhost/api/employee-attendance",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          date: "2026-11-03",
          entries: [
            { employeeId: "emp_a", status: "FULL_DAY", overtimeMinutes: 120, remarks: "Updated OT" },
          ],
        }),
      },
      env,
    );

    const countRow = env.DB.raw
      .prepare(
        "SELECT COUNT(*) as c FROM employee_attendance_records WHERE employee_id = 'emp_a' AND attendance_date = '2026-11-03'",
      )
      .get() as any;
    expect(countRow.c).toBe(1);

    // Verify historical correction endpoint & audit trail
    const attRow = env.DB.raw
      .prepare(
        "SELECT id FROM employee_attendance_records WHERE employee_id = 'emp_c' AND attendance_date = '2026-11-03'",
      )
      .get() as any;

    const patchRes = await app.request(
      `http://localhost/api/employee-attendance/${attRow.id}`,
      {
        method: "PATCH",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          status: "PAID_LEAVE",
          overtimeMinutes: 0,
          remarks: "Medical certificate submitted",
          changeReason: "Approved medical leave retroactively",
        }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);

    const histRes = await app.request(
      "http://localhost/api/employee-attendance/history?date=2026-11-03",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
        },
      },
      env,
    );
    expect(histRes.status).toBe(200);
    const histBody = (await histRes.json()) as any;
    expect(histBody.items.some((h: any) => h.employeeId === "emp_c" && h.previousStatus === "ABSENT" && h.newStatus === "PAID_LEAVE")).toBe(true);
  });

  it("3. Flows attendance to Payroll Management, calculates deductions accurately (Paid Leave, Unpaid Leave, Half Day, Absent, Overtime), and flags incomplete attendance", async () => {
    const env = createTestEnv();
    const { cookie, csrfToken } = await loginAdmin(env);

    // Monthly Gross = 30,000 INR (3,000,000 paise) in Nov 2026 (30 attendance days; Sundays are ordinary calendar days)
    // Daily salary rate = 30,000 / 30 = 1,000 INR (100,000 paise) per day
    seedEmployee(env, "emp_pay", "usr_pay", "EMP-301", "Siddharth Malhotra", 3000000);

    await app.request(
      "http://localhost/api/payroll/employees/emp_pay/config",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          employeeId: "emp_pay",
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
      },
      env,
    );

    // Step A: Mark only 10 calendar days as FULL_DAY (20 days missing/unmarked)
    const novWorkingDates: string[] = [];
    for (let d = 1; d <= 30; d++) {
      novWorkingDates.push(`2026-11-${String(d).padStart(2, "0")}`);
    }
    expect(novWorkingDates.length).toBe(30);

    // This fixture covers corrections to attendance created before dated Manual policy snapshots.
    const legacy = env.DB.raw.prepare(`INSERT INTO employee_attendance_records
      (id, employee_id, attendance_date, status, marked_by, check_in_mode) VALUES (?, 'emp_pay', ?, 'UNMARKED', 'usr_pay', 'MANUAL')`);
    for (const date of novWorkingDates) legacy.run(`legacy-${date}`, date);

    for (let i = 0; i < 10; i++) {
      await app.request(
        "http://localhost/api/employee-attendance",
        {
          method: "POST",
          headers: {
            Cookie: `tavattam_session=${cookie}`,
            "X-CSRF-Token": csrfToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            date: novWorkingDates[i],
            entries: [{ employeeId: "emp_pay", status: "FULL_DAY", overtimeMinutes: 60 }],
          }),
        },
        env,
      );
    }

    // Check Monthly Attendance Summary -> must report INCOMPLETE and NOT treat unmarked days as absent in summary
    const sumIncompleteRes = await app.request(
      "http://localhost/api/employee-attendance/summary?year=2026&month=11",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
        },
      },
      env,
    );
    const sumIncomplete = (await sumIncompleteRes.json()) as any;
    const empSumInc = sumIncomplete.items.find((i: any) => i.employeeId === "emp_pay");
    expect(empSumInc.totalScheduledWorkingDays).toBe(30);
    expect(empSumInc.weeklyOffDays).toBe(0);
    expect(empSumInc.presentDays).toBe(10);
    expect(empSumInc.absentDays).toBe(0); // Unmarked days are NOT assumed absent
    expect(empSumInc.unmarkedWorkingDays).toBe(20);
    expect(empSumInc.completionStatus).toBe("INCOMPLETE");
    expect(empSumInc.overtimeMinutes).toBe(600);

    // Calculate payroll while attendance is incomplete -> missing attendance is NOT silently treated as full attendance!
    const calcIncRes = await app.request(
      "http://localhost/api/payroll/calculation/calculate",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ year: 2026, month: 11 }),
      },
      env,
    );
    const { runId } = (await calcIncRes.json()) as any;

    const checkIncRes = await app.request(
      "http://localhost/api/payroll/calculation?year=2026&month=11",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
        },
      },
      env,
    );
    const checkIncBody = (await checkIncRes.json()) as any;
    const incEntry = checkIncBody.items.find((i: any) => i.employeeId === "emp_pay");
    expect(incEntry.attendanceCompletionStatus).toBe("INCOMPLETE");
    expect(incEntry.payableDays).toBe(10);
    expect(incEntry.earnedGrossPaise).toBe(1000000); // Unmarked Sundays receive no automatic payroll credit.

    // Attempting to approve/finalize payroll while attendance is incomplete must be rejected!
    const approveIncRes = await app.request(
      `http://localhost/api/payroll/runs/${runId}/approve`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
        },
      },
      env,
    );
    expect(approveIncRes.status).toBe(400);
    const approveIncErr = (await approveIncRes.json()) as any;
    expect(approveIncErr.error.code).toBe("ATTENDANCE_INCOMPLETE");

    // Step B: Mark the remaining 20 calendar days:
    // - 15 more FULL_DAY (total 25 FULL_DAY)
    // - 2 PAID_LEAVE (no deduction)
    // - 1 UNPAID_LEAVE (1 day deduction)
    // - 1 ABSENT (1 day deduction)
    // - 1 HALF_DAY (0.5 day deduction)
    // Total accounted days = 25 + 2 + 1 + 1 + 1 = 30 (COMPLETE!)
    // Total unpaid deduction days = 1 (unpaid leave) + 1 (absent) + 0.5 (half day) = 2.5 days -> 2,500 INR (250,000 paise)
    // Payable days = 25 (present) + 2 (paid leave) + 0.5 (half day) = 27.5 days
    // Earned Gross & Net Payable = 30,000 - 2,500 = 27,500 INR (2,750,000 paise) (Overtime does NOT auto-inflate salary!)
    const statusesForRemaining: string[] = [
      ...Array(15).fill("FULL_DAY"),
      "PAID_LEAVE",
      "PAID_LEAVE",
      "UNPAID_LEAVE",
      "ABSENT",
      "HALF_DAY",
    ];

    for (let i = 0; i < 20; i++) {
      await app.request(
        "http://localhost/api/employee-attendance",
        {
          method: "POST",
          headers: {
            Cookie: `tavattam_session=${cookie}`,
            "X-CSRF-Token": csrfToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            date: novWorkingDates[10 + i],
            entries: [
              {
                employeeId: "emp_pay",
                status: statusesForRemaining[i],
                overtimeMinutes: 0,
              },
            ],
          }),
        },
        env,
      );
    }

    // Without even calling /payroll/calculation/calculate again, verify attendance automatically flowed to the calculated payroll entry!
    const checkCompRes = await app.request(
      "http://localhost/api/payroll/calculation?year=2026&month=11",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
        },
      },
      env,
    );
    const checkCompBody = (await checkCompRes.json()) as any;
    const compEntry = checkCompBody.items.find((i: any) => i.employeeId === "emp_pay");
    expect(compEntry.attendanceCompletionStatus).toBe("COMPLETE");
    expect(compEntry.presentDays).toBe(25);
    expect(compEntry.paidLeaveDays).toBe(2);
    expect(compEntry.halfDays).toBe(1);
    expect(compEntry.unpaidLeaveDays).toBe(2); // 1 unpaid leave + 1 absent
    expect(compEntry.absentDays).toBe(1);
    expect(compEntry.payableDays).toBe(27.5);
    expect(compEntry.unpaidDeductionPaise).toBe(250000); // 2.5 days * 1,000 INR
    expect(compEntry.earnedGrossPaise).toBe(2750000); // 27,500 INR
    expect(compEntry.netPayablePaise).toBe(2750000);

    // Step C: Now approve the payroll run -> succeeds because attendance is COMPLETE!
    const approveCompRes = await app.request(
      `http://localhost/api/payroll/runs/${runId}/approve`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
        },
      },
      env,
    );
    expect(approveCompRes.status).toBe(200);

    // Step D: Approved/Paid payroll must NEVER be silently recalculated or overwritten, and attendance for that month is locked!
    const modifyLockedAttRes = await app.request(
      "http://localhost/api/employee-attendance",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${cookie}`,
          "X-CSRF-Token": csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          date: novWorkingDates[0],
          entries: [{ employeeId: "emp_pay", status: "ABSENT", overtimeMinutes: 0 }],
        }),
      },
      env,
    );
    expect(modifyLockedAttRes.status).toBe(400);
    const lockedErr = (await modifyLockedAttRes.json()) as any;
    expect(lockedErr.error.code).toBe("ATTENDANCE_LOCKED");
  });

  it("4. Enforces role permissions: rejects regular employees and clients, and scopes supervisors to assigned project employees only", async () => {
    const env = createTestEnv();
    await loginAdmin(env);

    // Seed regular employee, client, and supervisor
    seedEmployee(env, "emp_reg", "usr_reg", "EMP-401", "Regular Staff", 2500000, undefined, "EMPLOYEE");
    seedEmployee(env, "emp_other", "usr_other", "EMP-402", "Unassigned Staff", 2500000, undefined, "EMPLOYEE");
    seedEmployee(env, "emp_sup", "usr_sup", "EMP-403", "Site Supervisor", 3500000, undefined, "SITE_SUPERVISOR");

    const { sha256 } = await import("../lib/crypto");

    // 1. Regular EMPLOYEE session -> 403 Forbidden
    const empToken = "emp-session-token";
    const empTokenHash = await sha256(`${empToken}:${env.SESSION_PEPPER}`);
    env.DB.raw.exec(`
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('sess_emp_401', 'usr_reg', '${empTokenHash}', 'csrf-emp', CURRENT_TIMESTAMP, datetime('now', '+2 hours'));
    `);

    const empRes = await app.request(
      "http://localhost/api/employee-attendance?date=2026-11-02",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${empToken}`,
          "X-CSRF-Token": "csrf-emp",
        },
      },
      env,
    );
    expect(empRes.status).toBe(403);

    // 2. Supervisor without project assignments -> sees 0 employees and cannot mark unassigned employees
    const supToken = "sup-session-token";
    const supTokenHash = await sha256(`${supToken}:${env.SESSION_PEPPER}`);
    env.DB.raw.exec(`
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('sess_sup_403', 'usr_sup', '${supTokenHash}', 'csrf-sup', CURRENT_TIMESTAMP, datetime('now', '+2 hours'));
    `);

    const supEmptyRes = await app.request(
      "http://localhost/api/employee-attendance?date=2026-11-02",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${supToken}`,
          "X-CSRF-Token": "csrf-sup",
        },
      },
      env,
    );
    expect(supEmptyRes.status).toBe(200);
    const supEmptyBody = (await supEmptyRes.json()) as any;
    expect(supEmptyBody.employees.length).toBe(0);

    // Attempting to mark attendance for unassigned employee -> 403 Forbidden
    const supForbiddenPost = await app.request(
      "http://localhost/api/employee-attendance",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${supToken}`,
          "X-CSRF-Token": "csrf-sup",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          date: "2026-11-02",
          entries: [{ employeeId: "emp_other", status: "FULL_DAY" }],
        }),
      },
      env,
    );
    expect(supForbiddenPost.status).toBe(403);

    // 3. Assign supervisor and emp_reg to the same active project -> supervisor can now view and mark emp_reg, but still NOT emp_other
    const adminUser = env.DB.raw.prepare("SELECT id FROM users LIMIT 1").get() as any;
    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('proj_sup_1', 'PRJ-SUP-1', 'Tower A', 'RESIDENTIAL', 'Chennai', 50000000, 'ACTIVE', '${adminUser.id}');
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea_sup', 'proj_sup_1', 'emp_sup', 'SITE_SUPERVISOR', '${adminUser.id}');
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea_reg', 'proj_sup_1', 'emp_reg', 'EMPLOYEE', '${adminUser.id}');
    `);

    const supScopedRes = await app.request(
      "http://localhost/api/employee-attendance?date=2026-11-02",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${supToken}`,
          "X-CSRF-Token": "csrf-sup",
        },
      },
      env,
    );
    expect(supScopedRes.status).toBe(200);
    const supScopedBody = (await supScopedRes.json()) as any;
    expect(supScopedBody.employees.some((e: any) => e.id === "emp_reg")).toBe(true);
    expect(supScopedBody.employees.some((e: any) => e.id === "emp_other")).toBe(false);

    const supAllowedPost = await app.request(
      "http://localhost/api/employee-attendance",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${supToken}`,
          "X-CSRF-Token": "csrf-sup",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          date: "2026-11-02",
          entries: [{ employeeId: "emp_reg", status: "FULL_DAY", overtimeMinutes: 30 }],
        }),
      },
      env,
    );
    expect(supAllowedPost.status).toBe(422);
    expect(await supAllowedPost.json()).toMatchObject({ error: { code: "AUTOMATED_STATUS_CALCULATED" } });
    expect(env.DB.raw.prepare("SELECT id FROM employee_attendance_records WHERE employee_id = 'emp_reg' AND attendance_date = '2026-11-02'").get())
      .toBeUndefined();
  });

  it("5. Verifies GPS self-attendance for project-assigned employees (within 50m allowed, outside 50m blocked, company office allowed, multiple projects, and missing project GPS blocked)", async () => {
    const env = createTestEnv();
    const { cookie: adminCookie, csrfToken: adminCsrf } = await loginAdmin(env);
    const { sha256 } = await import("../lib/crypto");

    // Seed employees
    seedEmployee(env, "emp_gps_proj", "usr_gps_proj", "EMP-501", "Vikram Site", 3000000, undefined, "EMPLOYEE");
    seedEmployee(env, "emp_gps_multi", "usr_gps_multi", "EMP-502", "Meera Multi", 3000000, undefined, "EMPLOYEE");
    seedEmployee(env, "emp_gps_noconf", "usr_gps_noconf", "EMP-503", "Arjun NoConfig", 3000000, undefined, "EMPLOYEE");
    seedEmployee(env, "emp_gps_dual", "usr_gps_dual", "EMP-504", "Ravi Dual", 3000000, undefined, "EMPLOYEE");

    const createSession = async (userId: string, token: string, csrf: string) => {
      const hash = await sha256(`${token}:${env.SESSION_PEPPER}`);
      env.DB.raw.exec(`
        INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
        VALUES ('sess_${userId}', '${userId}', '${hash}', '${csrf}', CURRENT_TIMESTAMP, datetime('now', '+2 hours'));
      `);
    };

    await createSession("usr_gps_proj", "tok-proj", "csrf-proj");
    await createSession("usr_gps_multi", "tok-multi", "csrf-multi");
    await createSession("usr_gps_noconf", "tok-noconf", "csrf-noconf");
    await createSession("usr_gps_dual", "tok-dual", "csrf-dual");

    // Trigger table & column initialization
    await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${adminCookie}`,
          "X-CSRF-Token": adminCsrf,
        },
      },
      env,
    );

    const adminUser = env.DB.raw.prepare("SELECT id FROM users LIMIT 1").get() as any;

    // Project 1: Chennai Marina Site (13.050000, 80.282400)
    // Project 2: Guindy Site (13.006700, 80.220600)
    // Project 3: Unrelated Tambaram Site (12.924900, 80.100000)
    // Project 4: Missing GPS coordinates (NULL, NULL)
    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, project_type, address, site_latitude, site_longitude, agreed_value_paise, status, created_by)
      VALUES
        ('proj_gps_1', 'PRJ-GPS-1', 'Marina Residency', 'RESIDENTIAL', 'Marina Beach Rd, Chennai', 13.050000, 80.282400, 50000000, 'ACTIVE', '${adminUser.id}'),
        ('proj_gps_2', 'PRJ-GPS-2', 'Guindy Tech Park', 'COMMERCIAL', 'Guindy, Chennai', 13.006700, 80.220600, 80000000, 'ACTIVE', '${adminUser.id}'),
        ('proj_gps_3', 'PRJ-GPS-3', 'Tambaram Villa', 'RESIDENTIAL', 'Tambaram, Chennai', 12.924900, 80.100000, 35000000, 'ACTIVE', '${adminUser.id}'),
        ('proj_gps_4', 'PRJ-GPS-4', 'Unconfigured Tower', 'RESIDENTIAL', 'OMR, Chennai', NULL, NULL, 40000000, 'ACTIVE', '${adminUser.id}');

      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES
        ('pea_g1', 'proj_gps_1', 'emp_gps_proj', 'EMPLOYEE', '${adminUser.id}'),
        ('pea_g2a', 'proj_gps_1', 'emp_gps_multi', 'EMPLOYEE', '${adminUser.id}'),
        ('pea_g2b', 'proj_gps_2', 'emp_gps_multi', 'EMPLOYEE', '${adminUser.id}'),
        ('pea_g4', 'proj_gps_4', 'emp_gps_noconf', 'EMPLOYEE', '${adminUser.id}'),
        ('pea_g5', 'proj_gps_1', 'emp_gps_dual', 'EMPLOYEE', '${adminUser.id}');
    `);

    // Case D: Employee assigned to project with missing GPS coordinates and no office GPS -> blocked (422 LOCATION_NOT_CONFIGURED)
    const noConfRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-noconf",
          "X-CSRF-Token": "csrf-noconf",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.050000,
          longitude: 80.282400,
          accuracy: 15,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(noConfRes.status).toBe(422);
    const noConfBody = (await noConfRes.json()) as any;
    expect(noConfBody.error.code).toBe("LOCATION_NOT_CONFIGURED");
    expect(noConfBody.error.message).toBe(
      "Attendance location not configured. Contact administrator.",
    );

    // Boundary Test 1: ~70 meters away from Marina Residency (13.050000, 80.282400) -> +0.00063 deg lat ≈ 70m -> BLOCKED (>50m limit)
    const outside70Res = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-proj",
          "X-CSRF-Token": "csrf-proj",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.050630,
          longitude: 80.282400,
          accuracy: 12,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(outside70Res.status).toBe(200);
    const outside70Body = (await outside70Res.json()) as any;
    expect(outside70Body.verified).toBe(false);
    expect(outside70Body.distanceMeters).toBeGreaterThan(50);

    // Boundary Test 2: ~30 meters away from Marina Residency (+0.00027 deg lat ≈ 30m) -> ALLOWED (<=50m limit)
    const within30Res = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-proj",
          "X-CSRF-Token": "csrf-proj",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.050270,
          longitude: 80.282400,
          accuracy: 10,
          observedAt: Date.now(),
          remarks: "Arrived at Marina site",
        }),
      },
      env,
    );
    expect(within30Res.status).toBe(200);
    const within30Body = (await within30Res.json()) as any;
    expect(within30Body.verified).toBe(true);
    expect(within30Body.authorizedLocationType).toBe("PROJECT");
    expect(within30Body.authorizedProjectId).toBe("proj_gps_1");
    expect(within30Body.authorizedLocationName).toBe("Marina Residency");
    expect(within30Body.distanceMeters).toBeLessThanOrEqual(50);
    expect(within30Body.alreadyMarkedToday).toBe(false);

    expect(env.DB.raw.prepare("SELECT id FROM employee_attendance_records WHERE employee_id = 'emp_gps_proj'").get())
      .toBeUndefined();

    // Case C: Employee with multiple active project assignments (Marina & Guindy)
    // 1) At unrelated project 3 (Tambaram: 12.9249, 80.1000) -> BLOCKED
    const unrelatedProjRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-multi",
          "X-CSRF-Token": "csrf-multi",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 12.924900,
          longitude: 80.100000,
          accuracy: 15,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(unrelatedProjRes.status).toBe(200);
    expect(await unrelatedProjRes.json()).toMatchObject({ verified: false });

    // 2) Within ~30m of second assigned project (Guindy: 13.006700 + 0.00027 deg ≈ 30m, 80.220600) -> ALLOWED and records proj_gps_2
    const multiAllowedRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-multi",
          "X-CSRF-Token": "csrf-multi",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.006970,
          longitude: 80.220600,
          accuracy: 12,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(multiAllowedRes.status).toBe(200);
    const multiAllowedBody = (await multiAllowedRes.json()) as any;
    expect(multiAllowedBody.authorizedProjectId).toBe("proj_gps_2");
    expect(multiAllowedBody.authorizedLocationName).toBe("Guindy Tech Park");
    expect(multiAllowedBody.distanceMeters).toBeLessThanOrEqual(50);

    // Case E: Dual-location support - Project-assigned employee can also mark attendance at Company Office
    // Admin sets office GPS coordinates
    await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "PUT",
        headers: {
          Cookie: `tavattam_session=${adminCookie}`,
          "X-CSRF-Token": adminCsrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          officeName: "Tavattam Head Office",
          officeAddress: "Anna Salai, Chennai",
          latitude: 13.082680,
          longitude: 80.270718,
          radiusMeters: 50,
        }),
      },
      env,
    );

    // Employee emp_gps_dual is assigned to Marina project, but is physically at Head Office (~15m away)
    const dualOfficeRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-dual",
          "X-CSRF-Token": "csrf-dual",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.082800,
          longitude: 80.270718,
          accuracy: 10,
          observedAt: Date.now(),
          remarks: "Working from Head Office today",
        }),
      },
      env,
    );
    expect(dualOfficeRes.status).toBe(200);
    const dualOfficeBody = (await dualOfficeRes.json()) as any;
    expect(dualOfficeBody.authorizedLocationType).toBe("OFFICE");
    expect(dualOfficeBody.authorizedLocationName).toBe("Tavattam Head Office");
    expect(dualOfficeBody.distanceMeters).toBeLessThanOrEqual(50);
  });

  it("6. Verifies GPS self-attendance for unassigned office employees, security validations (spoofing, stale coords, low accuracy, inactive user), without writing attendance", async () => {
    const env = createTestEnv();
    const { cookie: adminCookie, csrfToken: adminCsrf } = await loginAdmin(env);
    const { sha256 } = await import("../lib/crypto");

    seedEmployee(env, "emp_office", "usr_office", "EMP-601", "Ananya Office", 3000000, undefined, "EMPLOYEE");
    seedEmployee(env, "emp_inactive", "usr_inactive", "EMP-602", "Inactive Emp", 3000000, undefined, "EMPLOYEE");

    // Mark emp_inactive as INACTIVE
    env.DB.raw.exec(`UPDATE employees SET employment_status = 'INACTIVE' WHERE id = 'emp_inactive'`);

    const createSession = async (userId: string, token: string, csrf: string) => {
      const hash = await sha256(`${token}:${env.SESSION_PEPPER}`);
      env.DB.raw.exec(`
        INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
        VALUES ('sess_${userId}', '${userId}', '${hash}', '${csrf}', CURRENT_TIMESTAMP, datetime('now', '+2 hours'));
      `);
    };

    await createSession("usr_office", "tok-office", "csrf-office");
    await createSession("usr_inactive", "tok-inactive", "csrf-inactive");

    // 1. Before Office GPS is configured -> Unassigned employee is blocked (422 LOCATION_NOT_CONFIGURED)
    const missingOfficeRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-office",
          "X-CSRF-Token": "csrf-office",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.082680,
          longitude: 80.270718,
          accuracy: 10,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(missingOfficeRes.status).toBe(422);
    const missingOfficeBody = (await missingOfficeRes.json()) as any;
    expect(missingOfficeBody.error.message).toBe(
      "Attendance location not configured. Contact administrator.",
    );

    // 2. Non-admin cannot modify office GPS location (403 FORBIDDEN)
    const empPutOfficeRes = await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "PUT",
        headers: {
          Cookie: "tavattam_session=tok-office",
          "X-CSRF-Token": "csrf-office",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          officeName: "Fake Office",
          officeAddress: "Somewhere",
          latitude: 13.082680,
          longitude: 80.270718,
        }),
      },
      env,
    );
    expect(empPutOfficeRes.status).toBe(403);

    // 3. Admin configures Office Attendance Location (13.082680, 80.270718)
    const adminPutOfficeRes = await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "PUT",
        headers: {
          Cookie: `tavattam_session=${adminCookie}`,
          "X-CSRF-Token": adminCsrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          officeName: "Tavattam Head Office",
          officeAddress: "Anna Salai, Chennai",
          latitude: 13.082680,
          longitude: 80.270718,
          radiusMeters: 50,
        }),
      },
      env,
    );
    expect(adminPutOfficeRes.status).toBe(200);

    // 4. Security check: Employee trying to spoof another employeeId -> 403 FORBIDDEN
    const spoofRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-office",
          "X-CSRF-Token": "csrf-office",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          employeeId: "emp_inactive",
          latitude: 13.082680,
          longitude: 80.270718,
          accuracy: 10,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(spoofRes.status).toBe(403);

    // 5. Security check: Stale GPS reading (3 minutes old) -> 400 STALE_GPS_READING
    const staleRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-office",
          "X-CSRF-Token": "csrf-office",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.082680,
          longitude: 80.270718,
          accuracy: 10,
          observedAt: Date.now() - 180_000,
        }),
      },
      env,
    );
    expect(staleRes.status).toBe(400);
    expect(((await staleRes.json()) as any).error.code).toBe("STALE_GPS_READING");

    // 6. Security check: Insufficient GPS accuracy (60m > 50m max) -> 422 INSUFFICIENT_GPS_ACCURACY
    const lowAccRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-office",
          "X-CSRF-Token": "csrf-office",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.082680,
          longitude: 80.270718,
          accuracy: 60,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(lowAccRes.status).toBe(422);
    expect(((await lowAccRes.json()) as any).error.code).toBe("INSUFFICIENT_GPS_ACCURACY");

    // 7. Security check: Inactive employee -> 403 ACCOUNT_INACTIVE
    const inactiveRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-inactive",
          "X-CSRF-Token": "csrf-inactive",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.082680,
          longitude: 80.270718,
          accuracy: 10,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(inactiveRes.status).toBe(403);
    expect(((await inactiveRes.json()) as any).error.code).toBe("ACCOUNT_INACTIVE");

    // 8. Unassigned employee ~800 meters from Office (+0.0072 deg lat ≈ 800m) -> BLOCKED (403 OUTSIDE_AUTHORIZED_LOCATION)
    const officeOutside800 = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-office",
          "X-CSRF-Token": "csrf-office",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.089880,
          longitude: 80.270718,
          accuracy: 15,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(officeOutside800.status).toBe(200);
    expect(await officeOutside800.json()).toMatchObject({ verified: false });

    // 9. Unassigned employee ~30 meters from Office (+0.00027 deg lat ≈ 30m) -> verified without marking attendance
    const officeWithin30 = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: {
          Cookie: "tavattam_session=tok-office",
          "X-CSRF-Token": "csrf-office",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          latitude: 13.082950,
          longitude: 80.270718,
          accuracy: 12,
          observedAt: Date.now(),
          remarks: "Checked in at Head Office",
        }),
      },
      env,
    );
    expect(officeWithin30.status).toBe(200);
    const officeWithinBody = (await officeWithin30.json()) as any;
    expect(officeWithinBody.authorizedLocationType).toBe("OFFICE");
    expect(officeWithinBody.authorizedLocationName).toBe("Tavattam Head Office");
    expect(officeWithinBody.verified).toBe(true);
    expect(officeWithinBody.distanceMeters).toBeLessThanOrEqual(50);
    expect(env.DB.raw.prepare("SELECT id FROM payroll_attendance WHERE employee_id = 'emp_office'").get())
      .toBeUndefined();

    // 10. GET /api/employee-attendance/me returns today's attendance and only the employee's own history
    const meRes = await app.request(
      "http://localhost/api/employee-attendance/me",
      {
        method: "GET",
        headers: {
          Cookie: "tavattam_session=tok-office",
          "X-CSRF-Token": "csrf-office",
        },
      },
      env,
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as any;
    expect(meBody.hasEmployeeProfile).toBe(true);
    expect(meBody.todayAttendance).toBeNull();
    expect(meBody.history.every((h: any) => h.employeeId === "emp_office")).toBe(true);
  });

  it("7. Saves project site GPS via Edit Project PATCH, reloads it, keeps other fields, and uses it for self-attendance", async () => {
    const env = createTestEnv();
    const { cookie: adminCookie, csrfToken: adminCsrf } = await loginAdmin(env);
    const { sha256 } = await import("../lib/crypto");
    const adminHeaders = {
      Cookie: `tavattam_session=${adminCookie}`,
      "X-CSRF-Token": adminCsrf,
      "Content-Type": "application/json",
    };

    seedEmployee(env, "emp_gps_edit", "usr_gps_edit", "EMP-701", "Kavin Edit", 3000000, undefined, "EMPLOYEE");
    const hash = await sha256(`tok-edit:${env.SESSION_PEPPER}`);
    env.DB.raw.exec(`
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('sess_usr_gps_edit', 'usr_gps_edit', '${hash}', 'csrf-edit', CURRENT_TIMESTAMP, datetime('now', '+2 hours'));
    `);
    // Trigger GPS column initialization
    await app.request("http://localhost/api/employee-attendance/office-location", { method: "GET", headers: adminHeaders }, env);

    const adminUser = env.DB.raw.prepare("SELECT id FROM users LIMIT 1").get() as any;
    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, project_type, address, site_latitude, site_longitude, agreed_value_paise, status, created_by)
      VALUES ('proj_gps_edit', 'PRJ-GPS-E', 'Velachery Heights', 'RESIDENTIAL', 'Velachery Main Rd, Chennai', NULL, NULL, 45000000, 'ACTIVE', '${adminUser.id}');
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea_edit', 'proj_gps_edit', 'emp_gps_edit', 'EMPLOYEE', '${adminUser.id}');
    `);

    // Coordinates as populated by "Use Current Location" (toFixed(6) strings -> Number in payload)
    const patchRes = await app.request(
      "http://localhost/api/projects/proj_gps_edit",
      {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ siteLatitude: Number("12.981234"), siteLongitude: Number("80.218765") }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);

    const getRes = await app.request("http://localhost/api/projects/proj_gps_edit", { method: "GET", headers: adminHeaders }, env);
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as any;
    expect(getBody.project.site_latitude).toBeCloseTo(12.981234, 6);
    expect(getBody.project.site_longitude).toBeCloseTo(80.218765, 6);
    // Other project fields are untouched
    expect(getBody.project.name).toBe("Velachery Heights");
    expect(getBody.project.address).toBe("Velachery Main Rd, Chennai");
    expect(getBody.project.agreed_value_paise).toBe(45000000);
    expect(getBody.project.status).toBe("ACTIVE");

    // Invalid coordinates are rejected by the existing API validation
    const badRes = await app.request(
      "http://localhost/api/projects/proj_gps_edit",
      { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ siteLatitude: 95, siteLongitude: 80.2 }) },
      env,
    );
    expect(badRes.status).toBeGreaterThanOrEqual(400);

    // Assigned employee ~1km from the saved site is blocked; ~22m away is allowed (50m geofence)
    const farRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: { Cookie: "tavattam_session=tok-edit", "X-CSRF-Token": "csrf-edit", "Content-Type": "application/json" },
        body: JSON.stringify({ latitude: 12.990000, longitude: 80.218765, accuracy: 10, observedAt: Date.now() }),
      },
      env,
    );
    expect(farRes.status).toBe(200);
    expect(await farRes.json()).toMatchObject({ verified: false });

    const nearRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: { Cookie: "tavattam_session=tok-edit", "X-CSRF-Token": "csrf-edit", "Content-Type": "application/json" },
        body: JSON.stringify({ latitude: 12.981434, longitude: 80.218765, accuracy: 10, observedAt: Date.now() }),
      },
      env,
    );
    expect(nearRes.status).toBe(200);
    const nearBody = (await nearRes.json()) as any;
    expect(nearBody.distanceMeters).toBeLessThanOrEqual(50);
  });

  it("correctly resolves Client Name, Attendance Location, GPS status, and supports 0.5X/1X Overtime Multipliers in employee attendance and payroll", async () => {
    const env = createTestEnv();
    const { cookie: adminCookie, csrfToken: adminCsrf } = await loginAdmin(env);

    const adminHeaders = {
      Cookie: `tavattam_session=${adminCookie}`,
      "X-CSRF-Token": adminCsrf,
      "Content-Type": "application/json",
    };

    const adminUser = env.DB.raw.prepare("SELECT id FROM users WHERE email = 'admin@local.test'").get() as any;

    // Trigger table & column initialization
    await app.request(
      "http://localhost/api/employee-attendance/office-location",
      { method: "GET", headers: adminHeaders },
      env,
    );

    // Admin configures Office GPS location
    const putOfficeRes = await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          officeName: "Tavattam Head Office",
          officeAddress: "Anna Salai, Chennai",
          latitude: 13.0827,
          longitude: 80.2707,
          radiusMeters: 500,
        }),
      },
      env,
    );
    expect(putOfficeRes.status).toBe(200);

    // Create client & project
    env.DB.raw.exec(`
      INSERT INTO clients (id, client_code, full_name, email, contact_number)
      VALUES ('client_ot', 'CLI-OT-1', 'Sundaram Developers', 'sundaram@client.test', '9840123456');
      INSERT INTO projects (id, project_code, name, project_type, address, site_latitude, site_longitude, agreed_value_paise, status, created_by)
      VALUES ('proj_ot', 'PRJ-OT-1', 'Sundaram Tower', 'COMMERCIAL', 'Mount Rd, Chennai', 13.0500, 80.2500, 50000000, 'ACTIVE', '${adminUser.id}');
      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES ('proj_ot', 'client_ot', 1);
    `);

    // Employee 1 (assigned to project)
    seedEmployee(env, "emp_prj", "usr_prj", "EMP-PRJ-01", "Ravi Kumar", 3000000, undefined, "EMPLOYEE");
    env.DB.raw.exec(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea_ot', 'proj_ot', 'emp_prj', 'ENGINEER', '${adminUser.id}');
    `);

    // Employee 2 (office employee with legacy GPS attendance)
    seedEmployee(env, "emp_off", "usr_off", "EMP-OFF-01", "Priya Sundar", 2500000, undefined, "EMPLOYEE");
    const { getKolkataTodayIso } = await import("@tavattam/shared");
    const today = getKolkataTodayIso();

    // Include a legacy GPS record to verify that existing history remains readable.
    env.DB.raw.prepare(
      `INSERT INTO employee_attendance_records (
        id, employee_id, attendance_date, status, marked_by, attendance_source,
        verification_status, authorized_location_type, authorized_location_name, distance_meters
      ) VALUES ('legacy-office-gps', 'emp_off', ?, 'FULL_DAY', 'usr_off', 'SELF_GPS',
        'VERIFIED', 'OFFICE', 'Tavattam Head Office', 5)`,
    ).run(today);

    env.DB.raw.prepare(`INSERT INTO employee_attendance_records
      (id, employee_id, attendance_date, status, marked_by, check_in_mode)
      VALUES ('legacy-project-attendance', 'emp_prj', ?, 'UNMARKED', 'usr_prj', 'MANUAL')`).run(today);

    // 2. Admin records attendance for Employee 1 with 0.5X Overtime (HALF_DAY)
    const adminRecordRes = await app.request(
      "http://localhost/api/employee-attendance",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: today,
          entries: [
            {
              employeeId: "emp_prj",
              status: "FULL_DAY",
              overtimeMultiplier: "HALF_DAY",
              remarks: "Extended concrete pour",
            },
          ],
        }),
      },
      env,
    );
    expect(adminRecordRes.status).toBe(200);

    // 3. Fetch employee attendance list as admin
    const listRes = await app.request(
      `http://localhost/api/employee-attendance?date=${today}`,
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as any;
    expect(listBody.employees).toBeDefined();

    const empPrjItem = listBody.employees.find((i: any) => i.id === "emp_prj");
    expect(empPrjItem).toBeDefined();
    expect(empPrjItem.clientName).toBe("Sundaram Developers");
    expect(empPrjItem.attendanceLocation).toBe("Sundaram Tower");
    expect(empPrjItem.isGpsVerified).toBe(false);
    expect(empPrjItem.attendance.overtimeMultiplier).toBe("HALF_DAY");

    const empOffItem = listBody.employees.find((i: any) => i.id === "emp_off");
    expect(empOffItem).toBeDefined();
    expect(empOffItem.clientName).toBe("N/A — Office");
    expect(empOffItem.attendanceLocation).toBe("Office");
    expect(empOffItem.isGpsVerified).toBe(true);
    expect(empOffItem.distanceMeters).toBeGreaterThan(0);

    // 4. Verify payroll attendance sync has overtimeDays = 0.5
    const [yearStr, monthStr] = today.split("-");
    const yearNum = parseInt(yearStr || "2026", 10);
    const monthNum = parseInt(monthStr || "11", 10);
    const payrollAtt = env.DB.raw.prepare(
      "SELECT * FROM payroll_attendance WHERE employee_id = ? AND year = ? AND month = ?",
    ).get("emp_prj", yearNum, monthNum) as any;
    expect(payrollAtt).toBeDefined();
    expect(payrollAtt.overtime_days).toBe(0.5);

    // 5. Admin corrects attendance to 1X Overtime (FULL_DAY)
    const patchRes = await app.request(
      `http://localhost/api/employee-attendance/${empPrjItem.attendance.id}`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "FULL_DAY",
          overtimeMultiplier: "FULL_DAY",
          remarks: "Full night shift completed",
          changeReason: "Approved overnight site work",
        }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);

    // Audit history check
    const history = env.DB.raw.prepare(
      "SELECT * FROM employee_attendance_history WHERE attendance_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    ).get(empPrjItem.attendance.id) as any;
    expect(history).toBeDefined();
    expect(history.previous_overtime_multiplier).toBe("HALF_DAY");
    expect(history.new_overtime_multiplier).toBe("FULL_DAY");

    // Payroll attendance should now have overtimeDays = 1.0
    const updatedPayrollAtt = env.DB.raw.prepare(
      "SELECT * FROM payroll_attendance WHERE employee_id = ? AND year = ? AND month = ?",
    ).get("emp_prj", yearNum, monthNum) as any;
    expect(updatedPayrollAtt.overtime_days).toBe(1.0);
  });

  it("Employee Dashboard Attendance Button: status check, GPS validation, duplicate prevention, and Asia/Kolkata timezone support", async () => {
    const env = createTestEnv();
    const { cookie: adminCookie, csrfToken: adminCsrf } = await loginAdmin(env);
    const { sha256 } = await import("../lib/crypto");
    const { getKolkataTodayIso } = await import("@tavattam/shared");

    const adminHeaders = {
      Cookie: `tavattam_session=${adminCookie}`,
      "X-CSRF-Token": adminCsrf,
      "Content-Type": "application/json",
    };

    // Initialize office location settings (13.0827, 80.2707)
    await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          officeName: "Tavattam Head Office",
          officeAddress: "Anna Salai, Chennai",
          latitude: 13.0827,
          longitude: 80.2707,
          radiusMeters: 500,
        }),
      },
      env,
    );

    // Create Project Site with coordinates (13.0500, 80.2500)
    const adminUser = env.DB.raw.prepare("SELECT id FROM users WHERE email = 'admin@local.test'").get() as any;
    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, project_type, address, site_latitude, site_longitude, agreed_value_paise, status, created_by)
      VALUES ('proj_dash_btn', 'PRJ-DB-01', 'Harrington Enclave', 'RESIDENTIAL', 'Harrington Rd, Chennai', 13.0500, 80.2500, 40000000, 'ACTIVE', '${adminUser.id}');
    `);

    // Create Employee assigned to the project
    seedEmployee(env, "emp_dash_1", "usr_dash_1", "EMP-DB-01", "Kavitha Site", 3500000, undefined, "SITE_ENGINEER");
    env.DB.raw.exec(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea_db_1', 'proj_dash_btn', 'emp_dash_1', 'ENGINEER', '${adminUser.id}');
    `);

    // Create session for the employee
    const token = "tok-dash-emp";
    const csrf = "csrf-dash-emp";
    const hash = await sha256(`${token}:${env.SESSION_PEPPER}`);
    env.DB.raw.exec(`
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('sess_dash_emp', 'usr_dash_1', '${hash}', '${csrf}', CURRENT_TIMESTAMP, datetime('now', '+2 hours'));
    `);

    const empHeaders = {
      Cookie: `tavattam_session=${token}`,
      "X-CSRF-Token": csrf,
      "Content-Type": "application/json",
    };

    // 1. Initial Dashboard Status Check: Attendance is NOT marked today
    const initialCheckRes = await app.request(
      "http://localhost/api/employee-attendance/me",
      { method: "GET", headers: empHeaders },
      env,
    );
    expect(initialCheckRes.status).toBe(200);
    const initialCheck = (await initialCheckRes.json()) as any;

    expect(initialCheck.hasEmployeeProfile).toBe(true);
    expect(initialCheck.today).toBe(getKolkataTodayIso());
    expect(initialCheck.todayAttendance).toBeNull(); // Pending state: "Not Marked"
    expect(initialCheck.locationConfig.locations.length).toBeGreaterThan(0);
    expect(
      initialCheck.locationConfig.locations.some(
        (l: any) => l.name === "Harrington Enclave",
      ),
    ).toBe(true);

    // 2. Employee attempts to mark attendance outside 500m radius (~1100m away at 13.0600, 80.2500)
    const farRes = await app.request(
      "http://localhost/api/employee-attendance/self",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 13.0600,
          longitude: 80.2500,
          accuracy: 10,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(farRes.status).toBe(403);
    const farBody = (await farRes.json()) as any;
    expect(farBody.error.code).toBe("OUTSIDE_WORKPLACE");

    // Re-check status after failed attempt: Still Not Marked
    const stillNotMarkedRes = await app.request(
      "http://localhost/api/employee-attendance/me",
      { method: "GET", headers: empHeaders },
      env,
    );
    const stillNotMarked = (await stillNotMarkedRes.json()) as any;
    expect(stillNotMarked.todayAttendance).toBeNull();

    // 3. Employee marks attendance within authorized 50m geofence (~22m away at 13.05020, 80.2500)
    const nearRes = await app.request(
      "http://localhost/api/employee-attendance/self",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 13.05020,
          longitude: 80.2500,
          accuracy: 10,
          observedAt: Date.now(),
          remarks: "Morning concrete footing inspection",
        }),
      },
      env,
    );
    expect(nearRes.status).toBe(200);
    const nearBody = (await nearRes.json()) as any;
    expect(nearBody.attendance.status).toBe("ON_WORKING");
    expect(nearBody.attendance.distanceMeters).toBeLessThanOrEqual(50);

    // 4. Dashboard Status Check: Successfully marked
    const markedCheckRes = await app.request(
      "http://localhost/api/employee-attendance/me",
      { method: "GET", headers: empHeaders },
      env,
    );
    expect(markedCheckRes.status).toBe(200);
    const markedCheck = (await markedCheckRes.json()) as any;

    expect(markedCheck.todayAttendance).toBeDefined();
    expect(markedCheck.todayAttendance.status).toBe("ON_WORKING");
    expect(markedCheck.todayAttendance.authorizedLocationName).toBe("Harrington Enclave");
    expect(markedCheck.todayAttendance.attendanceSource).toBe("EMPLOYEE_PORTAL");
    expect(markedCheck.todayAttendance.distanceMeters).toBeLessThanOrEqual(50);

    // 5. Duplicate check-in returns the active punch
    const duplicateRes = await app.request(
      "http://localhost/api/employee-attendance/self",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 13.05020,
          longitude: 80.2500,
          accuracy: 10,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(duplicateRes.status).toBe(200);
    const dupBody = (await duplicateRes.json()) as any;
    expect(dupBody.alreadyActive).toBe(true);
    expect(dupBody.record.id).toBe(nearBody.attendance.id);
  });

  it("13. Allows admin to configure GPS attendance radius and dynamically applies it to office and project sites", async () => {
    const { sha256 } = await import("../lib/crypto");
    const env = createTestEnv();
    const { cookie: adminCookie, csrfToken: adminCsrf } = await loginAdmin(env);
    const adminHeaders = {
      Cookie: `tavattam_session=${adminCookie}`,
      "X-CSRF-Token": adminCsrf,
      "Content-Type": "application/json",
    };

    // 1. Initial settings check: default radius is 50m
    const getSettingsRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(getSettingsRes.status).toBe(200);
    const getSettingsBody = (await getSettingsRes.json()) as any;
    expect(getSettingsBody.radiusMeters).toBe(50);

    // 2. Setup employee
    seedEmployee(env, "emp_rad_1", "usr_rad_1", "EMP-RAD-01", "Ravi Radius", 3200000);
    const empToken = "tok-emp-radius";
    const empCsrf = "csrf-emp-radius";
    const empHash = await sha256(`${empToken}:${env.SESSION_PEPPER}`);
    env.DB.raw.exec(`
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('sess_rad_emp', 'usr_rad_1', '${empHash}', '${empCsrf}', CURRENT_TIMESTAMP, datetime('now', '+2 hours'));
    `);
    const empHeaders = {
      Cookie: `tavattam_session=${empToken}`,
      "X-CSRF-Token": empCsrf,
      "Content-Type": "application/json",
    };

    // Non-admin employee cannot update radius settings (must be 403 Forbidden)
    const forbiddenRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: empHeaders,
        body: JSON.stringify({ radiusMeters: 200 }),
      },
      env,
    );
    expect(forbiddenRes.status).toBe(403);

    // Configure office location at (13.0827, 80.2707)
    await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          officeName: "Tavattam HQ",
          officeAddress: "Anna Salai, Chennai",
          latitude: 13.0827,
          longitude: 80.2707,
          radiusMeters: 50,
        }),
      },
      env,
    );

    // 3. Admin updates radius to 200 meters via PUT /api/employee-attendance/settings
    const updateRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({ radiusMeters: 200 }),
      },
      env,
    );
    expect(updateRes.status).toBe(200);
    const updateBody = (await updateRes.json()) as any;
    expect(updateBody.radiusMeters).toBe(200);

    // Check GET /settings returns updated radius
    const verifySettingsRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(verifySettingsRes.status).toBe(200);
    const verifySettingsBody = (await verifySettingsRes.json()) as any;
    expect(verifySettingsBody.radiusMeters).toBe(200);

    // Employee's GET /me should dynamically return allowedRadiusMeters = 200
    const meRes = await app.request(
      "http://localhost/api/employee-attendance/me",
      { method: "GET", headers: empHeaders },
      env,
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as any;
    expect(meBody.locationConfig.allowedRadiusMeters).toBe(200);

    // Point ~120m away from office (13.0827, 80.2707)
    // 0.001 deg latitude in Chennai is ~110.8m.
    // At (13.0838, 80.2707), distance is ~122 meters.
    // Under 50m radius, this would fail. Under 200m radius, self-verify should succeed.
    const verifyGpsRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 13.0838,
          longitude: 80.2707,
          accuracy: 15,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(verifyGpsRes.status).toBe(200);
    const verifyGpsBody = (await verifyGpsRes.json()) as any;
    expect(verifyGpsBody.verified).toBe(true);
    expect(verifyGpsBody.allowedRadiusMeters).toBe(200);
    expect(verifyGpsBody.distanceMeters).toBeGreaterThan(50);
    expect(verifyGpsBody.distanceMeters).toBeLessThanOrEqual(200);

    // Point ~300m away (13.0857, 80.2707) is outside the 200m radius
    const farRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 13.0857,
          longitude: 80.2707,
          accuracy: 15,
          observedAt: Date.now(),
        }),
      },
      env,
    );
    expect(farRes.status).toBe(200);
    const farBody = (await farRes.json()) as any;
    expect(farBody).toMatchObject({ verified: false, allowedRadiusMeters: 200 });

    // Point within 200m radius marks attendance successfully
    const successRes = await app.request(
      "http://localhost/api/employee-attendance/self-verify",
      {
        method: "POST",
        headers: empHeaders,
        body: JSON.stringify({
          latitude: 13.0838,
          longitude: 80.2707,
          accuracy: 15,
          observedAt: Date.now(),
          remarks: "Attendance within 200m radius",
        }),
      },
      env,
    );
    expect(successRes.status).toBe(200);
    const successBody = (await successRes.json()) as any;
    expect(successBody.allowedRadiusMeters).toBe(200);
    expect(successBody.distanceMeters).toBeGreaterThan(50);
    expect(successBody.distanceMeters).toBeLessThanOrEqual(200);

    // 4. Admin edits Attendance Radius directly in Office Location (changes 200 to 350m)
    // First, verify invalid radius is rejected with 422
    const invalidRadiusRes = await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          officeName: "Tavattam HQ",
          officeAddress: "Anna Salai, Chennai",
          latitude: 13.0827,
          longitude: 80.2707,
          radiusMeters: -50,
        }),
      },
      env,
    );
    expect(invalidRadiusRes.status).toBe(422);

    // Save Office Location with valid 350m radius
    const saveOfficeRes = await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          officeName: "Tavattam HQ",
          officeAddress: "Anna Salai, Chennai",
          latitude: 13.0827,
          longitude: 80.2707,
          radiusMeters: 350,
        }),
      },
      env,
    );
    expect(saveOfficeRes.status).toBe(200);
    const saveOfficeBody = (await saveOfficeRes.json()) as any;
    expect(saveOfficeBody.radiusMeters).toBe(350);

    // Refresh simulation: GET /office-location returns 350 meters
    const getOfficeRes = await app.request(
      "http://localhost/api/employee-attendance/office-location",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(getOfficeRes.status).toBe(200);
    const getOfficeBody = (await getOfficeRes.json()) as any;
    expect(getOfficeBody.radiusMeters).toBe(350);

    // Shared sync: GET /settings also returns 350 meters
    const syncSettingsRes = await app.request(
      "http://localhost/api/employee-attendance/settings",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(syncSettingsRes.status).toBe(200);
    const syncSettingsBody = (await syncSettingsRes.json()) as any;
    expect(syncSettingsBody.radiusMeters).toBe(350);

    // Unauthorized employee cannot change radius via office-location (403)
    const empUnauthorizedRes = await app.request(
      "http://localhost/api/employee-attendance/office-location",
      {
        method: "PUT",
        headers: empHeaders,
        body: JSON.stringify({
          officeName: "Tavattam HQ",
          officeAddress: "Anna Salai, Chennai",
          latitude: 13.0827,
          longitude: 80.2707,
          radiusMeters: 1000,
        }),
      },
      env,
    );
    expect(empUnauthorizedRes.status).toBe(403);
  });
});
