import {
  approvedAttendanceFineSchema, calculateEmployeeSalary, getDaysInMonth, getKolkataTodayIso,
  recordedAttendanceFinesSchema, type PayrollAttendanceData,
} from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { sha256 } from "../lib/crypto";
import { companyWalletAccountId } from "./company-wallet.service";
import { collectPunctualityPolicyReviews } from "./employee-late-policies.service";
import { readAttendanceJson, splitApprovedHalfDay } from "./employee-leave-calendar.service";
import { collectPayrollOvertime, missingStatutoryOvertimeWage, pendingPayrollOvertime } from "./payroll-attendance.service";
import { getPeriodPayrollSettings, getPeriodSalary } from "./payroll-configuration.service";
import {
  hasUnreconciledPayrollRecovery, noLaterSalaryAdvanceRecovery, prepareSalaryWalletDisbursement,
  salaryAdvanceRecoveryAvailable,
} from "./salary-wallet.service";
import { salaryPaymentExceedsPayable } from "./standard-salary-settlement.service";

type StandardDay = {
  date: string; salary: number; base: number; ot: number; net: number; fine: number;
  recovered_payment_id: string | null; clearance_start: string | null; clearance_end: string | null;
  settled: number; legacyNet: number | null;
};
type BusinessDay = Parameters<typeof collectPunctualityPolicyReviews>[0][number] &
  Parameters<typeof collectPayrollOvertime>[0][number] & {
    attendance_date: string; verification_status: string | null; unresolvedOvertime: number;
  };

type DayAmounts = {
  regular: number; overtime: number; fine: number; monthlyDeduction: number; net: number;
};
type SalaryDay = DayAmounts & {
  date: string; source: "STANDARD" | "BUSINESS"; settled: number; frozen: boolean;
};
type Reconciliation = { period: string; reason: string };

const emptyAmounts: DayAmounts = { regular: 0, overtime: 0, fine: 0, monthlyDeduction: 0, net: 0 };

function businessPaidUnits(day: BusinessDay) {
  const split = splitApprovedHalfDay(day.approved_leave, day.status, day.verification_status);
  if (split) return split.paid + split.worked * 0.5;
  if (["FULL_DAY", "PAID_LEAVE", "ON_LEAVE", "HOLIDAY", "WEEKLY_OFF"].includes(day.status)) return 1;
  return day.status.startsWith("HALF_DAY") ? 0.5 : 0;
}

function approvedBusinessFines(day: BusinessDay, reviews: ReturnType<typeof collectPunctualityPolicyReviews>) {
  const snapshot = readAttendanceJson<{ dailyFines?: unknown; approvedFines?: Record<string, unknown>;
    calendarDay?: { kind?: string } }>(day.shift_snapshot);
  if (!day.check_out_time || day.approved_leave || (snapshot?.calendarDay?.kind ?? "WORKDAY") !== "WORKDAY") return [];
  const proposals = recordedAttendanceFinesSchema.safeParse(snapshot?.dailyFines).data;
  return Object.values(snapshot?.approvedFines ?? {}).flatMap(value => {
    const approval = approvedAttendanceFineSchema.safeParse(value).data;
    const fine = approval ? proposals?.[approval.reason] : undefined;
    if (!approval || fine?.deduction !== "FIXED" || approval.amountPaise > (fine.fixedAmountPaise ?? 0)) return [];
    if (fine.reason !== "OTHER") {
      const matching = (fine.reason === "LATE_ARRIVAL" ? reviews.late : reviews.early).some(({ date, minutes, condition }) =>
        date === day.attendance_date && fine.minutes === minutes && fine.deduction === condition.deduction &&
        fine.leaveDays === condition.leaveDays && fine.fixedAmountPaise === condition.fixedAmountPaise);
      if (!matching) return [];
    }
    return [{ ...approval, date: day.attendance_date }];
  });
}

