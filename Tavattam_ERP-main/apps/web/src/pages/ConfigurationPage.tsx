import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams, Link } from "react-router-dom";
import { SlidersHorizontal, AlertCircle, ChevronDown } from "lucide-react";
import type { PlanFeature } from "@tavattam/shared";
import { useAuth } from "../auth";
import {
  CONFIGURATION_INNER_MODULES,
  isInnerModulePlanAllowed,
  isInnerModuleRoleAllowed,
  type InnerSidebarModuleDefinition,
} from "../config/planSidebarConfig";
import { ProjectTypesView } from "../components/configuration/ProjectTypesView";
import { MaterialsView } from "../components/configuration/MaterialsView";
import { LabourRolesView } from "../components/configuration/LabourRolesView";
import { AttendanceSettingsSection, type AttendanceSettingsView } from "../components/attendance/AttendanceSettingsSection";
import { DepartmentsPage, ExpenseTypesPage, StagesPage, VendorTypesPage } from "./AdminListPages";
import { cn } from "../lib/utils";

const attendanceSections: readonly {
  id: AttendanceSettingsView;
  label: string;
  features?: PlanFeature[];
}[] = [
  { id: "general", label: "General Settings" },
  { id: "locations", label: "Location & Geofencing" },
  { id: "tracking", label: "Live GPS Tracking", features: ["employee_attendance_automation", "employee_tracking"] },
  { id: "shifts", label: "Shift Management", features: ["employee_attendance_automation"] },
  { id: "working-hours", label: "Break Policy", features: ["employee_attendance_automation"] },
  { id: "holidays", label: "Holiday Calendar" },
  { id: "leave-policies", label: "Leave Policies" },
  { id: "punctuality", label: "Late & Early Departure Rules", features: ["employee_attendance_automation"] },
  { id: "overtime", label: "Overtime Rules", features: ["employee_attendance_automation"] },
];

