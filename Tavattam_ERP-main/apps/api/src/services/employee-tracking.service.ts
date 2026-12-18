import {
  calculateHaversineDistanceMeters,
  EMPLOYEE_TRACKING_STALE_INTERVALS,
  DEFAULT_EMPLOYEE_BACKGROUND_TRACKING,
  employeeBackgroundTrackingSettingsSchema,
  type EmployeeBackgroundTrackingSettings,
  type EmployeeBackgroundTrackingUpdate,
  type EmployeeTrackingInterruption,
  type EmployeeTrackingFix,
  hasValidGpsCoordinates,
} from "@tavattam/shared";
import { z } from "zod";
import { attendanceTrackingDeadline, openAttendancePunch, overnightShift } from "./employee-attendance-session.service";
import { trackingWorkSource } from "./employee-overtime-sessions.service";
import { ApiError } from "../lib/http";

// Project history belongs to the recorded project. Both people must still be assigned to it.
export function trackingProjectScope(employeeId: string, projectId: string, managerId: string) {
  return `(${managerId} IS NULL OR EXISTS (
    SELECT 1 FROM project_employee_assignments manager
    JOIN project_employee_assignments employee ON employee.project_id = manager.project_id
    WHERE manager.employee_id = ${managerId} AND employee.employee_id = ${employeeId}
      AND manager.project_id = ${projectId} AND manager.removed_at IS NULL AND employee.removed_at IS NULL
  ))`;
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
export const OFFLINE_SYNC_WINDOW_MS = DAY_MS;

type TrackingSettingsRow = {
  mobile_enabled: number;
  eligible_employee_ids: string;
  reporting_interval_seconds: number;
  daily_cutoff_time: string;
  tracking_distance_meters: number;
  retention_days: number;
};

export async function getBackgroundTrackingSettings(db: D1Database): Promise<EmployeeBackgroundTrackingSettings> {
  const row = await db.prepare("SELECT * FROM employee_tracking_settings WHERE id = 'default'").first<TrackingSettingsRow>();
  if (!row) return DEFAULT_EMPLOYEE_BACKGROUND_TRACKING;
  let employeeIds: unknown;
  try { employeeIds = JSON.parse(row.eligible_employee_ids || "[]"); } catch { employeeIds = []; }
  return employeeBackgroundTrackingSettingsSchema.safeParse({
    enabled: Boolean(row.mobile_enabled),
    employeeIds,
    dailyCutoffTime: row.daily_cutoff_time,
    intervalSeconds: row.reporting_interval_seconds,
    trackingDistanceMeters: row.tracking_distance_meters,
    retentionDays: row.retention_days,
  }).data ?? DEFAULT_EMPLOYEE_BACKGROUND_TRACKING;
}

const policyAllowsCapture = `EXISTS (
  SELECT 1 FROM employee_tracking_settings ets, json_each(ets.eligible_employee_ids) employee
  WHERE ets.id = 'default' AND ets.mobile_enabled = 1 AND employee.value = e.id
)`;
const openPunch = `ear.check_in_mode = 'AUTOMATED' AND ${openAttendancePunch}`;
const dailyCutoff = `COALESCE((SELECT daily_cutoff_time FROM employee_tracking_settings WHERE id = 'default'), '22:00')`;
// Overnight shifts use the following local day's clock. Midnight is the exclusive
// end of the applicable window, and tracking cannot outlast the attendance session.
export const mobileTrackingDeadline = `CASE WHEN ${dailyCutoff} = '00:00' THEN ${attendanceTrackingDeadline}
  ELSE MIN(${attendanceTrackingDeadline}, strftime('%Y-%m-%dT%H:%M:%fZ',
    date(ear.attendance_date, CASE WHEN ${overnightShift} THEN '+1 day' ELSE '+0 days' END) ||
      'T' || ${dailyCutoff} || ':00+05:30')) END`;

// Older active sessions may have been issued before the tracking cutoff was applied.
export function trackingCutoff(deadline: string) {
  return `CASE WHEN tr.session_status = 'ACTIVE' AND tr.mobile_tracking = 1
    THEN MIN(tr.configured_cutoff_at, COALESCE(${deadline}, tr.configured_cutoff_at)) ELSE tr.configured_cutoff_at END`;
}

export function workTrackingDeadline(work: Awaited<ReturnType<typeof trackingWorkSource>>) {
  if (!work.overtime) return mobileTrackingDeadline;
  return `CASE WHEN ear.authorized_until IS NULL THEN ${mobileTrackingDeadline}
    WHEN ${dailyCutoff} = '00:00' THEN ear.authorized_until
    ELSE MIN(ear.authorized_until, ${mobileTrackingDeadline}) END`;
}

export async function saveBackgroundTrackingSettings(db: D1Database, input: EmployeeBackgroundTrackingUpdate, userId: string) {
  const work = await trackingWorkSource(db);
  const fields = [input.employeeIds ? JSON.stringify(input.employeeIds) : null, input.intervalSeconds ?? null,
    input.trackingDistanceMeters ?? null, input.retentionDays ?? null, input.dailyCutoffTime ?? null] as const;
  const defaults = DEFAULT_EMPLOYEE_BACKGROUND_TRACKING;
  await db.batch([
    db.prepare(`INSERT INTO employee_tracking_settings (
      id, mobile_enabled, eligible_employee_ids, reporting_interval_seconds, tracking_distance_meters, retention_days, daily_cutoff_time, updated_by
    ) VALUES ('default', ?, COALESCE(?, '[]'), COALESCE(?, ?), COALESCE(?, ?), COALESCE(?, ?), COALESCE(?, ?), ?)
    ON CONFLICT(id) DO UPDATE SET mobile_enabled = excluded.mobile_enabled,
      eligible_employee_ids = COALESCE(?, employee_tracking_settings.eligible_employee_ids),
      reporting_interval_seconds = COALESCE(?, employee_tracking_settings.reporting_interval_seconds),
      tracking_distance_meters = COALESCE(?, employee_tracking_settings.tracking_distance_meters),
      retention_days = COALESCE(?, employee_tracking_settings.retention_days),
      daily_cutoff_time = COALESCE(?, employee_tracking_settings.daily_cutoff_time),
      updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`)
      .bind(Number(input.enabled), fields[0], fields[1], defaults.intervalSeconds, fields[2], defaults.trackingDistanceMeters,
        fields[3], defaults.retentionDays, fields[4], defaults.dailyCutoffTime, userId, ...fields),
    closeIneligibleMobileTrackingSessions(db),
    ...(input.dailyCutoffTime === undefined ? [] : [
      db.prepare(`UPDATE employee_tracking_sessions AS tr SET configured_cutoff_at = COALESCE(
        (SELECT ${workTrackingDeadline(work)} FROM ${work.table} ear LEFT JOIN shifts s ON s.id = ear.shift_id
         WHERE ear.id = ${work.key} AND ear.employee_id = tr.employee_id), tr.configured_cutoff_at)
        WHERE tr.mobile_tracking = 1 AND tr.session_status = 'ACTIVE' AND tr.configured_cutoff_at > ?`).bind(new Date().toISOString()),
      db.prepare(`UPDATE employee_tracking_sessions SET session_status = 'COMPLETED', stop_reason = 'ATTENDANCE_WINDOW_ENDED',
        actual_end_time = configured_cutoff_at, updated_at = CURRENT_TIMESTAMP
        WHERE mobile_tracking = 1 AND session_status = 'ACTIVE' AND configured_cutoff_at <= ?`).bind(new Date().toISOString()),
    ]),
  ]);
  return getBackgroundTrackingSettings(db);
}

export function closeIneligibleMobileTrackingSessions(db: D1Database, employeeId?: string) {
  return db.prepare(`UPDATE employee_tracking_sessions SET session_status = 'COMPLETED', stop_reason = 'ELIGIBILITY_ENDED',
      actual_end_time = MIN(configured_cutoff_at, ?), updated_at = CURRENT_TIMESTAMP
      WHERE mobile_tracking = 1 AND session_status = 'ACTIVE' AND (? IS NULL OR employee_id = ?)
      AND NOT EXISTS (SELECT 1 FROM employee_tracking_settings ts, json_each(ts.eligible_employee_ids) eligible
        WHERE ts.id = 'default' AND ts.mobile_enabled = 1 AND eligible.value = employee_tracking_sessions.employee_id)`)
      .bind(new Date().toISOString(), employeeId ?? null, employeeId ?? null);
}

export function closeMobileTrackingSessions(db: D1Database, reason: "LOGOUT" | "MODE_CHANGED", authSessionId?: string) {
  return db.prepare(`UPDATE employee_tracking_sessions
    SET session_status = 'COMPLETED', stop_reason = ?, actual_end_time = MIN(configured_cutoff_at, ?), updated_at = CURRENT_TIMESTAMP
    WHERE mobile_tracking = 1 AND session_status = 'ACTIVE'
      AND (? IS NULL OR mobile_auth_session_id = ?)`)
    .bind(reason, new Date().toISOString(), authSessionId ?? null, authSessionId ?? null);
}

// Tracking IDs are opaque to callers. A server-generated prefix binds browser permits to the
// browser provider without changing legacy session IDs or the uniqueness constraints.
export const BROWSER_TRACKING_PREFIX = "browser:";
export const isBrowserTrackingSession = (id: string) => id.startsWith(BROWSER_TRACKING_PREFIX);
const ADAPTIVE_REPORT_SECONDS = 60;
const ADAPTIVE_CAPTURE_SECONDS = 1;
const ADAPTIVE_MIN_MOVEMENT_METERS = 2;

const permitSchema = z.object({
  authId: z.string().min(1).max(128),
  trackingId: z.string().min(1).max(128),
  from: z.number().int(),
  until: z.number().int(),
  adaptive: z.boolean().optional(),
});
type Permit = z.infer<typeof permitSchema>;
const encoder = new TextEncoder();

async function permitKey(secret: string) {
  return crypto.subtle.importKey("raw", encoder.encode(`employee-tracking:${secret}`), { name: "HMAC", hash: "SHA-256" },
    false, ["sign", "verify"]);
}

async function signPermit(permit: Permit, secret: string) {
  const value = btoa(JSON.stringify(permit));
  const signature = await crypto.subtle.sign("HMAC", await permitKey(secret), encoder.encode(value));
  return `${value}.${btoa(String.fromCharCode(...new Uint8Array(signature)))}`;
}

export async function readTrackingPermit(token: string, secret: string): Promise<Permit | null> {
  try {
    const [value, signature, extra] = token.split(".");
    if (!value || !signature || extra !== undefined || token.length > 1024) return null;
    const valid = await crypto.subtle.verify("HMAC", await permitKey(secret), Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)),
      encoder.encode(value));
    return valid ? (permitSchema.safeParse(JSON.parse(atob(value))).data ?? null) : null;
  } catch {
    return null;
  }
}