// A fine may be cleared after the attendance period closes. Its recovery eligibility
// follows the report or payment date, while attendance stays within the selected period.
export async function readDatedSalary(db: D1Database, employeeId: string, through: string, fineAsOf = through) {
  const [standard, business, frozen, reconciliation] = await db.batch([
    db.prepare(`SELECT g.attendance_date AS date, g.salary, g.base, g.ot, g.net_paise AS net,
      g.fine, g.recovered_payment_id, g.clearance_start, g.clearance_end,
      COALESCE(s.settled_paise,0) AS settled, (SELECT MAX(a.earnings_paise) FROM standard_salary_daily_allocations a
        WHERE a.employee_id=g.employee_id AND a.attendance_date=g.attendance_date) AS legacyNet
      FROM standard_salary_daily_earnings g JOIN employee_salary_date_ownership d USING(employee_id,attendance_date)
      LEFT JOIN standard_salary_settled_days s USING(employee_id,attendance_date)
      WHERE g.employee_id=? AND d.source='STANDARD' AND g.attendance_date<=? ORDER BY g.attendance_date`).bind(employeeId, through),
    db.prepare(`SELECT e.*, EXISTS(SELECT 1 FROM employee_overtime_sessions o WHERE o.attendance_id=e.id AND o.ended_at IS NULL) AS unresolvedOvertime
      FROM employee_attendance_records e JOIN employee_salary_date_ownership d USING(employee_id,attendance_date)
      WHERE e.employee_id=? AND d.source='BUSINESS' AND e.attendance_date<=? ORDER BY e.attendance_date`).bind(employeeId, through),
    db.prepare(`SELECT f.attendance_date AS date,f.regular_paise AS regular,f.overtime_paise AS overtime,f.fine_paise AS fine,
      f.monthly_deduction_paise AS monthlyDeduction,f.net_paise AS net,d.source,
      COALESCE((SELECT SUM(cash_paise + advance_offset_paise) FROM employee_salary_daily_allocations a
        WHERE a.employee_id=f.employee_id AND a.attendance_date=f.attendance_date),0) AS settled
      FROM employee_salary_frozen_days f JOIN employee_salary_date_ownership d USING(employee_id,attendance_date)
      WHERE f.employee_id=? AND f.attendance_date<=?`).bind(employeeId, through),
    db.prepare(`SELECT period,reason FROM employee_salary_date_reconciliation WHERE employee_id=? AND (period='*' OR period<=?)
      UNION SELECT printf('%04d-%02d',year,month),'FINALIZED_BUSINESS_PERIOD' FROM payroll_entries
      WHERE employee_id=? AND printf('%04d-%02d',year,month)<=? AND status IN ('APPROVED','PARTIALLY_PAID','PAID')
      ORDER BY 1,2`).bind(employeeId, through.slice(0,7), employeeId, through.slice(0,7)),
  ]);
  const flags = (reconciliation?.results ?? []) as Reconciliation[];
  const standardDays = (standard?.results ?? []) as StandardDay[];
  const businessDays = (business?.results ?? []) as BusinessDay[];
  const freezes = new Map(((frozen?.results ?? []) as Omit<SalaryDay, "frozen">[]).map(day => [day.date, day]));
  const monthKeys = [...new Set([...standardDays.map(d => d.date), ...businessDays.map(d => d.attendance_date), ...freezes.keys()]
    .map(date => date.slice(0,7)))].sort();
  const days: SalaryDay[] = [];
  const blockedDates: string[] = [];
  const statutoryWageBlockedDates: string[] = [];
  for (const period of monthKeys) {
    const legacy = flags.some(flag => flag.period === "*" || flag.period === period);
    const manual = standardDays.filter(day => day.date.startsWith(period));
    const automated = legacy ? [] : businessDays.filter(day => day.attendance_date.startsWith(period));
    const [config, settings] = automated.length ? await Promise.all([
      getPeriodSalary(db, employeeId, period + "-01"), getPeriodPayrollSettings(db, period + "-01"),
    ]) : [null, null];
    const [year, month] = period.split("-").map(Number) as [number, number];
    const monthDays = getDaysInMonth(year, month);
    const attendance: PayrollAttendanceData = {
      employeeId, year, month, totalMonthDays: monthDays, presentDays:0, paidLeaveDays:0, unpaidLeaveDays:0,
      halfDays:0, holidayDays:0, weeklyOffDays:0, otherPaidDays:0, payableDays:0,
      breakdown: { mode:"AUTOMATED", unpaidLeaveDays:0, absentDays:0, insufficientHoursDays:0, unresolvedDays:0, unpaidHalfDayUnits:0 },
    };
    const salary = config && { ...config, salaryAdvanceRecoveryPaise: 0 };
    const divisor = salary && settings ? calculateEmployeeSalary(salary, attendance, settings, year, month, 0).divisor : 1;
    // Standard uses its saved monthly salary rate. Business keeps its
    // configured divisor. Reserve settled regular earnings first, then cap
    // combined regular credits at the higher valid monthly rate.
    const monthCap = Math.max(salary?.monthlyGrossPaise ?? 0, ...manual.map(day => day.salary));
    let regularAvailable = monthCap;
    const monthDaysByDate = new Map<string, SalaryDay>();
    for (const [date, day] of freezes) {
      if (!date.startsWith(period)) continue;
      const oldPaid = manual.find(row => row.date === date)?.settled ?? 0;
      monthDaysByDate.set(date, { ...day, frozen: true, settled: day.source === "STANDARD" ? oldPaid : day.settled });
      regularAvailable -= day.regular;
    }
    for (const day of manual) {
      if (monthDaysByDate.has(day.date) || day.legacyNet == null) continue;
      const regular = Math.max(day.base, day.legacyNet - day.ot);
      monthDaysByDate.set(day.date, { date: day.date, source: "STANDARD", regular, overtime: day.ot,
        fine: regular + day.ot - day.legacyNet, monthlyDeduction: 0, net: day.legacyNet,
        settled: day.settled, frozen: true });
      regularAvailable -= regular;
    }

    let businessUnits = 0;
    const entries = [
      ...manual.map(day => ({ date: day.date, standard: day, business: null })),
      ...automated.map(day => ({ date: day.attendance_date, standard: null, business: day })),
    ].sort((a,b) => a.date.localeCompare(b.date));
    const completedBusiness: BusinessDay[] = [];
    for (const entry of entries) {
      const businessDay = entry.business;
      const previousUnits = businessUnits;
      if (businessDay) businessUnits += businessPaidUnits(businessDay);
      const open = businessDay && (businessDay.unresolvedOvertime || businessDay.status === "MISSING_CHECKOUT" ||
        businessDay.status === "ON_WORKING" || (businessDay.check_in_time && !businessDay.check_out_time));
      const overtime = businessDay ? collectPayrollOvertime([businessDay]) : undefined;
      const breakdown = { ...attendance.breakdown!, overtime };
      if (!monthDaysByDate.has(entry.date) && (open || (businessDay && (!salary || !settings || salary.payrollStatus !== "ACTIVE" ||
        pendingPayrollOvertime(breakdown, settings, employeeId) > 0)))) {
        blockedDates.push(entry.date);
        if (settings && missingStatutoryOvertimeWage(breakdown, settings, employeeId)) statutoryWageBlockedDates.push(entry.date);
        continue;
      }
      if (businessDay) completedBusiness.push(businessDay);
      if (monthDaysByDate.has(entry.date)) continue;
      const regularDue = entry.standard?.base ?? (salary ?
        Math.round(salary.monthlyGrossPaise * businessUnits / divisor) -
        Math.round(salary.monthlyGrossPaise * previousUnits / divisor) : 0);
      const regular = Math.min(Math.max(0, regularAvailable), regularDue);
      regularAvailable -= regular;
      const overtimePaise = entry.standard?.ot ?? (salary && settings ? calculateEmployeeSalary(salary, {
        ...attendance, breakdown: { ...attendance.breakdown!, overtime },
      }, settings, year, month, regular).overtimeAmountPaise ?? 0 : 0);
      const net = entry.standard ? Math.max(0, entry.standard.net - (regularDue - regular)) : regular + overtimePaise;
      monthDaysByDate.set(entry.date, { ...emptyAmounts, date: entry.date, source: entry.standard ? "STANDARD" : "BUSINESS",
        regular, overtime: overtimePaise, fine: regular + overtimePaise - net, net, settled: 0, frozen: false });
    }

    const dated = [...monthDaysByDate.values()].sort((a,b) => a.date.localeCompare(b.date));
    if (salary && settings && completedBusiness.length) {
      const businessGross = dated.filter(day => day.source === "BUSINESS").reduce((sum,day) => sum + day.regular,0);
      const reviews = collectPunctualityPolicyReviews(completedBusiness);
      const fineEvidence = new Map(completedBusiness.map(day => [day.attendance_date, approvedBusinessFines(day,reviews)
        .filter(fine => monthDaysByDate.get(day.attendance_date)?.frozen ||
          (fine.clearedOn <= fineAsOf && fine.recoverBy >= fineAsOf && fine.recoverBy >= getKolkataTodayIso()))]));
      const total = calculateEmployeeSalary(salary, { ...attendance, breakdown: { ...attendance.breakdown!,
        overtime: collectPayrollOvertime(completedBusiness), approvedAttendanceFines: [...fineEvidence.values()].flat(),
      } }, settings, year, month, businessGross);
      let deductions = Math.max(0, total.totalDeductionsPaise - (total.attendanceFineDeductionPaise ?? 0) -
        dated.reduce((sum,day) => sum + day.monthlyDeduction,0));
      let fines = Math.max(0, (total.attendanceFineDeductionPaise ?? 0) -
        dated.filter(day => day.source === "BUSINESS").reduce((sum,day) => sum + day.fine,0));
      const openBusiness = dated.filter(day => day.source === "BUSINESS" && !day.frozen);
      for (const day of openBusiness) {
        day.monthlyDeduction = Math.min(day.net, deductions);
        deductions -= day.monthlyDeduction;
        day.net -= day.monthlyDeduction;
      }
      // Apply validated fines to the incident first. If its earnings are
      // insufficient, carry the remaining deduction within the same period.
      for (const day of openBusiness) {
        const amount = (fineEvidence.get(day.date) ?? []).reduce((sum,fine) => sum + fine.amountPaise,0);
        day.fine = Math.min(day.net, fines, amount);
        fines -= day.fine;
        day.net -= day.fine;
      }
      for (const day of openBusiness) {
        const additional = Math.min(day.net, fines);
        day.fine += additional;
        fines -= additional;
        day.net -= additional;
      }
    }
    days.push(...dated);
  }
  return { days, flags, blockedDates: blockedDates.sort(), statutoryWageBlockedDates, standardDays };
}

