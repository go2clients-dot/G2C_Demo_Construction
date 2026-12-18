import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, CheckCircle2, Clock, Eye, RefreshCw, Search, XCircle } from "lucide-react";
import {
  formatCurrencyInr,
  type SimplePaymentRequestItem,
} from "@tavattam/shared";
import { useAuth } from "../auth";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Button, Card, Dialog, ErrorNotice } from "../components/ui";
import { MapLocationPicker } from "../components/MapLocationPicker";
import { api } from "../lib/api";
import { ImagePreviewLightbox } from "../components/StageCompletionRecords";

type Approval = {
  id: string;
  projectId: string;
  projectName: string;
  type: string;
  title: string;
  notes: string;
  status: string;
  date: string;
  approvalDate?: string | null;
  approvedBy?: string | null;
  approvalMethod?: "CLIENT" | "ADMIN_ON_BEHALF_OF_CLIENT" | null;
  contractValuePaise?: number | null;
  canApprove?: boolean | number;
  startingDate?: string | null;
  completionDate?: string | null;
  subStageName?: string | null;
  evidence?: Array<{ id: string; fileName: string; contentType: string; sizeBytes: number }>;
  stageNumber?: number;
  departmentName?: string;
  stageStartDate?: string | null;
  completedTasks?: number;
  totalWorkingDays?: number;
  clientRedoReason?: string | null;
  adminResponse?: string | null;
  redoResolved?: boolean;
  stageApprovalAllowed?: boolean;
  stageRedoAllowed?: boolean;
  requesterName?: string;
  requesterRole?: string;
  amountPaise?: number;
  paymentRequest?: SimplePaymentRequestItem;
};

const labels: Record<string, string> = {
  PROJECT_ACTIVATION: "Project Approval",
  INITIAL_PROJECT_APPROVAL: "Project Approval",
  DOCUMENT_APPROVAL: "Document Approval",
  CHANGE_REQUEST: "Change Request",
  STAGE_COMPLETION: "Stage Completion",
  PAYMENT: "Payment Verification",
};

type Tab = "project" | "stages" | "payments";
const tabs = [
  { id: "project", label: "Project Approval" },
  { id: "stages", label: "Stages" },
  { id: "payments", label: "Payments" },
] as const;
const isProjectApproval = (item: Approval) =>
  item.type === "PROJECT_ACTIVATION" ||
  item.type === "INITIAL_PROJECT_APPROVAL";
const isReturned = (status: string) =>
  ["REDO_REQUIRED", "RETURNED", "REJECTED", "REVISION_REQUESTED"].includes(status);
const isRedoRecord = (item: Pick<Approval, "type" | "status">) =>
  item.type === "STAGE_COMPLETION" && ["REDO_REQUIRED", "RETURNED"].includes(item.status);
const isRedoPending = (item: Pick<Approval, "type" | "status" | "redoResolved">) =>
  isRedoRecord(item) && !item.redoResolved;

