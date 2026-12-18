import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { expect, it } from "vitest";
import { getKolkataTodayIso } from "@tavattam/shared";
import app from "../index";
import { processAutomatedAttendanceNoShows } from "./employee-attendance";
import { hashPassword } from "../lib/crypto";
import { PLAN_TOKENS } from "../services/plan-validator.service";
import type { Env } from "../types";

const bindings = env as unknown as Env & { RESET_FIXTURE_MIGRATIONS: D1Migration[] };

it("commits every directed plan transition without application backups", async () => {
  const db = bindings.DB;
  await applyD1Migrations(db, bindings.RESET_FIXTURE_MIGRATIONS);
  const password = "Disposable-Plan-Activation-Password!";
  const runtime = { ...bindings, ENVIRONMENT: "development", SESSION_PEPPER: "disposable-plan-change-test",
    DEV_EMPLOYEE_ATTENDANCE_OVERRIDE: "false" };
  await db.batch([
    db.prepare("INSERT INTO users(id,email,password_hash,role,display_name,must_change_password) VALUES ('operator','operator@example.invalid',?,'SUPER_ADMIN','Operator',0)").bind(await hashPassword(password)),
    db.prepare('INSERT INTO "Plan"(plan_token) VALUES (?)').bind(PLAN_TOKENS.BASIC),
  ]);
  const login = await app.request("/api/auth/super-admin/login", {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({email:"operator@example.invalid",password}),
  },runtime);
  expect(login.status).toBe(200);
  const {csrfToken} = await login.json() as {csrfToken:string};
  const headers = {"Content-Type":"application/json","X-CSRF-Token":csrfToken,Cookie:login.headers.get("Set-Cookie")!.split(";")[0]!};
  const today = getKolkataTodayIso();
  await db.batch([
    db.prepare("INSERT INTO projects(id,project_code,name,project_type,address,status,created_by,agreed_value_paise) VALUES ('worksite','SITE','Test Site','RESIDENTIAL','Site','ACTIVE','operator',10000)"),
    db.prepare("INSERT INTO labours(id,name,phone_number,daily_wage_paise,created_by) VALUES ('worker','Test Worker','9000000035',10000,'operator')"),
    db.prepare("INSERT INTO labour_project_assignments(id,labour_id,project_id,assigned_by) VALUES ('assigned','worker','worksite','operator')"),
    db.prepare(`INSERT INTO project_labour_attendance(id,labour_id,project_id,attendance_date,attendance_session,
      daily_wage_paise_snapshot,base_wage_paise,total_wage_paise,recorded_by)
      VALUES ('worker-date','worker','worksite',?,'FULL_DAY',10000,10000,10000,'operator')`).bind(today),
  ]);
  for (const [paymentKind,amountPaise] of [["WAGE",2000],["ADVANCE",500]] as const) {
    const response = await app.request("/api/projects/worksite/labour-payments",{
      method:"POST",headers,body:JSON.stringify({labourId:"worker",paymentDate:today,paymentMode:"CASH",
        paymentKind,amountPaise,idempotencyKey:crypto.randomUUID()}),
    },runtime);
    expect(response.status,await response.clone().text()).toBe(201);
  }
  const labourPayments = () => db.prepare(`SELECT id,funding_source,source_account_id,amount_paise
    FROM labour_payments WHERE labour_id='worker' ORDER BY id`).all();
  const originalLabourPayments = (await labourPayments()).results;
  expect(originalLabourPayments).toHaveLength(2);
  expect(originalLabourPayments.map(row => row.funding_source)).toEqual(["EXTERNAL","EXTERNAL"]);
  const outstandingAdvance = () => db.prepare("SELECT SUM(remaining_amount_paise) FROM labour_advances WHERE labour_id='worker'")
    .first("SUM(remaining_amount_paise)");
  expect(await outstandingAdvance()).toBe(500);
  const path = "/api/admin/plan-management";
  const post = (suffix:string,body?:object) => app.request(path+suffix,
    {method:"POST",headers,body:body && JSON.stringify(body)},runtime);
  const plans = ["BASIC","STANDARD","BUSINESS","BASIC","BUSINESS","STANDARD","BASIC"] as const;
  for (let index=1;index<plans.length;index++) {
    const currentPlan = plans[index-1]!;
    const requestedPlan = plans[index]!;
    const requestId = crypto.randomUUID();
    const input = {requestId,currentPlan,requestedPlan,password,confirmation:"CHANGE PLAN",reason:"Disposable transition verification"};
    const begin = await post("/activate",input);
    expect(begin.status,await begin.clone().text()).toBe(202);
    expect((await post("/activate",{...input,requestId:crypto.randomUUID()})).status).toBe(409);
    expect(await db.prepare('SELECT plan_token FROM "Plan"').first("plan_token")).toBe(PLAN_TOKENS[currentPlan]);
    let result = await begin.json() as {phase:string; effectiveAt?:string; businessDate?:string};
    for (let step=0;step<160 && result.phase==="DRAINING";step++) {
      const response = await post("/"+requestId+"/advance");
      expect(response.status, await response.clone().text()).toBe(200);
      result = await response.json() as typeof result;
    }
    expect(result.phase).toBe("COMPLETE");
    expect(result.businessDate).toBe(getKolkataTodayIso(new Date(result.effectiveAt!)));
    expect(await db.prepare('SELECT plan_token FROM "Plan"').first("plan_token")).toBe(PLAN_TOKENS[requestedPlan]);
    expect((await labourPayments()).results).toEqual(originalLabourPayments);
    expect(await outstandingAdvance()).toBe(500);
    const replay = await post("/activate",input);
    expect(replay.status).toBe(202);
    expect(await replay.json()).toMatchObject({phase:"COMPLETE",effectiveAt:result.effectiveAt});
    expect((await post("/activate",{...input,reason:"Different payload"})).status).toBe(409);
  }
  expect(await db.prepare("SELECT COUNT(*) AS count FROM erp_plan_change_jobs WHERE phase='COMPLETE'").first("count")).toBe(6);
  expect(await db.prepare("SELECT available_paise,reserved_paise FROM financial_accounts WHERE id='company-funds'").first())
    .toEqual({available_paise:0,reserved_paise:0});
  expect(await db.prepare("SELECT COUNT(*) AS count FROM erp_plan_change_jobs WHERE phase='COMPLETE'").first("count")).toBe(6);
  expect(await db.prepare("SELECT COUNT(*) AS count FROM security_audit_logs WHERE action='PLAN_CHANGE_COMMITTED'").first("count")).toBe(6);
  for (const suffix of ["/attendance","/financial?kind=purchases","/financial?kind=ledger"]) {
    const response = await app.request("/api/plan-history"+suffix,{headers},runtime);
    expect(response.status,await response.clone().text()).toBe(200);
  }
  // Exercise a Business backlog after downgrade. An overnight shift crossing
  // the transition cannot be resolved as an automated no-show.
  const workday = "2025-12-02";
  await db.batch([
    db.prepare(`INSERT INTO employee_salary_plan_transitions(plan,observed_at,effective_date) VALUES
      ('BUSINESS','2025-12-01T07:00:00.000Z','2025-12-01'),('BASIC','2025-12-02T20:00:00.000Z','2025-12-03')`),
    db.prepare(`INSERT INTO users(id,email,password_hash,role,display_name) VALUES
      ('day-user','day@example.invalid',?,'EMPLOYEE','Day employee'),
      ('night-user','night@example.invalid',?,'EMPLOYEE','Night employee')`).bind(await hashPassword(password),await hashPassword(password)),
    db.prepare(`INSERT INTO shifts(id,name,code,start_time,end_time,is_overnight) VALUES
      ('day-shift','Day shift','DAY-FIXTURE','09:00','18:00',0),
      ('night-shift','Night shift','NIGHT-FIXTURE','22:00','06:00',1)`),
    db.prepare(`INSERT INTO employees(id,user_id,employee_code,full_name,email,contact_number,designation,joining_date,assigned_shift_id)
      VALUES ('day-emp','day-user','DAY-E','Day employee','day@example.invalid','','Engineer',?,'day-shift'),
        ('night-emp','night-user','NIGHT-E','Night employee','night@example.invalid','','Engineer',?,'night-shift')`).bind(workday,workday),
    db.prepare("UPDATE automated_attendance_no_show_cursor SET attendance_date=?,last_employee_id=''").bind(workday),
  ]);
  await processAutomatedAttendanceNoShows(db,{valid:true,plan:"BASIC",features:[]});
  await processAutomatedAttendanceNoShows(db,{valid:true,plan:"BASIC",features:[]});
  const noShows = await db.prepare(`SELECT employee_id,status,check_in_time,check_out_time FROM employee_attendance_records
    WHERE employee_id IN ('day-emp','night-emp') ORDER BY attendance_date,employee_id`).all();
  expect(noShows.results).toEqual([{employee_id:"day-emp",status:"ABSENT",check_in_time:null,check_out_time:null}]);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
},120_000);
