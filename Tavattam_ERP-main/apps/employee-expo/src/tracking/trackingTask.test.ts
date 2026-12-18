import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({
  running: false,
  items: new Map<string, string>(),
  state: { currentState: "active" },
  alert: vi.fn(),
  foreground: vi.fn(),
  background: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  task: null as ((payload: unknown) => Promise<void>) | null,
  fetch: vi.fn(),
  authorize: vi.fn(),
}));

vi.mock("react-native", () => ({
  Alert: { alert: fx.alert },
  AppState: fx.state,
  PermissionsAndroid: { request: vi.fn().mockResolvedValue("granted") },
  Platform: { OS: "android", Version: 34 },
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: { android: { versionCode: 3 } } } }));
vi.mock("expo-task-manager", () => ({ defineTask: (_name: string, task: NonNullable<typeof fx.task>) => { fx.task = task; } }));
vi.mock("expo-location", () => ({
  Accuracy: { Balanced: 3, High: 4 },
  hasServicesEnabledAsync: async () => true,
  requestForegroundPermissionsAsync: fx.foreground,
  requestBackgroundPermissionsAsync: fx.background,
  getForegroundPermissionsAsync: fx.foreground,
  getBackgroundPermissionsAsync: fx.background,
  hasStartedLocationUpdatesAsync: async () => fx.running,
  startLocationUpdatesAsync: async (...args: unknown[]) => { fx.running = true; return fx.start(...args); },
  stopLocationUpdatesAsync: async (...args: unknown[]) => { fx.running = false; return fx.stop(...args); },
}));
vi.mock("../api/endpoints", () => ({ authorizeAttendanceTrackingApi: fx.authorize }));
vi.mock("../api/client", () => ({ getBaseApiUrl: () => "https://tracking.example/api" }));
vi.mock("../storage/secureStore", () => ({
  trackingStorage: {
    get: async (key: string) => fx.items.get(key) ?? null,
    set: async (key: string, value: string) => { fx.items.set(key, value); },
    remove: async (key: string) => { fx.items.delete(key); },
  },
}));

import {
  acceptMobileTrackingGrant, addTrackingStatusListener, beginNativeAttendanceTracking, endMobileTracking, recoverNativeAttendanceTracking,
  refreshMobileTracking, retryMobileTracking, retryNativeAttendanceTracking,
} from "./trackingTask";
import { trackingStorage } from "../storage/secureStore";
import { TrackingQueue } from "./trackingQueue";

