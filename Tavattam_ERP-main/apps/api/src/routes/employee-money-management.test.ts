import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import {
  createAuthenticatedSession,
  createMockD1,
} from "./money-management.test";

function createEmployeeMoneyTestEnv() {
  const mockDb = createMockD1();
  for (const file of [
    "0025_employee_fund_request_description.sql",
    "0026_employee_fund_request_phase2.sql",
    "0027_employee_purchase_items.sql",
    "0034_expense_type_and_payment_type.sql",
    "0058_nullable_ledger_project_scope.sql",
  ]) {
    const sql = readFileSync(
      resolve(process.cwd(), `packages/database/migrations/${file}`),
      "utf8",
    );
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) mockDb.raw.exec(trimmed);
    }
  }
  const r2Store = new Map<string, { body: ArrayBuffer; contentType: string }>();
  const mockDocuments = {
    async put(key: string, value: ArrayBuffer, opts?: any) {
      r2Store.set(key, {
        body: value,
        contentType: opts?.httpMetadata?.contentType || "application/octet-stream",
      });
    },
    async get(key: string) {
      const item = r2Store.get(key);
      if (!item) return null;
      return {
        body: item.body,
        httpMetadata: { contentType: item.contentType },
      };
    },
    async delete(key: string) {
      r2Store.delete(key);
    },
  };
  return {
    DB: mockDb as any,
    DOCUMENTS: mockDocuments as any,
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
  };
}

