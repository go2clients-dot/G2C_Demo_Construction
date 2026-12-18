import {
  employeeLeavePolicyConfigSchema,
  getEmployeeShiftWindow,
  shiftDurationNetMinutes,
  type EmployeeApprovedLeave,
  type EmployeeCalendarDay,
  effectiveWorkingMilliseconds, workingHoursExclusions, workingHoursMidpoint, type EmployeeWorkingHoursSnapshot, type WorkingTimeRange,
  type EmployeeLeavePolicyConfig,
} from "@tavattam/shared";

export function readAttendanceJson<T>(value: string | null | undefined): T | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value) ?? undefined;
  } catch {
    return undefined;
  }
}

export const defaultLeavePolicy: EmployeeLeavePolicyConfig = {
  accrual: "ANNUAL", eligibility: "ALL_EMPLOYEES", employeeIds: [],
};

export function readLeavePolicy(value?: string | null): EmployeeLeavePolicyConfig {
  return employeeLeavePolicyConfigSchema.safeParse(readAttendanceJson(value)).data ?? defaultLeavePolicy;
}

export function isEligibleForLeave(policy: EmployeeLeavePolicyConfig, employeeId: string) {
  return policy.eligibility === "ALL_EMPLOYEES" || policy.employeeIds.includes(employeeId);
}

export interface LeavePolicySnapshot {
  name: string;
  isPaid: boolean;
  annualAllowance: number;
  accrual: EmployeeLeavePolicyConfig["accrual"];
  eligibility: EmployeeLeavePolicyConfig["eligibility"];
  allowCarryForward: boolean;
  maxCarryForwardDays: number;
  dates: string[];
  groupId?: string;
  carryOnly?: boolean;
  manualAttendance?: boolean;
}

interface ShiftSchedule {
  startTime: string;
  endTime: string;
  isOvernight?: boolean;
  workingDays?: string[];
  minHoursHalfDay?: number;
  attendanceCalculationBasis?: "SHIFT_DURATION";
}

const weekdays = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const dayMilliseconds = 86400000;

export function leaveDateRange(start: string, end: string): string[] {
  const dates: string[] = [];
  for (let day = Date.parse(start); day <= Date.parse(end); day += dayMilliseconds) {
    dates.push(new Date(day).toISOString().slice(0, 10));
  }
  return dates;
}

export function classifyEmployeeDay(date: string, shift: Pick<ShiftSchedule, "workingDays">, holidayName?: string): EmployeeCalendarDay {
  if (holidayName) return { kind: "HOLIDAY", name: holidayName };
  const weekday = weekdays[new Date(date).getUTCDay()];
  return weekday && shift.workingDays?.length && !shift.workingDays.includes(weekday)
    ? { kind: "WEEKLY_OFF" }
    : { kind: "WORKDAY" };
}

export function countEmployeeNonworkingDays(
  dates: string[],
  records: { date: string; status: string; snapshot?: string | null }[],
  workingDaysForDate?: (date: string) => string[] | undefined,
  holidays?: Map<string, string>,
  frozenCalendar: Record<string, EmployeeCalendarDay["kind"]> = {},
) {
  const byDate = new Map(records.map((record) => [record.date, record]));
  let holidayDays = 0;
  let weeklyOffDays = 0;
  for (const date of dates) {
    const record = byDate.get(date);
    // Explicit attendance and leave decisions take precedence. An open punch may already
    // have a nonworking-day snapshot while its persisted status is still ON_WORKING.
    const kind = record
      ? record.status === "ON_WORKING"
        ? readAttendanceJson<{ calendarDay?: EmployeeCalendarDay }>(record.snapshot)?.calendarDay?.kind
        : record.status
      : frozenCalendar[date] ?? (holidays && classifyEmployeeDay(date, { workingDays: workingDaysForDate?.(date) }, holidays.get(date)).kind);
    if (kind === "HOLIDAY") holidayDays++;
    if (kind === "WEEKLY_OFF") weeklyOffDays++;
  }
  return { holidayDays, weeklyOffDays };
}

