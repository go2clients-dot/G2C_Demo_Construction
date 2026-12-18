import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { formatInr, type MySalaryRecord, type PayrollPayslip } from "@tavattam/shared";
import { Button, Card, Dialog, EmptyState, ErrorNotice } from "../components/ui";
import { api } from "../lib/api";
import { paymentStatusLabels, PayrollPayslipDetails, payrollPeriodLabel } from "./payroll/PayrollPayslipDetails";

export function MySalaryPage() {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [items, setItems] = useState<MySalaryRecord[]>([]);
  const [payslip, setPayslip] = useState<PayrollPayslip | null>(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setItems([]);
    api<{ items: MySalaryRecord[] }>(`/employee/payroll/records?year=${year}`, { signal: controller.signal })
      .then(({ items }) => { if (!controller.signal.aborted) setItems(items); })
      .catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [year]);

  async function open(entryId: string) {
    setOpening(entryId);
    setError("");
    try {
      const result = await api<{ payslip: PayrollPayslip }>(`/employee/payroll/records/${encodeURIComponent(entryId)}/payslip`);
      setPayslip(result.payslip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open payslip");
    } finally {
      setOpening(null);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">My Salary &amp; Payslips</h1>
        <label className="flex items-center gap-2 text-sm">Payroll year
          <select className="field w-auto" value={year} disabled={Boolean(opening)}
            onChange={(event) => setYear(Number(event.target.value))}>
            {Array.from({ length: Math.max(1, thisYear - 2019) }, (_, index) => thisYear - index).map((value) =>
              <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
      </div>
      {error && <ErrorNotice message={error} />}
      {loading ? <p role="status" className="text-sm text-stone-600">Loading salary records…</p> : items.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {items.map((item) => (
            <Card key={item.id} className="space-y-2 p-4">
              <h2 className="font-semibold">{payrollPeriodLabel(item.year, item.month)}</h2>
              <p className="text-xs text-stone-600">{paymentStatusLabels[item.paymentStatus]}</p>
              <dl className="grid grid-cols-[1fr_auto] gap-2 text-sm">
                <dt>Approved net salary</dt><dd>{formatInr(item.approvedSalaryPaise)}</dd>
                <dt>Recorded payments</dt><dd>{formatInr(item.recordedPaymentsPaise)}</dd>
                <dt>Outstanding</dt><dd>{formatInr(item.outstandingPaise)}</dd>
              </dl>
              <Button variant="secondary" disabled={Boolean(opening)} onClick={() => void open(item.id)}>
                {opening === item.id ? "Opening…" : "View payslip"}
              </Button>
            </Card>
          ))}
        </div>
      ) : !error && <EmptyState title="No finalized salary records" />}
      {payslip && (
        <Dialog open title={payrollPeriodLabel(payslip.period.year, payslip.period.month)} onClose={() => setPayslip(null)}>
          <PayrollPayslipDetails payslip={payslip} />
          <Button className="mt-4" onClick={() => void import("../lib/payroll-payslip")
            .then(({ downloadPayrollPayslip }) => downloadPayrollPayslip(payslip))
            .catch(() => setError("Could not download this payslip. Try again."))}><Download size={16} /> Download PDF</Button>
        </Dialog>
      )}
    </div>
  );
}
