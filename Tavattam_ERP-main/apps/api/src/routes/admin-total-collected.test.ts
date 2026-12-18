import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { createTestEnv, createAuthenticatedSession } from "./money-management.test";

function createAdminAvailableBalanceEnv() {
  const env = createTestEnv();
  const sql = readFileSync(
    resolve(process.cwd(), "packages/database/migrations/0028_simple_payment_module.sql"),
    "utf8",
  );
  for (const stmt of sql.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) env.DB.raw.exec(trimmed);
  }
  return env;
}

function createTestProject(
  env: any,
  clientId: string,
  adminUserId: string,
  projectName = "Villa Alpha",
) {
  const projectId = `prj_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const projectCode = `PRJ-${Math.floor(1000 + Math.random() * 9000)}`;

  env.DB.raw.prepare(`
    INSERT INTO projects (id, project_code, name, address, agreed_value_paise, status, project_type, created_by)
    VALUES (?, ?, ?, 'Kochi, Kerala', 50000000, 'IN_PROGRESS', 'Residential', ?)
  `).run(projectId, projectCode, projectName, adminUserId);

  env.DB.raw.prepare(`
    INSERT INTO project_clients (project_id, client_id, is_primary)
    VALUES (?, ?, 1)
  `).run(projectId, clientId);

  return { projectId, projectCode };
}

describe("Admin Header Available Balance API (/api/admin/available-balance)", () => {
  it("reconciles with Money Management Unallocated Funds (Confirmed Receipts ₹31L - Allocations ₹20k = ₹30.8L)", async () => {
    const env = createAdminAvailableBalanceEnv();
    const superAdmin = await createAuthenticatedSession(env, "SUPER_ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");

    const { projectId } = createTestProject(env, client.clientId!, superAdmin.userId, "Project Alpha");

    // Company financial account with ₹30,80,000 (308,000,000 paise)
    // reflecting ₹31,00,000 received - ₹20,000 allocated to employee
    const companyAccId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 308000000, 0)
    `).run(companyAccId, projectId);

    // Call /api/admin/available-balance as SUPER_ADMIN
    const res = await app.request("/api/admin/available-balance", {
      headers: superAdmin.headers,
    }, env);

    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.availableBalancePaise).toBe(308000000);
    expect(data.formatted).toBe("₹30,80,000");

    // Must reconcile with Money Management /summary totalUnallocatedFundsPaise
    const mmSummaryRes = await app.request("/api/money-management/summary", {
      headers: superAdmin.headers,
    }, env);
    expect(mmSummaryRes.status).toBe(200);
    const mmSummary = await mmSummaryRes.json() as any;
    expect(mmSummary.totalUnallocatedFundsPaise).toBe(data.availableBalancePaise);
  });

  it("handles employee custody spending without deducting company funds twice", async () => {
    const env = createAdminAvailableBalanceEnv();
    const superAdmin = await createAuthenticatedSession(env, "SUPER_ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");
    const employee = await createAuthenticatedSession(env, "EMPLOYEE");

    const { projectId } = createTestProject(env, client.clientId!, superAdmin.userId, "Project Custody");

    // Company account: ₹1,00,000 (10,000,000 paise)
    const companyAccId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', 10000000, 0)
    `).run(companyAccId, projectId);

    // Employee custody account: ₹20,000 (2,000,000 paise)
    const empAccId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
      VALUES (?, ?, 'EMPLOYEE', ?, 'Employee Custody', 2000000, 0)
    `).run(empAccId, projectId, employee.employeeId);

    // Employee spends ₹5,000 from their custody account (debited from empAccId, NOT companyAccId)
    env.DB.raw.prepare(`
      UPDATE financial_accounts SET available_paise = available_paise - 500000 WHERE id = ?
    `).run(empAccId);

    // Header available balance must still be exactly ₹1,00,000 (unallocated company funds)
    const res = await app.request("/api/admin/available-balance", {
      headers: superAdmin.headers,
    }, env);

    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.availableBalancePaise).toBe(10000000);
    expect(data.formatted).toBe("₹1,00,000");
  });

  it("handles negative available balances correctly with minus sign", async () => {
    const env = createAdminAvailableBalanceEnv();
    const superAdmin = await createAuthenticatedSession(env, "SUPER_ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT");

    const { projectId } = createTestProject(env, client.clientId!, superAdmin.userId, "Project Overdraft");

    // Company account with negative balance -₹40,000 (-4,000,000 paise) due to overdraft expense
    const companyAccId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company account', -4000000, 0)
    `).run(companyAccId, projectId);

    const res = await app.request("/api/admin/available-balance", {
      headers: superAdmin.headers,
    }, env);

    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(data.availableBalancePaise).toBe(-4000000);
    expect(data.formatted).toMatch(/[-–−]₹40,000/);
  });

  it("denies Company Wallet balances to both scoped and unscoped Admins", async () => {
    const env = createAdminAvailableBalanceEnv();
    const superAdmin = await createAuthenticatedSession(env, "SUPER_ADMIN");
    const scopedAdmin = await createAuthenticatedSession(env, "ADMIN", {
      displayName: "Scoped Admin",
    });
    const unscopedAdmin = await createAuthenticatedSession(env, "ADMIN", {
      displayName: "Unscoped Admin",
    });
    const client = await createAuthenticatedSession(env, "CLIENT");

    const { projectId: projA } = createTestProject(env, client.clientId!, superAdmin.userId, "Project A");
    const { projectId: projB } = createTestProject(env, client.clientId!, superAdmin.userId, "Project B");

    // Assign scopedAdmin only to Project A
    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'ADMIN', ?)
    `).run(crypto.randomUUID(), projA, scopedAdmin.employeeId, superAdmin.userId);

    // Project A company account: ₹1,50,000
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company A', 15000000, 0)
    `).run(crypto.randomUUID(), projA);

    // Project B company account: ₹2,50,000
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company B', 25000000, 0)
    `).run(crypto.randomUUID(), projB);

    for (const admin of [scopedAdmin, unscopedAdmin]) {
      const response = await app.request("/api/admin/available-balance", { headers: admin.headers }, env);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    }
  });

  it("blocks non-administrative roles (EMPLOYEE, CLIENT) with 403 Forbidden", async () => {
    const env = createAdminAvailableBalanceEnv();
    const emp = await createAuthenticatedSession(env, "EMPLOYEE");
    const supervisor = await createAuthenticatedSession(env, "SITE_SUPERVISOR");
    const client = await createAuthenticatedSession(env, "CLIENT");

    const empRes = await app.request("/api/admin/available-balance", {
      headers: emp.headers,
    }, env);
    expect(empRes.status).toBe(403);

    const supRes = await app.request("/api/admin/available-balance", {
      headers: supervisor.headers,
    }, env);
    expect(supRes.status).toBe(403);

    const clientRes = await app.request("/api/admin/available-balance", {
      headers: client.headers,
    }, env);
    expect(clientRes.status).toBe(403);
  });
});
