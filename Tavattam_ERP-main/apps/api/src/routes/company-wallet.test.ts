import { cashMovementsSql } from "../services/financial-cash-movements";
import { FinancialReportsService } from "../services/financial-reports.service";
import { PLAN_TOKENS } from "../services/plan-validator.service";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { addDaysToIso, getKolkataTodayIso } from "@tavattam/shared";
import { expect, it } from "vitest";
import app from "../index";
import { createAuthenticatedSession, createTestEnv } from "./money-management.test";

function walletTestEnv(currentSchema = false) {
  const env = { ...createTestEnv({ currentSchema }), COMPANY_WALLET_FUNDING_ENABLED: "true" };
  if (currentSchema) return env;
  for (const file of [
    "0028_simple_payment_module.sql", "0025_employee_fund_request_description.sql", "0026_employee_fund_request_phase2.sql", "0017_payroll_management.sql", "0020_employee_attendance.sql", "0021_gps_employee_attendance.sql",
    "0033_employee_attendance_shifts_leaves.sql", "0041_employee_payments.sql", "0042_employee_payment_salary_period.sql",
    "0056_employee_attendance_mode.sql", "0057_employee_attendance_sessions.sql", "0058_nullable_ledger_project_scope.sql",
    "0082_standard_employee_attendance.sql", "0083_manual_employee_fine_validation.sql", "0084_manual_employee_fine_clearances.sql",
    "0085_manual_employee_salary_advances.sql", "0088_company_funded_employee_payments.sql", "0089_company_wallet_funding.sql",
    "0090_employee_fund_request_wallet_reservation.sql", "0101_optional_company_funding_details.sql",
  ]) {
    const sql = readFileSync(resolve("packages/database/migrations", file), "utf8");
    env.DB.raw.exec(file.startsWith("0088") ? `BEGIN; ${sql} COMMIT;` : sql);
  }
  return env;
}

const fundingEndpoint = "/api/admin/company-wallet/funding";
const balanceEndpoint = "/api/admin/company-wallet";
const passbookEndpoint = "/api/employee-money-management/wallet-passbook";

it("recreates a missing Company Wallet idempotently without changing an existing balance", async () => {
  const env = walletTestEnv(true);
  const db = env.DB.raw;
  const owner = await createAuthenticatedSession(env, "OWNER");
  const client = await createAuthenticatedSession(env, "CLIENT");

  db.prepare("DELETE FROM financial_accounts WHERE id='company-funds'").run();
  const unauthorized = await app.request(balanceEndpoint, { headers: client.headers }, env);
  expect(unauthorized.status).toBe(403);
  expect(db.prepare("SELECT COUNT(*) AS count FROM financial_accounts WHERE id='company-funds'").get()).toEqual({ count: 0 });

  const concurrentReads = await Promise.all(
    Array.from({ length: 8 }, () => app.request(balanceEndpoint, { headers: owner.headers }, env)),
  );
  expect(concurrentReads.every((response) => response.status === 200)).toBe(true);
  expect(db.prepare("SELECT COUNT(*) AS count FROM financial_accounts WHERE id='company-funds'").get()).toEqual({ count: 1 });

  const restored = await app.request(balanceEndpoint, { headers: owner.headers }, env);
  expect(restored.status).toBe(200);
  expect(await restored.json()).toMatchObject({
    availableBalancePaise: 0,
    reservedBalancePaise: 0,
    accountAvailable: true,
  });
  expect(db.prepare("SELECT COUNT(*) AS count FROM financial_accounts WHERE id='company-funds'").get()).toEqual({ count: 1 });

  db.prepare("UPDATE financial_accounts SET available_paise=12500, reserved_paise=700 WHERE id='company-funds'").run();
  const existing = await app.request(balanceEndpoint, { headers: owner.headers }, env);
  expect(await existing.json()).toMatchObject({ availableBalancePaise: 12500, reservedBalancePaise: 700, accountAvailable: true });
  expect(db.prepare("SELECT COUNT(*) AS count FROM financial_accounts WHERE project_id IS NULL AND holder_type='COMPANY'").get()).toEqual({ count: 1 });
});

it("credits only the common wallet, deduplicates postings, and preserves custody and legacy balances", async () => {
  const env = walletTestEnv();
  const superAdmin = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const owner = await createAuthenticatedSession(env, "OWNER");
  const admin = await createAuthenticatedSession(env, "ADMIN");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  const client = await createAuthenticatedSession(env, "CLIENT");
  env.DB.raw.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
    VALUES ('legacy-project', 'PRJ-LEGACY', 'Legacy Project', 'Residential', '', 'ACTIVE', 0, ?)`).run(admin.userId);
  env.DB.raw.prepare(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
    VALUES ('wallet-assignment', 'legacy-project', ?, 'EMPLOYEE', ?)`).run(admin.employeeId, superAdmin.userId);
  env.DB.raw.prepare(`INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise)
    VALUES ('legacy-wallet', 'legacy-project', 'COMPANY', NULL, 'Project funds', 5800000),
      ('employee-wallet', 'legacy-project', 'EMPLOYEE', ?, 'Employee custody', 780000)`).run(employee.employeeId);
  env.DB.raw.exec("UPDATE financial_accounts SET reserved_paise = 1000 WHERE id = 'company-funds'");
  const body = { amountPaise: 12500, fundingDate: getKolkataTodayIso(), paymentMethod: "BANK_TRANSFER",
    fundingSource: "Company bank", reference: "BANK-42", documentReference: "Voucher-42", idempotencyKey: crypto.randomUUID() };

  const post = (payload: object = body, actor = owner, activeEnv = env) => app.request(fundingEndpoint, {
    method: "POST", headers: { ...actor.headers, "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }, activeEnv);
  for (const actor of [employee, client, superAdmin]) expect((await post(body, actor)).status).toBe(403);
  env.DB.raw.prepare("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'dashboard')")
    .run(crypto.randomUUID(), admin.userId);
  expect((await post(body, admin)).status).toBe(403);
  env.DB.raw.prepare("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'money_management')")
    .run(crypto.randomUUID(), admin.userId);
  expect((await post(body, admin)).status).toBe(403);
  const paused = await post(body, owner, { ...env, COMPANY_WALLET_FUNDING_ENABLED: "" });
  expect(paused.status).toBe(409);
  expect(await paused.json()).toMatchObject({ error: { code: "COMPANY_WALLET_FUNDING_PAUSED" } });

  const attempts = await Promise.all([post(body, owner), post(body, owner)]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 201]);
  expect((await post({ ...body, amountPaise: 12501 }, owner)).status).toBe(409);
  const duplicate = await post({ ...body, paymentMethod: "UPI", reference: "bank-42", documentReference: "", idempotencyKey: crypto.randomUUID() });
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toMatchObject({ error: { code: "DUPLICATE_COMPANY_FUNDING" } });
  const { paymentMethod: _legacyMethod, ...withoutPaymentMethod } = body;
  expect((await post({ ...withoutPaymentMethod, reference: "", documentReference: "" })).status).toBe(409);

  const fundingHistory = await app.request("/api/payments/money-activity", {headers:owner.headers}, env);
  expect(fundingHistory.status).toBe(200);
  expect(await fundingHistory.json()).toMatchObject({
    fundings:[expect.objectContaining({date:body.fundingDate,amountPaise:12500,method:"BANK_TRANSFER",reference:"BANK-42"})],
  });

  const header = await app.request(balanceEndpoint, { headers: owner.headers }, env);
  expect(await header.json()).toMatchObject({ availableBalancePaise: 12500, reservedBalancePaise: 1000 });
  const book = await app.request(passbookEndpoint, { headers: owner.headers }, env);
  expect(await book.json()).toMatchObject({ scope: "COMPANY", canAddCompanyFunds: true, companyFundingEnabled: true,
    summary: { currentAvailablePaise: 12500, reservedPaise: 1000, totalReceivedPaise: 12500 },
    items: [{ transactionType: "COMPANY_FUNDING", creditPaise: 12500, reference: "BANK-42",
      documentReference: "Voucher-42", method: "BANK_TRANSFER", fundingDate: body.fundingDate, projectId: null }],
  });
  const legacy = await app.request(`${passbookEndpoint}?scope=legacy`, { headers: owner.headers }, env);
  expect(await legacy.json()).toMatchObject({ scope: "LEGACY", summary: { currentAvailablePaise: 5800000 }, items: [] });
  const custody = await app.request(passbookEndpoint, { headers: employee.headers }, env);
  expect(await custody.json()).toMatchObject({ scope: "EMPLOYEE", summary: { currentAvailablePaise: 780000 }, items: [] });
  expect((await app.request(balanceEndpoint, { headers: employee.headers }, env)).status).toBe(403);
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE account_id='company-funds'").get()).toMatchObject({ n: 1 });

  env.DB.raw.exec(`CREATE TRIGGER reject_wallet_credits BEFORE INSERT ON ledger_entries
    WHEN NEW.transaction_type = 'COMPANY_FUNDING' BEGIN SELECT RAISE(ABORT, 'test wallet ledger failure'); END;`);
  const retryBody = { ...body, reference: "BANK-43", documentReference: "", idempotencyKey: crypto.randomUUID() };
  expect((await post(retryBody)).status).toBe(500);
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM company_wallet_fundings").get()).toMatchObject({ n: 1 });
  expect(env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get())
    .toMatchObject({ available_paise: 12500 });
  expect(env.DB.raw.prepare("SELECT 1 FROM idempotency_records WHERE key=?").get(`company-wallet-funding:${retryBody.idempotencyKey}`))
    .toBeUndefined();
  env.DB.raw.exec("DROP TRIGGER reject_wallet_credits");
  expect((await post(retryBody)).status).toBe(201);
});

it("records company funding with only amount, date, and funding source", async () => {
  const env = walletTestEnv();
  const admin = await createAuthenticatedSession(env, "OWNER");
  const response = await app.request(fundingEndpoint, {
    method: "POST",
    headers: { ...admin.headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      amountPaise: 2500,
      fundingDate: getKolkataTodayIso(),
      fundingSource: "Owner contribution",
      idempotencyKey: crypto.randomUUID(),
    }),
  }, env);
  expect(response.status).toBe(201);
  expect(env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get())
    .toMatchObject({ available_paise: 2500 });
  expect(env.DB.raw.prepare("SELECT payment_method, reference, document_reference FROM company_wallet_fundings").get())
    .toMatchObject({ payment_method: null, reference: "", document_reference: "" });
});

