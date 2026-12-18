import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { sha256 } from "../lib/crypto";
import { FinancialReportsService } from "../services/financial-reports.service";
import { createExpenseReport } from "../services/expense-reporting.service";
import { PLAN_TOKENS } from "../services/plan-validator.service";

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

  db.exec(`CREATE TABLE IF NOT EXISTS "Plan" (plan_token TEXT NOT NULL);`);
  db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BUSINESS}');`);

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
          if (/^\s*(SELECT|WITH|PRAGMA)/i.test(s._query)) {
            results.push({ results: stmt.all(...s._bindings) });
          } else {
            stmt.run(...s._bindings);
            results.push({ success: true });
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

async function loginHelper(
  env: any,
  identifier: string,
  password: string,
  portal?: "ADMIN" | "EMPLOYEE" | "CLIENT",
) {
  const res = await app.request(
    "http://localhost/api/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier, password, portal }),
    },
    env,
  );
  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json =
    res.status === 200
      ? ((await res.json()) as { csrfToken: string })
      : null;
  return {
    status: res.status,
    cookie,
    csrfToken: json?.csrfToken ?? "",
  };
}

describe("Financial Reports Module", () => {
  it("A. Section 17 scenario and mathematical reconciliation", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;

    // Create users: Super Admin, Accounts, Client
    const adminId = "user-admin-1";
    const accountsId = "user-accounts-1";
    const clientId = "user-client-1";
    const clientRecordId = "client-record-1";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES
        ('${adminId}', 'admin@test.com', 'hash', 'SUPER_ADMIN', 'Admin User', 0),
        ('${accountsId}', 'accounts@test.com', 'hash', 'ACCOUNTS', 'Accounts User', 0),
        ('${clientId}', 'client@test.com', 'hash', 'CLIENT', 'Client User', 0);

      INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
      VALUES ('${clientRecordId}', 'CLT-01', '${clientId}', 'Client Alpha', 'client@test.com', '9876543210');
    `);

    // Scenario from Section 17:
    // Project A:
    // Contract Value: ₹15,00,000 (150000000 paise)
    // Client Receipts: ₹6,00,000 (60000000 paise)
    // Paid Expenses: ₹4,10,000 (41000000 paise)
    // Expected Project Net Cash Flow: +₹1,90,000 (+19000000 paise)
    const projA = "proj-a";
    // Project B:
    // Contract Value: ₹10,00,000 (100000000 paise)
    // Client Receipts: ₹1,00,000 (10000000 paise)
    // Paid Expenses: ₹2,50,000 (25000000 paise)
    // Expected Project Net Cash Flow: −₹1,50,000 (-15000000 paise)
    const projB = "proj-b";

    db.exec(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by)
      VALUES
        ('${projA}', 'PRJ-A', 'Project Alpha Villa', 'Villa project', 'Residential', 'Kochi', 150000000, 'ACTIVE', '${adminId}'),
        ('${projB}', 'PRJ-B', 'Project Beta Tower', 'Tower project', 'Commercial', 'Kozhikode', 100000000, 'ACTIVE', '${adminId}');

      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES
        ('${projA}', '${clientRecordId}', 1),
        ('${projB}', '${clientRecordId}', 1);

      -- Financial accounts
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise)
      VALUES
        ('acc-a', '${projA}', 'COMPANY', 'Alpha Main', 19000000),
        ('acc-b', '${projB}', 'COMPANY', 'Beta Main', 0);
    `);

    // Receipts:
    // Project A receipts: ₹6,00,000 on 2026-10-05 (Confirmed)
    // Plus a PENDING payment of ₹50,000 on Project A (MUST BE EXCLUDED!)
    // Plus a REJECTED payment of ₹25,000 on Project A (MUST BE EXCLUDED!)
    // Project B receipts: ₹1,00,000 on 2026-10-10 (Confirmed)
    db.exec(`
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES
        ('pay-a1', '${projA}', '${clientRecordId}', 60000000, '2026-10-05', 'BANK_TRANSFER', 'CONFIRMED', '${adminId}'),
        ('pay-a-pending', '${projA}', '${clientRecordId}', 5000000, '2026-10-06', 'UPI', 'PENDING_CONFIRMATION', '${adminId}'),
        ('pay-a-rejected', '${projA}', '${clientRecordId}', 2500000, '2026-10-07', 'CHEQUE', 'REJECTED', '${adminId}'),
        ('pay-b1', '${projB}', '${clientRecordId}', 10000000, '2026-10-10', 'BANK_TRANSFER', 'CONFIRMED', '${adminId}');
    `);

    // Expenses:
    // Project A: ₹4,10,000 total paid:
    // - Material: ₹2,10,000
    // - Labour: ₹2,00,000
    // Plus UNPAID expense of ₹80,000 (MUST BE EXCLUDED!)
    // Project B: ₹2,50,000 total paid:
    // - Material: ₹1,50,000
    // - Transport: ₹1,00,000
    // General Company Expenses: ₹50,000 (project_id IS NULL)
    // - Office Rent: ₹50,000
    db.exec(`
      INSERT INTO expenses (id, project_id, category, description, amount_paise, payment_status, expense_date, created_by)
      VALUES
        ('exp-a1', '${projA}', 'MATERIAL', 'Cement & Steel', 21000000, 'PAID', '2026-10-08', '${adminId}'),
        ('exp-a2', '${projA}', 'LABOUR', 'Site Labour week 1', 20000000, 'PAID', '2026-10-09', '${adminId}'),
        ('exp-a-unpaid', '${projA}', 'MATERIAL', 'Upcoming Bricks', 8000000, 'UNPAID', '2026-10-11', '${adminId}'),
        ('exp-b1', '${projB}', 'MATERIAL', 'Concrete Blocks', 15000000, 'PAID', '2026-10-11', '${adminId}'),
        ('exp-b2', '${projB}', 'TRANSPORT', 'Freight & Crane', 10000000, 'PAID', '2026-10-12', '${adminId}'),
        ('exp-comp1', NULL, 'OFFICE_RENT', 'HQ Office Rent October', 5000000, 'PAID', '2026-10-02', '${adminId}');
    `);

    // Fund transfer between accounts (MUST NOT AFFECT INCOME OR EXPENSE!)
    db.exec(`
      INSERT INTO fund_transfers (id, project_id, from_account_id, to_account_id, amount_paise, transfer_date, payment_mode, status, initiated_by, idempotency_key)
      VALUES ('ft-1', '${projA}', 'acc-a', 'acc-b', 5000000, '2026-10-09', 'INTERNAL', 'CONFIRMED', '${adminId}', 'idem-1');
    `);

    const service = new FinancialReportsService(env.DB, { id: adminId, role: "SUPER_ADMIN" });
    const filter = { startDate: "2026-10-01", endDate: "2026-10-31" };

    // 1. Dashboard Summary verification
    const summary = await service.getDashboardSummary(filter);
    expect(summary.totalReceivedPaise).toBe(70000000); // ₹7,00,000
    expect(summary.projectSpentPaise).toBe(66000000);  // ₹4,10,000 + ₹2,50,000 = ₹6,60,000
    expect(summary.generalCompanySpentPaise).toBe(5000000); // ₹50,000
    expect(summary.totalSpentPaise).toBe(71000000);     // ₹7,10,000
    expect(summary.netCashFlowPaise).toBe(-1000000);   // -₹10,000
    expect(summary.activeProjectsCount).toBe(2);

    // 2. Project Financial Details verification
    // Project A:
    const detailA = await service.getProjectFinancialDetails(projA, filter);
    expect(detailA.overview.agreedValuePaise).toBe(150000000); // ₹15,00,000
    expect(detailA.overview.periodReceivedPaise).toBe(60000000); // ₹6,00,000
    expect(detailA.overview.periodSpentPaise).toBe(41000000);    // ₹4,10,000
    expect(detailA.overview.periodNetCashFlowPaise).toBe(19000000); // +₹1,90,000
    expect(detailA.cashFlow.isNegative).toBe(false);

    // Project B:
    const detailB = await service.getProjectFinancialDetails(projB, filter);
    expect(detailB.overview.agreedValuePaise).toBe(100000000); // ₹10,00,000
    expect(detailB.overview.periodReceivedPaise).toBe(10000000); // ₹1,00,000
    expect(detailB.overview.periodSpentPaise).toBe(25000000);    // ₹2,50,000
    expect(detailB.overview.periodNetCashFlowPaise).toBe(-15000000); // -₹1,50,000
    expect(detailB.cashFlow.isNegative).toBe(true);
    expect(detailB.cashFlow.negativeExplanation).toContain("Recorded project spending exceeds client receipts");

    // Combined Project Net Cash Flow = +1,90,000 - 1,50,000 = +40,000
    const combinedProjectNet = detailA.overview.periodNetCashFlowPaise + detailB.overview.periodNetCashFlowPaise;
    expect(combinedProjectNet).toBe(4000000); // +₹40,000
    // After General Company Expenses (-50,000) = -10,000
    expect(combinedProjectNet - summary.generalCompanySpentPaise).toBe(summary.netCashFlowPaise);

    // 3. Expense Breakdown Verification
    const expReport = await service.getExpenseReport(filter);
    expect(expReport.summary.totalSpentPaise).toBe(71000000);

    // Identity 3: Sum of categories == totalSpentPaise
    const sumCategories = expReport.categoryBreakdown.reduce((sum, c) => sum + c.amountPaise, 0);
    expect(sumCategories).toBe(summary.totalSpentPaise);

    // Identity 2: Sum of project spend + general company spend == totalSpentPaise
    const sumProjects = expReport.projectBreakdown.reduce((sum, p) => sum + p.spentInPeriodPaise, 0);
    expect(sumProjects).toBe(summary.totalSpentPaise);

    // 4. Client Payments Breakdown Verification
    const payReport = await service.getClientPaymentReport(filter);
    // Identity 1: Sum of eligible project receipts == totalReceivedPaise
    const sumReceipts = payReport.breakdown.reduce((sum, p) => sum + p.receivedInPeriodPaise, 0);
    expect(sumReceipts).toBe(summary.totalReceivedPaise);

    // 5. Company Cash Flow Report
    const cashFlowReport = await service.getCompanyCashFlowReport(filter);
    expect(cashFlowReport.summary.totalReceivedPaise).toBe(70000000);
    expect(cashFlowReport.summary.totalSpentPaise).toBe(71000000);
    expect(cashFlowReport.summary.netCashFlowPaise).toBe(-1000000);
    expect(cashFlowReport.summary.openingBalanceAvailable).toBe(false);
  });

  it("B. Opening and closing cash position across multi-period splits", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;
    const adminId = "user-admin-split";
    const projId = "proj-split-1";
    const clientId = "client-split-1";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES
        ('${adminId}', 'admin-split@test.com', 'hash', 'ADMIN', 'Split Admin', 0),
        ('${clientId}', 'client-split@test.com', 'hash', 'CLIENT', 'Split Client', 0);

      INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
      VALUES ('client-rec-split', 'CLT-SPLIT', '${clientId}', 'Split Client', 'client-split@test.com', '9876543211');

      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('${projId}', 'PRJ-SPLIT', 'Split Project', 'Residential', 'Kochi', 200000000, 'ACTIVE', '${adminId}');

      -- Period 1 (September 2026): Receipt ₹2,00,000, Expense ₹1,20,000 -> Net +₹80,000
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES ('p1', '${projId}', 'client-rec-split', 20000000, '2026-09-15', 'BANK_TRANSFER', 'CONFIRMED', '${adminId}');
      INSERT INTO expenses (id, project_id, category, description, amount_paise, payment_status, expense_date, created_by)
      VALUES ('e1', '${projId}', 'MATERIAL', 'Foundations', 12000000, 'PAID', '2026-09-20', '${adminId}');

      -- Period 2 (October 2026): Receipt ₹1,00,000, Expense ₹1,50,000 -> Net -₹50,000
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES ('p2', '${projId}', 'client-rec-split', 10000000, '2026-10-10', 'BANK_TRANSFER', 'CONFIRMED', '${adminId}');
      INSERT INTO expenses (id, project_id, category, description, amount_paise, payment_status, expense_date, created_by)
      VALUES ('e2', '${projId}', 'LABOUR', 'Framing labour', 15000000, 'PAID', '2026-10-15', '${adminId}');
    `);

    const service = new FinancialReportsService(env.DB, { id: adminId, role: "ADMIN" });

    // Check Period 1 (September):
    const sepFilter = { startDate: "2026-09-01", endDate: "2026-09-30" };
    const sepDetail = await service.getProjectFinancialDetails(projId, sepFilter);
    expect(sepDetail.cashFlow.openingCashPositionPaise).toBe(0); // Before Sep, 0
    expect(sepDetail.cashFlow.periodReceivedPaise).toBe(20000000);
    expect(sepDetail.cashFlow.periodSpentPaise).toBe(12000000);
    expect(sepDetail.cashFlow.periodNetCashFlowPaise).toBe(8000000); // +₹80,000
    expect(sepDetail.cashFlow.closingCashPositionPaise).toBe(8000000); // Closing = Opening (0) + 80,000

    // Check Period 2 (October):
    const octFilter = { startDate: "2026-10-01", endDate: "2026-10-31" };
    const octDetail = await service.getProjectFinancialDetails(projId, octFilter);
    // Opening in October MUST EQUAL closing from September (+₹80,000)!
    expect(octDetail.cashFlow.openingCashPositionPaise).toBe(8000000); // +₹80,000
    expect(octDetail.cashFlow.periodReceivedPaise).toBe(10000000);     // ₹1,00,000
    expect(octDetail.cashFlow.periodSpentPaise).toBe(15000000);        // ₹1,50,000
    expect(octDetail.cashFlow.periodNetCashFlowPaise).toBe(-5000000);  // -₹50,000
    // Closing in October = 80,000 + (-50,000) = +30,000
    expect(octDetail.cashFlow.closingCashPositionPaise).toBe(3000000); // +₹30,000
    expect(octDetail.overview.remainingContractPaise).toBe(200000000 - (20000000 + 10000000)); // ₹20L - ₹3L = ₹17L
  });

  it("C. Paise precision and large amounts arithmetic", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;
    const adminId = "user-paise";
    const projId = "proj-paise";
    const clientId = "client-paise";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES
        ('${adminId}', 'paise@test.com', 'hash', 'ADMIN', 'Paise Admin', 0),
        ('${clientId}', 'cli-p@test.com', 'hash', 'CLIENT', 'Paise Client', 0);

      INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
      VALUES ('client-rec-paise', 'CLT-P', '${clientId}', 'Paise Client', 'cli-p@test.com', '9876543212');

      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('${projId}', 'PRJ-PAISE', 'Precision Project', 'Commercial', 'Chennai', 99999999999, 'ACTIVE', '${adminId}');

      -- ₹100.50 (10050 paise) + ₹0.10 (10 paise) + ₹0.20 (20 paise) = ₹100.80 (10080 paise)
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES
        ('p-p1', '${projId}', 'client-rec-paise', 10050, '2026-10-01', 'UPI', 'CONFIRMED', '${adminId}'),
        ('p-p2', '${projId}', 'client-rec-paise', 10, '2026-10-01', 'UPI', 'CONFIRMED', '${adminId}'),
        ('p-p3', '${projId}', 'client-rec-paise', 20, '2026-10-01', 'UPI', 'CONFIRMED', '${adminId}');
    `);

    const service = new FinancialReportsService(env.DB, { id: adminId, role: "ADMIN" });
    const summary = await service.getDashboardSummary({ startDate: "2026-10-01", endDate: "2026-10-01" });
    expect(summary.totalReceivedPaise).toBe(10080);
  });

  it("C2. Expense summary returns scoped confirmed client receipts and signed balance", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;
    const adminId = "user-expense-summary";
    const clientId = "client-expense-summary";
    const projectId = "project-expense-summary";
    const otherProjectId = "project-expense-summary-other";

    db.exec(`
      ALTER TABLE expenses ADD COLUMN payment_type TEXT DEFAULT 'EXPENSE';
      ALTER TABLE expenses ADD COLUMN payment_method TEXT;
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES ('${adminId}', 'expense-summary@test.com', 'hash', 'ADMIN', 'Expense Summary Admin', 0);
      INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
      VALUES ('${clientId}', 'CLT-EXP-SUM', '${adminId}', 'Expense Summary Client', 'client-expense-summary@test.com', '9876543213');
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES
        ('${projectId}', 'PRJ-EXP-SUM', 'Expense Summary Project', 'Commercial', 'Chennai', 1000000, 'ACTIVE', '${adminId}'),
        ('${otherProjectId}', 'PRJ-EXP-SUM-2', 'Other Expense Summary Project', 'Commercial', 'Chennai', 1000000, 'ACTIVE', '${adminId}');
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES
        ('exp-sum-confirmed', '${projectId}', '${clientId}', 10000, '2026-10-10', 'UPI', 'CONFIRMED', '${adminId}'),
        ('exp-sum-pending', '${projectId}', '${clientId}', 90000, '2026-10-11', 'UPI', 'PENDING_CONFIRMATION', '${adminId}'),
        ('exp-sum-cancelled', '${projectId}', '${clientId}', 80000, '2026-10-12', 'UPI', 'CANCELLED', '${adminId}'),
        ('exp-sum-outside-range', '${projectId}', '${clientId}', 70000, '2026-11-01', 'UPI', 'CONFIRMED', '${adminId}'),
        ('exp-sum-other-project', '${otherProjectId}', '${clientId}', 60000, '2026-10-10', 'UPI', 'CONFIRMED', '${adminId}');
      INSERT INTO expenses (id, project_id, category, description, amount_paise, payment_status, expense_date, created_by)
      VALUES ('exp-sum-expense', '${projectId}', 'MATERIAL', 'Expense summary test expense', 15000, 'UNPAID', '2026-10-15', '${adminId}');
    `);

    const report = await createExpenseReport(env.DB, {
      startDate: "2026-10-01", endDate: "2026-10-31", projectId,
    }, { projects: null, standard: true, payroll: false, labour: false, userId: adminId });
    const summary = await report.summary();

    expect(summary.clientPayments.totalReceivedPaise).toBe(10000);
    expect(summary.clientPayments.balancePaise).toBe(-5000);
  });

  it("D. Role scoping & authorization checks", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;

    const adminId = "u-admin";
    const empId = "e-engineer";
    const userIdEng = "u-engineer";
    const clientId = "u-client";
    const projAssigned = "proj-assigned";
    const projUnassigned = "proj-unassigned";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES
        ('${adminId}', 'adm@test.com', 'h', 'SUPER_ADMIN', 'Super Admin', 0),
        ('${userIdEng}', 'eng@test.com', 'h', 'SITE_ENGINEER', 'Site Eng', 0),
        ('${clientId}', 'cli@test.com', 'h', 'CLIENT', 'Client User', 0);

      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
      VALUES ('${empId}', 'EMP-01', '${userIdEng}', 'Site Eng', 'eng@test.com', '9876543210', 'Site Engineer', '2026-01-01');

      INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
      VALUES ('client-rec-d', 'CLT-D', '${clientId}', 'D Client', 'cli@test.com', '9876543213');

      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES
        ('${projAssigned}', 'P-ASG', 'Assigned Project', 'Residential', 'Kochi', 10000000, 'ACTIVE', '${adminId}'),
        ('${projUnassigned}', 'P-UNASG', 'Unassigned Project', 'Commercial', 'Kochi', 20000000, 'ACTIVE', '${adminId}');

      -- Engineer only assigned to projAssigned
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('asg-1', '${projAssigned}', '${empId}', 'SITE_ENGINEER', '${adminId}');

      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES
        ('p-asg', '${projAssigned}', 'client-rec-d', 500000, '2026-10-01', 'UPI', 'CONFIRMED', '${adminId}'),
        ('p-unasg', '${projUnassigned}', 'client-rec-d', 900000, '2026-10-01', 'UPI', 'CONFIRMED', '${adminId}');

      INSERT INTO expenses (id, project_id, category, description, amount_paise, payment_status, expense_date, created_by)
      VALUES ('e-gen', NULL, 'OFFICE_RENT', 'General HQ Rent', 100000, 'PAID', '2026-10-01', '${adminId}');
    `);

    // 1. Client user trying to query financial reports must be denied with 403
    const clientService = new FinancialReportsService(env.DB, { id: clientId, role: "CLIENT" });
    await expect(clientService.getDashboardSummary({ startDate: "2026-10-01", endDate: "2026-10-31" })).rejects.toThrow("Clients cannot access internal financial reports");

    // 2. Project-scoped engineer only sees assigned project
    const engineerService = new FinancialReportsService(env.DB, { id: userIdEng, role: "SITE_ENGINEER", employeeId: empId });
    const engSummary = await engineerService.getDashboardSummary({ startDate: "2026-10-01", endDate: "2026-10-31" });
    expect(engSummary.totalReceivedPaise).toBe(500000); // Only assigned project payment (not the 900000)
    expect(engSummary.generalCompanySpentPaise).toBe(0); // General company expense not included in scoped view
    expect(engSummary.activeProjectsCount).toBe(1);      // Only 1 assigned active project

    // Engineer trying to query unassigned project financial details must throw
    await expect(engineerService.getProjectFinancialDetails(projUnassigned, { startDate: "2026-10-01", endDate: "2026-10-31" })).rejects.toThrow("You do not have access to this project's financials");
  });

  it("E. HTTP API endpoints integration & date boundary tests", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;

    const adminId = "u-api-admin";
    const projId = "p-api-1";
    const clientId = "c-api-1";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES ('${adminId}', 'api-admin@test.com', 'h', 'SUPER_ADMIN', 'API Admin', 0);

      INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
      VALUES ('${clientId}', 'CLT-API', '${adminId}', 'API Client', 'api-client@test.com', '9876543210');

      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('${projId}', 'PRJ-API', 'API Test Villa', 'Residential', 'Kochi', 50000000, 'ACTIVE', '${adminId}');

      -- Transactions on boundary dates: 2026-10-01 and 2026-10-31
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES
        ('p-start', '${projId}', '${clientId}', 1000000, '2026-10-01', 'BANK_TRANSFER', 'CONFIRMED', '${adminId}'),
        ('p-mid', '${projId}', '${clientId}', 2000000, '2026-10-15', 'BANK_TRANSFER', 'CONFIRMED', '${adminId}'),
        ('p-end', '${projId}', '${clientId}', 3000000, '2026-10-31', 'BANK_TRANSFER', 'CONFIRMED', '${adminId}'),
        ('p-outside', '${projId}', '${clientId}', 9999999, '2026-11-01', 'BANK_TRANSFER', 'CONFIRMED', '${adminId}');

      INSERT INTO expenses (id, project_id, category, description, amount_paise, payment_status, expense_date, created_by)
      VALUES
        ('e-start', '${projId}', 'MATERIAL', 'Start expense', 500000, 'PAID', '2026-10-01', '${adminId}'),
        ('e-end', '${projId}', 'LABOUR', 'End expense', 700000, 'PAID', '2026-10-31', '${adminId}'),
        ('e-outside', '${projId}', 'MATERIAL', 'Outside expense', 8888888, 'PAID', '2026-11-01', '${adminId}');
    `);

    // Create session for admin
    const token = "mock-admin-token";
    const csrfToken = "mock-csrf-token";
    const tokenHash = await sha256(`${token}:${env.SESSION_PEPPER}`);
    db.exec(`
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, last_seen_at)
      VALUES ('sess-1', '${adminId}', '${tokenHash}', '${csrfToken}', '2030-01-01 00:00:00', '2026-10-13 12:00:00');
    `);

    const headers = {
      Cookie: `tavattam_session=${token}`,
      "X-CSRF-Token": csrfToken,
    };

    // 1. GET /api/reports/summary?preset=CUSTOM&startDate=2026-10-01&endDate=2026-10-31
    const resSummary = await app.request(
      "http://localhost/api/reports/summary?preset=CUSTOM&startDate=2026-10-01&endDate=2026-10-31",
      { method: "GET", headers },
      env,
    );
    expect(resSummary.status).toBe(200);
    const summaryData = (await resSummary.json()) as any;
    expect(summaryData.totalReceivedPaise).toBe(6000000); // 10L + 20L + 30L = 60L (p-outside excluded)
    expect(summaryData.totalSpentPaise).toBe(1200000);    // 5L + 7L = 12L (e-outside excluded)
    expect(summaryData.netCashFlowPaise).toBe(4800000);   // 60L - 12L = 48L

    // 2. GET /api/reports/client-payments
    const resPayments = await app.request(
      "http://localhost/api/reports/client-payments?preset=CUSTOM&startDate=2026-10-01&endDate=2026-10-31",
      { method: "GET", headers },
      env,
    );
    expect(resPayments.status).toBe(200);
    const paymentsData = (await resPayments.json()) as any;
    expect(paymentsData.summary.totalReceivedInPeriodPaise).toBe(6000000);
    expect(paymentsData.transactions.total).toBe(3);

    // 3. GET /api/reports/expenses
    const resExpenses = await app.request(
      "http://localhost/api/reports/expenses?preset=CUSTOM&startDate=2026-10-01&endDate=2026-10-31",
      { method: "GET", headers },
      env,
    );
    expect(resExpenses.status).toBe(200);
    const expensesData = (await resExpenses.json()) as any;
    expect(expensesData.summary.totalSpentPaise).toBe(1200000);
    expect(expensesData.categoryBreakdown.length).toBe(2);

    // 4. GET /api/reports/company-cash-flow
    const resCashFlow = await app.request(
      "http://localhost/api/reports/company-cash-flow?preset=CUSTOM&startDate=2026-10-01&endDate=2026-10-31",
      { method: "GET", headers },
      env,
    );
    expect(resCashFlow.status).toBe(200);
    const cashFlowData = (await resCashFlow.json()) as any;
    expect(cashFlowData.summary.netCashFlowPaise).toBe(4800000);
    expect(cashFlowData.summary.openingBalanceAvailable).toBe(false);

    // 5. GET /api/reports/projects/:projectId
    const resProjectDetail = await app.request(
      `http://localhost/api/reports/projects/${projId}?preset=CUSTOM&startDate=2026-10-01&endDate=2026-10-31`,
      { method: "GET", headers },
      env,
    );
    expect(resProjectDetail.status).toBe(200);
    const projDetailData = (await resProjectDetail.json()) as any;
    expect(projDetailData.project.id).toBe(projId);
    expect(projDetailData.cashFlow.periodNetCashFlowPaise).toBe(4800000);
  });

  it("F. Project Expense Report API and Role Restrictions", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;

    const adminId = "user-admin-exp";
    const employeeUserId = "user-emp-exp";
    const employeeRecordId = "emp-record-exp";
    const proj1 = "proj-exp-1";
    const proj2 = "proj-exp-2";
    const labour1 = "lab-exp-1";

    const pwdHash = await sha256("Password123!" + env.SESSION_PEPPER);

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES
        ('${adminId}', 'admin-exp@test.com', '${pwdHash}', 'SUPER_ADMIN', 'Admin Exp', 0),
        ('${employeeUserId}', 'emp-exp@test.com', '${pwdHash}', 'EMPLOYEE', 'Employee Exp', 0);

      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, employment_status)
      VALUES ('${employeeRecordId}', 'EMP-EXP-1', '${employeeUserId}', 'Employee Exp', 'emp-exp@test.com', '9876543210', 'Site Engineer', '2026-01-01', 'ACTIVE');

      INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES
        ('${proj1}', 'PRJ-EXP-1', 'Project Lotus', 'Residential', 'Kochi', 'ACTIVE', 1000000000, '${adminId}'),
        ('${proj2}', 'PRJ-EXP-2', 'Project Rose', 'Commercial', 'Kochi', 'ACTIVE', 500000000, '${adminId}');

      -- Assign employee to proj1 only
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_at, assigned_by)
      VALUES ('pea-exp-1', '${proj1}', '${employeeRecordId}', 'ENGINEER', '2026-01-01', '${adminId}');

      -- Grant employee financial_reports module
      INSERT INTO user_module_permissions (id, user_id, module_id)
      VALUES
        ('ump-exp-1', '${employeeUserId}', 'financial_reports'),
        ('ump-exp-2', '${employeeUserId}', 'company_expenses');

      -- Add Labour
      INSERT INTO labours (id, name, phone_number, daily_wage_paise, created_by)
      VALUES ('${labour1}', 'Ramu Construction', '9876543211', 80000, '${adminId}');

      -- Add Labour Attendance on proj1
      INSERT INTO project_labour_attendance (id, labour_id, project_id, attendance_date, attendance_session, daily_wage_paise_snapshot, base_wage_paise, total_wage_paise, recorded_by)
      VALUES
        ('pla-1', '${labour1}', '${proj1}', '2026-10-05', 'FULL_DAY', 80000, 80000, 80000, '${adminId}'),
        ('pla-2', '${labour1}', '${proj1}', '2026-10-06', 'FULL_DAY', 80000, 80000, 80000, '${adminId}'),
        ('pla-holiday', '${labour1}', '${proj1}', '2026-10-08', 'HOLIDAY', 80000, 0, 0, '${adminId}');

      -- Add Labour Payment on proj1 (₹1,000 paid)
      INSERT INTO labour_payments (id, labour_id, project_id, amount_paise, wage_settlement_paise, payment_date, payment_mode, recorded_by, idempotency_key)
      VALUES ('lp-1', '${labour1}', '${proj1}', 100000, 100000, '2026-10-07', 'CASH', '${adminId}', 'idem-lp-1');

      -- Add Material Expense on proj1: ₹5,00,000 incurred, ₹3,00,000 paid
      INSERT INTO expenses (id, project_id, category, description, amount_paise, amount_paid_paise, payment_status, settlement_type, expense_date, payee_name, created_by)
      VALUES ('exp-mat-1', '${proj1}', 'MATERIAL', 'Ultratech Cement 100 bags', 50000000, 30000000, 'PARTIALLY_PAID', 'SITE_FUNDS', '2026-10-10', 'Apex Cement', '${adminId}');

      -- Add Other Expense on proj1: ₹50,000 incurred & paid
      INSERT INTO expenses (id, project_id, category, description, amount_paise, amount_paid_paise, payment_status, settlement_type, expense_date, payee_name, created_by)
      VALUES ('exp-trn-1', '${proj1}', 'TRANSPORT', 'Freight charges', 5000000, 5000000, 'PAID', 'SITE_FUNDS', '2026-10-12', 'Quick Logistics', '${adminId}');
    `);

    // Create direct sessions
    const adminToken = "mock-admin-exp-token";
    const adminCsrf = "mock-admin-exp-csrf";
    const adminTokenHash = await sha256(`${adminToken}:${env.SESSION_PEPPER}`);

    const empToken = "mock-emp-exp-token";
    const empCsrf = "mock-emp-exp-csrf";
    const empTokenHash = await sha256(`${empToken}:${env.SESSION_PEPPER}`);

    db.exec(`
      INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, last_seen_at)
      VALUES
        ('sess-admin-exp', '${adminId}', '${adminTokenHash}', '${adminCsrf}', '2030-01-01 00:00:00', '2026-10-13 12:00:00'),
        ('sess-emp-exp', '${employeeUserId}', '${empTokenHash}', '${empCsrf}', '2030-01-01 00:00:00', '2026-10-13 12:00:00');
    `);

    const adminHeaders = {
      Cookie: `tavattam_session=${adminToken}`,
      "X-CSRF-Token": adminCsrf,
    };

    const empHeaders = {
      Cookie: `tavattam_session=${empToken}`,
      "X-CSRF-Token": empCsrf,
    };

    // Admin lists projects -> sees both proj1 and proj2
    const resAdminProjects = await app.request(
      "http://localhost/api/reports/project-expense-report/projects",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(resAdminProjects.status).toBe(200);
    const adminProjData = (await resAdminProjects.json()) as any;
    expect(adminProjData.projects.length).toBe(2);

    const lotusProj = adminProjData.projects.find((p: any) => p.id === proj1);
    expect(lotusProj).toBeDefined();
    expect(lotusProj.name).toBe("Project Lotus");
    // Actual paid: 30000000 (material paid) + 5000000 (transport paid) + 100000 (labour paid) = 35100000
    expect(lotusProj.totalExpensesPaise).toBe(35100000);

    // Admin views detailed expense report for proj1
    const resAdminReport = await app.request(
      `http://localhost/api/reports/project-expense-report/${proj1}`,
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(resAdminReport.status).toBe(200);
    const reportData = (await resAdminReport.json()) as any;

    expect(reportData.project.name).toBe("Project Lotus");
    expect(reportData.summary.materialExpensesPaise).toBe(50000000);
    expect(reportData.summary.otherExpensesPaise).toBe(5000000);
    expect(reportData.summary.labourWageExpensesPaise).toBe(160000);
    expect(reportData.summary.salaryExpensesPaise).toBe(0);
    expect(reportData.summary.totalProjectExpensesPaise).toBe(50000000 + 5000000 + 160000);
    expect(reportData.summary.totalPaidExpensesPaise).toBe(30000000 + 5000000 + 100000);

    // Categories verification
    expect(reportData.categories.salary.isUnallocated).toBe(true);
    expect(reportData.categories.salary.employeeCount).toBe(1);
    expect(reportData.categories.materials.purchaseCount).toBe(1);
    expect(reportData.categories.materials.outstandingAmountPaise).toBe(20000000);
    expect(reportData.categories.materials.transactions[0].vendorName).toBe("Apex Cement");
    expect(reportData.categories.labour.labourerCount).toBe(1);
    expect(reportData.categories.labour.holidayCount).toBe(1);
    expect(reportData.categories.labour.attendanceRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ attendanceSession: "HOLIDAY", totalWagePaise: 0 }),
    ]));
    expect(reportData.categories.labour.unpaidWagesPaise).toBe(60000);
    expect(reportData.categories.other.transactionCount).toBe(1);
    expect(reportData.categories.other.subcategories[0].category).toBe("TRANSPORT");

    // 2. Employee queries
    // Employee lists projects -> only sees assigned proj1
    const resEmpProjects = await app.request(
      "http://localhost/api/reports/project-expense-report/projects",
      { method: "GET", headers: empHeaders },
      env,
    );
    expect(resEmpProjects.status).toBe(200);
    const empProjData = (await resEmpProjects.json()) as any;
    expect(empProjData.projects.length).toBe(1);
    expect(empProjData.projects[0].id).toBe(proj1);

    // Employee accesses assigned project -> 200
    const resEmpProj1 = await app.request(
      `http://localhost/api/reports/project-expense-report/${proj1}`,
      { method: "GET", headers: empHeaders },
      env,
    );
    expect(resEmpProj1.status).toBe(200);

    // Employee tries to access unassigned proj2 -> 403 Forbidden
    const resEmpProj2 = await app.request(
      `http://localhost/api/reports/project-expense-report/${proj2}`,
      { method: "GET", headers: empHeaders },
      env,
    );
    expect(resEmpProj2.status).toBe(403);

    const overviewQuery = "preset=CUSTOM&startDate=2026-10-01&endDate=2026-10-31&projectId=" + proj1;
    const adminOverview = await app.request(`http://localhost/api/expenses/overview?${overviewQuery}`, { headers: adminHeaders }, env);
    const employeeOverview = await app.request(`http://localhost/api/expenses/overview?${overviewQuery}`, { headers: empHeaders }, env);
    expect(adminOverview.status).toBe(200);
    expect(employeeOverview.status).toBe(200);
    const adminOverviewData = await adminOverview.json() as any;
    const employeeOverviewData = await employeeOverview.json() as any;
    expect(employeeOverviewData.amounts).toEqual(adminOverviewData.amounts);
    expect(employeeOverviewData.balanceBreakdown).toEqual(adminOverviewData.balanceBreakdown);
    expect(employeeOverviewData.amounts).toMatchObject({ material: 30000000, labour: 100000, other: 5000000, total: 35100000 });
  });

  async function seedReportsTestData(env: any) {
    const db = env.DB.raw as DatabaseSync;
    const adminId = "usr-adm-rep";
    const empUserId = "usr-emp-rep";
    const employeeRecordId = "emp-rec-rep";
    const proj1 = "prj-rep-1";
    const proj2 = "prj-rep-2";

    const pwdHash = await sha256("Password123!" + env.SESSION_PEPPER);
    const adminToken = "adm-rep-token";
    const adminCsrf = "adm-rep-csrf";
    const adminTokenHash = await sha256(`${adminToken}:${env.SESSION_PEPPER}`);

    const empToken = "emp-rep-token";
    const empCsrf = "emp-rep-csrf";
    const empTokenHash = await sha256(`${empToken}:${env.SESSION_PEPPER}`);

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES
        ('${adminId}', 'admin@tavattam.test', '${pwdHash}', 'SUPER_ADMIN', 'Super Admin', 0),
        ('${empUserId}', 'emp@tavattam.test', '${pwdHash}', 'EMPLOYEE', 'John Engineer', 0);

      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, employment_status, salary_paise)
      VALUES ('${employeeRecordId}', 'EMP-REP-1', '${empUserId}', 'John Engineer', 'emp@tavattam.test', '9876543210', 'Site Engineer', '2026-01-01', 'ACTIVE', 5000000);

      INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES
        ('${proj1}', 'PRJ-REP-1', 'Project Lotus', 'Residential', 'Kochi', 'ACTIVE', 200000000, '${adminId}'),
        ('${proj2}', 'PRJ-REP-2', 'Project Rose', 'Commercial', 'Kochi', 'ACTIVE', 100000000, '${adminId}');

      INSERT INTO project_stages (id, project_id, name_snapshot, sequence, status)
      VALUES
        ('stg-rep-1', '${proj1}', 'Foundation', 1, 'COMPLETED'),
        ('stg-rep-2', '${proj1}', 'Structure', 2, 'ACTIVE');

      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_at, assigned_by)
      VALUES ('pea-rep-1', '${proj1}', '${employeeRecordId}', 'ENGINEER', '2026-01-01', '${adminId}');

      INSERT INTO user_module_permissions (id, user_id, module_id)
      VALUES ('ump-rep-1', '${empUserId}', 'financial_reports');

      INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
      VALUES ('cli-rep-1', 'CLI-REP-1', '${adminId}', 'Client Corp', 'client@rep.test', '9998887776');

      INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, last_seen_at)
      VALUES
        ('sess-adm-rep', '${adminId}', '${adminTokenHash}', '${adminCsrf}', '2030-01-01 00:00:00', '2026-10-13 12:00:00'),
        ('sess-emp-rep', '${empUserId}', '${empTokenHash}', '${empCsrf}', '2030-01-01 00:00:00', '2026-10-13 12:00:00');

      -- Client payment on proj1 (₹1,00,000)
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, transaction_reference, status, submitted_by)
      VALUES ('cp-rep-1', '${proj1}', 'cli-rep-1', 10000000, '2026-05-01', 'NEFT', 'REF-CP-1', 'CONFIRMED', '${adminId}');

      -- Expense on proj1 (₹20,000)
      INSERT INTO expenses (id, project_id, category, description, amount_paise, amount_paid_paise, payment_status, expense_date, created_by)
      VALUES ('exp-rep-1', '${proj1}', 'MATERIAL', 'Site materials', 2000000, 2000000, 'PAID', '2026-05-02', '${adminId}');
    `);

    const adminHeaders = {
      Cookie: `tavattam_session=${adminToken}`,
      "X-CSRF-Token": adminCsrf,
    };

    const empHeaders = {
      Cookie: `tavattam_session=${empToken}`,
      "X-CSRF-Token": empCsrf,
    };

    return { adminHeaders, empHeaders, proj1, proj2, employeeRecordId, adminId, empUserId };
  }

  it("7. Project Approval Report: returns approval records, status filters, and notes missing dependencies", async () => {
    const env = createTestEnv();
    const { adminHeaders, proj1 } = await seedReportsTestData(env);

    // Insert a stage completion submission
    const subId = "scs_test_1";
    await env.DB.prepare(`
      INSERT INTO stage_completion_submissions (
        id, project_id, project_stage_id, submitted_by, actual_completion_date, remarks, status, idempotency_key, submitted_at
      ) VALUES (?, ?, 'stg-rep-1', 'usr-emp-rep', '2026-05-10', 'Stage 1 foundation ready for review', 'AWAITING_APPROVAL', 'idem_1', '2026-05-10 10:00:00')
    `).bind(subId, proj1).run();

    const res = await app.request(
      "http://localhost/api/reports/project-approvals?preset=ALL_TIME",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(res.status).toBe(200);
    const json = await res.json() as any;

    expect(json.summary.totalApprovals).toBeGreaterThanOrEqual(1);
    expect(json.missingDependencies).toBeDefined();
    expect(json.missingDependencies.length).toBeGreaterThan(0);
    expect(json.items.some((i: any) => i.id === `stage-${subId}`)).toBe(true);
    const stageItem = json.items.find((i: any) => i.id === `stage-${subId}`);
    expect(stageItem.status).toBe("PENDING");
    expect(stageItem.remarks).toBe("Stage 1 foundation ready for review");
  });

  it("7b. Basic Plan: /api/reports/project-approvals succeeds and filters out site_reviews stage completions", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;
    db.exec(`UPDATE "Plan" SET plan_token = '${PLAN_TOKENS.BASIC}'`);

    const { adminHeaders, proj1 } = await seedReportsTestData(env);

    // Insert a stage completion submission (requires site_reviews feature)
    const subId = "scs_test_basic_1";
    await env.DB.prepare(`
      INSERT INTO stage_completion_submissions (
        id, project_id, project_stage_id, submitted_by, actual_completion_date, remarks, status, idempotency_key, submitted_at
      ) VALUES (?, ?, 'stg-rep-1', 'usr-emp-rep', '2026-05-10', 'Stage 1 foundation ready for review', 'AWAITING_APPROVAL', 'idem_basic_1', '2026-05-10 10:00:00')
    `).bind(subId, proj1).run();

    // Insert a project awaiting client approval (requires projects feature, present in Basic)
    await env.DB.prepare(`
      INSERT INTO projects (
        id, project_code, name, project_type, description, address, status, agreed_value_paise, created_by, created_at
      ) VALUES ('prj-basic-appr', 'PRJ-BA-01', 'Basic Project', 'Residential', 'Desc', 'Site Address', 'AWAITING_CLIENT_APPROVAL', 15000000, 'usr-adm-rep', '2026-05-10 10:00:00')
    `).run();

    const res = await app.request(
      "http://localhost/api/reports/project-approvals?preset=ALL_TIME",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(res.status).toBe(200);
    const json = await res.json() as any;

    // Stage completion submission from unentitled site_reviews MUST be excluded on Basic Plan
    expect(json.items.some((i: any) => i.id === `stage-${subId}`)).toBe(false);

    // Project client approval from enabled projects feature MUST be included
    expect(json.items.some((i: any) => i.id === "proj-prj-basic-appr")).toBe(true);

    // Summary counts must reflect only eligible records
    expect(json.summary.totalApprovals).toBe(json.items.length);
  });

  it("8. Transaction Report: aggregates Income, Outgoing, Transfers, and Net Cash Flow", async () => {
    const env = createTestEnv();
    const { adminHeaders } = await seedReportsTestData(env);

    const res = await app.request(
      "http://localhost/api/reports/transactions?preset=ALL_TIME",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(res.status).toBe(200);
    const json = await res.json() as any;

    expect(json.summary).toBeDefined();
    expect(json.summary.totalIncomePaise).toBe(10000000);
    expect(json.summary.totalOutgoingPaise).toBe(2000000);
    expect(json.summary.netCashFlowPaise).toBe(8000000);
    expect(json.items).toBeDefined();
    expect(Array.isArray(json.items)).toBe(true);
    expect(json.items.some((i: any) => i.flowType === "INCOME")).toBe(true);
  });

  it("9. Employee Summary Report: returns attendance and payroll summaries", async () => {
    const env = createTestEnv();
    const { adminHeaders, employeeRecordId } = await seedReportsTestData(env);

    // Insert attendance for employee
    await env.DB.prepare(`
      INSERT INTO employee_attendance_records (
        id, employee_id, attendance_date, status, overtime_minutes, marked_by
      ) VALUES ('att_test_1', ?, '2026-05-02', 'PRESENT', 60, 'usr-adm-rep')
    `).bind(employeeRecordId).run();

    const res = await app.request(
      "http://localhost/api/reports/employee-summary?preset=ALL_TIME",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(res.status).toBe(200);
    const json = await res.json() as any;

    expect(json.summary.totalEmployees).toBeGreaterThanOrEqual(1);
    expect(json.summary.totalPresentDays).toBeGreaterThanOrEqual(1);
    const empItem = json.items.find((i: any) => i.id === employeeRecordId);
    expect(empItem).toBeDefined();
    expect(empItem.presentDays).toBe(1);
  });

  it("10. Project Progress Report: returns stages progress % and cost metrics", async () => {
    const env = createTestEnv();
    const { adminHeaders, proj1 } = await seedReportsTestData(env);

    const res = await app.request(
      "http://localhost/api/reports/project-progress?preset=ALL_TIME",
      { method: "GET", headers: adminHeaders },
      env,
    );
    expect(res.status).toBe(200);
    const json = await res.json() as any;

    expect(json.summary.totalProjects).toBeGreaterThanOrEqual(1);
    const proj = json.items.find((i: any) => i.id === proj1);
    expect(proj).toBeDefined();
    expect(proj.totalStages).toBe(2);
    expect(proj.completedStages).toBe(1);
    expect(proj.progressPercent).toBe(50);
    expect(proj.agreedValuePaise).toBe(200000000);
  });
});