export function ConfigurationPage() {
  const { user, plan, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const { tab } = useParams<{ tab?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();

  const planFeatures = useMemo(() => {
    return plan?.valid ? plan.features : [];
  }, [plan]);

  // Filter inner sidebar modules according to:
  // 1. Subscription plan eligibility
  // 2. User role and permissions
  const availableModules = useMemo(() => {
    if (authLoading || !user) return [];
    const isPlanValid = Boolean(plan?.valid);

    return CONFIGURATION_INNER_MODULES.filter((mod) => {
      const planAllowed = isInnerModulePlanAllowed(mod, planFeatures, isPlanValid, plan?.name) ||
        (mod.id === "attendance_settings" && user.role === "SUPER_ADMIN" && Boolean(plan?.developmentAttendanceMode));
      const roleAllowed = isInnerModuleRoleAllowed(mod, user);
      return planAllowed && roleAllowed;
    });
  }, [authLoading, user, plan?.valid, plan?.name, plan?.developmentAttendanceMode, planFeatures]);

  // Map path string from URL to module id
  const pathToIdMap: Record<string, string> = {
    "project-types": "project_types",
    departments: "departments",
    stages: "manage_stages",
    "expense-types": "expense_types",
    "vendor-types": "vendor_types",
    materials: "materials",
    "labour-roles": "labour_roles",
    "attendance-settings": "attendance_settings",
  };

  const idToPathMap: Record<string, string> = {
    project_types: "project-types",
    departments: "departments",
    manage_stages: "stages",
    expense_types: "expense-types",
    vendor_types: "vendor-types",
    materials: "materials",
    labour_roles: "labour-roles",
    attendance_settings: "attendance-settings",
  };

  // Determine active module id:
  // Default to "project_types" if permitted; otherwise first permitted module
  const activeModuleId = useMemo(() => {
    if (availableModules.length === 0) return null;

    if (tab && pathToIdMap[tab]) {
      const requestedId = pathToIdMap[tab];
      if (availableModules.some((m) => m.id === requestedId)) {
        return requestedId;
      }
    }

    // Default to Project Type if available
    const projectTypeModule = availableModules.find((m) => m.id === "project_types");
    if (projectTypeModule) {
      return "project_types";
    }

    // Fall back to first permitted inner module
    return availableModules[0]?.id || null;
  }, [tab, availableModules]);

  const expenseModules = availableModules.filter(module => module.id === "expense_types" || module.id === "vendor_types");
  const expenseActive = expenseModules.some(module => module.id === activeModuleId);
  const [expenseExpanded, setExpenseExpanded] = useState(false);
  useEffect(() => {
    setExpenseExpanded(expenseActive);
  }, [activeModuleId, expenseActive]);
  const navigationModules = availableModules.flatMap(module => {
    if (module === expenseModules[0]) return [{ ...module, id: "expense", label: "Expense" }];
    return module.id === "vendor_types" || module.id === "expense_types" ? [] : [module];
  });

  const attendanceActive = activeModuleId === "attendance_settings";
  const [attendanceExpanded, setAttendanceExpanded] = useState(attendanceActive);
  useEffect(() => {
    setAttendanceExpanded(attendanceActive);
  }, [activeModuleId, attendanceActive]);

  const handleSelectModule = (module: InnerSidebarModuleDefinition) => {
    if (module.id === "attendance_settings") {
      setAttendanceExpanded((expanded) => !expanded);
      return;
    }
    if (module.id === "expense") {
      setExpenseExpanded(expanded => !expanded);
      return;
    }
    const targetPath = idToPathMap[module.id] || module.path;
    navigate(`/configuration/${targetPath}`);
  };

  const canUseAutomation = planFeatures.includes("employee_attendance_automation");
  const availableAttendanceSections = attendanceSections.filter(({ id, features }) =>
    (id === "general" || canUseAutomation) &&
    (!features || features.every((feature) => planFeatures.includes(feature))),
  );
  const requestedSection = searchParams.get("section");
  const activeAttendanceSection = availableAttendanceSections.find(({ id }) => id === requestedSection)?.id ?? "general";
  const shouldRedirectAttendanceSection = attendanceActive && requestedSection !== null &&
    requestedSection !== activeAttendanceSection;

  useEffect(() => {
    if (!shouldRedirectAttendanceSection) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("section", "general");
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams, shouldRedirectAttendanceSection]);

  const submenu = (id: string) => {
    if (id === "expense") return {
      expanded: expenseExpanded,
      links: expenseModules.map(module => ({
        id: module.id, label: module.label, to: `/configuration/${module.path}`, selected: activeModuleId === module.id,
      })),
    };
    if (id === "attendance_settings") return {
      expanded: attendanceExpanded,
      links: availableAttendanceSections.map(({ id, label }) => ({
        id, label, to: `/configuration/attendance-settings?section=${id}`, selected: attendanceActive && activeAttendanceSection === id,
      })),
    };
    return undefined;
  };

  const renderSubmenu = (id: string, mobile: boolean) => {
    const menu = submenu(id);
    if (!menu) return null;
    return (
      <div id={`configuration-${id}-${mobile ? "mobile" : "desktop"}`} hidden={!menu.expanded}
        className={mobile ? "mt-1 rounded-xl border border-[#E5EAF2] bg-white p-2" : "ml-5 mt-1 space-y-1 border-l border-[#E5EAF2] pl-3 pt-0.5"}>
        <div className={mobile ? "flex flex-wrap gap-1" : "space-y-1"}>
          {menu.links.map(({ id, label, to, selected }) => (
            <Link key={id} to={to} aria-current={selected ? "page" : undefined}
              className={cn(
                "flex min-h-8 items-center rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors duration-150",
                selected ? "bg-[#345CF4]/10 font-bold text-[#345CF4]" : "text-[#69768B] hover:bg-[#F5F7FB] hover:text-[#345CF4]",
              )}>
              {label}
            </Link>
          ))}
        </div>
      </div>
    );
  };

  if (authLoading) {
    return (
      <div className="py-12 text-center text-xs text-[#69768B]">
        Loading workspace configuration…
      </div>
    );
  }

  return (
    <div className="space-y-4 lg:space-y-6">
      {/* Configuration Page Heading */}
      <div className="border-b border-[#E5EAF2] pb-3 lg:pb-5">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#345CF4]/10 text-[#345CF4] border border-[#345CF4]/20">
              <SlidersHorizontal size={20} />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#17243B] sm:text-3xl">
                Configuration
              </h1>
              <p className="mt-0.5 text-[11px] text-[#69768B] lg:hidden">Manage workspace settings and master data</p>
            </div>
          </div>
      </div>

      {availableModules.length === 0 ? (
        <div className="mx-auto max-w-md rounded-2xl border border-[#E5EAF2] bg-white p-8 text-center shadow-xs">
          <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-full bg-amber-50 text-amber-600">
            <AlertCircle size={24} />
          </div>
          <h2 className="text-base font-bold text-[#17243B]">No Configuration Modules Accessible</h2>
          <p className="mt-1.5 text-xs text-[#69768B]">
            Your user account role or subscription plan does not currently have permissions to manage master configuration items.
          </p>
          <Link
            to="/projects"
            className="mt-5 inline-flex items-center justify-center rounded-xl bg-[#345CF4] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2347D6] transition-colors"
          >
            Back to Projects
          </Link>
        </div>
      ) : (
        <div className="space-y-3 lg:space-y-4">
          {/* Mobile & Tablet Compact Navigation (< lg) */}
          {/* Compact horizontal scrollbar prevents 2 full-width sidebars or horizontal overflow */}
          <nav className="lg:hidden w-full" aria-label="Configuration inner navigation">
            <div className="overflow-x-auto scrollbar-none pb-1">
              <div className="flex min-w-max items-center gap-1.5">
                {navigationModules.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeModuleId === item.id || (item.id === "expense" && expenseActive);
                  const menu = submenu(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectModule(item)}
                      aria-expanded={menu?.expanded}
                      aria-controls={menu ? `configuration-${item.id}-mobile` : undefined}
                      className={cn(
                        "inline-flex min-h-9 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-all select-none",
                        isActive
                          ? "border-[#345CF4]/20 bg-[#345CF4]/10 text-[#345CF4] shadow-xs"
                          : "border-[#E5EAF2] bg-white text-[#69768B] hover:text-[#17243B] hover:bg-[#F5F7FB]",
                      )}
                    >
                      <Icon size={15} />
                      <span>{item.label}</span>
                      {menu && (
                        <ChevronDown
                          size={14}
                          aria-hidden="true"
                          className={cn("transition-transform duration-200", menu.expanded && "rotate-180")}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
            {navigationModules.map(({ id }) => <div key={id}>{renderSubmenu(id, true)}</div>)}
          </nav>

          {/* Desktop Two-Column Layout (Inner Sidebar + Right Content Area) */}
          <div className="flex flex-col lg:flex-row items-start gap-6">
            {/* Dedicated Inner Sidebar (Desktop lg+) */}
            <aside className="hidden lg:flex w-64 shrink-0 flex-col rounded-2xl border border-[#E5EAF2] bg-white p-2.5 shadow-xs">
              <div className="px-3 py-2 border-b border-[#E5EAF2] mb-1.5">
                <span className="text-[10px] font-bold tracking-wider text-[#69768B] uppercase">
                  Configuration Masters
                </span>
              </div>

              <nav className="space-y-1" aria-label="Configuration inner navigation">
                {navigationModules.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeModuleId === item.id || (item.id === "expense" && expenseActive);
                  const menu = submenu(item.id);

                  return (
                    <div key={item.id}>
                      <button
                        type="button"
                        onClick={() => handleSelectModule(item)}
                        aria-expanded={menu?.expanded}
                        aria-controls={menu ? `configuration-${item.id}-desktop` : undefined}
                        className={cn(
                          "group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-semibold transition-all duration-150 select-none",
                          isActive
                            ? "bg-[#345CF4] text-white shadow-xs"
                            : "text-[#17243B] hover:bg-[#F5F7FB] hover:text-[#345CF4]",
                        )}
                      >
                        <Icon
                          size={17}
                          className={cn(
                            "shrink-0 transition-transform duration-150",
                            isActive ? "text-white" : "text-[#69768B] group-hover:text-[#345CF4]",
                          )}
                        />
                        <span className="truncate">{item.label}</span>
                        {menu && (
                          <ChevronDown
                            size={14}
                            aria-hidden="true"
                            className={cn("ml-auto shrink-0 transition-transform duration-200", menu.expanded && "rotate-180")}
                          />
                        )}
                      </button>
                      {renderSubmenu(item.id, false)}
                    </div>
                  );
                })}
              </nav>
            </aside>

            {/* Content Area on the right */}
            <main className="min-w-0 w-full flex-1 rounded-2xl border border-[#E5EAF2] bg-white p-3 shadow-xs sm:p-4 lg:p-7">
              {activeModuleId === "project_types" && <ProjectTypesView />}
              {activeModuleId === "departments" && <DepartmentsPage embedded={true} />}
              {activeModuleId === "manage_stages" && <StagesPage embedded={true} />}
              {activeModuleId === "expense_types" && <ExpenseTypesPage embedded={true} />}
              {activeModuleId === "vendor_types" && <VendorTypesPage />}
              {activeModuleId === "materials" && <MaterialsView />}
              {activeModuleId === "labour_roles" && <LabourRolesView />}
              {attendanceActive && (
                <AttendanceSettingsSection section={activeAttendanceSection} />
              )}
            </main>
          </div>
        </div>
      )}
    </div>
  );
}
