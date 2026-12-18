import { hasAttendancePolicyTransitions } from "./employee-leave-policy-groups.service";
import {
  effectiveWorkingMilliseconds, workingHoursExclusions, type EmployeeWorkingHoursSnapshot, employeeEarlyDeparturePolicySnapshotSchema, employeeLatePolicySchema, employeeLatePolicySnapshotSchema, getEmployeeShiftWindow, matchEmployeeLateCondition, shiftDurationNetMinutes,
  type EmployeeLatePolicyDecision, type EmployeeLatePolicyReview, type EmployeeLatePolicySnapshot,
} from "@tavattam/shared";
import { readAttendanceJson } from "./employee-leave-calendar.service";

export const punctualityPolicyStorage = {
  late: { policies: "employee_late_policies", assignments: "employee_late_policy_assignments", snapshotKey: "latePolicy" },
  early: { policies: "employee_early_departure_policies", assignments: "employee_early_departure_policy_assignments", snapshotKey: "earlyDeparturePolicy" },
} as const;
export type PunctualityPolicyKind = keyof typeof punctualityPolicyStorage;

export async function hasPunctualityPolicyGroups(db: D1Database, kind: PunctualityPolicyKind) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .bind(punctualityPolicyStorage[kind].policies).first());
}

async function loadAssignedPolicy(db: D1Database, employeeId: string, kind: PunctualityPolicyKind, date: string) {
  const { policies, assignments } = punctualityPolicyStorage[kind];
  let row: { id: string; name: string; allowedOccurrences: number; conditions: string } | null;
  try {
    const migrated = await hasAttendancePolicyTransitions(db);
    row = await db.prepare(`SELECT p.id, p.name, p.allowed_occurrences AS allowedOccurrences, p.conditions
      FROM ${assignments} a JOIN ${policies} p ON p.id = a.policy_id
      WHERE a.employee_id = ?1 AND p.is_active = 1 ${migrated ? `AND a.effective_on =
        (SELECT MAX(effective_on) FROM ${assignments} WHERE employee_id = ?1 AND effective_on <= ?2)` : ""}`)
      .bind(employeeId, ...(migrated ? [date] : [])).first();
  } catch (err) {
    if (err instanceof Error && [policies, assignments].some((table) => err.message.includes(`no such table: ${table}`))) return undefined;
    throw err;
  }
  if (!row) return undefined;
  const result = employeeLatePolicySchema.safeParse({ ...row, conditions: readAttendanceJson(row.conditions) });
  return result.success ? { ...result.data, id: row.id } : undefined;
}

export async function snapshotEmployeePunctualityPolicies(
  db: D1Database, employeeId: string, date: string, checkInTime: number,
  shift: Parameters<typeof shiftDurationNetMinutes>[0] & { isOvernight?: boolean; breakDurationMinutes?: number },
  workingHours?: EmployeeWorkingHoursSnapshot,
) {
  const [late, early] = await Promise.all([loadAssignedPolicy(db, employeeId, "late", date), loadAssignedPolicy(db, employeeId, "early", date)]);
  const window = getEmployeeShiftWindow(date, shift);
  const scheduledExclusions = workingHours && workingHoursExclusions(workingHours.intervals, window.startsAt, window.endsAt);
  const scheduledMinutes = shiftDurationNetMinutes(shift, workingHours) ??
    Math.floor((window.endsAt - window.startsAt) / 60000) - (shift.breakDurationMinutes ?? 0);
  const minutesLate = Math.max(0, Math.floor((workingHours
    ? effectiveWorkingMilliseconds(window.startsAt, Math.min(checkInTime, window.endsAt), scheduledExclusions)
    : checkInTime - window.startsAt) / 60000));
  return {
    latePolicy: late && employeeLatePolicySnapshotSchema.safeParse({ ...late, minutesLate, scheduledMinutes }).data,
    earlyDeparturePolicy: early && employeeEarlyDeparturePolicySnapshotSchema.safeParse({
      ...early, shiftEndsAt: window.endsAt, scheduledMinutes,
      ...(workingHours && { shiftStartsAt: window.startsAt, scheduledExclusions }),
    }).data,
  };
}

export function readEmployeeLatePolicy(value: unknown) {
  return employeeLatePolicySnapshotSchema.safeParse(value).data;
}

