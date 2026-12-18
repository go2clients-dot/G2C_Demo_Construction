import { useEffect, useState, type FormEvent } from "react";
import { employeePunctualityRulesSchema, type EmployeePunctualityRules } from "@tavattam/shared";
import { api } from "../../lib/api";
import { Button, Card, ErrorNotice, Input } from "../ui";

const ruleLabels = { late: "Late Arrivals", early: "Early Departures" } as const;

export function EmployeePunctualitySettings({ rules, canManage, onSaved }: {
  rules: EmployeePunctualityRules;
  canManage: boolean;
  onSaved: (rules: EmployeePunctualityRules) => void;
}) {
  const [draft, setDraft] = useState(rules);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => setDraft(rules), [rules]);

  function updateRule(type: keyof EmployeePunctualityRules, change: Partial<EmployeePunctualityRules[typeof type]>) {
    setDraft((current) => ({ ...current, [type]: { ...current[type], ...change } }));
    setSaved(false);
    setError("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canManage || saving) return;
    const result = employeePunctualityRulesSchema.safeParse(draft);
    if (!result.success) {
      setError("Enter a grace period from 0 to 120 minutes and a monthly limit from 0 to 31 occurrences.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await api<{ punctualityRules: EmployeePunctualityRules }>("/employee-attendance/settings", {
        method: "PUT",
        body: JSON.stringify({ punctualityRules: result.data }),
      });
      onSaved(response.punctualityRules);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the rules.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="employee-punctuality-heading" className="space-y-4">
      <h2 id="employee-punctuality-heading" className="text-lg font-bold text-stone-900">Late &amp; Early Departure Rules</h2>
      <Card className="border border-stone-200 bg-white p-6 shadow-sm">
        <form onSubmit={save} className="space-y-4">
          <p className="text-sm text-stone-600">
            These rules apply to new Automated check-ins. A monthly limit of zero flags or reports the first occurrence.
          </p>
          {error && <ErrorNotice message={error} />}
          {saved && <p role="status" className="text-sm text-emerald-700">Rules saved.</p>}
          <div className="grid gap-4 md:grid-cols-2">
            {(["late", "early"] as const).map((type) => {
              const rule = draft[type];
              return (
                <fieldset key={type} disabled={!canManage || saving} className="space-y-3 rounded-lg border border-stone-200 p-4">
                  <legend className="px-1 text-sm font-semibold text-stone-900">{ruleLabels[type]}</legend>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={rule.enabled}
                      onChange={(event) => updateRule(type, { enabled: event.target.checked })} />
                    Enable {ruleLabels[type].toLowerCase()} rule
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="space-y-1 text-xs font-medium text-stone-700">
                      <span>Grace period (minutes)</span>
                      <Input type="number" min={0} max={120} step={1} required value={Number.isNaN(rule.graceMinutes) ? "" : rule.graceMinutes}
                        onChange={(event) => updateRule(type, { graceMinutes: event.target.valueAsNumber })} />
                    </label>
                    <label className="space-y-1 text-xs font-medium text-stone-700">
                      <span>Permitted occurrences per month</span>
                      <Input type="number" min={0} max={31} step={1} required value={Number.isNaN(rule.monthlyLimit) ? "" : rule.monthlyLimit}
                        onChange={(event) => updateRule(type, { monthlyLimit: event.target.valueAsNumber })} />
                    </label>
                  </div>
                  <label className="block space-y-1 text-xs font-medium text-stone-700">
                    <span>Action when limit is exceeded</span>
                    <select className="block w-full rounded-md border border-stone-300 bg-white px-3 py-2" value={rule.action}
                      onChange={(event) => updateRule(type, { action: event.target.value as typeof rule.action })}>
                      <option value="REPORT_ONLY">Reporting only</option>
                      <option value="FLAG_FOR_REVIEW">Flag for review</option>
                    </select>
                  </label>
                </fieldset>
              );
            })}
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={!canManage || saving}>{saving ? "Saving…" : "Save Rules"}</Button>
          </div>
        </form>
      </Card>
    </section>
  );
}
