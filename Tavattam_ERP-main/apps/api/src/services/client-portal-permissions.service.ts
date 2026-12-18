import {
  assertValidClientPortalPermissionConfiguration,
  clientPortalCompatibilityDefaults,
  clientPortalNewClientDefaults,
  clientPortalPermissionKeys,
  clientPortalPermissionKeySchema,
  type ClientPortalPermissionKey,
  type ClientPortalPermissionValues,
} from "@tavattam/shared";
import { ApiError } from "../lib/http";
import type { AppBindings, AuthUser } from "../types";
import type { Context } from "hono";
import { buildPermissionReconciliationPlan, type EffectivePermissionChange } from "./client-permission-reconciliation.service";

export type ClientPortalPermissionSource = "PROJECT_OVERRIDE" | "CLIENT_DEFAULT" | "COMPATIBILITY_DEFAULT";

export interface EffectiveClientPortalPermission {
  key: ClientPortalPermissionKey;
  enabled: boolean;
  source: ClientPortalPermissionSource;
}

type PermissionPatch = Partial<Record<ClientPortalPermissionKey, boolean>>;
type PermissionActor = Pick<AuthUser, "id" | "role" | "permissions">;
interface PermissionMutationOptions { prependStatements?: D1PreparedStatement[] }

function parsePermissionKey(key: string): ClientPortalPermissionKey {
  const result = clientPortalPermissionKeySchema.safeParse(key);
  if (!result.success) throw new ApiError(422, "CLIENT_PERMISSION_KEY_INVALID", `Unknown client portal permission '${key}'`);
  return result.data;
}

function parsePatch(patch: Record<string, boolean>): PermissionPatch {
  const parsed: PermissionPatch = {};
  for (const [rawKey, enabled] of Object.entries(patch)) {
    const key = parsePermissionKey(rawKey);
    if (typeof enabled !== "boolean") {
      throw new ApiError(422, "CLIENT_PERMISSION_VALUE_INVALID", `Permission '${key}' must be a boolean`);
    }
    parsed[key] = enabled;
  }
  return parsed;
}

function requirePermissionManager(actor: PermissionActor): void {
  if (!(["SUPER_ADMIN", "ADMIN", "OWNER"] as string[]).includes(actor.role) || !actor.permissions.includes("users.update")) {
    throw new ApiError(403, "CLIENT_PERMISSION_MANAGEMENT_FORBIDDEN", "Only authorized administrators can manage client portal permissions");
  }
}

async function assertClientExists(db: D1Database, clientId: string): Promise<void> {
  const client = await db.prepare("SELECT id FROM clients WHERE id=?").bind(clientId).first<{ id: string }>();
  if (!client) throw new ApiError(404, "CLIENT_NOT_FOUND", "Client not found");
}

export async function assertClientProjectOwnership(
  db: D1Database,
  clientId: string,
  projectId: string,
): Promise<void> {
  const assignment = await db.prepare(
    "SELECT 1 assigned FROM project_clients WHERE project_id=? AND client_id=?",
  ).bind(projectId, clientId).first<{ assigned: number }>();
  if (!assignment) {
    throw new ApiError(403, "CLIENT_PROJECT_ACCESS_DENIED", "Client is not assigned to this project");
  }
}

async function loadPermissionRows(
  db: D1Database,
  table: "client_portal_permissions" | "project_client_permission_overrides",
  clientId: string,
  projectId?: string,
): Promise<Map<ClientPortalPermissionKey, boolean>> {
  const result = table === "client_portal_permissions"
    ? await db.prepare("SELECT permission_key permissionKey,enabled FROM client_portal_permissions WHERE client_id=?").bind(clientId).all<{ permissionKey: string; enabled: number | boolean }>()
    : await db.prepare("SELECT permission_key permissionKey,enabled FROM project_client_permission_overrides WHERE project_id=? AND client_id=?").bind(projectId!, clientId).all<{ permissionKey: string; enabled: number | boolean }>();
  const rows = new Map<ClientPortalPermissionKey, boolean>();
  for (const row of result.results ?? []) {
    const parsed = clientPortalPermissionKeySchema.safeParse(row.permissionKey);
    if (parsed.success) rows.set(parsed.data, Boolean(row.enabled));
  }
  return rows;
}

