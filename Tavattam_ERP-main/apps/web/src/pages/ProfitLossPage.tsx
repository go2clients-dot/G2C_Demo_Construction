import { useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  Lightbulb,
  Wallet,
} from "lucide-react";
import { formatCurrencyInr, getKolkataTodayIso } from "@tavattam/shared";
import { useSearchParams } from "react-router-dom";
import {
  PeriodFilter,
  type PeriodFilterValue,
} from "../components/PeriodFilter";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import { Card, Dropdown, ErrorNotice } from "../components/ui";
import { api } from "../lib/api";

type ProjectPerformance = {
  projectId: string;
  projectName: string;
  contractValuePaise: number;
  materialPurchasesPaise: number;
  labourWagesPaise: number;
  directExpensesPaise: number;
  allocatedCompanyExpensePaise: number;
  totalIncurredCostPaise: number;
  remainingMarginPaise: number;
  remainingMarginPercentage: number | null;
};
type ExpenseCategory = {
  category: string;
  incurredPaise: number;
  settledPaise: number;
  outstandingPaise: number;
};
type Report = {
  summary: {
    contractValuePaise: number;
    materialPurchasesPaise: number;
    labourWagesPaise: number;
    directExpensesPaise: number;
    allocatedCompanyExpensePaise: number;
    totalIncurredCostPaise: number;
    remainingMarginPaise: number;
    remainingMarginPercentage: number | null;
    outstandingClientCollectionsPaise: number;
  };
  cashFlow: {
    clientCollectionsPaise: number;
    ownFundsPaise: number | null;
    ownFundsAttribution: "COMPANY" | "UNAVAILABLE";
    totalFundingPaise: number | null;
    spendingPaise: number;
    remainingFundsPaise: number;
    outstandingClientCollectionsPaise: number;
    unpaidExpensesPaise: number;
  };
  expenseCategories: ExpenseCategory[];
  projects: { id: string; name: string }[];
  projectPerformance: ProjectPerformance[];
  businessAdvisor: string[];
};
const money = formatCurrencyInr;

function useReport(
  period: PeriodFilterValue,
  range: { startDate: string; endDate: string },
  projectId: string,
) {
  const [state, setState] = useState<{
    data?: Report;
    error?: string;
    loading: boolean;
  }>({ loading: true });
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ preset: period });
    if (period === "CUSTOM") {
      query.set("startDate", range.startDate);
      query.set("endDate", range.endDate);
    }
    if (projectId) query.set("projectId", projectId);
    setState((current) => ({ ...current, loading: true, error: undefined }));
    // This page renders several report panels that initially request the same
    // all-projects report. Signal-free GETs are coalesced by api.ts; the
    // active guard prevents a late shared response from updating an unmounted
    // panel.
    api<Report>(`/reports/profit-loss?${query}`)
      .then((data) => {
        if (active) setState({ data, loading: false });
      })
      .catch((reason) => {
        if (active)
          setState({
            loading: false,
            error:
              reason instanceof Error
                ? reason.message
                : "Could not load Profit & Loss.",
          });
      });
    return () => {
      active = false;
    };
  }, [period, range.startDate, range.endDate, projectId]);
  return state;
}

function Selector({
  value,
  options,
  onChange,
  label,
}: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <Dropdown
      ariaLabel={label}
      value={value}
      options={options}
      searchable
      onChange={onChange}
    />
  );
}

