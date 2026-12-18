import { useState } from "react";
import type { EmployeeOvertimeResult } from "@tavattam/shared";
import { api } from "../../lib/api";
import { Button, Dialog, ErrorNotice, Input } from "../ui";
import { EmployeeOvertimeDetails } from "./EmployeeOvertimeDetails";

export function EmployeeOvertimeReviewDialog({ attendanceId, fullName, overtime, onClose, onReviewed, embedded, onBusy }: {
  attendanceId: string;
  fullName: string;
  overtime: EmployeeOvertimeResult;
  onClose: () => void;
  onReviewed: () => void;
  embedded?: boolean;
  onBusy?: (busy: boolean) => void;
}) {
  const [reason, setReason] = useState("");
  const [minutes, setMinutes] = useState(String(overtime.eligibleMinutes));
  const validMinutes = Number.isInteger(Number(minutes)) && Number(minutes) > 0 && Number(minutes) <= overtime.eligibleMinutes;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function review(decision: "APPROVED" | "REJECTED") {
    if (saving || reason.trim().length < 3 || (decision === "APPROVED" && !validMinutes)) return;
    setSaving(true);
    onBusy?.(true);
    setError("");
    try {
      await api(`/employee-attendance/${attendanceId}/overtime-review`, {
        method: "PATCH",
        body: JSON.stringify({ decision, reason: reason.trim(),
          verifiedMinutes: overtime.statutoryReview && decision === "APPROVED" ? Number(minutes) : undefined }),
      });
      onReviewed();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the overtime review.");
    } finally {
      setSaving(false);
      onBusy?.(false);
    }
  }

  const content = (
      <div className="space-y-4">
        <EmployeeOvertimeDetails overtime={overtime} />
        {overtime.statutoryReview && (
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Confirmed payable minutes</span>
            <Input type="number" min={1} max={overtime.eligibleMinutes} step={1} value={minutes}
              onChange={(event) => setMinutes(event.target.value)} disabled={saving} />
            <span className="block text-xs text-slate-600">Confirm statutory entitlement before approving. Reject only if no recorded minutes qualify.</span>
          </label>
        )}
        {error && <ErrorNotice message={error} />}
        <label className="block space-y-1 text-sm">
          <span>Review reason</span>
          <Input value={reason} onChange={(event) => setReason(event.target.value)}
            placeholder="Enter at least 3 characters" maxLength={500} disabled={saving} />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          {embedded && <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>Back to overtime</Button>}
          <Button type="button" variant="secondary" disabled={saving || reason.trim().length < 3}
            onClick={() => void review("REJECTED")}>Reject</Button>
          <Button type="button" disabled={saving || reason.trim().length < 3 || !validMinutes}
            onClick={() => void review("APPROVED")}>{validMinutes ? `Approve ${Number(minutes)} min` : "Approve"}</Button>
        </div>
      </div>
  );
  return embedded ? content : (
    <Dialog open title={`Review overtime for ${fullName}`} onClose={() => { if (!saving) onClose(); }}>
      {content}
    </Dialog>
  );
}