export async function prepareNewClientPermissionStatements(
  db: D1Database,
  clientId: string,
  actorId: string,
  permissions: ClientPortalPermissionValues = clientPortalNewClientDefaults,
): Promise<D1PreparedStatement[]> {
  const tables = await db.prepare(
    "SELECT COUNT(*) count FROM sqlite_master WHERE type='table' AND name IN ('client_portal_permissions','project_client_permission_overrides')",
  ).first<{ count: number }>();
  if (tables?.count === 1) throw new ApiError(503, "CLIENT_PERMISSION_SCHEMA_INCOMPLETE", "Client permission storage is incomplete");
  if (tables?.count !== 2) return [];
  try {
    assertValidClientPortalPermissionConfiguration(permissions);
  } catch (error) {
    throw new ApiError(422, "CLIENT_PERMISSION_CONFIGURATION_INVALID", error instanceof Error ? error.message : "Invalid client portal permission configuration");
  }
  return clientPortalPermissionKeys.map((key) => db.prepare(
    `INSERT INTO client_portal_permissions (client_id,permission_key,enabled,changed_by)
     VALUES (?,?,?,?) ON CONFLICT(client_id,permission_key) DO UPDATE SET
     enabled=excluded.enabled,changed_by=excluded.changed_by,updated_at=CURRENT_TIMESTAMP`,
  ).bind(clientId, key, permissions[key] ? 1 : 0, actorId));
}

export async function resolveClientPortalPermissions(
  db: D1Database,
  input: { clientId: string; projectId?: string },
): Promise<Record<ClientPortalPermissionKey, EffectiveClientPortalPermission>> {
  await assertClientExists(db, input.clientId);
  if (input.projectId) await assertClientProjectOwnership(db, input.clientId, input.projectId);

  const permissionTableState = await db.prepare(
    "SELECT COUNT(*) count FROM sqlite_master WHERE type='table' AND name IN ('client_portal_permissions','project_client_permission_overrides')",
  ).first<{ count: number }>();
  const permissionTableCount = Number(permissionTableState?.count ?? 0);
  if (permissionTableCount === 1) {
    throw new ApiError(503, "CLIENT_PERMISSION_SCHEMA_INCOMPLETE", "Client permission storage is incomplete");
  }
  const compatibilityOnly = permissionTableCount === 0;

  const [defaults, overrides] = await Promise.all([
    compatibilityOnly
      ? Promise.resolve(new Map<ClientPortalPermissionKey, boolean>())
      : loadPermissionRows(db, "client_portal_permissions", input.clientId),
    input.projectId && !compatibilityOnly
      ? loadPermissionRows(db, "project_client_permission_overrides", input.clientId, input.projectId)
      : Promise.resolve(new Map<ClientPortalPermissionKey, boolean>()),
  ]);

  return Object.fromEntries(clientPortalPermissionKeys.map((key) => {
    if (overrides.has(key)) return [key, { key, enabled: overrides.get(key)!, source: "PROJECT_OVERRIDE" as const }];
    if (defaults.has(key)) return [key, { key, enabled: defaults.get(key)!, source: "CLIENT_DEFAULT" as const }];
    return [key, { key, enabled: clientPortalCompatibilityDefaults[key], source: "COMPATIBILITY_DEFAULT" as const }];
  })) as Record<ClientPortalPermissionKey, EffectiveClientPortalPermission>;
}

export async function resolveClientPortalPermission(
  db: D1Database,
  input: { clientId: string; projectId?: string; key: string },
): Promise<EffectiveClientPortalPermission> {
  const key = parsePermissionKey(input.key);
  return (await resolveClientPortalPermissions(db, input))[key];
}

export async function resolveDesignatedProjectClientPermissions(db: D1Database, projectId: string) {
  const approvers = await db.prepare(`SELECT pc.client_id clientId,u.id userId FROM project_clients pc
    JOIN clients c ON c.id=pc.client_id JOIN users u ON u.id=c.user_id
    WHERE pc.project_id=? AND pc.is_primary=1 AND u.is_active=1`).bind(projectId).all<{ clientId: string; userId: string }>();
  if ((approvers.results ?? []).length === 0) throw new ApiError(409, "CLIENT_APPROVER_MISSING", "Assign an active primary client approver before continuing");
  if (approvers.results!.length !== 1) throw new ApiError(409, "CLIENT_APPROVER_AMBIGUOUS", "Exactly one active primary client approver is required");
  const approver = approvers.results![0]!;
  return { ...approver, permissions: await resolveClientPortalPermissions(db, { clientId: approver.clientId, projectId }) };
}

