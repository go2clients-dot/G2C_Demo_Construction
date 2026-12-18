import { hasWorkspaceModule, workspaceModuleFeatures, type WorkspaceModuleId } from "@tavattam/shared";
import { getCookie } from "hono/cookie";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { erpModuleIds, getDefaultModulesForRole, isModuleAllowedForPlan, type ErpModuleId } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { activeReset } from "../services/erp-reset.service";
import { sha256 } from "../lib/crypto";
import { writeSecurityAudit } from "../lib/security-audit";
import { getPermissionsForUser, hasPermission, isAdministrativeRole, permissions, type Permission } from "../lib/permissions";
import { getActivePlan } from "../services/plan-validator.service";
import type { AppBindings, AuthUser } from "../types";
import type { PlanFeature } from "@tavattam/shared";
import { getRequestPerformance, measurePerformancePhase, unwrapInstrumentedDatabase } from "../lib/performance-instrumentation";

export const sessionCookieName = "tavattam_session";

export interface UserPasswordCheckInput {
  id: string;
  role: string;
  must_change_password: number | boolean;
  password_version?: number | null;
  password_changed_at?: string | null;
  created_at?: string | null;
  last_successful_login_at?: string | null;
}

export async function checkUserMustChangePassword(
  db: D1Database,
  user: UserPasswordCheckInput
): Promise<{ mustChange: boolean; shouldHealDb: boolean }> {
  if (!user.must_change_password) {
    return { mustChange: false, shouldHealDb: false };
  }

  // Check the security audit logs for password change / reset history
  let latestEvent: { action: string; context_json: string | null; outcome: string | null } | null = null;
  try {
    latestEvent = await db.prepare(`
      SELECT action, context_json, outcome
      FROM security_audit_logs
      WHERE target_id = ? AND action IN ('AUTH_PASSWORD_CHANGE', 'USER_PASSWORD_RESET')
      ORDER BY rowid DESC
      LIMIT 1
    `).bind(user.id).first<{ action: string; context_json: string | null; outcome: string | null }>();
  } catch {
    // If security_audit_logs is not accessible, fall back to user columns
  }

  if (latestEvent) {
    if (latestEvent.action === "AUTH_PASSWORD_CHANGE" && latestEvent.outcome !== "FAILURE") {
      // User has explicitly established / changed their permanent password, and no admin reset happened afterwards
      return { mustChange: false, shouldHealDb: true };
    }
    if (latestEvent.action === "USER_PASSWORD_RESET") {
      let isPermanent = false;
      if (latestEvent.context_json) {
        try {
          const parsed = JSON.parse(latestEvent.context_json);
          isPermanent = Boolean(parsed?.isPermanent);
        } catch {}
      }
      if (isPermanent) {
        return { mustChange: false, shouldHealDb: true };
      }
      // Genuine temporary password reset by admin
      return { mustChange: true, shouldHealDb: false };
    }
  }

  // If no password audit events exist (e.g. legacy/seeded user or retention purged):
  // 1. Clients don't use temporary passwords unless a reset occurred
  if (user.role === "CLIENT") {
    return { mustChange: false, shouldHealDb: true };
  }

  // 2. If password_version > 1, the user has changed/established their password beyond initial provisioning
  if (typeof user.password_version === "number" && user.password_version > 1) {
    return { mustChange: false, shouldHealDb: true };
  }

  // 3. If password_changed_at is distinct from created_at, the password was updated after account creation
  if (user.password_changed_at && user.created_at) {
    const changedTime = new Date(user.password_changed_at).getTime();
    const createdTime = new Date(user.created_at).getTime();
    if (!Number.isNaN(changedTime) && !Number.isNaN(createdTime) && Math.abs(changedTime - createdTime) > 3000) {
      return { mustChange: false, shouldHealDb: true };
    }
  }

  // Otherwise, account has initial temporary credentials and must complete password setup
  return { mustChange: true, shouldHealDb: false };
}

const ensuredDatabases = new WeakMap<object, Promise<void>>();
function ensureUserAvatarColumns(db: D1Database): Promise<void> {
  const key = unwrapInstrumentedDatabase(db) as unknown as object;
  const existing = ensuredDatabases.get(key);
  if (existing) return existing;

  const initialization = (async () => {
    let columns = new Set<string>();
    try {
      const result = await db.prepare("PRAGMA table_info(users)").all<{ name: string }>();
      columns = new Set((result.results ?? []).map((column) => column.name));
    } catch {
      // Older D1 runtimes may not expose PRAGMA through this adapter; retain the
      // guarded ALTER fallback below for those databases.
    }
    try {
      if (!columns.size || !columns.has("avatar_url")) {
        await db.prepare("ALTER TABLE users ADD COLUMN avatar_url text").run();
      }
    } catch {}
    try {
      if (!columns.size || !columns.has("avatar_r2_key")) {
        await db.prepare("ALTER TABLE users ADD COLUMN avatar_r2_key text").run();
      }
    } catch {}
  })();
  ensuredDatabases.set(key, initialization);
  return initialization;
}

