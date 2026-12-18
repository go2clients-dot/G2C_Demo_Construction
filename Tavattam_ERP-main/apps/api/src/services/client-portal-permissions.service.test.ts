import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { clientPortalPermissionKeys } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import {
  removeProjectClientPermissionOverrides,
  resolveClientPortalPermission,
  setClientPortalPermissionDefaults,
  setProjectClientPermissionOverrides,
} from "./client-portal-permissions.service";

function createD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
  sqlite.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, is_active INTEGER DEFAULT 1);
    CREATE TABLE clients (id TEXT PRIMARY KEY, user_id TEXT);
    CREATE TABLE projects (id TEXT PRIMARY KEY, status TEXT DEFAULT 'ACTIVE', internal_approved_at TEXT, internal_approved_by TEXT, updated_at TEXT);
    CREATE TABLE project_clients (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      is_primary INTEGER DEFAULT 0,
      PRIMARY KEY(project_id,client_id)
    );
    CREATE TABLE approval_requests (id TEXT PRIMARY KEY, project_id TEXT, document_version_id TEXT, type TEXT, status TEXT DEFAULT 'PENDING', requested_by TEXT, assigned_approver_id TEXT, notes TEXT, decided_by TEXT, decided_at TEXT, decision_notes TEXT);
    CREATE TABLE notifications (id TEXT PRIMARY KEY, user_id TEXT, project_id TEXT, type TEXT, read_at TEXT);
    CREATE TABLE activity_logs (id TEXT PRIMARY KEY, project_id TEXT, actor_id TEXT, action_type TEXT, target_type TEXT, target_id TEXT, notes TEXT, after_json TEXT);
    CREATE TABLE stage_completion_submissions (id TEXT PRIMARY KEY, project_id TEXT, project_stage_id TEXT, project_sub_stage_id TEXT, status TEXT);
    CREATE TABLE project_stages (id TEXT PRIMARY KEY, status TEXT, updated_at TEXT);
    CREATE TABLE project_sub_stages (id TEXT PRIMARY KEY, status TEXT, updated_at TEXT);
    CREATE TABLE project_employee_assignments (project_id TEXT, employee_id TEXT, role TEXT, removed_at TEXT, assigned_at TEXT);
    CREATE TABLE employees (id TEXT PRIMARY KEY, user_id TEXT);
    CREATE TABLE security_audit_logs (
      id TEXT PRIMARY KEY, actor_id TEXT, action TEXT NOT NULL, target_type TEXT NOT NULL,
      target_id TEXT, outcome TEXT NOT NULL, ip_hash TEXT, context_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
    );
    INSERT INTO users(id) VALUES ('admin'),('employee');
    INSERT INTO clients(id,user_id) VALUES ('legacy-client','employee'),('other-client',NULL);
    INSERT INTO projects(id) VALUES ('project-a'),('project-b');
    INSERT INTO project_clients(project_id,client_id,is_primary) VALUES ('project-a','legacy-client',1),('project-b','other-client',1);
  `);
  const migration = readFileSync(resolve(process.cwd(), "packages/database/migrations/0050_client_portal_permissions.sql"), "utf8");
  for (const statement of migration.split("--> statement-breakpoint")) {
    if (statement.trim()) sqlite.exec(statement.trim());
  }
  const reconciliationMigration = readFileSync(resolve(process.cwd(), "packages/database/migrations/0055_permission_reconciliation.sql"), "utf8");
  for (const statement of reconciliationMigration.split("--> statement-breakpoint")) {
    if (statement.trim()) sqlite.exec(statement.trim());
  }
  const db = {
    raw: sqlite,
    prepare(query: string): any {
      return {
        query,
        bindings: [] as unknown[],
        bind(...bindings: unknown[]) {
          const next = Object.create(this);
          next.bindings = bindings;
          return next;
        },
        async first<T>() { return (sqlite.prepare(this.query).get(...this.bindings) as T | undefined) ?? null; },
        async all<T>() { return { results: sqlite.prepare(this.query).all(...this.bindings) as T[] }; },
        async run() {
          const result = sqlite.prepare(this.query).run(...this.bindings);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
    },
    async batch(statements: any[]) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => {
          const result = sqlite.prepare(statement.query).run(...statement.bindings);
          return { success: true, meta: { changes: Number(result.changes) } };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { db: db as unknown as D1Database, sqlite };
}

const admin = { id: "admin", role: "ADMIN" as const, permissions: ["users.update"] as any };
const unauthorized = { id: "employee", role: "EMPLOYEE" as const, permissions: ["users.update"] as any };

describe("client portal permission foundation", () => {
  let db: D1Database;
  let sqlite: DatabaseSync;

  beforeEach(() => ({ db, sqlite } = createD1()));

  it("backfills existing clients and creates defaults for new clients", () => {
    const existing = sqlite.prepare("SELECT COUNT(*) count FROM client_portal_permissions WHERE client_id='legacy-client'").get() as any;
    expect(existing.count).toBe(clientPortalPermissionKeys.length);
    sqlite.exec("INSERT INTO clients(id) VALUES ('new-client')");
    const created = sqlite.prepare("SELECT COUNT(*) count FROM client_portal_permissions WHERE client_id='new-client' AND enabled=1").get() as any;
    expect(created.count).toBe(clientPortalPermissionKeys.length);
  });

  it("uses the compatibility default when a legacy default row is absent", async () => {
    sqlite.exec("DELETE FROM client_portal_permissions WHERE client_id='legacy-client' AND permission_key='project_details'");
    await expect(resolveClientPortalPermission(db, { clientId: "legacy-client", key: "project_details" }))
      .resolves.toMatchObject({ enabled: true, source: "COMPATIBILITY_DEFAULT" });
  });

  it("preserves compatibility while migration tables are temporarily absent", async () => {
    sqlite.exec("DROP TABLE project_client_permission_overrides; DROP TABLE client_portal_permissions");
    await expect(resolveClientPortalPermission(db, { clientId: "legacy-client", projectId: "project-a", key: "project_details" }))
      .resolves.toMatchObject({ enabled: true, source: "COMPATIBILITY_DEFAULT" });
  });

  it("fails closed when permission storage is only partially available", async () => {
    sqlite.exec("DROP TABLE project_client_permission_overrides");
    await expect(resolveClientPortalPermission(db, { clientId: "legacy-client", projectId: "project-a", key: "project_details" }))
      .rejects.toMatchObject({ status: 503, code: "CLIENT_PERMISSION_SCHEMA_INCOMPLETE" });
  });

  it("reads permission changes from the database on every resolution", async () => {
    await expect(resolveClientPortalPermission(db, { clientId: "legacy-client", projectId: "project-a", key: "gallery_images" }))
      .resolves.toMatchObject({ enabled: true });
    sqlite.exec("UPDATE client_portal_permissions SET enabled=0 WHERE client_id='legacy-client' AND permission_key='gallery_images'");
    await expect(resolveClientPortalPermission(db, { clientId: "legacy-client", projectId: "project-a", key: "gallery_images" }))
      .resolves.toMatchObject({ enabled: false, source: "CLIENT_DEFAULT" });
  });

  it("applies project override precedence and restores inheritance", async () => {
    await setClientPortalPermissionDefaults(db, admin, "legacy-client", { stage_redo_request: false });
    await setProjectClientPermissionOverrides(db, admin, "project-a", "legacy-client", { stage_redo_request: true });
    await expect(resolveClientPortalPermission(db, { clientId: "legacy-client", projectId: "project-a", key: "stage_redo_request" }))
      .resolves.toMatchObject({ enabled: true, source: "PROJECT_OVERRIDE" });
    await removeProjectClientPermissionOverrides(db, admin, "project-a", "legacy-client", ["stage_redo_request"]);
    await expect(resolveClientPortalPermission(db, { clientId: "legacy-client", projectId: "project-a", key: "stage_redo_request" }))
      .resolves.toMatchObject({ enabled: false, source: "CLIENT_DEFAULT" });
  });

  it("rejects unknown keys and dependency violations", async () => {
    await expect(resolveClientPortalPermission(db, { clientId: "legacy-client", key: "unknown" }))
      .rejects.toMatchObject({ code: "CLIENT_PERMISSION_KEY_INVALID" });
    await expect(setClientPortalPermissionDefaults(db, admin, "legacy-client", { project_details: false }))
      .rejects.toMatchObject({ code: "CLIENT_PERMISSION_DEPENDENCY_INVALID" });
  });

  it("validates project ownership independently of permission values", async () => {
    await expect(resolveClientPortalPermission(db, { clientId: "legacy-client", projectId: "project-b", key: "project_details" }))
      .rejects.toMatchObject({ code: "CLIENT_PROJECT_ACCESS_DENIED" });
  });

  it("requires an authorized internal administrator and records changes", async () => {
    await expect(setClientPortalPermissionDefaults(db, unauthorized, "legacy-client", { stage_redo_request: false }))
      .rejects.toBeInstanceOf(ApiError);
    await setClientPortalPermissionDefaults(db, admin, "legacy-client", { stage_redo_request: false });
    const row = sqlite.prepare("SELECT changed_by changedBy FROM client_portal_permissions WHERE client_id='legacy-client' AND permission_key='stage_redo_request'").get() as any;
    const audit = sqlite.prepare("SELECT action FROM security_audit_logs WHERE target_id='legacy-client'").get() as any;
    expect(row.changedBy).toBe("admin");
    expect(audit.action).toBe("CLIENT_PORTAL_DEFAULTS_UPDATED");
  });

  it("can safely re-run the migration", () => {
    const migration = readFileSync(resolve(process.cwd(), "packages/database/migrations/0050_client_portal_permissions.sql"), "utf8");
    for (const statement of migration.split("--> statement-breakpoint")) {
      if (statement.trim()) sqlite.exec(statement.trim());
    }
    const count = sqlite.prepare("SELECT COUNT(*) count FROM client_portal_permissions WHERE client_id='legacy-client'").get() as any;
    expect(count.count).toBe(clientPortalPermissionKeys.length);
  });

  it("withdraws pending project approval without activating and preserves internal history in reconciliation", async () => {
    sqlite.exec(`
      UPDATE projects SET status='AWAITING_CLIENT_APPROVAL',internal_approved_at='2026-11-01',internal_approved_by='admin' WHERE id='project-a';
      INSERT INTO approval_requests(id,project_id,type,status,requested_by,assigned_approver_id,notes) VALUES ('project-request','project-a','INITIAL_PROJECT_APPROVAL','PENDING','admin','employee','Client decision');
      INSERT INTO notifications(id,user_id,project_id,type) VALUES ('project-note','employee','project-a','PROJECT_CLIENT_APPROVAL_REQUIRED');
    `);
    await setClientPortalPermissionDefaults(db, admin, "legacy-client", { project_approval: false });
    expect(sqlite.prepare("SELECT status,internal_approved_at internalApprovedAt FROM projects WHERE id='project-a'").get())
      .toEqual({ status: "AWAITING_CLIENT_APPROVAL", internalApprovedAt: "2026-11-01" });
    expect(sqlite.prepare("SELECT status,decision_notes decisionNotes FROM approval_requests WHERE id='project-request'").get())
      .toMatchObject({ status: "CANCELLED" });
    expect(sqlite.prepare("SELECT read_at readAt FROM notifications WHERE id='project-note'").get()).toMatchObject({ readAt: expect.any(String) });
    expect(sqlite.prepare("SELECT previous_workflow_status previousStatus,resulting_workflow_status resultingStatus FROM client_permission_reconciliations WHERE affected_request_id='project-request'").get())
      .toEqual({ previousStatus: "PENDING", resultingStatus: "CANCELLED" });
  });

  it("returns pending stage and sub-stage client approvals to internal review while preserving redo requests", async () => {
    sqlite.exec(`
      INSERT INTO project_stages(id,status) VALUES ('stage-a','AWAITING_CLIENT_APPROVAL'),('stage-redo','PENDING_REDO_REVIEW');
      INSERT INTO project_sub_stages(id,status) VALUES ('sub-a','AWAITING_CLIENT_APPROVAL');
      INSERT INTO stage_completion_submissions(id,project_id,project_stage_id,project_sub_stage_id,status)
        VALUES ('stage-request','project-a','stage-a','sub-a','AWAITING_CLIENT_APPROVAL'),('redo-request','project-a','stage-redo',NULL,'PENDING_REDO_REVIEW');
      INSERT INTO notifications(id,user_id,project_id,type) VALUES ('stage-note','employee','project-a','STAGE_CLIENT_APPROVAL_REQUIRED');
    `);
    await setClientPortalPermissionDefaults(db, admin, "legacy-client", { stage_approval: false, stage_redo_request: false });
    expect(sqlite.prepare("SELECT status FROM stage_completion_submissions WHERE id='stage-request'").get()).toEqual({ status: "AWAITING_APPROVAL" });
    expect(sqlite.prepare("SELECT status FROM project_stages WHERE id='stage-a'").get()).toEqual({ status: "AWAITING_ADMIN_APPROVAL" });
    expect(sqlite.prepare("SELECT status FROM project_sub_stages WHERE id='sub-a'").get()).toEqual({ status: "AWAITING_ADMIN_APPROVAL" });
    expect(sqlite.prepare("SELECT status FROM stage_completion_submissions WHERE id='redo-request'").get()).toEqual({ status: "PENDING_REDO_REVIEW" });
  });

  it("supersedes pending client document approval with recoverable internal review", async () => {
    sqlite.exec(`
      INSERT INTO approval_requests(id,project_id,document_version_id,type,status,requested_by,assigned_approver_id,notes)
        VALUES ('doc-request','project-a','version-a','DOCUMENT_APPROVAL','PENDING','admin','employee','Review drawing');
      INSERT INTO approval_requests(id,project_id,document_version_id,type,status,requested_by,assigned_approver_id,notes)
        VALUES ('change-request','project-a','version-a','CHANGE_REQUEST','PENDING','employee','admin','Preserve this change request');
      INSERT INTO notifications(id,user_id,project_id,type) VALUES ('doc-note','employee','project-a','DOCUMENT_CLIENT_APPROVAL_REQUIRED');
    `);
    await setClientPortalPermissionDefaults(db, admin, "legacy-client", { document_drawing_approval: false });
    const withdrawn = sqlite.prepare("SELECT status,superseded_by_request_id successor FROM approval_requests WHERE id='doc-request'").get() as any;
    expect(withdrawn).toMatchObject({ status: "CANCELLED", successor: expect.any(String) });
    expect(sqlite.prepare("SELECT status,assigned_approver_id approver FROM approval_requests WHERE id=?").get(withdrawn.successor))
      .toEqual({ status: "PENDING", approver: null });
    expect(sqlite.prepare("SELECT status FROM approval_requests WHERE id='change-request'").get()).toEqual({ status: "PENDING" });
  });

  it("restored inheritance reconciles only the project whose effective override changes", async () => {
    sqlite.exec(`
      INSERT INTO projects(id,status) VALUES ('project-c','ACTIVE');
      INSERT INTO project_clients(project_id,client_id,is_primary) VALUES ('project-c','legacy-client',1);
      UPDATE client_portal_permissions SET enabled=0 WHERE client_id='legacy-client' AND permission_key IN ('stage_approval','stage_redo_request');
      INSERT INTO project_client_permission_overrides(project_id,client_id,permission_key,enabled,changed_by) VALUES ('project-a','legacy-client','stage_approval',1,'admin');
      INSERT INTO project_client_permission_overrides(project_id,client_id,permission_key,enabled,changed_by) VALUES ('project-c','legacy-client','stage_approval',1,'admin');
      INSERT INTO project_stages(id,status) VALUES ('stage-override','AWAITING_CLIENT_APPROVAL');
      INSERT INTO stage_completion_submissions(id,project_id,project_stage_id,status) VALUES ('override-request','project-a','stage-override','AWAITING_CLIENT_APPROVAL');
    `);
    await removeProjectClientPermissionOverrides(db, admin, "project-a", "legacy-client", ["stage_approval"]);
    expect(sqlite.prepare("SELECT status FROM stage_completion_submissions WHERE id='override-request'").get()).toEqual({ status: "AWAITING_APPROVAL" });
    expect(sqlite.prepare("SELECT enabled FROM project_client_permission_overrides WHERE project_id='project-c' AND permission_key='stage_approval'").get()).toEqual({ enabled: 1 });
  });

  it("re-enables permissions for future actions without recreating requests or changing payments", async () => {
    sqlite.exec(`
      UPDATE client_portal_permissions SET enabled=0 WHERE client_id='legacy-client' AND permission_key IN ('project_approval','view_payment_requests');
      CREATE TABLE payment_requests (id TEXT PRIMARY KEY,status TEXT);
      INSERT INTO payment_requests VALUES ('payment-pending','PENDING');
    `);
    await setClientPortalPermissionDefaults(db, admin, "legacy-client", { project_approval: true, view_payment_requests: true });
    expect(sqlite.prepare("SELECT COUNT(*) count FROM approval_requests").get()).toEqual({ count: 0 });
    expect(sqlite.prepare("SELECT status FROM payment_requests WHERE id='payment-pending'").get()).toEqual({ status: "PENDING" });
  });

  it("protects duplicate concurrent reconciliation of the same pending request", async () => {
    sqlite.exec(`
      INSERT INTO project_stages(id,status) VALUES ('stage-concurrent','AWAITING_CLIENT_APPROVAL');
      INSERT INTO stage_completion_submissions(id,project_id,project_stage_id,status)
        VALUES ('concurrent-request','project-a','stage-concurrent','AWAITING_CLIENT_APPROVAL');
    `);
    await Promise.allSettled([
      setClientPortalPermissionDefaults(db, admin, "legacy-client", { stage_approval: false, stage_redo_request: false }),
      setClientPortalPermissionDefaults(db, admin, "legacy-client", { stage_approval: false, stage_redo_request: false }),
    ]);
    expect(sqlite.prepare("SELECT status FROM stage_completion_submissions WHERE id='concurrent-request'").get()).toEqual({ status: "AWAITING_APPROVAL" });
    expect(sqlite.prepare("SELECT COUNT(*) count FROM client_permission_reconciliations WHERE affected_request_id='concurrent-request'").get()).toEqual({ count: 1 });
  });
});
