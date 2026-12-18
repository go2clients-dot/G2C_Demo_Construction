import { ManualEmployeePaymentForm } from "../components/attendance/ManualEmployeePaymentForm";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  CreditCard,
  Download,
  Edit2,
  Eye,
  FileCheck2,
  FileText,
  Filter,
  History,
  Lock,
  Printer,
  ReceiptIndianRupee,
  RefreshCw,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { PayrollReportsPanel } from "./payroll/PayrollReportsPanel";
import { PayrollPayslipDetails } from "./payroll/PayrollPayslipDetails";
import { clearPendingPayrollPayment, payrollPaymentStorageKey, readPendingPayrollPayment, savePendingPayrollPayment } from "../lib/payroll-payment-retry";
import { submitStoredPayrollPayment } from "../lib/payroll-payment-api";
import { formatCurrencyInr, formatInr, rupeesToPaise, type CalculationResult, type PayrollPayslip } from "@tavattam/shared";
import { Badge, Button, Card, Dialog, EmptyState, ErrorNotice, Input } from "../components/ui";
import { useAuth } from "../auth";
import { api, ApiClientError } from "../lib/api";
import { formatDate, formatDateTime, localIsoDate } from "../lib/dates";
import { PayrollHeader } from "./payroll/PayrollHeader";

interface DraftReadiness {
  ready: boolean;
  needsRecalculation: boolean;
  reasons: { code: string; message: string; count?: number }[];
}

interface DraftSummary {
  readyToGenerate: number;
  exceptions: number;
  needsRecalculation: number;
}

function readDraftBreakdown(item: PayrollRecordItem): CalculationResult | null {
  try {
    const snapshot = JSON.parse(item.calculationSnapshotJson ?? "null");
    return snapshot?.breakdown ?? snapshot?.result ?? null;
  } catch {
    return null;
  }
}

interface PayrollRecordItem {
  id: string;
  entryId?: string | null;
  payrollRunId: string | null;
  employeeId: string;
  employeeCode: string;
  fullName: string;
  department: string | null;
  designation: string | null;
  year: number;
  month: number;
  hasPayrollRecord?: boolean;
  readiness?: DraftReadiness | null;
  hasConfig?: boolean;
  status: string;
  configurationIssue?: string | null;
  monthlyGrossPaise: number | null;
  earnedGrossPaise: number | null;
  overtimeAmountPaise?: number | null;
  pendingOvertimeCount?: number;
  pfMode?: string | null;
  employeePfPaise?: number | null;
  esiApplicable?: boolean | number | null;
  employeeEsiPaise?: number | null;
  professionalTaxPaise?: number | null;
  totalDeductionsPaise: number | null;
  originalNetPayablePaise?: number | null;
  netPayableAdjustmentPaise?: number;
  adjustmentReason?: string | null;
  adjustedByName?: string | null;
  adjustedAt?: string | null;
  netPayablePaise: number | null;
  paidAmountPaise: number;
  balancePaise: number | null;
  calendarDays: number | null;
  payableDays: number | null;
  unpaidLeaveDays: number | null;
  lastPaymentDate: string | null;
  calculationSnapshotJson?: string | null;
}

interface StatutorySettings {
  showPfColumn?: boolean;
  showEsiColumn?: boolean;
  showPtColumn?: boolean;
}

