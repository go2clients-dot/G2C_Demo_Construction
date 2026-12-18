import {
  AlertCircle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  BarChart3,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  HardHat,
  IndianRupee,
  Layers,
  MoreHorizontal,
  Receipt,
  ReceiptIndianRupee,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Store,
  Truck,
  UserCheck,
  Users,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  calculateDateRange,
  formatCurrencyInr,
  getCategoryDisplayName,
  type DateRangePreset,
} from "@tavattam/shared";
import { useAuth } from "../auth";
import { Badge, Button, Card, Dropdown, EmptyState, ErrorNotice, Input } from "../components/ui";
import { api } from "../lib/api";
import { exportToExcel, exportToPdf, type ExportColumn } from "../lib/export";
import { cn } from "../lib/utils";

export type ReportCategory =
  | "project-approvals"
  | "transactions"
  | "expenses"
  | "labour"
  | "employees"
  | "projects"
  | "financial"
  | "vendors";

interface CategoryMeta {
  id: ReportCategory;
  name: string;
  shortName: string;
  description: string;
  icon: any;
}

const REPORT_CATEGORIES: CategoryMeta[] = [
  {
    id: "project-approvals",
    name: "Project Approval Report",
    shortName: "Approvals",
    description: "Admin & Client approvals, stage milestones, status, submission dates, and reviewer remarks.",
    icon: ClipboardCheck,
  },
  {
    id: "transactions",
    name: "Transaction Report",
    shortName: "Transactions",
    description: "Real-time unified cash ledger: income receipts, outgoing payments, and account transfers.",
    icon: ArrowLeftRight,
  },
  {
    id: "expenses",
    name: "Expense Report",
    shortName: "Expenses",
    description: "Project expenditures, company-level overheads, categorical breakdown, and payment status.",
    icon: ReceiptIndianRupee,
  },
  {
    id: "labour",
    name: "Labour Report",
    shortName: "Labour",
    description: "Workforce attendance, daily wages, overtime, payments made, and accrued liabilities.",
    icon: HardHat,
  },
  {
    id: "employees",
    name: "Employee Report",
    shortName: "Employees",
    description: "Staff attendance rates, working hours, payroll summaries, and disbursement statuses.",
    icon: Users,
  },
  {
    id: "projects",
    name: "Project Report",
    shortName: "Projects",
    description: "Construction stage progress, milestone completion rates, agreed budgets, and cost metrics.",
    icon: FolderKanban,
  },
  {
    id: "financial",
    name: "Financial Report",
    shortName: "Financials",
    description: "Authorized financial summaries, cash flow positions, liabilities, and executive overview.",
    icon: BarChart3,
  },
  {
    id: "vendors",
    name: "Vendor Report",
    shortName: "Vendors",
    description: "Trade contractors, supplier bills, payment settlements, and outstanding balances.",
    icon: Store,
  },
];

interface ProjectOption {
  id: string;
  projectCode: string;
  name: string;
}

