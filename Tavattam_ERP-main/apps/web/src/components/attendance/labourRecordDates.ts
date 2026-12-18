import { formatDateIso, getDaysInMonth } from "@tavattam/shared";
import { formatCalendarMonthYear, formatRangeDisplayDate, parseIsoYearMonth, shiftCalendarMonth, shiftIsoDate } from "../../lib/dates";

export type LabourRecordView = "Weekly" | "Monthly" | "Yearly";
export type LabourRecordProject = { id: string; name: string; assignedAt: string | null; active: number; payable: number; canEdit: boolean };

export function labourRecordPeriod(anchor: string, view: LabourRecordView) {
  const { year, month } = parseIsoYearMonth(anchor);
  if (view === "Weekly") {
    const day = new Date(`${anchor}T00:00:00Z`).getUTCDay();
    const from = shiftIsoDate(anchor, -((day + 6) % 7));
    const to = shiftIsoDate(from, 6);
    return { from, to, label: `${formatRangeDisplayDate(from)} – ${formatRangeDisplayDate(to)}` };
  }
  if (view === "Yearly") return { from: formatDateIso(year, 1, 1), to: formatDateIso(year, 12, 31), label: String(year) };
  return {
    from: formatDateIso(year, month + 1, 1),
    to: formatDateIso(year, month + 1, getDaysInMonth(year, month + 1)),
    label: formatCalendarMonthYear(year, month),
  };
}

export function shiftLabourRecordPeriod(anchor: string, view: LabourRecordView, direction: number) {
  if (view === "Weekly") return shiftIsoDate(anchor, 7 * direction);
  const { year, month } = parseIsoYearMonth(anchor);
  const next = shiftCalendarMonth(year, month, direction * (view === "Yearly" ? 12 : 1));
  return formatDateIso(next.year, next.month + 1, 1);
}
