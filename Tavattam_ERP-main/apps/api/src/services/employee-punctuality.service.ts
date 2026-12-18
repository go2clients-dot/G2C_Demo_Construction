import {
  DEFAULT_EMPLOYEE_PUNCTUALITY_RULES,
  employeePunctualityRulesSchema,
  type EmployeePunctualityMetric,
  type EmployeePunctualityReport,
  type EmployeePunctualityRules,
} from "@tavattam/shared";
import { classifyLatePolicyPunch, readEmployeeEarlyDeparturePolicy, readEmployeeLatePolicy } from "./employee-late-policies.service";
import { readAttendanceJson } from "./employee-leave-calendar.service";

export function resolvePunchPunctualityRules(
  legacy: EmployeePunctualityRules | undefined,
  shift: { graceLateMinutes?: number; earlyCheckoutMinutes?: number },
  policies?: { latePolicy?: unknown; earlyDeparturePolicy?: unknown },
) {
  if (!policies?.latePolicy && !policies?.earlyDeparturePolicy) return legacy;
  const fallback = {
    late: { ...DEFAULT_EMPLOYEE_PUNCTUALITY_RULES.late, enabled: true, graceMinutes: shift.graceLateMinutes ?? 15 },
    early: { ...DEFAULT_EMPLOYEE_PUNCTUALITY_RULES.early, enabled: true, graceMinutes: shift.earlyCheckoutMinutes ?? 15 },
  };
  const rules = legacy ?? fallback;
  return {
    late: policies.latePolicy ? { ...rules.late, enabled: true, graceMinutes: 0 } : rules.late,
    early: policies.earlyDeparturePolicy ? { ...rules.early, enabled: true, graceMinutes: 0 } : rules.early,
  };
}

