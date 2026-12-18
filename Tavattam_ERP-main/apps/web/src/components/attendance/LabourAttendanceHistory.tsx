import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatCurrencyInr, formatDateIso, type AttendanceEntry, type OvertimeMultiplier } from "@tavattam/shared";
import { api } from "../../lib/api";
import { buildCalendarMonthGrid, formatCalendarMonthYear, formatRangeDisplayDate, parseIsoYearMonth, shiftIsoDate, toLocalIsoDate } from "../../lib/dates";
import { ModernSelect } from "../../pages/NewProjectPage";
import { Button, ErrorNotice } from "../ui";
import { LabourAttendanceButtons, labourAttendanceLabels, labourPillClass, WageLockIcon, type LabourAttendanceStatus } from "./LabourAttendanceControls";
import { LabourOvertimeDialog } from "./LabourOvertimeDialog";
import { LabourFineDialog, type LabourFine } from "./LabourFineDialog";
import { AppliedFineTooltip } from "./ManualAttendanceControls";
import { labourRecordPeriod, shiftLabourRecordPeriod, type LabourRecordProject, type LabourRecordView } from "./labourRecordDates";

const views: LabourRecordView[] = ["Weekly", "Monthly", "Yearly"];
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const metrics = ["Present", "Absent", "Half Days", "Holidays", "Unmarked Days", "Earned Wages", "OT", "Total Fines"];
const statusColors = {
  FULL_DAY: "bg-emerald-50 text-emerald-800", ABSENT: "bg-red-50 text-red-700",
  HOLIDAY: "bg-violet-50 text-violet-800",
  HALF_DAY_MORNING: "bg-amber-50 text-amber-900", HALF_DAY_AFTERNOON: "bg-amber-50 text-amber-900",
  UNMARKED: "bg-stone-100 text-stone-600",
  OTHER_SITE: "bg-stone-100 text-stone-500",
};

type AttendanceRow = {
  id: string; date: string; projectId: string; session: LabourAttendanceStatus;
  overtimeHours: number; overtimeMultiplier: OvertimeMultiplier | null; overtimeFixedPaise: number | null;
  baseWagePaise: number; overtimeWagePaise: number; notes: string; wageLocked: number; fine?: LabourFine | null;
};
type History = { projects: LabourRecordProject[]; rows: AttendanceRow[] };

