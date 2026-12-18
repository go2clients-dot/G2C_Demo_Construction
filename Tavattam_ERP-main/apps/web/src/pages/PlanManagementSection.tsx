import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Check, ChevronRight, Minus } from "lucide-react";
import { formatCurrencyInr, type PlanFeature, type PlanType } from "@tavattam/shared";
import { useAuth } from "../auth";
import { Button, Dialog, ErrorNotice, Input } from "../components/ui";
import { api } from "../lib/api";
import { cn } from "../lib/utils";

const planLabels: Record<PlanType, string> = {
  BASIC: "Plan 1 — Basic",
  STANDARD: "Plan 2 — Standard",
  BUSINESS: "Plan 3 — Business",
};

const featureLabels: Record<PlanFeature, string> = {
  projects: "Projects and Gallery",
  manage_stages: "Stage Management",
  update_task: "Task Updates",
  site_reviews: "Site Reviews and Stage Approvals",
  departments: "Departments",
  user_management: "Employees and Clients",
  employee_attendance: "Employee Attendance and Salary Settlement",
  employee_attendance_automation: "Shifts, Leave, Verification and Attendance Policies",
  my_attendance: "Employee Self-service Attendance",
  employee_tracking: "Employee GPS Tracking",
  payroll_management: "Full Payroll and Payslips",
  labour_management: "Labour, Manual Attendance, Wages, Payments and Advances",
  labour_attendance: "Standalone Labour Attendance Route",
  vendors: "Vendors",
  purchases: "Purchases",
  materials: "Materials Catalogue",
  payments: "Client Payments",
  expenses: "Direct Expense Recording",
  company_expenses: "Company Expenses Workspace",
  expense_types: "Expense Types",
  money_management: "Company Wallet, Transfers and Money Management",
  employee_money_management: "Employee Funds",
  financial_reports: "Financial Reports and Profit & Loss",
  reports: "Reports Center",
  tools: "BOQ and Construction Tools",
  configuration: "Business Configuration",
  dashboard: "Dashboard",
  notifications: "Notifications",
  settings: "Settings",
  profile: "Profile",
  admin_settings: "Advanced Administration Module",
};

const dependencyLabels: Record<string, [string, string]> = {
  companyFunds: ["Company funds available", "Use the existing financial workflows to reconcile nonzero balances before downgrading."],
  negativeBalances: ["Negative wallet balances", "Reconcile account liabilities before downgrading."],
  pendingTransfers: ["Pending fund transfers", "Review transfers awaiting receipt."],
  reservedFunds: ["Reserved wallet funds", "Reconcile the reservations with their transfers or approvals."],
  employeeFunds: ["Employee-held funds", "Reconcile balances in employee wallets."],
  walletObligations: ["Unsettled funding and reimbursement approvals", "Review approved fund requests and reimbursements awaiting payment."],
  openVendorBills: ["Outstanding vendor bills", "Confirm how unpaid and partially paid bills will be settled."],
  activeAttendance: ["Active attendance sessions", "Review employees still checked in."],
  activeOvertime: ["Active overtime sessions", "Review additional overtime sessions still in progress."],
  unfinishedSessions: ["Expired sessions without checkout", "Review missing checkout times before calculating earnings."],
  activeTracking: ["Active GPS tracking sessions", "Review sessions still authorized to collect location."],
  salaryDue: ["Outstanding recorded salary", "Review confirmed dated earnings and finalized payroll balances."],
  salaryReview: ["Business earnings awaiting calculation review", "Review unfrozen attendance, leave and overtime. These records are excluded from the confirmed salary amount."],
  labourDue: ["Outstanding labour wages", "Review open wage allocations and recoverable advances."],
  salaryReconciliation: ["Salary periods requiring reconciliation", "Review overlapping dates and legacy settlement allocations."],
  advanceReconciliation: ["Salary advance reconciliation", "Review historical deductions against employee advance balances."],
  labourReconciliation: ["Unallocated labour payments", "Reconcile legacy wage payments before settling the affected dates."],
};

