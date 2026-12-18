import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { formatCurrencyInr } from "@tavattam/shared";
import { api } from "../../lib/api";
import { formatRangeDisplayDate, shiftIsoDate } from "../../lib/dates";
import { TaskDateRangeControls } from "../TaskDateRangeControls";
import { Button, ErrorNotice } from "../ui";
import { labourAttendanceLabels, type LabourAttendanceStatus } from "./LabourAttendanceControls";
import { labourRecordPeriod, shiftLabourRecordPeriod, type LabourRecordProject } from "./labourRecordDates";

const headers = ["Date", "Project", "Particulars", "Wage", "OT", "Fine", "Total", "Paid", "Balance"];
type Statement = {
  projects: LabourRecordProject[];
  openingPaise: number; earnedPaise: number; wagesPaidPaise: number; advancesPaidPaise: number; closingPaise: number;
  wagePaise: number; overtimePaise: number; finePaise: number; totalPaidPaise: number; attributedPaise: number;
  rows: Array<{ date: string; project: string | null; kind: "ATTENDANCE" | "WAGE_PAYMENT" | "ADVANCE";
    status: LabourAttendanceStatus | null; notes: string | null; wagePaise: number; overtimePaise: number; finePaise: number; totalPaise: number;
    paidPaise: number; attributedPaise: number; runningBalancePaise: number }>;
};

function particulars(row: Statement["rows"][number]) {
  if (row.kind === "WAGE_PAYMENT") return "Wage Payment";
  if (row.kind === "ADVANCE") return "Advance Payment";
  return row.status ? labourAttendanceLabels[row.status] : "";
}

function amounts(row: Statement["rows"][number]) {
  return [row.wagePaise, row.overtimePaise, row.finePaise, row.totalPaise, row.paidPaise, row.runningBalancePaise];
}

function balanceLabel(paise: number) {
  return paise > 0 ? "Wages payable" : paise < 0 ? "Net advance outstanding" : "No net balance";
}

