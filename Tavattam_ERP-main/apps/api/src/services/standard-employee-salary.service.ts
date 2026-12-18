import { hasUnreconciledPayrollRecovery, salaryAdvanceMovements } from "./salary-wallet.service";
import { formatDateIso, getKolkataDateParts } from "@tavattam/shared";

export const activeEmployeeFilter = `e.employment_status = 'ACTIVE'
  AND (e.user_id IS NULL OR (u.is_active = 1 AND u.role NOT IN ('OWNER','SUPER_ADMIN','CLIENT')))`;

export function standardAttendanceToday() {
  const { year, month, day } = getKolkataDateParts();
  return formatDateIso(year, month, day);
}

// Both queries use the period's salary snapshot and round each daily adjustment to paise.
export const standardOvertimePaise = (salary: string) => `COALESCE(a.ot_fixed_paise, ROUND(${salary} * a.ot_rate / 60.0), 0)`;
export const standardFineAmount = (salary: string) => `COALESCE(a.fine_fixed_paise, ROUND(${salary} * a.fine_rate / 60.0), 0)`;
// A generated incident is payable only while its source still covers it, or after its recovery is recorded.
export const standardFineCoverageIsCurrent = `(c.coverage_source_date IS NULL OR EXISTS (
    SELECT 1 FROM manual_employee_fine_clearances source, json_each(source.covered_attendance_dates) covered
    WHERE source.employee_id = c.employee_id AND source.attendance_date = c.coverage_source_date
      AND source.coverage_source_date IS NULL AND covered.value = c.attendance_date
      AND source.evidence_reference = c.evidence_reference AND source.reason = c.reason
      AND source.statutory_wages_paise = c.statutory_wages_paise AND source.other_deductions_paise = c.other_deductions_paise
      AND source.maximum_fine_paise = c.maximum_fine_paise AND source.cleared_on = c.cleared_on AND source.recover_by = c.recover_by
  ))`;
export const standardFineIsApplicable = (today: string) => `COALESCE(a.fine_validated_by, a.fine_approved_by) IS NOT NULL AND (
    a.fine_clearance_reference IS NULL OR (
      c.evidence_reference = a.fine_clearance_reference AND c.reason = a.fine_reason
      AND (c.recovered_payment_id IS NOT NULL OR (${today} BETWEEN c.cleared_on AND c.recover_by AND ${standardFineCoverageIsCurrent}))
    )
  )`;
export const standardFinePaise = (salary: string, today: string) =>
  `CASE WHEN ${standardFineIsApplicable(today)} THEN ${standardFineAmount(salary)} ELSE 0 END`;