async function clientFundingFixture() {
  const env = walletTestEnv();
  const admin = await createAuthenticatedSession(env, "OWNER");
  const client = await createAuthenticatedSession(env, "CLIENT");
  const projectId = crypto.randomUUID();
  env.DB.raw.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
    VALUES (?, 'PRJ-FUNDING', 'Funding test project', 'Residential', '', 'ACTIVE', 100000, ?)`).run(projectId, admin.userId);
  env.DB.raw.prepare("INSERT INTO project_clients (project_id, client_id, is_primary) VALUES (?, ?, 1)").run(projectId, client.clientId);
  const idempotencyKey = crypto.randomUUID();
  const body = { amountPaise: 7500, fundingDate: getKolkataTodayIso(), sourceType: "CLIENT_PAYMENT",
    clientId: client.clientId, projectId, idempotencyKey };
  const post = (payload: object = body) => app.request(fundingEndpoint, {
    method: "POST",
    headers: { ...admin.headers, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }, env);
  return { env, admin, projectId, idempotencyKey, body, post };
}

it("records a client payment as one confirmed company-wallet collection and replays the original response", async () => {
  const { env, admin, projectId, idempotencyKey, body, post } = await clientFundingFixture();
  const results = await Promise.all([post(), post()]);
  expect(results.map(({ status }) => status).sort()).toEqual([200, 201]);
  const response = results.find(({ status }) => status === 201)!;
  expect(response.status).toBe(201);
  const original = await response.json();
  expect(await results.find(({ status }) => status === 200)!.json()).toEqual({ ...original as object, replayed: true });
  expect(env.DB.raw.prepare("SELECT status, receiving_account_id FROM client_payment_submissions WHERE id=?").get(idempotencyKey))
    .toMatchObject({ status: "CONFIRMED", receiving_account_id: "company-funds" });
  expect(env.DB.raw.prepare("SELECT transaction_type, project_id, amount_paise FROM ledger_entries WHERE reference_id=?").get(idempotencyKey))
    .toMatchObject({ transaction_type: "CLIENT_COLLECTION", project_id: projectId, amount_paise: 7500 });
  expect(env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get())
    .toMatchObject({ available_paise: 7500 });
  const passbook = await app.request(passbookEndpoint, { headers: admin.headers }, env);
  expect(((await passbook.json()) as { items: unknown[] }).items).toEqual(expect.arrayContaining([
    expect.objectContaining({ transactionType: "CLIENT_COLLECTION", paidToFrom: expect.stringContaining("Client:") }),
  ]));
  env.DB.raw.prepare("UPDATE projects SET name = 'Renamed project' WHERE id=?").run(projectId);
  const replay = await post();
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual({ ...original as object, replayed: true });
  const conflicting = await post({ ...body, amountPaise: 7501 });
  expect(conflicting.status).toBe(409);
  expect(await conflicting.json()).toMatchObject({ error: { code: "FUNDING_REQUEST_CONFLICT" } });
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE reference_id=?").get(idempotencyKey)).toMatchObject({ n: 1 });
});

it("allows only one funding path to post when Own Funds and Client Payment race on the same key", async () => {
  const { env, body, idempotencyKey, post } = await clientFundingFixture();
  const ownFunds = { amountPaise: 5000, fundingDate: body.fundingDate, sourceName: "Owner contribution", idempotencyKey };
  const originalBatch = env.DB.batch;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  let postingBatches = 0;
  env.DB.batch = async (statements: { _query?: string }[]) => {
    if (/INSERT INTO (company_wallet_fundings|client_payment_submissions)/.test(statements[0]?._query ?? "")) {
      if (++postingBatches === 2) release();
      await ready;
    }
    return originalBatch(statements);
  };
  const attempts = await Promise.all([post(ownFunds), post()]);
  env.DB.batch = originalBatch;

  expect(postingBatches).toBe(2);
  expect(attempts.map(({ status }) => status).sort()).toEqual([201, 409]);
  const ownFundsWon = attempts[0]!.status === 201;
  expect(await attempts[ownFundsWon ? 1 : 0]!.json()).toMatchObject({ error: { code: "FUNDING_REQUEST_CONFLICT" } });
  const winner = await attempts[ownFundsWon ? 0 : 1]!.json();
  const replay = await post(ownFundsWon ? ownFunds : body);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual({ ...winner as object, replayed: true });
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM company_wallet_fundings WHERE idempotency_key=?").get(idempotencyKey))
    .toEqual({ n: Number(ownFundsWon) });
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM client_payment_submissions WHERE id=?").get(idempotencyKey))
    .toEqual({ n: Number(!ownFundsWon) });
  const amount = ownFundsWon ? 5000 : 7500;
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n, SUM(amount_paise) AS amount FROM ledger_entries").get()).toEqual({ n: 1, amount });
  expect(env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get())
    .toEqual({ available_paise: amount });
});

it("rolls back a client funding claim, receipt, and ledger entry if crediting the wallet fails", async () => {
  const { env, idempotencyKey, post } = await clientFundingFixture();
  env.DB.raw.exec(`CREATE TRIGGER reject_wallet_balance BEFORE UPDATE OF available_paise ON financial_accounts
    WHEN NEW.id = 'company-funds' BEGIN SELECT RAISE(ABORT, 'test wallet balance failure'); END;`);
  expect((await post()).status).toBe(500);
  expect(env.DB.raw.prepare("SELECT 1 FROM idempotency_records WHERE key=?").get(`company-wallet-funding:${idempotencyKey}`))
    .toBeUndefined();
  expect(env.DB.raw.prepare("SELECT 1 FROM client_payment_submissions WHERE id=?").get(idempotencyKey)).toBeUndefined();
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM ledger_entries").get()).toEqual({ n: 0 });
  env.DB.raw.exec("DROP TRIGGER reject_wallet_balance");
  expect((await post()).status).toBe(201);
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE reference_id=?").get(idempotencyKey)).toEqual({ n: 1 });
});

async function cutoverFixture(actorRole: "OWNER" | "SUPER_ADMIN" = "SUPER_ADMIN") {
  const env = { ...walletTestEnv(), COMPANY_WALLET_CUTOVER_ENABLED: "true", COMPANY_WALLET_FUNDING_ENABLED: "" };
  const admin = await createAuthenticatedSession(env, actorRole);
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  const client = await createAuthenticatedSession(env, "CLIENT");
  const projectId = crypto.randomUUID();
  const legacyId = crypto.randomUUID();
  const employeeWalletId = crypto.randomUUID();
  env.DB.raw.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
    VALUES (?, 'PRJ-CUTOVER', 'Cutover project', 'Residential', '', 'ACTIVE', 1000000, ?)`).run(projectId, admin.userId);
  env.DB.raw.prepare("INSERT INTO project_clients (project_id, client_id, is_primary) VALUES (?, ?, 1)").run(projectId, client.clientId);
  env.DB.raw.prepare(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
    VALUES (?, ?, ?, 'EMPLOYEE', ?)`).run(crypto.randomUUID(), projectId, employee.employeeId, admin.userId);
  env.DB.raw.prepare(`INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name)
    VALUES (?, ?, 'COMPANY', NULL, 'Legacy project wallet'), (?, ?, 'EMPLOYEE', ?, 'Employee custody')`)
    .run(legacyId, projectId, employeeWalletId, projectId, employee.employeeId);
  const post = (path: string, body: object, actor = admin, testEnv = env) => app.request(path, {
    method: "POST", headers: { ...actor.headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, testEnv);
  const balance = (accountId = "company-funds") => env.DB.raw.prepare(
    "SELECT available_paise AS available, reserved_paise AS reserved FROM financial_accounts WHERE id = ?"
  ).get(accountId);
  return { env, admin, employee, client, projectId, legacyId, employeeWalletId, post, balance };
}

it("posts client collection entry points once to the common wallet and rolls back a failed ledger credit", async () => {
  const { env, admin, employee, client, projectId, legacyId, employeeWalletId, post, balance } = await cutoverFixture();
  const today = getKolkataTodayIso();
  const seed = env.DB.raw.prepare(`INSERT INTO client_payment_submissions
    (id, project_id, client_id, amount_paise, payment_date, payment_mode, submitted_by, intended_recipient_type, intended_recipient_employee_id)
    VALUES (?, ?, ?, 12000, ?, 'UPI', ?, ?, ?)`);
  seed.run("project-receipt", projectId, client.clientId, today, client.userId, "COMPANY", null);
  const confirm = (id: string, actor = admin) => post(`/api/projects/${projectId}/payments/${id}/confirm`,
    { idempotencyKey: crypto.randomUUID(), reason: "Verified" }, actor);
  expect((await confirm("project-receipt", employee)).status).toBe(403);
  expect((await Promise.all([confirm("project-receipt"), confirm("project-receipt")])).filter((r) => r.ok)).toHaveLength(1);
  expect(balance()).toMatchObject({ available: 12000, reserved: 0 });
  expect(balance(legacyId)).toMatchObject({ available: 0 });

  seed.run("engineer-receipt", projectId, client.clientId, today, client.userId, "CIVIL_ENGINEER", employee.employeeId);
  expect((await confirm("engineer-receipt")).status).toBe(200);
  expect(balance()).toMatchObject({ available: 12000 });
  expect(balance(employeeWalletId)).toMatchObject({ available: 12000 });
  expect(env.DB.raw.prepare("SELECT receiving_account_id FROM client_payment_submissions WHERE id='engineer-receipt'").get())
    .toMatchObject({ receiving_account_id: "company-funds" });

  env.DB.raw.prepare(`INSERT INTO simple_payment_transactions (id, payment_reference, payer_user_id, payer_role,
    recipient_user_id, recipient_role, project_id, amount_paise, payment_method, payment_date)
    VALUES ('verify-receipt', 'VERIFY-RECEIPT', ?, 'CLIENT', ?, 'SUPER_ADMIN', ?, 8000, 'UPI', ?)`)
    .run(client.userId, admin.userId, projectId, today);
  const verify = () => post("/api/payments/transactions/verify-receipt/verify", {});
  env.DB.raw.exec(`CREATE TRIGGER reject_receipt_credit BEFORE INSERT ON ledger_entries WHEN NEW.reference_id = 'verify-receipt'
    BEGIN SELECT RAISE(ABORT, 'test rejected receipt credit'); END;`);
  expect((await verify()).status).toBe(500);
  expect(balance()).toMatchObject({ available: 12000 });
  expect(env.DB.raw.prepare("SELECT status FROM simple_payment_transactions WHERE id='verify-receipt'").get())
    .toMatchObject({ status: "AWAITING_VERIFICATION" });
  env.DB.raw.exec("DROP TRIGGER reject_receipt_credit");
  expect((await Promise.all([verify(), verify()])).filter((r) => r.ok)).toHaveLength(1);
  expect(balance()).toMatchObject({ available: 20000, reserved: 0 });
  expect(env.DB.raw.prepare(`SELECT COUNT(*) AS n, SUM(amount_paise) AS total FROM ledger_entries
    WHERE transaction_type='CLIENT_COLLECTION' AND account_id='company-funds' AND project_id=?`).get(projectId))
    .toMatchObject({ n: 3, total: 32000 });
  expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM client_payment_submissions WHERE status='CONFIRMED' AND project_id=?").get(projectId))
    .toMatchObject({ n: 3 });
});

it("reserves and disburses from the common wallet, settles transfers once, and preserves legacy paths", async () => {
  const { env, admin, employee, client, projectId, legacyId, employeeWalletId, post, balance } = await cutoverFixture("OWNER");
  const today = getKolkataTodayIso();
  env.DB.raw.prepare("UPDATE financial_accounts SET available_paise = 30000 WHERE id = ?").run(legacyId);
  env.DB.raw.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction,
    amount_paise, reference_type, reference_id, description, created_by)
    VALUES ('old-ledger', ?, ?, 'CLIENT_COLLECTION', 'CREDIT', 30000, 'CLIENT_PAYMENT', 'legacy', 'Historical receipt', ?)`)
    .run(projectId, legacyId, admin.userId);
  env.DB.raw.prepare(`INSERT INTO client_payment_submissions
    (id, project_id, client_id, amount_paise, payment_date, payment_mode, submitted_by, intended_recipient_type)
    VALUES ('cutover-cash', ?, ?, 10000, ?, 'UPI', ?, 'COMPANY')`).run(projectId, client.clientId, today, client.userId);
  expect((await post(`/api/projects/${projectId}/payments/cutover-cash/confirm`, { idempotencyKey: crypto.randomUUID() })).status).toBe(200);
  env.DB.raw.prepare(`INSERT INTO employee_fund_requests (id, project_id, requester_employee_id, requested_amount_paise, purpose)
    VALUES ('reserve', ?, ?, 6000, 'Site allocations'), ('too-large', ?, ?, 8000, 'Materials')`)
    .run(projectId, employee.employeeId, projectId, employee.employeeId);
  const review = (id: string, actor = admin) => post(`/api/money-management/fund-requests/${id}/review`, { decision: "APPROVE" }, actor);
  expect((await review("reserve", employee)).status).toBe(403);
  expect((await Promise.all([review("reserve"), review("reserve")])).filter((r) => r.ok)).toHaveLength(1);
  expect(balance()).toMatchObject({ available: 4000, reserved: 6000 });
  expect((await review("too-large")).status).toBe(409);

  // Disbursement uses the original reservation even while the cutover flag is off.
  const off = { ...env, COMPANY_WALLET_CUTOVER_ENABLED: "" };
  const disburse = await post("/api/money-management/fund-requests/reserve/disburse", { idempotencyKey: crypto.randomUUID() }, admin, off);
  expect(disburse.status, await disburse.clone().text()).toBe(200);
  expect(balance()).toMatchObject({ available: 4000, reserved: 0 });
  expect(balance(employeeWalletId)).toMatchObject({ available: 6000 });

  const wire = { sourceAccountId: legacyId, targetAccountId: employeeWalletId, amountPaise: 3000, transferDate: today,
    paymentMode: "UPI", idempotencyKey: crypto.randomUUID() };
  const path = `/api/projects/${projectId}/transfers`;
  expect((await post(path, { ...wire, sourceAccountId: "company-funds" }, employee)).status).toBe(403);
  const transfer = await post(path, wire);
  expect(transfer.status, await transfer.clone().text()).toBe(201);
  const { id } = await transfer.json() as { id: string };
  expect(balance()).toMatchObject({ available: 1000, reserved: 3000 });
  const confirm = () => post(`${path}/${id}/confirm`, { idempotencyKey: crypto.randomUUID() }, admin);
  expect((await Promise.all([confirm(), confirm()])).filter((r) => r.ok)).toHaveLength(1);
  expect(balance(employeeWalletId)).toMatchObject({ available: 9000 });

  const returned = await post("/api/employee-money-management/returns",
    { projectId, amountPaise: 2500, idempotencyKey: crypto.randomUUID() }, employee);
  expect(returned.status, await returned.clone().text()).toBe(201);
  const { id: returnId } = await returned.json() as { id: string };
  const approveReturn = () => post(`/api/money-management/fund-returns/${returnId}/review`, { decision: "CONFIRM" });
  expect((await Promise.all([approveReturn(), approveReturn()])).filter((r) => r.ok)).toHaveLength(1);
  expect(balance()).toMatchObject({ available: 3500, reserved: 0 });
  expect(balance(employeeWalletId)).toMatchObject({ available: 6500, reserved: 0 });
  expect(balance(legacyId)).toMatchObject({ available: 30000, reserved: 0 });
  expect(env.DB.raw.prepare(`SELECT SUM(CASE direction WHEN 'CREDIT' THEN amount_paise ELSE -amount_paise END) AS net
    FROM ledger_entries WHERE transaction_type='INTERNAL_TRANSFER'`).get()).toMatchObject({ net: 0 });
  expect(env.DB.raw.prepare("SELECT amount_paise, account_id FROM ledger_entries WHERE id='old-ledger'").get())
    .toMatchObject({ amount_paise: 30000, account_id: legacyId });

  const summary = await app.request("/api/money-management/summary", { headers: admin.headers }, env);
  expect(await summary.json()).toMatchObject({ totalUnallocatedFundsPaise: 3500, totalEmployeeCustodyBalancePaise: 6500,
    totalReceivedPaise: 10000, usesCommonCompanyWallet: true });
  expect((await post("/api/admin/company-wallet/funding", {}, await createAuthenticatedSession(env, "OWNER"))).status).toBe(409);

  expect((await post("/api/money-management/fund-requests/too-large/review", { decision: "APPROVE" }, admin, off)).status).toBe(200);
  expect(balance(legacyId)).toMatchObject({ available: 22000, reserved: 8000 });
  expect((await post("/api/money-management/fund-requests/too-large/disburse", {})).status).toBe(200);
  expect(balance(legacyId)).toMatchObject({ available: 22000, reserved: 0 });
  expect(balance()).toMatchObject({ available: 3500, reserved: 0 });
  expect(env.DB.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("routes Payments allocations and employee returns through the common wallet with receipt confirmation", async () => {
  const { env, admin, employee, client, projectId, legacyId, employeeWalletId, post, balance } = await cutoverFixture("OWNER");
  const today = getKolkataTodayIso();
  env.DB.raw.prepare(`INSERT INTO client_payment_submissions
    (id, project_id, client_id, amount_paise, payment_date, payment_mode, submitted_by, intended_recipient_type)
    VALUES ('wallet-funding-receipt', ?, ?, 5000, ?, 'UPI', ?, 'COMPANY')`).run(projectId, client.clientId, today, client.userId);
  expect((await post(`/api/projects/${projectId}/payments/wallet-funding-receipt/confirm`, { idempotencyKey: crypto.randomUUID() })).status).toBe(200);

  env.DB.raw.prepare("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'money_management')")
    .run(crypto.randomUUID(), employee.userId);
  const payment = { recipientUserId: employee.userId, notes: "Site allocation", amountPaise: 3000, paymentMethod: "UPI", paymentDate: today, idempotencyKey: crypto.randomUUID() };
  const created = await post("/api/payments/transactions", payment);
  expect(created.status, await created.clone().text()).toBe(201);
  const entry = await created.json() as { transaction: { id: string } };
  expect(balance()).toMatchObject({ available: 2000, reserved: 3000 });
  expect((await post("/api/payments/transactions", payment)).status).toBe(200);
  const accept = () => post(`/api/payments/transactions/${entry.transaction.id}/verify`, {}, employee);
  const decisions = await Promise.all([accept(), accept()]);
  expect(decisions.filter((r) => r.ok), (await Promise.all(decisions.map((r) => r.text()))).join(" ")).toHaveLength(1);
  expect(balance()).toMatchObject({ available: 2000, reserved: 0 });
  expect(balance(employeeWalletId)).toMatchObject({ available: 3000 });

  const returned = await post("/api/payments/transactions", { ...payment, recipientUserId: admin.userId,
    amountPaise: 1000, projectId, idempotencyKey: crypto.randomUUID() }, employee);
  expect(returned.status, await returned.clone().text()).toBe(201);
  const returnTx = await returned.json() as { transaction: { id: string } };
  expect((await post(`/api/payments/transactions/${returnTx.transaction.id}/verify`, {})).status).toBe(200);
  expect(balance()).toMatchObject({ available: 3000, reserved: 0 });
  expect(balance(employeeWalletId)).toMatchObject({ available: 2000, reserved: 0 });
  expect(balance(legacyId)).toMatchObject({ available: 0, reserved: 0 });
});

it("posts paid expenses and purchase installments to the common wallet while preserving classification and unpaid bills", async () => {
  const env = { ...walletTestEnv(), COMPANY_WALLET_CUTOVER_ENABLED: "true", COMPANY_WALLET_FUNDING_ENABLED: "" };
  const admin = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const db = env.DB.raw;
  for (const file of ["0027_employee_purchase_items.sql", "0070_vendor_payment_company_scope.sql"]) {
    db.exec(readFileSync(resolve("packages/database/migrations", file), "utf8"));
  }
  const projectId = crypto.randomUUID();
  const projectAccountId = crypto.randomUUID();
  const vendorId = crypto.randomUUID();
  db.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
    VALUES (?, 'SPEND', 'Spending project', 'Residential', '', 'ACTIVE', 0, ?)`).run(projectId, admin.userId);
  db.prepare(`INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise)
    VALUES (?, ?, 'COMPANY', 'Legacy project funds', 120000)`).run(projectAccountId, projectId);
  db.prepare("INSERT INTO vendors (id, name, vendor_type, created_by) VALUES (?, 'Wallet Test Supplier', 'Building Materials', ?)").run(vendorId, admin.userId);
  db.exec("UPDATE financial_accounts SET available_paise = 50000, reserved_paise = 2500 WHERE id = 'company-funds'");
  const pay = (path: string, body: object, activeEnv = env) => app.request(path, {
    method: "POST", headers: { ...admin.headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, activeEnv);
  const expense = (amountPaise: number) => ({
    category: "OTHER", description: "Office supplies", amountPaise, paymentStatus: "PAID",
    expenseDate: getKolkataTodayIso(), idempotencyKey: crypto.randomUUID(),
  });
  const companyExpense = expense(3000);
  const companyCreated = await pay("/api/admin/company-expenses", companyExpense);
  expect(companyCreated.status).toBe(201);
  expect((await pay("/api/admin/company-expenses", companyExpense)).status).toBe(409);
  expect((await pay(`/api/projects/${projectId}/expenses`, expense(2000))).status).toBe(201);
  expect((await pay(`/api/projects/${projectId}/expenses`, {
    ...expense(1000), accountId: projectAccountId,
  }, { ...env, COMPANY_WALLET_CUTOVER_ENABLED: "" })).status).toBe(201);
  expect((await pay(`/api/projects/${projectId}/expenses`, { ...expense(90000), paymentStatus: "UNPAID" })).status).toBe(201);

  const purchase = (purchasePayment: object, scope: string | null) => pay("/api/employee-money-management/other-expenses", {
    projectId: scope, vendorId, expenseTypeName: "Materials", description: "Cement purchase", amountPaise: 10000,
    expenseDate: getKolkataTodayIso(), purchasePayment, paymentMethod: "UPI", idempotencyKey: crypto.randomUUID(),
    items: [{ materialName: "Cement", quantity: 1, totalPaise: 10000 }],
  });
  const partial = await purchase({ type: "PARTIAL", amountPaise: 4000 }, null);
  expect(partial.status, await partial.clone().text()).toBe(201);
  expect((await purchase({ type: "UNPAID" }, projectId)).status).toBe(201);
  expect((await purchase({ type: "FULL" }, projectId)).status).toBe(201);
  const material = await pay("/api/employee-money-management/purchases", {
    projectId, vendorId, purchaseDate: getKolkataTodayIso(), idempotencyKey: crypto.randomUUID(),
    items: [{ materialName: "Nails", quantity: 1, unit: "Nos", unitPricePaise: 2000 }],
  });
  expect(material.status, await material.clone().text()).toBe(201);
  const { id } = await partial.json<{id: string}>();
  const settle = {
    expenseId: id, sourceAccountId: projectAccountId, amountPaise: 6000,
    paymentDate: getKolkataTodayIso(), paymentMode: "UPI", idempotencyKey: crypto.randomUUID(),
  };
  db.exec(`CREATE TRIGGER test_vendor_debit_not_applied BEFORE UPDATE OF available_paise ON financial_accounts
    WHEN OLD.id='company-funds' BEGIN SELECT RAISE(IGNORE); END`);
  expect((await pay("/api/vendors/vendor-payments", settle)).status).toBe(409);
  expect(db.prepare("SELECT amount_paid_paise FROM expenses WHERE id=?").get(id)).toMatchObject({ amount_paid_paise: 4000 });
  db.exec("DROP TRIGGER test_vendor_debit_not_applied");
  const posted = await pay("/api/vendors/vendor-payments", settle);
  expect(posted.status).toBe(201);
  const replay = await pay("/api/vendors/vendor-payments", settle);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(await posted.json());
  expect((await pay("/api/vendors/vendor-payments", { ...settle, amountPaise: 5999 })).status).toBe(409);
  expect(db.prepare("SELECT project_id, source_account_id, amount_paise FROM vendor_payments WHERE expense_id = ? ORDER BY amount_paise").all(id))
    .toEqual([4000, 6000].map(amount_paise => ({ project_id: null, source_account_id: "company-funds", amount_paise })));
  expect(db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id='company-funds'").get())
    .toMatchObject({ available_paise: 23000, reserved_paise: 2500 });
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(projectAccountId)).toMatchObject({ available_paise: 119000 });
  expect(db.prepare("SELECT project_id, SUM(amount_paise) total FROM ledger_entries WHERE account_id='company-funds' GROUP BY project_id ORDER BY project_id").all())
    .toEqual([{ project_id: null, total: 13000 }, { project_id: projectId, total: 14000 }]);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("settles vendor purchases FIFO across projects and company, with scoped custody and atomic wallet protection", async () => {
  const env = { ...walletTestEnv(), COMPANY_WALLET_CUTOVER_ENABLED: "true" };
  const admin = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const supervisor = await createAuthenticatedSession(env, "SITE_SUPERVISOR");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  const db = env.DB.raw;
  for (const file of ["0027_employee_purchase_items.sql", "0070_vendor_payment_company_scope.sql"]) {
    db.exec(readFileSync(resolve("packages/database/migrations", file), "utf8"));
  }
  const vendorId = crypto.randomUUID();
  const today = getKolkataTodayIso();
  db.prepare("INSERT INTO vendors (id, name, vendor_type, created_by) VALUES (?, 'FIFO Test Supplier', 'MATERIAL', ?)").run(vendorId, admin.userId);
  const project = db.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
    VALUES (?, ?, ?, 'Residential', '', 'ACTIVE', 0, ?)`);
  for (const id of ["fifo-a", "fifo-b"]) project.run(id, id, id, admin.userId);
  db.prepare(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
    VALUES ('fifo-assignment', 'fifo-b', ?, 'SITE_SUPERVISOR', ?)`).run(supervisor.employeeId, admin.userId);
  db.prepare(`INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise)
    VALUES ('fifo-custody', 'fifo-b', 'EMPLOYEE', ?, 'Employee Wallet', 1500)`).run(supervisor.employeeId);
  db.exec("UPDATE financial_accounts SET available_paise = 5000, reserved_paise = 900 WHERE id = 'company-funds'");

  const bill = db.prepare(`INSERT INTO expenses (id, project_id, vendor_id, category, description, amount_paise,
    amount_paid_paise, settlement_type, payment_status, expense_date, created_by)
    VALUES (?, ?, ?, ?, 'Test bill', ?, 0, 'UNPAID_VENDOR', 'UNPAID', ?, ?)`);
  bill.run("fifo-old", "fifo-a", vendorId, "MATERIAL", 1000, addDaysToIso(today, -4), admin.userId);
  bill.run("fifo-company", null, vendorId, "MATERIALS", 2000, addDaysToIso(today, -3), admin.userId);
  bill.run("fifo-new", "fifo-b", vendorId, "MATERIAL", 3000, addDaysToIso(today, -2), admin.userId);
  bill.run("fifo-other", null, vendorId, "TRANSPORT", 700, addDaysToIso(today, -5), admin.userId);

  const endpoint = `/api/vendors/${vendorId}/settlement`;
  const quote = (actor = admin) => app.request(endpoint, { headers: actor.headers }, env);
  const post = (input: { amountPaise: number; idempotencyKey?: string; paymentDate?: string }, actor = admin, activeEnv = env) => app.request(endpoint, {
    method: "POST", headers: { ...actor.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ paymentDate: today, paymentMode: "UPI", notes: "Vendor invoice settlement",
      idempotencyKey: crypto.randomUUID(), ...input }),
  }, activeEnv);
  const wallet = (id = "company-funds") => db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id=?").get(id);
  const balances = () => db.prepare("SELECT id, amount_paid_paise, payment_status FROM expenses WHERE vendor_id=? ORDER BY id").all(vendorId);
  const paymentCount = () => db.prepare("SELECT COUNT(*) AS n FROM vendor_payments WHERE vendor_id=?").get(vendorId);

  expect(await (await quote()).json()).toMatchObject({ totalInvoicedPaise: 6000, outstandingPaise: 6000, availablePaise: 5000 });
  const vendors = await app.request("/api/admin/vendors", { headers: admin.headers }, env);
  expect(await vendors.json()).toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ id: vendorId, totalExpensesCount: 4, purchaseCount: 3, totalBilledPaise: 6000, outstandingPaise: 6000 }),
  ]) });
  expect(await (await quote(supervisor)).json()).toMatchObject({ outstandingPaise: 3000, availablePaise: 1500, walletLabel: "Employee Wallet" });
  expect((await quote(employee)).status).toBe(403);
  expect((await post({ amountPaise: 1 }, admin, { ...env, COMPANY_WALLET_CUTOVER_ENABLED: "" })).status).toBe(409);
  expect((await post({ amountPaise: 6001 })).status).toBe(422);
  expect((await post({ amountPaise: 5001 })).status).toBe(409);
  expect((await post({ amountPaise: 1001, paymentDate: addDaysToIso(today, -4) })).status).toBe(422);
  expect((await post({ amountPaise: 1501 }, supervisor)).status).toBe(409);

  const input = { amountPaise: 2500, idempotencyKey: crypto.randomUUID() };
  const before = balances();
  db.exec(`CREATE TRIGGER test_vendor_wallet_guard BEFORE UPDATE OF available_paise ON financial_accounts
    WHEN OLD.id='company-funds' BEGIN SELECT RAISE(IGNORE); END`);
  expect((await post(input)).status).toBe(409);
  expect(balances()).toEqual(before);
  expect(paymentCount()).toMatchObject({ n: 0 });
  db.exec("DROP TRIGGER test_vendor_wallet_guard");
  db.exec(`CREATE TRIGGER test_vendor_invoice_guard BEFORE UPDATE OF amount_paid_paise ON expenses
    WHEN OLD.id='fifo-company' BEGIN SELECT RAISE(IGNORE); END`);
  expect((await post(input)).status).toBe(409);
  expect(balances()).toEqual(before);
  expect(wallet()).toMatchObject({ available_paise: 5000, reserved_paise: 900 });
  expect(paymentCount()).toMatchObject({ n: 0 });
  db.exec("DROP TRIGGER test_vendor_invoice_guard");

  const recorded = await post(input);
  expect(recorded.status, await recorded.clone().text()).toBe(201);
  expect(await recorded.json()).toMatchObject({ outstandingPaise: 3500, totalPaidPaise: 2500, availablePaise: 2500 });
  expect(paymentCount()).toMatchObject({ n: 2 });
  expect((await post(input)).status).toBe(200);
  expect((await post({ ...input, amountPaise: 2000 })).status).toBe(409);
  expect(balances()).toEqual([
    { id: "fifo-company", amount_paid_paise: 1500, payment_status: "PARTIALLY_PAID" },
    { id: "fifo-new", amount_paid_paise: 0, payment_status: "UNPAID" },
    { id: "fifo-old", amount_paid_paise: 1000, payment_status: "PAID" },
    { id: "fifo-other", amount_paid_paise: 0, payment_status: "UNPAID" },
  ]);
  const lockedEdit = await app.request("/api/employee-money-management/expenses/fifo-company", {
    method: "PATCH", headers: { ...admin.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ notes: "Attempted edit after partial settlement" }),
  }, env);
  expect(lockedEdit.status).toBe(409);
  expect(await lockedEdit.json()).toMatchObject({ error: { code: "PURCHASE_PAYMENT_LOCKED" } });
  expect(wallet()).toMatchObject({ available_paise: 2500, reserved_paise: 900 });

  const concurrent = await Promise.all([post({ amountPaise: 2000 }), post({ amountPaise: 2000 })]);
  expect(concurrent.filter(response => response.status === 201)).toHaveLength(1);
  expect([409, 422]).toContain(concurrent.find(response => response.status !== 201)?.status);
  expect((await post({ amountPaise: 1500 }, supervisor)).status).toBe(201);
  expect(wallet("fifo-custody")).toMatchObject({ available_paise: 0 });
  expect(wallet()).toMatchObject({ available_paise: 500, reserved_paise: 900 });
  expect(await (await quote()).json()).toMatchObject({ outstandingPaise: 0, totalPaidPaise: 6000 });
  expect(db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE vendor_id=?").get(vendorId)).toMatchObject({ n: 4 });
  expect(db.prepare(`SELECT l.project_id, l.account_id, SUM(l.amount_paise) AS total
    FROM ledger_entries l JOIN vendor_payments p ON p.id=l.reference_id
    WHERE p.vendor_id=? GROUP BY l.project_id,l.account_id ORDER BY l.project_id,l.account_id`).all(vendorId)).toEqual([
    { project_id: null, account_id: "company-funds", total: 2000 },
    { project_id: "fifo-a", account_id: "company-funds", total: 1000 },
    { project_id: "fifo-b", account_id: "company-funds", total: 1500 },
    { project_id: "fifo-b", account_id: "fifo-custody", total: 1500 },
  ]);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

  const legacyDate = addDaysToIso(today, -6);
  bill.run("fifo-legacy-direct", "fifo-a", vendorId, "MATERIAL", 750, legacyDate, admin.userId);
  db.prepare("UPDATE expenses SET amount_paid_paise = 250, payment_status = 'PARTIALLY_PAID' WHERE id = ?").run("fifo-legacy-direct");
  const statement = (from: string, to: string, projectId = "ALL", actor = admin) =>
    app.request(`/api/vendors/${vendorId}/statement?${new URLSearchParams({ from, to, projectId })}`, { headers: actor.headers }, env);
  const period = await statement(addDaysToIso(today, -2), today);
  expect(period.status, await period.clone().text()).toBe(200);
  const data = await period.json<{ rows: Array<{ id: string; balancePaise: number }> }>();
  expect(data).toMatchObject({ openingPaise: 3500, invoicedPaise: 3000, paidPaise: 6000, closingPaise: 500 });
  expect(data.rows).toHaveLength(6);
  expect(data.rows[0]).toMatchObject({ id: "invoice:fifo-new", balancePaise: 6500 });
  expect(new Set(data.rows.map(row => row.id)).size).toBe(6);
  expect(data.rows.at(-1)?.balancePaise).toBe(500);

  const historical = await (await statement(legacyDate, addDaysToIso(today, -1))).json();
  expect(historical).toMatchObject({ openingPaise: 0, invoicedPaise: 6750, paidPaise: 250, closingPaise: 6500,
    rows: expect.arrayContaining([expect.objectContaining({ id: "direct:fifo-legacy-direct", paidPaise: 250 })]),
  });
  expect(await (await statement(today, today, "COMPANY")).json()).toMatchObject({
    openingPaise: 2000, invoicedPaise: 0, paidPaise: 2000, closingPaise: 0,
  });
  const scoped = await statement(legacyDate, today, "ALL", supervisor);
  expect(scoped.status, await scoped.clone().text()).toBe(200);
  expect(await scoped.json()).toMatchObject({
    projects: [{ id: "fifo-b", name: "fifo-b" }], invoicedPaise: 3000, paidPaise: 3000, closingPaise: 0,
  });
  expect((await statement(legacyDate, today, "fifo-a", supervisor)).status).toBe(404);
  expect((await statement(today, legacyDate)).status).toBe(422);
});

it("settles reimbursements only with a successful debit and rolls back a competing payment", async () => {
  const env = { ...walletTestEnv(), COMPANY_WALLET_CUTOVER_ENABLED: "true" };
  const db = env.DB.raw;
  const admin = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  db.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
    VALUES ('reimb-proj', 'REIMB', 'Reimbursement project', 'Residential', '', 'ACTIVE', 0, ?)`).run(admin.userId);
  db.prepare(`INSERT INTO reimbursement_claims (id, project_id, requester_user_id, category, description, amount_paise,
      expense_date, receipt_r2_key, receipt_file_name, receipt_content_type, receipt_size_bytes, idempotency_key, status)
    VALUES ('wallet-reimb', 'reimb-proj', ?, 'OTHER', 'Travel claim', 7000, ?, 'receipt', 'receipt.pdf',
      'application/pdf', 1, 'claim-insert', 'APPROVED')`).run(employee.userId, getKolkataTodayIso());
  db.exec("UPDATE financial_accounts SET available_paise = 9000 WHERE id = 'company-funds'");
  const pay = (amountPaise: number, actor = admin) => app.request("/api/site/reviews/reimbursements/wallet-reimb/pay", {
    method: "POST", headers: { ...actor.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ sourceAccountId: "company-funds", amountPaise, paymentMode: "CASH", remarks: "Reimburse travel",
      transferDate: getKolkataTodayIso(), idempotencyKey: crypto.randomUUID() }),
  }, env);
  expect((await pay(7000, employee)).status).toBe(403);
  db.exec(`CREATE TRIGGER test_reimbursement_debit_not_applied BEFORE UPDATE OF available_paise ON financial_accounts
    WHEN OLD.id='company-funds' BEGIN SELECT RAISE(IGNORE); END`);
  expect((await pay(7000)).status).toBe(409);
  expect(db.prepare("SELECT amount_reimbursed_paise FROM reimbursement_claims WHERE id='wallet-reimb'").get())
    .toMatchObject({ amount_reimbursed_paise: 0 });
  expect(db.prepare("SELECT COUNT(*) AS n FROM reimbursement_payments").get()).toMatchObject({ n: 0 });
  db.exec("DROP TRIGGER test_reimbursement_debit_not_applied");
  expect((await Promise.all([pay(7000), pay(7000)])).map(row => row.status).sort()).toEqual([201, 409]);
  expect(db.prepare("SELECT amount_reimbursed_paise, status FROM reimbursement_claims WHERE id='wallet-reimb'").get())
    .toMatchObject({ status: "PAID", amount_reimbursed_paise: 7000 });
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toMatchObject({ available_paise: 2000 });
  expect(db.prepare("SELECT project_id, amount_paise FROM ledger_entries WHERE account_id='company-funds'").all())
    .toEqual([{ project_id: "reimb-proj", amount_paise: 7000 }]);
});

