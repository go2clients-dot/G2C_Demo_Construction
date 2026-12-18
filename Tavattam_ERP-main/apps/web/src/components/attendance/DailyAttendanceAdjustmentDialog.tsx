import { useId, useState, type FormEvent } from "react";
import {
  attendanceFineReasons, attendanceFineReasonLabels, attendanceFineSchema, earlyDepartureDeductionLabels,
  lateDeductionLabels, latePolicyDeductionTypes, rupeesToPaise, formatCurrencyInr, type AttendanceFine, type EmployeeOvertimeResult,
} from "@tavattam/shared";
import { formatRangeDisplayDate } from "../../lib/dates";
import { api } from "../../lib/api";
import { Button, Dialog, ErrorNotice, Input } from "../ui";
import { EmployeeOvertimeDetails } from "./EmployeeOvertimeDetails";

export type DailyAttendanceAdjustment =
  | { kind: "punches"; checkIn?: string | null; checkOut?: string | null; expectedRevision?: string | null }
  | { kind: "overtime"; minutes: number; overtime?: EmployeeOvertimeResult; override?: number | null; expectedRevision?: string | null }
  | { kind: "fine"; fines: AttendanceFine[]; overrides?: Partial<Record<AttendanceFine["reason"], AttendanceFine | null>>; expectedRevision?: string | null };

const indiaDateTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const exactIndiaDateTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
function punchInput(value: string | null | undefined, exact = false) {
  return value ? (exact ? exactIndiaDateTime : indiaDateTime).format(new Date(value)).replace(" ", "T") : "";
}
function punchIso(value: string) {
  return value ? new Date(`${value.length === 16 ? value + ":00" : value}+05:30`).toISOString() : null;
}

