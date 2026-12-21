import type { ErpResetPhase, ErpResetRecord } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { prepareSecurityAudit } from "../lib/security-audit";
import type { Env } from "../types";
import type { AuthUser } from "../types";
import { isOperationalDocument } from "./erp-document-storage";
import { hasResetSchema } from "./system-integrity.service";
import { getResettableSchemaTables, getUnclassifiedSchemaTables } from "./erp-reset-registry";

export type Job = { id: string; actor_id: string; phase: ErpResetPhase; checkpoint: string };
export type ResetWorkflowState = ErpResetRecord;
type Checkpoint = { after?: string; reason?: string; drainStartedAt?: number; planToken?: string | null };
type ResetAuditContext = { env: Env; req: { header(name: string): string | undefined }; get?: (key: "user") => AuthUser | undefined };
type SchemaObject = { name: string; tbl_name: string; type: "table" | "trigger"; sql: string };
const activePhase = "phase NOT IN ('COMPLETE','FAILED')";
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const boqDeletionOrder = ["boq_measurements", "boq_items", "boq_sections", "boq_estimate_versions", "boq_estimates"];
const selectJob = "SELECT id,actor_id,phase,checkpoint FROM erp_reset_jobs";
const logo = (key: string) => key.startsWith("branding/");

async function schema(db: D1Database) {
  const result = await db.prepare(`SELECT name,tbl_name,type,sql FROM sqlite_schema
    WHERE type IN ('table','trigger') AND sql IS NOT NULL ORDER BY type,name`).all<SchemaObject>();
  const tables = result.results.filter(row => row.type === "table").map(row => row.name);
  const unclassified = getUnclassifiedSchemaTables(tables);
  if (unclassified.length) {
    throw new ApiError(409, "SCHEMA_MISMATCH", "The database schema does not match the reset registry. Update the application and migrations before retrying.",
      { unclassified });
  }
  return { tables, triggers: result.results.filter(row => row.type === "trigger") };
}

async function audit(context: ResetAuditContext, job: Job, event: string, reason?: string) {
  return prepareSecurityAudit(context, {
    actorId: job.actor_id, action: `ERP_RESET_${event}`, targetType: "ERP_RESET", targetId: job.id,
    outcome: reason ? "FAILURE" : "SUCCESS", context: { phase: job.phase, reason: reason ?? null },
  }, `reset:${job.id}:${event}`);
}

export async function activeReset(env: Env) {
  try {
    return await env.DB.prepare(`${selectJob} WHERE ${activePhase}`).first<Job>();
  } catch (error) {
    if (/no such table: (?:main\.)?erp_reset_jobs\b/i.test(String(error))) return null;
    throw error;
  }
}

export async function latestReset(env: Env, actorId: string) {
  try {
    return await env.DB.prepare(`${selectJob} WHERE actor_id=? ORDER BY created_at DESC LIMIT 1`).bind(actorId).first<Job>();
  } catch (error) {
    if (/no such table: (?:main\.)?erp_reset_jobs\b/i.test(String(error))) return null;
    throw error;
  }
}

async function getJob(db: D1Database, id: string) {
  const job = await db.prepare(`${selectJob} WHERE id=?`).bind(id).first<Job>();
  if (!job) throw new ApiError(404, "RESET_NOT_FOUND", "Reset operation not found.");
  return job;
}

export async function resetState(env: Env, job: Job): Promise<ErpResetRecord> {
  const state = JSON.parse(job.checkpoint) as Checkpoint;
  return {
    id: job.id,
    phase: job.phase,
    reason: state.reason,
    elapsedMs: state.drainStartedAt ? Math.max(0, Date.now() - state.drainStartedAt) : undefined,
    activeRequests: undefined,
    earliestRequestExpiry: undefined,
  };
}

