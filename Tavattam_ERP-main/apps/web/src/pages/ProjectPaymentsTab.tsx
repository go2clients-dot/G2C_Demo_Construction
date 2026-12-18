import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Download,
  FileCheck,
  FileText,
  Filter,
  Plus,
  Send,
  UploadCloud,
  XCircle,
} from "lucide-react";
import { useState, useEffect, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { formatCurrencyInr, rupeesToPaise } from "@tavattam/shared";
import { Badge, Button, Card, EmptyState, ErrorNotice, Input } from "../components/ui";
import { API_URL, ApiClientError, api } from "../lib/api";
import { cn } from "../lib/utils";
import { useBranding } from "../branding";

interface PaymentRequest {
  id: string;
  projectId: string;
  requesterUserId: string;
  targetRole: string;
  targetUserId?: string | null;
  amountPaise: number;
  fulfilledAmountPaise: number;
  purpose: string;
  description: string;
  dueDate?: string | null;
  status: string;
  decisionReason?: string | null;
  createdAt: string;
  requesterName?: string;
  targetName?: string;
}

interface ClientPayment {
  id: string;
  projectId: string;
  amountPaise: number;
  paymentDate: string;
  paymentMode: string;
  transactionReference: string;
  status: string;
  notes: string;
  intendedRecipientType: string;
  intendedRecipientEmployeeId?: string | null;
  paymentRequestId?: string | null;
  receiptR2Key?: string | null;
  receiptFileName?: string | null;
  createdAt: string;
  clientName?: string;
  recipientEmployeeName?: string;
}

interface ProjectPaymentsTabProps {
  projectId: string;
  detail: any;
  user: any;
  busy: boolean;
  onRefresh: () => void;
}

export function ProjectPaymentsTab({
  projectId,
  detail,
  user,
  busy,
  onRefresh,
}: ProjectPaymentsTabProps) {
  const { branding } = useBranding();
  const companyName = branding.companyName || "G2C Construction";
  const isClient = user?.role === "CLIENT";
  const canSeeRequests = !isClient || detail.capabilities?.view_payment_requests === true;
  const canSeeHistory = !isClient || detail.capabilities?.payment_history === true;
  const canSubmitPayment = isClient && detail.capabilities?.make_payments_submit_proof === true;
  const isAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER" || user?.role === "PROJECT_MANAGER";
  const isAccounts = user?.role === "ACCOUNTS";
  const isCivilEngineer = user?.role === "CIVIL_ENGINEER";
  const isSupervisor = user?.role === "SITE_SUPERVISOR";
  const [searchParams] = useSearchParams();
  const highlightedPaymentId = searchParams.get("paymentId");

  useEffect(() => {
    if (highlightedPaymentId) {
      const el = document.getElementById(`payment-row-${highlightedPaymentId}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }, [highlightedPaymentId]);

  const canRequestFunds =
    isAdmin ||
    isCivilEngineer ||
    isAccounts ||
    isSupervisor ||
    Boolean(user?.permissions?.includes("project_funds.request"));

  const [activeSubTab, setActiveSubTab] = useState<"requests" | "payments" | "record">("requests");
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [showPayModal, setShowPayModal] = useState(() =>
    (user?.role === "ADMIN" || user?.role === "OWNER") && searchParams.get("paymentAction") === "record",
  );
  const [selectedRequestForPayment, setSelectedRequestForPayment] = useState<PaymentRequest | null>(null);

  const civilEngineers = detail?.assignments?.filter((a: any) => a.role === "CIVIL_ENGINEER") ?? [];

  const defaultTargetRole = (isAdmin || isAccounts || isCivilEngineer)
    ? "CLIENT"
    : (civilEngineers.length > 0 ? "CIVIL_ENGINEER" : "COMPANY");

  // Form states
  const [recipientType, setRecipientType] = useState<"COMPANY" | "CIVIL_ENGINEER">("COMPANY");
  const [recipientEmployeeId, setRecipientEmployeeId] = useState("");
  const [amount, setAmount] = useState("");
  const [paymentMode, setPaymentMode] = useState("BANK_TRANSFER");
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [actionNotice, setActionNotice] = useState("");

  // Request form state
  const [reqTargetRole, setReqTargetRole] = useState(defaultTargetRole);
  const [reqAmount, setReqAmount] = useState("");
  const [reqPurpose, setReqPurpose] = useState("");
  const [reqDescription, setReqDescription] = useState("");
  const [reqDueDate, setReqDueDate] = useState("");

  const openRequestModal = () => {
    setError("");
    const role = (isAdmin || isAccounts || isCivilEngineer)
      ? "CLIENT"
      : (civilEngineers.length > 0 ? "CIVIL_ENGINEER" : "COMPANY");
    setReqTargetRole(role);
    setShowRequestModal(true);
  };

  const paymentRequests: PaymentRequest[] = detail?.paymentRequests ?? [];
  const clientPayments: ClientPayment[] = detail?.payments ?? [];
  const ownAccount = detail?.accounts?.find((a: any) => (a.holderEmployeeId || a.holder_employee_id) === user?.employeeId);
  const companyAccount = detail?.accounts?.find((a: any) => a.holderType === "COMPANY" || a.accountType === "COMPANY" || a.holder_type === "COMPANY");

  // Client requests targeted to client
  const clientFacingRequests = paymentRequests.filter(
    (r) => r.targetRole === "CLIENT" && (r.status === "PENDING" || r.status === "PARTIALLY_FULFILLED"),
  );

  // Payments pending confirmation by current user
  const pendingConfirmations = clientPayments.filter((p) => {
    if (p.status !== "PENDING_CONFIRMATION") return false;
    if (isAdmin || isAccounts) {
      return p.intendedRecipientType === "COMPANY";
    }
    if (isCivilEngineer) {
      return (
        p.intendedRecipientType === "CIVIL_ENGINEER" &&
        (!p.intendedRecipientEmployeeId || p.intendedRecipientEmployeeId === user?.employeeId)
      );
    }
    return false;
  });

  const handleDownloadProof = async (paymentId: string, fileName?: string | null) => {
    try {
      const res = await fetch(`${API_URL}/api/projects/${projectId}/payments/${paymentId}/proof`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Could not download proof");
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName || `payment-proof-${paymentId}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(err.message || "Failed to download receipt");
    }
  };

  const handleRecordPayment = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      let receiptR2Key: string | undefined = undefined;
      let receiptFileName: string | undefined = undefined;

      // Upload file first if selected
      if (selectedFile) {
        const formData = new FormData();
        formData.append("file", selectedFile);
        const uploadRes = await api<{ key: string; fileName: string }>(
          `/projects/${projectId}/payments/proof`,
          {
            method: "POST",
            body: formData,
          },
        );
        receiptR2Key = uploadRes.key;
        receiptFileName = uploadRes.fileName;
      }

      await api(`/projects/${projectId}/payments`, {
        method: "POST",
        body: JSON.stringify({
          amountPaise: rupeesToPaise(amount),
          paymentDate,
          paymentMode,
          transactionReference: reference,
          notes,
          intendedRecipientType: recipientType,
          intendedRecipientEmployeeId: recipientType === "CIVIL_ENGINEER" ? recipientEmployeeId || undefined : undefined,
          paymentRequestId: selectedRequestForPayment?.id || undefined,
          receiptR2Key,
          receiptFileName,
        }),
      });

      setActionNotice("Payment recorded successfully. Awaiting verification by the recipient.");
      setShowPayModal(false);
      setSelectedRequestForPayment(null);
      setAmount("");
      setReference("");
      setNotes("");
      setSelectedFile(null);
      onRefresh();
    } catch (err: any) {
      setError(err.message || "Failed to submit payment");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateRequest = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      await api(`/projects/${projectId}/payment-requests`, {
        method: "POST",
        body: JSON.stringify({
          targetRole: reqTargetRole,
          amountPaise: rupeesToPaise(reqAmount),
          purpose: reqPurpose.trim(),
          description: reqDescription.trim() || undefined,
          dueDate: reqDueDate || undefined,
          idempotencyKey: crypto.randomUUID(),
        }),
      });

      setActionNotice("Money request created successfully.");
      setShowRequestModal(false);
      setReqAmount("");
      setReqPurpose("");
      setReqDescription("");
      setReqDueDate("");
      onRefresh();
    } catch (err: any) {
      setError(err.message || "Failed to create money request");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPayment = async (
    paymentId: string,
    toCompany: boolean,
    intendedEmployeeId?: string | null,
  ) => {
    if (!confirm("Are you sure you have verified actual receipt of this payment?")) return;
    setError("");
    setSubmitting(true);

    try {
      let receivingAccountId = toCompany
        ? companyAccount?.id
        : (intendedEmployeeId
          ? detail?.accounts?.find((a: any) => (a.holderEmployeeId || a.holder_employee_id) === intendedEmployeeId)?.id
          : ownAccount?.id);

      if (!receivingAccountId && toCompany) {
        receivingAccountId = companyAccount?.id;
      }

      const confirmPayment = (reason:string,reconcileExcess = false) =>
        api<{isDuplicate?:boolean}>(`/projects/${projectId}/payments/${paymentId}/confirm`,{
          method:"POST",body:JSON.stringify({idempotencyKey:crypto.randomUUID(),receivingAccountId:receivingAccountId || undefined,
            reason,reconcileExcess}),
        });
      let result;
      try {
        result = await confirmPayment("Payment verified by authorized receiver");
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.code !== "RECEIPT_RECONCILIATION_REQUIRED") throw error;
        const reason = window.prompt("This receipt exceeds the request balance. Enter a reason to record it as an unallocated collection.");
        if (!reason?.trim()) throw error;
        result = await confirmPayment(reason.trim(),true);
      }
      setActionNotice(result.isDuplicate ? "This collection was already recorded." : "Payment confirmed.");
      onRefresh();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
      window.dispatchEvent(new Event("action-required-updated"));
    } catch (err: any) {
      setError(err.message || "Failed to confirm payment");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRejectPayment = async (paymentId: string) => {
    const reason = prompt("Enter reason for rejecting this payment submission:");
    if (!reason || !reason.trim()) return;
    setError("");
    setSubmitting(true);

    try {
      await api(`/projects/${projectId}/payments/${paymentId}/reject`, {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: reason.trim(),
        }),
      });

      setActionNotice("Payment submission rejected.");
      onRefresh();
      window.dispatchEvent(new Event("action-required-updated"));
    } catch (err: any) {
      setError(err.message || "Failed to reject payment");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelRequest = async (requestId: string) => {
    if (!confirm("Cancel this payment request?")) return;
    try {
      await api(`/projects/${projectId}/payment-requests/${requestId}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelled by requester" }),
      });
      setActionNotice("Payment request cancelled.");
      onRefresh();
    } catch (err: any) {
      setError(err.message || "Failed to cancel request");
    }
  };

  return (
    <div className="space-y-6">
      {error && <ErrorNotice message={error} />}
      {actionNotice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex justify-between items-center">
          <span>{actionNotice}</span>
          <button onClick={() => setActionNotice("")} className="text-emerald-700 hover:text-emerald-900 font-bold ml-2">×</button>
        </div>
      )}

      {/* Top Banner & Quick Actions */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-5 rounded-lg border border-stone-200">
        <div>
          <h2 className="text-lg font-semibold text-stone-900">Payments & Fund Requests</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* Client: Record Payment Button */}
          {canSubmitPayment && (
            <Button
              onClick={() => {
                setSelectedRequestForPayment(null);
                setShowPayModal(true);
              }}
            >
              <Send size={15} /> Record Payment
            </Button>
          )}

          {/* Internal: Request Money Button */}
          {canRequestFunds && (
            <Button onClick={openRequestModal}>
              <Plus size={15} /> Request Money
            </Button>
          )}

          {/* Civil Engineer / Admin: Record payment on behalf if permitted */}
          {!isClient && (isAdmin || isAccounts) && (
            <Button
              variant="secondary"
              onClick={() => {
                setSelectedRequestForPayment(null);
                setShowPayModal(true);
              }}
            >
              <FileCheck size={15} /> Record Client Payment
            </Button>
          )}
        </div>
      </div>

      {/* Pending Confirmations Alert Box for Receivers */}
      {pendingConfirmations.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/70 p-5">
          <div className="flex items-center gap-2 text-amber-900 font-semibold text-sm mb-3">
            <Clock size={17} className="text-amber-700" />
            <span>Action Required: {pendingConfirmations.length} Pending Client Payment(s) Awaiting Your Verification</span>
          </div>
          <div className="divide-y divide-amber-200/60 bg-white rounded-md border border-amber-200/80 overflow-hidden">
            {pendingConfirmations.map((payment) => {
              const isHighlighted = highlightedPaymentId === payment.id;
              return (
                <div
                  key={payment.id}
                  id={`payment-row-${payment.id}`}
                  className={cn(
                    "p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 transition-all",
                    isHighlighted && "bg-amber-100/90 ring-2 ring-amber-400 rounded-md"
                  )}
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-base font-bold text-stone-900">{formatCurrencyInr(payment.amountPaise)}</span>
                      <span className="text-xs px-2 py-0.5 rounded bg-stone-100 text-stone-700 font-medium">
                        {payment.paymentMode.replaceAll("_", " ")}
                      </span>
                      <span className="text-xs text-stone-500">Ref: {payment.transactionReference || "None"}</span>
                    </div>
                    <p className="text-xs text-stone-600">
                      Paid on {payment.paymentDate} · To:{" "}
                      <strong>
                        {payment.intendedRecipientType === "COMPANY" ? "Company Account" : "Civil Engineer Account"}
                      </strong>
                      {payment.notes && ` · "${payment.notes}"`}
                    </p>
                    {payment.receiptR2Key && (
                      <button
                        onClick={() => handleDownloadProof(payment.id, payment.receiptFileName)}
                        className="inline-flex items-center gap-1 text-xs text-blue-700 hover:underline pt-0.5"
                      >
                        <Download size={13} /> View Payment Receipt ({payment.receiptFileName || "attachment"})
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      variant="secondary"
                      disabled={busy || submitting}
                      onClick={() => handleRejectPayment(payment.id)}
                    >
                      Reject / Dispute
                    </Button>
                    <Button
                      disabled={busy || submitting}
                      onClick={() => handleConfirmPayment(payment.id, payment.intendedRecipientType === "COMPANY", payment.intendedRecipientEmployeeId)}
                    >
                      <CheckCircle2 size={15} /> Confirm Receipt
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Sub Tabs */}
      <div className="flex gap-2 border-b border-stone-200 pb-2">
        {canSeeRequests && <button
          onClick={() => setActiveSubTab("requests")}
          className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${activeSubTab === "requests" ? "bg-stone-900 text-white" : "text-stone-600 hover:bg-stone-100"
            }`}
        >
          Money Requests ({paymentRequests.length})
        </button>}
        {canSeeHistory && <button
          onClick={() => setActiveSubTab("payments")}
          className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${activeSubTab === "payments" ? "bg-stone-900 text-white" : "text-stone-600 hover:bg-stone-100"
            }`}
        >
          Client Payment Submissions ({clientPayments.length})
        </button>}
      </div>

      {/* 1. Money Requests Section */}
      {canSeeRequests && activeSubTab === "requests" && (
        <div className="space-y-4">
          {paymentRequests.length === 0 ? (
            <Card>
              <EmptyState title="No money requests" />
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {paymentRequests.map((req) => {
                const percentFulfilled = Math.min(100, Math.round((req.fulfilledAmountPaise / req.amountPaise) * 100));
                const remainingPaise = Math.max(0, req.amountPaise - req.fulfilledAmountPaise);
                const isPendingOrPartial = req.status === "PENDING" || req.status === "PARTIALLY_FULFILLED";

                return (
                  <Card key={req.id} className="p-5 flex flex-col justify-between">
                    <div className="space-y-3">
                      <div className="flex justify-between items-start gap-2">
                        <div>
                          <Badge value={req.status} />
                          <h3 className="text-base font-semibold text-stone-900 mt-1">{req.purpose}</h3>
                          <p className="text-xs text-stone-500">
                            Requested by: <strong>{req.requesterName || "Project Engineer"}</strong> → Target:{" "}
                            <strong>{req.targetRole.replaceAll("_", " ")}</strong>
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-base font-bold text-stone-900">{formatCurrencyInr(req.amountPaise)}</p>
                          {req.dueDate && <p className="text-[11px] text-stone-500">Due: {req.dueDate}</p>}
                        </div>
                      </div>

                      {req.description && (
                        <p className="text-xs text-stone-600 bg-stone-50 p-2.5 rounded border border-stone-100">
                          {req.description}
                        </p>
                      )}

                      {/* Fulfillment Progress */}
                      <div>
                        <div className="flex justify-between text-xs text-stone-600 mb-1">
                          <span>
                            Fulfilled: <strong>{formatCurrencyInr(req.fulfilledAmountPaise)}</strong>
                          </span>
                          <span>
                            Remaining: <strong>{formatCurrencyInr(remainingPaise)}</strong>
                          </span>
                        </div>
                        <div className="h-2 w-full bg-stone-100 rounded-full overflow-hidden border border-stone-200">
                          <div
                            className={`h-full ${percentFulfilled === 100 ? "bg-emerald-600" : "bg-blue-600"}`}
                            style={{ width: `${percentFulfilled}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Action buttons */}
                    <div className="mt-4 pt-3 border-t border-stone-100 flex items-center justify-between">
                      <span className="text-[11px] text-stone-400">
                        Raised {new Date(req.createdAt).toLocaleDateString("en-IN")}
                      </span>
                      <div className="flex gap-2">
                        {/* Client pay button */}
                        {canSubmitPayment && isPendingOrPartial && req.targetRole === "CLIENT" && (
                          <Button
                            onClick={() => {
                              setSelectedRequestForPayment(req);
                              setAmount(String(remainingPaise / 100));
                              setShowPayModal(true);
                            }}
                          >
                            <Send size={14} /> Pay ₹{remainingPaise / 100}
                          </Button>
                        )}

                        {/* Requester cancel button */}
                        {req.requesterUserId === user?.id && isPendingOrPartial && (
                          <Button
                            variant="secondary"
                            disabled={busy}
                            onClick={() => handleCancelRequest(req.id)}
                          >
                            Cancel Request
                          </Button>
                        )}
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2. Client Payment Submissions Table */}
      {canSeeHistory && (activeSubTab === "payments" || !canSeeRequests) && (
        <Card className="overflow-hidden">
          {clientPayments.length === 0 ? (
            <EmptyState title="No payments recorded" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-stone-50 border-b border-stone-200 text-stone-600 font-semibold uppercase tracking-wider">
                  <tr>
                    <th className="px-5 py-3.5">Date</th>
                    <th className="px-5 py-3.5">Amount</th>
                    <th className="px-5 py-3.5">Recipient</th>
                    <th className="px-5 py-3.5">Mode & Reference</th>
                    <th className="px-5 py-3.5">Receipt Proof</th>
                    <th className="px-5 py-3.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 font-medium text-stone-700">
                  {clientPayments.map((p) => (
                    <tr key={p.id} className="hover:bg-stone-50/50">
                      <td className="px-5 py-3.5 whitespace-nowrap text-stone-900">{p.paymentDate}</td>
                      <td className="px-5 py-3.5 font-bold text-stone-900 whitespace-nowrap">
                        {formatCurrencyInr(p.amountPaise)}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <span className="font-semibold text-stone-800">
                          {p.intendedRecipientType === "COMPANY" ? "Company Account" : "Civil Engineer Account"}
                        </span>
                        {p.recipientEmployeeName && (
                          <span className="block text-[11px] text-stone-500">{p.recipientEmployeeName}</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <span className="font-semibold text-stone-800">{p.paymentMode.replaceAll("_", " ")}</span>
                        {p.transactionReference && (
                          <span className="block text-[11px] text-stone-500 font-mono">
                            Ref: {p.transactionReference}
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        {p.receiptR2Key ? (
                          <button
                            onClick={() => handleDownloadProof(p.id, p.receiptFileName)}
                            className="inline-flex items-center gap-1 text-xs text-blue-700 hover:underline font-semibold"
                          >
                            <Download size={13} /> {p.receiptFileName || "View Proof"}
                          </button>
                        ) : (
                          <span className="text-stone-400 italic">None attached</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <Badge value={p.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Modal: Record / Send Payment */}
      {showPayModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/50 p-4 overflow-y-auto">
          <Card className="erp-modal-surface max-w-lg w-full p-6 space-y-4 my-8">
            <div className="flex justify-between items-center border-b border-stone-100 pb-3">
              <div>
                <h3 className="text-base font-semibold text-stone-900">Record Payment</h3>
              </div>
              <button
                onClick={() => setShowPayModal(false)}
                className="text-stone-400 hover:text-stone-700 text-lg font-bold"
              >
                ×
              </button>
            </div>

            {selectedRequestForPayment && (
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-md text-xs text-blue-900">
                Fulfilling request: <strong>{selectedRequestForPayment.purpose}</strong> (Remaining:{" "}
                <strong>
                  {formatCurrencyInr(selectedRequestForPayment.amountPaise - selectedRequestForPayment.fulfilledAmountPaise)}
                </strong>
                )
              </div>
            )}

            <form onSubmit={handleRecordPayment} className="space-y-4">
              {/* Receiving Party Selection */}
              <div>
                <label className="label">Intended Recipient Party *</label>
                <div className="grid grid-cols-2 gap-3 mt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setRecipientType("COMPANY");
                      setRecipientEmployeeId("");
                    }}
                    className={`p-3 text-left border rounded-md text-xs transition-colors ${recipientType === "COMPANY"
                      ? "border-stone-900 bg-stone-900 text-white font-semibold"
                      : "border-stone-300 bg-white text-stone-800 hover:bg-stone-50"
                      }`}
                  >
                    <p className="font-bold">{companyName}</p>
                    <p className={`text-[11px] mt-0.5 ${recipientType === "COMPANY" ? "text-stone-200" : "text-stone-500"}`}>
                      Direct to Company Project Account
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (civilEngineers.length === 0) return;
                      setRecipientType("CIVIL_ENGINEER");
                      setRecipientEmployeeId(civilEngineers[0].employeeId);
                    }}
                    disabled={civilEngineers.length === 0}
                    className={`p-3 text-left border rounded-md text-xs transition-colors ${civilEngineers.length === 0
                      ? "border-stone-200 bg-stone-100 text-stone-400 cursor-not-allowed opacity-60"
                      : recipientType === "CIVIL_ENGINEER"
                        ? "border-stone-900 bg-stone-900 text-white font-semibold"
                        : "border-stone-300 bg-white text-stone-800 hover:bg-stone-50"
                      }`}
                  >
                    <p className="font-bold">Civil Engineer</p>
                    <p className={`text-[11px] mt-0.5 ${recipientType === "CIVIL_ENGINEER" ? "text-stone-200" : "text-stone-500"}`}>
                      {civilEngineers.length === 0 ? "No engineer assigned" : "Direct to Assigned Engineer"}
                    </p>
                  </button>
                </div>
              </div>

              {recipientType === "CIVIL_ENGINEER" && civilEngineers.length > 0 && (
                <div>
                  <label className="label">Select Assigned Civil Engineer *</label>
                  <select
                    value={recipientEmployeeId}
                    onChange={(e) => setRecipientEmployeeId(e.target.value)}
                    className="field mt-1"
                    required
                  >
                    {civilEngineers.map((ce: any) => (
                      <option key={ce.employeeId} value={ce.employeeId}>
                        {ce.fullName} ({ce.designation || "Civil Engineer"})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Amount */}
              <div>
                <label className="label">Amount (₹) *</label>
                <Input
                  type="number"
                  min="1"
                  step="any"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="e.g. 50000"
                  required
                />
              </div>

              {/* Payment Mode & Date */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Payment Mode *</label>
                  <select
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value)}
                    className="field mt-1"
                  >
                    <option value="BANK_TRANSFER">Bank Transfer (NEFT/RTGS/IMPS)</option>
                    <option value="UPI">UPI</option>
                    <option value="CHEQUE">Cheque</option>
                    <option value="CASH">Cash</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>
                <div>
                  <label className="label">Payment Date *</label>
                  <Input
                    type="date"
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    required
                  />
                </div>
              </div>

              {/* Reference */}
              <div>
                <label className="label">Transaction Reference (UTR / UPI Ref / Cheque No.) *</label>
                <Input
                  type="text"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="e.g. UTR123456789"
                  required
                />
              </div>

              {/* Proof Attachment */}
              <div>
                <label className="label">Payment Receipt / Screenshot (Optional)</label>
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                  className="mt-1 block w-full text-xs text-stone-500 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-stone-100 file:text-stone-700 hover:file:bg-stone-200"
                />
              </div>

              {/* Notes */}
              <div>
                <label className="label">Notes / Remarks</label>
                <Input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional remarks"
                />
              </div>

              <div className="pt-3 border-t border-stone-100 flex justify-end gap-2">
                <Button variant="secondary" type="button" onClick={() => setShowPayModal(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? "Submitting…" : "Record Payment"}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* Modal: Create Money Request */}
      {showRequestModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/50 p-4 overflow-y-auto">
          <Card className="erp-modal-surface max-w-md w-full p-6 space-y-4 my-8">
            <div className="flex justify-between items-center border-b border-stone-100 pb-3">
              <div>
                <h3 className="text-base font-semibold text-stone-900">Request Project Funds</h3>
              </div>
              <button
                onClick={() => {
                  setShowRequestModal(false);
                  setError("");
                }}
                className="text-stone-400 hover:text-stone-700 text-lg font-bold"
              >
                ×
              </button>
            </div>

            {error && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-700">
                {error}
              </div>
            )}

            <div className="bg-stone-50 p-3 rounded-md border border-stone-200 text-xs">
              <span className="text-stone-500">Project: </span>
              <span className="font-semibold text-stone-800">
                {detail?.project?.name}
              </span>
            </div>

            {civilEngineers.length === 0 && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-800">
                No Civil Engineer is assigned to this project. Internal fund requests will be directed to Company Management.
              </div>
            )}

            <form onSubmit={handleCreateRequest} className="space-y-4">
              <div>
                <label className="label">Request Recipient Role *</label>
                <select
                  value={reqTargetRole}
                  onChange={(e) => setReqTargetRole(e.target.value)}
                  className="field mt-1"
                >
                  {(isAdmin || isAccounts || isCivilEngineer) && <option value="CLIENT">Client</option>}
                  <option value="COMPANY">Company / Management</option>
                  {civilEngineers.length > 0 && <option value="CIVIL_ENGINEER">Civil Engineer</option>}
                </select>
              </div>

              <div>
                <label className="label">Requested Amount (₹) *</label>
                <Input
                  type="number"
                  min="1"
                  step="any"
                  value={reqAmount}
                  onChange={(e) => setReqAmount(e.target.value)}
                  placeholder="e.g. 50000"
                  required
                />
              </div>

              <div>
                <label className="label">Purpose *</label>
                <Input
                  type="text"
                  value={reqPurpose}
                  onChange={(e) => setReqPurpose(e.target.value)}
                  placeholder="e.g. Stage 2 Material Purchase"
                  required
                />
              </div>

              <div>
                <label className="label">Required By Date (Optional)</label>
                <Input
                  type="date"
                  value={reqDueDate}
                  onChange={(e) => setReqDueDate(e.target.value)}
                />
              </div>

              <div>
                <label className="label">Detailed Remarks / Description</label>
                <textarea
                  value={reqDescription}
                  onChange={(e) => setReqDescription(e.target.value)}
                  className="field mt-1 h-20 text-xs py-2"
                  placeholder="Provide details on where these funds will be allocated..."
                />
              </div>

              <div className="pt-3 border-t border-stone-100 flex justify-end gap-2">
                <Button
                  variant="secondary"
                  type="button"
                  onClick={() => {
                    setShowRequestModal(false);
                    setError("");
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? "Creating…" : "Submit Request"}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}
