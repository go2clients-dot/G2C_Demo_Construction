/**
 * Google Roads API Service & Route Segmentation Helpers.
 * - Handles optional Snap to Roads path alignment for road-matched route visualization.
 * - Adheres to Google's 100-point request limit and handles API restrictions gracefully.
 * - Splits routes at significant GPS gaps so no invented segments are drawn across missing data.
 * - Preserves raw GPS coordinates as the authoritative record.
 */

import { isStationaryTrackingSource, isRoadMatchEdge } from "@tavattam/shared";
import { api, ApiClientError } from "./api";

export interface LatLngPoint {
  latitude: number;
  longitude: number;
  recordedAt?: string;
  isGapStart?: number;
  accuracyMeters?: number;
}

export interface RouteTrackSegment {
  id: string;
  points: LatLngPoint[];
  distanceMeters: number;
  startedAt?: string;
  endedAt?: string;
}


/**
 * Calculates Great-Circle distance in meters between two lat/lng coordinates.
 */
export function calculateSegmentDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Splits chronological GPS points into continuous movement segments at significant GPS gaps.
 * A gap is declared when:
 * 1. isGapStart is flagged (1)
 * 2. Time elapsed between consecutive points exceeds 15 minutes (900 seconds)
 * 3. Distance exceeds 2,500m with time gap > 5 minutes
 */
export function splitRouteIntoContinuousSegments(
  points: LatLngPoint[],
  maxGapSeconds = 900,
): RouteTrackSegment[] {
  if (!points || points.length === 0) return [];

  const segments: RouteTrackSegment[] = [];
  let currentSegment: LatLngPoint[] = [];

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt || typeof pt.latitude !== "number" || typeof pt.longitude !== "number") continue;

    if (currentSegment.length === 0) {
      currentSegment.push(pt);
      continue;
    }

    const prevPt = currentSegment[currentSegment.length - 1]!;
    const prevTime = prevPt.recordedAt ? new Date(prevPt.recordedAt).getTime() : 0;
    const currTime = pt.recordedAt ? new Date(pt.recordedAt).getTime() : 0;
    const timeDeltaSec = prevTime > 0 && currTime > 0 ? (currTime - prevTime) / 1000 : 0;

    const dist = calculateSegmentDistanceMeters(
      prevPt.latitude,
      prevPt.longitude,
      pt.latitude,
      pt.longitude,
    );

    // Check for GPS discontinuity
    // A time gap only splits the route into separate segments if the employee actually moved
    // to a different location (dist > 60m). Stationary periods at a desk/site do not fragment the route!
    const isExplicitGap = pt.isGapStart === 1 && dist > 30;
    const isTimeGap = timeDeltaSec > maxGapSeconds && dist > 60;
    const isUnrealisticLeap = dist > 3000 && timeDeltaSec > 300;

    if (isExplicitGap || isTimeGap || isUnrealisticLeap) {
      // Finalize current segment
      if (currentSegment.length > 0) {
        segments.push(createTrackSegment(currentSegment, segments.length));
      }
      // Start new segment
      currentSegment = [pt];
    } else {
      currentSegment.push(pt);
    }
  }

  if (currentSegment.length > 0) {
    segments.push(createTrackSegment(currentSegment, segments.length));
  }

  return segments;
}

function createTrackSegment(points: LatLngPoint[], index: number): RouteTrackSegment {
  let distanceMeters = 0;
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1]!;
    const p2 = points[i]!;
    distanceMeters += calculateSegmentDistanceMeters(
      p1.latitude,
      p1.longitude,
      p2.latitude,
      p2.longitude,
    );
  }

  return {
    id: `seg_${index}_${points[0]?.recordedAt || index}`,
    points,
    distanceMeters,
    startedAt: points[0]?.recordedAt,
    endedAt: points[points.length - 1]?.recordedAt,
  };
}

export type RouteCoordinate = { latitude: number; longitude: number };
export type RoadEdges = ReadonlyMap<string, RouteCoordinate[]>;
type TimedPoint = LatLngPoint & { recordedAt: string; locationSource?: string };
type SnappedPoint = { location?: RouteCoordinate; originalIndex?: number };

const MAX_SNAP_DISTANCE = 15;
const MAX_POINTS = 100;

const distance = (a: RouteCoordinate, b: RouteCoordinate) =>
  calculateSegmentDistanceMeters(a.latitude, a.longitude, b.latitude, b.longitude);
