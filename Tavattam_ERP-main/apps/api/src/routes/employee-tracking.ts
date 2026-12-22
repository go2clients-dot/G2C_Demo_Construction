import { Hono } from "hono";
import { EMPLOYEE_TRACKING_STALE_INTERVALS, getKolkataTodayIso, hasValidGpsCoordinates, isRoadMatchEdge, trackingInterruptions, type AttendanceLocationMarker } from "@tavattam/shared";
import { z } from "zod";
import { ApiError, parseJson } from "../lib/http";
import { hasPermission, isAdministrativeRole } from "../lib/permissions";
import { enforceClientVersion } from "../middleware/client-version";
import { getActivePlan, requirePlanFeature } from "../services/plan-validator.service";
import {
  authorizeMobileTracking,
  isBrowserTrackingSession,
  getMobileTrackingSession,
  getBrowserTrackingContext,
  trackingCutoff, workTrackingDeadline,
  getBackgroundTrackingSettings,
  readTrackingPermit, readLatestTrackingFix,
  stopTrackingSession,
  syncMobileTracking,
  trackingProjectScope,
  trackingSamplingPolicy,
  trackingRetentionCutoff,
} from "../services/employee-tracking.service";
import { trackingWorkSource } from "../services/employee-overtime-sessions.service";
import { readAttendanceJson } from "../services/employee-leave-calendar.service";
import { getLiveEmployeeTracking, kolkataTrackingDayBounds } from "../services/employee-live-tracking.service";
import { matchEmployeeRoads } from "../services/employee-road-matching.service";
import type { AppBindings, AuthUser } from "../types";

export const employeeTrackingRoutes = new Hono<AppBindings>();
employeeTrackingRoutes.use("*", requirePlanFeature("employee_attendance_automation"));

employeeTrackingRoutes.get("/settings", async (context) => {
  const settings = await getBackgroundTrackingSettings(context.env.DB);
  return context.json({ settings: {
    isEnabled: settings.enabled, reportingIntervalSeconds: settings.intervalSeconds, dailyCutoffTime: settings.dailyCutoffTime,
    retentionDays: settings.retentionDays, accuracyThresholdMeters: 100, movementThresholdMeters: settings.trackingDistanceMeters,
  } });
});

// Older clients and browsers must never start a provider from route-history metadata.
employeeTrackingRoutes.get("/sessions/active", (context) =>
  context.json({ hasActiveSession: false, session: null, settings: null }));
employeeTrackingRoutes.post("/points", () => {
  throw new ApiError(403, "MOBILE_TRACKING_REQUIRED", "Location tracking requires an authorized mobile attendance session.");
});

employeeTrackingRoutes.post("/mobile/authorize", async (context) => {
  const { employeeId, role } = context.get("user");
  context.header("Cache-Control", "no-store");
  const options = context.req.header("content-type")?.includes("application/json")
    ? await parseJson(context, z.object({
      attendanceId: z.string().trim().min(1).max(128).optional(),
      resume: z.boolean().optional(),
      sessionId: z.string().trim().min(1).max(128).optional(),
      adaptive: z.boolean().optional(),
    }))
    : {};
  const grant = role !== "CLIENT" && employeeId ? await authorizeMobileTracking(
    context.env.DB, employeeId, context.get("sessionId"), context.env.SESSION_PEPPER, Date.now(), options,
  ) : null;
  return context.json({ grant });
});

const syncInput = z.object({
  points: z.array(z.object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    accuracyMeters: z.number().finite().positive().max(5000),
    capturedAt: z.number().int().positive(),
    speed: z.number().finite().min(0).max(100).optional(),
    heading: z.number().finite().min(0).max(360).optional(),
    stationaryEvidence: z.boolean().optional(),
    gapBefore: z.boolean().optional(),
    vehicleEvidence: z.boolean().optional(),
  })).max(100).default([]),
  interruption: z.enum(trackingInterruptions).optional(),
  heartbeatAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});

employeeTrackingRoutes.get("/browser/context", async (context) => {
  const { employeeId, role } = context.get("user");
  context.header("Cache-Control", "private, no-store");
  const work = employeeId && role !== "CLIENT"
    ? await getBrowserTrackingContext(context.env.DB, employeeId, context.get("sessionId"), Date.now()) : null;
  return context.json({ work });
});

