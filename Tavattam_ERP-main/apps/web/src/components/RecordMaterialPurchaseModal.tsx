import { useState, useEffect, useRef, type FormEvent } from "react";
import { Plus, Trash2, Upload, FileText, X, ChevronDown, Search, Check, AlertCircle, Calendar } from "lucide-react";
import {
  formatCurrencyInr,
  rupeesToPaise,
  type EmployeeMaterialPurchaseRecord,
  type EmployeeMoneyWorkspaceResponse,
  type ExpensePaymentMethod,
} from "@tavattam/shared";
import { Button, Dialog, Dropdown, ErrorNotice, Input } from "./ui";
import { api } from "../lib/api";
import { localIsoDate } from "../lib/dates";
import {
  VendorCreateDialog,
  type CreatedVendor,
} from "./VendorCreateDialog";

export interface RecordMaterialPurchaseModalProps {
  open: boolean;
  onClose: () => void;
  workspace?: EmployeeMoneyWorkspaceResponse | null;
  initialProjectId?: string;
  purchaseToEdit?: EmployeeMaterialPurchaseRecord | null;
  onSuccess?: () => void;
}

export interface PurchaseItemRow {
  id: string;
  materialId: string;
  materialName: string;
  quantity: string;
  totalPrice: string;
  unit: string;
}

export interface VendorOption {
  id: string;
  name: string;
  vendorType?: string;
  isActive?: boolean;
}

export interface MaterialOption {
  id: string;
  name: string;
  unit: string;
  description?: string;
  status?: string;
}

const PAYMENT_MODE_OPTIONS: { value: ExpensePaymentMethod; label: string }[] = [
  { value: "CASH", label: "Cash" },
  { value: "UPI", label: "UPI" },
  { value: "BANK_TRANSFER", label: "Bank Transfer" },
  { value: "CHEQUE", label: "Cheque" },
  { value: "OTHER", label: "Other" },
];

const MATERIAL_UNIT_OPTIONS = ["Nos", "Bags", "Kg", "Tonne", "Sq.Ft", "Cu.Ft", "Litre", "Metre", "Bundle", "Brass", "Trip", "Load", "Box", "Roll"];

function formatPurchaseDateDisplay(value: string) {
  const [year, month, day] = value.slice(0, 10).split("-");
  return year && month && day ? `${day}-${month}-${year}` : "Select date";
}

function createDefaultItemRow(): PurchaseItemRow {
  return {
    id: crypto.randomUUID(),
    materialId: "",
    materialName: "",
    quantity: "",
    totalPrice: "",
    unit: "Nos",
  };
}

