import { useEffect, useState, type FormEvent } from "react";
import { Check } from "lucide-react";
import { employeeGeofenceRulesSchema, type EmployeeGeofenceRules } from "@tavattam/shared";
import { api } from "../../lib/api";
import { ModernSelect } from "../../pages/NewProjectPage";
import { Button, Card, ErrorNotice } from "../ui";
import { SettingsInfo, VerificationToggleSwitch } from "./AttendanceSettingsControls";

const outsideActions: Array<{ value: EmployeeGeofenceRules["outsideAction"]; label: string }> = [
  { value: "WARN", label: "Allow with a warning" },
  { value: "MANAGER_REVIEW", label: "Flag for manager review" },
  { value: "RESTRICT", label: "Block the punch" },
];

export function EmployeeGeofenceSettings({ rules, canManage, onSaved }: {
  rules: EmployeeGeofenceRules;
  canManage: boolean;
  onSaved: (rules: EmployeeGeofenceRules) => void;
}) {
  const [draft, setDraft] = useState(rules);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => setDraft(rules), [rules]);

  function update(change: Partial<EmployeeGeofenceRules>) {
    setDraft((current) => ({ ...current, ...change }));
    setSaved(false);
  }

  async function save(nextRules: EmployeeGeofenceRules) {
    if (!canManage || saving) return false;
    const result = employeeGeofenceRulesSchema.safeParse(nextRules);
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? "Check the geofence settings.");
      return false;
    }
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const response = await api<{ geofenceRules: EmployeeGeofenceRules }>("/employee-attendance/settings", {
        method: "PUT",
        body: JSON.stringify({ geofenceRules: result.data }),
      });
      onSaved(response.geofenceRules);
      setSaved(true);
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save geofence settings.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!draft.enabled) return;
    void save({
      ...rules,
      enabled: draft.enabled,
      outsideAction: draft.outsideAction,
      validateCheckIn: draft.validateCheckIn,
      validateCheckOut: draft.validateCheckOut,
    });
  }

  async function handleToggle(enabled: boolean) {
    if (!canManage || saving) return;
    update({ enabled });
    if (!enabled && !(await save({ ...rules, enabled: false }))) {
      setDraft(draft);
    }
  }

  return (
    <section aria-labelledby="employee-geofence-heading" className="space-y-4">
      <h2 id="employee-geofence-heading" className="text-lg font-bold text-stone-900">Location &amp; Geofencing</h2>
      <Card className="border-stone-200 p-3 sm:p-4">
        <form onSubmit={handleSubmit} className="space-y-3">
          {error && <ErrorNotice message={error} />}
          {saved && <p role="status" className="text-sm text-emerald-700">Geofence settings saved.</p>}
          <VerificationToggleSwitch
            id="enable-geofencing"
            label="Geofencing"
            description="Check punches against permitted locations."
            help="Applies to new Automated attendance sessions. Active sessions keep the policy captured at check-in."
            checked={draft.enabled}
            disabled={!canManage || saving}
            onChange={handleToggle}
          />

          {draft.enabled && (
            <fieldset disabled={!canManage || saving} className="space-y-3 border-t border-slate-200 pt-3">
              <div className="max-w-xs">
                <div className="flex items-center">
                  <label htmlFor="geofence-outside-action" className="text-sm font-semibold text-stone-900">Outside-location action</label>
                  <SettingsInfo label="Outside-location action help" text="Choose what happens when a punch is outside a permitted location or the location cannot be verified." />
                </div>
                <ModernSelect
                  id="geofence-outside-action"
                  value={draft.outsideAction}
                  options={outsideActions}
                  placeholder="Select an action"
                  disabled={!canManage || saving}
                  onChange={(value) => update({ outsideAction: value as EmployeeGeofenceRules["outsideAction"] })}
                />
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                {([
                  ["validateCheckIn", "Validate check-in"],
                  ["validateCheckOut", "Validate checkout"],
                ] as const).map(([field, label]) => (
                  <label key={field} className="flex items-center gap-2">
                    <span className="relative grid size-4 shrink-0 place-items-center">
                      <input
                        type="checkbox"
                        checked={draft[field]}
                        onChange={(event) => update({ [field]: event.target.checked })}
                        className="peer size-4 cursor-pointer appearance-none rounded-full border border-slate-400 bg-white checked:border-blue-600 checked:bg-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 forced-colors:appearance-auto"
                      />
                      <Check size={12} aria-hidden="true" className="pointer-events-none absolute text-white opacity-0 peer-checked:opacity-100 forced-colors:hidden" />
                    </span>
                    {label}
                  </label>
                ))}
                <SettingsInfo label="Punch validation help" text="Choose which punches check the geofence. Checkout uses the policy saved at check-in." />
              </div>
            </fieldset>
          )}

          {draft.enabled && (
            <div className="flex justify-end">
              <Button type="submit" disabled={!canManage || saving}>{saving ? "Saving…" : "Save Settings"}</Button>
            </div>
          )}
        </form>
      </Card>
    </section>
  );
}
