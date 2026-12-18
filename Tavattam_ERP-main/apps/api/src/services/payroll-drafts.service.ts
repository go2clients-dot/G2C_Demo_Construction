import { calculateEmployeeSalary, getDaysInMonth, getKolkataTodayIso, type CalculationResult } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { readEmployeeMonthlyPayrollAttendance } from "../routes/employee-attendance";
import { isManualPayrollAggregateComplete, pendingPayrollOvertime, resolveMonthlyPayrollAttendance } from "./payroll-attendance.service";
import {
  getPeriodPayrollSettings, payrollMonth, payrollSettingsSnapshot, periodSalary, salaryConfigFromRow, salarySelection,
} from "./payroll-configuration.service";
import { readPayrollEmployeeSnapshot } from "./payroll-reporting.service";
import { refreshPayrollRun } from "./payroll-payments.service";
import { automatedPayrollVersionMatches } from "./automated-attendance-sync.service";
import type { PlanValidationResult } from "./plan-validator.service";

type Settings = Awaited<ReturnType<typeof getPeriodPayrollSettings>>;
type Period = { year: number; month: number };
type SalaryRow = Parameters<typeof salaryConfigFromRow>[1] & {
  employeeId: string;
  fullName: string;
  isActive: number;
  employmentStatus: string;
  entryId: string | null;
  entryStatus: string | null;
  entrySnapshot: string | null;
};

type ReadinessReason = { code: string; message: string; count?: number };
const lockedStatuses = new Set(["APPROVED", "PARTIALLY_PAID", "PAID"]);

