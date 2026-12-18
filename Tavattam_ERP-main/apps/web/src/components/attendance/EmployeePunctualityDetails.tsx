import type { EmployeeLatePolicyDecision, EmployeePunctualityMetric, EmployeePunctualityReport } from "@tavattam/shared";

const labels: Record<EmployeePunctualityMetric["status"], string> = {
  DISABLED: "Rule disabled",
  NOT_RECORDED: "Punch not recorded",
  EXCUSED: "Excused",
  ON_TIME: "No violation",
  WITHIN_LIMIT: "Within limit",
  LIMIT_EXCEEDED: "Limit exceeded",
  REVIEW_REQUIRED: "Flagged for review",
};
const policyLabels: Record<EmployeeLatePolicyDecision["status"], string> = {
  ON_TIME: "On time", EXCUSED: "Excused", WITHIN_LIMIT: "Within allowance",
  UNMATCHED: "No matching condition", NO_DEDUCTION: "No deduction", REVIEW_REQUIRED: "Review required",
};

export function EmployeePunctualityDetails({ report, kind }: {
  report?: EmployeePunctualityReport | null;
  kind?: "late" | "early";
}) {
  if (!report) return null;
  return (
    <div className="space-y-1 text-[11px] leading-snug text-stone-600">
      {(kind ? [kind] : ["late", "early"] as const).map((type) => {
        const metric = report[type];
        const policy = type === "late" ? report.latePolicy : report.earlyDeparturePolicy;
        const flagged = metric.status === "REVIEW_REQUIRED";
        return (
          <div key={type}>
            <span className="font-semibold">{type === "late" ? "Late" : "Early"} {metric.minutes} min</span>
            <span className={flagged ? "font-semibold text-red-700" : undefined}> · {policy ? policyLabels[policy.status] : labels[metric.status]}</span>
            <span className="block">{policy && `${policy.policyName} · `}{metric.monthlyCount} this month · limit {metric.monthlyLimit}</span>
          </div>
        );
      })}
    </div>
  );
}
