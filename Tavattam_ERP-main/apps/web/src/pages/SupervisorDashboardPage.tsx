import {
  ArrowRight,
  ClipboardCheck,
  Compass,
  FileText,
  ReceiptIndianRupee,
  WalletCards,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Card, ErrorNotice } from "../components/ui";
import { api } from "../lib/api";
import { formatCurrencyInr } from "@tavattam/shared";
import { formatDate } from "../lib/dates";
import { TodayAttendanceCard } from "../components/TodayAttendanceCard";
import { DashboardNotificationsCard } from "../components/DashboardNotificationsCard";
import { ErrorBoundary } from "../components/ErrorBoundary";

export function SupervisorDashboardPage() {
  const [d, setD] = useState<any>(null),
    [error, setError] = useState("");
  useEffect(() => {
    api("/site/dashboard")
      .then(setD)
      .catch((e) => setError(e.message));
  }, []);
  if (error) return <ErrorNotice message={error} />;
  if (!d) return <p className="text-sm text-stone-500">Loading…</p>;
  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-2xl font-extrabold tracking-tight text-[#0F172A] sm:text-3xl">
          Site Operations
        </h1>
      </header>

      {/* Today's Attendance Card (Conditional for eligible employees) */}
      <ErrorBoundary fallbackTitle="Today's attendance card is temporarily unavailable">
        <TodayAttendanceCard />
      </ErrorBoundary>

      {/* Recent Notifications */}
      <DashboardNotificationsCard />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ["Assigned Projects", d.assignedProjects],
          ["Active Stages", d.activeStages],
          ["Awaiting Approval", d.awaitingApproval],
          ["Returned", d.returnedStages],
        ].map(([l, v]) => (
          <Card className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-xs transition-all hover:border-[#CBD5E1] hover:-translate-y-0.5" key={String(l)}>
            <p className="text-xs font-bold uppercase tracking-wider text-[#64748B]">{l}</p>
            <p className="mt-2 text-3xl font-extrabold tracking-tight text-[#0F172A]">
              {v}
            </p>
          </Card>
        ))}
      </div>
      <div>
        <h2 className="mb-3 text-sm font-bold text-[#0F172A]">
          Quick Actions
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Quick
            to="/project-stages"
            icon={ClipboardCheck}
            label="View Stages"
          />
          <Quick
            to="/site-expenses"
            icon={ReceiptIndianRupee}
            label="Record Expense"
          />
          <Quick
            to="/site-expenses?view=funds"
            icon={WalletCards}
            label="Request Funds"
          />
          <Quick
            to="/site-reports"
            icon={FileText}
            label="Submit Daily Report"
          />
          <Quick
            to="/live-location/me"
            icon={Compass}
            label="My Location Tracking"
          />
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="rounded-2xl border border-[#E2E8F0] bg-white shadow-xs">
          <div className="border-b border-[#E2E8F0] p-4">
            <h2 className="font-bold text-[#0F172A]">Available Site Funds</h2>
          </div>
          <div className="divide-y divide-[#E2E8F0]">
            {d.accounts?.length ? (
              d.accounts.map((a: any) => (
                <div
                  className="flex justify-between gap-4 p-4 hover:bg-[#F8FAFC] transition-colors"
                  key={a.projectId}
                >
                  <span className="text-sm font-semibold text-[#0F172A]">
                    {a.projectName}
                  </span>
                  <span className="text-sm font-semibold tabular-nums">
                    {formatCurrencyInr(a.availablePaise)}
                  </span>
                </div>
              ))
            ) : (
              <p className="p-4 text-sm text-stone-500">
                No project accounts available.
              </p>
            )}
          </div>
        </Card>
        <Card className="rounded-2xl border border-slate-200/80 bg-white shadow-xs">
          <div className="border-b border-stone-200 p-4">
            <h2 className="font-semibold">Pending Actions</h2>
          </div>
          <div className="grid grid-cols-2 gap-4 p-4">
            <div>
              <p className="text-xs text-stone-500">Reimbursements</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">
                {d.pendingReimbursements ?? 0}
              </p>
            </div>
            <div>
              <p className="text-xs text-stone-500">Incoming Transfers</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">
                {d.pendingTransfers ?? 0}
              </p>
            </div>
          </div>
        </Card>
        <Card className="rounded-2xl border border-slate-200/80 bg-white shadow-xs">
          <div className="border-b border-stone-200 p-4">
            <h2 className="font-semibold">Recent Expenses</h2>
          </div>
          {d.recentExpenses?.length ? (
            d.recentExpenses.map((e: any) => (
              <div
                className="flex justify-between gap-4 border-b border-stone-100 p-4 last:border-0"
                key={e.id}
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">
                    {e.description}
                  </p>
                  <p className="text-xs text-stone-500">
                    {e.projectName} · {formatDate(e.expenseDate)}
                  </p>
                </div>
                <span className="text-sm tabular-nums">
                  {formatCurrencyInr(e.amountPaise)}
                </span>
              </div>
            ))
          ) : (
            <p className="p-4 text-sm text-stone-500">No expenses recorded.</p>
          )}
        </Card>
        <Card className="rounded-2xl border border-slate-200/80 bg-white shadow-xs">
          <div className="border-b border-stone-200 p-4">
            <h2 className="font-semibold">Latest Site Reports</h2>
          </div>
          {d.latestReports?.length ? (
            d.latestReports.map((r: any) => (
              <div
                className="flex justify-between gap-4 border-b border-stone-100 p-4 last:border-0"
                key={r.id}
              >
                <div>
                  <p className="text-sm font-medium">{r.projectName}</p>
                  <p className="text-xs text-stone-500">
                    {formatDate(r.reportDate)}
                  </p>
                </div>
                <span className="text-xs capitalize text-stone-600">
                  {r.status?.toLowerCase() ?? ""}
                </span>
              </div>
            ))
          ) : (
            <p className="p-4 text-sm text-stone-500">No reports submitted.</p>
          )}
        </Card>
      </div>
    </section>
  );
}
function Quick({
  to,
  icon: Icon,
  label,
}: {
  to: string;
  icon: any;
  label: string;
}) {
  return (
    <Link
      to={to}
      className="flex min-h-14 items-center justify-between rounded-xl border border-[#E2E8F0] bg-white px-4 text-sm font-semibold text-[#0F172A] hover:border-[#0052FF] hover:shadow-sm hover:-translate-y-0.5 transition-all focus-visible:ring-2 focus-visible:ring-[#0052FF]"
    >
      <span className="flex items-center gap-3">
        <Icon size={18} className="text-[#0052FF]" />
        {label}
      </span>
      <ArrowRight size={16} className="text-[#8F9CAE]" />
    </Link>
  );
}
