import type { PlanValidationResult } from "./plan-validator.service";
import { syncEmployeeMonthlyPayrollAttendance } from "../routes/employee-attendance";

export type AttendanceSyncJob = {
  employeeId: string;
  period: string;
  revision: string;
  actorId: string | null;
  attempts: number;
};

const columns = "employee_id AS employeeId, period, revision, actor_id AS actorId, attempts";

export async function syncAutomatedAttendanceJob(db: D1Database, job: AttendanceSyncJob, plan: PlanValidationResult, actor?: string) {
  const key = [job.employeeId, job.period, job.revision] as const;
  // The revision protects the write against any new attendance change. The claim lets a
  // failed or interrupted invocation be retried without overlapping writes for this revision.
  const now = Math.floor(Date.now() / 1000);
  const claim = await db.prepare(`UPDATE automated_attendance_payroll_sync SET attempts = attempts + 1,
    available_at = ? WHERE employee_id = ? AND period = ? AND revision = ?
    AND available_at <= ? RETURNING attempts`).bind(now + 300, ...key, now).first<number>("attempts");
  if (claim === null) return { synced: false, reason: "QUEUED" };
  try {
    const badge = actor ?? job.actorId ??
      await db.prepare("SELECT user_id FROM employees WHERE id = ?").bind(job.employeeId).first<string>("user_id");
    if (!badge) throw new Error("Automated attendance sync actor unavailable");
    const year = Number(job.period.slice(0, 4));
    const month = Number(job.period.slice(5));
    const result = await syncEmployeeMonthlyPayrollAttendance(db, job.employeeId, year, month, badge, false, plan, job.revision);
    if (result.synced || ["PAYROLL_LOCKED", "EXISTING_AGGREGATE", "SETTLED_ELSEWHERE"].includes(result.reason ?? "")) {
      await db.batch([
        ...(result.synced ? [db.prepare(`UPDATE employee_attendance_records AS ear SET checkout_payroll_sync_pending = 0
          WHERE employee_id = ? AND substr(attendance_date, 1, 7) = ? AND checkout_payroll_sync_pending = 1
            AND ${automatedPayrollVersionMatches("ear.employee_id", "substr(ear.attendance_date, 1, 7)")}
            AND NOT EXISTS (SELECT 1 FROM payroll_entries pe WHERE pe.employee_id = ear.employee_id
              AND printf('%04d-%02d', pe.year, pe.month) = substr(ear.attendance_date, 1, 7)
              AND pe.status IN ('APPROVED','PARTIALLY_PAID','PAID'))
            AND COALESCE((SELECT action FROM automated_attendance_period_events e WHERE e.employee_id = ear.employee_id
              AND e.period = substr(ear.attendance_date, 1, 7) ORDER BY id DESC LIMIT 1), 'UNLOCK') <> 'LOCK'`).bind(...key)] : []),
        db.prepare("DELETE FROM automated_attendance_payroll_sync WHERE employee_id = ? AND period = ? AND revision = ?").bind(...key),
      ]);
    }
    return result;
  } catch (error) {
    const delay = Math.min(3600, 60 * 2 ** Math.min(claim - 1, 6));
    await db.prepare(`UPDATE automated_attendance_payroll_sync SET available_at = ?, last_error = 'SYNC_FAILED'
      WHERE employee_id = ? AND period = ? AND revision = ?`).bind(Math.floor(Date.now() / 1000) + delay, ...key).run();
    console.error("Automated attendance payroll sync failed", { employeeId: job.employeeId, period: job.period }, error);
    return { synced: false, reason: "SYNC_FAILED" };
  }
}

export async function refreshAutomatedAttendancePayroll(db: D1Database, employeeId: string, date: string, plan: PlanValidationResult, actor?: string) {
  try {
    const job = await db.prepare(`SELECT ${columns} FROM automated_attendance_payroll_sync WHERE employee_id = ? AND period = ?`)
      .bind(employeeId, date.slice(0, 7)).first<AttendanceSyncJob>();
    return job ? await syncAutomatedAttendanceJob(db, job, plan, actor) : { synced: true };
  } catch (error) {
    console.error("Attendance saved but payroll refresh could not start", { employeeId, date }, error);
    return { synced: false, reason: "QUEUED" };
  }
}

export async function retryAutomatedAttendancePayroll(db: D1Database, plan: PlanValidationResult) {
  const { results } = await db.prepare(`SELECT ${columns} FROM automated_attendance_payroll_sync WHERE available_at <= ?
    ORDER BY available_at, employee_id, period LIMIT 40`).bind(Math.floor(Date.now() / 1000)).all<AttendanceSyncJob>();
  for (const job of results) await syncAutomatedAttendanceJob(db, job, plan);
}

export function automatedPayrollVersionMatches(employeeId: string, period: string) {
  return `EXISTS (SELECT 1 FROM automated_attendance_payroll_sync q WHERE q.employee_id = ${employeeId}
    AND q.period = ${period} AND q.revision = ?)`;
}
