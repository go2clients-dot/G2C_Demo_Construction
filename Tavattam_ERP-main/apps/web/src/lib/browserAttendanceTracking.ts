import { hasValidGpsCoordinates, sampleLocation, type CapturedPoint, type EmployeeTrackingInterruption, type SamplingState } from "@tavattam/shared";
import { api, ApiClientError } from "./api";

const path = "/employee-tracking/browser";
const uploadInterval = 4_000;
const queueLimit = 120;
export const trackingPunchStarted = "tavattam:browser-tracking-started";
export const trackingPunchEnded = "tavattam:browser-tracking-ended";
export const trackingSignedOut = "tavattam:browser-tracking-signed-out";

export function notifyTrackingPunch(eligible?: boolean, attendanceId?: string | null) {
  if (eligible && attendanceId) window.dispatchEvent(new CustomEvent(trackingPunchStarted, { detail: attendanceId }));
}

export function notifyTrackingPunchEnded() {
  window.dispatchEvent(new Event(trackingPunchEnded));
}

export type TrackingConsent = { attendanceId: string; sessionId?: string; resume?: boolean };
export type BrowserTrackingWork =
  | { attendanceId: string; state: "READY"; resume?: boolean }
  | { attendanceId: string; state: "EXPO_OWNED" | "BROWSER_OWNED" | "STOPPED" };

export function getBrowserTrackingContext(signal: AbortSignal) {
  return api<{ work: BrowserTrackingWork | null }>(`${path}/context`, { signal, cache: "no-store" });
}
export type BrowserTrackingStatus = "GPS Tracking Active" | "Acquiring Location" | "Location Permission Required" |
  "Tracking Consent Required" | "Tracking is running in the Expo app" | "Tracking is assigned to another browser session" |
  "GPS is unavailable in this browser" | "This browser cannot coordinate tracking across tabs" | "GPS Signal Weak" | "Synchronization Pending" | "Tracking Interrupted" | "Tracking Stopped" | "Tracking in another tab";

type Grant = { sessionId: string; attendanceId: string; permit: string; allowedFrom: number; expiresAt: number };
type Sync = { active: boolean; grant?: Grant | null };
type Observation = { permit: string; point: CapturedPoint };

export function browserTrackingEnabled() {
  return !("__TAVATTAM_NATIVE_APP__" in window) && !("ReactNativeWebView" in window);
}

export const trackingConsentKey = (userId: string) => `tavattam.browser-tracking:${userId}`;

export function readTrackingConsent(userId: string): TrackingConsent | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(trackingConsentKey(userId)) || "null");
    if (!value || typeof value !== "object" || !("attendanceId" in value) || typeof value.attendanceId !== "string") return null;
    const sessionId = "sessionId" in value && typeof value.sessionId === "string" ? value.sessionId : undefined;
    return { attendanceId: value.attendanceId, sessionId, resume: "resume" in value && value.resume === true };
  } catch { return null; }
}

export function writeTrackingConsent(userId: string, value?: TrackingConsent) {
  try {
    if (value) localStorage.setItem(trackingConsentKey(userId), JSON.stringify(value));
    else localStorage.removeItem(trackingConsentKey(userId));
  } catch { /* Tracking is still available for this document when storage is disabled. */ }
}

export function withdrawBrowserTracking(sessionId: string) {
  return api(`${path}/withdraw`, { method: "POST", body: JSON.stringify({ sessionId }), keepalive: true });
}

function trackingGrant(value: Grant | null | undefined, attendanceId: string): Grant | undefined {
  if (value?.attendanceId !== attendanceId || !value.sessionId?.startsWith("browser:") ||
      typeof value.permit !== "string" || !Number.isSafeInteger(value.allowedFrom) ||
      !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= value.allowedFrom ||
      value.expiresAt - value.allowedFrom > 180_000 || value.expiresAt <= Date.now()) return;
  return value;
}

