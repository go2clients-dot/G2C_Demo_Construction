import {
  getDaysInMonth, getKolkataTodayIso, type BusinessPayrollAttendance, type BusinessPayrollEmployee,
  type PayrollPayslip, type RecordedSalaryPayment,
} from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { readBusinessSalaryStatement } from "./business-salary-statement.service";
import { readAttendanceJson } from "./employee-leave-calendar.service";
import { getPeriodSalary } from "./payroll-configuration.service";
import { loadFinalizedPayroll, readPayrollEmployeeSnapshot } from "./payroll-reporting.service";
import { readDatedSalary, readSalaryRevision, salaryRevision } from "./unified-salary-settlement.service";

export function salaryMonthEnd(period: string) {
  const [year, month] = period.split("-").map(Number) as [number,number];
  return `${period}-${getDaysInMonth(year,month)}`;
}

export async function readBusinessPayrollEmployees(db: D1Database, period: string) {
  const { results } = await db.prepare(`SELECT e.id,e.full_name AS name,e.employee_code AS code,e.designation,
    COALESCE(e.department_id,u.department_id) AS departmentId,COALESCE(d.name,u.department) AS department
    FROM employees e LEFT JOIN users u ON u.id=e.user_id
    LEFT JOIN departments d ON d.id=COALESCE(e.department_id,u.department_id)
    WHERE e.joining_date<=? AND (u.id IS NULL OR u.role NOT IN ('OWNER','SUPER_ADMIN','CLIENT'))
      AND (e.employment_status='ACTIVE' OR EXISTS(SELECT 1 FROM employee_salary_date_ownership WHERE employee_id=e.id)
        OR EXISTS(SELECT 1 FROM payroll_entries WHERE employee_id=e.id)
        OR EXISTS(SELECT 1 FROM employee_payments WHERE employee_id=e.id))
    ORDER BY e.full_name,e.id`).bind(salaryMonthEnd(period)).all<Pick<BusinessPayrollEmployee,"id"|"name"|"code"|"designation"|"department"|"departmentId">>();
  // Bound parallel D1 calls while reusing the same statement used by each employee.
  const employees: BusinessPayrollEmployee[] = [];
  for (let offset=0; offset<results.length; offset+=8) {
    employees.push(...await Promise.all(results.slice(offset,offset+8).map(async employee => {
      const [salary,data] = await Promise.all([
        getPeriodSalary(db,employee.id,period+"-01"),
        readBusinessSalaryStatement(db,employee.id,period+"-01",true,false),
      ]);
      const { statement, monthEarnings } = data;
      const balancePaise = Math.max(0,statement.closingPaise);
      return {
        ...employee,monthlySalaryPaise:salary?.monthlyGrossPaise ?? 0,
        earnedPaise:monthEarnings.regularPaise+monthEarnings.overtimePaise,paidPaise:statement.salaryPaidPaise,
        openingPaise:statement.openingPaise,balancePaise,outstandingAdvancePaise:data.outstandingAdvancePaise,
        status:balancePaise===0 && (statement.earnedPaise>0 || statement.salaryPaidPaise>0) ? "PAID" as const :
          statement.salaryPaidPaise>0 ? "PARTIALLY_PAID" as const : "UNPAID" as const,
      };
    })));
  }
  return employees;
}

async function readPayrollAttendance(db: D1Database, employeeId: string, period: string, through: string) {
  const [projection,records] = await Promise.all([
    readDatedSalary(db,employeeId,through,getKolkataTodayIso()),
    db.prepare(`SELECT d.attendance_date AS date,d.source,CASE d.source WHEN 'STANDARD' THEN s.status ELSE b.status END AS status,
      b.approved_leave AS leave FROM employee_salary_date_ownership d
      LEFT JOIN standard_employee_attendance s USING(employee_id,attendance_date)
      LEFT JOIN employee_attendance_records b ON b.employee_id=d.employee_id AND b.attendance_date=d.attendance_date AND d.source='BUSINESS'
      WHERE d.employee_id=? AND d.attendance_date BETWEEN ? AND ? ORDER BY d.attendance_date`)
      .bind(employeeId,period+"-01",through).all<{
        date:string; source:BusinessPayrollAttendance["source"]; status:string|null; leave:string|null;
      }>(),
  ]);
  const byDate = new Map(projection.days.map(day => [day.date,day]));
  const days: BusinessPayrollAttendance[] = records.results.map(record => {
    const day=byDate.get(record.date);
    const leave=readAttendanceJson<{isPaid:boolean;units:number}>(record.leave);
    return {
      date:record.date,source:record.source,status:record.status,
      paidLeave:leave ? leave.isPaid ? leave.units : 0 : ["PAID_LEAVE","ON_LEAVE"].includes(record.status ?? "") ? 1 : 0,
      unpaidLeave:leave ? leave.isPaid ? 0 : leave.units : record.status==="UNPAID_LEAVE" ? 1 : 0,
      regular:day?.regular ?? 0,overtime:day?.overtime ?? 0,fine:day?.fine ?? 0,deductions:day?.monthlyDeduction ?? 0,
      settled:Boolean(day?.frozen),
    };
  });
  return { days, projection };
}

