import { useEffect, useState, type FormEvent } from "react";
import { employeeOvertimeRulesSchema, type EmployeeOvertimeRules, type ShiftRotation } from "@tavattam/shared";
import { api } from "../../lib/api";
import { Button, Card, ErrorNotice, Input } from "../ui";

type ShiftEligibility = { id: string; name: string; overtimeEnabled: boolean; rotation?: ShiftRotation | null };

export function EmployeeOvertimeSettings({ rules, canManage, onSaved }: {
  rules: EmployeeOvertimeRules;
  canManage: boolean;
  onSaved: (rules: EmployeeOvertimeRules) => void;
}) {
  const [draft, setDraft] = useState(rules);
  const [employees, setEmployees] = useState<{ id: string; fullName: string; employeeCode: string }[]>([]);
  const [employeeError, setEmployeeError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [shiftEligibility, setShiftEligibility] = useState<ShiftEligibility[]>([]);
  const [shiftError, setShiftError] = useState("");
  const [savingShift, setSavingShift] = useState(false);

  useEffect(() => setDraft(rules), [rules]);
  useEffect(() => {
    if (draft.eligibility !== "SELECTED_EMPLOYEES") return;
    setEmployeeError("");
    api<{ items: typeof employees }>("/admin/employees")
      .then(({ items }) => setEmployees(items))
      .catch((err: Error) => setEmployeeError(err.message || "Could not load employees."));
  }, [draft.eligibility]);

  useEffect(() => {
    if (draft.eligibility !== "SHIFT_ENABLED") return;
    let current = true;
    api<{ shifts: ShiftEligibility[] }>("/employee-attendance/shifts")
      .then(({ shifts }) => { if (current) setShiftEligibility(shifts.filter((shift) => !shift.rotation || "periods" in shift.rotation)); })
      .catch((error: Error) => { if (current) setShiftError(error.message || "Could not load shifts."); });
    return () => { current = false; };
  }, [draft.eligibility]);

  async function saveShiftEligibility(id: string, overtimeEnabled: boolean) {
    if (!canManage || savingShift) return;
    setSavingShift(true);
    setShiftError("");
    try {
      await api(`/employee-attendance/shifts/${id}`, { method: "PUT", body: JSON.stringify({ overtimeEnabled }) });
      setShiftEligibility((current) => current.map((shift) => shift.id === id ? { ...shift, overtimeEnabled } : shift));
    } catch (error) {
      setShiftError(error instanceof Error ? error.message : "Could not update shift eligibility.");
    } finally {
      setSavingShift(false);
    }
  }

  function update(change: Partial<EmployeeOvertimeRules>) {
    setDraft((current) => ({ ...current, ...change }));
    setError("");
    setSaved(false);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canManage || saving) return;
    const result = employeeOvertimeRulesSchema.safeParse(draft);
    if (!result.success) {
      setError("Overtime durations must be whole minutes from 0 to 1,440.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await api<{ overtimeRules: EmployeeOvertimeRules }>("/employee-attendance/settings", {
        method: "PUT",
        body: JSON.stringify({ overtimeRules: result.data }),
      });
      onSaved(response.overtimeRules);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save overtime rules.");
    } finally {
      setSaving(false);
    }
  }

  const selectClass = "block w-full rounded-md border border-stone-300 bg-white px-3 py-2";
  return (
    <section aria-labelledby="employee-overtime-heading" className="space-y-4">
      <h2 id="employee-overtime-heading" className="text-lg font-bold text-stone-900">Overtime Rules</h2>
      <Card className="border border-stone-200 bg-white p-6 shadow-sm">
        <form onSubmit={save} className="space-y-4">
          <p className="text-sm text-stone-600">
            Rules apply to future Automated check-ins. The payable limit applies per shift.
          </p>
          {error && <ErrorNotice message={error} />}
          {saved && <p role="status" className="text-sm text-emerald-700">Overtime rules saved.</p>}
          <fieldset disabled={!canManage || saving} className="space-y-4">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={draft.enabled} onChange={(event) => update({ enabled: event.target.checked })} />
              Enable overtime automation
            </label>
            <div className="grid gap-4 md:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span>Calculation method</span>
                <select className={selectClass} value={draft.method}
                  onChange={(event) => update({ method: event.target.value as EmployeeOvertimeRules["method"] })}>
                  <option value="SHIFT_END">Time after scheduled shift end</option>
                  <option value="EXCESS_NET_HOURS">Net work above scheduled hours</option>
                </select>
              </label>
              <label className="space-y-1 text-sm">
                <span>Eligible employees</span>
                <select className={selectClass} value={draft.eligibility}
                  onChange={(event) => update({ eligibility: event.target.value as EmployeeOvertimeRules["eligibility"] })}>
                  <option value="SHIFT_ENABLED">Employees on overtime-enabled shifts</option>
                  <option value="ALL_EMPLOYEES">All employees</option>
                  <option value="SELECTED_EMPLOYEES">Selected employees</option>
                </select>
              </label>
              <label className="space-y-1 text-sm">
                <span>Minimum overtime (minutes)</span>
                <Input type="number" min={0} max={1440} step={1} required
                  value={Number.isNaN(draft.minimumMinutes) ? "" : draft.minimumMinutes}
                  onChange={(event) => update({ minimumMinutes: event.target.valueAsNumber })} />
              </label>
              <label className="space-y-1 text-sm">
                <span>Payable limit per shift (minutes)</span>
                <Input type="number" min={0} max={1440} step={1} placeholder="Unlimited"
                  value={draft.payableLimitMinutes ?? ""}
                  onChange={(event) => update({ payableLimitMinutes: event.target.value ? event.target.valueAsNumber : null })} />
              </label>
            </div>
            {draft.eligibility === "SELECTED_EMPLOYEES" && (
              <label className="block space-y-1 text-sm">
                <span>Select eligible employees</span>
                {employeeError && <span role="alert" className="block text-red-700">{employeeError}</span>}
                <select multiple size={5} className={selectClass} value={draft.employeeIds}
                  onChange={(event) => update({ employeeIds: Array.from(event.target.selectedOptions, ({ value }) => value) })}>
                  {employees.map((employee) => (
                    <option key={employee.id} value={employee.id}>{employee.fullName} ({employee.employeeCode})</option>
                  ))}
                </select>
              </label>
            )}
            {draft.eligibility === "SHIFT_ENABLED" && (
              <details className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm">
                <summary className="cursor-pointer font-semibold">Overtime-enabled shifts</summary>
                <p className="text-xs text-stone-600">Changes save immediately. Linked rotations inherit eligibility from their fixed shifts.</p>
                {shiftError && <ErrorNotice message={shiftError} />}
                {shiftEligibility.map((shift) => (
                  <label key={shift.id} className="flex items-center gap-2">
                    <input type="checkbox" checked={shift.overtimeEnabled} disabled={savingShift || !canManage}
                      onChange={(event) => void saveShiftEligibility(shift.id, event.target.checked)} />
                    {shift.name}
                  </label>
                ))}
              </details>
            )}
            <div className="flex flex-wrap gap-5 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={draft.includeEarlyArrival}
                  onChange={(event) => update({ includeEarlyArrival: event.target.checked })} />
                Include time worked before shift start
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={draft.requiresApproval}
                  onChange={(event) => update({ requiresApproval: event.target.checked })} />
                Require manager approval
              </label>
            </div>
          </fieldset>
          <div className="flex justify-end">
            <Button type="submit" disabled={!canManage || saving}>{saving ? "Saving…" : "Save Overtime Rules"}</Button>
          </div>
        </form>
      </Card>
    </section>
  );
}
