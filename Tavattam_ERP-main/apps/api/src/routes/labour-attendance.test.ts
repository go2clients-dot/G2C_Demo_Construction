import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { hashPassword } from "../lib/crypto";
import { calculateOvertimeWage } from "./labour-attendance";
import { standardAttendanceToday } from "../services/standard-employee-salary.service";
import { PLAN_TOKENS } from "../services/plan-validator.service";

function applySalaryFixtureMigrations(db: DatabaseSync, from: string, before: string) {
  const directory = resolve("packages/database/migrations");
  for (const file of readdirSync(directory).filter(name => name.endsWith(".sql") && name >= from && name < before).sort()) {
    db.exec("BEGIN");
    try {
      db.exec(readFileSync(resolve(directory, file), "utf8"));
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw new Error(`Salary fixture migration failed: ${file}`, { cause: error });
    }
  }
}

function createMockD1(salaryFixture = false) {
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
    "0094_labour_attendance_wage_foundation.sql",
  ];
  if (salaryFixture) applySalaryFixtureMigrations(db, "0000", "0082");
  for (const file of salaryFixture ? [] : migrationFiles) {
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
          const stmt = db.prepare(this._query);
          const result = stmt.run(...this._bindings);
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
          if (stmt.columns().length > 0) {
            const returned = stmt.all(...s._bindings);
            results.push({ success: true, results: returned, meta: { changes: returned.length } });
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

function createTestEnv(salaryFixture = false) {
  const mockDb = createMockD1(salaryFixture);
  return {
    DB: mockDb as any,
    DOCUMENTS: {
      put: async () => {},
      get: async () => null,
      delete: async () => {},
    } as any,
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
  const loginRes = await requestFixtureLogin(app, env, {
        email: "admin@local.test",
        password: "Admin-Bootstrap-2026!",
      });
  const loginData = (await loginRes.json()) as any;
  const cookie = parseCookie(loginRes.headers.get("Set-Cookie"));

  await app.request(
    "http://localhost/api/auth/password",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": loginData.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: "Admin-Bootstrap-2026!",
        newPassword: "Admin-Permanent-2026!",
      }),
    },
    env,
  );

  const permRes = await requestFixtureLogin(app, env, {
        email: "admin@local.test",
        password: "Admin-Permanent-2026!",
      });
  const permCookie = parseCookie(permRes.headers.get("Set-Cookie"));
  const meRes = await app.request(
    "http://localhost/api/auth/me",
    {
      headers: {
        Cookie: `tavattam_session=${permCookie}`,
      },
    },
    env,
  );
  const meData = (await meRes.json()) as any;
  return {
    cookie: permCookie,
    csrfToken: meData.csrfToken,
    user: meData.user,
  };
}