employeeTrackingRoutes.post("/browser/authorize", async (context) => {
  const { employeeId, role } = context.get("user");
  context.header("Cache-Control", "no-store");
  const { attendanceId, resume } = await parseJson(context, z.object({
    attendanceId: z.string().trim().min(1).max(128), consent: z.literal(true), resume: z.boolean().optional(),
  }));
  const grant = role !== "CLIENT" && employeeId ? await authorizeMobileTracking(
    context.env.DB, employeeId, context.get("sessionId"), context.env.SESSION_PEPPER, Date.now(),
    { attendanceId, resume, adaptive: true }, true,
  ) : null;
  return context.json({ grant });
});

employeeTrackingRoutes.post("/browser/sync", async (context) => {
  context.header("Cache-Control", "no-store");
  const token = context.req.header("Authorization")?.match(/^Bearer ([^ ]+)$/)?.[1];
  const permit = token ? await readTrackingPermit(token, context.env.SESSION_PEPPER) : null;
  if (!permit || !isBrowserTrackingSession(permit.trackingId) || permit.authId !== context.get("sessionId")) {
    throw new ApiError(401, "TRACKING_PERMIT_REQUIRED", "A browser tracking permit for the current session is required.");
  }
  const { points, interruption, heartbeatAt } = await parseJson(context, syncInput);
  const result = await syncMobileTracking(context.env.DB, permit, points, interruption, context.env.SESSION_PEPPER, Date.now(), heartbeatAt);
  if (!result) throw new ApiError(401, "TRACKING_AUTH_ENDED", "The tracking authorization has ended.");
  return context.json(result);
});

employeeTrackingRoutes.post("/browser/withdraw", async (context) => {
  const { sessionId } = await parseJson(context, z.object({ sessionId: z.string().min(1).max(128) }));
  const session = isBrowserTrackingSession(sessionId) &&
    await getMobileTrackingSession(context.env.DB, sessionId, context.get("sessionId"), Date.now());
  if (session) await stopTrackingSession(context.env.DB, session.id, "PERMISSION_WITHDRAWN", context.get("user").id, context.get("sessionId"));
  return context.json({ success: true });
});

// This endpoint accepts only scoped, signed tracking permits. It has no web-session actions.
export const mobileEmployeeTrackingRoutes = new Hono<AppBindings>();
mobileEmployeeTrackingRoutes.post("/sync", enforceClientVersion, async (context) => {
  context.header("Cache-Control", "no-store");
  const token = context.req.header("Authorization")?.match(/^Bearer ([^ ]+)$/)?.[1];
  const permit = token ? await readTrackingPermit(token, context.env.SESSION_PEPPER) : null;
  if (!permit || isBrowserTrackingSession(permit.trackingId)) throw new ApiError(401, "TRACKING_PERMIT_REQUIRED", "A valid mobile tracking permit is required.");
  const plan = await getActivePlan(context);
  if (!plan.valid || !plan.features.includes("employee_tracking") || !plan.features.includes("employee_attendance_automation")) {
    throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Background tracking requires the Business plan.");
  }
  const { points, interruption, heartbeatAt } = await parseJson(context, syncInput);
  const result = await syncMobileTracking(context.env.DB, permit, points, interruption, context.env.SESSION_PEPPER, Date.now(), heartbeatAt);
  if (!result) throw new ApiError(401, "TRACKING_AUTH_ENDED", "The tracking authorization has ended.");
  return context.json(result);
});

function managerScope(user: AuthUser) {
  if (isAdministrativeRole(user.role)) return null;
  if (user.role === "PROJECT_MANAGER" && user.employeeId && user.modules.includes("employee_tracking") &&
    (hasPermission(user.role, "tracking.view") || user.permissions.includes("tracking.view"))) return user.employeeId;
  throw new ApiError(403, "FORBIDDEN", "Location history is available to authorized company and project managers.");
}

employeeTrackingRoutes.get("/live", async (context) => {
  const managerId = managerScope(context.get("user"));
  context.header("Cache-Control", "private, no-store");
  const date = context.req.query("date");
  if (date !== undefined && (!z.iso.date().safeParse(date).success || date > getKolkataTodayIso())) {
    throw new ApiError(422, "INVALID_DATE", "Choose today or a past attendance date.");
  }
  return context.json(await getLiveEmployeeTracking(context.env.DB, managerId, date));
});

