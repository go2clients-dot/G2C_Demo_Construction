import {
  AlertCircle,
  ArrowRight,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileCheck,
  FileText,
  HardHat,
  IndianRupee,
  Plus,
  Send,
  Upload,
  XCircle,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { formatCurrencyInr, formatInr, rupeesToPaise } from "@tavattam/shared";
import { useAuth } from "../auth";
import { useBranding } from "../branding";
import { Badge, Button, Card, EmptyState, ErrorNotice, Input } from "../components/ui";
import { API_URL, api } from "../lib/api";

interface ProjectSummary {
  id: string;
  projectCode: string;
  name: string;
  status: string;
  agreedValuePaise: number;
}

interface PaymentRequest {
  id: string;
  projectId: string;
  amountPaise: number;
  fulfilledAmountPaise: number;
  purpose: string;
  description: string;
  dueDate: string | null;
  status: string;
  createdAt: string;
  requesterName?: string;
}

interface ClientPaymentRecord {
  id: string;
  amountPaise: number;
  paymentDate: string;
  paymentMode: string;
  transactionReference: string;
  status: string;
  notes: string;
  intendedRecipientType: string;
  intendedRecipientEmployeeId: string | null;
  paymentRequestId: string | null;
  receiptR2Key: string | null;
  receiptFileName: string | null;
  createdAt: string;
}

interface Assignment {
  id: string;
  role: string;
  employeeId: string;
  userId: string;
  fullName: string;
  designation: string;
}

interface ProjectDetailResponse {
  project: {
    id: string;
    project_code: string;
    name: string;
    agreed_value_paise: number;
    status: string;
  };
  payments: ClientPaymentRecord[];
  paymentRequests: PaymentRequest[];
  assignments: Assignment[];
  capabilities?: Record<string, boolean>;
}
//.
export function ClientPaymentsPage() {
  const { user } = useAuth();
  const { branding } = useBranding();
  const companyName = branding.companyName || "G2C Construction";
  const [searchParams, setSearchParams] = useSearchParams();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [detail, setDetail] = useState<ProjectDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const tabParam = searchParams.get("tab");
  const [activeTab, setActiveTab] = useState<"history" | "send" | "requests" | "pending">(
    tabParam === "requests" || tabParam === "send" || tabParam === "pending" || tabParam === "history"
      ? tabParam
      : "history"
  );

  useEffect(() => {
    const t = searchParams.get("tab");
    if (t === "requests" || t === "send" || t === "pending" || t === "history") {
      setActiveTab(t);
    }
  }, [searchParams]);

  // Send Money form state
  const [recipientType, setRecipientType] = useState<"COMPANY" | "CIVIL_ENGINEER">("COMPANY");
  const [recipientEmployeeId, setRecipientEmployeeId] = useState("");
  const [amount, setAmount] = useState("");
  const [paymentMode, setPaymentMode] = useState<string>("BANK_TRANSFER");
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10));
  const [transactionRef, setTransactionRef] = useState("");
  const [notes, setNotes] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [linkedRequestId, setLinkedRequestId] = useState<string>("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // 1. Fetch available projects
  useEffect(() => {
    let cancelled = false;
    async function loadProjects() {
      try {
        setLoading(true);
        const res = await api<{ items: ProjectSummary[] }>("/projects?pageSize=100");
        if (cancelled) return;
        const list = res.items ?? [];
        setProjects(list);

        const paramId = searchParams.get("projectId");
        if (paramId && list.some((p) => p.id === paramId)) {
          setSelectedProjectId(paramId);
        } else if (list.length > 0) {
          setSelectedProjectId(list[0]!.id);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load projects");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadProjects();
    return () => {
      cancelled = true;
    };
  }, [searchParams]);

  // 2. Fetch project details & payments
  const loadProjectDetails = async (projectId: string) => {
    try {
      const res = await api<ProjectDetailResponse>(`/projects/${projectId}`);
      setDetail(res);
      const canHist = res.capabilities?.payment_history !== false;
      const canReq = res.capabilities?.view_payment_requests !== false;
      const canSend = res.capabilities?.make_payments_submit_proof !== false;

      if (
        ((activeTab === "history" || activeTab === "pending") && !canHist) ||
        (activeTab === "requests" && !canReq) ||
        (activeTab === "send" && !canSend)
      ) {
        if (canHist) {
          setActiveTab("history");
        } else if (canReq) {
          setActiveTab("requests");
        } else if (canSend) {
          setActiveTab("send");
        }
      }
      // Auto-set civil engineer if present
      const ce = res.assignments?.find((a) => a.role === "CIVIL_ENGINEER");
      if (ce) {
        setRecipientEmployeeId(ce.employeeId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load payment details");
    }
  };

  useEffect(() => {
    if (selectedProjectId) {
      void loadProjectDetails(selectedProjectId);
    }
  }, [selectedProjectId]);

  const handleSelectProject = (id: string) => {
    setSelectedProjectId(id);
    setSearchParams({ projectId: id });
    setLinkedRequestId("");
  };

  const handlePayRequestClick = (req: PaymentRequest) => {
    const remainingAmountPaise = Math.max(0, req.amountPaise - (req.fulfilledAmountPaise || 0));
    setAmount(String(remainingAmountPaise / 100));
    setLinkedRequestId(req.id);
    setNotes(`Payment for: ${req.purpose}`);
    setActiveTab("send");
  };

  const handleSendPayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return;
    setError("");
    setNotice("");
    setSubmitting(true);

    try {
      let parsedPaise: number;
      try {
        parsedPaise = rupeesToPaise(amount);
      } catch {
        throw new Error("Please enter a valid INR payment amount");
      }

      if (parsedPaise <= 0) {
        throw new Error("Payment amount must be greater than zero");
      }

      let receiptR2Key: string | undefined = undefined;
      let receiptFileName: string | undefined = undefined;

      // Upload receipt file if provided
      if (selectedFile) {
        const formData = new FormData();
        formData.append("file", selectedFile);
        const uploadRes = await api<{ key: string; fileName: string }>(
          `/projects/${selectedProjectId}/payments/proof`,
          {
            method: "POST",
            body: formData,
          },
        );
        receiptR2Key = uploadRes.key;
        receiptFileName = uploadRes.fileName;
      }

      // Submit payment
      await api(`/projects/${selectedProjectId}/payments`, {
        method: "POST",
        body: JSON.stringify({
          intendedRecipientType: recipientType,
          intendedRecipientEmployeeId:
            recipientType === "CIVIL_ENGINEER" ? recipientEmployeeId || undefined : undefined,
          paymentRequestId: linkedRequestId || undefined,
          amountPaise: parsedPaise,
          paymentDate,
          paymentMode,
          transactionReference: transactionRef.trim(),
          notes: notes.trim(),
          receiptR2Key,
          receiptFileName,
        }),
      });

      setNotice(
        "Payment submitted successfully. It is recorded as 'Pending Confirmation' until verified by the recipient.",
      );
      // Reset form
      setAmount("");
      setTransactionRef("");
      setNotes("");
      setSelectedFile(null);
      setLinkedRequestId("");
      setActiveTab("pending");
      await loadProjectDetails(selectedProjectId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record payment");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadProof = (paymentId: string) => {
    window.open(`${API_URL}/api/projects/${selectedProjectId}/payments/${paymentId}/proof`, "_blank");
  };

  if (loading) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <div className="text-center text-sm text-stone-500">Loading payments…</div>
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <Card className="p-12 text-center">
        <Building2 className="mx-auto h-12 w-12 text-stone-400" />
        <h2 className="mt-4 text-lg font-semibold text-stone-900">No Projects Found</h2>
      </Card>
    );
  }

  const p = detail?.project;
  const payments = detail?.payments ?? [];
  const paymentRequests = detail?.paymentRequests ?? [];
  const canFinancialSummary = detail?.capabilities?.financial_summary !== false;
  const canPaymentHistory = detail?.capabilities?.payment_history !== false;
  const canOutstandingPayments = detail?.capabilities?.outstanding_payments !== false;
  const canViewPaymentRequests = detail?.capabilities?.view_payment_requests !== false;
  const canMakePaymentsSubmitProof = detail?.capabilities?.make_payments_submit_proof !== false;
  const civilEngineers = detail?.assignments?.filter((a) => a.role === "CIVIL_ENGINEER") ?? [];

  // Financial calculations
  const agreedValuePaise = Number(p?.agreed_value_paise ?? 0);
  const confirmedPaidPaise = payments
    .filter((pay) => pay.status === "CONFIRMED")
    .reduce((sum, pay) => sum + Number(pay.amountPaise), 0);
  const pendingPaidPaise = payments
    .filter((pay) => pay.status === "PENDING_CONFIRMATION")
    .reduce((sum, pay) => sum + Number(pay.amountPaise), 0);
  const remainingBalancePaise = Math.max(0, agreedValuePaise - confirmedPaidPaise);

  const pendingPayments = payments.filter((pay) => pay.status === "PENDING_CONFIRMATION");
  const openPaymentRequests = paymentRequests.filter(
    (req) => req.status === "PENDING" || req.status === "PARTIALLY_FULFILLED",
  );

  return (
    <div className="space-y-6">
      {/* Project selector if multiple projects */}
      {projects.length > 1 && (
        <div className="flex flex-col gap-2 rounded-lg border border-stone-200 bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-stone-500">
            <Building2 size={15} /> Select Project
          </div>
          <div className="flex flex-wrap gap-2">
            {projects.map((proj) => (
              <button
                key={proj.id}
                onClick={() => handleSelectProject(proj.id)}
                className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition ${selectedProjectId === proj.id
                    ? "bg-stone-900 text-white shadow-sm"
                    : "border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100"
                  }`}
              >
                <span>{proj.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {error && <ErrorNotice message={error} />}
      {notice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* Financial Status Summary */}
      {(canFinancialSummary || canOutstandingPayments) && <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {canFinancialSummary && (
          <>
            <Card className="p-5">
              <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                Total Project Value
              </span>
              <p className="mt-2 text-2xl font-bold tracking-tight text-stone-900">
                {formatInr(agreedValuePaise)}
              </p>
              <p className="mt-1 text-xs text-stone-400">Total agreed estimate</p>
            </Card>

            <Card className="p-5">
              <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                Verified Paid
              </span>
              <p className="mt-2 text-2xl font-bold tracking-tight text-emerald-700">
                {formatInr(confirmedPaidPaise)}
              </p>
              <p className="mt-1 text-xs text-stone-400">Credited to project</p>
            </Card>

            {canPaymentHistory && (
              <Card className="p-5">
                <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                  Pending Confirmation
                </span>
                <p className="mt-2 text-2xl font-bold tracking-tight text-amber-700">
                  {formatInr(pendingPaidPaise)}
                </p>
                <p className="mt-1 text-xs text-stone-400">
                  {pendingPayments.length} payment{pendingPayments.length === 1 ? "" : "s"} awaiting receipt
                </p>
              </Card>
            )}
          </>
        )}

        {canOutstandingPayments && (
          <Card className="p-5">
            <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
              Remaining Balance
            </span>
            <p className="mt-2 text-2xl font-bold tracking-tight text-stone-900">
              {formatInr(remainingBalancePaise)}
            </p>
            <p className="mt-1 text-xs text-stone-400">Balance payable</p>
          </Card>
        )}
      </div>}

      {/* Navigation Sub-Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-stone-200 pb-2">
        {canPaymentHistory && <button
          onClick={() => setActiveTab("history")}
          className={`flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition ${activeTab === "history"
              ? "bg-stone-900 text-white"
              : "text-stone-600 hover:bg-stone-100"
            }`}
        >
          <FileText size={16} />
          Payment History ({payments.length})
        </button>}

        {canMakePaymentsSubmitProof && <button
          onClick={() => setActiveTab("send")}
          className={`flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition ${activeTab === "send"
              ? "bg-stone-900 text-white"
              : "text-stone-600 hover:bg-stone-100"
            }`}
        >
          <Send size={16} />
          Send Money
        </button>}

        {canViewPaymentRequests && <button
          onClick={() => setActiveTab("requests")}
          className={`flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition ${activeTab === "requests"
              ? "bg-stone-900 text-white"
              : "text-stone-600 hover:bg-stone-100"
            }`}
        >
          <Clock size={16} />
          Payment Requests
          {openPaymentRequests.length > 0 && (
            <span className="rounded-full bg-amber-200 px-2 py-0.5 text-xs font-semibold text-amber-900">
              {openPaymentRequests.length}
            </span>
          )}
        </button>}

        {canPaymentHistory && <button
          onClick={() => setActiveTab("pending")}
          className={`flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition ${activeTab === "pending"
              ? "bg-stone-900 text-white"
              : "text-stone-600 hover:bg-stone-100"
            }`}
        >
          <AlertCircle size={16} />
          Pending Confirmation
          {pendingPayments.length > 0 && (
            <span className="rounded-full bg-amber-200 px-2 py-0.5 text-xs font-semibold text-amber-900">
              {pendingPayments.length}
            </span>
          )}
        </button>}
      </div>

      {/* SECTION 1: Send Money Form */}
      {canMakePaymentsSubmitProof && activeTab === "send" && (
        <Card className="max-w-2xl p-6">
          <div className="border-b border-stone-200 pb-4">
            <h2 className="text-lg font-semibold text-stone-900">Send Payment</h2>
          </div>

          {linkedRequestId && (
            <div className="mt-4 flex items-center justify-between rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <span>Fulfilling linked payment request</span>
              <button
                type="button"
                onClick={() => setLinkedRequestId("")}
                className="font-semibold underline"
              >
                Clear Link
              </button>
            </div>
          )}

          <form onSubmit={handleSendPayment} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                Payment Recipient
              </label>
              <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setRecipientType("COMPANY")}
                  className={`flex items-center gap-3 rounded-lg border p-3.5 text-left transition ${recipientType === "COMPANY"
                      ? "border-stone-900 bg-stone-900 text-white shadow-sm"
                      : "border-stone-200 bg-white text-stone-700 hover:bg-stone-50"
                    }`}
                >
                  <Building2 size={20} />
                  <div>
                    <span className="block text-sm font-semibold">{companyName}</span>
                    <span className="block text-xs opacity-75">Company Bank Account</span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setRecipientType("CIVIL_ENGINEER")}
                  className={`flex items-center gap-3 rounded-lg border p-3.5 text-left transition ${recipientType === "CIVIL_ENGINEER"
                      ? "border-stone-900 bg-stone-900 text-white shadow-sm"
                      : "border-stone-200 bg-white text-stone-700 hover:bg-stone-50"
                    }`}
                >
                  <HardHat size={20} />
                  <div>
                    <span className="block text-sm font-semibold">Civil Engineer</span>
                    <span className="block text-xs opacity-75">
                      {civilEngineers[0]?.fullName || "Site Engineer"}
                    </span>
                  </div>
                </button>
              </div>
            </div>

            {recipientType === "CIVIL_ENGINEER" && civilEngineers.length > 1 && (
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Select Civil Engineer
                </label>
                <select
                  value={recipientEmployeeId}
                  onChange={(e) => setRecipientEmployeeId(e.target.value)}
                  className="mt-1 block w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-stone-900 focus:outline-none"
                  required
                >
                  {civilEngineers.map((ce) => (
                    <option key={ce.employeeId} value={ce.employeeId}>
                      {ce.fullName} ({ce.designation || "Civil Engineer"})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Amount in Rupees (₹)
                </label>
                <div className="relative mt-1">
                  <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-sm text-stone-400">
                    ₹
                  </span>
                  <Input
                    type="number"
                    step="any"
                    min="1"
                    placeholder="e.g. 50000"
                    className="pl-8"
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Payment Mode
                </label>
                <select
                  value={paymentMode}
                  onChange={(e) => setPaymentMode(e.target.value)}
                  className="mt-1 block w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-stone-900 focus:outline-none"
                  required
                >
                  <option value="BANK_TRANSFER">Bank Transfer (NEFT/RTGS/IMPS)</option>
                  <option value="UPI">UPI (GPay / PhonePe / Paytm)</option>
                  <option value="CHEQUE">Cheque</option>
                  <option value="CASH">Cash</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Payment Date
                </label>
                <Input
                  type="date"
                  required
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  className="mt-1"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Transaction / UTR Reference
                </label>
                <Input
                  type="text"
                  placeholder="e.g. UTR / Ref / Cheque No."
                  value={transactionRef}
                  onChange={(e) => setTransactionRef(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                Payment Receipt / Proof (Optional)
              </label>
              <Input
                type="file"
                accept="application/pdf,image/*,.heic,.heif,.bmp,.tif,.tiff"
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                className="mt-1 text-xs"
              />
              <p className="mt-1 text-[11px] text-stone-400">
                Upload bank transfer receipt, screenshot, or cheque scan (PDF, PNG, JPG).
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                Notes / Memo (Optional)
              </label>
              <Input
                type="text"
                placeholder="e.g. Foundation stage payment"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="mt-1"
              />
            </div>

            <div className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600">
              <span className="font-semibold text-stone-800">Verification Lifecycle:</span> Once
              submitted, your payment will remain <span className="font-semibold text-amber-800">Pending Confirmation</span> until verified by the recipient. It will be credited to your verified paid balance upon receipt verification.
            </div>

            <Button
              type="submit"
              disabled={submitting}
              className="w-full bg-stone-900 text-white hover:bg-stone-800"
            >
              {submitting ? "Submitting Payment…" : "Confirm & Send Payment"}
            </Button>
          </form>
        </Card>
      )}

      {/* SECTION 2: Payment Requests */}
      {canViewPaymentRequests && activeTab === "requests" && (
        <Card className="p-6">
          <div className="border-b border-stone-200 pb-4">
            <h2 className="text-lg font-semibold text-stone-900">Payment Requests</h2>
          </div>

          {paymentRequests.length === 0 ? (
            <div className="py-12 text-center text-sm text-stone-500">
              No payment requests have been received for this project.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-stone-100">
              {paymentRequests.map((req) => {
                const isOpen = req.status === "PENDING" || req.status === "PARTIALLY_FULFILLED";
                const remainingPaise = Math.max(0, req.amountPaise - (req.fulfilledAmountPaise || 0));

                return (
                  <div
                    key={req.id}
                    className="flex flex-col justify-between gap-4 py-4 sm:flex-row sm:items-center"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-stone-900">
                          {req.purpose}
                        </span>
                        {detail?.project?.name && (
                          <span className="text-[11px] font-semibold text-stone-600 bg-stone-100 border border-stone-200 px-2 py-0.5 rounded">
                            {detail.project.name}
                          </span>
                        )}
                        <Badge value={req.status} />
                      </div>

                      {req.description && (
                        <p className="mt-1 text-xs text-stone-600">{req.description}</p>
                      )}

                      <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-stone-500">
                        <span>Requested by: {req.requesterName || "Site Staff"}</span>
                        {req.dueDate && <span>Due Date: {req.dueDate}</span>}
                        <span>
                          Created:{" "}
                          {new Date(req.createdAt).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-col items-start gap-2 sm:items-end">
                      <div className="text-left sm:text-right">
                        <p className="text-lg font-bold text-stone-900">
                          {formatInr(req.amountPaise)}
                        </p>
                        {req.fulfilledAmountPaise > 0 && (
                          <p className="text-xs text-stone-500">
                            {formatInr(req.fulfilledAmountPaise)} fulfilled &middot;{" "}
                            <span className="font-medium text-amber-700">
                              {formatInr(remainingPaise)} remaining
                            </span>
                          </p>
                        )}
                      </div>

                      {isOpen && canMakePaymentsSubmitProof && (
                        <Button
                          variant="secondary"
                          className="h-8 text-xs font-semibold"
                          onClick={() => handlePayRequestClick(req)}
                        >
                          <Send size={13} /> Pay This Request
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* SECTION 3: Pending Confirmation */}
      {canPaymentHistory && activeTab === "pending" && (
        <Card className="p-6">
          <div className="border-b border-stone-200 pb-4">
            <h2 className="text-lg font-semibold text-stone-900">Pending Payments</h2>
          </div>

          {pendingPayments.length === 0 ? (
            <div className="py-12 text-center text-sm text-stone-500">
              There are no payments awaiting confirmation.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-stone-100">
              {pendingPayments.map((pay) => (
                <div
                  key={pay.id}
                  className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-base font-bold text-stone-900">
                        {formatInr(pay.amountPaise)}
                      </span>
                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                        Awaiting Confirmation
                      </span>
                    </div>

                    <p className="mt-1 text-xs text-stone-600">
                      Recipient:{" "}
                      <span className="font-medium text-stone-900">
                        {pay.intendedRecipientType === "COMPANY"
                          ? `${companyName} (Company)`
                          : "Civil Engineer"}
                      </span>
                      {pay.transactionReference && ` · Ref: ${pay.transactionReference}`}
                    </p>

                    <div className="mt-1 flex items-center gap-3 text-xs text-stone-400">
                      <span>Date: {pay.paymentDate}</span>
                      <span>Mode: {pay.paymentMode.replaceAll("_", " ")}</span>
                    </div>

                    {pay.notes && <p className="mt-1 text-xs text-stone-500 italic">“{pay.notes}”</p>}
                  </div>

                  {pay.receiptR2Key && (
                    <Button
                      variant="secondary"
                      className="h-8 self-start sm:self-center"
                      onClick={() => handleDownloadProof(pay.id)}
                    >
                      <Download size={13} /> View Receipt
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* SECTION 4: Payment History */}
      {canPaymentHistory && activeTab === "history" && (
        <Card className="p-6">
          <div className="flex flex-col justify-between gap-3 border-b border-stone-200 pb-4 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-lg font-semibold text-stone-900">Payment History</h2>
            </div>
            {canMakePaymentsSubmitProof && (
              <Button
                className="bg-stone-900 text-white hover:bg-stone-800"
                onClick={() => setActiveTab("send")}
              >
                <Plus size={15} /> Send New Payment
              </Button>
            )}
          </div>

          {payments.length === 0 ? (
            <div className="py-12 text-center text-sm text-stone-500">
              No payments have been recorded for this project yet.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-stone-100">
              {payments.map((pay) => {
                const isConfirmed = pay.status === "CONFIRMED";
                const isRejected = pay.status === "REJECTED";

                return (
                  <div
                    key={pay.id}
                    className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center"
                  >
                    <div>
                      <div className="flex items-center gap-2.5">
                        <span className="text-base font-bold text-stone-900">
                          {formatInr(pay.amountPaise)}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${isConfirmed
                              ? "bg-emerald-100 text-emerald-800"
                              : isRejected
                                ? "bg-red-100 text-red-800"
                                : "bg-amber-100 text-amber-800"
                            }`}
                        >
                          {pay.status.replaceAll("_", " ")}
                        </span>
                      </div>

                      <p className="mt-1 text-xs text-stone-600">
                        Paid to:{" "}
                        <span className="font-medium text-stone-900">
                          {pay.intendedRecipientType === "COMPANY"
                            ? `${companyName} (Company Account)`
                            : "Civil Engineer"}
                        </span>
                        {pay.transactionReference && ` · Ref: ${pay.transactionReference}`}
                      </p>

                      <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-stone-400">
                        <span>Date: {pay.paymentDate}</span>
                        <span>Mode: {pay.paymentMode.replaceAll("_", " ")}</span>
                        {pay.notes && <span>Memo: {pay.notes}</span>}
                      </div>
                    </div>

                    {pay.receiptR2Key && (
                      <Button
                        variant="secondary"
                        className="h-8 self-start sm:self-center"
                        onClick={() => handleDownloadProof(pay.id)}
                      >
                        <Download size={13} /> View Receipt
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
