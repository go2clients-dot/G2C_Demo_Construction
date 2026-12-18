import { useRef, useState } from "react";
import { overtimeMultiplierToValue, type OvertimeMultiplier } from "@tavattam/shared";
import { AdjustmentDialog } from "./ManualAttendanceControls";

const multipliers: Record<number, OvertimeMultiplier> = { 1: "0.5X", 2: "1X", 3: "1.5X", 4: "2X", 5: "2.5X" };

export function LabourOvertimeDialog({ name, date, overtime, locked, onClose, onSave }: {
  name: string;
  date: string;
  overtime: { overtimeMultiplier?: OvertimeMultiplier | null; overtimeFixedPaise?: number | null; overtimeWagePaise: number };
  locked: boolean;
  onClose: () => void;
  onSave: (multiplier: OvertimeMultiplier, fixed: number | null) => Promise<boolean>;
}) {
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const rate = overtimeMultiplierToValue(overtime.overtimeMultiplier) * 2;
  const current = overtime.overtimeFixedPaise != null
    ? { fixedPaise: overtime.overtimeFixedPaise }
    : rate > 0 ? { rate }
      : overtime.overtimeWagePaise > 0 ? { fixedPaise: overtime.overtimeWagePaise } : null;
  return <AdjustmentDialog name={name} isFine={false} current={current} reason="" locked={locked}
    overtimeRates={[1, 2, 3, 4, 5]} overtimeInfo={{ date, amountPaise: overtime.overtimeWagePaise }}
    busy={saving} saveError={error} onClose={() => { if (!busy.current) onClose(); }}
    onSave={async amount => {
      if (busy.current || locked) return;
      if (amount && current && ("rate" in amount
        ? "rate" in current && amount.rate === current.rate
        : "fixedPaise" in current && amount.fixedPaise === current.fixedPaise)) {
        onClose();
        return;
      }
      busy.current = true;
      setSaving(true);
      setError("");
      try {
        const multiplier = amount && "rate" in amount ? multipliers[amount.rate] ?? "NONE" : "NONE";
        if (await onSave(multiplier, amount && "fixedPaise" in amount ? amount.fixedPaise : null)) onClose();
        else setError("Attendance changed. Refresh the page and try again.");
      } catch (error) {
        setError(error instanceof Error ? error.message : "Could not save overtime.");
      } finally {
        busy.current = false;
        setSaving(false);
      }
    }} />;
}
