import { useEffect, useState, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  MapPin,
  CheckCircle2,
  AlertCircle,
  Clock,
  ArrowRight,
  Building2,
  ShieldCheck,
  Loader2,
  Navigation,
  RotateCcw,
  Compass,
} from "lucide-react";
import { formatDate } from "../lib/dates";
import { detectCurrentLocation, LocationDetectionError } from "../lib/geolocation";
import { api, ApiClientError } from "../lib/api";
import type { EmployeeAttendanceCaptureRequirements, EmployeeGeofenceResults } from "@tavattam/shared";
import { EmployeeGeofenceDetails } from "./attendance/EmployeeGeofenceDetails";
import { useAuth } from "../auth";
import { Button, Card, Dialog, ErrorNotice, Input } from "./ui";

interface TodayAttendanceRecord {
  id: string;
  employeeId: string;
  attendanceDate: string;
  status: string;
  overtimeMinutes?: number;
  remarks?: string;
  attendanceSource: string;
  authorizedLocationType: "PROJECT" | "OFFICE" | "CAPTURED";
  authorizedLocationName: string;
  distanceMeters?: number | null;
  verificationStatus?: string;
  geofence?: EmployeeGeofenceResults;
  createdAt?: string;
  gpsVerifiedAt?: string;
  checkInTime?: string | null;
  checkOutTime?: string | null;
}

interface SelfAttendanceData {
  hasEmployeeProfile: boolean;
  geofenceCheckInEnabled?: boolean;
  captureRequirements?: EmployeeAttendanceCaptureRequirements;
  today: string;
  employee: {
    id: string;
    fullName: string;
    employeeCode: string;
    designation: string;
  } | null;
  locationConfig: {
    locationType: "PROJECT" | "OFFICE";
    isConfigured: boolean;
    allowedRadiusMeters: number;
    locations: Array<{
      id: string;
      name: string;
      address: string;
      latitude: number;
      longitude: number;
      radiusMeters: number;
    }>;
  } | null;
  todayAttendance: TodayAttendanceRecord | null;
  activeAttendanceId: string | null;
}

