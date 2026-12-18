import { useState } from "react";
import { Calendar, FileText, Palmtree, RefreshCw } from "lucide-react";
import { useAuth } from "../../auth";
import { cn } from "../../lib/utils";
import { Button, Card } from "../ui";
import { HolidayCalendarSection } from "./HolidayCalendarSection";
import { LeavePolicyGroupsSection } from "./LeavePolicyGroupsSection";

export function LeaveSettingsSection({ section }: { section?: "leave-policies" | "holidays" }) {
  const { user } = useAuth();
  const isAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER";
  const canManage = user?.role === "SUPER_ADMIN" || Boolean(user?.permissions?.includes("settings.manage"));
  const [tab, setTab] = useState<"leave-policies" | "holidays">("leave-policies");
  const [policyRefresh, setPolicyRefresh] = useState(0);

  if (!isAdmin) {
    return (
      <div className="p-6 text-center text-sm text-stone-500">
        You do not have administrative privileges to manage leave settings.
      </div>
    );
  }

  if (section === "holidays") return <HolidayCalendarSection canManage={canManage} />;

  const activeTab = section ?? tab;
  const tabClass = (value: typeof tab) => cn(
    "flex items-center gap-2 border-b-2 pb-2.5 text-xs font-bold uppercase tracking-wider transition-colors",
    activeTab === value ? "border-blue-600 text-blue-600" : "border-transparent text-stone-500 hover:text-stone-700",
  );

  return (
    <Card className="border border-stone-200 bg-white p-6 shadow-sm">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-amber-100 bg-amber-50 text-amber-600">
            <Palmtree className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-stone-900">{section ? "Leave Policies" : "Leave Policies & Holiday Calendar"}</h2>
            <p className="text-xs text-stone-500">{section
              ? "Manage leave policies and employee assignments."
              : "Manage leave policies, employee assignments, and holidays."}</p>
          </div>
        </div>
        {activeTab === "leave-policies" && (
          <Button variant="secondary" className="h-8 px-3 text-xs" onClick={() => setPolicyRefresh((current) => current + 1)}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Refresh
          </Button>
        )}
      </div>

      {!section && (
        <div className="mb-5 flex flex-wrap gap-4 border-b border-stone-200">
          <button type="button" className={tabClass("leave-policies")} onClick={() => setTab("leave-policies")}>
            <FileText className="h-3.5 w-3.5" /> Leave Policies
          </button>
          <button type="button" className={tabClass("holidays")} onClick={() => setTab("holidays")}>
            <Calendar className="h-3.5 w-3.5" /> Holiday Calendar
          </button>
        </div>
      )}

      {activeTab === "leave-policies"
        ? <LeavePolicyGroupsSection canManage={canManage} refresh={policyRefresh} />
        : <HolidayCalendarSection canManage={canManage} />}
    </Card>
  );
}
