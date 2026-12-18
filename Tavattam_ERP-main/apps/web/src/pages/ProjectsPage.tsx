import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Eye,
  FolderKanban,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { Button, Card, EmptyState, ErrorNotice, Input } from "../components/ui";
import { api } from "../lib/api";
import { cn } from "../lib/utils";
import { ConfirmDeleteDialog } from "../components/ConfirmDeleteDialog";
import { getStageStatusKey } from "../components/ConnectedStageCards";

export interface ProjectStageSummary {
  id: string;
  name: string;
  sequence: number;
  status: "COMPLETED" | "IN_PROGRESS" | "NOT_STARTED";
}

interface ProjectItem {
  id: string;
  projectCode: string;
  name: string;
  projectType: string;
  address: string;
  status: string;
  canDeleteDraft?: boolean;
  agreedValuePaise: number;
  expectedStartDate: string | null;
  expectedCompletionDate: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  clientName: string;
  clientContact: string | null;
  receivedPaise: number;
  spentPaise: number;
  balancePaise: number;
  hasPendingApproval: boolean;
  pendingClientApprovalsCount?: number;
  pendingAdminApprovalsCount?: number;
  pendingStageApprovalsCount?: number;
  isOverdue: boolean;
  stages?: ProjectStageSummary[];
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
  items: ProjectItem[];
  totalItems: number;
  totalPages: number;
  page: number;
  pageSize: number;
}