export function readEmployeeEarlyDeparturePolicy(value: unknown, checkOutTime: string | null | undefined) {
  if (!checkOutTime) return undefined;
  const policy = employeeEarlyDeparturePolicySnapshotSchema.safeParse(value).data;
  const checkout = Date.parse(checkOutTime);
  if (!policy || !Number.isFinite(checkout)) return undefined;
  const minutes = Math.min(1440, Math.max(0, Math.floor((policy.shiftStartsAt === undefined
    ? policy.shiftEndsAt - checkout
    : effectiveWorkingMilliseconds(Math.max(checkout, policy.shiftStartsAt), policy.shiftEndsAt, policy.scheduledExclusions)) / 60000)));
  return { ...policy, minutesLate: minutes };
}

export function classifyLatePolicyPunch(
  policy: EmployeeLatePolicySnapshot, date: string, excused: boolean, counts: Map<string, number>,
): EmployeeLatePolicyDecision {
  const month = date.slice(0, 7);
  let occurrence = counts.get(month) ?? 0;
  let status: EmployeeLatePolicyDecision["status"] = excused ? "EXCUSED" : "ON_TIME";
  let condition: EmployeeLatePolicyDecision["condition"];
  if (!excused && policy.minutesLate > 0) {
    counts.set(month, ++occurrence);
    if (occurrence <= policy.allowedOccurrences) {
      status = "WITHIN_LIMIT";
    } else {
      condition = matchEmployeeLateCondition(policy.conditions, policy.minutesLate);
      status = !condition ? "UNMATCHED" : condition.deduction === "NONE" ? "NO_DEDUCTION" : "REVIEW_REQUIRED";
    }
  }
  return { status, occurrence, condition, policyName: policy.name, minutes: policy.minutesLate };
}

type PayrollPunch = {
  attendance_date: string;
  shift_snapshot?: string | null;
  check_in_time?: string | null;
  check_out_time?: string | null;
  status: string;
  verification_status?: string | null;
  approved_leave?: string | null;
  attendance_source?: string | null;
};

export function collectPunctualityPolicyReviews(records: PayrollPunch[]) {
  const counts = { late: new Map<string, number>(), early: new Map<string, number>() };
  const seen = new Set<string>();
  const reviews = { late: [] as EmployeeLatePolicyReview[], early: [] as EmployeeLatePolicyReview[] };
  for (const row of [...records].sort((a, b) => a.attendance_date.localeCompare(b.attendance_date))) {
    const snapshot = readAttendanceJson<{ latePolicy?: unknown; earlyDeparturePolicy?: unknown; calendarDay?: { kind?: string } }>(row.shift_snapshot);
    if ((!snapshot?.latePolicy && !snapshot?.earlyDeparturePolicy) || !row.check_in_time || seen.has(row.attendance_date)) continue;
    seen.add(row.attendance_date);
    const excused = Boolean(row.approved_leave) || row.attendance_source === "LEAVE_APPROVAL"
      || ["ADMIN_OVERRIDE", "ADMIN_MANUAL", "ADMIN_RECORDED"].includes(row.verification_status ?? "")
      || ["PAID_LEAVE", "UNPAID_LEAVE", "ON_LEAVE", "HOLIDAY", "WEEKLY_OFF"].includes(row.status)
      || ["HOLIDAY", "WEEKLY_OFF"].includes(snapshot.calendarDay?.kind ?? "");
    const policies = {
      late: readEmployeeLatePolicy(snapshot.latePolicy),
      early: row.status !== "UNMARKED" ? readEmployeeEarlyDeparturePolicy(snapshot.earlyDeparturePolicy, row.check_out_time) : undefined,
    };
    for (const kind of ["late", "early"] as const) {
      const policy = policies[kind];
      if (!policy) continue;
      const decision = classifyLatePolicyPunch(policy, row.attendance_date, excused, counts[kind]);
      // Attendance already adjusts pay for partial and absent days.
      if (decision.status === "REVIEW_REQUIRED" && decision.condition && row.status === "FULL_DAY" && row.check_out_time) {
        reviews[kind].push({ date: row.attendance_date, policyName: policy.name, minutes: decision.minutes,
          scheduledMinutes: policy.scheduledMinutes, condition: decision.condition });
      }
    }
  }
  return reviews;
}
