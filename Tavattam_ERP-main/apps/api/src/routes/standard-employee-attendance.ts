import { assertIndependentEmploymentAction } from "../lib/employment-authorization";
import { hasDailySalarySettlement } from "../services/standard-salary-settlement.service";
import { Hono } from "hono";
import { z } from "zod";
import { standardEmployeeAttendanceStatuses, usesSimpleEmployeeAttendance } from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import { requireWorkspaceModule } from "../middleware/auth";
import { getActivePlan } from "../services/plan-validator.service";
import {
  activeEmployeeFilter,
  employeeSalaryQuery,
  standardAttendanceToday,
  standardFineAmount,
  standardFineIsApplicable,
  standardFineCoverageIsCurrent,
  standardFinePaise,
  standardOvertimePaise,
} from "../services/standard-employee-salary.service";
import type { AppBindings } from "../types";

export const standardEmployeeAttendanceRoutes = new Hono<AppBindings>();

standardEmployeeAttendanceRoutes.use("*", async (context, next) => {
  const plan = await getActivePlan(context);
  if (!usesSimpleEmployeeAttendance(plan) || !isAdministrativeRole(context.get("user").role)) {
    throw new ApiError(403, "FORBIDDEN", "Standard Employee Attendance requires administrator access and Manual Attendance.");
  }
  context.header("Cache-Control", "private, no-store");
  await next();
});
standardEmployeeAttendanceRoutes.use("*", requireWorkspaceModule("attendance_workspace"));

const dateSchema = z.iso.date().refine((date) => date >= "2000-01-01" && date <= standardAttendanceToday(), {
  message: "Select an attendance date that has already started.",
});
const fixedAmount = z.number().int().positive().max(100_000_000_000);
const overtime = z.union([
  z.object({ rate: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) }),
  z.object({ fixedPaise: fixedAmount }),
]);
const fine = z.union([
  z.strictObject({ rate: z.union([z.literal(1), z.literal(2), z.literal(3)]), reason: z.string().trim().min(1).max(500) }),
  z.strictObject({ fixedPaise: fixedAmount, reason: z.string().trim().min(1).max(500) }),
]);
const changes = z.object({
  date: dateSchema,
  rows: z.array(z.object({
    employeeId: z.string().min(1),
    revision: z.number().int().nonnegative(),
    status: z.enum(standardEmployeeAttendanceStatuses).nullable().optional(),
    overtime: overtime.nullable().optional(),
    fine: fine.nullable().optional(),
  }).refine((row) => row.status !== undefined || row.overtime !== undefined || row.fine !== undefined)).min(1).max(50),
}).refine(({ rows }) => new Set(rows.map(({ employeeId }) => employeeId)).size === rows.length, "Each employee may occur once.");

const dailyFineSalary = `COALESCE(period.monthly_salary_paise, (
  SELECT MAX(p.monthly_salary_paise) FROM employee_payments p
  WHERE p.employee_id = e.id AND p.salary_year = ?2 AND p.salary_month = ?3
), e.salary_paise, 0)`;

function fineAmounts(salary: string, today: string) {
  return `COALESCE(${standardFineAmount(salary)}, 0) AS recordedFinePaise,
    ${standardFinePaise(salary, today)} AS finePaise`;
}

function dailySettlementFields(enabled: boolean) {
  return enabled ? `COALESCE(settled.settled_paise,0) AS settledPaise,
    MAX(0,COALESCE(earnings.net_paise,0)-COALESCE(settled.settled_paise,0)) AS outstandingPaise,
    COALESCE(settled.settled_in_full=1 OR settled.settled_paise>=earnings.net_paise,0) AS fullySettled,
    EXISTS (SELECT 1 FROM manual_employee_fine_clearances cleared
      WHERE cleared.employee_id=a.employee_id AND cleared.attendance_date=a.attendance_date
      AND cleared.recovered_payment_id IS NOT NULL) AS fineRecovered,` : "";
}

function dailySettlementJoins(enabled: boolean, date: string) {
  return enabled ? `LEFT JOIN standard_salary_settled_days settled ON settled.employee_id=e.id AND settled.attendance_date=${date}
    LEFT JOIN standard_salary_daily_earnings earnings ON earnings.employee_id=e.id AND earnings.attendance_date=${date}` : "";
}