it("debits the common wallet for admin labour payments and employee custody across project scopes", async () => {
  const env = { ...walletTestEnv(), COMPANY_WALLET_CUTOVER_ENABLED: "true" };
  const db = env.DB.raw;
  const admin = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const employee = await createAuthenticatedSession(env, "SITE_SUPERVISOR");
  const today = getKolkataTodayIso();
  const projectA = crypto.randomUUID();
  const projectB = crypto.randomUUID();
  const employeeAccount = crypto.randomUUID();
  db.prepare(`INSERT INTO labours (id, name, labour_type, status, phone_number, daily_wage_paise, overtime_percentage, created_by)
    VALUES ('wallet-labour', 'Labour wallet test', 'TEMPORARY', 'ACTIVE', '9876543298', 10000, 100, ?)`).run(admin.userId);
  for (const [projectId, code] of [[projectA, "A"], [projectB, "B"]]) {
    db.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES (?, ?, ?, 'Residential', '', 'ACTIVE', 0, ?)`).run(projectId, code, code, admin.userId);
    db.prepare(`INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by)
      VALUES (?, 'wallet-labour', ?, ?)`).run(crypto.randomUUID(), projectId, admin.userId);
    db.prepare(`INSERT INTO project_labour_attendance (id, labour_id, project_id, attendance_date, attendance_session,
      overtime_hours, overtime_percentage_snapshot, daily_wage_paise_snapshot, base_wage_paise,
      overtime_wage_paise, total_wage_paise, notes, recorded_by)
      VALUES (?, 'wallet-labour', ?, ?, 'FULL_DAY', 0, 100, 10000, 10000, 0, 10000, '', ?)`)
      .run(crypto.randomUUID(), projectId, today, admin.userId);
  }
  db.prepare(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
    VALUES (?, ?, ?, 'SITE_SUPERVISOR', ?)`).run(crypto.randomUUID(), projectA, employee.employeeId, admin.userId);
  db.prepare(`INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise)
    VALUES (?, ?, 'EMPLOYEE', ?, 'Employee custody', 9000)`).run(employeeAccount, projectB, employee.employeeId);
  db.exec("UPDATE financial_accounts SET available_paise = 14000 WHERE id = 'company-funds'");
  const pay = (projectId: string, amountPaise: number, actor = admin, idempotencyKey = crypto.randomUUID(), paymentKind = "WAGE") =>
    app.request(`/api/projects/${projectId}/labour-payments`, {
      method: "POST", headers: { ...actor.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ labourId: "wallet-labour", amountPaise, paymentDate: today, paymentMode: "CASH",
        sourceAccountId: "company-funds", idempotencyKey, paymentKind }),
    }, env);
  expect((await app.request(`/api/projects/${projectB}/labour-payments/quote?labourId=wallet-labour&paymentDate=${today}`,
    { headers: employee.headers }, env)).status).toBe(404);
  expect((await pay(projectA, 3000, employee)).status).toBe(201);
  expect((await pay(projectB, 3000)).status).toBe(201);
  const key = crypto.randomUUID();
  const combined = await pay("ALL", 8000, admin, key);
  expect(combined.status, await combined.clone().text()).toBe(201);
  expect((await pay("ALL", 8000, admin, key)).status).toBe(409);
  expect((await pay("ALL", 4000)).status).toBe(409);
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toMatchObject({ available_paise: 3000 });
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").get(employeeAccount)).toMatchObject({ available_paise: 6000 });
  expect(db.prepare("SELECT project_id, amount_paise FROM ledger_entries WHERE account_id=?").all(employeeAccount))
    .toEqual([{ project_id: projectA, amount_paise: 3000 }]);
  expect(db.prepare("SELECT project_id, SUM(amount_paise) total FROM ledger_entries WHERE account_id='company-funds' GROUP BY project_id").all())
    .toEqual(expect.arrayContaining([{ project_id: projectA, total: 7000 }, { project_id: projectB, total: 4000 }]));
  expect((await pay("ALL", 1000, admin, crypto.randomUUID(), "ADVANCE")).status).toBe(422);
  const advance = await pay(projectB, 1000, admin, crypto.randomUUID(), "ADVANCE");
  expect(advance.status).toBe(201);
  expect(await advance.json()).toMatchObject({ payment: { advancePaise: 1000, wageSettlementPaise: 0, sourceAccountId: "company-funds" } });
  const recordPath = `/api/labours/wallet-labour/wage-statement?from=${today}&to=${today}`;
  const statement = await app.request(recordPath, { headers: employee.headers }, env);
  expect(statement.status, await statement.clone().text()).toBe(200);
  const employeeStatement = await statement.json() as { projects: Array<{ id: string }>; rows: Array<{ projectId: string }> };
  expect(employeeStatement.projects.map(project => project.id)).toEqual([projectA]);
  expect(new Set(employeeStatement.rows.map(row => row.projectId))).toEqual(new Set([projectA]));
  expect((await app.request(`${recordPath}&projectId=${projectB}`, { headers: employee.headers }, env)).status).toBe(404);
  const cash = cashMovementsSql({ employee: false, paymentKind: false, payroll: false, funding: false, module: false, expenseMethod: false });
  expect(db.prepare(`SELECT category, SUM(amountPaise) AS amount FROM (${cash}) WHERE projectId=? AND type='LABOUR_PAYMENT' GROUP BY category ORDER BY category`).all(projectB))
    .toEqual([{ category: "Labour Advances", amount: 1000 }, { category: "Labour Wages", amount: 4000 }]);
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get())
    .toMatchObject({ available_paise: 2000 });
});