export function approvedLeaveStatus(
  leave: EmployeeApprovedLeave,
  date: string,
  shift?: ShiftSchedule,
  checkIn?: string | null,
  checkOut?: string | null,
  netMinutes = 0,
  workingHours?: EmployeeWorkingHoursSnapshot,
  workedExcluded?: WorkingTimeRange[],
): string {
  if (leave.units === 0.5 && leave.session && shift && checkIn && checkOut) {
    const { startsAt, endsAt } = getEmployeeShiftWindow(date, shift);
    const exclusions = workingHours ? workingHoursExclusions(workingHours.intervals, startsAt, endsAt) : [];
    const midpoint = workingHours ? workingHoursMidpoint(startsAt, endsAt, exclusions) : startsAt + (endsAt - startsAt) / 2;
    const [workStart, workEnd] = leave.session === "FIRST_HALF" ? [midpoint, endsAt] : [startsAt, midpoint];
    const overlapMilliseconds = effectiveWorkingMilliseconds(
      Math.max(workStart, Date.parse(checkIn)), Math.min(workEnd, Date.parse(checkOut)), exclusions, workedExcluded,
    );
    const scheduledMinutes = shiftDurationNetMinutes(shift, workingHours) ?? 0;
    const legacyThreshold = Math.round((shift.minHoursHalfDay ?? 4) * 60);
    const legacyRequired = workingHours ? Math.max(1, Math.min(legacyThreshold, Math.floor(scheduledMinutes / 2))) : legacyThreshold;
    const workedRemainingHalf = shift.attendanceCalculationBasis === "SHIFT_DURATION"
      ? scheduledMinutes > 0 && overlapMilliseconds >= scheduledMinutes * 30_000 && netMinutes >= Math.floor(scheduledMinutes / 2)
      : Math.min(netMinutes, Math.floor(overlapMilliseconds / 60_000)) >= legacyRequired;
    if (workedRemainingHalf) {
      return leave.session === "FIRST_HALF" ? "HALF_DAY_SECOND_HALF" : "HALF_DAY_FIRST_HALF";
    }
  }
  return leave.isPaid ? "PAID_LEAVE" : "UNPAID_LEAVE";
}

export function splitApprovedHalfDay(rawLeave: string | null | undefined, status: string, verification?: string | null) {
  const leave = readAttendanceJson<EmployeeApprovedLeave>(rawLeave);
  if (leave?.units !== 0.5 || verification === "ADMIN_OVERRIDE" ||
      !["ON_WORKING", "PAID_LEAVE", "UNPAID_LEAVE", "HALF_DAY_FIRST_HALF", "HALF_DAY_SECOND_HALF"].includes(status)) return undefined;
  return {
    paid: leave.isPaid ? 0.5 : 0,
    unpaid: leave.isPaid ? 0 : 0.5,
    worked: Number(["HALF_DAY_FIRST_HALF", "HALF_DAY_SECOND_HALF"].includes(status)),
  };
}

export async function getEmployeeLeaveAllowance(
  db: D1Database,
  employeeId: string,
  leaveTypeId: string,
  asOf: string,
  policy: Pick<LeavePolicySnapshot, "annualAllowance" | "accrual" | "allowCarryForward" | "maxCarryForwardDays">,
) {
  const year = Number(asOf.slice(0, 4));
  const month = Number(asOf.slice(5, 7));
  const rows = await db.prepare(
    "SELECT year, allocated_days, used_days FROM employee_leave_balances WHERE employee_id = ? AND leave_type_id = ? AND year IN (?, ?)",
  ).bind(employeeId, leaveTypeId, year, year - 1).all<{ year: number; allocated_days: number; used_days: number }>();
  const prior = rows.results?.find((row) => row.year === year - 1);
  const carry = policy.allowCarryForward && prior
    ? Math.min(policy.maxCarryForwardDays, Math.max(0, prior.allocated_days - prior.used_days))
    : 0;
  const used = rows.results?.find((row) => row.year === year)?.used_days ?? 0;
  const accrued = policy.accrual === "MONTHLY" ? Math.floor(policy.annualAllowance * month * 100 / 12) / 100 : policy.annualAllowance;
  return { allocatedDays: policy.annualAllowance + carry, accruedDays: accrued + carry, usedDays: used, carriedDays: carry };
}

