import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  HardHat,
  HelpCircle,
  Info,
  Layers,
  Paperclip,
  Receipt,
  ReceiptIndianRupee,
  RefreshCw,
  Search,
  SlidersHorizontal,
  TrendingUp,
  Truck,
  UserCheck,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  calculateDateRange,
  formatCurrencyInr,
  getCategoryDisplayName,
  type DateRangePreset,
} from "@tavattam/shared";
import { Badge, Button, Card, EmptyState, ErrorNotice, Input } from "../components/ui";
import { api, API_URL } from "../lib/api";
import { exportToExcel, exportToPdf, type ExportColumn } from "../lib/export";
import { cn } from "../lib/utils";

// --- Types ---

interface ProjectListItem {
  id: string;
  projectCode: string;
  name: string;
  status: string;
  clientName: string;
  agreedValuePaise: number;
  startDate: string | null;
  endDate: string | null;
  totalExpensesPaise: number;
  totalIncurredExpensesPaise: number;
  totalPaidExpensesPaise: number;
}

interface ProjectExpenseReportData {
  project: {
    id: string;
    projectCode: string;
    name: string;
    status: string;
    agreedValuePaise: number;
    startDate: string | null;
    endDate: string | null;
    clientName: string;
  };
  summary: {
    totalProjectExpensesPaise: number;
    totalPaidExpensesPaise: number;
    totalSettledExpensesPaise?: number;
    totalOutstandingExpensesPaise?: number;
    salaryExpensesPaise: number;
    labourWageExpensesPaise: number;
    materialExpensesPaise: number;
    otherExpensesPaise: number;
  };
  categories: {
    salary: {
      totalAllocatedPaise: number;
      isUnallocated: boolean;
      unallocatedExplanation: string;
      legacyTransactions?: Array<{
        id:string; date:string; party:string; particulars:string; incurredPaise:number; settledPaise:number;
        outstandingPaise:number; recordedBy:string | null;
      }>;
      employeeCount: number;
      totalPaidPaise: number;
      outstandingPaise: number;
      entries: Array<{
        id: string;
        employeeId: string;
        employeeName: string;
        employeeCode: string;
        departmentName: string;
        designation: string;
        year: number;
        month: number;
        status: string;
        monthlyGrossPaise: number;
        earnedGrossPaise: number;
        projectAllocatedPaise: number;
        isUnallocated: boolean;
        totalDeductionsPaise: number;
        netPayablePaise: number;
        paidAmountPaise: number;
        balancePaise: number;
        paymentDate: string | null;
        paymentMethod: string | null;
        referenceNumber: string | null;
        recordedByName: string | null;
        approvedByName: string | null;
      }>;
      assignedStaff: Array<{
        id: string;
        code: string;
        name: string;
        designation: string;
        department: string;
        projectRole: string;
        assignedAt: string;
        baseSalaryPaise: number;
      }>;
    };
    labour: {
      totalEarnedWagesPaise: number;
      totalSettledWagesPaise: number;
      totalPaidCashPaise: number;
      unpaidWagesPaise: number;
      labourerCount: number;
      holidayCount: number;
      attendanceRecords: Array<{
        id: string;
        labourId: string;
        labourName: string;
        labourPhone: string;
        labourType: string;
        attendanceDate: string;
        attendanceSession: string;
        dailyWagePaise: number;
        overtimeHours: number;
        overtimeWagePaise: number;
        totalWagePaise: number;
        notes: string;
        recordedByName: string | null;
        createdAt: string;
      }>;
      payments: Array<{
        id: string;
        labourId: string;
        labourName: string;
        labourPhone: string;
        labourType: string;
        amountPaise: number;
        wageSettlementPaise: number;
        advancePaise: number;
        advanceRecoveredPaise: number;
        paymentDate: string;
        paymentMode: string;
        reference: string;
        notes: string;
        receiptR2Key: string | null;
        receiptFileName: string | null;
        recordedByName: string | null;
        createdAt: string;
      }>;
    };
    materials: {
      totalMaterialExpensesPaise: number;
      purchaseCount: number;
      totalAmountPaidPaise: number;
      outstandingAmountPaise: number;
      transactions: Array<{
        id: string;
        expenseDate: string;
        description: string;
        category: string;
        expenseTypeName: string;
        amountPaise: number;
        amountPaidPaise: number;
        balancePaise: number;
        paymentStatus: string;
        settlementType: string;
        vendorName: string;
        reference: string;
        receiptR2Key: string | null;
        receiptFileName: string | null;
        recordedByName: string | null;
        approvedByName: string | null;
        createdAt: string;
      }>;
    };
    other: {
      totalOtherExpensesPaise: number;
      transactionCount: number;
      totalAmountPaidPaise: number;
      outstandingAmountPaise: number;
      subcategories: Array<{
        category: string;
        label: string;
        amountPaise: number;
        paidPaise: number;
        transactionCount: number;
      }>;
      transactions: Array<{
        id: string;
        expenseDate: string;
        description: string;
        category: string;
        categoryLabel: string;
        expenseTypeName: string;
        amountPaise: number;
        amountPaidPaise: number;
        balancePaise: number;
        paymentStatus: string;
        settlementType: string;
        vendorName: string;
        reference: string;
        receiptR2Key: string | null;
        receiptFileName: string | null;
        recordedByName: string | null;
        approvedByName: string | null;
        createdAt: string;
      }>;
    };
  };
  filter: {
    startDate: string;
    endDate: string;
    preset?: DateRangePreset;
  };
}

type ExpenseCategoryKey = "salary" | "labour" | "materials" | "other";