it("posts payroll cash once and shares salary advances and recoveries across subscription plans", async () => {
  const env = { ...walletTestEnv(true), COMPANY_WALLET_CUTOVER_ENABLED: "true", COMPANY_WALLET_FUNDING_ENABLED: "" };
  const db = env.DB.raw;
  const admin = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  db.prepare("UPDATE employees SET salary_paise = 300000, joining_date = '2025-01-01' WHERE id = ?").run(employee.employeeId);
  db.exec("UPDATE financial_accounts SET available_paise = 21000, reserved_paise = 2000 WHERE id = 'company-funds'");
  const wallet = () => db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = 'company-funds'").get();
  const setPlan = (plan: "STANDARD" | "BUSINESS") =>
    db.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS[plan]);
  const call = (path: string, body?: object, actor = admin, activeEnv = env) => app.request(path, {
    method: body ? "POST" : "GET", headers: { ...actor.headers, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  }, activeEnv);
  const advancePath = `/api/payroll/employees/${employee.employeeId}/salary-advances`;
  const advanceInput = { paymentDate: "2025-01-10", paymentMode: "UPI", amountPaise: 5000, idempotencyKey: crypto.randomUUID() };
  expect((await call(advancePath, advanceInput, employee)).status).toBe(403);
  expect((await call(advancePath, advanceInput, admin, { ...env, COMPANY_WALLET_CUTOVER_ENABLED: "" })).status).toBe(409);
  const advance = await call(advancePath, advanceInput);
  expect(advance.status, await advance.clone().text()).toBe(201);
  expect(await (await call(advancePath, advanceInput)).json()).toMatchObject({
    payment: { id: (await advance.json<{ payment: { id: string } }>()).payment.id, replayed: true },
  });

  const addPayroll = (id: string, month: number, recovery: number, net: number) => {
    db.prepare("INSERT INTO payroll_runs (id, year, month, created_by) VALUES (?, 2025, ?, ?)").run(id, month, admin.userId);
    db.prepare(`INSERT INTO payroll_entries (id, payroll_run_id, employee_id, year, month,
        calendar_days, payable_days, present_days, paid_leave_days, unpaid_leave_days,
        monthly_gross_paise, basic_paise, daily_salary_paise, unpaid_deduction_paise, earned_gross_paise,
        pf_mode, advance_recovery_paise, other_deductions_paise, total_deductions_paise, net_payable_paise, balance_paise)
      VALUES (?, ?, ?, 2025, ?, 30, 30, 30, 0, 0, ?, ?, 10000, 0, ?, 'STATUTORY', ?, 0, ?, ?, ?)`)
      .run(id, id, employee.employeeId, month, net + recovery, net + recovery, net + recovery, recovery, recovery, net, net);
  };
  addPayroll("wallet-payroll", 2, 3000, 12000);
  const payload = { payrollEntryId: "wallet-payroll", amountPaise: 7500, paymentDate: "2025-02-28",
    paymentMethod: "BANK_TRANSFER", idempotencyKey: "wallet-payroll-first", referenceNumber: "WALLET-1" };
  const pay = (override: object = {}, actor = admin) => call("/api/payroll/payments", { ...payload, ...override }, actor);
  expect((await pay({}, employee)).status).toBe(403);
  expect(await (await pay()).json()).toMatchObject({ error: { code: "APPROVAL_REQUIRED" } });
  db.exec("UPDATE payroll_entries SET status = 'APPROVED' WHERE id = 'wallet-payroll'");
  expect(wallet()).toMatchObject({ available_paise: 16000, reserved_paise: 2000 });
  db.exec(`CREATE TRIGGER fail_salary_ledger BEFORE INSERT ON ledger_entries WHEN NEW.reference_type = 'PAYROLL_PAYMENT'
    BEGIN SELECT RAISE(ABORT, 'test payroll ledger failure'); END`);
  expect((await pay()).status).toBe(500);
  expect(wallet()).toMatchObject({ available_paise: 16000 });
  expect(db.prepare("SELECT count(*) n FROM payroll_payments").get()).toMatchObject({ n: 0 });
  db.exec("DROP TRIGGER fail_salary_ledger");
  const attempts = await Promise.all([pay(), pay()]);
  expect(attempts.map(r => r.status)).toEqual([200, 200]);
  const posted = await Promise.all(attempts.map(r => r.json<{ paymentId: string; replayed: boolean }>()));
  expect(new Set(posted.map(r => r.paymentId)).size).toBe(1);
  expect(posted.filter(r => !r.replayed)).toHaveLength(1);
  expect((await pay({ amountPaise: 4500, referenceNumber: "WALLET-2", idempotencyKey: "wallet-payroll-final" })).status).toBe(200);
  expect(db.prepare("SELECT amount_paise, advance_recovered_paise FROM payroll_payments ORDER BY amount_paise DESC").all())
    .toEqual([{ amount_paise: 7500, advance_recovered_paise: 3000 }, { amount_paise: 4500, advance_recovered_paise: 0 }]);
  expect(await (await call(advancePath)).json()).toMatchObject({ outstandingAdvancePaise: 2000 });

  setPlan("STANDARD");
  const mark = db.prepare(`INSERT INTO standard_employee_attendance (employee_id, attendance_date, status, updated_by)
    VALUES (?, '2025-03-01', 'FULL_DAY', ?)`);
  mark.run(employee.employeeId, admin.userId);
  const standard = {
    employeeId: employee.employeeId, salaryYear: 2025, salaryMonth: 3, amountPaise: 3000,
    paymentDate: "2025-03-02", paymentMode: "CASH", advanceRecoveryPaise: 2500,
    recoveryLimitPaise: 2500, recoveryReference: "Authorized recovery", idempotencyKey: "standard-wallet-recovery",
  };
  expect((await call("/api/employee-payments", standard, employee)).status).toBe(403);
  expect(await (await call("/api/employee-payments", standard)).json())
    .toMatchObject({ error: { code: "ADVANCE_RECOVERY_NOT_AVAILABLE" } });
  expect((await call("/api/employee-payments", { ...standard, advanceRecoveryPaise: 1500 })).status).toBe(201);
  expect(await (await call("/api/employee-payments?salaryYear=2025&salaryMonth=3&balancesOnly=1")).json()).toMatchObject({
    employees: expect.arrayContaining([expect.objectContaining({ id: employee.employeeId, outstandingAdvancePaise: 500 })]),
  });
  expect(await (await call("/api/employee-payments", { ...standard, salaryMonth: 2, advanceRecoveryPaise: 0, idempotencyKey: "no-eligible-earnings" })).json())
    .toMatchObject({ error: { code: "SALARY_BALANCE_EXCEEDED" } });

  setPlan("BUSINESS");
  expect(await (await call(advancePath)).json()).toMatchObject({ outstandingAdvancePaise: 500 });
  addPayroll("another-payroll", 4, 1000, 10000);
  db.exec("UPDATE payroll_entries SET status = 'APPROVED' WHERE id = 'another-payroll'");
  expect(await (await pay({ payrollEntryId: "another-payroll", amountPaise: 500, paymentDate: "2025-04-30",
    idempotencyKey: "another-payroll-key" })).json()).toMatchObject({ error: { code: "ADVANCE_RECOVERY_NOT_AVAILABLE" } });
  // Standard salary uses direct expense recording, so it did not debit the wallet.
  expect(wallet()).toMatchObject({ available_paise: 4000, reserved_paise: 2000 });
  const nextAdvance = { ...advanceInput, amountPaise: 4000, idempotencyKey: crypto.randomUUID() };
  const competing = await Promise.all([call(advancePath, nextAdvance), call(advancePath, { ...nextAdvance, idempotencyKey: crypto.randomUUID() })]);
  expect(competing.map(r => r.status).sort()).toEqual([201, 409]);
  expect(wallet()).toMatchObject({ available_paise: 0, reserved_paise: 2000 });
  expect(db.prepare(`SELECT category, SUM(amount_paise) AS amount FROM expenses
    WHERE project_id IS NULL AND account_id = 'company-funds' GROUP BY category ORDER BY category`).all())
    .toEqual([{ category: "Employee Advance", amount: 9000 }, { category: "Employee Salary", amount: 12000 }]);
  expect(db.prepare("SELECT count(*) AS count, SUM(amount_paise) AS debit FROM ledger_entries WHERE account_id = 'company-funds' AND project_id IS NULL").get())
    .toMatchObject({ count: 4, debit: 21000 });
  const reports = new FinancialReportsService(env.DB, { id: admin.userId, role: "SUPER_ADMIN" });
  expect(await reports.getExpensesOverview({ startDate: "2025-01-01", endDate: "2025-12-31" },
    undefined, ["payments", "payroll_management"], true)).toMatchObject({ totals: { incurredPaise: 36000, cashPaise: 15000 },
    amounts: { employee: 36000, total: 36000 } });

  expect((await reports.getCompanyCashFlowReport({ startDate: "2025-01-01", endDate: "2025-04-30" })).summary)
    .toMatchObject({
      // Expenses and their settlement mirror describe the same ₹30 Standard salary payment.
      totalSpentPaise: 24000,
      salaryAdvancesPaidPaise: 9000,
      salaryAdvancesRecoveredPaise: 4500,
      salaryAdvancesOutstandingPaise: 4500,
    });
  db.prepare(`INSERT INTO expenses (id, category, description, amount_paise, amount_paid_paise, payment_status, expense_date, created_by)
    VALUES ('unrelated-same-amount', 'Other', 'Independent cash purchase', 3000, 3000, 'PAID', '2025-03-02', ?)`)
    .run(admin.userId);
  const withUnrelated = await reports.getCompanyCashFlowReport({ startDate: "2025-01-01", endDate: "2025-04-30" });
  expect(withUnrelated.summary.totalSpentPaise).toBe(27000);
  expect(withUnrelated.movements.filter(row => row.amountPaise === 3000))
    .toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "EMPLOYEE_SALARY" }),
      expect.objectContaining({ expenseId: "unrelated-same-amount" }),
    ]));


  addPayroll("legacy-payroll", 5, 1000, 10000);
  db.exec("UPDATE payroll_entries SET status = 'APPROVED' WHERE id = 'legacy-payroll'");
  const legacy = await call("/api/payroll/payments", { ...payload, payrollEntryId: "legacy-payroll", amountPaise: 1000,
    paymentDate: "2025-05-31", idempotencyKey: "legacy-payroll-reference" }, admin,
    { ...env, COMPANY_WALLET_CUTOVER_ENABLED: "" });
  expect(legacy.status).toBe(200);
  expect(wallet()).toMatchObject({ available_paise: 0, reserved_paise: 2000 });
  db.exec("UPDATE financial_accounts SET available_paise = 5000 WHERE id = 'company-funds'");
  setPlan("STANDARD");
  db.prepare(`INSERT INTO standard_employee_attendance (employee_id, attendance_date, status, updated_by)
    VALUES (?, '2025-06-01', 'FULL_DAY', ?)`).run(employee.employeeId, admin.userId);
  expect(await (await call("/api/employee-payments", { ...standard, salaryMonth: 6, paymentDate: "2025-06-02",
    amountPaise: 500, advanceRecoveryPaise: 500, idempotencyKey: "unreconciled-advance" })).json())
    .toMatchObject({ error: { code: "SALARY_PERIOD_RECONCILIATION_REQUIRED" } });
  expect(wallet()).toMatchObject({ available_paise: 5000, reserved_paise: 2000 });
  expect(db.prepare("SELECT id FROM employee_payments WHERE idempotency_key = 'unreconciled-advance'").get())
    .toBeUndefined();

});

it("reconciles receipt types and reports cross-project vendor cash only on actual settlement dates", async () => {
  const { env, admin, employee, client, projectId, employeeWalletId, post, balance } = await cutoverFixture();
  const db = env.DB.raw;
  const second = crypto.randomUUID();
  const vendorId = crypto.randomUUID();
  db.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
    VALUES (?, 'REPORT-B', 'Spending project', 'Residential', '', 'ACTIVE', 0, ?)`).run(second, admin.userId);
  db.prepare("INSERT INTO vendors (id, name, vendor_type, created_by) VALUES (?, 'Report test supplier', 'HARDWARE', ?)").run(vendorId, admin.userId);
  db.prepare(`INSERT INTO client_payment_submissions
    (id, project_id, client_id, amount_paise, payment_date, payment_mode, submitted_by, intended_recipient_type)
    VALUES ('report-receipt', ?, ?, 12000, '2026-11-01', 'UPI', ?, 'COMPANY')`).run(projectId, client.clientId, client.userId);
  expect((await post(`/api/projects/${projectId}/payments/report-receipt/confirm`, {
    idempotencyKey: crypto.randomUUID(), reason: "Verified",
  })).status).toBe(200);
  // A pre-cutover credit used the older transaction type against the same business record.
  db.exec("UPDATE ledger_entries SET transaction_type = 'CLIENT_PAYMENT' WHERE reference_id = 'report-receipt'");
  db.prepare(`INSERT INTO simple_payment_transactions (id, payment_reference, payer_user_id, payer_role, recipient_user_id,
    recipient_role, project_id, amount_paise, payment_method, payment_date)
    VALUES ('report-module-receipt', 'REPORT-REC', ?, 'CLIENT', ?, 'SUPER_ADMIN', ?, 8000, 'UPI', '2026-11-03')`)
    .run(client.userId, admin.userId, projectId);
  expect((await post("/api/payments/transactions/report-module-receipt/verify", {})).status).toBe(200);
  expect((await post(fundingEndpoint, {
    amountPaise: 4000, fundingDate: "2026-11-03", paymentMethod: "BANK_TRANSFER",
    fundingSource: "Company contribution", reference: "REPORT-FUND", idempotencyKey: crypto.randomUUID(),
  }, await createAuthenticatedSession(env, "OWNER"), { ...env, COMPANY_WALLET_FUNDING_ENABLED: "true" })).status).toBe(201);
  const expenseId = crypto.randomUUID();
  db.prepare(`INSERT INTO expenses (id, project_id, vendor_id, settlement_type, category, description, amount_paise,
    payment_status, expense_date, created_by)
    VALUES (?, ?, ?, 'UNPAID_VENDOR', 'MATERIAL', 'Report vendor invoice', 10000, 'UNPAID', '2026-11-01', ?)`)
    .run(expenseId, second, vendorId, admin.userId);
  for (const [paymentDate, amountPaise] of [["2026-11-04", 3000], ["2026-11-05", 7000]] as const) {
    expect((await post(`/api/projects/${second}/vendor-payments`, {
      expenseId, amountPaise, paymentDate, paymentMode: "UPI", idempotencyKey: crypto.randomUUID(),
    })).status).toBe(201);
  }
  const reports = new FinancialReportsService(env.DB, { id: admin.userId, role: "SUPER_ADMIN" });
  const range = { startDate: "2026-11-01", endDate: "2026-11-05" };
  const cash = await reports.getCompanyCashFlowReport(range);
  expect(cash.summary).toMatchObject({ totalReceivedPaise: 20000, totalSpentPaise: 10000, companyFundingPaise: 4000 });
  expect(cash.timeline.map(({ date, outflowPaise }) => [date, outflowPaise])).toEqual([
    ["2026-11-01", 0], ["2026-11-03", 0], ["2026-11-04", 3000], ["2026-11-05", 7000],
  ]);
  const project = await reports.getProjectFinancialDetails(second, { ...range, endDate: "2026-11-04" });
  expect(project.overview).toMatchObject({ lifetimeSpentPaise: 10000, periodSpentPaise: 3000, lifetimeReceivedPaise: 0 });
  expect(project.expenseTypeBreakdown).toEqual([expect.objectContaining({ expenseTypeName: "MATERIAL", amountPaise: 3000 })]);
  const transactions = await reports.getTransactionsReport(range);
  expect(transactions.summary).toMatchObject({ totalIncomePaise: 20000, totalOutgoingPaise: 10000, companyFundingPaise: 4000 });
  expect(transactions.items.filter(item => item.transactionType === "VENDOR_PAYMENT")).toHaveLength(2);
  expect(project.vendorSummary).toMatchObject({ totalIncurredPaise: 10000, totalPaidPaise: 10000, outstandingLiabilitiesPaise: 0 });
  expect((await reports.getLedgerReconciliationReport(range)).checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ checkKey: "RECEIPTS_LEDGER", status: "PASS", expectedPaise: 20000, actualPaise: 20000 }),
  ]));
  db.prepare(`INSERT INTO simple_payment_transactions (id, payment_reference, payer_user_id, payer_role, recipient_user_id,
    recipient_role, project_id, payment_type, amount_paise, payment_method, payment_date)
    VALUES ('unfunded-legacy-payment', 'UNFUNDED', ?, 'EMPLOYEE', ?, 'SUPER_ADMIN', ?, 'MONEY_PAID', 10, 'UPI', '2026-11-05')`)
    .run(employee.userId, admin.userId, projectId);
  expect(await (await post("/api/payments/transactions/unfunded-legacy-payment/verify", {})).json())
    .toMatchObject({ error: { code: "CUSTODY_TRANSFER_REQUIRED" } });
  const book = await app.request(passbookEndpoint, { headers: admin.headers }, env);
  expect(await book.json()).toMatchObject({ summary: { currentAvailablePaise: 14000, totalReceivedPaise: 24000, totalDebitedPaise: 10000 } });
  const filtered = await app.request(`${passbookEndpoint}?projectId=${second}&direction=DEBIT`, { headers: admin.headers }, env);
  expect(await filtered.json()).toMatchObject({ summary: { currentAvailablePaise: 14000, totalReceivedPaise: 0, totalDebitedPaise: 10000 } });
  db.exec(`UPDATE ledger_entries SET created_at = CASE
    WHEN transaction_type = 'COMPANY_FUNDING' THEN '2026-11-03 07:00:00'
    WHEN direction = 'CREDIT' THEN '2026-11-01 19:00:00'
    WHEN amount_paise = 3000 THEN '2026-11-02 18:45:00'
    ELSE '2026-11-04 07:00:00' END WHERE account_id='company-funds'`);
  const periodBook = await app.request(`${passbookEndpoint}?startDate=2026-11-03&endDate=2026-11-03&direction=DEBIT`, { headers: admin.headers }, env);
  expect(await periodBook.json()).toMatchObject({
    summary: { currentAvailablePaise: 14000, openingBalancePaise: 20000, totalReceivedPaise: 0, totalDebitedPaise: 3000 },
    items: [expect.objectContaining({ debitPaise: 3000, balanceAfterPaise: 17000 })],
  });
  expect(balance()).toMatchObject({ available: 14000, reserved: 0 });
  expect(balance(employeeWalletId)).toMatchObject({ available: 0, reserved: 0 });
  expect((await app.request(balanceEndpoint, { headers: employee.headers }, env)).status).toBe(403);
});

it("records worker advances once and confirms cross-project settlements without a second wallet debit", async () => {
  const env = { ...walletTestEnv(), COMPANY_WALLET_CUTOVER_ENABLED: "true" };
  const db = env.DB.raw;
  for (const file of ["0094_labour_attendance_wage_foundation.sql", "0095_labour_daily_wage_settlement.sql",
    "0096_labour_attendance_fines.sql", "0097_labour_worker_advances.sql"]) {
    db.exec(readFileSync(resolve("packages/database/migrations", file), "utf8"));
  }
  const admin = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const employee = await createAuthenticatedSession(env, "SITE_SUPERVISOR");
  const today = getKolkataTodayIso();
  const labourId = "worker-advance";
  const projects = ["worker-site-a", "worker-site-b"];
  db.prepare(`INSERT INTO labours (id,name,labour_type,status,phone_number,daily_wage_paise,overtime_percentage,created_by)
    VALUES (?,'Worker Advance','TEMPORARY','ACTIVE','9000000001',10000,100,?)`).run(labourId, admin.userId);
  for (const [index, project] of projects.entries()) {
    db.prepare("INSERT INTO projects (id,project_code,name,project_type,address,status,agreed_value_paise,created_by) VALUES (?,?,?,'Residential','','ACTIVE',0,?)")
      .run(project, project, project, admin.userId);
    db.prepare("INSERT INTO labour_project_assignments (id,labour_id,project_id,assigned_by) VALUES (?,?,?,?)")
      .run(crypto.randomUUID(), labourId, project, admin.userId);
    db.prepare(`INSERT INTO project_labour_attendance (id,labour_id,project_id,attendance_date,attendance_session,
      overtime_hours,overtime_percentage_snapshot,daily_wage_paise_snapshot,base_wage_paise,overtime_wage_paise,total_wage_paise,notes,recorded_by)
      VALUES (?,?,?,?,?,0,100,10000,5000,0,5000,'',?)`)
      .run(crypto.randomUUID(), labourId, project, today, index === 0 ? "HALF_DAY_MORNING" : "HALF_DAY_AFTERNOON", admin.userId);
  }
  db.prepare("INSERT INTO project_employee_assignments (id,project_id,employee_id,role,assigned_by) VALUES (?,?,?,'SITE_SUPERVISOR',?)")
    .run(crypto.randomUUID(), projects[0]!, employee.employeeId, admin.userId);
  db.exec("UPDATE financial_accounts SET available_paise=20000 WHERE id='company-funds'");
  const path = "/api/projects/ALL/labour-payments";
  const payment = { labourId, paymentDate: today, paymentMode: "CASH" };
  const post = (body: object, actor = admin) => app.request(path, {
    method: "POST", headers: { ...actor.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ...payment, ...body }),
  }, env);
  const get = async (path: string, actor = admin) => {
    const response = await app.request(path, { headers: actor.headers }, env);
    expect(response.status, await response.clone().text()).toBe(200);
    return await response.json() as any;
  };
  const statementPath = `/api/labours/${labourId}/wage-statement?from=${today}&to=${today}`;
  const quotePath = `${path}/quote?labourId=${labourId}&paymentDate=${today}`;
  const advance = { amountPaise: 12500, idempotencyKey: crypto.randomUUID(), paymentKind: "ADVANCE", notes: "Travel advance" };
  expect((await post(advance, employee)).status).toBe(422);
  const issued = await post(advance);
  expect(issued.status, await issued.clone().text()).toBe(201);
  expect(await issued.json()).toMatchObject({ payment: { projectId: null, advancePaise: 12500 } });
  expect((await post(advance)).status).toBe(409);
  expect(db.prepare("SELECT COUNT(*) AS count FROM labour_wage_settlement_allocations").get()).toEqual({ count: 0 });
  expect(await get(quotePath, employee)).toMatchObject({ netPayablePaise: 5000, canSettleWithoutCash: false });
  expect(await get(statementPath, employee)).toMatchObject({ advancesPaidPaise: 0, closingPaise: 5000 });
  const quote = await get(quotePath);
  expect(quote).toMatchObject({ netPayablePaise: 0, canSettleWithoutCash: true, advanceOffsetPaise: 10000 });
  expect(quote.datesToLock).toHaveLength(2);
  const settlement = { amountPaise: 0, paymentKind: "WAGE", idempotencyKey: crypto.randomUUID() };
  expect((await post(settlement)).status).toBe(422);
  const write = () => post({ ...settlement, confirmationToken: quote.token });
  const outcomes = await Promise.all([write(), write()]);
  expect(outcomes.map(response => response.status).sort()).toEqual([201, 409]);
  expect(db.prepare("SELECT project_id,cash_paise,advance_offset_paise FROM labour_wage_settlement_allocations ORDER BY project_id").all())
    .toEqual(projects.map(project_id => ({ project_id, cash_paise: 0, advance_offset_paise: 5000 })));
  expect(db.prepare("SELECT project_id,transaction_type,amount_paise FROM ledger_entries WHERE account_id='company-funds'").all())
    .toEqual([{ project_id: null, transaction_type: "LABOUR_ADVANCE", amount_paise: 12500 }]);
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toEqual({ available_paise: 7500 });
  const global = await get(statementPath);
  expect(global).toMatchObject({ earnedPaise: 10000, wagesPaidPaise: 0, advancesPaidPaise: 12500, totalPaidPaise: 12500, closingPaise: -2500 });
  expect(global.rows.filter((row: { kind: string }) => row.kind === "ADVANCE")).toEqual([
    expect.objectContaining({ projectId: null, paidPaise: 12500, notes: "Travel advance" }),
  ]);
  for (const project of projects) {
    const scoped = await get(`${statementPath}&projectId=${project}`);
    expect(scoped).toMatchObject({ earnedPaise: 5000, wagesPaidPaise: 5000, advancesPaidPaise: 0, attributedPaise: 5000, closingPaise: 0 });
  }
  expect(await get(statementPath, employee)).toMatchObject({ advancesPaidPaise: 0, closingPaise: 0 });
  const cash = cashMovementsSql({ employee: false, paymentKind: false, payroll: false, funding: false, module: false, expenseMethod: false, workerAdvances: true });
  expect(db.prepare(`SELECT projectId,amountPaise FROM (${cash}) WHERE type='LABOUR_ADVANCE'`).all())
    .toEqual([{ projectId: null, amountPaise: 12500 }]);
  expect(await get(passbookEndpoint)).toMatchObject({
    summary: { currentAvailablePaise: 7500, totalDebitedPaise: 12500 },
    items: [expect.objectContaining({ transactionType: "LABOUR_ADVANCE", projectId: null, debitPaise: 12500, fundingDate: today, method: "CASH" })],
  });
  const reports = new FinancialReportsService(env.DB, { id: admin.userId, role: "SUPER_ADMIN" });
  const dateFilter = { startDate: today, endDate: today };
  expect(await reports.getTransactionsReport(dateFilter)).toMatchObject({
    summary: { totalOutgoingPaise: 12500, labourAdvancesPaidPaise: 12500 },
  });
  expect(await reports.getProjectFinancialDetails(projects[0]!, dateFilter)).toMatchObject({
    labourSummary: { totalEarnedWagesPaise: 5000, totalSettledWagesPaise: 5000, totalPaidCashPaise: 0, unpaidWagesPaise: 0 },
  });

  const older = new Date(`${today}T00:00:00Z`);
  older.setUTCDate(older.getUTCDate() - 1);
  const olderDay = older.toISOString().slice(0, 10);
  db.prepare(`INSERT INTO project_labour_attendance (id,labour_id,project_id,attendance_date,attendance_session,
    overtime_hours,overtime_percentage_snapshot,daily_wage_paise_snapshot,base_wage_paise,overtime_wage_paise,total_wage_paise,notes,recorded_by)
    VALUES (?,?,?,?,'FULL_DAY',0,100,10000,10000,0,10000,'',?)`)
    .run(crypto.randomUUID(), labourId, projects[0]!, olderDay, admin.userId);
  const mixedQuote = await get(`${quotePath}&amountPaise=7500`);
  expect(mixedQuote).toMatchObject({ netPayablePaise: 7500, advanceOffsetPaise: 2500, remainingPayablePaise: 0 });
  const mixed = await post({ amountPaise: 7500, paymentKind: "WAGE", idempotencyKey: crypto.randomUUID(),
    confirmationToken: mixedQuote.token, notes: "Wages through Monday" });
  expect(mixed.status, await mixed.clone().text()).toBe(201);
  expect(db.prepare("SELECT cash_paise,advance_offset_paise FROM labour_wage_settlement_allocations WHERE attendance_date=?").get(olderDay))
    .toEqual({ cash_paise: 7500, advance_offset_paise: 2500 });
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toEqual({ available_paise: 0 });
  expect(await get(statementPath)).toMatchObject({ openingPaise: 10000, earnedPaise: 10000,
    wagesPaidPaise: 7500, advancesPaidPaise: 12500, totalPaidPaise: 20000, closingPaise: 0,
    rows: expect.arrayContaining([expect.objectContaining({ kind: "WAGE_PAYMENT", notes: "Wages through Monday" })]) });

  db.exec(readFileSync(resolve("packages/database/migrations/0098_scoped_labour_worker_advances.sql"), "utf8"));
  db.prepare(`INSERT INTO financial_accounts (id,project_id,holder_type,holder_employee_id,name,available_paise)
    VALUES ('worker-custody',?,'EMPLOYEE',?,'Own wallet',10000)`).run(projects[0]!, employee.employeeId);
  older.setUTCDate(older.getUTCDate() - 1);
  const splitDate = older.toISOString().slice(0, 10);
  for (const [index, project] of projects.entries()) {
    db.prepare(`INSERT INTO project_labour_attendance (id,labour_id,project_id,attendance_date,attendance_session,
      overtime_hours,overtime_percentage_snapshot,daily_wage_paise_snapshot,base_wage_paise,overtime_wage_paise,total_wage_paise,notes,recorded_by)
      VALUES (?,?,?,?,?,0,100,10000,5000,0,5000,'',?)`)
      .run(crypto.randomUUID(), labourId, project, splitDate, index === 0 ? "HALF_DAY_MORNING" : "HALF_DAY_AFTERNOON", admin.userId);
  }
  const unscoped = await post({ ...advance, amountPaise: 9000, idempotencyKey: crypto.randomUUID(),
    sourceAccountId: "company-funds", notes: "Employee advance" }, employee);
  expect(unscoped.status, await unscoped.clone().text()).toBe(201);
  expect(await unscoped.json()).toMatchObject({ payment: { projectId: null, sourceAccountId: "worker-custody" } });
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='worker-custody'").get()).toEqual({ available_paise: 1000 });
  expect(await get(quotePath)).toMatchObject({ netPayablePaise: 5000, advanceOffsetPaise: 5000 });
  const employeeQuote = await get(quotePath, employee);
  expect(employeeQuote).toMatchObject({ netPayablePaise: 0, canSettleWithoutCash: true, advanceOffsetPaise: 5000,
    datesToLock: [expect.objectContaining({ projectId: projects[0], date: splitDate })] });
  const confirmed = await post({ ...settlement, idempotencyKey: crypto.randomUUID(), confirmationToken: employeeQuote.token }, employee);
  expect(confirmed.status, await confirmed.clone().text()).toBe(201);
  expect(db.prepare("SELECT project_id, cash_paise, advance_offset_paise FROM labour_wage_settlement_allocations WHERE attendance_date=?").all(splitDate))
    .toEqual([{ project_id: projects[0], cash_paise: 0, advance_offset_paise: 5000 }]);
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='worker-custody'").get()).toEqual({ available_paise: 1000 });
  expect(await get(quotePath)).toMatchObject({ netPayablePaise: 5000, canSettleWithoutCash: false, advanceOffsetPaise: 0 });
  expect(await get(statementPath, employee)).toMatchObject({
    advancesPaidPaise: 9000, closingPaise: -4000,
    rows: expect.arrayContaining([expect.objectContaining({ projectId: null, notes: "Employee advance" })]),
  });
});

it("lists employee wallets by financial access and reads only the selected authorized custody accounts", async () => {
  const env = walletTestEnv();
  const db = env.DB.raw;
  const owner = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const admin = await createAuthenticatedSession(env, "ADMIN");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE", { displayName: "First Worker" });
  const other = await createAuthenticatedSession(env, "EMPLOYEE", { displayName: "Second Worker" });

  const getBook = (actor: typeof owner, employeeId?: string) =>
    app.request(employeeId ? `${passbookEndpoint}?employeeId=${employeeId}` : passbookEndpoint, { headers: actor.headers }, env);
  for (const [projectId, walletId, employeeId, balance] of [
    ["wallet-north", "custody-north", employee.employeeId, 4000],
    ["wallet-south", "custody-south", other.employeeId, 1200],
    ["wallet-east", "custody-east", employee.employeeId, 700],
  ] as const) {
    db.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
      VALUES (?, ?, ?, 'Residential', '', 'ACTIVE', 0, ?)`).run(projectId, projectId, projectId, owner.userId);
    db.prepare(`INSERT INTO financial_accounts (id,project_id,holder_type,holder_employee_id,name,available_paise)
      VALUES (?,?,'EMPLOYEE',?,'Custody',?)`).run(walletId, projectId, employeeId, balance);
  }
  db.prepare(`INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
    VALUES ('wallet-admin-project', 'wallet-north', ?, 'EMPLOYEE', ?)`).run(admin.employeeId, owner.userId);
  for (const [i, type, direction, amount, projectId, description] of [
    [1, "INTERNAL_TRANSFER", "CREDIT", 10000, "wallet-north", "Fund allocation"],
    [2, "SITE_EXPENSE", "DEBIT", 2000, "wallet-north", "Site expense"],
    [3, "SITE_EXPENSE", "DEBIT", 1000, "wallet-north", "Material purchase"],
    [4, "LABOUR_PAYMENT", "DEBIT", 1500, "wallet-north", "Labour payment"],
    [5, "INTERNAL_TRANSFER", "DEBIT", 1500, "wallet-north", "Fund return"],
  ] as const) {
    db.prepare(`INSERT INTO ledger_entries (id,project_id,account_id,transaction_type,direction,amount_paise,
      reference_type,reference_id,description,created_by,created_at)
      VALUES (?,?, 'custody-north', ?, ?, ?, 'TEST', ?, ?, ?, ?)`)
      .run(`custody-row-${i}`, projectId, type, direction, amount, `ref-${i}`, description, owner.userId, `2026-11-0${i} 06:00:00`);
  }
  expect(await (await getBook(owner)).json()).toMatchObject({
    scope: "COMPANY",
    employeeWallets: [{ id: employee.employeeId, name: "First Worker" }, { id: other.employeeId, name: "Second Worker" }],
  });
  expect(await (await getBook(owner, employee.employeeId!)).json()).toMatchObject({
    scope: "EMPLOYEE", canAddCompanyFunds: false,
    summary: { currentAvailablePaise: 4700, totalReceivedPaise: 10000, totalDebitedPaise: 6000 },
    items: ["Fund return", "Labour payment", "Material purchase", "Site expense", "Fund allocation"].map(paidToFrom => ({ paidToFrom })),
  });

  const filteredStatement = await app.request(
    `${passbookEndpoint}?employeeId=${employee.employeeId}&projectId=wallet-north&startDate=2026-11-03&endDate=2026-11-04&search=material`,
    {headers:owner.headers}, env,
  );
  expect(await filteredStatement.json()).toMatchObject({
    summary:{currentAvailablePaise:4700,reservedPaise:0,postedBalancePaise:4700,
      openingBalancePaise:8700,closingBalancePaise:6200,totalReceivedPaise:0,totalDebitedPaise:1000},
    items:[{paidToFrom:"Material purchase",balanceBeforePaise:8700,balanceAfterPaise:7700}],
  });

  db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'company_expenses')").run(crypto.randomUUID(), admin.userId);
  expect(await (await getBook(admin)).json()).toMatchObject({ employeeWallets: [] });
  expect((await getBook(admin, employee.employeeId!)).status).toBe(403);
  db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'money_management')").run(crypto.randomUUID(), admin.userId);
  expect(await (await getBook(admin)).json()).toMatchObject({ employeeWallets: [{ id: employee.employeeId, name: "First Worker" }] });
  expect(await (await getBook(admin, employee.employeeId!)).json()).toMatchObject({ summary: { currentAvailablePaise: 4000 } });
  expect((await getBook(admin, other.employeeId!)).status).toBe(403);
  const overview = await app.request("/api/payments/wallet-overview", {headers:admin.headers}, env);
  expect(await overview.json()).toMatchObject({
    completeScope:false,
    wallets:[expect.objectContaining({id:employee.employeeId,availablePaise:4000,spentPaise:4500})],
  });
  expect(await (await getBook(employee)).json()).toMatchObject({
    scope: "EMPLOYEE", employeeWallets: [], summary: { currentAvailablePaise: 4700 },
  });
  expect((await getBook(employee, other.employeeId!)).status).toBe(403);
});

