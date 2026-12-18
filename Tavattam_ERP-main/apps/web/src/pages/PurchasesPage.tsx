import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Calendar,
  CircleCheck,
  Eye,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  Wallet,
  X,
  ReceiptIndianRupee,
} from "lucide-react";
import {
  calculateDateRange,
  formatCurrencyInr,
  getKolkataTodayIso,
  type EmployeeMaterialPurchaseRecord,
  type EmployeeMoneyWorkspaceResponse,
} from "@tavattam/shared";
import { useAuth } from "../auth";
import { ExpenseDetailsModal, isPurchasePaymentLocked } from "../components/ExpenseDetailsModal";
import { VendorPaymentDialog } from "../components/VendorPaymentDialog";
import { RecordMaterialPurchaseModal } from "../components/RecordMaterialPurchaseModal";
import { Button, Card, Dropdown, EmptyState, ErrorNotice, Input } from "../components/ui";
import { PeriodFilter, type PeriodFilterValue } from "../components/PeriodFilter";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import type { VendorTypeOption } from "../components/VendorCreateDialog";
import { api } from "../lib/api";

function isRoleAdmin(role?: string): boolean {
  return role === "SUPER_ADMIN" || role === "ADMIN" || role === "OWNER";
}

function formatPurchasesDate(value?: string | null): string {
  if (!value) return "Select date";
  const [year, month, day] = value.slice(0, 10).split("-");
  return year && month && day ? `${day}-${month}-${year}` : value;
}

function formatPurchaseCardDate(value?: string | null): string {
  if (!value) return "Date unavailable";
  const [year, month, day] = value.slice(0, 10).split("-");
  const monthName = month ? new Date(Number(year), Number(month) - 1, 1).toLocaleString("en-US", { month: "short" }) : "";
  return year && monthName && day ? `${day} ${monthName} ${year}` : value;
}

