import { z } from "zod";
import {
  attendanceFineSchema, approvedAttendanceFineSchema, employeeLatePolicyReviewSchema, employeeOvertimeGroupResultSchema, employeeWorkingHoursSnapshotSchema, getDaysInMonth, matchEmployeeOvertimeCondition, overtimeMultiplierToValue, type PayrollAttendanceBreakdown, type PayrollAttendanceData,
  type PayrollOvertimeAttendance, type PayrollOvertimeDayType, type PayrollSettingsData,
  getStatutoryOvertimeWage, shiftDurationNetMinutes,
} from "@tavattam/shared";
import { readOvertimePolicyResult } from "./employee-overtime-policies.service";
import { readAttendanceJson } from "./employee-leave-calendar.service";

export interface MonthlyPayrollAttendanceRow {
  employee_id: string;
  year: number;
  month: number;
  total_month_days: number;
  present_days?: number;
  paid_leave_days?: number;
  unpaid_leave_days?: number;
  absent_days?: number;
  half_days?: number;
  holiday_days?: number;
  weekly_off_days?: number;
  other_paid_days?: number;
  payable_days?: number;
  overtime_minutes?: number;
  overtime_days?: number;
  attendance_breakdown_json?: string | null;
  notes?: string;
  scheduled_working_days?: number;
  marked_working_days?: number;
  completion_status?: string;
}

export function creditGroupHolidaysToManualAggregate(
  row: MonthlyPayrollAttendanceRow | null | undefined,
  eligibleHolidays: number,
) {
  if (!row || row.attendance_breakdown_json || !eligibleHolidays) return row;
  const recorded = Number(row.holiday_days ?? 0);
  const accounted = recorded + Number(row.present_days ?? 0) + Number(row.paid_leave_days ?? 0) +
    Number(row.unpaid_leave_days ?? 0) + Number(row.half_days ?? 0) + Number(row.other_paid_days ?? 0);
  // An aggregate has no dates. Credit only unaccounted days, and retain explicit totals.
  const added = Math.min(Math.max(0, eligibleHolidays - recorded), Math.max(0, row.total_month_days - accounted));
  return added > 0 ? { ...row, holiday_days: recorded + added, payable_days: Number(row.payable_days ?? 0) + added } : row;
}

const overtimeExcludedStatuses = ["PAID_LEAVE", "UNPAID_LEAVE", "ON_LEAVE", "ON_LEAVE_HALF_DAY", "MISSING_CHECKOUT"];

// Recheck closed sessions in the final approval write as well as in the monthly snapshot.
export function pendingPayrollOvertimeExists(entryAlias: "pe" | "candidate", settings: PayrollSettingsData) {
  const policy = "CASE WHEN json_valid(ear.shift_snapshot) THEN json_extract(ear.shift_snapshot, '$.overtimePolicy.id') END IS NOT NULL";
  const manual = "CASE WHEN json_valid(ear.shift_snapshot) THEN json_extract(ear.shift_snapshot, '$.manualOvertime') END IS NOT NULL";
  return `EXISTS (
    SELECT 1 FROM employee_attendance_records ear WHERE ear.employee_id = ${entryAlias}.employee_id
      AND ear.attendance_date BETWEEN MAX(printf('%04d-%02d-01', ${entryAlias}.year, ${entryAlias}.month),
        (SELECT joining_date FROM employees WHERE id = ${entryAlias}.employee_id))
        AND printf('%04d-%02d-31', ${entryAlias}.year, ${entryAlias}.month)
      AND ((ear.check_in_mode = 'AUTOMATED' AND ear.check_in_time IS NOT NULL AND ear.check_out_time IS NOT NULL) OR ${manual})
      AND (COALESCE(ear.approved_leave, '') = '' OR ${policy})
      AND ((ear.overtime_review_status = 'PENDING' ${settings.overtimePaymentRules?.enabled ? "" : `AND ${policy}`})
        OR (ear.overtime_review_status = 'APPROVED' AND ear.overtime_approved_minutes > 0 AND ${policy}
          AND ${settings.overtimePaymentRules?.statutoryOrdinaryHourlyPaise ? 0 : 1}
          AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value = ear.employee_id)))
      AND (ear.status NOT IN (${overtimeExcludedStatuses.map((status) => `'${status}'`).join(", ")}) OR ${policy})
  )`;
}

