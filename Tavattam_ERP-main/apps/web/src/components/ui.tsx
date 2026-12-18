import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type CSSProperties,
  type DialogHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type PropsWithChildren,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Calendar, Check, ChevronDown, Eye, EyeOff, Inbox, Search } from "lucide-react";
import { cn } from "../lib/utils";

function formatDateInputValue(value: string | undefined) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}

function parseDateInputValue(value: string) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return null;
  const [, day, month, year] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCFullYear() === Number(year) && date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day)
    ? `${year}-${month}-${day}`
    : null;
}

export const selectionPillClassName = "max-w-full rounded-full border border-stone-200 bg-stone-50 text-left text-xs font-medium break-words text-stone-700 transition-colors hover:border-stone-300 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 aria-pressed:border-[#0052FF] aria-pressed:bg-[#0052FF] aria-pressed:text-white aria-pressed:hover:border-[#0043D9] aria-pressed:hover:bg-[#0043D9]";

export function Button({
  className,
  variant = "primary",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
}) {
  return (
    <button
      className={cn(
        "inline-flex h-10 items-center justify-center gap-2 rounded-xl px-4 text-[13px] sm:text-sm font-medium transition-all duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100",
        variant === "primary" &&
          "bg-[#0052FF] text-white hover:bg-[#0043D9] shadow-[0_1px_2px_rgba(0,82,255,0.2)] hover:shadow-[0_4px_14px_rgba(0,82,255,0.3)] focus-visible:ring-2 focus-visible:ring-[#0052FF] focus-visible:ring-offset-2",
        variant === "secondary" &&
          "border border-slate-200 bg-white text-slate-800 hover:bg-slate-50 hover:border-slate-300 shadow-[0_1px_2px_rgba(15,23,42,0.02)] focus-visible:ring-2 focus-visible:ring-[#0052FF] focus-visible:ring-offset-2",
        variant === "danger" &&
          "bg-[#DC2626] text-white hover:bg-[#B91C1C] shadow-[0_1px_2px_rgba(220,38,38,0.2)] hover:shadow-[0_4px_14px_rgba(220,38,38,0.3)] focus-visible:ring-2 focus-visible:ring-[#DC2626] focus-visible:ring-offset-2",
        variant === "ghost" &&
          "text-slate-600 hover:bg-slate-100/90 hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-[#0052FF] focus-visible:ring-offset-2",
        className,
      )}
      {...props}
    />
  );
}

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("panel", className)} {...props} />;
}

export function Input({
  className,
  type,
  onChange,
  onBlur,
  min,
  max,
  value,
  defaultValue,
  disabled,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  const [visible, setVisible] = useState(false);
  const [dateText, setDateText] = useState(() => formatDateInputValue(String(value ?? defaultValue ?? "")));
  const [dateIso, setDateIso] = useState(String(value ?? defaultValue ?? ""));
  const datePicker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (type === "date" && value !== undefined) {
      setDateText(formatDateInputValue(String(value)));
      setDateIso(String(value));
    }
  }, [type, value]);

  if (type === "date") {
    const emitDateChange = (event: ChangeEvent<HTMLInputElement>, nextValue: string) => {
      setDateIso(nextValue);
      onChange?.({ ...event, target: { ...event.target, value: nextValue }, currentTarget: { ...event.currentTarget, value: nextValue } } as ChangeEvent<HTMLInputElement>);
    };

    return (
      <span className="relative block w-full">
        <input
          {...props}
          type="text"
          inputMode="numeric"
          value={dateText}
          placeholder="dd/mm/yyyy"
          disabled={disabled}
          className={cn("field pr-10", className)}
          onChange={(event) => {
            const nextText = event.currentTarget.value.replace(/[^\d/]/g, "").slice(0, 10);
            setDateText(nextText);
            const parsed = nextText ? parseDateInputValue(nextText) : "";
            if (parsed !== null) emitDateChange(event, parsed);
          }}
          onBlur={(event) => {
            if (dateText && !parseDateInputValue(dateText)) setDateText(formatDateInputValue(String(value ?? "")));
            onBlur?.(event);
          }}
        />
        <button
          type="button"
          aria-label="Open calendar"
          disabled={disabled}
          className="absolute inset-y-0 right-0 w-10 text-slate-500"
          onClick={() => datePicker.current?.showPicker?.()}
        >
          <Calendar size={16} aria-hidden="true" />
        </button>
        <input
          ref={datePicker}
          type="date"
          tabIndex={-1}
          aria-hidden="true"
          value={dateIso}
          min={min}
          max={max}
          disabled={disabled}
          className="pointer-events-none absolute h-0 w-0 opacity-0"
          onChange={(event) => {
            setDateText(formatDateInputValue(event.currentTarget.value));
            setDateIso(event.currentTarget.value);
            onChange?.(event);
          }}
        />
      </span>
    );
  }

  if (type === "password") {
    return (
      <div className="relative flex items-center w-full">
        <input
          type={visible ? "text" : "password"}
          className={cn("field pr-10", className)}
          {...props}
          value={value}
          defaultValue={defaultValue}
          disabled={disabled}
          onChange={onChange}
          onBlur={onBlur}
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          className="absolute right-3 inline-flex items-center justify-center text-slate-400 transition-colors hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-[#0052FF] rounded-md"
          tabIndex={-1}
          aria-label={visible ? "Hide password" : "Show password"}
        >
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
    );
  }

  return <input type={type} className={cn("field", className)} {...props} value={value} defaultValue={defaultValue} disabled={disabled} onChange={onChange} onBlur={onBlur} />;
}

