import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  BarChart2,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Filter,
  Info,
  Layers,
  Plus,
  Receipt,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  formatCurrencyInr,
  getCategoryDisplayName,
  type DateRangePreset,
} from "@tavattam/shared";
import { Badge, Button, Card, EmptyState, ErrorNotice } from "../components/ui";
import { api } from "../lib/api";
import { cn } from "../lib/utils";

// Types
interface FinancialOverviewData {
  project: {
    id: string;
    projectCode: string;
    name: string;
    status: string;
    clientName: string;
    agreedValuePaise: number;
  };
  period: {
    startDate: string;
    endDate: string;
  };
  overview: {
    agreedValuePaise: number;
    lifetimeReceivedPaise: number;
    lifetimeSpentPaise: number;
    remainingContractPaise: number;
    periodReceivedPaise: number;
    periodSpentPaise: number;
    periodNetCashFlowPaise: number;
  };
  cashFlow: {
    openingCashPositionPaise: number;
    periodReceivedPaise: number;
    periodSpentPaise: number;
    periodNetCashFlowPaise: number;
    closingCashPositionPaise: number;
    isNegative: boolean;
    negativeExplanation: string | null;
  };
  categoryBreakdown: Array<{
    category: string;
    categoryLabel: string;
    amountPaise: number;
    transactionCount: number;
    percentageOfTotal: number;
  }>;
  timeline: Array<{
    date: string;
    inflowPaise: number;
    outflowPaise: number;
    netCashFlowPaise: number;
  }>;
}

interface PaymentBreakdownResponse {
  summary: {
    agreedValuePaise: number;
    lifetimeReceivedPaise: number;
    lifetimeCount: number;
    periodReceivedPaise: number;
    periodCount: number;
    outstandingReceivablePaise: number;
    collectionPercentage: number;
  };
  period: {
    startDate: string;
    endDate: string;
    preset?: DateRangePreset;
  };
  items: Array<{
    id: string;
    paymentDate: string;
    amountPaise: number;
    paymentMode: string;
    transactionReference: string;
    status: string;
    notes: string;
    createdAt: string;
    clientName: string;
    projectName: string;
    projectCode: string;
    submittedByName?: string;
  }>;
}

interface ExpenseBreakdownResponse {
  summary: {
    lifetimeSpentPaise: number;
    periodSpentPaise: number;
    categoryBreakdown: Array<{
      category: string;
      categoryLabel: string;
      amountPaise: number;
      transactionCount: number;
      percentageOfTotal: number;
    }>;
  };
  period: {
    startDate: string;
    endDate: string;
    preset?: DateRangePreset;
  };
  items: Array<{
    id: string;
    category: string;
    categoryLabel: string;
    expenseDate: string;
    amountPaise: number;
    paymentStatus: string;
    description: string;
    payeeName: string | null;
    reference: string;
    createdAt: string;
    stageName?: string | null;
    accountName?: string | null;
    createdByName?: string | null;
  }>;
}

interface CashFlowResponse {
  summary: {
    openingCashPositionPaise: number;
    periodReceivedPaise: number;
    periodSpentPaise: number;
    netCashMovementPaise: number;
    closingCashPositionPaise: number;
  };
  period: {
    startDate: string;
    endDate: string;
    preset?: DateRangePreset;
  };
  chartTimeline: Array<{
    date: string;
    inflowPaise: number;
    outflowPaise: number;
    netMovementPaise: number;
  }>;
  entries: Array<{
    id: string;
    date: string;
    description: string;
    moneyInPaise: number;
    moneyOutPaise: number;
    runningBalancePaise: number;
  }>;
}

interface DateFilterProps {
  preset: DateRangePreset | "ALL_TIME";
  onPresetChange: (p: DateRangePreset | "ALL_TIME") => void;
  customStart: string;
  customEnd: string;
  onCustomStartChange: (d: string) => void;
  onCustomEndChange: (d: string) => void;
}