type SessionWindow = {
  id: string;
  attendanceId: string;
  status: string;
  intervalSeconds: number;
  cutoff: string;
  authCutoff: string;
  eligible: number;
  open: number;
  captureStart: number;
  captureEnd: number;
  revision: number;
  lastLocationSample: string | null;
  lastHeartbeatAt: string | null;
  lastInterruptionAt: string | null;
  closedAt: string | null;
  trackingDistanceMeters: number;
};

const captureStartMillis = `ROUND(MAX(unixepoch(tr.started_at, 'subsec'), unixepoch(ear.check_in_time, 'subsec')) * 1000)`;
const captureEndMillis = (work: Awaited<ReturnType<typeof trackingWorkSource>>) => `ROUND(MIN(
  unixepoch(${trackingCutoff(workTrackingDeadline(work))}, 'subsec'),
  unixepoch(${work.deadline(attendanceTrackingDeadline)}, 'subsec'),
  COALESCE(unixepoch(tr.actual_end_time, 'subsec'), 1e12),
  COALESCE(unixepoch(ear.check_out_time, 'subsec'), 1e12),
  COALESCE(unixepoch(ear.checkout_expired_at, 'subsec'), 1e12)) * 1000)`;

const currentSessionQuery = (work: Awaited<ReturnType<typeof trackingWorkSource>>) => `
  SELECT tr.id, ear.id AS attendanceId, tr.session_status AS status, ${trackingCutoff(workTrackingDeadline(work))} AS cutoff,
    CASE WHEN tr.id LIKE '${BROWSER_TRACKING_PREFIX}%' THEN
      strftime('%Y-%m-%dT%H:%M:%fZ', MIN(julianday(auth.expires_at), COALESCE(julianday(auth.idle_expires_at), julianday(auth.expires_at))))
      ELSE strftime('%Y-%m-%dT%H:%M:%fZ', auth.expires_at) END AS authCutoff,
    COALESCE((SELECT reporting_interval_seconds FROM employee_tracking_settings WHERE id = 'default'), 300) AS intervalSeconds,
    COALESCE((SELECT tracking_distance_meters FROM employee_tracking_settings WHERE id = 'default'), 50) AS trackingDistanceMeters,
    tr.ingest_revision AS revision, tr.last_location_sample AS lastLocationSample,
    tr.last_heartbeat_at AS lastHeartbeatAt, tr.last_interruption_at AS lastInterruptionAt, tr.actual_end_time AS closedAt,
    ${captureStartMillis} AS captureStart, ${captureEndMillis(work)} AS captureEnd,
    (e.employment_status = 'ACTIVE' AND u.is_active = 1 AND u.role <> 'CLIENT' AND NOT u.must_change_password AND ${policyAllowsCapture}) AS eligible,
    (${openPunch}) AS open
  FROM employee_tracking_sessions tr
  JOIN ${work.table} ear ON ear.id = ${work.key} AND ear.employee_id = tr.employee_id
  JOIN employees e ON e.id = tr.employee_id
  JOIN users u ON u.id = e.user_id
  LEFT JOIN shifts s ON s.id = ear.shift_id
  JOIN sessions auth ON auth.id = tr.mobile_auth_session_id AND auth.user_id = u.id
     AND julianday(auth.expires_at) > julianday(?)
  WHERE tr.mobile_tracking = 1 AND tr.id = ? AND auth.id = ? AND u.is_active = 1 AND u.role <> 'CLIENT' AND NOT u.must_change_password`;

