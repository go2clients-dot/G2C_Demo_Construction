import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatCurrencyInr, getKolkataTodayIso, rupeesToPaise } from "@tavattam/shared";
import { z } from "zod";
import { PaymentSuccessNotice } from "../../components/attendance/ManualEmployeeSalaryPanels";
import { Button, Dialog, ErrorNotice, Input } from "../../components/ui";
import { api } from "../../lib/api";
import { payrollPaymentStorageKey, readPendingPayrollPayment } from "../../lib/payroll-payment-retry";

export const maxBulkSalaryEmployees = 20;
export const bulkPaymentStorageKey = (userId: string) => `tavattam:payroll:bulk-payment:${userId}`;

const methods = { BANK_TRANSFER: "Bank transfer", UPI: "UPI", CASH: "Cash", CHEQUE: "Cheque" } as const;
const batchSchema = z.object({
  batchKey: z.uuid(), date: z.iso.date(), paymentMode: z.enum(["BANK_TRANSFER", "UPI", "CASH", "CHEQUE"]), notes: z.string(),
  payments: z.array(z.object({ employeeId: z.string(), amountPaise: z.number().int().positive() })).min(1).max(maxBulkSalaryEmployees),
});
type Batch = z.infer<typeof batchSchema>;
type Receipt = { employeeId: string; status: "RECORDED" | "FAILED" | "UNCONFIRMED"; message?: string };
export type BulkSalaryEmployee = { id: string; name: string; payablePaise: number };
type SavedBatch = { batch: Batch; employees: BulkSalaryEmployee[] };
type Quote = { payablePaise: number; error?: string };
const money = formatCurrencyInr;

function loadBatch(storageKey: string): SavedBatch | undefined {
  const raw = localStorage.getItem(storageKey);
  if (!raw) return undefined;
  const value = JSON.parse(raw);
  const batch = batchSchema.parse(value.batch ?? value);
  const employees = z.array(z.object({ id: z.string(), name: z.string(), payablePaise: z.number().int().nonnegative() }))
    .parse(value.employees ?? []);
  return { batch, employees };
}

function parseAmount(value: string) {
  return /^\d+(?:\.\d{0,2})?$/.test(value) ? rupeesToPaise(value) : 0;
}

