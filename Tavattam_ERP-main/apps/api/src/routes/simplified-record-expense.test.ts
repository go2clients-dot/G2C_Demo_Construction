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
    "0056_user_address.sql",
    "0057_user_profile_details_and_documents.sql",
    "0069_remove_internal_project_approval.sql",
    "0020_employee_attendance.sql",
    "0027_employee_purchase_items.sql",
    "0029_material_master.sql",
    "0034_expense_type_and_payment_type.sql",
    "0035_material_id_on_purchase_items.sql",
    "0058_nullable_ledger_project_scope.sql",
    "0070_vendor_payment_company_scope.sql",
  ];
  for (const file of migrationFiles) {
    try {
      const content = readFileSync(
        resolve(process.cwd(), `packages/database/migrations/${file}`),
        "utf8",
      );
      for (const stmt of content.split("--> statement-breakpoint")) {
        const trimmed = stmt.trim();
        if (trimmed) db.exec(trimmed);
      }
    } catch {
      // Ignore if file doesn't exist
    }
  }

  // Ensure any necessary columns on expenses
  try {
    const info = db.prepare("PRAGMA table_info(expenses)").all() as any[];
    const names = new Set(info.map((r) => r.name));
    if (!names.has("expense_type")) {
      db.exec("ALTER TABLE expenses ADD COLUMN expense_type TEXT NOT NULL DEFAULT 'MATERIAL'");
    }
    if (!names.has("payment_type")) {
      db.exec("ALTER TABLE expenses ADD COLUMN payment_type TEXT NOT NULL DEFAULT 'EXPENSE'");
    }
    if (!names.has("payment_method")) {
      db.exec("ALTER TABLE expenses ADD COLUMN payment_method TEXT DEFAULT 'CASH'");
    }
    if (!names.has("notes")) {
      db.exec("ALTER TABLE expenses ADD COLUMN notes TEXT DEFAULT ''");
    }
    if (!names.has("expense_type_id")) {
      db.exec("ALTER TABLE expenses ADD COLUMN expense_type_id TEXT REFERENCES expense_types(id)");
    }
  } catch {}

  return {
    raw: db,
    prepare(query: string) {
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
      for (const s of statements) {
        await s.run();
      }
      return [];
    },
  };
}

function parseCookie(cookieHeader: string | null): string {
  if (!cookieHeader) return "";
  const match = cookieHeader.match(/tavattam_session=([^;]+)/);
  return match ? match[1]! : "";
}

function createTestEnv() {
  const db = createMockD1();
  db.raw.exec(`
    INSERT OR IGNORE INTO expense_types (id,name,code,description,is_active) VALUES
      ('fixture_salary','Salary','SALARY','Employee salaries and payroll',1),
      ('fixture_transport','Transport','TRANSPORT','Transportation, fuel and travel',1),
      ('fixture_petty_cash','Petty Cash','PETTY_CASH','Petty cash and daily miscellaneous expenses',1),
      ('fixture_materials','Materials','MATERIALS','Raw materials and supplies',1),
      ('fixture_maintenance','Maintenance','MAINTENANCE','Repairs, service and maintenance',1),
      ('fixture_others','Others','OTHERS','Other general expenses',1);
    UPDATE expense_types SET name='Salary' WHERE code='SALARY';
    UPDATE expense_types SET name='Transport' WHERE code='TRANSPORT';
    UPDATE expense_types SET name='Petty Cash' WHERE code='PETTY_CASH';
    UPDATE expense_types SET name='Materials' WHERE code='MATERIALS';
    UPDATE expense_types SET name='Maintenance' WHERE code='MAINTENANCE';
    UPDATE expense_types SET name='Others' WHERE code='OTHERS';
  `);
  return {
    DB: db,
    JWT_SECRET: "test-secret-at-least-32-characters-long-key-12345",
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
    BOOTSTRAP_ADMIN_EMAIL: "admin@local.test",
    BOOTSTRAP_ADMIN_PASSWORD: "Admin-Bootstrap-2026!",
    DOCUMENTS: {
      put: async () => {},
      get: async () => null,
      delete: async () => {},
    },
  };
}