export async function getMobileTrackingSession(db: D1Database, trackingId: string, authId: string, now: number) {
  return db.prepare(currentSessionQuery(await trackingWorkSource(db))).bind(new Date(now).toISOString(), trackingId, authId).first<SessionWindow>();
}

export async function issueMobileTrackingGrant(session: SessionWindow, authId: string, secret: string, now: number, adaptive?: boolean) {
  if (!session.eligible || !session.open || session.status !== "ACTIVE") return null;
  const intervalSeconds = adaptive ? ADAPTIVE_REPORT_SECONDS : session.intervalSeconds;
  const until = Math.min(Date.parse(session.cutoff), Date.parse(session.authCutoff), now + intervalSeconds * 1000 + 2 * MINUTE_MS);
  if (!Number.isFinite(until) || until <= now) return null;
  const permit = await signPermit({ authId, trackingId: session.id, from: now, until, ...(adaptive && { adaptive }) }, secret);
  return { sessionId: session.id, attendanceId: session.attendanceId, intervalSeconds,
    captureIntervalSeconds: adaptive ? ADAPTIVE_CAPTURE_SECONDS : Math.min(30, intervalSeconds),
    ...(adaptive && { adaptive }),
    allowedFrom: now, expiresAt: until, permit };
}

async function eligibleTrackingPunch(db: D1Database, work: Awaited<ReturnType<typeof trackingWorkSource>>,
  employeeId: string, nowIso: string, attendanceId?: string) {
  const deadline = workTrackingDeadline(work);
  // A signed grant is scoped to one persisted automated IN and the current authenticated session.
  return db.prepare(`SELECT ear.id FROM ${work.table} ear
    JOIN employees e ON e.id = ear.employee_id LEFT JOIN shifts s ON s.id = ear.shift_id
    WHERE e.id = ? AND e.employment_status = 'ACTIVE' AND ${openPunch} AND ${policyAllowsCapture}
      AND (? IS NULL OR ear.id = ?) AND julianday(ear.check_in_time) <= julianday(?) AND ${deadline} > ?
    ORDER BY ear.check_in_time DESC LIMIT 1`)
    .bind(employeeId, attendanceId ?? null, attendanceId ?? null, nowIso, nowIso).first<{ id: string }>();
}

