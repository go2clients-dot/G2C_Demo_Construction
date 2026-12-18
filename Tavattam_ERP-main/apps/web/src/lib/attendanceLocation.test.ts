import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestCurrentBrowserGps } from "./attendanceLocation";

describe("browser attendance GPS acquisition", () => {
  let success: PositionCallback;
  let failure: PositionErrorCallback;
  const clearWatch = vi.fn();
  const watchPosition = vi.fn((onFix: PositionCallback, onError: PositionErrorCallback) => {
    success = onFix;
    failure = onError;
    return 7;
  });

  function reading(latitude: number, accuracy: number, age = 0): GeolocationPosition {
    return {
      timestamp: Date.now() - age,
      coords: { latitude, longitude: 80.23, accuracy, altitude: null, altitudeAccuracy: null, heading: null, speed: null, toJSON: () => ({}) },
      toJSON: () => ({}),
    };
  }

  function emit(latitude: number, accuracy: number, age = 0) {
    vi.advanceTimersByTime(1000);
    const fix = reading(latitude, accuracy, age);
    success(fix);
    return fix;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { geolocation: { watchPosition, clearWatch } });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("improves from a 120 m first fix to a corroborated 8 m fix", async () => {
    const onProgress = vi.fn();
    const result = requestCurrentBrowserGps({ onProgress });
    expect(watchPosition).toHaveBeenCalledWith(expect.any(Function), expect.any(Function),
      { enableHighAccuracy: false, maximumAge: 0, timeout: 8_000 });

    emit(13.0408, 120);
    emit(13.0412, 42);
    const precise = emit(13.0414, 8);
    expect(clearWatch).not.toHaveBeenCalled();
    emit(13.04141, 9);

    await expect(result).resolves.toBe(precise);
    expect(onProgress.mock.calls.flat()).toEqual([120, 42, 8, 8]);
    expect(clearWatch).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("discards a pre-request cached fix and a single implausible jump", async () => {
    const result = requestCurrentBrowserGps();
    emit(14, 3, 60_000);
    const precise = emit(13.0414, 8);
    emit(13.09, 1);
    emit(13.04141, 9);
    await expect(result).resolves.toBe(precise);
  });

  it("allows two agreeing readings to replace an incorrectly placed initial fix", async () => {
    const result = requestCurrentBrowserGps();
    emit(13.04, 15);
    const precise = emit(13.046, 8);
    emit(13.04601, 9);
    await expect(result).resolves.toBe(precise);
  });

  it("hands the best available fix to server policy at timeout even above 10 m", async () => {
    const result = requestCurrentBrowserGps();
    emit(13.0414, 65);
    const best = emit(13.04141, 24);
    emit(13.0414, 41);
    vi.advanceTimersByTime(8_000);
    await Promise.resolve();
    vi.advanceTimersByTime(15_000);
    await expect(result).resolves.toBe(best);
    expect(clearWatch).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("keeps looking when the configured accuracy is stricter than the 10 m target", async () => {
    const result = requestCurrentBrowserGps({ maxAccuracyMeters: 5 });
    emit(13.0414, 8);
    emit(13.04141, 9);
    expect(clearWatch).not.toHaveBeenCalled();
    const precise = emit(13.0414, 4);
    emit(13.04141, 5);
    await expect(result).resolves.toBe(precise);
  });

  it("prefers the new area when the employee moves beyond the earlier fix uncertainty", async () => {
    const result = requestCurrentBrowserGps();
    emit(13.0414, 12);
    const recent = emit(13.04171, 14);
    vi.advanceTimersByTime(8_000);
    await Promise.resolve();
    vi.advanceTimersByTime(15_000);
    await expect(result).resolves.toBe(recent);
  });

  it("reports unstable readings when two distant fixes lack corroboration", async () => {
    const result = requestCurrentBrowserGps();
    const rejection = expect(result).rejects.toThrow("GPS request timed out");
    emit(13.0414, 8);
    emit(13.09, 1);
    vi.advanceTimersByTime(8_000);
    await Promise.resolve();
    vi.advanceTimersByTime(15_000);
    await rejection;
  });

  it.each([
    ["GPS request timed out", undefined],
    ["Location unavailable", 2],
    ["old GPS reading", 3],
    ["Location permission denied", 1],
  ] as const)("reports %s and clears the watcher", async (message, code) => {
    const result = requestCurrentBrowserGps();
    const rejection = expect(result).rejects.toThrow(message);
    if (code) failure({ code } as GeolocationPositionError);
    if (code === 1) return await rejection;
    vi.advanceTimersByTime(8_000);
    await Promise.resolve();
    if (code === 3) emit(13.0414, 8, 60_000);
    if (code === 2) failure({ code } as GeolocationPositionError);
    vi.advanceTimersByTime(15_000);
    await rejection;
    expect(clearWatch).toHaveBeenCalledWith(7);
  });

  it("clears a cancelled watch and ignores callbacks delivered after cancellation", async () => {
    const controller = new AbortController();
    const onProgress = vi.fn();
    const result = requestCurrentBrowserGps({ signal: controller.signal, onProgress });
    controller.abort();
    emit(13.0414, 8);
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(clearWatch).toHaveBeenCalledExactlyOnceWith(7);
    expect(onProgress).not.toHaveBeenCalled();
  });
});