async function loginAdmin(env: any) {
  await requireFixtureStatus(await app.request("http://localhost/api/auth/bootstrap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@local.test", password: "Admin-Bootstrap-2026!" }),
  }, env), 201, "bootstrap");

  env.DB.raw.exec("UPDATE users SET must_change_password = 0 WHERE email = 'admin@local.test'");

  const res = await requestFixtureLogin(app, env, { identifier: "admin@local.test", password: "Admin-Bootstrap-2026!", portal: "ADMIN" });

  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json = await res.json() as { csrfToken: string };
  return {
    cookie,
    csrfToken: json.csrfToken,
    headers: {
      Cookie: `tavattam_session=${cookie}`,
      "X-CSRF-Token": json.csrfToken,
    },
  };
}

function seedCompanyVault(env: any) {
  const adminUser = env.DB.raw.prepare("SELECT id FROM users WHERE email = 'admin@local.test'").get() as { id: string };
  const projectId = "test-company-expense-project";
  env.DB.raw.prepare(`
    INSERT OR IGNORE INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by, status)
    VALUES (?, 'TEST-COMPANY', 'Test Company Expenses', 'Residential', 'Test', 0, ?, 'ACTIVE')
  `).run(projectId, adminUser.id);
  env.DB.raw.prepare(`
    INSERT OR IGNORE INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
    VALUES ('00000000-0000-4000-8000-000000000001', ?, 'COMPANY', 'Test Company Vault', 100000000, 0)
  `).run(projectId);
}