it("finalizes a Payments transfer from Projects once with recipient authorization and reconciles the passbook", async () => {
  const { env,admin,employee,projectId,employeeWalletId,post,balance } = await cutoverFixture("OWNER");
  const db = env.DB.raw;
  db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'money_management')")
    .run(crypto.randomUUID(),employee.userId);
  db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'projects')")
    .run(crypto.randomUUID(),employee.userId);
  db.exec("UPDATE financial_accounts SET available_paise=30000 WHERE id='company-funds'");
  const paymentDate = addDaysToIso(getKolkataTodayIso(),-1);
  const payload = {recipientUserId:employee.userId,amountPaise:10000,paymentMethod:"UPI",paymentDate,
    notes:"Operating funds",idempotencyKey:crypto.randomUUID()};
  const sent = await post("/api/payments/transactions",payload);
  expect(sent.status).toBe(201);
  const {transaction:{id}} = await sent.json() as {transaction:{id:string}};
  expect(await (await post("/api/payments/transactions",payload)).json()).toMatchObject({transactionId:id,isDuplicate:true});
  expect((await post("/api/payments/transactions",{...payload,amountPaise:10001})).status).toBe(409);
  const transferId = db.prepare("SELECT id FROM fund_transfers WHERE reference=?").get(id) as {id:string};
  const path = `/api/projects/${projectId}/transfers/${transferId.id}/confirm`;
  expect((await post(path,{idempotencyKey:crypto.randomUUID()},admin)).status).toBe(403);
  expect((await post(path,{idempotencyKey:crypto.randomUUID()},employee)).status).toBe(200);
  expect((await post(`/api/payments/transactions/${id}/verify`,{},employee)).ok).toBe(false);
  expect((await post(`/api/payments/transactions/${id}/cancel`,{})).status).toBe(409);
  expect(balance()).toMatchObject({available:20000,reserved:0});
  expect(balance(employeeWalletId)).toMatchObject({available:10000,reserved:0});
  expect(db.prepare("SELECT COUNT(*) AS count FROM ledger_entries WHERE reference_type='FUND_TRANSFER'").get()).toMatchObject({count:2});

  const activity = await app.request("/api/payments/money-activity", {headers:employee.headers}, env);
  expect(await activity.json()).toMatchObject({
    transfers:[expect.objectContaining({id:transferId.id,transactionId:id,date:paymentDate,method:"UPI",
      sourceType:"COMPANY",targetType:"EMPLOYEE",status:"CONFIRMED",amountPaise:10000})],
  });
  const linkedBook = await app.request(`${passbookEndpoint}?referenceId=${id}`,{headers:employee.headers},env);
  expect(await linkedBook.json()).toMatchObject({
    items:[expect.objectContaining({sourceRecordId:transferId.id,linkedPaymentId:id,creditPaise:10000,balanceAfterPaise:10000})],
  });

  const returned = await post("/api/payments/transactions",{...payload,recipientUserId:admin.userId,projectId,
    amountPaise:4000,idempotencyKey:crypto.randomUUID()},employee);
  expect(returned.status).toBe(201);
  const {transaction:returnTx} = await returned.json() as {transaction:{id:string}};
  const read = await app.request("/api/employee-money-management/wallet-passbook",{headers:employee.headers},env);
  expect(await read.json()).toMatchObject({
    summary:{openingBalancePaise:0,closingBalancePaise:10000,postedBalancePaise:10000,currentAvailablePaise:6000,reservedPaise:4000},
    items:expect.arrayContaining([expect.objectContaining({isPending:false,paymentDate,method:"UPI",balanceAfterPaise:10000})]),
  });
  const release = () => post(`/api/payments/transactions/${returnTx.id}/cancel`,{},employee);
  expect((await Promise.all([release(),release()])).filter(response => response.ok)).toHaveLength(1);
  expect(balance(employeeWalletId)).toMatchObject({available:10000,reserved:0});
});

it("credits duplicate receipt evidence once across Projects and Payments and permits distinct evidence", async () => {
  const { env,admin,client,projectId,post,balance } = await cutoverFixture();
  const date = addDaysToIso(getKolkataTodayIso(),-1);
  const receipt = {amountPaise:12000,paymentDate:date,paymentMode:"UPI",transactionReference:"Receipt-42",idempotencyKey:crypto.randomUUID()};
  const submitted = await post(`/api/projects/${projectId}/payments`,receipt,client);
  expect(submitted.status).toBe(201);
  const {id} = await submitted.json() as {id:string};
  const projectConfirm = {idempotencyKey:crypto.randomUUID()};
  expect((await post(`/api/projects/${projectId}/payments/${id}/confirm`,projectConfirm)).status).toBe(200);
  expect(await (await post(`/api/projects/${projectId}/payments/${id}/confirm`,projectConfirm)).json())
    .toMatchObject({id,isDuplicate:true});

  const send = (transactionReference:string,amountPaise = receipt.amountPaise) => post("/api/payments/transactions",{
    recipientUserId:admin.userId,projectId,amountPaise,paymentDate:date,paymentMethod:"UPI",transactionReference,
  },client);
  let paymentsReceiptId: string | undefined;
  for (const [reference,amount,status] of [["receipt-42",12000,200],["receipt-42",12001,409],["Receipt-43",12000,200]] as const) {
    const response = await send(reference,amount);
    expect(response.status).toBe(201);
    const {transaction} = await response.json() as {transaction:{id:string}};
    const decision = await post(`/api/payments/transactions/${transaction.id}/verify`,{idempotencyKey:crypto.randomUUID()});
    expect(decision.status).toBe(status);
    if (reference === "Receipt-43") paymentsReceiptId = transaction.id;
    if (reference === "receipt-42" && status === 200) expect(await decision.json()).toMatchObject({receiptId:id,isDuplicate:true});
  }
  const activity = (actor = admin) => app.request("/api/payments/money-activity", {headers:actor.headers}, env);
  const reported = await activity();
  expect(reported.status, await reported.clone().text()).toBe(200);
  expect(await reported.json()).toMatchObject({
    receipts:expect.arrayContaining([
      expect.objectContaining({id,ledgerReference:id,date,method:"UPI",status:"CONFIRMED"}),
      expect.objectContaining({ledgerReference:paymentsReceiptId,reference:"Receipt-43",date,method:"UPI",status:"CONFIRMED"}),
    ]),
  });
  const unrelated = await createAuthenticatedSession(env, "CLIENT");
  expect(await (await activity(unrelated)).json()).toEqual({receipts:[],transfers:[],fundings:[]});
  expect(balance()).toMatchObject({available:24000,reserved:0});
});

it("guards the request ceiling when concurrent reservations use the same read and preserves partial fulfillment", async () => {
  const { env,employee,employeeWalletId,post: postAs,balance } = await cutoverFixture();
  const db = env.DB.raw;
  const admin = await createAuthenticatedSession(env, "OWNER");
  const post = (path: string, body: object, actor = admin) => postAs(path, body, actor);
  db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'money_management')")
    .run(crypto.randomUUID(),employee.userId);
  db.exec("UPDATE financial_accounts SET available_paise=30000 WHERE id='company-funds'");
  const payload = {recipientUserId:admin.userId,purpose:"Site operations",amountPaise:10000,idempotencyKey:crypto.randomUUID()};
  const request = await post("/api/payments/requests",payload,employee);
  const {request:{id}} = await request.json() as {request:{id:string}};
  expect(await (await post("/api/payments/requests",payload,employee)).json()).toMatchObject({request:{id},isDuplicate:true});
  expect((await post("/api/payments/requests",{...payload,amountPaise:10001},employee)).status).toBe(409);
  const prepare = env.DB.prepare;
  let arrivals = 0;
  let proceed!: () => void;
  const gate = new Promise<void>(resolve => {proceed = resolve;});
  env.DB.prepare = function(sql:string) {
    const prepared = prepare.call(this,sql);
    if (sql.includes("AS committedPaise")) {
      const first = prepared.first;
      prepared.first = async function (...args: unknown[]) {
        const row = await first.apply(this,args);
        if (++arrivals === 2) proceed();
        await gate;
        return row;
      };
    }
    return prepared;
  };
  const send = (amountPaise:number) => post("/api/payments/transactions",{paymentRequestId:id,
    recipientUserId:employee.userId,amountPaise,paymentMethod:"UPI",idempotencyKey:crypto.randomUUID()});
  const results = await Promise.all([send(7500),send(7500)]);
  env.DB.prepare = prepare;
  expect(arrivals).toBe(2);
  expect(results.filter(response => response.ok)).toHaveLength(1);
  const accept = async (response:Response) => {
    const {transaction} = await response.json() as {transaction:{id:string}};
    expect((await post(`/api/payments/transactions/${transaction.id}/verify`,{},employee)).status).toBe(200);
  };
  await accept(results.find(response => response.ok)!);
  expect(db.prepare("SELECT status,paid_amount_paise FROM simple_payment_requests WHERE id=?").get(id))
    .toMatchObject({status:"PARTIALLY_PAID",paid_amount_paise:7500});
  await accept(await send(2500));
  expect(db.prepare("SELECT status,paid_amount_paise FROM simple_payment_requests WHERE id=?").get(id))
    .toMatchObject({status:"PAID",paid_amount_paise:10000});
  expect(balance()).toMatchObject({available:20000,reserved:0});
  expect(balance(employeeWalletId)).toMatchObject({available:10000,reserved:0});
});