export async function loadPayrollDraftReadiness(
  db: D1Database, period: Period, settings: Settings, plan: PlanValidationResult, employeeIds?: string[],
) {
  if (employeeIds?.length === 0) return [];
  const monthStart = payrollMonth(period.year, period.month);
  const days = getDaysInMonth(period.year, period.month);
  const monthEnd = `${monthStart.slice(0, 8)}${days}`;
  const [candidates, pending] = await Promise.all([
    db.prepare(`${periodSalary} SELECT e.id AS employeeId, u.display_name AS fullName,
      e.joining_date AS joiningDate, e.employment_status AS employmentStatus,
      e.salary_paise AS employeeSalaryPaise, u.is_active AS isActive,
      pe.id AS entryId, pe.status AS entryStatus, pe.calculation_snapshot_json AS entrySnapshot,
      ${salarySelection}
      FROM employees e JOIN users u ON u.id = e.user_id
      LEFT JOIN period_salary c ON c.employee_id = e.id
      LEFT JOIN payroll_entries pe ON pe.employee_id = e.id AND pe.year = ? AND pe.month = ?
      WHERE ${employeeIds ? "e.id IN (SELECT value FROM json_each(?))" : "(u.is_active = 1 OR pe.id IS NOT NULL)"}
      ORDER BY u.display_name, e.id`)
      .bind(monthStart, monthStart, period.year, period.month, ...(employeeIds ? [JSON.stringify(employeeIds)] : []))
      .all<SalaryRow>(),
    db.prepare(`SELECT lr.employee_id AS employeeId, COUNT(*) AS count FROM leave_requests lr
      JOIN employees e ON e.id = lr.employee_id
      WHERE lr.status = 'PENDING' AND lr.start_date <= ? AND lr.end_date >= MAX(?, e.joining_date)
      GROUP BY lr.employee_id`)
      .bind(monthEnd, monthStart).all<{ employeeId: string; count: number }>(),
  ]);
  const pendingLeave = new Map((pending.results ?? []).map(({ employeeId, count }) => [employeeId, count]));
  const results = [];
  for (const row of candidates.results ?? []) {
    const reasons: ReadinessReason[] = [];
    const config = salaryConfigFromRow(row.employeeId, row);
    const locked = lockedStatuses.has(row.entryStatus ?? "");
    let attendance: ReturnType<typeof resolveMonthlyPayrollAttendance>["attendance"] = null;
    if (locked) {
      reasons.push({ code: "PAYROLL_LOCKED", message: "Payroll is finalized for this employee" });
    } else {
      if (monthStart > payrollMonth()) reasons.push({ code: "FUTURE_PERIOD", message: "This payroll month has not started" });
      if (!row.isActive || row.employmentStatus !== "ACTIVE" || (row.joiningDate && row.joiningDate > monthEnd)) {
        reasons.push({ code: "EMPLOYEE_INELIGIBLE", message: "Employee is inactive or has not joined in this period" });
      }
      if (config.payrollStatus !== "ACTIVE") reasons.push({ code: "PAYROLL_INACTIVE", message: "Employee payroll is inactive" });
      if (config.monthlyGrossPaise <= 0 || (config.versionId &&
          config.basicSalaryPaise + config.daPaise + config.hraPaise + config.otherAllowancesPaise !== config.monthlyGrossPaise)) {
        reasons.push({ code: "SALARY_CONFIGURATION_REQUIRED", message: "Set a valid monthly gross and salary breakdown for this period" });
      }

      const source = await readEmployeeMonthlyPayrollAttendance(db, row.employeeId, period.year, period.month, plan, true);
      const useDaily = !source.manualAggregateOverlap && (source.hasDailyRecords || source.automatedCalendar);
      const input = useDaily ? source.attendance : source.existingAtt ?? undefined;
      const monthly = resolveMonthlyPayrollAttendance(input, { ...period, employeeId: row.employeeId }, {
        automated: source.automatedCalendar,
        hasDailyRecords: source.hasDailyRecords,
        employmentDays: source.employmentDays,
      });
      attendance = monthly.attendance;
      if (source.manualAggregateOverlap) {
        reasons.push({ code: "ATTENDANCE_INCOMPLETE", message: "Resolve the overlap between saved attendance totals and daily records" });
      } else if (!attendance || monthly.blocked || (useDaily
        ? input?.completion_status !== "COMPLETE"
        : !isManualPayrollAggregateComplete(attendance))) {
        reasons.push({ code: "ATTENDANCE_INCOMPLETE", message: "Complete the attendance for this payroll month" });
      }
      if (source.unresolvedPunches) {
        reasons.push({ code: "UNRESOLVED_PUNCHES", message: "Resolve open or missed checkouts", count: source.unresolvedPunches });
      }
      const leaves = pendingLeave.get(row.employeeId) ?? 0;
      if (leaves) reasons.push({ code: "LEAVE_DECISIONS_PENDING", message: "Review leave requests affecting this month", count: leaves });
      const fineIssue = approvedAttendanceFineIssue(monthly.attendance, calculateEmployeeSalary(config, monthly.attendance, settings, period.year, period.month));
      if (fineIssue) reasons.push({ code: "ATTENDANCE_FINE_REVIEW_REQUIRED", message: fineIssue });
      const overtime = pendingPayrollOvertime(monthly.breakdown, settings, row.employeeId);
      if (overtime) reasons.push({ code: "OVERTIME_APPROVAL_PENDING", message: "Resolve overtime reviews and confirm the statutory wage basis", count: overtime });
    }

    const inputs = { configSnapshot: config, attendanceSnapshot: attendance, settingsSnapshot: payrollSettingsSnapshot(settings, row.employeeId) };
    results.push({ ...row, reasons, inputs, ready: reasons.length === 0 });
  }
  return results;
}

type DraftReadiness = Awaited<ReturnType<typeof loadPayrollDraftReadiness>>[number];

export function draftInputsMatch(candidate: DraftReadiness): boolean {
  if (!candidate.entrySnapshot) return false;
  try {
    const saved = JSON.parse(candidate.entrySnapshot);
    return JSON.stringify(saved.configSnapshot) === JSON.stringify(candidate.inputs.configSnapshot) &&
      JSON.stringify(saved.attendanceSnapshot) === JSON.stringify(candidate.inputs.attendanceSnapshot) &&
      JSON.stringify(saved.settingsSnapshot) === JSON.stringify(candidate.inputs.settingsSnapshot);
  } catch {
    return false;
  }
}