export function ClientApprovalsPage() {
  const { user, hasPlanFeature } = useAuth();
  const navigate = useNavigate();
  const showPayments =
    hasPlanFeature("payments") &&
    Boolean(user?.permissions.includes("payments.read"));
  const [tab, setTab] = useState<Tab>("project");
  const [paymentItems, setPaymentItems] = useState<Approval[] | null>(null);
  const [paymentError, setPaymentError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [projectFilter, setProjectFilter] = useState("ALL");
  const [items, setItems] = useState<Approval[] | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<Approval | null>(null);
  const [saving, setSaving] = useState(false);
  const [decisionError, setDecisionError] = useState("");
  const [approvingProjectId, setApprovingProjectId] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState("");
  const [projectApprovalError, setProjectApprovalError] = useState("");
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  const [selectedPaymentRequest, setSelectedPaymentRequest] = useState<SimplePaymentRequestItem | null>(null);

  useEffect(() => {
    let active = true;
    setError("");
    api<{ items: Approval[] }>("/projects/client-approvals")
      .then((data) => {
        if (active) setItems(data.items);
      })
      .catch((caught) => {
        if (active)
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load approvals",
          );
      });
    return () => {
      active = false;
    };
  }, [revision]);

  useEffect(() => {
    if (tab !== "payments" || !showPayments || !user) return;
    let active = true;
    setPaymentItems(null);
    setPaymentError("");
    async function loadPayments() {
      const response = await api<{ items: SimplePaymentRequestItem[] }>("/payments/requests");
      if (!active) return;
      setPaymentItems(
        response.items
          .filter((request) => ["PENDING", "PARTIALLY_PAID", "AWAITING_VERIFICATION"].includes(request.status))
          .map((request) => ({
              id: request.id,
              projectId: request.projectId || "",
              projectName: request.projectName || "Project Payment",
              type: "PAYMENT",
              title: `${request.purpose || "Payment Request"} · ${formatCurrencyInr(request.amountPaise)}`,
              notes: request.notes || "",
              status: ["PENDING", "PARTIALLY_PAID", "AWAITING_VERIFICATION"].includes(request.status)
                ? "PENDING"
                : request.status,
              date: request.createdAt,
              subStageName: `${request.requesterName} (${request.requesterRole})`,
              requesterName: request.requesterName,
              requesterRole: request.requesterRole,
              amountPaise: request.amountPaise,
              paymentRequest: request,
            })),
      );
    }
    void loadPayments().catch((caught) => {
      if (active)
        setPaymentError(
          caught instanceof Error
            ? caught.message
            : "Unable to load your payments",
        );
    });
    return () => {
      active = false;
    };
  }, [tab, showPayments, user, revision]);

  async function decide(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || saving) return;
    const submitter = (event.nativeEvent as SubmitEvent)
      .submitter as HTMLButtonElement | null;
    const status = submitter?.value;
    if (status !== "APPROVED" && status !== "REDO_REQUIRED" && status !== "REJECTED") return;
    const notes = new FormData(event.currentTarget).get("notes");
    setSaving(true);
    setDecisionError("");
    try {
      if (selected.type === "STAGE_COMPLETION") {
        if (status === "REDO_REQUIRED" && String(notes || "").trim().length < 2) {
          throw new Error("A redo reason is required");
        }
        await api(`/site/reviews/stages/${selected.id}`, {
          method: "POST",
          body: JSON.stringify({
            decision: status === "APPROVED" ? "APPROVE" : "REDO",
            remarks: String(notes || "").trim() || "Approved by client",
            idempotencyKey: crypto.randomUUID(),
          }),
        });
      } else if (isProjectApproval(selected)) {
        if (status !== "APPROVED") return;
        await api(`/projects/${selected.projectId}/approve`, {
          method: "POST",
          body: JSON.stringify({
            idempotencyKey: crypto.randomUUID(),
            reason: String(notes || "").trim() || "Approved by client via Client Portal",
          }),
        });
      } else await api(
        `/projects/${selected.projectId}/approvals/${selected.id}/decision`,
        {
          method: "POST",
          body: JSON.stringify({
            status,
            notes,
            idempotencyKey: crypto.randomUUID(),
          }),
        },
      );
      setSelected(null);
      setItems(null);
      setRevision((value) => value + 1);
      window.dispatchEvent(new Event("action-required-updated"));
    } catch (caught) {
      setDecisionError(
        caught instanceof Error
          ? caught.message
          : "Unable to record the decision",
      );
    } finally {
      setSaving(false);
    }
  }

  async function approveProject(item: Approval) {
    if (approvingProjectId) return;
    setApprovingProjectId(item.projectId);
    setProjectApprovalError("");
    setSuccessMessage("");
    try {
      await api(`/projects/${item.projectId}/approve`, {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approved by client via Client Portal",
        }),
      });
      setSuccessMessage("Project approved successfully.");
      setItems((current) => current?.map((row) =>
        row.projectId === item.projectId && isProjectApproval(row)
          ? { ...row, status: "APPROVED", canApprove: false }
          : row,
      ) ?? current);
      setRevision((value) => value + 1);
      window.dispatchEvent(new Event("action-required-updated"));
    } catch (caught) {
      setProjectApprovalError(caught instanceof Error ? caught.message : "Unable to approve project");
    } finally {
      setApprovingProjectId(null);
    }
  }

  const projectItems = (items ?? []).filter((item) => item.type !== "STAGE_COMPLETION" && item.type !== "PAYMENT");
  const stageItems = (items ?? []).filter((item) => item.type === "STAGE_COMPLETION");
  const categories = {
    project: projectItems,
    stages: stageItems,
    payments: paymentItems ?? [],
  };
  const activeItems = categories[tab];
  const loadError = tab === "payments" ? paymentError : error;
  const loading =
    !loadError && (tab === "payments" ? paymentItems === null : items === null);
  const projects = new Map(
    activeItems.map((item) => [item.projectId, item.projectName]),
  );
  const term = search.trim().toLowerCase();
  const visible = activeItems.filter(
    (item) =>
      (statusFilter === "ALL" ||
        (statusFilter === "RETURNED"
          ? isReturned(item.status)
          : item.status === statusFilter)) &&
      (projectFilter === "ALL" || item.projectId === projectFilter) &&
      (!term ||
        [item.projectName, item.title, labels[item.type]].some((value) =>
          value?.toLowerCase().includes(term),
        )),
  );
  const summary = [
    {
      key: "PENDING",
      label: "Pending Approval",
      count: activeItems.filter((item) => item.status === "PENDING").length,
      description: "Requests awaiting action",
      icon: Clock,
      title: "text-amber-700",
      badge: "bg-amber-100 text-amber-700",
      amount: "text-amber-900",
      selected:
        "border-amber-400 bg-amber-50/60 shadow-sm ring-2 ring-amber-300",
      idle: "hover:border-amber-200 hover:bg-amber-50/20",
    },
    {
      key: "APPROVED",
      label: "Approved",
      count: activeItems.filter((item) => item.status === "APPROVED").length,
      description: "Completed approvals",
      icon: CheckCircle2,
      title: "text-emerald-700",
      badge: "bg-emerald-100 text-emerald-700",
      amount: "text-emerald-900",
      selected:
        "border-emerald-400 bg-emerald-50/60 shadow-sm ring-2 ring-emerald-300",
      idle: "hover:border-emerald-200 hover:bg-emerald-50/20",
    },
    {
      key: "RETURNED",
      label: tab === "stages" ? "Redo" : "Rejected",
      count: activeItems.filter((item) => tab === "stages" ? isRedoPending(item) : isReturned(item.status)).length,
      description: tab === "stages" ? "Stages requiring corrections" : "Rejected approval requests",
      icon: XCircle,
      title: "text-red-700",
      badge: "bg-red-100 text-red-700",
      amount: "text-red-900",
      selected: "border-red-400 bg-red-50/60 shadow-sm ring-2 ring-red-300",
      idle: "hover:border-red-200 hover:bg-red-50/20",
    },
  ];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#101C32]">
            Approvals
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Review requests and track decisions for your projects.
          </p>
        </div>
        <Button
          variant="secondary"
          disabled={loading}
          onClick={() => {
            setItems(null);
            setRevision((value) => value + 1);
            window.dispatchEvent(new Event("action-required-updated"));
          }}
          className="flex items-center gap-2 text-slate-700 bg-white hover:bg-slate-50"
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />{" "}
          Refresh
        </Button>
      </header>
      <nav
        aria-label="Approval categories"
        className="flex border-b border-slate-200 gap-8 overflow-x-auto"
      >
        {tabs
          .filter((item) => item.id !== "payments" || showPayments)
          .map((item) => {
            const active = tab === item.id;
            const pending = categories[item.id].filter(
              (row) => row.status === "PENDING",
            ).length;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setTab(item.id);
                  setStatusFilter("ALL");
                  setProjectFilter("ALL");
                  setSearch("");
                }}
                className={`pb-3.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${active ? "border-[#345CF4] text-[#345CF4]" : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"}`}
              >
                {item.label}
                {pending > 0 && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-bold ${active ? "bg-[#345CF4]/10 text-[#345CF4]" : "bg-slate-100 text-slate-600"}`}
                  >
                    {pending}
                  </span>
                )}
              </button>
            );
          })}
      </nav>
      {successMessage && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          {successMessage}
        </div>
      )}
      {projectApprovalError && <ErrorNotice message={projectApprovalError} />}
      {loadError && <ErrorNotice message={loadError} />}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {summary.map(
          ({
            key,
            label,
            count,
            description,
            icon: Icon,
            title,
            badge,
            amount,
            selected: activeStyle,
            idle,
          }) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              aria-pressed={statusFilter === key}
              className={`text-left transition-all p-5 rounded-2xl border ${statusFilter === key ? activeStyle : `border-slate-200 bg-white ${idle}`}`}
            >
              <div className="flex items-center justify-between">
                <span
                  className={`text-xs font-semibold tracking-wider uppercase ${title}`}
                >
                  {label}
                </span>
                <span className={`p-2 rounded-xl ${badge}`}>
                  <Icon size={18} aria-hidden="true" />
                </span>
              </div>
              <p className={`mt-3 text-3xl font-extrabold ${amount}`}>
                {loading || loadError ? "—" : count}
              </p>
              <p className={`mt-1 text-xs ${title}`}>{description}</p>
            </button>
          ),
        )}
      </div>
      <Card className="p-4 border border-slate-200">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="relative">
            <Search
              size={16}
              className="absolute left-3 top-3 text-slate-400"
              aria-hidden="true"
            />
            <input
              aria-label="Search approvals"
              placeholder="Search approvals..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="field h-10 w-full pl-9 text-sm"
            />
          </label>
          <select
            aria-label="Approval status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="field h-10 w-full text-sm"
          >
            <option value="ALL">All Statuses</option>
            <option value="PENDING">Pending</option>
            <option value="APPROVED">Approved</option>
            <option value="RETURNED">{tab === "stages" ? "Redo" : "Rejected"}</option>
          </select>
          <select
            aria-label="Project"
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="field h-10 w-full text-sm"
          >
            <option value="ALL">All Projects</option>
            {[...projects].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
      </Card>
      <Card className="overflow-hidden border border-slate-200">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50/80 font-semibold text-slate-700">
              <tr>
                {[
                  "Project Name",
                  ...(tab === "project" ? [] : ["Approval Type"]),
                  tab === "project" ? "Contract Value" : "Stage / Item",
                  "Submission Date",
                  ...(tab === "project" ? ["Approval Date"] : []),
                  "Status",
                  ...(tab === "project" ? ["Approved By"] : []),
                  "Actions",
                ].map((label) => (
                  <th
                    key={label}
                    scope="col"
                    className={`px-4 py-3.5 ${label === "Actions" ? "text-right" : ""}`}
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {(loading || loadError || !visible.length) && (
                <tr>
                  <td colSpan={tab === "project" ? 7 : 6} className="py-12 text-center text-slate-500">
                    {loading
                      ? "Loading approval records…"
                      : loadError
                        ? "Approval records are unavailable."
                        : "No approval requests match your filters."}
                  </td>
                </tr>
              )}
              {!loading &&
                !loadError &&
                visible.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/50">
                    <td className="px-4 py-4 font-semibold">
                      {item.projectName}
                    </td>
                    {tab !== "project" && <td className="px-4 py-4">{labels[item.type]}</td>}
                    <td className="px-4 py-4">
                      {tab === "project"
                        ? formatCurrencyInr(Number(item.contractValuePaise ?? 0))
                        : item.title === item.type
                          ? labels[item.type]
                          : (
                            <div>
                              <div>{item.title}</div>
                              {tab === "payments" && item.subStageName && (
                                <div className="mt-1 text-xs text-slate-500">Requester: {item.subStageName}</div>
                              )}
                            </div>
                          )}
                    </td>
                    <td className="px-4 py-4 whitespace-nowrap">
                      {tab === "payments" && formatApprovalTimestamp(item.date)
                        ? `${formatApprovalTimestamp(item.date)!.date} ${formatApprovalTimestamp(item.date)!.time}`
                        : item.date.slice(0, 10)}
                    </td>
                    {tab === "project" && (
                      <td className="px-4 py-4 whitespace-nowrap">
                        {item.approvalDate ? item.approvalDate.slice(0, 10) : "—"}
                      </td>
                    )}
                    <td className="px-4 py-4">
                      <span
                        className={`whitespace-nowrap rounded-full px-2 py-1 font-semibold ${item.status === "APPROVED" ? "bg-emerald-50 text-emerald-700" : tab === "stages" && isRedoRecord(item) ? (item.redoResolved ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700") : isReturned(item.status) ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"}`}
                      >
                        {tab === "stages" && isRedoRecord(item) ? (item.redoResolved ? "Redo Completed" : "Redo Pending") : isReturned(item.status) ? "Rejected" : item.status.replaceAll("_", " ")}
                      </span>
                    </td>
                    {tab === "project" && (
                      <td className="px-4 py-4 text-slate-700">
                        {item.status === "PENDING" ? (
                          <span>—</span>
                        ) : item.approvalMethod === "CLIENT" ? (
                          <span className="font-normal text-slate-900">Client</span>
                        ) : item.approvalMethod === "ADMIN_ON_BEHALF_OF_CLIENT" ? (
                          <span className="font-normal text-slate-900">Administrator</span>
                        ) : (
                          <span className="text-slate-500">Not recorded</span>
                        )}
                      </td>
                    )}
                    <td className="px-4 py-4 text-right whitespace-nowrap">
                      {item.type === "PAYMENT" ? (
                        <div className="inline-flex items-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => setSelectedPaymentRequest(item.paymentRequest ?? null)}
                          >
                            <Eye size={14} aria-hidden="true" /> View Details
                          </Button>
                          <Button
                            type="button"
                            disabled={!item.paymentRequest || !["PENDING", "PARTIALLY_PAID"].includes(item.paymentRequest.status) || item.paymentRequest.availableToPayPaise === 0}
                            onClick={() => item.paymentRequest && navigate(`/payments?tab=requests&requestId=${encodeURIComponent(item.paymentRequest.id)}`)}
                          >
                            Pay Now
                          </Button>
                        </div>
                      ) : isProjectApproval(item) ? (
                        <div className="inline-flex flex-col items-end gap-1">
                          <div className="inline-flex items-center gap-2">
                          <Link
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#345CF4]/25 text-[#345CF4] transition-colors hover:bg-[#345CF4]/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30"
                            to={`/approvals/projects/${item.projectId}`}
                            title="View Project Details"
                            aria-label={`View Project Details for ${item.projectName}`}
                          >
                            <Eye size={16} aria-hidden="true" />
                          </Link>
                          {item.status === "PENDING" && (
                            <Button
                              type="button"
                              disabled={!Boolean(item.canApprove) || approvingProjectId === item.projectId}
                              onClick={() => void approveProject(item)}
                            >
                              {approvingProjectId === item.projectId ? "Approving..." : "Approve Project"}
                            </Button>
                          )}
                          </div>
                        </div>
                      ) : (
                        <Button
                          variant="secondary"
                          disabled={item.status !== "PENDING"}
                          onClick={() => {
                            setDecisionError("");
                            setSelected(item);
                          }}
                        >
                          Review
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </Card>
      {selectedPaymentRequest && (
        <Dialog
          open
          title="Payment Request Details"
          onClose={() => setSelectedPaymentRequest(null)}
        >
          <div className="space-y-3 text-sm text-slate-700">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div><span className="font-semibold text-slate-900">Requester:</span> {selectedPaymentRequest.requesterName} ({selectedPaymentRequest.requesterRole})</div>
              <div><span className="font-semibold text-slate-900">Project:</span> {selectedPaymentRequest.projectName || "Project"}</div>
              <div><span className="font-semibold text-slate-900">Amount:</span> {formatCurrencyInr(selectedPaymentRequest.amountPaise)}</div>
              <div><span className="font-semibold text-slate-900">Date &amp; time:</span> {(() => {
                const timestamp = formatApprovalTimestamp(selectedPaymentRequest.createdAt);
                return timestamp ? `${timestamp.date} ${timestamp.time}` : selectedPaymentRequest.createdAt;
              })()}</div>
              <div><span className="font-semibold text-slate-900">Status:</span> {selectedPaymentRequest.status.replaceAll("_", " ")}</div>
            </div>
            {selectedPaymentRequest.purpose && <p><span className="font-semibold text-slate-900">Purpose:</span> {selectedPaymentRequest.purpose}</p>}
            {selectedPaymentRequest.notes && <p className="whitespace-pre-wrap"><span className="font-semibold text-slate-900">Notes:</span> {selectedPaymentRequest.notes}</p>}
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <Button type="button" variant="secondary" onClick={() => setSelectedPaymentRequest(null)}>Close</Button>
              <Button
                type="button"
                disabled={!['PENDING', 'PARTIALLY_PAID'].includes(selectedPaymentRequest.status) || selectedPaymentRequest.availableToPayPaise === 0}
                onClick={() => {
                  navigate(`/payments?tab=requests&requestId=${encodeURIComponent(selectedPaymentRequest.id)}`);
                  setSelectedPaymentRequest(null);
                }}
              >
                Pay Now
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {selected && (
        <Dialog
          open
          title={labels[selected.type] ?? "Approval Request"}
          onClose={() => {
            if (!saving) setSelected(null);
          }}
        >
          <form className="space-y-4" onSubmit={decide}>
            <p className="font-semibold text-slate-900">
              {selected.projectName}
            </p>
            <p className="whitespace-pre-wrap text-sm text-slate-700">
              {selected.notes}
            </p>
            {selected.type === "STAGE_COMPLETION" && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 space-y-2">
                <div><strong>Department:</strong> {selected.departmentName || "General"}</div>
                <div><strong>Stage:</strong> {selected.stageNumber ? `Stage ${selected.stageNumber}: ` : ""}{selected.title}{selected.subStageName ? ` / ${selected.subStageName}` : ""}</div>
                <div><strong>Stage start date:</strong> {(selected.stageStartDate || selected.startingDate)?.slice(0, 10) || "Not specified"}</div>
                <div><strong>Completion request date:</strong> {selected.date?.slice(0, 10) || "Not specified"}</div>
                <div><strong>Total working days:</strong> {selected.totalWorkingDays ?? 0}</div>
                <div><strong>Total completed tasks:</strong> {selected.completedTasks ?? 0}</div>
                <div><strong>Completion notes:</strong> {selected.notes || "None"}</div>
                {selected.adminResponse && selected.status === "PENDING" && <div className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-rose-800"><strong>Admin response:</strong> {selected.adminResponse}</div>}
                {Boolean(selected.evidence?.length) && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {selected.evidence?.map((photo) => (
                      <a key={photo.id} href={`/api/projects/client-stage-approvals/${selected.id}/evidence/${photo.id}`} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                        <img src={`/api/projects/client-stage-approvals/${selected.id}/evidence/${photo.id}`} alt={photo.fileName} className="h-28 w-full object-cover" />
                        <span className="block truncate px-2 py-1.5">{photo.fileName}</span>
                      </a>
                    ))}
                  </div>
                )}
                <Button type="button" variant="secondary" disabled={!selected.evidence?.length} onClick={() => setGalleryIndex(0)}>View Stage Gallery</Button>
              </div>
            )}
            <Link
              className="text-sm font-semibold text-blue-700"
              to={`/projects/${selected.projectId}`}
            >
              View project details
            </Link>
            {decisionError && <ErrorNotice message={decisionError} />}
            {selected.status === "PENDING" && (
              <>
                {!isProjectApproval(selected) && (
                  <label className="block text-sm font-medium">
                    Decision notes
                    <textarea
                      className="mt-1 block w-full rounded-lg border border-slate-300 p-2"
                      name="notes"
                      required
                      minLength={2}
                      maxLength={2000}
                    />
                  </label>
                )}
                <div className="flex justify-end gap-2">
                  {!isProjectApproval(selected) && (selected.type !== "STAGE_COMPLETION" || selected.stageRedoAllowed !== false) && (
                    <Button
                      variant="secondary"
                      className="border border-rose-500 bg-white text-rose-700 hover:bg-rose-50"
                      type="submit"
                      value={selected.type === "STAGE_COMPLETION" ? "REDO_REQUIRED" : "REJECTED"}
                      disabled={saving}
                    >
                      {selected.type === "STAGE_COMPLETION" ? "Redo" : "Reject"}
                    </Button>
                  )}
                  {(isProjectApproval(selected) ? Boolean(selected.canApprove) : selected.stageApprovalAllowed === true) && (
                    <Button className="bg-emerald-600 text-white hover:bg-emerald-700" type="submit" value="APPROVED" disabled={saving}>
                      {isProjectApproval(selected) ? "Approve Project" : "Approve"}
                    </Button>
                  )}
                </div>
              </>
            )}
          </form>
        </Dialog>
      )}
      <ImagePreviewLightbox lightboxState={galleryIndex === null || !selected?.evidence?.length ? null : { urls: selected.evidence.map((photo) => `/api/projects/client-stage-approvals/${selected.id}/evidence/${photo.id}`), index: galleryIndex, details: selected.evidence.map((photo) => ({ contentType: photo.contentType, fileName: photo.fileName })) }} onClose={() => setGalleryIndex(null)} onPrev={() => setGalleryIndex((value) => value === null ? null : Math.max(0, value - 1))} onNext={() => setGalleryIndex((value) => value === null ? null : Math.min((selected?.evidence?.length ?? 1) - 1, value + 1))} />
    </div>
  );
}

type ApprovalReviewDetail = {
  project: {
    id: string;
    name: string;
    project_type?: string;
    projectType?: string;
    address?: string;
    client_requirements?: string;
    clientRequirements?: string;
    agreed_value_paise?: number;
    agreedValuePaise?: number;
    expected_start_date?: string | null;
    expectedStartDate?: string | null;
    expected_completion_date?: string | null;
    expectedCompletionDate?: string | null;
    siteLatitude?: number | null;
    siteLongitude?: number | null;
    client_name?: string;
    client_email?: string;
    client_contact?: string;
    departments?: Array<{ departmentId: string; departmentName: string }>;
  };
  assignments: Array<{ id: string; fullName: string; departmentName?: string | null }>;
  stages: Array<{ id: string; name: string; sequence: number }>;
  stageDepartments?: Array<{ stageId: string; departmentId: string; departmentName: string }>;
};

function ReviewValue({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2" : ""}>
      <dt className="text-xs font-normal text-slate-500">{label}</dt>
      <dd className="mt-1 text-sm font-normal text-slate-900">{value || "Not provided"}</dd>
    </div>
  );
}

function formatApprovalTimestamp(value: string | null | undefined) {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(" ", "T")}Z`
    : value;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return null;
  return {
    date: new Intl.DateTimeFormat("en-GB", {
      day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Asia/Kolkata",
    }).format(date).replaceAll("/", "-"),
    time: new Intl.DateTimeFormat("en-US", {
      hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata",
    }).format(date),
  };
}

export function ClientProjectApprovalReviewPage() {
  const { projectId = "" } = useParams();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<ApprovalReviewDetail | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [approving, setApproving] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    Promise.all([
      api<ApprovalReviewDetail>(`/projects/${projectId}`),
      api<{ items: Approval[] }>("/projects/client-approvals"),
    ]).then(([projectDetail, approvals]) => {
      if (!active) return;
      setDetail(projectDetail);
      setApproval(approvals.items.find((item) => item.projectId === projectId && isProjectApproval(item)) ?? null);
    }).catch((caught) => {
      if (active) setError(caught instanceof Error ? caught.message : "Unable to load project approval details");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [projectId]);

  const approve = async () => {
    if (!approval || !Boolean(approval.canApprove) || approving) return;
    setApproving(true);
    setError("");
    try {
      await api(`/projects/${projectId}/approve`, {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approved by client via Client Portal",
        }),
      });
      window.dispatchEvent(new Event("action-required-updated"));
      navigate(`/projects/${projectId}`, { replace: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to approve project");
    } finally {
      setApproving(false);
    }
  };

  if (loading) return <p className="p-8 text-sm text-slate-500">Loading project review...</p>;
  if (error && !detail) return <ErrorNotice message={error} />;
  if (!detail) return <ErrorNotice message="Project details are unavailable." />;

  const project = detail.project;
  const stageDepartmentRows = detail.stageDepartments ?? [];
  const departmentGroups = (project.departments ?? []).map((department) => ({
    ...department,
    stages: detail.stages.filter((stage) =>
      stageDepartmentRows.some((row) => row.stageId === stage.id && row.departmentId === department.departmentId),
    ),
  })).filter((group) => group.stages.length > 0);
  const ungroupedStages = detail.stages.filter((stage) => !stageDepartmentRows.some((row) => row.stageId === stage.id));
  const departments = (project.departments ?? []).map((item) => item.departmentName).join(", ") || "Not provided";
  const employees = detail.assignments.map((item) => item.fullName).join(", ") || "Not provided";
  const latitude = project.siteLatitude ?? null;
  const longitude = project.siteLongitude ?? null;
  const canApprove = approval?.status === "PENDING" && Boolean(approval.canApprove);
  const approvalTimestamp = formatApprovalTimestamp(approval?.approvalDate);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4">
      <Button type="button" variant="secondary" className="inline-flex items-center gap-2" onClick={() => navigate("/approvals")}>
        <ArrowLeft size={15} /> Back to Approvals
      </Button>

      <Card className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
        <div className="space-y-7 font-sans">
          <section className="space-y-4">
            <h1 className="text-lg font-semibold text-slate-900">Project Approval Review</h1>
            {approval?.status === "APPROVED" && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                <h2 className="text-sm font-medium text-emerald-900">Approval Details</h2>
                <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
                  <div>
                    <dt className="text-xs text-emerald-700">Approval Status</dt>
                    <dd className="mt-1"><span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-700">Approved</span></dd>
                  </div>
                  <ReviewValue label="Approved By" value={approval.approvedBy || "Not recorded"} />
                  <ReviewValue label="Approval Date" value={approvalTimestamp?.date || "Not recorded"} />
                  <ReviewValue label="Approval Time" value={approvalTimestamp ? `${approvalTimestamp.time} IST` : "Not recorded"} />
                  <ReviewValue
                    label="Approval Method"
                    value={approval.approvalMethod === "CLIENT"
                      ? "Approved by Client"
                      : approval.approvalMethod === "ADMIN_ON_BEHALF_OF_CLIENT"
                        ? "Approved on Behalf of Client"
                        : "Not recorded"}
                  />
                </dl>
              </div>
            )}
            <h2 className="text-sm font-medium text-slate-900">Project Details</h2>
            <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
              <ReviewValue label="Project Name" value={project.name} />
              <ReviewValue label="Project Type" value={project.projectType ?? project.project_type ?? "Not provided"} />
              <ReviewValue label="Site Address" value={project.address ?? "Not provided"} wide />
              <ReviewValue label="Agreed Project Value" value={formatCurrencyInr(Number(project.agreedValuePaise ?? project.agreed_value_paise ?? 0))} />
              <ReviewValue label="Expected Start Date" value={project.expectedStartDate ?? project.expected_start_date ?? "Not provided"} />
              <ReviewValue label="Expected Completion Date" value={project.expectedCompletionDate ?? project.expected_completion_date ?? "Not provided"} />
              <ReviewValue label="Client Requirements" value={(project.clientRequirements ?? project.client_requirements)?.trim() || "Not provided"} wide />
            </dl>
            <div>
              <p className="mb-2 text-xs font-normal text-slate-500">Project Location</p>
              <div className="pointer-events-none h-64 overflow-hidden rounded-xl border border-slate-200">
                <MapLocationPicker latitude={latitude} longitude={longitude} disabled onConfirm={() => undefined} />
              </div>
            </div>
          </section>

          <section className="space-y-4 border-t border-slate-200 pt-6">
            <h2 className="text-sm font-medium text-slate-900">Departments &amp; Team</h2>
            <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
              <ReviewValue label="Assigned Departments" value={departments} />
              <ReviewValue label="Assigned Employees" value={employees} />
            </dl>
          </section>

          <section className="space-y-4 border-t border-slate-200 pt-6">
            <h2 className="text-sm font-medium text-slate-900">Construction Stages</h2>
            <div className="space-y-4">
              {departmentGroups.map((group) => (
                <div key={group.departmentId}>
                  <p className="text-xs font-normal text-slate-500">{group.departmentName}</p>
                  <p className="mt-1 text-sm font-normal text-slate-900">{group.stages.map((stage) => stage.name).join(", ")}</p>
                </div>
              ))}
              {ungroupedStages.length > 0 && (
                <div>
                  <p className="text-xs font-normal text-slate-500">Other</p>
                  <p className="mt-1 text-sm font-normal text-slate-900">{ungroupedStages.map((stage) => stage.name).join(", ")}</p>
                </div>
              )}
              {!detail.stages.length && <p className="text-sm text-slate-900">Not provided</p>}
            </div>
          </section>

          <section className="space-y-4 border-t border-slate-200 pt-6">
            <h2 className="text-sm font-medium text-slate-900">Client Details</h2>
            <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
              <ReviewValue label="Client Name" value={project.client_name ?? "Not provided"} />
              <ReviewValue label="Email Address" value={project.client_email ?? "Not provided"} />
              <ReviewValue label="Contact Number" value={project.client_contact ?? "Not provided"} />
            </dl>
          </section>

          {error && <ErrorNotice message={error} />}
          <div className="flex flex-col-reverse gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:items-center sm:justify-between">
            <Button type="button" variant="secondary" onClick={() => navigate("/approvals")}>Back</Button>
            {approval?.status === "PENDING" && (
              <div className="flex flex-col items-end gap-1.5">
                <Button type="button" disabled={!canApprove || approving} onClick={() => void approve()}>
                  {approving ? "Approving..." : "Approve Project"}
                </Button>
              </div>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
