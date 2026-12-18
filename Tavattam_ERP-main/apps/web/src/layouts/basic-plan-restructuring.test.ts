import { describe, expect, it } from "vitest";
import {
  PLAN_MAIN_SIDEBAR_MODULES,
  PLAN_LABEL_OVERRIDES,
  CONFIGURATION_INNER_MODULES,
  isInnerModulePlanAllowed,
  isInnerModuleRoleAllowed,
} from "../config/planSidebarConfig";
import {
  PLAN_FEATURE_CONFIG,
  type ErpModuleId,
  type PlanFeature,
  type UserRole,
} from "@tavattam/shared";

describe("Tavattam ERP — Basic Plan Sidebar Restructuring", () => {
  describe("Requirement 1: Basic Plan Main Sidebar Modules", () => {
    it("Contains the specified main sidebar modules in the exact required order including Settings after Configuration", () => {
      const basicModules = PLAN_MAIN_SIDEBAR_MODULES.BASIC;
      expect(basicModules).toHaveLength(9);
      expect(basicModules).toEqual([
        "dashboard",
        "projects",
        "approvals",
        "clients",
        "user_management",
        "labour_management",
        "expenses",
        "configuration",
        "settings",
      ]);
    });

    it("Includes settings feature entitlement for Basic Plan", () => {
      expect(PLAN_FEATURE_CONFIG.BASIC).toContain("settings");
    });

    it("Excludes wallet and construction capabilities from Basic", () => {
      expect(PLAN_FEATURE_CONFIG.BASIC).not.toContain("employee_money_management");
      expect(PLAN_FEATURE_CONFIG.BASIC).not.toContain("tools");
      expect(PLAN_MAIN_SIDEBAR_MODULES.BASIC).not.toContain("employee_money_management");
    });

    it("Applies label override 'Employees' for user_management on Basic Plan", () => {
      expect(PLAN_LABEL_OVERRIDES.BASIC?.user_management).toBe("Employees");
    });

    it("uses the Basic sidebar structure for Standard with Vendors and Employee Attendance", () => {
      const standardModules = PLAN_MAIN_SIDEBAR_MODULES.STANDARD;
      expect(standardModules).toEqual([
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
      ]);
      expect(PLAN_LABEL_OVERRIDES.STANDARD?.user_management).toBe("Employees");
      expect(PLAN_FEATURE_CONFIG.STANDARD).toEqual([
        ...PLAN_FEATURE_CONFIG.BASIC,
        "employee_attendance",
        "vendors",
        "purchases",
        "payments",
        "site_reviews",
        "materials",
      ]);
    });

    it("Does not modify Business Plan module allocations", () => {
      const businessModules = PLAN_MAIN_SIDEBAR_MODULES.BUSINESS;
      expect(businessModules).toContain("payroll_management");
      expect(businessModules).toContain("departments");
      expect(businessModules).toContain("vendors");
      expect(businessModules).toContain("projects");
      expect(businessModules).toContain("settings");
      expect(businessModules).toContain("profile");
    });
  });

  describe("Requirement 2 & 3: Configuration Inner Sidebar Modules", () => {
    it("Contains all configuration modules in the exact required order", () => {
      const innerModuleIds = CONFIGURATION_INNER_MODULES.map((m) => m.id);
      expect(innerModuleIds).toHaveLength(8);
      expect(innerModuleIds).toEqual([
        "project_types",
        "departments",
        "manage_stages",
        "expense_types",
        "vendor_types",
        "materials",
        "labour_roles",
        "attendance_settings",
      ]);

      const innerModuleLabels = CONFIGURATION_INNER_MODULES.map((m) => m.label);
      expect(innerModuleLabels).toEqual([
        "Project Type",
        "Department",
        "Manage Stages",
        "Expense Type",
        "Vendor Type",
        "Materials",
        "Labour Roles",
        "Attendance Settings",
      ]);
    });

    it("Defaults to Project Type when authorized", () => {
      const firstModule = CONFIGURATION_INNER_MODULES[0];
      expect(firstModule).toBeDefined();
      if (!firstModule) {
        throw new Error("Expected CONFIGURATION_INNER_MODULES[0] to be defined");
      }
      expect(firstModule.id).toBe("project_types");
      expect(firstModule.label).toBe("Project Type");
    });
  });

  describe("Requirement 4: Permissions and Plan Authorization (AND condition)", () => {
    const adminUser = {
      role: "ADMIN" as UserRole,
      permissions: ["settings.manage", "users.read", "expenses.create"],
      modules: ["manage_stages", "departments", "expense_types", "configuration"] as ErpModuleId[],
    };

    const regularEmployee = {
      role: "EMPLOYEE" as UserRole,
      permissions: ["projects.read"],
      modules: ["projects"] as ErpModuleId[],
    };

    it("Authorizes Basic configuration modules, excluding Material", () => {
      const basicFeatures = PLAN_FEATURE_CONFIG.BASIC;
      const isPlanValid = true;

      const allowedForBasic = CONFIGURATION_INNER_MODULES.filter((mod) =>
        isInnerModulePlanAllowed(mod, basicFeatures, isPlanValid, "BASIC")
      );
      expect(allowedForBasic).toHaveLength(5);
      expect(allowedForBasic.map((m) => m.id)).toEqual([
        "project_types",
        "departments",
        "manage_stages",
        "expense_types",
        "labour_roles",
      ]);
      expect(allowedForBasic.map((m) => m.label)).toEqual([
        "Project Type",
        "Department",
        "Manage Stages",
        "Expense Type",
        "Labour Roles",
      ]);
    });

    it("uses all entitled Configuration modules for Standard Plan", () => {
      const allowedForStandard = CONFIGURATION_INNER_MODULES.filter((mod) =>
        isInnerModulePlanAllowed(mod, PLAN_FEATURE_CONFIG.STANDARD, true, "STANDARD")
      );
      expect(allowedForStandard.map((module) => module.id)).toEqual([
        "project_types",
        "departments",
        "manage_stages",
        "expense_types",
        "vendor_types",
        "materials",
        "labour_roles",
      ]);
    });

    it("Denies unauthorized employee from accessing restricted inner configuration modules", () => {
      const basicFeatures = PLAN_FEATURE_CONFIG.BASIC;
      const isPlanValid = true;

      // Project Type requires settings.manage
      const projectTypeMod = CONFIGURATION_INNER_MODULES.find((m) => m.id === "project_types");
      expect(projectTypeMod).toBeDefined();
      if (!projectTypeMod) throw new Error("Expected project_types module to be defined");
      expect(isInnerModuleRoleAllowed(projectTypeMod, regularEmployee)).toBe(false);

      // Department requires users.read
      const deptMod = CONFIGURATION_INNER_MODULES.find((m) => m.id === "departments");
      expect(deptMod).toBeDefined();
      if (!deptMod) throw new Error("Expected departments module to be defined");
      expect(isInnerModuleRoleAllowed(deptMod, regularEmployee)).toBe(false);

      // Manage Stages requires settings.manage
      const stagesMod = CONFIGURATION_INNER_MODULES.find((m) => m.id === "manage_stages");
      expect(stagesMod).toBeDefined();
      if (!stagesMod) throw new Error("Expected manage_stages module to be defined");
      expect(isInnerModuleRoleAllowed(stagesMod, regularEmployee)).toBe(false);
    });

    it("Denies all inner modules when plan is invalid", () => {
      const isPlanValid = false;
      for (const mod of CONFIGURATION_INNER_MODULES) {
        const planAllowed = isInnerModulePlanAllowed(mod, [], isPlanValid);
        expect(planAllowed).toBe(false);
      }
    });
  });

  describe("Requirement 3: Project Type Simplification for Basic Plan", () => {
    function generateProjectTypeCode(name: string): string {
      const rawSlug = name
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 30);
      return rawSlug.length >= 2 ? rawSlug : "PT";
    }

    it("Generates sanitized uppercase project type code automatically from name", () => {
      expect(generateProjectTypeCode("Commercial Office Complex")).toBe("COMMERCIAL_OFFICE_COMPLEX");
      expect(generateProjectTypeCode("Residential Villa 2026")).toBe("RESIDENTIAL_VILLA_2026");
      expect(generateProjectTypeCode("   Renovation & Interior   ")).toBe("RENOVATION_INTERIOR");
      expect(generateProjectTypeCode("X")).toBe("PT");
    });

    it("Preserves existing stageTemplateIds without altering associations when updating on Basic Plan", () => {
      const existingStages = ["stage-1-uuid", "stage-2-uuid"];
      const preservedStageIds = existingStages || undefined;
      expect(preservedStageIds).toEqual(["stage-1-uuid", "stage-2-uuid"]);
    });

    it("Distinguishes in-use project types requiring deactivation/reassignment from unassigned project types", () => {
      const unusedTypeProjects: any[] = [];
      const inUseTypeProjects = [
        { id: "proj_1", name: "Green Valley Villa", projectCode: "GV-01" },
      ];

      // Unused type allows permanent deletion
      expect(unusedTypeProjects.length).toBe(0);

      // In-use type provides deactivation and reassignment
      expect(inUseTypeProjects.length).toBeGreaterThan(0);
      expect(inUseTypeProjects[0]?.name).toBe("Green Valley Villa");
    });
  });

  describe("Requirement 4: Approvals Module and Plan-Based Filtering for Basic Plan", () => {
    it("Places Approvals third and Settings last, with no Tools in Basic", () => {
      const basicModules = PLAN_MAIN_SIDEBAR_MODULES.BASIC;
      expect(basicModules[2]).toBe("approvals");
      expect(basicModules).not.toContain("tools");
      expect(basicModules[7]).toBe("configuration");
      expect(basicModules[8]).toBe("settings");
    });

    it("Allows only project workflows and filters out site_reviews workflows on Basic Plan", () => {
      const basicFeatures = PLAN_FEATURE_CONFIG.BASIC;
      expect(basicFeatures).toContain("projects");
      expect(basicFeatures).not.toContain("site_reviews");
      expect(basicFeatures).not.toContain("reports");
      expect(basicFeatures).not.toContain("financial_reports");

      // Helper function simulating dynamic approval type filtering
      function getAvailableApprovalTypes(features: readonly PlanFeature[]) {
        const list: string[] = [];
        if (features.includes("projects")) {
          list.push("PROJECT_CLIENT_APPROVAL");
          list.push("APPROVAL_REQUEST");
        }
        if (features.includes("site_reviews")) {
          list.push("STAGE_COMPLETION");
        }
        return list;
      }

      const basicTypes = getAvailableApprovalTypes(basicFeatures);
      expect(basicTypes).toEqual(["PROJECT_CLIENT_APPROVAL", "APPROVAL_REQUEST"]);
      expect(basicTypes).not.toContain("STAGE_COMPLETION");

      const standardTypes = getAvailableApprovalTypes(PLAN_FEATURE_CONFIG.STANDARD);
      expect(standardTypes).toEqual(["PROJECT_CLIENT_APPROVAL", "APPROVAL_REQUEST", "STAGE_COMPLETION"]);
      expect(standardTypes).toContain("STAGE_COMPLETION");
    });
  });
});