standardEmployeeAttendanceRoutes.get("/", async (context) => {
  const date = dateSchema.parse(context.req.query("date") ?? standardAttendanceToday());
  const [year, month] = date.split("-").map(Number) as [number, number];
  const dailySettlement = await hasDailySalarySettlement(context.env.DB);
  const { results } = await context.env.DB.prepare(`
    SELECT e.id, e.full_name AS name, dep.name AS department, a.status,
      a.ot_rate AS otRate, a.ot_fixed_paise AS otFixedPaise,
      a.fine_rate AS fineRate, a.fine_fixed_paise AS fineFixedPaise,
      ${fineAmounts(dailyFineSalary, "?4")},
      a.fine_reason AS fineReason, COALESCE(a.fine_validated_by, a.fine_approved_by) IS NOT NULL AS fineApproved,
      COALESCE((${standardFineIsApplicable("?4")}), 0) AS fineApplied, COALESCE(a.revision, 0) AS revision,
      (COALESCE(period.owner <> 'STANDARD' OR period.legacy_standard = 1, 0)) AS periodLocked,
      ${dailySettlementFields(dailySettlement)}
      EXISTS (SELECT 1 FROM ${dailySettlement ? "standard_salary_unallocated_payments" : "employee_payments"} p WHERE p.employee_id = e.id AND p.salary_year = ?2 AND p.salary_month = ?3) AS paidPeriod
    FROM employees e LEFT JOIN users u ON u.id = e.user_id
    LEFT JOIN departments dep ON dep.id = e.department_id
    LEFT JOIN standard_employee_attendance a ON a.employee_id = e.id AND a.attendance_date = ?1
    LEFT JOIN manual_employee_fine_clearances c ON c.employee_id = a.employee_id AND c.attendance_date = a.attendance_date
    LEFT JOIN employee_salary_settlement_periods period ON period.employee_id = e.id AND period.salary_year = ?2 AND period.salary_month = ?3
    ${dailySettlementJoins(dailySettlement, "?1")}
    WHERE ${activeEmployeeFilter} AND COALESCE(period.joining_date, e.joining_date) <= ?1
    ORDER BY e.full_name COLLATE NOCASE
  `).bind(date, year, month, standardAttendanceToday()).all();
  return context.json({ employees: results });
});

standardEmployeeAttendanceRoutes.get("/:employeeId/history", async (context) => {
  const day = z.iso.date().refine((value) => value >= "1999-12-27");
  const { from, to } = z.object({ from: day, to: day }).refine(({ from, to }) => {
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    return days >= 0 && days < 366 && from <= standardAttendanceToday();
  }, "Select a history period of up to 366 days.").parse(context.req.query());
  const id = context.req.param("employeeId");
  const db = context.env.DB;
  const salary = "COALESCE(p.monthly_salary_paise, paid.salary, e.salary_paise, 0)";
  const dailySettlement = await hasDailySalarySettlement(db);
  const [employee, { results: days }] = await Promise.all([
    db.prepare(`
      SELECT e.id, e.full_name AS name, dep.name AS department, e.designation
      FROM employees e LEFT JOIN users u ON u.id = e.user_id
      LEFT JOIN departments dep ON dep.id = e.department_id
      WHERE e.id = ? AND ${activeEmployeeFilter}
    `).bind(id).first(),
    db.prepare(`
      WITH RECURSIVE dates(day) AS (
        SELECT ?1 WHERE ?1 <= ?2 UNION ALL SELECT date(day, '+1 day') FROM dates WHERE day < ?2
      ), paid AS (
        SELECT salary_year, salary_month, MAX(monthly_salary_paise) AS salary FROM ${dailySettlement ? "standard_salary_unallocated_payments" : "employee_payments"}
        WHERE employee_id = ?3 GROUP BY salary_year, salary_month
      ), calendar AS (
        SELECT day, CAST(strftime('%Y', day) AS INTEGER) AS year, CAST(strftime('%m', day) AS INTEGER) AS month FROM dates
      )
      SELECT day AS date, a.status, a.ot_rate AS otRate, a.ot_fixed_paise AS otFixedPaise,
        a.fine_rate AS fineRate, a.fine_fixed_paise AS fineFixedPaise, a.fine_reason AS fineReason,
        a.fine_employee_explanation AS fineExplanation,
        ${fineAmounts(salary, "?4")},
        COALESCE(a.fine_validated_by, a.fine_approved_by) IS NOT NULL AS fineApproved,
        COALESCE((${standardFineIsApplicable("?4")}), 0) AS fineApplied, COALESCE(a.revision, 0) AS revision,
        COALESCE(p.owner <> 'STANDARD' OR p.legacy_standard = 1, 0) AS periodLocked,
        ${dailySettlementFields(dailySettlement)}
        paid.salary_year IS NOT NULL AS paidPeriod,
        ${standardOvertimePaise(salary)} AS overtimePaise
      FROM calendar CROSS JOIN employees e LEFT JOIN users u ON u.id = e.user_id
      LEFT JOIN employee_salary_settlement_periods p ON p.employee_id = e.id AND p.salary_year = year AND p.salary_month = month
      LEFT JOIN paid ON paid.salary_year = year AND paid.salary_month = month
      LEFT JOIN standard_employee_attendance a ON a.employee_id = e.id AND a.attendance_date = day
      LEFT JOIN manual_employee_fine_clearances c ON c.employee_id = a.employee_id AND c.attendance_date = a.attendance_date
      ${dailySettlementJoins(dailySettlement, "calendar.day")}
      WHERE e.id = ?3 AND ${activeEmployeeFilter} AND day >= MAX('2000-01-01', COALESCE(p.joining_date, e.joining_date))
      ORDER BY day
    `).bind(from, to < standardAttendanceToday() ? to : standardAttendanceToday(), id, standardAttendanceToday()).all(),
  ]);
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  return context.json({ employee, days });
});

