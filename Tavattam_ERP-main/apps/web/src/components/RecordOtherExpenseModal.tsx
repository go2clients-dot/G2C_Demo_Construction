import { useState, useMemo, type FormEvent } from "react";
import { ArrowLeft, Upload, X, Info } from "lucide-react";
import {
  formatCurrencyInr,
  rupeesToPaise,
  type EmployeeMoneyWorkspaceResponse,
  type OtherExpenseCategory,
  type ExpensePaymentType,
  type ExpensePaymentMethod,
} from "@tavattam/shared";
import { Button, Dialog, ErrorNotice, Input } from "./ui";
import { api } from "../lib/api";
import { localIsoDate } from "../lib/dates";

export interface RecordOtherExpenseModalProps {
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
  workspace?: EmployeeMoneyWorkspaceResponse | null;
  initialProjectId?: string;
  onSuccess?: () => void;
}

const CATEGORY_OPTIONS: { value: OtherExpenseCategory; label: string }[] = [
  { value: "TRANSPORT", label: "Transport" },
  { value: "FOOD", label: "Food" },
  { value: "SITE_EXPENSES", label: "Site Expenses" },
  { value: "OFFICE_EXPENSES", label: "Office Expenses" },
  { value: "MISCELLANEOUS", label: "Miscellaneous" },
  { value: "OTHER", label: "Other" },
];

const PAYMENT_TYPE_OPTIONS: {
  value: ExpensePaymentType;
  label: string;
  hint: string;
}[] = [
  {
    value: "EXPENSE",
    label: "Expense",
    hint: "Recorded as an official business expense and included in expense reports.",
  },
  {
    value: "ADVANCE_GIVEN",
    label: "Advance Given",
    hint: "Cash advance given to a worker or contractor; tracked as an advance without inflating business expense totals.",
  },
  {
    value: "OTHER_MOVEMENT",
    label: "Other Money Movement",
    hint: "Cash or account movement; tracked accurately without counting as a direct business expense.",
  },
];

const PAYMENT_METHOD_OPTIONS: { value: ExpensePaymentMethod; label: string }[] = [
  { value: "CASH", label: "Cash" },
  { value: "UPI", label: "UPI" },
  { value: "BANK_TRANSFER", label: "Bank Transfer" },
  { value: "CHEQUE", label: "Cheque" },
  { value: "OTHER", label: "Other" },
];

