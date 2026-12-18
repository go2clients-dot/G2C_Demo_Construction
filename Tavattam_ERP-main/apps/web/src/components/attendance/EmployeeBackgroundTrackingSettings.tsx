import { useEffect, useState, type FormEvent } from "react";
import type { EmployeeBackgroundTrackingSettings, EmployeeBackgroundTrackingUpdate } from "@tavattam/shared";
import { api } from "../../lib/api";
import { Button, Card, ErrorNotice, Input } from "../ui";
import { SettingsInfo, VerificationToggleSwitch } from "./AttendanceSettingsControls";

export function EmployeeBackgroundTrackingSettings({ settings, automated, onSaved }: {
  settings: EmployeeBackgroundTrackingSettings;
  automated: boolean;
  onSaved: (settings: EmployeeBackgroundTrackingSettings) => void;
}) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [retentionDays, setRetentionDays] = useState(settings.retentionDays);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setEnabled(settings.enabled);
    setRetentionDays(settings.retentionDays);
  }, [settings]);

  async function save(backgroundTracking: EmployeeBackgroundTrackingUpdate) {
    if (saving) return false;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const response = await api<{ backgroundTracking: EmployeeBackgroundTrackingSettings }>("/employee-attendance/settings", {
        method: "PUT",
        body: JSON.stringify({ backgroundTracking }),
      });
      onSaved(response.backgroundTracking);
      setSaved(true);
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save tracking settings.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save({ enabled, retentionDays });
  }

  async function handleToggle(next: boolean) {
    if (saving) return;
    setEnabled(next);
    setSaved(false);
    if (!next && !(await save({ enabled: false }))) setEnabled(enabled);
  }

  return (
    <section aria-labelledby="employee-tracking-settings" className="space-y-4">
      <h2 id="employee-tracking-settings" className="text-lg font-bold text-stone-900">Live GPS Tracking</h2>
      <Card className="border-stone-200 p-3 sm:p-4">
        <form onSubmit={handleSubmit} className="space-y-3">
          {error && <ErrorNotice message={error} />}
          {saved && <p role="status" className="text-sm text-emerald-700">Location tracking settings saved.</p>}
          <VerificationToggleSwitch
            id="enable-live-gps-tracking"
            label="Enable live GPS tracking"
            description={automated ? "Track eligible employees during their attendance session." : "Requires Automated attendance."}
            help="The G2C Construction mobile app needs location permission. Tracking stops at checkout or when authorization ends."
            checked={enabled}
            disabled={saving}
            onChange={handleToggle}
          />
          <fieldset disabled={saving} className="border-t border-slate-200 pt-3">
            <div>
              <div className="flex items-center">
                <label htmlFor="tracking-retention-days" className="text-sm font-semibold text-stone-900">Location History Retention</label>
                <SettingsInfo label="Location history retention help" text="How many days to keep recorded locations before deleting them." />
              </div>
              <div className="flex items-center gap-2 text-xs text-stone-500">
                <Input id="tracking-retention-days" type="number" min={7} max={730} step={1} required className="h-8 w-24 text-xs"
                  value={Number.isNaN(retentionDays) ? "" : retentionDays}
                  onChange={(event) => { setRetentionDays(event.target.valueAsNumber); setSaved(false); }} />
                days
              </div>
            </div>
          </fieldset>
          <div className="flex justify-end">
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save Settings"}</Button>
          </div>
        </form>
      </Card>
    </section>
  );
}
