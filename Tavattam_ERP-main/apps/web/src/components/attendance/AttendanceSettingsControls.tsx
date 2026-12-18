import type { ReactNode } from "react";
import { useId } from "react";
import { Info } from "lucide-react";
import { cn } from "../../lib/utils";

interface VerificationToggleSwitchProps {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  help?: string;
  modalHelp?: ReactNode;
  compact?: boolean;
  className?: string;
  disabled?: boolean;
}

export function SettingsInfo({ label, text }: { label: string; text: string }) {
  const tooltipId = useId();

  return (
    <button
      type="button"
      aria-label={label}
      aria-describedby={tooltipId}
      onClick={(event) => event.currentTarget.focus()}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.currentTarget.blur();
      }}
      className="group relative grid h-6 w-6 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600"
    >
      <Info size={14} aria-hidden="true" />
      <span
        id={tooltipId}
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 w-44 -translate-x-1/2 rounded-lg bg-slate-900 px-2.5 py-2 text-left text-xs font-normal text-white opacity-0 shadow-md transition-opacity group-hover:opacity-100 group-focus:opacity-100"
      >
        {text}
      </span>
    </button>
  );
}

export function VerificationToggleSwitch({
  id,
  checked,
  onChange,
  label,
  description,
  help,
  modalHelp,
  compact = false,
  className,
  disabled,
}: VerificationToggleSwitchProps) {
  return (
    <div className={cn("flex gap-2", compact ? "justify-start" : "justify-between", description ? "items-start" : "items-center", className)}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center">
          <h4 className="text-sm font-bold text-stone-900">
            <label htmlFor={id} className={disabled ? undefined : "cursor-pointer"}>{label}</label>
          </h4>
          {help && <SettingsInfo label={label + " help"} text={help} />}
          {modalHelp}
        </div>
        {description && <p className="text-xs text-stone-500">{description}</p>}
      </div>

      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
          checked ? "bg-blue-600" : "bg-stone-300",
        )}
      >
        <span
          className={cn(
            "pointer-events-none h-5 w-5 rounded-full bg-white shadow transition-transform duration-200",
            checked && "translate-x-5",
          )}
        />
      </button>
    </div>
  );
}