type PlanChange = {
  id: string; phase: "DRAINING" | "COMPLETE" | "FAILED" | "CANCELLED";
  previousPlan: PlanType; requestedPlan: PlanType;
  effectiveAt: string | null; businessDate: string | null; failure: string | null;
};
type PlanCatalog = {
  configured: boolean;
  change: PlanChange | null;
  activePlan: PlanType | null;
  plans: { id: PlanType; features: PlanFeature[] }[];
  lastChange: { previousPlan: PlanType; requestedPlan: PlanType; effectiveAt: string; businessDate: string } | null;
  lastObserved: { plan: PlanType; observedAt: string; businessDate: string } | null;
  developmentAttendanceMode: string | null;
};
type Preview = {
  currentPlan: PlanType;
  requestedPlan: PlanType;
  direction: "upgrade" | "downgrade";
  gained: PlanFeature[];
  lost: PlanFeature[];
  dependencies: { code: string; count: number; amountPaise: number | null }[];
  businessDate: string;
  blockers: Preview["dependencies"];
  activationAllowed: boolean;
};

function attendanceMode(features: readonly PlanFeature[]) {
  if (features.includes("employee_attendance_automation")) return "Automated";
  return features.includes("employee_attendance") ? "Manual" : "Unavailable";
}

const planPath = "/admin/plan-management";
const observedTime = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});

