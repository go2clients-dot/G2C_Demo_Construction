import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  BarChart3,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CircleDollarSign,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Info,
  Receipt,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
  Truck,
  Users,
  Wallet,
  X,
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
import { Badge, Button, Card, EmptyState, ErrorNotice, Input } from "../components/ui";
import { api } from "../lib/api";
import { exportToExcel, exportToPdf } from "../lib/export";
import { cn } from "../lib/utils";

type TabKey =
  | "overview"
  | "projects"
  | "labour"
  | "vendors"
  | "reimbursements"
  | "transfers"
  | "reconciliation"
  | "client-payments"
  | "expenses"
  | "cash-flow";

interface DashboardSummary {
  period: {
    preset: DateRangePreset;
    startDate: string;
    endDate: string;
  };
  totalReceivedPaise: number;
  totalSpentPaise: number;
  netCashFlowPaise: number;
  activeProjectsCount: number;
  projectSpentPaise: number;
  generalCompanySpentPaise: number;
  isCompanyWide: boolean;

  moneyReceived?: {
    totalReceivedPaise: number;
  };
  internalTransfers?: {
    totalTransferredPaise: number;
    confirmedTransfersCount: number;
    pendingTransfersPaise: number;
    pendingTransfersCount: number;
  };
  expensesIncurred?: {
    totalExpensesIncurredPaise: number;
    directExpensesPaise: number;
    personalExpensesPaise: number;
    unpaidVendorBillsPaise: number;
  };
  actualCashPaid?: {
    totalActualCashPaidPaise: number;
    directExpensesPaidPaise: number;
    labourPaymentsPaidPaise: number;
    vendorPaymentsPaidPaise: number;
    reimbursementPaymentsPaidPaise: number;
  };
  outstandingLiabilities?: {
    totalLiabilitiesPaise: number;
    unpaidLabourWagesPaise: number;
    unpaidVendorLiabilitiesPaise: number;
    outstandingSupervisorReimbursementsPaise: number;
  };
  moneyAvailable?: {
    totalAvailableFundsPaise: number;
    totalReservedFundsPaise: number;
    accounts: Array<{
      id: string;
      name: string;
      holderType: string;
      projectId: string | null;
      projectName: string | null;
      projectCode: string | null;
      holderName: string;
      holderRole: string | null;
      availablePaise: number;
      reservedPaise: number;
    }>;
  };
  labourSummary?: {
    totalEarnedWagesPaise: number;
    totalPaidCashPaise: number;
    totalSettledWagesPaise: number;
    totalAdvancesOutstandingPaise: number;
    unpaidWagesPaise: number;
  };
  vendorSummary?: {
    totalIncurredPaise: number;
    totalPaidPaise: number;
    outstandingLiabilitiesPaise: number;
  };
  reimbursementSummary?: {
    totalPersonalExpensesPaise: number;
    totalReimbursedPaise: number;
    outstandingReimbursementsPaise: number;
  };
}

