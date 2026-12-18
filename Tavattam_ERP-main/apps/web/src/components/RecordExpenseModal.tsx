import { useState, useEffect, useRef, useMemo, type FormEvent } from "react";
import { Calendar, Search, Plus, Check, ChevronDown, Loader2, Upload, FileText, Wallet, X } from "lucide-react";
import {
  formatCurrencyInr,
  rupeesToPaise,
  isOperationalExpenseCategory,
  manualExpenseCategoryMessage,
  type EmployeeMoneyWorkspaceResponse,
  type ExpensePaymentMethod,
} from "@tavattam/shared";
import { Button, Dialog, ErrorNotice, Input } from "./ui";
import { api } from "../lib/api";
import { formatRangeDisplayDate, localIsoDate } from "../lib/dates";

export interface ExpenseTypeItem {
  id: string;
  name: string;
  code?: string;
  isActive?: boolean;
}

export interface RecordExpenseModalProps {
  open: boolean;
  onClose: () => void;
  workspace?: EmployeeMoneyWorkspaceResponse | null;
  initialProjectId?: string;
  onSuccess?: () => void;
}

const PAYMENT_MODE_OPTIONS: { value: ExpensePaymentMethod; label: string }[] = [
  { value: "CASH", label: "Cash" },
  { value: "UPI", label: "UPI" },
  { value: "BANK_TRANSFER", label: "Bank Transfer" },
  { value: "CHEQUE", label: "Cheque" },
  { value: "OTHER", label: "Other" },
];

const PRELOADED_FALLBACK_TYPES: ExpenseTypeItem[] = [
  { id: "et_transport", name: "Transportation & Freight", code: "TRANSPORT" },
  { id: "et_equipment", name: "Equipment Rental", code: "EQUIPMENT_RENTAL" },
  { id: "et_fuel", name: "Fuel & Power", code: "FUEL" },
  { id: "et_other", name: "Miscellaneous & Others", code: "OTHER" },
];

type ExpenseDropdownOption = { value: string; label: string };