export async function requireClientPortalPermission(
  context: Context<AppBindings>,
  key: ClientPortalPermissionKey,
  projectId?: string,
): Promise<void> {
  const user = context.get("user");
  if (user.role !== "CLIENT") return;
  if (!user.clientId) throw new ApiError(403, "CLIENT_PROFILE_REQUIRED", "Client profile is required");
  const permission = await resolveClientPortalPermission(context.env.DB, {
    clientId: user.clientId,
    projectId,
    key,
  });
  if (!permission.enabled) {
    throw new ApiError(403, "CLIENT_PORTAL_PERMISSION_DENIED", "This client portal section is not available", { permission: key });
  }
}

export async function getClientPortalCapabilities(
  db: D1Database,
  clientId: string,
): Promise<{
  defaults: ClientPortalPermissionValues;
  projects: Record<string, ClientPortalPermissionValues>;
}> {
  const defaults = valuesOf(await resolveClientPortalPermissions(db, { clientId }));
  const assigned = await db.prepare("SELECT project_id projectId FROM project_clients WHERE client_id=? ORDER BY project_id")
    .bind(clientId).all<{ projectId: string }>();
  const entries = await Promise.all((assigned.results ?? []).map(async ({ projectId }) => [
    projectId,
    valuesOf(await resolveClientPortalPermissions(db, { clientId, projectId })),
  ] as const));
  return { defaults, projects: Object.fromEntries(entries) };
}

export async function previewClientPortalPermissionChanges(
  db: D1Database,
  clientId: string,
  rawPatch: Record<string, boolean>,
  projectId?: string,
): Promise<{ changes: EffectivePermissionChange[]; projectApprovals: number; stageApprovals: number; documentApprovals: number; restrictedAccess: string[] }> {
  const patch = parsePatch(rawPatch);
  const projects = projectId
    ? [{ projectId }]
    : (await db.prepare("SELECT project_id projectId FROM project_clients WHERE client_id=? ORDER BY project_id").bind(clientId).all<{ projectId: string }>()).results ?? [];
  const changes: EffectivePermissionChange[] = [];
  for (const item of projects) {
    const before = await resolveClientPortalPermissions(db, { clientId, projectId: item.projectId });
    for (const key of Object.keys(patch) as ClientPortalPermissionKey[]) {
      if (!projectId && before[key].source === "PROJECT_OVERRIDE") continue;
      if (before[key].enabled !== patch[key]) changes.push({ clientId, projectId: item.projectId, key, previousEnabled: before[key].enabled, newEnabled: patch[key]! });
    }
  }
  let projectApprovals = 0, stageApprovals = 0, documentApprovals = 0;
  for (const change of changes) {
    if (change.newEnabled) continue;
    if (change.key === "project_approval") projectApprovals += Number((await db.prepare("SELECT COUNT(*) count FROM approval_requests WHERE project_id=? AND type='INITIAL_PROJECT_APPROVAL' AND status='PENDING'").bind(change.projectId).first<{ count: number }>())?.count ?? 0);
    if (change.key === "stage_approval") stageApprovals += Number((await db.prepare("SELECT COUNT(*) count FROM stage_completion_submissions WHERE project_id=? AND status='AWAITING_CLIENT_APPROVAL'").bind(change.projectId).first<{ count: number }>())?.count ?? 0);
    if (change.key === "document_drawing_approval") documentApprovals += Number((await db.prepare("SELECT COUNT(*) count FROM approval_requests WHERE project_id=? AND type='DOCUMENT_APPROVAL' AND status='PENDING'").bind(change.projectId).first<{ count: number }>())?.count ?? 0);
  }
  return {
    changes, projectApprovals, stageApprovals, documentApprovals,
    restrictedAccess: [...new Set(changes.filter((change) => !change.newEnabled && !["project_approval", "stage_approval", "document_drawing_approval"].includes(change.key)).map((change) => change.key))],
  };
}

function valuesOf(resolved: Record<ClientPortalPermissionKey, EffectiveClientPortalPermission>): ClientPortalPermissionValues {
  return Object.fromEntries(clientPortalPermissionKeys.map((key) => [key, resolved[key].enabled])) as ClientPortalPermissionValues;
}

function validateConfiguration(values: ClientPortalPermissionValues): void {
  try {
    assertValidClientPortalPermissionConfiguration(values);
  } catch (error) {
    throw new ApiError(422, "CLIENT_PERMISSION_DEPENDENCY_INVALID", error instanceof Error ? error.message : "Invalid client permission dependencies");
  }
}