export function runBrowserAttendanceTracking({ userId, consent, onAuthorized, onStatus }: {
  userId: string;
  consent: TrackingConsent;
  onAuthorized: (sessionId: string) => void;
  onStatus: (status: BrowserTrackingStatus) => void;
}) {
  let grant: Grant | undefined;
  let authorizedSessionId = consent.sessionId;
  let endRun: (() => void) | undefined;
  let acquiringLock = false;
  let syncNow: (() => void) | undefined;
  let retryTimer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  let ended = false;
  let permissionDenied = false;
  let lastSample: SamplingState | undefined;
  let lastValidAt = 0;
  let lastAttempt = 0;
  let gapBeforeNextPoint = Boolean(authorizedSessionId);
  let interruption: EmployeeTrackingInterruption | undefined;
  // Coordinates and signed permits stay only in memory, scoped to this document and work session.
  const queue: Observation[] = [];
  const visible = () => document.visibilityState === "visible";

  const deactivate = (status: BrowserTrackingStatus) => {
    endRun?.();
    if (ended) clearInterval(retryTimer);
    if (!disposed) onStatus(status);
  };

  function acquire() {
    if (disposed || ended || permissionDenied || acquiringLock || endRun || !visible()) return;
    if (!navigator.geolocation) {
      onStatus("GPS is unavailable in this browser");
      return;
    }
    if (!navigator.locks?.request) {
      onStatus("This browser cannot coordinate tracking across tabs");
      return;
    }
    acquiringLock = true;
    void navigator.locks.request(trackingConsentKey(userId), { ifAvailable: true }, async lock => {
      acquiringLock = false;
      if (disposed || ended || permissionDenied || !visible()) return;
      if (!lock) {
        onStatus("Tracking in another tab");
        return;
      }

      const controller = new AbortController();
      let release: () => void = () => {};
      const untilReleased = new Promise<void>(resolve => { release = resolve; });
      const live = () => !controller.signal.aborted && visible() && !ended;
      let watcher: number | undefined;
      let expiry: ReturnType<typeof setTimeout> | undefined;
      let busy = false;
      let permission: PermissionStatus | undefined;
      let validated = false;
      let firstFlush = true;
      const stopWatch = () => {
        if (watcher !== undefined) navigator.geolocation.clearWatch(watcher);
        watcher = undefined;
        clearTimeout(expiry);
      };
      const onPermission = () => {
        if (permission?.state === "denied") denyLocation();
      };
      endRun = () => {
        if (watcher !== undefined || lastSample) gapBeforeNextPoint = true;
        lastSample = undefined;
        lastValidAt = 0;
        stopWatch();
        permission?.removeEventListener("change", onPermission);
        clearInterval(tick);
        controller.abort();
        endRun = undefined;
        syncNow = undefined;
        release();
      };

      function denyLocation() {
        permissionDenied = true;
        interruption = "PERMISSION_DENIED";
        stopWatch();
        onStatus("Location Permission Required");
        // Notify the server of the interruption before releasing this tab's lock.
        if (grant) void cycle(true);
        else endRun?.();
      }

      function startWatch() {
        if (!live() || !validated || !grant || permissionDenied || watcher !== undefined || Date.now() >= grant.expiresAt) return;
        onStatus(queue.length ? "Synchronization Pending" : "Acquiring Location");
        watcher = navigator.geolocation.watchPosition((fix) => {
          const current = grant;
          const now = Date.now();
          if (!live() || permissionDenied || !current || now >= current.expiresAt ||
              !Number.isSafeInteger(fix.timestamp) || fix.timestamp < current.allowedFrom || fix.timestamp > now ||
              now - fix.timestamp > 15_000) return;
          const { latitude, longitude, accuracy, speed, heading } = fix.coords;
          if (!hasValidGpsCoordinates(latitude, longitude) || !Number.isFinite(accuracy) || accuracy <= 0 || accuracy > 45) {
            onStatus("GPS Signal Weak");
            return;
          }
          const result = sampleLocation({
            latitude, longitude, accuracyMeters: accuracy, capturedAt: fix.timestamp,
            speed: speed ?? undefined, heading: heading ?? undefined,
          }, lastSample);
          if (result.state === lastSample) return;
          lastSample = result.state;
          lastValidAt = fix.timestamp;
          interruption = undefined;
          if (result.point) {
            const overflow = queue.length === queueLimit;
            if (overflow) {
              queue.shift();
              if (queue[0]) queue[0].point.gapBefore = true;
              interruption = "OFFLINE_QUEUE_FULL";
            }
            queue.push({ permit: current.permit, point: { ...result.point, ...(gapBeforeNextPoint && { gapBefore: true }) } });
            gapBeforeNextPoint = false;
          }
          onStatus(navigator.onLine ? "GPS Tracking Active" : "Synchronization Pending");
          if (firstFlush && queue.length) void cycle(true);
        }, error => {
          if (!live()) return;
          if (error.code === 1) denyLocation();
          else {
            interruption = error.code === 2 ? "LOCATION_DISABLED" : "STALE";
            onStatus("GPS Signal Weak");
          }
        }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 });
      }

      function scheduleExpiry() {
        clearTimeout(expiry);
        if (!grant) return;
        expiry = setTimeout(() => {
          stopWatch();
          validated = false;
          gapBeforeNextPoint = true;
          lastSample = undefined;
          lastValidAt = 0;
          onStatus(queue.length ? "Synchronization Pending" : "Tracking Interrupted");
          void cycle(true);
        }, Math.max(0, grant.expiresAt - Date.now()));
      }

      async function cycle(force = false) {
        if (!live() || busy) return;
        if (!navigator.onLine) {
          onStatus(permissionDenied ? "Location Permission Required" : "Synchronization Pending");
          if (permissionDenied) endRun?.();
          return;
        }
        if (!force && Date.now() - lastAttempt < (queue.length ? uploadInterval : 45_000)) return;
        busy = true;
        lastAttempt = Date.now();
        const request = new AbortController();
        const abortRequest = () => request.abort();
        controller.signal.addEventListener("abort", abortRequest, { once: true });
        const timeout = setTimeout(abortRequest, 8_000);
        const { signal } = request;
        try {
          if (!grant) {
            const { grant: issued } = await api<{ grant: Grant | null }>(`${path}/authorize`, {
              method: "POST", signal, body: JSON.stringify({
                attendanceId: consent.attendanceId, resume: Boolean(authorizedSessionId || consent.resume), consent: true,
              }),
            });
            if (!live()) return;
            grant = trackingGrant(issued, consent.attendanceId);
            if (!grant) {
              ended = true;
              deactivate("Tracking Stopped");
              return;
            }
            authorizedSessionId = grant.sessionId;
            onAuthorized(grant.sessionId);
          } else {
            const token = queue[0]?.permit ?? grant.permit;
            const batch: CapturedPoint[] = [];
            for (const entry of queue.slice(0, 50)) {
              if (entry.permit !== token) break;
              batch.push(entry.point);
            }
            if (!interruption && lastValidAt && Date.now() - lastValidAt > 90_000 && !gapBeforeNextPoint) {
              interruption = "STALE";
              onStatus("GPS Signal Weak");
            }
            const result = await api<Sync>(`${path}/sync`, {
              method: "POST", signal, headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({
                points: batch, interruption,
                ...(token === grant.permit && lastValidAt >= grant.allowedFrom && lastValidAt < grant.expiresAt && { heartbeatAt: lastValidAt }),
              }),
            });
            if (!live()) return;
            firstFlush = false;
            const acknowledged = new Set(batch);
            // Collection continues while a batch is in flight. Remove only acknowledged entries.
            const remaining = queue.filter(entry => !acknowledged.has(entry.point));
            queue.splice(0, queue.length, ...remaining);
            if (!result.active) {
              ended = true;
              queue.length = 0;
              deactivate("Tracking Stopped");
              return;
            }
            const renewed = trackingGrant(result.grant, consent.attendanceId);
            if (renewed?.sessionId === grant.sessionId && renewed.allowedFrom >= grant.allowedFrom) grant = renewed;
          }
          if (permissionDenied) {
            endRun?.();
            return;
          }
          validated = true;
          if (grant.expiresAt > Date.now()) {
            scheduleExpiry();
            startWatch();
            if (lastValidAt && !interruption) onStatus(queue.length ? "Synchronization Pending" : "GPS Tracking Active");
          }
        } catch (error) {
          if (!live()) return;
          if (permissionDenied) endRun?.();
          else if (error instanceof ApiClientError && [401, 403].includes(error.status)) {
            ended = true;
            queue.length = 0;
            deactivate("Tracking Stopped");
          } else {
            onStatus(queue.length ? "Synchronization Pending" : "Tracking Interrupted");
          }
        } finally {
          clearTimeout(timeout);
          controller.signal.removeEventListener("abort", abortRequest);
          busy = false;
          if (permissionDenied && live()) endRun?.();
        }
      }

      syncNow = () => void cycle(true);
      const tick = setInterval(() => void cycle(), uploadInterval);
      // Subscribe before collection so an already-denied permission never starts a watcher.
      try {
        permission = await navigator.permissions?.query({ name: "geolocation" });
      } catch { /* Some browsers only expose the geolocation permission prompt. */ }
      if (live()) {
        permission?.addEventListener("change", onPermission);
        if (permission?.state === "denied") {
          denyLocation();
        } else {
          if (interruption === "PERMISSION_DENIED") interruption = "PROVIDER_INTERRUPTED";
          void cycle(true);
        }
      } else permission?.removeEventListener("change", onPermission);
      await untilReleased;
    }).catch(() => {
      acquiringLock = false;
      if (!disposed) onStatus("Tracking Interrupted");
    });
  }

  function onVisibility() {
    if (visible()) {
      permissionDenied = false;
      acquire();
    } else if (endRun) {
      interruption = "PROVIDER_INTERRUPTED";
      deactivate("Tracking Interrupted");
    }
  }

  const onPageHide = () => {
    if (!endRun) return;
    interruption = "PROVIDER_INTERRUPTED";
    deactivate("Tracking Interrupted");
  };
  const onOnline = () => {
    if (syncNow) syncNow();
    else acquire();
  };
  retryTimer = setInterval(acquire, 2_000);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onVisibility);
  window.addEventListener("online", onOnline);
  acquire();
  return {
    retry() {
      endRun?.();
      permissionDenied = false;
      ended = false;
      lastAttempt = 0;
      acquire();
    },
    dispose() {
      disposed = true;
      endRun?.();
      queue.length = 0;
      clearInterval(retryTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onVisibility);
      window.removeEventListener("online", onOnline);
    },
  };
}
