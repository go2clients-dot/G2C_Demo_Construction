import {
  Building2,
  FolderTree,
  HardHat,
  Package,
  ReceiptIndianRupee,
  Settings2,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import type { ErpModuleId, PlanFeature, PlanInfo, PlanType } from "@tavattam/shared";

/**
 * ============================================================================
 * CENTRALIZED PLAN-TO-SIDEBAR MODULE ASSIGNMENT CONFIGURATION
 * ============================================================================
 *
 * This configuration is the single source of truth for:
 * 1. Main sidebar module allocations per subscription plan (BASIC, STANDARD, BUSINESS).
 * 2. Plan-specific label overrides (e.g. "Employees" for user_management on BASIC).
 * 3. Configuration page inner sidebar module definitions and their exact sequence.
 *
 * To add or remove sidebar modules from any plan in the future:
 * Simply add or remove module IDs from the corresponding plan array in
 * `PLAN_MAIN_SIDEBAR_MODULES` below.
 */

export const PLAN_MAIN_SIDEBAR_MODULES: Record<PlanType, readonly string[]> = {
  // --------------------------------------------------------------------------
  // 1. BASIC PLAN
  // --------------------------------------------------------------------------
  BASIC: [
    "dashboard",
    "projects",
    "approvals",
    "clients",
    "user_management",
    "labour_management",
    "expenses",
    "configuration",
    "settings",
  ],

  // --------------------------------------------------------------------------
  // 2. STANDARD PLAN
  // Inherits the Basic layout and adds Standard-only modules.
  // --------------------------------------------------------------------------
  STANDARD: [
    "dashboard",
    "projects",
    "approvals",
    "clients",
    "user_management",
    "employee_attendance",
    "labour_management",
    "vendors",
    "purchases",
    "payments",
    "expenses",
    "configuration",
    "settings",
  ],

  // --------------------------------------------------------------------------
  // 3. BUSINESS PLAN
  // Full enterprise access; existing module allocations preserved intact
  // --------------------------------------------------------------------------
  BUSINESS: [
    "dashboard",
    "departments",
    "user_management",
    "vendors",
    "purchases",
    "manage_stages",
    "projects",
    "labour_management",
    "my_attendance",
    "employee_attendance",
    "payroll_management",
    "payments",
    "expenses",
    "profit_loss",
    "reports",
    "tools",
    "settings",
    "profile",
  ],
};

/**
 * Plan-specific label overrides for main sidebar items.
 * On Basic Plan, user_management is displayed as "Employees".
 */
export const PLAN_LABEL_OVERRIDES: Partial<Record<PlanType, Record<string, string>>> = {
  BASIC: {
    user_management: "Employees",
  },
  STANDARD: {
    user_management: "Employees",
    payments: "Client Payments",
  },
};

/**
 * Configuration page inner sidebar module definition interface.
 */
export interface InnerSidebarModuleDefinition {
  id: string;
  label: string;
  path: string;
  icon: LucideIcon;
  description: string;
  moduleId?: ErpModuleId;
  featureId?: PlanFeature;
  permission?: string;
  permissionAny?: string[];
  adminOnly?: boolean;
}

/**
 * ============================================================================
 * CONFIGURATION INNER SIDEBAR MODULES
 * ============================================================================
 *
 * Dedicated inner sidebar modules inside the Configuration page in this exact order:
 * 1. Project Type
 * 2. Department
 * 3. Manage Stages
 * 4. Expense Type
 * 5. Material
 */
export const CONFIGURATION_INNER_MODULES: readonly InnerSidebarModuleDefinition[] = [
  {
    id: "project_types",
    label: "Project Type",
    path: "project-types",
    icon: FolderTree,
    description: "Manage project classifications, categories, and linked stage templates",
    moduleId: "manage_stages",
    featureId: "manage_stages",
    permission: "settings.manage",
  },
  {
    id: "departments",
    label: "Department",
    path: "departments",
    icon: Building2,
    description: "Departmental setup, hierarchies, and organizational divisions",
    moduleId: "departments",
    featureId: "departments",
    permission: "users.read",
  },
  {
    id: "manage_stages",
    label: "Manage Stages",
    path: "stages",
    icon: Settings2,
    description: "Master stage templates, sub-stages, order, and hierarchy per department",
    moduleId: "manage_stages",
    featureId: "manage_stages",
    permission: "settings.manage",
  },
  {
    id: "expense_types",
    label: "Expense Type",
    path: "expense-types",
    icon: ReceiptIndianRupee,
    description: "Expense categories, account codes, and department allocations",
    moduleId: "expense_types",
    featureId: "expense_types",
    permission: "settings.manage",
  },
  {
    id: "vendor_types",
    label: "Vendor Type",
    path: "vendor-types",
    icon: ReceiptIndianRupee,
    description: "Manage vendor classifications",
    moduleId: "vendors",
    featureId: "vendors",
    permission: "settings.manage",
  },
  {
    id: "materials",
    label: "Materials",
    path: "materials",
    icon: Package,
    description: "Standard material directory, units of measurement, and item specifications",
    featureId: "materials",
  },
  {
    id: "labour_roles",
    label: "Labour Roles",
    path: "labour-roles",
    icon: HardHat,
    description: "Labourer occupational roles, skill classifications, and active statuses",
    moduleId: "labour_management",
    featureId: "labour_management",
  },
  {
    id: "attendance_settings",
    label: "Attendance Settings",
    path: "attendance-settings",
    icon: UserCheck,
    description: "Manage employee attendance and verification settings",
    featureId: "employee_attendance_automation",
    permission: "settings.manage",
    adminOnly: true,
  },
] as const;

/**
 * Checks whether an inner configuration module is permitted under the active subscription plan.
 */
export function isInnerModulePlanAllowed(
  module: InnerSidebarModuleDefinition,
  planFeatures: readonly PlanFeature[],
  isPlanValid: boolean,
  planType?: PlanType | null,
): boolean {
  if (!isPlanValid) return false;
  if (planType === "BASIC" && module.id === "materials") {
    return false;
  }
  if (!module.featureId) return true;
  return planFeatures.includes(module.featureId);
}

/**
 * Checks whether an inner configuration module is permitted for the logged-in user's role and permissions.
 */
export function isInnerModuleRoleAllowed(
  module: InnerSidebarModuleDefinition,
  user: {
    role?: string;
    permissions?: string[];
    modules?: ErpModuleId[];
  } | null,
): boolean {
  if (!user || user.role === "CLIENT") return false;
  if (user.role === "SUPER_ADMIN") return true;

  // Module entitlement check
  const configurationChild = ["project_types", "departments", "manage_stages", "expense_types", "labour_roles"].includes(module.id);
  if (module.moduleId && user.modules && !user.modules.includes(module.moduleId) &&
      !(configurationChild && user.modules.includes("configuration"))) {
    return false;
  }

  // Admin-only check
  if (module.adminOnly && user.role !== "ADMIN" && user.role !== "SUPER_ADMIN" && user.role !== "OWNER") {
    return false;
  }

  // Specific single permission check
  if (module.permission && (!user.permissions || !user.permissions.includes(module.permission))) {
    return false;
  }

  // Any-of permissions check
  if (
    module.permissionAny &&
    (!user.permissions || !module.permissionAny.some((perm) => user.permissions?.includes(perm)))
  ) {
    return false;
  }

  return true;
}

export function canAccessLeaveApprovals(
  user: { role: string; permissions: string[]; modules?: ErpModuleId[] } | null,
  plan: PlanInfo | null,
) {
  if (!plan?.valid || !plan.features.includes("employee_attendance_automation") ||
    (user?.role !== "ADMIN" && user?.role !== "SUPER_ADMIN" && user?.role !== "OWNER")) return false;

  // Preserve the access previously available from Settings and Configuration.
  return plan.features.includes("settings") || (plan.features.includes("configuration") &&
    (user.role === "SUPER_ADMIN" || (user.modules?.includes("configuration") && user.permissions.includes("settings.manage"))));
}
