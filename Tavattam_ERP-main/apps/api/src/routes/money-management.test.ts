import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { sha256 } from "../lib/crypto";

export function createMockD1({ currentSchema = false } = {}) {
  const db = new DatabaseSync(":memory:");
  const migrations = resolve("packages/database/migrations");
  const migrationFiles = currentSchema
    ? readdirSync(migrations).filter((file) => file.endsWith(".sql")).sort()
    : [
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
    "0037_plan_table.sql",
  ];
  for (const file of migrationFiles) {
    const content = readFileSync(
      resolve(migrations, file),
      "utf8",
    );
    if (currentSchema) db.exec("BEGIN");
    for (const stmt of content.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) db.exec(trimmed);
    }
    if (currentSchema) db.exec("COMMIT");
  }

  db.exec("INSERT INTO \"Plan\" (plan_token) VALUES ('TVT-BUSINESS@2026#X303');");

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
        async run(): Promise<{ success: boolean; meta: { changes: number } }> {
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
          if (stmt.columns().length) {
            results.push({ success: true, results: stmt.all(...s._bindings) });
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

export function createTestEnv(options?: Parameters<typeof createMockD1>[0]) {
  const mockDb = createMockD1(options);
  return {
    DB: mockDb as any,
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
    BOOTSTRAP_ADMIN_EMAIL: "admin@local.test",
    BOOTSTRAP_ADMIN_PASSWORD: "Admin-Bootstrap-2026!",
  };
}

export async function createAuthenticatedSession(
  env: any,
  role: string,
  userProps: Record<string, any> = {},
) {
  const userId = crypto.randomUUID();
  const token = crypto.randomUUID();
  const csrfToken = crypto.randomUUID();
  const tokenHash = await sha256(`${token}:${env.SESSION_PEPPER}`);

  const email = userProps.email || `${role.toLowerCase()}-${userId.slice(0, 6)}@tavattam.com`;
  const displayName = userProps.displayName || `Test ${role}`;

  env.DB.raw.prepare(`
    INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
    VALUES (?, ?, 'hash', ?, ?, 0, 1)
  `).run(userId, email, role, displayName);

  let employeeId: string | null = null;
  if (role !== "CLIENT") {
    employeeId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
      VALUES (?, ?, ?, ?, ?, '9876543210', 'Test Designation', '2026-01-01')
    `).run(employeeId, `EMP-${userId.slice(0, 5)}`, userId, displayName, email);
  }

  let clientId: string | null = null;
  if (role === "CLIENT") {
    clientId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
      VALUES (?, ?, ?, ?, ?, '9876543210')
    `).run(clientId, `CLI-${userId.slice(0, 5)}`, userId, displayName, email);
  }

  env.DB.raw.prepare(`
    INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, last_seen_at)
    VALUES (?, ?, ?, ?, datetime('now', '+1 hour'), CURRENT_TIMESTAMP)
  `).run(crypto.randomUUID(), userId, tokenHash, csrfToken);

  return {
    userId,
    employeeId,
    clientId,
    token,
    csrfToken,
    headers: {
      Cookie: `tavattam_session=${token}`,
      "X-CSRF-Token": csrfToken,
    },
  };
}

describe("Money Management API & Logic", () => {
  it("enforces administrative access (allows ADMIN and SUPER_ADMIN, rejects CLIENT and SITE_SUPERVISOR with 403)", async () => {
    const env = createTestEnv();

    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const supervisor = await createAuthenticatedSession(env, "SITE_SUPERVISOR");

    // Admin should succeed (200)
    const adminRes = await app.request("/api/money-management/summary", {
      headers: admin.headers,
    }, env);
    expect(adminRes.status).toBe(200);

    // Client should be forbidden (403)
    const clientRes = await app.request("/api/money-management/summary", {
      headers: client.headers,
    }, env);
    expect(clientRes.status).toBe(403);

    // Site Supervisor should be forbidden (403)
    const supervisorRes = await app.request("/api/money-management/summary", {
      headers: supervisor.headers,
    }, env);
    expect(supervisorRes.status).toBe(403);
  });

  it("calculates summary metrics and accurately excludes pending/rejected client payments", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");

    // Create client
    const clientId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO clients (id, client_code, full_name, email, contact_number)
      VALUES (?, 'CLI-001', 'Acme Corporation', 'acme@test.com', '9876543210')
    `).run(clientId);

    // Project 1: Contract = ₹50,00,000 (5,000,000 * 100 = 500,000,000 paise)
    const proj1Id = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES (?, 'PRJ-001', 'Commercial Tower', 'Commercial', '123 Main St', 500000000, 'ACTIVE', ?)
    `).run(proj1Id, admin.userId);

    env.DB.raw.prepare(`
      INSERT INTO project_clients (project_id, client_id, is_primary) VALUES (?, ?, 1)
    `).run(proj1Id, clientId);

    // Create Company Account for Project 1
    const compAccount1Id = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company Account', 150000000, 0)
    `).run(compAccount1Id, proj1Id);

    // Payments on Project 1:
    // 1. Confirmed payment = ₹15,00,000 (150,000,000 paise)
    env.DB.raw.prepare(`
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES (?, ?, ?, 150000000, '2026-03-01', 'BANK_TRANSFER', 'CONFIRMED', ?)
    `).run(crypto.randomUUID(), proj1Id, clientId, admin.userId);

    // 2. Pending submission = ₹5,00,000 (50,000,000 paise) - MUST NOT increase received amount
    env.DB.raw.prepare(`
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES (?, ?, ?, 50000000, '2026-03-05', 'UPI', 'PENDING_CONFIRMATION', ?)
    `).run(crypto.randomUUID(), proj1Id, clientId, admin.userId);

    // 3. Rejected payment = ₹2,00,000 (20,000,000 paise) - MUST NOT increase received amount
    env.DB.raw.prepare(`
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES (?, ?, ?, 20000000, '2026-03-02', 'CHEQUE', 'REJECTED', ?)
    `).run(crypto.randomUUID(), proj1Id, clientId, admin.userId);

    // Project 2: Contract = ₹30,00,000 (300,000,000 paise), zero payments
    const proj2Id = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES (?, 'PRJ-002', 'Residential Villa', 'Residential', '456 Hill Rd', 300000000, 'ACTIVE', ?)
    `).run(proj2Id, admin.userId);

    // Employee custody account and fund transfer on Project 1
    const engineer = await createAuthenticatedSession(env, "CIVIL_ENGINEER");
    const engAccountId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES (?, ?, 'EMPLOYEE', ?, 'Engineer Custody', 25000000, 0)
    `).run(engAccountId, proj1Id, engineer.employeeId);

    // Confirmed Fund Transfer from Company to Employee = ₹2,50,000 (25,000,000 paise)
    const transferId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO fund_transfers (id, project_id, from_account_id, to_account_id, amount_paise, transfer_date, payment_mode, status, idempotency_key, initiated_by)
      VALUES (?, ?, ?, ?, 25000000, '2026-03-02', 'BANK_TRANSFER', 'CONFIRMED', ?, ?)
    `).run(transferId, proj1Id, compAccount1Id, engAccountId, crypto.randomUUID(), admin.userId);

    // Fetch Summary
    const summaryRes = await app.request("/api/money-management/summary", {
      headers: admin.headers,
    }, env);
    expect(summaryRes.status).toBe(200);
    const summary = await summaryRes.json<any>();

    // Total Contract: 50,00,000 + 30,00,000 = ₹80,00,000 (800,000,000 paise)
    expect(summary.totalContractValuePaise).toBe(800000000);

    // Total Confirmed Receipts: only the ₹15,00,000 payment (150,000,000 paise)
    expect(summary.totalReceivedPaise).toBe(150000000);

    // Outstanding: 800,000,000 - 150,000,000 = 650,000,000 paise (₹65,00,000)
    expect(summary.totalOutstandingPaise).toBe(650000000);

    // Total Allocated to Employees: ₹2,50,000 (25,000,000 paise)
    expect(summary.totalAllocatedToEmployeesPaise).toBe(25000000);

    // Unallocated Funds: ₹15,00,000 in Company Account 1
    expect(summary.totalUnallocatedFundsPaise).toBe(150000000);

    // Custody Balance: ₹2,50,000 in Engineer Account
    expect(summary.totalEmployeeCustodyBalancePaise).toBe(25000000);

    expect(summary.totalProjectCount).toBe(2);
    expect(summary.activeProjectCount).toBe(2);
  });

  it("lists projects with correct outstanding receivable and payment status (PARTIALLY_PAID vs UNPAID vs OVERPAID)", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");

    const clientId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO clients (id, client_code, full_name, email, contact_number)
      VALUES (?, 'CLI-002', 'Stark Industries', 'tony@stark.com', '9876543210')
    `).run(clientId);

    // Project: Agreed = 10,00,000 (100,000,000 paise)
    const projId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES (?, 'PRJ-100', 'Stark Tower Renovation', 'Commercial', 'New York', 100000000, 'ACTIVE', ?)
    `).run(projId, admin.userId);

    env.DB.raw.prepare(`
      INSERT INTO project_clients (project_id, client_id, is_primary) VALUES (?, ?, 1)
    `).run(projId, clientId);

    // Check initially when 0 received -> UNPAID
    let listRes = await app.request("/api/money-management/projects?q=Stark", {
      headers: admin.headers,
    }, env);
    let listData = await listRes.json<any>();
    expect(listData.items.length).toBe(1);
    expect(listData.items[0].paymentStatus).toBe("UNPAID");
    expect(listData.items[0].outstandingReceivablePaise).toBe(100000000);
    expect(listData.items[0].isOverpaid).toBe(false);

    // Record partial confirmed payment of 4,00,000 (40,000,000 paise) -> PARTIALLY_PAID
    const pay1Id = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES (?, ?, ?, 40000000, '2026-03-01', 'BANK_TRANSFER', 'CONFIRMED', ?)
    `).run(pay1Id, projId, clientId, admin.userId);

    listRes = await app.request("/api/money-management/projects?q=Stark", {
      headers: admin.headers,
    }, env);
    listData = await listRes.json<any>();
    expect(listData.items[0].paymentStatus).toBe("PARTIALLY_PAID");
    expect(listData.items[0].totalReceivedPaise).toBe(40000000);
    expect(listData.items[0].outstandingReceivablePaise).toBe(60000000);

    // Record second payment of 7,00,000 (70,000,000 paise) -> Total = 11,00,000 (110,000,000 paise) > 10,00,000 -> OVERPAID
    const pay2Id = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, submitted_by)
      VALUES (?, ?, ?, 70000000, '2026-03-10', 'BANK_TRANSFER', 'CONFIRMED', ?)
    `).run(pay2Id, projId, clientId, admin.userId);

    listRes = await app.request("/api/money-management/projects?q=Stark", {
      headers: admin.headers,
    }, env);
    listData = await listRes.json<any>();
    expect(listData.items[0].paymentStatus).toBe("OVERPAID");
    expect(listData.items[0].isOverpaid).toBe(true);
    expect(listData.items[0].overpaymentPaise).toBe(10000000);
    expect(listData.items[0].outstandingReceivablePaise).toBe(0);
  });

  it("returns deep project financial breakdown in /api/money-management/projects/:projectId", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");

    const clientId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO clients (id, client_code, full_name, email, contact_number)
      VALUES (?, 'CLI-003', 'Wayne Enterprises', 'bruce@wayne.com', '9876543210')
    `).run(clientId);

    const projId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, client_budget_paise, estimated_cost_paise, status, created_by)
      VALUES (?, 'PRJ-300', 'Batcave HQ', 'Infrastructure', 'Gotham', 200000000, 220000000, 180000000, 'ACTIVE', ?)
    `).run(projId, admin.userId);

    env.DB.raw.prepare(`
      INSERT INTO project_clients (project_id, client_id, is_primary) VALUES (?, ?, 1)
    `).run(projId, clientId);

    const compAccId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company Main Account', 80000000, 10000000)
    `).run(compAccId, projId);

    // Confirmed payment
    env.DB.raw.prepare(`
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, transaction_reference, notes, status, submitted_by)
      VALUES (?, ?, ?, 100000000, '2026-03-01', 'BANK_TRANSFER', 'UTR123456', 'Initial payment', 'CONFIRMED', ?)
    `).run(crypto.randomUUID(), projId, clientId, admin.userId);

    // Pending payment
    env.DB.raw.prepare(`
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, transaction_reference, notes, status, submitted_by)
      VALUES (?, ?, ?, 50000000, '2026-03-15', 'UPI', 'UPI987654', 'Second milestone submission', 'PENDING_CONFIRMATION', ?)
    `).run(crypto.randomUUID(), projId, clientId, admin.userId);

    const detailRes = await app.request(`/api/money-management/projects/${projId}`, {
      headers: admin.headers,
    }, env);
    expect(detailRes.status).toBe(200);

    const detail = await detailRes.json<any>();
    expect(detail.project.name).toBe("Batcave HQ");
    expect(detail.client.name).toBe("Wayne Enterprises");
    expect(detail.contract.agreedValuePaise).toBe(200000000);
    expect(detail.clientPayments.totalReceivedPaise).toBe(100000000);
    expect(detail.clientPayments.totalPendingPaise).toBe(50000000);
    expect(detail.clientPayments.outstandingPaise).toBe(100000000);
    expect(detail.clientPayments.confirmedHistory.length).toBe(1);
    expect(detail.clientPayments.pendingSubmissions.length).toBe(1);
    expect(detail.availableFunds.companyAccountAvailablePaise).toBe(80000000);
    expect(detail.availableFunds.companyAccountReservedPaise).toBe(10000000);
    expect(detail.availableFunds.availableForFutureTransfersPaise).toBe(70000000);
  });

  it("supports employee fund requests foundation and funds reservation upon approval", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const engineer = await createAuthenticatedSession(env, "CIVIL_ENGINEER");

    // Create project
    const projId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES (?, 'PRJ-400', 'Metro Expansion', 'Infrastructure', 'Station 4', 500000000, 'ACTIVE', ?)
    `).run(projId, admin.userId);

    // Assign engineer to project
    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'CIVIL_ENGINEER', ?)
    `).run(crypto.randomUUID(), projId, engineer.employeeId, admin.userId);

    // Create Company Project Account with ₹5,00,000 available (50,000,000 paise)
    const compAccId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company Account', 50000000, 0)
    `).run(compAccId, projId);

    // 1. Submit employee fund request for ₹1,50,000 (15,000,000 paise)
    const createReqRes = await app.request("/api/money-management/fund-requests", {
      method: "POST",
      headers: {
        ...admin.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        projectId: projId,
        employeeId: engineer.employeeId,
        requestedAmountPaise: 15000000,
        purpose: "Urgent site materials and emergency labour petty cash",
      }),
    }, env);
    expect(createReqRes.status).toBe(201);
    const createdReq = await createReqRes.json<any>();
    expect(createdReq.status).toBe("PENDING");
    const requestId = createdReq.id;

    // 2. Before approval, available unallocated funds remain ₹5,00,000
    let accountRow = env.DB.raw.prepare(
      "SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?",
    ).get(compAccId);
    expect(accountRow.available_paise).toBe(50000000);
    expect(accountRow.reserved_paise).toBe(0);

    // 3. Admin approves request for ₹1,50,000
    const reviewRes = await app.request(`/api/money-management/fund-requests/${requestId}/review`, {
      method: "POST",
      headers: {
        ...admin.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        decision: "APPROVE",
        approvedAmountPaise: 15000000,
        reason: "Approved by Site Operations Manager",
      }),
    }, env);
    expect(reviewRes.status).toBe(200);
    const reviewData = await reviewRes.json<any>();
    expect(reviewData.status).toBe("APPROVED");

    // 4. After approval, available unreserved funds decrease by ₹1,50,000 and reserved_paise increases by ₹1,50,000
    accountRow = env.DB.raw.prepare(
      "SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?",
    ).get(compAccId);
    expect(accountRow.available_paise).toBe(35000000);
    expect(accountRow.reserved_paise).toBe(15000000);

    // 5. Verify the request record in database
    const reqInDb = env.DB.raw.prepare(
      "SELECT status, approved_amount_paise, reviewed_by FROM employee_fund_requests WHERE id = ?",
    ).get(requestId);
    expect(reqInDb.status).toBe("APPROVED");
    expect(reqInDb.approved_amount_paise).toBe(15000000);
    expect(reqInDb.reviewed_by).toBe(admin.userId);
  });

  it("loads project details cleanly when project has zero transactions (no client, no payments, no accounts, no transfers)", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");

    const projId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES (?, 'PRJ-ZERO', 'Empty Project', 'Residential', 'Nowhere', 100000000, 'DRAFT', ?)
    `).run(projId, admin.userId);

    const res = await app.request(`/api/money-management/projects/${projId}`, {
      headers: admin.headers,
    }, env);
    expect(res.status).toBe(200);

    const data = await res.json<any>();
    expect(data.project.id).toBe(projId);
    expect(data.project.name).toBe("Empty Project");
    expect(data.client.name).toBe("No Client Assigned");
    expect(data.contract.agreedValuePaise).toBe(100000000);
    expect(data.clientPayments.totalReceivedPaise).toBe(0);
    expect(data.clientPayments.outstandingPaise).toBe(100000000);
    expect(data.clientPayments.confirmedHistory).toEqual([]);
    expect(data.clientPayments.pendingSubmissions).toEqual([]);
    expect(data.employeeAllocations.totalAllocatedPaise).toBe(0);
    expect(data.employeeAllocations.transfers).toEqual([]);
    expect(data.employeeAllocations.accounts).toEqual([]);
    expect(data.employeeAllocations.fundRequests).toEqual([]);
    expect(data.availableFunds.companyAccountAvailablePaise).toBe(0);
    expect(data.availableFunds.availableForFutureTransfersPaise).toBe(0);
  });

  it("loads project details cleanly even when employee_fund_requests table does not exist", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");

    const projId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES (?, 'PRJ-NOTBL', 'Project Without Request Table', 'Commercial', 'City', 50000000, 'ACTIVE', ?)
    `).run(projId, admin.userId);

    // Drop the employee_fund_requests table to simulate unmigrated environment
    env.DB.raw.exec("DROP TABLE IF EXISTS employee_fund_requests");

    const res = await app.request(`/api/money-management/projects/${projId}`, {
      headers: admin.headers,
    }, env);
    expect(res.status).toBe(200);

    const data = await res.json<any>();
    expect(data.project.name).toBe("Project Without Request Table");
    expect(data.employeeAllocations.fundRequests).toEqual([]);
  });

  it("returns 404 PROJECT_NOT_FOUND when project ID does not exist", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");

    const res = await app.request("/api/money-management/projects/48195a3f-452c-49ce-afb2-1eccd2452bf", {
      headers: admin.headers,
    }, env);
    expect(res.status).toBe(404);
    const data = await res.json<any>();
    expect(data.error.code).toBe("PROJECT_NOT_FOUND");
    expect(data.error.message).toBe("Project not found");
  });

  it("blocks non-administrative roles with 403 on /projects/:projectId", async () => {
    const env = createTestEnv();
    const client = await createAuthenticatedSession(env, "CLIENT");
    const supervisor = await createAuthenticatedSession(env, "SITE_SUPERVISOR");

    const res1 = await app.request("/api/money-management/projects/any-id", {
      headers: client.headers,
    }, env);
    expect(res1.status).toBe(403);

    const res2 = await app.request("/api/money-management/projects/any-id", {
      headers: supervisor.headers,
    }, env);
    expect(res2.status).toBe(403);
  });
});