function auditStatement(
  db: D1Database,
  actor: PermissionActor,
  action: string,
  targetId: string,
  context: Record<string, unknown>,
): D1PreparedStatement {
  return db.prepare(
    "INSERT INTO security_audit_logs (id,actor_id,action,target_type,target_id,outcome,context_json) VALUES (?,?,?,'CLIENT_PORTAL_PERMISSION',?,'SUCCESS',?)",
  ).bind(crypto.randomUUID(), actor.id, action, targetId, JSON.stringify({ ...context, auditActorRole: actor.role }));
}

export async function setClientPortalPermissionDefaults(
  db: D1Database,
  actor: PermissionActor,
  clientId: string,
  rawPatch: Record<string, boolean>,
  options: PermissionMutationOptions = {},
): Promise<ClientPortalPermissionValues> {
  requirePermissionManager(actor);
  const patch = parsePatch(rawPatch);
  const current = valuesOf(await resolveClientPortalPermissions(db, { clientId }));
  const next = { ...current, ...patch };
  validateConfiguration(next);
  const changedPatch = Object.fromEntries((Object.entries(patch) as [ClientPortalPermissionKey, boolean][]).filter(([key, enabled]) => current[key] !== enabled)) as PermissionPatch;
  const assigned = await db.prepare("SELECT project_id projectId FROM project_clients WHERE client_id=? ORDER BY project_id")
    .bind(clientId).all<{ projectId: string }>();
  const effectiveChanges: EffectivePermissionChange[] = [];
  for (const { projectId } of assigned.results ?? []) {
    const before = await resolveClientPortalPermissions(db, { clientId, projectId });
    for (const key of Object.keys(patch) as ClientPortalPermissionKey[]) {
      if (before[key].source === "PROJECT_OVERRIDE") continue;
      if (before[key].enabled !== next[key]) effectiveChanges.push({ clientId, projectId, key, previousEnabled: before[key].enabled, newEnabled: next[key] });
    }
  }
  const reconciliation = await buildPermissionReconciliationPlan(db, actor, effectiveChanges);
  const statements = [...(options.prependStatements ?? []), ...Object.entries(changedPatch).map(([key, enabled]) => db.prepare(
    `INSERT INTO client_portal_permissions (client_id,permission_key,enabled,changed_by)
     VALUES (?,?,?,?) ON CONFLICT(client_id,permission_key) DO UPDATE SET
       enabled=excluded.enabled,changed_by=excluded.changed_by,updated_at=CURRENT_TIMESTAMP`,
  ).bind(clientId, key, enabled ? 1 : 0, actor.id))];
  statements.push(...reconciliation.statements);
  statements.push(auditStatement(db, actor, "CLIENT_PORTAL_DEFAULTS_UPDATED", clientId, { changes: changedPatch, reconciliationChangeId: reconciliation.changeId, affectedWorkflows: reconciliation.affectedWorkflows }));
  await db.batch(statements);
  return next;
}

export async function setProjectClientPermissionOverrides(
  db: D1Database,
  actor: PermissionActor,
  projectId: string,
  clientId: string,
  rawPatch: Record<string, boolean>,
): Promise<ClientPortalPermissionValues> {
  requirePermissionManager(actor);
  const patch = parsePatch(rawPatch);
  const resolvedCurrent = await resolveClientPortalPermissions(db, { clientId, projectId });
  const current = valuesOf(resolvedCurrent);
  const next = { ...current, ...patch };
  validateConfiguration(next);
  const effectiveChanges = (Object.keys(patch) as ClientPortalPermissionKey[])
    .filter((key) => current[key] !== next[key])
    .map((key) => ({ clientId, projectId, key, previousEnabled: current[key], newEnabled: next[key] }));
  const reconciliation = await buildPermissionReconciliationPlan(db, actor, effectiveChanges);
  const statements = Object.entries(patch).map(([key, enabled]) => db.prepare(
    `INSERT INTO project_client_permission_overrides (project_id,client_id,permission_key,enabled,changed_by)
     VALUES (?,?,?,?,?) ON CONFLICT(project_id,client_id,permission_key) DO UPDATE SET
       enabled=excluded.enabled,changed_by=excluded.changed_by,updated_at=CURRENT_TIMESTAMP`,
  ).bind(projectId, clientId, key, enabled ? 1 : 0, actor.id));
  statements.push(...reconciliation.statements);
  statements.push(auditStatement(db, actor, "CLIENT_PORTAL_OVERRIDES_UPDATED", `${projectId}:${clientId}`, { projectId, clientId, changes: patch, reconciliationChangeId: reconciliation.changeId, affectedWorkflows: reconciliation.affectedWorkflows }));
  await db.batch(statements);
  return next;
}