export function unresolvedDraftInputsExist(alias: "pe" | "candidate") {
  const firstDay = `printf('%04d-%02d-01', ${alias}.year, ${alias}.month)`;
  const lastDay = `date(${firstDay}, '+1 month', '-1 day')`;
  const employedFrom = `MAX(${firstDay}, (SELECT joining_date FROM employees WHERE id = ${alias}.employee_id))`;
  return `(EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.employee_id = ${alias}.employee_id
      AND lr.status = 'PENDING' AND lr.start_date <= ${lastDay} AND lr.end_date >= ${employedFrom})
    OR EXISTS (SELECT 1 FROM employee_attendance_records ear WHERE ear.employee_id = ${alias}.employee_id
      AND ear.attendance_date BETWEEN ${employedFrom} AND ${lastDay}
      AND (ear.status = 'MISSING_CHECKOUT' OR
        (ear.check_in_time IS NOT NULL AND ear.check_out_time IS NULL AND ear.checkout_expired_at IS NULL))))`;
}

export function requireReadyDraftApproval(candidates: DraftReadiness[], employeeIds: string[]) {
  for (const id of employeeIds) {
    const candidate = candidates.find(({ employeeId }) => employeeId === id);
    if (!candidate?.ready) {
      throw new ApiError(400, "PAYROLL_NOT_READY", `Resolve payroll exceptions for ${candidate?.fullName ?? id} before approving.`, candidate?.reasons);
    }
    if (!draftInputsMatch(candidate)) {
      throw new ApiError(409, "PAYROLL_RECALCULATION_REQUIRED", `Recalculate the draft for ${candidate.fullName} before approving.`);
    }
  }
}

export function approvedAttendanceFineIssue(
  attendance: Parameters<typeof calculateEmployeeSalary>[1], result: CalculationResult,
) {
  const fines = attendance?.breakdown?.approvedAttendanceFines ?? [];
  if (!fines.length) return null;
  if (fines.some((fine) => fine.recoverBy < getKolkataTodayIso())) return "Review expired attendance fine clearances before approving payroll.";
  if (fines.reduce((sum, fine) => sum + fine.amountPaise, 0) !== result.attendanceFineDeductionPaise) {
    return "Review attendance fine limits against earned wages and other deductions.";
  }
  return null;
}

function draftAmounts(result: CalculationResult) {
  return {
    calendar_days: result.calendarDays, payable_days: result.payableDays, present_days: result.presentDays,
    paid_leave_days: result.paidLeaveDays, unpaid_leave_days: result.unpaidLeaveDays, half_days: result.halfDays,
    holiday_days: result.holidayDays, weekly_off_days: result.weeklyOffDays, other_paid_days: result.otherPaidDays,
    monthly_gross_paise: result.monthlyGrossPaise, basic_paise: result.basicPaise, da_paise: result.daPaise,
    hra_paise: result.hraPaise, other_allowances_paise: result.otherAllowancesPaise, daily_salary_paise: result.dailySalaryPaise,
    unpaid_deduction_paise: result.unpaidDeductionPaise, earned_gross_paise: result.earnedGrossPaise, pf_mode: result.pfMode,
    pf_wage_paise: result.pfWagePaise, employee_pf_paise: result.employeePfPaise, employer_pf_paise: result.employerPfPaise,
    esi_applicable: Number(result.esiApplicable), employee_esi_paise: result.employeeEsiPaise,
    employer_esi_paise: result.employerEsiPaise, professional_tax_paise: result.professionalTaxPaise,
    advance_recovery_paise: result.advanceRecoveryPaise, other_deductions_paise: result.otherDeductionsPaise,
    total_deductions_paise: result.totalDeductionsPaise, net_payable_paise: result.netPayablePaise,
    balance_paise: result.netPayablePaise,
  };
}