export function RecordMaterialPurchaseModal({
  open,
  onClose,
  workspace,
  initialProjectId,
  purchaseToEdit,
  onSuccess,
}: RecordMaterialPurchaseModalProps) {
  const [projectId, setProjectId] = useState<string>(initialProjectId ?? "");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [payingNow, setPayingNow] = useState("");
  const [paymentAmountManuallyEdited, setPaymentAmountManuallyEdited] = useState(false);
  const [requestKey, setRequestKey] = useState("");
  const [paymentMode, setPaymentMode] = useState<ExpensePaymentMethod | "">("");
  const [notes, setNotes] = useState("");
  const [items, setItems] = useState<PurchaseItemRow[]>([createDefaultItemRow()]);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);

  // Vendor state
  const [vendors, setVendors] = useState<VendorOption[]>([]);
  const [selectedVendorId, setSelectedVendorId] = useState<string>("");
  const [vendorSearchTerm, setVendorSearchTerm] = useState("");
  const [vendorDropdownOpen, setVendorDropdownOpen] = useState(false);
  const [showVendorCreateDialog, setShowVendorCreateDialog] = useState(false);
  const vendorDropdownRef = useRef<HTMLDivElement>(null);
  const vendorSearchInputRef = useRef<HTMLInputElement>(null);

  // Materials state
  const [materials, setMaterials] = useState<MaterialOption[]>([]);
  const [loadingMaterials, setLoadingMaterials] = useState(false);
  const [activeMaterialRowId, setActiveMaterialRowId] = useState<string | null>(null);
  const [materialSearchTerms, setMaterialSearchTerms] = useState<Record<string, string>>({});
  const [creatingMaterialRowId, setCreatingMaterialRowId] = useState<string | null>(null);
  const [materialCreateRowId, setMaterialCreateRowId] = useState<string | null>(null);
  const [newMaterialName, setNewMaterialName] = useState("");
  const [newMaterialUnit, setNewMaterialUnit] = useState("Nos");
  const [newMaterialDescription, setNewMaterialDescription] = useState("");
  const materialDropdownRef = useRef<HTMLDivElement>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const assignedProjects = workspace?.assignedProjects ?? [];
  const isAdmin = workspace?.isAdmin ?? false;

  // Load vendors & materials when modal opens
  const loadVendors = async () => {
    try {
      const res = await api<{ items: VendorOption[] }>("/vendors");
      if (res?.items) {
        setVendors(res.items.filter((v) => v.isActive !== false));
      }
    } catch {
      // Ignore load error
    }
  };

  const loadMaterials = async () => {
    try {
      setLoadingMaterials(true);
      const res = await api<{ items: MaterialOption[] }>("/materials");
      if (res?.items) {
        setMaterials(res.items.filter((m) => m.status === "ACTIVE" || !m.status));
      }
    } catch {
      // Ignore load error
    } finally {
      setLoadingMaterials(false);
    }
  };

  useEffect(() => {
    if (open) {
      setPayingNow("");
      setPaymentAmountManuallyEdited(false);
      setRequestKey(crypto.randomUUID());
      if (purchaseToEdit) {
        setProjectId(
          purchaseToEdit.projectId ||
            (purchaseToEdit.projectName === "Company Expense" ||
            purchaseToEdit.projectName === "Company-wide"
              ? "COMPANY"
              : "")
        );
        setPurchaseDate(purchaseToEdit.purchaseDate ? purchaseToEdit.purchaseDate.slice(0, 10) : "");
        setSelectedVendorId(purchaseToEdit.vendorId || "");
        setPaymentMode((purchaseToEdit.paymentMethod as ExpensePaymentMethod) || "");
        setNotes(purchaseToEdit.notes || "");
        setReceiptFile(null);
        if (purchaseToEdit.items && purchaseToEdit.items.length > 0) {
          setItems(
            purchaseToEdit.items.map((it) => ({
              id: it.id || crypto.randomUUID(),
              materialId: it.materialId || "",
              materialName: it.materialName || "",
              quantity: it.quantity ? String(it.quantity) : "",
              totalPrice: it.totalPaise ? (it.totalPaise / 100).toFixed(2) : "",
              unit: it.unit || "Nos",
            }))
          );
        } else {
          setItems([createDefaultItemRow()]);
        }
      } else {
        // New purchase: reset everything and use today's company-local date.
        setProjectId(initialProjectId || "");
        setPurchaseDate(localIsoDate());
        setSelectedVendorId("");
        setPaymentMode("");
        setNotes("");
        setReceiptFile(null);
        setItems([createDefaultItemRow()]);
      }
      setVendorSearchTerm("");
      setVendorDropdownOpen(false);
      setShowVendorCreateDialog(false);
      setMaterialSearchTerms({});
      setActiveMaterialRowId(null);
      setError("");
      void loadVendors();
      void loadMaterials();
    }
  }, [open, initialProjectId, purchaseToEdit]);

  // Click outside listener for dropdowns
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (vendorDropdownRef.current && !vendorDropdownRef.current.contains(target)) {
        setVendorDropdownOpen(false);
      }
      if (materialDropdownRef.current && !materialDropdownRef.current.contains(target)) {
        setActiveMaterialRowId(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Focus vendor search on open
  useEffect(() => {
    if (vendorDropdownOpen) {
      setTimeout(() => {
        vendorSearchInputRef.current?.focus();
      }, 50);
    }
  }, [vendorDropdownOpen]);

  const selectedVendor = vendors.find((v) => v.id === selectedVendorId);

  const filteredVendors = vendors.filter((v) =>
    v.name.toLowerCase().includes(vendorSearchTerm.trim().toLowerCase()),
  );

  const handleVendorCreated = async (vendor: CreatedVendor) => {
    await loadVendors();
    setVendors((current) => current.some((item) => item.id === vendor.id)
      ? current
      : [...current, vendor].sort((a, b) => a.name.localeCompare(b.name)));
    setSelectedVendorId(vendor.id);
    setVendorSearchTerm("");
    setVendorDropdownOpen(false);
    setShowVendorCreateDialog(false);
  };

  const handleUpdateItem = (
    id: string,
    field: "quantity" | "totalPrice",
    val: string,
  ) => {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: val } : item)),
    );
  };

  const handleSelectMaterial = (rowId: string, material: MaterialOption) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === rowId
          ? {
              ...item,
              materialId: material.id,
              materialName: material.name,
              unit: material.unit || "Nos",
            }
          : item,
      ),
    );
    setActiveMaterialRowId(null);
    setMaterialSearchTerms((prev) => ({ ...prev, [rowId]: "" }));
  };

  const openMaterialCreate = (rowId: string) => {
    setActiveMaterialRowId(null);
    setMaterialCreateRowId(rowId);
    setNewMaterialName(materialSearchTerms[rowId]?.trim() || "");
    setNewMaterialUnit("Nos");
    setNewMaterialDescription("");
  };

  const saveNewMaterial = async (event: FormEvent) => {
    event.preventDefault();
    const rowId = materialCreateRowId;
    const name = newMaterialName.trim();
    if (!rowId || !name) return;
    const existing = materials.find((m) => m.name.trim().toLowerCase() === name.toLowerCase());
    if (existing) {
      handleSelectMaterial(rowId, existing);
      setMaterialCreateRowId(null);
      return;
    }
    try {
      setCreatingMaterialRowId(rowId);
      setError("");
      const res = await api<MaterialOption>("/materials", {
        method: "POST",
        body: JSON.stringify({ name, unit: newMaterialUnit, description: newMaterialDescription.trim() }),
      });
      setMaterials((prev) => [...prev, res].sort((a, b) => a.name.localeCompare(b.name)));
      handleSelectMaterial(rowId, res);
      setMaterialCreateRowId(null);
      window.dispatchEvent(new Event("tavattam:materials-updated"));
    } catch (err: any) {
      setError(err?.message || "Failed to create material.");
    } finally {
      setCreatingMaterialRowId(null);
    }
  };

  const handleAddItem = () => {
    setItems((prev) => [...prev, createDefaultItemRow()]);
  };

  const handleRemoveItem = (id: string) => {
    setItems((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((item) => item.id !== id);
    });
  };

  // Grand total in rupees
  const grandTotalRupees = items.reduce((acc, item) => {
    const p = parseFloat(item.totalPrice) || 0;
    return acc + (p > 0 ? p : 0);
  }, 0);
  const totalPaise = rupeesToPaise(grandTotalRupees.toFixed(2));
  useEffect(() => {
    if (!open || paymentAmountManuallyEdited) return;
    setPayingNow(grandTotalRupees > 0 ? grandTotalRupees.toFixed(2) : "");
  }, [open, grandTotalRupees, paymentAmountManuallyEdited]);

  const paymentAmountPaise = rupeesToPaise(payingNow || "0");
  const paymentType: "FULL" | "PARTIAL" | "UNPAID" = paymentAmountPaise <= 0
    ? "UNPAID"
    : paymentAmountPaise >= totalPaise
      ? "FULL"
      : "PARTIAL";

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");

    if (!projectId || !projectId.trim()) {
      setError("Project is required. Please select a project or Company Expense.");
      return;
    }

    if (!purchaseDate) {
      setError("Purchase Date is required. Please select a purchase date.");
      return;
    }

    if (!selectedVendorId || !selectedVendorId.trim()) {
      setError("Vendor is required. Please select or add a vendor.");
      return;
    }

    if (paymentAmountPaise < 0 || paymentAmountPaise > totalPaise) {
      setError("Payment Amount cannot be negative or exceed the total purchase value.");
      return;
    }

    if (paymentType !== "UNPAID" && !paymentMode) {
      setError("Payment Mode is required. Please select a payment mode.");
      return;
    }

    if (items.length === 0) {
      setError("At least one material item is required.");
      return;
    }

    const preparedItems: {
      materialId?: string | null;
      materialName: string;
      quantity: number;
      totalPaise: number;
      unitPricePaise: number;
      unit: string;
    }[] = [];

    for (let i = 0; i < items.length; i++) {
      const row = items[i];
      if (!row) continue;
      const trimmedName = row.materialName.trim();
      if (!trimmedName || !row.materialId) {
        setError(`Please select a material for item #${i + 1}.`);
        return;
      }
      if (!row.quantity || !row.quantity.trim()) {
        setError(`Quantity is required for item #${i + 1}.`);
        return;
      }
      const qty = parseFloat(row.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        setError(`Valid positive quantity is required for item #${i + 1}.`);
        return;
      }
      if (!row.totalPrice || !row.totalPrice.trim()) {
        setError(`Total Price is required for item #${i + 1}.`);
        return;
      }
      const tot = parseFloat(row.totalPrice);
      if (!Number.isFinite(tot) || tot <= 0) {
        setError(`Valid positive Total Price is required for item #${i + 1}.`);
        return;
      }

      const totalPaise = rupeesToPaise(tot.toFixed(2));
      const unitPricePaise = Math.round(totalPaise / qty);
      preparedItems.push({
        materialId: row.materialId || null,
        materialName: trimmedName,
        quantity: qty,
        totalPaise,
        unitPricePaise,
        unit: row.unit || "Nos",
      });
    }

    const totalAmountPaise = preparedItems.reduce((acc, it) => acc + it.totalPaise, 0);
    if (totalAmountPaise <= 0) {
      setError("Total purchase amount must be greater than ₹0.");
      return;
    }

    setSubmitting(true);
    try {
      const summaryNames = preparedItems.map((it) => it.materialName).join(", ");
      const payeeName = selectedVendor ? selectedVendor.name : "Material Purchase";
      const resolvedProjectId = projectId === "COMPANY" ? null : projectId;
      const payload = {
        projectId: resolvedProjectId,
        vendorId: selectedVendorId,
        category: "Materials",
        expenseTypeName: "Materials",
        paymentType: "EXPENSE" as const,
        payeeName,
        amountPaise: totalAmountPaise,
        expenseDate: purchaseDate,
        paymentMethod: paymentType === "UNPAID" ? undefined : paymentMode as ExpensePaymentMethod,
        purchasePayment: paymentType === "PARTIAL" ? { type: "PARTIAL", amountPaise: paymentAmountPaise } : { type: paymentType },
        description: selectedVendor
          ? `Material Purchase from ${selectedVendor.name}: ${summaryNames}`
          : `Material Purchase: ${summaryNames}`,
        notes: notes.trim() || undefined,
        idempotencyKey: requestKey,
        items: preparedItems,
      };

      if (receiptFile) {
        const formData = new FormData();
        formData.append("payload", JSON.stringify(payload));
        formData.append("receipt", receiptFile);
        await api("/employee-money-management/other-expenses", {
          method: "POST",
          body: formData,
        });
      } else {
        await api("/employee-money-management/other-expenses", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }

      // Reset form
      setProjectId("");
      setPurchaseDate("");
      setSelectedVendorId("");
      setPaymentMode("");
      setNotes("");
      setReceiptFile(null);
      setItems([createDefaultItemRow()]);
      setError("");

      onClose();
      if (onSuccess) {
        onSuccess();
      }
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record purchase.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
    <Dialog
      open={open}
      onClose={onClose}
      title="Record Material Purchase"
      className="w-[min(42rem,calc(100%-2rem))] max-w-[672px]"
      contentClassName="p-4 sm:p-5"
    >
      <form onSubmit={handleSubmit} className="space-y-2.5 sm:space-y-3">
        {error && <ErrorNotice message={error} />}

        {/* Row 1: Project & Purchase Date */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
          {/* Project Dropdown */}
          <div>
            <label
              htmlFor="mat-pur-project"
              className="block text-[11px] font-semibold text-[#17243B] mb-0.5"
            >
              Purchase For <span className="text-rose-500">*</span>
            </label>
            <Dropdown
              id="mat-pur-project"
              ariaLabel="Select Project"
              value={projectId}
              placeholder="Select"
              withinDialog
              matchTriggerWidth
              onChange={(value) => {
                setProjectId(value);
              }}
              options={[
                { value: "", label: "Select" },
                { value: "COMPANY", label: "Company Expense" },
                ...assignedProjects.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </div>

          {/* Purchase Date */}
          <div>
            <label
              htmlFor="mat-pur-date"
              className="block text-[11px] font-semibold text-[#17243B] mb-0.5"
            >
              Purchase Date <span className="text-rose-500">*</span>
            </label>
            <div className="relative flex h-9 items-center overflow-hidden rounded-lg border border-[#E5EAF2] bg-white transition focus-within:border-[#345CF4] focus-within:ring-1 focus-within:ring-[#345CF4]">
              <span className={`pointer-events-none px-2.5 text-xs ${purchaseDate ? "text-[#17243B]" : "text-[#8F9CAE]"}`}>
                {formatPurchaseDateDisplay(purchaseDate)}
              </span>
              <Input
                id="mat-pur-date"
                type="date"
                value={purchaseDate}
                onChange={(e) => setPurchaseDate(e.target.value)}
                required
                aria-label="Purchase Date"
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
              <Calendar size={14} className="pointer-events-none absolute right-2.5 text-[#69768B]" />
            </div>
          </div>
        </div>

        {/* Row 2: Searchable & Creatable Vendor Dropdown */}
        <div>
          <label className="block text-[11px] font-semibold text-[#17243B] mb-0.5">
            Vendor <span className="text-rose-500">*</span>
          </label>
          <div className="relative" ref={vendorDropdownRef}>
            <button
              type="button"
              onClick={() => {
                setVendorDropdownOpen((prev) => !prev);
                setVendorSearchTerm("");
              }}
              className="flex h-9 w-full items-center justify-between rounded-xl border border-[#E5EAF2] bg-white px-2.5 text-left text-xs text-[#17243B] transition-all focus:outline-none focus-visible:border-[#345CF4] focus-visible:ring-2 focus-visible:ring-[#345CF4]/20"
            >
              <span className={selectedVendor ? "font-medium text-[#17243B]" : "text-[#8F9CAE]"}>
                {selectedVendor ? selectedVendor.name : "Select or search vendor..."}
              </span>
              <div className="flex items-center gap-1">
                {selectedVendor && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedVendorId("");
                    }}
                    className="p-0.5 text-[#8F9CAE] hover:text-rose-600 rounded"
                    title="Clear vendor selection"
                  >
                    <X size={13} />
                  </button>
                )}
                <ChevronDown size={14} className="text-[#69768B]" />
              </div>
            </button>

            {vendorDropdownOpen && (
              <div className="absolute z-30 mt-1.5 w-full overflow-hidden rounded-xl border border-[#E5EAF2] bg-white p-1.5 shadow-xl">
                {/* Search input */}
                <div className="flex items-center gap-1.5 border-b border-[#E5EAF2] p-1.5">
                  <div className="relative w-full">
                    <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#69768B]" />
                    <input
                      ref={vendorSearchInputRef}
                      type="text"
                      placeholder="Search vendor name..."
                      value={vendorSearchTerm}
                      onChange={(e) => setVendorSearchTerm(e.target.value)}
                      className="h-8 w-full rounded-xl border border-[#E5EAF2] bg-[#F5F7FB]/70 pl-8 pr-7 text-xs text-[#17243B] placeholder-[#8F9CAE] outline-none shadow-none transition focus:!border-slate-300 focus:bg-white focus:!outline-none focus:!ring-1 focus:!ring-slate-200 focus:!shadow-none focus-visible:!border-slate-300 focus-visible:!outline-none focus-visible:!ring-1 focus-visible:!ring-slate-200 focus-visible:!shadow-none"
                    />
                  </div>
                  {vendorSearchTerm && (
                    <button
                      type="button"
                      onClick={() => setVendorSearchTerm("")}
                      className="text-[#8F9CAE] hover:text-[#17243B]"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                {/* Vendors List */}
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
                  {filteredVendors.length > 0 ? (
                    filteredVendors.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => {
                          setSelectedVendorId(v.id);
                          setVendorDropdownOpen(false);
                          setVendorSearchTerm("");
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                          selectedVendorId === v.id
                            ? "bg-[#345CF4]/10 text-[#345CF4] font-medium"
                            : "hover:bg-[#F5F7FB] text-[#17243B]"
                        }`}
                      >
                        <span className="truncate">{v.name}</span>
                        {selectedVendorId === v.id && <Check size={13} className="text-[#345CF4] shrink-0 ml-2" />}
                      </button>
                    ))
                  ) : (
                    <div className="px-3 py-2 text-[11px] text-[#8F9CAE] text-center">
                      No matching vendors found
                    </div>
                  )}

                  {/* Add New Vendor Option */}
                  <button
                    type="button"
                    onClick={() => {
                      setVendorDropdownOpen(false);
                      setShowVendorCreateDialog(true);
                    }}
                    className="flex w-full items-center gap-1.5 rounded-lg border-t border-[#E5EAF2] px-3 py-2 text-left text-xs font-semibold text-[#345CF4] transition-colors hover:bg-[#345CF4]/10"
                  >
                    <Plus size={13} className="shrink-0" />
                    <span>Add New Vendor</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Material Items Section */}
        <div className="rounded-lg bg-[#F5F7FB]/60 p-2.5 space-y-2">
          <div className="flex items-center justify-between pb-0.5">
            <div>
              <span className="text-xs font-semibold text-[#17243B]">Material Items</span>
              <span className="text-rose-500 text-xs ml-0.5">*</span>
            </div>
            <button
              type="button"
              onClick={handleAddItem}
              className="inline-flex items-center gap-1 rounded bg-[#345CF4]/10 px-2 py-0.5 text-[11px] font-medium text-[#345CF4] hover:bg-[#345CF4]/20 transition-colors"
            >
              <Plus size={11} />
              <span>Add Item</span>
            </button>
          </div>

          {materials.length === 0 && !loadingMaterials && (
            <div className="flex items-center gap-2 p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px]">
              <AlertCircle size={14} className="shrink-0 text-amber-600" />
              <span>No materials available. Type in the dropdown to create one.</span>
            </div>
          )}

          <div className="space-y-1.5" ref={materialDropdownRef}>
            {items.map((row, idx) => {
              const rowSearch = materialSearchTerms[row.id] || "";
              const filteredMaterials = materials.filter((m) =>
                m.name.toLowerCase().includes(rowSearch.trim().toLowerCase()),
              );
              return (
                <div
                  key={row.id}
                  className="grid grid-cols-12 items-end gap-1.5 border-b border-[#E5EAF2] bg-white px-1 py-2 first:pt-1 last:border-b-0 sm:gap-2"
                >
                  {/* Material Dropdown */}
                  <div className="col-span-6 relative">
                    <label className="block text-[10px] font-medium text-[#69768B] mb-0.5">
                      Material #{idx + 1} <span className="text-rose-500">*</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => {
                        setActiveMaterialRowId((prev) => (prev === row.id ? null : row.id));
                        setMaterialSearchTerms((prev) => ({ ...prev, [row.id]: "" }));
                      }}
                      className="flex h-8 w-full items-center justify-between truncate rounded-lg border border-[#E5EAF2] bg-white px-2 py-1 text-left text-xs text-[#17243B] transition-all focus:outline-none focus-visible:border-[#345CF4] focus-visible:ring-2 focus-visible:ring-[#345CF4]/20"
                    >
                      <span className={row.materialName ? "font-medium text-[#17243B] truncate" : "text-[#8F9CAE] truncate"}>
                        {row.materialName ? `${row.materialName}${row.unit ? ` (${row.unit})` : ""}` : "Select material…"}
                      </span>
                      <ChevronDown size={13} className="text-[#69768B] shrink-0 ml-1" />
                    </button>

                    {/* Popover Material Dropdown */}
                    {activeMaterialRowId === row.id && (
                      <div className="absolute left-0 top-full z-40 mt-1.5 w-full min-w-[220px] max-w-[calc(100vw-3rem)] overflow-hidden rounded-xl border border-[#E5EAF2] bg-white p-1.5 shadow-xl">
                        {/* Search input with consistent padding and full width */}
                        <div className="border-b border-[#E5EAF2] p-1.5">
                          <div className="relative">
                            <Search
                              size={13}
                              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8F9CAE] pointer-events-none"
                            />
                            <input
                              type="text"
                              placeholder="Search materials..."
                              value={rowSearch}
                              onChange={(e) =>
                                setMaterialSearchTerms((prev) => ({ ...prev, [row.id]: e.target.value }))
                              }
                              autoFocus
                              className="h-8 w-full rounded-xl border border-[#E5EAF2] bg-[#F5F7FB]/70 pl-8 pr-7 text-xs text-[#17243B] placeholder-[#8F9CAE] outline-none transition focus:border-[#345CF4] focus:bg-white focus:ring-1 focus:ring-[#345CF4]/20"
                            />
                            {rowSearch && (
                              <button
                                type="button"
                                onClick={() => setMaterialSearchTerms((prev) => ({ ...prev, [row.id]: "" }))}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8F9CAE] hover:text-[#17243B] p-0.5 rounded"
                                title="Clear search"
                              >
                                <X size={12} />
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Material options list */}
                        <div className="max-h-48 overflow-y-auto divide-y divide-[#F5F7FB]">
                          {filteredMaterials.length > 0 ? (
                            filteredMaterials.map((m) => {
                              const isSelected = row.materialId === m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => handleSelectMaterial(row.id, m)}
                                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                                    isSelected
                                      ? "bg-[#345CF4]/10 text-[#345CF4] font-semibold"
                                      : "hover:bg-[#F5F7FB] text-[#17243B]"
                                  }`}
                                >
                                  <span className="truncate">{m.name}</span>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {m.unit && (
                                      <span
                                        className={`text-[11px] font-normal ${
                                          isSelected ? "text-[#345CF4]/80" : "text-[#8F9CAE]"
                                        }`}
                                      >
                                        {m.unit}
                                      </span>
                                    )}
                                    {isSelected && (
                                      <Check size={13} className="text-[#345CF4] shrink-0" />
                                    )}
                                  </div>
                                </button>
                              );
                            })
                          ) : (
                            <div className="px-3 py-2.5 text-[11px] text-[#8F9CAE] text-center">
                              {materials.length === 0
                                ? "No materials available yet"
                                : `No materials match "${rowSearch}"`}
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => openMaterialCreate(row.id)}
                            className="flex w-full items-center gap-1.5 rounded-lg border-t border-[#E5EAF2] bg-[#F5F7FB]/40 px-3 py-2 text-left text-xs font-semibold text-[#345CF4] transition-colors hover:bg-[#345CF4]/10"
                          >
                            <Plus size={13} className="shrink-0" />
                            <span className="truncate">Add New Material</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Quantity */}
                  <div className="col-span-3">
                    <label className="block text-[10px] font-medium text-[#69768B] mb-0.5">
                      Quantity
                    </label>
                    <Input
                      type="number"
                      step="any"
                      min="0.01"
                      placeholder="Qty"
                      value={row.quantity}
                      onChange={(e) => handleUpdateItem(row.id, "quantity", e.target.value)}
                      required
                      className="h-8 w-full text-xs px-2 py-1"
                    />
                  </div>

                  {/* Total Price */}
                  <div className="col-span-2 relative">
                    <label className="block text-[10px] font-medium text-[#69768B] mb-0.5">
                      Total (₹)
                    </label>
                    <div className="relative">
                      <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-xs text-[#69768B]">
                        ₹
                      </span>
                      <Input
                        type="number"
                        step="any"
                        min="0.01"
                        placeholder="0.00"
                        value={row.totalPrice}
                        onChange={(e) => handleUpdateItem(row.id, "totalPrice", e.target.value)}
                        required
                        className="h-8 w-full pl-4 pr-1 text-xs py-1"
                      />
                    </div>
                  </div>

                  {/* Remove button */}
                  <div className="col-span-1 text-right pt-2.5">
                    <button
                      type="button"
                      onClick={() => handleRemoveItem(row.id)}
                      disabled={items.length <= 1}
                      className={`p-1 rounded transition-colors ${
                        items.length <= 1
                          ? "text-slate-300 cursor-not-allowed"
                          : "text-[#69768B] hover:text-rose-600 hover:bg-rose-50"
                      }`}
                      title={items.length <= 1 ? "At least one item required" : "Remove item"}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3">
          <div>
            <label htmlFor="mat-pur-total-value" className="block text-[11px] font-semibold text-[#17243B] mb-0.5">Total Purchase Value</label>
            <Input
              id="mat-pur-total-value"
              value={(totalPaise / 100).toFixed(2)}
              readOnly
              className="h-9 w-full bg-slate-50 text-xs font-semibold"
            />
          </div>
          <div>
            <label htmlFor="mat-pur-payment-amount" className="block text-[11px] font-semibold text-[#17243B] mb-0.5">Payment Amount</label>
            <Input
              id="mat-pur-payment-amount"
              type="number"
              min="0"
              max={(totalPaise / 100).toFixed(2)}
              step="0.01"
              value={payingNow}
              onChange={(event) => {
                setPaymentAmountManuallyEdited(true);
                setPayingNow(event.target.value);
              }}
              className="h-9 w-full text-xs"
            />
          </div>
        </div>

        {paymentType !== "UNPAID" && <div>
          <div className="mb-1 flex items-center justify-between">
            <label htmlFor="mat-pur-payment-mode" className="block text-[11px] font-semibold text-[#17243B] mb-0.5">
              Payment Mode <span className="text-rose-500">*</span>
            </label>
            <span className="text-[11px] font-semibold text-[#69768B]">{paymentType === "FULL" ? "Full Payment" : "Partial Payment"}</span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {PAYMENT_MODE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setPaymentMode(option.value)}
                className={`min-h-9 rounded-lg border px-2 py-2 text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--royal)]/40 ${paymentMode === option.value
                  ? "border-[var(--royal)] bg-[var(--royal)] font-semibold text-white shadow-sm"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>}

        {/* Notes (Optional) */}
        <div>
          <label
            htmlFor="mat-pur-notes"
            className="block text-[11px] font-semibold text-[#17243B] mb-0.5"
          >
            Notes <span className="text-[#69768B] font-normal">(optional)</span>
          </label>
          <input
            id="mat-pur-notes"
            placeholder="Invoice reference, delivery info, or remarks…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="h-9 w-full rounded-lg border border-[#E5EAF2] bg-white px-2.5 py-1.5 text-xs text-[#17243B] placeholder-[#8F9CAE] focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]"
          />
        </div>

        {/* Receipt / Bill Upload (Optional) */}
        <div>
          <label className="block text-[11px] font-semibold text-[#17243B] mb-0.5">
            Receipt / Bill Upload <span className="text-[#69768B] font-normal">(Optional)</span>
          </label>
          {receiptFile ? (
            <div className="h-9 flex items-center justify-between rounded-lg border border-[#E5EAF2] bg-[#F5F7FB] px-2.5 py-1.5 text-xs">
              <div className="flex items-center gap-1.5 truncate">
                <FileText size={13} className="text-[#345CF4] shrink-0" />
                <span className="truncate text-[#17243B] font-medium">{receiptFile.name}</span>
                <span className="text-[10px] text-[#69768B]">
                  ({(receiptFile.size / 1024).toFixed(0)} KB)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setReceiptFile(null)}
                className="text-[#69768B] hover:text-rose-600 transition-colors p-1"
                title="Remove receipt"
              >
                <X size={13} />
              </button>
            </div>
          ) : (
            <label className="h-9 cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-[#E5EAF2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#17243B] hover:bg-[#F5F7FB] transition-colors">
              <Upload size={13} className="text-[#69768B]" />
              <span>Choose receipt (PDF, JPG, PNG up to 10MB)</span>
              <input
                type="file"
                accept="image/*,.heic,.heif,.bmp,.tif,.tiff,application/pdf"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    if (file.size > 10 * 1024 * 1024) {
                      setError("Receipt file size cannot exceed 10 MB.");
                      return;
                    }
                    setReceiptFile(file);
                    setError("");
                  }
                }}
                className="hidden"
              />
            </label>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[#E5EAF2] pt-2.5 mt-2">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={submitting}
            className="h-8 px-3 text-xs"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={submitting}
            className="h-8 px-3.5 text-xs bg-[#345CF4] hover:bg-[#2347D6] text-white font-medium"
          >
            {submitting ? "Saving…" : "Save Purchase"}
          </Button>
        </div>
      </form>
    </Dialog>
    {showVendorCreateDialog && (
      <VendorCreateDialog
        open
        initialName={vendorSearchTerm}
        onClose={() => setShowVendorCreateDialog(false)}
        onCreated={handleVendorCreated}
      />
    )}
    {materialCreateRowId && (
      <Dialog
        open
        title="Add New Material"
        onClose={() => creatingMaterialRowId !== materialCreateRowId && setMaterialCreateRowId(null)}
        className="max-w-md"
      >
        <form onSubmit={(event) => void saveNewMaterial(event)} className="space-y-4">
          <label className="block">
            <span className="label text-xs font-semibold text-[#17243B]">Material Name <span className="text-rose-500">*</span></span>
            <Input value={newMaterialName} onChange={(event) => setNewMaterialName(event.target.value)} placeholder="Enter material name" required minLength={2} autoFocus />
          </label>
          <div>
            <span className="label mb-1 block text-xs font-semibold text-[#17243B]">Unit of Measurement <span className="text-rose-500">*</span></span>
            <Dropdown
              value={newMaterialUnit}
              onChange={setNewMaterialUnit}
              ariaLabel="Unit of measurement"
              withinDialog
              matchTriggerWidth
              options={MATERIAL_UNIT_OPTIONS.map((unit) => ({ value: unit, label: unit }))}
            />
          </div>
          <label className="block">
            <span className="label text-xs font-semibold text-[#17243B]">Description <span className="font-normal text-[#8F9CAE]">(Optional)</span></span>
            <Input value={newMaterialDescription} onChange={(event) => setNewMaterialDescription(event.target.value)} placeholder="Add a short description" />
          </label>
          <div className="flex justify-end gap-2 border-t border-[#E5EAF2] pt-3">
            <Button type="button" variant="secondary" onClick={() => setMaterialCreateRowId(null)} disabled={creatingMaterialRowId === materialCreateRowId}>Cancel</Button>
            <Button type="submit" disabled={creatingMaterialRowId === materialCreateRowId || newMaterialName.trim().length < 2}>
              {creatingMaterialRowId === materialCreateRowId ? "Saving…" : "Save Material"}
            </Button>
          </div>
        </form>
      </Dialog>
    )}
    </>
  );
}

export default RecordMaterialPurchaseModal;
