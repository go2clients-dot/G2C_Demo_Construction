import { formatCurrencyInr } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { sha256 } from "../lib/crypto";
import { companyWalletAccountFilter, companyWalletAccountId } from "./company-wallet.service";
import { hasUnreconciledPayrollRecovery, noLaterSalaryAdvanceRecovery, salaryAdvanceMovements, salaryAdvanceRecoveryAvailable } from "./salary-wallet.service";

export async function hasDailySalarySettlement(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'standard_salary_daily_allocations'").first());
}

export function salaryPaymentExceedsPayable(amountPaise: number, payablePaise: number) {
  const excessPaise = amountPaise - payablePaise;
  return new ApiError(409, "SALARY_BALANCE_EXCEEDED",
    `${formatCurrencyInr(excessPaise)} exceeds the eligible salary. Use Advance Payment for the excess.`,
    { payablePaise, excessPaise });
}

// Selected salary month is the upper bound, with older Standard balances included.
export function standardSalaryFifoQuote(through: string, date: string, shared: boolean, excludePayment = "") {
  const movements = salaryAdvanceMovements(shared);
  return {
    sql: `
      WITH available AS MATERIALIZED (
        SELECT d.*, COALESCE(s.settled_paise,0) AS settled,
          MAX(0,d.net_paise-COALESCE(s.settled_paise,0)) AS due
        FROM standard_salary_daily_earnings d
        LEFT JOIN standard_salary_settled_days s USING(employee_id,attendance_date)
        WHERE substr(d.attendance_date,1,7)<=?1
      ), periods AS (
        SELECT employee_id,salary_year,salary_month,
          SUM(CASE WHEN attendance_date<=?2 THEN base ELSE 0 END) AS earned,
          SUM(fine) AS fines,SUM(due) AS total_due,
          SUM(CASE WHEN attendance_date<=?2 THEN due ELSE 0 END) AS due,
          MAX(CASE WHEN fine>0 AND recovered_payment_id IS NULL THEN clearance_start END) AS fine_start,
          MIN(CASE WHEN fine>0 AND recovered_payment_id IS NULL THEN clearance_end END) AS fine_end
        FROM available GROUP BY employee_id,salary_year,salary_month
      ), unresolved AS (
        SELECT p.employee_id, p.salary_year, p.salary_month, SUM(p.amount_paise+p.advance_recovered_paise) AS paid
        FROM standard_salary_unallocated_payments p
        WHERE p.id<>?3 AND (p.salary_year IS NULL OR p.salary_month IS NULL
          OR printf('%04d-%02d',p.salary_year,p.salary_month)<=?1)
        GROUP BY p.employee_id,p.salary_year,p.salary_month
      ), eligible_periods AS (
        SELECT periods.*, COALESCE(SUM(due) OVER (PARTITION BY employee_id ORDER BY salary_year,salary_month
          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS preceding
        FROM periods WHERE due>0 AND NOT EXISTS (SELECT 1 FROM unresolved u WHERE u.employee_id=periods.employee_id
          AND u.salary_year=periods.salary_year AND u.salary_month=periods.salary_month)
      ), balances AS (
        SELECT e.id, COALESCE(SUM(p.due),0) AS due,
          EXISTS (SELECT 1 FROM unresolved u LEFT JOIN periods h
            ON h.employee_id=u.employee_id AND h.salary_year=u.salary_year AND h.salary_month=u.salary_month
            WHERE u.employee_id=e.id AND (u.salary_year IS NULL OR u.salary_month IS NULL OR h.total_due>u.paid
              OR EXISTS (SELECT 1 FROM employee_salary_settlement_periods o WHERE o.employee_id=u.employee_id
                AND o.salary_year=u.salary_year AND o.salary_month=u.salary_month AND (o.legacy_standard=1 OR o.owner='RECONCILIATION')
                AND (o.legacy_earned_paise IS NULL OR o.legacy_earned_paise>u.paid)))) AS blocked
        FROM employees e LEFT JOIN eligible_periods p ON p.employee_id=e.id GROUP BY e.id
      ), quotes AS (
        SELECT b.*, CASE WHEN eligible.fines=0
          AND NOT ${shared ? hasUnreconciledPayrollRecovery("b.id") : "0"}
          AND ${noLaterSalaryAdvanceRecovery("b.id", movements).replace("?", "?2")}
          THEN MAX(0, MIN(eligible.due, CAST(eligible.earned/2 AS INTEGER) - COALESCE((
            SELECT SUM(a.advance_offset_paise) FROM standard_salary_daily_allocations a
            WHERE a.employee_id=b.id AND substr(a.attendance_date,1,7)=printf('%04d-%02d',eligible.salary_year,eligible.salary_month)
          ),0), (${salaryAdvanceRecoveryAvailable("b.id", movements).replace("?", "?2")}))) ELSE 0 END AS offset_cap
        FROM balances b LEFT JOIN eligible_periods eligible ON eligible.employee_id=b.id AND eligible.preceding=0
      )
    `,
    params: [through, date, excludePayment],
  };
}