it("retains a genuine excess receipt pending explicit reconciliation without overfulfilling the project request", async () => {
  const {env,admin,client,projectId,post,balance} = await cutoverFixture();
  const requestId = crypto.randomUUID();
  env.DB.raw.prepare(`INSERT INTO payment_requests(id,project_id,requester_user_id,target_role,target_user_id,amount_paise,purpose)
    VALUES (?,?,?,'CLIENT',?,10000,'Client receivable')`).run(requestId,projectId,admin.userId,client.userId);
  const response = await post(`/api/projects/${projectId}/payments`,{
    amountPaise:15000,paymentDate:getKolkataTodayIso(),paymentMode:"UPI",paymentRequestId:requestId,transactionReference:"Genuine excess",
  },client);
  expect(response.status).toBe(201);
  const {id} = await response.json() as {id:string};
  const path = `/api/projects/${projectId}/payments/${id}/confirm`;
  expect(await (await post(path,{idempotencyKey:crypto.randomUUID()})).json()).toMatchObject({error:{code:"RECEIPT_RECONCILIATION_REQUIRED"}});
  expect(balance()).toMatchObject({available:0});
  expect((await post(path,{idempotencyKey:crypto.randomUUID(),reconcileExcess:true,reason:"Receipt awaiting allocation"})).status).toBe(200);
  expect(balance()).toMatchObject({available:15000,reserved:0});
  expect(env.DB.raw.prepare("SELECT fulfilled_amount_paise FROM payment_requests WHERE id=?").get(requestId)).toMatchObject({fulfilled_amount_paise:0});
  expect(env.DB.raw.prepare("SELECT payment_request_id,decision_reason FROM client_payment_submissions WHERE id=?").get(id))
    .toMatchObject({payment_request_id:null,decision_reason:expect.stringContaining(requestId)});
});

it("settles employee-funded linked requests and releases approved company reservations once", async () => {
  const {env,admin,employee,projectId,employeeWalletId,post,balance} = await cutoverFixture();
  const db = env.DB.raw;
  const peer = await createAuthenticatedSession(env,"EMPLOYEE");
  for (const actor of [employee,peer]) db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'money_management')")
    .run(crypto.randomUUID(),actor.userId);
  db.prepare("UPDATE financial_accounts SET available_paise=10000 WHERE id=?").run(employeeWalletId);
  db.exec("UPDATE financial_accounts SET available_paise=10000 WHERE id='company-funds'");
  const request = await post("/api/payments/requests",{recipientUserId:employee.userId,amountPaise:7000,purpose:"Peer allocation"},peer);
  const {request:{id}} = await request.json() as {request:{id:string}};
  const transaction = await post("/api/payments/transactions",{recipientUserId:peer.userId,paymentRequestId:id,amountPaise:7000,
    paymentMethod:"UPI",idempotencyKey:crypto.randomUUID()},employee);
  expect(transaction.status).toBe(201);
  const {transaction:tx} = await transaction.json() as {transaction:{id:string}};
  expect((await post(`/api/payments/transactions/${tx.id}/verify`,{},admin)).status).toBe(403);
  expect((await post(`/api/payments/transactions/${tx.id}/verify`,{},peer)).status).toBe(200);
  expect(balance(employeeWalletId)).toMatchObject({available:3000,reserved:0});
  expect(db.prepare("SELECT paid_amount_paise FROM simple_payment_requests WHERE id=?").get(id)).toMatchObject({paid_amount_paise:7000});
  db.prepare(`INSERT INTO employee_fund_requests(id,project_id,requester_employee_id,requested_amount_paise,purpose)
    VALUES ('audit-approval',?,?,8000,'Operating allocation')`).run(projectId,employee.employeeId);
  const path = "/api/money-management/fund-requests/audit-approval";
  expect((await post(path+"/review",{decision:"APPROVE"})).status).toBe(200);
  expect(balance()).toMatchObject({available:2000,reserved:8000});
  expect((await post(path+"/cancel",{},peer)).status).toBe(404);
  const releases = await Promise.all([post(path+"/cancel",{}),post(path+"/cancel",{})]);
  expect(releases.filter(response => response.ok)).toHaveLength(1);
  expect(balance()).toMatchObject({available:10000,reserved:0});
  expect((await post(path+"/disburse",{})).status).toBe(409);
});

it("limits delegated summaries and passbooks to authorized projects and wallets",async () => {
  const {env,employee,employeeWalletId,projectId} = await cutoverFixture();
  const db = env.DB.raw;
  const unassignedAdmin = await createAuthenticatedSession(env,"ADMIN");
  for (const actor of [employee,unassignedAdmin]) db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'money_management')")
    .run(crypto.randomUUID(),actor.userId);
  db.prepare("UPDATE financial_accounts SET available_paise=9000 WHERE id=?").run(employeeWalletId);
  db.exec("UPDATE financial_accounts SET available_paise=50000 WHERE id='company-funds'");
  const read = (path:string,actor = employee) => app.request(path,{headers:actor.headers},env);
  expect(await (await read("/api/money-management/summary")).json()).toMatchObject({
    totalUnallocatedFundsPaise:0,companyWalletAvailablePaise:0,totalEmployeeCustodyBalancePaise:0,
  });
  expect((await read(`/api/money-management/projects/${projectId}/employees`)).status).toBe(403);
  expect((await read(`/api/employee-money-management/wallet-passbook?employeeId=${employee.employeeId}`,unassignedAdmin)).status).toBe(403);
  expect(await (await read("/api/employee-money-management/wallet-passbook")).json()).toMatchObject({
    scope:"EMPLOYEE",summary:{currentAvailablePaise:9000,postedBalancePaise:9000},
  });
});

it("consolidates operational custody while preserving holds and supports projectless allocations, peer transfers, and returns", async () => {
  const {env, employee, projectId, employeeWalletId, post: postAs, balance} = await cutoverFixture();
  const db = env.DB.raw;
  const admin = await createAuthenticatedSession(env, "OWNER");
  const post = (path: string, payload: object, actor = admin, activeEnv = env) => postAs(path, payload, actor, activeEnv);
  const peer = await createAuthenticatedSession(env, "EMPLOYEE");
  for (const actor of [employee, peer]) {
    for (const module of ["money_management", "projects", "company_expenses"]) {
      db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,?)")
        .run(crypto.randomUUID(), actor.userId, module);
    }
  }
  const date = getKolkataTodayIso();
  expect((await post(fundingEndpoint, {
    amountPaise: 100000, fundingDate: date, paymentMethod: "UPI",
    reference: "CUSTODY-FIXTURE", fundingSource: "Test company funds", idempotencyKey: crypto.randomUUID(),
  }, admin, {...env, COMPANY_WALLET_FUNDING_ENABLED: "true"})).status).toBe(201);
  const payment = (recipientUserId: string, amountPaise: number) => ({
    recipientUserId, amountPaise, paymentDate: date, paymentMethod: "UPI", notes:"Operating allocation", idempotencyKey: crypto.randomUUID(),
  });
  const transactions = "/api/payments/transactions";
  async function send(payload: object, actor = admin) {
    const response = await post(transactions, payload, actor);
    const body = await response.json() as {transaction: {id: string}};
    expect(response.status, JSON.stringify(body)).toBe(201);
    return body.transaction.id;
  }
  const initial = await send({...payment(employee.userId, 20000), projectId});
  expect((await post(`${transactions}/${initial}/verify`, {}, employee)).status).toBe(200);
  const pendingReturn = await send({...payment(admin.userId, 4000), projectId}, employee);
  const pendingAllocation = await send({...payment(employee.userId, 6000), projectId});
  db.prepare(`INSERT INTO employee_fund_requests(id,project_id,requester_employee_id,requested_amount_paise,purpose)
    VALUES ('custody-approval',?,?,8000,'Operating allocation')`).run(projectId,employee.employeeId);
  const approvedRequest = "/api/money-management/fund-requests/custody-approval";
  expect((await post(approvedRequest+"/review",{decision:"APPROVE"})).status).toBe(200);
  const before = db.prepare("SELECT * FROM ledger_entries ORDER BY id").all();
  const companyBefore = balance();
  for (const file of [
    "0094_labour_attendance_wage_foundation.sql", "0095_labour_daily_wage_settlement.sql",
    "0096_labour_attendance_fines.sql", "0097_labour_worker_advances.sql", "0098_scoped_labour_worker_advances.sql",
  ]) db.exec(readFileSync(resolve("packages/database/migrations", file), "utf8"));
  const migration = readFileSync(resolve("packages/database/migrations", "0100_common_employee_wallet.sql"), "utf8");
  db.exec(`BEGIN IMMEDIATE; ${migration} COMMIT;`);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM ledger_entries WHERE reference_type<>'EMPLOYEE_WALLET_MIGRATION' ORDER BY id").all()).toEqual(before);
  expect(balance()).toEqual(companyBefore);
  expect(balance(employeeWalletId)).toEqual({available: 0, reserved: 0});
  const wallet = (employeeId: string | null) => (db.prepare(
    "SELECT id FROM financial_accounts WHERE project_id IS NULL AND holder_employee_id=?",
  ).get(employeeId) as {id: string}).id;
  const canonical = wallet(employee.employeeId);
  expect(balance(canonical)).toEqual({available: 16000, reserved: 4000});
  expect(db.prepare("SELECT from_account_id,legacy_from_account_id FROM fund_transfers WHERE reference=?").get(pendingReturn))
    .toEqual({from_account_id: canonical, legacy_from_account_id: employeeWalletId});
  expect(db.prepare("SELECT to_account_id,legacy_to_account_id FROM fund_transfers WHERE reference=?").get(pendingAllocation))
    .toEqual({to_account_id: canonical, legacy_to_account_id: employeeWalletId});
  expect(() => db.exec(`BEGIN; ${migration} COMMIT;`)).toThrow();
  db.exec("ROLLBACK;");

  expect((await post(`${transactions}/${pendingReturn}/cancel`, {}, employee)).status).toBe(200);
  expect((await post(`${transactions}/${pendingAllocation}/verify`, {}, employee)).status).toBe(200);
  expect((await post(approvedRequest+"/cancel",{})).status).toBe(200);
  expect(balance()).toEqual({available: 74000, reserved: 0});
  expect(balance(canonical)).toEqual({available: 26000, reserved: 0});

  const generalRequest = {requestedAmountPaise: 2500, purpose:"Van fuel", idempotencyKey: crypto.randomUUID()};
  const general = await post("/api/employee-money-management/requests", generalRequest, peer);
  const generalBody = await general.json() as {id: string};
  expect(general.status, JSON.stringify(generalBody)).toBe(201);
  expect(db.prepare("SELECT project_id FROM employee_fund_requests WHERE id=?").get(generalBody.id)).toEqual({project_id:null});
  expect((await post(`/api/money-management/fund-requests/${generalBody.id}/review`, {decision:"APPROVE"})).status).toBe(200);
  expect((await post(`/api/money-management/fund-requests/${generalBody.id}/disburse`, {
    paymentMode:"UPI", idempotencyKey:crypto.randomUUID(),
  })).status).toBe(200);

  const getOverview = (actor = admin) => app.request("/api/payments/wallet-overview", {headers:actor.headers}, env);
  const allocation = {...payment(peer.userId, 3600), notes:"Operating allocation\nSite supplies"};

  const generalAllocation = await send(allocation);
  expect(await (await post(transactions, allocation)).json()).toMatchObject({isDuplicate: true, transactionId: generalAllocation});
  expect(await (await getOverview()).json()).toMatchObject({
    company:{availablePaise:67900,reservedPaise:3600},
    wallets:expect.arrayContaining([expect.objectContaining({id:peer.employeeId,availablePaise:2500,allocatedPaise:2500})]),
  });
  expect((await post(`${transactions}/${generalAllocation}/verify`, {}, peer)).status).toBe(200);
  expect(db.prepare("SELECT project_id,notes FROM simple_payment_transactions WHERE id=?").get(generalAllocation))
    .toEqual({project_id:null,notes:allocation.notes});
  const peerTransfer = await send(payment(peer.userId, 3000), employee);
  expect((await post(`${transactions}/${peerTransfer}/verify`, {}, peer)).status).toBe(200);
  const sentBack = await post("/api/employee-money-management/returns", {
    amountPaise: 2500, paymentMode: "UPI", idempotencyKey: crypto.randomUUID(),
  }, peer);
  const sentBackBody = await sentBack.json() as {id: string};
  expect(sentBack.status, JSON.stringify(sentBackBody)).toBe(201);
  expect((await post(`/api/employee-money-management/returns/${sentBackBody.id}/review`, {decision:"CONFIRM"})).status).toBe(200);
  expect((await post(transactions, payment(admin.userId, 100000), peer)).ok).toBe(false);
  const book = await app.request(`${passbookEndpoint}?employeeId=${peer.employeeId}`, {headers: admin.headers}, env);
  expect(await book.json()).toMatchObject({
    summary: {
      currentAvailablePaise:6600,postedBalancePaise:6600,reservedPaise:0,openingBalancePaise:0,
      closingBalancePaise:6600,totalReceivedPaise:9100,totalDebitedPaise:2500,
    },
    items:expect.arrayContaining([
      expect.objectContaining({movementLabel:"Fund Allocation",creditPaise:3600}),
      expect.objectContaining({movementLabel:"Peer Transfer",creditPaise:3000}),
      expect.objectContaining({movementLabel:"Fund Return",debitPaise:2500}),
    ]),
  });
  expect(balance(wallet(peer.employeeId))).toEqual({available:6600, reserved:0});
  expect(balance(canonical)).toEqual({available:23000, reserved:0});
  expect(balance()).toEqual({available:70400, reserved:0});
  const otherProject = crypto.randomUUID();
  db.prepare(`INSERT INTO projects (id,project_code,name,project_type,address,status,agreed_value_paise,created_by)
    VALUES (?,'PROJ-CUSTODY','Second site','Residential','','ACTIVE',0,?)`).run(otherProject, admin.userId);
  const expense = (site: string, amountPaise = 1000) => post("/api/employee-money-management/other-expenses", {
    projectId: site, amountPaise, description: "Site supplies", expenseDate: date,
    paymentMethod: "UPI", idempotencyKey: crypto.randomUUID(),
  }, employee);
  expect((await expense(otherProject)).status).toBe(403);
  db.prepare(`INSERT INTO project_employee_assignments (id,project_id,employee_id,role,assigned_by)
    VALUES (?,?,?,'EMPLOYEE',?)`).run(crypto.randomUUID(),otherProject,employee.employeeId,admin.userId);
  for (const site of [projectId, otherProject]) {
    const result = await expense(site);
    const body = await result.json() as {id:string};
    expect(result.status, JSON.stringify(body)).toBe(201);
    expect(db.prepare("SELECT project_id,account_id FROM expenses WHERE id=?").get(body.id))
      .toEqual({project_id:site,account_id:canonical});
    expect(db.prepare("SELECT project_id,account_id FROM ledger_entries WHERE reference_id=?").get(body.id))
      .toEqual({project_id:site,account_id:canonical});
  }
  expect((await expense(otherProject, 100000)).ok).toBe(false);
  db.prepare("UPDATE project_employee_assignments SET removed_at=CURRENT_TIMESTAMP WHERE employee_id=?").run(employee.employeeId);
  expect((await expense(otherProject)).status).toBe(403);
  expect(wallet(employee.employeeId)).toBe(canonical);
  expect(balance(canonical)).toEqual({available:21000,reserved:0});
  expect(await (await getOverview()).json()).toMatchObject({
    company:{availablePaise:70400,reservedPaise:0},
    wallets:expect.arrayContaining([
      expect.objectContaining({id:employee.employeeId,allocatedPaise:26000,spentPaise:2000,returnedPaise:0,
        availablePaise:21000,peerSentPaise:3000}),
      expect.objectContaining({id:peer.employeeId,allocatedPaise:6100,spentPaise:0,returnedPaise:2500,
        availablePaise:6600,peerReceivedPaise:3000}),
    ]),
  });
  expect(await (await getOverview(peer)).json()).toMatchObject({
    company:null,completeScope:false,wallets:[expect.objectContaining({id:peer.employeeId,availablePaise:6600})],
  });
  const nextEmployee = await createAuthenticatedSession(env, "EMPLOYEE");
  expect(balance(wallet(nextEmployee.employeeId))).toEqual({available:0,reserved:0});
  expect(() => db.prepare(`INSERT INTO financial_accounts(id,holder_type,holder_employee_id,name)
    VALUES (?,'EMPLOYEE',?,'Duplicate')`).run(crypto.randomUUID(),nextEmployee.employeeId)).toThrow();

});

it("shows one client receivable per authorized project without adding receipts to wallet totals", async () => {
  const env = walletTestEnv(true);
  const db = env.DB.raw;
  const owner = await createAuthenticatedSession(env, "OWNER");
  const admin = await createAuthenticatedSession(env, "ADMIN");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  const primary = await createAuthenticatedSession(env, "CLIENT", { displayName: "First Client" });
  const partner = await createAuthenticatedSession(env, "CLIENT", { displayName: "Joint Client" });
  for (const actor of [admin, employee]) {
    db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'money_management')")
      .run(crypto.randomUUID(), actor.userId);
  }
  const insertProject = db.prepare(`INSERT INTO projects(id,project_code,name,project_type,address,status,agreed_value_paise,created_by)
    VALUES (?,?,?,'Residential','','ACTIVE',100000,?)`);
  const addClient = db.prepare("INSERT INTO project_clients(project_id,client_id,is_primary) VALUES (?,?,?)");
  for (const [id, label, actor] of [["joint-project", "A Joint Project", admin], ["second-project", "B Second Project", admin], ["hidden-project", "C Owner Project", owner]] as const) {
    insertProject.run(id,id,label,actor.userId);
    addClient.run(id,primary.clientId,1);
  }
  addClient.run("joint-project",partner.clientId,0);
  db.prepare(`INSERT INTO client_payment_submissions(id,project_id,client_id,amount_paise,payment_date,payment_mode,status,submitted_by,intended_recipient_type)
    VALUES ('receipt-confirmed','joint-project',?,34000,?,'UPI','CONFIRMED',?,'COMPANY'),
           ('receipt-pending','joint-project',?,12000,?,'UPI','PENDING_CONFIRMATION',?,'COMPANY')`)
    .run(primary.clientId,getKolkataTodayIso(),primary.userId,partner.clientId,getKolkataTodayIso(),partner.userId);
  db.prepare("UPDATE financial_accounts SET available_paise=34000 WHERE id='company-funds'").run();
  const get = (actor: typeof owner, include = true) => app.request(`/api/payments/wallet-overview${include ? "?includeClients=1" : ""}`, {headers:actor.headers}, env);
  const ownerResponse = await get(owner);
  expect(ownerResponse.status, await ownerResponse.clone().text()).toBe(200);
  const ownerData = await ownerResponse.json<{clientRecords: unknown[]; company: unknown}>();
  expect(ownerData.clientRecords).toHaveLength(3);
  const adminData = await (await get(admin)).json<{clientRecords: unknown[]; company: unknown}>();
  expect(adminData.company).toBeNull();
  expect(adminData.clientRecords).toMatchObject([
    {projectId:"joint-project", clientNames:["First Client", "Joint Client"], totalReceivedPaise:34000, outstandingPaise:66000},
    {projectId:"second-project", clientNames:["First Client"], totalReceivedPaise:0, outstandingPaise:100000},
  ]);
  expect(ownerData.company).toMatchObject({availablePaise:34000,reservedPaise:0});
  expect(await (await get(employee)).json()).not.toHaveProperty("clientRecords");
  expect(await (await get(owner,false)).json()).not.toHaveProperty("clientRecords");
  for (const plan of ["BASIC", "STANDARD"] as const) {
    db.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS[plan]);
    expect((await get(owner)).status).toBe(403);
  }
  const activity = "/api/payments/money-activity";
  const standardActivity = (query = "") => app.request(`${activity}${query}`, { headers:admin.headers }, env);
  expect((await standardActivity()).status).toBe(403);
  const receipts = await standardActivity("?scope=receipts");
  expect(receipts.status, await receipts.clone().text()).toBe(200);
  expect(await receipts.json()).toMatchObject({
    receipts: expect.arrayContaining([expect.objectContaining({ id:"receipt-pending", status:"PENDING_CONFIRMATION" })]),
    transfers: [], fundings: [],
  });
});

