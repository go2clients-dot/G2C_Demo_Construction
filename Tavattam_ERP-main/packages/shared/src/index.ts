export * from "./expense-categories";
export * from "./payroll-reporting";
import { z } from "zod";
import { clientPortalPermissionValuesSchema } from "./client-portal-permissions";
export * from "./boq";

export * from "./client-portal-permissions";

export const roles = [
  "SUPER_ADMIN",
  "OWNER",
  "ADMIN",
  "PROJECT_MANAGER",
  "ARCHITECT",
  "SITE_ENGINEER",
  "ACCOUNTS",
  "EMPLOYEE",
  // Compatibility roles used by existing project workflows.
  "CIVIL_ENGINEER",
  "CLIENT",
  "SITE_SUPERVISOR",
] as const;
export const userRoleSchema = z.enum(roles);
export type UserRole = z.infer<typeof userRoleSchema>;

export const projectStatuses = [
  "DRAFT",
  "AWAITING_CLIENT_APPROVAL",
  "CHANGES_REQUESTED",
  "APPROVED",
  "ACTIVE",
  "INACTIVE",
  "ON_HOLD",
  "COMPLETED",
  "CANCELLED",
] as const;
export const projectStatusSchema = z.enum(projectStatuses);

export const passwordSchema = z.string()
  .min(8, "Password must contain at least 8 characters")
  .max(128);

export const loginSchema = z.object({
  identifier: z.string().trim().min(2).max(254).optional(),
  email: z.string().trim().email().max(254).optional(),
  portal: z.enum(["ADMIN", "EMPLOYEE", "CLIENT"]).optional(),
  password: z.string().min(1).max(128),
}).superRefine((value, context) => {
  if (!value.identifier && !value.email) context.addIssue({ code: "custom", path: ["identifier"], message: "Email or identifier is required" });
});

export const superAdminLoginSchema = z.strictObject({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
});

export const bootstrapLoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: passwordSchema,
});

export const passwordChangeSchema = z
  .object({
    currentPassword: z.string().min(8, "Current password must contain at least 8 characters").max(128).optional(),
    newPassword: passwordSchema,
    confirmPassword: z.string().max(128).optional(),
  })
  .superRefine((value, context) => {
    if (value.confirmPassword !== undefined && value.newPassword !== value.confirmPassword) {
      context.addIssue({
        code: "custom",
        path: ["confirmPassword"],
        message: "New password and confirm password must match",
      });
    }
    if (value.currentPassword && value.currentPassword === value.newPassword) {
      context.addIssue({
        code: "custom",
        path: ["newPassword"],
        message: "New password must be different",
      });
    }
  });

export const departmentInputSchema = z.object({
  name: z.string().trim().min(2, "Department name must be at least 2 characters").max(80, "Department name cannot exceed 80 characters"),
  code: z.string().trim().max(30, "Department code cannot exceed 30 characters").refine((v) => v === "" || v.length >= 2, "Department code must be at least 2 characters").optional(),
  description: z.string().trim().max(500, "Description cannot exceed 500 characters").default(""),
  stageTemplateIds: z.array(z.string().uuid()).default([]),
  subStageTemplateIds: z.array(z.string().uuid()).default([]),
});

export const departmentUpdateSchema = z.object({
  name: z.string().trim().min(2, "Department name must be at least 2 characters").max(80, "Department name cannot exceed 80 characters").optional(),
  code: z.string().trim().max(30, "Department code cannot exceed 30 characters").refine((v) => v === "" || v.length >= 2, "Department code must be at least 2 characters").optional(),
  description: z.string().trim().max(500, "Description cannot exceed 500 characters").optional(),
  stageTemplateIds: z.array(z.string().uuid()).optional(),
  subStageTemplateIds: z.array(z.string().uuid()).optional(),
  isActive: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, "At least one field is required");

export const departmentStatusSchema = z.object({
  isActive: z.boolean(),
});

export type DepartmentInput = z.infer<typeof departmentInputSchema>;
export type DepartmentUpdateInput = z.infer<typeof departmentUpdateSchema>;

export interface DepartmentItem {
  id: string;
  name: string;
  code: string;
  description: string;
  isActive: boolean;
  employeeCount?: number;
  stageTemplateIds?: string[];
  subStageTemplateIds?: string[];
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Generates a unique department code using the first 3 alphanumeric characters
 * of the normalized department name in uppercase followed by a two-digit sequential number.
 * Handles short names, existing duplicate prefixes, and sequences beyond 99 safely.
 */
export function generateDepartmentCode(name: string, existingCodes: string[] = []): string {
  const clean = (name || "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (!clean) return "";
  const prefix = (clean.length >= 3 ? clean.slice(0, 3) : clean.padEnd(3, "X")).toUpperCase();

  const existingUpper = new Set(
    existingCodes.map((c) => (c || "").trim().toUpperCase()).filter(Boolean)
  );

  let maxSeq = 0;
  const regex = new RegExp(`^${prefix}(\\d+)$`, "i");
  for (const code of existingUpper) {
    const match = code.match(regex);
    if (match && match[1]) {
      const num = parseInt(match[1], 10);
      if (!isNaN(num) && num > maxSeq) {
        maxSeq = num;
      }
    }
  }

  let nextSeq = maxSeq + 1;
  let candidate = `${prefix}${String(nextSeq).padStart(2, "0")}`;
  while (existingUpper.has(candidate)) {
    nextSeq++;
    candidate = `${prefix}${String(nextSeq).padStart(2, "0")}`;
  }

  return candidate;
}

export const employeeAttendanceConfigurationSchema = z.strictObject({
  shiftId: z.string().trim().min(1).nullable().optional(),
  breakPolicyId: z.string().trim().min(1).nullable().optional(),
  holidayGroupId: z.string().trim().min(1).nullable().optional(),
  leavePolicyId: z.string().trim().min(1).nullable().optional(),
  overtimePolicyId: z.string().trim().min(1).nullable().optional(),
  latePolicyId: z.string().trim().min(1).nullable().optional(),
  earlyDeparturePolicyId: z.string().trim().min(1).nullable().optional(),
  workplaceIds: z.array(z.string().trim().min(1)).max(500).nullable().optional(),
  geofenceExempt: z.boolean().optional(),
  gpsAttendance: z.boolean().optional(),
  selfieAttendance: z.boolean().optional(),
  ipAttendance: z.boolean().optional(),
  liveGpsTracking: z.boolean().optional(),
});
export type EmployeeAttendanceConfiguration = z.infer<typeof employeeAttendanceConfigurationSchema>;
export type AttendanceAssignmentField = Exclude<keyof EmployeeAttendanceConfiguration,
  "workplaceIds" | "geofenceExempt" | "gpsAttendance" | "selfieAttendance" | "ipAttendance" | "liveGpsTracking">;
export const ATTENDANCE_EDGE_IP = "tavattamAttendanceEdgeIp";

export function directAttendanceEdgeIp(request: Request & { cf?: Record<string, unknown> }): string | null {
  const host = new URL(request.url).hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" ||
      typeof request.cf?.colo !== "string" || request.cf.worker || request.headers.has("cf-worker")) return null;
  return request.headers.get("cf-connecting-ip")?.trim() || null;
}

export type EmployeeAttendanceCaptureRequirements = {
  selfieRequired: boolean;
  checkInLocation: "REQUIRED" | "OPTIONAL" | "OFF";
  checkOutLocation: "REQUIRED" | "OPTIONAL" | "OFF";
  checkOutSelfieRequired?: boolean;
  anywhereGps?: boolean;
};
export const EMPLOYEE_SHIFT_REQUIRED_MESSAGE = "Select a shift.";
export const EMPLOYEE_GPS_WORKPLACE_REQUIRED_MESSAGE = "Select at least one workplace location or assign an eligible project location.";

export type EmployeeAttendanceConfigurationForm = {
  options: Partial<Record<AttendanceAssignmentField, { id: string; name: string }[]>>;
  values: EmployeeAttendanceConfiguration;
  workplaceLocations?: { id: string; name: string }[];
  inheritedProjects?: { id: string; name: string }[];
  eligibleWorkplaceIds?: string[];
  hasEligibleProjectLocation?: boolean;
  leaveEffectiveOn?: string;
};

export const employeeInputSchema = z.object({
  attendanceConfiguration: employeeAttendanceConfigurationSchema.optional(),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  contactNumber: z.string().trim().min(7).max(24),
  address: z.string().trim().max(300).nullable().optional(),
  emergencyContactNumber: z.string().trim().min(7).max(24).nullable().optional(),
  bankAccountHolderName: z.string().trim().max(120).nullable().optional(),
  bankAccountNumber: z.string().trim().max(50).nullable().optional(),
  bankName: z.string().trim().max(120).nullable().optional(),
  bankIfscCode: z.string().trim().max(20).nullable().optional(),
  bankBranchName: z.string().trim().max(120).nullable().optional(),
  designation: z.string().trim().min(2).max(80),
  role: z.enum(["ADMIN", "PROJECT_MANAGER", "ARCHITECT", "SITE_ENGINEER", "ACCOUNTS", "EMPLOYEE", "CIVIL_ENGINEER", "SITE_SUPERVISOR"]).default("EMPLOYEE").optional(),
  department: z.string().trim().min(2).max(250).optional(),
  departmentId: z.string().trim().min(1).nullable().optional(),
  departmentIds: z.array(z.string().min(1)).optional(),
  employeeCode: z.string().trim().min(2).max(40).optional(),
  salaryPaise: z.number().int().nonnegative().nullable().default(null),
  joiningDate: z.string().date(),
  stageTemplateIds: z.array(z.string().min(1)).optional(),
  subStageTemplateIds: z.array(z.string().min(1)).optional(),
  additionalStageIds: z.array(z.string().min(1)).optional(),
  moduleIds: z.array(z.string()).optional(),
  password: z.string().min(8).max(128).optional(),
  mustChangePassword: z.boolean().optional(),
  isPermanent: z.boolean().optional(),
});

export const employeeStatusSchema = z.object({
  employmentStatus: z.enum(["ACTIVE", "INACTIVE"]),
});

export const payrollPermissions = [
  "payroll.view", "payroll.configure", "payroll.drafts", "payroll.approve", "payroll.payments.record",
] as const;
export type PayrollPermission = (typeof payrollPermissions)[number];

export const erpModules = [
  { id: "dashboard", label: "Dashboard", description: "View workspace overview and key metrics" },
  { id: "projects", label: "Projects", description: "Access projects, blueprints, and project details" },
  { id: "money_management", label: "Money Management", description: "Manage project funds, accounts, and transactions" },
  { id: "site_reviews", label: "Site Reviews", description: "Review and approve stage completions and site claims" },
  { id: "financial_reports", label: "Financial Reports", description: "View financial reports and cash flow analyses" },
  { id: "manage_stages", label: "Manage Stages", description: "Configure master construction stage templates" },
  { id: "user_management", label: "User Management", description: "Manage employees, administrators, and client accounts" },
  { id: "departments", label: "Departments", description: "Manage company organizational departments" },
  { id: "company_expenses", label: "Company Expenses", description: "Track company-level expenditures" },
  { id: "expense_types", label: "Expense Types", description: "Configure global expense categories and types" },
  { id: "vendors", label: "Vendors", description: "Manage centralized vendor and supplier directory" },
  { id: "purchases", label: "Purchases", description: "Record and track vendor material purchases" },
  { id: "labour_management", label: "Labour Management", description: "Register and manage construction labour workforce" },
  { id: "labour_attendance", label: "Labour Attendance", description: "Record and review daily labour attendance" },
  { id: "employee_attendance", label: "Employee Attendance", description: "Manage employee attendance, shifts, and attendance records" },
  { id: "payroll_management", label: "Payroll Management (full access)", description: "All employee payroll actions, including approval and payment recording" },
  { id: "payroll_view", label: "Payroll View", description: "View employee payroll, salary breakdowns, and payment history" },
  { id: "payroll_configuration", label: "Payroll Configuration", description: "View payroll and manage salary configuration and payroll settings" },
  { id: "payroll_drafts", label: "Payroll Draft Processing", description: "View payroll, manage monthly inputs, and calculate drafts" },
  { id: "payroll_approval", label: "Payroll Approval", description: "View and approve payroll, and make audited net-payable adjustments" },
  { id: "payroll_payment_recording", label: "Payroll Payment Recording", description: "View payroll and record payments against approved balances" },
  { id: "update_task", label: "Update Task", description: "Assign, manage, and track daily construction tasks and photo updates" },
  { id: "employee_tracking", label: "Employee Tracking", description: "Live employee GPS tracking and daily route history" },
  { id: "configuration", label: "Configuration", description: "Master configuration hub and project settings" },
  { id: "admin_settings", label: "Admin Settings", description: "System configuration and maintenance (Super Admin only)" },
] as const;

export const workspaceModuleFeatures = {
  dashboard: "dashboard",
  gallery: "projects",
  approvals: "projects",
  clients: "user_management",
  tools: "tools",
  attendance_workspace: "employee_attendance",
  leave_approvals: "employee_attendance_automation",
  labour_register: "labour_management",
  labour_records: "labour_management",
  labour_payments: "labour_management",
} as const;
export const workspaceModuleIds = Object.keys(workspaceModuleFeatures) as WorkspaceModuleId[];
export type WorkspaceModuleId = keyof typeof workspaceModuleFeatures;
export const workspaceModuleDenial = (id: WorkspaceModuleId) => `no_workspace_${id}` as const;
const workspaceModuleDenials = workspaceModuleIds.map(workspaceModuleDenial);

export const erpModuleIds = [
  ...workspaceModuleIds,
  ...workspaceModuleDenials,
  "workspace_access_explicit",
  "projects",
  "money_management",
  "employee_money_management",
  "site_reviews",
  "financial_reports",
  "manage_stages",
  "user_management",
  "departments",
  "company_expenses",
  "expense_types",
  "vendors",
  "purchases",
  "labour_management",
  "labour_attendance",
  "employee_attendance",
  "payroll_management",
  "payroll_view",
  "payroll_configuration",
  "payroll_drafts",
  "payroll_approval",
  "payroll_payment_recording",
  "update_task",
  "employee_tracking",
  "admin_settings",
  "configuration",
] as const;

export type ErpModuleId = (typeof erpModuleIds)[number];

export const planTypes = ["BASIC", "STANDARD", "BUSINESS"] as const;
export type PlanType = (typeof planTypes)[number];

export const allErpFeatures = [
  "dashboard",
  "projects",
  "departments",
  "user_management",
  "vendors",
  "purchases",
  "manage_stages",
  "site_reviews",
  "labour_management",
  "labour_attendance",
  "my_attendance",
  "employee_attendance",
  "employee_attendance_automation",
  "payroll_management",
  "money_management",
  "employee_money_management",
  "payments",
  "expenses",
  "financial_reports",
  "tools",
  "reports",
  "settings",
  "update_task",
  "employee_tracking",
  "notifications",
  "company_expenses",
  "expense_types",
  "materials",
  "profile",
  "admin_settings",
  "configuration",
] as const;
export type PlanFeature = (typeof allErpFeatures)[number];

export interface PlanInfo {
  name: PlanType | null;
  features: PlanFeature[];
  valid: boolean;
  developmentAttendanceMode?: EmployeeAttendanceMode;
}

/**
 * Centralized Plan Feature Configuration
 * Authoritative mapping of active plan features across subscription tiers.
 */
const BASIC_PLAN_FEATURES: readonly PlanFeature[] = [
    "profile",
    "dashboard",
    "projects",
    "update_task",
    "expenses",
    "notifications",
    "user_management",
    "labour_management",
    "departments",
    "manage_stages",
    "expense_types",
    "configuration",
    "settings",
];

export const PLAN_FEATURE_CONFIG: Record<PlanType, readonly PlanFeature[]> = {
  BASIC: BASIC_PLAN_FEATURES,
  STANDARD: [...BASIC_PLAN_FEATURES, "employee_attendance", "vendors", "purchases", "payments", "site_reviews", "materials"],
  BUSINESS: [
    "profile",
    "dashboard",
    "projects",
    "expenses",
    "payments",
    "vendors",
    "purchases",
    "my_attendance",
    "notifications",
    "departments",
    "user_management",
    "manage_stages",
    "site_reviews",
    "labour_management",
    "labour_attendance",
    "employee_attendance",
    "employee_attendance_automation",
    "employee_money_management",
    "company_expenses",
    "expense_types",
    "materials",
    "update_task",
    "reports",
    "tools",
    "payroll_management",
    "money_management",
    "financial_reports",
    "employee_tracking",
    "settings",
    "admin_settings",
    "configuration",
  ],
};


export function getDefaultModulesForRole(role?: string | null): ErpModuleId[] {
  switch (role) {
    case "SUPER_ADMIN":
      return [...erpModuleIds];
    case "OWNER":
    case "ADMIN":
      return erpModuleIds.filter((m) => isModuleAvailableForRole(m, role) && m !== "workspace_access_explicit" &&
        !workspaceModuleDenials.some((id) => id === m));
    case "PROJECT_MANAGER":
      return ["dashboard", "projects", "employee_money_management", "labour_management", "labour_attendance", "financial_reports", "vendors", "purchases", "employee_tracking"];
    case "CIVIL_ENGINEER":
      return ["dashboard", "projects", "employee_money_management", "site_reviews", "company_expenses", "labour_management", "labour_attendance", "vendors", "purchases", "employee_tracking"];
    case "SITE_SUPERVISOR":
      return ["dashboard", "projects", "employee_money_management", "labour_attendance", "vendors", "purchases", "employee_tracking"];
    case "ACCOUNTS":
      return ["dashboard", "projects", "employee_money_management", "financial_reports", "company_expenses", "vendors", "purchases"];
    case "CLIENT":
      return [];
    case "ARCHITECT":
    case "SITE_ENGINEER":
      return ["dashboard", "projects", "employee_money_management", "employee_tracking"];
    case "EMPLOYEE":
    default:
      return ["dashboard", "projects", "employee_money_management"];
  }
}

export const erpModulePermissions: Record<ErpModuleId, readonly string[]> = {
  gallery: [],
  approvals: [],
  clients: ["users.read", "users.create", "users.update", "users.disable"],
  tools: [],
  attendance_workspace: [],
  leave_approvals: [],
  labour_register: [],
  labour_records: [],
  labour_payments: [],
  no_workspace_dashboard: [], no_workspace_gallery: [], no_workspace_approvals: [], no_workspace_clients: [], no_workspace_tools: [],
  no_workspace_attendance_workspace: [], no_workspace_leave_approvals: [], no_workspace_labour_register: [],
  no_workspace_labour_records: [], no_workspace_labour_payments: [], workspace_access_explicit: [],
  dashboard: [],
  projects: [
    "projects.read",
    "projects.create",
    "project_stages.read",
    "drawings.read",
    "project_stages.submit_completion",
  ],
  vendors: [
    "vendors.read",
    "vendors.create",
    "vendors.manage",
  ],
  purchases: [
    "expenses.create",
    "vendors.read",
  ],
  labour_attendance: [
    "attendance.record",
    "attendance.read",
    "attendance.manage",
    "labours.read",
  ],
  employee_attendance: [
    "attendance.record",
    "attendance.read",
    "attendance.manage",
  ],
  labour_management: [
    "labours.read",
    "labours.manage",
    "attendance.manage",
  ],
  financial_reports: [
    "reports.read",
  ],
  company_expenses: [
    "reports.read",
    "expenses.create",
  ],
  expense_types: [
    "settings.manage",
    "expenses.create",
  ],
  site_reviews: [
    "project_stages.approve",
    "site_reimbursements.approve",
    "site_reimbursements.pay",
    "site_reports.review",
  ],
  departments: [
    "users.read",
    "settings.manage",
  ],
  manage_stages: [
    "settings.manage",
    "project_stages.read",
  ],
  user_management: [
    "users.read",
    "users.create",
    "users.update",
    "users.disable",
  ],
  money_management: [
    "payments.read",
    "payments.create",
    "payments.approve",
    "project_funds.read_own",
    "project_funds.request",
    "expenses.approve",
    "expenses.create",
  ],
  employee_money_management: [
    "project_funds.read_own",
    "project_funds.request",
  ],
  payroll_management: ["reports.read", ...payrollPermissions],
  payroll_view: ["payroll.view"],
  payroll_configuration: ["payroll.view", "payroll.configure"],
  payroll_drafts: ["payroll.view", "payroll.drafts"],
  payroll_approval: ["payroll.view", "payroll.approve"],
  payroll_payment_recording: ["payroll.view", "payroll.payments.record"],
  update_task: [
    "tasks.read",
    "tasks.submit_update",
    "tasks.history",
  ],
  employee_tracking: [
    "tracking.view",
    "tracking.manage",
  ],
  admin_settings: [
    "settings.manage",
    "roles.manage",
  ],
  configuration: [
    "settings.manage",
    "users.read",
  ],
};

export function isModuleAvailableForRole(
  moduleId: ErpModuleId,
  role?: string | null,
): boolean {
  if (!role || role === "CLIENT") return false;
  if (role === "SUPER_ADMIN") return true;
  // All internal ERP roles can be assigned any business module; admin_settings is Super Admin only
  return moduleId !== "admin_settings";
}

export function canUsePaymentsModule(user?: { role?: string; modules?: readonly ErpModuleId[] } | null): boolean {
  if (!user || !user.role) return false;
  return (
    user.role === "CLIENT" ||
    user.role === "ADMIN" ||
    user.role === "OWNER" ||
    user.role === "SUPER_ADMIN" ||
    Boolean(user.modules?.includes("money_management"))
  );
}

/**
 * Authoritative mapping of assignable modules per subscription plan.
 * Internal dependencies like employee_money_management are never assignable.
 */
const BASIC_ASSIGNABLE_MODULES: readonly ErpModuleId[] = [
  "dashboard",
  "projects",
  "user_management",
  "labour_management",
  "labour_attendance",
  "company_expenses",
  "configuration",
  "admin_settings",
];

export const PLAN_ASSIGNABLE_MODULES: Record<PlanType, readonly ErpModuleId[]> = {
  BASIC: BASIC_ASSIGNABLE_MODULES,
  STANDARD: [
    ...BASIC_ASSIGNABLE_MODULES,
    "money_management",
    "vendors",
    "purchases",
    "employee_attendance",
  ],
  BUSINESS: [
    "dashboard",
    "projects",
    "user_management",
    "labour_management",
    "labour_attendance",
    "company_expenses",
    "departments",
    "manage_stages",
    "expense_types",
    "vendors",
    "purchases",
    "site_reviews",
    "update_task",
    "money_management",
    "financial_reports",
    "payroll_management",
    "payroll_view",
    "payroll_configuration",
    "payroll_drafts",
    "payroll_approval",
    "payroll_payment_recording",
    "employee_tracking",
    "configuration",
    "admin_settings",
  ],
};

export function isModuleAllowedForPlan(
  moduleId: ErpModuleId | string,
  planType?: PlanType | string | null,
  planFeatures?: readonly (PlanFeature | string)[]
): boolean {
  if (moduleId === "employee_money_management") return true;
  if (planFeatures && isWorkspaceModule(moduleId) && (moduleId === "attendance_workspace" || moduleId === "leave_approvals")) {
    return planFeatures.includes(workspaceModuleFeatures[moduleId]);
  }
  if (planFeatures) {
    if (["employee_attendance", "my_attendance", "employee_tracking"].includes(moduleId)) return planFeatures.includes(moduleId);
    if (moduleId.startsWith("payroll_") && PLAN_ASSIGNABLE_MODULES.BUSINESS.includes(moduleId as ErpModuleId)) {
      return planFeatures.includes("payroll_management");
    }
  }
  const normalizedPlan: PlanType =
    planType === "BUSINESS"
      ? "BUSINESS"
      : planType === "STANDARD"
        ? "STANDARD"
        : "BASIC";
  if (isWorkspaceModule(moduleId)) return PLAN_FEATURE_CONFIG[normalizedPlan].includes(workspaceModuleFeatures[moduleId]);
  if (moduleId === "workspace_access_explicit" || workspaceModuleDenials.some((id) => id === moduleId)) return true;
  const allowed = PLAN_ASSIGNABLE_MODULES[normalizedPlan];
  return allowed.includes(moduleId as ErpModuleId);
}

export function getModuleLabelForPlan(moduleId: string, planType?: string | null): string {
  if (moduleId === "company_expenses") return "Expenses";
  if (moduleId === "admin_settings") return "Settings";
  if (moduleId === "purchases") return "Purchases";
  if (moduleId === "user_management") {
    return planType === "BASIC" || planType === "STANDARD" ? "Employees" : "User Management";
  }
  const found = erpModules.find((m) => m.id === moduleId);
  if (found) return found.label;
  if (moduleId === "configuration") return "Configuration";
  return moduleId
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

export function getDefaultModulesForPlanAndRole(
  role?: string | null,
  planType?: PlanType | string | null
): ErpModuleId[] {
  const baseDefaults = getDefaultModulesForRole(role);
  return baseDefaults.filter(
    (m) => m !== "employee_money_management" && isModuleAllowedForPlan(m, planType)
  );
}

export function getModuleRoleRestriction(
  moduleId: ErpModuleId,
  role?: string | null,
): string | null {
  if (!role || isModuleAvailableForRole(moduleId, role)) return null;
  if (role === "CLIENT") return "Client accounts use Client Portal";
  if (moduleId === "admin_settings") return "Super Administrator only";
  return "Unavailable for this role";
}

type EmployeeAccessOption = {
  id: ErpModuleId;
  label: string;
  feature: PlanFeature;
  sensitive?: boolean;
};

export function isWorkspaceModule(id: string): id is WorkspaceModuleId {
  return Object.hasOwn(workspaceModuleFeatures, id);
}

export function hasWorkspaceModule(
  user: { role: string; modules?: readonly string[] }, id: WorkspaceModuleId,
): boolean {
  if (user.role === "SUPER_ADMIN" || user.role === "OWNER") return true;
  if (user.role === "CLIENT") return false;
  const modules = user.modules ?? getDefaultModulesForRole(user.role);
  if (modules.includes(workspaceModuleDenial(id))) return false;
  if (modules.includes(id)) return true;
  // New accounts use only explicit grants. Existing accounts retain existing access until edited.
  if (modules.includes("workspace_access_explicit")) return false;
  switch (id) {
    case "dashboard": return user.role !== "ADMIN";
    case "gallery": return modules.includes("projects");
    case "clients": return modules.includes("user_management");
    case "labour_register":
    case "labour_records": return modules.includes("labour_management") || modules.includes("labour_attendance");
    case "labour_payments": return modules.includes("labour_management") || modules.includes("labour_attendance") || modules.includes("money_management");
    case "leave_approvals": return user.role === "ADMIN";
    // The existing routes use built-in roles and action-level checks.
    case "tools":
    case "approvals":
    case "attendance_workspace": return true;
  }
}

const employeeAccessGroups: readonly { label: string; options: readonly EmployeeAccessOption[] }[] = [
  { label: "General Modules", options: [
    { id: "dashboard", label: "Dashboard", feature: "dashboard" },
    { id: "projects", label: "Projects", feature: "projects" },
    { id: "gallery", label: "Gallery", feature: "projects" },
    { id: "vendors", label: "Vendors", feature: "vendors", sensitive: true },
    { id: "purchases", label: "Purchases", feature: "purchases", sensitive: true },
    { id: "money_management", label: "Money Management", feature: "payments", sensitive: true },
    { id: "company_expenses", label: "Expenses", feature: "expenses", sensitive: true },
    { id: "approvals", label: "Approvals", feature: "projects", sensitive: true },
    { id: "clients", label: "Clients", feature: "user_management", sensitive: true },
    { id: "financial_reports", label: "Reports", feature: "financial_reports", sensitive: true },
    { id: "tools", label: "Tools", feature: "tools", sensitive: true },
    { id: "configuration", label: "Configuration", feature: "configuration", sensitive: true },
  ] },
  { label: "Employee Management", options: [
    { id: "user_management", label: "Employees", feature: "user_management", sensitive: true },
    { id: "attendance_workspace", label: "Employee Attendance", feature: "employee_attendance", sensitive: true },
    { id: "leave_approvals", label: "Leave Approvals", feature: "employee_attendance_automation", sensitive: true },
    { id: "payroll_view", label: "View Payroll", feature: "payroll_management", sensitive: true },
    { id: "payroll_configuration", label: "Configure Payroll", feature: "payroll_management", sensitive: true },
    { id: "payroll_drafts", label: "Process Payroll Drafts", feature: "payroll_management", sensitive: true },
    { id: "payroll_approval", label: "Approve Payroll", feature: "payroll_management", sensitive: true },
    { id: "payroll_payment_recording", label: "Record Payroll Payments", feature: "payroll_management", sensitive: true },
  ] },
  { label: "Labour Management", options: [
    { id: "labour_register", label: "Labour", feature: "labour_management", sensitive: true },
    { id: "labour_records", label: "Labour Attendance", feature: "labour_management", sensitive: true },
    { id: "labour_payments", label: "Payments", feature: "labour_management", sensitive: true },
  ] },
];

export function getEmployeeAccessGroups(plan: PlanInfo | null | undefined, role: string) {
  if (!plan?.valid || !plan.name) return [];
  return employeeAccessGroups.flatMap(({ label, options }) => {
    const eligible = options.filter(({ id, feature }) =>
      plan.features.includes(feature) && isModuleAllowedForPlan(id, plan.name, plan.developmentAttendanceMode ? plan.features : undefined) && isModuleAvailableForRole(id, role) &&
      (!(id === "leave_approvals" || (id === "attendance_workspace" && usesSimpleEmployeeAttendance(plan))) ||
        role === "ADMIN" || role === "OWNER" || role === "SUPER_ADMIN"));
    return eligible.length ? [{ label, options: eligible }] : [];
  });
}

export function usesSimpleEmployeeAttendance(plan: { valid: boolean; features: readonly PlanFeature[] }) {
  return plan.valid && plan.features.includes("employee_attendance") && !plan.features.includes("employee_attendance_automation");
}

const employeeDraftText = z.string().max(2000).optional();
const employeeDraftSelection = z.array(z.string().max(200)).max(500).optional();

export const employeeDraftFormSchema = z.object({
  fullName: employeeDraftText,
  email: employeeDraftText,
  contactNumber: employeeDraftText,
  emergencyContactNumber: employeeDraftText,
  designation: employeeDraftText,
  address: employeeDraftText,
  joiningDate: employeeDraftText,
  salary: employeeDraftText,
  bankAccountHolderName: employeeDraftText,
  bankName: employeeDraftText,
  bankAccountNumber: employeeDraftText,
  bankIfscCode: employeeDraftText,
  bankBranchName: employeeDraftText,
  departmentId: z.string().max(200).nullable().optional(),
  stageTemplateIds: employeeDraftSelection,
  subStageTemplateIds: employeeDraftSelection,
  attendanceConfiguration: employeeAttendanceConfigurationSchema.optional(),
  attendanceVerificationDefaultsOff: z.literal(true).optional(),
  role: z.enum(["EMPLOYEE", "ADMIN"]).default("EMPLOYEE"),
  moduleIds: employeeDraftSelection,
});
export type EmployeeDraftForm = z.infer<typeof employeeDraftFormSchema>;

export const adminUserCreateSchema = z.object({
  draftCompletion: z.object({
    id: z.string().uuid(),
    version: z.number().int().positive(),
    documentIds: z.array(z.string().uuid()),
  }).optional(),
  attendanceConfiguration: employeeAttendanceConfigurationSchema.optional(),
  employeeForm: z.literal(true).optional(),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  role: userRoleSchema.default("EMPLOYEE").optional(),
  department: z.string().trim().min(2).max(250).nullable().optional(),
  departmentId: z.string().trim().min(1).nullable().optional(),
  departmentIds: z.array(z.string().min(1)).optional(),
  contactNumber: z.string().trim().min(7).max(24).optional(),
  address: z.string().trim().max(300).nullable().optional(),
  emergencyContactNumber: z.string().trim().min(7).max(24).nullable().optional(),
  bankAccountHolderName: z.string().trim().max(120).nullable().optional(),
  bankAccountNumber: z.string().trim().max(50).nullable().optional(),
  bankName: z.string().trim().max(120).nullable().optional(),
  bankIfscCode: z.string().trim().max(20).nullable().optional(),
  bankBranchName: z.string().trim().max(120).nullable().optional(),
  designation: z.string().trim().min(2).max(80).optional(),
  employeeCode: z.string().trim().min(2).max(40).optional(),
  salaryPaise: z.number().int().nonnegative().nullable().optional(),
  joiningDate: z.string().date().optional(),
  assignedShiftId: z.string().trim().min(1).nullable().optional(),
  stageTemplateIds: z.array(z.string().min(1)).optional(),
  subStageTemplateIds: z.array(z.string().min(1)).optional(),
  additionalStageIds: z.array(z.string().min(1)).optional(),
  moduleIds: z.array(z.string()).optional(),
  password: z.string().min(8).max(128).optional(),
  mustChangePassword: z.boolean().optional(),
  isPermanent: z.boolean().optional(),
});
export type AdminUserCreateInput = z.infer<typeof adminUserCreateSchema>;

export const adminUserUpdateSchema = z.object({
  attendanceConfiguration: employeeAttendanceConfigurationSchema.optional(),
  employeeForm: z.literal(true).optional(),
  displayName: z.string().trim().min(2).max(120).optional(),
  contactNumber: z.string().trim().min(7).max(24).nullable().optional(),
  designation: z.string().trim().min(2).max(80).nullable().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  emergencyContactNumber: z.string().trim().min(7).max(24).nullable().optional(),
  bankAccountHolderName: z.string().trim().max(120).nullable().optional(),
  bankAccountNumber: z.string().trim().max(50).nullable().optional(),
  bankName: z.string().trim().max(120).nullable().optional(),
  bankIfscCode: z.string().trim().max(20).nullable().optional(),
  bankBranchName: z.string().trim().max(120).nullable().optional(),
  salaryPaise: z.number().int().nonnegative().nullable().optional(),
  joiningDate: z.string().date().optional(),
  department: z.string().trim().min(2).max(250).nullable().optional(),
  departmentId: z.string().trim().min(1).nullable().optional(),
  departmentIds: z.array(z.string().min(1)).optional(),
  role: userRoleSchema.optional(),
  assignedShiftId: z.string().trim().min(1).nullable().optional(),
  stageTemplateIds: z.array(z.string().min(1)).optional(),
  subStageTemplateIds: z.array(z.string().min(1)).optional(),
  additionalStageIds: z.array(z.string().min(1)).optional(),
  moduleIds: z.array(z.string()).optional(),
  moduleAccessChanges: z.object({
    add: z.array(z.enum(erpModuleIds)).max(erpModuleIds.length),
    remove: z.array(z.enum(erpModuleIds)).max(erpModuleIds.length),
  }).optional(),
}).refine((value) => Object.keys(value).length > 0, "At least one field is required")
  .refine((value) => !value.moduleAccessChanges || value.moduleIds === undefined, "Use one module update format.");

export const adminPasswordResetSchema = z.object({
  temporaryPassword: passwordSchema.optional().or(z.literal("")),
  password: passwordSchema.or(z.string().email()).optional().or(z.literal("")),
  newPassword: passwordSchema.optional().or(z.literal("")),
  permanentPassword: passwordSchema.or(z.string().email()).optional().or(z.literal("")),
  isPermanent: z.boolean().optional(),
});

export const passwordResetConfirmSchema = z.object({
  token: z.string().trim().min(1, "Reset token is required"),
  password: passwordSchema,
});
export type PasswordResetConfirm = z.infer<typeof passwordResetConfirmSchema>;

export const adminDisableSchema = z.object({ disabled: z.boolean().default(true) });

export const stageTemplateInputSchema = z.object({
  name: z.string().trim().min(2).max(100),
  code: z.string().trim().max(40).default(""),
  description: z.string().trim().max(500).default(""),
  defaultOrder: z.number().int().min(0).max(10_000),
  departmentId: z.string().trim().min(1).nullable().optional(),
  departmentIds: z.array(z.string().uuid()).optional(),
});
export type StageTemplateInput = z.infer<typeof stageTemplateInputSchema>;

export const stageTemplateUpdateSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  code: z.string().trim().max(40).optional(),
  description: z.string().trim().max(500).optional(),
  defaultOrder: z.number().int().min(0).max(10_000).optional(),
  departmentId: z.string().trim().min(1).nullable().optional(),
  departmentIds: z.array(z.string().uuid()).optional(),
});
export type StageTemplateUpdate = z.infer<typeof stageTemplateUpdateSchema>;

export const stageTemplateStatusSchema = z.object({
  isActive: z.boolean(),
});

export const subStageTemplateInputSchema = z.object({
  name: z.string().trim().min(2).max(100),
  code: z.string().trim().max(40).default(""),
  description: z.string().trim().max(500).default(""),
  defaultOrder: z.number().int().min(0).max(10_000),
  departmentId: z.string().trim().min(1).nullable().optional(),
  departmentIds: z.array(z.string().uuid()).optional(),
});
export type SubStageTemplateInput = z.infer<typeof subStageTemplateInputSchema>;

export const subStageTemplateUpdateSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  code: z.string().trim().max(40).optional(),
  description: z.string().trim().max(500).optional(),
  defaultOrder: z.number().int().min(0).max(10_000).optional(),
  departmentId: z.string().trim().min(1).nullable().optional(),
  departmentIds: z.array(z.string().uuid()).optional(),
});
export type SubStageTemplateUpdate = z.infer<typeof subStageTemplateUpdateSchema>;