export async function getBrowserTrackingContext(db: D1Database, employeeId: string, authId: string, now: number) {
  const work = await trackingWorkSource(db);
  const nowIso = new Date(now).toISOString();
  const punch = await eligibleTrackingPunch(db, work, employeeId, nowIso);
  if (!punch) return null;

  const existing = await db.prepare(`SELECT tr.id, tr.mobile_tracking AS mobile, tr.session_status AS status,
      tr.stop_reason AS reason, tr.mobile_auth_session_id AS authId, tr.configured_cutoff_at AS cutoff,
      EXISTS (SELECT 1 FROM sessions auth JOIN users u ON u.id = auth.user_id
        WHERE auth.id = tr.mobile_auth_session_id AND julianday(auth.expires_at) > julianday(?)
          AND (auth.idle_expires_at IS NULL OR julianday(auth.idle_expires_at) > julianday(?)) AND u.is_active = 1) AS ownerActive
    FROM employee_tracking_sessions tr WHERE tr.employee_id = ? AND ${work.key} = ?`)
    .bind(nowIso, nowIso, employeeId, punch.id).first<{
      id: string; mobile: number; status: string; reason: string | null; authId: string | null; ownerActive: number; cutoff: string;
    }>();
  if (!existing) return { attendanceId: punch.id, state: "READY" as const };
  const recoverable = existing.status === "ACTIVE" || ["LOGOUT", "AUTHORIZATION_ENDED"].includes(existing.reason ?? "");
  if (!recoverable || Date.parse(existing.cutoff) <= now || !existing.mobile) {
    return { attendanceId: punch.id, state: "STOPPED" as const };
  }
  if (!isBrowserTrackingSession(existing.id)) return { attendanceId: punch.id, state: "EXPO_OWNED" as const };
  if (existing.status === "ACTIVE" && existing.authId !== authId && existing.ownerActive) {
    return { attendanceId: punch.id, state: "BROWSER_OWNED" as const };
  }
  return { attendanceId: punch.id, state: "READY" as const, resume: true };
}

export async function authorizeMobileTracking(db: D1Database, employeeId: string, authId: string, secret: string, now: number,
  request: { attendanceId?: string; resume?: boolean; sessionId?: string; adaptive?: boolean } = {}, browser = false) {
  const work = await trackingWorkSource(db);
  const deadline = workTrackingDeadline(work);
  const nowIso = new Date(now).toISOString();
  const provider = `tr.id ${browser ? "LIKE" : "NOT LIKE"} '${BROWSER_TRACKING_PREFIX}%'`;
  const resumeSessionId = browser ? null : request.sessionId;
  const punch = await eligibleTrackingPunch(db, work, employeeId, nowIso, request.attendanceId);
  if (!punch) return null;

  if (request.resume) {
    // Keep the original route. Rebind a known session or replace expired authorization.
    // Administratively stopped sessions and expired attendance windows stay closed.
    await db.prepare(`UPDATE employee_tracking_sessions AS tr SET mobile_auth_session_id = ?,
        session_status = 'ACTIVE', actual_end_time = NULL, stop_reason = NULL, stopped_by = NULL,
        last_interruption = 'PROVIDER_INTERRUPTED', last_interruption_at = ?,
        ingest_revision = ingest_revision + 1, updated_at = CURRENT_TIMESTAMP
      WHERE tr.employee_id = ? AND ${work.key} = ? AND tr.mobile_tracking = 1
        AND tr.configured_cutoff_at > ? AND tr.mobile_auth_session_id IS NOT ? AND ${provider}
        AND (tr.stop_reason IN ('LOGOUT', 'AUTHORIZATION_ENDED') OR (tr.session_status = 'ACTIVE' AND (tr.id = ? OR NOT EXISTS (
          SELECT 1 FROM sessions old WHERE old.id = tr.mobile_auth_session_id AND julianday(old.expires_at) > julianday(?)
            ${browser ? "AND (old.idle_expires_at IS NULL OR julianday(old.idle_expires_at) > julianday(?))" : ""}))))
        AND EXISTS (SELECT 1 FROM ${work.table} ear JOIN employees e ON e.id = ear.employee_id
          JOIN users u ON u.id = e.user_id AND u.is_active = 1 AND u.role <> 'CLIENT' AND NOT u.must_change_password
          JOIN sessions auth ON auth.id = ? AND auth.user_id = u.id AND julianday(auth.expires_at) > julianday(?)
          LEFT JOIN shifts s ON s.id = ear.shift_id
          WHERE ear.id = ${work.key} AND ${openPunch} AND ${policyAllowsCapture} AND ${deadline} > ?)`)
      .bind(authId, nowIso, employeeId, punch.id, nowIso, authId, resumeSessionId ?? null, nowIso, ...(browser ? [nowIso] : []), authId, nowIso, nowIso).run();
  } else {
    await db.prepare(`INSERT INTO employee_tracking_sessions (
      id, employee_id, attendance_id, project_id, session_date, started_at, configured_cutoff_at,
      mobile_tracking, mobile_auth_session_id${work.overtime ? ", overtime_session_id" : ""}
    ) SELECT ?, e.id, ${work.overtime ? "ear.parent_id" : "ear.id"}, CASE WHEN ear.authorized_location_type = 'PROJECT' AND
      (ear.geofence_results IS NULL OR json_extract(ear.geofence_results, '$.checkIn.status') = 'INSIDE')
      THEN ear.authorized_project_id END, ear.attendance_date, ?, ${deadline}, 1, auth.id${work.overtime ? ", ear.overtime_session_id" : ""}
      FROM ${work.table} ear JOIN employees e ON e.id = ear.employee_id
      JOIN users u ON u.id = e.user_id AND u.is_active = 1 AND u.role <> 'CLIENT' AND NOT u.must_change_password
      JOIN sessions auth ON auth.id = ? AND auth.user_id = u.id AND julianday(auth.expires_at) > julianday(?)
      LEFT JOIN shifts s ON s.id = ear.shift_id
      WHERE ear.id = ? AND e.id = ? AND e.employment_status = 'ACTIVE'
        AND ${openPunch} AND ${policyAllowsCapture} AND ${deadline} > ?
      ON CONFLICT DO NOTHING`)
      .bind((browser ? BROWSER_TRACKING_PREFIX : "") + crypto.randomUUID(), nowIso, authId, nowIso, punch.id, employeeId, nowIso).run();
  }

  const tracking = await db.prepare(`SELECT id FROM employee_tracking_sessions tr
    WHERE ${work.key} = ? AND employee_id = ? AND mobile_auth_session_id = ? AND mobile_tracking = 1 AND ${provider}`)
    .bind(punch.id, employeeId, authId).first<{ id: string }>();
  const session = tracking ? await getMobileTrackingSession(db, tracking.id, authId, now) : null;
  return session ? issueMobileTrackingGrant(session, authId, secret, now, request.adaptive) : null;
}

