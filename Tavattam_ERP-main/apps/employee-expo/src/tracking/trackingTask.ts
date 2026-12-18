import { Alert, AppState, PermissionsAndroid, Platform } from "react-native";
import Constants from "expo-constants";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { getBaseApiUrl } from "../api/client";
import { authorizeAttendanceTrackingApi } from "../api/endpoints";
import { trackingStorage } from "../storage/secureStore";
import {
  classifyCapturedPoint, parseTrackingGrant, selectCapturedPoints, TrackingQueue,
  type CapturedPoint, type TrackingGrant, type TrackingInterruption,
} from "./trackingQueue";
import { clearTrackingDiagnostics, readTrackingDiagnostics, recordTrackingDiagnostic, TRACKING_DIAGNOSTICS_KEY, type TrackingDiagnostic, type TrackingDiagnosticKind, type TrackingDiagnosticsReport } from "./trackingDiagnostics";

import { providerInterval, sampleLocation, type SamplingState } from "./adaptiveSampling";

export const LOCATION_BACKGROUND_TASK = "g2c-construction-background-location-task";
const STATE_KEY = "tracking_mobile_state";
const CONSENT_KEY = "tracking_native_attendance_consent";
type NativeConsent = { employeeId: string; attendanceId: string; sessionId?: string };
let recovering: string | null = null;
const queue = new TrackingQueue(trackingStorage);
let work: Promise<unknown> = Promise.resolve();
let generation = 0;
let syncingUntil = 0;

type TrackingState = {
  grant: TrackingGrant;
  lastCapturedAt: number;
  lastQueuedFix?: CapturedPoint;
  lastStationaryEvidenceAt?: number;
  lastSyncAt: number;
  lastSyncAttemptAt?: number;
  sampling?: SamplingState;
  providerStartedAt?: number;
  providerIntervalSeconds?: number;
  accepted: boolean;
  interruption?: TrackingInterruption;
};
type SyncResult = { active: boolean; grant: TrackingGrant | null };
export type TrackingStatus = { label: string; active: boolean; retry?: boolean };
export type TrackingDisplayState = "Not Started" | "Starting" | "Live" | "Waiting for GPS" | "Offline — Points Queued" |
  "Synchronizing" | "Permission Required" | "Interrupted" | "Authorization Expired" | "Stopped";
export type TrackingStatusDetails = {
  state: TrackingDisplayState;
  running: boolean;
  lastCapturedAt?: number;
  lastSynchronizedAt?: number;
  pendingPoints: number;
  interruption?: TrackingInterruption;
  diagnostics: TrackingDiagnostic[];
};
let status: TrackingStatus = { label: "", active: false };
const listeners = new Set<(status: TrackingStatus) => void>();

function report(label: string, active: boolean, retry = false) {
  status = { label, active, retry };
  for (const listener of listeners) listener(status);
}

export function reportTrackingAuthorizationUnavailable(retry = false) {
  report("Tracking authorization is unavailable for this attendance session.", status.active, retry);
}

export function addTrackingStatusListener(listener: (status: TrackingStatus) => void) {
  listeners.add(listener);
  listener(status);
  return () => { listeners.delete(listener); };
}

export async function getTrackingStatusDetails(): Promise<TrackingStatusDetails> {
  const state = await loadState();
  const pendingPoints = await queue.pendingCount();
  const diagnostics = await readTrackingDiagnostics(trackingStorage);
  const running = await isTrackingActiveAsync();
  if (!state) return { state: "Stopped", running: false, pendingPoints, diagnostics };
  const label = status.label.toLowerCase();
  const displayState: TrackingDisplayState = label.includes("permission") ? "Permission Required"
    : label.includes("offline") ? "Offline — Points Queued"
    : label.includes("synchronizing") || label.includes("upload failed") ? "Synchronizing"
    : label.includes("authorization expired") ? "Authorization Expired"
    : state.interruption === "PERMISSION_DENIED" ? "Permission Required"
    : state.interruption === "STALE" ? "Waiting for GPS"
    : state.interruption ? "Interrupted"
    : running ? (state.lastCapturedAt ? "Live" : "Waiting for GPS")
    : state.accepted ? "Interrupted" : "Starting";
  return { state: displayState, running, lastCapturedAt: state.lastCapturedAt || undefined,
    lastSynchronizedAt: state.lastSyncAt || undefined, pendingPoints, interruption: state.interruption, diagnostics };
}

