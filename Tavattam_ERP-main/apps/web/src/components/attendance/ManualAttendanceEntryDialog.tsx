import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { ModernSelect } from "../../pages/NewProjectPage";
import { Button, Dialog, ErrorNotice, Input } from "../ui";

export type ManualAttendanceAction = { employeeId: string; fullName: string; date: string; kind: "leave"; isPaid: boolean };

export function ManualAttendanceEntryDialog({ entry, onClose, onSaved, embedded, onBusy }: {
  entry: ManualAttendanceAction; onClose: () => void; onSaved: () => void;
  embedded?: boolean; onBusy?: (busy: boolean) => void;
}) {
  const [reason, setReason] = useState("");
  const [leaveTypeId, setLeaveTypeId] = useState("");
  const [options, setOptions] = useState<{ value: string; label: string }[] | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let current = true;
    const params = new URLSearchParams({ employeeId: entry.employeeId, date: entry.date, isPaid: String(entry.isPaid) });
    api<{ items: { id: string; name: string }[] }>(`/employee-attendance/leave/manual-options?${params}`)
      .then(({ items }) => {
        if (!current) return;
        setOptions(items.map(({ id, name }) => ({ value: id, label: name })));
        if (items.length === 1) setLeaveTypeId(items[0]!.id);
      })
      .catch((err) => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [entry]);

  const canSave = reason.trim().length >= 3 && Boolean(leaveTypeId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !canSave) return;
    setSaving(true);
    onBusy?.(true);
    setError("");
    try {
      await api("/employee-attendance/leave/manual", { method: "POST", body: JSON.stringify({
        employeeId: entry.employeeId, date: entry.date, isPaid: entry.isPaid, leaveTypeId, reason: reason.trim(), dailyReview: true,
      }) });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save attendance.");
    } finally {
      setSaving(false);
      onBusy?.(false);
    }
  }

  const content = (
      <form className="space-y-4" onSubmit={submit}>
        {embedded && <h3 className="font-semibold">Record Leave</h3>}
        {error && <ErrorNotice message={error} />}
        <div>
          <label htmlFor="manual-leave-type" className="label">Leave Type</label>
          <ModernSelect id="manual-leave-type" options={options ?? []} value={leaveTypeId} onChange={setLeaveTypeId}
            placeholder={options ? options.length ? "Select leave type" : "No eligible leave types" : "Loading leave types…"}
            disabled={saving || !options?.length} />
        </div>
        <label className="block text-xs">Reason
          <Input value={reason} maxLength={500} minLength={3} required onChange={(event) => setReason(event.target.value)} />
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving || !canSave}>Send for Approval</Button>
        </div>
      </form>
  );
  return embedded ? content : (
    <Dialog open title={`Record Leave · ${entry.fullName}`}
      onClose={() => { if (!saving) onClose(); }}>
      {content}
    </Dialog>
  );
}
