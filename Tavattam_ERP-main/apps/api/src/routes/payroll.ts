import { assertIndependentEmploymentAction } from "../lib/employment-authorization";
import { hasOvertimeSessions } from "../services/employee-overtime-sessions.service";
import { approvedAttendanceFineIssue } from "../services/payroll-drafts.service";
import { hasUnifiedSalarySettlement } from "../services/employee-salary-date.service";
import { quoteUnifiedSalary } from "../services/unified-salary-settlement.service";
import { readBusinessSalaryStatement } from "../services/business-salary-statement.service";
import { readCompanyWallet, usesCompanyWalletForSpending } from "../services/company-wallet.service";
import { hasSharedSalaryAdvanceHistory, recordSalaryWalletAdvance } from "../services/salary-wallet.service";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { formatInr, getKolkataTodayIso } from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import type { AppBindings } from "../types";
import {
  calculateEmployeeSalary,
  getDaysInMonth,
  type PayrollSettingsData,
} from "../services/payroll";
import {
  employeePayrollConfigSchema,
  payrollAttendanceInputSchema,
  payrollNetPayableAdjustmentSchema,
  payrollPaymentInputSchema,
  payrollSettingsSchema,
} from "@tavattam/shared";
import {
  BASE_SALARY_DATE,
  getPeriodPayrollSettings,
  getPeriodSalary,
  payrollMonth,
  payrollSettingsSnapshot,
  periodSalary,
  salaryConfigFromRow,
  salarySelection,
  saveSalaryRevision,
} from "../services/payroll-configuration.service";
import { readEmployeeMonthlyPayrollAttendance, syncEmployeeMonthlyPayrollAttendance, usesAutomatedMonthCalendar } from "./employee-attendance";
import { creditGroupHolidaysToManualAggregate, pendingPayrollOvertime, pendingPayrollOvertimeExists, resolveMonthlyPayrollAttendance, type MonthlyPayrollAttendanceRow } from "../services/payroll-attendance.service";
import { readEmployeeHolidayCalendar } from "../services/employee-leave-calendar.service";
import {
  draftInputsMatch, loadPayrollDraftReadiness, requireReadyDraftApproval, unresolvedDraftInputsExist, writeAutomatedPayrollDrafts,
} from "../services/payroll-drafts.service";
import { requirePermission, requireRole } from "../middleware/auth";
import { reconcilePayrollPayment, recordPayrollPayment, refreshPayrollRun } from "../services/payroll-payments.service";
import {
  buildFinalizedPayrollReport, finalizedPayrollCsv, loadFinalizedPayroll, readPayrollEmployeeSnapshot,
} from "../services/payroll-reporting.service";
import { getActivePlan, type PlanValidationResult } from "../services/plan-validator.service";
import { createNotification, getEmployeeUserId } from "../lib/notifications";

export const payrollRoutes = new Hono<AppBindings>();

function readSavedCalculation(json: string | null | undefined) {
  if (!json) return null;
  try {
    const snapshot = JSON.parse(json);
    return snapshot?.breakdown ?? snapshot?.result ?? null;
  } catch {
    return null;
  }
}

// All payroll capabilities require the Business feature at the app boundary.
payrollRoutes.use("*", requirePermission("payroll.view"));

async function payrollAutomationActive(db: D1Database, plan: PlanValidationResult) {
  try {
    return await usesAutomatedMonthCalendar(db, plan);
  } catch (error) {
    // A legacy payroll-only schema may predate employee attendance settings.
    if (!(error instanceof Error) || !/no such table:\s*attendance_settings\b/i.test(error.message)) throw error;
    return false;
  }
}

async function readPayrollAttendanceWorkflow(db: D1Database, year: number, month: number, plan: PlanValidationResult) {
  const automated = await payrollAutomationActive(db, plan);
  const start = payrollMonth(year, month);
  try {
    const evidence = await db.prepare(`SELECT 1 FROM employee_attendance_records
      WHERE attendance_date >= ? AND attendance_date < date(?, '+1 month') LIMIT 1`).bind(start, start).first();
    return { automated, hasDailyRecords: Boolean(evidence) };
  } catch (error) {
    if (!(error instanceof Error) || !/no such table:\s*employee_attendance_records\b/i.test(error.message) || automated) throw error;
    return { automated, hasDailyRecords: false };
  }
}

async function syncMonthDailyAttendanceIfPresent(
  db: D1Database,
  year: number,
  month: number,
  actorId: string,
  plan: PlanValidationResult,
  includeUnpunched = false,
  syncManualDrafts = true,
) {
  const automated = await payrollAutomationActive(db, plan);
  const days = getDaysInMonth(year, month);
  const prefix = payrollMonth(year, month).slice(0, 7);
  let rows: D1Result<{ employee_id: string }>;
  try {
    rows = await db.prepare(
      `SELECT DISTINCT employee_id FROM employee_attendance_records
       WHERE attendance_date >= ? AND attendance_date <= ?`,
    ).bind(`${prefix}-01`, `${prefix}-${days}`).all<{ employee_id: string }>();
  } catch (error) {
    if (error instanceof Error && /no such table:\s*employee_attendance_records\b/i.test(error.message) && !automated) {
      return { hasDailyRecords: false, automated };
    }
    throw error;
  }
  const ids = new Set((rows.results ?? []).map((row) => row.employee_id));
  if (automated && includeUnpunched && !isFuturePayrollPeriod(year, month)) {
    // Resolve employees without punches too, since the shift and holidays can cover the entire month.
    const eligible = await db.prepare(`SELECT e.id FROM employees e JOIN users u ON u.id = e.user_id
      WHERE u.is_active = 1 AND (e.salary_paise > 0 OR EXISTS (
        SELECT 1 FROM employee_payroll_config c WHERE c.employee_id = e.id
      ))`).all<{ id: string }>();
    for (const { id } of eligible.results ?? []) ids.add(id);
  }
  if (automated || syncManualDrafts) {
    for (const id of ids) await syncEmployeeMonthlyPayrollAttendance(db, id, year, month, actorId, false, plan);
  }
  return { hasDailyRecords: (rows.results?.length ?? 0) > 0, automated };
}

type PayrollAttendanceWorkflow = Awaited<ReturnType<typeof syncMonthDailyAttendanceIfPresent>>;

async function loadMonthlyPayrollAttendance(db: D1Database, year: number, month: number) {
  const rows = await db.prepare("SELECT * FROM payroll_attendance WHERE year = ? AND month = ?")
    .bind(year, month).all<MonthlyPayrollAttendanceRow>();
  const attendance = new Map((rows.results ?? []).map((row) => [row.employee_id, row]));
  if (![...attendance.values()].some((row) => !row.attendance_breakdown_json)) return attendance;
  const groupsAvailable = await db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'employee_holiday_groups'").first();
  if (!groupsAvailable) return attendance;
  const start = payrollMonth(year, month);
  const end = `${start.slice(0, 7)}-${getDaysInMonth(year, month)}`;
  const calendar = await readEmployeeHolidayCalendar(db, start, end);
  if (!calendar.hasGroupHolidays) return attendance;
  const eligible = await db.prepare(`SELECT e.id, e.joining_date AS joiningDate
    FROM employees e JOIN payroll_attendance pa ON pa.employee_id = e.id AND pa.year = ?1 AND pa.month = ?2
    WHERE pa.attendance_breakdown_json IS NULL AND NOT EXISTS (
      SELECT 1 FROM payroll_entries pe WHERE pe.employee_id = e.id AND pe.year = ?1 AND pe.month = ?2
        AND pe.status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')
    )`).bind(year, month).all<{ id: string; joiningDate: string | null }>();
  for (const { id, joiningDate } of eligible.results ?? []) {
    const count = [...calendar.forEmployee(id, false).keys()].filter((date) => !joiningDate || date >= joiningDate).length;
    const row = creditGroupHolidaysToManualAggregate(attendance.get(id), count);
    if (row) attendance.set(id, row);
  }
  return attendance;
}

async function ensurePayrollSettingsColumns(db: any) {
  for (const col of ["show_pf_column", "show_esi_column", "show_pt_column"]) {
    try {
      await db
        .prepare(`ALTER TABLE payroll_settings ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 1`)
        .run();
    } catch {
      // Column already exists
    }
  }
}

const payrollEffectiveDate = /^(20[2-9][0-9]|2100)-(0[1-9]|1[0-2])-01$/;

function validateEffectiveMonth(date: string) {
  if (!payrollEffectiveDate.test(date)) {
    throw new ApiError(422, "INVALID_EFFECTIVE_DATE", "Select the first day of a payroll month between 2020 and 2100");
  }
}

const ptSlabs = z.array(z.object({
  minGrossPaise: z.number().int().nonnegative(),
  maxGrossPaise: z.number().int().nonnegative().nullable(),
  ptPaise: z.number().int().nonnegative(),
}).refine((slab) => slab.maxGrossPaise === null || slab.maxGrossPaise >= slab.minGrossPaise));

function validatePtSlabs(json: string) {
  let rules: unknown;
  try {
    rules = JSON.parse(json);
  } catch {
    throw new ApiError(422, "INVALID_PT_RULES", "Provide valid Professional Tax slabs");
  }
  if (!ptSlabs.safeParse(rules).success) {
    throw new ApiError(422, "INVALID_PT_RULES", "Professional Tax slabs require valid amounts and salary ranges");
  }
}

function selectedPeriod(year?: string, month?: string) {
  const period = payrollMonth(year === undefined ? undefined : Number(year), month === undefined ? undefined : Number(month));
  validateEffectiveMonth(period);
  return period;
}

// ==========================================
// 1. CONFIGURATION ROUTES
// ==========================================

// Get current statutory & general payroll settings
payrollRoutes.get("/settings", async (context) => {
  const period = selectedPeriod(context.req.query("year"), context.req.query("month"));
  const settings = await getPeriodPayrollSettings(context.env.DB, period);
  return context.json({ settings });
});