export function ReportsPage() {
  const { user, hasPlanFeature } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const activeCategory = (searchParams.get("tab") as ReportCategory) || "project-approvals";

  const [preset, setPreset] = useState<DateRangePreset>(() => {
    return (searchParams.get("preset") as DateRangePreset) || "THIS_MONTH";
  });
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [typeFilter, setTypeFilter] = useState<string>("ALL");
  const [searchTerm, setSearchTerm] = useState("");
  const [currentPage, setCurrentPage] = useState(1);

  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reportData, setReportData] = useState<any>(null);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [mobileDetail, setMobileDetail] = useState<Record<string, unknown> | null>(null);

  // Load project list for dropdown
  useEffect(() => {
    api<{ projects: ProjectOption[] }>("/reports/project-expense-report/projects")
      .then((res) => {
        setProjects(res.projects || []);
      })
      .catch(() => {
        // Fallback or ignore if user has restricted access
      });
  }, []);

  const setCategory = (cat: ReportCategory) => {
    setCurrentPage(1);
    setStatusFilter("ALL");
    setTypeFilter("ALL");
    setSearchTerm("");
    setSearchParams({ tab: cat });
  };

  const calculatedRange = calculateDateRange(
    preset,
    customStart || undefined,
    customEnd || undefined,
  );

  const fetchReport = async () => {
    setLoading(true);
    setError("");

    try {
      const qParams = new URLSearchParams();
      qParams.set("preset", preset);
      if (preset === "CUSTOM") {
        if (customStart) qParams.set("startDate", customStart);
        if (customEnd) qParams.set("endDate", customEnd);
      }
      if (selectedProjectId) qParams.set("projectId", selectedProjectId);
      qParams.set("page", String(currentPage));
      qParams.set("pageSize", "50");

      if (statusFilter && statusFilter !== "ALL") {
        qParams.set("status", statusFilter);
      }
      if (typeFilter && typeFilter !== "ALL") {
        qParams.set("type", typeFilter);
      }

      let endpoint = "";
      switch (activeCategory) {
        case "project-approvals":
          endpoint = `/reports/project-approvals?${qParams.toString()}`;
          break;
        case "transactions":
          endpoint = `/reports/transactions?${qParams.toString()}`;
          break;
        case "expenses":
          endpoint = `/reports/expenses?${qParams.toString()}`;
          break;
        case "labour":
          endpoint = `/reports/labour?${qParams.toString()}`;
          break;
        case "employees":
          endpoint = `/reports/employee-summary?${qParams.toString()}`;
          break;
        case "projects":
          endpoint = `/reports/project-progress?${qParams.toString()}`;
          break;
        case "financial":
          endpoint = `/reports/summary?${qParams.toString()}`;
          break;
        case "vendors":
          endpoint = `/reports/vendors?${qParams.toString()}`;
          break;
      }

      const result = await api<any>(endpoint);
      setReportData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load report data");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchReport();
  }, [activeCategory, preset, customStart, customEnd, selectedProjectId, statusFilter, typeFilter, currentPage]);

  // Safe Excel Export
  const handleExportExcel = () => {
    if (!reportData) return;
    const meta = REPORT_CATEGORIES.find((c) => c.id === activeCategory);
    const dateText = `${calculatedRange.startDate} to ${calculatedRange.endDate}`;
    const filename = `G2C-Construction_${activeCategory}_${new Date().toISOString().split("T")[0]}`;

    const { columns, rows, summaryRows } = getExportDefinition(activeCategory, reportData);
    void exportToExcel({
      reportTitle: meta?.name || "ERP Report",
      dateRangeText: dateText,
      projectName: selectedProjectId ? projects.find((p) => p.id === selectedProjectId)?.name : undefined,
      summaryRows,
      columns,
      data: rows,
      filename,
    }).catch(() => setError("Could not export this report. Try again."));
  };

  // Safe PDF Export
  const handleExportPdf = () => {
    if (!reportData) return;
    const meta = REPORT_CATEGORIES.find((c) => c.id === activeCategory);
    const dateText = `${calculatedRange.startDate} to ${calculatedRange.endDate}`;
    const filename = `G2C-Construction_${activeCategory}_${new Date().toISOString().split("T")[0]}`;

    const { columns, rows, summaryRows } = getExportDefinition(activeCategory, reportData);
    void exportToPdf({
      reportTitle: meta?.name || "ERP Report",
      dateRangeText: dateText,
      projectName: selectedProjectId ? projects.find((p) => p.id === selectedProjectId)?.name : undefined,
      summaryRows,
      columns,
      data: rows,
      filename,
    }).catch(() => setError("Could not export this report. Try again."));
  };

  const activeMeta = REPORT_CATEGORIES.find((category) => category.id === activeCategory) ?? REPORT_CATEGORIES[0]!;
  const ActiveIcon = activeMeta.icon;

  return (
    <div className="space-y-2 lg:space-y-6">
      {user?.permissions.includes("payroll.view") && hasPlanFeature("payroll_management") && (
        <Link className="hidden items-center gap-2 rounded-md border border-stone-200 px-3 py-2 text-sm font-medium lg:inline-flex"
          to="/payroll/records?tab=reports"><ReceiptIndianRupee size={16} /> Payroll reports</Link>
      )}
      {/* Mobile header */}
      <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#345CF4]/15 bg-[#345CF4]/[0.06] p-2 lg:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#E0EFFF] text-[#345CF4]"><BarChart3 size={16} /></span>
          <div className="min-w-0"><h1 className="text-lg font-bold tracking-tight text-[#17243B]">Reports Center</h1><p className="truncate text-[10px] leading-3 text-[#69768B]">Review operational and financial reports</p></div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {user?.permissions.includes("payroll.view") && hasPlanFeature("payroll_management") && <Link to="/payroll/records?tab=reports" aria-label="Payroll reports" title="Payroll reports" className="grid h-8 w-8 place-items-center rounded-lg border border-[#345CF4]/20 bg-white text-[#345CF4]"><ReceiptIndianRupee size={14} /></Link>}
          <Button variant="secondary" onClick={() => void fetchReport()} disabled={loading} className="h-8 w-8 p-0" title="Refresh Report" aria-label="Refresh Report"><RefreshCw size={14} className={cn(loading && "animate-spin")} /></Button>
        </div>
      </div>

      {/* Desktop header */}
      <div className="hidden flex-col gap-2 sm:flex-row sm:items-center sm:justify-between lg:flex">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-900">Reports Center</h1>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            onClick={handleExportExcel}
            disabled={loading || !reportData}
            className="h-9 gap-1.5 text-xs font-medium"
          >
            <FileSpreadsheet size={15} className="text-emerald-600" />
            Export Excel
          </Button>
          <Button
            variant="secondary"
            onClick={handleExportPdf}
            disabled={loading || !reportData}
            className="h-9 gap-1.5 text-xs font-medium"
          >
            <Download size={15} className="text-rose-600" />
            Export PDF
          </Button>
          <Button
            variant="secondary"
            onClick={() => void fetchReport()}
            disabled={loading}
            className="h-9 w-9 p-0"
            title="Refresh Report"
          >
            <RefreshCw size={15} className={cn(loading && "animate-spin text-amber-600")} />
          </Button>
        </div>
      </div>

      {/* Mobile report navigation */}
      <div className="lg:hidden">
        <div className="grid grid-cols-5 gap-0.5 rounded-xl border border-[#345CF4]/15 bg-white p-0.5" role="tablist" aria-label="Report categories">
          {REPORT_CATEGORIES.slice(0, 4).map((cat) => { const Icon = cat.icon; const isActive = activeCategory === cat.id; return <button key={cat.id} type="button" role="tab" aria-selected={isActive} onClick={() => { setMobileMoreOpen(false); setCategory(cat.id); }} className={cn("flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg border-b-2 px-0.5 py-1.5 text-[8px] font-semibold leading-3", isActive ? "border-[#345CF4] bg-[#345CF4]/[0.08] text-[#345CF4]" : "border-transparent text-slate-500 hover:bg-slate-50")}><Icon size={13} /><span className="truncate">{cat.shortName}</span></button>; })}
          <button type="button" onClick={() => setMobileMoreOpen((open) => !open)} aria-expanded={mobileMoreOpen} className={cn("flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg border-b-2 px-0.5 py-1.5 text-[8px] font-semibold leading-3", mobileMoreOpen || REPORT_CATEGORIES.slice(4).some((cat) => cat.id === activeCategory) ? "border-[#345CF4] bg-[#345CF4]/[0.08] text-[#345CF4]" : "border-transparent text-slate-500")}><MoreHorizontal size={13} /><span>More</span></button>
        </div>
        {mobileMoreOpen && <div className="mt-1 grid grid-cols-4 gap-1 rounded-xl border border-[#345CF4]/15 bg-white p-1">{REPORT_CATEGORIES.slice(4).map((cat) => { const Icon = cat.icon; return <button key={cat.id} type="button" onClick={() => { setMobileMoreOpen(false); setCategory(cat.id); }} className={cn("flex min-w-0 items-center justify-center gap-1 rounded-lg px-1 py-2 text-[10px] font-semibold", activeCategory === cat.id ? "bg-[#345CF4]/[0.08] text-[#345CF4]" : "text-slate-600 hover:bg-slate-50")}><Icon size={13} /><span className="truncate">{cat.shortName}</span></button>; })}</div>}
      </div>

      {/* Desktop report category navigation */}
      <div className="hidden border-b border-stone-200 lg:block">
        <div className="flex gap-1 overflow-x-auto pb-px scrollbar-thin">
          {REPORT_CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const isActive = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                onClick={() => setCategory(cat.id)}
                className={cn(
                  "flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-medium transition-all sm:text-sm",
                  isActive
                    ? "border-amber-600 text-amber-700 font-semibold bg-amber-50/50 rounded-t-md"
                    : "border-transparent text-stone-600 hover:border-stone-300 hover:text-stone-900",
                )}
              >
                <Icon size={16} className={isActive ? "text-amber-600" : "text-stone-400"} />
                <span>{cat.shortName}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Desktop global filter bar */}
      <Card className="hidden border-stone-200 bg-stone-50/70 p-4 lg:block">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {/* Preset Selector */}
          <div>
            <label className="block text-[11px] font-semibold text-stone-600 uppercase tracking-wider mb-1">
              Date Period
            </label>
            <Dropdown value={preset} onChange={(value) => setPreset(value as DateRangePreset)} ariaLabel="Date period" options={[{ value: "TODAY", label: "Today" }, { value: "THIS_WEEK", label: "This Week" }, { value: "THIS_MONTH", label: "This Month" }, { value: "LAST_MONTH", label: "Last Month" }, { value: "THIS_QUARTER", label: "This Quarter" }, { value: "THIS_YEAR", label: "This Financial Year" }, { value: "ALL_TIME", label: "All Time" }, { value: "CUSTOM", label: "Custom Date Range" }]} />
          </div>

          {/* Custom Date Pickers if CUSTOM */}
          {preset === "CUSTOM" && (
            <>
              <div>
                <label className="block text-[11px] font-semibold text-stone-600 uppercase tracking-wider mb-1">
                  Start Date
                </label>
                <Input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-stone-600 uppercase tracking-wider mb-1">
                  End Date
                </label>
                <Input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
            </>
          )}

          {/* Project Selector (for relevant reports) */}
          {activeCategory !== "employees" && (
            <div>
              <label className="block text-[11px] font-semibold text-stone-600 uppercase tracking-wider mb-1">
                Project Scope
              </label>
              <Dropdown value={selectedProjectId} onChange={setSelectedProjectId} ariaLabel="Project scope" options={[{ value: "", label: "All Projects (Company-wide)" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]} />
            </div>
          )}

          {/* Status or Type Filters per Category */}
          {activeCategory === "project-approvals" && (
            <div>
              <label className="block text-[11px] font-semibold text-stone-600 uppercase tracking-wider mb-1">
                Approval Status
              </label>
              <Dropdown value={statusFilter} onChange={setStatusFilter} ariaLabel="Approval status" options={[{ value: "ALL", label: "All Statuses" }, { value: "PENDING", label: "Awaiting Review" }, { value: "APPROVED", label: "Approved" }, { value: "RETURNED", label: "Returned / Rejected" }]} />
            </div>
          )}

          {activeCategory === "transactions" && (
            <div>
              <label className="block text-[11px] font-semibold text-stone-600 uppercase tracking-wider mb-1">
                Transaction Type
              </label>
              <Dropdown value={typeFilter} onChange={setTypeFilter} ariaLabel="Transaction type" options={[{ value: "ALL", label: "All Movements" }, { value: "INCOME", label: "Income (Client Receipts)" }, { value: "OUTGOING", label: "Outgoing (Expenses & Payments)" }, { value: "TRANSFER", label: "Internal Fund Transfers" }]} />
            </div>
          )}

          {activeCategory === "projects" && (
            <div>
              <label className="block text-[11px] font-semibold text-stone-600 uppercase tracking-wider mb-1">
                Project Lifecycle
              </label>
              <Dropdown value={statusFilter} onChange={setStatusFilter} ariaLabel="Project lifecycle" options={[{ value: "ALL", label: "All Statuses" }, { value: "ACTIVE", label: "Active Construction" }, { value: "IN_PROGRESS", label: "In Progress" }, { value: "COMPLETED", label: "Completed" }, { value: "AWAITING_CLIENT_APPROVAL", label: "Awaiting Client Approval" }]} />
            </div>
          )}

          {/* Quick Search Input */}
          <div>
            <label className="block text-[11px] font-semibold text-stone-600 uppercase tracking-wider mb-1">
              Search Records
            </label>
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-2 text-stone-400" />
              <Input
                placeholder="Search..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="h-8 pl-8 text-xs"
              />
            </div>
          </div>
        </div>

        <div className="mt-2.5 flex items-center justify-between text-[11px] text-stone-500 border-t border-stone-200/60 pt-2">
          <div className="flex items-center gap-1.5">
            <Calendar size={13} className="text-stone-400" />
            <span>Active Range: <strong>{calculatedRange.startDate}</strong> to <strong>{calculatedRange.endDate}</strong></span>
          </div>
          {selectedProjectId && (
            <span>Scoped to: <strong>{projects.find((p) => p.id === selectedProjectId)?.name}</strong></span>
          )}
        </div>
      </Card>

      {/* Mobile filters */}
      <Card className="border-[#345CF4]/15 bg-[#345CF4]/[0.04] p-2 shadow-none lg:hidden">
        <div className="relative"><Search size={13} className="absolute left-2.5 top-2.5 text-slate-400" /><Input placeholder="Search records..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="h-8 w-full pl-8 text-xs" /></div>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          <Dropdown value={preset} onChange={(value) => setPreset(value as DateRangePreset)} ariaLabel="Date period" options={[{ value: "TODAY", label: "Today" }, { value: "THIS_WEEK", label: "This Week" }, { value: "THIS_MONTH", label: "This Month" }, { value: "LAST_MONTH", label: "Last Month" }, { value: "THIS_QUARTER", label: "This Quarter" }, { value: "THIS_YEAR", label: "This Financial Year" }, { value: "ALL_TIME", label: "All Time" }, { value: "CUSTOM", label: "Custom Date Range" }]} />
          {activeCategory !== "employees" ? <Dropdown value={selectedProjectId} onChange={setSelectedProjectId} ariaLabel="Project scope" options={[{ value: "", label: "All Projects" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]} /> : <span />}
        </div>
        {(activeCategory === "project-approvals" || activeCategory === "projects") && <Dropdown value={statusFilter} onChange={setStatusFilter} ariaLabel="Status filter" options={[{ value: "ALL", label: "All Statuses" }, { value: "PENDING", label: "Awaiting Review" }, { value: "APPROVED", label: "Approved" }, { value: "RETURNED", label: "Returned / Rejected" }]} />}
        {activeCategory === "transactions" && <Dropdown value={typeFilter} onChange={setTypeFilter} ariaLabel="Transaction type" options={[{ value: "ALL", label: "All Movements" }, { value: "INCOME", label: "Income (Client Receipts)" }, { value: "OUTGOING", label: "Outgoing (Expenses & Payments)" }, { value: "TRANSFER", label: "Internal Fund Transfers" }]} />}
        {preset === "CUSTOM" && <div className="mt-1.5 grid grid-cols-2 gap-1.5"><Input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} className="h-8 text-xs" /><Input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} className="h-8 text-xs" /></div>}
        <div className="mt-1.5 flex items-center gap-1.5 border-t border-[#345CF4]/10 pt-1.5 text-[10px] text-slate-500"><Calendar size={12} className="shrink-0 text-[#345CF4]" /><span>Active range: <strong>{calculatedRange.startDate}</strong> to <strong>{calculatedRange.endDate}</strong></span></div>
      </Card>

      {/* Error state */}
      {error && <ErrorNotice message={error} />}

      {/* Loading state indicator */}
      {loading && !reportData && (
        <div className="py-12 text-center text-sm text-stone-500">
          <RefreshCw size={24} className="mx-auto mb-3 animate-spin text-amber-600" />
          Loading report records…
        </div>
      )}

      {/* Report Content Panels */}
      {reportData && (
        <div className="hidden space-y-6 lg:block">
          {activeCategory === "project-approvals" && (
            <ProjectApprovalReportView
              data={reportData}
              searchTerm={searchTerm}
              currentPage={currentPage}
              onPageChange={setCurrentPage}
            />
          )}

          {activeCategory === "transactions" && (
            <TransactionReportView
              data={reportData}
              searchTerm={searchTerm}
              currentPage={currentPage}
              onPageChange={setCurrentPage}
            />
          )}

          {activeCategory === "expenses" && (
            <ExpenseReportView
              data={reportData}
              searchTerm={searchTerm}
              currentPage={currentPage}
              onPageChange={setCurrentPage}
            />
          )}

          {activeCategory === "labour" && (
            <LabourReportView
              data={reportData}
              searchTerm={searchTerm}
              currentPage={currentPage}
              onPageChange={setCurrentPage}
            />
          )}

          {activeCategory === "employees" && (
            <EmployeeReportView
              data={reportData}
              searchTerm={searchTerm}
              currentPage={currentPage}
              onPageChange={setCurrentPage}
            />
          )}

          {activeCategory === "projects" && (
            <ProjectProgressReportView
              data={reportData}
              searchTerm={searchTerm}
              currentPage={currentPage}
              onPageChange={setCurrentPage}
            />
          )}

          {activeCategory === "financial" && (
            <FinancialSummaryReportView
              summaryData={reportData}
            />
          )}

          {activeCategory === "vendors" && (
            <VendorReportView
              data={reportData}
              searchTerm={searchTerm}
              currentPage={currentPage}
              onPageChange={setCurrentPage}
            />
          )}
        </div>
      )}
      {reportData && <MobileReportContent category={activeCategory} data={reportData} onViewDetails={setMobileDetail} />}
      {mobileDetail && <MobileReportDetails record={mobileDetail} onClose={() => setMobileDetail(null)} />}
    </div>
  );
}

