import { useState, type FormEvent } from "react";
import type { EmployeeGeofencePunch, EmployeeGeofenceResult } from "@tavattam/shared";
import { api } from "../../lib/api";
import { Button, Dialog, ErrorNotice, Input } from "../ui";
import { EmployeeGeofenceDetails, geofencePunchLabel } from "./EmployeeGeofenceDetails";

export function EmployeeGeofenceReviewDialog({ attendanceId, fullName, stage, result, onClose, onReviewed, embedded, onBusy }: {
  attendanceId: string;
  fullName: string;
  stage: EmployeeGeofencePunch;
  result: EmployeeGeofenceResult;
  onClose: () => void;
  onReviewed: () => void;
  embedded?: boolean; onBusy?: (busy: boolean) => void;
}) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || note.trim().length < 3) return;
    setSaving(true);
    onBusy?.(true);
    setError("");
    try {
      await api(`/employee-attendance/${attendanceId}/geofence-review`, {
        method: "PATCH",
        body: JSON.stringify({ stage, note: note.trim() }),
      });
      onReviewed();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the location review.");
    } finally {
      setSaving(false);
      onBusy?.(false);
    }
  }

  const content = (
      <form onSubmit={submit} className="space-y-4">
        {embedded && <h3 className="font-semibold">Review {geofencePunchLabel[stage].toLowerCase()} location</h3>}
        <EmployeeGeofenceDetails results={{ [stage]: result }} />
        {error && <ErrorNotice message={error} />}
        <label className="block space-y-1 text-sm">
          <span>Review note</span>
          <Input value={note} onChange={(event) => setNote(event.target.value)} minLength={3}
            maxLength={500} required disabled={saving} />
        </label>
        <div className="flex gap-2">
          {embedded && <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>Back to log</Button>}
          <Button type="submit" disabled={saving || note.trim().length < 3}>Record review</Button>
        </div>
      </form>
  );
  return embedded ? content : (
    <Dialog open title={`Review ${geofencePunchLabel[stage].toLowerCase()} location for ${fullName}`}
      onClose={() => { if (!saving) onClose(); }}>
      {content}
    </Dialog>
  );
}
