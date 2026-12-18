import { ChevronLeft, ChevronRight, ImageOff, Lock, Maximize2, Pencil } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { attendanceFineReasonLabels, formatCurrencyInr, getKolkataTodayIso, rupeesToPaise, type BusinessPayrollAttendance, type ApprovedAttendanceFine, type AttendanceFine, type EmployeeOvertimeResult, type EmployeeGeofenceAttempt, type EmployeeGeofencePunch, type EmployeeGeofenceResult, type EmployeeGeofenceResults } from "@tavattam/shared";
import { api, API_URL } from "../../lib/api";
import { buildCalendarMonthGrid, formatCalendarMonthYear, formatDate, formatDateTime, formatRangeDisplayDate, shiftCalendarMonth } from "../../lib/dates";
import { Button, Dialog, ErrorNotice, Input } from "../ui";
import { DailyAttendanceAdjustmentDialog, type DailyAttendanceAdjustment } from "./DailyAttendanceAdjustmentDialog";
import { EmployeeOvertimeReviewDialog } from "./EmployeeOvertimeReviewDialog";
import { shiftTrackingDate } from "./liveTrackingModel";

type Punches = { checkIn: string | null; checkOut: string | null };
type Stage = keyof Punches;
type Evidence = { photo: boolean };
type AttendancePhoto = { src: string; label: string };
type Metrics = { status: string; grossMinutes: number | null; netMinutes: number; excludedMinutes: number | null;
  lateMinutes: number; earlyMinutes: number; overtime?: EmployeeOvertimeResult };
type OvertimeSession = { id: string; revision: string; startedAt: string; endedAt: string | null; minutes: number | null; missingCheckout: boolean };

type Log = Punches & Metrics & {
  id: string | null;
  employee: { fullName: string; designation: string };
  original: Punches;
  evidence: Record<Stage, Evidence>;
  geofence?: EmployeeGeofenceResults;
  history: { id: string; actor: string; reason: string; createdAt: string; previousStatus: string; status: string;
    correction?: { previous: Punches; current: Punches; entered: Record<Stage, boolean> } }[];
  fines: AttendanceFine[];
  overtimeSessions?: OvertimeSession[];
  regularOvertime?: { earlyMinutes: number; lateMinutes: number };
  canEditOvertimeSessions?: boolean;
  overtimeOverride?: number | null;
  fineOverrides?: Partial<Record<AttendanceFine["reason"], AttendanceFine | null>>;
  approvedFines: Partial<Record<AttendanceFine["reason"], ApprovedAttendanceFine>>;
  canApproveFines: boolean;
  canConfirmNoShow: boolean;
  revision: string | null;
  canCorrect: boolean;
  active?: boolean;
  lock: { attendance: boolean; payroll: string | null };
};
type Period = {
  locked: boolean;
  payrollProtected: boolean;
  canManageLock: boolean;
  joiningDate: string | null;
  settledDates: string[];
  records: (Punches & { date: string; status: string; netMinutes: number; automated: boolean })[];
  history: { action: "LOCK" | "UNLOCK"; actor: string; reason: string; createdAt: string }[];
};

export function attendanceStatusLabel(status: string) {
  return status.toLowerCase().replaceAll("_", " ").replace(/^./, (character) => character.toUpperCase());
}

const indiaDateTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
function timestampInput(value: string | null) {
  return value ? indiaDateTime.format(new Date(value)).replace(" ", "T") : "";
}
function evidenceTime(value: string | null) {
  if (!value) return "No timestamp recorded";
  const fraction = /\.([0-9]*[1-9][0-9]*)Z$/.exec(value)?.[1];
  return `${timestampInput(value).replace("T", " ")}${fraction ? `.${fraction}` : ""} IST`;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : "Attendance could not be loaded or saved.";
const stages = [
  { name: "IN", label: "Check In", key: "checkIn", path: "check-in" },
  { name: "OUT", label: "Check Out", key: "checkOut", path: "check-out" },
] as const;

const verificationLabels: Record<EmployeeGeofenceResult["status"], string> = {
  INSIDE: "Verified",
  EXEMPT: "Location exempt",
  OUTSIDE_WARNING: "Outside workplace",
  REVIEW_REQUIRED: "Review required",
  RESTRICTED: "Restricted",
  UNAVAILABLE: "Location unavailable",
  LOW_ACCURACY: "Location not verified",
  UNCERTAIN: "Location not verified",
  NO_PERMITTED_LOCATION: "No authorized workplace",
};

const indiaTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true,
});