const projectScope = trackingProjectScope("tr.employee_id", "tr.project_id", "?");
const retentionScope = `julianday(COALESCE(tr.actual_end_time, tr.configured_cutoff_at)) >= julianday(?)`;
const sessionColumns = (work: Awaited<ReturnType<typeof trackingWorkSource>>) => `tr.id, tr.employee_id AS employeeId, tr.attendance_id AS attendanceId, tr.project_id AS projectId,
  tr.session_date AS sessionDate, tr.started_at AS startedAt, ${trackingCutoff(workTrackingDeadline(work))} AS configuredCutoffAt,
  tr.actual_end_time AS actualEndTime, tr.session_status AS sessionStatus, tr.stop_reason AS stopReason,
  tr.total_distance_meters AS totalDistanceMeters, tr.point_count AS pointCount, tr.last_recorded_at AS lastRecordedAt,
  tr.last_heartbeat_at AS lastHeartbeatAt, tr.last_location_sample AS lastLocationSample,
  tr.last_interruption AS lastInterruption, tr.last_interruption_at AS lastInterruptionAt,
  e.full_name AS employeeName, e.employee_code AS employeeCode, e.designation,
  p.name AS projectName, p.project_code AS projectCode`;
const historyTables = (work: Awaited<ReturnType<typeof trackingWorkSource>>) => `FROM employee_tracking_sessions tr JOIN employees e ON e.id = tr.employee_id
  LEFT JOIN projects p ON p.id = tr.project_id
  LEFT JOIN ${work.table} ear ON ear.id = ${work.key}
  LEFT JOIN shifts s ON s.id = ear.shift_id`;

type HistoryPoint = { sessionId: string; recordedAt: string; receivedAt: string; latitude: number; longitude: number; accuracyMeters: number } & Record<string, unknown>;
async function sessionPoints(db: D1Database, ids: string[], cutoff: string, day?: { start: string; end: string }) {
  if (!ids.length) return new Map<string, HistoryPoint[]>();

  const rows = await db.prepare(`SELECT id, session_id AS sessionId, employee_id AS employeeId, latitude, longitude,
      accuracy_meters AS accuracyMeters, recorded_at AS recordedAt, received_at AS receivedAt,
      location_source AS locationSource, distance_from_prev_meters AS distanceFromPrevMeters, is_gap_start AS isGapStart
    FROM employee_tracking_points WHERE session_id IN (SELECT value FROM json_each(?)) AND julianday(recorded_at) >= julianday(?)
      ${day ? "AND recorded_at >= ? AND recorded_at < ?" : ""}
    ORDER BY session_id, recorded_at`).bind(JSON.stringify(ids), cutoff, ...(day ? [day.start, day.end] : [])).all<HistoryPoint>();
  const bySession = new Map<string, HistoryPoint[]>();
  for (const point of rows.results ?? []) {
    const points = bySession.get(point.sessionId);
    if (points) points.push(point);
    else bySession.set(point.sessionId, [point]);
  }
  return bySession;
}

type HistoryRow = { id: string; employeeId: string; sessionStatus: string; startedAt: string; configuredCutoffAt: string;
  lastRecordedAt: string | null; lastHeartbeatAt: string | null; lastLocationSample: string | null;
  lastInterruptionAt: string | null; actualEndTime?: string | null; stopReason: string | null };

