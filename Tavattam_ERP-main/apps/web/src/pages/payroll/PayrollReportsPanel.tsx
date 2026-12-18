import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Link } from "react-router-dom";
import { formatInr, type PayrollReport, type PayrollReportTotals } from "@tavattam/shared";
import { Button, Card, EmptyState, ErrorNotice } from "../../components/ui";
import { API_URL, api } from "../../lib/api";
import { downloadBlob } from "../../lib/download";
import { paymentStatusLabels, payrollPeriodLabel } from "./PayrollPayslipDetails";

const views = [
  { id: "monthly", label: "Monthly summary" }, { id: "salary", label: "Salary history" },
  { id: "department", label: "Departments" }, { id: "payments", label: "Payment history" },
] as const;
type View = (typeof views)[number]["id"];

const totalsColumns = [
  ["Earned base salary", "earnedGrossPaise"],
  ["Attendance deductions", "attendanceDeductionsPaise"],
  ["Overtime earnings", "overtimePaise"],
  ["Approved automated overtime", "approvedOvertimePaise"],
  ["Employee PF", "pfPaise"],
  ["Employee ESI", "esiPaise"],
  ["Professional tax", "ptPaise"],
  ["Total deductions", "totalDeductionsPaise"],
  ["Approved net salary", "approvedSalaryPaise"],
  ["Recorded payments", "recordedPaymentsPaise"],
  ["Outstanding", "outstandingPaise"],
] as const satisfies readonly (readonly [string, keyof PayrollReportTotals])[];

