import { erpModulePermissions, payrollPermissions, type ErpModuleId, type UserRole } from "@tavattam/shared";

export const permissions = [
  "users.read", "users.create", "users.update", "users.disable", "roles.manage",
  "projects.read", "projects.create", "projects.update", "projects.approve",
  "drawings.read", "drawings.upload", "site_reports.create", "attendance.manage",
  "labours.manage", "labours.read", "attendance.record", "attendance.read",
  "expenses.create", "expenses.approve", "payments.read", "payments.create",
  "payments.approve", "reports.read", "settings.manage",
  "project_stages.read", "project_stages.submit_completion", "project_stages.approve",
  "site_expenses.create", "site_expenses.read_own",
  "site_reimbursements.create", "site_reimbursements.read_own", "site_reimbursements.approve", "site_reimbursements.pay",
  "site_reports.read_own", "site_reports.review",
  "project_funds.read_own", "project_funds.request",
  "vendors.read", "vendors.create", "vendors.manage",
  "tasks.read", "tasks.create", "tasks.assign", "tasks.edit", "tasks.complete", "tasks.submit_update", "tasks.history",
  "tracking.view", "tracking.manage", ...payrollPermissions,
] as const;

export type Permission = typeof permissions[number];

const all = new Set<Permission>(permissions);
const rolePermissions: Record<UserRole, ReadonlySet<Permission>> = {
  SUPER_ADMIN: all,
  OWNER: new Set(permissions.filter(permission => permission !== "roles.manage")),
  ADMIN: new Set([...payrollPermissions, "settings.manage", "users.read", "users.create", "users.update", "users.disable", "projects.read", "projects.create", "projects.update", "projects.approve", "drawings.read", "drawings.upload", "site_reports.create", "attendance.manage", "labours.manage", "labours.read", "attendance.record", "attendance.read", "expenses.create", "expenses.approve", "payments.read", "payments.approve", "reports.read", "project_stages.read", "project_stages.submit_completion", "project_stages.approve", "site_expenses.create", "site_expenses.read_own", "site_reimbursements.create", "site_reimbursements.read_own", "site_reimbursements.approve", "site_reimbursements.pay", "site_reports.read_own", "site_reports.review", "project_funds.read_own", "project_funds.request", "vendors.read", "vendors.create", "vendors.manage", "tasks.read", "tasks.create", "tasks.assign", "tasks.edit", "tasks.complete", "tasks.submit_update", "tasks.history", "tracking.view", "tracking.manage"]),
  PROJECT_MANAGER: new Set(["projects.read", "projects.create", "projects.update", "projects.approve", "drawings.read", "drawings.upload", "site_reports.create", "attendance.manage", "labours.read", "attendance.record", "attendance.read", "expenses.create", "payments.read", "reports.read", "project_stages.read", "project_stages.submit_completion", "vendors.read", "tasks.read", "tasks.create", "tasks.assign", "tasks.edit", "tasks.complete", "tasks.submit_update", "tasks.history", "tracking.view"]),
  ARCHITECT: new Set(["projects.read", "projects.update", "drawings.read", "drawings.upload", "reports.read", "project_stages.read", "project_stages.submit_completion", "vendors.read", "tasks.read", "tasks.create", "tasks.submit_update", "tasks.history"]),
  SITE_ENGINEER: new Set(["projects.read", "projects.update", "drawings.read", "drawings.upload", "site_reports.create", "attendance.manage", "labours.read", "attendance.record", "attendance.read", "expenses.create", "payments.read", "project_stages.read", "project_stages.submit_completion", "vendors.read", "tasks.read", "tasks.create", "tasks.assign", "tasks.edit", "tasks.complete", "tasks.submit_update", "tasks.history", "tracking.view"]),
  ACCOUNTS: new Set(["projects.read", "expenses.create", "expenses.approve", "payments.read", "payments.approve", "reports.read", "site_reimbursements.pay", "project_funds.read_own", "vendors.read", "tasks.read", "tasks.history"]),
  EMPLOYEE: new Set(["projects.read", "drawings.read", "site_reports.create", "project_stages.read", "project_stages.submit_completion", "vendors.read", "tasks.read", "tasks.submit_update", "tasks.history"]),
  // Existing roles remain supported while records and project workflows migrate.
  CIVIL_ENGINEER: new Set(["projects.read", "projects.update", "drawings.read", "drawings.upload", "expenses.create", "payments.read", "payments.approve", "reports.read", "project_stages.read", "project_stages.submit_completion", "project_stages.approve", "site_reimbursements.approve", "site_reports.review", "project_funds.read_own", "labours.read", "attendance.record", "attendance.read", "attendance.manage", "vendors.read", "tasks.read", "tasks.create", "tasks.assign", "tasks.edit", "tasks.complete", "tasks.submit_update", "tasks.history", "tracking.view"]),
  SITE_SUPERVISOR: new Set(["projects.read", "drawings.read", "project_stages.read", "project_stages.submit_completion", "site_expenses.create", "site_expenses.read_own", "site_reimbursements.create", "site_reimbursements.read_own", "site_reports.create", "site_reports.read_own", "project_funds.read_own", "project_funds.request", "labours.read", "attendance.record", "attendance.read", "vendors.read", "vendors.create", "tasks.read", "tasks.create", "tasks.assign", "tasks.edit", "tasks.complete", "tasks.submit_update", "tasks.history", "tracking.view"]),
  CLIENT: new Set(["projects.read", "projects.approve", "drawings.read", "payments.read", "payments.create"]),
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return rolePermissions[role]?.has(permission) ?? false;
}

export function getPermissionsForUser(
  role: UserRole,
  modules?: readonly ErpModuleId[] | null,
): Permission[] {
  if (role === "SUPER_ADMIN") {
    return [...permissions];
  }
  const base = rolePermissions[role] ? Array.from(rolePermissions[role]) : [];
  if (!modules || modules.length === 0 || role === "CLIENT") {
    return base as Permission[];
  }

  const combined = new Set<Permission>(base as Permission[]);
  for (const modId of modules) {
    if (modId === "admin_settings") {
      continue;
    }
    const perms = erpModulePermissions[modId];
    if (perms) {
      for (const p of perms) {
        if ((permissions as readonly string[]).includes(p)) {
          combined.add(p as Permission);
        }
      }
    }
  }
  return Array.from(combined);
}

export function isAdministrativeRole(role: UserRole): boolean {
  return role === "SUPER_ADMIN" || role === "ADMIN" || role === "OWNER";
}

export function isEmployeeRole(role: UserRole): boolean {
  return role !== "SUPER_ADMIN" && role !== "OWNER" && role !== "CLIENT";
}

export function canAssignRole(actorRole: UserRole, targetRole: UserRole): boolean {
  if (actorRole === "SUPER_ADMIN") return targetRole !== "SUPER_ADMIN";
  if (actorRole === "OWNER") return isEmployeeRole(targetRole) || targetRole === "CLIENT";
  return actorRole === "ADMIN" && ((targetRole !== "ADMIN" && isEmployeeRole(targetRole)) || targetRole === "CLIENT");
}

export function canManageAccount(actorRole: UserRole, targetRole: UserRole): boolean {
  if (actorRole === "SUPER_ADMIN") return true;
  if (targetRole === "SUPER_ADMIN" || targetRole === "OWNER") return false;
  return targetRole !== "ADMIN" || actorRole === "OWNER";
}
