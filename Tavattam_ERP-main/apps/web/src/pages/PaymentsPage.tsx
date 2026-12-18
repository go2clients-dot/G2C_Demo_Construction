import {
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  FileText,
  Plus,
  RefreshCw,
  Search,
  Send,
  User,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  canUsePaymentsModule,
  formatCurrencyInr,
  getKolkataTodayIso,
  rupeesToPaise,
  type EmployeeFundRequestItem,
  type SimplePaymentContextResponse,
  type SimplePaymentMethod,
  type SimplePaymentRequestItem,
  type SimplePaymentTransactionItem,
} from "@tavattam/shared";
import { useAuth } from "../auth";
import { Badge, Button, Card, Dialog, Dropdown, EmptyState, ErrorNotice, Input } from "../components/ui";
import { moneyActivityRecords, partitionMoneyActivity, MoneyHistory, MoneyOverview, MoneyRequests, type ActivityData, type HistoryRow, type OverviewData, type ProjectRequest } from "../components/money-management/MoneyManagementViews";
import { FundRequestDialog, type FundRequestAction } from "../components/money-management/FundRequestDialog";
import { ApiClientError, api } from "../lib/api";

function isRoleAdmin(role?: string): boolean {
  return role === "SUPER_ADMIN" || role === "ADMIN" || role === "OWNER";
}

function formatRequestDateTime(value?: string | null) {
  if (!value) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(`${value}T00:00:00`));
  }
  const date = new Date(value.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }).format(date).replace(/\b(am|pm)\b/i, (period) => period.toUpperCase());
}

function formatPaymentDateDisplay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : value;
}

