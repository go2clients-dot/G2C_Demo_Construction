import { z } from "zod";
import { ATTENDANCE_EDGE_IP, directAttendanceEdgeIp, hasValidGpsCoordinates, type EmployeeAttendanceCaptureRequirements } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import type { resolveEmployeeVerification } from "./employee-attendance-configuration.service";
import { evaluateEmployeeGeofence, type EmployeeGeofenceSnapshot } from "./employee-geofence.service";

type Verification = ReturnType<typeof resolveEmployeeVerification>;

type Address = { bits: number; value: bigint };
const ipv4 = z.ipv4();
const ipv6 = z.ipv6();

function parseAddress(input: string): Address | undefined {
  if (ipv4.safeParse(input).success) {
    return { bits: 32, value: input.split(".").reduce((value, octet) => (value << 8n) + BigInt(octet), 0n) };
  }
  if (!ipv6.safeParse(input).success || input.includes("%")) return;
  const url = `http://[${input}]`;
  if (!URL.canParse(url)) return;
  const canonical = new URL(url).hostname.slice(1, -1);
  const [left, right] = canonical.split("::");
  const start = left ? left.split(":") : [];
  const end = right ? right.split(":") : [];
  const groups = right === undefined ? start : [...start, ...Array<string>(8 - start.length - end.length).fill("0"), ...end];
  const value = groups.reduce((address, group) => (address << 16n) + BigInt(`0x${group}`), 0n);
  return value >> 32n === 0xffffn ? { bits: 32, value: value & 0xffffffffn } : { bits: 128, value };
}

export function isApprovedPunchIp(clientIp: string | null, storedIps: string | null | undefined): boolean {
  const client = clientIp && parseAddress(clientIp);
  if (!client || !storedIps) return false;
  let entries: unknown;
  try { entries = JSON.parse(storedIps); } catch { return false; }
  if (!Array.isArray(entries)) return false;
  return entries.some((entry: unknown) => {
    if (typeof entry !== "string") return false;
    const [input, prefix, extra] = entry.trim().split("/");
    const address = input && parseAddress(input);
    if (!address || address.bits !== client.bits || extra !== undefined) return false;
    if (prefix === undefined) return client.value === address.value;
    if (!/^\d{1,3}$/.test(prefix) || Number(prefix) <= 0 || Number(prefix) > address.bits) return false;
    const shift = BigInt(address.bits - Number(prefix));
    return client.value >> shift === address.value >> shift;
  });
}

export function trustedPunchIp(request: Request): string | null {
  const source = request.cf;
  const address = source && Object.hasOwn(source, ATTENDANCE_EDGE_IP)
    ? source[ATTENDANCE_EDGE_IP] : directAttendanceEdgeIp(request);
  return typeof address === "string" && parseAddress(address) ? address : null;
}

export function employeePunchCaptureRequirements(
  current: Verification, checkout: Verification, checkInFence: boolean, checkOutFence: boolean,
): EmployeeAttendanceCaptureRequirements {
  function location(verification: Verification, fence: boolean) {
    const mode = verification.verificationMode;
    if (verification.liveTracking || fence || mode === "GPS" || mode === "GPS_AND_IP") return "REQUIRED";
    return mode === "GPS_OR_IP" ? "OPTIONAL" : "OFF";
  }
  return {
    selfieRequired: current.selfieRequired,
    checkOutSelfieRequired: checkout.selfieRequired,
    anywhereGps: current.liveTracking,
    checkInLocation: location(current, checkInFence),
    checkOutLocation: location(checkout, checkOutFence),
  };
}

export function verifyEmployeePunch(
  verification: Verification,
  input: Parameters<typeof evaluateEmployeeGeofence>[1],
  ipVerified: boolean,
  workplace: EmployeeGeofenceSnapshot,
  geofence?: EmployeeGeofenceSnapshot,
  previewLocation = false,
) {
  const mode = verification.verificationMode;
  const hasGps = hasValidGpsCoordinates(input.latitude, input.longitude);
  if (verification.liveTracking && !hasGps) {
    throw new ApiError(422, "GPS_REQUIRED", "GPS coordinates are required for attendance.");
  }
  const fence = geofence && evaluateEmployeeGeofence(geofence, input);
  if (fence && (fence.blocked || fence.status === "UNAVAILABLE" || fence.status === "LOW_ACCURACY")) {
    return { blocked: { ...fence, blocked: true } };
  }
  const gps = mode === "GPS" || mode === "GPS_AND_IP" || mode === "GPS_OR_IP"
    ? fence ?? evaluateEmployeeGeofence(workplace, input) : undefined;
  // The configured outside action can accept a location for warning or review.
  const capturesGps = hasGps && input.accuracy != null && input.accuracy <= workplace.maxAccuracyMeters;
  const gpsVerified = gps?.status === "INSIDE" || (gps?.status === "EXEMPT" ? capturesGps : Boolean(fence));
  if ((mode === "IP" || mode === "GPS_AND_IP") && !ipVerified) {
    throw new ApiError(403, "UNAPPROVED_IP", "Your IP address is not on the approved workplace network.");
  }
  if ((mode === "GPS" || mode === "GPS_AND_IP" || (mode === "GPS_OR_IP" && !ipVerified)) && !gpsVerified) {
    if (mode === "GPS_OR_IP") {
      throw new ApiError(403, "VERIFICATION_FAILED", "Use an approved workplace network or verify your workplace GPS location.");
    }
    if (!hasGps) throw new ApiError(422, "GPS_REQUIRED", "GPS coordinates are required for attendance.");
    if (gps?.status === "LOW_ACCURACY" || (gps?.status === "EXEMPT" && !capturesGps)) {
      throw new ApiError(422, "INSUFFICIENT_GPS_ACCURACY", "GPS accuracy is too low. Move to an open area and retry.");
    }
    if (previewLocation && gps?.status === "NO_PERMITTED_LOCATION") {
      throw new ApiError(422, "LOCATION_NOT_CONFIGURED", "Attendance location not configured. Contact administrator.");
    }
    if (previewLocation && gps && (gps.status === "RESTRICTED" || gps.status === "UNCERTAIN")) {
      return { blocked: { ...gps, blocked: true } };
    }
    throw new ApiError(403, "OUTSIDE_WORKPLACE", "You are outside approved workplace locations.");
  }
  return { geofence: fence, workplace: fence ?? (gpsVerified ? gps : undefined) };
}
