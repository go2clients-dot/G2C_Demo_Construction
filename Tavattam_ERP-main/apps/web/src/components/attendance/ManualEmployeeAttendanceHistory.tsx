import { ChevronLeft, ChevronRight, Loader2, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatCurrencyInr, formatDateIso, getDaysInMonth } from "@tavattam/shared";
import { api } from "../../lib/api";
import { buildCalendarMonthGrid, formatCalendarMonthYear, formatRangeDisplayDate, parseIsoYearMonth, shiftCalendarMonth, shiftIsoDate } from "../../lib/dates";
import { Button, Dialog } from "../ui";
import {
  AppliedFineTooltip, applySavedManualAttendance, ManualAttendanceAdjustment, ManualAttendanceAdjustmentButtons, manualAttendanceLabels,
  ManualAttendanceStatusButtons, salaryAttendanceLockLabel, saveManualAttendance, type ManualAttendanceChanges, type ManualAttendanceDay,
  type ManualAttendanceEmployee, type ManualAdjustmentKind,
} from "./ManualAttendanceControls";

import { ManualEmployeeSalaryPanels } from "./ManualEmployeeSalaryPanels";

const tabs = ["Attendance", "Payment", "Salary Statement"] as const;
export type ManualEmployeeTab = typeof tabs[number];

const views = ["Weekly", "Monthly", "Yearly"] as const;
type View = typeof views[number];
type HistoryDay = ManualAttendanceDay & {
  date: string;
  overtimePaise: number;
};
type History = {
  employee: { name: string; department: string | null; designation: string | null };
  days: HistoryDay[];
};

const metrics = ["Present", "Absent", "Half Days", "Weekly Offs", "Holidays", "Unmarked Days", "Total OT", "Total Fines"] as const;
const statusStyles = {
  FULL_DAY: "bg-emerald-50 text-emerald-800",
  ABSENT: "bg-red-50 text-red-700",
  HALF_DAY_FIRST_HALF: "bg-amber-50 text-amber-900",
  HALF_DAY_SECOND_HALF: "bg-amber-50 text-amber-900",
  WEEKLY_OFF: "bg-blue-50 text-blue-800",
  HOLIDAY: "bg-violet-50 text-violet-800",
  UNMARKED: "bg-stone-100 text-stone-600",
};
const summarySlot = { FULL_DAY: 0, ABSENT: 1, HALF_DAY_FIRST_HALF: 2, HALF_DAY_SECOND_HALF: 2, WEEKLY_OFF: 3, HOLIDAY: 4, UNMARKED: 5 } as const;
const weekdayLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function period(anchor: string, view: View) {
  const { year, month } = parseIsoYearMonth(anchor);
  if (view === "Weekly") {
    const weekday = new Date(`${anchor}T00:00:00Z`).getUTCDay();
    const from = shiftIsoDate(anchor, -((weekday + 6) % 7));
    const to = shiftIsoDate(from, 6);
    return { from, to, label: `${formatRangeDisplayDate(from)} – ${formatRangeDisplayDate(to)}` };
  }
  if (view === "Monthly") {
    return {
      from: formatDateIso(year, month + 1, 1),
      to: formatDateIso(year, month + 1, getDaysInMonth(year, month + 1)),
      label: formatCalendarMonthYear(year, month),
    };
  }
  return { from: formatDateIso(year, 1, 1), to: formatDateIso(year, 12, 31), label: String(year) };
}

function summarize(days: HistoryDay[]) {
  const counts: [number, number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0, 0];
  let appliedFinePaise = 0;
  for (const day of days) {
    counts[summarySlot[day.status ?? "UNMARKED"]] += 1;
    counts[6] += day.overtimePaise;
    counts[7] += day.recordedFinePaise;
    appliedFinePaise += day.finePaise;
  }
  return { values: counts.map((value, index) => index >= 6 ? formatCurrencyInr(value) : value), appliedFinePaise };
}

function StatusLabel({ day, compact = false }: { day: HistoryDay; compact?: boolean }) {
  return <span className={`inline-block max-w-full rounded-md py-0.5 font-medium ${compact ? "px-0.5 text-[9px] [overflow-wrap:anywhere] sm:px-1.5 sm:text-xs" : "px-1.5 text-xs"} ${statusStyles[day.status ?? "UNMARKED"]}`}>
    {day.status ? manualAttendanceLabels[day.status] : "Unmarked"}
  </span>;
}

