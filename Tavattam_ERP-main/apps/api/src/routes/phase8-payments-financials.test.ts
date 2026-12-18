import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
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
    "0094_labour_attendance_wage_foundation.sql",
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

async function loginUser(env: any, email: string, pass: string) {
  const res = await requestFixtureLogin(app, env, { email, password: pass });
  const data = (await res.json()) as any;
  return {
    cookie: parseCookie(res.headers.get("Set-Cookie")),
    csrfToken: data.csrfToken,
    user: data.user,
  };
}

describe("Phase 8: Labour Payments, Vendor Settlements, Advances, Fund Transfers & Financial Ledger", () => {
  it("executes all required Phase 8 business scenarios A through K cleanly and safely", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${admin.cookie}`,
      "X-CSRF-Token": admin.csrfToken,
    };

    const db = env.DB.raw;

    // 1. Seed two test projects (Project A and Project B)
    const projA = { id: crypto.randomUUID(), name: "Phase 8 Project A Sky Residences" };
    const projB = { id: crypto.randomUUID(), name: "Phase 8 Project B OMR Hub" };

    db.prepare(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, created_by, status)
      VALUES
        (?, 'PRJ-P8-A', ?, 'Sky Residences', 'RESIDENTIAL', 'Anna Nagar, Chennai', 1000000000, ?, 'ACTIVE'),
        (?, 'PRJ-P8-B', ?, 'OMR Hub', 'COMMERCIAL', 'OMR, Chennai', 1500000000, ?, 'ACTIVE')
    `).run(projA.id, projA.name, admin.user.id, projB.id, projB.name, admin.user.id);

    // 2. Create Civil Engineer and Site Supervisor users & employees
    const engUserId = crypto.randomUUID();
    const engEmpId = crypto.randomUUID();
    const engPass = "Eng-Pass-2026!";
    const engPassHash = await hashPassword(engPass);

    const supUserId = crypto.randomUUID();
    const supEmpId = crypto.randomUUID();
    const supPass = "Sup-Pass-2026!";
    const supPassHash = await hashPassword(supPass);

    db.prepare(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES
        (?, 'arun.engineer@tavattam.test', ?, 'CIVIL_ENGINEER', 'Arun Engineer', 0),
        (?, 'selvam.supervisor@tavattam.test', ?, 'SITE_SUPERVISOR', 'Selvam Supervisor', 0)
    `).run(engUserId, engPassHash, supUserId, supPassHash);

    db.prepare(`
      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
      VALUES
        (?, 'TAV-E-ARUN', ?, 'Arun Engineer', 'arun.engineer@tavattam.test', '9876540001', 'Lead Engineer', '2026-01-01'),
        (?, 'TAV-E-SELVAM', ?, 'Selvam Supervisor', 'selvam.supervisor@tavattam.test', '9876540002', 'Site Supervisor', '2026-01-01')
    `).run(engEmpId, engUserId, supEmpId, supUserId);

    // Arun assigned to Project A and B; Selvam assigned ONLY to Project A
    db.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES
        (?, ?, ?, 'CIVIL_ENGINEER', ?),
        (?, ?, ?, 'CIVIL_ENGINEER', ?),
        (?, ?, ?, 'SITE_SUPERVISOR', ?)
    `).run(
      crypto.randomUUID(), projA.id, engEmpId, admin.user.id,
      crypto.randomUUID(), projB.id, engEmpId, admin.user.id,
      crypto.randomUUID(), projA.id, supEmpId, admin.user.id,
    );

    // 3. Create Company Financial Accounts and Employee Custody Accounts
    const companyAccA = crypto.randomUUID();
    const companyAccB = crypto.randomUUID();
    const engAccA = crypto.randomUUID();
    const supAccA = crypto.randomUUID();

    db.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES
        (?, ?, 'COMPANY', NULL, 'Company Project Account A', 50000000, 0),
        (?, ?, 'COMPANY', NULL, 'Company Project Account B', 30000000, 0),
        (?, ?, 'EMPLOYEE', ?, 'Arun Engineer Custody', 2000000, 0),
        (?, ?, 'EMPLOYEE', ?, 'Selvam Supervisor Custody', 0, 0)
    `).run(
      companyAccA, projA.id,
      companyAccB, projB.id,
      engAccA, projA.id, engEmpId,
      supAccA, projA.id, supEmpId,
    );

    const engSession = await loginUser(env, "arun.engineer@tavattam.test", engPass);
    const engHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${engSession.cookie}`,
      "X-CSRF-Token": engSession.csrfToken,
    };

    const supSession = await loginUser(env, "selvam.supervisor@tavattam.test", supPass);
    const supHeaders = {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${supSession.cookie}`,
      "X-CSRF-Token": supSession.csrfToken,
    };

    // 4. Register Labourers:
    // - Labourer 1: Murugan (Mason, daily wage ₹800 = 80000 paise)
    // - Labourer 2: Kannan (Helper, daily wage ₹500 = 50000 paise)
    const createMuruganRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Murugan Mason",
          age: 35,
          phoneNumber: "9876543201",
          labourType: "PERMANENT",
          status: "ACTIVE",
          dailyWagePaise: 80000,
          overtimePercentage: 100,
          projectIds: [projA.id, projB.id],
        }),
      },
      env,
    );
    expect(createMuruganRes.status).toBe(201);
    const murugan = ((await createMuruganRes.json()) as any).labour;

    const createKannanRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Kannan Helper",
          age: 28,
          phoneNumber: "9876543202",
          labourType: "PERMANENT",
          status: "ACTIVE",
          dailyWagePaise: 50000,
          overtimePercentage: 100,
          projectIds: [projA.id],
        }),
      },
      env,
    );
    expect(createKannanRes.status).toBe(201);
    const kannan = ((await createKannanRes.json()) as any).labour;

    // =========================================================================
    // SCENARIO A: Weekly Labour Payment & Zero-balance Protection
    // =========================================================================
    // Murugan works 6 full days on Project A: 6 * ₹800 = ₹4,800 (480000 paise).
    for (let day = 1; day <= 6; day++) {
      const dateStr = `2026-10-0${day}`;
      const attRes = await app.request(
        `http://localhost/api/projects/${projA.id}/attendance`,
        {
          method: "POST",
          headers: engHeaders,
          body: JSON.stringify({
            date: dateStr,
            entries: [
              {
                labourId: murugan.id,
                session: "FULL_DAY",
                overtimeHours: 0,
              },
            ],
          }),
        },
        env,
      );
      expect(attRes.status).toBe(200);
    }

    // Check labour balances on Project A
    const balRes1 = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-balances`,
      { headers: engHeaders },
      env,
    );
    expect(balRes1.status).toBe(200);
    const balances1 = ((await balRes1.json()) as any).items;
    const muruganBal1 = balances1.find((b: any) => b.labourId === murugan.id);
    expect(muruganBal1).toBeDefined();
    expect(muruganBal1.totalEarnedWagesPaise).toBe(480000);
    expect(muruganBal1.totalSettledWagesPaise).toBe(0);
    expect(muruganBal1.netPayablePaise).toBe(480000);
    expect(muruganBal1.paymentStatus).toBe("UNPAID");

    // Pay First Installment: ₹2,000 (200000 paise)
    const pay1Res = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          labourId: murugan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 200000,
          paymentDate: "2026-10-06",
          paymentMode: "CASH",
          notes: "First partial wage payment",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(pay1Res.status).toBe(201);
    const pay1Body = ((await pay1Res.json()) as any).payment;
    expect(pay1Body.wageSettlementPaise).toBe(200000);
    expect(pay1Body.advancePaise).toBe(0);

    // Verify balance after first payment: ₹2,800 outstanding, status PARTIALLY_PAID
    const balRes2 = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-balances`,
      { headers: engHeaders },
      env,
    );
    const muruganBal2 = ((await balRes2.json()) as any).items.find(
      (b: any) => b.labourId === murugan.id,
    );
    expect(muruganBal2.totalSettledWagesPaise).toBe(200000);
    expect(muruganBal2.netPayablePaise).toBe(280000);
    expect(muruganBal2.paymentStatus).toBe("PARTIALLY_PAID");

    // Pay Remaining Balance: ₹2,800 (280000 paise)
    const pay2Res = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          labourId: murugan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 280000,
          paymentDate: "2026-10-07",
          paymentMode: "BANK_TRANSFER",
          reference: "NEFT-MURUGAN-01",
          notes: "Settling remaining weekly balance",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(pay2Res.status).toBe(201);

    // Verify balance is now 0 and status is SETTLED
    const balRes3 = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-balances`,
      { headers: engHeaders },
      env,
    );
    const muruganBal3 = ((await balRes3.json()) as any).items.find(
      (b: any) => b.labourId === murugan.id,
    );
    expect(muruganBal3.totalSettledWagesPaise).toBe(480000);
    expect(muruganBal3.netPayablePaise).toBe(0);
    expect(muruganBal3.paymentStatus).toBe("SETTLED");

    // Zero-balance protection: Ordinary payment when payable is 0 must be rejected
    const zeroPayRes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          labourId: murugan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 50000,
          paymentDate: "2026-10-08",
          paymentMode: "CASH",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(zeroPayRes.status).toBe(400);
    const zeroPayErr = ((await zeroPayRes.json()) as any).error;
    expect(zeroPayErr.message).toContain("Payment exceeds outstanding wages by ₹500");

    // Zero-value payment rejection (protect against accidental 0 payment)
    const zeroValRes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          labourId: murugan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 0,
          paymentDate: "2026-10-08",
          paymentMode: "CASH",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(zeroValRes.status).toBe(422);

    // =========================================================================
    // SCENARIO B: Partial Payment Tracking
    // =========================================================================
    // Kannan works 10 days on Project A: 10 * ₹500 = ₹5,000 (500000 paise).
    for (let day = 1; day <= 10; day++) {
      const dateStr = `2026-10-${day < 10 ? `0${day}` : day}`;
      await app.request(
        `http://localhost/api/projects/${projA.id}/attendance`,
        {
          method: "POST",
          headers: engHeaders,
          body: JSON.stringify({
            date: dateStr,
            entries: [
              {
                labourId: kannan.id,
                session: "FULL_DAY",
                overtimeHours: 0,
              },
            ],
          }),
        },
        env,
      );
    }

    // Pay ₹1,500 (150000 paise)
    const kannanPayRes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          labourId: kannan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 150000,
          paymentDate: "2026-10-10",
          paymentMode: "CASH",
          notes: "Partial payment",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(kannanPayRes.status).toBe(201);

    // Kannan balance must have remaining ₹3,500 (350000 paise)
    const kannanBalRes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-balances`,
      { headers: engHeaders },
      env,
    );
    const kannanBal = ((await kannanBalRes.json()) as any).items.find(
      (b: any) => b.labourId === kannan.id,
    );
    expect(kannanBal.totalEarnedWagesPaise).toBe(500000);
    expect(kannanBal.totalSettledWagesPaise).toBe(150000);
    expect(kannanBal.netPayablePaise).toBe(350000);
    expect(kannanBal.paymentStatus).toBe("PARTIALLY_PAID");

    // Verify payment history
    const kannanHistRes = await app.request(
      `http://localhost/api/projects/${projA.id}/labours/${kannan.id}/payment-history`,
      { headers: engHeaders },
      env,
    );
    const kannanHist = (await kannanHistRes.json()) as any;
    expect(kannanHist.payments).toHaveLength(1);
    expect(kannanHist.payments[0].amountPaise).toBe(150000);

    // =========================================================================
    // SCENARIO C: Labour Advance & Automatic Recovery
    // =========================================================================
    // Kannan currently has ₹3,500 payable.
    // Try to pay ₹4,000 without isAdvanceConfirmed -> MUST FAIL with 400
    const advAttemptFail = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          labourId: kannan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 400000, // ₹4,000 (> ₹3,500)
          paymentDate: "2026-10-11",
          paymentMode: "CASH",
          isAdvanceConfirmed: false,
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(advAttemptFail.status).toBe(400);
    const advFailData = ((await advAttemptFail.json()) as any).error;
    expect(advFailData.message).toContain("Payment exceeds outstanding wages");

    // Record the wage and advance as separate cash payments.
    const advAttemptSuccess = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          labourId: kannan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 350000,
          paymentDate: "2026-10-11",
          paymentMode: "CASH",
          paymentKind: "WAGE",
          notes: "Settled wages",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(advAttemptSuccess.status).toBe(201);
    const advData = ((await advAttemptSuccess.json()) as any).payment;
    expect(advData.wageSettlementPaise).toBe(350000);
    expect(advData.advancePaise).toBe(0);
    const advance = await app.request(`http://localhost/api/projects/${projA.id}/labour-payments`, {
      method: "POST", headers: engHeaders, body: JSON.stringify({
        labourId: kannan.id, amountPaise: 50000, paymentKind: "ADVANCE", paymentDate: "2026-10-11",
        paymentMode: "CASH", sourceAccountId: companyAccA, idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(advance.status).toBe(201);
    expect(await advance.json()).toMatchObject({ payment: { wageSettlementPaise: 0, advancePaise: 50000 } });

    // Check Kannan's balance: outstanding wages is 0, advance outstanding is ₹500
    const kannanAdvBalRes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-balances`,
      { headers: engHeaders },
      env,
    );
    const kannanAdvBal = ((await kannanAdvBalRes.json()) as any).items.find(
      (b: any) => b.labourId === kannan.id,
    );
    expect(kannanAdvBal.totalSettledWagesPaise).toBe(500000);
    expect(kannanAdvBal.outstandingAdvancePaise).toBe(50000);
    expect(kannanAdvBal.netPayablePaise).toBe(0);
    expect(kannanAdvBal.paymentStatus).toBe("ADVANCE_OUTSTANDING");

    // Kannan subsequently earns new wages: 6 days @ ₹500 = ₹3,000 (300000 paise)
    for (let day = 12; day <= 17; day++) {
      const dateStr = `2026-10-${day}`;
      await app.request(
        `http://localhost/api/projects/${projA.id}/attendance`,
        {
          method: "POST",
          headers: engHeaders,
          body: JSON.stringify({
            date: dateStr,
            entries: [
              {
                labourId: kannan.id,
                session: "FULL_DAY",
                overtimeHours: 0,
              },
            ],
          }),
        },
        env,
      );
    }

    // Now balance must automatically show:
    // Total Earned: ₹5,000 + ₹3,000 = ₹8,000
    // Total Settled so far: ₹5,000
    // Unsettled Wages: ₹3,000
    // Recoverable Advance: ₹500
    // Net Payable: ₹2,500 (250000 paise)
    const kannanRecBalRes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-balances`,
      { headers: engHeaders },
      env,
    );
    const kannanRecBal = ((await kannanRecBalRes.json()) as any).items.find(
      (b: any) => b.labourId === kannan.id,
    );
    expect(kannanRecBal.totalEarnedWagesPaise).toBe(800000);
    expect(kannanRecBal.totalSettledWagesPaise).toBe(500000);
    expect(kannanRecBal.outstandingAdvancePaise).toBe(50000);
    expect(kannanRecBal.netPayablePaise).toBe(250000); // ₹2,500 payable

    // Now pay the net payable amount ₹2,500 (250000 paise)
    // The advance of ₹500 should be recovered without additional cash debit!
    const kannanSettleRecRes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          labourId: kannan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 250000,
          paymentDate: "2026-10-18",
          paymentMode: "CASH",
          notes: "Settling net ₹2,500 with ₹500 advance recovery",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(kannanSettleRecRes.status).toBe(201);
    const kannanSettleRecData = ((await kannanSettleRecRes.json()) as any).payment;
    expect(kannanSettleRecData.wageSettlementPaise).toBe(300000); // Full ₹3,000 wages settled
    expect(kannanSettleRecData.advanceRecoveredPaise).toBe(50000); // ₹500 recovered
    expect(kannanSettleRecData.amountPaise).toBe(250000); // Only ₹2,500 cash debited

    // Verify advances table status
    const advRow = db
      .prepare(`SELECT * FROM labour_advances WHERE labour_id = ?`)
      .get(kannan.id) as any;
    expect(advRow.status).toBe("RECOVERED");
    expect(advRow.remaining_amount_paise).toBe(0);

    // =========================================================================
    // SCENARIO D: Multi-Project Labour Wages Isolation
    // =========================================================================
    // Murugan works Monday Morning at Project A (₹400) and Afternoon at Project B (₹400)
    // Tuesday Full Day at Project A (₹800)
    await app.request(
      `http://localhost/api/projects/${projA.id}/attendance`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          date: "2026-10-20",
          entries: [
            {
              labourId: murugan.id,
              session: "HALF_DAY_MORNING",
              overtimeHours: 0,
            },
          ],
        }),
      },
      env,
    );

    await app.request(
      `http://localhost/api/projects/${projB.id}/attendance`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          date: "2026-10-20",
          entries: [
            {
              labourId: murugan.id,
              session: "HALF_DAY_AFTERNOON",
              overtimeHours: 0,
            },
          ],
        }),
      },
      env,
    );

    // Tuesday Full Day at Project A on 2026-10-21
    await app.request(
      `http://localhost/api/projects/${projA.id}/attendance`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          date: "2026-10-21",
          entries: [
            {
              labourId: murugan.id,
              session: "FULL_DAY",
              overtimeHours: 0,
            },
          ],
        }),
      },
      env,
    );

    // Check Project A balances for Murugan: previous was settled (480000), new earned is 40000 + 80000 = 120000 paise (₹1,200)
    const mBalARes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-balances`,
      { headers: engHeaders },
      env,
    );
    const mBalA = ((await mBalARes.json()) as any).items.find(
      (b: any) => b.labourId === murugan.id,
    );
    expect(mBalA.totalEarnedWagesPaise).toBe(600000); // 480000 + 120000
    expect(mBalA.totalSettledWagesPaise).toBe(480000);
    expect(mBalA.netPayablePaise).toBe(120000); // ₹1,200 payable on Project A

    // Check Project B balances for Murugan: 40000 paise (₹400)
    const mBalBRes = await app.request(
      `http://localhost/api/projects/${projB.id}/labour-balances`,
      { headers: engHeaders },
      env,
    );
    const mBalB = ((await mBalBRes.json()) as any).items.find(
      (b: any) => b.labourId === murugan.id,
    );
    expect(mBalB.totalEarnedWagesPaise).toBe(40000);
    expect(mBalB.totalSettledWagesPaise).toBe(0);
    expect(mBalB.netPayablePaise).toBe(40000); // ₹400 payable on Project B

    // Pay Project A ₹1,200 (120000 paise)
    const payProjARes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          labourId: murugan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 120000,
          paymentDate: "2026-10-21",
          paymentMode: "CASH",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(payProjARes.status).toBe(201);

    // Verify Project A is now settled, Project B remains untouched at ₹400
    const mBalA2 = ((await (await app.request(`http://localhost/api/projects/${projA.id}/labour-balances`, { headers: engHeaders }, env)).json()) as any).items.find((b: any) => b.labourId === murugan.id);
    expect(mBalA2.netPayablePaise).toBe(0);

    const mBalB2 = ((await (await app.request(`http://localhost/api/projects/${projB.id}/labour-balances`, { headers: engHeaders }, env)).json()) as any).items.find((b: any) => b.labourId === murugan.id);
    expect(mBalB2.netPayablePaise).toBe(40000); // Still ₹400 on Project B

    // =========================================================================
    // SCENARIO E: Vendor Payment Settlement & Overpayment Protection
    // =========================================================================
    // Create a Vendor
    const createVendorRes = await app.request(
      "http://localhost/api/vendors",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Sri Lakshmi Steels",
          address: "Test supplier, Chennai",
          vendorType: "MATERIAL_SUPPLIER",
          description: "TMT Rods & Binding Wire",
        }),
      },
      env,
    );
    expect(createVendorRes.status).toBe(201);
    const vendor = ((await createVendorRes.json()) as any).vendor;

    // Record an UNPAID Vendor Bill of ₹25,000 (2500000 paise) on Project A
    const billForm = new FormData();
    billForm.set("category", "MATERIAL");
    billForm.set("description", "TMT Steel 500D - 2 Tons");
    billForm.set("amountPaise", "2500000");
    billForm.set("expenseDate", "2026-10-22");
    billForm.set("settlementType", "UNPAID_VENDOR");
    billForm.set("vendorId", vendor.id);
    billForm.set("idempotencyKey", crypto.randomUUID());

    const billRes = await app.request(
      `http://localhost/api/site/expenses/${projA.id}`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${supSession.cookie}`,
          "X-CSRF-Token": supSession.csrfToken,
        },
        body: billForm,
      },
      env,
    );
    expect(billRes.status).toBe(201);
    const billExpense = ((await billRes.json()) as any);

    // First Vendor Settlement: ₹10,000 (1000000 paise)
    const vPay1Res = await app.request(
      `http://localhost/api/projects/${projA.id}/vendor-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          expenseId: billExpense.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 1000000,
          paymentDate: "2026-10-23",
          paymentMode: "BANK_TRANSFER",
          reference: "IMPS-STEEL-10K",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(vPay1Res.status).toBe(201);

    // Verify bill status is PARTIALLY_PAID
    const billRow1 = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(billExpense.id) as any;
    expect(billRow1.payment_status).toBe("PARTIALLY_PAID");

    // Overpayment Protection: Attempt to pay ₹20,000 when only ₹15,000 remains -> MUST FAIL
    const vOverpayRes = await app.request(
      `http://localhost/api/projects/${projA.id}/vendor-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          expenseId: billExpense.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 2000000,
          paymentDate: "2026-10-24",
          paymentMode: "BANK_TRANSFER",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(vOverpayRes.status).toBe(422);
    const overpayErr = ((await vOverpayRes.json()) as any).error;
    expect(overpayErr.message).toContain("exceeds outstanding balance");

    // Pay remaining ₹15,000 (1500000 paise)
    const vPay2Res = await app.request(
      `http://localhost/api/projects/${projA.id}/vendor-payments`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          expenseId: billExpense.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: companyAccA,
          amountPaise: 1500000,
          paymentDate: "2026-10-24",
          paymentMode: "BANK_TRANSFER",
          reference: "IMPS-STEEL-15K",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(vPay2Res.status).toBe(201);

    // Verify bill status is PAID
    const billRow2 = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(billExpense.id) as any;
    expect(billRow2.payment_status).toBe("PAID");

    // =========================================================================
    // SCENARIO F: Supervisor Personal-Money Payment & Reimbursement Workflow
    // =========================================================================
    // Supervisor Selvam pays a vendor bill of ₹3,000 using personal money (SUPERVISOR_PERSONAL)
    const cementForm = new FormData();
    cementForm.set("category", "MATERIAL");
    cementForm.set("description", "Urgent Cement Bags (10 bags)");
    cementForm.set("amountPaise", "300000");
    cementForm.set("expenseDate", "2026-10-25");
    cementForm.set("settlementType", "UNPAID_VENDOR");
    cementForm.set("vendorId", vendor.id);
    cementForm.set("idempotencyKey", crypto.randomUUID());

    const cementBillRes = await app.request(
      `http://localhost/api/site/expenses/${projA.id}`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${supSession.cookie}`,
          "X-CSRF-Token": supSession.csrfToken,
        },
        body: cementForm,
      },
      env,
    );
    expect(cementBillRes.status).toBe(201);
    const cementBill = ((await cementBillRes.json()) as any);

    // Settle with SUPERVISOR_PERSONAL
    const supPersonalPayRes = await app.request(
      `http://localhost/api/projects/${projA.id}/vendor-payments`,
      {
        method: "POST",
        headers: supHeaders,
        body: JSON.stringify({
          expenseId: cementBill.id,
          fundingSource: "SUPERVISOR_PERSONAL",
          amountPaise: 300000,
          paymentDate: "2026-10-25",
          paymentMode: "CASH",
          notes: "Paid from my own pocket",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(supPersonalPayRes.status).toBe(201);

    // Verify vendor bill is settled
    const cementBillSettled = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(cementBill.id) as any;
    expect(cementBillSettled.payment_status).toBe("PAID");

    // Verify reimbursement claim was created for Selvam
    const claim = db
      .prepare(`SELECT * FROM reimbursement_claims WHERE project_id = ? AND requester_user_id = ?`)
      .get(projA.id, supUserId) as any;
    expect(claim).toBeDefined();
    expect(claim.amount_paise).toBe(300000);
    expect(claim.status).toBe("PENDING");

    // Verify supervisor custody account was NOT debited
    const supCustody = db.prepare(`SELECT * FROM financial_accounts WHERE id = ?`).get(supAccA) as any;
    expect(supCustody.available_paise).toBe(0); // Remained 0

    // Review and approve claim (Admin or Engineer)
    const approveClaimRes = await app.request(
      `http://localhost/api/site/reviews/reimbursements/${claim.id}`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          decision: "APPROVED",
          remarks: "Verified personal cement purchase receipt",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(approveClaimRes.status).toBe(200);

    const claimApproved = db.prepare(`SELECT * FROM reimbursement_claims WHERE id = ?`).get(claim.id) as any;
    expect(claimApproved.status).toBe("APPROVED");

    // Reimburse Selvam from company account via site review route
    const reimbursePayRes = await app.request(
      `http://localhost/api/site/reviews/reimbursements/${claim.id}/pay`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          sourceAccountId: companyAccA,
          amountPaise: 300000,
          transferDate: "2026-10-25",
          paymentMode: "BANK_TRANSFER",
          reference: "REIMB-UTR-01",
          remarks: "Company reimbursement for personal cement purchase",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(reimbursePayRes.status).toBe(201);

    const claimSettled = db.prepare(`SELECT * FROM reimbursement_claims WHERE id = ?`).get(claim.id) as any;
    expect(claimSettled.status).toBe("PAID");

    // =========================================================================
    // SCENARIO G: Insufficient Funds Protection
    // =========================================================================
    // Create an employee with only ₹2,000 (200000 paise) in custody account on Project A
    const tightUserId = crypto.randomUUID();
    const tightEmpId = crypto.randomUUID();
    const tightAccId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
      VALUES (?, 'tight.user@tavattam.test', ?, 'SITE_ENGINEER', 'Tight User', 0)
    `).run(tightUserId, engPassHash);

    db.prepare(`
      INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
      VALUES (?, 'TAV-E-TIGHT', ?, 'Tight User', 'tight.user@tavattam.test', '9876540099', 'Site Engineer', '2026-01-01')
    `).run(tightEmpId, tightUserId);

    db.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'SITE_ENGINEER', ?)
    `).run(crypto.randomUUID(), projA.id, tightEmpId, admin.user.id);

    db.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES (?, ?, 'EMPLOYEE', ?, 'Tight Custody Account', 200000, 0)
    `).run(tightAccId, projA.id, tightEmpId);

    // Murugan works 5 days: 5 * ₹800 = ₹4,000 (400000 paise)
    for (let day = 22; day <= 26; day++) {
      await app.request(
        `http://localhost/api/projects/${projA.id}/attendance`,
        {
          method: "POST",
          headers: engHeaders,
          body: JSON.stringify({
            date: `2026-10-${day}`,
            entries: [
              {
                labourId: murugan.id,
                session: "FULL_DAY",
                overtimeHours: 0,
              },
            ],
          }),
        },
        env,
      );
    }

    // Attempt to pay ₹3,000 from tight account (only ₹2,000 available) -> MUST FAIL
    const insuffPayRes = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          labourId: murugan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: tightAccId,
          amountPaise: 300000,
          paymentDate: "2026-10-26",
          paymentMode: "CASH",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(insuffPayRes.status).toBe(409);
    const insuffData = ((await insuffPayRes.json()) as any).error;
    expect(insuffData.message).toContain("insufficient available balance");

    // Verify balance is completely untouched
    const tightAccAfter = db.prepare(`SELECT * FROM financial_accounts WHERE id = ?`).get(tightAccId) as any;
    expect(tightAccAfter.available_paise).toBe(200000);

    // =========================================================================
    // SCENARIO H: Duplicate Request / Idempotency Safety
    // =========================================================================
    // Submit a valid payment with a specific idempotency key
    const idemKey = crypto.randomUUID();
    const idemPay1 = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          labourId: murugan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: tightAccId,
          amountPaise: 100000, // ₹1,000
          paymentDate: "2026-10-26",
          paymentMode: "CASH",
          idempotencyKey: idemKey,
        }),
      },
      env,
    );
    expect(idemPay1.status).toBe(201);

    // Resubmit exact same request with same idempotency key
    const idemPay2 = await app.request(
      `http://localhost/api/projects/${projA.id}/labour-payments`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          labourId: murugan.id,
          fundingSource: "FINANCIAL_ACCOUNT",
          sourceAccountId: tightAccId,
          amountPaise: 100000,
          paymentDate: "2026-10-26",
          paymentMode: "CASH",
          idempotencyKey: idemKey,
        }),
      },
      env,
    );
    // Should safely reject duplicate retry with 409 PAYMENT_CONFLICT without double-debiting
    expect(idemPay2.status).toBe(409);

    // Ensure tight account was only debited ₹1,000 once (balance 200000 - 100000 = 100000)
    const tightAccFinal = db.prepare(`SELECT * FROM financial_accounts WHERE id = ?`).get(tightAccId) as any;
    expect(tightAccFinal.available_paise).toBe(100000);

    // Verify exactly ONE payment row exists for this idempotency key
    const paymentRows = db
      .prepare(`SELECT * FROM labour_payments WHERE idempotency_key = ?`)
      .all(idemKey) as any[];
    expect(paymentRows).toHaveLength(1);

    // =========================================================================
    // SCENARIO I: Internal Fund Transfer (Engineer -> Supervisor)
    // =========================================================================
    // Arun Engineer transfers ₹10,000 (1000000 paise) from his custody account to Selvam Supervisor
    const transferInitRes = await app.request(
      `http://localhost/api/projects/${projA.id}/transfers`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          sourceAccountId: engAccA,
          targetAccountId: supAccA,
          amountPaise: 1000000,
          transferDate: "2026-10-27",
          paymentMode: "CASH",
          reference: "CASH-SITE-01",
          notes: "Site petty cash allocation",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(transferInitRes.status).toBe(201);
    const transfer = (await transferInitRes.json()) as any;

    // Verify Engineer account has reserved balance
    const engAccAfterTransfer = db.prepare(`SELECT * FROM financial_accounts WHERE id = ?`).get(engAccA) as any;
    expect(engAccAfterTransfer.reserved_paise).toBe(1000000);
    expect(engAccAfterTransfer.available_paise).toBe(1000000); // 2000000 - 1000000

    // Supervisor confirms receipt
    const confirmTransferRes = await app.request(
      `http://localhost/api/projects/${projA.id}/transfers/${transfer.id}/confirm`,
      {
        method: "POST",
        headers: supHeaders,
        body: JSON.stringify({
          reason: "Received cash at site",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(confirmTransferRes.status).toBe(200);

    // Verify Supervisor account now has ₹10,000 available
    const supAccAfterConfirm = db.prepare(`SELECT * FROM financial_accounts WHERE id = ?`).get(supAccA) as any;
    expect(supAccAfterConfirm.available_paise).toBe(1000000);

    // Verify that internal transfer did NOT create an expense in expenses
    const transferExpense = db
      .prepare(`SELECT * FROM expenses WHERE description LIKE '%Site petty cash%'`)
      .get() as any;
    expect(transferExpense).toBeUndefined();

    // =========================================================================
    // SCENARIO J: Permission Enforcement & Project Isolation
    // =========================================================================
    // Supervisor Selvam is NOT assigned to Project B.
    // Attempting to access Project B labour balances or pay must be rejected with 403.
    const unauthBalRes = await app.request(
      `http://localhost/api/projects/${projB.id}/labour-balances`,
      { headers: supHeaders },
      env,
    );
    expect(unauthBalRes.status).toBe(404);

    const unauthPayRes = await app.request(
      `http://localhost/api/projects/${projB.id}/labour-payments`,
      {
        method: "POST",
        headers: supHeaders,
        body: JSON.stringify({
          labourId: murugan.id,
          fundingSource: "SUPERVISOR_PERSONAL",
          amountPaise: 40000,
          paymentDate: "2026-10-27",
          paymentMode: "CASH",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(unauthPayRes.status).toBe(404);

    // =========================================================================
    // SCENARIO K: Reimbursement Approval Segregation of Duties
    // =========================================================================
    // Supervisor submits a new personal expense
    const reimbFormData = new FormData();
    reimbFormData.append("amountPaise", "150000");
    reimbFormData.append("expenseDate", "2026-10-27");
    reimbFormData.append("category", "OTHER");
    reimbFormData.append("description", "Emergency electrical conduit pipes");
    reimbFormData.append("idempotencyKey", crypto.randomUUID());
    reimbFormData.append("receipt", new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (c) => c.charCodeAt(0))], "receipt.png", { type: "image/png" }));

    const submitClaimRes = await app.request(
      `http://localhost/api/site/reimbursements/${projA.id}`,
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${supSession.cookie}`,
          "X-CSRF-Token": supSession.csrfToken,
        },
        body: reimbFormData,
      },
      env,
    );
    expect(submitClaimRes.status).toBe(201);
    const newClaim = (await submitClaimRes.json()) as any;

    // Supervisor attempts to approve their own claim -> MUST FAIL
    const selfApproveRes = await app.request(
      `http://localhost/api/site/reviews/reimbursements/${newClaim.id}`,
      {
        method: "POST",
        headers: supHeaders,
        body: JSON.stringify({
          decision: "APPROVED",
          remarks: "Approving my own claim",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(selfApproveRes.status).toBe(403);

    // Civil Engineer or Admin approves it
    const engApproveRes = await app.request(
      `http://localhost/api/site/reviews/reimbursements/${newClaim.id}`,
      {
        method: "POST",
        headers: engHeaders,
        body: JSON.stringify({
          decision: "APPROVED",
          remarks: "Approved after site inspection",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(engApproveRes.status).toBe(200);

    // Approval alone does NOT debit any account (available balance remains 100000)
    const tightAccCheck = db.prepare(`SELECT * FROM financial_accounts WHERE id = ?`).get(tightAccId) as any;
    expect(tightAccCheck.available_paise).toBe(100000);
  });
});