type MobilePoint = {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  capturedAt: number;
  speed?: number;
  heading?: number;
  stationaryEvidence?: boolean;
  gapBefore?: boolean;
  vehicleEvidence?: boolean;
};
type TrackingSample = MobilePoint & { receivedAt: string; adaptive?: boolean; reportingIntervalSeconds?: number };

export function trackingSamplingPolicy(raw: string | null, fallback: number) {
  let sample: TrackingSample | null = null;
  try {
    sample = raw ? JSON.parse(raw) as TrackingSample : null;
  } catch { /* Older or malformed metadata falls back to company settings. */ }
  const adaptiveSampling = sample?.adaptive === true;
  const recordedInterval = sample?.reportingIntervalSeconds;
  return { adaptiveSampling, reportingIntervalSeconds: adaptiveSampling ? ADAPTIVE_REPORT_SECONDS :
    recordedInterval && [60, 180, 300, 600].includes(recordedInterval) ? recordedInterval : fallback };
}

export function trackingReportingInterval(raw: string | null, fallback: number) {
  return trackingSamplingPolicy(raw, fallback).adaptiveSampling ? ADAPTIVE_REPORT_SECONDS : fallback;
}
export function readLatestTrackingFix(raw: string | null, from: number, until: number): EmployeeTrackingFix | null {
  let sample: TrackingSample | null = null;
  try { sample = raw ? JSON.parse(raw) as TrackingSample : null; } catch { return null; }
  if (!sample || !Number.isFinite(sample.capturedAt) || sample.capturedAt < from || sample.capturedAt > until ||
      !hasValidGpsCoordinates(sample.latitude, sample.longitude) || !Number.isFinite(sample.accuracyMeters) ||
      sample.accuracyMeters <= 0 || sample.accuracyMeters > MAX_FIX_ACCURACY_METERS || !Number.isFinite(Date.parse(sample.receivedAt))) return null;
  const { capturedAt, latitude, longitude, accuracyMeters, receivedAt } = sample;
  return { latitude, longitude, accuracyMeters, receivedAt, recordedAt: new Date(capturedAt).toISOString() };
}

const MAX_FIX_ACCURACY_METERS = 100;
const MAX_TRACKING_SPEED_METERS_PER_SECOND = 65;

function distanceBetween(a: MobilePoint, b: MobilePoint) {
  return calculateHaversineDistanceMeters(a.latitude, a.longitude, b.latitude, b.longitude);
}

function uncertaintyBetween(a: MobilePoint, b: MobilePoint) {
  return a.accuracyMeters + b.accuracyMeters;
}

export function hasTrackingMovement(a: MobilePoint, b: MobilePoint, threshold: number, adaptive = false) {
  const distance = distanceBetween(a, b);
  if (adaptive && a.accuracyMeters <= 25 && b.accuracyMeters <= 25 && !b.stationaryEvidence) {
    if (distance < threshold) return false;
    if (distance > uncertaintyBetween(a, b)) return true;
    const seconds = Math.abs(b.capturedAt - a.capturedAt) / 1000;
    return (seconds > 0 && seconds <= 4 && distance / seconds >= 0.8) || (b.speed ?? 0) >= 0.8;
  }
  return distance >= threshold && distance > uncertaintyBetween(a, b);
}

function isPlausibleMovement(a: MobilePoint, b: MobilePoint) {
  const seconds = Math.abs(b.capturedAt - a.capturedAt) / 1000;
  return distanceBetween(a, b) <= uncertaintyBetween(a, b) + seconds * MAX_TRACKING_SPEED_METERS_PER_SECOND;
}

