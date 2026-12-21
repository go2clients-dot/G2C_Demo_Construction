import { trackingWorkSource } from "./employee-overtime-sessions.service";
import {
  EMPLOYEE_ATTENDANCE_RADIUS_METERS,
  EMPLOYEE_GEOFENCE_HEAD_OFFICE,
  EMPLOYEE_TRACKING_STALE_INTERVALS,
  getKolkataTodayIso,
  hasValidGpsCoordinates,
  type EmployeeTrackingFix,
  type LiveEmployeeTrackingItem,
  type AttendanceLocationMarker,
  type LiveEmployeeTrackingResponse,
  type LiveEmployeeTrackingStatus,
  type LiveLocationStatus,
  type LiveTrackingGeofence,
} from "@tavattam/shared";
import { attendanceTrackingDeadline, openAttendancePunch, overnightShift } from "./employee-attendance-session.service";
import { readAttendanceJson } from "./employee-leave-calendar.service";
import { readEmployeeGeofenceRules, type EmployeeGeofenceSnapshot } from "./employee-geofence.service";
import { trackingCutoff, workTrackingDeadline, getBackgroundTrackingSettings, readLatestTrackingFix, trackingProjectScope, trackingReportingInterval, trackingRetentionCutoff } from "./employee-tracking.service";

type LocationRow = Omit<LiveTrackingGeofence, "latitude" | "longitude"> & {
  latitude: number | null;
  longitude: number | null;
};

function validGeofence(location: LocationRow): location is LiveTrackingGeofence {
  return hasValidGpsCoordinates(location.latitude, location.longitude) &&
    Number.isFinite(location.radiusMeters) && location.radiusMeters > 0;
}

async function loadCurrentGeofences(db: D1Database, managerId: string | null) {
  const settings = await db.prepare(`SELECT geofence_rules, COALESCE(default_radius_meters,
    (SELECT radius_meters FROM office_attendance_settings WHERE id = 'default'), ?) AS defaultRadius
    FROM attendance_settings WHERE id = 'default'`)
    .bind(EMPLOYEE_ATTENDANCE_RADIUS_METERS).first<{ geofence_rules: string | null; defaultRadius: number }>();
  const rules = readEmployeeGeofenceRules(settings?.geofence_rules);
  if (!settings || !rules?.enabled) return [];
  const geofenceRadius = rules.radiusMeters ?? settings.defaultRadius;

  const [office, projects] = await Promise.all([
    managerId === null && rules.allowOfficeLocations ? db.prepare(`
      SELECT id, 'OFFICE' AS type, name, NULL AS projectId, latitude, longitude, COALESCE(NULLIF(radius_meters, 0), ?) AS radiusMeters
      FROM workplace_locations WHERE is_active = 1
      UNION ALL
      SELECT ?, 'OFFICE', COALESCE(NULLIF(office_name, ''), 'Company Head Office'), NULL, latitude, longitude, ?
      FROM office_attendance_settings WHERE id = 'default'`)
      .bind(settings.defaultRadius, EMPLOYEE_GEOFENCE_HEAD_OFFICE, geofenceRadius).all<LocationRow>() : null,
    rules.allowAssignedProjects ? db.prepare(`
      SELECT p.id, 'PROJECT' AS type, p.name, p.id AS projectId, p.site_latitude AS latitude,
             p.site_longitude AS longitude, ? AS radiusMeters
      FROM projects p WHERE p.status NOT IN ('COMPLETED', 'CANCELLED', 'DRAFT')
        AND EXISTS (SELECT 1 FROM project_employee_assignments pa JOIN employees e ON e.id = pa.employee_id
          WHERE pa.project_id = p.id AND pa.removed_at IS NULL AND e.employment_status = 'ACTIVE')
        AND (? IS NULL OR EXISTS (SELECT 1 FROM project_employee_assignments pm
          WHERE pm.project_id = p.id AND pm.employee_id = ? AND pm.removed_at IS NULL))
      ORDER BY p.name`).bind(geofenceRadius, managerId, managerId).all<LocationRow>() : null,
  ]);

  return [
    ...(office?.results ?? []).filter((location) => rules.officeLocationIds === null || rules.officeLocationIds.includes(location.id)),
    ...(projects?.results ?? []),
  ].filter(validGeofence);
}

