import {
  AlertCircle,
  ArrowLeft,
  ArrowUpDown,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileText,
  Filter,
  HardHat,
  Image as ImageIcon,
  IndianRupee,
  Mail,
  MapPin,
  PauseCircle,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  formatCurrencyInr,
  formatInr,
  type DateRangePreset,
} from "@tavattam/shared";
import { Badge, Button, Card, Dialog, EmptyState, ErrorNotice, Input } from "../components/ui";
import { useBranding } from "../branding";
import { API_URL, api } from "../lib/api";
import { cn } from "../lib/utils";
import { RedoHistoryAccordion } from "../components/RedoHistoryAccordion";
import { ImagePreviewLightbox, ProductImageGallery } from "../components/StageCompletionRecords";

interface ClientProjectListItem {
  id: string;
  projectCode: string;
  name: string;
  projectType: string;
  address: string;
  status: string;
  agreedValuePaise?: number;
  expectedStartDate: string | null;
  expectedCompletionDate: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  receivedPaise?: number;
  spentPaise: number;
  balancePaise?: number;
  hasPendingApproval: boolean;
  pendingClientApprovalsCount: number;
  isOverdue: boolean;
  capabilities?: Record<string, boolean>;
}

interface OverviewStats {
  totalProjects: number;
  inProgress: number;
  completed: number;
  needApproval: number;
  onHold: number;
  overdue: number;
}

interface ProjectListResponse {
  items: ClientProjectListItem[];
  totalItems: number;
  totalPages: number;
  page: number;
  pageSize: number;
}

interface ProjectStage {
  id: string;
  name: string;
  sequence: number;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  latestCompletionSubmissionStatus?: string | null;
  completedSubmissionId?: string | null;
  approvedPhotos: Array<{ id: string; url: string; fileName: string }>;
  pendingCompletionSubmission?: { id: string; status: string; returnReason?: string | null; reviewRemarks?: string | null } | null;
}