async function selectTrackingSamples(db: D1Database, session: SessionWindow, candidates: MobilePoint[], receivedAt: string, adaptive?: boolean) {
  const browser = isBrowserTrackingSession(session.id);
  const motionSource = browser ? "BROWSER_FOREGROUND" : "MOBILE_BACKGROUND";
  const vehicleSource = browser ? "BROWSER_FOREGROUND_VEHICLE" : "MOBILE_BACKGROUND_VEHICLE";
  const stationarySource = browser ? "BROWSER_STATIONARY" : "MOBILE_STATIONARY";
  const movementSources = `('${motionSource}', '${vehicleSource}')`;
  const start = new Date(candidates[0]!.capturedAt).toISOString();
  const end = new Date(candidates[candidates.length - 1]!.capturedAt).toISOString();
  const rows = await db.prepare(`SELECT latitude, longitude, accuracy_meters AS accuracyMeters, recorded_at AS recordedAt
    FROM employee_tracking_points WHERE session_id = ? AND location_source IN ${movementSources}
      AND recorded_at BETWEEN COALESCE((SELECT MAX(recorded_at) FROM employee_tracking_points
        WHERE session_id = ? AND recorded_at <= ? AND location_source IN ${movementSources}), ?)
      AND COALESCE((SELECT MIN(recorded_at) FROM employee_tracking_points
        WHERE session_id = ? AND recorded_at >= ? AND location_source IN ${movementSources}), ?)
    ORDER BY recorded_at`).bind(session.id, session.id, start, start, session.id, end, end)
    .all<Omit<MobilePoint, "capturedAt"> & { recordedAt: string }>();
  // Only the bounded incoming window and its neighboring route points are needed.
  const anchors = (rows.results ?? []).map(({ recordedAt, ...point }) => ({ ...point, capturedAt: Date.parse(recordedAt) }));
  let lastSample = session.lastLocationSample ? JSON.parse(session.lastLocationSample) as TrackingSample : null;
  const retained: Array<MobilePoint & { isGapStart: number; source: typeof motionSource | typeof vehicleSource | typeof stationarySource }> = [];
  const interval = (adaptive ? ADAPTIVE_REPORT_SECONDS : session.intervalSeconds) * 1000;
  const movementThreshold = adaptive ? ADAPTIVE_MIN_MOVEMENT_METERS : session.trackingDistanceMeters;
  const bucket = (time: number) => Math.floor(time / interval);
  const stationaryBuckets = new Set<number>();
  if (candidates.some((point) => point.stationaryEvidence)) {
    const observations = await db.prepare(`SELECT recorded_at AS recordedAt FROM employee_tracking_points
      WHERE session_id = ? AND location_source = '${stationarySource}' AND recorded_at >= ? AND recorded_at < ?`)
      .bind(session.id, new Date(bucket(Date.parse(start)) * interval).toISOString(),
        new Date((bucket(Date.parse(end)) + 1) * interval).toISOString()).all<{ recordedAt: string }>();
    for (const row of observations.results) stationaryBuckets.add(bucket(Date.parse(row.recordedAt)));
  }
  const interruptionAt = session.lastInterruptionAt ? Date.parse(session.lastInterruptionAt) : 0;
  const previousRetained = interruptionAt ? await db.prepare(`SELECT MAX(recorded_at) AS previous
    FROM employee_tracking_points WHERE session_id = ? AND recorded_at < ?`)
    .bind(session.id, start).first<string>("previous") : null;
  let retainedAt = previousRetained ? Date.parse(previousRetained) : undefined;
  const maxGap = interval * EMPLOYEE_TRACKING_STALE_INTERVALS;
  for (const point of candidates) {
    const nextIndex = anchors.findIndex((anchor) => anchor.capturedAt >= point.capturedAt);
    const next = nextIndex === -1 ? undefined : anchors[nextIndex];
    const previous = anchors[(nextIndex === -1 ? anchors.length : nextIndex) - 1];
    if (next?.capturedAt === point.capturedAt) continue;
    const previousSample = lastSample && lastSample.capturedAt < point.capturedAt &&
      (!previous || lastSample.capturedAt > previous.capturedAt) ? lastSample : previous;
    if ((previousSample && !isPlausibleMovement(previousSample, point)) || (next && !isPlausibleMovement(next, point))) continue;

    const lastRetainedAt = Math.max(retainedAt ?? -Infinity, previous?.capturedAt ?? -Infinity);
    const interrupted = Number.isFinite(lastRetainedAt) && lastRetainedAt <= interruptionAt && interruptionAt < point.capturedAt;
    const isGapStart = Number(Boolean((adaptive && point.gapBefore) || interrupted ||
      (previousSample && point.capturedAt - previousSample.capturedAt > maxGap)));
    const movement = adaptive && point.stationaryEvidence ? 30 : movementThreshold;
    const routePoint = (adaptive && isGapStart) || (previous
      ? hasTrackingMovement(previous, point, movement, adaptive) &&
        (!next || hasTrackingMovement(point, next, movementThreshold, adaptive))
      : !next || hasTrackingMovement(point, next, 0, adaptive));
    const stationary = point.stationaryEvidence && point.accuracyMeters <= 25;
    if ((!adaptive || routePoint || stationary) && (!lastSample || point.capturedAt > lastSample.capturedAt)) {
      lastSample = { ...point, receivedAt, reportingIntervalSeconds: interval / 1000, ...(adaptive && { adaptive }) };
    }
    if (routePoint) {
      const vehicle = adaptive && point.vehicleEvidence && !stationary && !isGapStart && point.accuracyMeters <= 20;
      retained.push({ ...point, isGapStart, source: vehicle ? vehicleSource : motionSource });
      anchors.splice(nextIndex === -1 ? anchors.length : nextIndex, 0, point);
      retainedAt = point.capturedAt;
    } else if (stationary && !stationaryBuckets.has(bucket(point.capturedAt))) {
      retained.push({ ...point, isGapStart, source: stationarySource });
      stationaryBuckets.add(bucket(point.capturedAt));
      retainedAt = point.capturedAt;
    }
  }
  return { retained, lastSample };
}

