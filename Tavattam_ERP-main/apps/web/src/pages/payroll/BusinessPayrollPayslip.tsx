import { useEffect, useState } from "react";
import type { PayrollPayslip } from "@tavattam/shared";
import { api } from "../../lib/api";
import { Button, ErrorNotice } from "../../components/ui";
import { MonthlyPayslipDocument } from "./MonthlyPayslipDocument";
import { PayrollPayslipDetails } from "./PayrollPayslipDetails";

type PayslipStatus = { status: "READY" } | { status: "BLOCKED"; reason: string } | { status: "ISSUED"; payslip: PayrollPayslip };

export function BusinessPayrollPayslip({ employeeId, period, canIssue, onBusy }: {
  employeeId: string; period: string; canIssue: boolean; onBusy: (busy: boolean) => void;
}) {
  const path = `/employee-salary/${encodeURIComponent(employeeId)}/payslips`;
  const [result, setResult] = useState<PayslipStatus>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<PayslipStatus>(`${path}?month=${period}`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setResult(value); })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not check payslip availability.");
      });
    return () => controller.abort();
  }, [path, period, reload]);

  async function issue() {
    if (!canIssue || busy || result?.status !== "READY") return;
    setBusy(true);
    setError("");
    onBusy(true);
    try {
      const { payslip } = await api<{ payslip: PayrollPayslip }>(path, { method: "POST", body: JSON.stringify({ month: period }) });
      setResult({ status: "ISSUED", payslip });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not issue the payslip.");
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }

  return <section aria-label="Monthly payslip" className="space-y-3 rounded-xl border border-blue-100 bg-blue-50/30 p-3">
    {error && <ErrorNotice message={error} />}
    {!result && (error
      ? <Button type="button" variant="secondary" onClick={() => { setError(""); setReload(value => value + 1); }}>Retry</Button>
      : <p className="text-sm text-slate-600" role="status">Checking payslip availability…</p>)}
    {result?.status === "BLOCKED" && <p className="text-sm text-slate-600" role="status">{result.reason}</p>}
    {result?.status === "READY" && (canIssue
      ? <Button type="button" disabled={busy} onClick={() => void issue()}>{busy ? "Generating…" : "Generate Payslip"}</Button>
      : <p className="text-sm text-slate-600">Payslip generation requires payroll approval permission.</p>)}
    {result?.status === "ISSUED" && <>
      <MonthlyPayslipDocument payslip={result.payslip} />
      <PayrollPayslipDetails payslip={result.payslip} />
    </>}
  </section>;
}
