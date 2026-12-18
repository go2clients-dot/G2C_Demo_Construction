import { useEffect, useState } from "react";
import { Download, Eye, Pencil, Trash2, X, Check } from "lucide-react";
import {
  formatCurrencyInr,
  isOperationalExpenseCategory,
  manualExpenseCategoryMessage,
  type EmployeeMaterialPurchaseRecord,
} from "@tavattam/shared";
import { Badge, Button, Dialog, ErrorNotice, Input } from "./ui";
import { API_URL, api } from "../lib/api";
import { formatDate } from "../lib/dates";

export interface ExpenseDetailsModalProps {
  open: boolean;
  onClose: () => void;
  expense: EmployeeMaterialPurchaseRecord | null;
  isAdmin: boolean;
  currentUserId?: string;
  purchaseView?: boolean;
  startEditing?: boolean;
  onUpdated?: () => void;
  onDeleted?: () => void;
}

function isMaterialPurchase(expense: EmployeeMaterialPurchaseRecord): boolean {
  return expense.expenseType === "MATERIAL" ||
    ["MATERIAL", "MATERIALS"].includes(expense.category?.toUpperCase() ?? "") ||
    Boolean(expense.items?.length);
}

export function isPurchasePaymentLocked(expense: EmployeeMaterialPurchaseRecord): boolean {
  return expense.amountPaidPaise > 0 || ["PARTIALLY_PAID", "PAID"].includes(expense.paymentStatus);
}