export interface DropdownOption {
  value: string;
  label: string;
  groupLabel?: string;
  disabled?: boolean;
}

export function Dropdown({
  id,
  value,
  options,
  placeholder = "Select an option",
  onChange,
  ariaLabel,
  disabled = false,
  searchable = false,
  withinDialog = false,
  matchTriggerWidth = false,
  className,
}: {
  id?: string;
  value: string;
  options: DropdownOption[];
  placeholder?: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
  searchable?: boolean;
  withinDialog?: boolean;
  matchTriggerWidth?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = options.find((option) => option.value === value);
  // Always anchor menus rendered from a native modal to that modal's top layer.
  // Relying on callers to opt in caused otherwise identical dropdowns to render
  // behind the modal backdrop or get clipped by the modal content scroller.
  const dialog = open ? triggerRef.current?.closest("dialog") : null;
  const filtered = query.trim()
    ? options.filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase()))
    : options;

  const positionMenu = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    // A native modal makes the document outside it inert. Keep opted-in menus in its top layer.
    const dialogRect = dialog?.getBoundingClientRect();
    const width = matchTriggerWidth ? rect.width : Math.max(rect.width, 190);
    const gap = 4;
    const groupCount = filtered.filter((option, index) => option.groupLabel && option.groupLabel !== filtered[index - 1]?.groupLabel).length;
    const estimatedHeight = Math.min(288, Math.max(96, filtered.length * 40 + groupCount * 24 + (searchable ? 52 : 12)));
    if (dialog && dialogRect) {
      const dialogLeft = dialogRect.left + dialog.clientLeft;
      const dialogTop = dialogRect.top + dialog.clientTop;
      // Prefer opening below. Only reverse when the viewport itself cannot fit
      // the menu and there is materially more room above the trigger.
      // Keep room for modal footers/actions when a field is near the bottom.
      const viewportBelow = window.innerHeight - rect.bottom - gap - 8;
      const viewportAbove = rect.top - gap - 8;
      const modalFooterReserve = 72;
      const belowInDialog = dialogRect.bottom - rect.bottom - gap - modalFooterReserve;
      const availableBelow = Math.max(0, Math.min(viewportBelow, belowInDialog));
      const openUp = availableBelow < estimatedHeight && viewportAbove > availableBelow;
      const height = Math.max(0, Math.min(estimatedHeight, openUp ? viewportAbove : availableBelow));
      setMenuStyle({
        position: "absolute",
        left: Math.min(rect.left, dialogRect.right - dialog.clientLeft - 8 - width) - dialogLeft,
        top: (openUp ? rect.top - gap - height : rect.bottom + gap) - dialogTop,
        width,
        maxHeight: height,
      });
      return;
    }

    const openUp = rect.bottom + gap + estimatedHeight > window.innerHeight && rect.top > estimatedHeight;
    setMenuStyle({
      position: "fixed",
      left: Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8)),
      top: openUp ? Math.max(8, rect.top - gap - estimatedHeight) : rect.bottom + gap,
      width,
      maxHeight: Math.min(288, Math.max(120, openUp ? rect.top - 16 : window.innerHeight - rect.bottom - 16)),
    });
  };

  useEffect(() => {
    if (!open) return;
    positionMenu();
    const closeOnOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const reposition = () => positionMenu();
    document.addEventListener("pointerdown", closeOnOutside);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    dialog?.addEventListener("animationend", reposition);
    if (searchable) window.requestAnimationFrame(() => searchRef.current?.focus());
    else window.requestAnimationFrame(() => optionRefs.current[Math.max(0, filtered.findIndex((option) => option.value === value))]?.focus());
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      dialog?.removeEventListener("animationend", reposition);
    };
  }, [open, searchable, filtered.length, dialog, matchTriggerWidth]);

  const select = (option: DropdownOption) => {
    if (option.disabled) return;
    onChange(option.value);
    setOpen(false);
    setQuery("");
    triggerRef.current?.focus();
  };

  return (
    <div className={cn("relative min-w-0 w-full", className)}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => { setOpen((current) => !current); setQuery(""); }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setOpen(true);
          }
          if (event.key === "Escape") setOpen(false);
        }}
        className={cn("flex min-h-10 w-full items-center justify-between gap-2 rounded-xl border bg-white px-3 text-left text-xs font-medium transition-colors focus-visible:border-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/20", open ? "border-[#345CF4] ring-2 ring-[#345CF4]/15" : "border-[#E5EAF2] hover:border-slate-300", disabled && "cursor-not-allowed bg-slate-50 opacity-60")}
      >
        <span className={cn("min-w-0 truncate", selected ? "text-[#17243B]" : "text-[#8F9CAE]")}>{selected?.label ?? placeholder}</span>
        <ChevronDown size={15} className={cn("shrink-0 text-[#69768B] transition-transform duration-150", open && "rotate-180 text-[#345CF4]")} />
      </button>
      {open && menuStyle && createPortal(
        <div ref={menuRef} role="listbox" aria-label={ariaLabel} style={menuStyle} className={cn("z-[1000] overflow-hidden rounded-xl border border-[#E5EAF2] bg-white p-1.5 shadow-xl animate-in fade-in zoom-in-95 duration-100", dialog && "flex flex-col")}>
          {searchable && <div className="relative mb-1.5"><Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-400" /><input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search options" className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2 text-xs outline-none focus:border-[#345CF4] focus:ring-1 focus:ring-[#345CF4]/20" /></div>}
          <div className={cn("overflow-y-auto overscroll-contain", dialog ? "min-h-0 flex-1" : "max-h-[inherit]")}>
            {filtered.length ? filtered.map((option, index) => <Fragment key={option.value || "empty"}>
              {option.groupLabel && option.groupLabel !== filtered[index - 1]?.groupLabel && (
                <div role="presentation" className="px-3 py-1 text-[11px] font-semibold text-slate-500">{option.groupLabel}</div>
              )}
              <button
                ref={(node) => { optionRefs.current[index] = node; }}
                type="button"
                role="option"
                aria-selected={option.value === value}
                disabled={option.disabled}
                onClick={() => select(option)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const step = event.key === "ArrowDown" ? 1 : -1;
                    optionRefs.current[(index + step + filtered.length) % filtered.length]?.focus();
                  } else if (event.key === "Home" || event.key === "End") {
                    event.preventDefault();
                    optionRefs.current[event.key === "Home" ? 0 : filtered.length - 1]?.focus();
                  } else if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    select(option);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setOpen(false);
                    triggerRef.current?.focus();
                  }
                }}
                className={cn(
                  "flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors",
                  option.disabled
                    ? "cursor-not-allowed text-slate-300"
                    : option.value === value
                      ? "bg-[#345CF4] font-semibold text-white"
                      : "text-[#17243B] hover:bg-[#F5F7FB]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/25 focus-visible:ring-inset",
                )}
              >
                <span className="break-words">{option.label}</span>
                {option.value === value && <Check size={14} className="shrink-0" />}
              </button>
            </Fragment>) : <p className="px-3 py-3 text-xs text-slate-500">No options found</p>}
          </div>
        </div>,
        dialog ?? document.body,
      )}
    </div>
  );
}

