import {
  AlertCircle,
  BarChart3,
  Bell,
  Building2,
  Calculator,
  Check,
  CheckCheck,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  CircleDollarSign,
  Clock,
  FileText,
  FolderKanban,
  HardHat,
  Images,
  IndianRupee,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ReceiptIndianRupee,
  Settings,
  Settings2,
  ShoppingBag,
  SlidersHorizontal,
  Store,
  UserCheck,
  UserRound,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { usesSimpleEmployeeAttendance, canUsePaymentsModule, hasWorkspaceModule, type WorkspaceModuleId, formatCurrencyInr, getDefaultModulesForRole, passwordChangeSchema, type ErpModuleId, type PlanFeature, type PlanType } from "@tavattam/shared";
import { useAuth } from "../auth";
import { BrowserAttendanceTracking } from "../components/attendance/BrowserAttendanceTracking";
import { useBranding } from "../branding";
import { Button, Dialog, ErrorNotice, Input } from "../components/ui";
import { cn } from "../lib/utils";
import { api, ApiClientError, setCsrfToken } from "../lib/api";
import { formatRelativeTime, type NotificationItem } from "../components/DashboardNotificationsCard";
import { useWorkspaceResource } from "../hooks/useWorkspaceResource";
import { WorkspaceNotificationsProvider, useWorkspaceNotifications } from "../workspace-notifications";
import { RouteModuleBoundary } from "../components/RouteModuleBoundary";
import { UploadProgressIndicator } from "../components/UploadProgressIndicator";
import { sortNavItemsByOrder, applyNavLabels, PLAN_MAIN_SIDEBAR_MODULES, PLAN_LABEL_OVERRIDES } from "../config/sidebarModules";
import { canAccessLeaveApprovals } from "../config/planSidebarConfig";
import { canViewTeamLocation } from "../lib/employee-tracking-access";

interface NavItem {
  id: string;
  label: string;
  to: string;
  icon: any;
  moduleId?: ErpModuleId;
  featureId?: PlanFeature;
  permission?: string;
  permissionAny?: string[];
  adminOnly?: boolean;
  superAdminOnly?: boolean;
  children?: { label: string; to: string; superAdminOnly?: boolean; featureId?: PlanFeature }[];
}

const clientNavigationItems: NavItem[] = [
  { id: "dashboard", label: "Dashboard", to: "/client/dashboard", icon: LayoutDashboard, featureId: "dashboard" },
  { id: "projects", label: "Projects", to: "/projects", icon: FolderKanban, featureId: "projects" },
  { id: "gallery", label: "Gallery", to: "/gallery", icon: Images, featureId: "projects" },
  { id: "approvals", label: "Approvals", to: "/approvals", icon: CheckSquare, featureId: "projects" },
  { id: "payments", label: "Money Management", to: "/payments", icon: CircleDollarSign, featureId: "payments" },
  { id: "profile", label: "My Profile", to: "/profile", icon: UserRound, featureId: "profile" },
];

const internalNavigationItems: NavItem[] = [
  { id: "dashboard", label: "Dashboard", to: "/", icon: LayoutDashboard, moduleId: "dashboard", featureId: "dashboard" },
  {
    id: "departments",
    label: "Departments",
    to: "/departments",
    icon: Building2,
    permission: "users.read",
    moduleId: "departments",
    featureId: "departments",
  },
  {
    id: "user_management",
    label: "User Management",
    to: "/employees",
    icon: Users,
    permission: "users.read",
    moduleId: "user_management",
    featureId: "user_management",
  },
  {
    id: "vendors",
    label: "Vendors",
    to: "/vendors",
    icon: Store,
    permission: "vendors.read",
    moduleId: "vendors",
    featureId: "vendors",
  },
  {
    id: "purchases",
    label: "Purchase",
    to: "/purchases",
    icon: ShoppingBag,
    permission: "expenses.create",
    moduleId: "purchases",
    featureId: "purchases",
  },
  {
    id: "manage_stages",
    label: "Manage Stages",
    to: "/stages",
    icon: Settings2,
    permission: "settings.manage",
    moduleId: "manage_stages",
    featureId: "manage_stages",
  },
  {
    id: "projects",
    label: "Projects",
    to: "/projects",
    icon: FolderKanban,
    permission: "projects.read",
    moduleId: "projects",
    featureId: "projects",
  },
  {
    id: "labour_management",
    label: "Labour Management",
    to: "/labours",
    icon: HardHat,
    featureId: "labour_management",
    children: [
      { label: "Labour", to: "/labours" },
      { label: "Labour Attendance", to: "/labour-attendance" },
    ],
  },
  {
    id: "my_attendance",
    label: "My Attendance",
    to: "/my-attendance",
    icon: Clock,
    featureId: "employee_attendance_automation",
  },
  {
    id: "employee_attendance",
    label: "Attendance",
    to: "/employee-attendance",
    icon: UserCheck,
    featureId: "employee_attendance",
  },
  {
    id: "payroll_management",
    label: "Payroll Management",
    to: "/payroll/records",
    icon: ReceiptIndianRupee,
    permission: "payroll.view",
    featureId: "payroll_management",
  },
  {
    id: "payments",
    label: "Money Management",
    to: "/payments",
    icon: CircleDollarSign,
    featureId: "payments",
  },
  {
    id: "expenses",
    label: "Expenses",
    to: "/expenses",
    icon: ReceiptIndianRupee,
    moduleId: "company_expenses",
    featureId: "expenses",
  },
  {
    id: "profit_loss",
    label: "Profit & Loss",
    to: "/profit-loss",
    icon: BarChart3,
    permission: "reports.read",
    moduleId: "financial_reports",
    featureId: "financial_reports",
    adminOnly: true,
  },
  {
    id: "approvals",
    label: "Approvals",
    to: "/approvals",
    icon: CheckSquare,
    featureId: "projects",
    permissionAny: ["projects.approve", "project_stages.approve", "projects.read"],
  },
  {
    id: "clients",
    label: "Clients",
    to: "/clients",
    icon: UserCheck,
    featureId: "user_management",
    permissionAny: ["users.read", "projects.read"],
  },
  {
    id: "reports",
    label: "Reports",
    to: "/reports",
    icon: BarChart3,
    permission: "reports.read",
    moduleId: "financial_reports",
    featureId: "reports",
  },
  {
    id: "tools",
    featureId: "tools",
    label: "Tools",
    to: "/tools/boq-calculator",
    icon: Calculator,
    permissionAny: ["projects.read", "users.read"],
    children: [
      { label: "BOQ", to: "/tools/boq-calculator" },
      { label: "Construction Calculators", to: "/tools/construction-calculators" },
    ],
  },
  {
    id: "configuration",
    label: "Configuration",
    to: "/configuration",
    icon: SlidersHorizontal,
    permissionAny: ["settings.manage", "users.read", "expenses.create"],
    adminOnly: true,
    moduleId: "configuration",
    featureId: "configuration",
  },
  {
    id: "settings",
    label: "Settings",
    to: "/settings",
    icon: Settings,
    adminOnly: true,
    featureId: "settings",
  },
  { id: "profile", label: "My Profile", to: "/profile", icon: UserRound, featureId: "profile" },
];

const supervisorNavigationItems: NavItem[] = [
  { id: "dashboard", label: "Dashboard", to: "/", icon: LayoutDashboard, moduleId: "dashboard", featureId: "dashboard" },
  { id: "projects", label: "My Projects", to: "/my-projects", icon: FolderKanban, moduleId: "projects", featureId: "projects" },
  { id: "site_reports", label: "Site Reports", to: "/site-reports", icon: FileText, moduleId: "projects", featureId: "reports" },
  { id: "site_expenses", label: "Site Expenses", to: "/site-expenses", icon: ReceiptIndianRupee, moduleId: "projects", featureId: "expenses" },
  { id: "vendors", label: "Vendors", to: "/vendors", icon: Store, moduleId: "vendors", featureId: "vendors" },
  { id: "purchases", label: "Purchase", to: "/purchases", icon: ShoppingBag, moduleId: "purchases", featureId: "purchases" },
  { id: "employee_attendance", label: "Attendance", to: "/employee-attendance", icon: UserCheck, featureId: "employee_attendance" },
  {
    id: "payments",
    label: "Money Management",
    to: "/payments",
    icon: CircleDollarSign,
    featureId: "payments",
  },
  {
    id: "expenses",
    label: "Expenses",
    to: "/expenses",
    icon: ReceiptIndianRupee,
    moduleId: "company_expenses",
    featureId: "expenses",
  },
  {
    id: "approvals",
    label: "Approvals",
    to: "/approvals",
    icon: CheckSquare,
    featureId: "projects",
    permissionAny: ["projects.approve", "project_stages.approve", "projects.read"],
  },
  {
    id: "clients",
    label: "Clients",
    to: "/clients",
    icon: UserCheck,
    featureId: "user_management",
    permissionAny: ["users.read", "projects.read"],
  },
  {
    id: "reports",
    label: "Reports",
    to: "/reports",
    icon: BarChart3,
    featureId: "reports",
  },
  { id: "profile", label: "My Profile", to: "/profile", icon: UserRound, featureId: "profile" },
];

const approvalEvents = ["action-required-updated", "tavattam:payment-notification"];
const walletEvents = ["tavattam:balance-updated", "tavattam:payment-verified"];
const emptyActionCounts: Record<string, number> = {};

export function AppLayout() {
  return <WorkspaceNotificationsProvider><WorkspaceLayout /></WorkspaceNotificationsProvider>;
}

function WorkspaceLayout() {
  const { user, plan, loading: authLoading, logout, clientCapabilities } = useAuth();
  const { branding } = useBranding();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [submenuSelection, setSubmenuSelection] = useState<{ locationKey: string; id: string | null }>();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("tavattam_nav_collapsed") === "true";
    } catch {
      return false;
    }
  });
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const fetchActionCounts = useCallback(async () => {
    if (!user) return emptyActionCounts;
    if (user.role === "CLIENT") {
      const [approvalResponse, paymentResponse] = await Promise.all([
        plan?.valid && plan.features.includes("projects")
          ? api<{ items: { status: string }[] }>("/projects/client-approvals")
          : Promise.resolve({ items: [] as { status: string }[] }),
        api<{ items: { status: string }[] }>("/payments/requests").catch(() => ({ items: [] as { status: string }[] })),
      ]);
      const pendingPayments = paymentResponse.items.filter((item) => ["PENDING", "PARTIALLY_PAID"].includes(item.status)).length;
      const pendingApprovals = approvalResponse.items.filter((item) => item.status === "PENDING").length;
      return { approvals: pendingApprovals + pendingPayments, payments: pendingPayments };
    }
    const res = await api<{ counts: Record<string, number> }>("/action-required/counts");
    const counts = { ...(res.counts || {}) };
    // Synchronize approvals badge with pending project and stage reviews if not explicitly keyed
    if (counts.approvals === undefined) {
      let pendingApprovals = 0;
      const features = plan?.valid ? plan.features : [];
      if (features.includes("projects")) pendingApprovals += (counts.projects || 0);
      if (features.includes("site_reviews")) pendingApprovals += (counts.site_reviews || 0);
      if (pendingApprovals > 0) {
        counts.approvals = pendingApprovals;
      }
    }
    return counts;
  }, [user, plan]);
  const { data: actionCounts = emptyActionCounts } = useWorkspaceResource(user ? fetchActionCounts : null, approvalEvents);

  const location = useLocation();
  const mainContentRef = useRef<HTMLElement>(null);
  const configurationSection = location.pathname.startsWith("/configuration")
    ? new URLSearchParams(location.search).get("section")
    : null;

  useEffect(() => {
    const mainContent = mainContentRef.current;
    if (mainContent) {
      mainContent.scrollTop = 0;
      mainContent.scrollLeft = 0;
    }

    const documentScroller = document.scrollingElement;
    if (documentScroller && documentScroller !== mainContent) {
      documentScroller.scrollTop = 0;
      documentScroller.scrollLeft = 0;
    }
  }, [location.pathname, configurationSection]);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("tavattam_nav_collapsed", String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Close mobile drawer on Escape key
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && mobileOpen) {
        setMobileOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  // Prevent background body scroll when mobile drawer is open
  useEffect(() => {
    if (mobileOpen) {
      const originalStyle = window.getComputedStyle(document.body).overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = originalStyle;
      };
    }
  }, [mobileOpen]);

  const [sidebarSettings, setSidebarSettings] = useState<{
    order: string[] | null;
    labels: Record<string, string>;
  }>(() => {
    try {
      const cached = localStorage.getItem("tavattam_sidebar_settings");
      if (cached) {
        const parsed = JSON.parse(cached);
        return {
          order: Array.isArray(parsed.order) ? parsed.order : null,
          labels: parsed.labels && typeof parsed.labels === "object" ? parsed.labels : {},
        };
      }
      const legacyOrder = localStorage.getItem("tavattam_sidebar_order");
      return {
        order: legacyOrder ? JSON.parse(legacyOrder) : null,
        labels: {},
      };
    } catch {
      return { order: null, labels: {} };
    }
  });

  useEffect(() => {
    let active = true;
    api<{ order: string[] | null; labels?: Record<string, string> }>("/admin/sidebar-order")
      .then((res) => {
        if (!active) return;
        const newSettings = {
          order: res.order ?? null,
          labels: res.labels && typeof res.labels === "object" ? res.labels : {},
        };
        setSidebarSettings(newSettings);
        try {
          localStorage.setItem("tavattam_sidebar_settings", JSON.stringify(newSettings));
          if (newSettings.order) {
            localStorage.setItem("tavattam_sidebar_order", JSON.stringify(newSettings.order));
          } else {
            localStorage.removeItem("tavattam_sidebar_order");
          }
        } catch {}
      })
      .catch(() => {});

    const handleSettingsUpdate = (e: any) => {
      const newOrder = e.detail?.order ?? null;
      const newLabels = e.detail?.labels && typeof e.detail.labels === "object" ? e.detail.labels : {};
      const updated = { order: newOrder, labels: newLabels };
      setSidebarSettings(updated);
      try {
        localStorage.setItem("tavattam_sidebar_settings", JSON.stringify(updated));
        if (newOrder) {
          localStorage.setItem("tavattam_sidebar_order", JSON.stringify(newOrder));
        } else {
          localStorage.removeItem("tavattam_sidebar_order");
        }
      } catch {}
    };

    window.addEventListener("sidebar-settings-updated", handleSettingsUpdate);
    window.addEventListener("sidebar-order-updated", handleSettingsUpdate);
    return () => {
      active = false;
      window.removeEventListener("sidebar-settings-updated", handleSettingsUpdate);
      window.removeEventListener("sidebar-order-updated", handleSettingsUpdate);
    };
  }, []);

  const isClient = user?.role === "CLIENT";

  const activePlanType: PlanType = (plan?.valid && plan?.name) ? plan.name : "STANDARD";
  const usesStructuredPlanSidebar = activePlanType === "BASIC" || activePlanType === "STANDARD";
  const allowedPlanModules = PLAN_MAIN_SIDEBAR_MODULES[activePlanType] || PLAN_MAIN_SIDEBAR_MODULES.STANDARD;

  const planFeatures = plan?.valid ? plan.features : [];
  const manualAttendance = Boolean(plan && usesSimpleEmployeeAttendance(plan));
  const developmentAttendanceItem = (id: string) => Boolean(plan?.developmentAttendanceMode &&
    ["employee_attendance", "payroll_management", "my_attendance"].includes(id));

  const isPlanFeatureAllowed = (featureId?: PlanFeature, moduleId?: ErpModuleId) => {
    // While auth/plan is loading or if the plan is invalid, do not display restricted features
    if (authLoading || !plan?.valid) return false;
    const fid = featureId || (moduleId as PlanFeature);
    if (fid === "payments" && (!user || !canUsePaymentsModule(user))) return false;
    if (!fid) return true;
    return planFeatures.includes(fid);
  };

  const clientProjectCapabilities = Object.values(clientCapabilities?.projects ?? {});
  const clientCanAny = (keys: string[]) => clientProjectCapabilities.some((permissions) =>
    keys.some((key) => Boolean((permissions as Record<string, boolean>)[key])));
  const baseNavigation: NavItem[] =
    user?.role === "SITE_SUPERVISOR"
      ? [...supervisorNavigationItems, ...internalNavigationItems.filter((item) => item.id === "payroll_management" && user.permissions.includes("payroll.view"))]
          .filter(
            (item) => !item.moduleId || user?.modules?.includes(item.moduleId),
          )
          .filter((item) => isPlanFeatureAllowed(item.featureId, item.moduleId))
      : isClient
        ? clientNavigationItems.filter((item) => isPlanFeatureAllowed(item.featureId, item.moduleId) &&
          (!item.permission || user.permissions.includes(item.permission)) &&
          (item.id !== "projects" || clientCanAny(["project_details"])) &&
          (item.id !== "gallery" || clientCanAny(["gallery_images"])) &&
          (item.id !== "approvals" || clientCanAny(["project_approval", "stage_approval", "stage_redo_request"])) &&
          (item.id !== "payments" || clientCanAny(["financial_summary", "payment_history", "outstanding_payments", "view_payment_requests", "make_payments_submit_proof"])))
        : internalNavigationItems
          .filter(
            (item) =>
              (item.id !== "my_attendance" || Boolean(user?.employeeId)) &&
              (!usesStructuredPlanSidebar || allowedPlanModules.includes(item.id) || developmentAttendanceItem(item.id)) &&
              (item.id !== "profit_loss" || user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") &&
              (!item.moduleId ||
                user?.role === "SUPER_ADMIN" ||
                user?.modules?.includes(item.moduleId)) &&
              (!("superAdminOnly" in item) ||
                !item.superAdminOnly ||
                user?.role === "SUPER_ADMIN") &&
              (!("permission" in item) ||
                !item.permission ||
                user?.permissions.includes(item.permission)) &&
              (!("permissionAny" in item) ||
                !item.permissionAny ||
                item.permissionAny.some((permission) =>
                  user?.permissions.includes(permission),
                )) &&
              (!("adminOnly" in item) ||
                !item.adminOnly ||
                user?.role === "SUPER_ADMIN" ||
                user?.role === "ADMIN" ||
                user?.role === "OWNER" ||
                (item.moduleId && user?.modules?.includes(item.moduleId))) &&
              isPlanFeatureAllowed(item.featureId, item.moduleId),
          )
          .map((item) => {
            const planOverride = PLAN_LABEL_OVERRIDES[activePlanType]?.[item.id];
            const currentItem = planOverride ? { ...item, label: planOverride } : item;

            if (!currentItem.children) return currentItem;
            return {
              ...currentItem,
              children: currentItem.children.filter(
                (child) =>
                  (!child.superAdminOnly || user?.role === "SUPER_ADMIN") &&
                  (!child.featureId || isPlanFeatureAllowed(child.featureId)),
              ),
            };
          })
          .filter((item) => {
            // Hide parent menu groups when none of their children are available
            if (item.children !== undefined && item.children.length === 0) {
              return false;
            }
            return true;
          });

  const showLiveLocation = user && !isClient && (user.employeeId || canViewTeamLocation(user)) &&
    isPlanFeatureAllowed("employee_tracking") && isPlanFeatureAllowed("employee_attendance_automation");
  const rawNavigation = showLiveLocation ? [
    ...baseNavigation, { id: "live_location", label: "Live Location", to: "/live-location", icon: MapPin },
  ] : baseNavigation;

  const independentLinks: Record<string, WorkspaceModuleId> = {
    approvals: "approvals", clients: "clients", employee_attendance: "attendance_workspace", tools: "tools",
  };
  const workspaceNavigation = isClient || !user ? rawNavigation : rawNavigation
    .filter((item) => {
      if (item.id === "employee_attendance" && manualAttendance) return user.role === "ADMIN" || user.role === "SUPER_ADMIN" || user.role === "OWNER";
      const grant = item.id && independentLinks[item.id];
      return !grant || hasWorkspaceModule(user, grant);
    })
    .map((item) => {
      if (item.id !== "labour_management") return item;
      const grants = ["labour_register", "labour_records", "labour_payments"] as const;
      const children = item.children?.filter((_, index) => hasWorkspaceModule(user, grants[index]!)) ?? [];
      return children.length ? { ...item, to: children[0]!.to, children } : null;
    }).filter((item): item is NavItem => item !== null);

  const labeledNavigation = isClient
    ? workspaceNavigation
    : usesStructuredPlanSidebar
      ? workspaceNavigation
      : applyNavLabels(workspaceNavigation, sidebarSettings.labels);

  const orderedNavigation: NavItem[] = isClient
    ? labeledNavigation
    : usesStructuredPlanSidebar
      ? [...labeledNavigation].sort((a, b) => {
          const idxA = allowedPlanModules.indexOf(a.id);
          const idxB = allowedPlanModules.indexOf(b.id);
          return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
        })
      : sortNavItemsByOrder(labeledNavigation, sidebarSettings.order);

  const employeeMenuLabels = [
    ["user_management", "Employees"],
    ["employee_attendance", "Employee Attendance"],
    ["payroll_management", "Payroll"],
  ] as const;
  const groupEmployeeAttendance = plan?.name === "STANDARD" || plan?.name === "BUSINESS" || Boolean(plan?.developmentAttendanceMode);
  const employeeItems: { id: string; label: string; to: string }[] = !isClient && plan?.valid
    ? employeeMenuLabels.flatMap(([id, label]) => {
        if (id !== "user_management" && !groupEmployeeAttendance) return [];
        const item = orderedNavigation.find((entry) => entry.id === id);
        return item ? [{ id, label, to: item.to }] : [];
      })
    : [];
  const firstEmployeeItem = orderedNavigation.find((item) =>
    employeeItems.some((child) => child.id === item.id),
  );
  if (user && hasWorkspaceModule(user, "leave_approvals") && canAccessLeaveApprovals(user, plan)) {
    const attendanceIndex = employeeItems.findIndex((child) => child.id === "employee_attendance");
    employeeItems.splice(attendanceIndex < 0 ? employeeItems.length : attendanceIndex + 1, 0,
      { id: "leave_approvals", label: "Leave Approvals", to: "/leave-approvals" });
  }
  const firstEmployeeChild = employeeItems[0];
  const employeeMenuAnchor = firstEmployeeItem ?? orderedNavigation.find((item) =>
    item.id === "configuration" || item.id === "settings",
  ) ?? orderedNavigation[0];
  const groupedNavigation = orderedNavigation.flatMap((item): NavItem[] => {
    if (item === employeeMenuAnchor && firstEmployeeChild) {
      const employeeMenu = {
        id: "employee_management",
        label: "Employee Management",
        to: firstEmployeeChild.to,
        icon: Users,
        children: employeeItems,
      };
      return firstEmployeeItem ? [employeeMenu] : [employeeMenu, item];
    }
    return employeeItems.some((child) => child.id === item.id) ? [] : [item];
  });

  const navigation = groupedNavigation.flatMap((item) =>
    !isClient && item.id === "projects" && user && hasWorkspaceModule(user, "gallery")
      ? [item, { id: "gallery", label: "Gallery", to: "/gallery", icon: Images, featureId: "projects" } satisfies NavItem]
      : [item],
  );

  if (!isClient && user && planFeatures.includes("projects") && hasWorkspaceModule(user, "gallery") &&
      !navigation.some((item) => item.id === "gallery")) {
    navigation.push({ id: "gallery", label: "Gallery", to: "/gallery", icon: Images, featureId: "projects" });
  }

  if (!isClient && plan?.valid && plan.name !== "BUSINESS" && user && (
    user.employeeId || (["SUPER_ADMIN","OWNER","ADMIN"].includes(user.role) &&
      user.permissions.some(permission => permission === "payroll.view" || permission === "reports.read"))
  )) {
    navigation.push({ id:"plan_history",label:"Historical Records",to:"/historical-records",icon:FileText });
  }

  const isChildRouteActive = (to: string) => {
    const path = to === "/payroll/records" ? "/payroll" : to;
    return location.pathname === path || location.pathname.startsWith(path + "/");
  };

  const currentEmployeeChild = employeeItems.find((child) => isChildRouteActive(child.to));
  const currentLabourChild = (isChildRouteActive("/labour-attendance") || location.pathname === "/attendance") ? { label: "Labour Attendance" } : null;
  const currentWallet = isChildRouteActive("/wallet-passbook") ? { label: "Wallet Passbook" } : null;
  const currentNotifications = isChildRouteActive("/notifications") ? { label: "Notifications" } : null;
  const currentSettings = isChildRouteActive("/settings") ? { label: "Settings" } : null;
  const current = currentNotifications ?? currentWallet ?? currentEmployeeChild ?? currentLabourChild ?? navigation.find((item) =>
    item.to === "/"
      ? location.pathname === "/"
      : item.to === "/payroll/records"
        ? location.pathname.startsWith("/payroll")
        : location.pathname.startsWith(item.to),
  ) ?? currentSettings;

  const sidebarOrder = ["dashboard", "profit_loss", "payments", "projects", "gallery", "clients", "approvals", "employee_management",
    "labour_management", "vendors", "purchases", "expenses", "live_location", "tools", "configuration", "settings"];
  const sidebarItems = navigation.filter(item => !["departments", "manage_stages", "reports", "profile"].includes(item.id));
  if (!sidebarItems.some(item => item.id === "settings") && navigation.some(item => item.id === "profile")) {
    sidebarItems.push({ id: "settings", label: "Settings", to: "/settings", icon: Settings });
  }
  const orderedSidebarItems = sidebarOrder.flatMap(id => sidebarItems.filter(item => item.id === id));
  let sidebarIndex = 0;
  const sidebarNavigation = sidebarItems.map(item => sidebarOrder.includes(item.id) ? orderedSidebarItems[sidebarIndex++]! : item);
  const expandedSubmenuId = submenuSelection?.locationKey === location.key
    ? submenuSelection.id
    : sidebarNavigation.find(item => item.children?.some(child => isChildRouteActive(child.to)))?.id;

  const userInitials =
    user?.displayName
      ?.split(" ")
      .map((part) => part[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "TA";

  return (
    <div className="min-h-screen bg-(--background) text-[#17243B]">
      {/* Mobile Backdrop */}
      {mobileOpen && (
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-40 bg-[#0A1220]/60 backdrop-blur-xs transition-opacity lg:hidden"
          aria-label="Close navigation overlay"
        />
      )}

      {/* Main Sidebar (Desktop + Mobile Slide-out Drawer) */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex flex-col bg-[#073681] text-white transition-all duration-300 ease-in-out border-0",
          // Desktop floating with small consistent spacing and rounded outer corners - no border/shadow on right seam
          "lg:top-3 lg:bottom-3 lg:left-3 lg:h-[calc(100vh-1.5rem)] lg:rounded-[28px]",
          // Desktop collapse/expand width
          collapsed ? "lg:w-20" : "lg:w-68",
          // Mobile responsive slide-out
          mobileOpen ? "translate-x-0 w-72 h-screen inset-y-0 rounded-none shadow-2xl" : "-translate-x-full lg:translate-x-0",
        )}
      >
        {/* Brand Header — Fixed pinned to top */}
        <div className="flex h-16 shrink-0 items-center justify-between border-b border-white/10 px-4">
          <div className={cn("flex items-center gap-3 min-w-0", collapsed && "lg:justify-center lg:w-full")}>
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white/15 border border-white/20 text-white shadow-xs overflow-hidden">
              {branding.hasCustomLogo && branding.logoUrl ? (
                <img
                  src={branding.logoUrl}
                  alt={branding.companyName || "Company logo"}
                  className="h-full w-full object-contain p-1"
                />
              ) : (
                <Building2 size={20} />
              )}
            </div>
            {(!collapsed || mobileOpen) && (
              <div className="truncate">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-extrabold tracking-[0.16em] text-white uppercase truncate">
                    {branding.companyName || "G2C CONSTRUCTION"}
                  </span>
                  <span className="rounded-full bg-white/15 border border-white/25 px-2 py-0.5 text-[9px] font-bold text-white">
                    {plan?.name || "PRO"}
                  </span>
                </div>
                <p className="text-[10px] font-semibold tracking-wider text-blue-200 uppercase truncate">
                  {isClient ? "Client Portal" : (branding.companySubtitle || "Constructions ERP")}
                </p>
              </div>
            )}
          </div>
          {/* Close button on mobile */}
          <button
            type="button"
            className="grid h-9 w-9 place-items-center rounded-lg text-white/80 hover:bg-white/10 hover:text-white lg:hidden transition-colors"
            onClick={() => setMobileOpen(false)}
            aria-label="Close menu"
          >
            <X size={18} />
          </button>
        </div>

        {/* Navigation List — Single continuous scrollable container */}
        <nav
          className="sidebar-scrollbar flex-1 min-h-0 overflow-y-auto overscroll-contain pl-3 pr-0 py-3 space-y-1.5 pb-6"
          aria-label="Primary navigation"
        >
          {sidebarNavigation.map((item) => {
            const Icon = item.icon;
            const badgeCount = actionCounts[item.id] || 0;
            const hasChildren = Boolean(item.children && item.children.length > 0);
            const isChildActive =
              hasChildren &&
              item.children?.some(
                (child) => isChildRouteActive(child.to),
              );

            if (hasChildren) {
              const isCollapsedActive = collapsed && !mobileOpen && isChildActive;
              const isExpandedParent = isChildActive && (!collapsed || mobileOpen);
              const isSubmenuVisible = (!collapsed || mobileOpen) && expandedSubmenuId === item.id;
              const submenuId = `sidebar-submenu-${item.id}`;

              return (
                <div key={item.to} className="space-y-1">
                  <div
                    className={cn(
                        "group relative flex h-10 items-center text-[13px] font-normal transition-all duration-150 ease-out",
                        collapsed ? "justify-center px-0 mr-0" : "justify-between px-3.5",
                        isCollapsedActive
                          ? "nav-item-active"
                          : isExpandedParent
                            ? "text-white bg-white/15 rounded-xl mr-3 font-medium"
                            : "text-white/85 hover:text-white hover:bg-white/10 rounded-xl mr-3",
                      )}
                  >
                    <button
                      type="button"
                      aria-label={item.label}
                      aria-expanded={isSubmenuVisible}
                      aria-controls={submenuId}
                      title={collapsed ? item.label : undefined}
                      className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/70"
                      onClick={() => {
                        if (collapsed && !mobileOpen) toggleCollapsed();
                        setSubmenuSelection({ locationKey: location.key, id: isSubmenuVisible ? null : item.id });
                      }}
                    />
                    <div className="pointer-events-none flex items-center gap-3 min-w-0">
                      <Icon
                        size={18}
                        className={cn(
                          "shrink-0 transition-colors duration-150 ease-out",
                          isCollapsedActive
                            ? "text-[#0052FF]"
                            : isExpandedParent
                              ? "text-white"
                              : "text-white/80 group-hover:text-white",
                        )}
                      />
                      {(!collapsed || mobileOpen) && (
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate">{item.label}</span>
                          {badgeCount > 0 && (
                            <span
                              title={`${badgeCount} action${badgeCount > 1 ? "s" : ""} required`}
                              aria-label={`${item.label} ${badgeCount} action required`}
                              className="pointer-events-none relative inline-flex items-center justify-center rounded-full bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white shadow-xs leading-none"
                              data-testid={`badge-${item.id}`}
                            >
                              <span className="sr-only"> [</span>{badgeCount}<span className="sr-only">]</span>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    {(!collapsed || mobileOpen) && (
                      <ChevronDown
                        size={14}
                        className={cn(
                          "pointer-events-none transition-transform duration-200 text-white/70 group-hover:text-white",
                          isSubmenuVisible && "rotate-180 text-white",
                        )}
                      />
                    )}
                  </div>

                  {/* Submenu */}
                  <div id={submenuId} aria-hidden={!isSubmenuVisible} className={cn(
                    "grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
                    isSubmenuVisible ? "grid-rows-[1fr]" : "pointer-events-none grid-rows-[0fr]",
                  )}>
                    <div className="min-h-0 overflow-hidden">
                      <div className="ml-5 mt-1 space-y-1 border-l border-white/20 pl-3 pt-0.5 mr-3">
                        {item.children?.map((child) => {
                          const isSubActive = isChildRouteActive(child.to);

                          return (
                            <NavLink
                              key={child.to}
                              to={child.to}
                              end
                              tabIndex={isSubmenuVisible ? undefined : -1}
                              aria-current={isSubActive ? "page" : undefined}
                              onClick={() => setMobileOpen(false)}
                              className={({ isActive }) => {
                                const active = isActive || isSubActive;
                                return cn(
                                  "flex h-8 items-center rounded-lg px-2.5 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-none",
                                  active
                                    ? "bg-white/20 font-bold text-white shadow-xs"
                                    : "text-white/75 hover:bg-white/10 hover:text-white",
                                );
                              }}
                            >
                              {child.label}
                            </NavLink>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                onClick={() => setMobileOpen(false)}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) => {
                  const active =
                    isActive ||
                    (item.to !== "/" && location.pathname.startsWith(item.to)) ||
                    (item.to === "/payroll/records" &&
                      location.pathname.startsWith("/payroll"));

                  return cn(
                    "group relative flex h-10 items-center text-[13px] font-normal transition-all duration-150 ease-out focus-visible:outline-none",
                    collapsed ? "justify-center px-0 mr-0" : "gap-3 px-3.5",
                    active
                      ? "nav-item-active"
                      : "text-white/85 hover:text-white hover:bg-white/10 rounded-xl mr-3",
                  );
                }}
              >
                {({ isActive }) => {
                  const active =
                    isActive ||
                    (item.to !== "/" && location.pathname.startsWith(item.to)) ||
                    (item.to === "/payroll/records" &&
                      location.pathname.startsWith("/payroll"));

                  return (
                    <>
                      <div className="relative shrink-0 flex items-center justify-center">
                        <Icon
                          size={18}
                          className={cn(
                            "shrink-0 transition-transform duration-200 ease-out",
                            active
                              ? "text-[#0052FF]"
                              : "text-white/80 group-hover:text-white group-hover:translate-x-[2px]",
                          )}
                        />
                        {collapsed && badgeCount > 0 && (isClient ? (
                          <span className="absolute -top-1.5 -right-2 rounded-full bg-rose-600 px-1 text-[9px] font-bold text-white" aria-label={`${badgeCount} pending approvals`}>{badgeCount}</span>
                        ) : (
                          <span
                            title={`${item.label}: ${badgeCount} action required`}
                            className="pointer-events-none absolute -top-1.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[9px] font-bold text-white"
                          >
                            {badgeCount}
                          </span>
                        ))}
                      </div>
                      {(!collapsed || mobileOpen) && (
                        <div className="flex flex-1 items-center justify-between min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className={cn("truncate", active ? "text-[#0052FF] font-bold" : "text-white")}>{item.label}</span>
                            {badgeCount > 0 && (isClient ? (
                              <span className="rounded-full bg-rose-600 px-1.5 text-[10px] font-bold text-white" aria-label={`${badgeCount} pending approvals`}>{badgeCount}</span>
                            ) : (
                              <span
                                title={`${badgeCount} action${badgeCount > 1 ? "s" : ""} required`}
                                aria-label={`${item.label} ${badgeCount} action required`}
                                className="pointer-events-none inline-flex items-center justify-center rounded-full bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white shadow-xs leading-none"
                                data-testid={`badge-${item.id}`}
                              >
                                <span className="sr-only"> [</span>{badgeCount}<span className="sr-only">]</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  );
                }}
              </NavLink>
            );
          })}
        </nav>

        {/* Profile / Account Footer — Fixed pinned to bottom */}
        <div className="shrink-0 border-t border-white/10 p-3 bg-[#073681] lg:rounded-b-[28px]">
          {(!collapsed || mobileOpen) ? (
            <div className="space-y-2 rounded-2xl bg-white/10 border border-white/10 p-2.5">
              <div className="flex items-center gap-3 px-1 py-0.5">
                <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/20 border border-white/25 text-xs font-bold text-white overflow-hidden shadow-xs">
                  {user?.avatarUrl ? (
                    <img src={user.avatarUrl} alt={user?.displayName} className="h-full w-full object-cover" />
                  ) : (
                    userInitials
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-bold text-white">
                    {user?.displayName}
                  </p>
                  <p className="truncate text-[10px] font-medium text-blue-200">
                    {isClient
                      ? "Client Account"
                      : user?.department || user?.role?.replaceAll("_", " ")}
                  </p>
                  <p className="truncate text-[10px] text-blue-200/80">
                    {user?.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void logout()}
                className="flex h-8.5 w-full items-center justify-center gap-2 rounded-xl px-2.5 text-xs font-semibold text-white/90 hover:bg-white/15 hover:text-white transition-all duration-150 ease-out focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
              >
                <LogOut size={14} />
                <span>Sign out</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 py-1">
              <div
                title={user?.displayName}
                className="grid h-9 w-9 place-items-center rounded-xl bg-white/20 border border-white/25 text-xs font-bold text-white overflow-hidden shadow-xs"
              >
                {user?.avatarUrl ? (
                  <img src={user.avatarUrl} alt={user?.displayName} className="h-full w-full object-cover" />
                ) : (
                  userInitials
                )}
              </div>
              <button
                type="button"
                onClick={() => void logout()}
                title="Sign out"
                className="grid h-8 w-8 place-items-center rounded-lg text-white/80 hover:bg-white/15 hover:text-white transition-all duration-200 ease-out focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
              >
                <LogOut size={16} />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div
        className={cn(
          "min-w-0 transition-all duration-300 ease-in-out flex flex-col min-h-screen bg-(--background)",
          collapsed ? "lg:pl-24" : "lg:pl-[290px]",
        )}
      >
        {/* Sticky Top Header */}
        <header className="sticky top-0 z-30 flex h-16 min-w-0 items-center justify-between border-b border-slate-200/80 bg-(--background) px-4 backdrop-blur-md sm:px-7">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {/* Mobile drawer toggle */}
            <button
              type="button"
              className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 lg:hidden transition-colors"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={18} />
            </button>

            {/* Desktop collapse/expand toggle */}
            <button
              type="button"
              onClick={toggleCollapsed}
              className="hidden lg:grid h-9 w-9 place-items-center rounded-xl border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 transition-colors"
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
            </button>

            {/* Breadcrumb */}
            <div className="flex items-center gap-1.5 sm:gap-2 text-xs text-slate-500 min-w-0">
              <span className="hidden sm:inline font-semibold uppercase tracking-wider text-slate-400 shrink-0">
                {isClient ? "Client Portal" : "Workspace"}
              </span>
              <ChevronRight size={13} className="hidden sm:inline text-slate-300 shrink-0" />
              <span className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                {current?.label ?? (isClient ? "Dashboard" : "Workspace")}
              </span>
            </div>
          </div>

          {/* Right Header: Employee Balance, Available Balance, Notification Bell & Profile Avatar */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <EmployeeBalanceBadge />
            <AvailableBalanceBadge />
            <NotificationBell />
            <HeaderProfileMenu onOpenChangePassword={() => setChangePasswordOpen(true)} />
          </div>
        </header>

            {/* Page Main View Container */}
            <main ref={mainContentRef} className="min-w-0 flex-1 mx-auto w-full max-w-[1440px] p-4 sm:p-7 animate-fade-in-up">
              <BrowserAttendanceTracking />
              <RouteModuleBoundary><Outlet /></RouteModuleBoundary>
            </main>
            <UploadProgressIndicator />
          </div>

          {/* Change Password Modal */}
          <ChangePasswordModal
            open={changePasswordOpen}
            onClose={() => setChangePasswordOpen(false)}
          />

      </div>
      );
}

      function EmployeeBalanceBadge() {
  const {user, plan} = useAuth();
      const location = useLocation();
      const [balancePaise, setBalancePaise] = useState<number | null>(null);

      const isEligible = Boolean(plan?.features.includes("money_management") && user && !["CLIENT", "OWNER", "SUPER_ADMIN"].includes(user.role) && user.employeeId);

  const fetchBalance = useCallback(async () => {
    if (!isEligible) return;
      try {
      const res = await api<{ totalAvailablePaise: number }>(
      "/employee-money-management/my-balance",
      );
      setBalancePaise(Number(res.totalAvailablePaise ?? 0));
    } catch {
        // Non-fatal: keep header clean if endpoint unavailable
      }
  }, [isEligible]);

  useEffect(() => {
    if (!isEligible) return;
      void fetchBalance();
  }, [isEligible, location.pathname, fetchBalance]);

  useEffect(() => {
    if (!isEligible) return;
    const handleBalanceUpdated = () => {
        void fetchBalance();
    };
      window.addEventListener("tavattam:balance-updated", handleBalanceUpdated);
    return () => {
        window.removeEventListener(
          "tavattam:balance-updated",
          handleBalanceUpdated,
        );
    };
  }, [isEligible, fetchBalance]);

      if (!isEligible || balancePaise === null) return null;

      const walletModules = user?.modules ?? getDefaultModulesForRole(user?.role);
      const canOpenModule =
      user?.role === "SUPER_ADMIN" ||
      walletModules.some((module) =>
        ["employee_money_management", "money_management", "company_expenses", "purchases"].includes(module),
      );

      const content = (
      <>
        <Wallet size={14} className="text-[#16A085] shrink-0" />
        <span className="hidden sm:inline text-[11px] font-medium text-[#69768B]">
          Balance:
        </span>
        <span className="font-bold text-[#17243B] tabular-nums">
          {formatCurrencyInr(balancePaise)}
        </span>
      </>
      );

      const classes =
      "inline-flex items-center gap-1.5 rounded-full border border-[#E5EAF2] bg-[#F8FAFC] px-2.5 py-1 text-xs transition-colors hover:border-[#D5DFEC] hover:bg-white";

      if (canOpenModule) {
    return (
      <Link
        to="/wallet-passbook"
        title="Open Wallet Passbook"
        aria-label={`Available balance: ${formatCurrencyInr(balancePaise)}`}
        className={classes}
      >
        {content}
      </Link>
      );
  }

      return (
      <span
        title="Available Employee Custody Balance"
        aria-label={`Available balance: ${formatCurrencyInr(balancePaise)}`}
        className={classes}
      >
        {content}
      </span>
      );
}

function AvailableBalanceBadge() {
  const { user, plan } = useAuth();
  const isAdmin = Boolean(
    plan?.features.includes("money_management") && user?.role === "OWNER",
  );
  const userId = user?.id;
  const fetchBalance = useCallback(async () => {
    const res = await api<{ availableBalancePaise: number }>("/admin/company-wallet");
    return Number(res.availableBalancePaise ?? 0);
  }, [userId, user?.role]);
  const { data: balancePaise = null } = useWorkspaceResource(isAdmin ? fetchBalance : null, walletEvents);

  if (!isAdmin || balancePaise === null) return null;

  const canOpenMoneyMgmt =
    user?.role === "SUPER_ADMIN" ||
    (user?.modules ?? getDefaultModulesForRole(user?.role)).some((module) =>
      ["employee_money_management", "money_management", "company_expenses", "purchases"].includes(module));

  const content = (
    <>
      <Wallet size={14} className="text-[#16A085] shrink-0" />
      <span className="text-[10px] sm:text-[11px] font-medium text-[#69768B] whitespace-nowrap">
        Company Wallet:
      </span>
      <span className="font-bold text-[#17243B] tabular-nums whitespace-nowrap text-[11px] sm:text-xs">
        {formatCurrencyInr(balancePaise)}
      </span>
    </>
  );

  const classes =
    "inline-flex items-center gap-1.5 rounded-full border border-[#E5EAF2] bg-[#F8FAFC] px-2 sm:px-2.5 py-1 text-xs transition-colors hover:border-[#D5DFEC] hover:bg-white";

  if (canOpenMoneyMgmt) {
    return (
      <Link
        to="/wallet-passbook"
        title="Open Wallet Passbook"
        aria-label={`Available Balance: ${formatCurrencyInr(balancePaise)}`}
        className={classes}
      >
        {content}
      </Link>
    );
  }

  return (
    <span
      title="Available Company Wallet balance"
      aria-label={`Available Balance: ${formatCurrencyInr(balancePaise)}`}
      className={classes}
    >
      {content}
    </span>
  );
}

function NotificationBell() {
  const [open, setOpen] = useState(false);
  const { items, unreadCount, markRead, markAllRead } = useWorkspaceNotifications();
  const containerRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { user } = useAuth();

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
            setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
          document.addEventListener("mousedown", handleClickOutside);
          document.addEventListener("keydown", handleKeyDown);
    return () => {
            document.removeEventListener("mousedown", handleClickOutside);
          document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const handleMarkAllRead = async () => {
    if (unreadCount === 0) return;
    try { await markAllRead(); } catch { /* Keep the existing unread status. */ }
  };

  const markItem = async (e: React.MouseEvent, item: NotificationItem) => {
    e.stopPropagation();
    if (item.readAt) return;
    try { await markRead(item.id); } catch { /* Keep the existing unread status. */ }
  };

  const handleItemClick = async (item: NotificationItem) => {
    if (!item.readAt) {
      try { await markRead(item.id); } catch { /* Continue navigation. */ }
    }
    setOpen(false);

    const isPaymentSubmitted =
          item.type === "PAYMENT_SUBMITTED" ||
          (typeof item.title === "string" && item.title.startsWith("Payment Submitted"));

          if (isPaymentSubmitted) {
      const canReviewPayment =
          user?.role === "SUPER_ADMIN" ||
          user?.role === "ADMIN" ||
          user?.role === "ACCOUNTS" ||
          user?.role === "CIVIL_ENGINEER" ||
          user?.permissions?.includes("payments.approve") ||
          user?.permissions?.includes("payments.read");

          if (!canReviewPayment) return;

          if (item.projectId) {
        const paymentIdMatch = item.targetPath?.match(/[?&]paymentId=([^&]+)/);
          const paymentId = paymentIdMatch ? paymentIdMatch[1] : "";
          navigate(`/projects/${item.projectId}?tab=payments${paymentId ? `&paymentId=${paymentId}` : ""}`);
          return;
      }
    }

          if (item.targetPath) {
            navigate(item.targetPath);
    }
  };

          return (
          <div className="relative" ref={containerRef}>
            <button
              type="button"
              onClick={() => setOpen((prev) => !prev)}
              aria-label={`Notifications${unreadCount ? ` (${unreadCount} unread)` : ""}`}
              aria-expanded={open}
              className="relative grid h-10 w-10 place-items-center rounded-xl border border-[#E5EAF2] text-[#69768B] hover:border-[#D5DFEC] hover:bg-[#F5F7FB] hover:text-[#17243B] focus-visible:ring-2 focus-visible:ring-[#345CF4] transition-all"
            >
              <Bell size={18} />
              {unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#345CF4] px-1 text-[10px] font-bold text-white shadow-sm animate-pulse">
                  {unreadCount > 99 ? "99+" : unreadCount}
                </span>
              )}
            </button>

            {open && (
              <div className="absolute right-0 mt-2.5 w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-[#E5EAF2] bg-white shadow-2xl z-50 animate-modal-pop">
                <div className="flex items-center justify-between border-b border-[#E5EAF2] px-4 py-3 bg-[#F5F7FB]">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-bold text-[#17243B]">Notifications</p>
                    {unreadCount > 0 && (
                      <span className="rounded-full bg-[#345CF4]/10 px-2 py-0.5 text-[10px] font-bold text-[#345CF4]">
                        {unreadCount} new
                      </span>
                    )}
                  </div>
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={handleMarkAllRead}
                      className="flex items-center gap-1 text-xs font-semibold text-[#345CF4] hover:text-[#2347D6] transition-colors"
                    >
                      <CheckCheck size={13} />
                      Mark all read
                    </button>
                  )}
                </div>

                <div className="max-h-80 overflow-y-auto overscroll-contain divide-y divide-[#E5EAF2]">
                  {items.length > 0 ? (
                    items.map((item) => {
                      const isUnread = !item.readAt;
                      return (
                        <div
                          key={item.id}
                          onClick={() => void handleItemClick(item)}
                          className={cn(
                            "group flex items-start justify-between gap-3 px-4 py-3 text-left transition-colors cursor-pointer hover:bg-[#F5F7FB]",
                            isUnread && "bg-[#F5F7FB]/70",
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              {isUnread && (
                                <span className="h-2 w-2 shrink-0 rounded-full bg-[#345CF4]" />
                              )}
                              <p
                                className={cn(
                                  "text-xs truncate",
                                  isUnread
                                    ? "font-bold text-[#17243B]"
                                    : "font-semibold text-[#69768B]",
                                )}
                              >
                                {item.title}
                              </p>
                              {item.projectName && (
                                <span className="inline-block max-w-[120px] truncate rounded-md border border-[#E5EAF2] bg-white px-1.5 py-0.2 text-[10px] font-semibold text-[#69768B]">
                                  {item.projectName}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 line-clamp-2 text-xs text-[#69768B]">
                              {item.message}
                            </p>
                            <p className="mt-1 text-[10px] font-medium text-[#8F9CAE]">
                              {formatRelativeTime(item.createdAt)}
                            </p>
                          </div>

                          {isUnread && (
                            <button
                              type="button"
                              onClick={(e) => void markItem(e, item)}
                              title="Mark as read"
                              className="mt-0.5 shrink-0 rounded-lg p-1 text-[#8F9CAE] hover:bg-[#E5EAF2] hover:text-[#17243B] transition-colors"
                            >
                              <Check size={13} />
                            </button>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    <p className="px-4 py-8 text-center text-xs text-[#69768B]">
                      No notifications right now.
                    </p>
                  )}
                </div>

                <Link
                  to="/notifications"
                  onClick={() => setOpen(false)}
                  className="block border-t border-[#E5EAF2] bg-[#F5F7FB] px-4 py-2.5 text-center text-xs font-bold text-[#345CF4] hover:bg-slate-100 transition-colors"
                >
                  View All Notifications
                </Link>
              </div>
            )}
          </div>
          );
}

          function HeaderProfileMenu({
            onOpenChangePassword,
}: {
            onOpenChangePassword: () => void;
}) {
  const [open, setOpen] = useState(false);
          const containerRef = useRef<HTMLDivElement>(null);
            const {user, logout} = useAuth();
            const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
              setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
            document.addEventListener("mousedown", handleClickOutside);
            document.addEventListener("keydown", handleKeyDown);
    return () => {
              document.removeEventListener("mousedown", handleClickOutside);
            document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

            const isClient = user?.role === "CLIENT";
            const userInitials =
            user?.displayName
            ?.split(" ")
            .filter(Boolean)
      .map((part) => part[0])
            .join("")
            .slice(0, 2)
            .toUpperCase() ||
            user?.email?.slice(0, 2).toUpperCase() ||
            "TA";

  const handleMyProfile = () => {
              setOpen(false);
            navigate("/settings#profile");
  };

  const handleChangePassword = () => {
              setOpen(false);
            onOpenChangePassword();
  };

  const handleSignOut = async () => {
              setOpen(false);
            await logout();
  };

            return (
            <div className="relative" ref={containerRef}>
              <button
                type="button"
                onClick={() => setOpen((prev) => !prev)}
                aria-label="User account menu"
                aria-expanded={open}
                aria-haspopup="true"
                className={cn(
                  "relative grid h-10 w-10 place-items-center rounded-full bg-gradient-to-br from-[#101C32] to-[#1E335A] text-[#D6A85B] border border-[#101C32] hover:border-[#345CF4] hover:shadow-md transition-all duration-200 select-none cursor-pointer focus-visible:ring-2 focus-visible:ring-[#345CF4] focus-visible:outline-none overflow-hidden",
                  open && "ring-2 ring-[#345CF4]/40 border-[#345CF4]",
                )}
              >
                {user?.avatarUrl ? (
                  <img src={user.avatarUrl} alt={user?.displayName} className="h-full w-full object-cover rounded-full" />
                ) : (
                  <span className="text-xs font-bold tracking-wider">{userInitials}</span>
                )}
              </button>

              {open && (
                <div
                  role="menu"
                  aria-label="User account options"
                  className="absolute right-0 top-12 z-50 w-72 sm:w-80 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-[#E5EAF2] bg-white shadow-xl animate-modal-pop p-1.5 text-[#17243B]"
                >
                  {/* User information header */}
                  <div className="px-3.5 py-3 border-b border-[#E5EAF2]">
                    <div className="flex items-center gap-3">
                      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#101C32] text-xs font-bold text-[#D6A85B] border border-[#D6A85B]/30 shadow-xs overflow-hidden">
                        {user?.avatarUrl ? (
                          <img src={user.avatarUrl} alt={user?.displayName} className="h-full w-full object-cover" />
                        ) : (
                          userInitials
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-[#17243B]">
                          {user?.displayName || "User"}
                        </p>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="inline-flex items-center rounded-full bg-[#345CF4]/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#345CF4]">
                            {isClient
                              ? "Client Account"
                              : user?.department || user?.role?.replaceAll("_", " ")}
                          </span>
                        </div>
                        {user?.email && (
                          <p className="truncate text-xs text-[#69768B] mt-1">
                            {user.email}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Action options */}
                  <div className="py-1">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleMyProfile}
                      className="group flex h-10 w-full items-center gap-3 rounded-xl px-3 text-xs font-semibold text-[#17243B] hover:bg-[#F5F7FB] hover:text-[#345CF4] transition-colors focus-visible:ring-2 focus-visible:ring-[#345CF4] focus-visible:outline-none"
                    >
                      <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#F5F7FB] text-[#69768B] group-hover:bg-[#345CF4]/10 group-hover:text-[#345CF4] transition-colors">
                        <UserRound size={15} />
                      </div>
                      <span>My Profile</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleChangePassword}
                      className="group flex h-10 w-full items-center gap-3 rounded-xl px-3 text-xs font-semibold text-[#17243B] hover:bg-[#F5F7FB] hover:text-[#345CF4] transition-colors focus-visible:ring-2 focus-visible:ring-[#345CF4] focus-visible:outline-none"
                    >
                      <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#F5F7FB] text-[#69768B] group-hover:bg-[#345CF4]/10 group-hover:text-[#345CF4] transition-colors">
                        <KeyRound size={15} />
                      </div>
                      <span>Change Password</span>
                    </button>
                  </div>

                  {/* Sign Out */}
                  <div className="border-t border-[#E5EAF2] pt-1">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleSignOut}
                      className="group flex h-10 w-full items-center gap-3 rounded-xl px-3 text-xs font-semibold text-[#E05252] hover:bg-[#E05252]/10 transition-colors focus-visible:ring-2 focus-visible:ring-[#E05252] focus-visible:outline-none"
                    >
                      <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#E05252]/10 text-[#E05252] group-hover:bg-[#E05252]/20 transition-colors">
                        <LogOut size={15} />
                      </div>
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
            );
}

            function ChangePasswordModal({
              open,
              onClose,
}: {
              open: boolean;
  onClose: () => void;
}) {
  const {user, logout} = useAuth();
            const [currentPassword, setCurrentPassword] = useState("");
            const [newPassword, setNewPassword] = useState("");
            const [confirmPassword, setConfirmPassword] = useState("");
            const [submitting, setSubmitting] = useState(false);
            const [error, setError] = useState("");
            const [fieldErrors, setFieldErrors] = useState<{
    currentPassword ?: string;
            newPassword?: string;
            confirmPassword?: string;
  }>({ });
            const [success, setSuccess] = useState(false);

  const resetState = () => {
              setCurrentPassword("");
            setNewPassword("");
            setConfirmPassword("");
            setError("");
            setFieldErrors({ });
            setSuccess(false);
            setSubmitting(false);
  };

  const handleClose = () => {
    if (submitting) return;
            resetState();
            onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
              e.preventDefault();
            setError("");
            setFieldErrors({ });

            const errors: {
              currentPassword ?: string;
            newPassword?: string;
            confirmPassword?: string;
    } = { };

            if (!currentPassword) {
              errors.currentPassword = "Current password is required";
    }
            if (!newPassword) {
              errors.newPassword = "New password is required";
    }
            if (!confirmPassword) {
              errors.confirmPassword = "Confirm password is required";
    } else if (newPassword !== confirmPassword) {
              errors.confirmPassword = "Passwords do not match";
    }

    if (Object.keys(errors).length > 0) {
              setFieldErrors(errors);
            setError(Object.values(errors)[0] ?? "Please fill in all required fields");
            return;
    }

            const validation = passwordChangeSchema.safeParse({
              currentPassword,
              newPassword,
    });

            if (!validation.success) {
      for (const issue of validation.error.issues) {
        const field = issue.path[0] as "currentPassword" | "newPassword";
            if (field && !errors[field]) {
              errors[field] = issue.message;
        }
      }
            setFieldErrors(errors);
            setError(validation.error.issues[0]?.message ?? "Please fix the errors below");
            return;
    }

            if (user?.email && newPassword.toLowerCase() === user.email.toLowerCase()) {
              setFieldErrors({
                newPassword: "New password cannot be identical to your registered email address",
              });
            setError("New password cannot be identical to your registered email address");
            return;
    }

            setSubmitting(true);
            try {
              const res = await api<{ success?: boolean; csrfToken?: string }>("/auth/password", {
                method: "POST",
                body: JSON.stringify({
                  currentPassword,
                  newPassword,
                }),
              });
              if (res?.csrfToken) {
                setCsrfToken(res.csrfToken);
              }

            setSuccess(true);
            setCurrentPassword("");
            setNewPassword("");
            setConfirmPassword("");
    } catch (reason) {
      if (reason instanceof ApiClientError) {
        if (reason.code === "PASSWORD_INCORRECT") {
              setFieldErrors({ currentPassword: reason.message });
        } else if (reason.details && typeof reason.details === "object") {
          const details = reason.details as Record<string, string[]>;
            const apiErrors: {currentPassword ?: string; newPassword?: string } = { };
            if (details.currentPassword?.[0]) apiErrors.currentPassword = details.currentPassword[0];
            if (details.newPassword?.[0]) apiErrors.newPassword = details.newPassword[0];
            setFieldErrors(apiErrors);
        }
      }
            setError(reason instanceof Error ? reason.message : "Unable to change password");
    } finally {
              setSubmitting(false);
    }
  };

            return (
            <Dialog open={open} title="Change Password" onClose={handleClose}>
              {success ? (
                <div className="space-y-4 py-2">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-800">
                    <div className="flex items-center gap-2.5 font-bold text-sm">
                      <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
                      <span>Password Changed Successfully</span>
                    </div>
                    <p className="mt-1 text-xs text-emerald-700 leading-relaxed">
                      Your account password has been updated. For security, all active sessions have been signed out. Please sign in with your new permanent password.
                    </p>
                  </div>
                  <div className="flex justify-end pt-2">
                    <Button
                      type="button"
                      onClick={() => {
                        handleClose();
                        void logout();
                      }}
                    >
                      Sign In Again
                    </Button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-4">
                  {error && <ErrorNotice message={error} />}

                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-[#17243B]">
                      Current Password <span className="text-[#E05252]">*</span>
                    </label>
                    <Input
                      type="password"
                      name="currentPassword"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => {
                        setCurrentPassword(e.target.value);
                        if (fieldErrors.currentPassword) {
                          setFieldErrors((prev) => ({ ...prev, currentPassword: undefined }));
                        }
                      }}
                      placeholder="Enter current password"
                      className={cn("mt-1.5", fieldErrors.currentPassword && "border-[#E05252]")}
                      disabled={submitting}
                      autoFocus
                    />
                    {fieldErrors.currentPassword && (
                      <p className="mt-1 text-xs font-medium text-[#E05252]">
                        {fieldErrors.currentPassword}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-[#17243B]">
                      New Password <span className="text-[#E05252]">*</span>
                    </label>
                    <Input
                      type="password"
                      name="newPassword"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (fieldErrors.newPassword) {
                          setFieldErrors((prev) => ({ ...prev, newPassword: undefined }));
                        }
                      }}
                      placeholder="Enter new password (min. 8 characters)"
                      className={cn("mt-1.5", fieldErrors.newPassword && "border-[#E05252]")}
                      disabled={submitting}
                    />
                    {fieldErrors.newPassword && (
                      <p className="mt-1 text-xs font-medium text-[#E05252]">
                        {fieldErrors.newPassword}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-[#17243B]">
                      Confirm New Password <span className="text-[#E05252]">*</span>
                    </label>
                    <Input
                      type="password"
                      name="confirmPassword"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (fieldErrors.confirmPassword) {
                          setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                        }
                      }}
                      placeholder="Confirm new password"
                      className={cn("mt-1.5", fieldErrors.confirmPassword && "border-[#E05252]")}
                      disabled={submitting}
                    />
                    {fieldErrors.confirmPassword && (
                      <p className="mt-1 text-xs font-medium text-[#E05252]">
                        {fieldErrors.confirmPassword}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#E5EAF2]">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={handleClose}
                      disabled={submitting}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={submitting}>
                      {submitting ? "Saving…" : "Save Password"}
                    </Button>
                  </div>
                </form>
              )}
            </Dialog>
            );
}
