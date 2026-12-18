import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatCurrencyInr, getKolkataTodayIso, rupeesToPaise } from "@tavattam/shared";
import { api, ApiClientError } from "../../lib/api";
import { Loader2 } from "lucide-react";
import { Button, ErrorNotice, Input } from "../ui";
import { TaskDateRangeControls } from "../TaskDateRangeControls";
import { ModernSelect } from "../../pages/NewProjectPage";

export type ManualSalaryBalance = {
  id: string;
  name: string;
  salaryPaise: number | null;
  earnedPaise: number;
  overtimePaise: number;
  approvedDeductionPaise: number;
  payablePaise: number;
  paidPaise: number;
  pendingPaise: number;
  advancePaidPaise: number;
  advanceRecoveredPaise: number;
  outstandingAdvancePaise: number;
  automaticAdvanceOffsetPaise?: number;
  fifoCashAvailablePaise?: number;
  settlementReconciliationRequired?: number;
  unmarkedDays: number;
  legacyStandard: number;
  settlementOwner: "STANDARD" | "BUSINESS" | "RECONCILIATION" | null;
  fineRecoveryEnd?: string | null;
};
export type ManualPayment = {
  id: string;
  employeeId: string;
  employeeName: string;
  amountPaise: number;
  paymentDate: string;
  paymentMode: string;
  notes: string;
  reference: string;
  projectName: string | null;
  salaryYear: number | null;
  paymentKind: "SALARY" | "ADVANCE";
  advanceRecoveredPaise: number;
  advanceRecoveryReference: string | null;
};
export type ManualSalaryStatement = {
  openingPaise: number; closingPaise: number; earnedPaise: number; salaryPaidPaise: number; advancePaidPaise: number; recoveredPaise: number;
  transactions: { id: string; date: string; particulars: string; reference: string; earningsPaise: number; paymentsPaise: number;
    nonCashPaise: number; recoveryPaise?: number; runningPaise: number }[];
};
export type ManualPaymentData = { employees: ManualSalaryBalance[]; payments: ManualPayment[]; statement?: ManualSalaryStatement; runningBalancePaise?: number };
export const salaryBalanceLabel = (amount: number) => amount > 0 ? "Salary Payable" : amount < 0 ? "Advance Outstanding" : "Settled";
export const salaryCashAvailable = (balance?: ManualSalaryBalance) =>
  balance?.fifoCashAvailablePaise ?? Math.max(0, (balance?.pendingPaise ?? 0) - (balance?.automaticAdvanceOffsetPaise ?? 0));
export type RecordedManualPayment = { kind: "SALARY" | "ADVANCE"; amountPaise: number; paymentDate: string; paymentMode: keyof typeof manualPaymentMethods };

export function salaryPeriodQuery(period: string) {
  const [year, month] = period.split("-");
  return new URLSearchParams({ salaryYear: year!, salaryMonth: month! });
}

export const manualPaymentMethods = { UPI: "UPI", BANK_TRANSFER: "Online", CASH: "Offline (Cash)", CHEQUE: "Cheque" };

type PaymentRequest = { amountPaise: number; paymentDate: string; paymentMode: keyof typeof manualPaymentMethods;
  reference: string; notes: string; idempotencyKey: string };
type SalaryPaymentReview = { earnedPaise: number; settledPaise: number; paymentPaise: number; remainingPaise: number;
  datesToLock: string[]; token: string };