export const routeEdgeKey = (a: TimedPoint, b: TimedPoint) =>
  `${a.recordedAt}:${a.latitude},${a.longitude}|${b.recordedAt}:${b.latitude},${b.longitude}`;

export function roadMatchRuns(segments: TimedPoint[][]) {
  const runs: TimedPoint[][] = [];
  for (const segment of segments) {
    let run: TimedPoint[] = [];
    for (let i = 1; i < segment.length; i++) {
      const a = segment[i - 1]!;
      const b = segment[i]!;
      if (!isRoadMatchEdge(a, b)) {
        if (run.length >= 3) runs.push(run);
        run = [];
        continue;
      }
      if (!run.length) run.push(a);
      run.push(b);
    }
    if (run.length >= 3) runs.push(run);
  }
  return runs;
}

export function nextRoadBatch(run: TimedPoint[], attempted: ReadonlySet<string>) {
  const firstEdge = run.findIndex((point, index) => index < run.length - 1 && !attempted.has(routeEdgeKey(point, run[index + 1]!)));
  if (firstEdge < 0) return undefined;
  // One previously observed edge supplies context, including a one-edge tail.
  const start = Math.max(0, firstEdge - 1);
  return run.slice(start, start + MAX_POINTS);
}

function validCoordinate(point?: RouteCoordinate): point is RouteCoordinate {
  return Boolean(point && Number.isFinite(point.latitude) && Number.isFinite(point.longitude) &&
    Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180);
}

export function validatedRoadEdges(points: TimedPoint[], data: { snappedPoints?: SnappedPoint[]; warningMessage?: string }): RoadEdges | null {
  if (points.length < 3 || data.warningMessage || !Array.isArray(data.snappedPoints)) return null;
  const snapped = data.snappedPoints;
  const anchors = new Map<number, number>();
  let previous = -1;
  for (const [index, { originalIndex }] of snapped.entries()) {
    if (originalIndex === undefined) continue; // Google emits intermediate geometry without sample indices.
    if (!Number.isInteger(originalIndex) || originalIndex <= previous || originalIndex >= points.length) return null;
    anchors.set(originalIndex, index);
    previous = originalIndex;
  }

  const matches = new Map<string, RouteCoordinate[]>();
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const start = anchors.get(i - 1), end = anchors.get(i);
    if (start === undefined || end === undefined || b.isGapStart ||
        isStationaryTrackingSource(a.locationSource) || isStationaryTrackingSource(b.locationSource)) continue;
    const path = snapped.slice(start, end + 1).map((item) => item.location);
    if (!path.every(validCoordinate) || distance(path[0]!, a) > MAX_SNAP_DISTANCE ||
        distance(path.at(-1)!, b) > MAX_SNAP_DISTANCE) continue;
    const raw = distance(a, b);
    const length = path.reduce((total, point, index) => index ? total + distance(path[index - 1]!, point) : total, 0);
    // Reject implausible detours, reversals and routes that wander away from the observed pair.
    if (length < raw * 0.6 || length > raw * 1.5 + 15 ||
        path.some((point) => distance(a, point) + distance(point, b) > raw * 1.35 + 25)) continue;
    matches.set(routeEdgeKey(a, b), path);
  }
  return matches.size ? matches : null;
}

export async function snapCoordinatesToRoads(sessionId: string, points: TimedPoint[], self: boolean) {
  try {
    const scope = self ? "?scope=self" : "";
    const response = await api<{ available: boolean; result: Parameters<typeof validatedRoadEdges>[1] | null; retryAfterMs?: number }>(
      `/employee-tracking/sessions/${encodeURIComponent(sessionId)}/roads${scope}`, {
        method: "POST", body: JSON.stringify({ recordedAt: points.map((point) => point.recordedAt) }), signal: AbortSignal.timeout(8000),
      });
    return { available: response.available, edges: response.result ? validatedRoadEdges(points, response.result) : null,
      retryAfterMs: response.retryAfterMs };
  } catch (error) {
    const retry = error instanceof ApiClientError ? error.status === 429 || error.status >= 500 :
      error instanceof TypeError || error instanceof DOMException && error.name === "TimeoutError";
    return { available: true, edges: null, ...(retry && { retryAfterMs: 10_000 }) };
  }
}