export async function prepareStandardFifoPayment(db: D1Database, input: {
  id: string; actor: string; employeeId: string; year: number; month: number; date: string; mode: string;
  amount: number; reference: string; notes: string; key: string; explicitOffset: number; offsetLimit: number;
  offsetReference: string; shared: boolean; confirmationToken?: string;
}) {
  const through = `${input.year}-${String(input.month).padStart(2,"0")}`;
  const quote = standardSalaryFifoQuote(through, input.date, input.shared, input.id);
  // Quote before writing, then compare the same employee inputs in the guarded
  // insert. This keeps the transaction safe on D1 without nesting the FIFO
  // calculation inside an INSERT on a table the calculation also reads.
  const state = `json_array(date('now','+330 minutes'),
    (SELECT json_group_array(json_array(attendance_date,revision,status,ot_rate,ot_fixed_paise,
      fine_rate,fine_fixed_paise,fine_reason,fine_validated_by,fine_approved_by,fine_clearance_reference))
      FROM (SELECT * FROM standard_employee_attendance WHERE employee_id=e.id ORDER BY attendance_date)),
    (SELECT json_group_array(json_array(salary_year,salary_month,owner,monthly_salary_paise,joining_date,legacy_standard,legacy_earned_paise))
      FROM (SELECT * FROM employee_salary_settlement_periods WHERE employee_id=e.id ORDER BY salary_year,salary_month)),
    (SELECT json_group_array(json_array(id,amount_paise,payment_date,salary_year,salary_month,payment_kind,advance_recovered_paise))
      FROM (SELECT * FROM employee_payments WHERE employee_id=e.id ORDER BY id)),
    (SELECT json_group_array(json_array(payment_id,attendance_date,cash_paise,advance_offset_paise))
      FROM (SELECT * FROM standard_salary_daily_allocations WHERE employee_id=e.id ORDER BY payment_id,attendance_date)),
    (SELECT json_group_array(json_array(attendance_date,reason,evidence_reference,statutory_wages_paise,other_deductions_paise,
      maximum_fine_paise,cleared_on,recover_by,recovered_payment_id,coverage_source_date,covered_attendance_dates))
      FROM (SELECT * FROM manual_employee_fine_clearances WHERE employee_id=e.id ORDER BY attendance_date)),
    e.salary_paise,e.joining_date,e.employment_status
    ${input.shared ? `, (SELECT json_group_array(json_array(id,payment_date,advance_recovered_paise,source_account_id))
      FROM (SELECT * FROM payroll_payments WHERE employee_id=e.id ORDER BY id)),
      (SELECT json_group_array(json_array(id,advance_recovery_paise))
      FROM (SELECT * FROM payroll_entries WHERE employee_id=e.id ORDER BY id))` : ""})`;
  const [balanceResult, periodResult, daysResult, stateResult, totalsResult] = await db.batch([
    db.prepare(`${quote.sql} SELECT due,blocked,offset_cap AS offsetCap FROM quotes WHERE id=?`)
      .bind(...quote.params,input.employeeId),
    db.prepare(`${quote.sql}
      SELECT salary_year AS year,salary_month AS month,p.due,p.total_due AS totalDue,p.preceding,
        p.fine_start AS fineStart,p.fine_end AS fineEnd,owner.monthly_salary_paise AS salary
      FROM eligible_periods p JOIN employee_salary_settlement_periods owner USING(employee_id,salary_year,salary_month)
      WHERE p.employee_id=? ORDER BY salary_year,salary_month`).bind(...quote.params,input.employeeId),
    db.prepare(`${quote.sql}
      SELECT a.attendance_date AS date,a.net_paise AS earnings,a.due,a.settled
      FROM available a JOIN eligible_periods e USING(employee_id,salary_year,salary_month)
      WHERE a.employee_id=? AND a.due>0 AND a.attendance_date<=?2 ORDER BY a.attendance_date`)
      .bind(...quote.params,input.employeeId),
    db.prepare(`SELECT ${state} AS revision,date('now','+330 minutes') AS today FROM employees e WHERE e.id=?`).bind(input.employeeId),
    db.prepare(`${quote.sql} SELECT COALESCE(SUM(a.net_paise),0) AS earned,COALESCE(SUM(a.settled),0) AS settled
      FROM available a WHERE a.employee_id=? AND a.attendance_date<=?2 AND NOT EXISTS (
        SELECT 1 FROM unresolved u WHERE u.employee_id=a.employee_id AND u.salary_year=a.salary_year AND u.salary_month=a.salary_month
      )`).bind(...quote.params,input.employeeId),
  ]);
  const balance = balanceResult?.results[0] as {due: number; blocked: number; offsetCap: number} | undefined;
  const periods = (periodResult?.results ?? []) as {year: number; month: number; due: number; totalDue: number; preceding: number;
    fineStart: string | null; fineEnd: string | null; salary: number | null}[];
  const days = (daysResult?.results ?? []) as {date: string; earnings: number; due: number; settled: number}[];
  const snapshot = stateResult?.results[0] as {revision: string; today: string} | undefined;
  const totals = totalsResult?.results[0] as {earned: number; settled: number} | undefined;
  if (balance?.blocked) throw new ApiError(409,"SALARY_PERIOD_RECONCILIATION_REQUIRED","Reconcile the earlier unallocated salary payment before settling these dates.");
  if (!balance || !periods[0]?.salary || !snapshot) throw salaryPaymentExceedsPayable(input.amount, 0);
  const first = periods[0];
  if (input.explicitOffset > Math.min(balance.offsetCap,input.offsetLimit)) {
    throw new ApiError(409,"ADVANCE_RECOVERY_NOT_AVAILABLE","The advance offset exceeds the permitted deduction.");
  }
  const payable = Math.max(0, balance.due - Math.max(input.explicitOffset, balance.offsetCap));
  if (input.amount > payable) throw salaryPaymentExceedsPayable(input.amount, payable);
  const offset = input.explicitOffset || balance.offsetCap;
  const total = input.amount + offset;
  if (periods.some(period => period.preceding < total && period.fineEnd && (
    period.totalDue !== period.due || period.preceding + period.due > total ||
    (period.fineStart && input.date < period.fineStart) || input.date > period.fineEnd || snapshot.today > period.fineEnd
  ))) throw new ApiError(409,"FINE_SETTLEMENT_REQUIRED","Settle the affected salary month in full within the fine recovery window.");

  let remaining = total;
  let offsetRemaining = offset;
  const allocations = [];
  const datesToLock: string[] = [];
  for (const day of days) {
    if (remaining <= 0) break;
    const settled = Math.min(day.due,remaining);
    const recovered = Math.min(settled,offsetRemaining);
    allocations.push([day.date,day.earnings,settled-recovered,recovered,Number(settled===day.due)]);
    if (!day.settled) datesToLock.push(day.date);
    remaining -= settled;
    offsetRemaining -= recovered;
  }
  if (remaining || offsetRemaining) throw new ApiError(409,"EMPLOYEE_PAYMENT_CHANGED","The eligible salary dates changed. Refresh and try again.");
  const token = await sha256(JSON.stringify([input.actor,input.employeeId,through,input.date,input.amount,offset,snapshot.revision]));
  if (input.confirmationToken && input.confirmationToken !== token) {
    throw new ApiError(409, "SALARY_CONFIRMATION_CHANGED", "Attendance or settlement changed. Review the salary payment again.");
  }
  const confirmation = {
    earnedPaise: totals?.earned ?? 0, settledPaise: totals?.settled ?? 0, paymentPaise: input.amount,
    remainingPaise: balance.due - total, datesToLock, token,
  };
  const reference = input.explicitOffset ? input.offsetReference : "Automatic salary advance offset";
  const insert = db.prepare(`
    INSERT INTO employee_payments (id,employee_id,project_id,source_account_id,amount_paise,payment_date,payment_mode,
      reference,notes,recorded_by,idempotency_key,salary_year,salary_month,monthly_salary_paise,payment_kind,
      advance_recovered_paise,advance_recovery_reference,advance_recovery_limit_paise)
    SELECT ?,e.id,NULL,fa.id,?,?,?,?,?,?,?,?,?,?,'SALARY',?,?,?
    FROM employees e LEFT JOIN users u ON u.id=e.user_id CROSS JOIN financial_accounts fa
    WHERE e.id=? AND fa.${companyWalletAccountFilter} AND fa.available_paise>=?
      AND (e.user_id IS NULL OR u.role NOT IN ('OWNER','SUPER_ADMIN','CLIENT'))
      AND ${state}=?
      AND NOT EXISTS (SELECT 1 FROM idempotency_records WHERE key=?)
      AND NOT EXISTS (SELECT 1 FROM employee_payments WHERE idempotency_key=?)
  `).bind(input.id,input.amount,input.date,input.mode,input.reference,input.notes,input.actor,input.key,
    first.year,first.month,first.salary,offset,offset ? reference : null,offset || null,
    input.employeeId,companyWalletAccountId,input.amount,snapshot.revision,input.key,input.key);

  const allocate = db.prepare(`
    INSERT INTO standard_salary_daily_allocations (payment_id,employee_id,attendance_date,earnings_paise,cash_paise,advance_offset_paise,settled_in_full)
    SELECT p.id,p.employee_id,json_extract(a.value,'$[0]'),json_extract(a.value,'$[1]'),json_extract(a.value,'$[2]'),
      json_extract(a.value,'$[3]'),json_extract(a.value,'$[4]')
    FROM employee_payments p CROSS JOIN json_each(?) a WHERE p.id=?
  `).bind(JSON.stringify(allocations),input.id);
  const recoverFines = db.prepare(`
    UPDATE manual_employee_fine_clearances AS c SET recovered_payment_id=?
    WHERE c.recovered_payment_id IS NULL AND EXISTS (
      SELECT 1 FROM standard_salary_daily_earnings d JOIN employee_payments p ON p.id=?
      WHERE d.employee_id=c.employee_id AND d.attendance_date=c.attendance_date AND d.fine>0
        AND p.payment_date BETWEEN c.cleared_on AND c.recover_by
        AND EXISTS (SELECT 1 FROM standard_salary_daily_allocations a WHERE a.payment_id=p.id
          AND substr(a.attendance_date,1,7)=substr(c.attendance_date,1,7))
    )`).bind(input.id,input.id);

  // A constraint failure rolls back the D1 batch if a payment is ever underallocated.
  const verify = db.prepare(`
    INSERT INTO standard_salary_daily_allocations (payment_id,employee_id,attendance_date,earnings_paise,cash_paise,advance_offset_paise,settled_in_full)
    SELECT p.id,p.employee_id,'',0,0,0,0 FROM employee_payments p WHERE p.id=? AND (
      p.amount_paise<>(SELECT COALESCE(SUM(cash_paise),0) FROM standard_salary_daily_allocations WHERE payment_id=p.id)
      OR p.advance_recovered_paise<>(SELECT COALESCE(SUM(advance_offset_paise),0) FROM standard_salary_daily_allocations WHERE payment_id=p.id))
  `).bind(input.id);
  return { statements: [insert, allocate, verify, recoverFines], confirmation };
}