function formatTrackingHistory<T extends HistoryRow>(session: T, points: HistoryPoint[], intervalSeconds: number, cutoff: string,
  day?: { start: string; end: string }) {
  const now = Date.now();
  const expired = Date.parse(session.configuredCutoffAt) <= now;
  const { lastLocationSample, ...history } = session;
  const { reportingIntervalSeconds, adaptiveSampling } = trackingSamplingPolicy(lastLocationSample, intervalSeconds);
  const stale = session.sessionStatus === "ACTIVE" && !expired &&
    now - Date.parse(session.lastHeartbeatAt ?? session.lastRecordedAt ?? session.startedAt) >
      (adaptiveSampling ? reportingIntervalSeconds : intervalSeconds) * EMPLOYEE_TRACKING_STALE_INTERVALS * 1000;
  const end = Math.min(now, Date.parse(session.configuredCutoffAt), session.actualEndTime ? Date.parse(session.actualEndTime) : Infinity,
    day ? Date.parse(day.end) - 1 : Infinity);
  points = points.filter((point) => hasValidGpsCoordinates(point.latitude, point.longitude) &&
    Date.parse(point.recordedAt) >= Date.parse(session.startedAt) && Date.parse(point.recordedAt) <= end);
  const last = points[points.length - 1];
  const latestSample = readLatestTrackingFix(lastLocationSample, Math.max(Date.parse(cutoff), Date.parse(session.startedAt),
    day ? Date.parse(day.start) : 0),
    end);
  const cutoffReached = expired && session.sessionStatus === "ACTIVE";
  const onDay = (value: string | null | undefined) => Boolean(value && (!day || value >= day.start && value < day.end));
  return { ...history, ...(cutoffReached && { sessionStatus: "COMPLETED", actualEndTime: session.configuredCutoffAt, stopReason: "ATTENDANCE_WINDOW_ENDED" }),
    ...(day && {
      startedAt: onDay(session.startedAt) ? session.startedAt : undefined,
      configuredCutoffAt: onDay(session.configuredCutoffAt) ? session.configuredCutoffAt : undefined,
      actualEndTime: onDay(session.actualEndTime) ? session.actualEndTime : null,
      lastHeartbeatAt: onDay(session.lastHeartbeatAt) ? session.lastHeartbeatAt : null,
      lastInterruptionAt: onDay(session.lastInterruptionAt) ? session.lastInterruptionAt : null,
      stopReason: onDay(session.actualEndTime ?? session.configuredCutoffAt) ? session.stopReason : null,
    }),
    stale, reportingIntervalSeconds, adaptiveSampling, latestFix: latestSample && (!last || latestSample.recordedAt >= last.recordedAt) ? latestSample
      : last ? { latitude: last.latitude, longitude: last.longitude, accuracyMeters: last.accuracyMeters,
        recordedAt: last.recordedAt, receivedAt: last.receivedAt } : null,
    pointCount: points.length, lastRecordedAt: points.at(-1)?.recordedAt ?? (day ? null : session.lastRecordedAt), points };
}

// A self request always uses the authenticated employee ID, including for administrators.
function historyScope(user: AuthUser, target: string | undefined, self: boolean) {
  if (!self) return { managerId: managerScope(user), employeeId: target ?? null };
  if (!user.employeeId || user.role === "CLIENT" || (target && target !== user.employeeId)) {
    throw new ApiError(403, "FORBIDDEN", "You can view only your own location history.");
  }
  return { managerId: null, employeeId: user.employeeId };
}

async function scopedHistorySession(db: D1Database, id: string, scope: ReturnType<typeof historyScope>, cutoff: string) {
  const { managerId, employeeId } = scope;
  const work = await trackingWorkSource(db);
  const row = await db.prepare(`SELECT ${sessionColumns(work)} ${historyTables(work)}
    WHERE tr.id = ? AND ${projectScope} AND ${retentionScope} AND (? IS NULL OR tr.employee_id = ?)`)
    .bind(id, managerId, managerId, cutoff, employeeId, employeeId).first<HistoryRow>();
  if (!row) throw new ApiError(404, "NOT_FOUND", "Tracking session not found.");
  return row;
}

