import { Hono } from "hono";
import { z } from "zod";
import { ApiError } from "../lib/http";
import { privateSecurityAuditScope, redactAuditString } from "../lib/security-audit";
import { requireRole } from "../middleware/auth";
import type { AppBindings } from "../types";

export const activityLogRoutes = new Hono<AppBindings>();

activityLogRoutes.use("*", (context,next) => {
  context.header("Cache-Control","private, no-store");
  context.header("X-Robots-Tag","noindex, nofollow");
  return requireRole("SUPER_ADMIN")(context,next);
});
activityLogRoutes.use("*", async (context,next) => {
  if (context.req.method !== "GET") {
    context.header("Allow","GET");
    return context.json({error:{code:"ACTIVITY_READ_ONLY",message:"Activity history is read-only."}},405);
  }
  return next();
});

const categories = ["AUTHENTICATION","ACCOUNTS","PERMISSIONS","PLANS","RESET","TECHNICAL","DATA_ACCESS","BUSINESS"] as const;
const category = `CASE
  WHEN a.action LIKE 'AUTH_%' OR a.target_type='AUTH' THEN 'AUTHENTICATION'
  WHEN a.action LIKE 'PLAN_CHANGE_%' OR a.target_type='PLAN_MANAGEMENT' THEN 'PLANS'
  WHEN a.action LIKE 'ERP_RESET_%' OR a.target_type IN ('ERP_RESET','RESET_DATA') THEN 'RESET'
  WHEN a.action LIKE 'SENSITIVE_%' THEN 'DATA_ACCESS'
  WHEN a.action LIKE '%PERMISSION%' OR a.action LIKE '%ROLE_CHANGED' OR a.action LIKE 'CLIENT_PORTAL_%' THEN 'PERMISSIONS'
  WHEN a.target_type IN ('USER','USERS','CLIENT','EMPLOYEES','OWNERS','CLIENTS') THEN 'ACCOUNTS'
  WHEN a.action LIKE 'TECHNICAL_%' OR a.target_type IN ('DEVELOPMENT','SYSTEM_SETTINGS','ADMIN_SETTINGS','DEVELOPMENT_SETTINGS') THEN 'TECHNICAL'
  ELSE 'BUSINESS' END`;
const dataSource = `FROM security_audit_logs a LEFT JOIN users u ON u.id=a.actor_id`;
const fields = `a.id,strftime('%Y-%m-%dT%H:%M:%fZ',a.created_at) AS dateTime,a.action,a.target_type AS targetType,
  a.target_id AS targetId,a.actor_id AS actorId,u.display_name AS actorName,a.outcome AS status,${category} AS category`;
const listFilter = z.object({
  q:z.string().trim().max(120).default(""),
  category:z.enum(categories).optional(), status:z.enum(["SUCCESS","FAILURE"]).optional(),
  from:z.iso.date().optional(), to:z.iso.date().optional(),
  page:z.coerce.number().int().min(1).max(1000000).default(1),
}).refine(input => !input.from || !input.to || input.from <= input.to);

function filter(query: z.infer<typeof listFilter>) {
  const predicates = [privateSecurityAuditScope];
  const params: string[] = [];
  if (query.category) {
    predicates.push(`(${category})=?`);
    params.push(query.category);
  }
  if (query.status) {
    predicates.push("a.outcome=?");
    params.push(query.status);
  }
  if (query.from) {
    predicates.push("datetime(a.created_at)>=datetime(?,'-330 minutes')");
    params.push(query.from);
  }
  if (query.to) {
    predicates.push("datetime(a.created_at)<datetime(?,'+1 day','-330 minutes')");
    params.push(query.to);
  }
  if (query.q) {
    // Search indexed event fields only. Private metadata and redacted values are outside search.
    predicates.push(`instr(lower(a.action || ' ' || replace(a.action,'_',' ') || ' ' || a.id || ' ' ||
      a.target_type || ' ' || COALESCE(a.target_id,'') || ' ' || COALESCE(u.display_name,'')),lower(?))>0`);
    params.push(query.q);
  }
  return { where: predicates.join(" AND "), params };
}

