import { requestFixtureLogin } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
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
  const res = await requestFixtureLogin(app, env, { identifier, password, portal });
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

async function seedTestEnvironment(env: any) {
  const db = env.DB.raw as DatabaseSync;

  const adminId = "admin-user-001";
  const engineerId = "eng-user-002";
  const engineerEmpId = "eng-emp-002";
  const clientId = "client-user-003";
  const clientEntityId = "client-entity-003";

  const adminPassHash = await hashPassword("Admin-Pass-2026!");
  const engPassHash = await hashPassword("Eng-Pass-2026!");
  const clientPassHash = await hashPassword("Client-Pass-2026!");

  // Insert Users
  db.prepare(`
    INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
    VALUES
      (?, 'admin@tavattam.com', ?, 'SUPER_ADMIN', 'Super Admin', 0, 1),
      (?, 'engineer@tavattam.com', ?, 'SITE_ENGINEER', 'Lead Engineer', 0, 1),
      (?, 'client@example.com', ?, 'CLIENT', 'Valued Client', 0, 1)
  `).run(adminId, adminPassHash, engineerId, engPassHash, clientId, clientPassHash);

  // Insert Employee & Client
  db.prepare(`
    INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, employment_status)
    VALUES (?, 'EMP-ENG-01', ?, 'Lead Engineer', 'engineer@tavattam.com', '9876543210', 'Site Engineer', '2026-01-01', 'ACTIVE')
  `).run(engineerEmpId, engineerId);

  db.prepare(`
    INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
    VALUES (?, 'CL-001', ?, 'Valued Client', 'client@example.com', '9876543211')
  `).run(clientEntityId, clientId);

  // Insert Projects:
  // 1. Project A: Active, Agreed 10,00,000, expected completion 2026-12-31 (future)
  // 2. Project B: Active, Agreed 5,00,000, Overdue (completion 2026-01-15, past)
  // 3. Project C: Completed, Agreed 8,00,000
  // 4. Project D: Planning / Need Approval (status AWAITING_CLIENT_APPROVAL), Agreed 12,00,000
  // 5. Project E: On Hold, Agreed 6,00,000
  // 6. Project F: Cancelled, Agreed 3,00,000
  const projA = "proj-001-active";
  const projB = "proj-002-overdue";
  const projC = "proj-003-completed";
  const projD = "proj-004-approval";
  const projE = "proj-005-onhold";
  const projF = "proj-006-cancelled";

  db.prepare(`
    INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, expected_start_date, expected_completion_date, completed_at, created_by, created_at, updated_at)
    VALUES
      (?, 'PRJ-A', 'Villa Grande', 'Residential', 'Kochi, Kerala', 100000000, 'ACTIVE', '2026-01-01', '2026-12-31', NULL, ?, '2026-09-01 10:00:00', '2026-09-01 10:00:00'),
      (?, 'PRJ-B', 'Sunrise Commercial', 'Commercial', 'Ernakulam, Kerala', 50000000, 'ACTIVE', '2025-06-01', '2026-01-15', NULL, ?, '2026-09-15 10:00:00', '2026-09-15 10:00:00'),
      (?, 'PRJ-C', 'Palm Heights', 'Residential', 'Kottayam, Kerala', 80000000, 'COMPLETED', '2025-01-01', '2026-08-01', '2026-08-15', ?, '2026-08-01 10:00:00', '2026-08-15 10:00:00'),
      (?, 'PRJ-D', 'Green Valley', 'Villa', 'Thrissur, Kerala', 120000000, 'AWAITING_CLIENT_APPROVAL', '2026-10-01', '2027-04-30', NULL, ?, '2026-10-05 10:00:00', '2026-10-05 10:00:00'),
       (?, 'PRJ-E', 'Urban Studio', 'Commercial', 'Calicut, Kerala', 60000000, 'ON_HOLD', '2026-02-01', '2027-11-30', NULL, ?, '2026-09-20 10:00:00', '2026-09-20 10:00:00'),
      (?, 'PRJ-F', 'Sunset Tower', 'Commercial', 'Kochi, Kerala', 30000000, 'CANCELLED', '2026-03-01', '2026-05-30', NULL, ?, '2026-07-01 10:00:00', '2026-07-01 10:00:00')
  `).run(
    projA, adminId,
    projB, adminId,
    projC, adminId,
    projD, adminId,
    projE, adminId,
    projF, adminId,
  );

  // Link client to all projects
  for (const pid of [projA, projB, projC, projD, projE, projF]) {
    db.prepare("INSERT INTO project_clients (project_id, client_id, is_primary) VALUES (?, ?, 1)").run(pid, clientEntityId);
  }

  // Assign Engineer to projA and projB only
  db.prepare("INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by) VALUES ('asgn-1', ?, ?, 'SITE_ENGINEER', ?)").run(projA, engineerEmpId, adminId);
  db.prepare("INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by) VALUES ('asgn-2', ?, ?, 'SITE_ENGINEER', ?)").run(projB, engineerEmpId, adminId);

  // Add Accounts for Proj A
  const acctCompanyA = "acct-comp-a";
  const acctSiteA = "acct-site-a";
  db.prepare("INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise) VALUES (?, ?, 'COMPANY', 'Company Main Account', 50000000)").run(acctCompanyA, projA);
  db.prepare("INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise) VALUES (?, ?, 'EMPLOYEE', ?, 'Engineer Site Account', 20000000)").run(acctSiteA, projA, engineerEmpId);

  // Add Financial Transactions for Project A:
  // Receipts (Confirmed Client Payments):
  // Receipt 1: Sep 10, 2026 -> 3,00,000 (30,000,000 paise)
  // Receipt 2: Oct 05, 2026 -> 2,00,000 (20,000,000 paise)
  // Total Lifetime Received = 5,00,000 (50,000,000 paise)
  db.prepare(`
    INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, transaction_reference, status, receiving_account_id, submitted_by)
    VALUES
      ('rcpt-1', ?, ?, 30000000, '2026-09-10', 'BANK_TRANSFER', 'UTR-9911', 'CONFIRMED', ?, ?),
      ('rcpt-2', ?, ?, 20000000, '2026-10-05', 'UPI', 'UPI-9922', 'CONFIRMED', ?, ?)
  `).run(
    projA, clientEntityId, acctCompanyA, adminId,
    projA, clientEntityId, acctCompanyA, adminId,
  );

  // Paid Expenses for Project A:
  // Expense 1: MATERIAL (Cement): Sep 15, 2026 -> 1,50,000 (15,000,000 paise)
  // Expense 2: LABOUR: Oct 08, 2026 -> 1,00,000 (10,000,000 paise)
  // Total Lifetime Spent = 2,50,000 (25,000,000 paise)
  db.prepare(`
    INSERT INTO expenses (id, project_id, account_id, category, description, amount_paise, payment_status, expense_date, payee_name, reference, created_by)
    VALUES
      ('exp-1', ?, ?, 'MATERIAL', '500 Bags of Ultratech Cement', 15000000, 'PAID', '2026-09-15', 'Kochi Builders Supply', 'INV-CEMENT-01', ?),
      ('exp-2', ?, ?, 'LABOUR', 'Foundation masonry labor wages', 10000000, 'PAID', '2026-10-08', 'Subcontractor Murugan', 'VOUCH-LAB-01', ?)
  `).run(
    projA, acctCompanyA, adminId,
    projA, acctSiteA, adminId,
  );

  return {
    adminId,
    engineerId,
    clientId,
    projA,
    projB,
    projC,
    projD,
    projE,
    projF,
  };
}

