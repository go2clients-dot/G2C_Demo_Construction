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
          const result = stmt.run(...s._bindings);
          results.push({ success: true, meta: { changes: Number(result.changes) } });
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

async function createProjectAndTeam(env: any, admin: any) {
  const db = (env.DB as any).raw;

  const projectId = crypto.randomUUID();
  const engUserId = crypto.randomUUID();
  const engEmpId = crypto.randomUUID();
  const supUserId = crypto.randomUUID();
  const supEmpId = crypto.randomUUID();

  const engPassHash = await hashPassword("Engineer-Pass-2026!");
  const supPassHash = await hashPassword("Supervisor-Pass-2026!");

  // Insert project
  db.prepare(`
    INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, created_by, status)
    VALUES (?, 'PRJ-VEND-01', 'Emerald Towers', 'Phase 7 Test Project', 'RESIDENTIAL', '7th Cross Road, Chennai', 500000000, ?, 'ACTIVE')
  `).run(projectId, admin.user.id);

  // Insert users & employees
  db.prepare(`
    INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
    VALUES (?, 'vikram.eng@local.test', ?, 'CIVIL_ENGINEER', 'Vikram Engineer', 0)
  `).run(engUserId, engPassHash);

  db.prepare(`
    INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
    VALUES (?, 'suresh.sup@local.test', ?, 'SITE_SUPERVISOR', 'Suresh Supervisor', 0)
  `).run(supUserId, supPassHash);

  db.prepare(`
    INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
    VALUES (?, 'TAV-E-ENG1', ?, 'Vikram Engineer', 'vikram.eng@local.test', '9876543210', 'Lead Engineer', '2026-01-01')
  `).run(engEmpId, engUserId);

  db.prepare(`
    INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, joining_date)
    VALUES (?, 'TAV-E-SUP1', ?, 'Suresh Supervisor', 'suresh.sup@local.test', '9876543211', 'Site Supervisor', '2026-01-01')
  `).run(supEmpId, supUserId);

  db.prepare(`
    INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
    VALUES (?, ?, ?, 'CIVIL_ENGINEER', ?)
  `).run(crypto.randomUUID(), projectId, engEmpId, admin.user.id);

  db.prepare(`
    INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
    VALUES (?, ?, ?, 'SITE_SUPERVISOR', ?)
  `).run(crypto.randomUUID(), projectId, supEmpId, admin.user.id);

  // Insert financial accounts
  const companyAcctId = crypto.randomUUID();
  const engAcctId = crypto.randomUUID();
  const supAcctId = crypto.randomUUID();

  db.prepare(`
    INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
    VALUES (?, ?, 'COMPANY', NULL, 'Company Project Account', 0, 0)
  `).run(companyAcctId, projectId);

  db.prepare(`
    INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
    VALUES (?, ?, 'EMPLOYEE', ?, 'Vikram Engineer Project Account', 0, 0)
  `).run(engAcctId, projectId, engEmpId);

  db.prepare(`
    INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
    VALUES (?, ?, 'EMPLOYEE', ?, 'Suresh Supervisor Project Account', 0, 0)
  `).run(supAcctId, projectId, supEmpId);

  const engSession = await loginUser(env, "vikram.eng@local.test", "Engineer-Pass-2026!");
  const supSession = await loginUser(env, "suresh.sup@local.test", "Supervisor-Pass-2026!");

  return {
    projectId,
    engineer: { cookie: engSession.cookie, csrfToken: engSession.csrfToken, empId: engEmpId, acctId: engAcctId },
    supervisor: { cookie: supSession.cookie, csrfToken: supSession.csrfToken, empId: supEmpId, acctId: supAcctId },
    companyAcctId,
  };
}

