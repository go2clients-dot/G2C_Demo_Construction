import {
  employeeMaterialUnits,
  formatCurrencyInr,
  rupeesToPaise,
  type EmployeeFundRequestItem,
  type EmployeeFundReturnRecord,
  type EmployeeMoneyWorkspaceResponse,
} from "@tavattam/shared";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  FileText,
  HandCoins,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShoppingBag,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorNotice,
  Input,
} from "../components/ui";
import { RecordPurchaseModal } from "../components/RecordPurchaseModal";
import { API_URL, api } from "../lib/api";
import { formatDate, localIsoDate, toLocalIsoDate } from "../lib/dates";

type ActiveTab = "requests" | "purchases" | "returns" | "transactions";
type StatusFilter = "ALL" | "PENDING" | "APPROVED" | "DISBURSED" | "REJECTED";

function isImageFileName(name?: string | null): boolean {
  if (!name) return false;
  return /\.(jpe?g|png|webp|gif)$/i.test(name);
}

function formatPaymentDateDdMmmYyyy(value?: string | null): string {
  if (!value) return "—";
  const iso = toLocalIsoDate(value);
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(year, month - 1, day));
}

export function EmployeeMoneyManagementPage() {
  const [workspace, setWorkspace] =
    useState<EmployeeMoneyWorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    new URLSearchParams(window.location.search).get("tab") === "returns" ? "returns" : "requests",
  );
  const [selectedProjectId, setSelectedProjectId] = useState<string>("ALL");

  // Money Request Filters & Form Modal
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [expandedRequestId, setExpandedRequestId] = useState<string | null>(
    null,
  );
  const requestAttempt = useRef<{payload:string;key:string}>();
  const [requestModalOpen, setRequestModalOpen] = useState(false);
  const [projectId, setProjectId] = useState("");
  const [amountRupees, setAmountRupees] = useState("");
  const [purpose, setPurpose] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");

  // Admin Request Review Dialog state
  const [reviewTarget, setReviewTarget] =
    useState<EmployeeFundRequestItem | null>(null);
  const [reviewDecision, setReviewDecision] = useState<"APPROVE" | "REJECT">(
    "APPROVE",
  );
  const [approvedAmountRupees, setApprovedAmountRupees] = useState("");
  const [reviewReason, setReviewReason] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState("");

  // Admin Request Disbursement Dialog state
  const [disburseTarget, setDisburseTarget] =
    useState<EmployeeFundRequestItem | null>(null);
  const [transferDate, setTransferDate] = useState(() => localIsoDate());
  const [paymentMode, setPaymentMode] = useState("BANK_TRANSFER");
  const [transferReference, setTransferReference] = useState("");
  const [transferNotes, setTransferNotes] = useState("");
  const [disbursing, setDisbursing] = useState(false);
  const [disburseError, setDisburseError] = useState("");

  // Record Purchase Modal state
  const [purchaseModalOpen, setPurchaseModalOpen] = useState(false);

  // Purchase History Filters & Expanded Rows
  const [purFilterProject, setPurFilterProject] = useState("");
  const [purFilterVendor, setPurFilterVendor] = useState("");
  const [purFilterStatus, setPurFilterStatus] = useState("ALL");
  const [purFromDate, setPurFromDate] = useState("");
  const [purToDate, setPurToDate] = useState("");
  const [expandedPurchaseId, setExpandedPurchaseId] = useState<string | null>(
    null,
  );
  const [receiptPreview, setReceiptPreview] = useState<{
    expenseId: string;
    fileName: string;
  } | null>(null);

  // Return Funds Modal state
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [retProjectId, setRetProjectId] = useState("");
  const [retAmountRupees, setRetAmountRupees] = useState("");
  const [retDate, setRetDate] = useState(() => localIsoDate());
  const [retMode, setRetMode] = useState("BANK_TRANSFER");
  const [retRef, setRetRef] = useState("");
  const [retNotes, setRetNotes] = useState("");
  const [retSubmitting, setRetSubmitting] = useState(false);
  const [retError, setRetError] = useState("");

  // Admin Return Review Dialog state
  const [returnReviewTarget, setReturnReviewTarget] =
    useState<EmployeeFundReturnRecord | null>(null);
  const [returnReviewDecision, setReturnReviewDecision] = useState<
    "CONFIRM" | "REJECT"
  >("CONFIRM");
  const [returnReviewReason, setReturnReviewReason] = useState("");
  const [returnReviewing, setReturnReviewing] = useState(false);
  const [returnReviewError, setReturnReviewError] = useState("");

  const loadWorkspace = useCallback(async () => {
    setError("");
    try {
      const data = await api<EmployeeMoneyWorkspaceResponse>(
        "/employee-money-management/workspace",
      );
      setWorkspace(data);
      const firstProj = data.usesCommonEmployeeWallet ? "" : data.assignedProjects[0]?.id ?? "";
      setProjectId((prev) =>
        prev && data.assignedProjects.some((p) => p.id === prev)
          ? prev
          : firstProj,
      );
      setRetProjectId((prev) =>
        prev && data.assignedProjects.some((p) => p.id === prev)
          ? prev
          : firstProj,
      );
    } catch (err: any) {
      setError(
        err?.message || "Failed to load Employee Money Management workspace",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadWorkspace();
    window.dispatchEvent(new Event("tavattam:balance-updated"));
  };

  const projectBalanceMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const acc of workspace?.balances.accounts ?? []) {
      map.set(acc.projectId, (map.get(acc.projectId) ?? 0) + acc.availablePaise);
    }
    return map;
  }, [workspace]);

  const handleSubmitRequest = async (e: FormEvent) => {
    e.preventDefault();
    setFormError("");
    setSuccessMessage("");

    if (!projectId && !workspace?.usesCommonEmployeeWallet) {
      setFormError("Please select an assigned project.");
      return;
    }

    const parsedAmount = Number(amountRupees);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setFormError("Requested amount must be greater than zero.");
      return;
    }

    const trimmedPurpose = purpose.trim();
    if (trimmedPurpose.length < 2) {
      setFormError("Purpose must be at least 2 characters.");
      return;
    }

    const requestedAmountPaise = rupeesToPaise(amountRupees);
    if (requestedAmountPaise <= 0) {
      setFormError("Requested amount must be greater than zero.");
      return;
    }

    setSubmitting(true);
    try {
      const payload = {projectId: projectId || null,requestedAmountPaise,purpose:trimmedPurpose,description:description.trim()};
      const fingerprint = JSON.stringify(payload);
      if (requestAttempt.current?.payload !== fingerprint) {
        requestAttempt.current = {payload:fingerprint,key:crypto.randomUUID()};
      }
      await api("/employee-money-management/requests",{
        method:"POST",body:JSON.stringify({...payload,idempotencyKey:requestAttempt.current.key}),
      });
      requestAttempt.current = undefined;
      setAmountRupees("");
      setPurpose("");
      setDescription("");
      setRequestModalOpen(false);
      setSuccessMessage("Money request submitted successfully.");
      await loadWorkspace();
    } catch (err: any) {
      setFormError(err?.message || "Failed to submit money request.");
    } finally {
      setSubmitting(false);
    }
  };

  const openReviewModal = (
    item: EmployeeFundRequestItem,
    decision: "APPROVE" | "REJECT",
  ) => {
    setReviewTarget(item);
    setReviewDecision(decision);
    setApprovedAmountRupees(String(item.requestedAmountPaise / 100));
    setReviewReason("");
    setReviewError("");
  };

  const isAmountModified = useMemo(() => {
    if (!reviewTarget || reviewDecision !== "APPROVE") return false;
    try {
      const paise = rupeesToPaise(approvedAmountRupees);
      if (paise <= 0) return false;
      return paise !== reviewTarget.requestedAmountPaise;
    } catch {
      return false;
    }
  }, [reviewTarget, reviewDecision, approvedAmountRupees]);

  const handleReviewSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setReviewError("");

    let approvedAmountPaise: number | undefined;
    if (reviewDecision === "APPROVE") {
      try {
        approvedAmountPaise = rupeesToPaise(approvedAmountRupees);
      } catch {
        setReviewError("Enter a valid approved amount in INR (up to 2 decimal places).");
        return;
      }
      if (approvedAmountPaise <= 0) {
        setReviewError("Approved amount must be greater than zero.");
        return;
      }
      if (
        approvedAmountPaise !== reviewTarget.requestedAmountPaise &&
        !reviewReason.trim()
      ) {
        setReviewError(
          "Please provide a reason when modifying the approved amount.",
        );
        return;
      }
    }

    setReviewing(true);
    try {
      await api(
        `/employee-money-management/requests/${reviewTarget.id}/review`,
        {
          method: "POST",
          body: JSON.stringify({
            decision: reviewDecision,
            approvedAmountPaise,
            reason: reviewReason.trim(),
          }),
        },
      );
      setReviewTarget(null);
      setSuccessMessage(
        reviewDecision === "APPROVE"
          ? "Money request approved. Ready for disbursement."
          : "Money request rejected.",
      );
      await loadWorkspace();
    } catch (err: any) {
      setReviewError(err?.message || "Failed to process review decision.");
    } finally {
      setReviewing(false);
    }
  };

  async function cancelFundApproval(id:string) {
    if (!window.confirm("Cancel this approval and release the reserved company funds?")) return;
    try {
      await api(`/employee-money-management/requests/${id}/cancel`,{method:"POST"});
      setSuccessMessage("Approval cancelled. Reserved funds were released.");
      await loadWorkspace();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not cancel the approval.");
    }
  }

  const openDisburseModal = (item: EmployeeFundRequestItem) => {
    setDisburseTarget(item);
    setTransferDate(localIsoDate());
    setPaymentMode("BANK_TRANSFER");
    setTransferReference("");
    setTransferNotes("");
    setDisburseError("");
  };

  const handleDisburseSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!disburseTarget) return;
    setDisburseError("");
    setDisbursing(true);
    try {
      await api(
        `/employee-money-management/requests/${disburseTarget.id}/disburse`,
        {
          method: "POST",
          body: JSON.stringify({
            transferDate,
            paymentMode,
            reference: transferReference.trim(),
            notes: transferNotes.trim(),
            idempotencyKey: crypto.randomUUID(),
          }),
        },
      );
      setDisburseTarget(null);
      setSuccessMessage(
        "Funds disbursed and employee custody balance updated.",
      );
      await loadWorkspace();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (err: any) {
      setDisburseError(err?.message || "Failed to disburse funds.");
    } finally {
      setDisbursing(false);
    }
  };

  const handleReturnSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setRetError("");
    setSuccessMessage("");

    if (!retProjectId && !workspace?.usesCommonEmployeeWallet) {
      setRetError("Please select a project.");
      return;
    }
    const amountPaise = rupeesToPaise(retAmountRupees || "0");
    if (amountPaise <= 0) {
      setRetError("Return amount must be greater than zero.");
      return;
    }
    const available = projectBalanceMap.get(workspace?.usesCommonEmployeeWallet ? "" : retProjectId) ?? 0;
    if (amountPaise > available) {
      setRetError(
        `Return amount exceeds your available balance (${formatCurrencyInr(available)}).`,
      );
      return;
    }

    setRetSubmitting(true);
    try {
      await api("/employee-money-management/returns", {
        method: "POST",
        body: JSON.stringify({
          projectId: retProjectId || null,
          amountPaise,
          transferDate: retDate,
          paymentMode: retMode,
          reference: retRef.trim(),
          notes: retNotes.trim(),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setReturnModalOpen(false);
      setRetAmountRupees("");
      setRetRef("");
      setRetNotes("");
      setActiveTab("returns");
      setSuccessMessage(
        "Fund return submitted for administrator confirmation.",
      );
      await loadWorkspace();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (err: any) {
      setRetError(err?.message || "Failed to submit fund return.");
    } finally {
      setRetSubmitting(false);
    }
  };

  const handleReturnReviewSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!returnReviewTarget) return;
    setReturnReviewError("");
    setReturnReviewing(true);
    try {
      await api(
        `/employee-money-management/returns/${returnReviewTarget.id}/review`,
        {
          method: "POST",
          body: JSON.stringify({
            decision: returnReviewDecision,
            reason: returnReviewReason.trim(),
            idempotencyKey: crypto.randomUUID(),
          }),
        },
      );
      setReturnReviewTarget(null);
      setSuccessMessage(
        returnReviewDecision === "CONFIRM"
          ? "Fund return confirmed and company balance credited."
          : "Fund return rejected and employee reservation released.",
      );
      await loadWorkspace();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (err: any) {
      setReturnReviewError(
        err?.message || "Failed to process fund return decision.",
      );
    } finally {
      setReturnReviewing(false);
    }
  };

  const requests = workspace?.requests ?? [];
  const purchases = workspace?.purchases ?? [];
  const returns = workspace?.returns ?? [];
  const transactions = workspace?.transactions ?? [];
  const accounts = workspace?.balances.accounts ?? [];
  const assignedProjects = workspace?.assignedProjects ?? [];

  const projectOptions = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; projectCode?: string | null }
    >();
    for (const p of assignedProjects) {
      map.set(p.id, { id: p.id, name: p.name, projectCode: p.projectCode });
    }
    if (workspace?.isAdmin) {
      for (const acc of accounts) {
        if (acc.projectId && !map.has(acc.projectId)) {
          map.set(acc.projectId, {
            id: acc.projectId,
            name: acc.projectName,
            projectCode: acc.projectCode,
          });
        }
      }
      for (const req of requests) {
        if (req.projectId && !map.has(req.projectId)) {
          map.set(req.projectId, {
            id: req.projectId,
            name: req.projectName || "Project",
            projectCode: req.projectCode,
          });
        }
      }
    }
    return Array.from(map.values());
  }, [assignedProjects, accounts, requests, workspace?.isAdmin]);

  const activeProjectId = useMemo(() => {
    if (selectedProjectId === "ALL") return "ALL";
    return projectOptions.some((p) => p.id === selectedProjectId)
      ? selectedProjectId
      : "ALL";
  }, [selectedProjectId, projectOptions]);

  const scopedAccounts = useMemo(
    () =>
      activeProjectId === "ALL"
        ? accounts
        : accounts.filter((a) => a.projectId === activeProjectId),
    [accounts, activeProjectId],
  );

  const scopedRequests = useMemo(
    () =>
      activeProjectId === "ALL"
        ? requests
        : requests.filter((r) => r.projectId === activeProjectId),
    [requests, activeProjectId],
  );

  const scopedPurchases = useMemo(
    () =>
      activeProjectId === "ALL"
        ? purchases
        : purchases.filter((p) => p.projectId === activeProjectId),
    [purchases, activeProjectId],
  );

  const scopedReturns = useMemo(
    () =>
      activeProjectId === "ALL"
        ? returns
        : returns.filter((r) => r.projectId === activeProjectId),
    [returns, activeProjectId],
  );

  const scopedTransactions = useMemo(
    () =>
      activeProjectId === "ALL"
        ? transactions
        : transactions.filter((t) => t.projectId === activeProjectId),
    [transactions, activeProjectId],
  );

  const scopedSummary = useMemo(() => {
    if (activeProjectId === "ALL") {
      return (
        workspace?.summary ?? {
          totalAvailablePaise: 0,
          totalReceivedPaise: 0,
          totalSpentPaise: 0,
          totalReturnedPaise: 0,
        }
      );
    }
    return {
      totalAvailablePaise: workspace?.usesCommonEmployeeWallet && !workspace.isAdmin
        ? workspace.summary.totalAvailablePaise
        : scopedAccounts.reduce((sum, account) => sum + account.availablePaise, 0),
      totalReceivedPaise: scopedTransactions
        .filter((t) => t.type === "FUNDS_RECEIVED")
        .reduce((sum, t) => sum + t.amountPaise, 0),
      totalSpentPaise: scopedTransactions
        .filter((t) => t.type === "MATERIAL_PURCHASE")
        .reduce((sum, t) => sum + t.amountPaise, 0),
      totalReturnedPaise: scopedTransactions
        .filter((t) => t.type === "FUNDS_RETURNED" && t.status === "CONFIRMED")
        .reduce((sum, t) => sum + t.amountPaise, 0),
    };
  }, [activeProjectId, workspace, scopedAccounts, scopedTransactions]);

  const assignedProjectCards = useMemo(() => {
    return projectOptions.map((proj) => {
      const matchingAccounts = accounts.filter((a) => a.projectId === proj.id);
      return {
        id: proj.id,
        name: proj.name,
        projectCode: proj.projectCode,
        availablePaise: matchingAccounts.reduce(
          (sum, a) => sum + a.availablePaise,
          0,
        ),
        reservedPaise: matchingAccounts.reduce(
          (sum, a) => sum + a.reservedPaise,
          0,
        ),
      };
    });
  }, [projectOptions, accounts]);

  const filteredRequests = useMemo(() => {
    if (statusFilter === "ALL") return scopedRequests;
    return scopedRequests.filter((r) => r.status === statusFilter);
  }, [scopedRequests, statusFilter]);

  const filteredPurchases = useMemo(() => {
    return scopedPurchases.filter((p) => {
      if (
        activeProjectId === "ALL" &&
        purFilterProject &&
        p.projectId !== purFilterProject
      )
        return false;
      if (purFilterVendor && p.vendorId !== purFilterVendor) return false;
      if (purFilterStatus !== "ALL" && p.paymentStatus !== purFilterStatus)
        return false;
      if (purFromDate && p.purchaseDate < purFromDate) return false;
      if (purToDate && p.purchaseDate > purToDate) return false;
      return true;
    });
  }, [
    scopedPurchases,
    activeProjectId,
    purFilterProject,
    purFilterVendor,
    purFilterStatus,
    purFromDate,
    purToDate,
  ]);

  if (loading) {
    return (
      <div className="p-8 text-center text-sm text-stone-500">
        Loading Employee Money Management…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Primary Actions */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">
            Employee Money Management
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label
              htmlFor="emm-project-selector"
              className="text-xs font-semibold text-stone-600"
            >
              Project:
            </label>
            <select
              id="emm-project-selector"
              value={activeProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#17243B] shadow-2xs focus:border-[#345CF4] focus:outline-none"
            >
              <option value="ALL">All Projects</option>
              {projectOptions.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.name}
                </option>
              ))}
            </select>
            {activeProjectId !== "ALL" && (
              <button
                type="button"
                onClick={() => setSelectedProjectId("ALL")}
                className="rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100 transition-colors"
              >
                Back to All Projects
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {workspace?.employeeId && (
            <>
              <Button
                onClick={() => {
                  setFormError("");
                  if (
                    activeProjectId !== "ALL" &&
                    assignedProjects.some((p) => p.id === activeProjectId)
                  ) {
                    setProjectId(activeProjectId);
                  }
                  setRequestModalOpen(true);
                }}
                className="bg-[#345CF4] hover:bg-[#2347D6] text-white text-xs inline-flex items-center gap-1.5"
              >
                <HandCoins size={14} />
                <span>Request Money</span>
              </Button>
              <Button
                onClick={() => {
                  setPurchaseModalOpen(true);
                }}
                className="bg-[#16A085] hover:bg-[#12846E] text-white text-xs inline-flex items-center gap-1.5"
              >
                <ShoppingBag size={14} />
                <span>Record Purchase</span>
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setRetError("");
                  if (
                    activeProjectId !== "ALL" &&
                    (workspace.usesCommonEmployeeWallet ? assignedProjects.some(p => p.id === activeProjectId)
                      : accounts.some(a => a.projectId === activeProjectId && a.availablePaise > 0))
                  ) {
                    setRetProjectId(activeProjectId);
                  }
                  setReturnModalOpen(true);
                }}
                className="text-xs inline-flex items-center gap-1.5"
              >
                <RotateCcw size={14} />
                <span>Return Funds</span>
              </Button>
            </>
          )}
          <Button
            variant="secondary"
            onClick={handleRefresh}
            disabled={refreshing}
            className="flex items-center gap-2 text-xs"
          >
            <RefreshCw
              size={14}
              className={
                refreshing ? "animate-spin text-[#345CF4]" : "text-[#69768B]"
              }
            />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {error && <ErrorNotice message={error} />}

      {successMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800 flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
            <span>{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage("")}
            className="text-emerald-700 hover:text-emerald-900 transition-colors"
            aria-label="Dismiss notification"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Top 4 Summary KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="flex flex-col justify-between p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#69768B]">
              Available Balance
            </span>
            <div className="rounded-xl bg-[#345CF4]/10 p-2 text-[#345CF4] border border-[#345CF4]/20">
              <Wallet size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-extrabold text-[#17243B]">
              {formatCurrencyInr(scopedSummary.totalAvailablePaise)}
            </div>
            <p className="mt-1 text-xs text-[#69768B]">
              {workspace?.usesCommonEmployeeWallet && !workspace.isAdmin ? "Employee Wallet" : activeProjectId === "ALL"
                ? scopedAccounts.length
                  ? `Across ${scopedAccounts.length} project account${scopedAccounts.length === 1 ? "" : "s"}`
                  : "No custody balance allocated"
                : "Selected project balance"}
            </p>
          </div>
        </Card>

        <Card className="flex flex-col justify-between p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#16A085]">
              Total Received
            </span>
            <div className="rounded-xl bg-[#16A085]/10 p-2 text-[#16A085] border border-[#16A085]/20">
              <ArrowDownLeft size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-extrabold text-[#16A085]">
              {formatCurrencyInr(scopedSummary.totalReceivedPaise)}
            </div>
            <p className="mt-1 text-xs text-[#69768B]">
              Confirmed disbursements
            </p>
          </div>
        </Card>

        <Card className="flex flex-col justify-between p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-amber-700">
              Total Spent
            </span>
            <div className="rounded-xl bg-amber-50 p-2 text-amber-600 border border-amber-200">
              <ShoppingBag size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-extrabold text-amber-700">
              {formatCurrencyInr(scopedSummary.totalSpentPaise)}
            </div>
            <p className="mt-1 text-xs text-[#69768B]">
              {scopedPurchases.length} material purchase
              {scopedPurchases.length === 1 ? "" : "s"}
            </p>
          </div>
        </Card>

        <Card className="flex flex-col justify-between p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-stone-600">
              Total Returned
            </span>
            <div className="rounded-xl bg-stone-100 p-2 text-stone-700 border border-stone-200">
              <ArrowUpRight size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-2xl font-extrabold text-[#17243B]">
              {formatCurrencyInr(scopedSummary.totalReturnedPaise)}
            </div>
            <p className="mt-1 text-xs text-[#69768B]">
              Confirmed returns to company
            </p>
          </div>
        </Card>
      </div>

      {/* Assigned Projects Breakdown (All Projects view only) */}
      {activeProjectId === "ALL" && assignedProjectCards.length > 0 && (
        <Card className="p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-bold text-[#17243B]">
              Assigned Projects
            </h2>
            <span className="text-xs text-[#69768B]">
              Click a project to view its financial details
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {assignedProjectCards.map((proj) => (
              <button
                key={proj.id}
                type="button"
                onClick={() => setSelectedProjectId(proj.id)}
                className="text-left rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 transition-colors hover:border-[#345CF4]/50 hover:bg-blue-50/40"
              >
                <div className="text-xs font-semibold text-stone-900">
                  {proj.name}
                </div>
                <div className="mt-2 flex items-baseline justify-between gap-2">
                  <span className="text-base font-bold text-[#17243B]">
                    {formatCurrencyInr(proj.availablePaise)}
                  </span>
                  {proj.reservedPaise > 0 && (
                    <span className="text-[11px] font-medium text-amber-700">
                      Reserved: {formatCurrencyInr(proj.reservedPaise)}
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>
        </Card>
      )}

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-stone-200 pb-2">
        {(
          [
            {
              id: "requests",
              label: `Money Requests (${scopedRequests.length})`,
            },
            {
              id: "purchases",
              label: `Purchase History (${scopedPurchases.length})`,
            },
            {
              id: "returns",
              label: `Fund Returns (${scopedReturns.length})`,
            },
            {
              id: "transactions",
              label: `Transaction History (${scopedTransactions.length})`,
            },
          ] as { id: ActiveTab; label: string }[]
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === tab.id
                ? "bg-[#345CF4] text-white shadow-xs"
                : "bg-white text-stone-600 border border-stone-200 hover:bg-stone-50"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: MONEY REQUESTS */}
      {activeTab === "requests" && (
        <Card className="p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-4">
            <div>
              <h2 className="text-base font-bold text-[#17243B]">
                {workspace?.isAdmin
                  ? "Employee Money Requests & Disbursements"
                  : "My Money Requests"}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  "ALL",
                  "PENDING",
                  "APPROVED",
                  "DISBURSED",
                  "REJECTED",
                ] as StatusFilter[]
              ).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors ${
                    statusFilter === status
                      ? "bg-[#345CF4] text-white"
                      : "bg-stone-100 text-stone-600 hover:bg-stone-200"
                  }`}
                >
                  {status === "ALL"
                    ? "All"
                    : status.charAt(0) + status.slice(1).toLowerCase()}
                </button>
              ))}
            </div>
          </div>

          {filteredRequests.length === 0 ? (
            <EmptyState title="No money requests found" />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
              <table className="min-w-[640px] w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50/80 text-xs font-semibold uppercase tracking-wide text-stone-600">
                    <th className="px-4 py-2.5">Project</th>
                    <th className="px-4 py-2.5">Purpose</th>
                    <th className="px-4 py-2.5 text-right whitespace-nowrap">
                      Requested
                    </th>
                    <th className="px-4 py-2.5 text-right whitespace-nowrap">
                      Sent
                    </th>
                    <th className="px-4 py-2.5 text-right whitespace-nowrap">
                      Payment Date
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200">
                  {filteredRequests.map((req) => {
                    const isExpanded = expandedRequestId === req.id;
                    const sentPaise =
                      req.status === "DISBURSED"
                        ? (req.disbursedAmountPaise ??
                          req.approvedAmountPaise ??
                          req.requestedAmountPaise)
                        : null;
                    const paymentDateLabel =
                      req.status === "DISBURSED"
                        ? formatPaymentDateDdMmmYyyy(req.disbursedAt)
                        : "—";

                    return (
                      <Fragment key={req.id}>
                        <tr
                          onClick={() =>
                            setExpandedRequestId((prev) =>
                              prev === req.id ? null : req.id,
                            )
                          }
                          aria-expanded={isExpanded}
                          className="cursor-pointer transition-colors hover:bg-stone-50/90"
                        >
                          <td className="px-4 py-3 font-semibold text-[#17243B] whitespace-nowrap">
                            {req.projectName || "Project"}
                          </td>
                          <td className="px-4 py-3 text-stone-700 max-w-[280px] truncate">
                            {req.purpose}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#17243B] tabular-nums whitespace-nowrap">
                            {formatCurrencyInr(req.requestedAmountPaise)}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#16A085] tabular-nums whitespace-nowrap">
                            {sentPaise != null
                              ? formatCurrencyInr(sentPaise)
                              : "—"}
                          </td>
                          <td className="px-4 py-3 text-right text-stone-600 whitespace-nowrap">
                            {paymentDateLabel}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-stone-50/70">
                            <td colSpan={5} className="px-4 py-3">
                              <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-stone-700">
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Badge value={req.status} />
                                    {workspace?.isAdmin && req.requesterName && (
                                      <span>
                                        Requested by{" "}
                                        <strong className="text-stone-900">
                                          {req.requesterName}
                                        </strong>
                                        {req.requesterDesignation
                                          ? ` (${req.requesterDesignation})`
                                          : ""}
                                      </span>
                                    )}
                                    <span className="text-stone-500">
                                      Requested on {formatDate(req.createdAt)}
                                    </span>
                                    {req.approvedAmountPaise != null && (
                                      <span className="font-semibold text-[#345CF4]">
                                        Approved:{" "}
                                        {formatCurrencyInr(
                                          req.approvedAmountPaise,
                                        )}
                                      </span>
                                    )}
                                  </div>
                                  {req.description && (
                                    <p className="text-stone-600">
                                      <span className="font-semibold text-stone-700">
                                        Description:
                                      </span>{" "}
                                      {req.description}
                                    </p>
                                  )}
                                  {req.approvalReason && (
                                    <p className="text-blue-900">
                                      <span className="font-semibold">
                                        Note:
                                      </span>{" "}
                                      {req.approvalReason}
                                    </p>
                                  )}
                                  {req.status === "REJECTED" &&
                                    req.rejectionReason && (
                                      <p className="text-rose-700">
                                        <span className="font-semibold">
                                          Rejection Reason:
                                        </span>{" "}
                                        {req.rejectionReason}
                                      </p>
                                    )}
                                  {(req.reviewerName ||
                                    req.disburserName ||
                                    req.fundTransferReference ||
                                    req.fundTransferId) && (
                                    <p className="text-[11px] text-stone-500">
                                      {req.reviewerName
                                        ? `Reviewed by ${req.reviewerName}${req.reviewedAt ? ` on ${formatDate(req.reviewedAt)}` : ""}`
                                        : ""}
                                      {req.status === "DISBURSED" &&
                                      req.disburserName
                                        ? `${req.reviewerName ? " • " : ""}Disbursed by ${req.disburserName}`
                                        : ""}
                                      {req.status === "DISBURSED" &&
                                      (req.fundTransferReference ||
                                        req.fundTransferId)
                                        ? ` • Ref: ${req.fundTransferReference || req.fundTransferId?.slice(0, 8)}`
                                        : ""}
                                    </p>
                                  )}
                                </div>

                                {workspace?.isAdmin &&
                                  req.status === "PENDING" && (
                                    <div className="flex flex-wrap items-center gap-2">
                                      <Button
                                        onClick={() =>
                                          openReviewModal(req, "APPROVE")
                                        }
                                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs px-3 py-1.5"
                                      >
                                        Review & Approve
                                      </Button>
                                      <Button
                                        variant="secondary"
                                        onClick={() =>
                                          openReviewModal(req, "REJECT")
                                        }
                                        className="border-rose-200 text-rose-700 hover:bg-rose-50 text-xs px-3 py-1.5"
                                      >
                                        Reject
                                      </Button>
                                    </div>
                                  )}

                                {workspace?.isAdmin &&
                                  req.status === "APPROVED" && (
                                    <div className="flex flex-wrap items-center gap-2">
                                      <Button
                                        onClick={() => openDisburseModal(req)}
                                        className="bg-[#345CF4] hover:bg-[#2347D6] text-white text-xs px-3 py-1.5 inline-flex items-center gap-1.5"
                                      >
                                        <Send size={13} />
                                        <span>Confirm & Disburse Funds</span>
                                      </Button>
                                      <Button variant="secondary" onClick={() => void cancelFundApproval(req.id)} className="text-xs">
                                        Cancel Approval
                                      </Button>
                                    </div>
                                  )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* TAB 2: PURCHASE HISTORY */}
      {activeTab === "purchases" && (
        <Card className="p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <h2 className="text-base font-bold text-[#17243B]">
                Purchase History
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-center">
              <select
                value={purFilterProject}
                onChange={(e) => setPurFilterProject(e.target.value)}
                aria-label="Filter purchases by project"
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-800"
              >
                <option value="">All Projects</option>
                {Array.from(
                  new Map(
                    purchases.map((p) => [p.projectId, p.projectName]),
                  ).entries(),
                ).map(([id, name]) => (
                  <option key={id ?? ""} value={id ?? ""}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                value={purFilterVendor}
                onChange={(e) => setPurFilterVendor(e.target.value)}
                aria-label="Filter purchases by vendor"
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-800"
              >
                <option value="">All Vendors</option>
                {Array.from(
                  new Map(
                    purchases
                      .filter((p) => p.vendorId)
                      .map((p) => [p.vendorId, p.vendorName]),
                  ).entries(),
                ).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                value={purFilterStatus}
                onChange={(e) => setPurFilterStatus(e.target.value)}
                aria-label="Filter purchases by status"
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-800"
              >
                <option value="ALL">All Statuses</option>
                <option value="PAID">Paid</option>
              </select>

              <TaskDateRangeControls
                idPrefix="emm-pur-range"
                fromDate={purFromDate}
                toDate={purToDate}
                maxDate={localIsoDate()}
                onChangeRange={(from, to) => {
                  setPurFromDate(from);
                  setPurToDate(to);
                }}
              />
            </div>
          </div>

          {filteredPurchases.length === 0 ? (
            <EmptyState title="No material purchases found" />
          ) : (
            <div className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
              {filteredPurchases.map((p) => {
                const isExpanded = expandedPurchaseId === p.id;
                const receiptUrl = `${API_URL}/api/employee-money-management/purchases/${p.id}/receipt`;
                return (
                  <div key={p.id} className="bg-white">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedPurchaseId(isExpanded ? null : p.id)
                      }
                      className="w-full p-4 text-left flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between hover:bg-stone-50/70 transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {isExpanded ? (
                          <ChevronDown
                            size={16}
                            className="text-stone-500 shrink-0"
                          />
                        ) : (
                          <ChevronRight
                            size={16}
                            className="text-stone-500 shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-[#17243B] truncate">
                            {p.description}
                          </div>
                          <div className="text-xs text-stone-500 mt-0.5">
                            {p.projectName} • {p.vendorName}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 self-end sm:self-center">
                        <div className="text-right">
                          <div className="text-sm font-extrabold text-[#17243B]">
                            {formatCurrencyInr(p.totalAmountPaise)}
                          </div>
                          <div className="text-[11px] text-stone-500">
                            {formatDate(p.purchaseDate)}
                          </div>
                        </div>
                        <Badge value={p.paymentStatus} />
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="border-t border-stone-100 bg-stone-50/60 px-4 py-3.5 space-y-3 text-xs">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          <div>
                            <span className="text-stone-500">Project:</span>{" "}
                            <strong className="text-stone-900">
                              {p.projectName}
                            </strong>
                          </div>
                          <div>
                            <span className="text-stone-500">Vendor:</span>{" "}
                            <strong className="text-stone-900">
                              {p.vendorName}
                            </strong>
                          </div>
                          <div>
                            <span className="text-stone-500">Employee:</span>{" "}
                            <strong className="text-stone-900">
                              {p.employeeName}
                            </strong>
                          </div>
                          <div>
                            <span className="text-stone-500">Reference:</span>{" "}
                            <strong className="font-mono text-stone-900">
                              {p.reference}
                            </strong>
                          </div>
                        </div>

                        {p.items.length > 0 && (
                          <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-stone-50 text-stone-600 border-b border-stone-200">
                                <tr>
                                  <th className="px-3 py-2 font-semibold">
                                    Material
                                  </th>
                                  <th className="px-3 py-2 font-semibold">
                                    Qty
                                  </th>
                                  <th className="px-3 py-2 font-semibold">
                                    Unit Price
                                  </th>
                                  <th className="px-3 py-2 font-semibold text-right">
                                    Total
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-stone-100">
                                {p.items.map((item) => (
                                  <tr key={item.id}>
                                    <td className="px-3 py-2 font-medium text-stone-900">
                                      {item.materialName}
                                    </td>
                                    <td className="px-3 py-2 text-stone-600">
                                      {item.quantity} {item.unit}
                                    </td>
                                    <td className="px-3 py-2 text-stone-600">
                                      {formatCurrencyInr(item.unitPricePaise)}
                                    </td>
                                    <td className="px-3 py-2 text-right font-semibold text-stone-900">
                                      {formatCurrencyInr(item.totalPaise)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="text-stone-600">
                            Receipt:{" "}
                            {p.receiptR2Key ? (
                              <span className="font-medium text-emerald-700">
                                {p.receiptFileName || "Attached"}
                              </span>
                            ) : (
                              <span className="text-stone-400">
                                Not uploaded
                              </span>
                            )}
                          </div>

                          {p.receiptR2Key && (
                            <div className="flex items-center gap-2">
                              {isImageFileName(p.receiptFileName) && (
                                <Button
                                  variant="secondary"
                                  onClick={() =>
                                    setReceiptPreview({
                                      expenseId: p.id,
                                      fileName:
                                        p.receiptFileName || "Purchase Receipt",
                                    })
                                  }
                                  className="text-xs px-2.5 py-1 inline-flex items-center gap-1.5"
                                >
                                  <Eye size={13} />
                                  <span>Preview Image</span>
                                </Button>
                              )}
                              <a
                                href={`${receiptUrl}?download=1`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-100"
                              >
                                <Download size={13} />
                                <span>Download</span>
                              </a>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* TAB 3: FUND RETURNS */}
      {activeTab === "returns" && (
        <Card className="p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs space-y-4">
          <div>
            <h2 className="text-base font-bold text-[#17243B]">
              Employee Fund Returns
            </h2>
          </div>

          {scopedReturns.length === 0 ? (
            <EmptyState title="No fund returns recorded" />
          ) : (
            <div className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
              {scopedReturns.map((ret) => (
                <div key={ret.id} className="p-4 space-y-2">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-[#17243B]">
                          {ret.projectName}
                        </span>
                        <Badge value={ret.status} />
                      </div>
                      <div className="text-xs text-stone-600 mt-0.5">
                        Employee:{" "}
                        <strong className="text-stone-800">
                          {ret.employeeName}
                        </strong>{" "}
                        • Mode: {ret.paymentMode} • Ref:{" "}
                        <span className="font-mono">{ret.reference}</span>
                      </div>
                    </div>

                    <div className="text-left sm:text-right">
                      <div className="text-sm font-extrabold text-[#17243B]">
                        {formatCurrencyInr(ret.amountPaise)}
                      </div>
                      <div className="text-[11px] text-stone-500">
                        {formatDate(ret.transferDate)}
                      </div>
                    </div>
                  </div>

                  {ret.notes && (
                    <div className="text-xs text-stone-600">{ret.notes}</div>
                  )}

                  {ret.deciderName && (
                    <div className="text-[11px] text-stone-500">
                      {ret.status === "CONFIRMED" ? "Confirmed" : "Reviewed"} by{" "}
                      <strong className="text-stone-800">
                        {ret.deciderName}
                      </strong>
                      {ret.decidedAt
                        ? ` on ${formatDate(ret.decidedAt)}`
                        : ""}
                      {ret.decisionReason ? ` — ${ret.decisionReason}` : ""}
                    </div>
                  )}

                  {workspace?.isAdmin && ret.status === "PENDING_RECEIPT" && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        onClick={() => {
                          setReturnReviewTarget(ret);
                          setReturnReviewDecision("CONFIRM");
                          setReturnReviewReason("");
                          setReturnReviewError("");
                        }}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs px-3 py-1.5"
                      >
                        Confirm Receipt
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setReturnReviewTarget(ret);
                          setReturnReviewDecision("REJECT");
                          setReturnReviewReason("");
                          setReturnReviewError("");
                        }}
                        className="border-rose-200 text-rose-700 hover:bg-rose-50 text-xs px-3 py-1.5"
                      >
                        Reject Return
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 4: UNIFIED TRANSACTION HISTORY */}
      {activeTab === "transactions" && (
        <Card className="p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs space-y-4">
          <div>
            <h2 className="text-base font-bold text-[#17243B]">
              Transaction History
            </h2>
          </div>

          {scopedTransactions.length === 0 ? (
            <EmptyState title="No transactions yet" />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-stone-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-stone-50 text-stone-600 border-b border-stone-200">
                  <tr>
                    <th className="px-3.5 py-2.5 font-semibold">Date</th>
                    <th className="px-3.5 py-2.5 font-semibold">Type</th>
                    <th className="px-3.5 py-2.5 font-semibold">Project</th>
                    <th className="px-3.5 py-2.5 font-semibold">
                      Vendor / Party
                    </th>
                    <th className="px-3.5 py-2.5 font-semibold">Actor</th>
                    <th className="px-3.5 py-2.5 font-semibold">Ref</th>
                    <th className="px-3.5 py-2.5 font-semibold">Status</th>
                    <th className="px-3.5 py-2.5 font-semibold text-right">
                      Amount
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 bg-white">
                  {scopedTransactions.map((tx) => (
                    <tr key={tx.id} className="hover:bg-stone-50/60">
                      <td className="px-3.5 py-2.5 whitespace-nowrap text-stone-600">
                        {formatDate(tx.timestamp)}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap font-semibold text-stone-800">
                        {tx.type === "FUNDS_RECEIVED"
                          ? "Funds Received"
                          : tx.type === "MATERIAL_PURCHASE"
                            ? "Material Purchase"
                            : "Funds Returned"}
                      </td>
                      <td className="px-3.5 py-2.5 text-stone-700">
                        {tx.projectName}
                      </td>
                      <td className="px-3.5 py-2.5 text-stone-700">
                        <div>{tx.counterparty}</div>
                        <div className="text-[11px] text-stone-500 truncate max-w-[220px]">
                          {tx.description}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 text-stone-600">
                        {tx.actorName}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-stone-600">
                        <div>{tx.referenceId}</div>
                        {tx.receiptAvailable && tx.expenseId && (
                          <button
                            type="button"
                            onClick={() =>
                              setReceiptPreview({
                                expenseId: tx.expenseId!,
                                fileName: tx.receiptFileName || "Receipt",
                              })
                            }
                            className="text-[#345CF4] hover:underline inline-flex items-center gap-1 mt-0.5"
                          >
                            <FileText size={11} />
                            <span>Receipt</span>
                          </button>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <Badge value={tx.status} />
                      </td>
                      <td
                        className={`px-3.5 py-2.5 text-right font-bold whitespace-nowrap tabular-nums ${
                          tx.signedAmountPaise >= 0
                            ? "text-[#16A085]"
                            : "text-rose-700"
                        }`}
                      >
                        {tx.signedAmountPaise >= 0 ? "+" : "-"}
                        {formatCurrencyInr(Math.abs(tx.signedAmountPaise))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* MODAL: NEW MONEY REQUEST */}
      <Dialog
        open={requestModalOpen}
        onClose={() => setRequestModalOpen(false)}
        title="New Money Request"
      >
        {!workspace || (!workspace.usesCommonEmployeeWallet && !workspace.assignedProjects.length) ? (
          <div className="text-xs text-stone-600">
            You are not assigned to any active projects.
          </div>
        ) : (
          <form onSubmit={handleSubmitRequest} className="space-y-4">
            {formError && <ErrorNotice message={formError} />}
            <div>
              <label
                htmlFor="emm-project"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Project
              </label>
              <select
                id="emm-project"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                required={!workspace.usesCommonEmployeeWallet}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
              >
                {workspace.usesCommonEmployeeWallet && <option value="">General operations</option>}
                {workspace.assignedProjects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="emm-amount"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Requested Amount (INR)
              </label>
              <Input
                id="emm-amount"
                type="number"
                min="1"
                step="0.01"
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                required
              />
            </div>
            <div>
              <label
                htmlFor="emm-purpose"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Purpose
              </label>
              <Input
                id="emm-purpose"
                type="text"
                maxLength={1000}
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                required
              />
            </div>
            <div>
              <label
                htmlFor="emm-description"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Description (optional)
              </label>
              <textarea
                id="emm-description"
                rows={3}
                maxLength={2000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setRequestModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                className="bg-[#345CF4] hover:bg-[#2347D6] text-white"
              >
                {submitting ? "Submitting…" : "Submit Request"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      {/* MODAL: RECORD MATERIAL PURCHASE */}
      <RecordPurchaseModal
        open={purchaseModalOpen}
        onClose={() => setPurchaseModalOpen(false)}
        title="Record Material Purchase"
        workspace={workspace}
        initialProjectId={
          activeProjectId !== "ALL" && assignedProjects.some((p) => p.id === activeProjectId)
            ? activeProjectId
            : undefined
        }
        onSuccess={() => {
          setActiveTab("purchases");
          setSuccessMessage("Material purchase recorded and balance updated.");
          void loadWorkspace();
        }}
      />

      {/* MODAL: RETURN FUNDS */}
      <Dialog
        open={returnModalOpen}
        onClose={() => setReturnModalOpen(false)}
        title="Return Unused Funds"
      >
        {!workspace || (!workspace.usesCommonEmployeeWallet && !workspace.assignedProjects.length) ? (
          <div className="text-xs text-stone-600">
            You are not assigned to any active projects.
          </div>
        ) : (
          <form onSubmit={handleReturnSubmit} className="space-y-4">
            {retError && <ErrorNotice message={retError} />}

            <div>
              <label
                htmlFor="ret-project"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Project
              </label>
              <select
                id="ret-project"
                value={retProjectId}
                onChange={(e) => setRetProjectId(e.target.value)}
                required={!workspace.usesCommonEmployeeWallet}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
              >
                {workspace.usesCommonEmployeeWallet && <option value="">General operations</option>}
                {workspace.assignedProjects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.name}{!workspace.usesCommonEmployeeWallet && ` (Available: ${formatCurrencyInr(projectBalanceMap.get(proj.id) ?? 0)})`}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="ret-amount"
                  className="block text-xs font-semibold text-stone-700 mb-1"
                >
                  Amount to Return (INR)
                </label>
                <Input
                  id="ret-amount"
                  type="number"
                  min="1"
                  step="0.01"
                  value={retAmountRupees}
                  onChange={(e) => setRetAmountRupees(e.target.value)}
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="ret-date"
                  className="block text-xs font-semibold text-stone-700 mb-1"
                >
                  Transfer Date
                </label>
                <Input
                  id="ret-date"
                  type="date"
                  value={retDate}
                  onChange={(e) => setRetDate(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="ret-mode"
                  className="block text-xs font-semibold text-stone-700 mb-1"
                >
                  Payment Mode
                </label>
                <select
                  id="ret-mode"
                  value={retMode}
                  onChange={(e) => setRetMode(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
                >
                  <option value="BANK_TRANSFER">Bank Transfer</option>
                  <option value="UPI">UPI</option>
                  <option value="CASH">Cash</option>
                  <option value="CHEQUE">Cheque</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="ret-ref"
                  className="block text-xs font-semibold text-stone-700 mb-1"
                >
                  Reference (optional)
                </label>
                <Input
                  id="ret-ref"
                  type="text"
                  maxLength={120}
                  value={retRef}
                  onChange={(e) => setRetRef(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="ret-notes"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Notes (optional)
              </label>
              <textarea
                id="ret-notes"
                rows={2}
                maxLength={1000}
                value={retNotes}
                onChange={(e) => setRetNotes(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setReturnModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={retSubmitting}
                className="bg-[#345CF4] hover:bg-[#2347D6] text-white"
              >
                {retSubmitting ? "Submitting…" : "Submit Return"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      {/* MODAL: ADMIN RETURN CONFIRMATION */}
      <Dialog
        open={Boolean(returnReviewTarget)}
        onClose={() => setReturnReviewTarget(null)}
        title={
          returnReviewDecision === "CONFIRM"
            ? "Confirm Fund Return Receipt"
            : "Reject Fund Return"
        }
      >
        {returnReviewTarget && (
          <form onSubmit={handleReturnReviewSubmit} className="space-y-4">
            {returnReviewError && <ErrorNotice message={returnReviewError} />}
            <div className="rounded-xl bg-stone-50 border border-stone-200 p-3 text-xs space-y-1">
              <div>
                <span className="text-stone-600">Employee:</span>{" "}
                <strong>{returnReviewTarget.employeeName}</strong>
              </div>
              <div>
                <span className="text-stone-600">Project:</span>{" "}
                <strong>{returnReviewTarget.projectName}</strong>
              </div>
              <div>
                <span className="text-stone-600">Return Amount:</span>{" "}
                <strong className="text-emerald-700">
                  {formatCurrencyInr(returnReviewTarget.amountPaise)}
                </strong>
              </div>
            </div>
            <div>
              <label
                htmlFor="ret-rev-reason"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                {returnReviewDecision === "CONFIRM"
                  ? "Confirmation Note (optional)"
                  : "Rejection Reason"}
              </label>
              <textarea
                id="ret-rev-reason"
                rows={2}
                maxLength={1000}
                value={returnReviewReason}
                onChange={(e) => setReturnReviewReason(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setReturnReviewTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={returnReviewing}
                className={
                  returnReviewDecision === "CONFIRM"
                    ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                    : "bg-rose-600 hover:bg-rose-700 text-white"
                }
              >
                {returnReviewing
                  ? "Processing…"
                  : returnReviewDecision === "CONFIRM"
                    ? "Confirm Receipt"
                    : "Reject Return"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      {/* MODAL: ADMIN REQUEST REVIEW */}
      <Dialog
        open={Boolean(reviewTarget)}
        onClose={() => setReviewTarget(null)}
        title={
          reviewDecision === "APPROVE"
            ? "Approve Money Request"
            : "Reject Money Request"
        }
      >
        {reviewTarget && (
          <form onSubmit={handleReviewSubmit} className="space-y-4">
            {reviewError && <ErrorNotice message={reviewError} />}

            <div className="rounded-xl bg-stone-50 border border-stone-200 p-3 text-xs space-y-1">
              <div>
                <span className="font-semibold text-stone-700">Employee:</span>{" "}
                {reviewTarget.requesterName}
              </div>
              <div>
                <span className="font-semibold text-stone-700">Project:</span>{" "}
                {reviewTarget.projectName}
              </div>
              <div>
                <span className="font-semibold text-stone-700">
                  Original Requested Amount:
                </span>{" "}
                <strong className="text-stone-900">
                  {formatCurrencyInr(reviewTarget.requestedAmountPaise)}
                </strong>
              </div>
              <div>
                <span className="font-semibold text-stone-700">Purpose:</span>{" "}
                {reviewTarget.purpose}
              </div>
            </div>

            {reviewDecision === "APPROVE" ? (
              <>
                <div>
                  <label
                    htmlFor="emm-approved-amount"
                    className="block text-xs font-semibold text-stone-700 mb-1"
                  >
                    Approved Amount (INR)
                  </label>
                  <Input
                    id="emm-approved-amount"
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={approvedAmountRupees}
                    onChange={(e) => setApprovedAmountRupees(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="emm-approve-reason"
                    className="block text-xs font-semibold text-stone-700 mb-1"
                  >
                    {isAmountModified
                      ? "Reason for Modification (Required)"
                      : "Approval Note (Optional)"}
                  </label>
                  <textarea
                    id="emm-approve-reason"
                    rows={2}
                    maxLength={1000}
                    required={isAmountModified}
                    value={reviewReason}
                    onChange={(e) => setReviewReason(e.target.value)}
                    className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
                  />
                </div>
              </>
            ) : (
              <div>
                <label
                  htmlFor="emm-reject-reason"
                  className="block text-xs font-semibold text-stone-700 mb-1"
                >
                  Rejection Reason
                </label>
                <textarea
                  id="emm-reject-reason"
                  rows={3}
                  maxLength={1000}
                  value={reviewReason}
                  onChange={(e) => setReviewReason(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setReviewTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={reviewing}
                className={
                  reviewDecision === "APPROVE"
                    ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                    : "bg-rose-600 hover:bg-rose-700 text-white"
                }
              >
                {reviewing
                  ? "Processing…"
                  : reviewDecision === "APPROVE"
                    ? "Confirm Approval"
                    : "Confirm Rejection"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      {/* MODAL: ADMIN DISBURSEMENT */}
      <Dialog
        open={Boolean(disburseTarget)}
        onClose={() => setDisburseTarget(null)}
        title="Confirm Fund Disbursement"
      >
        {disburseTarget && (
          <form onSubmit={handleDisburseSubmit} className="space-y-4">
            {disburseError && <ErrorNotice message={disburseError} />}

            <div className="rounded-xl bg-stone-50 border border-stone-200 p-3 text-xs space-y-1">
              <div>
                <span className="font-semibold text-stone-700">Employee:</span>{" "}
                {disburseTarget.requesterName}
              </div>
              <div>
                <span className="font-semibold text-stone-700">Project:</span>{" "}
                {disburseTarget.projectName}
              </div>
              {disburseTarget.approvedAmountPaise != null &&
                disburseTarget.approvedAmountPaise !==
                  disburseTarget.requestedAmountPaise && (
                  <div>
                    <span className="font-semibold text-stone-700">
                      Original Requested:
                    </span>{" "}
                    {formatCurrencyInr(disburseTarget.requestedAmountPaise)}
                  </div>
                )}
              <div>
                <span className="font-semibold text-stone-700">
                  Amount to Disburse:
                </span>{" "}
                <strong className="text-emerald-700">
                  {formatCurrencyInr(
                    disburseTarget.approvedAmountPaise ??
                      disburseTarget.requestedAmountPaise,
                  )}
                </strong>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="emm-disburse-date"
                  className="block text-xs font-semibold text-stone-700 mb-1"
                >
                  Transfer Date
                </label>
                <Input
                  id="emm-disburse-date"
                  type="date"
                  value={transferDate}
                  onChange={(e) => setTransferDate(e.target.value)}
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="emm-disburse-mode"
                  className="block text-xs font-semibold text-stone-700 mb-1"
                >
                  Payment Mode
                </label>
                <select
                  id="emm-disburse-mode"
                  value={paymentMode}
                  onChange={(e) => setPaymentMode(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
                >
                  <option value="BANK_TRANSFER">Bank Transfer</option>
                  <option value="UPI">UPI</option>
                  <option value="NEFT">NEFT</option>
                  <option value="IMPS">IMPS</option>
                  <option value="CASH">Cash</option>
                  <option value="CHEQUE">Cheque</option>
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="emm-disburse-ref"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Transaction Reference (optional)
              </label>
              <Input
                id="emm-disburse-ref"
                type="text"
                maxLength={120}
                value={transferReference}
                onChange={(e) => setTransferReference(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="emm-disburse-notes"
                className="block text-xs font-semibold text-stone-700 mb-1"
              >
                Notes (optional)
              </label>
              <textarea
                id="emm-disburse-notes"
                rows={2}
                maxLength={1000}
                value={transferNotes}
                onChange={(e) => setTransferNotes(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setDisburseTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={disbursing}
                className="bg-[#345CF4] hover:bg-[#2347D6] text-white"
              >
                {disbursing ? "Disbursing…" : "Confirm Disbursement"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      {/* CENTERED RECEIPT IMAGE PREVIEW MODAL */}
      <Dialog
        open={Boolean(receiptPreview)}
        onClose={() => setReceiptPreview(null)}
        title={receiptPreview?.fileName || "Receipt Preview"}
      >
        {receiptPreview && (
          <div className="space-y-4 text-center">
            <img
              src={`${API_URL}/api/employee-money-management/purchases/${receiptPreview.expenseId}/receipt`}
              alt={receiptPreview.fileName}
              className="mx-auto max-h-[65vh] rounded-lg border border-stone-200 object-contain"
            />
            <div className="flex justify-end gap-2">
              <a
                href={`${API_URL}/api/employee-money-management/purchases/${receiptPreview.expenseId}/receipt?download=1`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#345CF4] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2347D6]"
              >
                <Download size={13} />
                <span>Download</span>
              </a>
              <Button
                variant="secondary"
                onClick={() => setReceiptPreview(null)}
              >
                Close
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