function PurchaseStatus({ status }: { status: string }) {
  const labels: Record<string, { label: string; color: string }> = {
    PAID: { label: "Paid", color: "bg-emerald-50 text-emerald-700" },
    PARTIALLY_PAID: { label: "Partial", color: "bg-amber-50 text-amber-700" },
    UNPAID: { label: "Unpaid", color: "bg-rose-50 text-rose-700" },
  };
  const { label, color } = labels[status] ?? { label: status, color: "bg-slate-100 text-slate-600" };
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${color}`}>{label}</span>;
}

const defaultFilters = {
  search: "",
  vendorId: "ALL",
  vendorType: "",
  projectId: "ALL",
  paymentStatus: "ALL",
  period: "THIS_MONTH" as PeriodFilterValue,
};
const emptyRange = { startDate: "", endDate: "" };
const paymentStatusOptions = [
  { value: "ALL", label: "All Payment Statuses" },
  { value: "PAID", label: "Paid" },
  { value: "PARTIALLY_PAID", label: "Partial" },
  { value: "UNPAID", label: "Unpaid" },
];

function namedOptions(values: Map<string, string>) {
  return [...values].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label }));
}

export function PurchasesPage() {
  const { user, hasPlanFeature } = useAuth();
  const isAdmin = isRoleAdmin(user?.role);

  // Purchases workspace state
  const [workspace, setWorkspace] = useState<EmployeeMoneyWorkspaceResponse | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [error, setError] = useState("");
  const [successNotice, setSuccessNotice] = useState("");
  const [showRecordPurchaseModal, setShowRecordPurchaseModal] = useState(false);
  const [details, setDetails] = useState<{ id: string; edit: boolean } | null>(null);
  const [payingPurchase, setPayingPurchase] = useState<EmployeeMaterialPurchaseRecord | null>(null);

  const [filters, setFilters] = useState(defaultFilters);
  const [customRange, setCustomRange] = useState(emptyRange);
  const [vendorTypes, setVendorTypes] = useState<VendorTypeOption[]>([]);
  const today = getKolkataTodayIso();
  const period = calculateDateRange(filters.period, customRange.startDate, customRange.endDate);
  const startDate = period.startDate;
  const endDate = filters.period === "CUSTOM" && period.endDate > today ? today : period.endDate;
  const hasFilters = filters.search.trim() !== "" || filters.vendorId !== defaultFilters.vendorId ||
    filters.vendorType !== defaultFilters.vendorType || filters.projectId !== defaultFilters.projectId ||
    filters.paymentStatus !== defaultFilters.paymentStatus || filters.period !== defaultFilters.period;

  function setFilter<K extends keyof typeof filters>(key: K, value: (typeof filters)[K]) {
    setFilters(current => ({ ...current, [key]: value }));
  }

  useEffect(() => {
    const controller = new AbortController();
    void api<{ items: VendorTypeOption[] }>("/vendor-types", { signal: controller.signal })
      .then(response => { if (!controller.signal.aborted) setVendorTypes(response.items); })
      .catch(() => { /* Configured names on existing purchases still provide filter options. */ });
    return () => controller.abort();
  }, []);

  const loadWorkspace = useCallback(async () => {
    try {
      setLoadingWorkspace(true);
      const data = await api<EmployeeMoneyWorkspaceResponse>(
        "/employee-money-management/workspace?purchasesOnly=true",
      );
      setWorkspace(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load purchases data");
    } finally {
      setLoadingWorkspace(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setError("");
    await loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // Listen to balance/materials updates so purchases stay in sync
  useEffect(() => {
    const handleUpdate = () => {
      void refreshAll();
    };
    window.addEventListener("tavattam:balance-updated", handleUpdate);
    window.addEventListener("tavattam:materials-updated", handleUpdate);
    return () => {
      window.removeEventListener("tavattam:balance-updated", handleUpdate);
      window.removeEventListener("tavattam:materials-updated", handleUpdate);
    };
  }, [refreshAll]);

  const selectedExpense = workspace?.purchases.find(purchase => purchase.id === details?.id);

  const filteredMaterialPurchases = useMemo(() => {
    const search = filters.search.trim().toLowerCase();
    return (workspace?.purchases ?? []).filter(item => {
      const purchaseDate = item.purchaseDate.slice(0, 10);
      if (filters.period !== "ALL_TIME" && (purchaseDate < startDate || purchaseDate > endDate)) return false;
      if (filters.projectId !== "ALL" && (item.projectId || "COMPANY") !== filters.projectId) return false;
      if (filters.vendorId !== "ALL" && item.vendorId !== filters.vendorId) return false;
      if (filters.vendorType && item.vendorTypeName !== filters.vendorType) return false;
      if (filters.paymentStatus !== "ALL" && item.paymentStatus !== filters.paymentStatus) return false;
      return !search ||
        [item.description, item.vendorName, item.payeeName, item.notes, item.reference].some(value => value?.toLowerCase().includes(search)) ||
        item.items?.some(material => material.materialName.toLowerCase().includes(search));
    });
  }, [workspace?.purchases, filters, startDate, endDate]);

  const filterOptions = useMemo(() => {
    const vendors = new Map((workspace?.vendors ?? []).map(vendor => [vendor.id, vendor.name]));
    const projects = new Map((workspace?.assignedProjects ?? []).map(project => [project.id, project.name]));
    const types = new Map(vendorTypes.map(type => [type.name, type.name]));
    for (const purchase of workspace?.purchases ?? []) {
      if (purchase.vendorId && purchase.vendorName) vendors.set(purchase.vendorId, purchase.vendorName);
      if (purchase.projectId && purchase.projectName) projects.set(purchase.projectId, purchase.projectName);
      if (purchase.vendorTypeName) types.set(purchase.vendorTypeName, purchase.vendorTypeName);
    }
    return {
      vendors: [{ value: "ALL", label: "All Vendors" }, ...namedOptions(vendors)],
      vendorTypes: [{ value: "", label: "All Vendor Types" }, ...namedOptions(types)],
      projects: [{ value: "ALL", label: "All Projects / Company" }, { value: "COMPANY", label: "Company Expense" }, ...namedOptions(projects)],
    };
  }, [workspace, vendorTypes]);

  const summary = useMemo(() => filteredMaterialPurchases.reduce((totals, purchase) => {
    totals.purchasePaise += purchase.totalAmountPaise;
    totals.paidPaise += purchase.amountPaidPaise;
    totals.outstandingPaise += purchase.outstandingPaise;
    if (purchase.paymentStatus === "PAID") totals.paidBills += 1;
    if (purchase.paymentStatus === "PARTIALLY_PAID") totals.partialBills += 1;
    if (purchase.outstandingPaise > 0) totals.pendingBills += 1;
    return totals;
  }, { purchasePaise: 0, paidPaise: 0, outstandingPaise: 0, paidBills: 0, partialBills: 0, pendingBills: 0 }), [filteredMaterialPurchases]);

  const canRecordPayment = isAdmin || user?.role === "ACCOUNTS" || user?.role === "SITE_SUPERVISOR" ||
    (user?.role === "CIVIL_ENGINEER" && user.permissions.includes("expenses.create"));
  function renderPurchaseActions(purchase: EmployeeMaterialPurchaseRecord) {
    const settlementModules = purchase.projectId
      ? ["vendors", "projects", "money_management"] as const
      : ["vendors", "projects"] as const;
    const canPay = canRecordPayment && Boolean(purchase.vendorId) && purchase.paymentStatus !== "PAID" &&
      purchase.outstandingPaise > 0 && settlementModules.some(hasPlanFeature) &&
      (user?.role === "SUPER_ADMIN" || settlementModules.some(module => user?.modules?.includes(module)));

    return (
      <div className="flex items-center justify-end gap-1">
        <Button type="button" variant="ghost" className="h-8 w-8 shrink-0 rounded-lg p-0"
          aria-label="View purchase details" title="View purchase details" onClick={() => setDetails({ id: purchase.id, edit: false })}>
          <Eye size={15} />
        </Button>
        {canPay && <Button type="button" variant="ghost" className="h-8 w-8 shrink-0 rounded-lg p-0"
          aria-label="Record payment" title="Record payment" onClick={() => setPayingPurchase(purchase)}>
          <Wallet size={15} />
        </Button>}
        {isAdmin && purchase.paymentStatus === "UNPAID" && !isPurchasePaymentLocked(purchase) && (
          <Button type="button" variant="ghost" className="h-8 w-8 shrink-0 rounded-lg p-0"
            aria-label="Edit purchase" title="Edit purchase" onClick={() => setDetails({ id: purchase.id, edit: true })}>
            <Pencil size={15} />
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Mobile page header */}
      <div className="rounded-2xl border border-[#345CF4]/15 bg-[#345CF4]/[0.06] p-3 lg:hidden">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight text-[#17243B]"><ShoppingBag size={21} className="shrink-0 text-[#345CF4]" /> <span>Purchase</span></h1>
            <p className="mt-1 text-xs text-[#69768B]">Track material purchases and supplier payments.</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button type="button" variant="secondary" onClick={() => void refreshAll()} disabled={loadingWorkspace} className="h-9 w-9 p-0" title="Refresh purchases" aria-label="Refresh purchases"><RefreshCw size={15} className={loadingWorkspace ? "animate-spin" : ""} /></Button>
            <Button type="button" variant="primary" onClick={() => { setError(""); setSuccessNotice(""); setShowRecordPurchaseModal(true); }} className="h-9 gap-1 px-2.5 text-xs font-semibold"><Plus size={14} /> <span>Record Purchase</span></Button>
          </div>
        </div>
      </div>

      {/* Desktop page header */}
      <div className="hidden flex-col gap-4 sm:flex-row sm:items-center sm:justify-between lg:flex">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#17243B] flex items-center gap-2">
            <ShoppingBag size={24} className="text-[#345CF4]" />
            <span>Purchase</span>
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => void refreshAll()}
            disabled={loadingWorkspace}
            className="h-9 w-9 p-0"
            title="Refresh purchases"
            aria-label="Refresh purchases"
          >
            <RefreshCw
              size={15}
              className={loadingWorkspace ? "animate-spin" : ""}
            />
            <span className="sr-only">Refresh</span>
          </Button>

          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setError("");
              setSuccessNotice("");
              setShowRecordPurchaseModal(true);
            }}
            className="gap-1.5 bg-[#345CF4] hover:bg-[#2347D6] text-white"
          >
            <Plus size={16} />
            <span>Record Purchase</span>
          </Button>
        </div>
      </div>

      {error && <ErrorNotice message={error} />}

      {successNotice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800 flex items-center justify-between">
          <span>{successNotice}</span>
          <button
            type="button"
            onClick={() => setSuccessNotice("")}
            className="text-emerald-700 hover:text-emerald-900 text-xs ml-3"
          >
            ✕
          </button>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 lg:gap-3">
        {[
          {
            label: "Total Purchase", amount: summary.purchasePaise, icon: ShoppingBag,
            note: `${filteredMaterialPurchases.length} ${filteredMaterialPurchases.length === 1 ? "bill" : "bills"}`,
            iconTone: "bg-[#345CF4]/10 text-[#345CF4]", amountTone: "text-[#17243B]",
          },
          {
            label: "Total Paid", amount: summary.paidPaise, icon: CircleCheck,
            note: `${summary.paidBills} fully paid · ${summary.partialBills} partially paid`,
            iconTone: "bg-emerald-50 text-emerald-700", amountTone: "text-emerald-700",
          },
          {
            label: "Total Outstanding", amount: summary.outstandingPaise, icon: ReceiptIndianRupee,
            note: `${summary.pendingBills} pending ${summary.pendingBills === 1 ? "bill" : "bills"}`,
            iconTone: "bg-orange-50 text-orange-700", amountTone: "text-orange-700",
          },
        ].map(({ label, amount, icon: Icon, note, iconTone, amountTone }) => (
          <Card key={label} className="flex min-w-0 flex-col gap-2 border border-[#E5EAF2] bg-white p-2.5 shadow-none sm:flex-row-reverse sm:items-start sm:justify-between lg:p-4">
            <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg lg:h-9 lg:w-9 ${iconTone}`}>
              <Icon size={16} aria-hidden="true" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="min-h-7 text-[10px] font-semibold leading-tight text-[#69768B] sm:min-h-0 sm:text-xs">{label}</p>
              <p className={`break-words text-sm font-bold tabular-nums lg:text-2xl ${amountTone}`}>{formatCurrencyInr(amount)}</p>
              <p className="text-[10px] leading-tight text-[#69768B] lg:text-xs">{note}</p>
            </div>
          </Card>
        ))}
      </div>

      <section aria-label="Purchase filters" className="space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 [&>*]:min-w-0">
          <div className="relative">
            <Search size={15} className="pointer-events-none absolute left-3 top-3 text-slate-400" aria-hidden="true" />
            <Input type="search" aria-label="Search Purchase" placeholder="Search Purchase" value={filters.search}
              className="h-10 rounded-[11px] pl-9" onChange={event => setFilter("search", event.target.value)} />
          </div>
          <Dropdown ariaLabel="Vendor" value={filters.vendorId} options={filterOptions.vendors} onChange={value => setFilter("vendorId", value)} />
          <Dropdown ariaLabel="Vendor Type" value={filters.vendorType} options={filterOptions.vendorTypes} onChange={value => setFilter("vendorType", value)} />
          <Dropdown ariaLabel="Project / Company" value={filters.projectId} options={filterOptions.projects} onChange={value => setFilter("projectId", value)} />
          <Dropdown ariaLabel="Payment Status" value={filters.paymentStatus} options={paymentStatusOptions} onChange={value => setFilter("paymentStatus", value)} />
          <PeriodFilter id="purchase-period-filter" value={filters.period} onChange={value => setFilter("period", value)} />
        </div>
        {(filters.period === "CUSTOM" || hasFilters) && <div className="flex flex-wrap items-center gap-2">
          {filters.period === "CUSTOM" && (
            <TaskDateRangeControls idPrefix="purchase" fromDate={startDate} toDate={endDate} maxDate={today}
              todayDate={today} displayFormat="numeric" onChangeRange={(startDate, endDate) => setCustomRange({ startDate, endDate })} />
          )}
          {hasFilters && <button type="button" onClick={() => { setFilters(defaultFilters); setCustomRange(emptyRange); }}
            className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400">
            <X size={14} aria-hidden="true" /> Clear Filters
          </button>}
        </div>}
      </section>

      <Card className="hidden overflow-hidden rounded-xl border border-stone-200 bg-white p-0 shadow-none lg:block">
        {loadingWorkspace && !filteredMaterialPurchases.length ? (
          <div className="py-12 text-center text-xs text-[#69768B]">Loading recorded purchases…</div>
        ) : filteredMaterialPurchases.length === 0 ? (
          <EmptyState title="No Material Purchases Found" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[940px] text-left text-xs">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-stone-600">
                  <th scope="col" className="px-3 py-2 font-semibold">Date</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Vendor</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Vendor Type</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Project / Company</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold">Total Amount</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold">Paid Amount</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold">Pending Amount</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2 font-semibold">Payment Status</th>
                  <th scope="col" className="w-32 px-3 py-2 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 text-[#17243B]">
                {filteredMaterialPurchases.map((item) => (
                  <tr key={item.id} className="transition-colors hover:bg-[#F8FAFC]">
                    <td className="whitespace-nowrap px-3 py-2 font-medium text-[#69768B]">
                      {formatPurchasesDate(item.purchaseDate)}
                    </td>
                    <td className="px-3 py-2 font-semibold">{item.vendorName || "—"}</td>
                    <td className="px-3 py-2 text-[#69768B]">{item.vendorTypeName || "—"}</td>
                    <td className="px-3 py-2">{item.projectId ? item.projectName : "Company Expense"}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">
                      {formatCurrencyInr(item.totalAmountPaise)}
                    </td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${item.amountPaidPaise > 0 ? "text-emerald-700" : "text-[#69768B]"}`}>
                      {formatCurrencyInr(item.amountPaidPaise)}
                    </td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${item.outstandingPaise > 0 ? "text-amber-700" : "text-[#69768B]"}`}>
                      {formatCurrencyInr(item.outstandingPaise)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2"><PurchaseStatus status={item.paymentStatus} /></td>
                    <td className="w-32 px-3 py-1.5">
                      {renderPurchaseActions(item)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Mobile purchase cards */}
      <div className="space-y-3 lg:hidden">
        {loadingWorkspace && !filteredMaterialPurchases.length ? (
          <Card className="py-12 text-center text-xs text-[#69768B]">Loading recorded purchases…</Card>
        ) : filteredMaterialPurchases.length === 0 ? (
          <Card><EmptyState title="No Material Purchases Found" /></Card>
        ) : (
          filteredMaterialPurchases.map((item) => (
            <Card key={item.id} className="border border-[#E5EAF2] bg-white p-3 shadow-none">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold text-[#17243B]">{item.vendorName || "—"}</p>
                  {item.vendorTypeName && <p className="text-xs text-[#69768B]">{item.vendorTypeName}</p>}
                  <p className="mt-1 text-xs text-[#69768B]">{item.projectId ? item.projectName : "Company Expense"}</p>
                </div>
                {renderPurchaseActions(item)}
              </div>
              <div className="mt-1 flex items-center justify-between gap-2">
                <p className="inline-flex items-center gap-1 text-[11px] text-[#69768B]"><Calendar size={13} /> {formatPurchaseCardDate(item.purchaseDate)}</p>
                <PurchaseStatus status={item.paymentStatus} />
              </div>
              <dl className="mt-2 grid grid-cols-3 gap-2 border-t border-stone-100 pt-2 text-right text-xs tabular-nums">
                <div><dt className="text-[#69768B]">Total</dt><dd className="font-semibold">{formatCurrencyInr(item.totalAmountPaise)}</dd></div>
                <div><dt className="text-[#69768B]">Paid</dt><dd className={item.amountPaidPaise > 0 ? "text-emerald-700" : "text-[#69768B]"}>{formatCurrencyInr(item.amountPaidPaise)}</dd></div>
                <div><dt className="text-[#69768B]">Pending</dt><dd className={item.outstandingPaise > 0 ? "text-amber-700" : "text-[#69768B]"}>{formatCurrencyInr(item.outstandingPaise)}</dd></div>
              </dl>
            </Card>
          ))
        )}
      </div>

      {/* Record Material Purchase Modal */}
      <RecordMaterialPurchaseModal
        open={showRecordPurchaseModal}
        onClose={() => setShowRecordPurchaseModal(false)}
        workspace={workspace}
        onSuccess={() => {
          setSuccessNotice("Material purchase recorded successfully.");
          void refreshAll();
          window.dispatchEvent(new Event("tavattam:balance-updated"));
        }}
      />

      {selectedExpense && details && (
        <ExpenseDetailsModal key={selectedExpense.id}
          open expense={selectedExpense} isAdmin={isAdmin} purchaseView startEditing={details.edit}
          onClose={() => setDetails(null)}
          onUpdated={() => {
            setSuccessNotice("Purchase details updated successfully.");
            void refreshAll();
          }}
          onDeleted={() => {
            setSuccessNotice("Purchase removed or reversed successfully.");
            window.dispatchEvent(new Event("tavattam:balance-updated"));
          }}
        />
      )}

      {payingPurchase && (
        <VendorPaymentDialog purchase={payingPurchase} workspace={workspace}
          onClose={() => setPayingPurchase(null)}
          onPaid={() => {
            setPayingPurchase(null);
            setSuccessNotice("Vendor payment recorded successfully.");
          }}
        />
      )}
    </div>
  );
}

export default PurchasesPage;