async function storeTrackingSamples(
  db: D1Database, permit: Permit, session: SessionWindow, points: MobilePoint[], heartbeatAt: number | undefined, now: number,
) {
  const begins = Math.max(permit.from, session.captureStart, now - OFFLINE_SYNC_WINDOW_MS);
  const ends = Math.min(permit.until, session.captureEnd);
  const inWindow = (time: number) => time >= begins && time < ends && time <= now;
  const candidates = points.filter((point) => inWindow(point.capturedAt) && point.accuracyMeters <= MAX_FIX_ACCURACY_METERS &&
    (!permit.adaptive || point.accuracyMeters <= 45) &&
    (point.latitude !== 0 || point.longitude !== 0)).sort((a, b) => a.capturedAt - b.capturedAt);
  const heartbeat = heartbeatAt !== undefined && inWindow(heartbeatAt) ? heartbeatAt : null;
  if ((!candidates.length && heartbeat === null) || (session.status === "ACTIVE" ? !session.eligible : !session.closedAt)) return 0;

  const work = await trackingWorkSource(db);
  const nowIso = new Date(now).toISOString();
  const { retained, lastSample } = candidates.length ? await selectTrackingSamples(db, session, candidates, nowIso, permit.adaptive)
    : { retained: [], lastSample: session.lastLocationSample ? JSON.parse(session.lastLocationSample) as TrackingSample : null };
  const latestHeartbeat = Math.max(heartbeat ?? 0, lastSample?.capturedAt ?? 0);
  const heartbeatIso = latestHeartbeat ? new Date(latestHeartbeat).toISOString() : null;
  const storedSample = lastSample ? JSON.stringify(lastSample) : null;
  if (!retained.length && storedSample === session.lastLocationSample && (heartbeatIso ?? "") <= (session.lastHeartbeatAt ?? "")) return 0;
  // Compare-and-swap before inserting so concurrent retries use the latest route anchors. Recheck
  // eligibility and capture boundaries in the same batch to honor concurrent checkout/revocation.
  const newestCapture = Math.max(heartbeat ?? 0, candidates[candidates.length - 1]?.capturedAt ?? 0);
  const oldestCapture = Math.min(heartbeat ?? Infinity, candidates[0]?.capturedAt ?? Infinity);
  const [locked, , inserted] = await db.batch<{ stored: number }>([
    db.prepare(`UPDATE employee_tracking_sessions AS tr SET ingest_revision = ingest_revision + 1,
      last_location_sample = ?, last_heartbeat_at = CASE WHEN ? > COALESCE(last_heartbeat_at, '') THEN ? ELSE last_heartbeat_at END
      WHERE tr.id = ? AND tr.ingest_revision = ? AND tr.mobile_tracking = 1 AND EXISTS (
        SELECT 1 FROM ${work.table} ear
        JOIN employees e ON e.id = ear.employee_id
        LEFT JOIN shifts s ON s.id = ear.shift_id
        JOIN users u ON u.id = e.user_id AND u.is_active = 1 AND u.role <> 'CLIENT' AND NOT u.must_change_password
        JOIN sessions auth ON auth.id = tr.mobile_auth_session_id AND auth.user_id = u.id AND julianday(auth.expires_at) > julianday(?)
        WHERE ear.id = ${work.key} AND ear.employee_id = tr.employee_id AND auth.id = ?
          AND ear.check_in_mode = 'AUTOMATED' AND ear.check_in_time IS NOT NULL
          AND ? >= ${captureStartMillis} AND ? < ${captureEndMillis(work)}
          AND ((tr.session_status = 'ACTIVE' AND e.employment_status = 'ACTIVE' AND ${policyAllowsCapture})
            OR (tr.session_status <> 'ACTIVE' AND tr.actual_end_time IS NOT NULL)))`)
      .bind(storedSample, heartbeatIso, heartbeatIso, session.id, session.revision, nowIso, permit.authId, oldestCapture, newestCapture),
    db.prepare(`INSERT OR IGNORE INTO employee_tracking_points (
      id, session_id, employee_id, latitude, longitude, accuracy_meters, recorded_at, received_at, location_source, is_gap_start
    ) SELECT tr.id || ':' || json_extract(p.value, '$.recordedAt'), tr.id, tr.employee_id,
      json_extract(p.value, '$.latitude'), json_extract(p.value, '$.longitude'), json_extract(p.value, '$.accuracyMeters'),
      json_extract(p.value, '$.recordedAt'), ?, json_extract(p.value, '$.source'), json_extract(p.value, '$.isGapStart')
    FROM json_each(?) p CROSS JOIN employee_tracking_sessions tr WHERE tr.id = ? AND changes() > 0`)
      .bind(nowIso, JSON.stringify(retained.map((point) => ({ ...point, recordedAt: new Date(point.capturedAt).toISOString() }))), session.id),
    // SQLite's changes() counts the point inserts represented by this batch.
    db.prepare("SELECT changes() AS stored"),
    db.prepare(`UPDATE employee_tracking_sessions AS tr SET
      point_count = (SELECT COUNT(*) FROM employee_tracking_points WHERE session_id = tr.id),
      last_recorded_at = (SELECT MAX(recorded_at) FROM employee_tracking_points WHERE session_id = tr.id),
      updated_at = CURRENT_TIMESTAMP
      WHERE tr.id = ? AND changes() > 0`).bind(session.id),
  ]);
  return locked?.meta.changes ? Number(inserted?.results[0]?.stored ?? 0) : null;
}

export async function syncMobileTracking(
  db: D1Database, permit: Permit, points: MobilePoint[], interruption: EmployeeTrackingInterruption | undefined, secret: string,
  now: number, heartbeatAt?: number,
) {
  let session = await getMobileTrackingSession(db, permit.trackingId, permit.authId, now);
  if (!session) return null;
  const nowIso = new Date(now).toISOString();
  let stored: number | null = 0;
  if (points.length || heartbeatAt !== undefined) {
    for (let attempt = 0; attempt < 4; attempt++) {
      stored = await storeTrackingSamples(db, permit, session, points, interruption ? undefined : heartbeatAt, now);
      if (stored !== null) break;
      session = await getMobileTrackingSession(db, permit.trackingId, permit.authId, now);
      if (!session) return null;
    }
    if (stored === null) throw new ApiError(409, "TRACKING_SYNC_RETRY", "Tracking changed during sync. Retry the queued readings.");
  }

  if (interruption && now < permit.until && session.open && session.eligible && session.status === "ACTIVE" && now < Date.parse(session.cutoff)) {
    await db.prepare(`UPDATE employee_tracking_sessions
      SET last_interruption = ?, last_interruption_at = ?
      WHERE id = ? AND mobile_auth_session_id = ? AND session_status = 'ACTIVE' AND configured_cutoff_at > ?
        AND (last_interruption IS NOT ? OR last_interruption_at < ?)`)
      .bind(interruption, nowIso, session.id, permit.authId, nowIso, interruption, new Date(now - 5 * MINUTE_MS).toISOString()).run();
  }

  const current = points.length || heartbeatAt !== undefined || interruption ? await getMobileTrackingSession(db, permit.trackingId, permit.authId, now) : session;
  const active = Boolean(current?.eligible && current.open && current.status === "ACTIVE" &&
    Date.parse(current.cutoff) > now && Date.parse(current.authCutoff) > now);
  const grant = active && current && permit.until - now <= (permit.adaptive ? ADAPTIVE_REPORT_SECONDS : current.intervalSeconds) * 1000 + 30_000
    ? await issueMobileTrackingGrant(current, permit.authId, secret, now, permit.adaptive) : null;
  return { success: true, active, stored, grant };
}

