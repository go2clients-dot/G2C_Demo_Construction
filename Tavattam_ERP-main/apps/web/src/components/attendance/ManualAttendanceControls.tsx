import { useId, useState } from "react";
import { Info, Lock } from "lucide-react";
import { formatCurrencyInr, rupeesToPaise, standardEmployeeAttendanceStatuses } from "@tavattam/shared";
import { Button, Dialog, ErrorNotice, Input, selectionPillClassName } from "../ui";
import { api } from "../../lib/api";
import { formatRangeDisplayDate } from "../../lib/dates";

type Status = typeof standardEmployeeAttendanceStatuses[number];
type Amount = { rate: number } | { fixedPaise: number };
type Fine = Amount & { reason: string };
export type ManualAttendanceChanges = { status?: Status | null; overtime?: Amount | null; fine?: Fine | null };
export type ManualAttendanceDay = {
  status: Status | null;
  otRate: number | null;
  otFixedPaise: number | null;
  fineRate: number | null;
  fineFixedPaise: number | null;
  fineReason: string | null;
  fineApproved: number;
  fineApplied?: number;
  recordedFinePaise: number;
  finePaise: number;
  revision: number;
  periodLocked: number;
  paidPeriod: number;
  settledPaise?: number;
  outstandingPaise?: number;
  fullySettled?: number;
  fineRecovered?: number;
};
export const manualAttendanceLabels: Record<Status, string> = {
  FULL_DAY: "Present", ABSENT: "Absent", HALF_DAY_FIRST_HALF: "First Half",
  HALF_DAY_SECOND_HALF: "Second Half", WEEKLY_OFF: "Weekly Off", HOLIDAY: "Holiday",
};
export type ManualAttendanceEmployee = ManualAttendanceDay & {
  id: string;
  name: string;
  department: string | null;
};

const pill = selectionPillClassName + " min-h-8 px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-60";
export const salaryAttendanceLockLabel = "Salary payment recorded. Attendance is locked.";

function savedAmount(rate: number | null, fixedPaise: number | null): Amount | null {
  return rate !== null ? { rate } : fixedPaise !== null ? { fixedPaise } : null;
}

type SavedFine = Pick<ManualAttendanceDay, "fineApproved" | "fineApplied" | "recordedFinePaise" | "finePaise"> & { employeeId: string };
type SavedAttendance = { success: boolean; fines?: SavedFine[] };

export async function saveManualAttendance(date: string, employeeId: string, revision: number, change: ManualAttendanceChanges) {
  const response = await api<SavedAttendance>("/standard-employee-attendance", {
    method: "PUT",
    body: JSON.stringify({ date, rows: [{ employeeId, revision, ...change }] }),
  });
  return response.fines?.find((fine) => fine.employeeId === employeeId);
}

export function ManualAttendanceStatusButtons({ day, change, disabled, showPending = true, onChange }: {
  day: ManualAttendanceDay;
  change?: ManualAttendanceChanges;
  disabled: boolean;
  showPending?: boolean;
  onChange(change: ManualAttendanceChanges): void;
}) {
  if (day.periodLocked) return <span className="text-xs text-stone-600">Period locked for settlement</span>;
  const status = change?.status === undefined ? day.status : change.status;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {standardEmployeeAttendanceStatuses.map((option) => (
        <button key={option} type="button" className={pill} aria-pressed={status === option}
          disabled={disabled || Boolean(day.settledPaise || (day.paidPeriod && day.status))}
          onClick={() => onChange({ status: status === option ? null : option })}>{manualAttendanceLabels[option]}</button>
      ))}
      {Boolean(day.settledPaise) && <SettlementTooltip />}
      {showPending && !status && <span className="text-xs text-stone-500">Pending</span>}
    </div>
  );
}

function SettlementTooltip() {
  const id = useId();
  return <span className="group relative inline-flex">
    <button type="button" aria-label={salaryAttendanceLockLabel} aria-describedby={id} className="inline-flex size-6 items-center justify-center text-slate-500">
      <Lock size={13} aria-hidden="true" />
    </button>
    <span id={id} role="tooltip" className="pointer-events-none absolute left-0 top-full z-20 whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-xs text-white opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
      {salaryAttendanceLockLabel}
    </span>
  </span>;
}

