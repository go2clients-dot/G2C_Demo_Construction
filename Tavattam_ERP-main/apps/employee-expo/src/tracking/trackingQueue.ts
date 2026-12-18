// 1 Hz collection during active movement needs durable offline capacity (~30 min at 1 point/s).
export const MAX_QUEUED_POINTS = 1800;
export const OFFLINE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface TrackingGrant {
  sessionId: string;
  attendanceId: string;
  intervalSeconds: number;
  captureIntervalSeconds?: number;
  adaptive?: boolean;
  allowedFrom: number;
  expiresAt: number;
  permit: string;
}
export interface CapturedPoint {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  capturedAt: number;
  speed?: number;
  heading?: number;
  stationaryEvidence?: boolean;
  gapBefore?: boolean;
  vehicleEvidence?: boolean;
}
export type TrackingInterruption = "PERMISSION_DENIED" | "LOCATION_DISABLED" | "PROVIDER_INTERRUPTED" | "STALE" | "OFFLINE_QUEUE_FULL";
interface Entry { permit: string; point: CapturedPoint }
interface Storage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}
const INDEX = "tracking_queue_index";
const slot = (index: number) => `tracking_queue_${index % MAX_QUEUED_POINTS}`;

export type CapturedPointRejection =
  | "stale"
  | "duplicate"
  | "implausible"
  | "invalid_accuracy"
  | "invalid_coordinates"
  | "outside_authorization";

export function classifyCapturedPoint(
  fix: CapturedPoint,
  grant: TrackingGrant,
  now: number,
  lastCapturedAt: number,
): CapturedPointRejection | null {
  if (!Number.isSafeInteger(fix.capturedAt) || fix.capturedAt < grant.allowedFrom || fix.capturedAt >= grant.expiresAt) {
    return "outside_authorization";
  }
  if (fix.capturedAt > now || fix.capturedAt < now - OFFLINE_MAX_AGE_MS) return "stale";
  const minSpacingMs = (grant.captureIntervalSeconds ?? grant.intervalSeconds) === 1
    ? 900
    : (grant.captureIntervalSeconds ?? grant.intervalSeconds) * 1000;
  if (lastCapturedAt && fix.capturedAt - lastCapturedAt < minSpacingMs) {
    return "duplicate";
  }
  if (!Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude) ||
      Math.abs(fix.latitude) > 90 || Math.abs(fix.longitude) > 180 || (!fix.latitude && !fix.longitude)) {
    return "invalid_coordinates";
  }
  if (!Number.isFinite(fix.accuracyMeters) || fix.accuracyMeters <= 0) return "invalid_accuracy";
  if (fix.accuracyMeters > (grant.adaptive ? 45 : grant.captureIntervalSeconds === undefined ? 5000 : 100)) {
    return "invalid_accuracy";
  }
  return null;
}

export function parseTrackingGrant(raw: unknown, now: number): TrackingGrant | null {
  if (!raw || typeof raw !== "object") return null;
  const grant = raw as TrackingGrant;
  if (typeof grant.sessionId !== "string" || typeof grant.attendanceId !== "string" ||
      typeof grant.permit !== "string" || grant.permit.length > 1024 || !grant.permit ||
      ![60, 180, 300, 600].includes(grant.intervalSeconds) ||
      (grant.adaptive !== undefined && typeof grant.adaptive !== "boolean") ||
      (grant.captureIntervalSeconds !== undefined && (!Number.isSafeInteger(grant.captureIntervalSeconds) ||
        grant.captureIntervalSeconds < 1 || grant.captureIntervalSeconds > grant.intervalSeconds)) ||
      !Number.isSafeInteger(grant.allowedFrom) || !Number.isSafeInteger(grant.expiresAt) ||
      grant.expiresAt <= Math.max(now, grant.allowedFrom) ||
      grant.expiresAt - grant.allowedFrom > (grant.intervalSeconds + 120) * 1000) return null;
  return grant;
}

export function selectCapturedPoints<T extends CapturedPoint>(
  locations: T[], grant: TrackingGrant, now: number, lastCapturedAt: number,
): T[] {
  const output: T[] = [];
  for (const fix of [...locations].sort((a, b) => a.capturedAt - b.capturedAt)) {
    if (classifyCapturedPoint(fix, grant, now, lastCapturedAt)) continue;
    output.push(fix);
    lastCapturedAt = fix.capturedAt;
  }
  return output;
}

export class TrackingQueue {
  constructor(private storage: Storage) {}

  async pendingCount() {
    const { head, tail } = await this.index();
    return tail - head;
  }

  private async index(): Promise<{ head: number; tail: number }> {
    const raw = await this.storage.get(INDEX);
    return raw ? JSON.parse(raw) : { head: 0, tail: 0 };
  }

  async append(permit: string, points: CapturedPoint[]): Promise<boolean> {
    const index = await this.index();
    let dropped = false;
    for (const point of points) {
      if (index.tail - index.head >= MAX_QUEUED_POINTS) {
        // Advance before reusing the slot so an interrupted write cannot resurrect an older point.
        index.head++;
        await this.storage.set(INDEX, JSON.stringify(index));
        dropped = true;
      }
      await this.storage.set(slot(index.tail), JSON.stringify({ permit, point }));
      index.tail++;
      await this.storage.set(INDEX, JSON.stringify(index));
    }
    return dropped;
  }

  async next(now: number, limit = 50): Promise<{ permit: string; points: CapturedPoint[] } | null> {
    const { head, tail } = await this.index();
    const points: CapturedPoint[] = [];
    let permit: string | undefined;
    let stale = 0;
    for (let index = head; index < tail && points.length < limit; index++) {
      const raw = await this.storage.get(slot(index));
      const item = raw ? JSON.parse(raw) as Entry : null;
      if (!item || item.point.capturedAt < now - OFFLINE_MAX_AGE_MS) {
        if (points.length) break;
        stale++;
        continue;
      }
      if (permit && permit !== item.permit) break;
      permit = item.permit;
      points.push(item.point);
    }
    if (stale) await this.acknowledge(stale);
    return permit ? { permit, points } : null;
  }

  async acknowledge(count: number) {
    const index = await this.index();
    const end = Math.min(index.head + count, index.tail);
    const start = index.head;
    index.head = end;
    await this.storage.set(INDEX, JSON.stringify(index));
    for (let i = start; i < end; i++) await this.storage.remove(slot(i));
  }

  async clear() {
    await this.storage.remove(INDEX);
    // Include orphan slots left by an interruption between writing a point and its index.
    for (let i = 0; i < MAX_QUEUED_POINTS; i++) await this.storage.remove(slot(i));
  }
}