export function ExpenseDetailsModal({
  open,
  onClose,
  expense,
  isAdmin,
  currentUserId,
  purchaseView = false,
  startEditing = false,
  onUpdated,
  onDeleted,
}: ExpenseDetailsModalProps) {
  const [editRequested, setIsEditing] = useState(startEditing);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [receiptPreviewOpen, setReceiptPreviewOpen] = useState(false);
  const [receiptZoom, setReceiptZoom] = useState(1);

  // Edit fields
  const [editPayee, setEditPayee] = useState(expense?.payeeName || expense?.vendorName || "");
  const [editDesc, setEditDesc] = useState(expense?.description || "");
  const [editNotes, setEditNotes] = useState(expense?.notes || "");
  const [editCategory, setEditCategory] = useState(expense?.category || "OTHER");
  const [editPaymentMethod, setEditPaymentMethod] = useState(expense?.paymentMethod || "CASH");

  const [customCategories, setCustomCategories] = useState<string[]>([]);
  const loadCategories = open && editRequested && isAdmin && !purchaseView && Boolean(expense && !isMaterialPurchase(expense));
  useEffect(() => {
    if (!loadCategories) return;
    const controller = new AbortController();
    void api<{ items: { name: string; code?: string; isActive?: boolean }[] }>("/expense-types", { signal: controller.signal })
      .then(({ items }) => {
        if (!controller.signal.aborted) setCustomCategories(items.filter(type => type.isActive !== false &&
          ![type.name, type.code].some(isOperationalExpenseCategory)).map(type => type.name));
      }).catch(() => {});
    return () => controller.abort();
  }, [loadCategories]);

  if (!expense) return null;

  const isMaterial = purchaseView || isMaterialPurchase(expense);
  const purchasePaymentMethods = expense.paymentMethods ??
    (expense.amountPaidPaise > 0 && expense.paymentMethod ? [expense.paymentMethod] : []);
  const isAdvance = expense.paymentType === "ADVANCE_GIVEN";
  const isMovement = expense.paymentType === "OTHER_MOVEMENT";
  const paidPurchase = isMaterial && isPurchasePaymentLocked(expense);
  const canEdit = isAdmin && !paidPurchase;
  const canDelete = isAdmin && !(purchaseView && paidPurchase);
  const isEditing = canEdit && editRequested;

  const handleStartEdit = () => {
    setEditPayee(expense.payeeName || expense.vendorName || "");
    setEditDesc(expense.description || "");
    setEditNotes(expense.notes || "");
    setEditCategory(expense.category || "OTHER");
    setEditPaymentMethod(expense.paymentMethod || "CASH");
    setError("");
    setIsEditing(true);
  };

  const handleSaveEdit = async () => {
    if (!canEdit || saving) return;
    const categoryChanged = editCategory !== (expense.category || "OTHER");
    if (categoryChanged && isOperationalExpenseCategory(editCategory)) {
      setError(manualExpenseCategoryMessage);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await api(`/employee-money-management/expenses/${expense.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          payeeName: editPayee.trim() || undefined,
          description: editDesc.trim() || undefined,
          notes: editNotes.trim() || undefined,
          category: categoryChanged ? editCategory || undefined : undefined,
          paymentMethod: editPaymentMethod || undefined,
        }),
      });
      setIsEditing(false);
      if (onUpdated) onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update expense");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setError("");
    try {
      await api(`/employee-money-management/expenses/${expense.id}`, {
        method: "DELETE",
      });
      setConfirmDelete(false);
      onClose();
      if (onDeleted) onDeleted();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to delete expense");
    } finally {
      setDeleting(false);
    }
  };

  const receiptUrl = expense ? `${API_URL}/api/employee-money-management/purchases/${expense.id}/receipt` : "";
  const receiptIsImage = Boolean(expense?.receiptFileName && /\.(jpe?g|png|gif|webp|bmp|tiff?)$/i.test(expense.receiptFileName));

  return (
    <>
    <Dialog
      open={open}
      onClose={() => {
        setIsEditing(false);
        setConfirmDelete(false);
        setError("");
        onClose();
      }}
      title={purchaseView ? (isEditing ? "Edit Purchase" : "Purchase Details") : (isEditing ? "Edit Expense Details" : "Expense Details")}
    >
      <div className="space-y-4 text-xs">
        {error && <ErrorNotice message={error} />}

        {confirmDelete && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800 space-y-2">
            <p className="font-semibold text-xs">Confirm Delete / Reversal</p>
            <p className="text-[11px]">
              Are you sure you want to remove or reverse this expense record ({expense.reference || expense.id})? If completed, reversal restores project account balance according to financial audit rules.
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                disabled={deleting}
                onClick={() => setConfirmDelete(false)}
                className="h-8 text-xs px-2.5"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={deleting}
                onClick={handleDelete}
                className="h-8 text-xs px-2.5"
              >
                {deleting ? "Processing…" : "Confirm Delete"}
              </Button>
            </div>
          </div>
        )}

        {!isEditing ? (
          <>
            {/* Header badges & Amount */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5EAF2] pb-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    isMaterial
                      ? "bg-blue-100 text-[#345CF4]"
                      : "bg-emerald-100 text-[#16A085]"
                  }`}
                >
                  {isMaterial ? "Material Expense" : "Other Expense"}
                </span>

                {isAdvance && (
                  <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                    Advance Given
                  </span>
                )}
                {isMovement && (
                  <span className="inline-flex items-center rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-800">
                    Money Movement
                  </span>
                )}
                <Badge value={expense.paymentStatus || "PAID"} />
              </div>

              <div className="text-right">
                <span className="text-[10px] font-medium text-[#69768B] block">Total Amount</span>
                <span className="text-base font-bold text-[#17243B]">
                  {formatCurrencyInr(expense.totalAmountPaise)}
                </span>
              </div>
            </div>

            {/* Info Grid */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="text-[#69768B] block text-[11px]">Payment Date</span>
                <span className="font-semibold text-[#17243B]">
                  {formatDate(expense.purchaseDate)}
                </span>
              </div>

              <div>
                <span className="text-[#69768B] block text-[11px]">Project</span>
                <span className="font-semibold text-[#17243B]">
                  {expense.projectName || "Company-wide"}
                </span>
              </div>

              <div>
                <span className="text-[#69768B] block text-[11px]">
                  {isMaterial ? "Vendor" : "Paid To / Recipient"}
                </span>
                <span className="font-semibold text-[#17243B]">
                  {expense.payeeName || expense.vendorName || "—"}
                </span>
              </div>

              <div>
                <span className="text-[#69768B] block text-[11px]">Category</span>
                <span className="font-semibold text-[#17243B]">
                  {expense.category || (isMaterial ? "MATERIAL" : "OTHER")}
                </span>
              </div>

              <div>
                <span className="text-[#69768B] block text-[11px]">{purchaseView ? "Payment Methods" : "Payment Method"}</span>
                <span className="font-semibold text-[#17243B]">
                  {purchaseView ? (purchasePaymentMethods.map(method => method.replaceAll("_", " ")).join(", ") || "—") : (expense.paymentMethod || "Cash")}
                </span>
              </div>

              <div>
                <span className="text-[#69768B] block text-[11px]">Reference</span>
                <span className="font-mono text-[#69768B]">
                  {expense.reference || expense.id.slice(0, 8)}
                </span>
              </div>
            </div>

            {/* Purpose / Description */}
            <div className="rounded-lg bg-[#F5F7FB] p-2.5">
              <span className="text-[#69768B] block text-[10px] font-semibold uppercase tracking-wider mb-0.5">
                Purpose / Description
              </span>
              <p className="text-[#17243B] text-xs font-medium">{expense.description || "—"}</p>
            </div>

            {/* Additional Notes */}
            {expense.notes && (
              <div className="rounded-lg bg-stone-50 p-2.5 border border-stone-200">
                <span className="text-[#69768B] block text-[10px] font-semibold uppercase tracking-wider mb-0.5">
                  Additional Notes
                </span>
                <p className="text-[#17243B] text-xs">{expense.notes}</p>
              </div>
            )}

            {/* Line Items (if Material Expense) */}
            {expense.items && expense.items.length > 0 && (
              <div className="space-y-1.5 border-t border-[#E5EAF2] pt-3">
                <span className="font-semibold text-[#17243B] text-xs block">
                  Material Line Items ({expense.items.length})
                </span>
                <div className="rounded-lg border border-[#E5EAF2] overflow-hidden">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-[#F5F7FB] text-[#69768B]">
                      <tr>
                        <th className="px-2.5 py-1.5 font-semibold">Material</th>
                        <th className="px-2.5 py-1.5 font-semibold text-center">Qty</th>
                        <th className="px-2.5 py-1.5 font-semibold text-right">Unit Price</th>
                        <th className="px-2.5 py-1.5 font-semibold text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5EAF2]">
                      {expense.items.map((it) => (
                        <tr key={it.id}>
                          <td className="px-2.5 py-1.5 font-medium text-[#17243B]">
                            {it.materialName}
                          </td>
                          <td className="px-2.5 py-1.5 text-center text-[#69768B]">
                            {it.quantity} {it.unit}
                          </td>
                          <td className="px-2.5 py-1.5 text-right text-[#69768B]">
                            ₹{(it.unitPricePaise / 100).toLocaleString("en-IN")}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-semibold text-[#17243B]">
                            ₹{(it.totalPaise / 100).toLocaleString("en-IN")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Receipt Preview */}
            {expense.receiptR2Key && (
              <div className="border-t border-[#E5EAF2] pt-3 space-y-2">
                <span className="font-semibold text-[#17243B] text-xs block">
                  Receipt / Bill Attachment
                </span>
                <div className="flex items-center justify-between rounded-lg border border-[#E5EAF2] bg-white p-2 text-xs">
                  <span className="truncate text-[#69768B]">
                    {expense.receiptFileName || "Attached Receipt"}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0 ml-2">
                    <button
                      type="button"
                      onClick={() => { setReceiptZoom(1); setReceiptPreviewOpen(true); }}
                      className="inline-flex items-center gap-1 rounded border border-[#E5EAF2] bg-[#F5F7FB] px-2 py-1 text-[11px] font-semibold text-[#345CF4] hover:bg-blue-50"
                    >
                      <Eye size={12} />
                      <span>View</span>
                    </button>
                    <a
                      href={`${API_URL}/api/employee-money-management/purchases/${expense.id}/receipt?download=1`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded bg-[#F5F7FB] border border-[#E5EAF2] px-2 py-1 text-[11px] font-semibold text-[#69768B] hover:bg-slate-100"
                    >
                      <Download size={12} />
                      <span>Download</span>
                    </a>
                  </div>
                </div>
              </div>
            )}

            {/* Recorded by info */}
            {expense.employeeName && (
              <p className="text-[10px] text-[#8F9CAE] pt-1">
                Recorded by {expense.employeeName}
              </p>
            )}

            {/* Action buttons */}
            <div className="flex items-center justify-between border-t border-[#E5EAF2] pt-3">
              <div>
                {canDelete && (
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => setConfirmDelete(true)}
                    className="h-8 text-xs gap-1"
                  >
                    <Trash2 size={13} />
                    <span>Delete</span>
                  </Button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {canEdit && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleStartEdit}
                    className="h-8 text-xs gap-1"
                  >
                    <Pencil size={13} />
                    <span>Edit</span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  onClick={onClose}
                  className="h-8 text-xs"
                >
                  Close
                </Button>
              </div>
            </div>
          </>
        ) : (
          /* Edit Form */
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Paid To / Recipient
              </label>
              <Input
                type="text"
                value={editPayee}
                onChange={(e) => setEditPayee(e.target.value)}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Purpose / Description
              </label>
              <Input
                type="text"
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Additional Notes
              </label>
              <textarea
                rows={2}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white p-2 text-xs text-stone-900"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Payment Method
                </label>
                <select
                  value={editPaymentMethod}
                  onChange={(e) => setEditPaymentMethod(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs text-stone-900"
                >
                  <option value="CASH">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="BANK_TRANSFER">Bank Transfer</option>
                  <option value="CHEQUE">Cheque</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>

              {!isMaterial && <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Category
                </label>
                <select
                  value={isOperationalExpenseCategory(editCategory) ? "" : editCategory}
                  onChange={(e) => setEditCategory(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs text-stone-900"
                >
                  {isOperationalExpenseCategory(editCategory) && <option value="" disabled>Choose a general category</option>}
                  <option value="TRANSPORT">Transport</option>
                  <option value="FOOD">Food</option>
                  <option value="SITE_EXPENSES">Site Expenses</option>
                  <option value="OFFICE_EXPENSES">Office Expenses</option>
                  <option value="MISCELLANEOUS">Miscellaneous</option>
                  <option value="OTHER">Other</option>
                  {[...new Set([...customCategories, expense.category])].filter((category): category is string =>
                    Boolean(category) && !isOperationalExpenseCategory(category) &&
                    !["TRANSPORT", "FOOD", "SITE_EXPENSES", "OFFICE_EXPENSES", "MISCELLANEOUS", "OTHER"].includes(category ?? ""),
                  ).map(category => <option key={category} value={category}>{category}</option>)}
                </select>
              </div>}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#E5EAF2] pt-3">
              <Button
                type="button"
                variant="secondary"
                disabled={saving}
                onClick={() => setIsEditing(false)}
                className="h-8 text-xs"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={saving}
                onClick={handleSaveEdit}
                className="h-8 text-xs bg-[#345CF4] hover:bg-[#2347D6]"
              >
                {saving ? "Saving…" : "Save Changes"}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
    {receiptPreviewOpen && expense?.receiptR2Key && (
      <Dialog
        open
        title={expense.receiptFileName || "Receipt / Bill Preview"}
        onClose={() => setReceiptPreviewOpen(false)}
        className="w-[min(64rem,calc(100%-2rem))]"
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-[#E5EAF2] pb-2">
            <span className="text-xs text-[#69768B]">Receipt / Bill Attachment</span>
            <div className="flex items-center gap-1.5">
              {receiptIsImage && <>
                <Button type="button" variant="secondary" className="h-8 px-2 text-xs" onClick={() => setReceiptZoom((value) => Math.max(0.75, value - 0.25))}>−</Button>
                <span className="min-w-12 text-center text-xs tabular-nums text-[#69768B]">{Math.round(receiptZoom * 100)}%</span>
                <Button type="button" variant="secondary" className="h-8 px-2 text-xs" onClick={() => setReceiptZoom((value) => Math.min(2.5, value + 0.25))}>+</Button>
              </>}
              <a href={`${receiptUrl}?download=1`} download className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#E5EAF2] bg-white px-2.5 text-xs font-semibold text-[#345CF4] hover:bg-[#F5F7FB]"><Download size={13} />Download</a>
            </div>
          </div>
          <div className="flex min-h-[28rem] max-h-[68vh] items-center justify-center overflow-auto rounded-xl border border-[#E5EAF2] bg-[#F8FAFC] p-3">
            {receiptIsImage ? (
              <img src={receiptUrl} alt={expense.receiptFileName || "Receipt preview"} className="max-h-full max-w-full object-contain transition-transform" style={{ transform: `scale(${receiptZoom})` }} />
            ) : (
              <iframe src={receiptUrl} title="Receipt preview" className="h-[62vh] w-full rounded-lg bg-white" />
            )}
          </div>
          <div className="flex justify-end border-t border-[#E5EAF2] pt-3"><Button type="button" variant="secondary" onClick={() => setReceiptPreviewOpen(false)}>Close</Button></div>
        </div>
      </Dialog>
    )}
    </>
  );
}

export default ExpenseDetailsModal;
