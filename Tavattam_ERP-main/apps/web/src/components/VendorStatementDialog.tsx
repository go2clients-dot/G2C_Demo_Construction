import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { formatCurrencyInr, getKolkataTodayIso } from "@tavattam/shared";
import { api } from "../lib/api";
import { formatRangeDisplayDate } from "../lib/dates";
import { ModernSelect } from "../pages/NewProjectPage";
import { labourRecordPeriod, shiftLabourRecordPeriod } from "./attendance/labourRecordDates";
import { TaskDateRangeControls } from "./TaskDateRangeControls";
import { Button, Dialog, ErrorNotice } from "./ui";

const columns = ["Date", "Project / Company", "Particulars", "Invoice Amount", "Paid Amount", "Balance"];
const periodOptions = [
  { value: "Weekly", label: "Weekly" },
  { value: "Monthly", label: "Monthly" },
  { value: "Custom", label: "Custom Date Range" },
] as const;
type Period = (typeof periodOptions)[number]["value"];
type Statement = {
  projects: { id: string; name: string }[];
  openingPaise: number;
  invoicedPaise: number;
  paidPaise: number;
  closingPaise: number;
  rows: Array<{
    id: string;
    date: string;
    projectName: string;
    particulars: string;
    notes: string | null;
    invoicePaise: number;
    paidPaise: number;
    balancePaise: number;
  }>;
};

