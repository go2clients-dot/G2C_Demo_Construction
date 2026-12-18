import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { formatCurrencyInr, getKolkataTodayIso, rupeesToPaise, type PayrollPaymentInput } from "@tavattam/shared";
import { api } from "../../lib/api";
import { formatCalendarMonthYear, formatRangeDisplayDate, parseIsoYearMonth, shiftCalendarMonth } from "../../lib/dates";
import {
  clearPendingPayrollPayment, payrollPaymentStorageKey, readPendingPayrollPayment, savePendingPayrollPayment,
} from "../../lib/payroll-payment-retry";
import { submitStoredPayrollPayment } from "../../lib/payroll-payment-api";
import { ModernSelect } from "../../pages/NewProjectPage";
import { TaskDateRangeControls } from "../TaskDateRangeControls";
import { Button, ErrorNotice, Input } from "../ui";
import { BalanceCard, downloadStatement, SalaryPaymentSuccess, Statement } from "./ManualEmployeeSalaryPanels";
import { manualPaymentMethods, type ManualSalaryStatement } from "./ManualEmployeePaymentForm";

type Employee = { id: string; name: string; department?: string | null; designation?: string | null };
type SalaryQuote = { payablePaise: number; outstandingLegacy: boolean; blockedDates: string[]; statutoryWageBlockedDates?: string[] };
type SalaryDetails = {
  payroll: { id: string; status: string; balancePaise: number } | null;
  monthEarnings: { regularPaise: number; overtimePaise: number };
  canRecordAdvance: boolean;
  datedSettlement?: SalaryQuote | null;
  outstandingAdvancePaise: number;
  currentOutstandingAdvancePaise: number | null;
  companyWalletAvailablePaise: number | null;
  statement: ManualSalaryStatement;
};
type Pending = NonNullable<ReturnType<typeof readPendingPayrollPayment>>;
type PaymentMode = PayrollPaymentInput["paymentMethod"];

const money = formatCurrencyInr;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Unable to load salary information.";
const paiseInput = (value: string) => /^\d+(?:\.\d{0,2})?$/.test(value) ? rupeesToPaise(value) : 0;