export async function removeProjectClientPermissionOverrides(
  db: D1Database,
  actor: PermissionActor,
  projectId: string,
  clientId: string,
  rawKeys: readonly string[],
): Promise<ClientPortalPermissionValues> {
  requirePermissionManager(actor);
  const keys = [...new Set(rawKeys.map(parsePermissionKey))];
  await assertClientProjectOwnership(db, clientId, projectId);
  const defaults = valuesOf(await resolveClientPortalPermissions(db, { clientId }));
  const current = valuesOf(await resolveClientPortalPermissions(db, { clientId, projectId }));
  const next = { ...current };
  for (const key of keys) next[key] = defaults[key];
  validateConfiguration(next);
  const effectiveChanges = keys.filter((key) => current[key] !== next[key])
    .map((key) => ({ clientId, projectId, key, previousEnabled: current[key], newEnabled: next[key] }));
  const reconciliation = await buildPermissionReconciliationPlan(db, actor, effectiveChanges);
  const statements = keys.map((key) => db.prepare(
    "DELETE FROM project_client_permission_overrides WHERE project_id=? AND client_id=? AND permission_key=?",
  ).bind(projectId, clientId, key));
  statements.push(...reconciliation.statements);
  statements.push(auditStatement(db, actor, "CLIENT_PORTAL_OVERRIDES_REMOVED", `${projectId}:${clientId}`, { projectId, clientId, keys, reconciliationChangeId: reconciliation.changeId, affectedWorkflows: reconciliation.affectedWorkflows }));
  await db.batch(statements);
  return next;
}

export async function replaceProjectClientPermissionOverrides(
  db: D1Database,
  actor: PermissionActor,
  projectId: string,
  clientId: string,
  rawOverrides: Record<string, boolean>,
  rawInheritedKeys: readonly string[],
): Promise<ClientPortalPermissionValues> {
  requirePermissionManager(actor);
  const overrides = parsePatch(rawOverrides);
  const inheritedKeys = [...new Set(rawInheritedKeys.map(parsePermissionKey))].filter((key) => !(key in overrides));
  await assertClientProjectOwnership(db, clientId, projectId);
  const defaults = valuesOf(await resolveClientPortalPermissions(db, { clientId }));
  const current = valuesOf(await resolveClientPortalPermissions(db, { clientId, projectId }));
  const next = { ...current };
  for (const key of inheritedKeys) next[key] = defaults[key];
  for (const [key, enabled] of Object.entries(overrides) as [ClientPortalPermissionKey, boolean][]) next[key] = enabled;
  validateConfiguration(next);
  const touched = [...new Set([...inheritedKeys, ...Object.keys(overrides) as ClientPortalPermissionKey[]])];
  const changes = touched.filter((key) => current[key] !== next[key]).map((key) => ({ clientId, projectId, key, previousEnabled: current[key], newEnabled: next[key] }));
  const reconciliation = await buildPermissionReconciliationPlan(db, actor, changes);
  const statements = [
    ...inheritedKeys.map((key) => db.prepare("DELETE FROM project_client_permission_overrides WHERE project_id=? AND client_id=? AND permission_key=?").bind(projectId, clientId, key)),
    ...Object.entries(overrides).map(([key, enabled]) => db.prepare(`INSERT INTO project_client_permission_overrides (project_id,client_id,permission_key,enabled,changed_by)
      VALUES (?,?,?,?,?) ON CONFLICT(project_id,client_id,permission_key) DO UPDATE SET enabled=excluded.enabled,changed_by=excluded.changed_by,updated_at=CURRENT_TIMESTAMP`)
      .bind(projectId, clientId, key, enabled ? 1 : 0, actor.id)),
    ...reconciliation.statements,
    auditStatement(db, actor, "CLIENT_PORTAL_OVERRIDES_REPLACED", `${projectId}:${clientId}`, { projectId, clientId, overrides, inheritedKeys, reconciliationChangeId: reconciliation.changeId }),
  ];
  await db.batch(statements);
  return next;
}
