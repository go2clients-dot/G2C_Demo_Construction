import { getDefaultModulesForPlanAndRole, getEmployeeAccessGroups, getDefaultModulesForRole, hasWorkspaceModule, isWorkspaceModule, type PlanInfo } from "@tavattam/shared";
import { cn } from "../lib/utils";
import { selectionPillClassName } from "./ui";

export function getEditableEmployeeAccess(plan: PlanInfo | null | undefined, role: string, selected: readonly string[]) {
  const hasFullPayroll = role === "ADMIN" || role === "SUPER_ADMIN" || role === "OWNER" || selected.includes("payroll_management");
  return getEmployeeAccessGroups(plan, role).flatMap(({ options }) => options)
    .filter(({ feature }) => feature !== "payroll_management" || !hasFullPayroll);
}

export function getEmployeeAccessDefaults(plan: PlanInfo | null | undefined, role: string, selected: readonly string[] = []) {
  const editable = getEditableEmployeeAccess(plan, role, selected);
  if (role === "ADMIN") return editable;
  const defaults = getDefaultModulesForPlanAndRole(role, plan?.name);
  const modules = getDefaultModulesForRole(role);
  return editable.filter(({ id }) => {
    if (defaults.includes(id)) return true;
    // Compatibility fallbacks for old accounts do not establish defaults for independent grants.
    if (id === "tools" || id === "approvals") return false;
    if (id === "attendance_workspace") return modules.includes("employee_attendance");
    return isWorkspaceModule(id) && hasWorkspaceModule({ role, modules }, id);
  });
}

export function EmployeeModuleAccess({
  plan, role, selected, disabled, existingFullPayroll, canRevokeFullPayroll, onChange,
}: {
  plan: PlanInfo | null | undefined;
  role: string;
  selected: string[];
  disabled: boolean;
  existingFullPayroll: boolean;
  canRevokeFullPayroll: boolean;
  onChange: (selected: string[]) => void;
}) {
  const groups = getEmployeeAccessGroups(plan, role);
  const roleHasPayroll = role === "ADMIN" || role === "SUPER_ADMIN" || role === "OWNER";
  const fullPayroll = selected.includes("payroll_management");
  const showFullPayroll = existingFullPayroll && Boolean(plan?.valid && plan.features.includes("payroll_management"));
  const eligible = getEditableEmployeeAccess(plan, role, selected).filter(({ id }) => id !== "financial_reports");
  const editableIds = new Set<string>(eligible.map(({ id }) => id));
  const actionClassName = "text-xs font-semibold text-blue-700 hover:underline disabled:opacity-50";

  function toggle(id: string) {
    onChange(selected.includes(id) ? selected.filter((key) => key !== id) : [...selected, id]);
  }

  function resetDefaults() {
    const reset = getEmployeeAccessDefaults(plan, role, selected).filter(({ id }) => editableIds.has(id));
    const sensitive = reset.filter(({ id, sensitive }) => sensitive && !selected.includes(id));
    if (sensitive.length && !window.confirm(`Restore these default grants? ${sensitive.map(({ label }) => label).join(", ")}`)) return;
    onChange([...selected.filter((id) => !editableIds.has(id)), ...reset.map(({ id }) => id)]);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-2">
        <h3 className="shrink-0 text-sm font-semibold text-slate-900">Module Access</h3>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
          <button type="button" className={actionClassName} disabled={disabled || !selected.some((id) => editableIds.has(id))}
            onClick={() => onChange(selected.filter((id) => !editableIds.has(id)))}>Clear All</button>
          <button type="button" className={actionClassName} disabled={disabled || !eligible.length} onClick={resetDefaults}>Reset Defaults</button>
        </div>
      </div>
      {groups.map(({ label, options }) => (
        <fieldset key={label} className="min-w-0">
          <legend className="mb-2.5 text-xs font-semibold text-slate-700">{label}</legend>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
            {label === "Employee Management" && options.some(({ feature }) => feature === "payroll_management") &&
              <span className="order-1 mt-2 basis-full text-xs font-semibold text-slate-700">Payroll</span>}
            {options.map(({ id, label, feature }) => {
              if (id === "financial_reports") return null;
              const inherited = feature === "payroll_management" && (roleHasPayroll || fullPayroll);
              return (
                <button key={id} type="button" aria-pressed={inherited || selected.includes(id)} disabled={disabled || inherited}
                  title={inherited ? "Included in existing payroll access" : id === "payroll_view" ? "Payroll actions also include viewing access" : undefined}
                  className={cn(selectionPillClassName, "min-h-8 px-3 py-1 disabled:cursor-not-allowed",
                    feature === "payroll_management" && "order-2")}
                  onClick={() => toggle(id)}>{label}</button>
              );
            })}
            {label === "Employee Management" && showFullPayroll && (
              <button type="button" className={`${actionClassName} order-2`} disabled={disabled || !canRevokeFullPayroll}
                onClick={() => toggle("payroll_management")}>
                {fullPayroll ? (canRevokeFullPayroll ? "Revoke existing full payroll grant" : "Existing full payroll grant") : "Undo payroll grant removal"}
              </button>
            )}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