export async function writeAutomatedPayrollDrafts(
  db: D1Database, period: Period, settings: Settings, plan: PlanValidationResult, user: { id: string; displayName: string },
  action: "GENERATE" | "RECALCULATE", employeeId?: string, attendanceRevision?: string,
) {
  const { year, month } = period;
  const candidates = await loadPayrollDraftReadiness(db, period, settings, plan, employeeId ? [employeeId] : undefined);
  if (employeeId && !candidates.length) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found");

  let runId = await db.prepare("SELECT id FROM payroll_runs WHERE year = ? AND month = ?").bind(year, month).first<string>("id");
  let count = 0;
  let unchangedCount = 0;
  const skipped: { employeeId: string; fullName: string; reasons: ReadinessReason[] }[] = [];
  for (const candidate of candidates) {
    const skip = (...reasons: ReadinessReason[]) => skipped.push({
      employeeId: candidate.employeeId, fullName: candidate.fullName, reasons,
    });
    if (!candidate.ready) {
      skip(...candidate.reasons);
      continue;
    }
    if (action === "GENERATE" && candidate.entryId) {
      unchangedCount++;
      continue;
    }
    if (action === "RECALCULATE" && !candidate.entryId) {
      skip({ code: "DRAFT_REQUIRED", message: "Generate a payroll draft first" });
      continue;
    }
    if (action === "RECALCULATE" && draftInputsMatch(candidate)) {
      unchangedCount++;
      continue;
    }
    if (!runId) {
      if (action === "GENERATE") {
        await db.prepare(`INSERT INTO payroll_runs (id, year, month, status, created_by) VALUES (?, ?, ?, 'DRAFT', ?)
          ON CONFLICT(year, month) DO NOTHING`).bind(crypto.randomUUID(), year, month, user.id).run();
      }
      runId = await db.prepare("SELECT id FROM payroll_runs WHERE year = ? AND month = ?").bind(year, month).first<string>("id");
    }
    const result = calculateEmployeeSalary(candidate.inputs.configSnapshot, candidate.inputs.attendanceSnapshot, settings, year, month);
    const snapshot = JSON.stringify({ ...candidate.inputs, employeeSnapshot: await readPayrollEmployeeSnapshot(db, candidate.employeeId),
      calculatedAt: new Date().toISOString(),
      calculatedBy: user.displayName, source: "AUTOMATED_PAYROLL_DRAFT", breakdown: result });
    const amounts = { ...draftAmounts(result), calculation_snapshot_json: snapshot };
    const columns = Object.keys(amounts);
    const values = Object.values(amounts);
    if (action === "GENERATE") {
      const [inserted] = await db.batch([db.prepare(`INSERT INTO payroll_entries (
          id, payroll_run_id, employee_id, year, month, status, ${columns.join(", ")}
        ) SELECT ?, r.id, ?, r.year, r.month, 'DRAFT', ${values.map(() => "?").join(", ")}
          FROM payroll_runs r WHERE r.id = ?
        ON CONFLICT(employee_id, year, month) DO NOTHING`)
        .bind(crypto.randomUUID(), candidate.employeeId, ...values, runId), refreshPayrollRun(db, runId)]);
      if (inserted?.meta.changes) count++;
      else {
        const existing = await db.prepare("SELECT status FROM payroll_entries WHERE employee_id = ? AND year = ? AND month = ?")
          .bind(candidate.employeeId, year, month).first<{ status: string }>();
        if (lockedStatuses.has(existing?.status ?? "") || !existing) skip({ code: "PAYROLL_LOCKED", message: "Payroll was finalized during generation" });
        else unchangedCount++;
      }
    } else {
      const updated = await db.prepare(`UPDATE payroll_entries SET ${columns.map((column) => `${column} = ?`).join(", ")},
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status IN ('DRAFT', 'CALCULATED') AND paid_amount_paise = 0
          AND calculation_snapshot_json IS ?
          ${attendanceRevision ? `AND ${automatedPayrollVersionMatches("payroll_entries.employee_id", "printf('%04d-%02d',year,month)")}` : ""}
          RETURNING id`)
        .bind(...values, candidate.entryId, candidate.entrySnapshot, ...(attendanceRevision ? [attendanceRevision] : [])).first();
      if (updated) count++;
      else skip({ code: "DRAFT_CHANGED", message: "Draft changed during recalculation. Refresh payroll and try again" });
    }
  }

  if (runId && count) {
    await db.batch([
      ...(action === "RECALCULATE" ? [refreshPayrollRun(db, runId)] : []),
      db.prepare(`INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json)
        VALUES (?, 'PAYROLL_RUN', ?, ?, ?, ?)`).bind(crypto.randomUUID(), runId,
          action === "GENERATE" ? "DRAFTS_GENERATED" : "DRAFTS_RECALCULATED", user.id, JSON.stringify({ year, month, count })),
    ]);
  }
  return { success: true, runId, count, unchangedCount, blockedCount: skipped.length, skipped };
}
