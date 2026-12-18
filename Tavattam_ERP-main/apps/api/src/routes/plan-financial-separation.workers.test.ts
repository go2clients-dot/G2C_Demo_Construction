import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { expect, it } from "vitest";
import { getKolkataTodayIso } from "@tavattam/shared";
import app from "../index";
import { hashPassword } from "../lib/crypto";
import { PLAN_TOKENS } from "../services/plan-validator.service";
import type { AuthUser, Env } from "../types";
import { releaseEmployeeFundRequest, reviewEmployeeFundRequest } from "../services/employee-fund-requests.service";

const bindings = env as unknown as Env & { RESET_FIXTURE_MIGRATIONS: D1Migration[] };
const db = bindings.DB;

it("separates Basic and Standard expense posting from Business wallets, preserving historical allocations", async () => {
  const migration = "0113_expense_only_payment_sources.sql";
  const migrations = bindings.RESET_FIXTURE_MIGRATIONS;
  await applyD1Migrations(db, migrations.filter(item => item.name !== migration));
  const env = {
    ...bindings, ENVIRONMENT: "development", SESSION_PEPPER: "plan-financial-separation-fixture",
    DEV_EMPLOYEE_ATTENDANCE_OVERRIDE: "false", COMPANY_WALLET_CUTOVER_ENABLED: "true",
    COMPANY_WALLET_FUNDING_ENABLED: "true",
  };
  const password = "Disposable-Plan-Verification!";
  const email = "plans@example.invalid";
  const billId = crypto.randomUUID();
  const today = getKolkataTodayIso();
  const [year, month] = today.split("-").map(Number);
  await db.batch([
    db.prepare("INSERT INTO users(id,email,password_hash,role,display_name,must_change_password) VALUES ('super',?,?,'SUPER_ADMIN','Super',0)").bind(email, await hashPassword(password)),
    db.prepare(`INSERT INTO users(id,email,password_hash,role,display_name,must_change_password) VALUES
      ('owner','owner@example.invalid',?,'OWNER','Owner',0),
      ('admin','admin@example.invalid',?,'ADMIN','Admin',0),
      ('employee-user','employee-user@example.invalid',?,'EMPLOYEE','Employee',0)`)
      .bind(...await Promise.all([hashPassword(password),hashPassword(password),hashPassword(password)])),
    db.prepare(`INSERT INTO employees(id,user_id,employee_code,full_name,email,contact_number,designation,joining_date) VALUES
      ('admin-employee','admin','ADM','Admin','admin@example.invalid','','Manager','2025-01-01'),
      ('regular-employee','employee-user','EMP2','Employee','employee-user@example.invalid','','Engineer','2025-01-01')`),
    db.prepare("INSERT INTO projects(id,project_code,name,project_type,address,status,created_by,agreed_value_paise) VALUES ('project','P1','Test Project','RESIDENTIAL','Site','ACTIVE','super',100000)"),
    db.prepare("INSERT INTO labours(id,name,phone_number,daily_wage_paise,created_by) VALUES ('labour','Test Labour','9000000021',10000,'super')"),
    db.prepare("INSERT INTO labour_project_assignments(id,labour_id,project_id,assigned_by) VALUES ('assignment','labour','project','super')"),
    db.prepare(`INSERT INTO project_labour_attendance(id,labour_id,project_id,attendance_date,attendance_session,
      daily_wage_paise_snapshot,base_wage_paise,total_wage_paise,recorded_by)
      VALUES ('attendance','labour','project',?,'FULL_DAY',10000,10000,10000,'super')`).bind(today),
    db.prepare(`INSERT INTO employees(id,employee_code,full_name,email,contact_number,designation,joining_date,salary_paise)
      VALUES ('employee','EMP','Test Employee','employee@example.invalid','','Engineer','2025-01-01',310000)`),
    db.prepare("INSERT INTO standard_employee_attendance(employee_id,attendance_date,status,updated_by) VALUES ('employee',?,'FULL_DAY','super')").bind(today),
    db.prepare(`INSERT INTO employee_payments(id,employee_id,source_account_id,amount_paise,payment_date,payment_mode,
      recorded_by,idempotency_key,salary_year,salary_month,payment_kind,unified_salary_payment)
      VALUES ('prior','employee','company-funds',500,?,'CASH','super','prior-idempotency',?,?,'SALARY',1)`).bind(today,year,month),
    db.prepare(`INSERT INTO employee_salary_frozen_days(employee_id,attendance_date,regular_paise,overtime_paise,
      fine_paise,monthly_deduction_paise,net_paise) VALUES ('employee',?,10000,0,0,0,10000)`).bind(today),
    db.prepare("INSERT INTO employee_salary_daily_allocations(payment_id,employee_id,attendance_date,cash_paise,advance_offset_paise) VALUES ('prior','employee',?,500,0)").bind(today),
    db.prepare("INSERT INTO users(id,email,password_hash,role,display_name,must_change_password) VALUES ('client','client@example.invalid',?,'CLIENT','Test Client',0)").bind(await hashPassword(password)),
    db.prepare("INSERT INTO clients(id,client_code,user_id,full_name,email,contact_number) VALUES ('client-row','C1','client','Client','client@example.invalid','9000000042')"),
    db.prepare("INSERT INTO project_clients(project_id,client_id,is_primary) VALUES ('project','client-row',1)"),
    db.prepare("INSERT INTO vendors(id,name,vendor_type,created_by) VALUES ('vendor','Test Vendor','SUPPLIER','super')"),
    db.prepare(`INSERT INTO expenses(id,project_id,vendor_id,category,description,settlement_type,
      amount_paise,payment_status,expense_date,created_by) VALUES (?,'project','vendor','MATERIAL','Test bill','UNPAID_VENDOR',5000,'UNPAID',?,'super')`).bind(billId,today),
    db.prepare('INSERT INTO "Plan"(plan_token) VALUES (?)').bind(PLAN_TOKENS.BASIC),
  ]);
  await applyD1Migrations(db, migrations.filter(item => item.name === migration));
  expect(await db.prepare("SELECT cash_paise FROM employee_salary_daily_allocations WHERE payment_id='prior'").first("cash_paise")).toBe(500);
  expect(await db.prepare("SELECT source_account_id FROM employee_payments WHERE id='prior'").first("source_account_id")).toBe("company-funds");

  const login = await app.request("/api/auth/super-admin/login", {
    method: "POST", headers: { "Content-Type":"application/json" }, body: JSON.stringify({ email, password }),
  }, env);
  expect(login.status).toBe(200);
  const session = await login.json<{ csrfToken: string }>();
  const { csrfToken } = session;
  const headers = { Cookie: login.headers.get("Set-Cookie")!.split(";")[0]!, "X-CSRF-Token": csrfToken };
  async function request(path: string, status: number, body?: unknown) {
    const response = await app.request("/api"+path, body === undefined ? { headers } : {
      method:"POST", headers:body instanceof FormData ? headers : {...headers,"Content-Type":"application/json"},
      body:body instanceof FormData ? body : JSON.stringify(body),
    },env);
    expect(response.status, response.status === status ? "" : await response.clone().text()).toBe(status);
    return response;
  }
  expect(login.headers.get("Cache-Control")).toBe("private, no-store");
  expect(session).toMatchObject({ user: { role: "SUPER_ADMIN" }, plan: { name: "BASIC", valid: true } });
  expect(await (await request("/auth/me", 200)).json()).toEqual(session);
  const expectDashboard = async (planName: "BASIC" | "STANDARD" | "BUSINESS") => {
    const dashboard = await request("/admin/dashboard", 200);
    expect(await dashboard.json()).toMatchObject({
      planName, metrics: { totalProjects: 1, agreedValuePaise: 100000 },
      labourAttendance: { todayPresent: 1, todayEligible: 1, percentage: 100 },
    });
  };
  await expectDashboard("BASIC");

  const baseWallet = await db.prepare("SELECT id,available_paise,reserved_paise FROM financial_accounts ORDER BY id").all();
  const wage = {labourId:"labour",amountPaise:2000,paymentDate:today,paymentMode:"CASH",idempotencyKey:"phase6b-labour"};
  for (const path of ["/boq/context","/vendors","/admin/company-wallet","/admin/company-expenses","/employee-money-management/my-balance"]) {
    await request(path,403);
  }
  for (const [loginId,portal,role] of [["owner","ADMIN","OWNER"],["admin","ADMIN","ADMIN"],["employee-user","EMPLOYEE","EMPLOYEE"],["client","CLIENT","CLIENT"]]) {
    const customer = await app.request("/api/auth/login",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({email:loginId+"@example.invalid",password,portal}),
    },env);
    expect(customer.status).toBe(200);
    const cookie = customer.headers.get("Set-Cookie")!.split(";")[0]!;
    const state = await customer.json();
    expect(state).toMatchObject({ user: { role, permissions: expect.any(Array), modules: expect.any(Array) },
      plan: { name: "BASIC", valid: true } });
    const customerMe = await app.request("/api/auth/me", { headers: { Cookie: cookie } }, env);
    expect(customerMe.status).toBe(200);
    expect(await customerMe.json()).toEqual(state);
    for (const route of ["/admin/company-wallet","/boq/context","/admin/backups"]) {
      expect((await app.request("/api"+route,{headers:{Cookie:cookie}},env)).status).toBe(403);
    }
  }
  await request("/projects/project/labour-payments",201,wage);
  await request("/projects/project/labour-payments",409,wage);

  await db.prepare('UPDATE "Plan" SET plan_token=?').bind(PLAN_TOKENS.STANDARD).run();
  await request("/boq/context",403);
  await request("/payments/wallet-overview",403);
  await request("/vendors",200);
  await expectDashboard("STANDARD");
  const salary = {employeeId:"employee",salaryYear:year,salaryMonth:month,amountPaise:2000,paymentDate:today,paymentMode:"CASH",idempotencyKey:"phase6b-salary"};
  const result = await request("/employee-payments",201,salary);
  const { payment } = await result.json() as { payment:{id:string} };
  await request("/employee-payments",200,salary);
  expect(await db.prepare("SELECT COUNT(*) AS count FROM security_audit_logs WHERE action='POST_EMPLOYEE_PAYMENTS' AND target_id=?")
    .bind(payment.id).first("count")).toBe(1);
  expect(await db.prepare("SELECT COUNT(*) AS count FROM expenses WHERE id=? AND account_id IS NULL").bind(payment.id).first("count")).toBe(1);
  await request("/projects/project/vendor-payments",201,{
    expenseId:billId,amountPaise:1200,paymentDate:today,paymentMode:"UPI",idempotencyKey:crypto.randomUUID(),
  });
  expect(await db.prepare("SELECT amount_paid_paise FROM expenses WHERE id=?").bind(billId).first("amount_paid_paise")).toBe(1200);

  const collection = await request("/payments/record",201,{
    paymentType:"MONEY_RECEIVED",projectId:"project",partnerUserId:"client",
    amountPaise:3000,paymentDate:today,paymentMethod:"CASH",idempotencyKey:"phase6b-receipt",
  });
  const {transaction} = await collection.json() as {transaction:{id:string}};
  const decision = {idempotencyKey:"phase6b-receipt-verification"};
  await request(`/payments/transactions/${transaction.id}/verify`,200,decision);
  await request(`/payments/transactions/${transaction.id}/verify`,200,decision);
  expect(await db.prepare("SELECT COUNT(*) AS count FROM client_payment_submissions WHERE project_id='project' AND receiving_account_id IS NULL AND status='CONFIRMED'").first("count")).toBe(1);
  const receipt = new FormData();
  receipt.set("payload",JSON.stringify({projectId:"project",category:"Transport",amountPaise:500,
    expenseDate:today,description:"Test transport receipt",idempotencyKey:"phase6b-expense"}));
  receipt.set("receipt",new File(["%PDF-1.4\n%%EOF"],"receipt.pdf",{type:"application/pdf"}));
  await request("/employee-money-management/other-expenses",201,receipt);
  const gallery = await request("/gallery/receipts",200);
  const {items} = await gallery.json() as {items:Array<{viewUrl:string}>};
  expect(items).toHaveLength(1);
  await request(items[0]!.viewUrl.replace(/^\/api/,""),200);
  const dashboard = await request("/admin/dashboard",200);
  const data = await dashboard.json() as {expenseOverview:Array<{amountPaise:number;valuePaise:number}>};
  expect(data.expenseOverview.reduce((sum,row)=>sum+row.amountPaise,0)).toBe(3700);
  expect(data.expenseOverview[0]!.valuePaise).toBe(100000);
  expect((await db.prepare("SELECT id,available_paise,reserved_paise FROM financial_accounts ORDER BY id").all()).results).toEqual(baseWallet.results);

  await db.prepare('UPDATE "Plan" SET plan_token=?').bind(PLAN_TOKENS.BUSINESS).run();
  await request("/boq/context",200);
  await request("/employee-salary/dashboard",200);
  await expectDashboard("BUSINESS");
  await db.prepare("UPDATE financial_accounts SET available_paise=4000 WHERE id='company-funds'").run();
  await request("/employee-salary/employee/payments",201,{
    date:today,amountPaise:1000,paymentMode:"CASH",idempotencyKey:"phase6b-business",
  });
  expect(await db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").first("available_paise")).toBe(3000);
  // Model a Basic destination that received dated obligations from a Business archive.
  await db.prepare('UPDATE "Plan" SET plan_token=?').bind(PLAN_TOKENS.BASIC).run();
  const historical = {date:today,amountPaise:500,paymentMode:"CASH",idempotencyKey:crypto.randomUUID()};
  const historicalPath = "/plan-history/employees/employee/salary-payments";
  const cleared = await request(historicalPath,201,historical);
  const clearedReceipt = await cleared.json() as {id:string};
  await request(historicalPath,200,historical);
  await request(historicalPath,409,{...historical,amountPaise:600});
  expect(await db.prepare("SELECT COUNT(*) AS count FROM expenses WHERE id=? AND account_id IS NULL")
    .bind(clearedReceipt.id).first("count")).toBe(1);
  expect(await db.prepare("SELECT source_account_id FROM employee_payments WHERE id=?").bind(clearedReceipt.id).first("source_account_id")).toBeNull();
  expect(await db.prepare("SELECT available_paise FROM financial_accounts WHERE id='company-funds'").first("available_paise")).toBe(3000);
  await request("/employee-payments",403,salary);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
}, 30_000);