function downloadStatement(statement: Statement, from: string, to: string) {
  const money = (paise: number) => (paise / 100).toFixed(2);
  const csv = (value: string) => `"${(/^[\s]*[=+@-]/.test(value) && !/^-?\d+\.\d{2}$/.test(value) ? "'" + value : value).replaceAll('"', '""')}"`;
  const rows = [
    headers,
    [from, "", "Opening Balance", "", "", "", "", "", money(statement.openingPaise)],
    ...statement.rows.map(row => [row.date, row.project ?? "—", particulars(row), ...amounts(row).map(money)]),
    [to, "", "Period totals", ...[statement.wagePaise, statement.overtimePaise, statement.finePaise,
      statement.earnedPaise, statement.totalPaidPaise, statement.closingPaise].map(money)],
  ];
  const url = URL.createObjectURL(new Blob([rows.map(row => row.map(csv).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `labour-wage-statement-${from}-${to}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LabourWageStatement({ labourId, projectId, onProjectChange, initialDate, today, revision }: {
  labourId: string; projectId: string; onProjectChange: (projectId: string) => void; initialDate: string; today: string; revision: number;
}) {
  const dateId = useId();
  const [view, setView] = useState<"Weekly" | "Monthly" | "Custom">("Monthly");
  const [anchor, setAnchor] = useState(initialDate);
  const [custom, setCustom] = useState({ from: initialDate, to: initialDate });
  const [result, setResult] = useState<{ key: string; data: Statement }>();
  const [error, setError] = useState<{ key: string; text: string }>();
  const period = view === "Custom" ? { ...custom, label: "" } : labourRecordPeriod(anchor, view);
  const from = period.from;
  const to = period.to > today ? today : period.to;
  const path = `/labours/${encodeURIComponent(labourId)}/wage-statement?${new URLSearchParams({ from, to, projectId })}`;
  const key = `${path}:${revision}`;
  const currentError = error?.key === key ? error.text : "";
  const loading = result?.key !== key && !currentError;
  const data = result?.data;
  const customSpan = Math.round((Date.parse(custom.to) - Date.parse(custom.from)) / 86400000) + 1;
  function navigate(direction: number) {
    if (view !== "Custom") {
      setAnchor(shiftLabourRecordPeriod(anchor, view, direction));
      return;
    }
    const step = direction * customSpan;
    setCustom({ from: shiftIsoDate(custom.from, step), to: shiftIsoDate(custom.to, step) });
  }

  useEffect(() => {
    const controller = new AbortController();
    api<Statement>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ key, data });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setError({ key, text: error instanceof Error ? error.message : "Could not load the wage statement." });
    });
    return () => controller.abort();
  }, [key, path]);

  return <section aria-label="Wage statement" className="flex min-h-0 flex-1 flex-col">
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-3 sm:px-6">
      <label className="flex items-center gap-2 text-xs">Period
        <select aria-label="Period" className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm" value={view}
          onChange={event => setView(event.target.value as typeof view)}>
          <option>Weekly</option><option>Monthly</option><option value="Custom">Custom Date Range</option>
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" className="h-8 px-2" aria-label="Previous statement period" onClick={() => navigate(-1)}><ChevronLeft size={14} /></Button>
        {view === "Custom" ? <TaskDateRangeControls idPrefix={dateId} fromDate={custom.from} toDate={to} maxDate={today}
          todayDate={today} onChangeRange={(from, to) => setCustom({ from, to })} />
          : <span className="min-w-27 text-center text-xs font-semibold">{period.label}</span>}
        <Button variant="secondary" className="h-8 px-2" aria-label="Next statement period" disabled={period.to >= today}
          onClick={() => navigate(1)}><ChevronRight size={14} /></Button>
      </div>
      <label className="flex items-center gap-2 text-xs">Project
        <select aria-label="Statement project" className="h-9 max-w-44 rounded-lg border border-slate-200 bg-white px-2 text-sm" value={projectId}
          onChange={event => onProjectChange(event.target.value)}>
          <option value="ALL">All Projects</option>
          {data?.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      <Button variant="secondary" className="ml-auto gap-1" disabled={result?.key !== key} onClick={() => { if (data && result?.key === key) downloadStatement(data, from, to); }}>
        <Download size={14} /> CSV
      </Button>
    </div>
    <div className="min-h-0 flex-1 space-y-4 overflow-auto px-5 py-4 sm:px-6" aria-busy={loading}>
      {loading && <p role="status" className="text-xs text-slate-500">Loading statement…</p>}
      {currentError && <ErrorNotice message={currentError} />}
      {data && !currentError && <>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {([
            ["Opening Balance", data.openingPaise], ["Earned Wages", data.earnedPaise], ["Wages Paid", data.wagesPaidPaise],
            ["Advances Paid", data.advancesPaidPaise], ["Total Paid", data.totalPaidPaise], ["Closing Balance", data.closingPaise],
          ] as const).map(([label, amount]) => <div key={label} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
            <dt className="text-xs text-slate-600">{label}</dt><dd className="font-semibold tabular-nums">{formatCurrencyInr(amount)}</dd>
            {label === "Closing Balance" && <p className={`text-xs ${amount > 0 ? "text-emerald-700" : amount < 0 ? "text-rose-700" : "text-slate-600"}`}>{balanceLabel(amount)}</p>}
          </div>)}
        </dl>
        <p className="text-xs text-slate-600">The running balance includes earned wages awaiting settlement. Attendance locks only after confirmed allocations.</p>
        {data.attributedPaise > 0 && <p className="text-xs text-slate-600">
          Paid includes {formatCurrencyInr(data.attributedPaise)} of confirmed worker advance allocations for this scope.
        </p>}
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full min-w-[48rem] text-left text-xs" aria-label="Wage statement transactions">
            <thead className="bg-slate-50"><tr>{headers.map((label, index) => <th key={label} className={`whitespace-nowrap p-2 ${index >= 3 ? "text-right" : ""}`}>{label}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              <tr><td colSpan={8} className="p-2 font-semibold">Opening Balance</td><td className="p-2 text-right tabular-nums">{formatCurrencyInr(data.openingPaise)}</td></tr>
              {data.rows.map((row, index) => <tr key={`${row.date}:${row.kind}:${row.project}:${index}`}>
                <td className="whitespace-nowrap p-2">{formatRangeDisplayDate(row.date)}</td><td className="p-2">{row.project ?? "—"}</td>
                <td className="p-2">
                  <span className="whitespace-nowrap">{particulars(row)}</span>
                  {row.notes && <p className="mt-0.5 max-w-56 whitespace-pre-wrap break-words text-slate-600">{row.notes}</p>}
                </td>
                {amounts(row).map((amount, column) => <td key={column} className="p-2 text-right tabular-nums">
                  {amount || column === 5 ? formatCurrencyInr(amount) : "—"}
                </td>)}
              </tr>)}
              <tr className="bg-slate-50 font-semibold"><td colSpan={3} className="p-2">Period totals</td>
                {[data.wagePaise, data.overtimePaise, data.finePaise, data.earnedPaise, data.totalPaidPaise, data.closingPaise]
                  .map((amount, index) => <td key={index} className="p-2 text-right tabular-nums">{formatCurrencyInr(amount)}</td>)}
              </tr>
            </tbody>
          </table>
        </div>
      </>}
    </div>
  </section>;
}
