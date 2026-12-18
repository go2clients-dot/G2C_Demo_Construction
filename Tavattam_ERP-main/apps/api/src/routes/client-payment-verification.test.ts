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
    "0022_construction_stage_progress_evidence.sql",
    "0023_project_tasks_and_daily_updates.sql",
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

function createMockR2() {
  const store = new Map<string, { body: ArrayBuffer; customMetadata?: any; httpMetadata?: any }>();
  return {
    async put(key: string, value: any, options?: any) {
      const arrayBuffer = value instanceof ArrayBuffer ? value : await new Response(value).arrayBuffer();
      store.set(key, {
        body: arrayBuffer,
        customMetadata: options?.customMetadata,
        httpMetadata: options?.httpMetadata,
      });
      return { key, size: arrayBuffer.byteLength };
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        key,
        body: new Response(item.body).body,
        customMetadata: item.customMetadata,
        httpMetadata: item.httpMetadata,
      };
    },
  };
}

function createTestEnv() {
  const mockDb = createMockD1();
  const mockR2 = createMockR2();
  return {
    DB: mockDb as any,
    DOCUMENTS: mockR2 as any,
    DOCUMENT_BUCKET: mockR2 as any,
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
  if (!res.ok) {
    throw new Error(`Login failed (${res.status}): ${await res.text()}`);
  }
  const body = (await res.json()) as any;
  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  return { user: body.user, cookie, csrfToken: body.csrfToken };
}

async function setupScenario(env: any) {
  const db = env.DB.raw as DatabaseSync;
  const passwordHash = await hashPassword("SecurePass2026!");

  // Admin user
  const adminUserId = "usr-admin-1";
  db.prepare(`
    INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
    VALUES (?, 'admin@tavattam.com', ?, 'SUPER_ADMIN', 'Admin User', 0, 1)
  `).run(adminUserId, passwordHash);

  // Client user
  const clientUserId = "usr-client-1";
  const clientId = "client-karthick-1";
  db.prepare(`
    INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
    VALUES (?, 'karthick@client.com', ?, 'CLIENT', 'Karthick Client', 0, 1)
  `).run(clientUserId, passwordHash);
  db.prepare(`
    INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
    VALUES (?, 'CL-001', ?, 'Karthick', 'karthick@client.com', '9876543210')
  `).run(clientId, clientUserId);

  // Employee (Supervisor - unauthorized for admin approval)
  const supUserId = "usr-sup-1";
  const supEmpId = "emp-sup-1";
  db.prepare(`
    INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
    VALUES (?, 'supervisor@tavattam.com', ?, 'SITE_SUPERVISOR', 'Site Supervisor', 0, 1)
  `).run(supUserId, passwordHash);
  db.prepare(`
    INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
    VALUES (?, 'EMP-001', ?, 'Supervisor Emp', 'supervisor@tavattam.com', '9876543211', 'Site Supervisor', '2026-01-01')
  `).run(supEmpId, supUserId);

  // Project: Alldo House
  // Agreed Value: ₹50,00,000 (500000000 paise)
  const projectId = "proj-alldo-house";
  db.prepare(`
    INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by)
    VALUES (?, 'PRJ-ALLDO', 'Alldo House', 'Residential Project', 'RESIDENTIAL', 'Chennai', 500000000, 'ACTIVE', ?)
  `).run(projectId, adminUserId);

  db.prepare(`
    INSERT INTO project_clients (project_id, client_id, is_primary)
    VALUES (?, ?, 1)
  `).run(projectId, clientId);

  // Company financial account for Alldo House
  const companyAccountId = "fa-company-alldo";
  db.prepare(`
    INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
    VALUES (?, ?, 'COMPANY', NULL, 'Company account', 0, 0)
  `).run(companyAccountId, projectId);

  // Client payment submission:
  // Amount: ₹30,00,000 (300000000 paise)
  // Method: BANK_TRANSFER
  // Date: 2026-11-05
  // Destination: COMPANY
  // Status: PENDING_CONFIRMATION
  const paymentId = "pay-client-30l";
  db.prepare(`
    INSERT INTO client_payment_submissions (
      id, project_id, client_id, amount_paise, payment_date, payment_mode,
      transaction_reference, status, notes, intended_recipient_type,
      intended_recipient_employee_id, submitted_by
    ) VALUES (
      ?, ?, ?, 300000000, '2026-11-05', 'BANK_TRANSFER',
      'UTR987654321', 'PENDING_CONFIRMATION', 'Advance installment', 'COMPANY',
      NULL, ?
    )
  `).run(paymentId, projectId, clientId, clientUserId);

  return {
    adminUserId,
    clientId,
    clientUserId,
    supUserId,
    projectId,
    companyAccountId,
    paymentId,
  };
}

describe("Client Payment Confirmation and Admin Dashboard Verification", () => {
  it("1. Pending client payment appears on Admin Dashboard across projects", async () => {
    const env = createTestEnv();
    const fix = await setupScenario(env);
    const admin = await loginHelper(env, "admin@tavattam.com", "SecurePass2026!", "ADMIN");

    const res = await app.request(
      "http://localhost/api/admin/pending-client-payments",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.items).toHaveLength(1);

    const p = body.items[0];
    expect(p.id).toBe(fix.paymentId);
    expect(p.projectName).toBe("Alldo House");
    expect(p.clientName).toBe("Karthick");
    expect(p.amountPaise).toBe(300000000); // ₹30,00,000
    expect(p.paymentMode).toBe("BANK_TRANSFER");
    expect(p.paymentDate).toBe("2026-11-05");
    expect(p.transactionReference).toBe("UTR987654321");
    expect(p.intendedRecipientType).toBe("COMPANY");
    expect(p.status).toBe("PENDING_CONFIRMATION");
    expect(p.receivingAccountId).toBe(fix.companyAccountId);
  });

  it("2. Unauthorized users cannot access pending client payments or approve payments", async () => {
    const env = createTestEnv();
    const fix = await setupScenario(env);
    const sup = await loginHelper(env, "supervisor@tavattam.com", "SecurePass2026!", "EMPLOYEE");

    // Supervisor attempts to fetch admin pending payments -> 403
    const getRes = await app.request(
      "http://localhost/api/admin/pending-client-payments",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${sup.cookie}`,
          "X-CSRF-Token": sup.csrfToken,
        },
      },
      env,
    );
    expect(getRes.status).toBe(403);

    // Supervisor attempts to confirm payment -> 403 (does not have payments.approve)
    const postRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/payments/${fix.paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${sup.cookie}`,
          "X-CSRF-Token": sup.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Unauthorized attempt",
        }),
      },
      env,
    );
    expect(postRes.status).toBe(403);
  });

  it("3. Project details endpoint includes both holderType and accountType", async () => {
    const env = createTestEnv();
    const fix = await setupScenario(env);
    const admin = await loginHelper(env, "admin@tavattam.com", "SecurePass2026!", "ADMIN");

    const res = await app.request(
      `http://localhost/api/projects/${fix.projectId}`,
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.accounts).toBeDefined();
    expect(body.accounts.length).toBeGreaterThanOrEqual(1);

    const compAcc = body.accounts.find((a: any) => a.id === fix.companyAccountId);
    expect(compAcc).toBeDefined();
    expect(compAcc.holderType).toBe("COMPANY");
    expect(compAcc.accountType).toBe("COMPANY");
  });

  it("4. Confirm Receipt resolves Company Account destination correctly and updates financial ledger exactly once", async () => {
    const env = createTestEnv();
    const fix = await setupScenario(env);
    const admin = await loginHelper(env, "admin@tavattam.com", "SecurePass2026!", "ADMIN");
    const db = env.DB.raw as DatabaseSync;

    // Verify initial state
    const accBefore = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.companyAccountId) as any;
    expect(accBefore.available_paise).toBe(0);

    // Confirm receipt without manually passing receivingAccountId (tests auto-resolution)
    const confirmRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/payments/${fix.paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Payment verified by authorized receiver",
        }),
      },
      env,
    );

    expect(confirmRes.status).toBe(200);
    const confirmBody = (await confirmRes.json()) as any;
    expect(confirmBody.status).toBe("CONFIRMED");

    // 1. Verify payment status is CONFIRMED and receiving_account_id is recorded
    const paymentRow = db.prepare("SELECT * FROM client_payment_submissions WHERE id=?").get(fix.paymentId) as any;
    expect(paymentRow.status).toBe("CONFIRMED");
    expect(paymentRow.receiving_account_id).toBe(fix.companyAccountId);
    expect(paymentRow.decided_by).toBe(fix.adminUserId);
    expect(paymentRow.decided_at).not.toBeNull();

    // 2. Verify Company Account balance increased by exactly ₹30,00,000 (300000000 paise)
    const accAfter = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.companyAccountId) as any;
    expect(accAfter.available_paise).toBe(300000000);

    // 3. Verify exactly one ledger entry was created
    const ledgerRows = db.prepare("SELECT * FROM ledger_entries WHERE reference_id=?").all(fix.paymentId) as any[];
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0].transaction_type).toBe("CLIENT_COLLECTION");
    expect(ledgerRows[0].direction).toBe("CREDIT");
    expect(ledgerRows[0].amount_paise).toBe(300000000);
    expect(ledgerRows[0].account_id).toBe(fix.companyAccountId);
    expect(ledgerRows[0].project_id).toBe(fix.projectId);

    // 4. Verify duplicate confirmation is rejected
    const dupRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/payments/${fix.paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Duplicate attempt",
        }),
      },
      env,
    );
    expect(dupRes.status).toBe(409);

    // 5. Verify pending payments list is now empty
    const pendingRes = await app.request(
      "http://localhost/api/admin/pending-client-payments",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
      },
      env,
    );
    const pendingBody = (await pendingRes.json()) as any;
    expect(pendingBody.items).toHaveLength(0);

    // 6. Verify payments breakdown figures:
    // Agreed Value: ₹50,00,000
    // Confirmed Received: ₹30,00,000
    // Outstanding: ₹20,00,000
    const breakdownRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/payments-breakdown?preset=ALL_TIME`,
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
      },
      env,
    );
    expect(breakdownRes.status).toBe(200);
    const breakdown = (await breakdownRes.json()) as any;
    expect(breakdown.summary.agreedValuePaise).toBe(500000000);
    expect(breakdown.summary.lifetimeReceivedPaise).toBe(300000000);
    expect(breakdown.summary.outstandingReceivablePaise).toBe(200000000);
  });

  it("5. Missing receiving account initialization: safely initializes company account when missing", async () => {
    const env = createTestEnv();
    const fix = await setupScenario(env);
    const db = env.DB.raw as DatabaseSync;

    // Delete company account to simulate legacy project where initialization was missed
    db.prepare("DELETE FROM financial_accounts WHERE id=?").run(fix.companyAccountId);

    const admin = await loginHelper(env, "admin@tavattam.com", "SecurePass2026!", "ADMIN");

    const confirmRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/payments/${fix.paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Payment verified by admin on legacy project",
        }),
      },
      env,
    );

    expect(confirmRes.status).toBe(200);

    // Verify company account was safely initialized and credited
    const acc = db.prepare("SELECT * FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY'").get(fix.projectId) as any;
    expect(acc).toBeDefined();
    expect(acc.available_paise).toBe(300000000);
  });

  it("6. Rejection/dispute workflow works: preserves audit reason and does not mark confirmed or credit account", async () => {
    const env = createTestEnv();
    const fix = await setupScenario(env);
    const admin = await loginHelper(env, "admin@tavattam.com", "SecurePass2026!", "ADMIN");
    const db = env.DB.raw as DatabaseSync;

    const rejectRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/payments/${fix.paymentId}/reject`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Transaction reference UTR987654321 not found in bank statement",
        }),
      },
      env,
    );

    expect(rejectRes.status).toBe(200);

    // Verify status is REJECTED
    const payment = db.prepare("SELECT * FROM client_payment_submissions WHERE id=?").get(fix.paymentId) as any;
    expect(payment.status).toBe("REJECTED");
    expect(payment.decision_reason).toBe("Transaction reference UTR987654321 not found in bank statement");

    // Verify account balance was NOT changed
    const acc = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.companyAccountId) as any;
    expect(acc.available_paise).toBe(0);

    // Verify NO ledger entry was created
    const ledger = db.prepare("SELECT * FROM ledger_entries WHERE reference_id=?").all(fix.paymentId) as any[];
    expect(ledger).toHaveLength(0);

    // Verify removed from pending list
    const pendingRes = await app.request(
      "http://localhost/api/admin/pending-client-payments",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
      },
      env,
    );
    const pendingBody = (await pendingRes.json()) as any;
    expect(pendingBody.items).toHaveLength(0);
  });

  it("7. Operational ADMIN (role ADMIN) can also fetch pending payments and approve client payments", async () => {
    const env = createTestEnv();
    const fix = await setupScenario(env);
    const db = env.DB.raw as DatabaseSync;
    const passwordHash = await hashPassword("SecurePass2026!");

    const opAdminId = "usr-op-admin";
    db.prepare(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
      VALUES (?, 'opadmin@tavattam.com', ?, 'ADMIN', 'Operational Admin', 0, 1)
    `).run(opAdminId, passwordHash);

    db.prepare(`INSERT INTO employees
      (id, user_id, employee_code, full_name, email, contact_number, designation, salary_paise, joining_date, employment_status)
      VALUES ('emp-op-admin', ?, 'EMP-OP-ADMIN', 'Operational Admin', 'opadmin@tavattam.com', '9876543210', 'Administrator', 100000, '2026-01-01', 'ACTIVE')
    `).run(opAdminId);

    db.prepare(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('op-admin-project-assignment', ?, 'emp-op-admin', 'EMPLOYEE', ?)`
    ).run(fix.projectId, opAdminId);

    const opAdmin = await loginHelper(env, "opadmin@tavattam.com", "SecurePass2026!", "ADMIN");

    const getRes = await app.request(
      "http://localhost/api/admin/pending-client-payments",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${opAdmin.cookie}`,
          "X-CSRF-Token": opAdmin.csrfToken,
        },
      },
      env,
    );
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as any;
    expect(body.items).toHaveLength(1);

    const confirmRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/payments/${fix.paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${opAdmin.cookie}`,
          "X-CSRF-Token": opAdmin.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approved by operational admin",
        }),
      },
      env,
    );
    expect(confirmRes.status).toBe(200);
  });

  it("8. Account mismatch prevention: payment intended for COMPANY cannot be confirmed into EMPLOYEE account", async () => {
    const env = createTestEnv();
    const fix = await setupScenario(env);
    const db = env.DB.raw as DatabaseSync;

    const empAccId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES (?, ?, 'EMPLOYEE', 'emp-sup-1', 'Supervisor Account', 0, 0)
    `).run(empAccId, fix.projectId);

    const admin = await loginHelper(env, "admin@tavattam.com", "SecurePass2026!", "ADMIN");

    const confirmRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/payments/${fix.paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          receivingAccountId: empAccId,
          reason: "Invalid account redirection attempt",
        }),
      },
      env,
    );

    expect(confirmRes.status).toBe(422);
    const errBody = (await confirmRes.json()) as any;
    expect(errBody.error.code).toBe("ACCOUNT_MISMATCH");

    // Verify employee account was NOT credited
    const empAcc = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(empAccId) as any;
    expect(empAcc.available_paise).toBe(0);
  });
});