it.each(["legacy", "common wallet"])("settles Standard salary externally with the %s feature configuration", async (mode) => {
  const env = { ...createTestEnv(true), COMPANY_WALLET_CUTOVER_ENABLED: mode === "common wallet" ? "true" : "" };
  env.DB.raw.prepare('INSERT INTO "Plan" (plan_token) VALUES (?)').run(PLAN_TOKENS.STANDARD);
  const admin = await loginAdmin(env);
  env.DB.raw.exec(`
    INSERT INTO projects (id, project_code, name, project_type, address, status, created_by, agreed_value_paise)
      VALUES ('salary-project', 'SALARY-PROJECT', 'Salary Project', 'RESIDENTIAL', 'Chennai', 'ACTIVE', '${admin.user.id}', 10000000);
    INSERT INTO employees (id, employee_code, full_name, email, contact_number, designation, joining_date, salary_paise)
      VALUES ('salary-employee', 'SAL-EMP', 'Salary Employee', 'salary@example.test', '', 'Engineer', '2025-01-01', 3000000),
        ('mid-month', 'MID', 'New Employee', 'mid@example.test', '', 'Engineer', '2025-11-25', 2400000);
    INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('salary-assignment', 'salary-project', 'salary-employee', 'SITE_ENGINEER', '${admin.user.id}');
    INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise)
      VALUES ('salary-wallet', 'salary-project', 'COMPANY', 'Company', 4000000);
  `);
  env.DB.raw.prepare(`INSERT INTO employee_attendance_records (id, employee_id, attendance_date, status, marked_by)
    VALUES ('old-unpaid-leave', 'salary-employee', '2025-01-03', 'UNPAID_LEAVE', ?)`).run(admin.user.id);
  env.DB.raw.prepare(`INSERT INTO employee_payments (id, employee_id, project_id, source_account_id, amount_paise, payment_date,
    payment_mode, recorded_by, idempotency_key, salary_year, salary_month, monthly_salary_paise)
    VALUES ('legacy-payment', 'salary-employee', 'salary-project', 'salary-wallet', 200000, '2025-02-01', 'UPI',
      ?, 'legacy-pay-key', 2025, 1, 3000000)`).run(admin.user.id);
  env.DB.raw.exec(readFileSync(resolve("packages/database/migrations/0082_standard_employee_attendance.sql"), "utf8"));
  env.DB.raw.prepare(`INSERT INTO standard_employee_attendance (employee_id, attendance_date, status,
    fine_fixed_paise, fine_reason, fine_proposed_by, updated_by)
    VALUES ('salary-employee', '2025-04-01', 'FULL_DAY', 1500, 'Legacy proposed fine', ?, ?)`).run(admin.user.id, admin.user.id);
  for (const migration of ["0083_manual_employee_fine_validation.sql", "0084_manual_employee_fine_clearances.sql", "0085_manual_employee_salary_advances.sql", "0086_manual_fine_clearance_coverage.sql", "0087_manual_employee_fine_explanation.sql"]) {
    env.DB.raw.exec(readFileSync(resolve("packages/database/migrations", migration), "utf8"));
  }
  env.DB.raw.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction,
    amount_paise, reference_type, reference_id, description, created_by)
    VALUES ('legacy-employee-debit', 'salary-project', 'salary-wallet', 'EMPLOYEE_PAYMENT', 'DEBIT',
      200000, 'EMPLOYEE_PAYMENT', 'legacy-payment', 'Historical salary payment', ?)`).run(admin.user.id);
  env.DB.raw.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction,
    amount_paise, reference_type, reference_id, description, created_by)
    VALUES ('initial-project-funding', 'salary-project', 'salary-wallet', 'COMPANY_FUNDING', 'CREDIT',
      4200000, 'FIXTURE', 'initial-project-funding', 'Historical funding before salary', ?)`).run(admin.user.id);
  env.DB.raw.exec(`INSERT INTO manual_employee_fine_clearances (employee_id, attendance_date, reason, evidence_reference,
    statutory_wages_paise, other_deductions_paise, maximum_fine_paise, cleared_on, recover_by, recovered_payment_id)
    VALUES ('salary-employee', '2025-01-02', 'Historical fine', 'Historical evidence', 100000, 0, 1000,
      '2025-01-02', '2025-03-01', 'legacy-payment')`);
  env.DB.raw.exec("BEGIN");
  env.DB.raw.exec(readFileSync(resolve("packages/database/migrations", "0088_company_funded_employee_payments.sql"), "utf8"));
  env.DB.raw.exec("COMMIT");
  expect(env.DB.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(env.DB.raw.prepare("SELECT project_id, source_account_id FROM employee_payments WHERE id = 'legacy-payment'").get())
    .toMatchObject({ project_id: "salary-project", source_account_id: "salary-wallet" });
  expect(env.DB.raw.prepare("SELECT project_id, account_id, amount_paise FROM ledger_entries WHERE id = 'legacy-employee-debit'").get())
    .toMatchObject({ project_id: "salary-project", account_id: "salary-wallet", amount_paise: 200000 });
  expect(env.DB.raw.prepare("SELECT recovered_payment_id FROM manual_employee_fine_clearances WHERE attendance_date = '2025-01-02'").get())
    .toMatchObject({ recovered_payment_id: "legacy-payment" });
  const path = "/api/employee-payments";
  const attendance = "/api/standard-employee-attendance";
  const headers = { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken };
  const call = (url: string, method = "GET", body?: object, auth = headers) =>
    app.request(url, { method, headers: auth, body: body && JSON.stringify(body) }, env);
  const list = (month = 11) => call(`/api/employee-payments?salaryYear=2025&salaryMonth=${month}`);
  const save = (date: string, rows: object[]) => call(attendance, "PUT", { date, rows });
  expect((await call("/api/employee-attendance/me")).status).toBe(403);
  expect((await call("/api/employee-attendance/check-in", "POST", {})).status).toBe(403);
  expect((await call("/api/admin/attendance-configuration")).status).toBe(403);
  expect((await call("/api/payroll/settings")).status).toBe(403);
  expect(await (await list()).json()).toMatchObject({ employees: [
    { id: "mid-month", unmarkedDays: 6, earnedPaise: 0 },
    { id: "salary-employee", unmarkedDays: 30, earnedPaise: 0 },
  ] });

  expect(await (await list(1)).json()).toMatchObject({ employees: [
    {}, { legacyStandard: 1, earnedPaise: 2900000, paidPaise: 200000, pendingPaise: 2700000 },
  ], payments: [{ id: "legacy-payment" }] });
  expect(env.DB.raw.prepare("SELECT status FROM employee_attendance_records WHERE id = 'old-unpaid-leave'").get())
    .toMatchObject({ status: "UNPAID_LEAVE" });

  expect(await (await list(4)).json()).toMatchObject({ employees: [
    {}, { earnedPaise: 100000, approvedDeductionPaise: 0 },
  ] });
  expect(env.DB.raw.prepare("SELECT fine_reason, fine_validated_by FROM standard_employee_attendance WHERE attendance_date = '2025-04-01'").get())
    .toMatchObject({ fine_reason: "Legacy proposed fine", fine_validated_by: null });

  const employee = { employeeId: "salary-employee", revision: 0 };
  const statuses = ["FULL_DAY", "ABSENT", "HALF_DAY_FIRST_HALF", "HALF_DAY_SECOND_HALF", "WEEKLY_OFF", "HOLIDAY"];
  const overtime = [{ rate: 1 }, { rate: 2 }, { rate: 3 }, { rate: 4 }, { fixedPaise: 12345 }];
  for (const [index, status] of statuses.entries()) {
    const response = await save(`2025-11-0${index + 1}`, [{ ...employee, status, overtime: overtime[index] }]);
    expect(response.status, await response.clone().text()).toBe(200);
  }
  expect((await save("2025-11-09", [{ ...employee, overtime: { rate: 5 } }])).status).toBe(422);
  expect((await save("2025-11-09", [{ ...employee, fine: { rate: 2, reason: "  " } }])).status).toBe(422);
  expect((await save("2025-11-09", [{ ...employee, fine: { rate: 4, reason: "Too high" } }])).status).toBe(422);
  expect((await save("2025-11-09", [{ ...employee, fine: { fixedPaise: 0, reason: "Zero deduction" } }])).status).toBe(422);
  const bulk = await save("2025-11-25", [{ ...employee, status: "ABSENT" },
    { employeeId: "mid-month", revision: 0, status: "HALF_DAY_FIRST_HALF" }]);
  expect(bulk.status, await bulk.clone().text()).toBe(200);
  expect((await save("2025-11-24", [{ ...employee, status: "FULL_DAY" },
    { employeeId: "mid-month", revision: 0, status: "FULL_DAY" }])).status).toBe(422);
  expect(env.DB.raw.prepare("SELECT 1 FROM standard_employee_attendance WHERE attendance_date = '2025-11-24'").get()).toBeUndefined();

  const fine = { rate: 1, reason: "Documented reason" };
  async function expectRecordedOnly(response: Response) {
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({ fines: [{ employeeId: employee.employeeId, fineApplied: 0 }] });
  }
  const noClearance = await save("2025-11-01", [{ ...employee, revision: 1, fine }]);
  expect(await noClearance.clone().json()).toMatchObject({ fines: [
    { employeeId: employee.employeeId, recordedFinePaise: 50000, finePaise: 0 },
  ] });
  await expectRecordedOnly(noClearance);
  const explanationPath = attendance + "/fine-explanation";
  const explain = (explanation: string | null, revision: number) => call(explanationPath, "PATCH", {
    employeeId: employee.employeeId, date: "2025-11-01", explanation, revision,
  });
  expect((await explain("Employee response recorded.", 2)).status).toBe(200);
  expect((await explain("Stale edit", 2)).status).toBe(409);
  expect(await (await call(attendance + "/salary-employee/history?from=2025-11-01&to=2025-11-01")).json())
    .toMatchObject({ days: [{ finePaise: 0, recordedFinePaise: 50000, fineReason: fine.reason,
      fineExplanation: "Employee response recorded.", revision: 3 }] });
  expect(await (await list()).json()).toMatchObject({ employees: [{}, { approvedDeductionPaise: 0 }] });
  expect(env.DB.raw.prepare(`SELECT actor_id, json_extract(after_json, '$.explanation') AS explanation
    FROM activity_logs WHERE action_type = 'MANUAL_FINE_EXPLANATION_UPDATED'`).all())
    .toEqual([{ actor_id: admin.user.id, explanation: "Employee response recorded." }]);
  await expectRecordedOnly(await save("2025-11-01", [{ ...employee, revision: 3, fine: { rate: 2, reason: "Corrected reason" } }]));
  const removedFine = await save("2025-11-01", [{ ...employee, revision: 4, fine: null }]);
  expect(removedFine.status).toBe(200);
  expect(await removedFine.json()).toMatchObject({ fines: [{ recordedFinePaise: 0, finePaise: 0 }] });
  expect(await (await call(attendance + "/salary-employee/history?from=2025-11-01&to=2025-11-01")).json())
    .toMatchObject({ days: [{ finePaise: 0, fineRate: null, fineReason: null, fineExplanation: null }] });
  expect((await explain("No fine exists", 5)).status).toBe(409);
  expect(await (await call(attendance + "?date=2025-04-01")).json()).toMatchObject({
    employees: expect.arrayContaining([expect.objectContaining({ id: employee.employeeId, fineFixedPaise: 1500, fineApplied: 0, recordedFinePaise: 1500, finePaise: 0 })]),
  });
  expect((await save("2025-11-01", [{ ...employee, revision: 1, fine: { ...fine, reviewed: true } }])).status).toBe(422);
  // Existing validated deductions retain their historical payroll effect.
  env.DB.raw.prepare(`UPDATE standard_employee_attendance SET fine_rate = 1, fine_reason = ?,
    fine_proposed_by = ?, fine_validated_by = ?, fine_approved_at = '2025-11-03', revision = 2
    WHERE employee_id = 'salary-employee' AND attendance_date = '2025-11-01'`).run(fine.reason, admin.user.id, admin.user.id);
  expect(await (await list()).json()).toMatchObject({ employees: [{}, { approvedDeductionPaise: 50000, payablePaise: 862345 }] });
  const historyPath = attendance + "/salary-employee/history";
  const history = await call(historyPath + "?from=2025-11-01&to=2025-11-07");
  expect(history.status, await history.clone().text()).toBe(200);
  expect(await history.json()).toMatchObject({
    employee: { name: "Salary Employee", designation: "Engineer" },
    days: [
      { date: "2025-11-01", status: "FULL_DAY", overtimePaise: 50000, finePaise: 50000, revision: 2 },
      { status: "ABSENT" }, { status: "HALF_DAY_FIRST_HALF" }, { status: "HALF_DAY_SECOND_HALF" },
      { status: "WEEKLY_OFF" }, { status: "HOLIDAY" }, { date: "2025-11-07", status: null, revision: 0 },
    ],
  });
  const partial = await call(attendance + "/mid-month/history?from=2025-11-01&to=2025-11-30");
  expect((await partial.json() as { days: { date: string }[] }).days[0]?.date).toBe("2025-11-25");
  const yearly = await call(historyPath + "?from=2025-01-01&to=2025-12-31");
  expect(yearly.status).toBe(200);
  expect((await yearly.json() as { days: unknown[] }).days).toHaveLength(365);
  expect((await call(historyPath + "?from=2025-01-01&to=2026-01-02")).status).toBe(422);
  expect((await call(attendance + "/unknown/history?from=2025-11-01&to=2025-11-07")).status).toBe(404);


  for (const [month, days] of [[2, 28], [3, 31]] as const) {
    const insert = env.DB.raw.prepare(`INSERT INTO standard_employee_attendance (employee_id, attendance_date, status, updated_by)
      VALUES ('salary-employee', ?, 'WEEKLY_OFF', ?)`);
    for (let day = 1; day <= days; day++) insert.run(`2025-0${month}-${String(day).padStart(2, "0")}`, admin.user.id);
    expect(await (await list(month)).json()).toMatchObject({ employees: [{}, { earnedPaise: 3000000, unmarkedDays: 0 }] });
  }

  const today = standardAttendanceToday();
  const past = new Date(today + "T00:00:00Z");
  past.setUTCDate(1);
  past.setUTCMonth(past.getUTCMonth() - 1);
  const periodStart = past.toISOString().slice(0, 10);
  const prefix = periodStart.slice(0, 7);
  const insertDay = env.DB.raw.prepare(`INSERT INTO standard_employee_attendance (employee_id, attendance_date, status, updated_by)
    VALUES ('salary-employee', ?, 'FULL_DAY', ?)`);
  for (let day = 1; day <= 20; day++) insertDay.run(`${prefix}-${String(day).padStart(2, "0")}`, admin.user.id);
  const clearance = env.DB.raw.prepare(`INSERT INTO manual_employee_fine_clearances
    (employee_id, attendance_date, reason, evidence_reference, statutory_wages_paise, other_deductions_paise,
     maximum_fine_paise, cleared_on, recover_by)
    VALUES ('salary-employee', ?, ?, 'register-ref', 2000000, ?, 100000, ?, date(?, '+1 day'))`);
  clearance.run(periodStart, fine.reason, 0, today, today);
  clearance.run(prefix + "-02", fine.reason, 0, today, today);
  clearance.run(prefix + "-03", fine.reason, 995001, today, today);
  env.DB.raw.prepare(`INSERT INTO manual_employee_fine_clearances
    (employee_id, attendance_date, reason, evidence_reference, statutory_wages_paise, other_deductions_paise,
     maximum_fine_paise, cleared_on, recover_by)
    VALUES ('salary-employee', ?, ?, 'expired-register-ref', 2000000, 0, 10000, ?, ?)`)
    .run(prefix + "-04", fine.reason, prefix + "-04", prefix + "-05");
  const expired = await save(prefix + "-04", [{ ...employee, revision: 1, fine: { fixedPaise: 1000, reason: fine.reason } }]);
  await expectRecordedOnly(expired);
  const wrongReason = await save(periodStart, [{ ...employee, revision: 1, fine: { ...fine, reason: "Another reason" } }]);
  await expectRecordedOnly(wrongReason);
  const overLimit = await save(periodStart, [{ ...employee, revision: 2, fine: { ...fine, rate: 2 } }]);
  await expectRecordedOnly(overLimit);
  expect((await save(periodStart, [{ ...employee, revision: 3, fine }])).status).toBe(200);
  await expectRecordedOnly(await save(prefix + "-02", [{ ...employee, revision: 1, fine: { fixedPaise: 10001, reason: fine.reason } }]));
  await expectRecordedOnly(await save(prefix + "-03", [{ ...employee, revision: 1, fine: { fixedPaise: 5000, reason: fine.reason } }]));
  expect((await save(periodStart, [{ ...employee, revision: 4, fine: null }])).status).toBe(200);
  expect((await save(periodStart, [{ ...employee, revision: 5, fine: { fixedPaise: 5000, reason: fine.reason } }])).status).toBe(200);
  expect(await (await call(historyPath + `?from=${periodStart}&to=${periodStart}`)).json()).toMatchObject({
    days: [{ fineApplied: 1, finePaise: 5000, revision: 6 }],
  });
  expect(await (await call(attendance + `?date=${periodStart}`)).json()).toMatchObject({
    employees: expect.arrayContaining([expect.objectContaining({ id: employee.employeeId, fineApplied: 1, fineFixedPaise: 5000, revision: 6, recordedFinePaise: 5000, finePaise: 5000 })]),
  });
  const [fineYear, fineMonth] = prefix.split("-").map(Number);
  const finePeriod = `?salaryYear=${fineYear}&salaryMonth=${fineMonth}`;
  expect(await (await call("/api/employee-payments" + finePeriod)).json()).toMatchObject({
    employees: expect.arrayContaining([expect.objectContaining({ id: employee.employeeId, approvedDeductionPaise: 5000, pendingPaise: 1995000 })]),
  });
  const coveredDate = prefix + "-05";
  const setCoverage = env.DB.raw.prepare("UPDATE manual_employee_fine_clearances SET covered_attendance_dates = ? WHERE employee_id = ? AND attendance_date = ?");
  setCoverage.run(JSON.stringify([coveredDate]), employee.employeeId, periodStart);
  const coveredFine = { ...employee, revision: 1, fine: { fixedPaise: 2000, reason: fine.reason } };
  const unmatched = await save(prefix + "-06", [coveredFine]);
  await expectRecordedOnly(unmatched);
  setCoverage.run(JSON.stringify([coveredDate]), employee.employeeId, prefix + "-02");
  const overlapping = await save(coveredDate, [coveredFine]);
  await expectRecordedOnly(overlapping);
  setCoverage.run("[]", employee.employeeId, prefix + "-02");
  const covered = await save(coveredDate, [{ ...coveredFine, revision: 2 }]);
  expect(covered.status, await covered.clone().text()).toBe(200);
  expect(env.DB.raw.prepare("SELECT evidence_reference, coverage_source_date FROM manual_employee_fine_clearances WHERE attendance_date = ?").get(coveredDate))
    .toMatchObject({ evidence_reference: "register-ref", coverage_source_date: periodStart });
  expect(await (await call(historyPath + `?from=${coveredDate}&to=${coveredDate}`)).json()).toMatchObject({
    days: [{ fineApplied: 1, finePaise: 2000 }],
  });
  expect(await (await call("/api/employee-payments" + finePeriod)).json()).toMatchObject({
    employees: expect.arrayContaining([expect.objectContaining({ id: employee.employeeId, approvedDeductionPaise: 7000, pendingPaise: 1993000 })]),
  });
  setCoverage.run("[]", employee.employeeId, periodStart);
  expect(await (await call(historyPath + `?from=${coveredDate}&to=${coveredDate}`)).json()).toMatchObject({
    days: [{ fineApplied: 0, finePaise: 0 }],
  });
  await expectRecordedOnly(await save(coveredDate, [{ ...coveredFine, revision: 3 }]));
  setCoverage.run(JSON.stringify([coveredDate]), employee.employeeId, periodStart);
  env.DB.raw.exec(`
    INSERT INTO employees (id,employee_code,full_name,email,contact_number,designation,joining_date,salary_paise)
    VALUES ('backfill','BACKFILL','Backfill Employee','backfill@example.test','','Engineer','2025-01-01',3000001);
    INSERT INTO standard_employee_attendance (employee_id,attendance_date,status,updated_by,updated_at)
    VALUES ('backfill','2025-01-31','FULL_DAY','${admin.user.id}','2025-01-31 11:00:00');
    INSERT INTO employee_payments (id,employee_id,source_account_id,amount_paise,payment_date,payment_mode,recorded_by,
      idempotency_key,salary_year,salary_month,monthly_salary_paise,created_at)
    VALUES ('historical-fifo','backfill','company-funds',25000,'2025-02-01','UPI','${admin.user.id}',
      'historical-fifo',2025,1,3000001,'2025-02-01 10:00:00');
  `);
  const db = env.DB.raw as DatabaseSync;
  const wallet = () => db.prepare("SELECT id, available_paise, reserved_paise FROM financial_accounts ORDER BY id").all();
  const historyBefore = db.prepare("SELECT id, project_id, source_account_id, amount_paise FROM employee_payments ORDER BY id").all();
  const custodyBefore = db.prepare("SELECT id, available_paise, reserved_paise FROM financial_accounts WHERE id = 'salary-wallet'").get();
  applySalaryFixtureMigrations(db, "0089", "0115");
  expect(db.prepare("SELECT id, project_id, source_account_id, amount_paise FROM employee_payments ORDER BY id").all()).toEqual(historyBefore);
  expect(db.prepare("SELECT id, available_paise, reserved_paise FROM financial_accounts WHERE id = 'salary-wallet'").get()).toEqual(custodyBefore);
  expect(db.prepare("SELECT attendance_date, cash_paise FROM standard_salary_daily_allocations WHERE payment_id = 'historical-fifo'").all())
    .toEqual([{ attendance_date: "2025-01-31", cash_paise: 25000 }]);
  expect(db.prepare("SELECT payment_id FROM standard_salary_daily_allocations WHERE payment_id = 'legacy-payment'").all()).toEqual([]);

  db.exec(`
    UPDATE financial_accounts SET available_paise = 0 WHERE id = 'company-funds';
    INSERT INTO employees (id,employee_code,full_name,email,contact_number,designation,joining_date,salary_paise)
    VALUES ('daily','DAILY','Daily Employee','daily@example.test','','Engineer','2025-01-01',3000001),
      ('rounding','ROUND','Rounding Employee','round@example.test','','Engineer','2025-01-01',3000001);
    WITH RECURSIVE days(day) AS (VALUES('2025-02-01') UNION ALL SELECT date(day,'+1 day') FROM days WHERE day<'2025-03-31')
    INSERT INTO standard_employee_attendance (employee_id,attendance_date,status,updated_by)
    SELECT 'rounding',day,'FULL_DAY','${admin.user.id}' FROM days;
  `);
  expect(db.prepare("SELECT SUM(net_paise) AS total FROM standard_salary_daily_earnings WHERE employee_id='rounding' GROUP BY salary_month").all())
    .toEqual([{ total: 3000001 }, { total: 3000001 }]);

  const walletBefore = wallet();
  const markDaily = (date: string, status: string, revision = 0) => save(date, [{ employeeId: "daily", revision, status }]);
  const payment = (key: string, amountPaise: number) => ({
    salaryYear: 2025, salaryMonth: 2, paymentDate: today, paymentMode: "UPI",
    employeeId: "daily", idempotencyKey: key, amountPaise,
  });
  const pay = (body: object) => call(path, "POST", body);
  const advance = await pay({ ...payment("daily-advance", 5000), paymentKind: "ADVANCE" });
  expect(advance.status, await advance.clone().text()).toBe(201);
  expect((await markDaily("2025-01-31", "FULL_DAY")).status).toBe(200);
  expect((await markDaily("2025-02-01", "HALF_DAY_FIRST_HALF")).status).toBe(200);
  const request = { ...payment("daily-fifo", 115000), advanceRecoveryPaise: 5000,
    recoveryLimitPaise: 5000, recoveryReference: "Authorized advance recovery" };
  const confirmation = await call(path + "/confirmation", "POST", request);
  expect(confirmation.status, await confirmation.clone().text()).toBe(200);
  const review = await confirmation.json<{ token: string }>();
  expect(review).toMatchObject({ earnedPaise: 150000, settledPaise: 0, remainingPaise: 30000, datesToLock: ["2025-01-31", "2025-02-01"] });
  expect((await markDaily("2025-02-01", "HALF_DAY_SECOND_HALF", 1)).status).toBe(200);
  const stale = await pay({ ...request, confirmationToken: review.token });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { code: "SALARY_CONFIRMATION_CHANGED" } });

  const recoveryMissingReason = await pay({ ...request, recoveryReference: "" });
  expect(recoveryMissingReason.status).toBe(422);
  const excessAdvanceRecovery = await pay({ ...request, advanceRecoveryPaise: 5001, recoveryLimitPaise: 5001 });
  expect(excessAdvanceRecovery.status).toBe(409);

  db.exec(`CREATE TRIGGER reject_fixture_salary_expense BEFORE INSERT ON expenses
    WHEN NEW.category = 'Employee Salary' BEGIN SELECT RAISE(ABORT, 'test expense failure'); END;`);
  try {
    expect((await pay(request)).status).toBe(500);
    expect(db.prepare("SELECT id FROM employee_payments WHERE idempotency_key = ?").get(request.idempotencyKey)).toBeUndefined();
    expect(db.prepare("SELECT key FROM idempotency_records WHERE key = ?").get(request.idempotencyKey)).toBeUndefined();
    expect(db.prepare("SELECT attendance_date FROM employee_salary_frozen_days WHERE employee_id = 'daily'").all()).toEqual([]);
    expect(db.prepare("SELECT attendance_date FROM employee_salary_daily_allocations WHERE employee_id = 'daily'").all()).toEqual([]);
    expect(wallet()).toEqual(walletBefore);
  } finally {
    db.exec("DROP TRIGGER reject_fixture_salary_expense");
  }

  const posted = await pay(request);
  expect(posted.status, await posted.clone().text()).toBe(201);
  const { payment: { id: paymentId } } = await posted.json<{ payment: { id: string } }>();
  const retry = await pay(request);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ payment: { id: paymentId, replayed: true } });
  expect(db.prepare(`SELECT salary.id, salary.source_account_id, salary.advance_recovered_paise,
    expense.account_id, expense.amount_paise FROM employee_payments salary
    JOIN expenses expense ON expense.id = salary.id WHERE salary.id = ?`).all(paymentId)).toEqual([
    { id: paymentId, source_account_id: null, advance_recovered_paise: 5000, account_id: null, amount_paise: 115000 },
  ]);
  expect(db.prepare("SELECT id FROM ledger_entries WHERE reference_id = ?").all(paymentId)).toEqual([]);
  expect(db.prepare(`SELECT attendance_date, cash_paise, advance_offset_paise
    FROM employee_salary_daily_allocations WHERE payment_id=? ORDER BY attendance_date`).all(paymentId)).toEqual([
    { attendance_date: "2025-01-31", cash_paise: 95000, advance_offset_paise: 5000 },
    { attendance_date: "2025-02-01", cash_paise: 20000, advance_offset_paise: 0 },
  ]);
  const excess = await pay(payment("daily-excess", 30001));
  expect(excess.status).toBe(409);
  expect(await excess.json()).toMatchObject({ error: { code: "SALARY_BALANCE_EXCEEDED", details: { payablePaise: 30000 } } });
  expect((await markDaily("2025-01-31", "WEEKLY_OFF", 1)).status).toBe(409);
  expect((await markDaily("2025-02-01", "FULL_DAY", 2)).status).toBe(409);
  expect(() => db.exec("UPDATE standard_employee_attendance SET status='FULL_DAY' WHERE employee_id='daily' AND attendance_date='2025-02-01'"))
    .toThrow(/STANDARD_PAID_ATTENDANCE_LOCKED/);
  const statementResponse = await call(`${path}?employeeId=daily&statement=1&salaryYear=2025&salaryMonth=2`);
  expect(statementResponse.status).toBe(200);
  expect(await statementResponse.json()).toMatchObject({ statement: { transactions: expect.any(Array) } });
  expect(db.prepare("SELECT COUNT(*) AS count FROM labour_payments").get()).toEqual({ count: 0 });
  expect((await markDaily("2025-02-02", "FULL_DAY")).status).toBe(200);
  const competing = await Promise.all([pay(payment("daily-competing-a", 100000)), pay(payment("daily-competing-b", 100000))]);
  expect(competing.map(response => response.status).sort()).toEqual([201, 409]);
  expect(wallet()).toEqual(walletBefore);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

  db.prepare("UPDATE users SET role = 'EMPLOYEE' WHERE id = ?").run(admin.user.id);
  expect((await call(attendance)).status).toBe(403);
  expect((await explain("Unauthorized", 2)).status).toBe(403);
  expect((await list()).status).toBe(403);
  db.prepare("UPDATE users SET role = 'SUPER_ADMIN' WHERE id = ?").run(admin.user.id);
  db.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.BASIC);
  expect((await list()).status).toBe(403);
  expect((await call(attendance)).status).toBe(403);
});

