import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatInr, getKolkataTodayIso, rupeesToPaise, type PayrollPayslip } from "@tavattam/shared";
import { Link, Navigate } from "react-router-dom";
import { useAuth } from "../auth";
import { Statement } from "../components/attendance/ManualEmployeeSalaryPanels";
import type { ManualSalaryStatement } from "../components/attendance/ManualEmployeePaymentForm";
import { Button, Card, Dialog, ErrorNotice, Input } from "../components/ui";
import { api, ApiClientError } from "../lib/api";
import { PayrollPayslipDetails } from "./payroll/PayrollPayslipDetails";

type AttendanceHistory = {
  employees: { id: string; name: string; designation: string | null }[];
  attendance: { date:string; source:string; status:string | null; checkIn:string | null; checkOut:string | null }[];
  legacyPayslips: { id:string }[];
};
type FinanceHistory = { items: { id:string; date:string; description:string; detail:string; amountPaise:number; outstandingPaise?:number }[]; hasNext:boolean };
type View = "attendance" | "purchases" | "ledger";
type History = {
  records?: AttendanceHistory;
  financial?: FinanceHistory;
  statement?: ManualSalaryStatement;
  slips?: PayrollPayslip[];
  payablePaise?: number;
};

export function PlanHistoryPage() {
  const { user, plan, loading } = useAuth();
  const admin = Boolean(user && ["SUPER_ADMIN","OWNER","ADMIN"].includes(user.role));
  const canPayroll = admin && Boolean(user?.permissions.includes("payroll.view"));
  const canSettle = canPayroll && plan?.name === "BASIC" && user?.permissions.includes("payroll.payments.record");
  const canFinance = admin && Boolean(user?.permissions.includes("reports.read"));
  const canAttendance = canPayroll || Boolean(user?.employeeId && user.role !== "CLIENT");
  const [view, setView] = useState<View>("attendance");
  const [month, setMonth] = useState(getKolkataTodayIso().slice(0,7));
  const [employee, setEmployee] = useState("");
  const [page, setPage] = useState(0);
  const [history, setHistory] = useState<History>();
  const [revision, setRevision] = useState(0);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [payslip, setPayslip] = useState<PayrollPayslip>();
  const [error, setError] = useState("");
  const activeView = !canAttendance && view === "attendance" ? "purchases" : view;
  const selectedEmployee = canPayroll ? employee : user?.employeeId ?? "";

  useEffect(() => {
    if (loading || !plan?.valid || (!canAttendance && !canFinance) || !month) return;
    const controller = new AbortController();
    const options = { signal:controller.signal };
    const load = async (): Promise<History> => {
      const query = new URLSearchParams({month});
      if (activeView !== "attendance") {
        query.set("kind",activeView);
        query.set("page",String(page));
        return {financial:await api<FinanceHistory>(`/plan-history/financial?${query}`,options)};
      }
      if (selectedEmployee) query.set("employeeId",selectedEmployee);
      const id = encodeURIComponent(selectedEmployee);
      const [records, salary, slips, quote] = await Promise.all([
        api<AttendanceHistory>(`/plan-history/attendance?${query}`,options),
        id ? api<{statement:ManualSalaryStatement}>(canPayroll
          ? `/employee-salary/${id}/statement?month=${month}`
          : `/employee/payroll/salary-statement?year=${Number(month.slice(0,4))}&month=${Number(month.slice(5))}`,options) : undefined,
        id ? api<{items:PayrollPayslip[]}>(`/plan-history/employees/${id}/payslips?month=${month}`,options) : undefined,
        id && canSettle ? api<{payablePaise:number}>(`/employee-salary/${id}/quote`,options) : undefined,
      ]);
      return {records,statement:salary?.statement,slips:slips?.items,payablePaise:quote?.payablePaise};
    };
    setError("");
    setHistory(undefined);
    void load().then(value => {
      if (!controller.signal.aborted) setHistory(value);
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [activeView,canAttendance,canFinance,canPayroll,canSettle,loading,month,page,plan?.valid,revision,selectedEmployee]);

  async function openLegacy(id: string) {
    const path = canPayroll ? "/payroll/entries" : "/employee/payroll/records";
    try {
      setPayslip((await api<{payslip:PayrollPayslip}>(`${path}/${encodeURIComponent(id)}/payslip`)).payslip);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not load this payslip.");
    }
  }

  if (loading) return null;
  if (!plan?.valid || (!canAttendance && !canFinance)) return <Navigate to="/" replace />;
  const label = (value:string | null) => value?.toLowerCase().replaceAll("_"," ") ?? "—";
  const time = (value:string | null) => value ? new Date(value).toLocaleTimeString("en-IN",{timeZone:"Asia/Kolkata",hour:"numeric",minute:"2-digit"}) : "—";
  const cell = "px-3 py-2 border-b border-slate-100";
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1 className="text-2xl font-semibold">Historical Records</h1>
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm">Records
            <select value={activeView} className="field ml-2 w-auto" onChange={event => {setView(event.target.value as View);setPage(0);}}>
              {canAttendance && <option value="attendance">Attendance and salary</option>}
              {canFinance && <><option value="purchases">Purchases</option><option value="ledger">Financial ledger</option></>}
            </select>
          </label>
          <label className="text-sm">Month
            <input aria-label="Month" className="field ml-2 w-auto" type="month" value={month}
              max={getKolkataTodayIso().slice(0,7)} onChange={event => {if (event.target.value) setMonth(event.target.value);setPage(0);}} />
          </label>
          {activeView==="attendance" && canPayroll && <label className="text-sm">Employee
            <select value={employee} className="field ml-2 w-auto" onChange={event => setEmployee(event.target.value)}>
              <option value="">Select employee</option>
              {history?.records?.employees.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
          </label>}
          {admin && <Link to="/labour-attendance" className="text-sm text-blue-700 hover:underline">Labour wages and advances</Link>}
        </div>
      </Card>
      {error && <ErrorNotice message={error} />}
      {!history && !error && <p role="status">Loading records…</p>}
      {history?.records && selectedEmployee && <>
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50"><tr>{["Date","Plan","Attendance","Check In","Check Out"].map(item => <th key={item} className={cell}>{item}</th>)}</tr></thead>
            <tbody>{history.records.attendance.map(row => <tr key={row.date}>
              <td className={cell}>{row.date}</td><td className={cell+" capitalize"}>{label(row.source)}</td>
              <td className={cell+" capitalize"}>{label(row.status)}</td><td className={cell}>{time(row.checkIn)}</td><td className={cell}>{time(row.checkOut)}</td>
            </tr>)}</tbody>
          </table>
          {!history.records.attendance.length && <p className="p-4 text-sm">No recorded attendance for this month.</p>}
        </Card>
        {history.statement && <Card className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Salary Statement</h2>
            {canSettle && selectedEmployee !== user?.employeeId && Boolean(history.payablePaise) && <Button variant="secondary" onClick={() => setPaymentOpen(true)}>Settle Historical Salary</Button>}
          </div>
          <Statement data={history.statement} period={month}/>
        </Card>}
        <Card className="space-y-3 p-4">
          <h2 className="font-semibold">Payslips</h2>
          <div className="flex flex-wrap gap-2">
            {history.slips?.map((slip,index) => <Button key={index} variant="secondary" onClick={() => setPayslip(slip)}>View payslip</Button>)}
            {history.records.legacyPayslips.map(({id}) => <Button key={id} variant="secondary" onClick={() => void openLegacy(id)}>View finalized payroll payslip</Button>)}
          </div>
          {!history.slips?.length && !history.records.legacyPayslips.length && <p className="text-sm">No issued payslips for this month.</p>}
        </Card>
      </>}
      {history?.financial && <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50"><tr>{["Date","Description",activeView==="purchases" ? "Vendor" : "Direction","Amount",...(activeView==="purchases" ? ["Outstanding"] : [])].map(item => <th key={item} className={cell}>{item}</th>)}</tr></thead>
          <tbody>{history.financial.items.map(row => <tr key={row.id}>
            <td className={cell}>{row.date}</td><td className={cell}>{row.description}</td><td className={cell}>{row.detail}</td>
            <td className={cell}>{formatInr(row.amountPaise)}</td>
            {activeView==="purchases" && <td className={cell}>{formatInr(row.outstandingPaise ?? 0)}</td>}
          </tr>)}</tbody>
        </table>
        {!history.financial.items.length && <p className="p-4 text-sm">No records for this month.</p>}
        {(page>0 || history.financial.hasNext) && <div className="flex gap-2 p-3">
          <Button variant="secondary" disabled={page===0} onClick={() => setPage(page-1)}>Previous</Button>
          <Button variant="secondary" disabled={!history.financial.hasNext} onClick={() => setPage(page+1)}>Next</Button>
        </div>}
      </Card>}
      {paymentOpen && history?.payablePaise && selectedEmployee && <HistoricalSalaryPayment
        employeeId={selectedEmployee} payablePaise={history.payablePaise} onClose={() => setPaymentOpen(false)}
        onPaid={() => {setPaymentOpen(false);setRevision(value => value+1);}}/>}
      {payslip && <Dialog open title="Payslip" onClose={() => setPayslip(undefined)}>
        <PayrollPayslipDetails payslip={payslip}/>
        <Button className="mt-4" onClick={() => void import("../lib/payroll-payslip")
            .then(({ downloadPayrollPayslip }) => downloadPayrollPayslip(payslip))
            .catch(() => setError("Could not download this payslip. Try again."))}>Download PDF</Button>
      </Dialog>}
    </div>
  );
}

function HistoricalSalaryPayment({ employeeId, payablePaise, onClose, onPaid }: {
  employeeId:string; payablePaise:number; onClose:() => void; onPaid:() => void;
}) {
  const [amount, setAmount] = useState((payablePaise/100).toFixed(2));
  const [date, setDate] = useState(getKolkataTodayIso());
  const [method, setMethod] = useState("BANK_TRANSFER");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ key:string; payload:string }>();
  const paise = /^\d+(?:\.\d{1,2})?$/.test(amount) ? rupeesToPaise(amount) : 0;
  const valid = paise>0 && paise<=payablePaise && Boolean(date);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || busy) return;
    const payload = JSON.stringify({date,amountPaise:paise,paymentMode:method,reference});
    if (request.current?.payload !== payload) request.current = { key:crypto.randomUUID(), payload };
    setBusy(true);
    setError("");
    try {
      await api(`/plan-history/employees/${encodeURIComponent(employeeId)}/salary-payments`,{
        method:"POST",body:JSON.stringify({...JSON.parse(payload),idempotencyKey:request.current.key}),
      });
      onPaid();
    } catch (failure) {
      setUncertain(!(failure instanceof ApiClientError) || failure.status>=500);
      setError(failure instanceof Error ? failure.message : "The payment could not be confirmed.");
    } finally {
      setBusy(false);
    }
  }
  return <Dialog open title="Settle Historical Salary" onClose={() => {if (!busy && !uncertain) onClose();}}>
    <form className="space-y-3 text-sm" onSubmit={submit}>
      <p>Outstanding eligible salary {formatInr(payablePaise)}. Record a payment made outside the Company Wallet.</p>
      <fieldset className="grid gap-3 sm:grid-cols-2" disabled={busy || uncertain}>
        <label>Amount<input className="field" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} required /></label>
        <label>Payment date<Input type="date" max={getKolkataTodayIso()} value={date} onChange={event => setDate(event.target.value)} required /></label>
        <label>Payment method<select className="field" value={method} onChange={event => setMethod(event.target.value)}>
          <option value="BANK_TRANSFER">Bank Transfer</option><option value="UPI">UPI</option><option value="CASH">Cash</option><option value="CHEQUE">Cheque</option>
        </select></label>
        <label>Reference<input className="field" value={reference} onChange={event => setReference(event.target.value)} maxLength={160} /></label>
      </fieldset>
      {error && <ErrorNotice message={uncertain ? "Payment outcome is unconfirmed. Retry with the same details." : error} />}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" disabled={busy || uncertain} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!valid || busy}>{uncertain ? "Retry Payment" : "Record Payment"}</Button>
      </div>
    </form>
  </Dialog>;
}