export const subStageTemplateStatusSchema = z.object({
  isActive: z.boolean(),
});

export const stageReorderSchema = z.object({
  items: z.array(z.object({
    id: z.string().uuid(),
    defaultOrder: z.number().int().min(0).max(10_000),
  })).min(1),
});

export const projectTypeCreateSchema = z.object({
  name: z.string().trim().min(2).max(100),
  code: z
    .string()
    .trim()
    .max(40)
    .refine((v) => v === "" || (/^[A-Za-z0-9_-]+$/.test(v) && v.length >= 2), {
      message: "Code must contain only letters, numbers, hyphens, and underscores, and be at least 2 characters",
    })
    .optional(),
  description: z.string().trim().max(500).default(""),
  stageTemplateIds: z.array(z.string().uuid()).default([]),
});
export type ProjectTypeCreateInput = z.infer<typeof projectTypeCreateSchema>;

export const projectTypeUpdateSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  code: z
    .string()
    .trim()
    .max(40)
    .refine((v) => v === "" || (/^[A-Za-z0-9_-]+$/.test(v) && v.length >= 2), {
      message: "Code must contain only letters, numbers, hyphens, and underscores, and be at least 2 characters",
    })
    .optional(),
  description: z.string().trim().max(500).optional(),
  stageTemplateIds: z.array(z.string().uuid()).optional(),
});
export type ProjectTypeUpdateInput = z.infer<typeof projectTypeUpdateSchema>;

export const projectTypeStatusSchema = z.object({
  isActive: z.boolean(),
});

export const expenseTypeCreateSchema = z.object({
  name: z.string().trim().min(2, "Expense type name must be at least 2 characters").max(100),
  code: z.string().trim().min(2, "Expense type code must be at least 2 characters").max(40).regex(/^[A-Za-z0-9_-]+$/, "Code must contain only letters, numbers, hyphens, and underscores").optional(),
  description: z.string().trim().max(500).default(""),
  departmentIds: z.array(z.string().trim().min(1)).default([]),
});
export type ExpenseTypeCreateInput = z.infer<typeof expenseTypeCreateSchema>;

export const expenseTypeUpdateSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/).optional(),
  description: z.string().trim().max(500).optional(),
  departmentIds: z.array(z.string().trim().min(1)).optional(),
  isActive: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, "At least one field is required");
export type ExpenseTypeUpdateInput = z.infer<typeof expenseTypeUpdateSchema>;

export const expenseTypeStatusSchema = z.object({
  isActive: z.boolean(),
});
export type ExpenseTypeStatusInput = z.infer<typeof expenseTypeStatusSchema>;

export interface ExpenseTypeItem {
  id: string;
  name: string;
  code: string;
  description: string;
  isActive: boolean;
  departmentIds: string[];
  departments?: { id: string; name: string; code: string }[];
  createdAt?: string;
  updatedAt?: string;
}

export const projectAssignmentRoles = [
  "PROJECT_MANAGER",
  "ARCHITECT",
  "SITE_ENGINEER",
  "CIVIL_ENGINEER",
  "SITE_SUPERVISOR",
  "ACCOUNTS",
  "EMPLOYEE",
] as const;
export const projectAssignmentRoleSchema = z.enum(projectAssignmentRoles, {
  message: `Invalid option: expected one of "${projectAssignmentRoles.join('"|"')}"`,
});
export type ProjectAssignmentRole = z.infer<typeof projectAssignmentRoleSchema>;

export function mapEmployeeRoleToAssignmentRole(
  role?: string | null,
): ProjectAssignmentRole {
  switch (role) {
    case "PROJECT_MANAGER":
    case "ARCHITECT":
    case "SITE_ENGINEER":
    case "CIVIL_ENGINEER":
    case "SITE_SUPERVISOR":
    case "ACCOUNTS":
    case "EMPLOYEE":
      return role;
    default:
      return "EMPLOYEE";
  }
}

const projectAssignmentSchema = z.object({
  employeeId: z.string().uuid(),
  role: projectAssignmentRoleSchema,
});

export const projectStageAssignmentSchema = z.object({
  stageTemplateId: z.string().min(1),
  subStageTemplateId: z.string().min(1).nullable().optional(),
  employeeIds: z.array(z.string().uuid()).max(100).optional(),
  // Accepted for compatibility with clients that sent the pre-equal-responsibility shape.
  primaryEmployeeId: z.string().uuid().optional(),
  memberEmployeeIds: z.array(z.string().uuid()).max(100).optional(),
}).superRefine((value, context) => {
  const employeeIds = value.employeeIds ?? [value.primaryEmployeeId, ...(value.memberEmployeeIds ?? [])].filter(Boolean) as string[];
  if (!employeeIds.length) {
    context.addIssue({ code: "custom", path: ["employeeIds"], message: "At least one employee is required for each stage." });
  }
  if (new Set(employeeIds).size !== employeeIds.length) {
    context.addIssue({ code: "custom", path: ["employeeIds"], message: "Stage employees cannot be duplicated." });
  }
});
export type ProjectStageAssignment = z.infer<typeof projectStageAssignmentSchema>;

export const projectCreateSchema = z
  .object({
    name: z.string().trim().min(3).max(160),
    description: z.string().trim().max(2_000).default(""),
    projectType: z.string().trim().min(2).max(80),
    projectTypeId: z.string().trim().min(1).max(80),
    vendorId: z.preprocess(
      (val) => (val === "" || val === undefined ? null : val),
      z.string().trim().min(1).max(80).nullable().optional(),
    ),
    address: z.string().trim().min(5).max(500),
    siteLatitude: z.preprocess(
      (val) => (val === "" || val === undefined || val === null ? val : Number(val)),
      z.number().finite().min(-90, "Latitude must be between -90 and 90").max(90, "Latitude must be between -90 and 90"),
    ),
    siteLongitude: z.preprocess(
      (val) => (val === "" || val === undefined || val === null ? val : Number(val)),
      z.number().finite().min(-180, "Longitude must be between -180 and 180").max(180, "Longitude must be between -180 and 180"),
    ),
    siteInformation: z.string().trim().max(2_000).default(""),
    clientRequirements: z.string().trim().max(4_000).default(""),
    clientBudgetPaise: z.number().int().nonnegative().nullable().optional(),
    estimatedCostPaise: z.number().int().nonnegative().nullable().optional(),
    agreedValuePaise: z.number().int().positive(),
    expectedStartDate: z.string().date(),
    expectedCompletionDate: z.string().date(),
    draftId: z.string().trim().min(1).optional(),
    client: z.object({
      fullName: z.string().trim().min(2).max(120),
      email: z.string().trim().email().max(254),
      contactNumber: z.string().trim().min(7).max(24),
      existingClientId: z.string().trim().min(1).optional(),
      permissions: clientPortalPermissionValuesSchema.optional(),
      temporaryPassword: z.preprocess(
        (val) => (val === "" || val === undefined ? undefined : val),
        z.string().min(8).max(128).optional(),
      ),
      password: z.preprocess(
        (val) => (val === "" || val === undefined ? undefined : val),
        z.string().min(8).max(128).optional(),
      ),
    }),
    departmentIds: z.array(z.string().min(1)).default([]),
    stageTemplateIds: z.array(z.string().min(1)).min(1).max(100),
    assignments: z.array(projectAssignmentSchema).min(1).max(100),
  stageAssignments: z.array(projectStageAssignmentSchema).min(1).max(100).optional(),
  })
  .superRefine((value, context) => {
    if (value.expectedCompletionDate < value.expectedStartDate) {
      context.addIssue({
        code: "custom",
        path: ["expectedCompletionDate"],
        message: "Expected completion date cannot be before expected start date",
      });
    }
    const uniqueDepartments = new Set(value.departmentIds);
    if (uniqueDepartments.size !== value.departmentIds.length) {
      context.addIssue({
        code: "custom",
        path: ["departmentIds"],
        message: "Departments cannot be duplicated",
      });
    }
    const uniqueStages = new Set(value.stageTemplateIds);
    if (uniqueStages.size !== value.stageTemplateIds.length) {
      context.addIssue({
        code: "custom",
        path: ["stageTemplateIds"],
        message: "Stages cannot be duplicated",
      });
    }
    const assignments = value.assignments.map(
      (item) => `${item.employeeId}:${item.role}`,
    );
    if (new Set(assignments).size !== assignments.length) {
      context.addIssue({
        code: "custom",
        path: ["assignments"],
        message: "Employee assignments cannot be duplicated",
      });
    }
    if (value.stageAssignments) {
      const stageAssignments = value.stageAssignments.map((item) => `${item.stageTemplateId}:${item.subStageTemplateId ?? ""}`);
      if (new Set(stageAssignments).size !== stageAssignments.length) {
        context.addIssue({ code: "custom", path: ["stageAssignments"], message: "Stage assignments cannot be duplicated." });
      }
    }
  });

const optionalDateSchema = z.preprocess(
  (val) => (val === "" ? null : val),
  z.string().date().nullable().optional(),
);

export const projectUpdateSchema = z
  .object({
    name: z.string().trim().min(3).max(160).optional(),
    description: z.string().trim().max(2_000).optional(),
    projectType: z.string().trim().min(2).max(80).optional(),
    projectTypeId: z.string().trim().min(1).max(80).optional(),
    vendorId: z.preprocess(
      (val) => (val === "" || val === undefined ? null : val),
      z.string().trim().min(1).max(80).nullable().optional(),
    ),
    address: z.string().trim().min(5).max(500).optional(),
    siteLatitude: z.preprocess(
      (val) => (val === "" ? null : val === undefined || val === null ? val : Number(val)),
      z.number().finite().min(-90, "Latitude must be between -90 and 90").max(90, "Latitude must be between -90 and 90").nullable().optional(),
    ),
    siteLongitude: z.preprocess(
      (val) => (val === "" ? null : val === undefined || val === null ? val : Number(val)),
      z.number().finite().min(-180, "Longitude must be between -180 and 180").max(180, "Longitude must be between -180 and 180").nullable().optional(),
    ),
    siteInformation: z.string().trim().max(2_000).optional(),
    clientRequirements: z.string().trim().max(4_000).optional(),
    clientBudgetPaise: z.number().int().nonnegative().nullable().optional(),
    estimatedCostPaise: z.number().int().nonnegative().nullable().optional(),
    agreedValuePaise: z.number().int().positive().optional(),
    status: projectStatusSchema.optional(),
    expectedStartDate: optionalDateSchema,
    expectedCompletionDate: optionalDateSchema,
    client: z
      .object({
        fullName: z.string().trim().min(2).max(120).optional(),
        contactNumber: z.string().trim().min(7).max(24).optional(),
      })
      .optional(),
    departmentIds: z.array(z.string().uuid()).optional(),
    stageTemplateIds: z.array(z.string().min(1)).max(100).optional(),
    assignments: z.array(projectAssignmentSchema).min(1).max(100).optional(),
    stageAssignments: z.array(projectStageAssignmentSchema).min(1).max(100).optional(),
  })
  .superRefine((value, context) => {
    if (value.stageTemplateIds && new Set(value.stageTemplateIds).size !== value.stageTemplateIds.length) {
      context.addIssue({
        code: "custom",
        path: ["stageTemplateIds"],
        message: "Stages cannot be duplicated",
      });
    }
    if (!value.assignments) return;
    const employeeIds = value.assignments.map((item) => item.employeeId);
    if (new Set(employeeIds).size !== employeeIds.length) {
      context.addIssue({
        code: "custom",
        path: ["assignments"],
        message: "An employee cannot be assigned more than once",
      });
    }
  })
  .refine(
    (value) => Object.values(value).some((v) => v !== undefined),
    "At least one field is required to update",
  );

export type ProjectUpdateInput = z.infer<typeof projectUpdateSchema>;

export const paymentRequestSchema = z.object({
  targetRole: z.enum(["CLIENT", "COMPANY", "CIVIL_ENGINEER"]),
  targetUserId: z.string().uuid().nullable().optional(),
  amountPaise: z.number().int().positive(),
  purpose: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2_000).default(""),
  dueDate: z.string().date().nullable().optional(),
  idempotencyKey: z.string().uuid().optional(),
});
export type PaymentRequestInput = z.infer<typeof paymentRequestSchema>;

export const paymentRequestDecisionSchema = z.object({
  reason: z.string().trim().max(1_000).default(""),
  idempotencyKey: z.string().uuid(),
});

export const paymentSubmissionSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
  intendedRecipientType: z.enum(["COMPANY", "CIVIL_ENGINEER"]).default("COMPANY"),
  intendedRecipientEmployeeId: z.string().uuid().nullable().optional(),
  paymentRequestId: z.string().uuid().nullable().optional(),
  amountPaise: z.number().int().positive(),
  paymentDate: z.string().date(),
  paymentMode: z.enum(["BANK_TRANSFER", "UPI", "CHEQUE", "CASH", "OTHER"]),
  transactionReference: z.string().trim().max(120).default(""),
  notes: z.string().trim().max(1_000).default(""),
  receiptR2Key: z.string().trim().max(500).nullable().optional(),
  receiptFileName: z.string().trim().max(255).nullable().optional(),
});
export type PaymentSubmissionInput = z.infer<typeof paymentSubmissionSchema>;

