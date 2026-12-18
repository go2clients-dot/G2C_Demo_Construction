import { ConfirmDeleteDialog, DeleteButton } from "../components/ConfirmDeleteDialog";
import {
  ArrowLeft,
  BarChart3,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  LockKeyhole,
  Mail,
  MapPin,
  MoreVertical,
  Pencil,
  Phone,
  Plus,
  RotateCcw,
  Trash2,
  TriangleAlert,
  Upload,
  User,
  X,
} from "lucide-react";
import { Component, useEffect, useMemo, useRef, useState, type ErrorInfo, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { formatInr, rupeesToPaise, hasWorkspaceModule } from "@tavattam/shared";
import { useAuth } from "../auth";
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorNotice,
  Input,
} from "../components/ui";
import { API_URL, api } from "../lib/api";
import { cn } from "../lib/utils";
import {
  CashFlowTab,
  ExpenseBreakdownTab,
  FinancialSummaryTab,
  PaymentHistoryTab,
} from "./ProjectFinancialTabs";
import { ProjectPaymentsTab } from "./ProjectPaymentsTab";
import { ProjectTransactionsTab } from "./ProjectTransactionsTab";
import { LabourPaymentsManager } from "../components/LabourPaymentsManager";
import { ProjectGalleryView } from "./ProjectGalleryPage";
import {
  canCreateTaskForStageForUser,
  PhotoGalleryModal,
  RequestCompletionModal,
  type StageTaskItem,
} from "./ConstructionStagesPage";
import { ConnectedStageCards, getStageApprovalBadgeValue, getStageApprovalStatusLabel, getStageStatusKey } from "../components/ConnectedStageCards";
import { ModernSelect } from "./NewProjectPage";
import {
  collectTaskPhotos,
  computeCompletedStageDateRange,
  extractStageCompletionData,
  ImagePreviewLightbox,
  ProductImageGallery,
  isCompletedStage,
  type StageCompletionRecord,
  type ImagePreviewDetails,
  type TaskEvidencePhoto,
} from "../components/StageCompletionRecords";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import { RedoHistoryAccordion } from "../components/RedoHistoryAccordion";
import { formatDate, formatDateTime, localIsoDate, toLocalIsoDate } from "../lib/dates";
import { SUPPORTED_UPLOAD_ACCEPT } from "../lib/imageOptimization";

type Row = Record<string, any>;
interface Detail {
  project: Row;
  stages: Row[];
  assignments: Row[];
  accounts: Row[];
  usesCommonCompanyWallet?: boolean;
  payments: Row[];
  paymentRequests?: Row[];
  transfers: Row[];
  expenses: Row[];
  activity: Row[];
  stageDepartments?: Array<{ stageId: string; departmentId: string; departmentName: string }>;
  capabilities?: Record<string, boolean>;
}
interface DocumentRow {
  id: string;
  title: string;
  category: string;
  currentVersion: number;
  versionId: string;
  fileName: string;
  sizeBytes: number;
  uploadedBy: string;
}
interface ApprovalRow {
  id: string;
  type: string;
  status: string;
  documentVersionId: string | null;
  notes: string;
  decisionNotes: string | null;
  requestedById: string;
  requestedBy: string;
  assignedApprover: string;
  assignedApproverId: string | null;
  documentTitle: string | null;
  documentVersion: number | null;
}

function formatTaskMetadataDateTime(value?: string | null): string {
  if (!value) return "N/A";
  const normalized = value.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(value)
    ? value
    : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return "N/A";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Kolkata",
  }).format(date).toUpperCase();
}
type Runner = (
  action: () => Promise<unknown>,
  success: string,
) => Promise<void>;

function formatApprovalTimestampIst(value: string | null | undefined) {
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

class SectionErrorBoundary extends Component<
  { children: ReactNode; onReset?: () => void },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: ReactNode; onReset?: () => void }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Project section render error:", error, info);
  }

  override componentDidUpdate(prevProps: { children: ReactNode }) {
    if (this.state.hasError && prevProps.children !== this.props.children) {
      this.setState({ hasError: false, error: null });
    }
  }

  override render() {
    if (this.state.hasError) {
      return (
        <Card className="p-6 border-amber-200 bg-amber-50/40 text-center">
          <p className="text-sm font-semibold text-amber-900 mb-1">
            Unable to display this section
          </p>
          <p className="text-xs text-stone-500 mb-4">
            {this.state.error?.message || "An unexpected error occurred while rendering this section."}
          </p>
          {this.props.onReset && (
            <Button
              variant="secondary"
              onClick={() => {
                this.setState({ hasError: false, error: null });
                this.props.onReset?.();
              }}
              className="text-xs h-8 px-3"
            >
              Return to Overview
            </Button>
          )}
        </Card>
      );
    }
    return this.props.children;
  }
}

export function ProjectDetailPage() {
  const { projectId: routeProjectId, id: routeId } = useParams();
  const projectId = routeId || routeProjectId || "";
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, plan } = useAuth();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRow[]>([]);
  const [tab, setTab] = useState(() => searchParams.get("tab") || "Overview");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleteProjectOpen, setDeleteProjectOpen] = useState(false);
  const [documentToDelete, setDocumentToDelete] = useState<DocumentRow | null>(null);
  const [stageToDelete, setStageToDelete] = useState<{ id: string; name: string } | null>(null);
  const [subStageToDelete, setSubStageToDelete] = useState<{ stageId: string; id: string; name: string } | null>(null);
  const [expenseToDelete, setExpenseToDelete] = useState<{ id: string; name: string } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [approveModalOpen, setApproveModalOpen] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [approveReason, setApproveReason] = useState("");
  const [completeProjectOpen, setCompleteProjectOpen] = useState(false);
  const [completingProject, setCompletingProject] = useState(false);
  const [completeProjectError, setCompleteProjectError] = useState<string | null>(null);
  const [activationDialogOpen, setActivationDialogOpen] = useState(false);
  const [changingActivation, setChangingActivation] = useState(false);
  const [activationError, setActivationError] = useState<string | null>(null);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [galleryModalStage, setGalleryModalStage] = useState<{
    id: string;
    projectId: string;
    stageName: string;
    sequence?: number;
    projectName?: string;
    departmentName?: string;
  } | null>(null);
  const [lightboxState, setLightboxState] = useState<{
    urls: string[];
    index: number;
    details?: ImagePreviewDetails[];
  } | null>(null);

  const handleOpenPreview = (url: string, allUrls?: string[], index?: number, details?: ImagePreviewDetails[]) => {
    const urls = allUrls && allUrls.length > 0 ? allUrls : [url];
    const initialIndex =
      index !== undefined && index >= 0 && index < urls.length
        ? index
        : Math.max(0, urls.indexOf(url));
    setLightboxState({
      urls,
      index: initialIndex >= 0 ? initialIndex : 0,
      details,
    });
  };

  const handleClosePreview = () => {
    setLightboxState(null);
  };

  const handlePrevPhoto = () => {
    setLightboxState((prev) => {
      if (!prev || prev.urls.length <= 1) return prev;
      return {
        ...prev,
        index: (prev.index - 1 + prev.urls.length) % prev.urls.length,
      };
    });
  };

  const handleNextPhoto = () => {
    setLightboxState((prev) => {
      if (!prev || prev.urls.length <= 1) return prev;
      return {
        ...prev,
        index: (prev.index + 1) % prev.urls.length,
      };
    });
  };

  const isClient = user?.role === "CLIENT";
  const clientPermissions = detail?.capabilities;
  const clientPaymentsEnabled = Boolean(plan?.features.includes("payments"));
  const walletEnabled = Boolean(plan?.features.includes("money_management"));
  const canSeeProjectPayments = clientPaymentsEnabled && (!isClient || Boolean(clientPermissions?.view_payment_requests || clientPermissions?.make_payments_submit_proof));
  const canSeePaymentHistory = clientPaymentsEnabled && (!isClient || Boolean(clientPermissions?.payment_history));
  const canUseLabourPayments = Boolean(user && hasWorkspaceModule(user, "labour_payments"));

  const tabs = useMemo(
    () => [
      "Overview",
      ...(canSeeProjectPayments ? ["Payments & Requests"] : []),
      ...(!isClient && walletEnabled ? ["Financial Summary"] : []),
      ...(canSeePaymentHistory ? ["Payment History"] : []),
      ...(!isClient ? ["Expense Breakdown", ...(walletEnabled ? ["Cash Flow"] : [])] : []),
      ...(!isClient ? ["Construction Stages"] : []),
      ...(!isClient
        ? [...(canUseLabourPayments ? ["Labour Payments"] : []),
          ...(walletEnabled ? ["Accounts & Transfers"] : []), "Site Expenses",
          ...(walletEnabled ? ["Transaction History"] : [])]
        : []),
      ...(!isClient ? ["Documents & Approvals", "Activity Logs"] : []),
    ],
    [isClient, walletEnabled, canUseLabourPayments, canSeeProjectPayments, canSeePaymentHistory]
  );

  const resolveTabName = (rawTab: string | null): string => {
    if (!rawTab) return "Overview";
    const lower = rawTab.toLowerCase();
    if (lower === "approval" || lower === "approvals" || lower === "stages" ||
        (isClient && lower === "construction stages")) {
      return "Overview";
    }
    if (
      lower === "payments" ||
      lower === "payments-requests" ||
      lower === "payments & requests" ||
      lower === "payment"
    ) {
      return "Payments & Requests";
    }
    return rawTab;
  };

  const activeTab = useMemo(() => {
    const fromQuery = resolveTabName(searchParams.get("tab"));
    if (tabs.includes(fromQuery)) return fromQuery;
    return tabs.includes(tab) ? tab : "Overview";
  }, [searchParams, tabs, tab]);

  const handleTabChange = (newTab: string) => {
    if (!tabs.includes(newTab)) return;
    setTab(newTab);
    const next = new URLSearchParams(searchParams);
    if (newTab === "Overview") {
      next.delete("tab");
    } else {
      next.set("tab", newTab);
    }
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    const qTab = resolveTabName(searchParams.get("tab"));
    if (tabs.includes(qTab) && qTab !== tab) {
      setTab(qTab);
    }
  }, [searchParams, tabs, tab]);

  useEffect(() => {
    const stateNotice = (location.state as { notice?: string } | null)?.notice;
    if (stateNotice) {
      setNotice(stateNotice);
    }
  }, [location.state]);

  const load = async () => {
    try {
      const [projectResult, documentResult, approvalResult] = await Promise.all(
        [
          api<Detail>(`/projects/${projectId}`),
          isClient ? { items: [] } : api<{ items: DocumentRow[] }>(`/projects/${projectId}/documents`),
          isClient ? { items: [] } : api<{ items: ApprovalRow[] }>(`/projects/${projectId}/approvals`),
        ],
      );
      setDetail(projectResult);
      setDocuments(documentResult.items);
      setApprovals(approvalResult.items);
      setError("");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Unable to load project",
      );
    }
  };

  useEffect(() => {
    void load();
  }, [projectId]);

  const run: Runner = async (action, success) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      setNotice(success);
      await load();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "The action could not be completed",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmAdminApproval = async () => {
    if (!detail || approving || !approveReason.trim()) return;
    setApproving(true);
    setApproveError(null);
    try {
      const idempotencyKey = crypto.randomUUID();
      const res = await api<{ id: string; status: string }>(
        `/projects/${projectId}/approve-by-admin`,
        {
          method: "POST",
          body: JSON.stringify({
            idempotencyKey,
            reason: approveReason.trim(),
          }),
        },
      );
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              project: {
                ...prev.project,
                status: res.status || "ACTIVE",
                approvalStatus: "APPROVED",
                hasPendingApproval: false,
                approvedAt: new Date().toISOString(),
              },
            }
          : prev,
      );
      setNotice("Project approved and activated successfully.");
      setApproveModalOpen(false);
      await load();
    } catch (err: any) {
      setApproveError(err?.message || "Failed to approve project");
    } finally {
      setApproving(false);
    }
  };

  const handleConfirmCompleteProject = async () => {
    if (!detail || completingProject) return;
    setCompletingProject(true);
    setCompleteProjectError(null);
    try {
      const idempotencyKey = crypto.randomUUID();
      const res = await api<{ id: string; status: string }>(
        `/projects/${projectId}/complete`,
        {
          method: "POST",
          body: JSON.stringify({
            idempotencyKey,
            reason: "Project marked as completed by administrator",
          }),
        },
      );
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              project: {
                ...prev.project,
                status: res.status || "COMPLETED",
                completed_at: new Date().toISOString(),
                completedAt: new Date().toISOString(),
              },
            }
          : prev,
      );
      setNotice("Project marked as Completed successfully.");
      setCompleteProjectOpen(false);
      await load();
    } catch (err: any) {
      setCompleteProjectError(err?.message || "Failed to complete project");
    } finally {
      setCompletingProject(false);
    }
  };

  const handleConfirmActivationChange = async () => {
    if (!detail || changingActivation) return;
    const nextStatus = detail.project.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    setChangingActivation(true);
    setActivationError(null);
    try {
      await api(`/projects/${projectId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextStatus }),
      });
      setDetail((current) => current ? {
        ...current,
        project: { ...current.project, status: nextStatus },
      } : current);
      setNotice(`Project is now ${nextStatus === "ACTIVE" ? "Active" : "Inactive"}.`);
      setActivationDialogOpen(false);
      window.dispatchEvent(new CustomEvent("tavattam:project-status-changed", {
        detail: { projectId, status: nextStatus },
      }));
      await load();
    } catch (reason) {
      setActivationError(reason instanceof Error ? reason.message : "Unable to change project status");
    } finally {
      setChangingActivation(false);
    }
  };

  if (error && !detail) return <ErrorNotice message={error} />;
  if (!detail)
    return <p className="p-8 text-sm text-stone-500">Loading project…</p>;
  const p = detail.project;
  const projectStages = detail.stages ?? [];
  const completedProjectStages = projectStages.filter((stage: any) => getStageStatusKey(stage) === "COMPLETED" || Boolean(stage.completedAt || stage.completed_at)).length;
  const projectProgress = projectStages.length > 0 ? Math.round((completedProjectStages / projectStages.length) * 100) : 0;
  const canAdminApprove =
    (user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER") &&
    p.status === "AWAITING_CLIENT_APPROVAL";
  const canToggleActivation =
    (user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER") &&
    user.permissions.includes("projects.update") &&
    (p.status === "ACTIVE" || p.status === "INACTIVE");

  return (
    <div className="space-y-4">
      <div>
        <Link
          to="/projects"
          className="mb-2 inline-flex items-center gap-1.5 text-xs text-stone-500 hover:text-stone-900 transition-colors"
        >
          <ArrowLeft size={14} /> Back to projects
        </Link>
        <div className="flex flex-col gap-0">
          <div className="flex w-full items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3"><span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-blue-100 text-[#2347B8]"><Layers size={20} /></span><div className="min-w-0"><h1 className="break-words text-xl font-extrabold tracking-tight text-[#17243B] sm:text-2xl">{p.name}</h1><p className="mt-0.5 flex items-start gap-1 text-xs text-[#69768B]"><MapPin size={13} className="mt-0.5 shrink-0" /> <span className="break-words">{p.address}</span></p></div></div>
          <div className="hidden flex-wrap items-center gap-2 lg:flex">
            {!canToggleActivation && <Badge value={p.status} />}
            {canToggleActivation && (
              <button
                type="button"
                role="switch"
                aria-checked={p.status === "ACTIVE"}
                onClick={() => {
                  setActivationError(null);
                  setActivationDialogOpen(true);
                }}
                className="inline-flex h-8 items-center gap-2 text-xs font-normal text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30 focus-visible:ring-offset-2"
              >
                <span className={cn(
                  "relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200",
                  p.status === "ACTIVE" ? "bg-[#345CF4]" : "bg-slate-200",
                )}>
                  <span className={cn(
                    "absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200",
                    p.status === "ACTIVE" ? "translate-x-4" : "translate-x-0",
                  )} />
                </span>
                {p.status === "ACTIVE" ? "Active" : "Inactive"}
              </button>
            )}
            {isClient && (
              <>
                {activeTab !== "Overview" && <Button variant="secondary" className="h-8 px-2.5 text-xs" onClick={() => handleTabChange("Overview")}>Overview</Button>}
                {canSeeProjectPayments && <Button variant="secondary" className="h-8 px-2.5 text-xs" onClick={() => handleTabChange("Payments & Requests")}>Payments & Requests</Button>}
                {canSeePaymentHistory && <Button variant="secondary" className="h-8 px-2.5 text-xs" onClick={() => handleTabChange("Payment History")}>Payment History</Button>}
              </>
            )}
            {walletEnabled && !isClient && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") && user?.permissions.includes("reports.read") && (
              <Link to={`/profit-loss?projectId=${projectId}`}>
                <Button variant="secondary" className="h-8 px-2.5 text-xs">
                  <BarChart3 size={14} className="mr-1" /> Profit &amp; Loss
                </Button>
              </Link>
            )}
            {!isClient && user?.permissions.includes("projects.update") && (
              <Link to={`/projects/${projectId}/edit`}>
                <Button variant="secondary" className="h-8 px-2.5 text-xs">
                  <Pencil size={14} className="mr-1" /> Edit project
                </Button>
              </Link>
            )}
            {!isClient && user?.role === "SUPER_ADMIN" && (
              <Button
                variant="danger"
                className="h-8 px-2.5 text-xs"
                onClick={() => {
                  setDeleteError(null);
                  setDeleteProjectOpen(true);
                }}
              >
                <Trash2 size={14} className="mr-1" /> Delete project
              </Button>
            )}
          </div>
          <div className="relative flex shrink-0 items-start gap-2 lg:hidden">
            <button type="button" aria-label="Project actions" aria-expanded={mobileActionsOpen} onClick={() => setMobileActionsOpen((open) => !open)} className="grid h-9 w-9 place-items-center rounded-lg border border-slate-200 bg-white text-slate-600"><MoreVertical size={18} /></button>
            {mobileActionsOpen && <div className="absolute right-0 top-11 z-20 w-44 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl"><Link to={`/projects/${projectId}/edit`} className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs ${!isClient && user?.permissions.includes("projects.update") ? "text-slate-700 hover:bg-slate-50" : "pointer-events-none text-slate-300"}`}><Pencil size={14} /> Edit Project</Link>{!isClient && user?.role === "SUPER_ADMIN" && <button type="button" onClick={() => { setDeleteError(null); setDeleteProjectOpen(true); setMobileActionsOpen(false); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-rose-600 hover:bg-rose-50"><Trash2 size={14} /> Delete Project</button>}</div>}
          </div>
          </div>
          <div className="mt-3 flex items-center gap-2 lg:hidden">
            {canToggleActivation && <button type="button" role="switch" aria-checked={p.status === "ACTIVE"} onClick={() => { setActivationError(null); setActivationDialogOpen(true); }} className="inline-flex h-9 items-center gap-2 rounded-lg px-1 text-xs text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30"><span className={cn("relative h-5 w-9 shrink-0 rounded-full", p.status === "ACTIVE" ? "bg-[#345CF4]" : "bg-slate-200")}><span className={cn("absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm", p.status === "ACTIVE" ? "translate-x-4" : "translate-x-0")} /></span><span>{p.status === "ACTIVE" ? "Active" : "Inactive"}</span></button>}
            {walletEnabled && !isClient && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") && user?.permissions.includes("reports.read") && <Link to={`/profit-loss?projectId=${projectId}`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-600"><BarChart3 size={15} /> Profit &amp; Loss</Link>}
          </div>
        </div>
      </div>
      {error && <ErrorNotice message={error} />}
      {notice && (
        <div className="rounded-lg border border-[#16A085]/30 bg-[#16A085]/10 px-3.5 py-2 text-xs font-semibold text-[#16A085]">
          {notice}
        </div>
      )}

      {(!isClient || clientPermissions?.project_progress) && <Card className="border-[#17243B] bg-[#17243B] p-4 text-white shadow-[0_8px_24px_rgba(23,36,59,0.16)] lg:hidden"><div className="flex items-center justify-between gap-3"><div><p className="text-xs font-semibold text-blue-100">Overall progress</p><p className="mt-2 text-3xl font-bold tabular-nums">{projectProgress}%</p></div><span className="text-xs text-blue-100/80">{completedProjectStages} completed · {Math.max(0, projectStages.length - completedProjectStages)} remaining</span></div><div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/15"><div className="h-full rounded-full bg-blue-300" style={{ width: `${projectProgress}%` }} /></div></Card>}

      <SectionErrorBoundary onReset={() => handleTabChange("Overview")}>
        {activeTab === "Overview" && (
          <Overview
            detail={detail}
            approvals={approvals}
            userRole={user?.role}
            busy={busy}
            onRefresh={load}
            canAdminApprove={canAdminApprove}
            onOpenAdminApprove={() => {
              setApproveReason("");
              setApproveError(null);
              setApproveModalOpen(true);
            }}
            onOpenCompleteProject={() => {
              setCompleteProjectError(null);
              setCompleteProjectOpen(true);
            }}
            onSwitchTab={(t) => handleTabChange(t)}
            onOpenGallery={(stage) => setGalleryModalStage({
              ...stage,
              projectId: stage.projectId || projectId,
              stageName: stage.stageName || stage.name || stage.name_snapshot || "Stage",
              projectName: stage.projectName || detail.project.name,
              departmentName:
                stage.departmentName ||
                detail.stageDepartments?.find((item) => item.stageId === stage.id)?.departmentName ||
                stage.subStages?.find((subStage: any) => subStage.departmentName)?.departmentName,
            })}
            onPreviewPhoto={(url, allUrls, index, details) => handleOpenPreview(url, allUrls, index, details)}
            onComplete={(stageId) =>
              void run(
                () =>
                  api(`/projects/${projectId}/stages/${stageId}/complete`, {
                    method: "POST",
                    body: JSON.stringify({
                      completionDate: new Date().toISOString().slice(0, 10),
                      notes: "Stage completed",
                      idempotencyKey: crypto.randomUUID(),
                    }),
                  }),
                "Stage completed.",
              )
            }
            onCompleteSubStage={(stageId, subStageId) =>
              void run(
                () =>
                  api(`/projects/${projectId}/stages/${stageId}/sub-stages/${subStageId}/complete`, {
                    method: "POST",
                    body: JSON.stringify({
                      completionDate: new Date().toISOString().slice(0, 10),
                      notes: "Sub-stage completed",
                      idempotencyKey: crypto.randomUUID(),
                    }),
                  }),
                "Sub-stage completed.",
              )
            }
            onApprove={() =>
              void run(
                () =>
                  api(`/projects/${projectId}/approve`, {
                    method: "POST",
                    body: JSON.stringify({
                      idempotencyKey: crypto.randomUUID(),
                      reason: "Initial project information approved",
                    }),
                  }),
                "Project approved and first stage activated.",
              )
            }
          />
        )}
        {activeTab === "Payments & Requests" && (
          <ProjectPaymentsTab
            projectId={projectId}
            detail={detail}
            user={user}
            busy={busy}
            onRefresh={() => void load()}
          />
        )}
        {activeTab === "Financial Summary" && (
          <FinancialSummaryTab
            projectId={projectId}
            onNavigateToTab={(t) => handleTabChange(t)}
          />
        )}
        {activeTab === "Payment History" && (
          <PaymentHistoryTab projectId={projectId} />
        )}
        {activeTab === "Expense Breakdown" && (
          <ExpenseBreakdownTab projectId={projectId} />
        )}
        {activeTab === "Cash Flow" && (
          <CashFlowTab projectId={projectId} />
        )}
        {activeTab === "Construction Stages" && (
          <Stages
            detail={detail}
            userRole={user?.role}
            busy={busy}
            onRefresh={load}
            onDeleteStage={(stage) => {
              setDeleteError(null);
              setStageToDelete({ id: stage.id, name: stage.name || stage.nameSnapshot || stage.name_snapshot });
            }}
            onDeleteSubStage={(stageId, sub) => {
              setDeleteError(null);
              setSubStageToDelete({ stageId, id: sub.id, name: sub.name || sub.nameSnapshot || sub.name_snapshot });
            }}
            onComplete={(stageId) =>
              void run(
                () =>
                  api(`/projects/${projectId}/stages/${stageId}/complete`, {
                    method: "POST",
                    body: JSON.stringify({
                      completionDate: new Date().toISOString().slice(0, 10),
                      notes: "Stage completed",
                      idempotencyKey: crypto.randomUUID(),
                    }),
                  }),
                "Stage completed.",
              )
            }
            onCompleteSubStage={(stageId, subStageId) =>
              void run(
                () =>
                  api(`/projects/${projectId}/stages/${stageId}/sub-stages/${subStageId}/complete`, {
                    method: "POST",
                    body: JSON.stringify({
                      completionDate: new Date().toISOString().slice(0, 10),
                      notes: "Sub-stage completed",
                      idempotencyKey: crypto.randomUUID(),
                    }),
                  }),
                "Sub-stage completed.",
              )
            }
          />
        )}
        {activeTab === "Labour Payments" && canUseLabourPayments && (
          <LabourPaymentsManager
            fixedProjectId={projectId}
            userRole={user?.role}
          />
        )}
        {(activeTab === "Accounts & Transfers" || activeTab === "Internal Accounts") && (
          <Finances
            detail={detail}
            user={user}
            busy={busy}
            projectId={projectId}
            run={run}
          />
        )}
        {activeTab === "Site Expenses" && (
          <SiteExpenses
            detail={detail}
            user={user}
            busy={busy}
            projectId={projectId}
            run={run}
            onDeleteExpense={(exp) => {
              setDeleteError(null);
              setExpenseToDelete({ id: exp.id, name: exp.description || "Expense" });
            }}
          />
        )}
        {activeTab === "Transaction History" && (
          <ProjectTransactionsTab projectId={projectId} />
        )}
        {activeTab === "Documents & Approvals" && (
          <DocumentsAndApprovals
            documents={documents}
            approvals={approvals}
            detail={detail}
            user={user}
            busy={busy}
            projectId={projectId}
            run={run}
            onDeleteDocument={(doc) => {
              setDeleteError(null);
              setDocumentToDelete(doc);
            }}
          />
        )}
        {activeTab === "Activity Logs" && (
          <Card className="divide-y divide-stone-100">
            {detail.activity.length ? (
              detail.activity.map((event) => (
                <div key={event.id} className="px-5 py-4">
                  <p className="text-sm font-medium">
                    {event.actionType.replaceAll("_", " ")}
                  </p>
                  <p className="mt-1 text-xs text-stone-500">
                    {new Date(event.createdAt).toLocaleString("en-IN")}
                    {event.notes ? ` · ${event.notes}` : ""}
                  </p>
                </div>
              ))
            ) : (
              <EmptyState title="No activity recorded" />
            )}
          </Card>
        )}
      </SectionErrorBoundary>

      {/* Approve Project Dialog */}
      <Dialog
        open={activationDialogOpen}
        title={p.status === "ACTIVE" ? "Deactivate Project" : "Activate Project"}
        onClose={() => {
          if (!changingActivation) {
            setActivationDialogOpen(false);
            setActivationError(null);
          }
        }}
      >
        <div className="space-y-4">
          <p className="text-sm text-stone-600">
            {p.status === "ACTIVE"
              ? "Deactivate this project? New operational activity will be paused while historical records remain available."
              : "Reactivate this project and allow operational activity to continue?"}
          </p>
          {activationError && <ErrorNotice message={activationError} />}
          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" disabled={changingActivation} onClick={() => setActivationDialogOpen(false)} className="h-9 px-4 text-xs">
              Cancel
            </Button>
            <Button type="button" disabled={changingActivation} onClick={() => void handleConfirmActivationChange()} className="h-9 px-4 text-xs">
              {changingActivation ? "Updating..." : p.status === "ACTIVE" ? "Deactivate" : "Activate"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Approve Project Dialog */}
      <Dialog
        open={approveModalOpen}
        title="Approve on Behalf of Client"
        onClose={() => {
          if (!approving) {
            setApproveModalOpen(false);
            setApproveError(null);
          }
        }}
      >
        <div className="space-y-4">
          <p className="text-sm text-stone-600">
            Confirm emergency approval on behalf of the client? This will activate the project and unlock construction stages.
          </p>

          <label className="block space-y-1 text-sm font-medium text-slate-700">
            <span>Approval reason <span className="text-red-500">*</span></span>
            <textarea required rows={3} maxLength={1000} value={approveReason}
              onChange={event => setApproveReason(event.target.value)}
              className="w-full rounded-xl border border-slate-300 p-2.5 text-sm font-normal focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
          </label>
          {approveError && <ErrorNotice message={approveError} />}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setApproveModalOpen(false);
                setApproveError(null);
              }}
              disabled={approving}
              className="h-9 px-4 text-xs font-medium"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              className="h-9 px-4 text-xs"
              onClick={handleConfirmAdminApproval}
              disabled={approving || !approveReason.trim()}
            >
              <Check size={14} />
              {approving ? "Approving..." : "Confirm Approval"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Complete Project Dialog */}
      <Dialog
        open={completeProjectOpen}
        title="Complete Project"
        onClose={() => {
          if (!completingProject) {
            setCompleteProjectOpen(false);
            setCompleteProjectError(null);
          }
        }}
      >
        <div className="space-y-4">
          <div className="rounded-lg bg-stone-50 border border-stone-200 p-3">
            <p className="text-[11px] text-stone-500 uppercase tracking-wider font-semibold">
              Project Name
            </p>
            <p className="text-sm font-bold text-stone-900 mt-0.5">
              {detail?.project.name}
            </p>
          </div>

          <p className="text-sm text-stone-600">
            Are you sure you want to mark this project as <strong>Completed</strong>? All required construction stages are finished. This will finalize the project lifecycle in the ERP.
          </p>

          <p className="text-xs text-stone-500">
            Historical records, expenses, stage timelines, and gallery photos will remain permanently preserved.
          </p>

          {completeProjectError && <ErrorNotice message={completeProjectError} />}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setCompleteProjectOpen(false);
                setCompleteProjectError(null);
              }}
              disabled={completingProject}
              className="h-9 px-4 text-xs font-medium"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              className="h-9 px-4 text-xs bg-blue-600 hover:bg-blue-700 text-white font-medium inline-flex items-center justify-center gap-1.5"
              onClick={handleConfirmCompleteProject}
              disabled={completingProject}
            >
              <CheckCircle2 size={14} />
              {completingProject ? "Completing..." : "Confirm Completion"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Delete Project Dialog */}
      <ConfirmDeleteDialog
        open={deleteProjectOpen}
        onClose={() => {
          setDeleteProjectOpen(false);
          setDeleteError(null);
        }}
        recordName={detail.project.name}
        recordType="project"
        warningMessage="Draft/test projects can be deleted if no posted financial ledger entries or completed payments exist. Financial history is strictly preserved."
        loading={isDeleting}
        error={deleteError}
        onConfirm={async () => {
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await api(`/projects/${projectId}`, { method: "DELETE" });
            navigate("/projects");
          } catch (err: any) {
            setDeleteError(err.message || "Failed to delete project");
          } finally {
            setIsDeleting(false);
          }
        }}
      />

      {/* Delete Stage Dialog */}
      <ConfirmDeleteDialog
        open={Boolean(stageToDelete)}
        onClose={() => {
          setStageToDelete(null);
          setDeleteError(null);
        }}
        recordName={stageToDelete?.name}
        recordType="stage"
        warningMessage="Stages with recorded expenses or completion evidence cannot be deleted."
        loading={isDeleting}
        error={deleteError}
        onConfirm={async () => {
          if (!stageToDelete) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await api(`/projects/${projectId}/stages/${stageToDelete.id}`, { method: "DELETE" });
            setStageToDelete(null);
            await load();
          } catch (err: any) {
            setDeleteError(err.message || "Failed to delete stage");
          } finally {
            setIsDeleting(false);
          }
        }}
      />

      {/* Delete Sub-stage Dialog */}
      <ConfirmDeleteDialog
        open={Boolean(subStageToDelete)}
        onClose={() => {
          setSubStageToDelete(null);
          setDeleteError(null);
        }}
        recordName={subStageToDelete?.name}
        recordType="sub-stage"
        loading={isDeleting}
        error={deleteError}
        onConfirm={async () => {
          if (!subStageToDelete) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await api(`/projects/${projectId}/sub-stages/${subStageToDelete.id}`, { method: "DELETE" });
            setSubStageToDelete(null);
            await load();
          } catch (err: any) {
            setDeleteError(err.message || "Failed to delete sub-stage");
          } finally {
            setIsDeleting(false);
          }
        }}
      />

      {/* Delete Document Dialog */}
      <ConfirmDeleteDialog
        open={Boolean(documentToDelete)}
        onClose={() => {
          setDocumentToDelete(null);
          setDeleteError(null);
        }}
        recordName={documentToDelete?.title}
        recordType="document"
        loading={isDeleting}
        error={deleteError}
        onConfirm={async () => {
          if (!documentToDelete) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await api(`/projects/${projectId}/documents/${documentToDelete.id}`, { method: "DELETE" });
            setDocuments((prev) => prev.filter((d) => d.id !== documentToDelete.id));
            setDocumentToDelete(null);
          } catch (err: any) {
            setDeleteError(err.message || "Failed to delete document");
          } finally {
            setIsDeleting(false);
          }
        }}
      />

      {/* Delete Expense Dialog */}
      <ConfirmDeleteDialog
        open={Boolean(expenseToDelete)}
        onClose={() => {
          setExpenseToDelete(null);
          setDeleteError(null);
        }}
        recordName={expenseToDelete?.name}
        recordType="expense"
        warningMessage="Approved or paid expenses cannot be deleted to preserve financial audit history."
        loading={isDeleting}
        error={deleteError}
        onConfirm={async () => {
          if (!expenseToDelete) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await api(`/projects/${projectId}/expenses/${expenseToDelete.id}`, { method: "DELETE" });
            setExpenseToDelete(null);
            await load();
          } catch (err: any) {
            setDeleteError(err.message || "Failed to delete expense");
          } finally {
            setIsDeleting(false);
          }
        }}
      />
      {/* Photo Gallery Modal */}
      {galleryModalStage && (
        <PhotoGalleryModal
          stage={galleryModalStage}
          onClose={() => setGalleryModalStage(null)}
          onPreview={(url: string, allUrls?: string[], index?: number, details?: ImagePreviewDetails[]) => handleOpenPreview(url, allUrls, index, details)}
        />
      )}

      {/* Full-size Photo Preview Lightbox */}
      <ImagePreviewLightbox
        lightboxState={lightboxState}
        onClose={handleClosePreview}
        onPrev={handlePrevPhoto}
        onNext={handleNextPhoto}
      />
    </div>
  );
}