export function PlanManagementSection() {
  const { refresh } = useAuth();
  const confirmationFormId = useId();
  const [catalog, setCatalog] = useState<PlanCatalog>();
  const [selected, setSelected] = useState<PlanType | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [change, setChange] = useState<PlanChange>();
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [running, setRunning] = useState(false);
  const [changeError, setChangeError] = useState("");
  const [notice, setNotice] = useState("");
  const requestId = useRef("");
  const changeId = change?.id;
  const phase = change?.phase;

  useEffect(() => {
    if (!running || !changeId || phase !== "DRAINING") return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api<PlanChange>(`${planPath}/${changeId}/advance`,{method:"POST",signal:controller.signal}).then(next => {
        if (controller.signal.aborted) return;
        setChange(next);
        if (next.phase === "COMPLETE") {
          setRunning(false);
          setPreview(undefined);
          setNotice(`${planLabels[next.requestedPlan]} is active from ${observedTime.format(new Date(next.effectiveAt!))} IST.`);
          setSelected(next.requestedPlan);
          void refresh();
          void api<PlanCatalog>(planPath).then(setCatalog).catch(() => {
            setError("Reload Settings to view the committed plan.");
          });
        } else if (next.phase === "FAILED" || next.phase === "CANCELLED") {
          setRunning(false);
        }
      }).catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setRunning(false);
          setChangeError(failure instanceof Error ? failure.message : "The change was interrupted. Check its status before retrying.");
        }
      });
    },350);
    return () => { controller.abort(); window.clearTimeout(timer); };
  },[running,changeId,phase,change,refresh]);

  async function confirmChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview?.activationAllowed || !reason.trim() || confirmation !== "CHANGE PLAN" || busy) return;
    setBusy(true);
    setChangeError("");
    setNotice("");
    requestId.current ||= crypto.randomUUID();
    try {
      const result = await api<PlanChange>(planPath + "/activate",{
        method:"POST",body:JSON.stringify({
          requestId:requestId.current,currentPlan:preview.currentPlan,requestedPlan:preview.requestedPlan,
          password,reason,confirmation,
        }),
      });
      setChange(result);
      setPreview(undefined);
      setRunning(result.phase === "DRAINING");
    } catch (failure) {
      setChangeError(failure instanceof Error ? failure.message : "Could not start the plan change.");
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  async function cancelChange() {
    if (!changeId || busy) return;
    setBusy(true);
    setRunning(false);
    setChangeError("");
    try {
      setChange(await api<PlanChange>(`${planPath}/${changeId}/cancel`,{method:"POST"}));
    } catch (failure) {
      setChangeError(failure instanceof Error ? failure.message : "Could not cancel the plan change.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    api<PlanCatalog>(planPath, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setCatalog(data);
      setSelected(data.activePlan);
      setChange(data.change ?? undefined);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not load the plan.");
    });
    return () => controller.abort();
  }, []);

  async function reviewPlan() {
    if (!catalog || !selected || selected === catalog.activePlan || busy) return;
    setBusy(true);
    setError("");
    setChangeError("");
    setReason("");
    setPassword("");
    setConfirmation("");
    requestId.current = "";
    try {
      setPreview(await api<Preview>(planPath + "/preview", {
        method: "POST", body: JSON.stringify({ currentPlan: catalog.activePlan, requestedPlan: selected }),
      }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not review the plan change.");
    } finally {
      setBusy(false);
    }
  }

  const listedFeatures = Object.keys(featureLabels) as PlanFeature[];
  const currentAttendance = attendanceMode(catalog?.plans.find(plan => plan.id === preview?.currentPlan)?.features ?? []);
  const requestedAttendance = attendanceMode(catalog?.plans.find(plan => plan.id === preview?.requestedPlan)?.features ?? []);
  return <section className="space-y-5">
    <h2 className="text-lg font-semibold text-slate-900">Plan Management</h2>
    {error && <ErrorNotice message={error} />}
    {notice && <p role="status" className="text-sm font-medium text-emerald-700">{notice}</p>}
    {change && change.phase !== "COMPLETE" && <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
      <p className="font-semibold">{planLabels[change.previousPlan]} → {planLabels[change.requestedPlan]}</p>
      <p className="text-xs text-slate-600">{change.failure ?? (
        change.phase === "DRAINING" ? "Rechecking dependencies before applying the plan change."
          : "Plan change cancelled."
      )}</p>
      {changeError && <ErrorNotice message={changeError} />}
      {change.phase === "DRAINING" && <div className="flex flex-wrap gap-2">
        {!running && <Button type="button" onClick={() => { setChangeError(""); setRunning(true); }} disabled={busy}>Resume</Button>}
        <Button type="button" variant="secondary" onClick={() => void cancelChange()} disabled={busy}>Cancel change</Button>
      </div>}
    </div>}
    {!catalog && !error && <p role="status" className="text-sm text-slate-600">Loading plans…</p>}
    {catalog && <>
      <div role="group" aria-label="Select a plan" className="grid gap-2 sm:grid-cols-3">
        {catalog.plans.map(({ id }) => <button key={id} type="button" aria-pressed={selected === id}
          onClick={() => setSelected(id)} disabled={busy}
          className={cn("rounded-xl border px-3 py-3 text-left text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#345CF4]",
            selected === id ? "border-[#345CF4] bg-[#F5F7FF] text-[#2347B8]" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50")}>
          <span>{planLabels[id]}</span>
          {catalog.activePlan === id && <span className="mt-1 block text-xs font-medium text-emerald-700">Active plan</span>}
        </button>)}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1 text-xs text-slate-600">
          {catalog.lastChange ? <p>Last change · {planLabels[catalog.lastChange.previousPlan]} → {planLabels[catalog.lastChange.requestedPlan]} · {observedTime.format(new Date(catalog.lastChange.effectiveAt))} IST</p>
            : catalog.lastObserved && <p>Plan recorded on {observedTime.format(new Date(catalog.lastObserved.observedAt))} IST</p>}
          {!catalog.activePlan && <p>No active plan is configured.</p>}
          {catalog.developmentAttendanceMode && <p>Development attendance override · {catalog.developmentAttendanceMode}</p>}
        </div>
        <Button type="button" variant="primary" onClick={() => void reviewPlan()}
          disabled={busy || phase === "DRAINING" || !catalog.activePlan || !selected || selected === catalog.activePlan} className="gap-1.5">
          {busy ? "Reviewing…" : "Review Plan Change"} <ChevronRight size={15} aria-hidden="true" />
        </Button>
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[30rem] text-left text-xs">
          <caption className="sr-only">Plan feature comparison</caption>
          <thead className="bg-slate-50 text-slate-700">
            <tr><th scope="col" className="px-3 py-2.5">Features</th>
              {catalog.plans.map(({ id }) => <th key={id} scope="col" className="px-3 py-2.5 text-center">{planLabels[id].split(" — ")[1]}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {listedFeatures.map(feature => <tr key={feature}>
              <th scope="row" className="px-3 py-2 font-medium text-slate-800">{featureLabels[feature]}</th>
              {catalog.plans.map(({ id, features }) => {
                const included = features.includes(feature);
                return <td key={id} className="px-3 py-2 text-center">
                  {included && feature === "employee_attendance"
                    ? attendanceMode(features)
                    : <><span className="sr-only">{included ? "Included" : "Unavailable"}</span>
                      {included ? <Check size={14} aria-hidden="true" className="mx-auto text-[#345CF4]" />
                        : <Minus size={14} aria-hidden="true" className="mx-auto text-slate-400" />}</>}
                </td>;
              })}
            </tr>)}
          </tbody>
        </table>
      </div>
    </>}
    <Dialog open={Boolean(preview)} title={preview?.direction === "downgrade" ? "Review Downgrade" : "Review Upgrade"}
      onClose={() => { if (!busy) setPreview(undefined); }} contentClassName="flex flex-col overflow-hidden p-0 sm:p-0">
      {preview && <div className="flex min-h-0 flex-1 flex-col text-sm">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5 sm:p-6">
        <dl className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3">
          <div><dt className="text-xs text-slate-600">Current plan</dt><dd className="font-semibold">{planLabels[preview.currentPlan]}</dd></div>
          <div><dt className="text-xs text-slate-600">Requested plan</dt><dd className="font-semibold">{planLabels[preview.requestedPlan]}</dd></div>
        </dl>
        {currentAttendance !== requestedAttendance && <p className="text-xs text-slate-700">
          Employee attendance · {currentAttendance} → {requestedAttendance}
        </p>}
        {([["Features added", preview.gained], ["Features removed", preview.lost]] as const).map(([label, features]) =>
          features.length > 0 && <div key={label}><h3 className="font-semibold">{label}</h3>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-slate-700">
              {features.map(feature => <li key={feature}>{featureLabels[feature]}</li>)}
            </ul></div>)}
        <div>
          <h3 className="font-semibold">Operational and financial dependencies</h3>
          {preview.dependencies.length ? <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {preview.dependencies.map(({ code, count, amountPaise }) => {
              const blocksChange = preview.blockers.some(item => item.code === code);
              const [label, detail] = dependencyLabels[code] ?? [code, "Review this item before a plan change."];
              return <li key={code} className="px-3 py-2">
                <div className="flex flex-wrap justify-between gap-1 text-xs font-semibold">
                  <span>{label} ({count}){blocksChange && <span className="ml-2 text-rose-700">Blocks change</span>}</span>{amountPaise !== null && <span>{formatCurrencyInr(amountPaise)}</span>}
                </div>
                <p className="mt-1 text-xs text-slate-600">{detail}</p>
              </li>;
            })}
          </ul> : <p className="mt-1 text-xs text-slate-600">No open dependencies were found in this preview.</p>}
        </div>
        <p role="status" className="rounded-lg bg-blue-50 p-3 text-xs text-slate-700">
          Business date {preview.businessDate} (IST). {preview.activationAllowed ? "Activation follows a fresh compatibility check."
            : preview.blockers.length ? "Resolve the blockers in the current plan before proceeding." : "Apply migration 0114 to activate plans."}
        </p>
        {changeError && <ErrorNotice message={changeError} />}
        {preview.activationAllowed ? <form id={confirmationFormId} className="space-y-3" onSubmit={confirmChange}>
          <label className="block space-y-1 text-xs font-medium">Reason
            <Input value={reason} onChange={event => setReason(event.target.value)} maxLength={500} required disabled={busy} />
          </label>
          <label className="block space-y-1 text-xs font-medium">Current Super Admin password
            <Input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)}
              maxLength={128} required disabled={busy} />
          </label>
          <label className="block space-y-1 text-xs font-medium">Type CHANGE PLAN to confirm
            <Input value={confirmation} onChange={event => setConfirmation(event.target.value)} required disabled={busy} />
          </label>
        </form> : null}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-100 bg-white px-5 py-3 sm:px-6">
          <Button type="button" variant="secondary" onClick={() => setPreview(undefined)} disabled={busy}>
            {preview.activationAllowed ? "Cancel" : "Done"}
          </Button>
          {preview.activationAllowed && <Button form={confirmationFormId} type="submit" variant="primary"
            disabled={busy || !password || !reason.trim() || confirmation !== "CHANGE PLAN"}>
            Confirm and Change Plan
          </Button>}
        </div>
      </div>}
    </Dialog>
  </section>;
}