function ExpenseDropdown({
  id,
  value,
  options,
  placeholder,
  onChange,
  searchable = false,
}: {
  id: string;
  value: string;
  options: ExpenseDropdownOption[];
  placeholder: string;
  onChange: (value: string) => void;
  searchable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);
  const filteredOptions = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? options.filter((option) => option.label.toLowerCase().includes(query)) : options;
  }, [options, search]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: MouseEvent | TouchEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("touchstart", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("touchstart", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative w-full">
      <button
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current);
          setSearch("");
        }}
        className={`flex h-9 w-full items-center justify-between gap-2 rounded-lg border bg-white px-2.5 text-left text-xs text-[#17243B] transition-all focus:outline-none focus-visible:border-[#345CF4] focus-visible:ring-2 focus-visible:ring-[#345CF4]/20 ${open ? "border-[#345CF4] ring-2 ring-[#345CF4]/20" : "border-[#E5EAF2] hover:border-slate-300"}`}
      >
        <span className={`truncate ${selected ? "font-medium" : "text-[#8F9CAE]"}`}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown size={14} className={`shrink-0 text-[#69768B] transition-transform duration-150 ${open ? "rotate-180 text-[#345CF4]" : ""}`} />
      </button>
      {open && (
        <div role="listbox" className="absolute left-0 top-full z-[100] mt-1.5 w-full overflow-hidden rounded-xl border border-[#E5EAF2] bg-white p-1.5 shadow-xl">
          {searchable && (
            <div className="border-b border-[#E5EAF2] p-1.5">
              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8F9CAE]" />
                <input
                  autoFocus
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search projects…"
                  className="h-8 w-full rounded-xl border border-[#E5EAF2] bg-[#F5F7FB]/70 pl-8 pr-3 text-xs text-[#17243B] outline-none transition focus:border-[#345CF4] focus:bg-white focus:ring-1 focus:ring-[#345CF4]/20"
                />
              </div>
            </div>
          )}
          <div className="max-h-44 overflow-y-auto overscroll-contain">
            {filteredOptions.length > 0 ? filteredOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={option.value === value}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                  setSearch("");
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors ${option.value === value ? "bg-[#345CF4]/10 font-semibold text-[#345CF4]" : "text-[#17243B] hover:bg-[#F5F7FB] hover:text-[#17243B]"}`}
              >
                <span className="truncate">{option.label}</span>
                {option.value === value && <Check size={13} className="shrink-0" />}
              </button>
            )) : (
              <p className="px-3 py-3 text-center text-xs text-[#8F9CAE]">No matching options found</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function RecordExpenseModal({
  open,
  onClose,
  workspace,
  initialProjectId,
  onSuccess,
}: RecordExpenseModalProps) {
  // Form fields
  const [expenseDate, setExpenseDate] = useState(() => localIsoDate());
  const [expenseTypeId, setExpenseTypeId] = useState("");
  const [expenseTypeName, setExpenseTypeName] = useState("");
  const [expenseName, setExpenseName] = useState("");
  const [amountRupees, setAmountRupees] = useState("");
  const [paymentMode, setPaymentMode] = useState<ExpensePaymentMethod>("CASH");
  const [notes, setNotes] = useState("");
  const [projectId, setProjectId] = useState<string>(initialProjectId ?? "");
  const [receiptFile, setReceiptFile] = useState<File | null>(null);

  // Expense Types state
  const [expenseTypes, setExpenseTypes] = useState<ExpenseTypeItem[]>(PRELOADED_FALLBACK_TYPES);
  const [loadingTypes, setLoadingTypes] = useState(false);
  const [typeDropdownOpen, setTypeDropdownOpen] = useState(false);
  const [typeSearchTerm, setTypeSearchTerm] = useState("");
  const [creatingType, setCreatingType] = useState(false);

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const expenseKey = useRef(crypto.randomUUID());
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const assignedProjects = workspace?.assignedProjects ?? [];
  const isAdmin = workspace?.isAdmin ?? false;
  const projectOptions = useMemo<ExpenseDropdownOption[]>(
    () => [
      { value: "", label: "Company Expense" },
      ...assignedProjects.map((project) => ({ value: project.id, label: project.name })),
    ],
    [assignedProjects],
  );

  // Initialize project selection
  useEffect(() => {
    if (open) {
      if (initialProjectId) {
        setProjectId(initialProjectId);
      } else if (!isAdmin && assignedProjects.length > 0 && assignedProjects[0]) {
        setProjectId(assignedProjects[0].id);
      } else {
        setProjectId("");
      }
      setError("");
    }
  }, [open, initialProjectId, isAdmin, assignedProjects]);

  // Load expense types from backend
  const loadExpenseTypes = async () => {
    try {
      setLoadingTypes(true);
      const res = await api<{ items: ExpenseTypeItem[] }>("/expense-types");
      setExpenseTypes((res.items ?? []).filter(type => type.isActive !== false &&
        !isOperationalExpenseCategory(type.name) && !isOperationalExpenseCategory(type.code)));
    } catch {
      // Fallback already preloaded
    } finally {
      setLoadingTypes(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadExpenseTypes();
      setError("");
      setTypeSearchTerm("");
      setTypeDropdownOpen(false);
    }
  }, [open]);

  useEffect(() => {
    const handleUpdated = () => {
      void loadExpenseTypes();
    };
    window.addEventListener("tavattam:expense-types-updated", handleUpdated);
    return () => window.removeEventListener("tavattam:expense-types-updated", handleUpdated);
  }, []);

  // Auto-focus search input when dropdown opens
  useEffect(() => {
    if (typeDropdownOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 50);
    }
  }, [typeDropdownOpen]);

  // Click outside listener for dropdown
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setTypeDropdownOpen(false);
      }
    }
    if (typeDropdownOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [typeDropdownOpen]);

  // Filtered expense types
  const filteredTypes = useMemo(() => {
    const term = typeSearchTerm.trim().toLowerCase();
    if (!term) return expenseTypes;
    return expenseTypes.filter((t) => t.name.toLowerCase().includes(term));
  }, [expenseTypes, typeSearchTerm]);

  // Case-insensitive exact match check
  const exactMatchExists = useMemo(() => {
    const term = typeSearchTerm.trim().toLowerCase();
    if (!term) return false;
    return expenseTypes.some((t) => t.name.trim().toLowerCase() === term);
  }, [expenseTypes, typeSearchTerm]);

  // Handle adding new expense type
  const handleAddNewType = async (rawName: string) => {
    const trimmed = rawName.trim();
    if (!trimmed) return;
    if (isOperationalExpenseCategory(trimmed)) {
      setError(manualExpenseCategoryMessage);
      return;
    }

    // Check if duplicate exists locally
    const existing = expenseTypes.find(
      (t) => t.name.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (existing) {
      setExpenseTypeId(existing.id);
      setExpenseTypeName(existing.name);
      setTypeDropdownOpen(false);
      setTypeSearchTerm("");
      return;
    }

    try {
      setCreatingType(true);
      setError("");
      const res = await api<{ id: string; name: string; code: string }>("/expense-types", {
        method: "POST",
        body: JSON.stringify({ name: trimmed }),
      });

      const newItem: ExpenseTypeItem = {
        id: res.id,
        name: res.name,
        code: res.code,
        isActive: true,
      };

      setExpenseTypes((prev) => {
        const withoutDup = prev.filter(
          (t) => t.name.toLowerCase() !== res.name.toLowerCase(),
        );
        return [...withoutDup, newItem].sort((a, b) => a.name.localeCompare(b.name));
      });

      setExpenseTypeId(res.id);
      setExpenseTypeName(res.name);
      setTypeSearchTerm("");
      setTypeDropdownOpen(false);
      window.dispatchEvent(new Event("tavattam:expense-types-updated"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create expense type");
    } finally {
      setCreatingType(false);
    }
  };

  // Form submit handler
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");

    if (!expenseDate) {
      setError("Expense Date is required.");
      return;
    }

    if (!expenseTypeName.trim()) {
      setError("Please select or add an Expense Type.");
      return;
    }

    const trimmedExpenseName = expenseName.trim();
    if (!trimmedExpenseName) {
      setError("Expense Name is required.");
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

    setSubmitting(true);
    try {
      const payload = {
        projectId: projectId ? projectId : null,
        category: expenseTypeName.trim(),
        expenseTypeId: expenseTypeId || null,
        expenseTypeName: expenseTypeName.trim(),
        payeeName: trimmedExpenseName,
        amountPaise,
        expenseDate,
        paymentMethod: paymentMode,
        description: trimmedExpenseName,
        notes: notes.trim() || undefined,
        idempotencyKey: expenseKey.current,
      };

      if (receiptFile) {
        const formData = new FormData();
        formData.append("payload", JSON.stringify(payload));
        formData.append("receipt", receiptFile);
        await api("/employee-money-management/other-expenses/manual", {
          method: "POST",
          body: formData,
        });
      } else {
        await api("/employee-money-management/other-expenses/manual", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }

      expenseKey.current = crypto.randomUUID();
      // Reset form
      setExpenseName("");
      setAmountRupees("");
      setNotes("");
      setExpenseTypeId("");
      setExpenseTypeName("");
      setReceiptFile(null);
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
    <Dialog
      open={open}
      onClose={onClose}
      title="Record Expense"
      headerContent={(
        <div className="flex max-w-[145px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-emerald-800 sm:max-w-none">
          <Wallet size={14} className="shrink-0 text-emerald-700" aria-hidden="true" />
          <span className="flex flex-col text-[10px] font-semibold sm:flex-row sm:gap-1 sm:text-xs">
            <span>{workspace?.isAdmin && workspace.usesCommonCompanyWallet ? "Company Wallet" : workspace?.isAdmin ? "Company Vault" : "Employee Vault"}</span>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <span className="whitespace-nowrap tabular-nums">{formatCurrencyInr(
              workspace?.isAdmin && workspace.usesCommonCompanyWallet ? workspace.companyWalletAvailablePaise ?? 0 : workspace?.balances.totalAvailablePaise ?? 0,
            )}</span>
          </span>
        </div>
      )}
      className="w-[min(42rem,calc(100%-2rem))] max-w-[672px]"
      contentClassName="p-4 sm:p-5"
    >
      <form onSubmit={handleSubmit} className="space-y-2.5 sm:space-y-3">
        {error && <ErrorNotice message={error} />}

        {/* Project Dropdown: clean label and project names only */}
        <div>
          <label
            htmlFor="exp-project"
            className="mb-0.5 block text-[11px] font-semibold text-[#17243B]"
          >
            Project / Company
          </label>
          <ExpenseDropdown
            id="exp-project"
            value={projectId}
            options={projectOptions}
            placeholder="Company Expense"
            searchable
            onChange={setProjectId}
          />
        </div>

        {/* Row 1: Expense Date & Expense Type (side by side on desktop, stacked on mobile) */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3">
          {/* Expense Date */}
          <div>
            <label
              htmlFor="exp-date"
              className="mb-0.5 block text-[11px] font-semibold text-[#17243B]"
            >
              Expense Date <span className="text-rose-500">*</span>
            </label>
            <div className="relative flex h-9 items-center overflow-hidden rounded-lg border border-[#E5EAF2] bg-white transition focus-within:border-[#345CF4] focus-within:ring-1 focus-within:ring-[#345CF4]">
              <span className="pointer-events-none px-2.5 text-xs text-[#17243B]">
                {expenseDate ? formatRangeDisplayDate(expenseDate) : "Select Date"}
              </span>
              <Input
                id="exp-date"
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                required
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
              <Calendar size={14} className="pointer-events-none absolute right-2.5 text-[#69768B]" />
            </div>
          </div>

          {/* Expense Type (Searchable & Creatable Dropdown without internal scrollbar) */}
          <div className="relative" ref={dropdownRef}>
            <label
              htmlFor="exp-type-btn"
              className="mb-0.5 block text-[11px] font-semibold text-[#17243B]"
            >
              Expense Type <span className="text-rose-500">*</span>
            </label>

            <button
              id="exp-type-btn"
              type="button"
              onClick={() => setTypeDropdownOpen((prev) => !prev)}
              className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-[#E5EAF2] bg-white px-2.5 text-left text-xs text-[#17243B] transition-all hover:border-slate-300 focus:outline-none focus-visible:border-[#345CF4] focus-visible:ring-2 focus-visible:ring-[#345CF4]/20"
            >
              <span className={`truncate ${expenseTypeName ? "font-medium" : "text-[#8F9CAE]"}`}>
                {expenseTypeName || "Select or add expense type…"}
              </span>
              <ChevronDown size={14} className="text-[#69768B] shrink-0" />
            </button>

            {/* Dropdown Menu */}
            {typeDropdownOpen && (
              <div className="absolute left-0 top-full z-[100] mt-1.5 w-full overflow-hidden rounded-xl border border-[#E5EAF2] bg-white p-1.5 shadow-xl">
                {/* Search Bar at Top */}
                <div className="p-2 border-b border-[#E5EAF2] bg-[#F5F7FB]/50">
                  <div className="relative">
                    <Search
                      size={13}
                      className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8F9CAE]"
                    />
                    <input
                      ref={searchInputRef}
                      type="text"
                      placeholder="Search or add type…"
                      value={typeSearchTerm}
                      onChange={(e) => setTypeSearchTerm(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const onlyType = filteredTypes[0];
                          if (filteredTypes.length === 1 && onlyType) {
                            setExpenseTypeId(onlyType.id);
                            setExpenseTypeName(onlyType.name);
                            setTypeDropdownOpen(false);
                            setTypeSearchTerm("");
                          } else if (!exactMatchExists && typeSearchTerm.trim()) {
                            void handleAddNewType(typeSearchTerm);
                          }
                        }
                      }}
                      className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-[#E5EAF2] bg-white focus:outline-none focus:border-[#345CF4] focus:ring-1 focus:ring-[#345CF4]/20"
                    />
                  </div>
                </div>

                {/* Options List (content-sized, clean without inner scrollbar) */}
                <div className="max-h-44 overflow-y-auto overscroll-contain divide-y divide-[#F5F7FB]">
                  {loadingTypes ? (
                    <div className="p-3 text-center text-xs text-[#69768B] flex items-center justify-center gap-1.5">
                      <Loader2 size={13} className="animate-spin" />
                      <span>Loading expense types…</span>
                    </div>
                  ) : filteredTypes.length > 0 ? (
                    filteredTypes.map((type) => {
                      const isSelected =
                        type.id === expenseTypeId ||
                        type.name.toLowerCase() === expenseTypeName.toLowerCase();
                      return (
                        <button
                          key={type.id}
                          type="button"
                          onClick={() => {
                            setExpenseTypeId(type.id);
                            setExpenseTypeName(type.name);
                            setTypeDropdownOpen(false);
                            setTypeSearchTerm("");
                          }}
                          className={`w-full flex items-center justify-between px-3 py-2 text-xs text-left transition-colors ${isSelected
                            ? "bg-[#345CF4]/10 text-[#345CF4] font-semibold"
                            : "text-[#17243B] hover:bg-[#F5F7FB]"
                            }`}
                        >
                          <span>{type.name}</span>
                          {isSelected && <Check size={13} className="text-[#345CF4]" />}
                        </button>
                      );
                    })
                  ) : !typeSearchTerm.trim() ? (
                    <div className="p-3 text-center text-xs text-[#8F9CAE]">
                      No expense types found.
                    </div>
                  ) : null}
                </div>

                {/* Add New Type Option (if no exact match) */}
                {typeSearchTerm.trim() && !exactMatchExists && !isOperationalExpenseCategory(typeSearchTerm) && (
                  <button
                    type="button"
                    onClick={() => void handleAddNewType(typeSearchTerm)}
                    disabled={creatingType}
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold text-[#345CF4] hover:bg-[#345CF4]/10 border-t border-[#E5EAF2] text-left transition-colors"
                  >
                    {creatingType ? (
                      <>
                        <Loader2 size={13} className="animate-spin text-[#345CF4]" />
                        <span>Adding "{typeSearchTerm.trim()}"…</span>
                      </>
                    ) : (
                      <>
                        <Plus size={13} className="text-[#345CF4]" />
                        <span>Add "{typeSearchTerm.trim()}"</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Row 2: Expense Name (Full width) */}
        <div>
          <label
            htmlFor="exp-name"
            className="mb-0.5 block text-[11px] font-semibold text-[#17243B]"
          >
            Expense Name <span className="text-rose-500">*</span>
          </label>
          <Input
            id="exp-name"
            type="text"
            placeholder="e.g. Site cleaning, Worker food, Fuel for vehicle"
            value={expenseName}
            onChange={(e) => setExpenseName(e.target.value)}
            required
            className="h-9 w-full rounded-lg px-2.5 text-xs"
          />
        </div>

        {/* Row 3: Amount (₹) & Payment Mode (side by side on desktop, stacked on mobile) */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3">
          {/* Amount (₹) */}
          <div>
            <label
              htmlFor="exp-amount"
              className="mb-0.5 block text-[11px] font-semibold text-[#17243B]"
            >
              Amount (₹) <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-[#69768B]">
                ₹
              </span>
              <Input
                id="exp-amount"
                type="number"
                min="0.01"
                step="any"
                placeholder="0.00"
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                required
                className="h-9 w-full rounded-lg pl-7 text-xs"
              />
            </div>
          </div>

          {/* Payment Mode */}
          <div>
            <label
              htmlFor="exp-payment-mode"
              className="mb-0.5 block text-[11px] font-semibold text-[#17243B]"
            >
              Payment Mode <span className="text-rose-500">*</span>
            </label>
            <ExpenseDropdown
              id="exp-payment-mode"
              value={paymentMode}
              options={PAYMENT_MODE_OPTIONS}
              placeholder="Select payment mode"
              onChange={(value) => setPaymentMode(value as ExpensePaymentMethod)}
            />
          </div>
        </div>

        {/* Row 4: Notes (Full width) */}
        <div>
          <label
            htmlFor="exp-notes"
            className="mb-0.5 block text-[11px] font-semibold text-[#17243B]"
          >
            Notes <span className="text-[#69768B] font-normal">(optional)</span>
          </label>
          <textarea
            id="exp-notes"
            rows={2}
            placeholder="Additional details, references, or context…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="min-h-9 w-full rounded-lg border border-[#E5EAF2] bg-white px-2.5 py-1.5 text-xs text-[#17243B] placeholder-[#8F9CAE] focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]"
          />
        </div>

        {/* Row 5: Receipt / Bill Upload (Optional) */}
        <div>
          <label className="mb-0.5 block text-[11px] font-semibold text-[#17243B]">
            Receipt / Bill Upload <span className="text-[#69768B] font-normal">(Optional)</span>
          </label>
          {receiptFile ? (
            <div className="flex h-9 items-center justify-between rounded-lg border border-[#E5EAF2] bg-[#F5F7FB] px-2.5 py-1.5 text-xs">
              <div className="flex items-center gap-2 truncate">
                <FileText size={14} className="text-[#345CF4] shrink-0" />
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
                <X size={14} />
              </button>
            </div>
          ) : (
            <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[#E5EAF2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#17243B] hover:bg-[#F5F7FB] transition-colors">
              <Upload size={13} className="text-[#69768B]" />
              <span>Choose File (PDF, JPG, JPEG, PNG up to 10MB)</span>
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

        {/* Modal Footer: Cancel and Save Expense buttons */}
        <div className="mt-2 flex items-center justify-end gap-2 border-t border-[#E5EAF2] pt-2.5">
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
            className="h-8 px-3.5 text-xs font-medium"
          >
            {submitting ? "Saving…" : "Save Expense"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export default RecordExpenseModal;