async function loginUser(env: any, email: string, pass: string) {
  const res = await requestFixtureLogin(app, env, { email, password: pass });
  const data = (await res.json()) as any;
  return {
    cookie: parseCookie(res.headers.get("Set-Cookie")),
    csrfToken: data.csrfToken,
    user: data.user,
  };
}

describe("Phase 6: Labour Management & Project-wise Attendance", () => {
  it("enforces labour management, supervisor scoped creation, duplicate prevention, cross-project attendance rules, and daily wage calculations", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${admin.cookie}`,
      "X-CSRF-Token": admin.csrfToken,
    };

    // 1. Seed two test projects (Project A and Project B)
    const projA = { id: "proj-a-sky-tower", name: "Project A Sky Tower" };
    const projB = { id: "proj-b-palm-heights", name: "Project B Palm Heights" };

    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, created_by, status)
      VALUES
        ('${projA.id}', 'TAV-P-PROJA', '${projA.name}', 'Sky Tower Desc', 'RESIDENTIAL', 'Anna Nagar, Chennai', 500000000, '${admin.user.id}', 'ACTIVE'),
        ('${projB.id}', 'TAV-P-PROJB', '${projB.name}', 'Palm Heights Desc', 'COMMERCIAL', 'OMR, Chennai', 750000000, '${admin.user.id}', 'ACTIVE');
    `);

    // 2. Create Site Supervisor and assign to Project A only
    const supervisorId = "user-sup-kumar";
    const supervisorEmpId = "emp-sup-kumar";
    const supPassHash = await hashPassword("Supervisor-P6-2026!");
    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES ('${supervisorId}', 'supervisor.kumar@tavattam.test', '${supPassHash}', 'SITE_SUPERVISOR', 'Supervisor Kumar', 0);
      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
      VALUES ('${supervisorEmpId}', 'TAV-E-KUMAR', '${supervisorId}', 'Supervisor Kumar', 'supervisor.kumar@tavattam.test', '9123456780', 'Site Supervisor', '2026-10-01');
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea-sup-1', '${projA.id}', '${supervisorEmpId}', 'SITE_SUPERVISOR', '${admin.user.id}');
    `);

    const supSession = await loginUser(env, "supervisor.kumar@tavattam.test", "Supervisor-P6-2026!");
    const supHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${supSession.cookie}`,
      "X-CSRF-Token": supSession.csrfToken,
    };


    // -------------------------------------------------------------
    // Test 1: Admin Labour Creation with multi-project assignment
    // -------------------------------------------------------------
    const createLabourRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Ramesh Mason",
          age: 32,
          phoneNumber: "9876501234",
          labourType: "PERMANENT",
          status: "ACTIVE",
          dailyWagePaise: 80000, // ₹800
          overtimePercentage: 100,
          projectIds: [projA.id, projB.id],
        }),
      },
      env,
    );
    expect(createLabourRes.status).toBe(201);
    const labour1 = (await createLabourRes.json()) as any;
    expect(labour1.labour.name).toBe("Ramesh Mason");
    expect(labour1.labour.dailyWagePaise).toBe(80000);

    // Verify multi-project assignment for Ramesh Mason
    const labourDetailRes = await app.request(
      `http://localhost/api/labours/${labour1.labour.id}`,
      { headers: adminHeaders },
      env,
    );
    expect(labourDetailRes.status).toBe(200);
    const detailData = (await labourDetailRes.json()) as any;
    expect(detailData.labour.assignedProjects.length).toBe(2);

    // -------------------------------------------------------------
    // Test 2: Supervisor - Add Labour directly to assigned project
    // -------------------------------------------------------------
    // Supervisor attempts to add labourer to Project B (unassigned) -> Blocked 403
    const supAddForbiddenRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: supHeaders,
        body: JSON.stringify({
          name: "Suresh Carpenter",
          age: 28,
          phoneNumber: "9876505678",
          labourType: "TEMPORARY",
          status: "ACTIVE",
          dailyWagePaise: 75000, // ₹750
          overtimePercentage: 100,
          projectIds: [projB.id], // unassigned
        }),
      },
      env,
    );
    expect(supAddForbiddenRes.status).toBe(403);

    // Supervisor adds labourer to Project A (assigned project) -> Allowed 201
    const supAddSuccessRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: supHeaders,
        body: JSON.stringify({
          name: "Suresh Carpenter",
          age: 28,
          phoneNumber: "9876505678",
          labourType: "TEMPORARY",
          status: "ACTIVE",
          dailyWagePaise: 75000,
          overtimePercentage: 100,
          projectIds: [projA.id],
        }),
      },
      env,
    );
    expect(supAddSuccessRes.status).toBe(201);
    const labour2 = (await supAddSuccessRes.json()) as any;
    expect(labour2.labour.name).toBe("Suresh Carpenter");

    // Newly added labourer immediately appears in Project A's attendance list
    const projAAttendanceRes = await app.request(
      `http://localhost/api/projects/${projA.id}/attendance?date=2026-10-27`,
      { headers: supHeaders },
      env,
    );
    expect(projAAttendanceRes.status).toBe(200);
    const projAAttData = (await projAAttendanceRes.json()) as any;
    expect(projAAttData.labourers.some((l: any) => l.name === "Suresh Carpenter")).toBe(true);
    expect(projAAttData.labourers.some((l: any) => l.name === "Ramesh Mason")).toBe(true);

    // -------------------------------------------------------------
    // Test 3: Duplicate phone prevention & safe assignment workflow
    // -------------------------------------------------------------
    // Attempting to create duplicate with existing phone on same project -> 409 LABOUR_ALREADY_ASSIGNED
    const dupOnSameProjRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: supHeaders,
        body: JSON.stringify({
          name: "Suresh Duplicate",
          phoneNumber: "9876505678", // already assigned to Project A
          dailyWagePaise: 75000,
          projectIds: [projA.id],
        }),
      },
      env,
    );
    expect(dupOnSameProjRes.status).toBe(409);
    const dupSameErr = (await dupOnSameProjRes.json()) as any;
    expect(dupSameErr.error.code).toBe("LABOUR_ALREADY_ASSIGNED");

    // Attempting to add Suresh to Project B (where Suresh is not yet assigned) without confirmation -> 409 LABOUR_EXISTS_UNASSIGNED
    const dupOnOtherProjRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Suresh at Site B",
          phoneNumber: "9876505678",
          dailyWagePaise: 75000,
          projectIds: [projB.id],
        }),
      },
      env,
    );
    expect(dupOnOtherProjRes.status).toBe(409);
    const dupOtherErr = (await dupOnOtherProjRes.json()) as any;
    expect(dupOtherErr.error.code).toBe("LABOUR_EXISTS_UNASSIGNED");

    // With confirmAssignExisting: true -> safely attaches Suresh to Project B
    const confirmAssignRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Suresh Carpenter",
          phoneNumber: "9876505678",
          dailyWagePaise: 75000,
          projectIds: [projB.id],
          confirmAssignExisting: true,
        }),
      },
      env,
    );
    expect(confirmAssignRes.status).toBe(200);
    const confirmData = (await confirmAssignRes.json()) as any;
    expect(confirmData.assignedExisting).toBe(true);

    // Verify Suresh is now also in Project B
    const projBAttendanceRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance?date=2026-10-27`,
      { headers: adminHeaders },
      env,
    );
    expect(projBAttendanceRes.status).toBe(200);
    const projBAttData = (await projBAttendanceRes.json()) as any;
    expect(projBAttData.labourers.some((l: any) => l.name === "Suresh Carpenter")).toBe(true);

    // Authorized employee can edit labour details and assignments within their
    // project access without removing assignments on projects they cannot access.
    const employeeEditRes = await app.request(
      `http://localhost/api/labours/${labour1.labour.id}`,
      {
        method: "PATCH",
        headers: supHeaders,
        body: JSON.stringify({
          name: "Ramesh Senior Mason",
          dailyWagePaise: 85000,
          projectIds: [projA.id],
        }),
      },
      env,
    );
    expect(employeeEditRes.status).toBe(200);
    expect(await employeeEditRes.json()).toMatchObject({
      labour: { name: "Ramesh Senior Mason", dailyWagePaise: 85000 },
    });
    const retainedOutsideAssignment = env.DB.raw.prepare(
      "SELECT is_active FROM labour_project_assignments WHERE labour_id = ? AND project_id = ?",
    ).get(labour1.labour.id, projB.id) as { is_active: number };
    expect(retainedOutsideAssignment.is_active).toBe(1);

    const unauthorizedProjectEditRes = await app.request(
      `http://localhost/api/labours/${labour1.labour.id}`,
      {
        method: "PATCH",
        headers: supHeaders,
        body: JSON.stringify({ projectIds: [projB.id] }),
      },
      env,
    );
    expect(unauthorizedProjectEditRes.status).toBe(404);
    env.DB.raw.prepare("UPDATE labours SET daily_wage_paise = 80000 WHERE id = ?")
      .run(labour1.labour.id);

    // A distinct labourer may have the same display name. Attendance identity
    // must remain strictly ID-based across both projects.
    const sameNameLabourId = "labour-ramesh-same-name";
    env.DB.raw.exec(`
      INSERT INTO labours (
        id, name, phone_number, labour_type, status, daily_wage_paise,
        overtime_percentage, created_by
      ) VALUES (
        '${sameNameLabourId}', 'Ramesh Senior Mason', '9000000001',
        'TEMPORARY', 'ACTIVE', 80000, 100, '${admin.user.id}'
      );
      INSERT INTO labour_project_assignments (
        id, labour_id, project_id, assigned_by, is_active
      ) VALUES
        ('same-name-a', '${sameNameLabourId}', '${projA.id}', '${admin.user.id}', 1),
        ('same-name-b', '${sameNameLabourId}', '${projB.id}', '${admin.user.id}', 1);
    `);

    // -------------------------------------------------------------
    // Test 4: Cross-Project Attendance Rules for Ramesh Mason on 2026-10-27
    // Daily wage = ₹800 (80000 paise)
    // -------------------------------------------------------------

    // Case 4A: Morning at Project A (50% = ₹400) + Afternoon at Project B (50% = ₹400) -> ALLOWED
    // Record Morning at Project A
    const recordMorningARes = await app.request(
      `http://localhost/api/projects/${projA.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-27",
          entries: [
            {
              labourId: labour1.labour.id,
              session: "HALF_DAY_MORNING",
              overtimeHours: 0,
              notes: "Morning shift foundation work",
            },
          ],
        }),
      },
      env,
    );
    expect(recordMorningARes.status).toBe(200);

    // Record Afternoon at Project B for Ramesh -> ALLOWED
    const recordAfternoonBRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-27",
          entries: [
            {
              labourId: labour1.labour.id,
              session: "HALF_DAY_AFTERNOON",
              overtimeHours: 2, // 2 hours overtime at Project B
              notes: "Afternoon finishing + 2h OT",
            },
          ],
        }),
      },
      env,
    );
    expect(recordAfternoonBRes.status).toBe(200);

    // Check wages allocated to projects:
    // Project A: Morning = 50% of ₹800 = ₹400 (40000 paise)
    const checkAttARes = await app.request(
      `http://localhost/api/projects/${projA.id}/attendance?date=2026-10-27`,
      { headers: adminHeaders },
      env,
    );
    const attAData = (await checkAttARes.json()) as any;
    const rameshA = attAData.labourers.find((l: any) => l.id === labour1.labour.id);
    const sameNameA = attAData.labourers.find((l: any) => l.id === sameNameLabourId);
    expect(rameshA.attendance.session).toBe("HALF_DAY_MORNING");
    expect(rameshA.attendance.baseWagePaise).toBe(40000); // ₹400
    expect(rameshA.attendance.totalWagePaise).toBe(40000);
    expect(sameNameA.name).toBe(rameshA.name);
    expect(sameNameA.attendance).toBeNull();
    expect(sameNameA.crossProjectAttendance).toEqual([]);

    // Cross-project visibility: Ramesh shows cross-project attendance from Project B
    expect(rameshA.crossProjectAttendance.length).toBe(1);
    expect(rameshA.crossProjectAttendance[0].session).toBe("HALF_DAY_AFTERNOON");

    // Project B: Afternoon = 50% of ₹800 = ₹400 (40000 paise) + 2h OT
    // Hourly rate = 80000 / 8 = 10000 paise (₹100/hr). 2 hours = 20000 paise (₹200)
    // Total wage at Project B = 40000 + 20000 = 60000 paise (₹600)
    const checkAttBRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance?date=2026-10-27`,
      { headers: adminHeaders },
      env,
    );
    const attBData = (await checkAttBRes.json()) as any;
    const rameshB = attBData.labourers.find((l: any) => l.id === labour1.labour.id);
    const sameNameB = attBData.labourers.find((l: any) => l.id === sameNameLabourId);
    expect(rameshB.attendance.session).toBe("HALF_DAY_AFTERNOON");
    expect(rameshB.attendance.baseWagePaise).toBe(40000);
    expect(rameshB.attendance.overtimeWagePaise).toBe(20000);
    expect(rameshB.attendance.totalWagePaise).toBe(60000);
    expect(sameNameB.attendance).toBeNull();
    expect(sameNameB.crossProjectAttendance).toEqual([]);

    // Total normal base wage earned across both projects = 40000 + 40000 = 80000 paise (exact ₹800 daily wage!)
    expect(rameshA.attendance.baseWagePaise + rameshB.attendance.baseWagePaise).toBe(80000);

    // -------------------------------------------------------------
    // Test 5: Conflict Rules Testing on next date 2026-10-28
    // -------------------------------------------------------------

    // Case 5A: Full Day at Project A
    const setFullDayARes = await app.request(
      `http://localhost/api/projects/${projA.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-28",
          entries: [
            {
              labourId: labour1.labour.id,
              session: "FULL_DAY",
              overtimeHours: 0,
            },
          ],
        }),
      },
      env,
    );
    expect(setFullDayARes.status).toBe(200);

    // Case 5B: Full Day at Project A + Absent at Project B -> ALLOWED
    const setAbsentBRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-28",
          entries: [
            {
              labourId: labour1.labour.id,
              session: "ABSENT",
              overtimeHours: 0,
            },
          ],
        }),
      },
      env,
    );
    expect(setAbsentBRes.status).toBe(200);

    // Case 5C: Full Day at Project A + Half Day at Project B -> BLOCKED (409)
    const blockFullPlusHalfRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-28",
          entries: [
            {
              labourId: labour1.labour.id,
              session: "HALF_DAY_MORNING",
              overtimeHours: 0,
            },
          ],
        }),
      },
      env,
    );
    expect(blockFullPlusHalfRes.status).toBe(409);
    const blockErr1 = (await blockFullPlusHalfRes.json()) as any;
    expect(blockErr1.error.code).toBe("CROSS_PROJECT_ATTENDANCE_CONFLICT");

    // Case 5D: Full Day at Project A + Full Day at Project B -> BLOCKED (409)
    const blockDoubleFullRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-28",
          entries: [
            {
              labourId: labour1.labour.id,
              session: "FULL_DAY",
              overtimeHours: 0,
            },
          ],
        }),
      },
      env,
    );
    expect(blockDoubleFullRes.status).toBe(409);

    // Case 5E: Morning at A + Morning at B -> BLOCKED
    // Date: 2026-10-29
    await app.request(
      `http://localhost/api/projects/${projA.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-29",
          entries: [{ labourId: labour1.labour.id, session: "HALF_DAY_MORNING" }],
        }),
      },
      env,
    );

    const blockMorningDupRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-29",
          entries: [{ labourId: labour1.labour.id, session: "HALF_DAY_MORNING" }],
        }),
      },
      env,
    );
    expect(blockMorningDupRes.status).toBe(409);

    // Case 5F: Afternoon at A + Afternoon at B -> BLOCKED
    // Date: 2026-10-30
    await app.request(
      `http://localhost/api/projects/${projA.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-30",
          entries: [{ labourId: labour1.labour.id, session: "HALF_DAY_AFTERNOON" }],
        }),
      },
      env,
    );

    const blockAfternoonDupRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-30",
          entries: [{ labourId: labour1.labour.id, session: "HALF_DAY_AFTERNOON" }],
        }),
      },
      env,
    );
    expect(blockAfternoonDupRes.status).toBe(409);

    // Case 5G: Either half can be marked first, and clearing a half releases its slot immediately.
    const reverseDate = "2026-11-01";
    const secondHalfFirst = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: reverseDate,
          entries: [{ labourId: labour1.labour.id, session: "HALF_DAY_AFTERNOON" }],
        }),
      },
      env,
    );
    expect(secondHalfFirst.status).toBe(200);

    const firstHalfSecond = await app.request(
      `http://localhost/api/projects/${projA.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: reverseDate,
          entries: [{ labourId: labour1.labour.id, session: "HALF_DAY_MORNING" }],
        }),
      },
      env,
    );
    expect(firstHalfSecond.status).toBe(200);
    expect(await firstHalfSecond.json()).toMatchObject({ entries: [{ totalWagePaise: 40000 }] });

    const releaseAfternoon = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: reverseDate,
          entries: [{ labourId: labour1.labour.id, session: "UNMARKED" }],
        }),
      },
      env,
    );
    expect(releaseAfternoon.status).toBe(200);

    // With the other project released, replacing this project's current record
    // does not conflict with itself: half -> full -> second half.
    for (const session of ["FULL_DAY", "HALF_DAY_AFTERNOON"]) {
      const replaceCurrent = await app.request(
        `http://localhost/api/projects/${projA.id}/attendance`,
        {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            date: reverseDate,
            entries: [{ labourId: labour1.labour.id, session }],
          }),
        },
        env,
      );
      expect(replaceCurrent.status).toBe(200);
    }

    const occupyReleasedMorning = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: reverseDate,
          entries: [{ labourId: labour1.labour.id, session: "HALF_DAY_MORNING" }],
        }),
      },
      env,
    );
    expect(occupyReleasedMorning.status).toBe(200);
    expect(await occupyReleasedMorning.json()).toMatchObject({ entries: [{ totalWagePaise: 40000 }] });

    const regularWages = env.DB.raw.prepare(`
      SELECT SUM(base_wage_paise) AS total
      FROM project_labour_attendance
      WHERE labour_id = ? AND attendance_date = ?
    `).get(labour1.labour.id, reverseDate) as { total: number };
    expect(regularWages.total).toBe(80000);

    // -------------------------------------------------------------
    // Test 6: Attendance Correction & Audit History
    // -------------------------------------------------------------
    // Get attendance record ID from Project A on 2026-10-28
    const getAttRecordRes = await app.request(
      `http://localhost/api/projects/${projA.id}/attendance?date=2026-10-28`,
      { headers: adminHeaders },
      env,
    );
    const attRecData = (await getAttRecordRes.json()) as any;
    const rameshRecord = attRecData.labourers.find((l: any) => l.id === labour1.labour.id).attendance;
    expect(rameshRecord.session).toBe("FULL_DAY");

    // Correct attendance from FULL_DAY to HALF_DAY_MORNING with reason
    const correctRes = await app.request(
      `http://localhost/api/projects/${projA.id}/attendance/${rameshRecord.id}`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          session: "HALF_DAY_MORNING",
          overtimeHours: 1,
          changeReason: "Labourer left early at 1:30 PM due to family emergency",
        }),
      },
      env,
    );
    expect(correctRes.status).toBe(200);

    // Verify audit history is logged
    const historyRes = await app.request(
      `http://localhost/api/projects/${projA.id}/attendance/history?date=2026-10-28`,
      { headers: adminHeaders },
      env,
    );
    expect(historyRes.status).toBe(200);
    const histData = (await historyRes.json()) as any;
    expect(histData.items.length).toBeGreaterThan(0);
    const auditItem = histData.items[0];
    expect(auditItem.previousSession).toBe("FULL_DAY");
    expect(auditItem.newSession).toBe("HALF_DAY_MORNING");
    expect(auditItem.changeReason).toBe("Labourer left early at 1:30 PM due to family emergency");
    expect(auditItem.changedBy).toBe("Administrator");
  });

  it("preserves wage snapshots and hourly OT, supports fixed OT, and atomically protects split-day slots", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const headers = { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken };
    const db = env.DB.raw;
    for (const project of ["wage-a", "wage-b"]) {
      db.prepare(`INSERT INTO projects (id,project_code,name,project_type,address, status, agreed_value_paise,created_by)
        VALUES (?,?,?,'RESIDENTIAL','','ACTIVE',0,?)`).run(project,project,project,admin.user.id);
    }
    db.prepare(`INSERT INTO labours (id,name,phone_number,daily_wage_paise,overtime_percentage,created_by)
      VALUES ('odd-rate','Odd wage','9000000001',10001,150,?)`).run(admin.user.id);
    for (const project of ["wage-a", "wage-b"]) {
      db.prepare("INSERT INTO labour_project_assignments (id,labour_id,project_id,assigned_by) VALUES (?,'odd-rate',?,?)")
        .run(project,project,admin.user.id);
    }
    const call = (path: string, method: string, body: object) =>
      app.request(path, { method, headers, body: JSON.stringify(body) }, env);
    const mark = (project: string, date: string, session: string, overtime = {}) =>
      call(`/api/projects/${project}/attendance`, "POST", { date, entries: [{ labourId: "odd-rate", session, ...overtime }] });
    const date = "2026-11-15";
    const [first, second] = await Promise.all([
      mark("wage-a", date, "HALF_DAY_MORNING", { overtimeHours: 2 }),
      mark("wage-b", date, "HALF_DAY_AFTERNOON", { overtimeFixedPaise: 1234 }),
    ]);
    expect(first.status, await first.clone().text()).toBe(200);
    expect(second.status, await second.clone().text()).toBe(200);
    expect(await first.json()).toMatchObject({ entries: [{ baseWagePaise: 5001, overtimeWagePaise: 3750 }] });
    expect(await second.json()).toMatchObject({ entries: [{ baseWagePaise: 5000, overtimeWagePaise: 1234 }] });
    db.prepare("UPDATE labours SET daily_wage_paise=20001,overtime_percentage=200 WHERE id='odd-rate'").run();
    expect(await (await mark("wage-a", date, "HALF_DAY_MORNING", { notes: "Confirmed hours" })).json())
      .toMatchObject({ entries: [{ dailyWagePaiseSnapshot: 10001, overtimePercentageSnapshot: 150, overtimeWagePaise: 3750 }] });
    expect(await (await mark("wage-b", date, "HALF_DAY_AFTERNOON")).json())
      .toMatchObject({ entries: [{ overtimeFixedPaise: 1234 }] });
    const old = db.prepare("SELECT id FROM project_labour_attendance WHERE project_id='wage-b' AND attendance_date=?").get(date) as { id: string };
    expect(await (await call(`/api/projects/wage-b/attendance/${old.id}`, "PATCH", {
      session: "HALF_DAY_AFTERNOON", overtimeMultiplier: "1X", changeReason: "Verify saved wage rate",
    })).json()).toMatchObject({ correctedRecord: { baseWagePaise: 5000, overtimeWagePaise: 10001, overtimeFixedPaise: null } });
    const next = await mark("wage-a", "2026-11-16", "FULL_DAY");
    expect(await next.json()).toMatchObject({ entries: [{ baseWagePaise: 20001, dailyWagePaiseSnapshot: 20001, overtimePercentageSnapshot: 200 }] });
    expect((await mark("wage-b", "2026-11-16", "UNMARKED")).status).toBe(200);
    expect((await mark("wage-b", "2026-11-16", "ABSENT")).status).toBe(200);
    const conflict = await Promise.all([
      mark("wage-a", "2026-11-17", "HALF_DAY_MORNING"), mark("wage-b", "2026-11-17", "HALF_DAY_MORNING"),
    ]);
    expect(conflict.map(response => response.status).sort()).toEqual([200,409]);
    expect(() => db.prepare(`UPDATE project_labour_attendance SET attendance_session='FULL_DAY'
      WHERE project_id='wage-a' AND attendance_date=?`).run(date)).toThrow(/LABOUR_ATTENDANCE_SLOT_CONFLICT/);
    const duplicate = await call("/api/projects/wage-a/attendance", "POST", {
      date: "2026-11-18", entries: [{ labourId: "odd-rate", session: "FULL_DAY" }, { labourId: "odd-rate", session: "ABSENT" }],
    });
    expect(duplicate.status).toBe(422);
    expect(db.prepare("SELECT COUNT(*) AS count FROM project_labour_attendance WHERE attendance_date='2026-11-18'").get())
      .toMatchObject({ count: 0 });
  });

  it("blocks supervisors from recording attendance on unassigned projects and rejects attendance for inactive labourers", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${admin.cookie}`,
      "X-CSRF-Token": admin.csrfToken,
    };

    const projA = { id: "proj-sec-a", name: "Sec Project A" };
    const projB = { id: "proj-sec-b", name: "Sec Project B" };

    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, created_by, status)
      VALUES
        ('${projA.id}', 'TAV-P-SECA', '${projA.name}', 'Sec A', 'RESIDENTIAL', 'Chennai', 1000000, '${admin.user.id}', 'ACTIVE'),
        ('${projB.id}', 'TAV-P-SECB', '${projB.name}', 'Sec B', 'COMMERCIAL', 'Chennai', 2000000, '${admin.user.id}', 'ACTIVE');
    `);

    const supervisorId = "user-sup-sec";
    const supervisorEmpId = "emp-sup-sec";
    const supPassHash = await hashPassword("Supervisor-Sec-2026!");
    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES ('${supervisorId}', 'sup.sec@tavattam.test', '${supPassHash}', 'SITE_SUPERVISOR', 'Supervisor Sec', 0);
      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
      VALUES ('${supervisorEmpId}', 'TAV-E-SEC', '${supervisorId}', 'Supervisor Sec', 'sup.sec@tavattam.test', '9123450000', 'Site Supervisor', '2026-10-01');
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea-sup-sec', '${projA.id}', '${supervisorEmpId}', 'SITE_SUPERVISOR', '${admin.user.id}');
    `);

    const supSession = await loginUser(env, "sup.sec@tavattam.test", "Supervisor-Sec-2026!");
    const supHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${supSession.cookie}`,
      "X-CSRF-Token": supSession.csrfToken,
    };

    // Supervisor attempts to view attendance of Project B -> 404 PROJECT_NOT_FOUND (scoped access denied)
    const viewUnassignedRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance?date=2026-10-27`,
      { headers: supHeaders },
      env,
    );
    expect(viewUnassignedRes.status).toBe(404);

    // Supervisor attempts to post attendance for Project B -> 404 PROJECT_NOT_FOUND
    const postUnassignedRes = await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: supHeaders,
        body: JSON.stringify({
          date: "2026-10-27",
          entries: [{ labourId: "non-existent", session: "FULL_DAY" }],
        }),
      },
      env,
    );
    expect(postUnassignedRes.status).toBe(404);

    // Create an inactive labourer on Project A
    const labourRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Inactive Worker",
          phoneNumber: "9876000001",
          labourType: "TEMPORARY",
          status: "INACTIVE",
          dailyWagePaise: 60000,
          projectIds: [projA.id],
        }),
      },
      env,
    );
    expect(labourRes.status).toBe(201);
    const inactiveLabour = (await labourRes.json()) as any;

    // Recording attendance for inactive labourer -> 400 INACTIVE_LABOUR
    const recordInactiveRes = await app.request(
      `http://localhost/api/projects/${projA.id}/attendance`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: "2026-10-27",
          entries: [{ labourId: inactiveLabour.labour.id, session: "FULL_DAY" }],
        }),
      },
      env,
    );
    expect(recordInactiveRes.status).toBe(400);
    const inactiveErr = (await recordInactiveRes.json()) as any;
    expect(inactiveErr.error.code).toBe("INACTIVE_LABOUR");

    const assignInactiveRes = await app.request(
      `http://localhost/api/labours/${inactiveLabour.labour.id}/assign-project`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ projectId: projB.id }),
      },
      env,
    );
    expect(assignInactiveRes.status).toBe(409);
    expect(await assignInactiveRes.json()).toMatchObject({ error: { code: "INACTIVE_LABOUR" } });

    // Filtering / Search on GET /api/labours
    const searchRes = await app.request(
      "http://localhost/api/labours?search=Inactive&status=INACTIVE",
      { headers: adminHeaders },
      env,
    );
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as any;
    expect(searchData.items.length).toBe(1);
    expect(searchData.items[0].name).toBe("Inactive Worker");
  });

  it("correctly returns Client Name, Attendance Location and calculates wages with 0.5X and 1X Overtime Multipliers", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${admin.cookie}`,
      "X-CSRF-Token": admin.csrfToken,
    };

    // Create client & project with primary client
    env.DB.raw.exec(`
      INSERT INTO clients (id, client_code, full_name, email, contact_number)
      VALUES ('client_labour_ot', 'CLI-L-OT', 'Sundaram Developers', 'client@sundaram.test', '9840112233');
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('proj_labour_ot', 'PRJ-L-OT', 'Sundaram Tower', 'COMMERCIAL', 'Mount Rd, Chennai', 50000000, 'ACTIVE', '${admin.user.id}');
      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES ('proj_labour_ot', 'client_labour_ot', 1);
    `);

    // Create active labourer with daily wage 80000 paise (₹800)
    const labourRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Murugan Mason",
          phoneNumber: "9876543210",
          labourType: "PERMANENT",
          status: "ACTIVE",
          dailyWagePaise: 80000,
          overtimePercentage: 100,
          projectIds: ["proj_labour_ot"],
        }),
      },
      env,
    );
    expect(labourRes.status).toBe(201);
    const labourData = (await labourRes.json()) as any;
    const labourId = labourData.labour.id;

    const date = "2026-11-05";

    // 1. Record attendance with 0.5X Overtime (HALF_DAY)
    const postRes = await app.request(
      "http://localhost/api/projects/proj_labour_ot/attendance",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date,
          entries: [
            {
              labourId,
              session: "FULL_DAY",
              overtimeMultiplier: "HALF_DAY",
              notes: "Half day overtime masonry",
            },
          ],
        }),
      },
      env,
    );
    expect(postRes.status).toBe(200);

    // 2. Fetch project attendance and verify client name, attendance location, and wages
    const getRes = await app.request(
      `http://localhost/api/projects/proj_labour_ot/attendance?date=${date}`,
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(getRes.status).toBe(200);
    const getData = (await getRes.json()) as any;
    expect(getData.labourers.length).toBe(1);

    const worker = getData.labourers[0];
    expect(worker.clientName).toBe("Sundaram Developers");
    expect(worker.attendanceLocation).toBe("Sundaram Tower");
    expect(worker.attendance).toBeDefined();
    expect(worker.attendance.clientName).toBe("Sundaram Developers");
    expect(worker.attendance.attendanceLocation).toBe("Sundaram Tower");
    expect(worker.attendance.overtimeMultiplier).toBe("HALF_DAY");
    expect(worker.attendance.baseWagePaise).toBe(80000);
    expect(worker.attendance.overtimeWagePaise).toBe(40000); // 0.5X of ₹800 = ₹400
    expect(worker.attendance.totalWagePaise).toBe(120000); // ₹1200 total

    // 3. Update attendance to 1X Overtime (FULL_DAY) via correction
    const patchRes = await app.request(
      `http://localhost/api/projects/proj_labour_ot/attendance/${worker.attendance.id}`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          session: "FULL_DAY",
          overtimeMultiplier: "FULL_DAY",
          changeReason: "Worked full night shift concrete pour",
        }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    const patchData = (await patchRes.json()) as any;
    expect(patchData.correctedRecord.overtimeMultiplier).toBe("FULL_DAY");
    expect(patchData.correctedRecord.totalWagePaise).toBe(160000);

    // Verify GET reflects the corrected values
    const updatedGetRes = await app.request(
      `http://localhost/api/projects/proj_labour_ot/attendance?date=${date}`,
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(updatedGetRes.status).toBe(200);
    const updatedGetData = (await updatedGetRes.json()) as any;
    const updatedWorker = updatedGetData.labourers[0];
    expect(updatedWorker.attendance.overtimeMultiplier).toBe("FULL_DAY");
    expect(updatedWorker.attendance.baseWagePaise).toBe(80000);
    expect(updatedWorker.attendance.overtimeWagePaise).toBe(80000); // 1.0X of ₹800 = ₹800
    expect(updatedWorker.attendance.totalWagePaise).toBe(160000); // ₹1600 total

    // 4. Audit History contains multiplier changes
    const histRes = await app.request(
      `http://localhost/api/projects/proj_labour_ot/attendance/history?date=${date}`,
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(histRes.status).toBe(200);
    const histData = (await histRes.json()) as any;
    expect(histData.items.length).toBeGreaterThanOrEqual(1);
    const latestHist = histData.items[0];
    expect(latestHist.previousOvertimeMultiplier).toBe("HALF_DAY");
    expect(latestHist.newOvertimeMultiplier).toBe("FULL_DAY");
    expect(latestHist.previousWagePaise).toBe(120000);
    expect(latestHist.newWagePaise).toBe(160000);

    // 5. Update attendance to 1.5X, 2X, 2.5X, and NONE, verifying all 6 OT options
    const multipliersToTest = [
      { mult: "1.5X", expectedOtPaise: 120000, expectedTotalPaise: 200000 },
      { mult: "2X", expectedOtPaise: 160000, expectedTotalPaise: 240000 },
      { mult: "2.5X", expectedOtPaise: 200000, expectedTotalPaise: 280000 },
      { mult: "NONE", expectedOtPaise: 0, expectedTotalPaise: 80000 },
    ];

    for (const item of multipliersToTest) {
      const updateRes = await app.request(
        `http://localhost/api/projects/proj_labour_ot/attendance/${worker.attendance.id}`,
        {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({
            session: "FULL_DAY",
            overtimeMultiplier: item.mult,
            changeReason: `Testing multiplier ${item.mult}`,
          }),
        },
        env,
      );
      expect(updateRes.status).toBe(200);

      const verifyRes = await app.request(
        `http://localhost/api/projects/proj_labour_ot/attendance?date=${date}`,
        { method: "GET", headers: adminHeaders },
        env,
      );
      expect(verifyRes.status).toBe(200);
      const verifyData = (await verifyRes.json()) as any;
      const verifiedWorker = verifyData.labourers[0];
      expect(verifiedWorker.attendance.overtimeMultiplier).toBe(item.mult);
      expect(verifiedWorker.attendance.overtimeWagePaise).toBe(item.expectedOtPaise);
      expect(verifiedWorker.attendance.totalWagePaise).toBe(item.expectedTotalPaise);
    }

    // 6. Direct POST auto-save with 1.5X multiplier
    const date2 = "2026-11-24";
    const postRes2 = await app.request(
      "http://localhost/api/projects/proj_labour_ot/attendance",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: date2,
          entries: [
            {
              labourId,
              session: "FULL_DAY",
              overtimeMultiplier: "1.5X",
              notes: "1.5X overtime auto-save",
            },
          ],
        }),
      },
      env,
    );
    expect(postRes2.status).toBe(200);
    const postData2 = (await postRes2.json()) as any;
    expect(postData2.entries[0].overtimeMultiplier).toBe("1.5X");
    expect(postData2.entries[0].totalWagePaise).toBe(200000); // 80000 base + 120000 OT

    // 7. Toggling the selected status to Unmarked clears OT and reverses accrued wages.
    const clearRes = await app.request(
      "http://localhost/api/projects/proj_labour_ot/attendance",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: date2,
          entries: [{ labourId, session: "UNMARKED", overtimeMultiplier: "2.5X" }],
        }),
      },
      env,
    );
    expect(clearRes.status).toBe(200);
    expect(await clearRes.json()).toMatchObject({
      entries: [{ labourId, session: "UNMARKED", overtimeHours: 0, overtimeMultiplier: "NONE", totalWagePaise: 0 }],
    });

    const clearedGet = await app.request(
      `http://localhost/api/projects/proj_labour_ot/attendance?date=${date2}`,
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(await clearedGet.json()).toMatchObject({
      labourers: [{ id: labourId, attendance: null }],
      summary: { fullDay: 0, halfDay: 0, absent: 0, overtimeHours: 0, accruedWagesPaise: 0 },
    });
    expect(env.DB.raw.prepare(
      "SELECT attendance_session, overtime_hours, overtime_multiplier, total_wage_paise FROM project_labour_attendance WHERE labour_id = ? AND attendance_date = ?",
    ).get(labourId, date2)).toMatchObject({
      attendance_session: "UNMARKED",
      overtime_hours: 0,
      overtime_multiplier: "NONE",
      total_wage_paise: 0,
    });
    expect(env.DB.raw.prepare(
      "SELECT previous_session, new_session, previous_wage_paise, new_wage_paise FROM labour_attendance_history WHERE labour_id = ? AND attendance_date = ? ORDER BY created_at DESC LIMIT 1",
    ).get(labourId, date2)).toMatchObject({
      previous_session: "FULL_DAY",
      new_session: "UNMARKED",
      previous_wage_paise: 200000,
      new_wage_paise: 0,
    });

    // A different status replaces Unmarked using the same persisted record.
    const replaceRes = await app.request(
      "http://localhost/api/projects/proj_labour_ot/attendance",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          date: date2,
          entries: [{ labourId, session: "HALF_DAY_MORNING", overtimeMultiplier: "NONE" }],
        }),
      },
      env,
    );
    expect(replaceRes.status).toBe(200);
    expect(await replaceRes.json()).toMatchObject({
      entries: [{ labourId, session: "HALF_DAY_MORNING", totalWagePaise: 40000 }],
    });
  });

  it("verifies project listing includes assigned labour counts and enforces employee project access at the API level", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${admin.cookie}`,
      "X-CSRF-Token": admin.csrfToken,
    };

    // Setup two projects: proj_1 with client & labourer, proj_2 without
    const now = new Date().toISOString();
    env.DB.raw.exec(`
      INSERT INTO clients (id, client_code, full_name, email, contact_number)
      VALUES ('cli_att_1', 'CLI-ATT-1', 'Prestige Estates', 'contact@prestige.test', '9840112233');

      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by, created_at, updated_at)
      VALUES ('proj_att_1', 'PRJ-ATT-1', 'Prestige Palms', 'RESIDENTIAL', 'Whitefield, Bangalore', 50000000, 'ACTIVE', '${admin.user.id}', '${now}', '${now}');

      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES ('proj_att_1', 'cli_att_1', 1);

      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by, created_at, updated_at)
      VALUES ('proj_att_2', 'PRJ-ATT-2', 'Sobha Silicon', 'COMMERCIAL', 'Outer Ring Rd, Bangalore', 80000000, 'ACTIVE', '${admin.user.id}', '${now}', '${now}');

      INSERT INTO labours (id, name, phone_number, daily_wage_paise, overtime_percentage, labour_type, status, created_by, created_at, updated_at)
      VALUES ('lab_att_1', 'Ramesh Kumar', '9876543210', 80000, 100, 'PERMANENT', 'ACTIVE', '${admin.user.id}', '${now}', '${now}');

      INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, assigned_at, is_active)
      VALUES ('${crypto.randomUUID()}', 'lab_att_1', 'proj_att_1', '${admin.user.id}', '${now}', 1);
    `);

    // 1. Admin lists projects via GET /api/projects
    const projListRes = await app.request(
      "http://localhost/api/projects?pageSize=100",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(projListRes.status).toBe(200);
    const projListData = (await projListRes.json()) as any;
    expect(Array.isArray(projListData.items)).toBe(true);

    const p1 = projListData.items.find((p: any) => p.id === "proj_att_1");
    expect(p1).toBeDefined();
    expect(p1.projectCode).toBe("PRJ-ATT-1");
    expect(p1.clientName).toBe("Prestige Estates");
    expect(p1.assignedLabourersCount).toBe(1);

    const p2 = projListData.items.find((p: any) => p.id === "proj_att_2");
    expect(p2).toBeDefined();
    expect(p2.assignedLabourersCount).toBe(0);

    // 2. Create an employee assigned ONLY to proj_att_1
    const empUserId = crypto.randomUUID();
    const empId = crypto.randomUUID();
    const empPassHash = await hashPassword("EmpPassword123!");

    env.DB.raw.exec(`
      INSERT INTO users (id, email, password_hash, display_name, role, is_active, must_change_password, created_at, updated_at)
      VALUES ('${empUserId}', 'attendance_emp@tavattam.com', '${empPassHash}', 'Attendance Staff', 'EMPLOYEE', 1, 0, '${now}', '${now}');

      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
      VALUES ('${empId}', 'EMP-ATT-01', '${empUserId}', 'Attendance Staff', 'attendance_emp@tavattam.com', '9876543211', 'Site Staff', '2026-01-01');

      INSERT INTO user_module_permissions (id, user_id, module_id, created_at)
      VALUES ('${crypto.randomUUID()}', '${empUserId}', 'labour_attendance', '${now}');

      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('${crypto.randomUUID()}', 'proj_att_1', '${empId}', 'STAFF', '${admin.user.id}');
    `);

    // Log in as employee
    const empLoginRes = await requestFixtureLogin(app, env, {
          identifier: "attendance_emp@tavattam.com",
          password: "EmpPassword123!",
        });
    expect(empLoginRes.status).toBe(200);
    const empCookieHeader = empLoginRes.headers.get("Set-Cookie");
    const empCookie = empCookieHeader?.match(/tavattam_session=([^;]+)/)?.[1];
    const empCsrf = ((await empLoginRes.json()) as any).csrfToken;
    const empHeaders = {
      Cookie: `tavattam_session=${empCookie}`,
      "X-CSRF-Token": empCsrf,
    };

    // Employee lists projects: receives only proj_att_1
    const empProjectsRes = await app.request(
      "http://localhost/api/projects?pageSize=100",
      { method: "GET", headers: empHeaders },
      env,
    );
    expect(empProjectsRes.status).toBe(200);
    const empProjectsData = (await empProjectsRes.json()) as any;
    expect(empProjectsData.items.some((p: any) => p.id === "proj_att_1")).toBe(true);
    expect(empProjectsData.items.some((p: any) => p.id === "proj_att_2")).toBe(false);

    // Direct access to assigned project: 200
    const allowedRes = await app.request(
      "http://localhost/api/projects/proj_att_1/attendance?date=2026-11-06",
      { method: "GET", headers: empHeaders },
      env,
    );
    expect(allowedRes.status).toBe(200);

    // Direct access to unassigned project: 404 PROJECT_NOT_FOUND (enforced at API level)
    const deniedRes = await app.request(
      "http://localhost/api/projects/proj_att_2/attendance?date=2026-11-06",
      { method: "GET", headers: empHeaders },
      env,
    );
    expect(deniedRes.status).toBe(404);
  });

  it("verifies labour payments, wallet deduction, advance handling, and All Projects filtering", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const adminHeaders = {
      Cookie: `tavattam_session=${admin.cookie}`,
      "X-CSRF-Token": admin.csrfToken,
    };
    const now = "2026-11-14T10:00:00.000Z";

    // Setup 2 projects: Project A and Project B
    env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by, created_at, updated_at)
      VALUES
        ('proj_pay_A', 'PRJ-PAY-A', 'Villa Alpha', 'Desc', 'RESIDENTIAL', 'Chennai', 500000000, 'ACTIVE', '${admin.user.id}', '${now}', '${now}'),
        ('proj_pay_B', 'PRJ-PAY-B', 'Villa Beta', 'Desc', 'RESIDENTIAL', 'Chennai', 500000000, 'ACTIVE', '${admin.user.id}', '${now}', '${now}');

      -- Admin/Company Wallets (financial_accounts with holder_type = 'COMPANY')
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES
        ('fa_comp_A', 'proj_pay_A', 'COMPANY', 'Company Wallet A', 10000000, 0),
        ('fa_comp_B', 'proj_pay_B', 'COMPANY', 'Company Wallet B', 5000000, 0);

      -- Labourers
      INSERT INTO labours (id, name, labour_type, status, phone_number, daily_wage_paise, overtime_percentage, created_by, created_at, updated_at)
      VALUES
        ('lab_1', 'Murugan', 'TEMPORARY', 'ACTIVE', '9876543201', 80000, 100, '${admin.user.id}', '${now}', '${now}'),
        ('lab_2', 'Kannan', 'PERMANENT', 'ACTIVE', '9876543202', 70000, 100, '${admin.user.id}', '${now}', '${now}'),
        ('lab_3', 'Suresh', 'TEMPORARY', 'ACTIVE', '9876543203', 60000, 100, '${admin.user.id}', '${now}', '${now}');

      -- Assignments
      INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, assigned_at, is_active)
      VALUES
        ('lpa_1_A', 'lab_1', 'proj_pay_A', '${admin.user.id}', '${now}', 1),
        ('lpa_1_B', 'lab_1', 'proj_pay_B', '${admin.user.id}', '${now}', 1),
        ('lpa_2_A', 'lab_2', 'proj_pay_A', '${admin.user.id}', '${now}', 1),
        ('lpa_3_B', 'lab_3', 'proj_pay_B', '${admin.user.id}', '${now}', 1);

      -- Attendance
      INSERT INTO project_labour_attendance (
        id, labour_id, project_id, attendance_date, attendance_session,
        overtime_hours, overtime_percentage_snapshot, daily_wage_paise_snapshot,
        base_wage_paise, overtime_wage_paise, total_wage_paise, notes, recorded_by
      ) VALUES
        ('att_1_A', 'lab_1', 'proj_pay_A', '2026-11-14', 'FULL_DAY', 0, 100, 80000, 80000, 0, 80000, '', '${admin.user.id}'),
        ('att_1_B', 'lab_1', 'proj_pay_B', '2026-11-13', 'FULL_DAY', 0, 100, 80000, 80000, 0, 80000, '', '${admin.user.id}'),
        ('att_3_B', 'lab_3', 'proj_pay_B', '2026-11-14', 'FULL_DAY', 0, 100, 60000, 60000, 0, 60000, '', '${admin.user.id}');
    `);

    // SCENARIO 4: Every assigned labourer appears in their respective project (including Kannan with 0 attendance/wages)
    const projABalRes = await app.request("http://localhost/api/projects/proj_pay_A/labour-balances", { method: "GET", headers: adminHeaders }, env);
    expect(projABalRes.status).toBe(200);
    const projABal = (await projABalRes.json()) as any;
    expect(projABal.items.length).toBe(2);
    const kannanInA = projABal.items.find((i: any) => i.labourId === "lab_2");
    expect(kannanInA).toBeDefined();
    expect(kannanInA.totalEarnedWagesPaise).toBe(0);
    expect(kannanInA.totalSettledWagesPaise).toBe(0);
    expect(kannanInA.outstandingAdvancePaise).toBe(0);
    expect(kannanInA.netPayablePaise).toBe(0);

    // SCENARIO 5 & 6: All Projects displays labourers from all authorized projects with summary cards
    const allBalRes = await app.request("http://localhost/api/projects/ALL/labour-balances", { method: "GET", headers: adminHeaders }, env);
    expect(allBalRes.status).toBe(200);
    const allBal = (await allBalRes.json()) as any;
    expect(allBal.items.length).toBe(3);
    expect(allBal.summary.totalEarnedPaise).toBe(80000 + 80000 + 60000);
    expect(allBal.summary.totalLabourers).toBe(3);
    const consolidatedMurugan = allBal.items.find((item: any) => item.labourId === "lab_1");
    expect(consolidatedMurugan.projectId).toBe("ALL");
    expect(consolidatedMurugan.totalEarnedWagesPaise).toBe(160000);
    expect(consolidatedMurugan.projectBreakdown).toHaveLength(2);

    // Combined settlement: one request allocates wage balances across two projects.
    env.DB.raw.exec(`
      INSERT INTO labours (id, name, labour_type, status, phone_number, daily_wage_paise, overtime_percentage, created_by, created_at, updated_at)
      VALUES ('lab_combined', 'Combined Labour', 'TEMPORARY', 'ACTIVE', '9876543299', 100000, 100, '${admin.user.id}', '${now}', '${now}');
      INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, assigned_at, is_active)
      VALUES ('lpa_combined_A', 'lab_combined', 'proj_pay_A', '${admin.user.id}', '${now}', 1),
             ('lpa_combined_B', 'lab_combined', 'proj_pay_B', '${admin.user.id}', '${now}', 1);
      INSERT INTO project_labour_attendance (id, labour_id, project_id, attendance_date, attendance_session, overtime_hours, overtime_percentage_snapshot, daily_wage_paise_snapshot, base_wage_paise, overtime_wage_paise, total_wage_paise, notes, recorded_by)
      VALUES ('att_combined_A', 'lab_combined', 'proj_pay_A', '2026-11-14', 'FULL_DAY', 0, 100, 50000, 50000, 0, 50000, '', '${admin.user.id}'),
             ('att_combined_B', 'lab_combined', 'proj_pay_B', '2026-11-13', 'FULL_DAY', 0, 100, 100000, 100000, 0, 100000, '', '${admin.user.id}');
    `);
    const companyBeforeCombined = Number((env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='COMPANY'").get() as any).amount);
    const combinedRes = await app.request("http://localhost/api/projects/ALL/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_combined", amountPaise: 100000, paymentDate: "2026-11-14", paymentMode: "CASH",
        fundingSource: "FINANCIAL_ACCOUNT", reference: "COMBINED-001", notes: "Combined project settlement",
        isAdvanceConfirmed: false,
        projectAllocations: [{ projectId: "proj_pay_A", amountPaise: 0 }, { projectId: "proj_pay_B", amountPaise: 100000 }],
        idempotencyKey: "idem_combined_labour",
      }),
    }, env);
    expect(combinedRes.status).toBe(201);
    const combinedJson = await combinedRes.json() as any;
    expect(combinedJson.settlements).toHaveLength(1);
    expect(combinedJson.settlements[0]).toMatchObject({ projectId: "proj_pay_B", amountPaise: 100000 });
    expect(env.DB.raw.prepare("SELECT COUNT(*) count, COUNT(DISTINCT reference) refCount FROM labour_payments WHERE labour_id='lab_combined'").get()).toEqual({ count: 1, refCount: 1 });
    const companyAfterCombined = Number((env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='COMPANY'").get() as any).amount);
    expect(companyAfterCombined).toBe(companyBeforeCombined - 100000);
    const combinedRetry = await app.request("http://localhost/api/projects/ALL/labour-payments", {
      method: "POST", headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ labourId: "lab_combined", amountPaise: 100000, paymentDate: "2026-11-14", paymentMode: "CASH", fundingSource: "FINANCIAL_ACCOUNT", projectAllocations: [{ projectId: "proj_pay_A", amountPaise: 0 }, { projectId: "proj_pay_B", amountPaise: 100000 }], isAdvanceConfirmed: false, idempotencyKey: "idem_combined_labour" }),
    }, env);
    expect(combinedRetry.status).toBe(409);

    const overAllocated = await app.request("http://localhost/api/projects/ALL/labour-payments", {
      method: "POST", headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ labourId: "lab_combined", amountPaise: 50001, paymentDate: "2026-11-14", paymentMode: "CASH", fundingSource: "FINANCIAL_ACCOUNT", projectAllocations: [{ projectId: "proj_pay_A", amountPaise: 50001 }, { projectId: "proj_pay_B", amountPaise: 0 }], isAdvanceConfirmed: false, idempotencyKey: "idem_combined_over" }),
    }, env);
    expect(overAllocated.status).toBe(422);

    const partialCombined = await app.request("http://localhost/api/projects/ALL/labour-payments", {
      method: "POST", headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ labourId: "lab_combined", amountPaise: 50000, paymentDate: "2026-11-14", paymentMode: "CASH", fundingSource: "FINANCIAL_ACCOUNT", projectAllocations: [{ projectId: "proj_pay_A", amountPaise: 50000 }, { projectId: "proj_pay_B", amountPaise: 0 }], isAdvanceConfirmed: false, idempotencyKey: "idem_combined_partial" }),
    }, env);
    expect(partialCombined.status).toBe(201);
    expect((await partialCombined.json() as any).settlements).toMatchObject([{ projectId: "proj_pay_A", amountPaise: 50000 }]);
    expect(env.DB.raw.prepare("SELECT COUNT(*) count FROM labour_payments WHERE labour_id='lab_combined'").get()).toEqual({ count: 2 });

    // SCENARIO 1: A successful wage payment reduces the wallet balance exactly once
    env.DB.raw.exec("UPDATE financial_accounts SET available_paise = 10000000 WHERE id = 'fa_comp_A'");
    const walletABefore = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = 'fa_comp_A'").get() as any;
    expect(walletABefore.available_paise).toBe(10000000);

    const payMuruganRes = await app.request("http://localhost/api/projects/proj_pay_A/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_1",
        amountPaise: 80000,
        paymentDate: "2026-11-14",
        paymentMode: "CASH",
        fundingSource: "FINANCIAL_ACCOUNT",
        sourceAccountId: "fa_comp_A",
        reference: "VOUCHER-001",
        notes: "Project A wages",
        isAdvanceConfirmed: false,
        idempotencyKey: "idem_pay_murugan_A",
      }),
    }, env);
    expect(payMuruganRes.status).toBe(201);

    const finalizedAttendanceChange = await app.request(
      "http://localhost/api/projects/proj_pay_A/attendance",
      {
        method: "POST",
        headers: { ...adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          date: "2026-11-14",
          entries: [{ labourId: "lab_1", session: "UNMARKED" }],
        }),
      },
      env,
    );
    expect(finalizedAttendanceChange.status).toBe(409);
    expect(await finalizedAttendanceChange.json()).toMatchObject({
      error: { code: "ATTENDANCE_PAYMENT_FINALIZED" },
    });

    const walletAAfter = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = 'fa_comp_A'").get() as any;
    expect(walletAAfter.available_paise).toBe(10000000 - 80000);

    const ledgerEntry = env.DB.raw.prepare("SELECT * FROM ledger_entries WHERE account_id = 'fa_comp_A' AND reference_id = (SELECT id FROM labour_payments WHERE idempotency_key = 'idem_pay_murugan_A')").get() as any;
    expect(ledgerEntry).toBeDefined();
    expect(ledgerEntry.amount_paise).toBe(80000);
    expect(ledgerEntry.direction).toBe("DEBIT");
    expect(ledgerEntry.transaction_type).toBe("LABOUR_PAYMENT");

    // SCENARIO 7: Payment totals remain project-specific when labourer is assigned to multiple projects
    const projBBalRes = await app.request("http://localhost/api/projects/proj_pay_B/labour-balances", { method: "GET", headers: adminHeaders }, env);
    const projBBal = (await projBBalRes.json()) as any;
    const muruganB = projBBal.items.find((i: any) => i.labourId === "lab_1");
    expect(muruganB.netPayablePaise).toBe(80000);

    // SCENARIO 3: Repeated request with same idempotency key fails and does NOT deduct again
    const retryPayRes = await app.request("http://localhost/api/projects/proj_pay_A/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_1",
        amountPaise: 80000,
        paymentDate: "2026-11-14",
        paymentMode: "CASH",
        fundingSource: "FINANCIAL_ACCOUNT",
        sourceAccountId: "fa_comp_A",
        idempotencyKey: "idem_pay_murugan_A",
      }),
    }, env);
    expect(retryPayRes.status).toBe(409);

    const walletAAfterRetry = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = 'fa_comp_A'").get() as any;
    expect(walletAAfterRetry.available_paise).toBe(10000000 - 80000);

    // SCENARIO 2: A successful advance payment reduces the wallet balance exactly once
    const advanceRes = await app.request("http://localhost/api/projects/proj_pay_A/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_2",
        amountPaise: 50000,
        paymentDate: "2026-11-14",
        paymentMode: "CASH",
        fundingSource: "FINANCIAL_ACCOUNT",
        sourceAccountId: "fa_comp_A",
        paymentKind: "ADVANCE",
        idempotencyKey: "idem_adv_kannan_A",
      }),
    }, env);
    expect(advanceRes.status).toBe(201);

    const walletAAfterAdvance = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = 'fa_comp_A'").get() as any;
    expect(walletAAfterAdvance.available_paise).toBe(10000000 - 80000 - 50000);

    // Insufficient balance validation check
    env.DB.raw.exec("UPDATE financial_accounts SET available_paise = 10000 WHERE id = 'fa_comp_A'");
    const failBalRes = await app.request("http://localhost/api/projects/proj_pay_A/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_2",
        amountPaise: 50000,
        paymentDate: "2026-11-14",
        paymentMode: "CASH",
        fundingSource: "FINANCIAL_ACCOUNT",
        sourceAccountId: "fa_comp_A",
        paymentKind: "ADVANCE",
        idempotencyKey: "idem_fail_insufficient",
      }),
    }, env);
    expect(failBalRes.status).toBe(409);
    // Verify wallet balance remained unchanged on failed payment
    const walletAfterFail = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = 'fa_comp_A'").get() as any;
    expect(walletAfterFail.available_paise).toBe(10000);

    // SPECIFIC VERIFICATION: New ₹500 wage payment and ₹200 advance with Admin Wallet deduction
    // Reset fa_comp_B balance to ₹1,00,000 (10000000 paise)
    env.DB.raw.exec("UPDATE financial_accounts SET available_paise = 10000000 WHERE id = 'fa_comp_B'");
    const walletBStart = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = 'fa_comp_B'").get() as any;
    expect(walletBStart.available_paise).toBe(10000000);

    // 1. ₹500 wage payment to Suresh (net payable was ₹600 = 60000 paise) without sourceAccountId (auto-resolves)
    const pay500Res = await app.request("http://localhost/api/projects/proj_pay_B/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_3",
        amountPaise: 50000, // ₹500
        paymentDate: "2026-11-14",
        paymentMode: "CASH",
        notes: "₹500 wage payment",
        idempotencyKey: "idem_pay_500_wage",
      }),
    }, env);
    expect(pay500Res.status).toBe(201);
    const walletBAfter500 = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = 'fa_comp_B'").get() as any;
    expect(walletBAfter500.available_paise).toBe(10000000 - 50000); // Decreased by ₹500

    // 2. ₹200 advance to Murugan on Project B
    const adv200Res = await app.request("http://localhost/api/projects/proj_pay_B/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_1",
        amountPaise: 20000, // ₹200
        paymentDate: "2026-11-14",
        paymentMode: "CASH",
        paymentKind: "ADVANCE",
        notes: "₹200 advance",
        idempotencyKey: "idem_adv_200_advance",
      }),
    }, env);
    expect(adv200Res.status).toBe(201);
    const walletBAfter200 = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = 'fa_comp_B'").get() as any;
    expect(walletBAfter200.available_paise).toBe(10000000 - 50000 - 20000); // Decreased by additional ₹200

    // 3. Admin payment sent with SUPERVISOR_PERSONAL is enforced to FINANCIAL_ACCOUNT & debits wallet
    const adminPersonalRes = await app.request("http://localhost/api/projects/proj_pay_B/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_3",
        amountPaise: 10000, // ₹100
        paymentDate: "2026-11-14",
        paymentMode: "CASH",
        fundingSource: "SUPERVISOR_PERSONAL", // Attempt personal money as Admin
        notes: "Enforce company account",
        idempotencyKey: "idem_admin_personal_override",
      }),
    }, env);
    expect(adminPersonalRes.status).toBe(201);
    const adminPersonalJson = (await adminPersonalRes.json()) as any;
    expect(adminPersonalJson.payment.fundingSource).toBe("FINANCIAL_ACCOUNT");
    const walletBAfterAdminPersonal = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = 'fa_comp_B'").get() as any;
    expect(walletBAfterAdminPersonal.available_paise).toBe(10000000 - 50000 - 20000 - 10000);

    // 4. Verify /api/admin/available-balance reflects Company Wallet
    const availBalRes = await app.request("http://localhost/api/admin/available-balance", {
      method: "GET",
      headers: adminHeaders,
    }, env);
    expect(availBalRes.status).toBe(200);
    const availBalJson = (await availBalRes.json()) as any;
    // Total company unallocated is fa_comp_A (10000) + fa_comp_B (10000000 - 80000 = 9920000) = 9930000
    expect(availBalJson.availableBalancePaise).toBe(10000 + (10000000 - 50000 - 20000 - 10000));

    // 5. EXACT USER SCENARIO TEST:
    // Initial Wallet: ₹30,74,600 (307460000 paise)
    // Labour 1 settled: ₹4,000 (400000 paise)
    // Manigandan settled: ₹500 (50000 paise)
    // Expected Wallet: ₹30,70,100 (307010000 paise)
    env.DB.raw.exec(`
      INSERT INTO labours (id, name, labour_type, status, phone_number, daily_wage_paise, overtime_percentage, created_by, created_at, updated_at)
      VALUES
        ('lab_user_1', 'Labour 1', 'TEMPORARY', 'ACTIVE', '9876543211', 400000, 100, '${admin.user.id}', '${now}', '${now}'),
        ('lab_user_mani', 'Manigandan', 'PERMANENT', 'ACTIVE', '9876543212', 50000, 100, '${admin.user.id}', '${now}', '${now}');

      INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, assigned_at, is_active)
      VALUES
        ('lpa_u1', 'lab_user_1', 'proj_pay_A', '${admin.user.id}', '${now}', 1),
        ('lpa_um', 'lab_user_mani', 'proj_pay_A', '${admin.user.id}', '${now}', 1);

      INSERT INTO project_labour_attendance (
        id, labour_id, project_id, attendance_date, attendance_session,
        overtime_hours, overtime_percentage_snapshot, daily_wage_paise_snapshot,
        base_wage_paise, overtime_wage_paise, total_wage_paise, notes, recorded_by
      ) VALUES
        ('att_u1', 'lab_user_1', 'proj_pay_A', '2026-11-14', 'FULL_DAY', 0, 100, 400000, 400000, 0, 400000, '', '${admin.user.id}'),
        ('att_um', 'lab_user_mani', 'proj_pay_A', '2026-11-14', 'FULL_DAY', 0, 100, 50000, 50000, 0, 50000, '', '${admin.user.id}');

      -- Set fa_comp_A wallet balance to exactly ₹30,74,600 (307460000 paise) and zero out others for clear balance test
      UPDATE financial_accounts SET available_paise = 307460000 WHERE id = 'fa_comp_A';
      UPDATE financial_accounts SET available_paise = 0 WHERE id = 'fa_comp_B';
    `);

    // Initial check: Wallet balance is ₹30,74,600
    const initialHeaderRes = await app.request("http://localhost/api/admin/available-balance", {
      method: "GET",
      headers: adminHeaders,
    }, env);
    const initialHeaderJson = (await initialHeaderRes.json()) as any;
    expect(initialHeaderJson.availableBalancePaise).toBe(307460000);
    expect(initialHeaderJson.formatted).toBe("₹30,74,600");

    // Settle Labour 1: ₹4,000 (400000 paise)
    const settleLabour1Res = await app.request("http://localhost/api/projects/proj_pay_A/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_user_1",
        amountPaise: 400000,
        paymentDate: "2026-11-14",
        paymentMode: "CASH",
        notes: "Settle Labour 1 wages",
        idempotencyKey: "idem_settle_labour_1",
      }),
    }, env);
    expect(settleLabour1Res.status).toBe(201);

    // Settle Manigandan: ₹500 (50000 paise)
    const settleManiRes = await app.request("http://localhost/api/projects/proj_pay_A/labour-payments", {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        labourId: "lab_user_mani",
        amountPaise: 50000,
        paymentDate: "2026-11-14",
        paymentMode: "CASH",
        notes: "Settle Manigandan wages",
        idempotencyKey: "idem_settle_manigandan",
      }),
    }, env);
    expect(settleManiRes.status).toBe(201);

    // Final check: Wallet balance must be exactly ₹30,70,100 (307010000 paise)
    const finalHeaderRes = await app.request("http://localhost/api/admin/available-balance", {
      method: "GET",
      headers: adminHeaders,
    }, env);
    const finalHeaderJson = (await finalHeaderRes.json()) as any;
    expect(finalHeaderJson.availableBalancePaise).toBe(307010000);
    expect(finalHeaderJson.formatted).toBe("₹30,70,100");

    // Table settlement balance verification: both are marked as SETTLED
    const balCheckRes = await app.request("http://localhost/api/projects/proj_pay_A/labour-balances", {
      method: "GET",
      headers: adminHeaders,
    }, env);
    const balCheckJson = (await balCheckRes.json()) as any;
    const l1 = balCheckJson.items.find((i: any) => i.labourId === "lab_user_1");
    const lm = balCheckJson.items.find((i: any) => i.labourId === "lab_user_mani");
    expect(l1.paymentStatus).toBe("SETTLED");
    expect(l1.totalSettledWagesPaise).toBe(400000);
    expect(l1.netPayablePaise).toBe(0);
    expect(lm.paymentStatus).toBe("SETTLED");
    expect(lm.totalSettledWagesPaise).toBe(50000);
    expect(lm.netPayablePaise).toBe(0);
  });

  it("verifies calculateOvertimeWage accurately supports all six multipliers and safely rejects unsupported multipliers", () => {
    const dailyWagePaise = 100000; // ₹1,000 / day
    const overtimePercentage = 100;

    // 1. NONE -> 0
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 0, "NONE")).toBe(0);

    // 2. HALF_DAY (0.5X) -> 50,000 paise (₹500)
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 4, "HALF_DAY")).toBe(50000);
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 4, "0.5X")).toBe(50000);

    // 3. FULL_DAY (1X) -> 100,000 paise (₹1,000)
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 8, "FULL_DAY")).toBe(100000);
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 8, "1X")).toBe(100000);

    // 4. 1.5X -> 150,000 paise (₹1,500)
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 12, "1.5X")).toBe(150000);
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 12, "ONE_AND_HALF")).toBe(150000);

    // 5. 2X -> 200,000 paise (₹2,000)
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 16, "2X")).toBe(200000);
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 16, "DOUBLE")).toBe(200000);

    // 6. 2.5X -> 250,000 paise (₹2,500)
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 20, "2.5X")).toBe(250000);
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 20, "TWO_AND_HALF")).toBe(250000);

    // 7. Unsupported multiplier MUST NOT be treated as 1X; returns 0
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 8, "UNKNOWN_MULTIPLIER")).toBe(0);
    expect(calculateOvertimeWage(dailyWagePaise, overtimePercentage, 8, "5X")).toBe(0);
  });
});