export type ManualAdjustmentKind = "overtime" | "fine";

export function ManualAttendanceAdjustmentButtons({ day, change, disabled, onOpen }: {
  day: ManualAttendanceDay;
  change?: ManualAttendanceChanges;
  disabled: boolean;
  onOpen(kind: ManualAdjustmentKind): void;
}) {
  const ot = change?.overtime === undefined ? savedAmount(day.otRate, day.otFixedPaise) : change.overtime;
  const fine = savedAmount(day.fineRate, day.fineFixedPaise);
  const locked = disabled || Boolean(day.periodLocked || day.settledPaise);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" className={pill} aria-pressed={Boolean(ot)}
        disabled={locked || Boolean(day.paidPeriod && (day.otRate || day.otFixedPaise))}
        onClick={() => onOpen("overtime")}>OT</button>
      <button type="button" className={pill} aria-pressed={Boolean(fine)}
        disabled={disabled || Boolean(day.settledPaise) || (Boolean(day.periodLocked) && !fine)}
        onClick={() => onOpen("fine")}>Fine</button>
    </div>
  );
}

export function AppliedFineTooltip({ amount, label = "Applied salary deductions" }: { amount: number; label?: string }) {
  const id = useId();
  return (
    <span className="group relative inline-flex">
      <button type="button" className="inline-flex size-5 items-center justify-center rounded text-slate-500 hover:text-slate-800"
        aria-label={label} aria-describedby={id}
        onClick={(event) => event.currentTarget.focus()}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.blur();
        }}>
        <Info size={13} aria-hidden="true" />
      </button>
      <span id={id} role="tooltip"
        className="pointer-events-none absolute right-0 top-full z-20 mt-1 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-normal text-white opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
        {label} {formatCurrencyInr(amount)}
      </span>
    </span>
  );
}

export function ManualAttendanceAdjustment({ day, kind, name, date, onClose, onChange }: {
  day: ManualAttendanceDay;
  kind: ManualAdjustmentKind;
  name: string;
  date: string;
  onClose(): void;
  onChange(change: ManualAttendanceChanges): void;
}) {
  const isFine = kind === "fine";
  const current = isFine ? savedAmount(day.fineRate, day.fineFixedPaise) : savedAmount(day.otRate, day.otFixedPaise);
  function submit(change: ManualAttendanceChanges) {
    onClose();
    onChange(change);
  }

  return <AdjustmentDialog name={name} isFine={isFine} current={current} reason={day.fineReason ?? ""}
    locked={Boolean(day.settledPaise) || (isFine && Boolean(day.periodLocked || day.fineRecovered || (day.paidPeriod && day.fineApproved)))}
    fineInfo={isFine ? { date, applied: Boolean(day.fineApplied ?? day.fineApproved) } : undefined}
    onClose={onClose} onSave={(amount, reason) => submit(isFine ? { fine: amount && { ...amount, reason } } : { overtime: amount })} />;
}

export function applySavedManualAttendance<T extends ManualAttendanceDay>(
  employee: T, { status, overtime, fine }: ManualAttendanceChanges, savedFine?: SavedFine,
): T {
  return {
    ...employee,
    revision: employee.revision + 1,
    ...(status !== undefined && { status }),
    ...(overtime !== undefined && {
      otRate: overtime && "rate" in overtime ? overtime.rate : null,
      otFixedPaise: overtime && "fixedPaise" in overtime ? overtime.fixedPaise : null,
    }),
    ...(fine !== undefined && {
      fineRate: fine && "rate" in fine ? fine.rate : null,
      fineFixedPaise: fine && "fixedPaise" in fine ? fine.fixedPaise : null,
      fineReason: fine?.reason ?? null,
      fineApproved: savedFine?.fineApproved ?? 0,
      fineApplied: savedFine?.fineApplied ?? 0,
      recordedFinePaise: savedFine?.recordedFinePaise ?? 0,
      finePaise: savedFine?.finePaise ?? 0,
    }),
  };
}

export const manualOvertimeRates = [1, 2, 3, 4];
export const manualFineRates = [1, 2, 3];