export function ManualEmployeePaymentForm(props: {
  onSaved(payment: RecordedManualPayment): void;
  popup?: boolean;
  disabled?: boolean;
  children?: ReactNode;
  onBusy(saving: boolean): void;
} & ({ balance: ManualSalaryBalance; period: string } | { advanceEmployeeId: string })) {
  const { onSaved, onBusy, popup = false, disabled = false, children } = props;
  const salary = "balance" in props ? props : null;
  const balance = salary?.balance;
  const initialPayable = salaryCashAvailable(balance);
  const [kind, setKind] = useState<"SALARY" | "ADVANCE">(initialPayable > 0 ? "SALARY" : "ADVANCE");
  const fieldId = useId();
  const [paymentDate, setPaymentDate] = useState(getKolkataTodayIso);
  const [method, setMethod] = useState<keyof typeof manualPaymentMethods>("UPI");
  const [salaryAmount, setSalaryAmount] = useState((initialPayable / 100).toFixed(2));
  const [advanceAmount, setAdvanceAmount] = useState(salary ? "" : "0.00");
  const [datedQuote, setDatedQuote] = useState<{ key: string; balance?: ManualSalaryBalance; error?: string }>();
  const [serverLimit, setServerLimit] = useState<{ key: string; payablePaise: number }>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const running = useRef(false);
  const recorded = useRef(false);
  const requestKey = useRef("");
  const advance = kind === "ADVANCE";
  const today = getKolkataTodayIso();
  const employeeId = balance?.id;
  const period = salary?.period;
  const quoteKey = `${employeeId}:${period}:${paymentDate}`;
  const useDatedQuote = Boolean(employeeId && period && paymentDate !== today);
  const dateBalance = useDatedQuote ? datedQuote?.key === quoteKey ? datedQuote.balance : undefined : balance;
  const quoteError = useDatedQuote && datedQuote?.key === quoteKey ? datedQuote.error : undefined;
  const quotePending = useDatedQuote && datedQuote?.key !== quoteKey;
  const pendingPaise = serverLimit?.key === quoteKey ? serverLimit.payablePaise : salaryCashAvailable(dateBalance);
  const automaticOffsetPaise = dateBalance?.automaticAdvanceOffsetPaise ?? 0;
  const amount = advance ? advanceAmount : salaryAmount;
  const setAmount = advance ? setAdvanceAmount : setSalaryAmount;
  const numericAmount = Number(amount);
  const validAdvance = advance && numericAmount > 0 && Number.isSafeInteger(Math.round(numericAmount * 100));
  const validSalary = !advance && /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(amount);
  const cash = validAdvance ? rupeesToPaise(numericAmount) : validSalary ? rupeesToPaise(amount.replace(/^\./, "0.")) : 0;
  const excess = !advance && !quotePending && !quoteError ? Math.max(0, cash - pendingPaise) : 0;
  const salaryAmountInvalid = !advance && (quotePending || Boolean(quoteError) || cash <= 0 || excess > 0);
  const amountNotice = `${fieldId}-amount-notice`;

  useEffect(() => {
    if (!employeeId || !period || !useDatedQuote || advance) return;
    const controller = new AbortController();
    const params = salaryPeriodQuery(period);
    params.set("employeeId", employeeId);
    params.set("paymentDate", paymentDate);
    params.set("balancesOnly", "1");
    api<ManualPaymentData>(`/employee-payments?${params}`, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setDatedQuote({ key: quoteKey, balance: result.employees[0] });
    }).catch(failure => {
      if (!controller.signal.aborted) setDatedQuote({ key: quoteKey,
        error: failure instanceof Error ? failure.message : "Unable to check salary for this date." });
    });
    return () => controller.abort();
  }, [advance, employeeId, paymentDate, period, quoteKey, useDatedQuote]);

  function showPaymentError(failure: unknown) {
    const details = failure instanceof ApiClientError && failure.code === "SALARY_BALANCE_EXCEEDED"
      ? failure.details as { payablePaise?: number } | undefined : undefined;
    if (!advance && typeof details?.payablePaise === "number") {
      setServerLimit({ key: quoteKey, payablePaise: details.payablePaise });
    } else setError(failure instanceof Error ? failure.message : "Unable to record payment.");
  }

  function employeePayment(payment: PaymentRequest, confirmationToken?: string) {
    const [salaryYear, salaryMonth] = period?.split("-").map(Number) ?? [];
    return { ...payment, employeeId, salaryYear, salaryMonth, paymentKind: kind, confirmationToken };
  }

  async function record(payment: PaymentRequest, confirmationToken?: string) {
    if (running.current || disabled || (popup && recorded.current)) return;
    running.current = true;
    setSaving(true);
    onBusy(true);
    setError("");
    try {
      if ("advanceEmployeeId" in props) {
        await api(`/payroll/employees/${props.advanceEmployeeId}/salary-advances`, {
          method: "POST", body: JSON.stringify(payment),
        });
      } else {
        await api("/employee-payments", { method: "POST", body: JSON.stringify(employeePayment(payment, confirmationToken)) });
      }
      window.dispatchEvent(new Event("tavattam:balance-updated"));
      if (salary && !advance) window.dispatchEvent(new Event("tavattam:employee-salary-settled"));
      recorded.current = true;
      onSaved({ kind, amountPaise: payment.amountPaise, paymentDate: payment.paymentDate, paymentMode: payment.paymentMode });
    } catch (failure) {
      showPaymentError(failure);
    } finally {
      running.current = false;
      setSaving(false);
      onBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current || disabled || salaryAmountInvalid || (popup && recorded.current) || cash <= 0) return;
    const form = new FormData(event.currentTarget);
    if (!requestKey.current) requestKey.current = crypto.randomUUID();
    const payment = {
      amountPaise: cash, paymentDate, paymentMode: method,
      reference: String(form.get("reference") ?? ""), notes: String(form.get("notes") ?? ""), idempotencyKey: requestKey.current,
    };
    if (advance) {
      await record(payment);
      return;
    }
    running.current = true;
    setReviewing(true);
    onBusy(true);
    setError("");
    try {
      const review = await api<SalaryPaymentReview>("/employee-payments/confirmation", {
        method: "POST", body: JSON.stringify(employeePayment(payment)),
      });
      running.current = false;
      setReviewing(false);
      onBusy(false);
      await record(payment, review.token);
    } catch (failure) {
      showPaymentError(failure);
    } finally {
      running.current = false;
      setReviewing(false);
      onBusy(false);
    }
  }

  const action = <Button type="submit" disabled={disabled || saving || reviewing || salaryAmountInvalid}>
    {saving && popup && <Loader2 size={16} className="animate-spin" />}
    {saving || reviewing ? "Recording…" : !advance ? "Record Salary Payment" : popup ? "Record Advance" : "Record Payment"}
  </Button>;
  return <>
    <form className={popup ? "flex min-h-0 flex-1 flex-col" : "space-y-3"} onSubmit={(event) => void submit(event)}>
      <div className={popup ? "min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 [scrollbar-gutter:stable] sm:px-6" : "space-y-3"}>
      {children}
      {error && <ErrorNotice message={error} />}
      <fieldset disabled={saving || reviewing || disabled} className="space-y-3">
        {balance && <div className="flex flex-wrap gap-2">
          {(["SALARY", "ADVANCE"] as const).map((option) => (
            <Button key={option} type="button" variant={kind === option ? "primary" : "secondary"}
              aria-pressed={kind === option}
              onClick={() => {
                setKind(option);
                setError("");
              }}>{option === "SALARY" ? "Salary Payment" : "Advance Payment"}</Button>
          ))}
        </div>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor={`${fieldId}-method`} className="mb-1 block text-sm">Payment method</label>
            <ModernSelect id={`${fieldId}-method`} value={method} disabled={saving} placeholder="Select payment method"
              options={Object.entries(manualPaymentMethods).map(([value, label]) => ({ value, label }))}
              onChange={(value) => setMethod(value as keyof typeof manualPaymentMethods)} />
          </div>
          <div className="min-w-0">
            <label htmlFor={`${fieldId}-date-range-trigger`} className="mb-1 block text-sm">Payment date</label>
            <div className="[&_button[aria-haspopup=dialog]]:h-10 [&_button[aria-haspopup=dialog]]:flex-1">
              <TaskDateRangeControls idPrefix={fieldId} fromDate={paymentDate} toDate={paymentDate} maxDate={today}
                minDate="2000-01-01" todayDate={today} singleDate disabled={saving} onChangeRange={(date) => {
                  if (date === paymentDate) return;
                  setDatedQuote(undefined);
                  setServerLimit(undefined);
                  setError("");
                  setPaymentDate(date);
                }} />
            </div>
          </div>
          <div className="min-w-0">
            <label htmlFor={`${fieldId}-amount`} className="text-sm">Amount paid (₹)</label>
            <Input id={`${fieldId}-amount`} className="mt-1" name="amount" type="number" min="0.01" step="0.01" required
              aria-invalid={excess > 0 || undefined} aria-describedby={!advance && (excess > 0 || quotePending || quoteError) ? amountNotice : undefined}
              value={amount} onChange={(event) => setAmount(event.target.value)} />
            {!advance && excess > 0 && <p id={amountNotice} className="mt-1 text-xs text-red-700" role="alert">
              {formatCurrencyInr(excess)} exceeds the eligible salary. Use Advance Payment for the excess.
            </p>}
            {!advance && quotePending && <p id={amountNotice} className="mt-1 text-xs text-slate-600" role="status">Checking eligible salary…</p>}
            {!advance && quoteError && <p id={amountNotice} className="mt-1 text-xs text-red-700" role="alert">{quoteError}</p>}
          </div>
          <label className="text-sm">Reference
            <Input className="mt-1" name="reference" maxLength={120} />
          </label>
          <label className={popup ? "text-sm sm:col-span-2" : "text-sm"}>Remarks
            {popup ? <textarea className="field mt-1 min-h-16 w-full resize-y" name="notes" rows={2} maxLength={1000} />
              : <Input className="mt-1" name="notes" maxLength={balance ? 1000 : 500} />}
          </label>
        </div>
        {Boolean(balance?.settlementReconciliationRequired) &&
          <p className="text-xs text-amber-800">Reconcile the earlier unallocated salary payment before settling these dates.</p>}
        {!advance && balance?.fineRecoveryEnd && <p className="text-xs text-slate-600">This balance must be settled in one payment.</p>}
        {!advance && automaticOffsetPaise > 0 && <p className="text-xs text-slate-600">Includes an automatic advance offset of {formatCurrencyInr(automaticOffsetPaise)}.</p>}
        {!popup && <div className="flex justify-end">{action}</div>}
      </fieldset>
      </div>
      {popup && <div className="flex shrink-0 justify-end border-t border-slate-200 bg-white px-5 py-3 sm:px-6">{action}</div>}
    </form>
  </>;
}