const fineExplanationSchema = z.strictObject({
  date: dateSchema,
  employeeId: z.string().min(1),
  revision: z.number().int().positive(),
  explanation: z.string().trim().min(1).max(2000).nullable(),
});

const salaryAttendanceLocked = () => new ApiError(409, "SALARY_ALREADY_PAID", "Salary payment recorded. Attendance is locked.");

standardEmployeeAttendanceRoutes.patch("/fine-explanation", async (context) => {
  const { date, employeeId, revision, explanation } = await parseJson(context, fineExplanationSchema);
  assertIndependentEmploymentAction(context.get("user"), employeeId);
  const db = context.env.DB;
  const actor = context.get("user").id;
  const currentFine = `employee_id = ? AND attendance_date = ? AND revision = ?
    AND (fine_rate IS NOT NULL OR fine_fixed_paise IS NOT NULL)
    AND EXISTS (SELECT 1 FROM employees e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.id = standard_employee_attendance.employee_id AND ${activeEmployeeFilter})`;
  const [, saved] = await db.batch([
    db.prepare(`INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, before_json, after_json)
      SELECT ?, ?, 'MANUAL_FINE_EXPLANATION_UPDATED', 'EMPLOYEE', employee_id,
        json_object('date', attendance_date, 'explanation', fine_employee_explanation),
        json_object('date', attendance_date, 'explanation', ?)
      FROM standard_employee_attendance WHERE ${currentFine}`)
      .bind(crypto.randomUUID(), actor, explanation, employeeId, date, revision),
    db.prepare(`UPDATE standard_employee_attendance
      SET fine_employee_explanation = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP, revision = revision + 1
      WHERE ${currentFine}`).bind(explanation, actor, employeeId, date, revision),
  ]).catch(error => {
    if (/STANDARD_PAID_ATTENDANCE_LOCKED/i.test(String(error))) throw salaryAttendanceLocked();
    throw error;
  });
  if (!saved?.meta.changes) {
    throw new ApiError(409, "ATTENDANCE_CHANGED", "The recorded fine changed. Refresh attendance and try again.");
  }
  return context.json({ success: true });
});

const fineCoverageCandidates = `
  SELECT source.* FROM manual_employee_fine_clearances source CROSS JOIN incident
  WHERE source.employee_id = incident.employeeId AND source.coverage_source_date IS NULL
    AND source.attendance_date <> incident.day AND source.reason = incident.reason
    AND substr(source.attendance_date, 1, 7) = substr(incident.day, 1, 7)
    AND source.cleared_on >= incident.day AND source.recover_by <= date(incident.day, '+90 days')
    AND EXISTS (SELECT 1 FROM json_each(source.covered_attendance_dates) WHERE type = 'text' AND value = incident.day)
`;