function punchTime(value: string, attendanceDate: string) {
  const time = indiaTime.format(new Date(value));
  const localDate = timestampInput(value).slice(0, 10);
  return localDate === attendanceDate ? time : `${time} · ${formatRangeDisplayDate(localDate)}`;
}

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return hours ? `${hours}h${remainder ? ` ${remainder}m` : ""}` : `${remainder}m`;
}

function PunchEvidence({ src, label, onEnlarge }: { src?: string; label: string; onEnlarge: (photo: AttendancePhoto) => void }) {
  const [photoUnavailable, setPhotoUnavailable] = useState(false);
  if (!src || photoUnavailable) return (
    <div className="flex h-28 flex-col items-center justify-center gap-1.5 rounded-lg bg-slate-50 text-xs text-slate-600">
      <ImageOff size={19} aria-hidden="true" />
      {photoUnavailable ? "Photo unavailable" : "No photo recorded"}
    </div>
  );

  return (
    <button type="button" className="group relative flex h-28 w-full items-center justify-center rounded-lg bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600"
      aria-label={`Enlarge ${label} photo`} onClick={() => onEnlarge({ src, label })}>
      <img className="h-full max-w-full rounded-lg object-contain" src={src} alt={`${label} attendance photo`}
        onError={() => setPhotoUnavailable(true)} />
      <Maximize2 size={16} aria-hidden="true" className="absolute right-2 bottom-2 rounded bg-white p-0.5 text-blue-700 shadow-sm" />
    </button>
  );
}

type DailyEvidence = {
  blocked?: EmployeeGeofenceAttempt;
  onReview?: (stage: EmployeeGeofencePunch, result: EmployeeGeofenceResult) => void;
  onWorkedTime?: () => void;
};

export type AttendanceLogSection = "punches" | "overtime" | "fine";

