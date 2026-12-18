import { employeeSalaryQuery } from "./standard-employee-salary.service";
import { readDatedSalary } from "./unified-salary-settlement.service";
import { hasUnifiedSalarySettlement, hasSalaryDateOwnership } from "./employee-salary-date.service";
import { getKolkataTodayIso } from "@tavattam/shared";
import { salaryAdvanceMovements } from "./salary-wallet.service";

type StatementRow = {
  id: string; date: string; particulars: string; reference: string;
  earningsPaise: number; paymentsPaise: number; nonCashPaise: number; recoveryPaise?: number;
};

export async function readBusinessSalaryStatement(db: D1Database, employeeId: string, start: string, sharedAdvances: boolean, includeDrafts = true) {
  const [year, month] = start.split("-").map(Number) as [number, number];
  const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const today = getKolkataTodayIso();
  const close = [monthEnd, today].sort()[0]!;
  const movements = salaryAdvanceMovements(sharedAdvances);
  const dated = await hasSalaryDateOwnership(db);
  const unified = dated && await hasUnifiedSalarySettlement(db);
  const datedSalary = unified && start <= close ? await readDatedSalary(db, employeeId, close, today) : null;
  const legacyStandard = new Map<string,{ earnedPaise: number; overtimePaise: number; payablePaise: number }>();
  if (datedSalary) {
    for (const flag of datedSalary.flags) {
      if (flag.reason !== "LEGACY_STANDARD_PERIOD") continue;
      const [legacyYear,legacyMonth] = flag.period.split("-").map(Number) as [number,number];
      const query = employeeSalaryQuery(legacyYear,legacyMonth,employeeId,sharedAdvances,true);
      const earnings = await db.prepare(query.sql).bind(...query.params)
        .first<{ earnedPaise: number; overtimePaise: number; payablePaise: number }>();
      if (earnings) legacyStandard.set(flag.period,earnings);
    }
  }
  const finalized = "pe.status IN ('APPROVED','PARTIALLY_PAID','PAID')";
  // Old drafts can cover an entire month. In a mixed month their date coverage
  // cannot be proven, so omit them from the combined balance.
  const payrollStatus = unified || !includeDrafts ? `AND ${finalized}` : dated ? `AND (
    ${finalized} OR NOT EXISTS (SELECT 1 FROM employee_salary_date_ownership d
      WHERE d.employee_id=pe.employee_id AND d.source='STANDARD'
        AND substr(d.attendance_date,1,7)=printf('%04d-%02d',pe.year,pe.month))
  )` : "";
  // A historical monthly payroll entry lacks dated allocations. Its amounts
  // remain visible as recorded and mixed ambiguous dates are flagged for review.
  const standard = dated ? [
    db.prepare(`SELECT g.attendance_date AS date, g.base AS base, g.ot AS overtime, g.net_paise AS net
      FROM standard_salary_daily_earnings g JOIN employee_salary_date_ownership d USING(employee_id,attendance_date)
      WHERE g.employee_id = ? AND d.source = 'STANDARD' AND g.attendance_date BETWEEN ? AND ?
      ORDER BY g.attendance_date`).bind(employeeId, start, close),
    db.prepare(`SELECT COALESCE((SELECT SUM(g.net_paise) FROM standard_salary_daily_earnings g
        JOIN employee_salary_date_ownership d USING(employee_id,attendance_date)
        WHERE g.employee_id = ?1 AND d.source = 'STANDARD' AND g.attendance_date < ?2), 0)
      - COALESCE((SELECT SUM(amount_paise + advance_recovered_paise) FROM employee_payments
        WHERE employee_id=?1 AND payment_kind='SALARY' AND payment_date < ?2), 0) AS total,
      COALESCE((SELECT SUM(g.net_paise) FROM standard_salary_daily_earnings g
        JOIN employee_salary_date_ownership d USING(employee_id,attendance_date)
        WHERE g.employee_id=?1 AND d.source = 'STANDARD' AND g.attendance_date < ?2),0) AS legacyEarned`)
      .bind(employeeId,start),
    db.prepare(`SELECT period, reason FROM employee_salary_date_reconciliation
      WHERE employee_id = ? AND period IN ('*', ?) ORDER BY period,reason`).bind(employeeId, start.slice(0,7)),
  ] : [];
  const [entries, opening, cash, advances, outstanding, standardDays, standardOpening, reconciliation] = await db.batch([
    db.prepare(`SELECT id, status, earned_gross_paise AS earnedPaise, total_deductions_paise AS deductionsPaise,
      net_payable_paise AS netPaise, paid_amount_paise AS paidPaise, balance_paise AS balancePaise,
      CASE WHEN json_valid(calculation_snapshot_json) THEN COALESCE(
        json_extract(calculation_snapshot_json, '$.breakdown.overtimeAmountPaise'),
        json_extract(calculation_snapshot_json, '$.result.overtimeAmountPaise'), 0) ELSE 0 END AS overtimePaise
      FROM payroll_entries pe WHERE pe.employee_id = ? AND year = ? AND month = ? ${payrollStatus}`).bind(employeeId, year, month),
    db.prepare(`SELECT
      COALESCE((SELECT SUM(net_payable_paise) FROM payroll_entries pe WHERE pe.employee_id = ?
        AND (year < ? OR (year = ? AND month < ?)) ${payrollStatus}), 0)
      - COALESCE((SELECT SUM(amount_paise) FROM payroll_payments WHERE employee_id = ? AND payment_date < ?), 0)
      ${dated ? "" : `- COALESCE((SELECT SUM(issued_paise - recovered_paise) FROM ${movements} WHERE employee_id = ? AND payment_date < ?), 0)`} AS total`)
      .bind(employeeId, year, year, month, employeeId, start, ...(dated ? [] : [employeeId,start])),
    db.prepare(`SELECT id, payment_date AS date, amount_paise AS amount, reference_number AS reference, 'BUSINESS_SALARY' AS kind,
      printf('%04d-%02d', year, month) AS period, ${sharedAdvances ? "advance_recovered_paise" : "0"} AS recovery
      FROM payroll_payments WHERE employee_id = ? AND payment_date BETWEEN ? AND ?
      ORDER BY payment_date, created_at, id`).bind(employeeId, start, close),
    db.prepare(`SELECT id, payment_date AS date, ${dated ? "amount_paise" : "CASE WHEN payment_kind = 'ADVANCE' THEN amount_paise ELSE 0 END"} AS amount,
      payment_kind AS kind, printf('%04d-%02d',salary_year,salary_month) AS period,
      reference, advance_recovered_paise AS recovery
      ${unified ? `, (SELECT GROUP_CONCAT(DISTINCT substr(a.attendance_date,1,7))
        FROM employee_salary_daily_allocations a WHERE a.payment_id=p.id) AS allocatedMonths` : ""}
      FROM employee_payments p WHERE employee_id = ? AND payment_date BETWEEN ? AND ?
      AND ${dated ? "payment_kind IN ('ADVANCE','SALARY')" : "(payment_kind = 'ADVANCE' OR advance_recovered_paise > 0)"} ORDER BY payment_date, created_at, id`).bind(employeeId, start, close),
    db.prepare(`SELECT COALESCE(SUM(issued_paise - recovered_paise), 0) AS total
      FROM ${movements} WHERE employee_id = ? AND payment_date <= ?`).bind(employeeId, close),
    ...standard,
  ]);
  const payroll = entries?.results[0] as {
    id: string; status: string; earnedPaise: number; overtimePaise: number; deductionsPaise: number;
    netPaise: number; paidPaise: number; balancePaise: number;
  } | undefined;
  type Payment = { id: string; date: string; amount: number; reference: string; recovery: number; period?: string; kind?: string; allocatedMonths?: string | null };
  const openingPaise = Number((opening?.results[0] as { total?: number })?.total ?? 0) + Number((standardOpening?.results[0] as { total?: number })?.total ?? 0) +
    (datedSalary?.days.filter(day => day.date < start).reduce((sum,day) => sum + day.net,0) ?? 0) -
    (datedSalary ? Number((standardOpening?.results[0] as { legacyEarned?: number })?.legacyEarned ?? 0) : 0) + [...legacyStandard.entries()]
    .filter(([period]) => period < start.slice(0,7)).reduce((sum,[,entry]) => sum + entry.payablePaise,0);
  const rows: StatementRow[] = [];
  const monthDays = datedSalary?.days.filter(day => day.date >= start) ?? [];
  const monthEarnings = {
    regularPaise: monthDays.reduce((sum,day) => sum + day.regular,0),
    overtimePaise: monthDays.reduce((sum,day) => sum + day.overtime,0),
  };
  let standardNet = 0;
  for (const day of (datedSalary?.days.filter(day => day.date >= start).map(day => ({ ...day, base: day.regular })) ??
    (unified ? [] : standardDays?.results ?? [])) as { date: string; base: number; overtime: number; net: number; source?: string }[]) {
    const net = Number(day.net);
    const date = String(day.date);
    standardNet += net;
    const source = day.source === "BUSINESS" ? "Business" : "Standard";
    for (const [key, particulars, earningsPaise] of [
      ["base", source + " attendance earnings", Number(day.base)],
      ["ot", source + " overtime", Number(day.overtime)],
      ["deductions", source + " salary deductions", net - Number(day.base) - Number(day.overtime)],
    ] as const) {
      if (earningsPaise) rows.push({ id: `standard-${date}-${key}`, date, particulars, reference: "",
        earningsPaise, paymentsPaise: 0, nonCashPaise: 0 });
    }
  }

  const historicalStandard = legacyStandard.get(start.slice(0,7));
  if (historicalStandard && start <= close) {
    standardNet += historicalStandard.payablePaise;
    for (const [id,particulars,earningsPaise] of [
      ["legacy-salary","Standard attendance earnings",historicalStandard.earnedPaise],
      ["legacy-ot","Standard overtime",historicalStandard.overtimePaise],
      ["legacy-deduction","Standard salary deductions",
        historicalStandard.payablePaise - historicalStandard.earnedPaise - historicalStandard.overtimePaise],
    ] as const) {
      if (earningsPaise) rows.push({ id,date:close,particulars,reference:"",earningsPaise,paymentsPaise:0,nonCashPaise:0 });
    }
  }

  if (payroll && start <= close) {
    for (const [id, particulars, amount] of [
      ["salary", "Attendance earnings", payroll.earnedPaise], ["overtime", "Overtime", payroll.overtimePaise],
      ["deductions", "Payroll deductions", -payroll.deductionsPaise],
      ["adjustment", "Net salary adjustment", payroll.netPaise - (payroll.earnedPaise + payroll.overtimePaise - payroll.deductionsPaise)],
    ] as const) {
      if (amount) rows.push({ id, date: close, particulars, reference: "", earningsPaise: amount, paymentsPaise: 0, nonCashPaise: 0 });
    }
  }

  let salaryPaidPaise = 0;
  let advancePaidPaise = 0;
  let recoveredPaise = 0;
  function appendPayment(payment: Payment, payrollPayment: boolean) {
    const isStandardSalary = dated && payment.kind === "SALARY";
    const salary = payrollPayment || isStandardSalary;
    const id = (payrollPayment ? "payroll-" : "employee-") + payment.id;
    const months = payment.allocatedMonths?.split(",").sort().join(", ") ?? payment.period;
    if (payment.amount) rows.push({ id, date: payment.date, particulars: salary ? months ? `Salary payment (${months})` : "Salary payment" : "Advance payment",
      reference: payment.reference, earningsPaise: 0, paymentsPaise: payment.amount, nonCashPaise: 0 });
    if (payment.recovery) rows.push({ id: id + "-recovery", date: payment.date, particulars: "Advance recovery",
      reference: payment.reference, earningsPaise: 0, paymentsPaise: 0,
      nonCashPaise: dated ? (isStandardSalary ? -payment.recovery : 0) : payment.recovery, recoveryPaise: payment.recovery });
    recoveredPaise += payment.recovery;
    if (salary) salaryPaidPaise += payment.amount;
    else advancePaidPaise += payment.amount;
  }
  for (const payment of cash?.results as Payment[] ?? []) appendPayment(payment, true);
  for (const payment of advances?.results as Payment[] ?? []) appendPayment(payment, false);

  let closingPaise = openingPaise;
  const transactions = rows.sort((a, b) => a.date.localeCompare(b.date)).map(row => {
    closingPaise += row.earningsPaise - (dated && row.particulars === "Advance payment" ? 0 : row.paymentsPaise) + row.nonCashPaise;
    return { ...row, runningPaise: closingPaise };
  });
  if (historicalStandard) {
    monthEarnings.regularPaise += historicalStandard.earnedPaise;
    monthEarnings.overtimePaise += historicalStandard.overtimePaise;
  }
  if (payroll && start <= close) {
    monthEarnings.regularPaise += payroll.earnedPaise;
    monthEarnings.overtimePaise += payroll.overtimePaise;
  }
  return {
    monthEarnings,
    payroll: payroll ?? null,
    outstandingAdvancePaise: ((outstanding?.results[0] as { total: number } | undefined)?.total ?? 0),
    statement: { openingPaise, closingPaise, earnedPaise: start <= close ? (payroll?.netPaise ?? 0) + standardNet : 0,
      ...(dated && { reconciliation: datedSalary?.flags.filter(flag => flag.period === "*" || flag.period === start.slice(0,7)) ?? reconciliation?.results ?? [] }),
      salaryPaidPaise, advancePaidPaise, recoveredPaise, transactions },
  };
}