async function attendanceEvidence(db: D1Database, employeeId: string, date: string, managerId: string | null, cutoff: string,
  day?: { start: string; end: string }) {
  const work = await trackingWorkSource(db);
  const rows = await db.prepare(`SELECT ear.attendance_date AS attendanceDate, ear.check_in_time AS checkIn, ear.check_out_time AS checkOut,
    ear.check_in_latitude AS inLat, ear.check_in_longitude AS inLng,
    ear.check_out_latitude AS outLat, ear.check_out_longitude AS outLng, ear.shift_snapshot AS snapshot
    FROM employee_attendance_records ear LEFT JOIN employee_tracking_sessions tr
      ON ${work.key} = ear.id AND tr.employee_id = ear.employee_id AND tr.mobile_tracking = 1
     WHERE ear.employee_id = ? AND (ear.attendance_date = ? OR
       ${day ? "(ear.attendance_date = date(?, '-1 day') AND tr.id IS NOT NULL AND ear.check_out_time >= ? AND ear.check_out_time < ?)" : "0"})
       AND ear.check_in_mode = 'AUTOMATED'
      AND (ear.check_in_time >= ? OR ear.check_out_time >= ?)
      AND (tr.id IS NOT NULL OR EXISTS (
        SELECT 1 FROM employee_tracking_settings ts, json_each(ts.eligible_employee_ids) eligible
        WHERE ts.id = 'default' AND ts.mobile_enabled = 1 AND eligible.value = ear.employee_id))
      AND ${trackingProjectScope("ear.employee_id", `CASE WHEN tr.id IS NOT NULL THEN tr.project_id
        WHEN ear.authorized_location_type = 'PROJECT' AND
          (ear.geofence_results IS NULL OR json_extract(ear.geofence_results, '$.checkIn.status') = 'INSIDE')
        THEN ear.authorized_project_id END`, "?")}`)
     .bind(employeeId, date, ...(day ? [date, day.start, day.end] : []), cutoff, cutoff, managerId, managerId)
     .all<{ attendanceDate: string; checkIn: string | null; checkOut: string | null; inLat: number | null; inLng: number | null;
      outLat: number | null; outLng: number | null; snapshot: string | null }>();
  if (!rows.results?.length) return { punches: [] };
  const markers: AttendanceLocationMarker[] = [];
  const onDay = (value: string) => !day || value >= day.start && value < day.end;
  const append = (kind: "IN" | "OUT", latitude: number | null, longitude: number | null, recordedAt: string | null) => {
    if (recordedAt && Date.parse(recordedAt) >= Date.parse(cutoff) && onDay(recordedAt) && hasValidGpsCoordinates(latitude, longitude)) {
      markers.push({ kind, latitude: latitude!, longitude: longitude!, recordedAt });
    }
  };
  const retained = (time: string | null) => time && Date.parse(time) >= Date.parse(cutoff) && onDay(time) ? time : null;
  let attendance: { checkIn: string | null; checkOut: string | null } | undefined;
  for (const row of day ? rows.results : rows.results.slice(0, 1)) {
    const original = readAttendanceJson<{ originalPunches?: { checkIn: string | null; checkOut: string | null } }>(row.snapshot)?.originalPunches;
    const checkIn = retained(original ? original.checkIn : row.checkIn);
    const checkOut = retained(original ? original.checkOut : row.checkOut);
    append("IN", row.inLat, row.inLng, checkIn);
    append("OUT", row.outLat, row.outLng, checkOut);
    if (!attendance || row.attendanceDate === date) attendance = { checkIn, checkOut };
  }
  return { punches: markers, attendance };
}

employeeTrackingRoutes.get("/sessions", async (context) => {
  const { managerId, employeeId } = historyScope(context.get("user"), context.req.query("employeeId"), context.req.query("scope") === "self");
  context.header("Cache-Control", "private, no-store");
  const { intervalSeconds, retentionDays } = await getBackgroundTrackingSettings(context.env.DB);
  const cutoff = trackingRetentionCutoff(retentionDays);
  const date = context.req.query("date") || getKolkataTodayIso();
  if (!z.iso.date().safeParse(date).success || date > getKolkataTodayIso()) {
    throw new ApiError(422, "INVALID_DATE", "Choose today or a past attendance date.");
  }
  const day = date === getKolkataTodayIso() ? undefined : kolkataTrackingDayBounds(date);
  const project = context.req.query("projectId") || null;
  const status = context.req.query("status") || null;
  const work = await trackingWorkSource(context.env.DB);
  const rows = await context.env.DB.prepare(`SELECT ${sessionColumns(work)} ${historyTables(work)}
    WHERE ${projectScope} AND ${retentionScope} AND (tr.session_date = ?
      ${day ? `OR (tr.session_date = date(?, '-1 day') AND
        (EXISTS (SELECT 1 FROM employee_tracking_points pt WHERE pt.session_id = tr.id
          AND pt.recorded_at >= ? AND pt.recorded_at < ?) OR
         ear.check_out_time >= ? AND ear.check_out_time < ?))` : ""})
      AND (? IS NULL OR tr.employee_id = ?) AND (? IS NULL OR tr.project_id = ?)
      AND (? IS NULL OR tr.session_status = ?) ORDER BY tr.started_at DESC LIMIT 200`)
    .bind(managerId, managerId, cutoff, date, ...(day ? [date, day.start, day.end, day.start, day.end] : []),
      employeeId, employeeId, project, project, status, status).all<HistoryRow>();
  const sessionsFound = rows.results ?? [];
  const points = await sessionPoints(context.env.DB, sessionsFound.map((row) => row.id), cutoff, day);
  const sessions = sessionsFound.map((row) => formatTrackingHistory(row, points.get(row.id) ?? [], intervalSeconds, cutoff, day));
  const evidence = employeeId ? await attendanceEvidence(context.env.DB, employeeId, date, managerId, cutoff, day) : { punches: [] };
  return context.json({ sessions, ...evidence, intervalSeconds });
});

