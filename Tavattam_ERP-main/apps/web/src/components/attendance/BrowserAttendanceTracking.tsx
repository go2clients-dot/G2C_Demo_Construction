import { useEffect, useRef, useState } from "react";
import { LocateFixed } from "lucide-react";
import { useAuth } from "../../auth";
import { sessionInvalidatedEvent } from "../../lib/api";
import {
  browserTrackingEnabled, getBrowserTrackingContext, readTrackingConsent, runBrowserAttendanceTracking, trackingConsentKey,
  trackingPunchEnded, trackingPunchStarted, trackingSignedOut, withdrawBrowserTracking, writeTrackingConsent,
  type BrowserTrackingStatus, type BrowserTrackingWork, type TrackingConsent,
} from "../../lib/browserAttendanceTracking";
import { Button, Dialog } from "../ui";

type NativeDiagnostics = {
  generatedAt: number;
  appVersion: string;
  versionCode: number;
  permissions: { foreground: boolean; precise: boolean; background: boolean; services: boolean; batteryOptimization: "unknown" };
  tracking: { providerRunning: boolean; authorizationActive: boolean; interruption?: string; pendingPoints: number; lastCapturedAt?: number; lastSynchronizedAt?: number };
  counts: { providerCallbacks: number; acceptedPoints: number; rejectedPoints: number; adaptiveSkips: number; synchronizedBatches: number; synchronizedPoints: number };
  events: { lastProviderCallbackAt?: number; lastAcceptedAt?: number; lastSynchronizedAt?: number };
  rejectedByReason: Record<string, number>;
  recentErrors: Array<{ at: number; kind: string; httpStatus?: number }>;
  recentInterruptions: Array<{ at: number; kind: string }>;
};

const nativeWindow = () => window as Window & {
  __TAVATTAM_NATIVE_APP__?: unknown;
  ReactNativeWebView?: { postMessage(message: string): void };
};

function NativeTrackingDiagnostics() {
  const [report, setReport] = useState<NativeDiagnostics>();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const request = () => nativeWindow().ReactNativeWebView?.postMessage(JSON.stringify({
    type: "TRACKING_DIAGNOSTICS_REQUEST", origin: window.location.origin,
  }));
  useEffect(() => {
    const onReport = (event: Event) => {
      const detail = (event as CustomEvent<NativeDiagnostics>).detail;
      if (detail?.tracking && detail?.counts) setReport(detail);
    };
    window.addEventListener("tavattam:native-tracking-diagnostics", onReport);
    return () => window.removeEventListener("tavattam:native-tracking-diagnostics", onReport);
  }, []);
  const copy = async () => {
    if (!report) return;
    const text = JSON.stringify(report, null, 2);
    try { await navigator.clipboard.writeText(text); }
    catch {
      const input = document.createElement("textarea"); input.value = text; input.style.position = "fixed";
      document.body.appendChild(input); input.select(); document.execCommand("copy"); input.remove();
    }
    setMessage("Sanitized diagnostics copied.");
  };
  const clear = () => {
    nativeWindow().ReactNativeWebView?.postMessage(JSON.stringify({
      type: "TRACKING_DIAGNOSTICS_CLEAR", origin: window.location.origin,
    }));
    setReport(undefined); setMessage("Diagnostics cleared.");
  };
  const openSettings = () => nativeWindow().ReactNativeWebView?.postMessage(JSON.stringify({
    type: "OPEN_LOCATION_SETTINGS", origin: window.location.origin,
  }));
  const statusWarning = report && (!report.permissions.foreground || !report.permissions.background || !report.permissions.services);
  return <div className="mb-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-semibold text-slate-800">Native tracking</span>
      <Button type="button" variant="secondary" className="h-7 px-2 text-xs" onClick={() => { setOpen(true); request(); }}>Tracking Diagnostics</Button>
      {statusWarning && <span role="alert" className="text-amber-700">Your administrator may not receive your location until location access is restored.</span>}
    </div>
    {open && report && <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
        <span>App {report.appVersion} ({report.versionCode})</span><span>Provider {report.tracking.providerRunning ? "running" : "stopped"}</span>
        <span>Queued {report.tracking.pendingPoints}</span><span>Synced {report.counts.synchronizedPoints}</span>
        <span>Callbacks {report.counts.providerCallbacks}</span><span>Accepted {report.counts.acceptedPoints}</span>
        <span>Rejected {report.counts.rejectedPoints}</span><span>Sampling skips {report.counts.adaptiveSkips}</span>
      </div>
      <div>Permissions: foreground {report.permissions.foreground ? "OK" : "required"}, precise {report.permissions.precise ? "OK" : "required"}, background {report.permissions.background ? "OK" : "required"}, GPS {report.permissions.services ? "on" : "off"}.</div>
      <div>Last callback: {report.events.lastProviderCallbackAt ? new Date(report.events.lastProviderCallbackAt).toLocaleString() : "not available"}; last accepted: {report.events.lastAcceptedAt ? new Date(report.events.lastAcceptedAt).toLocaleString() : "not available"}; last sync: {report.events.lastSynchronizedAt ? new Date(report.events.lastSynchronizedAt).toLocaleString() : "not available"}.</div>
      {!!Object.keys(report.rejectedByReason).length && <div>Rejected: {Object.entries(report.rejectedByReason).map(([reason, count]) => `${reason.replace("rejected_", "")}: ${count}`).join(", ")}</div>}
      {report.tracking.interruption && <div>Interruption: {report.tracking.interruption}</div>}
      {statusWarning && <div className="flex gap-2"><Button type="button" variant="secondary" className="h-7 px-2 text-xs" onClick={openSettings}>Enable Location / Open Settings</Button><Button type="button" variant="ghost" className="h-7 px-2 text-xs" onClick={request}>Check Again</Button></div>}
      {!!report.recentErrors.length && <div>Recent sync errors: {report.recentErrors.map((error) => error.kind).join(", ")}</div>}
      <div className="flex gap-2"><Button type="button" className="h-7 px-2 text-xs" onClick={() => void copy()}>Copy Diagnostics</Button><Button type="button" variant="ghost" className="h-7 px-2 text-xs" onClick={clear}>Clear Diagnostics</Button></div>
      {message && <div role="status">{message}</div>}
    </div>}
  </div>;
}

