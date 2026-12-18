import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { activateProject } from "./project-activation.service";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY);
    CREATE TABLE projects(id TEXT PRIMARY KEY,status TEXT,approved_at TEXT,updated_at TEXT);
    CREATE TABLE project_stages(id TEXT PRIMARY KEY,project_id TEXT,sequence INTEGER,status TEXT,updated_at TEXT);
    CREATE TABLE project_sub_stages(id TEXT PRIMARY KEY,project_stage_id TEXT,sequence INTEGER,status TEXT,updated_at TEXT);
    CREATE TABLE approval_requests(id TEXT PRIMARY KEY,project_id TEXT,type TEXT,status TEXT,decided_by TEXT,decided_at TEXT,decision_notes TEXT);
    CREATE TABLE activity_logs(id TEXT PRIMARY KEY,project_id TEXT,actor_id TEXT,action_type TEXT,target_type TEXT,target_id TEXT,notes TEXT,after_json TEXT);
    CREATE TABLE project_activation_records(project_id TEXT PRIMARY KEY,activated_by TEXT,activation_source TEXT,activated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO users VALUES('approver');
  `);
  const db = {
    prepare(query: string): any { return { query, bindings: [], bind(...bindings: unknown[]) { const n=Object.create(this); n.bindings=bindings; return n; }, async first<T>() { return (sqlite.prepare(this.query).get(...this.bindings) as T) ?? null; } }; },
    async batch(statements: any[]) { sqlite.exec("BEGIN"); try { const out=statements.map((s) => { const result=sqlite.prepare(s.query).run(...s.bindings); return { success:true, meta:{ changes:Number(result.changes) } }; }); sqlite.exec("COMMIT"); return out; } catch (error) { sqlite.exec("ROLLBACK"); throw error; } },
  } as unknown as D1Database;
  return { sqlite, db };
}

describe("project activation", () => {
  it("unlocks exactly the first stage and sub-stage from client approval", async () => {
    const status = "AWAITING_CLIENT_APPROVAL" as const;
    const { sqlite, db } = fixture();
    sqlite.exec(`INSERT INTO projects VALUES('p','${status}',NULL,NULL);
      INSERT INTO project_stages VALUES('s1','p',1,'LOCKED',NULL),('s2','p',2,'LOCKED',NULL);
      INSERT INTO project_sub_stages VALUES('ss1','s1',1,'LOCKED',NULL),('ss2','s1',2,'LOCKED',NULL);`);
    await expect(activateProject(db, { projectId:"p", actorId:"approver", expectedStatus:status, source:"TEST", reason:"Approved" })).resolves.toMatchObject({ status:"ACTIVE" });
    expect(sqlite.prepare("SELECT status FROM project_stages WHERE id='s1'").get()).toMatchObject({ status:"ACTIVE" });
    expect(sqlite.prepare("SELECT status FROM project_stages WHERE id='s2'").get()).toMatchObject({ status:"LOCKED" });
    expect(sqlite.prepare("SELECT status FROM project_sub_stages WHERE id='ss1'").get()).toMatchObject({ status:"ACTIVE" });
    expect(sqlite.prepare("SELECT status FROM project_sub_stages WHERE id='ss2'").get()).toMatchObject({ status:"LOCKED" });
    await expect(activateProject(db, { projectId:"p", actorId:"approver", expectedStatus:status, source:"TEST", reason:"Again" })).rejects.toMatchObject({ code:"PROJECT_ACTIVATION_CONFLICT" });
  });
});
