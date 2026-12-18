import {
  CheckCircle2,

  AlertCircle,
  ArrowRight,
  Clock,
  Coins,
  CreditCard,
  Edit2,
  Eye,
  FileText,
  Filter,
  HardHat,
  History,
  Plus,
  ReceiptIndianRupee,
  RefreshCw,
  Search,
  User,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { formatCurrencyInr, getKolkataTodayIso } from "@tavattam/shared";
import { useAuth } from "../auth";
import { Badge, Button, Card, Dialog, EmptyState, ErrorNotice, Input } from "./ui";
import { api } from "../lib/api";
import { formatDate } from "../lib/dates";
import { LabourPaymentPanel, labourRunningBalanceLabel } from "./LabourPaymentPanel";
import { LabourWageStatement } from "./attendance/LabourWageStatement";
import { EditLabourModal } from "./EditLabourModal";
import { CreateLabourModal } from "./CreateLabourModal";

interface LabourBalanceItem {
  labourId: string;
  labourName: string;
  labourType: string;
  phoneNumber: string;
  dailyWagePaise: number;
  overtimePercentage: number;
  status: string;
  projectId: string;
  projectName: string;
  projectCode: string;
  totalEarnedWagesPaise: number;
  totalBaseWagesPaise: number;
  totalOvertimeWagesPaise: number;
  totalSettledWagesPaise: number;
  totalPaidCashPaise: number;
  totalAdvancesIssuedPaise: number;
  totalAdvancesRecoveredPaise: number;
  outstandingAdvancePaise: number;
  unsettledWagesPaise: number;
  netPayablePaise: number;
  runningBalancePaise: number;
  projectBalancePaise?: number | null;
  paymentStatus: "SETTLED" | "PARTIALLY_PAID" | "UNPAID" | "ADVANCE_OUTSTANDING";
  lastPaymentDate?: string | null;
  projectBreakdown?: LabourBalanceItem[];
}

interface ProjectOption {
  id: string;
  name: string;
  projectCode: string;
}

interface LabourPaymentsManagerProps {
  fixedProjectId?: string;
  userRole?: string;
}

interface LabourPaymentTransaction {
  id: string;
  labourId: string;
  labourName: string;
  projectId: string;
  projectName: string;
  amountPaise: number;
  wageSettlementPaise: number;
  advancePaise: number;
  paymentDate: string;
  paymentMode: string;
  recordedByName?: string | null;
  createdAt?: string | null;
}

function formatLabourTransactionDateTime(value?: string | null) {
  if (!value) return "Not set";
  const normalized = value.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(value)
    ? value
    : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value || "";
  return `${get("day")}-${get("month")}-${get("year")}, ${get("hour")}:${get("minute")} ${get("dayPeriod").toUpperCase()}`;
}

export function LabourPaymentsManager({
  fixedProjectId,
  userRole,
}: LabourPaymentsManagerProps) {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const role = userRole || user?.role;
  const isSupervisor = role === "SITE_SUPERVISOR";
  const isAdmin = role === "SUPER_ADMIN" || role === "ADMIN" || role === "OWNER" || role === "PROJECT_MANAGER" || role === "ACCOUNTS";
  const canPayLabour = isAdmin || role === "CIVIL_ENGINEER" || role === "SITE_SUPERVISOR" || Boolean(user?.permissions?.includes("payments.create"));
  const canEditLabour = role === "SUPER_ADMIN" || role === "ADMIN" || role === "OWNER" || Boolean(user?.permissions?.includes("labours.manage"));

  const urlProjectId = searchParams.get("projectId");
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    fixedProjectId || urlProjectId || "ALL"
  );
  const [balances, setBalances] = useState<LabourBalanceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [activeTab, setActiveTab] = useState<"overview" | "history">("overview");
  const [historySearch, setHistorySearch] = useState("");
  const [historyDateFrom, setHistoryDateFrom] = useState("");
  const [historyDateTo, setHistoryDateTo] = useState("");
  const [historyProjectId, setHistoryProjectId] = useState("ALL");
  const [historyPaymentType, setHistoryPaymentType] = useState<"ALL" | "WAGE" | "ADVANCE">("ALL");
  const [historyTransactions, setHistoryTransactions] = useState<LabourPaymentTransaction[]>([]);
  const [historyTransactionsLoading, setHistoryTransactionsLoading] = useState(false);
  const [historyTransactionsError, setHistoryTransactionsError] = useState("");

  // Summary
  const [summary, setSummary] = useState({
    totalLabourers: 0,
    totalEarnedPaise: 0,
    totalSettledPaise: 0,
    totalOutstandingAdvancePaise: 0,
    totalNetPayablePaise: 0,
  });

  // Pay Modal
  const [payingLabour, setPayingLabour] = useState<LabourBalanceItem | null>(null);
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [paymentStatementDate, setPaymentStatementDate] = useState<string>();
  const [paymentStatementProject, setPaymentStatementProject] = useState("ALL");
  const [historyLabour, setHistoryLabour] = useState<LabourBalanceItem | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyData, setHistoryData] = useState<any>(null);

  // Edit & Add Labour Modals
  const [editingLabourId, setEditingLabourId] = useState<string | null>(null);
  const [openAddLabour, setOpenAddLabour] = useState(false);
  const [viewingPaymentLabour, setViewingPaymentLabour] = useState<LabourBalanceItem | null>(null);

  // Load projects if not fixed
  useEffect(() => {
    if (!fixedProjectId) {
      const endpoint = isSupervisor ? "/my-projects" : "/projects";
      api<{ items?: any[]; projects?: any[] }>(endpoint)
        .then((res) => {
          const list = res.items || res.projects || [];
          const projectList = list.map((p: any) => ({
            id: p.id,
            name: p.name,
            projectCode: p.projectCode || p.project_code || "",
          }));
          setProjects(projectList);
          const currentUrlParam = searchParams.get("projectId");
          if (currentUrlParam && (projectList.some((p: any) => p.id === currentUrlParam) || currentUrlParam === "ALL")) {
            setSelectedProjectId(currentUrlParam);
          } else if (!fixedProjectId && !currentUrlParam) {
            setSelectedProjectId("ALL");
          }
        })
        .catch(() => { });
    } else {
      setSelectedProjectId(fixedProjectId);
    }
  }, [fixedProjectId, isSupervisor]);

  // Load balances and accounts for selected project
  const loadBalances = async () => {
    if (!selectedProjectId) return;
    setLoading(true);
    setError("");
    try {
      const balRes = await api<{ items: LabourBalanceItem[]; summary: any }>(`/projects/${selectedProjectId}/labour-balances`);
      const items = balRes.items || [];
      setBalances(items);
      setSummary(balRes.summary || {
        totalLabourers: 0,
        totalEarnedPaise: 0,
        totalSettledPaise: 0,
        totalOutstandingAdvancePaise: 0,
        totalNetPayablePaise: 0,
      });

      // Synchronize viewing payment modal item if open
      if (viewingPaymentLabour) {
        const updated = items.find(
          (b) => b.labourId === viewingPaymentLabour.labourId && b.projectId === viewingPaymentLabour.projectId
        );
        if (updated) setViewingPaymentLabour(updated);
      }

    } catch (err: any) {
      setError(err.message || "Failed to load labour balances");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedProjectId) {
      void loadBalances();
    }
  }, [selectedProjectId]);

  const openPayDialog = (item: LabourBalanceItem) => {
    setPaymentStatementDate(undefined);
    setPaymentStatementProject("ALL");
    setPayingLabour(item);
  };

  useEffect(() => {
    if (activeTab !== "history") return;
    const projectIds = selectedProjectId !== "ALL"
      ? [selectedProjectId]
      : projects.map((project) => project.id);
    if (projectIds.length === 0) {
      setHistoryTransactions([]);
      return;
    }

    let cancelled = false;
    setHistoryTransactionsLoading(true);
    setHistoryTransactionsError("");
    Promise.all(projectIds.map((projectId) => api<{ items?: LabourPaymentTransaction[] }>(`/projects/${projectId}/labour-payments`)))
      .then((responses) => {
        if (cancelled) return;
        const transactions = responses
          .flatMap((response) => response.items || [])
          .sort((a, b) => {
            const aTime = Date.parse(a.createdAt || a.paymentDate || "") || 0;
            const bTime = Date.parse(b.createdAt || b.paymentDate || "") || 0;
            return bTime - aTime;
          });
        setHistoryTransactions(transactions);
      })
      .catch((err: any) => {
        if (!cancelled) setHistoryTransactionsError(err.message || "Failed to load payment history");
      })
      .finally(() => {
        if (!cancelled) setHistoryTransactionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, projects, selectedProjectId]);

  const openHistoryDialog = async (item: LabourBalanceItem) => {
    setHistoryLabour(item);
    setHistoryLoading(true);
    setHistoryData(null);
    try {
      const response = await api<any>(item.projectId === "ALL"
        ? `/labours/${item.labourId}/payment-history`
        : `/projects/${item.projectId}/labours/${item.labourId}/payment-history`);
      setHistoryData(item.projectId === "ALL" ? {
        ...response,
        earnings: {
          totalEarnedWagesPaise: item.totalEarnedWagesPaise,
          totalBaseWagesPaise: item.totalBaseWagesPaise,
          totalOvertimeWagesPaise: item.totalOvertimeWagesPaise,
        },
        balances: {
          totalSettledWagesPaise: item.totalSettledWagesPaise,
          unsettledWagesPaise: item.unsettledWagesPaise,
          outstandingAdvancePaise: item.outstandingAdvancePaise,
          netPayablePaise: item.netPayablePaise,
        },
        advances: [],
        recoveries: [],
      } : response);
    } catch (err) {
      console.error(err);
    } finally {
      setHistoryLoading(false);
    }
  };

  // Filter items
  const filteredBalances = balances.filter((item) => {
    if (statusFilter !== "ALL" && item.paymentStatus !== statusFilter) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        item.labourName.toLowerCase().includes(q) ||
        item.phoneNumber.includes(q) ||
        item.labourType.toLowerCase().includes(q) ||
        (item.projectName && item.projectName.toLowerCase().includes(q)) ||
        (item.projectCode && item.projectCode.toLowerCase().includes(q))
      );
    }
    return true;
  });

  const filteredHistoryTransactions = historyTransactions.filter((transaction) => {
    const paymentType = Number(transaction.advancePaise || 0) > 0 ? "ADVANCE" : "WAGE";
    const paymentDay = (transaction.paymentDate || transaction.createdAt || "").slice(0, 10);
    if (historyProjectId !== "ALL" && transaction.projectId !== historyProjectId) return false;
    if (historyPaymentType !== "ALL" && paymentType !== historyPaymentType) return false;
    if (historyDateFrom && paymentDay < historyDateFrom) return false;
    if (historyDateTo && paymentDay > historyDateTo) return false;
    if (historySearch.trim() && !transaction.labourName.toLowerCase().includes(historySearch.trim().toLowerCase())) return false;
    return true;
  });

  const historyProjectOptions = projects.length > 0
    ? projects
    : Array.from(new Map(historyTransactions.map((transaction) => [transaction.projectId, {
      id: transaction.projectId,
      name: transaction.projectName,
      projectCode: "",
    }])).values());
  const individualHistoryTransactions = Array.isArray(historyData?.payments)
    ? [...historyData.payments].sort((a: any, b: any) => {
      const aTime = Date.parse(a.createdAt || a.paymentDate || "") || 0;
      const bTime = Date.parse(b.createdAt || b.paymentDate || "") || 0;
      return bTime - aTime;
    })
    : [];

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div>
        <div>
          <h2 className="text-lg font-semibold text-stone-900">Labour Payments & Advances</h2>
        </div>
      </div>

      <div className="flex items-center gap-1 border-b border-stone-200" role="tablist" aria-label="Labour payments sections">
        {([
          ["overview", "Overview"],
          ["history", "Payment History"],
        ] as const).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            onClick={() => setActiveTab(tab)}
            className={`border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors ${activeTab === tab
              ? "border-[var(--royal)] text-[var(--royal)]"
              : "border-transparent text-stone-500 hover:border-stone-300 hover:text-stone-800"
              }`}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === "overview" && (
        <>
      {error && <ErrorNotice message={error} />}
      {/* Mobile summary cards */}
      <div className="grid grid-cols-2 gap-3 lg:hidden">
        <Card className="border-[#345CF4]/15 bg-[#345CF4]/[0.06] p-3 shadow-none">
          <Coins size={17} className="text-[#345CF4]" aria-hidden="true" />
          <p className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-stone-500">Total Earned Wages</p>
          <p className="mt-1 truncate text-base font-bold text-[#345CF4]">{formatCurrencyInr(summary.totalEarnedPaise)}</p>
        </Card>
        <Card className="border-emerald-200 bg-emerald-50/70 p-3 shadow-none">
          <CheckCircle2 size={17} className="text-emerald-600" aria-hidden="true" />
          <p className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Wages Settled</p>
          <p className="mt-1 truncate text-base font-bold text-emerald-700">{formatCurrencyInr(summary.totalSettledPaise)}</p>
        </Card>
        <Card className="border-purple-200 bg-purple-50/70 p-3 shadow-none">
          <Wallet size={17} className="text-purple-600" aria-hidden="true" />
          <p className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-purple-700">Outstanding Advances</p>
          <p className="mt-1 truncate text-base font-bold text-purple-700">{formatCurrencyInr(summary.totalOutstandingAdvancePaise)}</p>
        </Card>
        <Card className="border-amber-200 bg-amber-50/70 p-3 shadow-none">
          <ReceiptIndianRupee size={17} className="text-amber-600" aria-hidden="true" />
          <p className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-amber-700">Net Payable</p>
          <p className="mt-1 truncate text-base font-bold text-amber-700">{formatCurrencyInr(summary.totalNetPayablePaise)}</p>
        </Card>
      </div>

      {/* Desktop summary stat cards */}
      <div className="hidden grid-cols-2 gap-4 sm:grid-cols-4 lg:grid">
        <Card className="p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-stone-500">Total Earned Wages</p>
          <p className="mt-1 text-xl font-bold text-stone-900">
            {formatCurrencyInr(summary.totalEarnedPaise)}
          </p>
          <p className="mt-0.5 text-xs text-stone-400">{summary.totalLabourers} assigned workers</p>
        </Card>

        <Card className="p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-stone-500">Wages Settled</p>
          <p className="mt-1 text-xl font-bold text-emerald-700">
            {formatCurrencyInr(summary.totalSettledPaise)}
          </p>
          <p className="mt-0.5 text-xs text-stone-400">Total wage disbursements</p>
        </Card>

        <Card className="p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-stone-500">Outstanding Advances</p>
          <p className="mt-1 text-xl font-bold text-purple-700">
            {formatCurrencyInr(summary.totalOutstandingAdvancePaise)}
          </p>
          <p className="mt-0.5 text-xs text-stone-400">Recoverable against future work</p>
        </Card>

        <Card className="p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-stone-500">Net Payable</p>
          <p className="mt-1 text-xl font-bold text-amber-700">
            {formatCurrencyInr(summary.totalNetPayablePaise)}
          </p>
          <p className="mt-0.5 text-xs text-stone-400">Unsettled minus advances</p>
        </Card>
      </div>

      {/* Mobile filters & search */}
      <div className="space-y-2 lg:hidden">
        <div className="relative w-full">
          <Search size={16} className="absolute left-3 top-2.5 text-stone-400" />
          <Input
            placeholder="Search labourer by name or phone…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-9 w-full pl-9"
          />
        </div>
        <div className="flex min-w-0 items-center gap-2">
          {!fixedProjectId && (
            <select
              value={selectedProjectId}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedProjectId(val);
                setSearchParams((prev) => {
                  const next = new URLSearchParams(prev);
                  if (val === "ALL") next.delete("projectId");
                  else next.set("projectId", val);
                  return next;
                });
              }}
              className="h-9 min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-800 shadow-sm focus:border-[var(--royal)] focus:outline-none focus:ring-2 focus:ring-[var(--royal)]/15"
              aria-label="Filter by Project"
            >
              <option value="ALL">All Projects</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          )}
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-800 shadow-sm focus:border-[var(--royal)] focus:outline-none focus:ring-2 focus:ring-[var(--royal)]/15"
            aria-label="Filter by Payment Status"
          >
            <option value="ALL">All Status</option>
            <option value="UNPAID">Unpaid</option>
            <option value="PARTIALLY_PAID">Partially Paid</option>
            <option value="SETTLED">Settled</option>
            <option value="ADVANCE_OUTSTANDING">Advance Outstanding</option>
          </select>
          <Button variant="ghost" className="h-9 w-9 shrink-0 p-0" onClick={() => void loadBalances()} title="Refresh list" aria-label="Refresh list">
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </Button>
        </div>
      </div>

      {/* Desktop filters & search */}
      <div className="hidden flex-col gap-3 sm:flex-row sm:items-center sm:justify-between lg:flex">
        <div className="flex flex-1 flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search size={16} className="absolute left-3 top-2.5 text-stone-400" />
            <Input
              placeholder="Search labourer by name or phone…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-9"
            />
          </div>

          <div className="flex items-center gap-2">
            {!fixedProjectId && (
              <select
                value={selectedProjectId}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedProjectId(val);
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev);
                    if (val === "ALL") next.delete("projectId");
                    else next.set("projectId", val);
                    return next;
                  });
                }}
                className="h-9 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 shadow-sm focus:border-stone-900 focus:outline-none"
                aria-label="Filter by Project"
              >
                <option value="ALL">All Projects</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.name}</option>
                ))}
              </select>
            )}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 shadow-sm focus:border-stone-900 focus:outline-none h-9"
              aria-label="Filter by Payment Status"
            >
              <option value="ALL">All</option>
              <option value="UNPAID">Unpaid</option>
              <option value="PARTIALLY_PAID">Partially Paid</option>
              <option value="SETTLED">Settled</option>
              <option value="ADVANCE_OUTSTANDING">Advance Outstanding</option>
            </select>

            <Button variant="ghost" className="h-9 px-2" onClick={() => void loadBalances()} title="Refresh list">
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            </Button>
          </div>
        </div>
      </div>

      {/* Balances Table */}
      {loading ? (
        <Card className="p-12 text-center text-sm text-stone-500">
          Loading wage balances…
        </Card>
      ) : filteredBalances.length === 0 ? (
        <Card>
          <EmptyState title="No labour wage records found" />
        </Card>
      ) : (
        <Card className="hidden overflow-hidden border border-stone-200/80 bg-white p-0 shadow-sm lg:block">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[650px]">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50/90 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <th className="py-3 px-4 text-left w-[50%]">Labour Name</th>
                  <th className="py-3 px-4 text-right w-[25%]">Running Balance</th>
                  <th className="py-3 px-4 text-center w-[25%]">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200/70 text-xs">
                {filteredBalances.map((item) => (
                  <tr key={`${item.projectId}-${item.labourId}`} className="hover:bg-stone-50/60 transition-colors">
                    {/* 1. Labour Name */}
                    <td className="py-3 px-4 text-left align-middle">
                      <div className="font-semibold text-stone-900 text-sm truncate">{item.labourName}</div>
                      {item.phoneNumber && (
                        <div className="text-[11px] text-stone-400 mt-0.5">{item.phoneNumber}</div>
                      )}
                    </td>

                    {/* 2. Payable Amount */}
                    <td className="py-3 px-4 text-right align-middle whitespace-nowrap">
                      <div className="font-semibold text-stone-900 text-sm">
                        {formatCurrencyInr(Math.abs(item.runningBalancePaise))}
                      </div>
                      <div className="mt-0.5 text-[11px] text-stone-500">{labourRunningBalanceLabel(item.runningBalancePaise)}</div>
                    </td>

                    {/* 3. Actions: View, Pay, History */}
                    <td className="py-3 px-4 text-center align-middle whitespace-nowrap">
                      <div className="flex items-center justify-center gap-2">
                        {/* View Details Button */}
                        <Button
                          variant="secondary"
                          className="h-[30px] px-2.5 text-xs font-medium rounded-lg border border-stone-200 hover:bg-stone-100 text-stone-700 inline-flex items-center gap-1"
                          onClick={() => setViewingPaymentLabour(item)}
                          title="View Labour Payment Details"
                        >
                          <Eye size={13} />
                          <span>View</span>
                        </Button>

                        {/* Pay Button */}
                        <Button
                          variant={item.outstandingAdvancePaise > 0 ? "primary" : "secondary"}
                          disabled={!canPayLabour}
                          className={`h-[30px] px-3 text-xs font-semibold rounded-lg transition-all inline-flex items-center gap-1 ${item.outstandingAdvancePaise > 0
                            ? "bg-emerald-700 hover:bg-emerald-800 text-white shadow-xs"
                            : "bg-white text-stone-700 border border-stone-300 hover:bg-stone-50"
                            }`}
                          onClick={() => openPayDialog(item)}
                          title={canPayLabour ? "Pay labour" : "You do not have permission to pay labour"}
                        >
                          <ReceiptIndianRupee size={12} />
                          <span>Pay</span>
                        </Button>

                        <button
                          type="button"
                          className="flex h-[30px] w-[30px] items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-500 transition-colors hover:bg-stone-50 hover:text-stone-900"
                          onClick={() => void openHistoryDialog(item)}
                          title="Payment History"
                          aria-label={`Payment History for ${item.labourName}`}
                        >
                          <History size={14} />
                        </button>

                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Mobile labour cards */}
      {!loading && filteredBalances.length > 0 && (
        <div className="space-y-3 lg:hidden">
          {filteredBalances.map((item) => (
            <Card key={`${item.projectId}-${item.labourId}`} className="border border-stone-200/80 bg-white p-3 shadow-none">
              <div className="flex min-w-0 items-center gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-sm font-bold text-[#345CF4]">
                  {item.labourName.split(" ").filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || <User size={16} />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-stone-900">{item.labourName}</p>
                  <p className="mt-0.5 truncate text-xs text-stone-500">{item.phoneNumber || "No phone"}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-[10px] font-medium text-stone-500">{labourRunningBalanceLabel(item.runningBalancePaise)}</p>
                  <p className="text-sm font-bold text-stone-900">{formatCurrencyInr(Math.abs(item.runningBalancePaise))}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    variant="secondary"
                    className="h-8 w-8 rounded-lg border border-stone-200 p-0 text-stone-700"
                    onClick={() => setViewingPaymentLabour(item)}
                    title="View Labour Payment Details"
                    aria-label={`View payment details for ${item.labourName}`}
                  >
                    <Eye size={14} />
                  </Button>
                  <Button
                    variant="primary"
                    disabled={!canPayLabour}
                    className="h-8 gap-1 rounded-lg px-2.5 text-xs font-semibold"
                    onClick={() => openPayDialog(item)}
                    title={canPayLabour ? "Pay labour" : "You do not have permission to pay labour"}
                  >
                    <ReceiptIndianRupee size={12} />
                    <span>Pay</span>
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
        </>
      )}

      {activeTab === "history" && (
        <Card className="overflow-hidden border border-stone-200/80 bg-white p-0 shadow-sm">
          <div className="space-y-3 border-b border-stone-200 p-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h3 className="text-base font-semibold text-stone-900">Payment History</h3>
                <p className="mt-0.5 text-xs text-stone-500">Latest recorded labour transactions first.</p>
              </div>
              <div className="relative w-full lg:max-w-xs">
                <Search size={16} className="absolute left-3 top-2.5 text-stone-400" />
                <Input
                  placeholder="Search labour name"
                  value={historySearch}
                  onChange={(event) => setHistorySearch(event.target.value)}
                  className="h-9 pl-9"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <Input type="date" aria-label="History start date" value={historyDateFrom} onChange={(event) => setHistoryDateFrom(event.target.value)} className="h-9 text-xs" />
              <Input type="date" aria-label="History end date" value={historyDateTo} onChange={(event) => setHistoryDateTo(event.target.value)} className="h-9 text-xs" />
              <select value={historyProjectId} onChange={(event) => setHistoryProjectId(event.target.value)} aria-label="Filter history by project" className="h-9 rounded-lg border border-stone-300 bg-white px-3 text-xs text-stone-800">
                <option value="ALL">All Projects</option>
                {historyProjectOptions.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
              <select value={historyPaymentType} onChange={(event) => setHistoryPaymentType(event.target.value as "ALL" | "WAGE" | "ADVANCE")} aria-label="Filter history by payment type" className="h-9 rounded-lg border border-stone-300 bg-white px-3 text-xs text-stone-800">
                <option value="ALL">All Payment Types</option>
                <option value="WAGE">Wage</option>
                <option value="ADVANCE">Advance</option>
              </select>
            </div>
          </div>

          {historyTransactionsError && <div className="p-4"><ErrorNotice message={historyTransactionsError} /></div>}
          {historyTransactionsLoading ? (
            <div className="p-12 text-center text-sm text-stone-500">Loading payment history…</div>
          ) : filteredHistoryTransactions.length === 0 ? (
            <div className="p-8"><EmptyState title="No payment transactions found" /></div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1000px] text-left text-xs">
                <thead className="border-b border-stone-200 bg-stone-50/90 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-4 py-3">Date and Time</th>
                    <th className="px-4 py-3">Labour Name</th>
                    <th className="px-4 py-3">Project</th>
                    <th className="px-4 py-3">Payment Type</th>
                    <th className="px-4 py-3">Payment Method</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Paid By</th>
                    <th className="px-4 py-3">Transaction Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200/70">
                  {filteredHistoryTransactions.map((transaction) => {
                    const isAdvance = Number(transaction.advancePaise || 0) > 0;
                    return (
                      <tr key={transaction.id} className="hover:bg-stone-50/60">
                        <td className="whitespace-nowrap px-4 py-3 text-stone-600">{formatLabourTransactionDateTime(transaction.createdAt || transaction.paymentDate)}</td>
                        <td className="px-4 py-3 font-semibold text-stone-900">{transaction.labourName}</td>
                        <td className="px-4 py-3 text-stone-700">{transaction.projectName}</td>
                        <td className="px-4 py-3 text-stone-700">{isAdvance ? "Advance" : "Wage"}</td>
                        <td className="px-4 py-3 text-stone-700">{transaction.paymentMode === "UPI" ? "UPI" : transaction.paymentMode === "BANK_TRANSFER" ? "Online" : transaction.paymentMode === "CASH" ? "Offline (Cash)" : transaction.paymentMode}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-bold tabular-nums text-stone-900">{formatCurrencyInr(transaction.amountPaise)}</td>
                        <td className="px-4 py-3 text-stone-600">{transaction.recordedByName || "—"}</td>
                        <td className="px-4 py-3"><Badge value="CONFIRMED" /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* ============================================================ */}
      {/* UNIFIED PAYMENT & ADVANCE DIALOG                             */}
      {/* ============================================================ */}
      {payingLabour && (
        <Dialog open title={`${paymentStatementDate ? "Wage Statement" : "Pay Labour"} — ${payingLabour.labourName}`}
          onClose={() => { if (!paymentBusy) setPayingLabour(null); }}
          className="h-[min(85dvh,40rem)] [&>div]:h-full" contentClassName="flex min-h-0 flex-col overflow-hidden rounded-b-[23px] p-0 sm:p-0">
          {paymentStatementDate
            ? <LabourWageStatement labourId={payingLabour.labourId} projectId={paymentStatementProject}
              onProjectChange={setPaymentStatementProject} initialDate={paymentStatementDate} today={getKolkataTodayIso()} revision={0} />
            : <LabourPaymentPanel labourId={payingLabour.labourId} name={payingLabour.labourName}
              userRole={userRole} onDone={() => setPayingLabour(null)} onViewStatement={setPaymentStatementDate}
              onSaved={() => void loadBalances()} onBusy={setPaymentBusy} />}
        </Dialog>
      )}

      {/* ============================================================ */}
      {/* PAYMENT & ADVANCE HISTORY MODAL                              */}
      {/* ============================================================ */}
      {historyLabour && (
        <Dialog
          open={Boolean(historyLabour)}
          title={`Payment & Advance History — ${historyLabour.labourName}`}
          onClose={() => setHistoryLabour(null)}
          className="!w-[min(96vw,1100px)] !max-w-[1100px]"
        >
          <div className="space-y-4">
            <p className="-mt-2 text-xs text-stone-500">
              Worker: <span className="font-semibold text-stone-800">{historyLabour.labourName}</span> • Project: {historyLabour.projectName}
            </p>

            {historyLoading ? (
              <div className="p-12 text-center text-sm text-stone-500">Loading history…</div>
            ) : !historyData ? (
              <div className="p-8 text-center text-sm text-stone-500">No history found.</div>
            ) : (
              <div className="mt-4 space-y-5">
                {/* Balance breakdown */}
                <div className="grid grid-cols-4 gap-2 rounded-lg bg-stone-50 p-3 text-xs border border-stone-200">
                  <div>
                    <span className="text-stone-400 block">Total Earned</span>
                    <span className="font-bold text-stone-900">{formatCurrencyInr(historyData.earnings?.totalEarnedWagesPaise)}</span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">Total Settled</span>
                    <span className="font-bold text-emerald-700">{formatCurrencyInr(historyData.balances?.totalSettledWagesPaise)}</span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">Outstanding Adv.</span>
                    <span className="font-bold text-purple-700">{formatCurrencyInr(historyData.balances?.outstandingAdvancePaise)}</span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">Net Payable</span>
                    <span className="font-bold text-amber-800">{formatCurrencyInr(historyData.balances?.netPayablePaise)}</span>
                  </div>
                </div>

                <div>
                  <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-stone-600">Transaction History</h4>
                  <div className="overflow-x-auto rounded-lg border border-stone-200 lg:overflow-x-visible">
                    <table className="w-full min-w-[760px] table-fixed text-left text-xs lg:min-w-0 lg:[&_td]:px-2 lg:[&_th]:px-2">
                      <thead className="border-b border-stone-200 bg-stone-50 text-stone-500">
                        <tr>
                          <th className="w-[14%] whitespace-nowrap px-2 py-2 font-medium sm:px-3">Date</th>
                          <th className="w-[12%] whitespace-nowrap px-2 py-2 font-medium sm:px-3">Time</th>
                          <th className="w-[15%] px-2 py-2 font-medium sm:px-3">Project</th>
                          <th className="w-[17%] px-2 py-2 font-medium sm:px-3">Transaction Type</th>
                          <th className="w-[15%] px-2 py-2 font-medium sm:px-3">Payment Method</th>
                          <th className="w-[12%] whitespace-nowrap px-2 py-2 text-right font-medium sm:px-3">Amount</th>
                          <th className="w-[15%] px-2 py-2 font-medium sm:px-3">Paid By</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {individualHistoryTransactions.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="px-3 py-8 text-center text-xs italic text-stone-400">No transactions recorded</td>
                          </tr>
                        ) : individualHistoryTransactions.map((payment: any) => {
                          const dateTime = formatLabourTransactionDateTime(payment.createdAt || payment.paymentDate);
                          const [date, time] = dateTime.split(", ");
                          const isAdvance = Number(payment.advancePaise || 0) > 0;
                          return (
                            <tr key={payment.id} className="hover:bg-stone-50">
                              <td className="whitespace-nowrap px-3 py-2 font-medium text-stone-800">{date}</td>
                              <td className="whitespace-nowrap px-3 py-2 text-stone-600">{time || "—"}</td>
                              <td className="px-3 py-2 text-stone-700">{payment.projectName || historyData.project?.name || historyLabour.projectName}</td>
                              <td className="px-3 py-2 text-stone-700">{isAdvance ? "Advance Payment" : "Wage Payment"}</td>
                              <td className="px-3 py-2 text-stone-600">{payment.paymentMode === "UPI" ? "UPI" : payment.paymentMode === "BANK_TRANSFER" ? "Online" : payment.paymentMode === "CASH" ? "Offline (Cash)" : payment.paymentMode || "—"}</td>
                              <td className="whitespace-nowrap px-3 py-2 text-right font-bold text-stone-900">{formatCurrencyInr(payment.amountPaise)}</td>
                              <td className="px-3 py-2 text-stone-600">{payment.recordedByName || "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {false && (<>
                {/* Payments List */}
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-stone-600 mb-2">Past Payments</h4>
                  {historyData.payments.length === 0 ? (
                    <p className="text-xs text-stone-400 italic">No payments recorded yet for this project.</p>
                  ) : (
                    <div className="rounded-lg border border-stone-200 overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-stone-50 text-stone-500 font-medium border-b border-stone-200">
                          <tr>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Amount</th>
                            <th className="py-2 px-3">Wage Settled</th>
                            <th className="py-2 px-3">Advance</th>
                            <th className="py-2 px-3">Adv. Recovered</th>
                            <th className="py-2 px-3">Funding</th>
                            <th className="py-2 px-3">Mode</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {historyData.payments.map((p: any) => (
                            <tr key={p.id} className="hover:bg-stone-50">
                              <td className="py-2 px-3 font-medium text-stone-800">{formatLabourTransactionDateTime(p.createdAt || p.paymentDate)}</td>
                              <td className="py-2 px-3 font-bold text-stone-900">{formatCurrencyInr(p.amountPaise)}</td>
                              <td className="py-2 px-3 text-emerald-700 font-medium">{formatCurrencyInr(p.wageSettlementPaise)}</td>
                              <td className="py-2 px-3 text-purple-700">
                                {p.advancePaise > 0 ? formatCurrencyInr(p.advancePaise) : "—"}
                              </td>
                              <td className="py-2 px-3 text-sky-700">
                                {p.advanceRecoveredPaise > 0 ? formatCurrencyInr(p.advanceRecoveredPaise) : "—"}
                              </td>
                              <td className="py-2 px-3 text-stone-500">
                                {p.fundingSource === "SUPERVISOR_PERSONAL" ? "Personal" : "Account"}
                              </td>
                              <td className="py-2 px-3 text-stone-500">{p.paymentMode}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Advances List */}
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-stone-600 mb-2">Advances Log</h4>
                  {historyData.advances.length === 0 ? (
                    <p className="text-xs text-stone-400 italic">No advances issued for this labourer on this project.</p>
                  ) : (
                    <div className="rounded-lg border border-stone-200 overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-stone-50 text-stone-500 font-medium border-b border-stone-200">
                          <tr>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Original</th>
                            <th className="py-2 px-3">Recovered</th>
                            <th className="py-2 px-3">Remaining</th>
                            <th className="py-2 px-3">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {historyData.advances.map((a: any) => (
                            <tr key={a.id} className="hover:bg-stone-50">
                              <td className="py-2 px-3 text-stone-700">{formatDate(a.createdAt)}</td>
                              <td className="py-2 px-3 font-medium text-stone-900">{formatCurrencyInr(a.originalAmountPaise)}</td>
                              <td className="py-2 px-3 text-emerald-700 font-medium">{formatCurrencyInr(a.recoveredAmountPaise)}</td>
                              <td className="py-2 px-3 font-bold text-purple-800">{formatCurrencyInr(a.remainingAmountPaise)}</td>
                              <td className="py-2 px-3">
                                <Badge value={a.status} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
                </>)}
              </div>
            )}
          </div>
        </Dialog>
      )}

      {/* Labour Payment Details Modal */}
      {viewingPaymentLabour && (
        <Dialog
          open={Boolean(viewingPaymentLabour)}
          title={`Labour Payment Details — ${viewingPaymentLabour.labourName}`}
          onClose={() => setViewingPaymentLabour(null)}
        >
          <div className="space-y-5">
            {/* Header info */}
            <div className="flex items-start justify-between border-b border-stone-200 pb-4">
              <div>
                <h3 className="text-lg font-bold text-stone-900">{viewingPaymentLabour.labourName}</h3>
                <div className="mt-1 flex items-center gap-2">
                  <Badge value={viewingPaymentLabour.paymentStatus} />
                </div>
              </div>

              {canEditLabour && (
                <Button
                  variant="primary"
                  className="h-8 px-3 text-xs font-semibold flex items-center gap-1.5"
                  onClick={() => {
                    setEditingLabourId(viewingPaymentLabour.labourId);
                  }}
                >
                  <Edit2 size={13} />
                  <span>Edit Labour</span>
                </Button>
              )}
            </div>

            {/* Profile & Rates Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg bg-stone-50 p-3 border border-stone-200/80">
                <span className="text-stone-400 block font-medium uppercase text-[10px] tracking-wider">Assigned Project</span>
                <span className="font-semibold text-stone-800 text-sm mt-0.5 block truncate">
                  {viewingPaymentLabour.projectName}
                </span>
              </div>

              <div className="rounded-lg bg-stone-50 p-3 border border-stone-200/80">
                <span className="text-stone-400 block font-medium uppercase text-[10px] tracking-wider">Daily Wage</span>
                <span className="font-bold text-stone-900 text-sm mt-0.5 block">
                  ₹{(viewingPaymentLabour.dailyWagePaise / 100).toFixed(0)} / day
                </span>
              </div>

              <div className="rounded-lg bg-stone-50 p-3 border border-stone-200/80">
                <span className="text-stone-400 block font-medium uppercase text-[10px] tracking-wider">Earned Wages</span>
                <span className="font-bold text-stone-900 text-sm mt-0.5 block">
                  {formatCurrencyInr(viewingPaymentLabour.totalEarnedWagesPaise)}
                </span>
              </div>

              <div className="rounded-lg bg-stone-50 p-3 border border-stone-200/80">
                <span className="text-stone-400 block font-medium uppercase text-[10px] tracking-wider">Settled Amount</span>
                <span className="font-bold text-emerald-700 text-sm mt-0.5 block">
                  {formatCurrencyInr(viewingPaymentLabour.totalSettledWagesPaise)}
                </span>
              </div>

              <div className="rounded-lg bg-stone-50 p-3 border border-stone-200/80">
                <span className="text-stone-400 block font-medium uppercase text-[10px] tracking-wider">Advance Balance</span>
                <span className="font-bold text-purple-700 text-sm mt-0.5 block">
                  {formatCurrencyInr(viewingPaymentLabour.outstandingAdvancePaise)}
                </span>
              </div>
            </div>

            {/* Net Payable Highlight */}
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 flex items-center justify-between text-xs">
              <div>
                <span className="text-amber-800 font-semibold block text-xs uppercase tracking-wider">{labourRunningBalanceLabel(viewingPaymentLabour.runningBalancePaise)}</span>
                <span className="text-[11px] text-amber-600">Running balance</span>
              </div>
              <div className="text-right">
                <span className="text-base font-extrabold text-amber-900">
                  {formatCurrencyInr(Math.abs(viewingPaymentLabour.runningBalancePaise))}
                </span>
              </div>
            </div>

            {/* Actions footer inside view */}
            <div className="pt-3 border-t border-stone-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  className="h-9 gap-1.5 px-3 text-xs font-medium lg:hidden"
                  onClick={() => void openHistoryDialog(viewingPaymentLabour)}
                >
                  <History size={13} />
                  <span>History</span>
                </Button>
                <Button
                  variant="primary"
                  disabled={!canPayLabour}
                  className="h-9 px-4 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white inline-flex items-center gap-1.5"
                  onClick={() => {
                    const target = viewingPaymentLabour;
                    setViewingPaymentLabour(null);
                    openPayDialog(target);
                  }}
                >
                  <ReceiptIndianRupee size={13} />
                  <span>Pay Labour</span>
                </Button>
              </div>

              <Button
                variant="secondary"
                className="h-9 px-4 text-xs font-medium"
                onClick={() => setViewingPaymentLabour(null)}
              >
                Close
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      {/* Edit Labour Modal */}
      <EditLabourModal
        open={Boolean(editingLabourId)}
        labourId={editingLabourId}
        onClose={() => setEditingLabourId(null)}
        onSuccess={async () => {
          await loadBalances();
        }}
      />

      {/* Create Labour Modal */}
      <CreateLabourModal
        open={openAddLabour}
        preselectedProjectId={selectedProjectId !== "ALL" ? selectedProjectId : undefined}
        availableProjects={projects}
        onClose={() => setOpenAddLabour(false)}
        onSuccess={async () => {
          await loadBalances();
        }}
      />
    </div>
  );
}
