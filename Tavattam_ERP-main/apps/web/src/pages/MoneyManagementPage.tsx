import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  FileText,
  Filter,
  RefreshCw,
  Search,
  User,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  formatCurrencyInr,
  type MoneyManagementSummary,
  type MoneyManagementProjectItem,
} from "@tavattam/shared";
import { Badge, Button, Card, EmptyState, ErrorNotice } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../auth";

export function MoneyManagementPage() {
  const navigate = useNavigate();
  const { user } = useAuth();

  const [summary, setSummary] = useState<MoneyManagementSummary | null>(null);
  const [projects, setProjects] = useState<MoneyManagementProjectItem[]>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 12, // 12 cards for clean 3-column desktop and 2-column tablet layout
    totalItems: 0,
    totalPages: 1,
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");

  const loadSummary = async () => {
    try {
      const data = await api<MoneyManagementSummary>("/money-management/summary");
      setSummary(data);
    } catch (err: any) {
      console.error("Failed to load money management summary:", err);
    }
  };

  const loadProjects = async (page = pagination.page) => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (searchQuery.trim()) params.append("q", searchQuery.trim());
      if (statusFilter !== "ALL") params.append("status", statusFilter);
      params.append("page", String(page));
      params.append("pageSize", String(pagination.pageSize));

      const res = await api<{
        items: MoneyManagementProjectItem[];
        pagination: { page: number; pageSize: number; totalItems: number; totalPages: number };
      }>(`/money-management/projects?${params.toString()}`);

      setProjects(res.items);
      setPagination(res.pagination);
    } catch (err: any) {
      setError(err.message || "Failed to load project payment allocations");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadSummary();
  }, []);

  useEffect(() => {
    void loadProjects(1);
  }, [searchQuery, statusFilter]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await Promise.all([loadSummary(), loadProjects(pagination.page)]);
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">Money Management</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            onClick={handleRefresh}
            disabled={refreshing || loading}
            className="flex items-center gap-2 text-xs"
          >
            <RefreshCw size={14} className={refreshing ? "animate-spin text-[#345CF4]" : "text-[#69768B]"} />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {/* 5 Summary KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {/* Total Contract Value */}
        <Card className="flex flex-col justify-between p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#69768B]">Total Contract Value</span>
            <div className="rounded-xl bg-[#345CF4]/10 p-2 text-[#345CF4] border border-[#345CF4]/20">
              <FileText size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-extrabold text-[#17243B]">
              {summary ? formatCurrencyInr(summary.totalContractValuePaise) : "—"}
            </div>
            <p className="mt-1 text-xs text-[#69768B]">
              {summary ? `${summary.totalProjectCount} Projects (${summary.activeProjectCount} Active)` : "Loading..."}
            </p>
          </div>
        </Card>

        {/* Confirmed Receipts */}
        <Card className="flex flex-col justify-between p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#16A085]">Confirmed Receipts</span>
            <div className="rounded-xl bg-[#16A085]/10 p-2 text-[#16A085] border border-[#16A085]/20">
              <CheckCircle2 size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-extrabold text-[#16A085]">
              {summary ? formatCurrencyInr(summary.totalReceivedPaise) : "—"}
            </div>
            <p className="mt-1 text-xs text-[#69768B]">
              {summary && summary.totalContractValuePaise > 0
                ? `${((summary.totalReceivedPaise / summary.totalContractValuePaise) * 100).toFixed(1)}% of contract sum`
                : "Confirmed client receipts"}
            </p>
          </div>
        </Card>

        {/* Outstanding Receivable */}
        <Card className="flex flex-col justify-between p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#b87612]">Outstanding Receivable</span>
            <div className="rounded-xl bg-[#E6A23C]/10 p-2 text-[#E6A23C] border border-[#E6A23C]/20">
              <Clock size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-extrabold text-[#b87612]">
              {summary ? formatCurrencyInr(summary.totalOutstandingPaise) : "—"}
            </div>
            <p className="mt-1 text-xs text-[#69768B]">Pending contractual payments</p>
          </div>
        </Card>

        {/* Allocated to Employees */}
        <Card className="flex flex-col justify-between p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#345CF4]">Allocated to Employees</span>
            <div className="rounded-xl bg-[#345CF4]/10 p-2 text-[#345CF4] border border-[#345CF4]/20">
              <Users size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-extrabold text-[#17243B]">
              {summary ? formatCurrencyInr(summary.totalAllocatedToEmployeesPaise) : "—"}
            </div>
            <p className="mt-1 text-xs text-[#69768B]">
              {summary
                ? `Custody: ${formatCurrencyInr(summary.totalEmployeeCustodyBalancePaise)}`
                : "Transferred to employees"}
            </p>
          </div>
        </Card>

        {user?.role === "OWNER" && <Card className="flex flex-col justify-between p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#101C32]">{summary?.usesCommonCompanyWallet ? "Company Wallet" : "Unallocated Funds"}</span>
            <div className="rounded-xl bg-[#101C32]/8 p-2 text-[#101C32] border border-[#101C32]/15">
              <Wallet size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-extrabold text-[#17243B]">
              {summary ? formatCurrencyInr(summary.totalUnallocatedFundsPaise) : "—"}
            </div>
            <p className="mt-1 text-xs text-[#69768B]">{summary?.usesCommonCompanyWallet ? "Available for company allocations" : "Available in company accounts"}</p>
          </div>
        </Card>}
      </div>

      {/* Filter and Search Bar */}
      <Card className="p-4 bg-white border border-stone-200 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" size={16} />
            <input
              type="text"
              placeholder="Search by project name or client..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-md border border-stone-300 py-2 pl-9 pr-4 text-sm placeholder-stone-400 focus:border-stone-900 focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Filter size={15} className="text-stone-500" />
              <span className="text-xs font-medium text-stone-700">Payment Status:</span>
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-md border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-800 shadow-xs focus:border-stone-900 focus:outline-none focus:ring-1 focus:ring-stone-900"
            >
              <option value="ALL">All Payment Statuses</option>
              <option value="PAID">Paid</option>
              <option value="PARTIALLY_PAID">Partially Paid</option>
              <option value="UNPAID">Unpaid</option>
              <option value="OVERPAID">Overpaid</option>
            </select>
          </div>
        </div>
      </Card>

      {/* Error Notice */}
      {error && <ErrorNotice message={error} />}

      {/* Project Cards Grid */}
      {loading && projects.length === 0 ? (
        <div className="py-24 text-center text-stone-500">
          <RefreshCw className="mx-auto h-8 w-8 animate-spin text-stone-400" />
          <p className="mt-3 text-sm font-medium">Loading project money allocations...</p>
        </div>
      ) : projects.length === 0 ? (
        <Card className="p-8">
          <EmptyState title="No project records found" />
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {projects.map((project) => {
            const progressPct =
              project.agreedValuePaise > 0
                ? Math.min(100, Math.round((project.totalReceivedPaise / project.agreedValuePaise) * 100))
                : 0;

            const progressBarColor =
              project.paymentStatus === "OVERPAID"
                ? "bg-purple-600"
                : project.paymentStatus === "PAID"
                  ? "bg-emerald-600"
                  : project.paymentStatus === "PARTIALLY_PAID"
                    ? "bg-sky-600"
                    : "bg-amber-500";

            return (
              <div
                key={project.projectId}
                role="button"
                tabIndex={0}
                onClick={() => navigate(`/money-management/projects/${project.projectId}`)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    navigate(`/money-management/projects/${project.projectId}`);
                  }
                }}
                className="group relative flex flex-col justify-between rounded-xl border border-stone-200 bg-white p-5 shadow-xs transition-all duration-150 hover:border-stone-400 hover:shadow-md cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-900"
              >
                <div>
                  {/* Top Row: Project Name and Status Badge */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="font-semibold text-base text-stone-900 group-hover:text-stone-700 transition-colors line-clamp-1">
                        {project.projectName}
                      </h3>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-stone-500">
                        <span className="capitalize">{project.projectStatus.toLowerCase().replace(/_/g, " ")}</span>
                      </div>
                    </div>
                    <Badge value={project.paymentStatus} className="shrink-0" />
                  </div>

                  {/* Client Info */}
                  <div className="mt-3 flex items-center gap-1.5 text-xs text-stone-600">
                    <User size={13} className="text-stone-400 shrink-0" />
                    <span className="truncate font-medium">{project.clientName}</span>
                  </div>

                  {/* Financial Values Grid */}
                  <div className="mt-4 grid grid-cols-3 gap-2 border-t border-b border-stone-100 py-3 text-xs">
                    <div>
                      <span className="text-[11px] uppercase tracking-wider text-stone-400 font-semibold block">
                        Contract
                      </span>
                      <span className="mt-0.5 font-bold text-stone-900 block truncate">
                        {formatCurrencyInr(project.agreedValuePaise)}
                      </span>
                    </div>

                    <div>
                      <span className="text-[11px] uppercase tracking-wider text-emerald-700 font-semibold block">
                        Received
                      </span>
                      <span className="mt-0.5 font-bold text-emerald-800 block truncate">
                        {formatCurrencyInr(project.totalReceivedPaise)}
                      </span>
                    </div>

                    <div>
                      <span className="text-[11px] uppercase tracking-wider text-amber-700 font-semibold block">
                        Outstanding
                      </span>
                      {project.isOverpaid ? (
                        <span className="mt-0.5 font-bold text-purple-700 block truncate" title={`Overpaid by ${formatCurrencyInr(project.overpaymentPaise)}`}>
                          ₹0 (+{formatCurrencyInr(project.overpaymentPaise)})
                        </span>
                      ) : (
                        <span className="mt-0.5 font-bold text-amber-900 block truncate">
                          {formatCurrencyInr(project.outstandingReceivablePaise)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Payment Progress Bar */}
                  <div className="mt-3.5">
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-stone-500 text-[11px]">Payment Progress</span>
                      <span className="font-semibold text-stone-900 text-[11px]">{progressPct}%</span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-stone-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${progressBarColor}`}
                        style={{ width: `${Math.max(3, progressPct)}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Card Footer: Quick Details & Navigation Prompt */}
                <div className="mt-4 pt-3 border-t border-stone-100 flex items-center justify-between text-xs text-stone-500">
                  <div className="truncate">
                    {project.employeeFundsAllocatedPaise > 0 ? (
                      <span className="text-sky-700 font-medium">
                        Allocated: {formatCurrencyInr(project.employeeFundsAllocatedPaise)}
                      </span>
                    ) : user?.role === "OWNER" ? (
                      <span>{summary?.usesCommonCompanyWallet ? "Legacy project account" : "Unallocated"} {formatCurrencyInr(project.availableUnallocatedPaise)}</span>
                    ) : null}
                  </div>
                  <span className="inline-flex items-center gap-1 font-semibold text-stone-800 group-hover:text-stone-900 transition-colors shrink-0">
                    <span>Details</span>
                    <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination Footer */}
      {pagination.totalPages > 1 && (
        <Card className="flex items-center justify-between border-t border-stone-200 bg-white px-4 py-3 sm:px-6">
          <div className="text-xs text-stone-500">
            Showing <span className="font-medium">{(pagination.page - 1) * pagination.pageSize + 1}</span> to{" "}
            <span className="font-medium">
              {Math.min(pagination.page * pagination.pageSize, pagination.totalItems)}
            </span>{" "}
            of <span className="font-medium">{pagination.totalItems}</span> projects
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              disabled={pagination.page <= 1 || loading}
              onClick={() => loadProjects(pagination.page - 1)}
              className="h-8 px-3 text-xs"
            >
              Previous
            </Button>
            <span className="text-xs font-medium text-stone-700">
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <Button
              variant="secondary"
              disabled={pagination.page >= pagination.totalPages || loading}
              onClick={() => loadProjects(pagination.page + 1)}
              className="h-8 px-3 text-xs"
            >
              Next
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