export async function readBusinessPayrollDetails(db: D1Database, employeeId: string, period: string) {
  const through = [salaryMonthEnd(period),getKolkataTodayIso()].sort()[0]!;
  const [{ days, projection },statement] = await Promise.all([
    readPayrollAttendance(db,employeeId,period,through),
    readBusinessSalaryStatement(db,employeeId,period+"-01",true,false),
  ]);
  const reconciliation = projection.flags.filter(flag => flag.period==="*" || flag.period===period);
  return { ...statement, days, reconciliation, blockedDates:projection.blockedDates.filter(date => date.startsWith(period)),
    statutoryWageBlockedDates:projection.statutoryWageBlockedDates.filter(date => date.startsWith(period)) };
}

type IssuedPayslip = { details_json:string };
const payslipEntity = "DATED_SALARY_PAYSLIP";

export async function readIssuedBusinessPayslips(db: D1Database, employeeId: string, filter: {year?:number;month?:number;id?:string} = {}) {
  const { results } = await db.prepare(`SELECT details_json FROM payroll_audit_logs
    WHERE entity_type=? AND entity_id=? AND action='ISSUED'
      AND (?3 IS NULL OR id=?3)
      AND (?4 IS NULL OR json_extract(details_json,'$.period.year')=?4)
      AND (?5 IS NULL OR json_extract(details_json,'$.period.month')=?5)
    ORDER BY id DESC`).bind(payslipEntity,employeeId,filter.id ?? null,filter.year ?? null,filter.month ?? null).all<IssuedPayslip>();
  return results.map(row => JSON.parse(row.details_json) as PayrollPayslip);
}

const pendingLeaveInPeriod = `SELECT 1 FROM leave_requests
  WHERE employee_id=? AND status='PENDING' AND start_date<=? AND end_date>=? LIMIT 1`;

async function readMonthPayments(db: D1Database, employeeId: string, period: string, through: string) {
  const { results } = await db.prepare(`WITH allocated AS (
    SELECT payment_id,cash_paise,advance_offset_paise FROM employee_salary_daily_allocations WHERE employee_id=?1 AND substr(attendance_date,1,7)=?2
    UNION ALL
    SELECT payment_id,cash_paise,advance_offset_paise FROM standard_salary_daily_allocations WHERE employee_id=?1 AND substr(attendance_date,1,7)=?2
  )
  SELECT p.id,p.payment_date,p.payment_mode AS payment_method,p.reference AS reference_number,
    SUM(a.cash_paise) AS amount_paise,SUM(a.advance_offset_paise) AS recovered
  FROM allocated a JOIN employee_payments p ON p.id=a.payment_id AND p.payment_date<=?3
  GROUP BY p.id ORDER BY p.payment_date,p.id`).bind(employeeId, period, through).all<RecordedSalaryPayment & { recovered: number }>();
  return results;
}

function settlementAmounts(payments: Awaited<ReturnType<typeof readMonthPayments>>) {
  return {
    paid: payments.reduce((sum, payment) => sum + payment.amount_paise, 0),
    recovered: payments.reduce((sum, payment) => sum + payment.recovered, 0),
    history: payments.filter(payment => payment.amount_paise > 0).map(({ recovered: _, ...payment }) => payment),
  };
}

export async function withCurrentPayslipSettlement(db: D1Database, slip: PayrollPayslip) {
  if (!slip.datedBreakdown) return slip;
  const asOf = getKolkataTodayIso();
  const period = `${slip.period.year}-${String(slip.period.month).padStart(2, "0")}`;
  const { paid, recovered, history } = settlementAmounts(await readMonthPayments(db, slip.employee.id, period, asOf));
  const earned = slip.summary.netPayablePaise + slip.deductions.advanceRecoveryPaise;
  const outstanding = Math.max(0, earned - paid - recovered);
  return {
    ...slip, payments: history,
    settlement: { asOf, paidPaise: paid, recoveredPaise: recovered, outstandingPaise: outstanding,
      paidSinceIssuePaise: Math.max(0, paid - slip.summary.paidAmountPaise),
      recoveredSinceIssuePaise: Math.max(0, recovered - slip.deductions.advanceRecoveryPaise),
      paymentStatus: outstanding === 0 ? "PAID" as const : paid || recovered ? "PARTIALLY_PAID" as const : "APPROVED" as const },
  };
}

