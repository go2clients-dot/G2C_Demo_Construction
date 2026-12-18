import { useCallback, useEffect, useMemo, useState, type ButtonHTMLAttributes, type ChangeEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Eye,
  ExternalLink,
  FileText,
  FolderKanban,
  RefreshCw,
  Undo2,
  UserCheck,
  WalletCards,
  Search,
  X,
  XCircle,
} from "lucide-react";
import { formatCurrencyInr } from "@tavattam/shared";
import { api, API_URL } from "../lib/api";
import { formatDateTime } from "../lib/dates";
import { RedoHistoryAccordion } from "../components/RedoHistoryAccordion";
import { ImagePreviewLightbox } from "../components/StageCompletionRecords";
import { useAuth } from "../auth";
import {
  Button,
  Card,
  Dialog,
  ErrorNotice,
  Input,
} from "../components/ui";

export interface ApprovalItem {
  id: string;
  approvalType:
    | "STAGE_COMPLETION"
    | "APPROVAL_REQUEST"
    | "PROJECT_CLIENT_APPROVAL"
    | "PAYMENT_VERIFICATION"
    | "REIMBURSEMENT_CLAIM"
    | "FUND_REQUEST";
  approvalTypeLabel: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  stageName: string;
  subStageName: string | null;
  status: "PENDING" | "APPROVED" | "REDO_REQUIRED" | "RETURNED" | "REJECTED" | "CANCELLED";
  projectStageId?: string;
  submittedById?: string;
  assignedApproverId?: string | null;
  documentVersionId?: string | null;
  actualCompletionDate?: string | null;
  submittedBy: string;
  submittedAt: string;
  reviewerName: string | null;
  reviewedAt: string | null;
  remarks: string | null;
  reviewRemarks: string | null;
  workflowStatus?: string | null;
  redoResolved?: boolean;
  adminApproved?: boolean;
  clientApprovalRequired?: boolean;
  stageApprovalRequired?: boolean;
  agreedValuePaise?: number;
  approvedBy?: string | null;
  approvalMethod?: "CLIENT" | "ADMIN" | "ADMIN_ON_BEHALF_OF_CLIENT" | null;
  isWalletTransfer?: boolean;
  recipientUserId?: string;
  paymentDetails?: any;
}

export type TabType = "project" | "stages" | "payments";

const isRedoRecord = (item: Pick<ApprovalItem, "approvalType" | "status">) =>
  item.approvalType === "STAGE_COMPLETION" && (item.status === "REDO_REQUIRED" || item.status === "RETURNED");

const isRedoPending = (item: Pick<ApprovalItem, "approvalType" | "status" | "redoResolved">) =>
  isRedoRecord(item) && !item.redoResolved;

function StageActionIconButton({ label, children, className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} className={`group relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${className}`} {...props}>
      {children}
      <span role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-[10px] font-medium text-white opacity-0 shadow-md transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
        {label}
      </span>
    </button>
  );
}