export function collectPayrollOvertime(records: {
  check_in_mode?: string | null;
  check_in_time?: string | null;
  check_out_time?: string | null;
  approved_leave?: string | null;
  status: string;
  shift_snapshot?: string | null;
  holiday_work_minutes?: number | null;
  weekly_off_work_minutes?: number | null;
  overtime_multiplier?: string | null;
  overtime_review_status?: string | null;
  overtime_approved_minutes?: number | null;
}[]): PayrollOvertimeAttendance {
  const overtime: Required<PayrollOvertimeAttendance> = {
    approvedMinutes: { WORKDAY: 0, WEEKLY_OFF: 0, HOLIDAY: 0 }, pendingCount: 0, overlappingLegacyDays: 0,
    policyPendingCount: 0, policyApprovedCount: 0, policyOverlappingLegacyDays: 0, policyMinutes: [], scheduledLegacyMinutes: [],
  };
  for (const row of records) {
    const group = readOvertimePolicyResult(row.shift_snapshot);
    const snapshot = readAttendanceJson<{ calendarDay?: { kind?: string }; workingHoursPolicy?: unknown;
      attendanceCalculationBasis?: "SHIFT_DURATION"; startTime?: string; endTime?: string;
      manualSchedule?: { scheduledMinutes: number }; manualOvertime?: number }>(row.shift_snapshot);
    const automated = row.check_in_mode === "AUTOMATED" && row.check_in_time && row.check_out_time;
    if ((!automated && typeof snapshot?.manualOvertime !== "number") ||
        (!group && (row.approved_leave || overtimeExcludedStatuses.includes(row.status))) ||
        !["APPROVED", "REJECTED", "PENDING"].includes(row.overtime_review_status ?? "")) continue;

    // A governed decision owns overtime for this attendance day, including pending and rejected decisions.
    const overlappingDays = overtimeMultiplierToValue(row.overtime_multiplier);
    overtime.overlappingLegacyDays += overlappingDays;
    if (group) overtime.policyOverlappingLegacyDays += overlappingDays;
    if (row.overtime_review_status === "PENDING") {
      overtime.pendingCount++;
      if (group) overtime.policyPendingCount++;
    }
    if (row.overtime_review_status !== "APPROVED") continue;
    const minutes = Math.max(0, Math.floor(row.overtime_approved_minutes ?? 0));
    const shiftMinutes = snapshot?.attendanceCalculationBasis === "SHIFT_DURATION" && snapshot.startTime && snapshot.endTime
      ? shiftDurationNetMinutes({ startTime: snapshot.startTime, endTime: snapshot.endTime, attendanceCalculationBasis: "SHIFT_DURATION" }) : undefined;
    const scheduledMinutes = (employeeWorkingHoursSnapshotSchema.safeParse(snapshot?.workingHoursPolicy).data?.scheduledMinutes ?? shiftMinutes ??
      snapshot?.manualSchedule?.scheduledMinutes) || undefined;
    if (group) {
      if (!group.result && minutes > 0) {
        overtime.pendingCount++;
        overtime.policyPendingCount++;
      }
      if (group.result && minutes > 0) {
        const { configuredMinutes, dayType, payment, hourlyPaise } = group.result;
        const configured = Math.min(minutes, configuredMinutes);
        overtime.policyApprovedCount++;
        if (configured) {
          const originalRate = { payment, hourlyPaise };
          const rate = configured < configuredMinutes && group.conditions
            ? matchEmployeeOvertimeCondition(group.conditions[dayType], configured) ?? { payment: "NONE" as const, hourlyPaise: undefined }
            : originalRate;
          overtime.policyMinutes.push({ dayType, minutes: configured, payment: rate.payment, hourlyPaise: rate.hourlyPaise, scheduledMinutes });
        }
        if (minutes > configured) overtime.policyMinutes.push({ dayType, minutes: minutes - configured, payment: "NONE", scheduledMinutes });
      }
      continue;
    }

    const snapshotKind = snapshot?.calendarDay?.kind;
    let category: PayrollOvertimeDayType = "WORKDAY";
    if (snapshotKind === "HOLIDAY" || snapshotKind === "WEEKLY_OFF") category = snapshotKind;
    else if (snapshotKind !== "WORKDAY") {
      if (row.status === "HOLIDAY" || Number(row.holiday_work_minutes ?? 0) > 0) category = "HOLIDAY";
      else if (row.status === "WEEKLY_OFF" || Number(row.weekly_off_work_minutes ?? 0) > 0) category = "WEEKLY_OFF";
    }
    if (scheduledMinutes && minutes > 0) overtime.scheduledLegacyMinutes.push({ dayType: category, minutes, scheduledMinutes });
    else overtime.approvedMinutes[category] += minutes;
  }
  const { policyPendingCount, policyApprovedCount, policyOverlappingLegacyDays, policyMinutes, scheduledLegacyMinutes, ...legacy } = overtime;
  return { ...legacy,
    ...(policyPendingCount || policyApprovedCount ? { policyPendingCount, policyApprovedCount, policyMinutes } : {}),
    ...(policyOverlappingLegacyDays ? { policyOverlappingLegacyDays } : {}),
    ...(scheduledLegacyMinutes.length ? { scheduledLegacyMinutes } : {}),
  };
}

