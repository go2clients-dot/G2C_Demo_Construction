import type { EmployeeOvertimeResult } from "@tavattam/shared";

const overtimeStatusLabels = { PENDING: "Pending approval", APPROVED: "Approved", REJECTED: "Rejected" };

export function EmployeeOvertimeDetails({ overtime }: { overtime?: EmployeeOvertimeResult | null }) {
  if (!overtime) return null;
  return (
    <div className="space-y-0.5 text-[11px] leading-snug text-stone-600">
      <div className="font-semibold text-stone-800">
        Overtime · {overtime.status ? overtimeStatusLabels[overtime.status] : "No eligible minutes"}
      </div>
      <div>{overtime.actualMinutes} min actual · {overtime.eligibleMinutes} min eligible · {overtime.approvedMinutes} min approved</div>
    </div>
  );
}