export function AutomatedAttendanceLog({ employeeId, date: initialDate, onClose, onSaved, back, dailyEvidence, embedded, onDateChange, onBusy, editOnly }: {
  employeeId: string; date: string; onClose: () => void; onSaved: (notice?: string) => void; back?: () => void;
  dailyEvidence?: DailyEvidence;
  editOnly?: AttendanceLogSection;
  embedded?: boolean; onDateChange?: (date: string) => void; onBusy?: (busy: boolean) => void;
}) {
  const [selection, setSelection] = useState({ employeeId, initialDate, date: initialDate });
  const date = !onDateChange && selection.employeeId === employeeId && selection.initialDate === initialDate ? selection.date : initialDate;
  const [log, setLog] = useState<Log | null>(null);
  const [photo, setPhoto] = useState<AttendancePhoto | null>(null);
  const [editor, setEditor] = useState<AttendanceLogSection>();
  const [sessionEditor, setSessionEditor] = useState<{ id?: string; revision?: string; start: string; end: string; reason: string }>();
  const [reviewingOvertime, setReviewingOvertime] = useState(false);
  const [review, setReview] = useState<{ fine?: AttendanceFine }>();
  const activeEditor = editor ?? editOnly;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const today = getKolkataTodayIso();
  const path = `/employee-attendance/daily/${encodeURIComponent(employeeId)}/${date}`;

  useEffect(() => {
    let current = true;
    setLog(null);
    setPhoto(null);
    setSessionEditor(undefined);
    setReviewingOvertime(false);
    setError("");
    api<Log>(`${path}/log`).then((data) => {
      if (!current) return;
      setLog(data);
    }).catch((error) => { if (current) setError(errorText(error)); });
    return () => { current = false; };
  }, [path, reload]);

  function editOvertimeSession(session?: OvertimeSession) {
    const localTime = (value?: string | null) => value
      ? new Date(Date.parse(value) + 330 * 60_000).toISOString().slice(0, 19) : "";
    setSessionEditor({
      id: session?.id, revision: session?.revision,
      start: localTime(session?.startedAt ?? log?.checkOut), end: localTime(session?.endedAt), reason: "",
    });
    setError("");
  }

  async function saveOvertimeSession(event: FormEvent) {
    event.preventDefault();
    if (!sessionEditor || busy) return;
    const toTimestamp = (value: string) => new Date(`${value}+05:30`).toISOString();
    setBusy(true);
    setError("");
    onBusy?.(true);
    try {
      await api(`${path}/overtime-sessions`, { method: "PATCH", body: JSON.stringify({
        ...sessionEditor, start: toTimestamp(sessionEditor.start), end: toTimestamp(sessionEditor.end),
      }) });
      setSessionEditor(undefined);
      setNotice("Overtime session saved.");
      setReload((value) => value + 1);
      onSaved("Overtime session saved.");
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }

  function closeEditor() {
    setReviewingOvertime(false);
    if (editOnly) onClose();
    else setEditor(undefined);
  }

  function adjustmentSaved(message = "Attendance adjustment saved.") {
    onSaved(message);
    closeEditor();
    if (!editOnly) {
      setNotice(message);
      setReload((value) => value + 1);
    }
  }

  function adjustmentBusy(saving: boolean) {
    setBusy(saving);
    onBusy?.(saving);
  }

  function changeDate(next: string) {
    if (!next || next === date || next > today) return;
    setLog(null);
    setNotice("");
    if (onDateChange) onDateChange(next);
    else setSelection({ employeeId, initialDate, date: next });
  }

  async function submitReview(action: "no-show" | "fine-approval", event: FormEvent<HTMLFormElement>, fine?: AttendanceFine) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    setBusy(true);
    onBusy?.(true);
    setError("");
    try {
      const reviewNote = String(values.get("reviewNote") ?? "").trim();
      let input: object = { reason: reviewNote };
      if (fine) {
        const cleared = log?.approvedFines[fine.reason];
        const readPaise = (name: string) => rupeesToPaise(String(values.get(name) ?? "0"));
        input = { reason: fine.reason, reviewNote, expectedRevision: log?.revision,
          excludesExistingDeductions: values.get("excludesExistingDeductions") ? true : undefined,
          clearance: cleared ? null : {
            clearanceReference: values.get("clearanceReference"),
            clearedOn: values.get("clearedOn"), recoverBy: values.get("recoverBy"),
            amountPaise: readPaise("amount"), maximumFinePaise: readPaise("limit"),
            statutoryWagesPaise: readPaise("wages"), otherDeductionsPaise: readPaise("deductions"),
          },
        };
      }
      const result = await api<{ payrollSync?: { synced: boolean } }>(`${path}/${action}`, {
        method: "POST", body: JSON.stringify(input),
      });
      const message = result.payrollSync?.synced === false ? "Attendance saved. Payroll refresh is pending." : "Attendance review saved.";
      setNotice(message);
      setReview(undefined);
      onSaved(message);
      setReload((value) => value + 1);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }

  const canReviewLocation = log && date === initialDate && !log.lock.attendance && !log.lock.payroll && dailyEvidence?.onReview;
  const canCorrectWorkedTime = log && date === initialDate && !log.lock.attendance && !log.lock.payroll && dailyEvidence?.onWorkedTime;

  const content = photo ? (
        <div className="space-y-4">
          <img className="mx-auto max-h-[65dvh] w-full rounded-lg object-contain" src={photo.src} alt={`${photo.label} attendance photo`} />
          <div className="flex justify-end"><Button type="button" autoFocus onClick={() => setPhoto(null)}>Back to log</Button></div>
        </div>
      ) : <>
        <div className={embedded ? "space-y-4" : "max-h-[69dvh] space-y-4 overflow-y-auto px-1 pb-1"}>
          <div className={`flex flex-wrap items-center gap-2 ${embedded ? "justify-end" : "justify-between"}`}>
            {!embedded && <div>
              {log && <>
                <h3 className="text-lg font-semibold text-slate-900">{log.employee.fullName}</h3>
                {log.employee.designation && <p className="text-sm text-slate-600">{log.employee.designation}</p>}
              </>}
            </div>}
            <div className="flex items-center gap-1.5">
              <Button type="button" variant="secondary" className="size-8 px-0" aria-label="Previous attendance date"
                disabled={busy || date <= "0001-01-01"} onClick={() => changeDate(shiftTrackingDate(date, -1))}><ChevronLeft size={15} /></Button>
              <Input type="date" aria-label="Attendance date" className="w-auto max-w-full" value={date}
                max={today} disabled={busy} onChange={(event) => changeDate(event.target.value)} />
              <Button type="button" variant="secondary" className="size-8 px-0" aria-label="Next attendance date"
                disabled={busy || date >= today} onClick={() => changeDate(shiftTrackingDate(date, 1))}><ChevronRight size={15} /></Button>
            </div>
          </div>
          {error && <ErrorNotice message={error} />}
          {error && !log && <Button type="button" variant="secondary" disabled={busy} onClick={() => setReload((value) => value + 1)}>Reload log</Button>}
          {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
          {!log && !error && <p role="status" className="text-sm text-slate-600">Loading attendance log…</p>}
          {log && <>
            <div className="grid grid-cols-2 gap-2 sm:gap-3">
              {stages.map(({ label, key, path }) => {
                const original = log.original[key];
                const current = log[key];
                const verification = log.geofence?.[key];
                const blocked = date === initialDate && dailyEvidence?.blocked?.stage === key ? dailyEvidence.blocked.result : undefined;
                const result = verification ?? blocked;
                const pendingReview = [verification, blocked].find((item) => item?.status === "REVIEW_REQUIRED" && !item.review);
                const src = log.id && log.evidence[key].photo
                  ? `${API_URL}/api/employee-attendance/records/${encodeURIComponent(log.id)}/${path}/photo` : undefined;

                return (
                  <section key={key} aria-label={label} className="min-w-0 space-y-2 rounded-xl border border-blue-100 bg-white p-2 sm:p-3">
                    <h4 className="font-semibold text-blue-900">{label}</h4>
                    <PunchEvidence key={src ?? key} src={src} label={label} onEnlarge={setPhoto} />
                    <div>
                      <p className="text-sm font-semibold tabular-nums text-slate-900 sm:text-base">{current ? punchTime(current, date) : "No punch recorded"}</p>
                      {original && original !== current && <p className="text-xs text-slate-600">Original {punchTime(original, date)}</p>}
                      {!original && current && <p className="text-xs text-slate-600">Entered by admin</p>}
                    </div>
                    <p className="break-words text-sm text-slate-600">{result?.location?.name || "Address unavailable"}</p>
                    <p className="text-xs">
                      <span className="inline-block rounded-full bg-blue-50 px-2 py-1 font-medium text-blue-800">
                        {result?.review ? "Reviewed" : result ? verificationLabels[result.status] : "Verification unavailable"}
                      </span>
                    </p>
                    {canReviewLocation && pendingReview && (
                      <Button type="button" variant="secondary" disabled={busy} onClick={() => canReviewLocation(key, pendingReview)}>Review location</Button>
                    )}
                  </section>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {([
                ["punches", "Punch times"], ["overtime", "Overtime"], ["fine", "Fine"],
              ] as const).map(([kind, label]) => <button key={kind} type="button" title={`Edit ${label.toLowerCase()}`}
                aria-label={`Edit ${label.toLowerCase()}`} disabled={busy || !log.canCorrect || (kind !== "punches" && !log.checkOut)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2 py-1 text-blue-700 disabled:opacity-50"
                onClick={() => setEditor(kind)}><Pencil size={13} aria-hidden="true" />{label}</button>)}
            </div>
            {log.overtimeSessions && (
              <section className="space-y-2 rounded-lg border border-blue-100 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-semibold text-slate-900">Overtime</h4>
                  {log.canEditOvertimeSessions && !sessionEditor && (
                    <Button type="button" variant="secondary" className="h-8" disabled={busy} onClick={() => editOvertimeSession()}>
                      Add OT Session
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
                  {Boolean(log.regularOvertime?.earlyMinutes) && <span>Early OT · {duration(log.regularOvertime!.earlyMinutes)}</span>}
                  {Boolean(log.regularOvertime?.lateMinutes) && <span>Late OT · {duration(log.regularOvertime!.lateMinutes)}</span>}
                  <span className="font-semibold">Total eligible OT · {duration(log.overtime?.eligibleMinutes ?? 0)}</span>
                </div>
                {log.overtimeSessions.map((session) => (
                  <div key={session.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-2 text-xs">
                    <span>Start {punchTime(session.startedAt, date)} · {session.endedAt ? `End ${punchTime(session.endedAt, date)}` :
                      session.missingCheckout ? "Missing end time" : "Active"}
                      {session.minutes !== null && ` · ${duration(session.minutes)}`}</span>
                    {log.canEditOvertimeSessions && <button type="button" title="Edit OT session" aria-label="Edit OT session"
                      className="rounded p-1 text-blue-700 hover:bg-blue-50" disabled={busy}
                      onClick={() => editOvertimeSession(session)}><Pencil size={14} /></button>}
                  </div>
                ))}
                {sessionEditor && (
                  <form className="space-y-2 rounded bg-slate-50 p-2" onSubmit={(event) => void saveOvertimeSession(event)}>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {(["start", "end"] as const).map((field) => <label key={field} className="min-w-0 text-xs">
                        {field === "start" ? "Start time" : "End time"}
                        <Input type="datetime-local" step={1} required value={sessionEditor[field]}
                          onChange={(event) => setSessionEditor({ ...sessionEditor, [field]: event.target.value })} />
                      </label>)}
                    </div>
                    <Input aria-label="Correction reason" placeholder="Correction reason" required minLength={3} maxLength={300}
                      value={sessionEditor.reason} onChange={(event) => setSessionEditor({ ...sessionEditor, reason: event.target.value })} />
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="secondary" disabled={busy} onClick={() => setSessionEditor(undefined)}>Cancel</Button>
                      <Button type="submit" disabled={busy || sessionEditor.reason.trim().length < 3}>Save</Button>
                    </div>
                  </form>
                )}
              </section>
            )}
            <dl className="grid grid-cols-3 gap-2">
              {[
                { label: "Working Hours", value: log.grossMinutes !== null || log.netMinutes > 0 ? duration(log.netMinutes) : "—" },
                { label: "Break Duration", value: "—" },
                { label: "Attendance Status", value: attendanceStatusLabel(log.status) },
              ].map(({ label, value }) => (
                <div key={label} className="min-w-0 rounded-lg bg-blue-50 px-2 py-2.5 text-center sm:px-3">
                  <dt className="text-xs text-blue-800">{label}</dt>
                  <dd className="mt-1 break-words text-sm font-semibold text-slate-900">{value}</dd>
                </div>
              ))}
            </dl>
            {(log.lock.payroll || log.lock.attendance) && <p className="text-xs font-medium text-slate-600">
              {log.lock.payroll ? "Payroll protected" : "Attendance locked"}
            </p>}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {canCorrectWorkedTime && <Button type="button" variant="secondary" disabled={busy} onClick={canCorrectWorkedTime}>Correct worked time</Button>}
              {log.canConfirmNoShow && <Button type="button" variant="secondary" disabled={busy} onClick={() => setReview({})}>Confirm no-show</Button>}
            </div>
            {log.fines.length > 0 && <ul className="space-y-1 text-xs text-slate-600">
              {log.fines.map((fine) => <li key={fine.reason}>
                {attendanceFineReasonLabels[fine.reason]} · {fine.minutes} min
                {fine.fixedAmountPaise != null && ` · ${formatCurrencyInr(fine.fixedAmountPaise)}`}
                {fine.leaveDays != null && ` · ${fine.leaveDays} leave days`}
                {log.approvedFines[fine.reason] && " · Approved"}
                {log.canApproveFines && fine.deduction === "FIXED" && (
                  <button type="button" className="ml-2 text-blue-700 hover:underline" disabled={busy} onClick={() => setReview({ fine })}>
                    {log.approvedFines[fine.reason] ? "Revoke approval" : "Review fine"}
                  </button>
                )}
              </li>)}
            </ul>}
            {log.history.length > 0 && <details className="space-y-2 border-t pt-3 text-sm">
              <summary className="cursor-pointer font-medium text-blue-700">Correction history</summary>
              {log.history.map((event) => (
                <div key={event.id} className="rounded border p-3">
                  <div className="font-medium">{event.actor} · {formatDateTime(event.createdAt)}</div>
                  <p>{event.reason}</p>
                  <p>{attendanceStatusLabel(event.previousStatus ?? "UNMARKED")} → {attendanceStatusLabel(event.status)}</p>
                  {event.correction && stages.map(({ name, key }) => (
                    <p key={key}>{name} {evidenceTime(event.correction!.previous[key])} → {evidenceTime(event.correction!.current[key])}
                      {event.correction!.entered[key] ? " · Admin-entered" : ""}</p>
                  ))}
                </div>
              ))}
            </details>}
          </>}
        </div>
        <footer className="mt-4 flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
          {back && <Button type="button" variant="secondary" onClick={back} disabled={busy}>Back to month</Button>}
          <Button type="button" onClick={onClose} disabled={busy}>Done</Button>
        </footer>
      </>;
  let editDialog;
  if (activeEditor && !log) {
    editDialog = <Dialog open title="Attendance adjustment" onClose={closeEditor} className="w-[min(28rem,calc(100%-1rem))]">
      {error ? <ErrorNotice message={error} /> : <p role="status">Loading attendance…</p>}
      <div className="mt-3 flex justify-end"><Button type="button" variant="secondary" onClick={closeEditor}>Cancel</Button></div>
    </Dialog>;
  } else if (activeEditor && log) {
    const canEdit = log.canCorrect && (activeEditor === "punches" || Boolean(log.checkOut));
    const lockedMessage = log.lock.payroll ? "Payroll protected." : log.lock.attendance ? "Attendance locked."
      : log.active ? "Attendance session is still active."
        : !log.canCorrect ? "Attendance corrections are unavailable for this date or access level."
          : !canEdit ? "This adjustment requires a recorded checkout." : undefined;
    const entry: DailyAttendanceAdjustment = activeEditor === "punches"
      ? { kind: "punches", checkIn: log.checkIn, checkOut: log.checkOut, expectedRevision: log.revision }
      : activeEditor === "overtime" ? { kind: "overtime", minutes: log.overtime?.actualMinutes ?? 0, overtime: log.overtime,
          override: log.overtimeOverride ?? null, expectedRevision: log.revision }
        : { kind: "fine", fines: log.fines, overrides: log.fineOverrides, expectedRevision: log.revision };
    const canReviewOvertime = activeEditor === "overtime" && canEdit && log.id && log.overtime?.status === "PENDING";
    editDialog = reviewingOvertime && canReviewOvertime && log.id && log.overtime ? (
      <EmployeeOvertimeReviewDialog attendanceId={log.id} fullName={log.employee.fullName} overtime={log.overtime}
        onBusy={adjustmentBusy} onClose={() => setReviewingOvertime(false)} onReviewed={() => adjustmentSaved("Overtime review saved.")} />
    ) : (
      <DailyAttendanceAdjustmentDialog key={activeEditor} compact entry={entry} employeeId={employeeId}
        fullName={log.employee.fullName} date={date} canEdit={canEdit} lockedMessage={lockedMessage}
        onBusy={adjustmentBusy} onClose={closeEditor} onSaved={adjustmentSaved}
        onReview={canReviewOvertime ? () => setReviewingOvertime(true) : undefined} />
    );
  }

  const fine = review?.fine;
  return <>
    {!editOnly && (embedded ? content : (
      <Dialog open title={photo ? `${photo.label} photo` : "Attendance Log"} className="w-[min(44rem,calc(100%-1rem))]"
        onClose={() => photo ? setPhoto(null) : !busy && onClose()}>
        {content}
      </Dialog>
    ))}
    {editDialog}
    {review && log && <Dialog open title={fine ? "Review fine" : "Confirm no-show"} onClose={() => !busy && setReview(undefined)}>
      {error && <ErrorNotice message={error} />}
      {fine ? (
      <form className="grid gap-2 sm:grid-cols-2" onSubmit={(event) => void submitReview("fine-approval", event, fine)}>
        {!log.approvedFines[fine.reason] && <>
          <label>Clearance reference<Input name="clearanceReference" required minLength={3} maxLength={160} disabled={busy} /></label>
          <label>Approved amount (₹)<Input name="amount" type="number" required min="0.01" step="0.01"
            max={(fine.fixedAmountPaise ?? 0) / 100} defaultValue={(fine.fixedAmountPaise ?? 0) / 100} disabled={busy} /></label>
          <label>Clearance limit (₹)<Input name="limit" type="number" required min="0.01" step="0.01" disabled={busy} /></label>
          <label>Cleared wage basis (₹)<Input name="wages" type="number" required min="0.01" step="0.01" disabled={busy} /></label>
          <label>Other documented deductions (₹)<Input name="deductions" type="number" required min="0" step="0.01" disabled={busy} /></label>
          <label>Cleared on<Input name="clearedOn" type="date" required min={date} disabled={busy} /></label>
          <label>Recover by<Input name="recoverBy" type="date" required min={date} disabled={busy} /></label>
          <label className="flex items-start gap-2 sm:col-span-2"><input type="checkbox" name="excludesExistingDeductions"
            required disabled={busy} />This incident is separate from existing salary deductions.</label>
        </>}
        <label>Review note<Input name="reviewNote" required minLength={3} maxLength={350} disabled={busy} /></label>
        <Button type="submit" disabled={busy}>{log.approvedFines[fine.reason] ? "Revoke approval" : "Approve documented fine"}</Button>
      </form>
      ) : (
        <form className="space-y-2" onSubmit={(event) => void submitReview("no-show", event)}>
          <label className="block">Confirmation reason<Input name="reviewNote" required minLength={3} maxLength={350} disabled={busy} /></label>
          <Button type="submit" disabled={busy}>Confirm absence</Button>
        </form>
      )}
    </Dialog>}
  </>;
}

export function AutomatedAttendancePeriod({ employeeId, name, period, onClose, onSaved, onLog, onPeriodChange, embedded, onBusy, payrollCalendar }: {
  employeeId: string; name: string; period: string; onClose: () => void; onSaved: () => void; onLog: (date: string) => void;
  onPeriodChange?: (period: string) => void;
  embedded?: boolean; onBusy?: (busy: boolean) => void;
  payrollCalendar?: { days: BusinessPayrollAttendance[]; finalized: boolean };
}) {
  const [attendancePeriod, setData] = useState<Period>();
  const data: Period | undefined = payrollCalendar ? {
    locked: false, payrollProtected: payrollCalendar.finalized, canManageLock: false, joiningDate: null,
    settledDates: payrollCalendar.days.filter(day => day.settled).map(day => day.date), history: [],
    records: payrollCalendar.days.map(day => ({
      date: day.date, status: day.status ?? "No record", automated: day.source === "BUSINESS",
      checkIn: null, checkOut: null, netMinutes: 0,
    })),
  } : attendancePeriod;
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const path = `/employee-attendance/periods/${encodeURIComponent(employeeId)}/${period}`;
  const calendar = Boolean(onPeriodChange);
  useEffect(() => {
    if (payrollCalendar) return;
    let current = true;
    api<Period>(calendar ? `${path}?calendar=1` : path).then((result) => { if (current) setData(result); })
      .catch((error) => { if (current) setError(errorText(error)); });
    return () => { current = false; };
  }, [path, reload, calendar, payrollCalendar]);

  async function changeLock(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    onBusy?.(true);
    setError("");
    try {
      await api(path, { method: "POST", body: JSON.stringify({ action: data?.locked ? "UNLOCK" : "LOCK", reason }) });
      setReason("");
      setReload((value) => value + 1);
      onSaved();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }

  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5)) - 1;
  const today = getKolkataTodayIso();
  const moveMonth = (direction: number) => {
    const next = shiftCalendarMonth(year, month, direction);
    onPeriodChange?.(`${next.year}-${String(next.month + 1).padStart(2, "0")}`);
  };
  const dayCount = new Date(year, month + 1, 0).getDate();
  const days = Array.from({ length: dayCount }, (_, index) => `${period}-${String(index + 1).padStart(2, "0")}`);
  const records = new Map(data?.records.map((record) => [record.date, record]));
  const settledDates = new Set(data?.settledDates);
  const content = (
      <div className={embedded ? "space-y-4 text-sm" : "max-h-[72dvh] space-y-4 overflow-y-auto px-1 text-sm"}>
        {onPeriodChange && <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="secondary" aria-label="Previous attendance month" disabled={busy || period <= "2000-01"}
            onClick={() => moveMonth(-1)}><ChevronLeft size={16} /></Button>
          <span className="font-semibold">{formatCalendarMonthYear(year, month)}</span>
          <Button type="button" variant="secondary" aria-label="Next attendance month" disabled={busy || period >= today.slice(0, 7)}
            onClick={() => moveMonth(1)}><ChevronRight size={16} /></Button>
        </div>}
        {error && <ErrorNotice message={error} />}
        {!data && !error && <p role="status">Loading attendance period…</p>}
        {data && <>
          {!calendar && <p className="font-semibold">{data.payrollProtected ? "Payroll or salary settlement protected" : data.locked ? "Attendance locked" : "Attendance unlocked"}</p>}
          {!calendar && data.canManageLock && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void changeLock(event)}>
            <label>{data.locked ? "Unlock reason" : "Lock note (optional)"}<Input value={reason} onChange={(event) => setReason(event.target.value)}
              disabled={busy} required={data.locked} minLength={data.locked ? 3 : undefined} maxLength={350} /></label>
            <Button type="submit" disabled={busy || (data.locked && reason.trim().length < 3)}>{data.locked ? "Unlock period" : "Lock period"}</Button>
          </form>}
          {data.history.length > 0 && <section className="space-y-1"><h3 className="font-semibold">Lock history</h3>
            {data.history.map((event, index) => <p key={index}>{event.action === "LOCK" ? "Locked" : "Unlocked"} · {event.actor} · {formatDateTime(event.createdAt)}{event.reason ? ` · ${event.reason}` : ""}</p>)}
          </section>}
          {onPeriodChange ? (
            <div className="grid grid-cols-7 gap-1" aria-label="Monthly attendance">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) =>
                <span className="py-1 text-center text-xs text-slate-500" key={day}>{day}</span>)}
              {buildCalendarMonthGrid(year, month).map((cell) => {
                if (!cell.inCurrentMonth) return <span key={cell.isoDate} className="py-2 text-center text-xs text-slate-300">{cell.dayOfMonth}</span>;
                const record = records.get(cell.isoDate);
                const label = record ? attendanceStatusLabel(record.status) : "No record";
                const inEmployment = cell.isoDate <= today && (!data.joiningDate || cell.isoDate >= data.joiningDate);
                const protection = settledDates.has(cell.isoDate) ? "Salary settled"
                  : inEmployment && data.payrollProtected && (!payrollCalendar || record) ? "Payroll protected"
                  : inEmployment && data.locked && record?.automated !== false ? "Attendance locked" : undefined;
                return <button type="button" key={cell.isoDate} className="relative flex min-h-14 min-w-0 flex-col items-center gap-1 rounded-md border border-slate-200 px-0.5 py-1 text-center hover:border-blue-400 hover:bg-blue-50 disabled:hover:border-slate-200 disabled:hover:bg-transparent"
                  disabled={busy || cell.isoDate > today || (!payrollCalendar && record?.automated === false)}
                  aria-label={`${formatRangeDisplayDate(cell.isoDate)}, ${label}${protection ? `, ${protection}` : ""}`}
                  title={protection} onClick={() => onLog(cell.isoDate)}>
                  {protection && <Lock size={11} aria-hidden="true" className="absolute right-1 top-1 text-slate-500" />}
                  <span className="block font-semibold">{cell.dayOfMonth}</span>
                  <span className="max-w-full rounded-md bg-slate-100 px-0.5 py-0.5 text-[9px] font-medium text-slate-700 [overflow-wrap:anywhere] sm:px-1.5 sm:text-xs">{label}</span>
                </button>;
              })}
            </div>
          ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[37rem] text-left">
              <thead><tr>{["Date", "Attendance status", "IN (IST)", "OUT (IST)", "Net time"].map((column) => <th key={column} className="p-2">{column}</th>)}</tr></thead>
              <tbody>
                {days.map((date) => {
                  const record = records.get(date);
                  const label = record ? attendanceStatusLabel(record.status) : "No record";
                  return <tr className="border-t" key={date}>
                    <td className="p-2">{formatDate(date)}</td>
                    <td className="p-2">{record?.automated === false ? label :
                      <button type="button" className="text-blue-700 underline" aria-label={`Open attendance log for ${formatDate(date)}`}
                        onClick={() => onLog(date)}>{label}</button>}</td>
                    <td className="p-2">{record?.checkIn ? timestampInput(record.checkIn).replace("T", " ") : "—"}</td>
                    <td className="p-2">{record?.checkOut ? timestampInput(record.checkOut).replace("T", " ") : "—"}</td>
                    <td className="p-2">{record?.checkOut ? `${record.netMinutes} min` : "—"}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>)}
        </>}
      </div>
  );
  return embedded ? content : (
    <Dialog open title={onPeriodChange ? `Attendance Calendar · ${name}` : `Attendance · ${name} · ${period}`}
      className="w-[min(48rem,calc(100%-1rem))]" onClose={() => !busy && onClose()}>
      {content}
    </Dialog>
  );
}