export async function startReset(context: ResetAuditContext, actorId: string, requestId: string) {
  const { DB: db } = context.env;
  if (!await hasResetSchema(db)) throw new ApiError(503, "RESET_MIGRATION_REQUIRED", "Safe Reset Data requires migration 0111.");
  const prior = await db.prepare(`${selectJob} WHERE request_id=? AND actor_id=?`).bind(requestId, actorId).first<Job>();
  if (prior) return resetState(context.env, prior);
  await schema(db);
  if (!await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='view' AND name='erp_owner_unclassified_admins'").first()) {
    throw new ApiError(503, "OWNER_MIGRATION_REQUIRED", "Safe reset requires migration 0112.");
  }
  if (await db.prepare("SELECT 1 FROM erp_owner_unclassified_admins LIMIT 1").first()) {
    throw new ApiError(409, "UNCLASSIFIED_ADMIN_ACCOUNTS", "Review standalone Admin accounts before resetting. Their intended role could not be determined.");
  }
  if (await db.prepare("SELECT 1 FROM erp_plan_change_jobs WHERE phase='DRAINING' AND expires_at>unixepoch()*1000 LIMIT 1").first()) {
    throw new ApiError(409, "ERP_PLAN_CHANGE_IN_PROGRESS", "A plan change is active. Complete or cancel it before resetting ERP data.");
  }
  const drainStartedAt = Date.now();
  const job: Job = { id: crypto.randomUUID(), actor_id: actorId, phase: "DRAINING", checkpoint: JSON.stringify({ drainStartedAt }) };
  try {
    await db.batch([
      db.prepare(`INSERT INTO erp_reset_jobs(id,actor_id,request_id,phase,checkpoint)
        VALUES (?,?,?,?,json_object('drainStartedAt',?,'planToken',(SELECT plan_token FROM "Plan" LIMIT 1)))`)
        .bind(job.id, actorId, requestId, job.phase, drainStartedAt),
      await audit(context, job, "STARTED"),
    ]);
  } catch (error) {
    if (/UNIQUE constraint failed|ERP_RESTORE_IN_PROGRESS|ERP_PLAN_CHANGE_IN_PROGRESS/i.test(String(error))) {
      const retry = await db.prepare(`${selectJob} WHERE request_id=? AND actor_id=?`).bind(requestId, actorId).first<Job>();
      if (retry) return resetState(context.env, retry);
      throw new ApiError(409, "RESET_IN_PROGRESS", "A reset is already in progress.");
    }
    throw error;
  }
  return resetState(context.env, job);
}

function transition(db: D1Database, job: Job, lease: string, phase: ErpResetPhase, checkpoint: Checkpoint) {
  return db.prepare(`UPDATE erp_reset_jobs SET phase=?,checkpoint=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND phase=? AND lease_id=?`)
    .bind(phase, JSON.stringify(checkpoint), job.id, job.phase, lease);
}

function guardResetLease(db: D1Database, job: Job, lease: string) {
  return db.prepare(`INSERT INTO erp_restore_guard(id) SELECT CASE WHEN EXISTS (
    SELECT 1 FROM erp_reset_jobs WHERE id=? AND phase=? AND lease_id=?) THEN 1 ELSE 0 END`)
    .bind(job.id, job.phase, lease);
}

async function resetDatabase(context: ResetAuditContext, job: Job, lease: string) {
  const { DB: db } = context.env;
  const checkpoint = JSON.parse(job.checkpoint) as Checkpoint;
  const { tables, triggers } = await schema(db);
  const clear = getResettableSchemaTables(tables);
  const changedTables = new Set([...clear, "boq_custom_library_items", "users", "security_audit_logs", "activity_logs", "user_module_permissions", "sessions"]);
  // Suspend application triggers inside this single transaction only, as in restore.
  // This includes immutable ledger guards and derived-record writers. A rollback restores them.
  const guards = triggers.filter(trigger => changedTables.has(trigger.tbl_name) && !trigger.name.startsWith("erp_reset_"));
  await db.batch([
    db.prepare("PRAGMA defer_foreign_keys=ON"),
    db.prepare(`INSERT INTO erp_restore_guard(id) SELECT CASE WHEN EXISTS (
      SELECT 1 FROM erp_reset_jobs WHERE id=? AND phase='DATABASE' AND lease_id=?
      )
      THEN 1 ELSE 0 END`).bind(job.id, lease),
    ...guards.map(trigger => db.prepare(`DROP TRIGGER ${quote(trigger.name)}`)),
    db.prepare(`UPDATE security_audit_logs SET context_json=json_set(
      CASE WHEN json_valid(context_json) THEN
        CASE WHEN json_type(context_json)='object' THEN context_json ELSE json_object('preResetContext',context_json) END
      ELSE json_object('preResetContext',context_json) END,
      '$.preResetActorId', actor_id), actor_id=NULL
      WHERE actor_id IS NOT NULL AND actor_id <> ?`).bind(job.actor_id),
    db.prepare("DELETE FROM sessions"),
    db.prepare("DELETE FROM user_module_permissions"),
    db.prepare("UPDATE boq_custom_library_items SET created_by=? WHERE created_by<>?").bind(job.actor_id, job.actor_id),
    db.prepare(`UPDATE users SET department=NULL,department_id=NULL,avatar_url=NULL,avatar_r2_key=NULL,address=NULL,
      emergency_contact_number=NULL,bank_account_holder_name=NULL,bank_account_number=NULL,bank_name=NULL,
      bank_ifsc_code=NULL,bank_branch_name=NULL WHERE id=?`).bind(job.actor_id),
    ...boqDeletionOrder
      .filter(table => clear.includes(table)).map(table => db.prepare(`DELETE FROM ${quote(table)}`)),
    ...clear.filter(table => !boqDeletionOrder.includes(table))
      .map(table => db.prepare(`DELETE FROM ${quote(table)}`)),
    db.prepare("DELETE FROM system_settings"),
    db.prepare("DELETE FROM users WHERE id <> ?").bind(job.actor_id),
    ...guards.map(trigger => db.prepare(trigger.sql)),
    db.prepare("INSERT INTO erp_restore_guard(id) SELECT 0 WHERE EXISTS (SELECT 1 FROM pragma_foreign_key_check)"),
    db.prepare("DELETE FROM erp_restore_guard WHERE id=1"),
    transition(db, job, lease, "FILES", { planToken: checkpoint.planToken }),
  ]);
}