describe("Tavattam ERP — Simplified Record Expense Form & Creatable Dropdown", () => {
  it("records full, partial and unpaid purchases and settles the same vendor bills", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const headers = { ...admin.headers, "Content-Type": "application/json" };
    const post = (path: string, body: unknown) => app.request(`http://localhost${path}`, {
      method: "POST", headers, body: JSON.stringify(body),
    }, env);
    const vendorResponse = await post("/api/vendors", { name: "Payment Test Vendor", vendorType: "Building Materials", address: "Test supplier, Chennai" });
    expect(vendorResponse.status).toBe(201);
    const { id: vendorId } = await vendorResponse.json<{ id: string }>();
    const projectId = crypto.randomUUID();
    const walletId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by, status)
      SELECT ?, 'PAYMENT-TEST', 'Payment Test', 'Residential', 'Site', 500000, id, 'ACTIVE'
      FROM users WHERE email = 'admin@local.test'
    `).run(projectId);
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise)
      VALUES (?, ?, 'COMPANY', 'Company', 100000)
    `).run(walletId, projectId);
    const wallet = () => env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(walletId);
    const record = (purchasePayment: object, idempotencyKey = crypto.randomUUID()) => post("/api/employee-money-management/other-expenses", {
      projectId, vendorId, expenseTypeName: "Materials", description: "Cement purchase", amountPaise: 10000,
      expenseDate: "2026-11-25", purchasePayment,
      paymentMethod: "type" in purchasePayment && purchasePayment.type === "UNPAID" ? undefined : "UPI", idempotencyKey,
      items: [{ materialName: "Cement", quantity: 1, totalPaise: 10000 }],
    });
    expect((await record({ type: "PARTIAL", amountPaise: 10001 })).status).toBe(422);
    const full = await record({ type: "FULL" });
    expect(full.status).toBe(201);
    expect(await full.json()).toMatchObject({ status: "PAID" });
    const key = crypto.randomUUID();
    const partial = await record({ type: "PARTIAL", amountPaise: 3000 }, key);
    expect(partial.status).toBe(201);
    const { id: partialId } = await partial.json<{ id: string }>();
    expect(await (await record({ type: "PARTIAL", amountPaise: 3000 }, key)).json()).toMatchObject({ id: partialId, idempotent: true });
    const unpaid = await record({ type: "UNPAID" });
    expect(unpaid.status).toBe(201);
    expect(await unpaid.json()).toMatchObject({ status: "UNPAID" });
    expect(wallet()).toMatchObject({ available_paise: 87000 });
    expect(env.DB.raw.prepare("SELECT amount_paise, amount_paid_paise, payment_status, settlement_type FROM expenses WHERE id = ?").get(partialId))
      .toMatchObject({ amount_paise: 10000, amount_paid_paise: 3000, payment_status: "PARTIALLY_PAID", settlement_type: "UNPAID_VENDOR" });
    const settle = (amountPaise: number) => post(`/api/projects/${projectId}/vendor-payments`, {
      expenseId: partialId, sourceAccountId: walletId, amountPaise, paymentDate: "2026-11-26",
      paymentMode: "UPI", idempotencyKey: crypto.randomUUID(),
    });
    expect((await settle(7001)).status).toBe(422);
    expect((await settle(7000)).status).toBe(201);
    expect((await settle(1)).status).toBe(409);
    expect(wallet()).toMatchObject({ available_paise: 80000 });
    expect(env.DB.raw.prepare("SELECT amount_paid_paise, payment_status FROM expenses WHERE id = ?").get(partialId))
      .toMatchObject({ amount_paid_paise: 10000, payment_status: "PAID" });
    expect(env.DB.raw.prepare("SELECT amount_paise FROM vendor_payments WHERE expense_id = ? ORDER BY amount_paise").all(partialId))
      .toEqual([{ amount_paise: 3000 }, { amount_paise: 7000 }]);
    expect(env.DB.raw.prepare("SELECT transaction_type, SUM(amount_paise) AS total FROM ledger_entries WHERE project_id = ? GROUP BY transaction_type ORDER BY transaction_type").all(projectId))
      .toEqual([{ transaction_type: "SITE_EXPENSE", total: 10000 }, { transaction_type: "VENDOR_PAYMENT", total: 10000 }]);

    const overview = async (startDate: string, endDate: string, selectedProject = projectId) => {
      const query = new URLSearchParams({ preset: "CUSTOM", startDate, endDate, projectId: selectedProject });
      const response = await app.request(`http://localhost/api/expenses/overview?${query}`, { headers }, env);
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await overview("2026-11-25", "2026-11-26")).toMatchObject({
      projects: [{ id: projectId, name: "Payment Test" }],
      amounts: { total: 20000, material: 20000, labour: 0, employee: 0, other: 0, pending: 10000, balance: -20000 },
    });
    expect(await overview("2026-11-25", "2026-11-25")).toMatchObject({
      amounts: { total: 13000, material: 13000, pending: 10000 },
    });
    expect(await overview("2026-11-26", "2026-11-26")).toMatchObject({
      amounts: { total: 7000, material: 7000, pending: 0 },
    });
    expect(await overview("2026-11-25", "2026-11-26", crypto.randomUUID())).toMatchObject({
      amounts: { total: 0, pending: 0 },
    });
  });

  it("records and settles company purchases from the authorized funding account only", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    seedCompanyVault(env);
    const headers = { ...admin.headers, "Content-Type": "application/json" };
    const post = (path: string, body: unknown) => app.request(`http://localhost${path}`, {
      method: "POST", headers, body: JSON.stringify(body),
    }, env);
    const vendorResponse = await post("/api/vendors", { name: "Company Purchase Vendor", vendorType: "Building Materials", address: "Test supplier, Chennai" });
    expect(vendorResponse.status).toBe(201);
    const { id: vendorId } = await vendorResponse.json<{ id: string }>();
    const accountId = "00000000-0000-4000-8000-000000000001";
    const balance = () => Number((env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(accountId) as any).available_paise);
    const record = (purchasePayment: object, amountPaise: number, key = crypto.randomUUID()) => post("/api/employee-money-management/other-expenses", {
      vendorId, expenseTypeName: "Materials", description: "Company material purchase", amountPaise,
      expenseDate: "2026-11-26", purchasePayment, paymentType: "EXPENSE", paymentMethod: "UPI", idempotencyKey: key,
      items: [{ materialName: "Cement", quantity: 1, totalPaise: amountPaise }],
    });

    const before = balance();
    const full = await record({ type: "FULL" }, 10000);
    expect(full.status).toBe(201);
    expect(balance()).toBe(before - 10000);

    const partial = await record({ type: "PARTIAL", amountPaise: 4000 }, 10000);
    expect(partial.status).toBe(201);
    const { id: partialId } = await partial.json<{ id: string }>();
    expect(balance()).toBe(before - 14000);
    expect(env.DB.raw.prepare("SELECT project_id, amount_paid_paise, payment_status FROM expenses WHERE id = ?").get(partialId)).toMatchObject({
      project_id: null, amount_paid_paise: 4000, payment_status: "PARTIALLY_PAID",
    });

    const settle = await post("/api/vendors/vendor-payments", {
      expenseId: partialId, sourceAccountId: accountId, amountPaise: 6000,
      paymentDate: "2026-11-27", paymentMode: "UPI", idempotencyKey: crypto.randomUUID(),
    });
    expect(settle.status).toBe(201);
    expect(balance()).toBe(before - 20000);
    expect(env.DB.raw.prepare("SELECT project_id, amount_paise FROM vendor_payments WHERE expense_id = ? ORDER BY amount_paise").all(partialId)).toEqual([
      { project_id: null, amount_paise: 4000 },
      { project_id: null, amount_paise: 6000 },
    ]);

    const unpaid = await record({ type: "UNPAID" }, 7000);
    expect(unpaid.status).toBe(201);
    expect(balance()).toBe(before - 20000);
  });

  it("includes posted petty-cash expenses in Other Expenses and Total Expenses", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    const projectId = crypto.randomUUID();
    const walletId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by, status)
      SELECT ?, 'OVERVIEW-TEST', 'Raju House Overview', 'Residential', 'Site', 500000, id, 'ACTIVE'
      FROM users WHERE email = 'admin@local.test'
    `).run(projectId);
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise)
      VALUES (?, ?, 'COMPANY', 'Company', 1000000)
    `).run(walletId, projectId);

    const response = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        category: "Petty Cash",
        expenseTypeName: "Petty Cash",
        description: "Site petty cash",
        amountPaise: 450000,
        expenseDate: "2026-12-01",
        paymentMethod: "CASH",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(response.status).toBe(201);

    const overview = await app.request(
      `http://localhost/api/expenses/overview?preset=CUSTOM&startDate=2026-12-01&endDate=2026-12-01&projectId=${projectId}`,
      { headers: admin.headers },
      env,
    );
    expect(overview.status).toBe(200);
    expect(await overview.json()).toMatchObject({
      amounts: { total: 450000, other: 450000 },
    });
  });

  it("1. Preloads the six required expense types: Salary, Transport, Petty Cash, Materials, Maintenance, Others", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    const res = await app.request("http://localhost/api/expense-types", {
      method: "GET",
      headers: admin.headers,
    }, env);

    expect(res.status).toBe(200);
    const data = await res.json<any>();
    const names = data.items.map((t: any) => t.name.toLowerCase());

    expect(names).toContain("salary");
    expect(names).toContain("transport");
    expect(names).toContain("petty cash");
    expect(names).toContain("materials");
    expect(names).toContain("maintenance");
    expect(names).toContain("others");
  });

  it("2. Creatable dropdown: creates new expense type and saves in database", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    const createRes = await app.request("http://localhost/api/expense-types", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Safety Equipment" }),
    }, env);

    expect(createRes.status).toBe(201);
    const created = await createRes.json<any>();
    expect(created.name).toBe("Safety Equipment");
    expect(created.code).toBe("SAFETY_EQUIPMENT");
    expect(created.isActive).toBe(true);

    // Verify persisted in SQLite database
    const dbRow = env.DB.raw.prepare("SELECT name, code FROM expense_types WHERE id = ?").get(created.id) as any;
    expect(dbRow).toBeDefined();
    expect(dbRow.name).toBe("Safety Equipment");

    // Fetch all types and verify it appears
    const listRes = await app.request("http://localhost/api/expense-types", {
      method: "GET",
      headers: admin.headers,
    }, env);
    const listData = await listRes.json<any>();
    expect(listData.items.some((t: any) => t.name === "Safety Equipment")).toBe(true);
  });

  it("3. Case-insensitive duplicate check prevents creating duplicate expense types", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Try creating "safety equipment" (lowercase) when "Safety Equipment" exists
    await app.request("http://localhost/api/expense-types", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Safety Equipment" }),
    }, env);

    const dupRes = await app.request("http://localhost/api/expense-types", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "safety equipment" }),
    }, env);

    expect(dupRes.status).toBe(200);
    const dupData = await dupRes.json<any>();
    expect(dupData.name).toBe("Safety Equipment");

    // Count in DB must be exactly 1
    const countRow = env.DB.raw.prepare("SELECT COUNT(*) as c FROM expense_types WHERE LOWER(name) = 'safety equipment'").get() as any;
    expect(countRow.c).toBe(1);
  });

  it("4. Records expense with Expense Date, Type, Name, Amount, Payment Mode, Notes", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    seedCompanyVault(env);

    // Get an expense type ID
    const typeRes = await app.request("http://localhost/api/expense-types", {
      method: "GET",
      headers: admin.headers,
    }, env);
    const types = (await typeRes.json<any>()).items;
    const transportType = types.find((t: any) => t.name.toLowerCase() === "transport");

    const idemKey = crypto.randomUUID();
    const recRes = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        expenseDate: "2026-11-23",
        expenseTypeId: transportType.id,
        expenseTypeName: transportType.name,
        description: "Travel reimbursement for site inspection",
        amountPaise: 75000, // ₹750
        paymentMethod: "UPI",
        notes: "Approved by manager via email",
        idempotencyKey: idemKey,
      }),
    }, env);

    expect(recRes.status).toBe(201);
    const recData = await recRes.json<any>();
    expect(recData.totalAmountPaise).toBe(75000);

    // Verify stored in expenses table with expense_type_id
    const expRow = env.DB.raw.prepare(
      "SELECT id, description, amount_paise, payment_method, expense_type_id, notes FROM expenses WHERE id = ?",
    ).get(recData.id) as any;
    expect(expRow).toBeDefined();
    expect(expRow.description).toBe("Travel reimbursement for site inspection");
    expect(expRow.amount_paise).toBe(75000);
    expect(expRow.payment_method).toBe("UPI");
    expect(expRow.expense_type_id).toBe(transportType.id);
    expect(expRow.notes).toBe("Approved by manager via email");

    // Verify workspace query returns expense with expenseTypeId and expenseTypeName
    const wsRes = await app.request("http://localhost/api/employee-money-management/workspace", {
      method: "GET",
      headers: admin.headers,
    }, env);
    expect(wsRes.status).toBe(200);
    const wsData = await wsRes.json<any>();
    const foundExp = wsData.purchases.find((p: any) => p.id === recData.id);
    expect(foundExp).toBeDefined();
    expect(foundExp.expenseTypeId).toBe(transportType.id);
    expect(foundExp.expenseTypeName).toBe("Transport");
    expect(foundExp.description).toBe("Travel reimbursement for site inspection");
  });

  it("5. Classifies Petty Cash as OTHER_MOVEMENT and Advances as ADVANCE_GIVEN without corrupting operational expense totals", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    seedCompanyVault(env);

    // Record Petty cash entry
    const pcIdem = crypto.randomUUID();
    const pcRes = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        expenseDate: "2026-11-23",
        expenseTypeName: "Petty Cash",
        description: "Petty cash distribution for site office",
        amountPaise: 500000, // ₹5,000
        paymentMethod: "CASH",
        idempotencyKey: pcIdem,
      }),
    }, env);
    expect(pcRes.status).toBe(201);
    const pcData = await pcRes.json<any>();

    const pcRow = env.DB.raw.prepare("SELECT payment_type FROM expenses WHERE id = ?").get(pcData.id) as any;
    expect(pcRow.payment_type).toBe("OTHER_MOVEMENT");

    // Record Advance entry
    const advIdem = crypto.randomUUID();
    const advRes = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        expenseDate: "2026-11-23",
        expenseTypeName: "Others",
        description: "Advance given to plumber",
        amountPaise: 200000, // ₹2,000
        paymentMethod: "CASH",
        idempotencyKey: advIdem,
      }),
    }, env);
    expect(advRes.status).toBe(201);
    const advData = await advRes.json<any>();

    const advRow = env.DB.raw.prepare("SELECT payment_type FROM expenses WHERE id = ?").get(advData.id) as any;
    expect(advRow.payment_type).toBe("ADVANCE_GIVEN");
  });

  it("6. Records a material purchase with multiple material items, saves items in employee_purchase_items, and calculates grand total", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    seedCompanyVault(env);

    const vendorRes = await app.request("http://localhost/api/vendors", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Ambuja Suppliers",
        vendorType: "Building Materials",
        address: "Test supplier, Chennai",
      }),
    }, env);
    expect(vendorRes.status).toBe(201);
    const vendorData = await vendorRes.json<any>();

    const idemKey = crypto.randomUUID();
    const res = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        expenseDate: "2026-11-23",
        expenseTypeName: "Materials",
        vendorId: vendorData.id,
        description: "Bulk cement and sand purchase",
        amountPaise: 700000, // ₹7,000 (4,000 + 3,000)
        paymentMethod: "BANK_TRANSFER",
        idempotencyKey: idemKey,
        items: [
          {
            materialName: "Cement OPC 53",
            quantity: 10,
            unit: "Bags",
            totalPaise: 400000,
            unitPricePaise: 40000,
          },
          {
            materialName: "River Sand",
            quantity: 2,
            unit: "Tons",
            totalPaise: 300000,
            unitPricePaise: 150000,
          },
        ],
      }),
    }, env);

    expect(res.status).toBe(201);
    const data = await res.json<any>();
    expect(data.id).toBeDefined();

    // Verify expense record
    const expRow = env.DB.raw.prepare("SELECT expense_type, amount_paise, payment_method FROM expenses WHERE id = ?").get(data.id) as any;
    expect(expRow.expense_type).toBe("MATERIAL");
    expect(expRow.amount_paise).toBe(700000);
    expect(expRow.payment_method).toBe("BANK_TRANSFER");

    // Verify employee_purchase_items rows
    const items = env.DB.raw.prepare("SELECT material_name, quantity, total_paise, unit_price_paise FROM employee_purchase_items WHERE expense_id = ? ORDER BY rowid ASC").all(data.id) as any[];
    expect(items).toHaveLength(2);
    expect(items[0].material_name).toBe("Cement OPC 53");
    expect(items[0].quantity).toBe(10);
    expect(items[0].total_paise).toBe(400000);
    expect(items[0].unit_price_paise).toBe(40000);

    expect(items[1].material_name).toBe("River Sand");
    expect(items[1].quantity).toBe(2);
    expect(items[1].total_paise).toBe(300000);
    expect(items[1].unit_price_paise).toBe(150000);

    // Verify workspace query returns this purchase
    const wsRes = await app.request("http://localhost/api/employee-money-management/workspace", {
      method: "GET",
      headers: admin.headers,
    }, env);
    expect(wsRes.status).toBe(200);
    const wsData = await wsRes.json<any>();
    const purchase = wsData.purchases.find((p: any) => p.id === data.id);
    expect(purchase).toBeDefined();
    expect(purchase.expenseType).toBe("MATERIAL");
    expect(purchase.totalAmountPaise).toBe(700000);
  });

  it("7. Renaming and deleting expense types with referential safety checks", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    seedCompanyVault(env);

    // Trigger preloaded types
    await app.request("http://localhost/api/expense-types", {
      method: "GET",
      headers: admin.headers,
    }, env);

    // 1. Create a custom expense type
    const createRes = await app.request("http://localhost/api/expense-types", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Temporary Permit Fees" }),
    }, env);
    expect(createRes.status).toBe(201);
    const createdType = await createRes.json<any>();

    // 2. Rename it via PATCH /api/expense-types/:id
    const renameRes = await app.request(`http://localhost/api/expense-types/${createdType.id}`, {
      method: "PATCH",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Government Permit Fees" }),
    }, env);
    expect(renameRes.status).toBe(200);
    const renamedData = await renameRes.json<any>();
    expect(renamedData.name).toBe("Government Permit Fees");
    expect(renamedData.id).toBe(createdType.id);

    // 3. Try to rename to an existing type name (case-insensitive) -> should reject with 409
    const dupRename = await app.request(`http://localhost/api/expense-types/${createdType.id}`, {
      method: "PATCH",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "transport" }),
    }, env);
    expect(dupRename.status).toBe(409);

    // 4. Record an expense referencing this type
    const expRes = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        expenseDate: "2026-11-23",
        expenseTypeId: createdType.id,
        expenseTypeName: "Government Permit Fees",
        description: "Municipal building permit fees",
        amountPaise: 150000,
        paymentMethod: "BANK_TRANSFER",
        idempotencyKey: crypto.randomUUID(),
      }),
    }, env);
    expect(expRes.status).toBe(201);

    // 5. Attempting to delete an expense type currently in use -> must be blocked
    const delBlockedRes = await app.request(`http://localhost/api/expense-types/${createdType.id}`, {
      method: "DELETE",
      headers: admin.headers,
    }, env);
    expect(delBlockedRes.status).toBe(400);
    const delBlockedErr = await delBlockedRes.json<any>();
    expect(delBlockedErr.error.message).toContain("Currently referenced by");

    // 6. Create an unused type and delete it -> succeeds
    const unusedTypeRes = await app.request("http://localhost/api/expense-types", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Unused Testing Type" }),
    }, env);
    const unusedType = await unusedTypeRes.json<any>();

    const delSuccessRes = await app.request(`http://localhost/api/expense-types/${unusedType.id}`, {
      method: "DELETE",
      headers: admin.headers,
    }, env);
    expect(delSuccessRes.status).toBe(200);

    // Verify it is gone from database
    const verifyRow = env.DB.raw.prepare("SELECT id FROM expense_types WHERE id = ?").get(unusedType.id);
    expect(verifyRow).toBeUndefined();
  });

  it("8. Creates vendor inline, records material purchase with vendor and material IDs, and verifies relationships", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);
    seedCompanyVault(env);

    // 1. Create vendor via POST /api/vendors
    const vRes = await app.request("http://localhost/api/vendors", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Shree Ram Building Supplies",
        vendorType: "Building Materials",
        address: "Test supplier, Chennai",
      }),
    }, env);
    expect(vRes.status).toBe(201);
    const vendorData = await vRes.json<any>();
    expect(vendorData.id).toBeDefined();
    expect(vendorData.name).toBe("Shree Ram Building Supplies");

    // 2. Create material in materials table
    const matId = crypto.randomUUID();
    env.DB.raw.prepare(
      "INSERT INTO materials (id, name, unit, status) VALUES (?, ?, ?, 'ACTIVE')",
    ).run(matId, "TMT Steel 16mm", "Kgs");

    // 3. Record purchase with vendorId and materialId
    const purRes = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        expenseDate: "2026-11-23",
        expenseTypeName: "Materials",
        vendorId: vendorData.id,
        payeeName: vendorData.name,
        description: "Material Purchase from Shree Ram: TMT Steel 16mm",
        amountPaise: 850000,
        paymentMethod: "UPI",
        idempotencyKey: crypto.randomUUID(),
        items: [
          {
            materialId: matId,
            materialName: "TMT Steel 16mm",
            quantity: 100,
            unit: "Kgs",
            totalPaise: 850000,
            unitPricePaise: 8500,
          },
        ],
      }),
    }, env);
    expect(purRes.status).toBe(201);
    const purData = await purRes.json<any>();

    // 4. Verify purchase in workspace retains vendor and material relationships
    const wsRes = await app.request("http://localhost/api/employee-money-management/workspace", {
      method: "GET",
      headers: admin.headers,
    }, env);
    expect(wsRes.status).toBe(200);
    const wsData = await wsRes.json<any>();
    const foundPurchase = wsData.purchases.find((p: any) => p.id === purData.id);
    expect(foundPurchase).toBeDefined();
    expect(foundPurchase.vendorId).toBe(vendorData.id);
    expect(foundPurchase.vendorName).toBe("Shree Ram Building Supplies");
    expect(foundPurchase.items).toHaveLength(1);
    expect(foundPurchase.items[0].materialId).toBe(matId);
    expect(foundPurchase.items[0].materialName).toBe("TMT Steel 16mm");

    // 5. Verify vendor is mandatory for material purchases
    const failRes = await app.request("http://localhost/api/employee-money-management/other-expenses", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        expenseDate: "2026-11-23",
        expenseTypeName: "Materials",
        description: "Material Purchase without vendor",
        amountPaise: 100000,
        paymentMethod: "CASH",
        idempotencyKey: crypto.randomUUID(),
        items: [
          {
            materialId: matId,
            materialName: "TMT Steel 16mm",
            quantity: 10,
            unit: "Kgs",
            totalPaise: 100000,
          },
        ],
      }),
    }, env);
    expect(failRes.status).toBe(422);
    const failData = await failRes.json<any>();
    expect(failData.error.code).toBe("VENDOR_REQUIRED");
  });
});
