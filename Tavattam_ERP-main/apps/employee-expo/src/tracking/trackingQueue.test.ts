import { describe, expect, it } from "vitest";
import { MAX_QUEUED_POINTS, OFFLINE_MAX_AGE_MS, TrackingQueue, parseTrackingGrant, selectCapturedPoints } from "./trackingQueue";

const now = Date.parse("2026-11-30T10:00:00Z");
const captured = (capturedAt: number) => ({ capturedAt, latitude: 13.08, longitude: 80.27, accuracyMeters: 15 });
const grant = {
  sessionId: "session", attendanceId: "attendance", permit: "signed",
  allowedFrom: now, expiresAt: now + 180_000, intervalSeconds: 60,
};
function storage() {
  const items = new Map<string, string>();
  return { items, get: async (key: string) => items.get(key) ?? null,
    set: async (key: string, value: string) => { items.set(key, value); },
    remove: async (key: string) => { items.delete(key); } };
}

describe("bounded mobile location queue", () => {
  it("retains on retry and separates signed capture periods", async () => {
    const store = storage();
    const queue = new TrackingQueue(store);
    await queue.append("permit-a", [captured(now), captured(now + 60_000)]);
    await queue.append("permit-b", [captured(now + 120_000)]);
    const restored = new TrackingQueue(store);
    const first = await restored.next(now + 200_000);
    expect(first).toEqual({ permit: "permit-a", points: [captured(now), captured(now + 60_000)] });
    expect(await restored.next(now + 200_000)).toEqual(first);
    await restored.acknowledge(2);
    expect(await restored.next(now + 200_000)).toEqual({ permit: "permit-b", points: [captured(now + 120_000)] });
  });

  it("bounds storage, removes expired points and wipes on logout", async () => {
    const store = storage();
    const queue = new TrackingQueue(store);
    const points = Array.from({ length: MAX_QUEUED_POINTS + 4 }, (_, i) => captured(now + i * 1000));
    expect(await queue.append("permit", points)).toBe(true);
    expect(store.items.size).toBe(MAX_QUEUED_POINTS + 1);
    expect((await queue.next(now + 123_000))?.points[0]).toEqual(points[4]);
    expect(await queue.next(now + (MAX_QUEUED_POINTS + 4) * 1000 + OFFLINE_MAX_AGE_MS + 1)).toBeNull();
    await queue.append("permit-b", [captured(now)]);
    await queue.clear();
    expect(store.items.size).toBe(0);
  });

  it("rejects samples outside the original grant, cached fixes, and oversampling", () => {
    expect(parseTrackingGrant(grant, now)).toEqual(grant);
    expect(parseTrackingGrant(grant, grant.expiresAt)).toBeNull();
    expect(parseTrackingGrant({ ...grant, expiresAt: now + 86_400_000 }, now)).toBeNull();
    expect(selectCapturedPoints([
      captured(now - 1), captured(now), captured(now + 1000), captured(now + 60_000),
      { ...captured(now + 120_000), accuracyMeters: 0 }, captured(grant.expiresAt),
      captured(grant.expiresAt + 1),
    ], grant, grant.expiresAt + 10_000, 0)).toEqual([captured(now), captured(now + 60_000)]);
  });
});