export const decisionSchema = z.object({
  idempotencyKey: z.string().uuid(),
  reason: z.string().trim().max(1_000).default(""),
});

export const paymentDecisionSchema = decisionSchema.extend({
  reconcileExcess: z.boolean().optional(),
  receivingAccountId: z.union([z.string().uuid(), z.literal("company-funds")]).optional(),
});

const transferAccountId = z.union([z.string().uuid(), z.literal("company-funds")]);
export const transferCreateSchema = z.object({
  sourceAccountId: transferAccountId.optional(),
  targetAccountId: transferAccountId.optional(),
  recipientEmployeeId: z.string().uuid().nullable().optional(),
  amountPaise: z.number().int().positive(),
  transferDate: z.string().date(),
  paymentMode: z.enum(["BANK_TRANSFER", "UPI", "CHEQUE", "CASH", "OTHER"]),
  reference: z.string().trim().max(120).default(""),
  notes: z.string().trim().max(1_000).default(""),
  paymentRequestId: z.string().uuid().nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type TransferCreateInput = z.infer<typeof transferCreateSchema>;

export const reversalSchema = z.object({
  reason: z.string().trim().min(3).max(1_000),
  idempotencyKey: z.string().uuid(),
});
export type ReversalInput = z.infer<typeof reversalSchema>;

export const settlementTypes = ["SITE_FUNDS", "SUPERVISOR_PERSONAL", "UNPAID_VENDOR"] as const;
export const settlementTypeSchema = z.enum(settlementTypes);
export type SettlementType = z.infer<typeof settlementTypeSchema>;

export const walletExpenseCreateSchema = z
  .object({
    projectStageId: z.string().uuid().nullable().optional(),
    accountId: z.union([z.uuid(), z.literal("company-funds")]).nullable().optional(),
    expenseTypeId: z.string().trim().min(1).nullable().optional(),
    vendorId: z.string().uuid().nullable().optional(),
    settlementType: settlementTypeSchema.default("SITE_FUNDS"),
    category: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().min(2).max(1_000),
    amountPaise: z.number().int().positive(),
    paymentStatus: z.enum(["PAID", "UNPAID"]),
    expenseDate: z.string().date(),
    payeeName: z.string().trim().max(160).nullable().optional(),
    reference: z.string().trim().max(120).default(""),
    idempotencyKey: z.string().uuid(),
  })
  .superRefine((value, context) => {
    if (!value.expenseTypeId && !value.category) {
      context.addIssue({
        code: "custom",
        path: ["category"],
        message: "Either an expense type or category must be specified",
      });
    }
  });

export const expenseCreateSchema = walletExpenseCreateSchema.refine(
  (value) => value.paymentStatus !== "PAID" || value.accountId || value.settlementType === "SUPERVISOR_PERSONAL",
  { path: ["accountId"], message: "Paid expenses require a funding account" },
);

export const stageCompletionSchema = z.object({
  completionDate: z.string().date(),
  notes: z.string().trim().max(1_000).default(""),
  idempotencyKey: z.string().uuid(),
});

export const subStageCompletionSchema = z.object({
  completionDate: z.string().date(),
  notes: z.string().trim().max(1_000).default(""),
  idempotencyKey: z.string().uuid(),
});

export const companyExpenseSchema = z.object({
  category: z.string().trim().min(1).max(100).optional(),
  expenseTypeId: z.string().trim().min(1).nullable().optional(),
  description: z.string().trim().min(2).max(1_000),
  amountPaise: z.number().int().positive(),
  paymentStatus: z.enum(["PAID", "UNPAID"]),
  expenseDate: z.string().date(),
  payeeName: z.string().trim().max(160).nullable().optional(),
  reference: z.string().trim().max(120).default(""),
  idempotencyKey: z.uuid().optional(),
}).refine((value) => Boolean(value.expenseTypeId || value.category), {
  message: "Either an expense type or category must be specified",
  path: ["category"],
});

export const approvalRequestSchema = z.object({
  documentVersionId: z.string().uuid().nullable(),
  type: z.enum([
    "INITIAL_PROJECT_APPROVAL",
    "DOCUMENT_APPROVAL",
    "CHANGE_REQUEST",
  ]),
  notes: z.string().trim().min(2).max(2_000),
  assignedApproverId: z.string().uuid().nullable(),
});

export const approvalDecisionSchema = z.object({
  status: z.enum(["APPROVED", "REJECTED", "REVISION_REQUESTED"]),
  notes: z.string().trim().min(2).max(2_000),
  idempotencyKey: z.string().uuid(),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;

export function formatInr(paise: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
  }).format(paise / 100);
}

export function formatCurrencyInr(paise: number, trimZeros = true): string {
  const fractionDigits = trimZeros && Math.abs(paise) % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(paise / 100);
}

export function rupeesToPaise(value: string | number): number {
  const str = typeof value === "number" ? (Number.isInteger(value) ? value.toString() : value.toFixed(2)) : value;
  if (!/^\d+(?:\.\d{0,2})?$/.test(str.trim()))
    throw new Error("Enter a valid INR amount");
  const [rupees, fraction = ""] = str.trim().split(".");
  return Number(rupees) * 100 + Number(fraction.padEnd(2, "0"));
}

export const dateRangePresetSchema = z.enum([
  "TODAY",
  "THIS_WEEK",
  "THIS_MONTH",
  "LAST_MONTH",
  "THIS_YEAR",
  "ALL_TIME",
  "CUSTOM",
]);
export type DateRangePreset = z.infer<typeof dateRangePresetSchema>;

export const dateRangeQuerySchema = z.object({
  preset: dateRangePresetSchema.default("THIS_MONTH"),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format").optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format").optional(),
}).superRefine((val, ctx) => {
  if (val.preset === "CUSTOM") {
    if (!val.startDate || !val.endDate) {
      ctx.addIssue({ code: "custom", message: "Start and end dates are required for custom range" });
    } else if (val.startDate > val.endDate) {
      ctx.addIssue({ code: "custom", message: "Start date must be less than or equal to end date" });
    }
  }
});

export function formatDateIso(year: number, month: number, day: number): string {
  const y = String(year).padStart(4, "0");
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDaysToIso(isoDate: string, days: number): string {
  const parts = isoDate.split("-");
  const y = Number(parts[0] ?? 2000);
  const m = Number(parts[1] ?? 1);
  const d = Number(parts[2] ?? 1);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function getKolkataDateParts(d: Date = new Date()): { year: number; month: number; day: number; dayOfWeek: number } {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  });
  const parts = formatter.formatToParts(d);
  let year = 0, month = 0, day = 0, weekdayStr = "";
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value);
    if (p.type === "month") month = Number(p.value);
    if (p.type === "day") day = Number(p.value);
    if (p.type === "weekday") weekdayStr = p.value;
  }
  const weekdayMap: Record<string, number> = {
    Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7,
  };
  const dayOfWeek = weekdayMap[weekdayStr] ?? 1;
  return { year, month, day, dayOfWeek };
}

export function getKolkataTodayIso(now: Date = new Date()): string {
  const { year, month, day } = getKolkataDateParts(now);
  return formatDateIso(year, month, day);
}

export function calculateDateRange(
  preset: DateRangePreset,
  customStart?: string | null,
  customEnd?: string | null,
  now: Date = new Date(),
): { startDate: string; endDate: string; preset: DateRangePreset } {
  const { year, month, day, dayOfWeek } = getKolkataDateParts(now);
  const todayIso = formatDateIso(year, month, day);

  if (preset === "TODAY") {
    return { preset: "TODAY", startDate: todayIso, endDate: todayIso };
  }

  if (preset === "THIS_WEEK") {
    // Week starts Monday (1) and ends Sunday (7)
    const startDate = addDaysToIso(todayIso, -(dayOfWeek - 1));
    const endDate = addDaysToIso(todayIso, 7 - dayOfWeek);
    return { preset: "THIS_WEEK", startDate, endDate };
  }

  if (preset === "THIS_MONTH") {
    const startDate = formatDateIso(year, month, 1);
    const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const endDate = formatDateIso(year, month, lastDayOfMonth);
    return { preset: "THIS_MONTH", startDate, endDate };
  }

  if (preset === "LAST_MONTH") {
    const lastMonthYear = month === 1 ? year - 1 : year;
    const lastMonth = month === 1 ? 12 : month - 1;
    const startDate = formatDateIso(lastMonthYear, lastMonth, 1);
    const lastDay = new Date(Date.UTC(lastMonthYear, lastMonth, 0)).getUTCDate();
    const endDate = formatDateIso(lastMonthYear, lastMonth, lastDay);
    return { preset: "LAST_MONTH", startDate, endDate };
  }

  if (preset === "THIS_YEAR") {
    const startDate = formatDateIso(year, 1, 1);
    const endDate = formatDateIso(year, 12, 31);
    return { preset: "THIS_YEAR", startDate, endDate };
  }

  if (preset === "ALL_TIME") {
    return { preset: "ALL_TIME", startDate: "1970-01-01", endDate: "2099-12-31" };
  }

  if (preset === "CUSTOM" && customStart && customEnd && customStart <= customEnd) {
    return { preset: "CUSTOM", startDate: customStart, endDate: customEnd };
  }

  // Default fallback is THIS_MONTH
  const startDate = formatDateIso(year, month, 1);
  const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const endDate = formatDateIso(year, month, lastDayOfMonth);
  return { preset: "THIS_MONTH", startDate, endDate };
}

export const expenseCategoryDisplayNames: Record<string, string> = {
  MATERIAL: "Construction Materials",
  LABOUR: "Labour & Wages",
  TRANSPORT: "Transportation & Freight",
  EQUIPMENT_RENTAL: "Equipment Rental",
  FUEL: "Fuel & Power",
  OFFICE_RENT: "Office Rent",
  UTILITIES: "Utilities & Bills",
  ADMINISTRATION: "Office Administration",
  OFFICE_MAINTENANCE: "Office Maintenance",
  OTHER: "Miscellaneous & Others",
};

export function getCategoryDisplayName(cat: string): string {
  if (expenseCategoryDisplayNames[cat]) return expenseCategoryDisplayNames[cat];
  return cat.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export const profileUpdateSchema = z.object({
  displayName: z.string().trim().min(2, "Name must contain at least 2 characters").max(120),
  contactNumber: z.string().trim().min(7, "Contact number must contain at least 7 digits").max(24).optional().nullable(),
  email: z.string().trim().email("Please enter a valid email address").max(255).optional(),
  currentPassword: z.string().optional(),
});
export type ProfileUpdateInput = z.infer<typeof profileUpdateSchema>;

export const labourTypes = ["TEMPORARY", "PERMANENT"] as const;
export const labourTypeSchema = z.enum(labourTypes);
export type LabourType = z.infer<typeof labourTypeSchema>;

export const labourStatuses = ["ACTIVE", "INACTIVE"] as const;
export const labourStatusSchema = z.enum(labourStatuses);
export type LabourStatus = z.infer<typeof labourStatusSchema>;

export const attendanceSessions = [
  "UNMARKED",
  "FULL_DAY",
  "HALF_DAY_MORNING",
  "HALF_DAY_AFTERNOON",
  "ABSENT",
  "HOLIDAY",
] as const;
export const attendanceSessionSchema = z.enum(attendanceSessions);
export type AttendanceSession = z.infer<typeof attendanceSessionSchema>;

export const attendanceSessionDisplayNames: Record<AttendanceSession, string> = {
  UNMARKED: "Unmarked",
  FULL_DAY: "Full Day",
  HALF_DAY_MORNING: "Half Day (Morning)",
  HALF_DAY_AFTERNOON: "Half Day (Afternoon)",
  ABSENT: "Absent",
  HOLIDAY: "Holiday",
};

export const labourInputSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(120),
  age: z.number().int().min(16, "Minimum age is 16").max(100, "Maximum age is 100").nullable().optional(),
  phoneNumber: z.string().trim().min(7, "Phone number must be at least 7 digits").max(20),
  aadhaarPhotoKey: z.string().nullable().optional(),
  aadhaarPhotoUrl: z.string().nullable().optional(),
  labourType: labourTypeSchema.default("TEMPORARY"),
  status: labourStatusSchema.default("ACTIVE"),
  dailyWagePaise: z.number().int().nonnegative("Daily wage cannot be negative"),
  overtimePercentage: z.number().int().min(0, "Overtime percentage must be at least 0").max(500, "Max overtime percentage is 500%").default(100),
  roleId: z.string().trim().nullable().optional(),
  projectIds: z.array(z.string().min(1)).optional().default([]),
  confirmAssignExisting: z.boolean().optional(),
});
export type LabourInput = z.infer<typeof labourInputSchema>;

export const labourUpdateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  age: z.number().int().min(16).max(100).nullable().optional(),
  phoneNumber: z.string().trim().min(7).max(20).optional(),
  aadhaarPhotoKey: z.string().nullable().optional(),
  aadhaarPhotoUrl: z.string().nullable().optional(),
  labourType: labourTypeSchema.optional(),
  status: labourStatusSchema.optional(),
  dailyWagePaise: z.number().int().nonnegative().optional(),
  overtimePercentage: z.number().int().min(0).max(500).optional(),
  roleId: z.string().trim().nullable().optional(),
  projectIds: z.array(z.string().min(1)).optional(),
}).refine((value) => Object.keys(value).length > 0, "At least one field is required for update");
export type LabourUpdateInput = z.infer<typeof labourUpdateSchema>;

export const labourRoleStatusSchema = z.enum(["ACTIVE", "INACTIVE"]);
export type LabourRoleStatus = z.infer<typeof labourRoleStatusSchema>;

export const labourRoleInputSchema = z.object({
  name: z.string().trim().min(2, "Role name must be at least 2 characters").max(60, "Role name must be at most 60 characters"),
  description: z.string().trim().max(500).optional().default(""),
});
export type LabourRoleInput = z.infer<typeof labourRoleInputSchema>;

export const labourRoleUpdateSchema = z.object({
  name: z.string().trim().min(2, "Role name must be at least 2 characters").max(60, "Role name must be at most 60 characters").optional(),
  description: z.string().trim().max(500).optional(),
  status: labourRoleStatusSchema.optional(),
});
export type LabourRoleUpdateInput = z.infer<typeof labourRoleUpdateSchema>;

export interface LabourRoleItem {
  id: string;
  name: string;
  description: string;
  status: LabourRoleStatus;
  labourerCount?: number;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LabourRolesResponse {
  items: LabourRoleItem[];
}

export const overtimeMultipliers = [
  "NONE",
  "HALF_DAY",
  "FULL_DAY",
  "1.5X",
  "2X",
  "2.5X",
  "0.5X",
  "1X",
  "ONE_AND_HALF",
  "DOUBLE",
  "TWO_AND_HALF",
] as const;
export type OvertimeMultiplier = (typeof overtimeMultipliers)[number];

export function overtimeMultiplierToValue(multiplier: OvertimeMultiplier | string | null | undefined): number {
  if (multiplier === "HALF_DAY" || multiplier === "0.5X") return 0.5;
  if (multiplier === "FULL_DAY" || multiplier === "1X") return 1.0;
  if (multiplier === "1.5X" || multiplier === "ONE_AND_HALF") return 1.5;
  if (multiplier === "2X" || multiplier === "DOUBLE") return 2.0;
  if (multiplier === "2.5X" || multiplier === "TWO_AND_HALF") return 2.5;
  return 0;
}

export function overtimeMultiplierToHours(multiplier: OvertimeMultiplier | string | null | undefined): number {
  if (multiplier === "HALF_DAY" || multiplier === "0.5X") return 4;
  if (multiplier === "FULL_DAY" || multiplier === "1X") return 8;
  if (multiplier === "1.5X" || multiplier === "ONE_AND_HALF") return 12;
  if (multiplier === "2X" || multiplier === "DOUBLE") return 16;
  if (multiplier === "2.5X" || multiplier === "TWO_AND_HALF") return 20;
  return 0;
}

export function overtimeMultiplierToLabel(multiplier: OvertimeMultiplier | string | null | undefined): string {
  if (multiplier === "HALF_DAY" || multiplier === "0.5X") return "0.5X";
  if (multiplier === "FULL_DAY" || multiplier === "1X") return "1X";
  if (multiplier === "1.5X" || multiplier === "ONE_AND_HALF") return "1.5X";
  if (multiplier === "2X" || multiplier === "DOUBLE") return "2X";
  if (multiplier === "2.5X" || multiplier === "TWO_AND_HALF") return "2.5X";
  return "No OT";
}

export function overtimeMinutesToMultiplier(minutes: number | null | undefined): OvertimeMultiplier {
  const m = Number(minutes ?? 0);
  if (m >= 360) return "FULL_DAY";
  if (m >= 120) return "HALF_DAY";
  return "NONE";
}

export function overtimeHoursToMultiplier(hours: number | null | undefined): OvertimeMultiplier {
  const h = Number(hours ?? 0);
  if (h >= 6) return "FULL_DAY";
  if (h >= 2) return "HALF_DAY";
  return "NONE";
}

export const attendanceEntrySchema = z.object({
  labourId: z.string().min(1, "Labour ID is required"),
  session: attendanceSessionSchema,
  overtimeHours: z.number().min(0, "Overtime hours cannot be negative").max(24, "Max overtime hours is 24").optional(),
  overtimeMultiplier: z.enum(overtimeMultipliers).optional(),
  overtimeFixedPaise: z.number().int().positive().nullable().optional(),
  notes: z.string().trim().max(500).optional().default(""),
});
export type AttendanceEntry = z.infer<typeof attendanceEntrySchema>;

export const recordAttendanceSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be formatted as YYYY-MM-DD"),
  entries: z.array(attendanceEntrySchema).min(1, "At least one attendance entry is required")
    .refine(entries => new Set(entries.map(entry => entry.labourId)).size === entries.length, "Each labourer may occur once in the attendance request."),
});
export type RecordAttendanceInput = z.infer<typeof recordAttendanceSchema>;

export const correctAttendanceSchema = z.object({
  session: attendanceSessionSchema,
  overtimeHours: z.number().min(0).max(24).optional(),
  overtimeMultiplier: z.enum(overtimeMultipliers).optional(),
  overtimeFixedPaise: z.number().int().positive().nullable().optional(),
  payHoliday: z.boolean().optional(),
  changeReason: z.string().trim().min(3, "Change reason must be at least 3 characters").max(500),
  notes: z.string().trim().max(500).optional(),
}).refine(input => input.payHoliday === undefined || input.session === "HOLIDAY", {
  path: ["payHoliday"], message: "Holiday pay requires Holiday attendance.",
});
export type CorrectAttendanceInput = z.infer<typeof correctAttendanceSchema>;

export const vendorTypeCodes = [
  "BUILDING_MATERIALS",
  "ELECTRICAL",
  "PLUMBING",
  "PAINTING",
  "HARDWARE",
  "EQUIPMENT_RENTAL",
  "TRANSPORTATION",
  "OTHER",
] as const;

const emptyStringToNull = (val: unknown) => {
  if (typeof val === "string") {
    const trimmed = val.trim();
    return trimmed === "" ? null : trimmed;
  }
  return val;
};

const vendorPhonePattern = /^(?=.*\d)[0-9+()\s-]+$/;
export const isValidVendorPhoneNumber = (value: string): boolean => vendorPhonePattern.test(value.trim());

export const normalizeVendorPhoneNumber = (value: string): string => {
  const trimmed = value.trim();
  if (!isValidVendorPhoneNumber(trimmed)) return trimmed;
  const compact = trimmed.replace(/[()\s-]/g, "");
  if (/^\+91\d{10}$/.test(compact)) return compact.slice(3);
  if (/^0\d{10}$/.test(compact)) return compact.slice(1);
  return compact;
};

const vendorPhoneSchema = z.preprocess(
  (value) => typeof value === "string" && value.trim()
    ? normalizeVendorPhoneNumber(value)
    : emptyStringToNull(value),
  z.string().regex(
    /^(?=.*\d)[0-9+()\s-]+$/,
    "Enter a valid contact number using digits, spaces, +, - or parentheses",
  ).nullable().optional(),
);

export const vendorInputSchema = z.object({
  name: z.string().trim().min(2, "Vendor name must be at least 2 characters").max(160, "Vendor name cannot exceed 160 characters"),
  vendorType: z.string().trim().min(2, "Vendor type is required").max(80),
  vendorTypeId: z.preprocess(emptyStringToNull, z.string().trim().min(1).nullable().optional()),
  description: z.preprocess(emptyStringToNull, z.string().trim().max(1000).nullable().optional().default("")),
  shopName: z.preprocess(emptyStringToNull, z.string().trim().max(160).nullable().optional()),
  address: z.preprocess(
    emptyStringToNull,
    z.string().trim().min(1, "Shop location is required").max(500),
  ),
  city: z.preprocess(emptyStringToNull, z.string().trim().max(100).nullable().optional()),
  state: z.preprocess(emptyStringToNull, z.string().trim().max(100).nullable().optional()),
  pincode: z.preprocess(
    emptyStringToNull,
    z.string().trim().regex(/^\d{6}$/, "PIN code must be exactly 6 digits").nullable().optional(),
  ),
  contactPerson: z.preprocess(emptyStringToNull, z.string().trim().max(120).nullable().optional()),
  phone: vendorPhoneSchema,
  email: z.preprocess(
    emptyStringToNull,
    z.string().trim().email("Invalid email address").nullable().optional(),
  ),
  gstin: z.preprocess(
    emptyStringToNull,
    z.string().trim().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i, "Invalid GSTIN format (15 characters, e.g. 22AAAAA0000A1Z5)").nullable().optional(),
  ),
  googleMapsUrl: z.preprocess(
    emptyStringToNull,
    z.string().trim().url("Invalid Google Maps URL (must start with http:// or https://)").nullable().optional(),
  ),
  isActive: z.boolean().default(true).optional(),
});
export type VendorInput = z.infer<typeof vendorInputSchema>;

export const vendorUpdateSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  vendorType: z.string().trim().min(2).max(80).optional(),
  vendorTypeId: z.preprocess(emptyStringToNull, z.string().trim().min(1).nullable().optional()),
  description: z.preprocess(emptyStringToNull, z.string().trim().max(1000).nullable().optional()),
  shopName: z.preprocess(emptyStringToNull, z.string().trim().max(160).nullable().optional()),
  address: z.preprocess(emptyStringToNull, z.string().trim().max(500).nullable().optional()),
  city: z.preprocess(emptyStringToNull, z.string().trim().max(100).nullable().optional()),
  state: z.preprocess(emptyStringToNull, z.string().trim().max(100).nullable().optional()),
  pincode: z.preprocess(
    emptyStringToNull,
    z.string().trim().regex(/^\d{6}$/, "PIN code must be exactly 6 digits").nullable().optional(),
  ),
  contactPerson: z.preprocess(emptyStringToNull, z.string().trim().max(120).nullable().optional()),
  phone: vendorPhoneSchema,
  email: z.preprocess(
    emptyStringToNull,
    z.string().trim().email("Invalid email address").nullable().optional(),
  ),
  gstin: z.preprocess(
    emptyStringToNull,
    z.string().trim().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i, "Invalid GSTIN format (15 characters, e.g. 22AAAAA0000A1Z5)").nullable().optional(),
  ),
  googleMapsUrl: z.preprocess(
    emptyStringToNull,
    z.string().trim().url("Invalid Google Maps URL (must start with http:// or https://)").nullable().optional(),
  ),
  isActive: z.boolean().optional(),
}).refine((val) => Object.keys(val).length > 0, "At least one field is required for update");
export type VendorUpdateInput = z.infer<typeof vendorUpdateSchema>;

export const vendorStatusSchema = z.object({
  isActive: z.boolean(),
});
export type VendorStatusInput = z.infer<typeof vendorStatusSchema>;

export interface VendorItem {
  id: string;
  name: string;
  vendorType: string;
  vendorTypeId?: string | null;
  description: string;
  shopName?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  contactPerson?: string | null;
  phone?: string | null;
  email?: string | null;
  gstin?: string | null;
  googleMapsUrl?: string | null;
  isActive: boolean;
  createdBy: string;
  creatorName?: string;
  totalExpensesCount?: number;
  totalBilledPaise?: number;
  totalPaidPaise?: number;
  outstandingPaise?: number;
  createdAt: string;
  updatedAt: string;
}

export const vendorPaymentSchema = z.object({
  expenseId: z.string().uuid("Invalid expense ID"),
  sourceAccountId: z.union([z.uuid("Invalid source account ID"), z.literal("company-funds")]).optional().nullable(),
  fundingSource: z.enum(["FINANCIAL_ACCOUNT", "SUPERVISOR_PERSONAL"]).default("FINANCIAL_ACCOUNT"),
  amountPaise: z.number().int().positive("Amount must be greater than zero"),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid payment date"),
  paymentMode: z.enum(["BANK_TRANSFER", "UPI", "CHEQUE", "CASH", "OTHER"]),
  reference: z.string().trim().max(120).default(""),
  notes: z.string().trim().max(1000).default(""),
  idempotencyKey: z.string().uuid("Invalid idempotency key"),
});
export type VendorPaymentInput = z.infer<typeof vendorPaymentSchema>;

