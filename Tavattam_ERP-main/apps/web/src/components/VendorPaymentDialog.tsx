import { useAuth } from "../auth";
import { useRef, useState, type FormEvent } from "react";
import { formatCurrencyInr, getKolkataTodayIso, rupeesToPaise, type EmployeeMaterialPurchaseRecord, type EmployeeMoneyWorkspaceResponse } from "@tavattam/shared";
import { api } from "../lib/api";
import { Button, Dialog, ErrorNotice, Input } from "./ui";

function formatVendorDate(value?: string | null): string {
  if (!value) return "—";
  const [year, month, day] = value.slice(0, 10).split("-");
  return year && month && day ? `${day}-${month}-${year}` : value;
}

function parseVendorDate(value: string): string | null {
  const match = value.trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!match) return null;
  const [, day, month, year] = match;
  const iso = `${year}-${month}-${day}`;
  const parsed = new Date(`${iso}T00:00:00`);
  return parsed.getFullYear() === Number(year) && parsed.getMonth() + 1 === Number(month) && parsed.getDate() === Number(day)
    ? iso
    : null;
}

const VENDOR_PAYMENT_METHODS = [
  { value: "CASH", label: "Cash" },
  { value: "BANK_TRANSFER", label: "Bank Transfer" },
  { value: "UPI", label: "UPI" },
  { value: "CHEQUE", label: "Cheque" },
  { value: "OTHER", label: "Other" },
] as const;

export function VendorPaymentDialog({ purchase: payingRecord, workspace: fundingWorkspace, onClose, onPaid }: {
  purchase: EmployeeMaterialPurchaseRecord;
  workspace: EmployeeMoneyWorkspaceResponse | null;
  onClose: () => void;
  onPaid: () => void;
}) {
  const { plan } = useAuth();
  const expenseOnly = plan?.name === "STANDARD";
  const [paymentAmount, setPaymentAmount] = useState((payingRecord.outstandingPaise / 100).toFixed(2));
  const [paymentDate, setPaymentDate] = useState(() => formatVendorDate(getKolkataTodayIso()));
  const [paymentMethod, setPaymentMethod] = useState<string>("BANK_TRANSFER");
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [paymentKey] = useState(() => crypto.randomUUID());
  const submitting = useRef(false);

  const handleVendorPayment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;
    const parsedDate = parseVendorDate(paymentDate);
    if (!parsedDate) {
      setPaymentError("Enter a valid payment date as DD-MM-YYYY.");
      return;
    }
    if (parsedDate < payingRecord.purchaseDate.slice(0, 10) || parsedDate > getKolkataTodayIso()) {
      setPaymentError("Payment date must be between the purchase date and today.");
      return;
    }
    let amountPaise: number;
    try {
      amountPaise = rupeesToPaise(paymentAmount);
    } catch {
      setPaymentError("Enter a valid payment amount.");
      return;
    }
    if (amountPaise <= 0 || amountPaise > payingRecord.outstandingPaise) {
      setPaymentError("Payment amount must be positive and cannot exceed the pending amount.");
      return;
    }
    const usesManagedFunding = fundingWorkspace?.usesCommonCompanyWallet || fundingWorkspace?.usesCommonEmployeeWallet;
    const sourceAccountId = expenseOnly || usesManagedFunding ? undefined
      : payingRecord.accountId || fundingWorkspace?.balances?.accounts.find((account) =>
        payingRecord.projectId ? account.projectId === payingRecord.projectId : true,
      )?.accountId;
    if (!expenseOnly && !sourceAccountId && !usesManagedFunding) {
      setPaymentError("No authorized funding account is available for this purchase.");
      return;
    }

    submitting.current = true;
    setPaymentSubmitting(true);
    setPaymentError("");
    try {
      const endpoint = payingRecord.projectId
        ? `/projects/${payingRecord.projectId}/vendor-payments`
        : "/vendors/vendor-payments";
      await api(endpoint, {
        method: "POST",
        body: JSON.stringify({
          expenseId: payingRecord.id,
          sourceAccountId,
          amountPaise,
          paymentDate: parsedDate,
          paymentMode: paymentMethod,
          reference: paymentReference.trim(),
          idempotencyKey: paymentKey,
        }),
      });
      onPaid();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (error) {
      setPaymentError(error instanceof Error ? error.message : "Failed to record vendor payment");
    } finally {
      submitting.current = false;
      setPaymentSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      title="Settle Vendor Purchase"
      onClose={() => {
        if (!paymentSubmitting) onClose();
      }}
    >
      <form onSubmit={handleVendorPayment} className="w-full max-w-lg space-y-4">
        <div className="rounded-xl border border-[#E5EAF2] bg-[#F8FAFC] p-3 text-sm">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-bold text-[#17243B]">{payingRecord.vendorName}</p>
              <p className="mt-1 text-xs text-[#69768B]">{payingRecord.projectName || "Company Expense"}</p>
              <p className="mt-1 text-xs text-[#69768B]">{payingRecord.description || "Material purchase"}</p>
            </div>
            <p className="whitespace-nowrap text-xs font-semibold text-[#69768B]">{formatVendorDate(payingRecord.purchaseDate)}</p>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#E5EAF2] pt-3 text-xs">
            <div><span className="block text-[#69768B]">Total</span><strong>{formatCurrencyInr(payingRecord.totalAmountPaise)}</strong></div>
            <div><span className="block text-[#69768B]">Previously Paid</span><strong className="text-emerald-700">{formatCurrencyInr(payingRecord.amountPaidPaise)}</strong></div>
            <div><span className="block text-[#69768B]">Pending</span><strong className="text-amber-700">{formatCurrencyInr(payingRecord.outstandingPaise)}</strong></div>
          </div>
        </div>

        {paymentError && <ErrorNotice message={paymentError} />}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="vendor-payment-amount" className="mb-1 block text-xs font-semibold text-[#69768B]">Payment Amount</label>
            <Input id="vendor-payment-amount" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} inputMode="decimal" min="0" step="0.01" required />
          </div>
          <div>
            <label htmlFor="vendor-payment-date" className="mb-1 block text-xs font-semibold text-[#69768B]">Payment Date</label>
            <Input id="vendor-payment-date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} placeholder="DD-MM-YYYY" inputMode="numeric" required />
          </div>
        </div>
        <div>
          <p className="mb-2 text-xs font-semibold text-[#69768B]">Payment Method</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {VENDOR_PAYMENT_METHODS.map((method) => (
              <button
                key={method.value}
                type="button"
                onClick={() => setPaymentMethod(method.value)}
                className={`rounded-lg border px-2 py-2 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-[#345CF4]/30 ${paymentMethod === method.value ? "border-[#345CF4] bg-[#345CF4] text-white" : "border-[#DCE3ED] bg-white text-[#526174] hover:border-[#345CF4]/50"}`}
              >
                {method.label}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label htmlFor="vendor-payment-reference" className="mb-1 block text-xs font-semibold text-[#69768B]">Reference <span className="font-normal">(optional)</span></label>
          <Input id="vendor-payment-reference" value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Enter reference" />
        </div>
        <div className="flex justify-end gap-2 border-t border-[#E5EAF2] pt-3">
          <Button type="button" variant="secondary" onClick={() => onClose()} disabled={paymentSubmitting}>Cancel</Button>
          <Button type="submit" disabled={paymentSubmitting}>{paymentSubmitting ? "Processing…" : "Confirm & Pay"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
