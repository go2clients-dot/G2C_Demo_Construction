import { getKolkataTodayIso, type PlanType } from "@tavattam/shared";
import { verifyPassword } from "../lib/crypto";
import { ApiError } from "../lib/http";
import { prepareSecurityAudit, writeSecurityAudit } from "../lib/security-audit";
import { hasPlanChangeSchema } from "./system-integrity.service";
import { readPlanChangeDependencies } from "./plan-change-preview.service";
import { PLAN_TOKENS, validateActivePlan } from "./plan-validator.service";
import type { Env } from "../types";

type AuditContext = { env: Env; req: { header(name: string): string | undefined } };
type Phase = "DRAINING" | "COMPLETE" | "FAILED" | "CANCELLED";
type Job = { id: string; actor_id: string; password_version: number; previous_plan: PlanType; requested_plan: PlanType; reason: string; phase: Phase; expires_at: number; failure: string | null; effective_at: string | null; business_date: string | null };
type Request = { requestId: string; currentPlan: PlanType; requestedPlan: PlanType; password: string; reason: string };
const open = "phase='DRAINING'";
const lifetimeMs = 30 * 60_000;
type Dependency = Awaited<ReturnType<typeof readPlanChangeDependencies>>[number];
const businessExit = new Set(["pendingTransfers","reservedFunds","employeeFunds","companyFunds","negativeBalances","walletObligations","activeAttendance","activeOvertime","unfinishedSessions","activeTracking","salaryDue","salaryReview","salaryReconciliation","advanceReconciliation"]);
const basicEntry = new Set(["salaryDue","salaryReview","salaryReconciliation","advanceReconciliation","openVendorBills"]);
export function blockingDependencies(previous: PlanType, next: PlanType, dependencies: Dependency[]) { return dependencies.filter(({ code }) => (previous === "BUSINESS" && next !== "BUSINESS" && businessExit.has(code)) || (previous !== "BASIC" && next === "BASIC" && basicEntry.has(code))); }