export async function readAuthenticatedSession(context: Context<AppBindings>, tokenHash: string) {
  const performanceState = getRequestPerformance(context);
  await ensureUserAvatarColumns(context.env.DB);
  const row = await measurePerformancePhase(performanceState, "authentication", () => context.env.DB.prepare(`
    SELECT s.id AS session_id, s.csrf_token,
      s.last_seen_at < datetime('now', '-5 minutes') AS touch_due, u.id, u.email, u.display_name,
      COALESCE(d.name, u.department) AS department, u.department_id, u.role,
      u.must_change_password, u.password_version, u.password_changed_at, u.created_at, u.last_successful_login_at,
      u.avatar_url, u.avatar_r2_key,
      e.id AS employee_id, e.employee_code, e.contact_number AS employee_contact,
      c.id AS client_id, c.client_code, c.contact_number AS client_contact
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN employees e ON e.user_id = u.id
    LEFT JOIN clients c ON c.user_id = u.id
    WHERE s.token_hash = ? AND s.expires_at > CURRENT_TIMESTAMP
      AND (s.idle_expires_at IS NULL OR s.idle_expires_at > CURRENT_TIMESTAMP)
      AND u.is_active = 1
    LIMIT 1
  `).bind(tokenHash).first<Record<string, unknown>>());
  if (!row || (row.role === "ADMIN" && !row.employee_id)) {
    if (!row) {
      try {
        const expired = await context.env.DB.prepare(`SELECT s.id,u.id AS actorId FROM sessions s JOIN users u ON u.id=s.user_id
          WHERE s.token_hash=? AND u.role='SUPER_ADMIN' AND
            (s.expires_at<=CURRENT_TIMESTAMP OR s.idle_expires_at<=CURRENT_TIMESTAMP OR u.is_active=0)`)
          .bind(tokenHash).first<{id:string;actorId:string}>();
        if (expired) {
          await writeSecurityAudit(context,{actorId:expired.actorId,actorRole:"SUPER_ADMIN",action:"AUTH_SESSION_EXPIRED",targetType:"USER",
            targetId:expired.actorId,outcome:"FAILURE"}, "session-expired:" + await sha256(expired.id));
        }
      } catch {
        // Session rejection still applies during an audit outage.
      }
    }
    throw new ApiError(401, "SESSION_EXPIRED", "Your session has expired");
  }
  const planResolution = getActivePlan(context).catch(() => null);
  let userModules: ErpModuleId[] = [];
  if (row.role === "SUPER_ADMIN" || row.role === "OWNER") {
    userModules = getDefaultModulesForRole(row.role);
  } else {
    try {
      const modRows = await measurePerformancePhase(performanceState, "permission_resolution", () => context.env.DB.prepare(
        "SELECT module_id FROM user_module_permissions WHERE user_id = ?"
      ).bind(String(row.id)).all<{ module_id: string }>());

      if (modRows?.results && modRows.results.length > 0) {
        userModules = modRows.results
          .map((r) => r.module_id)
          .filter((m) => m !== "__NONE__" && erpModuleIds.includes(m as ErpModuleId)) as ErpModuleId[];
      } else {
        userModules = getDefaultModulesForRole(row.role as string);
      }
    } catch {
      userModules = getDefaultModulesForRole(row.role as string);
    }
  }

  if (row.role !== "SUPER_ADMIN") userModules = userModules.filter(moduleId => moduleId !== "admin_settings");
  const planInfo = await planResolution;
  if (planInfo?.valid && planInfo.plan) {
    const { plan, developmentAttendanceMode, features } = planInfo;
    userModules = userModules.filter((module) => isModuleAllowedForPlan(module, plan, developmentAttendanceMode ? features : undefined));
  }

  let mustChangePassword = Boolean(row.must_change_password);
  if (mustChangePassword) {
    const check = await measurePerformancePhase(performanceState, "authentication", () => checkUserMustChangePassword(context.env.DB, {
      id: String(row.id),
      role: String(row.role),
      must_change_password: row.must_change_password as number,
      password_version: typeof row.password_version === "number" ? row.password_version : undefined,
      password_changed_at: typeof row.password_changed_at === "string" ? row.password_changed_at : undefined,
      created_at: typeof row.created_at === "string" ? row.created_at : undefined,
      last_successful_login_at: typeof row.last_successful_login_at === "string" ? row.last_successful_login_at : undefined,
    }));
    mustChangePassword = check.mustChange;
    if (check.shouldHealDb) {
      try {
        await context.env.DB.prepare(
          "UPDATE users SET must_change_password = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
        ).bind(String(row.id)).run();
      } catch {
        // ignore background update error
      }
    }
  }

  const user: AuthUser = {
    id: String(row.id), email: String(row.email), displayName: String(row.display_name),
    role: row.role as AuthUser["role"], mustChangePassword,
    permissions: getPermissionsForUser(row.role as AuthUser["role"], userModules),
    modules: userModules,
    department: row.department ? String(row.department) : null,
    departmentId: row.department_id ? String(row.department_id) : null,
    employeeId: row.employee_id && row.role !== "SUPER_ADMIN" && row.role !== "OWNER" ? String(row.employee_id) : null,
    employeeCode: row.employee_code && row.role !== "SUPER_ADMIN" && row.role !== "OWNER" ? String(row.employee_code) : null,
    clientId: row.client_id ? String(row.client_id) : null,
    clientCode: row.client_code ? String(row.client_code) : null,
    contactNumber: (row.client_contact ?? row.employee_contact) ? String(row.client_contact ?? row.employee_contact) : null,
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    avatarR2Key: row.avatar_r2_key ? String(row.avatar_r2_key) : null,
  };
  return { user, sessionId: String(row.session_id), csrfToken: String(row.csrf_token), touchDue: Number(row.touch_due) === 1 };
}

