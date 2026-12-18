import { useRef, useState } from "react";
import { api } from "../../lib/api";
import { AdjustmentDialog } from "./ManualAttendanceControls";

export type LabourFine = {
  rate: number | null;
  fixedPaise: number | null;
  reason: string;
  recordedPaise: number;
  appliedPaise: number;
  authorizedPaise?: number;
  deductedPaise?: number;
  status?: "AUTHORIZED" | "AWAITING_CLEARANCE" | "EXCEEDS_LIMIT" | "DEDUCTED" | "INELIGIBLE";
};

export function LabourFineDialog({ name, date, projectId, attendanceId, fine, onClose, onSaved, onBusy }: {
  name: string;
  date: string;
  projectId: string;
  attendanceId: string;
  fine: LabourFine | null;
  onClose: () => void;
  onSaved: (fine: LabourFine | null) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(false);
  const current = fine?.rate != null ? { rate: fine.rate } : fine?.fixedPaise != null ? { fixedPaise: fine.fixedPaise } : null;

  const wageDeductionApplied = (fine?.authorizedPaise ?? fine?.appliedPaise ?? 0) > 0;
  const validationHint = fine?.status === "EXCEEDS_LIMIT"
      ? "This fine exceeds the permitted statutory deduction limit and was not applied to wages."
      : fine?.status === "INELIGIBLE"
        ? "This fine does not meet the requirements for a wage deduction and was not applied."
        : undefined;

  return <AdjustmentDialog name={name} isFine current={current} reason={fine?.reason ?? ""} locked={false}
    busy={saving} saveError={error} fineInfo={{ date, applied: wageDeductionApplied, deductionLabel: "wage", recordedPaise: fine?.recordedPaise,
      unappliedHint: validationHint }}
    onClose={() => { if (!request.current) onClose(); }} onSave={async (amount, reason) => {
      if (request.current) return;
      request.current = true;
      setSaving(true);
      onBusy?.(true);
      setError("");
      try {
        const response = await api<{ fine: LabourFine | null }>(
          `/projects/${encodeURIComponent(projectId)}/attendance/${encodeURIComponent(attendanceId)}/fine`,
          { method: "PUT", body: JSON.stringify({ fine: amount ? { ...amount, reason } : null }) },
        );
        onSaved(response.fine);
        onClose();
      } catch (error) {
        setError(error instanceof Error ? error.message : "Could not save the fine.");
      } finally {
        request.current = false;
        setSaving(false);
        onBusy?.(false);
      }
    }} />;
}
