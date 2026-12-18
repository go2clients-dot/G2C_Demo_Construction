import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { formatDateTime } from "../lib/dates";
import { cn } from "../lib/utils";

export function RedoHistoryAccordion({ history }: { history: any[] }) {
  const [open, setOpen] = useState(false);
  if (!history?.length) return null;

  const displayTime = (value: string) =>
    formatDateTime(value).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase());

  return (
    <div className="rounded-lg border border-stone-200 bg-white text-xs">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="flex w-full items-center justify-between gap-3 rounded-lg px-3.5 py-3 text-left transition-colors hover:bg-stone-50">
        <span className="font-bold uppercase tracking-wider text-stone-700">Redo History ({history.length})</span>
        <ChevronDown size={16} className={cn("shrink-0 text-stone-500 transition-transform duration-200", open && "rotate-180")} />
      </button>
      <div className={cn("grid transition-[grid-template-rows,opacity] duration-200 ease-out", open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-3 px-3.5 pb-3.5">
            {history.map((entry) => (
              <div key={entry.requestNumber} className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-lg border border-stone-200 bg-stone-50/70 p-3 sm:grid-cols-2">
                <div><span className="block text-stone-500">Redo request</span><span className="font-semibold text-stone-900">#{entry.requestNumber}</span></div>
                <div className="sm:text-right"><span className="block text-stone-500">Admin decision</span><span className="font-semibold text-stone-900">{entry.decision === "ACCEPTED" ? "Accepted" : entry.decision === "REJECTED" ? "Rejected" : "Pending"}</span></div>
                <div><span className="block text-stone-500">Requested by</span><span className="font-semibold text-stone-900">{entry.requestedBy}</span></div>
                <div className="sm:text-right"><span className="block text-stone-500">Request Date &amp; Time</span><span className="font-semibold text-stone-900">{displayTime(entry.requestedAt)}</span></div>
                <div className="min-w-0 sm:col-span-2"><span className="block text-stone-500">Client's redo reason</span><span className="block whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-semibold text-stone-900">{entry.reason || "Not provided"}</span></div>
                <div className="min-w-0 sm:col-span-2"><span className="block text-stone-500">Admin decision notes</span><span className="block whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-stone-900">{entry.decisionNotes || "—"}</span></div>
                <div><span className="block text-stone-500">Reviewed by</span><span className="font-semibold text-stone-900">{entry.reviewedBy || "—"}</span></div>
                <div className="sm:text-right"><span className="block text-stone-500">Review Date &amp; Time</span><span className="font-semibold text-stone-900">{entry.reviewedAt ? displayTime(entry.reviewedAt) : "—"}</span></div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