export function ManualEmployeeAttendanceHistory({ employee, initialDate, today, initialTab, canViewAttendance, onClose, onSaved }: {
  employee: Pick<ManualAttendanceEmployee, "id" | "name" | "department">;
  initialDate: string;
  today: string;
  initialTab: ManualEmployeeTab;
  canViewAttendance: boolean;
  onClose(): void;
  onSaved(date: string, day: ManualAttendanceDay): void;
}) {
  const [tab, setTab] = useState(initialTab);
  const [paymentBusy, setPaymentBusy] = useState(false);
  const paymentInProgress = useRef(false);
  const [attendanceRevision, setAttendanceRevision] = useState(0);
  const [view, setView] = useState<View>("Monthly");
  const [anchor, setAnchor] = useState(initialDate);
  const [snapshot, setSnapshot] = useState<{ query: string; view: View; anchor: string; data: History } | null>(null);
  const requestVersion = useRef(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [adjustment, setAdjustment] = useState<ManualAdjustmentKind | null>(null);
  const [pending, setPending] = useState<ManualAttendanceChanges>();
  const saving = useRef(false);
  const editor = useRef<HTMLElement>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const { from, to } = period(anchor, view);
  const query = `/standard-employee-attendance/${encodeURIComponent(employee.id)}/history?from=${from}&to=${to}`;
  const history = snapshot?.data;
  const visibleView = snapshot?.view ?? view;
  const visibleAnchor = snapshot?.anchor ?? anchor;
  const { from: visibleFrom, label } = period(visibleAnchor, visibleView);
  const { year, month } = parseIsoYearMonth(visibleAnchor);
  const { year: targetYear, month: targetMonth } = parseIsoYearMonth(anchor);
  const loading = retrying || (!loadFailed && snapshot?.query !== query);
  const changingPeriod = loading || snapshot?.query !== query || loadFailed;
  const busy = changingPeriod || Boolean(pending);
  const days = history?.days ?? [];
  const summary = summarize(days);
  const selected = selectedDate ? days.find((day) => day.date === selectedDate) : undefined;

  useEffect(() => {
    if (!canViewAttendance) return;
    const controller = new AbortController();
    const version = requestVersion.current;
    const isCurrent = () => !controller.signal.aborted && version === requestVersion.current;
    api<History>(query, { signal: controller.signal }).then((data) => {
      if (!isCurrent()) return;
      setSnapshot({ query, view, anchor, data });
      setSelectedDate(null);
      setLoadFailed(false);
      setRetrying(false);
    }).catch((failure) => {
      if (!isCurrent()) return;
      setLoadFailed(true);
      setRetrying(false);
      setError(failure instanceof Error ? failure.message : "Unable to load attendance history.");
    });
    return () => controller.abort();
  }, [canViewAttendance, query, view, anchor, reload]);

  useEffect(() => {
    if (tab === "Attendance" && selectedDate) editor.current?.scrollIntoView({ block: "nearest" });
  }, [selectedDate]);

  function selectPeriod(next: View, date: string) {
    if (saving.current || (next === view && date === anchor)) return;
    setAdjustment(null);
    requestVersion.current += 1;
    setLoadFailed(false);
    setRetrying(false);
    setView(next);
    setAnchor(date);
    setError("");
  }

  function navigate(direction: number) {
    const shifted = shiftCalendarMonth(targetYear, targetMonth, direction * (view === "Yearly" ? 12 : 1));
    const date = view === "Weekly" ? shiftIsoDate(anchor, direction * 7) : formatDateIso(shifted.year, shifted.month + 1, 1);
    selectPeriod(view, date > today ? today : date < "2000-01-01" ? "2000-01-01" : date);
  }

  function chooseDate(date: string) {
    if (date === selectedDate) return;
    setAdjustment(null);
    setSelectedDate(date);
  }

  async function save(change: ManualAttendanceChanges) {
    if (!selected || selected.periodLocked || selected.settledPaise || changingPeriod || saving.current) return;
    saving.current = true;
    setPending(change);
    setError("");
    try {
      const savedFine = await saveManualAttendance(selected.date, employee.id, selected.revision, change);
      const saved = applySavedManualAttendance(selected, change, savedFine);
      if (savedFine) {
        setSnapshot((current) => current && ({
          ...current,
          data: { ...current.data, days: current.data.days.map((day) => day.date === selected.date ? saved : day) },
        }));
      }
      onSaved(selected.date, saved);
      setAttendanceRevision((value) => value + 1);
      try {
        const data = await api<History>(query);
        setSnapshot({ query, view, anchor, data });
      } catch {
        setLoadFailed(true);
        setError("Attendance saved. Refresh history to see updated totals.");
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to save attendance.");
    } finally {
      saving.current = false;
      setPending(undefined);
    }
  }

  const details = [history?.employee.department ?? employee.department, history?.employee.designation].filter(Boolean);
  const dayByDate = new Map(days.map((day) => [day.date, day]));

  return (
    <Dialog open title={employee.name} className="h-[min(85dvh,48rem)] w-[min(66rem,calc(100%-1rem))] [&>div]:h-full"
      contentClassName="flex flex-col overflow-hidden p-0 sm:p-0"
      onClose={() => { if (!saving.current && !paymentInProgress.current) onClose(); }}
      headerContent={details.length > 0 && <span className="max-w-[40vw] truncate text-xs text-slate-600 sm:max-w-none">{details.join(" · ")}</span>}>
      <div role="tablist" aria-label="Employee record" className="flex shrink-0 flex-wrap border-b border-slate-200 px-5 sm:px-6">
        {tabs.filter((option) => canViewAttendance || option !== "Attendance").map((option) => (
          <button key={option} type="button" role="tab" aria-selected={tab === option}
            disabled={Boolean(pending) || paymentBusy}
            className="border-b-2 border-transparent px-3 py-2 text-sm font-medium text-slate-600 transition-colors aria-selected:border-blue-600 aria-selected:text-blue-700"
            onClick={() => setTab(option)}>{option}</button>
        ))}
      </div>
      <div className={tab === "Attendance" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
      <div className="relative flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-4 sm:px-6">
        <div role="tablist" aria-label="Attendance history view" className="flex flex-wrap gap-1 border-b border-slate-200">
          {views.map((option, index) => (
            <button key={option} type="button" role="tab" aria-selected={visibleView === option}
              disabled={Boolean(pending)} tabIndex={visibleView === option ? 0 : -1}
              className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors ${visibleView === option ? "border-blue-600 text-blue-700" : "border-transparent text-slate-600"}`}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                const next = (index + (event.key === "ArrowRight" ? 1 : -1) + views.length) % views.length;
                selectPeriod(views[next]!, anchor);
                (event.currentTarget.parentElement?.children[next] as HTMLButtonElement | undefined)?.focus();
              }}
              onClick={() => selectPeriod(option, anchor)}>{option}</button>
          ))}
        </div>
        <div className="grid w-full grid-cols-[2rem_minmax(0,1fr)_2rem] items-center gap-2 sm:w-[20rem]">
          <Button variant="secondary" className="h-8 w-8 px-0" aria-label="Previous period"
            disabled={Boolean(pending) || from <= "2000-01-01"} onClick={() => navigate(-1)}><ChevronLeft size={16} /></Button>
          <span className="truncate text-center text-xs font-medium sm:text-sm" aria-live="polite" title={label}>{label}</span>
          <Button variant="secondary" className="h-8 w-8 px-0" aria-label="Next period"
            disabled={Boolean(pending) || to >= today} onClick={() => navigate(1)}><ChevronRight size={16} /></Button>
        </div>
        <div className={`pointer-events-none absolute inset-x-5 bottom-0 h-px bg-blue-400 transition-opacity sm:inset-x-6 ${loading ? "opacity-100" : "opacity-0"}`}>
          {loading && <span role="status" className="sr-only">Loading attendance history…</span>}
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pb-5 [scrollbar-gutter:stable] sm:px-6 sm:pb-6">
        {error && <p role="alert" className="text-xs text-red-700">{error} {loadFailed && <button type="button" className="underline" onClick={() => {
          requestVersion.current += 1;
          setError("");
          setLoadFailed(false);
          setRetrying(true);
          setReload((value) => value + 1);
        }}>Refresh history</button>}</p>}
        {history ? (
          <div role="tabpanel" aria-label={visibleView} aria-busy={loading} className="space-y-4">
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
              {summary.values.map((value, index) => (
                <div key={metrics[index]} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <dt className="flex items-center justify-between gap-1 text-xs text-slate-600">
                    {metrics[index]}
                    {metrics[index] === "Total Fines" && <AppliedFineTooltip amount={summary.appliedFinePaise} />}
                  </dt>
                  <dd className="font-semibold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            {selected && (
              <section ref={editor} aria-label="Selected attendance date" className="space-y-2 rounded-lg border border-slate-200 p-3">
                <h3 className="text-sm font-semibold">{formatRangeDisplayDate(selected.date)}</h3>
                <div className="flex flex-wrap items-center gap-3">
                  <ManualAttendanceStatusButtons day={selected} change={pending} disabled={busy} onChange={change => void save(change)} />
                  <ManualAttendanceAdjustmentButtons day={selected} change={pending} disabled={busy} onOpen={setAdjustment} />
                  {pending && <span role="status" className="text-xs text-slate-600">Saving…</span>}
                </div>
              </section>
            )}
            {visibleView === "Monthly" && (
              <div className="grid grid-cols-7 gap-1" aria-label="Monthly attendance calendar">
                {weekdayLabels.map((weekday) => <span key={weekday} className="py-1 text-center text-xs font-medium text-slate-600">{weekday}</span>)}
                {buildCalendarMonthGrid(year, month).map((cell) => {
                  if (!cell.inCurrentMonth) return <div key={cell.isoDate} aria-hidden="true" />;
                  const day = dayByDate.get(cell.isoDate);
                  const className = "flex min-h-14 min-w-0 flex-col items-center gap-1 rounded-md border border-slate-200 px-0.5 py-1 text-xs sm:px-1";
                  return day ? (
                    <button type="button" key={cell.isoDate} aria-pressed={selectedDate === cell.isoDate} disabled={busy}
                      aria-label={`${formatRangeDisplayDate(cell.isoDate)}, ${day.status ? manualAttendanceLabels[day.status] : "Unmarked"}`}
                      title={day.settledPaise ? salaryAttendanceLockLabel : undefined}
                      className={`${className} relative hover:border-blue-400 aria-pressed:border-blue-600 aria-pressed:ring-1 aria-pressed:ring-blue-600`}
                      onClick={() => chooseDate(cell.isoDate)}>
                      {Boolean(day.settledPaise) && <Lock size={11} aria-hidden="true" className="absolute right-1 top-1 text-slate-500" />}
                      <span className="font-semibold">{cell.dayOfMonth}</span><StatusLabel day={day} compact />
                    </button>
                  ) : <div key={cell.isoDate} className={`${className} bg-slate-50 text-slate-400`}>{cell.dayOfMonth}</div>;
                })}
              </div>
            )}
            {visibleView === "Weekly" && (
              <div className="divide-y divide-slate-200">
                {Array.from({ length: 7 }, (_, index) => shiftIsoDate(visibleFrom, index)).map((date) => {
                  const day = dayByDate.get(date);
                  return (
                    <div key={date} className="grid grid-cols-[1fr_auto_auto] items-center gap-2 py-2 text-xs sm:gap-4 sm:text-sm">
                      {day ? <button type="button" disabled={busy} aria-pressed={selectedDate === date}
                        title={day.settledPaise ? salaryAttendanceLockLabel : undefined}
                        className="relative w-full text-left font-medium text-blue-700 hover:underline"
                        onClick={() => chooseDate(date)}>
                        {formatRangeDisplayDate(date)}
                        {Boolean(day.settledPaise) && <Lock size={11} aria-hidden="true" className="absolute right-1 top-0 text-slate-500" />}
                      </button>
                        : <span className="text-slate-500">{formatRangeDisplayDate(date)}</span>}
                      {day && <StatusLabel day={day} />}
                      {day && day.overtimePaise > 0 && (
                        <span className="text-right text-xs text-slate-600">
                          OT {formatCurrencyInr(day.overtimePaise)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {visibleView === "Yearly" && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[42rem] text-left text-xs">
                  <thead className="bg-slate-50 text-slate-700">
                    <tr><th scope="col" className="p-2">Month</th>{metrics.map((metric) => <th key={metric} scope="col" className="p-2 text-right">{metric}</th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {Array.from({ length: 12 }, (_, index) => {
                      const start = formatDateIso(year, index + 1, 1);
                      const monthLabel = formatCalendarMonthYear(year, index);
                      return (
                        <tr key={start}>
                          <th scope="row" className="whitespace-nowrap p-2">
                            <button type="button" disabled={busy || start > today} className="text-left text-blue-700 hover:underline disabled:text-slate-400 disabled:no-underline"
                              onClick={() => selectPeriod("Monthly", start)}>{monthLabel}</button>
                          </th>
                          {summarize(days.filter((day) => day.date.startsWith(start.slice(0, 7)))).values.map((value, i) => (
                            <td key={metrics[i]} className="p-2 text-right tabular-nums">{value}</td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : loading && <div className="flex justify-center py-10" aria-hidden="true"><Loader2 size={17} className="animate-spin text-blue-500 motion-reduce:animate-none" /></div>}
      </div>
      </div>
      <ManualEmployeeSalaryPanels employee={employee} initialDate={initialDate} today={today} tab={tab} onClose={onClose} onViewStatement={() => setTab("Salary Statement")}
        attendanceRevision={attendanceRevision} onBusy={(busy) => {
          paymentInProgress.current = busy;
          setPaymentBusy(busy);
        }} onSaved={() => {
          setLoadFailed(false);
          setRetrying(true);
          setReload((value) => value + 1);
        }} />
      {selected && adjustment && (
        <ManualAttendanceAdjustment day={selected} kind={adjustment} name={employee.name}
          date={selected.date}
          onClose={() => setAdjustment(null)} onChange={change => void save(change)} />
      )}
    </Dialog>
  );
}