function fineEligibilityQuery(year: number, month: number, employeeId: string, date: string, deduction: z.infer<typeof fine>, dailySettlement: boolean) {
  const balance = employeeSalaryQuery(year, month, employeeId, false, dailySettlement);
  const sql = `
    WITH requested(day, reason, today, fixedPaise, rate) AS (VALUES (?, ?, ?, ?, ?)),
    limits AS (
      SELECT c.evidence_reference, MIN(
        c.maximum_fine_paise,
        CAST(MIN(c.statutory_wages_paise, salary.earnedPaise) * 3 / 100 AS INTEGER) - salary.imposedFinePaise
          + CASE WHEN COALESCE(a.fine_validated_by, a.fine_approved_by) IS NOT NULL THEN ${standardFineAmount("salary.salaryPaise")} ELSE 0 END,
        CAST(MIN(c.statutory_wages_paise, salary.earnedPaise) / 2 AS INTEGER) - c.other_deductions_paise - salary.approvedDeductionPaise
          + (${standardFinePaise("salary.salaryPaise", "requested.today")}),
        salary.pendingPaise + (${standardFinePaise("salary.salaryPaise", "requested.today")})
      ) AS allowed,
      COALESCE(requested.fixedPaise, ROUND(salary.salaryPaise * requested.rate / 60.0)) AS amount,
      CASE
        WHEN ${dailySettlement ? `EXISTS (SELECT 1 FROM standard_salary_unallocated_payments p WHERE p.employee_id = salary.id
          AND p.salary_year = salary.salaryYear AND p.salary_month = salary.salaryMonth)` : "salary.paidPaise > 0"}
          OR c.recovered_payment_id IS NOT NULL THEN 'FINE_ALREADY_SETTLED'
        WHEN c.employee_id IS NULL OR NOT ${standardFineCoverageIsCurrent} THEN 'FINE_CLEARANCE_MISSING'
        WHEN c.reason <> requested.reason THEN 'FINE_REASON_MISMATCH'
        WHEN requested.today NOT BETWEEN c.cleared_on AND c.recover_by THEN 'FINE_WINDOW_CLOSED'
        WHEN salary.settlementOwner IS NOT 'STANDARD' OR salary.legacyStandard <> 0 THEN 'FINE_LIMIT_EXCEEDED'
      END AS failure
      FROM (${balance.sql}) salary CROSS JOIN requested
      LEFT JOIN standard_employee_attendance a ON a.employee_id = salary.id AND a.attendance_date = requested.day
      LEFT JOIN manual_employee_fine_clearances c ON c.employee_id = salary.id AND c.attendance_date = requested.day
    )
    SELECT evidence_reference, allowed, CASE WHEN failure IS NOT NULL THEN failure
      WHEN amount IS NULL OR allowed IS NULL OR amount NOT BETWEEN 1 AND allowed THEN 'FINE_LIMIT_EXCEEDED' END AS failure
    FROM limits
  `;
  return { sql, params: [date, deduction.reason, standardAttendanceToday(),
    "fixedPaise" in deduction ? deduction.fixedPaise : null, "rate" in deduction ? deduction.rate : null, ...balance.params] };
}