it("confirms transfers when backup revision triggers add to D1 change counts", async () => {
  await applyD1Migrations(db, bindings.RESET_FIXTURE_MIGRATIONS);
  const pepper = "transfer-result-fixture";
  const actor = { id: "wallet-admin", employeeId: "wallet-admin-employee", token: "wallet-fixture-admin" };
  const recipient = { id: "wallet-recipient", employeeId: "wallet-recipient-employee", token: "wallet-fixture-recipient" };
  const { sha256 } = await import("../lib/crypto");
  const changed = await db.prepare('UPDATE "Plan" SET plan_token=?').bind(PLAN_TOKENS.BUSINESS).run();
  if (!changed.meta.changes) await db.prepare('INSERT INTO "Plan"(plan_token) VALUES (?)').bind(PLAN_TOKENS.BUSINESS).run();
  for (const [person, role] of [[actor, "ADMIN"], [recipient, "EMPLOYEE"]] as const) {
    await db.batch([
      db.prepare("INSERT INTO users(id,email,password_hash,role,display_name,must_change_password) VALUES (?,?, 'fixture',?,?,0)")
        .bind(person.id, person.id + "@fixture.invalid", role, person.id),
      db.prepare(`INSERT INTO employees(id,user_id,employee_code,full_name,email,contact_number,designation,joining_date)
        VALUES (?,?,?,?,?,'','Fixture','2025-01-01')`).bind(person.employeeId, person.id, person.employeeId, person.id, person.id + "@fixture.invalid"),
      db.prepare("INSERT INTO user_module_permissions(id,user_id,module_id) VALUES (?,?,'money_management')")
        .bind(person.id + "-money", person.id),
      db.prepare(`INSERT INTO sessions(id,user_id,token_hash,csrf_token,expires_at,last_seen_at)
        VALUES (?,?,?,'fixture-csrf',datetime('now','+1 hour'),CURRENT_TIMESTAMP)`)
        .bind(person.id + "-session", person.id, await sha256(`${person.token}:${pepper}`)),
    ]);
  }
  const [update, count] = await db.batch<{ changed: number }>([
    db.prepare("UPDATE financial_accounts SET available_paise=300000 WHERE holder_employee_id=?").bind(actor.employeeId),
    db.prepare("SELECT changes() AS changed"),
  ]);
  expect(count.results[0]?.changed).toBe(1);
  expect(update.meta.changes).toBeGreaterThan(1);

  const call = (token: string, path: string, body: object) => app.request(`/api/payments/transactions${path}`, {
    method: "POST", headers: { Cookie: `tavattam_session=${token}`, "X-CSRF-Token": "fixture-csrf", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, { ...bindings, SESSION_PEPPER: pepper, ENVIRONMENT: "development" });
  const payload = { recipientUserId: recipient.id, amountPaise: 100000, paymentMethod: "UPI",
    paymentDate: getKolkataTodayIso(), notes: "Fixture transfer", idempotencyKey: crypto.randomUUID() };
  const send = await call(actor.token, "", payload);
  expect(send.status, await send.clone().text()).toBe(201);
  const { transaction: { id } } = await send.json<{ transaction: { id: string } }>();
  expect((await call(actor.token, "", payload)).status).toBe(200);
  const accept = await call(recipient.token, `/${id}/verify`, {});
  expect(accept.status, await accept.clone().text()).toBe(200);
  expect(await db.prepare("SELECT COUNT(*) AS count FROM fund_transfers WHERE reference=? AND status='CONFIRMED'").bind(id).first("count")).toBe(1);
  expect(await db.prepare("SELECT COUNT(*) AS count FROM ledger_entries WHERE reference_type='FUND_TRANSFER'").first("count")).toBe(2);

  // Check the zero-row case as well as triggered writes, then exercise the
  // approval and release paths against the same real D1 schema.
  const noMatch = await db.prepare("UPDATE financial_accounts SET available_paise=0 WHERE id='missing-wallet'").run();
  expect(noMatch.meta.changes).toBe(0);
  await db.batch([
    db.prepare("INSERT INTO users(id,email,password_hash,role,display_name,must_change_password) VALUES ('fund-owner','fund-owner@fixture.invalid','fixture','OWNER','Fixture Owner',0)"),
    db.prepare("UPDATE financial_accounts SET available_paise=50000,reserved_paise=0 WHERE id='company-funds'"),
    db.prepare(`INSERT INTO employee_fund_requests(id,requester_employee_id,requested_amount_paise,purpose,status)
      VALUES ('fund-release',?,10000,'Fixture approval','PENDING')`).bind(recipient.employeeId),
  ]);
  const owner = { id: "fund-owner", role: "OWNER", displayName: "Fixture Owner" } as AuthUser;
  const funds = () => db.prepare("SELECT available_paise,reserved_paise FROM financial_accounts WHERE id='company-funds'").first();
  expect(await reviewEmployeeFundRequest(db, owner, "fund-release", { decision: "APPROVE", reason: "" }))
    .toMatchObject({ status: "APPROVED" });
  expect(await funds()).toEqual({ available_paise: 40000, reserved_paise: 10000 });
  expect(await releaseEmployeeFundRequest(db, owner, "fund-release", "Fixture release")).toMatchObject({ status: "CANCELLED" });
  expect(await funds()).toEqual({ available_paise: 50000, reserved_paise: 0 });
  await expect(releaseEmployeeFundRequest(db, owner, "fund-release", "Duplicate release")).rejects.toMatchObject({ status: 409 });
  expect(await funds()).toEqual({ available_paise: 50000, reserved_paise: 0 });
});
