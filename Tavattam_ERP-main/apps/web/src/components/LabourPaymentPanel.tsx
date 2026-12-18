import { CheckCircle2, Loader2, Wallet } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { formatCurrencyInr, getKolkataTodayIso, rupeesToPaise, type LabourPaymentInput, type LabourWagePaymentReview } from "@tavattam/shared";
import { useAuth } from "../auth";
import { api } from "../lib/api";
import { formatRangeDisplayDate } from "../lib/dates";
import { ModernSelect } from "../pages/NewProjectPage";
import { manualPaymentMethods } from "./attendance/ManualEmployeePaymentForm";
import { TaskDateRangeControls } from "./TaskDateRangeControls";
import { Button, ErrorNotice, Input } from "./ui";

const labourPaymentMethods = { ...manualPaymentMethods, UPI: "UPI" };

export function labourRunningBalanceLabel(paise: number) {
  return paise > 0 ? "Wages Payable" : paise < 0 ? "Advance Outstanding" : "Settled";
}

const footerClass = "flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-white px-5 py-3 sm:px-6";

interface FinancialAccount {
  id: string;
  name: string;
  holderType: string;
  holderEmployeeId?: string | null;
  availablePaise: number;
}

export function LabourPaymentPanel({ labourId, name, onDone, onViewStatement, onSaved, onBusy, userRole, revision = 0 }: {
  labourId: string;
  name: string;
  onDone?: () => void;
  onViewStatement?: (date: string) => void;
  onSaved: () => void;
  onBusy?: (busy: boolean) => void;
  userRole?: string;
  revision?: number;
}) {
  const { user } = useAuth();
  const role = userRole || user?.role;
  const isAdmin = role === "SUPER_ADMIN" || role === "ADMIN" || role === "OWNER";
  const [paymentFunding, setPaymentFunding] = useState<{ accounts: FinancialAccount[]; commonWallet: boolean; expenseOnly: boolean }>();
  const paymentBusy = useRef(false);
  const paymentDateId = useId();
  const paymentKey = useRef<string>();
  const [payPaymentType, setPayPaymentType] = useState<"WAGE" | "ADVANCE">("WAGE");
  const [payAmountRupees, setPayAmountRupees] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [payOption, setPayOption] = useState<keyof typeof labourPaymentMethods>("UPI");
  const [paymentDate, setPaymentDate] = useState(getKolkataTodayIso);
  const [paymentQuote, setPaymentQuote] = useState<{ key: string; balance?: LabourWagePaymentReview; error?: string }>();
  const [payReceipt, setPayReceipt] = useState<{ payment: LabourPaymentInput; expectedNet?: number }>();
  const [paymentRevision, setPaymentRevision] = useState(0);
  const [paySubmitting, setPaySubmitting] = useState(false);
  const [payError, setPayError] = useState("");
  const paymentPath = "/projects/ALL/labour-payments";
  const quoteQuery = new URLSearchParams({ labourId, paymentDate }).toString();
  const quotePath = `${paymentPath}/quote?${quoteQuery}`;
  const quoteKey = `${quotePath}:${revision}:${paymentRevision}`;
  const currentQuote = paymentQuote?.key === quoteKey ? paymentQuote : undefined;

  useEffect(() => {
    const controller = new AbortController();
    api<LabourWagePaymentReview>(quotePath, { signal: controller.signal }).then(balance => {
      if (!controller.signal.aborted) setPaymentQuote({ key: quoteKey, balance });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setPaymentQuote({ key: quoteKey, error: error instanceof Error ? error.message : "Could not load eligible wages." });
    });
    return () => controller.abort();
  }, [quotePath, quoteKey]);

  useEffect(() => {
    const controller = new AbortController();
    api<{ accounts?: any[]; items?: any[]; usesCommonCompanyWallet?: boolean; expenseOnly?: boolean }>(
      "/projects/ALL/financial-accounts", { signal: controller.signal },
    ).then(result => {
      if (controller.signal.aborted) return;
      setPaymentFunding({
        expenseOnly: Boolean(result.expenseOnly),
        commonWallet: Boolean(result.usesCommonCompanyWallet),
        accounts: (result.accounts ?? result.items ?? []).map(account => ({
          id: account.id, name: account.name, holderType: account.holderType ?? account.holder_type,
          holderEmployeeId: account.holderEmployeeId ?? account.holder_employee_id,
          availablePaise: Number(account.availablePaise ?? account.available_paise ?? 0),
        })),
      });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setPayError(error instanceof Error ? error.message : "Could not load payment funds.");
    });
    return () => controller.abort();
  }, [paymentRevision]);


  async function recordLabourPayment(payment: LabourPaymentInput) {
    await api(paymentPath, { method: "POST", body: JSON.stringify(payment) });
    setPayReceipt({ payment, expectedNet: quote ? quote.runningBalancePaise - payment.amountPaise : undefined });
    setPaymentRevision(revision => revision + 1);
    window.dispatchEvent(new Event("tavattam:balance-updated"));
    onSaved();
  }

  async function runPaymentAction(action: () => Promise<void>) {
    if (paymentBusy.current || payReceipt) return;
    paymentBusy.current = true;
    setPaySubmitting(true);
    onBusy?.(true);
    setPayError("");
    try {
      await action();
    } catch (error) {
      setPayError(error instanceof Error ? error.message : "Could not record the payment.");
      setPaymentRevision(revision => revision + 1);
    } finally {
      paymentBusy.current = false;
      setPaySubmitting(false);
      onBusy?.(false);
    }
  }

  const handlePaymentSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!labourId || paymentInvalid) return;
    const payment: LabourPaymentInput = {
      labourId, amountPaise: modalAmountPaise, paymentDate, paymentKind: payPaymentType,
      paymentMode: payOption, fundingSource: "FINANCIAL_ACCOUNT",
      reference: "",
      notes: payNotes.trim(),
      projectAllocations: [], idempotencyKey: paymentKey.current ??= crypto.randomUUID(),
    };
    void runPaymentAction(async () => {
      if (payment.paymentKind === "ADVANCE") {
        await recordLabourPayment(payment);
        return;
      }
      const { token } = await api<LabourWagePaymentReview>(`${quotePath}&amountPaise=${payment.amountPaise}`);
      if (!token) throw new Error("Could not validate the wage payment.");
      await recordLabourPayment({ ...payment, confirmationToken: token });
    });
  };

  const validAmountFormat = /^\d+(?:\.\d{0,2})?$/.test(payAmountRupees);
  const modalAmountPaise = validAmountFormat ? rupeesToPaise(payAmountRupees) : 0;
  const funding = paymentFunding;
  const payerHolderType = isAdmin ? "COMPANY" : "EMPLOYEE";
  const eligibleAccounts = (funding?.accounts ?? []).filter(account => account.holderType === payerHolderType);
  const availablePayerBalancePaise = eligibleAccounts.reduce((sum, account) => sum + account.availablePaise, 0);
  const payablePaise = currentQuote?.balance?.netPayablePaise;
  const currentExcessPaise = payablePaise === undefined ? 0 : Math.max(0, modalAmountPaise - payablePaise);
  const settleWithoutCash = payPaymentType === "WAGE" && currentQuote?.balance?.canSettleWithoutCash
    && (!payAmountRupees || (validAmountFormat && modalAmountPaise === 0));
  const paymentInvalid = !paymentDate || !Number.isSafeInteger(modalAmountPaise) || (!settleWithoutCash && modalAmountPaise <= 0)
    || (payPaymentType === "WAGE" && (payablePaise === undefined || currentExcessPaise > 0))
    || (!funding?.expenseOnly && modalAmountPaise > availablePayerBalancePaise);
  const quote = currentQuote?.balance;
  const netBalance = quote?.runningBalancePaise ?? payReceipt?.expectedNet ?? 0;
  const netTone = netBalance > 0 ? "border-emerald-100 bg-emerald-50 text-emerald-900"
    : netBalance < 0 ? "border-rose-100 bg-rose-50 text-rose-900" : "border-slate-200 bg-slate-50 text-slate-800";

  function clearReceipt() {
    setPayReceipt(undefined);
    setPayAmountRupees("");
    setPayNotes("");
    paymentKey.current = undefined;
  }

  return <>
          {payReceipt ? <>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-6">
              <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-slate-200 p-5">
                <div className="flex items-center gap-3" role="status">
                  <CheckCircle2 className="text-emerald-600" size={30} aria-hidden="true" />
                  <div>
                    <h3 className="text-lg font-semibold">Payment Successful</h3>
                    <p className="text-sm text-slate-600">{formatCurrencyInr(payReceipt.payment.amountPaise)} · {payReceipt.payment.paymentKind === "WAGE" ? "Wage Payment" : "Advance Payment"}</p>
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div><dt className="text-xs text-slate-600">Labourer</dt><dd>{name}</dd></div>
                  <div><dt className="text-xs text-slate-600">Payment method</dt>
                    <dd>{labourPaymentMethods[payReceipt.payment.paymentMode as keyof typeof labourPaymentMethods]}</dd></div>
                  <div><dt className="text-xs text-slate-600">Payment date</dt><dd>{formatRangeDisplayDate(payReceipt.payment.paymentDate)}</dd></div>
                </dl>
                {(quote || payReceipt.expectedNet !== undefined) && <dl className={`rounded-lg border px-3 py-2.5 ${netTone}`}>
                  <dt className="text-xs font-medium opacity-80">Updated net labour balance</dt>
                  <dd className="mt-1 text-base font-semibold tabular-nums">{formatCurrencyInr(netBalance)}</dd>
                  <dd className="mt-0.5 text-xs">{labourRunningBalanceLabel(netBalance)}</dd>
                </dl>}
              </div>
            </div>
            <div className={footerClass}>
              <Button variant="secondary" onClick={onDone ?? clearReceipt}>Done</Button>
              {onViewStatement && <Button onClick={() => {
                clearReceipt();
                onViewStatement(payReceipt.payment.paymentDate);
              }}>View Statement</Button>}
            </div>
          </> : <form onSubmit={handlePaymentSubmit} className="flex min-h-0 flex-1 flex-col">
            <div data-employee-scroll className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 [scrollbar-gutter:stable] sm:px-6">
              {quote && <dl className="grid grid-cols-2 gap-2 lg:grid-cols-5">
                {([
                  ["Gross labour wages", quote.grossEarnedPaise ?? quote.earnedPaise + (quote.fineDeductionPaise ?? 0)],
                  ["Fine deduction", -(quote.fineDeductionPaise ?? 0)],
                  ["Wages paid", quote.wagesPaidPaise],
                  ["Eligible wages", quote.netPayablePaise],
                  ["Advances paid", quote.advancesPaidPaise],
                ] as const).map(([label, amount]) => <div key={label} className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-slate-900">
                  <dt className="text-xs font-medium opacity-80">{label}</dt>
                  <dd className="mt-1 text-base font-semibold tabular-nums">{formatCurrencyInr(amount)}</dd>
                </div>)}
                <div className={`col-span-2 rounded-lg border px-3 py-2.5 lg:col-span-1 ${netTone}`}>
                  <dt className="text-xs font-medium opacity-80">Net labour balance</dt>
                  <dd className="mt-1 text-base font-semibold tabular-nums">{formatCurrencyInr(netBalance)}</dd>
                  <dd className="mt-0.5 text-xs">{labourRunningBalanceLabel(netBalance)}</dd>
                </div>
              </dl>}
              {quote && (quote.pendingFinePaise ?? 0) > 0 && <p className="text-xs text-amber-800" role="status">
                {formatCurrencyInr(quote.pendingFinePaise ?? 0)} of recorded fines is outside the permitted deduction limit and is not included in payable wages.
              </p>}
              {funding && !funding.expenseOnly && <p className="flex items-center gap-1 text-xs text-emerald-800">
                <Wallet size={13} /> {payerHolderType === "EMPLOYEE" ? "Employee Wallet" : funding.commonWallet ? "Company Wallet" : "Company Vault"} · {formatCurrencyInr(availablePayerBalancePaise)}
              </p>}
              {currentQuote?.error && <ErrorNotice message={currentQuote.error} />}
              {payError && <ErrorNotice message={payError} />}
              <fieldset disabled={paySubmitting} className="space-y-3">
                <div role="group" aria-label="Payment type" className="flex flex-wrap gap-2">
                  {(["WAGE", "ADVANCE"] as const).map(option => <Button key={option} type="button"
                    variant={payPaymentType === option ? "primary" : "secondary"} aria-pressed={payPaymentType === option}
                    onClick={() => {
                      if (payPaymentType === option) return;
                      setPayPaymentType(option);
                      setPayAmountRupees("");
                      setPayNotes("");
                      setPayError("");
                    }}>{option === "WAGE" ? "Wage Payment" : "Advance Payment"}</Button>)}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label htmlFor={`${paymentDateId}-date-range-trigger`} className="mb-1 block text-sm">Payment Date</label>
                    <div className="[&_button[aria-haspopup=dialog]]:h-10 [&_button[aria-haspopup=dialog]]:flex-1">
                      <TaskDateRangeControls idPrefix={paymentDateId} fromDate={paymentDate} toDate={paymentDate}
                        todayDate={getKolkataTodayIso()} maxDate={getKolkataTodayIso()} minDate="2000-01-01" singleDate
                        disabled={paySubmitting} onChangeRange={date => { setPaymentDate(date); setPayError(""); }} />
                    </div>
                  </div>
                  <div className="min-w-0">
                    <label htmlFor={`${paymentDateId}-method`} className="mb-1 block text-sm">Payment Method</label>
                    <ModernSelect id={`${paymentDateId}-method`} value={payOption} disabled={paySubmitting} placeholder="Select payment method"
                      options={Object.entries(labourPaymentMethods).map(([value, label]) => ({ value, label }))}
                      onChange={value => setPayOption(value as keyof typeof labourPaymentMethods)} />
                  </div>
                  <div className="min-w-0 sm:col-span-2">
                    <label htmlFor={`${paymentDateId}-amount`} className="mb-1 block text-sm">Amount (₹)</label>
                    <Input id={`${paymentDateId}-amount`} type="number" step="0.01"
                      min={settleWithoutCash ? "0" : "0.01"} required={!settleWithoutCash} value={payAmountRupees}
                      onChange={event => { setPayAmountRupees(event.target.value); setPayError(""); }}
                      placeholder="Enter amount in ₹" aria-invalid={currentExcessPaise > 0 || undefined} />
                    {payAmountRupees && !validAmountFormat && (
                      <p className="mt-1 text-xs text-rose-700">Enter a positive amount with up to two decimal places.</p>
                    )}
                    {payPaymentType === "WAGE" && currentExcessPaise > 0 && (
                      <p className="mt-1 text-xs text-rose-700" role="status">This exceeds payable wages by {formatCurrencyInr(currentExcessPaise)}. Use Advance Payment for the excess.</p>
                    )}
                    {modalAmountPaise > availablePayerBalancePaise && funding && !funding.expenseOnly && (
                      <p className="mt-1 text-xs text-rose-700">The funding wallet has insufficient funds.</p>
                    )}
                  </div>
                  <label className="text-sm sm:col-span-2">Notes (optional)
                    <textarea className="field mt-1 min-h-16 w-full resize-y" name="notes" rows={2} maxLength={1000}
                      value={payNotes} onChange={event => setPayNotes(event.target.value)} />
                  </label>
                </div>
                {payPaymentType === "WAGE" && quote?.projects.some(project => project.requiresReconciliation) &&
                  <p className="text-xs text-amber-800">Historical wage settlements need reconciliation on some projects.</p>}
              </fieldset>
            </div>
            <div className={footerClass}>
              {onDone && <Button type="button" variant="secondary" disabled={paySubmitting} onClick={onDone}>Cancel</Button>}
              <Button type="submit" disabled={paySubmitting || paymentInvalid}>
                {paySubmitting && <Loader2 size={16} className="animate-spin" />}
                {paySubmitting ? "Processing…" : payPaymentType === "WAGE" ? "Record Payment" : "Record Advance"}
              </Button>
            </div>
          </form>}
  </>;
}