standardEmployeeAttendanceRoutes.put("/", async (context) => {
  const { date, rows } = await parseJson(context, changes);
  assertIndependentEmploymentAction(context.get("user"), ...rows.map(({ employeeId }) => employeeId));
  const db = context.env.DB;
  const actor = context.get("user").id;
  const dailySettlement = await hasDailySalarySettlement(db);
  const [year, month] = date.split("-").map(Number) as [number, number];
  try {
    await db.batch(rows.flatMap((row) => {
      const ot = row.overtime;
      const deduction = row.fine;

      // Existing evidence covers the exact saved deduction only. A substantive change requires fresh evidence.
      const clearFineVerification = `?13 AND (excluded.fine_rate IS NOT fine_rate
        OR excluded.fine_fixed_paise IS NOT fine_fixed_paise OR excluded.fine_reason IS NOT fine_reason)`;
      const statements: D1PreparedStatement[] = [];
      if (ot !== undefined || deduction !== undefined) {
        statements.push(db.prepare(`
          INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, before_json, after_json)
          VALUES (?, ?, 'MANUAL_ATTENDANCE_ADJUSTED', 'EMPLOYEE', ?, (
            SELECT json_object('date', attendance_date, 'otRate', ot_rate, 'otFixedPaise', ot_fixed_paise,
              'fineRate', fine_rate, 'fineFixedPaise', fine_fixed_paise, 'fineReason', fine_reason,
              'fineProposedBy', fine_proposed_by, 'fineValidatedBy', COALESCE(fine_validated_by, fine_approved_by),
              'fineValidationNote', fine_review_note, 'fineAllowedAmountPaise', fine_review_limit_paise, 'fineApprovedAt', fine_approved_at,
              'employeeExplanation', fine_employee_explanation,
              'clearanceReference', fine_clearance_reference, 'coverageSourceDate',
              (SELECT coverage_source_date FROM manual_employee_fine_clearances c
               WHERE c.employee_id = standard_employee_attendance.employee_id AND c.attendance_date = standard_employee_attendance.attendance_date))
            FROM standard_employee_attendance WHERE employee_id = ? AND attendance_date = ?
          ), ?)
        `).bind(crypto.randomUUID(), actor, row.employeeId, row.employeeId, date,
          JSON.stringify({ date, overtime: ot, fine: deduction })));
      }
      statements.push(db.prepare(`
        INSERT INTO standard_employee_attendance (employee_id, attendance_date, status, ot_rate, ot_fixed_paise,
          fine_rate, fine_fixed_paise, fine_reason, fine_proposed_by, updated_by, revision)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, CASE WHEN ?8 IS NOT NULL THEN ?9 END,
          (SELECT ?9 FROM employees e LEFT JOIN users u ON u.id = e.user_id
           LEFT JOIN employee_salary_settlement_periods period ON period.employee_id = e.id
             AND period.salary_year = CAST(substr(?2, 1, 4) AS INTEGER)
             AND period.salary_month = CAST(substr(?2, 6, 2) AS INTEGER)
           WHERE e.id = ?1 AND COALESCE(period.joining_date, e.joining_date) <= ?2 AND ${activeEmployeeFilter}),
          CASE WHEN ?10 = 0 OR EXISTS (
            SELECT 1 FROM standard_employee_attendance WHERE employee_id = ?1 AND attendance_date = ?2
          ) THEN 1 END)
        ON CONFLICT (employee_id, attendance_date) DO UPDATE SET
          status = CASE WHEN ?11 THEN excluded.status ELSE status END,
          ot_rate = CASE WHEN ?12 THEN excluded.ot_rate ELSE ot_rate END,
          ot_fixed_paise = CASE WHEN ?12 THEN excluded.ot_fixed_paise ELSE ot_fixed_paise END,
          fine_employee_explanation = CASE WHEN ?13 AND excluded.fine_reason IS NULL THEN NULL ELSE fine_employee_explanation END,
          fine_rate = CASE WHEN ?13 THEN excluded.fine_rate ELSE fine_rate END,
          fine_fixed_paise = CASE WHEN ?13 THEN excluded.fine_fixed_paise ELSE fine_fixed_paise END,
          fine_reason = CASE WHEN ?13 THEN excluded.fine_reason ELSE fine_reason END,
          fine_proposed_by = CASE WHEN ${clearFineVerification} THEN excluded.fine_proposed_by ELSE fine_proposed_by END,
          fine_approved_by = CASE WHEN ${clearFineVerification} THEN NULL ELSE fine_approved_by END,
          fine_validated_by = CASE WHEN ${clearFineVerification} THEN NULL ELSE fine_validated_by END,
          fine_review_note = CASE WHEN ${clearFineVerification} THEN NULL ELSE fine_review_note END,
          fine_clearance_reference = CASE WHEN ${clearFineVerification} THEN NULL ELSE fine_clearance_reference END,
          fine_review_limit_paise = CASE WHEN ${clearFineVerification} THEN NULL ELSE fine_review_limit_paise END,
          fine_approved_at = CASE WHEN ${clearFineVerification} THEN NULL ELSE fine_approved_at END,
          updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP,
          revision = CASE WHEN revision = ?10 THEN revision + 1 END
      `).bind(row.employeeId, date, row.status ?? null, ot && "rate" in ot ? ot.rate : null,
        ot && "fixedPaise" in ot ? ot.fixedPaise : null, deduction && "rate" in deduction ? deduction.rate : null,
        deduction && "fixedPaise" in deduction ? deduction.fixedPaise : null, deduction?.reason ?? null, actor,
        row.revision, Number(row.status !== undefined), Number(ot !== undefined), Number(deduction !== undefined)));
      if (deduction) {
        // Copy only a uniquely documented incident. Exact clearances always take precedence.
        statements.push(db.prepare(`
          WITH incident(employeeId, day, reason, today) AS (VALUES (?, ?, ?, ?)), candidates AS (${fineCoverageCandidates}),
          active AS (SELECT candidates.* FROM candidates CROSS JOIN incident WHERE incident.today BETWEEN cleared_on AND recover_by)
          INSERT INTO manual_employee_fine_clearances (employee_id, attendance_date, reason, evidence_reference,
            statutory_wages_paise, other_deductions_paise, maximum_fine_paise, cleared_on, recover_by, coverage_source_date)
          SELECT active.employee_id, incident.day, active.reason, active.evidence_reference, active.statutory_wages_paise,
            active.other_deductions_paise, active.maximum_fine_paise, active.cleared_on, active.recover_by, active.attendance_date
          FROM active CROSS JOIN incident WHERE (SELECT COUNT(*) FROM active) = 1
          ON CONFLICT (employee_id, attendance_date) DO UPDATE SET reason = excluded.reason,
            evidence_reference = excluded.evidence_reference, statutory_wages_paise = excluded.statutory_wages_paise,
            other_deductions_paise = excluded.other_deductions_paise, maximum_fine_paise = excluded.maximum_fine_paise,
            cleared_on = excluded.cleared_on, recover_by = excluded.recover_by, coverage_source_date = excluded.coverage_source_date
          WHERE manual_employee_fine_clearances.coverage_source_date IS NOT NULL
            AND manual_employee_fine_clearances.recovered_payment_id IS NULL
        `).bind(row.employeeId, date, deduction.reason, standardAttendanceToday()));
        const eligibility = fineEligibilityQuery(year, month, row.employeeId, date, deduction, dailySettlement);
        // A recorded fine is a deduction only after this eligibility check succeeds.
        statements.push(db.prepare(`
          WITH eligible AS (SELECT * FROM (${eligibility.sql}) WHERE failure IS NULL)
          UPDATE standard_employee_attendance
          SET fine_validated_by = (SELECT ? FROM eligible),
            fine_clearance_reference = (SELECT evidence_reference FROM eligible),
            fine_review_limit_paise = (SELECT allowed FROM eligible),
            fine_approved_at = COALESCE(fine_approved_at, CURRENT_TIMESTAMP)
          WHERE employee_id = ? AND attendance_date = ? AND EXISTS (SELECT 1 FROM eligible) AND (
            COALESCE(fine_validated_by, fine_approved_by) IS NULL
            OR (fine_clearance_reference IS NOT NULL AND fine_clearance_reference IS NOT (SELECT evidence_reference FROM eligible))
          )
        `).bind(...eligibility.params, actor, row.employeeId, date));
      }
      return statements;
    }));
  } catch (error) {
    const message = String(error);
    if (/standard_employee_attendance\.revision/i.test(message)) {
      throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance changed while you were editing. Reload before saving.");
    }
    if (/standard_employee_attendance\.updated_by/i.test(message)) {
      throw new ApiError(422, "INVALID_EMPLOYEE", "Select an active employee for an eligible date.");
    }
    if (/STANDARD_FINE_REVIEW_REQUIRED/i.test(message)) {
      throw new ApiError(409, "FINE_REVIEW_REQUIRED", "Remove or adjust existing fines before reducing payable attendance for this month.");
    }
    if (/STANDARD_DAILY_SETTLEMENT_FLOOR/i.test(message)) {
      throw new ApiError(409, "SETTLED_EARNINGS_PROTECTED", "This change would reduce earnings on an already settled date.");
    }
    if (/SALARY_PERIOD_RECONCILIATION_REQUIRED/i.test(message)) {
      throw new ApiError(409, "SALARY_PERIOD_RECONCILIATION_REQUIRED", "This salary period is locked for reconciliation.");
    }
    if (/STANDARD_PAID_ATTENDANCE_LOCKED/i.test(message)) {
      throw salaryAttendanceLocked();
    }
    throw error;
  }
  const fineIds = rows.filter((row) => row.fine !== undefined).map((row) => row.employeeId);
  if (!fineIds.length) return context.json({ success: true });
  const { results: fines } = await db.prepare(`
    SELECT a.employee_id AS employeeId,
      ${fineAmounts(dailyFineSalary, "?4")},
      COALESCE(a.fine_validated_by, a.fine_approved_by) IS NOT NULL AS fineApproved,
      COALESCE((${standardFineIsApplicable("?4")}), 0) AS fineApplied
    FROM standard_employee_attendance a
    JOIN employees e ON e.id = a.employee_id
    LEFT JOIN employee_salary_settlement_periods period ON period.employee_id = e.id AND period.salary_year = ?2 AND period.salary_month = ?3
    LEFT JOIN manual_employee_fine_clearances c ON c.employee_id = a.employee_id AND c.attendance_date = a.attendance_date
    WHERE a.attendance_date = ?1 AND a.employee_id IN (SELECT value FROM json_each(?5))
  `).bind(date, year, month, standardAttendanceToday(), JSON.stringify(fineIds)).all();
  return context.json({ success: true, fines });
});