interface ProjectDocument {
  id: string;
  title: string;
  category: string;
  currentVersion: number;
  fileName: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

interface ProjectActivity {
  id: string;
  actionType: string;
  notes: string | null;
  createdAt: string;
}

interface ClientPaymentRecord {
  id: string;
  amountPaise: number;
  paymentDate: string;
  status: string;
}

interface ProjectDetailResponse {
  project: {
    id: string;
    project_code?: string;
    projectCode?: string;
    name: string;
    project_type?: string;
    projectType?: string;
    address: string;
    site_information?: string;
    siteInformation?: string;
    client_requirements?: string;
    clientRequirements?: string;
    status: string;
    agreed_value_paise?: number;
    agreedValuePaise?: number;
    expected_start_date?: string | null;
    expectedStartDate?: string | null;
    expected_completion_date?: string | null;
    expectedCompletionDate?: string | null;
    hasPendingApproval?: boolean;
  };
  stages: ProjectStage[];
  payments: ClientPaymentRecord[];
  capabilities?: Record<string, boolean>;
  paymentRequests?: Array<{
    id: string;
    amountPaise: number;
    fulfilledAmountPaise: number;
    purpose: string;
    description?: string | null;
    dueDate?: string | null;
    status: string;
    createdAt: string;
  }>;
  assignments: Array<{
    id: string;
    role: string;
    fullName: string;
    designation: string;
    contactNumber?: string | null;
    email?: string | null;
    departmentName?: string | null;
  }>;
  activity: ProjectActivity[];
}

function getInitials(name: string): string {
  if (!name) return "E";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

function formatActivityTime(value: string | null | undefined): string {
  if (!value || value === "CURRENT_TIMESTAMP") return "Recent update";
  const date = new Date(value);
  if (isNaN(date.getTime())) return "Recent update";
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatStageDate(value: string | null | undefined): string {
  if (!value || value === "CURRENT_TIMESTAMP") return "";
  const date = new Date(value);
  if (isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function ClientProjectPage() {
  const { branding } = useBranding();
  const companyName = branding.companyName || "G2C Construction";
  const navigate = useNavigate();
  const params = useParams();
  const [searchParams, setSearchParams] = useSearchParams();

  // Active project selection (if specified in URL)
  const urlProjectId = params.projectId || searchParams.get("projectId") || "";
  const [selectedProjectId, setSelectedProjectId] = useState<string>(urlProjectId);

  // Table & filter states
  const [items, setItems] = useState<ClientProjectListItem[]>([]);
  const [stats, setStats] = useState<OverviewStats>({
    totalProjects: 0,
    inProgress: 0,
    completed: 0,
    needApproval: 0,
    onHold: 0,
    overdue: 0,
  });
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [datePreset, setDatePreset] = useState<DateRangePreset | "ALL_TIME">("ALL_TIME");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [sortOption, setSortOption] = useState("NEWEST");
  const [page, setPage] = useState(1);
  const [pageSize] = useState(15);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [tableLoading, setTableLoading] = useState(false);
  const [tableError, setTableError] = useState("");

  // Detail view states
  const [detail, setDetail] = useState<ProjectDetailResponse | null>(null);
  const [expandedStage, setExpandedStage] = useState<string | null>(null);
  const [stageApprovalDetails, setStageApprovalDetails] = useState<any | null>(null);
  const [stageApprovalLoading, setStageApprovalLoading] = useState(false);
  const [stageGalleryIndex, setStageGalleryIndex] = useState<number | null>(null);
  const [stageDecisionSaving, setStageDecisionSaving] = useState(false);
  const [redoStageId, setRedoStageId] = useState<string | null>(null);
  const [redoReason, setRedoReason] = useState("");
  const [stageDecisionError, setStageDecisionError] = useState("");
  const [documents, setDocuments] = useState<ProjectDocument[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [approving, setApproving] = useState(false);

  // Sync selected project with URL parameters
  useEffect(() => {
    setSelectedProjectId(urlProjectId);
  }, [urlProjectId]);

  // Load summary stats for client
  const loadStats = async () => {
    try {
      const res = await api<OverviewStats>("/projects/stats");
      setStats(res);
    } catch {
      // Non-fatal, fallback to 0
    }
  };

  useEffect(() => {
    if (!selectedProjectId) {
      void loadStats();
    }
  }, [selectedProjectId]);

  // Fetch paginated, filtered projects for client table
  useEffect(() => {
    if (selectedProjectId) return;

    setTableLoading(true);
    const timer = setTimeout(() => {
      const p = new URLSearchParams();
      if (query.trim()) p.set("q", query.trim());
      if (statusFilter) p.set("status", statusFilter);
      if (datePreset) p.set("preset", datePreset);
      if (datePreset === "CUSTOM") {
        if (customStart) p.set("startDate", customStart);
        if (customEnd) p.set("endDate", customEnd);
      }
      if (sortOption) p.set("sort", sortOption);
      p.set("page", String(page));
      p.set("pageSize", String(pageSize));

      api<ProjectListResponse>(`/projects?${p.toString()}`)
        .then((result) => {
          setItems(result.items || []);
          setTotalItems(result.totalItems || result.items?.length || 0);
          setTotalPages(result.totalPages || 1);
          setTableError("");
        })
        .catch((reason) => {
          setTableError(reason instanceof Error ? reason.message : "Failed to load projects");
        })
        .finally(() => {
          setTableLoading(false);
        });
    }, 250);

    return () => clearTimeout(timer);
  }, [selectedProjectId, query, statusFilter, datePreset, customStart, customEnd, sortOption, page, pageSize]);

  // Fetch detail for selected project
  const loadDetail = async (projectId: string) => {
    try {
      setDetailLoading(true);
      setDetailError("");
      const [projectResResult, docResResult] = await Promise.allSettled([
        api<ProjectDetailResponse>(`/projects/${projectId}`),
        api<{ items: ProjectDocument[] }>(`/projects/${projectId}/documents`),
      ]);

      if (projectResResult.status === "rejected") {
        throw projectResResult.reason;
      }

      setDetail(projectResResult.value);

      if (docResResult.status === "fulfilled") {
        setDocuments(docResResult.value.items ?? []);
      } else {
        setDocuments([]);
      }
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Unable to load project details");
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (selectedProjectId) {
      void loadDetail(selectedProjectId);
    }
  }, [selectedProjectId]);

  const handleCardClick = (cardStatus: string) => {
    setPage(1);
    setStatusFilter((prev) => (prev === cardStatus ? "" : cardStatus));
  };

  const handleClearFilters = () => {
    setQuery("");
    setStatusFilter("");
    setDatePreset("ALL_TIME");
    setCustomStart("");
    setCustomEnd("");
    setSortOption("NEWEST");
    setPage(1);
  };

  const handleViewDetails = (projectId: string) => {
    setSelectedProjectId(projectId);
    setSearchParams({ projectId });
  };

  const handleBackToProjects = () => {
    setSelectedProjectId("");
    setSearchParams({});
    if (params.projectId) {
      navigate("/my-project");
    }
  };

  const handleApproveProject = async () => {
    if (!selectedProjectId) return;
    setApproving(true);
    setDetailError("");
    try {
      await api(`/projects/${selectedProjectId}/approve`, {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approved by client via Client Portal",
        }),
      });
      setActionNotice("Project details approved successfully. Stage 1 has been activated.");
      window.dispatchEvent(new Event("action-required-updated"));
      const res = await api<ProjectDetailResponse>(`/projects/${selectedProjectId}`);
      setDetail(res);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Failed to approve project");
    } finally {
      setApproving(false);
    }
  };

  const submitStageDecision = async (submissionId: string, decision: "APPROVE" | "REDO", remarks: string) => {
    if (stageDecisionSaving || !selectedProjectId) return;
    setStageDecisionSaving(true);
    setStageDecisionError("");
    try {
      await api(`/site/reviews/stages/${submissionId}`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          remarks,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setActionNotice(decision === "APPROVE" ? "Stage approved successfully." : "Redo request submitted for administrator review.");
      setRedoStageId(null);
      setRedoReason("");
      setExpandedStage(null);
      setStageApprovalDetails(null);
      window.dispatchEvent(new Event("action-required-updated"));
      await loadDetail(selectedProjectId);
    } catch (err) {
      setStageDecisionError(err instanceof Error ? err.message : "Unable to submit the stage decision");
    } finally {
      setStageDecisionSaving(false);
    }
  };

  const openStageDetails = (stage: ProjectStage, submissionId: string) => {
    const isOpen = expandedStage === stage.id;
    setStageDecisionError("");
    setStageApprovalDetails(null);
    if (isOpen) {
      setExpandedStage(null);
      return;
    }
    setExpandedStage(stage.id);
    setStageApprovalLoading(true);
    void api(`/site/stages/submissions/${submissionId}/details`)
      .then(setStageApprovalDetails)
      .catch(() => setStageApprovalDetails(null))
      .finally(() => setStageApprovalLoading(false));
  };

  const handleDownloadDocument = (documentId: string) => {
    window.open(`${API_URL}/api/projects/${selectedProjectId}/documents/${documentId}/download`, "_blank");
  };

  const hasActiveFilters =
    Boolean(query) ||
    Boolean(statusFilter) ||
    datePreset !== "ALL_TIME" ||
    sortOption !== "NEWEST";

  // ---------------------------------------------------------------------------
  // DETAIL VIEW
  // ---------------------------------------------------------------------------
  if (selectedProjectId) {
    if (detailLoading && !detail) {
      return (
        <div className="flex min-h-[400px] items-center justify-center">
          <div className="flex items-center gap-2 text-sm text-stone-500">
            <RefreshCw size={16} className="animate-spin text-stone-400" />
            Loading project details…
          </div>
        </div>
      );
    }

    if (detailError && !detail) {
      return (
        <Card className="p-12 text-center border-red-200 bg-red-50/40">
          <AlertCircle className="mx-auto h-12 w-12 text-red-500" />
          <h2 className="mt-4 text-lg font-semibold text-stone-900">Unable to Load Project Details</h2>
          <p className="mt-2 text-sm text-stone-600 max-w-md mx-auto">{detailError}</p>
          <div className="mt-6 flex items-center justify-center gap-3">
            <Button variant="secondary" onClick={handleBackToProjects}>
              <ArrowLeft size={14} /> Back to Projects
            </Button>
            <Button
              className="bg-stone-900 text-white hover:bg-stone-800"
              onClick={() => void loadDetail(selectedProjectId)}
            >
              Try Again
            </Button>
          </div>
        </Card>
      );
    }

    const p = detail?.project;
    const stages = detail?.stages ?? [];
    const payments = detail?.payments ?? [];
    const assignedTeam = detail?.assignments ?? [];
    const activities = detail?.activity ?? [];
    const capabilities = detail?.capabilities ?? {};
    const canProjectProgress = capabilities.project_progress !== false;
    const canStageProgress = capabilities.stage_progress !== false;
    const canGallery = capabilities.gallery_images !== false;
    const canDocuments = capabilities.documents_drawings !== false;
    const canDownloadDocuments = capabilities.download_documents !== false;
    const canFinancial = capabilities.financial_summary !== false;
    const canOutstandingPayments = capabilities.outstanding_payments !== false;
    const canViewPaymentRequests = capabilities.view_payment_requests !== false;
    const canMakePayments = capabilities.make_payments_submit_proof !== false;
    const canTimeline = capabilities.project_timeline !== false;
    const canStageApproval = capabilities.stage_approval !== false;
    const canStageRedo = capabilities.stage_redo_request !== false;

    const agreedValuePaise = Number(p?.agreed_value_paise ?? (p as any)?.agreedValuePaise ?? 0);
    const confirmedPaidPaise = payments
      .filter((pay) => pay.status === "CONFIRMED")
      .reduce((sum, pay) => sum + Number(pay.amountPaise), 0);
    const pendingPaidPaise = payments
      .filter((pay) => pay.status === "PENDING_CONFIRMATION")
      .reduce((sum, pay) => sum + Number(pay.amountPaise), 0);
    const remainingBalancePaise = Math.max(0, agreedValuePaise - confirmedPaidPaise);

    const completedStages = stages.filter((s) => s.status === "COMPLETED");
    const progressPercent = stages.length > 0
      ? Math.round((completedStages.length / stages.length) * 100)
      : 0;

    return (
      <div className="space-y-6">
        {/* Navigation bar with Back button, Gallery button and breadcrumb */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleBackToProjects}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700 hover:text-stone-950 transition-colors bg-white px-3 py-1.5 rounded-lg border border-stone-200 shadow-2xs hover:bg-stone-50"
            >
              <ArrowLeft size={14} />
              <span>Back to Projects</span>
            </button>
            {canGallery && <Link
              to={`/projects/${p?.id || selectedProjectId}/gallery`}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700 hover:text-[#345CF4] transition-colors bg-white px-3 py-1.5 rounded-lg border border-stone-200 shadow-2xs hover:bg-stone-50"
            >
              <ImageIcon size={14} className="text-[#345CF4]" />
              <span>Project Gallery</span>
            </Link>}
          </div>
          <span className="text-xs font-medium text-stone-500">
            Project Overview • <span className="font-semibold text-stone-700">{p?.name}</span>
          </span>
        </div>

        {/* Assigned Employees Section */}
        <Card className="p-5 rounded-2xl border border-[#E5EAF2] bg-white shadow-xs">
          <div className="flex items-center justify-between border-b border-stone-100 pb-3.5">
            <div className="flex items-center gap-2.5">
              <div className="grid h-8 w-8 place-items-center rounded-lg bg-stone-100 text-stone-700">
                <Users size={16} />
              </div>
              <div>
                <h2 className="text-base font-bold text-stone-900">Assigned Employees</h2>
              </div>
            </div>
            <span className="text-xs font-semibold text-stone-500 bg-stone-50 px-2.5 py-1 rounded-full border border-stone-200">
              {assignedTeam.length} {assignedTeam.length === 1 ? "member" : "members"}
            </span>
          </div>

          {assignedTeam.length === 0 ? (
            <div className="py-8 text-center text-xs text-stone-500">
              No employees assigned to this project yet.
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {assignedTeam.map((emp) => {
                const initials = getInitials(emp.fullName);
                const roleBadge = emp.role || emp.designation || "Assigned";
                const phone = emp.contactNumber?.trim();
                const email = emp.email?.trim();

                return (
                  <div
                    key={emp.id}
                    className="flex flex-col justify-between rounded-xl border border-stone-200 bg-stone-50/50 p-4 transition-colors hover:border-stone-300 hover:bg-stone-50"
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-stone-900 font-bold text-xs text-white shadow-2xs select-none"
                        title={emp.fullName}
                      >
                        {initials}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-bold text-stone-900 truncate" title={emp.fullName}>
                          {emp.fullName}
                        </h3>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <Badge
                            value={roleBadge}
                            className="text-[10px] py-0 px-2 font-medium"
                          />
                          {emp.departmentName && (
                            <span className="text-xs text-stone-500 truncate" title={emp.departmentName}>
                              • {emp.departmentName}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="mt-3.5 space-y-1.5 border-t border-stone-200/70 pt-3">
                      {/* Mobile Number */}
                      <div className="flex items-center gap-2 text-xs">
                        <Phone size={13} className="text-stone-400 shrink-0" />
                        {phone ? (
                          <a
                            href={`tel:${phone}`}
                            className="font-medium text-stone-700 hover:text-stone-950 hover:underline truncate"
                            title={`Call ${emp.fullName}`}
                          >
                            {phone}
                          </a>
                        ) : (
                          <span className="text-stone-400">Not provided</span>
                        )}
                      </div>

                      {/* Email Address */}
                      <div className="flex items-center gap-2 text-xs">
                        <Mail size={13} className="text-stone-400 shrink-0" />
                        {email ? (
                          <a
                            href={`mailto:${email}`}
                            className="font-medium text-stone-700 hover:text-stone-950 hover:underline truncate"
                            title={`Email ${emp.fullName}`}
                          >
                            {email}
                          </a>
                        ) : (
                          <span className="text-stone-400">Not provided</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        {detailError && <ErrorNotice message={detailError} />}
        {actionNotice && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {actionNotice}
          </div>
        )}

        {/* Project Header Banner */}
        {p && (
          <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs">
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
              <div>
                <div className="flex items-center gap-3">
                  <Badge value={p.status} />
                </div>
                <h1 className="mt-2 text-2xl font-bold tracking-tight text-stone-900 sm:text-3xl">
                  {p.name}
                </h1>
                <div className="mt-2 flex flex-wrap items-center gap-4 text-sm text-stone-500">
                  <span className="flex items-center gap-1.5">
                    <Building2 size={16} className="text-stone-400" />
                    {p.project_type || p.projectType}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <MapPin size={16} className="text-stone-400" />
                    {p.address}
                  </span>
                </div>
              </div>

              {p.status === "AWAITING_CLIENT_APPROVAL" && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-right md:max-w-xs">
                  <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
                    <ShieldCheck size={18} />
                    Approval Required
                  </div>
                  <p className="mt-1 text-xs text-amber-800 text-left">
                    Please review the project specifications and confirm your approval to activate construction stages.
                  </p>
                  <Button
                    className="mt-3 w-full bg-stone-900 text-white hover:bg-stone-800"
                    disabled={approving}
                    onClick={() => void handleApproveProject()}
                  >
                    {approving ? "Approving…" : "Approve Project"}
                  </Button>
                </div>
              )}
            </div>

            <div className="mt-6 grid grid-cols-1 gap-4 border-t border-stone-100 pt-5 sm:grid-cols-2 lg:grid-cols-4">
              {canTimeline && <div>
                <span className="text-xs text-stone-500">Start Date</span>
                <p className="mt-1 flex items-center gap-1.5 text-sm font-medium text-stone-900">
                  <Calendar size={15} className="text-stone-400" />
                  {p.expected_start_date || p.expectedStartDate || "To be scheduled"}
                </p>
              </div>}
              {canTimeline && <div>
                <span className="text-xs text-stone-500">Expected Handover</span>
                <p className="mt-1 flex items-center gap-1.5 text-sm font-medium text-stone-900">
                  <Clock size={15} className="text-stone-400" />
                  {p.expected_completion_date || p.expectedCompletionDate || "To be confirmed"}
                </p>
              </div>}
              <div>
                <span className="text-xs text-stone-500">Assigned Civil Engineer</span>
                <p className="mt-1 flex items-center gap-1.5 text-sm font-medium text-stone-900">
                  <HardHat size={15} className="text-stone-400" />
                  {assignedTeam.find((a) => a.role === "CIVIL_ENGINEER")?.fullName || "Assigned on site"}
                </p>
              </div>
              {canProjectProgress && <div>
                <span className="text-xs text-stone-500">Overall Progress</span>
                <p className="mt-1 text-sm font-medium text-stone-900">
                  {progressPercent}% Complete ({completedStages.length}/{stages.length} Stages)
                </p>
              </div>}
            </div>
          </div>
        )}

        {/* Active Payment Requests Notice */}
        {canViewPaymentRequests && (() => {
          const openRequests = (detail?.paymentRequests ?? []).filter(
            (r) => r.status === "PENDING" || r.status === "PARTIALLY_FULFILLED"
          );
          if (openRequests.length === 0) return null;
          const totalRequestedPaise = openRequests.reduce(
            (sum, r) => sum + Math.max(0, r.amountPaise - (r.fulfilledAmountPaise || 0)),
            0
          );
          return (
            <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shadow-xs">
              <div className="flex items-start gap-3">
                <div className="rounded-xl bg-[#345CF4] p-2 text-white shrink-0 mt-0.5 shadow-xs">
                  <IndianRupee size={18} />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-bold text-stone-900">
                      Payment Requested by Construction Team
                    </h3>
                    <span className="text-[10px] font-bold uppercase tracking-wider bg-sky-100 text-[#345CF4] border border-sky-200 px-2 py-0.5 rounded-full">
                      {openRequests.length} {openRequests.length === 1 ? "Request" : "Requests"} Pending
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-stone-600">
                    {companyName} has requested payment of{" "}
                    <strong className="text-stone-900 font-semibold">{formatInr(totalRequestedPaise)}</strong> for your project milestone.
                  </p>
                </div>
              </div>
              <Button
                onClick={() => navigate(`/payments?projectId=${selectedProjectId}&tab=requests`)}
                className="bg-[#345CF4] hover:bg-[#2347D6] text-white text-xs px-3.5 py-2 shrink-0 self-start sm:self-auto shadow-xs font-semibold"
              >
                {canMakePayments ? "View & Pay Request \u2192" : "View Requests \u2192"}
              </Button>
            </div>
          );
        })()}

        {/* Financial Overview Cards */}
        {(canFinancial || canOutstandingPayments) && <div className="grid gap-4 sm:grid-cols-3">
          {canFinancial && (
            <>
              <Card className="p-5 rounded-2xl border border-[#E5EAF2]">
                <div className="flex items-start justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                    Total Project Value
                  </span>
                  <div className="grid h-8 w-8 place-items-center rounded-lg bg-stone-100 text-stone-700">
                    <IndianRupee size={16} />
                  </div>
                </div>
                <p className="mt-3 text-2xl font-bold tracking-tight text-stone-900">
                  {formatInr(agreedValuePaise)}
                </p>
                <p className="mt-1 text-xs text-stone-500">Agreed contract value</p>
              </Card>

              <Card className="p-5 rounded-2xl border border-[#E5EAF2]">
                <div className="flex items-start justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                    Amount Paid
                  </span>
                  <div className="grid h-8 w-8 place-items-center rounded-lg bg-emerald-50 text-emerald-700">
                    <CheckCircle2 size={16} />
                  </div>
                </div>
                <p className="mt-3 text-2xl font-bold tracking-tight text-emerald-700">
                  {formatInr(confirmedPaidPaise)}
                </p>
                <div className="mt-1 flex items-center justify-between text-xs text-stone-500">
                  <span>Verified & credited</span>
                  {pendingPaidPaise > 0 && (
                    <span className="text-amber-700">
                      ({formatInr(pendingPaidPaise)} pending)
                    </span>
                  )}
                </div>
              </Card>
            </>
          )}

          {canOutstandingPayments && (
            <Card className="p-5 rounded-2xl border border-[#E5EAF2]">
              <div className="flex items-start justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                  Remaining Balance
                </span>
                <div className="grid h-8 w-8 place-items-center rounded-lg bg-stone-100 text-stone-700">
                  <IndianRupee size={16} />
                </div>
              </div>
              <p className="mt-3 text-2xl font-bold tracking-tight text-stone-900">
                {formatInr(remainingBalancePaise)}
              </p>
              <div className="mt-1 flex items-center justify-between text-xs text-stone-500">
                <span>Payable in stages</span>
                {canMakePayments && (
                  <button
                    onClick={() => navigate("/payments")}
                    className="font-medium text-[#9a7b45] hover:underline"
                  >
                    Make payment &rarr;
                  </button>
                )}
              </div>
            </Card>
          )}
        </div>}

        {/* Project Progress & Stages */}
        {canStageProgress && <Card className="p-6 rounded-2xl border border-[#E5EAF2]">
          <div className="flex flex-col justify-between gap-2 border-b border-stone-200 pb-4 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-lg font-semibold text-stone-900">Construction Progress</h2>
            </div>
            <span className="rounded-full bg-stone-100 px-3 py-1 text-xs font-semibold text-stone-800">
              {completedStages.length} of {stages.length} Stages Completed ({progressPercent}%)
            </span>
          </div>

          <div className="mt-5 h-2.5 w-full overflow-hidden rounded-full bg-stone-100">
            <div
              className="h-full bg-stone-900 transition-all duration-500"
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          {stages.length === 0 ? (
            <div className="py-8 text-center text-sm text-stone-500">
              No construction stages have been scheduled for this project yet.
            </div>
          ) : (
            <div className="mt-6 divide-y divide-stone-100">
              {stages.map((stage) => {
                const isCompleted = stage.status === "COMPLETED";
                const isActive = stage.status === "ACTIVE";
                const awaitingClient = stage.pendingCompletionSubmission?.status === "AWAITING_CLIENT_APPROVAL";
                const pendingRedoReview = stage.pendingCompletionSubmission?.status === "PENDING_REDO_REVIEW";
                const stageDetailSubmissionId = stage.pendingCompletionSubmission?.id ?? stage.completedSubmissionId;
                const canViewStageDetails = canStageProgress && Boolean(stageDetailSubmissionId);
                const canApproveStage = awaitingClient && canStageApproval;
                const canRedoStage = (awaitingClient || isCompleted) && canStageRedo;
                const redoBadgeLabel = pendingRedoReview
                  ? "Redo Requested"
                  : ["REDO_REQUIRED", "RETURNED"].includes(stage.latestCompletionSubmissionStatus || "")
                    ? "Redo"
                    : null;
                const expanded = expandedStage === stage.id && canViewStageDetails;
                return (
                  <div key={stage.id} className={cn("flex items-start gap-4 rounded-xl px-3 py-4", awaitingClient && "border border-amber-300 bg-amber-50/60")}>
                    <div
                      className={`mt-0.5 grid h-7 w-7 flex-shrink-0 place-items-center rounded-full text-xs font-bold ${
                        isCompleted
                          ? "bg-emerald-600 text-white"
                          : isActive
                          ? "bg-stone-900 text-white ring-4 ring-stone-100"
                          : "border border-stone-200 bg-stone-50 text-stone-400"
                      }`}
                    >
                      {isCompleted ? <CheckCircle2 size={16} /> : stage.sequence}
                    </div>

                    <div className="flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {canViewStageDetails ? (
                          <button type="button" aria-expanded={expanded} className={cn("text-sm font-semibold hover:text-[#345CF4]", awaitingClient ? "text-amber-900" : "text-stone-900")}
                            onClick={() => openStageDetails(stage, stageDetailSubmissionId!)}>{stage.name}</button>
                        ) : <p className="text-sm text-stone-900">{stage.name}</p>}
                        <div className="flex shrink-0 items-center gap-1.5">
                          {redoBadgeLabel && <span className="inline-flex h-5 items-center rounded-full border border-rose-300 bg-rose-100 px-2 text-[9px] font-bold uppercase leading-none tracking-tight text-rose-700">{redoBadgeLabel}</span>}
                          <Badge value={awaitingClient ? "AWAITING_CLIENT_APPROVAL" : pendingRedoReview ? "PENDING_REDO_REVIEW" : isActive ? "IN_PROGRESS" : stage.status} />
                        </div>
                      </div>

                      {expanded && (
                        <div className="mt-3 space-y-3">
                          {stageApprovalLoading ? <p className="text-xs text-stone-500">Loading completion details…</p> : stageApprovalDetails && (
                            <div className="space-y-3 text-xs text-stone-700">
                              <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                                <div><dt>Department</dt><dd className="font-semibold">{stageApprovalDetails.departmentName}</dd></div><div><dt>Stage</dt><dd className="font-semibold">Stage {stage.sequence}: {stage.name}</dd></div>
                                <div><dt>Stage start date</dt><dd>{formatStageDate(stageApprovalDetails.summary?.startDate) || "Unavailable"}</dd></div><div><dt>Completion request date</dt><dd>{formatStageDate(stageApprovalDetails.submittedAt)}</dd></div>
                                <div><dt>Total working days</dt><dd>{stageApprovalDetails.summary?.totalWorkingDays ?? 0}</dd></div><div><dt>Total completed tasks</dt><dd>{stageApprovalDetails.summary?.completedTasks ?? 0}</dd></div>
                              </dl>
                              <div><p className="font-semibold">Completion notes</p><p className="whitespace-pre-wrap">{stageApprovalDetails.remarks}</p></div>
                              <RedoHistoryAccordion key={stageApprovalDetails.id} history={stageApprovalDetails.redoHistory ?? []} />
                              <ProductImageGallery
                                key={stageApprovalDetails.id}
                                photos={(stageApprovalDetails.evidence ?? []).map((photo: any) => ({ id: photo.id, fileName: photo.fileName, url: `/api/projects/client-stage-approvals/${stageApprovalDetails.id}/evidence/${photo.id}` }))}
                                onPreviewPhoto={(_url, _allUrls, index) => setStageGalleryIndex(index)}
                              />
                              <div className="flex flex-col gap-3 border-t border-amber-200 pt-3 sm:flex-row sm:items-center sm:justify-between">
                                <div className="ml-auto flex items-center justify-end gap-2">
                                  {canRedoStage && <button type="button" disabled={stageDecisionSaving} onClick={() => { setStageDecisionError(""); setRedoReason(""); setRedoStageId(stageApprovalDetails.id); }} className="inline-flex h-10 items-center justify-center rounded-lg border border-rose-500 bg-white px-5 text-sm font-semibold text-rose-700 transition-colors hover:bg-rose-50 disabled:opacity-50">Request Redo</button>}
                                  {canApproveStage && <button type="button" disabled={stageDecisionSaving} onClick={() => void submitStageDecision(stageApprovalDetails.id, "APPROVE", "Approved by client via Client Portal")} className="inline-flex h-10 items-center justify-center rounded-lg bg-emerald-600 px-5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50">{stageDecisionSaving ? "Submitting…" : "Approve"}</button>}
                                </div>
                              </div>
                              {stageDecisionError && <ErrorNotice message={stageDecisionError} />}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>}
        <ImagePreviewLightbox lightboxState={stageGalleryIndex === null || !stageApprovalDetails ? null : { urls: stageApprovalDetails.evidence.map((photo: any) => `/api/projects/client-stage-approvals/${stageApprovalDetails.id}/evidence/${photo.id}`), index: stageGalleryIndex }} onClose={() => setStageGalleryIndex(null)} onPrev={() => setStageGalleryIndex((value) => value === null ? null : Math.max(0, value - 1))} onNext={() => setStageGalleryIndex((value) => value === null ? null : Math.min(stageApprovalDetails.evidence.length - 1, value + 1))} />
        {redoStageId && <Dialog open title="Request Stage Redo" onClose={() => { if (!stageDecisionSaving) { setRedoStageId(null); setRedoReason(""); setStageDecisionError(""); } }}>
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (redoReason.trim().length >= 2) void submitStageDecision(redoStageId, "REDO", redoReason.trim()); }}>
            <label className="block text-sm font-medium text-stone-800">Redo reason <textarea autoFocus required minLength={2} maxLength={2000} value={redoReason} onChange={(event) => setRedoReason(event.target.value)} className="mt-1 block min-h-28 w-full rounded-lg border border-stone-300 p-3" /></label>
            {stageDecisionError && <ErrorNotice message={stageDecisionError} />}
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" disabled={stageDecisionSaving} onClick={() => { setRedoStageId(null); setRedoReason(""); }}>Cancel</Button><button type="submit" disabled={stageDecisionSaving || redoReason.trim().length < 2} className="inline-flex h-10 items-center justify-center rounded-lg border border-rose-500 bg-white px-5 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">{stageDecisionSaving ? "Submitting…" : "Submit Redo"}</button></div>
          </form>
        </Dialog>}

        {/* Project Documents & Drawings */}
        {canDocuments && <Card className="p-6 rounded-2xl border border-[#E5EAF2]">
          <div className="flex items-center justify-between border-b border-stone-200 pb-4">
            <div>
              <h2 className="text-lg font-semibold text-stone-900">Project Documents & Drawings</h2>
            </div>
            <span className="text-xs font-medium text-stone-500">
              {documents.length} document{documents.length === 1 ? "" : "s"}
            </span>
          </div>

          {documents.length === 0 ? (
            <div className="py-10 text-center text-sm text-stone-500">
              No project drawings or documents have been uploaded yet.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-stone-100">
              {documents.map((doc) => (
                <div
                  key={doc.id}
                  className="flex flex-col justify-between gap-3 py-3.5 sm:flex-row sm:items-center"
                >
                  <div className="flex items-start gap-3">
                    <div className="grid h-9 w-9 flex-shrink-0 place-items-center rounded bg-stone-100 text-stone-600">
                      <FileText size={18} />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-stone-900">{doc.title}</p>
                      <p className="text-xs text-stone-500">
                        {doc.fileName} &middot; v{doc.currentVersion} &middot;{" "}
                        {doc.category.replaceAll("_", " ")}
                      </p>
                    </div>
                  </div>

                  {canDownloadDocuments && <Button
                    variant="secondary"
                    className="h-8 self-start sm:self-center"
                    onClick={() => handleDownloadDocument(doc.id)}
                  >
                    <Download size={14} /> Download
                  </Button>}
                </div>
              ))}
            </div>
          )}
        </Card>}

        {/* Relevant Updates Timeline */}
        {canTimeline && <Card className="p-6 rounded-2xl border border-[#E5EAF2]">
          <div className="border-b border-stone-200 pb-4">
            <h2 className="text-lg font-semibold text-stone-900">Recent Updates</h2>
          </div>

          {activities.length === 0 ? (
            <div className="py-10 text-center text-sm text-stone-500">
              No recent updates logged for this project.
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              {activities.slice(0, 10).map((act) => (
                <div key={act.id} className="flex items-start gap-3 text-xs">
                  <div className="mt-1 h-2 w-2 rounded-full bg-stone-400" />
                  <div className="flex-1">
                    <p className="font-medium text-stone-800">
                      {act.actionType.replaceAll("_", " ")}
                    </p>
                    {act.notes && <p className="mt-0.5 text-stone-600">{act.notes}</p>}
                    <p className="mt-1 text-[11px] text-stone-400">
                      {formatActivityTime(act.createdAt)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // CLIENT PROJECT LISTING TABLE VIEW
  // ---------------------------------------------------------------------------
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#17243B] sm:text-3xl">
            Projects
          </h1>
        </div>
        {hasActiveFilters && (
          <Button
            variant="secondary"
            onClick={handleClearFilters}
            className="text-xs h-9 px-3 gap-1.5 self-start sm:self-auto"
          >
            <X size={14} /> Clear Filters
          </Button>
        )}
      </div>

      {tableError && <ErrorNotice message={tableError} />}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {/* Card 1: Total */}
        <button
          type="button"
          onClick={() => handleCardClick("")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-white",
            statusFilter === ""
              ? "border-[#345CF4] ring-2 ring-[#345CF4]/15 shadow-sm"
              : "border-[#E5EAF2] hover:border-[#D5DFEC] hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#69768B]">
            <span className="text-xs font-bold uppercase tracking-wider">Total</span>
            <SlidersHorizontal size={15} className="text-[#8F9CAE]" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#17243B]">{stats.totalProjects}</p>
          <span className="mt-1 text-[11px] text-[#69768B]">All registered</span>
        </button>

        {/* Card 2: In Progress */}
        <button
          type="button"
          onClick={() => handleCardClick("IN_PROGRESS")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-white",
            statusFilter === "IN_PROGRESS"
              ? "border-[#345CF4] ring-2 ring-[#345CF4]/15 bg-[#345CF4]/5 shadow-sm"
              : "border-[#E5EAF2] hover:border-[#345CF4]/40 hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#345CF4]">
            <span className="text-xs font-bold uppercase tracking-wider">In Progress</span>
            <Clock size={15} />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#17243B]">{stats.inProgress}</p>
          <span className="mt-1 text-[11px] text-[#345CF4] font-medium">Active execution</span>
        </button>

        {/* Card 3: Completed */}
        <button
          type="button"
          onClick={() => handleCardClick("COMPLETED")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-white",
            statusFilter === "COMPLETED"
              ? "border-[#16A085] ring-2 ring-[#16A085]/15 bg-[#16A085]/5 shadow-sm"
              : "border-[#E5EAF2] hover:border-[#16A085]/40 hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#16A085]">
            <span className="text-xs font-bold uppercase tracking-wider">Completed</span>
            <CheckCircle2 size={15} />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#17243B]">{stats.completed}</p>
          <span className="mt-1 text-[11px] text-[#16A085] font-medium">Handed over</span>
        </button>

        {/* Card 4: Need Approval */}
        <button
          type="button"
          onClick={() => handleCardClick("NEED_APPROVAL")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-white",
            statusFilter === "NEED_APPROVAL"
              ? "border-[#E6A23C] ring-2 ring-[#E6A23C]/15 bg-[#E6A23C]/5 shadow-sm"
              : "border-[#E5EAF2] hover:border-[#E6A23C]/40 hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#b87612]">
            <span className="text-xs font-bold uppercase tracking-wider">Need Approval</span>
            <AlertCircle size={15} />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#17243B]">{stats.needApproval}</p>
          <span className="mt-1 text-[11px] text-[#b87612] font-medium">Action required</span>
        </button>

        {/* Card 5: On Hold */}
        <button
          type="button"
          onClick={() => handleCardClick("ON_HOLD")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-white",
            statusFilter === "ON_HOLD"
              ? "border-slate-500 ring-2 ring-slate-500/15 bg-slate-50 shadow-sm"
              : "border-[#E5EAF2] hover:border-slate-300 hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#69768B]">
            <span className="text-xs font-bold uppercase tracking-wider">On Hold</span>
            <PauseCircle size={15} />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#17243B]">{stats.onHold}</p>
          <span className="mt-1 text-[11px] text-[#69768B]">Paused</span>
        </button>

        {/* Card 6: Overdue */}
        <button
          type="button"
          onClick={() => handleCardClick("OVERDUE")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-white",
            statusFilter === "OVERDUE"
              ? "border-[#E05252] ring-2 ring-[#E05252]/15 bg-[#E05252]/5 shadow-sm"
              : "border-[#E5EAF2] hover:border-[#E05252]/40 hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#E05252]">
            <span className="text-xs font-bold uppercase tracking-wider">Overdue</span>
            <AlertCircle size={15} />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#E05252]">{stats.overdue}</p>
          <span className="mt-1 text-[11px] text-[#E05252] font-medium">Past target date</span>
        </button>
      </div>

      {/* Filter, Search & Sorting Bar */}
      <Card className="p-4 space-y-3 rounded-2xl border border-[#E5EAF2] bg-white shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          {/* Search Box */}
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-3 text-[#8F9CAE]" size={17} />
            <Input
              className="pl-10 text-sm h-10 w-full"
              placeholder="Search by project name, ID, or location…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-3 top-3 text-stone-400 hover:text-stone-700"
                aria-label="Clear search"
              >
                <X size={16} />
              </button>
            )}
          </div>

          {/* Operational Status Filter */}
          <div className="flex items-center gap-1.5 sm:w-56">
            <Filter size={15} className="text-stone-400 shrink-0" />
            <select
              className="field h-10 text-sm w-full"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Status: All Projects</option>
              <option value="PLANNING">Planning</option>
              <option value="IN_PROGRESS">In Progress</option>
              <option value="COMPLETED">Completed</option>
              <option value="NEED_APPROVAL">Need Approval</option>
              <option value="ON_HOLD">On Hold</option>
              <option value="OVERDUE">Overdue</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>

          {/* Date Filter */}
          <div className="flex items-center gap-1.5 sm:w-52">
            <Calendar size={15} className="text-stone-400 shrink-0" />
            <select
              className="field h-10 text-sm w-full"
              value={datePreset}
              onChange={(e) => {
                setDatePreset(e.target.value as DateRangePreset | "ALL_TIME");
                setPage(1);
              }}
            >
              <option value="ALL_TIME">Created: All Time</option>
              <option value="THIS_MONTH">This Month</option>
              <option value="LAST_MONTH">Last Month</option>
              <option value="THIS_YEAR">This Year</option>
              <option value="CUSTOM">Custom Range…</option>
            </select>
          </div>

          {/* Sorting */}
          <div className="flex items-center gap-1.5 sm:w-56">
            <ArrowUpDown size={15} className="text-stone-400 shrink-0" />
            <select
              className="field h-10 text-sm w-full"
              value={sortOption}
              onChange={(e) => {
                setSortOption(e.target.value);
                setPage(1);
              }}
            >
              <option value="NEWEST">Sort: Newest First</option>
              <option value="OLDEST">Sort: Oldest First</option>
              <option value="HIGHEST_VALUE">Highest Project Value</option>
              <option value="LOWEST_VALUE">Lowest Project Value</option>
              <option value="RECENTLY_UPDATED">Recently Updated</option>
              <option value="EXPECTED_COMPLETION">Expected Completion Date</option>
            </select>
          </div>
        </div>

        {/* Custom Date Range Row */}
        {datePreset === "CUSTOM" && (
          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-stone-200 text-xs text-stone-700">
            <span className="font-medium text-stone-600">Creation Date Range:</span>
            <div className="flex items-center gap-2">
              <label htmlFor="client-start-date" className="text-stone-500">From:</label>
              <input
                id="client-start-date"
                type="date"
                className="field h-8 text-xs py-1 px-2 w-36"
                value={customStart}
                onChange={(e) => {
                  setCustomStart(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="client-end-date" className="text-stone-500">To:</label>
              <input
                id="client-end-date"
                type="date"
                className="field h-8 text-xs py-1 px-2 w-36"
                value={customEnd}
                onChange={(e) => {
                  setCustomEnd(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            {customStart && customEnd && customStart > customEnd && (
              <span className="text-red-600 font-medium">Start date cannot exceed end date</span>
            )}
          </div>
        )}
      </Card>

      {/* Project Table Card */}
      <Card className="overflow-hidden rounded-2xl border border-[#E5EAF2] bg-white shadow-xs">
        {/* Desktop / Tablet Table View */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b border-stone-200 bg-stone-50/80 text-xs font-semibold uppercase tracking-wider text-stone-600">
              <tr>
                <th className="px-5 py-3.5">Project</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-right">Project Value</th>
                <th className="px-5 py-3.5 text-right">Amount Paid</th>
                <th className="px-5 py-3.5 text-right">Balance</th>
                <th className="px-5 py-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {tableLoading ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-stone-500">
                    <div className="flex items-center justify-center gap-2">
                      <RefreshCw size={16} className="animate-spin text-stone-400" />
                      Loading your projects…
                    </div>
                  </td>
                </tr>
              ) : items.length > 0 ? (
                items.map((project) => {
                  const canSeeFinancials = project.capabilities?.financial_summary !== false;
                  const balancePaise = Number(project.balancePaise ?? 0);
                  const isOvercollected = balancePaise < 0;

                  return (
                    <tr
                      key={project.id}
                      onClick={() => handleViewDetails(project.id)}
                      className={cn(
                        "cursor-pointer transition-colors group",
                        project.hasPendingApproval
                          ? "bg-amber-50/60 shadow-[inset_3px_0_0_#D97706] hover:bg-amber-50"
                          : "hover:bg-stone-50/80",
                      )}
                    >
                      {/* 1. Project Column */}
                      <td className="px-5 py-4">
                        <div className="font-semibold text-stone-900 group-hover:text-stone-950">
                          {project.name}
                        </div>
                        <div className="flex items-center gap-2 mt-0.5 text-xs text-stone-500">
                          {project.projectType && (
                            <span>{project.projectType}</span>
                          )}
                          {project.projectType && project.address && (
                            <span>·</span>
                          )}
                          {project.address && (
                            <span className="truncate max-w-[240px]" title={project.address}>
                              {project.address}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* 2. Status Column */}
                      <td className="px-5 py-4 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          <Badge value={project.status} />
                          {project.hasPendingApproval && (
                            <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-300">
                              <AlertCircle size={10} /> Approval Required · {project.pendingClientApprovalsCount}
                            </span>
                          )}
                          {project.isOverdue && (
                            <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-red-50 text-red-800 ring-1 ring-inset ring-red-300">
                              <Clock size={10} /> Overdue
                            </span>
                          )}
                        </div>
                      </td>

                      {/* 3. Project Value */}
                      <td className="px-5 py-4 text-right font-medium text-stone-900 whitespace-nowrap">
                        {canSeeFinancials ? formatCurrencyInr(Number(project.agreedValuePaise ?? 0)) : "Restricted"}
                      </td>

                      {/* 4. Amount Paid */}
                      <td className="px-5 py-4 text-right font-semibold text-emerald-800 whitespace-nowrap">
                        {canSeeFinancials ? formatCurrencyInr(Number(project.receivedPaise ?? 0)) : "Restricted"}
                      </td>

                      {/* 5. Balance */}
                      <td className="px-5 py-4 text-right whitespace-nowrap">
                        <span
                          className={cn(
                            "font-semibold",
                            isOvercollected
                              ? "text-blue-700"
                              : balancePaise > 0
                              ? "text-stone-900"
                              : "text-stone-500",
                          )}
                          title={
                            isOvercollected
                              ? `Overcollected by ${formatCurrencyInr(Math.abs(balancePaise))}`
                              : undefined
                          }
                        >
                          {!canSeeFinancials ? "Restricted" : isOvercollected
                            ? `+${formatCurrencyInr(Math.abs(balancePaise))} (Over)`
                            : formatCurrencyInr(balancePaise)}
                        </span>
                      </td>

                      {/* 6. Action */}
                      <td
                        className="px-5 py-4 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center justify-end">
                          <button
                            type="button"
                            onClick={() => handleViewDetails(project.id)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 shadow-2xs hover:bg-stone-50 hover:text-stone-900 transition-colors"
                            title="View Details"
                          >
                            <Eye size={14} className="text-stone-500" />
                            <span>View Details</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : null}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards View (< 768px: supports 320px, 375px, 390px screens) */}
        <div className="md:hidden divide-y divide-stone-100">
          {tableLoading ? (
            <div className="p-8 text-center text-stone-500">
              <div className="flex items-center justify-center gap-2 text-xs">
                <RefreshCw size={14} className="animate-spin text-stone-400" />
                Loading your projects…
              </div>
            </div>
          ) : items.length > 0 ? (
            items.map((project) => {
              const canSeeFinancials = project.capabilities?.financial_summary !== false;
              const balancePaise = Number(project.balancePaise ?? 0);
              const isOvercollected = balancePaise < 0;

              return (
                <div
                  key={project.id}
                  onClick={() => handleViewDetails(project.id)}
                  className={cn(
                    "p-4 space-y-3 cursor-pointer transition-colors",
                    project.hasPendingApproval
                      ? "border-l-4 border-amber-500 bg-amber-50/60 hover:bg-amber-50"
                      : "hover:bg-stone-50/60",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Badge value={project.status} />
                      </div>
                      <h3 className="mt-1.5 text-base font-bold text-stone-900 truncate">
                        {project.name}
                      </h3>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-stone-500">
                        {project.projectType && <span>{project.projectType}</span>}
                        {project.projectType && project.address && <span>•</span>}
                        {project.address && <span className="truncate max-w-[220px]">{project.address}</span>}
                      </div>
                    </div>
                  </div>

                  {(project.hasPendingApproval || project.isOverdue) && (
                    <div className="flex flex-wrap gap-1.5">
                      {project.hasPendingApproval && (
                        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-300">
                          <AlertCircle size={10} /> Approval Required · {project.pendingClientApprovalsCount}
                        </span>
                      )}
                      {project.isOverdue && (
                        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-red-50 text-red-800 ring-1 ring-inset ring-red-300">
                          <Clock size={10} /> Overdue
                        </span>
                      )}
                    </div>
                  )}

                  {/* Financial Metrics Grid */}
                  {canSeeFinancials && <div className="grid grid-cols-3 gap-2 rounded-xl bg-stone-50 p-2.5 text-center border border-stone-100">
                    <div>
                      <div className="text-[10px] uppercase font-bold tracking-wider text-stone-500">Project Value</div>
                      <div className="mt-0.5 text-xs font-semibold text-stone-900 truncate">
                        {formatCurrencyInr(Number(project.agreedValuePaise ?? 0))}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase font-bold tracking-wider text-stone-500">Amount Paid</div>
                      <div className="mt-0.5 text-xs font-semibold text-emerald-800 truncate">
                        {formatCurrencyInr(Number(project.receivedPaise ?? 0))}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase font-bold tracking-wider text-stone-500">Balance</div>
                      <div className="mt-0.5 text-xs font-semibold text-stone-900 truncate">
                        {isOvercollected
                          ? `+${formatCurrencyInr(Math.abs(balancePaise))} (Over)`
                          : formatCurrencyInr(balancePaise)}
                      </div>
                    </div>
                  </div>}

                  <div className="pt-1" onClick={(e) => e.stopPropagation()}>
                    <Button
                      type="button"
                      variant="secondary"
                      className="w-full h-9 justify-center gap-1.5 text-xs font-semibold text-stone-900 bg-white border border-stone-200 hover:bg-stone-50 shadow-2xs"
                      onClick={() => handleViewDetails(project.id)}
                    >
                      <Eye size={14} className="text-stone-500" />
                      <span>View Details</span>
                    </Button>
                  </div>
                </div>
              );
            })
          ) : null}
        </div>

        {/* Empty State */}
        {!tableLoading && items.length === 0 && (
          <div className="py-12">
            <EmptyState title="No matching projects found">
              {hasActiveFilters && (
                <div className="flex flex-col items-center gap-2">
                  <Button
                    variant="secondary"
                    onClick={handleClearFilters}
                    className="text-xs mt-1"
                  >
                    Clear Filters
                  </Button>
                </div>
              )}
            </EmptyState>
          </div>
        )}

        {/* Pagination Bar */}
        {totalPages > 1 && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-t border-stone-200 px-5 py-3.5 text-xs text-stone-600 bg-stone-50/40">
            <div>
              Showing{" "}
              <span className="font-semibold text-stone-900">
                {(page - 1) * pageSize + 1}
              </span>{" "}
              to{" "}
              <span className="font-semibold text-stone-900">
                {Math.min(page * pageSize, totalItems)}
              </span>{" "}
              of <span className="font-semibold text-stone-900">{totalItems}</span> projects
            </div>
            <div className="flex items-center gap-2 self-end sm:self-auto">
              <Button
                variant="secondary"
                className="h-8 px-3 text-xs"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <span className="px-2 font-medium text-stone-700">
                Page {page} of {totalPages}
              </span>
              <Button
                variant="secondary"
                className="h-8 px-3 text-xs"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