type HolidayRow = { id: string; date: string; name: string; isOptional: number };
type GroupVersion = { groupId: string; isDefault: number; date: string };
type HolidayAssignment = { employeeId: string; effectiveOn: string; groupId: string | null };

// Resolve eligibility on the holiday date using the saved group and assignment versions.
export async function readEmployeeHolidayCalendar(db: D1Database, start: string, end: string, employeeId?: string) {
  const rows = await db.prepare(`SELECT *, holiday_date AS date, is_optional AS isOptional
    FROM holiday_calendar WHERE holiday_date BETWEEN ? AND ? ORDER BY holiday_date`)
    .bind(start, end).all<HolidayRow & { group_effective_on?: string | null }>();
  const holidays = rows.results ?? [];
  const legacy = new Map<string, string>();
  const managed = holidays.filter((holiday) => {
    if (holiday.group_effective_on && holiday.group_effective_on <= holiday.date) return true;
    if (!holiday.isOptional) legacy.set(holiday.date, holiday.name);
    return false;
  });
  const groupsByDate = new Map<string, { groups: Set<string>; hasDefault: boolean }>();
  const assignmentsByEmployee = new Map<string, HolidayAssignment[]>();
  if (managed.length) {
    const [versions, assignments] = await Promise.all([
      db.prepare(`SELECT v.group_id AS groupId, v.is_default AS isDefault, h.holiday_date AS date
        FROM holiday_calendar h JOIN employee_holiday_group_versions v
          ON v.effective_on = (SELECT MAX(other.effective_on) FROM employee_holiday_group_versions other
                                WHERE other.group_id = v.group_id AND other.effective_on <= h.holiday_date)
        WHERE h.holiday_date BETWEEN ? AND ? AND h.group_effective_on <= h.holiday_date AND v.is_active = 1
          AND h.id IN (SELECT value FROM json_each(v.holiday_ids))`)
        .bind(start, end).all<GroupVersion>(),
      db.prepare(`SELECT a.employee_id AS employeeId, a.effective_on AS effectiveOn, a.group_id AS groupId
        FROM employee_holiday_group_assignments a WHERE a.effective_on <= ?1
          AND (?3 IS NULL OR a.employee_id = ?3)
          AND (a.effective_on >= ?2 OR a.effective_on = (SELECT MAX(previous.effective_on)
            FROM employee_holiday_group_assignments previous WHERE previous.employee_id = a.employee_id AND previous.effective_on < ?2))
        ORDER BY a.effective_on DESC`).bind(end, start, employeeId ?? null).all<HolidayAssignment>(),
    ]);
    for (const row of versions.results ?? []) {
      const eligibility = groupsByDate.get(row.date) ?? { groups: new Set<string>(), hasDefault: false };
      eligibility.groups.add(row.groupId);
      eligibility.hasDefault ||= Boolean(row.isDefault);
      groupsByDate.set(row.date, eligibility);
    }
    for (const row of assignments.results ?? []) {
      const timeline = assignmentsByEmployee.get(row.employeeId) ?? [];
      timeline.push(row);
      assignmentsByEmployee.set(row.employeeId, timeline);
    }
  }
  return {
    hasGroupHolidays: managed.length > 0,
    forEmployee(id: string, includeLegacy = true) {
      if (!managed.length) return includeLegacy ? legacy : new Map<string, string>();
      const eligible = new Map(includeLegacy ? legacy : undefined);
      const timeline = assignmentsByEmployee.get(id);
      for (const holiday of managed) {
        const group = timeline?.find((assignment) => assignment.effectiveOn <= holiday.date)?.groupId;
        const rules = groupsByDate.get(holiday.date);
        if (group ? rules?.groups.has(group) : rules?.hasDefault) eligible.set(holiday.date, holiday.name);
      }
      return eligible;
    },
  };
}
