import { Lock } from "lucide-react";

export const labourAttendanceOptions = [
  ["FULL_DAY", "Present"], ["ABSENT", "Absent"], ["HALF_DAY_MORNING", "First Half"], ["HALF_DAY_AFTERNOON", "Second Half"], ["HOLIDAY", "Holiday"],
] as const;
export type LabourAttendanceStatus = typeof labourAttendanceOptions[number][0];
export const labourAttendanceLabels = Object.fromEntries(labourAttendanceOptions) as Record<LabourAttendanceStatus, string>;
export const wageLockMessage = "Wage payment recorded. Attendance is locked.";

export function WageLockIcon({ className = "" }: { className?: string }) {
  return <span title={wageLockMessage} aria-label={wageLockMessage} className={`inline-flex shrink-0 text-slate-500 ${className}`}>
    <Lock size={12} aria-hidden="true" />
  </span>;
}

export function labourPillClass(selected: boolean) {
  return `inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${selected
    ? "border-[var(--royal)] bg-[var(--royal)] text-white"
    : "border-stone-200 bg-stone-50 text-stone-700 enabled:hover:bg-stone-100"}`;
}

export function LabourAttendanceButtons({ status, disabled, conflicts, onChange, noWrap = false }: {
  status: LabourAttendanceStatus | null;
  noWrap?: boolean;
  disabled?: boolean;
  conflicts?: Partial<Record<LabourAttendanceStatus, boolean>>;
  onChange: (status: LabourAttendanceStatus) => void;
}) {
  return <div className={`flex items-center gap-1.5 ${noWrap ? "flex-nowrap" : "flex-wrap"}`}>
    {labourAttendanceOptions.map(([value, label]) => (
      <button key={value} type="button" aria-pressed={status === value}
        disabled={disabled || (status !== value && conflicts?.[value])}
        title={value === "HOLIDAY" ? "Regular wages are zero by default. Use Audit Correct to record holiday pay when required." : undefined}
        className={labourPillClass(status === value)} onClick={() => onChange(value)}>{label}</button>
    ))}
  </div>;
}
