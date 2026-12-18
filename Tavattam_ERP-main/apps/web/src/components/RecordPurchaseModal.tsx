import { useAuth } from "../auth";
import { useState, useEffect, useMemo, useRef, type FormEvent } from "react";
import { Plus, Trash2, ArrowLeft } from "lucide-react";
import {
  employeeMaterialUnits,
  formatCurrencyInr,
  rupeesToPaise,
  type EmployeeMoneyWorkspaceResponse,
  type MaterialItem,
} from "@tavattam/shared";
import { Button, Dialog, ErrorNotice, Input } from "./ui";
import { api } from "../lib/api";
import { localIsoDate } from "../lib/dates";
import { VendorCreateDialog, type CreatedVendor } from "./VendorCreateDialog";

export interface PurchaseItemDraft {
  id: string;
  materialId?: string;
  materialName: string;
  quantity: string;
  unit: string;
  unitPriceRupees: string;
}

export function createEmptyPurchaseItem(): PurchaseItemDraft {
  return {
    id: crypto.randomUUID(),
    materialId: "",
    materialName: "",
    quantity: "1",
    unit: "Nos",
    unitPriceRupees: "",
  };
}

export function isItemCompletelyEmpty(item: PurchaseItemDraft): boolean {
  return (
    !item.materialId &&
    !item.materialName.trim() &&
    (!item.unitPriceRupees || item.unitPriceRupees.trim() === "")
  );
}

export interface RecordPurchaseModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  initialProjectId?: string;
  workspace?: EmployeeMoneyWorkspaceResponse | null;
  materials?: MaterialItem[];
  onSuccess?: () => void;
  hideProjectBalanceInDropdown?: boolean;
  onBack?: () => void;
}