function ReportTable({ headers, rows }: { headers: string[]; rows: { id: string; values: (string | number)[] }[] }) {
  return (
    <Card className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-left text-sm">
        <thead className="bg-stone-50">
          <tr>{headers.map((label) => <th key={label} className="px-3 py-2 font-semibold">{label}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {rows.map(({ id, values }) => (
            <tr key={id}>{values.map((value, index) => <td key={headers[index]} className="px-3 py-2 tabular-nums">{value}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export function PayrollReportsPanel() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(String(now.getMonth() + 1));
  const [employee, setEmployee] = useState("");
  const [department, setDepartment] = useState("");
  const [status, setStatus] = useState("");
  const [view, setView] = useState<View>("monthly");
  const [report, setReport] = useState<PayrollReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");

  const query = new URLSearchParams({ year: String(year) });
  if (month) query.set("month", month);
  if (employee) query.set("employeeId", employee);
  if (department) query.set("departmentId", department);
  if (status) query.set("paymentStatus", status);
  const queryString = query.toString();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    api<PayrollReport>(`/payroll/reports?${queryString}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setReport(result); })
      .catch((error: Error) => { if (!controller.signal.aborted) { setReport(null); setError(error.message); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [queryString]);

  async function exportCsv() {
    setExporting(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/api/payroll/reports?${queryString}&format=csv&view=${view}`, {
        credentials: "include", cache: "no-store",
      });
      if (!response.ok) throw new Error("Could not export payroll report");
      downloadBlob(await response.blob(), `payroll-${view}-${year}.csv`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export payroll report");
    } finally {
      setExporting(false);
    }
  }

  const money = (row: PayrollReportTotals) => totalsColumns.map(([, key]) => formatInr(row[key]));
  const headers = totalsColumns.map(([label]) => label);
  const hasDirectoryFallback = report?.items.some((item) => item.identitySource === "DIRECTORY");
  const hasMismatch = report?.items.some((item) => !item.paymentHistoryMatches);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Payroll Reports</h1>
        <div className="flex flex-wrap gap-2">
          <Link className="inline-flex items-center rounded-md border border-stone-200 px-3 text-sm font-medium" to="/payroll/records">Payroll records</Link>
          <Button onClick={() => void exportCsv()} disabled={loading || !report || exporting}>
            <Download size={15} /> {exporting ? "Exporting…" : "Export CSV"}
          </Button>
        </div>
      </div>
      <Card className="grid gap-3 p-4 sm:grid-cols-3 lg:grid-cols-5">
        <label className="text-sm">Payroll year
          <select className="field" value={year} onChange={(event) => { setYear(Number(event.target.value)); setEmployee(""); setDepartment(""); }}>
            {Array.from({ length: Math.max(1, now.getFullYear() - 2019) }, (_, i) => now.getFullYear() - i).map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label className="text-sm">Payroll month
          <select className="field" value={month} onChange={(event) => { setMonth(event.target.value); setEmployee(""); setDepartment(""); }}>
            <option value="">All months</option>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((value) => (
              <option key={value} value={value}>{new Date(Date.UTC(year, value - 1, 1)).toLocaleString("en-IN", { month: "long", timeZone: "UTC" })}</option>
            ))}
          </select>
        </label>
        <label className="text-sm">Employee
          <select className="field" value={employee} onChange={(event) => setEmployee(event.target.value)}>
            <option value="">All employees</option>
            {report?.options.employees.map((option) => <option key={option.id} value={option.id}>{option.name} ({option.code})</option>)}
          </select>
        </label>
        <label className="text-sm">Department
          <select className="field" value={department} onChange={(event) => setDepartment(event.target.value)}>
            <option value="">All departments</option>
            {report?.options.departments.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
          </select>
        </label>
        <label className="text-sm">Payment status
          <select className="field" value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All finalized</option>
            <option value="OUTSTANDING">Outstanding balance</option>
            {Object.entries(paymentStatusLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      </Card>
      {error && <ErrorNotice message={error} />}
      {loading ? <p role="status" className="text-sm text-stone-600">Loading payroll report…</p> : report && <>
        <div className="grid gap-3 sm:grid-cols-3">
          {([["Approved net salary", "approvedSalaryPaise"], ["Recorded payments", "recordedPaymentsPaise"], ["Outstanding", "outstandingPaise"]] as const)
            .map(([label, key]) => <Card className="p-3" key={key}><p className="text-xs text-stone-600">{label}</p><strong>{formatInr(report.totals[key])}</strong></Card>)}
        </div>
        {hasMismatch && <p className="text-xs text-amber-900">Some saved payroll balances differ from recorded payments. The report uses the recorded payment history.</p>}
        {hasDirectoryFallback && <p className="text-xs text-stone-600">Older payroll records use directory departments where no department snapshot was saved.</p>}
        <div className="flex flex-wrap gap-2" aria-label="Payroll report view">
          {views.map(({ id, label }) => <Button key={id} variant={view === id ? "primary" : "secondary"} aria-pressed={view === id}
            onClick={() => setView(id)}>{label}</Button>)}
        </div>
        {!report.items.length ? <EmptyState title="No finalized payroll for these filters" /> : <>
          {view === "monthly" && <ReportTable headers={["Payroll month", "Salaries", ...headers]}
            rows={report.months.map((row) => ({ id: `${row.year}-${row.month}`, values: [payrollPeriodLabel(row.year, row.month), row.entryCount, ...money(row)] }))} />}
          {view === "department" && <ReportTable headers={["Department", "Salaries", ...headers]}
            rows={report.departments.map((row) => ({ id: row.departmentId ?? "UNASSIGNED", values: [row.department ?? "Unassigned", row.entryCount, ...money(row)] }))} />}
          {view === "salary" && <ReportTable headers={["Employee", "Payroll month", "Department", "Payment status", "Payable days", ...headers]}
            rows={report.items.map((row) => ({ id: row.id, values: [`${row.employeeName} (${row.employeeCode})`, payrollPeriodLabel(row.year, row.month),
              row.department ?? "Unassigned", paymentStatusLabels[row.paymentStatus], row.payableDays, ...money(row)] }))} />}
          {view === "payments" && (report.payments.length ? <ReportTable headers={["Employee", "Payroll month", "Department", "Payment date", "Recorded amount", "Method", "Reference"]}
            rows={report.payments.map((row) => ({ id: row.id, values: [`${row.employeeName} (${row.employeeCode})`, payrollPeriodLabel(row.year, row.month),
              row.department ?? "Unassigned", row.payment_date, formatInr(row.amount_paise), row.payment_method.replaceAll("_", " "), row.reference_number] }))} />
            : <EmptyState title="No payments recorded for these salaries" />)}
        </>}
      </>}
    </div>
  );
}