export function ProjectDateFilterBar({
  preset,
  onPresetChange,
  customStart,
  customEnd,
  onCustomStartChange,
  onCustomEndChange,
}: DateFilterProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg border border-stone-200 bg-white">
      <div className="flex items-center gap-2">
        <Calendar size={15} className="text-stone-400" />
        <span className="text-xs font-semibold text-stone-700 uppercase tracking-wide">
          Financial Period:
        </span>
        <select
          className="field h-8 text-xs font-medium py-1 sm:w-44"
          value={preset}
          onChange={(e) => onPresetChange(e.target.value as DateRangePreset | "ALL_TIME")}
        >
          <option value="ALL_TIME">All Time (Lifetime)</option>
          <option value="THIS_MONTH">This Month</option>
          <option value="LAST_MONTH">Last Month</option>
          <option value="THIS_YEAR">This Year</option>
          <option value="CUSTOM">Custom Range…</option>
        </select>
      </div>

      {preset === "CUSTOM" && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label htmlFor="custom-start-input" className="text-stone-500">From:</label>
          <input
            id="custom-start-input"
            type="date"
            className="field h-8 text-xs py-1 px-2 w-32"
            value={customStart}
            onChange={(e) => onCustomStartChange(e.target.value)}
          />
          <label htmlFor="custom-end-input" className="text-stone-500">To:</label>
          <input
            id="custom-end-input"
            type="date"
            className="field h-8 text-xs py-1 px-2 w-32"
            value={customEnd}
            onChange={(e) => onCustomEndChange(e.target.value)}
          />
        </div>
      )}
    </div>
  );
}

