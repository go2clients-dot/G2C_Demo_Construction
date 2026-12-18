import { MasterActions, MasterStatus, MasterTable, masterAddClass, masterHeadingClass, masterRowClass, masterToolbarClass } from "../configuration/MasterTable";
import { useEffect, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  Globe,
  Loader2,
  LocateFixed,
  MapPin,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Sliders,
  Trash2,
} from "lucide-react";
import { useAuth } from "../../auth";
import { Button, Card, Dialog, ErrorNotice, Input } from "../ui";
import { MapLocationPicker } from "../MapLocationPicker";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import {
  attendanceSettingsSchema,
  EMPLOYEE_ATTENDANCE_RADIUS_METERS,
  MAX_EMPLOYEE_ATTENDANCE_RADIUS_METERS,
  MIN_EMPLOYEE_ATTENDANCE_RADIUS_MESSAGE,
  MIN_EMPLOYEE_ATTENDANCE_RADIUS_METERS,
  workplaceLocationSchema,
} from "@tavattam/shared";
import { ModernSelect } from "../../pages/NewProjectPage";
import type { AttendanceVerificationMode, EmployeeAttendanceMode, EmployeeBackgroundTrackingSettings as BackgroundTrackingSettings, EmployeeGeofenceRules, EmployeeOvertimeRules } from "@tavattam/shared";
import { ShiftManagementSection } from "./ShiftManagementSection";
import { LeaveSettingsSection } from "./LeaveSettingsSection";
import { EmployeePunctualityPolicySettings } from "./EmployeeLatePolicySettings";
import { EmployeeWorkingHoursPolicySettings } from "./EmployeeWorkingHoursPolicySettings";
import { EmployeeOvertimePolicySettings } from "./EmployeeOvertimePolicySettings";
import { EmployeeGeofenceSettings } from "./EmployeeGeofenceSettings";
import { SettingsInfo, VerificationToggleSwitch } from "./AttendanceSettingsControls";

import { EmployeeBackgroundTrackingSettings } from "./EmployeeBackgroundTrackingSettings";

const GPS_RADIUS_PRESETS = [50, 100, 200] as const;

interface AttendanceSettingsData {
  attendanceMode: EmployeeAttendanceMode;
  overtimeRules?: EmployeeOvertimeRules;
  geofenceRules?: EmployeeGeofenceRules;
  backgroundTracking?: BackgroundTrackingSettings;
  verificationMode: AttendanceVerificationMode;
  allowedIps: string[];
  selfieAttendanceEnabled?: boolean;
  defaultRadiusMeters: number;
  maxAccuracyMeters: number;
  radiusMeters?: number;
}

interface WorkplaceLocation {
  id: string;
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  radiusOverrideMeters?: number | null;
  isActive: boolean;
  createdAt?: string;
}

export type AttendanceSettingsView =
  | "general" | "shifts" | "working-hours" | "punctuality" | "overtime"
  | "leave-policies" | "holidays" | "locations" | "tracking";

