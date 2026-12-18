import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { expect, it } from "vitest";
import app from "../index";
import { hashPassword } from "../lib/crypto";
import { PLAN_TOKENS } from "../services/plan-validator.service";
import type { Env } from "../types";

const bindings = env as unknown as Env & { RESET_FIXTURE_MIGRATIONS: D1Migration[] };

it("keeps the Activity Log private, read-only, filtered and redacted while reusing audited operations", async () => {
  const db = bindings.DB;
  await applyD1Migrations(db,bindings.RESET_FIXTURE_MIGRATIONS);
  const runtime = {...bindings,ENVIRONMENT:"development",SESSION_PEPPER:"disposable-activity-log-test",
    DEV_EMPLOYEE_ATTENDANCE_OVERRIDE:"true"};
  const password = "Disposable-Activity-Test-Password!";
  const hash = await hashPassword(password);
  await db.batch([
    db.prepare('INSERT INTO "Plan"(plan_token) VALUES (?)').bind(PLAN_TOKENS.BUSINESS),
    db.prepare(`INSERT INTO users(id,email,password_hash,role,display_name,must_change_password) VALUES
      ('super','super@example.invalid',?,'SUPER_ADMIN','Super Operator',0),('owner','owner@example.invalid',?,'OWNER','Owner',0),
      ('admin','admin@example.invalid',?,'ADMIN','Admin',0),('employee-user','employee-user@example.invalid',?,'EMPLOYEE','Employee',0),
      ('client','client@example.invalid',?,'CLIENT','Client',0)`).bind(hash,hash,hash,hash,hash),
    db.prepare(`INSERT INTO employees(id,user_id,employee_code,full_name,email,contact_number,designation,joining_date,salary_paise) VALUES
      ('employee','employee-user','EMP','Employee','employee-user@example.invalid','','Engineer','2025-01-01',310000),
      ('admin-employee','admin','ADM','Admin','admin@example.invalid','','Manager','2025-01-01',310000)`),
    db.prepare(`INSERT INTO security_audit_logs(id,actor_id,action,target_type,outcome,context_json,created_at)
      VALUES ('legacy','super','USER_ROLE_CHANGED','USER','SUCCESS',?,'2025-08-03 18:45:00'),
        ('owner-event','owner','USER_UPDATED','USER','SUCCESS','{}',CURRENT_TIMESTAMP)`).bind(JSON.stringify({
          previousRole:"EMPLOYEE", role:"ADMIN", password, token:"fixture-token", reason:"password: fixture-password",
          before:{enabled:false,apiKey:"secret-key"},after:{enabled:true}, fileContents:"private attachment",
        })),
  ]);
  async function login(name: string, portal?: string, input = password) {
    return app.request(portal ? "/api/auth/login" : "/api/auth/super-admin/login", {
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({email:name+"@example.invalid",password:input,...portal && {portal}}),
    },runtime);
  }
  async function headersFor(name: string, portal?: string) {
    const response = await login(name,portal);
    expect(response.status,await response.clone().text()).toBe(200);
    const {csrfToken} = await response.json() as {csrfToken:string};
    return {Cookie:response.headers.get("Set-Cookie")!.split(";")[0]!,"X-CSRF-Token":csrfToken,"Content-Type":"application/json"};
  }
  const path = "/api/admin/activity-log";
  const headers = await headersFor("super");
  const call = (url: string, method="GET", body?:object) => app.request(url,{
    method,headers,body:body ? JSON.stringify(body) : undefined,
  },runtime);
  expect((await app.request(path,{},runtime)).status).toBe(401);
  for (const [name,portal] of [["owner","ADMIN"],["admin","ADMIN"],["employee-user","EMPLOYEE"],["client","CLIENT"]] as const) {
    const customer = await headersFor(name,portal);
    for (const url of [path,path+"?q=Operator",path+"/legacy",path+"/export"]) {
      expect((await app.request(url,{headers:customer},runtime)).status).toBe(403);
    }
    expect((await app.request(path+"/legacy",{method:"DELETE",headers:customer},runtime)).status).toBe(403);
  }
  expect((await login("unknown",undefined,"Disposable-Bad-Attempt!")).status).toBe(401);
  expect((await login("super",undefined,"Disposable-Bad-Attempt!")).status).toBe(401);
  expect((await call(path+"/legacy","PATCH",{action:"ERASE"})).status).toBe(405);
  expect((await call(path+"/legacy","DELETE")).status).toBe(405);
  expect((await call(path+"/export")).status).toBe(404);
  const ownerEmail = "created-owner@example.invalid";
  const ownerPassword = "Owner-Setup-Phase-Seven!";
  const ownerInput = {fullName:"Phase Seven Owner",email:ownerEmail,role:"OWNER",mustChangePassword:false};
  const insecureOwner = await call("/api/admin/users","POST",{...ownerInput,password:ownerEmail.toUpperCase()});
  expect(insecureOwner.status).toBe(422);
  expect(await insecureOwner.json()).toMatchObject({error:{code:"OWNER_PASSWORD_MATCHES_EMAIL"}});
  const ownerCreated = await call("/api/admin/users","POST",{...ownerInput,password:ownerPassword});
  expect(ownerCreated.status,await ownerCreated.clone().text()).toBe(201);
  const ownerLogin = await login("created-owner","ADMIN",ownerPassword);
  expect(ownerLogin.status,await ownerLogin.clone().text()).toBe(200);
  expect(await ownerLogin.json()).toMatchObject({user:{role:"OWNER",mustChangePassword:false}});
  const ownerDashboard = await app.request("/api/admin/dashboard",{
    headers:{Cookie:ownerLogin.headers.get("Set-Cookie")!.split(";")[0]!},
  },runtime);
  expect(ownerDashboard.status,await ownerDashboard.clone().text()).toBe(200);
  const ownerId = await db.prepare("SELECT id FROM users WHERE email='created-owner@example.invalid'").first<string>("id");
  expect(ownerId).toBeTruthy();
  const insecureReset = await call("/api/admin/users/"+ownerId+"/reset-password","POST",{
    password:ownerEmail,isPermanent:true,
  });
  expect(insecureReset.status).toBe(422);
  expect(await insecureReset.json()).toMatchObject({error:{code:"OWNER_PASSWORD_MATCHES_EMAIL"}});

  expect((await call("/api/admin/users/"+ownerId,"PATCH",{displayName:"Renamed Owner"})).status).toBe(200);
  expect((await call("/api/admin/users/"+ownerId+"/disable","POST",{disabled:true})).status).toBe(200);
  const ownerEvents = await db.prepare("SELECT action FROM security_audit_logs WHERE target_id=?").bind(ownerId).all();
  expect(ownerEvents.results.map(row => row.action).sort()).toEqual(["AUTH_LOGIN","POST_ADMIN_USERS_RESET_PASSWORD","USER_CREATED","USER_DISABLED","USER_UPDATED"]);
  expect((await call("/api/admin/plan-management/preview","POST",{currentPlan:"BUSINESS",requestedPlan:"STANDARD"})).status).toBe(200);
  expect((await call("/api/expense-types","POST",{name:"Phase 7 audit test"})).status).toBe(201);
  expect((await call("/api/expense-types","POST",{name:""})).status).toBe(422);
  const detail = await call(path+"/legacy");
  expect(detail.headers.get("Cache-Control")).toBe("private, no-store");
  expect(detail.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  const raw = await detail.text();
  expect(raw).not.toMatch(/fixture-password|fixture-token|secret-key|private attachment|Disposable-Activity/);
  expect(JSON.parse(raw)).toMatchObject({id:"legacy",actorRole:"SUPER_ADMIN",category:"PERMISSIONS",metadata:{
    previousRole:"EMPLOYEE",role:"ADMIN",reason:"[Redacted]",before:{enabled:false},after:{enabled:true},
  }});
  expect((await call(path+"/owner-event")).status).toBe(404);
  const byDate = await (await call(path+"?from=2025-08-04&to=2025-08-04&q=role+changed&category=PERMISSIONS&status=SUCCESS")).json();
  expect(byDate).toMatchObject({totals:{total:1,successful:1,failed:0},items:[{id:"legacy"}]});
  expect((await call(path+"?from=2025-08-05&to=2025-08-04")).status).toBe(422);
  const auth = await (await call(path+"?category=AUTHENTICATION&status=FAILURE")).json();
  expect(auth).toMatchObject({totals:{total:2,successful:0,failed:2}});
  const rows = await db.prepare("SELECT action,target_id,context_json FROM security_audit_logs WHERE actor_id='super'").all();
  const actions = rows.results.map(row => row.action);
  for (const action of ["PLAN_CHANGE_PREVIEW","POST_EXPENSE_TYPES"]) {
    const count = action==="POST_EXPENSE_TYPES" ? 2 : 1;
    expect(actions.filter(item => item===action),JSON.stringify(actions)).toHaveLength(count);
  }
  expect(actions.some(action => String(action).includes("BACKUP"))).toBe(false);
  expect(actions).not.toContain("SENSITIVE_EXPORT");
  expect(actions).not.toContain("POST_ADMIN_PLAN_MANAGEMENT_PREVIEW");
  expect(JSON.stringify(rows.results.filter(row => row.action!=="USER_ROLE_CHANGED"))).not.toContain(password);

  await db.batch(Array.from({length:29},(_,index) => db.prepare(`INSERT INTO security_audit_logs(id,actor_id,action,target_type,outcome)
    VALUES (?,'super','PAGINATION_FIXTURE','TEST','SUCCESS')`).bind("page-"+index)));
  const first = await (await call(path+"?q=pagination")).json() as {items:{id:string}[]};
  const second = await (await call(path+"?q=pagination&page=2")).json() as {items:{id:string}[]};
  expect(first.items).toHaveLength(25);
  expect(second.items).toHaveLength(4);
  expect(new Set([...first.items,...second.items].map(row => row.id)).size).toBe(29);
  expect((await call("/api/auth/logout","POST")).status).toBe(204);
  expect(await db.prepare("SELECT COUNT(*) AS count FROM security_audit_logs WHERE action='AUTH_LOGOUT' AND actor_id='super'").first("count")).toBe(1);
  expect((await call(path)).status).toBe(401);
  const relogin = await headersFor("super");
  await db.prepare("UPDATE sessions SET idle_expires_at=datetime('now','-1 minute') WHERE user_id='super'").run();
  for (let attempt=0;attempt<2;attempt++) expect((await app.request(path,{headers:relogin},runtime)).status).toBe(401);
  expect(await db.prepare("SELECT COUNT(*) AS count FROM security_audit_logs WHERE action='AUTH_SESSION_EXPIRED' AND actor_id='super'").first("count")).toBe(1);
},60_000);
