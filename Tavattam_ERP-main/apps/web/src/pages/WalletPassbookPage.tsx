import { calculateDateRange, formatCurrencyInr, getKolkataTodayIso, rupeesToPaise } from "@tavattam/shared";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Eye,
  Download,
  SlidersHorizontal,
  Folder,
  RefreshCw,
  Plus,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Button, Card, Dialog, Dropdown, EmptyState, ErrorNotice, Input } from "../components/ui";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import { PeriodFilter, type PeriodFilterValue } from "../components/PeriodFilter";
import { api } from "../lib/api";
import { useAuth } from "../auth";

type PassbookItem = {
  id: string;
  dateTime: string | null;
  fundingDate?: string;
  paymentDate?: string;
  documentReference?: string;
  transactionType: string;
  movementLabel?: string;
  direction: "CREDIT" | "DEBIT";
  paidToFrom: string;
  projectId: string | null;
  projectName: string | null;
  purpose: string;
  method: string | null;
  reference: string | null;
  status: string;
  processedBy: string | null;
  sourceRecordId: string | null;
  receiptFileName: string | null;
  creditPaise: number;
  debitPaise: number;
  balanceBeforePaise: number | null;
  balanceAfterPaise: number | null;
  isPending: boolean;
};

type PassbookResponse = {
  scope: "COMPANY" | "LEGACY" | "EMPLOYEE";
  canAddCompanyFunds: boolean;
  companyFundingEnabled: boolean;
  items: PassbookItem[];
  projects: { id: string; name: string }[];
  transactionTypes: string[];
  employeeWallets: { id: string; name: string }[];
  summary: {
    currentAvailablePaise: number;
    openingBalancePaise: number;
    closingBalancePaise: number;
    totalReceivedPaise: number;
    totalDebitedPaise: number;
    reservedPaise: number;
    postedBalancePaise?: number;
  };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

function formatDateTime(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const datePart = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
  const timePart = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).format(date);
  return `${datePart} ${timePart}`;
}

