import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { WorkingTimeRange } from "@tavattam/shared";
import { Button, Input } from "../ui";
import { IconAction } from "./EmployeeGroupAssignments";

export type WorkingHoursCorrectionData = {
  excluded: (WorkingTimeRange & { name: string })[];
  worked: WorkingTimeRange[];
};

const localOffset = 330 * 60_000;
const localInput = (time: number) => new Date(time + localOffset).toISOString().slice(0, -1);
const localTimeLabel = (time: number) => new Date(time).toLocaleString("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
});

export function WorkedExcludedTimeCorrection({ data, reason, onReasonChange, saving, onSave }: {
  data: WorkingHoursCorrectionData;
  reason: string;
  onReasonChange: (reason: string) => void;
  saving: boolean;
  onSave: (worked: WorkingTimeRange[]) => void;
}) {
  const [rows, setRows] = useState(() => data.worked.map(({ start, end }) => ({
    from: localInput(start), to: localInput(end),
  })));
  const worked = rows.map(({ from, to }) => ({
    start: Date.parse(`${from}+05:30`), end: Date.parse(`${to}+05:30`),
  })).sort((a, b) => a.start - b.start);
  const valid = worked.every((row, index) => row.start < row.end &&
    data.excluded.some((range) => row.start >= range.start && row.end <= range.end) &&
    (index === 0 || row.start >= worked[index - 1]!.end));
  const changed = JSON.stringify(worked) !== JSON.stringify(data.worked);
  const nextRange = data.excluded.find((range) => !worked.some((span) => span.start < range.end && span.end > range.start));

  function update(index: number, field: "from" | "to", value: string) {
    setRows((current) => current.map((row, i) => i === index ? { ...row, [field]: value } : row));
  }

  return (
    <section className="space-y-2 rounded-lg border border-stone-200 p-3" aria-labelledby="worked-time-title">
      <h3 id="worked-time-title" className="text-sm font-semibold">Work During Excluded Time</h3>
      <ul className="text-xs text-stone-600">
        {data.excluded.map((range) => (
          <li key={range.start}>{range.name} · {localTimeLabel(range.start)} – {localTimeLabel(range.end)}</li>
        ))}
      </ul>
      {rows.map((row, index) => (
        <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
          <label className="min-w-0 text-xs">Worked From
            <Input aria-label={`Worked from ${index + 1}`} className="min-w-0 px-2" type="datetime-local" step="0.001" value={row.from}
              disabled={saving} onChange={(event) => update(index, "from", event.target.value)} />
          </label>
          <label className="min-w-0 text-xs">Worked To
            <Input aria-label={`Worked to ${index + 1}`} className="min-w-0 px-2" type="datetime-local" step="0.001" value={row.to}
              disabled={saving} onChange={(event) => update(index, "to", event.target.value)} />
          </label>
          <div className="grid h-10 place-items-center">
            <IconAction label={`Remove worked time ${index + 1}`} disabled={saving}
              onClick={() => setRows(rows.filter((_, i) => i !== index))}><Trash2 size={15} aria-hidden="true" /></IconAction>
          </div>
        </div>
      ))}
      {!valid && <p role="alert" className="text-xs text-red-700">Use non-overlapping times within the listed intervals.</p>}
      <label className="block space-y-1 text-xs font-semibold">
        <span>Reason for Correction</span>
        <Input value={reason} onChange={(event) => onReasonChange(event.target.value)}
          maxLength={500} disabled={saving} placeholder="Enter at least 3 characters" />
      </label>
      <div className="flex flex-wrap justify-between gap-2">
        <Button type="button" variant="secondary" className="h-8 text-xs" disabled={saving || rows.length >= 40}
          onClick={() => setRows([...rows, {
            from: nextRange ? localInput(nextRange.start) : "", to: nextRange ? localInput(nextRange.end) : "",
          }])}><Plus size={14} /> Add Worked Time</Button>
        <Button type="button" className="h-8 text-xs" disabled={saving || reason.trim().length < 3 || !valid || !changed}
          onClick={() => onSave(worked)}>{saving ? "Saving…" : "Save Worked Time"}</Button>
      </div>
    </section>
  );
}