export const salaryRevision = `json_array(
  COALESCE((SELECT revision FROM employee_salary_source_revisions WHERE scope=e.id),0),
  COALESCE((SELECT revision FROM employee_salary_source_revisions WHERE scope='PAYROLL_SETTINGS'),0),
  date('now','+330 minutes'))`;

export async function readSalaryRevision(db: D1Database, employeeId: string) {
  const revision = await db.prepare(`SELECT ${salaryRevision} AS revision FROM employees e
    LEFT JOIN users u ON u.id=e.user_id WHERE e.id=? AND (e.user_id IS NULL OR u.role NOT IN ('OWNER','SUPER_ADMIN','CLIENT'))`)
    .bind(employeeId).first<string>("revision");
  if (revision == null) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  return revision;
}

async function settlementQuote(db: D1Database, employeeId: string, date: string, salaryThrough = date) {
  if (date > getKolkataTodayIso()) throw new ApiError(422, "FUTURE_PAYMENT_DATE", "Payment date cannot be in the future.");
  const revision = await readSalaryRevision(db, employeeId);
  const through = salaryThrough < date ? salaryThrough : date;
  const { days, flags, blockedDates, statutoryWageBlockedDates, standardDays } = await readDatedSalary(db, employeeId, through, date);
  const laterPayment = await db.prepare(`SELECT 1 FROM employee_payments
    WHERE employee_id=? AND unified_salary_payment=1 AND payment_date>? LIMIT 1`).bind(employeeId,date).first();
  if (laterPayment) throw new ApiError(409,"SALARY_PAYMENT_BACKDATED","Choose a date on or after the latest dated salary payment.");
  const outstandingLegacy = await db.prepare(`SELECT 1 FROM payroll_entries pe
    WHERE pe.employee_id=? AND pe.status IN ('APPROVED','PARTIALLY_PAID','PAID')
      AND printf('%04d-%02d',pe.year,pe.month)<=?
      AND pe.net_payable_paise > COALESCE((SELECT SUM(amount_paise) FROM payroll_payments WHERE payroll_entry_id=pe.id),0)
    LIMIT 1`).bind(employeeId,date.slice(0,7)).first();
  if (revision !== await readSalaryRevision(db, employeeId)) {
    throw new ApiError(409, "SALARY_CONFIRMATION_CHANGED", "Salary changed. Refresh the payment details and retry.");
  }
  const blocking = flags.filter(flag => flag.reason !== "FINALIZED_BUSINESS_PERIOD");
  const eligible = days.filter(day => day.net > day.settled && (!blockedDates[0] || day.date < blockedDates[0]) &&
    !blocking.some(flag => flag.period === "*" || flag.period <= day.date.slice(0,7)));
  return {
    revision, eligible: outstandingLegacy ? [] : eligible, standardDays, blockedDates, statutoryWageBlockedDates,
    flags, outstandingLegacy: Boolean(outstandingLegacy),
    payablePaise: outstandingLegacy ? 0 : eligible.reduce((sum,day) => sum + day.net - day.settled,0),
  };
}