// Shared by the balance, payment insert and deduction validation. Rates are half-day units.
export function employeeSalaryQuery(year: number, month: number, employeeId: string | null = null, sharedAdvances = false, dailySettlement = false) {
  const sql = `
    WITH RECURSIVE input(start, cutoff, salaryYear, salaryMonth, employeeId) AS (VALUES (?, ?, ?, ?, ?)),
    period AS (SELECT *, date(start, '+1 month', '-1 day') AS finish FROM input),
    dates(day) AS (
      SELECT start FROM period WHERE start <= cutoff
      UNION ALL
      SELECT date(day, '+1 day') FROM dates, period WHERE day < min(finish, cutoff)
    ), paid AS (
      SELECT p.employee_id, SUM(p.amount_paise) AS amount, SUM(p.advance_recovered_paise) AS recovered, MAX(p.monthly_salary_paise) AS salary
      FROM ${dailySettlement ? "standard_salary_period_payments" : "(SELECT * FROM employee_payments WHERE payment_kind = 'SALARY')"} p, input
      WHERE p.salary_year = input.salaryYear AND p.salary_month = input.salaryMonth GROUP BY p.employee_id
    ), advances AS (
      SELECT p.employee_id,
        SUM(CASE WHEN p.payment_date BETWEEN period.start AND period.finish THEN p.issued_paise ELSE 0 END) AS issued,
        SUM(p.issued_paise - p.recovered_paise) AS outstanding
      FROM ${salaryAdvanceMovements(sharedAdvances)} p CROSS JOIN period
      WHERE period.employeeId IS NULL OR p.employee_id = period.employeeId
      GROUP BY p.employee_id
    ), employees_in_period AS (
      SELECT e.id, e.full_name AS name, dep.name AS department, COALESCE(owner.joining_date, e.joining_date) AS joiningDate,
        CASE WHEN e.employment_status <> 'ACTIVE' THEN (SELECT MAX(attendance_date)
          FROM standard_employee_attendance a WHERE a.employee_id = e.id AND a.status IS NOT NULL) END AS lastMarkedDate,
        COALESCE(owner.monthly_salary_paise, paid.salary, e.salary_paise, 0) AS salaryPaise,
        COALESCE(paid.amount, 0) AS paidPaise, COALESCE(paid.recovered, 0) AS advanceRecoveredPaise,
        COALESCE(advances.issued, 0) AS advancePaidPaise, COALESCE(advances.outstanding, 0) AS outstandingAdvancePaise,
        owner.owner AS settlementOwner,
        COALESCE(owner.legacy_standard, 0) AS legacyStandard, owner.legacy_earned_paise AS legacyEarnedPaise
      FROM employees e CROSS JOIN input
      LEFT JOIN users u ON u.id = e.user_id
      LEFT JOIN departments dep ON dep.id = e.department_id
      LEFT JOIN paid ON paid.employee_id = e.id
      LEFT JOIN advances ON advances.employee_id = e.id
      LEFT JOIN employee_salary_settlement_periods owner ON owner.employee_id = e.id
        AND owner.salary_year = input.salaryYear AND owner.salary_month = input.salaryMonth
      WHERE (${activeEmployeeFilter} OR paid.employee_id IS NOT NULL OR advances.outstanding > 0 OR advances.issued > 0 OR owner.owner = 'STANDARD') AND (input.employeeId IS NULL OR e.id = input.employeeId)
    ), counted AS (
      SELECT emp.*, COUNT(dates.day) AS employmentDays,
        SUM(CASE a.status WHEN 'FULL_DAY' THEN 2 WHEN 'WEEKLY_OFF' THEN 2 WHEN 'HOLIDAY' THEN 2
          WHEN 'HALF_DAY_FIRST_HALF' THEN 1 WHEN 'HALF_DAY_SECOND_HALF' THEN 1 ELSE 0 END) AS payableHalfUnits,
        SUM(dates.day IS NOT NULL AND a.status IS NULL) AS unmarkedDays,
        SUM(${standardOvertimePaise("emp.salaryPaise")}) AS overtimePaise,
        SUM(${standardFinePaise("emp.salaryPaise", "period.cutoff")}) AS approvedDeductionPaise,
        SUM(CASE WHEN COALESCE(a.fine_validated_by, a.fine_approved_by) IS NOT NULL
          THEN ${standardFineAmount("emp.salaryPaise")} ELSE 0 END) AS imposedFinePaise,
        MAX(CASE WHEN a.fine_clearance_reference IS NOT NULL AND c.recovered_payment_id IS NULL
          AND (${standardFinePaise("emp.salaryPaise", "period.cutoff")}) > 0 THEN c.cleared_on END) AS fineRecoveryStart,
        MIN(CASE WHEN a.fine_clearance_reference IS NOT NULL AND c.recovered_payment_id IS NULL
          AND (${standardFinePaise("emp.salaryPaise", "period.cutoff")}) > 0 THEN c.recover_by END) AS fineRecoveryEnd
      FROM employees_in_period emp CROSS JOIN period
      LEFT JOIN dates ON dates.day >= emp.joiningDate AND (emp.lastMarkedDate IS NULL OR dates.day <= emp.lastMarkedDate)
      LEFT JOIN standard_employee_attendance a ON a.employee_id = emp.id AND a.attendance_date = dates.day
      LEFT JOIN manual_employee_fine_clearances c ON c.employee_id = a.employee_id AND c.attendance_date = a.attendance_date
      GROUP BY emp.id
    ), earnings AS (
      SELECT counted.*, period.salaryYear, period.salaryMonth,
        CASE
          WHEN legacyStandard = 1 THEN COALESCE(legacyEarnedPaise, 0)
          WHEN employmentDays = 0 THEN 0
          WHEN joiningDate <= start AND cutoff >= finish AND employmentDays = CAST(strftime('%d', finish) AS INTEGER)
            AND payableHalfUnits = 2 * employmentDays THEN salaryPaise
          ELSE MIN(salaryPaise, ROUND(salaryPaise * payableHalfUnits / 60.0))
        END AS earnedPaise
      FROM counted, period
    ), balances AS (
      SELECT *, MAX(0, earnedPaise + overtimePaise - approvedDeductionPaise) AS payablePaise FROM earnings
    )
    SELECT *, CASE WHEN settlementOwner IN ('BUSINESS', 'RECONCILIATION') THEN 0
      ELSE MAX(0, payablePaise - paidPaise - advanceRecoveredPaise) END AS pendingPaise
    FROM balances ORDER BY name
  `;
  return { sql, params: [formatDateIso(year, month, 1), standardAttendanceToday(), year, month, employeeId] as const };
}

export function standardSalaryPaymentQuote(salary: ReturnType<typeof employeeSalaryQuery>, shared: boolean, paymentDate: string) {
  const movements = salaryAdvanceMovements(shared);
  const unreconciled = shared ? hasUnreconciledPayrollRecovery("balance.id") : "0";
  return {
    sql: `SELECT balance.*, CASE WHEN balance.pendingPaise > 0 AND balance.approvedDeductionPaise = 0
      AND request.paymentDate >= MAX(balance.joiningDate, printf('%04d-%02d-01', balance.salaryYear, balance.salaryMonth))
      AND NOT ${unreconciled}
      THEN (SELECT CASE WHEN COALESCE(MAX(CASE WHEN movement.recovered_paise > 0 THEN movement.payment_date END), '') <= request.paymentDate
        THEN MAX(0, MIN(balance.pendingPaise, CAST(balance.earnedPaise / 2 AS INTEGER) - balance.advanceRecoveredPaise,
          COALESCE(SUM(CASE WHEN movement.payment_date <= request.paymentDate THEN movement.issued_paise - movement.recovered_paise ELSE 0 END), 0),
          balance.outstandingAdvancePaise)) ELSE 0 END
        FROM ${movements} movement WHERE movement.employee_id = balance.id)
      ELSE 0 END AS automaticAdvanceOffsetPaise
      FROM (${salary.sql}) balance CROSS JOIN (SELECT ? AS paymentDate) request`,
    params: [...salary.params, paymentDate],
  };
}
