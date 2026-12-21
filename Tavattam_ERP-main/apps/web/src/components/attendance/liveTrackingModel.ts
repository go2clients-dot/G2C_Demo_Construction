import { routeEdgeKey, type RoadEdges, type RouteCoordinate } from "../../lib/googleRoads";
import { isStationaryTrackingSource,
  ADAPTIVE_TRACKING_LOCATION_GAP_SECONDS,
  ADAPTIVE_TRACKING_MOVEMENT_GAP_SECONDS,
  EMPLOYEE_TRACKING_STALE_INTERVALS,
  calculateHaversineDistanceMeters,
  hasValidGpsCoordinates,
  type AttendanceLocationMarker,
  type EmployeeDailyTrackingHistory,
  type LiveEmployeeTrackingItem,
  type LiveEmployeeTrackingResponse,
  type LiveLocationStatus,
  type TrackingHistoryPoint,
} from "@tavattam/shared";

export const LIVE_TRACKING_ACTIVE_REFRESH_MS = 5_000;
export const LIVE_TRACKING_STATIONARY_REFRESH_MS = 15_000;
export const LIVE_TRACKING_REFRESH_MS = 30_000;
const LIVE_TRACKING_RETRY_BASE_MS = 5_000;
const LIVE_TRACKING_RETRY_MAX_MS = 30_000;
export const TRACKING_STATUS_LABELS: Record<LiveLocationStatus, string> = {
  LIVE: "Live",
  INTERRUPTED: "Interrupted",
  CHECKED_OUT: "Checked Out",
  CUTOFF_REACHED: "Cutoff Reached",
  NOT_STARTED: "Not Started",
};