export function RecordPurchaseModal({
  open,
  onClose,
  title = "Record Material Purchase",
  initialProjectId,
  workspace: propWorkspace,
  materials: propMaterials,
  onSuccess,
  hideProjectBalanceInDropdown = false,
  onBack,
}: RecordPurchaseModalProps) {
  const [internalWorkspace, setInternalWorkspace] =
    useState<EmployeeMoneyWorkspaceResponse | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [internalMaterials, setInternalMaterials] = useState<MaterialItem[]>([]);
  const [loadingMaterials, setLoadingMaterials] = useState(false);

  // Form state
  const { plan } = useAuth();
  const expenseOnly = plan?.name === "STANDARD";
  const [purProjectId, setPurProjectId] = useState("");
  const [purVendorId, setPurVendorId] = useState("");
  const [purDate, setPurDate] = useState(() => localIsoDate());
  const [purNotes, setPurNotes] = useState("");
  // Start with 1 material item visible by default
  const [purItems, setPurItems] = useState<PurchaseItemDraft[]>([
    createEmptyPurchaseItem(),
  ]);
  const [purManualAmount, setPurManualAmount] = useState("");
  const [purReceipt, setPurReceipt] = useState<File | null>(null);
  const purchaseKey = useRef(crypto.randomUUID());
  const [purSubmitting, setPurSubmitting] = useState(false);
  const [purError, setPurError] = useState("");

  // Inline Add Vendor state
  const [showVendorCreateDialog, setShowVendorCreateDialog] = useState(false);
  const [customVendors, setCustomVendors] = useState<{ id: string; name: string; vendorType?: string }[]>([]);

  const activeWorkspace = propWorkspace ?? internalWorkspace;
  const activeMaterials = useMemo(
    () => (propMaterials ?? internalMaterials).filter((m) => m.status === "ACTIVE"),
    [propMaterials, internalMaterials],
  );

  // Filter items that user has started filling or completed
  const nonEmptyItems = useMemo(
    () => purItems.filter((item) => !isItemCompletelyEmpty(item)),
    [purItems],
  );

  // Combined vendors: workspace vendors + dynamically added custom vendors
  const allVendors = useMemo(() => {
    const map = new Map<string, { id: string; name: string; vendorType?: string }>();
    for (const v of activeWorkspace?.vendors ?? []) {
      map.set(v.id, v);
    }
    for (const v of customVendors) {
      if (!map.has(v.id)) map.set(v.id, v);
    }
    return Array.from(map.values());
  }, [activeWorkspace?.vendors, customVendors]);

  // Load materials if not provided
  useEffect(() => {
    if (open && !propMaterials) {
      setLoadingMaterials(true);
      api<{ items: MaterialItem[] }>("/materials?activeOnly=true")
        .then((res) => {
          setInternalMaterials(res.items || []);
        })
        .catch(() => {})
        .finally(() => {
          setLoadingMaterials(false);
        });
    }
  }, [open, propMaterials]);

  // Fetch workspace if not provided via props
  useEffect(() => {
    if (open && !propWorkspace) {
      setLoadingWorkspace(true);
      api<EmployeeMoneyWorkspaceResponse>("/employee-money-management/workspace")
        .then((data) => {
          setInternalWorkspace(data);
          const defaultProj =
            initialProjectId && data.assignedProjects.some((p) => p.id === initialProjectId)
              ? initialProjectId
              : (data.assignedProjects[0]?.id ?? "");
          setPurProjectId((prev) => prev || defaultProj);
          setPurVendorId((prev) => prev || (data.vendors[0]?.id ?? ""));
        })
        .catch((err) => {
          setPurError(err instanceof Error ? err.message : "Failed to load workspace data");
        })
        .finally(() => {
          setLoadingWorkspace(false);
        });
    }
  }, [open, propWorkspace, initialProjectId]);

  // Sync project/vendor defaults if propWorkspace is provided
  useEffect(() => {
    if (propWorkspace) {
      const defaultProj =
        initialProjectId && propWorkspace.assignedProjects.some((p) => p.id === initialProjectId)
          ? initialProjectId
          : (propWorkspace.assignedProjects[0]?.id ?? "");
      setPurProjectId((prev) =>
        prev && propWorkspace.assignedProjects.some((p) => p.id === prev) ? prev : defaultProj,
      );
      setPurVendorId((prev) =>
        prev && propWorkspace.vendors.some((v) => v.id === prev)
          ? prev
          : (propWorkspace.vendors[0]?.id ?? ""),
      );
    }
  }, [propWorkspace, initialProjectId]);

  // Reset form when modal closes
  useEffect(() => {
    if (!open) {
      setPurNotes("");
      setPurItems([createEmptyPurchaseItem()]);
      setPurManualAmount("");
      setPurReceipt(null);
      setPurError("");
      setShowVendorCreateDialog(false);
    }
  }, [open]);

  const commonEmployeeWallet = activeWorkspace?.usesCommonEmployeeWallet && !activeWorkspace.isAdmin;

  // Legacy project balances and the shared operational wallet.
  const projectBalanceMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const acc of activeWorkspace?.balances?.accounts ?? []) {
      map.set(acc.projectId, (map.get(acc.projectId) ?? 0) + acc.availablePaise);
    }
    return map;
  }, [activeWorkspace?.balances?.accounts]);

  // Purchase total calculation from filled items
  const calculatedItemsTotalPaise = useMemo(() => {
    return nonEmptyItems.reduce((sum, item) => {
      const qty = Number(item.quantity);
      const unitPaise = rupeesToPaise(item.unitPriceRupees || "0");
      if (!Number.isFinite(qty) || qty <= 0 || unitPaise <= 0) return sum;
      return sum + Math.round(qty * unitPaise);
    }, 0);
  }, [nonEmptyItems]);

  const effectiveTotalPaise =
    nonEmptyItems.length > 0
      ? calculatedItemsTotalPaise
      : rupeesToPaise(purManualAmount || "0");

  const handleVendorCreated = async (vendor: CreatedVendor) => {
    const created = { id: vendor.id, name: vendor.name, vendorType: vendor.vendorType };
    setCustomVendors((prev) => [created, ...prev.filter((item) => item.id !== vendor.id)]);
    setPurVendorId(vendor.id);
    setShowVendorCreateDialog(false);
  };

  const handleRecordPurchaseSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPurError("");

    if (!purProjectId) {
      setPurError("Please select an assigned project.");
      return;
    }
    if (!purVendorId) {
      setPurError("Please select a vendor.");
      return;
    }

    const hasItems = nonEmptyItems.length > 0;

    // Validate bill-only expense requirements
    if (!hasItems) {
      if (!purReceipt) {
        setPurError("A bill or receipt upload is required when no material line items are entered.");
        return;
      }
      const manualPaise = rupeesToPaise(purManualAmount || "0");
      if (manualPaise <= 0) {
        setPurError("Please enter a valid positive total amount.");
        return;
      }
    }

    const itemsPayload = [];
    if (hasItems) {
      for (const item of purItems) {
        // If an item remains completely empty, ignore it during submission
        if (isItemCompletelyEmpty(item)) {
          continue;
        }

        const name = item.materialName.trim();
        const qty = Number(item.quantity);
        const unitPricePaise = rupeesToPaise(item.unitPriceRupees || "0");
        if (!name) {
          setPurError("Please select a material for all active line items.");
          return;
        }
        if (!Number.isFinite(qty) || qty <= 0) {
          setPurError(`Quantity for "${name}" must be greater than zero.`);
          return;
        }
        if (unitPricePaise <= 0) {
          setPurError(`Unit price for "${name}" must be greater than zero.`);
          return;
        }
        itemsPayload.push({
          materialId: item.materialId || undefined,
          materialName: name,
          quantity: qty,
          unit: item.unit,
          unitPricePaise,
        });
      }
    }

    if (effectiveTotalPaise <= 0) {
      setPurError("Total purchase amount must be greater than zero.");
      return;
    }

    if (!expenseOnly && !hideProjectBalanceInDropdown && !activeWorkspace?.usesCommonCompanyWallet) {
      const availableForProj = projectBalanceMap.get(commonEmployeeWallet ? "" : purProjectId) ?? 0;
      if (effectiveTotalPaise > availableForProj) {
        setPurError(
          `Insufficient wallet balance (Available: ${formatCurrencyInr(availableForProj)}).`,
        );
        return;
      }
    }

    if (purReceipt && purReceipt.size > 10 * 1024 * 1024) {
      setPurError("Receipt file size cannot exceed 10 MB.");
      return;
    }

    setPurSubmitting(true);
    try {
      const payload = {
        projectId: purProjectId,
        vendorId: purVendorId,
        purchaseDate: purDate,
        notes: purNotes.trim(),
        amountPaise: hasItems ? undefined : effectiveTotalPaise,
        items: itemsPayload,
        idempotencyKey: purchaseKey.current,
      };

      const formData = new FormData();
      formData.append("payload", JSON.stringify(payload));
      if (purReceipt) {
        formData.append("receipt", purReceipt);
      }

      await api("/employee-money-management/purchases", {
        method: "POST",
        body: formData,
      });

      purchaseKey.current = crypto.randomUUID();
      onClose();
      setPurNotes("");
      setPurItems([createEmptyPurchaseItem()]);
      setPurManualAmount("");
      setPurReceipt(null);
      if (onSuccess) {
        onSuccess();
      }
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (err: unknown) {
      setPurError(err instanceof Error ? err.message : "Failed to record expense.");
    } finally {
      setPurSubmitting(false);
    }
  };

  return (
    <>
    <Dialog open={open} onClose={onClose} title={title}>
      {loadingWorkspace ? (
        <div className="py-6 text-center text-xs text-stone-500">
          Loading project and vendor data…
        </div>
      ) : !activeWorkspace?.assignedProjects.length ? (
        <div className="text-xs text-stone-600">
          You are not assigned to any active projects.
        </div>
      ) : (
        <form onSubmit={handleRecordPurchaseSubmit} className="space-y-4">
          {purError && <ErrorNotice message={purError} />}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="pur-project"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Project
              </label>
              <select
                id="pur-project"
                value={purProjectId}
                onChange={(e) => setPurProjectId(e.target.value)}
                required
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
              >
                {activeWorkspace.assignedProjects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.name}
                    {!expenseOnly && !hideProjectBalanceInDropdown && !activeWorkspace.usesCommonCompanyWallet && !commonEmployeeWallet &&
                      ` (Avail: ${formatCurrencyInr(projectBalanceMap.get(proj.id) ?? 0)})`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="pur-vendor"
                  className="block text-xs font-semibold text-stone-700"
                >
                  Vendor
                </label>
                <button
                  type="button"
                  onClick={() => setShowVendorCreateDialog(true)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#345CF4] hover:text-[#2347D6]"
                >
                  <Plus size={12} />
                  <span>Add Vendor</span>
                </button>
              </div>
              <select
                id="pur-vendor"
                value={purVendorId}
                onChange={(e) => setPurVendorId(e.target.value)}
                required={allVendors.length > 0}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
              >
                {allVendors.length === 0 ? (
                  <option value="">No vendors found — click Add Vendor</option>
                ) : (
                  allVendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} {v.vendorType ? `(${v.vendorType})` : ""}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          {/* Vendor creation is rendered as the shared dialog below. */}

          {/* Material Line Items (Optional) */}
          <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/60 p-3.5">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs font-semibold text-stone-800">
                  Material Line Items
                </span>
                <span className="ml-1 text-[11px] text-stone-500 font-normal">
                  (Optional)
                </span>
              </div>
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  setPurItems((prev) => [...prev, createEmptyPurchaseItem()])
                }
                className="h-7 px-2.5 text-xs gap-1"
              >
                <Plus size={13} />
                <span>Add Item</span>
              </Button>
            </div>

            {purItems.length > 0 && (
              <div className="space-y-3">
                {purItems.map((item, idx) => {
                  const lineTotalPaise = Math.round(
                    Number(item.quantity) * rupeesToPaise(item.unitPriceRupees || "0"),
                  );

                  return (
                    <div
                      key={item.id}
                      className="rounded-lg border border-stone-200 bg-white p-3 space-y-2.5 shadow-sm"
                    >
                      <div className="flex items-center justify-between text-xs text-stone-500 font-medium">
                        <span>Item #{idx + 1}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setPurItems((prev) =>
                              prev.filter((x) => x.id !== item.id),
                            )
                          }
                          className="text-rose-600 hover:text-rose-800"
                          aria-label="Remove item"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-stone-700 mb-1">
                          Material
                        </label>
                        <select
                          value={item.materialId || ""}
                          onChange={(e) => {
                            const selectedId = e.target.value;
                            const mat = activeMaterials.find((m) => m.id === selectedId);
                            setPurItems((prev) =>
                              prev.map((x) =>
                                x.id === item.id
                                  ? {
                                      ...x,
                                      materialId: selectedId,
                                      materialName: mat ? mat.name : "",
                                      unit: mat ? mat.unit : x.unit,
                                    }
                                  : x,
                              ),
                            );
                          }}
                          className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-stone-500 focus:outline-none focus:ring-1 focus:ring-stone-500"
                        >
                          <option value="">
                            {loadingMaterials
                              ? "Loading materials…"
                              : activeMaterials.length === 0
                                ? "No materials available"
                                : "Select Material"}
                          </option>
                          {activeMaterials.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-[11px] text-stone-600 mb-0.5">Qty</label>
                          <Input
                            type="number"
                            min="0.01"
                            step="0.01"
                            placeholder="Qty"
                            value={item.quantity}
                            onChange={(e) =>
                              setPurItems((prev) =>
                                prev.map((x) =>
                                  x.id === item.id
                                    ? { ...x, quantity: e.target.value }
                                    : x,
                                ),
                              )
                            }
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-stone-600 mb-0.5">Unit</label>
                          <select
                            value={item.unit}
                            onChange={(e) =>
                              setPurItems((prev) =>
                                prev.map((x) =>
                                  x.id === item.id
                                    ? { ...x, unit: e.target.value }
                                    : x,
                                ),
                              )
                            }
                            className="w-full rounded-lg border border-stone-300 bg-white px-2 py-2 text-sm text-stone-900"
                          >
                            {employeeMaterialUnits.map((u) => (
                              <option key={u} value={u}>
                                {u}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] text-stone-600 mb-0.5">Unit Price (₹)</label>
                          <Input
                            type="number"
                            min="0.01"
                            step="0.01"
                            placeholder="Price"
                            value={item.unitPriceRupees}
                            onChange={(e) =>
                              setPurItems((prev) =>
                                prev.map((x) =>
                                  x.id === item.id
                                    ? { ...x, unitPriceRupees: e.target.value }
                                    : x,
                                ),
                              )
                            }
                          />
                        </div>
                      </div>

                      <div className="text-right text-xs font-semibold text-stone-700">
                        Line Total: {formatCurrencyInr(lineTotalPaise)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Total Amount Section */}
          {nonEmptyItems.length === 0 ? (
            <div>
              <label
                htmlFor="pur-amount"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Total Amount (₹) <span className="text-rose-500">*</span>
              </label>
              <Input
                id="pur-amount"
                type="number"
                min="0.01"
                step="0.01"
                placeholder="Enter bill total (e.g. 2500)"
                value={purManualAmount}
                onChange={(e) => setPurManualAmount(e.target.value)}
                required={nonEmptyItems.length === 0}
              />
            </div>
          ) : (
            <div className="rounded-xl bg-stone-100 px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-700">
                Calculated Total Amount
              </span>
              <span className="text-base font-extrabold text-[#17243B]">
                {formatCurrencyInr(calculatedItemsTotalPaise)}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="pur-date"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Purchase Date
              </label>
              <Input
                id="pur-date"
                type="date"
                value={purDate}
                onChange={(e) => setPurDate(e.target.value)}
                required
              />
            </div>

            <div>
              <label
                htmlFor="pur-receipt"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Bill / Receipt Upload{" "}
                {nonEmptyItems.length === 0 ? (
                  <span className="text-rose-500">*</span>
                ) : (
                  <span className="text-stone-400 font-normal">(optional)</span>
                )}
              </label>
              <input
                id="pur-receipt"
                type="file"
                accept="image/*,.heic,.heif,.bmp,.tif,.tiff,application/pdf"
                onChange={(e) =>
                  setPurReceipt(e.target.files?.[0] ?? null)
                }
                required={nonEmptyItems.length === 0}
                className="block w-full text-xs text-stone-600 file:mr-2 file:rounded-lg file:border file:border-stone-200 file:bg-stone-50 file:px-2.5 file:py-1.5 file:text-xs file:font-semibold file:text-stone-700"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="pur-notes"
              className="block text-xs font-semibold text-stone-700 mb-1"
            >
              Notes (optional)
            </label>
            <textarea
              id="pur-notes"
              rows={2}
              placeholder="Add any additional details or remarks"
              value={purNotes}
              onChange={(e) => setPurNotes(e.target.value)}
              className="w-full rounded-lg border border-stone-300 bg-white p-2.5 text-xs text-stone-900 focus:border-stone-500 focus:outline-none focus:ring-1 focus:ring-stone-500"
            />
          </div>

          <div className="flex items-center justify-between border-t border-stone-200 pt-3">
            <div>
              {onBack && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={onBack}
                  disabled={purSubmitting}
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
                disabled={purSubmitting}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={purSubmitting}
                className="bg-[#16A085] hover:bg-[#12806a]"
              >
                {purSubmitting
                  ? "Recording…"
                  : title === "Record Expense"
                    ? "Record Expense"
                    : title === "Record Payment"
                      ? "Record Payment"
                      : "Record Purchase"}
              </Button>
            </div>
          </div>
        </form>
      )}
    </Dialog>
    <VendorCreateDialog open={showVendorCreateDialog} onClose={() => setShowVendorCreateDialog(false)} onCreated={handleVendorCreated} />
    </>
  );
}

export default RecordPurchaseModal;