export function AttendanceSettingsSection({ section }: { section?: AttendanceSettingsView }) {
  const { user, plan, refresh } = useAuth();
  const hasAutomation = Boolean(plan?.valid && plan.features.includes("employee_attendance_automation"));
  const developmentMode = user?.role === "SUPER_ADMIN" ? plan?.developmentAttendanceMode : undefined;
  const [savingMode, setSavingMode] = useState(false);
  const [modeError, setModeError] = useState("");
  const isAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER";
  const canManage = user?.role === "SUPER_ADMIN" || Boolean(user?.permissions?.includes("settings.manage"));
  const canConfigureAutomation = canManage && hasAutomation;

  // Settings State
  const [settings, setSettings] = useState<Omit<AttendanceSettingsData, "attendanceMode"> & {
    attendanceMode?: EmployeeAttendanceMode;
  }>({
    verificationMode: "GPS_OR_IP",
    allowedIps: [],
    defaultRadiusMeters: EMPLOYEE_ATTENDANCE_RADIUS_METERS,
    maxAccuracyMeters: 50,
  });
  const [gpsEnabled, setGpsEnabled] = useState(true);
  const [ipEnabled, setIpEnabled] = useState(true);
  const [customRadius, setCustomRadius] = useState(String(EMPLOYEE_ATTENDANCE_RADIUS_METERS));
  const [radiusPreset, setRadiusPreset] = useState<(typeof GPS_RADIUS_PRESETS)[number] | "CUSTOM">(EMPLOYEE_ATTENDANCE_RADIUS_METERS);
  const radiusBelowMinimum = radiusPreset === "CUSTOM" && customRadius !== "" &&
    Number(customRadius) < MIN_EMPLOYEE_ATTENDANCE_RADIUS_METERS;
  const [newIpInput, setNewIpInput] = useState("");
  const [detectingIp, setDetectingIp] = useState(false);
  const [ipDetectionError, setIpDetectionError] = useState("");
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [settingsSuccess, setSettingsSuccess] = useState("");

  // Workplace Locations State
  const [locations, setLocations] = useState<WorkplaceLocation[]>([]);
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [editingLocation, setEditingLocation] = useState<WorkplaceLocation | null>(null);
  const [locFormName, setLocFormName] = useState("");
  const [locFormAddress, setLocFormAddress] = useState("");
  const [locFormLat, setLocFormLat] = useState("");
  const [locFormLng, setLocFormLng] = useState("");
  const [locFormRadius, setLocFormRadius] = useState("");
  const radiusPreview = workplaceLocationSchema.shape.radiusMeters.safeParse(
    locFormRadius === "" ? settings.defaultRadiusMeters : locFormRadius,
  );
  const [locFormActive, setLocFormActive] = useState(true);
  const [detectingGps, setDetectingGps] = useState(false);
  const [savingLoc, setSavingLoc] = useState(false);
  const [locError, setLocError] = useState("");

  const loadData = async () => {
    setLoading(true);
    setSettingsError("");
    try {
      const [settingsRes, locsRes] = await Promise.all([
        api<AttendanceSettingsData>("/employee-attendance/settings"),
        api<{ items: WorkplaceLocation[] }>("/employee-attendance/workplace-locations"),
      ]);

      setSettings(settingsRes);
      const mode = settingsRes.verificationMode ?? "GPS_OR_IP";
      if (mode === "GPS") {
        setGpsEnabled(true);
        setIpEnabled(false);
      } else if (mode === "IP") {
        setGpsEnabled(false);
        setIpEnabled(true);
      } else {
        setGpsEnabled(true);
        setIpEnabled(true);
      }

      const radius = settingsRes.defaultRadiusMeters ?? EMPLOYEE_ATTENDANCE_RADIUS_METERS;
      setRadiusPreset(GPS_RADIUS_PRESETS.find((preset) => preset === radius) ?? "CUSTOM");
      setCustomRadius(String(radius));

      setLocations(locsRes.items || []);
    } catch (err: any) {
      setSettingsError(err?.message || "Failed to load attendance settings");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (hasAutomation) void loadData();
  }, [hasAutomation]);

  async function saveMode(mode: EmployeeAttendanceMode) {
    if (savingMode || !developmentMode || mode === developmentMode) return;
    setSavingMode(true);
    setModeError("");
    try {
      await api("/development/employee-attendance-mode", { method: "PUT", body: JSON.stringify({ mode }) });
      await refresh();
    } catch (error) {
      setModeError(error instanceof Error ? error.message : "Unable to switch attendance modes.");
    } finally {
      setSavingMode(false);
    }
  }

  const handleToggleGps = (checked: boolean) => {
    setGpsEnabled(checked);
    setSettingsError("");
    let newMode: AttendanceVerificationMode = "GPS_OR_IP";
    if (checked && !ipEnabled) newMode = "GPS";
    else if (!checked && ipEnabled) newMode = "IP";
    else if (checked && ipEnabled) newMode = "GPS_OR_IP";
    setSettings((prev) => ({ ...prev, verificationMode: newMode }));
  };

  const handleToggleIp = (checked: boolean) => {
    setIpEnabled(checked);
    setSettingsError("");
    let newMode: AttendanceVerificationMode = "GPS_OR_IP";
    if (gpsEnabled && !checked) newMode = "GPS";
    else if (!gpsEnabled && checked) newMode = "IP";
    else if (gpsEnabled && checked) newMode = "GPS_OR_IP";
    setSettings((prev) => ({ ...prev, verificationMode: newMode }));
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;

    if (!gpsEnabled && !ipEnabled) {
      setSettingsError("Enable GPS Attendance or IP Attendance to save settings.");
      return;
    }

    setSavingSettings(true);
    setSettingsError("");
    setSettingsSuccess("");

    const radius = attendanceSettingsSchema.shape.defaultRadiusMeters.safeParse(radiusPreset === "CUSTOM" ? customRadius : radiusPreset);
    if (!radius.success) {
      setSettingsError(radius.error.issues[0]?.message ?? "Invalid GPS radius.");
      setSavingSettings(false);
      return;
    }

    let calculatedMode: AttendanceVerificationMode = "GPS_OR_IP";
    if (gpsEnabled && !ipEnabled) {
      calculatedMode = "GPS";
    } else if (!gpsEnabled && ipEnabled) {
      calculatedMode = "IP";
    } else {
      calculatedMode = settings.verificationMode === "GPS_AND_IP" ? "GPS_AND_IP" : "GPS_OR_IP";
    }

    try {
      const payload = {
        verificationMode: calculatedMode,
        allowedIps: settings.allowedIps,
        selfieAttendanceEnabled: canConfigureAutomation && settings.attendanceMode === "AUTOMATED" ? Boolean(settings.selfieAttendanceEnabled) : undefined,
        defaultRadiusMeters: radius.data,
        maxAccuracyMeters: Number(settings.maxAccuracyMeters) || 50,
      };

      const res = await api<AttendanceSettingsData>(
        "/employee-attendance/settings",
        {
          method: "PUT",
          body: JSON.stringify(payload),
        }
      );

      setSettings((current) => ({ ...current, ...res }));
      const savedMode = res.verificationMode ?? calculatedMode;
      if (savedMode === "GPS") {
        setGpsEnabled(true);
        setIpEnabled(false);
      } else if (savedMode === "IP") {
        setGpsEnabled(false);
        setIpEnabled(true);
      } else {
        setGpsEnabled(true);
        setIpEnabled(true);
      }
      setSettingsSuccess("Attendance configuration saved successfully.");
      setTimeout(() => setSettingsSuccess(""), 4000);
    } catch (err: any) {
      setSettingsError(err?.message || "Failed to update attendance settings.");
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDetectIp = async () => {
    setDetectingIp(true);
    setIpDetectionError("");
    try {
      const { ip } = await api<{ ip: string }>("/employee-attendance/settings/current-ip");
      setNewIpInput((current) => current === newIpInput ? ip : current);
    } catch (error) {
      setIpDetectionError(error instanceof Error ? error.message : "Could not detect a public IP address. Enter it manually.");
    } finally {
      setDetectingIp(false);
    }
  };

  const handleAddIp = () => {
    const trimmed = newIpInput.trim();
    if (!trimmed) return;
    if (settings.allowedIps.includes(trimmed)) {
      setSettingsError("IP address already in allowed list.");
      return;
    }
    setSettings((prev) => ({
      ...prev,
      allowedIps: [...prev.allowedIps, trimmed],
    }));
    setNewIpInput("");
    setIpDetectionError("");
    setSettingsError("");
  };

  const handleRemoveIp = (ipToRemove: string) => {
    setSettings((prev) => ({
      ...prev,
      allowedIps: prev.allowedIps.filter((ip) => ip !== ipToRemove),
    }));
  };

  const openAddLocation = () => {
    setEditingLocation(null);
    setLocFormName("");
    setLocFormAddress("");
    setLocFormLat("");
    setLocFormLng("");
    setLocFormRadius("");
    setLocFormActive(true);
    setLocError("");
    setLocationModalOpen(true);
  };

  const openEditLocation = (loc: WorkplaceLocation) => {
    setEditingLocation(loc);
    setLocFormName(loc.name);
    setLocFormAddress(loc.address || "");
    setLocFormLat(String(loc.latitude));
    setLocFormLng(String(loc.longitude));
    const override = loc.radiusOverrideMeters === undefined ? loc.radiusMeters : loc.radiusOverrideMeters;
    setLocFormRadius(override === null ? "" : String(override));
    setLocFormActive(loc.isActive);
    setLocError("");
    setLocationModalOpen(true);
  };

  const handleDetectLocationGps = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocError("Geolocation is not supported by your browser.");
      return;
    }
    setDetectingGps(true);
    setLocError("");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocFormLat(pos.coords.latitude.toFixed(6));
        setLocFormLng(pos.coords.longitude.toFixed(6));
        setDetectingGps(false);
      },
      (err) => {
        setDetectingGps(false);
        setLocError(`Failed to detect location: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleSaveLocation = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;

    const location = workplaceLocationSchema.safeParse({
      name: locFormName,
      address: locFormAddress,
      latitude: locFormLat,
      longitude: locFormLng,
      radiusMeters: locFormRadius === "" ? null : locFormRadius,
      isActive: locFormActive,
    });
    if (!location.success) {
      setLocError(location.error.issues[0]?.message ?? "Check the workplace location.");
      return;
    }

    setSavingLoc(true);
    setLocError("");

    try {
      const path = "/employee-attendance/workplace-locations";
      await api(editingLocation ? `${path}/${editingLocation.id}` : path, {
        method: editingLocation ? "PUT" : "POST",
        body: JSON.stringify(location.data),
      });

      setLocationModalOpen(false);
      try {
        const locsRes = await api<{ items: WorkplaceLocation[] }>(path);
        setLocations(locsRes.items || []);
      } catch (error) {
        setSettingsError(error instanceof Error ? error.message : "Location saved. Could not refresh the list.");
      }
    } catch (err: any) {
      setLocError(err?.message || "Failed to save workplace location.");
    } finally {
      setSavingLoc(false);
    }
  };

  const handleDeleteLocation = async (id: string, name: string) => {
    if (!confirm(`Are you sure you want to delete workplace location "${name}"?`)) return;
    setSavingLoc(true);
    setLocError("");
    try {
      await api(`/employee-attendance/workplace-locations/${id}`, { method: "DELETE" });
      setLocations((prev) => prev.filter((l) => l.id !== id));
      setLocationModalOpen(false);
    } catch (error) {
      setLocError(error instanceof Error ? error.message : "Failed to delete location.");
    } finally {
      setSavingLoc(false);
    }
  };

  if (!isAdmin) {
    return (
      <div className="p-6 text-center text-sm text-stone-500">
        You do not have administrative privileges to manage attendance settings.
      </div>
    );
  }

  const showGeneral = !section || section === "general";
  const automatedMode = settings.attendanceMode === "AUTOMATED";
  const showLocations = (!section || section === "locations") && automatedMode;
  const leaveSection = section === "leave-policies" || section === "holidays" ? section : undefined;
  const showTracking = (!section || section === "tracking") && automatedMode && canConfigureAutomation && plan?.features.includes("employee_tracking");
  const geofenceRules = showLocations && hasAutomation ? settings.geofenceRules : undefined;
  const showPunctuality = (!section || section === "punctuality") && automatedMode && hasAutomation;
  const showOvertime = (!section || section === "overtime") && hasAutomation;
  const selectedRules = section === "tracking" ? settings.backgroundTracking : undefined;

  return (
    <div className="space-y-6">
      {showGeneral && <h2 className={masterHeadingClass}>General Settings</h2>}
      {showGeneral && developmentMode && (
        <Card className="max-w-md space-y-2 border-stone-200 p-3 sm:p-4">
          <label htmlFor="development-attendance-mode" className="block text-sm font-semibold">Employee Attendance Mode</label>
          <ModernSelect id="development-attendance-mode" value={developmentMode} placeholder="Select attendance mode"
            disabled={savingMode} onChange={(mode) => void saveMode(mode as EmployeeAttendanceMode)}
            options={[{ value: "MANUAL", label: "Manual Attendance" }, { value: "AUTOMATED", label: "Automated Attendance" }]} />
          {modeError && <ErrorNotice message={modeError} />}
        </Card>
      )}
      {showGeneral && hasAutomation && <Card className="space-y-3 border-stone-200 p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-2">
          <div className="flex items-center gap-2">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600">
              <Sliders className="size-4" />
            </span>
            <h3 className="text-base font-bold text-stone-900">Attendance Methods</h3>
            <SettingsInfo
              label="Attendance methods help"
              text="Keep at least one method on. When both are on, employees can use either."
            />
          </div>
          <Button variant="secondary" className="h-8 px-3 text-xs" onClick={loadData} disabled={loading}>
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            Refresh
          </Button>
        </div>

        {settingsError && <ErrorNotice message={settingsError} />}
        {settingsSuccess && (
          <div role="status" className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
            <span>{settingsSuccess}</span>
          </div>
        )}

        <form onSubmit={handleSaveSettings} className="space-y-3">
          {radiusBelowMinimum && (
            <div id="gps-radius-minimum">
              <ErrorNotice message={MIN_EMPLOYEE_ATTENDANCE_RADIUS_MESSAGE} />
              {!gpsEnabled && <p className="mt-1 text-xs text-stone-600">Enable GPS Attendance to edit the radius.</p>}
            </div>
          )}
          <div className="grid items-start grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
            <Card className="min-w-0 rounded-xl border-slate-200 p-3">
              <VerificationToggleSwitch
                id="toggle-gps-verification"
                checked={gpsEnabled}
                onChange={handleToggleGps}
                disabled={!canManage || savingSettings}
                label="GPS Attendance"
                description="Allow attendance using the employee's GPS location."
                help="When on, employees can mark attendance using GPS near a workplace. When off, GPS attendance is unavailable."
              />

              <div
                hidden={!gpsEnabled}
                className="mt-3 space-y-2 border-t border-slate-200 pt-2"
                onInvalid={(event) => {
                  if (radiusBelowMinimum) {
                    event.preventDefault();
                    return;
                  }
                  if (gpsEnabled) return;
                  event.preventDefault();
                  setSettingsError("Enable GPS Attendance to correct the radius or accuracy threshold before saving.");
                }}
              >
                <div role="group" aria-labelledby="gps-radius-label">
                  <div className="flex items-center">
                    <span id="gps-radius-label" className="text-xs font-semibold text-stone-700">Allowed GPS Radius</span>
                    <SettingsInfo label="Allowed GPS radius help" text="Sets how far from a workplace employees can mark GPS attendance. Applies when GPS Attendance is on." />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {GPS_RADIUS_PRESETS.map((radius) => (
                      <Button
                        key={radius}
                        type="button"
                        variant={radiusPreset === radius ? "primary" : "secondary"}
                        className="h-7 rounded-lg px-2 text-xs sm:text-xs"
                        aria-pressed={radiusPreset === radius}
                        onClick={() => {
                          setRadiusPreset(radius);
                          setCustomRadius(String(radius));
                        }}
                      >
                        {radius} m
                      </Button>
                    ))}
                    <Button
                      type="button"
                      variant={radiusPreset === "CUSTOM" ? "primary" : "secondary"}
                      className="h-7 rounded-lg px-2 text-xs sm:text-xs"
                      aria-pressed={radiusPreset === "CUSTOM"}
                      onClick={() => setRadiusPreset("CUSTOM")}
                    >
                      Custom
                    </Button>
                    {radiusPreset === "CUSTOM" && (
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="number"
                          aria-label="Custom GPS radius in meters"
                          aria-invalid={radiusBelowMinimum || undefined}
                          aria-describedby={radiusBelowMinimum ? "gps-radius-minimum" : undefined}
                          min={MIN_EMPLOYEE_ATTENDANCE_RADIUS_METERS}
                          max={MAX_EMPLOYEE_ATTENDANCE_RADIUS_METERS}
                          step="any"
                          value={customRadius}
                          onChange={(event) => setCustomRadius(event.target.value)}
                          className="h-8 w-24 text-xs"
                          placeholder="e.g. 150"
                        />
                        <span className="text-xs text-stone-500">meters</span>
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <div className="flex items-center">
                    <label htmlFor="gps-accuracy" className="text-xs font-semibold text-stone-700">GPS Accuracy Threshold</label>
                    <SettingsInfo label="GPS accuracy threshold help" text="Sets how much GPS error is allowed. When GPS Attendance is on, readings above this limit may be flagged or rejected." />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Input
                      id="gps-accuracy"
                      type="number"
                      min={5}
                      max={500}
                      value={settings.maxAccuracyMeters}
                      onChange={(event) =>
                        setSettings((previous) => ({
                          ...previous,
                          maxAccuracyMeters: Number(event.target.value) || 50,
                        }))
                      }
                      className="h-8 w-24 text-xs"
                    />
                    <span className="text-xs text-stone-500">meters</span>
                  </div>
                </div>
              </div>
            </Card>

            <Card className="min-w-0 rounded-xl border-slate-200 p-3">
              <VerificationToggleSwitch
                id="toggle-ip-verification"
                checked={ipEnabled}
                onChange={handleToggleIp}
                disabled={!canManage || savingSettings}
                label="IP Attendance"
                description="Allow attendance using an approved internet connection."
                help="When on, employees can mark attendance from an approved internet connection. When off, IP attendance is unavailable."
              />

              {ipEnabled && (
                <div className="mt-3 space-y-1.5 border-t border-slate-200 pt-2">
                  <div className="flex items-center">
                    <label htmlFor="approved-ip-address" className="text-xs font-semibold text-stone-700">Approved IP Addresses</label>
                    <SettingsInfo label="Approved IP addresses help" text="List the public IP addresses or ranges employees can use when IP Attendance is on." />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="flex min-w-[min(100%,14rem)] flex-1 items-center gap-1.5">
                      <Input
                        id="approved-ip-address"
                        type="text"
                        placeholder="e.g. 203.0.113.195"
                        value={newIpInput}
                        onChange={(event) => {
                          setNewIpInput(event.target.value);
                          setIpDetectionError("");
                        }}
                        className="h-8 min-w-0 flex-1 text-xs"
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            handleAddIp();
                          }
                        }}
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        className="h-8 shrink-0 px-2 text-xs sm:text-xs"
                        disabled={!canManage || detectingIp || savingSettings}
                        aria-busy={detectingIp}
                        onClick={handleDetectIp}
                      >
                        {detectingIp && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
                        Detect My IP
                      </Button>
                    </div>
                    <Button type="button" variant="secondary" className="h-8 px-2 text-xs sm:text-xs" onClick={handleAddIp}>
                      <Plus className="size-3.5" /> Add IP
                    </Button>
                  </div>
                  {ipDetectionError && <p role="alert" className="text-xs text-red-700">{ipDetectionError}</p>}

                  <div className="flex flex-wrap gap-1.5">
                    {settings.allowedIps.length === 0 ? (
                      <span className="text-xs text-stone-500">No approved IPs configured.</span>
                    ) : (
                      settings.allowedIps.map((ip) => (
                        <span
                          key={ip}
                          className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-stone-200 bg-stone-100 px-2 py-1 font-mono text-xs font-medium text-stone-700"
                        >
                          <Globe className="size-3 shrink-0 text-stone-500" />
                          <span className="min-w-0 break-all">{ip}</span>
                          <button
                            type="button"
                            aria-label={`Remove IP ${ip}`}
                            onClick={() => handleRemoveIp(ip)}
                            className="shrink-0 text-stone-500 transition-colors hover:text-red-600"
                          >
                            &times;
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                </div>
              )}
            </Card>
          </div>

          {canConfigureAutomation && automatedMode && (
            <VerificationToggleSwitch id="toggle-selfie-verification" label="Selfie Attendance" compact
              checked={Boolean(settings.selfieAttendanceEnabled)} disabled={loading || savingSettings}
              onChange={(checked) => setSettings((previous) => ({ ...previous, selfieAttendanceEnabled: checked }))}
              help="Require a selfie at check-in and checkout for employees with Selfie Attendance on." />
          )}

          {!gpsEnabled && !ipEnabled && (
            <div role="status" className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <ShieldAlert className="size-4 shrink-0 text-amber-600" />
              Enable GPS Attendance or IP Attendance to save.
            </div>
          )}

          <div className="flex justify-end">
            <Button type="submit" disabled={!canManage || savingSettings || (!gpsEnabled && !ipEnabled)}>
              {savingSettings ? (
                <><Loader2 className="size-4 animate-spin" /> Saving...</>
              ) : (
                <><Save className="size-4" /> Save Settings</>
              )}
            </Button>
          </div>
        </form>
      </Card>}

      {section === "locations" && !geofenceRules && <h2 className="text-lg font-bold text-stone-900">Location &amp; Geofencing</h2>}
      {geofenceRules && (
        <EmployeeGeofenceSettings
          rules={geofenceRules}
          canManage={canManage}
          onSaved={(geofenceRules) => setSettings((current) => ({ ...current, geofenceRules }))}
        />
      )}

      {showLocations && (
        <Card className="space-y-3 border-stone-200 p-3 sm:p-4">
          <div className={masterToolbarClass}>
            <div className="flex items-center gap-2">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-emerald-50 text-emerald-600">
                <MapPin className="size-4" />
              </span>
              <h3 className="text-base font-bold text-stone-900">Workplace Locations</h3>
              <SettingsInfo
                label="Workplace locations help"
                text="Add approved workplaces. Each location can use the General Settings GPS radius or have its own radius."
              />
            </div>
            <Button type="button" className={masterAddClass} onClick={openAddLocation} disabled={!canManage || loading}>
              <Plus className="size-4" /> Add Location
            </Button>
          </div>

          {locations.length ? (
            <MasterTable>
              <thead><tr><th scope="col">Location</th><th scope="col">Radius</th>
                <th scope="col" className="text-center">Status</th><th scope="col" className="text-right">Actions</th></tr></thead>
              <tbody>{locations.map(location => (
                <tr key={location.id} className={masterRowClass}>
                  <td><p className="break-words font-semibold">{location.name}</p>
                    {location.address && <p className="break-words text-slate-600">{location.address}</p>}
                  </td>
                  <td className="text-slate-600">
                    {location.radiusOverrideMeters === null ? "Default radius" : `${location.radiusMeters} m radius`}
                  </td>
                  <td className="text-center"><MasterStatus active={location.isActive} /></td>
                  <td className="text-right"><MasterActions name={location.name} disabled={!canManage}
                    onEdit={() => openEditLocation(location)} /></td>
                </tr>
              ))}</tbody>
            </MasterTable>
          ) : (
            <p className="border-t border-slate-100 pt-2 text-sm text-stone-500" role="status">
              {loading ? "Loading workplaces…" : "No workplaces added yet."}
            </p>
          )}
        </Card>
      )}

      {section && (showLocations || showTracking || showPunctuality) && settingsError && (
        <ErrorNotice message={settingsError} />
      )}
      {section && showTracking && !selectedRules && !settingsError && (
        <p className="text-sm text-stone-500" role="status">
          {loading ? "Loading attendance settings…" : "These attendance settings are currently unavailable."}
        </p>
      )}

      {showTracking && settings.backgroundTracking && (
        <EmployeeBackgroundTrackingSettings
          settings={settings.backgroundTracking}
          automated={settings.attendanceMode === "AUTOMATED"}
          onSaved={(backgroundTracking) => setSettings((current) => ({ ...current, backgroundTracking }))}
        />
      )}

      {(!section || section === "shifts") && <ShiftManagementSection />}
      {(!section || section === "working-hours") && hasAutomation && <EmployeeWorkingHoursPolicySettings canManage={canManage} />}
      {(!section || leaveSection) && plan?.valid && plan.features.includes("employee_attendance") && (
        <LeaveSettingsSection section={leaveSection} />
      )}

      {showPunctuality && (
        <>
          <EmployeePunctualityPolicySettings canManage={canManage} kind="late" />
          <EmployeePunctualityPolicySettings canManage={canManage} kind="early" />
        </>
      )}

      {showOvertime && <EmployeeOvertimePolicySettings canManage={canManage} />}

      {/* Workplace Location Add / Edit Modal */}
      <Dialog
        open={showLocations && locationModalOpen}
        onClose={() => { if (!savingLoc) setLocationModalOpen(false); }}
        title={editingLocation ? "Edit Location" : "Add Location"}
      >
        <form onSubmit={handleSaveLocation} className="space-y-4">
          <VerificationToggleSwitch
            id="workplace-active"
            label="Active Location"
            checked={locFormActive}
            onChange={setLocFormActive}
          />
          {locError && <ErrorNotice message={locError} />}

          <div>
            <label htmlFor="workplace-name" className="mb-1 block text-xs font-semibold text-stone-700">
              Location Name *
            </label>
            <Input
              id="workplace-name"
              type="text"
              placeholder="e.g. Head Office, Site Alpha, Warehouse 2"
              value={locFormName}
              onChange={(e) => setLocFormName(e.target.value)}
              required
              className="text-xs"
            />
          </div>

          {showLocations && locationModalOpen && (
            <MapLocationPicker latitude={locFormLat} longitude={locFormLng}
              geofenceRadiusMeters={radiusPreview.success ? radiusPreview.data ?? null : null}
              onConfirm={(latitude, longitude, address) => {
                setLocFormLat(latitude);
                setLocFormLng(longitude);
                setLocFormAddress(address ?? "");
              }} />
          )}

          <div>
            <label htmlFor="workplace-address" className="mb-1 block text-xs font-semibold text-stone-700">
              Address / Landmark
            </label>
            <Input
              id="workplace-address"
              type="text"
              placeholder="e.g. 123 Industrial Area, Sector 5"
              value={locFormAddress}
              onChange={(e) => setLocFormAddress(e.target.value)}
              className="text-xs"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="workplace-latitude" className="mb-1 block text-xs font-semibold text-stone-700">
                Latitude *
              </label>
              <Input
                id="workplace-latitude"
                type="number"
                step="any"
                placeholder="e.g. 12.971598"
                value={locFormLat}
                onChange={(e) => setLocFormLat(e.target.value)}
                required
                className="text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor="workplace-longitude" className="mb-1 block text-xs font-semibold text-stone-700">
                Longitude *
              </label>
              <Input
                id="workplace-longitude"
                type="number"
                step="any"
                placeholder="e.g. 77.594566"
                value={locFormLng}
                onChange={(e) => setLocFormLng(e.target.value)}
                required
                className="text-xs font-mono"
              />
            </div>
          </div>

          <div className="flex items-center justify-between">
            <Button
              type="button"
              variant="secondary"
              onClick={handleDetectLocationGps}
              disabled={detectingGps}
              className="text-xs h-8 px-3"
            >
              <LocateFixed className={cn("h-3.5 w-3.5 mr-1.5", detectingGps && "animate-spin")} />
              {detectingGps ? "Detecting GPS..." : "Use Current Device Location"}
            </Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="flex items-center">
                <label htmlFor="workplace-radius" className="text-xs font-semibold text-stone-700">Radius override (m)</label>
                <SettingsInfo label="Radius override help" text="Leave blank to use the General Settings GPS radius." />
              </div>
              <Input
                id="workplace-radius"
                type="number"
                min={10}
                max={10000}
                value={locFormRadius}
                onChange={(e) => setLocFormRadius(e.target.value)}
                placeholder="Use default radius"
                className="text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-stone-100 pt-3">
            {editingLocation && (
              <Button type="button" variant="ghost" className="mr-auto h-8 px-3 text-xs text-red-700"
                onClick={() => void handleDeleteLocation(editingLocation.id, editingLocation.name)} disabled={savingLoc}>
                Delete Location
              </Button>
            )}
            <Button type="button" variant="secondary" className="h-8 px-3 text-xs" onClick={() => setLocationModalOpen(false)} disabled={savingLoc}>
              Cancel
            </Button>
            <Button type="submit" className="h-8 px-3 text-xs" disabled={savingLoc}>
              {savingLoc ? "Saving..." : editingLocation ? "Update Location" : "Add Location"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
