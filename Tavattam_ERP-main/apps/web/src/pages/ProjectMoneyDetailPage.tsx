import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  HandCoins,
  Plus,
  RefreshCw,
  Send,
  User,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  formatCurrencyInr,
  rupeesToPaise,
  type MoneyManagementProjectDetail,
} from "@tavattam/shared";
import { useAuth } from "../auth";
import { Badge, Button, Card, Dialog, EmptyState, ErrorNotice, Input } from "../components/ui";
import { api, API_URL } from "../lib/api";
import { formatDate } from "../lib/dates";

export function ProjectMoneyDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromDirectory = searchParams.get("from") === "directory";
  const moneyManagementPath = fromDirectory ? "/payments" : "/money-management";

  const [detail, setDetail] = useState<MoneyManagementProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const { user, plan } = useAuth();
  const [activeTab, setActiveTab] = useState<
    "contract" | "client_payments" | "employee_allocations" | "available_funds"
  >(() => fromDirectory || searchParams.get("tab") === "client_payments" ? "client_payments" : "contract");

  // Request Money modal states
  const [requestModalOpen, setRequestModalOpen] = useState(false);
  const [requestAmount, setRequestAmount] = useState("");
  const [requestPurpose, setRequestPurpose] = useState("");
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [requestError, setRequestError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");

  const canRequestMoney = Boolean(
    user &&
    user.role !== "CLIENT" &&
    (
      user.role === "SUPER_ADMIN" ||
      user.role === "ADMIN" ||
      user.role === "CIVIL_ENGINEER" ||
      user.role === "PROJECT_MANAGER" ||
      user.role === "ACCOUNTS" ||
      user.permissions?.includes("project_funds.request") ||
      user.permissions?.includes("payments.request")
    ) &&
    user.role !== "SITE_SUPERVISOR" &&
    user.role !== "SITE_ENGINEER"
  );

  const loadProjectDetail = async () => {
    if (!projectId) return;
    setError("");
    try {
      const data = await api<MoneyManagementProjectDetail>(
        `/money-management/projects/${projectId}`,
      );
      setDetail(data);
    } catch (err: any) {
      setError(err.message || "Failed to load project financial details");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadProjectDetail();
  }, [projectId]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadProjectDetail();
  };

  if (loading) {
    return (
      <div className="py-24 text-center text-stone-500">
        <RefreshCw className="mx-auto h-8 w-8 animate-spin text-stone-400" />
        <p className="mt-3 text-sm font-medium">Loading project financial details...</p>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-6">
        <Button
          variant="secondary"
          onClick={() => navigate(moneyManagementPath)}
          className="inline-flex items-center gap-2 text-xs"
        >
          <ArrowLeft size={14} />
          <span>Back to Money Management</span>
        </Button>
        <Card className="p-8 text-center">
          <ErrorNotice message={error || "Project not found or inaccessible"} />
          <div className="mt-4">
            <Button variant="secondary" onClick={handleRefresh}>
              Try Again
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const { project, client, contract, clientPayments, employeeAllocations, availableFunds } = detail;
  const canRecordClientPayment = Boolean(client.id && (user?.role === "OWNER" || user?.role === "ADMIN")
    && user.modules?.includes("projects") && plan?.features.includes("projects") && plan.features.includes("payments"));
  const paymentProgressPct = contract.agreedValuePaise > 0
    ? Math.min(100, Math.round((clientPayments.totalReceivedPaise / contract.agreedValuePaise) * 100))
    : 0;

  const totalPendingRequestsPaise = clientPayments.totalPendingRequestsPaise ?? (
    (clientPayments.paymentRequests ?? [])
      .filter((r) => r.status === "PENDING" || r.status === "PARTIALLY_FULFILLED")
      .reduce((sum, r) => sum + Math.max(0, r.amountPaise - (r.fulfilledAmountPaise || 0)), 0)
  );
  const maxRequestablePaise = Math.max(0, clientPayments.outstandingPaise - totalPendingRequestsPaise);

  const handleSendRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!projectId) return;
    setRequestError("");
    setSubmittingRequest(true);

    try {
      let parsedPaise: number;
      try {
        parsedPaise = rupeesToPaise(requestAmount);
      } catch {
        throw new Error("Please enter a valid rupee amount");
      }

      if (parsedPaise <= 0) {
        throw new Error("Request amount must be greater than zero");
      }

      if (parsedPaise > maxRequestablePaise) {
        throw new Error(
          `Requested amount (${formatCurrencyInr(parsedPaise)}) exceeds the maximum available request balance of ${formatCurrencyInr(maxRequestablePaise)}.`
        );
      }

      const purpose = requestPurpose.trim() || "Milestone Payment Request";

      await api(`/projects/${projectId}/payment-requests`, {
        method: "POST",
        body: JSON.stringify({
          targetRole: "CLIENT",
          amountPaise: parsedPaise,
          purpose,
          description: requestPurpose.trim(),
        }),
      });

      setRequestModalOpen(false);
      setRequestAmount("");
      setRequestPurpose("");
      setActionSuccess(`Payment request of ${formatCurrencyInr(parsedPaise)} sent successfully to client ${client.name}.`);
      await loadProjectDetail();
    } catch (err: any) {
      setRequestError(err?.message || "Failed to create payment request");
    } finally {
      setSubmittingRequest(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Breadcrumb & Action Row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Button
          variant="secondary"
          onClick={() => navigate(moneyManagementPath)}
          className="inline-flex items-center gap-2 self-start text-xs font-medium"
        >
          <ArrowLeft size={14} />
          <span>Back to Money Management</span>
        </Button>

        <div className="flex flex-wrap items-center gap-2">
          {!fromDirectory && canRequestMoney && (
            <Button
              onClick={() => {
                setRequestError("");
                setRequestModalOpen(true);
              }}
              className="flex items-center gap-1.5 text-xs font-semibold bg-[#345CF4] hover:bg-[#2347D6] text-white shadow-xs px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
            >
              <HandCoins size={14} />
              <span>Request Money</span>
            </Button>
          )}

          <Button
            variant="secondary"
            onClick={handleRefresh}
            disabled={refreshing}
            className="flex items-center gap-2 text-xs"
          >
            <RefreshCw size={14} className={refreshing ? "animate-spin text-stone-600" : "text-stone-500"} />
            <span>Refresh Details</span>
          </Button>
        </div>
      </div>

      {actionSuccess && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800 flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionSuccess("")}
            className="text-emerald-700 hover:text-emerald-900 transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Project Header Banner */}
      <Card className="p-6 bg-white border border-stone-200 shadow-xs">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl font-bold tracking-tight text-stone-900">{project.name}</h1>
              <Badge value={project.status} />
              {clientPayments.isOverpaid && <Badge value="OVERPAID" />}
            </div>
            <div className="mt-2 flex items-center gap-4 text-xs text-stone-600 flex-wrap">
              <span className="inline-flex items-center gap-1.5 font-medium text-stone-800">
                <User size={13} className="text-stone-500" />
                Client: {client.name}
              </span>
              {client.email && <span>• {client.email}</span>}
              {client.contactNumber && <span>• Phone: {client.contactNumber}</span>}
              {(!fromDirectory || project.createdAt) && <span>• Created: {formatDate(project.createdAt)}</span>}
            </div>
          </div>

          {!fromDirectory && <div className="md:text-right shrink-0">
            <span className="text-xs font-medium uppercase tracking-wider text-stone-500 block">Payment Progress</span>
            <div className="mt-1 flex items-center gap-2 md:justify-end">
              <span className="text-xl font-bold text-stone-900">{paymentProgressPct}%</span>
              <span className="text-xs text-stone-500">received</span>
            </div>
          </div>}
        </div>
      </Card>

      {/* 5 Project Summary Cards */}
      {!fromDirectory && <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {/* Agreed Contract Amount */}
        <Card className="flex flex-col justify-between p-4 bg-white border border-stone-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">Agreed Contract</span>
            <div className="rounded-md bg-stone-100 p-2 text-stone-700">
              <FileText size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-xl font-bold text-stone-900">
              {formatCurrencyInr(contract.agreedValuePaise)}
            </div>
            <p className="mt-1 text-xs text-stone-500">Total contractual agreed sum</p>
          </div>
        </Card>

        {/* Confirmed Received */}
        <Card className="flex flex-col justify-between p-4 bg-white border border-stone-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">Total Received</span>
            <div className="rounded-md bg-emerald-50 p-2 text-emerald-700">
              <CheckCircle2 size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-xl font-bold text-emerald-800">
              {formatCurrencyInr(clientPayments.totalReceivedPaise)}
            </div>
            <p className="mt-1 text-xs text-stone-500">{paymentProgressPct}% of agreed contract confirmed</p>
          </div>
        </Card>

        {/* Outstanding Amount */}
        <Card className="flex flex-col justify-between p-4 bg-white border border-stone-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">Outstanding Receivable</span>
            <div className="rounded-md bg-amber-50 p-2 text-amber-700">
              <Clock size={18} />
            </div>
          </div>
          <div className="mt-3">
            {clientPayments.isOverpaid ? (
              <div>
                <div className="text-xl font-bold text-purple-700">₹0</div>
                <p className="mt-1 text-xs text-purple-600 font-medium">
                  +{formatCurrencyInr(clientPayments.overpaymentPaise)} Overpaid
                </p>
              </div>
            ) : (
              <div>
                <div className="text-xl font-bold text-amber-900">
                  {formatCurrencyInr(clientPayments.outstandingPaise)}
                </div>
                <p className="mt-1 text-xs text-stone-500">Pending contractual balance</p>
              </div>
            )}
          </div>
        </Card>

        {/* Employee Funds Allocated */}
        <Card className="flex flex-col justify-between p-4 bg-white border border-stone-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">Employee Allocated</span>
            <div className="rounded-md bg-sky-50 p-2 text-sky-700">
              <Users size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-xl font-bold text-sky-900">
              {formatCurrencyInr(employeeAllocations.totalAllocatedPaise)}
            </div>
            <p className="mt-1 text-xs text-stone-500">
              Custody: {formatCurrencyInr(employeeAllocations.totalCustodyBalancePaise)}
            </p>
          </div>
        </Card>

        {/* Available Unallocated Funds */}
        <Card className="flex flex-col justify-between p-4 bg-white border border-stone-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">{availableFunds.usesCommonCompanyWallet ? "Company Wallet" : "Unallocated Funds"}</span>
            <div className="rounded-md bg-purple-50 p-2 text-purple-700">
              <Wallet size={18} />
            </div>
          </div>
          <div className="mt-3">
            <div className="text-xl font-bold text-purple-900">
              {formatCurrencyInr(availableFunds.usesCommonCompanyWallet ? availableFunds.availableForFutureTransfersPaise : availableFunds.companyAccountAvailablePaise)}
            </div>
            <p className="mt-1 text-xs text-stone-500">
              {availableFunds.usesCommonCompanyWallet ? "Shared across projects" : `Available for allocation ${formatCurrencyInr(availableFunds.availableForFutureTransfersPaise)}`}
            </p>
          </div>
        </Card>
      </div>}

      {/* Financial Details Tabs Container */}
      <Card className="p-0 overflow-hidden bg-white border border-stone-200">
        {/* Navigation Tabs Header */}
        {!fromDirectory && <div className="border-b border-stone-200 bg-stone-50/70 px-4 pt-3">
          <div className="flex items-center gap-1 overflow-x-auto text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveTab("contract")}
              className={`pb-3 px-4 border-b-2 font-medium transition-colors whitespace-nowrap ${
                activeTab === "contract"
                  ? "border-stone-900 text-stone-900 font-semibold"
                  : "border-transparent text-stone-500 hover:text-stone-700"
              }`}
            >
              Contract Details
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("client_payments")}
              className={`pb-3 px-4 border-b-2 font-medium transition-colors whitespace-nowrap ${
                activeTab === "client_payments"
                  ? "border-stone-900 text-stone-900 font-semibold"
                  : "border-transparent text-stone-500 hover:text-stone-700"
              }`}
            >
              Client Payments ({clientPayments.confirmedHistory.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("employee_allocations")}
              className={`pb-3 px-4 border-b-2 font-medium transition-colors whitespace-nowrap ${
                activeTab === "employee_allocations"
                  ? "border-stone-900 text-stone-900 font-semibold"
                  : "border-transparent text-stone-500 hover:text-stone-700"
              }`}
            >
              Employee Fund Allocations ({employeeAllocations.accounts.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("available_funds")}
              className={`pb-3 px-4 border-b-2 font-medium transition-colors whitespace-nowrap ${
                activeTab === "available_funds"
                  ? "border-stone-900 text-stone-900 font-semibold"
                  : "border-transparent text-stone-500 hover:text-stone-700"
              }`}
            >
              Available Funds
            </button>
          </div>
        </div>}

        {/* Tab Contents */}
        <div className={fromDirectory ? "p-3 sm:p-5" : "p-6"}>
          {/* TAB 1: CONTRACT DETAILS */}
          {activeTab === "contract" && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-lg bg-stone-50 p-4 border border-stone-200">
                  <span className="text-xs uppercase tracking-wider font-semibold text-stone-500">Agreed Contract Sum</span>
                  <div className="mt-1 text-2xl font-bold text-stone-900">
                    {formatCurrencyInr(contract.agreedValuePaise)}
                  </div>
                  <p className="mt-1 text-xs text-stone-500">Contractual construction agreement with client</p>
                </div>

                <div className="rounded-lg bg-stone-50 p-4 border border-stone-200">
                  <span className="text-xs uppercase tracking-wider font-semibold text-stone-500">Client Details</span>
                  <div className="mt-1 text-lg font-semibold text-stone-900">{client.name}</div>
                  <div className="text-xs text-stone-600 mt-0.5">{client.email || "No email provided"}</div>
                  {client.contactNumber && (
                    <div className="text-xs text-stone-500 mt-0.5">Phone: {client.contactNumber}</div>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-stone-200 divide-y divide-stone-200 text-sm bg-white">
                <div className="flex justify-between py-3 px-4">
                  <span className="text-stone-500">Project Lifecycle Status</span>
                  <Badge value={project.status} />
                </div>
                <div className="flex justify-between py-3 px-4">
                  <span className="text-stone-500">Site Location / Address</span>
                  <span className="font-medium text-stone-900 text-right max-w-sm">{project.address}</span>
                </div>
                <div className="flex justify-between py-3 px-4">
                  <span className="text-stone-500">Creation Date</span>
                  <span className="font-medium text-stone-900">{formatDate(project.createdAt)}</span>
                </div>
                {contract.clientBudgetPaise !== null && (
                  <div className="flex justify-between py-3 px-4">
                    <span className="text-stone-500">Client Indicated Budget</span>
                    <span className="font-medium text-stone-900">{formatCurrencyInr(contract.clientBudgetPaise!)}</span>
                  </div>
                )}
                {contract.estimatedCostPaise !== null && (
                  <div className="flex justify-between py-3 px-4">
                    <span className="text-stone-500">Estimated Construction Cost</span>
                    <span className="font-medium text-stone-900">{formatCurrencyInr(contract.estimatedCostPaise!)}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: CLIENT PAYMENTS */}
          {activeTab === "client_payments" && (
            <div className="space-y-6">
              <div className={`grid grid-cols-2 gap-2.5 ${fromDirectory ? "sm:grid-cols-3" : "sm:grid-cols-4"}`}>
                <div className="rounded-lg bg-stone-50 p-3 border border-stone-200">
                  <span className="text-xs text-stone-500">{fromDirectory ? "Total Project Value" : "Contract Sum"}</span>
                  <div className="text-base font-bold text-stone-900 mt-1">
                    {formatCurrencyInr(clientPayments.totalAgreedPaise)}
                  </div>
                </div>
                <div className="rounded-lg bg-emerald-50 p-3 border border-emerald-200">
                  <span className="text-xs text-emerald-700">{fromDirectory ? "Total Received" : "Confirmed Received"}</span>
                  <div className="text-base font-bold text-emerald-900 mt-1">
                    {formatCurrencyInr(clientPayments.totalReceivedPaise)}
                  </div>
                </div>
                <div className="rounded-lg bg-amber-50 p-3 border border-amber-200">
                  <span className="text-xs text-amber-700">{fromDirectory ? "Outstanding Amount" : "Outstanding Receivable"}</span>
                  <div className="text-base font-bold text-amber-900 mt-1">
                    {formatCurrencyInr(clientPayments.outstandingPaise)}
                  </div>
                </div>
                {!fromDirectory && <div className="rounded-lg bg-sky-50 p-3 border border-sky-200">
                  <span className="text-xs text-sky-700">Pending Review</span>
                  <div className="text-base font-bold text-sky-900 mt-1">
                    {formatCurrencyInr(clientPayments.totalPendingPaise)}
                  </div>
                </div>}
              </div>

              {fromDirectory && <div className="flex flex-wrap justify-end gap-2">
                {canRecordClientPayment && <Button onClick={() => navigate(`/projects/${encodeURIComponent(project.id)}?tab=payments&paymentAction=record`)}>
                  <Plus size={15} /> Record Client Payment
                </Button>}
                <Button variant="secondary" onClick={() => document.getElementById("confirmed-payment-history")?.scrollIntoView({ block: "start" })}>
                  <FileText size={15} /> Payment Statement
                </Button>
              </div>}

              {clientPayments.isOverpaid && (
                <div className="rounded-md border border-purple-200 bg-purple-50 p-3.5 text-xs text-purple-900 flex items-center gap-2">
                  <AlertCircle size={16} className="text-purple-600 shrink-0" />
                  <span>
                    <strong>Notice:</strong> Confirmed client receipts exceed agreed contract amount by{" "}
                    <strong>{formatCurrencyInr(clientPayments.overpaymentPaise)}</strong>.
                  </span>
                </div>
              )}

              {/* Client Payment Requests Section */}
              <div>
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
                    <HandCoins size={14} className="text-[#345CF4]" />
                    <span>Client Payment Requests ({(clientPayments.paymentRequests ?? []).length})</span>
                  </h3>
                  {canRequestMoney && (
                    <Button
                      onClick={() => {
                        setRequestError("");
                        setRequestModalOpen(true);
                      }}
                      className="h-7 px-2.5 text-xs bg-[#345CF4] hover:bg-[#2347D6] text-white font-medium"
                    >
                      <Plus size={12} className="mr-1" /> Request Money
                    </Button>
                  )}
                </div>

                {(clientPayments.paymentRequests ?? []).length === 0 ? (
                  <div className="rounded-md border border-dashed border-stone-200 p-6 text-center text-xs text-stone-400">
                    No payment requests have been issued to the client yet for this project.
                  </div>
                ) : (
                  <div className="rounded-md border border-stone-200 overflow-hidden">
                    <table className="w-full text-left text-xs text-stone-600">
                      <thead className="bg-stone-50 font-semibold uppercase tracking-wider text-stone-500 border-b border-stone-200">
                        <tr>
                          <th className="px-3.5 py-2.5">Date</th>
                          <th className="px-3.5 py-2.5">Purpose / Note</th>
                          <th className="px-3.5 py-2.5">Requested By</th>
                          <th className="px-3.5 py-2.5 text-right">Requested Amount</th>
                          <th className="px-3.5 py-2.5 text-right">Fulfilled</th>
                          <th className="px-3.5 py-2.5 text-center">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200 bg-white">
                        {(clientPayments.paymentRequests ?? []).map((req) => (
                          <tr key={req.id} className="hover:bg-stone-50/70 transition-colors">
                            <td className="px-3.5 py-2.5 whitespace-nowrap text-stone-900 font-medium">
                              {formatDate(req.createdAt)}
                            </td>
                            <td className="px-3.5 py-2.5">
                              <span className="font-semibold text-stone-900 block">{req.purpose}</span>
                              {req.description && (
                                <span className="text-[11px] text-stone-500 mt-0.5 block truncate max-w-xs">
                                  {req.description}
                                </span>
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 text-stone-600 whitespace-nowrap">
                              {req.requesterName || "Company Staff"}
                            </td>
                            <td className="px-3.5 py-2.5 text-right whitespace-nowrap font-bold text-stone-900">
                              {formatCurrencyInr(req.amountPaise)}
                            </td>
                            <td className="px-3.5 py-2.5 text-right whitespace-nowrap font-medium text-emerald-700">
                              {req.fulfilledAmountPaise > 0 ? formatCurrencyInr(req.fulfilledAmountPaise) : "—"}
                            </td>
                            <td className="px-3.5 py-2.5 text-center whitespace-nowrap">
                              <Badge value={req.status} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Pending Payment Submissions Section */}
              {clientPayments.pendingSubmissions.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-800 mb-2.5 flex items-center gap-1.5">
                    <Clock size={14} />
                    <span>Pending Payment Submissions ({clientPayments.pendingSubmissions.length})</span>
                  </h3>
                  <div className="rounded-md border border-amber-200 bg-amber-50/40 divide-y divide-amber-200 text-xs">
                    {clientPayments.pendingSubmissions.map((p) => (
                      <div key={p.id} className="p-3.5 flex items-center justify-between">
                        <div>
                          <div className="font-bold text-stone-900">{formatCurrencyInr(p.amountPaise)}</div>
                          <div className="text-stone-500 mt-0.5">
                            {p.paymentDate} • Mode: {p.paymentMode}{" "}
                            {p.transactionReference && `• Ref: ${p.transactionReference}`}
                          </div>
                          {p.notes && <div className="text-stone-600 italic mt-0.5">"{p.notes}"</div>}
                        </div>
                        <Badge value="PENDING_CONFIRMATION" />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Confirmed Payments Table */}
              <div id="confirmed-payment-history" className="scroll-mt-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500 mb-2.5">
                  Confirmed Payment History ({clientPayments.confirmedHistory.length})
                </h3>
                {clientPayments.confirmedHistory.length === 0 ? (
                  <div className="rounded-md border border-dashed border-stone-200 p-8 text-center text-xs text-stone-400">
                    No confirmed client payments recorded yet for this project.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-md border border-stone-200">
                    <table className="w-full text-left text-xs text-stone-600">
                      <thead className="bg-stone-50 font-semibold uppercase tracking-wider text-stone-500 border-b border-stone-200">
                        <tr>
                          <th className="px-3.5 py-2.5">Payment Date</th>
                          <th className="px-3.5 py-2.5 text-right">Amount</th>
                          <th className="px-3.5 py-2.5">Mode</th>
                          <th className="px-3.5 py-2.5">Reference</th>
                          <th className="px-3.5 py-2.5">Notes</th>
                          <th className="px-3.5 py-2.5 text-center">Receipt Proof</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200 bg-white">
                        {clientPayments.confirmedHistory.map((pay) => (
                          <tr key={pay.id} className="hover:bg-stone-50/70 transition-colors">
                            <td className="px-3.5 py-2.5 whitespace-nowrap font-medium text-stone-900">{pay.paymentDate}</td>
                            <td className="px-3.5 py-2.5 text-right whitespace-nowrap font-bold text-emerald-800">
                              {formatCurrencyInr(pay.amountPaise)}
                            </td>
                            <td className="px-3.5 py-2.5 whitespace-nowrap">{pay.paymentMode}</td>
                            <td className="px-3.5 py-2.5 text-stone-500">{pay.transactionReference || "—"}</td>
                            <td className="px-3.5 py-2.5 text-stone-500">{pay.notes || "—"}</td>
                            <td className="px-3.5 py-2.5 text-center">
                              {pay.receiptR2Key ? (
                                <a
                                  href={`${API_URL}/projects/${project.id}/payments/${pay.id}/proof`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-stone-700 hover:text-stone-900 underline inline-flex items-center gap-1 font-medium"
                                >
                                  <Download size={12} />
                                  <span>Download</span>
                                </a>
                              ) : (
                                <span className="text-stone-300">—</span>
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

          {/* TAB 3: EMPLOYEE FUND ALLOCATIONS */}
          {activeTab === "employee_allocations" && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-lg bg-sky-50 p-4 border border-sky-200">
                  <span className="text-xs font-semibold text-sky-800 uppercase tracking-wider">Total Funds Allocated</span>
                  <div className="text-2xl font-bold text-sky-900 mt-1">
                    {formatCurrencyInr(employeeAllocations.totalAllocatedPaise)}
                  </div>
                  <p className="text-xs text-sky-700 mt-0.5">Cumulative transfers confirmed to project staff</p>
                </div>
                <div className="rounded-lg bg-purple-50 p-4 border border-purple-200">
                  <span className="text-xs font-semibold text-purple-800 uppercase tracking-wider">Current Employee Custody</span>
                  <div className="text-2xl font-bold text-purple-900 mt-1">
                    {formatCurrencyInr(employeeAllocations.totalCustodyBalancePaise)}
                  </div>
                  <p className="text-xs text-purple-700 mt-0.5">Unspent balance currently in staff custody accounts</p>
                </div>
              </div>

              {/* Employee Custody Accounts List */}
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500 mb-2.5">
                  Active Employee Custody Accounts
                </h3>
                {employeeAllocations.accounts.length === 0 ? (
                  <div className="rounded-md border border-dashed border-stone-200 p-6 text-center text-xs text-stone-400">
                    No employee custody accounts assigned to this project yet.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {employeeAllocations.accounts.map((acc) => (
                      <div key={acc.id} className="rounded-lg border border-stone-200 p-3.5 bg-white shadow-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-sm text-stone-900">
                            {acc.employeeName || acc.name}
                          </span>
                          <span className="text-xs font-bold text-emerald-800">
                            {formatCurrencyInr(acc.availablePaise)}
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-center justify-between text-xs text-stone-500">
                          <span>Account: {acc.name}</span>
                          {acc.reservedPaise > 0 && (
                            <span className="text-amber-700 font-medium">Reserved: {formatCurrencyInr(acc.reservedPaise)}</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Fund Transfers History */}
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500 mb-2.5">
                  Fund Transfer History ({employeeAllocations.transfers.length})
                </h3>
                {employeeAllocations.transfers.length === 0 ? (
                  <div className="rounded-md border border-dashed border-stone-200 p-8 text-center text-xs text-stone-400">
                    No fund transfers recorded for this project yet.
                  </div>
                ) : (
                  <div className="rounded-md border border-stone-200 overflow-hidden">
                    <table className="w-full text-left text-xs text-stone-600">
                      <thead className="bg-stone-50 font-semibold uppercase tracking-wider text-stone-500 border-b border-stone-200">
                        <tr>
                          <th className="px-3.5 py-2.5">Transfer Date</th>
                          <th className="px-3.5 py-2.5">Recipient & Direction</th>
                          <th className="px-3.5 py-2.5 text-right">Amount</th>
                          <th className="px-3.5 py-2.5">Mode</th>
                          <th className="px-3.5 py-2.5 text-center">Status</th>
                          <th className="px-3.5 py-2.5">Reference</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200 bg-white">
                        {employeeAllocations.transfers.map((t) => (
                          <tr key={t.id} className="hover:bg-stone-50/70 transition-colors">
                            <td className="px-3.5 py-2.5 whitespace-nowrap font-medium text-stone-900">{t.transferDate}</td>
                            <td className="px-3.5 py-2.5">
                              <div className="font-semibold text-stone-900">{t.recipientName}</div>
                              <div className="text-[11px] text-stone-400">
                                {t.fromAccountName} → {t.toAccountName}
                              </div>
                            </td>
                            <td className="px-3.5 py-2.5 text-right whitespace-nowrap font-bold text-stone-900">
                              {formatCurrencyInr(t.amountPaise)}
                            </td>
                            <td className="px-3.5 py-2.5">{t.paymentMode}</td>
                            <td className="px-3.5 py-2.5 text-center">
                              <Badge value={t.status} />
                            </td>
                            <td className="px-3.5 py-2.5 text-stone-500">{t.reference || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Employee Fund Requests Foundation */}
              {employeeAllocations.fundRequests.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500 mb-2.5">
                    Employee Fund Requests ({employeeAllocations.fundRequests.length})
                  </h3>
                  <div className="rounded-md border border-stone-200 divide-y divide-stone-200 text-xs bg-white">
                    {employeeAllocations.fundRequests.map((req) => (
                      <div key={req.id} className="p-3.5 flex items-center justify-between">
                        <div>
                          <div className="font-semibold text-stone-900">
                            {req.requesterName} ({req.requesterDesignation || "Employee"})
                          </div>
                          <div className="text-stone-500 mt-0.5">
                            Requested: <strong className="text-stone-900">{formatCurrencyInr(req.requestedAmountPaise)}</strong>
                            {req.approvedAmountPaise && (
                              <span className="ml-2 text-emerald-800">
                                • Approved: {formatCurrencyInr(req.approvedAmountPaise)}
                              </span>
                            )}
                          </div>
                          <div className="text-stone-600 mt-0.5">Purpose: "{req.purpose}"</div>
                        </div>
                        <Badge value={req.status} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: AVAILABLE FUNDS */}
          {activeTab === "available_funds" && (
            <div className="space-y-6">
              <div className="rounded-lg bg-stone-50 p-5 border border-stone-200">
                <span className="text-xs uppercase tracking-wider font-semibold text-stone-500">
                  Available for Future Allocations
                </span>
                <div className="mt-1 text-3xl font-extrabold text-stone-900">
                  {formatCurrencyInr(availableFunds.availableForFutureTransfersPaise)}
                </div>
                <p className="mt-1.5 text-xs text-stone-500">
                  {availableFunds.usesCommonCompanyWallet ? "Available Company Wallet funds shared across projects." : "Available funds in this project account."}
                </p>
              </div>

              <div className="rounded-lg border border-stone-200 divide-y divide-stone-200 text-sm bg-white">
                <div className="flex justify-between py-3 px-4">
                  <span className="text-stone-600">Total Confirmed Client Receipts</span>
                  <span className="font-bold text-emerald-800">
                    {formatCurrencyInr(availableFunds.confirmedClientReceiptsPaise)}
                  </span>
                </div>
                <div className="flex justify-between py-3 px-4">
                  <span className="text-stone-600">{availableFunds.usesCommonCompanyWallet ? "Legacy project account available" : "Company Project Account Available Balance"}</span>
                  <span className="font-bold text-stone-900">
                    {formatCurrencyInr(availableFunds.companyAccountAvailablePaise)}
                  </span>
                </div>
                <div className="flex justify-between py-3 px-4">
                  <span className="text-stone-600">{availableFunds.usesCommonCompanyWallet ? "Legacy project account reserved" : "Company Project Account Reserved Balance"}</span>
                  <span className="font-bold text-amber-800">
                    {formatCurrencyInr(availableFunds.companyAccountReservedPaise)}
                  </span>
                </div>
                <div className="flex justify-between py-3 px-4">
                  <span className="text-stone-600">Pending Transfers (In-Transit)</span>
                  <span className="font-bold text-sky-800">
                    {formatCurrencyInr(availableFunds.pendingTransfersPaise)}
                  </span>
                </div>
                <div className="flex justify-between py-3 px-4 bg-stone-50 font-semibold">
                  <span className="text-stone-900">Net Available for New Transfers</span>
                  <span className="text-stone-900 font-bold">
                    {formatCurrencyInr(availableFunds.availableForFutureTransfersPaise)}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Request Money from Client Modal */}
      <Dialog
        open={requestModalOpen}
        title="Request Money from Client"
        onClose={() => {
          if (!submittingRequest) {
            setRequestModalOpen(false);
            setRequestError("");
          }
        }}
      >
        <form onSubmit={handleSendRequest} className="space-y-4">
          {requestError && <ErrorNotice message={requestError} />}

          {/* Existing Project Financial Summary */}
          <div className="rounded-xl border border-stone-200 bg-stone-50/80 p-3.5 space-y-2 text-xs">
            <div className="flex justify-between items-center">
              <span className="text-stone-500 font-medium">Project Name</span>
              <span className="font-bold text-stone-900 truncate max-w-[200px]">{project.name}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-stone-500 font-medium">Client</span>
              <span className="font-semibold text-stone-800 truncate max-w-[200px]">{client.name}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-stone-500 font-medium">Agreed Contract Value</span>
              <span className="font-semibold text-stone-900">{formatCurrencyInr(contract.agreedValuePaise)}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-stone-500 font-medium">Total Verified Payments Received</span>
              <span className="font-semibold text-emerald-700">{formatCurrencyInr(clientPayments.totalReceivedPaise)}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-stone-500 font-medium">Outstanding Contract Balance</span>
              <span className="font-bold text-amber-800">{formatCurrencyInr(clientPayments.outstandingPaise)}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-stone-500 font-medium">Amount Covered by Pending Requests</span>
              <span className="font-semibold text-sky-800">{formatCurrencyInr(totalPendingRequestsPaise)}</span>
            </div>
            <div className="pt-2 border-t border-stone-200 flex justify-between items-center">
              <span className="text-stone-700 font-bold">Available to Request</span>
              <span className={`font-bold text-sm ${maxRequestablePaise > 0 ? "text-[#345CF4]" : "text-stone-400"}`}>
                {formatCurrencyInr(maxRequestablePaise)}
              </span>
            </div>
          </div>

          {maxRequestablePaise <= 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              The outstanding contract balance for this project is either fully requested or settled. No further requests can be initiated at this time.
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Request Amount (₹) <span className="text-red-500">*</span>
                </label>
                <div className="relative mt-1">
                  <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-sm text-stone-400">
                    ₹
                  </span>
                  <Input
                    type="number"
                    step="any"
                    min="1"
                    max={maxRequestablePaise / 100}
                    placeholder={`e.g. 50000 (Max: ₹${(maxRequestablePaise / 100).toLocaleString("en-IN")})`}
                    className="pl-8"
                    required
                    value={requestAmount}
                    onChange={(e) => setRequestAmount(e.target.value)}
                    disabled={submittingRequest}
                  />
                </div>
                <p className="mt-1 text-[11px] text-stone-500">
                  Enter an amount up to {formatCurrencyInr(maxRequestablePaise)}.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Reason / Purpose <span className="text-stone-400 font-normal">(Optional)</span>
                </label>
                <Input
                  type="text"
                  placeholder="e.g. Second milestone payment, Plinth completion advance"
                  value={requestPurpose}
                  onChange={(e) => setRequestPurpose(e.target.value)}
                  className="mt-1 text-xs"
                  disabled={submittingRequest}
                />
              </div>
            </>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-stone-200">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setRequestModalOpen(false);
                setRequestError("");
              }}
              disabled={submittingRequest}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submittingRequest || maxRequestablePaise <= 0}
              className="text-xs bg-[#345CF4] hover:bg-[#2347D6] text-white"
            >
              {submittingRequest ? "Sending Request..." : "Send Request"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

