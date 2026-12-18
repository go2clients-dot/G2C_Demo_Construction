import { Calendar, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  buildCalendarMonthGrid,
  formatCalendarMonthYear,
  formatRangeDisplayDate,
  localIsoDate,
  parseIsoYearMonth,
  shiftCalendarMonth,
  shiftIsoDate,
} from "../lib/dates";

interface TaskDateRangeControlsProps {
  idPrefix: string;
  fromDate: string;
  toDate: string;
  maxDate: string;
  todayDate?: string;
  minDate?: string;
  singleDate?: boolean;
  disabled?: boolean;
  allowEmpty?: boolean;
  emptyLabel?: string;
  displayFormat?: "short" | "numeric";
  onChangeRange: (nextFrom: string, nextTo: string) => void;
}

const WEEKDAY_LABELS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

/**
 * Unified single-input Date Range Picker with an interactive calendar popup.
 * Enforces valid [fromDate, toDate] <= maxDate using UTC calendar math.
 */
export function TaskDateRangeControls({
  idPrefix,
  fromDate,
  toDate,
  maxDate,
  todayDate,
  minDate,
  singleDate = false,
  disabled = false,
  allowEmpty = false,
  emptyLabel = "No date selected",
  displayFormat = "short",
  onChangeRange,
}: TaskDateRangeControlsProps) {
  const todayIso = todayDate || localIsoDate();
  const effectiveMax = maxDate || todayIso;
  const effectiveFrom = fromDate || todayIso;
  const effectiveTo = toDate || effectiveFrom;
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  const [isOpen, setIsOpen] = useState(false);
  const [popupPos, setPopupPos] = useState<{
    placement: "bottom" | "top";
    left: number;
    width: number;
  }>({
    placement: "bottom",
    left: 0,
    width: 320,
  });
  const [draftFrom, setDraftFrom] = useState(effectiveFrom);
  const [draftTo, setDraftTo] = useState<string | null>(effectiveTo);
  const [isSelectingEnd, setIsSelectingEnd] = useState(false);
  const [hoverIso, setHoverIso] = useState<string | null>(null);
  const [viewMonth, setViewMonth] = useState(() =>
    parseIsoYearMonth(effectiveTo || effectiveFrom || todayIso),
  );

  useEffect(() => {
    if (disabled) setIsOpen(false);
  }, [disabled]);

  // Keep draft synchronized with active props whenever popup is closed
  useEffect(() => {
    if (!isOpen) {
      setDraftFrom(effectiveFrom);
      setDraftTo(effectiveTo);
      setIsSelectingEnd(false);
      setHoverIso(null);
      setViewMonth(parseIsoYearMonth(effectiveTo || effectiveFrom || todayIso));
    }
  }, [fromDate, toDate, todayIso, isOpen]);

  const updatePopupPosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    const containerEl = containerRef.current;
    const popupEl = popupRef.current;
    if (!triggerEl || !containerEl || !popupEl) return;

    const triggerRect = triggerEl.getBoundingClientRect();
    const containerRect = containerEl.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
    const viewportPadding = 8;
    const gap = 6;

    const popupWidth = Math.min(320, Math.max(240, viewportWidth - viewportPadding * 2));
    const popupHeight = popupEl.offsetHeight || 340;

    const spaceBelow = viewportHeight - triggerRect.bottom;
    const spaceAbove = triggerRect.top;
    const placement: "bottom" | "top" =
      spaceBelow < popupHeight + gap && spaceAbove > spaceBelow ? "top" : "bottom";

    let desiredViewportLeft = triggerRect.left;
    if (desiredViewportLeft + popupWidth > viewportWidth - viewportPadding) {
      const rightAlignedLeft = triggerRect.right - popupWidth;
      desiredViewportLeft =
        rightAlignedLeft >= viewportPadding
          ? rightAlignedLeft
          : Math.max(viewportPadding, viewportWidth - viewportPadding - popupWidth);
    }

    const clampedViewportLeft = Math.max(
      viewportPadding,
      Math.min(
        desiredViewportLeft,
        Math.max(viewportPadding, viewportWidth - viewportPadding - popupWidth),
      ),
    );

    setPopupPos({
      placement,
      left: clampedViewportLeft - containerRect.left,
      width: popupWidth,
    });
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updatePopupPosition();
  }, [isOpen, viewMonth.year, viewMonth.month, updatePopupPosition]);

  // Close popup on outside click or Escape, and keep position synced on scroll/resize
  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (containerRef.current && !containerRef.current.contains(target)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", updatePopupPosition);
    window.addEventListener("scroll", updatePopupPosition, { passive: true, capture: true });
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", updatePopupPosition);
      window.removeEventListener("scroll", updatePopupPosition, true);
    };
  }, [isOpen, updatePopupPosition]);

  const openPicker = () => {
    setDraftFrom(effectiveFrom);
    setDraftTo(effectiveTo);
    setIsSelectingEnd(false);
    setHoverIso(null);
    setViewMonth(parseIsoYearMonth(effectiveTo || effectiveFrom || todayIso));
    setIsOpen((prev) => !prev);
  };

  const cells = useMemo(
    () => buildCalendarMonthGrid(viewMonth.year, viewMonth.month),
    [viewMonth.year, viewMonth.month],
  );

  const nextMonthInfo = shiftCalendarMonth(viewMonth.year, viewMonth.month, 1);
  const nextMonthFirstIso = `${nextMonthInfo.year}-${String(nextMonthInfo.month + 1).padStart(2, "0")}-01`;
  const canGoNextMonth = nextMonthFirstIso <= effectiveMax;
  const currentMonthFirst = `${viewMonth.year}-${String(viewMonth.month + 1).padStart(2, "0")}-01`;
  const canGoPreviousMonth = !minDate || currentMonthFirst > minDate.slice(0, 7) + "-01";

  const handleDayClick = (iso: string) => {
    if (iso > effectiveMax || (minDate && iso < minDate)) return;
    if (singleDate) {
      onChangeRange(iso, iso);
      setIsOpen(false);
      triggerRef.current?.focus();
      return;
    }

    if (!isSelectingEnd) {
      setDraftFrom(iso);
      setDraftTo(null);
      setIsSelectingEnd(true);
      return;
    }

    if (iso < draftFrom) {
      setDraftFrom(iso);
      setDraftTo(draftFrom);
    } else {
      setDraftFrom(draftFrom);
      setDraftTo(iso);
    }
    setIsSelectingEnd(false);
    setHoverIso(null);
  };

  const handleTodayShortcut = () => {
    const clampedToday = todayIso > effectiveMax ? effectiveMax : todayIso;
    if (singleDate) {
      handleDayClick(clampedToday);
      return;
    }
    setDraftFrom(clampedToday);
    setDraftTo(clampedToday);
    setIsSelectingEnd(false);
    setHoverIso(null);
    setViewMonth(parseIsoYearMonth(clampedToday));
  };

  const handleApplyRange = () => {
    const rawFrom = draftFrom || todayIso;
    const rawTo = draftTo || rawFrom;
    const orderedFrom = rawFrom <= rawTo ? rawFrom : rawTo;
    const orderedTo = rawFrom <= rawTo ? rawTo : rawFrom;
    const clampedTo = orderedTo > effectiveMax ? effectiveMax : orderedTo;
    const clampedFrom = orderedFrom > clampedTo ? clampedTo : orderedFrom;
    onChangeRange(clampedFrom, clampedTo);
    setIsOpen(false);
  };

  let highlightStart = draftFrom;
  let highlightEnd = draftTo || draftFrom;
  if (isSelectingEnd && hoverIso && hoverIso <= effectiveMax) {
    highlightStart = hoverIso < draftFrom ? hoverIso : draftFrom;
    highlightEnd = hoverIso < draftFrom ? draftFrom : hoverIso;
  }

  const formatDisplayDate = (value: string) => displayFormat === "numeric"
    ? new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`))
    : formatRangeDisplayDate(value);
  const triggerLabel = allowEmpty && !fromDate && !toDate
    ? emptyLabel
    : fromDate === toDate
      ? `${fromDate === todayIso ? "Today " : ""}${formatDisplayDate(effectiveFrom)}`
      : `${formatDisplayDate(effectiveFrom)} \u2013 ${formatDisplayDate(effectiveTo)}`;

  const safeFrom = effectiveFrom <= effectiveTo ? effectiveFrom : effectiveTo;
  const safeTo = effectiveFrom <= effectiveTo ? effectiveTo : effectiveFrom;
  const canShiftPrevious = !minDate || shiftIsoDate(safeFrom, -1) >= minDate;
  const nextForwardFrom = shiftIsoDate(safeFrom, 1);
  const nextForwardTo = shiftIsoDate(safeTo, 1);
  const canShiftNext = nextForwardTo <= effectiveMax && nextForwardFrom <= nextForwardTo;

  const handleShiftBackward = () => {
    const nextFrom = shiftIsoDate(safeFrom, -1);
    const nextTo = shiftIsoDate(safeTo, -1);
    setIsOpen(false);
    onChangeRange(nextFrom <= nextTo ? nextFrom : nextTo, nextTo);
  };

  const handleShiftForward = () => {
    if (!canShiftNext) return;
    setIsOpen(false);
    onChangeRange(nextForwardFrom, nextForwardTo);
  };

  return (
    <div ref={containerRef} className="relative w-full sm:w-auto flex items-center gap-1.5">
      <button
        id={`${idPrefix}-date-range-prev`}
        type="button"
        onClick={handleShiftBackward}
        disabled={disabled || !canShiftPrevious}
        aria-label={singleDate ? "Previous day" : "Previous day range"}
        title={singleDate ? "Previous day" : "Shift selected date range back by 1 day"}
        className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg border border-stone-300 bg-white text-stone-600 hover:text-stone-900 hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#345CF4]/40 focus-visible:border-[#345CF4] shadow-2xs transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>

      <button
        ref={triggerRef}
        id={`${idPrefix}-date-range-trigger`}
        type="button"
        onClick={openPicker}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={`Select ${singleDate ? "date" : "date range"}: ${triggerLabel}`}
        className="flex-1 sm:flex-initial min-w-0 h-8 inline-flex items-center justify-between gap-2.5 rounded-lg border border-stone-300 bg-white px-3 text-xs font-medium text-stone-800 hover:border-stone-400 hover:bg-stone-50/70 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#345CF4]/40 focus-visible:border-[#345CF4] shadow-2xs transition cursor-pointer"
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <Calendar className="w-3.5 h-3.5 text-[#345CF4] shrink-0" />
          <span className="font-mono text-[11px] sm:text-xs font-semibold text-stone-800 truncate">
            {triggerLabel}
          </span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-stone-400 shrink-0 transition-transform duration-150 ${
            isOpen ? "rotate-180 text-[#345CF4]" : ""
          }`}
        />
      </button>

      <button
        id={`${idPrefix}-date-range-next`}
        type="button"
        disabled={disabled || !canShiftNext}
        onClick={handleShiftForward}
        aria-label={singleDate ? "Next day" : "Next day range"}
        title={!canShiftNext ? "Cannot navigate past latest allowed date" : singleDate ? "Next day" : "Shift selected date range forward by 1 day"}
        className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg border border-stone-300 bg-white text-stone-600 hover:text-stone-900 hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#345CF4]/40 focus-visible:border-[#345CF4] shadow-2xs transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-white disabled:hover:border-stone-300"
      >
        <ChevronRight className="w-4 h-4" />
      </button>

      {isOpen && (
        <div
          ref={popupRef}
          role="dialog"
          aria-label={singleDate ? "Date calendar" : "Date range calendar"}
          style={{
            left: `${popupPos.left}px`,
            width: `${popupPos.width}px`,
            ...(popupPos.placement === "top"
              ? { bottom: "calc(100% + 6px)", top: "auto" }
              : { top: "calc(100% + 6px)", bottom: "auto" }),
          }}
          className="absolute z-50 rounded-xl border border-stone-200 bg-white shadow-xl p-3.5 space-y-3"
        >
            {/* Popup header & Selected From / To pills */}
            <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-stone-100">
              {!singleDate && <div className="grid grid-cols-2 gap-1.5 flex-1 min-w-0">
                <div
                  className={`rounded-md border px-2 py-1 text-left ${
                    isSelectingEnd
                      ? "border-stone-200 bg-stone-50"
                      : "border-[#345CF4]/35 bg-[#345CF4]/5"
                  }`}
                >
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                    From
                  </span>
                  <span className="block text-[11px] font-bold text-stone-900 font-mono truncate">
                    {formatDisplayDate(draftFrom)}
                  </span>
                </div>
                <div
                  className={`rounded-md border px-2 py-1 text-left ${
                    isSelectingEnd
                      ? "border-[#345CF4]/50 bg-[#345CF4]/5 ring-1 ring-[#345CF4]/20"
                      : "border-stone-200 bg-stone-50"
                  }`}
                >
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                    To
                  </span>
                  <span className="block text-[11px] font-bold text-stone-900 font-mono truncate">
                    {draftTo
                      ? formatDisplayDate(draftTo)
                      : isSelectingEnd
                        ? "Pick end date"
                        : formatDisplayDate(draftFrom)}
                  </span>
                </div>
              </div>}

              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="p-1 rounded-md text-stone-400 hover:text-stone-700 hover:bg-stone-100 cursor-pointer shrink-0"
                aria-label="Close calendar"
              >
                <X className="w-4 h-4" />
              </button>
              {allowEmpty && (
                <button
                  type="button"
                  onClick={() => {
                    onChangeRange("", "");
                    setIsOpen(false);
                  }}
                  className="rounded-md px-2 py-1 text-[11px] font-semibold text-stone-500 hover:bg-stone-100 hover:text-stone-800"
                >
                  Clear
                </button>
              )}
            </div>

            {/* Month navigation */}
            <div className="flex items-center justify-between px-0.5">
              <button
                type="button"
                onClick={() =>
                  setViewMonth((prev) => shiftCalendarMonth(prev.year, prev.month, -1))
                }
                className="p-1.5 rounded-md border border-stone-200 text-stone-600 hover:bg-stone-100 hover:text-stone-900 transition cursor-pointer"
                disabled={!canGoPreviousMonth}
                aria-label="Previous month"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-bold text-stone-900">
                {formatCalendarMonthYear(viewMonth.year, viewMonth.month)}
              </span>
              <button
                type="button"
                disabled={!canGoNextMonth}
                onClick={() =>
                  setViewMonth((prev) => shiftCalendarMonth(prev.year, prev.month, 1))
                }
                className="p-1.5 rounded-md border border-stone-200 text-stone-600 hover:bg-stone-100 hover:text-stone-900 transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                aria-label="Next month"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Weekday header + calendar grid */}
            <div>
              <div className="grid grid-cols-7 mb-1">
                {WEEKDAY_LABELS.map((dayLabel) => (
                  <div
                    key={dayLabel}
                    className="text-center text-[10px] font-semibold uppercase text-stone-400 py-1"
                  >
                    {dayLabel}
                  </div>
                ))}
              </div>

              <div
                className="grid grid-cols-7 gap-y-1"
                onMouseLeave={() => setHoverIso(null)}
              >
                {cells.map((cell) => {
                  const isDisabled = cell.isoDate > effectiveMax || Boolean(minDate && cell.isoDate < minDate);
                  const isStart = cell.isoDate === highlightStart;
                  const isEnd = cell.isoDate === highlightEnd;
                  const isInRange =
                    Boolean(highlightStart && highlightEnd) &&
                    cell.isoDate > highlightStart &&
                    cell.isoDate < highlightEnd;
                  const isToday = cell.isoDate === todayIso;

                  let shapeClass = "rounded-md";
                  if (isStart && isEnd) {
                    shapeClass = "rounded-md";
                  } else if (isStart) {
                    shapeClass = "rounded-l-md rounded-r-none";
                  } else if (isEnd) {
                    shapeClass = "rounded-r-md rounded-l-none";
                  } else if (isInRange) {
                    shapeClass = "rounded-none";
                  }

                  let stateClass = cell.inCurrentMonth
                    ? "text-stone-800 hover:bg-stone-100"
                    : "text-stone-300 hover:bg-stone-50";

                  if (isStart || isEnd) {
                    stateClass =
                      "bg-[#345CF4] text-white font-bold hover:bg-[#2347D6] shadow-2xs";
                  } else if (isInRange) {
                    stateClass =
                      "bg-[#345CF4]/12 text-[#1E3A8A] font-semibold hover:bg-[#345CF4]/20";
                  }

                  return (
                    <button
                      key={cell.isoDate}
                      type="button"
                      disabled={isDisabled}
                      onClick={() => handleDayClick(cell.isoDate)}
                      onMouseEnter={() => {
                        if (isSelectingEnd && !isDisabled) setHoverIso(cell.isoDate);
                      }}
                      aria-label={formatRangeDisplayDate(cell.isoDate)}
                      aria-pressed={isStart || isEnd || isInRange}
                      className={`relative h-8 w-full flex items-center justify-center text-xs transition select-none ${shapeClass} ${stateClass} ${
                        isDisabled
                          ? "opacity-30 cursor-not-allowed hover:bg-transparent"
                          : "cursor-pointer"
                      } ${
                        isToday && !isStart && !isEnd
                          ? "ring-1 ring-inset ring-[#345CF4]/60 font-semibold"
                          : ""
                      }`}
                    >
                      {cell.dayOfMonth}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Footer actions: Today shortcut + Cancel + Apply Range */}
            <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-stone-100">
              <button
                type="button"
                onClick={handleTodayShortcut}
                className="text-xs font-semibold text-[#345CF4] hover:text-[#2347D6] hover:underline px-1.5 py-1 rounded cursor-pointer"
              >
                Today
              </button>

              {!singleDate && <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="px-2.5 py-1.5 rounded-md text-xs font-medium text-stone-600 hover:bg-stone-100 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!draftFrom}
                  onClick={handleApplyRange}
                  className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[#345CF4] hover:bg-[#2347D6] text-white shadow-2xs transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  Apply Range
                </button>
              </div>}
            </div>
          </div>
      )}
    </div>
  );
}
