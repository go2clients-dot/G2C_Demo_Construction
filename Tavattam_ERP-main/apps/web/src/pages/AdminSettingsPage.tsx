import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  EMPLOYEE_ATTENDANCE_RADIUS_METERS,
  MAX_EMPLOYEE_ATTENDANCE_RADIUS_METERS,
  MIN_EMPLOYEE_ATTENDANCE_RADIUS_MESSAGE,
  MIN_EMPLOYEE_ATTENDANCE_RADIUS_METERS,
  officeAttendanceLocationSchema,
  type ErpResetRecord,
} from "@tavattam/shared";
import {
  CheckCircle2,
  Lock,
  MapPin,
  Navigation,
  RotateCcw,
  Save,
  Server,
  ShieldAlert,
  Sliders,
} from "lucide-react";
import { useAuth } from "../auth";
import { Button, Card, Dialog, ErrorNotice, Input } from "../components/ui";
import { api } from "../lib/api";
import { CompanyBrandingSection } from "../components/CompanyBrandingSection";
import { AttendanceSettingsSection } from "../components/attendance/AttendanceSettingsSection";

export { CompanyBrandingSection };

const resetPath = "/admin/reset-data";
const resetSteps = [
  "Resetting Database", "Clearing Operational Files and Gallery",
  "Clearing Company Profile and Branding", "Reinitializing System Defaults", "Verifying Workspace",
];
type ResetAvailability = { configured: boolean; active: boolean; reset: ErpResetRecord | null; production: boolean };

function resetStep(reset: ErpResetRecord) {
  switch (reset.phase) {
    case "DRAINING": return -1;
    case "DATABASE": return 0;
    case "FILES": return 1;
    case "BRANDING": return 2;
    case "DEFAULTS": return 3;
    case "VERIFY": return 4;
    case "COMPLETE": return resetSteps.length;
    case "FAILED": return -1;
  }
}