export async function getTrackingDiagnosticsReport(): Promise<TrackingDiagnosticsReport> {
  const state = await loadState();
  const diagnostics = await readTrackingDiagnostics(trackingStorage);
  const foreground = await Location.getForegroundPermissionsAsync();
  const background = await Location.getBackgroundPermissionsAsync();
  const providerCallbacks = diagnostics.filter((entry) => entry.kind === "provider_received").reduce((total, entry) => total + (entry.count ?? 0), 0);
  const acceptedPoints = diagnostics.filter((entry) => entry.kind === "accepted").reduce((total, entry) => total + (entry.count ?? 0), 0);
  const rejectedPoints = diagnostics.filter((entry) => entry.kind.startsWith("rejected_") || entry.kind === "outside_authorization")
    .reduce((total, entry) => total + (entry.count ?? 1), 0);
  const adaptiveSkips = diagnostics.filter((entry) => entry.kind === "adaptive_skipped").reduce((total, entry) => total + (entry.count ?? 1), 0);
  const synchronizedPoints = diagnostics.filter((entry) => entry.kind === "sync_succeeded").reduce((total, entry) => total + (entry.batchSize ?? 0), 0);
  const rejectedByReason = Object.fromEntries(diagnostics.filter((entry) => entry.kind.startsWith("rejected_") || entry.kind === "outside_authorization")
    .reduce((map, entry) => map.set(entry.kind, (map.get(entry.kind) ?? 0) + (entry.count ?? 1)), new Map<string, number>()));
  const interruptions = new Set<TrackingDiagnosticKind>(["permission_denied", "location_disabled", "provider_interrupted", "authorization_expired"]);
  return {
    generatedAt: Date.now(),
    appVersion: Constants.expoConfig?.version ?? "unknown",
    versionCode: Constants.expoConfig?.android?.versionCode ?? 0,
    permissions: {
      foreground: foreground.granted,
      precise: foreground.granted && (foreground as typeof foreground & { accuracy?: string }).accuracy !== "coarse",
      background: background.granted,
      services: await Location.hasServicesEnabledAsync(),
      batteryOptimization: "unknown",
    },
    tracking: {
      providerRunning: await isTrackingActiveAsync(),
      authorizationActive: Boolean(state && Date.now() < state.grant.expiresAt),
      interruption: state?.interruption,
      pendingPoints: await queue.pendingCount(),
      lastCapturedAt: state?.lastCapturedAt || undefined,
      lastSynchronizedAt: state?.lastSyncAt || undefined,
    },
    counts: {
      providerCallbacks, acceptedPoints, rejectedPoints, adaptiveSkips,
      synchronizedBatches: diagnostics.filter((entry) => entry.kind === "sync_succeeded").length,
      synchronizedPoints,
    },
    events: {
      lastProviderCallbackAt: [...diagnostics].reverse().find((entry) => entry.kind === "provider_received")?.at,
      lastAcceptedAt: [...diagnostics].reverse().find((entry) => entry.kind === "accepted")?.at,
      lastSynchronizedAt: [...diagnostics].reverse().find((entry) => entry.kind === "sync_succeeded")?.at,
    },
    rejectedByReason,
    recentErrors: diagnostics.filter((entry) => ["sync_failed", "api_rejected", "renewal_failed"].includes(entry.kind)).slice(-10)
      .map((entry) => ({ at: entry.at, kind: entry.kind, ...(entry.httpStatus !== undefined && { httpStatus: entry.httpStatus }) })),
    recentInterruptions: diagnostics.filter((entry) => interruptions.has(entry.kind)).slice(-10)
      .map((entry) => ({ at: entry.at, kind: entry.kind })),
  };
}

export function clearNativeTrackingDiagnostics() {
  return clearTrackingDiagnostics(trackingStorage);
}

function serialize<T>(action: () => Promise<T>): Promise<T> {
  const result = work.then(action);
  work = result.catch(() => undefined);
  return result;
}

async function loadState(): Promise<TrackingState | null> {
  const raw = await trackingStorage.get(STATE_KEY);
  return raw ? JSON.parse(raw) : null;
}

function saveState(state: TrackingState) {
  return trackingStorage.set(STATE_KEY, JSON.stringify(state));
}

