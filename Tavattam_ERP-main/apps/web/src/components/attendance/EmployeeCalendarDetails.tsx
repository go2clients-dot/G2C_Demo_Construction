import type { EmployeeApprovedLeave, EmployeeCalendarDay } from "@tavattam/shared";

export interface EmployeeCalendarDetailsData {
  calendarDay?: EmployeeCalendarDay | null;
  approvedLeave?: EmployeeApprovedLeave | null;
  holidayWorkMinutes?: number | null;
  weeklyOffWorkMinutes?: number | null;
}

export function EmployeeCalendarDetails({ details }: { details?: EmployeeCalendarDetailsData | null }) {
  if (!details) return null;
  const { calendarDay, approvedLeave, holidayWorkMinutes, weeklyOffWorkMinutes } = details;
  return (
    <div className="space-y-0.5 text-[11px] leading-snug text-stone-600">
      {calendarDay?.kind === "HOLIDAY" && <div className="font-semibold">{calendarDay.name ?? "Holiday"}</div>}
      {calendarDay?.kind === "WEEKLY_OFF" && <div className="font-semibold">Weekly Off</div>}
      {approvedLeave && <div>
        {approvedLeave.name} · {approvedLeave.isPaid ? "Paid" : "Unpaid"} {approvedLeave.units === 0.5
          ? approvedLeave.session === "FIRST_HALF" ? "leave, first half" : "leave, second half"
          : "leave"}
      </div>}
      {Boolean(holidayWorkMinutes) && <div>{holidayWorkMinutes} min holiday work</div>}
      {Boolean(weeklyOffWorkMinutes) && <div>{weeklyOffWorkMinutes} min weekly-off work</div>}
    </div>
  );
}
