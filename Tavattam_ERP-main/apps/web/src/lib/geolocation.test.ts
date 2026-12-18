import { describe, expect, it, vi } from "vitest";
import {
  detectCurrentLocation,
  HIGH_ACCURACY_OPTIONS,
  isPoorAccuracy,
  LOCATION_ERROR_MESSAGES,
  LocationDetectionError,
  LOW_ACCURACY_OPTIONS,
  validateCoordinates,
} from "./geolocation";

type Outcome =
  | { ok: true; latitude: number; longitude: number; accuracy?: number }
  | { ok: false; code: number; message?: string };

function fakeGeolocation(outcomes: Outcome[]) {
  const calls: PositionOptions[] = [];
  const getCurrentPosition = vi.fn(
    (
      success: PositionCallback,
      failure?: PositionErrorCallback | null,
      options?: PositionOptions,
    ) => {
      calls.push(options ?? {});
      const outcome = outcomes.shift();
      if (!outcome) throw new Error("unexpected extra geolocation call");
      if (outcome.ok) {
        success({
          coords: {
            latitude: outcome.latitude,
            longitude: outcome.longitude,
            accuracy: outcome.accuracy ?? 20,
          },
          timestamp: Date.now(),
        } as unknown as GeolocationPosition);
      } else {
        failure?.({
          code: outcome.code,
          message: outcome.message ?? "",
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        } as GeolocationPositionError);
      }
    },
  );
  return { geolocation: { getCurrentPosition }, calls };
}

async function expectReason(promise: Promise<unknown>, reason: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LocationDetectionError);
  expect((error as LocationDetectionError).reason).toBe(reason);
  expect((error as LocationDetectionError).message).toBe(
    LOCATION_ERROR_MESSAGES[reason as keyof typeof LOCATION_ERROR_MESSAGES],
  );
}

describe("detectCurrentLocation", () => {
  it("returns coordinates and accuracy from a high-accuracy fix", async () => {
    const { geolocation, calls } = fakeGeolocation([
      { ok: true, latitude: 13.0827, longitude: 80.2707, accuracy: 25 },
    ]);
    const result = await detectCurrentLocation({ geolocation, isSecureContext: true });
    expect(result).toEqual({
      latitude: 13.0827,
      longitude: 80.2707,
      accuracy: 25,
      usedLowAccuracyFallback: false,
    });
    expect(calls).toEqual([HIGH_ACCURACY_OPTIONS]);
  });

  it("retries once with low accuracy after a high-accuracy timeout", async () => {
    const { geolocation, calls } = fakeGeolocation([
      { ok: false, code: 3 },
      { ok: true, latitude: 13.05, longitude: 80.25, accuracy: 300 },
    ]);
    const result = await detectCurrentLocation({ geolocation, isSecureContext: true });
    expect(result.usedLowAccuracyFallback).toBe(true);
    expect(result.accuracy).toBe(300);
    expect(calls).toEqual([HIGH_ACCURACY_OPTIONS, LOW_ACCURACY_OPTIONS]);
  });

  it("retries once with low accuracy after position unavailable", async () => {
    const { geolocation, calls } = fakeGeolocation([
      { ok: false, code: 2 },
      { ok: true, latitude: 13.05, longitude: 80.25 },
    ]);
    await detectCurrentLocation({ geolocation, isSecureContext: true });
    expect(calls).toHaveLength(2);
  });

  it("does not retry when permission is denied", async () => {
    const { geolocation, calls } = fakeGeolocation([{ ok: false, code: 1 }]);
    await expectReason(
      detectCurrentLocation({ geolocation, isSecureContext: true }),
      "PERMISSION_DENIED",
    );
    expect(calls).toHaveLength(1);
  });

  it("reports timeout when both attempts time out", async () => {
    const { geolocation } = fakeGeolocation([
      { ok: false, code: 3 },
      { ok: false, code: 3 },
    ]);
    await expectReason(
      detectCurrentLocation({ geolocation, isSecureContext: true }),
      "TIMEOUT",
    );
  });

  it("reports position unavailable when the fallback also fails", async () => {
    const { geolocation } = fakeGeolocation([
      { ok: false, code: 3 },
      { ok: false, code: 2 },
    ]);
    await expectReason(
      detectCurrentLocation({ geolocation, isSecureContext: true }),
      "POSITION_UNAVAILABLE",
    );
  });

  it("reports unsupported browsers without calling the API", async () => {
    await expectReason(detectCurrentLocation({ geolocation: null }), "UNSUPPORTED");
  });

  it("blocks insecure (non-HTTPS) contexts before requesting", async () => {
    const { geolocation, calls } = fakeGeolocation([]);
    await expectReason(
      detectCurrentLocation({ geolocation, isSecureContext: false }),
      "INSECURE_CONTEXT",
    );
    expect(calls).toHaveLength(0);
  });

  it("reports Permissions-Policy blocks before requesting", async () => {
    const { geolocation, calls } = fakeGeolocation([]);
    await expectReason(
      detectCurrentLocation({
        geolocation,
        isSecureContext: true,
        policyAllowsGeolocation: false,
      }),
      "POLICY_BLOCKED",
    );
    expect(calls).toHaveLength(0);
  });

  it("rejects invalid coordinates instead of filling the form", async () => {
    const { geolocation } = fakeGeolocation([{ ok: true, latitude: 0, longitude: 0 }]);
    await expectReason(
      detectCurrentLocation({ geolocation, isSecureContext: true }),
      "INVALID_COORDINATES",
    );
  });

  it("treats a missing accuracy value as null", async () => {
    const { geolocation } = fakeGeolocation([
      { ok: true, latitude: 13.1, longitude: 80.2, accuracy: Number.NaN },
    ]);
    const result = await detectCurrentLocation({ geolocation, isSecureContext: true });
    expect(result.accuracy).toBeNull();
  });
});

describe("validateCoordinates / isPoorAccuracy", () => {
  it("validates ranges", () => {
    expect(validateCoordinates(13.08, 80.27)).toBe(true);
    expect(validateCoordinates(91, 80)).toBe(false);
    expect(validateCoordinates(13, 181)).toBe(false);
    expect(validateCoordinates(Number.NaN, 80)).toBe(false);
    expect(validateCoordinates(0, 0)).toBe(false);
  });

  it("flags poor accuracy", () => {
    expect(isPoorAccuracy(25)).toBe(false);
    expect(isPoorAccuracy(100)).toBe(false);
    expect(isPoorAccuracy(101)).toBe(true);
    expect(isPoorAccuracy(null)).toBe(true);
  });
});

