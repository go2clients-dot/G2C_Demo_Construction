import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateHaversineDistanceMeters, type LiveEmployeeTrackingItem, type LiveEmployeeTrackingResponse } from "@tavattam/shared";
import { LiveEmployeeTrackingPanel } from "./LiveEmployeeTrackingPanel";
import { formatTrackingRecordedTime, trackingDate } from "./liveTrackingModel";
import { employeeMarkerInitials } from "../../lib/employeeAvatarMarker";
import { nextRoadBatch, roadMatchRuns, routeEdgeKey, validatedRoadEdges } from "../../lib/googleRoads";
import { buildMovementTimeline, displayRoutePaths, movementEventAt, playbackPoseAt, buildDailyLocationTimeline, playbackLocationAt, dailyRouteDistance, shiftTrackingDate, filterTrackingItems, recordedRouteSegments, LIVE_TRACKING_ACTIVE_REFRESH_MS, LIVE_TRACKING_REFRESH_MS, LIVE_TRACKING_STATIONARY_REFRESH_MS, liveTrackingRefreshMs, startLiveTrackingPolling, statusAt, trackingHistoryRefreshMs } from "./liveTrackingModel";

vi.mock("../../lib/api", () => ({ api: vi.fn() }));

const time = Date.parse("2026-11-30T08:00:00.000Z");
const item: LiveEmployeeTrackingItem = {
  employeeId: "emp", employeeCode: "E01", fullName: "Mala Raman", projectId: "p1", projectName: "North Site",
  departmentId: "d1", departmentName: "Engineering", sessionId: "s1", checkInTime: new Date(time).toISOString(),
  status: "ACTIVE", locationStatus: "LIVE", projects: [{ id: "p1", name: "North Site" }], lastInterruption: null,
  latestFix: { latitude: 13.08, longitude: 80.28, accuracyMeters: 10, recordedAt: new Date(time).toISOString(), receivedAt: new Date(time).toISOString() },
};
const snapshot: LiveEmployeeTrackingResponse = { asOf: new Date(time).toISOString(), intervalSeconds: 60, items: [item], geofences: [] };

afterEach(() => vi.useRealTimers());