export function trackingDate(requested: string | null, today: string) {
  if (!requested || !/^\d{4}-\d{2}-\d{2}$/.test(requested) || requested < "2000-01-01" || requested > today) return today;
  const parsed = new Date(`${requested}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === requested ? requested : today;
}

const recordedTimeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "medium",
});

export function formatTrackingRecordedTime(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? recordedTimeFormat.format(new Date(value)) : "—";
}

export function statusAt(item: LiveEmployeeTrackingItem, intervalSeconds: number, asOf: number): LiveLocationStatus {
  if (item.locationStatus === "LIVE" &&
      asOf - trackingContactTime(item) > (item.reportingIntervalSeconds ?? intervalSeconds) * EMPLOYEE_TRACKING_STALE_INTERVALS * 1000) return "INTERRUPTED";
  return item.locationStatus;
}

export function trackingContactTime(item: LiveEmployeeTrackingItem) {
  return Math.max(item.lastHeartbeatAt ? Date.parse(item.lastHeartbeatAt) : 0, item.latestFix ? Date.parse(item.latestFix.recordedAt) : 0);
}

export function trackingMarkerPosition(item: LiveEmployeeTrackingItem) {
  if (!item.latestFix) return item.attendanceLocation;
  return item.attendanceLocation && Date.parse(item.attendanceLocation.recordedAt) > Date.parse(item.latestFix.recordedAt)
    ? item.attendanceLocation : item.latestFix;
}

export function shiftTrackingDate(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function filterTrackingItems(items: LiveEmployeeTrackingItem[], filters: {
  search: string; project: string; department: string; status: string;
}) {
  const search = filters.search.trim().toLowerCase();
  return items.filter((item) =>
    (!search || `${item.fullName} ${item.employeeCode}`.toLowerCase().includes(search)) &&
    (!filters.project || (item.projectId ? filters.project === item.projectId : item.projects.some((project) => project.id === filters.project))) &&
    (!filters.department || filters.department === item.departmentId) &&
    (!filters.status || filters.status === item.locationStatus),
  );
}

type TrackingSession = EmployeeDailyTrackingHistory["sessions"][number];
const pointTime = (point: TrackingHistoryPoint | AttendanceLocationMarker) => Date.parse(point.recordedAt);
const STOP_RADIUS_METERS = 30;
const STOP_ACCURACY_METERS = 25;
const MIN_STOP_MS = 120_000;
const stationaryEvidence = (point: TrackingHistoryPoint) => isStationaryTrackingSource(point.locationSource);

export function recordedRouteSegments(points: TrackingHistoryPoint[], gapSeconds: number,
  adaptive = false, interruptionAt = NaN) {
  const segments: TrackingHistoryPoint[][] = [];
  let current: TrackingHistoryPoint[] | undefined;
  for (const point of [...points].sort((a, b) => pointTime(a) - pointTime(b))) {
    if (!Number.isFinite(pointTime(point)) || !hasValidGpsCoordinates(point.latitude, point.longitude) ||
        !(point.accuracyMeters > 0 && point.accuracyMeters <= (adaptive ? 45 : 100))) {
      current = undefined;
      continue;
    }
    const previous = current?.at(-1);
    if (previous && pointTime(point) === pointTime(previous) && !point.isGapStart) continue;
    const nearbyStationary = previous && (stationaryEvidence(previous) || stationaryEvidence(point)) &&
      previous.accuracyMeters <= STOP_ACCURACY_METERS && point.accuracyMeters <= STOP_ACCURACY_METERS &&
      distanceBetween(previous, point) <= STOP_RADIUS_METERS;
    const allowedGap = adaptive ? (nearbyStationary ? ADAPTIVE_TRACKING_LOCATION_GAP_SECONDS : ADAPTIVE_TRACKING_MOVEMENT_GAP_SECONDS) : gapSeconds;
    if (!previous || point.isGapStart || pointTime(point) - pointTime(previous) > allowedGap * 1000 ||
        !plausibleEdge(previous, point) ||
        (pointTime(previous) < interruptionAt && interruptionAt <= pointTime(point))) {
      current = [];
      segments.push(current);
    }
    current!.push(point);
  }
  return segments;
}

type ObservedEdge = "movement" | "stop" | "uncertain";
export type RoutePlaybackFix = { point: TrackingHistoryPoint; time: number; sessionId: string; startsSegment: boolean; edgeFromPrevious?: ObservedEdge; stopAnchor?: TrackingHistoryPoint };
export type TrackingRouteSession = { id: string; active: boolean; lastPointAt?: string; paths: TrackingHistoryPoint[][] };
type DailyLocationEntry =
  | { kind: "fix"; time: number; point: TrackingHistoryPoint }
  | { kind: "punch"; time: number; point: AttendanceLocationMarker }
  | { kind: "gap"; time: number; until?: number }
  | { kind: "offDuty"; time: number; until: number };

export function buildDailyLocationTimeline(history: EmployeeDailyTrackingHistory) {
  const { fixes, events } = buildMovementTimeline(history);
  const entries: DailyLocationEntry[] = fixes.map(({ point, time }) => ({ kind: "fix", point, time }));
  for (const event of events) {
    if (event.kind === "gap") entries.push({ kind: "gap", time: event.time, until: event.until });
    if (event.kind === "offDuty" && event.until !== undefined) entries.push({ kind: "offDuty", time: event.time, until: event.until });
  }
  for (const point of history.punches) {
    const time = pointTime(point);
    if (Number.isFinite(time) && hasValidGpsCoordinates(point.latitude, point.longitude)) entries.push({ kind: "punch", time, point });
  }
  return { fixes, entries: entries.sort((a, b) => a.time - b.time) };
}

function playbackIndex(fixes: RoutePlaybackFix[], time: number) {
  let low = 0;
  let high = fixes.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (fixes[mid]!.time <= time) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

export function playbackLocationAt(fixes: RoutePlaybackFix[], time: number) {
  const index = playbackIndex(fixes, time);
  const previous = fixes[index];
  const next = fixes[index + 1];
  if (!previous || (!next && time > previous.time)) return null;
  if (previous.time === time) return previous.point;
  if (!next || next.sessionId !== previous.sessionId || next.startsSegment || next.edgeFromPrevious === "uncertain") return null;
  return next.stopAnchor ?? previous.point;
}

export function headingBetween(a: RouteCoordinate, b: RouteCoordinate) {
  const rad = Math.PI / 180;
  const delta = (b.longitude - a.longitude) * rad;
  const latA = a.latitude * rad;
  const latB = b.latitude * rad;
  return (Math.atan2(Math.sin(delta) * Math.cos(latB),
    Math.cos(latA) * Math.sin(latB) - Math.sin(latA) * Math.cos(latB) * Math.cos(delta)) / rad + 360) % 360;
}

export function playbackPoseAt(fixes: RoutePlaybackFix[], time: number, roads: RoadEdges) {
  const index = playbackIndex(fixes, time);
  const fix = fixes[index];
  if (!fix) return null;
  const next = fixes[index + 1];
  const previous = fixes[index - 1];
  if (!next || next.sessionId !== fix.sessionId || next.startsSegment || next.edgeFromPrevious === "uncertain") {
    if (time !== fix.time) return null;
    const previousMovement = previous?.sessionId === fix.sessionId && fix.edgeFromPrevious === "movement" ? previous : undefined;
    const incoming = previousMovement ? roads.get(routeEdgeKey(previousMovement.point, fix.point)) : undefined;
    return { ...(incoming?.at(-1) ?? fix.point), heading: incoming && incoming.length >= 2
      ? headingBetween(incoming.at(-2)!, incoming.at(-1)!)
      : previousMovement ? headingBetween(previousMovement.point, fix.point) : undefined };
  }
  if (next.edgeFromPrevious === "stop") return { ...(time === fix.time ? fix.point : next.stopAnchor ?? fix.point), heading: undefined };
  const path = roads.get(routeEdgeKey(fix.point, next.point)) ?? [fix.point, next.point];
  const lengths = path.slice(1).map((point, i) => distanceBetween(path[i]!, point));
  const fraction = (time - fix.time) / (next.time - fix.time);
  let remaining = fraction * lengths.reduce((sum, length) => sum + length, 0);
  let indexAlong = 0;
  while (indexAlong < lengths.length - 1 && remaining > lengths[indexAlong]!) {
    remaining -= lengths[indexAlong]!;
    indexAlong++;
  }
  const a = path[indexAlong]!;
  const b = path[indexAlong + 1]!;
  const length = lengths[indexAlong]!;
  const progress = length ? Math.min(1, remaining / length) : 0;
  return {
    latitude: a.latitude + (b.latitude - a.latitude) * progress,
    longitude: a.longitude + (b.longitude - a.longitude) * progress,
    heading: length >= 1 ? headingBetween(a, b) : undefined,
  };
}

export function displayRoutePaths(segment: TrackingHistoryPoint[], roads: RoadEdges) {
  if (segment.length <= 1) return [segment];
  const paths: RouteCoordinate[][] = [];
  for (let i = 1; i < segment.length; i++) {
    const a = segment[i - 1]!;
    const b = segment[i]!;
    const edge = roads.get(routeEdgeKey(a, b)) ?? [a, b];
    const path = paths.at(-1);
    const last = path?.at(-1);
    if (last && last.latitude === edge[0]!.latitude && last.longitude === edge[0]!.longitude) path!.push(...edge.slice(1));
    else paths.push([...edge]);
  }
  return paths;
}

export function movementEventAt(events: MovementTimelineEvent[], time: number) {
  const boundary = events.find((event) => event.time === time && (event.kind === "resume" || event.kind === "start" || event.kind === "end"));
  if (boundary) return boundary;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.time <= time && (event.until !== undefined ? time < event.until : time === event.time)) return event;
  }
  return undefined;
}

export type MovementTimelineEvent = {
  kind: "start" | "travel" | "stop" | "gap" | "resume" | "end" | "offDuty";
  sessionId?: string;
  time: number;
  until?: number;
  point?: TrackingHistoryPoint;
  distanceMeters?: number;
};

function distanceBetween(a: RouteCoordinate, b: RouteCoordinate) {
  return calculateHaversineDistanceMeters(a.latitude, a.longitude, b.latitude, b.longitude);
}

function plausibleEdge(a: TrackingHistoryPoint, b: TrackingHistoryPoint) {
  const seconds = (pointTime(b) - pointTime(a)) / 1000;
  return distanceBetween(a, b) <= a.accuracyMeters + b.accuracyMeters + seconds * 65;
}

function reliableMovementDistance(a: TrackingHistoryPoint, b: TrackingHistoryPoint, adaptive = false) {
  if (stationaryEvidence(a) && stationaryEvidence(b)) return 0;
  const distance = distanceBetween(a, b);
  const seconds = (pointTime(b) - pointTime(a)) / 1000;
  if (adaptive && a.accuracyMeters <= 25 && b.accuracyMeters <= 25 && !stationaryEvidence(a) && !stationaryEvidence(b) &&
      seconds > 0 && seconds <= 5 && distance >= 2 && distance / seconds >= 0.8) {
    return distance;
  }
  const minimum = stationaryEvidence(a) || stationaryEvidence(b) ? STOP_RADIUS_METERS : 8;
  return distance >= minimum && distance > a.accuracyMeters + b.accuracyMeters ? distance : 0;
}

function confirmedStops(points: TrackingHistoryPoint[]) {
  const result: Array<{ start: number; end: number }> = [];
  if (!points.some(stationaryEvidence)) return result;
  for (let start = 0; start + 2 < points.length; start++) {
    const anchor = points[start]!;
    if (anchor.accuracyMeters > STOP_ACCURACY_METERS) continue;
    let count = Number(stationaryEvidence(anchor));
    let end = start;
    while (end + 1 < points.length) {
      const next = points[end + 1]!;
      if (next.accuracyMeters > STOP_ACCURACY_METERS || distanceBetween(anchor, next) > STOP_RADIUS_METERS ||
          distanceBetween(points[end]!, next) > STOP_RADIUS_METERS) break;
      end++;
      count += Number(stationaryEvidence(next));
    }
    if (end - start >= 2 && count >= 2 && pointTime(points[end]!) - pointTime(anchor) >= MIN_STOP_MS) {
      result.push({ start, end });
      start = end;
    }
  }
  return result;
}

function sessionEnd(session: TrackingSession) {
  return Date.parse(session.actualEndTime ??
    (session.stopReason === "ATTENDANCE_WINDOW_ENDED" ? session.configuredCutoffAt : undefined) ?? "");
}

export function buildMovementTimeline(history: EmployeeDailyTrackingHistory) {
  const events: MovementTimelineEvent[] = [];
  const fixes: RoutePlaybackFix[] = [];
  const routes: TrackingRouteSession[] = [];
  let observedMs = 0, movementMs = 0, stationaryMs = 0, distanceMeters = 0, sessionElapsedMs = 0;
  let activeStartedAt: number | null = null;
  const sessions = history.sessions.map((session) => {
    const start = Date.parse(session.startedAt ?? "");
    const end = sessionEnd(session);
    const interruption = Date.parse(session.lastInterruptionAt ?? "");
    const maxGap = (session.reportingIntervalSeconds || history.intervalSeconds) * EMPLOYEE_TRACKING_STALE_INTERVALS;
    const points = session.points.filter((point) =>
      (!Number.isFinite(start) || pointTime(point) >= start) && (!Number.isFinite(end) || pointTime(point) <= end));
    const segments = recordedRouteSegments(points, maxGap, session.adaptiveSampling, interruption);
    const first = segments[0]?.[0];
    return { session, segments, start, end, interruption, order: Number.isFinite(start) ? start : first ? pointTime(first) : Infinity };
  }).sort((a, b) => a.order - b.order);
  let previousEnd = NaN;
  for (const { session, segments, start, end, interruption } of sessions) {
    const sessionId = session.id;
    const first = segments[0]?.[0];
    const last = segments.at(-1)?.at(-1);
    const paths: TrackingHistoryPoint[][] = [];
    routes.push({ id: sessionId, active: session.sessionStatus === "ACTIVE", lastPointAt: last?.recordedAt, paths });
    if (start > previousEnd) events.push({ kind: "offDuty", time: previousEnd, until: start });
    previousEnd = end;
    if (Number.isFinite(start)) {
      events.push({ kind: "start", sessionId, time: start, point: first });
      if (Number.isFinite(end)) {
        sessionElapsedMs += Math.max(0, end - start);
      } else if (session.sessionStatus === "ACTIVE") {
        activeStartedAt = activeStartedAt === null ? start : Math.min(activeStartedAt, start);
      }
    }
    if (Number.isFinite(end)) events.push({ kind: "end", sessionId, time: end, point: last });
    if (last && interruption > pointTime(last) && (!Number.isFinite(end) || interruption < end)) {
      events.push({ kind: "gap", sessionId, time: pointTime(last), until: Number.isFinite(end) ? end : Infinity });
    }
    for (const [index, points] of segments.entries()) {
      const firstPoint = points[0]!;
      const lastPoint = points.at(-1)!;
      const startTime = pointTime(firstPoint), endTime = pointTime(lastPoint);
      const before = segments[index - 1]?.at(-1);
      if (before) {
        events.push({ kind: "gap", sessionId, time: pointTime(before), until: startTime },
          { kind: "resume", sessionId, time: startTime, point: firstPoint });
      }
      observedMs += endTime - startTime;
      const stops = confirmedStops(points);
      for (const { start: stopStart, end: stopEnd } of stops) {
        const anchor = points[stopStart]!;
        const until = pointTime(points[stopEnd]!);
        stationaryMs += until - pointTime(anchor);
        events.push({ kind: "stop", sessionId, time: pointTime(anchor), until, point: anchor });
      }
      let stopIndex = 0;
      let movement: TrackingHistoryPoint[] | undefined;
      let travel: MovementTimelineEvent | undefined;
      fixes.push({ point: firstPoint, time: startTime, sessionId, startsSegment: true });
      for (let i = 1; i < points.length; i++) {
        const before = points[i - 1]!, point = points[i]!;
        const time = pointTime(point), from = pointTime(before);
        if (stops[stopIndex] && i > stops[stopIndex]!.end) stopIndex++;
        const stop = stops[stopIndex];
        const stopAnchor = stop && i > stop.start && i <= stop.end ? points[stop.start] : undefined;
        const distance = stopAnchor ? 0 : reliableMovementDistance(before, point, Boolean(session.adaptiveSampling));
        const edge = stopAnchor ? "stop" : distance > 0 ? "movement" : "uncertain";
        fixes.push({ point, time, sessionId, startsSegment: false, edgeFromPrevious: edge, stopAnchor });
        if (edge !== "movement") {
          movement = undefined;
          travel = undefined;
          continue;
        }
        movementMs += time - from;
        distanceMeters += distance;
        if (!movement || !travel) {
          movement = [before];
          paths.push(movement);
          travel = { kind: "travel", sessionId, time: from, point: before, distanceMeters: 0 };
          events.push(travel);
        }
        movement.push(point);
        travel.until = time;
        travel.distanceMeters! += distance;
      }
      if (points.length === 1) paths.push(points);
    }
  }
  const checkIn = Date.parse(history.attendance?.checkIn ?? "");
  const checkOut = Date.parse(history.attendance?.checkOut ?? "");
  return { routes, fixes: fixes.sort((a, b) => a.time - b.time), events: events.sort((a, b) => a.time - b.time),
    distanceMeters: movementMs || stationaryMs ? distanceMeters : null, observedMs, movementMs, stationaryMs,
    hasValidSession: sessions.length > 0, sessionElapsedMs, activeStartedAt,
    attendanceMs: checkOut > checkIn ? checkOut - checkIn : null };
}

export function dailyRouteDistance(history: EmployeeDailyTrackingHistory) {
  return buildMovementTimeline(history).distanceMeters;
}

export function liveTrackingRefreshMs(response: LiveEmployeeTrackingResponse) {
  const liveItems = response.items.filter((item) => item.locationStatus === "LIVE" && item.latestFix);
  if (liveItems.some((item) => !isStationaryTrackingSource(item.latestFix!.locationSource))) {
    return LIVE_TRACKING_ACTIVE_REFRESH_MS;
  }
  if (liveItems.length) return LIVE_TRACKING_STATIONARY_REFRESH_MS;
  return LIVE_TRACKING_REFRESH_MS;
}

export function trackingHistoryRefreshMs(history: EmployeeDailyTrackingHistory) {
  const latest = history.sessions.flatMap((session) => session.points)
    .filter((point) => Number.isFinite(Date.parse(point.recordedAt)))
    .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt))[0];
  if (!latest) return LIVE_TRACKING_REFRESH_MS;
  return isStationaryTrackingSource(latest.locationSource)
    ? LIVE_TRACKING_STATIONARY_REFRESH_MS : LIVE_TRACKING_ACTIVE_REFRESH_MS;
}

// Visibility stops timers and invalidates in-flight responses.
export function startLiveTrackingPolling<T = LiveEmployeeTrackingResponse>(options: {
  live?: boolean;
  page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
  load: (signal: AbortSignal) => Promise<T>;
  onData: (response: T, roundTripMs: number) => void;
  onError: (error: unknown) => void;
  onPause: () => void;
  getRefreshMs?: (response: T) => number;
}) {
  let request: AbortController | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let retryCount = 0;
  const cancel = () => {
    clearTimeout(timeout);
    request?.abort();
    request = undefined;
  };
  const refresh = async () => {
    if (disposed || options.page.hidden || request) return;
    clearTimeout(timeout);
    const pending = new AbortController();
    request = pending;
    const started = performance.now();
    try {
      const snapshot = await options.load(pending.signal);
      if (!pending.signal.aborted) {
        retryCount = 0;
        options.onData(snapshot, performance.now() - started);
        if (request === pending && options.live !== false) {
          const refreshMs = options.getRefreshMs?.(snapshot) ?? LIVE_TRACKING_REFRESH_MS;
          timeout = setTimeout(() => void refresh(), Math.max(1_000, refreshMs));
        }
      }
    } catch (error) {
      if (!pending.signal.aborted) {
        retryCount += 1;
        options.onError(error);
        if (request === pending && options.live !== false) {
          const retryMs = Math.min(LIVE_TRACKING_RETRY_MAX_MS,
            LIVE_TRACKING_RETRY_BASE_MS * 2 ** Math.min(retryCount - 1, 3));
          timeout = setTimeout(() => void refresh(), retryMs);
        }
      }
    } finally {
      if (request === pending) {
        request = undefined;
      }
    }
  };
  const onVisibility = () => {
    if (options.page.hidden) {
      cancel();
      options.onPause();
    } else void refresh();
  };
  options.page.addEventListener("visibilitychange", onVisibility);
  void refresh();
  return { refresh, stop() {
    disposed = true;
    cancel();
    options.page.removeEventListener("visibilitychange", onVisibility);
  } };
}
