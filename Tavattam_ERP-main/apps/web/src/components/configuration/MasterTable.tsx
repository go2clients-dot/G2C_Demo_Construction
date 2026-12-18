import { Check, Pencil, Power, Search, Trash2 } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button, Input } from "../ui";
import { cn } from "../../lib/utils";

export const masterListClass = "space-y-4 sm:space-y-6";
export const masterHeadingClass = "text-xl font-bold tracking-tight text-[#17243B] sm:text-2xl";
export const masterToolbarClass = "flex flex-wrap items-center justify-between gap-3";
export const masterFilterClass = "flex flex-wrap items-center gap-2.5";
export const masterAddClass = "h-9 gap-1.5 px-3 text-xs";
export const masterSurfaceClass = "overflow-hidden rounded-xl border border-[#E5EAF2] bg-white";
export const masterRowClass = "transition-colors hover:bg-[#F5F7FB]/50";
export const masterActionsClass = "inline-flex shrink-0 items-center justify-end gap-1";

export function MasterTable({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(masterSurfaceClass, "overflow-x-auto", className)}>
    <table className="w-full text-left text-xs text-[#17243B] [&_th]:px-4 [&_th]:py-2.5 [&_th]:font-semibold [&_td]:px-4 [&_td]:py-2 [&_td]:align-middle [&_thead]:border-b [&_thead]:border-[#E5EAF2] [&_thead]:bg-[#F5F7FB] [&_thead]:text-[#69768B] [&_tbody]:divide-y [&_tbody]:divide-[#E5EAF2]">
      {children}
    </table>
  </div>;
}

export function MasterStatus({ active }: { active: boolean }) {
  return <span className={cn("inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold",
    active ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-stone-200 bg-stone-100 text-stone-600")}>
    {active ? "Active" : "Inactive"}
  </span>;
}

export function MasterIconButton({ label, title = label, tone = "default", className, children, ...props }: Omit<ComponentProps<typeof Button>, "variant"> & {
  label: string;
  tone?: "default" | "danger" | "activate" | "deactivate";
}) {
  return <Button {...props} type="button" variant="ghost" aria-label={label} title={title}
    className={cn("h-8 w-8 shrink-0 rounded-lg border border-[#E5EAF2] bg-white p-0",
      tone === "danger" ? "text-rose-600 hover:bg-rose-50 hover:text-rose-700"
        : tone === "activate" ? "text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800"
        : tone === "deactivate" ? "text-amber-700 hover:bg-amber-50 hover:text-amber-800"
        : "text-[#345CF4] hover:bg-[#F5F7FB] hover:text-[#2347D6]", className)}>
    {children}
  </Button>;
}

export function MasterActions({ name, active, onEdit, onToggle, onDelete, disabled, toggleDisabled, deleteDisabled, deleteUnavailableReason }: {
  name: string;
  active?: boolean;
  onEdit?: () => void;
  onToggle?: () => void;
  onDelete?: () => void;
  disabled?: boolean;
  toggleDisabled?: boolean;
  deleteDisabled?: boolean;
  deleteUnavailableReason?: string;
}) {
  return <div className={masterActionsClass}>
    {onEdit && <MasterIconButton label={`Edit ${name}`} disabled={disabled} onClick={onEdit}><Pencil size={14} /></MasterIconButton>}
    {onToggle && <MasterIconButton label={`${active ? "Deactivate" : "Activate"} ${name}`} tone={active ? "deactivate" : "activate"}
      disabled={disabled || toggleDisabled} onClick={onToggle}>{active ? <Power size={14} /> : <Check size={14} />}</MasterIconButton>}
    {onDelete && <MasterIconButton label={`Delete ${name}`} tone="danger" disabled={disabled || deleteDisabled} onClick={onDelete}><Trash2 size={14} /></MasterIconButton>}
    {deleteUnavailableReason && <MasterIconButton label={`Delete ${name}. ${deleteUnavailableReason}`} title={deleteUnavailableReason}
      aria-disabled="true" className="cursor-not-allowed text-slate-400 hover:bg-white hover:text-slate-400"><Trash2 size={14} /></MasterIconButton>}
  </div>;
}

export function MasterSearch({ className, ...props }: ComponentProps<typeof Input>) {
  return <div className={cn("relative min-w-0 w-full flex-1 sm:max-w-md", className)}>
    <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#69768B]" aria-hidden="true" />
    <Input {...props} type="search" aria-label={props["aria-label"] ?? props.placeholder} className="h-10 pl-9 text-xs" />
  </div>;
}