async function requestSync(permit: string, points: CapturedPoint[], interruption?: TrackingInterruption, heartbeatAt?: number) {
  await recordTrackingDiagnostic(trackingStorage, "sync_started", { batchSize: points.length });
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 8_000);
  try {
    const response = await fetch(`${getBaseApiUrl().replace(/\/$/, "")}/mobile/employee-tracking/sync`, {
      method: "POST",
      credentials: "omit",
      headers: {
        Authorization: `Bearer ${permit}`, "Content-Type": "application/json", "X-App-Platform": Platform.OS,
        ...(Platform.OS === "android" && { "X-App-Version-Code": String(Constants.expoConfig?.android?.versionCode ?? 1) }),
      },
      body: JSON.stringify({ points, interruption, heartbeatAt }),
      signal: abort.signal,
    });
    if ([401, 403, 426].includes(response.status)) {
      await recordTrackingDiagnostic(trackingStorage, "api_rejected", { httpStatus: response.status, batchSize: points.length });
      return { failure: "rejected" as const, data: null };
    }
    if (!response.ok) {
      await recordTrackingDiagnostic(trackingStorage, "sync_failed", { httpStatus: response.status, batchSize: points.length });
      return { failure: "failed" as const, data: null };
    }
    const data = await response.json() as SyncResult;
    if (typeof data?.active !== "boolean") {
      await recordTrackingDiagnostic(trackingStorage, "sync_failed", { batchSize: points.length });
      return { failure: "failed" as const, data: null };
    }
    await recordTrackingDiagnostic(trackingStorage, "sync_succeeded", { batchSize: points.length });
    return { failure: null, data };
  } catch {
    await recordTrackingDiagnostic(trackingStorage, "sync_failed", { batchSize: points.length });
    return { failure: "offline" as const, data: null };
  } finally {
    clearTimeout(timeout);
  }
}

type SyncStatus = "active" | "closed" | "offline" | "failed" | "rejected";

function authorizationEnded(result: SyncStatus) {
  return result === "closed" || result === "rejected";
}

function stoppedLabel(result: SyncStatus) {
  return result === "rejected" ? "Tracking stopped. The server rejected the GPS upload or authorization check."
    : "Tracking stopped. The authorized session ended.";
}

async function reportCollection(state: TrackingState, result: SyncStatus) {
  const expectedGeneration = generation;
  const pending = await queue.pendingCount();
  if (expectedGeneration !== generation) return;
  const queued = pending ? ` ${pending} GPS ${pending === 1 ? "point" : "points"} awaiting sync.` : "";
  if (state.interruption) report(notices[state.interruption] + queued, true);
  else if (result === "failed") report("Synchronizing. GPS upload failed; retrying automatically." + queued, true);
  else if (result === "offline") report("Offline — points queued for synchronization." + queued, true);
  else if (pending) report("Tracking active." + queued, true);
  else report(state.lastCapturedAt ? "GPS points captured. Tracking is active." : "Tracking active. Waiting for a valid GPS fix.", true);
}

function heartbeatFor(state?: TrackingState) {
  if (state?.accepted && !state.interruption && state.grant.captureIntervalSeconds !== undefined &&
      state.lastCapturedAt >= state.grant.allowedFrom) return state.lastCapturedAt;
}

function applySyncResult(state: TrackingState, result: Awaited<ReturnType<typeof requestSync>>, now: number): SyncStatus {
  if (!result.data) return result.failure;
  if (!result.data.active) {
    void recordTrackingDiagnostic(trackingStorage, "authorization_expired");
    return "closed";
  }
  const renewed = parseTrackingGrant(result.data.grant, now);
  if (renewed && renewed.sessionId === state.grant.sessionId) state.grant = renewed;
  state.lastSyncAt = now;
  return "active";
}

async function flushQueue(state?: TrackingState): Promise<SyncStatus> {
  const now = Date.now();
  let currentStatus: SyncStatus | undefined;
  // Limit work per background wake. A current batch also serves as the liveness check.
  for (let batch = 0; batch < 3; batch++) {
    const next = await queue.next(now);
    if (!next) break;
    const currentPermit = state?.grant.permit === next.permit;
    const response = await requestSync(next.permit, next.points, currentPermit ? state?.interruption : undefined,
      currentPermit ? heartbeatFor(state) : undefined);
    if (state && currentPermit) currentStatus = applySyncResult(state, response, now);
    if (response.failure === "offline" || response.failure === "failed" || response.failure === "rejected") return response.failure;
    await queue.acknowledge(next.points.length);
  }
  return currentStatus ?? (state ? verifyState(state, now) : "active");
}

async function verifyState(state: TrackingState, now: number) {
  return applySyncResult(state, await requestSync(state.grant.permit, [], state.interruption, heartbeatFor(state)), now);
}

export async function isTrackingActiveAsync() {
  try { return await Location.hasStartedLocationUpdatesAsync(LOCATION_BACKGROUND_TASK); }
  catch { return false; }
}

async function stopProvider() {
  if (await isTrackingActiveAsync()) await Location.stopLocationUpdatesAsync(LOCATION_BACKGROUND_TASK).catch(() => undefined);
}

async function applyInterruption(state: TrackingState, interruption: TrackingInterruption) {
  state.interruption = interruption;
  await saveState(state);
  await requestSync(state.grant.permit, [], interruption);
}