export const reimbursementPaymentSchema = z.object({
  claimId: z.string().uuid("Invalid claim ID"),
  sourceAccountId: z.string().uuid("Invalid source account ID"),
  amountPaise: z.number().int().positive("Amount must be greater than zero"),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid payment date"),
  paymentMode: z.enum(["BANK_TRANSFER", "UPI", "CHEQUE", "CASH", "OTHER"]),
  reference: z.string().trim().max(120).default(""),
  notes: z.string().trim().max(1000).default(""),
  idempotencyKey: z.string().uuid("Invalid idempotency key"),
});
export type ReimbursementPaymentInput = z.infer<typeof reimbursementPaymentSchema>;

export const labourPaymentSchema = z.object({
  labourId: z.string().min(1, "Labour ID is required"),
  amountPaise: z.number().int().safe().nonnegative("Payment amount cannot be negative"),
  paymentDate: z.iso.date("Enter a valid payment date in YYYY-MM-DD format"),
  paymentMode: z.enum(["CASH", "BANK_TRANSFER", "UPI", "CHEQUE", "OTHER"]).default("CASH"),
  fundingSource: z.enum(["FINANCIAL_ACCOUNT", "SUPERVISOR_PERSONAL"]).default("FINANCIAL_ACCOUNT"),
  sourceAccountId: z.string().optional().nullable(),
  reference: z.string().trim().max(120).default(""),
  notes: z.string().trim().max(1000).default(""),
  paymentKind: z.enum(["WAGE", "ADVANCE"]).default("WAGE"),
  confirmationToken: z.string().min(1).max(128).optional(),
  projectAllocations: z.array(z.object({
    projectId: z.string().min(1),
    amountPaise: z.number().int().nonnegative(),
  })).optional().default([]),
  idempotencyKey: z.string().min(1, "Idempotency key is required"),
});
export type LabourPaymentInput = z.infer<typeof labourPaymentSchema>;

export interface LabourWagePaymentReview {
  earnedPaise: number;
  grossEarnedPaise?: number;
  fineDeductionPaise?: number;
  pendingFinePaise?: number;
  wagesPaidPaise: number;
  advancesPaidPaise: number;
  runningBalancePaise: number;
  netPayablePaise: number;
  remainingPayablePaise: number;
  advanceOffsetPaise?: number;
  canSettleWithoutCash?: boolean;
  projects: Array<{ projectId: string; name: string; netPayablePaise: number; paymentPaise: number; advanceOffsetPaise: number; requiresReconciliation: boolean }>;
  datesToLock: Array<{ id: string; date: string; projectId: string }>;
  token?: string;
}

export interface LabourBalanceItem {
  labourId: string;
  labourName: string;
  labourType: string;
  phoneNumber: string;
  dailyWagePaise: number;
  overtimePercentage: number;
  projectId: string;
  projectName?: string;
  projectCode?: string;
  projectBalancePaise?: number | null;
  totalEarnedWagesPaise: number;
  totalBaseWagesPaise: number;
  totalOvertimeWagesPaise: number;
  totalSettledWagesPaise: number;
  totalPaidCashPaise: number;
  totalAdvancesIssuedPaise: number;
  totalAdvancesRecoveredPaise: number;
  outstandingAdvancePaise: number;
  unsettledWagesPaise: number;
  netPayablePaise: number;
  paymentStatus: "SETTLED" | "PARTIALLY_PAID" | "UNPAID" | "ADVANCE_OUTSTANDING";
  lastPaymentDate?: string | null;
}

export interface LabourPaymentItem {
  id: string;
  labourId: string;
  labourName?: string;
  projectId: string;
  projectName?: string;
  fundingSource: "FINANCIAL_ACCOUNT" | "SUPERVISOR_PERSONAL";
  sourceAccountId?: string | null;
  sourceAccountName?: string | null;
  amountPaise: number;
  wageSettlementPaise: number;
  advancePaise: number;
  advanceRecoveredPaise: number;
  paymentDate: string;
  paymentMode: string;
  reference: string;
  notes: string;
  receiptFileName?: string | null;
  recordedBy: string;
  recordedByName?: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface LabourAdvanceItem {
  id: string;
  labourId: string;
  labourName?: string;
  projectId: string;
  projectName?: string;
  paymentId: string;
  originalAmountPaise: number;
  recoveredAmountPaise: number;
  remainingAmountPaise: number;
  status: "OPEN" | "PARTIALLY_RECOVERED" | "RECOVERED";
  notes: string;
  createdBy: string;
  creatorName?: string;
  createdAt: string;
  updatedAt: string;
}




export const employeeFundRequestStatuses = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
  "DISBURSED",
] as const;
export const employeeFundRequestStatusSchema = z.enum(employeeFundRequestStatuses);
export type EmployeeFundRequestStatus = z.infer<typeof employeeFundRequestStatusSchema>;

export const employeeFundRequestInputSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
  projectId: z.string().uuid("Valid project ID is required").nullish(),
  requestedAmountPaise: z.number().int().positive("Requested amount must be greater than zero"),
  purpose: z.string().trim().min(2, "Purpose must be at least 2 characters").max(1000),
  description: z.string().trim().max(2000).optional().default(""),
});
export type EmployeeFundRequestInput = z.infer<typeof employeeFundRequestInputSchema>;

export const employeeFundRequestReviewSchema = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  approvedAmountPaise: z.number().int().positive("Approved amount must be positive").optional(),
  reason: z.string().trim().max(1000).default(""),
  idempotencyKey: z.string().uuid("Valid idempotency key is required").optional(),
});
export type EmployeeFundRequestReviewInput = z.infer<typeof employeeFundRequestReviewSchema>;

export const employeeFundRequestDisburseSchema = z.object({
  transferDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Valid transfer date (YYYY-MM-DD) is required").optional(),
  paymentMode: z.string().trim().min(2).max(50).default("BANK_TRANSFER"),
  reference: z.string().trim().max(120).default(""),
  notes: z.string().trim().max(1000).default(""),
  idempotencyKey: z.string().uuid("Valid idempotency key is required").optional(),
});
export type EmployeeFundRequestDisburseInput = z.infer<typeof employeeFundRequestDisburseSchema>;

export interface EmployeeFundRequestItem {
  id: string;
  projectId: string;
  projectName?: string;
  projectCode?: string;
  requesterEmployeeId: string;
  requesterName?: string;
  requesterDesignation?: string;
  requestedAmountPaise: number;
  approvedAmountPaise?: number | null;
  purpose: string;
  description?: string | null;
  status: EmployeeFundRequestStatus;
  reviewedBy?: string | null;
  reviewerName?: string | null;
  reviewedAt?: string | null;
  approvalReason?: string | null;
  rejectionReason?: string | null;
  fundTransferId?: string | null;
  fundTransferReference?: string | null;
  disbursedAmountPaise?: number | null;
  disbursedBy?: string | null;
  disburserName?: string | null;
  disbursedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmployeeAssignedProjectOption {
  id: string;
  name: string;
  projectCode: string;
  status: string;
}

export interface EmployeeBalanceAccountItem {
  accountId: string;
  projectId: string;
  projectName: string;
  projectCode: string;
  accountName: string;
  availablePaise: number;
  reservedPaise: number;
}

export const materialUnits = [
  "Nos",
  "Bags",
  "Kg",
  "Ton",
  "CFT",
  "Sq.ft",
  "Sq.m",
  "Litres",
  "Metres",
  "Feet",
  "Meter",
  "Cubic Feet",
  "Liters",
  "Box",
  "Set",
] as const;
export type MaterialUnit = (typeof materialUnits)[number];

export const employeeMaterialUnits = materialUnits;

export const materialStatusSchema = z.enum(["ACTIVE", "INACTIVE"]);
export type MaterialStatus = z.infer<typeof materialStatusSchema>;

export const materialInputSchema = z.object({
  name: z.string().trim().min(1, "Material name is required").max(200),
  unit: z.string().trim().min(1, "Unit is required").max(50),
  description: z.string().trim().max(1000).optional().default(""),
});
export type MaterialInput = z.infer<typeof materialInputSchema>;

export const materialUpdateSchema = z.object({
  name: z.string().trim().min(1, "Material name is required").max(200).optional(),
  unit: z.string().trim().min(1, "Unit is required").max(50).optional(),
  description: z.string().trim().max(1000).optional(),
  status: materialStatusSchema.optional(),
});
export type MaterialUpdateInput = z.infer<typeof materialUpdateSchema>;

export interface MaterialItem {
  id: string;
  name: string;
  unit: string;
  description: string;
  status: MaterialStatus;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MaterialsResponse {
  items: MaterialItem[];
}

export const purchaseMaterialItemSchema = z.object({
  materialId: z.string().uuid().optional(),
  materialName: z.string().trim().min(1, "Material name is required").max(200),
  quantity: z.number().positive("Quantity must be greater than zero"),
  unit: z.string().trim().min(1, "Unit is required").max(40),
  unitPricePaise: z.number().int().positive("Unit price must be greater than zero"),
});
export type PurchaseMaterialItemInput = z.infer<typeof purchaseMaterialItemSchema>;

export const employeeMaterialPurchaseSchema = z.object({
  projectId: z.string().uuid("Valid project ID is required"),
  vendorId: z.string().uuid("Valid vendor ID is required"),
  purchaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Valid purchase date (YYYY-MM-DD) is required"),
  notes: z.string().trim().max(1000).optional().default(""),
  amountPaise: z.number().int().positive("Total amount must be greater than zero").optional(),
  items: z.array(purchaseMaterialItemSchema).max(50).default([]),
  idempotencyKey: z.string().uuid("Valid idempotency key is required"),
}).refine(
  (data) => (data.items && data.items.length > 0) || (typeof data.amountPaise === "number" && data.amountPaise > 0),
  { message: "Either material items or a positive total amount is required" },
);
export type EmployeeMaterialPurchaseInput = z.infer<typeof employeeMaterialPurchaseSchema>;

export const employeeFundReturnInputSchema = z.object({
  projectId: z.string().uuid("Valid project ID is required").nullish(),
  amountPaise: z.number().int().positive("Return amount must be greater than zero"),
  transferDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Valid date (YYYY-MM-DD) is required").optional(),
  paymentMode: z.string().trim().min(2).max(50).default("BANK_TRANSFER"),
  reference: z.string().trim().max(120).optional().default(""),
  notes: z.string().trim().max(1000).optional().default(""),
  idempotencyKey: z.string().uuid("Valid idempotency key is required"),
});
export type EmployeeFundReturnInput = z.infer<typeof employeeFundReturnInputSchema>;

export const employeeFundReturnDecisionSchema = z.object({
  decision: z.enum(["CONFIRM", "REJECT"]),
  reason: z.string().trim().max(1000).default(""),
  idempotencyKey: z.string().uuid("Valid idempotency key is required").optional(),
});
export type EmployeeFundReturnDecisionInput = z.infer<typeof employeeFundReturnDecisionSchema>;

export interface EmployeePurchaseItemDetail {
  id: string;
  materialId?: string | null;
  materialName: string;
  quantity: number;
  unit: string;
  unitPricePaise: number;
  totalPaise: number;
}

export type ExpenseType = "MATERIAL" | "OTHER";
export type ExpensePaymentType = "EXPENSE" | "ADVANCE_GIVEN" | "OTHER_MOVEMENT";
export type ExpensePaymentMethod = "CASH" | "UPI" | "BANK_TRANSFER" | "CHEQUE" | "OTHER";
export const otherExpenseCategoryList = [
  "TRANSPORT",
  "FOOD",
  "SITE_EXPENSES",
  "OFFICE_EXPENSES",
  "MISCELLANEOUS",
  "OTHER",
] as const;
export type OtherExpenseCategory = (typeof otherExpenseCategoryList)[number];

export const otherExpensePaymentTypeList = [
  "EXPENSE",
  "ADVANCE_GIVEN",
  "OTHER_MOVEMENT",
] as const;

export const otherExpensePaymentMethodList = [
  "CASH",
  "UPI",
  "BANK_TRANSFER",
  "CHEQUE",
  "OTHER",
] as const;

export const otherExpenseItemSchema = z.object({
  id: z.string().optional(),
  materialId: z.string().optional().nullable(),
  materialName: z.string().min(1, "Material Name is required"),
  quantity: z.number().positive("Quantity must be greater than zero"),
  unit: z.string().optional().default("Nos"),
  totalPaise: z.number().int().positive("Total price must be greater than zero"),
  unitPricePaise: z.number().int().optional(),
});
export type OtherExpenseItem = z.infer<typeof otherExpenseItemSchema>;

export const otherExpenseInputSchema = z.object({
  projectId: z.string().optional().nullable(),
  vendorId: z.string().optional().nullable(),
  category: z.string().min(1).default("OTHER"),
  paymentType: z.enum(["EXPENSE", "ADVANCE_GIVEN", "OTHER_MOVEMENT"]).default("EXPENSE"),
  payeeName: z.string().optional().nullable().default(""),
  amountPaise: z.number().int().positive("Amount must be greater than zero"),
  purchasePayment: z.discriminatedUnion("type", [
    z.object({ type: z.literal("FULL") }),
    z.object({ type: z.literal("PARTIAL"), amountPaise: z.number().int().positive() }),
    z.object({ type: z.literal("UNPAID") }),
  ]).optional(),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format"),
  paymentMethod: z.enum(["CASH", "UPI", "BANK_TRANSFER", "CHEQUE", "OTHER"]).default("CASH"),
  description: z.string().min(1, "Purpose / Description is required"),
  notes: z.string().optional().nullable(),
  idempotencyKey: z.string().min(1),
  expenseTypeId: z.string().optional().nullable(),
  expenseTypeName: z.string().optional().nullable(),
  items: z.array(otherExpenseItemSchema).optional().default([]),
});
export type OtherExpenseInput = z.infer<typeof otherExpenseInputSchema>;

export interface EmployeeMaterialPurchaseRecord {
  id: string;
  projectId: string | null;
  projectName: string;
  projectCode: string;
  accountId: string;
  vendorId: string;
  vendorName: string;
  vendorType: string;
  vendorTypeName?: string | null;
  employeeId: string | null;
  employeeName: string;
  purchaseDate: string;
  description: string;
  totalAmountPaise: number;
  amountPaidPaise: number;
  outstandingPaise: number;
  paymentStatus: string;
  reference: string;
  receiptR2Key: string | null;
  receiptFileName: string | null;
  items: EmployeePurchaseItemDetail[];
  createdAt: string;
  expenseType?: "MATERIAL" | "OTHER";
  category?: string;
  paymentType?: "EXPENSE" | "ADVANCE_GIVEN" | "OTHER_MOVEMENT";
  paymentMethod?: string;
  paymentMethods?: string[];
  payeeName?: string;
  notes?: string;
  expenseTypeId?: string | null;
  expenseTypeName?: string | null;
}

export interface EmployeeFundReturnRecord {
  id: string;
  projectId: string;
  projectName: string;
  projectCode: string;
  fromAccountId: string;
  toAccountId: string;
  employeeId: string | null;
  employeeName: string;
  amountPaise: number;
  transferDate: string;
  paymentMode: string;
  reference: string;
  notes: string;
  status: "PENDING_RECEIPT" | "CONFIRMED" | "REJECTED";
  decidedBy: string | null;
  deciderName: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  createdAt: string;
}

export interface EmployeeUnifiedTransactionRecord {
  id: string;
  type: "FUNDS_RECEIVED" | "MATERIAL_PURCHASE" | "OTHER_EXPENSE" | "LABOUR_PAYMENT" | "FUNDS_RETURNED";
  signedAmountPaise: number;
  amountPaise: number;
  projectId: string | null;
  projectName: string;
  projectCode: string;
  timestamp: string;
  actorName: string;
  referenceId: string;
  counterparty: string;
  description: string;
  status: string;
  receiptAvailable: boolean;
  expenseId?: string | null;
  receiptFileName?: string | null;
  paymentType?: "EXPENSE" | "ADVANCE_GIVEN" | "OTHER_MOVEMENT";
}

export interface EmployeeVendorOption {
  id: string;
  name: string;
  vendorType: string;
  contactNumber: string;
}

export interface EmployeeMoneyWorkspaceResponse {
  usesCommonEmployeeWallet?: boolean;
  isAdmin: boolean;
  usesCommonCompanyWallet?: boolean;
  companyWalletAvailablePaise?: number;
  employeeId: string | null;
  assignedProjects: EmployeeAssignedProjectOption[];
  vendors: EmployeeVendorOption[];
  summary: {
    totalAvailablePaise: number;
    totalReceivedPaise: number;
    totalSpentPaise: number;
    totalReturnedPaise: number;
  };
  balances: {
    totalAvailablePaise: number;
    totalReservedPaise: number;
    accounts: EmployeeBalanceAccountItem[];
  };
  requests: EmployeeFundRequestItem[];
  purchases: EmployeeMaterialPurchaseRecord[];
  returns: EmployeeFundReturnRecord[];
  transactions: EmployeeUnifiedTransactionRecord[];
}

export interface MoneyManagementSummary {
  totalContractValuePaise: number;
  totalReceivedPaise: number;
  totalOutstandingPaise: number;
  totalAllocatedToEmployeesPaise: number;
  totalUnallocatedFundsPaise: number;
  companyWalletAvailablePaise?: number;
  companyWalletReservedPaise?: number;
  usesCommonCompanyWallet?: boolean;
  totalEmployeeCustodyBalancePaise: number;
  totalProjectCount: number;
  activeProjectCount: number;
}

export interface MoneyManagementProjectItem {
  projectId: string;
  projectName: string;
  projectCode: string;
  projectStatus: string;
  clientId: string;
  clientName: string;
  clientEmail: string;
  agreedValuePaise: number;
  totalReceivedPaise: number;
  pendingReceivedPaise: number;
  outstandingReceivablePaise: number;
  isOverpaid: boolean;
  overpaymentPaise: number;
  employeeFundsAllocatedPaise: number;
  employeeCustodyBalancePaise: number;
  availableUnallocatedPaise: number;
  totalActualSpentPaise?: number;
  projectCashRemainingPaise?: number;
  paymentStatus: "PAID" | "PARTIALLY_PAID" | "UNPAID" | "OVERPAID";
  createdAt: string;
}

export interface MoneyManagementProjectDetail {
  summary?: ProjectFinancialSummary;
  project: {
    id: string;
    name: string;
    projectCode: string;
    status: string;
    address: string;
    createdAt: string;
    expectedStartDate?: string | null;
    expectedCompletionDate?: string | null;
  };
  client: {
    id: string;
    name: string;
    email: string;
    contactNumber?: string | null;
  };
  contract: {
    agreedValuePaise: number;
    clientBudgetPaise?: number | null;
    estimatedCostPaise?: number | null;
  };
  clientPayments: {
    totalAgreedPaise: number;
    totalReceivedPaise: number;
    totalPendingPaise: number;
    outstandingPaise: number;
    isOverpaid: boolean;
    overpaymentPaise: number;
    confirmedHistory: Array<{
      id: string;
      amountPaise: number;
      paymentDate: string;
      paymentMode: string;
      transactionReference: string;
      notes: string;
      receiptR2Key?: string | null;
      receiptFileName?: string | null;
      decidedAt?: string | null;
    }>;
    pendingSubmissions: Array<{
      id: string;
      amountPaise: number;
      paymentDate: string;
      paymentMode: string;
      transactionReference: string;
      notes: string;
      receiptR2Key?: string | null;
      receiptFileName?: string | null;
      submittedBy: string;
    }>;
    paymentRequests?: Array<{
      id: string;
      amountPaise: number;
      fulfilledAmountPaise: number;
      purpose: string;
      description?: string | null;
      status: string;
      createdAt: string;
      dueDate?: string | null;
      requesterName?: string;
    }>;
    totalPendingRequestsPaise?: number;
  };
  employeeAllocations: {
    totalAllocatedPaise: number;
    totalCustodyBalancePaise: number;
    transfers: Array<{
      id: string;
      fromAccountId: string;
      toAccountId: string;
      fromAccountName?: string;
      toAccountName?: string;
      recipientName?: string;
      amountPaise: number;
      transferDate: string;
      paymentMode: string;
      status: string;
      reference: string;
      transferType: string;
      notes: string;
      createdAt: string;
    }>;
    accounts: Array<{
      id: string;
      name: string;
      holderType: string;
      holderEmployeeId?: string | null;
      employeeName?: string | null;
      availablePaise: number;
      reservedPaise: number;
    }>;
    fundRequests: EmployeeFundRequestItem[];
  };
  availableFunds: {
    confirmedClientReceiptsPaise: number;
    companyAccountAvailablePaise: number;
    companyAccountReservedPaise: number;
    pendingTransfersPaise: number;
    availableForFutureTransfersPaise: number;
    usesCommonCompanyWallet?: boolean;
  };
}

export interface ProjectFinancialSummary {
  contractValuePaise: number;
  totalReceivedPaise: number;
  actualSpendingPaise: number;
  projectCashRemainingPaise: number;
  companyFundsPaise: number;
  employeeFundsPaise: number;
  outstandingClientPaymentPaise: number;
  isOverpaid: boolean;
  overpaymentPaise: number;
  pendingEmployeeRequestsPaise: number;
}

export type PassbookTransactionType =
  | "CLIENT_RECEIPT"
  | "FUND_TRANSFER"
  | "EXPENSE"
  | "LABOUR_PAYMENT"
  | "VENDOR_PAYMENT"
  | "REIMBURSEMENT"
  | "EXPENSE_REVERSAL"
  | "PROJECT_CREATED";

export interface ProjectPassbookEntry {
  id: string;
  timestamp: string;
  date: string;
  transactionReference: string;
  particulars: string;
  transactionType: PassbookTransactionType;
  paidBy: string;
  paidTo: string;
  creditPaise: number;
  debitPaise: number;
  isInternalTransfer: boolean;
  internalTransferDirection?: "OUTGOING" | "INCOMING";
  runningBalancePaise: number;
  status: "CONFIRMED" | "PENDING" | "REVERSED" | "RECORDED";
  category?: string;
  paymentMode?: string;
  employeeId?: string | null;
  employeeName?: string | null;
  vendorId?: string | null;
  vendorName?: string | null;
  labourId?: string | null;
  labourName?: string | null;
  sourceAccountId?: string | null;
  sourceAccountName?: string | null;
  destinationAccountId?: string | null;
  destinationAccountName?: string | null;
  receiptR2Key?: string | null;
  receiptFileName?: string | null;
  notes?: string;
  sourceRecordType: "CLIENT_PAYMENT" | "FUND_TRANSFER" | "EXPENSE" | "LABOUR_PAYMENT" | "VENDOR_PAYMENT" | "REIMBURSEMENT" | "PROJECT";
  sourceRecordId: string;
}

export interface ProjectPassbookResponse {
  projectId: string;
  projectName: string;
  projectCode: string;
  openingBalancePaise: number;
  closingBalancePaise: number;
  totalCreditsPaise: number;
  totalDebitsPaise: number;
  totalInternalTransfersPaise: number;
  balanceBroughtForwardPaise: number;
  items: ProjectPassbookEntry[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

export interface EmployeeFundUtilizationItem {
  employeeId: string;
  employeeName: string;
  employeeCode?: string | null;
  designation?: string | null;
  role: string;
  contactNumber?: string | null;
  accountId: string;
  accountName: string;
  totalFundsReceivedPaise: number;
  totalActualSpendingPaise: number;
  currentCustodyBalancePaise: number;
  reservedPaise: number;
  pendingRequestsPaise: number;
  pendingRequestsCount: number;
  lastTransactionDate?: string | null;
}

export interface EmployeePassbookItem {
  id: string;
  timestamp: string;
  date: string;
  transactionReference: string;
  purpose: string;
  paidToOrReceivedFrom: string;
  transactionType: PassbookTransactionType;
  creditPaise: number;
  debitPaise: number;
  runningCustodyBalancePaise: number;
  status: string;
  paymentMode?: string;
  receiptR2Key?: string | null;
  receiptFileName?: string | null;
  notes?: string;
  sourceRecordType: string;
  sourceRecordId: string;
}

export interface EmployeePassbookResponse {
  projectId: string;
  employeeId: string;
  employeeName: string;
  accountId: string;
  accountName: string;
  openingCustodyBalancePaise: number;
  closingCustodyBalancePaise: number;
  totalReceivedPaise: number;
  totalSpentPaise: number;
  items: EmployeePassbookItem[];
}

export const adminResetDataSchema = z.object({
  confirmationText: z.literal("RESET ERP DATA"),
  password: z.string().min(1, "Password is required").max(128),
  requestId: z.uuid(),
  confirmEnvironment: z.string().optional(),
  environmentConfirmation: z.string().optional(),
});

export type AdminResetDataInput = z.infer<typeof adminResetDataSchema>;

export type ErpResetPhase = "DRAINING" | "DATABASE" | "FILES" | "BRANDING" | "DEFAULTS" | "VERIFY" | "COMPLETE" | "FAILED";
export type ErpResetRecord = {
  id: string;
  phase: ErpResetPhase;
  reason?: string;
  /** Diagnostic progress data; never contains credentials or business data. */
  elapsedMs?: number;
  activeRequests?: number;
  earliestRequestExpiry?: number;
};

// ==========================================
// PAYROLL MANAGEMENT SCHEMAS & TYPES
// ==========================================

export const pfModeSchema = z.enum(["STATUTORY", "FIXED", "NOT_APPLICABLE"]);
export type PfMode = z.infer<typeof pfModeSchema>;

export const esiModeSchema = z.enum(["STATUTORY", "FIXED", "NOT_APPLICABLE"]);
export type EsiMode = z.infer<typeof esiModeSchema>;

export const payrollStatusSchema = z.enum([
  "DRAFT",
  "CALCULATED",
  "APPROVED",
  "PARTIALLY_PAID",
  "PAID",
]);
export type PayrollStatus = z.infer<typeof payrollStatusSchema>;

export const paymentMethodSchema = z.enum([
  "BANK_TRANSFER",
  "CHEQUE",
  "CASH",
  "UPI",
  "NEFT_RTGS",
]);
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

export const payrollDivisorModeSchema = z.enum([
  "CALENDAR_DAYS",
  "FIXED_30",
  "FIXED_26",
]);
export type PayrollDivisorMode = z.infer<typeof payrollDivisorModeSchema>;

export const payrollOvertimeDayTypes = ["WORKDAY", "WEEKLY_OFF", "HOLIDAY"] as const;
export const payrollOvertimeSalaryComponents = ["BASIC", "DA", "HRA", "OTHER_ALLOWANCES"] as const;
export type PayrollOvertimeDayType = (typeof payrollOvertimeDayTypes)[number];

const overtimeHourlyPaise = z.number().int().min(1).max(100_000_000);
const overtimePaymentRateSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("FIXED_HOURLY"), hourlyPaise: overtimeHourlyPaise }),
  z.object({ method: z.literal("SALARY_MULTIPLIER"), multiplier: z.number().min(1).max(10) }),
]);
export type PayrollOvertimePaymentRate = z.infer<typeof overtimePaymentRateSchema>;