export function ProfitLossPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [period, setPeriod] = useState<PeriodFilterValue>("THIS_MONTH");
  const today = getKolkataTodayIso();
  const [range, setRange] = useState({ startDate: today, endDate: today });
  const [profitProject, setProfitProject] = useState(
    searchParams.get("projectId") ?? "",
  );
  const [cashProject, setCashProject] = useState("");
  const [commitmentProject, setCommitmentProject] = useState("");
  const [advisorIndex, setAdvisorIndex] = useState(0);
  const [advisorPaused, setAdvisorPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const profit = useReport(period, range, profitProject);
  const cash = useReport(period, range, cashProject);
  const commitments = useReport(period, range, commitmentProject);
  const advisor = useReport(period, range, "");
  const projects =
    profit.data?.projects ??
    cash.data?.projects ??
    commitments.data?.projects ??
    advisor.data?.projects ??
    [];
  const projectOptions = useMemo(
    () => [
      { value: "", label: "All Projects" },
      ...projects.map((project) => ({
        value: project.id,
        label: project.name,
      })),
    ],
    [projects],
  );
  const companyOptions = useMemo(
    () => [
      { value: "", label: "Overall Company" },
      ...projects.map((project) => ({
        value: project.id,
        label: project.name,
      })),
    ],
    [projects],
  );
  const p = profit.data?.summary;
  const c = cash.data?.cashFlow;
  const recommendations = advisor.data?.businessAdvisor ?? [];
  const costs = [
    {
      label: "Materials",
      value: p?.materialPurchasesPaise ?? 0,
      color: "#2563EB",
    },
    { label: "Labour", value: p?.labourWagesPaise ?? 0, color: "#F59E0B" },
    {
      label: "Direct expenses",
      value: p?.directExpensesPaise ?? 0,
      color: "#8B5CF6",
    },
    {
      label: "Company share",
      value: p?.allocatedCompanyExpensePaise ?? 0,
      color: "#94A3B8",
    },
  ];
  const commitmentsByCategory = commitments.data?.expenseCategories ?? [];
  const commitmentRows = [
    { label: "Unpaid salary", key: "salary", color: "#2563EB" },
    { label: "Labour wages", key: "labour", color: "#F59E0B" },
    { label: "Vendor payments", key: "purchase", color: "#8B5CF6" },
    { label: "Other expenses", key: "other", color: "#94A3B8" },
  ].map((item) => ({
    ...item,
    value:
      commitmentsByCategory.find((category) => category.category === item.key)
        ?.outstandingPaise ?? 0,
  }));
  const outstandingTotal = commitmentRows.reduce(
    (total, item) => total + item.value,
    0,
  );
  const categoryTotal = costs.reduce((total, item) => total + item.value, 0);
  const contractValue = p?.contractValuePaise ?? 0;
  const incurredTotal = p?.totalIncurredCostPaise ?? categoryTotal;
  const remainingContractValue = contractValue - incurredTotal;
  const utilizationPercent =
    contractValue > 0 ? (incurredTotal / contractValue) * 100 : null;
  const expenseBarWidth =
    contractValue > 0 ? Math.min(100, Math.max(0, utilizationPercent ?? 0)) : 0;
  const margin = Math.max(0, p?.remainingMarginPaise ?? 0);
  const marginPercent = Math.max(
    0,
    Math.min(100, p?.remainingMarginPercentage ?? 0),
  );
  const selectProfitProject = (value: string) => {
    setProfitProject(value);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set("projectId", value);
        else next.delete("projectId");
        return next;
      },
      { replace: true },
    );
  };
  const error =
    profit.error || cash.error || commitments.error || advisor.error;

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (advisorPaused || reducedMotion || recommendations.length < 2) return;
    const timer = window.setInterval(
      () => setAdvisorIndex((index) => (index + 1) % recommendations.length),
      6000,
    );
    return () => window.clearInterval(timer);
  }, [advisorPaused, reducedMotion, recommendations.length]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">
          Profit &amp; Loss
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <PeriodFilter
            id="profit-loss-period"
            value={period}
            onChange={setPeriod}
          />
          {period === "CUSTOM" && (
            <TaskDateRangeControls
              idPrefix="profit-loss-range"
              fromDate={range.startDate}
              toDate={range.endDate}
              maxDate={today}
              todayDate={today}
              displayFormat="numeric"
              onChangeRange={(startDate, endDate) =>
                setRange({ startDate, endDate })
              }
            />
          )}
        </div>
      </div>
      {error && <ErrorNotice message={error} />}
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <Card className="h-full min-w-0 border-[#E5EAF2] bg-white p-4 shadow-none">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FolderKanban size={17} className="text-blue-600" />
              <h2 className="text-base font-bold text-[#17243B]">
                Project Profitability
              </h2>
            </div>
            <Selector
              label="Profitability project"
              value={profitProject}
              options={projectOptions}
              onChange={selectProfitProject}
            />
          </div>
          <div className="grid items-center gap-5 md:grid-cols-[190px_1fr]">
            <div
              className="relative mx-auto h-28 w-52"
              aria-label={`${marginPercent.toFixed(1)} percent remaining margin`}
            >
              <svg
                viewBox="0 0 220 120"
                className="h-full w-full"
                role="img"
                aria-label="Remaining margin gauge"
              >
                <path
                  d="M 20 105 A 90 90 0 0 1 200 105"
                  fill="none"
                  stroke="#E8EDF4"
                  strokeWidth="18"
                  strokeLinecap="round"
                  pathLength="100"
                />
                <path
                  d="M 20 105 A 90 90 0 0 1 200 105"
                  fill="none"
                  stroke="#2563EB"
                  strokeWidth="18"
                  strokeLinecap="round"
                  pathLength="100"
                  strokeDasharray={`${marginPercent} 100`}
                />
              </svg>
              <div className="absolute inset-x-0 bottom-0 text-center">
                <strong className="block text-2xl font-extrabold tabular-nums text-[#17243B]">
                  {marginPercent.toFixed(1)}%
                </strong>
                <span className="text-[10px] text-[#69768B]">
                  {money(margin)} remaining
                </span>
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#69768B]">
                  Contract value
                </span>
                <span className="font-bold tabular-nums text-[#17243B]">
                  {money(p?.contractValuePaise ?? 0)}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#69768B]">
                  Total incurred cost
                </span>
                <span className="font-bold tabular-nums text-[#17243B]">
                  {money(p?.totalIncurredCostPaise ?? 0)}
                </span>
              </div>
              <div className="h-px bg-[#E7ECF3]" />
              {costs.map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between text-xs"
                >
                  <span className="flex items-center gap-2 text-[#69768B]">
                    <i
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: item.color }}
                    />
                    {item.label}
                  </span>
                  <span className="font-semibold tabular-nums text-[#17243B]">
                    {money(item.value)} ({contractValue > 0 ? `${((item.value / contractValue) * 100).toFixed(1)}%` : "—"})
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div className="mt-5 space-y-2" aria-label="Budget utilization">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-[#17243B]">
                Budget Utilization
              </h3>
              <span
                className={`text-xs font-bold tabular-nums ${utilizationPercent !== null && utilizationPercent > 100 ? "text-rose-700" : "text-[#17243B]"}`}
              >
                {utilizationPercent === null
                  ? "Unavailable"
                  : `${utilizationPercent.toFixed(1)}%`}
              </span>
            </div>
            <div
              className={`flex h-3 w-full overflow-hidden rounded-full bg-slate-100 ${utilizationPercent !== null && utilizationPercent > 100 ? "ring-1 ring-inset ring-rose-300" : ""}`}
              role="img"
              aria-label={
                utilizationPercent === null
                  ? "Budget utilization unavailable"
                  : `${utilizationPercent.toFixed(1)} percent of contract value incurred`
              }
            >
              <div
                className="flex h-full"
                style={{ width: `${expenseBarWidth}%` }}
              >
                {costs.map((item) => (
                  <span
                    key={item.label}
                    className="h-full"
                    style={{
                      backgroundColor: item.color,
                      width: `${categoryTotal ? (item.value / categoryTotal) * 100 : 0}%`,
                    }}
                  />
                ))}
              </div>
              <span
                className="h-full bg-slate-200"
                style={{
                  width: `${contractValue > 0 && remainingContractValue > 0 ? (remainingContractValue / contractValue) * 100 : 0}%`,
                }}
              />
            </div>
            {utilizationPercent !== null && utilizationPercent > 100 && (
              <p className="text-[10px] font-semibold text-rose-700">
                Over budget by {money(Math.abs(remainingContractValue))}
              </p>
            )}
            {false && <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
              {[
                ...costs,
                {
                  label: "Remaining contract value",
                  value: Math.max(0, remainingContractValue),
                  color: "#E2E8F0",
                },
              ].map((item) => {
                const percentage =
                  contractValue > 0
                    ? item.label === "Remaining contract value"
                      ? (remainingContractValue / contractValue) * 100
                      : (item.value / contractValue) * 100
                    : null;
                return (
                  <div key={item.label} className="min-w-0 text-[10px]">
                    <span className="flex items-center gap-1 truncate text-[#69768B]">
                      <i
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: item.color }}
                      />
                      {item.label}
                    </span>
                    <span className="mt-0.5 block truncate font-semibold tabular-nums text-[#17243B]">
                      {money(
                        item.label === "Remaining contract value"
                          ? remainingContractValue
                          : item.value,
                      )}{" "}
                      {percentage === null
                        ? "· —"
                        : `· ${percentage.toFixed(1)}%`}
                    </span>
                  </div>
                );
              })}
            </div>}
          </div>
        </Card>
        <Card className="h-full min-w-0 border-[#E5EAF2] bg-white p-4 shadow-none">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wallet size={17} className="text-blue-600" />
              <h2 className="text-base font-bold text-[#17243B]">Cash Flow</h2>
            </div>
            <Selector
              label="Cash flow project"
              value={cashProject}
              options={companyOptions}
              onChange={setCashProject}
            />
          </div>
          <div
            className="relative grid gap-3 md:grid-cols-2 md:pt-1"
            aria-label="Connected cash flow tree"
          >
            <div className="pointer-events-none absolute left-1/4 right-1/4 top-[4.25rem] hidden h-12 border-x border-t border-slate-300 md:block" />
            <div className="relative z-10 rounded-lg bg-blue-50 px-3 py-3 text-center text-blue-700">
              <span className="block text-xs font-semibold">Client funds</span>
              <strong className="mt-1 block text-base tabular-nums">
                {money(c?.clientCollectionsPaise ?? 0)}
              </strong>
            </div>
            <div
              className={`relative z-10 rounded-lg px-3 py-3 text-center ${c?.ownFundsAttribution === "UNAVAILABLE" ? "bg-slate-50 text-slate-500" : "bg-violet-50 text-violet-700"}`}
            >
              <span className="block text-xs font-semibold">Own funds</span>
              <strong className="mt-1 block text-base tabular-nums">
                {c?.ownFundsPaise == null
                  ? "Unavailable"
                  : money(c.ownFundsPaise)}
              </strong>
            </div>
            <div className="relative z-10 col-span-2 mx-auto w-2/3 rounded-lg bg-[#173F8F] px-3 py-3 text-center text-white">
              <span className="block text-xs font-semibold">Total funding</span>
              <strong className="mt-1 block text-lg tabular-nums">
                {c?.totalFundingPaise == null
                  ? "Unavailable"
                  : money(c.totalFundingPaise)}
              </strong>
            </div>
            <div className="relative z-10 rounded-lg bg-orange-50 px-3 py-3 text-center text-orange-700">
              <span className="block text-xs font-semibold">
                Actual spending
              </span>
              <strong className="mt-1 block text-base tabular-nums">
                {money(c?.spendingPaise ?? 0)}
              </strong>
            </div>
            <div className="relative z-10 rounded-lg bg-emerald-50 px-3 py-3 text-center text-emerald-700">
              <span className="block text-xs font-semibold">
                Remaining funds
              </span>
              <strong className="mt-1 block text-base tabular-nums">
                {money(c?.remainingFundsPaise ?? 0)}
              </strong>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div>
              <p className="text-[10px] font-semibold text-[#69768B]">
                Outstanding collections
              </p>
              <p className="mt-1 text-sm font-bold tabular-nums text-[#17243B]">
                {money(c?.outstandingClientCollectionsPaise ?? 0)}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-semibold text-[#69768B]">
                Unpaid expenses
              </p>
              <p className="mt-1 text-sm font-bold tabular-nums text-[#17243B]">
                {money(c?.unpaidExpensesPaise ?? 0)}
              </p>
            </div>
          </div>
        </Card>
        <Card className="h-full min-w-0 border-[#E5EAF2] bg-white p-4 shadow-none">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarClock size={17} className="text-blue-600" />
              <h2 className="text-base font-bold text-[#17243B]">
                Financial Commitments
              </h2>
            </div>
            <Selector
              label="Commitments project"
              value={commitmentProject}
              options={companyOptions}
              onChange={setCommitmentProject}
            />
          </div>
          <p className="text-2xl font-extrabold tabular-nums text-orange-600">
            {money(outstandingTotal)}
          </p>
          <p className="mt-1 text-xs text-[#69768B]">
            Total outstanding expenses
          </p>
          <div className="mt-4 space-y-3">
            {commitmentRows.map((item) => (
              <div
                key={item.key}
                className="flex items-center justify-between text-xs"
              >
                <span className="flex items-center gap-2 text-[#69768B]">
                  <i
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: item.color }}
                  />
                  {item.label}
                </span>
                <span className="font-bold tabular-nums text-[#17243B]">
                  {money(item.value)}
                </span>
              </div>
            ))}
          </div>
          <div className="mt-5 border-t border-[#E7ECF3] pt-3">
            <p className="text-[10px] font-semibold text-[#69768B]">
              Outstanding client collections
            </p>
            <p className="mt-1 text-lg font-bold tabular-nums text-emerald-700">
              {money(
                commitments.data?.summary.outstandingClientCollectionsPaise ??
                  0,
              )}
            </p>
          </div>
        </Card>
        <Card
          className="h-full min-w-0 border-[#E5EAF2] bg-white p-4 shadow-none"
          onMouseEnter={() => setAdvisorPaused(true)}
          onMouseLeave={() => setAdvisorPaused(false)}
          onFocus={() => setAdvisorPaused(true)}
          onBlur={() => setAdvisorPaused(false)}
        >
          <div className="flex h-full flex-col">
            <div className="flex items-center gap-2">
              <span className="grid h-9 w-9 place-items-center rounded-full bg-blue-50 text-blue-600">
                <Lightbulb size={17} />
              </span>
              <div>
                <h2 className="text-base font-bold text-[#17243B]">
                  Business Advisor
                </h2>
                <p className="text-[11px] text-[#69768B]">
                  Company-wide recommendations
                </p>
              </div>
            </div>
            <div className="flex flex-1 items-center gap-2 py-6">
              <button
                type="button"
                aria-label="Previous recommendation"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-slate-200 text-slate-500 disabled:opacity-40"
                onClick={() =>
                  setAdvisorIndex((index) => Math.max(0, index - 1))
                }
                disabled={advisorIndex === 0}
              >
                <ChevronLeft size={15} />
              </button>
              <p className="flex-1 text-center text-sm font-medium leading-6 text-[#334155]">
                {recommendations[advisorIndex] ??
                  "No recommendations are available for the selected period."}
              </p>
              <button
                type="button"
                aria-label="Next recommendation"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-slate-200 text-slate-500 disabled:opacity-40"
                onClick={() =>
                  setAdvisorIndex((index) =>
                    Math.min(
                      Math.max(0, recommendations.length - 1),
                      index + 1,
                    ),
                  )
                }
                disabled={advisorIndex >= recommendations.length - 1}
              >
                <ChevronRight size={15} />
              </button>
            </div>
            <div className="flex justify-center gap-1.5">
              {recommendations.map((_, index) => (
                <button
                  key={index}
                  type="button"
                  aria-label={`Recommendation ${index + 1}`}
                  onClick={() => setAdvisorIndex(index)}
                  className={`h-1.5 rounded-full transition-all ${index === advisorIndex ? "w-5 bg-blue-600" : "w-1.5 bg-slate-300"}`}
                />
              ))}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
