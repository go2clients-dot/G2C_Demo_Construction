import {
  AlertCircle,
  ArrowUpRight,
  Building2,
  CalendarDays,
  Camera,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  FolderKanban,
  HardHat,
  IndianRupee,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { formatCurrencyInr } from "@tavattam/shared";
import { useAuth } from "../auth";
import { Button, Card } from "../components/ui";
import { api } from "../lib/api";

interface ClientProjectOverview {
  id: string;
  projectCode: string;
  name: string;
  projectType: string;
  address: string;
  status: string;
  expectedStartDate: string | null;
  expectedCompletionDate: string | null;
  totalStages: number;
  completedStages: number;
  progressPercent: number;
  agreedValuePaise: number;
  confirmedPaidPaise: number;
}
interface PendingAction {
  id: string;
  actionType: "PROJECT_APPROVAL" | "PAYMENT_REQUEST" | "APPROVAL_REQUEST";
  projectId: string;
  projectName: string;
  title: string;
  date: string;
  status: string;
  amountPaise: number | null;
  targetId?: string;
}
interface StagePhoto {
  id: string;
  fileName: string;
  url: string;
}
interface ProjectUpdate {
  id: string;
  projectId: string;
  projectName: string;
  stageName: string;
  subStageName?: string | null;
  completedAt: string;
  approvalDate?: string | null;
  description?: string | null;
  approvedPhotosCount: number;
  photos?: StagePhoto[];
}
interface ClientDashboardData {
  projectSummary: {
    totalProjects: number;
    activeProjects: number;
    completedProjects: number;
    awaitingApprovalProjects: number;
  };
  financialSummary: {
    totalApprovedContractValuePaise: number;
    totalConfirmedPaidPaise: number;
    outstandingContractualPaise: number;
    pendingPaymentRequestsCount: number;
    pendingPaymentRequestsPaise: number;
  };
  constructionProgress?: {
    totalStages: number;
    completedStages: number;
    progressPercent: number;
    recentlyApprovedStages: ProjectUpdate[];
  };
  projects: ClientProjectOverview[];
  pendingActions?: PendingAction[];
}

const statusStyles: Record<string, string> = {
  PENDING: "bg-amber-50 text-amber-700 ring-amber-200",
  PARTIALLY_FULFILLED: "bg-amber-50 text-amber-700 ring-amber-200",
  AWAITING_CLIENT_APPROVAL: "bg-amber-50 text-amber-700 ring-amber-200",
  APPROVED: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  ACTIVE: "bg-blue-50 text-blue-700 ring-blue-200",
  IN_PROGRESS: "bg-blue-50 text-blue-700 ring-blue-200",
  COMPLETED: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  REJECTED: "bg-red-50 text-red-700 ring-red-200",
};
function formatDate(value?: string | null) {
  if (!value || value === "CURRENT_TIMESTAMP") return "Not scheduled";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
function readableStatus(value: string) {
  return value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
function StatusPill({ value }: { value: string }) {
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${statusStyles[value] || "bg-slate-50 text-slate-600 ring-slate-200"}`}
    >
      {readableStatus(value)}
    </span>
  );
}
function SectionHeading({ title, to }: { title: string; to: string }) {
  return (
    <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 sm:px-6">
      <h2 className="text-base font-bold text-[#0F172A]">{title}</h2>
      <Link
        to={to}
        className="text-sm font-semibold text-[#3157d5] hover:text-[#1f3faa]"
      >
        View all
      </Link>
    </div>
  );
}
function EmptyPanel({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof Building2;
  title: string;
  body: string;
}) {
  return (
    <div className="flex min-h-44 flex-col items-center justify-center px-6 py-10 text-center">
      <span className="rounded-2xl bg-slate-100 p-3 text-slate-400">
        <Icon size={22} />
      </span>
      <p className="mt-3 text-sm font-semibold text-slate-800">{title}</p>
      <p className="mt-1 max-w-sm text-sm text-slate-500">{body}</p>
    </div>
  );
}

export function ClientDashboardPage() {
  const { user, plan, clientCapabilities } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<ClientDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedUpdate, setSelectedUpdate] = useState<ProjectUpdate | null>(
    null,
  );
  const [projectToApprove, setProjectToApprove] =
    useState<ClientProjectOverview | null>(null);
  const [approving, setApproving] = useState(false);

  const loadDashboard = async () => {
    try {
      setError("");
      setData(await api<ClientDashboardData>("/projects/client-dashboard"));
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to load your dashboard",
      );
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void loadDashboard();
  }, []);
  const confirmProjectApproval = async () => {
    if (!projectToApprove || approving) return;
    try {
      setApproving(true);
      await api(`/projects/${projectToApprove.id}/approve`, {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Approved by client via Client Dashboard",
        }),
      });
      setProjectToApprove(null);
      window.dispatchEvent(new Event("action-required-updated"));
      await loadDashboard();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to approve this project",
      );
    } finally {
      setApproving(false);
    }
  };

  const showPayments = Boolean(
    plan?.valid && plan.features.includes("payments"),
  );
  const projectCapabilities = Object.values(clientCapabilities?.projects ?? {});
  const canAny = (key: keyof (typeof projectCapabilities)[number]) => projectCapabilities.some((permissions) => permissions[key]);
  const showProjectProgress = canAny("project_progress");
  const showFinancialSummary = showPayments && canAny("financial_summary");
  const showOutstandingPayments = showPayments && canAny("outstanding_payments");
  const projects = data?.projects ?? [];
  const updates = (
    data?.constructionProgress?.recentlyApprovedStages ?? []
  ).slice(0, 3);
  const approvals = useMemo(
    () =>
      [...(data?.pendingActions ?? [])]
        .filter((action) => showPayments || action.actionType !== "PAYMENT_REQUEST")
        .sort((a, b) => {
          const pending = [
            "PENDING",
            "PARTIALLY_FULFILLED",
            "AWAITING_CLIENT_APPROVAL",
          ];
          if (pending.includes(a.status) !== pending.includes(b.status))
            return pending.includes(a.status) ? -1 : 1;
          return new Date(b.date).getTime() - new Date(a.date).getTime();
        })
        .slice(0, 4),
    [data?.pendingActions, showPayments],
  );

  if (loading)
    return (
      <div className="space-y-5" aria-label="Loading client dashboard">
        <div className="h-20 animate-pulse rounded-2xl bg-slate-200" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((item) => (
            <div
              key={item}
              className="h-28 animate-pulse rounded-2xl bg-slate-200"
            />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-2xl bg-slate-200" />
      </div>
    );
  if (!data)
    return (
      <Card className="mx-auto max-w-xl border-red-200 p-10 text-center">
        <AlertCircle className="mx-auto text-red-500" size={36} />
        <h1 className="mt-4 text-lg font-bold text-slate-900">
          We couldn’t load your dashboard
        </h1>
        <p className="mt-2 text-sm text-slate-600">{error}</p>
        <Button
          className="mt-5"
          onClick={() => {
            setLoading(true);
            void loadDashboard();
          }}
        >
          Try again
        </Button>
      </Card>
    );

  const financial = data.financialSummary;
  const progress = data.constructionProgress?.progressPercent ?? 0;
  const today = new Date().toLocaleDateString("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const summaryCards = [
    {
      label: "My Projects",
      value: String(data.projectSummary.totalProjects),
      note: `${data.projectSummary.activeProjects} currently active`,
      icon: FolderKanban,
      className: "bg-[#E0EFFF] text-[#0052FF]",
      onClick: () => navigate("/projects"),
    },
    ...(showProjectProgress ? [{
      label: "Overall Progress",
      value: `${progress}%`,
      note: `${data.constructionProgress?.completedStages ?? 0} of ${data.constructionProgress?.totalStages ?? 0} stages completed`,
      icon: HardHat,
      className: "bg-emerald-50 text-emerald-600",
    }] : []),
    ...(showFinancialSummary ? [{
      label: "Total Payable",
      value: formatCurrencyInr(financial.totalApprovedContractValuePaise),
      note: "Across your approved projects",
      icon: IndianRupee,
      className: "bg-blue-50 text-blue-600",
    }] : []),
    ...(showOutstandingPayments ? [{
      label: "Pending Payments",
      value: formatCurrencyInr(financial.outstandingContractualPaise),
      note:
        financial.pendingPaymentRequestsCount > 0
          ? `${financial.pendingPaymentRequestsCount} payment request${financial.pendingPaymentRequestsCount === 1 ? "" : "s"}`
          : "No open payment requests",
      icon: CircleDollarSign,
      className: "bg-amber-50 text-amber-600",
      onClick: () => navigate("/payments"),
    }] : []),
  ];

  return (
    <div className="-m-4 min-h-full bg-slate-50/70 p-4 sm:-m-6 sm:p-6 lg:-m-8 lg:p-8">
      <div className="mx-auto w-full max-w-[1600px] space-y-5">
        <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-sm font-medium text-slate-500">{today}</p>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-[#0F172A] sm:text-3xl">
              Welcome, {user?.displayName || "Client"}
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              Here’s a simple view of your construction projects.
            </p>
          </div>
          {user?.clientCode && (
            <span className="self-start rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-slate-500 ring-1 ring-slate-200 sm:self-auto">
              Client ID: {user.clientCode}
            </span>
          )}
        </header>
        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <AlertCircle className="mt-0.5 shrink-0" size={16} /> {error}
          </div>
        )}
        <section
          className={`grid grid-cols-2 gap-3 ${summaryCards.length >= 4 ? "lg:grid-cols-4" : "lg:grid-cols-2"}`}
          aria-label="Dashboard summary"
        >
          {summaryCards.map(
            ({ label, value, note, icon: Icon, className, onClick }) => (
              <button
                key={label}
                type="button"
                onClick={onClick}
                disabled={!onClick}
                className={`min-w-0 rounded-2xl border border-white/70 p-4 text-left shadow-sm transition sm:p-5 ${className} ${onClick ? "hover:-translate-y-0.5 hover:shadow-md" : "cursor-default"}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-[0.08em] opacity-70 sm:text-sm">
                    {label}
                  </span>
                  <span className="rounded-xl bg-white/70 p-2">
                    <Icon size={18} />
                  </span>
                </div>
                <p
                  className="mt-3 truncate text-xl font-extrabold text-[#0F172A] sm:text-2xl"
                  title={value}
                >
                  {value}
                </p>
                <p className="mt-1 truncate text-xs font-medium opacity-70 sm:text-sm">
                  {note}
                </p>
              </button>
            ),
          )}
        </section>

        <div className="grid gap-5 xl:grid-cols-[1.35fr_0.65fr]">
          <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
            <SectionHeading title="My Projects" to="/projects" />
            {projects.length === 0 ? (
              <EmptyPanel
                icon={Building2}
                title="No projects assigned yet"
                body="Projects linked to your account will appear here."
              />
            ) : (
              <div className="divide-y divide-slate-100">
                {projects.slice(0, 4).map((project) => (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => navigate(`/projects/${project.id}`)}
                    className="group grid w-full grid-cols-[48px_minmax(0,1fr)_auto] items-center gap-3 px-5 py-4 text-left hover:bg-slate-50 sm:grid-cols-[56px_minmax(0,1fr)_140px_auto] sm:gap-4 sm:px-6"
                  >
                    <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#eef3ff] text-[#3157d5] sm:h-14 sm:w-14">
                      <Building2 size={23} />
                    </span>
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-bold text-[#0F172A] sm:text-base">
                          {project.name}
                        </span>
                        <StatusPill value={project.status} />
                      </span>
                      <span className="mt-1 block truncate text-xs text-slate-500 sm:text-sm">
                        {project.projectType || "Construction project"} ·
                        Started {formatDate(project.expectedStartDate)}
                      </span>
                      <span className="mt-2 block sm:hidden">
                        <span className="mb-1 flex justify-between text-xs font-semibold text-slate-600">
                          <span>Progress</span>
                          <span>{project.progressPercent}%</span>
                        </span>
                        <span className="block h-2 overflow-hidden rounded-full bg-slate-100">
                          <span
                            className="block h-full rounded-full bg-[#3157d5]"
                            style={{ width: `${project.progressPercent}%` }}
                          />
                        </span>
                      </span>
                    </span>
                    <span className="hidden sm:block">
                      <span className="mb-1.5 flex justify-between text-xs font-semibold text-slate-600">
                        <span>Progress</span>
                        <span>{project.progressPercent}%</span>
                      </span>
                      <span className="block h-2 overflow-hidden rounded-full bg-slate-100">
                        <span
                          className="block h-full rounded-full bg-[#3157d5]"
                          style={{ width: `${project.progressPercent}%` }}
                        />
                      </span>
                    </span>
                    <ChevronRight
                      className="text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-[#3157d5]"
                      size={20}
                    />
                  </button>
                ))}
              </div>
            )}
          </section>
          <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
            <SectionHeading title="Project Updates" to="/projects" />
            {updates.length === 0 ? (
              <EmptyPanel
                icon={HardHat}
                title="No updates yet"
                body="Approved construction updates will appear here."
              />
            ) : (
              <div className="divide-y divide-slate-100 px-5 sm:px-6">
                {updates.map((update) => (
                  <button
                    key={update.id}
                    type="button"
                    onClick={() => setSelectedUpdate(update)}
                    className="group flex w-full items-start gap-3 py-4 text-left"
                  >
                    <span className="mt-0.5 rounded-xl bg-emerald-50 p-2.5 text-emerald-600">
                      <CheckCircle2 size={18} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-[#0F172A]">
                        {update.stageName}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-slate-500">
                        {update.projectName}
                      </span>
                      <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          <CalendarDays size={13} />{" "}
                          {formatDate(
                            update.approvalDate || update.completedAt,
                          )}
                        </span>
                        {update.approvedPhotosCount > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <Camera size={13} /> {update.approvedPhotosCount}{" "}
                            photo{update.approvedPhotosCount === 1 ? "" : "s"}
                          </span>
                        )}
                      </span>
                    </span>
                    <ChevronRight
                      className="mt-2 text-slate-300 group-hover:text-[#3157d5]"
                      size={18}
                    />
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>

        <div
          className={`grid gap-5 ${showPayments ? "xl:grid-cols-[0.8fr_1.2fr]" : "grid-cols-1"}`}
        >
          {(showFinancialSummary || showOutstandingPayments) && (
            <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
              <SectionHeading title="Money Management" to="/payments" />
              <div className="grid gap-3 p-5 sm:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
                {[
                  ...(showFinancialSummary ? [[
                    "Total Payable",
                    financial.totalApprovedContractValuePaise,
                    "bg-blue-50 text-blue-700",
                  ],
                  [
                    "Paid Amount",
                    financial.totalConfirmedPaidPaise,
                    "bg-emerald-50 text-emerald-700",
                  ]] : []),
                  ...(showOutstandingPayments ? [[
                    "Pending Amount",
                    financial.outstandingContractualPaise,
                    "bg-red-50 text-red-700",
                  ]] : []),
                ].map(([label, amount, colors]) => (
                  <div
                    key={String(label)}
                    className={`min-w-0 rounded-xl p-4 ${colors}`}
                  >
                    <p className="text-xs font-bold uppercase tracking-wide opacity-75">
                      {label}
                    </p>
                    <p
                      className="mt-2 truncate text-lg font-extrabold text-[#0F172A]"
                      title={formatCurrencyInr(Number(amount))}
                    >
                      {formatCurrencyInr(Number(amount))}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}
          <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
            <SectionHeading title="Recent Approvals" to="/approvals" />
            {approvals.length === 0 ? (
              <EmptyPanel
                icon={CheckCircle2}
                title="You’re all caught up"
                body="Approval requests that need your attention will appear here."
              />
            ) : (
              <div className="divide-y divide-slate-100">
                {approvals.map((approval) => (
                  <div
                    key={approval.id}
                    className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:px-6"
                  >
                    <span
                      className={`self-start rounded-xl p-2.5 ${approval.status === "REJECTED" ? "bg-red-50 text-red-600" : approval.status === "APPROVED" ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-600"}`}
                    >
                      {approval.status === "APPROVED" ? (
                        <CheckCircle2 size={18} />
                      ) : (
                        <Clock3 size={18} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-[#0F172A]">
                        {approval.title}
                      </span>
                      <span className="mt-1 block truncate text-xs text-slate-500">
                        {approval.projectName} · {formatDate(approval.date)}
                      </span>
                    </span>
                    <StatusPill value={approval.status} />
                    {approval.actionType === "PROJECT_APPROVAL" ? (
                      <button
                        type="button"
                        onClick={() =>
                          setProjectToApprove(
                            projects.find(
                              (item) => item.id === approval.projectId,
                            ) || null,
                          )
                        }
                        className="inline-flex items-center gap-1 text-sm font-semibold text-[#3157d5]"
                      >
                        Review <ArrowUpRight size={14} />
                      </button>
                    ) : (
                      <Link
                        to={
                          approval.actionType === "PAYMENT_REQUEST" &&
                          showPayments
                            ? "/payments"
                            : "/approvals"
                        }
                        className="inline-flex items-center gap-1 text-sm font-semibold text-[#3157d5]"
                      >
                        Open <ArrowUpRight size={14} />
                      </Link>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {selectedUpdate && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-sm sm:items-center sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-label="Project update details"
        >
          <div className="erp-modal-surface max-h-[90vh] w-full max-w-2xl overflow-y-auto bg-white shadow-2xl">
            <div className="sticky top-0 flex items-start justify-between border-b border-slate-100 bg-white px-5 py-4 sm:px-6">
              <div>
                <p className="text-xs font-semibold text-[#3157d5]">
                  {selectedUpdate.projectName}
                </p>
                <h2 className="mt-1 text-lg font-bold text-[#0F172A]">
                  {selectedUpdate.stageName}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedUpdate(null)}
                className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close"
              >
                <X size={19} />
              </button>
            </div>
            <div className="space-y-5 p-5 sm:p-6">
              <div className="flex flex-wrap gap-2 text-xs text-slate-500">
                <span className="rounded-full bg-slate-100 px-3 py-1.5">
                  Approved{" "}
                  {formatDate(
                    selectedUpdate.approvalDate || selectedUpdate.completedAt,
                  )}
                </span>
                {selectedUpdate.subStageName && (
                  <span className="rounded-full bg-slate-100 px-3 py-1.5">
                    {selectedUpdate.subStageName}
                  </span>
                )}
              </div>
              {selectedUpdate.description && (
                <p className="text-sm leading-6 text-slate-600">
                  {selectedUpdate.description}
                </p>
              )}
              {selectedUpdate.photos && selectedUpdate.photos.length > 0 ? (
                <div>
                  <h3 className="mb-3 text-sm font-bold text-[#0F172A]">
                    Approved site photos
                  </h3>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {selectedUpdate.photos.map((photo) => (
                      <a
                        key={photo.id}
                        href={photo.url}
                        target="_blank"
                        rel="noreferrer"
                        className="aspect-video overflow-hidden rounded-xl bg-slate-100"
                      >
                        <img
                          src={photo.url}
                          alt={photo.fileName || selectedUpdate.stageName}
                          className="h-full w-full object-cover"
                          loading="lazy"
                        />
                      </a>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
                  No client-visible photos are attached to this update.
                </p>
              )}
              <Button
                className="w-full"
                onClick={() =>
                  navigate(`/projects/${selectedUpdate.projectId}`)
                }
              >
                Open project details
              </Button>
            </div>
          </div>
        </div>
      )}
      {projectToApprove && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-5 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Approve project"
        >
          <div className="erp-modal-surface w-full max-w-md bg-white p-6 shadow-2xl">
            <span className="inline-flex rounded-xl bg-amber-50 p-3 text-amber-600">
              <HardHat size={22} />
            </span>
            <h2 className="mt-4 text-xl font-bold text-[#0F172A]">
              Approve {projectToApprove.name}?
            </h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Confirm that you have reviewed the project details and agreed
              value of{" "}
              <strong>
                {formatCurrencyInr(projectToApprove.agreedValuePaise)}
              </strong>
              .
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <Button
                variant="secondary"
                onClick={() => setProjectToApprove(null)}
                disabled={approving}
              >
                Cancel
              </Button>
              <Button
                onClick={() => void confirmProjectApproval()}
                disabled={approving}
              >
                {approving ? "Approving…" : "Approve project"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
