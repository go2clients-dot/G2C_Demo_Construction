import { getKolkataTodayIso } from "@tavattam/shared";

export function localIsoDate(value?: Date): string {
  if (!value) return getKolkataTodayIso();
  return getKolkataTodayIso(value);
}

export function toLocalIsoDate(value?: string | null): string {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const normalized =
    value.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(value)
      ? value
      : `${value.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10);
  return getKolkataTodayIso(parsed);
}

export function formatDate(value?: string | null): string {
  if (!value) return "Not set";
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return value;
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" }).format(new Date(year, month - 1, day));
}

export function formatDateTime(value?: string | null): string {
  if (!value || value === "CURRENT_TIMESTAMP") return "Historical time unavailable";
  const date = new Date(value.endsWith("Z") ? value : `${value.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function parseIsoYearMonth(isoDate: string): { year: number; month: number } {
  const parts = isoDate.slice(0, 10).split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  if (typeof year === "number" && typeof month === "number" && year >= 1970 && month >= 1 && month <= 12) {
    return { year, month: month - 1 };
  }
  const now = new Date();
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() };
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const shifted = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(shifted.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function formatRangeDisplayDate(isoDate: string): string {
  const parts = isoDate.slice(0, 10).split("-").map(Number);
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  if (typeof y !== "number" || typeof m !== "number" || typeof d !== "number" || isNaN(y) || isNaN(m) || isNaN(d)) {
    return isoDate;
  }
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function formatCalendarMonthYear(year: number, monthIndex: number): string {
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, monthIndex, 1)));
}

export function shiftCalendarMonth(
  year: number,
  monthIndex: number,
  deltaMonths: number,
): { year: number; month: number } {
  const dt = new Date(Date.UTC(year, monthIndex + deltaMonths, 1));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() };
}

export interface CalendarCell {
  isoDate: string;
  dayOfMonth: number;
  inCurrentMonth: boolean;
}

/**
 * Generates a 6x7 (42-cell) Sunday-first calendar grid using UTC math
 * so local timezones or DST never shift dates by one day.
 */
export function buildCalendarMonthGrid(year: number, monthIndex: number): CalendarCell[] {
  const firstDayOfWeek = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
  const gridStart = new Date(Date.UTC(year, monthIndex, 1 - firstDayOfWeek));
  const cells: CalendarCell[] = [];

  for (let i = 0; i < 42; i++) {
    const dt = new Date(
      Date.UTC(gridStart.getUTCFullYear(), gridStart.getUTCMonth(), gridStart.getUTCDate() + i),
    );
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth();
    const d = dt.getUTCDate();
    const isoDate = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    cells.push({
      isoDate,
      dayOfMonth: d,
      inCurrentMonth: y === year && m === monthIndex,
    });
  }

  return cells;
}
