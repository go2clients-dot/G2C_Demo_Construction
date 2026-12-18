import { useMemo } from "react";
import {
  Building2,
  ClipboardList,
  Database,
  LogOut,
  Layers,
  SlidersHorizontal,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { cn } from "../lib/utils";
import { CompanyBrandingSection } from "../components/CompanyBrandingSection";
import { DataManagementSection } from "./AdminSettingsPage";
import { ProfilePage } from "./AdminListPages";
import { OwnerAccountsSection } from "./OwnerAccountsSection";
import { PlanManagementSection } from "./PlanManagementSection";
import { ActivityLogSection } from "./ActivityLogSection";

interface SettingsOption {
  id: "company_branding" | "profile" | "reset_data" | "owners" | "plan_features" | "activity_log";
  title: string;
  icon: LucideIcon;
  isSuperAdminOnly?: boolean;
}

const SETTINGS_OPTIONS: SettingsOption[] = [
  { id: "company_branding", title: "Company Settings", icon: Building2 },
  { id: "profile", title: "My Profile", icon: UserRound },
  { id: "plan_features", title: "Plan Management", icon: Layers, isSuperAdminOnly: true },
  { id: "owners", title: "Owners", icon: Users, isSuperAdminOnly: true },
  { id: "activity_log", title: "Activity Log", icon: ClipboardList, isSuperAdminOnly: true },
  {
    id: "reset_data",
    title: "Reset Data",
    icon: Database,
    isSuperAdminOnly: true,
  },
];

export function SettingsPage({ allowCompanySettings = false }: { allowCompanySettings?: boolean }) {
  const { user, plan, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const isSuperAdmin = user?.role?.toUpperCase() === "SUPER_ADMIN";
  const canManageCompany = (isSuperAdmin || user?.role === "OWNER" || (user?.role === "ADMIN" && user.permissions.includes("settings.manage"))) &&
    (allowCompanySettings || Boolean(plan?.valid && plan.features.includes("settings")));
  const hash = location.hash.toLowerCase();
  const activeSetting = (hash === "#plan-management" || hash === "#plan-features") ? (isSuperAdmin ? "plan_features" : "profile")
    : hash === "#activity-log" ? (isSuperAdmin ? "activity_log" : "profile")
    : isSuperAdmin && hash === "#owners" ? "owners"
    : hash === "#profile" || !canManageCompany ? "profile"
    : isSuperAdmin && (hash === "#reset-data" || hash === "#reset_data" ||
      (!hash && location.pathname.endsWith("/reset-data"))) ? "reset_data" : "company_branding";

  const availableOptions = useMemo(
    () =>
      SETTINGS_OPTIONS.filter(
        (option) => option.id === "profile" ||
          (option.id === "plan_features" || option.id === "activity_log" ? isSuperAdmin : canManageCompany && (!option.isSuperAdminOnly || isSuperAdmin)),
      ),
    [canManageCompany, isSuperAdmin],
  );

  const handleLogout = async () => {
    await logout();
  };

  const selectSetting = (id: SettingsOption["id"]) => {
    const hash = { profile: "#profile", reset_data: "#reset-data", company_branding: "#company-settings", owners: "#owners", plan_features: "#plan-management", activity_log: "#activity-log" }[id];
    navigate({ pathname: location.pathname, search: location.search, hash }, { replace: true });
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[#E5EAF2] pb-5">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-[#345CF4]/20 bg-[#345CF4]/10 text-[#345CF4]">
            <SlidersHorizontal size={20} />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#17243B] sm:text-3xl">
            Settings
          </h1>
        </div>
      </div>

      <div className="space-y-4">
        <div className="lg:hidden w-full overflow-x-auto scrollbar-none pb-1">
          <div className="flex items-center gap-2 min-w-max">
            {availableOptions.map((option) => {
              const Icon = option.icon;
              const isActive = activeSetting === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => selectSetting(option.id)}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all select-none",
                    isActive
                      ? "bg-[#345CF4] text-white shadow-xs"
                      : "bg-white border border-[#E5EAF2] text-[#69768B] hover:text-[#17243B] hover:bg-[#F5F7FB]",
                  )}
                >
                  <Icon size={15} />
                  <span>{option.title}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col lg:flex-row items-start gap-6">
          <aside className="hidden lg:flex w-64 shrink-0 flex-col rounded-2xl border border-[#E5EAF2] bg-white p-2.5 shadow-xs">
            <div className="px-3 py-2 border-b border-[#E5EAF2] mb-1.5">
              <span className="text-[10px] font-bold tracking-wider text-[#69768B] uppercase">
                Settings
              </span>
            </div>
            <nav className="space-y-1" aria-label="Settings inner navigation">
              {availableOptions.map((option) => {
                const Icon = option.icon;
                const isActive = activeSetting === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => selectSetting(option.id)}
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
                        isActive
                          ? "text-white"
                          : "text-[#69768B] group-hover:text-[#345CF4]",
                      )}
                    />
                    <span className="truncate">{option.title}</span>
                  </button>
                );
              })}
            </nav>
            <div className="mt-1.5 border-t border-[#E5EAF2] pt-1.5">
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-semibold text-[#E05252] transition-colors hover:bg-[#E05252]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E05252]"
              >
                <LogOut size={17} className="shrink-0" />
                <span>Logout</span>
              </button>
            </div>
          </aside>

          <main className="flex-1 min-w-0 w-full rounded-2xl border border-[#E5EAF2] bg-white p-5 sm:p-7 shadow-xs">
            {activeSetting === "company_branding" && canManageCompany && (
              <CompanyBrandingSection title="Company Settings" />
            )}
            {activeSetting === "profile" && <ProfilePage />}
            {activeSetting === "owners" && isSuperAdmin && canManageCompany && <OwnerAccountsSection />}
            {activeSetting === "plan_features" && isSuperAdmin && <PlanManagementSection />}
            {activeSetting === "activity_log" && isSuperAdmin && <ActivityLogSection />}
            {activeSetting === "reset_data" && canManageCompany && isSuperAdmin && (
              <DataManagementSection />
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
