import { describe, expect, it } from "vitest";
import type { PlanFeature, PlanType, ErpModuleId, UserRole } from "@tavattam/shared";

const MOCK_PLAN_FEATURES: Record<PlanType, readonly PlanFeature[]> = {
  BASIC: ["dashboard", "projects", "profile"],
  STANDARD: ["dashboard", "projects", "labour_management", "profile"],
  BUSINESS: ["dashboard", "projects", "labour_management", "payroll_management", "settings", "profile"],
};

interface NavItem {
  id: string;
  label: string;
  to: string;
  moduleId?: ErpModuleId;
  featureId?: PlanFeature;
  permission?: string;
  adminOnly?: boolean;
  superAdminOnly?: boolean;
  children?: { label: string; to: string; superAdminOnly?: boolean; featureId?: PlanFeature }[];
}

function filterNavItems({
  items,
  plan,
  loading,
  userRole,
  userModules,
  userPermissions,
}: {
  items: NavItem[];
  plan: { name: PlanType | null; features: readonly PlanFeature[]; valid: boolean } | null;
  loading: boolean;
  userRole: UserRole;
  userModules: ErpModuleId[];
  userPermissions: string[];
}): NavItem[] {
  const planFeatures = plan?.valid ? plan.features : [];

  const isPlanFeatureAllowed = (featureId?: PlanFeature, moduleId?: ErpModuleId) => {
    if (loading || !plan?.valid) return false;
    const fid = featureId || (moduleId as PlanFeature);
    if (!fid) return true;
    return planFeatures.includes(fid);
  };

  return items
    .filter(
      (item) =>
        (!item.moduleId ||
          userRole === "SUPER_ADMIN" ||
          userModules.includes(item.moduleId)) &&
        (!("superAdminOnly" in item) ||
          !item.superAdminOnly ||
          userRole === "SUPER_ADMIN") &&
        (!("permission" in item) ||
          !item.permission ||
          userPermissions.includes(item.permission)) &&
        (!("adminOnly" in item) ||
          !item.adminOnly ||
          userRole === "SUPER_ADMIN" ||
          userRole === "ADMIN" ||
          (item.moduleId && userModules.includes(item.moduleId))) &&
        isPlanFeatureAllowed(item.featureId, item.moduleId),
    )
    .map((item) => {
      if (!item.children) return item;
      return {
        ...item,
        children: item.children.filter(
          (child) =>
            (!child.superAdminOnly || userRole === "SUPER_ADMIN") &&
            (!child.featureId || isPlanFeatureAllowed(child.featureId)),
        ),
      };
    })
    .filter((item) => {
      if (item.children !== undefined && item.children.length === 0) {
        return false;
      }
      return true;
    });
}

const sampleNavItems: NavItem[] = [
  { id: "dashboard", label: "Dashboard", to: "/", featureId: "dashboard", moduleId: "dashboard" },
  { id: "projects", label: "Projects", to: "/projects", featureId: "projects", moduleId: "projects", permission: "projects.read" },
  { id: "labour_management", label: "Labour Management", to: "/labours", featureId: "labour_management", moduleId: "labour_management" },
  { id: "payroll_management", label: "Payroll", to: "/payroll", featureId: "payroll_management", moduleId: "payroll_management", adminOnly: true },
  { id: "settings", label: "Settings", to: "/settings", featureId: "settings", adminOnly: true },
  { id: "profile", label: "My Profile", to: "/profile", featureId: "profile" },
  {
    id: "parent_group",
    label: "Parent Group",
    to: "/group",
    featureId: "payroll_management",
    children: [
      { label: "Child 1", to: "/child-1", featureId: "payroll_management" },
    ],
  },
];

describe("Frontend Sidebar Feature Filtering — Verification", () => {
  it("Hides restricted features on BASIC plan", () => {
    const filtered = filterNavItems({
      items: sampleNavItems,
      plan: { name: "BASIC", features: MOCK_PLAN_FEATURES.BASIC, valid: true },
      loading: false,
      userRole: "SUPER_ADMIN",
      userModules: ["dashboard", "projects", "labour_management", "payroll_management"],
      userPermissions: ["projects.read"],
    });

    const ids = filtered.map((i) => i.id);
    expect(ids).toContain("dashboard");
    expect(ids).toContain("projects");
    expect(ids).toContain("profile");
    // Payroll and Settings are NOT in BASIC
    expect(ids).not.toContain("payroll_management");
    expect(ids).not.toContain("settings");
    expect(ids).not.toContain("parent_group");
  });

  it("Shows standard features and hides business-only features on STANDARD plan", () => {
    const filtered = filterNavItems({
      items: sampleNavItems,
      plan: { name: "STANDARD", features: MOCK_PLAN_FEATURES.STANDARD, valid: true },
      loading: false,
      userRole: "SUPER_ADMIN",
      userModules: ["dashboard", "projects", "labour_management", "payroll_management"],
      userPermissions: ["projects.read"],
    });

    const ids = filtered.map((i) => i.id);
    expect(ids).toContain("dashboard");
    expect(ids).toContain("projects");
    expect(ids).toContain("labour_management");
    // Payroll is BUSINESS only
    expect(ids).not.toContain("payroll_management");
    expect(ids).not.toContain("parent_group");
  });

  it("Shows all permitted features on BUSINESS plan", () => {
    const filtered = filterNavItems({
      items: sampleNavItems,
      plan: { name: "BUSINESS", features: MOCK_PLAN_FEATURES.BUSINESS, valid: true },
      loading: false,
      userRole: "SUPER_ADMIN",
      userModules: ["dashboard", "projects", "labour_management", "payroll_management"],
      userPermissions: ["projects.read"],
    });

    const ids = filtered.map((i) => i.id);
    expect(ids).toContain("dashboard");
    expect(ids).toContain("projects");
    expect(ids).toContain("labour_management");
    expect(ids).toContain("payroll_management");
    expect(ids).toContain("settings");
    expect(ids).toContain("parent_group");
  });

  it("Enforces existing role permissions alongside plan permissions (AND condition)", () => {
    const filtered = filterNavItems({
      items: sampleNavItems,
      plan: { name: "BUSINESS", features: MOCK_PLAN_FEATURES.BUSINESS, valid: true },
      loading: false,
      userRole: "EMPLOYEE",
      userModules: ["dashboard", "projects"], // Does NOT have payroll or settings
      userPermissions: ["projects.read"],
    });

    const ids = filtered.map((i) => i.id);
    expect(ids).toContain("dashboard");
    expect(ids).toContain("projects");
    // Even though plan is BUSINESS, employee without adminOnly role cannot see payroll or settings
    expect(ids).not.toContain("payroll_management");
    expect(ids).not.toContain("settings");
  });

  it("Hides all restricted items when plan is invalid or loading", () => {
    const invalidPlanFiltered = filterNavItems({
      items: sampleNavItems,
      plan: { name: null, features: [], valid: false },
      loading: false,
      userRole: "SUPER_ADMIN",
      userModules: ["dashboard", "projects"],
      userPermissions: ["projects.read"],
    });
    expect(invalidPlanFiltered).toHaveLength(0);

    const loadingFiltered = filterNavItems({
      items: sampleNavItems,
      plan: { name: "BUSINESS", features: MOCK_PLAN_FEATURES.BUSINESS, valid: true },
      loading: true,
      userRole: "SUPER_ADMIN",
      userModules: ["dashboard", "projects"],
      userPermissions: ["projects.read"],
    });
    expect(loadingFiltered).toHaveLength(0);
  });
});
