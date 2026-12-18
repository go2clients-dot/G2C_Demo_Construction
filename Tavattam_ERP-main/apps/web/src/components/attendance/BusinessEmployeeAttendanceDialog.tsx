import { useId, useRef, type ReactNode } from "react";
import { Dialog } from "../ui";

export const businessEmployeeTabs = ["Attendance Log", "Attendance", "Payment", "Salary Statement", "Live Tracking"] as const;
export type BusinessEmployeeTab = (typeof businessEmployeeTabs)[number];

export function BusinessEmployeeAttendanceDialog<T extends BusinessEmployeeTab | "Salary" | "Payroll Summary">({ employee, availableTabs, tab, onTabChange, busy, onClose, children }: {
  employee: { name: string; department?: string | null; designation?: string | null };
  availableTabs: readonly T[];
  tab: T;
  onTabChange: (tab: T) => void;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const tabId = (value: T) => `${id}-tab-${availableTabs.indexOf(value)}`;
  const tracking = tab === "Live Tracking";
  const details = [employee.department, employee.designation].filter(Boolean).join(" · ");
  return (
    <Dialog open title={employee.name} onClose={() => { if (!busy) onClose(); }}
      className="h-[min(85dvh,48rem)] w-[min(66rem,calc(100%-1rem))] [&>div]:h-full"
      contentClassName="flex flex-col overflow-hidden p-0 sm:p-0"
      headerContent={details && <span title={details} className="max-w-[40vw] truncate text-xs text-slate-600 sm:max-w-none">{details}</span>}>
      <div role="tablist" aria-label="Employee record" className="flex shrink-0 flex-wrap border-b border-slate-200 px-3 sm:px-6">
        {availableTabs.map((value, index) => (
          <button key={value} ref={(button) => { buttons.current[index] = button; }} type="button" role="tab"
            id={tabId(value)} aria-controls={`${id}-panel`} aria-selected={value === tab} tabIndex={value === tab ? 0 : -1}
            disabled={busy} onClick={() => onTabChange(value)}
            onKeyDown={(event) => {
              const last = availableTabs.length - 1;
              let next: number;
              switch (event.key) {
                case "ArrowLeft": next = index === 0 ? last : index - 1; break;
                case "ArrowRight": next = index === last ? 0 : index + 1; break;
                case "Home": next = 0; break;
                case "End": next = last; break;
                default: return;
              }
              event.preventDefault();
              onTabChange(availableTabs[next]!);
              buttons.current[next]?.focus();
            }}
            className="border-b-2 border-transparent px-2.5 py-2 text-sm font-medium text-slate-600 transition-colors aria-selected:border-blue-600 aria-selected:text-blue-700 disabled:opacity-60 sm:px-3">
            {value}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={tabId(tab)} tabIndex={0} aria-busy={busy}
        className={tracking ? "min-h-0 flex-1 overflow-hidden" : "min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6"}>
        {children}
      </div>
    </Dialog>
  );
}