async function prepareBusinessPayslip(db: D1Database, employeeId: string, period: string) {
  const [year, month] = period.split("-").map(Number) as [number, number];
  const id = `dated-payslip:${employeeId}:${period}`;
  const [issued] = await readIssuedBusinessPayslips(db, employeeId, { id });
  if (issued) return { existing: await withCurrentPayslipSettlement(db, issued) } as const;
  const today = getKolkataTodayIso();
  const end = salaryMonthEnd(period);
  if (period >= today.slice(0, 7)) throw new ApiError(409, "PAYSLIP_MONTH_OPEN", "This salary month is still open. Issue the payslip after month-end.");

  const [legacy, joiningDate, employee, salary, attendance, pendingLeave] = await Promise.all([
    loadFinalizedPayroll(db, { employeeId, year, month }),
    db.prepare("SELECT joining_date FROM employees WHERE id=?").bind(employeeId).first<string>("joining_date"),
    readPayrollEmployeeSnapshot(db, employeeId),
    getPeriodSalary(db, employeeId, period + "-01"),
    readPayrollAttendance(db, employeeId, period, end),
    db.prepare(pendingLeaveInPeriod).bind(employeeId, end, period + "-01").first(),
  ]);
  if (legacy[0]) {
    if (!legacy[0].summary.paymentHistoryMatches) throw new ApiError(409, "PAYSLIP_RECONCILIATION_REQUIRED", "Reconcile the recorded payments for this month.");
    return { existing: legacy[0] } as const;
  }
  if (!joiningDate || !employee || !salary) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  const { days, projection } = attendance;
  if (projection.flags.some(flag => flag.period === period || flag.period === "*")) {
    throw new ApiError(409, "PAYSLIP_RECONCILIATION_REQUIRED", "Reconcile this salary month before issuing a payslip.");
  }
  if (pendingLeave) throw new ApiError(409, "PAYSLIP_LEAVE_PENDING", "Resolve the pending leave requests for this salary month.");
  if (projection.statutoryWageBlockedDates.some(date => date.startsWith(period))) {
    throw new ApiError(409, "STATUTORY_OVERTIME_WAGE_REQUIRED", "Configure the statutory ordinary hourly wage for this month before issuing a payslip.");
  }
  const start = joiningDate > period + "-01" ? joiningDate : period + "-01";
  const expected = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
  if (expected <= 0) throw new ApiError(409, "PAYSLIP_NO_EMPLOYMENT", "This employee had not joined during the selected salary month.");
  if (days.length !== expected || days.some(day => !day.status ||
    ["UNMARKED", "NOT_CHECKED_IN", "ON_WORKING", "MISSING_CHECKOUT"].includes(day.status)) ||
    projection.blockedDates.some(date => date.startsWith(period))) {
    throw new ApiError(409, "PAYSLIP_ATTENDANCE_INCOMPLETE", "Complete the month’s attendance and overtime records before issuing a payslip.");
  }
  const payments = settlementAmounts(await readMonthPayments(db, employeeId, period, today));
  if (payments.paid + payments.recovered > days.reduce((sum, day) => sum + day.regular + day.overtime - day.fine - day.deductions, 0)) {
    throw new ApiError(409, "PAYSLIP_RECONCILIATION_REQUIRED", "Reconcile the salary allocations for this month.");
  }
  return { id, today, year, month, end, start, employee, salary, days, payments } as const;
}

export async function readBusinessPayslipStatus(db: D1Database, employeeId: string, period: string) {
  try {
    const prepared = await prepareBusinessPayslip(db, employeeId, period);
    return "existing" in prepared ? { status: "ISSUED" as const, payslip: prepared.existing } : { status: "READY" as const };
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return { status: "BLOCKED" as const, reason: error.message };
    throw error;
  }
}

