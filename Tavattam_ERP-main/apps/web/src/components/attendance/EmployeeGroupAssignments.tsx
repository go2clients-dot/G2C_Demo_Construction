import { useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { ModernSelect } from "../../pages/NewProjectPage";
import { Button, Card, ErrorNotice } from "../ui";
import { EmployeeSelectionLinks } from "../EmployeeSelectionLinks";

export interface GroupEmployee {
  id: string;
  fullName: string;
  department?: string | null;
  departmentId?: string | null;
  groupId: string | null;
}

export function RoundCheckbox({ checked, disabled, onChange }: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <span className="relative grid size-4 shrink-0 place-items-center">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)}
        className="peer size-4 cursor-pointer appearance-none rounded-full border border-slate-400 bg-white checked:border-blue-600 checked:bg-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:border-slate-300 disabled:bg-slate-100 forced-colors:appearance-auto" />
      <Check size={12} aria-hidden="true" className="pointer-events-none absolute text-white opacity-0 peer-checked:opacity-100 forced-colors:hidden" />
    </span>
  );
}

export function IconAction({ label, onClick, disabled, children }: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <span title={label} className="inline-flex">
      <Button type="button" variant="ghost" aria-label={label} disabled={disabled} onClick={onClick} className="size-8 p-0 text-slate-600">
        {children}
      </Button>
    </span>
  );
}

function departmentKey(employee: GroupEmployee) {
  return employee.departmentId ? `id:${employee.departmentId}` : employee.department ? `name:${employee.department}` : "none";
}

export function EmployeeGroupAssignments({ data, canManage, reload, route, title, emptyMessage, savedMessage, replaceAssignments = false }: {
  data: { employees: GroupEmployee[]; groups: { id: string; name: string; employeeCount: number }[] };
  canManage: boolean;
  reload: () => Promise<void>;
  route: string;
  title: string;
  emptyMessage: string;
  savedMessage: string;
  replaceAssignments?: boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [department, setDepartment] = useState("");
  const [selections, setSelections] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const departments = new Map(data.employees.map((employee) => [departmentKey(employee), employee.department || "No department"]));
  const departmentOptions = [
    { value: "", label: "All departments" },
    ...[...departments].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const selectedDepartment = departments.has(department) ? department : "";
  const visible = data.employees.filter((employee) => !selectedDepartment || departmentKey(employee) === selectedDepartment);
  const eligible = visible.filter(({ groupId }) => replaceAssignments || !groupId || groupId === expanded);
  const groupNames = new Map(data.groups.map((group) => [group.id, group.name]));
  const employeeIds = eligible.filter(({ id, groupId }) => groupId !== expanded && selections[id] === true).map(({ id }) => id);
  const unassignEmployeeIds = visible.filter(({ id, groupId }) => groupId === expanded && selections[id] === false).map(({ id }) => id);

  async function save(groupId: string) {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await api(`${route}/${groupId}/assign`, { method: "POST", body: JSON.stringify({ employeeIds, unassignEmployeeIds }) });
      setSelections((current) => {
        const next = { ...current };
        for (const id of [...employeeIds, ...unassignEmployeeIds]) delete next[id];
        return next;
      });
      setMessage(savedMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save employee assignments.");
    } finally {
      await reload();
      setSaving(false);
    }
  }

  return (
    <Card className="space-y-3 border border-stone-200 bg-white p-4 sm:p-6">
      <h3 className="text-base font-bold text-slate-900">{title}</h3>
      {error && <ErrorNotice message={error} />}
      {message && <p role="status" className="text-sm text-emerald-700">{message}</p>}
      {!data.groups.length && <p className="text-sm text-slate-600">{emptyMessage}</p>}
      {data.groups.map((group) => {
        const open = expanded === group.id;
        const panelId = `holiday-assignments-${group.id}`;
        return (
          <div key={group.id} className="rounded-xl border border-slate-200">
            <h4>
              <button id={panelId + "-trigger"} type="button" aria-expanded={open} aria-controls={panelId} disabled={saving}
                className="flex w-full items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-left hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-500"
                onClick={() => {
                  setExpanded(open ? null : group.id);
                  setDepartment("");
                  setSelections({});
                  setError("");
                  setMessage("");
                }}>
                <ChevronDown aria-hidden="true" className={cn("size-4 text-slate-500", open && "rotate-180")} />
                <span className="min-w-0 flex-1 text-sm font-semibold text-slate-900">{group.name}</span>
                <span className="text-xs text-slate-600">{group.employeeCount} assigned</span>
              </button>
            </h4>
            <div id={panelId} role="region" aria-labelledby={panelId + "-trigger"} hidden={!open}>
              {open && (
                <div className="space-y-3 border-t border-slate-200 p-3">
                  <div className="max-w-xs">
                    <label htmlFor={panelId + "-department"} className="label">Department</label>
                    <ModernSelect id={panelId + "-department"} value={selectedDepartment} options={departmentOptions}
                      placeholder="All departments" disabled={saving} onChange={setDepartment} />
                  </div>
                  <EmployeeSelectionLinks disabled={!canManage || saving || !eligible.length}
                    onChange={(selected) => setSelections((current) => ({
                      ...current, ...Object.fromEntries(eligible.map(({ id }) => [id, selected])),
                    }))} />
                  <div className="max-h-72 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200">
                    {!visible.length && <p className="p-3 text-sm text-slate-600">No employees in this department.</p>}
                    {visible.map((employee) => {
                      const assigned = employee.groupId === group.id;
                      const otherGroup = Boolean(employee.groupId && !assigned);
                      const conflict = otherGroup && !replaceAssignments;
                      return (
                        <label key={employee.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                          <RoundCheckbox checked={!conflict && (selections[employee.id] ?? assigned)}
                            disabled={!canManage || saving || conflict}
                            onChange={(checked) => setSelections((current) => ({ ...current, [employee.id]: checked }))} />
                          <span className={cn("min-w-0 flex-1 break-words font-medium", conflict ? "text-slate-500" : "text-slate-900")}>{employee.fullName}</span>
                          {otherGroup && <span className="max-w-[45%] shrink-0 break-words text-right text-xs text-slate-600">
                            Assigned to {groupNames.get(employee.groupId!) ?? "another group"}
                          </span>}
                        </label>
                      );
                    })}
                  </div>
                  <div className="flex justify-end">
                    <Button type="button" disabled={!canManage || saving || (!employeeIds.length && !unassignEmployeeIds.length)}
                      onClick={() => void save(group.id)}>{saving ? "Saving…" : "Save Assignments"}</Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </Card>
  );
}