function rangeDates(from: string, to: string) {
  const count = Math.floor((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  return Array.from({ length: Math.max(0, count) }, (_, index) => shiftIsoDate(from, index));
}

function totals(rows: AttendanceRow[], from: string, to: string, assignedFrom: string) {
  const days = rangeDates(from > assignedFrom ? from : assignedFrom, to);
  const present = new Set<string>();
  const absent = new Set<string>();
  const half = new Set<string>();
  const holidays = new Set<string>();
  let halfRecords = 0;
  let base = 0;
  let ot = 0;
  let recordedFine = 0;
  let appliedFine = 0;
  for (const row of rows) {
    if (row.session === "FULL_DAY") present.add(row.date);
    else if (row.session === "ABSENT") absent.add(row.date);
    else if (row.session === "HOLIDAY") holidays.add(row.date);
    else { half.add(row.date); halfRecords++; }
    base += row.baseWagePaise;
    ot += row.overtimeWagePaise;
    recordedFine += row.fine?.recordedPaise ?? 0;
    appliedFine += row.fine?.appliedPaise ?? 0;
  }
  return [present.size, [...absent].filter(date => !present.has(date) && !half.has(date) && !holidays.has(date)).length, halfRecords, holidays.size,
    days.filter(date => !present.has(date) && !absent.has(date) && !half.has(date) && !holidays.has(date)).length,
    formatCurrencyInr(base + ot - appliedFine), formatCurrencyInr(ot), formatCurrencyInr(recordedFine)];
}

type CalendarStatus = keyof typeof statusColors;
const calendarLabels: Record<CalendarStatus, string> = {
  ...labourAttendanceLabels,
  UNMARKED: "Unmarked",
  OTHER_SITE: "Other Site",
};

function StatusLabel({ status, compact = false }: { status: CalendarStatus; compact?: boolean }) {
  return <span className={`inline-block max-w-full rounded-md py-0.5 font-medium ${compact
    ? "px-0.5 text-[9px] [overflow-wrap:anywhere] sm:px-1.5 sm:text-xs" : "px-1.5 text-xs"} ${statusColors[status]}`}>
    {calendarLabels[status]}
  </span>;
}

export function LabourAttendanceHistory({ labourId, name, initialDate, initialProjectId, today, revision, canRecordFine, onProjects, onChanged, onBusy }: {
  labourId: string; name: string; initialDate: string; initialProjectId: string; today: string; revision: number;
  canRecordFine: boolean;
  onProjects: (projects: LabourRecordProject[]) => void; onChanged: () => void; onBusy: (busy: boolean) => void;
}) {
  const [view, setView] = useState<LabourRecordView>("Monthly");
  const [anchor, setAnchor] = useState(initialDate);
  const [chosenDate, setDate] = useState(initialDate);
  const projectSelectId = useId();
  const [projectId, setProjectId] = useState(initialProjectId);
  const [snapshot, setSnapshot] = useState<{ key: string; history: History; anchor: string; view: LabourRecordView }>();
  const [loadError, setLoadError] = useState<{ key: string; text: string }>();
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [fineRow, setFineRow] = useState<AttendanceRow>();
  const [ot, setOt] = useState<AttendanceRow>();
  const period = labourRecordPeriod(anchor, view);
  const key = `${period.from}:${period.to}:${revision}`;
  const currentError = loadError?.key === key ? loadError.text : "";
  const loading = snapshot?.key !== key && !currentError;
  const visible = labourRecordPeriod(snapshot?.anchor ?? anchor, snapshot?.view ?? view);
  const { year, month } = parseIsoYearMonth(snapshot?.anchor ?? anchor);
  const projects = snapshot?.history.projects.filter(project => project.active) ?? [];
  const displayedProject = projects.find(project => project.id === projectId) ?? projects[0];
  const allRows = snapshot?.history.rows;
  const rows = useMemo(() => allRows?.filter(row => row.projectId === displayedProject?.id) ?? [], [allRows, displayedProject?.id]);
  const byDate = new Map(rows.map(row => [row.date, row]));
  const recordedDates = new Set(allRows?.map(row => row.date));
  const calendarStatus = (day: string): CalendarStatus =>
    byDate.get(day)?.session ?? (recordedDates.has(day) ? "OTHER_SITE" : "UNMARKED");
  const assignedAt = toLocalIsoDate(displayedProject?.assignedAt);
  const firstRecorded = rows[0]?.date;
  const assignedFrom = assignedAt && firstRecorded ? (assignedAt < firstRecorded ? assignedAt : firstRecorded)
    : assignedAt || firstRecorded || visible.from;
  const visibleTo = visible.to > today ? today : visible.to;
  const date = chosenDate >= visible.from && chosenDate <= visibleTo ? chosenDate : snapshot?.anchor ?? anchor;
  const selectedRow = byDate.get(date);
  const dateIsEligible = Boolean(displayedProject && date <= visibleTo && (date >= assignedFrom || selectedRow));
  const conflicts = allRows?.filter(row => row.date === date && row.projectId !== displayedProject?.id
    && row.session !== "ABSENT" && row.session !== "HOLIDAY") ?? [];
  const editDisabled = loading || saving || !dateIsEligible || Boolean(currentError || selectedRow?.wageLocked || !displayedProject?.canEdit);

  useEffect(() => {
    const controller = new AbortController();
    const to = period.to > today ? today : period.to;
    api<History>(`/labours/${encodeURIComponent(labourId)}/attendance-records?from=${period.from}&to=${to}`, {
      signal: controller.signal,
    }).then(history => {
      if (controller.signal.aborted) return;
      setSnapshot({ key, history, anchor, view });
      onProjects(history.projects);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoadError({ key, text: error instanceof Error ? error.message : "Could not load labour attendance." });
    });
    return () => controller.abort();
  }, [labourId, key, anchor, view, period.from, period.to, today, onProjects]);

  async function save(project: LabourRecordProject, row: AttendanceRow | undefined, change: Partial<AttendanceEntry> & { session: AttendanceEntry["session"] }) {
    if (savingRef.current || loading || currentError || row?.wageLocked || !project.canEdit) return false;
    savingRef.current = true;
    setSaving(true);
    onBusy(true);
    setSaveError("");
    try {
      await api(`/projects/${encodeURIComponent(project.id)}/attendance`, {
        method: "POST", body: JSON.stringify({ date, entries: [{ labourId, notes: row?.notes ?? "", ...change }] }),
      });
      onChanged();
      return true;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save attendance.");
      if (ot) throw error;
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
      onBusy(false);
    }
  }

  function browse(nextView: LabourRecordView, nextAnchor: string) {
    if (savingRef.current) return;
    setView(nextView);
    setAnchor(nextAnchor);
    setSaveError("");
  }

  function select(date: string) {
    setDate(date);
    setSaveError("");
  }

  const navigationBusy = saving || Boolean(ot || fineRow);
  const calendarBusy = loading || navigationBusy || Boolean(currentError);
  const cellClass = "flex min-h-14 min-w-0 flex-col items-center gap-1 rounded-md border border-slate-200 px-0.5 py-1 text-xs sm:px-1";
  const eligibleDate = (day: string) => Boolean(displayedProject && day <= today && (day >= assignedFrom || byDate.has(day)));

  return <section aria-label="Labour attendance history" className="flex min-h-0 flex-1 flex-col">
    <div className="relative flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 pb-3 pt-4 sm:px-6">
      <div role="tablist" aria-label="Labour attendance period" className="flex flex-wrap gap-1 border-b border-slate-200">
        {views.map(option => <button key={option} type="button" role="tab" aria-selected={view === option}
          className="border-b-2 border-transparent px-3 py-2 text-sm font-medium text-slate-600 transition-colors aria-selected:border-blue-600 aria-selected:text-blue-700"
          disabled={navigationBusy} onClick={() => browse(option, anchor)}>{option}</button>)}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-32 max-w-52 flex-1 sm:w-44 sm:flex-none [&>button]:h-8">
          <label htmlFor={projectSelectId} className="sr-only">Attendance project</label>
          <ModernSelect id={projectSelectId} value={displayedProject?.id ?? ""} disabled={navigationBusy || !projects.length}
            options={projects.map(project => ({ value: project.id, label: project.name }))} placeholder="Select Project"
            onChange={id => { setProjectId(id); setSaveError(""); }} />
        </div>
        <div className="grid w-full grid-cols-[2rem_minmax(0,1fr)_2rem] items-center gap-2 sm:w-56">
          <Button variant="secondary" className="h-8 w-8 px-0" disabled={navigationBusy || period.from <= "2000-01-01"}
            aria-label="Previous attendance period" onClick={() => browse(view, shiftLabourRecordPeriod(anchor, view, -1))}><ChevronLeft size={16} /></Button>
          <span className="truncate text-center text-xs font-medium sm:text-sm" title={visible.label}>{visible.label}</span>
          <Button variant="secondary" className="h-8 w-8 px-0" disabled={navigationBusy || period.to >= today}
            aria-label="Next attendance period" onClick={() => browse(view, shiftLabourRecordPeriod(anchor, view, 1))}><ChevronRight size={16} /></Button>
        </div>
      </div>
      <div className={`pointer-events-none absolute inset-x-5 bottom-0 h-px bg-blue-400 transition-opacity sm:inset-x-6 ${loading ? "opacity-100" : "opacity-0"}`}>
        {loading && <span role="status" className="sr-only">Loading attendance history…</span>}
      </div>
    </div>
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 pb-4 [scrollbar-gutter:stable] sm:px-6" aria-busy={loading}>
      {saving && <span role="status" className="sr-only">Saving attendance…</span>}
      {currentError && <ErrorNotice message={currentError} />}
      {saveError && <ErrorNotice message={saveError} />}
      {snapshot && !displayedProject && <p className="text-sm text-slate-600">No authorized assigned projects.</p>}
      {snapshot && displayedProject && <>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
          {totals(rows, visible.from, visibleTo, assignedFrom).map((value, index) => <div key={metrics[index]} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
            <dt className="flex items-center justify-between gap-1 text-xs text-slate-600"><span>{metrics[index]}</span>
              {metrics[index] === "Total Fines" && <AppliedFineTooltip label="Applied wage deductions" amount={rows.reduce((sum, row) => sum + (row.fine?.appliedPaise ?? 0), 0)} />}
            </dt><dd className="font-semibold tabular-nums">{value}</dd>
          </div>)}
        </dl>
        {dateIsEligible && <section aria-label="Selected labour attendance date" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-slate-200 p-2">
          <h3 className="text-sm font-semibold">{formatRangeDisplayDate(date)}</h3>
          <div className="flex flex-wrap items-center gap-2">
            <LabourAttendanceButtons status={selectedRow?.session ?? null} disabled={editDisabled || (selectedRow?.session === "HOLIDAY" && selectedRow.baseWagePaise > 0)}
              conflicts={{ FULL_DAY: conflicts.length > 0, HALF_DAY_MORNING: conflicts.some(row => row.session !== "HALF_DAY_AFTERNOON"),
                HALF_DAY_AFTERNOON: conflicts.some(row => row.session !== "HALF_DAY_MORNING") }}
              onChange={status => void save(displayedProject, selectedRow, { session: selectedRow?.session === status ? "UNMARKED" : status })} />
            <button type="button" className={labourPillClass(Boolean(selectedRow?.overtimeWagePaise))}
              aria-pressed={Boolean(selectedRow?.overtimeWagePaise)} disabled={editDisabled || !selectedRow || selectedRow.session === "ABSENT"}
              onClick={() => setOt(selectedRow)}>OT</button>
            <button type="button" className={labourPillClass(Boolean(selectedRow?.fine))} aria-pressed={Boolean(selectedRow?.fine)}
              disabled={editDisabled || !canRecordFine || !selectedRow}
              onClick={() => setFineRow(selectedRow)}>Fine</button>
            {Boolean(selectedRow?.wageLocked) && <WageLockIcon />}
          </div>
        </section>}
        {snapshot.view === "Monthly" && <div aria-label="Monthly labour attendance calendar" className="grid grid-cols-7 gap-1">
          {weekdays.map(day => <span key={day} className="py-1 text-center text-xs font-medium text-slate-600">{day}</span>)}
          {buildCalendarMonthGrid(year, month).map(cell => {
            if (!cell.inCurrentMonth) return <div key={cell.isoDate} aria-hidden="true" />;
            const row = byDate.get(cell.isoDate);
            const status = calendarStatus(cell.isoDate);
            return eligibleDate(cell.isoDate)
              ? <button key={cell.isoDate} type="button" disabled={calendarBusy} aria-pressed={date === cell.isoDate}
                  aria-label={`${formatRangeDisplayDate(cell.isoDate)}, ${calendarLabels[status]}`}
                  className={`${cellClass} relative hover:border-blue-400 aria-pressed:border-blue-600 aria-pressed:ring-1 aria-pressed:ring-blue-600`}
                  onClick={() => select(cell.isoDate)}>
                  {Boolean(row?.wageLocked) && <WageLockIcon className="absolute right-1 top-1" />}
                  <span className="font-semibold">{cell.dayOfMonth}</span><StatusLabel status={status} compact />
                </button>
              : <div key={cell.isoDate} className={`${cellClass} bg-slate-50 text-slate-400`}>
                  {cell.dayOfMonth}
                  {status === "OTHER_SITE" && <StatusLabel status={status} compact />}
                </div>;
          })}
        </div>}
        {snapshot.view === "Weekly" && <div aria-label="Weekly labour attendance" className="divide-y divide-slate-200">
          {rangeDates(visible.from, visible.to).map(day => {
            const row = byDate.get(day);
            const eligible = eligibleDate(day);
            const status = calendarStatus(day);
            return <div key={day} className="grid grid-cols-[1fr_auto] items-center gap-2 py-2 text-xs sm:text-sm">
              {eligible ? <button type="button" disabled={calendarBusy} aria-pressed={date === day}
                className="relative w-full text-left font-medium text-blue-700 hover:underline" onClick={() => select(day)}>
                {formatRangeDisplayDate(day)}
                {Boolean(row?.wageLocked) && <WageLockIcon className="absolute right-1 top-0" />}
              </button> : <span className="text-slate-500">{formatRangeDisplayDate(day)}</span>}
              {(eligible || status === "OTHER_SITE") && <StatusLabel status={status} />}
            </div>;
          })}
        </div>}
        {snapshot.view === "Yearly" && <div className="overflow-x-auto"><table className="w-full min-w-[36rem] text-left text-xs">
          <thead className="bg-slate-50"><tr><th className="p-2">Month</th>{metrics.map(metric => <th key={metric} className="p-2 text-right">{metric}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{Array.from({ length: 12 }, (_, index) => {
            const start = formatDateIso(year, index + 1, 1);
            const monthPeriod = labourRecordPeriod(start, "Monthly");
            return <tr key={start}><th className="whitespace-nowrap p-2"><button type="button" className="text-blue-700 enabled:hover:underline disabled:opacity-50"
              disabled={loading || saving || start > today || Boolean(currentError)} onClick={() => browse("Monthly", start)}>{formatCalendarMonthYear(year, index)}</button></th>
              {totals(rows.filter(row => row.date.startsWith(start.slice(0, 7))), start, monthPeriod.to > today ? today : monthPeriod.to, assignedFrom)
                .map((value, position) => <td key={metrics[position]} className="p-2 text-right tabular-nums">{value}</td>)}
            </tr>;
          })}</tbody>
        </table></div>}
      </>}
    </div>
    {fineRow && <LabourFineDialog name={name} date={fineRow.date} projectId={fineRow.projectId}
      attendanceId={fineRow.id} fine={fineRow.fine ?? null} onClose={() => setFineRow(undefined)}
      onBusy={onBusy} onSaved={fine => {
        setFineRow(current => current ? { ...current, fine } : current);
        onChanged();
      }} />}
    {ot && displayedProject && <LabourOvertimeDialog name={name} date={ot.date} overtime={ot} locked={Boolean(ot.wageLocked)}
      onClose={() => setOt(undefined)}
      onSave={(multiplier, fixed) => save(displayedProject, ot, {
        session: ot.session, overtimeFixedPaise: fixed, overtimeMultiplier: multiplier,
      })} />}

  </section>;
}
