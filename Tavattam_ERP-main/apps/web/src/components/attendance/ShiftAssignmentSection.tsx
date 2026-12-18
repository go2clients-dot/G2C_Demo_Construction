import { useEffect, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { ShiftRotation } from "@tavattam/shared";
import { Button, Card, ErrorNotice } from "../ui";
import { api, ApiClientError } from "../../lib/api";
import { cn } from "../../lib/utils";
import { ModernSelect } from "../../pages/NewProjectPage";
import { EmployeeSelectionLinks } from "../EmployeeSelectionLinks";

interface AssignableShift {
  id: string;
  name: string;
  rotation?: ShiftRotation | null;
  isActive: boolean;
}

interface EmployeeAssignment {
  id: string;
  fullName: string;
  department?: string | null;
  departmentId?: string | null;
  assignedShiftId?: string | null;
}

interface AssignmentChanges {
  employeeIds: string[];
  unassignEmployeeIds: string[];
}

function employeeDepartment(employee: EmployeeAssignment) {
  if (employee.departmentId) return `id:${employee.departmentId}`;
  return employee.department ? `name:${employee.department}` : "none";
}

function AssignmentCard({ shift, shiftsById, employees, departments, expanded, canManage, loading, saving, onToggle, onSave }: {
  shift: AssignableShift;
  shiftsById: Map<string, AssignableShift>;
  employees: EmployeeAssignment[];
  departments: Array<{ value: string; label: string }>;
  expanded: boolean;
  canManage: boolean;
  loading: boolean;
  saving: boolean;
  onToggle: () => void;
  onSave: (changes: AssignmentChanges) => Promise<boolean>;
}) {
  const [department, setDepartment] = useState("");
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const triggerId = `shift-assignment-trigger-${shift.id}`;
  const panelId = `shift-assignment-panel-${shift.id}`;
  const departmentId = `shift-assignment-department-${shift.id}`;
  const assignedCount = employees.filter((employee) => employee.assignedShiftId === shift.id).length;
  const selectedDepartment = departments.some((option) => option.value === department) ? department : "";
  const visible = employees.filter((employee) => !selectedDepartment || employeeDepartment(employee) === selectedDepartment);
  const eligible = visible.filter(({ assignedShiftId }) => !assignedShiftId || assignedShiftId === shift.id);
  const employeeIds = visible.filter((employee) => !employee.assignedShiftId && draft[employee.id] === true).map(({ id }) => id);
  const unassignEmployeeIds = visible.filter((employee) => employee.assignedShiftId === shift.id && draft[employee.id] === false).map(({ id }) => id);

  async function save() {
    if (!await onSave({ employeeIds, unassignEmployeeIds })) return;
    setDraft((current) => {
      const next = { ...current };
      for (const id of [...employeeIds, ...unassignEmployeeIds]) delete next[id];
      return next;
    });
  }

  return (
    <div className="rounded-xl border border-slate-200">
      <h4>
        <button type="button" id={triggerId} aria-expanded={expanded} aria-controls={panelId} onClick={onToggle}
          className="flex w-full items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-left hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-500">
          <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-slate-500 transition-transform", expanded && "rotate-180")} />
          <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-sm font-semibold text-slate-900">{shift.name}</span>
              <span className="rounded-full bg-white px-2 py-0.5 text-xs font-medium text-slate-600">
                {shift.rotation ? "Rotational Shift" : "Fixed Shift"}
              </span>
            </span>
            {!loading && <span className="text-xs text-slate-600">{assignedCount} assigned</span>}
          </span>
        </button>
      </h4>
      <div id={panelId} aria-labelledby={triggerId} role="region" hidden={!expanded}
        className="space-y-3 border-t border-slate-200 p-3">
        {expanded && (
          <>
            <div className="max-w-xs">
              <label htmlFor={departmentId} className="label">Department</label>
              <ModernSelect id={departmentId} value={selectedDepartment} options={departments}
                placeholder="All departments" disabled={loading || saving} onChange={setDepartment} />
            </div>
            <EmployeeSelectionLinks disabled={!canManage || saving || loading || !eligible.length}
              onChange={(selected) => setDraft((current) => ({
                ...current, ...Object.fromEntries(eligible.map(({ id }) => [id, selected])),
              }))} />
            <div className="max-h-72 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200">
              {visible.length ? visible.map((employee) => {
                const assigned = employee.assignedShiftId === shift.id;
                const conflict = Boolean(employee.assignedShiftId && !assigned);
                const currentShift = employee.assignedShiftId ? shiftsById.get(employee.assignedShiftId) : undefined;
                return (
                  <label key={employee.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                    <span className="relative grid size-4 shrink-0 place-items-center">
                      <input type="checkbox" checked={!conflict && (draft[employee.id] ?? assigned)}
                        disabled={!canManage || saving || loading || conflict}
                        onChange={(event) => setDraft({ ...draft, [employee.id]: event.target.checked })}
                        className={cn("peer size-4 cursor-pointer appearance-none rounded-full border border-slate-400 bg-white checked:border-blue-600 checked:bg-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 forced-colors:appearance-auto",
                          conflict && "border-slate-300 bg-slate-100 disabled:opacity-100")} />
                      <Check size={12} aria-hidden="true" className="pointer-events-none absolute text-white opacity-0 peer-checked:opacity-100 forced-colors:hidden" />
                    </span>
                    <span className={cn("min-w-0 flex-1 break-words font-medium", conflict ? "text-slate-500" : "text-slate-900")}>
                      {employee.fullName}
                    </span>
                    {conflict && <span className="max-w-[45%] shrink-0 break-words text-right text-xs text-slate-600">
                      Assigned to {currentShift?.name ?? "an unavailable shift"}
                    </span>}
                  </label>
                );
              }) : <p className="p-3 text-sm text-slate-600">{loading ? "Loading employees…" : "No employees in this department."}</p>}
            </div>
            <div className="flex justify-end">
              <Button type="button" onClick={() => void save()}
                disabled={!canManage || saving || loading || (!employeeIds.length && !unassignEmployeeIds.length)}>
                {saving ? "Saving…" : "Save Assignments"}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function ShiftAssignmentSection({ shifts, canManage }: {
  shifts: AssignableShift[];
  canManage: boolean;
}) {
  const [employees, setEmployees] = useState<EmployeeAssignment[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ items: EmployeeAssignment[] }>("/admin/employees")
      .then(({ items }) => setEmployees(items))
      .catch((err: Error) => setError(err.message || "Failed to load employees."))
      .finally(() => setLoading(false));
  }, []);

  const activeShifts = shifts.filter((shift) => shift.isActive);
  const shiftsById = new Map(shifts.map((shift) => [shift.id, shift]));
  const departmentNames = new Map(employees.map((employee) => [
    employeeDepartment(employee), employee.department ?? "No department",
  ]));
  const departments = [
    { value: "", label: "All departments" },
    ...[...departmentNames].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
  ];

  async function saveAssignments(shiftId: string, changes: AssignmentChanges) {
    if (!canManage || savingId) return false;
    setSavingId(shiftId);
    setError("");
    setMessage("");
    try {
      await api("/employee-attendance/shifts/assign", {
        method: "POST",
        body: JSON.stringify({ shiftId, ...changes }),
      });
      const added = new Set(changes.employeeIds);
      const removed = new Set(changes.unassignEmployeeIds);
      setEmployees((current) => current.map((employee) =>
        added.has(employee.id) ? { ...employee, assignedShiftId: shiftId }
          : removed.has(employee.id) ? { ...employee, assignedShiftId: null } : employee));
      setMessage("Shift assignments saved.");
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save shift assignments.");
      if (err instanceof ApiClientError && err.code === "SHIFT_ASSIGNMENT_CONFLICT") {
        try {
          const { items } = await api<{ items: EmployeeAssignment[] }>("/admin/employees");
          setEmployees(items);
        } catch {
          setError("Employee shift assignments changed. Refresh the page before trying again.");
        }
      }
      return false;
    } finally {
      setSavingId(null);
    }
  }

  return (
    <Card className="space-y-3 border border-stone-200 bg-white p-6 shadow-sm">
      <h3 className="text-base font-bold text-stone-900">Employee Shift Assignments</h3>
      {error && <ErrorNotice message={error} />}
      {message && <p role="status" className="text-sm text-emerald-700">{message}</p>}
      {!activeShifts.length && <p className="text-sm text-stone-600">No active shifts.</p>}
      {activeShifts.map((shift) => (
        <AssignmentCard key={shift.id} shift={shift} shiftsById={shiftsById} employees={employees}
          departments={departments} expanded={expandedId === shift.id} canManage={canManage && !savingId}
          loading={loading} saving={savingId === shift.id}
          onToggle={() => setExpandedId((current) => current === shift.id ? null : shift.id)}
          onSave={(changes) => saveAssignments(shift.id, changes)} />
      ))}
    </Card>
  );
}