async function renewTrackingGrant(state: TrackingState) {
  try {
    const response = await authorizeAttendanceTrackingApi(state.grant.attendanceId, true, state.grant.sessionId);
    const renewed = parseTrackingGrant(response.data?.grant, Date.now());
    if (renewed?.attendanceId === state.grant.attendanceId && renewed.sessionId === state.grant.sessionId) {
      state.grant = renewed;
      await recordTrackingDiagnostic(trackingStorage, "renewal_succeeded");
      return true;
    }
    await recordTrackingDiagnostic(trackingStorage, "renewal_failed", { httpStatus: response.status || undefined });
    return false;
  } catch {
    await recordTrackingDiagnostic(trackingStorage, "renewal_failed");
    return false;
  }
}

const notices = {
  PERMISSION_DENIED: "Allow foreground and background location to resume tracking.",
  LOCATION_DISABLED: "Turn on device location to resume tracking.",
  PROVIDER_INTERRUPTED: "Background location was interrupted. Set Battery usage to Unrestricted in App Settings, then tap Retry.",
  STALE: "Waiting for an accurate location update.",
  OFFLINE_QUEUE_FULL: "Offline location storage filled up. Older queued readings were discarded.",
} satisfies Record<TrackingInterruption, string>;

function permissionNotice(foregroundGranted: boolean) {
  return foregroundGranted ? "Background location permission is unavailable. Enable it in device settings."
    : "Location permission denied. Allow location access to resume tracking.";
}

async function currentPermissionNotice() {
  if (!(await Location.getForegroundPermissionsAsync()).granted) return permissionNotice(false);
  if (!(await Location.getBackgroundPermissionsAsync()).granted) return permissionNotice(true);
}

function trackingCaptureInterval(state: TrackingState) {
  if (!state.grant.adaptive) return state.grant.captureIntervalSeconds ?? state.grant.intervalSeconds;
  // Android's Expo foreground-service task cannot be reconfigured from a background callback.
  return Platform.OS === "android" ? (state.grant.captureIntervalSeconds ?? 1) : providerInterval(state.sampling?.motion);
}

function configureProvider(state: TrackingState, interval: number) {
  const timeInterval = interval * 1000;
  const stationary = state.grant.adaptive && Platform.OS === "ios" && interval === providerInterval("stationary");
  return Location.startLocationUpdatesAsync(LOCATION_BACKGROUND_TASK, {
    accuracy: state.grant.adaptive && !stationary ? Location.Accuracy.High : Location.Accuracy.Balanced,
    timeInterval,
    distanceInterval: 0,
    deferredUpdatesInterval: interval <= 2 ? 0 : timeInterval,
    ...(state.grant.captureIntervalSeconds !== undefined && { pausesUpdatesAutomatically: false }),
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: "G2C Demo Construction",
      notificationBody: "Live location tracking is active during your work session.",
      notificationColor: "#345CF4",
      killServiceOnDestroy: false,
    },
  });
}

async function retuneBackgroundProvider(state: TrackingState) {
  const interval = trackingCaptureInterval(state);
  if (!state.grant.adaptive || Platform.OS !== "ios" || state.providerIntervalSeconds === interval) return;
  try {
    await configureProvider(state, interval);
    state.providerIntervalSeconds = interval;
  } catch {
    // Keep the existing registration if Expo rejects the change.
  }
}

async function startProvider(state: TrackingState, expectedGeneration: number, askPermission: boolean) {
  if (AppState.currentState !== "active" || Date.now() >= state.grant.expiresAt || generation !== expectedGeneration) return;
  try {
    const servicesEnabled = await Location.hasServicesEnabledAsync();
    if (!servicesEnabled) {
      await recordTrackingDiagnostic(trackingStorage, "location_disabled");
      report(notices.LOCATION_DISABLED, false, true);
      await applyInterruption(state, "LOCATION_DISABLED");
      return;
    }
    const foreground = askPermission ? await Location.requestForegroundPermissionsAsync() : await Location.getForegroundPermissionsAsync();
    if (generation !== expectedGeneration) return;
    const background = foreground.granted
      ? (askPermission ? await Location.requestBackgroundPermissionsAsync() : await Location.getBackgroundPermissionsAsync())
      : null;
    if (generation !== expectedGeneration) return;
    if (!foreground.granted || !background?.granted) {
      await recordTrackingDiagnostic(trackingStorage, "permission_denied");
      report(permissionNotice(foreground.granted), false, true);
      await applyInterruption(state, "PERMISSION_DENIED");
      return;
    }

    if (Date.now() >= state.grant.expiresAt) {
      const result = await verifyState(state, Date.now());
      if (result !== "active" || Date.now() >= state.grant.expiresAt || generation !== expectedGeneration) return;
    }
    if (AppState.currentState !== "active") return;
    if (askPermission && Platform.OS === "android" && Number(Platform.Version) >= 33) {
      await PermissionsAndroid.request("android.permission.POST_NOTIFICATIONS").catch(() => undefined);
      if (generation !== expectedGeneration) return;
    }
    const captureInterval = trackingCaptureInterval(state);
    await configureProvider(state, captureInterval);
    if (generation !== expectedGeneration) {
      await stopProvider();
      return;
    }
    state.interruption = undefined;
    state.providerStartedAt = Date.now();
    state.providerIntervalSeconds = captureInterval;
    await saveState(state);
    await reportCollection(state, "active");
  } catch {
    if (generation !== expectedGeneration) return;
    report("GPS provider could not start. Tap Retry to resume.", false, true);
    await recordTrackingDiagnostic(trackingStorage, "provider_interrupted");
    await applyInterruption(state, "PROVIDER_INTERRUPTED");
  }
}