export function missingStatutoryOvertimeWage(breakdown: PayrollAttendanceBreakdown, settings: PayrollSettingsData, employeeId: string) {
  return getStatutoryOvertimeWage(settings.overtimePaymentRules, employeeId) ? 0 : breakdown.overtime?.policyApprovedCount ?? 0;
}

export function pendingPayrollOvertime(breakdown: PayrollAttendanceBreakdown, settings: PayrollSettingsData, employeeId: string) {
  if (!breakdown.overtime) return 0;
  const { pendingCount, policyPendingCount = 0 } = breakdown.overtime;
  const rules = settings.overtimePaymentRules;
  return (rules?.enabled ? pendingCount : policyPendingCount) +
    missingStatutoryOvertimeWage(breakdown, settings, employeeId);
}

export function isManualPayrollAggregateComplete(attendance: PayrollAttendanceData | null) {
  if (!attendance) return false;
  const accounted = attendance.presentDays + attendance.paidLeaveDays + attendance.unpaidLeaveDays +
    attendance.halfDays + attendance.holidayDays + attendance.otherPaidDays;
  return Math.abs(accounted - (attendance.breakdown?.employmentDays ?? attendance.totalMonthDays)) <= 0.000001;
}

const storedBreakdown = z.object({
  mode: z.enum(["MANUAL", "AUTOMATED"]),
  datedCalendar: z.boolean().optional(),
  unpaidLeaveDays: z.number().nonnegative(),
  absentDays: z.number().nonnegative(),
  insufficientHoursDays: z.number().nonnegative(),
  unresolvedDays: z.number().nonnegative(),
  unpaidHalfDayUnits: z.number().nonnegative(),
  employmentDays: z.number().int().min(0).max(31).optional(),
  latePolicyReviews: z.array(employeeLatePolicyReviewSchema).optional(),
  earlyDeparturePolicyReviews: z.array(employeeLatePolicyReviewSchema).optional(),
  attendanceFineReviews: z.array(attendanceFineSchema.safeExtend({ date: z.iso.date() })).optional(),
  approvedAttendanceFines: z.array(approvedAttendanceFineSchema.extend({ date: z.iso.date() })).optional(),
  overtime: z.object({
    approvedMinutes: z.object({
      WORKDAY: z.number().int().nonnegative(),
      WEEKLY_OFF: z.number().int().nonnegative(),
      HOLIDAY: z.number().int().nonnegative(),
    }),
    pendingCount: z.number().int().nonnegative(),
    overlappingLegacyDays: z.number().nonnegative(),
    policyPendingCount: z.number().int().nonnegative().optional(),
    policyApprovedCount: z.number().int().nonnegative().optional(),
    policyOverlappingLegacyDays: z.number().nonnegative().optional(),
    policyMinutes: z.array(employeeOvertimeGroupResultSchema.pick({ dayType: true, payment: true, hourlyPaise: true })
      .extend({ minutes: z.number().int().positive(), scheduledMinutes: z.number().int().positive().max(1440).optional() })).optional(),
    scheduledLegacyMinutes: z.array(employeeOvertimeGroupResultSchema.pick({ dayType: true })
      .extend({ minutes: z.number().int().positive(), scheduledMinutes: z.number().int().positive().max(1440) })).optional(),
  }).optional(),
});

