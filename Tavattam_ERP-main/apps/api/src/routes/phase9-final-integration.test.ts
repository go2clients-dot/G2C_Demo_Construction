import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { sha256 } from "../lib/crypto";
import { FinancialReportsService } from "../services/financial-reports.service";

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
    prepare(query: string): any {
      return {
        _query: query,
        _bindings: [] as any[],
        bind(...values: any[]) {
          const s = Object.create(this);
          s._bindings = values.map((v: any) =>
            typeof v === "boolean" ? (v ? 1 : 0) : v === undefined ? null : v,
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

async function createAuthHeaders(env: any, userId: string) {
  const token = `token-${userId}`;
  const csrfToken = `csrf-${userId}`;
  const tokenHash = await sha256(`${token}:${env.SESSION_PEPPER}`);
  (env.DB.raw as DatabaseSync).exec(`
    INSERT OR REPLACE INTO sessions (id, user_id, token_hash, csrf_token, expires_at, last_seen_at)
    VALUES ('sess-${userId}', '${userId}', '${tokenHash}', '${csrfToken}', '2030-01-01 00:00:00', '2026-10-28 12:00:00');
  `);
  return {
    Cookie: `tavattam_session=${token}`,
    "X-CSRF-Token": csrfToken,
  };
}

describe("Phase 9: Final Integration & Ledger Reconciliation Suite", () => {
  it("Scenario A & B: Labour wages & multi-project attendance allocation on same day", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;

    const adminId = "admin-p9";
    const projA = "proj-p9-a";
    const projB = "proj-p9-b";
    const labourer1 = "lab-p9-1";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
      VALUES ('${adminId}', 'admin@p9.test', 'hash', 'SUPER_ADMIN', 'Super Admin', 0, 1);

      INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES
        ('${projA}', 'PRJ-A', 'Project Alpha', 'Residential', 'Kochi', 'ACTIVE', 50000000, '${adminId}'),
        ('${projB}', 'PRJ-B', 'Project Beta', 'Residential', 'Kozhikode', 'ACTIVE', 50000000, '${adminId}');

      -- Labourer with daily wage ₹1,000 (100000 paise), OT rate 150%
      INSERT INTO labours (id, name, age, phone_number, labour_type, daily_wage_paise, overtime_percentage, status, created_by)
      VALUES ('${labourer1}', 'Raman K', 35, '9876543210', 'MASON', 100000, 150, 'ACTIVE', '${adminId}');

      -- Assign to Project A and Project B
      INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by)
      VALUES
        ('lpa-1', '${labourer1}', '${projA}', '${adminId}'),
        ('lpa-2', '${labourer1}', '${projB}', '${adminId}');

      -- Scenario B: Same day 2026-10-15:
      -- Morning attendance at Project A (attendance_session=MORNING): 50000 paise
      -- Afternoon attendance at Project B (attendance_session=AFTERNOON): 50000 paise
      INSERT INTO project_labour_attendance (id, labour_id, project_id, attendance_date, attendance_session, daily_wage_paise_snapshot, base_wage_paise, total_wage_paise, recorded_by)
      VALUES
        ('att-1', '${labourer1}', '${projA}', '2026-10-15', 'MORNING', 100000, 50000, 50000, '${adminId}'),
        ('att-2', '${labourer1}', '${projB}', '2026-10-15', 'AFTERNOON', 100000, 50000, 50000, '${adminId}');

      -- Scenario A: Full day + Overtime at Project A on 2026-10-16:
      -- FULL_DAY: 100000 paise + 2 hours OT at 150% = 100000 + 37500 = 137500 paise
      INSERT INTO project_labour_attendance (id, labour_id, project_id, attendance_date, attendance_session, overtime_hours, daily_wage_paise_snapshot, base_wage_paise, overtime_wage_paise, total_wage_paise, recorded_by)
      VALUES
        ('att-3', '${labourer1}', '${projA}', '2026-10-16', 'FULL_DAY', 2, 100000, 100000, 37500, 137500, '${adminId}');
    `);

    const headers = await createAuthHeaders(env, adminId);
    const service = new FinancialReportsService(env.DB, { id: adminId, role: "SUPER_ADMIN" });
    const filter = { startDate: "2026-01-01", endDate: "2026-12-31" };

    const report = await service.getLabourFinancialReport(filter);
    expect(report.summary.totalEarnedWagesPaise).toBe(237500); // 50000 + 50000 + 137500 = 237500 paise
    expect(report.items.length).toBe(2); // One entry for Raman at Proj A, one at Proj B

    const itemA = report.items.find(i => i.projectId === projA);
    const itemB = report.items.find(i => i.projectId === projB);

    expect(itemA?.totalEarnedWagesPaise).toBe(187500); // 50000 + 137500
    expect(itemB?.totalEarnedWagesPaise).toBe(50000);  // 50000

    // API check
    const res = await app.request("http://localhost/api/reports/labour", { method: "GET", headers }, env);
    expect(res.status).toBe(200);
    const json = await res.json() as any;
    expect(json.summary.totalEarnedWagesPaise).toBe(237500);
  });

  it("Scenario C & D: Partial labour payment, advances, and recovery without expense duplication", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;
    const adminId = "admin-cd";
    const projId = "proj-cd";
    const labourerId = "lab-cd";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
      VALUES ('${adminId}', 'admin@cd.test', 'hash', 'SUPER_ADMIN', 'Super Admin', 0, 1);

      INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES ('${projId}', 'PRJ-CD', 'Project CD', 'Residential', 'Kochi', 'ACTIVE', 50000000, '${adminId}');

      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise)
      VALUES ('acc-cd', '${projId}', 'COMPANY', 'Main Account', 10000000);

      INSERT INTO labours (id, name, age, phone_number, labour_type, daily_wage_paise, overtime_percentage, status, created_by)
      VALUES ('${labourerId}', 'Suresh Mason', 30, '9876543211', 'MASON', 100000, 150, 'ACTIVE', '${adminId}');

      INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by)
      VALUES ('lpa-cd', '${labourerId}', '${projId}', '${adminId}');

      -- Earned wages: 3 days full = ₹3,000 (300000 paise)
      INSERT INTO project_labour_attendance (id, labour_id, project_id, attendance_date, attendance_session, daily_wage_paise_snapshot, base_wage_paise, total_wage_paise, recorded_by)
      VALUES
        ('att-cd1', '${labourerId}', '${projId}', '2026-10-01', 'FULL_DAY', 100000, 100000, 100000, '${adminId}'),
        ('att-cd2', '${labourerId}', '${projId}', '2026-10-02', 'FULL_DAY', 100000, 100000, 100000, '${adminId}'),
        ('att-cd3', '${labourerId}', '${projId}', '2026-10-03', 'FULL_DAY', 100000, 100000, 100000, '${adminId}');

      -- Scenario D: Advance payment issued: ₹1,000 (100000 paise)
      INSERT INTO labour_payments (id, labour_id, project_id, source_account_id, amount_paise, wage_settlement_paise, advance_paise, advance_recovered_paise, payment_date, payment_mode, reference, recorded_by, idempotency_key)
      VALUES ('lp-adv', '${labourerId}', '${projId}', 'acc-cd', 100000, 0, 100000, 0, '2026-10-04', 'CASH', 'ADV-01', '${adminId}', 'idem-adv-1');

      INSERT INTO labour_advances (id, labour_id, project_id, payment_id, original_amount_paise, recovered_amount_paise, remaining_amount_paise, status, created_by)
      VALUES ('adv-1', '${labourerId}', '${projId}', 'lp-adv', 100000, 40000, 60000, 'PARTIALLY_RECOVERED', '${adminId}');

      -- Scenario C: Partial payment made:
      -- Total wage settled: ₹2,000 (200000 paise)
      -- Advance recovered: ₹400 (40000 paise)
      -- Cash paid out: ₹1,600 (160000 paise)
      INSERT INTO labour_payments (id, labour_id, project_id, source_account_id, amount_paise, wage_settlement_paise, advance_paise, advance_recovered_paise, payment_date, payment_mode, reference, recorded_by, idempotency_key)
      VALUES ('lp-1', '${labourerId}', '${projId}', 'acc-cd', 160000, 200000, 0, 40000, '2026-10-05', 'CASH', 'LP-01', '${adminId}', 'idem-lp-1');
    `);

    const service = new FinancialReportsService(env.DB, { id: adminId, role: "SUPER_ADMIN" });
    const filter = { startDate: "2026-01-01", endDate: "2026-12-31" };
    const report = await service.getLabourFinancialReport(filter);

    expect(report.summary.totalEarnedWagesPaise).toBe(300000);
    expect(report.summary.totalSettledWagesPaise).toBe(200000);
    expect(report.summary.totalPaidCashPaise).toBe(260000); // 100000 advance + 160000 cash wage
    expect(report.summary.totalAdvancesOutstandingPaise).toBe(60000);
    expect(report.summary.totalUnsettledWagesPaise).toBe(100000);
    expect(report.summary.totalNetPayablePaise).toBe(40000);
  });

  it("Scenario E: Vendor expenses, partial payments, and outstanding liabilities", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;
    const adminId = "admin-e";
    const projId = "proj-e";
    const vendorId = "ven-e";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
      VALUES ('${adminId}', 'admin@e.test', 'hash', 'SUPER_ADMIN', 'Super Admin', 0, 1);

      INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES ('${projId}', 'PRJ-E', 'Project E', 'Residential', 'Kochi', 'ACTIVE', 50000000, '${adminId}');

      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise)
      VALUES ('acc-e', '${projId}', 'COMPANY', 'Main Account', 10000000);

      INSERT INTO vendors (id, name, vendor_type, is_active, created_by)
      VALUES ('${vendorId}', 'Buildwell Cement', 'BUILDING_MATERIALS', 1, '${adminId}');

      -- Invoice 1: ₹50,000 (5000000 paise), fully paid
      INSERT INTO expenses (id, project_id, vendor_id, category, description, amount_paise, amount_paid_paise, payment_status, expense_date, created_by)
      VALUES ('exp-v1', '${projId}', '${vendorId}', 'MATERIAL', '50 Bags Cement', 5000000, 5000000, 'PAID', '2026-10-01', '${adminId}');

      -- Invoice 2: ₹30,000 (3000000 paise), partially paid (status PARTIALLY_PAID)
      INSERT INTO expenses (id, project_id, vendor_id, category, description, amount_paise, amount_paid_paise, payment_status, expense_date, created_by)
      VALUES ('exp-v2', '${projId}', '${vendorId}', 'MATERIAL', '30 Bags Cement', 3000000, 1200000, 'PARTIALLY_PAID', '2026-10-05', '${adminId}');

      -- Invoice 3: ₹20,000 (2000000 paise), unpaid (status UNPAID)
      INSERT INTO expenses (id, project_id, vendor_id, category, description, amount_paise, amount_paid_paise, payment_status, expense_date, created_by)
      VALUES ('exp-v3', '${projId}', '${vendorId}', 'MATERIAL', '20 Bags Cement', 2000000, 0, 'UNPAID', '2026-10-10', '${adminId}');

      -- Payment disbursements:
      -- ₹50,000 for exp-v1
      -- ₹12,000 for exp-v2
      INSERT INTO vendor_payments (id, expense_id, vendor_id, project_id, source_account_id, amount_paise, payment_date, payment_mode, reference, recorded_by, idempotency_key)
      VALUES
        ('vp-1', 'exp-v1', '${vendorId}', '${projId}', 'acc-e', 5000000, '2026-10-02', 'NEFT', 'VP-01', '${adminId}', 'idem-vp-1'),
        ('vp-2', 'exp-v2', '${vendorId}', '${projId}', 'acc-e', 1200000, '2026-10-06', 'NEFT', 'VP-02', '${adminId}', 'idem-vp-2');
    `);

    const service = new FinancialReportsService(env.DB, { id: adminId, role: "SUPER_ADMIN" });
    const filter = { startDate: "2026-01-01", endDate: "2026-12-31" };
    const report = await service.getVendorFinancialReport(filter);

    expect(report.summary.totalIncurredPaise).toBe(10000000);
    expect(report.summary.totalPaidPaise).toBe(6200000);
    expect(report.summary.totalOutstandingLiabilitiesPaise).toBe(3800000);
  });

  it("Scenario F: Personal-money expenses, partial reimbursements & zero expense duplication", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;
    const adminId = "admin-f";
    const supervisorId = "sup-f";
    const projId = "proj-f";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
      VALUES
        ('${adminId}', 'admin@f.test', 'hash', 'SUPER_ADMIN', 'Super Admin', 0, 1),
        ('${supervisorId}', 'sup@f.test', 'hash', 'SITE_SUPERVISOR', 'Supervisor Sam', 0, 1);

      INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES ('${projId}', 'PRJ-F', 'Project F', 'Residential', 'Kochi', 'ACTIVE', 50000000, '${adminId}');

      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise)
      VALUES ('acc-f', '${projId}', 'COMPANY', 'Main Account', 10000000);

      -- Supervisor pays ₹5,000 (500000 paise) personal money:
      INSERT INTO reimbursement_claims (id, project_id, requester_user_id, category, description, amount_paise, amount_reimbursed_paise, expense_date, status, reimbursement_status, receipt_r2_key, receipt_file_name, receipt_content_type, receipt_size_bytes, idempotency_key)
      VALUES ('rc-1', '${projId}', '${supervisorId}', 'SITE_PURCHASE', 'Hardware and tools', 500000, 200000, '2026-10-01', 'APPROVED', 'PARTIALLY_REIMBURSED', 'r2-key', 'receipt.pdf', 'application/pdf', 1024, 'idem-rc-1');

      -- Expense record linked to reimbursement claim
      INSERT INTO expenses (id, project_id, category, description, amount_paise, settlement_type, reimbursement_claim_id, payment_status, expense_date, created_by)
      VALUES ('exp-rc1', '${projId}', 'SITE_PURCHASE', 'Hardware and tools (Personal)', 500000, 'PERSONAL_REIMBURSEMENT', 'rc-1', 'PAID', '2026-10-01', '${supervisorId}');

      -- Partial reimbursement payment of ₹2,000
      INSERT INTO reimbursement_payments (id, reimbursement_claim_id, project_id, source_account_id, amount_paise, payment_date, payment_mode, reference, recorded_by, idempotency_key)
      VALUES ('rp-1', 'rc-1', '${projId}', 'acc-f', 200000, '2026-10-05', 'UPI', 'RP-01', '${adminId}', 'idem-rp-1');
    `);

    const service = new FinancialReportsService(env.DB, { id: adminId, role: "SUPER_ADMIN" });
    const filter = { startDate: "2026-01-01", endDate: "2026-12-31" };
    const report = await service.getSupervisorReimbursementsReport(filter);

    expect(report.summary.totalClaimedPaise).toBe(500000);
    expect(report.summary.totalReimbursedPaise).toBe(200000);
    expect(report.summary.totalOutstandingLiabilityPaise).toBe(300000);
    expect(report.items[0]?.remainingLiabilityPaise).toBe(300000);
  });

  it("Scenario G: Fund transfers, conservation equation & transaction history", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;
    const adminId = "admin-g";
    const engineerId = "eng-g";
    const empId = "emp-g";
    const projId = "proj-g";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
      VALUES
        ('${adminId}', 'admin@g.test', 'hash', 'SUPER_ADMIN', 'Super Admin', 0, 1),
        ('${engineerId}', 'eng@g.test', 'hash', 'CIVIL_ENGINEER', 'Engineer Eric', 0, 1);

      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, salary_paise, joining_date, employment_status)
      VALUES ('${empId}', 'EMP-ENG-G', '${engineerId}', 'Engineer Eric', 'eng@g.test', '9876543212', 'Site Engineer', 5000000, '2026-01-01', 'ACTIVE');

      INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES ('${projId}', 'PRJ-G', 'Project G', 'Residential', 'Kochi', 'ACTIVE', 50000000, '${adminId}');

      -- Accounts: Company Bank (₹60,000) and Engineer Custody (₹40,000)
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise)
      VALUES
        ('acc-co', '${projId}', 'COMPANY', NULL, 'Company Bank', 6000000),
        ('acc-eng', '${projId}', 'CIVIL_ENGINEER', '${empId}', 'Eric Site Wallet', 4000000);

      -- Transfer: ₹40,000 from Company to Engineer (CONFIRMED)
      INSERT INTO fund_transfers (id, project_id, from_account_id, to_account_id, amount_paise, transfer_date, payment_mode, reference, status, initiated_by, decided_by, idempotency_key)
      VALUES ('trf-1', '${projId}', 'acc-co', 'acc-eng', 4000000, '2026-10-01', 'BANK_TRANSFER', 'TRF-01', 'CONFIRMED', '${adminId}', '${adminId}', 'idem-trf-1');

      -- Ledger entries for transfer: 1 Debit, 1 Credit (net = 0)
      INSERT INTO ledger_entries (id, account_id, project_id, direction, transaction_type, reference_type, reference_id, amount_paise, description, created_by)
      VALUES
        ('le-trf-dr', 'acc-co', '${projId}', 'DEBIT', 'INTERNAL_TRANSFER', 'fund_transfers', 'trf-1', 4000000, 'Transfer to wallet', '${adminId}'),
        ('le-trf-cr', 'acc-eng', '${projId}', 'CREDIT', 'INTERNAL_TRANSFER', 'fund_transfers', 'trf-1', 4000000, 'Transfer from bank', '${adminId}');
    `);

    const service = new FinancialReportsService(env.DB, { id: adminId, role: "SUPER_ADMIN" });
    const filter = { startDate: "2026-01-01", endDate: "2026-12-31" };
    const report = await service.getFundTransfersReport(filter);

    expect(report.summary.totalConfirmedPaise).toBe(4000000);
    expect(report.summary.confirmedCount).toBe(1);
    expect(report.summary.pendingCount).toBe(0);
    expect(report.items[0]?.fromAccountName).toBe("Company Bank");
    expect(report.items[0]?.toAccountName).toBe("Eric Site Wallet");
  });

  it("Scenario H, I & K: Stage/department reporting, multi-project allocations, and full ledger reconciliation", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;
    const adminId = "admin-hik";
    const projId = "proj-hik";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
      VALUES ('${adminId}', 'admin@hik.test', 'hash', 'SUPER_ADMIN', 'Super Admin', 0, 1);

      INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES ('${projId}', 'PRJ-HIK', 'Project HIK', 'Residential', 'Kochi', 'ACTIVE', 50000000, '${adminId}');

      INSERT INTO clients (id, client_code, full_name, email, contact_number)
      VALUES ('clt-hik', 'CLT-HIK', 'Client HIK', 'client@hik.test', '9876543219');

      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES ('${projId}', 'clt-hik', 1);

      INSERT INTO departments (id, name, code, description, is_active)
      VALUES
        ('dept-str', 'Structural Work', 'STR', '', 1),
        ('dept-fin', 'Finishing Work', 'FIN', '', 1);

      INSERT INTO expense_types (id, name, code, description, is_active)
      VALUES
        ('et-cem', 'Cement & Concrete', 'ET-CEM', '', 1),
        ('et-tms', 'Tiles & Marble', 'ET-TMS', '', 1);

      INSERT INTO expense_type_departments (expense_type_id, department_id)
      VALUES
        ('et-cem', 'dept-str'),
        ('et-tms', 'dept-fin');

      INSERT INTO project_stages (id, project_id, name_snapshot, sequence, status)
      VALUES
        ('stg-fnd', '${projId}', 'Foundation', 1, 'IN_PROGRESS'),
        ('stg-sup', '${projId}', 'Superstructure', 2, 'LOCKED');

      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise)
      VALUES ('acc-hik', '${projId}', 'COMPANY', 'HIK Account', 2000000);

      -- Inflows received: ₹50,000 (5000000 paise)
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES ('pay-hik', '${projId}', 'clt-hik', 5000000, '2026-10-01', 'BANK_TRANSFER', 'CONFIRMED', '${adminId}');

      INSERT INTO ledger_entries (id, account_id, project_id, direction, transaction_type, reference_type, reference_id, amount_paise, description, created_by)
      VALUES
        ('le-hik-in', 'acc-hik', '${projId}', 'CREDIT', 'CLIENT_PAYMENT', 'client_payment_submissions', 'pay-hik', 5000000, 'Payment from client', '${adminId}'),
        ('le-exp-1', 'acc-hik', '${projId}', 'DEBIT', 'SITE_EXPENSE', 'expenses', 'exp-str', 2000000, 'Foundation expense', '${adminId}'),
        ('le-exp-2', 'acc-hik', '${projId}', 'DEBIT', 'SITE_EXPENSE', 'expenses', 'exp-fin', 1000000, 'Tiles expense', '${adminId}');

      -- Department and stage expenses
      INSERT INTO expenses (id, project_id, expense_type_id, project_stage_id, category, description, amount_paise, payment_status, expense_date, created_by)
      VALUES
        ('exp-str', '${projId}', 'et-cem', 'stg-fnd', 'MATERIAL', 'Foundation concrete', 2000000, 'PAID', '2026-10-02', '${adminId}'),
        ('exp-fin', '${projId}', 'et-tms', 'stg-sup', 'MATERIAL', 'Marble tiles', 1000000, 'PAID', '2026-10-03', '${adminId}');
    `);

    const service = new FinancialReportsService(env.DB, { id: adminId, role: "SUPER_ADMIN" });
    const filter = { startDate: "2026-01-01", endDate: "2026-12-31" };
    const details = await service.getProjectFinancialDetails(projId, filter);

    expect(details.departmentBreakdown?.length).toBe(2);
    const strDept = details.departmentBreakdown?.find(d => d.departmentName === "Structural Work");
    expect(strDept?.amountPaise).toBe(2000000);

    expect(details.stageBreakdown?.length).toBe(2);
    const fndStage = details.stageBreakdown?.find(s => s.stageName === "Foundation");
    expect(fndStage?.amountPaise).toBe(2000000);

    const recon = await service.getLedgerReconciliationReport(filter);
    expect(recon.isReconciled).toBe(true);
    expect(recon.summary.checksPassedCount).toBe(recon.summary.checksTotalCount);
  });

  it("Scenario J: Strict role-based permissions and access boundaries", async () => {
    const env = createTestEnv();
    const db = env.DB.raw as DatabaseSync;

    const adminId = "user-admin";
    const engineerId = "user-engineer";
    const supervisorId = "user-supervisor";
    const clientId = "user-client";
    const otherEmpId = "user-other";
    const engEmpId = "emp-engineer";
    const supEmpId = "emp-supervisor";
    const projAlpha = "proj-alpha";
    const projBeta = "proj-beta";

    db.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
      VALUES
        ('${adminId}', 'admin@perm.test', 'hash', 'SUPER_ADMIN', 'Super Admin', 0, 1),
        ('${engineerId}', 'engineer@perm.test', 'hash', 'CIVIL_ENGINEER', 'Civil Engineer', 0, 1),
        ('${supervisorId}', 'supervisor@perm.test', 'hash', 'SITE_SUPERVISOR', 'Site Supervisor', 0, 1),
        ('${clientId}', 'client@perm.test', 'hash', 'CLIENT', 'Client User', 0, 1),
        ('${otherEmpId}', 'other@perm.test', 'hash', 'EMPLOYEE', 'Other Staff', 0, 1);

      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, salary_paise, joining_date, employment_status)
      VALUES
        ('${engEmpId}', 'EMP-ENG-J', '${engineerId}', 'Civil Engineer', 'engineer@perm.test', '9876543213', 'Engineer', 5000000, '2026-01-01', 'ACTIVE'),
        ('${supEmpId}', 'EMP-SUP-J', '${supervisorId}', 'Site Supervisor', 'supervisor@perm.test', '9876543214', 'Supervisor', 4000000, '2026-01-01', 'ACTIVE');

      INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES
        ('${projAlpha}', 'PRJ-ALP', 'Project Alpha', 'Residential', 'Kochi', 'ACTIVE', 50000000, '${adminId}'),
        ('${projBeta}', 'PRJ-BET', 'Project Beta', 'Residential', 'Kozhikode', 'ACTIVE', 50000000, '${adminId}');

      -- Assign engineer to Project Alpha only
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea-1', '${projAlpha}', '${engEmpId}', 'CIVIL_ENGINEER', '${adminId}');

      -- Assign supervisor to Project Beta only
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('pea-2', '${projBeta}', '${supEmpId}', 'SITE_SUPERVISOR', '${adminId}');
    `);

    // 1. Super Admin: full access (200) to summary and company reconciliation
    const adminHeaders = await createAuthHeaders(env, adminId);
    const resAdminRec = await app.request("http://localhost/api/reports/reconciliation", { method: "GET", headers: adminHeaders }, env);
    expect(resAdminRec.status).toBe(200);

    // 2. Client: forbidden (403) from internal company financial endpoints
    const clientHeaders = await createAuthHeaders(env, clientId);
    const resClient = await app.request("http://localhost/api/reports/summary", { method: "GET", headers: clientHeaders }, env);
    expect(resClient.status).toBe(403);

    const resClientRec = await app.request("http://localhost/api/reports/reconciliation", { method: "GET", headers: clientHeaders }, env);
    expect(resClientRec.status).toBe(403);

    // 3. Other unauthorized employee: forbidden (403)
    const otherHeaders = await createAuthHeaders(env, otherEmpId);
    const resOther = await app.request("http://localhost/api/reports/summary", { method: "GET", headers: otherHeaders }, env);
    expect(resOther.status).toBe(403);

    // 4. Civil Engineer: Can access assigned Project Alpha, but forbidden (403) from unassigned Project Beta
    const engineerHeaders = await createAuthHeaders(env, engineerId);
    const resEngAlpha = await app.request(`http://localhost/api/reports/projects/${projAlpha}`, { method: "GET", headers: engineerHeaders }, env);
    expect(resEngAlpha.status).toBe(200);

    const resEngBeta = await app.request(`http://localhost/api/reports/projects/${projBeta}`, { method: "GET", headers: engineerHeaders }, env);
    expect(resEngBeta.status).toBe(403);

    // 5. Site Supervisor: Has no reports.read permission, receives 403 on internal reports
    const supHeaders = await createAuthHeaders(env, supervisorId);
    const resSup = await app.request(`http://localhost/api/reports/summary`, { method: "GET", headers: supHeaders }, env);
    expect(resSup.status).toBe(403);
  });
});