describe("Employee Money Management API", () => {
  it("allows an employee to submit a request for an assigned project, view their own requests and balance, and prevents access to other employees' requests", async () => {
    const env = createEmployeeMoneyTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const emp1 = await createAuthenticatedSession(env, "EMPLOYEE", {
      displayName: "Employee One",
    });
    const emp2 = await createAuthenticatedSession(env, "SITE_SUPERVISOR", {
      displayName: "Employee Two",
    });
    const client = await createAuthenticatedSession(env, "CLIENT");

    const proj1Id = crypto.randomUUID();
    const proj2Id = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
         VALUES (?, 'PRJ-E1', 'Assigned Project', 'Residential', 'Site A', 100000000, 'IN_PROGRESS', ?)`,
      )
      .run(proj1Id, admin.userId);
    env.DB.raw
      .prepare(
        `INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
         VALUES (?, 'PRJ-E2', 'Unassigned Project', 'Commercial', 'Site B', 100000000, 'IN_PROGRESS', ?)`,
      )
      .run(proj2Id, admin.userId);

    // Assign emp1 to proj1 only; assign emp2 to proj2 only
    env.DB.raw
      .prepare(
        `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
         VALUES (?, ?, ?, 'EMPLOYEE', ?)`,
      )
      .run(crypto.randomUUID(), proj1Id, emp1.employeeId, admin.userId);
    env.DB.raw
      .prepare(
        `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
         VALUES (?, ?, ?, 'SITE_SUPERVISOR', ?)`,
      )
      .run(crypto.randomUUID(), proj2Id, emp2.employeeId, admin.userId);

    // Seed company account on proj1 with ₹2,00,000 (20,000,000 paise)
    const companyAccId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
         VALUES (?, ?, 'COMPANY', 'Company Account', 20000000, 0)`,
      )
      .run(companyAccId, proj1Id);

    // Seed emp1 custody account on proj1 with ₹15,000 (1,500,000 paise)
    const emp1AccId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
         VALUES (?, ?, 'EMPLOYEE', ?, 'Emp1 Custody', 1500000, 0)`,
      )
      .run(emp1AccId, proj1Id, emp1.employeeId);

    // CLIENT is blocked (403)
    const clientRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: client.headers },
      env,
    );
    expect(clientRes.status).toBe(403);

    // emp1 cannot submit for unassigned proj2 (403)
    const unassignedRes = await app.request(
      "/api/employee-money-management/requests",
      {
        method: "POST",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: proj2Id,
          requestedAmountPaise: 500000,
          purpose: "Unauthorized project test",
        }),
      },
      env,
    );
    expect(unassignedRes.status).toBe(403);

    // emp1 submits for assigned proj1 (even if they try to pass emp2's employeeId, it must bind to emp1)
    const createRes = await app.request(
      "/api/employee-money-management/requests",
      {
        method: "POST",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: proj1Id,
          employeeId: emp2.employeeId,
          requestedAmountPaise: 500000,
          purpose: "Site materials",
          description: "Cement bags and sand delivery",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json<any>();
    expect(created.status).toBe("PENDING");

    // Verify in DB that requester_employee_id is emp1.employeeId, NOT emp2.employeeId
    const dbRow = env.DB.raw
      .prepare(
        "SELECT requester_employee_id, description, status FROM employee_fund_requests WHERE id = ?",
      )
      .get(created.id) as any;
    expect(dbRow.requester_employee_id).toBe(emp1.employeeId);
    expect(dbRow.description).toBe("Cement bags and sand delivery");
    expect(dbRow.status).toBe("PENDING");

    // Verify emp1's balance is unchanged after submission
    const emp1AccAfterSubmit = env.DB.raw
      .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
      .get(emp1AccId) as any;
    expect(emp1AccAfterSubmit.available_paise).toBe(1500000);

    // emp1 workspace shows only proj1, ₹15,000 balance, and their 1 request
    const emp1WsRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: emp1.headers },
      env,
    );
    expect(emp1WsRes.status).toBe(200);
    const emp1Ws = await emp1WsRes.json<any>();
    expect(emp1Ws.isAdmin).toBe(false);
    expect(emp1Ws.assignedProjects).toHaveLength(1);
    expect(emp1Ws.assignedProjects[0].id).toBe(proj1Id);
    expect(emp1Ws.balances.totalAvailablePaise).toBe(1500000);
    expect(emp1Ws.requests).toHaveLength(1);
    expect(emp1Ws.requests[0].id).toBe(created.id);
    expect(emp1Ws.requests[0].description).toBe(
      "Cement bags and sand delivery",
    );

    // emp2 workspace shows 0 requests (cannot see emp1's request)
    const emp2WsRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: emp2.headers },
      env,
    );
    expect(emp2WsRes.status).toBe(200);
    const emp2Ws = await emp2WsRes.json<any>();
    expect(emp2Ws.requests).toHaveLength(0);

    // emp2 cannot fetch emp1's request by ID (403)
    const emp2ByIdRes = await app.request(
      `/api/employee-money-management/requests/${created.id}`,
      { headers: emp2.headers },
      env,
    );
    expect(emp2ByIdRes.status).toBe(403);

    // emp1 cannot approve their own request (403)
    const emp1ReviewRes = await app.request(
      `/api/employee-money-management/requests/${created.id}/review`,
      {
        method: "POST",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "APPROVE" }),
      },
      env,
    );
    expect(emp1ReviewRes.status).toBe(403);

    // Admin can view submitted request in workspace
    const adminWsRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: admin.headers },
      env,
    );
    expect(adminWsRes.status).toBe(200);
    const adminWs = await adminWsRes.json<any>();
    expect(adminWs.isAdmin).toBe(true);
    expect(adminWs.requests.some((r: any) => r.id === created.id)).toBe(true);

    // Admin approves request for ₹5,000 (500,000 paise)
    const adminApproveRes = await app.request(
      `/api/employee-money-management/requests/${created.id}/review`,
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          approvedAmountPaise: 500000,
        }),
      },
      env,
    );
    expect(adminApproveRes.status).toBe(200);
    const approveData = await adminApproveRes.json<any>();
    expect(approveData.status).toBe("APPROVED");

    // Financial safety: employee's custody balance MUST remain ₹15,000 (1,500,000 paise)
    // until an explicit confirmed transfer happens!
    const emp1AccAfterApprove = env.DB.raw
      .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
      .get(emp1AccId) as any;
    expect(emp1AccAfterApprove.available_paise).toBe(1500000);

    // Company account has ₹5,000 reserved
    const compAccAfterApprove = env.DB.raw
      .prepare(
        "SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?",
      )
      .get(companyAccId) as any;
    expect(compAccAfterApprove.available_paise).toBe(19500000);
    expect(compAccAfterApprove.reserved_paise).toBe(500000);
  });

  it("allows admin to reject a request with a reason and reflects REJECTED status to the employee", async () => {
    const env = createEmployeeMoneyTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const emp = await createAuthenticatedSession(env, "EMPLOYEE");

    const projId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
         VALUES (?, 'PRJ-REJ', 'Rejection Test Project', 'Residential', 'Site R', 100000000, 'IN_PROGRESS', ?)`,
      )
      .run(projId, admin.userId);
    env.DB.raw
      .prepare(
        `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
         VALUES (?, ?, ?, 'EMPLOYEE', ?)`,
      )
      .run(crypto.randomUUID(), projId, emp.employeeId, admin.userId);

    const createRes = await app.request(
      "/api/employee-money-management/requests",
      {
        method: "POST",
        headers: { ...emp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: projId,
          requestedAmountPaise: 250000,
          purpose: "Travel reimbursement advance",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json<any>();

    const rejectRes = await app.request(
      `/api/employee-money-management/requests/${created.id}/review`,
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "REJECT",
          reason: "Exceeds travel budget",
        }),
      },
      env,
    );
    expect(rejectRes.status).toBe(200);

    const listRes = await app.request(
      "/api/employee-money-management/requests?status=REJECTED",
      { headers: emp.headers },
      env,
    );
    expect(listRes.status).toBe(200);
    const listData = await listRes.json<any>();
    expect(listData.items).toHaveLength(1);
    expect(listData.items[0].status).toBe("REJECTED");
    expect(listData.items[0].rejectionReason).toBe("Exceeds travel budget");
  });

  it("supports Phase 2 amount modification with required reason, atomic disbursement, idempotency, balance updates, notifications, and Money Management reconciliation", async () => {
    const env = createEmployeeMoneyTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN", {
      displayName: "Finance Admin",
    });
    const emp = await createAuthenticatedSession(env, "EMPLOYEE", {
      displayName: "Site Engineer A",
    });
    const client = await createAuthenticatedSession(env, "CLIENT");

    const projId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
         VALUES (?, 'PRJ-P2', 'Phase 2 Tower', 'Commercial', 'Site P2', 500000000, 'IN_PROGRESS', ?)`,
      )
      .run(projId, admin.userId);
    env.DB.raw
      .prepare(
        `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
         VALUES (?, ?, ?, 'EMPLOYEE', ?)`,
      )
      .run(crypto.randomUUID(), projId, emp.employeeId, admin.userId);

    // Company account starts with ₹1,00,000 (10,000,000 paise)
    const compAccId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
         VALUES (?, ?, 'COMPANY', 'Phase 2 Company Account', 10000000, 0)`,
      )
      .run(compAccId, projId);

    // CLIENT cannot access /my-balance
    const clientBalRes = await app.request(
      "/api/employee-money-management/my-balance",
      { headers: client.headers },
      env,
    );
    expect(clientBalRes.status).toBe(403);

    // Initial employee balance is ₹0
    const initBalRes = await app.request(
      "/api/employee-money-management/my-balance",
      { headers: emp.headers },
      env,
    );
    expect(initBalRes.status).toBe(200);
    expect((await initBalRes.json<any>()).totalAvailablePaise).toBe(0);

    // 1. Employee requests ₹20,000 (2,000,000 paise)
    const createRes = await app.request(
      "/api/employee-money-management/requests",
      {
        method: "POST",
        headers: { ...emp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: projId,
          requestedAmountPaise: 2000000,
          purpose: "Steel & Cement",
          description: "Foundation batch",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json<any>();

    // Admin received notification with employee, project, amount, and reference
    const adminNotifs = env.DB.raw
      .prepare(
        "SELECT type, title, message FROM notifications WHERE user_id = ? AND type = 'FUND_REQUEST_SUBMITTED'",
      )
      .all(admin.userId) as any[];
    expect(adminNotifs).toHaveLength(1);
    expect(adminNotifs[0].message).toContain("Site Engineer A");
    expect(adminNotifs[0].message).toContain("Phase 2 Tower");
    expect(adminNotifs[0].message).toContain("20,000");

    // 2. Modifying approved amount without reason is rejected (422)
    const noReasonRes = await app.request(
      `/api/employee-money-management/requests/${created.id}/review`,
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          approvedAmountPaise: 1500000,
          reason: "",
        }),
      },
      env,
    );
    expect(noReasonRes.status).toBe(422);

    // 3. Admin approves ₹15,000 (1,500,000 paise) with reason
    const approveRes = await app.request(
      `/api/employee-money-management/requests/${created.id}/review`,
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          approvedAmountPaise: 1500000,
          reason: "₹15,000 sufficient for current materials.",
        }),
      },
      env,
    );
    expect(approveRes.status).toBe(200);

    // 4. Original requested amount remains ₹20,000; approved is ₹15,000
    const reqAfterApprove = env.DB.raw
      .prepare(
        "SELECT requested_amount_paise, approved_amount_paise, approval_reason, status FROM employee_fund_requests WHERE id = ?",
      )
      .get(created.id) as any;
    expect(reqAfterApprove.requested_amount_paise).toBe(2000000);
    expect(reqAfterApprove.approved_amount_paise).toBe(1500000);
    expect(reqAfterApprove.approval_reason).toBe(
      "₹15,000 sufficient for current materials.",
    );
    expect(reqAfterApprove.status).toBe("APPROVED");

    // 5. Employee balance remains ₹0 before disbursement
    const balBeforeDisburse = await app.request(
      "/api/employee-money-management/my-balance",
      { headers: emp.headers },
      env,
    );
    expect((await balBeforeDisburse.json<any>()).totalAvailablePaise).toBe(0);

    // Company account has ₹85,000 available and ₹15,000 reserved
    const compAfterApprove = env.DB.raw
      .prepare(
        "SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?",
      )
      .get(compAccId) as any;
    expect(compAfterApprove.available_paise).toBe(8500000);
    expect(compAfterApprove.reserved_paise).toBe(1500000);

    // Employee received approval notification showing requested & approved amounts
    const empApproveNotif = env.DB.raw
      .prepare(
        "SELECT message FROM notifications WHERE user_id = ? AND type = 'FUND_REQUEST_APPROVED'",
      )
      .get(emp.userId) as any;
    expect(empApproveNotif.message).toContain("20,000");
    expect(empApproveNotif.message).toContain("15,000");

    // Employee cannot disburse their own request (403)
    const empDisburseAttempt = await app.request(
      `/api/employee-money-management/requests/${created.id}/disburse`,
      {
        method: "POST",
        headers: { ...emp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ paymentMode: "BANK_TRANSFER" }),
      },
      env,
    );
    expect(empDisburseAttempt.status).toBe(403);

    // 6. Admin confirms disbursement of ₹15,000
    const idemKey = crypto.randomUUID();
    const disburseRes = await app.request(
      `/api/employee-money-management/requests/${created.id}/disburse`,
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          transferDate: "2026-11-12",
          paymentMode: "BANK_TRANSFER",
          reference: "UTR-15000-01",
          notes: "Disbursed for Phase 2 Tower",
          idempotencyKey: idemKey,
        }),
      },
      env,
    );
    expect(disburseRes.status).toBe(200);
    const disburseData = await disburseRes.json<any>();
    expect(disburseData.status).toBe("DISBURSED");
    expect(disburseData.disbursedAmountPaise).toBe(1500000);

    // 7. Employee balance near bell (/my-balance) increases by ₹15,000
    const balAfterDisburse = await app.request(
      "/api/employee-money-management/my-balance",
      { headers: emp.headers },
      env,
    );
    expect((await balAfterDisburse.json<any>()).totalAvailablePaise).toBe(
      1500000,
    );

    // 8. Company funds decreased exactly once (available = ₹85,000, reserved = ₹0)
    const compAfterDisburse = env.DB.raw
      .prepare(
        "SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?",
      )
      .get(compAccId) as any;
    expect(compAfterDisburse.available_paise).toBe(8500000);
    expect(compAfterDisburse.reserved_paise).toBe(0);

    // 9. Repeated disbursement attempts do NOT duplicate transfers
    const retrySameKey = await app.request(
      `/api/employee-money-management/requests/${created.id}/disburse`,
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          transferDate: "2026-11-12",
          paymentMode: "BANK_TRANSFER",
          reference: "UTR-15000-01",
          notes: "Disbursed for Phase 2 Tower",
          idempotencyKey: idemKey,
        }),
      },
      env,
    );
    expect(retrySameKey.status).toBe(200);
    expect((await retrySameKey.json<any>()).idempotent).toBe(true);

    const changedRetry = await app.request(`/api/employee-money-management/requests/${created.id}/disburse`, {
      method:"POST",headers:{...admin.headers,"Content-Type":"application/json"},
      body:JSON.stringify({paymentMode:"UPI",idempotencyKey:idemKey}),
    },env);
    expect(changedRetry.status).toBe(409);

    const retryNewKey = await app.request(
      `/api/employee-money-management/requests/${created.id}/disburse`,
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentMode: "BANK_TRANSFER",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(retryNewKey.status).toBe(409);

    const transfersCount = env.DB.raw
      .prepare("SELECT COUNT(*) AS c FROM fund_transfers WHERE project_id = ?")
      .get(projId) as any;
    expect(transfersCount.c).toBe(1);

    // 10. Employee received disbursement notification
    const empDisbNotif = env.DB.raw
      .prepare(
        "SELECT message FROM notifications WHERE user_id = ? AND type = 'FUND_REQUEST_DISBURSED'",
      )
      .get(emp.userId) as any;
    expect(empDisbNotif.message).toContain("15,000");

    // 11. Money Management reporting reconciles consistently
    const mmDetailRes = await app.request(
      `/api/money-management/projects/${projId}`,
      { headers: admin.headers },
      env,
    );
    expect(mmDetailRes.status).toBe(200);
    const mmDetail = await mmDetailRes.json<any>();
    expect(mmDetail.employeeAllocations.totalAllocatedPaise).toBe(1500000);
    expect(mmDetail.employeeAllocations.totalCustodyBalancePaise).toBe(1500000);
    expect(mmDetail.availableFunds.companyAccountAvailablePaise).toBe(8500000);
    expect(mmDetail.availableFunds.companyAccountReservedPaise).toBe(0);
  });

  it("supports Phase 3 vendor material purchases, receipt upload/auth, balance deduction, concurrency, idempotency, fund returns, and ledger reconciliation", async () => {
    const env = createEmployeeMoneyTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN", {
      displayName: "Admin Phase 3",
    });
    const emp1 = await createAuthenticatedSession(env, "EMPLOYEE", {
      displayName: "Emp Phase 3",
    });
    const emp2 = await createAuthenticatedSession(env, "EMPLOYEE", {
      displayName: "Other Emp",
    });

    const projAId = crypto.randomUUID();
    const projBId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
         VALUES (?, 'PRJ-A', 'Project Alpha', 'Residential', 'Site A', 500000000, 'IN_PROGRESS', ?)`,
      )
      .run(projAId, admin.userId);
    env.DB.raw
      .prepare(
        `INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
         VALUES (?, 'PRJ-B', 'Project Beta', 'Residential', 'Site B', 500000000, 'IN_PROGRESS', ?)`,
      )
      .run(projBId, admin.userId);

    for (const pid of [projAId, projBId]) {
      env.DB.raw
        .prepare(
          `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
           VALUES (?, ?, ?, 'EMPLOYEE', ?)`,
        )
        .run(crypto.randomUUID(), pid, emp1.employeeId, admin.userId);
    }

    // Company account on Project A: ₹1,00,000 (10,000,000 paise)
    const compAccAId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
         VALUES (?, ?, 'COMPANY', 'Company Alpha', 10000000, 0)`,
      )
      .run(compAccAId, projAId);

    // Employee custody account on Project A: ₹15,000 (1,500,000 paise)
    // Employee custody account on Project B: ₹2,000 (200,000 paise)
    const empAccAId = crypto.randomUUID();
    const empAccBId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
         VALUES (?, ?, 'EMPLOYEE', ?, 'Emp1 Alpha Custody', 1500000, 0)`,
      )
      .run(empAccAId, projAId, emp1.employeeId);
    env.DB.raw
      .prepare(
        `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
         VALUES (?, ?, 'EMPLOYEE', ?, 'Emp1 Beta Custody', 200000, 0)`,
      )
      .run(empAccBId, projBId, emp1.employeeId);

    // Seed confirmed transfer-in record of ₹15,000 for unified transaction history reconciliation
    env.DB.raw
      .prepare(
        `INSERT INTO fund_transfers (id, project_id, from_account_id, to_account_id, amount_paise, transfer_date, payment_mode, reference, notes, status, transfer_type, initiated_by, decided_by, idempotency_key)
         VALUES (?, ?, ?, ?, 1500000, '2026-11-10', 'BANK_TRANSFER', 'TRF-INIT-15K', 'Initial allocation', 'CONFIRMED', 'COMPANY_TO_ENGINEER', ?, ?, ?)`,
      )
      .run(crypto.randomUUID(), projAId, compAccAId, empAccAId, admin.userId, admin.userId, crypto.randomUUID());

    // Create Vendor
    const vendorId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO vendors (id, name, vendor_type, is_active, created_by)
         VALUES (?, 'Sri Cement Traders', 'MATERIAL', 1, ?)`,
      )
      .run(vendorId, admin.userId);

    // 1. Record ₹6,000 (600,000 paise) material purchase with receipt upload
    const purIdem1 = crypto.randomUUID();
    const form = new FormData();
    form.append(
      "payload",
      JSON.stringify({
        projectId: projAId,
        vendorId,
        purchaseDate: "2026-11-12",
        notes: "Foundation cement",
        items: [
          {
            materialName: "OPC 53 Cement",
            quantity: 12,
            unit: "Bags",
            unitPricePaise: 50000,
          },
        ],
        idempotencyKey: purIdem1,
      }),
    );
    form.append(
      "receipt",
      new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (c) => c.charCodeAt(0))], "cement-bill.png", {
        type: "image/png",
      }),
    );

    const purRes = await app.request(
      "/api/employee-money-management/purchases",
      {
        method: "POST",
        headers: emp1.headers,
        body: form,
      },
      env,
    );
    expect(purRes.status).toBe(201);
    const purData = await purRes.json<any>();
    expect(purData.totalAmountPaise).toBe(600000);

    const purchasesResponse = await app.request(
      "/api/employee-money-management/workspace?purchasesOnly=true",
      { headers: emp1.headers },
      env,
    );
    expect(purchasesResponse.status).toBe(200);
    const purchaseWorkspace = await purchasesResponse.json<any>();
    expect(purchaseWorkspace.purchases).toEqual([expect.objectContaining({
      id: purData.id,
      totalAmountPaise: 600000,
      amountPaidPaise: 600000,
      outstandingPaise: 0,
      paymentMethods: ["CASH"],
      receiptFileName: "cement-bill.png",
      items: [expect.objectContaining({ materialName: "OPC 53 Cement", quantity: 12 })],
    })]);

    const paidPurchaseEdit = await app.request(
      `/api/employee-money-management/expenses/${purData.id}`,
      {
        method: "PATCH",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ notes: "Edit after payment" }),
      },
      env,
    );
    expect(paidPurchaseEdit.status).toBe(409);
    expect(await paidPurchaseEdit.json()).toMatchObject({ error: { code: "PURCHASE_PAYMENT_LOCKED" } });

    // Employee balance on Project A becomes ₹9,000 (900,000 paise)
    const accAAfterPur = env.DB.raw
      .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
      .get(empAccAId) as any;
    expect(accAAfterPur.available_paise).toBe(900000);

    // Company account is NOT deducted again
    const compAfterPur = env.DB.raw
      .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
      .get(compAccAId) as any;
    expect(compAfterPur.available_paise).toBe(10000000);

    // Project expense reporting & Money Management employees report reflect ₹6,000 spent
    const mmEmpRes = await app.request(
      `/api/money-management/projects/${projAId}/employees`,
      { headers: admin.headers },
      env,
    );
    expect(mmEmpRes.status).toBe(200);
    const mmEmpData = await mmEmpRes.json<any>();
    const emp1Util = mmEmpData.items.find(
      (i: any) => i.employeeId === emp1.employeeId,
    );
    expect(emp1Util.totalActualSpendingPaise).toBe(600000);
    expect(emp1Util.currentCustodyBalancePaise).toBe(900000);

    // Receipt access: emp1 & admin allowed; emp2 forbidden (403)
    const recEmp1 = await app.request(
      `/api/employee-money-management/purchases/${purData.id}/receipt`,
      { headers: emp1.headers },
      env,
    );
    expect(recEmp1.status).toBe(200);
    const recEmp2 = await app.request(
      `/api/employee-money-management/purchases/${purData.id}/receipt`,
      { headers: emp2.headers },
      env,
    );
    expect(recEmp2.status).toBe(403);

    // Repeated purchase submission with same idempotencyKey does NOT duplicate
    const retryPurRes = await app.request(
      "/api/employee-money-management/purchases",
      {
        method: "POST",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: projAId,
          vendorId,
          purchaseDate: "2026-11-12",
          items: [
            {
              materialName: "OPC 53 Cement",
              quantity: 12,
              unit: "Bags",
              unitPricePaise: 50000,
            },
          ],
          idempotencyKey: purIdem1,
        }),
      },
      env,
    );
    expect(retryPurRes.status).toBe(201);
    expect((await retryPurRes.json<any>()).idempotent).toBe(true);
    expect(
      (
        env.DB.raw
          .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
          .get(empAccAId) as any
      ).available_paise,
    ).toBe(900000);

    // Cannot spend ₹10,000 when only ₹9,000 remains (409)
    const overspendRes = await app.request(
      "/api/employee-money-management/purchases",
      {
        method: "POST",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: projAId,
          vendorId,
          purchaseDate: "2026-11-12",
          items: [
            {
              materialName: "Steel",
              quantity: 1,
              unit: "Ton",
              unitPricePaise: 1000000,
            },
          ],
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(overspendRes.status).toBe(409);

    // Cannot use Project A's funds to pay for Project B (Project B only has ₹2,000)
    const crossProjRes = await app.request(
      "/api/employee-money-management/purchases",
      {
        method: "POST",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: projBId,
          vendorId,
          purchaseDate: "2026-11-12",
          items: [
            {
              materialName: "Bricks",
              quantity: 1000,
              unit: "Nos",
              unitPricePaise: 500,
            },
          ],
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(crossProjRes.status).toBe(409);

    // 2. Employee submits ₹4,000 (400,000 paise) fund return on Project A
    const retIdem = crypto.randomUUID();
    const retRes = await app.request(
      "/api/employee-money-management/returns",
      {
        method: "POST",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: projAId,
          amountPaise: 400000,
          transferDate: "2026-11-12",
          paymentMode: "UPI",
          reference: "UPI-RET-4000",
          notes: "Returning surplus",
          idempotencyKey: retIdem,
        }),
      },
      env,
    );
    expect(retRes.status).toBe(201);
    const retData = await retRes.json<any>();
    expect(retData.status).toBe("PENDING_RECEIPT");

    // Pending return reserves ₹4,000 so available is ₹5,000 -> cannot spend ₹6,000
    const spendPendingRes = await app.request(
      "/api/employee-money-management/purchases",
      {
        method: "POST",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: projAId,
          vendorId,
          purchaseDate: "2026-11-12",
          items: [
            {
              materialName: "Sand",
              quantity: 1,
              unit: "Ton",
              unitPricePaise: 600000,
            },
          ],
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(spendPendingRes.status).toBe(409);

    // Employee cannot confirm their own return (403)
    const empConfirmAttempt = await app.request(
      `/api/employee-money-management/returns/${retData.id}/review`,
      {
        method: "POST",
        headers: { ...emp1.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "CONFIRM" }),
      },
      env,
    );
    expect(empConfirmAttempt.status).toBe(403);

    // Admin confirms receiving ₹4,000
    const confirmIdem = crypto.randomUUID();
    const confirmRetRes = await app.request(
      `/api/employee-money-management/returns/${retData.id}/review`,
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "CONFIRM",
          reason: "Received in company bank",
          idempotencyKey: confirmIdem,
        }),
      },
      env,
    );
    expect(confirmRetRes.status).toBe(200);
    expect((await confirmRetRes.json<any>()).status).toBe("CONFIRMED");

    // Employee Project A balance is ₹5,000 (500,000 paise); reserved is 0
    const accAAfterRet = env.DB.raw
      .prepare(
        "SELECT available_paise, reserved_paise FROM financial_accounts WHERE id = ?",
      )
      .get(empAccAId) as any;
    expect(accAAfterRet.available_paise).toBe(500000);
    expect(accAAfterRet.reserved_paise).toBe(0);

    // Company Project A balance increases by ₹4,000 -> ₹1,04,000 (10,400,000 paise)
    const compAfterRet = env.DB.raw
      .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
      .get(compAccAId) as any;
    expect(compAfterRet.available_paise).toBe(10400000);

    // Duplicate return confirmation does NOT credit twice
    const dupConfirmSameKey = await app.request(
      `/api/employee-money-management/returns/${retData.id}/review`,
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "CONFIRM",
          idempotencyKey: confirmIdem,
        }),
      },
      env,
    );
    expect(dupConfirmSameKey.status).toBe(200);
    expect((await dupConfirmSameKey.json<any>()).idempotent).toBe(true);
    expect(
      (
        env.DB.raw
          .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
          .get(compAccAId) as any
      ).available_paise,
    ).toBe(10400000);

    // Concurrent purchases on remaining ₹5,000 (two ₹3,000 purchases -> only one succeeds, balance ₹2,000)
    const [c1, c2] = await Promise.all([
      app.request(
        "/api/employee-money-management/purchases",
        {
          method: "POST",
          headers: { ...emp1.headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: projAId,
            vendorId,
            purchaseDate: "2026-11-12",
            items: [
              {
                materialName: "Aggregate 1",
                quantity: 1,
                unit: "Ton",
                unitPricePaise: 300000,
              },
            ],
            idempotencyKey: crypto.randomUUID(),
          }),
        },
        env,
      ),
      app.request(
        "/api/employee-money-management/purchases",
        {
          method: "POST",
          headers: { ...emp1.headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: projAId,
            vendorId,
            purchaseDate: "2026-11-12",
            items: [
              {
                materialName: "Aggregate 2",
                quantity: 1,
                unit: "Ton",
                unitPricePaise: 300000,
              },
            ],
            idempotencyKey: crypto.randomUUID(),
          }),
        },
        env,
      ),
    ]);
    const statuses = [c1.status, c2.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(
      (
        env.DB.raw
          .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
          .get(empAccAId) as any
      ).available_paise,
    ).toBe(200000);

    // emp2 cannot view emp1's purchases, returns, or transactions in workspace
    const emp2WsRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: emp2.headers },
      env,
    );
    expect(emp2WsRes.status).toBe(200);
    const emp2Ws = await emp2WsRes.json<any>();
    expect(emp2Ws.purchases).toHaveLength(0);
    expect(emp2Ws.returns).toHaveLength(0);
    expect(emp2Ws.transactions).toHaveLength(0);

    // emp1 workspace summary reconciles: Received=15k, Spent=9k (6k+3k), Returned=4k, Available=4k (2k on A + 2k on B)
    const emp1WsRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: emp1.headers },
      env,
    );
    expect(emp1WsRes.status).toBe(200);
    const emp1Ws = await emp1WsRes.json<any>();
    expect(emp1Ws.summary.totalReceivedPaise).toBe(1500000);
    expect(emp1Ws.summary.totalSpentPaise).toBe(900000);
    expect(emp1Ws.summary.totalReturnedPaise).toBe(400000);
    expect(emp1Ws.summary.totalAvailablePaise).toBe(400000);
  });

  it("allows Admin without employee assignment to see all active projects and record purchases with overdraft", async () => {
    const env = createEmployeeMoneyTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const superAdmin = await createAuthenticatedSession(env, "SUPER_ADMIN");
    const regularEmp = await createAuthenticatedSession(env, "EMPLOYEE", {
      displayName: "Regular Worker",
    });

    const activeProj1 = crypto.randomUUID();
    const activeProj2 = crypto.randomUUID();
    const cancelledProj = crypto.randomUUID();

    env.DB.raw
      .prepare(
        `INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
         VALUES (?, 'PRJ-ACT1', 'Active Alpha', 'Residential', 'Site A', 100000000, 'IN_PROGRESS', ?),
                (?, 'PRJ-ACT2', 'Active Beta', 'Commercial', 'Site B', 200000000, 'PLANNING', ?),
                (?, 'PRJ-CAN', 'Cancelled Project', 'Residential', 'Site C', 50000000, 'CANCELLED', ?)`,
      )
      .run(
        activeProj1,
        admin.userId,
        activeProj2,
        admin.userId,
        cancelledProj,
        admin.userId,
      );

    // Assign regularEmp only to activeProj1
    env.DB.raw
      .prepare(
        `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
         VALUES (?, ?, ?, 'EMPLOYEE', ?)`,
      )
      .run(crypto.randomUUID(), activeProj1, regularEmp.employeeId, admin.userId);

    // Create vendor
    const vendorId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO vendors (id, name, vendor_type, is_active, created_by)
         VALUES (?, 'Cement Co', 'MATERIAL', 1, ?)`,
      )
      .run(vendorId, admin.userId);

    // 1. Check workspace assignedProjects for ADMIN (neither admin is assigned to projects)
    const adminWsRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: admin.headers },
      env,
    );
    expect(adminWsRes.status).toBe(200);
    const adminWs = await adminWsRes.json<any>();
    const adminProjIds = adminWs.assignedProjects.map((p: any) => p.id);
    expect(adminProjIds).toContain(activeProj1);
    expect(adminProjIds).toContain(activeProj2);
    expect(adminProjIds).not.toContain(cancelledProj);

    // 2. Check workspace assignedProjects for SUPER_ADMIN
    const superWsRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: superAdmin.headers },
      env,
    );
    expect(superWsRes.status).toBe(200);
    const superWs = await superWsRes.json<any>();
    const superProjIds = superWs.assignedProjects.map((p: any) => p.id);
    expect(superProjIds).toContain(activeProj1);
    expect(superProjIds).toContain(activeProj2);
    expect(superProjIds).not.toContain(cancelledProj);

    // 3. Check workspace assignedProjects for regular employee (sees only activeProj1)
    const empWsRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: regularEmp.headers },
      env,
    );
    expect(empWsRes.status).toBe(200);
    const empWs = await empWsRes.json<any>();
    const empProjIds = empWs.assignedProjects.map((p: any) => p.id);
    expect(empProjIds).toEqual([activeProj1]);

    // 4. Admin records a purchase for activeProj2 (not assigned, no custody account yet, zero company balance)
    const adminPurRes = await app.request(
      "/api/employee-money-management/purchases",
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: activeProj2,
          vendorId,
          purchaseDate: "2026-11-13",
          items: [
            {
              materialName: "Bulk Cement",
              quantity: 10,
              unit: "Bags",
              unitPricePaise: 40000,
            },
          ],
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(adminPurRes.status).toBe(201);
    const adminPur = await adminPurRes.json<any>();
    expect(adminPur.totalAmountPaise).toBe(400000);
    expect(adminPur.status).toBe("PAID");

    // Company account for activeProj2 should now exist and have negative balance (-400000 paise)
    const compAcc = env.DB.raw
      .prepare(
        "SELECT available_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY'",
      )
      .get(activeProj2) as any;
    expect(compAcc.available_paise).toBe(-400000);

    // 5. Regular employee attempts to record purchase for unassigned activeProj2 -> 403 Forbidden
    const unassignedPurRes = await app.request(
      "/api/employee-money-management/purchases",
      {
        method: "POST",
        headers: { ...regularEmp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: activeProj2,
          vendorId,
          purchaseDate: "2026-11-13",
          items: [
            {
              materialName: "Sand",
              quantity: 1,
              unit: "Load",
              unitPricePaise: 50000,
            },
          ],
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(unassignedPurRes.status).toBe(403);

    // 6. Regular employee attempts to record purchase without custody balance for assigned activeProj1 -> 409 Insufficient Funds
    const noBalancePurRes = await app.request(
      "/api/employee-money-management/purchases",
      {
        method: "POST",
        headers: { ...regularEmp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: activeProj1,
          vendorId,
          purchaseDate: "2026-11-13",
          items: [
            {
              materialName: "Bricks",
              quantity: 100,
              unit: "Nos",
              unitPricePaise: 1000,
            },
          ],
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(noBalancePurRes.status).toBe(409);
  });

  it("handles Other Expenses workflow, distinguishes types, and ensures advances do not count as business expenses", async () => {
    const env = createEmployeeMoneyTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const emp = await createAuthenticatedSession(env, "EMPLOYEE", {
      displayName: "Site Engineer",
    });

    const projectId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO projects (id, project_code, name, project_type, status, address, agreed_value_paise, created_by)
       VALUES (?, 'PRJ-OTHER', 'Project Alpha', 'COMMERCIAL', 'IN_PROGRESS', 'Site Alpha', 100000000, ?)`,
    )
      .bind(projectId, admin.userId)
      .run();

    await env.DB.prepare(
      `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
       VALUES (?, ?, ?, 'SITE_ENGINEER', ?)`,
    )
      .bind(crypto.randomUUID(), projectId, emp.employeeId, admin.userId)
      .run();

    // Give employee custody balance of ₹10,000 (1000000 paise)
    const empAccId = `fa_emp_${crypto.randomUUID().slice(0, 8)}`;
    await env.DB.prepare(
      `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
       VALUES (?, ?, 'EMPLOYEE', ?, 'Employee Custody', 1000000, 0)`,
    )
      .bind(empAccId, projectId, emp.employeeId)
      .run();

    await env.DB.prepare(
      `INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
       VALUES (?, ?, 'COMPANY', 'Company Vault', 10000000, 0)`,
    )
      .bind(`fa_company_${crypto.randomUUID().slice(0, 8)}`, projectId)
      .run();
    await env.DB.prepare(
      `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
       VALUES (?, ?, ?, 'PROJECT_MANAGER', ?)`,
    )
      .bind(crypto.randomUUID(), projectId, admin.employeeId, admin.userId)
      .run();

    // 1. Employee records ₹500 given for transportation (genuine business expense)
    const idemTransport = crypto.randomUUID();
    const tRes = await app.request(
      "/api/employee-money-management/other-expenses",
      {
        method: "POST",
        headers: { ...emp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          category: "TRANSPORT",
          paymentType: "EXPENSE",
          payeeName: "Ramesh Auto Driver",
          amountPaise: 50000, // ₹500
          expenseDate: "2026-11-23",
          paymentMethod: "CASH",
          description: "₹500 given for transportation",
          idempotencyKey: idemTransport,
        }),
      },
      env,
    );
    expect(tRes.status).toBe(201);
    const tData = await tRes.json<any>();
    expect(tData.totalAmountPaise).toBe(50000);

    // Repeated submission with same idempotencyKey returns existing record without duplicate debit
    const tDupRes = await app.request(
      "/api/employee-money-management/other-expenses",
      {
        method: "POST",
        headers: { ...emp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          category: "TRANSPORT",
          paymentType: "EXPENSE",
          payeeName: "Ramesh Auto Driver",
          amountPaise: 50000,
          expenseDate: "2026-11-23",
          paymentMethod: "CASH",
          description: "₹500 given for transportation",
          idempotencyKey: idemTransport,
        }),
      },
      env,
    );
    expect(tDupRes.status).toBe(200);
    expect((await tDupRes.json<any>()).idempotent).toBe(true);

    // 2. Employee records ₹1,000 paid for worker food (genuine business expense)
    const fRes = await app.request(
      "/api/employee-money-management/other-expenses",
      {
        method: "POST",
        headers: { ...emp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          category: "FOOD",
          paymentType: "EXPENSE",
          payeeName: "City Food Point",
          amountPaise: 100000, // ₹1,000
          expenseDate: "2026-11-23",
          paymentMethod: "UPI",
          description: "₹1,000 paid for worker food",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(fRes.status).toBe(201);

    // 3. Employee records ₹2,000 given to a person as an advance (ADVANCE_GIVEN)
    const aRes = await app.request(
      "/api/employee-money-management/other-expenses",
      {
        method: "POST",
        headers: { ...emp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          category: "OTHER",
          paymentType: "ADVANCE_GIVEN",
          payeeName: "Suresh Mason",
          amountPaise: 200000, // ₹2,000
          expenseDate: "2026-11-23",
          paymentMethod: "CASH",
          description: "₹2,000 given to a person as an advance",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(aRes.status).toBe(201);

    // 4. Employee records ₹300 spent on miscellaneous site requirements (genuine business expense)
    const mRes = await app.request(
      "/api/employee-money-management/other-expenses",
      {
        method: "POST",
        headers: { ...emp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          category: "SITE_EXPENSES",
          paymentType: "EXPENSE",
          payeeName: "Hardware Shop",
          amountPaise: 30000, // ₹300
          expenseDate: "2026-11-23",
          paymentMethod: "CASH",
          description: "₹300 spent on miscellaneous site requirements",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(mRes.status).toBe(201);
    const mData = await mRes.json<any>();

    // 5. Admin records a company-wide other expense
    const cRes = await app.request(
      "/api/employee-money-management/other-expenses",
      {
        method: "POST",
        headers: { ...admin.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: null,
          category: "OFFICE_EXPENSES",
          paymentType: "EXPENSE",
          payeeName: "Internet Provider",
          amountPaise: 150000, // ₹1,500
          expenseDate: "2026-11-23",
          paymentMethod: "BANK_TRANSFER",
          description: "Office high-speed fiber internet",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      env,
    );
    expect(cRes.status).toBe(201);

    // 6. Check workspace for employee:
    // Total deducted from custody account: ₹500 + ₹1000 + ₹2000 + ₹300 = ₹3,800 (380000 paise)
    // Available remaining in custody: ₹10,000 - ₹3,800 = ₹6,200 (620000 paise)
    // Genuine business expenses spent: ₹500 + ₹1,000 + ₹300 = ₹1,800 (180000 paise). The ₹2,000 advance is NOT in totalSpentPaise!
    const wsRes = await app.request(
      "/api/employee-money-management/workspace",
      { headers: emp.headers },
      env,
    );
    expect(wsRes.status).toBe(200);
    const ws = await wsRes.json<any>();

    expect(ws.summary.totalAvailablePaise).toBe(620000);
    expect(ws.summary.totalSpentPaise).toBe(180000); // Only genuine expenses!

    // Verify purchases list contains all items with distinguishable expense types
    expect(ws.purchases.length).toBeGreaterThanOrEqual(4);
    const transportItem = ws.purchases.find((p: any) => p.payeeName === "Ramesh Auto Driver");
    expect(transportItem).toBeDefined();
    expect(transportItem.expenseType).toBe("OTHER");
    expect(transportItem.paymentType).toBe("EXPENSE");
    expect(transportItem.category).toBe("TRANSPORT");

    const advanceItem = ws.purchases.find((p: any) => p.payeeName === "Suresh Mason");
    expect(advanceItem).toBeDefined();
    expect(advanceItem.expenseType).toBe("OTHER");
    expect(advanceItem.paymentType).toBe("ADVANCE_GIVEN");

    // 7. Test editing an expense details
    const editRes = await app.request(
      `/api/employee-money-management/expenses/${mData.id}`,
      {
        method: "PATCH",
        headers: { ...emp.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          notes: "Updated miscellaneous notes",
          payeeName: "Hardware Store Main Branch",
        }),
      },
      env,
    );
    expect(editRes.status).toBe(200);

    const editedRow = env.DB.raw.prepare("SELECT payee_name, notes FROM expenses WHERE id = ?").get(mData.id) as any;
    expect(editedRow.payee_name).toBe("Hardware Store Main Branch");
    expect(editedRow.notes).toBe("Updated miscellaneous notes");
  });

  it("builds the wallet passbook from grouped ledger allocations and keeps pending transfers out of posted balances", async () => {
    const env = createEmployeeMoneyTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const employee = await createAuthenticatedSession(env, "EMPLOYEE", { displayName: "Passbook Employee" });
    const otherEmployee = await createAuthenticatedSession(env, "EMPLOYEE", { displayName: "Other Passbook Employee" });
    const projectId = crypto.randomUUID();
    const accountId = crypto.randomUUID();
    env.DB.raw.prepare(
      `INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
       VALUES (?, 'PRJ-PB', 'Passbook Project', 'Residential', 'Site', 1000000, 'IN_PROGRESS', ?)`,
    ).run(projectId, admin.userId);
    env.DB.raw.prepare(
      `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
       VALUES (?, ?, 'EMPLOYEE', ?, 'Passbook Wallet', 750, 100)`,
    ).run(accountId, projectId, employee.employeeId);
    env.DB.raw.prepare(
      `INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, description, created_by, created_at)
       VALUES (?, ?, ?, 'INTERNAL_TRANSFER', 'CREDIT', 1000, 'FUND_TRANSFER', 'ft-posted', 'Funds received', ?, '2026-01-01T10:00:00.000Z')`,
    ).run(crypto.randomUUID(), projectId, accountId, admin.userId);
    env.DB.raw.prepare(
      `INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, description, created_by, created_at)
       VALUES (?, ?, ?, 'SITE_EXPENSE', 'DEBIT', 250, 'EXPENSE', 'exp-posted', 'Material purchase', ?, '2026-01-02T10:00:00.000Z')`,
    ).run(crypto.randomUUID(), projectId, accountId, employee.userId);
    env.DB.raw.prepare(
      `INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
       VALUES ('external-account', ?, 'COMPANY', 'External Company Account', 1000, 0)`,
    ).run(projectId);
    env.DB.raw.prepare(
      `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
       VALUES ('other-employee-account', ?, 'EMPLOYEE', ?, 'Other Employee Wallet', 5000, 0)`,
    ).run(projectId, otherEmployee.employeeId);
    env.DB.raw.prepare(
      `INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, description, created_by, created_at)
       VALUES (?, ?, 'other-employee-account', 'INTERNAL_TRANSFER', 'CREDIT', 5000, 'FUND_TRANSFER', 'other-employee-ref', 'Other employee funds', ?, '2026-01-01T09:00:00.000Z')`,
    ).run(crypto.randomUUID(), projectId, admin.userId);
    env.DB.raw.prepare(
      `INSERT INTO fund_transfers (id, project_id, from_account_id, to_account_id, amount_paise, transfer_date, payment_mode, reference, status, initiated_by, idempotency_key)
       VALUES ('ft-pending', ?, 'external-account', ?, 400, '2026-01-03', 'BANK', 'pending-ref', 'PENDING_RECEIPT', ?, 'pb-pending-idem')`,
    ).run(projectId, accountId, admin.userId);

    const response = await app.request("/api/employee-money-management/wallet-passbook", { headers: employee.headers }, env);
    expect(response.status).toBe(200);
    const body = await response.json<any>();
    expect(body.summary).toMatchObject({ currentAvailablePaise: 750, reservedPaise: 100, totalReceivedPaise: 1000, totalDebitedPaise: 250 });
    expect(body.items).toHaveLength(3);
    const posted = body.items.filter((item: any) => !item.isPending);
    expect(posted[0].balanceBeforePaise).toBe(1100);
    expect(posted[0].balanceAfterPaise).toBe(850);
    expect(body.summary).toMatchObject({openingBalancePaise:100,postedBalancePaise:850});
    expect(body.items.find((item: any) => item.isPending).balanceAfterPaise).toBeNull();
    expect(body.items.some((item: any) => item.reference === "other-employee-ref")).toBe(false);

    const otherResponse = await app.request("/api/employee-money-management/wallet-passbook", { headers: otherEmployee.headers }, env);
    expect(otherResponse.status).toBe(200);
    const otherBody = await otherResponse.json<any>();
    expect(otherBody.summary.currentAvailablePaise).toBe(5000);
    expect(otherBody.items).toHaveLength(1);
    expect(otherBody.items[0].reference).toBe("other-employee-ref");
  });
});