export async function quoteUnifiedSalary(db: D1Database, employeeId: string, date: string, salaryThrough?: string) {
  const { eligible, payablePaise, flags, blockedDates, statutoryWageBlockedDates, outstandingLegacy } = await settlementQuote(db, employeeId, date, salaryThrough);
  return { dates: eligible, payablePaise, reconciliation: flags, blockedDates, statutoryWageBlockedDates, outstandingLegacy };
}

function requireStatutoryWageForSettlement(quote: Pick<Awaited<ReturnType<typeof settlementQuote>>, "blockedDates" | "statutoryWageBlockedDates">) {
  const [date] = quote.blockedDates;
  if (date && quote.statutoryWageBlockedDates.includes(date)) {
    throw new ApiError(409, "STATUTORY_OVERTIME_WAGE_REQUIRED", `Configure the statutory ordinary hourly wage for ${date} in Payroll Settings before settling this overtime.`);
  }
}

type Payment = {
  employeeId: string; date: string; amountPaise: number; paymentMode: string;
  reference: string; notes: string; advanceOffsetPaise: number; recoveryReference: string;
  idempotencyKey: string; salaryThrough?: string; confirmationToken?: string;
};

export async function confirmUnifiedSalary(db: D1Database, actor: string, input: Payment) {
  const quote = await settlementQuote(db,input.employeeId,input.date,input.salaryThrough);
  const total = input.amountPaise + input.advanceOffsetPaise;
  if (total > quote.payablePaise) {
    requireStatutoryWageForSettlement(quote);
    throw salaryPaymentExceedsPayable(total,quote.payablePaise);
  }
  let available = total;
  const datesToLock = [];
  for (const day of quote.eligible) {
    if (!available) break;
    if (!day.frozen) datesToLock.push(day.date);
    available -= Math.min(day.net - day.settled,available);
  }
  return {
    earnedPaise: quote.eligible.reduce((sum,day) => sum + day.net,0),
    settledPaise: quote.eligible.reduce((sum,day) => sum + day.settled,0),
    paymentPaise: input.amountPaise, remainingPaise: quote.payablePaise-total, datesToLock,
    token: await salaryConfirmationToken(actor,input,quote.revision),
  };
}