const overtimePaymentRates = z.object({
  WORKDAY: overtimePaymentRateSchema,
  WEEKLY_OFF: overtimePaymentRateSchema,
  HOLIDAY: overtimePaymentRateSchema,
});

export const payrollOvertimePaymentRulesSchema = z.object({
  enabled: z.boolean(),
  salaryComponents: z.array(z.enum(payrollOvertimeSalaryComponents)).min(1).max(4)
    .refine((components) => new Set(components).size === components.length, "Select each salary component once"),
  workingTime: z.discriminatedUnion("basis", [
    z.object({ basis: z.literal("FIXED_MONTHLY"), minutes: z.number().int().min(60).max(44_640) }),
    z.object({ basis: z.literal("PAYROLL_DIVISOR"), minutes: z.number().int().min(60).max(1_440) }),
  ]),
  statutoryOrdinaryHourlyPaise: overtimeHourlyPaise.nullable(),
  rates: overtimePaymentRates,
  employeeOverrides: z.array(z.object({
    employeeId: z.string().trim().min(1).max(128),
    statutoryOrdinaryHourlyPaise: overtimeHourlyPaise.optional(),
    rates: overtimePaymentRates.partial(),
  })).max(500).default([]),
}).superRefine((rules, context) => {
  if (rules.enabled && rules.statutoryOrdinaryHourlyPaise === null) {
    context.addIssue({ code: "custom", path: ["statutoryOrdinaryHourlyPaise"], message: "Enter the applicable statutory ordinary hourly wage" });
  }
  if (new Set(rules.employeeOverrides.map((override) => override.employeeId)).size !== rules.employeeOverrides.length) {
    context.addIssue({ code: "custom", path: ["employeeOverrides"], message: "Use one overtime override per employee" });
  }
});
export type PayrollOvertimePaymentRules = z.infer<typeof payrollOvertimePaymentRulesSchema>;

export function getStatutoryOvertimeWage(rules: PayrollOvertimePaymentRules | undefined, employeeId: string) {
  const employeeWage = rules?.employeeOverrides.find((override) => override.employeeId === employeeId)?.statutoryOrdinaryHourlyPaise;
  return Math.max(rules?.statutoryOrdinaryHourlyPaise ?? 0, employeeWage ?? 0);
}

export const DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES: PayrollOvertimePaymentRules = {
  enabled: false,
  salaryComponents: ["BASIC", "DA"],
  workingTime: { basis: "PAYROLL_DIVISOR", minutes: 480 },
  statutoryOrdinaryHourlyPaise: null,
  rates: {
    WORKDAY: { method: "SALARY_MULTIPLIER", multiplier: 2 },
    WEEKLY_OFF: { method: "SALARY_MULTIPLIER", multiplier: 2 },
    HOLIDAY: { method: "SALARY_MULTIPLIER", multiplier: 2 },
  },
  employeeOverrides: [],
};

export const payrollSettingsSchema = z.object({
  automatedPayrollEnabled: z.boolean().optional(),
  overtimePaymentRules: payrollOvertimePaymentRulesSchema.optional(),
  effectiveFrom: z.string().min(4).max(10),
  payrollDivisorMode: payrollDivisorModeSchema.default("CALENDAR_DAYS"),
  customDivisor: z.number().int().min(1).max(31).nullable().optional(),
  pfWageCeilingPaise: z.number().int().min(0).default(1500000),
  pfEmployeeRatePercent: z.number().min(0).max(100).default(12),
  pfEmployerRatePercent: z.number().min(0).max(100).default(12),
  pfRestrictToCeiling: z.boolean().default(true),
  esiWageCeilingPaise: z.number().int().min(0).default(2100000),
  esiEmployeeRatePercent: z.number().min(0).max(100).default(0.75),
  esiEmployerRatePercent: z.number().min(0).max(100).default(3.25),
  ptRulesJson: z.string().default("[]"),
  showPfColumn: z.boolean().default(true),
  showEsiColumn: z.boolean().default(true),
  showPtColumn: z.boolean().default(true),
  isActive: z.boolean().default(true),
});
export type PayrollSettingsInput = z.infer<typeof payrollSettingsSchema>;

export const employeePayrollConfigSchema = z.object({
  employeeId: z.string().min(1),
  monthlyGrossPaise: z.number().int().min(0),
  basicSalaryPaise: z.number().int().min(0),
  daPaise: z.number().int().min(0).default(0),
  hraPaise: z.number().int().min(0).default(0),
  otherAllowancesPaise: z.number().int().min(0).default(0),
  effectiveDate: z.string().min(4).max(10),
  payrollStatus: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
  pfMode: pfModeSchema.default("STATUTORY"),
  fixedPfPaise: z.number().int().min(0).default(0),
  esiMode: esiModeSchema.default("STATUTORY"),
  fixedEsiPaise: z.number().int().min(0).default(0),
  ptApplicable: z.boolean().default(false),
  otherDeductionsPaise: z.number().int().min(0).default(0),
  salaryAdvanceRecoveryPaise: z.number().int().min(0).default(0),
  remarks: z.string().max(500).default(""),
  changeReason: z.string().max(200).optional(),
  year: z.number().int().min(2020).max(2100).optional(),
  month: z.number().int().min(1).max(12).optional(),
});
export type EmployeePayrollConfigInput = z.infer<typeof employeePayrollConfigSchema>;

export const payrollAttendanceInputSchema = z.object({
  employeeId: z.string().min(1),
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
  presentDays: z.number().min(0).max(31).default(0),
  paidLeaveDays: z.number().min(0).max(31).default(0),
  unpaidLeaveDays: z.number().min(0).max(31).default(0),
  halfDays: z.number().min(0).max(31).default(0),
  holidayDays: z.number().min(0).max(31).default(0),
  weeklyOffDays: z.number().min(0).max(31).default(0),
  otherPaidDays: z.number().min(0).max(31).default(0),
  notes: z.string().max(300).default(""),
});
export type PayrollAttendanceInput = z.infer<typeof payrollAttendanceInputSchema>;

export const payrollCalculateQuerySchema = z.object({
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  employeeId: z.string().optional(),
});
export type PayrollCalculateQuery = z.infer<typeof payrollCalculateQuerySchema>;

export const payrollPaymentInputSchema = z.object({
  payrollEntryId: z.string().min(1),
  amountPaise: z.number().int().positive(),
  paymentDate: z.string().date(),
  paymentMethod: paymentMethodSchema,
  referenceNumber: z.string().trim().max(100).default(""),
  notes: z.string().trim().max(500).default(""),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});
export type PayrollPaymentInput = z.infer<typeof payrollPaymentInputSchema>;

export const payrollNetPayableAdjustmentSchema = z.object({
  netPayablePaise: z.number().int().nonnegative("Net payable cannot be negative"),
  reason: z.string().trim().min(3, "Adjustment reason is required").max(500),
});
export type PayrollNetPayableAdjustmentInput = z.infer<typeof payrollNetPayableAdjustmentSchema>;



// ==========================================
// PAYROLL CALCULATION ENGINE
// ==========================================

export interface PayrollSettingsData {
  automatedPayrollEnabled?: boolean;
  overtimePaymentRules?: PayrollOvertimePaymentRules;
  effectiveFrom: string;
  payrollDivisorMode: "CALENDAR_DAYS" | "FIXED_30" | "FIXED_26";
  customDivisor: number | null;
  pfWageCeilingPaise: number;
  pfEmployeeRatePercent: number;
  pfEmployerRatePercent: number;
  pfRestrictToCeiling: boolean;
  esiWageCeilingPaise: number;
  esiEmployeeRatePercent: number;
  esiEmployerRatePercent: number;
  ptRulesJson: string;
  showPfColumn?: boolean;
  showEsiColumn?: boolean;
  showPtColumn?: boolean;
  isActive: boolean;
}

export const DEFAULT_PAYROLL_SETTINGS: PayrollSettingsData = {
  automatedPayrollEnabled: false,
  overtimePaymentRules: DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES,
  effectiveFrom: "2024-01-01",
  payrollDivisorMode: "CALENDAR_DAYS",
  customDivisor: null,
  pfWageCeilingPaise: 1500000, // Rs 15,000
  pfEmployeeRatePercent: 12.0,
  pfEmployerRatePercent: 12.0,
  pfRestrictToCeiling: true,
  esiWageCeilingPaise: 2100000, // Rs 21,000
  esiEmployeeRatePercent: 0.75,
  esiEmployerRatePercent: 3.25,
  ptRulesJson: JSON.stringify([
    { minGrossPaise: 0, maxGrossPaise: 1500000, ptPaise: 0 },
    { minGrossPaise: 1500001, maxGrossPaise: 2000000, ptPaise: 15000 },
    { minGrossPaise: 2000001, maxGrossPaise: null, ptPaise: 20000 },
  ]),
  showPfColumn: true,
  showEsiColumn: true,
  showPtColumn: true,
  isActive: true,
};

export interface EmployeePayrollConfigData {
  employeeId: string;
  monthlyGrossPaise: number;
  basicSalaryPaise: number;
  daPaise: number;
  hraPaise: number;
  otherAllowancesPaise: number;
  effectiveDate: string;
  payrollStatus: "ACTIVE" | "INACTIVE";
  pfMode: "STATUTORY" | "FIXED" | "NOT_APPLICABLE";
  fixedPfPaise: number;
  esiMode: "STATUTORY" | "FIXED" | "NOT_APPLICABLE";
  fixedEsiPaise?: number;
  ptApplicable: boolean;
  otherDeductionsPaise: number;
  salaryAdvanceRecoveryPaise: number;
  remarks?: string;
}

export interface PayrollOvertimeAttendance {
  approvedMinutes: Record<PayrollOvertimeDayType, number>;
  pendingCount: number;
  overlappingLegacyDays: number;
  policyMinutes?: EmployeeOvertimePolicyMinutes[];
  scheduledLegacyMinutes?: { dayType: PayrollOvertimeDayType; minutes: number; scheduledMinutes: number }[];
  policyPendingCount?: number;
  policyApprovedCount?: number;
  policyOverlappingLegacyDays?: number;
}

export const approvedAttendanceFineSchema = z.object({
  reason: z.enum(["LATE_ARRIVAL", "EARLY_DEPARTURE", "OTHER"]),
  amountPaise: z.number().int().positive(),
  maximumFinePaise: z.number().int().positive(),
  statutoryWagesPaise: z.number().int().positive(),
  otherDeductionsPaise: z.number().int().nonnegative(),
  clearanceReference: z.string().trim().min(3).max(160),
  clearedOn: z.iso.date(),
  recoverBy: z.iso.date(),
});
export type ApprovedAttendanceFine = z.infer<typeof approvedAttendanceFineSchema>;

export interface PayrollAttendanceBreakdown {
  mode: "MANUAL" | "AUTOMATED";
  datedCalendar?: boolean;
  unpaidLeaveDays: number;
  absentDays: number;
  insufficientHoursDays: number;
  unresolvedDays: number;
  unpaidHalfDayUnits: number;
  employmentDays?: number;
  overtime?: PayrollOvertimeAttendance;
  latePolicyReviews?: EmployeeLatePolicyReview[];
  earlyDeparturePolicyReviews?: EmployeeLatePolicyReview[];
  attendanceFineReviews?: (AttendanceFine & { date: string })[];
  approvedAttendanceFines?: (ApprovedAttendanceFine & { date: string })[];
}

export interface PayrollAttendanceData {
  employeeId: string;
  year: number;
  month: number;
  totalMonthDays: number;
  presentDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  halfDays: number;
  holidayDays: number;
  weeklyOffDays: number;
  otherPaidDays: number;
  payableDays: number;
  overtimeMinutes?: number;
  overtimeDays?: number;
  breakdown?: PayrollAttendanceBreakdown;
  notes?: string;
}