const MONTH_NAMES = [
  "",
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function ProjectExpenseReportPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedProjectId = searchParams.get("projectId") || null;
  const rawCategory = searchParams.get("category");
  const selectedCategory: ExpenseCategoryKey | null =
    rawCategory === "salary" ||
    rawCategory === "labour" ||
    rawCategory === "materials" ||
    rawCategory === "other"
      ? (rawCategory as ExpenseCategoryKey)
      : null;

  // State for Project List
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [loadingProjects, setLoadingProjects] = useState<boolean>(true);
  const [projectSearch, setProjectSearch] = useState<string>("");
  const [projectStatusFilter, setProjectStatusFilter] = useState<string>("ALL");

  // State for Selected Project Details
  const [reportData, setReportData] = useState<ProjectExpenseReportData | null>(null);
  const [loadingReport, setLoadingReport] = useState<boolean>(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [exportError, setExportError] = useState("");

  // Date Filter State
  const [preset, setPreset] = useState<DateRangePreset>("ALL_TIME");
  const [customStart, setCustomStart] = useState<string>("");
  const [customEnd, setCustomEnd] = useState<string>("");

  // Category Detail Filters State
  const [detailSearch, setDetailSearch] = useState<string>("");
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<string>("ALL");
  const [sortOption, setSortOption] = useState<"date_desc" | "date_asc" | "amount_desc" | "amount_asc">("date_desc");
  const [labourSubTab, setLabourSubTab] = useState<"attendance" | "payments">("attendance");
  const [otherSubcategoryFilter, setOtherSubcategoryFilter] = useState<string>("ALL");

  // 1. Fetch accessible projects list
  const fetchProjects = async () => {
    setLoadingProjects(true);
    try {
      const res = await api<{ projects: ProjectListItem[] }>("/reports/project-expense-report/projects");
      setProjects(res.projects ?? []);
    } catch (err: any) {
      console.error("Failed to load projects", err);
    } finally {
      setLoadingProjects(false);
    }
  };

  useEffect(() => {
    fetchProjects();
  }, []);

  // 2. Fetch project expense report data when projectId changes or date filter applies
  const fetchReport = async (projectId: string) => {
    setLoadingReport(true);
    setReportError(null);
    try {
      const q = new URLSearchParams();
      q.set("preset", preset);
      if (preset === "CUSTOM") {
        if (customStart) q.set("startDate", customStart);
        if (customEnd) q.set("endDate", customEnd);
      }
      const data = await api<ProjectExpenseReportData>(
        `/reports/project-expense-report/${projectId}?${q.toString()}`
      );
      setReportData(data);
    } catch (err: any) {
      setReportError(err.message || "Failed to load project expense report");
    } finally {
      setLoadingReport(false);
    }
  };

  useEffect(() => {
    if (selectedProjectId) {
      fetchReport(selectedProjectId);
    } else {
      setReportData(null);
    }
  }, [selectedProjectId, preset, customStart, customEnd]);

  // Navigation Helpers
  const handleSelectProject = (projectId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("projectId", projectId);
    next.delete("category");
    setSearchParams(next);
  };

  const handleBackToProjects = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("projectId");
    next.delete("category");
    setSearchParams(next);
  };

  const handleSelectCategory = (cat: ExpenseCategoryKey) => {
    const next = new URLSearchParams(searchParams);
    next.set("category", cat);
    setSearchParams(next);
    setDetailSearch("");
    setPaymentStatusFilter("ALL");
  };

  const handleBackToCategories = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("category");
    setSearchParams(next);
  };

  // Receipt Download Helper
  const handleDownloadReceipt = async (fileId: string, fileName?: string) => {
    try {
      const res = await fetch(`${API_URL}/api/site-operations/files/receipt/${fileId}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Could not download receipt file");
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName || `receipt-${fileId}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(err.message || "Failed to download receipt");
    }
  };

  // Filtered Projects for Selection View
  const filteredProjects = useMemo(() => {
    return projects.filter((p) => {
      const matchesSearch =
        p.name.toLowerCase().includes(projectSearch.toLowerCase()) ||
        p.projectCode.toLowerCase().includes(projectSearch.toLowerCase()) ||
        p.clientName.toLowerCase().includes(projectSearch.toLowerCase());
      const matchesStatus =
        projectStatusFilter === "ALL" || p.status === projectStatusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [projects, projectSearch, projectStatusFilter]);

  // Excel / PDF Export Handlers
  const handleExport = (format: "excel" | "pdf") => {
    if (!reportData) return;
    const proj = reportData.project;
    const sum = reportData.summary;

    const summaryRows = [
      { label: "Total Project Expenses", value: formatCurrencyInr(sum.totalProjectExpensesPaise) },
      { label: "Total Paid Expenses", value: formatCurrencyInr(sum.totalPaidExpensesPaise) },
      { label: "Legacy Project Salary", value: formatCurrencyInr(sum.salaryExpensesPaise) },
      ...(sum.totalSettledExpensesPaise === undefined ? [] : [
        {label:"Total Settled",value:formatCurrencyInr(sum.totalSettledExpensesPaise)},
        {label:"Outstanding",value:formatCurrencyInr(sum.totalOutstandingExpensesPaise ?? 0)},
      ]),
      { label: "Labour Wages (Attributable)", value: formatCurrencyInr(sum.labourWageExpensesPaise) },
      { label: "Material Expenses", value: formatCurrencyInr(sum.materialExpensesPaise) },
      { label: "Other Project Expenses", value: formatCurrencyInr(sum.otherExpensesPaise) },
    ];

    let columns: ExportColumn[] = [];
    let data: any[] = [];
    let title = `${proj.name} - Project Expense Report`;

    if (!selectedCategory || selectedCategory === "materials" || selectedCategory === "salary") {
      columns = [
        { header: "Date", key: "expenseDate" },
        { header: "Description", key: "description" },
        { header: "Vendor / Payee", key: "vendorName" },
        {
          header: "Amount",
          key: "amountPaise",
          format: (v) => formatCurrencyInr(v),
        },
        {
          header: "Paid",
          key: "amountPaidPaise",
          format: (v) => formatCurrencyInr(v),
        },
        { header: "Status", key: "paymentStatus" },
        { header: "Recorded By", key: "recordedByName" },
      ];
      data = selectedCategory === "salary" ? [] : reportData.categories.materials.transactions;
      if (!selectedCategory || selectedCategory === "salary") {
        data = [...data,...(reportData.categories.salary.legacyTransactions ?? []).map(row => ({
          expenseDate:row.date,description:`${row.particulars} (legacy project-coded salary)`,vendorName:row.party,
          amountPaise:row.incurredPaise,amountPaidPaise:row.settledPaise,paymentStatus:row.outstandingPaise === 0 ? "Paid" : row.settledPaise > 0 ? "Partial" : "Unpaid",
          recordedByName:row.recordedBy,
        }))];
      }
      if (selectedCategory === "salary") title = `${proj.name} - Legacy Project Salary`;
      if (selectedCategory === "materials") title = `${proj.name} - Material Purchases Report`;
    }

    const options = {
      reportTitle: title,
      dateRangeText: `${reportData.filter.startDate} to ${reportData.filter.endDate} (${reportData.filter.preset || "ALL_TIME"})`,
      projectName: proj.name,
      summaryRows,
      columns,
      data,
      filename: `${proj.name.replace(/\s+/g, '_')}_expenses_${new Date().toISOString().slice(0, 10)}`,
    };

    setExportError("");
    void (format === "excel" ? exportToExcel(options) : exportToPdf(options))
      .catch(() => setExportError("Could not export this report. Try again."));
  };

  // ==========================================
  // VIEW 1: Project Selection Screen
  // ==========================================
  if (!selectedProjectId) {
    return (
      <div className="space-y-6">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-6 rounded-2xl border border-[#E5EAF2] shadow-xs">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="p-2 bg-[#101C32] text-[#D6A85B] rounded-xl border border-[#D6A85B]/30 shadow-xs">
                <ReceiptIndianRupee size={22} />
              </span>
              <div>
                <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">Project Expense Report</h1>
              </div>
            </div>
          </div>
          <Button
            variant="secondary"
            onClick={fetchProjects}
            className="flex items-center gap-2 text-xs"
            disabled={loadingProjects}
          >
            <RefreshCw size={14} className={cn(loadingProjects && "animate-spin")} />
            Refresh Projects
          </Button>
        </div>

        {/* Filter & Search Bar */}
        <div className="flex flex-col sm:flex-row gap-3 bg-white p-4 rounded-xl border border-stone-200 shadow-sm">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 text-stone-400" size={16} />
            <input
              type="text"
              placeholder="Search by project name or client..."
              value={projectSearch}
              onChange={(e) => setProjectSearch(e.target.value)}
              className="w-full pl-9 pr-4 py-2 border border-stone-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-transparent"
            />
            {projectSearch && (
              <button
                onClick={() => setProjectSearch("")}
                className="absolute right-3 top-2.5 text-stone-400 hover:text-stone-600"
              >
                <X size={16} />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-stone-500 whitespace-nowrap">Status:</span>
            <select
              value={projectStatusFilter}
              onChange={(e) => setProjectStatusFilter(e.target.value)}
              className="px-3 py-2 border border-stone-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              <option value="ALL">All Statuses</option>
              <option value="IN_PROGRESS">In Progress</option>
              <option value="COMPLETED">Completed</option>
              <option value="ON_HOLD">On Hold</option>
              <option value="AWAITING_CLIENT_APPROVAL">Planning / Draft</option>
            </select>
          </div>
        </div>

        {/* Projects Cards Grid */}
        {loadingProjects ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div
                key={i}
                className="bg-white rounded-xl border border-stone-200 p-5 space-y-4 animate-pulse shadow-sm"
              >
                <div className="h-4 bg-stone-200 rounded w-1/3" />
                <div className="h-6 bg-stone-200 rounded w-3/4" />
                <div className="h-4 bg-stone-100 rounded w-1/2" />
                <div className="pt-4 border-t border-stone-100 flex justify-between items-center">
                  <div className="h-5 bg-stone-200 rounded w-1/3" />
                  <div className="h-8 bg-stone-200 rounded w-24" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredProjects.length === 0 ? (
          <Card className="p-10 text-center bg-white">
            <EmptyState title="No projects found" />
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredProjects.map((p) => (
              <div
                key={p.id}
                onClick={() => handleSelectProject(p.id)}
                className="group bg-white rounded-xl border border-stone-200 p-5 hover:border-amber-500 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between"
              >
                <div className="space-y-3">
                  <div className="flex justify-end items-start gap-2">
                    <Badge value={p.status} />
                  </div>

                  <div>
                    <h3 className="text-base font-bold text-stone-900 group-hover:text-amber-800 transition-colors line-clamp-1">
                      {p.name}
                    </h3>
                    <p className="text-xs text-stone-500 mt-1 flex items-center gap-1.5">
                      <Users size={13} className="text-stone-400" />
                      Client: <span className="text-stone-700 font-medium">{p.clientName}</span>
                    </p>
                  </div>
                </div>

                <div className="pt-4 mt-4 border-t border-stone-100 space-y-2">
                  <div className="flex justify-between items-baseline">
                    <span className="text-xs text-stone-500 font-medium">Recorded Expenses</span>
                    <span className="text-sm font-bold text-stone-900">
                      {formatCurrencyInr(p.totalExpensesPaise)}
                    </span>
                  </div>
                  {p.totalIncurredExpensesPaise > p.totalExpensesPaise && (
                    <div className="flex justify-between items-baseline text-[11px] text-stone-400">
                      <span>Total Incurred / Attributable</span>
                      <span>{formatCurrencyInr(p.totalIncurredExpensesPaise)}</span>
                    </div>
                  )}

                  <div className="pt-2 flex justify-end">
                    <span className="text-xs font-semibold text-amber-800 group-hover:translate-x-0.5 transition-transform inline-flex items-center gap-1">
                      View Expenses
                      <ChevronRight size={14} />
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Loading state for Project Expense Dashboard
  if (loadingReport && !reportData) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-2 text-stone-500 text-sm">
          <Button variant="ghost" onClick={handleBackToProjects} className="px-2">
            <ArrowLeft size={16} />
            Back to Projects
          </Button>
        </div>
        <div className="bg-white p-8 rounded-xl border border-stone-200 text-center">
          <RefreshCw className="animate-spin mx-auto text-amber-600 mb-2" size={28} />
          <p className="text-sm font-medium text-stone-700">Loading project expense breakdown…</p>
        </div>
      </div>
    );
  }

  if (reportError) {
    return (
      <div className="space-y-6">
        <Button variant="ghost" onClick={handleBackToProjects} className="px-2">
          <ArrowLeft size={16} />
          Back to Projects
        </Button>
        <ErrorNotice message={reportError} />
      </div>
    );
  }

  if (!reportData) return null;

  const { project, summary, categories } = reportData;

  // ==========================================
  // VIEW 3: Category Detailed Transaction View
  // ==========================================
  if (selectedCategory) {
    return (
      <div className="space-y-6">
        {exportError && <ErrorNotice message={exportError} />}
        {/* Navigation Breadcrumbs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-stone-600">
            <button
              onClick={handleBackToProjects}
              className="hover:text-stone-900 font-medium inline-flex items-center gap-1"
            >
              Projects
            </button>
            <ChevronRight size={14} className="text-stone-400" />
            <button
              onClick={handleBackToCategories}
              className="hover:text-stone-900 font-medium inline-flex items-center gap-1"
            >
              {project.name}
            </button>
            <ChevronRight size={14} className="text-stone-400" />
            <span className="font-semibold text-stone-900 capitalize">
              {selectedCategory === "salary" && "Employee Salary"}
              {selectedCategory === "labour" && "Labour Wages"}
              {selectedCategory === "materials" && "Material Purchases"}
              {selectedCategory === "other" && "Other Operating Expenses"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              onClick={handleBackToCategories}
              className="text-xs h-9 px-3 flex items-center gap-1.5"
            >
              <ArrowLeft size={14} />
              Back to Expense Categories
            </Button>
            <Button
              variant="secondary"
              onClick={() => handleExport("excel")}
              className="text-xs h-9 px-3 flex items-center gap-1.5"
            >
              <FileSpreadsheet size={14} />
              Excel
            </Button>
          </div>
        </div>

        {/* Category Header Card */}
        <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
            <div>
              <div className="flex items-center gap-2.5">
                <span className="p-2 bg-amber-100 text-amber-900 rounded-lg">
                  {selectedCategory === "salary" && <Users size={22} />}
                  {selectedCategory === "labour" && <HardHat size={22} />}
                  {selectedCategory === "materials" && <Building2 size={22} />}
                  {selectedCategory === "other" && <CircleDollarSign size={22} />}
                </span>
                <div>
                  <h1 className="text-xl font-bold text-stone-900">
                    {selectedCategory === "salary" && "Employee Salary Expenses"}
                    {selectedCategory === "labour" && "Labour Wage Expenses"}
                    {selectedCategory === "materials" && "Material Purchases"}
                    {selectedCategory === "other" && "Other Project Operating Expenses"}
                  </h1>
                  <p className="text-xs text-stone-500 mt-0.5">
                    Project: <span className="font-semibold text-stone-800">{project.name}</span>
                  </p>
                </div>
              </div>
            </div>

            {/* Quick Metrics Strip */}
            <div className="flex flex-wrap gap-4 text-right">
              {selectedCategory === "salary" && (
                <>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Legacy Project Salary</span>
                    <span className="text-base font-bold text-amber-800">{formatCurrencyInr(summary.salaryExpensesPaise)}</span>
                  </div>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Assigned Staff</span>
                    <span className="text-base font-bold text-stone-900">{categories.salary.employeeCount} Employees</span>
                  </div>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Total Staff Payroll Paid</span>
                    <span className="text-base font-bold text-emerald-800">{formatCurrencyInr(categories.salary.totalPaidPaise)}</span>
                  </div>
                </>
              )}

              {selectedCategory === "labour" && (
                <>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Total Attributable Wages</span>
                    <span className="text-base font-bold text-stone-900">{formatCurrencyInr(categories.labour.totalEarnedWagesPaise)}</span>
                  </div>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Wages Paid</span>
                    <span className="text-base font-bold text-emerald-800">{formatCurrencyInr(categories.labour.totalPaidCashPaise)}</span>
                  </div>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Unpaid Wages</span>
                    <span className="text-base font-bold text-amber-800">{formatCurrencyInr(categories.labour.unpaidWagesPaise)}</span>
                  </div>
                </>
              )}

              {selectedCategory === "materials" && (
                <>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Total Material Bills</span>
                    <span className="text-base font-bold text-stone-900">{formatCurrencyInr(categories.materials.totalMaterialExpensesPaise)}</span>
                  </div>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Amount Paid</span>
                    <span className="text-base font-bold text-emerald-800">{formatCurrencyInr(categories.materials.totalAmountPaidPaise)}</span>
                  </div>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Outstanding Payables</span>
                    <span className="text-base font-bold text-amber-800">{formatCurrencyInr(categories.materials.outstandingAmountPaise)}</span>
                  </div>
                </>
              )}

              {selectedCategory === "other" && (
                <>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Total Operating Costs</span>
                    <span className="text-base font-bold text-stone-900">{formatCurrencyInr(categories.other.totalOtherExpensesPaise)}</span>
                  </div>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Amount Paid</span>
                    <span className="text-base font-bold text-emerald-800">{formatCurrencyInr(categories.other.totalAmountPaidPaise)}</span>
                  </div>
                  <div className="bg-stone-50 px-3.5 py-2 rounded-lg border border-stone-200">
                    <span className="block text-[11px] text-stone-500 font-medium">Outstanding</span>
                    <span className="text-base font-bold text-amber-800">{formatCurrencyInr(categories.other.outstandingAmountPaise)}</span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Detailed Category-Specific Content */}

        {/* CATEGORY 1: EMPLOYEE SALARY */}
        {selectedCategory === "salary" && (
          <div className="space-y-6">
            {/* Unallocated Policy Notification */}
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3 text-amber-900">
              <Info size={20} className="text-amber-800 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <p>{categories.salary.unallocatedExplanation}</p>
              </div>
            </div>
            {Boolean(categories.salary.legacyTransactions?.length) && (
              <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
                <table className="w-full min-w-[580px] text-left text-xs">
                  <caption className="px-4 py-3 text-left font-semibold">Legacy Project Salary</caption>
                  <thead className="bg-stone-50"><tr>
                    {["Date","Particulars","Incurred","Settled","Outstanding"].map(heading => <th scope="col" key={heading} className="px-4 py-2">{heading}</th>)}
                  </tr></thead>
                  <tbody className="divide-y divide-stone-100">{categories.salary.legacyTransactions?.map(row => <tr key={row.id}>
                    <td className="px-4 py-2">{row.date}</td><td className="px-4 py-2">{row.particulars}</td>
                    <td className="px-4 py-2">{formatCurrencyInr(row.incurredPaise)}</td>
                    <td className="px-4 py-2">{formatCurrencyInr(row.settledPaise)}</td>
                    <td className="px-4 py-2">{formatCurrencyInr(row.outstandingPaise)}</td>
                  </tr>)}</tbody>
                </table>
              </div>
            )}

            {/* Assigned Staff Card */}
            <div className="bg-white rounded-xl border border-stone-200 p-5 shadow-sm space-y-4">
              <h3 className="text-sm font-bold text-stone-900 flex items-center gap-2">
                <UserCheck size={16} className="text-stone-500" />
                Staff Assigned to this Project ({categories.salary.assignedStaff.length})
              </h3>
              {categories.salary.assignedStaff.length === 0 ? (
                <p className="text-xs text-stone-500 py-3">No employees are currently assigned to this project.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {categories.salary.assignedStaff.map((staff) => (
                    <div key={staff.id} className="p-3 bg-stone-50 rounded-lg border border-stone-200 space-y-1">
                      <div className="flex justify-between items-start">
                        <span className="text-xs font-bold text-stone-900">{staff.name}</span>
                        <span className="text-[10px] font-mono bg-white px-1.5 py-0.5 rounded border border-stone-200 text-stone-600">
                          {staff.code}
                        </span>
                      </div>
                      <p className="text-xs text-stone-500">{staff.designation} • {staff.department}</p>
                      <div className="pt-1 flex justify-between items-center text-[11px] text-stone-400">
                        <span>Role: {staff.projectRole}</span>
                        <span>Base: {formatCurrencyInr(staff.baseSalaryPaise)}/mo</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Payroll Transactions Table */}
            <div className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-stone-200 flex justify-between items-center">
                <h3 className="text-sm font-bold text-stone-900">Assigned Staff Payroll History</h3>
                <span className="text-xs text-stone-500">{categories.salary.entries.length} payroll records</span>
              </div>

              {categories.salary.entries.length === 0 ? (
                <div className="p-8 text-center text-xs text-stone-500">
                  No payroll records found for assigned staff within this reporting period.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-stone-50 text-stone-600 font-semibold border-b border-stone-200">
                      <tr>
                        <th className="px-4 py-3">Employee</th>
                        <th className="px-4 py-3">Department</th>
                        <th className="px-4 py-3">Period</th>
                        <th className="px-4 py-3 text-right">Applicable Salary</th>
                        <th className="px-4 py-3 text-right">Project Allocated</th>
                        <th className="px-4 py-3 text-right">Deductions</th>
                        <th className="px-4 py-3 text-right">Paid Amount</th>
                        <th className="px-4 py-3 text-right">Outstanding</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Payment Date</th>
                        <th className="px-4 py-3">Recorded / Approved By</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {categories.salary.entries.map((entry) => (
                        <tr key={entry.id} className="hover:bg-stone-50 transition-colors">
                          <td className="px-4 py-3 font-medium text-stone-900">
                            <div>{entry.employeeName}</div>
                            <span className="text-[10px] text-stone-400 font-mono">{entry.employeeCode}</span>
                          </td>
                          <td className="px-4 py-3 text-stone-600">{entry.departmentName}</td>
                          <td className="px-4 py-3 font-mono text-stone-700">
                            {MONTH_NAMES[entry.month]} {entry.year}
                          </td>
                          <td className="px-4 py-3 text-right font-medium text-stone-900">
                            {formatCurrencyInr(entry.monthlyGrossPaise)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-900">
                              ₹0.00 (Unallocated)
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right text-stone-600">
                            {formatCurrencyInr(entry.totalDeductionsPaise)}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-emerald-800">
                            {formatCurrencyInr(entry.paidAmountPaise)}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-stone-600">
                            {formatCurrencyInr(entry.balancePaise)}
                          </td>
                          <td className="px-4 py-3">
                            <Badge value={entry.status} />
                          </td>
                          <td className="px-4 py-3 text-stone-600 whitespace-nowrap">
                            {entry.paymentDate || "—"}
                          </td>
                          <td className="px-4 py-3 text-stone-600">
                            <div>Rec: {entry.recordedByName || "System"}</div>
                            {entry.approvedByName && (
                              <div className="text-[10px] text-stone-400">Appr: {entry.approvedByName}</div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* CATEGORY 2: LABOUR WAGES */}
        {selectedCategory === "labour" && (
          <div className="space-y-6">
            {/* Sub-tab Switcher: Attendance vs Payments */}
            <div className="flex border-b border-stone-200">
              <button
                onClick={() => setLabourSubTab("attendance")}
                className={cn(
                  "px-5 py-2.5 text-xs font-semibold border-b-2 transition-colors",
                  labourSubTab === "attendance"
                    ? "border-amber-800 text-amber-800"
                    : "border-transparent text-stone-500 hover:text-stone-800"
                )}
              >
                Attendance & Earned Wages ({categories.labour.attendanceRecords.length}) · Holidays {categories.labour.holidayCount}
              </button>
              <button
                onClick={() => setLabourSubTab("payments")}
                className={cn(
                  "px-5 py-2.5 text-xs font-semibold border-b-2 transition-colors",
                  labourSubTab === "payments"
                    ? "border-amber-800 text-amber-800"
                    : "border-transparent text-stone-500 hover:text-stone-800"
                )}
              >
                Disbursements & Payouts ({categories.labour.payments.length})
              </button>
            </div>

            {/* Attendance Sub-tab */}
            {labourSubTab === "attendance" && (
              <div className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
                <div className="p-4 border-b border-stone-200 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="absolute left-3 top-2.5 text-stone-400" size={14} />
                    <input
                      type="text"
                      placeholder="Search labourer name or notes..."
                      value={detailSearch}
                      onChange={(e) => setDetailSearch(e.target.value)}
                      className="w-full pl-8 pr-3 py-1.5 border border-stone-200 rounded-lg text-xs"
                    />
                  </div>
                  <span className="text-xs text-stone-500">
                    Total Earned: <strong>{formatCurrencyInr(categories.labour.totalEarnedWagesPaise)}</strong>
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-stone-50 text-stone-600 font-semibold border-b border-stone-200">
                      <tr>
                        <th className="px-4 py-3">Labourer Name</th>
                        <th className="px-4 py-3">Attendance Date</th>
                        <th className="px-4 py-3">Session</th>
                        <th className="px-4 py-3 text-right">Daily Wage Rate</th>
                        <th className="px-4 py-3 text-right">Overtime</th>
                        <th className="px-4 py-3 text-right">Total Earned Wage</th>
                        <th className="px-4 py-3">Recorded By</th>
                        <th className="px-4 py-3">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {categories.labour.attendanceRecords
                        .filter(
                          (a) =>
                            !detailSearch ||
                            a.labourName.toLowerCase().includes(detailSearch.toLowerCase()) ||
                            a.notes.toLowerCase().includes(detailSearch.toLowerCase())
                        )
                        .map((att) => (
                          <tr key={att.id} className="hover:bg-stone-50 transition-colors">
                            <td className="px-4 py-3 font-medium text-stone-900">
                              <div>{att.labourName}</div>
                              <span className="text-[10px] text-stone-400">{att.labourType}</span>
                            </td>
                            <td className="px-4 py-3 text-stone-700 whitespace-nowrap">{att.attendanceDate}</td>
                            <td className="px-4 py-3">
                              <span
                                className={cn(
                                  "px-2 py-0.5 rounded text-[10px] font-semibold",
                                  att.attendanceSession === "FULL_DAY" && "bg-emerald-100 text-emerald-800",
                                  (att.attendanceSession === "HALF_DAY_MORNING" ||
                                    att.attendanceSession === "HALF_DAY_AFTERNOON") &&
                                    "bg-sky-100 text-sky-800",
                                  att.attendanceSession === "ABSENT" && "bg-rose-100 text-rose-800",
                                  att.attendanceSession === "HOLIDAY" && "bg-violet-100 text-violet-800"
                                )}
                              >
                                {att.attendanceSession === "HOLIDAY" ? "Holiday" : att.attendanceSession.replace(/_/g, " ")}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right text-stone-600">
                              {formatCurrencyInr(att.dailyWagePaise)}
                            </td>
                            <td className="px-4 py-3 text-right text-stone-600">
                              {att.overtimeHours > 0 ? (
                                <span>
                                  {att.overtimeHours} hrs ({formatCurrencyInr(att.overtimeWagePaise)})
                                </span>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td className="px-4 py-3 text-right font-bold text-stone-900">
                              {formatCurrencyInr(att.totalWagePaise)}
                            </td>
                            <td className="px-4 py-3 text-stone-600">{att.recordedByName || "System"}</td>
                            <td className="px-4 py-3 text-stone-500 max-w-xs truncate">{att.notes || "—"}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Payments Sub-tab */}
            {labourSubTab === "payments" && (
              <div className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
                <div className="p-4 border-b border-stone-200 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="absolute left-3 top-2.5 text-stone-400" size={14} />
                    <input
                      type="text"
                      placeholder="Search payee or reference..."
                      value={detailSearch}
                      onChange={(e) => setDetailSearch(e.target.value)}
                      className="w-full pl-8 pr-3 py-1.5 border border-stone-200 rounded-lg text-xs"
                    />
                  </div>
                  <span className="text-xs text-stone-500">
                    Total Disbursed: <strong>{formatCurrencyInr(categories.labour.totalPaidCashPaise)}</strong>
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-stone-50 text-stone-600 font-semibold border-b border-stone-200">
                      <tr>
                        <th className="px-4 py-3">Payee / Labourer</th>
                        <th className="px-4 py-3">Payment Date</th>
                        <th className="px-4 py-3 text-right">Amount Paid</th>
                        <th className="px-4 py-3 text-right">Wage Settlement</th>
                        <th className="px-4 py-3 text-right">Advance Paid</th>
                        <th className="px-4 py-3">Mode & Ref</th>
                        <th className="px-4 py-3">Recorded By</th>
                        <th className="px-4 py-3">Receipt Proof</th>
                        <th className="px-4 py-3">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {categories.labour.payments
                        .filter(
                          (p) =>
                            !detailSearch ||
                            p.labourName.toLowerCase().includes(detailSearch.toLowerCase()) ||
                            p.reference.toLowerCase().includes(detailSearch.toLowerCase())
                        )
                        .map((pay) => (
                          <tr key={pay.id} className="hover:bg-stone-50 transition-colors">
                            <td className="px-4 py-3 font-medium text-stone-900">{pay.labourName}</td>
                            <td className="px-4 py-3 text-stone-700 whitespace-nowrap">{pay.paymentDate}</td>
                            <td className="px-4 py-3 text-right font-bold text-emerald-800">
                              {formatCurrencyInr(pay.amountPaise)}
                            </td>
                            <td className="px-4 py-3 text-right text-stone-600">
                              {formatCurrencyInr(pay.wageSettlementPaise)}
                            </td>
                            <td className="px-4 py-3 text-right text-stone-600">
                              {pay.advancePaise > 0 ? formatCurrencyInr(pay.advancePaise) : "—"}
                            </td>
                            <td className="px-4 py-3 text-stone-700">
                              <span className="font-medium">{pay.paymentMode}</span>
                              {pay.reference && (
                                <div className="text-[10px] text-stone-400 font-mono">{pay.reference}</div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-stone-600">{pay.recordedByName || "System"}</td>
                            <td className="px-4 py-3">
                              {pay.receiptR2Key ? (
                                <button
                                  onClick={() => handleDownloadReceipt(pay.id, pay.receiptFileName || "labour_payment_receipt.pdf")}
                                  className="inline-flex items-center gap-1 text-[11px] text-amber-800 hover:text-amber-900 font-medium underline"
                                >
                                  <Paperclip size={12} />
                                  Proof
                                </button>
                              ) : (
                                <span className="text-stone-400">—</span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-stone-500 max-w-xs truncate">{pay.notes || "—"}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* CATEGORY 3: MATERIALS */}
        {selectedCategory === "materials" && (
          <div className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-stone-200 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <div className="relative flex-1 max-w-sm">
                <Search className="absolute left-3 top-2.5 text-stone-400" size={14} />
                <input
                  type="text"
                  placeholder="Search vendor, material or reference..."
                  value={detailSearch}
                  onChange={(e) => setDetailSearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 border border-stone-200 rounded-lg text-xs"
                />
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={paymentStatusFilter}
                  onChange={(e) => setPaymentStatusFilter(e.target.value)}
                  className="px-2.5 py-1.5 border border-stone-200 rounded-lg text-xs bg-white"
                >
                  <option value="ALL">All Payment Statuses</option>
                  <option value="PAID">Paid</option>
                  <option value="PARTIALLY_PAID">Partially Paid</option>
                  <option value="UNPAID">Unpaid</option>
                </select>
                <select
                  value={sortOption}
                  onChange={(e) => setSortOption(e.target.value as any)}
                  className="px-2.5 py-1.5 border border-stone-200 rounded-lg text-xs bg-white"
                >
                  <option value="date_desc">Newest First</option>
                  <option value="date_asc">Oldest First</option>
                  <option value="amount_desc">Highest Amount</option>
                  <option value="amount_asc">Lowest Amount</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-stone-50 text-stone-600 font-semibold border-b border-stone-200">
                  <tr>
                    <th className="px-4 py-3">Purchase Date</th>
                    <th className="px-4 py-3">Material Description</th>
                    <th className="px-4 py-3">Vendor / Supplier</th>
                    <th className="px-4 py-3 text-right">Total Amount</th>
                    <th className="px-4 py-3 text-right">Paid Amount</th>
                    <th className="px-4 py-3 text-right">Balance Due</th>
                    <th className="px-4 py-3">Payment Status</th>
                    <th className="px-4 py-3">Settlement Type</th>
                    <th className="px-4 py-3">Bill / Ref #</th>
                    <th className="px-4 py-3">Recorded / Approved By</th>
                    <th className="px-4 py-3 text-center">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {categories.materials.transactions
                    .filter((m) => {
                      const matchesSearch =
                        !detailSearch ||
                        m.description.toLowerCase().includes(detailSearch.toLowerCase()) ||
                        m.vendorName.toLowerCase().includes(detailSearch.toLowerCase()) ||
                        m.reference.toLowerCase().includes(detailSearch.toLowerCase());
                      const matchesStatus =
                        paymentStatusFilter === "ALL" || m.paymentStatus === paymentStatusFilter;
                      return matchesSearch && matchesStatus;
                    })
                    .sort((a, b) => {
                      if (sortOption === "date_desc") return b.expenseDate.localeCompare(a.expenseDate);
                      if (sortOption === "date_asc") return a.expenseDate.localeCompare(b.expenseDate);
                      if (sortOption === "amount_desc") return b.amountPaise - a.amountPaise;
                      return a.amountPaise - b.amountPaise;
                    })
                    .map((item) => (
                      <tr key={item.id} className="hover:bg-stone-50 transition-colors">
                        <td className="px-4 py-3 whitespace-nowrap text-stone-700 font-medium">
                          {item.expenseDate}
                        </td>
                        <td className="px-4 py-3 text-stone-900 font-medium max-w-xs">
                          {item.description}
                          <div className="text-[10px] text-stone-400">{item.expenseTypeName}</div>
                        </td>
                        <td className="px-4 py-3 text-stone-800 font-medium">{item.vendorName}</td>
                        <td className="px-4 py-3 text-right font-bold text-stone-900">
                          {formatCurrencyInr(item.amountPaise)}
                        </td>
                        <td className="px-4 py-3 text-right text-emerald-800 font-semibold">
                          {formatCurrencyInr(item.amountPaidPaise)}
                        </td>
                        <td className="px-4 py-3 text-right text-amber-800 font-semibold">
                          {formatCurrencyInr(item.balancePaise)}
                        </td>
                        <td className="px-4 py-3">
                          <Badge value={item.paymentStatus} />
                        </td>
                        <td className="px-4 py-3 text-stone-600 text-[11px]">
                          {item.settlementType.replace(/_/g, " ")}
                        </td>
                        <td className="px-4 py-3 font-mono text-stone-600">{item.reference || "—"}</td>
                        <td className="px-4 py-3 text-stone-600">
                          <div>Rec: {item.recordedByName || "System"}</div>
                          {item.approvedByName && (
                            <div className="text-[10px] text-stone-400">Appr: {item.approvedByName}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-center">
                          {item.receiptR2Key ? (
                            <button
                              onClick={() => handleDownloadReceipt(item.id, item.receiptFileName || "material_bill.pdf")}
                              className="inline-flex items-center gap-1 text-[11px] text-amber-800 hover:text-amber-900 font-medium underline"
                            >
                              <Paperclip size={12} />
                              View
                            </button>
                          ) : (
                            <span className="text-stone-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* CATEGORY 4: OTHER EXPENSES */}
        {selectedCategory === "other" && (
          <div className="space-y-4">
            {/* Subcategory Pills */}
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setOtherSubcategoryFilter("ALL")}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors border",
                  otherSubcategoryFilter === "ALL"
                    ? "bg-stone-900 text-white border-stone-900"
                    : "bg-white text-stone-700 border-stone-200 hover:bg-stone-50"
                )}
              >
                All Other ({categories.other.transactionCount})
              </button>
              {categories.other.subcategories.map((sub) => (
                <button
                  key={sub.category}
                  onClick={() => setOtherSubcategoryFilter(sub.category)}
                  className={cn(
                    "px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors border",
                    otherSubcategoryFilter === sub.category
                      ? "bg-amber-800 text-white border-amber-800"
                      : "bg-white text-stone-700 border-stone-200 hover:bg-stone-50"
                  )}
                >
                  {sub.label} ({sub.transactionCount}) • {formatCurrencyInr(sub.amountPaise)}
                </button>
              ))}
            </div>

            {/* Transactions Table */}
            <div className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-stone-200 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <div className="relative flex-1 max-w-sm">
                  <Search className="absolute left-3 top-2.5 text-stone-400" size={14} />
                  <input
                    type="text"
                    placeholder="Search payee, description or reference..."
                    value={detailSearch}
                    onChange={(e) => setDetailSearch(e.target.value)}
                    className="w-full pl-8 pr-3 py-1.5 border border-stone-200 rounded-lg text-xs"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={paymentStatusFilter}
                    onChange={(e) => setPaymentStatusFilter(e.target.value)}
                    className="px-2.5 py-1.5 border border-stone-200 rounded-lg text-xs bg-white"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="PAID">Paid</option>
                    <option value="PARTIALLY_PAID">Partially Paid</option>
                    <option value="UNPAID">Unpaid</option>
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-stone-50 text-stone-600 font-semibold border-b border-stone-200">
                    <tr>
                      <th className="px-4 py-3">Date</th>
                      <th className="px-4 py-3">Category</th>
                      <th className="px-4 py-3">Description</th>
                      <th className="px-4 py-3">Payee / Recipient</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                      <th className="px-4 py-3 text-right">Paid</th>
                      <th className="px-4 py-3 text-right">Balance</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Settlement</th>
                      <th className="px-4 py-3">Reference</th>
                      <th className="px-4 py-3">Recorded / Approved By</th>
                      <th className="px-4 py-3 text-center">Receipt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {categories.other.transactions
                      .filter((o) => {
                        const matchesCategory =
                          otherSubcategoryFilter === "ALL" || o.category === otherSubcategoryFilter;
                        const matchesSearch =
                          !detailSearch ||
                          o.description.toLowerCase().includes(detailSearch.toLowerCase()) ||
                          o.vendorName.toLowerCase().includes(detailSearch.toLowerCase()) ||
                          o.reference.toLowerCase().includes(detailSearch.toLowerCase());
                        const matchesStatus =
                          paymentStatusFilter === "ALL" || o.paymentStatus === paymentStatusFilter;
                        return matchesCategory && matchesSearch && matchesStatus;
                      })
                      .map((item) => (
                        <tr key={item.id} className="hover:bg-stone-50 transition-colors">
                          <td className="px-4 py-3 whitespace-nowrap text-stone-700 font-medium">
                            {item.expenseDate}
                          </td>
                          <td className="px-4 py-3">
                            <span className="font-semibold text-stone-800">{item.categoryLabel}</span>
                          </td>
                          <td className="px-4 py-3 text-stone-900 max-w-xs">{item.description}</td>
                          <td className="px-4 py-3 text-stone-800 font-medium">{item.vendorName}</td>
                          <td className="px-4 py-3 text-right font-bold text-stone-900">
                            {formatCurrencyInr(item.amountPaise)}
                          </td>
                          <td className="px-4 py-3 text-right text-emerald-800 font-semibold">
                            {formatCurrencyInr(item.amountPaidPaise)}
                          </td>
                          <td className="px-4 py-3 text-right text-amber-800 font-semibold">
                            {formatCurrencyInr(item.balancePaise)}
                          </td>
                          <td className="px-4 py-3">
                            <Badge value={item.paymentStatus} />
                          </td>
                          <td className="px-4 py-3 text-stone-600 text-[11px]">
                            {item.settlementType.replace(/_/g, " ")}
                          </td>
                          <td className="px-4 py-3 font-mono text-stone-600">{item.reference || "—"}</td>
                          <td className="px-4 py-3 text-stone-600">
                            <div>Rec: {item.recordedByName || "System"}</div>
                            {item.approvedByName && (
                              <div className="text-[10px] text-stone-400">Appr: {item.approvedByName}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-center">
                            {item.receiptR2Key ? (
                              <button
                                onClick={() => handleDownloadReceipt(item.id, item.receiptFileName || "expense_bill.pdf")}
                                className="inline-flex items-center gap-1 text-[11px] text-amber-800 hover:text-amber-900 font-medium underline"
                              >
                                <Paperclip size={12} />
                                View
                              </button>
                            ) : (
                              <span className="text-stone-400">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==========================================
  // VIEW 2: Project Expense Dashboard Screen
  // ==========================================
  return (
    <div className="space-y-6">
      {exportError && <ErrorNotice message={exportError} />}
      {/* Top Project Navigation & Actions */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <Button
          variant="secondary"
          onClick={handleBackToProjects}
          className="text-xs h-9 px-3 flex items-center gap-1.5"
        >
          <ArrowLeft size={14} />
          Back to Projects
        </Button>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => handleExport("excel")}
            className="text-xs h-9 px-3 flex items-center gap-1.5"
          >
            <FileSpreadsheet size={14} />
            Export Excel
          </Button>
          <Button
            variant="secondary"
            onClick={() => handleExport("pdf")}
            className="text-xs h-9 px-3 flex items-center gap-1.5"
          >
            <FileText size={14} />
            Export PDF
          </Button>
        </div>
      </div>

      {/* Project Header Banner */}
      <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Badge value={project.status} />
          </div>
          <h1 className="text-2xl font-bold text-stone-900">{project.name}</h1>
          <p className="text-xs text-stone-500">
            Client: <span className="font-semibold text-stone-700">{project.clientName}</span>
            {project.agreedValuePaise > 0 && (
              <span> • Contract Value: <strong>{formatCurrencyInr(project.agreedValuePaise)}</strong></span>
            )}
          </p>
        </div>

        {/* Date Filter Controls */}
        <div className="flex flex-col sm:flex-row items-end sm:items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 bg-stone-100 p-1 rounded-lg border border-stone-200 text-xs">
            <button
              onClick={() => setPreset("ALL_TIME")}
              className={cn(
                "px-2.5 py-1 rounded font-medium transition-colors",
                preset === "ALL_TIME" ? "bg-white text-stone-900 shadow-sm font-semibold" : "text-stone-600 hover:text-stone-900"
              )}
            >
              All Time
            </button>
            <button
              onClick={() => setPreset("THIS_MONTH")}
              className={cn(
                "px-2.5 py-1 rounded font-medium transition-colors",
                preset === "THIS_MONTH" ? "bg-white text-stone-900 shadow-sm font-semibold" : "text-stone-600 hover:text-stone-900"
              )}
            >
              This Month
            </button>
            <button
              onClick={() => setPreset("LAST_MONTH")}
              className={cn(
                "px-2.5 py-1 rounded font-medium transition-colors",
                preset === "LAST_MONTH" ? "bg-white text-stone-900 shadow-sm font-semibold" : "text-stone-600 hover:text-stone-900"
              )}
            >
              Last Month
            </button>
            <button
              onClick={() => setPreset("THIS_YEAR")}
              className={cn(
                "px-2.5 py-1 rounded font-medium transition-colors",
                preset === "THIS_YEAR" ? "bg-white text-stone-900 shadow-sm font-semibold" : "text-stone-600 hover:text-stone-900"
              )}
            >
              This Year
            </button>
            <button
              onClick={() => setPreset("CUSTOM")}
              className={cn(
                "px-2.5 py-1 rounded font-medium transition-colors",
                preset === "CUSTOM" ? "bg-white text-stone-900 shadow-sm font-semibold" : "text-stone-600 hover:text-stone-900"
              )}
            >
              Custom
            </button>
          </div>

          {preset === "CUSTOM" && (
            <div className="flex items-center gap-2 mt-2 sm:mt-0">
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="px-2 py-1 border border-stone-200 rounded text-xs"
              />
              <span className="text-xs text-stone-400">to</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="px-2 py-1 border border-stone-200 rounded text-xs"
              />
            </div>
          )}
        </div>
      </div>

      {/* Top Summary Section Strip (5 Cards) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {/* Total Project Expenses */}
        <div className="bg-white p-5 rounded-xl border border-stone-200 shadow-sm space-y-2">
          <div className="flex justify-between items-start">
            <span className="text-xs font-semibold text-stone-500">Total Project Expenses</span>
            <span className="p-1.5 bg-stone-100 text-stone-700 rounded-lg">
              <ReceiptIndianRupee size={16} />
            </span>
          </div>
          <div>
            <div className="text-xl font-bold text-stone-900">
              {formatCurrencyInr(summary.totalProjectExpensesPaise)}
            </div>
            <div className="text-[11px] text-emerald-800 font-medium mt-0.5">
              {formatCurrencyInr(summary.totalSettledExpensesPaise ?? summary.totalPaidExpensesPaise)} settled
            </div>
          </div>
        </div>

        {/* Employee Salary Expenses */}
        <div className="bg-white p-5 rounded-xl border border-stone-200 shadow-sm space-y-2">
          <div className="flex justify-between items-start">
            <span className="text-xs font-semibold text-stone-500">Employee Salary</span>
            <span className="p-1.5 bg-amber-100 text-amber-900 rounded-lg">
              <Users size={16} />
            </span>
          </div>
          <div>
            <div className="text-xl font-bold text-amber-800">{formatCurrencyInr(summary.salaryExpensesPaise)}</div>
            <div className="text-[11px] text-stone-500 font-medium mt-0.5">
              Legacy project-coded salary
            </div>
          </div>
        </div>

        {/* Labour Wage Expenses */}
        <div className="bg-white p-5 rounded-xl border border-stone-200 shadow-sm space-y-2">
          <div className="flex justify-between items-start">
            <span className="text-xs font-semibold text-stone-500">Labour Wages</span>
            <span className="p-1.5 bg-sky-100 text-sky-800 rounded-lg">
              <HardHat size={16} />
            </span>
          </div>
          <div>
            <div className="text-xl font-bold text-stone-900">
              {formatCurrencyInr(summary.labourWageExpensesPaise)}
            </div>
            <div className="text-[11px] text-stone-500 font-medium mt-0.5">
              {categories.labour.labourerCount} labourers • {formatCurrencyInr(categories.labour.totalPaidCashPaise)} paid
            </div>
          </div>
        </div>

        {/* Material Expenses */}
        <div className="bg-white p-5 rounded-xl border border-stone-200 shadow-sm space-y-2">
          <div className="flex justify-between items-start">
            <span className="text-xs font-semibold text-stone-500">Material Expenses</span>
            <span className="p-1.5 bg-emerald-100 text-emerald-800 rounded-lg">
              <Building2 size={16} />
            </span>
          </div>
          <div>
            <div className="text-xl font-bold text-stone-900">
              {formatCurrencyInr(summary.materialExpensesPaise)}
            </div>
            <div className="text-[11px] text-stone-500 font-medium mt-0.5">
              {categories.materials.purchaseCount} purchases • {formatCurrencyInr(categories.materials.totalAmountPaidPaise)} paid
            </div>
          </div>
        </div>

        {/* Other Project Expenses */}
        <div className="bg-white p-5 rounded-xl border border-stone-200 shadow-sm space-y-2">
          <div className="flex justify-between items-start">
            <span className="text-xs font-semibold text-stone-500">Other Operating Costs</span>
            <span className="p-1.5 bg-purple-100 text-purple-800 rounded-lg">
              <CircleDollarSign size={16} />
            </span>
          </div>
          <div>
            <div className="text-xl font-bold text-stone-900">
              {formatCurrencyInr(summary.otherExpensesPaise)}
            </div>
            <div className="text-[11px] text-stone-500 font-medium mt-0.5">
              {categories.other.transactionCount} transactions • {formatCurrencyInr(categories.other.totalAmountPaidPaise)} paid
            </div>
          </div>
        </div>
      </div>

      {/* Section Divider */}
      <div className="pt-2">
        <h2 className="text-sm font-bold text-stone-800 uppercase tracking-wider">
          Expense Categories (Click card for detailed breakdown)
        </h2>
      </div>

      {/* 4 Clickable Expense Category Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Card 1: Employee Salary */}
        <div
          onClick={() => handleSelectCategory("salary")}
          className="group bg-white rounded-xl border border-stone-200 p-6 hover:border-amber-500 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between"
        >
          <div className="space-y-4">
            <div className="flex justify-between items-start">
              <div className="flex items-center gap-3">
                <span className="p-2.5 bg-amber-50 text-amber-900 rounded-xl border border-amber-200">
                  <Users size={22} />
                </span>
                <div>
                  <h3 className="text-base font-bold text-stone-900 group-hover:text-amber-800 transition-colors">
                    Employee Salary
                  </h3>
                  <p className="text-xs text-stone-500">
                    Assigned staff payroll and compensation
                  </p>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-900 border border-amber-200">
                Company-wide payroll
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Legacy Project Salary</span>
                <span className="text-sm font-bold text-amber-800">{formatCurrencyInr(summary.salaryExpensesPaise)}</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Assigned Staff</span>
                <span className="text-sm font-bold text-stone-900">{categories.salary.employeeCount} Employees</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Total Staff Paid</span>
                <span className="text-sm font-bold text-emerald-800">{formatCurrencyInr(categories.salary.totalPaidPaise)}</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Staff Outstanding</span>
                <span className="text-sm font-bold text-stone-700">{formatCurrencyInr(categories.salary.outstandingPaise)}</span>
              </div>
            </div>

            <p className="text-xs text-stone-400 italic">
              * Company-wide payroll is not partitioned across client projects. Click to view assigned staff & disbursements.
            </p>
          </div>

          <div className="pt-4 mt-4 border-t border-stone-100 flex justify-end">
            <span className="text-xs font-semibold text-amber-800 group-hover:translate-x-1 transition-transform inline-flex items-center gap-1">
              View Staff & Payroll Details
              <ChevronRight size={14} />
            </span>
          </div>
        </div>

        {/* Card 2: Labour Wages */}
        <div
          onClick={() => handleSelectCategory("labour")}
          className="group bg-white rounded-xl border border-stone-200 p-6 hover:border-amber-500 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between"
        >
          <div className="space-y-4">
            <div className="flex justify-between items-start">
              <div className="flex items-center gap-3">
                <span className="p-2.5 bg-sky-50 text-sky-800 rounded-xl border border-sky-200">
                  <HardHat size={22} />
                </span>
                <div>
                  <h3 className="text-base font-bold text-stone-900 group-hover:text-amber-800 transition-colors">
                    Labour Wages
                  </h3>
                  <p className="text-xs text-stone-500">
                    Daily attendance, overtime & settlement disbursements
                  </p>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-sky-100 text-sky-800 border border-sky-200">
                Direct Accrual
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Attributable Wages (Earned)</span>
                <span className="text-sm font-bold text-stone-900">{formatCurrencyInr(categories.labour.totalEarnedWagesPaise)}</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Labour Workforce</span>
                <span className="text-sm font-bold text-stone-900">{categories.labour.labourerCount} Labourers</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Total Wages Settled</span>
                <span className="text-sm font-bold text-emerald-800">{formatCurrencyInr(categories.labour.totalSettledWagesPaise)}</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Unpaid Wages Accrued</span>
                <span className="text-sm font-bold text-amber-800">{formatCurrencyInr(categories.labour.unpaidWagesPaise)}</span>
              </div>
            </div>

            <p className="text-xs text-stone-500">
              Tracks actual daily attendance records, half-day rates, overtime multipliers, and payout settlement receipts.
            </p>
          </div>

          <div className="pt-4 mt-4 border-t border-stone-100 flex justify-end">
            <span className="text-xs font-semibold text-amber-800 group-hover:translate-x-1 transition-transform inline-flex items-center gap-1">
              View Labour Attendance & Wages
              <ChevronRight size={14} />
            </span>
          </div>
        </div>

        {/* Card 3: Materials */}
        <div
          onClick={() => handleSelectCategory("materials")}
          className="group bg-white rounded-xl border border-stone-200 p-6 hover:border-amber-500 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between"
        >
          <div className="space-y-4">
            <div className="flex justify-between items-start">
              <div className="flex items-center gap-3">
                <span className="p-2.5 bg-emerald-50 text-emerald-800 rounded-xl border border-emerald-200">
                  <Building2 size={22} />
                </span>
                <div>
                  <h3 className="text-base font-bold text-stone-900 group-hover:text-amber-800 transition-colors">
                    Material Purchases
                  </h3>
                  <p className="text-xs text-stone-500">
                    Cement, steel, sand, aggregates, bricks & fixtures
                  </p>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                Direct Site Incurred
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Total Material Bills</span>
                <span className="text-sm font-bold text-stone-900">{formatCurrencyInr(categories.materials.totalMaterialExpensesPaise)}</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Recorded Purchases</span>
                <span className="text-sm font-bold text-stone-900">{categories.materials.purchaseCount} Invoices</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Amount Paid</span>
                <span className="text-sm font-bold text-emerald-800">{formatCurrencyInr(categories.materials.totalAmountPaidPaise)}</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Outstanding Payables</span>
                <span className="text-sm font-bold text-amber-800">{formatCurrencyInr(categories.materials.outstandingAmountPaise)}</span>
              </div>
            </div>

            <p className="text-xs text-stone-500">
              Direct supplier invoices, procurement bills, delivery receipts, and vendor liability statuses.
            </p>
          </div>

          <div className="pt-4 mt-4 border-t border-stone-100 flex justify-end">
            <span className="text-xs font-semibold text-amber-800 group-hover:translate-x-1 transition-transform inline-flex items-center gap-1">
              View Material Purchases
              <ChevronRight size={14} />
            </span>
          </div>
        </div>

        {/* Card 4: Other Expenses */}
        <div
          onClick={() => handleSelectCategory("other")}
          className="group bg-white rounded-xl border border-stone-200 p-6 hover:border-amber-500 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between"
        >
          <div className="space-y-4">
            <div className="flex justify-between items-start">
              <div className="flex items-center gap-3">
                <span className="p-2.5 bg-purple-50 text-purple-800 rounded-xl border border-purple-200">
                  <CircleDollarSign size={22} />
                </span>
                <div>
                  <h3 className="text-base font-bold text-stone-900 group-hover:text-amber-800 transition-colors">
                    Other Operating Expenses
                  </h3>
                  <p className="text-xs text-stone-500">
                    Transportation, equipment rentals, site power & vendor costs
                  </p>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-purple-100 text-purple-800 border border-purple-200">
                Site Operations
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Total Other Expenses</span>
                <span className="text-sm font-bold text-stone-900">{formatCurrencyInr(categories.other.totalOtherExpensesPaise)}</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Transactions</span>
                <span className="text-sm font-bold text-stone-900">{categories.other.transactionCount} Entries</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Amount Paid</span>
                <span className="text-sm font-bold text-emerald-800">{formatCurrencyInr(categories.other.totalAmountPaidPaise)}</span>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-100">
                <span className="text-[11px] text-stone-500 block">Outstanding</span>
                <span className="text-sm font-bold text-amber-800">{formatCurrencyInr(categories.other.outstandingAmountPaise)}</span>
              </div>
            </div>

            {categories.other.subcategories.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {categories.other.subcategories.slice(0, 4).map((sub) => (
                  <span
                    key={sub.category}
                    className="px-2 py-0.5 rounded text-[10px] bg-stone-100 text-stone-700 border border-stone-200"
                  >
                    {sub.label}: {formatCurrencyInr(sub.amountPaise)}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="pt-4 mt-4 border-t border-stone-100 flex justify-end">
            <span className="text-xs font-semibold text-amber-800 group-hover:translate-x-1 transition-transform inline-flex items-center gap-1">
              View Other Operating Expenses
              <ChevronRight size={14} />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

