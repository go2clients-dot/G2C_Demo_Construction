import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../lib/crypto";
import { ApiError } from "../lib/http";
import { resetRoutes } from "../routes/erp-reset";
import type { AppBindings, Env } from "../types";
import { PLAN_TOKENS } from "./plan-validator.service";
import { activeReset, advanceReset, startReset } from "./erp-reset.service";
import { RESET_DEFAULT_TABLES, VERIFIED_OPERATIONAL_TABLES } from "./erp-reset-registry";
import api from "../index";
import { sha256 } from "../lib/crypto";

const bindings = env as unknown as Env & { RESET_FIXTURE_MIGRATIONS: D1Migration[] };
const db = bindings.DB;
const documents = bindings.DOCUMENTS;
const context = { env: bindings, req: { header: () => undefined } };
const password = "Local-only-Reset-Password!";
const body = () => ({ requestId: crypto.randomUUID(), confirmationText: "RESET ERP DATA", password });
const photo = "gallery/fixture.png";
const receipt = "receipts/fixture.pdf";
const branding = "branding/fixture.png";
const apk = "releases/mobile/g2c-construction-latest.apk";
const versionedApk = "releases/mobile/g2c-construction-v12.apk";
const stagedManifest = "releases/mobile/staging-v13.json";

function app(role: AppBindings["Variables"]["user"]["role"], environment = "development") {
  const app = new Hono<AppBindings>();
  app.use("*", async (request, next) => {
    request.set("user", { id: role === "SUPER_ADMIN" ? "super" : "admin", role, email: "", displayName: "",
      employeeId: null, employeeCode: null, clientId: null, department: null, mustChangePassword: false,
      permissions: [], modules: [] });
    await next();
  });
  app.onError((error, request) => {
    if (!(error instanceof ApiError)) throw error;
    return request.json({ code: error.code }, error.status);
  });
  app.route("/reset-data", resetRoutes);
  return {
    reset(input: object) {
      return app.request("/reset-data", { method: "POST", body: JSON.stringify(input), headers: { "Content-Type": "application/json" } },
        { ...bindings, ENVIRONMENT: environment, ERP_RESET_WORKFLOW: undefined });
    },
    active() { return app.request("/reset-data/active", undefined, bindings); },
  };
}