export function ApprovalsPage() {
  const { user, hasPlanFeature } = useAuth();

  const [activeTab, setActiveTab] = useState<TabType>("project");
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Filters (Retained: status, project, search)
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [projectFilter, setProjectFilter] = useState<string>("ALL");
  const [searchTerm, setSearchTerm] = useState<string>("");

  // Action Dialog state
  const [actionItem, setActionItem] = useState<{
    item: ApprovalItem;
    action: "APPROVE" | "APPROVE_ON_BEHALF" | "REDO" | "REJECT" | "ACCEPT_REDO" | "REJECT_REDO";
  } | null>(null);
  const [actionRemarks, setActionRemarks] = useState("");
  const [submittingAction, setSubmittingAction] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [viewItem, setViewItem] = useState<ApprovalItem | null>(null);
  const [viewDetails, setViewDetails] = useState<any | null>(null);
  const [evidencePreviewIndex, setEvidencePreviewIndex] = useState<number | null>(null);
  const [loadingViewDetails, setLoadingViewDetails] = useState(false);

  // Subscription plan & permission checks for tabs
  const showProjectTab =
    hasPlanFeature("projects") &&
    (user?.role === "SUPER_ADMIN" ||
      user?.role === "ADMIN" ||
      user?.permissions?.includes("projects.read") ||
      user?.permissions?.includes("projects.approve"));

  const showStagesTab =
    (hasPlanFeature("site_reviews") || hasPlanFeature("projects")) &&
    (user?.role === "SUPER_ADMIN" ||
      user?.role === "ADMIN" ||
      user?.permissions?.includes("project_stages.read") ||
      user?.permissions?.includes("project_stages.approve") ||
      user?.permissions?.includes("site_reports.review") ||
      user?.permissions?.includes("projects.read"));

  const showPaymentsTab =
    (hasPlanFeature("payments") ||
      hasPlanFeature("financial_reports") ||
      hasPlanFeature("expenses")) &&
    (user?.role === "SUPER_ADMIN" ||
      user?.role === "ADMIN" ||
      user?.permissions?.includes("payments.read") ||
      user?.permissions?.includes("payments.approve") ||
      user?.permissions?.includes("expenses.approve") ||
      user?.permissions?.includes("site_reimbursements.approve"));

  // Ensure active tab fallback if current selection is not permitted
  useEffect(() => {
    if (activeTab === "project" && !showProjectTab) {
      if (showStagesTab) setActiveTab("stages");
      else if (showPaymentsTab) setActiveTab("payments");
    } else if (activeTab === "stages" && !showStagesTab) {
      if (showProjectTab) setActiveTab("project");
      else if (showPaymentsTab) setActiveTab("payments");
    } else if (activeTab === "payments" && !showPaymentsTab) {
      if (showProjectTab) setActiveTab("project");
      else if (showStagesTab) setActiveTab("stages");
    }
  }, [activeTab, showProjectTab, showStagesTab, showPaymentsTab]);

  const fetchApprovals = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const allFetchedItems: ApprovalItem[] = [];

      // 1. Project & Stage Approvals from financial reports API
      try {
        const res = await api<{
          items?: ApprovalItem[];
        }>("/reports/project-approvals?preset=ALL_TIME&pageSize=1000");

        const rawItems = res.items || [];
        for (const item of rawItems) {
          if (item.approvalType === "STAGE_COMPLETION" && !hasPlanFeature("site_reviews")) continue;
          if (item.approvalType === "PROJECT_CLIENT_APPROVAL" && !hasPlanFeature("projects")) continue;
          if (item.approvalType === "APPROVAL_REQUEST" && !hasPlanFeature("projects")) continue;
          allFetchedItems.push(item);
        }
      } catch (err: any) {
        console.warn("Could not fetch project-approvals report:", err);
      }

      // 2. Payment transactions from /payments/history (Client payments, vendor/labour payouts)
      if (hasPlanFeature("payments") || hasPlanFeature("financial_reports")) {
        try {
          const [payRes, pendingPaymentsRes] = await Promise.all([
            api<{ items: any[] }>("/payments/history"),
            api<{
              incomingPayments?: any[];
              outgoingPendingPayments?: any[];
            }>("/payments/requests"),
          ]);
          const payItems = payRes.items || [];
          for (const tx of payItems) {
            if (tx.paymentType === "INTERNAL_TRANSFER" && tx.status === "AWAITING_VERIFICATION") continue;
            const isClientPayment = tx.paymentType === "MONEY_RECEIVED" || tx.payerRole === "CLIENT";
            const isVendor = tx.recipientRole === "VENDOR" || tx.notes?.toLowerCase().includes("vendor");
            const isLabour = tx.recipientRole === "LABOUR" || tx.notes?.toLowerCase().includes("labour");
            const isReimburse = tx.notes?.toLowerCase().includes("reimburse");
            const isFund = tx.notes?.toLowerCase().includes("fund");

            let label = "Payment Verification";
            if (isClientPayment) label = "Client Payment";
            else if (isVendor) label = "Vendor Payment";
            else if (isLabour) label = "Labour Payment";
            else if (isReimburse) label = "Expense Reimbursement";
            else if (isFund) label = "Fund Payout";

            const normalizedStatus: "PENDING" | "APPROVED" | "REJECTED" =
              tx.status === "AWAITING_VERIFICATION"
                ? "PENDING"
                : ["VERIFIED", "PAID", "CONFIRMED", "ACCEPTED"].includes(String(tx.status).toUpperCase())
                ? "APPROVED"
                : "REJECTED";

            const amountStr =
              tx.amountPaise != null
                ? `₹${(tx.amountPaise / 100).toLocaleString("en-IN")}`
                : "";

            allFetchedItems.push({
              id: `payment-${tx.id}`,
              approvalType: "PAYMENT_VERIFICATION",
              approvalTypeLabel: label,
              projectId: tx.projectId || "",
              projectCode: tx.projectCode || "N/A",
              projectName: tx.projectName || (tx.projectId ? "Project Payment" : "Company Payment"),
              stageName: `${amountStr} via ${tx.paymentMethod || "Transfer"}${
                tx.paymentReference ? ` (Ref: ${tx.paymentReference})` : ""
              }`,
              subStageName: tx.recipientName ? `Paid to: ${tx.recipientName}` : null,
              status: normalizedStatus,
              submittedBy: `${tx.payerName || "Staff"} (${tx.payerRole || "Payer"})`,
              submittedById: tx.payerUserId,
              submittedAt: tx.paymentDate || tx.createdAt,
              reviewerName: tx.verifiedByName || null,
              reviewedAt: tx.verifiedAt || null,
              remarks: tx.notes || null,
              reviewRemarks: tx.rejectionReason || null,
              paymentDetails: tx,
            });
          }

          const pendingWalletPayments = [
            ...(pendingPaymentsRes.incomingPayments || []),
            ...(pendingPaymentsRes.outgoingPendingPayments || []),
          ];
          for (const tx of pendingWalletPayments) {
            allFetchedItems.push({
              id: `payment-${tx.id}`,
              approvalType: "PAYMENT_VERIFICATION",
              approvalTypeLabel: "Pending Acceptance",
              projectId: tx.projectId || "",
              projectCode: tx.projectCode || "N/A",
              projectName: tx.projectName || "Company Payment",
              stageName: `₹${(Number(tx.amountPaise || 0) / 100).toLocaleString("en-IN")} via ${String(tx.paymentMethod || "Transfer").replace("_", " ")}`,
              subStageName: `${tx.payerName || "Sender"} → ${tx.recipientName || "Recipient"}`,
              status: "PENDING",
              submittedBy: `${tx.payerName || "Sender"} (${tx.payerRole || "Payer"})`,
              submittedById: tx.payerUserId,
              submittedAt: tx.paymentDate || tx.createdAt,
              reviewerName: null,
              reviewedAt: null,
              remarks: tx.notes || null,
              reviewRemarks: null,
              isWalletTransfer: true,
              recipientUserId: tx.recipientUserId,
              paymentDetails: tx,
            });
          }
        } catch (err: any) {
          console.warn("Could not fetch payments history:", err);
        }
      }

      // 3. Site Reimbursement Claims from /site/reviews/reimbursements
      if (hasPlanFeature("site_reviews") || hasPlanFeature("expenses")) {
        try {
          const reimbRes = await api<{ items: any[] }>("/site/reviews/reimbursements");
          const reimbItems = reimbRes.items || [];
          for (const claim of reimbItems) {
            const normalizedStatus: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" =
              claim.status === "PENDING"
                ? "PENDING"
                : claim.status === "APPROVED"
                  ? "APPROVED"
                  : claim.status === "CANCELLED"
                    ? "CANCELLED"
                    : "REJECTED";
            const amountStr =
              claim.amountPaise != null
                ? `₹${(claim.amountPaise / 100).toLocaleString("en-IN")}`
                : "";
            allFetchedItems.push({
              id: `reimbursement-${claim.id}`,
              approvalType: "REIMBURSEMENT_CLAIM",
              approvalTypeLabel: "Expense Reimbursement",
              projectId: claim.projectId || "",
              projectCode: "",
              projectName: claim.projectName || "Project Expense",
              stageName: `${amountStr} — ${claim.category || "General Expense"}`,
              subStageName: claim.description || null,
              status: normalizedStatus,
              submittedBy: claim.requestedBy || "Staff",
              submittedAt: claim.expenseDate || claim.createdAt,
              reviewerName: null,
              reviewedAt: null,
              remarks: claim.description || null,
              reviewRemarks: claim.reviewRemarks || null,
            });
          }
        } catch (err: any) {
          console.warn("Could not fetch reimbursement claims:", err);
        }
      }

      // 4. Employee Fund requests from /employee-money-management/workspace
      if (hasPlanFeature("payments") || hasPlanFeature("expenses")) {
        try {
          const wsRes = await api<{ requests?: any[] }>("/employee-money-management/workspace?approvalScope=true");
          const fundReqs = wsRes.requests || [];
          for (const req of fundReqs) {
            const normalizedStatus: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" =
              req.status === "PENDING"
                ? "PENDING"
                : req.status === "APPROVED" || req.status === "DISBURSED"
                ? "APPROVED"
                : req.status === "CANCELLED"
                  ? "CANCELLED"
                  : "REJECTED";
            const amountStr =
              req.requestedAmountPaise != null
                ? `₹${(req.requestedAmountPaise / 100).toLocaleString("en-IN")}`
                : "";
            allFetchedItems.push({
              id: `fundreq-${req.id}`,
              approvalType: "FUND_REQUEST",
              approvalTypeLabel: "Fund Request",
              projectId: req.projectId || "",
              projectCode: "",
              projectName: req.projectName || "Project Fund",
              stageName: `${amountStr} (${req.purpose || "Operational Expenses"})`,
              subStageName: req.description || null,
              status: normalizedStatus,
              submittedBy: req.requesterName || "Employee",
              submittedAt: req.createdAt,
              reviewerName: req.reviewerName || null,
              reviewedAt: req.reviewedAt || null,
              remarks: req.purpose || null,
              reviewRemarks: req.rejectionReason || req.reviewReason || null,
            });
          }
        } catch (err: any) {
          console.warn("Could not fetch fund requests:", err);
        }
      }

      setItems(allFetchedItems);
    } catch (err: any) {
      setError(err?.message || "Failed to load approval requests");
    } finally {
      setLoading(false);
    }
  }, [hasPlanFeature]);

  useEffect(() => {
    void fetchApprovals();
  }, [fetchApprovals]);

  // Tab badge counters (Pending counts per category)
  const projectPendingCount = useMemo(
    () =>
      items.filter(
        (i) => (i.approvalType === "PROJECT_CLIENT_APPROVAL" || i.approvalType === "APPROVAL_REQUEST") && i.status === "PENDING"
      ).length,
    [items]
  );

  const stagesPendingCount = useMemo(
    () =>
      items.filter(
        (i) =>
          i.approvalType === "STAGE_COMPLETION" && i.status === "PENDING"
      ).length,
    [items]
  );

  const paymentsPendingCount = useMemo(
    () =>
      items.filter(
        (i) =>
          (i.approvalType === "PAYMENT_VERIFICATION" ||
            i.approvalType === "REIMBURSEMENT_CLAIM" ||
            i.approvalType === "FUND_REQUEST") &&
          i.status === "PENDING"
      ).length,
    [items]
  );

  // Items belonging to currently active category
  const categoryItems = useMemo(() => {
    if (activeTab === "project") {
      return items.filter((i) => i.approvalType === "PROJECT_CLIENT_APPROVAL" || i.approvalType === "APPROVAL_REQUEST");
    }
    if (activeTab === "stages") {
      return items.filter(
        (i) =>
          i.approvalType === "STAGE_COMPLETION"
      );
    }
    if (activeTab === "payments") {
      return items.filter(
        (i) =>
          i.approvalType === "PAYMENT_VERIFICATION" ||
          i.approvalType === "REIMBURSEMENT_CLAIM" ||
          i.approvalType === "FUND_REQUEST"
      );
    }
    return [];
  }, [items, activeTab]);

  // Independent summary metrics for current tab
  const summary = useMemo(() => {
    const pending = categoryItems.filter((i) => i.status === "PENDING").length;
    const approved = categoryItems.filter((i) => i.status === "APPROVED").length;
    const redoRequired = categoryItems.filter((i) => isRedoPending(i)).length;
    const cancelledOnly = categoryItems.filter((i) => i.status === "CANCELLED").length;
    const returned = activeTab === "stages"
      ? redoRequired
      : categoryItems.filter(
        (i) => i.status === "REDO_REQUIRED" || i.status === "RETURNED" || i.status === "REJECTED" || i.status === "CANCELLED"
      ).length;
    return {
      totalApprovals: categoryItems.length,
      pendingCount: pending,
      approvedCount: approved,
      returnedCount: returned,
      redoRequiredCount: redoRequired,
      cancelledOnlyCount: cancelledOnly,
    };
  }, [categoryItems]);

  // Unique projects list for dropdown filter scoped to current category
  const uniqueProjects = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of categoryItems) {
      if (item.projectId && !map.has(item.projectId)) {
        map.set(item.projectId, item.projectName || "Project");
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [categoryItems]);

  // Reset projectFilter if selected project is not in uniqueProjects
  useEffect(() => {
    if (projectFilter !== "ALL" && !uniqueProjects.some((p) => p.id === projectFilter)) {
      setProjectFilter("ALL");
    }
  }, [uniqueProjects, projectFilter]);

  // Filtered approval items based on status, project, and search term
  const filteredItems = useMemo(() => {
    return categoryItems.filter((item) => {
      // Status filter
      if (statusFilter !== "ALL") {
        if (statusFilter === "PENDING" && item.status !== "PENDING") return false;
        if (statusFilter === "APPROVED" && item.status !== "APPROVED") return false;
        if (
          statusFilter === "REDO_REQUIRED" &&
          !isRedoRecord(item) &&
          item.status !== "REJECTED" &&
          item.status !== "CANCELLED"
        ) {
          return false;
        }
        if (
          statusFilter === "REJECTED" &&
          item.status !== "REJECTED" &&
          item.status !== "CANCELLED"
        ) {
          return false;
        }
      }

      // Project filter
      if (projectFilter !== "ALL" && item.projectId !== projectFilter) {
        return false;
      }

      // Search term
      if (searchTerm.trim()) {
        const term = searchTerm.toLowerCase();
        const matchName = item.projectName?.toLowerCase().includes(term);
        const matchCode = item.projectCode?.toLowerCase().includes(term);
        const matchStage = item.stageName?.toLowerCase().includes(term);
        const matchSub = item.submittedBy?.toLowerCase().includes(term);
        const matchRemarks = item.remarks?.toLowerCase().includes(term);
        const matchType = item.approvalTypeLabel?.toLowerCase().includes(term);
        if (!matchName && !matchCode && !matchStage && !matchSub && !matchRemarks && !matchType) {
          return false;
        }
      }

      return true;
    });
  }, [categoryItems, statusFilter, projectFilter, searchTerm]);

  const requiresProjectApprovalReason = actionItem?.item.approvalType === "PROJECT_CLIENT_APPROVAL"
    && (actionItem.action === "APPROVE" || actionItem.action === "APPROVE_ON_BEHALF");

  const requiresStageOverrideReason = actionItem?.item.approvalType === "STAGE_COMPLETION" && actionItem.action === "APPROVE_ON_BEHALF";

  // Execute approval or rejection action using existing backend endpoints
  const handleExecuteDecision = async () => {
    if (!actionItem || (requiresProjectApprovalReason && !actionRemarks.trim()) ||
      (requiresStageOverrideReason && actionRemarks.trim().length < 2)) return;
    const { item, action } = actionItem;
    setSubmittingAction(true);
    setActionError(null);

    const idempotencyKey = crypto.randomUUID();

    try {
      if (item.approvalType === "PROJECT_CLIENT_APPROVAL") {
        if (action !== "REJECT") {
          await api(`/projects/${item.projectId}/${action === "APPROVE_ON_BEHALF" ? "approve-by-admin" : "admin-approve"}`, {
            method: "POST",
            body: JSON.stringify({
              idempotencyKey,
              reason: actionRemarks.trim(),
            }),
          });
        } else {
          throw new Error(
            "Direct rejection for client project contracts is managed via Project Settings"
          );
        }
      } else if (item.approvalType === "STAGE_COMPLETION") {
        const rawId = item.id.startsWith("stage-")
          ? item.id.replace("stage-", "")
          : item.id;
        const reviewingClientRedo = item.workflowStatus === "PENDING_REDO_REVIEW";
        await api(reviewingClientRedo
          ? `/site/reviews/stages/${rawId}/client-redo-decision`
          : `/site/reviews/stages/${rawId}`, {
          method: "POST",
          body: JSON.stringify({
            decision: reviewingClientRedo
              ? (action === "ACCEPT_REDO" ? "ACCEPT" : "REJECT")
              : action === "REDO" ? "REDO" : "APPROVE",
            remarks:
              actionRemarks.trim() ||
              (action !== "REDO"
                ? "Approved via Centralized Approvals"
                : "Redo requested via Centralized Approvals"),
            idempotencyKey,
            ...(reviewingClientRedo ? {} : { onBehalfOfClient: action === "APPROVE_ON_BEHALF" }),
          }),
        });
      } else if (item.approvalType === "APPROVAL_REQUEST") {
        const rawId = item.id.startsWith("request-")
          ? item.id.replace("request-", "")
          : item.id;
        await api(`/projects/${item.projectId}/approvals/${rawId}/decision`, {
          method: "POST",
          body: JSON.stringify({
            status: action === "APPROVE" ? "APPROVED" : "REJECTED",
            notes:
              actionRemarks.trim() ||
              (action === "APPROVE"
                ? "Approved via Centralized Approvals"
                : "Rejected"),
            idempotencyKey,
          }),
        });
      } else if (item.approvalType === "PAYMENT_VERIFICATION") {
        const rawId = item.id.startsWith("payment-")
          ? item.id.replace("payment-", "")
          : item.id;
        if (action === "APPROVE") {
          await api(`/payments/transactions/${rawId}/verify`, {
            method: "POST",
            body: JSON.stringify({ idempotencyKey }),
          });
        } else {
          await api(`/payments/transactions/${rawId}/reject`, {
            method: "POST",
            body: JSON.stringify({
              rejectionReason:
                actionRemarks.trim() || "Rejected via Centralized Approvals",
              idempotencyKey,
            }),
          });
        }
      } else if (item.approvalType === "REIMBURSEMENT_CLAIM") {
        const rawId = item.id.startsWith("reimbursement-")
          ? item.id.replace("reimbursement-", "")
          : item.id;
        await api(`/site/reviews/reimbursements/${rawId}`, {
          method: "POST",
          body: JSON.stringify({
            decision: action === "APPROVE" ? "APPROVED" : "REJECTED",
            remarks:
              actionRemarks.trim() ||
              (action === "APPROVE"
                ? "Approved via Centralized Approvals"
                : "Rejected via Centralized Approvals"),
            idempotencyKey,
          }),
        });
      } else if (item.approvalType === "FUND_REQUEST") {
        const rawId = item.id.startsWith("fundreq-")
          ? item.id.replace("fundreq-", "")
          : item.id;
        await api(`/employee-money-management/requests/${rawId}/review`, {
          method: "POST",
          body: JSON.stringify({
            decision: action === "APPROVE" ? "APPROVE" : "REJECT",
            reason:
              actionRemarks.trim() ||
              (action === "APPROVE"
                ? "Approved via Centralized Approvals"
                : "Rejected via Centralized Approvals"),
          }),
        });
      }

      // Close modal and refresh
      setActionItem(null);
      setActionRemarks("");
      setSuccessMessage(
        `${item.approvalTypeLabel} for "${item.projectName}" has been ${
          action === "REDO" || action === "ACCEPT_REDO"
            ? "returned to in progress"
            : action === "REJECT" || action === "REJECT_REDO"
              ? "returned to client approval"
              : "approved"
        } successfully.`
      );

      if (item.approvalType === "PROJECT_CLIENT_APPROVAL" && action !== "REJECT") {
        setItems((current) => current.map((row) =>
          row.id === item.id ? { ...row, status: "APPROVED" } : row,
        ));
      }

      // Trigger global event so badges update across the entire app
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      if (item.approvalType === "PAYMENT_VERIFICATION" && action === "APPROVE") {
        // Shared wallet listeners refresh the authoritative company and employee balances.
        window.dispatchEvent(new Event("tavattam:balance-updated"));
        window.dispatchEvent(new Event("tavattam:payment-verified"));
      }

      // Refresh list
      await fetchApprovals();
    } catch (err: any) {
      setActionError(
        err?.message || "Failed to submit decision. Please try again."
      );
    } finally {
      setSubmittingAction(false);
    }
  };

  const openStageRequest = async (item: ApprovalItem) => {
    const rawId = item.id.startsWith("stage-") ? item.id.slice(6) : item.id;
    setViewItem(item);
    setViewDetails(null);
    setLoadingViewDetails(true);
    try {
      setViewDetails(await api(`/site/stages/submissions/${rawId}/details`));
    } catch (err: any) {
      setError(err?.message || "Failed to load stage completion request details");
      setViewItem(null);
    } finally {
      setLoadingViewDetails(false);
    }
  };

  const cancelOwnStageRequest = async (item: ApprovalItem) => {
    if (item.approvalType !== "STAGE_COMPLETION" || item.status !== "PENDING" || item.submittedById !== user?.id) return;
    if (!window.confirm("Cancel this stage completion request?")) return;
    const rawId = item.id.startsWith("stage-") ? item.id.slice(6) : item.id;
    try {
      await api(`/site/stages/submissions/${rawId}/cancel`, { method: "POST" });
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      setViewItem(null);
      await fetchApprovals();
    } catch (err: any) {
      setError(err?.message || "Failed to cancel the completion request");
    }
  };

  const withdrawClientStageApproval = async (item: ApprovalItem) => {
    if (item.approvalType !== "STAGE_COMPLETION" || item.workflowStatus !== "AWAITING_CLIENT_APPROVAL") return;
    if (!window.confirm("Withdraw this client approval request and return it to pending admin approval?")) return;
    const rawId = item.id.startsWith("stage-") ? item.id.slice(6) : item.id;
    try {
      await api(`/site/reviews/stages/${rawId}/withdraw-client-approval`, { method: "POST" });
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      await fetchApprovals();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Unable to withdraw the client approval request");
    }
  };

  const editOwnApprovalRequest = async (item: ApprovalItem) => {
    if (item.approvalType !== "APPROVAL_REQUEST" || item.status !== "PENDING" || item.submittedById !== user?.id) return;
    const notes = window.prompt("Update request notes", item.remarks || "");
    if (notes == null || notes.trim().length < 2) return;
    const rawId = item.id.startsWith("request-") ? item.id.slice(8) : item.id;
    try {
      await api(`/projects/${item.projectId}/approvals/${rawId}`, {
        method: "PUT",
        body: JSON.stringify({
          documentVersionId: item.documentVersionId || null,
          type: item.stageName === "CHANGE_REQUEST" ? "CHANGE_REQUEST" : item.stageName === "INITIAL_PROJECT_APPROVAL" ? "INITIAL_PROJECT_APPROVAL" : "DOCUMENT_APPROVAL",
          notes: notes.trim(),
          assignedApproverId: item.assignedApproverId || null,
        }),
      });
      await fetchApprovals();
    } catch (err: any) {
      setError(err?.message || "Failed to update the approval request");
    }
  };

  const cancelOwnApprovalRequest = async (item: ApprovalItem) => {
    if (item.approvalType !== "APPROVAL_REQUEST" || item.status !== "PENDING" || item.submittedById !== user?.id) return;
    if (!window.confirm("Cancel this approval request?")) return;
    const rawId = item.id.startsWith("request-") ? item.id.slice(8) : item.id;
    try {
      await api(`/projects/${item.projectId}/approvals/${rawId}/cancel`, { method: "POST" });
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      await fetchApprovals();
    } catch (err: any) {
      setError(err?.message || "Failed to cancel the approval request");
    }
  };

  const canApproveStageNormally = (row: ApprovalItem) =>
    row.workflowStatus === "AWAITING_APPROVAL" &&
    (row.submittedById !== user?.id || row.stageApprovalRequired === false);

  const canOverrideStage = (row: ApprovalItem) =>
    (row.workflowStatus === "AWAITING_APPROVAL" || row.workflowStatus === "AWAITING_CLIENT_APPROVAL") &&
    (row.stageApprovalRequired !== false || row.workflowStatus === "AWAITING_CLIENT_APPROVAL");

  const canRedoStage = (row: ApprovalItem) =>
    row.workflowStatus === "AWAITING_APPROVAL" && row.submittedById !== user?.id;

  const canApproveRow = (row: ApprovalItem) => {
    if (!user || row.status !== "PENDING") return false;
    const admin = user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "OWNER";
    if (row.approvalType === "STAGE_COMPLETION") {
      return admin && Boolean(user.permissions?.includes("project_stages.approve"));
    }
    if (row.submittedById === user.id && !(admin && (
      row.approvalType === "PROJECT_CLIENT_APPROVAL" ||
      (row.approvalType === "APPROVAL_REQUEST" && row.stageName !== "INITIAL_PROJECT_APPROVAL")
    ))) return false;
    if (row.isWalletTransfer) return row.recipientUserId === user.id;
    if (row.approvalType === "APPROVAL_REQUEST") {
      return row.assignedApproverId === user.id ||
        ((user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "OWNER") &&
          Boolean(user.permissions?.includes("projects.approve")));
    }
    if (user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "OWNER") return true;
    if (row.approvalType === "PROJECT_CLIENT_APPROVAL") {
      return Boolean(user?.permissions?.includes("projects.approve"));
    }
    if (row.approvalType === "PAYMENT_VERIFICATION") {
      return Boolean(user?.permissions?.includes("payments.approve"));
    }
    if (row.approvalType === "REIMBURSEMENT_CLAIM") {
      return Boolean(
        user?.permissions?.includes("site_reimbursements.approve") ||
          user?.permissions?.includes("expenses.approve")
      );
    }
    if (row.approvalType === "FUND_REQUEST") {
      return Boolean(
        user?.permissions?.includes("payments.approve") ||
          user?.permissions?.includes("expenses.approve")
      );
    }
    return false;
  };

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      {/* Mobile header */}
      <div className="flex items-start justify-between gap-3 rounded-2xl border border-[#345CF4]/15 bg-[#345CF4]/[0.06] p-3 lg:hidden">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-[#345CF4]"><ClipboardList size={18} /></span>
          <div className="min-w-0"><h1 className="text-xl font-bold tracking-tight text-[#17243B]">Approvals</h1><p className="mt-1 text-[11px] leading-4 text-[#69768B]">Manage project approvals, stages and payments</p></div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5"><ClipboardList size={22} className="text-[#345CF4]/60" aria-hidden="true" /><Button variant="secondary" onClick={fetchApprovals} disabled={loading} className="h-8 w-8 p-0" title="Refresh approvals" aria-label="Refresh approvals"><RefreshCw size={14} className={loading ? "animate-spin" : ""} /></Button></div>
      </div>

      {/* Desktop header */}
      <div className="hidden flex-col gap-4 sm:flex-row sm:items-center sm:justify-between lg:flex">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#101C32]">
            Approvals
          </h1>
          
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            onClick={fetchApprovals}
            disabled={loading}
            className="flex items-center gap-2 text-slate-700 bg-white hover:bg-slate-50"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Mobile category tabs */}
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#345CF4]/15 bg-white p-1 lg:hidden" role="tablist" aria-label="Approval categories">
        {[
          ...(showProjectTab ? [{ tab: "project" as const, label: "Project Approval", Icon: FolderKanban, count: projectPendingCount }] : []),
          ...(showStagesTab ? [{ tab: "stages" as const, label: "Stages", Icon: CheckCircle2, count: stagesPendingCount }] : []),
          ...(showPaymentsTab ? [{ tab: "payments" as const, label: "Payments", Icon: WalletCards, count: paymentsPendingCount }] : []),
        ].map(({ tab, label, Icon, count }) => (
          <button key={tab} type="button" role="tab" aria-selected={activeTab === tab} onClick={() => { setActiveTab(tab); setStatusFilter("ALL"); setProjectFilter("ALL"); setSearchTerm(""); }} className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 text-center text-[9px] font-semibold leading-3 transition-colors ${activeTab === tab ? "border-b-2 border-[#345CF4] bg-[#345CF4]/[0.08] text-[#345CF4]" : "border-b-2 border-transparent text-slate-500 hover:bg-slate-50"}`}>
            <Icon size={15} /><span>{label}</span>{count > 0 && <span className="rounded-full bg-[#345CF4]/10 px-1.5 py-0.5 text-[9px] text-[#345CF4]">{count}</span>}
          </button>
        ))}
      </div>

      {/* Desktop category tabs */}
      <div className="hidden border-b border-slate-200 gap-8 overflow-x-auto lg:flex">
        {showProjectTab && (
          <button
            type="button"
            onClick={() => {
              setActiveTab("project");
              setStatusFilter("ALL");
              setProjectFilter("ALL");
              setSearchTerm("");
            }}
            className={`pb-3.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
              activeTab === "project"
                ? "border-[#345CF4] text-[#345CF4]"
                : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"
            }`}
          >
            <span>Project Approval</span>
            {projectPendingCount > 0 && (
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                  activeTab === "project"
                    ? "bg-[#345CF4]/10 text-[#345CF4]"
                    : "bg-slate-100 text-slate-600"
                }`}
              >
                {projectPendingCount}
              </span>
            )}
          </button>
        )}

        {showStagesTab && (
          <button
            type="button"
            onClick={() => {
              setActiveTab("stages");
              setStatusFilter("ALL");
              setProjectFilter("ALL");
              setSearchTerm("");
            }}
            className={`pb-3.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
              activeTab === "stages"
                ? "border-[#345CF4] text-[#345CF4]"
                : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"
            }`}
          >
            <span>Stages</span>
            {stagesPendingCount > 0 && (
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                  activeTab === "stages"
                    ? "bg-[#345CF4]/10 text-[#345CF4]"
                    : "bg-slate-100 text-slate-600"
                }`}
              >
                {stagesPendingCount}
              </span>
            )}
          </button>
        )}

        {showPaymentsTab && (
          <button
            type="button"
            onClick={() => {
              setActiveTab("payments");
              setStatusFilter("ALL");
              setProjectFilter("ALL");
              setSearchTerm("");
            }}
            className={`pb-3.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
              activeTab === "payments"
                ? "border-[#345CF4] text-[#345CF4]"
                : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"
            }`}
          >
            <span>Payments</span>
            {paymentsPendingCount > 0 && (
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                  activeTab === "payments"
                    ? "bg-[#345CF4]/10 text-[#345CF4]"
                    : "bg-slate-100 text-slate-600"
                }`}
              >
                {paymentsPendingCount}
              </span>
            )}
          </button>
        )}
      </div>

      {/* Success banner */}
      {successMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
            <span>{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="text-emerald-600 hover:text-emerald-800"
            aria-label="Dismiss notice"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Error banner */}
      {error && <ErrorNotice message={error} />}

      {/* Mobile approval summary */}
      <div className="grid grid-cols-3 gap-2 lg:hidden">
        <button type="button" onClick={() => setStatusFilter("PENDING")} className="min-w-0 rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 text-left shadow-none"><Clock size={16} className="text-amber-600" /><p className="mt-1 truncate text-[9px] font-semibold uppercase tracking-wide text-amber-700">Pending</p><p className="mt-1 text-xl font-bold text-amber-800">{summary.pendingCount}</p></button>
        <button type="button" onClick={() => setStatusFilter("APPROVED")} className="min-w-0 rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5 text-left shadow-none"><CheckCircle2 size={16} className="text-emerald-600" /><p className="mt-1 truncate text-[9px] font-semibold uppercase tracking-wide text-emerald-700">Approved</p><p className="mt-1 text-xl font-bold text-emerald-800">{summary.approvedCount}</p></button>
        <button type="button" onClick={() => setStatusFilter(activeTab === "stages" ? "REDO_REQUIRED" : "REJECTED")} className="min-w-0 rounded-xl border border-rose-200 bg-rose-50/70 p-2.5 text-left shadow-none"><XCircle size={16} className="text-rose-600" /><p className="mt-1 truncate text-[9px] font-semibold uppercase tracking-wide text-rose-700">{activeTab === "stages" ? "Redo" : "Rejected / Cancelled"}</p><p className="mt-1 text-xl font-bold text-rose-800">{summary.returnedCount}</p><div className="mt-1 flex justify-between gap-1 text-[9px] text-rose-700"><span>{activeTab === "stages" ? "Unresolved" : "Rejected"} {summary.redoRequiredCount}</span>{activeTab !== "stages" && <span>Cancelled {summary.cancelledOnlyCount}</span>}</div></button>
      </div>

      {/* Desktop approval summary */}
      <div className="hidden grid-cols-1 gap-4 sm:grid-cols-3 sm:items-stretch lg:grid">
        {/* Pending Card */}
        <button
          type="button"
          onClick={() => setStatusFilter("PENDING")}
          className={`flex h-full min-h-[156px] flex-col rounded-2xl border bg-white p-4 text-left shadow-xs transition-all ${
            statusFilter === "PENDING"
              ? "border-amber-400 ring-2 ring-amber-200"
              : "border-slate-200 hover:border-amber-300"
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="rounded-lg bg-amber-100 p-2 text-amber-700">
              <Clock size={18} />
            </span>
            <span className="text-right text-xs font-semibold uppercase tracking-wider text-amber-700">
              {activeTab === "project" ? "Pending Approval" : activeTab === "stages" ? "Pending Completion Approval" : "Pending Payments"}
            </span>
          </div>
          <div className="mt-auto pt-3">
            <p className="text-3xl font-extrabold text-amber-900">{summary.pendingCount}</p>
            <p className="mt-1 text-xs text-amber-700/80">
              {activeTab === "project"
                ? "Project requests awaiting action"
                : activeTab === "stages"
                  ? "Stage completions awaiting review"
                  : "Payments awaiting verification"}
            </p>
          </div>
        </button>

        {/* Approved Card */}
        <button
          type="button"
          onClick={() => setStatusFilter("APPROVED")}
          className={`flex h-full min-h-[156px] flex-col rounded-2xl border bg-white p-4 text-left shadow-xs transition-all ${
            statusFilter === "APPROVED"
              ? "border-emerald-400 ring-2 ring-emerald-200"
              : "border-slate-200 hover:border-emerald-300"
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="rounded-lg bg-emerald-100 p-2 text-emerald-700">
              <CheckCircle2 size={18} />
            </span>
            <span className="text-right text-xs font-semibold uppercase tracking-wider text-emerald-700">
              {activeTab === "project" ? "Approved" : activeTab === "stages" ? "Approved Stages" : "Approved Payments"}
            </span>
          </div>
          <div className="mt-auto pt-3">
            <p className="text-3xl font-extrabold text-emerald-900">{summary.approvedCount}</p>
            <p className="mt-1 text-xs text-emerald-700/80">
              {activeTab === "project"
                ? "Approved project requests"
                : activeTab === "stages"
                  ? "Approved stage completions"
                  : "Verified payments"}
            </p>
          </div>
        </button>

        {/* Rejected/Returned Card */}
        <button
          type="button"
          onClick={() => setStatusFilter(activeTab === "stages" ? "REDO_REQUIRED" : "REJECTED")}
          className={`flex h-full min-h-[156px] flex-col rounded-2xl border bg-white p-4 text-left shadow-xs transition-all ${
            statusFilter === (activeTab === "stages" ? "REDO_REQUIRED" : "REJECTED")
              ? "border-rose-400 ring-2 ring-rose-200"
              : "border-slate-200 hover:border-rose-300"
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="rounded-lg bg-rose-100 p-2 text-rose-700">
              <XCircle size={18} />
            </span>
            <span className="text-right text-xs font-semibold uppercase tracking-wider text-rose-700">
              {activeTab === "stages" ? "REDO / CANCELLED" : "REJECTED / CANCELLED"}
            </span>
          </div>
          <div className="mt-2 border-t border-slate-100 py-2">
            <p className="text-3xl font-extrabold text-rose-900">{summary.returnedCount}</p>
          </div>
          <div className="mt-auto space-y-0.5 border-t border-slate-100 pt-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-600">{activeTab === "stages" ? "Redo" : "Rejected"}</span>
              <span className="font-bold text-rose-700">{summary.redoRequiredCount}</span>
            </div>
            <div className="flex items-center justify-between"><span className="font-medium text-slate-600">Cancelled</span><span className="font-bold text-rose-700">{summary.cancelledOnlyCount}</span></div>
          </div>
        </button>
      </div>

      {/* Retained Filter Bar (Search, Status Filter, Project Filter; All Approval Types dropdown removed) */}
      <Card className="hidden p-4 sm:p-5 lg:block">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* Search box */}
          <div className="relative">
            <Search
              size={16}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <Input
              type="text"
              placeholder={
                activeTab === "project"
                  ? "Search by project or client..."
                  : activeTab === "stages"
                  ? "Search by stage, sub-stage, staff..."
                  : "Search payment, payee, vendor, staff..."
              }
              value={searchTerm}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setSearchTerm(e.target.value)
              }
              className="pl-9 h-10 text-sm"
            />
          </div>

          {/* Status selector */}
          <div>
            <select
              value={statusFilter}
              onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                setStatusFilter(e.target.value)
              }
              className="field h-10 text-sm w-full"
            >
              <option value="ALL">{activeTab === "project" ? "All Status" : "All Statuses"}</option>
              <option value="PENDING">Pending Only</option>
              <option value="APPROVED">Approved Only</option>
              <option value={activeTab === "stages" ? "REDO_REQUIRED" : "REJECTED"}>
                {activeTab === "stages" ? "Redo / Cancelled" : "Rejected / Cancelled"}
              </option>
            </select>
          </div>

          {/* Project selector */}
          <div>
            <select
              value={projectFilter}
              onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                setProjectFilter(e.target.value)
              }
              className="field h-10 text-sm w-full"
            >
              <option value="ALL">All Projects</option>
              {uniqueProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Active filter badges indicator */}
        {(statusFilter !== "ALL" ||
          projectFilter !== "ALL" ||
          searchTerm) && (
          <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span>
              Showing {filteredItems.length} matching result
              {filteredItems.length === 1 ? "" : "s"}
            </span>
            <button
              type="button"
              onClick={() => {
                setStatusFilter("ALL");
                setProjectFilter("ALL");
                setSearchTerm("");
              }}
              className="font-medium text-[#345CF4] hover:underline"
            >
              Reset to Defaults
            </button>
          </div>
        )}
      </Card>

      {/* Mobile filters */}
      <Card className="border-[#345CF4]/15 bg-[#345CF4]/[0.04] p-3 shadow-none lg:hidden">
        <div className="relative"><Search size={15} className="absolute left-3 top-2.5 text-slate-400" /><Input type="text" placeholder={activeTab === "project" ? "Search by project or client..." : activeTab === "stages" ? "Search by stage or staff..." : "Search payments..."} value={searchTerm} onChange={(e: ChangeEvent<HTMLInputElement>) => setSearchTerm(e.target.value)} className="h-9 w-full pl-9 text-xs" /></div>
        <div className="mt-2 grid grid-cols-2 gap-2"><select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="field h-9 min-w-0 text-xs"><option value="ALL">All Status</option><option value="PENDING">Pending Only</option><option value="APPROVED">Approved Only</option><option value={activeTab === "stages" ? "REDO_REQUIRED" : "REJECTED"}>{activeTab === "stages" ? "Redo / Cancelled" : "Rejected / Cancelled"}</option></select><select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} className="field h-9 min-w-0 text-xs"><option value="ALL">All Projects</option>{uniqueProjects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
        {(statusFilter !== "ALL" || projectFilter !== "ALL" || searchTerm) && <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-slate-500"><span>{filteredItems.length} matching results</span><button type="button" onClick={() => { setStatusFilter("ALL"); setProjectFilter("ALL"); setSearchTerm(""); }} className="font-medium text-[#345CF4]">Reset</button></div>}
      </Card>

      {/* Main Approvals Table */}
      <Card className="hidden overflow-hidden border border-slate-200 lg:block">
        <div className="overflow-x-auto">
          <table className={`w-full text-left text-xs ${activeTab === "stages" ? "min-w-[820px] table-fixed" : "min-w-[760px]"}`}>
            <thead className="border-b border-slate-200 bg-slate-50/80 font-semibold text-slate-700">
              <tr>
                {activeTab === "payments" ? (
                  <>
                    <th className="px-4 py-3.5">From</th>
                    <th className="px-4 py-3.5">To</th>
                    <th className="px-4 py-3.5">Payment For</th>
                    <th className="px-4 py-3.5 text-right">Amount</th>
                  </>
                ) : <th className={`px-4 py-3.5 ${activeTab === "stages" ? "w-[17%]" : ""}`}>{activeTab === "project" ? "Project Name" : "Project"}</th>}
                {activeTab !== "payments" && <>
                  <th className={`px-4 py-3.5 ${activeTab === "stages" ? "w-[19%]" : ""}`}>
                    {activeTab === "project" ? "Contract Value" : "Stage / Item"}
                  </th>
                  {activeTab !== "project" && <th className={`px-4 py-3.5 ${activeTab === "stages" ? "w-[13%]" : ""}`}>Submitted By</th>}
                </>}
                <th className={`whitespace-nowrap px-4 py-3.5 ${activeTab === "stages" ? "w-[17%]" : ""}`}>{activeTab === "stages" ? "Submission Date & Time" : "Date"}</th>
                <th className={`whitespace-nowrap px-4 py-3.5 ${activeTab === "stages" ? "w-[16%]" : ""}`}>Status</th>
                {activeTab === "project" && <th className="px-4 py-3.5">Approved By</th>}
                <th className={`px-4 py-3.5 text-center ${activeTab === "stages" ? "w-[18%]" : ""}`}>Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={activeTab === "payments" ? 7 : 6} className="py-12 text-center text-slate-400">
                    <RefreshCw
                      size={24}
                      className="animate-spin mx-auto mb-2 text-slate-400"
                    />
                    Loading approval records...
                  </td>
                </tr>
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={activeTab === "payments" ? 7 : 6} className="py-12 text-center text-slate-500">
                    <CheckCircle2
                      size={32}
                      className="mx-auto mb-2 text-slate-300"
                    />
                    {activeTab === "project" &&
                      "No project approval requests found matching your filters."}
                    {activeTab === "stages" &&
                      "No stage completion or milestone approvals found matching your filters."}
                    {activeTab === "payments" &&
                      "No payment, reimbursement, or fund approvals found matching your filters."}
                  </td>
                </tr>
              ) : (
                filteredItems.map((row) => {
                  const isPending = row.status === "PENDING";
                  const stagePendingLabel = row.workflowStatus === "PENDING_REDO_REVIEW"
                    ? "Pending Redo Review"
                    : row.workflowStatus === "AWAITING_CLIENT_APPROVAL"
                      ? "Awaiting Client Approval"
                      : "Awaiting Admin Approval";
                  if (activeTab === "payments") {
                    const details = row.paymentDetails || {};
                    const isAdmin = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER";
                    const payer = details.payerRole === "ADMIN" || details.payerRole === "SUPER_ADMIN" ? "Company" : (details.payerName || row.submittedBy || "—");
                    const recipient = details.recipientRole === "ADMIN" || details.recipientRole === "SUPER_ADMIN" ? "Company" : (details.recipientName || "—");
                    const paymentFor = details.purpose || details.category || details.notes || row.projectName || row.approvalTypeLabel || "—";
                    const amountPaise = Number(details.amountPaise ?? (row as any).amountPaise ?? (row as any).requestedAmountPaise ?? 0);
                    return (
                      <tr key={row.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-4 py-3.5 font-medium text-slate-800">{isAdmin ? payer : (details.payerName || payer)}</td>
                        <td className="px-4 py-3.5 font-medium text-slate-800">{isAdmin ? recipient : (details.recipientName || recipient)}</td>
                        <td className="max-w-[18rem] truncate px-4 py-3.5 text-slate-700" title={String(paymentFor)}>{paymentFor}</td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold text-slate-900">{formatCurrencyInr(amountPaise)}</td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-slate-600">{row.submittedAt ? formatDateTime(row.submittedAt).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase()) : "—"}</td>
                        <td className="whitespace-nowrap px-4 py-3.5">{row.status === "PENDING" ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">{row.isWalletTransfer ? "Pending Acceptance" : "Pending Approval"}</span> : row.status === "APPROVED" ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">{row.isWalletTransfer ? "Accepted" : "Paid"}</span> : <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">{row.status === "CANCELLED" ? "Cancelled" : "Rejected"}</span>}</td>
                        <td className="whitespace-nowrap px-4 py-3.5 text-center"><div className="inline-flex items-center justify-center gap-1.5">
                          <StageActionIconButton onClick={() => { setViewItem(row); setViewDetails(row.paymentDetails || null); }} label="View payment details" className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 focus-visible:ring-slate-300"><Eye size={14} /></StageActionIconButton>
                          {isPending && row.isWalletTransfer && canApproveRow(row) && <StageActionIconButton onClick={() => setActionItem({ item: row, action: "APPROVE" })} label="Accept payment" className="border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700 focus-visible:ring-emerald-300"><Check size={14} /></StageActionIconButton>}
                          {isPending && !row.isWalletTransfer && canApproveRow(row) && <StageActionIconButton onClick={() => setActionItem({ item: row, action: "APPROVE" })} label="Approve payment" className="border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700 focus-visible:ring-emerald-300"><Check size={14} /></StageActionIconButton>}
                          {isPending && canApproveRow(row) && <StageActionIconButton onClick={() => setActionItem({ item: row, action: "REJECT" })} label="Reject payment" className="border-rose-300 bg-white text-rose-700 hover:bg-rose-50 focus-visible:ring-rose-300"><X size={14} /></StageActionIconButton>}
                        </div></td>
                      </tr>
                    );
                  }
                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-slate-50/70 transition-colors"
                    >
                      {/* Project info */}
                      <td className="px-4 py-3.5">
                        <div className="font-semibold text-slate-900">
                          {row.projectName}
                        </div>
                      </td>

                      {/* Stage / Item */}
                      <td className="px-4 py-3.5 max-w-xs">
                        {activeTab === "project" ? (
                          <span className="font-medium text-slate-800">{formatCurrencyInr(Number(row.agreedValuePaise ?? 0))}</span>
                        ) : (
                          <>
                            <div className="font-medium text-slate-800 truncate">{row.stageName}</div>
                            {row.subStageName && <div className="text-[11px] text-slate-500 truncate">{row.subStageName}</div>}
                          </>
                        )}
                      </td>

                      {/* Submitted By */}
                      {activeTab !== "project" && <td className="px-4 py-3.5 text-slate-600">
                        {row.submittedBy || "Staff"}
                      </td>}

                      {/* Submission Date */}
                      <td className="whitespace-nowrap px-4 py-3.5 text-slate-600">
                        {row.submittedAt
                          ? activeTab === "stages"
                            ? formatDateTime(row.submittedAt).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase())
                            : row.submittedAt.slice(0, 10)
                          : "—"}
                      </td>

                      {/* Status */}
                      <td className="whitespace-nowrap px-4 py-3.5">
                        {row.status === "PENDING" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                            <Clock size={12} />
                            {activeTab === "stages" && row.approvalType === "STAGE_COMPLETION"
                              ? stagePendingLabel
                              : row.isWalletTransfer ? "Pending Acceptance" : "Pending Approval"}
                          </span>
                        )}
                        {row.status === "APPROVED" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                            <Check size={12} />
                            Approved
                          </span>
                        )}
                        {(row.status === "REDO_REQUIRED" || row.status === "RETURNED" || row.status === "REJECTED") && (
                          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${activeTab === "stages" && isRedoRecord(row) ? (row.redoResolved ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800") : "bg-rose-100 text-rose-800"}`}>
                            {activeTab === "stages" && isRedoRecord(row) ? (row.redoResolved ? <Check size={12} /> : <Clock size={12} />) : <X size={12} />}
                            {activeTab === "stages" && isRedoRecord(row) ? (row.redoResolved ? "Redo Completed" : "Redo Pending") : "Rejected"}
                          </span>
                        )}
                        {row.status === "CANCELLED" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                            <XCircle size={12} />
                            Cancelled
                          </span>
                        )}
                      </td>

                      {activeTab === "project" && (
                        <td className="px-4 py-3.5 text-slate-700">
                          {row.status === "PENDING" ? (
                            <span>—</span>
                          ) : row.approvalMethod === "CLIENT" ? (
                            <span className="font-normal text-slate-900">Client</span>
                          ) : row.approvalMethod === "ADMIN" || row.approvalMethod === "ADMIN_ON_BEHALF_OF_CLIENT" ? (
                            <span className="font-normal text-slate-900">Administrator</span>
                          ) : (
                            <span className="text-slate-500">Not recorded</span>
                          )}
                        </td>
                      )}

                      {/* Action buttons */}
                      <td className="whitespace-nowrap px-4 py-3.5 text-center">
                        <div className={activeTab === "project"
                          ? "inline-flex items-center justify-center gap-2"
                          : activeTab === "stages"
                            ? "inline-flex items-center justify-center gap-1.5"
                            : "inline-flex items-center justify-center gap-1.5 whitespace-nowrap"}>
                          {/* View details */}
                          {row.approvalType === "STAGE_COMPLETION" ? (
                            <StageActionIconButton
                              onClick={() => void openStageRequest(row)}
                              label="View"
                              className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 focus-visible:ring-slate-300"
                            >
                              <Eye size={14} />
                            </StageActionIconButton>
                          ) : row.approvalType === "PAYMENT_VERIFICATION" ? (
                            <StageActionIconButton
                              onClick={() => { setViewItem(row); setViewDetails(row.paymentDetails || null); }}
                              label="View Payment Details"
                              className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 focus-visible:ring-slate-300"
                            >
                              <Eye size={14} />
                            </StageActionIconButton>
                          ) : row.isWalletTransfer ? (
                            <StageActionIconButton
                              onClick={() => {
                                setViewItem(row);
                                setViewDetails(row.paymentDetails || null);
                              }}
                              label="View Payment Details"
                              className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 focus-visible:ring-slate-300"
                            >
                              <Eye size={14} />
                            </StageActionIconButton>
                          ) : row.projectId ? (
                            <Link
                              to={`/projects/${row.projectId}`}
                              title="View Project Details"
                              aria-label={`View Project Details for ${row.projectName}`}
                              className={activeTab === "project"
                                ? "inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#345CF4]/25 bg-white text-[#345CF4] transition-colors hover:bg-[#345CF4]/5"
                                : "inline-flex w-full items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"}
                            >
                              {activeTab === "project" ? <Eye size={16} aria-hidden="true" /> : <><span>Details</span><ExternalLink size={12} /></>}
                            </Link>
                          ) : (
                            <Link
                              to="/payments"
                              title="View Payments"
                              className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                            >
                              <span>Details</span>
                              <ExternalLink size={12} />
                            </Link>
                          )}

                          {/* Inline Approve / Reject for Pending */}
                          {isPending && row.isWalletTransfer && canApproveRow(row) && (
                            <>
                              <button type="button" onClick={() => setActionItem({ item: row, action: "APPROVE" })} title="Accept Payment" className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-emerald-700"><Check size={12} /><span>Accept Payment</span></button>
                              <button type="button" onClick={() => setActionItem({ item: row, action: "REJECT" })} title="Reject Payment" className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-50"><X size={12} /><span>Reject</span></button>
                            </>
                          )}
                          {isPending && !row.isWalletTransfer && canApproveRow(row) && (
                            <>
                              {row.approvalType === "STAGE_COMPLETION" && row.workflowStatus === "PENDING_REDO_REVIEW" && (
                                <>
                                  <StageActionIconButton label="Accept Redo" onClick={() => setActionItem({ item: row, action: "ACCEPT_REDO" })} className="border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700 focus-visible:ring-emerald-300"><CheckCircle2 size={15} /></StageActionIconButton>
                                  <StageActionIconButton label="Reject Redo" onClick={() => setActionItem({ item: row, action: "REJECT_REDO" })} className="border-rose-300 bg-white text-rose-700 hover:bg-rose-50 focus-visible:ring-rose-300"><XCircle size={15} /></StageActionIconButton>
                                </>
                              )}
                              {row.workflowStatus !== "PENDING_REDO_REVIEW" && row.approvalType !== "PROJECT_CLIENT_APPROVAL" && !row.adminApproved &&
                                (row.approvalType !== "STAGE_COMPLETION" || canApproveStageNormally(row)) && (activeTab === "stages" ? (
                                <StageActionIconButton label={row.stageApprovalRequired === false ? "Approve & Complete Stage" : "Approve & Send to Client"} onClick={() => setActionItem({ item: row, action: "APPROVE" })} className="border-emerald-600 bg-emerald-600 text-white shadow-xs hover:bg-emerald-700 focus-visible:ring-emerald-300"><Check size={15} /></StageActionIconButton>
                              ) : (
                                <button type="button" onClick={() => setActionItem({ item: row, action: "APPROVE" })} title="Approve Request" className="inline-flex w-full items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 transition-colors shadow-xs"><Check size={12} /><span>Approve</span></button>
                              ))}

                              {(row.approvalType === "PROJECT_CLIENT_APPROVAL" ||
                                (row.approvalType === "STAGE_COMPLETION" && canOverrideStage(row))) &&
                                (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") && (
                                activeTab === "stages" ? <StageActionIconButton
                                  onClick={() => setActionItem({ item: row, action: "APPROVE_ON_BEHALF" })}
                                  label="Approve on Behalf of Client"
                                  className="border-emerald-300 bg-white text-emerald-700 hover:bg-emerald-50 focus-visible:ring-emerald-300"
                                ><UserCheck size={15} /></StageActionIconButton> : <button type="button" onClick={() => setActionItem({ item: row, action: "APPROVE_ON_BEHALF" })} title="Approve on Behalf of Client" className="col-span-2 inline-flex w-full items-center justify-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 transition-colors"><CheckCircle2 size={12} /><span>Approve on Behalf of Client</span></button>
                              )}

                              {row.approvalType === "STAGE_COMPLETION" &&
                                row.workflowStatus === "AWAITING_CLIENT_APPROVAL" &&
                                (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") && (
                                <StageActionIconButton
                                  onClick={() => void withdrawClientStageApproval(row)}
                                  label="Cancel Request"
                                  className="border-amber-300 bg-white text-amber-700 hover:bg-amber-50 focus-visible:ring-amber-300"
                                >
                                  <X size={15} />
                                </StageActionIconButton>
                              )}

                              {row.workflowStatus !== "PENDING_REDO_REVIEW" && row.approvalType !== "PROJECT_CLIENT_APPROVAL" &&
                                (row.approvalType !== "STAGE_COMPLETION" || canRedoStage(row)) && (
                                activeTab === "stages" ? <StageActionIconButton
                                  onClick={() =>
                                    setActionItem({
                                      item: row,
                                      action: activeTab === "stages" ? "REDO" : "REJECT",
                                    })
                                  }
                                  label="Redo"
                                  className="border-rose-300 bg-white text-rose-700 hover:bg-rose-50 focus-visible:ring-rose-300"
                                >
                                  <Undo2 size={15} />
                                </StageActionIconButton> : <button type="button" onClick={() => setActionItem({ item: row, action: "REJECT" })} title="Reject Request" className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 transition-colors"><X size={12} /><span>Reject</span></button>
                              )}
                            </>
                          )}
                          {isPending && row.approvalType === "STAGE_COMPLETION" && row.submittedById === user?.id && (
                            <>
                              <Link
                                to={`/projects/${row.projectId}?stageId=${row.projectStageId || ""}&requestId=${row.id.replace("stage-", "")}`}
                                className="inline-flex h-7 items-center justify-center gap-1 rounded-lg border border-blue-200 bg-white px-2 text-[10px] font-medium text-blue-700 hover:bg-blue-50 transition-colors"
                              >
                                Edit Request
                              </Link>
                              <button
                                type="button"
                                onClick={() => void cancelOwnStageRequest(row)}
                                className="inline-flex h-7 items-center justify-center gap-1 rounded-lg border border-rose-200 bg-white px-2 text-[10px] font-medium text-rose-700 hover:bg-rose-50 transition-colors"
                              >
                                <X size={12} />
                                <span>Cancel Request</span>
                              </button>
                            </>
                          )}
                          {isPending && row.approvalType === "APPROVAL_REQUEST" && row.submittedById === user?.id && (
                            <>
                              <button type="button" onClick={() => void editOwnApprovalRequest(row)} className="inline-flex w-full items-center justify-center rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50">Edit Request</button>
                              {isPending && <button type="button" onClick={() => void cancelOwnApprovalRequest(row)} className="inline-flex w-full items-center justify-center rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50">Cancel Request</button>}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Mobile approval records */}
      <div className="space-y-3 lg:hidden">
        {loading && items.length === 0 ? (
          <Card className="border-slate-200 p-8 text-center text-sm text-slate-500 shadow-none">
            <RefreshCw size={22} className="mx-auto mb-2 animate-spin text-slate-400" />
            Loading approval records...
          </Card>
        ) : filteredItems.length === 0 ? (
          <Card className="border-slate-200 p-8 text-center text-sm text-slate-500 shadow-none">
            <CheckCircle2 size={30} className="mx-auto mb-2 text-slate-300" />
            {activeTab === "project" && "No project approval requests found matching your filters."}
            {activeTab === "stages" && "No stage completion or milestone approvals found matching your filters."}
            {activeTab === "payments" && "No payment, reimbursement, or fund approvals found matching your filters."}
          </Card>
        ) : filteredItems.map((row) => {
          const isPending = row.status === "PENDING";
          const stagePendingLabel = row.workflowStatus === "PENDING_REDO_REVIEW"
            ? "Pending Redo Review"
            : row.workflowStatus === "AWAITING_CLIENT_APPROVAL"
              ? "Awaiting Client Approval"
              : "Awaiting Admin Approval";
          const statusLabel = row.status === "PENDING"
            ? activeTab === "stages" && row.approvalType === "STAGE_COMPLETION"
              ? stagePendingLabel
              : row.isWalletTransfer ? "Pending Acceptance" : "Pending Approval"
            : row.status === "APPROVED" ? "Approved"
              : row.status === "CANCELLED" ? "Cancelled"
                : activeTab === "stages" && isRedoRecord(row) ? (row.redoResolved ? "Redo Completed" : "Redo Pending") : "Rejected";
          const statusClass = row.status === "PENDING"
            ? "bg-amber-100 text-amber-800"
            : row.status === "APPROVED" ? "bg-emerald-100 text-emerald-800"
              : row.status === "CANCELLED" ? "bg-slate-100 text-slate-700" : activeTab === "stages" && isRedoRecord(row) ? (row.redoResolved ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800") : "bg-rose-100 text-rose-800";
          return (
            <Card key={row.id} className="border-slate-200 p-3 shadow-none">
              <div className="flex min-w-0 items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-[#345CF4]"><FolderKanban size={18} /></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">{row.projectName}</p>
                  <p className="mt-1 truncate text-xs font-medium text-slate-700">{activeTab === "project" ? formatCurrencyInr(Number(row.agreedValuePaise ?? 0)) : row.stageName || row.approvalTypeLabel}</p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-500">{row.submittedAt ? activeTab === "project" ? row.submittedAt.slice(0, 10) : formatDateTime(row.submittedAt).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase()) : "—"}</p>
                </div>
                <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold ${statusClass}`}>{statusLabel}</span>
              </div>
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                <span className="min-w-0 truncate text-[11px] text-slate-500">{activeTab === "project" ? "Contract value" : row.submittedBy || "Staff"}</span>
                {row.approvalType === "STAGE_COMPLETION" ? (
                  <StageActionIconButton onClick={() => void openStageRequest(row)} label="View details" className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 focus-visible:ring-slate-300"><Eye size={15} /></StageActionIconButton>
                ) : row.approvalType === "PAYMENT_VERIFICATION" ? (
                  <StageActionIconButton onClick={() => { setViewItem(row); setViewDetails(row.paymentDetails || null); }} label="View payment details" className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 focus-visible:ring-slate-300"><Eye size={15} /></StageActionIconButton>
                ) : row.isWalletTransfer ? (
                  <StageActionIconButton onClick={() => { setViewItem(row); setViewDetails(row.paymentDetails || null); }} label="View payment details" className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 focus-visible:ring-slate-300"><Eye size={15} /></StageActionIconButton>
                ) : row.projectId ? (
                  <Link to={`/projects/${row.projectId}`} title="View project details" aria-label={`View project details for ${row.projectName}`} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#345CF4]/25 bg-white text-[#345CF4] hover:bg-[#345CF4]/5"><Eye size={16} /></Link>
                ) : (
                  <Link to="/payments" title="View payments" aria-label="View payments" className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"><span>Details</span><ExternalLink size={12} /></Link>
                )}
              </div>
              {isPending && row.isWalletTransfer && canApproveRow(row) && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => setActionItem({ item: row, action: "APPROVE" })} className="inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2 text-xs font-medium text-white"><Check size={12} />Accept</button>
                  <button type="button" onClick={() => setActionItem({ item: row, action: "REJECT" })} className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-rose-200 bg-white px-2 text-xs font-medium text-rose-700"><X size={12} />Reject</button>
                </div>
              )}
              {isPending && !row.isWalletTransfer && canApproveRow(row) && activeTab !== "stages" && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {row.approvalType === "PROJECT_CLIENT_APPROVAL" && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") ? (
                    <button type="button" onClick={() => setActionItem({ item: row, action: "APPROVE_ON_BEHALF" })} className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 text-xs font-medium text-emerald-700"><UserCheck size={12} />Approve on Behalf</button>
                  ) : row.workflowStatus !== "PENDING_REDO_REVIEW" && row.approvalType !== "PROJECT_CLIENT_APPROVAL" && !row.adminApproved ? (
                    <button type="button" onClick={() => setActionItem({ item: row, action: "APPROVE" })} className="inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-medium text-white"><Check size={12} />Approve</button>
                  ) : null}
                  {row.workflowStatus !== "PENDING_REDO_REVIEW" && row.approvalType !== "PROJECT_CLIENT_APPROVAL" && !(row.approvalType === "STAGE_COMPLETION" && row.adminApproved) && <button type="button" onClick={() => setActionItem({ item: row, action: "REJECT" })} className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 text-xs font-medium text-rose-700"><X size={12} />Reject</button>}
                </div>
              )}
            </Card>
          );
        })}
      </div>

      {viewItem && (
        <Dialog
          open={Boolean(viewItem)}
          onClose={() => {
            setViewItem(null);
            setViewDetails(null);
          }}
          title={viewItem.approvalType === "PAYMENT_VERIFICATION" ? "Payment Approval Details" : "Stage Completion Request"}
          className="w-[min(48rem,calc(100%-2rem))] rounded-[20px] overflow-visible [&>div>div:first-child]:rounded-t-[20px]"
          contentClassName="rounded-b-[20px]"
        >
          {viewItem.approvalType === "PAYMENT_VERIFICATION" ? (
            <div className="space-y-4 pt-2">
              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  ["Sender", viewDetails?.payerRole === "ADMIN" || viewDetails?.payerRole === "SUPER_ADMIN" ? "Company" : (viewDetails?.payerName || "Sender")],
                  ["Recipient", viewDetails?.recipientRole === "ADMIN" || viewDetails?.recipientRole === "SUPER_ADMIN" ? "Company" : (viewDetails?.recipientName || "Recipient")],
                  ["Amount", formatCurrencyInr(Number(viewDetails?.amountPaise || 0))],
                  ["Payment date", viewDetails?.paymentDate || "—"],
                  ["Payment method", String(viewDetails?.paymentMethod || "Transfer").replace("_", " ")],
                  ["Reference", viewDetails?.transactionReference || viewDetails?.paymentReference || "—"],
                    ["Status", viewItem.status === "PENDING" ? "Pending Approval" : viewItem.status],
                  ["Project", viewDetails?.projectName || "Company-level transfer"],
                ].map(([label, value]) => (
                  <div key={String(label)} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                    <span className="block text-slate-500">{label}</span>
                    <span className="mt-0.5 block break-words font-semibold text-slate-900">{value}</span>
                  </div>
                ))}
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <span className="block text-slate-500">Remarks</span>
                <span className="mt-0.5 block whitespace-pre-wrap break-words font-semibold text-slate-900">{viewDetails?.notes || "—"}</span>
              </div>
              <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
                {canApproveRow(viewItem) && viewItem.status === "PENDING" && (
                  <>
                    <Button type="button" variant="secondary" onClick={() => { setViewItem(null); setViewDetails(null); setActionItem({ item: viewItem, action: "REJECT" }); }} className="h-10 min-h-[40px] text-rose-700">Reject</Button>
                    <Button type="button" onClick={() => { setViewItem(null); setViewDetails(null); setActionItem({ item: viewItem, action: "APPROVE" }); }} className="h-10 min-h-[40px] bg-emerald-600 text-white hover:bg-emerald-700">Approve Payment</Button>
                  </>
                )}
                <Button type="button" variant="secondary" onClick={() => { setViewItem(null); setViewDetails(null); }} className="h-10 min-h-[40px]">Close</Button>
              </div>
            </div>
          ) : loadingViewDetails ? (
            <div className="py-10 text-center text-sm text-slate-500">Loading stage summary...</div>
          ) : viewDetails ? (
            <div className="space-y-4 pt-2">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  ["Stage", viewDetails.stageName],
                  ["Department", viewDetails.departmentName || "General"],
                  ["Start Date", viewDetails.summary?.startDate?.slice(0, 10) || "N/A"],
                  ["End Date", viewDetails.summary?.endDate?.slice(0, 10) || "N/A"],
                  ["Working Days", viewDetails.summary?.totalWorkingDays ?? 0],
                  ["Total Tasks", viewDetails.summary?.totalTasks ?? 0],
                  ["Employees Involved", viewDetails.summary?.totalEmployees ?? 0],
                  ["Labourers Involved", viewDetails.summary?.totalLabourers ?? 0],
                ].map(([label, value]) => (
                  <div key={String(label)} className="rounded-lg border border-blue-100 bg-blue-50/40 px-3 py-2.5">
                    <span className="block text-[10px] font-medium uppercase tracking-wide text-slate-500">{label}</span>
                    <span className="mt-0.5 block break-words text-sm font-semibold text-slate-900">{value}</span>
                  </div>
                ))}
              </div>

              <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs sm:grid-cols-4">
                <div><span className="block text-slate-500">Project</span><span className="font-semibold text-slate-900">{viewDetails.projectName}</span></div>
                <div><span className="block text-slate-500">Submitted By</span><span className="font-semibold text-slate-900">{viewDetails.submittedByName}</span></div>
                <div><span className="block text-slate-500">Submission Date</span><span className="font-semibold text-slate-900">{viewDetails.submittedAt?.slice(0, 10) || "N/A"}</span></div>
                <div><span className="block text-slate-500">Status</span><span className="font-semibold text-slate-900">{viewDetails.status === "PENDING_REDO_REVIEW" ? "Pending Redo Review" : String(viewDetails.status).replaceAll("_", " ")}</span></div>
              </div>

              {viewDetails.status === "PENDING_REDO_REVIEW" && (
                <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-3">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-rose-700">Client Redo Request</h4>
                  <div className="mt-2 grid grid-cols-1 gap-x-6 gap-y-3 text-xs sm:grid-cols-2">
                    <div className="min-w-0"><span className="block text-slate-500">Client name</span><span className="block break-words font-semibold text-slate-900">{viewDetails.clientRedoRequest?.clientName || "Client"}</span></div>
                    <div className="min-w-0 sm:text-right"><span className="block text-slate-500">Request Date &amp; Time</span><span className="block break-words font-semibold text-slate-900">{viewDetails.clientRedoRequest?.requestedAt ? formatDateTime(viewDetails.clientRedoRequest.requestedAt).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase()) : "N/A"}</span></div>
                    <div className="min-w-0 sm:col-span-2"><span className="block text-slate-500">Redo reason</span><span className="block whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-semibold text-slate-900">{viewDetails.clientRedoRequest?.reason || viewDetails.returnReason || "Not provided"}</span></div>
                  </div>
                </div>
              )}

              <RedoHistoryAccordion key={viewDetails.id} history={viewDetails.redoHistory ?? []} />

              <div className="rounded-lg border border-slate-200 p-3">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Final Notes</h4>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800">{viewDetails.remarks || "No final notes provided."}</p>
              </div>

              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Final Pictures ({viewDetails.evidence?.length ?? 0})</h4>
                {viewDetails.evidence?.length ? (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {viewDetails.evidence.map((photo: any, index: number) => (
                      <button key={photo.id} type="button" onClick={() => setEvidencePreviewIndex(index)} className="group relative aspect-square overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                        {photo.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(photo.fileName || "") ? <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#345CF4]"><FileText className="h-7 w-7" /><span className="text-[10px] font-semibold">Document</span></div> : <img src={`${API_URL}/api/site/stage-evidence/${photo.id}`} alt={photo.fileName || "Completion evidence"} className="h-full w-full object-cover transition group-hover:scale-105" />}
                        <span className="absolute inset-x-1 bottom-1 rounded bg-black/60 px-1 py-0.5 text-[10px] text-white">View</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-slate-200 py-6 text-center text-xs text-slate-500">No pictures were submitted.</div>
                )}
              </div>

              {viewItem.approvalType === "STAGE_COMPLETION" && viewItem.workflowStatus !== "PENDING_REDO_REVIEW" && canApproveRow(viewItem) && (
                <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
                  {canRedoStage(viewItem) && <Button type="button" variant="secondary" onClick={() => { setViewItem(null); setActionItem({ item: viewItem, action: "REDO" }); }}>Redo</Button>}
                  {canApproveStageNormally(viewItem) && <Button type="button" onClick={() => { setViewItem(null); setActionItem({ item: viewItem, action: "APPROVE" }); }}>{viewItem.stageApprovalRequired === false ? "Approve & Complete Stage" : "Approve & Send to Client"}</Button>}
                  {canOverrideStage(viewItem) && <Button type="button" variant="secondary" onClick={() => { setViewItem(null); setActionItem({ item: viewItem, action: "APPROVE_ON_BEHALF" }); }}>Approve on Behalf of Client</Button>}
                  {viewItem.workflowStatus === "AWAITING_CLIENT_APPROVAL" && <Button type="button" variant="secondary" onClick={() => { setViewItem(null); void withdrawClientStageApproval(viewItem); }}>Cancel Request</Button>}
                </div>
              )}

              {viewItem.workflowStatus === "PENDING_REDO_REVIEW" && canApproveRow(viewItem) && (
                <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                  <Button type="button" onClick={() => { setViewItem(null); setViewDetails(null); setActionItem({ item: viewItem, action: "ACCEPT_REDO" }); }} className="bg-emerald-600 text-white hover:bg-emerald-700">Accept Redo</Button>
                  <Button type="button" variant="secondary" onClick={() => { setViewItem(null); setViewDetails(null); setActionItem({ item: viewItem, action: "REJECT_REDO" }); }} className="border-rose-400 bg-white text-rose-700 hover:bg-rose-50">Reject Redo</Button>
                </div>
              )}
            </div>
          ) : null}
        </Dialog>
      )}

      {/* Confirmation & Decision Modal */}
      {actionItem && (
        <Dialog
          open={Boolean(actionItem)}
          onClose={() => {
            if (!submittingAction) {
              setActionItem(null);
              setActionRemarks("");
              setActionError(null);
            }
          }}
          title={
            actionItem.item.isWalletTransfer
              ? actionItem.action === "APPROVE" ? "Accept Payment" : "Reject Payment"
              :
            actionItem.action === "APPROVE_ON_BEHALF" && actionItem.item.approvalType === "PROJECT_CLIENT_APPROVAL"
              ? "Project Approval"
              : actionItem.action === "ACCEPT_REDO" ? `Accept Redo — ${actionItem.item.approvalTypeLabel}`
              : actionItem.action === "REJECT_REDO" ? `Reject Redo — ${actionItem.item.approvalTypeLabel}`
              : actionItem.action === "APPROVE" || actionItem.action === "APPROVE_ON_BEHALF"
              ? `Confirm Approval — ${actionItem.item.approvalTypeLabel}`
              : `${
                  activeTab === "stages" ? "Request Redo" : "Reject"
                } — ${actionItem.item.approvalTypeLabel}`
          }
          className={`w-[min(36rem,calc(100%-2rem))] ${activeTab === "payments" ? "rounded-[20px] overflow-visible [&>div>div:first-child]:rounded-t-[20px]" : ""}`}
          contentClassName={activeTab === "payments" ? "rounded-b-[20px]" : undefined}
        >
          <div className="space-y-4 pt-2">
            {actionError && <ErrorNotice message={actionError} />}

            {actionItem.action === "APPROVE_ON_BEHALF" && actionItem.item.approvalType === "PROJECT_CLIENT_APPROVAL" ? (
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3.5 space-y-3 text-xs text-slate-700">
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <span className="text-slate-500">Project Name</span>
                    <p className="mt-0.5 font-normal text-slate-900">{actionItem.item.projectName}</p>
                  </div>
                  <div>
                    <span className="text-slate-500">Client Name</span>
                    <p className="mt-0.5 font-normal text-slate-900">{actionItem.item.reviewerName || "Not provided"}</p>
                  </div>
                </div>
                <p className="border-t border-slate-200 pt-3 font-normal text-slate-600">
                  You are approving this project on behalf of the client.
                </p>
              </div>
            ) : <div className="rounded-xl border border-slate-100 bg-slate-50 p-3.5 space-y-1.5 text-xs text-slate-700">
              <div className="flex justify-between">
                <span className="font-semibold text-slate-900">Project:</span>
                <span>
                  {actionItem.item.projectName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-semibold text-slate-900">
                  {activeTab === "payments" ? "Details / Amount:" : "Stage / Item:"}
                </span>
                <span className="text-right max-w-[65%] truncate">
                  {actionItem.item.stageName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-semibold text-slate-900">Submitted By:</span>
                <span>
                  {actionItem.item.submittedBy} on{" "}
                  {actionItem.item.submittedAt?.slice(0, 10)}
                </span>
              </div>
            </div>}

            <div>
              <label
                htmlFor="action-remarks"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                {requiresProjectApprovalReason || requiresStageOverrideReason
                  ? "Approval reason (Required)"
                  : actionItem.action === "ACCEPT_REDO" ? "Acceptance reason (Required)"
                  : actionItem.action === "REJECT_REDO" ? "Rejection reason (Required)"
                  : actionItem.action === "APPROVE" || actionItem.action === "APPROVE_ON_BEHALF"
                  ? "Approval Remarks (Optional)"
                  : activeTab === "stages"
                  ? "Reason for Redo (Required)"
                  : "Reason for Rejection (Required)"}
              </label>
              <textarea
                id="action-remarks"
                rows={3}
                required={requiresProjectApprovalReason || requiresStageOverrideReason || actionItem.action === "ACCEPT_REDO"}
                maxLength={requiresProjectApprovalReason ? 1000 : requiresStageOverrideReason ? 2000 : undefined}
                value={actionRemarks}
                onChange={(e) => setActionRemarks(e.target.value)}
                placeholder={
                  actionItem.action === "APPROVE" || actionItem.action === "APPROVE_ON_BEHALF"
                    ? "Enter any approval notes or feedback..."
                    : activeTab === "stages"
                    ? "Specify the corrections required from the team..."
                    : "Specify the reason for rejecting this request..."
                }
                className="w-full rounded-xl border border-slate-300 p-2.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <Button
                variant="secondary"
                onClick={() => {
                  setActionItem(null);
                  setActionRemarks("");
                  setActionError(null);
                }}
                disabled={submittingAction}
              >
                Cancel
              </Button>
              <button
                type="button"
                onClick={handleExecuteDecision}
                disabled={
                  submittingAction ||
                  (requiresStageOverrideReason && actionRemarks.trim().length < 2) ||
                  ((requiresProjectApprovalReason || actionItem.action === "REJECT" || actionItem.action === "REDO" || actionItem.action === "REJECT_REDO" || actionItem.action === "ACCEPT_REDO") && !actionRemarks.trim())
                }
                className={`inline-flex h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-all duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                  requiresProjectApprovalReason ? "bg-[#0052FF] hover:bg-[#0043D9] text-white"
                    : actionItem.action === "APPROVE" || actionItem.action === "APPROVE_ON_BEHALF" || actionItem.action === "ACCEPT_REDO"
                    ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                    : actionItem.action === "REJECT_REDO"
                      ? "border border-rose-400 bg-white text-rose-700 hover:bg-rose-50"
                      : "bg-rose-600 hover:bg-rose-700 text-white"
                }`}
              >
                {submittingAction
                  ? "Processing..."
                  : actionItem.item.isWalletTransfer
                  ? actionItem.action === "APPROVE" ? "Accept Payment" : "Confirm Rejection"
                  : actionItem.action === "ACCEPT_REDO" ? "Confirm Accept Redo"
                  : actionItem.action === "REJECT_REDO" ? "Confirm Reject Redo"
                  : actionItem.action === "APPROVE" || actionItem.action === "APPROVE_ON_BEHALF"
                  ? actionItem.action === "APPROVE_ON_BEHALF" && actionItem.item.approvalType !== "PROJECT_CLIENT_APPROVAL"
                    ? "Confirm Approval on Behalf"
                    : "Confirm Approval"
                  : activeTab === "stages"
                  ? "Confirm Request Redo"
                  : "Confirm Rejection"}
              </button>
            </div>
          </div>
        </Dialog>
      )}
      <ImagePreviewLightbox
        lightboxState={evidencePreviewIndex === null || !viewDetails?.evidence?.length ? null : {
          urls: viewDetails.evidence.map((photo: any) => `${API_URL}/api/site/stage-evidence/${photo.id}`),
          index: evidencePreviewIndex,
          details: viewDetails.evidence.map((photo: any) => ({ contentType: photo.contentType, fileName: photo.fileName })),
        }}
        onClose={() => setEvidencePreviewIndex(null)}
        onPrev={() => setEvidencePreviewIndex((value) => value === null ? null : Math.max(0, value - 1))}
        onNext={() => setEvidencePreviewIndex((value) => value === null ? null : Math.min((viewDetails?.evidence?.length ?? 1) - 1, value + 1))}
      />
    </div>
  );
}
