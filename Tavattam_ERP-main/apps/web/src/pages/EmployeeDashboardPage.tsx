import { useEffect, useState, useCallback, useRef, type ChangeEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Building2,
  CalendarCheck,
  Camera,
  CheckCircle2,
  Clock,
  Layers,
  Loader2,
  ReceiptIndianRupee,
  RotateCcw,
  Sparkles,
  ArrowRight,
  AlertCircle,
  FolderKanban,
  Check,
  XCircle,
} from "lucide-react";
import { useAuth } from "../auth";
import { api, ApiClientError } from "../lib/api";
import { attendanceActionLabel, notifyAttendanceChanged, scheduleAttendanceRefresh, watchAttendanceState,
  type AttendanceAction } from "../lib/attendanceRefresh";
import { formatDate } from "../lib/dates";
import { formatCurrencyInr } from "@tavattam/shared";
import { reverseGeocodeLocation } from "../lib/mapLocation";
import { Button, Dialog } from "../components/ui";
import { ErrorBoundary } from "../components/ErrorBoundary";

interface EmployeeDashboardData {
  employee: {
    id: string;
    fullName: string;
    employeeCode: string;
    designation: string;
    departmentId: string | null;
    departmentName: string | null;
  } | null;
  todayAttendance: {
    id: string;
    status: string;
    checkInTime: string | null;
    checkOutTime: string | null;
    attendanceDate: string;
    authorizedLocationName: string | null;
    attendanceSource?: string;
  } | null;
  activeAttendanceId?: string | null;
  assignedStagesCount: number;
  monthAttendance: {
    presentDays: number;
    eligibleWorkingDays: number;
    absentDays: number;
    leaveDays: number;
  };
  monthExpensesTotalPaise: number;
  stages: Array<{
    id: string;
    projectId: string;
    projectName: string;
    stageName: string;
    departmentName: string;
    sequence: number;
    status: string;
    completionPercentage: number;
  }>;
  projects: Array<{
    id: string;
    projectCode: string;
    name: string;
    status: string;
    bannerR2Key: string | null;
    departmentName: string;
  }>;
  recentExpenses: Array<{
    id: string;
    description: string;
    amountPaise: number;
    expenseDate: string;
    projectName?: string;
  }>;
  entitlements: {
    hasAttendance: boolean;
    hasExpenses: boolean;
    hasProjects: boolean;
  };
}

