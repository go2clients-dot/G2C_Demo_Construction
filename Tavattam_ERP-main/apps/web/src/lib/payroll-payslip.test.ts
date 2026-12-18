import { describe, expect, it } from "vitest";
import type { PayrollPayslip } from "@tavattam/shared";
import { createPayrollPayslipPdf } from "./payroll-payslip";

describe("Payroll payslip PDF", () => {
  it("shows distinct approved salary and recorded amounts with paginated payment history", () => {
    const payslip: PayrollPayslip = {
      id: "payroll-id", identitySource: "SNAPSHOT",
      company: { name: "TAVATTAM", tagline: "Construction", address: "India" },
      employee: { id: "employee-id", name: "Payroll Employee", code: "EMP-001", departmentId: "dep", department: "Engineering", designation: null },
      period: { year: 2026, month: 11, calendarDays: 30, payableDays: 29, presentDays: 23, paidLeaveDays: 2,
        unpaidLeaveDays: 1, holidayDays: 1, weeklyOffDays: 3, halfDays: 0, otherPaidDays: 0, absentDays: 0 },
      earnings: { monthlyGrossPaise: 5000000, basicPaise: 2500000, daPaise: 250000, hraPaise: 1000000,
        otherAllowancesPaise: 1250000, dailySalaryPaise: 166667, unpaidDeductionPaise: 166667, earnedGrossPaise: 4833333,
        overtimeAmountPaise: 10000, totalEarningsPaise: 4843333, approvedOvertimeAmountPaise: 10000,
        legacyOvertimeAmountPaise: 0, approvedOvertimeMinutes: 60 },
      deductions: { pfMode: "STATUTORY", pfWagePaise: 1500000, employeePfPaise: 180000, employerPfPaise: 180000,
        esiApplicable: false, employeeEsiPaise: 0, employerEsiPaise: 0, professionalTaxPaise: 0,
        advanceRecoveryPaise: 0, otherDeductionsPaise: 0, totalDeductionsPaise: 180000 },
      summary: { netPayablePaise: 4663333, originalNetPayablePaise: 4663333, netPayableAdjustmentPaise: 0,
        paidAmountPaise: 7000, balancePaise: 4656333, status: "PARTIALLY_PAID", paymentStatus: "PARTIALLY_PAID", paymentHistoryMatches: true },
      payments: Array.from({ length: 70 }, (_, i) => ({
        id: String(i), payment_date: "2026-12-01", amount_paise: 100, payment_method: "CASH", reference_number: `PAYMENT-${i}`,
      })),
    };
    const pdf = createPayrollPayslipPdf(payslip);
    const output = pdf.output();
    expect(pdf.getNumberOfPages()).toBeGreaterThan(2);
    expect(output).toContain("APPROVED NET SALARY");
    expect(output).toContain("RECORDED PAYMENTS");
    expect(output).toContain("Outstanding:");
    expect(output).toContain("Approved overtime");
    expect(output).toContain("PAYMENT-0");
    expect(output).toContain("PAYMENT-69");
    expect(output).not.toContain("Employer PF \(12%");
  });
});
