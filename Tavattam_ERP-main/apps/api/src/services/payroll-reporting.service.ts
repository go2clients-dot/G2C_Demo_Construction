import type {
  FinalizedPayrollStatus, PayrollEmployeeSnapshot, PayrollPayslip, PayrollReport, PayrollReportEntry,
  PayrollReportTotals, RecordedSalaryPayment,
} from "@tavattam/shared";

export const finalizedPayrollSql = "pe.status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')";
export const unassignedPayrollDepartment = "UNASSIGNED";

const identityColumns = `e.employee_code AS employeeCode, COALESCE(u.display_name, e.full_name) AS employeeName, e.designation,
  COALESCE(e.department_id, u.department_id) AS departmentId, COALESCE(d.name, u.department) AS department`;
const identityJoin = `LEFT JOIN users u ON u.id = e.user_id
  LEFT JOIN departments d ON d.id = COALESCE(e.department_id, u.department_id)`;

type DirectoryIdentity = {
  employeeCode: string; employeeName: string; designation: string | null;
  department: string | null; departmentId: string | null;
};

function directoryIdentity(row: DirectoryIdentity): PayrollEmployeeSnapshot {
  return { code: row.employeeCode, name: row.employeeName, designation: row.designation,
    department: row.department, departmentId: row.departmentId };
}

export async function readPayrollEmployeeSnapshot(db: D1Database, employeeId: string) {
  const row = await db.prepare(`SELECT ${identityColumns} FROM employees e ${identityJoin} WHERE e.id = ?`)
    .bind(employeeId).first<DirectoryIdentity>();
  return row ? directoryIdentity(row) : undefined;
}

export interface FinalizedPayrollFilters {
  year?: number;
  month?: number;
  employeeId?: string;
  departmentId?: string;
  paymentStatus?: FinalizedPayrollStatus | "OUTSTANDING";
}

type PayrollRow = DirectoryIdentity & {
  id: string; employee_id: string; year: number; month: number; status: FinalizedPayrollStatus;
  calculation_snapshot_json: string | null;
  [column: string]: any;
};

type FinalizedRecord = { entry: PayrollRow; payments: RecordedSalaryPayment[] };

