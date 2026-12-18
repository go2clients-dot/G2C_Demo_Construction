import { hasAttendancePolicyTransitions } from "./employee-leave-policy-groups.service";
import {
  effectiveWorkingMilliseconds, employeeWorkingHoursSnapshotSchema, getEmployeeShiftWindow, workingHoursExclusions,
} from "@tavattam/shared";

export async function snapshotEmployeeWorkingHours(db: D1Database, employeeId: string, date: string,
  shift: Parameters<typeof getEmployeeShiftWindow>[1]) {
  const ready = await db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'employee_working_hours_policy_assignments'",
  ).first();
  if (!ready) return undefined;
  const migrated = await hasAttendancePolicyTransitions(db);
  const row = await db.prepare(
    `SELECT p.id, p.name, p.conditions FROM employee_working_hours_policy_assignments a
     JOIN employee_working_hours_policies p ON p.id = a.policy_id AND p.is_active = 1 WHERE a.employee_id = ?1
       ${migrated ? `AND a.effective_on = (SELECT MAX(effective_on) FROM employee_working_hours_policy_assignments
         WHERE employee_id = ?1 AND effective_on <= ?2)` : ""}`,
  ).bind(employeeId, ...(migrated ? [date] : [])).first<{ id: string; name: string; conditions: string }>();
  if (!row) return undefined;

  const policy = employeeWorkingHoursSnapshotSchema.parse({ ...JSON.parse(row.conditions), id: row.id, name: row.name, scheduledMinutes: 0 });
  const { startsAt, endsAt } = getEmployeeShiftWindow(date, shift);
  const exclusions = workingHoursExclusions(policy.intervals, startsAt, endsAt);
  return { ...policy, scheduledMinutes: Math.floor(effectiveWorkingMilliseconds(startsAt, endsAt, exclusions) / 60_000) };
}
