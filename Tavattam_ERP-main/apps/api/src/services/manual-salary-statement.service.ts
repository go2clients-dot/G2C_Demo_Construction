import { hasDailySalarySettlement } from "./standard-salary-settlement.service";
import { formatDateIso, getDaysInMonth } from "@tavattam/shared";
import { employeeSalaryQuery, standardAttendanceToday } from "./standard-employee-salary.service";

type Earnings = { earnedPaise: number; overtimePaise: number; payablePaise: number; settlementOwner: string | null; legacyStandard: number };
type StatementEntry = {
  id: string; date: string; particulars: string; reference: string;
  earningsPaise: number; paymentsPaise: number; nonCashPaise: number; recoveryPaise?: number;
};

function standardEarnings(row?: Earnings | null) {
  return row && (row.legacyStandard || (row.settlementOwner !== "BUSINESS" && row.settlementOwner !== "RECONCILIATION")) ? row : null;
}

export async function readManualSalaryStatement(db: D1Database, employeeId: string, year: number, month: number, shared: boolean) {
  const dailySettlement = await hasDailySalarySettlement(db);
  const start = formatDateIso(year, month, 1);
  const finish = formatDateIso(year, month, getDaysInMonth(year, month));
  const close = [finish, standardAttendanceToday()].sort()[0]!;
  const [periods, priorCash, payments, payrollRecoveries, priorPayrollRecovery] = await Promise.all([
    db.prepare(`SELECT salary_year AS year, salary_month AS month FROM employee_salary_settlement_periods
      WHERE employee_id = ? AND (owner = 'STANDARD' OR legacy_standard = 1) AND printf('%04d-%02d-01', salary_year, salary_month) < ?
      UNION
      SELECT CAST(substr(attendance_date, 1, 4) AS INTEGER), CAST(substr(attendance_date, 6, 2) AS INTEGER)
      FROM standard_employee_attendance WHERE employee_id = ? AND attendance_date < ?`)
      .bind(employeeId, start, employeeId, start).all<{ year: number; month: number }>(),
    db.prepare("SELECT COALESCE(SUM(amount_paise), 0) AS total FROM employee_payments WHERE employee_id = ? AND payment_date < ?")
      .bind(employeeId, start).first<number>("total"),
    db.prepare(`SELECT id, payment_date AS date, payment_kind AS kind, amount_paise AS amount,
      reference, salary_year AS year, salary_month AS month, advance_recovered_paise AS recovery,
      advance_recovery_reference AS recoveryReference
      ${dailySettlement ? `, (SELECT GROUP_CONCAT(DISTINCT substr(a.attendance_date,1,7))
        FROM standard_salary_daily_allocations a WHERE a.payment_id=p.id) AS allocatedMonths` : ""}
      FROM employee_payments p
      WHERE employee_id = ? AND payment_date BETWEEN ? AND ?
      ORDER BY payment_date, created_at, id`).bind(employeeId, start, close).all<{
        id: string; date: string; kind: string; amount: number; reference: string;
        year: number | null; month: number | null; recovery: number; recoveryReference: string | null; allocatedMonths?: string | null;
      }>(),
    shared ? db.prepare(`SELECT id, payment_date AS date, reference_number AS reference, advance_recovered_paise AS amount
      FROM payroll_payments WHERE employee_id = ? AND payment_date BETWEEN ? AND ? AND advance_recovered_paise > 0
      ORDER BY payment_date, created_at, id`).bind(employeeId, start, close)
      .all<{id: string; date: string; reference: string; amount: number}>() : null,
    shared ? db.prepare("SELECT COALESCE(SUM(advance_recovered_paise), 0) AS total FROM payroll_payments WHERE employee_id = ? AND payment_date < ?")
      .bind(employeeId, start).first<number>("total") : 0,
  ]);
  // Use the same month calculation and historical salary snapshots as payment validation.
  const readEarnings = async (year: number, month: number) => {
    const salary = employeeSalaryQuery(year, month, employeeId, shared, dailySettlement);
    return standardEarnings(await db.prepare(salary.sql).bind(...salary.params).first<Earnings>());
  };
  let priorEarnings = 0;
  for (let offset = 0; offset < periods.results.length; offset += 10) {
    const queries = periods.results.slice(offset, offset + 10).map(period => employeeSalaryQuery(period.year, period.month, employeeId, shared, dailySettlement));
    const combined = queries.map(query => `SELECT payablePaise FROM (${query.sql})
      WHERE legacyStandard = 1 OR COALESCE(settlementOwner, '') NOT IN ('BUSINESS', 'RECONCILIATION')`).join(" UNION ALL ");
    priorEarnings += await db.prepare(`SELECT COALESCE(SUM(payablePaise), 0) AS total FROM (${combined})`)
      .bind(...queries.flatMap(query => query.params)).first<number>("total") ?? 0;
  }
  const openingPaise = priorEarnings - (priorCash ?? 0) + (priorPayrollRecovery ?? 0);
  const earnings = await readEarnings(year, month);
  const rows: StatementEntry[] = [];
  if (earnings) {
    for (const [id, particulars, amount] of [
      ["earned", "Attendance earnings", earnings.earnedPaise],
      ["overtime", "Overtime", earnings.overtimePaise],
      ["fine", "Applied fines", earnings.payablePaise - earnings.earnedPaise - earnings.overtimePaise],
    ] as const) {
      if (amount) rows.push({ id, date: close, particulars, reference: "", earningsPaise: amount, paymentsPaise: 0, nonCashPaise: 0 });
    }
  }
  let salaryPaidPaise = 0, advancePaidPaise = 0, recoveredPaise = 0;
  for (const payment of payments.results) {
    const advance = payment.kind === "ADVANCE";
    if (advance) advancePaidPaise += payment.amount;
    else salaryPaidPaise += payment.amount;
    const months = payment.allocatedMonths?.split(",").sort().join(", ")
      ?? (payment.year && payment.month ? `${payment.year}-${String(payment.month).padStart(2,"0")}` : "");
    const period = months ? ` (${months})` : "";
    rows.push({ id: payment.id, date: payment.date, particulars: advance ? "Advance payment" : `Salary payment${period}`,
      reference: payment.reference, earningsPaise: 0, paymentsPaise: payment.amount, nonCashPaise: 0 });
    if (payment.recovery > 0) {
      recoveredPaise += payment.recovery;
      // Standard recovery reduces salary due and outstanding advances equally.
      rows.push({ id: `${payment.id}-recovery`, date: payment.date, particulars: "Advance recovery",
        reference: payment.recoveryReference ?? "", earningsPaise: 0, paymentsPaise: 0, nonCashPaise: 0, recoveryPaise: payment.recovery });
    }
  }
  for (const recovery of payrollRecoveries?.results ?? []) {
    recoveredPaise += recovery.amount;
    // A Business recovery lowers the shared advance balance outside Standard salary.
    rows.push({ id: `payroll-${recovery.id}`, date: recovery.date, particulars: "Advance recovery through Payroll",
      reference: recovery.reference, earningsPaise: 0, paymentsPaise: 0, nonCashPaise: recovery.amount, recoveryPaise: recovery.amount });
  }
  let closingPaise = openingPaise;
  const transactions = rows.sort((a, b) => a.date.localeCompare(b.date)).map(row => {
    closingPaise += row.earningsPaise - row.paymentsPaise + row.nonCashPaise;
    return { ...row, runningPaise: closingPaise };
  });
  return { openingPaise, closingPaise, earnedPaise: earnings?.payablePaise ?? 0, salaryPaidPaise, advancePaidPaise, recoveredPaise, transactions };
}