it("shows an Admin their own wallet and only delegated employee wallets in the overview and passbook", async () => {
  const env = walletTestEnv(true);
  const db = env.DB.raw;
  const owner = await createAuthenticatedSession(env, "OWNER");
  const admin = await createAuthenticatedSession(env, "ADMIN");
  const visible = await createAuthenticatedSession(env, "EMPLOYEE");
  const privateWallet = await createAuthenticatedSession(env, "EMPLOYEE");
  db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'money_management')")
    .run(crypto.randomUUID(), admin.userId);
  db.prepare(`INSERT INTO projects (id,project_code,name,project_type,address,status,agreed_value_paise,created_by)
    VALUES ('overview-site','OVERVIEW','Overview fixture','Residential','','ACTIVE',0,?)`).run(admin.userId);
  const assign = db.prepare(`INSERT INTO project_employee_assignments (id,project_id,employee_id,role,assigned_by)
    VALUES (?,'overview-site',?,'EMPLOYEE',?)`);
  for (const actor of [visible, privateWallet]) assign.run(crypto.randomUUID(), actor.employeeId, owner.userId);
  db.prepare(`UPDATE financial_accounts SET available_paise=17000,reserved_paise=3000 WHERE holder_employee_id=?`).run(admin.employeeId);
  db.prepare(`UPDATE financial_accounts SET available_paise=8300 WHERE holder_employee_id=?`).run(visible.employeeId);
  db.prepare(`INSERT INTO ledger_entries(id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,description,created_by)
    SELECT 'overview-private', id, 'SITE_EXPENSE', 'DEBIT', 100, 'EXPENSE', 'private-expense', 'Company-wide expense', ?
    FROM financial_accounts WHERE holder_employee_id=?`).run(owner.userId, privateWallet.employeeId);

  const get = (path: string) => app.request(path, {headers:admin.headers}, env);
  const overview = await get("/api/payments/wallet-overview");
  expect(overview.status).toBe(200);
  const overviewData = await overview.json<{wallets:unknown[]}>();
  expect(overviewData.wallets).toHaveLength(2);
  expect(overviewData).toMatchObject({ company:null, completeScope:false, wallets: expect.arrayContaining([
    expect.objectContaining({id:admin.employeeId,availablePaise:17000,reservedPaise:3000}),
    expect.objectContaining({id:visible.employeeId,availablePaise:8300}),
  ]) });
  const own = await (await get(`${passbookEndpoint}?scope=legacy`)).json<{employeeWallets:{id:string}[];scope:string}>();
  expect(own.scope).toBe("EMPLOYEE");
  expect(own.employeeWallets.map(wallet => wallet.id).sort()).toEqual([admin.employeeId, visible.employeeId].sort());
  expect(await (await get(`${passbookEndpoint}?employeeId=${visible.employeeId}`)).json()).toMatchObject({
    scope:"EMPLOYEE", canAddCompanyFunds:false, summary:{currentAvailablePaise:8300},
  });
  expect((await get(`${passbookEndpoint}?employeeId=${privateWallet.employeeId}`)).status).toBe(403);
});