describe("Project Overview Module Integration & Reconciliation Tests", () => {
  it("1. GET /api/projects/stats returns accurate KPI counts for all summary cards", async () => {
    const env = createTestEnv();
    await seedTestEnvironment(env);

    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Pass-2026!", "ADMIN");
    expect(admin.status).toBe(200);

    const res = await app.request(
      "http://localhost/api/projects/stats",
      {
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
        },
      },
      env,
    );
    expect(res.status).toBe(200);
    const stats = (await res.json()) as any;

    // Total Projects = 6 (A, B, C, D, E, F)
    expect(stats.totalProjects).toBe(6);
    // In Progress (ACTIVE/APPROVED) = 2 (projA, projB)
    expect(stats.inProgress).toBe(2);
    // Completed = 1 (projC)
    expect(stats.completed).toBe(1);
    // Need Approval = 1 (projD has status AWAITING_CLIENT_APPROVAL)
    expect(stats.needApproval).toBe(1);
    // On Hold = 1 (projE)
    expect(stats.onHold).toBe(1);
    // Overdue = 1 (projB expected_completion_date 2026-01-15 < current date, status ACTIVE)
    expect(stats.overdue).toBe(1);
  });

  it("2. GET /api/projects returns lifetime financial aggregates and status badges on each project", async () => {
    const env = createTestEnv();
    const seeded = await seedTestEnvironment(env);

    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Pass-2026!", "ADMIN");

    const res = await app.request(
      "http://localhost/api/projects",
      {
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
        },
      },
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.totalItems).toBe(6);

    const pA = json.items.find((p: any) => p.id === seeded.projA);
    expect(pA).toBeDefined();
    // Project A Agreed: 1,00,00,000 paise (10,00,000 INR)
    expect(pA.agreedValuePaise).toBe(100000000);
    // Received: 50,000,000 paise (5,00,000 INR)
    expect(pA.receivedPaise).toBe(50000000);
    // Spent: 25,000,000 paise (2,50,000 INR)
    expect(pA.spentPaise).toBe(25000000);
    // Balance: 50,000,000 paise (5,00,000 INR)
    expect(pA.balancePaise).toBe(50000000);
    expect(pA.isOverdue).toBe(false);
    expect(pA.hasPendingApproval).toBe(false);

    const pB = json.items.find((p: any) => p.id === seeded.projB);
    expect(pB.isOverdue).toBe(true);

    const pD = json.items.find((p: any) => p.id === seeded.projD);
    expect(pD.hasPendingApproval).toBe(true);
  });

  it("3. GET /api/projects filters correctly by status, overdue, search query, and sorting", async () => {
    const env = createTestEnv();
    await seedTestEnvironment(env);
    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Pass-2026!", "ADMIN");

    // Filter by OVERDUE
    const overdueRes = await app.request(
      "http://localhost/api/projects?status=OVERDUE",
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    const overdueJson = (await overdueRes.json()) as any;
    expect(overdueJson.items.length).toBe(1);
    expect(overdueJson.items[0].name).toBe("Sunrise Commercial");

    // Filter by NEED_APPROVAL
    const approvalRes = await app.request(
      "http://localhost/api/projects?status=NEED_APPROVAL",
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    const approvalJson = (await approvalRes.json()) as any;
    expect(approvalJson.items.length).toBe(1);
    expect(approvalJson.items[0].name).toBe("Green Valley");

    // Search by address or keyword
    const searchRes = await app.request(
      "http://localhost/api/projects?q=Ernakulam",
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    const searchJson = (await searchRes.json()) as any;
    expect(searchJson.items.length).toBe(1);
    expect(searchJson.items[0].name).toBe("Sunrise Commercial");

    // Sorting by HIGHEST_VALUE
    const sortRes = await app.request(
      "http://localhost/api/projects?sort=HIGHEST_VALUE",
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    const sortJson = (await sortRes.json()) as any;
    expect(sortJson.items[0].agreedValuePaise).toBeGreaterThanOrEqual(sortJson.items[1].agreedValuePaise);
    expect(sortJson.items[0].name).toBe("Green Valley"); // 12,00,000 INR
  });

  it("highlights and filters projects with stage completions awaiting admin approval", async () => {
    const env = createTestEnv();
    const seeded = await seedTestEnvironment(env);
    const db = env.DB.raw as DatabaseSync;
    const stageId = "stage-awaiting-admin";
    const submissionId = "submission-awaiting-admin";

    db.prepare(`
      INSERT INTO project_stages (id, project_id, name_snapshot, sequence, status)
      VALUES (?, ?, 'Foundation', 1, 'ACTIVE')
    `).run(stageId, seeded.projA);
    db.prepare(`
      INSERT INTO stage_completion_submissions
        (id, project_id, project_stage_id, submitted_by, actual_completion_date, remarks, status, idempotency_key)
      VALUES (?, ?, ?, ?, '2026-11-20', 'Ready for review', 'AWAITING_APPROVAL', ?)
    `).run(submissionId, seeded.projA, stageId, seeded.engineerId, crypto.randomUUID());

    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Pass-2026!", "ADMIN");
    const headers = { Cookie: `tavattam_session=${admin.cookie}` };

    const listRes = await app.request("http://localhost/api/projects", { headers }, env);
    const list = (await listRes.json()) as any;
    const project = list.items.find((item: any) => item.id === seeded.projA);
    expect(project.hasPendingApproval).toBe(true);
    expect(project.pendingAdminApprovalsCount).toBe(1);

    const statsRes = await app.request("http://localhost/api/projects/stats", { headers }, env);
    expect(((await statsRes.json()) as any).needApproval).toBe(2);

    const filterRes = await app.request(
      "http://localhost/api/projects?status=NEED_APPROVAL",
      { headers },
      env,
    );
    const filtered = (await filterRes.json()) as any;
    expect(filtered.items.map((item: any) => item.id)).toContain(seeded.projA);

    db.prepare("UPDATE stage_completion_submissions SET status = 'APPROVED' WHERE id = ?").run(submissionId);
    const refreshedRes = await app.request("http://localhost/api/projects", { headers }, env);
    const refreshed = (await refreshedRes.json()) as any;
    const refreshedProject = refreshed.items.find((item: any) => item.id === seeded.projA);
    expect(refreshedProject.hasPendingApproval).toBe(false);
    expect(refreshedProject.pendingAdminApprovalsCount).toBe(0);
  });

  it("4. GET /api/projects/:projectId/financial-overview reconciles lifetime and period figures", async () => {
    const env = createTestEnv();
    const seeded = await seedTestEnvironment(env);
    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Pass-2026!", "ADMIN");

    // Query for October 2026 (THIS_MONTH with explicit date boundaries 2026-10-01 to 2026-10-31)
    const res = await app.request(
      `http://localhost/api/projects/${seeded.projA}/financial-overview?startDate=2026-10-01&endDate=2026-10-31&preset=CUSTOM`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;

    // Lifetime
    expect(data.overview.agreedValuePaise).toBe(100000000);
    expect(data.overview.lifetimeReceivedPaise).toBe(50000000);
    expect(data.overview.lifetimeSpentPaise).toBe(25000000);
    expect(data.overview.remainingContractPaise).toBe(50000000);

    // In Period (October only):
    // Receipt 2 was on Oct 05 -> 20,000,000 paise
    expect(data.overview.periodReceivedPaise).toBe(20000000);
    // Expense 2 was on Oct 08 -> 10,000,000 paise
    expect(data.overview.periodSpentPaise).toBe(10000000);
    // Period Net Cash Flow -> 10,000,000 paise
    expect(data.overview.periodNetCashFlowPaise).toBe(10000000);

    // Cash flow opening position = Net cash flow before Oct 01:
    // Sep Receipt: 30,000,000 − Sep Expense: 15,000,000 = 15,000,000 opening
    expect(data.cashFlow.openingCashPositionPaise).toBe(15000000);
    // Closing position = Opening (15,000,000) + Period Net (10,000,000) = 25,000,000
    expect(data.cashFlow.closingCashPositionPaise).toBe(25000000);
  });

  it("5. GET /api/projects/:projectId/payments-breakdown returns transactions matching received totals", async () => {
    const env = createTestEnv();
    const seeded = await seedTestEnvironment(env);
    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Pass-2026!", "ADMIN");

    const res = await app.request(
      `http://localhost/api/projects/${seeded.projA}/payments-breakdown?preset=ALL_TIME`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;

    expect(json.summary.lifetimeReceivedPaise).toBe(50000000);
    expect(json.summary.lifetimeCount).toBe(2);
    expect(json.summary.outstandingReceivablePaise).toBe(50000000);
    expect(json.items.length).toBe(2);

    // Reconciliation check: sum of items equals summary total
    const itemSum = json.items.reduce((acc: number, item: any) => acc + item.amountPaise, 0);
    expect(itemSum).toBe(json.summary.lifetimeReceivedPaise);
  });

  it("6. GET /api/projects/:projectId/expenses-breakdown calculates dynamic category percentages and sums", async () => {
    const env = createTestEnv();
    const seeded = await seedTestEnvironment(env);
    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Pass-2026!", "ADMIN");

    const res = await app.request(
      `http://localhost/api/projects/${seeded.projA}/expenses-breakdown?preset=ALL_TIME`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;

    expect(json.summary.lifetimeSpentPaise).toBe(25000000);
    expect(json.items.length).toBe(2);

    // Total of category amounts matches total spent
    const catSum = json.summary.categoryBreakdown.reduce((acc: number, c: any) => acc + c.amountPaise, 0);
    expect(catSum).toBe(json.summary.lifetimeSpentPaise);

    // Percentages sum to 100%
    const pctSum = json.summary.categoryBreakdown.reduce((acc: number, c: any) => acc + c.percentageOfTotal, 0);
    expect(Math.round(pctSum)).toBe(100);
  });

  it("7. GET /api/projects/:projectId/cash-flow calculates running balance accurately", async () => {
    const env = createTestEnv();
    const seeded = await seedTestEnvironment(env);
    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Pass-2026!", "ADMIN");

    const res = await app.request(
      `http://localhost/api/projects/${seeded.projA}/cash-flow?preset=ALL_TIME`,
      { headers: { Cookie: `tavattam_session=${admin.cookie}` } },
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;

    expect(json.summary.openingCashPositionPaise).toBe(0); // All time has 0 opening
    expect(json.summary.periodReceivedPaise).toBe(50000000);
    expect(json.summary.periodSpentPaise).toBe(25000000);
    expect(json.summary.netCashMovementPaise).toBe(25000000);
    expect(json.summary.closingCashPositionPaise).toBe(25000000);

    // Check running balance on chronological entries
    expect(json.entries.length).toBe(4);
    const lastEntry = json.entries[json.entries.length - 1];
    expect(lastEntry.runningBalancePaise).toBe(json.summary.closingCashPositionPaise);
  });

  it("8. Access Control: Clients are forbidden from internal expense breakdown and cash flow", async () => {
    const env = createTestEnv();
    const seeded = await seedTestEnvironment(env);

    const client = await loginHelper(env, "client@example.com", "Client-Pass-2026!", "CLIENT");
    expect(client.status).toBe(200);

    // Expenses breakdown forbidden for client
    const expRes = await app.request(
      `http://localhost/api/projects/${seeded.projA}/expenses-breakdown`,
      { headers: { Cookie: `tavattam_session=${client.cookie}` } },
      env,
    );
    expect(expRes.status).toBe(403);

    // Cash flow forbidden for client
    const cfRes = await app.request(
      `http://localhost/api/projects/${seeded.projA}/cash-flow`,
      { headers: { Cookie: `tavattam_session=${client.cookie}` } },
      env,
    );
    expect(cfRes.status).toBe(403);

    // Client CAN view their payments breakdown
    const payRes = await app.request(
      `http://localhost/api/projects/${seeded.projA}/payments-breakdown`,
      { headers: { Cookie: `tavattam_session=${client.cookie}` } },
      env,
    );
    expect(payRes.status).toBe(200);
  });

  it("9. Cross-project scoping: Site Engineer only sees assigned projects in stats and list", async () => {
    const env = createTestEnv();
    await seedTestEnvironment(env);

    const eng = await loginHelper(env, "engineer@tavattam.com", "Eng-Pass-2026!", "EMPLOYEE");
    expect(eng.status).toBe(200);

    // Engineer was only assigned to projA and projB
    const statsRes = await app.request(
      "http://localhost/api/projects/stats",
      { headers: { Cookie: `tavattam_session=${eng.cookie}` } },
      env,
    );
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as any;
    expect(stats.totalProjects).toBe(2);

    const listRes = await app.request(
      "http://localhost/api/projects",
      { headers: { Cookie: `tavattam_session=${eng.cookie}` } },
      env,
    );
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as any;
    expect(list.totalItems).toBe(2);
  });
});