export async function issueBusinessPayslip(db: D1Database, employeeId: string, period: string, actorId: string) {
  const revision = await readSalaryRevision(db, employeeId);
  const prepared = await prepareBusinessPayslip(db, employeeId, period);
  if ("existing" in prepared) return prepared.existing;
  const { id, today, year, month, days, employee, salary, end, start, payments } = prepared;
  const regular = days.reduce((sum,day)=>sum+day.regular,0);
  const overtime = days.reduce((sum,day)=>sum+day.overtime,0);
  const fines = days.reduce((sum,day)=>sum+day.fine,0);
  const deductions = days.reduce((sum,day)=>sum+day.deductions,0);
  const { paid, recovered, history } = payments;
  const net = regular+overtime-fines-deductions-recovered;
  const balance = net-paid;
  const paymentStatus = balance===0 ? "PAID" : paid || recovered ? "PARTIALLY_PAID" : "APPROVED";
  const advance = await db.prepare(`SELECT COALESCE(SUM(issued_paise-recovered_paise),0) AS total
    FROM employee_salary_advance_movements WHERE employee_id=? AND payment_date<=?`).bind(employeeId,today).first<number>("total");
  const branding = readAttendanceJson<{ companyName?: string; companySubtitle?: string }>(await db.prepare(
    "SELECT value FROM system_settings WHERE key='company_branding'",
  ).first<string>("value"));
  const count = (status:string)=>days.filter(day=>day.status===status).length;
  const paidLeaveDays = days.reduce((sum,day)=>sum+day.paidLeave,0);
  const unpaidLeaveDays = days.reduce((sum,day)=>sum+day.unpaidLeave,0);
  const halfDays = days.filter(day=>day.status?.startsWith("HALF_DAY")).length;
  const presentDays = count("FULL_DAY");
  const holidayDays = count("HOLIDAY");
  const weeklyOffDays = count("WEEKLY_OFF");

  const slip: PayrollPayslip = {
    id,company:{name:branding?.companyName || "G2C Construction",
      tagline:branding?.companySubtitle ?? "Quality Construction & Project Management",address:"Bangalore, Karnataka, India"},
    employee:{id:employeeId,...employee},identitySource:"SNAPSHOT",
    period:{year,month,calendarDays:getDaysInMonth(year,month),presentDays,halfDays,paidLeaveDays,unpaidLeaveDays,
      holidayDays,weeklyOffDays,payableDays:presentDays+halfDays/2+paidLeaveDays+holidayDays+weeklyOffDays,otherPaidDays:0,
      absentDays:count("ABSENT")+count("INSUFFICIENT_HOURS")},
    earnings:{monthlyGrossPaise:salary.monthlyGrossPaise,basicPaise:0,daPaise:0,hraPaise:0,otherAllowancesPaise:0,
      dailySalaryPaise:0,unpaidDeductionPaise:0,earnedGrossPaise:regular,overtimeAmountPaise:overtime,totalEarningsPaise:regular+overtime,
      legacyOvertimeAmountPaise:0,approvedOvertimeAmountPaise:overtime,approvedOvertimeMinutes:0},
    deductions:{pfMode:"DATED",pfWagePaise:0,employeePfPaise:0,employerPfPaise:0,esiApplicable:false,employeeEsiPaise:0,
      employerEsiPaise:0,professionalTaxPaise:0,advanceRecoveryPaise:recovered,otherDeductionsPaise:fines+deductions,
      totalDeductionsPaise:fines+deductions+recovered},
    summary:{originalNetPayablePaise:net,netPayableAdjustmentPaise:0,netPayablePaise:net,paidAmountPaise:paid,balancePaise:balance,
      status:paymentStatus,paymentStatus,paymentHistoryMatches:true},
    payments:history,
    datedBreakdown:{issuedOn:today,finesPaise:fines,monthlyDeductionsPaise:deductions,outstandingAdvancePaise:advance ?? 0},
  };
  // Record the issued document in the existing payroll audit log with a
  // deterministic identity. No attendance, payment or ledger row is written.
  await db.prepare(`INSERT INTO payroll_audit_logs (id,entity_type,entity_id,action,actor_id,details_json)
    SELECT ?,?,?, 'ISSUED',?,? FROM employees e WHERE e.id=? AND ${salaryRevision}=?
      AND NOT EXISTS (${pendingLeaveInPeriod})
    ON CONFLICT(id) DO NOTHING`).bind(id,payslipEntity,employeeId,actorId,JSON.stringify(slip),employeeId,revision,employeeId,end,start).run();
  const [saved] = await readIssuedBusinessPayslips(db,employeeId,{id});
  if (!saved) throw new ApiError(409,"SALARY_CONFIRMATION_CHANGED","Salary changed during payslip issuance. Refresh and try again.");
  return withCurrentPayslipSettlement(db, saved);
}