activityLogRoutes.get("/", async context => {
  const parsed = listFilter.safeParse(context.req.query());
  if (!parsed.success) throw new ApiError(422,"INVALID_ACTIVITY_FILTER","Choose a valid category, status or date range.");
  const {page} = parsed.data;
  const {where,params} = filter(parsed.data);
  const pageSize = 25;
  const db = context.env.DB;
  const [count, items] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total,COUNT(CASE WHEN a.outcome='SUCCESS' THEN 1 END) AS successful,
      COUNT(CASE WHEN a.outcome='FAILURE' THEN 1 END) AS failed ${dataSource} WHERE ${where}`).bind(...params),
    db.prepare(`SELECT ${fields} ${dataSource} WHERE ${where} ORDER BY a.created_at DESC,a.id DESC LIMIT ? OFFSET ?`)
      .bind(...params,pageSize,(page-1)*pageSize),
  ]);
  return context.json({ totals:count?.results[0], items:items?.results ?? [], page, pageSize });
});

const safeFields = new Set([
  "auditActorRole","requestReference","portal","method","httpStatus","route","failureCode","code","type","source","mode",
  "previousMode","role","previousRole","previousName","displayName","isActive","enabled","frequency","time","timeZone","retentionDays","schemaVersion",
  "previousPlan","newPlan","currentPlan","requestedPlan","effectiveAt","businessDate","direction","effectiveBusinessDate",
  "validation","activationAllowed","dependencyTypes","addedModules","removedModules","moduleIds",
  "projectId","clientId","clientCode","employeeCode","operationId","reconciliationChangeId","count","departmentCount",
  "reason","isPermanent","before","after","changes","overrides","inheritedKeys","affectedWorkflows","keys",
]);
const sensitive = /password|passphrase|secret|token|authorization|cookie|credential|api.?key|private.?key|bank.?account|attachment|storage|email|phone/i;

function safeDetails(value: unknown, level = 0): unknown {
  if (value == null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") {
    return redactAuditString(value).slice(0,500);
  }
  if (level > 2) return undefined;
  if (Array.isArray(value)) return value.slice(0,50).map(item => safeDetails(item, level+1));
  if (typeof value !== "object") return undefined;
  return Object.fromEntries(Object.entries(value).flatMap(([key,item]) => {
    // Permission changes use named boolean flags. All other objects use the audit field allowlist.
    if (!safeFields.has(key) && !(level > 0 && typeof item === "boolean" && /^[a-zA-Z][\w.]{0,63}$/.test(key))) return [];
    if (sensitive.test(key)) return [];
    return [[key,safeDetails(item, level+1)]];
  }));
}

type DetailRow = {
  id:string; category:string; action:string; targetType:string; targetId:string|null; actorId:string|null;
  actorName:string|null; status:string; dateTime:string; contextJson:string|null; ipHash:string|null;
};

activityLogRoutes.get("/:id", async context => {
  const id = context.req.param("id");
  if (id.length>160 || !/^[\w:+/=-]+$/.test(id)) throw new ApiError(404,"ACTIVITY_NOT_FOUND","Activity not found.");
  const row = await context.env.DB.prepare(`SELECT ${fields},a.context_json AS contextJson,a.ip_hash AS ipHash ${dataSource}
    WHERE a.id=? AND ${privateSecurityAuditScope}`).bind(id).first<DetailRow>();
  if (!row) throw new ApiError(404,"ACTIVITY_NOT_FOUND","Activity not found.");
  const {contextJson,ipHash,...activity} = row;
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = safeDetails(JSON.parse(contextJson ?? "{}"));
    if (parsed && typeof parsed==="object" && !Array.isArray(parsed)) metadata = parsed as typeof metadata;
  } catch { /* Legacy details may not contain JSON. */ }
  return context.json({ ...activity, metadata, actorRole: activity.actorId || metadata.auditActorRole==="SUPER_ADMIN" ? "SUPER_ADMIN" : metadata.portal==="SUPER_ADMIN" ? "UNVERIFIED" : "SYSTEM",
    networkFingerprint:ipHash && /^[\w+/=-]{16,120}$/.test(ipHash) ? ipHash : null });
});