async function fixture() {
  await applyD1Migrations(db, bindings.RESET_FIXTURE_MIGRATIONS);
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS future_operational_records (id TEXT PRIMARY KEY, value TEXT NOT NULL)"),
    db.prepare("INSERT OR REPLACE INTO future_operational_records (id,value) VALUES ('future','must be reset')"),
  ]);
  const hashed = await hashPassword(password);
  await db.batch([
    db.prepare(`INSERT INTO users (id,email,password_hash,role,display_name,must_change_password) VALUES
      ('super','super@example.invalid',?,'SUPER_ADMIN','Super',0),
      ('owner','owner@example.invalid',?,'OWNER','Owner',0),
      ('admin','admin@example.invalid',?,'ADMIN','Admin',0),
      ('employee','employee@example.invalid',?,'EMPLOYEE','Employee',0),
      ('client','client@example.invalid',?,'CLIENT','Client',0)`).bind(hashed, hashed, hashed, hashed, hashed),
    db.prepare('INSERT INTO "Plan"(plan_token) VALUES (?)').bind(PLAN_TOKENS.BUSINESS),
    db.prepare(`INSERT INTO erp_plan_change_jobs
      (id,actor_id,password_version,previous_plan,requested_plan,reason,phase,expires_at)
      VALUES ('historical-plan-change','super',1,'STANDARD','BUSINESS','fixture','COMPLETE',0)`),
    db.prepare(`INSERT INTO employees (id,employee_code,user_id,full_name,email,contact_number,designation,joining_date)
      VALUES ('employee-admin','EMP-ADM','admin','Admin','admin@example.invalid','9000000005','Manager','2026-01-01')`),
    db.prepare(`INSERT INTO clients(id,client_code,user_id,full_name,email,contact_number)
      VALUES ('client','CLIENT-1','client','Client','client@example.invalid','9000000006')`),
    db.prepare("INSERT INTO departments(id,name,code) VALUES ('fixture','Custom','CUSTOM')"),
    db.prepare("UPDATE users SET department_id='fixture' WHERE id='admin'"),
    db.prepare(`INSERT INTO projects(id,project_code,name,project_type,address,agreed_value_paise,created_by)
      VALUES ('project','X-100','Fixture Project','RESIDENTIAL','Site address',100000,'super')`),
    db.prepare(`INSERT INTO project_stages(id,project_id,name_snapshot,sequence) VALUES ('stage','project','Stage',1)`),
    db.prepare(`INSERT INTO stage_progress_photos(id,project_id,project_stage_id,r2_key,file_name,content_type,size_bytes,checksum,uploaded_by)
      VALUES ('photo','project','stage',?,'photo.png','image/png',5,'fixture','super')`).bind(photo),
    db.prepare(`INSERT INTO expenses(id,project_id,category,description,amount_paise,payment_status,expense_date,created_by,receipt_r2_key)
      VALUES ('expense','project','MATERIAL','Fixture purchase',2000,'PAID','2026-12-06','super',?)`).bind(receipt),
    db.prepare(`INSERT INTO system_settings(key,value,updated_by) VALUES ('company_branding',?,'super')`)
      .bind(JSON.stringify({ companyName: "Fixture Company", logoKey: branding, hasCustomLogo: true })),
    db.prepare("UPDATE financial_accounts SET available_paise=8000 WHERE id='company-funds'"),
    db.prepare(`INSERT INTO ledger_entries (id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,description,created_by)
      VALUES ('credit','company-funds','COMPANY_WALLET_FUNDING','CREDIT',10000,'COMPANY_WALLET_FUNDING','funding','Fixture credit','super'),
      ('debit','company-funds','SITE_EXPENSE','DEBIT',2000,'EXPENSE','expense','Fixture expense','super')`),
    db.prepare(`INSERT INTO security_audit_logs (id,actor_id,action,target_type,outcome,context_json)
      VALUES ('history','employee','EXISTING_ACTION','USER','SUCCESS','[1,2]')`),
    db.prepare(`INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id)
      VALUES ('activity','project','super','FIXTURE','PROJECT','project')`),
    db.prepare("INSERT INTO task_activity_logs (id,task_id,action,actor_id,actor_name) VALUES ('log','task','FIXTURE','super','Super')"),
    db.prepare(`INSERT INTO boq_estimates(id,reference_number,client_id,project_type,estimate_date,created_by)
      VALUES ('estimate','BOQ-1','client','Residential Building','2026-12-06','admin')`),
    db.prepare("INSERT INTO boq_sections(id,estimate_id,code,name) VALUES ('section','estimate','A','Section')"),
    db.prepare("INSERT INTO boq_items(id,section_id,item_code,name,unit,formula_type) VALUES ('item','section','A.1','Item','m','MANUAL')"),
    db.prepare("INSERT INTO boq_measurements(id,item_id,values_json) VALUES ('measurement','item','{}')"),
    db.prepare(`INSERT INTO boq_estimate_versions(id,estimate_id,version_number,reference_number,snapshot_json,finalized_at,archived_by)
      VALUES ('version','estimate',1,'BOQ-1','{}','2026-12-06','admin')`),
    db.prepare(`INSERT INTO boq_custom_library_items
      (id,category_code,category_name,item_code,name,unit,formula_type,created_by)
      VALUES ('library-admin','A','Category','A.1','Reusable item','m','MANUAL','admin'),
      ('library-super','A','Category','A.2','Owned item','m','MANUAL','super')`),
  ]);
  await documents.put(receipt, "receipt");
  await documents.put(branding, "logo");
  await documents.put(apk, "system asset");
  await documents.put(versionedApk, "approved system asset");
  await documents.put(stagedManifest, "staged release manifest");
  await documents.put("orphan/upload.bin", "unlinked operational object");
}

async function advanceToStop(id: string) {
  for (let i = 0; i < 160; i++) {
    const state = await advanceReset(context, id, "super");
    if (state.reason || state.phase === "FAILED" || state.phase === "COMPLETE") return state;
  }
  throw new Error("Reset did not complete");
}

async function businessCounts() {
  const classified = [...new Set([...RESET_DEFAULT_TABLES, ...VERIFIED_OPERATIONAL_TABLES])].sort();
  const existing = new Set((await db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all<{ name: string }>()).results.map(row => row.name));
  const tables = classified.filter(table => existing.has(table));
  const counts = Object.fromEntries(await Promise.all(tables.map(async table => [
    table,
    Number((await db.prepare(`SELECT COUNT(*) AS count FROM "${table.replaceAll('"', '""')}"`).first<{ count: number }>("count")) ?? 0),
  ])));
  return counts as Record<string, number>;
}