// =========================================================================
// Category 1: Project Approval Report
// =========================================================================
function ProjectApprovalReportView({
  data,
  searchTerm,
  currentPage,
  onPageChange,
}: {
  data: any;
  searchTerm: string;
  currentPage: number;
  onPageChange: (p: number) => void;
}) {
  const summary = data.summary || { totalApprovals: 0, approvedCount: 0, pendingCount: 0, returnedCount: 0 };
  const items = (data.items || []).filter((item: any) => {
    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    return (
      item.projectName?.toLowerCase().includes(term) ||
      item.projectCode?.toLowerCase().includes(term) ||
      item.stageName?.toLowerCase().includes(term) ||
      item.submittedBy?.toLowerCase().includes(term) ||
      item.reviewerName?.toLowerCase().includes(term)
    );
  });

  return (
    <div className="space-y-4">
      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard label="Total Approvals Tracked" value={summary.totalApprovals} />
        <SummaryCard label="Approved Milestones" value={summary.approvedCount} color="text-emerald-700" />
        <SummaryCard label="Awaiting Review" value={summary.pendingCount} color="text-amber-700" />
        <SummaryCard label="Returned / Rejected" value={summary.returnedCount} color="text-rose-700" />
      </div>

      {/* Detailed Table */}
      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-stone-200 bg-stone-50 font-semibold text-stone-700">
              <tr>
                <th className="px-4 py-3">Project</th>
                <th className="px-4 py-3">Approval Type</th>
                <th className="px-4 py-3">Stage / Document</th>
                <th className="px-4 py-3">Submitted By</th>
                <th className="px-4 py-3">Submission Date</th>
                <th className="px-4 py-3">Reviewer / Approver</th>
                <th className="px-4 py-3">Action Date</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Remarks / Feedback</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-stone-800">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-stone-500">
                    No approval records found matching criteria.
                  </td>
                </tr>
              ) : (
                items.map((row: any) => (
                  <tr key={row.id} className="hover:bg-stone-50/60">
                    <td className="px-4 py-3 font-medium text-stone-900">
                      <div>{row.projectName}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-block rounded bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-700">
                        {row.approvalTypeLabel}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-stone-800">{row.stageName}</div>
                      {row.subStageName && (
                        <div className="text-[10px] text-stone-500">Sub-stage: {row.subStageName}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-stone-600">{row.submittedBy || "—"}</td>
                    <td className="px-4 py-3 text-stone-600">
                      {row.submittedAt ? row.submittedAt.slice(0, 10) : "—"}
                    </td>
                    <td className="px-4 py-3 text-stone-600">{row.reviewerName || "Pending Review"}</td>
                    <td className="px-4 py-3 text-stone-600">
                      {row.reviewedAt ? row.reviewedAt.slice(0, 10) : "—"}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={row.status} />
                    </td>
                    <td className="px-4 py-3 max-w-xs truncate text-stone-600" title={row.reviewRemarks || row.remarks || ""}>
                      {row.reviewRemarks || row.remarks || "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationStrip
          page={currentPage}
          totalPages={data.pagination?.totalPages || 1}
          totalRecords={data.pagination?.totalRecords || items.length}
          onPageChange={onPageChange}
        />
      </Card>
    </div>
  );
}

// =========================================================================
// Category 2: Transaction Report
// =========================================================================
function TransactionReportView({
  data,
  searchTerm,
  currentPage,
  onPageChange,
}: {
  data: any;
  searchTerm: string;
  currentPage: number;
  onPageChange: (p: number) => void;
}) {
  const summary = data.summary || { totalIncomePaise: 0, totalOutgoingPaise: 0, totalTransfersPaise: 0, netCashFlowPaise: 0, transactionCount: 0 };
  const items = (data.items || []).filter((item: any) => {
    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    return (
      item.description?.toLowerCase().includes(term) ||
      item.reference?.toLowerCase().includes(term) ||
      item.projectName?.toLowerCase().includes(term) ||
      item.category?.toLowerCase().includes(term)
    );
  });

  return (
    <div className="space-y-4">
      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard label="Total Inflow (Receipts)" value={formatCurrencyInr(summary.totalIncomePaise)} color="text-emerald-700" />
        <SummaryCard label="Total Outflow (Disbursements)" value={formatCurrencyInr(summary.totalOutgoingPaise)} color="text-rose-700" />
        <SummaryCard label="Internal Fund Transfers" value={formatCurrencyInr(summary.totalTransfersPaise)} color="text-amber-700" />
        <SummaryCard
          label="Net Cash Movement"
          value={formatCurrencyInr(summary.netCashFlowPaise)}
          color={summary.netCashFlowPaise >= 0 ? "text-emerald-700" : "text-rose-700"}
        />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-stone-200 bg-stone-50 font-semibold text-stone-700">
              <tr>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Movement Type</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Project</th>
                <th className="px-4 py-3">Description</th>
                <th className="px-4 py-3">Reference</th>
                <th className="px-4 py-3 text-right">Credit (Inflow)</th>
                <th className="px-4 py-3 text-right">Debit (Outflow)</th>
                <th className="px-4 py-3 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-stone-800">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-stone-500">
                    No transactions found in this date range.
                  </td>
                </tr>
              ) : (
                items.map((t: any) => (
                  <tr key={t.id} className="hover:bg-stone-50/60">
                    <td className="px-4 py-3 font-mono text-stone-600">{t.date}</td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold",
                          t.flowType === "INCOME"
                            ? "bg-emerald-100 text-emerald-800"
                            : t.flowType === "OUTGOING"
                              ? "bg-rose-100 text-rose-800"
                              : "bg-blue-100 text-blue-800",
                        )}
                      >
                        {t.flowType === "INCOME" ? (
                          <ArrowDownLeft size={11} />
                        ) : t.flowType === "OUTGOING" ? (
                          <ArrowUpRight size={11} />
                        ) : (
                          <ArrowLeftRight size={11} />
                        )}
                        {t.flowType === "FUNDING" ? "Company funding" : t.flowType}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-medium text-stone-800">{t.category}</td>
                    <td className="px-4 py-3 text-stone-600">{t.projectName || "Company Overhead"}</td>
                    <td className="px-4 py-3 text-stone-600 max-w-xs truncate" title={t.description}>
                      {t.description || "—"}
                    </td>
                    <td className="px-4 py-3 font-mono text-stone-500 text-[11px]">{t.reference || "—"}</td>
                    <td className="px-4 py-3 text-right font-medium text-emerald-700">
                      {t.inflowPaise > 0 ? formatCurrencyInr(t.inflowPaise) : "—"}
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-rose-700">
                      {t.outflowPaise > 0 ? formatCurrencyInr(t.outflowPaise) : "—"}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <StatusBadge status={t.status} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationStrip
          page={currentPage}
          totalPages={data.pagination?.totalPages || 1}
          totalRecords={data.pagination?.totalRecords || items.length}
          onPageChange={onPageChange}
        />
      </Card>
    </div>
  );
}

// =========================================================================
// Category 3: Expense Report
// =========================================================================
function ExpenseReportView({
  data,
  searchTerm,
  currentPage,
  onPageChange,
}: {
  data: any;
  searchTerm: string;
  currentPage: number;
  onPageChange: (p: number) => void;
}) {
  const summary = data.summary || { totalExpensesIncurredPaise: 0, totalAmountPaidPaise: 0, totalOutstandingLiabilityPaise: 0 };
  const items = (data.transactions?.items || []).filter((item: any) => {
    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    return (
      item.description?.toLowerCase().includes(term) ||
      item.projectName?.toLowerCase().includes(term) ||
      item.categoryLabel?.toLowerCase().includes(term) ||
      item.payeeName?.toLowerCase().includes(term)
    );
  });

  return (
    <div className="space-y-4">
      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <SummaryCard label="Total Expenses Incurred" value={formatCurrencyInr(summary.totalExpensesIncurredPaise)} />
        <SummaryCard label="Total Amount Paid" value={formatCurrencyInr(summary.totalAmountPaidPaise)} color="text-emerald-700" />
        <SummaryCard label="Outstanding Unpaid Liabilities" value={formatCurrencyInr(summary.totalOutstandingLiabilityPaise)} color="text-rose-700" />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-stone-200 bg-stone-50 font-semibold text-stone-700">
              <tr>
                <th className="px-4 py-3">Expense Date</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Project / Overhead</th>
                <th className="px-4 py-3">Description</th>
                <th className="px-4 py-3">Payee / Vendor</th>
                <th className="px-4 py-3 text-right">Incurred Amount</th>
                <th className="px-4 py-3 text-right">Amount Paid</th>
                <th className="px-4 py-3 text-right">Outstanding</th>
                <th className="px-4 py-3 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-stone-800">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-stone-500">
                    No expense records found.
                  </td>
                </tr>
              ) : (
                items.map((exp: any) => {
                  const amount = Number(exp.amountPaise || 0);
                  const paid = Number(exp.amountPaidPaise || 0);
                  const balance = Math.max(0, amount - paid);
                  return (
                    <tr key={exp.id} className="hover:bg-stone-50/60">
                      <td className="px-4 py-3 font-mono text-stone-600">{exp.expenseDate}</td>
                      <td className="px-4 py-3 font-medium text-stone-800">
                        {exp.categoryLabel || getCategoryDisplayName(exp.category || "General")}
                      </td>
                      <td className="px-4 py-3 text-stone-600">{exp.projectName || "Company Overhead"}</td>
                      <td className="px-4 py-3 text-stone-600 max-w-xs truncate" title={exp.description}>
                        {exp.description || "—"}
                      </td>
                      <td className="px-4 py-3 text-stone-600">{exp.payeeName || "—"}</td>
                      <td className="px-4 py-3 text-right font-medium text-stone-900">{formatCurrencyInr(amount)}</td>
                      <td className="px-4 py-3 text-right font-medium text-emerald-700">{formatCurrencyInr(paid)}</td>
                      <td className="px-4 py-3 text-right font-medium text-rose-700">{formatCurrencyInr(balance)}</td>
                      <td className="px-4 py-3 text-center">
                        <StatusBadge status={exp.paymentStatus} />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <PaginationStrip
          page={currentPage}
          totalPages={data.transactions?.totalPages || 1}
          totalRecords={data.transactions?.total || items.length}
          onPageChange={onPageChange}
        />
      </Card>
    </div>
  );
}

// =========================================================================
// Category 4: Labour Report
// =========================================================================
function LabourReportView({
  data,
  searchTerm,
  currentPage,
  onPageChange,
}: {
  data: any;
  searchTerm: string;
  currentPage: number;
  onPageChange: (p: number) => void;
}) {
  const summary = data.summary || {
    totalWagesEarnedPaise: 0,
    totalWagesSettledPaise: 0,
    totalAdvancesRecoveredPaise: 0,
    unpaidAccruedWagesPaise: 0,
    totalActiveLabourers: 0,
    totalAttendanceDays: 0,
  };
  const items = (data.labourers?.items || []).filter((item: any) => {
    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    return (
      item.name?.toLowerCase().includes(term) ||
      item.phoneNumber?.toLowerCase().includes(term) ||
      item.trade?.toLowerCase().includes(term)
    );
  });

  return (
    <div className="space-y-4">
      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard label="Total Wages Earned" value={formatCurrencyInr(summary.totalWagesEarnedPaise)} />
        <SummaryCard label="Total Wages Paid" value={formatCurrencyInr(summary.totalWagesSettledPaise)} color="text-emerald-700" />
        <SummaryCard label="Advances Recovered" value={formatCurrencyInr(summary.totalAdvancesRecoveredPaise)} color="text-amber-700" />
        <SummaryCard label="Pending Unpaid Wages" value={formatCurrencyInr(summary.unpaidAccruedWagesPaise)} color="text-rose-700" />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-stone-200 bg-stone-50 font-semibold text-stone-700">
              <tr>
                <th className="px-4 py-3">Labourer</th>
                <th className="px-4 py-3">Phone</th>
                <th className="px-4 py-3">Type / Trade</th>
                <th className="px-4 py-3 text-right">Daily Rate</th>
                <th className="px-4 py-3 text-right">Shifts Worked</th>
                <th className="px-4 py-3 text-right">Earned Wages</th>
                <th className="px-4 py-3 text-right">Settled Amount</th>
                <th className="px-4 py-3 text-right">Advance Balance</th>
                <th className="px-4 py-3 text-right">Pending Pay</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-stone-800">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-stone-500">
                    No labour attendance records for this period.
                  </td>
                </tr>
              ) : (
                items.map((l: any) => (
                  <tr key={l.id} className="hover:bg-stone-50/60">
                    <td className="px-4 py-3 font-medium text-stone-900">{l.name}</td>
                    <td className="px-4 py-3 font-mono text-stone-500">{l.phoneNumber || "—"}</td>
                    <td className="px-4 py-3">
                      <span className="rounded bg-stone-100 px-2 py-0.5 text-[10px] text-stone-700">
                        {l.labourType || "WORKER"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-stone-700">{formatCurrencyInr(l.dailyWagePaise || 0)}</td>
                    <td className="px-4 py-3 text-right font-medium text-stone-900">{l.periodAttendanceCount || 0}</td>
                    <td className="px-4 py-3 text-right font-medium text-stone-900">
                      {formatCurrencyInr(l.periodTotalWageEarnedPaise || 0)}
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-emerald-700">
                      {formatCurrencyInr(l.periodWagesSettledPaise || 0)}
                    </td>
                    <td className="px-4 py-3 text-right text-amber-700">
                      {formatCurrencyInr(l.currentAdvanceBalancePaise || 0)}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-rose-700">
                      {formatCurrencyInr(l.unpaidAccruedWagesPaise || 0)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationStrip
          page={currentPage}
          totalPages={data.labourers?.totalPages || 1}
          totalRecords={data.labourers?.total || items.length}
          onPageChange={onPageChange}
        />
      </Card>
    </div>
  );
}

// =========================================================================
// Category 5: Employee Report
// =========================================================================
function EmployeeReportView({
  data,
  searchTerm,
  currentPage,
  onPageChange,
}: {
  data: any;
  searchTerm: string;
  currentPage: number;
  onPageChange: (p: number) => void;
}) {
  const summary = data.summary || {
    totalEmployees: 0,
    activeEmployees: 0,
    totalPresentDays: 0,
    totalAbsentDays: 0,
    averageAttendanceRate: 0,
    totalPayrollDisbursedPaise: 0,
  };
  const items = (data.items || []).filter((item: any) => {
    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    return (
      item.fullName?.toLowerCase().includes(term) ||
      item.employeeCode?.toLowerCase().includes(term) ||
      item.departmentName?.toLowerCase().includes(term) ||
      item.designation?.toLowerCase().includes(term)
    );
  });

  return (
    <div className="space-y-4">
      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard label="Total Staff Employees" value={summary.totalEmployees} />
        <SummaryCard label="Active Personnel" value={summary.activeEmployees} color="text-emerald-700" />
        <SummaryCard label="Attendance Rate" value={`${summary.averageAttendanceRate}%`} color="text-amber-700" />
        <SummaryCard label="Payroll Net Disbursed" value={formatCurrencyInr(summary.totalPayrollDisbursedPaise)} color="text-emerald-700" />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-stone-200 bg-stone-50 font-semibold text-stone-700">
              <tr>
                <th className="px-4 py-3">Employee</th>
                <th className="px-4 py-3">Department</th>
                <th className="px-4 py-3">Designation</th>
                <th className="px-4 py-3 text-right">Days Present</th>
                <th className="px-4 py-3 text-right">Days Absent</th>
                <th className="px-4 py-3 text-right">Total Hours</th>
                <th className="px-4 py-3 text-right">Monthly Gross</th>
                <th className="px-4 py-3 text-right">Net Payable</th>
                <th className="px-4 py-3 text-right">Paid Disbursed</th>
                <th className="px-4 py-3 text-center">Payroll Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-stone-800">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-stone-500">
                    No employee records found.
                  </td>
                </tr>
              ) : (
                items.map((emp: any) => (
                  <tr key={emp.id} className="hover:bg-stone-50/60">
                    <td className="px-4 py-3 font-medium text-stone-900">
                      <div>{emp.fullName}</div>
                      <div className="text-[10px] text-stone-400 font-mono">{emp.employeeCode}</div>
                    </td>
                    <td className="px-4 py-3 text-stone-600">{emp.departmentName || "General"}</td>
                    <td className="px-4 py-3 text-stone-600">{emp.designation || "Staff"}</td>
                    <td className="px-4 py-3 text-right font-medium text-emerald-700">{emp.presentDays}</td>
                    <td className="px-4 py-3 text-right font-medium text-rose-700">{emp.absentDays}</td>
                    <td className="px-4 py-3 text-right font-mono text-stone-700">{emp.totalWorkingHours}h</td>
                    <td className="px-4 py-3 text-right text-stone-700">
                      {emp.grossSalaryPaise != null ? formatCurrencyInr(emp.grossSalaryPaise) : <span className="text-stone-400 italic">Not configured</span>}
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-stone-900">
                      {emp.netSalaryPaise != null ? formatCurrencyInr(emp.netSalaryPaise) : <span className="text-stone-400 italic">N/A</span>}
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-emerald-700">
                      {formatCurrencyInr(emp.paidSalaryPaise || 0)}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <StatusBadge status={emp.payrollStatus} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationStrip
          page={currentPage}
          totalPages={data.pagination?.totalPages || 1}
          totalRecords={data.pagination?.totalRecords || items.length}
          onPageChange={onPageChange}
        />
      </Card>
    </div>
  );
}

// =========================================================================
// Category 6: Project Report
// =========================================================================
function ProjectProgressReportView({
  data,
  searchTerm,
  currentPage,
  onPageChange,
}: {
  data: any;
  searchTerm: string;
  currentPage: number;
  onPageChange: (p: number) => void;
}) {
  const summary = data.summary || {
    totalProjects: 0,
    activeProjects: 0,
    completedProjects: 0,
    totalAgreedValuePaise: 0,
    totalExpensesIncurredPaise: 0,
  };
  const items = (data.items || []).filter((item: any) => {
    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    return (
      item.name?.toLowerCase().includes(term) ||
      item.projectCode?.toLowerCase().includes(term) ||
      item.clientName?.toLowerCase().includes(term)
    );
  });

  return (
    <div className="space-y-4">
      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard label="Total Tracked Projects" value={summary.totalProjects} />
        <SummaryCard label="Active Projects" value={summary.activeProjects} color="text-amber-700" />
        <SummaryCard label="Completed Projects" value={summary.completedProjects} color="text-emerald-700" />
        <SummaryCard label="Total Contract Value" value={formatCurrencyInr(summary.totalAgreedValuePaise)} />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-stone-200 bg-stone-50 font-semibold text-stone-700">
              <tr>
                <th className="px-4 py-3">Project</th>
                <th className="px-4 py-3">Client</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Stages Completed</th>
                <th className="px-4 py-3 w-32">Progress</th>
                <th className="px-4 py-3 text-right">Agreed Value</th>
                <th className="px-4 py-3 text-right">Expenses Incurred</th>
                <th className="px-4 py-3 text-right">Client Received</th>
                <th className="px-4 py-3">Target Completion</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-stone-800">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-stone-500">
                    No projects found matching criteria.
                  </td>
                </tr>
              ) : (
                items.map((p: any) => (
                  <tr key={p.id} className="hover:bg-stone-50/60">
                    <td className="px-4 py-3 font-medium text-stone-900">
                      <div>{p.name}</div>
                    </td>
                    <td className="px-4 py-3 text-stone-600">{p.clientName}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={p.status} />
                    </td>
                    <td className="px-4 py-3 text-stone-700">
                      {p.completedStages} / {p.totalStages} stages
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-stone-200">
                          <div
                            className="h-full rounded-full bg-amber-600 transition-all"
                            style={{ width: `${Math.min(100, Math.max(0, p.progressPercent))}%` }}
                          />
                        </div>
                        <span className="font-mono text-[11px] font-semibold text-stone-700">
                          {p.progressPercent}%
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-stone-900">
                      {formatCurrencyInr(p.agreedValuePaise)}
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-rose-700">
                      {formatCurrencyInr(p.expensesIncurredPaise)}
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-emerald-700">
                      {formatCurrencyInr(p.paymentsReceivedPaise)}
                    </td>
                    <td className="px-4 py-3 text-stone-600">
                      {p.endDate || (p.constructionCompletedAt ? p.constructionCompletedAt.slice(0, 10) : "—")}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationStrip
          page={currentPage}
          totalPages={data.pagination?.totalPages || 1}
          totalRecords={data.pagination?.totalRecords || items.length}
          onPageChange={onPageChange}
        />
      </Card>
    </div>
  );
}

// =========================================================================
// Category 7: Financial Report
// =========================================================================
function FinancialSummaryReportView({
  summaryData,
}: {
  summaryData: any;
}) {
  const s = summaryData || {};
  const totalReceived = Number(s.totalReceivedPaise || 0);
  const totalSpent = Number(s.totalSpentPaise || 0);
  const netCashFlow = Number(s.netCashFlowPaise || 0);
  const projectSpent = Number(s.projectSpentPaise || 0);
  const companySpent = Number(s.generalCompanySpentPaise || 0);
  const activeCount = Number(s.activeProjectsCount || 0);

  const liabilities = Number(s.outstandingLiabilities?.totalLiabilitiesPaise || 0);
  const labourLiab = Number(s.outstandingLiabilities?.unpaidLabourWagesPaise || 0);
  const vendorLiab = Number(s.outstandingLiabilities?.unpaidVendorLiabilitiesPaise || 0);
  const reimbLiab = Number(s.outstandingLiabilities?.outstandingSupervisorReimbursementsPaise || 0);

  return (
    <div className="space-y-6">
      {/* Financial Executive Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard label="Total Money Received" value={formatCurrencyInr(totalReceived)} color="text-emerald-700" />
        <SummaryCard label="Actual Cash Paid" value={formatCurrencyInr(totalSpent)} color="text-rose-700" />
        <SummaryCard
          label="Net Cash Flow Position"
          value={formatCurrencyInr(netCashFlow)}
          color={netCashFlow >= 0 ? "text-emerald-700" : "text-rose-700"}
        />
        <SummaryCard label="Outstanding Liabilities" value={formatCurrencyInr(liabilities)} color="text-amber-700" />
      </div>

      {/* Cash Flow Distribution */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h3 className="font-semibold text-stone-900 mb-3 flex items-center gap-2">
            <ReceiptIndianRupee size={16} className="text-amber-600" />
            Expenditure Distribution
          </h3>
          <div className="space-y-3 text-xs">
            <div className="flex justify-between items-center py-2 border-b border-stone-100">
              <span className="text-stone-600">Active Site Project Spending</span>
              <span className="font-semibold text-stone-900">{formatCurrencyInr(projectSpent)}</span>
            </div>
            <div className="flex justify-between items-center py-2 border-b border-stone-100">
              <span className="text-stone-600">General Company Overhead Spending</span>
              <span className="font-semibold text-stone-900">{formatCurrencyInr(companySpent)}</span>
            </div>
            <div className="flex justify-between items-center py-2 border-b border-stone-100">
              <span className="text-stone-600">Total Actual Cash Disbursed</span>
              <span className="font-semibold text-rose-700">{formatCurrencyInr(totalSpent)}</span>
            </div>
            <div className="flex justify-between items-center pt-1 text-stone-500">
              <span>Active Projects Contributing</span>
              <span className="font-medium">{activeCount} projects</span>
            </div>
          </div>
        </Card>

        <Card className="p-5">
          <h3 className="font-semibold text-stone-900 mb-3 flex items-center gap-2">
            <ShieldAlert size={16} className="text-amber-600" />
            Accrued Liability Breakdown
          </h3>
          <div className="space-y-3 text-xs">
            <div className="flex justify-between items-center py-2 border-b border-stone-100">
              <span className="text-stone-600">Unpaid Labour Attendance Wages</span>
              <span className="font-semibold text-amber-800">{formatCurrencyInr(labourLiab)}</span>
            </div>
            <div className="flex justify-between items-center py-2 border-b border-stone-100">
              <span className="text-stone-600">Outstanding Vendor Payables</span>
              <span className="font-semibold text-amber-800">{formatCurrencyInr(vendorLiab)}</span>
            </div>
            <div className="flex justify-between items-center py-2 border-b border-stone-100">
              <span className="text-stone-600">Supervisor Expense Reimbursements</span>
              <span className="font-semibold text-amber-800">{formatCurrencyInr(reimbLiab)}</span>
            </div>
            <div className="flex justify-between items-center pt-1">
              <span className="font-medium text-stone-700">Total Accrued Obligations</span>
              <span className="font-bold text-rose-700">{formatCurrencyInr(liabilities)}</span>
            </div>
          </div>
        </Card>
      </div>

      {/* Deep-Dive Integration Prompt to avoid duplicating comprehensive views */}
      <Card className="p-5 bg-stone-50/80 border-dashed border-stone-300">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <h4 className="font-semibold text-stone-900">Need Comprehensive Ledger Statements & Reconciliation?</h4>
            <p className="text-xs text-stone-600">
              Access the master financial reporting suite for full balance sheet statements, project-by-project financial audits, and multi-account ledger reconciliations.
            </p>
          </div>
          <Link
            to="/financial-reports"
            className="inline-flex items-center justify-center rounded-lg bg-amber-600 px-4 py-2 text-xs font-medium text-white shadow-sm hover:bg-amber-700 transition"
          >
            Open Financial Reports Suite
          </Link>
        </div>
      </Card>
    </div>
  );
}

// =========================================================================
// Category 8: Vendor Report
// =========================================================================
function VendorReportView({
  data,
  searchTerm,
  currentPage,
  onPageChange,
}: {
  data: any;
  searchTerm: string;
  currentPage: number;
  onPageChange: (p: number) => void;
}) {
  const summary = data.summary || {
    totalPurchasesIncurredPaise: 0,
    totalPaymentsPaidPaise: 0,
    totalOutstandingBalancePaise: 0,
    activeVendorsCount: 0,
  };
  const items = (data.vendors?.items || []).filter((item: any) => {
    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    return (
      item.vendorName?.toLowerCase().includes(term) ||
      item.contactPerson?.toLowerCase().includes(term) ||
      item.tradeCategory?.toLowerCase().includes(term) ||
      item.gstin?.toLowerCase().includes(term)
    );
  });

  return (
    <div className="space-y-4">
      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard label="Active Trade Vendors" value={summary.activeVendorsCount} />
        <SummaryCard label="Total Invoiced Purchases" value={formatCurrencyInr(summary.totalPurchasesIncurredPaise)} />
        <SummaryCard label="Total Disbursed Payments" value={formatCurrencyInr(summary.totalPaymentsPaidPaise)} color="text-emerald-700" />
        <SummaryCard label="Outstanding Payables" value={formatCurrencyInr(summary.totalOutstandingBalancePaise)} color="text-rose-700" />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-stone-200 bg-stone-50 font-semibold text-stone-700">
              <tr>
                <th className="px-4 py-3">Vendor / Supplier</th>
                <th className="px-4 py-3">Contact Person</th>
                <th className="px-4 py-3">Trade Category</th>
                <th className="px-4 py-3">GSTIN</th>
                <th className="px-4 py-3 text-right">Bills Incurred</th>
                <th className="px-4 py-3 text-right">Payments Settled</th>
                <th className="px-4 py-3 text-right">Outstanding Balance</th>
                <th className="px-4 py-3 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-stone-800">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-stone-500">
                    No vendor transactions found.
                  </td>
                </tr>
              ) : (
                items.map((v: any) => {
                  const incurred = Number(v.periodPurchasesPaise || 0);
                  const paid = Number(v.periodPaymentsPaise || 0);
                  const balance = Number(v.currentBalancePaise ?? (incurred - paid));
                  return (
                    <tr key={v.id} className="hover:bg-stone-50/60">
                      <td className="px-4 py-3 font-medium text-stone-900">{v.vendorName}</td>
                      <td className="px-4 py-3 text-stone-600">
                        <div>{v.contactPerson || "—"}</div>
                        {v.phone && <div className="text-[10px] text-stone-400 font-mono">{v.phone}</div>}
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded bg-stone-100 px-2 py-0.5 text-[10px] text-stone-700">
                          {v.tradeCategory || "SUPPLIER"}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-stone-500">{v.gstin || "—"}</td>
                      <td className="px-4 py-3 text-right font-medium text-stone-900">{formatCurrencyInr(incurred)}</td>
                      <td className="px-4 py-3 text-right font-medium text-emerald-700">{formatCurrencyInr(paid)}</td>
                      <td className="px-4 py-3 text-right font-semibold text-rose-700">{formatCurrencyInr(balance)}</td>
                      <td className="px-4 py-3 text-center">
                        <StatusBadge status={balance === 0 ? "PAID" : balance < incurred ? "PARTIALLY_PAID" : "PENDING"} />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <PaginationStrip
          page={currentPage}
          totalPages={data.vendors?.totalPages || 1}
          totalRecords={data.vendors?.total || items.length}
          onPageChange={onPageChange}
        />
      </Card>
    </div>
  );
}

// =========================================================================
// Shared UI Subcomponents
// =========================================================================
function MobileReportContent({
  category,
  data,
  onViewDetails,
}: {
  category: ReportCategory;
  data: any;
  onViewDetails: (record: Record<string, unknown>) => void;
}) {
  const summary = mobileSummary(category, data);
  const records = mobileRecords(data);

  return (
    <div className="space-y-2 lg:hidden">
      <div className="grid grid-cols-2 gap-1.5">
        {summary.map(({ label, value, tone, Icon }) => (
          <Card key={label} className={cn("min-w-0 border p-2 shadow-none", tone)}>
            <div className="flex items-center gap-1.5"><Icon size={14} className="shrink-0 text-current opacity-75" /><p className="truncate text-[9px] font-semibold uppercase tracking-wide opacity-75">{label}</p></div>
            <p className="mt-0.5 truncate text-base font-bold tracking-tight">{value}</p>
          </Card>
        ))}
      </div>

      {records.length > 0 ? (
        <div className="space-y-1.5">
          {records.map((record, index) => {
            const title = mobileRecordTitle(record, category);
            const status = mobileRecordStatus(record);
            const meta = mobileRecordMeta(record, category);
            return (
              <Card key={`${title}-${index}`} className="border-stone-200 p-3 shadow-none">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-[#345CF4]"><ActiveReportIcon category={category} size={18} /></span>
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-stone-900">{title}</p><p className="mt-1 truncate text-[11px] text-stone-500">{meta}</p></div>
                  <div className="flex shrink-0 flex-col items-end gap-1"><StatusBadge status={status} /><button type="button" onClick={() => onViewDetails(record)} aria-label={`View details for ${title}`} className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#345CF4]/25 bg-white px-2 text-[11px] font-semibold text-[#345CF4]"><Eye size={14} />View</button></div>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 border-t border-stone-100 pt-2 text-[11px] text-stone-600">
                  {mobileRecordHighlights(record, category).map(([label, value]) => <span key={label}><span className="text-stone-400">{label}: </span><strong className="font-semibold text-stone-700">{value}</strong></span>)}
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="border-stone-200 p-8 text-center text-sm text-stone-500 shadow-none"><FileText size={28} className="mx-auto mb-2 text-[#345CF4]/40" />No report records for the selected filters.</Card>
      )}
    </div>
  );
}

function MobileReportDetails({ record, onClose }: { record: Record<string, unknown>; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-slate-950/35 lg:hidden" role="dialog" aria-modal="true" aria-label="Report details" onClick={onClose}>
      <div className="max-h-[86vh] w-full overflow-hidden rounded-t-3xl bg-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3"><div><p className="text-sm font-bold text-stone-900">Report details</p><p className="text-[11px] text-stone-500">Complete record information</p></div><button type="button" onClick={onClose} aria-label="Close report details" className="grid h-8 w-8 place-items-center rounded-lg text-stone-500 hover:bg-stone-100"><X size={17} /></button></div>
        <div className="max-h-[calc(86vh-4.5rem)] overflow-y-auto p-4"><div className="grid gap-2 sm:grid-cols-2">{Object.entries(record).map(([key, value]) => <div key={key} className="rounded-lg border border-stone-200 bg-stone-50 p-2.5"><p className="text-[10px] font-semibold uppercase tracking-wide text-stone-400">{mobileLabel(key)}</p><p className="mt-1 break-words text-xs font-medium text-stone-800">{mobileValue(value)}</p></div>)}</div></div>
      </div>
    </div>
  );
}

function mobileSummary(category: ReportCategory, data: any) {
  const summary = data?.summary || {};
  const money = (value: unknown) => formatCurrencyInr(Number(value || 0));
  const defaults = [
    { label: "Total records", value: data?.total ?? data?.totalRecords ?? data?.items?.length ?? 0, tone: "border-blue-100 bg-blue-50/70 text-blue-800", Icon: BarChart3 },
    { label: "Approved / active", value: summary.approvedCount ?? summary.activeEmployees ?? summary.activeProjects ?? summary.activeVendorsCount ?? 0, tone: "border-emerald-100 bg-emerald-50/70 text-emerald-800", Icon: CheckCircle2 },
    { label: "Pending / open", value: summary.pendingCount ?? summary.totalOutstandingBalancePaise ? money(summary.totalOutstandingBalancePaise) : 0, tone: "border-amber-100 bg-amber-50/70 text-amber-800", Icon: Clock },
    { label: "Returned / overdue", value: summary.returnedCount ?? summary.totalOutstandingLiabilityPaise ? money(summary.totalOutstandingLiabilityPaise) : 0, tone: "border-rose-100 bg-rose-50/70 text-rose-800", Icon: CircleAlert },
  ];
  if (category === "transactions") return [
    { label: "Total inflow", value: money(summary.totalIncomePaise), tone: "border-emerald-100 bg-emerald-50/70 text-emerald-800", Icon: ArrowDownLeft },
    { label: "Total outflow", value: money(summary.totalOutgoingPaise), tone: "border-rose-100 bg-rose-50/70 text-rose-800", Icon: ArrowUpRight },
    { label: "Transfers", value: money(summary.totalTransfersPaise), tone: "border-amber-100 bg-amber-50/70 text-amber-800", Icon: ArrowLeftRight },
    { label: "Net movement", value: money(summary.netCashFlowPaise), tone: "border-blue-100 bg-blue-50/70 text-blue-800", Icon: Wallet },
  ];
  if (category === "expenses") return [
    { label: "Expenses incurred", value: money(summary.totalExpensesIncurredPaise), tone: "border-blue-100 bg-blue-50/70 text-blue-800", Icon: ReceiptIndianRupee },
    { label: "Amount paid", value: money(summary.totalAmountPaidPaise), tone: "border-emerald-100 bg-emerald-50/70 text-emerald-800", Icon: CheckCircle2 },
    { label: "Outstanding", value: money(summary.totalOutstandingLiabilityPaise), tone: "border-rose-100 bg-rose-50/70 text-rose-800", Icon: CircleAlert },
    { label: "Records", value: data?.items?.length ?? 0, tone: "border-amber-100 bg-amber-50/70 text-amber-800", Icon: Receipt },
  ];
  if (category === "labour") return [
    { label: "Wages earned", value: money(summary.totalWagesEarnedPaise), tone: "border-blue-100 bg-blue-50/70 text-blue-800", Icon: HardHat },
    { label: "Wages paid", value: money(summary.totalWagesSettledPaise), tone: "border-emerald-100 bg-emerald-50/70 text-emerald-800", Icon: CheckCircle2 },
    { label: "Advances recovered", value: money(summary.totalAdvancesRecoveredPaise), tone: "border-amber-100 bg-amber-50/70 text-amber-800", Icon: IndianRupee },
    { label: "Pending wages", value: money(summary.unpaidAccruedWagesPaise), tone: "border-rose-100 bg-rose-50/70 text-rose-800", Icon: CircleAlert },
  ];
  return defaults;
}

function mobileRecords(data: any): Record<string, unknown>[] {
  const records = data?.items ?? data?.records ?? data?.rows ?? [];
  return Array.isArray(records) ? records.filter((record) => record && typeof record === "object") : [];
}

function mobileRecordTitle(record: Record<string, unknown>, category: ReportCategory) {
  return String(record.projectName || record.employeeName || record.labourName || record.vendorName || record.clientName || record.description || record.transactionType || category.replaceAll("-", " ") || "Report record");
}

function mobileRecordStatus(record: Record<string, unknown>) {
  return String(record.status || record.paymentStatus || record.approvalStatus || record.payrollStatus || record.projectStatus || "");
}

function mobileRecordMeta(record: Record<string, unknown>, category: ReportCategory) {
  const date = record.submittedAt || record.transactionDate || record.expenseDate || record.paymentDate || record.date || record.createdAt;
  const secondary = record.stageName || record.projectCode || record.designation || record.materials || record.category || category.replaceAll("-", " ");
  return `${secondary || "Report record"}${date ? ` · ${String(date).slice(0, 10)}` : ""}`;
}

function mobileRecordHighlights(record: Record<string, unknown>, category: ReportCategory) {
  const keys = category === "transactions" ? ["amountPaise", "balanceAfterPaise"] : ["agreedValuePaise", "amountPaise", "totalAmountPaise", "paidAmountPaise", "totalWagesEarnedPaise"];
  return keys.filter((key) => record[key] !== undefined && record[key] !== null).slice(0, 2).map((key) => [mobileLabel(key), key.toLowerCase().includes("paise") ? formatCurrencyInr(Number(record[key])) : String(record[key])] as [string, string]);
}

function mobileLabel(key: string) { return key.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " "); }
function mobileValue(value: unknown) { if (value === null || value === undefined || value === "") return "—"; if (typeof value === "object") return JSON.stringify(value); return String(value); }

function ActiveReportIcon({ category, size }: { category: ReportCategory; size: number }) { const Icon = REPORT_CATEGORIES.find((item) => item.id === category)?.icon ?? FileText; return <Icon size={size} />; }

function SummaryCard({
  label,
  value,
  color,
}: {
  label: string;
  value: string | number;
  color?: string;
}) {
  return (
    <Card className="p-3.5 sm:p-4">
      <p className="text-[11px] font-medium text-stone-500 uppercase tracking-wider truncate">{label}</p>
      <p className={cn("mt-1 text-lg sm:text-xl font-bold tracking-tight text-stone-900 truncate", color)}>
        {value}
      </p>
    </Card>
  );
}

function StatusBadge({ status }: { status?: string | null }) {
  if (!status) return <span className="text-stone-400">—</span>;

  let variant: "emerald" | "amber" | "rose" | "stone" = "stone";
  let label = status.replaceAll("_", " ");

  switch (status.toUpperCase()) {
    case "APPROVED":
    case "CONFIRMED":
    case "PAID":
    case "COMPLETED":
    case "ACTIVE":
    case "PRESENT":
    case "VERIFIED":
      variant = "emerald";
      break;
    case "PENDING":
    case "AWAITING_APPROVAL":
    case "AWAITING_CLIENT_APPROVAL":
    case "PARTIALLY_PAID":
    case "HALF_DAY":
    case "IN_PROGRESS":
      variant = "amber";
      break;
    case "RETURNED":
    case "REJECTED":
    case "CANCELLED":
    case "DISPUTED":
    case "ABSENT":
      variant = "rose";
      break;
    default:
      variant = "stone";
  }

  const colorStyles = {
    emerald: "bg-emerald-50 text-emerald-800 border-emerald-200",
    amber: "bg-amber-50 text-amber-800 border-amber-200",
    rose: "bg-rose-50 text-rose-800 border-rose-200",
    stone: "bg-stone-100 text-stone-700 border-stone-200",
  }[variant];

  return (
    <span className={cn("inline-block rounded border px-2 py-0.5 text-[10px] font-semibold tracking-wide", colorStyles)}>
      {label}
    </span>
  );
}

function PaginationStrip({
  page,
  totalPages,
  totalRecords,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  totalRecords: number;
  onPageChange: (p: number) => void;
}) {
  if (totalPages <= 1) return null;

  return (
    <div className="flex items-center justify-between border-t border-stone-200 bg-stone-50/60 px-4 py-2.5 text-xs text-stone-600">
      <span>
        Showing Page <strong>{page}</strong> of <strong>{totalPages}</strong> ({totalRecords} total items)
      </span>
      <div className="flex items-center gap-1">
        <Button
          variant="secondary"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="h-7 w-7 p-0"
        >
          <ChevronLeft size={14} />
        </Button>
        <Button
          variant="secondary"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="h-7 w-7 p-0"
        >
          <ChevronRight size={14} />
        </Button>
      </div>
    </div>
  );
}

// =========================================================================
// Helper to generate Export Specifications per Category
// =========================================================================
function getExportDefinition(category: ReportCategory, data: any): {
  columns: ExportColumn[];
  rows: any[];
  summaryRows: Array<{ label: string; value: string }>;
} {
  switch (category) {
    case "project-approvals": {
      const summary = data.summary || {};
      return {
        columns: [
          { header: "Project Name", key: "projectName" },
          { header: "Type", key: "approvalTypeLabel" },
          { header: "Stage / Item", key: "stageName" },
          { header: "Submitted By", key: "submittedBy" },
          { header: "Submission Date", key: "submittedAt" },
          { header: "Approver", key: "reviewerName" },
          { header: "Action Date", key: "reviewedAt" },
          { header: "Status", key: "status" },
          { header: "Remarks", key: "reviewRemarks" },
        ],
        rows: data.items || [],
        summaryRows: [
          { label: "Total Approvals", value: String(summary.totalApprovals || 0) },
          { label: "Approved", value: String(summary.approvedCount || 0) },
          { label: "Pending", value: String(summary.pendingCount || 0) },
          { label: "Returned/Rejected", value: String(summary.returnedCount || 0) },
        ],
      };
    }
    case "transactions": {
      const s = data.summary || {};
      return {
        columns: [
          { header: "Date", key: "date" },
          { header: "Flow", key: "flowType" },
          { header: "Category", key: "category" },
          { header: "Project", key: "projectName" },
          { header: "Description", key: "description" },
          { header: "Reference", key: "reference" },
          {
            header: "Inflow (₹)",
            key: "inflowPaise",
            format: (v) => (v ? formatCurrencyInr(v) : "—"),
          },
          {
            header: "Outflow (₹)",
            key: "outflowPaise",
            format: (v) => (v ? formatCurrencyInr(v) : "—"),
          },
          { header: "Status", key: "status" },
        ],
        rows: data.items || [],
        summaryRows: [
          { label: "Total Inflow", value: formatCurrencyInr(s.totalIncomePaise || 0) },
          { label: "Total Outflow", value: formatCurrencyInr(s.totalOutgoingPaise || 0) },
          { label: "Internal Transfers", value: formatCurrencyInr(s.totalTransfersPaise || 0) },
          { label: "Net Cash Movement", value: formatCurrencyInr(s.netCashFlowPaise || 0) },
        ],
      };
    }
    case "expenses": {
      const s = data.summary || {};
      return {
        columns: [
          { header: "Date", key: "expenseDate" },
          { header: "Category", key: "categoryLabel" },
          { header: "Project", key: "projectName" },
          { header: "Description", key: "description" },
          { header: "Payee", key: "payeeName" },
          { header: "Incurred (₹)", key: "amountPaise", format: (v) => formatCurrencyInr(v || 0) },
          { header: "Paid (₹)", key: "amountPaidPaise", format: (v) => formatCurrencyInr(v || 0) },
          { header: "Status", key: "paymentStatus" },
        ],
        rows: data.transactions?.items || [],
        summaryRows: [
          { label: "Total Incurred", value: formatCurrencyInr(s.totalExpensesIncurredPaise || 0) },
          { label: "Total Paid", value: formatCurrencyInr(s.totalAmountPaidPaise || 0) },
          { label: "Outstanding Liability", value: formatCurrencyInr(s.totalOutstandingLiabilityPaise || 0) },
        ],
      };
    }
    case "labour": {
      const s = data.summary || {};
      return {
        columns: [
          { header: "Labour Name", key: "name" },
          { header: "Phone", key: "phoneNumber" },
          { header: "Type", key: "labourType" },
          { header: "Daily Rate (₹)", key: "dailyWagePaise", format: (v) => formatCurrencyInr(v || 0) },
          { header: "Shifts", key: "periodAttendanceCount" },
          { header: "Earned (₹)", key: "periodTotalWageEarnedPaise", format: (v) => formatCurrencyInr(v || 0) },
          { header: "Settled (₹)", key: "periodWagesSettledPaise", format: (v) => formatCurrencyInr(v || 0) },
          { header: "Pending (₹)", key: "unpaidAccruedWagesPaise", format: (v) => formatCurrencyInr(v || 0) },
        ],
        rows: data.labourers?.items || [],
        summaryRows: [
          { label: "Total Wages Earned", value: formatCurrencyInr(s.totalWagesEarnedPaise || 0) },
          { label: "Total Wages Paid", value: formatCurrencyInr(s.totalWagesSettledPaise || 0) },
          { label: "Accrued Liabilities", value: formatCurrencyInr(s.unpaidAccruedWagesPaise || 0) },
        ],
      };
    }
    case "employees": {
      const s = data.summary || {};
      return {
        columns: [
          { header: "Employee Code", key: "employeeCode" },
          { header: "Full Name", key: "fullName" },
          { header: "Department", key: "departmentName" },
          { header: "Designation", key: "designation" },
          { header: "Days Present", key: "presentDays" },
          { header: "Days Absent", key: "absentDays" },
          { header: "Hours", key: "totalWorkingHours", format: (v) => `${v}h` },
          { header: "Gross Salary", key: "grossSalaryPaise", format: (v) => (v != null ? formatCurrencyInr(v) : "N/A") },
          { header: "Paid Disbursed", key: "paidSalaryPaise", format: (v) => formatCurrencyInr(v || 0) },
          { header: "Status", key: "payrollStatus" },
        ],
        rows: data.items || [],
        summaryRows: [
          { label: "Total Employees", value: String(s.totalEmployees || 0) },
          { label: "Active Staff", value: String(s.activeEmployees || 0) },
          { label: "Attendance Rate", value: `${s.averageAttendanceRate || 0}%` },
          { label: "Total Disbursed", value: formatCurrencyInr(s.totalPayrollDisbursedPaise || 0) },
        ],
      };
    }
    case "projects": {
      const s = data.summary || {};
      return {
        columns: [
          { header: "Name", key: "name" },
          { header: "Client", key: "clientName" },
          { header: "Status", key: "status" },
          { header: "Completed Stages", key: "completedStages" },
          { header: "Total Stages", key: "totalStages" },
          { header: "Progress (%)", key: "progressPercent", format: (v) => `${v}%` },
          { header: "Contract Value (₹)", key: "agreedValuePaise", format: (v) => formatCurrencyInr(v || 0) },
          { header: "Expenses (₹)", key: "expensesIncurredPaise", format: (v) => formatCurrencyInr(v || 0) },
        ],
        rows: data.items || [],
        summaryRows: [
          { label: "Total Projects", value: String(s.totalProjects || 0) },
          { label: "Active Projects", value: String(s.activeProjects || 0) },
          { label: "Completed Projects", value: String(s.completedProjects || 0) },
          { label: "Total Contract Value", value: formatCurrencyInr(s.totalAgreedValuePaise || 0) },
        ],
      };
    }
    case "financial": {
      const s = data || {};
      return {
        columns: [
          { header: "Financial Metric", key: "metric" },
          { header: "Amount (₹)", key: "amount" },
        ],
        rows: [
          { metric: "Total Money Received", amount: formatCurrencyInr(s.totalReceivedPaise || 0) },
          { metric: "Total Actual Cash Paid", amount: formatCurrencyInr(s.totalSpentPaise || 0) },
          { metric: "Net Cash Flow", amount: formatCurrencyInr(s.netCashFlowPaise || 0) },
          { metric: "Project Expenses", amount: formatCurrencyInr(s.projectSpentPaise || 0) },
          { metric: "Company Overheads", amount: formatCurrencyInr(s.generalCompanySpentPaise || 0) },
          { metric: "Outstanding Liabilities", amount: formatCurrencyInr(s.outstandingLiabilities?.totalLiabilitiesPaise || 0) },
        ],
        summaryRows: [
          { label: "Net Cash Flow", value: formatCurrencyInr(s.netCashFlowPaise || 0) },
        ],
      };
    }
    case "vendors": {
      const s = data.summary || {};
      return {
        columns: [
          { header: "Vendor Name", key: "vendorName" },
          { header: "Contact Person", key: "contactPerson" },
          { header: "Trade Category", key: "tradeCategory" },
          { header: "GSTIN", key: "gstin" },
          { header: "Purchases (₹)", key: "periodPurchasesPaise", format: (v) => formatCurrencyInr(v || 0) },
          { header: "Payments (₹)", key: "periodPaymentsPaise", format: (v) => formatCurrencyInr(v || 0) },
          { header: "Outstanding (₹)", key: "currentBalancePaise", format: (v) => formatCurrencyInr(v || 0) },
        ],
        rows: data.vendors?.items || [],
        summaryRows: [
          { label: "Active Vendors", value: String(s.activeVendorsCount || 0) },
          { label: "Total Purchases", value: formatCurrencyInr(s.totalPurchasesIncurredPaise || 0) },
          { label: "Total Payments", value: formatCurrencyInr(s.totalPaymentsPaidPaise || 0) },
          { label: "Outstanding Balance", value: formatCurrencyInr(s.totalOutstandingBalancePaise || 0) },
        ],
      };
    }
    default:
      return { columns: [], rows: [], summaryRows: [] };
  }
}
