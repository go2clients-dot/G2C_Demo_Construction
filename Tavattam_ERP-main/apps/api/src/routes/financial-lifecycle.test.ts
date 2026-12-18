import { FinancialReportsService } from "../services/financial-reports.service";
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
          const meta = stmt.run(...s._bindings);
          results.push({ success: true, meta: { changes: Number(meta.changes ?? 0) } });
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

describe("Master Financial Management System — Full Lifecycle Integration", () => {
  async function seedMasterFixture(env: any) {
    const db = env.DB.raw as DatabaseSync;

    const adminId = crypto.randomUUID();
    const engineerUserId = crypto.randomUUID();
    const engineerEmpId = crypto.randomUUID();
    const supervisorUserId = crypto.randomUUID();
    const supervisorEmpId = crypto.randomUUID();
    const clientUserId = crypto.randomUUID();
    const clientEntityId = crypto.randomUUID();

    const otherUserId = crypto.randomUUID();
    const otherEmpId = crypto.randomUUID();

    const adminPass = await hashPassword("Admin-Master-2026!");
    const engPass = await hashPassword("Engineer-Master-2026!");
    const supPass = await hashPassword("Supervisor-Master-2026!");
    const clientPass = await hashPassword("Client-Master-2026!");
    const otherPass = await hashPassword("Other-Master-2026!");

    db.prepare(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active)
      VALUES
        (?, 'admin@tavattam.com', ?, 'SUPER_ADMIN', 'Super Admin', 0, 1),
        (?, 'engineer@tavattam.com', ?, 'CIVIL_ENGINEER', 'Er. Vignesh', 0, 1),
        (?, 'supervisor@tavattam.com', ?, 'SITE_SUPERVISOR', 'Supervisor Murugan', 0, 1),
        (?, 'client@tavattam.com', ?, 'CLIENT', 'Client Rajesh', 0, 1),
        (?, 'other@tavattam.com', ?, 'SITE_ENGINEER', 'Other Engineer', 0, 1)
    `).run(
      adminId, adminPass,
      engineerUserId, engPass,
      supervisorUserId, supPass,
      clientUserId, clientPass,
      otherUserId, otherPass,
    );

    db.prepare(`
      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date, employment_status)
      VALUES
        (?, 'EMP-CE-01', ?, 'Er. Vignesh', 'engineer@tavattam.com', '9876543201', 'Civil Engineer', '2026-01-01', 'ACTIVE'),
        (?, 'EMP-SS-01', ?, 'Supervisor Murugan', 'supervisor@tavattam.com', '9876543202', 'Site Supervisor', '2026-01-01', 'ACTIVE'),
        (?, 'EMP-OT-01', ?, 'Other Staff', 'other@tavattam.com', '9876543203', 'Site Staff', '2026-01-01', 'ACTIVE')
    `).run(
      engineerEmpId, engineerUserId,
      supervisorEmpId, supervisorUserId,
      otherEmpId, otherUserId,
    );

    db.prepare(`
      INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number)
      VALUES (?, 'CL-9901', ?, 'Rajesh Builders', 'client@tavattam.com', '9876543200')
    `).run(clientEntityId, clientUserId);

    // Create Project A & B
    const projA = crypto.randomUUID();
    const projB = crypto.randomUUID();

    db.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, expected_start_date, expected_completion_date, created_by)
      VALUES
        (?, 'TAV-001', 'Greenwood Villa', 'Residential', 'Palakkad, Kerala', 100000000, 'ACTIVE', '2026-01-01', '2026-12-31', ?),
        (?, 'TAV-002', 'Lakeview Residency', 'Residential', 'Kochi, Kerala', 50000000, 'ACTIVE', '2026-01-01', '2026-12-31', ?)
    `).run(projA, adminId, projB, adminId);

    // Link client to Project A
    db.prepare("INSERT INTO project_clients (project_id, client_id, is_primary) VALUES (?, ?, 1)").run(projA, clientEntityId);

    // Assign Engineer and Supervisor to Project A
    db.prepare("INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by) VALUES ('asgn-ce', ?, ?, 'CIVIL_ENGINEER', ?)").run(projA, engineerEmpId, adminId);
    db.prepare("INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by) VALUES ('asgn-ss', ?, ?, 'SITE_SUPERVISOR', ?)").run(projA, supervisorEmpId, adminId);

    // Setup financial accounts for Project A:
    const acctCompany = crypto.randomUUID();
    const acctEngineer = crypto.randomUUID();
    const acctSupervisor = crypto.randomUUID();

    db.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company Project Account', 10000000, 0)
    `).run(acctCompany, projA);

    db.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES
        (?, ?, 'EMPLOYEE', ?, 'Civil Engineer Account', 0, 0),
        (?, ?, 'EMPLOYEE', ?, 'Supervisor Site Account', 0, 0)
    `).run(
      acctEngineer, projA, engineerEmpId,
      acctSupervisor, projA, supervisorEmpId,
    );

    return {
      adminId,
      engineerUserId,
      engineerEmpId,
      supervisorUserId,
      supervisorEmpId,
      clientUserId,
      clientEntityId,
      otherUserId,
      projA,
      projB,
      acctCompany,
      acctEngineer,
      acctSupervisor,
    };
  }

  it("Test 1 — Client Payment: Client records ₹50,000 to Civil Engineer, pending verification, Engineer confirms, balance credited, project total received increases", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);

    const client = await loginHelper(env, "client@tavattam.com", "Client-Master-2026!", "CLIENT");
    const engineer = await loginHelper(env, "engineer@tavattam.com", "Engineer-Master-2026!", "EMPLOYEE");

    // 1. Client records ₹50,000 (5,000,000 paise) to Civil Engineer
    const payRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${client.cookie}`,
          "X-CSRF-Token": client.csrfToken,
        },
        body: JSON.stringify({
          amountPaise: 5000000, // ₹50,000
          paymentDate: "2026-10-10",
          paymentMode: "BANK_TRANSFER",
          transactionReference: "UTR-TEST-001",
          intendedRecipientType: "CIVIL_ENGINEER",
          intendedRecipientEmployeeId: fix.engineerEmpId,
          notes: "Foundation phase client payment",
        }),
      },
      env,
    );
    expect(payRes.status).toBe(201);
    const payData = (await payRes.json()) as any;
    expect(payData.status).toBe("PENDING_CONFIRMATION");
    const paymentId = payData.id;

    // Verify balance is NOT yet credited
    const db = env.DB.raw as DatabaseSync;
    const engAccBefore = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engAccBefore.available_paise).toBe(0);

    // 2. Engineer confirms actual receipt
    const confirmRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments/${paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          receivingAccountId: fix.acctEngineer,
          reason: "Received ₹50,000 via NEFT verified in bank statement",
        }),
      },
      env,
    );
    expect(confirmRes.status).toBe(200);

    // 3. Verify engineer account received exactly ₹50,000
    const engAccAfter = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engAccAfter.available_paise).toBe(5000000);

    // 4. Verify payment status is CONFIRMED
    const payRow = db.prepare("SELECT status FROM client_payment_submissions WHERE id=?").get(paymentId) as any;
    expect(payRow.status).toBe("CONFIRMED");

    // 5. Verify ledger entry created
    const ledger = db.prepare("SELECT amount_paise FROM ledger_entries WHERE account_id=? AND reference_id=?").get(fix.acctEngineer, paymentId) as any;
    expect(ledger.amount_paise).toBe(5000000);
  });

  it("Test 2 & 3 — Duplicate Confirmation & Concurrent Rejection: Repeated confirmation does not double-credit; rejection after confirmation is blocked", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);
    const db = env.DB.raw as DatabaseSync;

    const client = await loginHelper(env, "client@tavattam.com", "Client-Master-2026!", "CLIENT");
    const engineer = await loginHelper(env, "engineer@tavattam.com", "Engineer-Master-2026!", "EMPLOYEE");

    // Record payment
    const payRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${client.cookie}`,
          "X-CSRF-Token": client.csrfToken,
        },
        body: JSON.stringify({
          amountPaise: 3000000,
          paymentDate: "2026-10-10",
          paymentMode: "UPI",
          transactionReference: "UPI-TEST-002",
          intendedRecipientType: "CIVIL_ENGINEER",
          intendedRecipientEmployeeId: fix.engineerEmpId,
        }),
      },
      env,
    );
    expect(payRes.status).toBe(201);
    const paymentId = ((await payRes.json()) as any).id;

    // Confirm first time
    const res1 = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments/${paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          receivingAccountId: fix.acctEngineer,
          reason: "Payment verified",
        }),
      },
      env,
    );
    expect(res1.status).toBe(200);

    // Confirm second time (duplicate call)
    const res2 = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments/${paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          receivingAccountId: fix.acctEngineer,
          reason: "Payment verified second time",
        }),
      },
      env,
    );
    expect([200, 409]).toContain(res2.status);

    // Check account balance: MUST be 3000000, NOT 6000000
    const engAcc = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engAcc.available_paise).toBe(3000000);

    // Attempt to reject the already CONFIRMED payment
    const rejRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments/${paymentId}/reject`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Try to reject confirmed payment",
        }),
      },
      env,
    );
    expect([400, 409]).toContain(rejRes.status);
    expect(engAcc.available_paise).toBe(3000000);
  });

  it("Test 4 — Money Request: Request ₹50,000, Client pays ₹20,000 (partially fulfilled), pays ₹30,000 (fulfilled)", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);
    const db = env.DB.raw as DatabaseSync;

    const engineer = await loginHelper(env, "engineer@tavattam.com", "Engineer-Master-2026!", "EMPLOYEE");
    const client = await loginHelper(env, "client@tavattam.com", "Client-Master-2026!", "CLIENT");

    // 1. Civil Engineer raises ₹50,000 request from Client
    const reqRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/payment-requests`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          targetRole: "CLIENT",
          amountPaise: 5000000, // ₹50,000
          purpose: "Brickwork and Sand Advance",
          description: "Advance for second stage masonry",
          dueDate: "2026-10-25",
        }),
      },
      env,
    );
    expect(reqRes.status).toBe(201);
    const reqId = ((await reqRes.json()) as any).id;

    // Check request status PENDING
    const r1 = db.prepare("SELECT status, fulfilled_amount_paise FROM payment_requests WHERE id=?").get(reqId) as any;
    expect(r1.status).toBe("PENDING");
    expect(r1.fulfilled_amount_paise).toBe(0);

    // 2. Client records ₹20,000 linking to this request
    const p1Res = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${client.cookie}`,
          "X-CSRF-Token": client.csrfToken,
        },
        body: JSON.stringify({
          amountPaise: 2000000, // ₹20,000
          paymentDate: "2026-10-12",
          paymentMode: "UPI",
          transactionReference: "UPI-REQ-01",
          intendedRecipientType: "CIVIL_ENGINEER",
          intendedRecipientEmployeeId: fix.engineerEmpId,
          paymentRequestId: reqId,
        }),
      },
      env,
    );
    expect(p1Res.status).toBe(201);
    const p1Id = ((await p1Res.json()) as any).id;

    // Engineer confirms ₹20,000 receipt
    await app.request(
      `http://localhost/api/projects/${fix.projA}/payments/${p1Id}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          receivingAccountId: fix.acctEngineer,
          reason: "Partial payment confirmed",
        }),
      },
      env,
    );

    // Verify request is PARTIALLY_FULFILLED
    const r2 = db.prepare("SELECT status, fulfilled_amount_paise FROM payment_requests WHERE id=?").get(reqId) as any;
    expect(r2.status).toBe("PARTIALLY_FULFILLED");
    expect(r2.fulfilled_amount_paise).toBe(2000000);

    // 3. Client records remaining ₹30,000 linking to this request
    const p2Res = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${client.cookie}`,
          "X-CSRF-Token": client.csrfToken,
        },
        body: JSON.stringify({
          amountPaise: 3000000, // ₹30,000
          paymentDate: "2026-10-13",
          paymentMode: "BANK_TRANSFER",
          transactionReference: "NEFT-REQ-02",
          intendedRecipientType: "CIVIL_ENGINEER",
          intendedRecipientEmployeeId: fix.engineerEmpId,
          paymentRequestId: reqId,
        }),
      },
      env,
    );
    expect(p2Res.status).toBe(201);
    const p2Id = ((await p2Res.json()) as any).id;

    // Engineer confirms ₹30,000 receipt
    await app.request(
      `http://localhost/api/projects/${fix.projA}/payments/${p2Id}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          receivingAccountId: fix.acctEngineer,
          reason: "Final payment confirmed",
        }),
      },
      env,
    );

    // Verify request is now FULFILLED
    const r3 = db.prepare("SELECT status, fulfilled_amount_paise FROM payment_requests WHERE id=?").get(reqId) as any;
    expect(r3.status).toBe("FULFILLED");
    expect(r3.fulfilled_amount_paise).toBe(5000000);
  });

  it("Test 5 & 6 — Company Transfers & Rejection: Company transfers ₹30,000 to Engineer, funds reserved, confirmed, balances update, money conserved; Rejection restores reserved funds", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);
    const db = env.DB.raw as DatabaseSync;

    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Master-2026!", "ADMIN");
    const engineer = await loginHelper(env, "engineer@tavattam.com", "Engineer-Master-2026!", "EMPLOYEE");
    const supervisor = await loginHelper(env, "supervisor@tavattam.com", "Supervisor-Master-2026!", "EMPLOYEE");

    // Company starts with 10000000 paise (₹1,00,000)
    // 1. Admin transfers ₹30,000 (3000000 paise) to Civil Engineer
    await env.DB.raw.prepare("UPDATE users SET role='OWNER' WHERE email=?").run("admin@tavattam.com");
    const t1Res = await app.request(
      `http://localhost/api/projects/${fix.projA}/transfers`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          sourceAccountId: fix.acctCompany,
          recipientEmployeeId: fix.engineerEmpId,
          amountPaise: 3000000,
          transferDate: "2026-10-11",
          paymentMode: "BANK_TRANSFER",
          reference: "CMP-ENG-01",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(t1Res.status).toBe(201);
    const t1Id = ((await t1Res.json()) as any).id;

    // Check balances while PENDING:
    // Company available: 7000000, reserved: 3000000
    // Engineer available: 0, reserved: 0
    const compPending = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(fix.acctCompany) as any;
    expect(compPending.available_paise).toBe(7000000);
    expect(compPending.reserved_paise).toBe(3000000);

    const engPending = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engPending.available_paise).toBe(0);

    // 2. Engineer confirms receipt
    const confRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/transfers/${t1Id}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Funds received in site account",
        }),
      },
      env,
    );
    expect(confRes.status).toBe(200);

    // Check balances after confirmation:
    // Company available: 7000000, reserved: 0
    // Engineer available: 3000000, reserved: 0
    // Total sum = 10000000 (CONSERVED)
    const compDone = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(fix.acctCompany) as any;
    expect(compDone.available_paise).toBe(7000000);
    expect(compDone.reserved_paise).toBe(0);

    const engDone = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engDone.available_paise).toBe(3000000);
    expect(engDone.reserved_paise).toBe(0);

    // 3. Test 6: Engineer transfers ₹10,000 to Supervisor, but Supervisor REJECTS
    const t2Res = await app.request(
      `http://localhost/api/projects/${fix.projA}/transfers`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          recipientEmployeeId: fix.supervisorEmpId,
          amountPaise: 1000000, // ₹10,000
          transferDate: "2026-10-12",
          paymentMode: "UPI",
          reference: "ENG-SUP-01",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(t2Res.status).toBe(201);
    const t2Id = ((await t2Res.json()) as any).id;

    // Engineer available is now 2000000, reserved 1000000
    const engT2 = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engT2.available_paise).toBe(2000000);
    expect(engT2.reserved_paise).toBe(1000000);

    // Supervisor rejects
    const rejRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/transfers/${t2Id}/reject`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${supervisor.cookie}`,
          "X-CSRF-Token": supervisor.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Did not receive UPI confirmation",
        }),
      },
      env,
    );
    expect(rejRes.status).toBe(200);

    // Reserved money is restored to Engineer's available balance!
    const engAfterRej = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engAfterRej.available_paise).toBe(3000000);
    expect(engAfterRej.reserved_paise).toBe(0);

    // Supervisor account remains 0
    const supAfterRej = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(fix.acctSupervisor) as any;
    expect(supAfterRej.available_paise).toBe(0);
  });

  it("Test 7, 8 & 13 — Expenses, Unpaid Liabilities & Expense Reversals: Paid expense decreases balance; unpaid expense does not; reversal restores balance accurately", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);
    const db = env.DB.raw as DatabaseSync;

    const engineer = await loginHelper(env, "engineer@tavattam.com", "Engineer-Master-2026!", "EMPLOYEE");

    // Give engineer account ₹20,000 available
    db.prepare("UPDATE financial_accounts SET available_paise=2000000 WHERE id=?").run(fix.acctEngineer);

    // 1. Paid expense: ₹10,000 for materials
    const exp1Res = await app.request(
      `http://localhost/api/projects/${fix.projA}/expenses`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          projectStageId: null,
          accountId: fix.acctEngineer,
          category: "MATERIAL",
          description: "Cement purchase",
          amountPaise: 1000000, // ₹10,000
          paymentStatus: "PAID",
          expenseDate: "2026-10-12",
          payeeName: "Kochi Cement Mart",
          reference: "INV-CEM-99",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(exp1Res.status).toBe(201);
    const exp1Id = ((await exp1Res.json()) as any).id;

    // Engineer balance drops to ₹10,000
    const engAccAfterExp = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engAccAfterExp.available_paise).toBe(1000000);

    // 2. Unpaid liability expense: ₹5,000
    const exp2Res = await app.request(
      `http://localhost/api/projects/${fix.projA}/expenses`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          projectStageId: null,
          accountId: null,
          category: "LABOUR",
          description: "Unpaid weekend labour charges",
          amountPaise: 500000, // ₹5,000
          paymentStatus: "UNPAID",
          expenseDate: "2026-10-12",
          payeeName: "Labour Team",
          reference: "VOUCH-UNPAID-01",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(exp2Res.status).toBe(201);

    // Balance does NOT drop for UNPAID expense!
    const engAccAfterUnpaid = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engAccAfterUnpaid.available_paise).toBe(1000000);

    // 3. Test 13: Reversal of the paid ₹10,000 expense
    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Master-2026!", "ADMIN");

    // Engineer lacks expenses.approve -> 403 Forbidden
    const unauthRev = await app.request(
      `http://localhost/api/projects/${fix.projA}/expenses/${exp1Id}/reverse`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Unauthorized attempt",
        }),
      },
      env,
    );
    expect(unauthRev.status).toBe(403);

    // Authorized Admin reverses the expense
    const revRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/expenses/${exp1Id}/reverse`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Supplier refunded money due to duplicate delivery",
        }),
      },
      env,
    );
    expect(revRes.status).toBe(200);

    // Engineer balance restored back to ₹20,000
    const engAccAfterRev = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.acctEngineer) as any;
    expect(engAccAfterRev.available_paise).toBe(2000000);

    // Verify original expense marked with corrected_by_id
    const expRow = db.prepare("SELECT corrected_by_id FROM expenses WHERE id=?").get(exp1Id) as any;
    expect(expRow.corrected_by_id).toBeTruthy();

    // Verify compensating ledger entry created
    const revLedger = db.prepare("SELECT transaction_type, amount_paise FROM ledger_entries WHERE reference_id=?").get(exp1Id) as any;
    expect(revLedger.amount_paise).toBe(1000000);

    // Duplicate reversal rejected
    const dupRevRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/expenses/${exp1Id}/reverse`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Try to reverse again",
        }),
      },
      env,
    );
    expect(dupRevRes.status).toBe(409);
  });

  it("allows an assigned employee to fund a project expense from another project-scoped vault account", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);
    const db = env.DB.raw as DatabaseSync;
    const engineer = await loginHelper(env, "engineer@tavattam.com", "Engineer-Master-2026!", "EMPLOYEE");
    const crossScopeAccount = crypto.randomUUID();

    db.prepare("UPDATE financial_accounts SET available_paise = 0 WHERE id = ?").run(fix.acctEngineer);
    db.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES (?, ?, 'EMPLOYEE', ?, 'Cross-scope custody account', 500000, 0)
    `).run(crossScopeAccount, fix.projB, fix.engineerEmpId);

    const response = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${engineer.cookie}`,
        "X-CSRF-Token": engineer.csrfToken,
      },
      body: JSON.stringify({
        projectId: fix.projA,
        category: "OTHER",
        expenseTypeName: "Transport",
        description: "Raju House travel expense",
        amountPaise: 450000,
        expenseDate: "2026-10-20",
        paymentMethod: "UPI",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);

    expect(response.status).toBe(201);
    expect(db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?").get(crossScopeAccount)).toEqual({ available_paise: 50000, reserved_paise: 0 });
    const posted = db.prepare(`SELECT le.reference_id AS expenseId, le.account_id, le.amount_paise, e.project_id AS spendingProject
      FROM ledger_entries le JOIN expenses e ON le.reference_type = 'EXPENSE' AND e.id = le.reference_id
      WHERE le.account_id = ? AND le.direction = 'DEBIT'`).all(crossScopeAccount) as { expenseId: string }[];
    expect(posted).toEqual([{
      expenseId: expect.any(String), account_id: crossScopeAccount, spendingProject: fix.projA, amount_paise: 450000,
    }]);

    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Master-2026!", "ADMIN");
    const adminId = db.prepare("SELECT id FROM users WHERE role = 'SUPER_ADMIN'").get() as { id: string };
    const reports = new FinancialReportsService(env.DB, { id: adminId.id, role: "SUPER_ADMIN" });
    const range = { startDate: "2026-10-20", endDate: "2026-10-20" };
    const check = async (project: string) => (await reports.getLedgerReconciliationReport(range, project)).checks
      .find(({ checkKey }) => checkKey === "DIRECT_EXPENSES_DISBURSEMENTS");
    expect(await check(fix.projA)).toMatchObject({ actualPaise: 450000, expectedPaise: 450000, status: "PASS" });
    expect(await check(fix.projB)).toMatchObject({ actualPaise: 0, expectedPaise: 0, status: "PASS" });
    expect((await reports.getCompanyCashFlowReport(range)).movements.filter(row => row.expenseId === posted[0]!.expenseId))
      .toMatchObject([{ projectId: fix.projA, amountPaise: 450000, direction: "OUTFLOW" }]);

    const insufficientResponse = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${engineer.cookie}`,
        "X-CSRF-Token": engineer.csrfToken,
      },
      body: JSON.stringify({
        projectId: fix.projA,
        category: "OTHER",
        description: "Expense above available vault funds",
        amountPaise: 100000,
        expenseDate: "2026-10-20",
        paymentMethod: "UPI",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(insufficientResponse.status).toBe(409);
    expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(crossScopeAccount)).toEqual({ available_paise: 50000 });

    const reversal = await app.request(`/api/employee-money-management/expenses/${posted[0]!.expenseId}`, {
      method: "DELETE",
      headers: { Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken },
    }, env);
    expect(reversal.status, await reversal.clone().text()).toBe(200);
    expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(crossScopeAccount)).toEqual({ available_paise: 500000 });
    expect(await check(fix.projA)).toMatchObject({ actualPaise: 0, expectedPaise: 0, status: "PASS" });
    expect(await check(fix.projB)).toMatchObject({ actualPaise: 0, expectedPaise: 0, status: "PASS" });
    expect((await reports.getCompanyCashFlowReport(range)).movements.some(row => row.expenseId === posted[0]!.expenseId))
      .toBe(false);
  });

  it("Test 9 & 10 — Authorization & Scoping: Cross-project access denied; Client cannot confirm transfers or internal accounts", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);

    const client = await loginHelper(env, "client@tavattam.com", "Client-Master-2026!", "CLIENT");
    const other = await loginHelper(env, "other@tavattam.com", "Other-Master-2026!", "EMPLOYEE");

    // 1. Other unassigned employee attempts to access Project A finances
    const crossRes = await app.request(
      `http://localhost/api/projects/${fix.projA}`,
      {
        headers: {
          Cookie: `tavattam_session=${other.cookie}`,
        },
      },
      env,
    );
    expect([403, 404]).toContain(crossRes.status);

    // 2. Client attempts to initiate a transfer
    const clientTransferRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/transfers`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${client.cookie}`,
          "X-CSRF-Token": client.csrfToken,
        },
        body: JSON.stringify({
          recipientEmployeeId: fix.engineerEmpId,
          amountPaise: 1000000,
          transferDate: "2026-10-12",
          paymentMode: "BANK_TRANSFER",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(clientTransferRes.status).toBe(403);
  });

  it("Test 11 & 12 — Accounting Conservation & Unified Transaction History: Net accounts = Client receipts - Net Paid Expenses", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);
    const db = env.DB.raw as DatabaseSync;

    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Master-2026!", "ADMIN");
    const engineer = await loginHelper(env, "engineer@tavattam.com", "Engineer-Master-2026!", "EMPLOYEE");
    const client = await loginHelper(env, "client@tavattam.com", "Client-Master-2026!", "CLIENT");

    // State at start:
    // Company account: ₹1,00,000 (10,000,000 paise)
    // Client pays ₹50,000 to Engineer -> Confirmed
    const pRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${client.cookie}`,
          "X-CSRF-Token": client.csrfToken,
        },
        body: JSON.stringify({
          amountPaise: 5000000,
          paymentDate: "2026-10-10",
          paymentMode: "BANK_TRANSFER",
          transactionReference: "CONSERV-01",
          intendedRecipientType: "CIVIL_ENGINEER",
          intendedRecipientEmployeeId: fix.engineerEmpId,
        }),
      },
      env,
    );
    expect(pRes.status).toBe(201);
    const pId = ((await pRes.json()) as any).id;

    await app.request(
      `http://localhost/api/projects/${fix.projA}/payments/${pId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          receivingAccountId: fix.acctEngineer,
          reason: "Payment verified",
        }),
      },
      env,
    );

    // Engineer spends ₹15,000 on materials
    await app.request(
      `http://localhost/api/projects/${fix.projA}/expenses`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          projectStageId: null,
          accountId: fix.acctEngineer,
          category: "MATERIAL",
          description: "Steel rebars",
          amountPaise: 1500000, // ₹15,000
          paymentStatus: "PAID",
          expenseDate: "2026-10-11",
          payeeName: null,
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );

    // Company transfers ₹25,000 to Engineer -> Confirmed
    await env.DB.raw.prepare("UPDATE users SET role='OWNER' WHERE email=?").run("admin@tavattam.com");
    const tRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/transfers`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          sourceAccountId: fix.acctCompany,
          recipientEmployeeId: fix.engineerEmpId,
          amountPaise: 2500000, // ₹25,000
          transferDate: "2026-10-12",
          paymentMode: "BANK_TRANSFER",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(tRes.status).toBe(201);
    const tId = ((await tRes.json()) as any).id;

    await app.request(
      `http://localhost/api/projects/${fix.projA}/transfers/${tId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${engineer.cookie}`,
          "X-CSRF-Token": engineer.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Transfer received",
        }),
      },
      env,
    );

    // Calculate sum of all account balances:
    const accs = db.prepare("SELECT SUM(available_paise) as avail, SUM(reserved_paise) as res FROM financial_accounts WHERE project_id=?").get(fix.projA) as any;
    const totalAccountFunds = (accs.avail || 0) + (accs.res || 0);

    // Initial company opening was 10,000,000
    // + Confirmed Client Receipts: 5,000,000
    // - Paid Expenses: 1,500,000
    // Total should be exactly 13,500,000 paise (₹1,35,000)
    expect(totalAccountFunds).toBe(13500000);

    // Verify Unified Transactions endpoint
    const txRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/transactions`,
      {
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
        },
      },
      env,
    );
    expect(txRes.status).toBe(200);
    const txData = (await txRes.json()) as any;
    expect(txData.items.length).toBeGreaterThanOrEqual(3);
  });

  it("Test 14 — Payment Proof Storage: Uploading receipt to R2 and downloading securely", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);

    const client = await loginHelper(env, "client@tavattam.com", "Client-Master-2026!", "CLIENT");

    const formData = new FormData();
    const file = new File(["%PDF-1.4\n% payment receipt\n"], "payment_receipt.pdf", { type: "application/pdf" });
    formData.append("file", file);

    const uploadRes = await app.request(
      `http://localhost/api/projects/${fix.projA}/payments/proof`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${client.cookie}`,
          "X-CSRF-Token": client.csrfToken,
        },
        body: formData,
      },
      env,
    );
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as any;
    expect(uploadJson.r2Key).toBeTruthy();
    expect(uploadJson.fileName).toBe("payment_receipt.pdf");
  });

  it("Site Supervisor workflow — scoped access, stage approval, expense, reimbursement and report", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);
    const db = env.DB.raw as DatabaseSync;
    const stage1 = crypto.randomUUID();
    const stage2 = crypto.randomUUID();
    const tpl1 = crypto.randomUUID();
    const tpl2 = crypto.randomUUID();
    db.prepare("INSERT INTO stage_templates (id,name,default_order,is_active) VALUES (?,?,1,1),(?,?,2,1)")
      .run(tpl1, "Foundation", tpl2, "Structure");
    db.prepare("INSERT INTO employee_stage_assignments (id,employee_id,stage_template_id) VALUES (?,?,?),(?,?,?)")
      .run(crypto.randomUUID(), fix.supervisorEmpId, tpl1, crypto.randomUUID(), fix.supervisorEmpId, tpl2);
    db.prepare("INSERT INTO project_stages (id,project_id,stage_template_id,name_snapshot,sequence,status) VALUES (?,?,?,?,1,'ACTIVE'),(?,?,?,?,2,'LOCKED')")
      .run(stage1, fix.projA, tpl1, "Foundation", stage2, fix.projA, tpl2, "Structure");
    db.prepare("UPDATE financial_accounts SET available_paise=100000 WHERE id=?").run(fix.acctSupervisor);

    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Master-2026!", "ADMIN");
    const supervisor = await loginHelper(env, "supervisor@tavattam.com", "Supervisor-Master-2026!", "EMPLOYEE");
    const engineer = await loginHelper(env, "engineer@tavattam.com", "Engineer-Master-2026!", "EMPLOYEE");
    const headers = { Cookie: `tavattam_session=${supervisor.cookie}`, "X-CSRF-Token": supervisor.csrfToken };
    const adminReviewHeaders = { "Content-Type": "application/json", Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken };

    const editDenied = await app.request(`http://localhost/api/projects/${fix.projA}`, { method: "PATCH", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Unauthorized Rename" }) }, env);
    expect(editDenied.status).toBe(403);
    const paymentDenied = await app.request(`http://localhost/api/projects/${fix.projA}/payments`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ amountPaise: 100, paymentDate: "2026-10-20", paymentMode: "CASH" }) }, env);
    expect(paymentDenied.status).toBe(403);

    const completion = new FormData();
    completion.set("actualCompletionDate", "2026-10-20"); completion.set("remarks", "Foundation work checked on site"); completion.set("idempotencyKey", crypto.randomUUID());
    const submitRes = await app.request(`http://localhost/api/site/stages/${fix.projA}/${stage1}/submissions`, { method: "POST", headers, body: completion }, env);
    expect(submitRes.status).toBe(201);
    const submission = await submitRes.json() as any;
    expect((db.prepare("SELECT status FROM project_stages WHERE id=?").get(stage1) as any).status).toBe("AWAITING_ADMIN_APPROVAL");
    expect((db.prepare("SELECT status FROM project_stages WHERE id=?").get(stage2) as any).status).toBe("LOCKED");

    const duplicate = new FormData();
    duplicate.set("actualCompletionDate", "2026-10-20"); duplicate.set("remarks", "Duplicate submission"); duplicate.set("idempotencyKey", crypto.randomUUID());
    expect((await app.request(`http://localhost/api/site/stages/${fix.projA}/${stage1}/submissions`, { method: "POST", headers, body: duplicate }, env)).status).toBe(409);

    const other = await loginHelper(env, "other@tavattam.com", "Other-Master-2026!", "EMPLOYEE");
    const unauthorizedApproval = await app.request(`http://localhost/api/site/reviews/stages/${submission.id}`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${other.cookie}`, "X-CSRF-Token": other.csrfToken }, body: JSON.stringify({ decision: "APPROVE", remarks: "Not assigned", idempotencyKey: crypto.randomUUID() }) }, env);
    expect(unauthorizedApproval.status).toBe(403);

    const approveRes = await app.request(`http://localhost/api/site/reviews/stages/${submission.id}`, { method: "POST", headers: adminReviewHeaders, body: JSON.stringify({ decision: "APPROVE", onBehalfOfClient: true, remarks: "Verified at site", idempotencyKey: crypto.randomUUID() }) }, env);
    expect(approveRes.status).toBe(200);
    expect((db.prepare("SELECT status FROM project_stages WHERE id=?").get(stage1) as any).status).toBe("COMPLETED");
    expect((db.prepare("SELECT status FROM project_stages WHERE id=?").get(stage2) as any).status).toBe("ACTIVE");

    const secondCompletion = new FormData();
    secondCompletion.set("actualCompletionDate", "2026-10-20"); secondCompletion.set("remarks", "Structure completed"); secondCompletion.set("idempotencyKey", crypto.randomUUID());
    const secondSubmit = await app.request(`http://localhost/api/site/stages/${fix.projA}/${stage2}/submissions`, { method: "POST", headers, body: secondCompletion }, env);
    const secondSubmission = await secondSubmit.json() as any;
    expect((await app.request(`http://localhost/api/site/reviews/stages/${secondSubmission.id}`, { method: "POST", headers: adminReviewHeaders, body: JSON.stringify({ decision: "RETURN", remarks: "Add curing photos", idempotencyKey: crypto.randomUUID() }) }, env)).status).toBe(200);
    expect((db.prepare("SELECT status FROM project_stages WHERE id=?").get(stage2) as any).status).toBe("REWORK");
    const resubmission = new FormData();
    resubmission.set("actualCompletionDate", "2026-10-20"); resubmission.set("remarks", "Curing evidence added"); resubmission.set("idempotencyKey", crypto.randomUUID());
    const resubmitRes = await app.request(`http://localhost/api/site/stages/${fix.projA}/${stage2}/submissions`, { method: "POST", headers, body: resubmission }, env);
    const resubmitted = await resubmitRes.json() as any;
    const finalApproval = await app.request(`http://localhost/api/site/reviews/stages/${resubmitted.id}`, { method: "POST", headers: adminReviewHeaders, body: JSON.stringify({ decision: "APPROVE", onBehalfOfClient: true, remarks: "Accepted", idempotencyKey: crypto.randomUUID() }) }, env);
    expect(finalApproval.status).toBe(200);
    const staleApproval = await app.request(`http://localhost/api/site/reviews/stages/${resubmitted.id}`, { method: "POST", headers: adminReviewHeaders, body: JSON.stringify({ decision: "RETURN", remarks: "Conflicting review", idempotencyKey: crypto.randomUUID() }) }, env);
    expect(staleApproval.status).toBe(409);
    const lifecycle = db.prepare("SELECT status,construction_completed_at FROM projects WHERE id=?").get(fix.projA) as any;
    expect(lifecycle.construction_completed_at).toBeTruthy();
    expect(lifecycle.status).toBe("ACTIVE");

    const expense = new FormData();
    expense.set("category", "MATERIAL"); expense.set("description", "Site fasteners"); expense.set("amountPaise", "25000"); expense.set("expenseDate", "2026-10-20"); expense.set("projectStageId", stage2); expense.set("idempotencyKey", crypto.randomUUID());
    expect((await app.request(`http://localhost/api/site/expenses/${fix.projA}`, { method: "POST", headers, body: expense }, env)).status).toBe(201);
    expect((db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.acctSupervisor) as any).available_paise).toBe(75000);
    expect((db.prepare("SELECT COUNT(*) count FROM ledger_entries WHERE transaction_type='SITE_EXPENSE'").get() as any).count).toBe(1);
    const insufficient = new FormData();
    insufficient.set("category", "MATERIAL"); insufficient.set("description", "Over balance"); insufficient.set("amountPaise", "1000000"); insufficient.set("expenseDate", "2026-10-20"); insufficient.set("idempotencyKey", crypto.randomUUID());
    expect((await app.request(`http://localhost/api/site/expenses/${fix.projA}`, { method: "POST", headers, body: insufficient }, env)).status).toBe(409);
    expect((db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.acctSupervisor) as any).available_paise).toBe(75000);

    const claim = new FormData();
    claim.set("category", "TRANSPORT"); claim.set("description", "Personal transport payment"); claim.set("amountPaise", "10000"); claim.set("expenseDate", "2026-10-20"); claim.set("idempotencyKey", crypto.randomUUID()); claim.set("receipt", new File(["%PDF-1.4\n% receipt\n"], "receipt.pdf", { type: "application/pdf" }));
    const claimRes = await app.request(`http://localhost/api/site/reimbursements/${fix.projA}`, { method: "POST", headers, body: claim }, env);
    expect(claimRes.status).toBe(201);
    const claimData = await claimRes.json() as any;
    expect((db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.acctSupervisor) as any).available_paise).toBe(75000);
    expect((await app.request(`http://localhost/api/site/reviews/reimbursements/${claimData.id}`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${engineer.cookie}`, "X-CSRF-Token": engineer.csrfToken }, body: JSON.stringify({ decision: "APPROVED", remarks: "Receipt verified", idempotencyKey: crypto.randomUUID() }) }, env)).status).toBe(200);
    expect((db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(fix.acctSupervisor) as any).available_paise).toBe(75000);

    const reportRes = await app.request("http://localhost/api/site/reports", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ projectId: fix.projA, projectStageId: stage2, reportDate: "2026-10-20", workCompleted: "Column layout completed", workInProgress: "Rebar preparation", labourCount: 12, workforceSummary: "Masons and helpers", materialsNotes: "Steel received", equipmentNotes: "Mixer used", issuesDelays: "", nextDayPlan: "Begin column reinforcement", status: "SUBMITTED" }) }, env);
    expect(reportRes.status).toBe(201);
    const reportData = await reportRes.json() as any;
    expect((await app.request(`http://localhost/api/site/reports/${reportData.id}/review`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: `tavattam_session=${engineer.cookie}`, "X-CSRF-Token": engineer.csrfToken }, body: JSON.stringify({ decision: "REVIEWED", comments: "Daily record checked" }) }, env)).status).toBe(200);

    db.prepare("UPDATE project_employee_assignments SET removed_at=CURRENT_TIMESTAMP WHERE project_id=? AND employee_id=? AND role='SITE_SUPERVISOR'").run(fix.projA, fix.supervisorEmpId);
    const revoked = await app.request(`http://localhost/api/site/stages/${fix.projA}`, { headers: { Cookie: `tavattam_session=${supervisor.cookie}` } }, env);
    expect(revoked.status).toBe(404);
  });

  it("Test 10 — Payment Request creation: admin and supervisor without Civil Engineer assigned", async () => {
    const env = createTestEnv();
    const fix = await seedMasterFixture(env);
    const db = env.DB.raw as DatabaseSync;

    const admin = await loginHelper(env, "admin@tavattam.com", "Admin-Master-2026!", "ADMIN");
    const supervisor = await loginHelper(env, "supervisor@tavattam.com", "Supervisor-Master-2026!", "EMPLOYEE");

    // Assign supervisor to projB (which has NO Civil Engineer)
    db.prepare("INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by) VALUES ('asgn-ss-b', ?, ?, 'SITE_SUPERVISOR', ?)").run(fix.projB, fix.supervisorEmpId, fix.adminId);

    // 1. Admin requests money targeting CIVIL_ENGINEER on projB -> 422 NO_CIVIL_ENGINEER_ASSIGNED
    const errRes = await app.request(
      `http://localhost/api/projects/${fix.projB}/payment-requests`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          targetRole: "CIVIL_ENGINEER",
          amountPaise: 2500000,
          purpose: "Testing CE target when none assigned",
        }),
      },
      env,
    );
    expect(errRes.status).toBe(422);
    const errBody = await errRes.json() as any;
    expect(errBody.error.code).toBe("NO_CIVIL_ENGINEER_ASSIGNED");

    // 2. Admin requests money targeting COMPANY on projB -> 201 Created
    const idempotencyKey = crypto.randomUUID();
    const okRes = await app.request(
      `http://localhost/api/projects/${fix.projB}/payment-requests`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          targetRole: "COMPANY",
          amountPaise: 3000000,
          purpose: "Emergency materials from company",
          idempotencyKey,
        }),
      },
      env,
    );
    expect(okRes.status).toBe(201);
    const okData = await okRes.json() as any;
    expect(okData.status).toBe("PENDING");
    expect(okData.target_role).toBe("COMPANY");
    expect(okData.amount_paise).toBe(3000000);

    // 3. Identical retry returns the original request with no second record.
    const dupRes = await app.request(
      `http://localhost/api/projects/${fix.projB}/payment-requests`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          targetRole: "COMPANY",
          amountPaise: 3000000,
          purpose: "Emergency materials from company",
          idempotencyKey,
        }),
      },
      env,
    );
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toMatchObject({ id: okData.id });

    // 4. Supervisor requests money targeting COMPANY on projB -> 201 Created
    const supRes = await app.request(
      `http://localhost/api/projects/${fix.projB}/payment-requests`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${supervisor.cookie}`,
          "X-CSRF-Token": supervisor.csrfToken,
        },
        body: JSON.stringify({
          targetRole: "COMPANY",
          amountPaise: 1500000,
          purpose: "Site fuel advance from company",
        }),
      },
      env,
    );
    expect(supRes.status).toBe(201);
    const supData = await supRes.json() as any;
    expect(supData.status).toBe("PENDING");
    expect(supData.target_role).toBe("COMPANY");
  });
});