const badgeStyles: Record<string, string> = {
  // Success — Emerald
  ACTIVE: "bg-emerald-50 text-emerald-700 ring-emerald-600/25",
  APPROVED: "bg-emerald-50 text-emerald-700 ring-emerald-600/25",
  COMPLETED: "bg-emerald-50 text-emerald-700 ring-emerald-600/25",
  CONFIRMED: "bg-emerald-50 text-emerald-700 ring-emerald-600/25",
  PAID: "bg-emerald-50 text-emerald-700 ring-emerald-600/25",
  FULFILLED: "bg-emerald-50 text-emerald-700 ring-emerald-600/25",
  REVIEWED: "bg-emerald-50 text-emerald-700 ring-emerald-600/25",
  SETTLED: "bg-emerald-50 text-emerald-700 ring-emerald-600/25",

  // Warning — Amber
  PENDING: "bg-amber-50 text-amber-700 ring-amber-600/30",
  AWAITING_VERIFICATION: "bg-amber-50 text-amber-700 ring-amber-600/30",
  PENDING_CONFIRMATION: "bg-amber-50 text-amber-700 ring-amber-600/30",
  PENDING_RECEIPT: "bg-amber-50 text-amber-700 ring-amber-600/30",
  AWAITING_CLIENT_APPROVAL: "bg-amber-50 text-amber-700 ring-amber-600/30",
  AWAITING_APPROVAL: "bg-amber-50 text-amber-700 ring-amber-600/30",
  AWAITING_ADMIN_APPROVAL: "bg-amber-50 text-amber-700 ring-amber-600/30",
  PENDING_ADMIN_APPROVAL: "bg-amber-50 text-amber-700 ring-amber-600/30",
  PENDING_CLIENT_APPROVAL: "bg-amber-50 text-amber-700 ring-amber-600/30",
  PENDING_REDO_REVIEW: "bg-rose-50 text-rose-700 ring-rose-600/25",
  REWORK: "bg-orange-50 text-orange-700 ring-orange-600/30",
  REDO_REQUIRED: "bg-orange-50 text-orange-700 ring-orange-600/30",
  REVERSED: "bg-amber-50 text-amber-700 ring-amber-600/30",
  UNPAID: "bg-amber-50 text-amber-700 ring-amber-600/30",

  // Info / In Progress — Blue
  PARTIALLY_FULFILLED: "bg-blue-50 text-blue-700 ring-blue-600/25",
  IN_PROGRESS: "bg-blue-50 text-blue-700 ring-blue-600/25",
  SUBMITTED: "bg-blue-50 text-blue-700 ring-blue-600/25",
  PARTIALLY_PAID: "bg-blue-50 text-blue-700 ring-blue-600/25",

  // Danger — Rose
  REJECTED: "bg-rose-50 text-rose-700 ring-rose-600/25",
  RETURNED: "bg-rose-50 text-rose-700 ring-rose-600/25",
  CANCELLED: "bg-rose-50 text-rose-700 ring-rose-600/25",
  DISPUTED: "bg-rose-50 text-rose-700 ring-rose-600/25",

  // Neutral / On Hold
  DRAFT: "bg-slate-100 text-slate-700 ring-slate-200",
  ON_HOLD: "bg-slate-100 text-slate-700 ring-slate-200",

  // Special / Payroll / Violet
  ADVANCE_OUTSTANDING: "bg-indigo-50 text-indigo-700 ring-indigo-200",
  OVERPAID: "bg-purple-50 text-purple-700 ring-purple-200",
};