export interface CalculationResult {
  calendarDays: number;
  payableDays: number;
  presentDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  halfDays: number;
  holidayDays: number;
  weeklyOffDays: number;
  otherPaidDays: number;
  monthlyGrossPaise: number;
  basicPaise: number;
  daPaise: number;
  hraPaise: number;
  otherAllowancesPaise: number;
  divisor: number;
  dailySalaryPaise: number;
  unpaidDeductionPaise: number;
  earnedGrossPaise: number;
  earnedBasicPaise: number;
  earnedDaPaise: number;
  pfMode: "STATUTORY" | "FIXED" | "NOT_APPLICABLE";
  pfWagePaise: number;
  employeePfPaise: number;
  employerPfPaise: number;
  esiApplicable: boolean;
  employeeEsiPaise: number;
  employerEsiPaise: number;
  professionalTaxPaise: number;
  advanceRecoveryPaise: number;
  otherDeductionsPaise: number;
  attendanceFineDeductionPaise?: number;
  totalDeductionsPaise: number;
  overtimeDays?: number;
  overtimeAmountPaise?: number;
  legacyOvertimeAmountPaise?: number;
  automatedOvertime?: PayrollOvertimePaymentSnapshot;
  totalEarningsPaise?: number;
  netPayablePaise: number;
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function getPayrollAttendanceDayTotals(
  att: Pick<PayrollAttendanceData, "unpaidLeaveDays" | "weeklyOffDays" | "halfDays" |
    "presentDays" | "paidLeaveDays" | "holidayDays" | "otherPaidDays" | "breakdown">,
  calendarDays: number,
) {
  const breakdown = att.breakdown;
  const dated = breakdown?.mode === "AUTOMATED" || breakdown?.datedCalendar;
  const eligibleDays = breakdown?.employmentDays ?? calendarDays;
  const weeklyOffDays = dated ? att.weeklyOffDays : 0;
  const rawUnpaidDays = Math.max(0, att.unpaidLeaveDays + (breakdown?.unpaidHalfDayUnits ?? att.halfDays * 0.5));
  const paidUnits = att.presentDays + att.paidLeaveDays + att.holidayDays +
    weeklyOffDays + att.otherPaidDays + att.halfDays * 0.5;
  // Synced calendar days are disjoint. Cap additional paid adjustments at the remaining month.
  const payableDays = Math.max(0, dated ? Math.min(eligibleDays - rawUnpaidDays, paidUnits) : paidUnits);
  const missingDays = Math.max(0, eligibleDays - payableDays - rawUnpaidDays);
  const effectiveUnpaidDays = rawUnpaidDays + missingDays;

  return { payableDays, weeklyOffDays, effectiveUnpaidDays };
}

export interface PayrollOvertimePaymentSnapshot {
  workingTime: PayrollOvertimePaymentRules["workingTime"];
  workingMinutes: number;
  salaryComponents: PayrollOvertimePaymentRules["salaryComponents"];
  selectedMonthlyWagePaise: number;
  statutoryOrdinaryHourlyPaise: number;
  minimumHourlyRatePaise: number;
  pendingCount: number;
  overlappingLegacyDays: number;
  lines: {
    dayType: PayrollOvertimeDayType;
    approvedMinutes: number;
    rate: PayrollOvertimePaymentRate;
    hourlyRatePaise: number;
    scheduledMinutes?: number;
    earningsPaise: number;
    employeeOverride: boolean;
  }[];
  earningsPaise: number;
  statutoryWageAddbackPaise: number;
}

function calculateApprovedOvertime(
  rules: PayrollOvertimePaymentRules,
  attendance: PayrollOvertimeAttendance,
  config: EmployeePayrollConfigData,
  divisor: number,
): PayrollOvertimePaymentSnapshot {
  const override = rules.employeeOverrides.find(({ employeeId }) => employeeId === config.employeeId);
  const components = {
    BASIC: config.basicSalaryPaise,
    DA: config.daPaise,
    HRA: config.hraPaise,
    OTHER_ALLOWANCES: config.otherAllowancesPaise,
  };
  const workingMinutes = rules.workingTime.minutes * (rules.workingTime.basis === "PAYROLL_DIVISOR" ? divisor : 1);
  const selectedMonthlyWagePaise = rules.salaryComponents.reduce((total, component) => total + components[component], 0);
  const modeledOrdinaryWage = Math.max(components.BASIC + components.DA, Math.ceil(config.monthlyGrossPaise / 2));
  const statutoryOrdinaryHourlyPaise = getStatutoryOvertimeWage(rules, config.employeeId);
  // Section 14 requires at least twice ordinary wages. Round the floor upwards to a whole paise.
  const minimumHourlyRatePaise = Math.ceil(2 * Math.max(statutoryOrdinaryHourlyPaise, modeledOrdinaryWage * 60 / workingMinutes));
  const lineFor = (dayType: PayrollOvertimeDayType, approvedMinutes: number, rate: PayrollOvertimePaymentRate,
    employeeOverride: boolean, scheduledMinutes?: number) => {
    const divisorMinutes = scheduledMinutes && divisor > 0 ? divisor * scheduledMinutes : workingMinutes;
    const floor = Math.max(minimumHourlyRatePaise, Math.ceil(2 * modeledOrdinaryWage * 60 / divisorMinutes));
    const requestedRate = rate.method === "FIXED_HOURLY"
      ? rate.hourlyPaise : Math.round(selectedMonthlyWagePaise * 60 * rate.multiplier / divisorMinutes);
    const hourlyRatePaise = Math.max(requestedRate, floor);
    return {
      dayType, approvedMinutes, rate, hourlyRatePaise, ...(scheduledMinutes && { scheduledMinutes }),
      earningsPaise: Math.max(Math.round(approvedMinutes * hourlyRatePaise / 60),
        Math.ceil(approvedMinutes * floor / 60)),
      employeeOverride,
    };
  };
  const lines: PayrollOvertimePaymentSnapshot["lines"] = [];
  if (rules.enabled) {
    for (const dayType of payrollOvertimeDayTypes) {
      const overrideRate = override?.rates[dayType];
      lines.push(lineFor(dayType, attendance.approvedMinutes[dayType], overrideRate ?? rules.rates[dayType], Boolean(overrideRate)));
    }
    for (const { dayType, minutes, scheduledMinutes } of attendance.scheduledLegacyMinutes ?? []) {
      const overrideRate = override?.rates[dayType];
      lines.push(lineFor(dayType, minutes, overrideRate ?? rules.rates[dayType], Boolean(overrideRate), scheduledMinutes));
    }
  }
  if (statutoryOrdinaryHourlyPaise > 0) {
    const multipliers = { X1: 1, X1_5: 1.5, X2: 2, X3: 3 };
    for (const { dayType, minutes, payment, hourlyPaise, scheduledMinutes } of attendance.policyMinutes ?? []) {
      const rate: PayrollOvertimePaymentRate = payment === "FIXED" || payment === "NONE"
        ? { method: "FIXED_HOURLY", hourlyPaise: hourlyPaise ?? minimumHourlyRatePaise }
        : { method: "SALARY_MULTIPLIER", multiplier: multipliers[payment] };
      lines.push(lineFor(dayType, minutes, rate, false, scheduledMinutes));
    }
  }
  return {
    workingTime: rules.workingTime, workingMinutes, salaryComponents: rules.salaryComponents,
    selectedMonthlyWagePaise, statutoryOrdinaryHourlyPaise, minimumHourlyRatePaise,
    pendingCount: rules.enabled ? attendance.pendingCount : attendance.policyPendingCount ?? 0,
    overlappingLegacyDays: rules.enabled ? attendance.overlappingLegacyDays : attendance.policyOverlappingLegacyDays ?? 0,
    lines, earningsPaise: lines.reduce((total, line) => total + line.earningsPaise, 0),
    statutoryWageAddbackPaise: 0,
  };
}

export function calculateEmployeeSalary(
  config: EmployeePayrollConfigData,
  attendance: PayrollAttendanceData | null,
  settings: PayrollSettingsData = DEFAULT_PAYROLL_SETTINGS,
  year: number,
  month: number,
  datedRegularEarningsPaise?: number,
): CalculationResult {
  const calendarDays = getDaysInMonth(year, month);

  // If attendance not provided, assume full attendance (0 unpaid leave)
  const att = attendance ?? {
    employeeId: config.employeeId,
    year,
    month,
    totalMonthDays: calendarDays,
    presentDays: calendarDays,
    paidLeaveDays: 0,
    unpaidLeaveDays: 0,
    halfDays: 0,
    holidayDays: 0,
    weeklyOffDays: 0,
    otherPaidDays: 0,
    payableDays: calendarDays,
  };

  // Determine divisor
  let divisor: number;
  if (settings.customDivisor && settings.customDivisor > 0) {
    divisor = settings.customDivisor;
  } else if (settings.payrollDivisorMode === "FIXED_30") {
    divisor = 30;
  } else if (settings.payrollDivisorMode === "FIXED_26") {
    divisor = 26;
  } else {
    divisor = calendarDays;
  }

  const { payableDays, weeklyOffDays, effectiveUnpaidDays } = getPayrollAttendanceDayTotals(att, calendarDays);

  const monthlyGrossPaise = Math.max(0, config.monthlyGrossPaise);
  const dailySalaryPaise = divisor > 0 ? Math.round(monthlyGrossPaise / divisor) : 0;
  const employmentDays = att.breakdown?.employmentDays ?? calendarDays;
  const eligibleGrossPaise = employmentDays < calendarDays
    ? Math.min(monthlyGrossPaise, dailySalaryPaise * employmentDays) : monthlyGrossPaise;
  const unpaidDeductionPaise = Math.min(
    eligibleGrossPaise,
    Math.round(dailySalaryPaise * effectiveUnpaidDays),
  );
  const earnedGrossPaise = datedRegularEarningsPaise ?? Math.max(0, eligibleGrossPaise - unpaidDeductionPaise);

  // Proportionally determine earned basic and DA for statutory PF wage
  const factor = monthlyGrossPaise > 0 ? earnedGrossPaise / monthlyGrossPaise : 0;
  const earnedBasicPaise = Math.round(config.basicSalaryPaise * factor);
  const earnedDaPaise = Math.round(config.daPaise * factor);
  const earnedHraPaise = Math.round(config.hraPaise * factor);
  const earnedOtherAllowancesPaise = Math.round(config.otherAllowancesPaise * factor);

  const governedOvertime = att.breakdown?.mode === "AUTOMATED" || att.breakdown?.datedCalendar
    ? att.breakdown.overtime : undefined;
  const overtimeRules = settings.overtimePaymentRules;
  const hasPolicyOvertime = governedOvertime && (governedOvertime.policyMinutes?.length || governedOvertime.policyOverlappingLegacyDays);
  const automatedOvertime = overtimeRules && governedOvertime &&
    (overtimeRules.enabled || (hasPolicyOvertime && getStatutoryOvertimeWage(overtimeRules, config.employeeId) > 0))
    ? calculateApprovedOvertime(overtimeRules, governedOvertime, config, divisor) : undefined;
  const automatedEarnings = automatedOvertime?.earningsPaise ?? 0;
  const earnedBasicAndDa = earnedBasicPaise + earnedDaPaise;
  // Apply the incremental 50% wage add-back attributable to automated overtime.
  // Regular wage and legacy overtime contribution calculations retain their existing bases.
  const overtimeWageAddback = automatedEarnings > 0
    ? Math.max(earnedBasicAndDa, Math.ceil((earnedGrossPaise + automatedEarnings) / 2)) -
      Math.max(earnedBasicAndDa, Math.ceil(earnedGrossPaise / 2))
    : 0;
  if (automatedOvertime) automatedOvertime.statutoryWageAddbackPaise = overtimeWageAddback;

  // 1. Provident Fund (PF)
  let pfWagePaise = 0;
  let employeePfPaise = 0;
  let employerPfPaise = 0;

  if (config.pfMode === "NOT_APPLICABLE") {
    pfWagePaise = 0;
    employeePfPaise = 0;
    employerPfPaise = 0;
  } else if (config.pfMode === "FIXED") {
    pfWagePaise = config.fixedPfPaise;
    employeePfPaise = config.fixedPfPaise;
    employerPfPaise = config.fixedPfPaise;
  } else {
    // STATUTORY: Basic + DA
    const unconstrainedPfWage = earnedBasicAndDa + overtimeWageAddback;
    if (settings.pfRestrictToCeiling && unconstrainedPfWage > settings.pfWageCeilingPaise) {
      pfWagePaise = settings.pfWageCeilingPaise;
    } else {
      pfWagePaise = unconstrainedPfWage;
    }
    employeePfPaise = Math.round(pfWagePaise * (settings.pfEmployeeRatePercent / 100));
    employerPfPaise = Math.round(pfWagePaise * (settings.pfEmployerRatePercent / 100));
  }

  // 2. Employee State Insurance (ESI)
  let esiApplicable = false;
  let employeeEsiPaise = 0;
  let employerEsiPaise = 0;

  if (config.esiMode === "NOT_APPLICABLE") {
    esiApplicable = false;
    employeeEsiPaise = 0;
    employerEsiPaise = 0;
  } else if (config.esiMode === "FIXED") {
    esiApplicable = true;
    const fixedEsi = Math.max(0, config.fixedEsiPaise ?? 0);
    employeeEsiPaise = fixedEsi;
    employerEsiPaise = Math.round(
      fixedEsi * (settings.esiEmployerRatePercent / (settings.esiEmployeeRatePercent || 1)),
    );
  } else {
    // STATUTORY: Eligibility check against monthly gross salary ceiling (e.g. <= Rs 21,000)
    if (config.monthlyGrossPaise <= settings.esiWageCeilingPaise && earnedGrossPaise + overtimeWageAddback > 0) {
      esiApplicable = true;
      const esiWage = earnedGrossPaise + overtimeWageAddback;
      employeeEsiPaise = Math.round(esiWage * (settings.esiEmployeeRatePercent / 100));
      employerEsiPaise = Math.round(esiWage * (settings.esiEmployerRatePercent / 100));
    }
  }

  // 3. Professional Tax (PT)
  let professionalTaxPaise = 0;
  if (config.ptApplicable && earnedGrossPaise > 0) {
    try {
      const slabs: Array<{ minGrossPaise: number; maxGrossPaise: number | null; ptPaise: number }> =
        JSON.parse(settings.ptRulesJson || "[]");
      for (const slab of slabs) {
        if (
          earnedGrossPaise >= slab.minGrossPaise &&
          (slab.maxGrossPaise === null || earnedGrossPaise <= slab.maxGrossPaise)
        ) {
          professionalTaxPaise = slab.ptPaise;
          break;
        }
      }
    } catch {
      professionalTaxPaise = 0;
    }
  }

  // 4. Other Authorized Deductions & Advance Recovery
  const advanceRecoveryPaise = Math.min(earnedGrossPaise, Math.max(0, config.salaryAdvanceRecoveryPaise));
  const configuredDeductions = Math.min(earnedGrossPaise, Math.max(0, config.otherDeductionsPaise));
  const approvedFines = att.breakdown?.mode === "AUTOMATED" ? att.breakdown.approvedAttendanceFines ?? [] : [];
  const approvedFineTotal = approvedFines.reduce((sum, item) => sum + item.amountPaise, 0);
  const existingDeductions = employeePfPaise + employeeEsiPaise + professionalTaxPaise + advanceRecoveryPaise + configuredDeductions;
  const fineWithinLimits = approvedFines.every((item) => {
    const basis = Math.min(earnedGrossPaise, item.statutoryWagesPaise);
    return item.amountPaise <= item.maximumFinePaise && approvedFineTotal <= Math.floor(basis * 3 / 100) &&
      Math.max(existingDeductions, item.otherDeductionsPaise) + approvedFineTotal <= Math.floor(basis / 2);
  });
  const attendanceFineDeductionPaise = fineWithinLimits ? approvedFineTotal : 0;
  const otherDeductionsPaise = configuredDeductions + attendanceFineDeductionPaise;

  // Total Employee Deductions (Notice: Employer contributions are NOT deducted from employee take-home)
  const rawTotalDeductions =
    employeePfPaise +
    employeeEsiPaise +
    professionalTaxPaise +
    advanceRecoveryPaise +
    otherDeductionsPaise;

  // Overtime Calculation:
  // Overtime Amount = Daily Salary × Selected OT Multiplier (days)
  const overtimeDays = Math.max(0, (att.overtimeDays ?? 0) - (automatedOvertime?.overlappingLegacyDays ?? 0));
  const legacyOvertimeAmountPaise = Math.round(dailySalaryPaise * overtimeDays);
  const overtimeAmountPaise = legacyOvertimeAmountPaise + automatedEarnings;
  const totalEarningsPaise = earnedGrossPaise + overtimeAmountPaise;

  const totalDeductionsPaise = Math.min(totalEarningsPaise, rawTotalDeductions);
  const netPayablePaise = Math.max(0, totalEarningsPaise - totalDeductionsPaise);

  return {
    calendarDays,
    payableDays,
    presentDays: att.presentDays,
    paidLeaveDays: att.paidLeaveDays,
    unpaidLeaveDays: att.breakdown && (att.breakdown.mode === "AUTOMATED" || att.breakdown.datedCalendar) ? att.breakdown.unpaidLeaveDays : att.unpaidLeaveDays,
    halfDays: att.halfDays,
    holidayDays: att.holidayDays,
    weeklyOffDays,
    otherPaidDays: att.otherPaidDays,
    monthlyGrossPaise,
    basicPaise: config.basicSalaryPaise,
    daPaise: config.daPaise,
    hraPaise: config.hraPaise,
    otherAllowancesPaise: config.otherAllowancesPaise,
    divisor,
    dailySalaryPaise,
    unpaidDeductionPaise,
    earnedGrossPaise,
    earnedBasicPaise,
    earnedDaPaise,
    pfMode: config.pfMode,
    pfWagePaise,
    employeePfPaise,
    employerPfPaise,
    esiApplicable,
    employeeEsiPaise,
    employerEsiPaise,
    professionalTaxPaise,
    advanceRecoveryPaise,
    otherDeductionsPaise,
    ...(approvedFines.length > 0 && { attendanceFineDeductionPaise }),
    totalDeductionsPaise,
    overtimeDays,
    overtimeAmountPaise,
    legacyOvertimeAmountPaise,
    automatedOvertime,
    totalEarningsPaise,
    netPayablePaise,
  };
}


// ==========================================
// EMPLOYEE ATTENDANCE SCHEMAS & TYPES
// ==========================================

export const standardEmployeeAttendanceStatuses = [
  "FULL_DAY", "ABSENT", "HALF_DAY_FIRST_HALF", "HALF_DAY_SECOND_HALF", "WEEKLY_OFF", "HOLIDAY",
] as const;

export const employeeAttendanceStatuses = [
  "UNMARKED",
  "ON_WORKING",
  "FULL_DAY",
  "HALF_DAY",
  "HALF_DAY_FIRST_HALF",
  "HALF_DAY_SECOND_HALF",
  "INSUFFICIENT_HOURS",
  "ABSENT",
  "ON_LEAVE",
  "PAID_LEAVE",
  "UNPAID_LEAVE",
  "MISSING_CHECKOUT",
  "HOLIDAY",
  "WEEKLY_OFF",
] as const;

export type EmployeeAttendanceStatus = (typeof employeeAttendanceStatuses)[number];

export const attendanceVerificationModes = [
  "GPS",
  "IP",
  "GPS_AND_IP",
  "GPS_OR_IP",
  "ANYWHERE",
] as const;
export type AttendanceVerificationMode = (typeof attendanceVerificationModes)[number];

export const employeeAttendanceModes = ["MANUAL", "AUTOMATED"] as const;
export type EmployeeAttendanceMode = (typeof employeeAttendanceModes)[number];

const punctualityRuleSchema = z.object({
  enabled: z.boolean(),
  graceMinutes: z.number().int().min(0).max(120),
  monthlyLimit: z.number().int().min(0).max(31),
  action: z.enum(["REPORT_ONLY", "FLAG_FOR_REVIEW"]),
});

export const employeePunctualityRulesSchema = z.object({
  late: punctualityRuleSchema,
  early: punctualityRuleSchema,
});
export type EmployeePunctualityRules = z.infer<typeof employeePunctualityRulesSchema>;
export const DEFAULT_EMPLOYEE_PUNCTUALITY_RULES: EmployeePunctualityRules = {
  late: { enabled: false, graceMinutes: 15, monthlyLimit: 0, action: "REPORT_ONLY" },
  early: { enabled: false, graceMinutes: 15, monthlyLimit: 0, action: "REPORT_ONLY" },
};

export type EmployeePunctualityMetric = {
  minutes: number;
  monthlyCount: number;
  monthlyLimit: number;
  status: "DISABLED" | "NOT_RECORDED" | "EXCUSED" | "ON_TIME" | "WITHIN_LIMIT" | "LIMIT_EXCEEDED" | "REVIEW_REQUIRED";
};
export type EmployeePunctualityReport = Record<keyof EmployeePunctualityRules, EmployeePunctualityMetric> & {
  latePolicy?: EmployeeLatePolicyDecision;
  earlyDeparturePolicy?: EmployeeLatePolicyDecision;
};

export const latePolicyComparisons = ["LT", "LTE", "GT", "GTE"] as const;
export const latePolicyDeductionTypes = ["NONE", "LATE_1X", "LATE_2X", "HALF_DAY", "FULL_DAY", "LEAVE", "FIXED"] as const;
export const lateDeductionLabels: Record<(typeof latePolicyDeductionTypes)[number], string> = {
  NONE: "No Deduction", LATE_1X: "1x Late Duration Salary", LATE_2X: "2x Late Duration Salary",
  HALF_DAY: "Half-Day Salary", FULL_DAY: "Full-Day Salary", LEAVE: "Leave Deduction", FIXED: "Fixed Amount",
};
export const earlyDepartureDeductionLabels = {
  ...lateDeductionLabels,
  LATE_1X: "1x Early Departure Duration Salary",
  LATE_2X: "2x Early Departure Duration Salary",
};
export const employeeLateConditionSchema = z.object({
  comparison: z.enum(latePolicyComparisons),
  minutes: z.number().int().min(1).max(1440),
  deduction: z.enum(latePolicyDeductionTypes),
  leaveDays: z.number().min(0.5).max(31).multipleOf(0.5).optional(),
  fixedAmountPaise: z.number().int().min(1).max(1_000_000_000).optional(),
}).superRefine((condition, context) => {
  if ((condition.deduction === "LEAVE") !== (condition.leaveDays !== undefined) ||
      (condition.deduction === "FIXED") !== (condition.fixedAmountPaise !== undefined)) {
    context.addIssue({ code: "custom", message: "Enter the amount required for this deduction type." });
  }
});
export type EmployeeLateCondition = z.infer<typeof employeeLateConditionSchema>;

export const attendanceFineReasons = ["LATE_ARRIVAL", "EARLY_DEPARTURE", "OTHER"] as const;
export const attendanceFineReasonLabels = {
  LATE_ARRIVAL: "Late Arrival", EARLY_DEPARTURE: "Early Departure", OTHER: "Other",
} as const;
export const attendanceFineSchema = z.object({
  reason: z.enum(attendanceFineReasons),
  minutes: z.number().int().min(0).max(1440),
  deduction: z.enum(latePolicyDeductionTypes),
  leaveDays: z.number().min(0.5).max(31).multipleOf(0.5).optional(),
  fixedAmountPaise: z.number().int().min(1).max(1_000_000_000).optional(),
  note: z.string().trim().max(500),
}).superRefine((fine, context) => {
  if ((fine.reason !== "OTHER" || fine.deduction === "LATE_1X" || fine.deduction === "LATE_2X") && !fine.minutes) {
    context.addIssue({ code: "custom", path: ["minutes"], message: "Enter the applicable duration." });
  }
  if ((fine.deduction === "LEAVE") !== (fine.leaveDays !== undefined) ||
      (fine.deduction === "FIXED") !== (fine.fixedAmountPaise !== undefined)) {
    context.addIssue({ code: "custom", path: ["deduction"], message: "Enter the amount required for this deduction type." });
  }
  if (fine.reason === "OTHER" && fine.note.length < 3) {
    context.addIssue({ code: "custom", path: ["note"], message: "Describe the reason for the fine." });
  }
});
export type AttendanceFine = z.infer<typeof attendanceFineSchema>;
export const recordedAttendanceFinesSchema = z.partialRecord(z.enum(attendanceFineReasons), attendanceFineSchema.nullable());

function lateConditionRange({ comparison, minutes }: Pick<EmployeeLateCondition, "comparison" | "minutes">, upperBound = 1440): [number, number] {
  if (comparison === "LT") return [1, minutes - 1];
  if (comparison === "LTE") return [1, minutes];
  if (comparison === "GT") return [minutes + 1, upperBound];
  return [Math.max(1, minutes), upperBound];
}

function latePolicyConditionRanges(conditions: EmployeeLateCondition[]) {
  const sameComparison = conditions.length > 0 && conditions.every((condition) => condition.comparison === conditions[0]!.comparison);
  if (sameComparison) {
    const comparison = conditions[0]!.comparison;
    return [...conditions].sort((a, b) => a.minutes - b.minutes).map((condition, index, sorted) => {
      const previous = sorted[index - 1];
      if (comparison === "LT" || comparison === "LTE") {
        const end = condition.minutes - (comparison === "LT" ? 1 : 0);
        const start = previous ? previous.minutes - (comparison === "LT" ? 1 : 0) + 1 : 1;
        return { condition, range: [start, end] as [number, number] };
      }
      const start = condition.minutes + (comparison === "GT" ? 1 : 0);
      const next = sorted[index + 1];
      const end = next ? next.minutes - (comparison === "GTE" ? 1 : 0) : Infinity;
      return { condition, range: [start, end] as [number, number] };
    });
  }
  return conditions.map((condition) => ({ condition, range: lateConditionRange(condition, Infinity) }));
}

export type EmployeeOvertimePolicyMinutes = {
  dayType: PayrollOvertimeDayType;
  minutes: number;
  payment: EmployeeOvertimeGroupCondition["payment"];
  hourlyPaise?: number;
  scheduledMinutes?: number;
};
export const overtimeGroupPaymentLabels = {
  NONE: "No OT Payment", X1: "1x Hourly Salary", X1_5: "1.5x Hourly Salary",
  X2: "2x Hourly Salary", X3: "3x Hourly Salary", FIXED: "Fixed Hourly Rate",
} as const;
export const employeeOvertimeGroupConditionSchema = z.object({
  comparison: z.enum(latePolicyComparisons),
  minutes: z.number().int().min(0).max(1440),
  payment: z.enum(["NONE", "X1", "X1_5", "X2", "X3", "FIXED"]),
  hourlyPaise: overtimeHourlyPaise.optional(),
}).refine((value) => (value.payment === "FIXED") === (value.hourlyPaise !== undefined), "Enter a valid fixed hourly rate.");
export type EmployeeOvertimeGroupCondition = z.infer<typeof employeeOvertimeGroupConditionSchema>;
function overtimeGroupConditions() {
  return z.array(employeeOvertimeGroupConditionSchema).min(1, "Add at least one condition.").max(20).superRefine((conditions, ctx) => {
    const ranges = conditions.map((condition) => lateConditionRange(condition, Infinity)).sort((a, b) => a[0] - b[0]);
    if (ranges.some(([start, end]) => start > end)) {
      ctx.addIssue({ code: "custom", message: "Each condition must match at least one overtime minute." });
    } else if (ranges.some(([start], index) => index > 0 && start <= ranges[index - 1]![1])) {
      ctx.addIssue({ code: "custom", message: "Overtime conditions must not overlap." });
    }
  });
}
export const employeeOvertimeGroupSchema = z.object({
  name: z.string().trim().min(2).max(120),
  includeEarlyArrival: z.boolean(),
  requiresApproval: z.boolean(),
  conditions: z.object({ WORKDAY: overtimeGroupConditions(), WEEKLY_OFF: overtimeGroupConditions(), HOLIDAY: overtimeGroupConditions() }),
});
export const employeeOvertimeGroupSnapshotSchema = employeeOvertimeGroupSchema.extend({ id: z.string().min(1) });
export type EmployeeOvertimeGroup = z.infer<typeof employeeOvertimeGroupSchema>;
export const employeeOvertimeGroupResultSchema = z.object({
  dayType: z.enum(payrollOvertimeDayTypes),
  configuredMinutes: z.number().int().min(0),
  statutoryReview: z.boolean(),
  payment: employeeOvertimeGroupConditionSchema.shape.payment,
  hourlyPaise: z.number().int().min(1).optional(),
});
export function matchEmployeeOvertimeCondition(conditions: EmployeeOvertimeGroupCondition[], minutes: number) {
  return conditions.find((condition) => {
    const [start, end] = lateConditionRange(condition, Infinity);
    return minutes >= start && minutes <= end;
  });
}

export const employeeLatePolicySchema = z.object({
  name: z.string().trim().min(2).max(120),
  allowedOccurrences: z.number().int().min(0).max(31),
  conditions: z.array(employeeLateConditionSchema).max(20),
}).superRefine(({ conditions }, context) => {
  const duplicateThresholds = new Set<string>();
  if (conditions.some((condition) => {
    const key = `${condition.comparison}:${condition.minutes}`;
    if (duplicateThresholds.has(key)) return true;
    duplicateThresholds.add(key);
    return false;
  })) {
    context.addIssue({ code: "custom", path: ["conditions"], message: "Late duration thresholds must be unique." });
    return;
  }
  const ranges = latePolicyConditionRanges(conditions).map(({ range }) => range).sort((a, b) => a[0] - b[0]);
  if (ranges.some(([start, end]) => start > end)) {
    context.addIssue({ code: "custom", path: ["conditions"], message: "Each condition must match at least one late minute." });
  } else if (ranges.some(([start], index) => index > 0 && start <= ranges[index - 1]![1])) {
    context.addIssue({ code: "custom", path: ["conditions"], message: "Late duration conditions must not overlap." });
  }
});
export type EmployeeLatePolicy = z.infer<typeof employeeLatePolicySchema>;

const employeePunctualityPolicySnapshotSchema = employeeLatePolicySchema.safeExtend({
  id: z.string().min(1), scheduledMinutes: z.number().int().positive().max(1440),
});
export const employeeLatePolicySnapshotSchema = employeePunctualityPolicySnapshotSchema.safeExtend({
  minutesLate: z.number().int().min(0).max(1440),
});
export type EmployeeLatePolicySnapshot = z.infer<typeof employeeLatePolicySnapshotSchema>;
export const employeeEarlyDeparturePolicySnapshotSchema = employeePunctualityPolicySnapshotSchema.safeExtend({
  shiftStartsAt: z.number().int().optional(),
  scheduledExclusions: z.array(z.object({ start: z.number(), end: z.number() })).optional(),
  shiftEndsAt: z.number().int().positive(),
});

export type EmployeeLatePolicyDecision = {
  status: "ON_TIME" | "EXCUSED" | "WITHIN_LIMIT" | "UNMATCHED" | "NO_DEDUCTION" | "REVIEW_REQUIRED";
  policyName: string;
  minutes: number;
  occurrence: number;
  condition?: EmployeeLateCondition;
};

export const employeeLatePolicyReviewSchema = z.object({
  date: z.iso.date(), policyName: z.string(), minutes: z.number().int().positive(),
  scheduledMinutes: z.number().int().positive(), condition: employeeLateConditionSchema,
});
export type EmployeeLatePolicyReview = z.infer<typeof employeeLatePolicyReviewSchema>;

export function matchEmployeeLateCondition(conditions: EmployeeLateCondition[], minutes: number) {
  return latePolicyConditionRanges(conditions).find(({ range: [start, end] }) => {
    return minutes >= start && minutes <= end;
  })?.condition;
}

export function estimateLatePolicySalaryRequest({ condition, minutes, scheduledMinutes }: EmployeeLatePolicyReview, dailyRatePaise: number) {
  switch (condition.deduction) {
    case "LATE_1X": return Math.round(dailyRatePaise * minutes / scheduledMinutes);
    case "LATE_2X": return Math.round(dailyRatePaise * minutes * 2 / scheduledMinutes);
    case "HALF_DAY": return Math.round(dailyRatePaise / 2);
    case "FULL_DAY": return dailyRatePaise;
    case "FIXED": return condition.fixedAmountPaise;
    default: return undefined;
  }
}

const employeeOvertimePolicySchema = z.object({
  enabled: z.boolean(),
  method: z.enum(["SHIFT_END", "EXCESS_NET_HOURS"]),
  minimumMinutes: z.number().int().min(0).max(1440),
  payableLimitMinutes: z.number().int().min(0).max(1440).nullable(),
  includeEarlyArrival: z.boolean(),
  requiresApproval: z.boolean(),
});

export const employeeOvertimeRulesSchema = employeeOvertimePolicySchema.extend({
  eligibility: z.enum(["SHIFT_ENABLED", "ALL_EMPLOYEES", "SELECTED_EMPLOYEES"]),
  employeeIds: z.array(z.string().trim().min(1)).default([]),
});
export const employeeOvertimeSnapshotSchema = employeeOvertimePolicySchema.extend({
  employeeEligible: z.boolean(),
});
export type EmployeeOvertimeRules = z.infer<typeof employeeOvertimeRulesSchema>;
export type EmployeeOvertimeSnapshot = z.infer<typeof employeeOvertimeSnapshotSchema>;
export const DEFAULT_EMPLOYEE_OVERTIME_RULES: EmployeeOvertimeRules = {
  enabled: false,
  method: "SHIFT_END",
  minimumMinutes: 30,
  payableLimitMinutes: null,
  includeEarlyArrival: false,
  requiresApproval: true,
  eligibility: "SHIFT_ENABLED",
  employeeIds: [],
};

export type EmployeeOvertimeStatus = "PENDING" | "APPROVED" | "REJECTED";
export interface EmployeeOvertimeResult {
  statutoryReview?: boolean;
  actualMinutes: number;
  eligibleMinutes: number;
  approvedMinutes: number;
  status: EmployeeOvertimeStatus | null;
}

export const employeeGeofenceRulesSchema = z.object({
  enabled: z.boolean(),
  validateCheckIn: z.boolean(),
  validateCheckOut: z.boolean(),
  allowOfficeLocations: z.boolean(),
  allowAssignedProjects: z.boolean(),
  officeLocationIds: z.array(z.string().trim().min(1)).nullable(),
  radiusMeters: z.number().int().min(10).max(10000).nullable(),
  outsideAction: z.enum(["WARN", "MANAGER_REVIEW", "RESTRICT"]),
  exemptEmployeeIds: z.array(z.string().trim().min(1)),
}).superRefine((rules, context) => {
  if (!rules.enabled) return;
  if (!rules.validateCheckIn && !rules.validateCheckOut) {
    context.addIssue({ code: "custom", path: ["validateCheckIn"], message: "Select at least one punch to validate." });
  }
  if (!rules.allowAssignedProjects && (!rules.allowOfficeLocations || rules.officeLocationIds?.length === 0)) {
    context.addIssue({ code: "custom", path: ["allowOfficeLocations"], message: "Permit at least one office or assigned project." });
  }
});
export type EmployeeGeofenceRules = z.infer<typeof employeeGeofenceRulesSchema>;
export const EMPLOYEE_GEOFENCE_HEAD_OFFICE = "HEAD_OFFICE";
export const DEFAULT_EMPLOYEE_GEOFENCE_RULES: EmployeeGeofenceRules = {
  enabled: false, validateCheckIn: true, validateCheckOut: true, allowOfficeLocations: true,
  allowAssignedProjects: true, officeLocationIds: null, radiusMeters: null, outsideAction: "WARN", exemptEmployeeIds: [],
};
export type EmployeeGeofencePunch = "checkIn" | "checkOut";
export type EmployeeGeofenceStatus = "INSIDE" | "EXEMPT" | "OUTSIDE_WARNING" | "REVIEW_REQUIRED" |
  "RESTRICTED" | "UNAVAILABLE" | "LOW_ACCURACY" | "UNCERTAIN" | "NO_PERMITTED_LOCATION";
export interface EmployeeGeofenceResult {
  status: EmployeeGeofenceStatus;
  blocked: boolean;
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  distanceMeters: number | null;
  location?: {
    name: string;
    type: "OFFICE" | "PROJECT";
    projectId: string | null;
    officeLocationId?: string;
    radiusMeters: number;
  };
  review?: { reviewedAt: string; reviewedBy: string; note: string };
}
export type EmployeeGeofenceResults = Partial<Record<EmployeeGeofencePunch, EmployeeGeofenceResult>>;
export type EmployeeGeofenceAttempt = { stage: EmployeeGeofencePunch; at: string; result: EmployeeGeofenceResult };

export const shiftDays = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"] as const;
export type ShiftDay = (typeof shiftDays)[number];
export const MAX_SHIFT_ROTATION_WEEKS = 12;

const shiftTimeSchema = (label: string) => z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, `${label} time must be HH:MM`);
const shiftWorkingDaysSchema = z.array(z.enum(shiftDays)).min(1, "Select at least one working day.");
const legacyShiftRotationSchema = z.object({
  startDate: z.iso.date(),
  shiftIds: z.array(z.string().trim().min(1, "Select a fixed shift for each week.")).min(2).max(MAX_SHIFT_ROTATION_WEEKS),
});
export const shiftRotationFrequencies = ["WEEKLY", "MONTHLY"] as const;
export type ShiftRotationFrequency = (typeof shiftRotationFrequencies)[number];
const shiftRotationPeriodSchema = z.object({
  startTime: shiftTimeSchema("Start"),
  endTime: shiftTimeSchema("End"),
  workingDays: shiftWorkingDaysSchema,
}).refine(({ startTime, endTime }) => startTime !== endTime, { path: ["endTime"], message: "Start and end times must differ." });
export type ShiftRotationPeriod = z.infer<typeof shiftRotationPeriodSchema>;
export const directShiftRotationSchema = z.object({
  startDate: z.iso.date(),
  frequency: z.enum(shiftRotationFrequencies),
  periods: z.array(shiftRotationPeriodSchema).min(1).max(MAX_SHIFT_ROTATION_WEEKS),
});
export const shiftRotationSchema = z.union([directShiftRotationSchema, legacyShiftRotationSchema]);
export type ShiftRotation = z.infer<typeof shiftRotationSchema>;

