import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2 } from "lucide-react";
import { formatCurrencyInr, getKolkataTodayIso, rupeesToPaise } from "@tavattam/shared";
import { api } from "../lib/api";
import { formatRangeDisplayDate } from "../lib/dates";
import { ModernSelect } from "../pages/NewProjectPage";
import { TaskDateRangeControls } from "./TaskDateRangeControls";
import { Button, Dialog, ErrorNotice, Input } from "./ui";

const paymentMethods = [
  { value: "BANK_TRANSFER", label: "Bank Transfer" },
  { value: "UPI", label: "UPI" },
  { value: "CASH", label: "Cash" },
  { value: "CHEQUE", label: "Cheque" },
  { value: "OTHER", label: "Other" },
];

type SettlementQuote = {
  vendorName: string;
  totalInvoicedPaise: number;
  totalPaidPaise: number;
  outstandingPaise: number;
  availablePaise: number;
  walletLabel: string;
};

type SettlementReceipt = SettlementQuote & {
  payment: { id: string; amountPaise: number; paymentDate: string; paymentMode: string };
};

export function VendorSettlementDialog({ vendor, onClose, onPaid }: {
  vendor: { id: string; name: string };
  onClose: () => void;
  onPaid: () => void;
}) {
  const today = getKolkataTodayIso();
  const [paymentDate, setPaymentDate] = useState(today);
  const [paymentMode, setPaymentMode] = useState("BANK_TRANSFER");
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [loadedQuote, setLoadedQuote] = useState<{ date: string; data: SettlementQuote }>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<SettlementReceipt>();
  const amountEdited = useRef(false);
  const inFlight = useRef(false);
  const requestKey = useRef<{ payload: string; id: string }>();
  const endpoint = `/vendors/${vendor.id}/settlement`;
  const quote = loadedQuote?.date === paymentDate ? loadedQuote.data : undefined;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void api<SettlementQuote>(`${endpoint}?paymentDate=${paymentDate}`, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        setLoadedQuote({ date: paymentDate, data });
        if (!amountEdited.current) setAmount((data.outstandingPaise / 100).toFixed(2));
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load vendor balance.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint, paymentDate]);

  let amountPaise = 0;
  try { amountPaise = rupeesToPaise(amount); } catch { /* An incomplete amount is invalid until corrected. */ }
  const validationMessage = !quote || loading ? "" :
    amountPaise > quote.outstandingPaise ? "Payment exceeds the outstanding balance." :
    amountPaise > quote.availablePaise ? `Insufficient funds in the ${quote.walletLabel}.` : "";

  const recordPayment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!quote || loading || inFlight.current || amountPaise <= 0 || validationMessage) return;
    const input = { paymentDate, paymentMode, amountPaise, notes: notes.trim() };
    const payload = JSON.stringify(input);
    if (requestKey.current?.payload !== payload) requestKey.current = { payload, id: crypto.randomUUID() };
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await api<SettlementReceipt>(endpoint, {
        method: "POST",
        body: JSON.stringify({ ...input, idempotencyKey: requestKey.current.id }),
      });
      setReceipt(result);
      onPaid();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to record the payment.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const close = () => { if (!inFlight.current) onClose(); };

  return (
    <Dialog open title="Settle Payment" onClose={close} className="w-[min(36rem,calc(100%-2rem))]">
      {receipt ? (
        <div className="space-y-4">
          <div className="space-y-4 rounded-xl border border-slate-200 p-4">
            <div className="flex items-center gap-3" role="status">
              <CheckCircle2 className="text-emerald-600" size={30} aria-hidden="true" />
              <div>
                <h3 className="text-lg font-semibold">Payment Successful</h3>
                <p className="text-sm text-slate-600">{formatCurrencyInr(receipt.payment.amountPaise)} · Vendor Payment</p>
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-xs text-slate-600">Vendor</dt><dd>{receipt.vendorName}</dd></div>
              <div><dt className="text-xs text-slate-600">Payment Method</dt><dd>{paymentMethods.find(method => method.value === receipt.payment.paymentMode)?.label}</dd></div>
              <div><dt className="text-xs text-slate-600">Payment Date</dt><dd>{formatRangeDisplayDate(receipt.payment.paymentDate)}</dd></div>
              <div><dt className="text-xs text-slate-600">Outstanding Balance</dt><dd>{formatCurrencyInr(receipt.outstandingPaise)}</dd></div>
            </dl>
          </div>
          <div className="flex justify-end border-t border-slate-200 pt-3"><Button onClick={close}>Done</Button></div>
        </div>
      ) : (
        <form onSubmit={recordPayment} className="space-y-4">
          <h3 className="text-sm font-semibold">{vendor.name}</h3>
          {quote && <>
            <dl className="grid grid-cols-3 gap-2">
              {[
                { label: "Total Invoiced", amount: quote.totalInvoicedPaise },
                { label: "Total Paid", amount: quote.totalPaidPaise },
                { label: "Outstanding Balance", amount: quote.outstandingPaise },
              ].map(item => (
                <div key={item.label} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <dt className="text-xs text-slate-600">{item.label}</dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums">{formatCurrencyInr(item.amount)}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-slate-600">Available {quote.walletLabel}: <strong>{formatCurrencyInr(quote.availablePaise)}</strong></p>
          </>}
          {loading && <p role="status" className="text-xs text-slate-600">Loading balance…</p>}
          {error && <ErrorNotice message={error} />}
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <label htmlFor="vendor-settlement-date-range-trigger" className="block text-xs font-semibold text-slate-600">Payment Date</label>
              <TaskDateRangeControls idPrefix="vendor-settlement" fromDate={paymentDate} toDate={paymentDate}
                maxDate={today} todayDate={today} singleDate disabled={saving}
                onChangeRange={setPaymentDate} />
            </div>
            <div className="min-w-0 space-y-1">
              <label htmlFor="vendor-settlement-method" className="block text-xs font-semibold text-slate-600">Payment Method</label>
              <ModernSelect id="vendor-settlement-method" placeholder="Select payment method" value={paymentMode}
                onChange={setPaymentMode} options={paymentMethods} disabled={saving} />
            </div>
            <div className="min-w-0 space-y-1 sm:col-span-2">
              <label htmlFor="vendor-settlement-amount" className="block text-xs font-semibold text-slate-600">Amount</label>
              <Input id="vendor-settlement-amount" inputMode="decimal" required value={amount} disabled={saving}
                onChange={event => { amountEdited.current = true; setAmount(event.target.value); }} />
              {validationMessage && <p role="alert" className="text-xs text-rose-700">{validationMessage}</p>}
            </div>
            <div className="min-w-0 space-y-1 sm:col-span-2">
              <label htmlFor="vendor-settlement-notes" className="block text-xs font-semibold text-slate-600">Notes <span className="font-normal">(optional)</span></label>
              <Input id="vendor-settlement-notes" value={notes} onChange={event => setNotes(event.target.value)}
                maxLength={1000} disabled={saving} />
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
            <Button variant="secondary" type="button" onClick={close} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={saving || loading || !quote || amountPaise <= 0 || Boolean(validationMessage)}>
              {saving ? "Recording…" : "Record Payment"}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