export function Badge({ value, className }: { value?: string | null; className?: string }) {
  const safeValue = value ?? "";
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset capitalize",
        badgeStyles[safeValue] ?? "bg-slate-100 text-slate-700 ring-slate-200",
        className,
      )}
    >
      {safeValue === "REDO_REQUIRED"
        ? "redo"
        : safeValue === "PENDING_ADMIN_APPROVAL"
          ? "pending admin approval"
          : safeValue === "PENDING_CLIENT_APPROVAL"
            ? "pending client approval"
            : safeValue.toLowerCase().replaceAll("_", " ")}
    </span>
  );
}

export function EmptyState({
  title,
  children,
}: PropsWithChildren<{ title: string }>) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3.5 grid h-12 w-12 place-items-center rounded-2xl bg-[#F5F7FB] border border-[#E5EAF2] text-[#69768B]">
        <Inbox size={22} />
      </div>
      <p className="text-sm font-semibold text-[#17243B]">{title}</p>
      <div className="mt-1 max-w-sm text-xs leading-relaxed text-[#69768B]">{children}</div>
    </div>
  );
}

export function ErrorNotice({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex items-center gap-2.5 rounded-xl border border-[#E05252]/25 bg-[#E05252]/8 px-4 py-3 text-sm font-medium text-[#E05252]"
    >
      <AlertCircle size={17} className="shrink-0 text-[#E05252]" />
      <span>{message}</span>
    </div>
  );
}

export function Dialog({
  open,
  title,
  onClose,
  children,
  className,
  contentClassName,
  headerContent,
  ...props
}: PropsWithChildren<
  DialogHTMLAttributes<HTMLDialogElement> & {
    open: boolean;
    title: string;
    onClose(): void;
    contentClassName?: string;
    headerContent?: ReactNode;
  }
>) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      aria-labelledby={titleId}
      className={cn(
        "erp-modal-surface m-auto max-h-[85vh] w-[min(46rem,calc(100%-2rem))] overflow-visible border border-slate-200/90 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/60 backdrop:backdrop-blur-sm animate-modal-pop",
        className
      )}
      {...props}
    >
      <div className="flex max-h-[85vh] min-h-0 w-full flex-col">
        <div className="erp-modal-header flex shrink-0 items-start justify-between gap-4 border-b border-slate-100 bg-white px-5 pb-3 pt-5 sm:px-6 sm:pb-3.5 sm:pt-6">
          <h2
            id={titleId}
            className="text-base sm:text-lg font-bold tracking-tight text-slate-900 text-balance"
          >
            {title}
          </h2>
          <div className="flex shrink-0 items-center gap-2">
            {headerContent}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-[#4F46E5]"
          >
            ×
          </button>
          </div>
        </div>
        <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 sm:p-6", contentClassName)}>{children}</div>
      </div>
    </dialog>
  );
}
