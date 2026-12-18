import { jsPDF } from "jspdf";
import type { PayrollPayslip } from "@tavattam/shared";
import { downloadBlob } from "./download";

const amountFormatter = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pdfAmount = (paise: number) => amountFormatter.format(paise / 100);

type PayrollLogo = { data: string; width: number; height: number };

export function createPayrollPayslipPdf(p: PayrollPayslip, options?: { compact?: boolean; logo?: PayrollLogo }) {
  if (p.datedBreakdown || options?.compact) return createMonthlyPayslipPdf(p, options?.logo);
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  const monthStr = new Date(Date.UTC(p.period.year, p.period.month - 1, 1)).toLocaleString("en-IN", { month: "long", timeZone: "UTC" });
  const yearStr = p.period.year;

  // Header Background
  doc.setFillColor(28, 25, 23); // stone-900
  doc.rect(0, 0, 210, 28, "F");

  // Company Name & Subtitle
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(255, 255, 255);
  doc.text(p.company.name, 14, 12);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(214, 211, 209);
  doc.text(p.company.tagline + " | " + p.company.address, 14, 18);

  doc.setFontSize(10);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(251, 191, 36);
  doc.text(`SALARY PAYSLIP — ${monthStr.toUpperCase()} ${yearStr}`, 14, 24);

  let y = 36;

  // Employee & Attendance Info Boxes
  doc.setDrawColor(220, 220, 220);
  doc.setFillColor(248, 248, 248);
  doc.roundedRect(14, y, 182, 35, 2, 2, "FD");

  doc.setFontSize(9);
  doc.setTextColor(50, 50, 50);
  doc.setFont("helvetica", "bold");
  doc.text("EMPLOYEE DETAILS", 18, y + 6);
  doc.text("ATTENDANCE SUMMARY", 110, y + 6);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.text(`Name: ${p.employee.name}`, 18, y + 12);
  doc.text(`Employee Code: ${p.employee.code}`, 18, y + 17);
  doc.text(`Department: ${p.employee.department || "General"}`, 18, y + 22);
  doc.text(`Designation: ${p.employee.designation || "Staff"}`, 18, y + 27);

  doc.text(`Days in Month: ${p.period.calendarDays}`, 110, y + 12);
  doc.text(`Present Days: ${p.period.presentDays}`, 110, y + 17);
  doc.text(`Paid leave: ${p.period.paidLeaveDays} | Holidays: ${p.period.holidayDays}`, 110, y + 22);
  doc.text(`Payable days: ${p.period.payableDays} | Unpaid leave: ${p.period.unpaidLeaveDays}`, 110, y + 27);
  doc.text(`Weekly offs: ${p.period.weeklyOffDays} | Half days: ${p.period.halfDays}`, 110, y + 32);

  y += 41;

  // Earnings and Deductions Table
  const leftX = 14;
  const midX = 105;
  const rightX = 196;
  const tableWidth = 88;

  // Headers
  doc.setFillColor(235, 235, 235);
  doc.rect(leftX, y, tableWidth, 7, "F");
  doc.rect(midX, y, tableWidth + 3, 7, "F");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(30, 30, 30);
  doc.text("EARNINGS", leftX + 4, y + 5);
  doc.text("AMOUNT (INR)", leftX + tableWidth - 4, y + 5, { align: "right" });
  doc.text("DEDUCTIONS", midX + 4, y + 5);
  doc.text("AMOUNT (INR)", rightX, y + 5, { align: "right" });

  y += 9;
  const rowHeight = 6;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);

  // Row 1: Basic & PF
  doc.text("Basic Salary", leftX + 4, y);
  doc.text(pdfAmount(p.earnings.basicPaise), leftX + tableWidth - 4, y, { align: "right" });
  doc.text(`Provident Fund (PF - ${p.deductions.pfMode})`, midX + 4, y);
  doc.text(pdfAmount(p.deductions.employeePfPaise), rightX, y, { align: "right" });

  // Row 2: DA & ESI
  y += rowHeight;
  doc.text("Dearness Allowance (DA)", leftX + 4, y);
  doc.text(pdfAmount(p.earnings.daPaise), leftX + tableWidth - 4, y, { align: "right" });
  doc.text("Employee State Insurance (ESI)", midX + 4, y);
  doc.text(pdfAmount(p.deductions.employeeEsiPaise), rightX, y, { align: "right" });

  // Row 3: HRA & Professional Tax
  y += rowHeight;
  doc.text("House Rent Allowance (HRA)", leftX + 4, y);
  doc.text(pdfAmount(p.earnings.hraPaise), leftX + tableWidth - 4, y, { align: "right" });
  doc.text("Professional Tax (PT)", midX + 4, y);
  doc.text(pdfAmount(p.deductions.professionalTaxPaise), rightX, y, { align: "right" });

  // Row 4: Other Allowances & Advance Recovery
  y += rowHeight;
  doc.text("Other Allowances", leftX + 4, y);
  doc.text(pdfAmount(p.earnings.otherAllowancesPaise), leftX + tableWidth - 4, y, { align: "right" });
  doc.text("Salary Advance Recovery", midX + 4, y);
  doc.text(pdfAmount(p.deductions.advanceRecoveryPaise), rightX, y, { align: "right" });

  // Row 5: Attendance deduction and other deductions
  y += rowHeight;
  doc.text("Attendance Deduction", leftX + 4, y);
  doc.setTextColor(200, 30, 30);
  doc.text(`-${pdfAmount(p.earnings.unpaidDeductionPaise)}`, leftX + tableWidth - 4, y, { align: "right" });
  doc.setTextColor(50, 50, 50);
  doc.text("Other Authorized Deductions", midX + 4, y);
  doc.text(pdfAmount(p.deductions.otherDeductionsPaise), rightX, y, { align: "right" });

  for (const [label, amount] of [
    [`Approved overtime (${p.earnings.approvedOvertimeMinutes} min)`, p.earnings.approvedOvertimeAmountPaise],
    ["Legacy overtime earnings", p.earnings.legacyOvertimeAmountPaise],
  ] as const) {
    if (!amount) continue;
    y += rowHeight;
    doc.text(label, leftX + 4, y);
    doc.text(pdfAmount(amount), leftX + tableWidth - 4, y, { align: "right" });
  }

  // Totals row
  y += 8;
  doc.setFillColor(245, 245, 245);
  doc.rect(leftX, y - 4, tableWidth, 7, "F");
  doc.rect(midX, y - 4, tableWidth + 3, 7, "F");

  doc.setFont("helvetica", "bold");
  doc.text("Total Gross Earnings", leftX + 4, y + 1);
  doc.text(pdfAmount(p.earnings.totalEarningsPaise ?? p.earnings.earnedGrossPaise), leftX + tableWidth - 4, y + 1, { align: "right" });
  doc.text("Total Deductions", midX + 4, y + 1);
  doc.text(pdfAmount(p.deductions.totalDeductionsPaise), rightX, y + 1, { align: "right" });

  // Net Salary Banner
  if (p.summary.netPayableAdjustmentPaise) {
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(70, 70, 70);
    const sign = p.summary.netPayableAdjustmentPaise > 0 ? "+" : "-";
    const adjustmentText = `Calculated net: ${pdfAmount(p.summary.originalNetPayablePaise)} | Authorized adjustment: ${sign}${pdfAmount(Math.abs(p.summary.netPayableAdjustmentPaise))}`;
    doc.text(adjustmentText, 14, y + 1);
    y += 4;
  }

  y += 14;
  doc.setFillColor(28, 25, 23);
  doc.roundedRect(14, y, 182, 14, 2, 2, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(10);
  doc.text("APPROVED NET SALARY (INR)", 20, y + 9);
  doc.setFontSize(13);
  doc.setTextColor(251, 191, 36);
  doc.text(pdfAmount(p.summary.netPayablePaise), 190, y + 9, { align: "right" });

  // Employer Contribution & Disbursement Status
  y += 20;
  doc.setFontSize(8);
  doc.setTextColor(80, 80, 80);
  doc.setFont("helvetica", "bold");
  doc.text("EMPLOYER STATUTORY CONTRIBUTIONS (NOT DEDUCTED FROM TAKE-HOME):", 14, y);
  doc.setFont("helvetica", "normal");
  doc.text(
    `Employer PF: ${pdfAmount(p.deductions.employerPfPaise)}   |   Employer ESI: ${pdfAmount(p.deductions.employerEsiPaise)}`,
    14,
    y + 5,
  );

  y += 13;
  doc.setFont("helvetica", "bold");
  doc.text("RECORDED PAYMENTS", 14, y);
  doc.setFont("helvetica", "normal");
  y += 5;
  doc.text(`Recorded: ${pdfAmount(p.summary.paidAmountPaise)} INR   |   Outstanding: ${pdfAmount(p.summary.balancePaise)} INR`, 14, y);
  y += 5;
  doc.text(`Payment status: ${p.summary.paymentStatus.replaceAll("_", " ")}${p.summary.paymentHistoryMatches ? "" : " | Payment history requires review"}`, 14, y);

  if (!p.payments.length) {
    y += 6;
    doc.text("No payments have been recorded.", 14, y);
  }
  for (const payment of p.payments) {
    const details = `${payment.payment_date} | ${pdfAmount(payment.amount_paise)} INR | ${payment.payment_method.replaceAll("_", " ")}${payment.reference_number ? " | Ref " + payment.reference_number : ""}`;
    const lines: string[] = doc.splitTextToSize(details, 178);
    if (y + lines.length * 4 + 6 > 268) {
      doc.addPage();
      y = 16;
      doc.setFont("helvetica", "bold");
      doc.text(`PAYMENT HISTORY | ${p.employee.code} | ${monthStr} ${yearStr}`, 14, y);
      doc.setFont("helvetica", "normal");
    }
    y += 6;
    doc.text(lines, 14, y);
    y += (lines.length - 1) * 4;
  }

  const pageCount = doc.getNumberOfPages();
  for (let page = 1; page <= pageCount; page++) {
    doc.setPage(page);
    doc.setFontSize(7.5);
    doc.setTextColor(100, 100, 100);
    doc.text(`G2C Construction | Page ${page} of ${pageCount}`, 14, 282);
  }
  return doc;
}