export function TodayAttendanceCard() {
  const { user, hasPlanFeature } = useAuth();
  const navigate = useNavigate();
  const isFeatureAvailable = hasPlanFeature("employee_attendance_automation");
  const [data, setData] = useState<SelfAttendanceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Attendance Submission Modal State
  const [modalOpen, setModalOpen] = useState(false);
  const [remarks, setRemarks] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    // Only employees eligible for self-attendance under an active plan feature
    if (!user || user.role === "CLIENT" || !isFeatureAvailable) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setFetchError(null);
    try {
      const res = await api<SelfAttendanceData>("/employee-attendance/me");
      setData(res);
    } catch (err: any) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err?.message || "Unable to check today's attendance status.";
      setFetchError(msg);
    } finally {
      setLoading(false);
    }
  }, [user, isFeatureAvailable]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  // Clients do not have self-attendance.
  // Admins without an employee profile do not see this card.
  // If plan does not entitle employee attendance, do not render this card.
  if (!user || user.role === "CLIENT" || !isFeatureAvailable) {
    return null;
  }

  if (loading) {
    return (
      <Card className="p-4 bg-white border border-stone-200 animate-pulse">
        <div className="flex items-center justify-between">
          <div className="space-y-2">
            <div className="h-4 w-36 bg-stone-200 rounded"></div>
            <div className="h-3 w-56 bg-stone-100 rounded"></div>
          </div>
          <div className="h-9 w-32 bg-stone-200 rounded"></div>
        </div>
      </Card>
    );
  }

  // If the status API fails, display error and Retry option rather than incorrectly showing "Not Marked"
  if (fetchError) {
    return (
      <Card className="p-4 border-amber-200 bg-amber-50/50">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-semibold text-stone-900">
                Attendance Service Temporarily Unavailable
              </h3>
              <p className="text-xs text-stone-600 mt-0.5">{fetchError}</p>
            </div>
          </div>
          <Button
            variant="secondary"
            className="h-8 text-xs shrink-0 self-start sm:self-auto"
            onClick={() => void fetchStatus()}
          >
            <RotateCcw className="h-3.5 w-3.5 mr-1" />
            Retry Check
          </Button>
        </div>
      </Card>
    );
  }

  // Not an employee with an active profile
  if (!data || !data.hasEmployeeProfile) {
    return null;
  }

  const { today, todayAttendance, locationConfig } = data;

  const handleMarkAttendance = async () => {
    if (data.captureRequirements?.selfieRequired) {
      setModalOpen(false);
      navigate("/employee-attendance?mode=self");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      // 1. Detect device GPS using the shared geolocation detector
      let pos: { latitude: number; longitude: number; accuracy: number | null } | undefined;
      try {
        if (data.captureRequirements?.checkInLocation !== "OFF") pos = await detectCurrentLocation();
      } catch (geoErr: any) {
        if (data.captureRequirements?.checkInLocation === "REQUIRED" || (!data.captureRequirements && !data.geofenceCheckInEnabled)) {
          throw new Error(geoErr instanceof LocationDetectionError ? geoErr.message :
            geoErr?.message || "Unable to retrieve device GPS location. Please check browser permissions.");
        }
      }

      // Check device GPS accuracy is sufficient to reliably verify the geofence boundary
      const allowedRadius = data?.locationConfig?.allowedRadiusMeters ?? 50;
      if (!data.captureRequirements && !data.geofenceCheckInEnabled && pos && (pos.accuracy === null || pos.accuracy > allowedRadius)) {
        throw new Error(
          `GPS accuracy is insufficient (±${Math.round(pos.accuracy ?? 0)}m) to reliably verify the ${allowedRadius}-meter geofence boundary. Please move to an open area and click Retry Location.`,
        );
      }

      await api("/employee-attendance/check-in", {
        method: "POST",
        body: JSON.stringify({
          latitude: pos?.latitude,
          longitude: pos?.longitude,
          accuracy: pos?.accuracy ?? (data.captureRequirements || data.geofenceCheckInEnabled ? undefined : 15),
          remarks: remarks.trim(),
        }),
      });

      await fetchStatus();
      setModalOpen(false);
      setRemarks("");
    } catch (err: any) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err?.message || "Failed to check in. Please try again.";
      setSubmitError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  // -------------------------------------------------------------
  // STATE A: TODAY'S ATTENDANCE IS ALREADY MARKED
  // -------------------------------------------------------------
  if (todayAttendance) {
    const formattedStatus = todayAttendance.status.replace(/_/g, " ");
    const isGpsVerified =
      todayAttendance.attendanceSource === "SELF_GPS" ||
      (todayAttendance.distanceMeters !== null &&
        todayAttendance.distanceMeters !== undefined);
    const locationName =
      todayAttendance.authorizedLocationType === "OFFICE"
        ? "Office"
        : todayAttendance.authorizedLocationType === "CAPTURED" ? todayAttendance.authorizedLocationName
        : `Project Site — ${todayAttendance.authorizedLocationName || "Project Site"}`;

    const inTimeRaw = todayAttendance.checkInTime || todayAttendance.gpsVerifiedAt || todayAttendance.createdAt;
    const formattedInTime = inTimeRaw
      ? new Date(inTimeRaw).toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        })
      : null;

    const outTimeRaw = todayAttendance.checkOutTime;
    const formattedOutTime = outTimeRaw
      ? new Date(outTimeRaw).toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        })
      : null;

    return (
      <Card className="p-4 rounded-2xl border border-[#16A085]/25 bg-[#16A085]/5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-stone-500 uppercase tracking-wider">
                Today's Attendance
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 border border-emerald-300 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                <CheckCircle2 size={13} className="text-emerald-700" />
                {data.activeAttendanceId ? "Checked In" : "Attendance Recorded"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-stone-700 mt-1">
              <span className="font-semibold text-stone-900">
                {formattedStatus}
              </span>
              <span className="text-stone-300">•</span>
              <span>{formatDate(todayAttendance.attendanceDate || today)}</span>
              {formattedInTime && (
                <>
                  <span className="text-stone-300">•</span>
                  <span className="inline-flex items-center gap-1 text-stone-800 font-medium">
                    <Clock size={14} className="text-stone-400" />
                    IN: {formattedInTime}
                  </span>
                </>
              )}
              {formattedOutTime && (
                <>
                  <span className="text-stone-300">•</span>
                  <span className="inline-flex items-center gap-1 text-stone-800 font-medium">
                    <Clock size={14} className="text-stone-400" />
                    OUT: {formattedOutTime}
                  </span>
                </>
              )}
              <span className="text-stone-300">•</span>
              <span className="inline-flex items-center gap-1 text-stone-800 font-medium">
                <Building2 size={14} className="text-stone-400" />
                {locationName}
              </span>
              {todayAttendance.geofence?.checkIn ? null : isGpsVerified ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-white border border-emerald-200 rounded px-1.5 py-0.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                  GPS Verified · {Math.round(todayAttendance.distanceMeters ?? 0)} m
                </span>
              ) : (
                <span className="text-xs text-stone-500 italic">
                  Admin Marked
                </span>
              )}
            </div>
            <EmployeeGeofenceDetails results={todayAttendance.geofence} />
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
            {hasPlanFeature("employee_tracking") && <Link
              to="/live-location/me"
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-lg bg-[#345CF4] hover:bg-[#2347D6] text-white shadow-xs transition"
            >
              <Compass size={13} />
              My Location History
            </Link>}
            <Link
              to="/employee-attendance?mode=self"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 hover:text-emerald-950 hover:underline"
            >
              {data.activeAttendanceId ? "Open Attendance to Check Out" : "My Attendance History"}
              <ArrowRight size={13} />
            </Link>
          </div>
        </div>

      </Card>
    );
  }

  // -------------------------------------------------------------
  // STATE B: TODAY'S ATTENDANCE IS NOT MARKED
  // -------------------------------------------------------------
  const configuredLocations = locationConfig?.locations || [];
  const primaryLocationName =
    configuredLocations.length > 0
      ? configuredLocations.map((l) => l.name).join(", ")
      : locationConfig?.locationType === "OFFICE"
      ? "Office"
      : "Assigned Work Location";

  return (
    <>
      <Card className="p-4 rounded-2xl border border-[#E5EAF2] bg-white shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-stone-500 uppercase tracking-wider">
                Today's Attendance
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-xs font-semibold text-amber-800">
                <Clock size={12} className="text-amber-600" />
                Not Marked
              </span>
            </div>

            <p className="text-sm text-stone-600">
              You haven't marked your attendance today.
            </p>

            {!data.geofenceCheckInEnabled && <div className="text-xs text-stone-500 flex items-center gap-1.5 mt-0.5">
              <MapPin size={12} className="text-stone-400" />
              <span>Target Site: <strong>{primaryLocationName}</strong> ({data.locationConfig?.allowedRadiusMeters ?? 50}m geofence)</span>
            </div>}
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto">
            <Button
              variant="primary"
              onClick={() => {
                setSubmitError(null);
                setModalOpen(true);
              }}
              className="h-10 px-5 text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm flex items-center gap-1.5"
            >
              <MapPin size={16} />
              Check In
            </Button>
          </div>
        </div>
      </Card>

      {/* Interactive GPS Attendance Dialog */}
      <Dialog
        open={modalOpen}
        title="Check In"
        onClose={() => {
          if (!submitting) {
            setModalOpen(false);
            setSubmitError(null);
          }
        }}
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50/50 p-3.5 text-xs text-stone-700">
            <ShieldCheck size={18} className="text-emerald-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-stone-900">
                {data.geofenceCheckInEnabled ? "Workplace geofencing" : "GPS Geofence Verification Required"}
              </div>
              {data.geofenceCheckInEnabled ? (
                <p className="text-stone-600">Your device location is checked against your permitted workplaces.</p>
              ) : (
                <>
                  <p className="text-stone-600">
                    Attendance can be marked within {data.locationConfig?.allowedRadiusMeters ?? 50} meters of your company office or assigned project location.
                  </p>
                  <p className="text-stone-600">
                    Target: <strong>{primaryLocationName}</strong>
                  </p>
                </>
              )}
            </div>
          </div>

          {submitError && (
            <div
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800 space-y-2"
            >
              <div className="font-semibold flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <AlertCircle size={14} className="text-red-600 shrink-0" />
                  Attendance Verification Failed
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={submitting}
                  onClick={() => void handleMarkAttendance()}
                  className="h-6 px-2 text-[11px] border-red-300 text-red-800 hover:bg-red-100 flex items-center gap-1 shrink-0"
                >
                  <RotateCcw size={11} />
                  Retry Location
                </Button>
              </div>
              <p className="text-red-700">{submitError}</p>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              Optional Shift Remarks
            </label>
            <Input
              value={remarks}
              disabled={submitting}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="e.g. Concrete slab inspection at site"
              className="h-9 text-xs"
            />
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-stone-200">
            <Link
              to="/employee-attendance?mode=self"
              onClick={() => setModalOpen(false)}
              className="text-xs text-stone-500 hover:text-stone-800 hover:underline flex items-center gap-1 self-start sm:self-auto"
            >
              Open in My Attendance Page
              <ArrowRight size={12} />
            </Link>

            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              <Button
                type="button"
                variant="secondary"
                disabled={submitting}
                onClick={() => setModalOpen(false)}
                className="h-9 text-xs"
              >
                Cancel
              </Button>

              <Button
                type="button"
                variant="primary"
                disabled={submitting}
                onClick={() => void handleMarkAttendance()}
                className="h-9 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5"
              >
                {submitting ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    Detecting GPS & Verifying...
                  </>
                ) : (
                  <>
                    <MapPin size={14} />
                    Confirm Location & Check In
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      </Dialog>
    </>
  );
}

