import { describe, expect, it } from "vitest";
import { providerInterval, sampleLocation, type MotionFix, type SamplingState } from "./adaptiveSampling";

const start = 1_800_000_000_000;
const fix = (seconds: number, northMeters = 0, eastMeters = 0, extra: Partial<MotionFix> = {}): MotionFix => ({
  latitude: 13 + northMeters / 111_000,
  longitude: 80 + eastMeters / 108_000,
  accuracyMeters: 6,
  capturedAt: start + seconds * 1000,
  ...extra,
});

describe("adaptive GPS sampling", () => {
  it("records fast travel and corners at 1s target while rejecting noisy fixes and implausible jumps", () => {
    const initial = sampleLocation(fix(0, 0, 0, { speed: 10, heading: 0 }));
    const moving = sampleLocation(fix(5, 45, 0, { speed: 9, heading: 0 }), initial.state);
    expect(moving.state?.motion).toBe("travelling");
    expect(providerInterval(moving.state?.motion)).toBe(1);
    expect(moving.point?.latitude).toBe(fix(5, 45).latitude);
    const turn = sampleLocation(fix(10, 45, 20, { speed: 4, heading: 90 }), moving.state);
    expect(turn.point).toEqual({ ...fix(10, 45, 20, { speed: 4, heading: 90 }), vehicleEvidence: true });
    expect(sampleLocation(fix(15, 3_000, 20), turn.state)).toMatchObject({ state: turn.state, rejection: "implausible" });
    expect(sampleLocation(fix(20, 45, 50, { accuracyMeters: 90 }), turn.state)).toMatchObject({ state: turn.state, rejection: "adaptive_skipped" });
  });

  it("retains 1-second movement samples, slow stop-and-go, and walking without tagging walking as vehicle", () => {
    const feed = (speed: number, seconds: number[], state?: SamplingState, origin = 0) => {
      const points = [];
      for (const t of seconds) {
        const result = sampleLocation(fix(t, origin + (t - seconds[0]!) * speed, 0, { speed, accuracyMeters: 3, heading: 0 }), state);
        state = result.state;
        if (result.point) points.push(result.point);
      }
      return { state, points };
    };
    const oneHz = feed(10, [0, 1, 2, 3, 4, 5]);
    expect(oneHz.points.map((point) => point.capturedAt - start)).toEqual([0, 1000, 2000, 3000, 4000, 5000]);
    const slow = feed(2, [5, 7, 9, 11, 13], oneHz.state, 50);
    expect(slow.points.map((point) => point.capturedAt - start)).toEqual([7000, 9000, 11000, 13000]);
    expect(slow.points.every((point) => point.vehicleEvidence)).toBe(true);
    const walk = feed(1.5, [0, 4, 8, 12, 16, 20]);
    expect(walk.points.every((point) => !point.vehicleEvidence)).toBe(true);
    expect(feed(0, [0, 1, 2, 3, 4]).points).toHaveLength(1);
  });

  it("retains a reliable turn two seconds after the previous sample", () => {
    const initial = sampleLocation(fix(0, 0, 0, { speed: 10, heading: 0, accuracyMeters: 3 }));
    const approach = sampleLocation(fix(4, 40, 0, { speed: 10, heading: 0, accuracyMeters: 3 }), initial.state);
    const turn = sampleLocation(fix(6, 40, 14, { speed: 7, heading: 90, accuracyMeters: 3 }), approach.state);
    expect(turn.point?.capturedAt).toBe(start + 6000);
    expect(turn.point?.longitude).toBe(fix(6, 40, 14).longitude);
  });

  it("keeps bounded stop confirmations, then switches to travel on reliable resumed movement", () => {
    let state: SamplingState | undefined;
    const confirmations: number[] = [];
    for (let time = 0; time <= 180; time += 10) {
      const result = sampleLocation(fix(time, time % 20 ? 4 : 0, 2, { speed: 0 }), state);
      state = result.state;
      if (result.point?.stationaryEvidence) confirmations.push(time);
    }
    expect(state?.motion).toBe("stationary");
    expect(providerInterval(state?.motion)).toBe(10);
    expect(confirmations).toEqual([30, 90, 150]);
    const resumed = sampleLocation(fix(185, 42, 2, { speed: 8 }), state);
    expect(resumed.state?.motion).toBe("travelling");
    expect(resumed.point?.stationaryEvidence).toBeUndefined();
    expect(resumed.point?.capturedAt).toBe(start + 185_000);
  });

  it("marks shorter gaps while travelling, without inferring an intervening stop or route", () => {
    const initial = sampleLocation(fix(0));
    const travelling = sampleLocation(fix(10, 100, 0, { speed: 10 }), initial.state);
    const later = sampleLocation(fix(65, 340, 0, { speed: 10 }), travelling.state);
    expect(later.point).toEqual({ ...fix(65, 340, 0, { speed: 10 }), gapBefore: true });
  });

  it("starts fresh after missing observations instead of treating the interval as a stop", () => {
    const initial = sampleLocation(fix(0));
    const later = sampleLocation(fix(180), initial.state);
    expect(later.point).toEqual({ ...fix(180), gapBefore: true });
    expect(later.state).toMatchObject({ motion: "searching", observations: 1, stationarySince: start + 180_000 });
  });
});