export function PaymentsPage() {
  const { user, plan, clientCapabilities } = useAuth();
  const walletEnabled = Boolean(plan?.features.includes("money_management"));
  const [searchParams, setSearchParams] = useSearchParams();

  const tabParam = searchParams.get("tab");
  const activeTab = tabParam === "history" ? "history"
    : tabParam === "requests" || searchParams.has("requestId") || !walletEnabled ? "requests" : "overview";
  const setActiveTab = (tab: "overview" | "requests" | "history") => {
    setSearchParams(current => {
      const next = new URLSearchParams(current);
      if (tab === "overview") next.delete("tab");
      else next.set("tab",tab);
      return next;
    });
  };
  const [overview, setOverview] = useState<OverviewData>();
  const [overviewError, setOverviewError] = useState("");

  // Data states
  const [contextData, setContextData] = useState<SimplePaymentContextResponse | null>(null);
  const [requests, setRequests] = useState<SimplePaymentRequestItem[]>([]);
  const [projectRequests, setProjectRequests] = useState<ProjectRequest[]>([]);
  const [fundRequests, setFundRequests] = useState<EmployeeFundRequestItem[]>([]);
  const [requestListError, setRequestListError] = useState("");
  const [fundDecision, setFundDecision] = useState<{request:EmployeeFundRequestItem;action:FundRequestAction}>();

  const [incomingPayments, setIncomingPayments] = useState<SimplePaymentTransactionItem[]>([]);
  const [outgoingPendingPayments, setOutgoingPendingPayments] = useState<SimplePaymentTransactionItem[]>([]);
  const [history, setHistory] = useState<SimplePaymentTransactionItem[]>([]);
  const [historyActivity, setHistoryActivity] = useState<ActivityData>();
  const [historyError, setHistoryError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [notice, setNotice] = useState("");

  // Modals state
  const requestAttempt = useRef<{payload:string;key:string}>();
  const paymentAttempt = useRef<{payload:string;key:string;uncertain?: boolean}>();
  const paymentSubmitting = useRef(false);
  const fundAttempt = useRef<{ payload: string; key: string }>();
  const fundSubmitting = useRef(false);
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showCompanyFundModal, setShowCompanyFundModal] = useState(false);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [rejectingTxId, setRejectingTxId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [requestDetails, setRequestDetails] = useState<SimplePaymentRequestItem | null>(null);
  const [requestDetailsLoading, setRequestDetailsLoading] = useState(false);

  // Request Form state
  const [reqRecipientId, setReqRecipientId] = useState("");
  const [reqRecipientSearch, setReqRecipientSearch] = useState("");
  const [reqRecipientMenuOpen, setReqRecipientMenuOpen] = useState(false);
  const [reqProjectId, setReqProjectId] = useState("");
  const [reqProjectSearch, setReqProjectSearch] = useState("");
  const [reqProjectMenuOpen, setReqProjectMenuOpen] = useState(false);
  const [reqAmount, setReqAmount] = useState("");
  const [reqPurpose, setReqPurpose] = useState("");
  const [reqNotes, setReqNotes] = useState("");
  const [submittingReq, setSubmittingReq] = useState(false);

  // Make Payment Form state (Client -> Company or direct)
  const [payLinkedRequest, setPayLinkedRequest] = useState<SimplePaymentRequestItem | null>(null);
  const [payRecipientId, setPayRecipientId] = useState("");
  const [payRecipientSearch, setPayRecipientSearch] = useState("");
  const [payRecipientMenuOpen, setPayRecipientMenuOpen] = useState(false);
  const [payProjectId, setPayProjectId] = useState("");
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState<SimplePaymentMethod>("UPI");
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [payRef, setPayRef] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [allocationNotes, setAllocationNotes] = useState("");
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [submittingPay, setSubmittingPay] = useState(false);

  // Add Company Fund Form state
  const [fundSource, setFundSource] = useState("");
  const [fundAmount, setFundAmount] = useState("");
  const [fundError, setFundError] = useState("");
  const [submittingFund, setSubmittingFund] = useState(false);

  // Coalesce refreshes while allowing one follow-up read after an in-flight request.
  const dataRefresh = useRef({ pending: false, queued: false });
  const loadData = async () => {
    if (dataRefresh.current.pending) {
      dataRefresh.current.queued = true;
      return;
    }
    dataRefresh.current.pending = true;
    try {
      setLoading(true);
      setError("");

      const [ctx, reqs, hist] = await Promise.all([
        api<SimplePaymentContextResponse>("/payments/context"),
        api<{ items: SimplePaymentRequestItem[]; incomingPayments?: SimplePaymentTransactionItem[]; outgoingPendingPayments?: SimplePaymentTransactionItem[] }>("/payments/requests"),
        api<{ items: SimplePaymentTransactionItem[] }>("/payments/history?scope=money-management"),
      ]);

      setContextData(ctx);
      setRequests(reqs.items ?? []);
      setIncomingPayments(
        reqs.incomingPayments ?? hist.items.filter((item) =>
          item.recipientUserId === user?.id &&
          (item.paymentType === "INTERNAL_TRANSFER" || item.paymentType === "MONEY_PAID") &&
          item.status === "AWAITING_VERIFICATION"
        )
      );
      setOutgoingPendingPayments(reqs.outgoingPendingPayments ?? []);
      setHistory(hist.items ?? []);

      const onlyProject = ctx.projects.length === 1 ? ctx.projects[0] : undefined;
      if (onlyProject) setPayProjectId(current => current || onlyProject.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load payment data");
    } finally {
      dataRefresh.current.pending = false;
      setLoading(false);
      if (dataRefresh.current.queued) {
        dataRefresh.current.queued = false;
        void loadData();
      }
    }
  };

  useEffect(() => {
    void loadData();
    const refresh = () => { void loadData(); };
    window.addEventListener("tavattam:payment-notification", refresh);
    return () => window.removeEventListener("tavattam:payment-notification", refresh);
  }, [user?.id]);

  useEffect(() => {
    if (!walletEnabled || !user || user.role === "CLIENT" || (activeTab !== "overview" && activeTab !== "history")) return;
    let controller: AbortController | undefined;
    const loadOverview = () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      setOverviewError("");
      void api<OverviewData>(activeTab === "overview" ? "/payments/wallet-overview?includeClients=1" : "/payments/wallet-overview", {signal: request.signal}).then(data => {
        if (!request.signal.aborted) setOverview(data);
      }).catch(error => {
        if (!request.signal.aborted) setOverviewError(error instanceof Error ? error.message : "Unable to load wallet balances.");
      });
    };
    loadOverview();
    window.addEventListener("tavattam:balance-updated", loadOverview);
    return () => {
      controller?.abort();
      window.removeEventListener("tavattam:balance-updated", loadOverview);
    };
  }, [activeTab, user?.id, user?.role, walletEnabled]);

  useEffect(() => {
    if (!user || activeTab !== "requests" || loading) return;
    const controller = new AbortController();
    setRequestListError("");
    const updateRequests = async <T,>(path: string, update: (items:T[]) => void) => {
      try {
        const result = await api<{items:T[]}>(path,{signal:controller.signal});
        if (!controller.signal.aborted) update(result.items);
      } catch (exception) {
        if (controller.signal.aborted) return;
        if (exception instanceof ApiClientError && exception.status===403) update([]);
        else setRequestListError(exception instanceof Error ? exception.message : "Unable to load requests.");
      }
    };
    void updateRequests("/payments/project-requests", setProjectRequests);
    if (user.role !== "CLIENT") void updateRequests("/employee-money-management/requests", setFundRequests);
    return () => controller.abort();
  }, [activeTab, loading, requests, user?.id, user?.role]);

  useEffect(() => {
    if (!user || (activeTab !== "history" && activeTab !== "requests") || loading) return;
    const controller = new AbortController();
    setHistoryError("");
    void api<ActivityData>(walletEnabled ? "/payments/money-activity" : "/payments/money-activity?scope=receipts", {signal:controller.signal}).then(result => {
      if (!controller.signal.aborted) setHistoryActivity(result);
    }).catch(exception => {
      if (!controller.signal.aborted) setHistoryError(exception instanceof Error ? exception.message : "Unable to load financial transactions.");
    });
    return () => controller.abort();
  }, [activeTab, history, loading, user?.id, walletEnabled]);

  const isAdmin = isRoleAdmin(user?.role);
  const clientPaymentRequestMode = isAdmin && !walletEnabled;
  const ownsCompanyWallet = user?.role === "OWNER";
  const isAllocating = ownsCompanyWallet && !payLinkedRequest;
  const adminUserId = user?.role === "ADMIN" ? user.id : undefined;
  const transferRecipients = new Set(ownsCompanyWallet || adminUserId
    ? contextData?.eligibleRecipientsForPayment.filter(recipient => recipient.role !== "SUPER_ADMIN").map(recipient => recipient.userId) : []);


  const openRequestDetails = async (requestId: string) => {
    if (!isAdmin) return;
    setRequestDetailsLoading(true);
    setError("");
    try {
      const result = await api<{ request: SimplePaymentRequestItem }>(`/payments/requests/${requestId}`);
      setRequestDetails(result.request);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load request details");
    } finally {
      setRequestDetailsLoading(false);
    }
  };
  const isClient = user?.role === "CLIENT";
  const canRequestPayment = !isClient && user != null && (user.role !== "SUPER_ADMIN" || !walletEnabled);
  const clientProjects = clientCapabilities?.projects;
  const clientCanPay = (projectId: string | null | undefined) => Boolean(projectId && clientProjects?.[projectId]?.make_payments_submit_proof);
  const availablePaymentProjects = (contextData?.projects ?? []).filter((project) => !isClient || clientCanPay(project.id));
  const canMakePayment = isClient
    ? Object.values(clientProjects ?? {}).some((permissions) => permissions.make_payments_submit_proof)
    : walletEnabled && user?.role !== "SUPER_ADMIN" && canUsePaymentsModule(user);
  const canAddCompanyFund = walletEnabled && (user?.role === "OWNER" || user?.role === "ADMIN") && canUsePaymentsModule(user);
  const canSeeRequests = !isClient || Object.values(clientProjects ?? {}).some((permissions) => permissions.view_payment_requests);
  const canSeeHistory = !isClient || Object.values(clientProjects ?? {}).some((permissions) => permissions.payment_history);

  const selectedProject = useMemo(() => {
    return contextData?.projects.find((p) => p.id === payProjectId);
  }, [contextData?.projects, payProjectId]);

  const filteredRecipients = useMemo(() => {
    if (!contextData) return [];
    const search = payRecipientSearch.trim().toLowerCase();
    const uniqueRecipients = Array.from(
      new Map((contextData.eligibleRecipientsForPayment || []).filter(recipient => recipient.role !== "SUPER_ADMIN").map((recipient) => [recipient.userId, recipient])).values(),
    );
    return uniqueRecipients.filter((recipient) =>
      !search || recipient.displayName.toLowerCase().includes(search) || recipient.role.toLowerCase().includes(search),
    );
  }, [contextData, payRecipientSearch]);

  const filteredRequestRecipients = useMemo(() => {
    const search = reqRecipientSearch.trim().toLowerCase();
    const uniqueRecipients = Array.from(
      new Map((contextData?.eligibleRecipientsForRequest || []).filter(recipient => recipient.role !== "SUPER_ADMIN").map((recipient) => [recipient.userId, recipient])).values(),
    );
    return uniqueRecipients.filter((recipient) =>
      !search || recipient.displayName.toLowerCase().includes(search) || recipient.role.toLowerCase().includes(search),
    );
  }, [contextData, reqRecipientSearch]);

  const selectedRequestRecipient = useMemo(
    () => contextData?.eligibleRecipientsForRequest.find((recipient) => recipient.userId === reqRecipientId),
    [contextData?.eligibleRecipientsForRequest, reqRecipientId],
  );
  const requestNeedsProject = clientPaymentRequestMode || selectedRequestRecipient?.role === "CLIENT";
  const filteredRequestProjects = useMemo(() => {
    if (!contextData || !requestNeedsProject) return [];
    const search = reqProjectSearch.trim().toLowerCase();
    const uniqueProjects = new Map(
      contextData.projectClients
        .filter((projectClient) => clientPaymentRequestMode || projectClient.userId === reqRecipientId)
        .map((projectClient) => [projectClient.projectId, projectClient]),
    );
    return Array.from(uniqueProjects.values()).filter((project) => {
      const name = project.projectName || "";
      const code = project.projectCode || "";
      return !search || name.toLowerCase().includes(search) || code.toLowerCase().includes(search);
    });
  }, [clientPaymentRequestMode, contextData, reqProjectSearch, reqRecipientId, requestNeedsProject]);

  useEffect(() => {
    if (!clientPaymentRequestMode) {
      setReqProjectId("");
      setReqProjectSearch("");
      setReqProjectMenuOpen(false);
    }
  }, [clientPaymentRequestMode, reqRecipientId]);

  const parsedFundAmountPaise = (() => {
    const trimmed = fundAmount.trim();
    if (!trimmed) return 0;
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric) || numeric <= 0) return 0;
    return rupeesToPaise(trimmed);
  })();
  const isCompanyFundValid = fundSource.trim().length > 0 && parsedFundAmountPaise > 0;

  const handleOpenAddCompanyFund = () => {
    fundAttempt.current = undefined;
    setFundSource("");
    setFundAmount("");
    setFundError("");
    setShowCompanyFundModal(true);
  };

  const handleSubmitCompanyFund = async (event: FormEvent) => {
    event.preventDefault();
    if (fundSubmitting.current || submittingFund) return;
    const trimmedSource = fundSource.trim();
    if (!trimmedSource) {
      setFundError("Enter a source.");
      return;
    }
    if (parsedFundAmountPaise <= 0) {
      setFundError("Enter a valid positive amount.");
      return;
    }
    const payloadSignature = JSON.stringify([trimmedSource, parsedFundAmountPaise]);
    if (fundAttempt.current?.payload !== payloadSignature) {
      fundAttempt.current = { payload: payloadSignature, key: crypto.randomUUID() };
    }
    fundSubmitting.current = true;
    setSubmittingFund(true);
    setFundError("");
    try {
      await api("/payments/company-fund", {
        method: "POST",
        body: JSON.stringify({
          source: trimmedSource,
          amountPaise: parsedFundAmountPaise,
          idempotencyKey: fundAttempt.current.key,
        }),
      });
      fundAttempt.current = undefined;
      setShowCompanyFundModal(false);
      setFundSource("");
      setFundAmount("");
      setNotice("Company fund added successfully.");
      void loadData();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    } catch (err) {
      setFundError(err instanceof Error ? err.message : "Failed to add company fund.");
    } finally {
      fundSubmitting.current = false;
      setSubmittingFund(false);
    }
  };

  // Handle open Make Payment modal (Client -> Company or direct)
  const handleOpenMakePayment = (linkedReq?: SimplePaymentRequestItem, employeeUserId = "") => {
    if (paymentAttempt.current?.uncertain) {
      setShowPaymentModal(true);
      return;
    }
    setAllocationNotes("");
    paymentAttempt.current = undefined;
    setError("");
    setPaymentError("");
    setNotice("");
    setPayRecipientSearch("");
    setPayRecipientMenuOpen(false);
    if (linkedReq) {
      setPayLinkedRequest(linkedReq);
      setPayRecipientId(linkedReq.requesterUserId);
      setPayProjectId(linkedReq.projectId || "");
      const defaultPaise =
        linkedReq.availableToPayPaise !== undefined
          ? linkedReq.availableToPayPaise
          : linkedReq.pendingBalancePaise !== undefined
            ? linkedReq.pendingBalancePaise
            : Math.max(0, linkedReq.amountPaise - (linkedReq.paidAmountPaise ?? 0));
      setPayAmount((defaultPaise / 100).toFixed(2));
      setPayNotes(`Payment for: ${linkedReq.purpose}`);
    } else {
      setPayLinkedRequest(null);
      setPayAmount("");
      setPayNotes("");
      setPayRecipientId(employeeUserId);
      if (availablePaymentProjects.length === 1) setPayProjectId(availablePaymentProjects[0]!.id);
      else if (isClient && !clientCanPay(payProjectId)) setPayProjectId("");
    }
    setPayMethod("UPI");
    setPayDate(isAdmin && !linkedReq ? getKolkataTodayIso() : new Date().toISOString().slice(0, 10));
    setPayRef("");
    setProofFile(null);
    setShowPaymentModal(true);
  };

  const handleOpenRequestPayment = () => {
    requestAttempt.current = undefined;
    setError("");
    setNotice("");
    setReqRecipientId("");
    setReqRecipientSearch("");
    setReqRecipientMenuOpen(false);
    setReqProjectId("");
    setReqProjectSearch("");
    setReqProjectMenuOpen(false);
    setReqAmount("");
    setReqPurpose("");
    setReqNotes("");
    setShowRequestModal(true);
  };

  useEffect(() => {
    const requestId = searchParams.get("requestId");
    if (!requestId || loading || showPaymentModal) return;
    const request = requests.find((item) => item.id === requestId);
    if (!request) return;
    handleOpenMakePayment(request);
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("requestId");
      if (!next.has("tab")) next.set("tab", "requests");
      return next;
    }, { replace: true });
  }, [loading, requests, searchParams, setSearchParams, showPaymentModal]);

  // Submit Request Payment
  const handleCreateRequest = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setNotice("");

    let amountPaise = 0;
    try {
      amountPaise = rupeesToPaise(reqAmount);
    } catch {
      setError("Please enter a valid amount in INR");
      return;
    }

    if (amountPaise <= 0) {
      setError("Amount must be greater than zero");
      return;
    }

    if (!reqRecipientId && !clientPaymentRequestMode) {
      setError("Please select a recipient");
      return;
    }
    if (requestNeedsProject && !reqProjectId) {
      setError("Please select a project for client payment requests");
      return;
    }
    if (!reqPurpose.trim()) {
      setError("Purpose is required");
      return;
    }

    try {
      setSubmittingReq(true);
      const payload = {
          recipientUserId: reqRecipientId,
          projectId: requestNeedsProject ? reqProjectId : null,
          amountPaise,
          purpose: reqPurpose.trim(),
          notes: reqNotes.trim(),
      };
      const fingerprint = JSON.stringify(payload);
      if (requestAttempt.current?.payload !== fingerprint) {
        requestAttempt.current = {payload:fingerprint,key:crypto.randomUUID()};
      }
      await api("/payments/requests",{
        method:"POST",body:JSON.stringify({...payload,idempotencyKey:requestAttempt.current.key}),
      });
      setShowRequestModal(false);
      setReqAmount("");
      setReqPurpose("");
      setReqNotes("");
      setReqProjectId("");
      window.dispatchEvent(new Event("action-required-updated"));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create payment request");
    } finally {
      setSubmittingReq(false);
    }
  };

  // Submit Make Payment
  const handleRecordPayment = async (e: FormEvent) => {
    e.preventDefault();
    if (paymentSubmitting.current) return;
    setPaymentError("");
    setNotice("");

    let amountPaise = 0;
    try {
      amountPaise = rupeesToPaise(payAmount);
    } catch {
      setPaymentError("Please enter a valid amount in INR");
      return;
    }

    if (amountPaise <= 0) {
      setPaymentError("Amount must be greater than zero");
      return;
    }

    let reconciliationReason: string | undefined;
    if (payLinkedRequest) {
      const maxAllowedPaise =
        payLinkedRequest.availableToPayPaise !== undefined
          ? payLinkedRequest.availableToPayPaise
          : payLinkedRequest.pendingBalancePaise !== undefined
            ? payLinkedRequest.pendingBalancePaise
            : Math.max(0, payLinkedRequest.amountPaise - (payLinkedRequest.paidAmountPaise ?? 0));
      if (amountPaise > maxAllowedPaise) {
        if (!isClient) {
          setPaymentError(`Payment amount cannot exceed the available balance of ${formatCurrencyInr(maxAllowedPaise)}`);
          return;
        }
        reconciliationReason = window.prompt("This receipt exceeds the request balance. Enter a reason to submit it as an unallocated collection.")?.trim();
        if (!reconciliationReason) return;
      }
    }

    if (!payRecipientId) {
      setPaymentError("Please select a recipient");
      return;
    }

    if (isClient && !clientCanPay(payLinkedRequest?.projectId || payProjectId)) {
      setPaymentError("Please select a project that allows payment submissions");
      return;
    }

    if (isAdmin && !payLinkedRequest && !payNotes.trim()) {
      setPaymentError("Payment purpose is required");
      return;
    }

    try {
      paymentSubmitting.current = true;
      setSubmittingPay(true);

      const effectiveDate = payDate || new Date().toISOString().slice(0, 10);
      const effectiveNotes = isAllocating
        ? [payNotes.trim(), allocationNotes.trim()].filter(Boolean).join("\n")
        : payNotes.trim() || (payLinkedRequest ? `Payment against request ${payLinkedRequest.requestNumber}` : "");
      const payload = {
        paymentRequestId: payLinkedRequest ? payLinkedRequest.id : undefined,
        reconciliationReason,
        recipientUserId: payRecipientId,
        projectId: (payLinkedRequest ? payLinkedRequest.projectId : (isClient ? payProjectId : undefined)) || undefined,
        amountPaise,
        paymentMethod: payMethod,
        paymentDate: effectiveDate,
        transactionReference: payRef.trim(),
        notes: effectiveNotes,
      };
      const fingerprint = JSON.stringify(payload);
      if (paymentAttempt.current?.uncertain && paymentAttempt.current.payload !== fingerprint) {
        setPaymentError("Restore the previous payment details and retry to check that transfer before sending a different one.");
        return;
      }
      if (paymentAttempt.current?.payload !== fingerprint) {
        paymentAttempt.current = {payload:fingerprint,key:crypto.randomUUID()};
      }
      const result = await api<{ transaction?: SimplePaymentTransactionItem; isDuplicate?: boolean }>("/payments/transactions",{
        method:"POST",body:JSON.stringify({...payload,idempotencyKey:paymentAttempt.current.key}),
      });

      paymentAttempt.current = undefined;
      setNotice(
        result.isDuplicate
          ? "This payment was already recorded."
          : ownsCompanyWallet
          ? "Funds reserved in the Company Wallet pending employee acceptance."
          : !isClient
          ? "Payment sent for recipient acceptance. Your vault funds are reserved until they respond."
          : "Payment submitted successfully! It is recorded as 'Awaiting Verification' until confirmed by the recipient."
      );
      setShowPaymentModal(false);
      setPaymentError("");
      setPayLinkedRequest(null);
      setPayAmount("");
      setPayRef("");
      setPayNotes("");
      setProofFile(null);
      setActiveTab(result.transaction?.status === "PAID" || result.transaction?.status === "REJECTED" || result.transaction?.status === "CANCELLED" ? "history" : "requests");
      window.dispatchEvent(new CustomEvent("tavattam:balance-updated"));
      window.dispatchEvent(new Event("action-required-updated"));
      await loadData();
    } catch (err) {
      if (paymentAttempt.current && (!(err instanceof ApiClientError) || err.status >= 500)) {
        paymentAttempt.current.uncertain = true;
        setPaymentError("The payment status could not be confirmed. Retry this same submission to check its status.");
      } else {
        if (paymentAttempt.current) paymentAttempt.current.uncertain = false;
        setPaymentError(err instanceof Error ? err.message : "Failed to record payment");
      }
    } finally {
      paymentSubmitting.current = false;
      setSubmittingPay(false);
    }
  };

  // Verify Payment (updates project balance and posts to financial system)
  const handleVerifyPayment = async (tx: SimplePaymentTransactionItem) => {
    const isTransfer = tx.paymentType === "INTERNAL_TRANSFER" || (tx.paymentType === "MONEY_PAID" && isRoleAdmin(tx.payerRole));
    const isReceived = tx.paymentType === "MONEY_RECEIVED" || tx.payerRole === "CLIENT";
    const promptMsg = isTransfer
      ? `Accept the incoming payment of ${formatCurrencyInr(tx.amountPaise)} from ${tx.payerName}? This will credit your ${ownsCompanyWallet ? "Company Wallet" : "Employee Wallet"}.`
      : isReceived
      ? `Verify client payment of ${formatCurrencyInr(tx.amountPaise)} from ${tx.payerName}? This will record the collection for the project.`
      : `Confirm receipt of ${formatCurrencyInr(tx.amountPaise)} from ${tx.payerName}? This will finalize deduction from company funds.`;

    if (!window.confirm(promptMsg)) {
      return;
    }

    try {
      setError("");
      const path = `/payments/transactions/${tx.id}/verify`;
      async function verify(reconcileExcess = false,reason?: string) {
        return api(path,{method:"POST",body:JSON.stringify({
          idempotencyKey:crypto.randomUUID(),reconcileExcess,reason,
        })});
      }
      try {
        await verify();
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.code !== "RECEIPT_RECONCILIATION_REQUIRED") throw error;
        const reason = window.prompt("This receipt exceeds the request balance. Enter a reason to record it as an unallocated collection.");
        if (!reason?.trim()) throw error;
        await verify(true,reason.trim());
      }
      setNotice(isTransfer ? `Payment accepted and ${ownsCompanyWallet ? "Company Wallet" : "Employee Wallet"} credited.` : "Payment verified successfully.");
      await loadData();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
      window.dispatchEvent(new Event("action-required-updated"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to verify payment");
    }
  };

  // Reject Payment Dialog
  const handleOpenReject = (txId: string) => {
    setRejectingTxId(txId);
    setRejectionReason("");
    setShowRejectModal(true);
  };

  const handleConfirmReject = async (e: FormEvent) => {
    e.preventDefault();
    if (!rejectingTxId) return;

    if (!rejectionReason.trim()) {
      setError("Please provide a reason for rejecting the payment claim");
      return;
    }

    try {
      setError("");
      await api(`/payments/transactions/${rejectingTxId}/reject`, {
        method: "POST",
        body: JSON.stringify({ rejectionReason: rejectionReason.trim() }),
      });
      const rejectedTransfer = [...history, ...incomingPayments].some((item) => item.id === rejectingTxId && (item.paymentType === "INTERNAL_TRANSFER" || (item.paymentType === "MONEY_PAID" && isRoleAdmin(item.payerRole))));
      setNotice(rejectedTransfer ? "Payment rejected. The sender’s reserved funds were released." : "Payment claim has been rejected. No balances were altered.");
      setShowRejectModal(false);
      setRejectingTxId(null);
      await loadData();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
      window.dispatchEvent(new Event("action-required-updated"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reject payment");
    }
  };

  // Cancel Request
  const handleCancelRequest = async (requestId: string) => {
    if (!window.confirm("Are you sure you want to cancel this payment request?")) return;

    try {
      setError("");
      await api(`/payments/requests/${requestId}/cancel`, { method: "POST" });
      setNotice("Payment request cancelled.");
      window.dispatchEvent(new Event("action-required-updated"));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel payment request");
    }
  };

  async function cancelPendingTransfer(id: string) {
    if (!window.confirm("Cancel this transfer and release the reserved funds?")) return;
    try {
      await api(`/payments/transactions/${id}/cancel`,{method:"POST"});
      setNotice("Transfer cancelled. Reserved funds were released.");
      await loadData();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
      window.dispatchEvent(new Event("action-required-updated"));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not cancel the transfer.");
    }
  }

  const transactions = Array.from(new Map(
    [...incomingPayments, ...outgoingPendingPayments, ...history].map(payment => [payment.id, payment]),
  ).values());
  const { pending: pendingPayments, history: finalizedPayments } = partitionMoneyActivity(moneyActivityRecords(
    historyActivity ?? { receipts: [], transfers: [], fundings: [] }, transactions, user?.id ?? "", isAdmin,
  ));

  async function cancelProjectRequest(request: ProjectRequest) {
    if (!window.confirm("Cancel this payment request?")) return;
    try {
      await api(`/projects/${request.projectId}/payment-requests/${request.id}/cancel`, {
        method:"POST",body:JSON.stringify({idempotencyKey:crypto.randomUUID(),reason:"Cancelled by authorized user"}),
      });
      setNotice("Payment request cancelled.");
      window.dispatchEvent(new Event("action-required-updated"));
      await loadData();
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : "Unable to cancel the payment request.");
    }
  }

  function requestActions(source: "simple" | "formal" | "project", id: string) {
    if (source === "formal") {
      const request = fundRequests.find(row => row.id===id);
      if (!request) return null;
      const pending = request.status==="PENDING";
      const approved = request.status==="APPROVED";
      const canCancel = (pending && (isAdmin || request.requesterEmployeeId===user?.employeeId)) || (approved && isAdmin);
      return <div className="flex justify-end gap-1">
        {pending && isAdmin && <>
          <Button variant="ghost" className="h-8 px-2 text-xs" onClick={()=>setFundDecision({request,action:"reject"})}>Reject</Button>
          <Button className="h-8 px-2 text-xs" onClick={()=>setFundDecision({request,action:"approve"})}>Approve</Button>
        </>}
        {approved && isAdmin && <Button className="h-8 px-2 text-xs" onClick={()=>setFundDecision({request,action:"disburse"})}>Disburse</Button>}
        {canCancel && <Button variant="ghost" className="h-8 px-2 text-xs text-rose-700"
          onClick={()=>setFundDecision({request,action:"cancel"})}>Cancel</Button>}
      </div>;
    }
    if (source === "project") {
      const request = projectRequests.find(row => row.id===id);
      if (!request) return null;
      const canCancel = (isAdmin || request.requesterId===user?.id)
        && (request.status==="PENDING" || request.status==="PARTIALLY_FULFILLED");
      return <div className="flex justify-end gap-1">
        <Link to={`/projects/${request.projectId}?tab=payments`} title="Open project payment requests"
          aria-label="Open project payment requests" className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-blue-50 hover:text-[#345CF4]">
          <Eye size={16}/>
        </Link>
        {canCancel && <Button variant="ghost" className="h-8 px-2 text-xs text-rose-700"
          onClick={()=>void cancelProjectRequest(request)}>Cancel</Button>}
      </div>;
    }
    const request = requests.find(row => row.id===id);
    if (!request) return null;
    const pending = request.status==="PENDING" || request.status==="PARTIALLY_PAID";
    return <div className="flex justify-end gap-1">
      {isAdmin && <button type="button" title="View request details" aria-label="View request details"
        className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-blue-50 hover:text-[#345CF4]"
        disabled={requestDetailsLoading} onClick={() => void openRequestDetails(id)}><Eye size={16}/></button>}
      {pending && request.recipientUserId===user?.id && (!isClient || clientCanPay(request.projectId)) && <Button className="h-8 px-2 text-xs" onClick={()=>handleOpenMakePayment(request)}>Pay Now</Button>}
      {pending && (isAdmin || request.requesterUserId===user?.id) && <Button variant="ghost" className="h-8 px-2 text-xs text-rose-700"
        onClick={()=>void handleCancelRequest(id)}>Cancel</Button>}
    </div>;
  }

  function pendingPaymentActions(row: HistoryRow) {
    const tx = row.transaction;
    if (tx?.status === "AWAITING_VERIFICATION") {
      const sender = tx.payerUserId === user?.id;
      const recipient = tx.recipientUserId === user?.id;
      const isCollection = tx.paymentType === "MONEY_RECEIVED" || tx.payerRole === "CLIENT";
      const canDecide = !sender && (isCollection ? isAdmin : walletEnabled && recipient);
      return <>
        {walletEnabled && sender && tx.paymentType === "INTERNAL_TRANSFER" &&
          <Button variant="secondary" className="h-8 px-2 text-xs" onClick={() => void cancelPendingTransfer(tx.id)}>Cancel Transfer</Button>}
        {canDecide && <>
          <Button variant="ghost" className="h-8 px-2 text-xs text-rose-700" onClick={() => handleOpenReject(tx.id)}>Reject</Button>
          <Button className="h-8 px-2 text-xs" onClick={() => void handleVerifyPayment(tx)}>{isCollection ? "Verify" : "Accept Payment"}</Button>
        </>}
      </>;
    }
    if (row.receipt?.status === "PENDING_CONFIRMATION" && row.projectId &&
        ((row.receipt.receivingHolder === "COMPANY" && (isAdmin || user?.role === "ACCOUNTS")) ||
         (row.receipt.receivingHolder === "CIVIL_ENGINEER" && user?.role === "CIVIL_ENGINEER" && row.receipt.recipientId === user.id))) {
      return <Link className="rounded-lg px-2 py-1.5 text-xs font-semibold text-[#345CF4] hover:bg-blue-50"
        to={`/projects/${encodeURIComponent(row.projectId)}?tab=payments&paymentId=${encodeURIComponent(row.receipt.id)}`}>Open project payment</Link>;
    }
    if (walletEnabled && row.transfer?.status === "PENDING_RECEIPT") {
      const companyRecipient = row.transfer.targetType === "COMPANY";
      if (row.projectId && (row.transfer.recipientId === user?.id || (companyRecipient && isAdmin))) {
        return <Link className="rounded-lg px-2 py-1.5 text-xs font-semibold text-[#345CF4] hover:bg-blue-50"
          to={`/projects/${encodeURIComponent(row.projectId)}?tab=Accounts+%26+Transfers`}>Open project transfer</Link>;
      }
      if (!row.projectId && companyRecipient && ownsCompanyWallet) {
        return <Link className="rounded-lg px-2 py-1.5 text-xs font-semibold text-[#345CF4] hover:bg-blue-50"
          to="/employee-money-management?tab=returns">Review fund return</Link>;
      }
    }
    return null;
  }

  return (
    <div className="space-y-6">
      {/* Top Header Section */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">{walletEnabled ? "Money Management" : "Client Payments"}</h1>
        </div>

        {/* Primary Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {canRequestPayment && (
            <Button
              variant="secondary"
              onClick={() => {
                handleOpenRequestPayment();
              }}
              className="gap-1.5"
            >
              <Send size={16} />
              <span>Request Payment</span>
            </Button>
          )}

          {canAddCompanyFund && (
            <Button
              variant="secondary"
              onClick={handleOpenAddCompanyFund}
              className="gap-1.5"
            >
              <Wallet size={16} />
              <span>Add Company Fund</span>
            </Button>
          )}

          {canMakePayment && (
            <Button
              variant="primary"
              onClick={() => handleOpenMakePayment()}
              className="gap-1.5"
            >
              <Plus size={16} />
              <span>{ownsCompanyWallet || isClient ? "Make Payment" : "Send Money"}</span>
            </Button>
          )}

          <Button
            variant="ghost"
            onClick={() => {
              void loadData();
              if (activeTab === "overview") window.dispatchEvent(new Event("tavattam:balance-updated"));
            }}
            className="p-2 text-[#64748B]"
            title="Refresh"
            aria-label="Refresh payment records"
          >
            <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
          </Button>
        </div>
      </div>

      {/* Notices & Errors */}
      {error && <ErrorNotice message={error} />}

      {notice && (
        <div className="flex items-center justify-between rounded-lg border border-[#16A34A]/30 bg-[#16A34A]/10 p-3 text-sm text-[#16A34A]">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} />
            <span>{notice}</span>
          </div>
          <button
            onClick={() => setNotice("")}
            className="text-[#16A34A] hover:opacity-75"
            aria-label="Dismiss notice"
          >
            <X size={16} />
          </button>
        </div>
      )}

      <nav className="flex flex-wrap gap-2" aria-label="Money Management views">
        {([["overview", "Overview"], ["requests", "Requests"], ["history", "History"]] as const).filter(([value]) => value === "overview" ? walletEnabled : value === "requests" ? canSeeRequests : canSeeHistory).map(([value, label]) => (
          <button key={value} type="button" onClick={() => setActiveTab(value)}
            aria-current={activeTab === value ? "page" : undefined}
            className={`h-9 rounded-[11px] border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${activeTab === value
              ? "border-[var(--royal)] bg-[var(--royal)] text-white"
              : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
            {label}
          </button>
        ))}
      </nav>

      {activeTab === "overview" && (
        overviewError ? <ErrorNotice message={overviewError} /> :
        overview ? (
          <MoneyOverview data={overview} adminUserId={adminUserId} transferRecipients={transferRecipients}
            onTransfer={employeeUserId => handleOpenMakePayment(undefined, employeeUserId)} />
        ) :
        isClient ? <EmptyState title="No wallet balances available" /> :
        <p role="status" className="text-sm text-slate-500">Loading financial records…</p>
      )}

      {activeTab === "requests" && canSeeRequests && <>
        {requestListError && <ErrorNotice message={requestListError}/>}
        {historyError && <ErrorNotice message={historyError}/>}
        <MoneyRequests simple={requests} formal={walletEnabled ? fundRequests : []} project={projectRequests}
          renderActions={requestActions} pendingPayments={pendingPayments} renderPaymentActions={pendingPaymentActions}/>
      </>}
      {fundDecision && <FundRequestDialog request={fundDecision.request} action={fundDecision.action}
        onClose={()=>setFundDecision(undefined)} onSaved={()=>{
          setFundDecision(undefined);
          setNotice("Fund request updated.");
          void loadData();
          window.dispatchEvent(new Event("tavattam:balance-updated"));
          window.dispatchEvent(new Event("action-required-updated"));
        }}/>}

      {activeTab === "history" && canSeeHistory && (
        historyError ? <ErrorNotice message={historyError} /> :
        historyActivity ? <MoneyHistory records={finalizedPayments} userId={user?.id || ""}
          admin={isAdmin} client={isClient} accessibleWallets={overview?.wallets.map(wallet=>wallet.id) ?? []} /> :
        <p role="status" className="text-sm text-slate-500">Loading transaction history…</p>
      )}

      {/* MODAL 1: Request Payment Modal */}
      <Dialog
        open={showRequestModal}
        onClose={() => {
          if (!submittingReq) {
            setShowRequestModal(false);
            setReqRecipientMenuOpen(false);
            setReqProjectMenuOpen(false);
          }
        }}
        title="Request Payment"
        className="w-[min(38rem,calc(100%-2rem))] rounded-[20px] overflow-visible [&>div>div:first-child]:rounded-t-[20px]"
        contentClassName="rounded-b-[20px] p-4 sm:p-5"
      >
        <form onSubmit={handleCreateRequest} className="space-y-3.5">
          {!clientPaymentRequestMode && <div>
            <label className="mb-1 block text-xs font-semibold text-[#0F172A]">
              Request From <span className="text-[#DC2626]">*</span>
            </label>
            <div className="relative">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={reqRecipientMenuOpen}
                onClick={() => setReqRecipientMenuOpen((open) => !open)}
                className="flex h-10 w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3 text-left text-sm text-slate-900 outline-none transition hover:border-slate-300 focus:border-[#345CF4] focus:ring-2 focus:ring-[#345CF4]/15"
              >
                <span className={reqRecipientId ? "text-slate-900" : "text-slate-400"}>
                  {contextData?.eligibleRecipientsForRequest.find((rec) => rec.userId === reqRecipientId)?.displayName || "Select recipient"}
                </span>
                <ChevronDown size={16} className="shrink-0 text-slate-400" />
              </button>
              {reqRecipientMenuOpen && (
                <div className="absolute z-30 mt-1 w-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                  <div className="mx-2 my-2 flex items-center gap-2 rounded-lg bg-slate-100/80 px-2.5 transition focus-within:bg-slate-200/80">
                    <Search size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
                    <input
                      autoFocus
                      value={reqRecipientSearch}
                      onChange={(e) => setReqRecipientSearch(e.target.value)}
                      placeholder="Search recipient"
                      className="h-9 min-w-0 flex-1 !border-0 bg-transparent px-0 text-sm text-slate-900 !outline-none !ring-0 placeholder:text-slate-400 focus:!border-0 focus:!outline-none focus:!ring-0"
                    />
                  </div>
                  <div className="max-h-[180px] overflow-y-auto py-1" role="listbox">
                    {filteredRequestRecipients.length > 0 ? filteredRequestRecipients.map((rec) => (
                      <button
                        key={rec.userId}
                        type="button"
                        role="option"
                        aria-selected={reqRecipientId === rec.userId}
                        onClick={() => {
                          setReqRecipientId(rec.userId);
                          setReqProjectId("");
                          setReqProjectSearch("");
                          setReqProjectMenuOpen(false);
                          setReqRecipientMenuOpen(false);
                          setReqRecipientSearch("");
                        }}
                        className="flex min-h-9 w-full items-center justify-between px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-blue-50"
                      >
                        <span>{rec.displayName}</span>
                        {reqRecipientId === rec.userId && <Check size={15} className="text-[#345CF4]" />}
                      </button>
                    )) : (
                      <div className="px-3 py-3 text-xs text-slate-500">No eligible recipients found.</div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>}

          {requestNeedsProject && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#0F172A]">
                Project <span className="text-[#DC2626]">*</span>
              </label>
              <div className="relative">
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={reqProjectMenuOpen}
                  onClick={() => setReqProjectMenuOpen((open) => !open)}
                  className="flex h-10 w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3 text-left text-sm text-slate-900 outline-none transition hover:border-slate-300 focus:border-[#345CF4] focus:ring-2 focus:ring-[#345CF4]/15"
                >
                  <span className={reqProjectId ? "text-slate-900" : "text-slate-400"}>
                    {contextData?.projectClients.find((project) => project.projectId === reqProjectId)?.projectName || "Select project"}
                  </span>
                  <ChevronDown size={16} className="shrink-0 text-slate-400" />
                </button>
                {reqProjectMenuOpen && (
                  <div className="absolute z-30 mt-1 w-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                    <div className="mx-2 my-2 flex items-center gap-2 rounded-lg bg-slate-100/80 px-2.5 transition focus-within:bg-slate-200/80">
                      <Search size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
                      <input
                        autoFocus
                        value={reqProjectSearch}
                        onChange={(e) => setReqProjectSearch(e.target.value)}
                        placeholder="Search project"
                        className="h-9 min-w-0 flex-1 !border-0 bg-transparent px-0 text-sm text-slate-900 !outline-none !ring-0 placeholder:text-slate-400 focus:!border-0 focus:!outline-none focus:!ring-0"
                      />
                    </div>
                    <div className="max-h-[180px] overflow-y-auto py-1" role="listbox">
                      {filteredRequestProjects.length > 0 ? filteredRequestProjects.map((project) => (
                        <button
                          key={project.projectId}
                          type="button"
                          role="option"
                          aria-selected={reqProjectId === project.projectId}
                          onClick={() => {
                            setReqProjectId(project.projectId);
                            if (clientPaymentRequestMode) setReqRecipientId(project.userId);
                            setReqProjectMenuOpen(false);
                            setReqProjectSearch("");
                          }}
                          className="flex min-h-9 w-full items-center justify-between px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-blue-50"
                        >
                          <span>{project.projectName || project.projectCode || "Project"}</span>
                          {reqProjectId === project.projectId && <Check size={15} className="text-[#345CF4]" />}
                        </button>
                      )) : (
                        <div className="px-3 py-3 text-xs text-slate-500">No projects available for this client</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
              {clientPaymentRequestMode && reqProjectId && <p className="mt-1 text-xs text-slate-500">
                Client: {contextData?.projectClients.find((project) => project.projectId === reqProjectId)?.displayName || "—"}
              </p>}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1">
              Amount (₹) <span className="text-[#DC2626]">*</span>
            </label>
            <Input
              type="number"
              step="0.01"
              min="1"
              placeholder="0.00"
              value={reqAmount}
              onChange={(e) => setReqAmount(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#0F172A]">
              Purpose <span className="text-[#DC2626]">*</span>
            </label>
            <Input
              type="text"
              placeholder="e.g. Stage 1 Advance, Site Survey Expense"
              value={reqPurpose}
              onChange={(e) => setReqPurpose(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1">
              Notes / Instructions (Optional)
            </label>
            <textarea
              className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 min-h-[70px]"
              placeholder="Any additional bank or settlement notes..."
              value={reqNotes}
              onChange={(e) => setReqNotes(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-[#E2E8F0] pt-3">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowRequestModal(false)}
              disabled={submittingReq}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submittingReq || (!clientPaymentRequestMode && !reqRecipientId) || (requestNeedsProject && !reqProjectId) || !reqAmount || Number(reqAmount) <= 0}>
              {submittingReq ? "Creating..." : "Create Request"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* MODAL 2: Make / Record Payment Modal (Client paying or against request) */}
      <Dialog
        open={showPaymentModal}
        onClose={() => {
          if (!submittingPay) {
            setShowPaymentModal(false);
            setPaymentError("");
          }
        }}
        title={payLinkedRequest ? "Record Payment Against Request" : isAllocating ? "Allocate Funds" : isClient ? "Record External Payment" : "Send Money"}
        className="w-[min(38rem,calc(100%-2rem))] rounded-[20px] overflow-visible [&>div>div:first-child]:rounded-t-[20px]"
        contentClassName="rounded-b-[20px] p-4 sm:p-5"
      >
        {payLinkedRequest ? (
          <form onSubmit={handleRecordPayment} className="space-y-3.5">
            {/* 1. Linked Request Read-Only Summary */}
            <div className="rounded-lg border border-stone-200 bg-stone-50/80 p-3.5 text-xs text-stone-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-stone-900 text-sm">
                  Request #{payLinkedRequest.requestNumber}
                </span>
                <Badge value={payLinkedRequest.status} />
              </div>

              <div className="grid grid-cols-2 gap-2 text-stone-600 pt-1 border-t border-stone-200/60">
                <div>
                  <span className="font-medium text-stone-900">Requester:</span> {payLinkedRequest.requesterName}
                </div>
                <div>
                  <span className="font-medium text-stone-900">Recipient:</span> {payLinkedRequest.recipientName}
                </div>
                {payLinkedRequest.projectName && (
                  <div className="col-span-2">
                    <span className="font-medium text-stone-900">Project:</span> {payLinkedRequest.projectName}
                  </div>
                )}
                <div className="col-span-2">
                  <span className="font-medium text-stone-900">Purpose:</span> {payLinkedRequest.purpose}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between pt-1.5 border-t border-stone-200/60 text-xs gap-y-1">
                <div>
                  <span className="text-stone-500">Requested: </span>
                  <span className="font-medium text-stone-800">{formatCurrencyInr(payLinkedRequest.amountPaise)}</span>
                  {Boolean(payLinkedRequest.paidAmountPaise && payLinkedRequest.paidAmountPaise > 0) && (
                    <span className="text-emerald-700 ml-1.5 font-medium">
                      (Paid: {formatCurrencyInr(payLinkedRequest.paidAmountPaise || 0)})
                    </span>
                  )}
                  {Boolean(payLinkedRequest.awaitingVerificationPaise && payLinkedRequest.awaitingVerificationPaise > 0) && (
                    <span className="text-amber-700 ml-1.5 font-medium">
                      (Pending: {formatCurrencyInr(payLinkedRequest.awaitingVerificationPaise || 0)})
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-stone-500">Available to Pay: </span>
                  <span className="font-bold text-stone-900 text-sm">
                    {formatCurrencyInr(
                      payLinkedRequest.availableToPayPaise !== undefined
                        ? payLinkedRequest.availableToPayPaise
                        : payLinkedRequest.pendingBalancePaise !== undefined
                          ? payLinkedRequest.pendingBalancePaise
                          : Math.max(0, payLinkedRequest.amountPaise - (payLinkedRequest.paidAmountPaise ?? 0))
                    )}
                  </span>
                </div>
              </div>
            </div>

            {/* 2. Payment Amount (₹) */}
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1.5 uppercase tracking-wider">
                Payment Amount (₹) <span className="text-red-500">*</span>
              </label>
              <Input
                type="number"
                step="0.01"
                min="1"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                placeholder="Enter amount in ₹"
                className="font-semibold text-base h-11"
              />
              <p className="mt-1 text-[11px] text-stone-500">
                Pre-filled with remaining balance. Enter a different amount for partial payment.
              </p>
            </div>

            {/* 3. Payment Method */}
            <div>
              <label className="mb-1 block text-xs font-semibold tracking-wide text-slate-700">
                Payment Method <span className="text-red-500">*</span>
              </label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: "UPI", label: "UPI" },
                  { id: "BANK_TRANSFER", label: "Online / Bank Transfer" },
                  { id: "CASH", label: "Offline / Cash" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPayMethod(opt.id as SimplePaymentMethod)}
                    className={`py-2.5 px-2 text-xs font-medium rounded-lg border transition-all text-center min-h-[44px] ${
                      payMethod === opt.id
                        ? "bg-[#345CF4] text-white border-[#345CF4] shadow-sm font-semibold"
                        : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Form Actions */}
            {paymentError && <ErrorNotice message={paymentError} />}
            <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-3">
              <Button
                type="button"
                variant="secondary"
                disabled={submittingPay}
                onClick={() => setShowPaymentModal(false)}
                className="h-10 px-4 min-h-[44px]"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={submittingPay || !payAmount || parseFloat(payAmount) <= 0}
                className="h-10 min-h-[44px] bg-[#345CF4] px-5 font-semibold text-white hover:bg-blue-700"
              >
                {submittingPay ? "Sending…" : "Send Payment"}
              </Button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleRecordPayment} className="space-y-4">
            <div className={`grid grid-cols-1 ${isClient ? "md:grid-cols-2" : ""} gap-3.5`}>
              <div>
                <label className="mb-1 block text-xs font-semibold tracking-wide text-slate-700">
                  {isAllocating ? "Employee" : "Pay To"} <span className="text-red-500">*</span>
                </label>
                {isAllocating ? (
                  <Dropdown ariaLabel="Employee" value={payRecipientId} onChange={setPayRecipientId} placeholder="Select Employee"
                    options={(contextData?.eligibleRecipientsForPayment ?? []).filter(recipient => recipient.role !== "SUPER_ADMIN").map(recipient => ({
                      value: recipient.userId, label: recipient.displayName,
                    }))} />
                ) : <div className="relative">
                  <button
                    type="button"
                    aria-haspopup="listbox"
                    aria-expanded={payRecipientMenuOpen}
                    onClick={() => setPayRecipientMenuOpen((open) => !open)}
                    className="flex h-10 w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3 text-left text-sm text-slate-900 outline-none transition hover:border-slate-300 focus:border-[#345CF4] focus:ring-2 focus:ring-[#345CF4]/15"
                  >
                    <span className={payRecipientId ? "text-slate-900" : "text-slate-400"}>
                      {contextData?.eligibleRecipientsForPayment.find((rec) => rec.userId === payRecipientId)?.displayName || "Select recipient"}
                    </span>
                    <ChevronDown size={16} className="shrink-0 text-slate-400" />
                  </button>
                  {payRecipientMenuOpen && (
                    <div className="absolute z-30 mt-1 w-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                      <div className="mx-2 my-2 flex items-center gap-2 rounded-lg bg-slate-100/80 px-2.5 transition focus-within:bg-slate-200/80">
                        <Search size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
                        <input
                          autoFocus
                          value={payRecipientSearch}
                          onChange={(e) => setPayRecipientSearch(e.target.value)}
                          placeholder="Search recipient"
                          className="h-9 min-w-0 flex-1 !border-0 bg-transparent px-0 text-sm text-slate-900 !outline-none !ring-0 placeholder:text-slate-400 focus:!border-0 focus:!outline-none focus:!ring-0"
                        />
                      </div>
                      <div className="max-h-[180px] overflow-y-auto py-1" role="listbox">
                        {filteredRecipients.length > 0 ? filteredRecipients.map((rec) => (
                          <button
                            key={rec.userId}
                            type="button"
                            role="option"
                            aria-selected={payRecipientId === rec.userId}
                            onClick={() => {
                              setPayRecipientId(rec.userId);
                              setPayRecipientMenuOpen(false);
                              setPayRecipientSearch("");
                            }}
                            className="flex min-h-9 w-full items-center justify-between px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-blue-50"
                          >
                            <span>{rec.displayName}</span>
                            {payRecipientId === rec.userId && <Check size={15} className="text-[#345CF4]" />}
                          </button>
                        )) : (
                          <div className="px-3 py-3 text-xs text-slate-500">No eligible recipients found.</div>
                        )}
                      </div>
                    </div>
                  )}
                </div>}
              </div>

              {isClient && <div>
                <label className="mb-1 block text-xs font-semibold tracking-wide text-slate-700">
                  Project <span className="text-red-500">*</span>
                </label>
                <select
                  value={payProjectId}
                  onChange={(e) => {
                    const newProjId = e.target.value;
                    setPayProjectId(newProjId);
                    if (!isAdmin && !isClient && payRecipientId) {
                      const isRecipientAdmin = (contextData?.eligibleRecipientsForPayment || []).some(
                        (r) => r.userId === payRecipientId && (r.role === "SUPER_ADMIN" || r.role === "ADMIN" || r.role === "OWNER")
                      );
                      if (!isRecipientAdmin && newProjId) {
                        const assignedToNew = (contextData?.projectEmployees || []).some(
                          (pe) => pe.projectId === newProjId && pe.userId === payRecipientId
                        );
                        if (!assignedToNew) {
                          setPayRecipientId("");
                        }
                      }
                    }
                  }}
                  required
                  className="h-10 w-full appearance-none rounded-xl border border-slate-200 bg-white px-3 pr-9 text-sm text-slate-900 outline-none transition focus:border-[#345CF4] focus:ring-2 focus:ring-[#345CF4]/15"
                >
                  <option value="">Select Project</option>
                  {availablePaymentProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>}
            </div>

            {/* Available Balance Display */}
            {walletEnabled && isClient && selectedProject ? (
              <div className="rounded-lg bg-blue-50/70 border border-blue-200/70 px-3.5 py-2.5 flex items-center justify-between text-xs">
                <span className="text-blue-900 font-medium flex items-center gap-1.5">
                  <Wallet size={15} className="text-blue-600" />
                  Available Balance:
                </span>
                <span className="font-semibold text-blue-900 text-sm">
                  {formatCurrencyInr(selectedProject.availableBalancePaise)}
                </span>
              </div>
            ) : null}

            {/* Amount and Payment Date: 2-column layout */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold tracking-wide text-slate-700">
                  Amount (₹) <span className="text-red-500">*</span>
                </label>
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="Enter amount in ₹"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  required
                  className="h-10 rounded-xl font-medium text-base"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold tracking-wide text-slate-700">
                  Payment Date <span className="text-red-500">*</span>
                </label>
                <div className="relative flex h-10 items-center overflow-hidden rounded-xl border border-slate-200 bg-white transition focus-within:border-[#345CF4] focus-within:ring-2 focus-within:ring-[#345CF4]/15">
                  <span className="pointer-events-none pl-3 text-sm text-slate-900">
                    {formatPaymentDateDisplay(payDate)}
                  </span>
                  <Input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    required
                    aria-label="Payment Date"
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                  <Calendar size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
                </div>
              </div>
            </div>

            {/* Purpose */}
            <div>
              <label className="mb-1 block text-xs font-semibold tracking-wide text-slate-700">
                Purpose <span className="text-red-500">*</span>
              </label>
              <Input
                type="text"
                placeholder="Enter payment purpose"
                value={payNotes}
                maxLength={isAllocating ? 500 : undefined}
                onChange={(e) => setPayNotes(e.target.value)}
                className="h-10 rounded-xl text-sm"
                required
              />
            </div>

            {isAllocating ? (
              <label className="block text-xs font-semibold text-slate-700">
                Notes <span className="font-normal text-slate-500">(optional)</span>
                <textarea className="erp-input mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-normal"
                  rows={2} maxLength={499} value={allocationNotes} onChange={event => setAllocationNotes(event.target.value)} />
              </label>
            ) : <div>
              <label className="mb-1 block text-xs font-semibold tracking-wide text-slate-700">
                Reference
              </label>
              <Input
                type="text"
                placeholder="e.g. UTR, Cheque No., Transaction Ref"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                className="h-10 rounded-xl text-sm"
              />
            </div>}

            {/* Payment Method */}
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1.5 uppercase tracking-wider">
                Payment Method <span className="text-red-500">*</span>
              </label>
              {isAllocating ? (
                <Dropdown ariaLabel="Payment Method" value={payMethod} onChange={value => setPayMethod(value as SimplePaymentMethod)}
                  options={[{value:"UPI",label:"UPI"},{value:"BANK_TRANSFER",label:"Bank Transfer"},{value:"CASH",label:"Cash"}]} />
              ) : <div className="grid grid-cols-3 gap-2">
                {[
                  { id: "UPI", label: "UPI" },
                  { id: "BANK_TRANSFER", label: "Online / Bank Transfer" },
                  { id: "CASH", label: "Offline / Cash" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPayMethod(opt.id as SimplePaymentMethod)}
                    className={`py-2.5 px-2 text-xs font-medium rounded-lg border transition-all text-center min-h-[44px] ${
                      payMethod === opt.id
                        ? "bg-[#345CF4] text-white border-[#345CF4] shadow-sm font-semibold"
                        : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>}
            </div>

            {/* Form Actions */}
            {paymentError && <ErrorNotice message={paymentError} />}
            <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-3">
              <Button
                type="button"
                variant="secondary"
                disabled={submittingPay}
                onClick={() => setShowPaymentModal(false)}
                className="h-10 px-4 min-h-[44px]"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={
                  submittingPay ||
                  (isAllocating && (!payRecipientId || !payNotes.trim())) ||
                  !payAmount ||
                  parseFloat(payAmount) <= 0
                }
                className="h-10 min-h-[44px] bg-[#345CF4] px-5 font-semibold text-white hover:bg-blue-700"
              >
                {submittingPay ? "Sending…" : isAllocating ? "Allocate Funds" : "Send Payment"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      {isAdmin && requestDetails && (
        <Dialog open title="Payment Request Details" onClose={() => setRequestDetails(null)} className="max-w-2xl">
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              ["Request reference", requestDetails.requestNumber],
              ["Requester", `${requestDetails.requesterName} · ${requestDetails.requesterRole}`],
              ["Recipient", `${requestDetails.recipientName} · ${requestDetails.recipientRole}`],
              ["Project", requestDetails.projectName || "—"],
              ["Requested amount", formatCurrencyInr(requestDetails.amountPaise)],
              ["Date & time", formatRequestDateTime(requestDetails.createdAt)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">{label}</p>
                <p className="mt-1 break-words text-sm font-medium text-[#0F172A]">{value}</p>
              </div>
            ))}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">Payment status</p>
              <div className="mt-1"><Badge value={requestDetails.status} /></div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:col-span-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">Purpose</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-[#0F172A]">{requestDetails.purpose || "—"}</p>
            </div>
            {requestDetails.notes && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:col-span-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">Additional details</p>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-[#0F172A]">{requestDetails.notes}</p>
              </div>
            )}
          </div>
          <div className="mt-4 flex justify-end border-t border-slate-100 pt-3"><Button type="button" variant="secondary" onClick={() => setRequestDetails(null)}>Close</Button></div>
        </Dialog>
      )}

      {/* MODAL 4: Reject Payment Claim Modal */}
      <Dialog
        open={showRejectModal}
        onClose={() => setShowRejectModal(false)}
        title="Reject Payment Claim"
        className="rounded-[20px] overflow-visible [&>div>div:first-child]:rounded-t-[20px]"
        contentClassName="rounded-b-[20px]"
      >
        <p className="text-xs text-[#64748B] mb-3">
          Provide a clear reason for rejecting this payment claim. The claim will be retained in history.
        </p>
        <form onSubmit={handleConfirmReject} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1">
              Rejection Reason <span className="text-[#DC2626]">*</span>
            </label>
            <textarea
              className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 min-h-[90px]"
              placeholder="e.g. UTR not found in bank statement, incorrect amount transferred..."
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              required
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowRejectModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="danger">
              Confirm Rejection
            </Button>
          </div>
        </form>
      </Dialog>

      {/* MODAL 5: Add Company Fund Modal */}
      <Dialog
        open={showCompanyFundModal}
        onClose={() => {
          if (!submittingFund) {
            setShowCompanyFundModal(false);
            setFundError("");
          }
        }}
        title="Add Company Fund"
        className="w-[min(32rem,calc(100%-2rem))] rounded-[20px] overflow-visible [&>div>div:first-child]:rounded-t-[20px]"
        contentClassName="rounded-b-[20px] p-4 sm:p-5"
      >
        <form onSubmit={(event) => void handleSubmitCompanyFund(event)} className="space-y-4">
          {fundError && <ErrorNotice message={fundError} />}
          <div>
            <label htmlFor="company-fund-source" className="mb-1 block text-xs font-semibold text-[#0F172A]">
              Source <span className="text-[#DC2626]">*</span>
            </label>
            <Input
              id="company-fund-source"
              type="text"
              placeholder="Loan, Cash......"
              maxLength={160}
              value={fundSource}
              onChange={(event) => setFundSource(event.target.value)}
              disabled={submittingFund}
              required
            />
          </div>
          <div>
            <label htmlFor="company-fund-amount" className="mb-1 block text-xs font-semibold text-[#0F172A]">
              Amount (₹) <span className="text-[#DC2626]">*</span>
            </label>
            <Input
              id="company-fund-amount"
              type="number"
              step="0.01"
              min="0.01"
              placeholder="Enter amount"
              value={fundAmount}
              onChange={(event) => setFundAmount(event.target.value)}
              disabled={submittingFund}
              required
            />
          </div>
          <div className="flex justify-end gap-2 border-t border-[#E2E8F0] pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={submittingFund}
              onClick={() => {
                setShowCompanyFundModal(false);
                setFundError("");
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!isCompanyFundValid || submittingFund}>
              {submittingFund ? "Adding…" : "Add Fund"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
