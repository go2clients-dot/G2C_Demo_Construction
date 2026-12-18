import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { expect, it } from "vitest";
import { getKolkataTodayIso, PLAN_FEATURE_CONFIG, planTypes } from "@tavattam/shared";
import app from "../index";
import { hashPassword } from "../lib/crypto";
import { PLAN_TOKENS } from "../services/plan-validator.service";
import type { Env } from "../types";

const bindings = env as unknown as Env & { RESET_FIXTURE_MIGRATIONS: D1Migration[] };

it("previews both directions with real dependencies, audits decisions, and never activates a plan", async () => {
  const db = bindings.DB;
  await applyD1Migrations(db, bindings.RESET_FIXTURE_MIGRATIONS);
  const runtime = { ...bindings, ENVIRONMENT: "development", SESSION_PEPPER: "disposable-plan-management-test",
    DEV_EMPLOYEE_ATTENDANCE_OVERRIDE: "false" };
  const password = "Disposable-Plan-Preview-Password!";
  const hashed = await hashPassword(password);
  const now = new Date();
  const today = getKolkataTodayIso(now);
  const yesterday = getKolkataTodayIso(new Date(now.getTime()-86_400_000));
  const older = new Date(now.getTime()-7_200_000).toISOString();
  const started = now.toISOString();
  const expires = new Date(now.getTime()+3_600_000).toISOString();
  await db.batch([
    db.prepare(`INSERT INTO users(id,email,password_hash,role,display_name,must_change_password) VALUES
      ('super','super@example.invalid',?,'SUPER_ADMIN','Super',0),('owner','owner@example.invalid',?,'OWNER','Owner',0),
      ('admin','admin@example.invalid',?,'ADMIN','Admin',0),('employee-user','employee-user@example.invalid',?,'EMPLOYEE','Employee',0),
      ('client','client@example.invalid',?,'CLIENT','Client',0)`).bind(hashed,hashed,hashed,hashed,hashed),
    db.prepare(`INSERT INTO employees(id,user_id,employee_code,full_name,email,contact_number,designation,joining_date,salary_paise) VALUES
      ('employee','employee-user','EMP','Employee','employee-user@example.invalid','','Engineer','2025-01-01',310000),
      ('admin-employee','admin','ADM','Admin','admin@example.invalid','','Manager','2025-01-01',310000),
      ('overtime-employee',NULL,'OT','OT Employee','ot@example.invalid','','Engineer','2025-01-01',310000),
      ('prior-employee',NULL,'PRIOR','Prior Employee','prior@example.invalid','','Engineer','2025-01-01',310000)`),
    db.prepare('INSERT INTO "Plan"(plan_token) VALUES (?)').bind(PLAN_TOKENS.BUSINESS),
    db.prepare("INSERT INTO projects(id,project_code,name,project_type,address,status,created_by,agreed_value_paise) VALUES ('project','P1','Test Project','RESIDENTIAL','Site','ACTIVE','super',100000)"),
    db.prepare("UPDATE financial_accounts SET available_paise=8000,reserved_paise=2000 WHERE id='company-funds'"),
    db.prepare("UPDATE financial_accounts SET available_paise=3000 WHERE holder_type='EMPLOYEE' AND holder_employee_id='employee'"),
    db.prepare(`INSERT INTO fund_transfers(id,project_id,from_account_id,to_account_id,amount_paise,transfer_date,payment_mode,initiated_by,idempotency_key)
      VALUES ('transfer','project','company-funds',(SELECT id FROM financial_accounts WHERE holder_employee_id='employee' AND holder_type='EMPLOYEE'),2000,?,'CASH','super','test-transfer')`).bind(today),
    db.prepare(`INSERT INTO employee_fund_requests(id,project_id,requester_employee_id,requested_amount_paise,approved_amount_paise,purpose,status)
      VALUES ('request','project','employee',4000,4000,'Fixture','APPROVED')`),
    db.prepare(`INSERT INTO employee_attendance_records(id,employee_id,attendance_date,check_in_mode,check_in_time,check_out_time,status,marked_by)
      VALUES ('attendance','employee',?,'AUTOMATED',?,NULL,'ON_WORKING','super'),
        ('overtime-attendance','overtime-employee',?,'AUTOMATED',?,?,'FULL_DAY','super')`).bind(today,started,today,older,started),
    db.prepare(`INSERT INTO employee_overtime_sessions(id,attendance_id,employee_id,started_at,authorized_until,revision)
      VALUES ('ot','overtime-attendance','overtime-employee',?,?,'fixture')`).bind(started,expires),
    db.prepare("INSERT INTO labours(id,name,phone_number,daily_wage_paise,created_by) VALUES ('labour','Test Labour','9000000042',10000,'super')"),
    db.prepare(`INSERT INTO project_labour_attendance(id,labour_id,project_id,attendance_date,attendance_session,
      daily_wage_paise_snapshot,base_wage_paise,total_wage_paise,recorded_by)
      VALUES ('work','labour','project',?,'FULL_DAY',10000,10000,10000,'super')`).bind(today),
    db.prepare("INSERT INTO standard_employee_attendance(employee_id,attendance_date,status,updated_by) VALUES ('prior-employee',?,'FULL_DAY','super')").bind(yesterday),
    db.prepare(`INSERT INTO employee_salary_frozen_days(employee_id,attendance_date,regular_paise,overtime_paise,
      fine_paise,monthly_deduction_paise,net_paise) VALUES ('prior-employee',?,12000,0,0,0,12000)`).bind(yesterday),
    db.prepare("INSERT INTO employee_salary_date_reconciliation(employee_id,period,reason) VALUES ('admin-employee','*','OVERLAPPING_ATTENDANCE')"),
  ]);

  async function login(name: string, portal?: string) {
    const response = await app.request(portal ? "/api/auth/login" : "/api/auth/super-admin/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: name+"@example.invalid", password, ...(portal ? { portal } : {}) }),
    }, runtime);
    expect(response.status).toBe(200);
    const { csrfToken } = await response.json() as { csrfToken: string };
    return { Cookie: response.headers.get("Set-Cookie")!.split(";")[0]!, "X-CSRF-Token": csrfToken };
  }

  const path = "/api/admin/plan-management";
  const superSession = await login("super");
  const observed = await db.prepare("SELECT COUNT(*) FROM employee_salary_plan_transitions").first("COUNT(*)");
  function preview(headers: HeadersInit, currentPlan: string, requestedPlan: string) {
    return app.request(path+"/preview", {
      method:"POST",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({currentPlan,requestedPlan}),
    },runtime);
  }
  for (const [name,portal] of [["owner","ADMIN"],["admin","ADMIN"],["employee-user","EMPLOYEE"],["client","CLIENT"]]) {
    const headers = await login(name!,portal);
    expect((await app.request(path,{headers},runtime)).status).toBe(403);
    expect((await preview(headers,"BUSINESS","STANDARD")).status).toBe(403);
    expect((await app.request(path+"/activate",{method:"POST",headers:{...headers,"Content-Type":"application/json"},
      body:JSON.stringify({requestId:crypto.randomUUID(),currentPlan:"BUSINESS",requestedPlan:"STANDARD",
        password,confirmation:"CHANGE PLAN",reason:"Unauthorized transition fixture"})},runtime)).status).toBe(403);
  }
  const catalog = await app.request(path,{headers:superSession},runtime);
  expect(catalog.status).toBe(200);
  expect(await catalog.json()).toMatchObject({
    activePlan:"BUSINESS",plans:planTypes.map(id => ({id,features:PLAN_FEATURE_CONFIG[id]})),
  });
  const down = await preview(superSession,"BUSINESS","STANDARD");
  expect(down.status, down.ok ? "" : await down.clone().text()).toBe(200);
  expect(await down.json()).toMatchObject({
    direction:"downgrade",currentPlan:"BUSINESS",requestedPlan:"STANDARD",
    activationAllowed:false,effectiveAt:null,effectiveBusinessDate:null,businessDate:today,
    gained:[],lost:expect.arrayContaining(["employee_attendance_automation","money_management","payroll_management","tools"]),
    dependencies:expect.arrayContaining([
      {code:"pendingTransfers",count:1,amountPaise:2000},{code:"reservedFunds",count:1,amountPaise:2000},
      {code:"employeeFunds",count:1,amountPaise:3000},{code:"walletObligations",count:1,amountPaise:4000},
      {code:"activeAttendance",count:1,amountPaise:null},{code:"activeOvertime",count:1,amountPaise:null},
      {code:"salaryDue",count:1,amountPaise:12000},{code:"labourDue",count:1,amountPaise:10000},{code:"salaryReconciliation",count:1,amountPaise:null},
    ]),
  });
  const blocked = await app.request(path+"/activate",{method:"POST",headers:{...superSession,"Content-Type":"application/json"},
    body:JSON.stringify({requestId:crypto.randomUUID(),currentPlan:"BUSINESS",requestedPlan:"STANDARD",
      password,confirmation:"CHANGE PLAN",reason:"Blocked transition fixture"})},runtime);
  expect(blocked.status).toBe(409);
  expect(await blocked.json()).toMatchObject({error:{code:"PLAN_CHANGE_BLOCKED"}});
  expect((await preview(superSession,"STANDARD","BASIC")).status).toBe(409);
  expect((await preview(superSession,"BUSINESS","BUSINESS")).status).toBe(422);
  expect((await app.request(path+"/activate",{method:"POST",headers:superSession},runtime)).status).toBe(400);
  expect(await db.prepare('SELECT plan_token FROM "Plan"').first("plan_token")).toBe(PLAN_TOKENS.BUSINESS);
  expect(await db.prepare("SELECT available_paise FROM financial_accounts WHERE holder_employee_id='employee' AND holder_type='EMPLOYEE'").first("available_paise")).toBe(3000);
  expect(await db.prepare("SELECT status FROM fund_transfers WHERE id='transfer'").first("status")).toBe("PENDING_RECEIPT");
  expect(await db.prepare("SELECT COUNT(*) FROM employee_salary_plan_transitions").first("COUNT(*)")).toBe(observed);
  expect((await app.request("/api/admin/company-wallet",{headers:superSession},runtime)).status).toBe(200);

  // Test a separate starting tier using disposable state.
  await db.prepare('UPDATE "Plan" SET plan_token=?').bind(PLAN_TOKENS.BASIC).run();
  const up = await preview(superSession,"BASIC","BUSINESS");
  expect(up.status,up.ok ? "" : await up.clone().text()).toBe(200);
  expect(await up.json()).toMatchObject({direction:"upgrade",lost:[],gained:expect.arrayContaining(["employee_tracking","payroll_management","tools"])});
  expect(await db.prepare('SELECT plan_token FROM "Plan"').first("plan_token")).toBe(PLAN_TOKENS.BASIC);
  const audit=await db.prepare("SELECT outcome,context_json FROM security_audit_logs WHERE action='PLAN_CHANGE_PREVIEW'").all();
  expect(audit.results.filter(row => row.outcome === "SUCCESS")).toHaveLength(2);
  expect(audit.results.filter(row => row.outcome === "FAILURE")).toHaveLength(10);
}, 30_000);