function readBreakdown(json: string | null | undefined) {
  if (!json) return undefined;
  try {
    const parsed = storedBreakdown.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function resolveMonthlyPayrollAttendance(
  row: MonthlyPayrollAttendanceRow | undefined,
  period: { employeeId: string; year: number; month: number },
  workflow: { automated: boolean; hasDailyRecords: boolean; employmentDays?: number },
) {
  const days = getDaysInMonth(period.year, period.month);
  const saved = readBreakdown(row?.attendance_breakdown_json);
  // Existing aggregate rows carry their own calculation basis even after a mode change.
  const blocked = saved?.mode === "AUTOMATED" || saved?.datedCalendar
    ? saved.unresolvedDays > 0 || row?.completion_status !== "COMPLETE"
    : !row && workflow.automated;
  const useRow = row;
  const breakdown: PayrollAttendanceBreakdown = useRow && saved ? { ...saved,
    ...(workflow.employmentDays !== undefined ? { employmentDays: workflow.employmentDays } : {}),
  } : {
    mode: !useRow && workflow.automated ? "AUTOMATED" : "MANUAL",
    unpaidLeaveDays: useRow ? Math.max(0, Number(row.unpaid_leave_days ?? 0) - Number(row.absent_days ?? 0)) : 0,
    absentDays: useRow ? Number(row.absent_days ?? 0) : 0,
    insufficientHoursDays: 0,
    unresolvedDays: useRow ? Math.max(0, days - Number(row.present_days ?? 0) - Number(row.paid_leave_days ?? 0)
      - Number(row.unpaid_leave_days ?? 0) - Number(row.half_days ?? 0) - Number(row.holiday_days ?? 0)
      - Number(row.other_paid_days ?? 0)) : days,
    unpaidHalfDayUnits: useRow ? Number(row.half_days ?? 0) * 0.5 : 0,
    ...(workflow.employmentDays !== undefined ? { employmentDays: workflow.employmentDays } : {}),
  };

  const attendance: PayrollAttendanceData | null = useRow ? {
    ...period,
    totalMonthDays: Number(row.total_month_days),
    presentDays: Number(row.present_days ?? 0),
    paidLeaveDays: Number(row.paid_leave_days ?? 0),
    unpaidLeaveDays: Number(row.unpaid_leave_days ?? 0),
    halfDays: Number(row.half_days ?? 0),
    holidayDays: Number(row.holiday_days ?? 0),
    weeklyOffDays: Number(row.weekly_off_days ?? 0),
    otherPaidDays: Number(row.other_paid_days ?? 0),
    payableDays: Number(row.payable_days ?? 0),
    overtimeMinutes: Number(row.overtime_minutes ?? 0),
    overtimeDays: Number(row.overtime_days ?? 0),
    breakdown,
    notes: row.notes,
  } : (workflow.hasDailyRecords || workflow.automated) ? {
    ...period,
    totalMonthDays: days,
    presentDays: 0,
    paidLeaveDays: 0,
    unpaidLeaveDays: 0,
    halfDays: 0,
    holidayDays: 0,
    weeklyOffDays: 0,
    otherPaidDays: 0,
    payableDays: 0,
    breakdown,
  } : null;

  return { attendance, breakdown, blocked };
}