export function acceptMobileTrackingGrant(raw: unknown, nativeConsent?: NativeConsent) {
  const grant = parseTrackingGrant(raw, Date.now());
  if (!grant) return Promise.resolve();
  const expectedGeneration = generation;
  return serialize(async () => {
    if (expectedGeneration !== generation) return;
    const previous = await loadState();
    const same = previous?.grant.sessionId === grant.sessionId;
    const state: TrackingState = same ? { ...previous, grant } : {
      grant, accepted: false, lastCapturedAt: 0, lastSyncAt: 0,
    };
    if (nativeConsent) await trackingStorage.set(CONSENT_KEY, JSON.stringify(nativeConsent));
    const confirmed = await verifyState(state, Date.now());
    if (generation !== expectedGeneration) return;
    if (confirmed !== "active") {
      reportTrackingAuthorizationUnavailable(Boolean(nativeConsent || previous?.accepted));
      return;
    }

    const configurationChanged = same && (previous.grant.captureIntervalSeconds ?? previous.grant.intervalSeconds) !==
      (state.grant.captureIntervalSeconds ?? state.grant.intervalSeconds);
    if (!same || configurationChanged) await stopProvider();
    if (nativeConsent) state.accepted = true;
    await saveState(state);
    if (await isTrackingActiveAsync()) {
      await reportCollection(state, "active");
      return;
    }
    if (state.accepted) {
      await startProvider(state, expectedGeneration, Boolean(nativeConsent && !same));
      return;
    }
    if (same) {
      report("Background location is available for this shift.", false, true);
      return;
    }
    showDisclosure(expectedGeneration, grant.sessionId);
  });
}

const disclosure = "G2C Demo Construction records your location in the background during this authorized attendance session. Company administrators and authorized project managers can view the route history. You can turn off location permission in device settings.";

function showDisclosure(expectedGeneration: number, sessionId: string) {
  if (AppState.currentState !== "active" || generation !== expectedGeneration) return;
  report("Background location is available for this shift.", false, true);
  Alert.alert("Location during your shift", disclosure, [
    { text: "Not now", style: "cancel" },
    { text: "Continue", onPress: () => {
      if (generation === expectedGeneration) void retryMobileTracking(true, sessionId);
    } },
  ]);
}

export function beginNativeAttendanceTracking(employeeId: string, attendanceId: string) {
  if (AppState.currentState !== "active") return;
  const expectedGeneration = generation;
  report("Background location is available for this shift.", false);
  Alert.alert("Location during your shift", disclosure, [
    { text: "Not now", style: "cancel", onPress: () => {
      if (generation === expectedGeneration) report("Background tracking was declined for this shift.", false);
    } },
    { text: "Continue", onPress: () => {
      if (generation === expectedGeneration) {
        void authorizeNativeAttendance({ employeeId, attendanceId }, false, expectedGeneration);
      }
    } },
  ]);
}

async function authorizeNativeAttendance(consent: NativeConsent, resume: boolean, expectedGeneration: number) {
  try {
    if (!resume) {
      await serialize(async () => {
        if (generation === expectedGeneration) await trackingStorage.set(CONSENT_KEY, JSON.stringify(consent));
      });
    }
    if (generation !== expectedGeneration) return;
    const { employeeId, attendanceId, sessionId } = consent;
    const response = await authorizeAttendanceTrackingApi(attendanceId, resume, sessionId);
    if (generation !== expectedGeneration) return;
    const grant = parseTrackingGrant(response.data?.grant, Date.now());
    if (grant?.attendanceId === attendanceId) {
      await acceptMobileTrackingGrant(grant, { employeeId, attendanceId, sessionId: grant.sessionId });
    } else if (!response.ok) {
      report("Could not authorize background location. Tap Retry when connected.", false, true);
    } else if (resume && !sessionId) {
      report("Background location is ready to retry for this attendance session.", false, true);
    } else {
      reportTrackingAuthorizationUnavailable();
    }
  } catch {
    if (generation === expectedGeneration) report("Could not authorize background location.", false, true);
  }
}

