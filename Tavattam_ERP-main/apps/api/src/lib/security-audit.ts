import { sha256 } from "./crypto";
import type { AppBindings, AuthUser } from "../types";

type AuditValue = string | number | boolean | null | { [key:string]:AuditValue } | AuditValue[];

interface SecurityAuditInput {
  actorId?: string | null;
  actorRole?: AuthUser["role"];
  action: string;
  targetType: string;
  targetId?: string | null;
  outcome?: "SUCCESS" | "FAILURE";
  context?: Record<string, AuditValue>;
}

type AuditContext = {
  env: AppBindings["Bindings"];
  req: { header(name: string): string | undefined };
  get?(key:"user"): AuthUser | undefined;
};
type RequestAudit = { reference: string; recorded: Map<string, SecurityAuditInput["outcome"]> };
const requestAudits = new WeakMap<object, RequestAudit>();

export function beginRequestAudit(request: object): RequestAudit {
  const audit = { reference: crypto.randomUUID(), recorded: new Map() };
  requestAudits.set(request, audit);
  return audit;
}

// Shared by the private Activity Log and the existing security-retention job.
// A failed login at the dedicated entry point need not identify an account.
export const privateSecurityAuditScope = `(
  CASE WHEN json_valid(a.context_json) THEN json_extract(a.context_json,'$.auditActorRole') END='SUPER_ADMIN'
  OR EXISTS (SELECT 1 FROM users u WHERE u.id=a.actor_id AND u.role='SUPER_ADMIN')
  OR (a.action IN ('AUTH_LOGIN','AUTH_LOGIN_RATE_LIMITED','AUTH_LOGOUT') AND
    CASE WHEN json_valid(a.context_json) THEN json_extract(a.context_json,'$.portal') END='SUPER_ADMIN')
)`;

const secretAuditKey = /password|passphrase|secret|token|authorization|cookie|credential|api.?key|private.?key|attachment.?content/i;
const secretAuditText = /(?:bearer\s+\S+|-----BEGIN |(?:password|secret|token|api.?key|credential)\s*[:=]|[\w.-]+:\/\/[^\s]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/i;

export function redactAuditString(value: string) {
  return secretAuditText.test(value) ? "[Redacted]" : value;
}

function cleanAuditValue(value: AuditValue): AuditValue {
  if (typeof value==="string") return redactAuditString(value);
  if (Array.isArray(value)) return value.map(cleanAuditValue);
  if (value && typeof value==="object") return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !secretAuditKey.test(key))
    .map(([key,item]) => [key,cleanAuditValue(item)]));
  return value;
}

export async function prepareSecurityAudit(context: AuditContext, input: SecurityAuditInput, id?: string) {
  const ipHash = await sha256(context.req.header("CF-Connecting-IP") ?? "local");
  const auditId = id ?? crypto.randomUUID();
  const request = requestAudits.get(context.req);
  const outcome = input.outcome ?? "SUCCESS";
  request?.recorded.set(auditId, outcome);
  const user = context.get?.("user");
  const actorRole = input.actorRole ?? (user?.id === input.actorId ? user?.role : undefined);
  const metadata: Record<string, AuditValue> = {...input.context};
  if (actorRole) metadata.auditActorRole = actorRole;
  if (request) metadata.requestReference = request.reference;
  return context.env.DB.prepare(
    `INSERT INTO security_audit_logs (id, actor_id, action, target_type, target_id, outcome, ip_hash, context_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ${id ? "ON CONFLICT(id) DO NOTHING" : ""}`,
  ).bind(
    auditId, input.actorId ?? null, input.action, input.targetType,
    input.targetId ?? null, outcome, ipHash, JSON.stringify(cleanAuditValue(metadata)),
  );
}

export async function writeSecurityAudit(context: AuditContext, input: SecurityAuditInput, id?: string): Promise<void> {
  await (await prepareSecurityAudit(context, input, id)).run();
}