export function stopTrackingSession(db: D1Database, id: string, reason: string, actorId?: string, authId?: string) {
  return db.prepare(`UPDATE employee_tracking_sessions SET session_status = 'COMPLETED',
    stop_reason = ?, stopped_by = ?, actual_end_time = MIN(configured_cutoff_at, ?), updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND session_status = 'ACTIVE' AND (? IS NULL OR mobile_auth_session_id = ?)`)
    .bind(reason, actorId ?? null, new Date().toISOString(), id, authId ?? null, authId ?? null).run();
}

export async function cleanupEmployeeTracking(db: D1Database, now = Date.now()) {
  const work = await trackingWorkSource(db);
  const cutoffSql = trackingCutoff(workTrackingDeadline(work));
  const settings = await getBackgroundTrackingSettings(db);
  const cutoff = new Date(now - settings.retentionDays * DAY_MS).toISOString();
  const nowIso = new Date(now).toISOString();
  return db.batch([
    db.prepare(`WITH expired AS (
      SELECT tr.id, ${cutoffSql} AS cutoff
      FROM employee_tracking_sessions tr JOIN ${work.table} ear ON ear.id = ${work.key}
      LEFT JOIN shifts s ON s.id = ear.shift_id
      WHERE tr.session_status = 'ACTIVE' AND tr.mobile_tracking = 1
        AND tr.configured_cutoff_at > ? AND ${cutoffSql} <= ?
    )
    UPDATE employee_tracking_sessions AS tr SET actual_end_time = expired.cutoff,
      stop_reason = 'ATTENDANCE_WINDOW_ENDED', session_status = 'COMPLETED', updated_at = CURRENT_TIMESTAMP
    FROM expired WHERE tr.id = expired.id`).bind(nowIso, nowIso),
    db.prepare(`UPDATE employee_tracking_sessions
      SET session_status = 'COMPLETED', stop_reason = 'ATTENDANCE_WINDOW_ENDED',
          actual_end_time = configured_cutoff_at, updated_at = CURRENT_TIMESTAMP
      WHERE session_status = 'ACTIVE' AND configured_cutoff_at <= ?`).bind(nowIso),
    db.prepare(`UPDATE employee_tracking_sessions AS tr SET session_status = 'COMPLETED', stop_reason = 'ATTENDANCE_CHECKOUT',
      actual_end_time = MIN(configured_cutoff_at, (SELECT ear.check_out_time FROM ${work.table} ear WHERE ear.id = ${work.key})),
      updated_at = CURRENT_TIMESTAMP
      WHERE mobile_tracking = 1 AND session_status = 'ACTIVE'
        AND EXISTS (SELECT 1 FROM ${work.table} ear WHERE ear.id = ${work.key} AND ear.check_out_time IS NOT NULL)`),
    db.prepare(`UPDATE employee_tracking_sessions AS tr SET session_status = 'COMPLETED', stop_reason = 'AUTHORIZATION_ENDED',
      actual_end_time = MIN(configured_cutoff_at, ?), updated_at = CURRENT_TIMESTAMP
      WHERE mobile_tracking = 1 AND session_status = 'ACTIVE' AND NOT EXISTS (
        SELECT 1 FROM sessions auth JOIN employees e ON e.user_id = auth.user_id
        JOIN users u ON u.id = auth.user_id AND u.is_active = 1 AND NOT u.must_change_password
        WHERE auth.id = tr.mobile_auth_session_id AND e.id = tr.employee_id AND julianday(auth.expires_at) > julianday(?))`)
      .bind(nowIso, nowIso),
    db.prepare("DELETE FROM employee_tracking_points WHERE julianday(recorded_at) < julianday(?)").bind(cutoff),
    db.prepare(`UPDATE employee_tracking_sessions SET last_location_sample = NULL, ingest_revision = ingest_revision + 1
      WHERE json_extract(last_location_sample, '$.capturedAt') < ?`).bind(Date.parse(cutoff)),
    db.prepare("UPDATE employee_tracking_sessions SET last_heartbeat_at = NULL WHERE last_heartbeat_at < ?").bind(cutoff),
    db.prepare(`UPDATE employee_tracking_sessions AS tr SET
      point_count = (SELECT COUNT(*) FROM employee_tracking_points WHERE session_id = tr.id),
      last_recorded_at = (SELECT MAX(recorded_at) FROM employee_tracking_points WHERE session_id = tr.id)
      WHERE last_recorded_at IS NOT NULL AND julianday(last_recorded_at) < julianday(?)`).bind(cutoff),
    db.prepare("DELETE FROM employee_tracking_sessions WHERE session_status <> 'ACTIVE' AND julianday(COALESCE(actual_end_time, configured_cutoff_at)) < julianday(?)").bind(cutoff),
  ]);
}

export const trackingRetentionCutoff = (retentionDays: number) => new Date(Date.now() - retentionDays * DAY_MS).toISOString();