for (const suffix of ["", "/points"] as const) {
  employeeTrackingRoutes.get(`/sessions/:id${suffix}`, async (context) => {
    const scope = historyScope(context.get("user"), undefined, context.req.query("scope") === "self");
    context.header("Cache-Control", "private, no-store");
    const { intervalSeconds, retentionDays } = await getBackgroundTrackingSettings(context.env.DB);
    const cutoff = trackingRetentionCutoff(retentionDays);
    const row = await scopedHistorySession(context.env.DB, context.req.param("id"), scope, cutoff);
    const points = (await sessionPoints(context.env.DB, [row.id], cutoff)).get(row.id) ?? [];
    const session = formatTrackingHistory(row, points, intervalSeconds, cutoff);
    return suffix ? context.json({ sessionId: row.id, points: session.points, latestFix: session.latestFix }) : context.json({ session });
  });
}

const roadMatchInput = z.object({ recordedAt: z.array(z.iso.datetime({ precision: 3 })).min(3).max(100) });
employeeTrackingRoutes.post("/sessions/:id/roads", requirePlanFeature("employee_tracking"), async (context) => {
  const scope = historyScope(context.get("user"), undefined, context.req.query("scope") === "self");
  context.header("Cache-Control", "private, no-store");
  const { recordedAt } = await parseJson(context, roadMatchInput);
  const db = context.env.DB;
  const { intervalSeconds, retentionDays } = await getBackgroundTrackingSettings(db);
  const cutoff = trackingRetentionCutoff(retentionDays);
  const row = await scopedHistorySession(db, context.req.param("id"), scope, cutoff);
  const key = context.env.GOOGLE_ROADS_API_KEY?.trim();
  if (!key) return context.json({ available: false, result: null });
  if (recordedAt.some((time, index) => index > 0 && time <= recordedAt[index - 1]!)) {
    return context.json({ available: true, result: null });
  }

  // Load every stored observation between the requested anchors to prevent skipping a gap or stop.
  const rows = await db.prepare(`SELECT session_id AS sessionId, latitude, longitude, accuracy_meters AS accuracyMeters,
    recorded_at AS recordedAt, received_at AS receivedAt, location_source AS locationSource, is_gap_start AS isGapStart
    FROM employee_tracking_points WHERE session_id = ? AND recorded_at BETWEEN ? AND ? ORDER BY recorded_at LIMIT 101`)
    .bind(row.id, recordedAt[0], recordedAt.at(-1)).all<HistoryPoint & { locationSource: string; isGapStart: number }>();
  const points = rows.results ?? [];
  const history = formatTrackingHistory(row, points, intervalSeconds, cutoff);
  const interrupted = Date.parse(row.lastInterruptionAt ?? "");
  const crossesInterruption = Date.parse(recordedAt[0]!) < interrupted && interrupted <= Date.parse(recordedAt.at(-1)!);
  const includesActiveTail = history.sessionStatus === "ACTIVE" &&
    (!row.lastRecordedAt || recordedAt.at(-1)! >= row.lastRecordedAt);
  if (includesActiveTail || crossesInterruption || history.points.length !== recordedAt.length || points.length !== recordedAt.length ||
      points.some((point, index) => point.recordedAt !== recordedAt[index] ||
        !["MOBILE_BACKGROUND", "MOBILE_BACKGROUND_VEHICLE", "BROWSER_FOREGROUND", "BROWSER_FOREGROUND_VEHICLE"].includes(point.locationSource) ||
        (index > 0 && !isRoadMatchEdge(points[index - 1]!, point)))) {
    return context.json({ available: true, result: null });
  }
  return context.json({ available: true, ...await matchEmployeeRoads(key, context.get("user").id, points) });
});

employeeTrackingRoutes.post("/sessions/:id/stop", async (context) => {
  const user = context.get("user");
  const managerId = managerScope(user);
  const row = await context.env.DB.prepare(`SELECT tr.id FROM employee_tracking_sessions tr
    WHERE tr.id = ? AND ${projectScope}`).bind(context.req.param("id"), managerId, managerId).first<{ id: string }>();
  if (!row) throw new ApiError(404, "NOT_FOUND", "Tracking session not found.");
  await stopTrackingSession(context.env.DB, row.id, "ADMIN_STOPPED", user.id);
  return context.json({ success: true });
});
