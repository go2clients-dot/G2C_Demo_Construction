import { hasAttendancePolicyTransitions } from "./employee-leave-policy-groups.service";
import {
  calculateEmployeeOvertime, employeeOvertimeGroupResultSchema, employeeOvertimeGroupSnapshotSchema,
  matchEmployeeOvertimeCondition, type EmployeeWorkingHoursSnapshot, type WorkingTimeRange, type EmployeeOvertimeResult, type PayrollOvertimeDayType,
} from "@tavattam/shared";
import { readAttendanceJson } from "./employee-leave-calendar.service";
import type { z } from "zod";

export async function readAssignedOvertimePolicy(db: D1Database, employeeId: string, date: string) {
  const ready = await db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'employee_overtime_policy_assignments'").first();
  if (!ready) return undefined;
  const migrated = await hasAttendancePolicyTransitions(db);
  const row = await db.prepare(
    `SELECT p.id, p.name, p.conditions FROM employee_overtime_policy_assignments a
     JOIN employee_overtime_policies p ON p.id = a.policy_id AND p.is_active = 1 WHERE a.employee_id = ?1
       ${migrated ? `AND a.effective_on = (SELECT MAX(effective_on) FROM employee_overtime_policy_assignments
         WHERE employee_id = ?1 AND effective_on <= ?2)` : ""}`,
  ).bind(employeeId, ...(migrated ? [date] : [])).first<{ id: string; name: string; conditions: string }>();
  if (row) return employeeOvertimeGroupSnapshotSchema.parse({ ...JSON.parse(row.conditions), id: row.id, name: row.name });
}

export async function calculateAssignedOvertime(db: D1Database, input: {
  employeeId: string;
  date: string;
  checkIn: string;
  checkOut: string;
  netMinutes: number;
  shift: Parameters<typeof calculateEmployeeOvertime>[0]["shift"];
  dayType: PayrollOvertimeDayType;
  requiresEntitlementReview: boolean;
  workingHours?: EmployeeWorkingHoursSnapshot;
  workedExcluded?: WorkingTimeRange[];
  policy: z.infer<typeof employeeOvertimeGroupSnapshotSchema>;
  additionalMinutes?: number;
  sessionWorkflow?: boolean;
}): Promise<EmployeeOvertimeResult & { policyResult: z.infer<typeof employeeOvertimeGroupResultSchema> }> {
  const { date, dayType, shift, netMinutes, policy } = input;
  const countOvertime = (includeEarlyArrival: boolean) => calculateEmployeeOvertime({
    attendanceDate: date, checkInTime: input.checkIn, checkOutTime: input.checkOut,
    workingHours: input.workingHours, workedExcluded: input.workedExcluded,
    totalWorkingMinutes: netMinutes, shift, isNonWorkingDay: dayType !== "WORKDAY",
    rules: {
      enabled: true, method: "SHIFT_END", employeeEligible: true, minimumMinutes: 0,
      payableLimitMinutes: null, includeEarlyArrival, requiresApproval: false,
    },
  }).actualMinutes;
  const outsideShift = countOvertime(true);
  const additionalMinutes = input.additionalMinutes ?? 0;
  const configuredMinutes = (policy.includeEarlyArrival || dayType !== "WORKDAY" ? outsideShift : countOvertime(false)) + additionalMinutes;

  const totalMinutes = netMinutes + additionalMinutes;
  const weeklyExcess = dayType === "WORKDAY" ? await weeklyOvertimeReviewMinutes(db, input.employeeId, date, totalMinutes) : 0;
  const reviewMinutes = dayType === "WORKDAY"
    ? Math.max((input.sessionWorkflow ? configuredMinutes : outsideShift + additionalMinutes), totalMinutes - 8 * 60, weeklyExcess,
      input.workedExcluded?.length && input.workingHours ? netMinutes - input.workingHours.scheduledMinutes : 0)
    : totalMinutes;
  return evaluateOvertimeDuration(input.sessionWorkflow ? { ...policy, requiresApproval: false } : policy, dayType, configuredMinutes, reviewMinutes,
    input.requiresEntitlementReview || input.workingHours?.scheduledMinutes === 0);
}

// A rolling workweek estimate is review evidence and does not establish entitlement.
export async function weeklyOvertimeReviewMinutes(db: D1Database, employeeId: string, date: string, netMinutes: number) {
  if (!netMinutes) return 0;
  const prior = await db.prepare(
    `SELECT COALESCE(SUM(total_working_minutes + COALESCE(CASE WHEN json_valid(shift_snapshot)
      THEN CAST(json_extract(shift_snapshot, '$.additionalOvertimeMinutes') AS INTEGER) END, 0)), 0) AS minutes FROM employee_attendance_records
     WHERE employee_id = ? AND attendance_date >= date(?, '-6 days') AND attendance_date < ?
       AND ((check_in_time IS NOT NULL AND check_out_time IS NOT NULL)
         OR CASE WHEN json_valid(shift_snapshot) THEN json_extract(shift_snapshot, '$.manualOvertime') END IS NOT NULL)`,
  ).bind(employeeId, date, date).first<{ minutes: number }>();
  return Math.min(netMinutes, Math.max(0, (prior?.minutes ?? 0) + netMinutes - 48 * 60));
}

export function evaluateOvertimeDuration(
  policy: Pick<z.infer<typeof employeeOvertimeGroupSnapshotSchema>, "conditions" | "requiresApproval">,
  dayType: PayrollOvertimeDayType, configuredMinutes: number, reviewMinutes: number, requiresEntitlementReview: boolean,
): EmployeeOvertimeResult & { policyResult: z.infer<typeof employeeOvertimeGroupResultSchema> } {
  const match = matchEmployeeOvertimeCondition(policy.conditions[dayType], configuredMinutes);
  const statutoryReview = reviewMinutes > configuredMinutes || requiresEntitlementReview ||
    (reviewMinutes > 0 && (!match || match.payment === "NONE"));
  const needsApproval = reviewMinutes > 0 && (policy.requiresApproval || statutoryReview);
  return {
    actualMinutes: reviewMinutes,
    eligibleMinutes: reviewMinutes,
    approvedMinutes: needsApproval ? 0 : reviewMinutes,
    status: reviewMinutes === 0 ? null : needsApproval ? "PENDING" : "APPROVED",
    policyResult: {
      dayType, configuredMinutes, payment: match?.payment ?? "NONE", hourlyPaise: match?.hourlyPaise, statutoryReview,
    },
  };
}

export function readOvertimePolicyResult(snapshot: string | null | undefined) {
  const data = readAttendanceJson<{ overtimePolicy?: { id?: string; conditions?: unknown }; overtimePolicyResult?: unknown }>(snapshot);
  return data?.overtimePolicy?.id
    ? { result: employeeOvertimeGroupResultSchema.safeParse(data.overtimePolicyResult).data,
      conditions: employeeOvertimeGroupSnapshotSchema.shape.conditions.safeParse(data.overtimePolicy.conditions).data }
    : undefined;
}