export function BusinessEmployeeSalaryPanel({ employee, period, onPeriodChange, mode, userId, onClose, onBusy, attendanceRevision, onViewStatement }: {
  employee: Employee; period: string; attendanceRevision: number; onPeriodChange: (period: string) => void;
  mode: "payment" | "statement"; userId: string; onClose: () => void; onBusy: (busy: boolean) => void;
  onViewStatement?: (period: string) => void;
}) {
  const today = getKolkataTodayIso();
  const fieldId = useId();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; data: SalaryDetails }>();
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const [kind, setKind] = useState<"salary" | "advance">("salary");
  const [paymentDate, setPaymentDate] = useState(today);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMode>("UPI");
  const [amount, setAmount] = useState<string>();
  const [recoveryEnabled, setRecoveryEnabled] = useState(false);
  const [recoveryAmount, setRecoveryAmount] = useState("");
  const [recoveryReference, setRecoveryReference] = useState("");
  const [datedQuote, setDatedQuote] = useState<{ key: string; value?: SalaryQuote; error?: string }>();
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Pending>();
  const [message, setMessage] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [storedError, setStoredError] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const submitting = useRef(false);
  const storageKey = payrollPaymentStorageKey(userId);
  const { year, month } = parseIsoYearMonth(period + "-01");
  const key = `${employee.id}/${period}/${revision}/${attendanceRevision}`;
  const data = result?.key === key ? result.data : undefined;
  const error = failure?.key === key ? failure.message : "";
  const payroll = data?.payroll;
  const finalized = Boolean(payroll && ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(payroll.status));
  const isStatement = mode === "statement";
  const advance = kind === "advance";
  const quoteKey = `${key}/${paymentDate}`;
  const backdated = !isStatement && !advance && Boolean(data?.datedSettlement) && paymentDate !== today;
  const quote = backdated ? datedQuote?.key === quoteKey ? datedQuote.value : undefined : data?.datedSettlement;
  const wageBlockedDate = quote?.statutoryWageBlockedDates?.[0];
  const quoteError = backdated && datedQuote?.key === quoteKey ? datedQuote.error : undefined;
  const waitingForQuote = backdated && !quote && !quoteError;
  const datedPayable = quote && !quote.outstandingLegacy ? quote.payablePaise : 0;
  const salaryTarget = datedPayable > 0 ? `dated:${employee.id}` :
    (finalized && (!data?.datedSettlement || quote?.outstandingLegacy)) ? payroll?.id : undefined;
  const paymentTarget = advance && data?.canRecordAdvance ? `advance:${employee.id}` : !advance ? salaryTarget : undefined;
  const allowsLegacyMethod = !advance && Boolean(payroll && salaryTarget === payroll.id);
  const selectedMethod = paymentMethod === "NEFT_RTGS" && !allowsLegacyMethod ? "BANK_TRANSFER" : paymentMethod;
  const salaryBalance = datedPayable || (salaryTarget && finalized ? payroll?.balancePaise ?? 0 : 0);
  const advanceBalance = data?.currentOutstandingAdvancePaise ?? data?.outstandingAdvancePaise ?? 0;
  const recoveryAvailable = !advance && datedPayable > 0 && advanceBalance > 0;
  const recovering = recoveryEnabled && recoveryAvailable;
  const offset = recovering ? paiseInput(recoveryAmount) : 0;
  const enteredAmount = amount ?? (advance ? "" : (Math.max(0, salaryBalance - offset) / 100).toFixed(2));
  const cash = paiseInput(enteredAmount);
  const wallet = data?.companyWalletAvailablePaise;
  const walletShort = wallet != null && cash > wallet;
  const exceedsSalary = !advance && cash + offset > salaryBalance;
  const validRecovery = !recovering || (offset > 0 && offset <= advanceBalance && recoveryReference.trim().length > 0);
  const pendingForEmployee = pending && [payroll?.id, `dated:${employee.id}`, `advance:${employee.id}`].includes(pending.payrollEntryId);

  useEffect(() => {
    const controller = new AbortController();
    api<SalaryDetails>(`/payroll/employees/${encodeURIComponent(employee.id)}/salary-statement?year=${year}&month=${month + 1}${isStatement ? "" : "&quote=1"}`,
      { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ key, data });
    }).catch(error => {
      if (!controller.signal.aborted) setFailure({ key, message: errorMessage(error) });
    });
    return () => controller.abort();
  }, [employee.id, isStatement, key, month, year]);

  useEffect(() => {
    if (!backdated) return;
    const controller = new AbortController();
    api<SalaryQuote>(`/employee-salary/${encodeURIComponent(employee.id)}/quote?date=${paymentDate}`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setDatedQuote({ key: quoteKey, value }); })
      .catch(cause => { if (!controller.signal.aborted) setDatedQuote({ key: quoteKey, error: errorMessage(cause) }); });
    return () => controller.abort();
  }, [backdated, employee.id, paymentDate, quoteKey]);

  useEffect(() => {
    if (isStatement) return;
    function restore() {
      try {
        setPending(readPendingPayrollPayment(window.localStorage, storageKey));
        setStoredError("");
      } catch (error) {
        setStoredError(errorMessage(error));
      }
    }
    restore();
    window.addEventListener("storage", restore);
    return () => window.removeEventListener("storage", restore);
  }, [isStatement, storageKey]);

  function resetForm() {
    setAmount(undefined);
    setRecoveryEnabled(false);
    setRecoveryAmount("");
    setRecoveryReference("");
    setPaymentError("");
    setMessage("");
  }

  function navigate(direction: number) {
    const next = shiftCalendarMonth(year, month, direction);
    onPeriodChange(`${next.year}-${String(next.month + 1).padStart(2, "0")}`);
    resetForm();
  }

  async function resolve(payment: Pending, reconcile: boolean) {
    const outcome = await submitStoredPayrollPayment(payment, reconcile);
    clearPendingPayrollPayment(window.localStorage, storageKey, payment);
    setPending(readPendingPayrollPayment(window.localStorage, storageKey));
    resetForm();
    setRevision(value => value + 1);
    const recorded = !reconcile || ("status" in outcome && outcome.status === "RECORDED");
    if (!recorded) {
      setMessage("No payment was recorded. Check the actual disbursement before entering a replacement.");
      return;
    }
    setKind("salary");
    setConfirmation(payment);
    window.dispatchEvent(new Event("tavattam:balance-updated"));
    window.dispatchEvent(new Event("tavattam:employee-salary-settled"));
  }

  async function runPayment(action: () => Promise<void>) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    onBusy(true);
    setPaymentError("");
    setMessage("");
    try {
      await action();
    } catch (error) {
      setPaymentError(errorMessage(error));
    } finally {
      submitting.current = false;
      setBusy(false);
      onBusy(false);
    }
  }

  const canSubmit = Boolean(paymentTarget && !pending && !storedError && !busy && !quoteError && !waitingForQuote &&
    cash > 0 && !walletShort && !exceedsSalary && validRecovery);
  function pay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || !paymentTarget || isStatement) return;
    const fields = new FormData(event.currentTarget);
    void runPayment(async () => {
      const payment = savePendingPayrollPayment(window.localStorage, storageKey, {
        payrollEntryId: paymentTarget, amountPaise: cash, paymentDate, paymentMethod: selectedMethod,
        referenceNumber: String(fields.get("reference") ?? "").trim(), notes: String(fields.get("notes") ?? "").trim(),
        ...(offset > 0 && { advanceOffsetPaise: offset, recoveryReference }),
      });
      setPending(payment);
      await resolve(payment, false);
    });
  }

  if (!isStatement && confirmation && onViewStatement) {
    return <SalaryPaymentSuccess amountPaise={confirmation.amountPaise} recoveredPaise={confirmation.advanceOffsetPaise}
      onClose={onClose} onViewStatement={() => {
        const paymentPeriod = confirmation.paymentDate.slice(0, 7);
        setConfirmation(undefined);
        onViewStatement(paymentPeriod);
      }} />;
  }

  return <>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" className="size-8 px-0" aria-label="Previous salary month"
            disabled={busy || period <= "2020-01"} onClick={() => navigate(-1)}><ChevronLeft size={16} /></Button>
          <span className="min-w-32 text-center text-sm font-medium" aria-live="polite">{formatCalendarMonthYear(year, month)}</span>
          <Button type="button" variant="secondary" className="size-8 px-0" aria-label="Next salary month"
            disabled={busy || period >= today.slice(0, 7)} onClick={() => navigate(1)}><ChevronRight size={16} /></Button>
        </div>
        {isStatement && <Button type="button" variant="secondary" disabled={!data}
          onClick={() => { if (data) downloadStatement(employee, data.statement, period); }}><Download size={15} /> Download statement</Button>}
      </div>
      {error && <><ErrorNotice message={error} /><Button type="button" variant="secondary" onClick={() => setRevision(value => value + 1)}>Retry</Button></>}
      {paymentError && <ErrorNotice message={paymentError} />}
      {storedError && <ErrorNotice message={storedError} />}
      {message && <p role="status" className="text-sm text-slate-600">{message}</p>}
      {confirmation && !onViewStatement && <p role="status" className="text-sm text-emerald-700">Payment successful.</p>}
      {!data && !error && <p role="status" className="text-sm text-slate-600">Loading salary information…</p>}

      {isStatement && data && <>
        <p className="text-sm text-slate-600">The opening balance carries forward from earlier salary months.</p>
        <dl className="grid grid-cols-2 gap-2">
          {payroll && <BalanceCard label={finalized ? "Salary payable for this month" : "Calculated balance for this month"} amount={payroll.balancePaise} />}
          <BalanceCard label="Outstanding advances" amount={data.outstandingAdvancePaise} />
        </dl>
        <Statement data={data.statement} period={period} />
      </>}

      {!isStatement && data && <>
        <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <BalanceCard label="Earned Salary" amount={data.monthEarnings.regularPaise + data.monthEarnings.overtimePaise} />
          <BalanceCard label="Salary Paid" amount={data.statement.salaryPaidPaise} />
          <BalanceCard label="Outstanding Salary" amount={data.statement.closingPaise} />
          <BalanceCard label="Outstanding Advance" amount={advanceBalance} />
        </dl>
        {!advance && wageBlockedDate && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          Configure the statutory ordinary hourly wage in Payroll Settings to settle overtime for {formatRangeDisplayDate(wageBlockedDate)}.
        </p>}
        {pending && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
          <p>Resolve the saved payment before recording another payment.</p>
          {pendingForEmployee ? <>
            <p>{money(pending.amountPaise)} · {pending.paymentDate} · {pending.paymentMethod.replaceAll("_", " ")}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void runPayment(() => resolve(pending, false))}>Retry original request</Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void runPayment(() => resolve(pending, true))}>Reconcile previous request</Button>
            </div>
          </> : <p>Open the employee for the saved payment to review it.</p>}
        </div>}
        {data.canRecordAdvance && <div className="flex flex-wrap gap-2">
          {(["salary", "advance"] as const).map(option => <Button key={option} type="button" variant={kind === option ? "primary" : "secondary"}
            aria-pressed={kind === option} disabled={busy || Boolean(pending)} onClick={() => { setKind(option); resetForm(); }}>
            {option === "salary" ? "Salary Payment" : "Salary Advance"}
          </Button>)}
        </div>}
        {!pending && !storedError && (data.canRecordAdvance || Boolean(salaryTarget)) && <form key={key} className="space-y-3" onSubmit={pay}>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
            {!advance && <span>Available for salary settlement <strong>{money(salaryBalance)}</strong></span>}
            {wallet != null && <span>Company Wallet <strong>{money(wallet)}</strong></span>}
          </div>
          {waitingForQuote && <p role="status" className="text-xs text-slate-600">Checking eligible salary…</p>}
          {quoteError && <ErrorNotice message={quoteError} />}
          {!advance && !paymentTarget && !quoteError && !waitingForQuote && (!wageBlockedDate || quote?.blockedDates[0] !== wageBlockedDate) && <p className="text-xs text-slate-600">
            {quote?.blockedDates.length ? `Review attendance or overtime on ${quote.blockedDates[0]} before settling later dates.` :
              quote?.outstandingLegacy ? "Reconcile the earlier salary obligation before settling these dates." : "No salary is available to pay."}
          </p>}
          <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor={`${fieldId}-method`} className="mb-1 block text-sm">Payment method</label>
              <ModernSelect id={`${fieldId}-method`} value={selectedMethod} disabled={busy} placeholder="Select payment method"
                options={[...Object.entries(manualPaymentMethods).map(([value, label]) => ({ value, label })),
                  ...(allowsLegacyMethod ? [{ value: "NEFT_RTGS", label: "NEFT / RTGS" }] : [])]}
                onChange={value => setPaymentMethod(value as PaymentMode)} />
            </div>
            <div className="min-w-0">
              <label htmlFor={`${fieldId}-date-range-trigger`} className="mb-1 block text-sm">Payment date</label>
              <div className="[&_button[aria-haspopup=dialog]]:h-10 [&_button[aria-haspopup=dialog]]:flex-1">
                <TaskDateRangeControls idPrefix={fieldId} fromDate={paymentDate} toDate={paymentDate} maxDate={today}
                  minDate="2000-01-01" todayDate={today} singleDate disabled={busy} onChangeRange={date => {
                    setPaymentDate(date);
                    setAmount(undefined);
                    setPaymentError("");
                  }} />
              </div>
            </div>
            <label className="text-sm">Amount paid (₹)<Input className="mt-1" name="amount" type="number" min="0.01" step="0.01" required
              value={enteredAmount} onChange={event => setAmount(event.target.value)} /></label>
            <label className="text-sm">Reference<Input className="mt-1" name="reference" maxLength={100} /></label>
            <label className="text-sm sm:col-span-2">Notes (optional)<textarea className="field mt-1 w-full resize-y" name="notes" maxLength={500} rows={2} /></label>
            {recoveryAvailable && <>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={recoveryEnabled} onChange={event => setRecoveryEnabled(event.target.checked)} />
                Recover an advance from this salary
              </label>
              {recovering && <>
                <label className="text-sm">Recovery amount (₹)<Input className="mt-1" type="number" min="0.01"
                  max={Math.min(advanceBalance, salaryBalance) / 100} step="0.01" required value={recoveryAmount}
                  onChange={event => setRecoveryAmount(event.target.value)} /></label>
                <label className="text-sm">Recovery reference<Input className="mt-1" maxLength={160} required value={recoveryReference}
                  onChange={event => setRecoveryReference(event.target.value)} /></label>
              </>}
            </>}
          </fieldset>
          {walletShort && <ErrorNotice message="The Company Wallet has insufficient available funds." />}
          {exceedsSalary && salaryBalance > 0 && <ErrorNotice message="Cash and advance recovery must fit the available salary." />}
          <div className="flex justify-end"><Button type="submit" disabled={!canSubmit}>{busy ? "Recording…" : "Pay"}</Button></div>
        </form>}
      </>}
    </div>
    <div className="mt-3 flex justify-end border-t border-slate-200 pt-3">
      <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Done</Button>
    </div>
  </>;
}