describe("Live Tracking dashboard UI", () => {
  it("defaults to the business date and renders a bounded single-date picker and historical notice", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T18:30:00.000Z"));
    const render = (path: string) => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(LiveEmployeeTrackingPanel)));
    const todayPage = render("/live-location");
    expect(todayPage).toContain('aria-label="Location date"');
    expect(todayPage).toContain('max="2026-12-01"');
    expect(todayPage).toContain('value="2026-12-01"');
    expect(todayPage).not.toContain("Automatic refresh paused");
    const historicalPage = render("/live-location?date=2026-11-29");
    expect(historicalPage).toContain('value="2026-11-29"');
    expect(historicalPage).toContain("Historical locations");
    expect(historicalPage).toContain("Asia/Kolkata (IST)");
    expect(historicalPage).toContain("Automatic refresh paused");
    for (const invalid of [null, "", "2026-02-30", "2026-13-01", "2027-01-01", "2026-1-01"]) {
      expect(trackingDate(invalid, "2026-12-01")).toBe("2026-12-01");
    }
    expect(trackingDate("2024-02-29", "2026-12-01")).toBe("2024-02-29");
    expect(formatTrackingRecordedTime("2026-11-30T18:30:00.000Z")).toContain("1 Dec 2026");
  });
  it("renders accessible filter and map controls and waits for explicit session selection", () => {
    const page = renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(LiveEmployeeTrackingPanel)));
    for (const label of ["Live Location", "Search employee", "Project", "Department", "Tracking status"]) {
      expect(page).toContain(label);
    }
    expect(page).toContain("Cutoff Reached");
    expect(page).not.toContain("View session history");
  });

  it("combines employee, project, department and status filters", () => {
    const office = { ...item, employeeId: "emp2", employeeCode: "E02", projectId: null, locationStatus: "NOT_STARTED" as const };
    const all = [item, office, { ...item, employeeId: "emp3", departmentId: "d2", employeeCode: "E09" }];
    expect(filterTrackingItems(all, { search: " e01 ", project: "p1", department: "d1", status: "LIVE" })).toEqual([item]);
    expect(filterTrackingItems(all, { search: "raman", project: "p1", department: "d1", status: "NOT_STARTED" })).toEqual([office]);
  });

  it("ages live readings and never connects explicit gaps or missing GPS intervals", () => {
    expect(statusAt(item, 60, time + 150_000)).toBe("LIVE");
    expect(statusAt(item, 60, time + 150_001)).toBe("INTERRUPTED");
    expect(statusAt({ ...item, locationStatus: "CHECKED_OUT" }, 60, time + 150_001)).toBe("CHECKED_OUT");
    const fix = item.latestFix!;
    const shiftFix = (offset: number, isGapStart = 0) => ({ ...fix, isGapStart, recordedAt: new Date(time + offset).toISOString() });
    expect(recordedRouteSegments([fix, shiftFix(30_000), shiftFix(60_000, 1), shiftFix(220_000)], 150)
      .map((segment) => segment.length)).toEqual([2, 1, 1]);
  });

  it("accumulates 1-second adaptive movement and tracks active session start when only 1 point exists", () => {
    const startIso = new Date(time).toISOString();
    const single = buildMovementTimeline({
      intervalSeconds: 60, punches: [],
      sessions: [{ id: "active-1", sessionStatus: "ACTIVE", startedAt: startIso, adaptiveSampling: true, points: [item.latestFix!] }],
    });
    expect(single.hasValidSession).toBe(true);
    expect(single.activeStartedAt).toBe(time);
    expect(single.distanceMeters).toBeNull();

    const oneHzPoints = [0, 1, 2, 3, 4].map((sec) => ({
      ...item.latestFix!,
      latitude: 13.08 + (sec * 5) / 111_000,
      accuracyMeters: 8,
      recordedAt: new Date(time + sec * 1000).toISOString(),
    }));
    const route = buildMovementTimeline({
      intervalSeconds: 60, punches: [],
      sessions: [{ id: "active-2", sessionStatus: "ACTIVE", startedAt: startIso, adaptiveSampling: true, points: oneHzPoints }],
    });
    expect(route.distanceMeters).toBeCloseTo(20, 0);
    expect(route.observedMs).toBe(4_000);
    expect(route.fixes).toHaveLength(5);
  });

  it("uses initials and estimates distance only along recorded continuous segments", () => {
    expect(employeeMarkerInitials("  Mala Devi Raman ")).toBe("MR");
    expect(employeeMarkerInitials("மாலா")).toBe("ம");
    expect(shiftTrackingDate("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftTrackingDate("2026-12-31", 1)).toBe("2027-01-01");
    const fix = item.latestFix!;
    const moved = { ...fix, latitude: fix.latitude + 0.001, recordedAt: new Date(time + 30_000).toISOString() };
    const afterGap = { ...moved, longitude: 90, isGapStart: 1, recordedAt: new Date(time + 60_000).toISOString() };
    expect(dailyRouteDistance({ intervalSeconds: 60, punches: [],
      sessions: [{ id: "a", points: [fix, moved, afterGap] }, { id: "b", points: [afterGap] }],
    })).toBeCloseTo(111.2, 1);
  });

  it("plays only recorded fixes and hides the cursor inside explicit and elapsed-time gaps", () => {
    const fix = (offset: number, isGapStart = 0) => ({ ...item.latestFix!,
      latitude: 13 + offset / 10_000_000, recordedAt: new Date(time + offset).toISOString(), isGapStart,
    });
    const a = fix(0), b = fix(30_000), c = fix(60_000, 1), d = fix(240_000);
    const { entries, fixes } = buildDailyLocationTimeline({
      intervalSeconds: 60, sessions: [{ id: "session", points: [a, b, c, d] }],
      punches: [{ kind: "IN", latitude: 14, longitude: 80, recordedAt: new Date(time - 10_000).toISOString() }],
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["punch", "fix", "fix", "gap", "fix", "gap", "fix"]);
    expect(playbackLocationAt(fixes, time - 1)).toBeNull();
    expect(playbackLocationAt(fixes, time + 15_000)).toBe(a);
    expect(playbackLocationAt(fixes, time + 30_000)).toBe(b);
    expect(playbackLocationAt(fixes, time + 30_001)).toBeNull();
    expect(playbackLocationAt(fixes, time + 60_000)).toBe(c);
    expect(playbackLocationAt(fixes, time + 180_000)).toBeNull();
    expect(playbackLocationAt(fixes, time + 240_000)).toBe(d);
    expect(playbackLocationAt(fixes, time + 240_001)).toBeNull();
  });

  it("reports only stops supported by repeated accurate stationary observations", () => {
    const fix = (seconds: number, latitude: number, locationSource = "MOBILE_BACKGROUND", isGapStart = 0) =>
      ({ ...item.latestFix!, latitude, recordedAt: new Date(time + seconds * 1000).toISOString(), locationSource, isGapStart });
    const points = [
      fix(0, 13), fix(60, 13.001), fix(120, 13.001, "MOBILE_STATIONARY"), fix(180, 13.001, "MOBILE_STATIONARY"),
      fix(240, 13.002), fix(420, 13.002, "MOBILE_STATIONARY", 1), fix(480, 13.002, "MOBILE_STATIONARY"),
      fix(540, 13.003), fix(600, 13.004), fix(660, 13.004, "MOBILE_STATIONARY"), fix(720, 13.004, "MOBILE_STATIONARY"),
    ];
    const { events, observedMs } = buildMovementTimeline({ intervalSeconds: 60, punches: [],
      sessions: [{ id: "day", points, startedAt: points[0]!.recordedAt, actualEndTime: new Date(time + 780_000).toISOString() }],
    });
    expect(events.filter((event) => event.kind === "stop").map((event) => [event.time - time, event.until! - event.time]))
      .toEqual([[60_000, 120_000], [600_000, 120_000]]);
    expect(events.filter((event) => event.kind === "gap")).toMatchObject([{ time: time + 240_000, until: time + 420_000 }]);
    expect(events.filter((event) => event.kind === "travel").every((event) => event.distanceMeters! >= 30)).toBe(true);
    expect(events[0]?.kind).toBe("start");
    expect(events.at(-1)?.kind).toBe("end");
    expect(observedMs).toBe(540_000);
  });

  it("matches only sustained reliable driving and rejects incomplete or distant road geometry", () => {
    const point = (offset: number, latitude: number) => ({
      ...item.latestFix!, latitude, recordedAt: new Date(time + offset).toISOString(),
    });
    const gps = [point(0, 13), point(20_000, 13.0018), point(40_000, 13.0036)];
    const stopped = { ...point(60_000, 13.0036), locationSource: "MOBILE_STATIONARY" };
    expect(roadMatchRuns([[...gps, stopped]])).toEqual([gps]);
    expect(roadMatchRuns([[gps[0]!, gps[1]!, { ...gps[2]!, isGapStart: 1 }]])).toEqual([]);
    expect(roadMatchRuns([[point(0, 13), point(60_000, 13.0018), point(120_000, 13.0036)]])).toEqual([]);

    const anchors = gps.map(({ latitude, longitude }, originalIndex) => ({ originalIndex, location: { latitude, longitude } }));
    const corner = { location: { latitude: 13.0009, longitude: item.latestFix!.longitude + 0.00015 } };
    const matched = validatedRoadEdges(gps, { snappedPoints: [anchors[0]!, corner, anchors[1]!, anchors[2]!] });
    expect(matched?.get(routeEdgeKey(gps[0]!, gps[1]!))).toHaveLength(3);
    expect(displayRoutePaths(gps, matched!)).toHaveLength(1);
    expect(validatedRoadEdges(gps, { snappedPoints: anchors.slice(0, 2) })?.size).toBe(1);
    expect(validatedRoadEdges(gps, { snappedPoints: [{ ...anchors[0]!, location: { ...anchors[0]!.location, longitude: 81 } },
      anchors[1]!, anchors[2]!] })?.has(routeEdgeKey(gps[1]!, gps[2]!))).toBe(true);
    expect(validatedRoadEdges(gps, { snappedPoints: [anchors[0]!, { location: { latitude: 14, longitude: 80 } }, anchors[1]!, anchors[2]!] })?.size).toBe(1);
    expect(validatedRoadEdges(gps, { snappedPoints: anchors, warningMessage: "Unreliable path" })).toBeNull();
  });

  it("covers every eligible run and growing tail in bounded batches without revisiting completed edges", () => {
    const north = (index: number, extra = {}) => ({ ...item.latestFix!, latitude: 13 + index * 0.0001, accuracyMeters: 4,
      locationSource: "MOBILE_BACKGROUND_VEHICLE", recordedAt: new Date(time + index * 4_000).toISOString(), ...extra });
    const run = Array.from({ length: 202 }, (_, i) => north(i));
    const walking = run.slice(0, 5).map((point) => ({ ...point, locationSource: "MOBILE_BACKGROUND" }));
    expect(roadMatchRuns([walking])).toEqual([]);
    expect(roadMatchRuns(Array.from({ length: 12 }, (_, i) =>
      [north(i * 5, { isGapStart: 1 }), north(i * 5 + 1), north(i * 5 + 2)]
    ))).toHaveLength(12);
    const seen = new Set<string>();
    const batches = [];
    for (let next = nextRoadBatch(run, seen); next; next = nextRoadBatch(run, seen)) {
      batches.push(next.length);
      next.slice(1).forEach((point, i) => seen.add(routeEdgeKey(next![i]!, point)));
    }
    expect(batches).toEqual([100, 100, 6]);
    expect(seen.size).toBe(201);
    expect(nextRoadBatch([...run, north(202)], seen)).toEqual([north(200), north(201), north(202)]);
  });

  it("preserves good road groups around an invalid anchor and uses measured geometry for the rejected edges", () => {
    const points = Array.from({ length: 5 }, (_, i) => ({ ...item.latestFix!, latitude: 13 + i * 0.0007,
      recordedAt: new Date(time + i * 10_000).toISOString() }));
    const snappedPoints = points.map(({ latitude, longitude }, originalIndex) =>
      ({ originalIndex, location: { latitude, longitude: longitude + (originalIndex === 2 ? 0.0002 : 0.00002) } }));
    const roads = validatedRoadEdges(points, { snappedPoints })!;
    expect([...roads.keys()]).toEqual([routeEdgeKey(points[0]!, points[1]!), routeEdgeKey(points[3]!, points[4]!)]);
    expect(validatedRoadEdges(points, { snappedPoints: [snappedPoints[0]!, snappedPoints[2]!, snappedPoints[1]!] })).toBeNull();
    expect(displayRoutePaths(points, roads)[1]).toEqual(points.slice(1, 4));
    const { fixes } = buildMovementTimeline({ intervalSeconds: 60, punches: [], sessions: [{ id: "journey", points }] });
    expect(playbackPoseAt(fixes, time + 5000, roads)?.longitude).toBe(snappedPoints[0]!.location.longitude);
    expect(playbackPoseAt(fixes, time + 15_000, roads)?.longitude).toBe(points[0]!.longitude);
  });

  it("interpolates headings within recorded spans and highlights gaps without placing a marker inside them", () => {
    const first = item.latestFix!;
    const second = { ...first, latitude: first.latitude + 0.001, recordedAt: new Date(time + 20_000).toISOString() };
    const third = { ...second, longitude: 80.3, recordedAt: new Date(time + 60_000).toISOString(), isGapStart: 1 };
    const { fixes, events } = buildMovementTimeline({
      intervalSeconds: 60, punches: [], sessions: [{ id: "session", points: [first, second, third] }],
    });
    expect(playbackPoseAt(fixes, time + 10_000, new Map())).toMatchObject({ latitude: first.latitude + 0.0005, heading: 0 });
    const roads = new Map([
      [routeEdgeKey(first, second), [first, { latitude: first.latitude, longitude: first.longitude + 0.0001 }, second]],
      [routeEdgeKey(second, third), [second, third]],
    ]);
    expect(playbackPoseAt(fixes, time + 1_000, roads)?.heading).toBeCloseTo(90, 1);
    expect(playbackPoseAt(fixes, time + 30_000, roads)).toBeNull();
    expect(movementEventAt(events, time + 30_000)?.kind).toBe("gap");
    expect(playbackPoseAt(fixes, time + 60_000, roads)).toMatchObject({ longitude: third.longitude });
  });

  it("uses the adaptive session policy for turns, stationary evidence and gaps across midnight and a later OT session", () => {
    const start = Date.parse("2026-11-30T18:29:00Z"); // 23:59 IST
    const stamp = (seconds: number) => new Date(start + seconds * 1000).toISOString();
    const gps = (seconds: number, lat: number, lng: number, stationary = false, gap = false) => ({
      latitude: lat, longitude: lng, accuracyMeters: 8, recordedAt: stamp(seconds), receivedAt: stamp(2_000),
      locationSource: stationary ? "MOBILE_STATIONARY" : "MOBILE_BACKGROUND", isGapStart: Number(gap),
    });
    const first = gps(0, 13, 80), turn = gps(10, 13.001, 80), arrive = gps(20, 13.001, 80.001);
    const resume = gps(155, 13.002, 80.001), secondStop = gps(170, 13.003, 80.001);
    const depart = gps(310, 13.003, 80.002), afterShortGap = gps(370, 13.004, 80.004), next = gps(380, 13.004, 80.005);
    const afterExtendedGap = gps(560, 13.008, 80.009, false, true), final = gps(570, 13.009, 80.009);
    const regular = [first, turn, arrive, gps(80, 13.001, 80.001, true), gps(140, 13.001, 80.001, true), resume,
      secondStop, gps(230, 13.003, 80.001, true), gps(290, 13.003, 80.001, true), depart, afterShortGap, next, afterExtendedGap, final];
    const otStart = gps(1_000, 13.014, 80.01), otEnd = gps(1_020, 13.015, 80.011);
    const model = buildMovementTimeline({ intervalSeconds: 300, punches: [], attendance: { checkIn: stamp(-60), checkOut: stamp(600) }, sessions: [
      { id: "ot", startedAt: stamp(995), actualEndTime: stamp(1_025), adaptiveSampling: true, points: [otStart, otEnd] },
      { id: "regular", startedAt: stamp(0), actualEndTime: stamp(600), adaptiveSampling: true, reportingIntervalSeconds: 60,
        points: [...regular].reverse() },
    ] });
    expect(model.routes).toMatchObject([{ id: "regular" }, { id: "ot", paths: [[otStart, otEnd]] }]);
    expect(model.routes[0]?.paths[0]).toEqual([first, turn, arrive]);
    const measured = model.routes.flatMap((route) => route.paths).reduce((total, path) => total + path.slice(1).reduce((sum, point, i) => {
      const previous = path[i]!;
      return sum + calculateHaversineDistanceMeters(previous.latitude, previous.longitude, point.latitude, point.longitude);
    }, 0), 0);
    expect(model.distanceMeters).toBeCloseTo(measured, 5);
    expect(model.observedMs).toBe(350_000);
    expect(model.movementMs).toBe(110_000);
    expect(model.stationaryMs).toBe(240_000);
    expect(model.attendanceMs).toBe(660_000);
    expect(model.events.filter((event) => event.kind === "gap").map(({ time, until }) => [time, until]))
      .toEqual([[start + 310_000, start + 370_000], [start + 380_000, start + 560_000]]);
    expect(model.events.filter((event) => event.kind === "resume")).toHaveLength(2);
    expect(model.events.filter((event) => event.kind === "offDuty")).toMatchObject([{ time: start + 600_000, until: start + 995_000 }]);
    expect(model.events.filter((event) => ["start", "end"].includes(event.kind)).map((event) => event.point)).toEqual([first, final, otStart, otEnd]);
    expect(playbackPoseAt(model.fixes, start + 50_000, new Map())).toMatchObject({ latitude: arrive.latitude, longitude: arrive.longitude });
    expect(playbackPoseAt(model.fixes, start + 340_000, new Map())).toBeNull();
    expect(playbackPoseAt(model.fixes, start + 900_000, new Map())).toBeNull();
    expect(movementEventAt(model.events, start + 370_000)?.kind).toBe("resume");
  });

  it("does not create a route or stop from drift, weak fixes, or attendance punch markers alone", () => {
    const first = item.latestFix!;
    const drift = { ...first, latitude: first.latitude + 0.00005, recordedAt: new Date(time + 20_000).toISOString() };
    const weak = { ...drift, latitude: 14, accuracyMeters: 70, recordedAt: new Date(time + 30_000).toISOString() };
    const last = { ...drift, recordedAt: new Date(time + 45_000).toISOString() };
    const punches = [{ ...first, kind: "IN" as const }, { ...last, kind: "OUT" as const }];
    const empty = buildMovementTimeline({ intervalSeconds: 300, punches, sessions: [] });
    expect(empty).toMatchObject({ fixes: [], events: [], distanceMeters: null, observedMs: 0 });
    const model = buildMovementTimeline({ intervalSeconds: 300, punches, sessions: [{ id: "gps", adaptiveSampling: true,
      points: [first, drift, weak, last] }] });
    expect(model).toMatchObject({ distanceMeters: null, observedMs: 20_000, stationaryMs: 0, movementMs: 0 });
    expect(model.events.map((event) => event.kind)).toEqual(["gap", "resume"]);
    expect(playbackPoseAt(model.fixes, time + 10_000, new Map())).toBeNull();
  });

  it("uses the recorded legacy cadence and explicit interruptions when reading history after a settings change", () => {
    const first = item.latestFix!;
    const after = (seconds: number, lat: number) => ({ ...first, latitude: lat, recordedAt: new Date(time + seconds * 1000).toISOString() });
    const model = buildMovementTimeline({ intervalSeconds: 600, punches: [], sessions: [{ id: "legacy",
      reportingIntervalSeconds: 60, lastInterruptionAt: after(30, 0).recordedAt,
      points: [first, after(60, 13.081), after(220, 13.082), after(250, 13.083)] }] });
    expect(model.routes[0]?.paths.map((path) => path.length)).toEqual([1, 1, 2]);
    expect(model.events.filter((event) => event.kind === "gap")).toHaveLength(2);
    expect(model.distanceMeters).toBeCloseTo(111.2, 1);
    expect(model.observedMs).toBe(30_000);
  });

  it("loads a recorded day once without starting live polling", async () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { hidden: false });
    const load = vi.fn().mockResolvedValue(snapshot);
    const controller = startLiveTrackingPolling({ page, live: false, load, onData: vi.fn(), onError: vi.fn(), onPause: vi.fn() });
    await vi.advanceTimersByTimeAsync(LIVE_TRACKING_REFRESH_MS * 3);
    expect(load).toHaveBeenCalledOnce();
    controller.stop();
  });

  it("selects a fast cadence for moving fixes and a slower cadence for stationary or idle rosters", () => {
    expect(liveTrackingRefreshMs(snapshot)).toBe(LIVE_TRACKING_ACTIVE_REFRESH_MS);
    const stationary = { ...snapshot, items: [{ ...item, latestFix: { ...item.latestFix!, locationSource: "MOBILE_STATIONARY" } }] };
    expect(liveTrackingRefreshMs(stationary)).toBe(LIVE_TRACKING_STATIONARY_REFRESH_MS);
    expect(liveTrackingRefreshMs({ ...snapshot, items: [] })).toBe(LIVE_TRACKING_REFRESH_MS);
    expect(trackingHistoryRefreshMs({ intervalSeconds: 60, punches: [], sessions: [{ id: "s", points: [{ ...item.latestFix!, locationSource: "MOBILE_BACKGROUND" }] }] })).toBe(LIVE_TRACKING_ACTIVE_REFRESH_MS);
    expect(trackingHistoryRefreshMs({ intervalSeconds: 60, punches: [], sessions: [{ id: "s", points: [{ ...item.latestFix!, locationSource: "MOBILE_STATIONARY" }] }] })).toBe(LIVE_TRACKING_STATIONARY_REFRESH_MS);
  });

  it("pauses while hidden, aborts in-flight responses, and stops on tab unmount", async () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { hidden: false });
    let finish!: (response: LiveEmployeeTrackingResponse) => void;
    const load = vi.fn<(signal: AbortSignal) => Promise<LiveEmployeeTrackingResponse>>()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue(snapshot);
    const onData = vi.fn();
    const onPause = vi.fn();
    const controller = startLiveTrackingPolling({ page, load, onData, onPause, onError: vi.fn() });
    expect(load).toHaveBeenCalledTimes(1);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(load.mock.calls[0]![0].aborted).toBe(true);
    finish(snapshot);
    await vi.advanceTimersByTimeAsync(LIVE_TRACKING_REFRESH_MS * 2);
    expect(onData).not.toHaveBeenCalled();
    expect(onPause).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(1);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(LIVE_TRACKING_REFRESH_MS);
    expect(load).toHaveBeenCalledTimes(3);
    expect(onData).toHaveBeenCalledTimes(2);
    controller.stop();
    await vi.advanceTimersByTimeAsync(LIVE_TRACKING_REFRESH_MS * 2);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("deduplicates overlapping manual refresh calls and keeps the polling schedule", async () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { hidden: false });
    let finish!: (response: LiveEmployeeTrackingResponse) => void;
    const load = vi.fn<(signal: AbortSignal) => Promise<LiveEmployeeTrackingResponse>>()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue(snapshot);
    const controller = startLiveTrackingPolling({ page, load, onData: vi.fn(), onPause: vi.fn(), onError: vi.fn() });
    const first = controller.refresh();
    const second = controller.refresh();
    expect(load).toHaveBeenCalledOnce();
    finish(snapshot);
    await first;
    await second;
    await vi.advanceTimersByTimeAsync(LIVE_TRACKING_REFRESH_MS);
    expect(load).toHaveBeenCalledTimes(2);
    controller.stop();
  });
});