function getShiftRotationIndex(start: string, date: string, frequency: ShiftRotationFrequency) {
  if (date < start) return -1;
  if (frequency === "WEEKLY") return Math.floor((Date.parse(date) - Date.parse(start)) / (7 * 86400000));

  const anchor = new Date(start);
  const current = new Date(date);
  const lastOfMonth = new Date(current);
  lastOfMonth.setUTCMonth(current.getUTCMonth() + 1, 0);
  const anniversary = Math.min(anchor.getUTCDate(), lastOfMonth.getUTCDate());
  const months = (current.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + current.getUTCMonth() - anchor.getUTCMonth();
  return months - Number(current.getUTCDate() < anniversary);
}

export function getRotationShiftId(rotation: ShiftRotation, date: string) {
  if (!("shiftIds" in rotation)) return undefined;
  const index = getShiftRotationIndex(rotation.startDate, date, "WEEKLY");
  return index >= 0 ? rotation.shiftIds[index % rotation.shiftIds.length] : undefined;
}

export function getDirectRotationPeriod(rotation: ShiftRotation | null | undefined, date: string) {
  if (!rotation || !("periods" in rotation)) return undefined;
  const index = getShiftRotationIndex(rotation.startDate, date, rotation.frequency);
  return index >= 0 ? rotation.periods[index % rotation.periods.length] : undefined;
}

export function getShiftDurationMinutes(startTime: string, endTime: string) {
  const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const duration = toMinutes(endTime) - toMinutes(startTime);
  return duration < 0 ? duration + 1440 : duration;
}

export const shiftSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, "Shift name is required"),
  code: z.string().trim().min(1, "Shift code is required").optional(),
  rotation: shiftRotationSchema.nullable().optional(),
  startTime: shiftTimeSchema("Start"),
  endTime: shiftTimeSchema("End"),
  workingDays: shiftWorkingDaysSchema,
  breakDurationMinutes: z.coerce.number().int().min(0).max(360).default(60),
  minHoursFullDay: z.coerce.number().min(1).max(24).default(8),
  minHoursHalfDay: z.coerce.number().min(0.5).max(12).default(4),
  graceLateMinutes: z.coerce.number().int().min(0).max(120).default(15),
  earlyCheckoutMinutes: z.coerce.number().int().min(0).max(120).default(15),
  isOvernight: z.boolean().default(false),
  overtimeEnabled: z.boolean().default(false),
  minOvertimeMinutes: z.coerce.number().int().min(0).max(240).default(30),
  departmentId: z.string().nullable().optional(),
  isActive: z.boolean().default(true),
  attendanceCalculationBasis: z.literal("SHIFT_DURATION").optional(),
}).superRefine((shift, context) => {
  if (shift.startTime === shift.endTime) {
    context.addIssue({ code: "custom", path: ["endTime"], message: "Start and end times must differ." });
    return;
  }

  const crossesMidnight = shift.endTime < shift.startTime;
  if (shift.isOvernight && !crossesMidnight) {
    context.addIssue({ code: "custom", path: ["endTime"], message: "An overnight shift must end earlier than it starts." });
  }

  if (shift.attendanceCalculationBasis === "SHIFT_DURATION") return;

  const direct = shift.rotation && "periods" in shift.rotation ? shift.rotation.periods : undefined;
  const duration = Math.min(getShiftDurationMinutes(shift.startTime, shift.endTime),
    ...(direct?.map((period) => getShiftDurationMinutes(period.startTime, period.endTime)) ?? []));
  if (shift.breakDurationMinutes >= duration) {
    context.addIssue({ code: "custom", path: ["breakDurationMinutes"], message: direct
      ? "The unpaid break in Working Hours must be shorter than every rotation period's shift."
      : "The break must be shorter than the shift." });
  }

  const fullDayMinutes = Math.round(shift.minHoursFullDay * 60);
  const halfDayMinutes = Math.round(shift.minHoursHalfDay * 60);
  if (halfDayMinutes >= fullDayMinutes) {
    context.addIssue({ code: "custom", path: ["minHoursHalfDay"], message: "The half-day threshold must be less than the full-day threshold." });
  }
  if (fullDayMinutes > duration - shift.breakDurationMinutes) {
    context.addIssue({ code: "custom", path: ["minHoursFullDay"], message: direct
      ? "The full-day minimum in Working Hours must fit every rotation period's shift after its break."
      : "The full-day threshold must fit within the shift after its break." });
  }
}).transform((shift) => ({
  ...shift,
  isOvernight: shift.endTime < shift.startTime,
}));
export type ShiftInput = z.infer<typeof shiftSchema>;

export const workplaceLocationSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, "Location name is required"),
  address: z.string().trim().default(""),
  latitude: z.coerce.number().finite().min(-90, "Latitude must be between -90 and 90").max(90, "Latitude must be between -90 and 90"),
  longitude: z.coerce.number().finite().min(-180, "Longitude must be between -180 and 180").max(180, "Longitude must be between -180 and 180"),
  radiusMeters: z.coerce.number().int().min(10, "Radius must be at least 10m").max(10000, "Radius cannot exceed 10000m").nullable().optional(),
  isActive: z.boolean().default(true),
});
export type WorkplaceLocationInput = z.infer<typeof workplaceLocationSchema>;

export const EMPLOYEE_ATTENDANCE_RADIUS_METERS = 50;
export const MIN_EMPLOYEE_ATTENDANCE_RADIUS_METERS = 50;
export const MAX_EMPLOYEE_ATTENDANCE_RADIUS_METERS = 10000;
export const MIN_EMPLOYEE_ATTENDANCE_RADIUS_MESSAGE = "Minimum GPS radius is 50 metres.";

const employeeAttendanceRadiusSchema = z.coerce.number()
  .min(MIN_EMPLOYEE_ATTENDANCE_RADIUS_METERS, MIN_EMPLOYEE_ATTENDANCE_RADIUS_MESSAGE)
  .max(MAX_EMPLOYEE_ATTENDANCE_RADIUS_METERS, "GPS radius must be at most 10,000 metres.");

export const attendanceSettingsSchema = z.object({
  verificationMode: z.enum(attendanceVerificationModes).default("GPS"),
  allowedIps: z.array(z.string().trim()).default([]),
  defaultRadiusMeters: employeeAttendanceRadiusSchema.default(EMPLOYEE_ATTENDANCE_RADIUS_METERS),
  maxAccuracyMeters: z.coerce.number().int().min(5).max(1000).default(100),
  trackingIntervalSeconds: z.coerce.number().int().min(30).max(3600).default(300),
  trackingEnabled: z.boolean().default(true),
});
export type AttendanceSettingsInput = z.infer<typeof attendanceSettingsSchema>;

export const employeeLeavePolicyConfigSchema = z.object({
  accrual: z.enum(["ANNUAL", "MONTHLY"]),
  eligibility: z.enum(["ALL_EMPLOYEES", "SELECTED_EMPLOYEES"]),
  employeeIds: z.array(z.string().trim().min(1)).default([]),
});
export type EmployeeLeavePolicyConfig = z.infer<typeof employeeLeavePolicyConfigSchema>;
export type EmployeeCalendarDay = { kind: "WORKDAY" | "HOLIDAY" | "WEEKLY_OFF"; name?: string };
export interface EmployeeApprovedLeave {
  requestId: string;
  name: string;
  isPaid: boolean;
  units: 0.5 | 1;
  session: "FIRST_HALF" | "SECOND_HALF" | null;
}

export const leaveTypeSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, "Leave type name is required"),
  code: z.string().trim().min(1, "Leave code is required"),
  description: z.string().trim().default(""),
  annualAllowance: z.coerce.number().min(0).max(365).default(12),
  isPaid: z.boolean().default(true),
  allowsHalfDay: z.boolean().default(true),
  allowCarryForward: z.boolean().default(false),
  maxCarryForwardDays: z.coerce.number().min(0).max(100).default(0),
  isActive: z.boolean().default(true),
  policy: employeeLeavePolicyConfigSchema.optional(),
});
export type LeaveTypeInput = z.infer<typeof leaveTypeSchema>;

export const holidaySchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, "Holiday name is required"),
  holidayDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  year: z.coerce.number().int().min(2020).max(2100),
  isOptional: z.boolean().default(false),
});
export type HolidayInput = z.infer<typeof holidaySchema>;

export const createLeaveRequestSchema = z.object({
  leaveTypeId: z.string().trim().min(1, "Select a leave type"),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Start date must be YYYY-MM-DD"),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "End date must be YYYY-MM-DD"),
  isHalfDay: z.boolean().default(false),
  halfDaySession: z.enum(["FIRST_HALF", "SECOND_HALF"]).optional().nullable(),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters").max(500),
});
export type CreateLeaveRequestInput = z.infer<typeof createLeaveRequestSchema>;

export const reviewLeaveRequestSchema = z.object({
  status: z.enum(["APPROVED", "REJECTED"]),
  reviewRemarks: z.string().trim().max(500).optional().default(""),
});
export type ReviewLeaveRequestInput = z.infer<typeof reviewLeaveRequestSchema>;

export const employeeCheckInSchema = z.object({
  latitude: z.number().finite().min(-90).max(90).optional().nullable(),
  longitude: z.number().finite().min(-180).max(180).optional().nullable(),
  accuracy: z.number().positive().optional().nullable(),
  remarks: z.string().trim().max(500).optional().default(""),
  address: z.string().trim().max(500).optional().default(""),
  photoReference: z.string().trim().max(500).optional(),
});
export type EmployeeCheckInInput = z.infer<typeof employeeCheckInSchema>;

export const employeeCheckOutSchema = z.object({
  attendanceId: z.string().trim().min(1).max(128).optional(),
  latitude: z.number().finite().min(-90).max(90).optional().nullable(),
  longitude: z.number().finite().min(-180).max(180).optional().nullable(),
  accuracy: z.number().positive().optional().nullable(),
  remarks: z.string().trim().max(500).optional().default(""),
  address: z.string().trim().max(500).optional().default(""),
  photoReference: z.string().trim().max(500).optional(),
});
export type EmployeeCheckOutInput = z.infer<typeof employeeCheckOutSchema>;

export interface ShiftAttendanceCalculationResult {
  status: EmployeeAttendanceStatus;
  totalDurationMinutes: number;
  breakDurationMinutes: number;
  totalWorkingMinutes: number;
  workingHours: number;
  isLate: boolean;
  lateMinutes: number;
  isEarly: boolean;
  earlyMinutes: number;
  isOvertime: boolean;
  overtimeMinutes: number;
}

const workClock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a valid time.");
export const workingHoursIntervalSchema = z.object({
  name: z.string().trim().min(1, "Enter a break name.").max(80),
  from: workClock,
  to: workClock,
  paid: z.boolean().default(false),
});
export type WorkingHoursInterval = z.infer<typeof workingHoursIntervalSchema>;

function clockMinutes(time: string) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

export function excludedWorkingMinutes({ from, to }: WorkingHoursInterval) {
  return (clockMinutes(to) - clockMinutes(from) + 1440) % 1440;
}

export const employeeWorkingHoursPolicySchema = z.object({
  name: z.string().trim().min(2, "Enter a policy name.").max(120),
  intervals: z.array(workingHoursIntervalSchema).min(1, "Add at least one break.").max(20),
}).superRefine(({ intervals }, ctx) => {
  const ranges: Array<{ start: number; end: number; index: number }> = [];
  intervals.forEach((row, index) => {
    const start = clockMinutes(row.from);
    const duration = excludedWorkingMinutes(row);
    if (!duration) {
      ctx.addIssue({ code: "custom", path: ["intervals", index, "to"], message: "From and To must be different." });
      return;
    }
    const end = start + duration;
    ranges.push({ start, end: Math.min(end, 1440), index });
    if (end > 1440) ranges.push({ start: 0, end: end - 1440, index });
  });
  ranges.sort((a, b) => a.start - b.start);
  if (ranges.some(({ start }, index) => index > 0 && start < ranges[index - 1]!.end)) {
    ctx.addIssue({ code: "custom", path: ["intervals"], message: "Break timings must not overlap." });
  } else if (intervals.reduce((total, row) => total + (row.paid ? 0 : excludedWorkingMinutes(row)), 0) >= 1440) {
    ctx.addIssue({ code: "custom", path: ["intervals"], message: "Leave time available for scheduled work." });
  }
});

export const employeeWorkingHoursSnapshotSchema = employeeWorkingHoursPolicySchema.safeExtend({
  id: z.string().min(1),
  scheduledMinutes: z.number().int().nonnegative().max(1440),
});
export type EmployeeWorkingHoursPolicy = z.infer<typeof employeeWorkingHoursPolicySchema>;
export type EmployeeWorkingHoursSnapshot = z.infer<typeof employeeWorkingHoursSnapshotSchema>;

export const workingTimeRangeSchema = z.object({
  start: z.number().int().nonnegative().max(8_640_000_000_000_000),
  end: z.number().int().positive().max(8_640_000_000_000_000),
}).refine(({ start, end }) => start < end, "From must be before To.");
export type WorkingTimeRange = z.infer<typeof workingTimeRangeSchema>;

export function workingHoursExclusions(intervals: WorkingHoursInterval[], start: number, end: number) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const localMidnight = Date.parse(`${getKolkataTodayIso(new Date(start))}T00:00:00+05:30`);
  const result: Array<WorkingTimeRange & { name: string }> = [];
  for (let day = localMidnight - 86_400_000; day < end; day += 86_400_000) {
    for (const interval of intervals) {
      if (interval.paid) continue;
      const from = day + clockMinutes(interval.from) * 60_000;
      const to = from + excludedWorkingMinutes(interval) * 60_000;
      if (from < end && to > start) result.push({ name: interval.name, start: Math.max(start, from), end: Math.min(end, to) });
    }
  }
  return result.sort((a, b) => a.start - b.start);
}

export function effectiveWorkingMilliseconds(start: number, end: number, exclusions: readonly WorkingTimeRange[] = [],
  worked: readonly WorkingTimeRange[] = []) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  const overlap = (range: WorkingTimeRange) => Math.max(0, Math.min(end, range.end) - Math.max(start, range.start));
  const excluded = exclusions.reduce((total, range) => total + overlap(range), 0);
  const restored = worked.reduce((total, range) => total + overlap(range), 0);
  return Math.min(end - start, Math.max(0, end - start - excluded + restored));
}

export function workingHoursMidpoint(start: number, end: number, exclusions: readonly WorkingTimeRange[]) {
  let remaining = effectiveWorkingMilliseconds(start, end, exclusions) / 2;
  let cursor = start;
  for (const exclusion of exclusions) {
    if (exclusion.start - cursor >= remaining) break;
    remaining -= exclusion.start - cursor;
    cursor = exclusion.end;
  }
  return cursor + remaining;
}

export function getEmployeeShiftWindow(attendanceDate: string, shift: {
  startTime: string;
  endTime: string;
  isOvernight?: boolean;
}) {
  const overnight = shift.isOvernight || shift.endTime < shift.startTime;
  return {
    startsAt: Date.parse(`${attendanceDate}T${shift.startTime}:00+05:30`),
    endsAt: Date.parse(`${attendanceDate}T${shift.endTime}:00+05:30`) + (overnight ? 86400000 : 0),
  };
}

export function shiftDurationNetMinutes(shift: {
  startTime: string;
  endTime: string;
  attendanceCalculationBasis?: "SHIFT_DURATION";
}, workingHours?: { scheduledMinutes: number }) {
  return workingHours?.scheduledMinutes ?? (shift.attendanceCalculationBasis === "SHIFT_DURATION"
    ? getShiftDurationMinutes(shift.startTime, shift.endTime) : undefined);
}

export function calculateEmployeeOvertime({
  attendanceDate, checkInTime, checkOutTime, totalWorkingMinutes, shift, rules, isNonWorkingDay, workingHours, workedExcluded,
}: {
  attendanceDate: string;
  checkInTime: string;
  checkOutTime: string;
  totalWorkingMinutes: number;
  shift: { startTime: string; endTime: string; isOvernight?: boolean; breakDurationMinutes?: number; attendanceCalculationBasis?: "SHIFT_DURATION" };
  rules: EmployeeOvertimeSnapshot;
  isNonWorkingDay?: boolean;
  workingHours?: EmployeeWorkingHoursSnapshot;
  workedExcluded?: WorkingTimeRange[];
}): EmployeeOvertimeResult {
  const { startsAt, endsAt } = getEmployeeShiftWindow(attendanceDate, shift);
  const checkIn = Date.parse(checkInTime);
  const checkOut = Date.parse(checkOutTime);
  const exclusions = workingHours ? workingHoursExclusions(workingHours.intervals, checkIn, checkOut) : [];
  const early = effectiveWorkingMilliseconds(checkIn, Math.min(checkOut, startsAt), exclusions, workedExcluded) / 60000;
  const afterShift = effectiveWorkingMilliseconds(Math.max(endsAt, checkIn), checkOut, exclusions, workedExcluded) / 60000;
  const scheduledNet = shiftDurationNetMinutes(shift, workingHours) ?? Math.max(0, (endsAt - startsAt) / 60000 - (shift.breakDurationMinutes ?? 60));
  const candidate = isNonWorkingDay ? totalWorkingMinutes : rules.method === "SHIFT_END"
    ? afterShift + (rules.includeEarlyArrival ? early : 0)
    : totalWorkingMinutes - scheduledNet - (rules.includeEarlyArrival ? 0 : early);
  const actualMinutes = Math.max(0, Math.min(totalWorkingMinutes, Math.floor(candidate))) || 0;
  const eligibleMinutes = rules.enabled && rules.employeeEligible && actualMinutes >= rules.minimumMinutes
    ? Math.min(actualMinutes, rules.payableLimitMinutes ?? actualMinutes)
    : 0;
  return {
    actualMinutes,
    eligibleMinutes,
    approvedMinutes: rules.requiresApproval ? 0 : eligibleMinutes,
    status: eligibleMinutes === 0 ? null : rules.requiresApproval ? "PENDING" : "APPROVED",
  };
}

/**
 * Uses the calculation basis saved at check-in. Unversioned snapshots retain
 * their original thresholds and break handling when closed or corrected.
 */
export function calculateShiftAttendance(params: {
  checkInTime: string | Date;
  checkOutTime?: string | Date | null;
  shift: {
    startTime: string; // "HH:MM"
    endTime: string;   // "HH:MM"
    breakDurationMinutes?: number;
    minHoursFullDay?: number;
    minHoursHalfDay?: number;
    graceLateMinutes?: number;
    earlyCheckoutMinutes?: number;
    isOvernight?: boolean;
    overtimeEnabled?: boolean;
    minOvertimeMinutes?: number;
    attendanceCalculationBasis?: "SHIFT_DURATION";
  };
  attendanceDateIso?: string; // "YYYY-MM-DD"
  punctualityRules?: EmployeePunctualityRules;
  workingHours?: EmployeeWorkingHoursSnapshot;
  workedExcluded?: WorkingTimeRange[];
}): ShiftAttendanceCalculationResult {
  const parsePunch = (value: string | Date) => typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value)
    ? new Date(`${value.replace(" ", "T")}+05:30`)
    : new Date(value);
  const checkIn = parsePunch(params.checkInTime);
  const checkOut = params.checkOutTime ? parsePunch(params.checkOutTime) : null;
  const shift = params.shift;

  const byDuration = shift.attendanceCalculationBasis === "SHIFT_DURATION";
  const scheduledMinutes = shiftDurationNetMinutes(shift, params.workingHours);
  const legacyFull = Math.round((shift.minHoursFullDay ?? 8) * 60);
  const legacyHalf = Math.round((shift.minHoursHalfDay ?? 4) * 60);
  const minFullDayMinutes = byDuration ? Math.max(1, scheduledMinutes!)
    : scheduledMinutes === undefined ? legacyFull : Math.max(1, Math.min(scheduledMinutes, legacyFull));
  const minHalfDayMinutes = byDuration ? Math.max(1, Math.ceil(scheduledMinutes! / 2))
    : scheduledMinutes === undefined ? legacyHalf : Math.max(1, Math.min(Math.floor(scheduledMinutes / 2), legacyHalf));
  const configuredBreakMinutes = byDuration ? 0 : shift.breakDurationMinutes ?? 60;
  const rules = params.punctualityRules;
  const graceLate = rules?.late.graceMinutes ?? shift.graceLateMinutes ?? 15;
  const earlyCheckoutThreshold = rules?.early.graceMinutes ?? shift.earlyCheckoutMinutes ?? 15;
  let attendanceDate = params.attendanceDateIso;
  const schedule = { ...shift, startTime: shift.startTime || "09:00", endTime: shift.endTime || "18:00" };
  if (!attendanceDate && Number.isFinite(checkIn.getTime())) {
    attendanceDate = getKolkataTodayIso(checkIn);
    if (schedule.isOvernight || schedule.endTime < schedule.startTime) {
      const previousDate = getKolkataTodayIso(new Date(checkIn.getTime() - 86400000));
      if (checkIn.getTime() < getEmployeeShiftWindow(previousDate, schedule).endsAt) attendanceDate = previousDate;
    }
  }
  const punctualityWindow = attendanceDate ? getEmployeeShiftWindow(attendanceDate, schedule) : null;
  const scheduledExclusions = params.workingHours && punctualityWindow
    ? workingHoursExclusions(params.workingHours.intervals, punctualityWindow.startsAt, punctualityWindow.endsAt) : [];
  const lateBy = punctualityWindow
    ? Math.floor((params.workingHours
      ? effectiveWorkingMilliseconds(punctualityWindow.startsAt, Math.min(checkIn.getTime(), punctualityWindow.endsAt), scheduledExclusions)
      : checkIn.getTime() - punctualityWindow.startsAt) / 60000)
    : 0;
  const isLate = rules?.late.enabled !== false && lateBy > graceLate;
  const lateMinutes = isLate ? lateBy : 0;

  // If not checked out yet -> currently active "ON_WORKING"
  if (!checkOut) {
    return {
      status: "ON_WORKING",
      totalDurationMinutes: 0,
      breakDurationMinutes: 0,
      totalWorkingMinutes: 0,
      workingHours: 0,
      isLate,
      lateMinutes,
      isEarly: false,
      earlyMinutes: 0,
      isOvertime: false,
      overtimeMinutes: 0,
    };
  }

  // Duration in minutes
  const durationMs = Math.max(0, checkOut.getTime() - checkIn.getTime());
  const rawDurationMinutes = Math.floor(durationMs / 60000);

  // Unpaid break deduction applies if shift duration is substantial (e.g. >= half day threshold)
  let breakDeduction = 0;
  if (params.workingHours) {
    const exclusions = workingHoursExclusions(params.workingHours.intervals, checkIn.getTime(), checkOut.getTime());
    breakDeduction = rawDurationMinutes - Math.floor(effectiveWorkingMilliseconds(
      checkIn.getTime(), checkOut.getTime(), exclusions, params.workedExcluded,
    ) / 60000);
  } else if (rawDurationMinutes > minHalfDayMinutes && configuredBreakMinutes > 0) {
    breakDeduction = Math.min(configuredBreakMinutes, rawDurationMinutes - minHalfDayMinutes);
  }
  const totalWorkingMinutes = Math.max(0, rawDurationMinutes - breakDeduction);
  const workingHours = Math.round((totalWorkingMinutes / 60) * 10) / 10;

  const earlyBy = punctualityWindow
    ? Math.floor((params.workingHours
      ? effectiveWorkingMilliseconds(Math.max(punctualityWindow.startsAt, checkOut.getTime()), punctualityWindow.endsAt, scheduledExclusions)
      : punctualityWindow.endsAt - checkOut.getTime()) / 60000)
    : 0;
  const isEarly = rules?.early.enabled !== false && earlyBy > earlyCheckoutThreshold;
  const earlyMinutes = isEarly ? earlyBy : 0;

  // Status determined by shift hours
  let status: EmployeeAttendanceStatus = "INSUFFICIENT_HOURS";
  if (totalWorkingMinutes >= minFullDayMinutes) {
    status = "FULL_DAY";
  } else if (totalWorkingMinutes >= minHalfDayMinutes) {
    status = "HALF_DAY";
  } else {
    status = "INSUFFICIENT_HOURS";
  }

  // Overtime
  let isOvertime = false;
  let overtimeMinutes = 0;
  if (shift.overtimeEnabled) {
    const minOtThreshold = shift.minOvertimeMinutes ?? 30;
    const overtimeBase = scheduledMinutes ?? minFullDayMinutes;
    if (totalWorkingMinutes > overtimeBase + minOtThreshold) {
      isOvertime = true;
      overtimeMinutes = totalWorkingMinutes - overtimeBase;
    }
  }

  return {
    status,
    totalDurationMinutes: rawDurationMinutes,
    breakDurationMinutes: breakDeduction,
    totalWorkingMinutes,
    workingHours,
    isLate,
    lateMinutes,
    isEarly,
    earlyMinutes,
    isOvertime,
    overtimeMinutes,
  };
}

