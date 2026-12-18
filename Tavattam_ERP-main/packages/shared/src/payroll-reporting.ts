export type FinalizedPayrollStatus = "APPROVED" | "PARTIALLY_PAID" | "PAID";

export interface PayrollEmployeeSnapshot {
  code: string;
  name: string;
  departmentId: string | null;
  department: string | null;
  designation: string | null;
}

export interface RecordedSalaryPayment {
  id: string;
  payment_date: string;
  amount_paise: number;
  payment_method: string;
  reference_number: string;
}

export interface PayrollPayslip {
  id: string;
  company: { name: string; tagline: string; address: string };
  employee: PayrollEmployeeSnapshot & { id: string };
  identitySource: "SNAPSHOT" | "DIRECTORY";
  period: {
    year: number; month: number; calendarDays: number; payableDays: number; presentDays: number;
    paidLeaveDays: number; unpaidLeaveDays: number; holidayDays: number; weeklyOffDays: number;
    halfDays: number; otherPaidDays: number; absentDays: number | null;
  };
  earnings: {
    monthlyGrossPaise: number; basicPaise: number; daPaise: number; hraPaise: number; otherAllowancesPaise: number;
    dailySalaryPaise: number; unpaidDeductionPaise: number; earnedGrossPaise: number;
    overtimeAmountPaise: number; totalEarningsPaise: number; legacyOvertimeAmountPaise: number;
    approvedOvertimeAmountPaise: number; approvedOvertimeMinutes: number;
  };
  deductions: {
    pfMode: string; pfWagePaise: number; employeePfPaise: number; employerPfPaise: number;
    esiApplicable: boolean; employeeEsiPaise: number; employerEsiPaise: number; professionalTaxPaise: number;
    advanceRecoveryPaise: number; otherDeductionsPaise: number; totalDeductionsPaise: number;
  };
  summary: {
    originalNetPayablePaise: number; netPayableAdjustmentPaise: number; netPayablePaise: number;
    paidAmountPaise: number; balancePaise: number; status: FinalizedPayrollStatus; paymentStatus: FinalizedPayrollStatus;
    paymentHistoryMatches: boolean;
    adjustmentReason?: string | null; adjustedByName?: string | null; adjustedAt?: string | null;
  };
  payments: RecordedSalaryPayment[];
  settlement?: {
    asOf: string;
    paidPaise: number;
    recoveredPaise: number;
    outstandingPaise: number;
    paidSinceIssuePaise: number;
    recoveredSinceIssuePaise: number;
    paymentStatus: FinalizedPayrollStatus;
  };
  datedBreakdown?: {
    issuedOn: string;
    finesPaise: number;
    monthlyDeductionsPaise: number;
    outstandingAdvancePaise: number;
  };
}

export interface PayrollReportTotals {
  entryCount: number;
  grossPaise: number;
  earnedGrossPaise: number;
  attendanceDeductionsPaise: number;
  overtimePaise: number;
  approvedOvertimePaise: number;
  approvedOvertimeMinutes: number;
  pfPaise: number;
  esiPaise: number;
  ptPaise: number;
  employerPfPaise: number;
  employerEsiPaise: number;
  otherDeductionsPaise: number;
  advanceRecoveryPaise: number;
  totalDeductionsPaise: number;
  approvedSalaryPaise: number;
  recordedPaymentsPaise: number;
  outstandingPaise: number;
}

export interface PayrollReportEntry extends PayrollReportTotals {
  id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  departmentId: string | null;
  department: string | null;
  identitySource: "SNAPSHOT" | "DIRECTORY";
  year: number;
  month: number;
  paymentStatus: FinalizedPayrollStatus;
  payableDays: number;
  presentDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  halfDays: number;
  holidayDays: number;
  weeklyOffDays: number;
  paymentHistoryMatches: boolean;
}

export interface PayrollReport {
  totals: PayrollReportTotals;
  months: (PayrollReportTotals & { year: number; month: number })[];
  departments: (PayrollReportTotals & { departmentId: string | null; department: string | null })[];
  items: PayrollReportEntry[];
  payments: (RecordedSalaryPayment & {
    payrollEntryId: string; employeeId: string; employeeName: string; employeeCode: string;
    department: string | null; year: number; month: number;
  })[];
  options: {
    employees: { id: string; name: string; code: string }[];
    departments: { id: string; name: string }[];
  };
}

export type MySalaryRecord = Pick<PayrollReportEntry,
  "id" | "year" | "month" | "approvedSalaryPaise" | "recordedPaymentsPaise" | "outstandingPaise" | "paymentStatus">;

export interface BusinessPayrollEmployee {
  id: string;
  name: string;
  code: string;
  department: string | null;
  departmentId: string | null;
  designation: string | null;
  monthlySalaryPaise: number;
  earnedPaise: number;
  paidPaise: number;
  balancePaise: number;
  openingPaise: number;
  outstandingAdvancePaise: number;
  status: "PAID" | "PARTIALLY_PAID" | "UNPAID";
}

export interface BusinessPayrollAttendance {
  date: string;
  source: "STANDARD" | "BUSINESS";
  status: string | null;
  paidLeave: number;
  unpaidLeave: number;
  regular: number;
  overtime: number;
  fine: number;
  deductions: number;
  settled: boolean;
}
