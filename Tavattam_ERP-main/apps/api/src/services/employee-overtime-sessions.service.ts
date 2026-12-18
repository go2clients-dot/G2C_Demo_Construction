import { effectiveWorkingMilliseconds, getEmployeeShiftWindow, workingHoursExclusions, type EmployeeWorkingHoursSnapshot } from "@tavattam/shared";

export async function hasOvertimeSessions(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'employee_overtime_sessions'").first());
}

export type OvertimeSession = {
  id: string;
  attendanceId: string;
  startedAt: string;
  endedAt: string | null;
  authorizedUntil: string;
  revision: string;
};

const columns = `ot.id, ot.attendance_id AS attendanceId, ot.started_at AS startedAt,
  ot.ended_at AS endedAt, ot.authorized_until AS authorizedUntil, ot.revision`;

export async function listOvertimeSessions(db: D1Database, attendanceId: string) {
  if (!await hasOvertimeSessions(db)) return [];
  const rows = await db.prepare(`SELECT ${columns} FROM employee_overtime_sessions ot
    WHERE ot.attendance_id = ? ORDER BY startedAt, id`).bind(attendanceId).all<OvertimeSession>();
  return rows.results;
}

export async function activeOvertimeSession(db: D1Database, employeeId: string, now: string) {
  if (!await hasOvertimeSessions(db)) return null;
  return db.prepare(`SELECT ${columns} FROM employee_overtime_sessions ot
    WHERE ot.employee_id = ? AND ot.ended_at IS NULL AND ot.started_at <= ?2 AND ot.authorized_until > ?2
    ORDER BY ot.started_at DESC LIMIT 1`).bind(employeeId, now).first<OvertimeSession>();
}

export function overtimeWindowEnd(date: string, shift: Parameters<typeof getEmployeeShiftWindow>[1]) {
  const nextDate = new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
  return getEmployeeShiftWindow(nextDate, shift).startsAt;
}

export function additionalOvertimeMinutes(sessions: OvertimeSession[], hours?: EmployeeWorkingHoursSnapshot) {
  const worked = sessions.reduce((milliseconds, session) => {
    if (!session.endedAt) return milliseconds;
    const start = Date.parse(session.startedAt);
    const end = Date.parse(session.endedAt);
    const breaks = hours ? workingHoursExclusions(hours.intervals, start, end) : [];
    return milliseconds + effectiveWorkingMilliseconds(start, end, breaks);
  }, 0);
  return Math.floor(worked / 60_000);
}

export function overtimeSessionDetails(session: OvertimeSession, workingHours?: EmployeeWorkingHoursSnapshot, now = Date.now()) {
  return {
    ...session,
    minutes: session.endedAt ? additionalOvertimeMinutes([session], workingHours) : null,
    missingCheckout: !session.endedAt && Date.parse(session.authorizedUntil) <= now,
  };
}

// The original regular attendance remains the parent for financial and map history.
export async function trackingWorkSource(db: D1Database) {
  const overtime = await hasOvertimeSessions(db);
  return {
    overtime,
    table: overtime ? "employee_tracking_work_records" : "employee_attendance_records",
    key: overtime ? "COALESCE(tr.overtime_session_id, tr.attendance_id)" : "tr.attendance_id",
    deadline: (regular: string) => overtime ? `COALESCE(ear.authorized_until, ${regular})` : regular,
  };
}