async function clearFiles(env: Env, job: Job, lease: string, state: Checkpoint) {
  const branding = job.phase === "BRANDING";
  const page = await env.DOCUMENTS.list({ limit: 100, startAfter: state.after });
  const keys = page.objects.filter(object => isOperationalDocument(object.key) && logo(object.key) === branding).map(object => object.key);
  if (keys.length) {
    const ownsStep = await env.DB.prepare("SELECT 1 FROM erp_reset_jobs WHERE id=? AND phase=? AND lease_id=?")
      .bind(job.id, job.phase, lease).first();
    if (!ownsStep) return;
    await env.DOCUMENTS.delete(keys);
  }
  for (const key of keys) if (await env.DOCUMENTS.head(key)) {
    throw new ApiError(503, "RESET_FILE_NOT_REMOVED", "An operational file could not be removed. Check storage permissions and resume.");
  }
  if (page.truncated) {
    await transition(env.DB, job, lease, job.phase, { ...state, after: page.objects.at(-1)!.key }).run();
  } else if (!branding) {
    await transition(env.DB, job, lease, "BRANDING", { planToken: state.planToken }).run();
  } else {
    await env.DB.batch([
      guardResetLease(env.DB, job, lease),
      env.DB.prepare("DELETE FROM system_settings WHERE key='company_branding'"),
      transition(env.DB, job, lease, "DEFAULTS", { planToken: state.planToken }),
      env.DB.prepare("DELETE FROM erp_restore_guard WHERE id=1"),
    ]);
  }
}

async function verifyReset(context: ResetAuditContext, job: Job, lease: string, state: Checkpoint) {
  const { DB: db, DOCUMENTS: documents } = context.env;
  const page = await documents.list({ limit: 100, startAfter: state.after });
  if (page.objects.some(object => isOperationalDocument(object.key))) {
    throw new ApiError(409, "RESET_FILES_REMAIN", "Operational files are still present. Check the DOCUMENTS binding and resolve unexpected files before resuming.");
  }
  if (page.truncated) {
    await transition(db, job, lease, "VERIFY", { ...state, after: page.objects.at(-1)!.key }).run();
    return;
  }
  const { tables } = await schema(db);
  const emptyTables = getResettableSchemaTables(tables);
  const checkNames = [...emptyTables, "super-admin", "foreign-keys", "quick-check", "Plan"];
  const results = await db.batch<{ ok: number }>([
    ...emptyTables.map(table =>
      db.prepare(`SELECT NOT EXISTS(SELECT 1 FROM ${quote(table)} LIMIT 1) AS ok`)),
    db.prepare(`SELECT EXISTS (SELECT 1 FROM users WHERE role='SUPER_ADMIN' AND id=? AND is_active=1)
      AND NOT EXISTS (SELECT 1 FROM users WHERE id<>?) AS ok`).bind(job.actor_id, job.actor_id),
    db.prepare("SELECT NOT EXISTS (SELECT 1 FROM pragma_foreign_key_check) AS ok"),
    db.prepare("SELECT COUNT(*)=1 AND MIN(quick_check)='ok' AS ok FROM pragma_quick_check"),
    db.prepare('SELECT CASE WHEN (SELECT plan_token FROM "Plan" LIMIT 1)=? THEN 1 ELSE 0 END AS ok').bind(state.planToken ?? null),
  ]);
  if (results.some(result => result.results[0]?.ok !== 1)) {
    const failedChecks = results.map((result, index) => result.results[0]?.ok === 1 ? null : checkNames[index]).filter((name): name is string => name !== null);
    throw new ApiError(409, "RESET_VERIFICATION_FAILED", `Reset verification failed for: ${failedChecks.join(", ")}.`);
  }
  await db.batch([
    guardResetLease(db, job, lease),
    transition(db, job, lease, "COMPLETE", {}),
    await audit(context, job, "COMPLETED"),
    db.prepare("DELETE FROM erp_restore_guard WHERE id=1"),
  ]);
}