type LiveRow = Omit<LiveEmployeeTrackingItem, "latestFix" | "status" | "locationStatus" | "geofences" | "projects"> & {
  snapshot: string | null;
  projectsJson: string;
  checkOutTime: string | null;
  windowEnded: number;
  stopReason: string | null;
  isOpen: number;
  trackingStatus: string | null;
  authorizationActive: number;
  lastInterruptionAt: string | null;
  lastHeartbeatAt: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  recordedAt: string | null;
  receivedAt: string | null;
  locationSource: string | null;
  lastLocationSample: string | null;
  trackingStartedAt: string | null;
  pointEndAt: string | null;
  inLat: number | null;
  inLng: number | null;
  outLat: number | null;
  outLng: number | null;
};

function getFix(row: LiveRow): EmployeeTrackingFix | null {
  if (!row.recordedAt || !row.receivedAt || row.accuracyMeters === null || !Number.isFinite(row.accuracyMeters) || row.accuracyMeters <= 0 ||
    !hasValidGpsCoordinates(row.latitude, row.longitude)) return null;
  return {
    latitude: row.latitude!, longitude: row.longitude!, accuracyMeters: row.accuracyMeters,
    recordedAt: row.recordedAt, receivedAt: row.receivedAt,
    ...(row.locationSource ? { locationSource: row.locationSource } : {}),
  };
}

function getStatus(row: LiveRow, fix: EmployeeTrackingFix | null, now: number, interval: number): LiveEmployeeTrackingStatus {
  if (!row.checkInTime) return "UNAVAILABLE";
  if (!row.isOpen || (row.sessionId && (row.trackingStatus !== "ACTIVE" || !row.authorizationActive))) return "ENDED";
  if (!fix) return "UNAVAILABLE";
  const lastContact = Math.max(Date.parse(fix.recordedAt), row.lastHeartbeatAt ? Date.parse(row.lastHeartbeatAt) : 0);
  if (row.lastInterruptionAt && Date.parse(row.lastInterruptionAt) >= lastContact) return "UNAVAILABLE";
  return now - lastContact > interval * EMPLOYEE_TRACKING_STALE_INTERVALS * 1000 ? "STALE" : "ACTIVE";
}

function getLocationStatus(row: LiveRow, status: LiveEmployeeTrackingStatus): LiveLocationStatus {
  if (!row.checkInTime) return "NOT_STARTED";
  if (row.checkOutTime) return "CHECKED_OUT";
  if (row.stopReason === "ATTENDANCE_WINDOW_ENDED" || (row.windowEnded && (!row.sessionId || row.trackingStatus === "ACTIVE"))) {
    return "CUTOFF_REACHED";
  }
  return status === "ACTIVE" ? "LIVE" : "INTERRUPTED";
}

function getSnapshotGeofences(row: LiveRow, companyManager: boolean) {
  const snapshot = readAttendanceJson<{ geofence?: EmployeeGeofenceSnapshot }>(row.snapshot)?.geofence;
  if (!snapshot) return undefined;
  if (snapshot.exempt || !Array.isArray(snapshot.locations)) return [];
  return snapshot.locations
    .filter((location) => companyManager || (location.type === "PROJECT" && location.projectId === row.projectId))
    .map((location) => ({
      id: location.projectId ?? location.officeLocationId ?? location.name,
      name: location.name, type: location.type, projectId: location.projectId,
      latitude: location.latitude, longitude: location.longitude, radiusMeters: location.radiusMeters,
    })).filter(validGeofence);
}

function getAttendanceLocation(row: LiveRow, cutoff: string, asOf: string): AttendanceLocationMarker | null {
  const original = readAttendanceJson<{ originalPunches?: { checkIn: string | null; checkOut: string | null } }>(row.snapshot)?.originalPunches;
  const outAt = original ? original.checkOut : row.checkOutTime;
  const inAt = original ? original.checkIn : row.checkInTime;
  if (outAt && outAt >= cutoff && outAt <= asOf && hasValidGpsCoordinates(row.outLat, row.outLng)) {
    return { kind: "OUT", latitude: row.outLat!, longitude: row.outLng!, recordedAt: outAt };
  }
  if (inAt && inAt >= cutoff && inAt <= asOf && hasValidGpsCoordinates(row.inLat, row.inLng)) {
    return { kind: "IN", latitude: row.inLat!, longitude: row.inLng!, recordedAt: inAt };
  }
  return null;
}