export const employeeAttendanceEntrySchema = z.object({
  employeeId: z.string().trim().min(1, "Employee ID is required"),
  status: z.enum(employeeAttendanceStatuses),
  overtimeMinutes: z.coerce.number().int().min(0).max(1440).optional().default(0),
  manualOvertimeMinutes: z.number().int().min(0).max(1440).optional(),
  overtimeMultiplier: z.enum(overtimeMultipliers).optional(),
  projectId: z.string().trim().optional(),
  remarks: z.string().trim().max(500).optional().default(""),
});

export type EmployeeAttendanceEntryInput = z.infer<typeof employeeAttendanceEntrySchema>;

export const recordEmployeeAttendanceSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Valid YYYY-MM-DD date is required"),
  entries: z.array(employeeAttendanceEntrySchema).min(1, "At least one attendance entry is required"),
  changeReason: z.string().trim().max(500).optional(),
});

export type RecordEmployeeAttendanceInput = z.infer<typeof recordEmployeeAttendanceSchema>;

export const correctEmployeeAttendanceSchema = z.object({
  status: z.enum(employeeAttendanceStatuses),
  overtimeMinutes: z.coerce.number().int().min(0).max(1440).optional().default(0),
  manualOvertimeMinutes: z.number().int().min(0).max(1440).optional(),
  overtimeMultiplier: z.enum(overtimeMultipliers).optional(),
  remarks: z.string().trim().max(500).optional().default(""),
  changeReason: z.string().trim().min(3, "Reason for correction is required (min 3 chars)").max(500),
});

export type CorrectEmployeeAttendanceInput = z.infer<typeof correctEmployeeAttendanceSchema>;

export const employeeAttendanceCompletionStatuses = ["COMPLETE", "INCOMPLETE"] as const;
export type EmployeeAttendanceCompletionStatus = (typeof employeeAttendanceCompletionStatuses)[number];

export const EMPLOYEE_ATTENDANCE_MAX_ACCURACY_METERS = 50;
export const EMPLOYEE_ATTENDANCE_MAX_AGE_MS = 120_000;

export const officeAttendanceLocationSchema = z.object({
  officeName: z.string().trim().min(2, "Office name is required").max(160),
  officeAddress: z.string().trim().min(3, "Office address is required").max(500),
  latitude: z.coerce.number().finite().min(-90, "Latitude must be between -90 and 90").max(90, "Latitude must be between -90 and 90"),
  longitude: z.coerce.number().finite().min(-180, "Longitude must be between -180 and 180").max(180, "Longitude must be between -180 and 180"),
  radiusMeters: employeeAttendanceRadiusSchema.optional(),
  maxAccuracyMeters: z.coerce.number().int().min(5).max(500).optional().default(EMPLOYEE_ATTENDANCE_MAX_ACCURACY_METERS),
  allowSelfAttendance: z.boolean().optional().default(true),
});

export type OfficeAttendanceLocationInput = z.infer<typeof officeAttendanceLocationSchema>;

export const selfGpsAttendanceSchema = z.object({
  latitude: z.number({ message: "Valid numeric latitude is required" }).finite().min(-90, "Latitude must be between -90 and 90").max(90, "Latitude must be between -90 and 90"),
  longitude: z.number({ message: "Valid numeric longitude is required" }).finite().min(-180, "Longitude must be between -180 and 180").max(180, "Longitude must be between -180 and 180"),
  accuracy: z.number({ message: "Valid GPS accuracy is required" }).finite().positive("GPS accuracy must be greater than 0"),
  observedAt: z.union([z.number().finite(), z.string().trim().min(1)]),
  employeeId: z.string().trim().optional(),
  projectId: z.string().trim().optional(),
  distanceMeters: z.number().optional(),
  remarks: z.string().trim().max(500).optional().default(""),
});

export type SelfGpsAttendanceInput = z.infer<typeof selfGpsAttendanceSchema>;

export function hasValidGpsCoordinates(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): boolean {
  if (typeof latitude !== "number" || typeof longitude !== "number") return false;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return false;
  if (Math.abs(latitude) < 0.0001 && Math.abs(longitude) < 0.0001) return false;
  return true;
}

/**
 * Calculates geodesic distance in meters between two WGS84 coordinates using the Haversine formula.
 */
export function calculateHaversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const EARTH_RADIUS_METERS = 6_371_000;
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const radLat1 = toRadians(lat1);
  const radLat2 = toRadians(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(radLat1) * Math.cos(radLat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));

  return Math.round(EARTH_RADIUS_METERS * c * 100) / 100;
}

// ==========================================
// TASK MANAGEMENT & DAILY TASK SCHEMAS
// ==========================================

export const taskPrioritySchema = z.enum(["LOW", "MEDIUM", "HIGH"]);
export type TaskPriority = z.infer<typeof taskPrioritySchema>;

export const taskStatusSchema = z.enum(["PENDING", "IN_PROGRESS", "COMPLETED"]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const createTaskSchema = z.object({
  projectId: z.string().trim().min(1, "Project is required"),
  projectStageId: z.string().trim().min(1, "Construction stage is required"),
  title: z.string().trim().min(1, "Task title is required").max(200, "Task title must be under 200 characters"),
  description: z.string().trim().max(2000, "Description must be under 2000 characters").optional().default(""),
  employeeIds: z.array(z.string().trim().min(1)).optional().default([]),
  assignedType: z.enum(["EMPLOYEE", "LABOUR"]).optional(),
  assignedEmployeeId: z.string().trim().min(1).optional().nullable(),
  assignedLabourId: z.string().trim().min(1).optional().nullable(),
  assignedLabourIds: z.array(z.string().trim().min(1)).optional().default([]),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Due date must be YYYY-MM-DD").optional().nullable(),
  priority: taskPrioritySchema.default("MEDIUM"),
});
export type CreateTaskInput = z.infer<typeof createTaskSchema>;

export const updateTaskSchema = z.object({
  title: z.string().trim().min(1, "Task title is required").max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  employeeIds: z.array(z.string().trim().min(1)).min(1).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Due date must be YYYY-MM-DD").optional().nullable(),
  priority: taskPrioritySchema.optional(),
  status: taskStatusSchema.optional(),
});
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

// ==========================================
// SIMPLE PAYMENT MODULE SCHEMAS & TYPES
// ==========================================

export const simplePaymentMethodSchema = z.enum(["UPI", "BANK_TRANSFER", "CASH"]);
export type SimplePaymentMethod = z.infer<typeof simplePaymentMethodSchema>;

export const simplePaymentRequestStatusSchema = z.enum([
  "PENDING",
  "AWAITING_VERIFICATION",
  "PARTIALLY_PAID",
  "PAID",
  "REJECTED",
  "CANCELLED",
]);
export type SimplePaymentRequestStatus = z.infer<typeof simplePaymentRequestStatusSchema>;

export const simplePaymentTransactionStatusSchema = z.enum([
  "AWAITING_VERIFICATION",
  "PAID",
  "REJECTED",
  "DISPUTED",
  "CANCELLED",
]);
export type SimplePaymentTransactionStatus = z.infer<typeof simplePaymentTransactionStatusSchema>;

export const createSimplePaymentRequestSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
  recipientUserId: z.string().trim().min(1, "Recipient is required"),
  projectId: z.string().trim().optional().nullable(),
  amountPaise: z.number().int().positive("Amount must be greater than zero"),
  purpose: z.string().trim().min(1, "Purpose is required").max(500, "Purpose must be under 500 characters"),
  notes: z.string().trim().max(1000, "Notes must be under 1000 characters").optional().default(""),
});
export type CreateSimplePaymentRequestInput = z.infer<typeof createSimplePaymentRequestSchema>;

export const recordSimplePaymentTransactionSchema = z.object({
  reconciliationReason: z.string().trim().min(2).max(500).optional(),
  paymentRequestId: z.string().trim().optional().nullable(),
  recipientUserId: z.string().trim().min(1, "Recipient is required"),
  projectId: z.string().trim().optional().nullable(),
  amountPaise: z.number().int().positive("Amount must be greater than zero"),
  paymentMethod: simplePaymentMethodSchema,
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Payment date must be YYYY-MM-DD").optional().default(getKolkataTodayIso),
  transactionReference: z.string().trim().max(200).optional().default(""),
  proofR2Key: z.string().trim().optional().nullable(),
  proofFileName: z.string().trim().optional().nullable(),
  notes: z.string().trim().max(1000).optional().default(""),
  idempotencyKey: z.string().trim().optional(),
});
export type RecordSimplePaymentTransactionInput = z.infer<typeof recordSimplePaymentTransactionSchema>;

export const recordAdminPaymentSchema = z.object({
  paymentType: z.enum(["MONEY_RECEIVED", "MONEY_PAID"]).optional().default("MONEY_PAID"),
  projectId: z.string().trim().min(1, "Project is required"),
  partnerUserId: z.string().trim().min(1, "Partner user is required"),
  amountPaise: z.number().int().positive("Amount must be greater than zero"),
  paymentMethod: simplePaymentMethodSchema,
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Payment date must be YYYY-MM-DD"),
  transactionReference: z.string().trim().max(200).optional().default(""),
  proofR2Key: z.string().trim().optional().nullable(),
  proofFileName: z.string().trim().optional().nullable(),
  notes: z.string().trim().max(1000).optional().default(""),
  idempotencyKey: z.string().trim().optional(),
});
export type RecordAdminPaymentInput = z.infer<typeof recordAdminPaymentSchema>;

export const rejectSimplePaymentTransactionSchema = z.object({
  rejectionReason: z.string().trim().min(1, "Rejection reason is required").max(1000, "Reason must be under 1000 characters"),
});
export type RejectSimplePaymentTransactionInput = z.infer<typeof rejectSimplePaymentTransactionSchema>;

export interface SimplePaymentRequestItem {
  id: string;
  requestNumber: string;
  requesterUserId: string;
  requesterName: string;
  requesterRole: string;
  recipientUserId: string;
  recipientName: string;
  recipientRole: string;
  projectId: string | null;
  projectName?: string | null;
  projectCode?: string | null;
  amountPaise: number;
  paidAmountPaise?: number;
  awaitingVerificationPaise?: number;
  pendingBalancePaise?: number;
  availableToPayPaise?: number;
  currency: string;
  purpose: string;
  notes: string;
  status: SimplePaymentRequestStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SimplePaymentTransactionItem {
  id: string;
  paymentReference: string;
  paymentRequestId: string | null;
  requestNumber?: string | null;
  payerUserId: string;
  payerName: string;
  payerRole: string;
  recipientUserId: string;
  recipientName: string;
  recipientRole: string;
  paymentType: "MONEY_RECEIVED" | "MONEY_PAID" | "INTERNAL_TRANSFER";
  projectId: string | null;
  projectName?: string | null;
  projectCode?: string | null;
  amountPaise: number;
  paidAmountPaise?: number;
  awaitingVerificationPaise?: number;
  pendingBalancePaise?: number;
  availableToPayPaise?: number;
  currency: string;
  paymentMethod: SimplePaymentMethod;
  paymentDate: string;
  transactionReference: string;
  proofR2Key: string | null;
  proofFileName: string | null;
  notes: string;
  status: SimplePaymentTransactionStatus;
  verifiedBy: string | null;
  verifiedByName?: string | null;
  verifiedAt: string | null;
  rejectionReason: string | null;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SimplePaymentContextResponse {
  role: string;
  userId: string;
  displayName: string;
  eligibleRecipientsForRequest: {
    userId: string;
    displayName: string;
    role: string;
    projectId?: string | null;
    projectName?: string | null;
  }[];
  eligibleRecipientsForPayment: {
    userId: string;
    displayName: string;
    role: string;
    projectId?: string | null;
    projectName?: string | null;
  }[];
  projects: {
    id: string;
    name: string;
    projectCode: string;
    availableBalancePaise: number;
  }[];
  projectClients: {
    projectId: string;
    projectName?: string;
    projectCode?: string;
    userId: string;
    clientId: string;
    displayName: string;
    email: string;
  }[];
  projectEmployees: {
    projectId: string;
    userId: string;
    employeeId: string;
    displayName: string;
    designation: string;
  }[];
}

// ==========================================
// EMPLOYEE LIVE GPS TRACKING & ROUTE HISTORY
// ==========================================

export const trackingReportingIntervals = [60, 180, 300, 600] as const;
export type TrackingReportingInterval = typeof trackingReportingIntervals[number];
export const TRACKING_DISTANCE_PRESETS = [25, 50, 100] as const;
export const DEFAULT_TRACKING_DISTANCE_METERS = 50;
export const trackingDistanceSchema = z.number().int().min(25, "Minimum tracking distance is 25 metres.").max(Number.MAX_SAFE_INTEGER);

export const trackingCutoffTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour cutoff time.");
export const employeeBackgroundTrackingSettingsSchema = z.object({
  enabled: z.boolean(),
  employeeIds: z.array(z.string().trim().min(1).max(128)).max(1000).transform((ids) => [...new Set(ids)]),
  intervalSeconds: z.union(trackingReportingIntervals.map((interval) => z.literal(interval))),
  dailyCutoffTime: trackingCutoffTimeSchema,
  trackingDistanceMeters: trackingDistanceSchema,
  retentionDays: z.number().int().min(7).max(730),
});
export type EmployeeBackgroundTrackingSettings = z.infer<typeof employeeBackgroundTrackingSettingsSchema>;
export const employeeBackgroundTrackingUpdateSchema = employeeBackgroundTrackingSettingsSchema.partial({
  employeeIds: true, intervalSeconds: true, dailyCutoffTime: true, trackingDistanceMeters: true, retentionDays: true,
});
export type EmployeeBackgroundTrackingUpdate = z.infer<typeof employeeBackgroundTrackingUpdateSchema>;
export const DEFAULT_EMPLOYEE_BACKGROUND_TRACKING: EmployeeBackgroundTrackingSettings = {
  enabled: false, employeeIds: [], intervalSeconds: 300, dailyCutoffTime: "22:00", trackingDistanceMeters: DEFAULT_TRACKING_DISTANCE_METERS, retentionDays: 90,
};

export const EMPLOYEE_TRACKING_STALE_INTERVALS = 2.5;
export const ADAPTIVE_TRACKING_MOVEMENT_GAP_SECONDS = 45;
export const ADAPTIVE_TRACKING_LOCATION_GAP_SECONDS = 90;
export const liveEmployeeTrackingStatuses = ["ACTIVE", "STALE", "UNAVAILABLE", "ENDED"] as const;
export type LiveEmployeeTrackingStatus = typeof liveEmployeeTrackingStatuses[number];

export interface EmployeeTrackingFix {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  recordedAt: string;
  receivedAt: string;
  locationSource?: string;
}
export interface LiveTrackingGeofence {
  id: string;
  type: "OFFICE" | "PROJECT";
  name: string;
  projectId: string | null;
  latitude: number;
  longitude: number;
  radiusMeters: number;
}
export const liveLocationStatuses = ["LIVE", "INTERRUPTED", "CHECKED_OUT", "CUTOFF_REACHED", "NOT_STARTED"] as const;
export type LiveLocationStatus = typeof liveLocationStatuses[number];
export interface AttendanceLocationMarker {
  kind: "IN" | "OUT";
  latitude: number;
  longitude: number;
  recordedAt: string;
}
export type TrackingHistoryPoint = EmployeeTrackingFix & { isGapStart?: number; locationSource?: string };
type RoadMatchFix = { latitude: number; longitude: number; recordedAt: string; accuracyMeters?: number; locationSource?: string; isGapStart?: number };
export function isStationaryTrackingSource(source?: string) {
  return source === "MOBILE_STATIONARY" || source === "BROWSER_STATIONARY";
}

export function isRoadMatchEdge(a: RoadMatchFix, b: RoadMatchFix) {
  const seconds = (Date.parse(b.recordedAt) - Date.parse(a.recordedAt)) / 1000;
  if (b.isGapStart || !(seconds > 0 && seconds <= ADAPTIVE_TRACKING_MOVEMENT_GAP_SECONDS) ||
      isStationaryTrackingSource(a.locationSource) || isStationaryTrackingSource(b.locationSource) ||
      !(a.accuracyMeters && a.accuracyMeters > 0 && a.accuracyMeters <= 25) ||
      !(b.accuracyMeters && b.accuracyMeters > 0 && b.accuracyMeters <= 25)) return false;
  const meters = calculateHaversineDistanceMeters(a.latitude, a.longitude, b.latitude, b.longitude);
  const slowVehicle = a.locationSource === b.locationSource &&
    (a.locationSource === "MOBILE_BACKGROUND_VEHICLE" || a.locationSource === "BROWSER_FOREGROUND_VEHICLE") &&
    a.accuracyMeters <= 20 && b.accuracyMeters <= 20 && meters >= 8 && meters > a.accuracyMeters + b.accuracyMeters;
  const speed = meters / seconds;
  return meters <= 300 && speed <= 45 && (speed >= 7 || slowVehicle && speed >= 1);
}
export interface EmployeeDailyTrackingHistory {
  intervalSeconds: number;
  punches: AttendanceLocationMarker[];
  attendance?: { checkIn: string | null; checkOut: string | null };
  sessions: Array<{ id: string; points: TrackingHistoryPoint[]; latestFix?: EmployeeTrackingFix | null;
    startedAt?: string; configuredCutoffAt?: string; actualEndTime?: string | null; sessionStatus?: string; stopReason?: string | null; stale?: boolean;
    lastHeartbeatAt?: string | null; lastInterruptionAt?: string | null; reportingIntervalSeconds?: number; adaptiveSampling?: boolean }>;
}
export interface LiveEmployeeTrackingItem {
  employeeId: string;
  fullName: string;
  employeeCode: string;
  projectId: string | null;
  projectName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  checkInTime: string | null;
  checkOutTime?: string | null;
  attendanceDate?: string | null;
  attendanceLocation?: AttendanceLocationMarker | null;
  avatarUrl?: string | null;
  sessionId: string | null;
  status: LiveEmployeeTrackingStatus;
  locationStatus: LiveLocationStatus;
  projects: Array<{ id: string; name: string }>;
  latestFix: EmployeeTrackingFix | null;
  lastHeartbeatAt?: string | null;
  reportingIntervalSeconds?: number;
  lastInterruption: EmployeeTrackingInterruption | null;
  geofences?: LiveTrackingGeofence[];
}
export interface LiveEmployeeTrackingResponse {
  asOf: string;
  intervalSeconds: number;
  items: LiveEmployeeTrackingItem[];
  geofences: LiveTrackingGeofence[];
}

export const trackingInterruptions = ["PERMISSION_DENIED", "LOCATION_DISABLED", "PROVIDER_INTERRUPTED", "STALE", "OFFLINE_QUEUE_FULL"] as const;
export type EmployeeTrackingInterruption = typeof trackingInterruptions[number];

export const employeeTrackingSettingsSchema = z.object({
  isEnabled: z.boolean().default(true),
  trackingStartEvent: z.literal("ATTENDANCE_IN").default("ATTENDANCE_IN"),
  dailyCutoffTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Cutoff time must be in HH:MM format (24-hour)")
    .default("22:00"),
  reportingIntervalSeconds: z.union([
    z.literal(60),
    z.literal(180),
    z.literal(300),
    z.literal(600),
  ]).default(300),
  movementThresholdMeters: z.number().int().min(5).max(500).default(20),
  accuracyThresholdMeters: z.number().int().min(10).max(1000).default(100),
  retentionDays: z.number().int().min(7).max(730).default(90),
  stopOnAttendanceOut: z.boolean().default(true),
  authorizedRoles: z
    .array(z.string())
    .min(1)
    .default(["SUPER_ADMIN", "ADMIN", "PROJECT_MANAGER", "SITE_SUPERVISOR"]),
});

export type EmployeeTrackingSettingsInput = z.infer<typeof employeeTrackingSettingsSchema>;

export interface EmployeeTrackingSettingsData extends EmployeeTrackingSettingsInput {
  id: string;
  updatedBy?: string | null;
  updatedAt?: string;
  createdAt?: string;
}

export const trackingSessionStatus = ["ACTIVE", "COMPLETED", "EXPIRED", "FORCE_STOPPED"] as const;
export type TrackingSessionStatus = typeof trackingSessionStatus[number];

export const trackingStopReasons = [
  "DAILY_CUTOFF",
  "ATTENDANCE_OUT",
  "ADMIN_STOPPED",
  "DISABLED",
  "PERMISSION_WITHDRAWN",
  "CUTOFF_PASSED",
] as const;
export type TrackingStopReason = typeof trackingStopReasons[number];

export const employeeTrackingSessionQuerySchema = z.object({
  date: z.string().optional(),
  employeeId: z.string().optional(),
  projectId: z.string().optional(),
  status: z.enum(trackingSessionStatus).optional(),
});
export type EmployeeTrackingSessionQuery = z.infer<typeof employeeTrackingSessionQuerySchema>;

export const gpsLocationPointPayloadSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyMeters: z.number().min(0).max(5000),
  recordedAt: z.string(), // ISO string
  locationSource: z.string().default("GPS").optional(),
  speedMps: z.number().nullable().optional(),
  headingDegrees: z.number().min(0).max(360).nullable().optional(),
});
export type GpsLocationPointPayload = z.infer<typeof gpsLocationPointPayloadSchema>;

export const submitTrackingLocationsSchema = z.object({
  sessionId: z.string().min(1),
  points: z.array(gpsLocationPointPayloadSchema).min(1).max(200),
});
export type SubmitTrackingLocationsInput = z.infer<typeof submitTrackingLocationsSchema>;

export const stopTrackingSessionSchema = z.object({
  reason: z.string().trim().min(1).default("ADMIN_STOPPED").optional(),
});
export type StopTrackingSessionInput = z.infer<typeof stopTrackingSessionSchema>;

/**
 * Calculates the UTC ISO string for a given Kolkata date (YYYY-MM-DD) and Kolkata cutoff time (HH:MM).
 * For example: date "2026-11-16" and cutoff "22:00" returns "2026-11-16T16:30:00.000Z".
 */
export function calculateKolkataCutoffUtcIso(sessionDate: string, cutoffTime: string): string {
  const [hhStr, mmStr] = (cutoffTime || "22:00").split(":");
  const hh = String(Number(hhStr ?? 22)).padStart(2, "0");
  const mm = String(Number(mmStr ?? 0)).padStart(2, "0");
  const kolkataIsoWithOffset = `${sessionDate}T${hh}:${mm}:00+05:30`;
  const d = new Date(kolkataIsoWithOffset);
  if (isNaN(d.getTime())) {
    // Fallback safe 22:00
    return new Date(`${sessionDate}T22:00:00+05:30`).toISOString();
  }
  return d.toISOString();
}

export interface AttendanceRuleAssignmentInput {
  targetType: "DEPARTMENT" | "EMPLOYEE" | "LABOUR" | string;
  targetId: string;
}

export interface AttendanceRuleAssignment extends AttendanceRuleAssignmentInput {
  id: string;
  ruleId: string;
}

export interface AttendanceRuleHistoryItem {
  id: string;
  ruleId: string;
  version: number;
  snapshotJson: string;
}

export interface AttendanceRule {
  id: string;
  name: string;
  isActive: boolean;
  effectiveDate: string;
  version: number;
  previousVersionId?: string | null;
  standardWorkingHours: number;
  shiftStartTime: string;
  graceTimeMinutes: number;
  enableLateDeduction: boolean;
  maxAllowedLateEntries: number;
  resetPeriod: string;
  enableOvertime: boolean;
  requireOtApproval: boolean;
  assignmentScope: string;
  appliesToEmployees: boolean;
  appliesToLabours: boolean;
  allowManualOverrides: boolean;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt: string;
  updatedAt: string;
  assignments?: AttendanceRuleAssignment[];
}





export { providerInterval, sampleLocation, type CapturedPoint, type MotionFix, type SamplingState } from "./attendanceTrackingSampling";
