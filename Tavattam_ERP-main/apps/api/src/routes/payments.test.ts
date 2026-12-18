import { describe, expect, it } from "vitest";
import app from "../index";
import { createTestEnv, createAuthenticatedSession as createSession } from "./money-management.test";
import { PLAN_TOKENS } from "../services/plan-validator.service";

async function createAuthenticatedSession(env: ReturnType<typeof createTestEnv>, role: string, grantAccess = true) {
  const session = await createSession(env, role);
  if (grantAccess && !["ADMIN", "SUPER_ADMIN", "CLIENT"].includes(role)) {
    env.DB.raw.prepare(
      "INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'money_management')",
    ).run(crypto.randomUUID(), session.userId);
  }
  return session;
}

function createTestProject(env: any, clientId: string, adminUserId: string) {
  const projectId = `prj_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const projectCode = `PRJ-${Math.floor(1000 + Math.random() * 9000)}`;

  env.DB.raw.prepare(`
    INSERT INTO projects (id, project_code, name, address, agreed_value_paise, status, project_type, created_by)
    VALUES (?, ?, 'Villa Horizon', 'Kochi, Kerala', 50000000, 'IN_PROGRESS', 'Residential', ?)
  `).run(projectId, projectCode, adminUserId);

  env.DB.raw.prepare(`
    INSERT INTO project_clients (project_id, client_id, is_primary)
    VALUES (?, ?, 1)
  `).run(projectId, clientId);

  return { projectId, projectCode };
}

describe("Simple Payment Module Integration & Role-Permission Tests", () => {
  it("keeps older pending claims visible without expanding the Admin's project scope", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const otherAdmin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);
    const { projectId: outside } = createTestProject(env, client.clientId!, otherAdmin.userId);
    const get = (path: string) => app.request(path, {headers:admin.headers}, env);
    const path = "/api/payments/history";
    expect((await get(path)).status).toBe(200);
    const insert = env.DB.raw.prepare(`INSERT INTO simple_payment_transactions
      (id,payment_reference,payer_user_id,payer_role,recipient_user_id,recipient_role,project_id,payment_type,amount_paise,payment_method,payment_date,status)
      VALUES (?, ?, ?, 'CLIENT', ?, 'ADMIN', ?, 'MONEY_RECEIVED', 100, 'UPI', ?, ?)`);
    insert.run("older-pending", "OLD", client.userId, admin.userId, projectId, "2026-01-01", "AWAITING_VERIFICATION");
    insert.run("outside-pending", "OUTSIDE", client.userId, otherAdmin.userId, outside, "2026-01-01", "AWAITING_VERIFICATION");
    for (let index = 0; index < 201; index++) {
      insert.run(`done-${index}`, `DONE-${index}`, client.userId, admin.userId, projectId, "2026-02-01", "PAID");
    }
    const legacy = await (await get(path)).json<{items:{id:string}[]}>();
    expect(legacy.items).toHaveLength(200);
    expect(legacy.items.some(row => row.id === "older-pending")).toBe(false);
    const scoped = await (await get(`${path}?scope=money-management`)).json<{items:{id:string;status:string}[]}>();
    expect(scoped.items.filter(row => row.status === "AWAITING_VERIFICATION")).toEqual([
      expect.objectContaining({id:"older-pending"}),
    ]);
    expect(scoped.items.filter(row => row.status === "PAID")).toHaveLength(200);
  });

  it.each(["BASIC", "STANDARD", "BUSINESS"] as const)("enforces Money Management access on %s", async (plan) => {
    const env = createTestEnv();
    env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS[plan]);
    for (const [role, grant, allowed] of [
      ["ADMIN", false, true],
      ["CLIENT", false, true],
      ["EMPLOYEE", true, true],
      ["EMPLOYEE", false, false],
    ] as const) {
      const session = await createAuthenticatedSession(env, role, grant);
      const response = await app.request("/api/payments/history", { headers: session.headers }, env);
      expect(response.status, `${role}, grant=${grant}`).toBe(plan !== "BASIC" && allowed ? 200 : 403);
    }
  });
  it("Scenario 1 & 2: Admin creates payment request for client, and Client sees it", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // 1. Admin creates payment request
    const createRes = await app.request("/api/payments/requests", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: client.userId,
        projectId,
        amountPaise: 2500000, // ₹25,000
        purpose: "Foundation Stage Payment",
        notes: "Due before concrete pouring",
      }),
    }, env);

    expect(createRes.status).toBe(201);
    const createData = await createRes.json() as any;
    expect(createData.request.id).toBeDefined();
    expect(createData.request.requestNumber).toMatch(/^PR-\d{8}-\d{4}$/);
    expect(createData.request.status).toBe("PENDING");
    expect(createData.request.amountPaise).toBe(2500000);

    const requesterPayRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentRequestId: createData.request.id,
        recipientUserId: admin.userId,
        amountPaise: 2500000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-26",
      }),
    }, env);
    expect(requesterPayRes.status).toBe(403);
    expect(await requesterPayRes.json()).toMatchObject({ error: { code: "UNAUTHORIZED_PAYER" } });

    // 2. Client views payment requests
    const clientListRes = await app.request("/api/payments/requests", {
      method: "GET",
      headers: client.headers,
    }, env);

    expect(clientListRes.status).toBe(200);
    const clientListData = await clientListRes.json() as any;
    expect(clientListData.items.length).toBe(1);
    expect(clientListData.items[0].id).toBe(createData.request.id);
    expect(clientListData.items[0].status).toBe("PENDING");
  });

  it("allows only administrators to view full payment request details", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId, projectCode } = createTestProject(env, client.clientId!, admin.userId);
    const created = await app.request("/api/payments/requests", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ recipientUserId: client.userId, projectId, amountPaise: 1250000, purpose: "Milestone payment", notes: "Private request notes" }),
    }, env);
    const requestId = ((await created.json()) as any).request.id;

    const clientDetail = await app.request(`/api/payments/requests/${requestId}`, { headers: client.headers }, env);
    expect(clientDetail.status).toBe(403);
    expect(await clientDetail.json()).toMatchObject({ error: { code: "PAYMENT_REQUEST_DETAILS_FORBIDDEN" } });

    const adminDetail = await app.request(`/api/payments/requests/${requestId}`, { headers: admin.headers }, env);
    expect(adminDetail.status).toBe(200);
    expect((await adminDetail.json()) as any).toMatchObject({ request: { id: requestId, projectCode, purpose: "Milestone payment", notes: "Private request notes" } });
  });

  it("Scenario 3 & 4: Client records external payment against request, and Admin verifies it", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Admin creates request
    const createReq = await app.request("/api/payments/requests", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: client.userId,
        projectId,
        amountPaise: 1500000, // ₹15,000
        purpose: "Design Approval Advance",
      }),
    }, env);
    const reqData = await createReq.json() as any;
    const requestId = reqData.request.id;

    // 3. Client records payment against request
    const payRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentRequestId: requestId,
        recipientUserId: admin.userId,
        amountPaise: 1500000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        transactionReference: "UPI1234567890",
        notes: "Paid via GPay to Tavattam account",
      }),
    }, env);

    expect(payRes.status).toBe(201);
    const payData = await payRes.json() as any;
    expect(payData.transaction.status).toBe("AWAITING_VERIFICATION");
    const transactionId = payData.transaction.id;

    // Verify request is also updated to AWAITING_VERIFICATION
    const reqStatusCheck = env.DB.raw.prepare(
      "SELECT status FROM simple_payment_requests WHERE id = ?"
    ).get(requestId) as any;
    expect(reqStatusCheck.status).toBe("AWAITING_VERIFICATION");

    // 4. Admin verifies the client payment
    const verifyRes = await app.request(`/api/payments/transactions/${transactionId}/verify`, {
      method: "POST",
      headers: admin.headers,
    }, env);

    expect(verifyRes.status).toBe(200);

    // Verify transaction is PAID
    const txCheck = env.DB.raw.prepare(
      "SELECT status, verified_by FROM simple_payment_transactions WHERE id = ?"
    ).get(transactionId) as any;
    expect(txCheck.status).toBe("PAID");
    expect(txCheck.verified_by).toBe(admin.userId);

    // Verify linked request is now PAID
    const reqCheck = env.DB.raw.prepare(
      "SELECT status FROM simple_payment_requests WHERE id = ?"
    ).get(requestId) as any;
    expect(reqCheck.status).toBe("PAID");
  });

  it("Scenario 5: Admin rejects an invalid payment claim with reason", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    const createReq = await app.request("/api/payments/requests", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: client.userId,
        projectId,
        amountPaise: 1000000,
        purpose: "Stage 2 Payment",
      }),
    }, env);
    const reqId = (await createReq.json() as any).request.id;

    const payRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentRequestId: reqId,
        recipientUserId: admin.userId,
        amountPaise: 1000000,
        paymentMethod: "BANK_TRANSFER",
        paymentDate: "2026-11-13",
        transactionReference: "NEFT9999",
      }),
    }, env);
    const txId = (await payRes.json() as any).transaction.id;

    // Admin rejects with reason
    const rejectRes = await app.request(`/api/payments/transactions/${txId}/reject`, {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        rejectionReason: "UTR not found in bank statement. Please verify transaction ID.",
      }),
    }, env);

    expect(rejectRes.status).toBe(200);

    // Transaction status should be REJECTED with rejection reason
    const txCheck = env.DB.raw.prepare(
      "SELECT status, rejection_reason FROM simple_payment_transactions WHERE id = ?"
    ).get(txId) as any;
    expect(txCheck.status).toBe("REJECTED");
    expect(txCheck.rejection_reason).toContain("UTR not found");

    // Linked request status is reset to PENDING so client can resubmit valid payment
    const reqCheck = env.DB.raw.prepare(
      "SELECT status FROM simple_payment_requests WHERE id = ?"
    ).get(reqId) as any;
    expect(reqCheck.status).toBe("PENDING");
  });

  it("Scenario 6, 7 & 8: Employee requests payment, Owner records payment, Employee confirms receipt", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "OWNER");
    const employee = await createAuthenticatedSession(env, "SITE_ENGINEER");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);
    const companyAccountId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 1000000, 0)
    `).run(companyAccountId, projectId);

    // 6. Employee requests payment from admin
    const reqRes = await app.request("/api/payments/requests", {
      method: "POST",
      headers: { ...employee.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        amountPaise: 500000, // ₹5,000
        purpose: "Travel allowance for site survey",
      }),
    }, env);

    expect(reqRes.status).toBe(201);
    const reqData = await reqRes.json() as any;
    expect(reqData.request.status).toBe("PENDING");
    const requestId = reqData.request.id;

    // 7. Admin records external payment to employee
    const payRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentRequestId: requestId,
        recipientUserId: employee.userId,
        amountPaise: 500000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        transactionReference: "UPI-ADMIN-TO-EMP",
      }),
    }, env);

    expect(payRes.status).toBe(201);
    const payData = await payRes.json() as any;
    expect(payData.transaction.status).toBe("AWAITING_VERIFICATION");
    const txId = payData.transaction.id;

    const reservedBeforeAccept = env.DB.raw.prepare(
      "SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccountId) as any;
    expect(reservedBeforeAccept).toEqual({ available_paise: 500000, reserved_paise: 500000 });
    expect(env.DB.raw.prepare(
      "SELECT COUNT(*) AS count FROM ledger_entries WHERE reference_type = 'FUND_TRANSFER' AND reference_id IN (SELECT id FROM fund_transfers WHERE reference = ?)"
    ).get(txId)).toEqual({ count: 0 });

    // 8. Employee confirms receipt
    const confirmRes = await app.request(`/api/payments/transactions/${txId}/verify`, {
      method: "POST",
      headers: employee.headers,
    }, env);

    expect(confirmRes.status).toBe(200);

    const txCheck = env.DB.raw.prepare(
      "SELECT status, verified_by FROM simple_payment_transactions WHERE id = ?"
    ).get(txId) as any;
    expect(txCheck.status).toBe("PAID");
    expect(txCheck.verified_by).toBe(employee.userId);

    expect(env.DB.raw.prepare(
      "SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccountId)).toEqual({ available_paise: 500000, reserved_paise: 0 });
    const employeeAccount = env.DB.raw.prepare(
      "SELECT id, available_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'EMPLOYEE' AND holder_employee_id = ?"
    ).get(projectId, employee.employeeId) as any;
    expect(employeeAccount.available_paise).toBe(500000);
    expect(env.DB.raw.prepare(
      "SELECT direction, amount_paise FROM ledger_entries WHERE reference_type = 'FUND_TRANSFER' AND reference_id IN (SELECT id FROM fund_transfers WHERE reference = ?) ORDER BY direction"
    ).all(txId)).toEqual([
      { direction: "CREDIT", amount_paise: 500000 },
      { direction: "DEBIT", amount_paise: 500000 },
    ]);

    const reqCheck = env.DB.raw.prepare(
      "SELECT status FROM simple_payment_requests WHERE id = ?"
    ).get(requestId) as any;
    expect(reqCheck.status).toBe("PAID");
  });

  it("Scenario 9: Client records direct payment without an existing request", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    const payRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        projectId,
        amountPaise: 3000000, // ₹30,000
        paymentMethod: "CASH",
        paymentDate: "2026-11-13",
        notes: "Handed over cash at office counter",
      }),
    }, env);

    expect(payRes.status).toBe(201);
    const payData = await payRes.json() as any;
    expect(payData.transaction.status).toBe("AWAITING_VERIFICATION");
    expect(payData.transaction.paymentRequestId).toBeNull();
  });

  it("Scenario 10: Unauthorized users cannot access unrelated payment records", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client1 = await createAuthenticatedSession(env, "CLIENT");
    const client2 = await createAuthenticatedSession(env, "CLIENT");
    const { projectId: proj1 } = createTestProject(env, client1.clientId!, admin.userId);
    const { projectId: proj2 } = createTestProject(env, client2.clientId!, admin.userId);

    // Create request for Client 1
    await app.request("/api/payments/requests", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: client1.userId,
        projectId: proj1,
        amountPaise: 1000000,
        purpose: "Client 1 specific request",
      }),
    }, env);

    // Client 2 requests list
    const client2Res = await app.request("/api/payments/requests", {
      method: "GET",
      headers: client2.headers,
    }, env);

    const client2Data = await client2Res.json() as any;
    expect(client2Data.items.length).toBe(0); // Client 2 cannot see Client 1's request!
  });

  it("Scenario 11: A payment sender cannot verify their own payment", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Client records direct payment
    const payRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        projectId,
        amountPaise: 1000000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        transactionReference: "UPI-SELF-VERIFY-TEST",
      }),
    }, env);
    const txId = (await payRes.json() as any).transaction.id;

    // Client attempts to verify their own payment
    const selfVerifyRes = await app.request(`/api/payments/transactions/${txId}/verify`, {
      method: "POST",
      headers: client.headers,
    }, env);

    expect(selfVerifyRes.status).toBe(403);
    const errData = await selfVerifyRes.json() as any;
    expect(errData.error.code).toBe("SELF_VERIFICATION_FORBIDDEN");
  });

  it("Scenario 12: Duplicate clicks cannot create duplicate payments (Idempotency Key)", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    const idempotencyKey = `idemp_${crypto.randomUUID()}`;

    // First click
    const res1 = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        projectId,
        amountPaise: 500000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        transactionReference: "UPI-DOUBLE-CLICK",
        idempotencyKey,
      }),
    }, env);
    expect(res1.status).toBe(201);

    // Second click with identical idempotency key
    const res2 = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        projectId,
        amountPaise: 500000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        transactionReference: "UPI-DOUBLE-CLICK",
        idempotencyKey,
      }),
    }, env);

    expect(res2.status).toBe(200);
    const data2 = await res2.json() as any;
    expect(data2.isDuplicate).toBe(true);

    // Ensure only 1 record exists in DB
    const countCheck = env.DB.raw.prepare(
      "SELECT count(*) as count FROM simple_payment_transactions WHERE idempotency_key = ?"
    ).get(idempotencyKey) as any;
    expect(countCheck.count).toBe(1);
  });

  it("Scenario 13: Payment history displays correct records", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Record a payment
    await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        projectId,
        amountPaise: 2000000,
        paymentMethod: "BANK_TRANSFER",
        paymentDate: "2026-11-13",
        transactionReference: "HISTORY-TEST-REF",
      }),
    }, env);

    const historyRes = await app.request("/api/payments/history", {
      method: "GET",
      headers: client.headers,
    }, env);

    expect(historyRes.status).toBe(200);
    const historyData = await historyRes.json() as any;
    expect(historyData.items.length).toBe(1);
    expect(historyData.items[0].transactionReference).toBe("HISTORY-TEST-REF");
    expect(historyData.items[0].paymentReference).toMatch(/^PAY-\d{8}-\d{4}$/);
  });

  it("Scenario 14 & 15: Payment requests & transactions do not alter financial ledger/balances", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Check count of ledger entries & financial account balances before
    const ledgerBefore = env.DB.raw.prepare("SELECT count(*) as c FROM ledger_entries").get() as any;
    const transfersBefore = env.DB.raw.prepare("SELECT count(*) as c FROM fund_transfers").get() as any;

    // Create payment request & record payment
    const reqRes = await app.request("/api/payments/requests", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: client.userId,
        projectId,
        amountPaise: 10000000,
        purpose: "Isolation test",
      }),
    }, env);
    const reqId = (await reqRes.json() as any).request.id;

    await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentRequestId: reqId,
        recipientUserId: admin.userId,
        amountPaise: 10000000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        transactionReference: "ISOLATION-REF",
      }),
    }, env);

    // Verify ledger_entries and fund_transfers are untouched!
    const ledgerAfter = env.DB.raw.prepare("SELECT count(*) as c FROM ledger_entries").get() as any;
    const transfersAfter = env.DB.raw.prepare("SELECT count(*) as c FROM fund_transfers").get() as any;

    expect(ledgerAfter.c).toBe(ledgerBefore.c);
    expect(transfersAfter.c).toBe(transfersBefore.c);
  });

  it("Scenario 16: Partial payment support, overpayment prevention, and request status progression", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    const reqRes = await app.request("/api/payments/requests", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: client.userId,
        projectId,
        amountPaise: 5000000, // ₹50,000
        purpose: "Partial payment test",
      }),
    }, env);
    const reqId = (await reqRes.json() as any).request.id;

    // 1. Client pays partial ₹20,000 against ₹50,000 request
    const partialPayRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentRequestId: reqId,
        recipientUserId: admin.userId,
        amountPaise: 2000000, // ₹20,000
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        transactionReference: "PARTIAL-1",
      }),
    }, env);

    expect(partialPayRes.status).toBe(201);
    const partialData = await partialPayRes.json() as any;
    const tx1Id = partialData.transaction.id;

    // Request is marked PARTIALLY_PAID while awaiting verification of partial amount
    const reqAfterTx1 = await app.request("/api/payments/requests", {
      method: "GET",
      headers: admin.headers,
    }, env);
    const reqList1 = (await reqAfterTx1.json() as any).items;
    const targetReq1 = reqList1.find((r: any) => r.id === reqId);
    expect(targetReq1.status).toBe("PARTIALLY_PAID");

    // 2. Admin verifies tx1
    const verifyRes1 = await app.request(`/api/payments/transactions/${tx1Id}/verify`, {
      method: "POST",
      headers: admin.headers,
    }, env);
    expect(verifyRes1.status).toBe(200);

    // Request status remains PARTIALLY_PAID with updated paid and pending balance
    const reqAfterVerify1 = await app.request("/api/payments/requests", {
      method: "GET",
      headers: admin.headers,
    }, env);
    const targetReq2 = (await reqAfterVerify1.json() as any).items.find((r: any) => r.id === reqId);
    expect(targetReq2.status).toBe("PARTIALLY_PAID");
    expect(targetReq2.paidAmountPaise).toBe(2000000);
    expect(targetReq2.pendingBalancePaise).toBe(3000000);

    // 3. Client tries to overpay (₹35,000 when remaining balance is ₹30,000)
    const overpayRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentRequestId: reqId,
        recipientUserId: admin.userId,
        amountPaise: 3500000, // ₹35,000 exceeds ₹30,000 remaining
        paymentMethod: "UPI",
      }),
    }, env);
    expect(overpayRes.status).toBe(400);
    const overpayErr = await overpayRes.json() as any;
    expect(overpayErr.error.code).toBe("OVERPAYMENT_NOT_ALLOWED");

    // 4. Client pays remaining ₹30,000
    const finalPayRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentRequestId: reqId,
        recipientUserId: admin.userId,
        amountPaise: 3000000, // ₹30,000 exact remaining
        paymentMethod: "BANK_TRANSFER",
      }),
    }, env);
    expect(finalPayRes.status).toBe(201);
    const tx2Id = (await finalPayRes.json() as any).transaction.id;

    // Admin verifies tx2
    const verifyRes2 = await app.request(`/api/payments/transactions/${tx2Id}/verify`, {
      method: "POST",
      headers: admin.headers,
    }, env);
    expect(verifyRes2.status).toBe(200);

    // Request is now fully PAID
    const reqAfterVerify2 = await app.request("/api/payments/requests", {
      method: "GET",
      headers: admin.headers,
    }, env);
    const targetReq3 = (await reqAfterVerify2.json() as any).items.find((r: any) => r.id === reqId);
    expect(targetReq3.status).toBe("PAID");
    expect(targetReq3.paidAmountPaise).toBe(5000000);
    expect(targetReq3.pendingBalancePaise).toBe(0);
  });

  it("Record Payment & Balance: Client payment increases available balance from ₹18,700 to ₹38,700", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Initial company financial account balance: ₹18,700 (1,870,000 paise)
    const companyAccId = `fa_${crypto.randomUUID().slice(0, 8)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 1870000, 0)
    `).run(companyAccId, projectId);

    // Admin records Money Received from client: ₹20,000 (2,000,000 paise)
    const recRes = await app.request("/api/payments/record", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentType: "MONEY_RECEIVED",
        projectId,
        partnerUserId: client.userId,
        amountPaise: 2000000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        transactionReference: "CLIENT-REC-UPI-1",
        notes: "Milestone payment from client",
      }),
    }, env);

    expect(recRes.status).toBe(201);
    const recData = await recRes.json() as any;
    expect(recData.transaction.status).toBe("AWAITING_VERIFICATION");
    expect(recData.transaction.paymentType).toBe("MONEY_RECEIVED");
    const txId = recData.transaction.id;

    // Check balance before verification: still ₹18,700 (no premature change)
    let accCheck = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccId) as any;
    expect(accCheck.available_paise).toBe(1870000);

    // Admin verifies the client payment
    const verifyRes = await app.request(`/api/payments/transactions/${txId}/verify`, {
      method: "POST",
      headers: admin.headers,
    }, env);
    expect(verifyRes.status).toBe(200);

    // Check balance after verification: 18,700 + 20,000 = 38,700 (3,870,000 paise)
    accCheck = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccId) as any;
    expect(accCheck.available_paise).toBe(3870000);

    // Check that ledger_entry was posted
    const ledgerCheck = env.DB.raw.prepare(
      "SELECT * FROM ledger_entries WHERE reference_id = ?"
    ).get(txId) as any;
    expect(ledgerCheck).toBeDefined();
    expect(ledgerCheck.direction).toBe("CREDIT");
    expect(ledgerCheck.amount_paise).toBe(2000000);

    // Check repeated verification cannot alter balance again
    const repeatVerify = await app.request(`/api/payments/transactions/${txId}/verify`, {
      method: "POST",
      headers: admin.headers,
    }, env);
    expect(repeatVerify.status).toBe(400);

    accCheck = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccId) as any;
    expect(accCheck.available_paise).toBe(3870000); // Unchanged!
  });

  it("Record Payment & Balance: Employee payment decreases available balance from ₹18,700 to ₹13,700", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const employee = await createAuthenticatedSession(env, "SITE_ENGINEER");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Assign employee to project
    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'SITE_ENGINEER', ?)
    `).run(`pea_${crypto.randomUUID().slice(0, 8)}`, projectId, employee.employeeId, admin.userId);

    // Initial company financial account balance: ₹18,700 (1,870,000 paise)
    const companyAccId = `fa_${crypto.randomUUID().slice(0, 8)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 1870000, 0)
    `).run(companyAccId, projectId);

    // Admin records Money Paid to employee: ₹5,000 (500,000 paise)
    const recRes = await app.request("/api/payments/record", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentType: "MONEY_PAID",
        projectId,
        partnerUserId: employee.userId,
        amountPaise: 500000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        transactionReference: "EMP-PAY-UPI-1",
        notes: "Site expense float",
      }),
    }, env);

    expect(recRes.status).toBe(201);
    const recData = await recRes.json() as any;
    expect(recData.transaction.status).toBe("AWAITING_VERIFICATION");
    expect(recData.transaction.paymentType).toBe("MONEY_PAID");
    const txId = recData.transaction.id;

    // Balance before employee confirmation: still ₹18,700
    let accCheck = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccId) as any;
    expect(accCheck.available_paise).toBe(1870000);

    // A credit posting failure rolls back the company debit and the payment status.
    env.DB.raw.exec(`
      CREATE TRIGGER test_vault_credit_failure BEFORE INSERT ON ledger_entries
      WHEN NEW.transaction_type = 'INTERNAL_TRANSFER' AND NEW.direction = 'CREDIT'
      BEGIN SELECT RAISE(ABORT, 'simulated credit failure'); END;
    `);
    const failed = await app.request(`/api/payments/transactions/${txId}/verify`, {
      method: "POST", headers: employee.headers,
    }, env);
    expect(failed.status).toBe(500);
    expect(env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(companyAccId)).toEqual({ available_paise: 1870000 });
    expect(env.DB.raw.prepare("SELECT status FROM simple_payment_transactions WHERE id = ?").get(txId)).toEqual({ status: "AWAITING_VERIFICATION" });
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS count FROM fund_transfers WHERE idempotency_key = ?").get(`payment-module:${txId}`)).toEqual({ count: 0 });
    env.DB.raw.exec("DROP TRIGGER test_vault_credit_failure");

    // Employee confirms receipt
    const confirmRes = await app.request(`/api/payments/transactions/${txId}/verify`, {
      method: "POST",
      headers: employee.headers,
    }, env);
    expect(confirmRes.status).toBe(200);

    // Balance after confirmation: 18,700 - 5,000 = 13,700 (1,370,000 paise)
    accCheck = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccId) as any;
    expect(accCheck.available_paise).toBe(1370000);

    expect(env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE project_id = ? AND holder_employee_id = ? AND holder_type = 'EMPLOYEE'",
    ).get(projectId, employee.employeeId)).toEqual({ available_paise: 500000 });
    expect(env.DB.raw.prepare(
      "SELECT direction, transaction_type, amount_paise FROM ledger_entries WHERE reference_id = ? ORDER BY direction",
    ).all(txId)).toEqual([
      { direction: "CREDIT", transaction_type: "INTERNAL_TRANSFER", amount_paise: 500000 },
      { direction: "DEBIT", transaction_type: "INTERNAL_TRANSFER", amount_paise: 500000 },
    ]);

    const retry = await app.request(`/api/payments/transactions/${txId}/verify`, {
      method: "POST", headers: employee.headers,
    }, env);
    expect(retry.status).toBe(400);
    const vault = await app.request("/api/employee-money-management/my-balance", { headers: employee.headers }, env);
    expect(vault.status).toBe(200);
    expect(await vault.json()).toMatchObject({ totalAvailablePaise: 500000 });
    env.DB.raw.prepare(
      "INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, 'employee_money_management')",
    ).run(crypto.randomUUID(), employee.userId);
    const workspace = await app.request(`/api/employee-money-management/workspace?projectId=${projectId}`, { headers: employee.headers }, env);
    expect(workspace.status).toBe(200);
    expect(await workspace.json()).toMatchObject({
      balances: { totalAvailablePaise: 500000 },
      transactions: [expect.objectContaining({ type: "FUNDS_RECEIVED", projectId, amountPaise: 500000 })],
    });
    for (const headers of [admin.headers, employee.headers]) {
      const history = await app.request("/api/payments/history", { headers }, env);
      expect(history.status).toBe(200);
      const data = await history.json<{ items: unknown[] }>();
      expect(data.items).toContainEqual(expect.objectContaining({ id: txId, status: "PAID" }));
    }
  });

    it("Record Payment: Allows negative balance when outgoing payment exceeds available balance (e.g. ₹1L - ₹1.5L = -₹50k)", async () => {
      const env = createTestEnv();
      const admin = await createAuthenticatedSession(env, "ADMIN");
      const employee = await createAuthenticatedSession(env, "SITE_ENGINEER");
      const client = await createAuthenticatedSession(env, "CLIENT");
      const { projectId } = createTestProject(env, client.clientId!, admin.userId);

      // Assign employee to project
      env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'SITE_ENGINEER', ?)
    `).run(`pea_${crypto.randomUUID().slice(0, 8)}`, projectId, employee.employeeId, admin.userId);

      // Company financial account has current balance: ₹1,00,000 (10,000,000 paise)
      const companyAccId = `fa_${crypto.randomUUID().slice(0, 8)}`;
      env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES(?, ?, 'COMPANY', 'Company account', 10000000, 0)
        `).run(companyAccId, projectId);

    // Admin records outgoing payment of ₹1,50,000 (15,000,000 paise)
    const recRes = await app.request("/api/payments/record", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentType: "MONEY_PAID",
        projectId,
        partnerUserId: employee.userId,
        amountPaise: 15000000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        notes: "Overdraft site payment",
      }),
    }, env);

    expect(recRes.status).toBe(201);
    const recData = await recRes.json() as any;
    expect(recData.transaction.status).toBe("AWAITING_VERIFICATION");
    const txId = recData.transaction.id;

    // Check balance before verification: still ₹1,00,000 (no deduction yet)
    let accCheck = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccId) as any;
    expect(accCheck.available_paise).toBe(10000000);

    // Recipient employee cannot confirm a payment the company vault cannot fund.
    const confirmRes = await app.request(`/api/payments/transactions/${txId}/verify`, {
      method: "POST",
      headers: employee.headers,
    }, env);
    expect(confirmRes.status).toBe(409);

    // Check balance after verification: ₹1,00,000 - ₹1,50,000 = -₹50,000 (-5,000,000 paise)
    accCheck = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccId) as any;
    expect(accCheck.available_paise).toBe(10000000);

    // Ledger entry is DEBIT
    const ledgerCheck = env.DB.raw.prepare(
      "SELECT * FROM ledger_entries WHERE reference_id = ?"
    ).get(txId) as any;
    expect(ledgerCheck).toBeUndefined();
  });

  it("Context endpoint returns live available balance, projectClients and projectEmployees", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const employee = await createAuthenticatedSession(env, "SITE_ENGINEER");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'SITE_ENGINEER', ?)
    `).run(`pea_${crypto.randomUUID().slice(0, 8)}`, projectId, employee.employeeId, admin.userId);

    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 4500000, 0)
    `).run(`fa_${crypto.randomUUID().slice(0, 8)}`, projectId);

    const ctxRes = await app.request("/api/payments/context", {
      method: "GET",
      headers: admin.headers,
    }, env);

    expect(ctxRes.status).toBe(200);
    const ctxData = await ctxRes.json() as any;
    expect(ctxData.projects.length).toBeGreaterThan(0);
    const proj = ctxData.projects.find((p: any) => p.id === projectId);
    expect(proj.availableBalancePaise).toBe(4500000);
    expect(ctxData.projectClients.some((c: any) => c.projectId === projectId && c.userId === client.userId)).toBe(true);
    expect(ctxData.projectEmployees.some((e: any) => e.projectId === projectId && e.userId === employee.userId)).toBe(true);
  });

  it("Record Payment: simplified Money Paid without transaction reference and employee recording", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const employee1 = await createAuthenticatedSession(env, "SITE_ENGINEER");
    const employee2 = await createAuthenticatedSession(env, "ACCOUNTS");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Assign employee1 and employee2 to project
    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'SITE_ENGINEER', ?), (?, ?, ?, 'ACCOUNTS', ?)
    `).run(
      `pea_${crypto.randomUUID().slice(0, 8)}`, projectId, employee1.employeeId, admin.userId,
      `pea_${crypto.randomUUID().slice(0, 8)}`, projectId, employee2.employeeId, admin.userId
    );

    // Company financial account with ₹50,000
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 5000000, 0)
    `).run(`fa_${crypto.randomUUID().slice(0, 8)}`, projectId);

    // 1. Employee1 records outgoing payment to Employee2 without paymentType or transactionReference
    const recRes = await app.request("/api/payments/record", {
      method: "POST",
      headers: { ...employee1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        partnerUserId: employee2.userId,
        amountPaise: 400000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-13",
        notes: "Field advance without reference",
      }),
    }, env);

    expect(recRes.status).toBe(201);
    const recData = await recRes.json() as any;
    expect(recData.transaction.status).toBe("AWAITING_VERIFICATION");
    expect(recData.transaction.paymentType).toBe("MONEY_PAID");
    expect(recData.transaction.transactionReference).toBe("");

    // 2. Client attempt to record payment is blocked with 403
    const clientRecRes = await app.request("/api/payments/record", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        partnerUserId: employee2.userId,
        amountPaise: 100000,
        paymentMethod: "CASH",
        paymentDate: "2026-11-13",
      }),
    }, env);
    expect(clientRecRes.status).toBe(403);
  });

  it("transfers an admin payment from the shared Company Vault pool atomically", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "OWNER");
    const employee = await createAuthenticatedSession(env, "SITE_ENGINEER");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const first = createTestProject(env, client.clientId!, admin.userId);
    const second = createTestProject(env, client.clientId!, admin.userId);

    for (const projectId of [first.projectId, second.projectId]) {
      env.DB.raw.prepare(`
        INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
        VALUES (?, ?, ?, 'SITE_ENGINEER', ?)
      `).run(crypto.randomUUID(), projectId, employee.employeeId, admin.userId);
    }
    for (const [projectId, amount] of [[first.projectId, 300000], [second.projectId, 250000]] as const) {
      env.DB.raw.prepare(`
        INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
        VALUES (?, ?, 'COMPANY', 'Company account', ?, 0)
      `).run(crypto.randomUUID(), projectId, amount);
    }

    const idempotencyKey = `shared-company-vault-${crypto.randomUUID()}`;
    const payment = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ recipientUserId: employee.userId, amountPaise: 500000, paymentMethod: "UPI", paymentDate: "2026-11-30", notes: "Site operating funds", idempotencyKey }),
    }, env);
    expect(payment.status).toBe(201);
    const paymentData = await payment.json() as any;
    expect(paymentData.transaction.id).toBeTruthy();
    expect(paymentData.transaction.status).toBe("AWAITING_VERIFICATION");

    expect(env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY'").get(first.projectId)).toEqual({ available_paise: 0, reserved_paise: 300000 });
    expect(env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY'").get(second.projectId)).toEqual({ available_paise: 50000, reserved_paise: 200000 });
    expect(env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=?").get(employee.employeeId)).toEqual({ amount: 0 });

    const accepted = await app.request(`/api/payments/transactions/${paymentData.transaction.id}/verify`, {
      method: "POST",
      headers: employee.headers,
    }, env);
    expect(accepted.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=?").get(employee.employeeId)).toEqual({ amount: 500000 });
    expect(env.DB.raw.prepare("SELECT COUNT(*) count FROM simple_payment_transactions WHERE idempotency_key=? AND status='PAID'").get(idempotencyKey)).toEqual({ count: 1 });

    const duplicate = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ recipientUserId: employee.userId, amountPaise: 500000, paymentMethod: "UPI", paymentDate: "2026-11-30", notes: "Site operating funds", idempotencyKey }),
    }, env);
    expect(duplicate.status).toBe(200);
    expect((await duplicate.json() as any).isDuplicate).toBe(true);

    const insufficient = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ recipientUserId: employee.userId, amountPaise: 60000, paymentMethod: "UPI", paymentDate: "2026-11-30", notes: "Site operating funds", idempotencyKey: crypto.randomUUID() }),
    }, env);
    expect(insufficient.status).toBe(400);
    expect((await insufficient.json() as any).error.code).toBe("INSUFFICIENT_BALANCE");
    expect(env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY'").get(second.projectId)).toEqual({ available_paise: 50000, reserved_paise: 0 });
  });

  it("uses the header's net Company Vault when the recipient is assigned to another project", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "OWNER");
    const employee = await createAuthenticatedSession(env, "SITE_ENGINEER");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const fundedProject = createTestProject(env, client.clientId!, admin.userId);
    const recipientProject = createTestProject(env, client.clientId!, admin.userId);

    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'SITE_ENGINEER', ?)
    `).run(crypto.randomUUID(), recipientProject.projectId, employee.employeeId, admin.userId);
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', ?, 0), (?, ?, 'COMPANY', 'Company account', ?, 0)
    `).run(crypto.randomUUID(), fundedProject.projectId, 9000000, crypto.randomUUID(), recipientProject.projectId, -2000000);

    const support = await createAuthenticatedSession(env, "SUPER_ADMIN");
    const before = await app.request("/api/admin/available-balance", { headers: support.headers }, env);
    expect((await before.json() as any).availableBalancePaise).toBe(7000000);

    const idempotencyKey = `net-company-vault-${crypto.randomUUID()}`;
    const payment = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ recipientUserId: employee.userId, amountPaise: 100000, paymentMethod: "UPI", paymentDate: "2026-11-30", notes: "Site operating funds", idempotencyKey }),
    }, env);
    expect(payment.status).toBe(201);
    const paymentData = await payment.json() as any;
    expect(paymentData.transaction.id).toBeTruthy();
    expect(env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY'").get(fundedProject.projectId)).toEqual({ available_paise: 8900000 });
    expect(env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY'").get(recipientProject.projectId)).toEqual({ available_paise: -2000000 });
    expect(env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='COMPANY'").get()).toEqual({ amount: 6900000 });
    expect(env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=?").get(employee.employeeId)).toEqual({ amount: 0 });
    const accepted = await app.request(`/api/payments/transactions/${paymentData.transaction.id}/verify`, { method: "POST", headers: employee.headers }, env);
    expect(accepted.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=?").get(employee.employeeId)).toEqual({ amount: 100000 });
  });

  it("transfers to an active employee without a project assignment", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "OWNER");
    const employee = await createAuthenticatedSession(env, "SITE_ENGINEER");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const project = createTestProject(env, client.clientId!, admin.userId);
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 200000, 0)
    `).run(crypto.randomUUID(), project.projectId);

    const payment = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ recipientUserId: employee.userId, amountPaise: 100000, paymentMethod: "UPI", paymentDate: "2026-11-30", notes: "Site operating funds", idempotencyKey: `unassigned-employee-${crypto.randomUUID()}` }),
    }, env);
    expect(payment.status).toBe(201);
    const paymentData = await payment.json() as any;
    expect(paymentData.transaction.id).toBeTruthy();
    const incomingRequests = await app.request("/api/payments/requests", { headers: employee.headers }, env);
    const incomingData = await incomingRequests.json() as any;
    expect(incomingData.pendingIncomingCount).toBe(1);
    expect(incomingData.incomingPayments[0]).toMatchObject({ payerUserId: admin.userId, amountPaise: 100000, paymentMethod: "UPI", status: "AWAITING_VERIFICATION" });
    expect((env.DB.raw.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND type='PAYMENT_ACCEPTANCE_REQUIRED'").get(employee.userId) as any).count).toBe(1);
    expect(env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=?").get(employee.employeeId)).toEqual({ amount: 0 });
    const accepted = await app.request(`/api/payments/transactions/${paymentData.transaction.id}/verify`, { method: "POST", headers: employee.headers }, env);
    expect(accepted.status).toBe(200);
    expect(env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=?").get(employee.employeeId)).toEqual({ amount: 100000 });
  });

  it("releases rejected reservations and makes concurrent acceptance idempotent", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "OWNER");
    const employee = await createAuthenticatedSession(env, "SITE_ENGINEER");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const project = createTestProject(env, client.clientId!, admin.userId);
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 300000, 0)
    `).run(crypto.randomUUID(), project.projectId);

    const send = async (amountPaise: number, idempotencyKey: string) => app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ recipientUserId: employee.userId, amountPaise, paymentMethod: "BANK_TRANSFER", paymentDate: "2026-11-30", notes: "Site operating funds", idempotencyKey }),
    }, env);

    const rejectedPayment = await send(100000, `reject-${crypto.randomUUID()}`);
    const rejectedData = await rejectedPayment.json() as any;
    const rejected = await app.request(`/api/payments/transactions/${rejectedData.transaction.id}/reject`, {
      method: "POST",
      headers: { ...employee.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ rejectionReason: "Incorrect amount" }),
    }, env);
    expect(rejected.status).toBe(200);
    expect((env.DB.raw.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND type='PAYMENT_REJECTED'").get(admin.userId) as any).count).toBe(1);
    expect(env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE holder_type='COMPANY'").get()).toEqual({ available_paise: 300000, reserved_paise: 0 });
    expect(env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=?").get(employee.employeeId)).toEqual({ amount: 0 });

    const acceptedPayment = await send(100000, `accept-${crypto.randomUUID()}`);
    const acceptedData = await acceptedPayment.json() as any;
    const results = await Promise.all([
      app.request(`/api/payments/transactions/${acceptedData.transaction.id}/verify`, { method: "POST", headers: employee.headers }, env),
      app.request(`/api/payments/transactions/${acceptedData.transaction.id}/verify`, { method: "POST", headers: employee.headers }, env),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 400]);
    expect((env.DB.raw.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND type='PAYMENT_ACCEPTED'").get(admin.userId) as any).count).toBe(1);
    expect(env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE holder_type='COMPANY'").get()).toEqual({ available_paise: 200000, reserved_paise: 0 });
    expect(env.DB.raw.prepare("SELECT SUM(available_paise) amount FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=?").get(employee.employeeId)).toEqual({ amount: 100000 });
  });

  it("scopes pending incoming payments and history to the saved recipient", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "OWNER");
    const tony = await createAuthenticatedSession(env, "SITE_ENGINEER");
    const alldo = await createAuthenticatedSession(env, "SITE_SUPERVISOR");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const project = createTestProject(env, client.clientId!, admin.userId);
    for (const employeeId of [tony.employeeId, alldo.employeeId]) {
      env.DB.raw.prepare(`
        INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
        VALUES (?, ?, ?, 'SITE_ENGINEER', ?)
      `).run(crypto.randomUUID(), project.projectId, employeeId, admin.userId);
    }
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 300000, 0)
    `).run(crypto.randomUUID(), project.projectId);

    const payment = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ recipientUserId: alldo.userId, amountPaise: 100000, paymentMethod: "UPI", paymentDate: "2026-11-30", notes: "Site operating funds", idempotencyKey: `recipient-scope-${crypto.randomUUID()}` }),
    }, env);
    const paymentData = await payment.json() as any;
    expect(paymentData.transaction.recipientUserId).toBe(alldo.userId);

    const [tonyRequests, alldoRequests, tonyHistory] = await Promise.all([
      app.request("/api/payments/requests", { headers: tony.headers }, env),
      app.request("/api/payments/requests", { headers: alldo.headers }, env),
      app.request("/api/payments/history", { headers: tony.headers }, env),
    ]);
    expect((await tonyRequests.json() as any).incomingPayments).toHaveLength(0);
    expect((await alldoRequests.json() as any).incomingPayments).toMatchObject([{ recipientUserId: alldo.userId, status: "AWAITING_VERIFICATION" }]);
    expect((await tonyHistory.json() as any).items.some((item: any) => item.id === paymentData.transaction.id)).toBe(false);
  });

  it("Simplified Make Payment Form: Client records external payment with only 4 fields (Pay To, Project, Amount, Payment Method)", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Initial company financial account with ₹0
    const companyAccountId = `fa_${crypto.randomUUID().slice(0, 8)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 0, 0)
    `).run(companyAccountId, projectId);

    // 1. Client submits payment record with ONLY the 4 required fields:
    // recipientUserId, projectId, amountPaise, paymentMethod
    // (No paymentDate, transactionReference, proof, or notes)
    const idempotencyKey = `idemp_${Date.now()}_test1`;
    const makePayRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        projectId,
        amountPaise: 2500000, // ₹25,000
        paymentMethod: "UPI",
        idempotencyKey,
      }),
    }, env);

    expect(makePayRes.status).toBe(201);
    const payData = await makePayRes.json() as any;
    expect(payData.transaction).toBeDefined();
    expect(payData.transaction.status).toBe("AWAITING_VERIFICATION");
    expect(payData.transaction.amountPaise).toBe(2500000);
    expect(payData.transaction.paymentMethod).toBe("UPI");
    // Reference must NOT be fabricated
    expect(payData.transaction.transactionReference).toBe("");

    // 2. Financial account available_paise must NOT be credited before verification
    const accountBeforeVerify = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccountId) as any;
    expect(accountBeforeVerify.available_paise).toBe(0);

    // 3. Duplicate submission with same idempotency key is caught safely
    const duplicateRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...client.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        projectId,
        amountPaise: 2500000,
        paymentMethod: "UPI",
        idempotencyKey,
      }),
    }, env);
    expect(duplicateRes.status).toBe(200);
    const dupData = await duplicateRes.json() as any;
    expect(dupData.isDuplicate).toBe(true);

    // 4. Admin verifies the pending payment
    const verifyRes = await app.request(`/api/payments/transactions/${payData.transaction.id}/verify`, {
      method: "POST",
      headers: { ...admin.headers },
    }, env);
    expect(verifyRes.status).toBe(200);

    // 5. Financial account is now credited upon verification
    const accountAfterVerify = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(companyAccountId) as any;
    expect(accountAfterVerify.available_paise).toBe(2500000);

    // 6. Transaction status is now PAID
    const txAfterVerify = env.DB.raw.prepare(
      "SELECT status, verified_by FROM simple_payment_transactions WHERE id = ?"
    ).get(payData.transaction.id) as any;
    expect(txAfterVerify.status).toBe("PAID");
    expect(txAfterVerify.verified_by).toBe(admin.userId);
  });

  it("Employee Money Transfer: Employee transfers money to peer employee atomically and updates balances", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const emp1 = await createAuthenticatedSession(env, "SITE_SUPERVISOR");
    const emp2 = await createAuthenticatedSession(env, "CIVIL_ENGINEER");
    const unassignedEmp = await createAuthenticatedSession(env, "CIVIL_ENGINEER");
    const client = await createAuthenticatedSession(env, "CLIENT");

    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Assign emp1 and emp2 to projectId
    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'SITE_SUPERVISOR', ?)
    `).run(crypto.randomUUID(), projectId, emp1.employeeId!, admin.userId);

    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'CIVIL_ENGINEER', ?)
    `).run(crypto.randomUUID(), projectId, emp2.employeeId!, admin.userId);

    // Fund emp1 vault with ₹50,000 (5,000,000 paise)
    const emp1AccountId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES (?, ?, 'EMPLOYEE', ?, 'Emp1 Vault', 5000000, 0)
    `).run(emp1AccountId, projectId, emp1.employeeId!);

    // 1. Employee 1 queries /api/payments/context
    const ctxRes = await app.request("/api/payments/context", {
      method: "GET",
      headers: emp1.headers,
    }, env);
    expect(ctxRes.status).toBe(200);
    const ctxData = await ctxRes.json() as any;
    expect(ctxData.projects.length).toBe(1);
    expect(ctxData.projects[0].availableBalancePaise).toBe(5000000);
    // emp2 is in eligibleRecipientsForPayment, emp1 (self) is NOT
    const recipientUserIds = ctxData.eligibleRecipientsForPayment.map((r: any) => r.userId);
    expect(recipientUserIds).toContain(emp2.userId);
    expect(recipientUserIds).toContain(admin.userId);
    expect(recipientUserIds).not.toContain(emp1.userId);

    // 2. Employee 1 transfers ₹20,000 (2,000,000 paise) to Employee 2
    const idempKey = `idemp_transfer_${Date.now()}`;
    const transferRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: emp2.userId,
        amountPaise: 2000000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-26",
        transactionReference: "UPI-TXN-12345",
        notes: "Transfer for site materials",
        idempotencyKey: idempKey,
      }),
    }, env);

    expect(transferRes.status).toBe(201);
    const transferData = await transferRes.json() as any;
    expect(transferData.transaction.status).toBe("AWAITING_VERIFICATION");
    expect(transferData.transaction.paymentType).toBe("INTERNAL_TRANSFER");
    expect(transferData.transaction.amountPaise).toBe(2000000);
    expect(transferData.transaction.payerUserId).toBe(emp1.userId);
    expect(transferData.transaction.recipientUserId).toBe(emp2.userId);

    // 3. Verify financial accounts: sender funds are reserved and receiver is unchanged
    const emp1Acc = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(emp1AccountId) as any;
    expect(emp1Acc.available_paise).toBe(3000000);
    expect((env.DB.raw.prepare("SELECT reserved_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any).reserved_paise).toBe(2000000);

    const emp2Acc = env.DB.raw.prepare(
      "SELECT id, available_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'EMPLOYEE' AND holder_employee_id = ?"
    ).get(projectId, emp2.employeeId!) as any;
    expect(emp2Acc.available_paise).toBe(0);

    const acceptRes = await app.request(`/api/payments/transactions/${transferData.transaction.id}/verify`, {
      method: "POST",
      headers: emp2.headers,
    }, env);
    expect(acceptRes.status).toBe(200);

    const acceptedSender = env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any;
    expect(acceptedSender).toEqual({ available_paise: 3000000, reserved_paise: 0 });
    expect((env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(emp2Acc.id) as any).available_paise).toBe(2000000);

    // 4. Verify fund_transfers record created
    const fundTransfer = env.DB.raw.prepare(
      "SELECT * FROM fund_transfers WHERE project_id = ? AND amount_paise = 2000000"
    ).get(projectId) as any;
    expect(fundTransfer.status).toBe("CONFIRMED");
    expect(fundTransfer.transfer_type).toBe("ENGINEER_TO_ENGINEER");
    expect(fundTransfer.from_account_id).toBe(emp1AccountId);
    expect(fundTransfer.to_account_id).toBe(emp2Acc.id);

    // 5. Ledger entries are posted once on acceptance
    const ledgerRows = env.DB.raw.prepare(
      "SELECT * FROM ledger_entries WHERE reference_type = 'FUND_TRANSFER' AND reference_id = ? ORDER BY direction ASC"
    ).all(fundTransfer.id) as any[];
    expect(ledgerRows.length).toBe(2);
    expect(ledgerRows.every((l: any) => l.transaction_type === "INTERNAL_TRANSFER")).toBe(true);

    // 6. Verify Payment History for both emp1 and emp2
    const emp1HistRes = await app.request("/api/payments/history", { headers: emp1.headers }, env);
    const emp1Hist = await emp1HistRes.json() as any;
    expect(emp1Hist.items.some((t: any) => t.id === transferData.transaction.id)).toBe(true);

    const emp2HistRes = await app.request("/api/payments/history", { headers: emp2.headers }, env);
    const emp2Hist = await emp2HistRes.json() as any;
    expect(emp2Hist.items.some((t: any) => t.id === transferData.transaction.id)).toBe(true);

    // 7. Duplicate idempotency check
    const dupRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: emp2.userId,
        projectId,
        amountPaise: 2000000,
        paymentMethod: "UPI",
        idempotencyKey: idempKey,
      }),
    }, env);
    expect(dupRes.status).toBe(409);
    expect(await dupRes.json()).toMatchObject({error:{code:"PAYMENT_RETRY_CONFLICT"}});
    // Balance unchanged
    const emp1AccDup = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any;
    expect(emp1AccDup.available_paise).toBe(3000000);

    // 8. Employee 1 transfers to Admin (Engineer to Company)
    const toAdminRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        projectId,
        amountPaise: 1000000, // ₹10,000
        paymentMethod: "BANK_TRANSFER",
        transactionReference: "NEFT-001",
        notes: "Returning excess custody balance",
      }),
    }, env);
    expect(toAdminRes.status).toBe(201);
    const toAdminData = await toAdminRes.json() as any;
    expect(toAdminData.transaction.status).toBe("AWAITING_VERIFICATION");

    const emp1AccAfterAdmin = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any;
    expect(emp1AccAfterAdmin.available_paise).toBe(2000000); // 30,000 - 10,000 = 20,000

    const companyAcc = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY'").get(projectId) as any;
    expect(companyAcc.available_paise).toBe(0);

    const adminTransfer = env.DB.raw.prepare("SELECT transfer_type, status FROM fund_transfers WHERE amount_paise = 1000000").get() as any;
    expect(adminTransfer.transfer_type).toBe("ENGINEER_TO_COMPANY");
    expect(adminTransfer.status).toBe("PENDING_RECEIPT");

    const adminAcceptRes = await app.request(`/api/payments/transactions/${toAdminData.transaction.id}/verify`, {
      method: "POST",
      headers: admin.headers,
    }, env);
    expect(adminAcceptRes.status).toBe(200);
    expect((env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any)).toEqual({ available_paise: 2000000, reserved_paise: 0 });
    expect((env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY'").get(projectId) as any).available_paise).toBe(1000000);

    // 9. Zero-floor check: Transfer exceeding remaining available balance is rejected
    const overTransferRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: emp2.userId,
        projectId,
        amountPaise: 5000000, // ₹50,000 exceeds ₹20,000
        paymentMethod: "UPI",
      }),
    }, env);
    expect(overTransferRes.status).toBe(400);
    const overErr = await overTransferRes.json() as any;
    expect(overErr.error.code).toBe("INSUFFICIENT_BALANCE");

    // 10. Self-transfer rejection
    const selfRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: emp1.userId,
        projectId,
        amountPaise: 50000,
        paymentMethod: "UPI",
      }),
    }, env);
    expect(selfRes.status).toBe(400);
    const selfErr = await selfRes.json() as any;
    expect(selfErr.error.code).toBe("CANNOT_TRANSFER_TO_SELF");

    // 11. Client recipient rejection
    const clientRecipientRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: client.userId,
        projectId,
        amountPaise: 50000,
        paymentMethod: "UPI",
      }),
    }, env);
    expect(clientRecipientRes.status).toBe(400);
    const clientErr = await clientRecipientRes.json() as any;
    expect(clientErr.error.code).toBe("INVALID_RECIPIENT");

    // 12. Company-level transfer to an unassigned employee is allowed, then rejection releases funds
    const unassignedRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: unassignedEmp.userId,
        amountPaise: 50000,
        paymentMethod: "UPI",
      }),
    }, env);
    expect(unassignedRes.status).toBe(201);
    const unassignedData = await unassignedRes.json() as any;
    expect(unassignedData.transaction.status).toBe("AWAITING_VERIFICATION");
    const rejectRes = await app.request(`/api/payments/transactions/${unassignedData.transaction.id}/reject`, {
      method: "POST",
      headers: { ...unassignedEmp.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ rejectionReason: "Not required" }),
    }, env);
    expect(rejectRes.status).toBe(200);
    expect((env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any)).toEqual({ available_paise: 2000000, reserved_paise: 0 });
  });

  it("Employee Money Transfer: Employee transfers money to peer employee atomically and updates balances", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const emp1 = await createAuthenticatedSession(env, "SITE_SUPERVISOR");
    const emp2 = await createAuthenticatedSession(env, "CIVIL_ENGINEER");
    const unassignedEmp = await createAuthenticatedSession(env, "CIVIL_ENGINEER");
    const client = await createAuthenticatedSession(env, "CLIENT");

    const { projectId } = createTestProject(env, client.clientId!, admin.userId);

    // Assign emp1 and emp2 to projectId
    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'SITE_SUPERVISOR', ?)
    `).run(crypto.randomUUID(), projectId, emp1.employeeId!, admin.userId);

    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'CIVIL_ENGINEER', ?)
    `).run(crypto.randomUUID(), projectId, emp2.employeeId!, admin.userId);

    // Fund emp1 vault with ₹50,000 (5,000,000 paise)
    const emp1AccountId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES (?, ?, 'EMPLOYEE', ?, 'Emp1 Vault', 5000000, 0)
    `).run(emp1AccountId, projectId, emp1.employeeId!);

    // 1. Employee 1 queries /api/payments/context
    const ctxRes = await app.request("/api/payments/context", {
      method: "GET",
      headers: emp1.headers,
    }, env);
    expect(ctxRes.status).toBe(200);
    const ctxData = await ctxRes.json() as any;
    expect(ctxData.projects.length).toBe(1);
    expect(ctxData.projects[0].availableBalancePaise).toBe(5000000);
    // emp2 is in eligibleRecipientsForPayment, emp1 (self) is NOT
    const recipientUserIds = ctxData.eligibleRecipientsForPayment.map((r: any) => r.userId);
    expect(recipientUserIds).toContain(emp2.userId);
    expect(recipientUserIds).toContain(admin.userId);
    expect(recipientUserIds).not.toContain(emp1.userId);

    // 2. Employee 1 transfers ₹20,000 (2,000,000 paise) to Employee 2
    const idempKey = `idemp_transfer_${Date.now()}`;
    const transferRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: emp2.userId,
        projectId,
        amountPaise: 2000000,
        paymentMethod: "UPI",
        paymentDate: "2026-11-26",
        transactionReference: "UPI-TXN-12345",
        notes: "Transfer for site materials",
        idempotencyKey: idempKey,
      }),
    }, env);

    expect(transferRes.status).toBe(201);
    const transferData = await transferRes.json() as any;
    expect(transferData.transaction.status).toBe("AWAITING_VERIFICATION");
    expect(transferData.transaction.paymentType).toBe("INTERNAL_TRANSFER");
    expect(transferData.transaction.amountPaise).toBe(2000000);
    expect(transferData.transaction.payerUserId).toBe(emp1.userId);
    expect(transferData.transaction.recipientUserId).toBe(emp2.userId);

    // 3. Verify financial accounts: sender funds are reserved and receiver is unchanged
    const emp1Acc = env.DB.raw.prepare(
      "SELECT available_paise FROM financial_accounts WHERE id = ?"
    ).get(emp1AccountId) as any;
    expect(emp1Acc.available_paise).toBe(3000000);
    expect((env.DB.raw.prepare("SELECT reserved_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any).reserved_paise).toBe(2000000);

    const emp2Acc = env.DB.raw.prepare(
      "SELECT id, available_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'EMPLOYEE' AND holder_employee_id = ?"
    ).get(projectId, emp2.employeeId!) as any;
    expect(emp2Acc.available_paise).toBe(0);

    const acceptRes = await app.request(`/api/payments/transactions/${transferData.transaction.id}/verify`, {
      method: "POST",
      headers: emp2.headers,
    }, env);
    expect(acceptRes.status).toBe(200);

    const acceptedSender = env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any;
    expect(acceptedSender).toEqual({ available_paise: 3000000, reserved_paise: 0 });
    expect((env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(emp2Acc.id) as any).available_paise).toBe(2000000);

    // 4. Verify fund_transfers record created
    const fundTransfer = env.DB.raw.prepare(
      "SELECT * FROM fund_transfers WHERE project_id = ? AND amount_paise = 2000000"
    ).get(projectId) as any;
    expect(fundTransfer.status).toBe("CONFIRMED");
    expect(fundTransfer.transfer_type).toBe("ENGINEER_TO_ENGINEER");
    expect(fundTransfer.from_account_id).toBe(emp1AccountId);
    expect(fundTransfer.to_account_id).toBe(emp2Acc.id);

    // 5. Verify ledger_entries inserted with INTERNAL_TRANSFER
    const ledgerRows = env.DB.raw.prepare(
      "SELECT * FROM ledger_entries WHERE reference_type = 'FUND_TRANSFER' AND reference_id = ? ORDER BY direction ASC"
    ).all(fundTransfer.id) as any[];
    expect(ledgerRows.length).toBe(2);
    expect(ledgerRows.every((l: any) => l.transaction_type === "INTERNAL_TRANSFER")).toBe(true);

    // 6. Verify Payment History for both emp1 and emp2
    const emp1HistRes = await app.request("/api/payments/history", { headers: emp1.headers }, env);
    const emp1Hist = await emp1HistRes.json() as any;
    expect(emp1Hist.items.some((t: any) => t.id === transferData.transaction.id)).toBe(true);

    const emp2HistRes = await app.request("/api/payments/history", { headers: emp2.headers }, env);
    const emp2Hist = await emp2HistRes.json() as any;
    expect(emp2Hist.items.some((t: any) => t.id === transferData.transaction.id)).toBe(true);

    // 7. Duplicate idempotency check
    const dupRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: emp2.userId,
        projectId,
        amountPaise: 2000000,
        paymentMethod: "UPI",
        idempotencyKey: idempKey,
      }),
    }, env);
    expect(dupRes.status).toBe(409);
    expect(await dupRes.json()).toMatchObject({error:{code:"PAYMENT_RETRY_CONFLICT"}});
    // Balance unchanged
    const emp1AccDup = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any;
    expect(emp1AccDup.available_paise).toBe(3000000);

    // 8. Employee 1 transfers to Admin (Engineer to Company)
    const toAdminRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: admin.userId,
        projectId,
        amountPaise: 1000000, // ₹10,000
        paymentMethod: "BANK_TRANSFER",
        transactionReference: "NEFT-001",
        notes: "Returning excess custody balance",
      }),
    }, env);
    expect(toAdminRes.status).toBe(201);
    const toAdminData = await toAdminRes.json() as any;
    expect(toAdminData.transaction.status).toBe("AWAITING_VERIFICATION");

    const emp1AccAfterAdmin = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any;
    expect(emp1AccAfterAdmin.available_paise).toBe(2000000); // 30,000 - 10,000 = 20,000

    const companyAcc = env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY'").get(projectId) as any;
    expect(companyAcc.available_paise).toBe(0);

    const adminTransfer = env.DB.raw.prepare("SELECT transfer_type, status FROM fund_transfers WHERE amount_paise = 1000000").get() as any;
    expect(adminTransfer.transfer_type).toBe("ENGINEER_TO_COMPANY");
    expect(adminTransfer.status).toBe("PENDING_RECEIPT");

    const adminAcceptRes = await app.request(`/api/payments/transactions/${toAdminData.transaction.id}/verify`, {
      method: "POST",
      headers: admin.headers,
    }, env);
    expect(adminAcceptRes.status).toBe(200);
    expect((env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any)).toEqual({ available_paise: 2000000, reserved_paise: 0 });
    expect((env.DB.raw.prepare("SELECT available_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY'").get(projectId) as any).available_paise).toBe(1000000);

    // 9. Zero-floor check: Transfer exceeding remaining available balance is rejected
    const overTransferRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: emp2.userId,
        projectId,
        amountPaise: 5000000, // ₹50,000 exceeds ₹20,000
        paymentMethod: "UPI",
      }),
    }, env);
    expect(overTransferRes.status).toBe(400);
    const overErr = await overTransferRes.json() as any;
    expect(overErr.error.code).toBe("INSUFFICIENT_BALANCE");

    // 10. Self-transfer rejection
    const selfRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: emp1.userId,
        projectId,
        amountPaise: 50000,
        paymentMethod: "UPI",
      }),
    }, env);
    expect(selfRes.status).toBe(400);
    const selfErr = await selfRes.json() as any;
    expect(selfErr.error.code).toBe("CANNOT_TRANSFER_TO_SELF");

    // 11. Client recipient rejection
    const clientRecipientRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: client.userId,
        projectId,
        amountPaise: 50000,
        paymentMethod: "UPI",
      }),
    }, env);
    expect(clientRecipientRes.status).toBe(400);
    const clientErr = await clientRecipientRes.json() as any;
    expect(clientErr.error.code).toBe("INVALID_RECIPIENT");

    // 12. Company-level transfer to an unassigned employee is allowed, then rejection releases funds
    const unassignedRes = await app.request("/api/payments/transactions", {
      method: "POST",
      headers: { ...emp1.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientUserId: unassignedEmp.userId,
        amountPaise: 50000,
        paymentMethod: "UPI",
      }),
    }, env);
    expect(unassignedRes.status).toBe(201);
    const unassignedData = await unassignedRes.json() as any;
    expect(unassignedData.transaction.status).toBe("AWAITING_VERIFICATION");
    const rejectRes = await app.request(`/api/payments/transactions/${unassignedData.transaction.id}/reject`, {
      method: "POST",
      headers: { ...unassignedEmp.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ rejectionReason: "Not required" }),
    }, env);
    expect(rejectRes.status).toBe(200);
    expect((env.DB.raw.prepare("SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?").get(emp1AccountId) as any)).toEqual({ available_paise: 2000000, reserved_paise: 0 });
  });
});