// Update statutory & general payroll settings
payrollRoutes.put("/settings", requirePermission("payroll.configure"), async (context) => {
  const input = await parseJson(context, payrollSettingsSchema);
  const user = context.get("user");
  const db = context.env.DB;

  validateEffectiveMonth(input.effectiveFrom);
  validatePtSlabs(input.ptRulesJson);
  const currentSettings = await getPeriodPayrollSettings(db, input.effectiveFrom);
  if (user.role === "ADMIN" && user.employeeId && input.overtimePaymentRules) {
    const own = (settings: typeof currentSettings.overtimePaymentRules) => settings?.employeeOverrides.find(override => override.employeeId === user.employeeId);
    if (JSON.stringify(own(input.overtimePaymentRules)) !== JSON.stringify(own(currentSettings.overtimePaymentRules))) {
      assertIndependentEmploymentAction(user, user.employeeId);
    }
  }
  const overtimePaymentRules = input.overtimePaymentRules ?? currentSettings.overtimePaymentRules;
  const automatedPayrollEnabled = input.automatedPayrollEnabled ?? currentSettings.automatedPayrollEnabled ?? false;
  if (input.overtimePaymentRules?.employeeOverrides.length) {
    // Check against the employee register independently of the selected payroll month.
    const employees = await db.prepare("SELECT id FROM employees").all<{ id: string }>();
    const ids = new Set((employees.results ?? []).map(({ id }) => id));
    if (input.overtimePaymentRules.employeeOverrides.some(({ employeeId }) => !ids.has(employeeId))) {
      throw new ApiError(422, "INVALID_OVERTIME_EMPLOYEE", "Choose an existing employee for each overtime override");
    }
  }
  await ensurePayrollSettingsColumns(db);

  const id = crypto.randomUUID();
  await db.batch([
    db.prepare(
      `INSERT INTO payroll_settings (
        id, effective_from, payroll_divisor_mode, custom_divisor,
        pf_wage_ceiling_paise, pf_employee_rate_percent, pf_employer_rate_percent, pf_restrict_to_ceiling,
        esi_wage_ceiling_paise, esi_employee_rate_percent, esi_employer_rate_percent,
        pt_rules_json, is_active, created_by, updated_by,
        show_pf_column, show_esi_column, show_pt_column, overtime_payment_rules_json, automated_payroll_enabled
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.effectiveFrom,
      input.payrollDivisorMode,
      input.customDivisor ?? null,
      input.pfWageCeilingPaise,
      input.pfEmployeeRatePercent,
      input.pfEmployerRatePercent,
      input.pfRestrictToCeiling ? 1 : 0,
      input.esiWageCeilingPaise,
      input.esiEmployeeRatePercent,
      input.esiEmployerRatePercent,
      input.ptRulesJson,
      input.isActive ? 1 : 0,
      user.id,
      user.id,
      input.showPfColumn ? 1 : 0,
      input.showEsiColumn ? 1 : 0,
      input.showPtColumn ? 1 : 0,
      overtimePaymentRules ? JSON.stringify(overtimePaymentRules) : null,
      automatedPayrollEnabled ? 1 : 0,
    ),
    db.prepare(
      "INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json) VALUES (?, 'PAYROLL_SETTINGS', ?, 'CONFIG_SAVED', ?, ?)",
    )
    .bind(crypto.randomUUID(), id, user.id, JSON.stringify({ ...input, overtimePaymentRules, automatedPayrollEnabled })),
  ]);

  const settings = await getPeriodPayrollSettings(db, input.effectiveFrom);
  return context.json({ success: true, settings });
});

// List all regular employees with their payroll configuration
payrollRoutes.get("/employees", async (context) => {
  const db = context.env.DB;
  const yearQuery = context.req.query("year");
  const monthQuery = context.req.query("month");
  const year = yearQuery ? Number(yearQuery) : null;
  const month = monthQuery ? Number(monthQuery) : null;
  const period = selectedPeriod(yearQuery, monthQuery);

  const rows = await db
    .prepare(
      `${periodSalary} SELECT
        e.id,
        e.employee_code AS employeeCode,
        u.display_name AS fullName,
        u.email,
        e.contact_number AS contactNumber,
        e.designation,
        COALESCE(d.name, u.department) AS department,
        e.joining_date AS joiningDate,
        e.employment_status AS employmentStatus,
        e.salary_paise AS employeeSalaryPaise,
        ${salarySelection}
      FROM employees e
      JOIN users u ON u.id = e.user_id
      LEFT JOIN departments d ON d.id = u.department_id
      LEFT JOIN period_salary c ON c.employee_id = e.id
      WHERE u.is_active = 1
      ORDER BY u.display_name ASC`,
    )
    .bind(period, period).all();

  let attMap = new Map<string, MonthlyPayrollAttendanceRow>();
  let workflow: PayrollAttendanceWorkflow = { automated: false, hasDailyRecords: false };
  const settings = await getPeriodPayrollSettings(db, period);
  let entryMap = new Map<string, any>();
  let totalMonthDays = 30;
  let defaultScheduledWorkingDays = 30;

  if (year && month) {
    const user = context.get("user");
    workflow = user.permissions.includes("payroll.drafts")
      ? await syncMonthDailyAttendanceIfPresent(db, year, month, user.id, await getActivePlan(context), true)
      : await readPayrollAttendanceWorkflow(db, year, month, await getActivePlan(context));

    totalMonthDays = getDaysInMonth(year, month);
    defaultScheduledWorkingDays = totalMonthDays;

    const [attendance, entryRows] = await Promise.all([
      loadMonthlyPayrollAttendance(db, year, month),
      db.prepare("SELECT * FROM payroll_entries WHERE year = ? AND month = ?").bind(year, month).all<any>(),
    ]);

    attMap = attendance;
    for (const e of entryRows.results ?? []) {
      entryMap.set(e.employee_id, e);
    }
  }

  const items = (rows.results ?? []).map((row: any) => {
    const att = attMap.get(row.id);
    const entry = entryMap.get(row.id);

    const isPeriodLocked = entry ? ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(entry.status) : false;
    const config = salaryConfigFromRow(row.id, row);
    const monthly = year && month
      ? resolveMonthlyPayrollAttendance(att, { employeeId: row.id, year, month }, { ...workflow, automated: workflow.automated && !isPeriodLocked })
      : null;
    const totalWorkingDays = monthly?.breakdown.mode === "AUTOMATED" || monthly?.breakdown.datedCalendar
      ? att?.scheduled_working_days ?? defaultScheduledWorkingDays
      : att ? att.total_month_days - Number(att.holiday_days ?? 0) : defaultScheduledWorkingDays;
    const unpaidLeaveDays = monthly?.breakdown.unpaidLeaveDays ?? 0;
    const paidLeaveDays = monthly?.attendance?.paidLeaveDays ?? 0;
    const leaveDays = paidLeaveDays + unpaidLeaveDays;
    const leaveType = paidLeaveDays > 0 && unpaidLeaveDays === 0 ? "PAID" : "UNPAID";
    const attendanceCompletionStatus = att?.completion_status ?? "INCOMPLETE";
    const calculationBlocked = !isPeriodLocked && Boolean(monthly?.blocked);
    const professionalTaxPaise = entry && !calculationBlocked ? Number(entry.professional_tax_paise ?? 0) : 0;
    const netPayablePaise = entry && !calculationBlocked ? Number(entry.net_payable_paise ?? 0) : null;
    const periodStatus = entry?.status ?? null;

    return {
      id: row.id,
      employeeCode: row.employeeCode,
      fullName: row.fullName,
      email: row.email,
      contactNumber: row.contactNumber,
      designation: row.designation,
      department: row.department,
      joiningDate: row.joiningDate,
      employmentStatus: row.employmentStatus,
      ...config,
      professionalTaxPaise,
      netPayablePaise,
      periodStatus,
      isPeriodLocked,
      attendanceBreakdown: monthly?.breakdown ?? null,
      pendingOvertimeCount: !isPeriodLocked && monthly ? pendingPayrollOvertime(monthly.breakdown, settings, row.id) : 0,
      calculationBlocked,
      preview: !isPeriodLocked && year && month && monthly && !monthly.blocked
        ? calculateEmployeeSalary(config, monthly.attendance, settings, year, month) : null,
      finalizedAmounts: isPeriodLocked ? {
        netPayablePaise: Number(entry.net_payable_paise),
        earnedGrossPaise: Number(entry.earned_gross_paise),
        totalDeductionsPaise: Number(entry.total_deductions_paise),
        employeePfPaise: Number(entry.employee_pf_paise),
        overtimeAmountPaise: Number(readSavedCalculation(entry.calculation_snapshot_json)?.overtimeAmountPaise ?? 0),
        employeeEsiPaise: Number(entry.employee_esi_paise),
        professionalTaxPaise: Number(entry.professional_tax_paise),
        otherDeductionsPaise: Number(entry.other_deductions_paise),
        advanceRecoveryPaise: Number(entry.advance_recovery_paise),
      } : null,
      remarks: row.remarks ?? "",
      hasConfig: Boolean(config.versionId),
      totalWorkingDays,
      leaveDays,
      leaveType,
      paidLeaveDays,
      unpaidLeaveDays,
      absentDays: att ? Number(att.absent_days ?? 0) : 0,
      halfDays: att ? Number(att.half_days ?? 0) : 0,
      overtimeMinutes: att ? Number(att.overtime_minutes ?? 0) : 0,
      payableDays: att ? Number(att.payable_days ?? 0) : 0,
      presentDays: att ? att.present_days : 0,
      hasAttendance: Boolean(att),
      attendanceCompletionStatus,
    };
  });

  return context.json({
    items,
    year,
    month,
    daysInMonth: totalMonthDays,
    defaultWorkingDays: defaultScheduledWorkingDays,
  });
});

// Get individual employee configuration and audit history
payrollRoutes.get("/employees/:employeeId/config", async (context) => {
  const employeeId = context.req.param("employeeId");
  const db = context.env.DB;

  const emp = await db
    .prepare(
      `SELECT e.id, e.employee_code, u.display_name, e.designation, COALESCE(d.name, u.department) as department, e.salary_paise, pc.id AS config_id
       FROM employees e
       JOIN users u ON u.id = e.user_id
       LEFT JOIN departments d ON d.id = u.department_id
       LEFT JOIN employee_payroll_config pc ON pc.employee_id = e.id
       WHERE e.id = ?`,
    )
    .bind(employeeId)
    .first() as any;
  if (!emp) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found");

  const period = selectedPeriod(context.req.query("year"), context.req.query("month"));
  const config = await getPeriodSalary(db, employeeId, period);

  const history = await db
    .prepare(
      `SELECT h.*, u.display_name as changed_by_name
       FROM employee_payroll_config_history h
       JOIN users u ON u.id = h.changed_by
       WHERE h.employee_id = ? AND h.effective_date <> ?
       ORDER BY h.effective_date DESC, h.rowid DESC
       LIMIT 50`,
    )
    .bind(employeeId, BASE_SALARY_DATE)
    .all();

  const { config_id: configId, ...employee } = emp;
  return context.json({
    employee,
    config: config?.versionId ? { ...config, id: configId } : null,
    history: history.results ?? [],
  });
});

// Save a salary revision for the effective month.
payrollRoutes.post("/employees/:employeeId/config", requirePermission("payroll.configure"), async (context) => {
  const employeeId = context.req.param("employeeId");
  assertIndependentEmploymentAction(context.get("user"), employeeId);
  const input = await parseJson(context, employeePayrollConfigSchema);
  const db = context.env.DB;

  if (input.employeeId !== employeeId) throw new ApiError(422, "EMPLOYEE_MISMATCH", "Employee does not match the request");
  validateEffectiveMonth(input.effectiveDate);
  if (input.basicSalaryPaise + input.daPaise + input.hraPaise + input.otherAllowancesPaise !== input.monthlyGrossPaise) {
    throw new ApiError(422, "INVALID_SALARY_BREAKDOWN", "Basic, DA, HRA and allowances must add up to monthly gross salary");
  }

  const { pfMode, fixedPfPaise, esiMode, fixedEsiPaise, otherDeductionsPaise, salaryAdvanceRecoveryPaise } = input;
  if ((pfMode === "FIXED") !== (fixedPfPaise > 0) || (esiMode === "FIXED") !== (fixedEsiPaise > 0) ||
      fixedPfPaise + fixedEsiPaise + otherDeductionsPaise + salaryAdvanceRecoveryPaise > input.monthlyGrossPaise) {
    throw new ApiError(422, "INVALID_SALARY_DEDUCTIONS", "Provide an amount only for fixed PF or ESI and keep total fixed deductions within gross salary");
  }

  const employee = await db.prepare("SELECT id FROM employees WHERE id = ?").bind(employeeId).first();
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found");

  const configId = await saveSalaryRevision(db, input, context.get("user").id);
  return context.json({ success: true, configId });
});

// Toggle employee payroll active/inactive status
payrollRoutes.patch("/employees/:employeeId/status", requirePermission("payroll.configure"), async (context) => {
  const employeeId = context.req.param("employeeId");
  assertIndependentEmploymentAction(context.get("user"), employeeId);
  const body = (await context.req.json().catch(() => ({}))) as { status?: string };
  const nextStatus = body.status === "INACTIVE" ? "INACTIVE" : "ACTIVE";
  const user = context.get("user");
  const db = context.env.DB;

  const period = payrollMonth();
  const config = await getPeriodSalary(db, employeeId, period);
  if (config?.versionId) {
    await saveSalaryRevision(db, {
      ...config,
      effectiveDate: period,
      payrollStatus: nextStatus,
      changeReason: "Payroll status changed",
    }, user.id);
  }

  await db
    .prepare(
      "INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json) VALUES (?, 'PAYROLL_CONFIG', ?, 'STATUS_CHANGED', ?, ?)",
    )
    .bind(crypto.randomUUID(), employeeId, user.id, JSON.stringify({ status: nextStatus }))
    .run();

  return context.json({ success: true, status: nextStatus });
});

// ==========================================
// 2. CALCULATION ROUTES
// ==========================================

// Get monthly payroll calculation overview & entries
payrollRoutes.get("/calculation", async (context) => {
  const [year, month] = selectedPeriod(context.req.query("year"), context.req.query("month")).split("-").map(Number) as [number, number];
  const user = context.get("user");
  const db = context.env.DB;

  const settings = await getPeriodPayrollSettings(db, payrollMonth(year, month));
  const workflow = settings.automatedPayrollEnabled || !user.permissions.includes("payroll.drafts")
    ? await readPayrollAttendanceWorkflow(db, year, month, await getActivePlan(context))
    : await syncMonthDailyAttendanceIfPresent(db, year, month, user.id, await getActivePlan(context), true);

  const run = await db
    .prepare("SELECT * FROM payroll_runs WHERE year = ? AND month = ?")
    .bind(year, month)
    .first() as any;

  const [entries, attByEmp] = await Promise.all([
    db
      .prepare(
        `SELECT
          pe.id,
          pe.payroll_run_id AS payrollRunId,
          pe.employee_id AS employeeId,
          pe.year,
          pe.month,
          pe.status,
          pe.calendar_days AS calendarDays,
          pe.payable_days AS payableDays,
          pe.present_days AS presentDays,
          pe.paid_leave_days AS paidLeaveDays,
          pe.unpaid_leave_days AS unpaidLeaveDays,
          pe.half_days AS halfDays,
          pe.holiday_days AS holidayDays,
          pe.weekly_off_days AS weeklyOffDays,
          pe.other_paid_days AS otherPaidDays,
          pe.monthly_gross_paise AS monthlyGrossPaise,
          pe.basic_paise AS basicPaise,
          pe.da_paise AS daPaise,
          pe.hra_paise AS hraPaise,
          pe.other_allowances_paise AS otherAllowancesPaise,
          pe.daily_salary_paise AS dailySalaryPaise,
          pe.unpaid_deduction_paise AS unpaidDeductionPaise,
          pe.earned_gross_paise AS earnedGrossPaise,
          pe.pf_mode AS pfMode,
          pe.pf_wage_paise AS pfWagePaise,
          pe.employee_pf_paise AS employeePfPaise,
          pe.employer_pf_paise AS employerPfPaise,
          pe.esi_applicable AS esiApplicable,
          pe.employee_esi_paise AS employeeEsiPaise,
          pe.employer_esi_paise AS employerEsiPaise,
          pe.professional_tax_paise AS professionalTaxPaise,
          pe.advance_recovery_paise AS advanceRecoveryPaise,
          pe.other_deductions_paise AS otherDeductionsPaise,
          pe.total_deductions_paise AS totalDeductionsPaise,
          pe.net_payable_paise AS netPayablePaise,
          pe.paid_amount_paise AS paidAmountPaise,
          pe.balance_paise AS balancePaise,
          pe.calculation_snapshot_json AS calculationSnapshotJson,
          e.employee_code AS employeeCode,
          u.display_name AS fullName,
          COALESCE(d.name, u.department) AS department,
          e.designation
        FROM payroll_entries pe
        JOIN employees e ON e.id = pe.employee_id
        JOIN users u ON u.id = e.user_id
        LEFT JOIN departments d ON d.id = u.department_id
        WHERE pe.year = ? AND pe.month = ?
        ORDER BY u.display_name ASC`,
      )
      .bind(year, month)
      .all<any>(),
    loadMonthlyPayrollAttendance(db, year, month),
  ]);

  const enrichedItems = (entries.results ?? []).map((item: any) => {
    const att = attByEmp.get(item.employeeId);
    const locked = ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(item.status);
    const monthly = resolveMonthlyPayrollAttendance(att, { employeeId: item.employeeId, year, month },
      { ...workflow, automated: workflow.automated && !locked });
    const calculated = readSavedCalculation(item.calculationSnapshotJson);
    return {
      ...item,
      overtimeAmountPaise: calculated?.overtimeAmountPaise ?? 0,
      automatedOvertime: calculated?.automatedOvertime ?? null,
      hasAttendance: Boolean(att),
      attendanceCompletionStatus: att?.completion_status ?? (att && !monthly.blocked ? "COMPLETE" : "INCOMPLETE"),
      attendanceBreakdown: monthly.breakdown,
      pendingOvertimeCount: locked ? 0 : pendingPayrollOvertime(monthly.breakdown, settings, item.employeeId),
      calculationBlocked: !settings.automatedPayrollEnabled && !locked && monthly.blocked,
      absentDays: Number(att?.absent_days ?? 0),
      overtimeMinutes: Number(att?.overtime_minutes ?? 0),
    };
  });

  return context.json({
    year,
    month,
    daysInMonth: getDaysInMonth(year, month),
    run: run ?? null,
    items: enrichedItems,
    settings,
  });
});

payrollRoutes.post("/drafts/generate", requirePermission("payroll.drafts"), async (context) => {
  const { year, month } = await parseJson(context, z.object({
    year: z.number().int().min(2020).max(2100), month: z.number().int().min(1).max(12),
  }));
  const db = context.env.DB;
  const settings = await getPeriodPayrollSettings(db, payrollMonth(year, month));
  if (!settings.automatedPayrollEnabled) {
    throw new ApiError(400, "AUTOMATED_PAYROLL_DISABLED", "Enable Automated Payroll for this month first");
  }
  return context.json(await writeAutomatedPayrollDrafts(db, { year, month }, settings, await getActivePlan(context), context.get("user"), "GENERATE"));
});

// Calculate or recalculate draft payroll for a month
payrollRoutes.post("/calculation/calculate", requirePermission("payroll.drafts"), async (context) => {
  const body = (await context.req.json().catch(() => ({}))) as {
    year?: number;
    month?: number;
    employeeId?: string;
  };

  const period = payrollMonth(body.year, body.month);
  validateEffectiveMonth(period);
  const [year, month] = period.split("-").map(Number) as [number, number];
  const employeeId = body.employeeId?.trim() || null;
  const user = context.get("user");
  const db = context.env.DB;

  const settings = await getPeriodPayrollSettings(db, period);
  if (settings.automatedPayrollEnabled) {
    return context.json(await writeAutomatedPayrollDrafts(db, { year, month }, settings, await getActivePlan(context), user, "RECALCULATE", employeeId ?? undefined));
  }

  // Check if run already exists and whether it's locked
  const existingRun = await db
    .prepare("SELECT * FROM payroll_runs WHERE year = ? AND month = ?")
    .bind(year, month)
    .first() as any;

  const isRunLocked =
    existingRun && ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(existingRun.status);

  if (employeeId) {
    const existingEmpEntry = await db
      .prepare("SELECT status FROM payroll_entries WHERE employee_id = ? AND year = ? AND month = ?")
      .bind(employeeId, year, month)
      .first<{ status: string }>();
    if (existingEmpEntry && ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(existingEmpEntry.status)) {
      throw new ApiError(
        400,
        "RUN_LOCKED",
        `Payroll for this employee in ${month}/${year} is already ${existingEmpEntry.status.toLowerCase().replace("_", " ")} and cannot be recalculated.`,
      );
    }
  } else if (isRunLocked) {
    // Check if there are any uncalculated active regular employees with salary
    const uncalcCheck = await db
      .prepare(
        `${periodSalary} SELECT COUNT(*) AS count
         FROM employees e
         JOIN users u ON u.id = e.user_id
         LEFT JOIN period_salary c ON c.employee_id = e.id
         LEFT JOIN payroll_entries pe ON pe.employee_id = e.id AND pe.year = ? AND pe.month = ?
         WHERE u.is_active = 1
           AND COALESCE(c.payroll_status, 'ACTIVE') = 'ACTIVE'
           AND COALESCE(c.monthly_gross_paise, e.salary_paise, 0) > 0
           AND (pe.id IS NULL OR pe.status IN ('DRAFT', 'CALCULATED'))`,
      )
      .bind(period, period, year, month)
      .first<{ count: number }>();

    if (!uncalcCheck || Number(uncalcCheck.count) === 0) {
      throw new ApiError(
        400,
        "RUN_LOCKED",
        `Payroll for ${month}/${year} is already ${existingRun.status.toLowerCase().replace("_", " ")} and cannot be recalculated. Recalculation is only allowed on draft or unapproved payroll.`,
      );
    }
  }

  // Fetch eligible active regular employees with their payroll configuration or base salary
  let query = `${periodSalary}
    SELECT
      e.id AS employeeId,
      e.employee_code AS employeeCode,
      e.salary_paise AS employeeSalaryPaise,
      u.display_name AS fullName,
      e.joining_date AS joiningDate,
      ${salarySelection}
    FROM employees e
    JOIN users u ON u.id = e.user_id
    LEFT JOIN period_salary c ON c.employee_id = e.id
    WHERE u.is_active = 1
      AND COALESCE(c.payroll_status, 'ACTIVE') = 'ACTIVE'
      AND COALESCE(c.monthly_gross_paise, e.salary_paise, 0) > 0
  `;
  const params: unknown[] = [period, period];
  if (employeeId) {
    query += " AND e.id = ?";
    params.push(employeeId);
  }

  const empRows = await db.prepare(query).bind(...params).all<any>();
  const configs = (empRows.results ?? []).map((row) => salaryConfigFromRow(row.employeeId, row));

  if (configs.length === 0) {
    throw new ApiError(
      400,
      "NO_CONFIGURED_EMPLOYEES",
      "No active employees with a configured salary found for this period.",
    );
  }

  const workflow = await syncMonthDailyAttendanceIfPresent(db, year, month, user.id, await getActivePlan(context), true);
  const [attMap, existingEntries] = await Promise.all([
    loadMonthlyPayrollAttendance(db, year, month),
    db.prepare("SELECT id, employee_id, status, paid_amount_paise FROM payroll_entries WHERE year = ? AND month = ?")
      .bind(year, month).all<{ id: string; employee_id: string; status: string; paid_amount_paise: number }>(),
  ]);
  const entriesByEmployee = new Map((existingEntries.results ?? []).map((entry) => [entry.employee_id, entry]));
  const preview = configs
    .filter((config) => !["APPROVED", "PARTIALLY_PAID", "PAID"].includes(entriesByEmployee.get(config.employeeId)?.status ?? ""))
    .map((config) => ({
      config,
      monthly: resolveMonthlyPayrollAttendance(attMap.get(config.employeeId), { employeeId: config.employeeId, year, month }, workflow),
    }));
  const blockedCount = preview.filter(({ monthly }) => monthly.blocked).length;
  if (employeeId && blockedCount) {
    throw new ApiError(400, "ATTENDANCE_INCOMPLETE", "Resolve automated attendance before calculating payroll");
  }
  if (blockedCount === preview.length) {
    return context.json({ success: true, runId: existingRun?.id ?? null, count: 0, blockedCount });
  }

  // Initialize or fetch run ID
  const runId = existingRun?.id ?? crypto.randomUUID();
  if (!existingRun) {
    await db
      .prepare(
        "INSERT INTO payroll_runs (id, year, month, status, created_by) VALUES (?, ?, ?, 'CALCULATED', ?)",
      )
      .bind(runId, year, month, user.id)
      .run();
  } else if (!isRunLocked) {
    await db
      .prepare("UPDATE payroll_runs SET status = 'CALCULATED', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('DRAFT', 'CALCULATED')")
      .bind(runId)
      .run();
  }

  // Perform calculation for each employee and upsert payroll_entries
  let calculatedCount = 0;
  for (const { config, monthly } of preview) {
    if (monthly.blocked) continue;
    const existingEntry = entriesByEmployee.get(config.employeeId);
    const result = calculateEmployeeSalary(config, monthly.attendance, settings, year, month);

    const entryId = existingEntry?.id ?? crypto.randomUUID();
    const paidAmount = Number(existingEntry?.paid_amount_paise ?? 0);
    const balance = Math.max(0, result.netPayablePaise - paidAmount);
    const status = balance === 0 && paidAmount > 0 ? "PAID" : paidAmount > 0 ? "PARTIALLY_PAID" : "CALCULATED";

    const snapshot = JSON.stringify({
      employeeSnapshot: await readPayrollEmployeeSnapshot(db, config.employeeId),
      calculatedAt: new Date().toISOString(),
      calculatedBy: user.displayName,
      breakdown: result,
      settingsSnapshot: payrollSettingsSnapshot(settings, config.employeeId),
      configSnapshot: config,
      attendanceSnapshot: monthly.attendance,
    });

    if (existingEntry) {
      await db
        .prepare(
          `UPDATE payroll_entries SET
            calendar_days = ?, payable_days = ?, present_days = ?, paid_leave_days = ?,
            unpaid_leave_days = ?, half_days = ?, holiday_days = ?, weekly_off_days = ?, other_paid_days = ?,
            monthly_gross_paise = ?, basic_paise = ?, da_paise = ?, hra_paise = ?, other_allowances_paise = ?,
            daily_salary_paise = ?, unpaid_deduction_paise = ?, earned_gross_paise = ?,
            pf_mode = ?, pf_wage_paise = ?, employee_pf_paise = ?, employer_pf_paise = ?,
            esi_applicable = ?, employee_esi_paise = ?, employer_esi_paise = ?,
            professional_tax_paise = ?, advance_recovery_paise = ?, other_deductions_paise = ?,
            total_deductions_paise = ?, net_payable_paise = ?, balance_paise = ?,
            calculation_snapshot_json = ?, status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND status IN ('DRAFT', 'CALCULATED')`,
        )
        .bind(
          result.calendarDays,
          result.payableDays,
          result.presentDays,
          result.paidLeaveDays,
          result.unpaidLeaveDays,
          result.halfDays,
          result.holidayDays,
          result.weeklyOffDays,
          result.otherPaidDays,
          result.monthlyGrossPaise,
          result.basicPaise,
          result.daPaise,
          result.hraPaise,
          result.otherAllowancesPaise,
          result.dailySalaryPaise,
          result.unpaidDeductionPaise,
          result.earnedGrossPaise,
          result.pfMode,
          result.pfWagePaise,
          result.employeePfPaise,
          result.employerPfPaise,
          result.esiApplicable ? 1 : 0,
          result.employeeEsiPaise,
          result.employerEsiPaise,
          result.professionalTaxPaise,
          result.advanceRecoveryPaise,
          result.otherDeductionsPaise,
          result.totalDeductionsPaise,
          result.netPayablePaise,
          balance,
          snapshot,
          status,
          entryId,
        )
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO payroll_entries (
            id, payroll_run_id, employee_id, year, month, status,
            calendar_days, payable_days, present_days, paid_leave_days, unpaid_leave_days,
            half_days, holiday_days, weekly_off_days, other_paid_days,
            monthly_gross_paise, basic_paise, da_paise, hra_paise, other_allowances_paise,
            daily_salary_paise, unpaid_deduction_paise, earned_gross_paise,
            pf_mode, pf_wage_paise, employee_pf_paise, employer_pf_paise,
            esi_applicable, employee_esi_paise, employer_esi_paise,
            professional_tax_paise, advance_recovery_paise, other_deductions_paise,
            total_deductions_paise, net_payable_paise, paid_amount_paise, balance_paise,
            calculation_snapshot_json
          ) VALUES (
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?,
            ?
          )`,
        )
        .bind(
          entryId,
          runId,
          config.employeeId,
          year,
          month,
          status,
          result.calendarDays,
          result.payableDays,
          result.presentDays,
          result.paidLeaveDays,
          result.unpaidLeaveDays,
          result.halfDays,
          result.holidayDays,
          result.weeklyOffDays,
          result.otherPaidDays,
          result.monthlyGrossPaise,
          result.basicPaise,
          result.daPaise,
          result.hraPaise,
          result.otherAllowancesPaise,
          result.dailySalaryPaise,
          result.unpaidDeductionPaise,
          result.earnedGrossPaise,
          result.pfMode,
          result.pfWagePaise,
          result.employeePfPaise,
          result.employerPfPaise,
          result.esiApplicable ? 1 : 0,
          result.employeeEsiPaise,
          result.employerEsiPaise,
          result.professionalTaxPaise,
          result.advanceRecoveryPaise,
          result.otherDeductionsPaise,
          result.totalDeductionsPaise,
          result.netPayablePaise,
          0,
          result.netPayablePaise,
          snapshot,
        )
        .run();
    }
    calculatedCount += 1;
  }

  // Update totals in payroll_runs
  const totals = await db
    .prepare(
      `SELECT
        COUNT(*) AS totalEmployees,
        COALESCE(SUM(earned_gross_paise), 0) AS totalGrossPaise,
        COALESCE(SUM(total_deductions_paise), 0) AS totalDeductionsPaise,
        COALESCE(SUM(net_payable_paise), 0) AS totalNetPaise,
        COALESCE(SUM(paid_amount_paise), 0) AS totalPaidPaise
      FROM payroll_entries
      WHERE payroll_run_id = ?`,
    )
    .bind(runId)
    .first<any>();

  await db
    .prepare(
      `UPDATE payroll_runs SET
        total_gross_paise = ?,
        total_deductions_paise = ?,
        total_net_paise = ?,
        total_paid_paise = ?,
        total_employees = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
    )
    .bind(
      Number(totals.totalGrossPaise),
      Number(totals.totalDeductionsPaise),
      Number(totals.totalNetPaise),
      Number(totals.totalPaidPaise),
      Number(totals.totalEmployees),
      runId,
    )
    .run();

  await db
    .prepare(
      "INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json) VALUES (?, 'PAYROLL_RUN', ?, 'CALCULATED', ?, ?)",
    )
    .bind(crypto.randomUUID(), runId, user.id, JSON.stringify({ year, month, count: calculatedCount }))
    .run();

  return context.json({ success: true, runId, count: calculatedCount, blockedCount });
});

// Record or adjust employee attendance for a payroll month
payrollRoutes.post("/attendance", requirePermission("payroll.drafts"), async (context) => {
  const input = await parseJson(context, payrollAttendanceInputSchema);
  assertIndependentEmploymentAction(context.get("user"), input.employeeId);
  const db = context.env.DB;

  const totalMonthDays = getDaysInMonth(input.year, input.month);
  const totalAccountedDays =
    input.presentDays +
    input.paidLeaveDays +
    input.unpaidLeaveDays +
    input.halfDays +
    input.holidayDays +
    input.otherPaidDays;

  // Validation: prevent duplicate or contradictory records exceeding calendar days
  if (totalAccountedDays > totalMonthDays + 0.1) {
    throw new ApiError(
      422,
      "INVALID_ATTENDANCE_DAYS",
      `Total accounted days (${totalAccountedDays}) exceed days in this month (${totalMonthDays})`,
    );
  }

  const payableDays = input.presentDays + input.paidLeaveDays + input.holidayDays + input.otherPaidDays + input.halfDays * 0.5;
  const id = await db.prepare(`INSERT INTO payroll_attendance (
      id, employee_id, year, month, total_month_days, present_days, paid_leave_days, unpaid_leave_days,
      half_days, holiday_days, weekly_off_days, other_paid_days, payable_days, notes
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM payroll_entries WHERE employee_id = ? AND year = ? AND month = ?
      AND status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID'))
    ON CONFLICT(employee_id, year, month) DO UPDATE SET
      total_month_days = excluded.total_month_days, present_days = excluded.present_days,
      paid_leave_days = excluded.paid_leave_days, unpaid_leave_days = excluded.unpaid_leave_days,
      half_days = excluded.half_days, holiday_days = excluded.holiday_days, weekly_off_days = 0,
      other_paid_days = excluded.other_paid_days, payable_days = excluded.payable_days, notes = excluded.notes,
      attendance_breakdown_json = NULL, updated_at = CURRENT_TIMESTAMP
    RETURNING id`).bind(
    crypto.randomUUID(), input.employeeId, input.year, input.month, totalMonthDays, input.presentDays, input.paidLeaveDays,
    input.unpaidLeaveDays, input.halfDays, input.holidayDays, input.otherPaidDays, payableDays, input.notes,
    input.employeeId, input.year, input.month,
  ).first<string>("id");
  if (!id) throw new ApiError(400, "ATTENDANCE_LOCKED", "Attendance cannot be modified after payroll approval");

  return context.json({ success: true, id, payableDays });
});

// ==========================================
// 3. PAYROLL PROCESSING & DISBURSEMENT
// ==========================================

function isFuturePayrollPeriod(year: number, month: number): boolean {
  return payrollMonth(year, month) > payrollMonth();
}

async function ensureMissingPayrollCalculated(
  db: D1Database,
  user: { id: string; displayName: string },
  year: number,
  month: number,
  settings: PayrollSettingsData,
  workflow: PayrollAttendanceWorkflow,
  plan: PlanValidationResult,
): Promise<number> {
  if (isFuturePayrollPeriod(year, month)) {
    return 0;
  }

  const period = payrollMonth(year, month);
  const missingQuery = `${periodSalary}
    SELECT
      e.id AS employeeId,
      e.employee_code AS employeeCode,
      e.salary_paise AS employeeSalaryPaise,
      u.display_name AS fullName,
      e.joining_date AS joiningDate,
      ${salarySelection}
    FROM employees e
    JOIN users u ON u.id = e.user_id
    LEFT JOIN period_salary c ON c.employee_id = e.id
    LEFT JOIN payroll_entries pe ON pe.employee_id = e.id AND pe.year = ? AND pe.month = ?
    WHERE u.is_active = 1
      AND pe.id IS NULL
      AND COALESCE(c.payroll_status, 'ACTIVE') = 'ACTIVE'
      AND COALESCE(c.monthly_gross_paise, e.salary_paise, 0) > 0
  `;

  const empRows = await db.prepare(missingQuery).bind(period, period, year, month).all<any>();
  const missingList = empRows.results ?? [];
  if (missingList.length === 0) {
    return 0;
  }

  const configs = missingList.map((row) => salaryConfigFromRow(row.employeeId, row));

  if (!workflow.automated && workflow.hasDailyRecords) {
    await syncMonthDailyAttendanceIfPresent(db, year, month, user.id, plan);
  }
  const attMap = await loadMonthlyPayrollAttendance(db, year, month);


  const ready = configs.map((config) => ({
    config,
    monthly: resolveMonthlyPayrollAttendance(attMap.get(config.employeeId), { employeeId: config.employeeId, year, month }, workflow),
  })).filter(({ monthly }) => !monthly.blocked);
  if (!ready.length) return 0;

  // Idempotently ensure a payroll_runs record exists for (year, month) without overwriting existing run status
  await db
    .prepare(
      "INSERT OR IGNORE INTO payroll_runs (id, year, month, status, created_by) VALUES (?, ?, ?, 'CALCULATED', ?)",
    )
    .bind(crypto.randomUUID(), year, month, user.id)
    .run();

  const runRow = await db
    .prepare("SELECT id, status FROM payroll_runs WHERE year = ? AND month = ?")
    .bind(year, month)
    .first<{ id: string; status: string }>();

  const runId = runRow!.id;

  let insertedCount = 0;
  for (const { config, monthly } of ready) {
    const result = calculateEmployeeSalary(config, monthly.attendance, settings, year, month);
    const entryId = crypto.randomUUID();

    const snapshot = JSON.stringify({
      employeeSnapshot: await readPayrollEmployeeSnapshot(db, config.employeeId),
      calculatedAt: new Date().toISOString(),
      calculatedBy: user.displayName,
      autoCalculated: true,
      breakdown: result,
      settingsSnapshot: payrollSettingsSnapshot(settings, config.employeeId),
      configSnapshot: config,
      attendanceSnapshot: monthly.attendance,
    });

    // INSERT OR IGNORE guarantees idempotency via UNIQUE(employee_id, year, month)
    // and never overwrites an existing CALCULATED, APPROVED, PARTIALLY_PAID, or PAID entry
    const insertRes = await db
      .prepare(
        `INSERT OR IGNORE INTO payroll_entries (
          id, payroll_run_id, employee_id, year, month, status,
          calendar_days, payable_days, present_days, paid_leave_days, unpaid_leave_days,
          half_days, holiday_days, weekly_off_days, other_paid_days,
          monthly_gross_paise, basic_paise, da_paise, hra_paise, other_allowances_paise,
          daily_salary_paise, unpaid_deduction_paise, earned_gross_paise,
          pf_mode, pf_wage_paise, employee_pf_paise, employer_pf_paise,
          esi_applicable, employee_esi_paise, employer_esi_paise,
          professional_tax_paise, advance_recovery_paise, other_deductions_paise,
          total_deductions_paise, net_payable_paise, paid_amount_paise, balance_paise,
          calculation_snapshot_json
        ) VALUES (
          ?, ?, ?, ?, ?, 'CALCULATED',
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, 0, ?,
          ?
        )`,
      )
      .bind(
        entryId,
        runId,
        config.employeeId,
        year,
        month,
        result.calendarDays,
        result.payableDays,
        result.presentDays,
        result.paidLeaveDays,
        result.unpaidLeaveDays,
        result.halfDays,
        result.holidayDays,
        result.weeklyOffDays,
        result.otherPaidDays,
        result.monthlyGrossPaise,
        result.basicPaise,
        result.daPaise,
        result.hraPaise,
        result.otherAllowancesPaise,
        result.dailySalaryPaise,
        result.unpaidDeductionPaise,
        result.earnedGrossPaise,
        result.pfMode,
        result.pfWagePaise,
        result.employeePfPaise,
        result.employerPfPaise,
        result.esiApplicable ? 1 : 0,
        result.employeeEsiPaise,
        result.employerEsiPaise,
        result.professionalTaxPaise,
        result.advanceRecoveryPaise,
        result.otherDeductionsPaise,
        result.totalDeductionsPaise,
        result.netPayablePaise,
        result.netPayablePaise,
        snapshot,
      )
      .run();

    if ((insertRes.meta?.changes ?? 0) > 0) {
      insertedCount++;
    }
  }

  if (insertedCount > 0) {
    const totals = await db
      .prepare(
        `SELECT
          COUNT(*) AS totalEmployees,
          COALESCE(SUM(earned_gross_paise), 0) AS totalGrossPaise,
          COALESCE(SUM(total_deductions_paise), 0) AS totalDeductionsPaise,
          COALESCE(SUM(net_payable_paise), 0) AS totalNetPaise,
          COALESCE(SUM(paid_amount_paise), 0) AS totalPaidPaise
        FROM payroll_entries
        WHERE payroll_run_id = ?`,
      )
      .bind(runId)
      .first<any>();

    await db
      .prepare(
        `UPDATE payroll_runs SET
          total_gross_paise = ?,
          total_deductions_paise = ?,
          total_net_paise = ?,
          total_paid_paise = ?,
          total_employees = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      )
      .bind(
        Number(totals.totalGrossPaise),
        Number(totals.totalDeductionsPaise),
        Number(totals.totalNetPaise),
        Number(totals.totalPaidPaise),
        Number(totals.totalEmployees),
        runId,
      )
      .run();

    await db
      .prepare(
        "INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json) VALUES (?, 'PAYROLL_RUN', ?, 'AUTO_CALCULATED', ?, ?)",
      )
      .bind(crypto.randomUUID(), runId, user.id, JSON.stringify({ year, month, count: insertedCount }))
      .run();
  }

  return insertedCount;
}

async function getPayrollSummaryData(db: D1Database, year: number, month: number, automated: boolean) {
  const run = await db
    .prepare("SELECT * FROM payroll_runs WHERE year = ? AND month = ?")
    .bind(year, month)
    .first<any>();

  const stats = await db
    .prepare(
      `SELECT
        COUNT(*) AS totalEmployees,
        COALESCE(SUM(earned_gross_paise), 0) AS totalEarnedGrossPaise,
        COALESCE(SUM(total_deductions_paise), 0) AS totalDeductionsPaise,
        COALESCE(SUM(net_payable_paise), 0) AS totalNetPayablePaise,
        COALESCE(SUM(paid_amount_paise), 0) AS totalPaidPaise,
        COALESCE(SUM(balance_paise), 0) AS totalBalancePaise,
        COALESCE(SUM(employee_pf_paise), 0) AS totalEmployeePfPaise,
        COALESCE(SUM(employer_pf_paise), 0) AS totalEmployerPfPaise,
        COALESCE(SUM(employee_esi_paise), 0) AS totalEmployeeEsiPaise,
        COALESCE(SUM(employer_esi_paise), 0) AS totalEmployerEsiPaise,
        COALESCE(SUM(professional_tax_paise), 0) AS totalProfessionalTaxPaise,
        SUM(CASE WHEN status = 'DRAFT' THEN 1 ELSE 0 END) AS countDraft,
        SUM(CASE WHEN status = 'CALCULATED' THEN 1 ELSE 0 END) AS countCalculated,
        SUM(CASE WHEN status = 'APPROVED' THEN 1 ELSE 0 END) AS countApproved,
        SUM(CASE WHEN status = 'PARTIALLY_PAID' THEN 1 ELSE 0 END) AS countPartiallyPaid,
        SUM(CASE WHEN status = 'PAID' THEN 1 ELSE 0 END) AS countPaid
      FROM payroll_entries pe
      WHERE pe.year = ? AND pe.month = ? AND (
        pe.status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID') OR
        COALESCE((
          SELECT CASE WHEN json_extract(metadata, '$.mode') = 'AUTOMATED' OR json_extract(metadata, '$.datedCalendar') = 1
            THEN json_extract(metadata, '$.unresolvedDays') = 0 AND completion_status = 'COMPLETE'
            ELSE 1 END
          FROM (SELECT completion_status, CASE WHEN json_valid(attendance_breakdown_json) THEN attendance_breakdown_json END AS metadata
            FROM payroll_attendance WHERE employee_id = pe.employee_id AND year = pe.year AND month = pe.month)
        ), NOT ?)
      )`,
    )
    .bind(year, month, automated ? 1 : 0)
    .first<any>();

  return {
    year,
    month,
    runStatus: run?.status ?? "NONE",
    runId: run?.id ?? null,
    totalEmployees: Number(stats?.totalEmployees ?? 0),
    totalGrossPaise: Number(stats?.totalEarnedGrossPaise ?? 0),
    totalDeductionsPaise: Number(stats?.totalDeductionsPaise ?? 0),
    totalNetPaise: Number(stats?.totalNetPayablePaise ?? 0),
    totalPaidPaise: Number(stats?.totalPaidPaise ?? 0),
    totalBalancePaise: Number(stats?.totalBalancePaise ?? 0),
    statutoryTotals: {
      employeePfPaise: Number(stats?.totalEmployeePfPaise ?? 0),
      employerPfPaise: Number(stats?.totalEmployerPfPaise ?? 0),
      employeeEsiPaise: Number(stats?.totalEmployeeEsiPaise ?? 0),
      employerEsiPaise: Number(stats?.totalEmployerEsiPaise ?? 0),
      professionalTaxPaise: Number(stats?.totalProfessionalTaxPaise ?? 0),
    },
    statusCounts: {
      draft: Number(stats?.countDraft ?? 0),
      calculated: Number(stats?.countCalculated ?? 0),
      approved: Number(stats?.countApproved ?? 0),
      partiallyPaid: Number(stats?.countPartiallyPaid ?? 0),
      paid: Number(stats?.countPaid ?? 0),
    },
  };
}

// Monthly payroll listing (automatically calculates missing payroll for current/past months and includes all regular employees)
payrollRoutes.get("/records", async (context) => {
  const [year, month] = selectedPeriod(context.req.query("year"), context.req.query("month")).split("-").map(Number) as [number, number];
  const statusFilter = context.req.query("status");
  const user = context.get("user");
  const db = context.env.DB;

  const settings = await getPeriodPayrollSettings(db, payrollMonth(year, month));
  const automatedPayroll = Boolean(settings.automatedPayrollEnabled);
  const mayProcessDrafts = user.permissions.includes("payroll.drafts");
  const workflow = automatedPayroll || !mayProcessDrafts
    ? await readPayrollAttendanceWorkflow(db, year, month, await getActivePlan(context))
    : await syncMonthDailyAttendanceIfPresent(db, year, month, user.id, await getActivePlan(context), true, false);
  if (!automatedPayroll && mayProcessDrafts) await ensureMissingPayrollCalculated(db, user, year, month, settings, workflow, await getActivePlan(context));
  const draftReadiness = automatedPayroll ? await loadPayrollDraftReadiness(db, { year, month }, settings, await getActivePlan(context)) : [];
  const readinessByEmployee = new Map(draftReadiness.map((candidate) => [candidate.employeeId, candidate]));
  const isFuturePeriod = isFuturePayrollPeriod(year, month);

  const period = payrollMonth(year, month);
  const query = `${periodSalary}
    SELECT
      e.id AS employeeId,
      e.employee_code AS employeeCode,
      e.designation,
      e.salary_paise AS employeeSalaryPaise,
      u.display_name AS fullName,
      u.is_active AS isActive,
      COALESCE(d.name, u.department) AS department,
      c.id AS configId,
      c.effective_date AS configEffectiveDate,
      c.monthly_gross_paise AS configGrossPaise,
      c.payroll_status AS configPayrollStatus,
      c.pf_mode AS configPfMode,
      c.esi_mode AS configEsiMode,
      c.pt_applicable AS configPtApplicable,
      pe.id AS entryId,
      pe.payroll_run_id AS payrollRunId,
      pe.year,
      pe.month,
      pe.status AS entryStatus,
      pe.monthly_gross_paise AS entryMonthlyGrossPaise,
      pe.earned_gross_paise AS earnedGrossPaise,
      pe.pf_mode AS pfMode,
      pe.employee_pf_paise AS employeePfPaise,
      pe.esi_applicable AS esiApplicable,
      pe.employee_esi_paise AS employeeEsiPaise,
      pe.professional_tax_paise AS professionalTaxPaise,
      pe.total_deductions_paise AS totalDeductionsPaise,
      pe.net_payable_paise AS netPayablePaise,
      pe.paid_amount_paise AS paidAmountPaise,
      pe.balance_paise AS balancePaise,
      pe.calendar_days AS calendarDays,
      pe.payable_days AS payableDays,
      pe.unpaid_leave_days AS unpaidLeaveDays,
      pe.calculation_snapshot_json AS calculationSnapshotJson,
      (SELECT MAX(payment_date) FROM payroll_payments WHERE payroll_entry_id = pe.id) AS lastPaymentDate
    FROM employees e
    JOIN users u ON u.id = e.user_id
    LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN period_salary c ON c.employee_id = e.id
    LEFT JOIN payroll_entries pe ON pe.employee_id = e.id AND pe.year = ? AND pe.month = ?
    WHERE (u.is_active = 1 OR pe.id IS NOT NULL)
    ORDER BY u.display_name ASC
  `;

  const [rows, summary, attByEmp] = await Promise.all([
    db.prepare(query).bind(period, period, year, month).all<any>(),
    getPayrollSummaryData(db, year, month, workflow.automated),
    loadMonthlyPayrollAttendance(db, year, month),
  ]);

  const allItems = (rows.results ?? []).map((row) => {
    const hasConfig = Boolean(row.configId && row.configEffectiveDate !== BASE_SALARY_DATE);
    const att = attByEmp.get(row.employeeId);
    const locked = ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(row.entryStatus);
    const monthly = resolveMonthlyPayrollAttendance(att, { employeeId: row.employeeId, year, month },
      { ...workflow, automated: workflow.automated && !locked });
    const blocked = !automatedPayroll && !locked && monthly.blocked;
    const candidate = readinessByEmployee.get(row.employeeId);
    const readiness = candidate ? {
      ready: candidate.ready,
      reasons: candidate.reasons,
      needsRecalculation: Boolean(row.entryId && candidate.ready && !draftInputsMatch(candidate)),
    } : null;
    const hasPayrollRecord = Boolean(row.entryId) && !blocked;
    const previewAttendance = candidate?.inputs.attendanceSnapshot;
    const attendanceBreakdown = previewAttendance?.breakdown ?? monthly.breakdown;
    const attendanceCompletionStatus = candidate && !locked
      ? candidate.reasons.some(({ code }) => code === "ATTENDANCE_INCOMPLETE" || code === "UNRESOLVED_PUNCHES") ? "INCOMPLETE" : "COMPLETE"
      : att?.completion_status ?? "INCOMPLETE";

    if (!hasPayrollRecord) {
      const configuredGross =
        row.configGrossPaise != null
          ? Number(row.configGrossPaise)
          : row.employeeSalaryPaise != null
            ? Number(row.employeeSalaryPaise)
            : null;

      let status = "NEEDS_CONFIGURATION";
      let configurationIssue = "Monthly gross salary is not configured";

      if (readiness) {
        status = readiness.ready ? "READY_TO_GENERATE" : "PAYROLL_NOT_READY";
        configurationIssue = readiness.reasons[0]?.message ?? "Ready to generate a payroll draft";
      } else if (isFuturePeriod) {
        status = "FUTURE_PERIOD";
        configurationIssue = "Future payroll period — automatic calculation runs for current and past months";
      } else if (row.configPayrollStatus === "INACTIVE") {
        status = "NEEDS_CONFIGURATION";
        configurationIssue = "Employee payroll status is set to Inactive";
      } else if (blocked && configuredGross && configuredGross > 0) {
        status = "ATTENDANCE_INCOMPLETE";
        configurationIssue = "Resolve automated attendance before calculating payroll";
      } else if (!configuredGross || configuredGross <= 0) {
        status = "NEEDS_CONFIGURATION";
        configurationIssue = "Monthly salary is not set in User Management or Payroll Configuration";
      }

      return {
        id: `uncalc-${row.employeeId}`,
        entryId: null,
        payrollRunId: null,
        employeeId: row.employeeId,
        employeeCode: row.employeeCode,
        fullName: row.fullName,
        designation: row.designation ?? null,
        department: row.department ?? null,
        year,
        month,
        hasPayrollRecord: false,
        readiness,
        hasConfig,
        status,
        configurationIssue,
        monthlyGrossPaise: configuredGross,
        earnedGrossPaise: null,
        pfMode: row.configPfMode ?? null,
        employeePfPaise: null,
        esiApplicable: null,
        employeeEsiPaise: null,
        professionalTaxPaise: null,
        totalDeductionsPaise: null,
        originalNetPayablePaise: null,
        netPayableAdjustmentPaise: 0,
        adjustmentReason: null,
        adjustedByName: null,
        adjustedAt: null,
        netPayablePaise: null,
        paidAmountPaise: 0,
        balancePaise: null,
        calendarDays: null,
        payableDays: null,
        unpaidLeaveDays: null,
        hasAttendance: Boolean(previewAttendance ?? att),
        attendanceCompletionStatus,
        attendanceBreakdown,
        pendingOvertimeCount: readiness ? readiness.reasons.find(({ code }) => code === "OVERTIME_APPROVAL_PENDING")?.count ?? 0 : pendingPayrollOvertime(monthly.breakdown, settings, row.employeeId),
        overtimeAmountPaise: null,
        absentDays: Number(att?.absent_days ?? 0),
        halfDays: Number(att?.half_days ?? 0),
        overtimeMinutes: Number(att?.overtime_minutes ?? 0),
        lastPaymentDate: null,
        calculationSnapshotJson: null,
      };
    }

    let snapshot: any = null;
    if (row.calculationSnapshotJson) {
      try {
        snapshot = JSON.parse(row.calculationSnapshotJson);
      } catch {
        snapshot = null;
      }
    }
    const calculatedNet = Math.max(
      0,
      Number(row.earnedGrossPaise ?? 0) - Number(row.totalDeductionsPaise ?? 0),
    );
    const originalNetPayablePaise = Number(
      snapshot?.originalNetPayablePaise ??
        snapshot?.breakdown?.netPayablePaise ?? snapshot?.result?.netPayablePaise ??
        calculatedNet,
    );
    const netPayablePaise = Number(row.netPayablePaise ?? 0);
    const netPayableAdjustmentPaise = netPayablePaise - originalNetPayablePaise;

    return {
      id: row.entryId,
      entryId: row.entryId,
      payrollRunId: row.payrollRunId,
      employeeId: row.employeeId,
      employeeCode: row.employeeCode,
      fullName: row.fullName,
      designation: row.designation ?? null,
      department: row.department ?? null,
      year: Number(row.year ?? year),
      month: Number(row.month ?? month),
      hasPayrollRecord: true,
      readiness,
      hasConfig,
      status: row.entryStatus,
      configurationIssue: null,
      monthlyGrossPaise: Number(row.entryMonthlyGrossPaise ?? 0),
      earnedGrossPaise: Number(row.earnedGrossPaise ?? 0),
      pfMode: row.pfMode,
      employeePfPaise: Number(row.employeePfPaise ?? 0),
      esiApplicable: row.esiApplicable,
      employeeEsiPaise: Number(row.employeeEsiPaise ?? 0),
      professionalTaxPaise: Number(row.professionalTaxPaise ?? 0),
      totalDeductionsPaise: Number(row.totalDeductionsPaise ?? 0),
      originalNetPayablePaise,
      netPayableAdjustmentPaise,
      adjustmentReason: snapshot?.latestAdjustment?.reason ?? null,
      adjustedByName: snapshot?.latestAdjustment?.adjustedByName ?? null,
      adjustedAt: snapshot?.latestAdjustment?.adjustedAt ?? null,
      netPayablePaise,
      paidAmountPaise: Number(row.paidAmountPaise ?? 0),
      balancePaise: Number(row.balancePaise ?? 0),
      calendarDays: Number(row.calendarDays ?? 0),
      payableDays: Number(row.payableDays ?? 0),
      unpaidLeaveDays: Number(row.unpaidLeaveDays ?? 0),
      hasAttendance: Boolean(previewAttendance ?? att),
      attendanceCompletionStatus,
      attendanceBreakdown,
      pendingOvertimeCount: readiness ? readiness.reasons.find(({ code }) => code === "OVERTIME_APPROVAL_PENDING")?.count ?? 0 : locked ? 0 : pendingPayrollOvertime(monthly.breakdown, settings, row.employeeId),
      overtimeAmountPaise: Number(snapshot?.breakdown?.overtimeAmountPaise ?? snapshot?.result?.overtimeAmountPaise ?? 0),
      absentDays: Number(att?.absent_days ?? 0),
      halfDays: Number(att?.half_days ?? 0),
      overtimeMinutes: Number(att?.overtime_minutes ?? 0),
      lastPaymentDate: row.lastPaymentDate ?? null,
      calculationSnapshotJson: row.calculationSnapshotJson ?? null,
    };
  });

  const items =
    statusFilter && statusFilter !== "ALL"
      ? allItems.filter((item) => item.status === statusFilter)
      : allItems;

  return context.json({
    year,
    month,
    isFuturePeriod,
    canRecordSalaryAdvances: usesCompanyWalletForSpending(context.env, user) && user.permissions.includes("payroll.payments.record"),
    items,
    summary,
    totalRegularEmployees: allItems.length,
    calculatedEmployeesCount: allItems.filter((item) => item.hasPayrollRecord).length,
    settings,
    draftReadiness: automatedPayroll ? {
      readyToGenerate: draftReadiness.filter((row) => row.ready && !row.entryId).length,
      exceptions: draftReadiness.filter((row) => !row.ready && !row.reasons.some(({ code }) => code === "PAYROLL_LOCKED")).length,
      needsRecalculation: allItems.filter((item) => item.readiness?.needsRecalculation).length,
    } : null,
  });
});

// Monthly payroll summary statistics
payrollRoutes.get("/summary", async (context) => {
  const year = Number(context.req.query("year") || new Date().getFullYear());
  const month = Number(context.req.query("month") || new Date().getMonth() + 1);
  const db = context.env.DB;

  const summary = await getPayrollSummaryData(db, year, month, await payrollAutomationActive(db, await getActivePlan(context)));
  return context.json(summary);
});

const approvalReasonSchema = z.object({ reason: z.string().trim().max(500).nullish() });

async function getApprovalReason(context: Context<AppBindings>) {
  const body = await context.req.text();
  if (!body.trim()) return null;
  try {
    return approvalReasonSchema.parse(JSON.parse(body)).reason || null;
  } catch {
    throw new ApiError(422, "INVALID_APPROVAL_REASON", "Approval reason must be at most 500 characters");
  }
}

type ApprovalEntry = {
  id: string;
  payroll_run_id: string;
  employee_id: string;
  full_name: string;
  net_payable_paise: number;
  calculation_snapshot_json: string | null;
};

async function validatePayrollApproval(
  db: D1Database,
  year: number,
  month: number,
  entries: ApprovalEntry[],
  settings: Awaited<ReturnType<typeof getPeriodPayrollSettings>>,
  plan: PlanValidationResult,
) {
  if (!entries.length) return;
  if (await hasOvertimeSessions(db) && await db.prepare(`SELECT 1 FROM employee_overtime_sessions ot
    JOIN employee_attendance_records ear ON ear.id = ot.attendance_id
    WHERE ot.ended_at IS NULL AND substr(ear.attendance_date, 1, 7) = ?
      AND ot.employee_id IN (SELECT value FROM json_each(?)) LIMIT 1`)
    .bind(payrollMonth(year, month).slice(0, 7), JSON.stringify(entries.map(({ employee_id }) => employee_id))).first()) {
    throw new ApiError(409, "OVERTIME_CHECKOUT_REQUIRED", "Record the actual end time of unfinished overtime before approving payroll.");
  }
  const owned = await db.prepare(`SELECT e.full_name AS name FROM employee_salary_settlement_periods period
    JOIN employees e ON e.id = period.employee_id
    WHERE period.salary_year = ? AND period.salary_month = ? AND period.owner <> 'BUSINESS'
      AND period.employee_id IN (SELECT value FROM json_each(?)) LIMIT 1`)
    .bind(year, month, JSON.stringify(entries.map(({ employee_id }) => employee_id))).first<{ name: string }>();
  if (owned) {
    throw new ApiError(409, "SALARY_PERIOD_RECONCILIATION_REQUIRED", `Reconcile the salary period for ${owned.name} before approving Business Payroll.`);
  }
  if (settings.automatedPayrollEnabled) {
    const ids = entries.map(({ employee_id }) => employee_id);
    const readiness = await loadPayrollDraftReadiness(db, { year, month }, settings, plan, ids);
    requireReadyDraftApproval(readiness, ids);
    const snapshots = new Map(readiness.map((row) => [row.entryId, row.entrySnapshot]));
    if (entries.some((entry) => snapshots.get(entry.id) !== entry.calculation_snapshot_json)) {
      throw new ApiError(409, "PAYROLL_DRAFT_CHANGED", "A draft changed during approval. Refresh payroll and try again");
    }
    for (const candidate of readiness) {
      const snapshot = readApprovalSnapshot(candidate.entrySnapshot);
      const expected = calculateEmployeeSalary(candidate.inputs.configSnapshot, candidate.inputs.attendanceSnapshot, settings, year, month);
      if (!matchesCalculation(snapshot?.breakdown ?? snapshot?.result, expected)) {
        throw new ApiError(409, "PAYROLL_RECALCULATION_REQUIRED", `Recalculate the payroll draft for ${candidate.fullName} before approving.`);
      }
    }
  } else {
    const { automated, hasDailyRecords } = await readPayrollAttendanceWorkflow(db, year, month, plan);
    const aggregates = !hasDailyRecords && !automated ? await loadMonthlyPayrollAttendance(db, year, month) : undefined;
    const periodStart = payrollMonth(year, month);
    for (const entry of entries) {
      const employeeId = entry.employee_id;
      let row: MonthlyPayrollAttendanceRow | undefined;
      let usesDaily = false;
      if (hasDailyRecords || automated) {
        const source = await readEmployeeMonthlyPayrollAttendance(db, employeeId, year, month, plan);
        if (source.manualAggregateOverlap) {
          throw new ApiError(400, "ATTENDANCE_INCOMPLETE", `Resolve the overlap between the saved attendance totals and daily records for ${entry.full_name}.`);
        }
        usesDaily = source.hasDailyRecords || source.automatedCalendar;
        row = usesDaily ? source.attendance : source.existingAtt ?? undefined;
      } else {
        row = aggregates?.get(employeeId);
      }
      const monthly = resolveMonthlyPayrollAttendance(row, { employeeId, year, month }, { automated, hasDailyRecords });
      if (monthly.blocked || (usesDaily && row?.completion_status !== "COMPLETE")) {
        throw new ApiError(400, "ATTENDANCE_INCOMPLETE", `Resolve attendance for ${entry.full_name} before approving payroll.`);
      }
      if (pendingPayrollOvertime(monthly.breakdown, settings, employeeId) > 0) {
        throw new ApiError(400, "OVERTIME_APPROVAL_PENDING", `Resolve overtime reviews and confirm the statutory wage basis for ${entry.full_name} before approving payroll.`);
      }
      const config = await getPeriodSalary(db, employeeId, periodStart);
      const snapshot = readApprovalSnapshot(entry.calculation_snapshot_json);
      const saved = snapshot?.breakdown ?? snapshot?.result;
      const expected = config ? calculateEmployeeSalary(config, monthly.attendance, settings, year, month) : null;
      const fineIssue = expected && approvedAttendanceFineIssue(monthly.attendance, expected);
      if (fineIssue) throw new ApiError(409, "ATTENDANCE_FINE_REVIEW_REQUIRED", fineIssue);
      if (!saved || !expected || config?.payrollStatus !== "ACTIVE" || !config.monthlyGrossPaise ||
          snapshot?.settingsSnapshot?.versionId !== settings.versionId ||
          snapshot?.configSnapshot?.versionId !== config.versionId ||
          !matchesCalculation(saved, expected)) {
        throw new ApiError(409, "PAYROLL_RECALCULATION_REQUIRED", `Recalculate the payroll draft for ${entry.full_name} before approving.`);
      }
    }
  }

  for (const entry of entries) {
    const snapshot = readApprovalSnapshot(entry.calculation_snapshot_json);
    const calculated = snapshot?.breakdown ?? snapshot?.result;
    const expectedNet = snapshot?.latestAdjustment?.revisedNetPayablePaise ?? calculated?.netPayablePaise;
    if (!Number.isSafeInteger(entry.net_payable_paise) || entry.net_payable_paise < 0 || expectedNet !== entry.net_payable_paise) {
      throw new ApiError(409, "PAYROLL_RECALCULATION_REQUIRED", `Review and recalculate the payable amount for ${entry.full_name} before approving.`);
    }
  }
}

function matchesCalculation(saved: Record<string, unknown> | undefined, result: ReturnType<typeof calculateEmployeeSalary>) {
  return Boolean(saved && Object.entries(result).every(([key, value]) => JSON.stringify(saved[key]) === JSON.stringify(value)));
}

function readApprovalSnapshot(json: string | null) {
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function statutoryWageOverrideIds(settings: PayrollSettingsData) {
  return JSON.stringify((settings.overtimePaymentRules?.employeeOverrides ?? [])
    .filter((override) => override.statutoryOrdinaryHourlyPaise)
    .map((override) => override.employeeId));
}

const approvalEntries = `SELECT pe.id, pe.payroll_run_id, pe.employee_id, e.full_name, pe.net_payable_paise,
  pe.calculation_snapshot_json, pe.year, pe.month, pe.status
  FROM payroll_entries pe JOIN employees e ON e.id = pe.employee_id`;

function approvalWriteGuard(alias: "pe" | "candidate", settings: PayrollSettingsData) {
  const invalid = [
    `${alias}.paid_amount_paise <> 0`,
    `${alias}.balance_paise <> ${alias}.net_payable_paise`,
    ...(settings.automatedPayrollEnabled ? [unresolvedDraftInputsExist(alias)] : []),
    pendingPayrollOvertimeExists(alias, settings),
  ];
  return `NOT (${invalid.join(" OR ")})`;
}

async function recordedPayrollEvent(db: D1Database, eventId: string) {
  return Boolean(await db.prepare("SELECT 1 FROM payroll_audit_logs WHERE id = ?").bind(eventId).first());
}

const payrollRevisionMatches = "(SELECT revision FROM payroll_approval_revision WHERE id = 1) = ?";

async function readApprovalRevision(db: D1Database) {
  const revision = await db.prepare("SELECT revision FROM payroll_approval_revision WHERE id = 1").first<number>("revision");
  if (revision == null) throw new Error("Missing payroll approval revision");
  return revision;
}

// Approve monthly payroll run.
payrollRoutes.post("/runs/:runId/approve", requirePermission("payroll.approve"), async (context) => {
  const runId = context.req.param("runId");
  const { id: actorId } = context.get("user");
  const reason = await getApprovalReason(context);
  const db = context.env.DB;
  const revision = await readApprovalRevision(db);
  const run = await db.prepare("SELECT status, year, month FROM payroll_runs WHERE id = ?")
    .bind(runId).first<{ status: string; year: number; month: number }>();
  if (!run) throw new ApiError(404, "RUN_NOT_FOUND", "Payroll run not found");
  if (run.status === "APPROVED" || run.status === "PAID") return context.json({ success: true });

  const settings = await getPeriodPayrollSettings(db, payrollMonth(run.year, run.month));
  const drafts = await db.prepare(`${approvalEntries} WHERE pe.payroll_run_id = ? AND pe.status IN ('DRAFT', 'CALCULATED')`)
    .bind(runId).all<ApprovalEntry>();
  const entries = drafts.results ?? [];
  assertIndependentEmploymentAction(context.get("user"), ...entries.map(({ employee_id }) => employee_id));
  await validatePayrollApproval(db, run.year, run.month, entries, settings, await getActivePlan(context));

  const expected = JSON.stringify(entries.map((entry) => [entry.id, entry.calculation_snapshot_json, entry.net_payable_paise]));
  const auditId = crypto.randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json)
      SELECT ?, 'PAYROLL_RUN', r.id, 'APPROVED', ?,
        json_object('reason', ?, 'approvedAt', CURRENT_TIMESTAMP,
          'amountPaise', (SELECT COALESCE(SUM(pe.net_payable_paise), 0) FROM payroll_entries pe
            WHERE pe.payroll_run_id = r.id AND pe.status IN ('DRAFT', 'CALCULATED')),
          'entryCount', ?)
      FROM payroll_runs r WHERE r.id = ? AND r.status IN ('DRAFT', 'CALCULATED', 'PARTIALLY_PAID')
        AND ${payrollRevisionMatches}
        AND EXISTS (SELECT 1 FROM payroll_entries pe WHERE pe.payroll_run_id = r.id)
        AND (r.status <> 'PARTIALLY_PAID' OR ? > 0)
        AND (SELECT COUNT(*) FROM payroll_entries pe WHERE pe.payroll_run_id = r.id
          AND pe.status IN ('DRAFT', 'CALCULATED')) = ?
        AND NOT EXISTS (
          SELECT 1 FROM payroll_entries candidate WHERE candidate.payroll_run_id = r.id
            AND candidate.status IN ('DRAFT', 'CALCULATED') AND (
              NOT (${approvalWriteGuard("candidate", settings)})
              OR NOT EXISTS (SELECT 1 FROM json_each(?) expected
                WHERE json_extract(expected.value, '$[0]') = candidate.id
                  AND json_extract(expected.value, '$[1]') IS candidate.calculation_snapshot_json
                  AND json_extract(expected.value, '$[2]') = candidate.net_payable_paise)
            )
        )`).bind(auditId, actorId, reason, entries.length, runId, revision, entries.length, entries.length, statutoryWageOverrideIds(settings), expected),
    db.prepare(`UPDATE payroll_entries SET status = 'APPROVED', updated_at = CURRENT_TIMESTAMP
      WHERE payroll_run_id = ? AND status IN ('DRAFT', 'CALCULATED')
        AND EXISTS (SELECT 1 FROM payroll_audit_logs WHERE id = ?)`).bind(runId, auditId),
    db.prepare(`UPDATE payroll_runs SET approved_by = ?, approved_at = CURRENT_TIMESTAMP
      WHERE id = ? AND EXISTS (SELECT 1 FROM payroll_audit_logs WHERE id = ?)`).bind(actorId, runId, auditId),
    refreshPayrollRun(db, runId, auditId),
  ]);

  if (!await recordedPayrollEvent(db, auditId)) {
    const remaining = await db.prepare(`SELECT 1 FROM payroll_entries WHERE payroll_run_id = ?
      AND status IN ('DRAFT', 'CALCULATED') LIMIT 1`).bind(runId).first();
    if (remaining || (entries.length === 0 && run.status !== "PARTIALLY_PAID")) {
      throw new ApiError(409, "PAYROLL_DRAFT_CHANGED", "Payroll drafts or their readiness changed. Refresh payroll and try again.");
    }
  }
  return context.json({ success: true });
});

// Approve an individual payroll entry.
payrollRoutes.post("/entries/:entryId/approve", requirePermission("payroll.approve"), async (context) => {
  const entryId = context.req.param("entryId");
  const { id: actorId } = context.get("user");
  const reason = await getApprovalReason(context);
  const db = context.env.DB;
  const revision = await readApprovalRevision(db);
  const entry = await db.prepare(`${approvalEntries} WHERE pe.id = ?`)
    .bind(entryId).first<ApprovalEntry & { year: number; month: number; status: string }>();
  if (!entry) throw new ApiError(404, "ENTRY_NOT_FOUND", "Payroll entry not found");
  assertIndependentEmploymentAction(context.get("user"), entry.employee_id);
  const alreadyFinalized = (status: string) => ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(status);
  if (alreadyFinalized(entry.status)) return context.json({ success: true });

  const settings = await getPeriodPayrollSettings(db, payrollMonth(entry.year, entry.month));
  await validatePayrollApproval(db, entry.year, entry.month, [entry], settings, await getActivePlan(context));
  const auditId = crypto.randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json)
      SELECT ?, 'PAYROLL_ENTRY', pe.id, 'APPROVED', ?,
        json_object('reason', ?, 'approvedAt', CURRENT_TIMESTAMP, 'amountPaise', pe.net_payable_paise)
      FROM payroll_entries pe WHERE pe.id = ? AND pe.status IN ('DRAFT', 'CALCULATED')
        AND pe.calculation_snapshot_json IS ? AND pe.net_payable_paise = ? AND ${payrollRevisionMatches}
        AND ${approvalWriteGuard("pe", settings)}`)
      .bind(auditId, actorId, reason, entryId, entry.calculation_snapshot_json, entry.net_payable_paise, revision, statutoryWageOverrideIds(settings)),
    db.prepare(`UPDATE payroll_entries SET status = 'APPROVED', updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND EXISTS (SELECT 1 FROM payroll_audit_logs WHERE id = ?)`).bind(entryId, auditId),
    ...(settings.automatedPayrollEnabled ? [refreshPayrollRun(db, entry.payroll_run_id, auditId)] : []),
  ]);
  if (!await recordedPayrollEvent(db, auditId)) {
    const current = await db.prepare("SELECT status FROM payroll_entries WHERE id = ?").bind(entryId).first<string>("status");
    if (!current || !alreadyFinalized(current)) {
      throw new ApiError(409, "PAYROLL_DRAFT_CHANGED", "The draft or its readiness changed. Refresh payroll and try again.");
    }
  }
  return context.json({ success: true });
});