export function AdjustmentDialog({ name, isFine, current, reason, locked, fineInfo, overtimeInfo, overtimeRates = manualOvertimeRates, busy, saveError, onClose, onSave }: {
  name: string;
  isFine: boolean;
  current: Amount | null;
  reason: string;
  locked: boolean;
  fineInfo?: { date: string; applied: boolean; status?: string; deductionLabel?: string; recordedPaise?: number; unappliedHint?: string };
  overtimeInfo?: { date: string; amountPaise: number };
  overtimeRates?: number[];
  busy?: boolean;
  saveError?: string;
  onClose(): void;
  onSave(amount: Amount | null, reason: string): void;
}) {
  const formId = useId();
  const [option, setOption] = useState(current ? "rate" in current ? String(current.rate) : "fixed" : "2");
  const [error, setError] = useState("");
  const disabled = locked || Boolean(busy);
  return (
    <Dialog open title={`${isFine ? "Fine" : "Overtime"} · ${name}`} onClose={onClose}>
      {overtimeInfo && <div className="mb-3 flex items-center justify-between gap-2 text-xs text-slate-600">
        <time dateTime={overtimeInfo.date}>{formatRangeDisplayDate(overtimeInfo.date)}</time>
        {overtimeInfo.amountPaise > 0 && <span>{formatCurrencyInr(overtimeInfo.amountPaise)}</span>}
      </div>}
      {fineInfo && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
          <time dateTime={fineInfo.date}>{formatRangeDisplayDate(fineInfo.date)}</time>
          {current && <span className="rounded-md bg-slate-100 px-2 py-0.5">
            {fineInfo.recordedPaise !== undefined && `${formatCurrencyInr(fineInfo.recordedPaise)} · `}
            {fineInfo.status === "DEDUCTED" ? "Deducted"
              : fineInfo.status === "AUTHORIZED" ? "Wage deduction applied"
              : fineInfo.status === "AWAITING_CLEARANCE" ? "Awaiting clearance"
              : fineInfo.status === "EXCEEDS_LIMIT" ? "Exceeds permitted deduction limit"
              : fineInfo.status === "INELIGIBLE" ? "Not eligible for wage deduction"
              : fineInfo.applied ? (fineInfo.deductionLabel ? `Included in ${fineInfo.deductionLabel} deductions` : "Included in salary deductions")
                : fineInfo.deductionLabel ? `No ${fineInfo.deductionLabel} deduction` : "No salary deduction"}
          </span>}
        </div>
      )}
      {current && !fineInfo?.applied && fineInfo?.unappliedHint && <p className="mb-3 text-xs text-slate-600">{fineInfo.unappliedHint}</p>}
      <form id={formId} className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        const form = new FormData(event.currentTarget);
        const amount = option === "fixed" ? { fixedPaise: rupeesToPaise(Number(form.get("amount"))) } : { rate: Number(option) };
        const reason = String(form.get("reason") ?? "").trim();
        if (isFine && !reason) { setError("Enter a reason for the fine."); return; }
        onSave(amount, reason);
      }}>
        {(saveError || error) && <ErrorNotice message={saveError || error} />}
        <fieldset disabled={disabled}>
          <legend className="mb-2 text-sm">Amount</legend>
          <div className="flex flex-wrap gap-2">
            {[...(isFine ? manualFineRates : overtimeRates).map(String), "fixed"].map((value) => (
              <button key={value} type="button" className={pill} aria-pressed={option === value}
                onClick={() => setOption(value)}>{value === "fixed" ? "Fixed Amount" : `${Number(value) / 2}x`}</button>
            ))}
          </div>
        </fieldset>
        {option === "fixed" && <label className="block text-sm">Fixed amount (₹)
          <Input type="number" name="amount" min="0.01" max="1000000000" step="0.01" required disabled={disabled} className="mt-1 block w-full"
            defaultValue={current && "fixedPaise" in current ? current.fixedPaise / 100 : undefined} />
        </label>}
        {isFine && <label className="block text-sm">Fine Reason
          <Input name="reason" required maxLength={500} disabled={disabled} defaultValue={reason} className="mt-1 block w-full" />
        </label>}
      </form>
      {!locked && <div className="mt-4 flex justify-end gap-2">
        {current && <Button type="button" variant="secondary" disabled={busy} onClick={() => onSave(null, "")}>Remove</Button>}
        <Button type="submit" form={formId} disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
      </div>}
    </Dialog>
  );
}