function ProjectStatusBadge({ status }: { status: string }) {
  const statusMap: Record<string, { label: string; className: string }> = {
    DRAFT: { label: "Setup Incomplete", className: "bg-slate-100 text-slate-700 ring-slate-200" },
    AWAITING_CLIENT_APPROVAL: { label: "Pending Approval", className: "bg-amber-50 text-amber-800 ring-amber-200" },
    ACTIVE: { label: "Active", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
    APPROVED: { label: "Active", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
    IN_PROGRESS: { label: "Active", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
    INACTIVE: { label: "Inactive", className: "bg-slate-100 text-slate-600 ring-slate-200" },
    COMPLETED: { label: "Completed", className: "bg-blue-50 text-blue-700 ring-blue-200" },
  };
  const entry = statusMap[status] ?? {
    label: status.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
    className: "bg-slate-100 text-slate-700 ring-slate-200",
  };
  return (
    <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset", entry.className)}>
      {entry.label}
    </span>
  );
}

export function ProjectsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isClient = user?.role === "CLIENT";

  // Filter and pagination states
  const [items, setItems] = useState<ProjectItem[]>([]);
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
  const [page, setPage] = useState(1);
  const [pageSize] = useState(15);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [listRevision, setListRevision] = useState(0);
  const [projectToDelete, setProjectToDelete] = useState<ProjectItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Load stats
  const loadStats = async () => {
    try {
      const res = await api<OverviewStats>("/projects/stats");
      setStats(res);
    } catch {
      // Non-fatal, fallback to 0
    }
  };

  useEffect(() => {
    void loadStats();
  }, []);

  // Fetch filtered projects
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams();
      if (query.trim()) params.set("q", query.trim());
      if (statusFilter) params.set("status", statusFilter);
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));

      api<ProjectListResponse>(`/projects?${params.toString()}`, { signal: controller.signal })
        .then((result) => {
          if (controller.signal.aborted) return;
          setItems(result.items || []);
          setTotalItems(result.totalItems || result.items?.length || 0);
          setTotalPages(result.totalPages || 1);
          setError("");
        })
        .catch((reason) => {
          if (controller.signal.aborted) return;
          setError(reason instanceof Error ? reason.message : "Failed to load projects");
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, statusFilter, page, pageSize, listRevision]);

  // Handle card click to filter
  const handleCardClick = (cardStatus: string) => {
    setPage(1);
    if (statusFilter === cardStatus) {
      // Toggle off if already selected
      setStatusFilter("");
    } else {
      setStatusFilter(cardStatus);
    }
  };

  // Reset all filters
  const handleClearFilters = () => {
    setQuery("");
    setStatusFilter("");
    setPage(1);
  };

  const hasActiveFilters = Boolean(query.trim()) || Boolean(statusFilter);
  const draftCount = items.filter((project) => project.status === "DRAFT").length;

  const draftDeleteButton = (project: ProjectItem) => project.status === "DRAFT" && project.canDeleteDraft && (
    <button
      type="button"
      title="Delete Draft"
      aria-label="Delete Draft"
      className="grid size-7 shrink-0 place-items-center rounded-lg border border-red-200 text-red-600 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-red-500"
      onClick={(event) => {
        event.stopPropagation();
        setDeleteError(null);
        setProjectToDelete(project);
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Trash2 size={14} aria-hidden="true" />
    </button>
  );

  return (
    <div className="space-y-6 bg-[#F8FAFC] lg:bg-transparent">
      {/* Top Header */}
      <div className="flex flex-row items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#0F172A] sm:text-3xl"><span className="lg:hidden">Projects</span><span className="hidden lg:inline">{isClient
              ? "My Projects"
              : user?.permissions.includes("projects.create")
              ? "Project Overview"
              : "My Projects Overview"}</span></h1>
        </div>
        <div className="flex items-center gap-3">
          {hasActiveFilters && (
            <Button
              variant="secondary"
              onClick={handleClearFilters}
              className="text-xs h-9 px-3 gap-1.5"
            >
              <X size={14} /> Clear Filters
            </Button>
          )}
          {!isClient && user?.permissions.includes("projects.create") && (
            <Link to="/projects/new">
              <Button className="h-9 shrink-0 gap-1.5 px-3 text-xs font-bold">
                <Plus size={16} /><span className="lg:hidden">Add</span><span className="hidden lg:inline">New Project</span>
              </Button>
            </Link>
          )}
        </div>
      </div>

      {error && <ErrorNotice message={error} />}

      {/* PHASE 2: 5 Summary Cards */}
      <div className="hidden grid-cols-2 gap-3 sm:grid-cols-3 lg:grid">
        {/* Card 1: Total Projects */}
        <button
          type="button"
          onClick={() => handleCardClick("")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-card",
            statusFilter === ""
              ? "border-[#0052FF] ring-2 ring-[#0052FF]/15 shadow-sm"
              : "border-[#E2E8F0] hover:border-[#CBD5E1] hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#64748B]">
            <span className="text-xs font-bold uppercase tracking-wider">Total</span>
            <SlidersHorizontal size={15} className="text-[#8F9CAE]" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#0F172A]">{stats.totalProjects}</p>
          <span className="mt-1 text-[11px] text-[#64748B]">All registered</span>
        </button>

        {/* Card 2: In Progress */}
        <button
          type="button"
          onClick={() => handleCardClick("IN_PROGRESS")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-card",
            statusFilter === "IN_PROGRESS"
              ? "border-[#0052FF] ring-2 ring-[#0052FF]/15 bg-[#0052FF]/5 shadow-sm"
              : "border-[#E2E8F0] hover:border-[#0052FF]/40 hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#0052FF]">
            <span className="text-xs font-bold uppercase tracking-wider">In Progress</span>
            <Clock size={15} />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#0F172A]">{stats.inProgress}</p>
          <span className="mt-1 text-[11px] text-[#0052FF] font-medium">Active execution</span>
        </button>

        {/* Card 3: Completed */}
        <button
          type="button"
          onClick={() => handleCardClick("COMPLETED")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-card",
            statusFilter === "COMPLETED"
              ? "border-[#16A34A] ring-2 ring-[#16A34A]/15 bg-[#16A34A]/5 shadow-sm"
              : "border-[#E2E8F0] hover:border-[#16A34A]/40 hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#16A34A]">
            <span className="text-xs font-bold uppercase tracking-wider">Completed</span>
            <CheckCircle2 size={15} />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#0F172A]">{stats.completed}</p>
          <span className="mt-1 text-[11px] text-[#16A34A] font-medium">Handed over</span>
        </button>

        {/* Card 4: Need Approval */}
        <button
          type="button"
          onClick={() => handleCardClick("NEED_APPROVAL")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-card",
            statusFilter === "NEED_APPROVAL"
              ? "border-[#F59E0B] ring-2 ring-[#F59E0B]/15 bg-[#F59E0B]/5 shadow-sm"
              : "border-[#E2E8F0] hover:border-[#F59E0B]/40 hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#b87612]">
            <span className="text-xs font-bold uppercase tracking-wider">Need Approval</span>
            <AlertCircle size={15} />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#0F172A]">{stats.needApproval}</p>
          <span className="mt-1 text-[11px] text-[#b87612] font-medium">Action required</span>
        </button>

        {/* Card 5: Overdue Projects */}
        <button
          type="button"
          onClick={() => handleCardClick("OVERDUE")}
          className={cn(
            "flex flex-col text-left p-4 rounded-2xl border transition-all cursor-pointer bg-card",
            statusFilter === "OVERDUE"
              ? "border-[#DC2626] ring-2 ring-[#DC2626]/15 bg-[#DC2626]/5 shadow-sm"
              : "border-[#E2E8F0] hover:border-[#DC2626]/40 hover:-translate-y-0.5",
          )}
        >
          <div className="flex items-center justify-between text-[#DC2626]">
            <span className="text-xs font-bold uppercase tracking-wider">Overdue</span>
            <AlertCircle size={15} />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-[#DC2626]">{stats.overdue}</p>
          <span className="mt-1 text-[11px] text-[#DC2626] font-medium">Past target date</span>
        </button>
      </div>

      <Card className="border-[#0052FF]/15 bg-[#0052FF]/5 p-4 shadow-[0_4px_16px_rgba(15,23,42,0.05)] lg:hidden">
        <div className="flex items-start justify-between gap-3"><p className="text-xs font-semibold text-[#69768B]">Project overview</p><span className="grid h-9 w-9 place-items-center rounded-xl bg-[#E0EFFF] text-[#0052FF]"><FolderKanban size={18} /></span></div>
        <div className="mt-3 flex min-w-0 items-center gap-3"><div className="w-[4.5rem] shrink-0"><p className="text-[22px] font-bold leading-none tabular-nums text-[#0052FF]">{stats.totalProjects}</p><p className="mt-1 text-[10px] leading-3 text-[#69768B]">Total projects</p></div><div className="h-12 w-px shrink-0 bg-[#0052FF]/15" aria-hidden="true" /><div className="grid min-w-0 flex-1 grid-cols-3 gap-1.5"><div className="min-w-0 rounded-lg bg-emerald-50 px-1.5 py-1.5 text-center"><p className="text-sm font-bold leading-4 tabular-nums text-emerald-600">{stats.inProgress}</p><p className="mt-1 truncate text-[9px] leading-3 text-emerald-700">Active</p></div><div className="min-w-0 rounded-lg bg-slate-100 px-1.5 py-1.5 text-center"><p className="text-sm font-bold leading-4 tabular-nums text-slate-600">{draftCount}</p><p className="mt-1 truncate text-[9px] leading-3 text-slate-600">Draft</p></div><div className="min-w-0 rounded-lg bg-red-50 px-1.5 py-1.5 text-center"><p className="text-sm font-bold leading-4 tabular-nums text-red-600">{stats.overdue}</p><p className="mt-1 truncate text-[9px] leading-3 text-red-700">Overdue</p></div></div></div>
      </Card>

      {/* Search Bar */}
      <div className="relative">
        <Search className="absolute left-3.5 top-3 text-[#8F9CAE]" size={17} />
        <Input
          className="pl-10 text-sm h-10 w-full bg-card rounded-xl border border-[#E2E8F0] shadow-xs focus:border-[#0052FF]"
          placeholder="Search by project name, client name, or location…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setPage(1);
            }}
            className="absolute right-3 top-3 text-stone-400 hover:text-stone-700 transition-colors"
            aria-label="Clear search"
          >
            <X size={16} />
          </button>
        )}
      </div>

      <div className="relative flex rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-1 lg:hidden">
        <span className={`absolute inset-y-1 w-[calc(25%-0.25rem)] rounded-lg bg-[#E0EFFF] transition-transform duration-200 ${statusFilter === "IN_PROGRESS" ? "translate-x-full" : statusFilter === "DRAFT" ? "translate-x-[200%]" : statusFilter === "OVERDUE" ? "translate-x-[300%]" : ""}`} aria-hidden="true" />
        {[{ value: "", label: "All" }, { value: "IN_PROGRESS", label: "Active" }, { value: "DRAFT", label: "Draft" }, { value: "OVERDUE", label: "Overdue" }].map((option) => <button key={option.label} type="button" onClick={() => handleCardClick(option.value)} className={`relative z-10 flex min-w-0 flex-1 items-center justify-center rounded-lg px-1.5 py-2 text-xs font-semibold transition-colors ${statusFilter === option.value ? "text-[#0052FF]" : "text-[#69768B] hover:text-[#17243B]"}`}>{option.label}</button>)}
      </div>

      {/* Project Cards Grid */}
      {loading ? (
        <div className="py-20 text-center text-stone-500 bg-card rounded-2xl border border-[#E2E8F0] shadow-xs">
          <RefreshCw size={26} className="mx-auto animate-spin text-[#0052FF]" />
          <p className="mt-3 text-sm font-medium text-[#0F172A]">Loading projects portfolio…</p>
        </div>
      ) : items.length > 0 ? (
        <>
        <div className="hidden grid-cols-1 gap-4 lg:grid md:grid-cols-2 xl:grid-cols-3">
          {items.map((project) => {
            const handleCardNavigate = () => {
              if (project.status === "DRAFT") {
                navigate(`/projects/new?draftId=${project.id}`);
              } else {
                navigate(`/projects/${project.id}`);
              }
            };

            const pendingApprovalCount = Number(
              isClient
                ? project.pendingClientApprovalsCount ?? 0
                : project.pendingAdminApprovalsCount ?? 0,
            );
            const requiresApproval = project.hasPendingApproval && pendingApprovalCount > 0;

            return (
              <div
                key={project.id}
                role="button"
                tabIndex={0}
                onClick={handleCardNavigate}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleCardNavigate();
                  }
                }}
                className={cn(
                  "group flex flex-col justify-between rounded-2xl border p-4 sm:p-5 shadow-xs transition-all duration-200 cursor-pointer text-left",
                  requiresApproval
                    ? "border-amber-300 bg-amber-50/50 hover:-translate-y-0.5 hover:border-amber-400 hover:bg-amber-50/70 hover:shadow-md"
                    : "border-[#E2E8F0] bg-card hover:-translate-y-0.5 hover:border-[#0052FF]/50 hover:shadow-md",
                  "focus:outline-none focus:ring-2 focus:ring-[#0052FF]/30 focus:border-[#0052FF]"
                )}
                aria-label={`Open Project Overview for ${project.name}`}
              >
                {/* Header Information */}
                <div>
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-base font-bold tracking-tight text-[#0F172A] group-hover:text-[#0052FF] transition-colors truncate">
                        {project.name}
                      </h3>
                      <div className="mt-1 flex flex-col gap-0.5 text-xs">
                        <div className="flex items-center gap-1.5 font-medium text-[#0F172A] truncate">
                          {/* <span className="text-[#64748B]">Client:</span> */}
                          {/* <span className="truncate">{project.clientName || "—"}</span> */}
                        </div>
                        {project.address && (
                          <div className="flex items-center gap-1 text-[#64748B] truncate" title={project.address}>
                            <MapPin size={12} className="shrink-0 text-[#8F9CAE]" />
                            <span className="truncate">{project.address}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Status & Actions */}
                    <div
                      className="flex flex-col items-end gap-1.5 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center gap-1">
                        <ProjectStatusBadge status={project.status} />
                        {draftDeleteButton(project)}
                      </div>

                      {requiresApproval && (
                        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 ring-1 ring-inset ring-amber-300">
                          <AlertCircle size={10} /> Approval Required ({pendingApprovalCount})
                        </span>
                      )}
                      {project.isOverdue && (
                        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-red-50 text-red-800 ring-1 ring-inset ring-red-300">
                          <Clock size={10} /> Overdue
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Construction Progress Bar */}
                {(!isClient || project.capabilities?.project_progress) && (() => {
                  const stages = project.stages ?? [];
                  const totalStages = stages.length;
                  const completedStages = stages.filter((s) => getStageStatusKey(s) === "COMPLETED").length;
                  const percent = totalStages > 0 ? Math.round((completedStages / totalStages) * 100) : 0;
                  const isComplete = totalStages > 0 && percent === 100;

                  return (
                    <div className="mt-3.5 pt-3 border-t border-[#E2E8F0]">
                      <div className="mb-2 flex items-center justify-between">
                        {/* <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                          Construction Progress
                        </span> */}
                        <span
                          className={cn(
                            "text-xs font-bold",
                            isComplete ? "text-emerald-600" : "text-[#0F172A]"
                          )}
                        >
                          {percent}%
                        </span>
                      </div>

                      {/* Thin horizontal bar with rounded corners */}
                      <div className="h-2 w-full rounded-full bg-[#E2E8F0] overflow-hidden">
                        <div
                          className={cn(
                            "h-full rounded-full",
                            isComplete ? "bg-emerald-500" : "bg-[#0052FF]"
                          )}
                          style={{ width: `${percent}%` }}
                        />
                      </div>

                      <div className="mt-2 text-[11px] font-semibold text-[#8F9CAE]">
                        {totalStages > 0
                          ? `${completedStages} of ${totalStages} stages completed`
                          : "No stages assigned"}
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
        <div className="grid gap-3 lg:hidden">
          {items.map((project) => {
            const pendingApprovalCount = Number(isClient ? project.pendingClientApprovalsCount ?? 0 : project.pendingAdminApprovalsCount ?? 0);
            const requiresApproval = project.hasPendingApproval && pendingApprovalCount > 0;
            const stages = project.stages ?? [];
            const totalStages = stages.length;
            const completedStages = stages.filter((stage) => getStageStatusKey(stage) === "COMPLETED").length;
            const percent = totalStages > 0 ? Math.round((completedStages / totalStages) * 100) : 0;
            const handleProjectNavigate = () => navigate(project.status === "DRAFT" ? `/projects/new?draftId=${project.id}` : `/projects/${project.id}`);
            return <article key={project.id} role="button" tabIndex={0} onClick={handleProjectNavigate} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); handleProjectNavigate(); } }} className="rounded-2xl border border-[#E2E8F0] bg-white p-3 text-left transition-colors hover:border-[#0052FF]/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0052FF]/30">
              <div className="flex items-start gap-3"><span className="grid h-[42px] w-[42px] shrink-0 place-items-center rounded-xl bg-blue-100 text-[#2347B8]"><FolderKanban size={19} /></span><div className="min-w-0 flex-1"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><h3 className="break-words text-sm font-semibold leading-5 text-[#0F172A]">{project.name}</h3>{project.address && <div className="mt-1 flex min-w-0 items-start gap-1 text-xs text-[#64748B]"><MapPin size={13} className="mt-0.5 shrink-0 text-[#8F9CAE]" /><span className="min-w-0 break-words">{project.address}</span></div>}</div><div className="flex shrink-0 flex-col items-end gap-1"> <div className="flex items-center gap-1"><ProjectStatusBadge status={project.status} />{draftDeleteButton(project)}</div>{project.isOverdue && <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-semibold text-red-700"><Clock size={10} /> Overdue</span>}</div></div></div></div>
              {(!isClient || project.capabilities?.project_progress) && <div className="mt-3 rounded-xl bg-[#EEF4FF] p-2.5"><div className="flex items-center justify-between gap-2"><span className="text-xs font-semibold text-[#69768B]">Project Progress</span><span className="text-xs font-bold text-[#17243B]">{percent}%</span></div><div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#DCE6F5]"><div className={cn("h-full rounded-full", percent === 100 ? "bg-emerald-500" : "bg-[#0052FF]")} style={{ width: `${percent}%` }} /></div><p className="mt-2 text-[11px] font-medium text-[#69768B]">{totalStages > 0 ? `${completedStages} of ${totalStages} stages completed` : "No stages assigned"}</p></div>}
              <div className="mt-3 flex items-center justify-between gap-2"><span className="inline-flex min-w-0 items-center gap-1 text-xs font-semibold text-[#345CF4]">{project.status === "DRAFT" ? "Continue Setup" : "View Project"}<ChevronRight size={15} /></span>{requiresApproval && <span className="text-[10px] font-semibold text-amber-700">Approval required</span>}{project.isOverdue && !requiresApproval && <span className="text-[10px] font-semibold text-red-700">Overdue</span>}</div>
            </article>;
          })}
        </div>
        </>
      ) : (
        <Card className="p-12 text-center rounded-2xl border border-[#E2E8F0] shadow-xs">
          <EmptyState title="No matching projects found">
            {hasActiveFilters && (
              <div className="flex flex-col items-center gap-2 mt-1">
                <Button
                  variant="secondary"
                  onClick={handleClearFilters}
                  className="text-xs"
                >
                  Clear Filters
                </Button>
              </div>
            )}
          </EmptyState>
        </Card>
      )}

      {/* Pagination Bar */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between border border-[#E2E8F0] px-5 py-3.5 text-xs text-stone-600 bg-card rounded-2xl shadow-xs">
          <div>
            Showing{" "}
            <span className="font-semibold text-[#0F172A]">
              {(page - 1) * pageSize + 1}
            </span>{" "}
            to{" "}
            <span className="font-semibold text-[#0F172A]">
              {Math.min(page * pageSize, totalItems)}
            </span>{" "}
            of <span className="font-semibold text-[#0F172A]">{totalItems}</span> projects
          </div>
          <div className="flex items-center gap-2">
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
      <ConfirmDeleteDialog
        open={Boolean(projectToDelete)}
        recordName={projectToDelete?.name}
        title="Delete Draft"
        recordType="project draft"
        error={deleteError}
        loading={isDeleting}
        onConfirm={async () => {
          if (projectToDelete?.status !== "DRAFT" || !projectToDelete.canDeleteDraft || isDeleting) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await api(`/projects/drafts/${projectToDelete.id}`, { method: "DELETE" });
            setItems((prev) => prev.filter((p) => p.id !== projectToDelete.id));
            setTotalItems((prev) => Math.max(0, prev - 1));
            setProjectToDelete(null);
            if (items.length === 1 && page > 1) setPage(page - 1);
            setListRevision((revision) => revision + 1);
          } catch (err: any) {
            setDeleteError(err.message || "Failed to delete draft");
          } finally {
            setIsDeleting(false);
          }
        }}
        onClose={() => {
          if (isDeleting) return;
          setProjectToDelete(null);
          setDeleteError(null);
        }}
      />
    </div>
  );
}