function readSnapshot(json: string | null) {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

export async function loadFinalizedPayroll(
  db: D1Database, filters: FinalizedPayrollFilters, scope: { ownerUserId?: string; entryId?: string } = {},
) {
  const where = [finalizedPayrollSql];
  const args: (string | number)[] = [];
  const addFilter = (column: string, value?: string | number) => {
    if (value !== undefined) {
      where.push(`${column} = ?`);
      args.push(value);
    }
  };
  addFilter("pe.year", filters.year);
  addFilter("pe.month", filters.month);
  addFilter("pe.employee_id", filters.employeeId);
  addFilter("pe.id", scope.entryId);
  addFilter("e.user_id", scope.ownerUserId);

  const rows = await db.prepare(`SELECT pe.*, ${identityColumns},
      p.id AS payment_id, p.payment_date, p.amount_paise AS payment_amount_paise, p.payment_method, p.reference_number
    FROM payroll_entries pe JOIN employees e ON e.id = pe.employee_id ${identityJoin}
    LEFT JOIN payroll_payments p ON p.payroll_entry_id = pe.id AND p.employee_id = pe.employee_id
    WHERE ${where.join(" AND ")}
    ORDER BY pe.year DESC, pe.month DESC, employeeName, pe.id,
      p.payment_date, p.created_at, p.id`).bind(...args).all<PayrollRow>();

  const grouped = new Map<string, FinalizedRecord>();
  for (const row of rows.results ?? []) {
    let record = grouped.get(row.id);
    if (!record) {
      record = { entry: row, payments: [] };
      grouped.set(row.id, record);
    }
    if (row.payment_id) record.payments.push({
      id: row.payment_id, payment_date: row.payment_date, amount_paise: row.payment_amount_paise,
      payment_method: row.payment_method, reference_number: row.reference_number,
    });
  }
  return [...grouped.values()].map((record) => formatPayslip(record, !scope.ownerUserId));
}

function formatPayslip({ entry, payments }: FinalizedRecord, manager: boolean): PayrollPayslip {
  const snapshot = readSnapshot(entry.calculation_snapshot_json);
  const calculation = snapshot?.breakdown ?? snapshot?.result;
  const attendance = snapshot?.attendanceSnapshot?.breakdown;
  const approvedOvertime = calculation?.automatedOvertime ?? null;
  const identity = snapshot?.employeeSnapshot as PayrollEmployeeSnapshot | undefined;
  const hasIdentity = typeof identity?.name === "string" && typeof identity?.code === "string";
  const paidAmountPaise = payments.reduce((sum, payment) => sum + payment.amount_paise, 0);
  const netPayablePaise = entry.net_payable_paise;
  const balancePaise = Math.max(0, netPayablePaise - paidAmountPaise);
  const paymentStatus = paidAmountPaise > 0 ? balancePaise > 0 ? "PARTIALLY_PAID" : "PAID" : "APPROVED";
  const overtimeAmountPaise = Number(calculation?.overtimeAmountPaise ?? 0);
  const originalNetPayablePaise = Number(snapshot?.originalNetPayablePaise ?? calculation?.netPayablePaise ?? netPayablePaise);
  return {
    id: entry.id,
    company: { name: "G2C Construction", tagline: "Quality Construction & Project Management", address: "Bangalore, Karnataka, India" },
    employee: { id: entry.employee_id, ...(hasIdentity ? {
      code: identity!.code, name: identity!.name, department: identity!.department ?? null,
      departmentId: identity!.departmentId ?? null, designation: identity!.designation ?? null,
    } : directoryIdentity(entry)) },
    identitySource: hasIdentity ? "SNAPSHOT" : "DIRECTORY",
    period: {
      year: entry.year, month: entry.month, calendarDays: entry.calendar_days, payableDays: entry.payable_days,
      presentDays: entry.present_days, paidLeaveDays: entry.paid_leave_days,
      unpaidLeaveDays: attendance?.unpaidLeaveDays ?? entry.unpaid_leave_days,
      halfDays: entry.half_days, holidayDays: entry.holiday_days, weeklyOffDays: entry.weekly_off_days,
      otherPaidDays: entry.other_paid_days, absentDays: attendance?.absentDays ?? null,
    },
    earnings: {
      monthlyGrossPaise: entry.monthly_gross_paise, basicPaise: entry.basic_paise, daPaise: entry.da_paise,
      hraPaise: entry.hra_paise, otherAllowancesPaise: entry.other_allowances_paise, dailySalaryPaise: entry.daily_salary_paise,
      unpaidDeductionPaise: entry.unpaid_deduction_paise, earnedGrossPaise: entry.earned_gross_paise,
      overtimeAmountPaise, totalEarningsPaise: entry.earned_gross_paise + overtimeAmountPaise,
      legacyOvertimeAmountPaise: calculation?.legacyOvertimeAmountPaise ?? overtimeAmountPaise,
      approvedOvertimeAmountPaise: approvedOvertime?.earningsPaise ?? 0,
      approvedOvertimeMinutes: approvedOvertime?.lines?.reduce((total: number, line: { approvedMinutes: number }) => total + line.approvedMinutes, 0) ?? 0,
    },
    deductions: {
      pfMode: entry.pf_mode, pfWagePaise: entry.pf_wage_paise,
      employeePfPaise: entry.employee_pf_paise, employerPfPaise: entry.employer_pf_paise,
      esiApplicable: Boolean(entry.esi_applicable), employeeEsiPaise: entry.employee_esi_paise, employerEsiPaise: entry.employer_esi_paise,
      professionalTaxPaise: entry.professional_tax_paise, advanceRecoveryPaise: entry.advance_recovery_paise,
      otherDeductionsPaise: entry.other_deductions_paise, totalDeductionsPaise: entry.total_deductions_paise,
    },
    summary: {
      originalNetPayablePaise, netPayableAdjustmentPaise: netPayablePaise - originalNetPayablePaise,
      netPayablePaise, paidAmountPaise, balancePaise, status: entry.status, paymentStatus,
      paymentHistoryMatches: paidAmountPaise === entry.paid_amount_paise && balancePaise === entry.balance_paise && paidAmountPaise <= netPayablePaise,
      ...(manager ? {
        adjustmentReason: snapshot?.latestAdjustment?.reason ?? null,
        adjustedByName: snapshot?.latestAdjustment?.adjustedByName ?? null,
        adjustedAt: snapshot?.latestAdjustment?.adjustedAt ?? null,
      } : {}),
    },
    payments,
  };
}

const emptyTotals: PayrollReportTotals = {
  entryCount: 0, grossPaise: 0, earnedGrossPaise: 0, attendanceDeductionsPaise: 0, overtimePaise: 0, approvedOvertimePaise: 0,
  approvedOvertimeMinutes: 0, pfPaise: 0, esiPaise: 0, ptPaise: 0, employerPfPaise: 0, employerEsiPaise: 0,
  otherDeductionsPaise: 0, advanceRecoveryPaise: 0, totalDeductionsPaise: 0, approvedSalaryPaise: 0,
  recordedPaymentsPaise: 0, outstandingPaise: 0,
};

function sumTotals(rows: PayrollReportEntry[]) {
  const totals = { ...emptyTotals };
  for (const row of rows) {
    for (const key of Object.keys(emptyTotals) as (keyof PayrollReportTotals)[]) totals[key] += row[key];
  }
  return totals;
}

export function buildFinalizedPayrollReport(payslips: PayrollPayslip[], filters: FinalizedPayrollFilters): PayrollReport {
  const employees = new Map<string, PayrollReport["options"]["employees"][number]>();
  const departments = new Map<string, PayrollReport["options"]["departments"][number]>();
  const items: PayrollReportEntry[] = [];
  const payments: PayrollReport["payments"] = [];
  const byMonth = new Map<string, PayrollReportEntry[]>();
  const byDepartment = new Map<string, PayrollReportEntry[]>();

  for (const slip of payslips) {
    const { employee, period, summary, earnings, deductions } = slip;
    const departmentKey = employee.departmentId ?? unassignedPayrollDepartment;
    if (!employees.has(employee.id)) employees.set(employee.id, { id: employee.id, code: employee.code, name: employee.name });
    if (!departments.has(departmentKey)) departments.set(departmentKey, {
      id: departmentKey, name: employee.departmentId ? employee.department ?? "Unassigned" : "Unassigned",
    });

    if (filters.employeeId && employee.id !== filters.employeeId) continue;
    if (filters.departmentId && departmentKey !== filters.departmentId) continue;
    if (filters.paymentStatus === "OUTSTANDING" && summary.balancePaise <= 0) continue;
    if (filters.paymentStatus && filters.paymentStatus !== "OUTSTANDING" && summary.paymentStatus !== filters.paymentStatus) continue;
    const item: PayrollReportEntry = {
      id: slip.id,
      employeeId: employee.id, employeeName: employee.name, employeeCode: employee.code,
      departmentId: employee.departmentId, department: employee.department, identitySource: slip.identitySource,
      ...period, paymentStatus: summary.paymentStatus, paymentHistoryMatches: summary.paymentHistoryMatches,
      entryCount: 1, grossPaise: earnings.monthlyGrossPaise, earnedGrossPaise: earnings.earnedGrossPaise, attendanceDeductionsPaise: earnings.unpaidDeductionPaise,
      overtimePaise: earnings.overtimeAmountPaise, approvedOvertimePaise: earnings.approvedOvertimeAmountPaise,
      approvedOvertimeMinutes: earnings.approvedOvertimeMinutes, pfPaise: deductions.employeePfPaise, esiPaise: deductions.employeeEsiPaise,
      ptPaise: deductions.professionalTaxPaise, employerPfPaise: deductions.employerPfPaise, employerEsiPaise: deductions.employerEsiPaise,
      otherDeductionsPaise: deductions.otherDeductionsPaise, advanceRecoveryPaise: deductions.advanceRecoveryPaise,
      totalDeductionsPaise: deductions.totalDeductionsPaise, approvedSalaryPaise: summary.netPayablePaise,
      recordedPaymentsPaise: summary.paidAmountPaise, outstandingPaise: summary.balancePaise,
    };
    items.push(item);
    const monthKey = `${period.year}:${period.month}`;
    if (!byMonth.has(monthKey)) byMonth.set(monthKey, []);
    if (!byDepartment.has(departmentKey)) byDepartment.set(departmentKey, []);
    byMonth.get(monthKey)?.push(item);
    byDepartment.get(departmentKey)?.push(item);
    payments.push(...slip.payments.map((payment) => ({
      ...payment, payrollEntryId: item.id, employeeId: employee.id, employeeName: employee.name, employeeCode: employee.code,
      department: employee.department, year: period.year, month: period.month,
    })));
  }

  return {
    totals: sumTotals(items), items, payments,
    months: [...byMonth.values()].map((rows) => ({ year: rows[0]!.year, month: rows[0]!.month, ...sumTotals(rows) })),
    departments: [...byDepartment.values()].map((rows) => ({
      departmentId: rows[0]!.departmentId, department: rows[0]!.departmentId ? rows[0]!.department : null, ...sumTotals(rows),
    })),
    options: {
      employees: [...employees.values()].sort((a, b) => a.name.localeCompare(b.name)),
      departments: [...departments.values()].sort((a, b) => a.name.localeCompare(b.name)),
    },
  };
}

const moneyColumns = [
  ["Monthly gross (paise)", "grossPaise"],
  ["Earned base salary (paise)", "earnedGrossPaise"],
  ["Attendance deductions (paise)", "attendanceDeductionsPaise"],
  ["Overtime earnings (paise)", "overtimePaise"],
  ["Approved automated overtime (paise)", "approvedOvertimePaise"],
  ["Approved automated overtime (minutes)", "approvedOvertimeMinutes"],
  ["Employee PF (paise)", "pfPaise"],
  ["Employee ESI (paise)", "esiPaise"],
  ["Professional tax (paise)", "ptPaise"],
  ["Employer PF (paise)", "employerPfPaise"],
  ["Employer ESI (paise)", "employerEsiPaise"],
  ["Other deductions (paise)", "otherDeductionsPaise"],
  ["Advance recovery (paise)", "advanceRecoveryPaise"],
  ["Total deductions (paise)", "totalDeductionsPaise"],
  ["Approved net salary (paise)", "approvedSalaryPaise"],
  ["Recorded payments (paise)", "recordedPaymentsPaise"],
  ["Outstanding (paise)", "outstandingPaise"],
] as const;

const payrollPeriodColumns = [["Payroll year", "year"], ["Payroll month", "month"]] as const;
const employeeColumns = [["Employee code", "employeeCode"], ["Employee", "employeeName"], ["Department", "department"]] as const;

function csvCell(value: unknown) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  const text = String(value);
  // Spreadsheet formulas are evaluated even in quoted CSV cells.
  const safe = /^[\t\r\n]|^\s*[=+\-@]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function finalizedPayrollCsv(report: PayrollReport, view: "salary" | "monthly" | "department" | "payments") {
  let columns: readonly (readonly [string, string])[];
  let rows: Record<string, unknown>[];
  switch (view) {
    case "monthly":
      columns = [...payrollPeriodColumns, ["Finalized salaries", "entryCount"], ...moneyColumns];
      rows = report.months.map((row) => ({ ...row }));
      break;
    case "department":
      columns = [["Department", "department"], ["Finalized salaries", "entryCount"], ...moneyColumns];
      rows = report.departments.map((row) => ({ ...row, department: row.department ?? "Unassigned" }));
      break;
    case "payments":
      columns = [...payrollPeriodColumns, ...employeeColumns, ["Payment date", "payment_date"],
        ["Amount (paise)", "amount_paise"], ["Method", "payment_method"], ["Reference", "reference_number"]];
      rows = report.payments.map((row) => ({ ...row }));
      break;
    default:
      columns = [...payrollPeriodColumns, ...employeeColumns, ["Department source", "identitySource"],
        ["Payment status", "paymentStatus"], ["Present days", "presentDays"], ["Payable days", "payableDays"],
        ["Paid leave days", "paidLeaveDays"], ["Unpaid leave days", "unpaidLeaveDays"], ["Half days", "halfDays"],
        ["Holidays", "holidayDays"], ["Weekly offs", "weeklyOffDays"], ...moneyColumns, ["Payment history matches", "paymentHistoryMatches"]];
      rows = report.items.map((row) => ({ ...row }));
  }
  return [columns.map(([header]) => csvCell(header)).join(","), ...rows.map((row) =>
    columns.map(([, key]) => csvCell(row[key])).join(","))].join("\r\n") + "\r\n";
}