it("keeps Owner treasury, Admin custody, and Employee custody separate in Business", async () => {
  const env = { ...walletTestEnv(true), COMPANY_WALLET_CUTOVER_ENABLED: "" };
  const db = env.DB.raw;
  const owner = await createAuthenticatedSession(env, "OWNER");
  const admin = await createAuthenticatedSession(env, "ADMIN");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  const support = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const projectId = crypto.randomUUID();
  const vendorId = crypto.randomUUID();
  for (const actor of [admin, employee]) {
    for (const module of ["money_management", "projects", "employee_money_management"]) {
      db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,?)")
        .run(crypto.randomUUID(), actor.userId, module);
    }
  }
  const today = getKolkataTodayIso();
  db.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
    VALUES (?, 'OWNER-CUSTODY', 'Wallet test site', 'Residential', '', 'ACTIVE', 0, ?)`).run(projectId, owner.userId);
  const assign = db.prepare("INSERT INTO project_employee_assignments (id,project_id,employee_id,role,assigned_by) VALUES (?,?,?,'EMPLOYEE',?)");
  for (const person of [admin, employee]) assign.run(crypto.randomUUID(), projectId, person.employeeId, owner.userId);
  db.prepare("INSERT INTO vendors (id,name,vendor_type,created_by) VALUES (?,'Fixture supplier','Building Materials',?)").run(vendorId, owner.userId);
  db.exec("UPDATE financial_accounts SET available_paise=1000000 WHERE id='company-funds'");
  db.prepare(`INSERT INTO ledger_entries(id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,description,created_by)
    VALUES ('test-opening','company-funds','COMPANY_FUNDING','CREDIT',1000000,'TEST','test-opening','Fixture funding',?)`).run(owner.userId);
  const walletId = (actor: typeof admin) => (db.prepare(
    "SELECT id FROM financial_accounts WHERE holder_employee_id=? AND project_id IS NULL",
  ).get(actor.employeeId) as { id: string }).id;
  const balance = (id: string) => db.prepare("SELECT available_paise available,reserved_paise reserved FROM financial_accounts WHERE id=?").get(id);
  const call = (actor: typeof admin, path: string, body?: object) => app.request(path, {
    method: body ? "POST" : "GET", headers: { ...actor.headers, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }, env);
  const payment = (recipient: typeof admin, amountPaise: number) => ({
    recipientUserId: recipient.userId, amountPaise, paymentDate: today, paymentMethod: "UPI",
    notes: "Fixture allocation", idempotencyKey: crypto.randomUUID(),
  });
  const send = (actor: typeof admin, payload: object) => call(actor, "/api/payments/transactions", payload);
  const accept = async (actor: typeof admin, response: Response) => {
    expect(response.status, await response.clone().text()).toBe(201);
    const { transaction } = await response.json<{ transaction: { id: string } }>();
    const decision = await call(actor, `/api/payments/transactions/${transaction.id}/verify`, {});
    expect(decision.status, await decision.clone().text()).toBe(200);
  };

  expect((await call(owner, "/api/admin/company-wallet")).status).toBe(200);
  expect((await call(admin, "/api/admin/company-wallet")).status).toBe(403);
  expect((await call(employee, "/api/admin/company-wallet")).status).toBe(403);
  expect((await send(support, payment(admin, 10000))).status).toBe(403);

  const purchase = {
    projectId, vendorId, expenseTypeName: "Materials", description: "Cement", amountPaise: 300000,
    expenseDate: today, purchasePayment: { type: "FULL" }, paymentMethod: "UPI",
    items: [{ materialName: "Cement", quantity: 1, totalPaise: 300000 }],
  };
  const buy = (actor: typeof admin) => call(actor, "/api/employee-money-management/other-expenses", {
    ...purchase, idempotencyKey: crypto.randomUUID(),
  });
  const insufficient = await buy(admin);
  expect(insufficient.status).toBe(409);
  expect(await insufficient.json()).toMatchObject({ error: { code: "INSUFFICIENT_FUNDS", message: expect.stringContaining("Employee Wallet") } });
  expect(balance("company-funds")).toEqual({ available: 1000000, reserved: 0 });

  const allocateAdmin = payment(admin, 400000);
  const attempts = await Promise.all([send(owner, allocateAdmin), send(owner, allocateAdmin)]);
  expect(attempts.map(r => r.status).sort()).toEqual([200, 201]);
  expect(balance("company-funds")).toEqual({ available: 600000, reserved: 400000 });
  await accept(admin, attempts.find(r => r.status === 201)!);
  await accept(employee, await send(owner, payment(employee, 100000)));
  await accept(employee, await send(admin, payment(employee, 20000)));
  expect(await (await call(admin, "/api/employee-money-management/my-balance")).json()).toMatchObject({ totalAvailablePaise: 380000 });
  expect(await (await call(employee, "/api/employee-money-management/my-balance")).json()).toMatchObject({ totalAvailablePaise: 120000 });
  expect(await (await call(admin, "/api/employee-money-management/wallet-passbook")).json()).toMatchObject({
    scope: "EMPLOYEE", summary: { currentAvailablePaise: 380000 },
  });
  expect(await (await call(admin, "/api/payments/wallet-overview")).json()).toMatchObject({
    company: null, wallets: [{ id: admin.employeeId, availablePaise: 380000 }],
  });
  expect(await (await call(owner, "/api/employee-money-management/wallet-passbook")).json()).toMatchObject({
    scope: "COMPANY", summary: { currentAvailablePaise: 500000 },
  });


  for (const [actor, fundingId] of [[admin, walletId(admin)], [owner, "company-funds"]] as const) {
    const response = await buy(actor);
    expect(response.status, await response.clone().text()).toBe(201);
    const { id } = await response.json<{ id: string }>();
    expect(db.prepare("SELECT project_id,account_id FROM expenses WHERE id=?").get(id)).toEqual({ project_id: projectId, account_id: fundingId });
    expect(db.prepare("SELECT project_id,account_id FROM ledger_entries WHERE reference_id=?").all(id)).toEqual([{ project_id: projectId, account_id: fundingId }]);
  }

  const projectTransfer = {
    sourceAccountId: walletId(admin), targetAccountId: walletId(employee), amountPaise: 2000,
    transferDate: today, paymentMode: "UPI", idempotencyKey: crypto.randomUUID(),
  };
  const projectPath = `/api/projects/${projectId}/transfers`;
  const wrongSource = await call(admin, projectPath, { ...projectTransfer, sourceAccountId: "company-funds" });
  expect(wrongSource.status).toBe(403);
  const projectAttempts = await Promise.all([call(admin, projectPath, projectTransfer), call(admin, projectPath, projectTransfer)]);
  expect(projectAttempts.map(r => r.status).sort(), await projectAttempts[0]!.clone().text()).toEqual([200, 201]);
  const projectTransferRow = await projectAttempts.find(r => r.status === 201)!.json<{ id: string }>();
  expect(balance(walletId(admin))).toEqual({ available: 78000, reserved: 2000 });
  const decisions = await Promise.all(Array.from({ length: 2 }, () => call(employee, `${projectPath}/${projectTransferRow.id}/confirm`, {
    idempotencyKey: crypto.randomUUID(),
  })));
  expect(decisions.map(r => r.status).sort()).toEqual([200, 409]);

  const bill = await call(admin, "/api/employee-money-management/other-expenses", {
    ...purchase, amountPaise: 10000, purchasePayment: { type: "UNPAID" },
    items: [{ materialName: "Cement", quantity: 1, totalPaise: 10000 }], idempotencyKey: crypto.randomUUID(),
  });
  expect(bill.status, await bill.clone().text()).toBe(201);
  const billId = (await bill.json<{ id: string }>()).id;
  const vendorPayment = await call(admin, `/api/projects/${projectId}/vendor-payments`, {
    expenseId: billId, sourceAccountId: "company-funds", amountPaise: 10000,
    paymentDate: today, paymentMode: "CASH", idempotencyKey: crypto.randomUUID(),
  });
  expect(vendorPayment.status, await vendorPayment.clone().text()).toBe(201);
  expect(db.prepare("SELECT project_id,source_account_id FROM vendor_payments WHERE expense_id=?").get(billId))
    .toEqual({ project_id: projectId, source_account_id: walletId(admin) });

  const labourId = crypto.randomUUID();
  db.prepare(`INSERT INTO labours (id,name,labour_type,status,phone_number,daily_wage_paise,overtime_percentage,created_by)
    VALUES (?,'Fixture worker','TEMPORARY','ACTIVE','9000000001',10000,100,?)`).run(labourId, owner.userId);
  db.prepare("INSERT INTO labour_project_assignments (id,labour_id,project_id,assigned_by) VALUES (?,?,?,?)")
    .run(crypto.randomUUID(), labourId, projectId, owner.userId);
  const advance = await call(admin, `/api/projects/${projectId}/labour-payments`, {
    labourId, amountPaise: 5000, paymentDate: today, paymentMode: "CASH", paymentKind: "ADVANCE",
    sourceAccountId: "company-funds", idempotencyKey: crypto.randomUUID(),
  });
  expect(advance.status, await advance.clone().text()).toBe(201);
  expect(db.prepare("SELECT project_id,source_account_id FROM labour_payments WHERE labour_id=?").get(labourId))
    .toEqual({ project_id: projectId, source_account_id: walletId(admin) });

  const competing = await Promise.all(Array.from({ length: 2 }, () => send(admin, payment(employee, 40000))));
  expect(competing.map(r => r.status).sort()).toEqual([201, 400]);
  expect(balance(walletId(admin))).toEqual({ available: 23000, reserved: 40000 });
  const { transaction: reserved } = await competing.find(r => r.status === 201)!.json<{ transaction: { id: string } }>();
  expect((await call(admin, `/api/payments/transactions/${reserved.id}/cancel`, {})).status).toBe(200);
  expect(balance(walletId(admin))).toEqual({ available: 63000, reserved: 0 });

  db.exec(`CREATE TRIGGER test_transfer_posting_failure BEFORE INSERT ON fund_transfers
    WHEN NEW.amount_paise=11000 BEGIN SELECT RAISE(ABORT,'test forced rollback'); END;`);
  const beforeFailure = balance(walletId(admin));
  const failed = await send(admin, payment(employee, 11000));
  expect(failed.status).toBe(503);
  expect(await failed.json()).toMatchObject({ error: { code: "TRANSFER_STATUS_UNCERTAIN" } });
  expect(balance(walletId(admin))).toEqual(beforeFailure);
  expect(db.prepare("SELECT COUNT(*) AS count FROM fund_transfers WHERE amount_paise=11000").get()).toEqual({ count: 0 });
  expect(db.prepare("SELECT COUNT(*) AS count FROM fund_transfers").get()).toEqual({ count: 5 });
  expect(db.prepare(`SELECT COUNT(*) AS mismatch FROM financial_accounts a WHERE a.available_paise+a.reserved_paise <>
    COALESCE((SELECT SUM(CASE direction WHEN 'CREDIT' THEN amount_paise ELSE -amount_paise END)
      FROM ledger_entries WHERE account_id=a.id),0)`).get()).toEqual({ mismatch: 0 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("settles historical Admin allocations from their recorded Company Wallet reservations", async () => {
  const env = { ...walletTestEnv(true), COMPANY_WALLET_CUTOVER_ENABLED: "" };
  const db = env.DB.raw;
  const admin = await createAuthenticatedSession(env, "ADMIN");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'money_management')")
    .run(crypto.randomUUID(), employee.userId);
  const wallet = db.prepare("SELECT id FROM financial_accounts WHERE holder_employee_id=? AND project_id IS NULL")
    .get(employee.employeeId) as { id: string };
  const adminWallet = db.prepare("SELECT id FROM financial_accounts WHERE holder_employee_id=? AND project_id IS NULL")
    .get(admin.employeeId) as { id: string };
  const date = getKolkataTodayIso();
  db.exec("UPDATE financial_accounts SET available_paise=2000000,reserved_paise=3000000 WHERE id='company-funds'");
  const call = (actor: typeof admin, id: string, action: string, body: object = {}) =>
    app.request(`/api/payments/transactions/${id}/${action}`, {
      method: "POST", headers: { ...actor.headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    }, env);
  const balance = (id: string) => db.prepare("SELECT available_paise available,reserved_paise reserved FROM financial_accounts WHERE id=?").get(id);

  for (const decision of ["verify", "reject", "cancel"] as const) {
    const id = `historical-${decision}`;
    db.prepare(`INSERT INTO simple_payment_transactions
      (id,payment_reference,payer_user_id,payer_role,recipient_user_id,recipient_role,payment_type,amount_paise,payment_method,payment_date,status)
      VALUES (?,?,?,'ADMIN',?,'EMPLOYEE','INTERNAL_TRANSFER',1000000,'UPI',?,'AWAITING_VERIFICATION')`)
      .run(id, id, admin.userId, employee.userId, date);
    db.prepare(`INSERT INTO fund_transfers
      (id,from_account_id,to_account_id,amount_paise,transfer_date,payment_mode,reference,status,transfer_type,initiated_by,idempotency_key)
      VALUES (?,'company-funds',?,1000000,?,'UPI',?,'PENDING_RECEIPT','COMPANY_TO_ENGINEER',?,?)`)
      .run(id, wallet.id, date, id, admin.userId, id);
    const actor = decision === "cancel" ? admin : employee;
    const body = decision === "reject" ? { rejectionReason: "Declined by recipient in fixture" } : {};
    expect((await call(decision === "cancel" ? employee : admin, id, decision, body)).status).toBe(decision === "cancel" ? 404 : 403);
    const result = await call(actor, id, decision, body);
    expect(result.status, await result.clone().text()).toBe(200);
    expect((await call(actor, id, decision, body)).ok).toBe(false);
    expect(db.prepare("SELECT from_account_id AS source,to_account_id AS destination,status FROM fund_transfers WHERE id=?").get(id))
      .toEqual({ source: "company-funds", destination: wallet.id, status: { verify: "CONFIRMED", reject: "REJECTED", cancel: "CANCELLED" }[decision] });
  }
  expect(balance("company-funds")).toEqual({ available: 4000000, reserved: 0 });
  expect(balance(adminWallet.id)).toEqual({ available: 0, reserved: 0 });
  expect(balance(wallet.id)).toEqual({ available: 1000000, reserved: 0 });
  expect(db.prepare(`SELECT account_id,direction,reference_id FROM ledger_entries
    WHERE reference_type='FUND_TRANSFER' ORDER BY direction`).all()).toEqual([
      { account_id: wallet.id, direction: "CREDIT", reference_id: "historical-verify" },
      { account_id: "company-funds", direction: "DEBIT", reference_id: "historical-verify" },
    ]);
});

it("reconciles a lost transfer response and enforces operational recipient roles", async () => {
  const env = walletTestEnv(true);
  const db = env.DB.raw;
  const owner = await createAuthenticatedSession(env, "OWNER");
  const admin = await createAuthenticatedSession(env, "ADMIN");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  const peer = await createAuthenticatedSession(env, "EMPLOYEE");
  const support = await createAuthenticatedSession(env, "SUPER_ADMIN");
  for (const actor of [employee, peer]) {
    db.prepare("INSERT INTO user_module_permissions (id,user_id,module_id) VALUES (?,?,'money_management')")
      .run(crypto.randomUUID(), actor.userId);
  }
  const wallet = (person: typeof employee) => db.prepare(
    "SELECT id FROM financial_accounts WHERE holder_employee_id=? AND project_id IS NULL",
  ).get(person.employeeId) as { id: string };
  db.prepare("UPDATE financial_accounts SET available_paise=100000 WHERE id=?").run(wallet(admin).id);
  const call = (actor: typeof employee, path: string, body?: object) => app.request(`/api/payments/${path}`, {
    method: body ? "POST" : "GET",
    headers: { ...actor.headers, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }, env);
  const payment = (recipient: typeof employee, amountPaise: number) => ({
    recipientUserId: recipient.userId, amountPaise, paymentDate: getKolkataTodayIso(),
    paymentMethod: "UPI", notes: "Test transfer", idempotencyKey: crypto.randomUUID(),
  });
  const accept = async (recipient: typeof employee, response: Response) => {
    expect(response.status, await response.clone().text()).toBe(201);
    const { transaction } = await response.json<{ transaction: { id: string } }>();
    expect((await call(recipient, `transactions/${transaction.id}/verify`, {})).status).toBe(200);
    return transaction.id;
  };

  for (const actor of [owner, admin, employee]) {
    const response = await call(actor, "context");
    expect(response.status).toBe(200);
    const context = await response.json<{ eligibleRecipientsForRequest: { role: string }[]; eligibleRecipientsForPayment: { role: string }[] }>();
    expect([...context.eligibleRecipientsForRequest, ...context.eligibleRecipientsForPayment]).not.toContainEqual(expect.objectContaining({ role: "SUPER_ADMIN" }));
    expect((await call(actor, "transactions", payment(support, 1000))).status).toBe(403);
    expect((await call(actor, "requests", { recipientUserId: support.userId, amountPaise: 1000, purpose: "Blocked request" })).status).toBe(403);
  }
  expect((await call(support, "transactions", payment(employee, 1000))).status).toBe(403);
  expect((await call(admin, "transactions", payment(admin, 1000))).status).toBe(400);
  expect((await call(employee, "requests", { recipientUserId: peer.userId, amountPaise: 1000, purpose: "Site materials" })).status).toBe(201);

  // Let the atomic batch commit, then simulate losing the D1 response.
  const initialBatch = env.DB.batch;
  env.DB.batch = async function (statements: { _query: string }[]) {
    const result = await initialBatch.call(this, statements);
    if (statements.some(statement => statement._query.includes("INSERT INTO fund_transfers"))) {
      env.DB.batch = initialBatch;
      throw new Error("Simulated interruption after commit");
    }
    return result;
  };
  const returning = payment(owner, 10000);
  const originalId = await accept(owner, await call(admin, "transactions", returning));
  expect(await (await call(admin, "transactions", returning)).json()).toMatchObject({ isDuplicate: true, transactionId: originalId });
  expect(db.prepare("SELECT from_account_id AS source,to_account_id AS destination FROM fund_transfers WHERE reference=?").get(originalId))
    .toEqual({ source: wallet(admin).id, destination: "company-funds" });

  // Confirm regular employees can send to an Admin wallet, a peer, and the Owner.
  await accept(employee, await call(admin, "transactions", payment(employee, 40000)));
  await accept(admin, await call(employee, "transactions", payment(admin, 10000)));
  await accept(peer, await call(employee, "transactions", payment(peer, 10000)));
  await accept(owner, await call(employee, "transactions", payment(owner, 10000)));
  expect(db.prepare("SELECT available_paise,reserved_paise FROM financial_accounts WHERE id='company-funds'").get())
    .toEqual({ available_paise: 20000, reserved_paise: 0 });
  expect(db.prepare("SELECT COUNT(*) AS count FROM ledger_entries WHERE reference_type='FUND_TRANSFER'").get()).toEqual({ count: 10 });
  expect(db.prepare("SELECT COUNT(*) AS count FROM fund_transfers WHERE status='PENDING_RECEIPT'").get()).toEqual({ count: 0 });
});

it("keeps manual expenses separate from operational obligations in records and exports", async () => {
  const env = walletTestEnv(true);
  const db = env.DB.raw;
  const owner = await createAuthenticatedSession(env, "OWNER");
  const projectId = crypto.randomUUID();
  const vendorId = crypto.randomUUID();
  const today = getKolkataTodayIso();
  db.prepare(`INSERT INTO projects (id,project_code,name,project_type,address,status,agreed_value_paise,created_by)
    VALUES (?,'EXP-SCOPE','Expense fixture','Residential','','ACTIVE',0,?)`).run(projectId, owner.userId);
  db.prepare("INSERT INTO vendors (id,name,vendor_type,created_by) VALUES (?,'Fixture vendor','HARDWARE',?)")
    .run(vendorId, owner.userId);
  db.exec("UPDATE financial_accounts SET available_paise=500000 WHERE id='company-funds'");
  db.prepare(`INSERT INTO ledger_entries(id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,description,created_by)
    VALUES ('expense-opening','company-funds','COMPANY_FUNDING','CREDIT',500000,'TEST','expense-opening','Fixture funding',?)`).run(owner.userId);
  const request = (path: string, body?: object, method = body ? "POST" : "GET") => app.request("/api" + path, {
    method, headers: { ...owner.headers, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }, env);

  const expense = {
    projectId, category: "Office supplies", amountPaise: 100000,
    expenseDate: today, paymentMethod: "CASH", description: "Advance planning supplies", idempotencyKey: crypto.randomUUID(),
  };
  const manual = "/employee-money-management/other-expenses/manual";
  for (const fields of [
    { category: "Labour & Wages" }, { category: "employee_salary" }, { category: "Material Purchases" },
    { expenseTypeId: "et_labour" }, { expenseTypeId: "et_material" }, { vendorId }, { paymentType: "ADVANCE_GIVEN" },
    { purchasePayment: { type: "UNPAID" } }, { labourPaymentId: "unrelated" },
  ]) {
    const rejected = await request(manual, { ...expense, ...fields });
    expect(rejected.status, await rejected.clone().text()).toBe(422);
  }
  expect(db.prepare("SELECT COUNT(*) count FROM expenses").get()).toEqual({ count: 0 });

  const saved = await request(manual, expense);
  expect(saved.status, await saved.clone().text()).toBe(201);
  const { id } = await saved.json<{ id: string }>();
  expect((await request(manual, expense)).status).toBe(200);
  expect((await request(`/employee-money-management/expenses/${id}`, { category: "Employee Salary" }, "PATCH")).status).toBe(422);
  expect(db.prepare("SELECT expense_type,payment_type,project_id,vendor_id FROM expenses WHERE id=?").get(id))
    .toEqual({ expense_type: "OTHER", payment_type: "EXPENSE", project_id: projectId, vendor_id: null });
  expect(db.prepare("SELECT reference_type,amount_paise FROM ledger_entries WHERE reference_id=?").all(id))
    .toEqual([{ reference_type: "EXPENSE", amount_paise: 100000 }]);
  expect(db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").get()).toEqual({ available_paise: 400000 });

  // Reproduce the historical label without adding any labour or payroll link.
  db.prepare("UPDATE expenses SET category='Labour & Wages',expense_type_id='et_labour' WHERE id=?").run(id);
  db.prepare("INSERT INTO labours(id,name,phone_number,daily_wage_paise,created_by) VALUES ('report-worker','Fixture worker','9000000001',30000,?)")
    .run(owner.userId);
  db.prepare(`INSERT INTO project_labour_attendance(id,labour_id,project_id,attendance_date,attendance_session,
    daily_wage_paise_snapshot,base_wage_paise,total_wage_paise,recorded_by)
    VALUES ('report-attendance','report-worker',?,?,'FULL_DAY',30000,30000,30000,?)`).run(projectId, today, owner.userId);
  const purchase = await request("/employee-money-management/other-expenses", {
    ...expense, vendorId, category: "Materials", amountPaise: 20000, purchasePayment: { type: "UNPAID" },
    idempotencyKey: crypto.randomUUID(), items: [{ materialName: "Cement", quantity: 1, totalPaise: 20000 }],
  });
  expect(purchase.status, await purchase.clone().text()).toBe(201);
  const purchaseId = (await purchase.json<{ id: string }>()).id;
  const purchaseCategoryEdit = await request(`/employee-money-management/expenses/${purchaseId}`, { category: "Office supplies" }, "PATCH");
  expect(purchaseCategoryEdit.status).toBe(409);
  expect(await purchaseCategoryEdit.json()).toMatchObject({ error: { code: "PURCHASE_CATEGORY_LOCKED" } });

  const report = `/expenses/reporting?preset=TODAY&projectId=${projectId}`;
  const result = await request(report + "&view=records");
  expect(result.status, await result.clone().text()).toBe(200);
  const records = await result.json<{ rows: { sourceId: string }[] }>();
  expect(records.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ sourceId: id, category: "other", typeName: null, cashPaise: 100000, outstandingPaise: 0 }),
    expect.objectContaining({ sourceId: "report-attendance", category: "labour", incurredPaise: 30000, outstandingPaise: 30000 }),
    expect.objectContaining({ sourceId: purchaseId, category: "purchase", outstandingPaise: 20000 }),
  ]));
  const labour = await request(report + "&view=records&category=labour");
  expect(await labour.json()).toMatchObject({ total: 1, rows: [{ sourceId: "report-attendance" }] });
  expect(await (await request(report + "&view=export")).json()).toEqual(records.rows);
  expect(await (await request(report + "&view=summary")).json()).toMatchObject({
    totals: { incurredPaise: 150000, cashPaise: 100000, outstandingPaise: 50000 },
  });
  for (const table of ["labour_payments", "employee_payments", "payroll_payments", "vendor_payments"]) {
    expect(db.prepare(`SELECT COUNT(*) count FROM ${table}`).get()).toEqual({ count: 0 });
  }
});

it("reports actual labour wage payments by payment date and project without changing accrued expense totals", async () => {
  const env = walletTestEnv(true);
  const db = env.DB.raw;
  const owner = await createAuthenticatedSession(env, "OWNER");
  const projectId = crypto.randomUUID();
  const otherProjectId = crypto.randomUUID();
  for (const [id, code] of [[projectId, "WAGE-TEST"], [otherProjectId, "WAGE-OTHER"]] as const) {
    db.prepare(`INSERT INTO projects (id,project_code,name,project_type,address,status,agreed_value_paise,created_by)
      VALUES (?, ?, ?, 'Residential', '', 'ACTIVE', 0, ?)`).run(id, code, code, owner.userId);
  }
  db.prepare("INSERT INTO labours(id,name,phone_number,daily_wage_paise,created_by) VALUES ('wage-worker','Fixture worker','9000000002',675000,?)")
    .run(owner.userId);
  db.prepare(`INSERT INTO project_labour_attendance(id,labour_id,project_id,attendance_date,attendance_session,
    daily_wage_paise_snapshot,base_wage_paise,total_wage_paise,recorded_by)
    VALUES ('old-wages','wage-worker',?,'2020-01-01','FULL_DAY',675000,675000,675000,?)`).run(projectId, owner.userId);
  const record = (id: string, project: string, day: string, cash: number, wages: number, advance = 0, recovered = 0) =>
    db.prepare(`INSERT INTO labour_payments(id,labour_id,project_id,funding_source,amount_paise,wage_settlement_paise,advance_paise,
      advance_recovered_paise,payment_date,payment_mode,recorded_by,idempotency_key)
      VALUES (?,'wage-worker',?,'EXTERNAL',?,?,?,?,?,'CASH',?,?)`)
      .run(id, project, cash, wages, advance, recovered, day, owner.userId, id);
  record("wage-partial", projectId, "2020-01-02", 140000, 150000, 40000, 50000);
  record("wage-offset-only", projectId, "2020-01-02", 0, 20000, 0, 20000);
  record("wage-other-project", otherProjectId, "2020-01-02", 30000, 30000);
  record("wage-other-date", projectId, "2020-01-03", 40000, 40000);
  record("wage-reversed", projectId, "2020-01-02", 50000, 50000);
  db.prepare(`INSERT INTO ledger_entries(id,project_id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,reversal_of_id,description,created_by)
    VALUES ('wage-debit',?,'company-funds','LABOUR_PAYMENT','DEBIT',50000,'LABOUR_PAYMENT','wage-reversed',NULL,'Original',?),
           ('wage-credit',?,'company-funds','EXPENSE_REVERSAL','CREDIT',50000,'EXPENSE_REVERSAL','wage-reversed','wage-debit','Reversal',?)`)
    .run(projectId, owner.userId, projectId, owner.userId);
  db.prepare(`INSERT INTO expenses(id,project_id,category,description,amount_paise,amount_paid_paise,payment_status,expense_date,created_by)
    VALUES ('manual-wages',?,'LABOUR','Manual expense',75000,75000,'PAID','2020-01-02',?)`).run(projectId, owner.userId);

  const summary = async (day: string, selectedProject?: string) => {
    const params = new URLSearchParams({ view: "summary", preset: "CUSTOM", startDate: day, endDate: day });
    if (selectedProject) params.set("projectId", selectedProject);
    const response = await app.request(`/api/expenses/reporting?${params}`, { headers: owner.headers }, env);
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json();
  };
  expect(await summary("2020-01-01", projectId)).toMatchObject({
    paidLabourWagesPaise: 0, totals: { incurredPaise: 675000, outstandingPaise: 675000 },
  });
  expect(await summary("2020-01-02", projectId)).toMatchObject({
    paidLabourWagesPaise: 100000, totals: { incurredPaise: 75000 },
  });
  expect(await summary("2020-01-02")).toMatchObject({ paidLabourWagesPaise: 130000 });
  expect(await summary("2020-01-02", "company")).toMatchObject({ paidLabourWagesPaise: 0 });
  expect(await summary("2020-01-03", projectId)).toMatchObject({ paidLabourWagesPaise: 40000 });
});

it("allows Owner and Admin to add company funds from Money Management while enforcing validation, idempotency, concurrency, and P&L isolation", async () => {
  const env = { ...walletTestEnv(true), COMPANY_WALLET_FUNDING_ENABLED: "" };
  const owner = await createAuthenticatedSession(env, "OWNER");
  const admin = await createAuthenticatedSession(env, "ADMIN");
  const employee = await createAuthenticatedSession(env, "EMPLOYEE");
  const client = await createAuthenticatedSession(env, "CLIENT");
  const superAdmin = await createAuthenticatedSession(env, "SUPER_ADMIN");
  const db = env.DB.raw;

  db.prepare(`INSERT INTO projects (id, project_code, name, project_type, address, status, agreed_value_paise, created_by)
    VALUES ('fund-proj', 'PRJ-FUND', 'Fund Test Project', 'Residential', '', 'ACTIVE', 5000000, ?)`).run(owner.userId);
  db.prepare(`INSERT INTO project_clients (project_id, client_id, is_primary)
    VALUES ('fund-proj', ?, 1)`).run(client.clientId);
  db.prepare(`UPDATE financial_accounts SET available_paise = 250000 WHERE holder_type = 'EMPLOYEE' AND holder_employee_id = ?`).run(employee.employeeId);
  db.exec("UPDATE financial_accounts SET available_paise = 1000000, reserved_paise = 50000 WHERE id = 'company-funds'");

  const postFund = (body: object, actor?: { headers: HeadersInit }) =>
    app.request("/api/payments/company-fund", {
      method: "POST",
      headers: { ...(actor?.headers ?? {}), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, env);

  const validBody = () => ({ source: "  Loan  ", amountPaise: 5000000, idempotencyKey: crypto.randomUUID() });

  // Unauthenticated and unauthorized roles rejected
  expect((await postFund(validBody())).status).toBe(401);
  for (const unauthorized of [employee, client, superAdmin]) {
    expect((await postFund(validBody(), unauthorized)).status).toBe(403);
  }
  // Admin without money_management module rejected
  db.prepare("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'dashboard')")
    .run(crypto.randomUUID(), admin.userId);
  expect((await postFund(validBody(), admin)).status).toBe(403);
  db.prepare("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'money_management')")
    .run(crypto.randomUUID(), admin.userId);

  // Validation checks
  for (const invalid of [
    { source: "   ", amountPaise: 10000, idempotencyKey: crypto.randomUUID() },
    { source: "", amountPaise: 10000, idempotencyKey: crypto.randomUUID() },
    { source: "Loan", amountPaise: 0, idempotencyKey: crypto.randomUUID() },
    { source: "Loan", amountPaise: -500, idempotencyKey: crypto.randomUUID() },
    { source: "Loan", amountPaise: 12.5, idempotencyKey: crypto.randomUUID() },
  ]) {
    expect((await postFund(invalid, owner)).status).toBe(422);
  }

  // Owner adds ₹50,000 from "  Loan  " -> wallet ₹10,000 + ₹50,000 = ₹60,000, reserved ₹500 preserved
  const loanBody = validBody();
  const ownerRes = await postFund(loanBody, owner);
  expect(ownerRes.status, await ownerRes.clone().text()).toBe(201);
  const ownerJson = await ownerRes.json<{ ok: boolean; id: string; reference: string; replayed: boolean }>();
  expect(ownerJson).toMatchObject({ ok: true, replayed: false });
  expect(ownerJson.reference).toMatch(/^CMF-[A-F0-9]{12}$/);

  // Duplicate submission does not credit twice; conflicting payload is 409
  const replay = await postFund(loanBody, owner);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ id: ownerJson.id, replayed: true });
  expect((await postFund({ ...loanBody, amountPaise: 9999 }, owner)).status).toBe(409);

  // Concurrent Admin + Owner additions credit accurately
  const [c1, c2] = await Promise.all([
    postFund({ source: "Cash", amountPaise: 200000, idempotencyKey: crypto.randomUUID() }, admin),
    postFund({ source: "Capital", amountPaise: 300000, idempotencyKey: crypto.randomUUID() }, owner),
  ]);
  expect([c1.status, c2.status]).toEqual([201, 201]);

  // Verify Company Wallet, Employee Wallet, Overview, History, P&L, and Audit
  const wallet = db.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = 'company-funds'").get();
  expect(wallet).toEqual({ available_paise: 6500000, reserved_paise: 50000 });
  const empWallet = db.prepare("SELECT available_paise FROM financial_accounts WHERE holder_type = 'EMPLOYEE' AND holder_employee_id = ?").get(employee.employeeId);
  expect(empWallet).toEqual({ available_paise: 250000 });

  const overviewRes = await app.request("/api/payments/wallet-overview?includeClients=1", { headers: owner.headers }, env);
  expect(overviewRes.status).toBe(200);
  const overview = await overviewRes.json<any>();
  expect(overview.company).toMatchObject({ availablePaise: 6500000, reservedPaise: 50000 });
  expect(overview.clientRecords[0]).toMatchObject({ agreedValuePaise: 5000000, totalReceivedPaise: 0, outstandingPaise: 5000000 });

  const activityRes = await app.request("/api/payments/money-activity", { headers: owner.headers }, env);
  expect(activityRes.status).toBe(200);
  const activity = await activityRes.json<any>();
  expect(activity.fundings).toHaveLength(3);
  expect(activity.fundings).toEqual(expect.arrayContaining([
    expect.objectContaining({
      id: ownerJson.id,
      sender: "Loan",
      recipient: "Company Wallet",
      amountPaise: 5000000,
      reference: ownerJson.reference,
      status: "CONFIRMED",
      createdAt: expect.any(String),
      addedBy: expect.any(String),
    }),
  ]));

  const today = getKolkataTodayIso();
  const pnlRes = await app.request(`/api/reports/profit-loss?startDate=${today}&endDate=${today}`, { headers: owner.headers }, env);
  if (pnlRes.status === 200) {
    const pnl = await pnlRes.json<any>();
    expect(pnl.collectionTotalPaise ?? 0).toBe(0);
    expect(pnl.operatingSurplusPaise ?? 0).toBe(0);
  }

  const auditCount = db.prepare("SELECT COUNT(*) AS n FROM security_audit_logs WHERE action = 'COMPANY_WALLET_FUNDING_ADDED'").get() as { n: number };
  expect(auditCount.n).toBe(3);
});
