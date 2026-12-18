import {
  BarChart3,
  Building2,
  Calculator,
  CheckSquare,
  CircleDollarSign,
  Clock,
  FolderKanban,
  HardHat,
  LayoutDashboard,
  ReceiptIndianRupee,
  Settings,
  Settings2,
  ShoppingBag,
  SlidersHorizontal,
  Store,
  UserCheck,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";

export * from "./planSidebarConfig";

export interface SidebarModuleDefinition {
  id: string;
  label: string;
  to: string;
  icon: LucideIcon;
  description: string;
}

/**
 * Verified list of active ERP navigation modules in default setup-to-operation sequence.
 * Strictly excludes deprecated/removed modules:
 * - Update Task (/update-task)
 * - Project Expense Report (/project-expense-report)
 * - Company Expenses (/company-expenses)
 * - Labour Attendance (/attendance)
 * - Expense Types (/expense-types)
 * - Construction Stages (/construction-stages)
 */
export const DEFAULT_SIDEBAR_MODULES: SidebarModuleDefinition[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    to: "/",
    icon: LayoutDashboard,
    description: "Overview metrics, pending approvals, and project summaries",
  },
  {
    id: "departments",
    label: "Departments",
    to: "/departments",
    icon: Building2,
    description: "Departmental setup and organizational hierarchies",
  },
  {
    id: "user_management",
    label: "User Management",
    to: "/employees",
    icon: Users,
    description: "Employees, staff assignments, and client portal users",
  },
  {
    id: "vendors",
    label: "Vendors",
    to: "/vendors",
    icon: Store,
    description: "Vendor directories, material suppliers, and trade contractors",
  },
  {
    id: "purchases",
    label: "Purchase",
    to: "/purchases",
    icon: ShoppingBag,
    description: "Material purchases, vendor invoices, and procurement records",
  },
  {
    id: "manage_stages",
    label: "Manage Stages",
    to: "/stages",
    icon: Settings2,
    description: "Master stage templates, sub-stages, and project types",
  },
  {
    id: "projects",
    label: "Projects",
    to: "/projects",
    icon: FolderKanban,
    description: "Active projects, drafts, site assignments, and documents",
  },
  {
    id: "labour_management",
    label: "Labour Management",
    to: "/labours",
    icon: HardHat,
    description: "Daily attendance marking, wage rates, and advance recoveries",
  },
  {
    id: "my_attendance",
    label: "My Attendance",
    to: "/my-attendance",
    icon: Clock,
    description: "Personal attendance clock-in, shift tracking, and leave management",
  },
  {
    id: "employee_attendance",
    label: "Attendance",
    to: "/employee-attendance",
    icon: UserCheck,
    description: "Office and site staff attendance tracking with GPS geofencing",
  },
  {
    id: "payroll_management",
    label: "Payroll Management",
    to: "/payroll/records",
    icon: ReceiptIndianRupee,
    description: "Salary processing, earnings, deductions, and payslips",
  },
  {
    id: "payments",
    label: "Money Management",
    to: "/payments",
    icon: CircleDollarSign,
    description: "Client payment submissions, vendor disbursements, and transactions",
  },
  {
    id: "expenses",
    label: "Expenses",
    to: "/expenses",
    icon: ReceiptIndianRupee,
    description: "Project and site expenditures, invoices, and vouchers",
  },
  {
    id: "approvals",
    label: "Approvals",
    to: "/approvals",
    icon: CheckSquare,
    description: "Centralized approval hub for project activations, stage completions, and item reviews",
  },
  {
    id: "clients",
    label: "Clients",
    to: "/clients",
    icon: UserCheck,
    description: "Client directory, accounts, project allocations, and contact management",
  },
  {
    id: "reports",
    label: "Reports",
    to: "/reports",
    icon: BarChart3,
    description: "Centralized operational, approval, workforce, and financial reports",
  },
  {
    id: "tools",
    label: "Tools",
    to: "/tools/boq-calculator",
    icon: Calculator,
    description: "Construction estimating tools and BOQ calculator",
  },
  {
    id: "settings",
    label: "Settings",
    to: "/settings",
    icon: Settings,
    description: "System administration, office parameters, and ERP maintenance",
  },
  {
    id: "configuration",
    label: "Configuration",
    to: "/configuration",
    icon: SlidersHorizontal,
    description: "Master classifications, departments, stages, expense categories, and materials catalog",
  },
  {
    id: "profile",
    label: "My Profile",
    to: "/profile",
    icon: UserRound,
    description: "Personal credentials, contact details, and account settings",
  },
];

export const DEFAULT_SIDEBAR_ORDER = DEFAULT_SIDEBAR_MODULES.map((m) => m.id);

export const DEFAULT_SIDEBAR_LABELS: Record<string, string> = Object.fromEntries(
  DEFAULT_SIDEBAR_MODULES.map((m) => [m.id, m.label]),
);

/**
 * Applies custom module display labels to navigation items based on stable module IDs.
 */
export function applyNavLabels<T extends { id?: string; label: string }>(
  items: T[],
  customLabels: Record<string, string> | null | undefined,
): T[] {
  if (!customLabels || Object.keys(customLabels).length === 0) {
    return items;
  }
  return items.map((item) => {
    const custom = item.id ? customLabels[item.id] : undefined;
    if (custom && custom.trim().length > 0) {
      return {
        ...item,
        label: custom.trim(),
      };
    }
    return item;
  });
}

/**
 * Reorders a list of items using a saved order of module IDs.
 * Items not present in savedOrder maintain their original relative order and are appended at the end.
 */
export function sortNavItemsByOrder<T extends { id?: string }>(items: T[], savedOrder: string[] | null | undefined): T[] {
  if (!savedOrder || savedOrder.length === 0) {
    return items;
  }
  return [...items].sort((a, b) => {
    const idxA = a.id ? savedOrder.indexOf(a.id) : -1;
    const idxB = b.id ? savedOrder.indexOf(b.id) : -1;
    const posA = idxA === -1 ? 9999 : idxA;
    const posB = idxB === -1 ? 9999 : idxB;
    if (posA !== posB) return posA - posB;
    return 0;
  });
}