const now = Date.parse("2026-11-30T10:00:00Z");
const grant = {
  sessionId: "session", attendanceId: "attendance", permit: "permit",
  allowedFrom: now, expiresAt: now + 180_000, intervalSeconds: 60,
};
const sample = (timestamp: number) => ({
  data: { locations: [{ timestamp, coords: { latitude: 13.08, longitude: 80.27, accuracy: 18 } }] },
});
const callTask = (payload: unknown) => fx.task!(payload);
const syncBody = (entry: unknown[]) => JSON.parse((entry[1] as RequestInit).body as string);
const activeResponse = () => Response.json({ success: true, active: true, grant: null });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubGlobal("fetch", fx.fetch);
  fx.fetch.mockReset().mockImplementation(async () => activeResponse());
  fx.alert.mockClear();
  fx.authorize.mockReset().mockResolvedValue({ ok: true, data: { grant } });
  fx.start.mockClear();
  fx.stop.mockClear();
  fx.foreground.mockReset().mockResolvedValue({ granted: true });
  fx.background.mockReset().mockResolvedValue({ granted: true });
  fx.state.currentState = "active";
  fx.running = false;
  fx.items.clear();
});
afterEach(async () => {
  await endMobileTracking(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Expo background task (simulated providers)", () => {
  it("requires server confirmation and employee consent before requesting permissions", async () => {
    fx.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await acceptMobileTrackingGrant(grant);
    expect(fx.alert).not.toHaveBeenCalled();
    expect(fx.foreground).not.toHaveBeenCalled();
    await acceptMobileTrackingGrant(grant);
    expect(fx.alert).toHaveBeenCalledOnce();
    expect(fx.foreground).not.toHaveBeenCalled();
    expect(fx.start).not.toHaveBeenCalled();
    await retryMobileTracking(true);
    expect(fx.foreground).toHaveBeenCalledOnce();
    expect(fx.background).toHaveBeenCalledOnce();
    expect(fx.start).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      timeInterval: 60_000, showsBackgroundLocationIndicator: true,
    }));
  });

  it("starts only after a consented native punch and recovers only the same attendance after re-login", async () => {
    await recoverNativeAttendanceTracking("employee", "attendance");
    expect(fx.authorize).not.toHaveBeenCalled();
    beginNativeAttendanceTracking("employee", "attendance");
    expect(fx.authorize).not.toHaveBeenCalled();
    expect(fx.foreground).not.toHaveBeenCalled();
    fx.alert.mock.lastCall?.[2][1].onPress();
    await vi.waitFor(() => expect(fx.start).toHaveBeenCalledOnce());
    expect(fx.authorize).toHaveBeenCalledWith("attendance", false, undefined);
    await endMobileTracking(true);
    expect(fx.running).toBe(false);
    await recoverNativeAttendanceTracking("another-employee", "attendance");
    await recoverNativeAttendanceTracking("employee", "other-attendance");
    expect(fx.authorize).toHaveBeenCalledOnce();
    await recoverNativeAttendanceTracking("employee", "attendance");
    expect(fx.authorize).toHaveBeenLastCalledWith("attendance", true, "session");
    expect(fx.running).toBe(true);
    await endMobileTracking();
    await recoverNativeAttendanceTracking("employee", "attendance");
    expect(fx.authorize).toHaveBeenCalledTimes(2);
    expect(fx.running).toBe(false);
  });

  it("retries queued adaptive travel readings in the background without restarting Android's service", async () => {
    await acceptMobileTrackingGrant({ ...grant, adaptive: true, captureIntervalSeconds: 1 });
    await retryMobileTracking(true);
    expect(fx.start).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      timeInterval: 1_000,
      accuracy: 4,
      foregroundService: expect.objectContaining({
        notificationTitle: "G2C Demo Construction",
        notificationBody: "Live location tracking is active during your work session.",
        killServiceOnDestroy: false,
      }),
    }));
    fx.state.currentState = "background";
    fx.fetch.mockRejectedValueOnce(new Error("Offline"));
    vi.setSystemTime(now + 1_000);
    await callTask({ data: { locations: [{ timestamp: now + 1_000, coords: { latitude: 13.08, longitude: 80.27, accuracy: 8, speed: 12, heading: 0 } }] } });
    const callsAfterDrop = fx.fetch.mock.calls.length;
    for (const seconds of [2, 3, 4, 5]) {
      vi.setSystemTime(now + seconds * 1000);
      await callTask({ data: { locations: [{ timestamp: Date.now(),
        coords: { latitude: 13.08 + seconds * 0.0001, longitude: 80.27, accuracy: 8, speed: 12, heading: 0 },
      }] } });
      if (seconds < 5) expect(fx.fetch.mock.calls.length).toBe(callsAfterDrop);
    }
    expect(syncBody(fx.fetch.mock.lastCall!).points.map((point: { capturedAt: number }) => point.capturedAt))
      .toEqual([1, 2, 3, 4, 5].map((seconds) => now + 1000 * seconds));
    expect(fx.start).toHaveBeenCalledOnce();
    expect(fx.stop).not.toHaveBeenCalled();

    fx.background.mockResolvedValueOnce({ granted: false });
    vi.setSystemTime(now + 8_000);
    await callTask(sample(now + 8_000));
    expect(fx.stop).toHaveBeenCalledOnce();
    expect(syncBody(fx.fetch.mock.lastCall!)).toEqual({ points: [], interruption: "PERMISSION_DENIED" });
  });

  it("lets a consented employee explicitly retry an offline start without creating a session on login", async () => {
    fx.authorize.mockRejectedValueOnce(new Error("offline"));
    beginNativeAttendanceTracking("employee", "attendance");
    fx.alert.mock.lastCall?.[2][1].onPress();
    await vi.waitFor(() => expect(fx.authorize).toHaveBeenCalledOnce());
    expect(fx.running).toBe(false);
    fx.authorize.mockResolvedValueOnce({ ok: true, data: { grant: null } });
    await recoverNativeAttendanceTracking("employee", "attendance");
    expect(fx.authorize).toHaveBeenLastCalledWith("attendance", true, undefined);
    expect(fx.running).toBe(false);
    await retryNativeAttendanceTracking("employee", "attendance");
    expect(fx.authorize).toHaveBeenLastCalledWith("attendance", false, undefined);
    expect(fx.running).toBe(true);
  });

  it("stops and reports location permission revoked after successful startup", async () => {
    await acceptMobileTrackingGrant(grant);
    await retryMobileTracking(true);
    expect(fx.running).toBe(true);
    fx.background.mockResolvedValue({ granted: false });
    await refreshMobileTracking();
    expect(fx.running).toBe(false);
    expect(fx.fetch.mock.calls.map(syncBody)).toContainEqual({ points: [], interruption: "PERMISSION_DENIED" });
  });

  it("reports denied background access without starting location updates", async () => {
    const listener = vi.fn();
    const unsubscribe = addTrackingStatusListener(listener);
    fx.background.mockResolvedValue({ granted: false });
    await acceptMobileTrackingGrant(grant);
    await retryMobileTracking(true);
    expect(fx.start).not.toHaveBeenCalled();
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ label: expect.stringContaining("Background location permission is unavailable") }));
    expect(fx.fetch.mock.calls.map(syncBody)).toContainEqual({ points: [], interruption: "PERMISSION_DENIED" });
    unsubscribe();
  });

  it("reports queued points and failed or rejected uploads without exposing coordinates", async () => {
    const listener = vi.fn();
    const unsubscribe = addTrackingStatusListener(listener);
    await acceptMobileTrackingGrant(grant);
    await retryMobileTracking(true);
    fx.fetch.mockResolvedValue(new Response(null, { status: 503 }));
    vi.setSystemTime(now + 60_000);
    await callTask(sample(now + 60_000));
    expect(listener).toHaveBeenLastCalledWith({ label: "Synchronizing. GPS upload failed; retrying automatically. 1 GPS point awaiting sync.", active: true, retry: false });
    fx.fetch.mockResolvedValue(new Response(null, { status: 401 }));
    vi.setSystemTime(now + 120_000);
    await callTask(sample(now + 120_000));
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ label: expect.stringContaining("server rejected"), active: false }));
    expect(JSON.stringify(listener.mock.calls)).not.toContain("13.08");
    unsubscribe();
  });

  it("samples more often than it uploads bounded stationary observations", async () => {
    await acceptMobileTrackingGrant({ ...grant, captureIntervalSeconds: 30 });
    await retryMobileTracking(true);
    expect(fx.start).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      timeInterval: 30_000, distanceInterval: 0, pausesUpdatesAutomatically: false,
    }));
    vi.setSystemTime(now + 30_000);
    await callTask(sample(now + 30_000));
    vi.setSystemTime(now + 60_000);
    await callTask(sample(now + 60_000));
    expect(fx.fetch.mock.calls.map(syncBody).filter((body) => body.points.length)).toHaveLength(1);
    vi.setSystemTime(now + 90_000);
    await callTask(sample(now + 90_000));
    const uploads = fx.fetch.mock.calls.map(syncBody).filter((body) => body.points.length);
    expect(uploads).toHaveLength(2);
    expect(uploads.at(-1)).toMatchObject({ points: [{ capturedAt: now + 90_000, stationaryEvidence: true }], heartbeatAt: now + 90_000 });
  });

  it("batches moving fixes according to the configured reporting interval", async () => {
    await acceptMobileTrackingGrant({ ...grant, intervalSeconds: 180, expiresAt: now + 300_000, captureIntervalSeconds: 30 });
    await retryMobileTracking(true);
    const move = (time: number, latitude: number) => {
      vi.setSystemTime(now + time);
      const reading = sample(now + time);
      reading.data.locations[0]!.coords.latitude = latitude;
      return callTask(reading);
    };
    await move(30_000, 13.08);
    await move(60_000, 13.081);
    expect(fx.fetch.mock.calls.map(syncBody).filter((body) => body.points.length)).toHaveLength(1);
    await move(210_000, 13.082);
    expect(fx.fetch.mock.calls.map(syncBody).filter((body) => body.points.length).at(-1)?.points)
      .toEqual([expect.objectContaining({ latitude: 13.081 }), expect.objectContaining({ latitude: 13.082 })]);
  });

  it("queues accepted timestamps while offline, syncs on reconnect, and stops after authorization loss", async () => {
    await acceptMobileTrackingGrant(grant);
    await retryMobileTracking(true);
    fx.state.currentState = "background";
    fx.fetch.mockRejectedValue(new Error("offline"));
    vi.setSystemTime(now + 60_000);
    await callTask(sample(now + 60_000));
    expect(fx.items.has("tracking_queue_0")).toBe(true);
    fx.fetch.mockImplementation(async () => activeResponse());
    vi.setSystemTime(now + 120_000);
    await callTask(sample(now + 120_000));
    const uploads = fx.fetch.mock.calls.map(syncBody).filter((body) => body.points.length);
    expect(uploads.at(-1)?.points.map((point: { capturedAt: number }) => point.capturedAt)).toEqual([now + 60_000, now + 120_000]);
    expect(fx.items.has("tracking_queue_0")).toBe(false);
    fx.state.currentState = "active";
    vi.setSystemTime(now + 181_000);
    fx.fetch.mockResolvedValue(Response.json({ success: true, active: false, grant: null }));
    await refreshMobileTracking();
    expect(fx.stop).toHaveBeenCalled();
    expect(fx.items.has("tracking_mobile_state")).toBe(false);
  });

  it("renews an expired permit from the background task before syncing", async () => {
    await acceptMobileTrackingGrant({ ...grant, expiresAt: now + 180_000 });
    await retryMobileTracking(true);
    const renewed = { ...grant, allowedFrom: now + 180_000, expiresAt: now + 360_000, permit: "renewed" };
    fx.authorize.mockResolvedValueOnce({ ok: true, status: 200, data: { grant: renewed } });
    fx.state.currentState = "background";
    vi.setSystemTime(now + 180_001);
    await callTask(sample(now + 180_001));
    expect(fx.authorize).toHaveBeenCalledWith("attendance", true, "session");
    expect(fx.fetch.mock.calls.map(syncBody).at(-1)?.points).toHaveLength(1);
  });

  it("stops an offline provider at lease expiry and wipes unsynced points on logout", async () => {
    await acceptMobileTrackingGrant(grant);
    await retryMobileTracking(true);
    fx.fetch.mockRejectedValue(new Error("offline"));
    fx.state.currentState = "background";
    vi.setSystemTime(grant.expiresAt);
    await callTask(sample(grant.expiresAt + 10));
    expect(fx.stop).toHaveBeenCalled();
    await endMobileTracking(true);
    expect(fx.items.size).toBe(0);
  });

  it("finishes sending previously authorized queued batches after cutoff with the provider stopped", async () => {
    await acceptMobileTrackingGrant(grant);
    await retryMobileTracking(true);
    const queue = new TrackingQueue(trackingStorage);
    const points = Array.from({ length: 51 }, (_, i) => ({ latitude: 13.08, longitude: 80.27,
      accuracyMeters: 12, capturedAt: now + i * 1000 }));
    await queue.append(grant.permit, points);
    fx.fetch.mockImplementation(async () => Response.json({ success: true, active: false, grant: null }));
    vi.setSystemTime(grant.expiresAt + 5000);
    await callTask(sample(grant.expiresAt + 5000));
    expect(fx.running).toBe(false);
    expect(fx.fetch.mock.calls.map(syncBody).flatMap((body) => body.points)).toEqual(points);
    expect(await queue.pendingCount()).toBe(0);
  });

  it("renews background permit via sync before expiry even if WebView authorize fails", async () => {
    await acceptMobileTrackingGrant({ ...grant, expiresAt: now + 180_000 });
    await retryMobileTracking(true);
    fx.authorize.mockRejectedValue(new Error("no webview session"));
    const renewed = { ...grant, allowedFrom: now + 150_000, expiresAt: now + 330_000, permit: "sync-renewed" };
    fx.fetch.mockImplementation(async () => Response.json({ success: true, active: true, grant: renewed }));
    fx.state.currentState = "background";
    vi.setSystemTime(now + 150_000);
    await callTask(sample(now + 150_000));
    expect(fx.running).toBe(true);
    expect(fx.stop).not.toHaveBeenCalled();
    vi.setSystemTime(now + 185_000);
    await callTask(sample(now + 185_000));
    expect(fx.fetch.mock.lastCall?.[1]?.headers).toMatchObject({ Authorization: "Bearer sync-renewed" });
  });
});