export async function advanceReset(context: ResetAuditContext, id: string, actorId: string) {
  const { env } = context;
  if (!await hasResetSchema(env.DB)) throw new ApiError(503, "RESET_MIGRATION_REQUIRED", "Safe Reset Data requires migration 0111.");
  const job = await getJob(env.DB, id);
  if (job.actor_id !== actorId) throw new ApiError(403, "RESET_OWNER_REQUIRED", "Only the Super Admin who started this reset can advance it.");
  if (job.phase === "COMPLETE" || job.phase === "FAILED") return resetState(env, job);

  const lease = crypto.randomUUID();
  const now = Date.now();
  const claim = await env.DB.prepare(`UPDATE erp_reset_jobs SET lease_id=?,lease_until=?
    WHERE id=? AND phase=? AND (lease_until IS NULL OR lease_until<=?)`).bind(lease, now + 120_000, id, job.phase, now).run();
  if (!claim.meta.changes) throw new ApiError(409, "RESET_STEP_BUSY", "A reset step is already running. Retry in a moment.");
  const state = JSON.parse(job.checkpoint) as Checkpoint;
  delete state.reason;
  try {
    if (job.phase === "DRAINING") {
      // The unique active-reset index is the short reset-specific concurrency
      // safeguard. Do not wait on ordinary request leases or enter global
      // maintenance mode; in-flight writes either commit before this step or
      // fail their normal transaction and can be retried after completion.
      await transition(env.DB, job, lease, "DATABASE", { planToken: state.planToken }).run();
    } else if (job.phase === "DATABASE") {
      await resetDatabase(context, job, lease);
    } else if (job.phase === "FILES" || job.phase === "BRANDING") {
      await clearFiles(env, job, lease, state);
    } else if (job.phase === "DEFAULTS") {
      await env.DB.batch([
        guardResetLease(env.DB, job, lease),
        transition(env.DB, job, lease, "VERIFY", { planToken: state.planToken }),
        env.DB.prepare("DELETE FROM erp_restore_guard WHERE id=1"),
      ]);
    } else if (job.phase === "VERIFY") {
      await verifyReset(context, job, lease, state);
    }
  } catch (error) {
    const current = await getJob(env.DB, id);
    if (current.phase !== job.phase) return resetState(env, current);
    const code = error instanceof ApiError ? error.code : "RESET_STEP_INTERRUPTED";
    const reason = error instanceof ApiError ? error.message : "The reset step was interrupted. Resume to retry from the last checkpoint.";
    // Schema/verification failures are terminal for this workflow instance,
    // but the persisted checkpoint remains available to a fresh, explicitly
    // confirmed retry.  Leaving these states active made the UI show an
    // endless "Reset in progress" state after a deterministic verification
    // failure.
    const abort = code === "SCHEMA_MISMATCH" || code === "RESET_VERIFICATION_FAILED";
    // Keep retryable interruptions in the checkpoint so the Workflow can resume
    // the same idempotent stage without replaying completed work.
    await env.DB.batch([
      transition(env.DB, job, lease, abort ? "FAILED" : job.phase, { ...state, reason }),
      ...(abort || job.phase !== "DATABASE" ? [await audit(context, job, abort ? "FAILED" : `INTERRUPTED_${job.phase}`, code)] : []),
    ]);
  } finally {
    await env.DB.prepare("UPDATE erp_reset_jobs SET lease_id=NULL,lease_until=NULL WHERE id=? AND lease_id=?").bind(id, lease).run();
  }
  return resetState(env, await getJob(env.DB, id));
}

/** Internal trusted continuation used only by the bound reset Workflow. */
export async function advanceResetFromWorkflow(context: ResetAuditContext, id: string) {
  const job = await getJob(context.env.DB, id);
  return advanceReset(context, id, job.actor_id);
}

export async function failResetScheduling(context: ResetAuditContext, id: string, reason: string) {
  const job = await getJob(context.env.DB, id);
  if (job.phase !== "DRAINING") return;
  const lease = crypto.randomUUID();
  const claimed = await context.env.DB.prepare(`UPDATE erp_reset_jobs SET lease_id=?,lease_until=?
    WHERE id=? AND phase='DRAINING' AND lease_id IS NULL`).bind(lease, Date.now() + 120_000, id).run();
  if (!claimed.meta.changes) return;
  await context.env.DB.batch([
    transition(context.env.DB, job, lease, "FAILED", { reason }),
    await audit(context, job, "FAILED", "RESET_ORCHESTRATION_UNAVAILABLE"),
  ]);
  await context.env.DB.prepare("UPDATE erp_reset_jobs SET lease_id=NULL,lease_until=NULL WHERE id=? AND lease_id=?").bind(id, lease).run();
}