async function checkCompatibility(context: AuditContext, previous: PlanType, next: PlanType, now = new Date()) {
  const active = await validateActivePlan(context.env);
  if (!active.valid || active.plan !== previous || previous === next) throw new ApiError(409,"PLAN_PREVIEW_STALE","The active plan changed. Review the change again.");
  const dependencies = await readPlanChangeDependencies(context.env.DB, now.toISOString(), getKolkataTodayIso(now));
  const blockers = blockingDependencies(previous, next, dependencies);
  if (blockers.length) throw new ApiError(409,"PLAN_CHANGE_BLOCKED","Resolve the listed dependencies in the current plan before changing plans.",blockers);
  if (next === "BUSINESS" && await context.env.DB.prepare(`SELECT 1 FROM financial_accounts WHERE (id='company-funds' AND (holder_type<>'COMPANY' OR project_id IS NOT NULL OR holder_employee_id IS NOT NULL)) OR (project_id IS NULL AND holder_type='COMPANY' AND id<>'company-funds') LIMIT 1`).first()) throw new ApiError(409,"COMPANY_WALLET_RECONCILIATION_REQUIRED","Resolve the existing company wallet identity before enabling Business.");
}
async function readJob(db: D1Database, id: string) { return db.prepare("SELECT * FROM erp_plan_change_jobs WHERE id=?").bind(id).first<Job>(); }
function owner(job: Job | null, actor: string) { if (!job || job.actor_id !== actor) throw new ApiError(404,"PLAN_CHANGE_NOT_FOUND","Plan change not found."); return job; }
function audit(context: AuditContext, job: Job, outcome: "SUCCESS" | "FAILURE", action: string, code?: string) { return prepareSecurityAudit(context,{actorId:job.actor_id,action,targetType:"ERP_PLAN",targetId:job.id,outcome,context:{previousPlan:job.previous_plan,newPlan:job.requested_plan,reason:job.reason,code:code ?? null}}); }
async function expirePlanChange(context: AuditContext) { const job = await context.env.DB.prepare(`SELECT * FROM erp_plan_change_jobs WHERE ${open} AND expires_at<=?`).bind(Date.now()).first<Job>(); if (!job) return; await context.env.DB.batch([context.env.DB.prepare(`UPDATE erp_plan_change_jobs SET phase='FAILED',failure=? WHERE id=? AND ${open} AND expires_at<=?`).bind("Plan change expired. Review it again.",job.id,Date.now()), await prepareSecurityAudit(context,{actorId:job.actor_id,action:"PLAN_CHANGE_EXPIRED",targetType:"ERP_PLAN",targetId:job.id,outcome:"FAILURE",context:{previousPlan:job.previous_plan,newPlan:job.requested_plan,reason:job.reason}},`plan-change-expired:${job.id}`)]); }
function state(job: Job) { return { id:job.id, phase:job.phase, previousPlan:job.previous_plan, requestedPlan:job.requested_plan, effectiveAt:job.effective_at, businessDate:job.business_date, failure:job.failure }; }
export async function activePlanChange(context: AuditContext, actor: string) { if (!await hasPlanChangeSchema(context.env.DB)) return { configured:false, change:null, lastChange:null }; const job = await context.env.DB.prepare(`SELECT * FROM erp_plan_change_jobs WHERE actor_id=? AND ${open} AND expires_at>?`).bind(actor,Date.now()).first<Job>(); const lastChange = await context.env.DB.prepare(`SELECT previous_plan AS previousPlan,requested_plan AS requestedPlan,effective_at AS effectiveAt,business_date AS businessDate FROM erp_plan_change_jobs WHERE phase='COMPLETE' ORDER BY effective_at DESC,rowid DESC LIMIT 1`).first(); return { configured:true,change:job ? state(job) : null,lastChange }; }
export async function requestPlanChange(context: AuditContext, actor: string, input: Request) {
  const db = context.env.DB; if (!await hasPlanChangeSchema(db)) throw new ApiError(503,"PLAN_CHANGE_MIGRATION_REQUIRED","Apply migration 0114 before activating a plan.");
  const recentFailures = await db.prepare(`SELECT COUNT(*) AS count FROM security_audit_logs WHERE actor_id=? AND action='PLAN_CHANGE_REJECTED' AND outcome='FAILURE' AND json_extract(context_json,'$.code')='INVALID_CREDENTIALS' AND created_at>datetime('now','-15 minutes')`).bind(actor).first<number>("count"); if ((recentFailures ?? 0) >= 5) throw new ApiError(429,"PLAN_CONFIRMATION_RATE_LIMIT","Too many password attempts. Try again in 15 minutes.");
  const credentials = await db.prepare(`SELECT password_hash,password_version FROM users WHERE id=? AND role='SUPER_ADMIN' AND is_active=1`).bind(actor).first<{password_hash:string;password_version:number}>(); if (!credentials || !await verifyPassword(input.password,credentials.password_hash)) throw new ApiError(401,"INVALID_CREDENTIALS","Enter the current Super Admin password.");
  await expirePlanChange(context); const prior = await readJob(db,input.requestId); if (prior) {
    owner(prior,actor);
    if (prior.previous_plan !== input.currentPlan || prior.requested_plan !== input.requestedPlan || prior.reason !== input.reason) {
      throw new ApiError(409,"PLAN_REQUEST_REPLAY_MISMATCH","This request ID was already used with different plan-change details.");
    }
    return state(prior);
  }
  await checkCompatibility(context,input.currentPlan,input.requestedPlan);
  const job: Job = { id:input.requestId,actor_id:actor,password_version:credentials.password_version,previous_plan:input.currentPlan,requested_plan:input.requestedPlan,reason:input.reason,phase:"DRAINING",expires_at:Date.now()+lifetimeMs,effective_at:null,business_date:null,failure:null };
  try { await db.batch([db.prepare(`INSERT INTO erp_plan_change_jobs(id,actor_id,password_version,previous_plan,requested_plan,reason,phase,expires_at) VALUES (?,?,?,?,?,?,?,?)`).bind(job.id,actor,job.password_version,job.previous_plan,job.requested_plan,job.reason,job.phase,job.expires_at),await audit(context,job,"SUCCESS","PLAN_CHANGE_REQUESTED")]); }
  catch (error) { if (/UNIQUE|ERP_PLAN_CHANGE_IN_PROGRESS/.test(String(error))) throw new ApiError(409,"PLAN_CHANGE_IN_PROGRESS","A plan change is already active."); throw error; }
  return state(job);
}
async function commitChange(context: AuditContext, job: Job, lease: string) {
  const db = context.env.DB; const current = PLAN_TOKENS[job.previous_plan]; const target = PLAN_TOKENS[job.requested_plan]; const auditStatement = await prepareSecurityAudit(context,{actorId:job.actor_id,action:"PLAN_CHANGE_COMMITTED",targetType:"ERP_PLAN",targetId:job.id,context:{previousPlan:job.previous_plan,newPlan:job.requested_plan,reason:job.reason}} ,`plan-change:${job.id}`);
  try {
    const result = await db.batch([
      db.prepare('UPDATE "Plan" SET plan_token=? WHERE plan_token=? AND EXISTS (SELECT 1 FROM erp_plan_change_jobs WHERE id=? AND phase=\'DRAINING\' AND lease_id=? AND expires_at>unixepoch()*1000)').bind(target,current,job.id,lease),
      db.prepare(`UPDATE erp_plan_change_jobs SET phase='COMPLETE',effective_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),business_date=date('now','+330 minutes') WHERE id=? AND phase='DRAINING' AND lease_id=?`).bind(job.id,lease),
      db.prepare(`INSERT INTO employee_salary_plan_transitions(plan,observed_at,effective_date) SELECT requested_plan,effective_at,business_date FROM erp_plan_change_jobs WHERE id=?`).bind(job.id),
      auditStatement,
    ]);
    if (!result[0]?.meta.changes || !result[1]?.meta.changes) throw new ApiError(409,"PLAN_CHANGE_SOURCE_CHANGED","The active plan changed. Review the change again.");
  } catch (error) { throw error; }
}
export async function advancePlanChange(context: AuditContext, actor: string, id: string) { const db=context.env.DB; if (!await hasPlanChangeSchema(db)) throw new ApiError(503,"PLAN_CHANGE_MIGRATION_REQUIRED","Apply migration 0114 before activating a plan."); await expirePlanChange(context); const job=owner(await readJob(db,id),actor); if (job.phase !== "DRAINING") return state(job); const lease=crypto.randomUUID(); const claim=await db.prepare(`UPDATE erp_plan_change_jobs SET lease_id=?,lease_until=? WHERE id=? AND phase='DRAINING' AND expires_at>? AND (lease_until IS NULL OR lease_until<=?)`).bind(lease,Date.now()+120_000,id,Date.now(),Date.now()).run(); if (!claim.meta.changes) throw new ApiError(409,"PLAN_CHANGE_STEP_BUSY","The plan change is already being processed. Retry in a moment."); try { await checkCompatibility(context,job.previous_plan,job.requested_plan); await commitChange(context,job,lease); } catch(error) { const code=error instanceof ApiError?error.code:"PLAN_CHANGE_FAILED"; const failure=error instanceof ApiError?error.message:"The plan change failed. Review the workspace and try again."; await db.batch([db.prepare("UPDATE erp_plan_change_jobs SET phase='FAILED',failure=? WHERE id=? AND lease_id=? AND phase='DRAINING'").bind(failure,id,lease),await audit(context,job,"FAILURE","PLAN_CHANGE_FAILED",code)]); throw error instanceof ApiError?error:new ApiError(503,code,failure); } finally { await db.prepare("UPDATE erp_plan_change_jobs SET lease_id=NULL,lease_until=NULL WHERE id=? AND lease_id=?").bind(id,lease).run(); } return state(owner(await readJob(db,id),actor)); }
export async function cancelPlanChange(context: AuditContext, actor: string, id: string) { const db=context.env.DB; if (!await hasPlanChangeSchema(db)) throw new ApiError(503,"PLAN_CHANGE_MIGRATION_REQUIRED","Apply migration 0114 before activating a plan."); const job=owner(await readJob(db,id),actor); if(job.phase === "COMPLETE") throw new ApiError(409,"PLAN_CHANGE_COMMITTED","The change has already committed."); const cancelled=await db.prepare(`UPDATE erp_plan_change_jobs SET phase='CANCELLED' WHERE id=? AND ${open} AND (lease_until IS NULL OR lease_until<=?)`).bind(id,Date.now()).run(); if(!cancelled.meta.changes) throw new ApiError(409,"PLAN_CHANGE_STEP_BUSY","The plan change is currently being processed. Try again in a moment."); await writeSecurityAudit(context,{actorId:actor,action:"PLAN_CHANGE_CANCELLED",targetType:"ERP_PLAN",targetId:id,context:{previousPlan:job.previous_plan,newPlan:job.requested_plan,reason:job.reason}}); return state(owner(await readJob(db,id),actor)); }