// ==========================================
// 1. FINANCIAL SUMMARY TAB (PHASE 6 & 10)
// ==========================================
export function FinancialSummaryTab({
  projectId,
  onNavigateToTab,
}: {
  projectId: string;
  onNavigateToTab: (tabName: string) => void;
}) {
  const [preset, setPreset] = useState<DateRangePreset | "ALL_TIME">("ALL_TIME");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [data, setData] = useState<FinancialOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadData = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (preset) params.set("preset", preset);
    if (preset === "CUSTOM") {
      if (customStart) params.set("startDate", customStart);
      if (customEnd) params.set("endDate", customEnd);
    }

    api<FinancialOverviewData>(`/projects/${projectId}/financial-overview?${params.toString()}`)
      .then((res) => {
        setData(res);
        setError("");
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load financial summary");
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [projectId, preset, customStart, customEnd]);

  if (loading && !data) {
    return (
      <Card className="p-12 text-center text-stone-500">
        <RefreshCw size={20} className="animate-spin mx-auto mb-2 text-stone-400" />
        Loading financial summary…
      </Card>
    );
  }

  if (error && !data) return <ErrorNotice message={error} />;
  if (!data) return null;

  const o = data.overview;
  const isPeriodFiltered = preset !== "ALL_TIME";
  const collectionPercent =
    o.agreedValuePaise > 0
      ? Math.min(100, Math.max(0, (o.lifetimeReceivedPaise / o.agreedValuePaise) * 100))
      : 0;
  const netCashFlowPaise = o.lifetimeReceivedPaise - o.lifetimeSpentPaise;
  const isOvercollected = o.agreedValuePaise - o.lifetimeReceivedPaise < 0;
  const overcollectedAmount = Math.abs(o.agreedValuePaise - o.lifetimeReceivedPaise);

  return (
    <div className="space-y-6">
      {/* Date Filter Bar */}
      <ProjectDateFilterBar
        preset={preset}
        onPresetChange={setPreset}
        customStart={customStart}
        customEnd={customEnd}
        onCustomStartChange={setCustomStart}
        onCustomEndChange={setCustomEnd}
      />

      {error && <ErrorNotice message={error} />}

      {/* PHASE 6: TOP 4 FINANCIAL METRIC CARDS */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* Card 1: Total Project Value */}
        <Card className="p-5 border-stone-200">
          <div className="flex items-center justify-between text-stone-500">
            <span className="text-xs font-semibold uppercase tracking-wider">
              Total Project Value
            </span>
            <Wallet size={16} className="text-stone-400" />
          </div>
          <p className="mt-2 text-2xl font-bold text-stone-900">
            {formatCurrencyInr(o.agreedValuePaise)}
          </p>
          <p className="mt-1 text-xs text-stone-500">Approved contract value</p>
        </Card>

        {/* Card 2: Total Received (Clickable -> Payment History) */}
        <Card
          onClick={() => onNavigateToTab("Payment History")}
          className="p-5 border-stone-200 hover:border-emerald-300 hover:bg-emerald-50/20 cursor-pointer transition-all group"
        >
          <div className="flex items-center justify-between text-emerald-700">
            <span className="text-xs font-semibold uppercase tracking-wider">
              Total Received
            </span>
            <div className="flex items-center gap-1 text-[11px] font-medium text-emerald-800 opacity-80 group-hover:opacity-100">
              Details <ArrowUpRight size={14} />
            </div>
          </div>
          <p className="mt-2 text-2xl font-bold text-emerald-900">
            {formatCurrencyInr(o.lifetimeReceivedPaise)}
          </p>
          <div className="mt-1 flex items-center justify-between text-xs text-stone-500">
            <span>Lifetime receipts</span>
            {isPeriodFiltered && (
              <span className="text-emerald-700 font-medium">
                In Period: {formatCurrencyInr(o.periodReceivedPaise)}
              </span>
            )}
          </div>
        </Card>

        {/* Card 3: Total Spent (Clickable -> Expense Breakdown) */}
        <Card
          onClick={() => onNavigateToTab("Expense Breakdown")}
          className="p-5 border-stone-200 hover:border-stone-400 hover:bg-stone-50/80 cursor-pointer transition-all group"
        >
          <div className="flex items-center justify-between text-stone-700">
            <span className="text-xs font-semibold uppercase tracking-wider">
              Total Spent
            </span>
            <div className="flex items-center gap-1 text-[11px] font-medium text-stone-700 opacity-80 group-hover:opacity-100">
              Breakdown <ArrowDownLeft size={14} />
            </div>
          </div>
          <p className="mt-2 text-2xl font-bold text-stone-900">
            {formatCurrencyInr(o.lifetimeSpentPaise)}
          </p>
          <div className="mt-1 flex items-center justify-between text-xs text-stone-500">
            <span>Lifetime expenditure</span>
            {isPeriodFiltered && (
              <span className="text-stone-800 font-medium">
                In Period: {formatCurrencyInr(o.periodSpentPaise)}
              </span>
            )}
          </div>
        </Card>

        {/* Card 4: Outstanding Receivable */}
        <Card className="p-5 border-stone-200">
          <div className="flex items-center justify-between text-stone-500">
            <span className="text-xs font-semibold uppercase tracking-wider">
              Outstanding Receivable
            </span>
            <Receipt size={16} className="text-stone-400" />
          </div>
          <p
            className={cn(
              "mt-2 text-2xl font-bold",
              isOvercollected ? "text-blue-700" : "text-stone-900",
            )}
          >
            {isOvercollected
              ? `+${formatCurrencyInr(overcollectedAmount)} (Over)`
              : formatCurrencyInr(o.remainingContractPaise)}
          </p>
          <p className="mt-1 text-xs text-stone-500">
            {isOvercollected ? "Overcollected amount" : "Balance to be billed/received"}
          </p>
        </Card>
      </div>

      {/* ADDITIONAL PERFORMANCE CARDS */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {/* Collection Percentage & Progress */}
        <Card className="p-5 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Collection Percentage
          </span>
          <div className="mt-2 flex items-baseline gap-2">
            <p className="text-2xl font-bold text-stone-900">
              {collectionPercent.toFixed(1)}%
            </p>
            <span className="text-xs text-stone-500">of contract value</span>
          </div>
          <div className="mt-3 h-2 w-full rounded-full bg-stone-100 overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all duration-500"
              style={{ width: `${Math.min(collectionPercent, 100)}%` }}
            />
          </div>
        </Card>

        {/* Project Net Cash Flow */}
        <Card className="p-5 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Project Net Cash Flow
          </span>
          <p
            className={cn(
              "mt-2 text-2xl font-bold flex items-center gap-1.5",
              netCashFlowPaise >= 0 ? "text-emerald-800" : "text-red-700",
            )}
          >
            {netCashFlowPaise >= 0 ? (
              <TrendingUp size={20} className="text-emerald-700" />
            ) : (
              <TrendingDown size={20} className="text-red-700" />
            )}
            {formatCurrencyInr(netCashFlowPaise)}
          </p>
          <p className="mt-1 text-xs text-stone-500">
            Lifetime Net Cash: Receipts − Spending
          </p>
        </Card>

        {/* Project Payment Progress */}
        <Card className="p-5 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Project Payment Progress
          </span>
          <p className="mt-2 text-2xl font-bold text-stone-900">
            {formatCurrencyInr(o.lifetimeReceivedPaise)} / {formatCurrencyInr(o.agreedValuePaise)}
          </p>
          <p className="mt-1 text-xs text-stone-500">
            {formatCurrencyInr(o.remainingContractPaise)} remaining to receive
          </p>
        </Card>
      </div>

      {/* Negative Cash Flow Alert if Applicable */}
      {data.cashFlow.isNegative && data.cashFlow.negativeExplanation && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-900 flex items-start gap-3">
          <AlertCircle size={18} className="text-amber-700 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold text-amber-950">
              Funding Requirement Notice
            </span>
            <p className="mt-0.5 text-amber-800">{data.cashFlow.negativeExplanation}</p>
          </div>
        </div>
      )}

      {/* Category Breakdown Preview */}
      <Card className="p-5 border-stone-200">
        <div className="flex items-center justify-between border-b border-stone-100 pb-3">
          <div>
            <h3 className="font-semibold text-stone-900">Expense Category Summary</h3>
            <p className="text-xs text-stone-500">
              Where project funds were allocated in this period
            </p>
          </div>
          <Button
            variant="secondary"
            className="text-xs h-8 px-2.5"
            onClick={() => onNavigateToTab("Expense Breakdown")}
          >
            View Full Breakdown
          </Button>
        </div>

        {data.categoryBreakdown.length > 0 ? (
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.categoryBreakdown.map((cat) => (
              <div
                key={cat.category}
                onClick={() => onNavigateToTab("Expense Breakdown")}
                className="p-3 rounded-md border border-stone-100 hover:border-stone-300 bg-stone-50/50 hover:bg-stone-50 cursor-pointer transition-colors"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-stone-800">{cat.categoryLabel}</span>
                  <span className="font-semibold text-stone-900">
                    {cat.percentageOfTotal.toFixed(1)}%
                  </span>
                </div>
                <p className="mt-1 font-semibold text-stone-900 text-sm">
                  {formatCurrencyInr(cat.amountPaise)}
                </p>
                <div className="mt-2 h-1.5 w-full rounded-full bg-stone-200 overflow-hidden">
                  <div
                    className="h-full bg-stone-700"
                    style={{ width: `${Math.min(cat.percentageOfTotal, 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="py-8 text-center text-xs text-stone-500">
            No expenses recorded in the selected period.
          </div>
        )}
      </Card>
    </div>
  );
}

// ==========================================
// 2. PAYMENT HISTORY TAB (PHASE 7)
// ==========================================
export function PaymentHistoryTab({ projectId }: { projectId: string }) {
  const [preset, setPreset] = useState<DateRangePreset | "ALL_TIME">("ALL_TIME");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [sortOrder, setSortOrder] = useState<"DESC" | "ASC">("DESC");
  const [data, setData] = useState<PaymentBreakdownResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadPayments = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (preset) params.set("preset", preset);
    if (preset === "CUSTOM") {
      if (customStart) params.set("startDate", customStart);
      if (customEnd) params.set("endDate", customEnd);
    }
    params.set("sort", sortOrder);

    api<PaymentBreakdownResponse>(`/projects/${projectId}/payments-breakdown?${params.toString()}`)
      .then((res) => {
        setData(res);
        setError("");
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load payment history");
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadPayments();
  }, [projectId, preset, customStart, customEnd, sortOrder]);

  if (loading && !data) {
    return (
      <Card className="p-12 text-center text-stone-500">
        <RefreshCw size={20} className="animate-spin mx-auto mb-2 text-stone-400" />
        Loading payment records…
      </Card>
    );
  }

  const s = data?.summary;
  const isPeriodFiltered = preset !== "ALL_TIME";

  return (
    <div className="space-y-6">
      {/* Date Filter Bar */}
      <ProjectDateFilterBar
        preset={preset}
        onPresetChange={setPreset}
        customStart={customStart}
        customEnd={customEnd}
        onCustomStartChange={setCustomStart}
        onCustomEndChange={setCustomEnd}
      />

      {error && <ErrorNotice message={error} />}

      {/* PHASE 7: Top Summary Cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card className="p-4 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Lifetime Received
          </span>
          <p className="mt-1 text-2xl font-bold text-emerald-900">
            {formatCurrencyInr(s?.lifetimeReceivedPaise ?? 0)}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">
            {s?.lifetimeCount ?? 0} confirmed receipts
          </p>
        </Card>

        <Card className="p-4 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Received in Period
          </span>
          <p className="mt-1 text-2xl font-bold text-emerald-800">
            {formatCurrencyInr(isPeriodFiltered ? s?.periodReceivedPaise ?? 0 : s?.lifetimeReceivedPaise ?? 0)}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">
            {isPeriodFiltered ? `${s?.periodCount ?? 0} receipts in selected dates` : "All time receipts"}
          </p>
        </Card>

        <Card className="p-4 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Receipt Count
          </span>
          <p className="mt-1 text-2xl font-bold text-stone-900">
            {s?.periodCount ?? 0}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">Transactions in period</p>
        </Card>

        {s?.outstandingReceivablePaise != null && <Card className="p-4 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Outstanding Receivable
          </span>
          <p className="mt-1 text-2xl font-bold text-stone-900">
            {formatCurrencyInr(s?.outstandingReceivablePaise ?? 0)}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">Contract balance remaining</p>
        </Card>}
      </div>

      {/* Receipts Table */}
      <Card className="overflow-hidden border-stone-200">
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5 bg-stone-50/50">
          <div>
            <h3 className="font-semibold text-stone-900">Client Payment Receipts</h3>
            <p className="text-xs text-stone-500">
              Verified incoming payments allocated to this project
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-stone-500">Sort Date:</span>
            <select
              className="field h-8 text-xs py-1"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as "DESC" | "ASC")}
            >
              <option value="DESC">Newest First</option>
              <option value="ASC">Oldest First</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm min-w-[700px]">
            <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-600">
              <tr>
                <th className="px-5 py-3">Receipt Date</th>
                <th className="px-5 py-3">Receipt ID / Ref</th>
                <th className="px-5 py-3">Client</th>
                <th className="px-5 py-3">Payment Mode</th>
                <th className="px-5 py-3 text-right">Amount</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data?.items && data.items.length > 0 ? (
                data.items.map((tx) => (
                  <tr key={tx.id} className="hover:bg-stone-50/60 transition-colors">
                    <td className="px-5 py-3.5 whitespace-nowrap text-stone-700 font-medium">
                      {tx.paymentDate}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-stone-600">
                      <div>{tx.transactionReference || tx.id.slice(0, 8)}</div>
                    </td>
                    <td className="px-5 py-3.5 text-stone-800 font-medium">{tx.clientName}</td>
                    <td className="px-5 py-3.5 text-xs text-stone-600">
                      <span className="rounded bg-stone-100 px-2 py-0.5 font-medium">
                        {tx.paymentMode}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right font-semibold text-emerald-800 whitespace-nowrap">
                      {formatCurrencyInr(tx.amountPaise)}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <Badge value={tx.status} />
                    </td>
                    <td className="px-5 py-3.5 text-xs text-stone-500 max-w-xs truncate">
                      {tx.notes || "—"}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-stone-500 text-xs">
                    No payment receipts match the selected period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

// ==========================================
// 3. EXPENSE BREAKDOWN TAB (PHASE 8)
// ==========================================
export function ExpenseBreakdownTab({ projectId }: { projectId: string }) {
  const [preset, setPreset] = useState<DateRangePreset | "ALL_TIME">("ALL_TIME");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [data, setData] = useState<ExpenseBreakdownResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadExpenses = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (preset) params.set("preset", preset);
    if (preset === "CUSTOM") {
      if (customStart) params.set("startDate", customStart);
      if (customEnd) params.set("endDate", customEnd);
    }
    if (selectedCategory) params.set("category", selectedCategory);

    api<ExpenseBreakdownResponse>(`/projects/${projectId}/expenses-breakdown?${params.toString()}`)
      .then((res) => {
        setData(res);
        setError("");
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load expense breakdown");
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadExpenses();
  }, [projectId, preset, customStart, customEnd, selectedCategory]);

  if (loading && !data) {
    return (
      <Card className="p-12 text-center text-stone-500">
        <RefreshCw size={20} className="animate-spin mx-auto mb-2 text-stone-400" />
        Loading expense records…
      </Card>
    );
  }

  const s = data?.summary;

  return (
    <div className="space-y-6">
      {/* Date Filter Bar */}
      <ProjectDateFilterBar
        preset={preset}
        onPresetChange={setPreset}
        customStart={customStart}
        customEnd={customEnd}
        onCustomStartChange={setCustomStart}
        onCustomEndChange={setCustomEnd}
      />

      {error && <ErrorNotice message={error} />}

      {/* PHASE 8: Overall Expense Breakdown by Category */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-stone-900">
              Expense Categories & Spending Breakdown
            </h3>
            <p className="text-xs text-stone-500">
              Total Spent: {formatCurrencyInr(s?.periodSpentPaise ?? 0)}. Click any category to drill down.
            </p>
          </div>
          {selectedCategory && (
            <button
              onClick={() => setSelectedCategory(null)}
              className="flex items-center gap-1 text-xs text-stone-600 hover:text-stone-900 border border-stone-200 rounded px-2.5 py-1 bg-white"
            >
              <X size={14} /> Clear category filter ({getCategoryDisplayName(selectedCategory)})
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {s?.categoryBreakdown && s.categoryBreakdown.length > 0 ? (
            s.categoryBreakdown.map((cat) => {
              const isSelected = selectedCategory === cat.category;
              return (
                <button
                  key={cat.category}
                  type="button"
                  onClick={() =>
                    setSelectedCategory(isSelected ? null : cat.category)
                  }
                  className={cn(
                    "text-left p-3.5 rounded-lg border transition-all cursor-pointer bg-white",
                    isSelected
                      ? "border-stone-900 ring-2 ring-stone-900/10 shadow-xs bg-stone-50/50"
                      : "border-stone-200 hover:border-stone-300 hover:bg-stone-50/40",
                  )}
                >
                  <div className="flex items-center justify-between text-xs text-stone-500">
                    <span className="font-medium truncate" title={cat.categoryLabel}>
                      {cat.categoryLabel}
                    </span>
                    <span className="font-semibold text-stone-900">
                      {cat.percentageOfTotal.toFixed(1)}%
                    </span>
                  </div>
                  <p className="mt-1.5 text-base font-bold text-stone-900">
                    {formatCurrencyInr(cat.amountPaise)}
                  </p>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-stone-400">
                    <span>{cat.transactionCount} transactions</span>
                  </div>
                </button>
              );
            })
          ) : (
            <div className="col-span-full py-8 text-center text-xs text-stone-500">
              No expense records found for this period.
            </div>
          )}
        </div>
      </div>

      {/* Category Drill-Down: Detailed Expense Transactions Table */}
      <Card className="overflow-hidden border-stone-200">
        <div className="border-b border-stone-200 px-5 py-3.5 bg-stone-50/50 flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-stone-900">
              {selectedCategory
                ? `Drill-Down: ${getCategoryDisplayName(selectedCategory)} Expenses`
                : "All Expense Transactions"}
            </h3>
            <p className="text-xs text-stone-500">
              Itemized project expense disbursements and vendor bills
            </p>
          </div>
          <span className="text-xs text-stone-500">
            {data?.items.length ?? 0} transactions
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm min-w-[760px]">
            <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-600">
              <tr>
                <th className="px-5 py-3">Date</th>
                <th className="px-5 py-3">Category</th>
                <th className="px-5 py-3">Vendor / Payee</th>
                <th className="px-5 py-3">Description</th>
                <th className="px-5 py-3 text-right">Amount</th>
                <th className="px-5 py-3">Payment Method</th>
                <th className="px-5 py-3">Reference / Bill</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data?.items && data.items.length > 0 ? (
                data.items.map((tx) => (
                  <tr key={tx.id} className="hover:bg-stone-50/60 transition-colors">
                    <td className="px-5 py-3.5 whitespace-nowrap text-stone-700 font-medium">
                      {tx.expenseDate}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <span className="rounded bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700">
                        {tx.categoryLabel}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-stone-800">{tx.payeeName || "—"}</td>
                    <td className="px-5 py-3.5 text-xs text-stone-600 max-w-xs truncate" title={tx.description}>
                      {tx.description}
                    </td>
                    <td className="px-5 py-3.5 text-right font-semibold text-stone-900 whitespace-nowrap">
                      {formatCurrencyInr(tx.amountPaise)}
                    </td>
                    <td className="px-5 py-3.5 text-xs text-stone-500 whitespace-nowrap">
                      {tx.accountName || "Site Cash"}
                    </td>
                    <td className="px-5 py-3.5 text-xs text-stone-500 whitespace-nowrap">
                      {tx.reference ? (
                        <span className="font-mono">{tx.reference}</span>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-stone-500 text-xs">
                    No expense records match the active filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

// ==========================================
// 4. CASH FLOW TAB (PHASE 9)
// ==========================================
export function CashFlowTab({ projectId }: { projectId: string }) {
  const [preset, setPreset] = useState<DateRangePreset | "ALL_TIME">("THIS_MONTH");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [data, setData] = useState<CashFlowResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadCashFlow = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (preset) params.set("preset", preset);
    if (preset === "CUSTOM") {
      if (customStart) params.set("startDate", customStart);
      if (customEnd) params.set("endDate", customEnd);
    }

    api<CashFlowResponse>(`/projects/${projectId}/cash-flow?${params.toString()}`)
      .then((res) => {
        setData(res);
        setError("");
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load cash flow");
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadCashFlow();
  }, [projectId, preset, customStart, customEnd]);

  if (loading && !data) {
    return (
      <Card className="p-12 text-center text-stone-500">
        <RefreshCw size={20} className="animate-spin mx-auto mb-2 text-stone-400" />
        Calculating cash positions…
      </Card>
    );
  }

  const s = data?.summary;
  const isNetPositive = (s?.netCashMovementPaise ?? 0) >= 0;

  // Find max value in timeline for scaling the chart
  const maxChartVal = Math.max(
    ...(data?.chartTimeline || []).map((t) => Math.max(t.inflowPaise, t.outflowPaise)),
    1,
  );

  return (
    <div className="space-y-6">
      {/* Date Filter Bar */}
      <ProjectDateFilterBar
        preset={preset}
        onPresetChange={setPreset}
        customStart={customStart}
        customEnd={customEnd}
        onCustomStartChange={setCustomStart}
        onCustomEndChange={setCustomEnd}
      />

      {error && <ErrorNotice message={error} />}

      {/* PHASE 9: CASH POSITION SUMMARY CARDS */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        {/* 1. Opening Cash Position */}
        <Card className="p-4 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Opening Position
          </span>
          <p className="mt-1 text-2xl font-bold text-stone-900">
            {formatCurrencyInr(s?.openingCashPositionPaise ?? 0)}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">
            Prior net movement
          </p>
        </Card>

        {/* 2. Cash Received During Period */}
        <Card className="p-4 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
            Period Receipts (In)
          </span>
          <p className="mt-1 text-2xl font-bold text-emerald-900">
            +{formatCurrencyInr(s?.periodReceivedPaise ?? 0)}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">Confirmed collections</p>
        </Card>

        {/* 3. Cash Spent During Period */}
        <Card className="p-4 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-600">
            Period Spent (Out)
          </span>
          <p className="mt-1 text-2xl font-bold text-stone-900">
            −{formatCurrencyInr(s?.periodSpentPaise ?? 0)}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">Paid site expenses</p>
        </Card>

        {/* 4. Net Cash Movement */}
        <Card className="p-4 border-stone-200">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Net Movement
          </span>
          <p
            className={cn(
              "mt-1 text-2xl font-bold",
              isNetPositive ? "text-emerald-800" : "text-red-700",
            )}
          >
            {isNetPositive ? "+" : ""}
            {formatCurrencyInr(s?.netCashMovementPaise ?? 0)}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">Period Receipts − Spent</p>
        </Card>

        {/* 5. Closing Cash Position */}
        <Card className="p-4 border-stone-200 col-span-2 sm:col-span-1">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Closing Position
          </span>
          <p className="mt-1 text-2xl font-bold text-stone-900">
            {formatCurrencyInr(s?.closingCashPositionPaise ?? 0)}
          </p>
          <p className="mt-0.5 text-xs text-stone-500">Opening + Net movement</p>
        </Card>
      </div>

      {/* PHASE 9: VISUAL CASH FLOW CHART (Inflow vs Outflow) */}
      <Card className="p-5 border-stone-200">
        <div className="flex items-center justify-between border-b border-stone-100 pb-3 mb-4">
          <div>
            <h3 className="font-semibold text-stone-900">Monthly / Timeline Cash Movement</h3>
            <p className="text-xs text-stone-500">
              Visual comparison of cash inflows (receipts) versus cash outflows (expenses)
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs">
            <span className="flex items-center gap-1.5 font-medium text-emerald-800">
              <span className="inline-block h-3 w-3 rounded-xs bg-emerald-600" />
              Cash Inflow
            </span>
            <span className="flex items-center gap-1.5 font-medium text-stone-700">
              <span className="inline-block h-3 w-3 rounded-xs bg-stone-700" />
              Cash Outflow
            </span>
          </div>
        </div>

        {data?.chartTimeline && data.chartTimeline.length > 0 ? (
          <div className="space-y-3 pt-2">
            {data.chartTimeline.map((item) => {
              const inWidth = Math.max(3, Math.round((item.inflowPaise / maxChartVal) * 100));
              const outWidth = Math.max(3, Math.round((item.outflowPaise / maxChartVal) * 100));

              return (
                <div key={item.date} className="flex flex-col gap-1 py-1 text-xs">
                  <div className="flex items-center justify-between text-stone-600 font-medium">
                    <span className="font-mono text-stone-800">{item.date}</span>
                    <div className="flex items-center gap-3">
                      <span className="text-emerald-800 font-semibold">
                        +{formatCurrencyInr(item.inflowPaise)}
                      </span>
                      <span className="text-stone-700 font-semibold">
                        −{formatCurrencyInr(item.outflowPaise)}
                      </span>
                      <span
                        className={cn(
                          "font-bold w-24 text-right",
                          item.netMovementPaise >= 0 ? "text-emerald-800" : "text-red-700",
                        )}
                      >
                        Net: {formatCurrencyInr(item.netMovementPaise)}
                      </span>
                    </div>
                  </div>

                  {/* Dual Bar Display */}
                  <div className="grid grid-cols-2 gap-2 h-4 w-full bg-stone-50 rounded p-0.5">
                    {/* Inflow bar */}
                    <div className="flex justify-end">
                      {item.inflowPaise > 0 ? (
                        <div
                          className="h-full rounded-xs bg-emerald-600 transition-all duration-300"
                          style={{ width: `${inWidth}%` }}
                        />
                      ) : (
                        <div className="h-full w-1 rounded-xs bg-stone-200" />
                      )}
                    </div>
                    {/* Outflow bar */}
                    <div className="flex justify-start">
                      {item.outflowPaise > 0 ? (
                        <div
                          className="h-full rounded-xs bg-stone-700 transition-all duration-300"
                          style={{ width: `${outWidth}%` }}
                        />
                      ) : (
                        <div className="h-full w-1 rounded-xs bg-stone-200" />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="py-8 text-center text-xs text-stone-500">
            No cash movements recorded during this period.
          </div>
        )}
      </Card>

      {/* PHASE 9: CASH FLOW RUNNING BALANCE TABLE */}
      <Card className="overflow-hidden border-stone-200">
        <div className="border-b border-stone-200 px-5 py-3.5 bg-stone-50/50 flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-stone-900">Chronological Cash Movement Ledger</h3>
            <p className="text-xs text-stone-500">
              Complete transaction log with running cash position reconciliation
            </p>
          </div>
          <span className="text-xs text-stone-500">
            Opening: {formatCurrencyInr(s?.openingCashPositionPaise ?? 0)}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm min-w-[700px]">
            <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-600">
              <tr>
                <th className="px-5 py-3">Date</th>
                <th className="px-5 py-3">Description</th>
                <th className="px-5 py-3 text-right">Money In</th>
                <th className="px-5 py-3 text-right">Money Out</th>
                <th className="px-5 py-3 text-right">Running Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {/* Row 0: Opening Balance */}
              <tr className="bg-stone-50/70 font-medium text-stone-700">
                <td className="px-5 py-3 text-xs italic">Period Start</td>
                <td className="px-5 py-3 text-xs italic">Opening Cash Balance</td>
                <td className="px-5 py-3 text-right text-xs">—</td>
                <td className="px-5 py-3 text-right text-xs">—</td>
                <td className="px-5 py-3 text-right font-bold text-stone-900">
                  {formatCurrencyInr(s?.openingCashPositionPaise ?? 0)}
                </td>
              </tr>

              {/* Transaction Rows */}
              {data?.entries && data.entries.length > 0 ? (
                data.entries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-stone-50/60 transition-colors">
                    <td className="px-5 py-3.5 whitespace-nowrap text-stone-700 font-medium">
                      {entry.date}
                    </td>
                    <td className="px-5 py-3.5 text-xs text-stone-800 max-w-md truncate" title={entry.description}>
                      {entry.description}
                    </td>
                    <td className="px-5 py-3.5 text-right font-semibold text-emerald-800 whitespace-nowrap">
                      {entry.moneyInPaise > 0 ? `+${formatCurrencyInr(entry.moneyInPaise)}` : "—"}
                    </td>
                    <td className="px-5 py-3.5 text-right font-semibold text-stone-800 whitespace-nowrap">
                      {entry.moneyOutPaise > 0 ? `−${formatCurrencyInr(entry.moneyOutPaise)}` : "—"}
                    </td>
                    <td
                      className={cn(
                        "px-5 py-3.5 text-right font-bold whitespace-nowrap",
                        entry.runningBalancePaise >= 0 ? "text-stone-900" : "text-red-700",
                      )}
                    >
                      {formatCurrencyInr(entry.runningBalancePaise)}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-stone-500 text-xs">
                    No cash transactions occurred in this period.
                  </td>
                </tr>
              )}

              {/* Final Row: Closing Balance */}
              <tr className="bg-stone-100/60 font-semibold text-stone-900 border-t border-stone-200">
                <td className="px-5 py-3 text-xs italic">Period Close</td>
                <td className="px-5 py-3 text-xs italic">Closing Cash Balance</td>
                <td className="px-5 py-3 text-right text-emerald-800">
                  +{formatCurrencyInr(s?.periodReceivedPaise ?? 0)}
                </td>
                <td className="px-5 py-3 text-right text-stone-800">
                  −{formatCurrencyInr(s?.periodSpentPaise ?? 0)}
                </td>
                <td className="px-5 py-3 text-right font-bold text-stone-950">
                  {formatCurrencyInr(s?.closingCashPositionPaise ?? 0)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