// Attendance uses Asia/Kolkata. GPS timestamps are stored as UTC ISO strings.
export function trackingDayBounds(date: string) {
  const midnight = Date.parse(`${date}T00:00:00+05:30`);
  return { start: new Date(midnight).toISOString(), end: new Date(midnight + 86_400_000).toISOString() };
}

export async function getLiveEmployeeTracking(db: D1Database, managerId: string | null, requestedDate?: string): Promise<LiveEmployeeTrackingResponse> {
  const now = Date.now();
  const asOf = new Date(now).toISOString();
  const today = getKolkataTodayIso(new Date(now));
  const date = requestedDate ?? today;
  const live = date === today;
  const [settings, geofences] = await Promise.all([getBackgroundTrackingSettings(db), live ? loadCurrentGeofences(db, managerId) : []]);
  const cutoff = trackingRetentionCutoff(settings.retentionDays);
  // Keep today's overnight/live behavior; bound historical evidence to [start, end).
  const { start: dayStart, end: dayEnd } = trackingDayBounds(date);
  const evidenceStart = live || cutoff > dayStart ? cutoff : dayStart;
  const evidenceEnd = live ? asOf : new Date(Date.parse(dayEnd) - 1).toISOString();
  const recordedTime = (time?: string | null) => live || (time && time >= evidenceStart && time <= evidenceEnd) ? time : null;

  const work = await trackingWorkSource(db);
  const deadline = work.deadline(attendanceTrackingDeadline);
  const trackingDeadline = workTrackingDeadline(work);
  const effectiveCutoff = trackingCutoff(trackingDeadline);

  // The request's authenticated D1 binding is the company boundary. Project checks also
  // require the manager and employee to share the specific recorded project.
  const rows = await db.prepare(`
    WITH inputs AS (SELECT ? AS day, ? AS live, ? AS as_of, ? AS retained_since, ? AS manager_id,
      ? AS day_start, ? AS day_end),
    roster AS (
      SELECT e.id AS employeeId, e.full_name AS fullName, e.employee_code AS employeeCode,
        e.department_id AS departmentId, d.name AS departmentName, u.avatar_url AS avatarUrl,
        (SELECT json_group_array(json_object('id', p.id, 'name', p.name))
         FROM projects p JOIN project_employee_assignments pa ON pa.project_id = p.id
         WHERE pa.employee_id = e.id AND pa.removed_at IS NULL
           AND ${trackingProjectScope("e.id", "p.id", "i.manager_id")}) AS projectsJson
      FROM inputs i
      JOIN employees e ON e.employment_status = 'ACTIVE'
      JOIN users u ON u.id = e.user_id AND u.is_active = 1 AND u.role <> 'CLIENT'
      LEFT JOIN departments d ON d.id = e.department_id
      WHERE EXISTS (SELECT 1 FROM employee_tracking_settings ts, json_each(ts.eligible_employee_ids) eligible
        WHERE ts.id = 'default' AND ts.mobile_enabled = 1 AND eligible.value = e.id)
      OR (NOT i.live AND EXISTS (SELECT 1 FROM employee_tracking_sessions old
        WHERE old.employee_id = e.id AND old.session_date BETWEEN date(i.day, '-1 day') AND i.day AND old.mobile_tracking = 1
          AND julianday(old.started_at) < julianday(i.day_end)
          AND julianday(COALESCE(old.actual_end_time, old.configured_cutoff_at)) >= julianday(i.day_start)
          AND julianday(COALESCE(old.actual_end_time, old.configured_cutoff_at)) >= julianday(i.retained_since)
          AND ${trackingProjectScope("old.employee_id", "old.project_id", "i.manager_id")}))
    ), punches AS (
      SELECT ear.employee_id AS employeeId, ear.check_in_time AS checkInTime, ear.check_out_time AS checkOutTime,
        ear.attendance_date AS attendanceDate, ear.check_in_latitude AS inLat, ear.check_in_longitude AS inLng,
        ear.check_out_latitude AS outLat, ear.check_out_longitude AS outLng,
        ear.shift_snapshot AS snapshot, tr.id AS sessionId, tr.started_at AS trackingStartedAt,
        CASE WHEN tr.id IS NOT NULL THEN tr.project_id
          WHEN ear.authorized_location_type = 'PROJECT' AND
          (ear.geofence_results IS NULL OR json_extract(ear.geofence_results, '$.checkIn.status') = 'INSIDE')
          THEN ear.authorized_project_id END AS projectId,
        (${openAttendancePunch} AND unixepoch(${deadline}) > unixepoch(i.as_of)) AS isOpen,
        (ear.checkout_expired_at IS NOT NULL OR julianday(COALESCE(${effectiveCutoff}, ${trackingDeadline})) <= julianday(i.as_of)
          OR julianday(${deadline}) <= julianday(i.as_of)) AS windowEnded,
        tr.stop_reason AS stopReason, tr.session_status AS trackingStatus, tr.last_interruption AS lastInterruption,
        tr.last_interruption_at AS lastInterruptionAt, tr.last_heartbeat_at AS lastHeartbeatAt,
        tr.last_location_sample AS lastLocationSample,
        (NOT u.must_change_password
          AND julianday(${effectiveCutoff}) > julianday(i.as_of)
          AND EXISTS (SELECT 1 FROM sessions auth WHERE auth.id = tr.mobile_auth_session_id
            AND auth.user_id = e.user_id AND julianday(auth.expires_at) > julianday(i.as_of))) AS authorizationActive,
        MIN(julianday(i.as_of), julianday(${deadline}), COALESCE(julianday(ear.check_out_time), 1e9),
          COALESCE(julianday(ear.checkout_expired_at), 1e9), COALESCE(julianday(tr.actual_end_time), 1e9),
          COALESCE(julianday(${effectiveCutoff}), 1e9)) AS pointEnd
      FROM inputs i
      JOIN ${work.table} ear ON ear.attendance_date BETWEEN date(i.day, '-1 day') AND i.day
      JOIN roster ON roster.employeeId = ear.employee_id
      JOIN employees e ON e.id = ear.employee_id JOIN users u ON u.id = e.user_id
      LEFT JOIN shifts s ON s.id = ear.shift_id
      LEFT JOIN employee_tracking_sessions tr ON tr.employee_id = e.id AND ${work.key} = ear.id AND tr.mobile_tracking = 1
        AND julianday(COALESCE(tr.actual_end_time, tr.configured_cutoff_at)) >= julianday(i.retained_since)
      WHERE ear.check_in_mode = 'AUTOMATED' AND ear.check_in_time IS NOT NULL
        AND julianday(ear.check_in_time) <= julianday(i.as_of)
        AND (i.live OR tr.id IS NOT NULL OR COALESCE(ear.check_out_time, ear.check_in_time) >= i.retained_since)
        AND (i.live AND (ear.attendance_date = i.day OR (${overnightShift}${work.overtime ? " OR ear.overtime_session_id IS NOT NULL" : ""})
            AND julianday(${deadline}) > julianday(i.as_of))
          OR NOT i.live AND ear.check_in_time < i.day_end
            AND (ear.check_out_time >= i.day_start OR (ear.check_out_time IS NULL AND ${deadline} > i.day_start)))
    ), ranked AS (
      SELECT punches.*,
        ROW_NUMBER() OVER (PARTITION BY employeeId ORDER BY isOpen DESC, checkInTime DESC, sessionId DESC) AS rank
      FROM punches CROSS JOIN inputs i
      WHERE ${trackingProjectScope("punches.employeeId", "punches.projectId", "i.manager_id")}
    ), scoped AS (
      SELECT roster.*, ranked.checkInTime, ranked.checkOutTime, ranked.attendanceDate, ranked.inLat, ranked.inLng,
        ranked.outLat, ranked.outLng, ranked.snapshot, ranked.sessionId, ranked.trackingStartedAt,
        ranked.projectId, ranked.isOpen, ranked.windowEnded, ranked.stopReason, ranked.trackingStatus, ranked.lastInterruption,
        ranked.lastInterruptionAt, ranked.lastHeartbeatAt, ranked.lastLocationSample, ranked.authorizationActive, ranked.pointEnd
      FROM roster CROSS JOIN inputs i LEFT JOIN ranked ON ranked.employeeId = roster.employeeId AND (NOT i.live OR ranked.rank = 1)
      WHERE i.manager_id IS NULL OR json_array_length(roster.projectsJson) > 0
    )
    SELECT scoped.*, p.name AS projectName, fix.latitude, fix.longitude, fix.accuracy_meters AS accuracyMeters,
           fix.recorded_at AS recordedAt, fix.received_at AS receivedAt, fix.location_source AS locationSource,
           strftime('%Y-%m-%dT%H:%M:%fZ', scoped.pointEnd) AS pointEndAt
    FROM scoped CROSS JOIN inputs i
    LEFT JOIN projects p ON p.id = scoped.projectId
    LEFT JOIN employee_tracking_points fix ON fix.id = (
      SELECT pt.id FROM employee_tracking_points pt
      WHERE pt.session_id = scoped.sessionId AND pt.employee_id = scoped.employeeId
        AND pt.location_source IN ('MOBILE_BACKGROUND', 'MOBILE_BACKGROUND_VEHICLE', 'MOBILE_STATIONARY',
          'BROWSER_FOREGROUND', 'BROWSER_FOREGROUND_VEHICLE', 'BROWSER_STATIONARY') AND pt.recorded_at >= i.retained_since
        AND pt.recorded_at >= scoped.trackingStartedAt AND julianday(pt.recorded_at) <= scoped.pointEnd
        AND (i.live OR (pt.recorded_at >= i.day_start AND pt.recorded_at < i.day_end))
      ORDER BY pt.recorded_at DESC, pt.id DESC LIMIT 1
    )
    ORDER BY fullName COLLATE NOCASE, employeeId, checkInTime DESC, sessionId DESC`)
    .bind(date, Number(live), asOf, cutoff, managerId, dayStart, dayEnd).all<LiveRow>();

  const items = (rows.results ?? []).map((row): LiveEmployeeTrackingItem => {
    const point = getFix(row);
    const sample = row.trackingStartedAt && row.pointEndAt ? readLatestTrackingFix(row.lastLocationSample,
      Math.max(Date.parse(evidenceStart), Date.parse(row.trackingStartedAt)),
      Math.min(Date.parse(evidenceEnd), Date.parse(row.pointEndAt))) : null;
    const latestFix = sample && (!point || sample.recordedAt >= point.recordedAt) ? sample : point;
    const reportingIntervalSeconds = trackingReportingInterval(row.lastLocationSample, settings.intervalSeconds);
    const status = live ? getStatus(row, latestFix, now, reportingIntervalSeconds) : row.checkInTime ? "ENDED" : "UNAVAILABLE";
    const original = readAttendanceJson<{ originalPunches?: { checkIn: string | null; checkOut: string | null } }>(row.snapshot)?.originalPunches;
    return {
      employeeId: row.employeeId, fullName: row.fullName, employeeCode: row.employeeCode,
      departmentId: row.departmentId, departmentName: row.departmentName, projectId: row.projectId, projectName: row.projectName,
      avatarUrl: row.avatarUrl, attendanceDate: row.attendanceDate,
      checkInTime: recordedTime(original ? original.checkIn : row.checkInTime) ?? null,
      checkOutTime: recordedTime(original ? original.checkOut : row.checkOutTime) ?? null,
      attendanceLocation: getAttendanceLocation(row, evidenceStart, evidenceEnd), sessionId: row.sessionId, lastInterruption: row.lastInterruption,
      latestFix, lastHeartbeatAt: recordedTime(row.lastHeartbeatAt), ...(reportingIntervalSeconds !== settings.intervalSeconds && { reportingIntervalSeconds }), status, locationStatus: getLocationStatus(row, status),
      projects: JSON.parse(row.projectsJson) as LiveEmployeeTrackingItem["projects"],
      geofences: getSnapshotGeofences(row, managerId === null),
    };
  });
  if (live) return { asOf, intervalSeconds: settings.intervalSeconds, items, geofences };

  // An employee can have regular, overnight and overtime sessions on one calendar
  // day. Select by recorded location time, not by which session started last.
  const latestByEmployee = new Map<string, LiveEmployeeTrackingItem>();
  const locationTime = (item: LiveEmployeeTrackingItem) => Math.max(
    item.latestFix ? Date.parse(item.latestFix.recordedAt) : -Infinity,
    item.attendanceLocation ? Date.parse(item.attendanceLocation.recordedAt) : -Infinity,
  );
  for (const item of items) {
    const previous = latestByEmployee.get(item.employeeId);
    if (!previous || locationTime(item) > locationTime(previous)) latestByEmployee.set(item.employeeId, item);
  }
  return { asOf, intervalSeconds: settings.intervalSeconds, items: [...latestByEmployee.values()], geofences };
}