export function DataManagementSection() {
  const { user } = useAuth();
  const [availability, setAvailability] = useState<ResetAvailability>();
  const [reset, setReset] = useState<ErpResetRecord>();
  const [confirmation, setConfirmation] = useState("");
  const [productionConfirmation, setProductionConfirmation] = useState("");
  const [password, setPassword] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef<string>();
  const controller = useRef<AbortController>();
  const statusRequest = useRef(false);
  const isSuperAdmin = user?.role === "SUPER_ADMIN";

  useEffect(() => {
    if (!isSuperAdmin) return;
    const fetchController = new AbortController();
    const poll = async () => {
      if (statusRequest.current || fetchController.signal.aborted) return;
      statusRequest.current = true;
      try {
        const result = await api<ResetAvailability>(`${resetPath}/active`, { signal: fetchController.signal });
        setAvailability(result);
        setReset(result.reset ?? undefined);
      } catch (failure) {
        if (!fetchController.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not load reset status.");
      } finally {
        statusRequest.current = false;
      }
    };
    void poll();
    const interval = window.setInterval(() => void poll(), 1_000);
    return () => { fetchController.abort(); window.clearInterval(interval); controller.current?.abort(); };
  }, [isSuperAdmin]);

  if (!isSuperAdmin) return null;
  const active = reset ? reset.phase !== "COMPLETE" && reset.phase !== "FAILED" : availability?.active;
  const valid = confirmation === "RESET ERP DATA" && password.length > 0 &&
    (!availability?.production || productionConfirmation === "PRODUCTION");

  async function run() {
    if (controller.current) return;
    const operation = new AbortController();
    controller.current = operation;
    setBusy(true);
    setError("");
    try {
      requestId.current ??= crypto.randomUUID();
      const state = await api<ErpResetRecord>(resetPath, { method: "POST", signal: operation.signal,
        body: JSON.stringify({ requestId: requestId.current, confirmationText: confirmation, password,
          ...(availability?.production && { confirmEnvironment: productionConfirmation }) }) });
      setOpen(false);
      setPassword("");
      setReset(state);
    } catch (failure) {
      if (!operation.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not continue the reset.");
    } finally {
      if (controller.current === operation) controller.current = undefined;
      if (!operation.signal.aborted) setBusy(false);
    }
  }

  const step = reset ? resetStep(reset) : -1;
  return <div className="space-y-4">
    <Card className="space-y-4 border-red-200 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
            <ShieldAlert className="size-5 text-red-700" aria-hidden /> Data Management
          </h3>
          <p className="max-w-xl text-sm text-slate-700">Reset permanently deletes all business data, company information, branding, Gallery items and operational files. The workspace closes while conflicting operations finish.</p>
        </div>
        {active && reset ? <Button type="button" disabled>
          {busy ? "Starting…" : "Reset in progress…"}
        </Button> : <Button type="button" variant="danger" disabled={!availability?.configured || active || busy}
          onClick={() => {
            requestId.current = undefined;
            setError(""); setConfirmation(""); setProductionConfirmation(""); setPassword(""); setOpen(true);
          }}><RotateCcw className="size-4" aria-hidden />Reset Data</Button>}
      </div>
      {availability?.configured === false && <ErrorNotice message="Safe Reset Data requires migration 0112." />}
      {active && !reset && <p className="text-sm text-amber-800" role="status">Another Super Admin is running the reset.</p>}
      {reset?.reason && <ErrorNotice message={reset.reason} />}
      {reset?.phase === "FAILED" && <p className="text-sm text-amber-800" role="status">
        Reset stopped safely. Review the error above, then confirm Reset Data to retry.
      </p>}
      {error && !open && <ErrorNotice message={error} />}
      {reset && reset.phase !== "FAILED" && <ol className="grid gap-2 sm:grid-cols-2" aria-label="Reset progress">
        {resetSteps.map((label, index) => <li key={label} aria-current={index === step ? "step" : undefined}
          className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${index === step ? "bg-blue-50 font-semibold text-blue-900" : "text-slate-600"}`}>
          {index < step ? <CheckCircle2 size={16} className="text-emerald-700" aria-hidden /> : <span className="w-4 text-center text-xs">{index + 1}</span>}
          {label}
        </li>)}
      </ol>}
      {reset?.phase === "DRAINING" && <p role="status" className="text-sm text-slate-600">
        Waiting for current workspace requests to finish{typeof reset.activeRequests === "number" ? ` (${reset.activeRequests} active lease${reset.activeRequests === 1 ? "" : "s"})` : ""}.
      </p>}
      {reset?.phase === "COMPLETE" && <div role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">
        <p className="font-semibold">Reset completed. Workspace checks passed.</p>
        <Button className="mt-2" variant="secondary" onClick={() => window.location.reload()}>Reload Workspace</Button>
      </div>}
    </Card>
    <Dialog title="Confirm ERP Data Reset" open={open} onClose={() => { if (!busy) setOpen(false); }} className="max-w-lg">
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (valid) void run(); }}>
        <p className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-900">Reset Data will permanently delete all business data, company information, branding, Gallery items and operational files. No recovery backup will be created. This action cannot be undone.</p>
        {availability?.production && <p className="text-sm font-semibold text-red-800">This is the production workspace.</p>}
        {error && <ErrorNotice message={error} />}
        <label className="grid gap-1.5 text-sm font-medium">Type RESET ERP DATA
          <Input required autoComplete="off" value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={busy} />
        </label>
        {availability?.production && <label className="grid gap-1.5 text-sm font-medium">Type PRODUCTION
          <Input required autoComplete="off" value={productionConfirmation} onChange={event => setProductionConfirmation(event.target.value)} disabled={busy} />
        </label>}
        <label className="grid gap-1.5 text-sm font-medium">Current Super Admin password
          <Input required type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} disabled={busy} />
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="submit" variant="danger" disabled={!valid || busy}>{busy ? "Starting…" : "Reset Data"}</Button>
        </div>
      </form>
    </Dialog>
  </div>;
}

export function OfficeAttendanceLocationSection() {
  const { user } = useAuth();
  const [officeName, setOfficeName] = useState("");
  const [officeAddress, setOfficeAddress] = useState("");
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [radiusMeters, setRadiusMeters] = useState<number | string>(EMPLOYEE_ATTENDANCE_RADIUS_METERS);
  const [isConfigured, setIsConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const isAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER";
  const canManageSettings =
    user?.role === "SUPER_ADMIN" ||
    Boolean(user?.permissions?.includes("settings.manage"));

  useEffect(() => {
    let active = true;
    setLoading(true);
    api<{
      officeName: string;
      officeAddress: string;
      latitude: number | null;
      longitude: number | null;
      radiusMeters: number;
      isConfigured: boolean;
    }>("/employee-attendance/office-location")
      .then((res) => {
        if (!active) return;
        setOfficeName(res.officeName || "");
        setOfficeAddress(res.officeAddress || "");
        setLatitude(
          res.latitude !== null && res.latitude !== undefined
            ? String(res.latitude)
            : "",
        );
        setLongitude(
          res.longitude !== null && res.longitude !== undefined
            ? String(res.longitude)
            : "",
        );
        setRadiusMeters(res.radiusMeters ?? EMPLOYEE_ATTENDANCE_RADIUS_METERS);
        setIsConfigured(Boolean(res.isConfigured));
      })
      .catch((err: any) => {
        if (!active) return;
        setError(err?.message || "Failed to load office attendance location");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const handleRadiusUpdated = (e: any) => {
      if (e?.detail?.radiusMeters !== undefined) {
        setRadiusMeters(e.detail.radiusMeters);
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("attendance-radius-updated", handleRadiusUpdated);
    }
    return () => {
      active = false;
      if (typeof window !== "undefined") {
        window.removeEventListener(
          "attendance-radius-updated",
          handleRadiusUpdated,
        );
      }
    };
  }, []);

  if (!isAdmin) return null;

  const handleUseCurrentLocation = () => {
    setError("");
    setSuccessMsg("");
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setError("Geolocation is not supported by your browser.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatitude(pos.coords.latitude.toFixed(6));
        setLongitude(pos.coords.longitude.toFixed(6));
        setLocating(false);
        setSuccessMsg(
          `Captured current GPS coordinates (±${Math.round(pos.coords.accuracy)}m accuracy). Please verify and click Save Office Location.`,
        );
      },
      (geoErr) => {
        setLocating(false);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setError(
            "Location permission denied. Please allow location access in your browser settings or enter coordinates manually.",
          );
        } else if (geoErr.code === geoErr.TIMEOUT) {
          setError(
            "Location request timed out. Please retry or enter coordinates manually.",
          );
        } else {
          setError(
            "Unable to retrieve current GPS location. Please enter coordinates manually.",
          );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      },
    );
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccessMsg("");

    const latNum = Number(latitude);
    const lngNum = Number(longitude);
    const radiusNum = Number(radiusMeters);

    if (!officeName.trim() || officeName.trim().length < 2) {
      setError("Please enter a valid office name.");
      return;
    }
    if (!officeAddress.trim() || officeAddress.trim().length < 3) {
      setError("Please enter the office address.");
      return;
    }
    if (
      latitude.trim() === "" ||
      longitude.trim() === "" ||
      !Number.isFinite(latNum) ||
      !Number.isFinite(lngNum) ||
      latNum < -90 ||
      latNum > 90 ||
      lngNum < -180 ||
      lngNum > 180 ||
      (Math.abs(latNum) < 0.0001 && Math.abs(lngNum) < 0.0001)
    ) {
      setError(
        "Please enter valid non-zero GPS latitude (-90 to 90) and longitude (-180 to 180).",
      );
      return;
    }
    if (
      radiusMeters === "" ||
      !Number.isFinite(radiusNum) ||
      radiusNum <= 0
    ) {
      setError("Please enter a valid positive attendance radius in meters.");
      return;
    }
    const radius = officeAttendanceLocationSchema.shape.radiusMeters.safeParse(radiusNum);
    if (!radius.success) {
      setError(radius.error.issues[0]?.message ?? "Invalid GPS radius.");
      return;
    }

    setSaving(true);
    try {
      const saved = await api<{
        officeName: string;
        officeAddress: string;
        latitude: number;
        longitude: number;
        radiusMeters: number;
        isConfigured: boolean;
      }>("/employee-attendance/office-location", {
        method: "PUT",
        body: JSON.stringify({
          officeName: officeName.trim(),
          officeAddress: officeAddress.trim(),
          latitude: latNum,
          longitude: lngNum,
          radiusMeters: radiusNum,
        }),
      });
      setRadiusMeters(saved.radiusMeters);
      setLatitude(String(saved.latitude));
      setLongitude(String(saved.longitude));
      setIsConfigured(true);
      setSuccessMsg(
        `Office Attendance Location saved successfully (${saved.radiusMeters}m radius active).`,
      );
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("attendance-radius-updated", {
            detail: { radiusMeters: saved.radiusMeters },
          }),
        );
      }
    } catch (err: any) {
      setError(err?.message || "Failed to save office attendance location.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="p-6 bg-white shadow-sm space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200">
            <MapPin className="h-5 w-5" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-stone-900">
                Office Attendance Location
              </h2>
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  isConfigured
                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                    : "bg-amber-50 text-amber-700 border border-amber-200"
                }`}
              >
                {isConfigured ? "GPS Configured" : "Not Configured"}
              </span>
            </div>
          </div>
        </div>
        <Button
          type="button"
          variant="secondary"
          onClick={handleUseCurrentLocation}
          disabled={locating || saving || loading}
          className="text-xs"
        >
          <Navigation className="h-3.5 w-3.5 mr-1.5" />
          {locating ? "Capturing GPS..." : "Use Current Location"}
        </Button>
      </div>

      {error && <ErrorNotice message={error} />}
      {successMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              Office Name *
            </label>
            <Input
              placeholder="e.g., G2C Construction Head Office"
              value={officeName}
              onChange={(e) => setOfficeName(e.target.value)}
              disabled={loading || saving}
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              Attendance Radius (Meters) *
            </label>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={MIN_EMPLOYEE_ATTENDANCE_RADIUS_METERS}
                max={MAX_EMPLOYEE_ATTENDANCE_RADIUS_METERS}
                step="any"
                placeholder="e.g. 50, 100, 200, 500"
                value={radiusMeters}
                onChange={(e) => {
                  const val = e.target.value;
                  setRadiusMeters(val === "" ? "" : Number(val));
                }}
                disabled={loading || saving || !canManageSettings}
                required
                className="flex-1"
              />
              <span className="text-xs text-stone-600 font-medium shrink-0">meters</span>
            </div>
            {radiusMeters !== "" && Number(radiusMeters) < MIN_EMPLOYEE_ATTENDANCE_RADIUS_METERS && (
              <p role="alert" className="mt-1 text-xs text-red-700">{MIN_EMPLOYEE_ATTENDANCE_RADIUS_MESSAGE}</p>
            )}
            <p className="text-[11px] text-stone-500 mt-1">
              Shared geofence radius for company office and all assigned project sites.
            </p>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-stone-700 mb-1">
            Office Address *
          </label>
          <Input
            placeholder="Enter full office street address, city, state, PIN"
            value={officeAddress}
            onChange={(e) => setOfficeAddress(e.target.value)}
            disabled={loading || saving}
            required
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              Latitude *
            </label>
            <Input
              type="number"
              step="any"
              placeholder="e.g., 13.082680"
              value={latitude}
              onChange={(e) => setLatitude(e.target.value)}
              disabled={loading || saving}
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              Longitude *
            </label>
            <Input
              type="number"
              step="any"
              placeholder="e.g., 80.270718"
              value={longitude}
              onChange={(e) => setLongitude(e.target.value)}
              disabled={loading || saving}
              required
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          <p className="text-xs text-stone-500">
            Employees must be within{" "}
            <strong className="text-stone-700">{radiusMeters} meters</strong> of these coordinates or their assigned project site to mark self-attendance.
          </p>
          <Button type="submit" disabled={loading || saving}>
            <Save className="h-4 w-4 mr-1.5" />
            {saving ? "Saving..." : "Save Office Location"}
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function AdminSettingsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { user } = useAuth();

  return (
    <div className="space-y-8 max-w-7xl mx-auto">
      {!embedded && (
        <div>
          <nav className="mb-2 flex items-center gap-1.5 text-xs text-[#69768B]">
            <Link to="/settings" className="hover:text-[#345CF4] transition-colors font-medium">
              Settings
            </Link>
            <span>/</span>
            <span className="text-[#17243B] font-semibold">Office & Admin Settings</span>
          </nav>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">
            Office & Admin Settings
          </h1>
        </div>
      )}

      {user?.role === "SUPER_ADMIN" && <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Card className="p-6 bg-white shadow-sm space-y-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-stone-100 text-stone-700">
              <Server className="h-4 w-4" />
            </span>
            <h2 className="text-base font-semibold text-stone-900">
              System Environment
            </h2>
          </div>
          <div className="space-y-2 text-sm text-stone-600">
            <div className="flex items-center justify-between border-b border-stone-100 pb-2">
              <span className="text-stone-500">Environment</span>
              <span className="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700">
                Development
              </span>
            </div>
            <div className="flex items-center justify-between border-b border-stone-100 pb-2">
              <span className="text-stone-500">Database Binding</span>
              <span className="font-mono text-xs text-stone-700">DB (Cloudflare D1)</span>
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-stone-500">Storage Binding</span>
              <span className="font-mono text-xs text-stone-700">DOCUMENTS (R2)</span>
            </div>
          </div>
        </Card>

        <Card className="p-6 bg-white shadow-sm space-y-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-stone-100 text-stone-700">
              <Lock className="h-4 w-4" />
            </span>
            <h2 className="text-base font-semibold text-stone-900">
              Access Control & Permissions
            </h2>
          </div>
          <div className="space-y-2 text-sm text-stone-600">
            <div className="flex items-center justify-between border-b border-stone-100 pb-2">
              <span className="text-stone-500">Current Role</span>
              <span className="inline-flex items-center rounded-full bg-purple-50 px-2.5 py-0.5 text-xs font-medium text-purple-700">
                {user?.role}
              </span>
            </div>
            <div className="flex items-center justify-between border-b border-stone-100 pb-2">
              <span className="text-stone-500">Authenticated Email</span>
              <span className="font-mono text-xs text-stone-700">{user?.email}</span>
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-stone-500">Permission Level</span>
              <span className="text-xs font-semibold text-emerald-700">Full Administrative Access</span>
            </div>
          </div>
        </Card>
      </div>}

      {user?.role === "SUPER_ADMIN" && (
        <Card className="p-6 bg-white shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#345CF4]/10 text-[#345CF4] flex-shrink-0">
              <Sliders className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-semibold text-stone-900">
                Align Sidebar Navigation
              </h2>
            </div>
          </div>
          <Link to="/settings/align-sidebar" className="self-start sm:self-auto flex-shrink-0">
            <Button variant="secondary" className="border-stone-300 hover:bg-stone-50">
              Configure Alignment
            </Button>
          </Link>
        </Card>
      )}

      {!embedded && <CompanyBrandingSection />}

      <AttendanceSettingsSection />

      <OfficeAttendanceLocationSection />

      <div className="space-y-4">
        <DataManagementSection />
      </div>
    </div>
  );
}