function downloadStatement(statement: Statement, from: string, to: string) {
  const money = (paise: number) => (paise / 100).toFixed(2);
  const text = (value: string) => /^\s*[=+@-]/.test(value) ? "'" + value : value;
  const csv = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const lines = [
    columns,
    [from, "", "Opening Balance", "", "", money(statement.openingPaise)],
    ...statement.rows.map(row => [
      row.date, text(row.projectName), text(row.notes ? `${row.particulars}\n${row.notes}` : row.particulars),
      row.invoicePaise ? money(row.invoicePaise) : "", row.paidPaise ? money(row.paidPaise) : "", money(row.balancePaise),
    ]),
    [to, "", "Period totals", money(statement.invoicedPaise), money(statement.paidPaise), ""],
    [to, "", "Closing Balance", "", "", money(statement.closingPaise)],
  ];
  const url = URL.createObjectURL(new Blob([lines.map(line => line.map(csv).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `vendor-statement-${from}-${to}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function VendorStatementDialog({ vendor, onClose }: { vendor: { id: string; name: string }; onClose: () => void }) {
  const id = useId();
  const today = getKolkataTodayIso();
  const [view, setView] = useState<Period>("Monthly");
  const [anchor, setAnchor] = useState(today);
  const [customRange, setCustomRange] = useState({ from: today, to: today });
  const [projectId, setProjectId] = useState("ALL");
  const [response, setResponse] = useState<{ path: string; data: Statement }>();
  const [failure, setFailure] = useState<{ path: string; message: string }>();
  const period = view === "Custom" ? { ...customRange, label: "" } : labourRecordPeriod(anchor, view);
  const from = period.from;
  const to = period.to > today ? today : period.to;
  const path = `/vendors/${encodeURIComponent(vendor.id)}/statement?${new URLSearchParams({ from, to, projectId })}`;
  const data = response?.path === path ? response.data : undefined;
  const error = failure?.path === path ? failure.message : undefined;
  const loading = !data && !error;

  useEffect(() => {
    const controller = new AbortController();
    setFailure(undefined);
    void api<Statement>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResponse({ path, data });
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setFailure({ path, message: reason instanceof Error ? reason.message : "Could not load the vendor statement." });
    });
    return () => controller.abort();
  }, [path]);

  const changePeriod = (direction: number) => {
    if (view !== "Custom") setAnchor(shiftLabourRecordPeriod(anchor, view, direction));
  };

  return (
    <Dialog open title={`${vendor.name} — Vendor Statement`} onClose={onClose}
      className="w-[min(66rem,calc(100%-2rem))]" contentClassName="p-0">
      <section aria-label="Vendor statement" aria-busy={loading}>
        <div className="flex flex-wrap items-center gap-2.5 border-b border-slate-100 px-4 py-3 sm:px-6">
          <div className="w-40">
            <label htmlFor={`${id}-period`} className="sr-only">Period</label>
            <ModernSelect id={`${id}-period`} value={view} options={[...periodOptions]} placeholder="Monthly" onChange={value => setView(value as Period)} />
          </div>
          <div className="w-48">
            <label htmlFor={`${id}-project`} className="sr-only">Statement project</label>
            <ModernSelect id={`${id}-project`} value={projectId} placeholder="All Projects / Company" onChange={setProjectId}
              options={[{ value: "ALL", label: "All Projects / Company" }, ...(response?.data.projects ?? []).map(project => ({ value: project.id, label: project.name }))]} />
          </div>
          <div className="flex min-w-0 items-center gap-1.5">
            {view === "Custom" ? (
              <TaskDateRangeControls idPrefix={id} fromDate={from} toDate={to} maxDate={today}
                todayDate={today} onChangeRange={(from, to) => setCustomRange({ from, to })} />
            ) : (
              <>
                <Button type="button" variant="secondary" className="h-8 w-8 p-0" aria-label="Previous statement period" onClick={() => changePeriod(-1)}><ChevronLeft size={14} /></Button>
                <span className="min-w-28 text-center text-xs font-semibold">{period.label}</span>
                <Button type="button" variant="secondary" className="h-8 w-8 p-0" aria-label="Next statement period" disabled={period.to >= today} onClick={() => changePeriod(1)}><ChevronRight size={14} /></Button>
              </>
            )}
          </div>
          <Button type="button" variant="secondary" className="ml-auto h-9 gap-1.5 px-3" disabled={!data || Boolean(error)}
            onClick={() => { if (data) downloadStatement(data, from, to); }}><Download size={14} /> CSV</Button>
        </div>
        <div className="min-h-72 space-y-4 px-4 py-4 sm:px-6">
          {loading && <p role="status" className="text-xs text-slate-500">Loading statement…</p>}
          {error && <ErrorNotice message={error} />}
          {data && !error && <>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {([
                ["Opening Balance", data.openingPaise], ["Total Invoiced", data.invoicedPaise],
                ["Total Paid", data.paidPaise], ["Closing Balance", data.closingPaise],
              ] as const).map(([label, amount]) => (
                <div key={label} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <dt className="text-xs text-slate-600">{label}</dt>
                  <dd className="mt-0.5 font-semibold tabular-nums">{formatCurrencyInr(amount)}</dd>
                </div>
              ))}
            </dl>
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[42rem] text-left text-xs" aria-label="Vendor statement transactions">
                <thead className="bg-slate-50"><tr>{columns.map((label, index) => (
                  <th key={label} scope="col" className={`whitespace-nowrap p-2 ${index >= 3 ? "text-right" : ""}`}>{label}</th>
                ))}</tr></thead>
                <tbody className="divide-y divide-slate-100">
                  <tr><td colSpan={5} className="p-2 font-semibold">Opening Balance</td><td className="p-2 text-right tabular-nums">{formatCurrencyInr(data.openingPaise)}</td></tr>
                  {data.rows.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-slate-500">No transactions in this period.</td></tr>}
                  {data.rows.map(row => (
                    <tr key={row.id}>
                      <td className="whitespace-nowrap p-2">{formatRangeDisplayDate(row.date)}</td>
                      <td className="p-2">{row.projectName}</td>
                      <td className="p-2">
                        {row.particulars}
                        {row.notes && <p className="mt-0.5 max-w-64 whitespace-pre-wrap break-words text-slate-600">{row.notes}</p>}
                      </td>
                      <td className="whitespace-nowrap p-2 text-right tabular-nums">{row.invoicePaise ? formatCurrencyInr(row.invoicePaise) : "—"}</td>
                      <td className="whitespace-nowrap p-2 text-right tabular-nums text-emerald-700">{row.paidPaise ? formatCurrencyInr(row.paidPaise) : "—"}</td>
                      <td className="whitespace-nowrap p-2 text-right tabular-nums">{formatCurrencyInr(row.balancePaise)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold">
                  <tr><td colSpan={3} className="p-2">Period totals</td>
                    <td className="whitespace-nowrap p-2 text-right tabular-nums">{formatCurrencyInr(data.invoicedPaise)}</td>
                    <td className="whitespace-nowrap p-2 text-right tabular-nums">{formatCurrencyInr(data.paidPaise)}</td>
                    <td className="p-2"></td>
                  </tr>
                  <tr className="border-t border-slate-200"><td colSpan={5} className="p-2">Closing Balance</td>
                    <td className="whitespace-nowrap p-2 text-right tabular-nums">{formatCurrencyInr(data.closingPaise)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </>}
        </div>
      </section>
    </Dialog>
  );
}