function EmployeeBrowserTracking({ userId }: { userId: string }) {
  const [consent, setConsent] = useState(() => readTrackingConsent(userId));
  const [pending, setPending] = useState<TrackingConsent>();
  const [available, setAvailable] = useState<TrackingConsent>();
  const declined = useRef<string>();
  const discovery = useRef<AbortController>();
  const discover = useRef<() => void>(() => {});
  const [status, setStatus] = useState<BrowserTrackingStatus>();
  const runtime = useRef<ReturnType<typeof runBrowserAttendanceTracking>>();
  const currentConsent = useRef<TrackingConsent | null>(consent);
  const attendanceId = consent?.attendanceId;

  useEffect(() => {
    if (!attendanceId) return;
    const initial = currentConsent.current;
    if (!initial) return;
    const tracker = runBrowserAttendanceTracking({
      userId, consent: initial, onStatus: setStatus,
      onAuthorized(sessionId) {
        const existing = currentConsent.current;
        if (existing?.attendanceId !== attendanceId) return;
        currentConsent.current = { attendanceId, sessionId };
        writeTrackingConsent(userId, currentConsent.current);
      },
    });
    runtime.current = tracker;
    return () => {
      tracker.dispose();
      if (runtime.current === tracker) runtime.current = undefined;
    };
  }, [attendanceId, userId]);

  useEffect(() => {
    const stop = () => {
      discovery.current?.abort();
      discovery.current = undefined;
      runtime.current?.dispose();
      runtime.current = undefined;
      currentConsent.current = null;
      writeTrackingConsent(userId);
      setConsent(null);
      setPending(undefined);
      setAvailable(undefined);
      setStatus("Tracking Stopped");
    };
    const onPunch = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail;
      if (typeof id !== "string" || currentConsent.current?.attendanceId === id) return;
      stop();
      const work = { attendanceId: id };
      setAvailable(work);
      setPending(work);
      setStatus("Tracking Consent Required");
    };
    const applyContext = (work: BrowserTrackingWork | null) => {
      if (!work || work.state !== "READY") {
        if (currentConsent.current) stop();
        setAvailable(undefined);
        setPending(undefined);
        if (work) setStatus(work.state === "EXPO_OWNED" ? "Tracking is running in the Expo app" :
          work.state === "BROWSER_OWNED" ? "Tracking is assigned to another browser session" : "Tracking Stopped");
        else setStatus(undefined);
        return;
      }
      if (currentConsent.current?.attendanceId === work.attendanceId) return;
      if (currentConsent.current) stop();
      const candidate = { attendanceId: work.attendanceId, resume: work.resume };
      setAvailable(candidate);
      setStatus("Tracking Consent Required");
      if (declined.current !== work.attendanceId) setPending(candidate);
    };
    const checkContext = () => {
      if (document.visibilityState !== "visible" || discovery.current) return;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 8_000);
      discovery.current = controller;
      void getBrowserTrackingContext(controller.signal).then(({ work }) => {
        if (!controller.signal.aborted) applyContext(work);
      }).catch(() => {
        if (discovery.current === controller && !currentConsent.current) setStatus("Tracking Interrupted");
      }).finally(() => {
        window.clearTimeout(timeout);
        if (discovery.current === controller) discovery.current = undefined;
      });
    };
    discover.current = checkContext;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== trackingConsentKey(userId)) return;
      const existing = readTrackingConsent(userId);
      currentConsent.current = existing;
      if (!existing) runtime.current?.dispose();
      setConsent(existing);
      if (!existing && event.oldValue) {
        try { declined.current = JSON.parse(event.oldValue).attendanceId; } catch { /* Ignore malformed local state. */ }
      }
      setPending(undefined);
      if (!existing) {
        setAvailable(undefined);
        setStatus("Tracking Stopped");
      }
    };
    const invalidate = () => {
      discovery.current?.abort();
      discovery.current = undefined;
      runtime.current?.dispose();
    };
    window.addEventListener("focus", checkContext);
    window.addEventListener("online", checkContext);
    document.addEventListener("visibilitychange", checkContext);
    checkContext();
    window.addEventListener(trackingPunchStarted, onPunch);
    window.addEventListener(trackingPunchEnded, stop);
    window.addEventListener(trackingSignedOut, stop);
    window.addEventListener(sessionInvalidatedEvent, invalidate);
    window.addEventListener("storage", onStorage);
    return () => {
      discovery.current?.abort();
      discovery.current = undefined;
      window.removeEventListener("focus", checkContext);
      window.removeEventListener("online", checkContext);
      document.removeEventListener("visibilitychange", checkContext);
      window.removeEventListener(trackingPunchStarted, onPunch);
      window.removeEventListener(trackingPunchEnded, stop);
      window.removeEventListener(trackingSignedOut, stop);
      window.removeEventListener(sessionInvalidatedEvent, invalidate);
      window.removeEventListener("storage", onStorage);
    };
  }, [userId]);

  const accept = () => {
    if (!pending) return;
    const value = pending;
    currentConsent.current = value;
    writeTrackingConsent(userId, value);
    setConsent(value);
    setPending(undefined);
    setStatus("Acquiring Location");
  };

  const dismiss = () => {
    if (pending) declined.current = pending.attendanceId;
    setPending(undefined);
  };

  const withdraw = () => {
    declined.current = currentConsent.current?.attendanceId;
    const sessionId = currentConsent.current?.sessionId;
    window.dispatchEvent(new Event(trackingPunchEnded));
    if (sessionId) void withdrawBrowserTracking(sessionId).catch(() => {});
  };

  return <>
    {!!status && <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
      <LocateFixed aria-hidden="true" className={`size-4 ${status === "GPS Tracking Active" ? "text-emerald-600" : "text-slate-500"}`} />
      <span role="status" className="flex-1 font-medium">{status}</span>
      {["Tracking Consent Required", "Tracking Interrupted", "Location Permission Required", "GPS Signal Weak",
        "Tracking is running in the Expo app", "Tracking is assigned to another browser session"].includes(status) &&
        <Button type="button" variant="secondary" className="h-7 px-2 text-xs" onClick={() => {
          if (runtime.current) runtime.current.retry();
          else if (available) setPending(available);
          else discover.current();
        }}>
          Resume Tracking
        </Button>}
      {status === "This browser cannot coordinate tracking across tabs" && <p className="w-full">Open the ERP in an updated browser or use the Expo app.</p>}
      {status === "GPS is unavailable in this browser" && <p className="w-full">Use the secure ERP website in a browser with location access.</p>}
      {status === "Location Permission Required" && <p className="w-full">Allow location access in this site’s browser settings, then select Resume Tracking.</p>}
      {consent && status !== "Tracking Stopped" && <Button type="button" variant="ghost" className="h-7 px-2 text-xs" onClick={withdraw}>
        Stop Tracking
      </Button>}
    </div>}
    <Dialog open={Boolean(pending)} title="GPS tracking during attendance" onClose={dismiss} className="max-w-sm">
      <p className="text-sm text-slate-700">Allow G2C Construction to record your location during this authorized attendance session. Keep the ERP open and active. Your browser may pause tracking when you switch apps or lock your phone.</p>
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={dismiss}>Not now</Button>
        <Button type="button" onClick={accept}>Allow Tracking</Button>
      </div>
    </Dialog>
  </>;
}

export function BrowserAttendanceTracking() {
  const { user, plan, loading } = useAuth();
  if (loading || !user?.employeeId || user.role === "CLIENT" || user.mustChangePassword ||
      !plan?.valid || !plan.features.includes("employee_tracking") || !plan.features.includes("employee_attendance_automation")) return null;
  if (!browserTrackingEnabled()) return <NativeTrackingDiagnostics />;
  return <EmployeeBrowserTracking key={user.id} userId={user.id} />;
}
