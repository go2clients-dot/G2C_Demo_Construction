import type { EmployeeGeofenceAttempt, EmployeeGeofencePunch, EmployeeGeofenceResult, EmployeeGeofenceResults } from "@tavattam/shared";
import { Button } from "../ui";

const labels: Record<EmployeeGeofenceResult["status"], string> = {
  INSIDE: "Within permitted workplace",
  EXEMPT: "Geofence exemption",
  OUTSIDE_WARNING: "Outside workplace · warning",
  REVIEW_REQUIRED: "Outside workplace · review required",
  RESTRICTED: "Outside workplace · punch blocked",
  UNAVAILABLE: "Location unavailable",
  LOW_ACCURACY: "GPS accuracy insufficient",
  UNCERTAIN: "Location uncertain at workplace boundary",
  NO_PERMITTED_LOCATION: "No permitted workplace configured",
};

export const geofencePunchLabel: Record<EmployeeGeofencePunch, string> = {
  checkIn: "Check-in", checkOut: "Checkout",
};

export function EmployeeGeofenceDetails({ results, blocked, onReview }: {
  results?: EmployeeGeofenceResults;
  blocked?: EmployeeGeofenceAttempt;
  onReview?: (stage: EmployeeGeofencePunch, result: EmployeeGeofenceResult) => void;
}) {
  if (!results && !blocked) return null;
  const stages = (["checkIn", "checkOut"] as const).flatMap((stage) => {
    const result = results?.[stage];
    return result ? [{ stage, result }] : [];
  });
  return (
    <div className="space-y-1 text-[11px] leading-snug">
      {[...stages, ...(blocked ? [blocked] : [])].map(({ stage, result }) => (
        <div key={`${stage}-${result.blocked}`} className="rounded-md bg-stone-50 px-2 py-1 text-stone-700">
          <p className={result.status === "INSIDE" ? "font-medium text-emerald-800" : "font-medium"}>
            {geofencePunchLabel[stage]} · {result.review ? "Outside workplace · reviewed" : labels[result.status]}
            {result.blocked && result.status !== "RESTRICTED" ? " · punch blocked" : ""}
          </p>
          {result.location && result.distanceMeters !== null && (
            <p>{result.location.name} · {result.distanceMeters} m away · radius {result.location.radiusMeters} m</p>
          )}
          {result.accuracyMeters !== null && <p>GPS accuracy ±{Math.round(result.accuracyMeters)} m</p>}
          {result.review && <p className="break-words">Review note — {result.review.note}</p>}
          {onReview && result.status === "REVIEW_REQUIRED" && !result.review && (
            <Button type="button" variant="secondary" className="mt-1 h-7 text-xs" onClick={() => onReview(stage, result)}>
              Review location
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