it("settles labour wages by cutoff and FIFO, independently locks project halves, and posts cash only once", async () => {
  const env = createTestEnv();
  const admin = await loginAdmin(env);
  const db = env.DB.raw;
  const headers = {
    "Content-Type": "application/json",
    Cookie: `tavattam_session=${admin.cookie}`,
    "X-CSRF-Token": admin.csrfToken,
  };
  db.exec(`
    INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
    VALUES ('fifo-a','FIFO-A','Site A','RESIDENTIAL','Chennai',0,'ACTIVE','${admin.user.id}'),
           ('fifo-b','FIFO-B','Site B','RESIDENTIAL','Chennai',0,'ACTIVE','${admin.user.id}');
    INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
    VALUES ('fifo-funds-a','fifo-a','COMPANY','Site A',1000000,0), ('fifo-funds-b','fifo-b','COMPANY','Site B',1000000,0);
    INSERT INTO labours (id, name, phone_number, daily_wage_paise, overtime_percentage, labour_type, status, created_by)
    VALUES ('fifo-worker','FIFO Worker','9876570001',10000,100,'TEMPORARY','ACTIVE','${admin.user.id}'),
           ('fifo-history','Legacy Worker','9876570002',10000,100,'TEMPORARY','ACTIVE','${admin.user.id}');
    INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, is_active)
    VALUES ('fifo-aa','fifo-worker','fifo-a','${admin.user.id}',1), ('fifo-ab','fifo-worker','fifo-b','${admin.user.id}',1);
    INSERT INTO project_labour_attendance (
      id,labour_id,project_id,attendance_date,attendance_session,overtime_hours,overtime_percentage_snapshot,
      daily_wage_paise_snapshot,base_wage_paise,overtime_wage_paise,total_wage_paise,recorded_by,created_at,updated_at
    ) VALUES ('history-a','fifo-history','fifo-a','2025-01-01','FULL_DAY',0,100,10000,10000,0,10000,'${admin.user.id}','2025-01-01','2025-01-01'),
             ('history-b','fifo-history','fifo-b','2025-01-02','FULL_DAY',0,100,10000,10000,0,10000,'${admin.user.id}','2025-01-02','2025-01-05');
    INSERT INTO labour_payments (id,labour_id,project_id,amount_paise,wage_settlement_paise,payment_date,payment_mode,recorded_by,idempotency_key,created_at)
    VALUES ('history-paid-a','fifo-history','fifo-a',9000,9000,'2025-01-02','CASH','${admin.user.id}','history-a','2025-01-03'),
           ('history-paid-b','fifo-history','fifo-b',9000,9000,'2025-01-02','CASH','${admin.user.id}','history-b','2025-01-03');
  `);
  const original = () => ["labour_payments", "project_labour_attendance", "financial_accounts", "ledger_entries"]
    .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const before = original();
  db.exec(readFileSync(resolve("packages/database/migrations/0095_labour_daily_wage_settlement.sql"), "utf8"));
  expect(original()).toEqual(before);
  expect(db.prepare("SELECT payment_id,attendance_id,cash_paise FROM labour_wage_settlement_allocations").all())
    .toEqual([{ payment_id: "history-paid-a", attendance_id: "history-a", cash_paise: 9000 }]);
  expect(db.prepare("SELECT id FROM labour_unallocated_wage_payments").all()).toEqual([{ id: "history-paid-b" }]);
  expect(() => db.exec("UPDATE project_labour_attendance SET notes='edit' WHERE id='history-b'"))
    .toThrow("LABOUR_ATTENDANCE_WAGE_LOCKED");

  db.exec(readFileSync(resolve("packages/database/migrations/0096_labour_attendance_fines.sql"), "utf8"));
  db.exec(readFileSync(resolve("packages/database/migrations/0117_labour_fines_without_clearance.sql"), "utf8"));
  db.exec(readFileSync(resolve("packages/database/migrations/0118_labour_fine_wage_limit.sql"), "utf8"));
  db.exec(readFileSync(resolve("packages/database/migrations/0119_backfill_direct_labour_fines.sql"), "utf8"));
  expect(original()).toEqual(before);

  const request = (path: string, body?: object) => app.request(`http://localhost/api/projects/${path}`, {
    method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
  }, env);
  const attendance = (project: string, date: string, session: string, overtimeFixedPaise?: number) =>
    request(`${project}/attendance`, { date, entries: [{ labourId: "fifo-worker", session, overtimeFixedPaise }] });
  const pay = (project: string, key: string, amountPaise: number, paymentDate: string, paymentKind = "WAGE") =>
    request(`${project}/labour-payments`, { labourId: "fifo-worker", amountPaise, paymentDate, paymentKind, idempotencyKey: key });
  const lockState = async (project: string, date: string) => {
    const result = await request(`${project}/attendance?date=${date}`);
    const data = await result.json() as { labourers: Array<{ id: string; attendance: { wageLocked: number } }> };
    return data.labourers.find(row => row.id === "fifo-worker")?.attendance.wageLocked;
  };
  const allocations = (key: string) => db.prepare(`
    SELECT s.project_id,s.attendance_date,s.earnings_paise,s.cash_paise,s.advance_offset_paise
    FROM labour_wage_settlement_allocations s JOIN labour_payments p ON p.id=s.payment_id
    WHERE p.idempotency_key=? OR p.idempotency_key LIKE ? ORDER BY s.attendance_date,s.project_id
  `).all(key, `${key}:%`);

  expect((await attendance("fifo-a", "2025-01-01", "HALF_DAY_MORNING", 1000)).status).toBe(200);
  expect((await attendance("fifo-b", "2025-01-01", "HALF_DAY_AFTERNOON")).status).toBe(200);
  expect((await attendance("fifo-a", "2025-01-02", "FULL_DAY")).status).toBe(200);
  expect((await attendance("fifo-b", "2025-01-03", "FULL_DAY")).status).toBe(200);
  expect((await pay("fifo-a", "invalid-date", 1000, "2025-02-30")).status).toBe(422);
  expect((await pay("fifo-a", "over-cutoff", 6001, "2025-01-01")).status).toBe(400);
  const quote = (project: string, date: string, amount = 0) =>
    request(`${project}/labour-payments/quote?labourId=fifo-worker&paymentDate=${date}&amountPaise=${amount}`);
  const firstQuote = await quote("fifo-a", "2025-01-01", 2000);
  expect(firstQuote.status, await firstQuote.clone().text()).toBe(200);
  expect(await firstQuote.json()).toMatchObject({
    runningBalancePaise: 6000, netPayablePaise: 6000, remainingPayablePaise: 4000,
    datesToLock: [{ date: "2025-01-01", projectId: "fifo-a" }],
  });
  const legacyOverpayment = await request("fifo-a/labour-payments", {
    labourId: "fifo-worker", amountPaise: 7000, paymentDate: "2025-01-01",
    isAdvanceConfirmed: true, idempotencyKey: "legacy-over",
  });
  expect(legacyOverpayment.status).toBe(400);
  expect(await legacyOverpayment.json()).toMatchObject({ error: {
    code: "LABOUR_WAGE_EXCEEDS_PAYABLE", details: { excessPaise: 1000, netPayablePaise: 6000 },
  } });
  const partial = await pay("fifo-a", "first-half", 2000, "2025-01-01");
  expect(partial.status, await partial.clone().text()).toBe(201);
  expect(allocations("first-half")).toEqual([
    { project_id: "fifo-a", attendance_date: "2025-01-01", earnings_paise: 6000, cash_paise: 2000, advance_offset_paise: 0 },
  ]);
  expect(await lockState("fifo-a", "2025-01-01")).toBe(1);
  expect(await lockState("fifo-a", "2025-01-02")).toBe(0);
  expect(await lockState("fifo-b", "2025-01-01")).toBe(0);
  expect((await attendance("fifo-a", "2025-01-01", "HALF_DAY_MORNING", 2000)).status).toBe(409);
  expect(() => db.exec("DELETE FROM project_labour_attendance WHERE labour_id='fifo-worker' AND project_id='fifo-a' AND attendance_date='2025-01-01'"))
    .toThrow("LABOUR_ATTENDANCE_WAGE_LOCKED");

  expect((await pay("fifo-b", "advance-b", 1000, "2025-01-01", "ADVANCE")).status).toBe(201);
  expect(allocations("advance-b")).toEqual([]);
  expect(await lockState("fifo-b", "2025-01-01")).toBe(0);
  expect((await attendance("fifo-b", "2025-01-01", "HALF_DAY_AFTERNOON", 500)).status).toBe(200);

  const datedQuote = await quote("ALL", "2025-01-02", 10000);
  expect(datedQuote.status, await datedQuote.clone().text()).toBe(200);
  const quoted = await datedQuote.json() as { token: string };
  expect(quoted).toMatchObject({
    runningBalancePaise: 18500, netPayablePaise: 18500, remainingPayablePaise: 8500,
    datesToLock: [{ date: "2025-01-02", projectId: "fifo-a" }, { date: "2025-01-01", projectId: "fifo-b" }],
    projects: expect.arrayContaining([
      expect.objectContaining({ projectId: "fifo-b", paymentPaise: 4500, advanceOffsetPaise: 1000 }),
    ]),
  });
  const combinedInput = { labourId: "fifo-worker", amountPaise: 10000, paymentDate: "2025-01-02",
    paymentKind: "WAGE", idempotencyKey: "fifo-combined" };
  expect((await request("ALL/labour-payments", { ...combinedInput, confirmationToken: "a".repeat(64) })).status).toBe(409);
  const combined = await request("ALL/labour-payments", { ...combinedInput, confirmationToken: quoted.token });
  expect(combined.status, await combined.clone().text()).toBe(201);
  expect(allocations("fifo-combined")).toEqual([
    { project_id: "fifo-a", attendance_date: "2025-01-01", earnings_paise: 6000, cash_paise: 4000, advance_offset_paise: 0 },
    { project_id: "fifo-b", attendance_date: "2025-01-01", earnings_paise: 5500, cash_paise: 4500, advance_offset_paise: 1000 },
    { project_id: "fifo-a", attendance_date: "2025-01-02", earnings_paise: 10000, cash_paise: 1500, advance_offset_paise: 0 },
  ]);
  expect(await lockState("fifo-b", "2025-01-01")).toBe(1);
  expect(await lockState("fifo-b", "2025-01-03")).toBe(0);
  expect((await pay("ALL", "fifo-combined", 10000, "2025-01-02")).status).toBe(409);

  const labourRecords = (suffix: string, from: string, to: string, projectId = "ALL", actorHeaders = headers) =>
    app.request(`http://localhost/api/labours/fifo-worker/${suffix}?${new URLSearchParams({ from, to, projectId })}`,
      { headers: actorHeaders }, env);
  const history = await labourRecords("attendance-records", "2025-01-01", "2025-01-03");
  expect(history.status, await history.clone().text()).toBe(200);
  expect(await history.json()).toMatchObject({ rows: [
    { projectId: "fifo-a", date: "2025-01-01", session: "HALF_DAY_MORNING", overtimeWagePaise: 1000, wageLocked: 1 },
    { projectId: "fifo-b", date: "2025-01-01", session: "HALF_DAY_AFTERNOON", wageLocked: 1 },
    { projectId: "fifo-a", date: "2025-01-02", session: "FULL_DAY", wageLocked: 1 },
    { projectId: "fifo-b", date: "2025-01-03", session: "FULL_DAY", wageLocked: 0 },
  ] });
  const statement = await labourRecords("wage-statement", "2025-01-02", "2025-01-03");
  expect(statement.status, await statement.clone().text()).toBe(200);
  expect(await statement.json()).toMatchObject({
    openingPaise: 8500, earnedPaise: 20000, wagesPaidPaise: 10000, advancesPaidPaise: 0, closingPaise: 18500,
    rows: [
      { kind: "ATTENDANCE", projectId: "fifo-a", runningBalancePaise: 18500 },
      { kind: "WAGE_PAYMENT" },
      { kind: "WAGE_PAYMENT", runningBalancePaise: 8500 },
      { kind: "ATTENDANCE", projectId: "fifo-b", runningBalancePaise: 18500 },
    ],
  });
  const scopedStatement = await labourRecords("wage-statement", "2025-01-01", "2025-01-02", "fifo-b");
  expect(await scopedStatement.json()).toMatchObject({
    openingPaise: 0, earnedPaise: 5500, wagesPaidPaise: 4500, advancesPaidPaise: 1000, closingPaise: 0,
    rows: [
      { projectId: "fifo-b", kind: "ATTENDANCE", wagePaise: 5000, overtimePaise: 500, totalPaise: 5500 },
      { projectId: "fifo-b", kind: "ADVANCE" }, { projectId: "fifo-b", kind: "WAGE_PAYMENT", runningBalancePaise: 0 },
    ],
  });
  expect((await labourRecords("wage-statement", "2025-01-03", "2025-01-02")).status).toBe(422);

  const concurrent = await Promise.all([
    pay("fifo-a", "race-a", 7000, "2025-01-02"),
    pay("fifo-a", "race-b", 7000, "2025-01-02"),
  ]);
  expect(concurrent.filter(response => response.status === 201)).toHaveLength(1);
  expect(concurrent.every(response => [201, 400, 409].includes(response.status))).toBe(true);
  expect(db.prepare("SELECT SUM(available_paise) balance FROM financial_accounts").get()).toEqual({ balance: 1980000 });
  expect(db.prepare("SELECT SUM(amount_paise) amount FROM ledger_entries WHERE transaction_type='LABOUR_PAYMENT'").get())
    .toEqual({ amount: 20000 });
  expect(db.prepare("SELECT SUM(amount_paise) amount FROM labour_advance_recoveries").get()).toEqual({ amount: 1000 });
  const nextMonth = await quote("ALL", "2025-02-01");
  expect(await nextMonth.json()).toMatchObject({ runningBalancePaise: 11500, netPayablePaise: 11500 });
  const balances = await request("ALL/labour-balances");
  expect(await balances.json()).toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ labourId: "fifo-worker", runningBalancePaise: 11500,
      totalAdvancesIssuedPaise: 1000, totalAdvancesRecoveredPaise: 1000, outstandingAdvancePaise: 0 }),
  ]) });
  const holiday = await request("fifo-b/attendance", {
    date: "2025-01-04", entries: [{ labourId: "fifo-worker", session: "HOLIDAY", payHoliday: true }],
  });
  expect(holiday.status, await holiday.clone().text()).toBe(200);
  const holidayRecord = await holiday.json() as { entries: Array<{ id: string }> };
  expect(holidayRecord.entries[0]).toMatchObject({
    session: "HOLIDAY", baseWagePaise: 0, totalWagePaise: 0, dailyWagePaiseSnapshot: 10000,
  });
  expect((await attendance("fifo-a", "2025-01-04", "FULL_DAY")).status).toBe(200);
  const sheet = await request("fifo-b/attendance?date=2025-01-04");
  expect(await sheet.json()).toMatchObject({ summary: { absent: 0, holidays: 1 } });
  const correctionPath = `http://localhost/api/projects/fifo-b/attendance/${holidayRecord.entries[0]!.id}`;
  const correctHoliday = (body: object) => app.request(correctionPath, {
    method: "PATCH", headers, body: JSON.stringify(body),
  }, env);
  expect((await correctHoliday({ session: "ABSENT", payHoliday: true, changeReason: "Wrong status" })).status).toBe(422);
  const paidHoliday = await correctHoliday({ session: "HOLIDAY", payHoliday: true, changeReason: "Record eligible holiday wage" });
  expect(paidHoliday.status).toBe(200);
  expect(await paidHoliday.json()).toMatchObject({ correctedRecord: { baseWagePaise: 10000, totalWagePaise: 10000 } });
  expect((await attendance("fifo-b", "2025-01-04", "UNMARKED")).status).toBe(409);
  const deletePaidHoliday = await app.request(correctionPath, { method: "DELETE", headers, body: "{}" }, env);
  expect(deletePaidHoliday.status, await deletePaidHoliday.clone().text()).toBe(409);
  expect((await attendance("fifo-b", "2025-01-04", "HOLIDAY", 500)).status).toBe(200);
  const paidHolidayStatement = await labourRecords("wage-statement", "2025-01-04", "2025-01-04", "fifo-b");
  expect(await paidHolidayStatement.json()).toMatchObject({
    earnedPaise: 10500, rows: [{ kind: "ATTENDANCE", status: "HOLIDAY", wagePaise: 10000, overtimePaise: 500, totalPaise: 10500 }],
  });
  expect(db.prepare("SELECT change_reason, previous_wage_paise, new_wage_paise FROM labour_attendance_history WHERE attendance_id=? ORDER BY rowid LIMIT 1")
    .get(holidayRecord.entries[0]!.id)).toEqual({ change_reason: "Record eligible holiday wage", previous_wage_paise: 0, new_wage_paise: 10000 });
  expect((await pay("fifo-b", "pay-eligible-holiday", 10100, "2025-01-04")).status).toBe(201);
  expect(await lockState("fifo-b", "2025-01-04")).toBe(1);
  expect((await correctHoliday({ session: "HOLIDAY", payHoliday: false, changeReason: "Attempted reversal" })).status).toBe(409);

  const today = standardAttendanceToday();
  expect((await attendance("fifo-a", today, "FULL_DAY")).status).toBe(200);
  const fineAttendance = db.prepare("SELECT id FROM project_labour_attendance WHERE labour_id='fifo-worker' AND project_id='fifo-a' AND attendance_date=?")
    .get(today) as { id: string };
  const finePath = `http://localhost/api/projects/fifo-a/attendance/${fineAttendance.id}/fine`;
  const fineRequest = (fine: object | null) => app.request(finePath, { method: "PUT", headers, body: JSON.stringify({ fine }) }, env);
  expect((await fineRequest({ rate: 1, reason: " " })).status).toBe(422);
  const recordedFine = await fineRequest({ rate: 1, reason: "Verified workplace incident" });
  expect(recordedFine.status, await recordedFine.clone().text()).toBe(200);
  expect(await recordedFine.json()).toMatchObject({ fine: { rate: 1, recordedPaise: 5000, appliedPaise: 5000, authorizedPaise: 5000, status: "AUTHORIZED" } });
  expect(await (await quote("fifo-a", today)).json()).toMatchObject({ netPayablePaise: 16500, grossEarnedPaise: 36000, fineDeductionPaise: 5000, pendingFinePaise: 0 });
  expect((await fineRequest(null)).status).toBe(200);
  expect((await attendance("fifo-a", today, "UNMARKED")).status).toBe(200);
  expect((await attendance("fifo-a", today, "FULL_DAY")).status).toBe(200);
  const rejectedDeduction = await fineRequest({ fixedPaise: 10001, reason: "Verified workplace incident" });
  expect(await rejectedDeduction.json()).toMatchObject({ fine: { recordedPaise: 10001, appliedPaise: 0, status: "EXCEEDS_LIMIT" } });
  const applied = await fineRequest({ fixedPaise: 250, reason: "Verified workplace incident" });
  expect(applied.status, await applied.clone().text()).toBe(200);
  expect(await applied.json()).toMatchObject({ fine: { recordedPaise: 250, appliedPaise: 250, authorizedPaise: 250, deductedPaise: 0, status: "AUTHORIZED" } });
  expect(await (await quote("fifo-a", today)).json()).toMatchObject({ netPayablePaise: 21250, grossEarnedPaise: 36000, fineDeductionPaise: 250, pendingFinePaise: 0 });
  const edited = await fineRequest({ fixedPaise: 175, reason: "Verified workplace incident" });
  expect(await edited.json()).toMatchObject({ fine: { recordedPaise: 175, appliedPaise: 175, authorizedPaise: 175, deductedPaise: 0, status: "AUTHORIZED" } });
  expect(await (await quote("fifo-a", today)).json()).toMatchObject({ netPayablePaise: 21325, fineDeductionPaise: 175, pendingFinePaise: 0 });
  expect((await fineRequest(null)).status).toBe(200);
  expect(await (await quote("fifo-a", today)).json()).toMatchObject({ netPayablePaise: 21500, fineDeductionPaise: 0, pendingFinePaise: 0 });
  const reapplied = await fineRequest({ fixedPaise: 250, reason: "Verified workplace incident" });
  expect(await reapplied.json()).toMatchObject({ fine: { recordedPaise: 250, appliedPaise: 250, authorizedPaise: 250, deductedPaise: 0, status: "AUTHORIZED" } });
  expect(await (await quote("fifo-a", today)).json()).toMatchObject({ netPayablePaise: 21250, fineDeductionPaise: 250, pendingFinePaise: 0 });
  const statementWithFine = await labourRecords("wage-statement", today, today, "fifo-a");
  expect(await statementWithFine.json()).toMatchObject({ earnedPaise: 9750,
    rows: [{ kind: "ATTENDANCE", wagePaise: 10000, finePaise: 250, totalPaise: 9750, paidPaise: 0 }] });
  expect((await pay("fifo-a", "fine-net-payment", 11600, today)).status).toBe(201);
  expect(await lockState("fifo-a", today)).toBe(1);
  expect((await fineRequest(null)).status).toBe(409);
  expect(db.prepare("SELECT fine_deduction_paise AS amount FROM labour_wage_settlement_allocations WHERE attendance_id=?").get(fineAttendance.id))
    .toEqual({ amount: 250 });
  expect(db.prepare(`SELECT COUNT(*) AS total FROM labour_fine_history WHERE attendance_id=? AND labour_id='fifo-worker' AND project_id='fifo-a'`)
    .get(fineAttendance.id)).toEqual({ total: 7 });
});
