import { CheckCircle2, ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { formatCurrencyInr, formatDateIso } from "@tavattam/shared";
import { api } from "../../lib/api";
import { formatCalendarMonthYear, formatRangeDisplayDate, parseIsoYearMonth, shiftCalendarMonth } from "../../lib/dates";
import { Button, ErrorNotice } from "../ui";
import {
  ManualEmployeePaymentForm, salaryBalanceLabel, salaryCashAvailable, salaryPeriodQuery,
  type ManualPaymentData, type ManualSalaryStatement, type RecordedManualPayment,
} from "./ManualEmployeePaymentForm";

const money = formatCurrencyInr;
const balanceTone = (amount: number) => amount > 0 ? "border-emerald-100 bg-emerald-50 text-emerald-900"
  : amount < 0 ? "border-rose-100 bg-rose-50 text-rose-900" : "border-slate-200 bg-slate-50 text-slate-800";

export function BalanceCard({ label, amount, net = false }: { label: string; amount: number; net?: boolean }) {
  return <div className={`rounded-lg border px-3 py-2.5 ${net ? balanceTone(amount) : "border-slate-200 bg-white text-slate-900"}`}>
    <dt className="text-xs font-medium opacity-80">{label}</dt>
    <dd className="mt-1 text-base font-semibold tabular-nums">{money(amount)}</dd>
    {net && <dd className="mt-0.5 text-xs">{salaryBalanceLabel(amount)}</dd>}
  </div>;
}

const statementSummary = (data: ManualSalaryStatement) => [
  ["Opening Balance", data.openingPaise],
  ["Earned Salary", data.earnedPaise],
  ["Salary Paid", data.salaryPaidPaise],
  ["Advances Paid", data.advancePaidPaise],
  ["Closing Balance", data.closingPaise],
] as const;

const entryLabel = (row: ManualSalaryStatement["transactions"][number]) =>
  row.recoveryPaise ? `${row.particulars} · ${money(row.recoveryPaise)} (non-cash)` : row.particulars;

const statementTotals = (data: ManualSalaryStatement) => ({
  earnings: data.earnedPaise,
  payments: data.salaryPaidPaise + data.advancePaidPaise,
});

export function downloadStatement(employee: { name: string; department?: string | null; designation?: string | null }, data: ManualSalaryStatement, period: string) {
  const cell = (value: string | number) => {
    if (typeof value === "number") return value.toFixed(2);
    return '"' + (/^[\s]*[=+\-@]/.test(value) ? "'" : "") + value.replaceAll('"', '""') + '"';
  };
  const totals = statementTotals(data);
  const rows = [
    ["Employee", employee.name], ["Department", employee.department ?? ""], ["Designation", employee.designation ?? ""], ["Salary month", period], [],
    ["Summary", "Amount (INR)"], ...statementSummary(data).map(([label, amount]) => [label, amount / 100]),
    [], ["Date", "Particulars", "Reference", "Earnings (INR)", "Payments (INR)", "Running Balance (INR)"],
    [`${period}-01`, "Opening balance", "", "", "", data.openingPaise / 100],
    ...data.transactions.map(row => [row.date, entryLabel(row), row.reference, row.earningsPaise ? row.earningsPaise / 100 : "",
      row.paymentsPaise ? row.paymentsPaise / 100 : "", row.runningPaise / 100]),
    ["", "Period totals", "", totals.earnings / 100, totals.payments / 100, ""],
    ["", "Closing balance", "", "", "", data.closingPaise / 100],
  ];
  const file = new Blob(["\uFEFF", rows.map(row => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = `salary-statement-${period}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function Statement({ data, period }: { data: ManualSalaryStatement; period: string }) {
  const totals = statementTotals(data);
  return <>
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {statementSummary(data).map(([label, amount]) => <BalanceCard key={label} label={label} amount={amount} net={label === "Opening Balance" || label === "Closing Balance"} />)}
    </dl>
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full min-w-[42rem] text-left text-sm">
        <thead className="bg-slate-50 text-xs text-slate-700"><tr>
          {["Date", "Particulars", "Reference", "Earnings", "Payments", "Running Balance"].map((label, i) => (
            <th key={label} scope="col" className={`px-3 py-2.5 ${i >= 3 ? "whitespace-nowrap text-right" : ""}`}>{label}</th>
          ))}
        </tr></thead>
        <tbody className="divide-y divide-slate-100">
          <tr className="bg-slate-50/60 font-medium">
            <td className="whitespace-nowrap px-3 py-2.5">{formatRangeDisplayDate(`${period}-01`)}</td>
            <td colSpan={4} className="px-3 py-2.5">Opening balance</td>
            <td className="px-3 py-2.5 text-right tabular-nums">{money(data.openingPaise)}</td>
          </tr>
          {data.transactions.map(row => <tr key={row.id}>
            <td className="whitespace-nowrap px-3 py-2.5">{formatRangeDisplayDate(row.date)}</td>
            <td className="px-3 py-2.5">{entryLabel(row)}</td>
            <td className="max-w-48 break-words px-3 py-2.5 text-slate-600">{row.reference || "—"}</td>
            <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{row.earningsPaise ? money(row.earningsPaise) : "—"}</td>
            <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{row.paymentsPaise ? money(row.paymentsPaise) : "—"}</td>
            <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium tabular-nums">{money(row.runningPaise)}</td>
          </tr>)}
          {!data.transactions.length && <tr><td colSpan={6} className="p-3 text-slate-600">No salary transactions this month.</td></tr>}
        </tbody>
        <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold">
          <tr><th scope="row" colSpan={3} className="px-3 py-2.5">Period totals</th>
            <td className="px-3 py-2.5 text-right tabular-nums">{money(totals.earnings)}</td>
            <td className="px-3 py-2.5 text-right tabular-nums">{money(totals.payments)}</td><td /></tr>
          <tr className="border-t border-slate-200"><th scope="row" colSpan={5} className="px-3 py-2.5">Closing balance</th>
            <td className="px-3 py-2.5 text-right tabular-nums">{money(data.closingPaise)}</td></tr>
        </tfoot>
      </table>
    </div>
  </>;
}

export function PaymentSuccessNotice({ title, children }: { title: string; children: ReactNode }) {
  return <div className="text-center" role="status" aria-live="polite">
    <CheckCircle2 className="mx-auto h-14 w-14 text-emerald-600 motion-safe:animate-pulse" aria-hidden="true" />
    <h3 className="mt-3 text-lg font-semibold text-emerald-700">{title}</h3>
    {children}
  </div>;
}

export function SalaryPaymentSuccess({ amountPaise, recoveredPaise = 0, onClose, onViewStatement }: {
  amountPaise: number; recoveredPaise?: number; onClose: () => void; onViewStatement: () => void;
}) {
  return <div className="flex min-h-0 flex-1 items-center justify-center px-5 py-10 sm:px-6">
    <PaymentSuccessNotice title="Payment Successful">
      <p className="mt-1 text-sm text-slate-600">{money(amountPaise)} paid</p>
      {recoveredPaise > 0 && <p className="text-sm text-slate-600">{money(recoveredPaise)} recovered from salary</p>}
      <div className="mt-5 flex items-center justify-center gap-3">
        <Button type="button" variant="secondary" onClick={onClose}>Done</Button>
        <Button type="button" onClick={onViewStatement}>View Statement</Button>
      </div>
    </PaymentSuccessNotice>
  </div>;
}

export function ManualEmployeeSalaryPanels({ employee, today, initialDate, tab, attendanceRevision, onClose, onSaved, onBusy, onViewStatement }: {
  employee: { id: string; name: string; department?: string | null; designation?: string | null };
  today: string;
  initialDate: string;
  tab: "Attendance" | "Payment" | "Salary Statement";
  attendanceRevision: number;
  onClose(): void;
  onSaved(): void;
  onBusy(saving: boolean): void;
  onViewStatement(): void;
}) {
  const [period, setPeriod] = useState(initialDate.slice(0, 7));
  const [revision, setRevision] = useState(0);
  const [snapshots, setSnapshots] = useState<Partial<Record<"Payment" | "Salary Statement", { key: string; period: string; data: ManualPaymentData }>>>({});
  const [failed, setFailed] = useState<{ key: string; message: string }>();
  const [saving, setSaving] = useState(false);
  const [confirmation, setConfirmation] = useState<{ payment: RecordedManualPayment; expectedNet: number }>();
  const active = tab !== "Attendance";
  const statementTab = tab === "Salary Statement";
  const panel = statementTab ? "Salary Statement" : "Payment";
  const loaded = snapshots[panel];
  const key = `${employee.id}:${period}:${revision}:${attendanceRevision}:${statementTab}`;
  const loading = loaded?.key !== key && failed?.key !== key;
  const error = failed?.key === key ? failed.message : "";
  const balance = loaded?.data.employees.find(({ id }) => id === employee.id);
  const runningBalance = loaded?.data.runningBalancePaise ?? 0;
  const statement = loaded?.data.statement;
  const { year, month } = parseIsoYearMonth(`${loaded?.period ?? period}-01`);

  useEffect(() => {
    if (!active || loaded?.key === key || failed?.key === key) return;
    const controller = new AbortController();
    const params = salaryPeriodQuery(period);
    params.set("employeeId", employee.id);
    if (statementTab) params.set("statement", "1");
    else params.set("runningBalance", "1");
    api<ManualPaymentData>(`/employee-payments?${params}`, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setSnapshots(current => ({ ...current, [panel]: { key, period, data } }));
    }).catch(failure => {
      if (!controller.signal.aborted) setFailed({ key, message: failure instanceof Error ? failure.message : "Unable to load salary information." });
    });
    return () => controller.abort();
  }, [active, employee.id, failed?.key, key, loaded?.key, panel, period, statementTab]);

  function navigate(direction: number) {
    const current = parseIsoYearMonth(`${period}-01`);
    const next = shiftCalendarMonth(current.year, current.month, direction);
    setPeriod(formatDateIso(next.year, next.month + 1, 1).slice(0, 7));
    setConfirmation(undefined);
  }

  const retry = error && <div className="space-y-2"><ErrorNotice message={error} />
    <Button variant="secondary" onClick={() => setRevision(value => value + 1)}>Retry</Button></div>;
  if (!active) return null;
  const confirming = tab === "Payment" && confirmation;
  return (
    <section aria-label={tab} aria-busy={loading} className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 py-3 sm:px-6">
        {statementTab && <div>
          <h3 className="font-semibold">{employee.name}</h3>
          <p className="text-xs text-slate-600">{[employee.department, employee.designation].filter(Boolean).join(" · ")}</p>
        </div>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" className="h-8 w-8 px-0" aria-label="Previous salary month" disabled={saving || Boolean(confirming) || period <= "2000-01"} onClick={() => navigate(-1)}><ChevronLeft size={16} /></Button>
          <span className="min-w-32 text-center text-sm font-medium" aria-live="polite">{formatCalendarMonthYear(year, month)}</span>
          <Button variant="secondary" className="h-8 w-8 px-0" aria-label="Next salary month" disabled={saving || Boolean(confirming) || period >= today.slice(0, 7)} onClick={() => navigate(1)}><ChevronRight size={16} /></Button>
        </div>
        {statementTab && <Button variant="secondary" disabled={loading || Boolean(error) || !statement}
          onClick={() => { if (statement && loaded) downloadStatement(employee, statement, loaded.period); }}><Download size={15} /> Download statement</Button>}
        <div className={`pointer-events-none absolute inset-x-5 bottom-0 h-px bg-blue-400 transition-opacity ${loading ? "opacity-100" : "opacity-0"}`}>
          {loading && <span role="status" className="sr-only">Loading salary information…</span>}
        </div>
      </div>
      {confirming ? (
        <SalaryPaymentSuccess amountPaise={confirming.payment.amountPaise} onClose={onClose}
          onViewStatement={() => { setConfirmation(undefined); onViewStatement(); }} />
      ) : !statementTab && balance && loaded ? (
        <ManualEmployeePaymentForm key={loaded.key} popup disabled={loading || Boolean(error)} balance={balance} period={loaded.period}
          onBusy={busy => { setSaving(busy); onBusy(busy); }} onSaved={payment => {
            setConfirmation({ payment, expectedNet: runningBalance - payment.amountPaise });
            setRevision(value => value + 1);
            onSaved();
          }}>
          {retry}
          <dl className="grid grid-cols-2 gap-2 lg:grid-cols-5">
            <BalanceCard label="Earned salary" amount={balance.payablePaise} />
            <BalanceCard label="Paid salary" amount={balance.paidPaise} />
            <BalanceCard label="Salary available through this month" amount={salaryCashAvailable(balance)} />
            <BalanceCard label="Outstanding advances" amount={balance.outstandingAdvancePaise} />
            <div className="col-span-2 lg:col-span-1"><BalanceCard label="Net employee balance" amount={runningBalance} net /></div>
          </dl>
          {(balance.settlementOwner === "BUSINESS" || balance.settlementOwner === "RECONCILIATION") &&
            <p className="text-xs text-amber-800">This month’s salary must be reconciled before payment.</p>}
        </ManualEmployeePaymentForm>
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 [scrollbar-gutter:stable] sm:px-6">
          {retry}
          {statementTab && statement && loaded && <Statement data={statement} period={loaded.period} />}
          {!loading && !error && !balance && <p className="text-sm text-slate-600">No salary details are available for this month.</p>}
        </div>
      )}
    </section>
  );
}