function formatDatePart(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

function formatTimePart(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

function label(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

const openingBalanceTransactionType = "COMPANY_WALLET_RECONCILIATION";

function passbookTransactionName(item: PassbookItem) {
  if (item.transactionType === openingBalanceTransactionType) return "Opening Balance";
  return item.paidToFrom || label(item.transactionType);
}

function passbookProject(item: PassbookItem) {
  return item.projectName || (["COMPANY_FUNDING", openingBalanceTransactionType].includes(item.transactionType)
    ? "Company Wallet" : "Company");
}

function statusClass(status: string) {
  if (["FAILED", "REJECTED", "CANCELLED"].includes(status)) return "border-rose-200 bg-rose-50 text-rose-700";
  if (["REVERSED", "PENDING", "PENDING_RECEIPT", "AWAITING_VERIFICATION"].includes(status)) return "border-amber-200 bg-amber-50 text-amber-700";
  return "border-slate-200 bg-slate-50 text-slate-600";
}

function StatusMark({ status }: { status: string }) {
  return status === "COMPLETED" ? null : <span className={`inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold leading-4 ${statusClass(status)}`}>{label(status)}</span>;
}

const defaultFilters = { search: "", projectId: "ALL", type: "ALL", direction: "ALL", status: "ALL", period: "THIS_MONTH" as PeriodFilterValue };
const directionOptions = [{ value: "ALL", label: "All" }, { value: "CREDIT", label: "Credit" }, { value: "DEBIT", label: "Debit" }];
const statusOptions = [{ value: "ALL", label: "All statuses" }, { value: "COMPLETED", label: "Completed" }, { value: "PENDING_RECEIPT", label: "Pending receipt" }, { value: "AWAITING_VERIFICATION", label: "Awaiting verification" }];

export function WalletPassbookPage() {
  const [params] = useSearchParams();
  const { user } = useAuth();
  const employeeId = params.get("employeeId") || undefined;
  return <WalletStatement key={params.toString()} initialWallet={employeeId}
    referenceId={params.get("referenceId") || undefined}
    adminEmployeeId={user?.role === "ADMIN" ? user.employeeId ?? undefined : undefined}
    legacy={params.get("scope")==="legacy" && Boolean(params.get("referenceId"))} />;
}

export function WalletStatement({initialWallet, referenceId, embedded = false, legacy = false, adminEmployeeId, embeddedSummary, embeddedActions}: {
  initialWallet?: string; referenceId?: string; embedded?: boolean; legacy?: boolean; adminEmployeeId?: string;
  embeddedSummary?: ReactNode; embeddedActions?: ReactNode;
}) {
  const [loadedWallet, setLoadedWallet] = useState<{ selection: string; data: PassbookResponse }>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [walletSelection, setWalletSelection] = useState(initialWallet && initialWallet !== adminEmployeeId ? initialWallet : "company");
  const data = loadedWallet?.selection === walletSelection ? loadedWallet.data : undefined;
  const walletOptions = [
    { value: "company", label: adminEmployeeId ? "My Wallet" : "Company Wallet" },
    ...(loadedWallet?.data.employeeWallets ?? []).filter(wallet => wallet.id !== adminEmployeeId).map(wallet => ({
      value: wallet.id, label: wallet.name, groupLabel: "Employee Wallets",
    })),
  ];
  const [addingFunds, setAddingFunds] = useState(false);
  const [details, setDetails] = useState<PassbookItem | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [filters, setFilters] = useState(() => referenceId ? {...defaultFilters,period:"ALL_TIME" as const} : defaultFilters);
  const [customRange, setCustomRange] = useState({ startDate: "", endDate: "" });
  const requestRef = useRef<AbortController | null>(null);
  const [exporting, setExporting] = useState(false);
  const today = getKolkataTodayIso();
  const period = filters.period;
  const range = calculateDateRange(period, customRange.startDate, customRange.endDate);
  const startDate = period === "ALL_TIME" ? "" : range.startDate;
  const endDate = period === "ALL_TIME" ? "" : period === "CUSTOM" && range.endDate > today ? today : range.endDate;

  const buildParams = useCallback((page: number, pageSize: number) => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (walletSelection !== "company") params.set("employeeId", walletSelection);
    const { search, projectId, type, direction, status } = filters;
    Object.entries({ search: search.trim(), projectId, type, direction, status, startDate, endDate }).forEach(([key, value]) => {
      if (value && value !== "ALL") params.set(key, value);
    });
    if (referenceId) params.set("referenceId", referenceId);
    if (legacy) params.set("scope", "legacy");
    return params;
  }, [walletSelection, filters, startDate, endDate, referenceId, legacy]);

  const transactionName = (row: PassbookItem) => embedded && row.movementLabel
    ? row.movementLabel : passbookTransactionName(row);

  async function downloadStatement() {
    setExporting(true);
    try {
      const rows: PassbookItem[] = [];
      let exportPage = 1;
      let totalPages: number;
      let exportSummary: PassbookResponse["summary"] | undefined;
      do {
        const response = await api<PassbookResponse>(`/employee-money-management/wallet-passbook?${buildParams(exportPage++, 100)}`);
        totalPages = response.pagination.totalPages;
        exportSummary ??= response.summary;
        rows.push(...response.items);
      } while (exportPage <= totalPages);
      const escape = (value: string | number) => {
        const text = String(value);
        return '"' + (/^[=+@\-]/.test(text) && typeof value === "string" ? "'" : "") + text.replaceAll('"', '""') + '"';
      };
      const decimal = (value: number | null) => value == null ? "" : (value / 100).toFixed(2);
      const csv = [
        ["Date", "Transaction", "Project / Company", "Method", "Reference", "Status", "Credit", "Debit", "Balance"],
        ...(exportSummary ? [["", "Opening balance", "", "", "", "", "", "", decimal(exportSummary.openingBalancePaise)]] : []),
        ...rows.map(row => [row.paymentDate || row.fundingDate || row.dateTime || "", transactionName(row),
          passbookProject(row), row.method || "", row.reference || "", row.status,
          decimal(row.creditPaise), decimal(row.debitPaise), decimal(row.balanceAfterPaise)]),
        ...(exportSummary ? [["", "Closing balance", "", "", "", "", "", "", decimal(exportSummary.closingBalancePaise)]] : []),
      ].map(row => row.map(escape).join(",")).join("\r\n");
      const url = URL.createObjectURL(new Blob([csv], {type:"text/csv;charset=utf-8"}));
      const link = document.createElement("a");
      link.href = url;
      link.download = "wallet-statement.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : "Unable to download the statement.");
    } finally {
      setExporting(false);
    }
  }

  const fetchPassbook = useCallback(async (manual = false) => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setError("");
    if (manual) setRefreshing(true); else setLoading(true);
    try {
      const params = buildParams(page,25);
      const result = await api<PassbookResponse>(`/employee-money-management/wallet-passbook?${params}`, { signal: controller.signal });
      if (!controller.signal.aborted) setLoadedWallet({ selection: walletSelection, data: result });
    } catch (requestError) {
      if (!controller.signal.aborted) setError(requestError instanceof Error ? requestError.message : "Unable to load wallet passbook.");
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [buildParams, page, walletSelection]);

  useEffect(() => {
    void fetchPassbook();
    const refresh = () => { void fetchPassbook(true); };
    window.addEventListener("tavattam:balance-updated", refresh);
    return () => {
      window.removeEventListener("tavattam:balance-updated", refresh);
      requestRef.current?.abort();
    };
  }, [fetchPassbook]);

  const projectOptions = useMemo(() => [
    { value: "ALL", label: "All Projects / Company" },
    ...(data?.scope === "COMPANY" ? [{ value: "COMPANY", label: "Company" }] : []),
    ...(data?.projects ?? []).map((project) => ({ value: project.id, label: project.name })),
  ], [data?.projects, data?.scope]);
  const typeOptions = [{ value: "ALL", label: "All transaction types" },
    ...(data?.transactionTypes ?? []).filter(type => type !== openingBalanceTransactionType)
      .map(type => ({ value: type, label: label(type) }))];
  const summary = data?.summary;
  const showingOpeningBalance = details?.transactionType === openingBalanceTransactionType;
  const hasFilters = Object.keys(defaultFilters).some(key => {
    const field = key as keyof typeof defaultFilters;
    return field === "search" ? Boolean(filters.search.trim()) : filters[field] !== defaultFilters[field];
  });
  const setFilter = <K extends keyof typeof filters>(key: K, value: (typeof filters)[K]) => { setPage(1); setFilters((current) => ({ ...current, [key]: value })); };
  const clearFilters = () => { setPage(1); setFilters(defaultFilters); setCustomRange({ startDate: "", endDate: "" }); setAdvancedOpen(false); };

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 bg-[#F8FAFC] pb-8 lg:bg-transparent">
      {!embedded && <div className="flex flex-col gap-3 border-b border-slate-200/80 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[#0052FF]"><Wallet size={18} /><span className="text-xs font-semibold tracking-wide">Finance</span></div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#17243B]">Wallet Passbook</h1>
          <p className="mt-1 max-w-2xl text-sm text-[#69768B]">Your authorized wallet history, from receipts to payments.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data?.canAddCompanyFunds && (
            <Button type="button" className="h-9 px-3 text-xs" onClick={() => setAddingFunds(true)}
              disabled={!data.companyFundingEnabled || loading}><Plus size={15} /> Add Funds</Button>
          )}
          <Button variant="secondary" className="h-9 shrink-0 px-3 text-xs" onClick={() => void fetchPassbook(true)} disabled={loading || refreshing} aria-label="Refresh wallet passbook"><RefreshCw size={15} className={refreshing ? "animate-spin" : ""} /> Refresh</Button>
        </div>
      </div>}

      {embedded && <>
        {embeddedSummary}
        <div className="flex flex-wrap justify-end gap-2">
          {embeddedActions}
          <Button variant="secondary" disabled={exporting || loading} onClick={() => void downloadStatement()}>
            <Download size={15} /> {embeddedSummary ? "Download Statement" : "CSV"}
          </Button>
        </div>
        {embeddedSummary && <h3 className="text-sm font-bold text-slate-900">Transaction History</h3>}
      </>}
      {!embedded && !legacy && loadedWallet && (loadedWallet.data.scope !== "EMPLOYEE" || walletOptions.length > 1) && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-56">
            <Dropdown value={walletSelection} ariaLabel="Wallet account scope" options={walletOptions}
              onChange={value => {
                if (value === walletSelection) return;
                clearFilters();
                setDetails(null);
                setAddingFunds(false);
                setWalletSelection(value);
              }} />
          </div>
          {data?.canAddCompanyFunds && !data.companyFundingEnabled &&
            <p className="text-xs text-slate-600">Add Funds opens after the wallet cutover is approved.</p>}
        </div>
      )}

      {!embeddedSummary && <>
      <div className="hidden grid-cols-2 gap-2.5 lg:grid lg:grid-cols-4">
        {[
          ["Available balance", summary?.currentAvailablePaise ?? 0, "text-[#0052FF]"],
          ["Opening balance", summary?.openingBalancePaise ?? 0, "text-[#17243B]"],
          ["Total Credit", summary?.totalReceivedPaise ?? 0, "text-emerald-600"],
          ["Total Debit", summary?.totalDebitedPaise ?? 0, "text-rose-600"],
        ].map(([title, amount, color]) => (
          <Card key={String(title)} className="min-h-[96px] border-slate-200/80 p-3.5 sm:p-4">
            <p className="text-[11px] font-medium text-[#69768B] sm:text-xs">{title}</p>
            <p className={`mt-2 text-lg font-bold tabular-nums sm:text-xl ${color}`}>{formatCurrencyInr(Number(amount))}</p>
            {title === "Available balance" && <div className="mt-1 space-y-0.5 text-[10px]"><p className="text-slate-600">Total Balance: {formatCurrencyInr(summary?.postedBalancePaise ?? 0)}</p>{Number(summary?.reservedPaise ?? 0) > 0 && <p className="text-amber-700" title="This amount is held until the payment is confirmed or cancelled.">Pending Payments: {formatCurrencyInr(summary?.reservedPaise ?? 0)}</p>}</div>}
          </Card>
        ))}
      </div>

      <div className="space-y-2.5 lg:hidden">
        <Card className="w-full border-[#345CF4] bg-[#345CF4] p-4 text-white shadow-[0_8px_24px_rgba(52,92,244,0.16)]">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-blue-100"><Wallet size={17} /> Available balance</div>
              <p className="mt-2 text-2xl font-bold tabular-nums tracking-tight">{formatCurrencyInr(summary?.currentAvailablePaise ?? 0)}</p>
              <div className="mt-1 space-y-0.5 text-xs"><p className="text-blue-100">Total Balance: {formatCurrencyInr(summary?.postedBalancePaise ?? 0)}</p>{Number(summary?.reservedPaise ?? 0) > 0 && <p className="text-orange-200" title="This amount is held until the payment is confirmed or cancelled.">Pending Payments: {formatCurrencyInr(summary?.reservedPaise ?? 0)}</p>}</div>
            </div>
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white/10 text-blue-100"><Wallet size={20} /></span>
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-white/15 pt-3 text-xs">
            <span className="text-blue-100/80">Opening balance</span>
            <span className="font-semibold tabular-nums text-white">{formatCurrencyInr(summary?.openingBalancePaise ?? 0)}</span>
          </div>
        </Card>
        <div className="grid grid-cols-2 gap-2.5">
          <Card className="w-full p-3.5">
            <p className="text-[11px] font-medium text-[#69768B]">Total Credit</p>
            <p className="mt-2 text-lg font-bold tabular-nums text-emerald-600">{formatCurrencyInr(summary?.totalReceivedPaise ?? 0)}</p>
          </Card>
          <Card className="w-full p-3.5">
            <p className="text-[11px] font-medium text-[#69768B]">Total Debit</p>
            <p className="mt-2 text-lg font-bold tabular-nums text-rose-600">{formatCurrencyInr(summary?.totalDebitedPaise ?? 0)}</p>
          </Card>
        </div>
      </div>
      </>}

      <div className="space-y-2.5">
        <div className="grid grid-cols-2 items-start gap-2.5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
          <div className="relative col-span-2 min-w-0 lg:col-span-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-3 text-slate-400" aria-hidden="true" />
            <Input type="search" aria-label="Search Transactions" placeholder="Search Transactions" value={filters.search}
              className="h-10 rounded-[11px] pl-9" onChange={event => setFilter("search", event.target.value)} />
          </div>
          <div className="min-w-0">
            <label htmlFor="wallet-project-filter" className="sr-only">Project / Company</label>
            <Dropdown id="wallet-project-filter" ariaLabel="Project / Company" value={filters.projectId} options={projectOptions} placeholder="All Projects / Company"
              onChange={value => setFilter("projectId", value)} />
          </div>
          <div className="min-w-0">
            <PeriodFilter id="wallet-period-filter" value={period} onChange={value => setFilter("period", value)} />
          </div>
          <div className="relative col-span-2 flex flex-wrap items-center gap-2 lg:col-span-1">
            <div role="group" aria-label="Transaction direction" className="flex items-center gap-1">
              {directionOptions.map(({ value, label }) => <button key={value} type="button" aria-pressed={filters.direction === value}
                onClick={() => setFilter("direction", value)}
                className={`h-10 rounded-[11px] border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${filters.direction === value ? "border-[var(--royal)] bg-[var(--royal)] text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
                {label}
              </button>)}
            </div>
            <button type="button" aria-label="Advanced filters" title="Advanced filters" aria-expanded={advancedOpen} aria-controls="wallet-advanced-filters"
              onClick={() => setAdvancedOpen(open => !open)}
              className={`grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${advancedOpen || filters.type !== "ALL" || filters.status !== "ALL" ? "border-blue-200 bg-blue-50 text-blue-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
              <SlidersHorizontal size={16} aria-hidden="true" />
            </button>
            {advancedOpen && <div id="wallet-advanced-filters" className="absolute right-0 top-full z-20 mt-1.5 w-60 max-w-full space-y-2 rounded-xl border border-slate-200 bg-white p-2.5 shadow-lg">
              <label htmlFor="wallet-type-filter" className="sr-only">Transaction Type</label>
              <Dropdown id="wallet-type-filter" ariaLabel="Transaction Type" value={filters.type} options={typeOptions} placeholder="All transaction types"
                onChange={value => setFilter("type", value)} />
              <label htmlFor="wallet-status-filter" className="sr-only">Status</label>
              <Dropdown id="wallet-status-filter" ariaLabel="Status" value={filters.status} options={statusOptions} placeholder="All statuses"
                onChange={value => setFilter("status", value)} />
            </div>}
          </div>
        </div>
        {(period === "CUSTOM" || hasFilters) && <div className="flex flex-wrap items-center gap-2">
          {period === "CUSTOM" && <TaskDateRangeControls idPrefix="wallet-passbook" fromDate={startDate} toDate={endDate}
            maxDate={today} todayDate={today} displayFormat="numeric" onChangeRange={(startDate, endDate) => {
              setPage(1);
              setCustomRange({ startDate, endDate });
            }} />}
          {hasFilters && <button type="button" onClick={clearFilters}
            className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400">
            <X size={14} aria-hidden="true" /> Clear Filters
          </button>}
        </div>}
      </div>

      {error && <ErrorNotice message={error} />}
      <Card className="overflow-hidden border-0 bg-transparent p-0 shadow-none lg:rounded-[20px] lg:border lg:border-slate-200/80 lg:bg-card lg:shadow-xs">
        {loading ? <div className="p-10 text-center text-sm text-slate-500">Loading wallet passbook…</div> : data?.items.length ? <>
          <div className="hidden lg:block">
            <table className="w-full table-fixed text-left text-sm">
              <colgroup><col className="w-[30%]" /><col className="w-[18%]" /><col className="w-[16%]" /><col className="w-[16%]" /><col className="w-[16%]" /><col className="w-[4%]" /></colgroup>
              <thead className="border-b border-slate-100 bg-[#F8FAFC] text-[11px] font-semibold tracking-wide text-[#69768B]">
                <tr>
                  <th scope="col" className="px-3 py-2.5">Transaction</th>
                  <th scope="col" className="px-3 py-2.5">Project / Company</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Credit</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Debit</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Balance</th>
                  <th scope="col" className="px-3 py-2.5 text-center"><span className="sr-only">View details</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">{data.items.map((item) => <tr key={item.id} className="align-middle transition-colors hover:bg-slate-50/70">
                <td className="px-3 py-2.5"><div className="flex min-w-0 items-start gap-2"><span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg ${item.direction === "CREDIT" ? "bg-emerald-50 text-emerald-600" : "bg-rose-50 text-rose-600"}`}>{item.direction === "CREDIT" ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}</span><div className="min-w-0"><p className="break-words font-semibold leading-4 text-[#17243B]">{transactionName(item)}</p><p className="mt-1 text-[11px] leading-4 text-slate-400">{item.paymentDate ? formatDatePart(item.paymentDate + "T12:00:00") : formatDateTime(item.dateTime)}{item.paymentDate && item.method ? ` · ${label(item.method)}` : ""}</p></div></div></td>
                <td className="px-3 py-2.5 text-xs leading-4 text-slate-600"><span className="break-words">{passbookProject(item)}</span></td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs font-semibold tabular-nums">
                  {item.creditPaise ? <span className="text-emerald-600">{formatCurrencyInr(item.creditPaise)}</span> : <span className="text-slate-400">—</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs font-semibold tabular-nums">
                  {item.debitPaise ? <span className="text-rose-600">{formatCurrencyInr(item.debitPaise)}</span> : <span className="text-slate-400">—</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs font-semibold tabular-nums text-[#17243B]">
                  {item.balanceAfterPaise == null ? "—" : formatCurrencyInr(item.balanceAfterPaise)}
                </td>
                <td className="px-3 py-2.5 text-center"><button type="button" className="mx-auto grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#0052FF] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0052FF]/40" onClick={() => setDetails(item)} title="View transaction details" aria-label="View transaction details"><Eye size={15} /></button></td>
              </tr>)}</tbody>
            </table>
          </div>
          <div className="space-y-3 lg:hidden">{data.items.map((item) => <article key={item.id} className="w-full rounded-2xl border border-slate-200/90 bg-white p-3 shadow-none">
            <div className="flex items-start gap-2.5">
              <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${item.direction === "CREDIT" ? "bg-emerald-50 text-emerald-600" : "bg-rose-50 text-rose-600"}`} aria-hidden="true">{item.direction === "CREDIT" ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}</span>
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-semibold leading-5 text-[#17243B]">{transactionName(item)}</p>
                {item.transactionType !== openingBalanceTransactionType && <p className="mt-0.5 break-words text-xs font-medium leading-4 text-slate-500">{label(item.transactionType)}</p>}
              </div>
            </div>
            <div className="mt-2 flex min-w-0 items-center justify-between gap-2 text-xs text-slate-500"><div className="flex min-w-0 items-center gap-1.5"><Folder size={14} className="shrink-0 text-slate-400" aria-hidden="true" /><span className="min-w-0 break-words">{passbookProject(item)}</span></div><span className="shrink-0">{formatDatePart(item.paymentDate || item.fundingDate ? `${item.paymentDate || item.fundingDate}T12:00:00` : item.dateTime)}</span></div>
            <dl className="mt-2 grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-2.5 text-right tabular-nums">
              <div className="min-w-0">
                <dt className="text-[11px] font-medium text-slate-500">Credit</dt>
                <dd className={`mt-0.5 break-words text-xs font-semibold ${item.creditPaise ? "text-emerald-600" : "text-slate-400"}`}>
                  {item.creditPaise ? formatCurrencyInr(item.creditPaise) : "—"}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[11px] font-medium text-slate-500">Debit</dt>
                <dd className={`mt-0.5 break-words text-xs font-semibold ${item.debitPaise ? "text-rose-600" : "text-slate-400"}`}>
                  {item.debitPaise ? formatCurrencyInr(item.debitPaise) : "—"}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[11px] font-medium text-slate-500">Balance</dt>
                <dd className="mt-0.5 break-words text-xs font-semibold text-[#17243B]">
                  {item.balanceAfterPaise == null ? "—" : formatCurrencyInr(item.balanceAfterPaise)}
                </dd>
              </div>
            </dl>
            <div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-400"><div className="flex min-w-0 items-center gap-2"><span>{item.paymentDate ? (item.method ? label(item.method) : "—") : formatTimePart(item.dateTime)}</span><StatusMark status={item.status} /></div><button type="button" className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 hover:text-[#0052FF] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0052FF]/40" onClick={() => setDetails(item)} title="View transaction details" aria-label="View transaction details"><Eye size={16} /> Details</button></div>
          </article>)}</div>
        </> : <EmptyState title="No wallet transactions found">Try adjusting the filters or refresh after recording a wallet transaction.</EmptyState>}
        {!!data?.pagination.totalPages && data.pagination.totalPages > 1 && <div className="flex items-center justify-between border-t border-slate-100 px-3 py-3 text-xs text-slate-500 sm:px-4"><span>Page {data.pagination.page} of {data.pagination.totalPages}</span><div className="flex gap-2"><Button variant="secondary" className="h-8 px-3 text-xs" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</Button><Button variant="secondary" className="h-8 px-3 text-xs" disabled={page >= data.pagination.totalPages} onClick={() => setPage((value) => value + 1)}>Next</Button></div></div>}
      </Card>

      {embedded && summary && (
        <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
          <span className="font-semibold text-slate-700">Closing balance</span>
          <strong className="tabular-nums text-slate-900">{formatCurrencyInr(summary.closingBalancePaise)}</strong>
        </div>
      )}

      {addingFunds && <CompanyFundingDialog onClose={() => setAddingFunds(false)} onSaved={() => {
        if (page === 1) void fetchPassbook(true);
        else setPage(1);
        window.dispatchEvent(new Event("tavattam:balance-updated"));
      }} />}

      <Dialog open={Boolean(details)} title="Transaction Details" onClose={() => setDetails(null)} contentClassName="p-5 sm:p-6">
        {details && <div className="space-y-4"><div className="flex items-start justify-between gap-3"><div><p className="text-lg font-bold text-[#17243B]">{showingOpeningBalance ? "Opening Balance" : (embedded ? details.movementLabel : undefined) || label(details.transactionType)}</p><p className="mt-1 text-xs text-slate-500">{details.paymentDate || details.fundingDate ? formatDatePart(`${details.paymentDate || details.fundingDate}T12:00:00`) : formatDateTime(details.dateTime)}</p></div><StatusMark status={details.status} /></div><div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{[["Transaction ID", showingOpeningBalance ? "—" : details.reference || details.id], ["Paid to / Received from", showingOpeningBalance ? "Company Wallet" : details.paidToFrom], ["Project", details.projectName || "Company"], ["Purpose", showingOpeningBalance ? "Opening Balance" : details.purpose], ["Method", details.method ? label(details.method) : "—"], ...(details.paymentDate ? [["Posted", formatDateTime(details.dateTime)]] : []), ["Processed by", details.processedBy || "—"], ["Balance before", details.balanceBeforePaise == null ? "—" : formatCurrencyInr(details.balanceBeforePaise)], ["Credited", details.creditPaise ? formatCurrencyInr(details.creditPaise) : "—"], ["Debited", details.debitPaise ? formatCurrencyInr(details.debitPaise) : "—"], ["Balance after", details.balanceAfterPaise == null ? "—" : formatCurrencyInr(details.balanceAfterPaise)]].map(([name, value]) => <div key={name} className="rounded-xl border border-slate-100 bg-slate-50/60 p-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{name}</p><p className="mt-1 break-words text-sm font-medium text-slate-700">{value}</p></div>)}</div>{!showingOpeningBalance && details.documentReference && <p className="break-words text-sm text-slate-600">Supporting document {details.documentReference}</p>}{!showingOpeningBalance && details.receiptFileName && <p className="text-sm text-slate-600">Attachment: {details.receiptFileName}</p>}<div className="flex justify-end"><Button variant="secondary" onClick={() => setDetails(null)}><CheckCircle2 size={16} /> Close</Button></div></div>}
      </Dialog>
    </div>
  );
}


function CompanyFundingDialog({ onClose, onSaved }: { onClose(): void; onSaved(): void }) {
  const today = getKolkataTodayIso();
  const dateId = useId();
  const [fundingDate, setFundingDate] = useState(today);
  const [sourceType, setSourceType] = useState<"OWN_FUNDS" | "CLIENT_PAYMENT">("OWN_FUNDS");
  const [sourceName, setSourceName] = useState("");
  const [clientId, setClientId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [clientProjects, setClientProjects] = useState<Array<{ clientId: string; clientName: string; projectId: string; projectName: string }>>([]);
  const [loadingSources, setLoadingSources] = useState(true);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const key = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void api<{ projectClients?: Array<{ clientId: string; displayName: string; projectId: string; projectName: string }> }>("/payments/context", { signal: controller.signal })
      .then((result) => setClientProjects((result.projectClients ?? []).map((item) => ({
        clientId: item.clientId, clientName: item.displayName, projectId: item.projectId, projectName: item.projectName,
      }))))
      .catch(() => { if (!controller.signal.aborted) setClientProjects([]); })
      .finally(() => { if (!controller.signal.aborted) setLoadingSources(false); });
    return () => controller.abort();
  }, []);

  const clients = useMemo(() => Array.from(new Map(clientProjects.map((item) => [item.clientId, item.clientName])).entries())
    .map(([value, label]) => ({ value, label })), [clientProjects]);
  const projects = useMemo(() => clientProjects.filter((item) => item.clientId === clientId)
    .map((item) => ({ value: item.projectId, label: item.projectName })), [clientId, clientProjects]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const form = new FormData(event.currentTarget);
    if (sourceType === "OWN_FUNDS" && !sourceName.trim()) {
      setError("Enter the source name.");
      return;
    }
    if (sourceType === "CLIENT_PAYMENT" && (!clientId || !projectId)) {
      setError("Select a client and project.");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    key.current ??= crypto.randomUUID();
    try {
      await api("/admin/company-wallet/funding", {
        method: "POST",
        body: JSON.stringify({
          amountPaise: rupeesToPaise(String(form.get("amount"))),
          fundingDate, sourceType, ...(sourceType === "OWN_FUNDS" ? { sourceName: sourceName.trim() } : { clientId, projectId }),
          idempotencyKey: key.current,
        }),
      });
      onSaved();
      setSuccess(true);
      window.setTimeout(onClose, 1400);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to add company funds.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog open title="Add Company Funds" onClose={() => { if (!inFlight.current) onClose(); }}>
      {success ? <div className="space-y-4 py-4 text-center" role="status">
        <div className="mx-auto flex h-16 w-16 animate-in items-center justify-center rounded-full bg-emerald-50 fade-in zoom-in-95 duration-200">
          <CheckCircle2 className="text-emerald-600" size={38} aria-hidden="true" />
        </div>
        <div><h3 className="text-lg font-semibold text-slate-900">Funding Successful</h3><p className="mt-1 text-sm text-slate-600">Company Wallet has been credited.</p></div>
      </div> : <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        {error && <ErrorNotice message={error} />}
        <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Amount (₹)
            <Input name="amount" type="number" min="0.01" max="1000000000" step="0.01" required className="mt-1 w-full" />
          </label>
          <div className="min-w-0">
            <label htmlFor={`${dateId}-date-range-trigger`} className="mb-1 block text-sm">Date</label>
            <TaskDateRangeControls idPrefix={dateId} fromDate={fundingDate} toDate={fundingDate} maxDate={today}
              minDate="2000-01-01" todayDate={today} singleDate disabled={saving} onChangeRange={setFundingDate} />
          </div>
          <div className="min-w-0 space-y-1"><span className="text-sm">Funding source</span>
            <Dropdown withinDialog matchTriggerWidth ariaLabel="Funding source" value={sourceType} options={[{ value: "OWN_FUNDS", label: "Own Funds" }, { value: "CLIENT_PAYMENT", label: "Client Payment" }]} onChange={(value) => {
              const next = value as "OWN_FUNDS" | "CLIENT_PAYMENT";
              setSourceType(next); setError("");
              if (next === "OWN_FUNDS") { setClientId(""); setProjectId(""); }
              else setSourceName("");
            }} disabled={saving} />
          </div>
          {sourceType === "OWN_FUNDS" ? <label className="text-sm">Source name
            <Input value={sourceName} onChange={(event) => setSourceName(event.target.value)} maxLength={160} required className="mt-1 w-full" />
          </label> : <>
            <div className="min-w-0 space-y-1"><span className="text-sm">Client</span>
              <Dropdown withinDialog matchTriggerWidth ariaLabel="Client" value={clientId} options={[{ value: "", label: loadingSources ? "Loading clients…" : "Select Client" }, ...clients]} onChange={(value) => { setClientId(value); setProjectId(""); }} disabled={saving || loadingSources} />
            </div>
            <div className="min-w-0 space-y-1"><span className="text-sm">Project</span>
              <Dropdown withinDialog matchTriggerWidth ariaLabel="Project" value={projectId} options={[{ value: "", label: clientId ? "Select Project" : "Select a client first" }, ...projects]} onChange={setProjectId} disabled={saving || loadingSources || !clientId} />
            </div>
          </>}
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? "Recording…" : "Add Funds"}</Button>
        </div>
      </form>
      }
    </Dialog>
  );
}