describe("Safe ERP reset without reset-specific backup", () => {
  beforeAll(fixture, 30_000);

  it("reproduces the original protected-estimate foreign key conflict in isolation", async () => {
    await expect(db.batch([
      db.prepare("PRAGMA defer_foreign_keys=ON"),
      db.prepare("DELETE FROM clients WHERE id='client'"),
      db.prepare("INSERT INTO erp_restore_guard(id) SELECT 0 WHERE EXISTS (SELECT 1 FROM pragma_foreign_key_check)"),
    ])).rejects.toThrow();
    expect(await db.prepare("SELECT COUNT(*) FROM clients WHERE id='client'").first<number>("COUNT(*)")).toBe(1);
  });

  it("requires authorization and does not create a reset backup", async () => {
    for (const role of ["ADMIN", "EMPLOYEE", "CLIENT"] as const) {
      expect((await app(role).active()).status).toBe(403);
      expect((await app(role).reset(body())).status).toBe(403);
    }
    expect((await app("SUPER_ADMIN").reset({ ...body(), password: "wrong" })).status).toBe(401);
  });

  it("uses the short reset lock without waiting for ordinary workspace leases", async () => {
    const started = await startReset(context, "super", crypto.randomUUID());
    expect((await advanceReset(context, started.id, "super")).phase).toBe("DATABASE");
    await db.prepare("UPDATE erp_reset_jobs SET phase='FAILED',checkpoint=? WHERE id=?")
      .bind(JSON.stringify({ reason: "fixture complete" }), started.id).run();

    await db.prepare(`INSERT INTO erp_plan_change_jobs
      (id,actor_id,password_version,previous_plan,requested_plan,reason,phase,expires_at)
      VALUES ('active-plan-change','super',1,'STANDARD','BUSINESS','active fixture','DRAINING',?)`)
      .bind(Date.now() + 60_000).run();
    await expect(startReset(context, "super", crypto.randomUUID())).rejects.toMatchObject({ code: "ERP_PLAN_CHANGE_IN_PROGRESS" });
    await db.prepare("DELETE FROM erp_plan_change_jobs WHERE id='active-plan-change'").run();
  });

  it("rolls back ownership and deletion when the database checkpoint fails, then resumes", async () => {
    const libraryBefore = await db.prepare("SELECT * FROM boq_custom_library_items WHERE id='library-admin'").first<Record<string, unknown>>();
    const superLibraryBefore = await db.prepare("SELECT * FROM boq_custom_library_items WHERE id='library-super'").first<Record<string, unknown>>();
    const started = await startReset(context, "super", crypto.randomUUID());
    expect((await advanceReset(context, started.id, "super")).phase).toBe("DATABASE");
    await db.prepare(`CREATE TRIGGER reject_reset_completion BEFORE UPDATE ON erp_reset_jobs
      WHEN NEW.phase='FILES' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`).run();
    const interrupted = await advanceReset(context, started.id, "super");
    expect(interrupted.phase).toBe("DATABASE");
    expect(interrupted.reason).toContain("Resume");
    expect(await db.prepare("SELECT created_by FROM boq_custom_library_items WHERE id='library-admin'").first("created_by")).toBe("admin");
    expect(await db.prepare("SELECT COUNT(*) FROM boq_estimates").first<number>("COUNT(*)")).toBe(1);
    expect(await db.prepare("SELECT COUNT(*) FROM clients WHERE id='client'").first<number>("COUNT(*)")).toBe(1);
    expect(await db.prepare("SELECT * FROM boq_custom_library_items WHERE id='library-admin'").first()).toEqual(libraryBefore);
    await db.prepare("DROP TRIGGER reject_reset_completion").run();
    expect((await advanceReset(context, started.id, "super")).phase).toBe("FILES");
    expect((await advanceToStop(started.id)).phase).toBe("COMPLETE");
    expect(await db.prepare("SELECT created_by FROM boq_custom_library_items WHERE id='library-admin'").first("created_by")).toBe("super");
    expect(await db.prepare("SELECT * FROM boq_custom_library_items WHERE id='library-admin'").first()).toEqual({ ...libraryBefore, created_by: "super" });
    expect(await db.prepare("SELECT created_by FROM boq_custom_library_items WHERE id='library-super'").first("created_by")).toBe("super");
    expect(await db.prepare("SELECT * FROM boq_custom_library_items WHERE id='library-super'").first()).toEqual(superLibraryBefore);
    expect(await db.prepare("SELECT COUNT(*) FROM boq_custom_library_items").first<number>("COUNT(*)")).toBe(2);
    for (const table of ["boq_estimates", "boq_estimate_versions", "boq_sections", "boq_items", "boq_measurements"]) {
      expect(await db.prepare(`SELECT COUNT(*) FROM ${table}`).first<number>("COUNT(*)"), table).toBe(0);
    }
    expect(await db.prepare("SELECT COUNT(*) FROM boq_templates").first<number>("COUNT(*)")).toBeGreaterThan(0);
    expect(await db.prepare("SELECT COUNT(*) FROM boq_template_items").first<number>("COUNT(*)")).toBeGreaterThan(0);
    expect(await db.prepare("SELECT COUNT(*) FROM users WHERE id='admin'").first<number>("COUNT(*)")).toBe(0);
    expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  }, 30_000);

  it("executes all reset stages and preserves only release artifacts and the initiating Super Admin", async () => {
    await documents.put("orphan/upload.bin", "repeat reset file");
    const beforeCounts = await businessCounts();
    const started = await startReset(context, "super", crypto.randomUUID());
    expect((await advanceReset(context, started.id, "super")).phase).toBe("DATABASE");
    const database = await advanceReset(context, started.id, "super");
    expect(database.phase).toBe("FILES");
    const broken = { list: documents.list.bind(documents), head: documents.head.bind(documents), async delete() { throw new Error("Simulated R2 outage"); } } as unknown as R2Bucket;
    const interrupted = await advanceReset({ ...context, env: { ...bindings, DOCUMENTS: broken } }, started.id, "super");
    expect(interrupted).toMatchObject({ phase: "FILES", reason: expect.stringContaining("Resume") });
    const executionStartedAt = performance.now();
    expect((await advanceToStop(started.id)).phase).toBe("COMPLETE");
    console.info(`[reset-test] five-stage execution: ${(performance.now() - executionStartedAt).toFixed(1)} ms`);
    expect(await db.prepare('SELECT plan_token FROM "Plan"').first("plan_token")).toBe(PLAN_TOKENS.BUSINESS);
    expect((await documents.list()).objects.map(object => object.key).sort()).toEqual([apk, stagedManifest, versionedApk].sort());
    expect(await db.prepare("SELECT id,role FROM users ORDER BY id").all()).toMatchObject({ results: [
      { id: "super", role: "SUPER_ADMIN" },
    ] });
    expect(await db.prepare("SELECT COUNT(*) AS count FROM ledger_entries").first("count")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS count FROM departments").first("count")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS count FROM project_types").first("count")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS count FROM employee_salary_plan_transitions").first("count")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS count FROM future_operational_records").first("count")).toBe(0);
    const afterCounts = await businessCounts();
    expect(Object.values(afterCounts).every(count => count === 0)).toBe(true);
    console.info(`[reset-test] business counts before=${JSON.stringify(beforeCounts)} after=${JSON.stringify(afterCounts)} restart=${JSON.stringify(await businessCounts())}`);
    expect(await db.prepare("SELECT actor_id FROM security_audit_logs WHERE id='history'").first("actor_id")).toBeNull();
    expect(await db.prepare("SELECT COUNT(*) AS count FROM activity_logs").first("count")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS count FROM erp_plan_change_jobs").first("count")).toBe(0);
    expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  }, 30_000);

  it("blocks concurrent authenticated, polling and scheduled writers during reset", async () => {
    const started = await startReset(context, "super", crypto.randomUUID());
    const sessionToken = "reset-status-session";
    await db.prepare(`INSERT INTO sessions
      (id,user_id,token_hash,csrf_token,expires_at,idle_expires_at,last_seen_at)
      VALUES ('reset-status-session','super',?,?,datetime('now','+1 hour'),datetime('now','+1 hour'),CURRENT_TIMESTAMP)`)
      .bind(await sha256(`${sessionToken}:${bindings.SESSION_PEPPER}`), "csrf").run();

    const blocked = await api.fetch(new Request("https://reset.test/api/expense-types"), bindings);
    expect(blocked.status).toBe(503);
    const login = await api.fetch(new Request("https://reset.test/api/auth/super-admin/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "super@example.invalid", password }),
    }), bindings);
    expect(login.status).toBe(503);
    const status = await api.fetch(new Request("https://reset.test/api/admin/reset-data/active", {
      headers: { Cookie: `tavattam_session=${sessionToken}` },
    }), bindings);
    expect(status.status).toBe(200);

    const scheduledTasks: Promise<unknown>[] = [];
    api.scheduled({} as ScheduledController, bindings, { waitUntil(task: Promise<unknown>) { scheduledTasks.push(task); } } as unknown as ExecutionContext);
    await Promise.all(scheduledTasks);
    expect(await db.prepare("SELECT COUNT(*) AS count FROM employee_salary_plan_transitions").first("count")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS count FROM login_attempts").first("count")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS count FROM sessions").first("count")).toBe(1);

    await db.prepare("UPDATE erp_reset_jobs SET phase='FAILED',checkpoint=? WHERE id=?")
      .bind(JSON.stringify({ reason: "concurrency fixture complete" }), started.id).run();
    await db.prepare("DELETE FROM sessions WHERE id='reset-status-session'").run();
  }, 30_000);
});
