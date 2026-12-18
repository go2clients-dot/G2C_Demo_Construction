import {
  calculateHaversineDistanceMeters,
  employeeGeofenceRulesSchema,
  hasValidGpsCoordinates,
  type EmployeeGeofenceAttempt,
  type EmployeeGeofenceResult,
  type EmployeeGeofenceRules,
} from "@tavattam/shared";
import { readAttendanceJson } from "./employee-leave-calendar.service";

type PermittedLocation = NonNullable<EmployeeGeofenceResult["location"]> & {
  latitude: number;
  longitude: number;
};

export interface EmployeeGeofenceSnapshot {
  validateCheckIn: boolean;
  validateCheckOut: boolean;
  outsideAction: EmployeeGeofenceRules["outsideAction"];
  exempt: boolean;
  maxAccuracyMeters: number;
  locations: PermittedLocation[];
}

export function readEmployeeGeofenceRules(json?: string | null) {
  return employeeGeofenceRulesSchema.safeParse(readAttendanceJson(json)).data;
}

export function evaluateEmployeeGeofence(
  policy: EmployeeGeofenceSnapshot,
  input: { latitude?: number | null; longitude?: number | null; accuracy?: number | null },
): EmployeeGeofenceResult {
  const { latitude = null, longitude = null, accuracy = null } = input;
  const evidence = { latitude, longitude, accuracyMeters: accuracy, distanceMeters: null, blocked: false };
  if (policy.exempt) return { ...evidence, status: "EXEMPT" };
  const needsVerification = { ...evidence, blocked: policy.outsideAction === "RESTRICT" };
  if (!hasValidGpsCoordinates(latitude, longitude)) return { ...needsVerification, status: "UNAVAILABLE" };
  if (accuracy === null || accuracy <= 0 || accuracy > policy.maxAccuracyMeters) {
    return { ...needsVerification, status: "LOW_ACCURACY" };
  }
  if (policy.locations.length === 0) {
    return { ...needsVerification, status: "NO_PERMITTED_LOCATION" };
  }

  const distances = policy.locations.map(({ latitude: siteLat, longitude: siteLng, ...location }) => ({
    location,
    distance: calculateHaversineDistanceMeters(latitude!, longitude!, siteLat, siteLng),
  })).sort((a, b) => a.distance - b.distance);
  const inside = distances.find(({ distance, location }) => distance + accuracy <= location.radiusMeters);
  const uncertain = distances.find(({ distance, location }) => distance <= location.radiusMeters + accuracy);
  const match = inside ?? uncertain ?? distances[0]!;
  const result = { ...evidence, location: match.location, distanceMeters: Math.round(match.distance) };
  if (inside) return { ...result, status: "INSIDE" };
  if (uncertain) return { ...result, status: "UNCERTAIN", blocked: needsVerification.blocked };
  switch (policy.outsideAction) {
    case "WARN": return { ...result, status: "OUTSIDE_WARNING" };
    case "MANAGER_REVIEW": return { ...result, status: "REVIEW_REQUIRED" };
    case "RESTRICT": return { ...result, status: "RESTRICTED", blocked: true };
  }
}

export const employeeGeofenceMessages = {
  INSIDE: "Within a permitted workplace.",
  EXEMPT: "Employee exempt from geofence validation.",
  OUTSIDE_WARNING: "Location was outside the permitted workplace radius.",
  REVIEW_REQUIRED: "Location was outside the permitted workplace radius and flagged for manager review.",
  RESTRICTED: "You are outside the permitted workplace radius. Move closer and retry.",
  UNAVAILABLE: "Device location was unavailable.",
  LOW_ACCURACY: "GPS accuracy was insufficient to verify the location.",
  UNCERTAIN: "GPS uncertainty overlaps the workplace boundary.",
  NO_PERMITTED_LOCATION: "No permitted workplace with valid coordinates is configured for you.",
} satisfies Record<EmployeeGeofenceResult["status"], string>;

export async function recordBlockedGeofenceAttempt(
  db: D1Database,
  employeeId: string,
  userId: string,
  attendanceDate: string,
  attempt: EmployeeGeofenceAttempt,
  policy: EmployeeGeofenceSnapshot,
) {
  const { result } = attempt;
  await db.prepare(
    `INSERT INTO employee_attendance_gps_attempts (
       id, employee_id, user_id, attendance_date, authorized_location_type, authorized_project_id,
       distance_meters, outcome, geofence_evidence
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 'GEOFENCE_BLOCKED', ?)`,
  ).bind(crypto.randomUUID(), employeeId, userId, attendanceDate, result.location?.type ?? null,
    result.location?.projectId ?? null, result.distanceMeters, JSON.stringify({ ...attempt, policy })).run();
}

export function geofenceDenial(result: EmployeeGeofenceResult) {
  return result.status === "RESTRICTED"
    ? { status: 403, code: "GEOFENCE_RESTRICTED" } as const
    : { status: 422, code: "GEOFENCE_UNVERIFIED" } as const;
}