async function readNativeConsent(employeeId: string, attendanceId: string) {
  const raw = await trackingStorage.get(CONSENT_KEY);
  const consent = raw ? JSON.parse(raw) as NativeConsent : null;
  return consent?.employeeId === employeeId && consent.attendanceId === attendanceId ? consent : null;
}

export async function recoverNativeAttendanceTracking(employeeId: string, attendanceId: string) {
  // Login may recover an existing consented session but cannot create one.
  const expectedGeneration = generation;
  const consent = await readNativeConsent(employeeId, attendanceId);
  if (!consent || recovering || generation !== expectedGeneration) return;
  recovering = attendanceId;
  try {
    const state = await loadState();
    if (generation !== expectedGeneration) return;
    if (state?.accepted && state.grant.sessionId === consent.sessionId) {
      await refreshMobileTracking();
      if (await loadState() || generation !== expectedGeneration) return;
    }
    await authorizeNativeAttendance(consent, true, expectedGeneration);
  } finally {
    recovering = null;
  }
}

export async function retryNativeAttendanceTracking(employeeId: string, attendanceId: string) {
  const expectedGeneration = generation;
  const consent = await readNativeConsent(employeeId, attendanceId);
  if (!consent || generation !== expectedGeneration) return;
  if (consent.sessionId) await recoverNativeAttendanceTracking(employeeId, attendanceId);
  else await authorizeNativeAttendance(consent, false, expectedGeneration);
  if (generation === expectedGeneration && (await loadState())?.grant.attendanceId === attendanceId) {
    await retryMobileTracking();
  }
}

export function retryMobileTracking(acceptDisclosure = false, sessionId?: string) {
  const expectedGeneration = generation;
  return serialize(async () => {
    const state = await loadState();
    if (!state || generation !== expectedGeneration || (sessionId && sessionId !== state.grant.sessionId)) return;
    if (acceptDisclosure && !state.accepted) {
      state.accepted = true;
      await saveState(state);
    }
    if (!state.accepted) return showDisclosure(expectedGeneration, state.grant.sessionId);
    if (await verifyState(state, Date.now()) !== "active" || generation !== expectedGeneration) {
      report("Location tracking could not be authorized. Check your connection and attendance session.", false, true);
      return;
    }
    await saveState(state);
    if (!(await isTrackingActiveAsync())) await startProvider(state, expectedGeneration, true);
  });
}

export function endMobileTracking(logout = false) {
  generation++;
  if (status.active) report("Tracking stopped.", false);
  else if (logout) report("", false);
  void stopProvider();
  return serialize(async () => {
    await stopProvider();
    await trackingStorage.remove(STATE_KEY);
    if (logout) {
      await queue.clear();
      await trackingStorage.remove(TRACKING_DIAGNOSTICS_KEY);
    }
    else {
      await trackingStorage.remove(CONSENT_KEY);
      await flushQueue();
    }
  });
}

