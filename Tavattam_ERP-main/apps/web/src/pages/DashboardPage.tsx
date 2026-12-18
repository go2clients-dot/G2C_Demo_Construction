import {
  AlertCircle,
  BarChart3,
  ArrowRight,
  ArrowUpRight,
  Building2,
  Calendar,
  CheckCircle2,
  CircleCheck,
  Clock,
  Clock3,
  DollarSign,
  FileCheck2,
  FolderKanban,
  HardHat,
  IndianRupee,
  Layers,
  Lightbulb,
  Percent,
  RotateCw,
  Sparkles,
  TrendingDown,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
} from "lucide-react";
import { useEffect, useState, useMemo, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { formatCurrencyInr, formatInr } from "@tavattam/shared";
import { useAuth } from "../auth";
import { Badge, Button, Card, Dialog, ErrorNotice } from "../components/ui";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { API_URL, api } from "../lib/api";
import { cn } from "../lib/utils";

interface DashboardMetrics {
  totalProjects: number;
  completedProjects: number;
  incompleteProjects: number;
  upcomingProjects: number;
  activeProjects: number;
  awaitingApproval: number;
  agreedValuePaise: number;
  pendingApprovals: number;
  pendingStageApprovals: number;
}

interface LabourAttendanceData {
  todayPresent: number;
  todayEligible: number;
  percentage: number;
}

interface ProjectWorkerItem {
  projectId: string;
  projectName: string;
  workersCount: number;
}

interface LabourWagesData {
  paidMonthPaise: number;
  pendingPaise: number;
}

interface ProjectExpensesData {
  totalExpensesPaise: number;
  materialExpensesPaise: number;
  labourExpensesPaise: number;
  otherExpensesPaise: number;
}

interface ProjectFundItem {
  projectId: string;
  projectName: string;
  allocatedPaise: number;
  utilizedPaise: number;
  remainingPaise: number;
  utilizationPercentage: number;
}

interface StandardData {
  companyWalletBalancePaise: number;
  projectFundUtilization: ProjectFundItem[];
  employeeAttendance: {
    presentCount: number;
    eligibleCount: number;
    percentage: number;
  };
  pendingPayments: {
    clientReceivablesPaise: number;
    vendorPayablesPaise: number;
  };
}

interface BusinessData {
  employeePayroll: {
    monthSalaryAmountPaise: number;
    pendingPayrollPaise: number;
    status: string;
  } | null;
  monthlyCashFlow: {
    moneyReceivedPaise: number;
    moneySpentPaise: number;
    netCashFlowPaise: number;
  } | null;
}

interface AdminDashboardResponse {
  planName?: "BASIC" | "STANDARD" | "BUSINESS";
  planFeatures?: string[];
  expenseOverview?: { id: string; name: string; valuePaise: number; category: string; amountPaise: number }[];
  metrics?: DashboardMetrics;
  labourAttendance?: LabourAttendanceData;
  projectWorkers?: ProjectWorkerItem[];
  labourWages?: LabourWagesData;
  projectExpenses?: ProjectExpensesData;
  standard?: StandardData | null;
  business?: BusinessData | null;
}

interface ProjectOption {
  id: string;
  name: string;
  projectCode: string;
  status: string;
  expectedStartDate?: string | null;
  createdAt?: string;
  approvedAt?: string | null;
}

interface ProjectStage {
  id: string;
  name: string;
  sequence: number;
  status: "LOCKED" | "ACTIVE" | "COMPLETED";
}

interface ProjectDetailResponse {
  project: {
    id: string;
    name: string;
    projectCode: string;
    operationalStatus: string;
    plannedStartDate?: string | null;
    approvedAt?: string | null;
    createdAt?: string;
  };
  stages: ProjectStage[];
}

interface SmartAction {
  id: string;
  title: string;
  description: string;
  link: string;
  icon: typeof AlertCircle;
  colorClass: string;
  bgClass: string;
}


function ProjectOverviewDonutCard({ metrics, loading }: { metrics?: DashboardMetrics; loading: boolean }) {
  const total = metrics?.totalProjects ?? 0;
  const completed = metrics?.completedProjects ?? 0;
  const inProgress = metrics?.incompleteProjects ?? 0;
  const upcoming = metrics?.upcomingProjects ?? 0;

  // Donut circumference for r=38: 2 * Math.PI * 38 = 238.76
  const circumference = 238.76;
  const safeTotal = total > 0 ? total : 1;

  const completedRatio = total > 0 ? completed / safeTotal : 0;
  const inProgressRatio = total > 0 ? inProgress / safeTotal : 0;
  const upcomingRatio = total > 0 ? upcoming / safeTotal : 0;

  const completedDash = completedRatio * circumference;
  const inProgressDash = inProgressRatio * circumference;
  const upcomingDash = upcomingRatio * circumference;

  const completedOffset = 0;
  const inProgressOffset = -completedDash;
  const upcomingOffset = -(completedDash + inProgressDash);

  return (
    <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between h-full">
      <div className="flex items-center justify-between border-b border-slate-100 pb-3">
        <div>
          <h2 className="text-base font-semibold text-[#0F172A]">Project Overview</h2>
          <p className="text-xs text-[#64748B] mt-0.5">Portfolio distribution</p>
        </div>
        <div className="grid h-8 w-8 place-items-center rounded-xl bg-[#E0EFFF] text-[#0052FF]">
          <BarChart3 size={16} />
        </div>
      </div>

      <div className="flex flex-col items-center justify-center py-4">
        <div className="relative w-40 h-40 flex items-center justify-center">
          <svg className="w-full h-full -rotate-90 transform" viewBox="0 0 100 100">
            {/* Background Track */}
            <circle
              cx="50"
              cy="50"
              r="38"
              fill="transparent"
              stroke="#EAEAEA"
              strokeWidth="11"
            />
            {total > 0 ? (
              <>
                {/* Completed Slice (Green) */}
                {completed > 0 && (
                  <circle
                    cx="50"
                    cy="50"
                    r="38"
                    fill="transparent"
                    stroke="#16A34A"
                    strokeWidth="11"
                    strokeDasharray={`${completedDash} ${circumference}`}
                    strokeDashoffset={completedOffset}
                    strokeLinecap="round"
                    className="transition-all duration-500 ease-out"
                  />
                )}
                {/* In Progress Slice (Primary Blue) */}
                {inProgress > 0 && (
                  <circle
                    cx="50"
                    cy="50"
                    r="38"
                    fill="transparent"
                    stroke="#0052FF"
                    strokeWidth="11"
                    strokeDasharray={`${inProgressDash} ${circumference}`}
                    strokeDashoffset={inProgressOffset}
                    strokeLinecap="round"
                    className="transition-all duration-500 ease-out"
                  />
                )}
                {/* Upcoming Slice (Amber) */}
                {upcoming > 0 && (
                  <circle
                    cx="50"
                    cy="50"
                    r="38"
                    fill="transparent"
                    stroke="#F59E0B"
                    strokeWidth="11"
                    strokeDasharray={`${upcomingDash} ${circumference}`}
                    strokeDashoffset={upcomingOffset}
                    strokeLinecap="round"
                    className="transition-all duration-500 ease-out"
                  />
                )}
              </>
            ) : (
              <circle
                cx="50"
                cy="50"
                r="38"
                fill="transparent"
                stroke="#E2E8F0"
                strokeWidth="11"
              />
            )}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <span className="text-2xl sm:text-[26px] font-semibold text-[#0F172A] tracking-tight">
              {loading ? "..." : total}
            </span>
            <span className="text-[10px] font-medium uppercase tracking-wider text-[#64748B]">
              Projects
            </span>
          </div>
        </div>

        {/* Legend */}
        <div className="w-full grid grid-cols-3 gap-2 pt-3 mt-1 border-t border-slate-100 text-xs">
          <div className="flex flex-col items-center text-center">
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#16A34A]" />
              <span className="text-[11px] font-medium text-[#64748B]">Done</span>
            </div>
            <strong className="mt-0.5 text-xs font-bold text-[#0F172A]">
              {loading ? "..." : completed}
            </strong>
          </div>

          <div className="flex flex-col items-center text-center">
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#0052FF]" />
              <span className="text-[11px] font-medium text-[#64748B]">Active</span>
            </div>
            <strong className="mt-0.5 text-xs font-bold text-[#0F172A]">
              {loading ? "..." : inProgress}
            </strong>
          </div>

          <div className="flex flex-col items-center text-center">
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#F59E0B]" />
              <span className="text-[11px] font-medium text-[#64748B]">Upcoming</span>
            </div>
            <strong className="mt-0.5 text-xs font-bold text-[#0F172A]">
              {loading ? "..." : upcoming}
            </strong>
          </div>
        </div>
      </div>
    </Card>
  );
}

function ProjectExpenseOverview({ rows }: { rows: NonNullable<AdminDashboardResponse["expenseOverview"]> }) {
  const [selected, setSelected] = useState("");
  const projects = new Map<string, { name: string; valuePaise: number; spentPaise: number }>();
  const categories = new Map<string, number>();
  for (const row of rows) {
    const project = projects.get(row.id) ?? { name: row.name, valuePaise: row.valuePaise, spentPaise: 0 };
    project.spentPaise += row.amountPaise;
    projects.set(row.id, project);
    if ((!selected || selected === row.id) && row.category && row.amountPaise) {
      categories.set(row.category, (categories.get(row.category) ?? 0) + row.amountPaise);
    }
  }
  const visible = [...projects].filter(([id]) => !selected || selected === id);
  const value = visible.reduce((sum, [, project]) => sum + project.valuePaise, 0);
  const spent = visible.reduce((sum, [, project]) => sum + project.spentPaise, 0);
  const percent = (amount: number, total: number) => total > 0 ? `${(amount / total * 100).toFixed(1)}%` : "—";

  return <Card className="space-y-4 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-sm font-semibold text-slate-900">Project Expense Overview</h2>
      <select aria-label="Project" className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
        value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="">All Projects</option>
        {[...projects].map(([id, project]) => <option value={id} key={id}>{project.name}</option>)}
      </select>
    </div>
    <dl className="grid gap-2 sm:grid-cols-3">
      {[
        ["Total Project Value", formatCurrencyInr(value)],
        ["Total Recorded Expenses", formatCurrencyInr(spent)],
        ["Expense Percentage", percent(spent, value)],
      ].map(([label, amount]) => <div key={label} className="rounded-lg bg-slate-50 p-3">
        <dt className="text-xs text-slate-600">{label}</dt>
        <dd className="mt-1 font-semibold tabular-nums text-slate-900">{amount}</dd>
      </div>)}
    </dl>
    <div className="grid gap-4 sm:grid-cols-2">
      <div>
        <h3 className="text-sm font-semibold">Expense Category Split-up</h3>
        {categories.size ? [...categories].sort(([, a], [, b]) => b - a).map(([label, amount]) =>
          <div key={label} className="flex justify-between gap-2 border-b border-slate-100 py-2 text-sm">
            <span>{label}</span><span>{formatCurrencyInr(amount)}</span>
          </div>) : <p className="py-2 text-sm text-slate-500">No recorded expenses</p>}
      </div>
      <div>
        <h3 className="text-sm font-semibold">Project-wise Expense Breakdown</h3>
        {visible.length ? visible.map(([id, project]) => <div key={id}
          className="flex justify-between gap-2 border-b border-slate-100 py-2 text-sm">
          <span>{project.name}</span><span>{formatCurrencyInr(project.spentPaise)} · {percent(project.spentPaise, project.valuePaise)}</span>
        </div>) : <p className="py-2 text-sm text-slate-500">No projects</p>}
      </div>
    </div>
  </Card>;
}

function DashboardSkeleton({ label, className }: { label: string; className?: string }) {
  return <span role="status" aria-label={label} className={cn("inline-block h-5 w-12 animate-pulse rounded bg-slate-200", className)} />;
}

export function DashboardPage() {
  const { user, plan, hasPlanFeature } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [dashData, setDashData] = useState<AdminDashboardResponse | null>(null);
  const dashboardPending = useRef(false);
  const projectsPending = useRef(false);

  // Project selector for Section B: Project Status
  const [projectsList, setProjectsList] = useState<ProjectOption[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [projectsError, setProjectsError] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [projectDetail, setProjectDetail] = useState<ProjectDetailResponse | null>(null);
  const [loadingProjectDetail, setLoadingProjectDetail] = useState(false);

  // Plan level detection: use authoritative plan info from context and response
  const activePlanType: "BASIC" | "STANDARD" | "BUSINESS" = useMemo(() => {
    if (dashData?.planName) return dashData.planName;
    if (plan?.name === "BUSINESS") return "BUSINESS";
    if (plan?.name === "STANDARD") return "STANDARD";
    return "BASIC";
  }, [dashData?.planName, plan?.name]);

  const loadDashboardData = async () => {
    if (dashboardPending.current) return;
    dashboardPending.current = true;
    setLoading(true);
    setError("");
    try {
      setDashData(await api<AdminDashboardResponse>("/admin/dashboard"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load admin dashboard data");
    } finally {
      dashboardPending.current = false;
      setLoading(false);
    }
  };

  const loadProjects = async () => {
    if (projectsPending.current) return;
    projectsPending.current = true;
    setLoadingProjects(true);
    setProjectsError("");
    try {
      const response = await api<{ items: ProjectOption[] }>("/projects?pageSize=100");
      const items = Array.isArray(response?.items) ? response.items : [];
      const preferred = items.find((project) => project.status === "ACTIVE" || project.status === "APPROVED") ?? items[0];
      setProjectsList(items);
      setSelectedProjectId((selected) => items.some((project) => project.id === selected) ? selected : preferred?.id ?? "");
    } catch {
      setProjectsError("Could not load the project selector.");
    } finally {
      projectsPending.current = false;
      setLoadingProjects(false);
    }
  };

  const refreshDashboard = () => {
    void loadDashboardData();
    void loadProjects();
  };

  useEffect(() => {
    refreshDashboard();
  }, []);

  // When selected project changes, fetch its detailed stage and timing records
  useEffect(() => {
    if (!selectedProjectId) {
      setProjectDetail(null);
      setLoadingProjectDetail(false);
      return;
    }
    let isCancelled = false;
    setProjectDetail(null);
    setLoadingProjectDetail(true);

    api<ProjectDetailResponse>(`/projects/${selectedProjectId}`)
      .then((res) => {
        if (!isCancelled) {
          setProjectDetail(res);
        }
      })
      .catch((err) => {
        if (!isCancelled) {
          console.warn("Failed to fetch project detail for dashboard:", err);
          setProjectDetail(null);
        }
      })
      .finally(() => {
        if (!isCancelled) setLoadingProjectDetail(false);
      });

    return () => {
      isCancelled = true;
    };
  }, [selectedProjectId]);

  // Selected Project Stats Calculation
  const projectStats = useMemo(() => {
    if (!projectDetail) {
      return {
        totalStages: 0,
        completedStages: 0,
        inProgressStages: 0,
        upcomingStages: 0,
        completionPercent: 0,
        daysRunning: 0,
      };
    }
    const stages = projectDetail.stages || [];
    const total = stages.length;
    const completed = stages.filter((s) => s.status === "COMPLETED").length;
    const inProgress = stages.filter((s) => s.status === "ACTIVE").length;
    const upcoming = stages.filter((s) => s.status === "LOCKED").length;
    const percent = total > 0 ? Math.round((completed / total) * 100) : 0;

    // Calculate actual days running from project start/approval/created date
    const startStr =
      projectDetail.project.approvedAt ||
      projectDetail.project.plannedStartDate ||
      projectDetail.project.createdAt;
    let daysRunning = 0;
    if (startStr) {
      const startTime = new Date(startStr).getTime();
      const diffMs = Date.now() - startTime;
      if (diffMs > 0) {
        daysRunning = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      }
    }

    return {
      totalStages: total,
      completedStages: completed,
      inProgressStages: inProgress,
      upcomingStages: upcoming,
      completionPercent: percent,
      daysRunning,
    };
  }, [projectDetail]);

  // Dynamic Rule-Based Smart Assistance Recommendations
  const smartRecommendations: SmartAction[] = useMemo(() => {
    const list: SmartAction[] = [];
    if (!dashData) return list;

    // 1. Pending Approvals check (Basic)
    if ((dashData.metrics?.pendingApprovals ?? 0) > 0) {
      list.push({
        id: "pending-approvals",
        title: "Review Pending Approvals",
        description: `${dashData.metrics?.pendingApprovals} requests require immediate administrative review and decision.`,
        link: "/approvals",
        icon: Clock3,
        colorClass: "text-[#F59E0B]",
        bgClass: "bg-[#F59E0B]/10",
      });
    }

    // 2. Pending Labour Wages check (Basic)
    if ((dashData.labourWages?.pendingPaise ?? 0) > 0) {
      list.push({
        id: "pending-wages",
        title: "Clear Pending Labour Wages",
        description: `${formatCurrencyInr(dashData.labourWages?.pendingPaise ?? 0)} in unfinalized wages earned across project workers.`,
        link: "/attendance",
        icon: IndianRupee,
        colorClass: "text-[#DC2626]",
        bgClass: "bg-[#DC2626]/10",
      });
    }

    // 3. Labour Attendance Gap check (Basic)
    const attEligible = dashData.labourAttendance?.todayEligible ?? 0;
    const attPresent = dashData.labourAttendance?.todayPresent ?? 0;
    if (attEligible > 0 && attPresent < attEligible * 0.5) {
      list.push({
        id: "missing-attendance",
        title: "Check Missing Labour Attendance",
        description: `Only ${dashData.labourAttendance?.percentage ?? 0}% of active project labourers marked present today.`,
        link: "/attendance",
        icon: UserCheck,
        colorClass: "text-[#0052FF]",
        bgClass: "bg-[#0052FF]/10",
      });
    }

    // 4. Overdue Project / Staged Action (Basic)
    if ((dashData.metrics?.upcomingProjects ?? 0) > 0) {
      list.push({
        id: "upcoming-stages",
        title: "Review Upcoming Projects",
        description: `${dashData.metrics?.upcomingProjects} project milestones are awaiting review or onboarding.`,
        link: "/projects?status=PLANNING",
        icon: FolderKanban,
        colorClass: "text-[#F59E0B]",
        bgClass: "bg-[#F59E0B]/10",
      });
    }

    // 5. Standard Plan Financial Assistance
    if (dashData.standard?.pendingPayments) {
      if ((dashData.standard.pendingPayments.vendorPayablesPaise ?? 0) > 0) {
        list.push({
          id: "vendor-payables",
          title: "Upcoming Vendor Payments",
          description: `Outstanding vendor payables total ${formatCurrencyInr(dashData.standard.pendingPayments.vendorPayablesPaise)}.`,
          link: "/vendors",
          icon: Wallet,
          colorClass: "text-[#DC2626]",
          bgClass: "bg-[#DC2626]/10",
        });
      }

      if ((dashData.standard.pendingPayments.clientReceivablesPaise ?? 0) > 0) {
        list.push({
          id: "client-receivables",
          title: "Pending Client Payments",
          description: `Uncollected client milestone receivables total ${formatCurrencyInr(dashData.standard.pendingPayments.clientReceivablesPaise)}.`,
          link: "/reports",
          icon: TrendingUp,
          colorClass: "text-[#F59E0B]",
          bgClass: "bg-[#F59E0B]/10",
        });
      }
    }

    // High fund utilization warning (> 80%)
    if (dashData.standard?.projectFundUtilization) {
      const highUtil = dashData.standard.projectFundUtilization.find((p) => (p.utilizationPercentage ?? 0) >= 80);
      if (highUtil) {
        list.push({
          id: "high-fund-util",
          title: "High Fund Utilization",
          description: `${highUtil.projectName} has utilized ${highUtil.utilizationPercentage}% of allocated project funds.`,
          link: `/projects/${highUtil.projectId}`,
          icon: Percent,
          colorClass: "text-[#F59E0B]",
          bgClass: "bg-[#F59E0B]/10",
        });
      }
    }

    // 6. Business Plan Financial Assistance
    if (dashData.business) {
      if (dashData.business.employeePayroll && dashData.business.employeePayroll.status !== "PAID") {
        list.push({
          id: "payroll-reminder",
          title: "Monthly Payroll Finalization",
          description: `Monthly payroll status is ${(dashData.business.employeePayroll.status || "").replace("_", " ")} with ${formatCurrencyInr(dashData.business.employeePayroll.pendingPayrollPaise ?? 0)} pending.`,
          link: "/payroll/records",
          icon: CircleCheck,
          colorClass: "text-[#0052FF]",
          bgClass: "bg-[#0052FF]/10",
        });
      }

      if (dashData.business.monthlyCashFlow && (dashData.business.monthlyCashFlow.netCashFlowPaise ?? 0) < 0) {
        list.push({
          id: "negative-cashflow",
          title: "Negative Monthly Cash Flow",
          description: `Net outflow exceeds inflow by ${formatCurrencyInr(Math.abs(dashData.business.monthlyCashFlow.netCashFlowPaise))} this month.`,
          link: "/reports",
          icon: TrendingDown,
          colorClass: "text-[#DC2626]",
          bgClass: "bg-[#DC2626]/10",
        });
      }
    }

    // Return at most top 3 dynamic recommendations
    return list.slice(0, 3);
  }, [dashData]);

  const firstName = user?.displayName?.split(" ")[0] || "Admin";

  return (
    <div className="space-y-6 pb-12">
      {/* Executive Welcome & Subscription Tier Indicator */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-[#0F172A]">
            Admin Overview
          </h1>
          <p className="mt-1 text-xs text-[#64748B]">
            Welcome back, <strong className="text-[#0F172A] font-semibold">{firstName}</strong> · Active Plan:{" "}
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#0052FF]/10 text-[#0052FF] border border-[#0052FF]/20 uppercase">
              {activePlanType}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            className="h-8.5 px-3 text-xs font-medium rounded-xl border-[#E2E8F0] bg-white text-[#0F172A] hover:bg-[#F8FAFC]"
            onClick={refreshDashboard}
            disabled={loading}
          >
            <RotateCw size={13} className={cn("mr-1.5", loading && "animate-spin")} /> Refresh
          </Button>
        </div>
      </div>

      {error && <ErrorNotice message={error} />}

      {/* =========================================================================
          SECTION A: OVERALL PROJECT SUMMARY (Top Row: 4 Compact Cards)
          ========================================================================= */}
      <section className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {/* 1. Total Projects */}
        <Link
          to="/projects"
          className="group relative flex flex-col justify-between rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-sm"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[#64748B]">Total Projects</span>
            <div className="grid h-8 w-8 place-items-center rounded-xl bg-[#E0EFFF] text-[#0052FF]">
              <FolderKanban size={16} />
            </div>
          </div>
          <p className="mt-3 text-2xl sm:text-[26px] font-semibold tracking-tight text-[#0F172A]">
            {loading && !dashData ? <DashboardSkeleton label="Loading dashboard metric" /> : dashData?.metrics?.totalProjects ?? 0}
          </p>
        </Link>

        {/* 2. Completed Projects */}
        <Link
          to="/projects?status=COMPLETED"
          className="group relative flex flex-col justify-between rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-300 hover:shadow-sm"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[#64748B]">Completed Projects</span>
            <div className="grid h-8 w-8 place-items-center rounded-xl bg-emerald-50 text-[#16A34A]">
              <CircleCheck size={16} />
            </div>
          </div>
          <p className="mt-3 text-2xl sm:text-[26px] font-semibold tracking-tight text-[#16A34A]">
            {loading && !dashData ? <DashboardSkeleton label="Loading dashboard metric" /> : dashData?.metrics?.completedProjects ?? 0}
          </p>
        </Link>

        {/* 3. Incomplete Projects */}
        <Link
          to="/projects?status=IN_PROGRESS"
          className="group relative flex flex-col justify-between rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-blue-300 hover:shadow-sm"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[#64748B]">Incomplete Projects</span>
            <div className="grid h-8 w-8 place-items-center rounded-xl bg-[#E0EFFF] text-[#0052FF]">
              <Clock size={16} />
            </div>
          </div>
          <p className="mt-3 text-2xl sm:text-[26px] font-semibold tracking-tight text-[#0052FF]">
            {loading && !dashData ? <DashboardSkeleton label="Loading dashboard metric" /> : dashData?.metrics?.incompleteProjects ?? 0}
          </p>
        </Link>

        {/* 4. Upcoming Projects */}
        <Link
          to="/projects?status=PLANNING"
          className="group relative flex flex-col justify-between rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-amber-300 hover:shadow-sm"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[#64748B]">Upcoming Projects</span>
            <div className="grid h-8 w-8 place-items-center rounded-xl bg-amber-50 text-[#F59E0B]">
              <Calendar size={16} />
            </div>
          </div>
          <p className="mt-3 text-2xl sm:text-[26px] font-semibold tracking-tight text-[#F59E0B]">
            {loading && !dashData ? <DashboardSkeleton label="Loading dashboard metric" /> : dashData?.metrics?.upcomingProjects ?? 0}
          </p>
        </Link>
      </section>

      {/* =========================================================================
          SECTION B: SECOND ROW: PROJECT STATUS (65%) + PROJECT OVERVIEW DONUT (35%)
          ========================================================================= */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Project Status — approx 65% width */}
        <Card className="lg:col-span-8 rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">Project Status</h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Select project to track overall milestone progress and operational execution
                </p>
              </div>

              {/* Project selection dropdown */}
              <div className="flex items-center gap-2">
                <label htmlFor="project-status-selector" className="sr-only">
                  Select Project
                </label>
                <select
                  id="project-status-selector"
                  value={selectedProjectId}
                  disabled={loadingProjects || projectsList.length === 0}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  className="h-9 min-w-[200px] rounded-xl border border-slate-200 bg-white px-3 text-[13px] font-normal text-[#0F172A] shadow-2xs focus:border-[#0052FF] focus:outline-none"
                >
                  {projectsList.length === 0 && <option value="">{loadingProjects ? "Loading projects…" : "No projects available"}</option>}
                  {projectsList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Project Progress Content */}
            {projectsError ? (
              <div className="space-y-2 py-6">
                <ErrorNotice message={projectsError} />
                <Button type="button" variant="secondary" onClick={() => void loadProjects()}>Retry</Button>
              </div>
            ) : loadingProjects || loadingProjectDetail ? (
              <div aria-busy="true" className="space-y-3 py-8">
                <DashboardSkeleton label="Loading project progress" className="w-36" />
                <div aria-hidden="true" className="h-3 w-4/5 animate-pulse rounded bg-slate-100" />
              </div>
            ) : !projectDetail ? (
              <div className="py-10 flex flex-col items-center justify-center text-center px-4">
                <svg
                  className="w-32 h-24 text-[#0052FF]/30 mb-3"
                  viewBox="0 0 160 110"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <line x1="10" y1="105" x2="150" y2="105" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" />
                  <rect x="30" y="40" width="40" height="65" rx="2" stroke="currentColor" strokeWidth="2" />
                  <line x1="30" y1="56" x2="70" y2="56" stroke="currentColor" strokeWidth="1.5" />
                  <line x1="30" y1="72" x2="70" y2="72" stroke="currentColor" strokeWidth="1.5" />
                  <line x1="30" y1="88" x2="70" y2="88" stroke="currentColor" strokeWidth="1.5" />
                  <line x1="50" y1="40" x2="50" y2="105" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M100 105V20L135 45M100 20H145M100 20H80M135 45V65" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  <rect x="131" y="65" width="8" height="8" rx="1" fill="#0052FF" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M42 28C42 23 58 23 58 28H42Z" fill="#F59E0B" fillOpacity="0.6" stroke="#F59E0B" strokeWidth="1.5" />
                  <line x1="38" y1="28" x2="62" y2="28" stroke="#F59E0B" strokeWidth="2" strokeLinecap="round" />
                </svg>
                <p className="text-sm font-semibold text-[#0F172A]">No project selected or in progress</p>
                <p className="text-xs text-[#64748B] mt-1 max-w-sm">
                  Select an active construction project from the dropdown above to view real-time stage progress and operational execution.
                </p>
              </div>
            ) : (
              <div className="mt-5 space-y-5">
                {/* Completion metrics header */}
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <span className="text-xs text-[#64748B] font-medium uppercase tracking-wider">
                      Overall Completion
                    </span>
                    <p className="mt-0.5 text-2xl sm:text-[28px] font-semibold text-[#0F172A]">
                      {projectStats.completionPercent}%
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-right">
                    <div className="rounded-xl bg-[#F5F5F5] border border-slate-200 px-3 py-1.5 text-xs text-[#0F172A] font-medium">
                      Days Running: <strong className="text-[#0052FF] font-semibold">{projectStats.daysRunning}</strong> Days
                    </div>
                  </div>
                </div>

                {/* Segmented Horizontal Progress Bar */}
                <div className="h-3 w-full rounded-full bg-slate-100 overflow-hidden flex">
                  {projectStats.totalStages > 0 ? (
                    <>
                      <div
                        style={{
                          width: `${(projectStats.completedStages / projectStats.totalStages) * 100}%`,
                        }}
                        className="h-full bg-[#16A34A] transition-all duration-300"
                        title={`Completed Stages: ${projectStats.completedStages}`}
                      />
                      <div
                        style={{
                          width: `${(projectStats.inProgressStages / projectStats.totalStages) * 100}%`,
                        }}
                        className="h-full bg-[#0052FF] transition-all duration-300"
                        title={`In-progress Stages: ${projectStats.inProgressStages}`}
                      />
                      <div
                        style={{
                          width: `${(projectStats.upcomingStages / projectStats.totalStages) * 100}%`,
                        }}
                        className="h-full bg-slate-200 transition-all duration-300"
                        title={`Upcoming Stages: ${projectStats.upcomingStages}`}
                      />
                    </>
                  ) : (
                    <div className="h-full w-full bg-slate-200" />
                  )}
                </div>

                {/* Stage Counts Breakdown */}
                <div className="grid grid-cols-2 gap-3 pt-2 sm:grid-cols-4 text-xs">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <span className="text-[#64748B] font-medium">Total Stages</span>
                    <p className="mt-1 text-lg font-bold text-[#0F172A]">{projectStats.totalStages}</p>
                  </div>

                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3">
                    <span className="text-[#16A34A] font-semibold flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[#16A34A]" /> Completed
                    </span>
                    <p className="mt-1 text-lg font-bold text-[#16A34A]">
                      {projectStats.completedStages}
                    </p>
                  </div>

                  <div className="rounded-xl border border-blue-200 bg-[#E0EFFF]/40 p-3">
                    <span className="text-[#0052FF] font-semibold flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[#0052FF]" /> In Progress
                    </span>
                    <p className="mt-1 text-lg font-bold text-[#0052FF]">
                      {projectStats.inProgressStages}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <span className="text-[#64748B] font-semibold flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-slate-400" /> Upcoming
                    </span>
                    <p className="mt-1 text-lg font-bold text-[#64748B]">
                      {projectStats.upcomingStages}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </Card>

        {/* Project Overview — approx 35% width */}
        <div className="lg:col-span-4 flex flex-col">
          <ProjectOverviewDonutCard metrics={dashData?.metrics} loading={loading} />
        </div>
      </section>

      {/* =========================================================================
          SECTION C & D & E: LABOUR SUITE (Attendance, Project-wise, Wages)
          ========================================================================= */}
      <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {/* C. Labour Attendance Card */}
        <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
              <h3 className="text-[13px] sm:text-sm font-medium text-[#0F172A]">Labour Attendance</h3>
              <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#0052FF]/10 text-[#0052FF]">
                <HardHat size={15} />
              </div>
            </div>

            <div className="mt-4">
              <span className="text-xs text-[#64748B] font-medium">Today's Attendance</span>
              <div className="mt-1 flex items-baseline gap-2">
                <p className="text-2xl font-semibold text-[#0F172A]">
                  {loading ? "..." : `${dashData?.labourAttendance?.todayPresent ?? 0} / ${dashData?.labourAttendance?.todayEligible ?? 0}`}
                </p>
                <span className="text-xs sm:text-[13px] font-medium text-[#16A34A]">
                  {loading ? "" : `${dashData?.labourAttendance?.percentage ?? 0}% Present`}
                </span>
              </div>

              {/* Progress bar */}
              <div className="mt-3 h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                <div
                  style={{ width: `${dashData?.labourAttendance?.percentage ?? 0}%` }}
                  className="h-full bg-[#16A34A] rounded-full transition-all duration-300"
                />
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
            <Link
              to="/attendance"
              className="text-xs font-medium text-[#0052FF] hover:underline inline-flex items-center gap-1"
            >
              View labour records <ArrowRight size={13} />
            </Link>
          </div>
        </Card>

        {/* D. Project-wise Workers Card */}
        <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
              <h3 className="text-[13px] sm:text-sm font-medium text-[#0F172A]">Project-wise Workers</h3>
              <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#16A34A]/10 text-[#16A34A]">
                <Users size={15} />
              </div>
            </div>

            <div className="mt-4 space-y-2.5">
              {loading ? (
                <p className="text-xs text-[#64748B]">Loading workers data...</p>
              ) : !(dashData?.projectWorkers?.length) ? (
                <p className="text-xs text-[#64748B]">No workers recorded today yet.</p>
              ) : (
                dashData.projectWorkers.slice(0, 4).map((item) => (
                  <div
                    key={item.projectId}
                    className="flex items-center justify-between text-xs py-1 border-b border-slate-100 last:border-none"
                  >
                    <span className="font-normal text-[#0F172A] truncate pr-2">
                      {item.projectName}
                    </span>
                    <span className="rounded-md bg-[#F8FAFC] px-2 py-0.5 font-medium text-[#0052FF]">
                      {item.workersCount}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
            <Link
              to="/attendance"
              className="text-xs font-medium text-[#0052FF] hover:underline inline-flex items-center gap-1"
            >
              All active projects <ArrowRight size={13} />
            </Link>
          </div>
        </Card>

        {/* E. Labour Wages Card */}
        <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
              <h3 className="text-[13px] sm:text-sm font-medium text-[#0F172A]">Labour Wages</h3>
              <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#101C32]/8 text-[#101C32]">
                <IndianRupee size={15} />
              </div>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <span className="text-xs text-[#64748B] font-medium">Paid this Month</span>
                <p className="text-xl font-semibold text-[#16A34A]">
                  {loading ? "..." : formatCurrencyInr(dashData?.labourWages?.paidMonthPaise ?? 0)}
                </p>
              </div>

              <div className="border-t border-slate-100 pt-2">
                <span className="text-xs text-[#64748B] font-medium">Pending Labour Wages</span>
                <p className="text-xl font-semibold text-[#DC2626]">
                  {loading ? "..." : formatCurrencyInr(dashData?.labourWages?.pendingPaise ?? 0)}
                </p>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
            <Link
              to="/attendance"
              className="text-xs font-medium text-[#0052FF] hover:underline inline-flex items-center gap-1"
            >
              Wage settlements <ArrowRight size={13} />
            </Link>
          </div>
        </Card>
      </section>

      {/* =========================================================================
          SECTION F & G: APPROVALS & EXPENSES
          ========================================================================= */}
      <section className="grid gap-4 md:grid-cols-2">
        {/* F. Pending Approvals Card */}
        <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
              <h3 className="text-[13px] sm:text-sm font-medium text-[#0F172A]">Pending Approvals</h3>
              <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#F59E0B]/10 text-[#F59E0B]">
                <Clock3 size={15} />
              </div>
            </div>

            <div className="mt-4">
              <span className="text-xs text-[#64748B] font-medium">Awaiting Administrator Review</span>
              <p className="mt-1 text-2xl sm:text-[26px] font-semibold text-[#0F172A]">
                {loading && !dashData ? <DashboardSkeleton label="Loading dashboard metric" /> : dashData?.metrics?.pendingApprovals ?? 0}
              </p>
              <p className="mt-1 text-xs text-[#64748B]">
                Includes stage completions, project activations, and milestone verifications.
              </p>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
            <Link
              to="/approvals"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0052FF] hover:text-[#4338CA] transition-colors"
            >
              Go to Approvals Page <ArrowRight size={13} />
            </Link>
          </div>
        </Card>

        {/* G. Project Expenses Card */}
        <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
              <h3 className="text-[13px] sm:text-sm font-medium text-[#0F172A]">Project Expenses (Current Month)</h3>
              <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#0052FF]/10 text-[#0052FF]">
                <IndianRupee size={15} />
              </div>
            </div>

            <div className="mt-4">
              <span className="text-xs text-[#64748B] font-medium">Total Expenses This Month</span>
              <p className="mt-0.5 text-2xl font-semibold text-[#0F172A]">
                {loading ? "..." : formatCurrencyInr(dashData?.projectExpenses?.totalExpensesPaise ?? 0)}
              </p>

              {/* Categorical breakdown */}
              <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-2 text-center">
                  <span className="text-[#64748B] block text-[11px]">Material</span>
                  <strong className="text-[#0F172A] font-medium block mt-0.5 truncate">
                    {loading ? "..." : formatCurrencyInr(dashData?.projectExpenses?.materialExpensesPaise ?? 0)}
                  </strong>
                </div>

                <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-2 text-center">
                  <span className="text-[#64748B] block text-[11px]">Labour</span>
                  <strong className="text-[#0F172A] font-medium block mt-0.5 truncate">
                    {loading ? "..." : formatCurrencyInr(dashData?.projectExpenses?.labourExpensesPaise ?? 0)}
                  </strong>
                </div>

                <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-2 text-center">
                  <span className="text-[#64748B] block text-[11px]">Other</span>
                  <strong className="text-[#0F172A] font-medium block mt-0.5 truncate">
                    {loading ? "..." : formatCurrencyInr(dashData?.projectExpenses?.otherExpensesPaise ?? 0)}
                  </strong>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
            <Link
              to="/expenses"
              className="text-xs font-semibold text-[#0052FF] hover:underline inline-flex items-center gap-1"
            >
              Detailed expense records <ArrowRight size={13} />
            </Link>
          </div>
        </Card>
      </section>

      {/* =========================================================================
          STANDARD PLAN CARDS (Conditional on Feature/Plan)
          ========================================================================= */}
      {dashData?.expenseOverview && <ProjectExpenseOverview rows={dashData.expenseOverview} />}
      {dashData?.standard && (
        <section className="space-y-4">
          <div className="flex items-center gap-2 border-b border-[#E2E8F0] pb-2">
            <span className="rounded-md bg-[#0052FF]/10 px-2 py-0.5 text-[11px] font-bold text-[#0052FF]">
              STANDARD PLAN FEATURES
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {/* 4.A Company Wallet Balance */}
            {user?.role === "OWNER" && dashData.expenseOverview === undefined && <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                  <h3 className="text-[13px] sm:text-sm font-medium text-[#0F172A]">Company Wallet Balance</h3>
                  <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#16A34A]/10 text-[#16A34A]">
                    <Wallet size={15} />
                  </div>
                </div>

                <div className="mt-4">
                  <span className="text-xs text-[#64748B] font-medium">Available Unallocated Funds</span>
                  <p className="mt-1 text-2xl font-semibold text-[#0F172A]">
                    {formatCurrencyInr(dashData.standard?.companyWalletBalancePaise ?? 0)}
                  </p>
                  <p className="mt-1 text-xs text-[#64748B]">
                    Authoritative unallocated company funds across projects.
                  </p>
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
                <Link
                  to="/financial-reports"
                  className="text-xs font-medium text-[#0052FF] hover:underline inline-flex items-center gap-1"
                >
                  View treasury passbook <ArrowRight size={13} />
                </Link>
              </div>
            </Card>}

            {/* 4.C Employee Attendance */}
            <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                  <h3 className="text-[13px] sm:text-sm font-medium text-[#0F172A]">Employee Attendance</h3>
                  <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#0052FF]/10 text-[#0052FF]">
                    <UserCheck size={15} />
                  </div>
                </div>

                <div className="mt-4">
                  <span className="text-xs text-[#64748B] font-medium">Employees Present Today</span>
                  <div className="mt-1 flex items-baseline gap-2">
                    <p className="text-2xl font-semibold text-[#0F172A]">
                      {dashData.standard?.employeeAttendance?.presentCount ?? 0} / {dashData.standard?.employeeAttendance?.eligibleCount ?? 0}
                    </p>
                    <span className="text-xs sm:text-[13px] font-medium text-[#16A34A]">
                      {dashData.standard?.employeeAttendance?.percentage ?? 0}% Present
                    </span>
                  </div>

                  <div className="mt-3 h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div
                      style={{ width: `${dashData.standard?.employeeAttendance?.percentage ?? 0}%` }}
                      className="h-full bg-[#0052FF] rounded-full transition-all duration-300"
                    />
                  </div>
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
                <Link
                  to="/employee-attendance"
                  className="text-xs font-medium text-[#0052FF] hover:underline inline-flex items-center gap-1"
                >
                  Manage staff shifts <ArrowRight size={13} />
                </Link>
              </div>
            </Card>

            {/* 4.D Pending Payments */}
            <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                  <h3 className="text-[13px] sm:text-sm font-medium text-[#0F172A]">Pending Payments</h3>
                  <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#F59E0B]/10 text-[#F59E0B]">
                    <Clock3 size={15} />
                  </div>
                </div>

                <div className="mt-4 space-y-3">
                  <div>
                    <span className="text-xs text-[#64748B] font-medium">Client Receivables</span>
                    <p className="text-lg font-semibold text-[#0052FF]">
                      {formatCurrencyInr(dashData.standard?.pendingPayments?.clientReceivablesPaise ?? 0)}
                    </p>
                  </div>
                  <div className="border-t border-slate-100 pt-2">
                    <span className="text-xs text-[#64748B] font-medium">Vendor Payables</span>
                    <p className="text-lg font-semibold text-[#DC2626]">
                      {formatCurrencyInr(dashData.standard?.pendingPayments?.vendorPayablesPaise ?? 0)}
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
                <Link
                  to="/vendors"
                  className="text-xs font-semibold text-[#0052FF] hover:underline inline-flex items-center gap-1"
                >
                  Vendor bills & claims <ArrowRight size={13} />
                </Link>
              </div>
            </Card>
          </div>

          {/* 4.B Project Fund Allocation and Utilization */}
          {Array.isArray(dashData.standard?.projectFundUtilization) && dashData.standard.projectFundUtilization.length > 0 && (
            <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs">
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
                <h3 className="text-sm font-bold text-[#0F172A]">
                  Project Fund Allocation and Utilization
                </h3>
                <span className="text-xs text-[#64748B]">Project-wise funds</span>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {dashData.standard.projectFundUtilization.map((proj) => (
                  <div
                    key={proj.projectId}
                    className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-xs text-[#0F172A] truncate">
                        {proj.projectName}
                      </span>
                      <span className="text-xs font-extrabold text-[#0052FF]">
                        {proj.utilizationPercentage}% Utilized
                      </span>
                    </div>

                    <p className="text-xs text-[#64748B]">
                      <strong className="text-[#0F172A]">{formatCurrencyInr(proj.utilizedPaise)}</strong> / {formatCurrencyInr(proj.allocatedPaise)}
                    </p>

                    <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden">
                      <div
                        style={{ width: `${proj.utilizationPercentage}%` }}
                        className="h-full bg-[#0052FF] rounded-full transition-all duration-300"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </section>
      )}

      {/* =========================================================================
          BUSINESS PLAN CARDS (Conditional on Feature/Plan)
          ========================================================================= */}
      {dashData?.business && (
        <section className="space-y-4">
          <div className="flex items-center gap-2 border-b border-[#E2E8F0] pb-2">
            <span className="rounded-md bg-[#16A34A]/10 px-2 py-0.5 text-[11px] font-bold text-[#16A34A]">
              BUSINESS PLAN ENTERPRISE FEATURES
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {/* 5.A Employee Payroll */}
            {dashData.business?.employeePayroll && (
              <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                    <h3 className="text-sm font-bold text-[#0F172A]">Employee Payroll</h3>
                    <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#0052FF]/10 text-[#0052FF]">
                      <CircleCheck size={15} />
                    </div>
                  </div>

                  <div className="mt-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[#64748B] font-medium">Monthly Salary Amount</span>
                      <strong className="text-lg font-extrabold text-[#0F172A]">
                        {formatCurrencyInr(dashData.business.employeePayroll.monthSalaryAmountPaise ?? 0)}
                      </strong>
                    </div>

                    <div className="flex items-center justify-between border-t border-slate-100 pt-2">
                      <span className="text-xs text-[#64748B] font-medium">Pending Payroll</span>
                      <strong className="text-lg font-extrabold text-[#DC2626]">
                        {formatCurrencyInr(dashData.business.employeePayroll.pendingPayrollPaise ?? 0)}
                      </strong>
                    </div>

                    <div className="flex items-center justify-between border-t border-slate-100 pt-2">
                      <span className="text-xs text-[#64748B] font-medium">Payroll Status</span>
                      <span className="rounded-md bg-[#0052FF]/10 border border-[#0052FF]/20 px-2 py-0.5 text-xs font-bold text-[#0052FF]">
                        {(dashData.business.employeePayroll.status || "").replace("_", " ")}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
                  <Link
                    to="/payroll/records"
                    className="text-xs font-semibold text-[#0052FF] hover:underline inline-flex items-center gap-1"
                  >
                    Open payroll runs <ArrowRight size={13} />
                  </Link>
                </div>
              </Card>
            )}

            {/* 5.C Monthly Cash Flow */}
            {dashData.business?.monthlyCashFlow && (
              <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                    <h3 className="text-sm font-bold text-[#0F172A]">Monthly Cash Flow</h3>
                    <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#16A34A]/10 text-[#16A34A]">
                      <TrendingUp size={15} />
                    </div>
                  </div>

                  <div className="mt-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[#64748B] font-medium">Money Received</span>
                      <strong className="text-lg font-extrabold text-[#16A34A]">
                        {formatCurrencyInr(dashData.business.monthlyCashFlow.moneyReceivedPaise ?? 0)}
                      </strong>
                    </div>

                    <div className="flex items-center justify-between border-t border-slate-100 pt-2">
                      <span className="text-xs text-[#64748B] font-medium">Money Spent</span>
                      <strong className="text-lg font-extrabold text-[#DC2626]">
                        {formatCurrencyInr(dashData.business.monthlyCashFlow.moneySpentPaise ?? 0)}
                      </strong>
                    </div>

                    <div className="flex items-center justify-between border-t border-slate-100 pt-2">
                      <span className="text-xs text-[#64748B] font-medium">Net Cash Flow</span>
                      <strong
                        className={cn(
                          "text-lg font-extrabold",
                          (dashData.business.monthlyCashFlow.netCashFlowPaise ?? 0) >= 0
                            ? "text-[#16A34A]"
                            : "text-[#DC2626]"
                        )}
                      >
                        {formatCurrencyInr(dashData.business.monthlyCashFlow.netCashFlowPaise ?? 0)}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-[#E2E8F0]">
                  <Link
                    to="/reports"
                    className="text-xs font-semibold text-[#0052FF] hover:underline inline-flex items-center gap-1"
                  >
                    View cash flow ledger <ArrowRight size={13} />
                  </Link>
                </div>
              </Card>
            )}
          </div>
        </section>
      )}

      {/* =========================================================================
          SECTION H: SMART ASSISTANCE
          ========================================================================= */}
      <Card className="rounded-[20px] border border-slate-200/80 bg-white p-5 shadow-xs">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
          <div className="flex items-center gap-2">
            <div className="grid h-7 w-7 place-items-center rounded-lg bg-[#0052FF]/10 text-[#0052FF]">
              <Sparkles size={15} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#0F172A]">Smart Assistance</h3>
              <p className="text-[11px] text-[#64748B]">
                Automated rule-based actions recommended for today's operational workflow
              </p>
            </div>
          </div>
        </div>

        <div className="mt-4 divide-y divide-[#E2E8F0]">
          {smartRecommendations.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#64748B]">
              No urgent actions required right now. All project metrics and records are on track.
            </div>
          ) : (
            smartRecommendations.map((action) => {
              const ActionIcon = action.icon;
              return (
                <div
                  key={action.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3.5 first:pt-0 last:pb-0 hover:bg-[#F8FAFC] transition-colors rounded-lg px-2"
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={cn(
                        "mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg",
                        action.bgClass,
                        action.colorClass
                      )}
                    >
                      <ActionIcon size={16} />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-[#0F172A]">{action.title}</h4>
                      <p className="text-[11px] text-[#64748B] mt-0.5">{action.description}</p>
                    </div>
                  </div>

                  <Link
                    to={action.link}
                    className="self-end sm:self-auto shrink-0 inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-bold text-[#0052FF] hover:bg-[#0052FF]/10 transition-colors shadow-2xs"
                  >
                    Action <ArrowUpRight size={13} />
                  </Link>
                </div>
              );
            })
          )}
        </div>
      </Card>
    </div>
  );
}