function salaryConfirmationToken(actor: string, input: Payment, revision: string) {
  return sha256(JSON.stringify([actor,input.employeeId,input.date,input.salaryThrough,input.amountPaise,input.advanceOffsetPaise,revision]));
}

export async function settleUnifiedSalary(db: D1Database, actor: string, input: Payment, expenseOnly = false) {
  const key = input.idempotencyKey;
  const hash = await sha256(JSON.stringify([
    input.employeeId, input.date, input.amountPaise, input.paymentMode, input.reference, input.notes,
    input.advanceOffsetPaise, input.recoveryReference, input.salaryThrough,
  ]));
  const operation = "UNIFIED_SALARY_SETTLEMENT";
  const readPayment = async () => {
    const prior = await db.prepare(`SELECT i.operation,i.actor_id AS actor,i.request_hash AS hash,p.id
      FROM idempotency_records i LEFT JOIN employee_payments p ON p.idempotency_key=i.key WHERE i.key=?`)
      .bind(key).first<{ operation: string; actor: string; hash: string; id: string | null }>();
    if (!prior) return null;
    if (prior.operation !== operation || prior.actor !== actor || prior.hash !== hash || !prior.id) {
      throw new ApiError(409, "DUPLICATE_EMPLOYEE_PAYMENT", "This payment key was already used for a different request.");
    }
    const rows = await db.prepare(`SELECT attendance_date AS date,cash_paise AS cashPaise,advance_offset_paise AS advanceOffsetPaise
      FROM employee_salary_daily_allocations WHERE payment_id=? ORDER BY attendance_date`).bind(prior.id).all();
    return { id: prior.id, amountPaise: input.amountPaise, advanceOffsetPaise: input.advanceOffsetPaise, allocations: rows.results };
  };
  const previous = await readPayment();
  if (previous) return { ...previous, replayed: true };

  const quote = await settlementQuote(db, input.employeeId, input.date,input.salaryThrough).catch(async error => {
    const replay = await readPayment();
    if (replay) return { replay };
    throw error;
  });
  if ("replay" in quote) return { ...quote.replay,replayed:true };
  if (input.confirmationToken && input.confirmationToken !== await salaryConfirmationToken(actor,input,quote.revision)) {
    const replay = await readPayment();
    if (replay) return { ...replay, replayed: true };
    throw new ApiError(409,"SALARY_CONFIRMATION_CHANGED","Salary changed. Review the payment again.");
  }
  let remaining = input.amountPaise + input.advanceOffsetPaise;
  if (remaining > quote.payablePaise) {
    const replay = await readPayment();
    if (replay) return { ...replay, replayed: true };
    if (quote.outstandingLegacy || quote.flags.some(flag => flag.reason !== "FINALIZED_BUSINESS_PERIOD")) {
      throw new ApiError(409, "SALARY_PERIOD_RECONCILIATION_REQUIRED", "Resolve the earlier undated salary obligations before paying these dates.");
    }
    requireStatutoryWageForSettlement(quote);
    throw salaryPaymentExceedsPayable(remaining, quote.payablePaise);
  }
  let offset = input.advanceOffsetPaise;
  const allocations: { day: SalaryDay; cash: number; offset: number }[] = [];
  for (const day of quote.eligible) {
    if (!remaining) break;
    const allocated = Math.min(remaining, day.net - day.settled);
    const recovery = Math.min(offset, allocated);
    allocations.push({ day, cash: allocated - recovery, offset: recovery });
    remaining -= allocated;
    offset -= recovery;
  }
  const periods = new Set(allocations.map(({ day }) => day.date.slice(0,7)));
  const fines = quote.standardDays.filter(day => periods.has(day.date.slice(0,7)) && day.fine > 0 && day.clearance_end && !day.recovered_payment_id);
  for (const day of fines) {
    const due = quote.eligible.filter(item => item.date.startsWith(day.date.slice(0,7))).reduce((sum,item) => sum + item.net - item.settled,0);
    const covering = allocations.filter(item => item.day.date.startsWith(day.date.slice(0,7))).reduce((sum,item) => sum + item.cash + item.offset,0);
    if (due !== covering || input.date < (day.clearance_start ?? "") ||
        input.date > day.clearance_end! || getKolkataTodayIso() > day.clearance_end!) {
      throw new ApiError(409, "FINE_SETTLEMENT_REQUIRED", "Settle the affected salary month in full within the fine recovery window.");
    }
  }

  const id = crypto.randomUUID();
  const first = allocations[0]!.day;
  const [year,month] = first.date.split("-").map(Number);
  const json = JSON.stringify(allocations);
  const movements = "employee_salary_advance_movements";
  const firstPeriod = first.date.slice(0,7);
  // Keep the existing per-period recovery protections. Advances never reduce
  // dated earnings unless the administrator explicitly includes a recovery.
  const availableRecovery = input.advanceOffsetPaise ? await db.prepare(`
    SELECT CASE WHEN NOT ${hasUnreconciledPayrollRecovery("?1")}
      AND ${noLaterSalaryAdvanceRecovery("?1", movements).replace("payment_date > ?", "payment_date > ?2")} THEN MAX(0,MIN(
      (${salaryAdvanceRecoveryAvailable("?1", movements).replace("payment_date <= ?", "payment_date <= ?2")}),
      ?3 - COALESCE((SELECT SUM(amount) FROM (
        SELECT advance_offset_paise AS amount FROM standard_salary_daily_allocations WHERE employee_id=?1 AND substr(attendance_date,1,7)=?4
        UNION ALL SELECT advance_offset_paise FROM employee_salary_daily_allocations WHERE employee_id=?1 AND substr(attendance_date,1,7)=?4
      )),0))) ELSE 0 END AS available`)
    .bind(input.employeeId,input.date,Math.floor(quote.eligible.filter(day => day.date.startsWith(firstPeriod))
      .reduce((sum,day) => sum + day.regular,0)/2),firstPeriod).first<number>("available") : 0;
  if (input.advanceOffsetPaise > (availableRecovery ?? 0) || (input.advanceOffsetPaise &&
    (allocations.some(({ day, offset }) => offset && (day.fine || !day.date.startsWith(firstPeriod))) || fines.length))) {
    throw new ApiError(409, "ADVANCE_RECOVERY_NOT_AVAILABLE", "The requested advance recovery exceeds the eligible balance or period limit.");
  }
  await db.batch([
    db.prepare(`INSERT INTO employee_payments (id,employee_id,source_account_id,amount_paise,payment_date,payment_mode,
      reference,notes,recorded_by,idempotency_key,salary_year,salary_month,payment_kind,unified_salary_payment,
      advance_recovered_paise,advance_recovery_reference,advance_recovery_limit_paise)
      SELECT ?,e.id,fa.id,?,?,?,?,?,?,?, ?,?,'SALARY',1,?,?,?
      FROM employees e LEFT JOIN users u ON u.id=e.user_id
      LEFT JOIN financial_accounts fa ON fa.id=? AND fa.project_id IS NULL AND fa.holder_type='COMPANY' AND fa.holder_employee_id IS NULL
      WHERE e.id=? AND (u.id IS NULL OR u.role NOT IN ('OWNER','SUPER_ADMIN','CLIENT'))
        AND (? OR fa.available_paise>=?)
        AND ${salaryRevision}=?
        AND NOT EXISTS (SELECT 1 FROM idempotency_records WHERE key=?)
        AND NOT EXISTS (SELECT 1 FROM employee_payments WHERE idempotency_key=?)`)
      .bind(id,input.amountPaise,input.date,input.paymentMode,input.reference,input.notes,actor,key,year,month,
        input.advanceOffsetPaise,input.advanceOffsetPaise ? input.recoveryReference : null,input.advanceOffsetPaise ? availableRecovery : null,
        expenseOnly ? null : companyWalletAccountId,input.employeeId,Number(expenseOnly),input.amountPaise,quote.revision,key,key),
    db.prepare(`INSERT INTO idempotency_records (key,operation,actor_id,request_hash)
      SELECT idempotency_key,?,recorded_by,? FROM employee_payments WHERE id=?`).bind(operation,hash,id),
    db.prepare(`INSERT INTO employee_salary_frozen_days (employee_id,attendance_date,regular_paise,overtime_paise,fine_paise,
      monthly_deduction_paise,net_paise)
      SELECT p.employee_id,j.value->>'$.day.date',j.value->>'$.day.regular',j.value->>'$.day.overtime',j.value->>'$.day.fine',
        j.value->>'$.day.monthlyDeduction',j.value->>'$.day.net'
      FROM employee_payments p CROSS JOIN json_each(?) j WHERE p.id=?
      ON CONFLICT(employee_id,attendance_date) DO NOTHING`).bind(json,id),
    db.prepare(`INSERT INTO employee_salary_daily_allocations (payment_id,employee_id,attendance_date,cash_paise,advance_offset_paise)
      SELECT p.id,p.employee_id,j.value->>'$.day.date',j.value->>'$.cash',j.value->>'$.offset'
      FROM employee_payments p CROSS JOIN json_each(?) j WHERE p.id=?`).bind(json,id),
    db.prepare(`INSERT INTO employee_salary_daily_allocations (payment_id,employee_id,attendance_date,cash_paise,advance_offset_paise)
      SELECT id,employee_id,'',0,0 FROM employee_payments p WHERE id=? AND (
        amount_paise<>(SELECT COALESCE(SUM(cash_paise),0) FROM employee_salary_daily_allocations WHERE payment_id=p.id)
        OR advance_recovered_paise<>(SELECT COALESCE(SUM(advance_offset_paise),0) FROM employee_salary_daily_allocations WHERE payment_id=p.id))`).bind(id),
    db.prepare(`UPDATE manual_employee_fine_clearances SET recovered_payment_id=?
      WHERE recovered_payment_id IS NULL AND attendance_date IN (SELECT value FROM json_each(?))
        AND employee_id=(SELECT employee_id FROM employee_payments WHERE id=?)`)
      .bind(id,JSON.stringify(fines.map(day => day.date)),id),
    ...(expenseOnly ? [db.prepare(`
      INSERT INTO expenses (id, category, description, amount_paise, amount_paid_paise, payment_status,
        expense_date, payee_name, reference, payment_method, notes, created_by)
      SELECT p.id,'Employee Salary','Salary payment',p.amount_paise,p.amount_paise,'PAID',
        p.payment_date,e.full_name,p.reference,p.payment_mode,p.notes,p.recorded_by
      FROM employee_payments p JOIN employees e ON e.id=p.employee_id WHERE p.id=?`).bind(id)]
      : prepareSalaryWalletDisbursement(db,id,"EMPLOYEE_PAYMENT")),
  ]);
  const receipt = await readPayment();
  if (receipt) return { ...receipt, replayed: receipt.id !== id };
  const funds = await db.prepare("SELECT available_paise FROM financial_accounts WHERE id=?").bind(companyWalletAccountId).first<number>("available_paise");
  if (funds == null || funds < input.amountPaise) throw new ApiError(409, "INSUFFICIENT_COMPANY_FUNDS", "The Company Wallet has insufficient available funds.");
  throw new ApiError(409, "SALARY_CONFIRMATION_CHANGED", "Salary changed. Refresh the payment details and retry.");
}