export function EmployeeDashboardPage() {
  const { user, plan, hasPlanFeature } = useAuth();
  const navigate = useNavigate();

  const [data, setData] = useState<EmployeeDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Check-In / Check-Out local handling
  const [actionLoading, setActionLoading] = useState(false);
  const [actionNotice, setActionNotice] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Standard plan photo & GPS capture state
  const isStandardEmployee = plan?.name === "STANDARD" && user?.role === "EMPLOYEE";
  const [captureAction, setCaptureAction] = useState<"check-in" | "check-out" | null>(null);
  const [capturePhoto, setCapturePhoto] = useState<File | null>(null);
  const [capturePreview, setCapturePreview] = useState<string | null>(null);
  const [capturePosition, setCapturePosition] = useState<GeolocationPosition | null>(null);
  const [captureAddress, setCaptureAddress] = useState<string>("");
  const [captureError, setCaptureError] = useState<string>("");

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<EmployeeDashboardData>("/employee/dashboard");
      setData(res);
    } catch (err: any) {
      setError(err?.message || "Failed to load employee dashboard.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const automatedAttendance = !isStandardEmployee && hasPlanFeature("employee_attendance_automation");
  const [punchState, setPunchState] = useState<{
    nextAction: AttendanceAction | null; refreshAt?: string; todayAttendance: EmployeeDashboardData["todayAttendance"];
  } | null>(null);
  const punchRequest = useRef(0);
  const refreshPunch = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    if (!automatedAttendance) {
      await loadDashboard();
      return;
    }
    const request = ++punchRequest.current;
    try {
      const state = await api<NonNullable<typeof punchState>>("/employee-attendance/my-status");
      if (request === punchRequest.current) setPunchState(state);
    } catch {
      if (request === punchRequest.current) setPunchState(null);
    }
  }, [automatedAttendance, loadDashboard]);

  useEffect(() => {
    if (automatedAttendance) void refreshPunch();
    return watchAttendanceState(refreshPunch);
  }, [automatedAttendance, refreshPunch]);

  useEffect(() => {
    if (!automatedAttendance) return;
    return scheduleAttendanceRefresh(punchState?.refreshAt, refreshPunch);
  }, [automatedAttendance, punchState, refreshPunch]);

  // Browser Geolocation Helper
  const requestCurrentBrowserGps = (): Promise<GeolocationPosition> => {
    return new Promise((resolve, reject) => {
      if (typeof navigator === "undefined" || !navigator.geolocation) {
        reject(new Error("GPS Geolocation is not supported by your browser or device."));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve(pos),
        (geoErr) => {
          if (geoErr.code === geoErr.PERMISSION_DENIED) {
            reject(new Error("Location permission denied. Please allow location access in your browser to mark attendance."));
          } else if (geoErr.code === geoErr.TIMEOUT) {
            reject(new Error("GPS location request timed out. Please ensure location services are enabled and try again."));
          } else {
            reject(new Error("Location unavailable. Please enable device GPS / location services and try again."));
          }
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
      );
    });
  };

  const beginStandardCapture = async (action: "check-in" | "check-out") => {
    setCaptureAction(action);
    setCapturePhoto(null);
    if (capturePreview) URL.revokeObjectURL(capturePreview);
    setCapturePreview(null);
    setCapturePosition(null);
    setCaptureAddress("");
    setCaptureError("");
    try {
      const position = await requestCurrentBrowserGps();
      setCapturePosition(position);
      try {
        setCaptureAddress(await reverseGeocodeLocation(position.coords.latitude, position.coords.longitude));
      } catch {
        setCaptureAddress("");
      }
    } catch (error) {
      setCaptureError(error instanceof Error ? error.message : "Allow location access and try again.");
    }
  };

  const handleStandardPhoto = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    if (capturePreview) URL.revokeObjectURL(capturePreview);
    setCapturePhoto(file);
    setCapturePreview(file ? URL.createObjectURL(file) : null);
    setCaptureError(file ? "" : "Capture a photo to continue.");
    event.target.value = "";
  };

  const submitStandardCapture = async () => {
    if (!captureAction || !capturePosition || !capturePhoto) {
      setCaptureError("Current location and a camera photo are required.");
      return;
    }
    const isCheckIn = captureAction === "check-in";
    setActionLoading(true);
    setCaptureError("");
    try {
      const upload = new FormData();
      upload.set("capture", captureAction);
      upload.set("photo", capturePhoto);
      const uploaded = await api<{ reference: string }>("/employee-attendance/attendance-photo", {
        method: "POST",
        body: upload,
      });
      const response = await api<any>(`/employee-attendance/${captureAction}`, {
        method: "POST",
        body: JSON.stringify({
          latitude: capturePosition.coords.latitude,
          longitude: capturePosition.coords.longitude,
          accuracy: capturePosition.coords.accuracy,
          address: captureAddress,
          photoReference: uploaded.reference,
        }),
      });
      setActionNotice({
        type: "success",
        text: response.message || `${isCheckIn ? "Checked in" : "Checked out"} successfully.`,
      });
      setCaptureAction(null);
      if (capturePreview) URL.revokeObjectURL(capturePreview);
      setCapturePreview(null);
      setCapturePhoto(null);
      await loadDashboard();
      notifyAttendanceChanged();
    } catch (error: any) {
      setCaptureError(error instanceof ApiClientError ? error.message : "Attendance could not be recorded. Try again.");
    } finally {
      setActionLoading(false);
      setTimeout(() => setActionNotice(null), 5000);
    }
  };

  // Handle GPS Check In
  const handleCheckIn = async () => {
    if (isStandardEmployee) {
      await beginStandardCapture("check-in");
      return;
    }
    if (hasPlanFeature("employee_attendance_automation")) {
      navigate("/employee-attendance?mode=self");
      return;
    }

    setActionLoading(true);
    setActionNotice(null);
    try {
      let lat: number | undefined;
      let lng: number | undefined;
      let acc: number | undefined;

      try {
        const pos = await requestCurrentBrowserGps();
        lat = pos.coords.latitude;
        lng = pos.coords.longitude;
        acc = pos.coords.accuracy;
      } catch (geoErr: any) {
        throw new Error(geoErr?.message || "Location permission is required to check in.");
      }

      const res = await api<{
        success: boolean;
        message?: string;
        record?: any;
      }>("/employee-attendance/check-in", {
        method: "POST",
        body: JSON.stringify({
          latitude: lat,
          longitude: lng,
          accuracy: acc,
        }),
      });

      setActionNotice({
        type: "success",
        text: res.message || "Checked in successfully! Shift started.",
      });

      // Reload dashboard state
      await loadDashboard();
      notifyAttendanceChanged();
    } catch (err: any) {
      const msg = err instanceof ApiClientError ? err.message : err?.message || "Check-in failed.";
      setActionNotice({ type: "error", text: msg });
    } finally {
      setActionLoading(false);
      setTimeout(() => setActionNotice(null), 5000);
    }
  };

  // Handle GPS Check Out
  const handleCheckOut = async () => {
    if (!confirm("Are you sure you want to Check Out for today?")) return;
    if (isStandardEmployee) {
      await beginStandardCapture("check-out");
      return;
    }

    if (hasPlanFeature("employee_attendance_automation")) {
      navigate("/employee-attendance?mode=self");
      return;
    }

    setActionLoading(true);
    setActionNotice(null);
    try {
      let lat: number | undefined;
      let lng: number | undefined;
      let acc: number | undefined;

      try {
        const pos = await requestCurrentBrowserGps();
        lat = pos.coords.latitude;
        lng = pos.coords.longitude;
        acc = pos.coords.accuracy ?? 15;
      } catch {
        // Location optional on checkout if error
      }

      const res = await api<{
        success: boolean;
        message?: string;
        record?: any;
      }>("/employee-attendance/check-out", {
        method: "POST",
        body: JSON.stringify({
          latitude: lat,
          longitude: lng,
          accuracy: acc,
        }),
      });

      setActionNotice({
        type: "success",
        text: res.message || "Checked out successfully. Attendance marked for today.",
      });

      // Reload dashboard state
      await loadDashboard();
      notifyAttendanceChanged();
    } catch (err: any) {
      const msg = err instanceof ApiClientError ? err.message : err?.message || "Check-out failed.";
      setActionNotice({ type: "error", text: msg });
    } finally {
      setActionLoading(false);
      setTimeout(() => setActionNotice(null), 5000);
    }
  };

  // Determine active plan entitlements from frontend Auth context as fallback
  const isAttendanceEntitled =
    hasPlanFeature("employee_attendance_automation") && (data?.entitlements.hasAttendance ?? true) &&
    user?.role !== "CLIENT";
  const isExpenseEntitled =
    (data?.entitlements.hasExpenses ??
      (hasPlanFeature("company_expenses") || hasPlanFeature("expenses"))) &&
    user?.role !== "CLIENT";
  const isProjectEntitled =
    (data?.entitlements.hasProjects ?? hasPlanFeature("projects")) &&
    user?.role !== "CLIENT";

  // Formatted date for header
  const todayFormatted = new Intl.DateTimeFormat("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date());

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="h-14 w-72 bg-stone-200/80 rounded-2xl animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-32 bg-stone-200/60 rounded-2xl animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-64 bg-stone-200/60 rounded-2xl animate-pulse" />
          <div className="h-64 bg-stone-200/60 rounded-2xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50/50 p-6 text-center max-w-md mx-auto my-12">
        <AlertCircle className="w-8 h-8 text-rose-600 mx-auto mb-2" />
        <h3 className="text-base font-bold text-stone-900">Dashboard Unavailable</h3>
        <p className="text-xs text-stone-600 mt-1 mb-4">{error}</p>
        <button
          onClick={() => void loadDashboard()}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-stone-900 text-white hover:bg-stone-800 transition shadow-xs"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Retry
        </button>
      </div>
    );
  }

  // Attendance state resolution
  const todayAtt = automatedAttendance ? punchState?.todayAttendance : data?.todayAttendance;
  const nextAction = punchState?.nextAction;
  const isCheckedIn = Boolean(
    todayAtt?.checkInTime || todayAtt?.status === "ON_WORKING",
  );
  const isCheckedOut = Boolean(
    todayAtt?.checkOutTime ||
      (!isStandardEmployee && data?.activeAttendanceId === null && todayAtt?.checkInTime) ||
      [
        "FULL_DAY",
        "HALF_DAY",
        "HALF_DAY_FIRST_HALF",
        "HALF_DAY_SECOND_HALF",
        "PRESENT",
        "INSUFFICIENT_HOURS",
      ].includes(todayAtt?.status || ""),
  );

  const formatTimeStr = (iso?: string | null) => {
    if (!iso) return null;
    try {
      const d = new Date(iso.endsWith("Z") ? iso : `${iso.replace(" ", "T")}Z`);
      if (Number.isNaN(d.getTime())) return null;
      return d.toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      });
    } catch {
      return null;
    }
  };

  const formattedInTime = formatTimeStr(todayAtt?.checkInTime);
  const formattedOutTime = formatTimeStr(todayAtt?.checkOutTime);

  // Status label & color
  let attendanceStatusLabel = "Not Checked In";
  let attendanceStatusColor = "bg-stone-100 text-stone-700 border-stone-200";

  if (nextAction === "STOP_OT") {
    attendanceStatusLabel = "On Overtime";
    attendanceStatusColor = "bg-emerald-50 text-emerald-700 border-emerald-200";
  } else if (isCheckedOut) {
    attendanceStatusLabel = todayAtt?.status === "ON_WORKING" && !todayAtt.checkOutTime
      ? "Missing Checkout" : todayAtt?.status
      ? todayAtt.status.replace(/_/g, " ")
      : "Completed";
    attendanceStatusColor = "bg-blue-50 text-blue-700 border-blue-200";
  } else if (isCheckedIn) {
    attendanceStatusLabel = "Checked In";
    attendanceStatusColor = "bg-emerald-50 text-emerald-700 border-emerald-200";
  }

  // Count visible top summary cards to determine responsive grid shape
  const visibleCardsCount = [
    isAttendanceEntitled, // Card 1: Attendance Today
    isProjectEntitled,    // Card 2: My Stages
    isAttendanceEntitled, // Card 3: Attendance This Month
    isExpenseEntitled,    // Card 4: My Expenses
  ].filter(Boolean).length;

  return (
    <div className="space-y-6">
      {/* Welcome Banner */}
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-stone-200/60 pb-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-stone-900">
            Welcome back, {data?.employee?.fullName || user?.displayName || "Employee"}!
          </h1>
          <p className="text-xs sm:text-sm font-medium text-stone-500 mt-1 flex items-center gap-1.5">
            <span>{todayFormatted}</span>
            {data?.employee?.designation && (
              <>
                <span>•</span>
                <span className="text-stone-700 font-semibold">
                  {data.employee.designation}
                </span>
              </>
            )}
            {data?.employee?.departmentName && (
              <>
                <span>•</span>
                <span className="text-stone-600">{data.employee.departmentName}</span>
              </>
            )}
          </p>
        </div>
        {hasPlanFeature("payroll_management") && user?.employeeId && (
          <Link to="/my-salary" className="inline-flex w-fit items-center gap-2 rounded-lg border border-stone-200 bg-white px-4 py-2 text-sm font-semibold text-stone-800">
            <ReceiptIndianRupee size={17} /> My Salary &amp; Payslips
          </Link>
        )}
      </header>

      {/* Action Notification Message */}
      {actionNotice && (
        <div
          className={`p-3.5 rounded-2xl border text-xs sm:text-sm font-medium flex items-center gap-2.5 transition-all ${
            actionNotice.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          {actionNotice.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{actionNotice.text}</span>
        </div>
      )}

      {/* Row 1: Top Summary Cards */}
      <div
        className={`grid gap-4 sm:gap-5 ${
          visibleCardsCount === 4
            ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4"
            : visibleCardsCount === 3
              ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
              : visibleCardsCount === 2
                ? "grid-cols-1 sm:grid-cols-2"
                : "grid-cols-1"
        }`}
      >
        {/* Card 1: Attendance Today */}
        {isAttendanceEntitled && (
          <div className="bg-gradient-to-br from-emerald-50/50 via-white to-white rounded-2xl border border-emerald-200/70 p-5 shadow-xs flex flex-col justify-between transition-all hover:border-emerald-300">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-stone-500">
                  Attendance Today
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold border capitalize ${attendanceStatusColor}`}
                >
                  {isCheckedIn && !isCheckedOut && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  )}
                  {attendanceStatusLabel}
                </span>
              </div>

              {/* Check-in / Check-out timestamps */}
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-semibold text-stone-700 min-h-[20px]">
                {formattedInTime && (
                  <span className="inline-flex items-center gap-1 bg-stone-100/80 px-2 py-0.5 rounded-md text-stone-800">
                    <Clock className="w-3 h-3 text-emerald-600" />
                    In: {formattedInTime}
                  </span>
                )}
                {formattedOutTime && (
                  <span className="inline-flex items-center gap-1 bg-stone-100/80 px-2 py-0.5 rounded-md text-stone-800">
                    <Clock className="w-3 h-3 text-rose-600" />
                    Out: {formattedOutTime}
                  </span>
                )}
                {!formattedInTime && !formattedOutTime && (
                  <span className="text-stone-400 font-normal italic">
                    No shift recorded yet
                  </span>
                )}
              </div>
            </div>

            {/* Check In / Check Out Action Buttons */}
            <div className="mt-4 flex items-center gap-2 pt-1">
              {automatedAttendance ? nextAction && (
                <Button type="button" className="h-9 w-full" onClick={() => navigate("/my-attendance")}>
                  {attendanceActionLabel[nextAction]}
                </Button>
              ) : <>
              <button
                type="button"
                onClick={handleCheckIn}
                disabled={isCheckedIn || isCheckedOut || actionLoading}
                className="flex-1 inline-flex items-center justify-center gap-1.5 h-9 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed shadow-xs transition"
              >
                {actionLoading && !isCheckedIn ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                {actionLoading && !isCheckedIn ? "Processing…" : "Check In"}
              </button>
              <button
                type="button"
                onClick={handleCheckOut}
                disabled={!isCheckedIn || isCheckedOut || actionLoading}
                className="flex-1 inline-flex items-center justify-center gap-1.5 h-9 rounded-xl text-xs font-bold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-40 disabled:cursor-not-allowed shadow-xs transition"
              >
                {actionLoading && isCheckedIn ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <XCircle className="w-3.5 h-3.5" />
                )}
                {actionLoading && isCheckedIn ? "Processing…" : "Check Out"}
              </button>
              </>}
            </div>
          </div>
        )}

        {/* Card 2: My Stages */}
        {isProjectEntitled && (
          <div className="bg-gradient-to-br from-blue-50/50 via-white to-white rounded-2xl border border-blue-200/70 p-5 shadow-xs flex flex-col justify-between transition-all hover:border-blue-300">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-stone-500">
                My Stages
              </span>
              <div className="w-8 h-8 rounded-xl bg-blue-100/80 text-blue-700 flex items-center justify-center">
                <Layers className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-2">
              <p className="text-3xl font-extrabold tracking-tight text-stone-900">
                {data?.assignedStagesCount ?? 0}
              </p>
              <p className="text-xs text-stone-500 font-medium mt-1">
                Assigned construction stages
              </p>
            </div>
          </div>
        )}

        {/* Card 3: Attendance This Month */}
        {isAttendanceEntitled && (
          <div className="bg-gradient-to-br from-violet-50/50 via-white to-white rounded-2xl border border-blue-200/70 p-5 shadow-xs flex flex-col justify-between transition-all hover:border-blue-300">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-stone-500">
                Attendance This Month
              </span>
              <div className="w-8 h-8 rounded-xl bg-[#E0EFFF] text-[#0052FF] flex items-center justify-center">
                <CalendarCheck className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-2">
              <p className="text-3xl font-extrabold tracking-tight text-stone-900">
                {data?.monthAttendance.presentDays ?? 0} /{" "}
                {data?.monthAttendance.eligibleWorkingDays ?? 26}
                <span className="text-sm font-semibold text-stone-500 ml-1">Days</span>
              </p>
              <p className="text-xs text-stone-500 font-medium mt-1">
                Present / Eligible working days
              </p>
            </div>
          </div>
        )}

        {/* Card 4: My Expenses */}
        {isExpenseEntitled && (
          <div className="bg-gradient-to-br from-amber-50/50 via-white to-white rounded-2xl border border-amber-200/70 p-5 shadow-xs flex flex-col justify-between transition-all hover:border-amber-300">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-stone-500">
                My Expenses
              </span>
              <div className="w-8 h-8 rounded-xl bg-amber-100/80 text-amber-700 flex items-center justify-center">
                <ReceiptIndianRupee className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-2">
              <p className="text-2xl sm:text-3xl font-extrabold tracking-tight text-stone-900">
                {formatCurrencyInr(data?.monthExpensesTotalPaise ?? 0)}
              </p>
              <p className="text-xs text-stone-500 font-medium mt-1">
                Total recorded this month
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Row 2: Detailed Reports (My Stages & My Projects) */}
      {isProjectEntitled && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Card: My Stages Detailed Report */}
          <div className="bg-white rounded-2xl border border-stone-200/80 p-5 sm:p-6 shadow-xs flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between pb-4 border-b border-stone-100">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                    <Layers className="w-4 h-4" />
                  </div>
                  <h2 className="text-base font-bold text-stone-900">My Stages</h2>
                </div>
                <Link
                  to="/construction-stages"
                  className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 hover:text-blue-700 transition"
                >
                  View All
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <div className="mt-4 divide-y divide-stone-100">
                {data?.stages && data.stages.length > 0 ? (
                  data.stages.slice(0, 5).map((stage) => {
                    const isCompleted =
                      stage.status === "COMPLETED" || stage.completionPercentage === 100;
                    const isInProgress =
                      !isCompleted &&
                      (stage.status === "ACTIVE" ||
                        stage.status === "IN_PROGRESS" ||
                        stage.status === "AWAITING_APPROVAL" ||
                        stage.completionPercentage > 0);

                    const statusBadgeClass = isCompleted
                      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                      : isInProgress
                        ? "bg-blue-50 text-blue-700 border-blue-200"
                        : "bg-stone-100 text-stone-600 border-stone-200";

                    const progressBarFill = isCompleted
                      ? "bg-emerald-500"
                      : isInProgress
                        ? "bg-blue-600"
                        : "bg-stone-300";

                    return (
                      <div
                        key={stage.id}
                        onClick={() => navigate(`/projects/${stage.projectId}`)}
                        className="py-3.5 px-2 rounded-xl hover:bg-stone-50/80 transition cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="text-sm font-semibold text-stone-900 truncate">
                              {stage.stageName}
                            </h3>
                            <p className="text-xs text-stone-500 mt-0.5 truncate">
                              {stage.projectName} • {stage.departmentName}
                            </p>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span
                              className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${statusBadgeClass}`}
                            >
                              {stage.status.replace(/_/g, " ")}
                            </span>
                            <span className="text-xs font-bold text-stone-700">
                              {stage.completionPercentage}%
                            </span>
                          </div>
                        </div>

                        {/* Progress Bar */}
                        <div className="mt-2.5 h-1.5 w-full bg-stone-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${progressBarFill}`}
                            style={{ width: `${Math.min(100, stage.completionPercentage)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="py-10 text-center">
                    <Layers className="w-8 h-8 text-stone-300 mx-auto mb-2" />
                    <p className="text-xs font-semibold text-stone-500">
                      No stages currently assigned.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Card: My Projects */}
          <div className="bg-white rounded-2xl border border-stone-200/80 p-5 sm:p-6 shadow-xs flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between pb-4 border-b border-stone-100">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                    <Building2 className="w-4 h-4" />
                  </div>
                  <h2 className="text-base font-bold text-stone-900">My Projects</h2>
                </div>
                <Link
                  to="/projects"
                  className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 hover:text-amber-700 transition"
                >
                  View All
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <div className="mt-4 divide-y divide-stone-100">
                {data?.projects && data.projects.length > 0 ? (
                  data.projects.slice(0, 5).map((project) => {
                    const statusClass =
                      project.status === "ACTIVE" || project.status === "APPROVED"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : project.status === "COMPLETED"
                          ? "bg-blue-50 text-blue-700 border-blue-200"
                          : "bg-stone-100 text-stone-600 border-stone-200";

                    return (
                      <div
                        key={project.id}
                        onClick={() => navigate(`/projects/${project.id}`)}
                        className="py-3 px-2 rounded-xl hover:bg-stone-50/80 transition cursor-pointer flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {project.bannerR2Key ? (
                            <img
                              src={`/api/projects/${project.id}/banner`}
                              alt={project.name}
                              className="w-10 h-10 rounded-xl object-cover border border-stone-200 shrink-0"
                              onError={(e) => {
                                (e.target as HTMLElement).style.display = "none";
                              }}
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-100 flex items-center justify-center text-amber-700 shrink-0">
                              <Building2 className="w-5 h-5" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <h3 className="text-sm font-semibold text-stone-900 truncate hover:text-amber-600 transition">
                              {project.name}
                            </h3>
                            <p className="text-xs text-stone-500 mt-0.5 truncate">
                              {project.departmentName}
                            </p>
                          </div>
                        </div>

                        <span
                          className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border shrink-0 ${statusClass}`}
                        >
                          {project.status.replace(/_/g, " ")}
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <div className="py-10 text-center">
                    <Building2 className="w-8 h-8 text-stone-300 mx-auto mb-2" />
                    <p className="text-xs font-semibold text-stone-500">
                      No projects currently assigned.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Row 3: Attendance Overview & Recent Expenses */}
      {(isAttendanceEntitled || isExpenseEntitled) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Card: Attendance Overview */}
          {isAttendanceEntitled && (
            <div
              className={`bg-white rounded-2xl border border-stone-200/80 p-5 sm:p-6 shadow-xs flex flex-col justify-between ${
                !isExpenseEntitled ? "lg:col-span-2" : ""
              }`}
            >
              <div>
                <div className="flex items-center justify-between pb-4 border-b border-stone-100">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                      <CalendarCheck className="w-4 h-4" />
                    </div>
                    <h2 className="text-base font-bold text-stone-900">Attendance Overview</h2>
                  </div>
                  <Link
                    to="/employee-attendance?mode=self"
                    className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 hover:text-emerald-700 transition"
                  >
                    View History
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>

                {/* 3 Compact Colored Blocks */}
                <div className="mt-5 grid grid-cols-3 gap-3 sm:gap-4">
                  {/* Present Days - Green */}
                  <div className="bg-emerald-50 border border-emerald-200/70 rounded-xl p-3 sm:p-4 text-center">
                    <p className="text-2xl sm:text-3xl font-extrabold text-emerald-800">
                      {data?.monthAttendance.presentDays ?? 0}
                    </p>
                    <p className="text-[11px] sm:text-xs font-bold text-emerald-700 mt-1 uppercase tracking-wider">
                      Present Days
                    </p>
                  </div>

                  {/* Absent Days - Red */}
                  <div className="bg-rose-50 border border-rose-200/70 rounded-xl p-3 sm:p-4 text-center">
                    <p className="text-2xl sm:text-3xl font-extrabold text-rose-800">
                      {data?.monthAttendance.absentDays ?? 0}
                    </p>
                    <p className="text-[11px] sm:text-xs font-bold text-rose-700 mt-1 uppercase tracking-wider">
                      Absent Days
                    </p>
                  </div>

                  {/* Leave Days - Blue */}
                  <div className="bg-blue-50 border border-blue-200/70 rounded-xl p-3 sm:p-4 text-center">
                    <p className="text-2xl sm:text-3xl font-extrabold text-blue-800">
                      {data?.monthAttendance.leaveDays ?? 0}
                    </p>
                    <p className="text-[11px] sm:text-xs font-bold text-blue-700 mt-1 uppercase tracking-wider">
                      Leave Days
                    </p>
                  </div>
                </div>
              </div>

              <p className="text-[11px] text-stone-400 font-medium mt-5">
                Current month attendance summary based on active working days.
              </p>
            </div>
          )}

          {/* Card: Recent Expenses */}
          {isExpenseEntitled && (
            <div
              className={`bg-white rounded-2xl border border-stone-200/80 p-5 sm:p-6 shadow-xs flex flex-col justify-between ${
                !isAttendanceEntitled ? "lg:col-span-2" : ""
              }`}
            >
              <div>
                <div className="flex items-center justify-between pb-4 border-b border-stone-100">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                      <ReceiptIndianRupee className="w-4 h-4" />
                    </div>
                    <h2 className="text-base font-bold text-stone-900">Recent Expenses</h2>
                  </div>
                  <Link
                    to="/expenses"
                    className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 hover:text-amber-700 transition"
                  >
                    View All
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>

                <div className="mt-4 divide-y divide-stone-100">
                  {data?.recentExpenses && data.recentExpenses.length > 0 ? (
                    data.recentExpenses.slice(0, 3).map((exp) => (
                      <div
                        key={exp.id}
                        className="py-3 px-2 rounded-xl flex items-center justify-between gap-3 hover:bg-stone-50/60 transition"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-stone-900 truncate">
                            {exp.description}
                          </p>
                          <p className="text-xs text-stone-500 mt-0.5">
                            {formatDate(exp.expenseDate)}
                            {exp.projectName && ` • ${exp.projectName}`}
                          </p>
                        </div>
                        <span className="text-sm font-extrabold text-stone-900 shrink-0">
                          {formatCurrencyInr(exp.amountPaise)}
                        </span>
                      </div>
                    ))
                  ) : (
                    <div className="py-10 text-center">
                      <ReceiptIndianRupee className="w-8 h-8 text-stone-300 mx-auto mb-2" />
                      <p className="text-xs font-semibold text-stone-500">
                        No recent expenses recorded.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              <p className="text-[11px] text-stone-400 font-medium mt-5">
                Displays personal expenses recorded by your account.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Standard Employee Photo & GPS Capture Modal */}
      <Dialog
        open={Boolean(captureAction)}
        onClose={() => !actionLoading && setCaptureAction(null)}
        title={captureAction === "check-in" ? "Mark Attendance: Check In" : "Mark Attendance: Check Out"}
      >
        <div className="space-y-4">
          {captureError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
              {captureError}
            </div>
          )}
          <div className="text-xs text-slate-600 bg-slate-50 p-3 rounded-xl border border-slate-200/70">
            <span className="font-semibold block mb-0.5 text-slate-800">Current Location:</span>
            {capturePosition
              ? captureAddress || `${capturePosition.coords.latitude.toFixed(6)}, ${capturePosition.coords.longitude.toFixed(6)}`
              : "Detecting current GPS location…"}
          </div>
          {capturePreview && (
            <img
              src={capturePreview}
              alt="Attendance capture preview"
              className="max-h-64 w-full rounded-xl bg-black object-contain border border-slate-200"
            />
          )}
          <label className="flex h-11 cursor-pointer items-center justify-center rounded-xl border border-dashed border-slate-300 font-semibold text-xs hover:bg-slate-50 transition-colors">
            <Camera className="mr-2 h-4 w-4 text-[#0052FF]" /> {capturePhoto ? "Retake Photo" : "Take Photo with Camera"}
            <input type="file" accept="image/*" capture="user" className="sr-only" onChange={handleStandardPhoto} />
          </label>
          <Button
            type="button"
            onClick={() => void submitStandardCapture()}
            disabled={!capturePosition || !capturePhoto || actionLoading}
            className="w-full h-11"
          >
            {actionLoading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Saving Attendance…
              </>
            ) : (
              `Confirm ${captureAction === "check-in" ? "Check In" : "Check Out"}`
            )}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
