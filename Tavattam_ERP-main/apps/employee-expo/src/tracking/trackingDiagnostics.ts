import type { TrackingStorage } from "../storage/secureStore";

export const TRACKING_DIAGNOSTICS_KEY = "tracking_diagnostics_v1";
export const MAX_TRACKING_DIAGNOSTICS = 100;

export type TrackingDiagnosticKind =
  | "provider_received"
  | "accepted"
  | "rejected_accuracy"
  | "rejected_duplicate"
  | "rejected_stale"
  | "rejected_implausible"
  | "rejected_invalid"
  | "outside_authorization"
  | "adaptive_skipped"
  | "queued"
  | "queue_overflow"
  | "sync_started"
  | "sync_succeeded"
  | "sync_failed"
  | "api_rejected"
  | "authorization_expired"
  | "permission_denied"
  | "location_disabled"
  | "provider_interrupted"
  | "renewal_succeeded"
  | "renewal_failed";

export type TrackingDiagnosticsReport = {
  generatedAt: number;
  appVersion: string;
  versionCode: number;
  permissions: {
    foreground: boolean;
    precise: boolean;
    background: boolean;
    services: boolean;
    batteryOptimization: "unknown";
  };
  tracking: {
    providerRunning: boolean;
    authorizationActive: boolean;
    interruption?: string;
    pendingPoints: number;
    lastCapturedAt?: number;
    lastSynchronizedAt?: number;
  };
  counts: {
    providerCallbacks: number;
    acceptedPoints: number;
    rejectedPoints: number;
    adaptiveSkips: number;
    synchronizedBatches: number;
    synchronizedPoints: number;
  };
  events: {
    lastProviderCallbackAt?: number;
    lastAcceptedAt?: number;
    lastSynchronizedAt?: number;
  };
  rejectedByReason: Record<string, number>;
  recentErrors: Array<{ at: number; kind: string; httpStatus?: number }>;
  recentInterruptions: Array<{ at: number; kind: string }>;
};

export interface TrackingDiagnostic {
  at: number;
  kind: TrackingDiagnosticKind;
  count?: number;
  queueSize?: number;
  batchSize?: number;
  httpStatus?: number;
}

type DiagnosticStorage = Pick<TrackingStorage, "get" | "set">;

function safeNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;
}

export async function recordTrackingDiagnostic(
  storage: DiagnosticStorage,
  kind: TrackingDiagnosticKind,
  values: Omit<TrackingDiagnostic, "at" | "kind"> = {},
) {
  try {
    const raw = await storage.get(TRACKING_DIAGNOSTICS_KEY);
    const existing = raw ? JSON.parse(raw) : [];
    const entries = Array.isArray(existing) ? existing.filter((entry) => entry && typeof entry === "object") : [];
    const entry: TrackingDiagnostic = { at: Date.now(), kind };
    const count = safeNumber(values.count);
    const queueSize = safeNumber(values.queueSize);
    const batchSize = safeNumber(values.batchSize);
    const httpStatus = safeNumber(values.httpStatus);
    if (count !== undefined) entry.count = count;
    if (queueSize !== undefined) entry.queueSize = queueSize;
    if (batchSize !== undefined) entry.batchSize = batchSize;
    if (httpStatus !== undefined) entry.httpStatus = httpStatus;
    entries.push(entry);
    await storage.set(TRACKING_DIAGNOSTICS_KEY, JSON.stringify(entries.slice(-MAX_TRACKING_DIAGNOSTICS)));
  } catch {
    // Diagnostics must never prevent location capture or synchronization.
  }
}

export async function readTrackingDiagnostics(storage: Pick<TrackingStorage, "get">) {
  try {
    const raw = await storage.get(TRACKING_DIAGNOSTICS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed as TrackingDiagnostic[] : [];
  } catch {
    return [];
  }
}

export function clearTrackingDiagnostics(storage: Pick<TrackingStorage, "remove">) {
  return storage.remove(TRACKING_DIAGNOSTICS_KEY);
}