export function parseEmployeePunctualityRules(value: unknown): EmployeePunctualityRules | undefined {
  const result = employeePunctualityRulesSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

export function readEmployeePunctualityRules(json: string | null | undefined): EmployeePunctualityRules | undefined {
  if (!json) return undefined;
  try {
    return parseEmployeePunctualityRules(JSON.parse(json));
  } catch {
    return undefined;
  }
}

interface PunchRow {
  id: string;
  employeeId: string;
  attendanceDate: string;
  rulesJson: string;
  latePolicyJson?: string | null;
  earlyDeparturePolicyJson?: string | null;
  approvedLeave?: string | null;
  excused: number;
  checkInTime: string | null;
  checkOutTime: string | null;
  lateMinutes: number;
  earlyMinutes: number;
}

const ruleTypes = ["late", "early"] as const;

export async function getEmployeePunctualityReports(
  db: D1Database,
  fromDate: string,
  throughDate: string,
  employeeId?: string,
): Promise<Map<string, EmployeePunctualityReport>> {
  const rows = await db.prepare(
    `WITH punches AS (
       SELECT id, employee_id AS employeeId, attendance_date AS attendanceDate,
              CASE WHEN json_valid(shift_snapshot) THEN json_extract(shift_snapshot, '$.punctualityRules') END AS rulesJson,
              CASE WHEN json_valid(shift_snapshot) THEN json_extract(shift_snapshot, '$.latePolicy') END AS latePolicyJson,
              CASE WHEN json_valid(shift_snapshot) THEN json_extract(shift_snapshot, '$.earlyDeparturePolicy') END AS earlyDeparturePolicyJson,
              approved_leave AS approvedLeave,
              CASE WHEN verification_status IN ('ADMIN_OVERRIDE', 'ADMIN_MANUAL', 'ADMIN_RECORDED')
                OR attendance_source = 'LEAVE_APPROVAL'
                OR status IN ('PAID_LEAVE', 'UNPAID_LEAVE', 'ON_LEAVE', 'HOLIDAY', 'WEEKLY_OFF')
                OR (CASE WHEN json_valid(shift_snapshot) THEN json_extract(shift_snapshot, '$.calendarDay.kind') END)
                   IN ('HOLIDAY', 'WEEKLY_OFF')
                THEN 1 ELSE 0 END AS excused,
              check_in_time AS checkInTime,
              CASE WHEN status <> 'UNMARKED' THEN check_out_time END AS checkOutTime,
              CASE WHEN is_late_check_in = 1 THEN late_minutes ELSE 0 END AS lateMinutes,
              CASE WHEN is_early_checkout = 1 THEN early_minutes ELSE 0 END AS earlyMinutes
       FROM employee_attendance_records
       WHERE attendance_date >= ? AND attendance_date < date(?, 'start of month', '+1 month')
         ${employeeId ? "AND employee_id = ?" : ""}
     )
     SELECT * FROM punches WHERE rulesJson IS NOT NULL OR latePolicyJson IS NOT NULL OR earlyDeparturePolicyJson IS NOT NULL
     ORDER BY employeeId, attendanceDate`,
  ).bind(`${fromDate.slice(0, 7)}-01`, throughDate, ...(employeeId ? [employeeId] : [])).all<PunchRow>();

  const reports = new Map<string, EmployeePunctualityReport>();
  type MonthlyMetrics = {
    key: string;
    counts: Record<(typeof ruleTypes)[number], number>;
    policyCounts: Record<(typeof ruleTypes)[number], Map<string, number>>;
    reports: EmployeePunctualityReport[];
  };
  const months = new Map<string, MonthlyMetrics>();

  for (const row of rows.results ?? []) {
    const policy = row.latePolicyJson ? readEmployeeLatePolicy(readAttendanceJson(row.latePolicyJson)) : undefined;
    const earlyPolicy = readEmployeeEarlyDeparturePolicy(readAttendanceJson(row.earlyDeparturePolicyJson), row.checkOutTime);
    const rules = readEmployeePunctualityRules(row.rulesJson) ?? (policy || earlyPolicy ? DEFAULT_EMPLOYEE_PUNCTUALITY_RULES : undefined);
    if (!rules) continue;
    const monthKey = row.attendanceDate.slice(0, 7);
    const key = `${row.employeeId}:${monthKey}`;
    const month: MonthlyMetrics = months.get(key) ?? {
      key: monthKey, counts: { late: 0, early: 0 }, policyCounts: { late: new Map(), early: new Map() }, reports: [],
    };
    months.set(key, month);

    function metric(type: (typeof ruleTypes)[number], rule: EmployeePunctualityRules[typeof type]): EmployeePunctualityMetric {
      const minutes = Number((type === "late" ? row.lateMinutes : row.earlyMinutes) ?? 0);
      let status: EmployeePunctualityMetric["status"];
      if (!rule.enabled) status = "DISABLED";
      else if (row.excused) status = "EXCUSED";
      else if (!(type === "late" ? row.checkInTime : row.checkOutTime)) status = "NOT_RECORDED";
      else if (minutes <= 0) status = "ON_TIME";
      else if (++month.counts[type] <= rule.monthlyLimit) status = "WITHIN_LIMIT";
      else status = rule.action === "FLAG_FOR_REVIEW" ? "REVIEW_REQUIRED" : "LIMIT_EXCEEDED";
      return { minutes, status, monthlyLimit: rule.monthlyLimit, monthlyCount: 0 };
    }

    const report = {} as EmployeePunctualityReport;
    for (const type of ruleTypes) {
      const assigned = type === "late" ? policy : earlyPolicy;
      const hasPolicy = type === "late" ? Boolean(policy) : Boolean(row.earlyDeparturePolicyJson);
      if (!hasPolicy) {
        report[type] = metric(type, rules[type]);
        continue;
      }
      if (!assigned || !row.checkInTime) {
        report[type] = { minutes: 0, status: "NOT_RECORDED", monthlyLimit: 0, monthlyCount: 0 };
        continue;
      }
      const decision = classifyLatePolicyPunch(assigned, row.attendanceDate, Boolean(row.excused || row.approvedLeave), month.policyCounts[type]);
      if (type === "late") report.latePolicy = decision;
      else report.earlyDeparturePolicy = decision;
      const status = decision.status === "UNMATCHED" || decision.status === "NO_DEDUCTION" ? "LIMIT_EXCEEDED" : decision.status;
      report[type] = { minutes: decision.minutes, status, monthlyLimit: assigned.allowedOccurrences, monthlyCount: decision.occurrence };
    }
    reports.set(row.id, report);
    month.reports.push(report);
  }

  for (const month of months.values()) {
    for (const report of month.reports) {
      report.late.monthlyCount = report.latePolicy ? month.policyCounts.late.get(month.key) ?? 0 : month.counts.late;
      report.early.monthlyCount = report.earlyDeparturePolicy ? month.policyCounts.early.get(month.key) ?? 0 : month.counts.early;
    }
  }
  return reports;
}