export const requireAuth = createMiddleware<AppBindings>(async (context, next) => {
  if (context.get("user")) return next();
  const token = getCookie(context, sessionCookieName);
  if (!token) throw new ApiError(401, "AUTH_REQUIRED", "Please sign in");
  const { user, sessionId, csrfToken, touchDue } = await readAuthenticatedSession(
    context, await sha256(`${token}:${context.env.SESSION_PEPPER}`),
  );
  context.set("user", user);
  context.set("sessionId", sessionId);
  context.set("csrfToken", csrfToken);
  if (touchDue && !await activeReset(context.env)) {
    const idleMinutes = Math.min(Math.max(Number(context.env.SESSION_IDLE_MINUTES) || 60, 5), 1_440);
    await context.env.DB.prepare("UPDATE sessions SET last_seen_at=CURRENT_TIMESTAMP, idle_expires_at=datetime('now', ?) WHERE id=? AND last_seen_at < datetime('now', '-5 minutes')")
      .bind(`+${idleMinutes} minutes`, sessionId).run();
  }
  await next();
});

export const requireCsrf = createMiddleware<AppBindings>(async (context, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(context.req.method)) return next();
  if (context.req.header("X-CSRF-Token") !== context.get("csrfToken")) throw new ApiError(403, "CSRF_INVALID", "Security token is missing or invalid");
  await next();
});

export const requirePasswordChanged = createMiddleware<AppBindings>(async (context, next) => {
  if (context.get("user").mustChangePassword) throw new ApiError(403, "PASSWORD_CHANGE_REQUIRED", "Change the temporary password before continuing");
  await next();
});

export function requireRole(...roles: AuthUser["role"][]) {
  return createMiddleware<AppBindings>(async (context, next) => {
    if (!roles.includes(context.get("user").role)) throw new ApiError(403, "FORBIDDEN", "You do not have permission for this action");
    await next();
  });
}

export function requirePermission(permission: Permission) {
  return createMiddleware<AppBindings>(async (context, next) => {
    const user = context.get("user");
    if (!user || !user.permissions.includes(permission)) {
      throw new ApiError(403, "FORBIDDEN", "You do not have permission for this action");
    }
    await next();
  });
}

export function hasModulePermission(user: AuthUser, moduleId: ErpModuleId): boolean {
  if (user.role === "SUPER_ADMIN") return true;
  if (moduleId === "admin_settings") return false;
  const mods = user.modules ?? getDefaultModulesForRole(user.role);
  return mods.includes(moduleId);
}

export function requireWorkspaceModule(module: WorkspaceModuleId) {
  return createMiddleware<AppBindings>(async (context, next) => {
    const user = context.get("user");
    const plan = await getActivePlan(context);
    if (!plan.valid || !plan.features.includes(workspaceModuleFeatures[module])) {
      throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "This module is unavailable under the active subscription plan.");
    }
    if (!user || !hasWorkspaceModule(user, module)) {
      throw new ApiError(403, "MODULE_ACCESS_DENIED", "You do not have permission to access this module.");
    }
    await next();
  });
}