interface PayrollSummary {
  year: number;
  month: number;
  runStatus: string;
  runId: string | null;
  totalEmployees: number;
  totalGrossPaise: number;
  totalDeductionsPaise: number;
  totalNetPaise: number;
  totalPaidPaise: number;
  totalBalancePaise: number;
  statusCounts: {
    draft: number;
    calculated: number;
    approved: number;
    partiallyPaid: number;
    paid: number;
  };
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function PayrollProcessingPage() {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const reportMode = searchParams.get("tab") === "reports";
  const disbursement = searchParams.get("disbursement");
  const employeeFocus = searchParams.get("employeeId");
  const periodParam = searchParams.get("period") ?? "";
  const entryPeriod = /^20\d{2}-(0[1-9]|1[0-2])$/.test(periodParam) ? periodParam : null;
  const statementRequested = searchParams.get("detail") === "statement";
  const handledStatement = useRef<string>();
  const [statementUnavailable, setStatementUnavailable] = useState(false);
  const canApprovePayroll = Boolean(user?.permissions.includes("payroll.approve"));
  const canProcessDrafts = Boolean(user?.permissions.includes("payroll.drafts"));
  const canRecordPayments = Boolean((user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") && user.permissions.includes("payroll.payments.record"));
  const [canRecordSalaryAdvances, setCanRecordSalaryAdvances] = useState(false);
  const [advanceItem, setAdvanceItem] = useState<PayrollRecordItem | null>(null);
  const [advanceBusy, setAdvanceBusy] = useState(false);
  const [advanceHistory, setAdvanceHistory] = useState<{
    outstandingAdvancePaise: number;
    advances: { id: string; amountPaise: number; paymentDate: string; reference: string }[];
  } | null>(null);
  const now = new Date();
  const [selectedYear, setSelectedYear] = useState(entryPeriod ? Number(entryPeriod.slice(0, 4)) : now.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(entryPeriod ? Number(entryPeriod.slice(5)) : now.getMonth() + 1);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [searchTerm, setSearchTerm] = useState("");

  const [records, setRecords] = useState<PayrollRecordItem[]>([]);
  const [totalRegularEmployees, setTotalRegularEmployees] = useState<number>(0);
  const [draftSummary, setDraftSummary] = useState<DraftSummary | null>(null);
  const [skippedDrafts, setSkippedDrafts] = useState<{ employeeId: string; fullName: string; reasons: DraftReadiness["reasons"] }[]>([]);
  const [summary, setSummary] = useState<PayrollSummary | null>(null);
  const [settings, setSettings] = useState<StatutorySettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  // Approval confirm dialog
  const [confirmApproveRun, setConfirmApproveRun] = useState(false);
  const [approveItem, setApproveItem] = useState<PayrollRecordItem | null>(null);
  const [approvalReason, setApprovalReason] = useState("");

  // Record payment dialog
  const [paymentItem, setPaymentItem] = useState<PayrollRecordItem | null>(null);
  const [paymentMode, setPaymentMode] = useState<"FULL" | "PARTIAL">("FULL");
  const [paymentAmountRupees, setPaymentAmountRupees] = useState("");
  const [paymentDate, setPaymentDate] = useState(localIsoDate());
  const [paymentMethod, setPaymentMethod] = useState<
    "BANK_TRANSFER" | "CHEQUE" | "CASH" | "UPI" | "NEFT_RTGS"
  >("BANK_TRANSFER");
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentNotes, setPaymentNotes] = useState("");
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [savingPayment, setSavingPayment] = useState(false);
  const paymentStorageKey = payrollPaymentStorageKey(user?.id ?? "");
  const [pendingPayment, setPendingPayment] = useState<ReturnType<typeof readPendingPayrollPayment>>(null);
  const [reconciliationError, setReconciliationError] = useState<string | null>(null);

  useEffect(() => {
    if (!canRecordPayments || reportMode) return;
    function restorePayment() {
      try {
        setPendingPayment(readPendingPayrollPayment(window.localStorage, paymentStorageKey));
      } catch (err) {
        setReconciliationError(err instanceof Error ? err.message : "Could not read the payment request");
      }
    }
    restorePayment();
    window.addEventListener("storage", restorePayment);
    return () => window.removeEventListener("storage", restorePayment);
  }, [canRecordPayments, reportMode, paymentStorageKey]);

  // Payment history dialog
  const [historyItem, setHistoryItem] = useState<PayrollRecordItem | null>(null);
  const [paymentsHistory, setPaymentsHistory] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Payslip modal
  const [payslipData, setPayslipData] = useState<PayrollPayslip | null>(null);
  const [payslipLoading, setPayslipLoading] = useState(false);

  // Breakdown modal
  const [breakdownItem, setBreakdownItem] = useState<PayrollRecordItem | null>(null);

  // Net Payable inline edit state
  const [editingNetId, setEditingNetId] = useState<string | null>(null);
  const [editingNetAmountRupees, setEditingNetAmountRupees] = useState("");
  const [editingNetReason, setEditingNetReason] = useState("");
  const [editingNetError, setEditingNetError] = useState<string | null>(null);
  const [savingNetId, setSavingNetId] = useState<string | null>(null);

  const fetchRecords = async () => {
    const reqId = ++requestIdRef.current;
    try {
      setLoading(true);
      setError(null);
      const recRes = await api<{
        items: PayrollRecordItem[];
        summary?: PayrollSummary;
        totalRegularEmployees?: number;
        calculatedEmployeesCount?: number;
        settings?: StatutorySettings;
        draftReadiness?: DraftSummary | null;
        canRecordSalaryAdvances?: boolean;
      }>(`/payroll/records?year=${selectedYear}&month=${selectedMonth}&status=${statusFilter}`);

      if (reqId !== requestIdRef.current) return;

      const sumRes =
        recRes.summary ??
        (await api<PayrollSummary>(`/payroll/summary?year=${selectedYear}&month=${selectedMonth}`));

      if (reqId !== requestIdRef.current) return;

      setRecords(recRes.items);
      setCanRecordSalaryAdvances(Boolean(recRes.canRecordSalaryAdvances));
      setDraftSummary(recRes.draftReadiness ?? null);
      setTotalRegularEmployees(recRes.totalRegularEmployees ?? recRes.items.length);
      if (recRes.settings) {
        setSettings(recRes.settings);
      }
      setSummary(sumRes);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setError(err instanceof ApiClientError ? err.message : "Failed to load payroll records");
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!reportMode) void fetchRecords();
    return () => { requestIdRef.current++; };
  }, [selectedYear, selectedMonth, statusFilter, reportMode]);

  const startEditNetPayable = (item: PayrollRecordItem) => {
    if (item.hasPayrollRecord === false || item.status === "PAID") return;
    setEditingNetId(item.id);
    setEditingNetAmountRupees(((item.netPayablePaise ?? 0) / 100).toString());
    setEditingNetReason(item.adjustmentReason || "Authorized payroll adjustment");
    setEditingNetError(null);
  };

  const cancelEditNetPayable = () => {
    setEditingNetId(null);
    setEditingNetAmountRupees("");
    setEditingNetReason("");
    setEditingNetError(null);
  };

  const handleSaveNetPayable = async (item: PayrollRecordItem) => {
    if (savingNetId) return;
    setEditingNetError(null);

    const parsedRupees = parseFloat(editingNetAmountRupees);
    if (isNaN(parsedRupees) || parsedRupees < 0) {
      setEditingNetError("Enter a valid non-negative amount");
      return;
    }

    const revisedPaise = Math.round(parsedRupees * 100);
    if (revisedPaise < item.paidAmountPaise) {
      setEditingNetError(
        `Cannot be less than paid (${formatInr(item.paidAmountPaise)})`,
      );
      return;
    }

    const trimmedReason = editingNetReason.trim();
    if (trimmedReason.length < 3) {
      setEditingNetError("Enter a brief adjustment reason");
      return;
    }

    try {
      setSavingNetId(item.id);
      await api(`/payroll/entries/${item.id}/net-payable`, {
        method: "PATCH",
        body: JSON.stringify({
          netPayablePaise: revisedPaise,
          reason: trimmedReason,
        }),
      });
      setSuccessNotice(`Net Payable updated to ${formatInr(revisedPaise)} for ${item.fullName}`);
      cancelEditNetPayable();
      await fetchRecords();
      setTimeout(() => setSuccessNotice(null), 4000);
    } catch (err) {
      setEditingNetError(
        err instanceof ApiClientError ? err.message : (err as Error).message,
      );
    } finally {
      setSavingNetId(null);
    }
  };

  const writeDrafts = async (recalculateEmployeeId?: string) => {
    try {
      setActionLoading(true);
      setError(null);
      setSuccessNotice(null);
      setSkippedDrafts([]);
      const result = await api<{ count: number; unchangedCount: number; skipped: typeof skippedDrafts }>(
        recalculateEmployeeId ? "/payroll/calculation/calculate" : "/payroll/drafts/generate", {
          method: "POST", body: JSON.stringify({ year: selectedYear, month: selectedMonth, employeeId: recalculateEmployeeId }),
        },
      );
      await fetchRecords();
      if (!recalculateEmployeeId) setSkippedDrafts(result.skipped);
      if (recalculateEmployeeId && result.skipped.length) setError(result.skipped[0]?.reasons.map(({ message }) => message).join(". ") ?? "");
      else setSuccessNotice(`${result.count} ${recalculateEmployeeId ? "recalculated" : "drafts generated"} · ${result.unchangedCount} unchanged · ${result.skipped.length} skipped`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Could not update payroll drafts");
    } finally {
      setActionLoading(false);
    }
  };

  const handleApproveEntireRun = async () => {
    if (!summary?.runId) return;
    try {
      setActionLoading(true);
      setError(null);
      await api(`/payroll/runs/${summary.runId}/approve`, {
        method: "POST", body: JSON.stringify({ reason: approvalReason }),
      });
      setSuccessNotice(`Payroll run for ${MONTH_NAMES[selectedMonth - 1]} ${selectedYear} has been approved!`);
      setConfirmApproveRun(false);
      await fetchRecords();
      setTimeout(() => setSuccessNotice(null), 4000);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to approve payroll");
    } finally {
      setActionLoading(false);
    }
  };

  const handleApproveSingle = async (entryId: string, name: string) => {
    try {
      setActionLoading(true);
      await api(`/payroll/entries/${entryId}/approve`, {
        method: "POST", body: JSON.stringify({ reason: approvalReason }),
      });
      setApproveItem(null);
      setSuccessNotice(`Salary approved for ${name}`);
      await fetchRecords();
      setTimeout(() => setSuccessNotice(null), 4000);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to approve salary");
    } finally {
      setActionLoading(false);
    }
  };

  const openPaymentModal = (item: PayrollRecordItem) => {
    if (pendingPayment || reconciliationError) {
      setError("Resolve the saved payment request before recording another payment.");
      return;
    }
    setPaymentItem(item);
    setPaymentMode("FULL");
    setPaymentAmountRupees(((item.balancePaise ?? 0) / 100).toString());
    setPaymentDate(localIsoDate());
    setPaymentMethod("BANK_TRANSFER");
    setPaymentReference("");
    setPaymentNotes("");
    setPaymentError(null);
  };

  const handlePaymentModeChange = (mode: "FULL" | "PARTIAL") => {
    setPaymentMode(mode);
    if (!paymentItem) return;
    if (mode === "FULL") {
      setPaymentAmountRupees(((paymentItem.balancePaise ?? 0) / 100).toString());
    } else {
      setPaymentAmountRupees("");
    }
  };

  const handleSavePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentItem) return;

    try {
      setSavingPayment(true);
      setPaymentError(null);

      const amountPaise = rupeesToPaise(paymentAmountRupees.trim());
      if (amountPaise <= 0) throw new Error("Please enter a valid positive payment amount");
      if (amountPaise > (paymentItem.balancePaise ?? 0)) {
        throw new Error("Payment amount cannot exceed the outstanding balance");
      }

      const payment = {
        payrollEntryId: paymentItem.id, amountPaise, paymentDate, paymentMethod,
        referenceNumber: paymentReference.trim(), notes: paymentNotes.trim(),
      };
      const saved = savePendingPayrollPayment(window.localStorage, paymentStorageKey, payment);
      setPendingPayment(saved);
      setPaymentItem(null);
      await resolvePaymentRequest(saved, false);
    } catch (err) {
      setPaymentError(err instanceof ApiClientError ? err.message : (err as Error).message);
    } finally {
      setSavingPayment(false);
    }
  };

  async function resolvePaymentRequest(payment: NonNullable<typeof pendingPayment>, reconcile: boolean) {
    setSavingPayment(true);
    setReconciliationError(null);
    try {
      const outcome = await submitStoredPayrollPayment(payment, reconcile);
      clearPendingPayrollPayment(window.localStorage, paymentStorageKey, payment);
      setPendingPayment(readPendingPayrollPayment(window.localStorage, paymentStorageKey));
      setError(null);
      setSuccessNotice("status" in outcome && outcome.status === "NOT_RECORDED"
        ? "No payment was recorded for the previous request. Check the actual disbursement before entering a replacement."
        : `Payment of ${formatInr(payment.amountPaise)} confirmed in payroll history.`);
      if (!("status" in outcome) || outcome.status === "RECORDED") {
        window.dispatchEvent(new Event("tavattam:balance-updated"));
      }
      await fetchRecords();
    } catch (err) {
      setReconciliationError(err instanceof Error ? err.message : "Could not confirm the payment request");
    } finally {
      setSavingPayment(false);
    }
  }

  useEffect(() => {
    if (!advanceItem) return;
    let active = true;
    void api<NonNullable<typeof advanceHistory>>(`/payroll/employees/${advanceItem.employeeId}/salary-advances`)
      .then((history) => { if (active) setAdvanceHistory(history); })
      .catch(() => { /* Balance is informational and does not affect advance posting. */ });
    return () => { active = false; };
  }, [advanceItem]);

  function openAdvance(item: PayrollRecordItem) {
    setAdvanceHistory(null);
    setAdvanceItem(item);
  }

  const openHistoryModal = async (item: PayrollRecordItem) => {
    setHistoryItem(item);
    setHistoryLoading(true);
    try {
      const res = await api<{ items: any[] }>(`/payroll/entries/${item.id}/payments`);
      setPaymentsHistory(res.items);
    } catch (err) {
      setError("Failed to load payment history");
    } finally {
      setHistoryLoading(false);
    }
  };

  const openPayslipModal = useCallback(async (item: PayrollRecordItem) => {
    setPayslipLoading(true);
    try {
      const res = await api<{ payslip: PayrollPayslip }>(`/payroll/entries/${item.id}/payslip`);
      setPayslipData(res.payslip);
    } catch (err) {
      setError("Failed to load payslip");
    } finally {
      setPayslipLoading(false);
    }
  }, []);

  const shownPeriod = `${selectedYear}-${String(selectedMonth).padStart(2, "0")}`;
  useEffect(() => {
    if (!statementRequested || !employeeFocus || entryPeriod !== shownPeriod || reportMode || loading || error) return;
    const key = `${employeeFocus}:${entryPeriod}`;
    if (handledStatement.current === key) return;
    handledStatement.current = key;
    const item = records.find((record) => record.employeeId === employeeFocus);
    if (item && item.hasPayrollRecord !== false && ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(item.status)) {
      void openPayslipModal(item);
    } else setStatementUnavailable(true);
  }, [employeeFocus, entryPeriod, error, loading, openPayslipModal, records, reportMode, shownPeriod, statementRequested]);

  const showPf = settings ? Boolean(settings.showPfColumn) : true;
  const showEsi = settings ? Boolean(settings.showEsiColumn) : true;
  const showPt = settings ? Boolean(settings.showPtColumn) : true;

  const filteredRecords = records.filter((item) => {
    if (employeeFocus && item.employeeId !== employeeFocus) return false;
    if (disbursement === "salary" && ((item.balancePaise ?? 0) <= 0 || !["APPROVED", "PARTIALLY_PAID"].includes(item.status))) return false;
    const q = searchTerm.toLowerCase().trim();
    if (!q) return true;
    return (
      item.fullName.toLowerCase().includes(q) ||
      item.employeeCode.toLowerCase().includes(q) ||
      (item.department && item.department.toLowerCase().includes(q))
    );
  });

  if (reportMode) return <div className="mx-auto max-w-7xl p-4 sm:p-7"><PayrollReportsPanel /></div>;

  return (
    <div className="p-4 sm:p-7 max-w-7xl mx-auto">
      <PayrollHeader
        title={disbursement === "salary" ? "Salary payments" : disbursement === "advance" ? "Salary advances" : "Payroll Management"}
        hideTabs
        action={<>
          {(disbursement === "salary" || disbursement === "advance") &&
            <Link to="/company-expenses" className="inline-flex rounded-md border border-stone-200 px-3 py-2 text-sm font-medium">Company Expenses</Link>}
          <Link to="/payroll/records?tab=reports" className="inline-flex rounded-md border border-stone-200 px-3 py-2 text-sm font-medium">Payroll reports</Link>
          {canApprovePayroll && summary &&
          summary.totalEmployees > 0 &&
          summary.runStatus !== "APPROVED" &&
          summary.runStatus !== "PAID" ? (
            <Button
              variant="primary"
              onClick={() => { setApprovalReason(""); setConfirmApproveRun(true); }}
              disabled={actionLoading}
            >
              <FileCheck2 size={16} /> Approve Entire Month
            </Button>
          ) : null}
        </>}
      />
      {employeeFocus && (
        <div className="mb-4 flex flex-wrap items-center gap-3 text-sm text-slate-600">
          <Link to="/payroll/records" className="font-medium text-blue-700 hover:underline">Show all employees</Link>
          {statementUnavailable && entryPeriod === shownPeriod && <span role="status">No finalized salary statement is available for this month.</span>}
        </div>
      )}

      {error && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <div className="flex items-center gap-2">
            <AlertCircle size={16} className="shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
          <Button variant="secondary" onClick={fetchRecords} disabled={loading}>
            <RefreshCw size={14} /> Retry
          </Button>
        </div>
      )}
      {successNotice && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <CheckCircle2 size={16} />
          {successNotice}
        </div>
      )}
      {canRecordPayments && (pendingPayment || reconciliationError) && (
        <Card className="mb-4 space-y-3 border-amber-300 p-4" aria-live="polite">
          <p className="font-semibold">Payroll payment awaiting confirmation</p>
          {pendingPayment && <p className="text-sm">
            {records.find((record) => record.id === pendingPayment.payrollEntryId)?.fullName ?? "Salary payment"}
            {" · "}{formatInr(pendingPayment.amountPaise)} · {pendingPayment.paymentDate} · {pendingPayment.paymentMethod.replaceAll("_", " ")}
          </p>}
          {reconciliationError && <ErrorNotice message={reconciliationError} />}
          {pendingPayment && <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={savingPayment} onClick={() => void resolvePaymentRequest(pendingPayment, false)}>Retry original request</Button>
            <Button variant="secondary" disabled={savingPayment} onClick={() => void resolvePaymentRequest(pendingPayment, true)}>Reconcile previous request</Button>
          </div>}
        </Card>
      )}