export function DailyAttendanceAdjustmentDialog({ entry, employeeId, fullName, date, onClose, onSaved, onReview, canEdit, compact, onBusy, lockedMessage }: {
  entry: DailyAttendanceAdjustment;
  employeeId: string;
  fullName: string;
  date: string;
  onClose: () => void;
  onSaved: (notice?: string) => void;
  onReview?: () => void;
  canEdit: boolean;
  compact?: boolean;
  lockedMessage?: string;
  onBusy?: (busy: boolean) => void;
}) {
  const id = useId();
  const initialFine = entry.kind === "fine" ? entry.fines[0] : undefined;
  const initialMinutes = entry.kind === "overtime" ? entry.minutes : initialFine?.minutes ?? 0;
  const [hours, setHours] = useState(String(Math.floor(initialMinutes / 60)));
  const [minutes, setMinutes] = useState(String(initialMinutes % 60));
  const fineReasons = entry.kind === "fine" && compact
    ? attendanceFineReasons.filter((reason) => entry.fines.some((fine) => fine.reason === reason) || Object.hasOwn(entry.overrides ?? {}, reason))
    : attendanceFineReasons;
  const [reason, setReason] = useState<AttendanceFine["reason"]>(compact ? fineReasons[0] ?? "LATE_ARRIVAL" : initialFine?.reason ?? "LATE_ARRIVAL");
  const [deduction, setDeduction] = useState<AttendanceFine["deduction"]>(initialFine?.deduction ?? "NONE");
  const [amount, setAmount] = useState(initialFine?.fixedAmountPaise ? String(initialFine.fixedAmountPaise / 100) : "");
  const [days, setDays] = useState(initialFine?.leaveDays?.toString() ?? "");
  const [note, setNote] = useState(initialFine?.note ?? "");
  const automatedPunch = entry.kind === "punches" && entry.expectedRevision !== undefined;
  const originalIn = entry.kind === "punches" ? punchInput(entry.checkIn, automatedPunch) : "";
  const originalOut = entry.kind === "punches" ? punchInput(entry.checkOut, automatedPunch) : "";
  const [checkIn, setCheckIn] = useState(originalIn);
  const [checkOut, setCheckOut] = useState(originalOut);
  const [mode, setMode] = useState<"automatic" | "remove">("automatic");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const matchedFine = entry.kind === "fine" ? entry.fines.find((fine) => fine.reason === reason) : undefined;
  const total = Number(hours) * 60 + Number(minutes);
  const automatic = compact && entry.kind !== "punches" && mode === "automatic";
  const removing = compact && mode === "remove";
  const requiresNote = entry.kind !== "fine" || reason === "OTHER";
  const disabled = saving || !canEdit;
  const punchesChanged = checkIn !== originalIn || checkOut !== originalOut;
  const canRestore = entry.kind === "overtime" ? entry.override != null
    : entry.kind === "fine" && Object.hasOwn(entry.overrides ?? {}, reason);
  const cannotSave = disabled || (automatic && (!canRestore || !entry.expectedRevision)) ||
    (compact && !automatic && requiresNote && entry.kind !== "fine" && note.trim().length < 3) ||
    (automatedPunch && (!punchesChanged || !checkIn || !checkOut)) ||
    (removing && entry.kind === "fine" && !matchedFine);

  function selectReason(value: AttendanceFine["reason"]) {
    const fine = entry.kind === "fine" ? entry.fines.find((item) => item.reason === value) : undefined;
    setReason(value);
    setHours(String(Math.floor((fine?.minutes ?? 0) / 60)));
    setMinutes(String((fine?.minutes ?? 0) % 60));
    setDeduction(fine?.deduction ?? "NONE");
    setAmount(fine?.fixedAmountPaise ? String(fine.fixedAmountPaise / 100) : "");
    setDays(fine?.leaveDays?.toString() ?? "");
    setNote(fine?.note ?? "");
    setError("");
  }

  async function submit(remove = false) {
    if (cannotSave) return;
    setError("");
    setSaving(true);
    onBusy?.(true);
    try {
      let change;
      if (entry.kind === "punches") change = automatedPunch ? {
        kind: "punches", note, expectedRevision: entry.expectedRevision,
        ...(checkIn !== originalIn && { checkIn: punchIso(checkIn) }),
        ...(checkOut !== originalOut && { checkOut: punchIso(checkOut) }),
      } : { kind: "punches", checkIn: punchIso(checkIn), checkOut: punchIso(checkOut), note };
      else if (entry.kind === "overtime") change = automatic
        ? { kind: "overtime-automatic", expectedRevision: entry.expectedRevision }
        : { kind: "overtime", minutes: remove ? 0 : total, note };
      else if (automatic) change = { kind: "fine-automatic", reason, expectedRevision: entry.expectedRevision };
      else {
        const fine = remove ? null : attendanceFineSchema.parse({
          reason, minutes: total, deduction, note,
          leaveDays: deduction === "LEAVE" ? Number(days) : undefined,
          fixedAmountPaise: deduction === "FIXED" ? rupeesToPaise(amount) : undefined,
        });
        change = { kind: "fine", reason, fine };
      }
      const result = await api<{ payrollSync?: { synced: boolean } }>(`/employee-attendance/daily/${encodeURIComponent(employeeId)}/${date}`, {
        method: "PATCH", body: JSON.stringify(change),
      });
      onSaved(result.payrollSync?.synced === false ? "Attendance saved. Payroll refresh is pending." : undefined);
    } catch (cause) {
      setError(cause instanceof Error ? (cause as { issues?: { message: string }[] }).issues?.[0]?.message ?? cause.message : "Could not save attendance.");
    } finally {
      setSaving(false);
      onBusy?.(false);
    }
  }

  const labels = reason === "EARLY_DEPARTURE" ? earlyDepartureDeductionLabels : lateDeductionLabels;
  const title = entry.kind === "punches" ? "Edit Check In / Out" : entry.kind === "overtime" ? "Overtime" : "Fine";
  return (
    <Dialog open title={`${title} · ${fullName}`} className="w-[min(28rem,calc(100%-1rem))]" onClose={() => !saving && onClose()}>
      <form className="space-y-3" onSubmit={(event: FormEvent) => { event.preventDefault(); void submit(removing); }}>
        {error && <ErrorNotice message={error} />}
        {compact && <p className="text-xs text-slate-600">{formatRangeDisplayDate(date)}{entry.kind === "punches" && " · IST"}</p>}
        {lockedMessage && <p className="text-sm text-slate-600">{lockedMessage}</p>}
        {compact && entry.kind === "overtime" && <p className="text-sm">Recorded overtime: <strong>
          {Math.floor(entry.minutes / 60)}h {entry.minutes % 60}m
        </strong></p>}
        {compact && entry.kind === "fine" && <div className="space-y-1 text-sm">
          {entry.fines.length ? entry.fines.map((fine) => <p key={fine.reason}>
            {attendanceFineReasonLabels[fine.reason]} · {fine.minutes} min
            {fine.fixedAmountPaise != null && ` · ${formatCurrencyInr(fine.fixedAmountPaise)}`}
            {fine.leaveDays != null && ` · ${fine.leaveDays} leave days`}
          </p>) : <p>No recorded fine</p>}
        </div>}
        {compact && entry.kind !== "punches" && <>
          <fieldset className="flex flex-wrap gap-3 text-xs" disabled={disabled}>
            <legend className="sr-only">{entry.kind === "overtime" ? "Overtime adjustment" : "Fine adjustment"}</legend>
            {(["automatic", "remove"] as const).map((choice) => (
              <label key={choice} className="inline-flex items-center gap-1.5">
                <input type="radio" name={id} checked={mode === choice} onChange={() => setMode(choice)} />
                {choice === "automatic" ? "Automatic" : entry.kind === "overtime" ? "Remove" : "Pardon"}
              </label>
            ))}
          </fieldset>
          {canRestore && <p className="text-xs text-slate-600">
            {entry.kind === "overtime" ? entry.override === 0 ? "Discretionary overtime removed" : "Overtime adjusted"
              : entry.overrides?.[reason] === null ? "Fine pardoned" : "Fine adjusted"}
          </p>}
        </>}
        {entry.kind === "fine" && (!compact || fineReasons.length > 1) && (
          <div>
            <label htmlFor={`${id}-reason`} className="block text-xs">Reason</label>
            <select id={`${id}-reason`} className="field" value={reason} disabled={disabled} onChange={(event) => selectReason(event.target.value as AttendanceFine["reason"])}>
              {fineReasons.map((value) => <option key={value} value={value}>{attendanceFineReasonLabels[value]}</option>)}
            </select>
          </div>
        )}
        {entry.kind === "punches" ? (
          <div className={compact ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-3 sm:grid-cols-2"}>
            <label className="min-w-0 text-xs">Check In<Input className="min-w-0" type="datetime-local" step={automatedPunch ? 1 : undefined} required={automatedPunch} value={checkIn} disabled={disabled} onChange={(event) => setCheckIn(event.target.value)} /></label>
            <label className="min-w-0 text-xs">Check Out<Input className="min-w-0" type="datetime-local" step={automatedPunch ? 1 : undefined} required={automatedPunch} value={checkOut} disabled={disabled} onChange={(event) => setCheckOut(event.target.value)} /></label>
          </div>
        ) : !compact && (
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs">Hours<Input required type="number" min={0} max={24} step={1} value={hours} disabled={disabled} onChange={(event) => setHours(event.target.value)} /></label>
            <label className="text-xs">Minutes<Input required type="number" min={0} max={59} step={1} value={minutes} disabled={disabled} onChange={(event) => setMinutes(event.target.value)} /></label>
          </div>
        )}
        {!compact && entry.kind === "fine" && (
          <>
            <div>
              <label htmlFor={`${id}-deduction`} className="block text-xs">Deduction Type</label>
              <select id={`${id}-deduction`} className="field" value={deduction} disabled={disabled} onChange={(event) => setDeduction(event.target.value as AttendanceFine["deduction"])}>
                {latePolicyDeductionTypes.map((value) => <option key={value} value={value}>{labels[value]}</option>)}
              </select>
            </div>
            {deduction === "FIXED" && <label className="block text-xs">Amount (INR)<Input type="number" min="0.01" max="10000000" step="0.01" required value={amount} disabled={disabled} onChange={(event) => setAmount(event.target.value)} /></label>}
            {deduction === "LEAVE" && <label className="block text-xs">Leave Days<Input type="number" min="0.5" max="31" step="0.5" required value={days} disabled={disabled} onChange={(event) => setDays(event.target.value)} /></label>}
            {!compact && <p className="text-xs text-stone-600">Saved for payroll review.</p>}
          </>
        )}
        {!compact && entry.kind === "overtime" && <EmployeeOvertimeDetails overtime={entry.overtime} />}
        {!automatic && (!compact || entry.kind !== "fine") && <label className="block text-xs">{entry.kind === "fine" ? "Notes" : "Correction Reason"}
          <Input required={requiresNote} minLength={requiresNote ? 3 : undefined}
            maxLength={entry.kind === "fine" ? 500 : 350} value={note} disabled={disabled} onChange={(event) => setNote(event.target.value)} />
        </label>}
        <div className="flex flex-wrap justify-end gap-2">
          {!compact && entry.kind === "fine" && matchedFine && <Button type="button" variant="secondary" disabled={saving || !canEdit} onClick={() => void submit(true)}>Remove</Button>}
          {onReview && <Button type="button" variant="secondary" disabled={saving} onClick={onReview}>Review OT</Button>}
          {compact && <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button>}
          <Button type="submit" disabled={cannotSave}>{saving ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