// Authorized adjustment of an employee's Net Payable amount
payrollRoutes.patch("/entries/:entryId/net-payable", requirePermission("payroll.approve"), async (context) => {
  const entryId = context.req.param("entryId");
  const input = await parseJson(context, payrollNetPayableAdjustmentSchema);
  const user = context.get("user");
  const db = context.env.DB;

  const entry = await db
    .prepare(
      `SELECT pe.*, e.employee_code, u.display_name
       FROM payroll_entries pe
       JOIN employees e ON e.id = pe.employee_id
       JOIN users u ON u.id = e.user_id
       WHERE pe.id = ?`,
    )
    .bind(entryId)
    .first<any>();

  if (!entry) {
    throw new ApiError(404, "ENTRY_NOT_FOUND", "Payroll entry not found");
  }

  assertIndependentEmploymentAction(user, entry.employee_id);
  if (entry.status === "PAID") {
    throw new ApiError(
      400,
      "ENTRY_ALREADY_PAID",
      "Fully paid payroll entries cannot be directly edited without a separate authorized correction process.",
    );
  }

  const paidAmountPaise = Number(entry.paid_amount_paise ?? 0);
  const revisedNetPayablePaise = Number(input.netPayablePaise);

  if (revisedNetPayablePaise < paidAmountPaise) {
    throw new ApiError(
      400,
      "BELOW_PAID_AMOUNT",
      `Revised Net Payable (${formatInr(revisedNetPayablePaise)}) cannot be lower than the amount already paid (${formatInr(paidAmountPaise)}).`,
    );
  }

  let snapshot: Record<string, any> = {};
  if (entry.calculation_snapshot_json) {
    try {
      const parsed = JSON.parse(entry.calculation_snapshot_json);
      if (parsed && typeof parsed === "object") {
        snapshot = parsed;
      }
    } catch {
      snapshot = {};
    }
  }

  const calculatedNet = Math.max(
    0,
    Number(entry.earned_gross_paise ?? 0) - Number(entry.total_deductions_paise ?? 0),
  );
  const originalNetPayablePaise = Number(
    snapshot.originalNetPayablePaise ??
      snapshot.breakdown?.netPayablePaise ??
      calculatedNet,
  );
  const previousNetPayablePaise = Number(entry.net_payable_paise ?? 0);
  const differenceFromOriginalPaise = revisedNetPayablePaise - originalNetPayablePaise;
  const differenceFromPreviousPaise = revisedNetPayablePaise - previousNetPayablePaise;

  const newBalancePaise = Math.max(0, revisedNetPayablePaise - paidAmountPaise);
  const nextStatus =
    paidAmountPaise > 0 && newBalancePaise === 0
      ? "PAID"
      : paidAmountPaise > 0
      ? "PARTIALLY_PAID"
      : entry.status;

  const adjustedAt = new Date().toISOString();
  const adjustmentRecord = {
    originalNetPayablePaise,
    previousNetPayablePaise,
    revisedNetPayablePaise,
    differenceFromOriginalPaise,
    differenceFromPreviousPaise,
    reason: input.reason,
    adjustedBy: user.id,
    adjustedByName: user.displayName,
    adjustedAt,
    statusBefore: entry.status,
    statusAfter: nextStatus,
  };

  const existingHistory = Array.isArray(snapshot.adjustmentHistory)
    ? snapshot.adjustmentHistory
    : [];

  const updatedSnapshot = {
    ...snapshot,
    originalNetPayablePaise,
    latestAdjustment: adjustmentRecord,
    adjustmentHistory: [...existingHistory, adjustmentRecord],
  };

  const auditId = crypto.randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json)
      SELECT ?, 'PAYROLL_ENTRY', id, 'NET_PAYABLE_ADJUSTED', ?, ? FROM payroll_entries
      WHERE id = ? AND status = ? AND paid_amount_paise = ? AND net_payable_paise = ?
        AND calculation_snapshot_json IS ?`).bind(auditId, user.id, JSON.stringify(adjustmentRecord),
        entryId, entry.status, paidAmountPaise, previousNetPayablePaise, entry.calculation_snapshot_json ?? null),
    db.prepare(`UPDATE payroll_entries SET net_payable_paise = ?, balance_paise = ?, status = ?,
        calculation_snapshot_json = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND EXISTS (SELECT 1 FROM payroll_audit_logs WHERE id = ?)`)
      .bind(revisedNetPayablePaise, newBalancePaise, nextStatus, JSON.stringify(updatedSnapshot), entryId, auditId),
    db.prepare(`UPDATE payroll_runs AS r SET (total_net_paise, total_paid_paise, status) = (
        SELECT COALESCE(SUM(pe.net_payable_paise), 0), COALESCE(SUM(pe.paid_amount_paise), 0),
          CASE WHEN COUNT(*) = SUM(pe.status = 'PAID') THEN 'PAID'
            WHEN SUM(pe.paid_amount_paise) > 0 THEN 'PARTIALLY_PAID' ELSE r.status END
        FROM payroll_entries pe WHERE pe.payroll_run_id = r.id
      ), updated_at = CURRENT_TIMESTAMP
      WHERE r.id = ? AND EXISTS (SELECT 1 FROM payroll_audit_logs WHERE id = ?)`).bind(entry.payroll_run_id, auditId),
  ]);
  if (!await recordedPayrollEvent(db, auditId)) {
    throw new ApiError(409, "PAYROLL_ENTRY_CHANGED", "The payroll entry changed. Refresh it before adjusting the amount.");
  }

  return context.json({
    success: true,
    entryId,
    originalNetPayablePaise,
    netPayablePaise: revisedNetPayablePaise,
    netPayableAdjustmentPaise: differenceFromOriginalPaise,
    paidAmountPaise,
    balancePaise: newBalancePaise,
    status: nextStatus,
    adjustment: adjustmentRecord,
  });
});

const payrollDisbursementAccess = [requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("payroll.payments.record")] as const;
const payrollAdvanceSchema = z.object({
  amountPaise: z.number().int().positive(),
  paymentDate: z.iso.date(),
  paymentMode: z.enum(["BANK_TRANSFER", "UPI", "CHEQUE", "CASH"]),
  reference: z.string().trim().max(120).default(""),
  notes: z.string().trim().max(500).default(""),
  idempotencyKey: z.uuid(),
});

payrollRoutes.get("/employees/:employeeId/salary-statement", async (context) => {
  const db = context.env.DB;
  const user = context.get("user");
  const employeeId = context.req.param("employeeId");
  const period = selectedPeriod(context.req.query("year"), context.req.query("month"));
  if (!await db.prepare("SELECT 1 FROM employees WHERE id = ?").bind(employeeId).first()) {
    throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found");
  }
  const sharedAdvances = await hasSharedSalaryAdvanceHistory(db);
  const data = await readBusinessSalaryStatement(db, employeeId, period, sharedAdvances);
  const canRecordAdvance = sharedAdvances && ["ADMIN", "SUPER_ADMIN", "OWNER"].includes(user.role) &&
    user.permissions.includes("payroll.payments.record") && usesCompanyWalletForSpending(context.env, user);
  const includePaymentDetails = canRecordAdvance && context.req.query("quote") === "1";
  const [datedSettlement, wallet, currentAdvance] = includePaymentDetails ? await Promise.all([
    hasUnifiedSalarySettlement(db).then(enabled => enabled ? quoteUnifiedSalary(db,employeeId,getKolkataTodayIso()) : null),
    readCompanyWallet(db),
    db.prepare(`SELECT COALESCE(SUM(issued_paise-recovered_paise),0) AS balance
      FROM employee_salary_advance_movements WHERE employee_id = ? AND payment_date <= ?`)
      .bind(employeeId,getKolkataTodayIso()).first<number>("balance"),
  ]) : [null,null,null];
  context.header("Cache-Control", "private, no-store");
  return context.json({ ...data, canRecordAdvance, datedSettlement,
    companyWalletAvailablePaise: wallet?.availablePaise ?? null, currentOutstandingAdvancePaise: currentAdvance });
});

payrollRoutes.get("/employees/:employeeId/salary-advances", ...payrollDisbursementAccess, async (context) => {
  const db = context.env.DB;
  if (!usesCompanyWalletForSpending(context.env, context.get("user")) || !await hasSharedSalaryAdvanceHistory(db)) {
    throw new ApiError(409, "SALARY_WALLET_INACTIVE", "Company Wallet salary advances are unavailable.");
  }
  context.header("Cache-Control", "private, no-store");
  const employeeId = context.req.param("employeeId");
  const [balance, advances] = await Promise.all([
    db.prepare(`SELECT COALESCE(SUM(issued_paise - recovered_paise), 0) AS outstandingAdvancePaise
      FROM employee_salary_advance_movements WHERE employee_id = ?`).bind(employeeId).first<number>("outstandingAdvancePaise"),
    db.prepare(`SELECT id, amount_paise AS amountPaise, payment_date AS paymentDate, reference
      FROM employee_payments WHERE employee_id = ? AND payment_kind = 'ADVANCE'
      ORDER BY payment_date DESC, created_at DESC, id DESC LIMIT 12`).bind(employeeId)
      .all<{ id: string; amountPaise: number; paymentDate: string; reference: string }>(),
  ]);
  return context.json({ outstandingAdvancePaise: balance ?? 0, advances: advances.results });
});

payrollRoutes.post("/employees/:employeeId/salary-advances", ...payrollDisbursementAccess, async (context) => {
  const user = context.get("user");
  const db = context.env.DB;
  if (!usesCompanyWalletForSpending(context.env, user) || !await hasSharedSalaryAdvanceHistory(db)) {
    throw new ApiError(409, "SALARY_WALLET_INACTIVE", "Company Wallet salary advances are unavailable.");
  }
  assertIndependentEmploymentAction(user, context.req.param("employeeId"));
  const input = await parseJson(context, payrollAdvanceSchema);
  const payment = await recordSalaryWalletAdvance(db, { ...input, employeeId: context.req.param("employeeId") }, user.id);
  return context.json({ payment }, payment.replayed ? 200 : 201);
});

// Record a payment against an approved payroll entry
payrollRoutes.post("/payments", ...payrollDisbursementAccess, async (context) => {
  const input = await parseJson(context, payrollPaymentInputSchema);
  const user = context.get("user");
  const db = context.env.DB;

  if (user.role === "ADMIN") {
    const employeeId = await db.prepare("SELECT employee_id FROM payroll_entries WHERE id=?").bind(input.payrollEntryId).first<string>("employee_id");
    assertIndependentEmploymentAction(user, employeeId);
  }
  const commonWallet = usesCompanyWalletForSpending(context.env, user);
  if (commonWallet && input.paymentDate > getKolkataTodayIso()) {
    throw new ApiError(422, "FUTURE_PAYMENT_DATE", "Payment date cannot be in the future.");
  }
  const payment = await recordPayrollPayment(db, input, user.id, commonWallet);
  if (!payment.replayed) {
    try {
      const employeeUserId = await getEmployeeUserId(db, payment.employeeId);
      if (employeeUserId) {
        const monthLabel = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })
          .format(new Date(Date.UTC(payment.year, payment.month - 1, 1)));
        await createNotification(db, {
          userId: employeeUserId,
          type: "PAYROLL_PAID",
          title: "Salary Disbursed",
          message: `Salary of ${formatInr(input.amountPaise)} disbursed for ${monthLabel}.`,
          targetPath: "/payroll",
          dedupeKey: `payroll_paid_${payment.paymentId}`,
        });
      }
    } catch (error) {
      console.error("Failed to deliver payroll payment notification:", error);
    }
  }

  const { paymentId, paidAmountPaise, balancePaise, status, replayed } = payment;
  return context.json({ success: true, paymentId, paidAmountPaise, balancePaise, status, replayed });
});

// Fence an unresolved client key before allowing a replacement payment request.
payrollRoutes.post("/payments/reconcile", ...payrollDisbursementAccess, async (context) => {
  const { payrollEntryId, idempotencyKey } = await parseJson(context, z.object({
    payrollEntryId: z.string().min(1).max(128),
    idempotencyKey: z.string().trim().min(8).max(128),
  }));
  const user = context.get("user");
  if (user.role === "ADMIN") {
    const employeeId = await context.env.DB.prepare("SELECT employee_id FROM payroll_entries WHERE id=?")
      .bind(payrollEntryId).first<string>("employee_id");
    assertIndependentEmploymentAction(user, employeeId);
  }
  context.header("Cache-Control", "private, no-store");
  return context.json(await reconcilePayrollPayment(context.env.DB, payrollEntryId, idempotencyKey));
});

// View payment history for an entry
payrollRoutes.get("/entries/:entryId/payments", async (context) => {
  const entryId = context.req.param("entryId");
  const db = context.env.DB;

  const rows = await db
    .prepare(
      `SELECT p.*, u.display_name AS recorded_by_name
       FROM payroll_payments p
       JOIN users u ON u.id = p.recorded_by
       WHERE p.payroll_entry_id = ?
       ORDER BY p.payment_date DESC, p.created_at DESC`,
    )
    .bind(entryId)
    .all();

  return context.json({ items: rows.results ?? [] });
});

const payrollReportQuery = z.object({
  year: z.coerce.number().int().min(2020).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  employeeId: z.string().min(1).max(128).optional(),
  departmentId: z.string().min(1).max(128).optional(),
  paymentStatus: z.enum(["APPROVED", "PARTIALLY_PAID", "PAID", "OUTSTANDING"]).optional(),
  format: z.enum(["json", "csv"]).default("json"),
  view: z.enum(["salary", "monthly", "department", "payments"]).default("salary"),
});

payrollRoutes.get("/reports", async (context) => {
  const parsed = payrollReportQuery.safeParse(context.req.query());
  if (!parsed.success) throw new ApiError(422, "INVALID_PAYROLL_FILTER", "Choose valid payroll report filters");
  const { format, view, ...filters } = parsed.data;
  const year = filters.year ?? Number(payrollMonth().slice(0, 4));
  const slips = await loadFinalizedPayroll(context.env.DB, { year, month: filters.month });
  const report = buildFinalizedPayrollReport(slips, filters);
  context.header("Cache-Control", "private, no-store");
  if (format === "csv") {
    context.header("Content-Disposition", `attachment; filename="payroll-${view}-${year}.csv"`);
    context.header("Content-Type", "text/csv; charset=utf-8");
    return context.body(finalizedPayrollCsv(report, view));
  }
  return context.json(report);
});

payrollRoutes.get("/entries/:entryId/payslip", async (context) => {
  const [payslip] = await loadFinalizedPayroll(context.env.DB, {}, { entryId: context.req.param("entryId") });
  if (!payslip) throw new ApiError(404, "ENTRY_NOT_FOUND", "Finalized payroll entry not found");
  context.header("Cache-Control", "private, no-store");
  return context.json({ payslip });
});