function ClientStageDetails({ stage, onClose, onPreviewPhoto }: {
  stage: Row;
  onClose: () => void;
  onPreviewPhoto?: (url: string, allUrls?: string[], index?: number, details?: ImagePreviewDetails[]) => void;
}) {
  const completed = stage.status === "COMPLETED";
  const inProgress = stage.status === "ACTIVE" || stage.status === "IN_PROGRESS";
  const startedAt = completed || inProgress ? stage.startedAt : null;
  const completedAt = completed ? stage.completedAt : null;
  const photos: Array<{ id: string; url: string; fileName: string; contentType?: string }> = completed ? stage.approvedPhotos ?? [] : [];
  const urls = photos.map((photo) => `${API_URL}${photo.url}`);

  return (
    <Card className="rounded-xl border border-[#345CF4]/40 bg-white p-4 sm:p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm sm:text-base font-medium text-stone-900">{stage.name}</h3>
        <div className="flex items-center gap-2">
          <Badge value={completed ? "COMPLETED" : inProgress ? "IN_PROGRESS" : "NOT_STARTED"} />
          <button type="button" onClick={onClose} className="rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700" aria-label="Collapse details">
            <X size={16} />
          </button>
        </div>
      </div>
      {(startedAt || completedAt) && (
        <dl className="mt-3 flex flex-wrap gap-4 text-xs">
          {startedAt && <Data label="Stage Started Date" value={formatDate(startedAt)} />}
          {completedAt && <Data label="Actual Completion Date" value={formatDate(completedAt)} />}
        </dl>
      )}
      {photos.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {photos.map((photo, index) => (
            <button type="button" key={photo.id} aria-label={`View ${photo.fileName}`}
              className="overflow-hidden rounded-lg border border-stone-200"
              onClick={() => onPreviewPhoto?.(`${API_URL}${photo.url}`, urls, index, photos.map((item) => ({ fileName: item.fileName, contentType: item.contentType })))}>
              {photo.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(photo.fileName || "") ? <div className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-1 text-[#345CF4]"><FileText className="h-8 w-8" /><span className="max-w-full truncate px-2 text-[10px] text-stone-600">{photo.fileName}</span></div> : <img src={urls[index]} alt={photo.fileName} className="aspect-[4/3] w-full object-cover" loading="lazy" />}
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}

function StageHeaderActions({
  stage, projectId, projectName, projectActive = true, busy, onComplete, onReviewRequest, onRefresh,
}: {
  stage: any;
  projectId: string;
  projectName?: string;
  projectActive?: boolean;
  busy?: boolean;
  onComplete?: (id: string) => void;
  onReviewRequest?: () => void;
  onRefresh?: () => Promise<void> | void;
}) {
  const { user, plan } = useAuth();
  const [requestOpen, setRequestOpen] = useState(false);
  const [reworkKey, setReworkKey] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [completionWarning, setCompletionWarning] = useState("");
  const [completionWarningFading, setCompletionWarningFading] = useState(false);
  useEffect(() => {
    if (Number(stage.incompleteTaskCount ?? 0) === 0) {
      setCompletionWarning("");
      setCompletionWarningFading(false);
    }
  }, [stage.incompleteTaskCount]);
  useEffect(() => {
    if (!completionWarning) return;
    const fadeTimer = window.setTimeout(() => setCompletionWarningFading(true), 3500);
    const dismissTimer = window.setTimeout(() => {
      setCompletionWarning("");
      setCompletionWarningFading(false);
    }, 4000);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(dismissTimer);
    };
  }, [completionWarning]);
  if (!user || user.role === "CLIENT") return null;
  const admin = user.role === "ADMIN" || user.role === "SUPER_ADMIN" || user.role === "OWNER";
  if (!admin && !stage.assignedToStage) return null;
  const completed = stage.status === "COMPLETED" || stage.displayStatus === "COMPLETED";
  const pending = Boolean(stage.hasPendingCompletionRequest) || [
    "AWAITING_APPROVAL",
    "AWAITING_ADMIN_APPROVAL",
    "AWAITING_CLIENT_APPROVAL",
  ].includes(stage.status) || [
    "AWAITING_APPROVAL",
    "AWAITING_ADMIN_APPROVAL",
    "AWAITING_CLIENT_APPROVAL",
  ].includes(stage.displayStatus);
  const requestable = !completed && !pending;
  const canRequest = projectActive && !admin && Boolean(plan?.features.includes("site_reviews")) &&
    user.permissions?.includes("project_stages.submit_completion");
  const canDirectComplete = projectActive && requestable && admin && user.permissions?.includes("project_stages.approve") &&
    !(stage.subStages ?? []).some((sub: any) => !["COMPLETED", "SKIPPED"].includes(sub.status));
  const tasksReady = stage.incompleteTaskCount === 0;
  const stageName = stage.name || stage.stageName || stage.name_snapshot || "Stage";
  const pendingSubmission = stage.pendingCompletionSubmission ?? null;
  const pendingRedoReview = pendingSubmission?.status === "PENDING_REDO_REVIEW";
  const ownsPendingRequest = Boolean(pendingSubmission?.submittedBy === user.id);
  const canViewPendingRedo = pendingRedoReview && (ownsPendingRequest || (admin && Boolean(onReviewRequest)));

  const viewPendingRequest = () => {
    if (onReviewRequest) {
      onReviewRequest();
    } else {
      setRequestOpen(true);
    }
  };

  const reopen = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!reworkKey || reason.trim().length < 2 || saving) return;
    setSaving(true);
    setError("");
    try {
      await api(`/projects/${projectId}/stages/${stage.id}/rework`, {
        method: "POST",
        body: JSON.stringify({ reason: reason.trim(), idempotencyKey: reworkKey }),
      });
      setReworkKey(null);
      await onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reopen this stage.");
    } finally {
      setSaving(false);
    }
  };

  return <>
    {admin && user.permissions?.includes("project_stages.approve") && stage.status === "COMPLETED" && stage.canRework && (
      <Button type="button" className="h-8 px-3.5 text-xs" disabled={busy} onClick={() => {
        setReason("");
        setError("");
        setReworkKey(crypto.randomUUID());
      }}>Rework</Button>
    )}
    {canViewPendingRedo && (
      <Button type="button" variant="secondary" className="h-7 px-2.5 text-[11px] border-rose-200 text-rose-700 hover:bg-rose-50" disabled={busy} onClick={viewPendingRequest}>
        View Request <Eye className="ml-1.5 h-3.5 w-3.5" />
      </Button>
    )}
    {!pendingRedoReview && pending && ownsPendingRequest && (
      <Button type="button" variant="secondary" className="h-7 px-2.5 text-[11px] border-blue-200 text-[#345CF4] hover:bg-blue-50" disabled={busy} onClick={() => setRequestOpen(true)}>
        Completion Request Sent <Pencil className="ml-1.5 h-3.5 w-3.5" />
      </Button>
    )}
    {requestable && canRequest && (
      <span className="relative inline-flex">
        <Button type="button" className="h-7 px-2.5 text-[11px] bg-[#345CF4] text-white hover:bg-[#2347D6]" disabled={busy}
          title={!tasksReady ? "Review pending tasks before requesting stage completion" : undefined}
          onClick={() => {
            const pendingTaskCount = Number(stage.incompleteTaskCount ?? 0);
            if (pendingTaskCount > 0) {
              setCompletionWarningFading(false);
              setCompletionWarning(
                `${pendingTaskCount} ${pendingTaskCount === 1 ? "task is" : "tasks are"} still pending.`,
              );
              return;
            }
            setRequestOpen(true);
          }}>Request Stage Completion</Button>
        {completionWarning && (
          <div role="alert" className={cn("absolute left-1/2 top-full z-50 mt-2 flex w-max max-w-[min(20rem,calc(100vw-2rem))] -translate-x-1/2 items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 shadow-md transition-opacity duration-500", completionWarningFading ? "opacity-0" : "opacity-100")}>
            <TriangleAlert className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
            <span>{completionWarning}</span>
          </div>
        )}
      </span>
    )}
    {canDirectComplete && onComplete && (
      <Button type="button" className="h-8 px-3.5 text-xs" disabled={busy || !tasksReady}
        onClick={() => setRequestOpen(true)}>Complete Stage</Button>
    )}
    {requestOpen && (
      <RequestCompletionModal
        stage={{ id: stage.id, projectId, projectName: projectName || "Project", stageName, subStages: stage.subStages ?? [] }}
        submission={pendingSubmission}
        adminCompletion={canDirectComplete}
        onClose={() => setRequestOpen(false)}
        onSuccess={async () => {
          setRequestOpen(false);
          await onRefresh?.();
        }}
      />
    )}
    <Dialog open={Boolean(reworkKey)} title={`Rework ${stageName}`} onClose={() => { if (!saving) setReworkKey(null); }}>
      <form onSubmit={reopen} className="space-y-3">
        <label className="label" htmlFor={`rework-reason-${stage.id}`}>Rework reason (required)</label>
        <textarea id={`rework-reason-${stage.id}`} className="textarea" required minLength={2} maxLength={4000}
          value={reason} onChange={(event) => setReason(event.target.value)} />
        {error && <ErrorNotice message={error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => setReworkKey(null)}>Cancel</Button>
          <Button type="submit" disabled={saving || reason.trim().length < 2}>{saving ? "Reopening…" : "Confirm Rework"}</Button>
        </div>
      </form>
    </Dialog>
  </>;
}

type LabourPickerOption = { id: string; name: string; roleName?: string };

function LabourMultiSelect({
  options,
  selectedIds,
  onChange,
  disabled = false,
  emptyMessage = "No labourers assigned to this project.",
}: {
  options: LabourPickerOption[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  emptyMessage?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const selected = options.filter((labour) => selectedIds.includes(labour.id));
  const query = search.trim().toLowerCase();
  const filtered = query
    ? options.filter((labour) => labour.name.toLowerCase().includes(query) || (labour.roleName ?? "").toLowerCase().includes(query))
    : options;

  return (
    <div className="relative">
      <div className="flex min-h-9 w-full items-center gap-1.5 rounded-md border border-stone-300 bg-white px-2 py-1 text-xs focus-within:border-[#345CF4] focus-within:ring-1 focus-within:ring-[#345CF4]/40">
        <div className="flex min-w-0 flex-1 flex-wrap gap-1">
          {selected.length > 0 ? selected.map((labour) => (
            <span key={labour.id} className="inline-flex max-w-full items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-[#345CF4]">
              <span className="truncate">{labour.name}</span>
              <button type="button" disabled={disabled} onClick={() => onChange(selectedIds.filter((id) => id !== labour.id))} aria-label={`Remove ${labour.name}`} className="shrink-0 rounded hover:bg-blue-100 disabled:opacity-50">
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          )) : (
            <button type="button" disabled={disabled} onClick={() => setOpen((value) => !value)} className="min-w-0 flex-1 text-left text-stone-500 disabled:opacity-50">Select labourers</button>
          )}
        </div>
        <button type="button" disabled={disabled} onClick={() => setOpen((value) => !value)} aria-label="Toggle labourer options" aria-expanded={open} className="shrink-0 rounded p-0.5 text-stone-500 hover:bg-stone-100 disabled:opacity-50">
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
        </button>
      </div>
      {open && (
        <div className="absolute z-20 mt-1 w-full rounded-md border border-stone-200 bg-white p-1.5 shadow-lg">
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by name or role" aria-label="Search labourers" autoFocus className="mb-1.5 h-8 w-full rounded-md border border-stone-300 px-2.5 text-xs focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]/40" />
          <div className="max-h-36 space-y-1 overflow-y-auto">
            {filtered.map((labour) => (
              <label key={labour.id} className="flex cursor-pointer items-center gap-2 rounded p-1 text-xs text-stone-800 transition-colors hover:bg-stone-50">
                <input type="checkbox" checked={selectedIds.includes(labour.id)} disabled={disabled} onChange={(event) => onChange(event.target.checked ? [...selectedIds, labour.id] : selectedIds.filter((id) => id !== labour.id))} className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-stone-300 text-[#345CF4] focus:ring-[#345CF4]" />
                <span className="min-w-0 truncate font-medium">{labour.name}</span>
                {labour.roleName && <span className="ml-auto shrink-0 text-[11px] text-stone-500">{labour.roleName}</span>}
              </label>
            ))}
            {filtered.length === 0 && <p className="px-1 py-2 text-center text-[11px] text-stone-500">{options.length === 0 ? emptyMessage : "No matching labourers"}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

function StageDateWiseTaskDetails({
  stage,
  projectId,
  projectName,
  projectActive = true,
  projectAssignments = [],
  userRole,
  canComplete,
  canReviewRequests = false,
  busy,
  onComplete,
  onCompleteSubStage,
  onReviewRequest,
  onBackToApproval,
  onClose,
  onOpenGallery,
  onPreviewPhoto,
  onRefresh,
}: {
  stage: any;
  projectId: string;
  projectName?: string;
  projectActive?: boolean;
  projectAssignments?: Array<{
    id?: string;
    employeeId?: string;
    fullName?: string;
    designation?: string;
    role?: string;
  }>;
  userRole?: string;
  canComplete?: boolean;
  canReviewRequests?: boolean;
  busy?: boolean;
  onComplete?: (id: string) => void;
  onCompleteSubStage?: (stageId: string, subStageId: string) => void;
  onReviewRequest?: () => void;
  onBackToApproval?: () => void;
  onClose: () => void;
  onOpenGallery?: () => void;
  onPreviewPhoto?: (url: string, allUrls?: string[], index?: number, details?: ImagePreviewDetails[]) => void;
  onRefresh?: () => Promise<void> | void;
}) {
  const { user } = useAuth();
  const [reviewProcessing, setReviewProcessing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [showRejectInput, setShowRejectInput] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");

  const handleReviewDecision = async (decision: "APPROVE" | "REDO", onBehalfOfClient = false) => {
    const pendingSubId = stage.pendingCompletionSubmission?.id;
    if (!pendingSubId || reviewProcessing) return;
    if (decision === "REDO" && rejectionReason.trim().length < 2) {
      setReviewError("Please provide a redo reason (minimum 2 characters).");
      return;
    }

    try {
      setReviewProcessing(true);
      setReviewError(null);
      await api(`/site/reviews/stages/${pendingSubId}`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          remarks:
            decision === "APPROVE"
              ? "Approved by administrator"
              : rejectionReason.trim(),
          idempotencyKey: crypto.randomUUID(),
          onBehalfOfClient,
        }),
      });
      setShowRejectInput(false);
      setRejectionReason("");
      await onRefresh?.();
      onClose();
    } catch (err: any) {
      setReviewError(
        err?.error?.message ||
        err?.message ||
        "Failed to process stage completion request.",
      );
    } finally {
      setReviewProcessing(false);
    }
  };
  const getTodayString = () => {
    return localIsoDate();
  };

  const todayString = useMemo(() => getTodayString(), []);
  const [fromDate, setFromDate] = useState<string>(todayString);
  const [toDate, setToDate] = useState<string>(todayString);
  const isTodayTaskView = fromDate === todayString && toDate === todayString;
  const [activeTaskAction, setActiveTaskAction] = useState<
    | { type: "add" }
    | { type: "edit"; taskId: string }
    | { type: "update"; taskId: string }
    | { type: "complete"; taskId: string }
    | { type: "evidence"; rowKey: string }
    | null
  >(null);
  const isAddingInlineTask = activeTaskAction?.type === "add" && isTodayTaskView;
  const [inlineTaskTitle, setInlineTaskTitle] = useState("");
  const [selectedAssigneeIds, setSelectedAssigneeIds] = useState<string[]>([]);
  const [inlineAssigneeData, setInlineAssigneeData] = useState<{
    isAdmin: boolean;
    myself: { id: string; name: string } | null;
    employees: Array<{ id: string; fullName: string; designation?: string }>;
    labourers: Array<{ id: string; name: string; roleName?: string }>;
  } | null>(null);
  const [loadingInlineAssignees, setLoadingInlineAssignees] = useState(false);
  const [selectedInlineLabourIds, setSelectedInlineLabourIds] = useState<string[]>([]);
  const [inlineTaskError, setInlineTaskError] = useState<string | null>(null);
  const [creatingInlineTask, setCreatingInlineTask] = useState(false);
  const inlineTaskInputRef = useRef<HTMLInputElement | null>(null);
  const [completingTaskId, setCompletingTaskId] = useState<string | null>(null);
  const [completionModalTask, setCompletionModalTask] = useState<any | null>(null);
  const [modalMode, setModalMode] = useState<"complete" | "update">("complete");
  const [modalDescription, setModalDescription] = useState("");
  const [modalPhotos, setModalPhotos] = useState<Array<{ id: string; file: File; previewUrl: string }>>([]);
  const [modalError, setModalError] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const captureInputRef = useRef<HTMLInputElement | null>(null);
  const [taskActionError, setTaskActionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [dailyUpdates, setDailyUpdates] = useState<any[]>([]);
  const [stageTasks, setStageTasks] = useState<any[]>([]);
  const [sitePhotos, setSitePhotos] = useState<any[]>([]);
  const [, setCompletionRecords] = useState<StageCompletionRecord[]>([]);
  const [selectedRecordKey, setSelectedRecordKey] = useState<string | null>(null);
  const [selectedEvidenceIndex, setSelectedEvidenceIndex] = useState(0);
  const labourTaskId = activeTaskAction?.type === "edit" ? activeTaskAction.taskId : null;
  const [labourTaskTitle, setLabourTaskTitle] = useState("");
  const [labourOptions, setLabourOptions] = useState<Array<{ id: string; name: string; roleName?: string }>>([]);
  const [labourIds, setLabourIds] = useState<string[]>([]);
  const [labourBusy, setLabourBusy] = useState(false);
  const [labourError, setLabourError] = useState<string | null>(null);

  const openLabourAssignment = async (taskId: string, taskTitle: string) => {
    setSelectedRecordKey(null);
    setSelectedEvidenceIndex(0);
    setActiveTaskAction({ type: "edit", taskId });
    setLabourTaskTitle(taskTitle);
    setLabourOptions([]);
    setLabourIds([]);
    setLabourError(null);
    setLabourBusy(true);
    try {
      const result = await api<{ title: string; labourers: Array<{ id: string; name: string; roleName?: string }>; assignedIds: string[] }>(`/tasks/${taskId}/labour-assignments`);
      setLabourTaskTitle(result.title);
      setLabourOptions(result.labourers);
      setLabourIds(result.assignedIds);
    } catch (error) {
      setLabourError(error instanceof Error ? error.message : "Unable to load labourers");
    } finally { setLabourBusy(false); }
  };

  const saveLabourAssignment = async () => {
    if (!labourTaskId) return;
    const title = labourTaskTitle.trim();
    if (!title) {
      setLabourError("Task title is required");
      return;
    }
    setLabourBusy(true);
    setLabourError(null);
    try {
      await api(`/tasks/${labourTaskId}/labour-assignments`, { method: "PUT", body: JSON.stringify({ title, labourIds }) });
      await fetchStageData(fromDate, toDate);
      setActiveTaskAction(null);
      setLabourTaskTitle("");
    } catch (error) {
      setLabourError(error instanceof Error ? error.message : "Unable to save labour assignments");
    } finally { setLabourBusy(false); }
  };

  const stageName = stage.name || stage.stageName || stage.name_snapshot || "Stage";

  const isStageCompleted = isCompletedStage(stage);

  const isStageAdmin = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER";
  const stageReadOnly = !isStageAdmin && !stage.assignedToStage;
  const canWorkInStage = projectActive && !stageReadOnly;
  const canCreateTask = canWorkInStage &&
    canCreateTaskForStageForUser(user, stage);
  const isAdminTaskCreator =
    user?.role === "ADMIN" ||
    user?.role === "SUPER_ADMIN" ||
    Boolean(canComplete);
  const canOverrideTaskAssignment =
    isAdminTaskCreator ||
    Boolean(user?.permissions?.includes("tasks.complete"));
  const projectEmployees = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ employeeId: string; fullName: string; roleLabel: string }> = [];
    for (const assignment of projectAssignments) {
      const empId = assignment.employeeId || "";
      if (!empId || seen.has(empId)) continue;
      seen.add(empId);
      const roleLabel = assignment.designation || (assignment.role ? assignment.role.replaceAll("_", " ") : "");
      list.push({
        employeeId: empId,
        fullName: assignment.fullName || "Unnamed Employee",
        roleLabel,
      });
    }
    return list;
  }, [projectAssignments]);
  const initializedStageIdRef = useRef<string | null>(null);
  const skipNextFetchKeyRef = useRef<string | null>(null);
  const activeRequestIdRef = useRef(0);

  // Clear selected record when user switches stages or changes the date range
  useEffect(() => {
    setSelectedRecordKey(null);
    setTaskActionError(null);
    if (!isTodayTaskView && activeTaskAction?.type === "add") {
      setActiveTaskAction(null);
      setInlineTaskTitle("");
      setSelectedAssigneeIds([]);
      setSelectedInlineLabourIds([]);
      setInlineTaskError(null);
    }
  }, [stage.id, fromDate, toDate]);

  // Reset inline creation & stage completion validation errors on stage change
  useEffect(() => {
    setActiveTaskAction(null);
    setInlineTaskTitle("");
    setSelectedAssigneeIds([]);
    setSelectedInlineLabourIds([]);
    setInlineTaskError(null);
  }, [stage.id]);

  // Auto-focus inline task input when opened....
  useEffect(() => {
    if (isAddingInlineTask) {
      inlineTaskInputRef.current?.focus();
    }
  }, [isAddingInlineTask]);

  // Load assignee options for inline task creation
  useEffect(() => {
    if (!isAddingInlineTask) return;
    let cancelled = false;
    const fetchAssignees = async () => {
      try {
        setLoadingInlineAssignees(true);
        const res = await api<{
          isAdmin: boolean;
          myself: { id: string; name: string } | null;
          employees: Array<{ id: string; fullName: string; designation?: string }>;
          labourers: Array<{ id: string; name: string; roleName?: string }>;
        }>(`/tasks/assignee-options?projectId=${projectId}&stageId=${stage.id}`);
        if (!cancelled && res) {
          setInlineAssigneeData(res);
          if (res.isAdmin) {
            setSelectedAssigneeIds(res.employees?.[0]?.id ? [res.employees[0].id] : []);
          }
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoadingInlineAssignees(false);
      }
    };
    fetchAssignees();
    return () => {
      cancelled = true;
    };
  }, [isAddingInlineTask, projectId, stage.id]);

  const fetchStageData = async (
    rangeFrom = fromDate,
    rangeTo = toDate,
    autoComputeCompletedRange = false,
  ) => {
    const requestId = ++activeRequestIdRef.current;
    setLoading(true);
    try {
      const sitePromise = api<any>(`/site/stages/${projectId}`);

      if (autoComputeCompletedRange) {
        const discoveryParams = new URLSearchParams({
          projectId,
          stageId: stage.id,
        });
        const [allDailyRes, allTasksRes, siteRes] = await Promise.allSettled([
          api<{ items: any[] }>(`/tasks/daily-updates?${discoveryParams.toString()}`),
          api<{ items: any[] }>(`/tasks?${discoveryParams.toString()}`),
          sitePromise,
        ]);

        if (requestId !== activeRequestIdRef.current) return;

        const allDailyItems =
          allDailyRes.status === "fulfilled" && Array.isArray(allDailyRes.value.items)
            ? allDailyRes.value.items
            : [];
        const allTaskItems =
          allTasksRes.status === "fulfilled" && Array.isArray(allTasksRes.value.items)
            ? allTasksRes.value.items
            : [];

        let nextCompletionRecords: StageCompletionRecord[] = [];
        let nextSitePhotos: any[] = [];
        let matchingSiteStage: { completedAt?: string | null; createdAt?: string | null } | null = null;
        if (siteRes.status === "fulfilled" && siteRes.value) {
          const extracted = extractStageCompletionData(siteRes.value, stage.id, stage.subStages);
          nextCompletionRecords = extracted.completionRecords;
          nextSitePhotos = extracted.siteProgressPhotos;
          if (Array.isArray(siteRes.value.stages)) {
            matchingSiteStage =
              siteRes.value.stages.find((item: any) => item.id === stage.id) ?? null;
          }
        }

        const computedRange = computeCompletedStageDateRange({
          stage,
          tasks: allTaskItems,
          dailyUpdates: allDailyItems,
          completionRecords: nextCompletionRecords,
          siteProgressPhotos: nextSitePhotos,
          siteStage: matchingSiteStage,
          fallbackDate: todayString,
        });

        const rangeParams = new URLSearchParams({
          projectId,
          stageId: stage.id,
          fromDate: computedRange.fromDate,
          toDate: computedRange.toDate,
        });
        const [filteredDailyRes, filteredTasksRes] = await Promise.allSettled([
          api<{ items: any[] }>(`/tasks/daily-updates?${rangeParams.toString()}`),
          api<{ items: any[] }>(`/tasks?${rangeParams.toString()}`),
        ]);

        if (requestId !== activeRequestIdRef.current) return;

        setDailyUpdates(
          filteredDailyRes.status === "fulfilled" && Array.isArray(filteredDailyRes.value.items)
            ? filteredDailyRes.value.items
            : allDailyItems,
        );
        setStageTasks(
          filteredTasksRes.status === "fulfilled" && Array.isArray(filteredTasksRes.value.items)
            ? filteredTasksRes.value.items
            : allTaskItems,
        );
        setCompletionRecords(nextCompletionRecords);
        setSitePhotos(nextSitePhotos);

        if (computedRange.fromDate !== rangeFrom || computedRange.toDate !== rangeTo) {
          skipNextFetchKeyRef.current = `${stage.id}:${computedRange.fromDate}:${computedRange.toDate}`;
          setFromDate(computedRange.fromDate);
          setToDate(computedRange.toDate);
        }
        return;
      }

      const queryParams = new URLSearchParams({
        projectId,
        stageId: stage.id,
        fromDate: rangeFrom,
        toDate: rangeTo,
      });
      const [dailyRes, tasksRes, siteRes] = await Promise.allSettled([
        api<{ items: any[] }>(`/tasks/daily-updates?${queryParams.toString()}`),
        api<{ items: any[] }>(`/tasks?${queryParams.toString()}`),
        sitePromise,
      ]);

      if (requestId !== activeRequestIdRef.current) return;

      if (dailyRes.status === "fulfilled" && Array.isArray(dailyRes.value.items)) {
        setDailyUpdates(dailyRes.value.items);
      } else {
        setDailyUpdates([]);
      }

      if (tasksRes.status === "fulfilled" && Array.isArray(tasksRes.value.items)) {
        setStageTasks(tasksRes.value.items);
      } else {
        setStageTasks([]);
      }

      if (siteRes.status === "fulfilled" && siteRes.value) {
        const { completionRecords: nextRecords, siteProgressPhotos } =
          extractStageCompletionData(siteRes.value, stage.id, stage.subStages);
        setCompletionRecords(nextRecords);
        setSitePhotos(siteProgressPhotos);
      } else {
        setCompletionRecords([]);
        setSitePhotos([]);
      }
    } catch (err) {
      if (requestId === activeRequestIdRef.current) {
        console.error("Failed to load stage tasks and updates", err);
      }
    } finally {
      if (requestId === activeRequestIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    const fetchKey = `${stage.id}:${fromDate}:${toDate}`;
    if (skipNextFetchKeyRef.current === fetchKey) {
      skipNextFetchKeyRef.current = null;
      return;
    }

    if (initializedStageIdRef.current !== stage.id) {
      initializedStageIdRef.current = stage.id;
      if (isStageCompleted) {
        fetchStageData(fromDate, toDate, true);
        return;
      }
      if (fromDate !== todayString || toDate !== todayString) {
        setFromDate(todayString);
        setToDate(todayString);
        return;
      }
    }

    fetchStageData(fromDate, toDate, false);
  }, [projectId, stage.id, fromDate, toDate, todayString, isStageCompleted]);

  // Group daily updates by taskId (for photo counts & remarks) and separate independent updates
  const updatesByTaskId = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const u of dailyUpdates) {
      if (u.taskId) {
        const list = map.get(u.taskId) ?? [];
        list.push(u);
        map.set(u.taskId, list);
      }
    }
    return map;
  }, [dailyUpdates]);

  const independentDailyUpdates = useMemo(() => {
    const taskIdSet = new Set(stageTasks.map((t) => t.id));
    return dailyUpdates
      .filter((u) => !u.taskId || !taskIdSet.has(u.taskId))
      .sort((a, b) => new Date(b.createdAt || b.submissionDate || 0).getTime() - new Date(a.createdAt || a.submissionDate || 0).getTime());
  }, [dailyUpdates, stageTasks]);

  // Unified task list for the selected date range (supports pending, in-progress, completed, and completed stages)
  const displayTaskItems = useMemo(() => {
    const items: Array<{
      id: string;
      title: string;
      description: string;
      status: string;
      isCompleted: boolean;
      myCompleted: boolean;
      isAssignedToTask: boolean;
      isCarriedForward: boolean;
      carriedForwardAt?: string | null;
      reopenedAt?: string | null;
      originalAssignedDate?: string;
      taskDate: string;
      assignedNames: string;
      assignedEmployeeNames: string;
      assignedLabourNames: string;
      assignedToType?: "EMPLOYEE" | "LABOUR";
      assignedLabourName?: string | null;
      assignedLabourIds?: string[];
      createdBy?: string;
      createdByName?: string | null;
      createdAt?: string | null;
      updatedByNames: string[];
      completedAt?: string | null;
      completedByName?: string | null;
      photos: TaskEvidencePhoto[];
      photoCount: number;
      latestRemarks?: string;
      isDailyUpdateTask: boolean;
      sortTime: number;
      evidenceTask: StageTaskItem;
    }> = [];

    for (const t of stageTasks) {
      const linkedUpdates = updatesByTaskId.get(t.id) ?? [];
      const photos = collectTaskPhotos(t.photos, linkedUpdates, API_URL);
      const taskDate = t.taskDate || t.originalAssignedDate || t.dueDate || (t.createdAt ? t.createdAt.slice(0, 10) : "");
      const assignedList = Array.isArray(t.assignedEmployees) ? t.assignedEmployees : [];
      const isLegacyLabourOwner =
        t.assignedToType === "LABOUR" && assignedList.length === 0 && t.createdBy === user?.id;
      const isAssignedToTask = Boolean(
        assignedList.some(
          (e: any) =>
            (user?.employeeId &&
              (e.employeeId === user.employeeId || e.id === user.employeeId)) ||
            (user?.id && e.userId === user.id),
        ),
      ) || isLegacyLabourOwner;
      const myCompleted = Boolean(
        assignedList.some(
          (e: any) =>
            ((user?.employeeId &&
              (e.employeeId === user.employeeId || e.id === user.employeeId)) ||
              (user?.id && e.userId === user.id)) &&
            Boolean(e.completedAt),
        ),
      );
      const isCompleted =
        t.status === "COMPLETED" ||
        t.originalStatus === "COMPLETED";
      const isLabour = t.assignedToType === "LABOUR";
      const assignedEmployeeNames =
        assignedList.map((e: any) => e.fullName).filter(Boolean).join(", ") ||
        (isLabour ? t.createdByName || "" : "");
      const assignedLabourNames = isLabour ? t.assignedLabourName || "" : "";
      const assignedNames = isLabour
        ? (t.assignedLabourName ? `${t.assignedLabourName} (Labour)` : "Labour")
        : (assignedList.map((e: any) => e.fullName).filter(Boolean).join(", ") || (Array.isArray(t.assignedNames) ? t.assignedNames.join(", ") : "") || "Unassigned");
      const updatedByNames = Array.from(
        new Set(
          linkedUpdates
            .map((u: any) => u.employeeName || u.createdByName)
            .filter((name: unknown): name is string => typeof name === "string" && name.trim().length > 0),
        ),
      );
      const normalizedStatus: StageTaskItem["status"] =
        isCompleted ? "COMPLETED" : t.status === "PENDING" ? "IN_PROGRESS" : (t.status || "IN_PROGRESS");

      items.push({
        id: t.id,
        title: t.title,
        description: t.description || "",
        status: t.status || "IN_PROGRESS",
        isCompleted,
        myCompleted,
        isAssignedToTask,
        isCarriedForward: Boolean(t.isCarriedForward),
        carriedForwardAt: t.carriedForwardAt || null,
        reopenedAt: t.reopenedAt || null,
        originalAssignedDate: t.originalAssignedDate,
        taskDate,
        assignedNames,
        assignedEmployeeNames,
        assignedLabourNames,
        assignedToType: t.assignedToType,
        assignedLabourName: t.assignedLabourName,
        assignedLabourIds: t.assignedLabourIds ?? [],
        createdBy: t.createdBy,
        createdByName: t.createdByName,
        createdAt: t.createdAt || null,
        updatedByNames,
        completedAt: t.completedAt || null,
        completedByName: t.completedByName || t.completedBy?.fullName || null,
        photos,
        photoCount: photos.length,
        latestRemarks: linkedUpdates[0]?.remarks || t.latestUpdate?.remarks || "",
        isDailyUpdateTask: false,
        sortTime: new Date(
          t.completedAt || linkedUpdates[0]?.createdAt || t.dueDate || t.createdAt || 0,
        ).getTime(),
        evidenceTask: {
          id: t.id,
          projectId,
          projectName: projectName || "Project",
          projectCode: t.projectCode || "",
          projectStageId: stage.id,
          stageName: t.stageName || stageName,
          title: t.title,
          description: t.description || "",
          dueDate: t.dueDate,
          taskDate,
          originalAssignedDate: t.originalAssignedDate,
          priority: t.priority || "MEDIUM",
          status: normalizedStatus,
          assignedEmployees: assignedList,
          completedAssigneesCount: t.completedAssigneesCount ?? 0,
          totalAssigneesCount: t.totalAssigneesCount ?? assignedList.length,
          latestUpdate: t.latestUpdate ?? null,
          isDailyUpdateTask: false,
          photos,
          photoCount: photos.length,
          createdAt: t.createdAt,
          completedAt: t.completedAt,
          completedByName: t.completedByName || t.completedBy?.fullName,
        },
      });
    }

    for (const u of independentDailyUpdates) {
      const taskId = u.taskId || u.id;
      const taskDate = u.submissionDate || (u.createdAt ? u.createdAt.slice(0, 10) : "");
      const employeeName = u.employeeName || u.createdByName || "Site Employee";
      const photos = collectTaskPhotos(u.photos, [], API_URL);
      items.push({
        id: taskId,
        title: u.taskTitle || u.title || "Daily Task Update",
        description: u.remarks || "",
        status: u.status || "COMPLETED",
        isCompleted: true,
        myCompleted: true,
        isAssignedToTask: false,
        isCarriedForward: false,
        carriedForwardAt: null,
        taskDate,
        assignedNames: employeeName,
        assignedEmployeeNames: employeeName,
        assignedLabourNames: "",
        createdAt: u.createdAt || null,
        updatedByNames: [employeeName],
        completedAt: u.createdAt || u.submissionDate || null,
        completedByName: employeeName,
        photos,
        photoCount: photos.length,
        latestRemarks: u.remarks || "",
        isDailyUpdateTask: true,
        sortTime: new Date(u.createdAt || u.submissionDate || 0).getTime(),
        evidenceTask: {
          id: taskId,
          projectId,
          projectName: projectName || "Project",
          projectCode: u.projectCode || "",
          projectStageId: stage.id,
          stageName,
          title: u.taskTitle || u.title || "Daily Task Update",
          description: u.remarks || "",
          taskDate,
          priority: "MEDIUM",
          status: "COMPLETED",
          assignedEmployees: [
            {
              id: u.employeeId || taskId,
              employeeId: u.employeeId || taskId,
              fullName: employeeName,
            },
          ],
          completedAssigneesCount: 1,
          totalAssigneesCount: 1,
          isDailyUpdateTask: true,
          photos,
          photoCount: photos.length,
          remarks: u.remarks || "",
          submissionDate: u.submissionDate,
          createdAt: u.createdAt,
          completedAt: u.createdAt || u.submissionDate,
          completedByName: employeeName,
        },
      });
    }

    return items.sort((a, b) => b.sortTime - a.sortTime);
  }, [stageTasks, updatesByTaskId, independentDailyUpdates, projectId, projectName, stage.id, stageName, user?.employeeId, user?.id]);

  // Completion requests are approval records, not daily task-list entries.
  const filteredCompletionRecords: StageCompletionRecord[] = [];

  const totalRecords = displayTaskItems.length + filteredCompletionRecords.length;

  // Standalone site progress photos recorded within the selected date range (inclusive)
  const filteredSitePhotos = useMemo(() => {
    return sitePhotos.filter((p) => {
      const d = toLocalIsoDate(p.createdAt);
      return Boolean(d && d >= fromDate && d <= toDate);
    });
  }, [sitePhotos, fromDate, toDate]);

  const hasDataForRange =
    displayTaskItems.length > 0 ||
    filteredCompletionRecords.length > 0 ||
    filteredSitePhotos.length > 0;

  const renderPhotoEvidenceGrid = (
    photos: Array<{
      id?: string;
      url: string;
      fileName?: string;
      contentType?: string;
      createdAt?: string | null;
      employeeName?: string | null;
      submissionDate?: string | null;
      description?: string | null;
    }>,
  ) => {
    if (photos.length === 0) {
      return (
        <div className="flex items-center justify-center py-6 text-center">
          <p className="text-xs text-stone-400">
            No photo evidence uploaded for this task.
          </p>
        </div>
      );
    }

    const allUrls = photos.map((photo) => photo.url);
    const activeIndex = Math.min(selectedEvidenceIndex, photos.length - 1);
    const selectedPhoto = photos[activeIndex]!;
    return (
      <div className="mx-auto w-full max-w-xl space-y-2.5">
        <div className="relative">
          <button type="button" onClick={() => onPreviewPhoto?.(selectedPhoto.url, allUrls, activeIndex, photos.map((photo) => ({ fileName: photo.fileName, contentType: photo.contentType })))} title={selectedPhoto.fileName || `View attachment ${activeIndex + 1}`} className="group flex h-[220px] w-full items-center justify-center overflow-hidden rounded-lg border border-stone-200 bg-stone-50 transition hover:border-[#345CF4] focus:outline-none focus:ring-2 focus:ring-[#345CF4]/40 sm:h-[280px]">
            {selectedPhoto.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(selectedPhoto.fileName || "") ? <div className="flex flex-col items-center gap-2 text-[#345CF4]"><FileText className="h-12 w-12" /><span className="max-w-full truncate px-3 text-xs text-stone-600">{selectedPhoto.fileName || "Document"}</span></div> : <img src={selectedPhoto.url} alt={selectedPhoto.fileName || `Evidence photo ${activeIndex + 1}`} className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]" />}
          </button>
          {photos.length > 1 && (
            <>
              <button type="button" onClick={() => setSelectedEvidenceIndex((activeIndex - 1 + photos.length) % photos.length)} aria-label="Previous evidence image" className="absolute left-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-stone-700 shadow-md transition hover:bg-white hover:text-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/40 sm:h-9 sm:w-9">
                <ChevronLeft className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
              </button>
              <button type="button" onClick={() => setSelectedEvidenceIndex((activeIndex + 1) % photos.length)} aria-label="Next evidence image" className="absolute right-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-stone-700 shadow-md transition hover:bg-white hover:text-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/40 sm:h-9 sm:w-9">
                <ChevronRight className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
        {photos.length > 1 && (
          <div className="overflow-x-auto pb-1" aria-label="Task evidence thumbnails">
            <div className="flex min-w-full w-max justify-center gap-2">
              {photos.map((photo, index) => (
                <button key={photo.id || `${photo.url}-${index}`} type="button" onClick={() => setSelectedEvidenceIndex(index)} aria-label={`Select evidence image ${index + 1}`} aria-pressed={index === activeIndex} className={cn("h-14 w-14 shrink-0 overflow-hidden rounded-md border-2 bg-stone-50 transition focus:outline-none focus:ring-2 focus:ring-[#345CF4]/30 sm:h-16 sm:w-16", index === activeIndex ? "border-[#345CF4]" : "border-stone-200 hover:border-stone-400")}>
                  {photo.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(photo.fileName || "") ? <FileText className="mx-auto h-6 w-6 text-[#345CF4]" /> : <img src={photo.url} alt="" className="h-full w-full object-cover" loading="lazy" />}
                </button>
              ))}
            </div>
          </div>
        )}
        {(selectedPhoto.employeeName || selectedPhoto.createdAt || selectedPhoto.submissionDate || selectedPhoto.description) && (
          <div className="space-y-0.5 px-0.5">
            {(selectedPhoto.employeeName || selectedPhoto.createdAt || selectedPhoto.submissionDate) && (
              <p className="text-[11px] text-stone-500">
                {selectedPhoto.employeeName || ""}
                {selectedPhoto.employeeName && (selectedPhoto.createdAt || selectedPhoto.submissionDate) ? " · " : ""}
                {selectedPhoto.createdAt
                  ? formatTaskMetadataDateTime(selectedPhoto.createdAt)
                  : selectedPhoto.submissionDate
                    ? formatDate(selectedPhoto.submissionDate)
                    : ""}
              </p>
            )}
            {selectedPhoto.description && <p className="break-words text-xs text-stone-700">{selectedPhoto.description}</p>}
          </div>
        )}
      </div>
    );
  };

  const handleSelectRecord = (rowKey: string) => {
    setActiveTaskAction({ type: "evidence", rowKey });
    setSelectedEvidenceIndex(0);
    setSelectedRecordKey(rowKey);
  };

  const handleCreateInlineTask = async () => {
    if (creatingInlineTask || !canCreateTask || !isTodayTaskView) return;
    const trimmed = inlineTaskTitle.trim();
    if (!trimmed) {
      setInlineTaskError("Task title is required.");
      inlineTaskInputRef.current?.focus();
      return;
    }
    if (isAdminTaskCreator && selectedAssigneeIds.length === 0) {
      setInlineTaskError("Select at least one eligible employee.");
      return;
    }

    let assignedType: "EMPLOYEE" | "LABOUR" = "EMPLOYEE";
    let assignedEmployeeId: string | null = null;
    let assignedLabourId: string | null = null;
    let assignedLabourIds: string[] = [];

    if (isAdminTaskCreator) {
      assignedType = "EMPLOYEE";
    } else {
      if (selectedInlineLabourIds.length > 0) {
        assignedType = "LABOUR";
        assignedLabourIds = selectedInlineLabourIds;
        assignedLabourId = selectedInlineLabourIds[0] ?? null;
      } else {
        assignedType = "EMPLOYEE";
        assignedEmployeeId = inlineAssigneeData?.myself?.id || null;
      }
    }

    try {
      setCreatingInlineTask(true);
      setInlineTaskError(null);
      await api("/tasks", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          projectStageId: stage.id,
          title: trimmed,
          assignedType,
          assignedEmployeeId,
          assignedLabourId,
          assignedLabourIds,
          employeeIds: isAdminTaskCreator ? selectedAssigneeIds : (assignedEmployeeId ? [assignedEmployeeId] : []),
        }),
      });
      setInlineTaskTitle("");
      setSelectedAssigneeIds([]);
      setSelectedInlineLabourIds([]);
      setActiveTaskAction(null);
      await onRefresh?.();
      if (toDate < todayString) {
        setToDate(todayString);
      } else {
        await fetchStageData(fromDate, toDate);
      }
    } catch (err: any) {
      setInlineTaskError(
        err?.error?.message || err?.message || "Failed to create task",
      );
    } finally {
      setCreatingInlineTask(false);
    }
  };

  const closeCompletionModal = () => {
    if (completingTaskId) return;
    setActiveTaskAction(null);
    modalPhotos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
    setCompletionModalTask(null);
    setModalMode("complete");
    setModalDescription("");
    setModalPhotos([]);
    setModalError(null);
  };

  const handleModalFilesSelected = (files: File[]) => {
    if (files.length === 0) return;
    const accepted: Array<{ id: string; file: File; previewUrl: string }> = [];
    for (const file of files) {
      if (file.size <= 0) {
        setModalError(`"${file.name}" is empty.`);
        continue;
      }
      const extension = file.name.split(".").pop()?.toLowerCase() || "";
      const supportedDocument = [
        "application/pdf",
        "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ].includes(file.type) || ["pdf", "doc", "docx"].includes(extension);
      const supportedImage = file.type.startsWith("image/") || ["jpg", "jpeg", "png", "webp", "heic", "heif"].includes(extension);
      if (!supportedImage && !supportedDocument) {
        setModalError(`"${file.name}" is not a supported image or document.`);
        continue;
      }
      if (file.size > 10 * 1024 * 1024) {
        setModalError(`"${file.name}" must be smaller than 10 MB.`);
        continue;
      }
      accepted.push({ id: crypto.randomUUID(), file, previewUrl: URL.createObjectURL(file) });
    }
    if (accepted.length > 0) {
      setModalPhotos((current) => [...current, ...accepted]);
      setModalError(null);
    }
  };

  const removeModalPhoto = (id: string) => {
    setModalPhotos((current) => {
      const removed = current.find((photo) => photo.id === id);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return current.filter((photo) => photo.id !== id);
    });
  };

  const handleSubmitTaskCompletion = async () => {
    if (!canWorkInStage || !completionModalTask || modalPhotos.length === 0 || completingTaskId) return;

    const targetTask = completionModalTask;
    try {
      setCompletingTaskId(targetTask.id);
      setModalError(null);
      setTaskActionError(null);

      const form = new FormData();
      form.append("projectId", projectId);
      form.append("projectStageId", stage.id);
      form.append("taskId", targetTask.id);
      form.append("title", targetTask.title);
      const trimmedDescription = modalDescription.trim();
      if (trimmedDescription) {
        form.append("remarks", trimmedDescription);
      }
      for (const photo of modalPhotos) {
        form.append("photos", photo.file);
      }

      await api("/tasks/daily-updates", {
        method: "POST",
        body: form,
      });

      if (modalMode === "complete") {
        await api(`/tasks/${targetTask.id}/complete`, {
          method: "POST",
        });
      }

      modalPhotos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
      setCompletionModalTask(null);
      setActiveTaskAction(null);
      setModalMode("complete");
      setModalDescription("");
      setModalPhotos([]);
      setModalError(null);

      await Promise.all([onRefresh?.(), fetchStageData(fromDate, toDate)]);
    } catch (err: any) {
      setModalError(
        err?.error?.message ||
        err?.message ||
        (modalMode === "update"
          ? "Failed to upload photo update"
          : "Failed to upload photo and complete task"),
      );
    } finally {
      setCompletingTaskId(null);
    }
  };

  const handleOpenTaskPhotoModal = (task: any, mode: "complete" | "update") => {
    if (
      !canWorkInStage ||
      task.isCompleted ||
      task.isDailyUpdateTask ||
      isStageCompleted ||
      completingTaskId ||
      (!canOverrideTaskAssignment && !task.isAssignedToTask)
    ) {
      return;
    }
    modalPhotos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
    setModalMode(mode);
    setModalDescription("");
    setModalPhotos([]);
    setModalError(null);
    setTaskActionError(null);
    setSelectedRecordKey(null);
    setSelectedEvidenceIndex(0);
    setActiveTaskAction({ type: mode === "update" ? "update" : "complete", taskId: task.id });
    setCompletionModalTask(task);
  };

  const handleToggleTaskComplete = (task: any) => {
    handleOpenTaskPhotoModal(task, "complete");
  };

  const handleDeleteTask = async (task: any) => {
    if (!window.confirm(`Delete the incomplete task “${task.title}”? This cannot be undone.`)) return;
    try {
      setTaskActionError(null);
      await api(`/tasks/${task.id}`, { method: "DELETE" });
      if (selectedRecordKey === `task-${task.id}`) setSelectedRecordKey(null);
      await Promise.all([onRefresh?.(), fetchStageData(fromDate, toDate)]);
    } catch (err: any) {
      setTaskActionError(err?.error?.message || err?.message || "Unable to delete this task.");
    }
  };

  const handleRedoTask = async (task: any) => {
    if (!window.confirm(`Reopen “${task.title}” for redo? It will return to the assigned employee's current task list.`)) return;
    try {
      setTaskActionError(null);
      await api(`/tasks/${task.id}/reopen`, { method: "POST", body: JSON.stringify({ reason: "Redo requested by administrator" }) });
      setFromDate(todayString);
      setToDate(todayString);
      await Promise.all([onRefresh?.(), fetchStageData(todayString, todayString)]);
    } catch (err: any) {
      setTaskActionError(err?.error?.message || err?.message || "Unable to reopen this task.");
    }
  };


  return (
    <Card className="relative rounded-xl border border-[#345CF4]/40 bg-white p-4 sm:p-5 shadow-xs">
      {/* 1. Header: Stage name, status, view link, gallery, and close button */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 text-sm font-bold text-stone-900 sm:text-base">
            {[stage.departmentName, stageName, `Stage ${stage.sequence}`].filter(Boolean).join(" · ")}
          </h3>
          {stageReadOnly && <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">View Only</span>}
          <StageHeaderActions key={stage.id} stage={stage} projectId={projectId} projectName={projectName} projectActive={projectActive}
            busy={busy} onComplete={onComplete}
            onReviewRequest={onReviewRequest}
            onRefresh={async () => { await Promise.all([onRefresh?.(), fetchStageData(fromDate, toDate)]); }} />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onOpenGallery && (
            <button
              type="button"
              onClick={onOpenGallery}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[#345CF4]/20 bg-[#345CF4]/5 px-2.5 text-[11px] font-semibold text-[#345CF4] transition hover:bg-[#345CF4]/10"
              title="View Stage Gallery"
            >
              <Camera className="h-3.5 w-3.5" />
              View Stage Gallery
            </button>
          )}
          <Badge value={getStageApprovalBadgeValue(stage) ?? stage.status} />
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-stone-400 hover:text-stone-700 rounded-md hover:bg-stone-100 transition cursor-pointer"
            title="Collapse details"
            aria-label="Collapse details"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {stage.description && (
        <p className="mt-2.5 text-xs sm:text-[13px] text-stone-600 leading-relaxed">
          {stage.description}
        </p>
      )}

      {/* 2. Date Range Filter with Single-Day Navigation */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <Calendar className="w-4 h-4 text-[#345CF4]" />
          <span className="text-xs sm:text-[13px] font-bold text-stone-900">
            {isStageCompleted ? "Stage Tasks & Photo Evidence" : `Task List (${totalRecords})`}
          </span>
          {isStageCompleted && (
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
              Completed Stage ({displayTaskItems.length} task{displayTaskItems.length === 1 ? "" : "s"})
            </span>
          )}
          {!isTodayTaskView && (
            <button
              type="button"
              onClick={() => {
                setFromDate(todayString);
                setToDate(todayString);
              }}
              className="text-[11px] font-semibold text-[#345CF4] hover:underline cursor-pointer"
            >
              Reset to Today
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <TaskDateRangeControls
            idPrefix={`project-stage-${stage.id}`}
            fromDate={fromDate}
            toDate={toDate}
            maxDate={toDate > todayString ? toDate : todayString}
            todayDate={todayString}
            onChangeRange={(nextFrom, nextTo) => {
              setFromDate(nextFrom);
              setToDate(nextTo);
            }}
          />
        </div>
      </div>

      {/* 3. Two-Column Task Records & Photo Evidence Layout */}
      <div className="mt-4 w-full space-y-3">
        {loading ? (
          <div className="py-8 text-center text-xs text-stone-500">
            <div className="inline-block animate-spin rounded-full h-5 w-5 border-2 border-stone-300 border-t-[#345CF4] mb-2" />
            <p>Loading task records...</p>
          </div>
        ) : !hasDataForRange && !isAddingInlineTask ? (
          <div className="rounded-lg border border-dashed border-stone-200 bg-stone-50/70 px-4 py-5 text-center">
            <p className="text-xs sm:text-sm font-medium text-stone-600">No tasks available</p>
            {canCreateTask &&
              !isStageCompleted &&
              isTodayTaskView && (
                <button
                  type="button"
                  onClick={() => {
                    setInlineTaskError(null);
                    setSelectedRecordKey(null);
                    setSelectedEvidenceIndex(0);
                    setActiveTaskAction({ type: "add" });
                  }}
                  className="mt-3 inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-[#345CF4] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#2347D6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30 focus-visible:ring-offset-2 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Update Today&apos;s Task
                </button>
              )}
          </div>
        ) : (
          (() => {
            const selectedCompletion =
              filteredCompletionRecords.find(
                (record) => `completion-${record.id}` === selectedRecordKey,
              ) ?? null;
            const selectedTaskFromRecord =
              displayTaskItems.find((task) => `task-${task.id}` === selectedRecordKey) ?? null;
            const activePreviewTaskId =
              activeTaskAction?.type === "edit" || activeTaskAction?.type === "update" || activeTaskAction?.type === "complete"
                ? activeTaskAction.taskId
                : null;
            const activePreviewTask = activePreviewTaskId
              ? displayTaskItems.find((task) => task.id === activePreviewTaskId) ?? null
              : null;
            const selectedTask = activePreviewTask ?? selectedTaskFromRecord;
            return totalRecords > 0 || isAddingInlineTask || (canCreateTask && !isStageCompleted) ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                {/* Left Column: Task & Stage Completion List */}
                <div className="lg:col-span-5 min-w-0 space-y-2">
                  <div className="flex items-center justify-end gap-2 px-1">
                    {isTodayTaskView && canCreateTask && !isStageCompleted && !isAddingInlineTask && (
                      <button
                        type="button"
                        onClick={() => {
                          setInlineTaskError(null);
                          setSelectedRecordKey(null);
                          setSelectedEvidenceIndex(0);
                          setActiveTaskAction({ type: "add" });
                        }}
                        className="text-xs font-semibold text-[#345CF4] hover:text-[#2347D6] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Task
                      </button>
                    )}
                  </div>

                  {taskActionError && <ErrorNotice message={taskActionError} />}

                  {isAddingInlineTask && (
                    <div className="rounded-lg border border-[#345CF4]/50 bg-[#345CF4]/[0.03] p-3 space-y-2.5 ring-1 ring-[#345CF4]/10">
                      <div>
                        <div className="mb-2.5 flex items-center justify-between gap-2">
                          <label htmlFor={`new-task-title-${stage.id}`} className="block text-[11px] font-semibold text-stone-600">Task Title</label>
                          <div className="flex shrink-0 items-center gap-3">
                            <button type="button" disabled={creatingInlineTask} onClick={() => { setActiveTaskAction(null); setInlineTaskTitle(""); setSelectedAssigneeIds([]); setSelectedInlineLabourIds([]); setInlineTaskError(null); }} aria-label="Cancel adding task" title="Cancel" className="inline-flex size-[20px] items-center justify-center rounded-full bg-[#F8D7DA] text-[#DC0000] focus-visible:outline-none disabled:cursor-not-allowed">
                              <X size={12} strokeWidth={3} aria-hidden="true" />
                            </button>
                            <button type="button" disabled={creatingInlineTask} onClick={() => void handleCreateInlineTask()} aria-label="Save task" title="Save task" className="inline-flex size-[20px] items-center justify-center rounded-full bg-[#D4E8D4] text-[#008000] focus-visible:outline-none disabled:cursor-not-allowed">
                              <Check size={12} strokeWidth={3} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                        <input
                          id={`new-task-title-${stage.id}`}
                          ref={inlineTaskInputRef}
                          type="text"
                          value={inlineTaskTitle}
                          disabled={creatingInlineTask}
                          maxLength={200}
                          placeholder="Enter task title..."
                          onChange={(e) => {
                            setInlineTaskTitle(e.target.value);
                            if (inlineTaskError) setInlineTaskError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleCreateInlineTask();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              if (!creatingInlineTask) {
                                setActiveTaskAction(null);
                                setInlineTaskTitle("");
                                setSelectedAssigneeIds([]);
                                setSelectedInlineLabourIds([]);
                                setInlineTaskError(null);
                              }
                            }
                          }}
                          className="w-full rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs sm:text-[13px] text-stone-900 placeholder:text-stone-400 focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]/40"
                        />
                      </div>
                      <div className="space-y-1.5">
                        {loadingInlineAssignees ? (
                          <div className="flex items-center gap-2 p-1.5 text-xs text-stone-400">
                            <Loader2 className="w-3 h-3 animate-spin text-[#345CF4]" />
                            <span>Loading eligible assignees...</span>
                          </div>
                        ) : isAdminTaskCreator ? (
                          <>
                            <p className="text-[11px] font-semibold text-stone-600">
                              Assign To
                            </p>
                            {inlineAssigneeData?.employees && inlineAssigneeData.employees.length > 0 ? (
                              <div className="max-h-36 overflow-y-auto rounded-md border border-stone-200 bg-white p-1.5 space-y-1">
                                {inlineAssigneeData.employees.map((emp) => (
                                  <label
                                    key={emp.id}
                                    className="flex items-center gap-2 rounded p-1 hover:bg-stone-50 cursor-pointer text-xs transition-colors"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={selectedAssigneeIds.includes(emp.id)}
                                      disabled={creatingInlineTask}
                                      onChange={(e) => {
                                        setSelectedAssigneeIds((prev) =>
                                          e.target.checked
                                            ? [...prev, emp.id]
                                            : prev.filter((id) => id !== emp.id),
                                        );
                                      }}
                                      className="h-3.5 w-3.5 shrink-0 rounded border-stone-300 text-[#345CF4] focus:ring-[#345CF4] cursor-pointer"
                                    />
                                    <span className="min-w-0 font-medium text-stone-800 truncate">
                                      {emp.fullName}
                                    </span>
                                    {emp.designation && (
                                      <span className="ml-auto shrink-0 text-[11px] text-stone-500">
                                        {emp.designation}
                                      </span>
                                    )}
                                  </label>
                                ))}
                              </div>
                            ) : (
                              <div className="rounded-md border border-stone-200 bg-stone-50 p-2 text-[11px] text-stone-500">
                                No active employees assigned to this stage
                              </div>
                            )}
                          </>
                        ) : (
                          <div>
                            <p className="mb-1 text-[11px] font-semibold text-stone-600">
                              Assign Labourers
                            </p>
                            <LabourMultiSelect
                              options={inlineAssigneeData?.labourers ?? []}
                              selectedIds={selectedInlineLabourIds}
                              onChange={setSelectedInlineLabourIds}
                              disabled={creatingInlineTask}
                              emptyMessage="No labourers assigned to this project. This task will be assigned to you."
                            />
                          </div>
                        )}
                      </div>
                      {inlineTaskError && (
                        <p className="text-[11px] font-medium text-red-600">
                          {inlineTaskError}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    {filteredCompletionRecords.map((record) => {
                      const rowKey = `completion-${record.id}`;
                      const isSelected = selectedRecordKey === rowKey;
                      const completionTitle = record.subStageName
                        ? `Stage Completion · ${record.subStageName}`
                        : "Stage Completion";
                      const isCompletionChecked =
                        record.status === "APPROVED" ||
                        record.status === "COMPLETED" ||
                        (isStageCompleted && !["REDO_REQUIRED", "RETURNED", "REJECTED"].includes(record.status));
                      return (
                        <div key={rowKey} className="space-y-1.5">
                          <div
                            className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg border transition ${isSelected
                              ? "border-[#345CF4] bg-[#345CF4]/[0.05] ring-1 ring-[#345CF4]/20"
                              : "border-stone-200 bg-white hover:border-stone-300 hover:bg-stone-50/70"
                              }`}
                          >
                            <label
                              className="relative flex h-[18px] w-[18px] shrink-0 cursor-not-allowed items-center justify-center"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                checked={isCompletionChecked}
                                disabled
                                readOnly
                                aria-label={`${completionTitle} status`}
                                className="peer sr-only"
                              />
                              <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-stone-300 bg-white transition-colors peer-checked:border-[#345CF4] peer-checked:bg-[#345CF4]">
                                {isCompletionChecked && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                              </span>
                            </label>
                            <button
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => handleSelectRecord(rowKey)}
                              className="flex-1 min-w-0 text-left text-xs sm:text-[13px] font-medium text-stone-900 truncate cursor-pointer"
                            >
                              {completionTitle}
                            </button>
                          </div>

                          {isSelected && (
                            <div className="lg:hidden rounded-lg border border-stone-200 bg-white p-3">
                              {renderPhotoEvidenceGrid(record.photos)}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {displayTaskItems.map((task) => {
                      const rowKey = `task-${task.id}`;
                      const isSelected = selectedRecordKey === rowKey;
                      const isCompleted = Boolean(task.isCompleted);
                      const canUserCompleteTask =
                        canWorkInStage && (
                          canOverrideTaskAssignment ||
                          Boolean(task.isAssignedToTask)
                        );
                      const isCheckboxDisabled =
                        isCompleted ||
                        !canUserCompleteTask ||
                        Boolean(task.isDailyUpdateTask) ||
                        isStageCompleted ||
                        completingTaskId === task.id;
                      const canUploadTaskPhoto = !isCheckboxDisabled && user?.permissions.includes("tasks.submit_update");
                      const canEditTaskLabour =
                        canWorkInStage &&
                        !isStageCompleted &&
                        !isCompleted &&
                        !task.isDailyUpdateTask &&
                        (isStageAdmin || task.isAssignedToTask);
                      const canManageTaskLifecycle = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER";
                      return (
                        <div key={rowKey} className="space-y-1.5">
                          {labourTaskId !== task.id && (
                          <div
                            className={`w-full flex items-start gap-2.5 px-3 py-2.5 rounded-lg border transition ${isSelected
                              ? "border-[#345CF4] bg-[#345CF4]/[0.05] ring-1 ring-[#345CF4]/20"
                              : "border-stone-200 bg-white hover:border-stone-300 hover:bg-stone-50/70"
                              }`}
                          >
                            {!stageReadOnly ? <label
                              className={cn(
                                "relative mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center",
                                isCheckboxDisabled ? "cursor-not-allowed" : "cursor-pointer",
                              )}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                checked={isCompleted}
                                disabled={isCheckboxDisabled}
                                aria-label={`Mark "${task.title}" as completed`}
                                onChange={() => void handleToggleTaskComplete(task)}
                                className="peer sr-only"
                              />
                              <span
                                className={cn(
                                  "flex h-[18px] w-[18px] items-center justify-center rounded-full border border-stone-300 bg-white transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[#345CF4]/30 peer-focus-visible:ring-offset-2 peer-checked:border-[#345CF4] peer-checked:bg-[#345CF4]",
                                  isCheckboxDisabled && !isCompleted && "bg-stone-50 opacity-70",
                                )}
                              >
                                {isCompleted && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                              </span>
                            </label> : <span className="mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full border border-stone-300 text-emerald-700"
                              role="img" aria-label={isCompleted ? "Completed" : "Incomplete"}>{isCompleted && <Check size={13}/>}</span>}
                            <button
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => handleSelectRecord(rowKey)}
                              className="flex-1 min-w-0 text-left cursor-pointer"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="min-w-0 truncate text-xs font-medium text-stone-900 sm:text-[13px]">{task.title}</span>
                                {task.isCarriedForward && (
                                  <span className="shrink-0 rounded bg-orange-100 px-1.5 py-0.5 text-[9px] font-semibold leading-3 text-orange-700">
                                    Carried Forward
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-stone-500 truncate">
                                {task.assignedEmployeeNames || "Unassigned"}
                              </div>
                            </button>
                            {(canEditTaskLabour || canManageTaskLifecycle || canUploadTaskPhoto) && (
                              <div className="flex shrink-0 items-center gap-1">
                                {canUploadTaskPhoto && (
                                  <button type="button" aria-label="Upload task photo" title="Upload task photo"
                                    onClick={() => handleOpenTaskPhotoModal(task, "update")}
                                    className="inline-flex size-7 items-center justify-center rounded-full bg-blue-50 text-[#345CF4] hover:bg-blue-100">
                                    <Camera size={14}/>
                                  </button>
                                )}
                                {canEditTaskLabour && (
                                <button type="button" aria-label="Edit task" title="Edit task" aria-expanded={labourTaskId === task.id} onClick={(event) => { event.stopPropagation(); if (labourTaskId === task.id) { setActiveTaskAction(null); setLabourError(null); } else void openLabourAssignment(task.id, task.title); }} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-50 text-[#345CF4] transition-colors hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/40">
                                  <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                </button>
                                )}
                                {canManageTaskLifecycle && !isCompleted && !task.isDailyUpdateTask && (
                                  <button type="button" aria-label="Delete task" title="Delete task" onClick={(event) => { event.stopPropagation(); void handleDeleteTask(task); }} className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-red-50 text-red-600 transition-colors hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                )}
                                {canManageTaskLifecycle && user?.permissions?.includes("tasks.edit") && isCompleted && !task.isDailyUpdateTask && (
                                  <button type="button" aria-label="Redo task" title="Redo task" onClick={(event) => { event.stopPropagation(); void handleRedoTask(task); }} className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-amber-50 text-amber-700 transition-colors hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
                                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            )}
                            {Boolean(task.reopenedAt) && !isCompleted && (
                              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold leading-3 text-amber-700">Redo</span>
                            )}
                          </div>
                          )}

                          {labourTaskId === task.id && (
                            <div className="w-full rounded-lg border border-[#345CF4]/50 bg-[#345CF4]/[0.03] p-3 space-y-2.5 ring-1 ring-[#345CF4]/10">
                              <div>
                                <div className="mb-1 flex items-center justify-between gap-2">
                                  <label htmlFor={`labour-task-title-${task.id}`} className="block text-[11px] font-semibold text-stone-600">Task Title</label>
                                  <div className="flex shrink-0 items-center gap-3">
                                    <button type="button" disabled={labourBusy} onClick={() => { setActiveTaskAction(null); setLabourTaskTitle(""); setLabourIds([]); setLabourError(null); }} aria-label="Cancel editing task" title="Cancel" className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#F8D7DA] text-[#DC0000] focus-visible:outline-none disabled:cursor-not-allowed">
                                      <X className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
                                    </button>
                                    <button type="button" disabled={labourBusy || !labourTaskTitle.trim()} onClick={() => void saveLabourAssignment()} aria-label="Save task changes" title="Save task" className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#D4E8D4] text-[#008000] focus-visible:outline-none disabled:cursor-not-allowed">
                                      <Check className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
                                    </button>
                                  </div>
                                </div>
                                <input
                                  id={`labour-task-title-${task.id}`}
                                  type="text"
                                  value={labourTaskTitle}
                                  maxLength={200}
                                  disabled={labourBusy}
                                  onChange={(event) => { setLabourTaskTitle(event.target.value); if (labourError) setLabourError(null); }}
                                  className="w-full rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs sm:text-[13px] text-stone-900 focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]/40"
                                />
                              </div>
                              <div>
                                <p className="mb-1 text-[11px] font-semibold text-stone-600">Assign Labourers</p>
                                <LabourMultiSelect options={labourOptions} selectedIds={labourIds} onChange={setLabourIds} disabled={labourBusy} />
                              </div>
                              {labourBusy && labourOptions.length === 0 && <p className="text-[11px] text-stone-500">Loading eligible labourers...</p>}
                              {labourError && <p className="text-[11px] font-medium text-red-600">{labourError}</p>}
                            </div>
                          )}

                          {isSelected && (
                            <div className="lg:hidden rounded-lg border border-stone-200 bg-white p-3 space-y-2.5">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-stone-500 border-b border-stone-100 pb-2">
                                <span>
                                  Assigned:{" "}
                                  <span className="font-medium text-stone-700">
                                    {task.assignedNames}
                                    {task.createdByName && task.createdByName !== task.assignedNames && (
                                      <span className="text-stone-400 font-normal ml-1">
                                        (Created by {task.createdByName})
                                      </span>
                                    )}
                                  </span>
                                </span>
                                {task.updatedByNames.length > 0 && (
                                  <span>
                                    Updated by:{" "}
                                    <span className="font-medium text-stone-700">
                                      {task.updatedByNames.join(", ")}
                                    </span>
                                  </span>
                                )}
                                {task.isCompleted && task.completedByName && (
                                  <span className="text-emerald-700">
                                    Completed by{" "}
                                    <span className="font-medium">
                                      {task.completedByName}
                                    </span>
                                    {task.completedAt ? ` (${formatDate(task.completedAt)})` : ""}
                                  </span>
                                )}
                              </div>
                              {renderPhotoEvidenceGrid(task.photos)}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Right Column (Desktop): Selected Task Name & Photo Evidence */}
                <div className="hidden lg:block lg:col-span-7 min-w-0 space-y-3">
                  {(() => {
                    if (isAddingInlineTask) {
                      return (
                        <div className="rounded-lg border border-dashed border-[#345CF4]/30 bg-[#345CF4]/[0.03] px-4 py-8 text-center">
                          <Plus className="mx-auto mb-1.5 h-6 w-6 text-[#345CF4]/60" />
                          <p className="text-xs font-semibold text-stone-700">Creating New Task</p>
                        </div>
                      );
                    }
                    const selectedRecord = selectedCompletion
                      ? {
                        title: selectedCompletion.subStageName
                          ? `Stage Completion · ${selectedCompletion.subStageName}`
                          : "Stage Completion",
                        photos: selectedCompletion.photos,
                        task: null,
                      }
                      : selectedTask
                        ? {
                          title: selectedTask.title,
                          photos: selectedTask.photos,
                          task: selectedTask,
                        }
                        : null;

                    if (!selectedRecord) {
                      return (
                        <div className="rounded-lg border border-dashed border-stone-200 bg-stone-50/70 px-4 py-8 text-center">
                          <ImageIcon className="w-6 h-6 mx-auto mb-1.5 text-stone-300" />
                          <p className="text-xs font-medium text-stone-600">
                            No task selected
                          </p>
                          <p className="mt-0.5 text-[11px] text-stone-400">
                            Select a task to view its photo evidence.
                          </p>
                        </div>
                      );
                    }

                    return (
                      <div className="rounded-lg border border-stone-200 bg-white p-3.5 sm:p-4 space-y-3">
                        <div className="border-b border-stone-100 pb-2 space-y-1">
                          <div className="flex items-start gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                              <h4 className="break-words text-sm font-semibold text-stone-900">
                                {selectedRecord.title}
                              </h4>
                              {selectedRecord.task && <Badge value={selectedRecord.task.status} />}
                            </div>
                          </div>
                          {selectedRecord.task && (
                            <div className="grid grid-cols-1 gap-x-4 gap-y-[6px] text-left text-[11px] leading-4 text-stone-500 sm:grid-cols-2">
                              <span className="min-w-0 break-words">Assigned Labours: <strong className="font-semibold text-stone-700">{selectedRecord.task.assignedLabourNames || "N/A"}</strong></span>
                              <span className="min-w-0 break-words">Assigned Employee: <strong className="font-semibold text-stone-700">{selectedRecord.task.assignedEmployeeNames || "-"}</strong></span>
                              <span className="min-w-0 break-words">Created by: <strong className="font-semibold text-stone-700">{selectedRecord.task.createdByName || "-"}</strong></span>
                              <span className="min-w-0 break-words">Created on: <strong className="font-semibold text-stone-700">{formatTaskMetadataDateTime(selectedRecord.task.createdAt)}</strong></span>
                            </div>
                          )}
                        </div>
                        {selectedRecord.task && !selectedRecord.task.isCompleted && selectedRecord.photos.length === 0 ? (
                          <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
                            <p className="text-xs text-stone-400">This task is not completed yet.</p>
                            {canWorkInStage &&
                              !selectedRecord.task.isDailyUpdateTask &&
                              !isStageCompleted &&
                              (canOverrideTaskAssignment || selectedRecord.task.isAssignedToTask) && (
                                <button type="button" onClick={() => handleToggleTaskComplete(selectedRecord.task)} className="text-xs font-semibold text-[#345CF4] transition-colors hover:text-[#2347D6] hover:underline">
                                  Mark as Complete
                                </button>
                              )}
                          </div>
                        ) : renderPhotoEvidenceGrid(selectedRecord.photos)}
                      </div>
                    );
                  })()}

                  {/* Replaced old standalone approve button with the dedicated review action bar below */}
                </div>
              </div>
            ) : null;
          })()
        )}

        {/* Review actions immediately after task records and photo evidence */}
        {false && canReviewRequests &&
          !isStageCompleted &&
          Boolean(stage.pendingCompletionSubmission?.id) && (
            <div className="mt-3.5 rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 sm:p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-stone-900">
                    Stage Completion Review
                  </p>
                  <p className="text-[11px] text-stone-500 mt-0.5">
                    {stage.pendingCompletionSubmission?.remarks ? (
                      <span>Notes: <span className="font-medium text-stone-700">{stage.pendingCompletionSubmission.remarks}</span></span>
                    ) : (
                      "Verify evidence above and approve or return this stage completion request."
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {!showRejectInput ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={reviewProcessing || busy}
                      onClick={() => {
                        setShowRejectInput(true);
                        setReviewError(null);
                      }}
                      className="h-8 px-3.5 text-xs border-red-200 bg-white text-red-700 hover:bg-red-50 hover:border-red-300"
                    >
                      Request Redo
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={reviewProcessing || busy}
                      onClick={() => {
                        setShowRejectInput(false);
                        setRejectionReason("");
                        setReviewError(null);
                      }}
                      className="h-8 px-2.5 text-xs text-stone-600 hover:bg-stone-200"
                    >
                      Cancel
                    </Button>
                  )}

                  {showRejectInput ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={reviewProcessing || busy}
                      onClick={() => void handleReviewDecision("REDO")}
                      className="h-8 px-3.5 text-xs bg-red-600 hover:bg-red-700 text-white border-red-600"
                    >
                      {reviewProcessing ? "Submitting..." : "Confirm Request Redo"}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="primary"
                      disabled={reviewProcessing || busy}
                      onClick={() => void handleReviewDecision("APPROVE")}
                      className="h-8 px-3.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                      {reviewProcessing ? "Processing..." : "Approve"}
                    </Button>
                  )}
                  {!showRejectInput && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={reviewProcessing || busy}
                      onClick={() => {
                        if (window.confirm("Approve this stage on behalf of the client and complete it immediately?")) void handleReviewDecision("APPROVE", true);
                      }}
                      className="h-8 px-3.5 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                    >
                      Approve on Behalf of Client
                    </Button>
                  )}
                </div>
              </div>

              {showRejectInput && (
                <div className="space-y-1.5 pt-2 border-t border-stone-200/60">
                  <label
                    htmlFor="stage-details-rejection-reason"
                    className="block text-xs font-medium text-stone-700"
                  >
                    Redo Reason (minimum 2 characters)
                  </label>
                  <textarea
                    id="stage-details-rejection-reason"
                    rows={2}
                    disabled={reviewProcessing}
                    value={rejectionReason}
                    onChange={(e) => {
                      setRejectionReason(e.target.value);
                      if (reviewError) setReviewError(null);
                    }}
                    placeholder="Explain why this completion request is being returned..."
                    className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]/40 resize-none"
                  />
                </div>
              )}

              {reviewError && <ErrorNotice message={reviewError ?? ""} />}
            </div>
          )}

      </div>

      {/* 4. Sub-stages (if configured) - strictly NO Delete Sub-Stage buttons */}
      {stage.subStages && stage.subStages.length > 0 && (
        <div className="mt-4 pt-3.5 border-t border-stone-100">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-stone-500">
            Tasks & Sub-stages ({stage.subStages.filter((s: any) => s.status === "COMPLETED" || s.completedAt).length}/{stage.subStages.length} completed)
          </p>
          <div className="divide-y divide-stone-100 rounded-lg border border-stone-200/80 bg-stone-50/50">
            {stage.subStages.map((sub: any) => (
              <div
                key={sub.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {sub.status === "COMPLETED" ? (
                    <CheckCircle2 size={16} className="text-emerald-700 shrink-0" />
                  ) : sub.status === "ACTIVE" ? (
                    <Circle size={16} className="fill-amber-200 text-amber-700 shrink-0" />
                  ) : (
                    <LockKeyhole size={16} className="text-stone-400 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono font-medium text-stone-500">
                        {stage.sequence}.{sub.sequence}
                      </span>
                      <span className="text-xs sm:text-sm font-medium text-stone-800 truncate">
                        {sub.name}
                      </span>
                      {sub.departmentName && (
                        <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700">
                          {sub.departmentName}
                        </span>
                      )}
                    </div>
                    {sub.description && (
                      <p className="text-xs text-stone-500 truncate">{sub.description}</p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Badge value={sub.status} />
                  {/* Delete button removed */}
                  {canComplete &&
                    sub.status === "ACTIVE" &&
                    onCompleteSubStage && (
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() => onCompleteSubStage(stage.id, sub.id)}
                        className="text-xs h-7 px-2"
                      >
                        Complete
                      </Button>
                    )}
                  {userRole === "SITE_SUPERVISOR" &&
                    sub.status === "ACTIVE" && (
                      <Link
                        to="/supervisor/stages"
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#9a7b45] px-2 py-1 text-xs font-medium text-[#9a7b45] hover:bg-[#9a7b45]/10 transition-colors"
                      >
                        Submit
                      </Link>
                    )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}


      {onBackToApproval && (
        <div className="mt-4 flex justify-end border-t border-stone-100 pt-3">
          <Button
            type="button"
            variant="secondary"
            onClick={onBackToApproval}
            className="h-8 border-[#345CF4] bg-[#345CF4] px-3 text-xs text-white hover:border-[#2347D6] hover:bg-[#2347D6]"
          >
            <ArrowLeft size={13} className="mr-1.5" /> Back to Approval
          </Button>
        </div>
      )}

      {completionModalTask && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="task-completion-modal-title"
          onClick={closeCompletionModal}
        >
          <div
            className="erp-modal-surface w-full max-w-sm bg-white p-4 sm:p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2 border-b border-stone-100 pb-3">
              <h3
                id="task-completion-modal-title"
                className="text-sm sm:text-base font-bold text-stone-900 break-words"
              >
                {completionModalTask.title}
              </h3>
              <button
                type="button"
                onClick={closeCompletionModal}
                disabled={Boolean(completingTaskId)}
                aria-label="Close"
                className="text-stone-400 hover:text-stone-700 cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <input
              ref={uploadInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx"
              className="hidden"
              onChange={(e) => {
                handleModalFilesSelected(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <input
              ref={captureInputRef}
              type="file"
              multiple
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                handleModalFilesSelected(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />

            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={Boolean(completingTaskId)}
                onClick={() => uploadInputRef.current?.click()}
                className="h-9 text-xs justify-center"
              >
                <Upload className="w-3.5 h-3.5 mr-1.5" />
                Upload File
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={Boolean(completingTaskId)}
                onClick={() => captureInputRef.current?.click()}
                className="h-9 text-xs justify-center"
              >
                <Camera className="w-3.5 h-3.5 mr-1.5" />
                Capture Image
              </Button>
            </div>

            {modalPhotos.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-stone-700">
                  Selected images ({modalPhotos.length})
                </p>
                <div className="grid max-h-56 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
                  {modalPhotos.map((photo, index) => (
                    <div key={photo.id} className="group relative aspect-square overflow-hidden rounded-lg border border-stone-200 bg-stone-50">
                      <img
                        src={photo.previewUrl}
                        alt={`Selected task evidence ${index + 1}`}
                        className="h-full w-full object-cover"
                      />
                      <button
                        type="button"
                        disabled={Boolean(completingTaskId)}
                        onClick={() => removeModalPhoto(photo.id)}
                        aria-label={`Remove ${photo.file.name}`}
                        title="Remove image"
                        className="absolute right-1 top-1 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white shadow-sm transition hover:bg-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="task-photo-description"
                className="block text-xs font-medium text-stone-700"
              >
                Description (Optional)
              </label>
              <textarea
                id="task-photo-description"
                rows={3}
                maxLength={500}
                disabled={Boolean(completingTaskId)}
                value={modalDescription}
                onChange={(e) => setModalDescription(e.target.value)}
                placeholder="Enter work description..."
                className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]/40 resize-none disabled:bg-stone-50"
              />
            </div>

            {modalError && <ErrorNotice message={modalError} />}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                disabled={Boolean(completingTaskId)}
                onClick={closeCompletionModal}
                className="h-8 px-3 text-xs"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={modalPhotos.length === 0 || Boolean(completingTaskId)}
                onClick={() => void handleSubmitTaskCompletion()}
                className="h-8 px-3 text-xs bg-[#345CF4] hover:bg-[#2347D6] text-white"
              >
                {completingTaskId
                  ? modalMode === "update"
                    ? "Submitting..."
                    : "Completing..."
                  : modalMode === "update"
                    ? "Submit Update"
                    : "Complete Task"}
              </Button>
            </div>
          </div>
        </div>
      )}

    </Card>
  );
}

function Overview({
  detail,
  approvals,
  userRole,
  busy,
  onRefresh,
  onApprove,
  canAdminApprove,
  onOpenAdminApprove,
  onOpenCompleteProject,
  onSwitchTab,
  onOpenGallery,
  onPreviewPhoto,
  onComplete,
  onCompleteSubStage,
  onDeleteStage,
  onDeleteSubStage,
}: {
  detail: Detail;
  approvals?: ApprovalRow[];
  userRole?: string;
  busy: boolean;
  onRefresh?: () => Promise<void> | void;
  onApprove: () => void;
  canAdminApprove?: boolean;
  onOpenAdminApprove?: () => void;
  onOpenCompleteProject?: () => void;
  onSwitchTab?: (tab: string) => void;
  onOpenGallery?: (stage: any) => void;
  onPreviewPhoto?: (url: string, allUrls?: string[], index?: number, details?: ImagePreviewDetails[]) => void;
  onComplete?: (id: string) => void;
  onCompleteSubStage?: (stageId: string, subStageId: string) => void;
  onDeleteStage?: (stage: any) => void;
  onDeleteSubStage?: (stageId: string, sub: any) => void;
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryStageId = searchParams.get("stageId");
  const queryRequestId = searchParams.get("requestId");
  const p = detail.project;
  const [workingDaysByStage, setWorkingDaysByStage] = useState<Record<string, number>>({});

  useEffect(() => {
    if (userRole === "CLIENT") return;
    let active = true;
    api<{ items: any[] }>(`/tasks/daily-updates?projectId=${encodeURIComponent(p.id)}`)
      .then((res) => {
        if (!active) return;
        const datesByStage = new Map<string, Set<string>>();
        for (const record of res.items ?? []) {
          if (!record.projectStageId || !record.submissionDate) continue;
          const dates = datesByStage.get(record.projectStageId) ?? new Set<string>();
          dates.add(String(record.submissionDate).slice(0, 10));
          datesByStage.set(record.projectStageId, dates);
        }
        setWorkingDaysByStage(
          Object.fromEntries(Array.from(datesByStage, ([stageId, dates]) => [stageId, dates.size])),
        );
      })
      .catch(() => {
        if (active) setWorkingDaysByStage({});
      });
    return () => {
      active = false;
    };
  }, [p.id, detail, userRole]);

  const stages = useMemo(() => {
    return (detail.stages ?? [])
      .map((stage: any) => ({
        ...stage,
        workingDaysCount: userRole === "CLIENT" ? stage.workingDaysCount : workingDaysByStage[stage.id] ?? 0,
      }))
      .sort((a: any, b: any) => (a.sequence ?? 0) - (b.sequence ?? 0));
  }, [detail.stages, workingDaysByStage, userRole]);
  const stagesWithDepartments = useMemo(() => {
    return stages.map((stage: any) => ({
      ...stage,
      departmentName:
        detail.stageDepartments?.find((item) => item.stageId === stage.id)?.departmentName ||
        stage.departmentName ||
        stage.subStages?.find((subStage: any) => subStage.departmentName)?.departmentName ||
        "General",
    }));
  }, [detail.stageDepartments, stages]);
  const [stageDepartmentFilter, setStageDepartmentFilter] = useState("ALL");
  const [stageStatusFilter, setStageStatusFilter] = useState("ALL");
  const stageFilterOptions = useMemo(() => {
    if (userRole === "EMPLOYEE") {
      return [
        { value: "ALL", label: "Show All Stages" },
        { value: "MY", label: "Show Only My Stages" },
      ];
    }
    const departments = Array.from(
      new Set(stagesWithDepartments.map((stage: any) => String(stage.departmentName))),
    );
    return [
      { value: "ALL", label: "Show All Stages" },
      ...departments.map((department) => ({ value: department, label: department })),
    ];
  }, [stagesWithDepartments, userRole]);
  const stageStatusFilterOptions = [
    { value: "ALL", label: "All Statuses" },
    { value: "NOT_STARTED", label: "Not Started" },
    { value: "IN_PROGRESS", label: "In Progress" },
    ...(userRole === "CLIENT"
      ? [{ value: "PENDING_CLIENT_APPROVAL", label: "Awaiting Your Approval" }]
      : [
          { value: "PENDING_ADMIN_APPROVAL", label: "Admin Approval" },
          { value: "PENDING_CLIENT_APPROVAL", label: "Client Approval" },
          { value: "PENDING_REDO_REVIEW", label: "Pending Redo Review" },
        ]),
    { value: "COMPLETED", label: "Completed" },
  ];
  const visibleStages = useMemo(() => {
    const targetDepartment =
      stageDepartmentFilter === "MY" ? String(user?.department || "") : stageDepartmentFilter;
    const normalizedTarget = targetDepartment.trim().toLocaleLowerCase();

    return stagesWithDepartments.filter((stage: any) => {
      const matchesDepartment =
        stageDepartmentFilter === "ALL" ||
        String(stage.departmentName).trim().toLocaleLowerCase() === normalizedTarget;
      if (!matchesDepartment || stageStatusFilter === "ALL") return matchesDepartment;

      const approvalStatus = getStageApprovalStatusLabel(stage);
      if (userRole === "CLIENT" && stageStatusFilter === "PENDING_CLIENT_APPROVAL") {
        return stage.status === "AWAITING_CLIENT_APPROVAL";
      }
      if (stageStatusFilter === "APPROVAL_PENDING") return Boolean(approvalStatus);
      if (stageStatusFilter === "PENDING_ADMIN_APPROVAL") return approvalStatus === "Pending Admin Approval";
      if (stageStatusFilter === "PENDING_CLIENT_APPROVAL") return approvalStatus === "Pending Client Approval";
      if (stageStatusFilter === "PENDING_REDO_REVIEW") return approvalStatus === "Pending Redo Review";
      return getStageStatusKey(stage) === stageStatusFilter;
    });
  }, [stageDepartmentFilter, stageStatusFilter, stagesWithDepartments, user?.department, userRole]);
  const completedStagesCount = useMemo(() => {
    return stages.filter((s: any) => s.status === "COMPLETED" || Boolean(s.completedAt || s.completed_at)).length;
  }, [stages]);

  const canComplete = userRole === "SUPER_ADMIN" || userRole === "ADMIN" || userRole === "OWNER";
  const canReviewRequests =
    Boolean(user?.permissions?.includes("project_stages.approve")) &&
    (userRole === "SUPER_ADMIN" || userRole === "ADMIN" || userRole === "OWNER");
  const canOpenGallery = Boolean(user && (user.role === "CLIENT" ? detail.capabilities?.gallery_images : hasWorkspaceModule(user, "gallery")));
  const canStageApproval = userRole !== "CLIENT" || (p.clientCanDecide && detail.capabilities?.stage_approval === true);
  const canStageRedo = userRole !== "CLIENT" || (p.clientCanDecide && detail.capabilities?.stage_redo_request === true);
  const canSeeStages = userRole !== "CLIENT" || detail.capabilities?.stage_progress === true;
  const canSeeStageApprovals = userRole !== "CLIENT" || Boolean(canSeeStages && (canStageApproval || canStageRedo));

  type NavTab = "stages" | "gallery" | "approval";
  const rawTab = (searchParams.get("tab") || "").toLowerCase();
  const navTab: NavTab =
    canSeeStageApprovals && (rawTab === "approval" || rawTab === "approvals" || rawTab === "stage-approval")
      ? "approval"
      : canOpenGallery && (rawTab === "gallery" || !canSeeStages) ? "gallery" : "stages";

  const handleNavTabChange = (targetTab: NavTab) => {
    const next = new URLSearchParams(searchParams);
    if (targetTab === "stages") {
      next.delete("tab");
      next.delete("requestId");
    } else if (targetTab === "gallery") {
      next.set("tab", "gallery");
      next.delete("stageId");
      next.delete("requestId");
    } else {
      next.set("tab", "approval");
      next.delete("stageId");
      next.delete("requestId");
    }
    setSearchParams(next, { replace: true });
  };

  const pendingStages = useMemo(() => {
    return stages.filter((st: any) =>
      st.status !== "COMPLETED" &&
      Boolean(
        st.hasPendingCompletionRequest ||
        st.displayStatus === "AWAITING_APPROVAL" ||
        st.pendingCompletionSubmission,
      ),
    );
  }, [stages]);

  const isProjectAwaitingApproval = p.status === "AWAITING_CLIENT_APPROVAL";
  const isProjectApproved =
    p.status !== "AWAITING_CLIENT_APPROVAL" &&
    (Boolean(p.approved_at || p.approvedAt) || p.status === "ACTIVE" || p.status === "COMPLETED");

  const projectApprovalLog = useMemo(() => {
    return (detail.activity ?? []).find(
      (a: any) => a.actionType === "PROJECT_APPROVED" || a.actionType === "PROJECT_ACTIVATED",
    );
  }, [detail.activity]);

  const approvalMeta = useMemo(() => {
    if (!projectApprovalLog?.afterJson) return null;
    try {
      return typeof projectApprovalLog.afterJson === "string"
        ? JSON.parse(projectApprovalLog.afterJson)
        : projectApprovalLog.afterJson;
    } catch {
      return null;
    }
  }, [projectApprovalLog]);

  const recordedApprovalSource = approvalMeta?.approvalSource || approvalMeta?.source;
  const approvalSource =
    recordedApprovalSource ||
    (projectApprovalLog?.notes?.toLowerCase().includes("admin")
      ? "ADMIN"
      : projectApprovalLog
      ? "CLIENT"
      : null);

  const approvingAdminName =
    projectApprovalLog?.actorName ||
    (approvalSource === "ADMIN"
      ? "Administrator"
      : approvalSource === "CLIENT"
      ? p.clientName || "Client"
      : "Authorized Sign-off");

  const rawApprovalDate = p.approved_at || p.approvedAt || projectApprovalLog?.createdAt;
  const formattedApprovalDate = rawApprovalDate ? formatDateTime(rawApprovalDate) : "—";
  const approvalTimestamp = formatApprovalTimestampIst(projectApprovalLog?.createdAt || rawApprovalDate);
  const approvedOnBehalf = approvalSource === "ADMIN" || approvalSource === "ADMIN_ON_BEHALF_OF_CLIENT";
  const approvalNotes = projectApprovalLog?.notes;
  const approvalMethodLabel = approvedOnBehalf ? "Approved on Behalf of Client"
    : approvalSource === "CLIENT" ? "Approved by Client" : "Authorized Sign-off";

  const canCompleteProject = userRole === "SUPER_ADMIN" || userRole === "ADMIN" || userRole === "OWNER";
  const isProjectEligibleForCompletion =
    p.status !== "COMPLETED" &&
    p.status !== "CANCELLED" &&
    p.status !== "DRAFT" &&
    p.status !== "AWAITING_CLIENT_APPROVAL";

  const hasStages = stages.length > 0;
  const allStagesCompleted =
    hasStages &&
    stages.every(
      (s: any) =>
        (s.status === "COMPLETED" || Boolean(s.completedAt || s.completed_at)) &&
        !s.hasPendingCompletionRequest &&
        s.displayStatus !== "AWAITING_APPROVAL" &&
        !s.pendingCompletionSubmission,
    );

  const canPerformProjectCompletion = isProjectEligibleForCompletion && allStagesCompleted;

  let completionDisabledReason = "";
  if (!isProjectEligibleForCompletion) {
    completionDisabledReason = `Project is currently ${p.status?.toLowerCase().replaceAll("_", " ")}.`;
  } else if (!hasStages) {
    completionDisabledReason = "No construction stages configured for this project.";
  } else if (!allStagesCompleted) {
    completionDisabledReason = `Complete all ${stages.length} stages before completing this project.`;
  }

  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [selectedApprovalStageId, setSelectedApprovalStageId] = useState<string | null>(null);
  const appliedQueryStageRef = useRef<string | null>(null);
  const selectedApprovalStage = useMemo(() => {
    if (pendingStages.length === 0) return null;
    if (selectedApprovalStageId) {
      const found = pendingStages.find((s: any) => s.id === selectedApprovalStageId);
      if (found) return found;
    }
    if (queryStageId) {
      const found = pendingStages.find((s: any) => s.id === queryStageId);
      if (found) return found;
    }
    if (queryRequestId) {
      const found = pendingStages.find((s: any) => s.pendingCompletionSubmission?.id === queryRequestId);
      if (found) return found;
    }
    return pendingStages[0];
  }, [pendingStages, selectedApprovalStageId, queryStageId, queryRequestId]);

  useEffect(() => {
    if (!queryStageId || stages.length === 0) return;
    const targetStage = stages.find((s: any) => s.id === queryStageId);
    if (!targetStage) return;
    if (appliedQueryStageRef.current === queryStageId) return;
    appliedQueryStageRef.current = queryStageId;
    setSelectedStageId(queryStageId);
    const isAwaitingApproval =
      targetStage.status !== "COMPLETED" &&
      Boolean(
        targetStage.hasPendingCompletionRequest ||
        targetStage.displayStatus === "AWAITING_APPROVAL" ||
        targetStage.pendingCompletionSubmission,
      );
    if (isAwaitingApproval && canReviewRequests) {
      setSelectedApprovalStageId(queryStageId);
    }
    if (navTab === "stages") {
      requestAnimationFrame(() => {
        document.getElementById(`stage-card-${queryStageId}`)?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        });
      });
    }
  }, [queryStageId, stages, canReviewRequests, navTab]);

  // Six independent accordions in the right column, all collapsed initially
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    general: false,
    location: false,
    client: false,
    financial: false,
    timeline: false,
    team: false,
    approval: false,
  });

  const toggleSection = (key: string) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="space-y-3 sm:space-y-3.5">
      {false && userRole === "CLIENT" && p.status === "AWAITING_CLIENT_APPROVAL" && (
        <Card className="flex flex-col gap-3 border-amber-200 bg-amber-50 p-3.5 sm:p-4 rounded-xl sm:flex-row sm:items-center sm:justify-between shadow-xs">
          <div>
            <h3 className="text-xs sm:text-sm font-bold text-stone-900">Project Approval Required</h3>
          </div>
          <Button disabled={busy} onClick={onApprove} className="h-8 px-3 text-xs shrink-0">
            Approve project
          </Button>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-3 items-start">
        {/* LEFT COLUMN (65%): Construction Stages / Gallery / Approval Panel */}
        <div className="space-y-3 lg:col-span-2">
          <Card className="p-4 sm:p-5 rounded-xl shadow-xs">
            {/* In-Panel Project Tabs: 1. Stages, 2. Gallery, 3. Approval */}
            {(canSeeStages || canOpenGallery || canSeeStageApprovals) && <div className="border-b border-stone-200 pb-0 mb-4">
              <nav className={cn("relative grid gap-1 rounded-xl border border-[#E5EAF2] bg-[#F8FAFC] p-1", userRole === "CLIENT" ? "auto-cols-fr grid-flow-col" : "grid-cols-3")} aria-label="Project tabs">
                {userRole !== "CLIENT" && <span className={cn("absolute inset-y-1 w-[calc(33.333%-0.25rem)] rounded-lg bg-white shadow-sm transition-transform duration-200", navTab === "gallery" && "translate-x-full", navTab === "approval" && "translate-x-[200%]")} aria-hidden="true" />}
                {/* 1. Stages Tab */}
                {canSeeStages && <button
                  type="button"
                  onClick={() => handleNavTabChange("stages")}
                  className={cn(
                    "relative z-10 inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2.5 text-xs font-semibold transition-all cursor-pointer",
                    navTab === "stages"
                      ? cn("text-[#345CF4]", userRole === "CLIENT" && "bg-white shadow-sm")
                      : "text-stone-600 hover:text-stone-900"
                  )}
                >
                  <Layers size={15} />
                  <span>Stages</span>
                  <span className="text-[11px] font-normal px-1.5 py-0.2 rounded-full bg-stone-100 text-stone-600">
                    {stages.length}
                  </span>
                </button>}

                {/* 2. Gallery Tab */}
                {canOpenGallery && <button
                  type="button"
                  onClick={() => handleNavTabChange("gallery")}
                  className={cn(
                    "relative z-10 inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2.5 text-xs font-semibold transition-all cursor-pointer",
                    navTab === "gallery"
                      ? cn("text-[#345CF4]", userRole === "CLIENT" && "bg-white shadow-sm")
                      : "text-stone-600 hover:text-stone-900"
                  )}
                >
                  <ImageIcon size={15} />
                  <span>Gallery</span>
                </button>}

                {/* 3. Stage Approval Tab */}
                  {canSeeStageApprovals && <button
                    type="button"
                    onClick={() => handleNavTabChange("approval")}
                    className={cn(
                      "relative z-10 inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2.5 text-xs font-semibold transition-all cursor-pointer",
                      navTab === "approval"
                        ? cn("text-[#345CF4]", userRole === "CLIENT" && "bg-white shadow-sm")
                        : "text-stone-600 hover:text-stone-900"
                    )}
                  >
                    <CheckCircle2 size={15} />
                    <span>Stage Approval</span>
                    {isProjectApproved && pendingStages.length > 0 && (
                      <span className="ml-1 inline-flex items-center justify-center px-1.5 py-0.2 text-[10px] font-bold rounded-full bg-amber-500 text-white min-w-[18px]">
                        {pendingStages.length}
                      </span>
                    )}
                  </button>}
              </nav>
            </div>}

            {isProjectAwaitingApproval && (
              <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4 sm:p-5">
                {(userRole === "SUPER_ADMIN" || userRole === "ADMIN" || userRole === "OWNER") ? (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <h2 className="text-sm font-medium text-amber-950">Project Approval Pending</h2>
                    {canAdminApprove && onOpenAdminApprove && (
                      <Button type="button" onClick={onOpenAdminApprove} className="h-9 shrink-0 px-4 text-xs">
                        Approve on Behalf of Client
                      </Button>
                    )}
                  </div>
                ) : userRole === "CLIENT" && p.clientCanDecide && detail.capabilities?.project_approval ? (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <h2 className="text-sm font-medium text-amber-950">Awaiting Your Approval</h2>
                    <Button type="button" disabled={busy} onClick={onApprove} className="h-9 shrink-0 px-4 text-xs">
                      Approve Project
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <h2 className="text-sm font-medium text-amber-950">Approval Pending</h2>
                    <p className="text-xs text-amber-800">Construction can begin once the project is approved.</p>
                  </div>
                )}
              </div>
            )}

            {/* Active Tab Content */}
            {navTab === "stages" && canSeeStages && (
              <div>
                {!isProjectAwaitingApproval && <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-stone-100 pb-3 mb-4">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-sm sm:text-base font-bold text-stone-900">
                      Construction Stages
                    </h2>
                    <span className="text-xs font-semibold text-stone-500 bg-stone-100 px-2 py-0.5 rounded-full">
                      {completedStagesCount} of {stages.length} Completed
                    </span>
                  </div>
                  <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-row sm:items-center sm:gap-3">
                    {isProjectApproved && (
                      <div className="w-full sm:w-[190px]">
                        <ModernSelect
                          id="stage-department-filter"
                          value={stageDepartmentFilter}
                          options={stageFilterOptions}
                          placeholder="Show All Stages"
                          onChange={setStageDepartmentFilter}
                        />
                      </div>
                    )}
                    {isProjectApproved && (
                      <div className="w-full sm:w-[190px]">
                        <ModernSelect
                          id="stage-status-filter"
                          value={stageStatusFilter}
                          options={stageStatusFilterOptions}
                          placeholder="All Statuses"
                          onChange={setStageStatusFilter}
                        />
                      </div>
                    )}
                    {(p.status === "COMPLETED" || canCompleteProject) && (
                      p.status === "COMPLETED" ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-50 text-blue-700 text-xs font-semibold border border-blue-200">
                          <CheckCircle2 size={13} className="text-blue-600" />
                          <span>Completed</span>
                          {(p.completed_at || p.completedAt) && (
                            <span className="text-[11px] font-normal text-blue-600">
                              ({formatDate(p.completed_at || p.completedAt)})
                            </span>
                          )}
                        </span>
                      ) : canCompleteProject ? (
                        <div className="hidden shrink-0 flex-col sm:items-end lg:flex">
                          <Button
                            type="button"
                            variant="primary"
                            disabled={!canPerformProjectCompletion}
                            className={cn(
                              "h-9 shrink-0 whitespace-nowrap px-3.5 text-xs font-medium inline-flex items-center gap-1.5",
                              canPerformProjectCompletion
                                ? "bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
                                : "bg-stone-100 text-stone-400 border border-stone-200 cursor-not-allowed hover:bg-stone-100"
                            )}
                            onClick={onOpenCompleteProject}
                            title={
                              !canPerformProjectCompletion
                                ? completionDisabledReason
                                : "Mark this project as Completed"
                            }
                          >
                            <CheckCircle2 size={13} />
                            <span>Complete Project</span>
                          </Button>
                        </div>
                      ) : null
                    )}
                  </div>
                </div>}

                {!isProjectAwaitingApproval && p.status !== "ACTIVE" && (
                  <p className="mb-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                    Construction activities can begin once the project is approved.
                  </p>
                )}
                {!isProjectAwaitingApproval && <ConnectedStageCards
                  stages={visibleStages}
                  projectId={p.id}
                  projectName={p.name}
                  selectedStageId={selectedStageId}
                  showConnectors={false}
                  groupByDepartment
                  preferredDepartmentName={userRole === "EMPLOYEE" ? user?.department : null}
                  clientApprovalAnimationOnly={userRole === "CLIENT"}
                  clientApprovalInteractionOnly={false}
                  neutralCards
                  canReviewRequests={canReviewRequests}
                  onReviewRequest={canReviewRequests ? (st) => {
                    appliedQueryStageRef.current = st.id;
                    setSelectedApprovalStageId(st.id);
                    const next = new URLSearchParams(searchParams);
                    next.set("tab", "approval");
                    next.set("stageId", st.id);
                    if (st.pendingCompletionSubmission?.id) {
                      next.set("requestId", st.pendingCompletionSubmission.id);
                    }
                    setSearchParams(next, { replace: true });
                  } : undefined}
                  isReviewModalOpen={false}
                  onSelectStage={(st) => setSelectedStageId((prev) => (prev === st.id ? null : st.id))}
                  onOpenGallery={userRole === "CLIENT" ? undefined : onOpenGallery}
                  renderExpandedPanel={(selectedStage) => userRole === "CLIENT" ? (
                    <StageCompletionReviewInlineView
                      project={p}
                      stage={selectedStage}
                      canStageApproval={canStageApproval}
                      canStageRedo={canStageRedo}
                      onPreviewPhoto={onPreviewPhoto}
                      onSuccess={async () => {
                        setSelectedStageId(null);
                        await onRefresh?.();
                      }}
                    />
                  ) : (
                    <StageDateWiseTaskDetails
                      stage={selectedStage}
                      projectId={p.id}
                      projectName={p.name}
                      projectActive={p.status === "ACTIVE"}
                      projectAssignments={detail.assignments}
                      userRole={userRole}
                      canComplete={canComplete}
                      canReviewRequests={canReviewRequests}
                      busy={busy}
                      onComplete={onComplete}
                      onCompleteSubStage={onCompleteSubStage}
                      onReviewRequest={canReviewRequests ? () => {
                        appliedQueryStageRef.current = selectedStage.id;
                        setSelectedApprovalStageId(selectedStage.id);
                        const next = new URLSearchParams(searchParams);
                        next.set("tab", "approval");
                        next.set("stageId", selectedStage.id);
                        if (selectedStage.pendingCompletionSubmission?.id) {
                          next.set("requestId", selectedStage.pendingCompletionSubmission.id);
                        }
                        setSearchParams(next, { replace: true });
                      } : undefined}
                      onBackToApproval={queryRequestId ? () => {
                        const next = new URLSearchParams(searchParams);
                        next.set("tab", "approval");
                        next.set("stageId", selectedStage.id);
                        next.set("requestId", queryRequestId);
                        setSelectedApprovalStageId(selectedStage.id);
                        setSearchParams(next, { replace: true });
                      } : undefined}
                      onClose={() => setSelectedStageId(null)}
                      onOpenGallery={onOpenGallery ? () => onOpenGallery(selectedStage) : undefined}
                      onPreviewPhoto={onPreviewPhoto}
                      onRefresh={onRefresh}
                    />
                  )}
                />}
                {canCompleteProject && p.status !== "COMPLETED" && <div className="mt-3 w-full lg:hidden"><Button type="button" variant="primary" disabled={!canPerformProjectCompletion} className={cn("h-9 w-full whitespace-nowrap items-center justify-center gap-1.5 text-xs", canPerformProjectCompletion ? "bg-blue-600 text-white" : "bg-stone-100 text-stone-400 border border-stone-200")} onClick={onOpenCompleteProject} title={!canPerformProjectCompletion ? completionDisabledReason : "Mark this project as Completed"}><CheckCircle2 size={14} /> Complete Project</Button></div>}
              </div>
            )}

            {navTab === "gallery" && isProjectApproved && (
              <ProjectGalleryView projectId={p.id} showHeader={false} />
            )}

            {navTab === "approval" && isProjectApproved && (
              <div className="space-y-6">
                {/* 1. Project Approval Section */}
                {false && <div className="rounded-xl border border-stone-200 bg-white p-4 sm:p-5 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-3 mb-4">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#345CF4]/10 text-[#345CF4]">
                        <CheckCircle2 size={17} />
                      </div>
                      <div>
                        <h2 className="text-sm sm:text-base font-bold text-stone-900">
                          Project Approval
                        </h2>
                      </div>
                    </div>
                    <Badge
                      value={
                        isProjectAwaitingApproval
                          ? "AWAITING_CLIENT_APPROVAL"
                          : isProjectApproved
                          ? "APPROVED"
                          : p.status
                      }
                    />
                  </div>

                  {isProjectAwaitingApproval ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 sm:p-5">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                        <div className="space-y-1 max-w-xl">
                          <div className="flex items-center gap-2">
                            <Clock size={16} className="text-amber-600 shrink-0" />
                            <h3 className="text-sm font-bold text-amber-950">
                              Awaiting Client Approval
                            </h3>
                          </div>
                        </div>
                        {canAdminApprove && (
                          <Button
                            type="button"
                            variant="primary"
                            className="h-9 px-4 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-medium shadow-xs shrink-0 inline-flex items-center justify-center gap-1.5"
                            onClick={onOpenAdminApprove}
                          >
                            <Check size={14} />
                            <span>Approve Project</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-emerald-100 bg-emerald-50/40 p-4 sm:p-5">
                      <div className="flex items-start gap-3.5">
                        <div className="rounded-full bg-emerald-100 p-2 text-emerald-600 shrink-0 mt-0.5">
                          <CheckCircle2 size={18} />
                        </div>
                        <div className="flex-1 min-w-0 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <h3 className="text-sm font-bold text-stone-900">
                                Project Approved & Active
                              </h3>
                              <p className="text-xs text-stone-500">
                                All authorization checks satisfied. Operational stages are active.
                              </p>
                            </div>
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-100 px-2.5 py-0.5 rounded-full">
                              <Check size={12} /> Approved
                            </span>
                          </div>

                          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 pt-2 border-t border-emerald-100/80 text-xs">
                            <div>
                              <dt className="text-[10px] font-semibold text-stone-500 uppercase tracking-wider">
                                Approval Date
                              </dt>
                              <dd className="mt-0.5 font-medium text-stone-900">
                                {formattedApprovalDate}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[10px] font-semibold text-stone-500 uppercase tracking-wider">
                                {approvedOnBehalf ? "Approving Administrator" : "Approved By"}
                              </dt>
                              <dd className="mt-0.5 font-medium text-stone-900">
                                {approvingAdminName}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[10px] font-semibold text-stone-500 uppercase tracking-wider">
                                Approval Source / Notes
                              </dt>
                              <dd
                                className="mt-0.5 font-medium text-stone-700 truncate"
                                title={approvalNotes || approvalMethodLabel}
                              >
                                {approvalMethodLabel}
                                {approvalNotes && <span className="mt-1 block font-normal">{approvalNotes}</span>}
                              </dd>
                            </div>
                          </dl>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Existing Approval History & Client Records */}
                  {(approvals ?? []).length > 0 && (
                    <div className="mt-4 pt-4 border-t border-stone-100">
                      <div className="flex items-center justify-between mb-2.5">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-stone-500">
                          Approval History & Document Records ({(approvals ?? []).length})
                        </h4>
                      </div>
                      <div className="divide-y divide-stone-100 rounded-lg border border-stone-100 overflow-hidden text-xs">
                        {(approvals ?? []).map((ar) => (
                          <div
                            key={ar.id}
                            className="p-3 bg-stone-50/30 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div>
                              <span className="font-semibold text-stone-800">
                                {ar.documentTitle || ar.type.replaceAll("_", " ")}
                              </span>
                              {ar.notes && (
                                <p className="text-stone-500 text-[11px] mt-0.5">
                                  {ar.notes}
                                </p>
                              )}
                              {ar.requestedBy && (
                                <p className="text-stone-400 text-[10px] mt-0.5">
                                  Requested by {ar.requestedBy}
                                </p>
                              )}
                            </div>
                            <Badge value={ar.status} />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>}

                {/* 2. Stage Completion Requests Section */}
                <div>
                  <div className="flex items-center justify-between border-b border-stone-100 pb-3 mb-4">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm sm:text-base font-bold text-stone-900">
                        Stage Completion Requests
                      </h2>
                      <span className="text-xs font-semibold text-stone-500 bg-stone-100 px-2 py-0.5 rounded-full">
                        {pendingStages.length} Pending
                      </span>
                    </div>
                    <span className="text-xs text-stone-400">
                      Project: {p.name}
                    </span>
                  </div>

                {pendingStages.length === 0 ? (
                  <div className="p-8 sm:p-12 text-center rounded-xl border border-dashed border-stone-200 bg-stone-50/50">
                    <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2.5" />
                    <h3 className="text-sm sm:text-base font-bold text-stone-900">
                      No Pending Completion Requests
                    </h3>
                    <p className="mt-1 text-xs text-stone-500 max-w-md mx-auto">
                      All construction stages for this project are up to date. When site engineers or supervisors submit a stage completion request, it will appear here for review and signoff.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-[35%_minmax(0,1fr)] gap-4 items-start">
                    {/* LEFT COLUMN: Pending Requests List (~35% on desktop) */}
                    <div className="space-y-2.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500 pb-1">
                        Pending Queue ({pendingStages.length})
                      </div>
                      {pendingStages.map((st: any) => {
                        const sub = st.pendingCompletionSubmission;
                        const stageName =
                          st.name || st.stageName || st.name_snapshot || st.nameSnapshot || `Stage ${st.sequence}`;
                        const requestedBy = sub?.submittedByName || "Site Supervisor";
                        const requestedAt = sub?.submittedAt || st.updatedAt || "";
                        const approvalStatusLabel = userRole === "CLIENT"
                          ? (st.status === "AWAITING_CLIENT_APPROVAL" ? "Awaiting Your Approval" : "In Progress")
                          : getStageApprovalStatusLabel(st) ?? "Pending Admin Approval";
                        const isSelected = selectedApprovalStage?.id === st.id;
                        const isExpandedOnMobile = Boolean(selectedApprovalStageId ? selectedApprovalStageId === st.id : queryStageId === st.id);

                        const selectThisRequest = () => {
                          if (selectedApprovalStageId === st.id) {
                            // Collapse on re-clicking the same request
                            appliedQueryStageRef.current = null;
                            setSelectedApprovalStageId(null);
                            const next = new URLSearchParams(searchParams);
                            next.set("tab", "approval");
                            next.delete("stageId");
                            next.delete("requestId");
                            setSearchParams(next, { replace: true });
                            return;
                          }
                          appliedQueryStageRef.current = st.id;
                          setSelectedApprovalStageId(st.id);
                          const next = new URLSearchParams(searchParams);
                          next.set("tab", "approval");
                          next.set("stageId", st.id);
                          if (sub?.id) next.set("requestId", sub.id);
                          setSearchParams(next, { replace: true });
                        };

                        return (
                          <div key={st.id} className="space-y-2.5">
                            <div
                              onClick={selectThisRequest}
                              className={cn(
                                "rounded-xl border p-3 sm:p-3.5 transition-all cursor-pointer select-none space-y-2",
                                isSelected
                                  ? "border-[#345CF4] bg-white ring-2 ring-[#345CF4]/20 shadow-xs"
                                  : "border-stone-200/90 bg-stone-50/40 hover:bg-white hover:border-[#345CF4]/40 hover:shadow-2xs"
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wider bg-[#345CF4]/10 text-[#345CF4]">
                                    Stage {st.sequence}
                                  </span>
                                  <h3 className="text-xs sm:text-sm font-bold text-stone-900 truncate">
                                    {stageName}
                                  </h3>
                                </div>
                                <span className="inline-flex items-center gap-1 text-[9px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
                                  <Clock size={10} /> {approvalStatusLabel}
                                </span>
                              </div>

                              <div className="space-y-1 text-[11px] text-stone-500">
                                <div className="flex items-center gap-1.5 truncate">
                                  <User size={11} className="text-stone-400 shrink-0" />
                                  <span className="truncate">By: <strong className="font-semibold text-stone-700">{requestedBy}</strong></span>
                                </div>
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  {requestedAt && (
                                    <span className="inline-flex items-center gap-1 text-[11px]">
                                      <Calendar size={11} className="text-stone-400 shrink-0" />
                                      <span>{formatDate(requestedAt)}</span>
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-3 border-t border-stone-100 pt-1.5 text-[11px] text-stone-600">
                                <span>Days: {st.workingDaysCount ?? (userRole === "CLIENT" ? "Not Recorded" : 0)}</span>
                                <span>Tasks: {st.taskCount ?? 0}</span>
                              </div>
                              {false && sub?.remarks && (
                                <p className="text-[11px] text-stone-600 italic line-clamp-1 border-t border-stone-100 pt-1.5">
                                  “{sub.remarks}”
                                </p>
                              )}

                            </div>

                            {/* Mobile inline details expansion immediately below this card */}
                            {isExpandedOnMobile && (
                              <div className="lg:hidden">
                                <StageCompletionReviewInlineView
                                  key={`mobile-${st.id}`}
                                  project={p}
                                  stage={st}
                                  canStageApproval={canStageApproval}
                                  canStageRedo={canStageRedo}
                                  onPreviewPhoto={onPreviewPhoto}
                                  onReviewStageDetails={(targetStageId) => {
                                    const next = new URLSearchParams(searchParams);
                                    next.set("tab", "stages");
                                    next.set("stageId", targetStageId);
                                    if (sub?.id) next.set("requestId", sub.id);
                                    setSearchParams(next, { replace: true });
                                    setSelectedStageId(targetStageId);
                                    setTimeout(() => {
                                      const el =
                                        document.getElementById(`stage-card-${targetStageId}`) ||
                                        document.getElementById(`stage-${targetStageId}`);
                                      el?.scrollIntoView({ behavior: "smooth", block: "start" });
                                    }, 60);
                                  }}
                                  onOpenStageGallery={onOpenGallery ? () => onOpenGallery(st) : undefined}
                                  onSuccess={async () => {
                                    await onRefresh?.();
                                  }}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* RIGHT COLUMN: Desktop Selected Request Details & Actions (~65% on desktop, hidden on mobile) */}
                    <div className="hidden lg:block">
                      {selectedApprovalStage ? (
                        <StageCompletionReviewInlineView
                          key={`desktop-${selectedApprovalStage.id}`}
                          project={p}
                          stage={selectedApprovalStage}
                          canStageApproval={canStageApproval}
                          canStageRedo={canStageRedo}
                          onPreviewPhoto={onPreviewPhoto}
                          onReviewStageDetails={(targetStageId) => {
                            const next = new URLSearchParams(searchParams);
                            next.set("tab", "stages");
                            next.set("stageId", targetStageId);
                            if (selectedApprovalStage.pendingCompletionSubmission?.id) next.set("requestId", selectedApprovalStage.pendingCompletionSubmission.id);
                            setSearchParams(next, { replace: true });
                            setSelectedStageId(targetStageId);
                            setTimeout(() => {
                              const el =
                                document.getElementById(`stage-card-${targetStageId}`) ||
                                document.getElementById(`stage-${targetStageId}`);
                              el?.scrollIntoView({ behavior: "smooth", block: "start" });
                            }, 60);
                          }}
                          onOpenStageGallery={onOpenGallery ? () => onOpenGallery(selectedApprovalStage) : undefined}
                          onSuccess={async () => {
                            await onRefresh?.();
                          }}
                        />
                      ) : (
                        <div className="p-8 text-center rounded-xl border border-dashed border-stone-200 bg-stone-50/50 text-xs text-stone-500">
                          Select a completion request to review details and approve or reject.
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
          </Card>

        </div>

        {/* RIGHT COLUMN (35%): Independent accordions (all collapsed initially) */}
        <div className="space-y-3 lg:col-span-1">
          {/* 1. General Information */}
          <Card className="rounded-xl shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("general")}
              className="w-full p-3.5 sm:p-4 flex items-center justify-between text-left hover:bg-stone-50/60 transition-colors cursor-pointer"
              aria-expanded={openSections.general}
            >
              <h2 className="text-xs sm:text-sm font-bold text-stone-900">
                General Information
              </h2>
              <ChevronDown
                className={cn(
                  "w-4 h-4 text-stone-500 transition-transform duration-200 shrink-0",
                  openSections.general && "rotate-180 text-stone-800"
                )}
              />
            </button>
            {openSections.general && (
              <div className="px-3.5 sm:px-4 pb-3.5 sm:pb-4 pt-1 border-t border-stone-100">
                <dl className="grid gap-x-5 gap-y-2.5">
                  <Data label="Project Name" value={p.name} />
                  <Data label="Project Type" value={p.project_type} />
                  <div>
                    <dt className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      Operational Status
                    </dt>
                    <dd className="mt-0.5">
                      <Badge value={p.status} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      Approval Status
                    </dt>
                    <dd className="mt-0.5">
                      {p.hasPendingApproval ? (
                        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-300">
                          Need Approval
                        </span>
                      ) : p.approved_at ? (
                        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200">
                          Approved
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold bg-stone-100 text-stone-600 ring-1 ring-inset ring-stone-200">
                          Not Submitted
                        </span>
                      )}
                    </dd>
                  </div>
                </dl>
                <div className="mt-3 border-t border-stone-100 pt-2.5">
                  <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Description
                  </p>
                  <p className="mt-0.5 whitespace-pre-wrap text-xs sm:text-[13px] leading-relaxed text-stone-700">
                    {p.description || "No description provided."}
                  </p>
                </div>
              </div>
            )}
          </Card>

          {/* 2. Location & Site Details */}
          <Card className="rounded-xl shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("location")}
              className="w-full p-3.5 sm:p-4 flex items-center justify-between text-left hover:bg-stone-50/60 transition-colors cursor-pointer"
              aria-expanded={openSections.location}
            >
              <h2 className="text-xs sm:text-sm font-bold text-stone-900">
                Location & Site Details
              </h2>
              <ChevronDown
                className={cn(
                  "w-4 h-4 text-stone-500 transition-transform duration-200 shrink-0",
                  openSections.location && "rotate-180 text-stone-800"
                )}
              />
            </button>
            {openSections.location && (
              <div className="px-3.5 sm:px-4 pb-3.5 sm:pb-4 pt-1 border-t border-stone-100">
                <dl className="space-y-2">
                  <div>
                    <dt className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      Site Address
                    </dt>
                    <dd className="mt-0.5 text-xs sm:text-[13px] font-medium text-stone-900">
                      {p.address || "Not specified"}
                    </dd>
                  </div>
                </dl>
                <div className="mt-2.5 border-t border-stone-100 pt-2.5">
                  <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Site Information & Notes
                  </p>
                  <p className="mt-0.5 whitespace-pre-wrap text-xs sm:text-[13px] leading-relaxed text-stone-700">
                    {p.site_information || "No site information recorded."}
                  </p>
                </div>
              </div>
            )}
          </Card>

          {/* 3. Client Details */}
          <Card className="rounded-xl shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("client")}
              className="w-full p-3.5 sm:p-4 flex items-center justify-between text-left hover:bg-stone-50/60 transition-colors cursor-pointer"
              aria-expanded={openSections.client}
            >
              <h2 className="text-xs sm:text-sm font-bold text-stone-900">
                Client Details
              </h2>
              <ChevronDown
                className={cn(
                  "w-4 h-4 text-stone-500 transition-transform duration-200 shrink-0",
                  openSections.client && "rotate-180 text-stone-800"
                )}
              />
            </button>
            {openSections.client && (
              <div className="px-3.5 sm:px-4 pb-3.5 sm:pb-4 pt-1 border-t border-stone-100">
                <dl className="space-y-2">
                  <Data label="Client Name" value={p.client_name || "Not assigned"} />
                  <Data label="Email" value={p.client_email || "Not provided"} />
                  <Data label="Contact Number" value={p.client_contact || "Not provided"} />
                </dl>
              </div>
            )}
          </Card>

          {/* 4. Financial Overview */}
          {(userRole !== "CLIENT" || detail.capabilities?.financial_summary || detail.capabilities?.outstanding_payments) && <Card className="rounded-xl shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("financial")}
              className="w-full p-3.5 sm:p-4 flex items-center justify-between text-left hover:bg-stone-50/60 transition-colors cursor-pointer"
              aria-expanded={openSections.financial}
            >
              <h2 className="text-xs sm:text-sm font-bold text-stone-900">
                Financial Overview
              </h2>
              <ChevronDown
                className={cn(
                  "w-4 h-4 text-stone-500 transition-transform duration-200 shrink-0",
                  openSections.financial && "rotate-180 text-stone-800"
                )}
              />
            </button>
            {openSections.financial && (
              <div className="px-3.5 sm:px-4 pb-3.5 sm:pb-4 pt-1 border-t border-stone-100">
                {userRole !== "CLIENT" && onSwitchTab && (
                  <div className="mb-2 flex justify-end">
                    <Button
                      variant="secondary"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => onSwitchTab("Financial Summary")}
                    >
                      View Full Analytics
                    </Button>
                  </div>
                )}
                <dl className="space-y-2">
                  {(userRole !== "CLIENT" || detail.capabilities?.financial_summary) && <>
                  <Data
                    label="Agreed Contract Value"
                    value={formatInr(p.agreed_value_paise)}
                    highlight
                  />
                  <Data
                    label="Client Budget"
                    value={
                      p.client_budget_paise
                        ? formatInr(p.client_budget_paise)
                        : "Not set"
                    }
                  />
                  </>}
                  {userRole === "CLIENT" && detail.capabilities?.outstanding_payments && p.outstandingBalancePaise != null && (
                    <Data label="Outstanding Balance" value={formatInr(p.outstandingBalancePaise)} />
                  )}
                  {userRole !== "CLIENT" && (
                    <Data
                      label="Estimated Cost"
                      value={
                        p.estimated_cost_paise
                          ? formatInr(p.estimated_cost_paise)
                          : "Not set"
                      }
                    />
                  )}
                </dl>
              </div>
            )}
          </Card>}

          {/* 5. Timeline & Schedule */}
          {userRole !== "CLIENT" && <Card className="rounded-xl shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("timeline")}
              className="w-full p-3.5 sm:p-4 flex items-center justify-between text-left hover:bg-stone-50/60 transition-colors cursor-pointer"
              aria-expanded={openSections.timeline}
            >
              <h2 className="text-xs sm:text-sm font-bold text-stone-900">
                Timeline & Schedule
              </h2>
              <ChevronDown
                className={cn(
                  "w-4 h-4 text-stone-500 transition-transform duration-200 shrink-0",
                  openSections.timeline && "rotate-180 text-stone-800"
                )}
              />
            </button>
            {openSections.timeline && (
              <div className="px-3.5 sm:px-4 pb-3.5 sm:pb-4 pt-1 border-t border-stone-100">
                <dl className="space-y-2">
                  <Data label="Expected Start Date" value={p.expected_start_date ?? "Not set"} />
                  <Data label="Expected Completion Date" value={p.expected_completion_date ?? "Not set"} />
                  <Data
                    label="Approved Date"
                    value={
                      p.approved_at
                        ? new Date(p.approved_at).toLocaleDateString("en-IN", { dateStyle: "medium" })
                        : "Pending approval"
                    }
                  />
                  <Data
                    label="Completed Date"
                    value={
                      p.completed_at
                        ? new Date(p.completed_at).toLocaleDateString("en-IN", { dateStyle: "medium" })
                        : "In progress"
                    }
                  />
                  <Data
                    label="Created At"
                    value={
                      p.created_at
                        ? new Date(p.created_at).toLocaleString("en-IN")
                        : "—"
                    }
                  />
                  <Data
                    label="Last Updated"
                    value={
                      p.updated_at
                        ? new Date(p.updated_at).toLocaleString("en-IN")
                        : "—"
                    }
                  />
                </dl>
              </div>
            )}
          </Card>}

          {/* 6. Assigned Team */}
          <Card className="rounded-xl shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("team")}
              className="w-full p-3.5 sm:p-4 flex items-center justify-between text-left hover:bg-stone-50/60 transition-colors cursor-pointer"
              aria-expanded={openSections.team}
            >
              <div className="flex items-center gap-2">
                <h2 className="text-xs sm:text-sm font-bold text-stone-900">
                  Assigned Team
                </h2>
                {detail.assignments.length > 0 && (
                  <span className="text-[11px] font-semibold text-stone-500">
                    ({detail.assignments.length})
                  </span>
                )}
              </div>
              <ChevronDown
                className={cn(
                  "w-4 h-4 text-stone-500 transition-transform duration-200 shrink-0",
                  openSections.team && "rotate-180 text-stone-800"
                )}
              />
            </button>
            {openSections.team && (
              <div className="px-3.5 sm:px-4 pb-3.5 sm:pb-4 pt-1 border-t border-stone-100">
                <div className="space-y-2">
                  {detail.assignments.length ? (
                    detail.assignments.map((assignment) => {
                      const phone =
                        assignment.contactNumber ||
                        assignment.contact_number ||
                        assignment.phone;
                      const email = assignment.email;
                      const roleLabel = assignment.role
                        ? assignment.role.replaceAll("_", " ")
                        : "";
                      const subTitle = [assignment.designation, roleLabel]
                        .filter(Boolean)
                        .join(" · ");

                      return (
                        <div
                          key={assignment.id}
                          className="border-b border-stone-100 pb-2 last:border-0 last:pb-0 space-y-0.5"
                        >
                          <p className="text-xs sm:text-[13px] font-semibold text-stone-900 leading-tight">
                            {assignment.fullName}
                          </p>
                          {subTitle && (
                            <p className="text-[11px] text-stone-500">
                              {subTitle}
                            </p>
                          )}
                          <div className="pt-0.5 space-y-0.5 text-[11px] sm:text-xs text-stone-600">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Phone className="w-3 h-3 text-stone-400 shrink-0" />
                              <span className="text-stone-500 shrink-0 text-[11px]">Phone:</span>
                              {phone ? (
                                <a
                                  href={`tel:${phone}`}
                                  className="font-medium text-stone-700 hover:text-[#345CF4] hover:underline truncate transition-colors"
                                >
                                  {phone}
                                </a>
                              ) : (
                                <span className="text-stone-400 italic">Not provided</span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Mail className="w-3 h-3 text-stone-400 shrink-0" />
                              <span className="text-stone-500 shrink-0 text-[11px]">Email:</span>
                              {email ? (
                                <a
                                  href={`mailto:${email}`}
                                  className="font-medium text-stone-700 hover:text-[#345CF4] hover:underline break-all transition-colors"
                                >
                                  {email}
                                </a>
                              ) : (
                                <span className="text-stone-400 italic">Not provided</span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <p className="text-xs text-stone-500">No team members assigned.</p>
                  )}
                </div>
              </div>
            )}
          </Card>

          {/* 7. Approval Details */}
          {isProjectApproved && (userRole === "SUPER_ADMIN" || userRole === "ADMIN" || userRole === "OWNER" || userRole === "CLIENT") && (
            <Card className="rounded-xl shadow-xs overflow-hidden">
              <button
                type="button"
                onClick={() => toggleSection("approval")}
                className="w-full p-3.5 sm:p-4 flex items-center justify-between text-left hover:bg-stone-50/60 transition-colors cursor-pointer"
                aria-expanded={openSections.approval}
              >
                <h2 className="text-xs sm:text-sm font-bold text-stone-900">Approval Details</h2>
                <ChevronDown
                  className={cn(
                    "w-4 h-4 text-stone-500 transition-transform duration-200 shrink-0",
                    openSections.approval && "rotate-180 text-stone-800"
                  )}
                />
              </button>
              {openSections.approval && (
                <div className="px-3.5 sm:px-4 pb-3.5 sm:pb-4 pt-1 border-t border-stone-100">
                  <dl className="space-y-2">
                    <div>
                      <dt className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                        Approval Status
                      </dt>
                      <dd className="mt-0.5">
                        <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-200">
                          Approved
                        </span>
                      </dd>
                    </div>
                    <Data label="Approved By" value={projectApprovalLog?.actorName || "Not recorded"} />
                    <Data label="Approval Date" value={approvalTimestamp?.date || "Not recorded"} />
                    <Data label="Approval Time" value={approvalTimestamp ? `${approvalTimestamp.time} IST` : "Not recorded"} />
                    <Data
                      label="Approval Method"
                      value={
                        recordedApprovalSource === "CLIENT"
                          ? "Approved by Client"
                          : recordedApprovalSource === "ADMIN" || recordedApprovalSource === "ADMIN_ON_BEHALF_OF_CLIENT"
                            ? "Approved on Behalf of Client"
                            : "Not recorded"
                      }
                    />
                    {(approvalMeta?.remarks || projectApprovalLog?.notes) && (
                      <Data label="Approval Remarks" value={approvalMeta?.remarks || projectApprovalLog?.notes} />
                    )}
                  </dl>
                </div>
              )}
            </Card>
          )}
        </div>
      </div>


    </div>
  );
}

function StageCompletionReviewInlineView({
  project,
  stage,
  canStageApproval,
  canStageRedo,
  onPreviewPhoto,
  onReviewStageDetails,
  onOpenStageGallery,
  onSuccess,
}: {
  project: any;
  stage: any;
  canStageApproval?: boolean;
  canStageRedo?: boolean;
  onPreviewPhoto?: (url: string, allUrls?: string[], index?: number, details?: ImagePreviewDetails[]) => void;
  onReviewStageDetails?: (stageId: string) => void;
  onOpenStageGallery?: () => void;
  onSuccess: () => Promise<void> | void;
}) {
  const { user } = useAuth();
  const isClient = user?.role === "CLIENT";
  const pendingSubmission = stage.pendingCompletionSubmission;
  const redoSubmissionId = pendingSubmission?.id ?? stage.completedSubmissionId;
  const isCompletedStage = stage.status === "COMPLETED" || Boolean(stage.completedAt || stage.completed_at);
  const canApproveStage = canStageApproval ?? true;
  const canRequestStageRedo = canStageRedo ?? true;
  const isAdminReviewer = (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") &&
    Boolean(user.permissions?.includes("project_stages.approve"));
  const isRequestOwner = Boolean(user?.id && (isAdminReviewer || stage.assignedToStage) && pendingSubmission?.submittedBy === user.id);
  const isAwaitingClientApproval = pendingSubmission?.status === "AWAITING_CLIENT_APPROVAL";
  const isPendingRedoReview = pendingSubmission?.status === "PENDING_REDO_REVIEW";
  const canApproveOnBehalf = isAdminReviewer && !isPendingRedoReview &&
    (project.clientStageApprovalRequired !== false || isAwaitingClientApproval);
  const isAuthorizedClientReviewer = user?.role === "CLIENT" && isAwaitingClientApproval && canApproveStage;
  const canClientRequestRedo = user?.role === "CLIENT" && canRequestStageRedo && Boolean(redoSubmissionId) &&
    (isCompletedStage || isAwaitingClientApproval) && !isPendingRedoReview;
  const [internalEvidencePhotos, setEvidencePhotos] = useState<any[]>([]);
  const evidencePhotos: any[] = isClient ? stage.clientCompletionAttachments ?? stage.approvedPhotos ?? [] : internalEvidencePhotos;
  const [completionSummary, setCompletionSummary] = useState<any>(null);
  const [clientRedoRequest, setClientRedoRequest] = useState<any>(null);
  const [redoHistory, setRedoHistory] = useState<any[]>([]);
  const [loadingEvidence, setLoadingEvidence] = useState(true);
  const [rejectionReason, setRejectionReason] = useState("");
  const [clientRedoDecision, setClientRedoDecision] = useState<"ACCEPT" | "REJECT" | null>(null);
  const [showRejectInput, setShowRejectInput] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset reject state when selected stage changes
  useEffect(() => {
    setShowRejectInput(false);
    setClientRedoDecision(null);
    setRejectionReason("");
    setError(null);
  }, [stage.id, pendingSubmission?.id, pendingSubmission?.status]);

  useEffect(() => {
    let active = true;
    if (isClient) return;
    const loadEvidence = async () => {
      if (!pendingSubmission?.id) {
        setEvidencePhotos(stage.approvedPhotos ?? []);
        setCompletionSummary(stage.completionNotes ? { notes: stage.completionNotes } : null);
        setLoadingEvidence(false);
        return;
      }
      try {
        setLoadingEvidence(true);
        const res = await api<any>(`/site/stages/submissions/${pendingSubmission.id}/details`);
        if (!active) return;
        setEvidencePhotos(res.evidence ?? []);
        setCompletionSummary(res.summary ?? null);
        setClientRedoRequest(res.clientRedoRequest ?? null);
        setRedoHistory(res.redoHistory ?? []);
      } catch (err: any) {
        if (!active) return;
        setError(err?.error?.message || err?.message || "Failed to load completion evidence.");
      } finally {
        if (active) setLoadingEvidence(false);
      }
    };
    void loadEvidence();
    return () => {
      active = false;
    };
  }, [project.id, pendingSubmission?.id, stage.approvedPhotos, stage.completionNotes, isClient]);

  const handleDecision = async (decision: "APPROVE" | "REDO", overrideReason?: string) => {
    if (!redoSubmissionId || processing) return;
    if (decision === "REDO" && rejectionReason.trim().length < 2) {
      setError("Please provide a redo reason (minimum 2 characters).");
      return;
    }

    try {
      setProcessing(true);
      setError(null);
      await api(`/site/reviews/stages/${redoSubmissionId}`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          remarks:
            decision === "APPROVE"
              ? overrideReason ?? (user?.role === "CLIENT" ? "Approved by client via Client Portal" : "Approved by administrator")
              : rejectionReason.trim(),
          idempotencyKey: crypto.randomUUID(),
          onBehalfOfClient: Boolean(overrideReason),
        }),
      });
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      try {
        await onSuccess();
      } catch {
        setError(
          `${decision === "APPROVE" ? "Stage approval succeeded" : "Stage redo request succeeded"}, but the project view could not refresh. Please refresh the page.`,
        );
      }
    } catch (err: any) {
      setError(
        err?.error?.message ||
        err?.message ||
        "Failed to process stage completion request.",
      );
    } finally {
      setProcessing(false);
    }
  };

  const handleCancelRequest = async () => {
    if (!pendingSubmission?.id || processing || !isRequestOwner) return;
    try {
      setProcessing(true);
      setError(null);
      await api(`/site/stages/submissions/${pendingSubmission.id}/cancel`, { method: "POST" });
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      await onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to cancel the completion request.");
    } finally {
      setProcessing(false);
    }
  };

  const handleWithdrawClientApproval = async () => {
    if (!pendingSubmission?.id || processing || !isAdminReviewer || !isAwaitingClientApproval) return;
    try {
      setProcessing(true);
      setError(null);
      await api(`/site/reviews/stages/${pendingSubmission.id}/withdraw-client-approval`, { method: "POST" });
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      await onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Unable to cancel the client approval request.");
    } finally {
      setProcessing(false);
    }
  };

  const handleClientRedoDecision = async (decision: "ACCEPT" | "REJECT") => {
    if (!pendingSubmission?.id || processing) return;
    if (rejectionReason.trim().length < 2) {
      setError(`Please provide an ${decision === "ACCEPT" ? "acceptance" : "rejection"} reason (minimum 2 characters).`);
      return;
    }
    try {
      setProcessing(true);
      setError(null);
      await api(`/site/reviews/stages/${pendingSubmission.id}/client-redo-decision`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          remarks: rejectionReason.trim(),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      await onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to review the client redo request.");
    } finally {
      setProcessing(false);
    }
  };

  const stageName =
    stage.name || stage.stageName || stage.name_snapshot || "Stage";
  const clientStageStatus = isAuthorizedClientReviewer ? "Awaiting Your Approval"
    : isCompletedStage ? "Completed"
    : stage.status === "NOT_STARTED" ? "Not Started"
    : "In Progress";
  const clientStarted = stage.startedAt ? formatDate(toLocalIsoDate(stage.startedAt))
    : clientStageStatus === "Not Started" ? "Not Started" : "Not Recorded";
  const clientRequestTimestamp = /[T ]\d{2}:\d{2}/.test(stage.completionRequestSubmittedAt ?? "")
    ? formatApprovalTimestampIst(stage.completionRequestSubmittedAt) : null;
  const clientRequestDate = clientRequestTimestamp
    ? `${clientRequestTimestamp.date} · ${clientRequestTimestamp.time}`
    : stage.hasVisibleCompletionRequest ? "Not Recorded" : "Not Submitted";
  const remainingTasks = stage.taskCount != null && stage.completedTaskCount != null
    ? stage.taskCount - stage.completedTaskCount : null;
  const completionPercent = remainingTasks == null || stage.taskCount === 0
    ? null : Math.round(stage.completedTaskCount / stage.taskCount * 100);
  const departmentName = stage.departmentName || stage.subStages?.find((sub: any) => sub.departmentName)?.departmentName || "General";
  const stageStartedDate = stage.createdAt || project.expected_start_date || null;
  const requestDate =
    pendingSubmission?.submittedAt ||
    pendingSubmission?.actualCompletionDate ||
    null;
  const evidenceUrl = (evidence: any) => user?.role === "CLIENT"
    ? `${API_URL}${evidence.url}`
    : `${API_URL}/api/site/stage-evidence/${evidence.id}`;
  const allEvidenceUrls = evidencePhotos.map((ev) => evidenceUrl(ev));

  return (
    <section aria-label="Stage details" className="rounded-xl border border-stone-200 bg-white p-4 sm:p-5 space-y-4 shadow-2xs">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-stone-100 pb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm sm:text-base font-bold text-stone-900">
              {departmentName} · {stageName} · Stage {stage.sequence}
            </h3>
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
              <Clock size={11} /> {isClient ? clientStageStatus : isCompletedStage ? "Completed" : getStageApprovalStatusLabel(stage) ?? "Pending Admin Approval"}
            </span>
          </div>
        </div>

        <div className="flex w-full shrink-0 sm:w-auto sm:justify-end">
          {onReviewStageDetails && (
            <Button type="button" disabled={processing} onClick={() => onReviewStageDetails(stage.id)} className="h-8 shrink-0 whitespace-nowrap px-3 text-xs bg-[#345CF4] text-white hover:bg-[#2347D6]">
              Review Stage Details
            </Button>
          )}
        </div>
      </div>

      {!isClient && isPendingRedoReview && (
        <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-3.5 text-xs">
          <h4 className="font-bold uppercase tracking-wider text-rose-700">Client Redo Request</h4>
          <div className="mt-2 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
            <div className="min-w-0"><span className="block text-stone-500">Client name</span><span className="block break-words font-semibold text-stone-900">{clientRedoRequest?.clientName || "Client"}</span></div>
            <div className="min-w-0 sm:text-right"><span className="block text-stone-500">Request Date &amp; Time</span><span className="block break-words font-semibold text-stone-900">{clientRedoRequest?.requestedAt ? formatDateTime(clientRedoRequest.requestedAt).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase()) : "N/A"}</span></div>
            <div className="min-w-0 sm:col-span-2"><span className="block text-stone-500">Redo reason</span><span className="block whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-semibold text-stone-900">{clientRedoRequest?.reason || pendingSubmission?.returnReason || "Not provided"}</span></div>
          </div>
        </div>
      )}

      {!isClient && <RedoHistoryAccordion key={pendingSubmission?.id} history={redoHistory} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-stone-200 bg-stone-50/80 p-3.5 text-xs">
        <div>
          <span className="block text-stone-500 font-medium">Project Name</span>
          <span className="font-semibold text-stone-900 break-words">
            {project.name}
          </span>
        </div>
        <div>
          <span className="block text-stone-500 font-medium">Stage Name</span>
          <span className="font-semibold text-stone-900 break-words">
            Stage {stage.sequence}: {stageName}
          </span>
        </div>
        <div>
          <span className="block text-stone-500 font-medium">Stage Started Date</span>
          <span className="font-semibold text-stone-900">
            {isClient ? clientStarted : stageStartedDate ? formatDate(stageStartedDate) : "—"}
          </span>
        </div>
        <div>
          <span className="block text-stone-500 font-medium">Completion Request Date &amp; Time</span>
          <span className="font-semibold text-stone-900">
            {isClient ? clientRequestDate : requestDate ? formatDateTime(requestDate).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase()) : "—"}
          </span>
        </div>
        <div>
          <span className="block text-stone-500 font-medium">Working Days</span>
          <span className="font-semibold text-stone-900">{isClient
            ? stage.workingDaysCount ?? "Not Recorded"
            : completionSummary?.totalWorkingDays ?? stage.workingDaysCount ?? 0}</span>
        </div>
        {isClient ? <>
          {[
            ["Total Tasks", stage.taskCount],
            ["Completed Tasks", stage.completedTaskCount],
            ["Remaining Tasks", remainingTasks],
          ].map(([label, value]) => (
            <div key={label}>
              <span className="block font-medium text-stone-500">{label}</span>
              <span className="font-semibold text-stone-900">{value ?? "Not Recorded"}</span>
            </div>
          ))}
          <div className="sm:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-stone-500">Task Completion Percentage</span>
              <span className="font-semibold text-stone-900">
                {completionPercent != null ? `${completionPercent}%` : stage.taskCount === 0 ? "No Tasks" : "Not Recorded"}
              </span>
            </div>
            {completionPercent != null && (
              <div role="progressbar" aria-label="Task completion" aria-valuenow={completionPercent}
                className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-blue-100">
                <div className="h-full rounded-full bg-[#345CF4]" style={{ width: `${completionPercent}%` }} />
              </div>
            )}
          </div>
        </> : (
          <div>
            <span className="block text-stone-500 font-medium">Total Completed Tasks</span>
            <span className="font-semibold text-stone-900">{completionSummary?.completedTasks ?? 0}</span>
          </div>
        )}
        {pendingSubmission?.submittedByName && (
          <div className="sm:col-span-2">
            <span className="block text-stone-500 font-medium">Requested By</span>
            <span className="font-semibold text-stone-900">
              {pendingSubmission.submittedByName}
            </span>
          </div>
        )}
        {(pendingSubmission?.remarks || stage.completionNotes) && (
          <div className="sm:col-span-2">
            <span className="block text-stone-500 font-medium">Submission Notes</span>
            <span className="text-stone-800 break-words">{pendingSubmission?.remarks || stage.completionNotes}</span>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-stone-600">
            Stage Completion Attachments ({evidencePhotos.length})
          </h4>
          {user?.role !== "CLIENT" && (onOpenStageGallery || (onPreviewPhoto && allEvidenceUrls.length > 0)) && (
            <Button type="button" variant="secondary" disabled={processing} onClick={() => onOpenStageGallery ? onOpenStageGallery() : onPreviewPhoto?.(allEvidenceUrls[0]!, allEvidenceUrls, 0)} className="h-8 px-3 text-xs border-[#345CF4]/25 text-[#345CF4] hover:bg-[#345CF4]/5">
              <Camera size={13} className="mr-1.5" /> View Stage Gallery
            </Button>
          )}
        </div>
        <div>
          {!isClient && loadingEvidence ? (
            <div className="rounded-lg border border-stone-200 bg-stone-50 py-8 text-center text-xs text-stone-500">
              Loading completion evidence...
            </div>
          ) : evidencePhotos.length === 0 ? (
            <div className="rounded-lg border border-dashed border-stone-200 bg-stone-50/70 py-8 text-center text-xs text-stone-500">
              No stage completion attachments were submitted for this request.
            </div>
          ) : user?.role === "CLIENT" ? (
            <ProductImageGallery
              key={pendingSubmission?.id}
              photos={evidencePhotos.map((ev) => ({ id: ev.id, url: evidenceUrl(ev), fileName: ev.fileName, contentType: ev.contentType }))}
              onPreviewPhoto={onPreviewPhoto}
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {evidencePhotos.map((ev, index) => {
                const url = evidenceUrl(ev);
                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => onPreviewPhoto?.(url, allEvidenceUrls, index, evidencePhotos.map((item: any) => ({ fileName: item.fileName, contentType: item.contentType })))}
                    className="group relative w-full h-[150px] sm:h-[170px] flex items-center justify-center rounded-lg border border-stone-200 bg-stone-50 overflow-hidden hover:border-[#345CF4] focus:outline-none focus:ring-2 focus:ring-[#345CF4]/40 transition cursor-pointer"
                    title={ev.fileName || `Evidence ${index + 1}`}
                  >
                    {ev.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(ev.fileName || "") ? <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-[#345CF4]"><FileText className="h-10 w-10" /><span className="max-w-full truncate px-2 text-xs text-stone-600">{ev.fileName || "Document"}</span></div> : <img
                      src={url}
                      alt={ev.fileName || `Completion evidence ${index + 1}`}
                      className="max-w-full max-h-full w-auto h-auto object-contain group-hover:scale-[1.03] transition-transform duration-200"
                    />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {(isAdminReviewer || isAuthorizedClientReviewer || canClientRequestRedo) && showRejectInput && (
        <div className="space-y-1.5 border-t border-stone-100 pt-3">
          <label
            htmlFor="stage-review-inline-rejection-reason"
            className="block text-xs font-semibold text-red-700"
          >
            {isPendingRedoReview ? (clientRedoDecision === "ACCEPT" ? "Acceptance Reason" : "Rejection Reason") : "Redo Reason"} <span className="text-stone-400 font-normal">(required, min 2 characters)</span>
          </label>
          <textarea
            id="stage-review-inline-rejection-reason"
            rows={2}
            disabled={processing}
            value={rejectionReason}
            onChange={(e) => {
              setRejectionReason(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Explain why this completion request is being returned to the supervisor..."
            className="w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500 resize-none"
          />
        </div>
      )}

      {error && <ErrorNotice message={error} />}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-stone-100 pt-3">
        {pendingSubmission?.id && isAdminReviewer && isPendingRedoReview && (
          <>
            {showRejectInput ? (
              <>
                <Button type="button" variant="secondary" disabled={processing} onClick={() => { setShowRejectInput(false); setClientRedoDecision(null); setRejectionReason(""); setError(null); }} className="h-9 px-4 text-xs">Cancel</Button>
                <Button type="button" variant="secondary" disabled={processing || rejectionReason.trim().length < 2} onClick={() => void handleClientRedoDecision(clientRedoDecision ?? "REJECT")} className={`h-9 px-4 text-xs font-semibold ${clientRedoDecision === "ACCEPT" ? "border-emerald-400 bg-emerald-600 text-white hover:bg-emerald-700" : "border-rose-400 bg-white text-rose-700 hover:bg-rose-50"}`}>{processing ? "Processing..." : clientRedoDecision === "ACCEPT" ? "Accept Redo" : "Reject Redo"}</Button>
              </>
            ) : (
              <>
                <Button type="button" onClick={() => { setClientRedoDecision("ACCEPT"); setShowRejectInput(true); setError(null); }} disabled={processing} className="h-9 bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700">Accept Redo</Button>
                <Button type="button" variant="secondary" disabled={processing} onClick={() => { setClientRedoDecision("REJECT"); setShowRejectInput(true); setError(null); }} className="h-9 border-rose-400 bg-white px-4 text-xs font-semibold text-rose-700 hover:bg-rose-50">Reject Redo</Button>
              </>
            )}
          </>
        )}
        {((pendingSubmission?.id && (isAuthorizedClientReviewer || canClientRequestRedo)) || (isCompletedStage && canClientRequestRedo)) && (
          <>
            {!showRejectInput ? (
              <>
                {canClientRequestRedo && <Button
                  type="button"
                  variant="secondary"
                  disabled={processing}
                  onClick={() => {
                    setShowRejectInput(true);
                    setError(null);
                  }}
                  className="h-10 px-5 text-sm font-semibold border-red-500 bg-white text-red-700 hover:bg-red-50 hover:border-red-600"
                >
                  Request Redo
                </Button>}
                {isAuthorizedClientReviewer && <Button
                  type="button"
                  disabled={processing}
                  onClick={() => void handleDecision("APPROVE")}
                  className="h-10 px-5 text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xs"
                >
                  {processing ? "Processing..." : "Approve"}
                </Button>}
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={processing}
                  onClick={() => {
                    setShowRejectInput(false);
                    setRejectionReason("");
                    setError(null);
                  }}
                  className="h-10 px-4 text-sm"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={processing || rejectionReason.trim().length < 2}
                  onClick={() => void handleDecision("REDO")}
                  className="h-10 px-5 text-sm font-semibold border-red-500 bg-white text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  {processing ? "Submitting..." : "Submit Redo"}
                </Button>
              </>
            )}
          </>
        )}
        {pendingSubmission?.id && isAdminReviewer && !isPendingRedoReview && (
          <>
            {!isRequestOwner && !isAwaitingClientApproval && (!showRejectInput ? (
              <Button
                type="button"
                variant="secondary"
                disabled={processing}
                onClick={() => {
                  setShowRejectInput(true);
                  setError(null);
                }}
                className="h-8 px-3.5 text-xs border-red-200 text-red-700 hover:bg-red-50 hover:border-red-300"
              >
                Redo
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={processing}
                  onClick={() => {
                    setShowRejectInput(false);
                    setRejectionReason("");
                    setError(null);
                  }}
                  className="h-8 px-3 text-xs"
                >
                  Cancel Redo
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={processing || rejectionReason.trim().length < 2}
                  onClick={() => void handleDecision("REDO")}
                  className="h-8 px-3.5 text-xs bg-red-600 text-white hover:bg-red-700 border-red-600 disabled:opacity-50"
                >
                  {processing ? "Submitting..." : "Confirm Redo"}
                </Button>
              </>
            ))}
            {!showRejectInput && !isRequestOwner && !isAwaitingClientApproval && (
              <Button
                type="button"
                variant="primary"
                disabled={processing}
                onClick={() => void handleDecision("APPROVE")}
                className="h-8 px-4 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xs"
              >
                {processing ? "Processing..." : "Approve & Send to Client"}
              </Button>
            )}
          </>
        )}
        {pendingSubmission?.id && !isPendingRedoReview && (isRequestOwner || canApproveOnBehalf) && (
          <div className="ml-auto flex items-center justify-end gap-2">
            {(isRequestOwner || (isAdminReviewer && isAwaitingClientApproval)) && <Button
              type="button"
              variant="secondary"
              disabled={processing}
              onClick={() => {
                if (window.confirm("Cancel this stage completion request?")) {
                  if (isAdminReviewer && isAwaitingClientApproval) void handleWithdrawClientApproval();
                  else void handleCancelRequest();
                }
              }}
              className="h-8 border-red-300 px-2.5 text-xs text-red-700 hover:border-red-400 hover:bg-red-50 sm:px-3.5"
            >
              {processing ? "Cancelling..." : "Cancel Request"}
            </Button>}
            {canApproveOnBehalf && <Button
              type="button"
              disabled={processing}
              onClick={() => {
                const reason = window.prompt("Enter a reason for approving this stage on behalf of the client.")?.trim();
                if (reason) void handleDecision("APPROVE", reason);
              }}
              className="h-8 px-2.5 text-xs sm:px-3.5"
            >
              Approve on Behalf of Client
            </Button>}
          </div>
        )}
      </div>
    </section>
  );
}
function Stages({
  detail,
  userRole,
  busy,
  onComplete,
  onCompleteSubStage,
  onDeleteStage,
  onDeleteSubStage,
  onRefresh,
}: {
  detail: Detail;
  userRole?: string;
  busy: boolean;
  onComplete: (id: string) => void;
  onCompleteSubStage?: (stageId: string, subStageId: string) => void;
  onDeleteStage?: (stage: any) => void;
  onDeleteSubStage?: (stageId: string, sub: any) => void;
  onRefresh?: () => Promise<void> | void;
}) {
  const canComplete =
    userRole === "SUPER_ADMIN" ||
    userRole === "ADMIN";

  return (
    <Card className="divide-y divide-stone-100">
      {detail.stages.map((stage) => {
        const subStages = stage.subStages ?? [];
        const hasSubStages = subStages.length > 0;

        return (
          <div key={stage.id} className="p-5">
            <div className="flex gap-4">
              {stage.status === "COMPLETED" ? (
                <CheckCircle2 className="text-emerald-700" />
              ) : stage.status === "ACTIVE" ? (
                <Circle className="fill-amber-100 text-amber-700" />
              ) : (
                <LockKeyhole className="text-stone-400" size={21} />
              )}
              <div className="flex-1">
                <div className="flex flex-wrap justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-semibold text-stone-900">
                        {stage.sequence}. {stage.name}
                      </p>
                      {stage.departmentName && (
                        <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700">
                          {stage.departmentName}
                        </span>
                      )}
                      <StageHeaderActions stage={stage} projectId={detail.project.id} projectName={detail.project.name} projectActive={detail.project.status === "ACTIVE"}
                        busy={busy} onComplete={onComplete} onRefresh={onRefresh} />
                    </div>
                    {stage.description && (
                      <p className="mt-1 text-sm text-stone-500">
                        {stage.description}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <Badge value={stage.status} />
                  </div>
                </div>

                {/* Nested Sub-stages */}
                {hasSubStages && (
                  <div className="mt-4 border-l-2 border-[#9a7b45]/30 pl-4 sm:ml-2 sm:pl-5">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-stone-500">
                      Sub-stages ({subStages.filter((s: any) => s.status === "COMPLETED").length}/{subStages.length} completed)
                    </p>
                    <div className="divide-y divide-stone-100 rounded-lg border border-stone-200/60 bg-stone-50/50">
                      {subStages.map((sub: any) => (
                        <div
                          key={sub.id}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                        >
                          <div className="flex items-center gap-3">
                            {sub.status === "COMPLETED" ? (
                              <CheckCircle2 size={16} className="text-emerald-700" />
                            ) : sub.status === "ACTIVE" ? (
                              <Circle size={16} className="fill-amber-200 text-amber-700" />
                            ) : (
                              <LockKeyhole size={16} className="text-stone-400" />
                            )}
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-mono font-medium text-stone-500">
                                  {stage.sequence}.{sub.sequence}
                                </span>
                                <span className="text-sm font-medium text-stone-800">
                                  {sub.name}
                                </span>
                                {sub.departmentName && (
                                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs text-blue-700">
                                    {sub.departmentName}
                                  </span>
                                )}
                              </div>
                              {sub.description && (
                                <p className="text-xs text-stone-500">{sub.description}</p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <Badge value={sub.status} />
                            {canComplete &&
                              sub.status === "ACTIVE" &&
                              onCompleteSubStage && (
                                <Button
                                  variant="secondary"
                                  disabled={busy}
                                  onClick={() => onCompleteSubStage(stage.id, sub.id)}
                                >
                                  Complete Sub-Stage
                                </Button>
                              )}
                            {userRole === "SITE_SUPERVISOR" &&
                              sub.status === "ACTIVE" && (
                                <Link
                                  to="/supervisor/stages"
                                  className="inline-flex items-center gap-1.5 rounded-md border border-[#9a7b45] px-2.5 py-1 text-xs font-medium text-[#9a7b45] hover:bg-[#9a7b45]/10 transition-colors"
                                >
                                  Submit for Review
                                </Link>
                              )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </Card>
  );
}

function Finances({
  detail,
  user,
  busy,
  projectId,
  run,
}: {
  detail: Detail;
  user: any;
  busy: boolean;
  projectId: string;
  run: Runner;
}) {
  const ownAccount = detail.accounts.find(
    (account) => account.holderEmployeeId === user?.employeeId,
  );
  const companyAccount = detail.accounts.find(
    (account) => account.accountType === "COMPANY" || (account as any).holderType === "COMPANY",
  );
  const isAdminOrAccounts =
    user?.role === "OWNER" ||
    user?.role === "SUPER_ADMIN" ||
    user?.role === "ADMIN" ||
    user?.role === "ACCOUNTS" ||
    user?.role === "PROJECT_MANAGER";
  const isCivilEngineer = user?.role === "CIVIL_ENGINEER";
  const isSupervisor = user?.role === "SITE_SUPERVISOR";

  const engineers = detail.assignments.filter(
    (assignment) => assignment.role === "CIVIL_ENGINEER",
  );
  const supervisors = detail.assignments.filter(
    (assignment) => assignment.role === "SITE_SUPERVISOR",
  );

  const pendingIncoming = detail.transfers.filter((transfer) => {
    if (transfer.status !== "PENDING_RECEIPT") return false;
    const destAccount = detail.accounts.find((a) => a.id === transfer.toAccountId);
    if (!destAccount) return false;
    if (destAccount.holderEmployeeId === user?.employeeId) return true;
    if ((destAccount.accountType === "COMPANY" || (destAccount as any).holderType === "COMPANY") && isAdminOrAccounts) return true;
    return false;
  });

  const canInitiateTransfer = user?.role !== "SUPER_ADMIN" && (isAdminOrAccounts || isCivilEngineer || isSupervisor);

  const createTransfer = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);

    const recipientVal = String(data.get("recipient") || "");
    const isToCompany = recipientVal === "COMPANY";
    const srcAcc = String(data.get("sourceAccount") || "") || (user?.role === "OWNER" ? companyAccount?.id : ownAccount?.id);

    void run(
      () =>
        api(`/projects/${projectId}/transfers`, {
          method: "POST",
          body: JSON.stringify({
            sourceAccountId: srcAcc || undefined,
            targetAccountId: isToCompany ? (detail.usesCommonCompanyWallet ? "company-funds" : companyAccount?.id) : undefined,
            recipientEmployeeId: !isToCompany ? recipientVal : undefined,
            amountPaise: rupeesToPaise(String(data.get("amount"))),
            transferDate: data.get("date"),
            paymentMode: data.get("mode"),
            reference: data.get("reference"),
            notes: data.get("notes"),
            idempotencyKey: crypto.randomUUID(),
          }),
        }),
      "Transfer created and reserved pending receipt.",
    ).then(() => form.reset());
  };
  return (
    <div className="space-y-5">
      {canInitiateTransfer && (
        <FormCard
          title="Transfer Project Funds"
          onSubmit={createTransfer}
          busy={busy}
        >
          {isAdminOrAccounts && companyAccount && (
            <label>
              <span className="label">Funding Source</span>
              <select name="sourceAccount" className="field" defaultValue={companyAccount.id}>
                <option value={companyAccount.id}>
                  Company Wallet ({formatInr(companyAccount.availablePaise)} available)
                </option>
                {ownAccount && (
                  <option value={ownAccount.id}>
                    My Personal Project Account ({formatInr(ownAccount.availablePaise)} available)
                  </option>
                )}
              </select>
            </label>
          )}

          <label>
            <span className="label">Destination / Recipient</span>
            <select name="recipient" className="field" required>
              <option value="">Select recipient</option>
              {isAdminOrAccounts &&
                engineers.map((assignment) => (
                  <option key={assignment.employeeId} value={assignment.employeeId}>
                    Civil Engineer: {assignment.fullName}
                  </option>
                ))}
              {isCivilEngineer && (
                <>
                  <option value="COMPANY">Company Project Account (Return Unused Funds)</option>
                  {supervisors.map((assignment) => (
                    <option key={assignment.employeeId} value={assignment.employeeId}>
                      Site Supervisor: {assignment.fullName}
                    </option>
                  ))}
                </>
              )}
              {isSupervisor &&
                engineers.map((assignment) => (
                  <option key={assignment.employeeId} value={assignment.employeeId}>
                    Civil Engineer: {assignment.fullName} (Return Funds)
                  </option>
                ))}
            </select>
          </label>
          <MoneyFields />
        </FormCard>
      )}
      {detail.accounts.length > 0 && (
        <div className="grid gap-4 md:grid-cols-3">
          {detail.accounts.map((account) => (
            <Card key={account.id} className="p-5">
              <p className="text-sm text-stone-500">{account.name}</p>
              <p className="mt-2 text-xl font-semibold">
                {formatInr(account.availablePaise)}
              </p>
              <p className="mt-1 text-xs text-stone-500">
                {formatInr(account.reservedPaise)} reserved
              </p>
            </Card>
          ))}
        </div>
      )}
      {pendingIncoming.length > 0 && (
        <Card>
          <SectionTitle title="Pending receipt confirmation" />
          {pendingIncoming.map((transfer) => (
            <div
              key={transfer.id}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 px-5 py-4"
            >
              <div>
                <p className="font-medium">{formatInr(transfer.amountPaise)}</p>
                <p className="text-xs text-stone-500">
                  {transfer.transferDate} ·{" "}
                  {transfer.reference || "No reference"}
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () =>
                        api(
                          `/projects/${projectId}/transfers/${transfer.id}/reject`,
                          {
                            method: "POST",
                            body: JSON.stringify({
                              idempotencyKey: crypto.randomUUID(),
                              reason: "Funds not received",
                            }),
                          },
                        ),
                      "Transfer reported as not received.",
                    )
                  }
                >
                  Not received
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () =>
                        api(
                          `/projects/${projectId}/transfers/${transfer.id}/confirm`,
                          {
                            method: "POST",
                            body: JSON.stringify({
                              idempotencyKey: crypto.randomUUID(),
                              reason: "Funds received",
                            }),
                          },
                        ),
                      "Transfer receipt confirmed.",
                    )
                  }
                >
                  Confirm received
                </Button>
              </div>
            </div>
          ))}
        </Card>
      )}
      <Card>
        <SectionTitle title="Client payments" />
        {detail.payments.length ? (
          detail.payments.map((payment) => (
            <div
              key={payment.id}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 px-5 py-4"
            >
              <div>
                <p className="font-medium">{formatInr(payment.amountPaise)}</p>
                <p className="text-xs text-stone-500">
                  {payment.paymentDate} ·{" "}
                  {payment.paymentMode.replaceAll("_", " ")}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge value={payment.status} />
                {user?.role === "CIVIL_ENGINEER" &&
                  payment.status === "PENDING_CONFIRMATION" && (
                    <>
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () =>
                              api(
                                `/projects/${projectId}/payments/${payment.id}/reject`,
                                {
                                  method: "POST",
                                  body: JSON.stringify({
                                    idempotencyKey: crypto.randomUUID(),
                                    reason: "Payment could not be verified",
                                  }),
                                },
                              ),
                            "Payment rejected.",
                          )
                        }
                      >
                        Reject
                      </Button>
                      <Button
                        disabled={busy || !ownAccount}
                        onClick={() =>
                          void run(
                            () =>
                              api(
                                `/projects/${projectId}/payments/${payment.id}/confirm`,
                                {
                                  method: "POST",
                                  body: JSON.stringify({
                                    idempotencyKey: crypto.randomUUID(),
                                    receivingAccountId: ownAccount?.id,
                                    reason: "Payment verified",
                                  }),
                                },
                              ),
                            "Payment confirmed.",
                          )
                        }
                      >
                        Confirm to my account
                      </Button>
                    </>
                  )}
              </div>
            </div>
          ))
        ) : (
          <EmptyState title="No payment submissions" />
        )}
      </Card>
    </div>
  );
}

function SiteExpenses({
  detail,
  user,
  busy,
  projectId,
  run,
  onDeleteExpense,
}: {
  detail: Detail;
  user: any;
  busy: boolean;
  projectId: string;
  run: Runner;
  onDeleteExpense?: (expense: any) => void;
}) {
  const ownAccount = detail.accounts.find(
    (account) => account.holderEmployeeId === user?.employeeId,
  );
  const { plan } = useAuth();
  const expenseOnly = !plan?.features.includes("money_management");
  const walletCutover = detail.usesCommonCompanyWallet === true;
  const companyWallet = walletCutover && user?.role === "OWNER";
  const expenseKey = useRef(crypto.randomUUID());
  const settlementKey = useRef("");
  const companyAccount = detail.accounts.find(
    (account) => account.accountType === "COMPANY" || (account as any).holderType === "COMPANY",
  );
  const canRecordExpense =
    user?.role === "SITE_SUPERVISOR" ||
    user?.role === "CIVIL_ENGINEER" ||
    user?.role === "ADMIN" ||
    user?.role === "OWNER" ||
    user?.role === "PROJECT_MANAGER";
  const canReverse =
    user?.role === "SUPER_ADMIN" ||
    user?.role === "ADMIN" ||
    user?.role === "CIVIL_ENGINEER" ||
    user?.role === "ACCOUNTS" ||
    user?.role === "PROJECT_MANAGER";
  const canSettleVendor =
    user?.role === "SUPER_ADMIN" ||
    user?.role === "ADMIN" ||
    user?.role === "CIVIL_ENGINEER" ||
    user?.role === "ACCOUNTS" ||
    user?.role === "PROJECT_MANAGER" ||
    user?.role === "SITE_SUPERVISOR";

  const [expenseTypes, setExpenseTypes] = useState<any[]>([]);
  const [vendors, setVendors] = useState<any[]>([]);
  const [vendorPayables, setVendorPayables] = useState<any[]>([]);
  const [vendorPayments, setVendorPayments] = useState<any[]>([]);
  const [settlingPayable, setSettlingPayable] = useState<any | null>(null);
  const [settleAmount, setSettleAmount] = useState<string>("");
  const [settleFundingSource, setSettleFundingSource] = useState<"FINANCIAL_ACCOUNT" | "SUPERVISOR_PERSONAL">("FINANCIAL_ACCOUNT");
  const [settling, setSettling] = useState(false);

  const loadVendorData = () => {
    api<{ items: any[] }>(`/projects/${projectId}/vendor-payables`)
      .then((res) => setVendorPayables(res.items))
      .catch(() => { });
    api<{ items: any[] }>(`/projects/${projectId}/vendor-payments`)
      .then((res) => setVendorPayments(res.items))
      .catch(() => { });
  };

  useEffect(() => {
    api<{ items: any[] }>("/expense-types")
      .then((res) => setExpenseTypes(res.items.filter((t) => t.isActive)))
      .catch(() => { });
    api<{ items: any[] }>("/vendors")
      .then((res) => setVendors(res.items))
      .catch(() => { });
    loadVendorData();
  }, [projectId]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const paid = data.get("paymentStatus") === "PAID";
    const expenseTypeId = data.get("expenseTypeId") ? String(data.get("expenseTypeId")) : null;
    const selectedType = expenseTypes.find((t) => t.id === expenseTypeId);
    const category = selectedType ? (selectedType.code || selectedType.name) : String(data.get("category") || "OTHER");
    const vendorId = data.get("vendorId") ? String(data.get("vendorId")) : undefined;

    void run(
      async () => {
        await api(`/projects/${projectId}/expenses`, {
          method: "POST",
          body: JSON.stringify({
            projectStageId: data.get("stage") || null,
            accountId: paid && !walletCutover ? (ownAccount?.id ?? null) : null,
            category,
            expenseTypeId,
            vendorId,
            description: data.get("description"),
            amountPaise: rupeesToPaise(String(data.get("amount"))),
            paymentStatus: data.get("paymentStatus"),
            expenseDate: data.get("date"),
            payeeName: data.get("payee") || null,
            reference: data.get("reference"),
            idempotencyKey: expenseKey.current,
          }),
        });
        expenseKey.current = crypto.randomUUID();
        form.reset();
        loadVendorData();
        window.dispatchEvent(new Event("tavattam:balance-updated"));
      },
      "Site expense recorded.",
    );
  };

  const handleReverse = (expenseId: string) => {
    const reason = prompt("Enter reason for reversing this expense transaction:");
    if (!reason) return;
    void run(
      () =>
        api(`/projects/${projectId}/expenses/${expenseId}/reverse`, {
          method: "POST",
          body: JSON.stringify({
            idempotencyKey: crypto.randomUUID(),
            reason,
          }),
        }),
      "Expense reversed and balance restored.",
    ).then(() => loadVendorData());
  };

  const openSettleModal = (payable: any) => {
    settlementKey.current = crypto.randomUUID();
    setSettlingPayable(payable);
    setSettleAmount((payable.outstandingPaise / 100).toFixed(2));
    setSettleFundingSource("FINANCIAL_ACCOUNT");
  };

  const handleSettleVendor = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!settlingPayable || settling) return;
    setSettling(true);
    const form = new FormData(e.currentTarget);
    try {
      const isPersonal = settleFundingSource === "SUPERVISOR_PERSONAL";
      const srcAccount = expenseOnly || isPersonal || walletCutover
        ? undefined
        : (String(form.get("sourceAccountId") || "") || (companyAccount?.id ?? ownAccount?.id));

      await api(`/projects/${projectId}/vendor-payments`, {
        method: "POST",
        body: JSON.stringify({
          expenseId: settlingPayable.id,
          fundingSource: settleFundingSource,
          sourceAccountId: srcAccount,
          amountPaise: rupeesToPaise(String(form.get("amount"))),
          paymentDate: form.get("paymentDate"),
          paymentMode: form.get("paymentMode"),
          reference: form.get("reference") || "",
          notes: form.get("notes") || "",
          idempotencyKey: settlementKey.current,
        }),
      });
      setSettlingPayable(null);
      window.dispatchEvent(new Event("tavattam:balance-updated"));
      loadVendorData();
      await run(async () => { }, "Vendor settlement recorded.");
    } catch (err: any) {
      alert(err.message || "Failed to record vendor payment");
    } finally {
      setSettling(false);
    }
  };

  return (
    <div className="space-y-5">
      {canRecordExpense && (
        <FormCard title="Record site expense" onSubmit={submit} busy={busy}>
          <label>
            <span className="label">Stage</span>
            <select className="field" name="stage">
              <option value="">No specific stage</option>
              {detail.stages.map((stage) => (
                <option key={stage.id} value={stage.id}>
                  {stage.name}
                </option>
              ))}
            </select>
          </label>
          {expenseTypes.length > 0 ? (
            <label>
              <span className="label">Expense Type</span>
              <select className="field" name="expenseTypeId" required>
                <option value="">Select expense type</option>
                {expenseTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name} ({type.code})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              <span className="label">Category</span>
              <select className="field" name="category" required>
                <option value="MATERIAL">Material</option>
                <option value="LABOUR">Labour</option>
                <option value="TRANSPORT">Transport</option>
                <option value="EQUIPMENT_RENTAL">Equipment rental</option>
                <option value="FUEL">Fuel</option>
                <option value="OTHER">Other</option>
              </select>
            </label>
          )}

          <label>
            <span className="label">Company Vendor (optional)</span>
            <select className="field" name="vendorId">
              <option value="">No vendor selected</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.vendorType.replaceAll("_", " ")})
                </option>
              ))}
            </select>
          </label>

          <Field label="Description" name="description" />
          <Field label="Payee name (optional)" name="payee" />
          <Field label="Amount (INR)" name="amount" type="number" />
          <Field label="Expense date" name="date" type="date" />
          <label>
            <span className="label">Payment status</span>
            <select className="field" name="paymentStatus">
              <option value="PAID">Paid</option>
              <option value="UNPAID">Unpaid liability</option>
            </select>
          </label>
          <Field label="Reference" name="reference" />
        </FormCard>
      )}

      {/* Vendor Payables Card */}
      {vendorPayables.length > 0 && (
        <Card>
          <div className="border-b border-stone-200 px-5 py-4 flex items-center justify-between">
            <div>
              <h2 className="font-semibold text-stone-900">
                Outstanding Vendor Payables ({vendorPayables.length})
              </h2>
            </div>
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-300">
              Total Outstanding:{" "}
              {formatInr(
                vendorPayables.reduce(
                  (sum, v) => sum + (v.outstandingPaise || 0),
                  0,
                ),
              )}
            </span>
          </div>

          <div className="divide-y divide-stone-100">
            {vendorPayables.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-4 p-5 hover:bg-stone-50/50"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-stone-900 text-sm">
                      {item.vendorName || item.payeeName || "Unknown Vendor"}
                    </span>
                    <span className="text-xs font-medium text-stone-500">
                      · {item.description}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-stone-500">
                    Date: {item.expenseDate} · Invoiced: {formatInr(item.amountPaise)} · Settled: {formatInr(item.amountPaidPaise || 0)}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <p className="text-xs font-medium text-stone-500">Remaining Due</p>
                    <p className="font-bold text-amber-800 text-sm">
                      {formatInr(item.outstandingPaise)}
                    </p>
                  </div>
                  {canSettleVendor && (
                    <Button
                      variant="secondary"
                      className="h-8 text-xs px-3"
                      onClick={() => openSettleModal(item)}
                    >
                      Record Settlement
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Recorded Vendor Settlements History */}
      {vendorPayments.length > 0 && (
        <Card>
          <div className="border-b border-stone-200 px-5 py-3.5 bg-stone-50/50">
            <h3 className="font-semibold text-stone-900 text-sm">
              Vendor Settlements History ({vendorPayments.length})
            </h3>
          </div>
          <div className="divide-y divide-stone-100">
            {vendorPayments.map((vp) => (
              <div
                key={vp.id}
                className="flex items-center justify-between px-5 py-3.5 text-xs text-stone-700 hover:bg-stone-50/50"
              >
                <div>
                  <span className="font-semibold text-stone-900">
                    {vp.vendorName}
                  </span>
                  <span className="text-stone-500 ml-2">
                    {vp.paymentDate} · {vp.paymentMode}{" "}
                    {vp.reference ? `(${vp.reference})` : ""}
                  </span>
                  {vp.expenseDescription && (
                    <p className="text-[11px] text-stone-500 mt-0.5">
                      For: {vp.expenseDescription}
                    </p>
                  )}
                </div>
                <div className="text-right font-semibold text-emerald-800">
                  {formatInr(vp.amountPaise)}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Project Expenses List */}
      <Card>
        <SectionTitle title="Project expenses" />
        {detail.expenses.length ? (
          detail.expenses.map((expense) => {
            const isReversed = !!expense.correctedById || expense.paymentStatus === "REVERSED";
            return (
              <div
                key={expense.id}
                className="flex items-center justify-between border-t border-stone-100 px-5 py-4"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-medium text-stone-900">{expense.description}</p>
                    {expense.settlementType === "SUPERVISOR_PERSONAL" && (
                      <span className="rounded bg-purple-50 px-2 py-0.5 text-[10px] font-semibold text-purple-700 ring-1 ring-inset ring-purple-600/20">
                        Personal Money
                      </span>
                    )}
                    {expense.settlementType === "UNPAID_VENDOR" && (
                      <span className="rounded bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-600/20">
                        Unpaid Vendor
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-stone-500 mt-0.5">
                    {(expense.expenseTypeName || expense.category).replaceAll("_", " ")} ·{" "}
                    {expense.stageName || "Project-wide"} · {expense.expenseDate}
                    {expense.vendorName
                      ? ` · Vendor: ${expense.vendorName}`
                      : expense.payeeName
                        ? ` · Payee: ${expense.payeeName}`
                        : ""}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <p className={`font-semibold ${isReversed ? "line-through text-stone-400" : "text-stone-900"}`}>
                      {formatInr(expense.amountPaise)}
                    </p>
                    <Badge value={isReversed ? "REVERSED" : expense.paymentStatus} />
                  </div>
                  {canReverse && expense.paymentStatus === "PAID" && !isReversed && (
                    <Button
                      variant="secondary"
                      className="h-8 text-xs px-2.5"
                      disabled={busy}
                      onClick={() => handleReverse(expense.id)}
                    >
                      Reverse
                    </Button>
                  )}
                  {user?.role === "SUPER_ADMIN" && onDeleteExpense && (
                    <DeleteButton
                      onClick={() => onDeleteExpense(expense)}
                      title="Delete expense"
                    />
                  )}
                </div>
              </div>
            );
          })
        ) : (
          <EmptyState title="No project expenses" />
        )}
      </Card>

      {/* Settle Vendor Payable Dialog Modal */}
      {settlingPayable && (
        <Dialog
          open
          title={`Settle Bill: ${settlingPayable.vendorName || "Vendor"}`}
          onClose={() => setSettlingPayable(null)}
        >
          <form onSubmit={handleSettleVendor} className="space-y-4">
            <div>
              <p className="text-xs text-stone-500">Bill Description:</p>
              <p className="text-sm font-medium text-stone-900">
                {settlingPayable.description}
              </p>
              <p className="text-xs text-stone-500 mt-1">
                Outstanding Balance:{" "}
                <span className="font-semibold text-stone-800">
                  {formatInr(settlingPayable.outstandingPaise)}
                </span>
              </p>
            </div>

            {!expenseOnly && !companyWallet && <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                Funding Source *
              </label>
              <select
                className="field mt-1 bg-white"
                value={settleFundingSource}
                onChange={(e) => setSettleFundingSource(e.target.value as any)}
              >
                <option value="FINANCIAL_ACCOUNT">{walletCutover ? "Employee Wallet" : "Company / Authorized Custody Account"}</option>
                <option value="SUPERVISOR_PERSONAL">Supervisor Personal Money (Reimbursable)</option>
              </select>
            </div>}

            {expenseOnly ? null : companyWallet ? (
              <div className="text-sm text-stone-700">Funding source · Company Wallet</div>
            ) : settleFundingSource === "FINANCIAL_ACCOUNT" ? !walletCutover && (
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Source Account *
                </label>
                <select
                  name="sourceAccountId"
                  className="field mt-1 bg-white"
                  defaultValue={companyAccount?.id}
                  required
                >
                  {companyAccount && (
                    <option value={companyAccount.id}>
                      Company Wallet ({formatInr(companyAccount.availablePaise)} available)
                    </option>
                  )}
                  {ownAccount && (
                    <option value={ownAccount.id}>
                      My Personal Project Account ({formatInr(ownAccount.availablePaise)} available)
                    </option>
                  )}
                </select>
              </div>
            ) : (
              <div className="rounded-md bg-purple-50 p-3 text-xs text-purple-800 border border-purple-200">
                Paid using personal funds. This creates an approved reimbursement claim liability for you without debiting company accounts, settling the vendor bill cleanly.
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                Settlement Amount (₹) *
              </label>
              <Input
                name="amount"
                type="number"
                step="0.01"
                required
                className="mt-1"
                value={settleAmount}
                onChange={(e) => setSettleAmount(e.target.value)}
              />
              <span className="text-xs text-stone-500 mt-1 block">
                Enter full or partial payment up to {formatInr(settlingPayable.outstandingPaise)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Payment Date *
                </label>
                <Input
                  name="paymentDate"
                  type="date"
                  required
                  defaultValue={new Date().toISOString().split("T")[0]}
                  className="mt-1"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Payment Mode *
                </label>
                <select
                  name="paymentMode"
                  className="field mt-1 bg-white"
                  required
                  defaultValue="BANK_TRANSFER"
                >
                  <option value="BANK_TRANSFER">Bank Transfer (NEFT/RTGS)</option>
                  <option value="UPI">UPI</option>
                  <option value="CASH">Cash</option>
                  <option value="CHEQUE">Cheque</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                Reference / UTR # (optional)
              </label>
              <Input name="reference" className="mt-1" placeholder="e.g. UTR1928374" />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                Notes (optional)
              </label>
              <textarea
                name="notes"
                className="field mt-1 min-h-16 resize-y text-xs"
                placeholder="Payment details or cheque number..."
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-stone-200">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setSettlingPayable(null)}
                disabled={settling}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={settling}>
                {settling ? "Recording…" : "Confirm Payment"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}

function DocumentsAndApprovals({
  documents,
  approvals,
  detail,
  user,
  busy,
  projectId,
  run,
  onDeleteDocument,
}: {
  documents: DocumentRow[];
  approvals: ApprovalRow[];
  detail: Detail;
  user: any;
  busy: boolean;
  projectId: string;
  run: Runner;
  onDeleteDocument?: (document: DocumentRow) => void;
}) {
  const isClient = user?.role === "CLIENT";
  const canRequestChanges = isClient ? detail.capabilities?.request_document_changes !== false : true;
  const clientApprovalRequired = detail.project?.clientDocumentApprovalRequired !== false;
  const canShowApprovalForm = user?.role !== "SITE_SUPERVISOR" && (isClient ? canRequestChanges : true);
  const canDownloadDocuments = !isClient || detail.capabilities?.download_documents !== false;

  const engineers = detail.assignments.filter(
    (assignment) => assignment.role === "CIVIL_ENGINEER",
  );
  const upload = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void run(
      () =>
        api(`/projects/${projectId}/documents`, { method: "POST", body: data }),
      "Document uploaded.",
    ).then(() => form.reset());
  };
  const requestApproval = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const document = documents.find(
      (item) => item.id === data.get("documentId"),
    );
    void run(
      () =>
        api(`/projects/${projectId}/approvals`, {
          method: "POST",
          body: JSON.stringify({
            documentVersionId: document?.versionId ?? null,
            type:
              user?.role === "CLIENT" ? "CHANGE_REQUEST" : "DOCUMENT_APPROVAL",
            notes: data.get("notes"),
            assignedApproverId: data.get("approverId") || null,
          }),
        }),
      user?.role === "CLIENT" ? "Change request submitted." : "Approval request created.",
    ).then(() => form.reset());
  };
  return (
    <div className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-2">
        <FormCard
          title="Upload document"
          onSubmit={upload}
          busy={busy}
          multipart
        >
          <Field label="Title" name="title" />
          <label>
            <span className="label">Category</span>
            <select className="field" name="category">
              <option value="ARCHITECTURAL_DRAWING">
                Architectural drawing
              </option>
              <option value="CONSTRUCTION_PLAN">Construction plan</option>
              <option value="LAND_DOCUMENT">Land document</option>
              <option value="CLIENT_REQUIREMENT">Client requirement</option>
              <option value="SUPPORTING_DOCUMENT">Supporting document</option>
            </select>
          </label>
          <label className="sm:col-span-2">
            <span className="label">File</span>
            <input
              className="field h-auto py-3"
              name="file"
              type="file"
              accept={SUPPORTED_UPLOAD_ACCEPT}
              required
            />
          </label>
        </FormCard>
        {canShowApprovalForm && (
          <FormCard
            title={
              isClient
                ? "Request a change"
                : clientApprovalRequired
                  ? "Request client approval"
                  : "Request internal review"
            }
            submitLabel={
              isClient
                ? "Submit Change Request"
                : clientApprovalRequired
                  ? "Send to Client for Approval"
                  : "Send for Internal Review"
            }
            onSubmit={requestApproval}
            busy={busy}
          >
            {!isClient && !clientApprovalRequired && (
              <div className="sm:col-span-2 rounded border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
                Client document approval is disabled for this project. Approval will be routed to an authorized internal reviewer.
              </div>
            )}
            <label>
              <span className="label">Document</span>
              <select className="field" name="documentId">
                <option value="">Project information / budget</option>
                {documents.map((document) => (
                  <option key={document.id} value={document.id}>
                    {document.title} (v{document.currentVersion})
                  </option>
                ))}
              </select>
            </label>
            {isClient ? (
              <label>
                <span className="label">Civil Engineer</span>
                <select className="field" name="approverId" required>
                  <option value="">Choose engineer</option>
                  {engineers.map((engineer) => (
                    <option key={engineer.id} value={engineer.userId}>
                      {engineer.fullName}
                    </option>
                  ))}
                </select>
              </label>
            ) : !clientApprovalRequired ? (
              <label>
                <span className="label">Internal Reviewer</span>
                <select className="field" name="approverId">
                  <option value="">Default (Site Engineer / Creator)</option>
                  {engineers.map((engineer) => (
                    <option key={engineer.id} value={engineer.userId}>
                      {engineer.fullName}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="sm:col-span-2">
              <span className="label">Notes</span>
              <textarea className="textarea" name="notes" required />
            </label>
          </FormCard>
        )}
      </div>
      <Card>
        <SectionTitle title="Document register" />
        {documents.length ? (
          documents.map((document) => (
            <div
              key={document.id}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 px-5 py-4"
            >
              <div className="flex gap-3">
                <FileText className="mt-0.5 text-stone-500" size={20} />
                <div>
                  <p className="font-medium">{document.title}</p>
                  <p className="text-xs text-stone-500">
                    {document.category.replaceAll("_", " ")} · v
                    {document.currentVersion} · {document.uploadedBy}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {canDownloadDocuments && (
                  <a
                    className="inline-flex h-9 items-center gap-2 rounded-md border border-stone-300 px-3 text-xs font-medium hover:bg-stone-50"
                    href={`${API_URL}/api/projects/${projectId}/documents/${document.id}/download`}
                  >
                    <Download size={14} /> Download
                  </a>
                )}
                {user?.role === "SUPER_ADMIN" && onDeleteDocument && (
                  <DeleteButton
                    onClick={() => onDeleteDocument(document)}
                    title="Delete document"
                  />
                )}
              </div>
            </div>
          ))
        ) : (
          <EmptyState title="No documents" />
        )}
      </Card>
      <Card>
        <SectionTitle title="Approval history" />
        {approvals.length ? (
          approvals.map((approval) => (
            <div
              key={approval.id}
              className="border-t border-stone-100 px-5 py-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-medium">
                    {approval.documentTitle ||
                      approval.type.replaceAll("_", " ")}
                    {approval.documentVersion
                      ? ` · v${approval.documentVersion}`
                      : ""}
                  </p>
                  <p className="mt-1 text-sm text-stone-600">
                    {approval.notes}
                  </p>
                  <p className="mt-1 text-xs text-stone-500">
                    Requested by {approval.requestedBy} · Assigned to{" "}
                    {approval.assignedApprover}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge value={["REDO_REQUIRED", "REVISION_REQUESTED", "RETURNED"].includes(approval.status) ? "REJECTED" : approval.status} />
                  {approval.status === "PENDING" &&
                    approval.requestedById !== user?.id &&
                    (approval.assignedApproverId === user?.id ||
                      ((user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") && user?.permissions?.includes("projects.approve"))) && (
                      <>
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() => {
                            const reason = window.prompt("Reason for rejection");
                            if (!reason?.trim()) return;
                            void run(
                              () => api(`/projects/${projectId}/approvals/${approval.id}/decision`, {
                                method: "POST",
                                body: JSON.stringify({ status: "REJECTED", notes: reason.trim(), idempotencyKey: crypto.randomUUID() }),
                              }),
                              "Request rejected.",
                            );
                          }}
                        >
                          Reject
                        </Button>
                        <Button
                          disabled={busy}
                          onClick={() =>
                            void run(
                              () =>
                                api(
                                  `/projects/${projectId}/approvals/${approval.id}/decision`,
                                  {
                                    method: "POST",
                                    body: JSON.stringify({
                                      status: "APPROVED",
                                      notes: "Approved",
                                      idempotencyKey: crypto.randomUUID(),
                                    }),
                                  },
                                ),
                              "Approval recorded.",
                            )
                          }
                        >
                          Approve
                        </Button>
                      </>
                    )}
                  {approval.status === "PENDING" && approval.requestedById === user?.id && (
                    <>
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          const notes = window.prompt("Update request notes", approval.notes);
                          if (notes == null || notes.trim().length < 2) return;
                          void run(
                            () => api(`/projects/${projectId}/approvals/${approval.id}`, {
                              method: "PUT",
                              body: JSON.stringify({
                                documentVersionId: approval.documentVersionId,
                                type: approval.type,
                                notes: notes.trim(),
                                assignedApproverId: approval.assignedApproverId,
                              }),
                            }),
                            "Approval request updated.",
                          );
                        }}
                      >
                        Edit
                      </Button>
                      {approval.status === "PENDING" && <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          if (!window.confirm("Cancel this approval request?")) return;
                          void run(
                            () => api(`/projects/${projectId}/approvals/${approval.id}/cancel`, { method: "POST" }),
                            "Approval request cancelled.",
                          );
                        }}
                      >
                        Cancel
                      </Button>}
                    </>
                  )}
                </div>
              </div>
            </div>
          ))
        ) : (
          <EmptyState title="No approval requests" />
        )}
      </Card>
    </div>
  );
}

function MoneyFields() {
  return (
    <>
      <Field label="Amount (INR)" name="amount" type="number" />
      <Field label="Payment date" name="date" type="date" />
      <label>
        <span className="label">Payment mode</span>
        <select className="field" name="mode">
          <option value="BANK_TRANSFER">Bank transfer</option>
          <option value="UPI">UPI</option>
          <option value="CHEQUE">Cheque</option>
          <option value="CASH">Cash</option>
          <option value="OTHER">Other</option>
        </select>
      </label>
      <Field label="Reference" name="reference" />
      <label className="sm:col-span-2">
        <span className="label">Notes</span>
        <textarea className="textarea" name="notes" />
      </label>
    </>
  );
}
function FormCard({
  title,
  onSubmit,
  busy,
  children,
  multipart = false,
  submitLabel,
}: {
  title: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  busy: boolean;
  children: ReactNode;
  multipart?: boolean;
  submitLabel?: string;
}) {
  return (
    <Card className="p-5">
      <h2 className="font-semibold">{title}</h2>
      <form
        className="mt-4 grid gap-4 sm:grid-cols-2"
        onSubmit={onSubmit}
        encType={multipart ? "multipart/form-data" : undefined}
      >
        {children}
        <div className="sm:col-span-2">
          <Button disabled={busy} type="submit">
            <Plus size={16} /> {busy ? "Saving…" : (submitLabel || "Save")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
function Field({
  label,
  name,
  type = "text",
}: {
  label: string;
  name: string;
  type?: string;
}) {
  return (
    <label>
      <span className="label">{label}</span>
      <Input
        name={name}
        type={type}
        required={!["reference", "payee"].includes(name)}
        step={type === "number" ? "0.01" : undefined}
        min={type === "number" ? "0.01" : undefined}
      />
    </label>
  );
}
function SectionTitle({ title }: { title: string }) {
  return (
    <div className="px-5 py-4">
      <h2 className="font-semibold">{title}</h2>
    </div>
  );
}
function Data({
  label,
  value,
  monospace = false,
  highlight = false,
}: {
  label: string;
  value: string;
  monospace?: boolean;
  highlight?: boolean;
}) {
  return (
    <div>
      <dt className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-stone-500">
        {label}
      </dt>
      <dd
        className={`mt-0.5 text-xs sm:text-[13px] font-medium leading-snug ${monospace ? "font-mono text-xs text-stone-700 break-all" : "text-stone-900"
          } ${highlight ? "text-sm sm:text-base font-bold text-[#17243B]" : ""}`}
      >
        {value}
      </dd>
    </div>
  );
}