export function BusinessPayrollBulkPayment({ employees, directory, userId, wallet, onClose, onRecorded, onSavedBatchChange }: {
  employees: BulkSalaryEmployee[]; directory: { id: string; name: string }[]; userId: string; wallet: number | null;
  onClose: () => void; onRecorded: () => void; onSavedBatchChange: (saved: boolean) => void;
}) {
  const storageKey = bulkPaymentStorageKey(userId);
  const today = getKolkataTodayIso();
  const [date, setDate] = useState(today);
  const [method, setMethod] = useState<Batch["paymentMode"]>("BANK_TRANSFER");
  const [notes, setNotes] = useState("");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [quoteResult, setQuoteResult] = useState<{ date: string; quotes: Record<string, Quote> }>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SavedBatch>();
  const [restoring, setRestoring] = useState(true);
  const [receipts, setReceipts] = useState<Receipt[]>();
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const running = useRef(false);
  const batch = saved?.batch;
  const quotes = quoteResult?.date === date ? quoteResult.quotes : {};
  const loading = !batch && date !== today && Boolean(date) && date <= today && quoteResult?.date !== date;

  useEffect(() => {
    try {
      setSaved(loadBatch(storageKey));
    } catch {
      setStorageError("The saved batch could not be read. Review recorded payments before creating another batch.");
    } finally {
      setRestoring(false);
    }
  }, [storageKey]);

  useEffect(() => {
    if (batch || !date || date > today || date === today || !employees.length) return;
    const controller = new AbortController();
    void Promise.all(employees.map(async employee => {
      try {
        const quote = await api<{ payablePaise: number }>(
          `/employee-salary/${encodeURIComponent(employee.id)}/quote?date=${date}`, { signal: controller.signal });
        return [employee.id, quote] as const;
      } catch (cause) {
        return [employee.id, { payablePaise: 0, error: cause instanceof Error ? cause.message : "Could not quote salary." }] as const;
      }
    })).then(items => {
      if (!controller.signal.aborted) setQuoteResult({ date, quotes: Object.fromEntries(items) });
    });
    return () => controller.abort();
  }, [batch, date, employees, today]);

  const rows = batch ? batch.payments.map(item => {
    const employee = saved?.employees.find(row => row.id === item.employeeId);
    return { id: item.employeeId, name: employee?.name ?? directory.find(row => row.id === item.employeeId)?.name ?? item.employeeId,
      outstanding: employee?.payablePaise ?? null, amountPaise: item.amountPaise, amount: "", error: undefined };
  }) : employees.map(employee => {
    const outstanding = date === today ? employee.payablePaise : quotes[employee.id]?.payablePaise;
    const amount = amounts[employee.id] ?? (outstanding == null ? "" : (outstanding / 100).toFixed(2));
    return { id: employee.id, name: employee.name, outstanding: outstanding ?? null, amount, amountPaise: parseAmount(amount),
      error: quotes[employee.id]?.error };
  });

  const total = rows.reduce((sum, row) => sum + row.amountPaise, 0);
  const invalid = rows.some(row => row.amountPaise <= 0 || row.amountPaise > (row.outstanding ?? 0));
  const insufficient = wallet == null || total > wallet;
  const canPay = !restoring && !loading && !busy && !storageError && Boolean(date) && date <= today && rows.length > 0 && !insufficient && !invalid;
  const confirmed = Boolean(receipts && batch && receipts.length === batch.payments.length &&
    receipts.every(receipt => receipt.status !== "UNCONFIRMED"));
  const recorded = receipts?.filter(receipt => receipt.status === "RECORDED").length ?? 0;
  const failed = receipts?.filter(receipt => receipt.status === "FAILED").length ?? 0;
  const unconfirmed = receipts?.filter(receipt => receipt.status === "UNCONFIRMED").length ?? 0;
  const allRecorded = confirmed && recorded === batch?.payments.length;
  const paid = rows.reduce((sum, row) =>
    sum + (receipts?.some(receipt => receipt.employeeId === row.id && receipt.status === "RECORDED") ? row.amountPaise : 0), 0);

  async function send(input: Batch) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await api<{ results: Receipt[] }>("/employee-salary/bulk/payments", { method: "POST", body: JSON.stringify(input) });
      setReceipts(response.results);
      if (response.results.some(item => item.status === "RECORDED")) onRecorded();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The outcome could not be confirmed. Retry the saved batch.");
      onRecorded();
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canPay || batch || running.current) return;
    try {
      if (readPendingPayrollPayment(localStorage, payrollPaymentStorageKey(userId))) {
        setError("Resolve the saved individual payment before recording a bulk payment.");
        return;
      }
      const existing = loadBatch(storageKey);
      if (existing) {
        setSaved(existing);
        onSavedBatchChange(true);
        return;
      }
      const input = batchSchema.parse({ batchKey: crypto.randomUUID(), date, paymentMode: method, notes,
        payments: rows.map(row => ({ employeeId: row.id, amountPaise: row.amountPaise })) });
      const stored: SavedBatch = { batch: input, employees: rows.map(row => ({
        id: row.id, name: row.name, payablePaise: row.outstanding!,
      })) };
      localStorage.setItem(storageKey, JSON.stringify(stored));
      setSaved(stored);
      onSavedBatchChange(true);
      void send(input);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this payment batch.");
    }
  }

  function finish() {
    try {
      if (loadBatch(storageKey)?.batch.batchKey === batch?.batchKey) localStorage.removeItem(storageKey);
      onSavedBatchChange(Boolean(localStorage.getItem(storageKey)));
      onClose();
    } catch {
      setError("The payment was recorded. Keep this batch until its saved request can be cleared.");
    }
  }

  const summary = <p className="text-sm text-slate-600">{recorded} recorded · {failed} failed · {unconfirmed} unconfirmed · {money(paid)} paid</p>;

  return <Dialog open title="Bulk Salary Payment" onClose={() => { if (!busy) onClose(); }}
    className="w-[min(44rem,calc(100%-1rem))]" contentClassName="overflow-y-auto">
    <form className="space-y-4" onSubmit={submit}>
      {(error || storageError) && <ErrorNotice message={error || storageError} />}
      {receipts ? recorded > 0
        ? <PaymentSuccessNotice title={allRecorded ? "Payment Successful" : "Bulk payment processed"}>{summary}</PaymentSuccessNotice>
        : <div role="status" className="rounded-lg bg-amber-50 p-3">{summary}</div>
        : <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Payment Date<Input type="date" value={batch?.date ?? date} max={today} required disabled={!!batch || busy}
            onChange={event => { setDate(event.target.value); setAmounts({}); setQuoteResult(undefined); }} /></label>
          <label className="text-sm">Payment Method<select className="field w-full" value={batch?.paymentMode ?? method} disabled={!!batch || busy}
            onChange={event => setMethod(event.target.value as Batch["paymentMode"])}>
            {Object.entries(methods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label className="text-sm sm:col-span-2">Notes (Optional)<Input value={batch?.notes ?? notes} disabled={!!batch || busy}
            onChange={event => setNotes(event.target.value)} maxLength={500} /></label>
        </div>}
      {(restoring || loading) && <p role="status" className="text-sm text-slate-600">Checking payable balances…</p>}
      <div className="max-h-64 overflow-auto rounded-lg border border-slate-200">
        <table aria-label="Bulk salary amounts" className="w-full min-w-[24rem] text-left text-sm">
          <thead className="sticky top-0 bg-blue-50 text-xs text-slate-700"><tr>
            <th scope="col" className="p-2.5">Employee</th>
            <th scope="col" className="p-2.5 text-right">Outstanding Salary</th>
            <th scope="col" className="p-2.5 text-right">Payment Amount</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">{rows.map(row => {
            const receipt = receipts?.find(item => item.employeeId === row.id);
            return <tr key={row.id}>
              <th scope="row" className="p-2.5 text-left font-medium">{row.name}
                {receipt && <div className={`mt-1 text-xs ${receipt.status === "RECORDED" ? "text-emerald-700" : "text-amber-800"}`}>
                  {receipt.status === "RECORDED" ? "Recorded" : receipt.status === "FAILED" ? "Failed" : "Unconfirmed"}
                  {receipt.message && ` · ${receipt.message}`}
                </div>}
                {row.error && <div className="mt-1 text-xs text-amber-800">{row.error}</div>}
              </th>
              <td className="whitespace-nowrap p-2.5 text-right tabular-nums">{row.outstanding == null ? "—" : money(row.outstanding)}</td>
              <td className="p-2.5 text-right tabular-nums">{batch ? money(row.amountPaise) :
                <Input aria-label={`Payment amount for ${row.name}`} type="number" min="0.01" step="0.01"
                  max={row.outstanding == null ? undefined : row.outstanding / 100} required value={row.amount}
                  aria-invalid={!loading && row.outstanding != null && (row.amountPaise <= 0 || row.amountPaise > row.outstanding)}
                  disabled={loading || !row.outstanding} className="ml-auto w-28 text-right"
                  onChange={event => setAmounts(current => ({ ...current, [row.id]: event.target.value }))} />}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 pt-3 text-sm">
        <span>Company Wallet <strong>{wallet == null ? "Unavailable" : money(wallet)}</strong></span>
        <span>Total payment amount <strong>{money(total)}</strong></span>
      </div>
      {!batch && wallet != null && total > wallet && <ErrorNotice message="The Company Wallet has insufficient funds for this batch." />}
      {!batch && invalid && !loading && rows.length > 0 && <p className="text-xs text-slate-600">Enter a positive amount within each employee’s outstanding salary.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {(!batch || !confirmed) && <Button variant="secondary" type="button" disabled={busy} onClick={onClose}>{batch ? "Close" : "Cancel"}</Button>}
        {!batch ? <Button type="submit" disabled={!canPay}>Record Payments</Button> : <>
          {!allRecorded && <Button type="button" disabled={busy || Boolean(storageError)} onClick={() => void send(batch)}>
            {busy ? "Processing…" : "Retry saved batch"}
          </Button>}
          {confirmed && <Button type="button" disabled={busy} variant={allRecorded ? "primary" : "secondary"} onClick={finish}>Done</Button>}
        </>}
      </div>
    </form>
  </Dialog>;
}