export function RecordOtherExpenseModal({
  open,
  onClose,
  onBack,
  workspace,
  initialProjectId,
  onSuccess,
}: RecordOtherExpenseModalProps) {
  // Form fields
  const [projectId, setProjectId] = useState<string>(initialProjectId ?? "");
  const [category, setCategory] = useState<OtherExpenseCategory>("TRANSPORT");
  const [paymentType, setPaymentType] = useState<ExpensePaymentType>("EXPENSE");
  const [payeeName, setPayeeName] = useState("");
  const [amountRupees, setAmountRupees] = useState("");
  const [expenseDate, setExpenseDate] = useState(() => localIsoDate());
  const [paymentMethod, setPaymentMethod] = useState<ExpensePaymentMethod>("CASH");
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [receipt, setReceipt] = useState<File | null>(null);

  // Status
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const assignedProjects = workspace?.assignedProjects ?? [];
  const isAdmin = workspace?.isAdmin ?? false;

  const commonEmployeeWallet = workspace?.usesCommonEmployeeWallet && !isAdmin;

  // Legacy project balances and the shared operational wallet.
  const projectBalanceMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const acc of workspace?.balances.accounts ?? []) {
      const cur = map.get(acc.projectId) ?? 0;
      map.set(acc.projectId, cur + acc.availablePaise);
    }
    return map;
  }, [workspace?.balances.accounts]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");

    const trimmedPayee = payeeName.trim();
    if (!trimmedPayee) {
      setError("Paid To / Recipient Name is required.");
      return;
    }

    const trimmedDesc = description.trim();
    if (!trimmedDesc) {
      setError("Purpose / Description is required.");
      return;
    }

    const numAmount = Number(amountRupees);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      setError("Please enter a valid amount greater than ₹0.");
      return;
    }

    const amountPaise = rupeesToPaise(amountRupees);
    if (amountPaise <= 0) {
      setError("Amount must be greater than ₹0.");
      return;
    }

    if (!isAdmin && (commonEmployeeWallet || projectId)) {
      const available = projectBalanceMap.get(commonEmployeeWallet ? "" : projectId) ?? 0;
      if (amountPaise > available) {
        setError(
          `Insufficient wallet balance (Available: ${formatCurrencyInr(available)}).`,
        );
        return;
      }
    }

    if (receipt && receipt.size > 10 * 1024 * 1024) {
      setError("Receipt file size cannot exceed 10 MB.");
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        projectId: projectId ? projectId : null,
        category,
        paymentType,
        payeeName: trimmedPayee,
        amountPaise,
        expenseDate,
        paymentMethod,
        description: trimmedDesc,
        notes: notes.trim() || undefined,
        idempotencyKey: crypto.randomUUID(),
      };

      const formData = new FormData();
      formData.append("payload", JSON.stringify(payload));
      if (receipt) {
        formData.append("receipt", receipt);
      }

      await api("/employee-money-management/other-expenses", {
        method: "POST",
        body: formData,
      });

      // Reset form
      setPayeeName("");
      setAmountRupees("");
      setDescription("");
      setNotes("");
      setReceipt(null);
      setError("");

      onClose();
      if (onSuccess) {
        onSuccess();
      }
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to record expense.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Record Other Expense">
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && <ErrorNotice message={error} />}

        {/* Project Selection */}
        <div>
          <label
            htmlFor="other-project"
            className="block text-xs font-semibold text-stone-700 mb-1"
          >
            Project
          </label>
          <select
            id="other-project"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-stone-500 focus:outline-none focus:ring-1 focus:ring-stone-500"
          >
            <option value="">Company-wide / General (No project)</option>
            {assignedProjects.map((proj) => {
              const avail = projectBalanceMap.get(proj.id) ?? 0;
              return (
                <option key={proj.id} value={proj.id}>
                  {proj.name}
                  {!commonEmployeeWallet && avail > 0 ? ` (Avail: ${formatCurrencyInr(avail)})` : ""}
                </option>
              );
            })}
          </select>
          <p className="mt-0.5 text-[11px] text-[#69768B]">
            Select an assigned project or choose Company-wide for overhead and general payments.
          </p>
        </div>

        {/* Expense Category & Payment Method in 2 columns */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="other-category"
              className="block text-xs font-semibold text-stone-700 mb-1"
            >
              Expense Category <span className="text-rose-500">*</span>
            </label>
            <select
              id="other-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as OtherExpenseCategory)}
              required
              className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-stone-500 focus:outline-none focus:ring-1 focus:ring-stone-500"
            >
              {CATEGORY_OPTIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="other-paymethod"
              className="block text-xs font-semibold text-stone-700 mb-1"
            >
              Payment Method
            </label>
            <select
              id="other-paymethod"
              value={paymentMethod}
              onChange={(e) =>
                setPaymentMethod(e.target.value as ExpensePaymentMethod)
              }
              className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-stone-500 focus:outline-none focus:ring-1 focus:ring-stone-500"
            >
              {PAYMENT_METHOD_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Payment Type Selection */}
        <div>
          <label className="block text-xs font-semibold text-stone-700 mb-1">
            Payment Type <span className="text-rose-500">*</span>
          </label>
          <div className="grid grid-cols-3 gap-2">
            {PAYMENT_TYPE_OPTIONS.map((pt) => {
              const isSelected = paymentType === pt.value;
              return (
                <button
                  key={pt.value}
                  type="button"
                  onClick={() => setPaymentType(pt.value)}
                  className={`rounded-lg border px-3 py-2 text-xs font-semibold text-center transition-all ${
                    isSelected
                      ? "border-[#16A085] bg-[#E8F8F5] text-[#12806A] shadow-sm"
                      : "border-stone-200 bg-white text-stone-700 hover:bg-stone-50"
                  }`}
                >
                  {pt.label}
                </button>
              );
            })}
          </div>
          <p className="mt-1 flex items-start gap-1 text-[11px] text-[#69768B]">
            <Info size={12} className="mt-0.5 shrink-0 text-[#16A085]" />
            <span>
              {PAYMENT_TYPE_OPTIONS.find((pt) => pt.value === paymentType)?.hint}
            </span>
          </p>
        </div>

        {/* Paid To & Amount in 2 columns */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="other-payee"
              className="block text-xs font-semibold text-stone-700 mb-1"
            >
              Paid To / Recipient Name <span className="text-rose-500">*</span>
            </label>
            <Input
              id="other-payee"
              type="text"
              placeholder="e.g. Ramesh (Driver), City Food, Worker"
              value={payeeName}
              onChange={(e) => setPayeeName(e.target.value)}
              required
            />
          </div>

          <div>
            <label
              htmlFor="other-amount"
              className="block text-xs font-semibold text-stone-700 mb-1"
            >
              Amount (₹) <span className="text-rose-500">*</span>
            </label>
            <Input
              id="other-amount"
              type="number"
              step="0.01"
              min="0.01"
              placeholder="e.g. 500, 1000, 2000"
              value={amountRupees}
              onChange={(e) => setAmountRupees(e.target.value)}
              required
            />
          </div>
        </div>

        {/* Payment Date */}
        <div>
          <label
            htmlFor="other-date"
            className="block text-xs font-semibold text-stone-700 mb-1"
          >
            Payment Date <span className="text-rose-500">*</span>
          </label>
          <Input
            id="other-date"
            type="date"
            value={expenseDate}
            onChange={(e) => setExpenseDate(e.target.value)}
            required
          />
        </div>

        {/* Purpose / Description */}
        <div>
          <label
            htmlFor="other-desc"
            className="block text-xs font-semibold text-stone-700 mb-1"
          >
            Purpose / Description <span className="text-rose-500">*</span>
          </label>
          <Input
            id="other-desc"
            type="text"
            placeholder="e.g. Transportation for site materials, Worker food lunch, Site advance"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
          />
        </div>

        {/* Additional Notes (optional) */}
        <div>
          <label
            htmlFor="other-notes"
            className="block text-xs font-semibold text-stone-700 mb-1"
          >
            Additional Notes <span className="text-stone-400 font-normal">(optional)</span>
          </label>
          <textarea
            id="other-notes"
            rows={2}
            placeholder="Optional additional notes or remarks"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-lg border border-stone-300 bg-white p-2.5 text-xs text-stone-900 focus:border-stone-500 focus:outline-none focus:ring-1 focus:ring-stone-500"
          />
        </div>

        {/* Bill / Receipt Upload (optional) */}
        <div>
          <label className="block text-xs font-semibold text-stone-700 mb-1">
            Bill / Receipt Upload <span className="text-stone-400 font-normal">(optional)</span>
          </label>
          {receipt ? (
            <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <span className="truncate">{receipt.name}</span>
              <button
                type="button"
                onClick={() => setReceipt(null)}
                className="text-emerald-700 hover:text-emerald-900 ml-2"
                title="Remove file"
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-stone-300 bg-stone-50/50 px-4 py-3 text-xs text-[#69768B] hover:bg-stone-100 hover:border-stone-400 transition-colors">
              <Upload size={14} />
              <span>Choose JPEG, PNG, WebP, or PDF (Max 10MB)</span>
              <input
                type="file"
                accept="image/*,.heic,.heif,.bmp,.tif,.tiff,application/pdf"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.[0]) {
                    setReceipt(e.target.files[0]);
                  }
                }}
              />
            </label>
          )}
        </div>

        {/* Footer buttons */}
        <div className="flex items-center justify-between border-t border-stone-200 pt-3">
          <div>
            {onBack && (
              <Button
                type="button"
                variant="secondary"
                onClick={onBack}
                disabled={submitting}
                className="gap-1.5 text-xs text-[#69768B] hover:text-[#17243B]"
              >
                <ArrowLeft size={14} />
                <span>Back</span>
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting}
              className="bg-[#16A085] hover:bg-[#12806a]"
            >
              {submitting ? "Saving…" : "Save Expense"}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

export default RecordOtherExpenseModal;
