import { describe, expect, it } from "vitest";
import { canAssignRole, hasPermission, isAdministrativeRole } from "./permissions";

describe("central permission registry", () => {
  it("denies unknown or unassigned privileges by default", () => {
    expect(hasPermission("EMPLOYEE", "users.read")).toBe(false);
    expect(hasPermission("ACCOUNTS", "payments.approve")).toBe(true);
  });

  it("keeps operational admins distinct from super administrators", () => {
    expect(isAdministrativeRole("ADMIN")).toBe(true);
    expect(hasPermission("ADMIN", "roles.manage")).toBe(false);
    expect(hasPermission("SUPER_ADMIN", "roles.manage")).toBe(true);
  });

  it("prevents operational admins from assigning elevated roles", () => {
    expect(canAssignRole("ADMIN", "SUPER_ADMIN")).toBe(false);
    expect(canAssignRole("ADMIN", "PROJECT_MANAGER")).toBe(true);
  });

  it("grants supervisors only scoped site-operation capabilities", () => {
    expect(hasPermission("SITE_SUPERVISOR", "projects.update")).toBe(false);
    expect(hasPermission("SITE_SUPERVISOR", "drawings.upload")).toBe(false);
    expect(hasPermission("SITE_SUPERVISOR", "payments.read")).toBe(false);
    expect(hasPermission("SITE_SUPERVISOR", "project_stages.submit_completion")).toBe(true);
    expect(hasPermission("SITE_SUPERVISOR", "site_expenses.create")).toBe(true);
    expect(hasPermission("SITE_SUPERVISOR", "site_reimbursements.read_own")).toBe(true);
    expect(hasPermission("SITE_SUPERVISOR", "project_funds.request")).toBe(true);
  });

  it("separates supervisor submission from Civil Engineer approval", () => {
    expect(hasPermission("SITE_SUPERVISOR", "project_stages.approve")).toBe(false);
    expect(hasPermission("CIVIL_ENGINEER", "project_stages.approve")).toBe(true);
    expect(hasPermission("CIVIL_ENGINEER", "site_reports.review")).toBe(true);
    expect(hasPermission("CIVIL_ENGINEER", "site_reimbursements.approve")).toBe(true);
  });
});
