import type { CurrentUser } from "../auth";

export function canViewTeamLocation(user: CurrentUser | null) {
  return Boolean(user && (user.role === "ADMIN" || user.role === "SUPER_ADMIN" || user.role === "OWNER" ||
    (user.role === "PROJECT_MANAGER" && user.employeeId && user.modules?.includes("employee_tracking") &&
      user.permissions.includes("tracking.view"))));
}