function createMonthlyPayslipPdf(p: PayrollPayslip, logo?: PayrollLogo) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
  const period = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(p.period.year, p.period.month - 1)));
  const dated = p.datedBreakdown;
  const settlements = p.settlement;
  const salaryPaid = settlements?.paidPaise ?? p.summary.paidAmountPaise;
  const advanceRecovery = settlements?.recoveredPaise ?? p.deductions.advanceRecoveryPaise;
  const outstanding = settlements?.outstandingPaise ?? p.summary.balancePaise;
  const netEarned = p.summary.netPayablePaise + p.deductions.advanceRecoveryPaise;
  const navy = "#0b326e";
  doc.setProperties({ title: `Salary Payslip - ${p.employee.name} - ${period}`, author: p.company.name });
  doc.setFillColor(navy);
  doc.rect(0, 0, 210, 4, "F");
  doc.setTextColor(navy);
  if (logo) {
    const scale = Math.min(24 / logo.width, 19 / logo.height);
    doc.addImage(logo.data, "PNG", 15, 14, logo.width * scale, logo.height * scale);
  } else {
    doc.setFillColor(navy);
    doc.roundedRect(15, 14, 19, 19, 2, 2, "F");
    doc.setTextColor("#ffffff");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    const initials = p.company.name.match(/\w/g)?.slice(0, 2).join("").toUpperCase() ?? "";
    doc.text(initials, 24.5, 26, { align: "center" });
  }
  doc.setFont("helvetica", "bold");
  doc.setTextColor(navy);
  doc.setFontSize(16);
  doc.text(p.company.name, 44, 20, { maxWidth: 147 });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor("#475569");
  doc.text(p.company.tagline, 44, 32, { maxWidth: 147 });
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(navy);
  doc.text("Salary Payslip", 15, 47);
  doc.setFontSize(11);
  doc.text(period, 195, 47, { align: "right" });

  const group = (title: string, details: [string, string][], y: number) => {
    doc.setFillColor("#edf4ff");
    doc.rect(15, y - 5, 180, 8, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(navy);
    doc.text(title, 18, y);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor("#0f172a");
    y += 9;
    for (const [label, value] of details) {
      const lines: string[] = doc.splitTextToSize(value || "–", 98);
      doc.text(label, 18, y);
      doc.text(lines, 192, y, { align: "right" });
      y += Math.max(7, lines.length * 4 + 3);
    }
    return y + 4;
  };

  let y = group("Employee", [
    ["Employee name", p.employee.name], ["Employee ID", p.employee.code],
    ["Designation", p.employee.designation ?? ""], ["Department", p.employee.department ?? ""],
  ], 58);
  y = group("Finalized earnings", [
    ["Monthly salary (INR)", pdfAmount(p.earnings.monthlyGrossPaise)], ["Payable days", String(p.period.payableDays)],
    ["Regular salary earned", pdfAmount(p.earnings.earnedGrossPaise)], ["Overtime", pdfAmount(p.earnings.overtimeAmountPaise)],
    ...(dated ? [["Fines", pdfAmount(dated.finesPaise)] as [string, string]] : []),
    ["Applicable deductions", pdfAmount(dated?.monthlyDeductionsPaise ?? p.deductions.totalDeductionsPaise - p.deductions.advanceRecoveryPaise)],
    ["Net earned salary", pdfAmount(netEarned)],
  ], y);
  y = group("Salary settlement (INR)", [
    ["Advance recovery", pdfAmount(advanceRecovery)], ["Salary paid", pdfAmount(salaryPaid)],
    ["Outstanding salary", pdfAmount(outstanding)],
  ], y);
  doc.setTextColor("#475569");
  doc.setFontSize(8);
  if (dated) {
    doc.text(`Issued ${dated.issuedOn}  |  Settlement as of ${settlements?.asOf ?? dated.issuedOn}`, 18, y);
    if (settlements && (settlements.paidSinceIssuePaise || settlements.recoveredSinceIssuePaise)) {
      doc.text(`Since issue: INR ${pdfAmount(settlements.paidSinceIssuePaise)} paid; INR ${pdfAmount(settlements.recoveredSinceIssuePaise)} recovered.`, 18, y + 5);
    }
  }
  doc.setDrawColor("#dbe6f4");
  doc.line(15, 274, 195, 274);
  doc.text("G2C Construction", 15, 282);
  return doc;
}

export function payrollPayslipFilename(payslip: PayrollPayslip) {
  const period = `${payslip.period.year}-${String(payslip.period.month).padStart(2, "0")}`;
  const code = payslip.employee.code.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `G2C-Construction-Payslip-${code}-${period}.pdf`;
}

export function downloadPayrollPayslip(payslip: PayrollPayslip) {
  downloadBlob(createPayrollPayslipPdf(payslip).output("blob"), payrollPayslipFilename(payslip));
}