interface ClientPaymentsReportData {
  summary: {
    totalReceivedInPeriodPaise: number;
    totalLifetimeReceivedPaise: number;
    totalOutstandingBalancePaise: number;
  };
  breakdown: Array<{
    projectId: string;
    projectCode: string;
    projectName: string;
    clientName: string;
    agreedValuePaise: number;
    receivedInPeriodPaise: number;
    lifetimeReceivedPaise: number;
    outstandingBalancePaise: number;
  }>;
  transactions: {
    items: Array<{
      id: string;
      paymentDate: string;
      projectId: string;
      projectName: string;
      projectCode: string;
      clientId: string;
      clientName: string;
      amountPaise: number;
      paymentMode: string;
      transactionReference: string;
      notes: string;
      status: string;
      submittedByName: string;
      createdAt: string;
    }>;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

interface ExpensesReportData {
  summary: {
    totalSpentPaise: number;
    totalIncurredPaise?: number;
    totalSettledPaise?: number;
    totalOutstandingPaise?: number;
    categoryCount: number;
  };
  categoryBreakdown: Array<{
    category: string;
    categoryLabel: string;
    amountPaise: number;
    settledPaise?: number;
    outstandingPaise?: number;
    transactionCount: number;
    percentageOfTotal: number;
  }>;
  projectBreakdown: Array<{
    projectId: string | null;
    projectCode: string | null;
    projectName: string;
    agreedValuePaise: number;
    receivedInPeriodPaise: number;
    spentInPeriodPaise: number;
    netCashFlowPaise: number;
  }>;
  transactions: {
    items: Array<{
      id: string;
      expenseDate: string;
      projectId: string | null;
      projectName: string;
      projectCode: string | null;
      payeeName: string | null;
      category: string;
      categoryLabel: string;
      description: string;
      amountPaise: number;
      paymentStatus: string;
      reference: string;
      createdByName: string;
      createdAt: string;
    }>;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

interface CompanyCashFlowData {
  summary: {
    totalReceivedPaise: number;
    totalSpentPaise: number;
    companyFundingPaise?: number;
    salaryAdvancesPaidPaise?: number;
    labourAdvancesPaidPaise?: number;
    salaryAdvancesRecoveredPaise?: number;
    salaryAdvancesOutstandingPaise?: number;
    netCashFlowPaise: number;
    openingBalanceAvailable: boolean;
    openingBalanceStatus: string;
    openingBalanceMessage: string;
  };
  timeline: Array<{
    date: string;
    inflowPaise: number;
    outflowPaise: number;
    netCashFlowPaise: number;
  }>;
  movements: Array<{
    id: string;
    date: string;
    direction: "INFLOW" | "OUTFLOW" | "FUNDING";
    type: string;
    amountPaise: number;
    description: string;
    projectCode?: string;
    counterparty: string;
  }>;
}

interface ProjectFinancialDetailsData {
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
  departmentBreakdown?: Array<{
    departmentName: string;
    departmentCode: string;
    amountPaise: number;
    transactionCount: number;
    percentageOfTotal: number;
  }>;
  expenseTypeBreakdown?: Array<{
    expenseTypeName: string;
    expenseTypeCode: string;
    amountPaise: number;
    transactionCount: number;
    percentageOfTotal: number;
  }>;
  stageBreakdown?: Array<{
    stageName: string;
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
  labourSummary?: {
    totalEarnedWagesPaise: number;
    totalPaidCashPaise: number;
    totalSettledWagesPaise: number;
    totalAdvancesOutstandingPaise: number;
    unpaidWagesPaise: number;
  };
  vendorSummary?: {
    totalIncurredPaise: number;
    totalPaidPaise: number;
    outstandingLiabilitiesPaise: number;
  };
  reimbursementSummary?: {
    totalPersonalExpensesPaise: number;
    totalReimbursedPaise: number;
    outstandingReimbursementsPaise: number;
  };
  funds?: {
    totalAvailableFundsPaise: number;
    totalReservedFundsPaise: number;
    accounts: Array<{
      id: string;
      name: string;
      holderType: string;
      holderName: string;
      holderRole: string;
      availablePaise: number;
      reservedPaise: number;
    }>;
  };
  transfers?: Array<any>;
  unifiedTransactions?: Array<any>;
}

interface LabourReportData {
  summary: {
    totalLabourers: number;
    totalEarnedWagesPaise: number;
    totalPaidCashPaise: number;
    totalSettledWagesPaise: number;
    totalAdvancesOutstandingPaise: number;
    totalUnsettledWagesPaise: number;
    totalNetPayablePaise: number;
  };
  items: Array<{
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
    attendanceDays: number;
    totalEarnedWagesPaise: number;
    totalBaseWagesPaise: number;
    totalOvertimeWagesPaise: number;
    totalSettledWagesPaise: number;
    totalPaidCashPaise: number;
    totalAdvanceDeductionsPaise: number;
    outstandingAdvancePaise: number;
    unsettledWagesPaise: number;
    netPayablePaise: number;
    lastPaymentDate: string | null;
  }>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface VendorReportData {
  summary: {
    totalVendors: number;
    totalIncurredPaise: number;
    totalPaidPaise: number;
    totalOutstandingLiabilitiesPaise: number;
  };
  items: Array<{
    vendorId: string;
    vendorName: string;
    vendorType: string;
    contactPerson: string | null;
    phone: string | null;
    email: string | null;
    isActive: boolean;
    totalIncurredPaise: number;
    totalPaidPaise: number;
    outstandingLiabilitiesPaise: number;
    totalBillsCount: number;
  }>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface ReimbursementsReportData {
  summary: {
    totalClaimsCount: number;
    totalClaimedPaise: number;
    totalReimbursedPaise: number;
    totalOutstandingLiabilityPaise: number;
  };
  items: Array<{
    id: string;
    projectId: string;
    projectName: string;
    projectCode: string;
    requesterUserId: string;
    supervisorName: string;
    category: string;
    description: string;
    amountPaise: number;
    amountReimbursedPaise: number;
    remainingLiabilityPaise: number;
    expenseDate: string;
    status: string;
    reimbursementStatus: string;
    reviewRemarks: string | null;
    createdAt: string;
  }>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface TransfersReportData {
  summary: {
    totalTransfersCount: number;
    totalConfirmedPaise: number;
    confirmedCount: number;
    totalPendingPaise: number;
    pendingCount: number;
  };
  items: Array<{
    id: string;
    projectId: string;
    projectName: string;
    projectCode: string;
    fromAccountId: string;
    fromAccountName: string;
    toAccountId: string;
    toAccountName: string;
    amountPaise: number;
    transferDate: string;
    paymentMode: string;
    reference: string;
    notes: string;
    transferType: string;
    status: string;
    initiatedByName: string;
    decidedByName: string | null;
    createdAt: string;
  }>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface ReconciliationReportData {
  isReconciled: boolean;
  summary: {
    totalReceivedPaise: number;
    totalActualCashPaidPaise: number;
    totalAvailableFundsPaise: number;
    totalReservedFundsPaise: number;
    totalAccountBalancesPaise: number;
    totalLiabilitiesPaise: number;
    checksPassedCount: number;
    checksTotalCount: number;
  };
  checks: Array<{
    checkKey: string;
    name: string;
    expectedPaise: number;
    actualPaise: number;
    differencePaise: number;
    status: "PASS" | "FAIL";
    notes: string;
  }>;
  accountReconciliations: Array<{
    id: string;
    name: string;
    holderType: string;
    holderName: string;
    projectName: string;
    projectCode: string;
    availablePaise: number;
    reservedPaise: number;
    totalBalancePaise: number;
    totalCreditsPaise: number;
    totalDebitsPaise: number;
    netLedgerPaise: number;
    differencePaise: number;
    isReconciled: boolean;
  }>;
  timestamp: string;
}

export function FinancialReportsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();

  // URL state sync
  const initialPreset = (searchParams.get("preset") as DateRangePreset) || "THIS_MONTH";
  const initialStart = searchParams.get("startDate");
  const initialEnd = searchParams.get("endDate");
  const initialTab = (searchParams.get("tab") as TabKey) || "overview";
  const initialProjectId = searchParams.get("projectId") || null;

  const [preset, setPreset] = useState<DateRangePreset>(initialPreset);
  const [customStart, setCustomStart] = useState<string>(initialStart || "");
  const [customEnd, setCustomEnd] = useState<string>(initialEnd || "");
  const [activeTab, setActiveTab] = useState<TabKey>(initialTab);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialProjectId);

  // Computed date range
  const { startDate, endDate } = calculateDateRange(preset, customStart, customEnd);

  // Data states
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [clientPayments, setClientPayments] = useState<ClientPaymentsReportData | null>(null);
  const [expenses, setExpenses] = useState<ExpensesReportData | null>(null);
  const [cashFlow, setCashFlow] = useState<CompanyCashFlowData | null>(null);
  const [projectDetails, setProjectDetails] = useState<ProjectFinancialDetailsData | null>(null);

  // Drilldown subtab inside Project Details
  const [projectSubTab, setProjectSubTab] = useState<
    "overview" | "departments" | "stages" | "labour" | "vendors" | "reimbursements" | "funds" | "payments" | "expenses" | "cashflow" | "transactions"
  >("overview");

  // Filtering inside subviews
  const [paymentsPage, setPaymentsPage] = useState(1);
  const [expensesPage, setExpensesPage] = useState(1);
  const [selectedExpenseCategory, setSelectedExpenseCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  // Phase 9 Dedicated Reports States
  const [labourReport, setLabourReport] = useState<LabourReportData | null>(null);
  const [labourPage, setLabourPage] = useState(1);
  const [vendorReport, setVendorReport] = useState<VendorReportData | null>(null);
  const [vendorPage, setVendorPage] = useState(1);
  const [reimbursementReport, setReimbursementReport] = useState<ReimbursementsReportData | null>(null);
  const [reimbursementPage, setReimbursementPage] = useState(1);
  const [transfersReport, setTransfersReport] = useState<TransfersReportData | null>(null);
  const [transfersPage, setTransfersPage] = useState(1);
  const [reconciliationReport, setReconciliationReport] = useState<ReconciliationReportData | null>(null);

  // Sync params to URL
  const updateDateFilter = (newPreset: DateRangePreset, start?: string, end?: string) => {
    setPreset(newPreset);
    if (newPreset === "CUSTOM" && start && end) {
      setCustomStart(start);
      setCustomEnd(end);
    }
    const params = new URLSearchParams(searchParams);
    params.set("preset", newPreset);
    if (newPreset === "CUSTOM" && start && end) {
      params.set("startDate", start);
      params.set("endDate", end);
    } else {
      params.delete("startDate");
      params.delete("endDate");
    }
    setSearchParams(params);
  };

  const switchTab = (tab: TabKey) => {
    setActiveTab(tab);
    const params = new URLSearchParams(searchParams);
    params.set("tab", tab);
    setSearchParams(params);
  };

  const openProjectDrilldown = (projectId: string) => {
    setSelectedProjectId(projectId);
    setProjectSubTab("overview");
    const params = new URLSearchParams(searchParams);
    params.set("projectId", projectId);
    setSearchParams(params);
  };

  const closeProjectDrilldown = () => {
    setSelectedProjectId(null);
    setProjectDetails(null);
    const params = new URLSearchParams(searchParams);
    params.delete("projectId");
    setSearchParams(params);
  };

  // Fetch report data
  const fetchData = async () => {
    setLoading(true);
    setError("");
    const query = `?preset=${preset}&startDate=${startDate}&endDate=${endDate}`;

    try {
      const include = (tab: TabKey) => activeTab === "overview" || activeTab === tab;
      const catFilter = selectedExpenseCategory ? `&category=${selectedExpenseCategory}` : "";
      const [summaryRes, payRes, expRes, cfRes, labRes, venRes, rmbRes, trfRes, recRes, pdRes] = await Promise.all([
        api<DashboardSummary>(`/reports/summary${query}`),
        include("client-payments") ? api<ClientPaymentsReportData>(`/reports/client-payments${query}&page=${paymentsPage}&pageSize=20`) : Promise.resolve(undefined),
        include("expenses") ? api<ExpensesReportData>(`/reports/expenses${query}&page=${expensesPage}&pageSize=20${catFilter}`) : Promise.resolve(undefined),
        include("cash-flow") ? api<CompanyCashFlowData>(`/reports/company-cash-flow${query}`) : Promise.resolve(undefined),
        include("labour") ? api<LabourReportData>(`/reports/labour${query}&page=${labourPage}&pageSize=20`) : Promise.resolve(undefined),
        include("vendors") ? api<VendorReportData>(`/reports/vendors${query}&page=${vendorPage}&pageSize=20`) : Promise.resolve(undefined),
        include("reimbursements") ? api<ReimbursementsReportData>(`/reports/reimbursements${query}&page=${reimbursementPage}&pageSize=20`) : Promise.resolve(undefined),
        include("transfers") ? api<TransfersReportData>(`/reports/transfers${query}&page=${transfersPage}&pageSize=20`) : Promise.resolve(undefined),
        include("reconciliation") ? api<ReconciliationReportData>("/reports/reconciliation") : Promise.resolve(undefined),
        selectedProjectId ? api<ProjectFinancialDetailsData>(`/reports/projects/${selectedProjectId}${query}`) : Promise.resolve(undefined),
      ]);
      setSummary(summaryRes);
      if (payRes) setClientPayments(payRes);
      if (expRes) setExpenses(expRes);
      if (cfRes) setCashFlow(cfRes);
      if (labRes) setLabourReport(labRes);
      if (venRes) setVendorReport(venRes);
      if (rmbRes) setReimbursementReport(rmbRes);
      if (trfRes) setTransfersReport(trfRes);
      if (recRes) setReconciliationReport(recRes);
      if (pdRes) setProjectDetails(pdRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load financial reports");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData();
  }, [
    preset,
    startDate,
    endDate,
    activeTab,
    selectedProjectId,
    paymentsPage,
    expensesPage,
    selectedExpenseCategory,
    labourPage,
    vendorPage,
    reimbursementPage,
    transfersPage,
  ]);

  const dateRangeDisplay = `${startDate} to ${endDate}`;

  // Export handlers
  const handleExportSummaryExcel = () => {
    if (!summary) return;
    void exportToExcel({
      reportTitle: "Company Financial Summary",
      dateRangeText: dateRangeDisplay,
      summaryRows: [
        { label: "Total Received", value: formatCurrencyInr(summary.totalReceivedPaise) },
        { label: "Total Spent", value: formatCurrencyInr(summary.totalSpentPaise) },
        { label: "Net Operating Cash Flow", value: formatCurrencyInr(summary.netCashFlowPaise) },
        { label: "Active Projects Count", value: String(summary.activeProjectsCount) },
        { label: "Project Expenses Paid", value: formatCurrencyInr(summary.projectSpentPaise) },
        { label: "General Company Expenses", value: formatCurrencyInr(summary.generalCompanySpentPaise) },
      ],
      columns: [
        { header: "Metric", key: "metric" },
        { header: "Amount / Value", key: "value" },
      ],
      data: [
        { metric: "Total Client Collections Received", value: formatCurrencyInr(summary.totalReceivedPaise) },
        { metric: "Project Spending Paid", value: formatCurrencyInr(summary.projectSpentPaise) },
        { metric: "General Company Spending", value: formatCurrencyInr(summary.generalCompanySpentPaise) },
        { metric: "Total Expenses Paid", value: formatCurrencyInr(summary.totalSpentPaise) },
        { metric: "Net Operating Cash Flow", value: formatCurrencyInr(summary.netCashFlowPaise) },
        { metric: "Current Active Projects", value: summary.activeProjectsCount },
      ],
      filename: `Financial_Summary_${startDate}_${endDate}`,
    }).catch(() => setError("Could not export this report. Try again."));
  };

  const handleExportSummaryPdf = () => {
    if (!summary) return;
    void exportToPdf({
      reportTitle: "Company Financial Summary",
      dateRangeText: dateRangeDisplay,
      summaryRows: [
        { label: "Total Received", value: formatCurrencyInr(summary.totalReceivedPaise) },
        { label: "Total Spent", value: formatCurrencyInr(summary.totalSpentPaise) },
        { label: "Net Operating Cash Flow", value: formatCurrencyInr(summary.netCashFlowPaise) },
        { label: "Active Projects", value: String(summary.activeProjectsCount) },
      ],
      columns: [
        { header: "Financial Indicator", key: "metric" },
        { header: "Value (INR)", key: "value" },
      ],
      data: [
        { metric: "Total Client Collections Received", value: formatCurrencyInr(summary.totalReceivedPaise) },
        { metric: "Project Spending Paid", value: formatCurrencyInr(summary.projectSpentPaise) },
        { metric: "General Company Spending", value: formatCurrencyInr(summary.generalCompanySpentPaise) },
        { metric: "Total Expenses Paid", value: formatCurrencyInr(summary.totalSpentPaise) },
        { metric: "Net Operating Cash Flow", value: formatCurrencyInr(summary.netCashFlowPaise) },
      ],
      filename: `Financial_Summary_${startDate}_${endDate}`,
    }).catch(() => setError("Could not export this report. Try again."));
  };

  const handleExportClientPaymentsExcel = () => {
    if (!clientPayments) return;
    void exportToExcel({
      reportTitle: "Client Payments & Collections Report",
      dateRangeText: dateRangeDisplay,
      summaryRows: [
        { label: "Total Received in Period", value: formatCurrencyInr(clientPayments.summary.totalReceivedInPeriodPaise) },
        { label: "Lifetime Received", value: formatCurrencyInr(clientPayments.summary.totalLifetimeReceivedPaise) },
        { label: "Total Outstanding Balance", value: formatCurrencyInr(clientPayments.summary.totalOutstandingBalancePaise) },
      ],
      columns: [
        { header: "Project Name", key: "projectName" },
        { header: "Client Name", key: "clientName" },
        { header: "Contract Value", key: "agreedValuePaise", format: (v) => formatCurrencyInr(v) },
        { header: "Received in Period", key: "receivedInPeriodPaise", format: (v) => formatCurrencyInr(v) },
        { header: "Lifetime Received", key: "lifetimeReceivedPaise", format: (v) => formatCurrencyInr(v) },
        { header: "Outstanding Balance", key: "outstandingBalancePaise", format: (v) => formatCurrencyInr(v) },
      ],
      data: clientPayments.breakdown,
      filename: `Client_Payments_${startDate}_${endDate}`,
    }).catch(() => setError("Could not export this report. Try again."));
  };

  const handleExportClientPaymentsPdf = () => {
    if (!clientPayments) return;
    void exportToPdf({
      reportTitle: "Client Payments & Collections Report",
      dateRangeText: dateRangeDisplay,
      summaryRows: [
        { label: "Received in Period", value: formatCurrencyInr(clientPayments.summary.totalReceivedInPeriodPaise) },
        { label: "Lifetime Received", value: formatCurrencyInr(clientPayments.summary.totalLifetimeReceivedPaise) },
        { label: "Total Outstanding", value: formatCurrencyInr(clientPayments.summary.totalOutstandingBalancePaise) },
      ],
      columns: [
        { header: "Project", key: "projectName" },
        { header: "Client", key: "clientName" },
        { header: "Contract (INR)", key: "agreedValuePaise", format: (v) => formatCurrencyInr(v) },
        { header: "Period Received", key: "receivedInPeriodPaise", format: (v) => formatCurrencyInr(v) },
        { header: "Outstanding", key: "outstandingBalancePaise", format: (v) => formatCurrencyInr(v) },
      ],
      data: clientPayments.breakdown,
      filename: `Client_Payments_${startDate}_${endDate}`,
    }).catch(() => setError("Could not export this report. Try again."));
  };

  const exportExpenses = (format: "excel" | "pdf") => {
    if (!expenses) return;
    const incurred = expenses.summary.totalIncurredPaise;
    const totals = incurred === undefined
      ? [{ label:"Total Spent",value:formatCurrencyInr(expenses.summary.totalSpentPaise) }]
      : [
        { label:"Total Expenses",value:formatCurrencyInr(incurred) },
        { label:"Total Settled",value:formatCurrencyInr(expenses.summary.totalSettledPaise ?? 0) },
        { label:"Total Outstanding",value:formatCurrencyInr(expenses.summary.totalOutstandingPaise ?? 0) },
      ];
    void (format === "excel" ? exportToExcel : exportToPdf)({
      reportTitle:"Expenses Breakdown Report",dateRangeText:dateRangeDisplay,summaryRows:totals,
      columns:[
        {header:"Expense Category",key:"categoryLabel"},
        {header:incurred === undefined ? "Amount Paid" : "Incurred",key:"amountPaise",format:formatCurrencyInr},
        ...(incurred === undefined ? [] : [
          {header:"Settled",key:"settledPaise",format:formatCurrencyInr},
          {header:"Outstanding",key:"outstandingPaise",format:formatCurrencyInr},
        ]),
        {header:"Records",key:"transactionCount"},
        {header:"Share",key:"percentageOfTotal",format:value => `${Number(value).toFixed(1)}%`},
      ],
      data:expenses.categoryBreakdown,filename:`Expense_Breakdown_${startDate}_${endDate}`,
    }).catch(() => setError("Could not export this report. Try again."));
  };

  return (
    <div className="space-y-6">
      {/* Page Title & Date Range Filter Toolbar */}
      <div className="flex flex-col gap-4 border-b border-[#E5EAF2] pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">Financial Reports</h1>
            <span className="rounded-full bg-[#16A085]/10 px-2.5 py-0.5 text-xs font-semibold text-[#16A085] ring-1 ring-[#16A085]/20">
              Audited
            </span>
          </div>
        </div>

        {/* Date Filter Bar */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-[#E5EAF2] bg-white p-1 text-xs shadow-xs">
            {(["TODAY", "THIS_WEEK", "THIS_MONTH", "CUSTOM"] as DateRangePreset[]).map((p) => {
              const labels: Record<DateRangePreset, string> = {
                TODAY: "Today",
                THIS_WEEK: "This Week",
                THIS_MONTH: "This Month",
                LAST_MONTH: "Last Month",
                THIS_YEAR: "This Year",
                ALL_TIME: "All Time",
                CUSTOM: "Custom Range",
              };
              return (
                <button
                  key={p}
                  onClick={() => updateDateFilter(p)}
                  className={cn(
                    "rounded-lg px-3 py-1.5 font-semibold transition-all",
                    preset === p
                      ? "bg-[#345CF4] text-white shadow-xs"
                      : "text-[#69768B] hover:text-[#17243B] hover:bg-[#F5F7FB]",
                  )}
                >
                  {labels[p]}
                </button>
              );
            })}
          </div>

          <Button
            variant="secondary"
            className="h-9 px-3 text-xs"
            onClick={() => void fetchData()}
            title="Refresh financial data"
          >
            <RefreshCw size={14} className={cn(loading && "animate-spin")} />
          </Button>
        </div>
      </div>

      {/* Custom Date Range Picker inputs when CUSTOM is active */}
      {preset === "CUSTOM" && (
        <Card className="flex flex-wrap items-center gap-4 border-stone-200 bg-stone-50 p-4">
          <div className="flex items-center gap-2">
            <Calendar size={16} className="text-stone-500" />
            <span className="text-xs font-medium text-stone-700">Custom Date Range:</span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={customStart || startDate}
              onChange={(e) => setCustomStart(e.target.value)}
              className="h-9 rounded-md border border-stone-300 bg-white px-3 text-xs text-stone-800 focus:border-stone-600 focus:outline-none"
            />
            <span className="text-xs text-stone-500">to</span>
            <input
              type="date"
              value={customEnd || endDate}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="h-9 rounded-md border border-stone-300 bg-white px-3 text-xs text-stone-800 focus:border-stone-600 focus:outline-none"
            />
          </div>
          <Button
            variant="primary"
            className="h-9 px-3 text-xs"
            onClick={() => updateDateFilter("CUSTOM", customStart || startDate, customEnd || endDate)}
          >
            Apply Range
          </Button>
          {customStart && customEnd && customStart > customEnd && (
            <span className="text-xs text-red-600">Start date must be on or before end date</span>
          )}
        </Card>
      )}

      {error && <ErrorNotice message={error} />}

      {/* FOUR SUMMARY CARDS (Section 5) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* Card 1 — Total Received */}
        <button
          onClick={() => switchTab("client-payments")}
          className="text-left group transition-transform focus:outline-none"
        >
          <Card className="h-full border-stone-200 p-5 transition-all group-hover:border-stone-400 group-hover:shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Total Received
              </span>
              <div className="grid h-8 w-8 place-items-center rounded-md bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200 group-hover:bg-emerald-100">
                <ArrowDownLeft size={17} />
              </div>
            </div>
            <p className="mt-3 text-2xl font-bold tracking-tight text-stone-900">
              {summary ? formatCurrencyInr(summary.totalReceivedPaise) : "₹0"}
            </p>
            <p className="mt-1 text-xs text-stone-500 flex items-center gap-1">
              Confirmed collections in period
              <ChevronRight size={12} className="opacity-0 group-hover:opacity-100 transition-opacity" />
            </p>
          </Card>
        </button>

        {/* Card 2 — Total Spent */}
        <button
          onClick={() => switchTab("expenses")}
          className="text-left group transition-transform focus:outline-none"
        >
          <Card className="h-full border-stone-200 p-5 transition-all group-hover:border-stone-400 group-hover:shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Total Spent
              </span>
              <div className="grid h-8 w-8 place-items-center rounded-md bg-amber-50 text-amber-800 ring-1 ring-amber-200 group-hover:bg-amber-100">
                <ArrowUpRight size={17} />
              </div>
            </div>
            <p className="mt-3 text-2xl font-bold tracking-tight text-stone-900">
              {summary ? formatCurrencyInr(summary.totalSpentPaise) : "₹0"}
            </p>
            <p className="mt-1 text-xs text-stone-500 flex items-center gap-1">
              Paid project & company expenses
              <ChevronRight size={12} className="opacity-0 group-hover:opacity-100 transition-opacity" />
            </p>
          </Card>
        </button>

        {/* Card 3 — Net Cash Flow */}
        <button
          onClick={() => switchTab("cash-flow")}
          className="text-left group transition-transform focus:outline-none"
        >
          <Card className="h-full border-stone-200 p-5 transition-all group-hover:border-stone-400 group-hover:shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Net Cash Flow
              </span>
              <div
                className={cn(
                  "grid h-8 w-8 place-items-center rounded-md ring-1 group-hover:opacity-90",
                  (summary?.netCashFlowPaise ?? 0) >= 0
                    ? "bg-emerald-50 text-emerald-800 ring-emerald-200"
                    : "bg-red-50 text-red-800 ring-red-200",
                )}
              >
                {(summary?.netCashFlowPaise ?? 0) >= 0 ? (
                  <TrendingUp size={17} />
                ) : (
                  <TrendingDown size={17} />
                )}
              </div>
            </div>
            <p
              className={cn(
                "mt-3 text-2xl font-bold tracking-tight",
                (summary?.netCashFlowPaise ?? 0) >= 0 ? "text-emerald-800" : "text-red-700",
              )}
            >
              {summary ? formatCurrencyInr(summary.netCashFlowPaise) : "₹0"}
            </p>
            <p className="mt-1 text-xs text-stone-500 flex items-center gap-1">
              Net operating cash movement
              <ChevronRight size={12} className="opacity-0 group-hover:opacity-100 transition-opacity" />
            </p>
          </Card>
        </button>

        {/* Card 4 — Active Projects */}
        <button
          onClick={() => switchTab("projects")}
          className="text-left group transition-transform focus:outline-none"
        >
          <Card className="h-full border-stone-200 p-5 transition-all group-hover:border-stone-400 group-hover:shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Active Projects
              </span>
              <div className="grid h-8 w-8 place-items-center rounded-md bg-stone-100 text-stone-700 ring-1 ring-stone-200 group-hover:bg-stone-200">
                <FolderKanban size={17} />
              </div>
            </div>
            <p className="mt-3 text-2xl font-bold tracking-tight text-stone-900">
              {summary ? summary.activeProjectsCount : "0"}
            </p>
            <p className="mt-1 text-xs text-stone-500 flex items-center gap-1">
              Current active project count
              <ChevronRight size={12} className="opacity-0 group-hover:opacity-100 transition-opacity" />
            </p>
          </Card>
        </button>
      </div>

      {/* NAVIGATION TABS */}
      <div className="flex flex-wrap items-center justify-between border-b border-stone-200">
        <nav className="flex space-x-1" aria-label="Tabs">
          {[
            { id: "overview", label: "Unified Financials", icon: BarChart3 },
            { id: "projects", label: "Project Financials", icon: Building2 },
            { id: "labour", label: "Labour Financials", icon: Users },
            { id: "vendors", label: "Vendor Payables", icon: Truck },
            { id: "reimbursements", label: "Supervisor Claims", icon: Wallet },
            { id: "transfers", label: "Fund Transfers", icon: ArrowLeftRight },
            { id: "reconciliation", label: "Ledger Reconciliation", icon: Scale },
            { id: "client-payments", label: "Client Inflows", icon: ArrowDownLeft },
            { id: "expenses", label: "Expenses Breakdown", icon: ArrowUpRight },
            { id: "cash-flow", label: "Company Cash Flow", icon: TrendingUp },
          ].map((t) => {
            const Icon = t.icon;
            const isActive = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => switchTab(t.id as TabKey)}
                className={cn(
                  "flex items-center gap-2 border-b-2 px-3 py-3 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap",
                  isActive
                    ? "border-stone-900 text-stone-900"
                    : "border-transparent text-stone-500 hover:border-stone-300 hover:text-stone-700",
                )}
              >
                <Icon size={16} />
                {t.label}
              </button>
            );
          })}
        </nav>

        {/* Global Export actions for the active view */}
        <div className="flex items-center gap-2 pb-2 sm:pb-0">
          <Button
            variant="secondary"
            className="h-8 gap-1.5 px-3 text-xs"
            onClick={() => {
              if (activeTab === "client-payments") handleExportClientPaymentsExcel();
              else if (activeTab === "expenses") exportExpenses("excel");
              else handleExportSummaryExcel();
            }}
          >
            <FileSpreadsheet size={14} /> Excel
          </Button>
          <Button
            variant="secondary"
            className="h-8 gap-1.5 px-3 text-xs"
            onClick={() => {
              if (activeTab === "client-payments") handleExportClientPaymentsPdf();
              else if (activeTab === "expenses") exportExpenses("pdf");
              else handleExportSummaryPdf();
            }}
          >
            <FileText size={14} /> PDF
          </Button>
        </div>
      </div>

      {/* TAB 1: FINANCIAL OVERVIEW */}
      {activeTab === "overview" && (
        <div className="space-y-6">
          {/* THE 6 CORE FINANCIAL PILLARS (Phase 9 Section 2) */}
          <div className="rounded-xl border border-stone-200 bg-white p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3">
              <div>
                <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-stone-800">
                  Six Core Financial Accounting Pillars
                </h3>
                <p className="text-xs text-stone-500">
                  Strictly differentiated accounting dimensions — no combined misleading totals ({dateRangeDisplay})
                </p>
              </div>
              <Badge value="Phase 9 Reconciled" className="bg-emerald-50 text-emerald-800 border-emerald-200 text-xs" />
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {/* Pillar 1: Money Received */}
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-emerald-900">
                    1. Money Received
                  </span>
                  <ArrowDownLeft size={16} className="text-emerald-700" />
                </div>
                <p className="mt-2 text-2xl font-bold text-emerald-950">
                  {formatCurrencyInr(summary?.moneyReceived?.totalReceivedPaise ?? summary?.totalReceivedPaise ?? 0)}
                </p>
                <p className="mt-1 text-xs text-emerald-700">
                  Project collections & client inflows
                </p>
              </div>

              {/* Pillar 2: Money Transferred Internally */}
              <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-blue-900">
                    2. Internal Transfers
                  </span>
                  <ArrowLeftRight size={16} className="text-blue-700" />
                </div>
                <p className="mt-2 text-2xl font-bold text-blue-950">
                  {formatCurrencyInr(summary?.internalTransfers?.totalTransferredPaise ?? 0)}
                </p>
                <p className="mt-1 text-xs text-blue-700">
                  Account-to-account moves (Net Impact = ₹0)
                </p>
              </div>

              {/* Pillar 3: Expenses Incurred */}
              <div className="rounded-lg border border-purple-200 bg-purple-50/40 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-purple-900">
                    3. Expenses Incurred
                  </span>
                  <Receipt size={16} className="text-purple-700" />
                </div>
                <p className="mt-2 text-2xl font-bold text-purple-950">
                  {formatCurrencyInr(summary?.expensesIncurred?.totalExpensesIncurredPaise ?? 0)}
                </p>
                <p className="mt-1 text-xs text-purple-700">
                  Accrued costs & liabilities incurred
                </p>
              </div>

              {/* Pillar 4: Money Actually Paid Out */}
              <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-amber-900">
                    4. Money Actually Paid Out
                  </span>
                  <ArrowUpRight size={16} className="text-amber-700" />
                </div>
                <p className="mt-2 text-2xl font-bold text-amber-950">
                  {formatCurrencyInr(summary?.actualCashPaid?.totalActualCashPaidPaise ?? summary?.totalSpentPaise ?? 0)}
                </p>
                <p className="mt-1 text-xs text-amber-700">
                  Direct cash disbursements from company accounts
                </p>
              </div>

              {/* Pillar 5: Outstanding Liabilities */}
              <div className="rounded-lg border border-rose-200 bg-rose-50/40 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-rose-900">
                    5. Outstanding Liabilities
                  </span>
                  <AlertTriangle size={16} className="text-rose-700" />
                </div>
                <p className="mt-2 text-2xl font-bold text-rose-950">
                  {formatCurrencyInr(summary?.outstandingLiabilities?.totalLiabilitiesPaise ?? 0)}
                </p>
                <p className="mt-1 text-xs text-rose-700">
                  Wages ({formatCurrencyInr(summary?.outstandingLiabilities?.unpaidLabourWagesPaise ?? 0)}) + Vendors ({formatCurrencyInr(summary?.outstandingLiabilities?.unpaidVendorLiabilitiesPaise ?? 0)}) + Claims ({formatCurrencyInr(summary?.outstandingLiabilities?.outstandingSupervisorReimbursementsPaise ?? 0)})
                </p>
              </div>

              {/* Pillar 6: Money Available */}
              <div className="rounded-lg border border-stone-300 bg-stone-100/70 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-stone-900">
                    6. Money Available
                  </span>
                  <Wallet size={16} className="text-stone-700" />
                </div>
                <p className="mt-2 text-2xl font-bold text-stone-950">
                  {formatCurrencyInr(summary?.moneyAvailable?.totalAvailableFundsPaise ?? 0)}
                </p>
                <p className="mt-1 text-xs text-stone-600">
                  Liquid balance across {summary?.moneyAvailable?.accounts?.length ?? 0} bank & custody accounts
                </p>
              </div>
            </div>
          </div>

          {/* Custody Accounts Live Balances */}
          {summary?.moneyAvailable?.accounts && summary.moneyAvailable.accounts.length > 0 && (
            <Card className="p-0 overflow-hidden border-stone-200">
              <div className="border-b border-stone-200 px-5 py-3.5 bg-stone-50/60 flex items-center justify-between">
                <div>
                  <h4 className="font-semibold text-stone-900 text-xs sm:text-sm">Liquid Funds by Account & Holder</h4>
                  <p className="text-xs text-stone-500">Live balances in Company accounts, Site Engineers & Supervisors</p>
                </div>
                <Badge value={`${summary.moneyAvailable.accounts.length} Accounts Active`} className="text-xs" />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-stone-200 bg-stone-50 text-stone-500 font-semibold uppercase">
                    <tr>
                      <th className="px-5 py-2.5">Account / Holder</th>
                      <th className="px-5 py-2.5">Role</th>
                      <th className="px-5 py-2.5">Type</th>
                      <th className="px-5 py-2.5 text-right">Available Balance</th>
                      <th className="px-5 py-2.5 text-right">Reserved</th>
                      <th className="px-5 py-2.5 text-right">Total Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 text-stone-800">
                    {summary.moneyAvailable.accounts.map((acc) => (
                      <tr key={acc.id} className="hover:bg-stone-50/50">
                        <td className="px-5 py-2.5 font-medium text-stone-900">{acc.name} ({acc.holderName})</td>
                        <td className="px-5 py-2.5 text-stone-600">{acc.holderRole || "COMPANY"}</td>
                        <td className="px-5 py-2.5"><Badge value={acc.holderType} className="text-[10px]" /></td>
                        <td className="px-5 py-2.5 text-right font-semibold text-emerald-800">{formatCurrencyInr(acc.availablePaise)}</td>
                        <td className="px-5 py-2.5 text-right text-stone-500">{formatCurrencyInr(acc.reservedPaise)}</td>
                        <td className="px-5 py-2.5 text-right font-bold text-stone-900">{formatCurrencyInr(acc.availablePaise + acc.reservedPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {/* Project-wise Summary Table */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4 bg-stone-50/50">
              <div>
                <h3 className="font-semibold text-stone-900">Project-wise Financial Summary</h3>
                <p className="text-xs text-stone-500">
                  Performance across projects for the period {dateRangeDisplay}
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-5 py-3">Project</th>
                    <th className="px-5 py-3">Contract Value</th>
                    <th className="px-5 py-3">Received (Period)</th>
                    <th className="px-5 py-3">Spent (Period)</th>
                    <th className="px-5 py-3">Net Cash Flow</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {expenses?.projectBreakdown.map((p, idx) => (
                    <tr key={p.projectId ?? `comp-${idx}`} className="hover:bg-stone-50/80 transition-colors">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-900">{p.projectName}</div>
                      </td>
                      <td className="px-5 py-3.5 font-medium">
                        {p.agreedValuePaise > 0 ? formatCurrencyInr(p.agreedValuePaise) : "—"}
                      </td>
                      <td className="px-5 py-3.5 text-emerald-800 font-medium">
                        {formatCurrencyInr(p.receivedInPeriodPaise)}
                      </td>
                      <td className="px-5 py-3.5 text-stone-700">
                        {formatCurrencyInr(p.spentInPeriodPaise)}
                      </td>
                      <td className="px-5 py-3.5 font-medium">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1",
                            p.netCashFlowPaise >= 0 ? "text-emerald-800" : "text-red-700",
                          )}
                        >
                          {formatCurrencyInr(p.netCashFlowPaise)}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        {p.projectId ? (
                          <button
                            onClick={() => openProjectDrilldown(p.projectId!)}
                            className="text-xs font-medium text-stone-700 hover:text-stone-900 hover:underline"
                          >
                            View Details →
                          </button>
                        ) : (
                          <span className="text-xs text-stone-400">Company-wide</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {(!expenses?.projectBreakdown || expenses.projectBreakdown.length === 0) && (
                    <tr>
                      <td colSpan={6} className="px-5 py-8 text-center text-stone-500">
                        No financial records found for this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* TAB 2: CLIENT PAYMENT REPORT (Section 6) */}
      {activeTab === "client-payments" && (
        <div className="space-y-6">
          {/* Summary KPIs */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Period Collections
              </span>
              <p className="mt-2 text-2xl font-bold text-stone-900">
                {formatCurrencyInr(clientPayments?.summary.totalReceivedInPeriodPaise ?? 0)}
              </p>
              <p className="text-xs text-stone-500 mt-1">Confirmed receipts in {dateRangeDisplay}</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Lifetime Collections
              </span>
              <p className="mt-2 text-2xl font-bold text-stone-900">
                {formatCurrencyInr(clientPayments?.summary.totalLifetimeReceivedPaise ?? 0)}
              </p>
              <p className="text-xs text-stone-500 mt-1">Total collections since project inception</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Indicative Outstanding
              </span>
              <p className="mt-2 text-2xl font-bold text-amber-800">
                {formatCurrencyInr(clientPayments?.summary.totalOutstandingBalancePaise ?? 0)}
              </p>
              <p className="text-xs text-stone-500 mt-1">Total contract balance pending receipt</p>
            </Card>
          </div>

          {/* Project-wise client payments breakdown table */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50">
              <h3 className="font-semibold text-stone-900">Project-wise Client Payment Breakdown</h3>
              <p className="text-xs text-stone-500">
                Collections and contract receivables by project. Click any row to view full project financials.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-5 py-3">Project</th>
                    <th className="px-5 py-3">Client</th>
                    <th className="px-5 py-3">Contract Value</th>
                    <th className="px-5 py-3">Received This Period</th>
                    <th className="px-5 py-3">Lifetime Received</th>
                    <th className="px-5 py-3">Outstanding Contract</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {clientPayments?.breakdown.map((row) => (
                    <tr
                      key={row.projectId}
                      onClick={() => openProjectDrilldown(row.projectId)}
                      className="cursor-pointer hover:bg-stone-50 transition-colors"
                    >
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-900">{row.projectName}</div>
                      </td>
                      <td className="px-5 py-3.5 text-stone-700">{row.clientName}</td>
                      <td className="px-5 py-3.5 font-medium">{formatCurrencyInr(row.agreedValuePaise)}</td>
                      <td className="px-5 py-3.5 text-emerald-800 font-semibold">
                        {formatCurrencyInr(row.receivedInPeriodPaise)}
                      </td>
                      <td className="px-5 py-3.5">{formatCurrencyInr(row.lifetimeReceivedPaise)}</td>
                      <td className="px-5 py-3.5 font-medium text-amber-900">
                        {formatCurrencyInr(row.outstandingBalancePaise)}
                      </td>
                    </tr>
                  ))}
                  {(!clientPayments?.breakdown || clientPayments.breakdown.length === 0) && (
                    <tr>
                      <td colSpan={6} className="px-5 py-8 text-center text-stone-500">
                        No client payment records found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Chronological Payments Transaction History */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4 bg-stone-50/50">
              <div>
                <h3 className="font-semibold text-stone-900">Payment Transaction History</h3>
                <p className="text-xs text-stone-500">
                  Individual payments received during {dateRangeDisplay}
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-5 py-3">Date</th>
                    <th className="px-5 py-3">Project</th>
                    <th className="px-5 py-3">Client</th>
                    <th className="px-5 py-3">Amount</th>
                    <th className="px-5 py-3">Mode & Ref</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3">Recorded By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {clientPayments?.transactions.items.map((tx) => (
                    <tr key={tx.id} className="hover:bg-stone-50/50">
                      <td className="px-5 py-3.5 whitespace-nowrap text-stone-600">{tx.paymentDate}</td>
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-900">{tx.projectName}</div>
                      </td>
                      <td className="px-5 py-3.5 text-stone-700">{tx.clientName}</td>
                      <td className="px-5 py-3.5 font-semibold text-emerald-800 whitespace-nowrap">
                        {formatCurrencyInr(tx.amountPaise)}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="text-xs font-medium text-stone-800">{tx.paymentMode}</div>
                        {tx.transactionReference && (
                          <div className="text-xs text-stone-400">Ref: {tx.transactionReference}</div>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <Badge value={tx.status} />
                      </td>
                      <td className="px-5 py-3.5 text-xs text-stone-600">{tx.submittedByName || "System"}</td>
                    </tr>
                  ))}
                  {(!clientPayments?.transactions.items || clientPayments.transactions.items.length === 0) && (
                    <tr>
                      <td colSpan={7} className="px-5 py-8 text-center text-stone-500">
                        No transactions found in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {(clientPayments?.transactions.totalPages ?? 0) > 1 && (
              <div className="flex items-center justify-between border-t border-stone-200 px-5 py-3 text-xs text-stone-600">
                <span>
                  Showing page {paymentsPage} of {clientPayments?.transactions.totalPages}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    className="h-8 px-2.5 text-xs"
                    disabled={paymentsPage <= 1}
                    onClick={() => setPaymentsPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="secondary"
                    className="h-8 px-2.5 text-xs"
                    disabled={paymentsPage >= (clientPayments?.transactions.totalPages ?? 1)}
                    onClick={() => setPaymentsPage((p) => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 3: EXPENSE REPORT (Section 7) */}
      {activeTab === "expenses" && (
        <div className="space-y-6">
          {/* Section A: Overall Expense Breakdown by Category */}
          <div>
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-stone-900">Section A — Overall Expense Breakdown by Category</h3>
                <p className="text-xs text-stone-500">
                  {expenses?.summary.totalIncurredPaise === undefined ? "Total spending " : "Total incurred "}
                  {formatCurrencyInr(expenses?.summary.totalIncurredPaise ?? expenses?.summary.totalSpentPaise ?? 0)}
                </p>
              </div>
              {selectedExpenseCategory && (
                <button
                  onClick={() => setSelectedExpenseCategory(null)}
                  className="flex items-center gap-1 text-xs text-stone-500 hover:text-stone-900"
                >
                  <X size={14} /> Clear category filter
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {expenses?.categoryBreakdown.map((cat) => {
                const isSelected = selectedExpenseCategory === cat.category;
                return (
                  <button
                    key={cat.category}
                    onClick={() => setSelectedExpenseCategory(isSelected ? null : cat.category)}
                    className="text-left group focus:outline-none"
                  >
                    <Card
                      className={cn(
                        "p-4 transition-all border-stone-200",
                        isSelected
                          ? "border-stone-900 ring-2 ring-stone-900/10 bg-stone-50"
                          : "hover:border-stone-400 hover:shadow-xs",
                      )}
                    >
                      <div className="text-xs font-medium text-stone-500 truncate">{cat.categoryLabel}</div>
                      <div className="mt-1 text-lg font-bold text-stone-900">{formatCurrencyInr(cat.amountPaise)}</div>
                      <div className="mt-2 flex items-center justify-between text-xs text-stone-500">
                        <span>{cat.transactionCount} entries</span>
                        <span>{cat.percentageOfTotal.toFixed(1)}%</span>
                      </div>
                    </Card>
                  </button>
                );
              })}
              {(!expenses?.categoryBreakdown || expenses.categoryBreakdown.length === 0) && (
                <div className="col-span-full py-8 text-center text-sm text-stone-500">
                  No expense records found for this period.
                </div>
              )}
            </div>
          </div>

          {/* Section B: Project-wise Expenses */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50">
              <h3 className="font-semibold text-stone-900">Section B — Project-wise Spending & Cash Flow</h3>
              <p className="text-xs text-stone-500">
                Sum of project expenses + general company expenses strictly reconciles to total spent ({formatCurrencyInr(expenses?.summary.totalSpentPaise ?? 0)}).
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-5 py-3">Project / Entity</th>
                    <th className="px-5 py-3">Contract Value</th>
                    <th className="px-5 py-3">Amount Received (Period)</th>
                    <th className="px-5 py-3">Amount Spent (Period)</th>
                    <th className="px-5 py-3">Net Project Cash Flow</th>
                    <th className="px-5 py-3 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {expenses?.projectBreakdown.map((row, idx) => (
                    <tr
                      key={row.projectId ?? `comp-${idx}`}
                      className={cn(
                        "transition-colors",
                        row.projectId ? "cursor-pointer hover:bg-stone-50" : "bg-stone-50/40",
                      )}
                      onClick={() => row.projectId && openProjectDrilldown(row.projectId)}
                    >
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-900">{row.projectName}</div>
                      </td>
                      <td className="px-5 py-3.5 font-medium">
                        {row.agreedValuePaise > 0 ? formatCurrencyInr(row.agreedValuePaise) : "—"}
                      </td>
                      <td className="px-5 py-3.5 text-emerald-800 font-semibold">
                        {formatCurrencyInr(row.receivedInPeriodPaise)}
                      </td>
                      <td className="px-5 py-3.5 font-medium text-stone-800">
                        {formatCurrencyInr(row.spentInPeriodPaise)}
                      </td>
                      <td className="px-5 py-3.5 font-medium">
                        <span className={cn(row.netCashFlowPaise >= 0 ? "text-emerald-800" : "text-red-700")}>
                          {formatCurrencyInr(row.netCashFlowPaise)}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        {row.projectId ? (
                          <span className="text-xs font-medium text-stone-600 hover:text-stone-900">View →</span>
                        ) : (
                          <span className="text-xs text-stone-400">Non-project HQ</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Detailed Expense Transactions Table */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4 bg-stone-50/50">
              <div>
                <h3 className="font-semibold text-stone-900">
                  Expense Transactions {selectedExpenseCategory && `(${getCategoryDisplayName(selectedExpenseCategory)})`}
                </h3>
                <p className="text-xs text-stone-500">{expenses?.summary.totalIncurredPaise === undefined ? "Paid expenses in selected period" : "Expenses incurred in the selected period"}</p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-5 py-3">Date</th>
                    <th className="px-5 py-3">Project / HQ</th>
                    <th className="px-5 py-3">Payee / Vendor</th>
                    <th className="px-5 py-3">Category</th>
                    <th className="px-5 py-3">Description</th>
                    <th className="px-5 py-3">Amount</th>
                    <th className="px-5 py-3">Recorded By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {expenses?.transactions.items.map((tx) => (
                    <tr key={tx.id} className="hover:bg-stone-50/50">
                      <td className="px-5 py-3.5 whitespace-nowrap text-stone-600">{tx.expenseDate}</td>
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-900">{tx.projectName}</div>
                      </td>
                      <td className="px-5 py-3.5 text-stone-700">{tx.payeeName || "—"}</td>
                      <td className="px-5 py-3.5">
                        <span className="rounded bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700">
                          {tx.categoryLabel}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-stone-600 max-w-xs truncate">{tx.description}</td>
                      <td className="px-5 py-3.5 font-semibold text-stone-900 whitespace-nowrap">
                        {formatCurrencyInr(tx.amountPaise)}
                      </td>
                      <td className="px-5 py-3.5 text-xs text-stone-500">{tx.createdByName || "System"}</td>
                    </tr>
                  ))}
                  {(!expenses?.transactions.items || expenses.transactions.items.length === 0) && (
                    <tr>
                      <td colSpan={7} className="px-5 py-8 text-center text-stone-500">
                        No expense transactions match criteria.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {(expenses?.transactions.totalPages ?? 0) > 1 && (
              <div className="flex items-center justify-between border-t border-stone-200 px-5 py-3 text-xs text-stone-600">
                <span>
                  Showing page {expensesPage} of {expenses?.transactions.totalPages}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    className="h-8 px-2.5 text-xs"
                    disabled={expensesPage <= 1}
                    onClick={() => setExpensesPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="secondary"
                    className="h-8 px-2.5 text-xs"
                    disabled={expensesPage >= (expenses?.transactions.totalPages ?? 1)}
                    onClick={() => setExpensesPage((p) => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 4: COMPANY CASH FLOW (Section 9) */}
      {activeTab === "cash-flow" && (
        <div className="space-y-6">
          {/* Explicit Accounting Notice for Company Bank Balance */}
          <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-4 text-xs text-amber-900">
            <div className="flex items-center gap-2 font-semibold">
              <Info size={16} className="text-amber-700" />
              Company Operating Cash Flow View
            </div>
            <p className="mt-1 text-amber-800">
              The report shows confirmed receipts and cash disbursements by payment date. Direct Company Wallet funding and salary advance recoveries are shown separately.
            </p>
          </div>

          {/* Cash Flow Summary Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Cash Inflows (Receipts)
              </span>
              <p className="mt-2 text-2xl font-bold text-emerald-800">
                {formatCurrencyInr(cashFlow?.summary.totalReceivedPaise ?? 0)}
              </p>
              <p className="text-xs text-stone-500 mt-1">Confirmed client collections</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Cash Outflows (Spending)
              </span>
              <p className="mt-2 text-2xl font-bold text-stone-900">
                {formatCurrencyInr(cashFlow?.summary.totalSpentPaise ?? 0)}
              </p>
              <p className="text-xs text-stone-500 mt-1">Paid project and company expenses, including advance disbursements</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">
                Net Operating Cash Flow
              </span>
              <p
                className={cn(
                  "mt-2 text-2xl font-bold",
                  (cashFlow?.summary.netCashFlowPaise ?? 0) >= 0 ? "text-emerald-800" : "text-red-700",
                )}
              >
                {formatCurrencyInr(cashFlow?.summary.netCashFlowPaise ?? 0)}
              </p>
              <p className="text-xs text-stone-500 mt-1">Net cash generated/used in period</p>
            </Card>
          </div>

          {cashFlow && (
            <Card className="grid gap-3 p-4 sm:grid-cols-4">
              {[
                ["Direct company funding", cashFlow.summary.companyFundingPaise],
                ["Salary advances paid", cashFlow.summary.salaryAdvancesPaidPaise],
                ["Labour advances paid", cashFlow.summary.labourAdvancesPaidPaise],
                ["Salary advances recovered", cashFlow.summary.salaryAdvancesRecoveredPaise],
                ["Salary advances outstanding", cashFlow.summary.salaryAdvancesOutstandingPaise],
              ].map(([label, value]) => value != null && (
                <div key={label}>
                  <p className="text-xs text-stone-500">{label}</p>
                  <p className="font-semibold">{formatCurrencyInr(Number(value))}</p>
                </div>
              ))}
            </Card>
          )}

          {/* Daily Timeline Points */}
          <Card className="p-5 border-stone-200">
            <h3 className="font-semibold text-stone-900">Inflows vs Outflows Timeline</h3>
            <p className="text-xs text-stone-500 mb-4">Cash movements by transaction date</p>
            <div className="space-y-2">
              {cashFlow?.timeline.map((point) => (
                <div key={point.date} className="flex items-center gap-4 text-xs border-b border-stone-100 pb-2">
                  <span className="w-24 font-medium text-stone-700">{point.date}</span>
                  <div className="flex-1 flex items-center gap-3">
                    <span className="text-emerald-700 font-medium w-28">
                      +{formatCurrencyInr(point.inflowPaise)}
                    </span>
                    <span className="text-stone-700 font-medium w-28">
                      −{formatCurrencyInr(point.outflowPaise)}
                    </span>
                    <span
                      className={cn(
                        "font-bold",
                        point.netCashFlowPaise >= 0 ? "text-emerald-800" : "text-red-700",
                      )}
                    >
                      Net: {formatCurrencyInr(point.netCashFlowPaise)}
                    </span>
                  </div>
                </div>
              ))}
              {(!cashFlow?.timeline || cashFlow.timeline.length === 0) && (
                <p className="text-sm text-stone-500 py-6 text-center">No cash movements in this period.</p>
              )}
            </div>
          </Card>

          {/* Combined Cash Movement Ledger */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50">
              <h3 className="font-semibold text-stone-900">Chronological Cash Movement Ledger</h3>
              <p className="text-xs text-stone-500">All cash inflows and outflows in order of transaction date</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-5 py-3">Date</th>
                    <th className="px-5 py-3">Type</th>
                    <th className="px-5 py-3">Description</th>
                    <th className="px-5 py-3">Counterparty</th>
                    <th className="px-5 py-3 text-right">Inflow / Outflow</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {cashFlow?.movements.map((m, idx) => (
                    <tr key={`${m.id}-${idx}`} className="hover:bg-stone-50/50">
                      <td className="px-5 py-3.5 whitespace-nowrap text-stone-600">{m.date}</td>
                      <td className="px-5 py-3.5">
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-xs font-medium",
                            m.direction === "INFLOW"
                              ? "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200"
                              : "bg-stone-100 text-stone-700 ring-1 ring-stone-200",
                          )}
                        >
                          {m.direction === "FUNDING" ? "Company Funding" : m.direction === "INFLOW" ? "Client Receipt" : m.type === "SALARY_ADVANCE" ? "Salary Advance" : "Payment"}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 font-medium text-stone-900">{m.description}</td>
                      <td className="px-5 py-3.5 text-stone-600">{m.counterparty}</td>
                      <td
                        className={cn(
                          "px-5 py-3.5 text-right font-semibold whitespace-nowrap",
                          m.direction === "INFLOW" ? "text-emerald-800" : "text-stone-900",
                        )}
                      >
                        {m.direction === "OUTFLOW" ? "−" : "+"}
                        {formatCurrencyInr(m.amountPaise)}
                      </td>
                    </tr>
                  ))}
                  {(!cashFlow?.movements || cashFlow.movements.length === 0) && (
                    <tr>
                      <td colSpan={5} className="px-5 py-8 text-center text-stone-500">
                        No cash movements recorded in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* TAB 5: PROJECT FINANCIALS (Section 8 & 10) */}
      {activeTab === "projects" && (
        <div className="space-y-6">
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-stone-900">Project Financial Summaries</h3>
                <p className="text-xs text-stone-500">
                  Select a project to review its dedicated Overview, Client Payments, Expenses, and Project Cash Flow.
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-5 py-3">Project Name</th>
                    <th className="px-5 py-3">Client</th>
                    <th className="px-5 py-3">Contract Value</th>
                    <th className="px-5 py-3">Period Net Cash Flow</th>
                    <th className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {clientPayments?.breakdown.map((p) => (
                    <tr
                      key={p.projectId}
                      onClick={() => openProjectDrilldown(p.projectId)}
                      className="cursor-pointer hover:bg-stone-50 transition-colors"
                    >
                      <td className="px-5 py-3.5 font-semibold text-stone-900">{p.projectName}</td>
                      <td className="px-5 py-3.5 text-stone-600">{p.clientName}</td>
                      <td className="px-5 py-3.5 font-medium">{formatCurrencyInr(p.agreedValuePaise)}</td>
                      <td className="px-5 py-3.5 font-medium">
                        <span className="text-stone-900">
                          {formatCurrencyInr(p.receivedInPeriodPaise)} received
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <Button variant="secondary" className="h-8 px-3 text-xs">
                          Open Financials →
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* TAB 6: LABOUR FINANCIALS (Phase 9 Section 4) */}
      {activeTab === "labour" && (
        <div className="space-y-6">
          <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-4">
            <div className="flex items-center gap-2 font-semibold text-amber-900 text-xs">
              <Users size={16} /> Labour Daily-Wage & Attendance Financial Model
            </div>
            <p className="mt-1 text-xs text-amber-800">
              Labourers earn wages exclusively via eligible attendance (Full-Day, Half-Day Morning/Afternoon, Overtime). Partial payments reduce outstanding balances; advances & recoveries are tracked distinctly to prevent duplicate expense claims.
            </p>
          </div>

          {/* Labour Summary KPIs */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <Card className="p-3.5 border-stone-200">
              <span className="text-[11px] font-medium uppercase tracking-wider text-stone-500">Earned Wages</span>
              <p className="mt-1 text-lg font-bold text-stone-900">{formatCurrencyInr(labourReport?.summary.totalEarnedWagesPaise ?? 0)}</p>
              <span className="text-[10px] text-stone-400">Accrued to date</span>
            </Card>
            <Card className="p-3.5 border-stone-200">
              <span className="text-[11px] font-medium uppercase tracking-wider text-stone-500">Settled Wages</span>
              <p className="mt-1 text-lg font-bold text-emerald-800">{formatCurrencyInr(labourReport?.summary.totalSettledWagesPaise ?? 0)}</p>
              <span className="text-[10px] text-stone-400">Voucher processed</span>
            </Card>
            <Card className="p-3.5 border-stone-200">
              <span className="text-[11px] font-medium uppercase tracking-wider text-stone-500">Cash Paid</span>
              <p className="mt-1 text-lg font-bold text-emerald-700">{formatCurrencyInr(labourReport?.summary.totalPaidCashPaise ?? 0)}</p>
              <span className="text-[10px] text-stone-400">Actual disbursed</span>
            </Card>
            <Card className="p-3.5 border-stone-200">
              <span className="text-[11px] font-medium uppercase tracking-wider text-stone-500">Advances Out</span>
              <p className="mt-1 text-lg font-bold text-blue-800">{formatCurrencyInr(labourReport?.summary.totalAdvancesOutstandingPaise ?? 0)}</p>
              <span className="text-[10px] text-stone-400">Pending recovery</span>
            </Card>
            <Card className="p-3.5 border-stone-200">
              <span className="text-[11px] font-medium uppercase tracking-wider text-stone-500">Unsettled Wages</span>
              <p className="mt-1 text-lg font-bold text-amber-800">{formatCurrencyInr(labourReport?.summary.totalUnsettledWagesPaise ?? 0)}</p>
              <span className="text-[10px] text-stone-400">Attendance pending</span>
            </Card>
            <Card className="p-3.5 border-stone-200">
              <span className="text-[11px] font-medium uppercase tracking-wider text-stone-500">Net Payable</span>
              <p className="mt-1 text-lg font-bold text-rose-800">{formatCurrencyInr(labourReport?.summary.totalNetPayablePaise ?? 0)}</p>
              <span className="text-[10px] text-stone-400">Liability outstanding</span>
            </Card>
          </div>

          {/* Labour Table */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-stone-900 text-sm">Labourer Wage & Payment Summary</h3>
                <p className="text-xs text-stone-500">Wages accrued, cash paid, advances recovered, and net payable balances</p>
              </div>
              <Badge value={`${labourReport?.total ?? 0} Workers`} className="text-xs" />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 bg-stone-50 text-stone-500 font-semibold uppercase">
                  <tr>
                    <th className="px-4 py-3">Labourer</th>
                    <th className="px-4 py-3">Project Allocation</th>
                    <th className="px-4 py-3 text-right">Daily Rate</th>
                    <th className="px-4 py-3 text-right">Attendance</th>
                    <th className="px-4 py-3 text-right">Earned Wages</th>
                    <th className="px-4 py-3 text-right">Settled</th>
                    <th className="px-4 py-3 text-right">Cash Paid</th>
                    <th className="px-4 py-3 text-right">Adv. Deduction</th>
                    <th className="px-4 py-3 text-right">Adv. Outstanding</th>
                    <th className="px-4 py-3 text-right">Unsettled</th>
                    <th className="px-4 py-3 text-right font-bold">Net Payable</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {labourReport?.items.map((item) => (
                    <tr key={`${item.labourId}-${item.projectId}`} className="hover:bg-stone-50/60">
                      <td className="px-4 py-3">
                        <div className="font-medium text-stone-900">{item.labourName}</div>
                        <div className="text-[11px] text-stone-500">{item.labourType} • {item.phoneNumber}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-stone-800">{item.projectName}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-medium">{formatCurrencyInr(item.dailyWagePaise)}</td>
                      <td className="px-4 py-3 text-right">{item.attendanceDays.toFixed(1)} d</td>
                      <td className="px-4 py-3 text-right font-semibold text-stone-900">{formatCurrencyInr(item.totalEarnedWagesPaise)}</td>
                      <td className="px-4 py-3 text-right text-emerald-800">{formatCurrencyInr(item.totalSettledWagesPaise)}</td>
                      <td className="px-4 py-3 text-right text-stone-700">{formatCurrencyInr(item.totalPaidCashPaise)}</td>
                      <td className="px-4 py-3 text-right text-blue-700">{formatCurrencyInr(item.totalAdvanceDeductionsPaise)}</td>
                      <td className="px-4 py-3 text-right text-amber-800">{formatCurrencyInr(item.outstandingAdvancePaise)}</td>
                      <td className="px-4 py-3 text-right text-stone-600">{formatCurrencyInr(item.unsettledWagesPaise)}</td>
                      <td className="px-4 py-3 text-right font-bold text-rose-800">{formatCurrencyInr(item.netPayablePaise)}</td>
                    </tr>
                  ))}
                  {(!labourReport?.items || labourReport.items.length === 0) && (
                    <tr>
                      <td colSpan={11} className="px-5 py-8 text-center text-stone-500">No labour financial records found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {labourReport && labourReport.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-stone-200 px-5 py-3 bg-stone-50 text-xs">
                <span className="text-stone-500">Page {labourPage} of {labourReport.totalPages}</span>
                <div className="flex gap-2">
                  <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={labourPage <= 1} onClick={() => setLabourPage(p => p - 1)}>Previous</Button>
                  <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={labourPage >= labourReport.totalPages} onClick={() => setLabourPage(p => p + 1)}>Next</Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 7: VENDOR FINANCIALS (Phase 9 Section 5) */}
      {activeTab === "vendors" && (
        <div className="space-y-6">
          <div className="rounded-lg border border-purple-200 bg-purple-50/50 p-4">
            <div className="flex items-center gap-2 font-semibold text-purple-900 text-xs">
              <Truck size={16} /> Vendor Expenses, Payments & Liability Disaggregation
            </div>
            <p className="mt-1 text-xs text-purple-800">
              Unpaid vendor invoices reflect liabilities accrued, not cash payments. Payment disbursements discharge vendor liabilities without duplicating project costs.
            </p>
          </div>

          {/* Vendor Summary KPIs */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Incurred Bills</span>
              <p className="mt-2 text-2xl font-bold text-stone-900">{formatCurrencyInr(vendorReport?.summary.totalIncurredPaise ?? 0)}</p>
              <p className="text-xs text-stone-500 mt-1">Total vendor expenses accrued</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Disbursed Payments</span>
              <p className="mt-2 text-2xl font-bold text-emerald-800">{formatCurrencyInr(vendorReport?.summary.totalPaidPaise ?? 0)}</p>
              <p className="text-xs text-stone-500 mt-1">Settled payments to vendors</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Outstanding Liabilities</span>
              <p className="mt-2 text-2xl font-bold text-rose-800">{formatCurrencyInr(vendorReport?.summary.totalOutstandingLiabilitiesPaise ?? 0)}</p>
              <p className="text-xs text-stone-500 mt-1">Pending payments owed to vendors</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Active Vendors</span>
              <p className="mt-2 text-2xl font-bold text-stone-900">{vendorReport?.summary.totalVendors ?? 0}</p>
              <p className="text-xs text-stone-500 mt-1">Vendors with transactions</p>
            </Card>
          </div>

          {/* Vendors Table */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-stone-900 text-sm">Vendor Balances & Liabilities</h3>
                <p className="text-xs text-stone-500">Bills incurred, payments settled, and current liabilities</p>
              </div>
              <Badge value={`${vendorReport?.total ?? 0} Vendors`} className="text-xs" />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 bg-stone-50 text-stone-500 font-semibold uppercase">
                  <tr>
                    <th className="px-5 py-3">Vendor</th>
                    <th className="px-5 py-3">Contact</th>
                    <th className="px-5 py-3 text-right">Bills Count</th>
                    <th className="px-5 py-3 text-right">Incurred Total</th>
                    <th className="px-5 py-3 text-right">Paid Total</th>
                    <th className="px-5 py-3 text-right font-bold">Outstanding Liability</th>
                    <th className="px-5 py-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {vendorReport?.items.map((v) => (
                    <tr key={v.vendorId} className="hover:bg-stone-50/60">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-900">{v.vendorName}</div>
                        <div className="text-[11px] text-stone-500">{v.vendorType}</div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="text-stone-800">{v.contactPerson || "—"}</div>
                        <div className="text-[11px] text-stone-500">{v.phone || v.email || "—"}</div>
                      </td>
                      <td className="px-5 py-3.5 text-right font-medium">{v.totalBillsCount}</td>
                      <td className="px-5 py-3.5 text-right font-semibold text-stone-900">{formatCurrencyInr(v.totalIncurredPaise)}</td>
                      <td className="px-5 py-3.5 text-right text-emerald-800 font-medium">{formatCurrencyInr(v.totalPaidPaise)}</td>
                      <td className="px-5 py-3.5 text-right font-bold text-rose-800">{formatCurrencyInr(v.outstandingLiabilitiesPaise)}</td>
                      <td className="px-5 py-3.5 text-center">
                        <Badge value={v.isActive ? "ACTIVE" : "INACTIVE"} className="text-[10px]" />
                      </td>
                    </tr>
                  ))}
                  {(!vendorReport?.items || vendorReport.items.length === 0) && (
                    <tr>
                      <td colSpan={7} className="px-5 py-8 text-center text-stone-500">No vendor records found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {vendorReport && vendorReport.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-stone-200 px-5 py-3 bg-stone-50 text-xs">
                <span className="text-stone-500">Page {vendorPage} of {vendorReport.totalPages}</span>
                <div className="flex gap-2">
                  <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={vendorPage <= 1} onClick={() => setVendorPage(p => p - 1)}>Previous</Button>
                  <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={vendorPage >= vendorReport.totalPages} onClick={() => setVendorPage(p => p + 1)}>Next</Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 8: SUPERVISOR REIMBURSEMENTS (Phase 9 Section 6) */}
      {activeTab === "reimbursements" && (
        <div className="space-y-6">
          <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-4">
            <div className="flex items-center gap-2 font-semibold text-blue-900 text-xs">
              <Wallet size={16} /> Supervisor Personal-Money Reimbursement Accounting
            </div>
            <p className="mt-1 text-xs text-blue-800">
              Personal-money expenses recorded by site supervisors immediately book the project expense with zero company cash outflow at creation. Later reimbursements pay off the liability and never duplicate the project expense.
            </p>
          </div>

          {/* Reimbursements Summary KPIs */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Personal Expenses Claimed</span>
              <p className="mt-2 text-2xl font-bold text-stone-900">{formatCurrencyInr(reimbursementReport?.summary.totalClaimedPaise ?? 0)}</p>
              <p className="text-xs text-stone-500 mt-1">Booked project expense</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Reimbursements Paid</span>
              <p className="mt-2 text-2xl font-bold text-emerald-800">{formatCurrencyInr(reimbursementReport?.summary.totalReimbursedPaise ?? 0)}</p>
              <p className="text-xs text-stone-500 mt-1">Company cash disbursed</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Remaining Liabilities</span>
              <p className="mt-2 text-2xl font-bold text-rose-800">{formatCurrencyInr(reimbursementReport?.summary.totalOutstandingLiabilityPaise ?? 0)}</p>
              <p className="text-xs text-stone-500 mt-1">Owed to supervisors</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Claims Count</span>
              <p className="mt-2 text-2xl font-bold text-stone-900">{reimbursementReport?.summary.totalClaimsCount ?? 0}</p>
              <p className="text-xs text-stone-500 mt-1">Personal expense claims</p>
            </Card>
          </div>

          {/* Reimbursements Table */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-stone-900 text-sm">Supervisor Personal Claims & Settlements</h3>
                <p className="text-xs text-stone-500">Individual claim records, reimbursed amounts, and remaining liability</p>
              </div>
              <Badge value={`${reimbursementReport?.total ?? 0} Claims`} className="text-xs" />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 bg-stone-50 text-stone-500 font-semibold uppercase">
                  <tr>
                    <th className="px-5 py-3">Date</th>
                    <th className="px-5 py-3">Supervisor</th>
                    <th className="px-5 py-3">Project</th>
                    <th className="px-5 py-3">Description</th>
                    <th className="px-5 py-3 text-right">Expense Amount</th>
                    <th className="px-5 py-3 text-right">Reimbursed</th>
                    <th className="px-5 py-3 text-right font-bold">Remaining Liability</th>
                    <th className="px-5 py-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {reimbursementReport?.items.map((r) => (
                    <tr key={r.id} className="hover:bg-stone-50/60">
                      <td className="px-5 py-3.5 whitespace-nowrap text-stone-600">{r.expenseDate}</td>
                      <td className="px-5 py-3.5 font-medium text-stone-900">{r.supervisorName}</td>
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-800">{r.projectName}</div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-900">{r.description}</div>
                        <div className="text-[10px] text-stone-400">{r.category}</div>
                      </td>
                      <td className="px-5 py-3.5 text-right font-semibold text-stone-900">{formatCurrencyInr(r.amountPaise)}</td>
                      <td className="px-5 py-3.5 text-right text-emerald-800 font-medium">{formatCurrencyInr(r.amountReimbursedPaise)}</td>
                      <td className="px-5 py-3.5 text-right font-bold text-rose-800">{formatCurrencyInr(r.remainingLiabilityPaise)}</td>
                      <td className="px-5 py-3.5 text-center">
                        <Badge value={r.reimbursementStatus || r.status} className="text-[10px]" />
                      </td>
                    </tr>
                  ))}
                  {(!reimbursementReport?.items || reimbursementReport.items.length === 0) && (
                    <tr>
                      <td colSpan={8} className="px-5 py-8 text-center text-stone-500">No supervisor claims found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {reimbursementReport && reimbursementReport.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-stone-200 px-5 py-3 bg-stone-50 text-xs">
                <span className="text-stone-500">Page {reimbursementPage} of {reimbursementReport.totalPages}</span>
                <div className="flex gap-2">
                  <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={reimbursementPage <= 1} onClick={() => setReimbursementPage(p => p - 1)}>Previous</Button>
                  <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={reimbursementPage >= reimbursementReport.totalPages} onClick={() => setReimbursementPage(p => p + 1)}>Next</Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 9: FUND TRANSFERS (Phase 9 Section 7) */}
      {activeTab === "transfers" && (
        <div className="space-y-6">
          <div className="rounded-lg border border-teal-200 bg-teal-50/50 p-4">
            <div className="flex items-center gap-2 font-semibold text-teal-900 text-xs">
              <ArrowLeftRight size={16} /> Conservation of Funds Principle
            </div>
            <p className="mt-1 text-xs text-teal-800">
              Internal fund transfers move money between authorized accounts (Company Bank ⇄ Civil Engineers ⇄ Site Supervisors). They are neither project income nor expenses and conserve total company funds (Net Impact = ₹0).
            </p>
          </div>

          {/* Transfers Summary KPIs */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Confirmed Transfers</span>
              <p className="mt-2 text-2xl font-bold text-stone-900">{formatCurrencyInr(transfersReport?.summary.totalConfirmedPaise ?? 0)}</p>
              <p className="text-xs text-stone-500 mt-1">{transfersReport?.summary.confirmedCount ?? 0} confirmed transfers</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Pending Transfers</span>
              <p className="mt-2 text-2xl font-bold text-amber-800">{formatCurrencyInr(transfersReport?.summary.totalPendingPaise ?? 0)}</p>
              <p className="text-xs text-stone-500 mt-1">{transfersReport?.summary.pendingCount ?? 0} awaiting confirmation</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Net Impact on Funds</span>
              <p className="mt-2 text-2xl font-bold text-emerald-800">₹0.00</p>
              <p className="text-xs text-stone-500 mt-1">Funds conserved exactly</p>
            </Card>
            <Card className="p-4 border-stone-200">
              <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Total Transaction Count</span>
              <p className="mt-2 text-2xl font-bold text-stone-900">{transfersReport?.summary.totalTransfersCount ?? 0}</p>
              <p className="text-xs text-stone-500 mt-1">Audit log entries</p>
            </Card>
          </div>

          {/* Transfers Table */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-stone-900 text-sm">Authorized Fund Transfer History</h3>
                <p className="text-xs text-stone-500">Complete audit trail of internal fund holder movements</p>
              </div>
              <Badge value={`${transfersReport?.total ?? 0} Transfers`} className="text-xs" />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 bg-stone-50 text-stone-500 font-semibold uppercase">
                  <tr>
                    <th className="px-5 py-3">Date</th>
                    <th className="px-5 py-3">Source Account</th>
                    <th className="px-5 py-3">Destination Account</th>
                    <th className="px-5 py-3">Project Allocation</th>
                    <th className="px-5 py-3 text-right">Transfer Amount</th>
                    <th className="px-5 py-3">Mode & Ref</th>
                    <th className="px-5 py-3">Initiated By</th>
                    <th className="px-5 py-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {transfersReport?.items.map((t) => (
                    <tr key={t.id} className="hover:bg-stone-50/60">
                      <td className="px-5 py-3.5 whitespace-nowrap text-stone-600">{t.transferDate}</td>
                      <td className="px-5 py-3.5 font-medium text-stone-900">{t.fromAccountName}</td>
                      <td className="px-5 py-3.5 font-medium text-stone-900">{t.toAccountName}</td>
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-800">{t.projectName}</div>
                      </td>
                      <td className="px-5 py-3.5 text-right font-bold text-blue-900">{formatCurrencyInr(t.amountPaise)}</td>
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-800">{t.paymentMode}</div>
                        <div className="text-[10px] text-stone-400">{t.reference}</div>
                      </td>
                      <td className="px-5 py-3.5 text-stone-600">{t.initiatedByName}</td>
                      <td className="px-5 py-3.5 text-center">
                        <Badge value={t.status} className="text-[10px]" />
                      </td>
                    </tr>
                  ))}
                  {(!transfersReport?.items || transfersReport.items.length === 0) && (
                    <tr>
                      <td colSpan={8} className="px-5 py-8 text-center text-stone-500">No fund transfer records found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {transfersReport && transfersReport.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-stone-200 px-5 py-3 bg-stone-50 text-xs">
                <span className="text-stone-500">Page {transfersPage} of {transfersReport.totalPages}</span>
                <div className="flex gap-2">
                  <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={transfersPage <= 1} onClick={() => setTransfersPage(p => p - 1)}>Previous</Button>
                  <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={transfersPage >= transfersReport.totalPages} onClick={() => setTransfersPage(p => p + 1)}>Next</Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 10: UNIFIED LEDGER RECONCILIATION (Phase 9 Section 8) */}
      {activeTab === "reconciliation" && (
        <div className="space-y-6">
          {/* Master Reconciliation Header */}
          <div
            className={cn(
              "rounded-xl border p-5 shadow-xs transition-colors",
              reconciliationReport?.isReconciled
                ? "border-emerald-200 bg-emerald-50/50"
                : "border-amber-200 bg-amber-50/50",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={cn(
                    "grid h-10 w-10 place-items-center rounded-lg ring-1",
                    reconciliationReport?.isReconciled
                      ? "bg-emerald-100 text-emerald-800 ring-emerald-300"
                      : "bg-amber-100 text-amber-800 ring-amber-300",
                  )}
                >
                  <Scale size={20} />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-stone-900">
                    {reconciliationReport?.isReconciled
                      ? "Unified Financial Ledger Fully Reconciled"
                      : "Reconciliation In Progress / Discrepancy Flagged"}
                  </h3>
                  <p className="text-xs text-stone-600">
                    Systematic verification of double-entry ledger entries, cash custody accounts, and accrued liabilities
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Badge
                  value={reconciliationReport?.isReconciled ? "SYSTEM RECONCILED (100%)" : "CHECK REQUIRED"}
                  className={cn(
                    "text-xs font-semibold px-3 py-1",
                    reconciliationReport?.isReconciled
                      ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                      : "bg-amber-100 text-amber-900 border-amber-300",
                  )}
                />
                <Button
                  variant="secondary"
                  className="h-8 gap-1.5 px-3 text-xs"
                  onClick={() => void fetchData()}
                >
                  <RefreshCw size={13} className={cn(loading && "animate-spin")} /> Re-audit
                </Button>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4 border-t border-stone-200/60 pt-3 text-xs">
              <div>
                <span className="text-stone-500">Audit Status:</span>
                <p className="font-bold text-stone-900">
                  {reconciliationReport?.summary.checksPassedCount ?? 0} of {reconciliationReport?.summary.checksTotalCount ?? 0} Checks Passed
                </p>
              </div>
              <div>
                <span className="text-stone-500">Total Inflows Received:</span>
                <p className="font-bold text-emerald-800">
                  {formatCurrencyInr(reconciliationReport?.summary.totalReceivedPaise ?? 0)}
                </p>
              </div>
              <div>
                <span className="text-stone-500">Total Disbursements:</span>
                <p className="font-bold text-stone-900">
                  {formatCurrencyInr(reconciliationReport?.summary.totalActualCashPaidPaise ?? 0)}
                </p>
              </div>
              <div>
                <span className="text-stone-500">Live Available Funds:</span>
                <p className="font-bold text-emerald-900">
                  {formatCurrencyInr(reconciliationReport?.summary.totalAvailableFundsPaise ?? 0)}
                </p>
              </div>
            </div>
          </div>

          {/* Systematic 10 Audit Checks Table */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50 flex items-center justify-between">
              <div>
                <h4 className="font-semibold text-stone-900 text-sm">10 Systematic Financial & Ledger Checks</h4>
                <p className="text-xs text-stone-500">Double-entry ledger integrity, fund conservation equations, and liability balances</p>
              </div>
              <Badge value="Zero Variance Rule" className="text-xs" />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 bg-stone-50 text-stone-500 font-semibold uppercase">
                  <tr>
                    <th className="px-5 py-3">Check Description</th>
                    <th className="px-5 py-3 text-right">Expected Metric</th>
                    <th className="px-5 py-3 text-right">Actual Metric</th>
                    <th className="px-5 py-3 text-right">Variance</th>
                    <th className="px-5 py-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {reconciliationReport?.checks.map((c) => (
                    <tr key={c.checkKey} className="hover:bg-stone-50/60">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-900">{c.name}</div>
                        <div className="text-[11px] text-stone-500">{c.notes}</div>
                      </td>
                      <td className="px-5 py-3.5 text-right font-medium text-stone-800">{formatCurrencyInr(c.expectedPaise)}</td>
                      <td className="px-5 py-3.5 text-right font-medium text-stone-800">{formatCurrencyInr(c.actualPaise)}</td>
                      <td className="px-5 py-3.5 text-right font-bold">
                        <span className={c.differencePaise === 0 ? "text-emerald-800" : "text-rose-800"}>
                          {formatCurrencyInr(c.differencePaise)}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-center">
                        <Badge
                          value={c.status}
                          className={cn(
                            "text-[10px] font-semibold",
                            c.status === "PASS"
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                              : "bg-rose-50 text-rose-800 border-rose-200",
                          )}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Account-by-Account Reconciliation Table */}
          <Card className="p-0 overflow-hidden border-stone-200">
            <div className="border-b border-stone-200 px-5 py-4 bg-stone-50/50 flex items-center justify-between">
              <div>
                <h4 className="font-semibold text-stone-900 text-sm">Account-by-Account Ledger Reconciliation</h4>
                <p className="text-xs text-stone-500">Live balance vs cumulative double-entry ledger postings per account</p>
              </div>
              <Badge value="Custody Accounts" className="text-xs" />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 bg-stone-50 text-stone-500 font-semibold uppercase">
                  <tr>
                    <th className="px-5 py-3">Account & Holder</th>
                    <th className="px-5 py-3">Project</th>
                    <th className="px-5 py-3 text-right">Available</th>
                    <th className="px-5 py-3 text-right">Reserved</th>
                    <th className="px-5 py-3 text-right">Account Balance</th>
                    <th className="px-5 py-3 text-right">Ledger Credits</th>
                    <th className="px-5 py-3 text-right">Ledger Debits</th>
                    <th className="px-5 py-3 text-right">Net Ledger</th>
                    <th className="px-5 py-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-stone-800">
                  {reconciliationReport?.accountReconciliations.map((acc) => (
                    <tr key={acc.id} className="hover:bg-stone-50/60">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-stone-900">{acc.name}</div>
                        <div className="text-[11px] text-stone-500">{acc.holderName} ({acc.holderType})</div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="text-stone-800">{acc.projectName}</div>
                      </td>
                      <td className="px-5 py-3.5 text-right font-medium text-emerald-800">{formatCurrencyInr(acc.availablePaise)}</td>
                      <td className="px-5 py-3.5 text-right text-stone-500">{formatCurrencyInr(acc.reservedPaise)}</td>
                      <td className="px-5 py-3.5 text-right font-bold text-stone-900">{formatCurrencyInr(acc.totalBalancePaise)}</td>
                      <td className="px-5 py-3.5 text-right text-emerald-700">+{formatCurrencyInr(acc.totalCreditsPaise)}</td>
                      <td className="px-5 py-3.5 text-right text-rose-700">−{formatCurrencyInr(acc.totalDebitsPaise)}</td>
                      <td className="px-5 py-3.5 text-right font-semibold text-stone-900">{formatCurrencyInr(acc.netLedgerPaise)}</td>
                      <td className="px-5 py-3.5 text-center">
                        <Badge
                          value={acc.isReconciled ? "RECONCILED" : "MISMATCH"}
                          className={cn(
                            "text-[10px] font-semibold",
                            acc.isReconciled
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                              : "bg-rose-50 text-rose-800 border-rose-200",
                          )}
                        />
                      </td>
                    </tr>
                  ))}
                  {(!reconciliationReport?.accountReconciliations || reconciliationReport.accountReconciliations.length === 0) && (
                    <tr>
                      <td colSpan={9} className="px-5 py-8 text-center text-stone-500">No account reconciliation records found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* PROJECT FINANCIAL DETAILS MODAL / DRILLDOWN (Sections 8 & 10) */}
      {selectedProjectId && projectDetails && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
          <div className="erp-modal-surface relative flex max-h-[90vh] w-full max-w-4xl flex-col border border-stone-200 bg-white shadow-xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-stone-200 px-6 py-4 bg-stone-50 rounded-t-xl">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-stone-900">{projectDetails.project.name}</h2>
                  <Badge value={projectDetails.project.status} />
                </div>
                <p className="text-xs text-stone-500 mt-0.5">
                  Client: {projectDetails.project.clientName} | Period: {dateRangeDisplay}
                </p>
              </div>
              <button
                onClick={closeProjectDrilldown}
                className="grid h-8 w-8 place-items-center rounded-md hover:bg-stone-200 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Tabs: Overview, Departments, Stages, Labour, Vendors, Reimbursements, Custody Accounts, Inflows, Expenses, Cash Flow, Transactions */}
            <div className="flex border-b border-stone-200 px-6 bg-white overflow-x-auto">
              {[
                { id: "overview", label: "Overview" },
                { id: "departments", label: "Departments" },
                { id: "stages", label: "Stages" },
                { id: "labour", label: "Labour" },
                { id: "vendors", label: "Vendors" },
                { id: "reimbursements", label: "Reimbursements" },
                { id: "funds", label: "Custody Accounts" },
                { id: "payments", label: "Inflows" },
                { id: "expenses", label: "Expenses" },
                { id: "cashflow", label: "Cash Flow" },
                { id: "transactions", label: "Transaction History" },
              ].map((st) => (
                <button
                  key={st.id}
                  onClick={() => setProjectSubTab(st.id as any)}
                  className={cn(
                    "border-b-2 py-3 px-3 text-xs font-semibold uppercase tracking-wider transition-colors whitespace-nowrap",
                    projectSubTab === st.id
                      ? "border-stone-900 text-stone-900"
                      : "border-transparent text-stone-500 hover:text-stone-800",
                  )}
                >
                  {st.label}
                </button>
              ))}
            </div>

            {/* Modal Content */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* SUBTAB 1: OVERVIEW */}
              {projectSubTab === "overview" && (
                <div className="space-y-6">
                  {/* Lifetime vs Period Comparison */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Card className="p-4 border-stone-200 bg-stone-50/50">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-stone-600 mb-3">
                        Lifetime Project Position (Since Inception)
                      </h4>
                      <div className="space-y-2 text-xs">
                        <div className="flex justify-between">
                          <span className="text-stone-500">Total Contract Value:</span>
                          <span className="font-semibold text-stone-900">
                            {formatCurrencyInr(projectDetails.overview.agreedValuePaise)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-stone-500">Lifetime Received:</span>
                          <span className="font-semibold text-emerald-800">
                            {formatCurrencyInr(projectDetails.overview.lifetimeReceivedPaise)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-stone-500">Lifetime Spent:</span>
                          <span className="font-semibold text-stone-900">
                            {formatCurrencyInr(projectDetails.overview.lifetimeSpentPaise)}
                          </span>
                        </div>
                        <div className="flex justify-between border-t border-stone-200 pt-2 font-medium">
                          <span className="text-stone-700">Remaining Contract Amount:</span>
                          <span className="font-bold text-amber-900">
                            {formatCurrencyInr(projectDetails.overview.remainingContractPaise)}
                          </span>
                        </div>
                      </div>
                    </Card>

                    <Card className="p-4 border-stone-200 bg-stone-50/50">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-stone-600 mb-3">
                        Selected Period Movements ({dateRangeDisplay})
                      </h4>
                      <div className="space-y-2 text-xs">
                        <div className="flex justify-between">
                          <span className="text-stone-500">Period Amount Received:</span>
                          <span className="font-semibold text-emerald-800">
                            {formatCurrencyInr(projectDetails.overview.periodReceivedPaise)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-stone-500">Period Amount Spent:</span>
                          <span className="font-semibold text-stone-900">
                            {formatCurrencyInr(projectDetails.overview.periodSpentPaise)}
                          </span>
                        </div>
                        <div className="flex justify-between border-t border-stone-200 pt-2 font-medium">
                          <span className="text-stone-700">Period Net Cash Flow:</span>
                          <span
                            className={cn(
                              "font-bold",
                              projectDetails.overview.periodNetCashFlowPaise >= 0
                                ? "text-emerald-800"
                                : "text-red-700",
                            )}
                          >
                            {formatCurrencyInr(projectDetails.overview.periodNetCashFlowPaise)}
                          </span>
                        </div>
                      </div>
                    </Card>
                  </div>
                </div>
              )}

              {/* SUBTAB 2: CLIENT PAYMENTS */}
              {projectSubTab === "payments" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-xs text-stone-500">
                    <span>Payments on this project</span>
                    <span>Lifetime Total: {formatCurrencyInr(projectDetails.overview.lifetimeReceivedPaise)}</span>
                  </div>
                  <div className="divide-y divide-stone-100 border border-stone-200 rounded-md">
                    {clientPayments?.transactions.items
                      .filter((tx) => tx.projectId === projectDetails.project.id)
                      .map((tx) => (
                        <div key={tx.id} className="p-3 text-xs flex justify-between items-center hover:bg-stone-50">
                          <div>
                            <span className="font-medium text-stone-900">{tx.paymentDate}</span>
                            <span className="ml-2 text-stone-500">{tx.paymentMode} ({tx.transactionReference || "No Ref"})</span>
                          </div>
                          <div className="font-bold text-emerald-800">{formatCurrencyInr(tx.amountPaise)}</div>
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {/* SUBTAB 3: EXPENSES */}
              {projectSubTab === "expenses" && (
                <div className="space-y-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-stone-600">
                    Category Breakdown (Selected Period)
                  </h4>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {projectDetails.categoryBreakdown.map((cat) => (
                      <Card key={cat.category} className="p-3 border-stone-200">
                        <div className="text-xs text-stone-500 truncate">{cat.categoryLabel}</div>
                        <div className="text-sm font-bold text-stone-900">{formatCurrencyInr(cat.amountPaise)}</div>
                        <div className="text-xs text-stone-400">{cat.transactionCount} transactions</div>
                      </Card>
                    ))}
                    {projectDetails.categoryBreakdown.length === 0 && (
                      <p className="col-span-full text-xs text-stone-500 py-4 text-center">
                        No expenses recorded for this project in selected period.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* SUBTAB 4: CASH FLOW (Section 10) */}
              {projectSubTab === "cashflow" && (
                <div className="space-y-4">
                  {/* Negative Cash Flow Explanation Banner if applicable */}
                  {projectDetails.cashFlow.isNegative && (
                    <div className="rounded-md border border-red-200 bg-red-50 p-4 text-xs text-red-900">
                      <div className="flex items-center gap-2 font-bold text-red-800">
                        <CircleAlert size={16} /> Negative Project Cash Flow
                      </div>
                      <p className="mt-1">{projectDetails.cashFlow.negativeExplanation}</p>
                    </div>
                  )}

                  {/* Mathematical Cash Position Flow */}
                  <div className="rounded-lg border border-stone-200 bg-stone-50 p-4">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-stone-700 mb-3">
                      Project Cash Positions & Movements
                    </h4>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-5 text-xs">
                      <div>
                        <span className="text-stone-500">Opening Position:</span>
                        <p className="font-semibold text-stone-900">
                          {formatCurrencyInr(projectDetails.cashFlow.openingCashPositionPaise)}
                        </p>
                        <span className="text-[10px] text-stone-400">Net prior to period</span>
                      </div>
                      <div>
                        <span className="text-stone-500">Period Receipts (+):</span>
                        <p className="font-semibold text-emerald-800">
                          +{formatCurrencyInr(projectDetails.cashFlow.periodReceivedPaise)}
                        </p>
                      </div>
                      <div>
                        <span className="text-stone-500">Period Spending (−):</span>
                        <p className="font-semibold text-stone-900">
                          −{formatCurrencyInr(projectDetails.cashFlow.periodSpentPaise)}
                        </p>
                      </div>
                      <div>
                        <span className="text-stone-500">Period Net Flow:</span>
                        <p
                          className={cn(
                            "font-bold",
                            projectDetails.cashFlow.periodNetCashFlowPaise >= 0
                              ? "text-emerald-800"
                              : "text-red-700",
                          )}
                        >
                          {formatCurrencyInr(projectDetails.cashFlow.periodNetCashFlowPaise)}
                        </p>
                      </div>
                      <div>
                        <span className="text-stone-500">Closing Position:</span>
                        <p
                          className={cn(
                            "font-bold text-sm",
                            projectDetails.cashFlow.closingCashPositionPaise >= 0
                              ? "text-emerald-800"
                              : "text-red-700",
                          )}
                        >
                          {formatCurrencyInr(projectDetails.cashFlow.closingCashPositionPaise)}
                        </p>
                        <span className="text-[10px] text-stone-400">Cumulative to date</span>
                      </div>
                    </div>
                  </div>

                  {/* Project Timeline points */}
                  <div className="space-y-2">
                    <h5 className="text-xs font-semibold text-stone-700">Daily Cash Movements</h5>
                    {projectDetails.timeline.map((point) => (
                      <div key={point.date} className="flex items-center justify-between text-xs border-b border-stone-100 pb-2">
                        <span className="text-stone-600 font-medium">{point.date}</span>
                        <div className="flex gap-4">
                          <span className="text-emerald-800">+{formatCurrencyInr(point.inflowPaise)}</span>
                          <span className="text-stone-800">−{formatCurrencyInr(point.outflowPaise)}</span>
                          <span className={cn("font-bold", point.netCashFlowPaise >= 0 ? "text-emerald-800" : "text-red-700")}>
                            {formatCurrencyInr(point.netCashFlowPaise)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {projectDetails.timeline.length === 0 && (
                      <p className="text-xs text-stone-500 py-3 text-center">No cash movements in this period.</p>
                    )}
                  </div>
                </div>
              )}

              {/* SUBTAB: DEPARTMENTS & EXPENSE TYPES */}
              {projectSubTab === "departments" && (
                <div className="space-y-6">
                  <div className="rounded-lg border border-stone-200 bg-white overflow-hidden">
                    <div className="px-4 py-3 bg-stone-50 border-b border-stone-200 font-semibold text-xs text-stone-800">
                      Department Breakdown
                    </div>
                    <table className="w-full text-left text-xs">
                      <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-semibold uppercase">
                        <tr>
                          <th className="px-4 py-2">Department</th>
                          <th className="px-4 py-2 text-right">Transactions</th>
                          <th className="px-4 py-2 text-right font-bold">Total Incurred</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {projectDetails.departmentBreakdown?.map((d) => (
                          <tr key={d.departmentName}>
                            <td className="px-4 py-2.5 font-medium text-stone-900">{d.departmentName}</td>
                            <td className="px-4 py-2.5 text-right text-stone-600">{d.transactionCount}</td>
                            <td className="px-4 py-2.5 text-right font-bold text-stone-900">{formatCurrencyInr(d.amountPaise)}</td>
                          </tr>
                        ))}
                        {(!projectDetails.departmentBreakdown || projectDetails.departmentBreakdown.length === 0) && (
                          <tr><td colSpan={3} className="px-4 py-4 text-center text-stone-500">No department expenses recorded.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div className="rounded-lg border border-stone-200 bg-white overflow-hidden">
                    <div className="px-4 py-3 bg-stone-50 border-b border-stone-200 font-semibold text-xs text-stone-800">
                      Expense Types Breakdown
                    </div>
                    <table className="w-full text-left text-xs">
                      <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-semibold uppercase">
                        <tr>
                          <th className="px-4 py-2">Expense Type</th>
                          <th className="px-4 py-2">Code</th>
                          <th className="px-4 py-2 text-right">Count</th>
                          <th className="px-4 py-2 text-right font-bold">Total Incurred</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {projectDetails.expenseTypeBreakdown?.map((et) => (
                          <tr key={et.expenseTypeName}>
                            <td className="px-4 py-2.5 font-medium text-stone-900">{et.expenseTypeName}</td>
                            <td className="px-4 py-2.5 text-stone-600">{et.expenseTypeCode}</td>
                            <td className="px-4 py-2.5 text-right text-stone-600">{et.transactionCount}</td>
                            <td className="px-4 py-2.5 text-right font-bold text-stone-900">{formatCurrencyInr(et.amountPaise)}</td>
                          </tr>
                        ))}
                        {(!projectDetails.expenseTypeBreakdown || projectDetails.expenseTypeBreakdown.length === 0) && (
                          <tr><td colSpan={4} className="px-4 py-4 text-center text-stone-500">No expense type data recorded.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* SUBTAB: STAGES */}
              {projectSubTab === "stages" && (
                <div className="rounded-lg border border-stone-200 bg-white overflow-hidden">
                  <div className="px-4 py-3 bg-stone-50 border-b border-stone-200 font-semibold text-xs text-stone-800">
                    Project Stage Financials
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-semibold uppercase">
                      <tr>
                        <th className="px-4 py-2">Stage</th>
                        <th className="px-4 py-2 text-right">Transactions</th>
                        <th className="px-4 py-2 text-right font-bold">Total Incurred</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {projectDetails.stageBreakdown?.map((s, idx) => (
                        <tr key={`${s.stageName}-${idx}`}>
                          <td className="px-4 py-2.5 font-medium text-stone-900">{s.stageName}</td>
                          <td className="px-4 py-2.5 text-right text-stone-600">{s.transactionCount}</td>
                          <td className="px-4 py-2.5 text-right font-bold text-stone-900">{formatCurrencyInr(s.amountPaise)}</td>
                        </tr>
                      ))}
                      {(!projectDetails.stageBreakdown || projectDetails.stageBreakdown.length === 0) && (
                        <tr><td colSpan={3} className="px-4 py-4 text-center text-stone-500">No stage-specific expenses recorded.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* SUBTAB: LABOUR */}
              {projectSubTab === "labour" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 text-xs">
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Earned Wages:</span>
                      <p className="font-bold text-stone-900 text-base">{formatCurrencyInr(projectDetails.labourSummary?.totalEarnedWagesPaise ?? 0)}</p>
                    </div>
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Settled Wages:</span>
                      <p className="font-bold text-emerald-800 text-base">{formatCurrencyInr(projectDetails.labourSummary?.totalSettledWagesPaise ?? 0)}</p>
                    </div>
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Cash Paid:</span>
                      <p className="font-bold text-stone-800 text-base">{formatCurrencyInr(projectDetails.labourSummary?.totalPaidCashPaise ?? 0)}</p>
                    </div>
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Unsettled Wages:</span>
                      <p className="font-bold text-rose-800 text-base">{formatCurrencyInr(projectDetails.labourSummary?.unpaidWagesPaise ?? 0)}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* SUBTAB: VENDORS */}
              {projectSubTab === "vendors" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 text-xs">
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Incurred Bills:</span>
                      <p className="font-bold text-stone-900 text-base">{formatCurrencyInr(projectDetails.vendorSummary?.totalIncurredPaise ?? 0)}</p>
                    </div>
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Payments Disbursed:</span>
                      <p className="font-bold text-emerald-800 text-base">{formatCurrencyInr(projectDetails.vendorSummary?.totalPaidPaise ?? 0)}</p>
                    </div>
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Outstanding Payables:</span>
                      <p className="font-bold text-rose-800 text-base">{formatCurrencyInr(projectDetails.vendorSummary?.outstandingLiabilitiesPaise ?? 0)}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* SUBTAB: REIMBURSEMENTS */}
              {projectSubTab === "reimbursements" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 text-xs">
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Personal Expenses Claimed:</span>
                      <p className="font-bold text-stone-900 text-base">{formatCurrencyInr(projectDetails.reimbursementSummary?.totalPersonalExpensesPaise ?? 0)}</p>
                    </div>
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Reimbursements Paid:</span>
                      <p className="font-bold text-emerald-800 text-base">{formatCurrencyInr(projectDetails.reimbursementSummary?.totalReimbursedPaise ?? 0)}</p>
                    </div>
                    <div className="rounded-md border border-stone-200 p-3 bg-stone-50">
                      <span className="text-stone-500">Outstanding Reimbursements:</span>
                      <p className="font-bold text-rose-800 text-base">{formatCurrencyInr(projectDetails.reimbursementSummary?.outstandingReimbursementsPaise ?? 0)}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* SUBTAB: FUNDS & TRANSFERS */}
              {projectSubTab === "funds" && (
                <div className="space-y-4">
                  <div className="rounded-lg border border-stone-200 bg-white overflow-hidden">
                    <div className="px-4 py-3 bg-stone-50 border-b border-stone-200 font-semibold text-xs text-stone-800">
                      Custody Accounts Assigned to Project
                    </div>
                    <table className="w-full text-left text-xs">
                      <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-semibold uppercase">
                        <tr>
                          <th className="px-4 py-2">Account</th>
                          <th className="px-4 py-2">Holder & Role</th>
                          <th className="px-4 py-2 text-right">Available</th>
                          <th className="px-4 py-2 text-right">Reserved</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {projectDetails.funds?.accounts?.map((acc) => (
                          <tr key={acc.id}>
                            <td className="px-4 py-2.5 font-medium text-stone-900">{acc.name}</td>
                            <td className="px-4 py-2.5 text-stone-600">{acc.holderName} ({acc.holderRole})</td>
                            <td className="px-4 py-2.5 text-right font-bold text-emerald-800">{formatCurrencyInr(acc.availablePaise)}</td>
                            <td className="px-4 py-2.5 text-right text-stone-500">{formatCurrencyInr(acc.reservedPaise)}</td>
                          </tr>
                        ))}
                        {(!projectDetails.funds?.accounts || projectDetails.funds.accounts.length === 0) && (
                          <tr><td colSpan={4} className="px-4 py-4 text-center text-stone-500">No project-specific accounts found.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* SUBTAB: UNIFIED TRANSACTIONS */}
              {projectSubTab === "transactions" && (
                <div className="rounded-lg border border-stone-200 bg-white overflow-hidden">
                  <div className="px-4 py-3 bg-stone-50 border-b border-stone-200 font-semibold text-xs text-stone-800">
                    Unified Chronological Project Financial History
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-semibold uppercase">
                      <tr>
                        <th className="px-4 py-2">Date</th>
                        <th className="px-4 py-2">Type</th>
                        <th className="px-4 py-2">Description</th>
                        <th className="px-4 py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {projectDetails.unifiedTransactions?.map((tx, idx) => (
                        <tr key={`${tx.id}-${idx}`}>
                          <td className="px-4 py-2.5 whitespace-nowrap text-stone-600">{tx.date}</td>
                          <td className="px-4 py-2.5 font-semibold text-stone-800">{tx.type}</td>
                          <td className="px-4 py-2.5 text-stone-700">{tx.description}</td>
                          <td className="px-4 py-2.5 text-right font-bold text-stone-900">{formatCurrencyInr(tx.amountPaise)}</td>
                        </tr>
                      ))}
                      {(!projectDetails.unifiedTransactions || projectDetails.unifiedTransactions.length === 0) && (
                        <tr><td colSpan={4} className="px-4 py-4 text-center text-stone-500">No transactions recorded.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-between border-t border-stone-200 px-6 py-3 bg-stone-50 rounded-b-xl">
              <Link
                to={`/projects/${projectDetails.project.id}`}
                className="text-xs font-medium text-stone-700 hover:text-stone-900 underline"
              >
                Go to Project Master Page →
              </Link>
              <Button variant="secondary" className="h-8 px-4 text-xs" onClick={closeProjectDrilldown}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