describe("Phase 7: Vendor Management, Site Expenses & Project Fund Tracking", () => {
  it("enforces centralized company-wide vendors, duplicate prevention, and authorization", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const { projectId, supervisor } = await createProjectAndTeam(env, admin);

    // 1. Verify default vendor types exist
    const vtRes = await app.request("http://localhost/api/vendor-types", {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    expect(vtRes.status).toBe(200);
    const vtData = (await vtRes.json()) as any;
    expect(vtData.items.length).toBeGreaterThanOrEqual(7);
    expect(vtData.items.some((t: any) => t.code === "BUILDING_MATERIALS")).toBe(true);

    // 2. Admin creates a vendor
    const v1Res = await app.request("http://localhost/api/vendors", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        name: "UltraTech Cement Hub",
        vendorType: "BUILDING_MATERIALS",
        address: "Test supplier, Chennai",
        description: "Bulk cement supplier",
      }),
    }, env);
    expect(v1Res.status).toBe(201);
    const v1 = (await v1Res.json()) as any;
    expect(v1.vendor.name).toBe("UltraTech Cement Hub");
    expect(v1.vendor.isActive).toBe(true);

    // 3. Supervisor creates a vendor (from site expenses flow)
    const v2Res = await app.request("http://localhost/api/vendors", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: JSON.stringify({
        name: "Supreme Hardware & Tools",
        vendorType: "HARDWARE",
        address: "Test supplier, Chennai",
        description: "Local fasteners and hand tools",
      }),
    }, env);
    expect(v2Res.status).toBe(201);
    const v2 = (await v2Res.json()) as any;
    expect(v2.vendor.name).toBe("Supreme Hardware & Tools");

    // 4. Duplicate vendor name prevention (case-insensitive)
    const dupRes = await app.request("http://localhost/api/vendors", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: JSON.stringify({
        name: "  ultratech cement hub  ",
        vendorType: "BUILDING_MATERIALS",
        address: "Test supplier, Chennai",
      }),
    }, env);
    expect(dupRes.status).toBe(409);

    // 5. Company-wide availability: both vendors accessible
    const listRes = await app.request("http://localhost/api/vendors", {
      headers: { Cookie: `tavattam_session=${supervisor.cookie}` },
    }, env);
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as any;
    const names = listData.items.map((i: any) => i.name);
    expect(names).toContain("UltraTech Cement Hub");
    expect(names).toContain("Supreme Hardware & Tools");

    // 6. Admin edits vendor
    const editRes = await app.request(`http://localhost/api/admin/vendors/${v1.vendor.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        name: "UltraTech Cement Hub (Main Depot)",
        vendorType: "BUILDING_MATERIALS",
        address: "Test supplier, Chennai",
        description: "Updated contact info",
      }),
    }, env);
    expect(editRes.status).toBe(200);

    // 7. Admin deactivates vendor
    const deactRes = await app.request(`http://localhost/api/admin/vendors/${v1.vendor.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({ isActive: false }),
    }, env);
    expect(deactRes.status).toBe(200);

    // Active-only check: deactivated vendor excluded from active listing
    const activeList = await (await app.request("http://localhost/api/vendors", {
      headers: { Cookie: `tavattam_session=${supervisor.cookie}` },
    }, env)).json() as any;
    expect(activeList.items.some((i: any) => i.id === v1.vendor.id)).toBe(false);

    // 8. Site Supervisor blocked from status toggle
    const unauthToggle = await app.request(`http://localhost/api/admin/vendors/${v1.vendor.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: JSON.stringify({ isActive: true }),
    }, env);
    expect(unauthToggle.status).toBe(403);
  });

  it("handles Option A (Site Funds), fund transfer confirmation requirement, and overspending prevention", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const { projectId, engineer, supervisor, companyAcctId } = await createProjectAndTeam(env, admin);
    const db = (env.DB as any).raw;

    // Seed ₹100,000 into company account
    db.prepare("UPDATE financial_accounts SET available_paise=10000000 WHERE id=?").run(companyAcctId);

    // The fixture assigns the treasury operation to the Owner.
    db.prepare("UPDATE users SET role='OWNER' WHERE email='admin@local.test'").run();
    // Owner transfers ₹50,000 from Company Account to Engineer
    const t1Res = await app.request(`http://localhost/api/projects/${projectId}/transfers`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        sourceAccountId: companyAcctId,
        recipientEmployeeId: engineer.empId,
        amountPaise: 5000000,
        transferDate: "2026-10-20",
        paymentMode: "BANK_TRANSFER",
        reference: "ADV-01",
        notes: "Advance to engineer",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(t1Res.status).toBe(201);
    const t1 = (await t1Res.json()) as any;

    // Engineer confirms receipt
    await app.request(`http://localhost/api/projects/${projectId}/transfers/${t1.id}/confirm`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${engineer.cookie}`,
        "X-CSRF-Token": engineer.csrfToken,
      },
      body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
    }, env);

    // Engineer transfers ₹20,000 to Supervisor
    const t2Res = await app.request(`http://localhost/api/projects/${projectId}/transfers`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${engineer.cookie}`,
        "X-CSRF-Token": engineer.csrfToken,
      },
      body: JSON.stringify({
        sourceAccountId: engineer.acctId,
        recipientEmployeeId: supervisor.empId,
        amountPaise: 2000000,
        transferDate: "2026-10-20",
        paymentMode: "BANK_TRANSFER",
        reference: "SITE-01",
        notes: "Site cash for supervisor",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(t2Res.status).toBe(201);
    const t2 = (await t2Res.json()) as any;

    // Before confirmation: supervisor available balance is 0. Spending site funds MUST fail.
    const earlyExpense = new FormData();
    earlyExpense.set("category", "MATERIAL");
    earlyExpense.set("description", "Premature purchase");
    earlyExpense.set("amountPaise", "500000");
    earlyExpense.set("expenseDate", "2026-10-20");
    earlyExpense.set("settlementType", "SITE_FUNDS");
    earlyExpense.set("idempotencyKey", crypto.randomUUID());

    const earlyRes = await app.request(`http://localhost/api/site/expenses/${projectId}`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: earlyExpense,
    }, env);
    expect(earlyRes.status).toBe(409); // INSUFFICIENT_FUNDS

    // Supervisor confirms incoming transfer
    const confirmRes = await app.request(`http://localhost/api/projects/${projectId}/transfers/${t2.id}/confirm`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
    }, env);
    expect(confirmRes.status).toBe(200);

    const supAcctAfter = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(supervisor.acctId) as any;
    expect(supAcctAfter.available_paise).toBe(2000000);

    // Supervisor spends ₹8,000 using Option A (SITE_FUNDS)
    const validExpense = new FormData();
    validExpense.set("category", "MATERIAL");
    validExpense.set("description", "Safety nets and caution tapes");
    validExpense.set("amountPaise", "800000");
    validExpense.set("expenseDate", "2026-10-20");
    validExpense.set("settlementType", "SITE_FUNDS");
    validExpense.set("idempotencyKey", crypto.randomUUID());

    const expRes = await app.request(`http://localhost/api/site/expenses/${projectId}`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: validExpense,
    }, env);
    expect(expRes.status).toBe(201);

    // Balance debited by ₹8,000 -> ₹12,000 remains
    const supAcctRemaining = db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(supervisor.acctId) as any;
    expect(supAcctRemaining.available_paise).toBe(1200000);

    // Attempting to spend ₹15,000 (exceeding ₹12,000) must fail
    const overspend = new FormData();
    overspend.set("category", "MATERIAL");
    overspend.set("description", "Too expensive material");
    overspend.set("amountPaise", "1500000");
    overspend.set("expenseDate", "2026-10-20");
    overspend.set("settlementType", "SITE_FUNDS");
    overspend.set("idempotencyKey", crypto.randomUUID());

    const overRes = await app.request(`http://localhost/api/site/expenses/${projectId}`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: overspend,
    }, env);
    expect(overRes.status).toBe(409); // INSUFFICIENT_FUNDS
  });

  it("handles Option B (Supervisor Personal Money), partial reimbursements, and prevents duplicate expense", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const { projectId, engineer, supervisor, companyAcctId } = await createProjectAndTeam(env, admin);
    const db = (env.DB as any).raw;

    // Seed company funds
    db.prepare("UPDATE financial_accounts SET available_paise=50000000 WHERE id=?").run(companyAcctId);

    // Record expense using supervisor personal money (₹10,000)
    const personalExpense = new FormData();
    personalExpense.set("category", "TRANSPORT");
    personalExpense.set("description", "Emergency generator diesel and auto freight");
    personalExpense.set("amountPaise", "1000000"); // ₹10,000
    personalExpense.set("expenseDate", "2026-10-20");
    personalExpense.set("settlementType", "SUPERVISOR_PERSONAL");
    personalExpense.set("idempotencyKey", crypto.randomUUID());
    personalExpense.set("receipt", new File(["%PDF-1.4\n% sample fuel bill\n"], "fuel-bill.pdf", { type: "application/pdf" }));

    const res = await app.request(`http://localhost/api/site/expenses/${projectId}`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: personalExpense,
    }, env);
    expect(res.status).toBe(201);
    const data = (await res.json()) as any;
    expect(data.settlementType).toBe("SUPERVISOR_PERSONAL");
    expect(data.reimbursementClaimId).toBeTruthy();

    // Verify expense created and linked claim created
    const expRow = db.prepare("SELECT * FROM expenses WHERE id=?").get(data.id) as any;
    expect(expRow.payment_status).toBe("PAID");
    expect(expRow.settlement_type).toBe("SUPERVISOR_PERSONAL");
    expect(expRow.reimbursement_claim_id).toBe(data.reimbursementClaimId);

    const claimRow = db.prepare("SELECT * FROM reimbursement_claims WHERE id=?").get(data.reimbursementClaimId) as any;
    expect(claimRow.amount_paise).toBe(1000000);
    expect(claimRow.amount_reimbursed_paise).toBe(0);
    expect(claimRow.reimbursement_status).toBe("PENDING");

    // Supervisor self-approval / self-payment is blocked
    const selfApprove = await app.request(`http://localhost/api/site/reviews/reimbursements/${claimRow.id}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: JSON.stringify({ decision: "APPROVED", remarks: "Self approval attempt", idempotencyKey: crypto.randomUUID() }),
    }, env);
    expect(selfApprove.status).toBe(403);

    // Engineer approves the claim
    const appRes = await app.request(`http://localhost/api/site/reviews/reimbursements/${claimRow.id}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${engineer.cookie}`,
        "X-CSRF-Token": engineer.csrfToken,
      },
      body: JSON.stringify({ decision: "APPROVED", remarks: "Fuel bills verified", idempotencyKey: crypto.randomUUID() }),
    }, env);
    expect(appRes.status).toBe(200);

    // Partial reimbursement: Pay ₹4,000
    const pay1 = await app.request(`http://localhost/api/site/reviews/reimbursements/${claimRow.id}/pay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        sourceAccountId: companyAcctId,
        amountPaise: 400000, // ₹4,000 partial
        transferDate: "2026-10-21",
        paymentMode: "BANK_TRANSFER",
        reference: "REIMB-PART-1",
        remarks: "First installment",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(pay1.status).toBe(201);
    const pay1Data = (await pay1.json()) as any;
    expect(pay1Data.claim.reimbursementStatus).toBe("PARTIALLY_REIMBURSED");
    expect(pay1Data.claim.amountReimbursedPaise).toBe(400000);

    // Overpayment attempt: Try to pay ₹8,000 when only ₹6,000 is remaining
    const overpay = await app.request(`http://localhost/api/site/reviews/reimbursements/${claimRow.id}/pay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        sourceAccountId: companyAcctId,
        amountPaise: 800000,
        transferDate: "2026-10-21",
        paymentMode: "BANK_TRANSFER",
        reference: "REIMB-OVER",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(overpay.status).toBe(422); // OVERPAYMENT_NOT_ALLOWED

    // Pay final ₹6,000
    const pay2 = await app.request(`http://localhost/api/site/reviews/reimbursements/${claimRow.id}/pay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        sourceAccountId: companyAcctId,
        amountPaise: 600000,
        transferDate: "2026-10-21",
        paymentMode: "BANK_TRANSFER",
        reference: "REIMB-PART-2",
        remarks: "Final settlement",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(pay2.status).toBe(201);
    const pay2Data = (await pay2.json()) as any;
    expect(pay2Data.claim.reimbursementStatus).toBe("FULLY_REIMBURSED");
    expect(pay2Data.claim.amountReimbursedPaise).toBe(1000000);

    // CRITICAL ACCOUNTING INVARIANT: No duplicate expenses created
    const totalExpenses = db.prepare("SELECT COUNT(*) c FROM expenses WHERE project_id=?").get(projectId) as any;
    expect(totalExpenses.c).toBe(1); // Exactly the one original expense!
  });

  it("handles Option C (Unpaid Vendor Expense), vendor payables tracking, and partial/full settlements", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const { projectId, supervisor, companyAcctId } = await createProjectAndTeam(env, admin);
    const db = (env.DB as any).raw;

    // Seed company account
    db.prepare("UPDATE financial_accounts SET available_paise=50000000 WHERE id=?").run(companyAcctId);

    // 1. Create a Vendor
    const vRes = await app.request("http://localhost/api/vendors", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        name: "Tata Steel Distributors",
        vendorType: "BUILDING_MATERIALS",
        address: "Test supplier, Chennai",
        description: "Rebar and TMT rods",
      }),
    }, env);
    const vendor = ((await vRes.json()) as any).vendor;

    // 2. Supervisor records Option C: Unpaid Vendor Bill (₹50,000)
    const unpaidBill = new FormData();
    unpaidBill.set("category", "MATERIAL");
    unpaidBill.set("description", "1 Ton TMT Rebar Fe550D");
    unpaidBill.set("amountPaise", "5000000"); // ₹50,000
    unpaidBill.set("expenseDate", "2026-10-20");
    unpaidBill.set("settlementType", "UNPAID_VENDOR");
    unpaidBill.set("vendorId", vendor.id);
    unpaidBill.set("reference", "INV-TATA-881");
    unpaidBill.set("idempotencyKey", crypto.randomUUID());

    const billRes = await app.request(`http://localhost/api/site/expenses/${projectId}`, {
      method: "POST",
      headers: {
        Cookie: `tavattam_session=${supervisor.cookie}`,
        "X-CSRF-Token": supervisor.csrfToken,
      },
      body: unpaidBill,
    }, env);
    expect(billRes.status).toBe(201);
    const billData = (await billRes.json()) as any;
    expect(billData.status).toBe("UNPAID");
    expect(billData.settlementType).toBe("UNPAID_VENDOR");
    const editPurchase = (notes: string) => app.request(`http://localhost/api/employee-money-management/expenses/${billData.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({ notes }),
    }, env);
    expect((await editPurchase("Unpaid invoice checked")).status).toBe(200);

    // 3. Verify it shows under project vendor payables
    const payablesRes = await app.request(`http://localhost/api/projects/${projectId}/vendor-payables`, {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    expect(payablesRes.status).toBe(200);
    const payables = ((await payablesRes.json()) as any).items;
    expect(payables.length).toBe(1);
    expect(payables[0].vendorName).toBe("Tata Steel Distributors");
    expect(payables[0].amountPaise).toBe(5000000);
    expect(payables[0].outstandingPaise).toBe(5000000);

    // Expenses from other workflows can inherit the legacy MATERIAL default.
    const insertNonPurchase = db.prepare(`
      INSERT INTO expenses (id, project_id, account_id, category, description, amount_paise,
        amount_paid_paise, payment_status, expense_date, created_by, payment_type)
      SELECT ?, ?, ?, ?, ?, 900, 900, 'PAID', '2026-10-23', created_by, ?
      FROM expenses WHERE id = ?
    `);
    insertNonPurchase.run("salary-expense", null, companyAcctId, "Employee Salary", "Employee Salary", "EXPENSE", billData.id);
    insertNonPurchase.run("employee-advance", null, companyAcctId, "Employee Advance", "Employee Advance", "ADVANCE_GIVEN", billData.id);
    insertNonPurchase.run("labour-expense", projectId, companyAcctId, "LABOUR", "Labour Payment", "EXPENSE", billData.id);
    insertNonPurchase.run("general-expense", projectId, companyAcctId, "TRANSPORT", "Transport Expense", "EXPENSE", billData.id);
    const countProjectExpenses = () => db.prepare("SELECT COUNT(*) c FROM expenses WHERE project_id=?").get(projectId);
    const projectExpensesBeforeSettlement = countProjectExpenses();
    db.prepare("UPDATE vendor_types SET name = ?, is_active = 0 WHERE code = ?").run("Configured Material Suppliers", "BUILDING_MATERIALS");
    const loadPurchases = async () => {
      const response = await app.request("http://localhost/api/employee-money-management/workspace?purchasesOnly=true", {
        headers: { Cookie: `tavattam_session=${admin.cookie}` },
      }, env);
      expect(response.status, await response.clone().text()).toBe(200);
      return (await response.json()) as { purchases: Array<Record<string, unknown>> };
    };
    const unpaidPurchases = await loadPurchases();
    expect(unpaidPurchases.purchases.map(purchase => purchase.id)).toEqual([billData.id]);
    expect(unpaidPurchases.purchases[0]).toMatchObject({
      vendorTypeName: "Configured Material Suppliers",
      totalAmountPaise: 5000000,
      amountPaidPaise: 0,
      outstandingPaise: 5000000,
      paymentMethods: [],
    });

    // 4. Record partial vendor settlement of ₹20,000
    const set1 = await app.request(`http://localhost/api/projects/${projectId}/vendor-payments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        expenseId: billData.id,
        sourceAccountId: companyAcctId,
        amountPaise: 2000000, // ₹20,000
        paymentDate: "2026-10-22",
        paymentMode: "BANK_TRANSFER",
        reference: "UTR9817236",
        notes: "Part payment 1",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(set1.status).toBe(201);
    const set1Data = (await set1.json()) as any;
    expect(set1Data.expense.amountPaidPaise).toBe(2000000);
    expect(set1Data.expense.outstandingPaise).toBe(3000000);
    expect(set1Data.expense.paymentStatus).toBe("PARTIALLY_PAID");
    expect((await loadPurchases()).purchases[0]).toMatchObject({
      totalAmountPaise: 5000000,
      amountPaidPaise: 2000000,
      outstandingPaise: 3000000,
      paymentMethods: ["BANK_TRANSFER"],
    });
    const partialEdit = await editPurchase("Attempted edit after part payment");
    expect(partialEdit.status).toBe(409);
    expect(await partialEdit.json()).toMatchObject({ error: { code: "PURCHASE_PAYMENT_LOCKED" } });

    // 5. Overpayment prevention: Try paying ₹35,000 when only ₹30,000 remains
    const overpay = await app.request(`http://localhost/api/projects/${projectId}/vendor-payments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        expenseId: billData.id,
        sourceAccountId: companyAcctId,
        amountPaise: 3500000,
        paymentDate: "2026-10-22",
        paymentMode: "BANK_TRANSFER",
        reference: "UTR9817237",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(overpay.status).toBe(422); // OVERPAYMENT_NOT_ALLOWED

    // 6. Pay remaining ₹30,000
    const set2 = await app.request(`http://localhost/api/projects/${projectId}/vendor-payments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${admin.cookie}`,
        "X-CSRF-Token": admin.csrfToken,
      },
      body: JSON.stringify({
        expenseId: billData.id,
        sourceAccountId: companyAcctId,
        amountPaise: 3000000, // ₹30,000
        paymentDate: "2026-10-22",
        paymentMode: "UPI",
        reference: "UTR9817238",
        notes: "Final settlement",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(set2.status).toBe(201);
    const set2Data = (await set2.json()) as any;
    expect(set2Data.expense.amountPaidPaise).toBe(5000000);
    expect(set2Data.expense.outstandingPaise).toBe(0);
    expect(set2Data.expense.paymentStatus).toBe("PAID");
    expect((await loadPurchases()).purchases[0]).toMatchObject({
      amountPaidPaise: 5000000,
      outstandingPaise: 0,
      paymentMethods: expect.arrayContaining(["BANK_TRANSFER", "UPI"]),
    });
    expect((await editPurchase("Attempted edit after final payment")).status).toBe(409);
    expect(db.prepare("SELECT notes FROM expenses WHERE id = ?").get(billData.id))
      .toMatchObject({ notes: "Unpaid invoice checked" });

    // 7. Verify bill is no longer in pending vendor payables
    const payablesAfter = await (await app.request(`http://localhost/api/projects/${projectId}/vendor-payables`, {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env)).json() as any;
    expect(payablesAfter.items.length).toBe(0);

    // 8. Verify vendor payments history
    const vpHistRes = await app.request(`http://localhost/api/projects/${projectId}/vendor-payments`, {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env);
    expect(vpHistRes.status).toBe(200);
    const vpHist = ((await vpHistRes.json()) as any).items;
    expect(vpHist.length).toBe(2);

    // 9. Verify vendor global history
    const vHist = await (await app.request(`http://localhost/api/vendors/${vendor.id}/history`, {
      headers: { Cookie: `tavattam_session=${admin.cookie}` },
    }, env)).json() as any;
    expect(vHist.items.length).toBe(1);
    expect(vHist.items[0].payments.length).toBe(2);

    // Settlement did not create another project expense.
    expect(countProjectExpenses()).toEqual(projectExpensesBeforeSettlement);

    const ledgerPayments = db.prepare("SELECT COUNT(*) c FROM ledger_entries WHERE transaction_type='VENDOR_PAYMENT'").get() as any;
    expect(ledgerPayments.c).toBe(2);
  });
});

it("manages vendor types and preserves legacy and linked vendor references", async () => {
  const env = createTestEnv();
  const admin = await loginAdmin(env);
  const { supervisor } = await createProjectAndTeam(env, admin);
  const db = env.DB.raw;
  db.exec(`INSERT INTO vendors (id, name, vendor_type, vendor_type_id, created_by)
    SELECT 'legacy-custom', 'Legacy supplier', 'Custom Trade', NULL, id FROM users WHERE role = 'SUPER_ADMIN' LIMIT 1;
    INSERT INTO vendors (id, name, vendor_type, vendor_type_id, created_by)
    SELECT 'existing-linked', 'Already linked', 'BUILDING_MATERIALS', 'vt_bld_mat', id FROM users WHERE role = 'SUPER_ADMIN' LIMIT 1;`);
  db.exec(readFileSync(resolve("packages/database/migrations/0099_vendor_type_master_legacy_values.sql"), "utf8"));
  const legacy = db.prepare("SELECT vendor_type, vendor_type_id FROM vendors WHERE id='legacy-custom'").get() as { vendor_type: string; vendor_type_id: string };
  expect(legacy.vendor_type).toBe("Custom Trade");
  expect(legacy.vendor_type_id).toBeTruthy();
  expect(db.prepare("SELECT vendor_type_id FROM vendors WHERE id='existing-linked'").get()).toMatchObject({ vendor_type_id: "vt_bld_mat" });
  const path = "http://localhost/api/admin/vendor-types";
  const request = (method: string, suffix = "", body?: object, actor: Pick<typeof admin, "cookie" | "csrfToken"> = admin) => app.request(path + suffix, {
    method, headers: {
      Cookie: `tavattam_session=${actor.cookie}`, "X-CSRF-Token": actor.csrfToken, "Content-Type": "application/json",
    }, ...(body && { body: JSON.stringify(body) }),
  }, env);
  expect((await request("GET", "", undefined, supervisor)).status).toBe(403);
  expect(await (await request("GET")).json()).toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ id: legacy.vendor_type_id, name: "Custom Trade", vendorCount: 1 }),
  ]) });
  const legacyDelete = await request("DELETE", `/${legacy.vendor_type_id}`);
  expect(legacyDelete.status).toBe(400);
  expect(await legacyDelete.json()).toMatchObject({
    error: { message: "This vendor type is currently in use. Please deactivate it instead." },
  });
  const created = await request("POST", "", { name: "Insulation Supply" });
  expect(created.status, await created.clone().text()).toBe(201);
  const type = await created.json() as { id: string; code: string };
  expect((await request("POST", "", { name: " insulation supply " })).status).toBe(409);
  expect((await request("PATCH", `/${type.id}`, { name: "custom trade" })).status).toBe(409);
  expect((await request("PATCH", `/${type.id}`, { name: "Insulation and Roofing" })).status).toBe(200);
  const vendorRequest = (method: string, route: string, body: object) => app.request(`http://localhost/api/${route}`, {
    method,
    headers: { Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, env);
  const vendorInput = { name: "Insulation Supplier", vendorType: "Insulation and Roofing", vendorTypeId: type.id, address: "42 Test Street" };
  const vendorResponse = await vendorRequest("POST", "vendors", vendorInput);
  expect(vendorResponse.status, await vendorResponse.clone().text()).toBe(201);
  const vendor = await vendorResponse.json() as { id: string; vendorType: string; vendorTypeId: string };
  expect(vendor).toMatchObject({ vendorType: type.code, vendorTypeId: type.id });
  expect((await request("PATCH", `/${type.id}`, { isActive: false })).status).toBe(200);
  const active = await app.request("http://localhost/api/vendor-types", { headers: { Cookie: `tavattam_session=${admin.cookie}` } }, env);
  expect(await active.json()).toMatchObject({ items: expect.not.arrayContaining([expect.objectContaining({ id: type.id })]) });
  expect((await vendorRequest("POST", "vendors", { ...vendorInput, name: "New Insulation Supplier" })).status).toBe(422);
  const listedVendors = await app.request("http://localhost/api/admin/vendors", { headers: { Cookie: `tavattam_session=${admin.cookie}` } }, env);
  expect(await listedVendors.json()).toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ id: vendor.id, vendorTypeId: type.id, vendorTypeName: "Insulation and Roofing" }),
  ]) });
  const editRoute = `admin/vendors/${vendor.id}`;
  expect((await vendorRequest("PATCH", editRoute, { name: "Updated Insulation Supplier" })).status).toBe(200);
  expect(db.prepare("SELECT vendor_type_id FROM vendors WHERE id=?").get(vendor.id)).toMatchObject({ vendor_type_id: type.id });
  expect((await request("DELETE", `/${type.id}`)).status).toBe(400);
  expect((await vendorRequest("PATCH", editRoute, { vendorTypeId: "vt_bld_mat" })).status).toBe(200);
  expect(db.prepare("SELECT vendor_type, vendor_type_id FROM vendors WHERE id=?").get(vendor.id)).toMatchObject({
    vendor_type: "BUILDING_MATERIALS", vendor_type_id: "vt_bld_mat",
  });
  expect((await request("PATCH", `/${type.id}`, { isActive: true })).status).toBe(200);
  db.prepare(`INSERT INTO user_module_permissions (id, user_id, module_id)
    SELECT ?, user_id, 'purchases' FROM employees WHERE id = ?`).run(crypto.randomUUID(), supervisor.empId);
  const purchaseVendorTypes = await app.request("http://localhost/api/vendor-types", {
    headers: { Cookie: `tavattam_session=${supervisor.cookie}` },
  }, env);
  expect(purchaseVendorTypes.status).toBe(200);
  expect(await purchaseVendorTypes.json()).toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ id: type.id, name: "Insulation and Roofing" }),
  ]) });
  expect((await request("GET", "", undefined, supervisor)).status).toBe(403);
  expect(db.prepare("SELECT code, is_active FROM vendor_types WHERE id=?").get(type.id)).toMatchObject({ code: type.code, is_active: 1 });
  expect((await request("DELETE", `/${type.id}`)).status).toBe(200);
  expect(db.prepare("SELECT vendor_type_id FROM vendors WHERE id='legacy-custom'").get()).toMatchObject({ vendor_type_id: legacy.vendor_type_id });
});
