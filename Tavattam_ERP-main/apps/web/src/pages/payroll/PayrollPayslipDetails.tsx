import { Building2 } from "lucide-react";
import { useBranding } from "../../branding";
import { formatInr, type FinalizedPayrollStatus, type PayrollPayslip } from "@tavattam/shared";

export const paymentStatusLabels: Record<FinalizedPayrollStatus, string> = {
  APPROVED: "Approved, no payment recorded",
  PARTIALLY_PAID: "Partially paid",
  PAID: "Paid",
};

export function payrollPeriodLabel(year: number, month: number) {
  return new Intl.DateTimeFormat("en-IN", { year: "numeric", month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, 1)));
}

function Amounts({ title, entries }: { title: string; entries: [string, number][] }) {
  return (
    <section className="space-y-2">
      <h3 className="font-semibold">{title}</h3>
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-sm">
        {entries.map(([label, value]) => (
          <div key={label} className="contents"><dt>{label}</dt><dd className="text-right tabular-nums">{formatInr(value)}</dd></div>
        ))}
      </dl>
    </section>
  );
}

function DatedPayslipDetails({ payslip }: { payslip: PayrollPayslip }) {
  const { branding } = useBranding();
  const { company, employee, period, earnings, deductions, summary, datedBreakdown, settlement } = payslip;
  const paid = settlement?.paidPaise ?? summary.paidAmountPaise;
  const recovered = settlement?.recoveredPaise ?? deductions.advanceRecoveryPaise;
  const outstanding = settlement?.outstandingPaise ?? summary.balancePaise;
  return <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 text-slate-800">
    <div className="flex items-center gap-3 border-b border-slate-200 pb-3">
      {branding.logoUrl ? <img src={branding.logoUrl} alt="Company logo" className="size-10 object-contain" /> :
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-800"><Building2 size={20} aria-hidden /></span>}
      <div>
        <h3 className="font-semibold text-blue-950">{company.name}</h3>
        <p className="text-sm text-slate-600">{payrollPeriodLabel(period.year, period.month)} payslip</p>
      </div>
    </div>
    <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
      {[
        ["Employee name", employee.name], ["Employee ID", employee.code],
        ["Designation", employee.designation], ["Department", employee.department],
      ].map(([label, value]) => <div key={label}><dt className="text-xs text-slate-600">{label}</dt><dd>{value || "—"}</dd></div>)}
    </dl>
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2">
        <p className="text-xs text-slate-600">Payable days <strong>{period.payableDays}</strong></p>
        <Amounts title="Finalized earnings" entries={[
          ["Monthly salary", earnings.monthlyGrossPaise], ["Regular salary earned", earnings.earnedGrossPaise],
          ["Overtime", earnings.overtimeAmountPaise], ["Fines", datedBreakdown?.finesPaise ?? 0],
          ["Applicable deductions", datedBreakdown?.monthlyDeductionsPaise ?? 0],
          ["Net earned salary", summary.netPayablePaise + deductions.advanceRecoveryPaise],
        ]} />
      </div>
      <div className="space-y-2">
        <p className="text-xs text-slate-600">Settlement as of {settlement?.asOf ?? datedBreakdown?.issuedOn}</p>
        <Amounts title="Salary settlement" entries={[
          ["Advance recovery", recovered], ["Salary paid", paid], ["Outstanding salary", outstanding],
        ]} />
        {settlement && (settlement.paidSinceIssuePaise > 0 || settlement.recoveredSinceIssuePaise > 0) &&
          <p className="text-xs text-slate-600">Since issue: {formatInr(settlement.paidSinceIssuePaise)} paid and {formatInr(settlement.recoveredSinceIssuePaise)} recovered.</p>}
      </div>
    </div>
  </div>;
}

export function PayrollPayslipDetails({ payslip }: { payslip: PayrollPayslip }) {
  if (payslip.datedBreakdown) return <DatedPayslipDetails payslip={payslip} />;
  const { company, employee, period, earnings, deductions, summary, payments } = payslip;
  return (
    <div className="space-y-4 text-stone-800">
      <div className="border-b border-stone-200 pb-3">
        <h3 className="font-semibold">{company.name}</h3>
        <p className="text-sm">{employee.name} · {employee.code} · {payrollPeriodLabel(period.year, period.month)}</p>
        {(employee.department || employee.designation) && <p className="text-xs text-stone-600">
          {[employee.department, employee.designation].filter(Boolean).join(" · ")}
        </p>}
      </div>
      <Amounts title="Salary and payments" entries={[
        ["Approved net salary", summary.netPayablePaise], ["Recorded payments", summary.paidAmountPaise], ["Outstanding balance", summary.balancePaise],
      ]} />
      <p className="text-xs font-medium text-stone-600">{paymentStatusLabels[summary.paymentStatus]}</p>
      {!summary.paymentHistoryMatches && <p className="rounded bg-amber-50 p-2 text-xs text-amber-900">
        The recorded payment history differs from the saved payroll balance. Payroll staff can review the discrepancy.
      </p>}
      <section className="space-y-2">
        <h3 className="font-semibold">Attendance</h3>
        <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
          {[
            ["Calendar days", period.calendarDays], ["Payable days", period.payableDays], ["Present days", period.presentDays],
            ["Half days", period.halfDays], ["Paid leave", period.paidLeaveDays], ["Unpaid leave", period.unpaidLeaveDays],
            ["Holidays", period.holidayDays], ["Weekly offs", period.weeklyOffDays], ["Confirmed absence", period.absentDays],
          ].map(([label, days]) => days != null && <div key={label} className="rounded bg-stone-50 p-2">
            <dt>{label}</dt><dd className="font-semibold">{days}</dd>
          </div>)}
        </dl>
      </section>
      <div className="grid gap-4 sm:grid-cols-2">
        <Amounts title="Earnings" entries={[
          ["Monthly gross", earnings.monthlyGrossPaise], ["Basic salary", earnings.basicPaise], ["DA", earnings.daPaise],
          ["HRA", earnings.hraPaise], ["Other allowances", earnings.otherAllowancesPaise],
          ["Attendance deductions", -earnings.unpaidDeductionPaise],
          [`Approved overtime (${earnings.approvedOvertimeMinutes} min)`, earnings.approvedOvertimeAmountPaise],
          ...(earnings.legacyOvertimeAmountPaise ? [["Legacy overtime", earnings.legacyOvertimeAmountPaise] as [string, number]] : []),
          ["Total earnings", earnings.totalEarningsPaise],
        ]} />
        <Amounts title="Deductions" entries={[
          ["Employee PF", deductions.employeePfPaise], ["Employee ESI", deductions.employeeEsiPaise],
          ["Professional tax", deductions.professionalTaxPaise], ["Advance recovery", deductions.advanceRecoveryPaise],
          ["Other deductions", deductions.otherDeductionsPaise], ["Total deductions", deductions.totalDeductionsPaise],
        ]} />
      </div>
      {Boolean(summary.netPayableAdjustmentPaise) && <Amounts title="Authorized adjustment" entries={[
        ["Original calculated net", summary.originalNetPayablePaise], ["Adjustment", summary.netPayableAdjustmentPaise],
      ]} />}
      {summary.adjustmentReason && <p className="text-xs text-stone-600">{summary.adjustmentReason}</p>}
      <p className="text-xs text-stone-600">
        Employer contributions · PF {formatInr(deductions.employerPfPaise)} · ESI {formatInr(deductions.employerEsiPaise)}
      </p>
      <section className="space-y-2">
        <h3 className="font-semibold">Payment history</h3>
        {payments.length === 0 ? <p className="text-sm text-stone-600">No payments have been recorded.</p> : (
          <ul className="divide-y divide-stone-100 text-sm">
            {payments.map((payment) => (
              <li className="flex flex-wrap items-start justify-between gap-2 py-2" key={payment.id}>
                <div className="min-w-0 break-words">
                  <span>{payment.payment_date} · {payment.payment_method.replaceAll("_", " ")}</span>
                  {payment.reference_number && <p className="break-all text-xs text-stone-600">{payment.reference_number}</p>}
                </div>
                <strong className="tabular-nums">{formatInr(payment.amount_paise)}</strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