export function requireModule(moduleId: ErpModuleId) {
  return createMiddleware<AppBindings>(async (context, next) => {
    const user = context.get("user");
    if (!user) throw new ApiError(401, "AUTH_REQUIRED", "Please sign in");

    // Subscription plan feature access guard (authoritative, applies to all roles)
    const planInfo = await getActivePlan(context);
    if (!planInfo.valid || !planInfo.features.includes(moduleId as PlanFeature)) {
      throw new ApiError(
        403,
        "PLAN_FEATURE_UNAVAILABLE",
        `The feature '${moduleId}' is not available under your current subscription plan.`,
        { feature: moduleId, currentPlan: planInfo.plan },
      );
    }

    // Role-based permissions guard
    if (user.role === "SUPER_ADMIN") return next();
    if (!hasModulePermission(user, moduleId)) {
      throw new ApiError(403, "MODULE_ACCESS_DENIED", "You do not have permission to access this module.");
    }
    await next();
  });
}

export function requireAnyModule(...moduleIds: ErpModuleId[]) {
  return createMiddleware<AppBindings>(async (context, next) => {
    const user = context.get("user");
    if (!user) throw new ApiError(401, "AUTH_REQUIRED", "Please sign in");

    // Subscription plan feature access guard (authoritative, applies to all roles)
    const planInfo = await getActivePlan(context);
    const hasAnyPlanFeature =
      planInfo.valid &&
      moduleIds.some((modId) => planInfo.features.includes(modId as PlanFeature));
    if (!hasAnyPlanFeature) {
      throw new ApiError(
        403,
        "PLAN_FEATURE_UNAVAILABLE",
        `The requested feature is not available under your current subscription plan.`,
        { requiredModules: moduleIds, currentPlan: planInfo.plan },
      );
    }

    // Role-based permissions guard
    if (user.role === "SUPER_ADMIN") return next();
    const allowed = moduleIds.some((modId) => hasModulePermission(user, modId) &&
      (user.role !== "ADMIN" || planInfo.features.includes(modId as PlanFeature)));
    if (!allowed) {
      throw new ApiError(403, "MODULE_ACCESS_DENIED", "You do not have permission to access this module.");
    }
    await next();
  });
}

export function requireAnyPermission(...required: Permission[]) {
  return createMiddleware<AppBindings>(async (context, next) => {
    const user = context.get("user");
    if (!user || !required.some((permission) => user.permissions.includes(permission))) {
      throw new ApiError(403, "FORBIDDEN", "You do not have permission for this action");
    }
    await next();
  });
}

export async function assertActiveProjectAssignment(
  context: any,
  projectId: string,
  assignmentRole: "SITE_SUPERVISOR" | "CIVIL_ENGINEER",
): Promise<void> {
  const user = context.get("user") as AuthUser;
  if (isAdministrativeRole(user.role)) return;
  if ((user.role !== assignmentRole && user.role !== "EMPLOYEE") || !user.employeeId) {
    throw new ApiError(403, "PROJECT_ROLE_REQUIRED", `An active ${assignmentRole.toLowerCase().replaceAll("_", " ")} assignment is required`);
  }
  const assigned = await context.env.DB.prepare(
    "SELECT 1 FROM project_employee_assignments WHERE project_id=? AND employee_id=? AND role=? AND removed_at IS NULL LIMIT 1",
  ).bind(projectId, user.employeeId, assignmentRole).first();
  if (!assigned) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
}

export async function assertProjectAccess(context: Parameters<typeof requireAuth>[0] extends never ? never : any, projectId: string): Promise<void> {
  const user = context.get("user") as AuthUser;
  if (isAdministrativeRole(user.role)) return;
  let allowed = false;
  if (user.role === "CLIENT" && user.clientId) {
    allowed = Boolean(await context.env.DB.prepare("SELECT 1 FROM project_clients WHERE project_id = ? AND client_id = ? LIMIT 1").bind(projectId, user.clientId).first());
  } else {
    const empId = user.employeeId ?? "";
    allowed = Boolean(await context.env.DB.prepare(
      `SELECT 1 FROM project_employee_assignments pea
       WHERE pea.project_id = ?
         AND (pea.employee_id = ? OR pea.employee_id = (SELECT id FROM employees WHERE user_id = ?))
         AND pea.removed_at IS NULL
       LIMIT 1`
    ).bind(projectId, empId, user.id).first());
  }
  if (!allowed) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
}