export async function refreshMobileTracking() {
  const expectedGeneration = generation;
  await serialize(async () => {
    const state = await loadState();
    if (!state) {
      await stopProvider();
      if (Date.now() >= syncingUntil) {
        syncingUntil = Date.now() + 60_000;
        await flushQueue();
      }
      return;
    }
    if (expectedGeneration !== generation) return;
    let now = Date.now();
    if (now >= state.grant.expiresAt - 30_000) {
      await renewTrackingGrant(state);
      now = Date.now();
      if (generation !== expectedGeneration) return;
    }
    let running = await isTrackingActiveAsync();
    const interval = state.grant.intervalSeconds * 1000;
    const stale = now - (state.lastCapturedAt || state.providerStartedAt || state.grant.allowedFrom) > interval * 2.5;
    if (stale && running) {
      state.interruption = "STALE";
      report(notices.STALE, true);
    }
    if (running && !(await Location.hasServicesEnabledAsync())) {
      await recordTrackingDiagnostic(trackingStorage, "location_disabled");
      await stopProvider();
      running = false;
      await applyInterruption(state, "LOCATION_DISABLED");
      report(notices.LOCATION_DISABLED, false, true);
    }
    const permission = running ? await currentPermissionNotice() : undefined;
    if (permission && running) {
      await stopProvider();
      running = false;
      await applyInterruption(state, "PERMISSION_DENIED");
      report(permission, false, true);
    }
    if (state.accepted && !running && !state.interruption) {
      state.interruption = "PROVIDER_INTERRUPTED";
      report(notices.PROVIDER_INTERRUPTED, false, true);
      await saveState(state);
    }
    const syncDueMs = state.grant.adaptive
      ? (state.sampling?.motion === "stationary" ? 15_000 : 4_000)
      : (running ? interval : Math.min(interval, 60_000));
    if (now - state.lastSyncAt < syncDueMs && now < state.grant.expiresAt) return;
    const result = await flushQueue(state);
    if (generation !== expectedGeneration) return;
    if (authorizationEnded(result) || Date.now() >= state.grant.expiresAt) {
      await stopProvider();
      running = false;
      if (authorizationEnded(result)) {
        await trackingStorage.remove(STATE_KEY);
        await flushQueue();
        report(stoppedLabel(result), false);
      } else {
        const pending = await queue.pendingCount();
        report("Tracking stopped. Authorization expired. Reconnect to resume." +
          (pending ? ` ${pending} GPS ${pending === 1 ? "point" : "points"} awaiting sync.` : ""), false, true);
      }
    }
    if (!authorizationEnded(result) && generation === expectedGeneration) {
      await saveState(state);
      if (result === "active" && state.accepted && Date.now() < state.grant.expiresAt) {
        if (running && !state.grant.adaptive && state.providerIntervalSeconds !== trackingCaptureInterval(state)) {
          await stopProvider();
          running = false;
        }
        if (!running) await startProvider(state, expectedGeneration, false);
      }
      if (running) await reportCollection(state, result);
      if (!state.accepted) report("Background location is available for this shift.", false, true);
    }
  }).catch(() => report("Location tracking was interrupted. Tap Retry to resume.", false, true));
}

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(LOCATION_BACKGROUND_TASK, ({ data, error }) => {
  const expectedGeneration = generation;
  return serialize(async () => {
    const state = await loadState();
    const now = Date.now();
    if (!state?.accepted || expectedGeneration !== generation) {
      await stopProvider();
      return;
    }

    if (now >= state.grant.expiresAt - 45_000) {
      await flushQueue(state);
      if (generation !== expectedGeneration) return;
      if (Date.now() >= state.grant.expiresAt - 30_000) {
        await renewTrackingGrant(state);
        if (generation !== expectedGeneration) return;
      }
    }
    const expired = Date.now() >= state.grant.expiresAt;
    if (error) {
      await recordTrackingDiagnostic(trackingStorage, "provider_interrupted");
      report(notices.PROVIDER_INTERRUPTED, false, true);
      await stopProvider();
      await applyInterruption(state, "PROVIDER_INTERRUPTED");
      return;
    }

    const permission = !expired ? await currentPermissionNotice() : undefined;
    if (permission) {
      await stopProvider();
      report(permission, false, true);
      await applyInterruption(state, "PERMISSION_DENIED");
      return;
    }
    if (generation !== expectedGeneration) return;

    // Once the signed permit has expired, do not accept new provider fixes.
    // Flush only points captured inside the previous permit window, then wait
    // for a server-authorized renewal before restarting the provider.
    if (expired) {
      let result: SyncStatus = "active";
      for (let attempt = 0; attempt < 12 && await queue.pendingCount(); attempt++) {
        result = await flushQueue(state);
        if (result !== "active") break;
      }
      if (generation !== expectedGeneration) return;
      if (result === "active" && Date.now() < state.grant.expiresAt) {
        await saveState(state);
        await startProvider(state, expectedGeneration, false);
        return;
      }
      await stopProvider();
      if (authorizationEnded(result)) {
        await trackingStorage.remove(STATE_KEY);
        report(stoppedLabel(result), false);
      } else {
        await saveState(state);
        const pending = await queue.pendingCount();
        report("Authorization expired. GPS collection is paused until secure renewal." +
          (pending ? ` ${pending} GPS ${pending === 1 ? "point" : "points"} awaiting sync.` : ""), false, true);
      }
      return;
    }

    const firstFix = state.lastCapturedAt === 0;
    const providerFixes = (data?.locations ?? []).map(({ coords, timestamp }) => ({
      latitude: coords.latitude, longitude: coords.longitude,
      accuracyMeters: coords.accuracy ?? 0, capturedAt: timestamp,
      ...(coords.speed !== null && Number.isFinite(coords.speed) && coords.speed >= 0 && { speed: coords.speed }),
      ...(coords.heading !== null && Number.isFinite(coords.heading) && coords.heading >= 0 && { heading: coords.heading }),
    }));
    await recordTrackingDiagnostic(trackingStorage, "provider_received", { count: providerFixes.length });
    const rejectionCounts = new Map<string, number>();
    for (const fix of providerFixes) {
      const reason = classifyCapturedPoint(fix, state.grant, now, state.lastCapturedAt);
      if (reason) rejectionCounts.set(reason, (rejectionCounts.get(reason) ?? 0) + 1);
    }
    for (const [reason, count] of rejectionCounts) {
      const kind = reason === "invalid_accuracy" ? "rejected_accuracy"
        : reason === "duplicate" ? "rejected_duplicate"
        : reason === "stale" ? "rejected_stale"
        : reason === "outside_authorization" ? "outside_authorization"
        : "rejected_invalid";
      await recordTrackingDiagnostic(trackingStorage, kind, { count });
    }
    const points = selectCapturedPoints(providerFixes, state.grant, now, state.lastCapturedAt);
    await recordTrackingDiagnostic(trackingStorage, "accepted", { count: points.length });
    const uploads: CapturedPoint[] = [];
    const lastCapturedAt = state.lastCapturedAt;
    for (const point of points) {
      if (state.grant.adaptive) {
        const result = sampleLocation(point, state.sampling);
        state.sampling = result.state;
        if (result.point) uploads.push(result.point);
        else await recordTrackingDiagnostic(trackingStorage,
          result.rejection === "implausible" ? "rejected_implausible"
            : result.rejection === "stale" ? "rejected_stale" : "adaptive_skipped");
        continue;
      }
      const evidenceDue = state.grant.captureIntervalSeconds !== undefined &&
        point.accuracyMeters <= 25 && point.capturedAt - (state.lastStationaryEvidenceAt ?? 0) >= state.grant.intervalSeconds * 1000;
      const unchanged = state.lastQueuedFix?.latitude === point.latitude && state.lastQueuedFix.longitude === point.longitude;
      if (state.grant.captureIntervalSeconds !== undefined && unchanged && !evidenceDue) {
        await recordTrackingDiagnostic(trackingStorage, "rejected_duplicate");
        continue;
      }
      uploads.push(evidenceDue ? { ...point, stationaryEvidence: true } : point);
      if (evidenceDue) state.lastStationaryEvidenceAt = point.capturedAt;
      state.lastQueuedFix = point;
    }
    state.lastCapturedAt = state.grant.adaptive ? state.sampling?.lastValid.capturedAt ?? lastCapturedAt :
      points.at(-1)?.capturedAt ?? lastCapturedAt;
    if (state.lastCapturedAt > lastCapturedAt) {
      const queueOverflowed = uploads.length > 0 && await queue.append(state.grant.permit, uploads);
      const queueSize = await queue.pendingCount();
      if (uploads.length) await recordTrackingDiagnostic(trackingStorage, "queued", { count: uploads.length, queueSize });
      if (queueOverflowed) await recordTrackingDiagnostic(trackingStorage, "queue_overflow", { queueSize });
      state.interruption = queueOverflowed ? "OFFLINE_QUEUE_FULL" : undefined;
      if (!expired) await retuneBackgroundProvider(state);
      await saveState(state);
    } else {
      const quietFor = now - (state.lastCapturedAt || state.providerStartedAt || state.grant.allowedFrom);
      if (quietFor > state.grant.intervalSeconds * 2500) state.interruption = "STALE";
      if (!expired && Platform.OS === "ios" && state.grant.adaptive && state.sampling?.motion === "stationary" && quietFor > 75_000) {
        // Reduced accuracy may stop yielding usable fixes. Return to high accuracy to reacquire.
        state.sampling = { ...state.sampling, motion: "searching", stationarySince: now, observations: 0 };
        await retuneBackgroundProvider(state);
        await saveState(state);
      }
    }

    if (expired) {
      // Deferred OS callbacks can contain valid captures from before the authorization expired.
      const result = await flushQueue(state);
      if (generation !== expectedGeneration) return;
      if (result === "active" && Date.now() < state.grant.expiresAt) {
        await saveState(state);
        return;
      }
      await stopProvider();
      if (authorizationEnded(result)) {
        await trackingStorage.remove(STATE_KEY);
        await flushQueue();
        report(stoppedLabel(result), false);
      } else {
        await saveState(state);
        report("Location authorization expired. Open G2C Demo Construction to resume tracking.", false, true);
      }
      return;
    }
    const syncInterval = state.grant.adaptive
      ? (state.sampling?.motion === "stationary" ? 15_000 : 4_000)
      : state.grant.intervalSeconds * 1000;
    if (!(firstFix && uploads.length) && now - (state.grant.adaptive ? state.lastSyncAttemptAt ?? state.lastSyncAt : state.lastSyncAt) < syncInterval) {
      if (uploads.length) await reportCollection(state, "active");
      return;
    }
    if (state.grant.adaptive) state.lastSyncAttemptAt = now;
    const result = await flushQueue(state);
    if (expectedGeneration !== generation) return;
    if (authorizationEnded(result)) {
      await stopProvider();
      await trackingStorage.remove(STATE_KEY);
      await flushQueue();
      report(stoppedLabel(result), false);
      return;
    }
    await saveState(state);
    await reportCollection(state, result);
  }).catch(async () => {
    await stopProvider();
    report(notices.PROVIDER_INTERRUPTED, false, true);
  });
});