      {/* Month, Year & Status Filter */}
      <Card className="mb-6 p-4 bg-white border border-stone-200">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Calendar size={18} className="text-stone-500" />
            <span className="text-xs font-semibold text-stone-600">Payroll Month:</span>
            <select
              value={selectedMonth}
              disabled={actionLoading}
              onChange={(e) => { setSelectedMonth(Number(e.target.value)); setStatusFilter("ALL"); setSkippedDrafts([]); }}
              className="rounded-md border border-stone-200 bg-white px-3 py-1.5 text-sm font-semibold text-stone-900 focus:outline-none focus:ring-1 focus:ring-stone-900"
            >
              {MONTH_NAMES.map((name, i) => (
                <option key={i + 1} value={i + 1}>
                  {name}
                </option>
              ))}
            </select>

            <select
              value={selectedYear}
              disabled={actionLoading}
              onChange={(e) => { setSelectedYear(Number(e.target.value)); setStatusFilter("ALL"); setSkippedDrafts([]); }}
              className="rounded-md border border-stone-200 bg-white px-3 py-1.5 text-sm font-semibold text-stone-900 focus:outline-none focus:ring-1 focus:ring-stone-900"
            >
              {[2024, 2025, 2026, 2027, 2028].map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <Filter size={15} className="text-stone-400" />
            <span className="text-xs font-medium text-stone-500">Filter Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-md border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 focus:outline-none focus:ring-1 focus:ring-stone-900"
            >
              <option value="ALL">All Statuses</option>
              {draftSummary && <>
                <option value="READY_TO_GENERATE">Ready to generate</option>
                <option value="PAYROLL_NOT_READY">Payroll exceptions</option>
                <option value="DRAFT">Draft</option>
              </>}
              <option value="CALCULATED">Calculated</option>
              <option value="APPROVED">Approved</option>
              <option value="PARTIALLY_PAID">Partially Paid</option>
              <option value="PAID">Fully Paid</option>
              <option value="NEEDS_CONFIGURATION">Needs Configuration</option>
              <option value="ATTENDANCE_INCOMPLETE">Attendance incomplete</option>
            </select>
          </div>
        </div>
      </Card>

      {draftSummary && (
        <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <h2 className="text-sm font-semibold">Automated Payroll</h2>
            <p className="mt-1 text-xs text-stone-600">
              {draftSummary.readyToGenerate} ready to generate · {draftSummary.exceptions} with exceptions · {draftSummary.needsRecalculation} drafts need recalculation
            </p>
          </div>
          {canProcessDrafts && <Button onClick={() => void writeDrafts()} disabled={loading || actionLoading}>
            Generate Payroll Drafts
          </Button>}
        </Card>
      )}

      {draftSummary && skippedDrafts.length > 0 && (
        <details className="mb-6 rounded-md border border-stone-200 bg-white p-4 text-sm">
          <summary className="cursor-pointer font-medium">{skippedDrafts.length} employees skipped in the last generation</summary>
          <ul className="mt-3 max-h-60 space-y-2 overflow-y-auto text-xs">
            {skippedDrafts.map(({ employeeId, fullName, reasons }) => (
              <li key={employeeId}>
                <span className="font-semibold">{fullName}</span>
                <span className="ml-2 text-stone-600">{reasons.map(({ message, count }) => count ? `${message} (${count})` : message).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* Summary KPI Cards */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-6">
          <Card className="p-3 bg-stone-50 border border-stone-200">
            <p className="text-[11px] font-semibold text-stone-500 uppercase tracking-wider">
              Total Gross
            </p>
            <p className="text-base font-bold text-stone-900 mt-1">
              {formatInr(summary.totalGrossPaise)}
            </p>
            <p className="text-[10px] text-stone-400 mt-0.5">{summary.totalEmployees} calculated</p>
          </Card>

          <Card className="p-3 bg-stone-50 border border-stone-200">
            <p className="text-[11px] font-semibold text-stone-500 uppercase tracking-wider">
              Deductions
            </p>
            <p className="text-base font-bold text-red-700 mt-1">
              {formatInr(summary.totalDeductionsPaise)}
            </p>
            <p className="text-[10px] text-stone-400 mt-0.5">PF, ESI, PT, advances</p>
          </Card>

          <Card className="p-3 bg-stone-50 border border-stone-200">
            <p className="text-[11px] font-semibold text-stone-500 uppercase tracking-wider">
              Net Payable
            </p>
            <p className="text-base font-bold text-stone-900 mt-1">
              {formatInr(summary.totalNetPaise)}
            </p>
            <p className="text-[10px] text-stone-400 mt-0.5">Approved take-home</p>
          </Card>

          <Card className="p-3 bg-emerald-50/60 border border-emerald-200">
            <p className="text-[11px] font-semibold text-emerald-800 uppercase tracking-wider">
              Disbursed Paid
            </p>
            <p className="text-base font-bold text-emerald-900 mt-1">
              {formatInr(summary.totalPaidPaise)}
            </p>
            <p className="text-[10px] text-emerald-700 mt-0.5">
              {summary.statusCounts.paid} fully paid
            </p>
          </Card>

          <Card className="p-3 bg-amber-50/60 border border-amber-200">
            <p className="text-[11px] font-semibold text-amber-800 uppercase tracking-wider">
              Balance Due
            </p>
            <p className="text-base font-bold text-amber-900 mt-1">
              {formatInr(summary.totalBalancePaise)}
            </p>
            <p className="text-[10px] text-amber-700 mt-0.5">
              {summary.statusCounts.partiallyPaid} partial, {summary.statusCounts.approved} approved
            </p>
          </Card>
        </div>
      )}

      {/* Search Input */}
      {records.length > 0 && (
        <div className="mb-4 flex items-center justify-between">
          <div className="relative w-full max-w-sm">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
            <Input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search employees..."
              className="pl-9 text-xs"
            />
          </div>
          <span className="text-xs text-stone-500">
            {filteredRecords.length} {filteredRecords.length === 1 ? "employee" : "employees"} shown
          </span>
        </div>
      )}

      {/* Payroll Records Table */}
      <Card className="overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-stone-500">
            Loading and calculating payroll records...
          </div>
        ) : error && records.length === 0 ? (
          <div className="p-10 text-center">
            <AlertCircle size={28} className="mx-auto mb-2 text-red-600" />
            <p className="text-sm font-semibold text-stone-900">Unable to load employee payroll records</p>
            <p className="mt-1 text-xs text-stone-500">{error}</p>
            <Button variant="secondary" className="mt-4" onClick={fetchRecords}>
              <RefreshCw size={14} /> Retry
            </Button>
          </div>
        ) : totalRegularEmployees === 0 ? (
          <EmptyState title="No regular employees found" />
        ) : filteredRecords.length === 0 ? (
          <EmptyState title="No matching employees found" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-stone-200 bg-stone-100 text-[11px] font-semibold uppercase tracking-wider text-stone-600">
                <tr>
                  <th className="px-3 py-3">Employee</th>
                  <th className="px-3 py-3">Department</th>
                  <th className="px-3 py-3 text-right">Gross Salary</th>
                  <th className="px-3 py-3 text-right">Overtime</th>
                  {showPf && <th className="px-3 py-3 text-right">PF</th>}
                  {showEsi && <th className="px-3 py-3 text-right">ESI</th>}
                  {showPt && <th className="px-3 py-3 text-right">PT</th>}
                  <th className="px-3 py-3 text-right">Deductions</th>
                  <th className="px-3 py-3 text-right">Net Payable</th>
                  <th className="px-3 py-3 text-right text-emerald-800">Paid</th>
                  <th className="px-3 py-3 text-right text-amber-800">Balance</th>
                  <th className="px-3 py-3 text-center">Status</th>
                  <th className="px-3 py-3">Payment Date</th>
                  <th className="px-3 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200 bg-white text-xs">
                {filteredRecords.map((item) => {
                  const isUncalculated = item.hasPayrollRecord === false;
                  const isFuture = item.status === "FUTURE_PERIOD";
                  const placeholderLabel = item.status === "READY_TO_GENERATE" ? "Ready to generate"
                    : item.status === "PAYROLL_NOT_READY" ? "Payroll exceptions"
                    : isFuture ? "—" : item.status === "ATTENDANCE_INCOMPLETE" ? "Payroll on hold" : "Needs Configuration";
                  const draft = ["DRAFT", "CALCULATED"].includes(item.status);
                  const canApprove = draft && (!item.readiness || (item.readiness.ready && !item.readiness.needsRecalculation));
                  const grossToDisplay = isUncalculated
                    ? item.monthlyGrossPaise
                    : (item.earnedGrossPaise ?? item.monthlyGrossPaise);

                  return (
                    <tr key={item.id} className="hover:bg-stone-50 transition-colors">
                      <td className="px-3 py-2.5 font-medium text-stone-900">
                        <div>{item.fullName}</div>
                        <div className="font-mono text-[10px] text-stone-500">{item.employeeCode}</div>
                        {!item.readiness && (item as any).attendanceCompletionStatus === "INCOMPLETE" && (
                          <span className="inline-block mt-0.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 border border-amber-200">
                            Attendance Incomplete
                          </span>
                        )}
                        {item.readiness?.needsRecalculation && (
                          <span className="block text-[10px] text-amber-800">Recalculation required</span>
                        )}
                        {item.readiness?.reasons.filter(({ code }) => code !== "PAYROLL_LOCKED").map(({ code, message, count }) => (
                          <span key={code} className="block text-[10px] text-amber-800">{message}{count ? ` (${count})` : ""}</span>
                        ))}
                      </td>
                      <td className="px-3 py-2.5 text-stone-600">{item.department || "—"}</td>
                      <td className="px-3 py-2.5 text-right font-medium text-stone-800">
                        {grossToDisplay != null && grossToDisplay > 0 ? (
                          formatInr(grossToDisplay)
                        ) : (
                          <span className="italic text-amber-700">Needs Configuration</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {item.overtimeAmountPaise == null ? "—" : formatInr(item.overtimeAmountPaise)}
                        {Boolean(item.pendingOvertimeCount) && <div className="text-[10px] text-amber-800">Overtime review pending</div>}
                      </td>
                      {showPf && (
                        <td className="px-3 py-2.5 text-right text-stone-700">
                          {isUncalculated ? (
                            <span className="italic text-stone-400">{placeholderLabel}</span>
                          ) : (
                            formatInr(item.employeePfPaise ?? 0)
                          )}
                        </td>
                      )}
                      {showEsi && (
                        <td className="px-3 py-2.5 text-right text-stone-700">
                          {isUncalculated ? (
                            <span className="italic text-stone-400">{placeholderLabel}</span>
                          ) : (
                            formatInr(item.employeeEsiPaise ?? 0)
                          )}
                        </td>
                      )}
                      {showPt && (
                        <td className="px-3 py-2.5 text-right text-stone-700">
                          {isUncalculated ? (
                            <span className="italic text-stone-400">{placeholderLabel}</span>
                          ) : (
                            formatInr(item.professionalTaxPaise ?? 0)
                          )}
                        </td>
                      )}
                      <td className="px-3 py-2.5 text-right text-red-700">
                        {isUncalculated ? (
                          <span className="italic text-stone-400">{placeholderLabel}</span>
                        ) : (
                          `-${formatInr(item.totalDeductionsPaise ?? 0)}`
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold text-stone-900">
                        {isUncalculated ? (
                          <span className="font-normal italic text-stone-400">{placeholderLabel}</span>
                        ) : editingNetId === item.id ? (
                          <div className="inline-flex flex-col items-end gap-1">
                            <div className="inline-flex items-center gap-1">
                              <span className="text-[11px] font-medium text-stone-500">₹</span>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={editingNetAmountRupees}
                                onChange={(e) => setEditingNetAmountRupees(e.target.value)}
                                className="w-24 rounded border border-stone-300 bg-white px-2 py-0.5 text-right text-xs font-semibold text-stone-900 focus:border-stone-900 focus:outline-none"
                                autoFocus
                              />
                              <button
                                type="button"
                                onClick={() => handleSaveNetPayable(item)}
                                disabled={savingNetId === item.id}
                                className="inline-flex items-center gap-0.5 rounded bg-stone-900 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-stone-800 disabled:opacity-50"
                                title="Save adjusted Net Payable"
                              >
                                <Check size={11} /> {savingNetId === item.id ? "..." : "Save"}
                              </button>
                              <button
                                type="button"
                                onClick={cancelEditNetPayable}
                                disabled={savingNetId === item.id}
                                className="inline-flex items-center gap-0.5 rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-stone-700 hover:bg-stone-100"
                                title="Cancel editing"
                              >
                                <X size={11} /> Cancel
                              </button>
                            </div>
                            <input
                              type="text"
                              value={editingNetReason}
                              onChange={(e) => setEditingNetReason(e.target.value)}
                              placeholder="Adjustment reason..."
                              className="w-48 rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] font-normal text-stone-700 focus:border-stone-900 focus:outline-none"
                            />
                            {editingNetError && (
                              <span className="text-[10px] font-medium text-red-600">
                                {editingNetError}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="inline-flex flex-col items-end">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <span>{formatInr(item.netPayablePaise ?? 0)}</span>
                              {canApprovePayroll && item.status !== "PAID" && (
                                <button
                                  type="button"
                                  onClick={() => startEditNetPayable(item)}
                                  className="rounded p-1 text-stone-400 hover:bg-stone-200 hover:text-stone-800 transition"
                                  title="Edit Net Payable amount"
                                  aria-label={`Edit Net Payable for ${item.fullName}`}
                                >
                                  <Edit2 size={12} />
                                </button>
                              )}
                            </div>
                            {Boolean(item.netPayableAdjustmentPaise) && (
                              <span
                                className="text-[10px] font-normal text-amber-800"
                                title={`Original Calculated Net: ${formatInr(item.originalNetPayablePaise ?? item.netPayablePaise ?? 0)}${item.adjustmentReason ? ` • Reason: ${item.adjustmentReason}` : ""}${item.adjustedByName ? ` • By: ${item.adjustedByName}` : ""}`}
                              >
                                Orig: {formatInr(item.originalNetPayablePaise ?? item.netPayablePaise ?? 0)}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-medium text-emerald-700">
                        {isUncalculated ? (
                          <span className="text-stone-400">—</span>
                        ) : (
                          formatInr(item.paidAmountPaise)
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold text-amber-800">
                        {isUncalculated ? (
                          <span className="font-normal italic text-stone-400">{placeholderLabel}</span>
                        ) : (
                          formatInr(item.balancePaise ?? 0)
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        {isUncalculated ? (
                          isFuture ? (
                            <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-medium text-stone-600 ring-1 ring-inset ring-stone-200">
                              Future Period
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 ring-1 ring-inset ring-amber-200">
                              {placeholderLabel}
                            </span>
                          )
                        ) : (
                          <Badge value={item.status} />
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-stone-600">
                        {item.lastPaymentDate ? formatDate(item.lastPaymentDate) : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {isUncalculated ? (
                          <span
                            className="text-[11px] italic text-stone-500"
                            title={item.configurationIssue || undefined}
                          >
                            {item.readiness ? "—" : item.configurationIssue || "Needs Configuration"}
                          </span>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            {/* Approve individual */}
                            {canApprovePayroll && (draftSummary ? canApprove : item.status === "CALCULATED") && (
                              <button
                                type="button"
                                onClick={() => { setApprovalReason(""); setApproveItem(item); }}
                                className="inline-flex items-center gap-1 rounded bg-stone-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-stone-800 transition"
                                title="Approve salary for payment"
                              >
                                <FileCheck2 size={12} /> Approve
                              </button>
                            )}

                            {canProcessDrafts && draftSummary && draft && item.readiness?.ready && (
                              <button type="button" disabled={actionLoading || loading}
                                className="rounded px-2 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                                onClick={() => void writeDrafts(item.employeeId)}>Recalculate</button>
                            )}
                            {draftSummary && item.calculationSnapshotJson && (
                              <button type="button" className="rounded px-2 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                                onClick={() => setBreakdownItem(item)}>Breakdown</button>
                            )}

                            {/* Pay button (enabled if approved or partially paid) */}
                            {canRecordPayments && (item.balancePaise ?? 0) > 0 && ["APPROVED", "PARTIALLY_PAID"].includes(item.status) && (
                              <button
                                type="button"
                                onClick={() => openPaymentModal(item)}
                                className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-800 transition"
                                title="Record salary payment"
                              >
                                <CreditCard size={12} /> Record payment
                              </button>
                            )}

                            {canRecordPayments && canRecordSalaryAdvances && (
                              <button type="button" onClick={() => openAdvance(item)}
                                className="rounded px-2 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100">
                                Salary advance
                              </button>
                            )}

                            {/* Payment history */}
                            {item.paidAmountPaise > 0 && (
                              <button
                                type="button"
                                onClick={() => openHistoryModal(item)}
                                className="inline-flex items-center rounded p-1 text-stone-500 hover:bg-stone-200 transition"
                                title="View disbursement records"
                              >
                                <History size={13} />
                              </button>
                            )}

                            {/* Payslip */}
                            {!draft && <button
                              type="button"
                              onClick={() => openPayslipModal(item)}
                              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100 transition"
                              title="Generate employee payslip"
                            >
                              <FileText size={12} /> Payslip
                            </button>}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {breakdownItem && (
        <Dialog open title={`Salary breakdown for ${breakdownItem.fullName}`} onClose={() => setBreakdownItem(null)}>
          {(() => {
            const value = readDraftBreakdown(breakdownItem);
            if (!value) return <p className="text-sm text-stone-600">No calculation snapshot is available.</p>;
            const amounts = [
              ["Monthly gross", value.monthlyGrossPaise],
              ["Unpaid deductions", value.unpaidDeductionPaise],
              ["Earned base salary", value.earnedGrossPaise],
              ["Overtime earnings", value.overtimeAmountPaise ?? 0],
              ["Employee PF", value.employeePfPaise],
              ["Employee ESI", value.employeeEsiPaise],
              ["Professional tax", value.professionalTaxPaise],
              ["Advance recovery", value.advanceRecoveryPaise],
              ["Other deductions", value.otherDeductionsPaise - (value.attendanceFineDeductionPaise ?? 0)],
              ...(value.attendanceFineDeductionPaise ? [["Approved attendance fines", value.attendanceFineDeductionPaise] as const] : []),
              ["Calculated net", value.netPayablePaise],
            ] as const;
            return <div className="space-y-3">
              <p className="text-sm text-stone-600">{value.payableDays} payable days out of {value.calendarDays}</p>
              <dl className="divide-y divide-stone-100 text-sm">
                {amounts.map(([label, amount]) => <div className="flex justify-between gap-3 py-1.5" key={label}>
                  <dt>{label}</dt><dd className="font-medium">{formatInr(amount)}</dd>
                </div>)}
              </dl>
              {Boolean(breakdownItem.netPayableAdjustmentPaise) && <p className="text-sm">
                Net payable after adjustment {formatInr(breakdownItem.netPayablePaise ?? 0)}
              </p>}
            </div>;
          })()}
        </Dialog>
      )}

      {approveItem && (
        <Dialog open title={`Approve payroll for ${approveItem.fullName}`} onClose={() => setApproveItem(null)}>
          <div className="space-y-4 text-sm">
            <p>Approve {formatInr(approveItem.netPayablePaise ?? 0)} for this payroll month.</p>
            <label className="block">Approval reason (optional)
              <Input value={approvalReason} maxLength={500} onChange={(event) => setApprovalReason(event.target.value)} />
            </label>
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setApproveItem(null)}>Cancel</Button>
              <Button disabled={actionLoading} onClick={() => void handleApproveSingle(approveItem.id, approveItem.fullName)}>Approve</Button>
            </div>
          </div>
        </Dialog>
      )}

      {/* Approve Entire Month Confirmation Dialog */}
      {confirmApproveRun && (
        <Dialog
          open={confirmApproveRun}
          title={`Approve Payroll for ${MONTH_NAMES[selectedMonth - 1]} ${selectedYear}?`}
          onClose={() => setConfirmApproveRun(false)}
        >
          <div className="space-y-4 text-sm text-stone-600">
            <p>
              Approve all remaining payroll drafts for this month?
            </p>
            <div className="rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              <p className="font-semibold">Note on Financial Integrity:</p>
              <p className="mt-0.5">
                Once approved, attendance and salary calculations will be locked to preserve audit snapshots. You will be able to record disbursements and issue official payslips.
              </p>
            </div>
            <label className="block">Approval reason (optional)
              <Input value={approvalReason} maxLength={500} onChange={(event) => setApprovalReason(event.target.value)} />
            </label>
            <div className="flex justify-end gap-3 pt-2">
              <Button variant="secondary" onClick={() => setConfirmApproveRun(false)}>
                Cancel
              </Button>
              <Button onClick={handleApproveEntireRun} disabled={actionLoading}>
                {actionLoading ? "Approving..." : "Yes, Approve Payroll"}
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      {advanceItem && canRecordPayments && (
        <Dialog open title={`Salary Advance: ${advanceItem.fullName}`} onClose={() => {
          if (!advanceBusy) setAdvanceItem(null);
        }}>
          {advanceHistory && <p className="mb-3 text-sm text-stone-600">
            Outstanding advances {formatInr(advanceHistory.outstandingAdvancePaise)}
          </p>}
          <ManualEmployeePaymentForm advanceEmployeeId={advanceItem.employeeId} onBusy={setAdvanceBusy} onSaved={() => {
            setAdvanceItem(null);
            setSuccessNotice("Salary advance recorded.");
          }} />
          {Boolean(advanceHistory?.advances.length) && (
            <details className="mt-3 border-t border-stone-200 pt-3 text-sm">
              <summary className="cursor-pointer font-medium">Recent advances</summary>
              <ul className="mt-2 divide-y divide-stone-100">
                {advanceHistory?.advances.map((item) => (
                  <li key={item.id} className="flex justify-between gap-3 py-1">
                    <span>{formatDate(item.paymentDate)} {item.reference && `· ${item.reference}`}</span>
                    <strong>{formatInr(item.amountPaise)}</strong>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Dialog>
      )}

      {/* Record Payment Dialog */}
      {paymentItem && (
        <Dialog
          open={Boolean(paymentItem)}
          title={`Record Salary Payment: ${paymentItem.fullName}`}
          onClose={() => setPaymentItem(null)}
        >
          <form onSubmit={handleSavePayment} className="space-y-4">
            {paymentError && <ErrorNotice message={paymentError} />}

            <div className="rounded border border-stone-200 bg-stone-50 p-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span>Net Payable Take-Home:</span>
                <strong>{formatInr(paymentItem.netPayablePaise ?? 0)}</strong>
              </div>
              <div className="flex justify-between">
                <span>Previously Disbursed:</span>
                <span className="text-emerald-700">{formatInr(paymentItem.paidAmountPaise)}</span>
              </div>
              <div className="flex justify-between border-t border-stone-200 pt-1 font-semibold text-amber-900">
                <span>Outstanding Balance:</span>
                <span>{formatInr(paymentItem.balancePaise ?? 0)}</span>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-stone-800">
                Payment Type
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center gap-2 rounded border border-stone-300 bg-white p-2.5 text-xs cursor-pointer">
                  <input
                    type="radio"
                    name="payMode"
                    value="FULL"
                    checked={paymentMode === "FULL"}
                    onChange={() => handlePaymentModeChange("FULL")}
                  />
                  <span>Full Payment ({formatInr(paymentItem.balancePaise ?? 0)})</span>
                </label>
                <label className="flex items-center gap-2 rounded border border-stone-300 bg-white p-2.5 text-xs cursor-pointer">
                  <input
                    type="radio"
                    name="payMode"
                    value="PARTIAL"
                    checked={paymentMode === "PARTIAL"}
                    onChange={() => handlePaymentModeChange("PARTIAL")}
                  />
                  <span>Partial Payment</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Payment Amount (₹) *
                </label>
                <Input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={paymentAmountRupees}
                  onChange={(e) => setPaymentAmountRupees(e.target.value)}
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Payment Date *
                </label>
                <Input
                  type="date"
                  required
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Payment Method *
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as any)}
                  className="w-full rounded-md border border-stone-200 bg-white px-3 py-2 text-sm text-stone-800 focus:outline-none focus:ring-1 focus:ring-stone-900"
                >
                  <option value="BANK_TRANSFER">Bank Transfer (NEFT/IMPS)</option>
                  <option value="UPI">UPI</option>
                  <option value="CHEQUE">Cheque</option>
                  <option value="NEFT_RTGS">RTGS</option>
                  <option value="CASH">Cash</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Transaction / Cheque Reference
                </label>
                <Input
                  value={paymentReference}
                  onChange={(e) => setPaymentReference(e.target.value)}
                  placeholder="UTR / Cheque No / Reference ID"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Disbursement Notes
              </label>
              <Input
                value={paymentNotes}
                onChange={(e) => setPaymentNotes(e.target.value)}
                placeholder="Optional notes or remarks..."
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button type="button" variant="secondary" onClick={() => setPaymentItem(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={savingPayment}>
                {savingPayment ? "Recording Payment..." : "Record Disbursement"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}

      {/* Payment History Dialog */}
      {historyItem && (
        <Dialog
          open={Boolean(historyItem)}
          title={`Disbursement History: ${historyItem.fullName} (${MONTH_NAMES[selectedMonth - 1]} ${selectedYear})`}
          onClose={() => setHistoryItem(null)}
        >
          {historyLoading ? (
            <div className="p-8 text-center text-sm text-stone-500">Loading history...</div>
          ) : paymentsHistory.length === 0 ? (
            <div className="p-6 text-center text-sm text-stone-500">
              No payments recorded for this entry yet.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded bg-stone-50 p-2.5 text-xs flex justify-between border border-stone-200">
                <span>Net Payable: <strong>{formatInr(historyItem.netPayablePaise ?? 0)}</strong></span>
                <span>Total Paid: <strong className="text-emerald-700">{formatInr(historyItem.paidAmountPaise)}</strong></span>
                <span>Balance: <strong className="text-amber-800">{formatInr(historyItem.balancePaise ?? 0)}</strong></span>
              </div>
              <div className="divide-y divide-stone-200">
                {paymentsHistory.map((p) => (
                  <div key={p.id} className="py-2.5 text-xs flex items-center justify-between">
                    <div>
                      <p className="font-semibold text-stone-900">{formatInr(p.amount_paise)}</p>
                      {p.advance_recovered_paise > 0 && <p className="text-stone-500">
                        Advance recovered {formatInr(p.advance_recovered_paise)}
                      </p>}
                      <p className="text-stone-500">
                        {p.payment_method.replace("_", " ")} {p.reference_number ? `• Ref: ${p.reference_number}` : ""}
                      </p>
                    </div>
                    <div className="text-right text-stone-500">
                      <p>{formatDate(p.payment_date)}</p>
                      <p className="text-[10px]">by {p.recorded_by_name || "Admin"}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Dialog>
      )}

      {/* Payslip View & Download Modal */}
      {payslipData && (
        <Dialog open title="Employee payslip" onClose={() => setPayslipData(null)}>
          <PayrollPayslipDetails payslip={payslipData} />
          <div className="mt-4 flex justify-end gap-3">
            <Button variant="secondary" onClick={() => setPayslipData(null)}>Close</Button>
            <Button onClick={() => void import("../lib/payroll-payslip")
            .then(({ downloadPayrollPayslip }) => downloadPayrollPayslip(payslipData))
            .catch(() => setError("Could not download this payslip. Try again."))}><Download size={15} /> Download PDF</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
