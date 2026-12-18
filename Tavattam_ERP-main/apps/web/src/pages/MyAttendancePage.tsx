import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { attendanceActionLabel, isClosedCheckout, notifyAttendanceChanged, notifyAttendanceCheckout,
  scheduleAttendanceRefresh, watchAttendanceState, type AttendanceAction } from "../lib/attendanceRefresh";
import { useNavigate } from "react-router-dom";
import {
  AlertCircle,
  Building2,
  Calendar,
  ChevronRight,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Globe,
  History,
  Hourglass,
  Info,
  Loader2,
  LocateFixed,
  LogOut,
  MapPin,
  Moon,
  Palmtree,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sun,
  Timer,
  UserCheck,
} from "lucide-react";
import { useAuth } from "../auth";
import { Button, Card, Dialog, ErrorNotice, Input } from "../components/ui";
import { notifyTrackingPunch, notifyTrackingPunchEnded } from "../lib/browserAttendanceTracking";
import { api, ApiClientError } from "../lib/api";
import { cn } from "../lib/utils";
import { localIsoDate } from "../lib/dates";
import type { EmployeeAttendanceCaptureRequirements, EmployeeGeofenceResults, EmployeeOvertimeResult, EmployeePunctualityReport } from "@tavattam/shared";
import { getPunchCaptureRequirements } from "../components/attendance/AttendanceSelfieCapture";
import { EmployeePunctualityDetails } from "../components/attendance/EmployeePunctualityDetails";
import { EmployeeGeofenceDetails } from "../components/attendance/EmployeeGeofenceDetails";
import { EmployeeOvertimeDetails } from "../components/attendance/EmployeeOvertimeDetails";
import { EmployeeCalendarDetails, type EmployeeCalendarDetailsData } from "../components/attendance/EmployeeCalendarDetails";

import { DraftLeaveAttachments, LeaveAttachments, leaveAttachmentAccept, type LeaveAttachment } from "../components/attendance/LeaveAttachments";
import { attendanceStatusLabel } from "../components/attendance/AutomatedAttendanceLog";
import { attendanceHours, attendancePunchTime, MyAttendanceDetails } from "../components/attendance/MyAttendanceDetails";
import { formatTime12 } from "../components/attendance/ShiftManagementSection";
import { ModernSelect } from "./NewProjectPage";

interface MyStatusData {
  today: string;
  hasEmployeeProfile: boolean;
  geofenceCheckInEnabled?: boolean;
  captureRequirements?: EmployeeAttendanceCaptureRequirements;
  employee: {
    id: string;
    employeeCode: string;
    fullName: string;
    email: string;
    designation: string;
    departmentName?: string | null;
  } | null;
  shift: {
    id: string;
    name: string;
    code: string;
    startTime: string;
    endTime: string;
    breakMinutes: number;
    minFullDayHours: number;
    minHalfDayHours: number;
    graceLateMinutes: number;
    earlyCheckoutMinutes: number;
    isOvernight: boolean;
    workingDays: string[];
  } | null;
  settings?: {
    verificationMode: string;
    defaultRadiusMeters: number;
    maxAccuracyMeters: number;
    trackingEnabled: boolean;
  };
  workplace: {
    name: string;
    address?: string | null;
    radiusMeters: number;
  } | null;
  attendance: (EmployeeCalendarDetailsData & {
    id: string;
    date: string;
    attendanceDate?: string;
    status: string;
    checkInTime?: string | null;
    checkOutTime?: string | null;
    totalWorkingMinutes?: number | null;
    isLateCheckIn?: boolean | null;
    lateMinutes?: number | null;
    isEarlyCheckout?: boolean | null;
    earlyMinutes?: number | null;
    punctuality?: EmployeePunctualityReport;
    overtime?: EmployeeOvertimeResult;
    geofence?: EmployeeGeofenceResults;
    checkInLatitude?: number | null;
    checkInLongitude?: number | null;
    checkOutLatitude?: number | null;
    checkOutLongitude?: number | null;
    remarks?: string | null;
    trackingSessionId?: string | null;
  }) | null;
  leaveBalances: LeaveBalance[];
  assignedShift?: MyStatusData["shift"];
  locationConfig?: { locations: { name: string }[] };
  isWorkingToday: boolean;
  activeAttendanceId: string | null;
  activeOvertimeId?: string | null;
  canStartOvertime?: boolean;
  nextAction?: AttendanceAction | null;
  refreshAt?: string;
  overtimeCaptureRequirements?: EmployeeAttendanceCaptureRequirements;
  trackingSessionId?: string | null;
}

interface LeaveBalance {
  leaveTypeId: string;
  name: string;
  code: string;
  allocatedDays?: number;
  accruedDays: number;
  carriedDays: number;
  isPaid: boolean;
  allowsHalfDay: boolean;
  isUnlimited?: boolean;
  usedDays: number;
  remainingDays: number;
}

interface LeaveRequestItem {
  id: string;
  leaveTypeId: string;
  leaveTypeName: string;
  requestedLeaveTypeName?: string;
  attachments?: LeaveAttachment[];
  leaveTypeCode: string;
  isPaid: boolean;
  startDate: string;
  endDate: string;
  totalDays: number;
  isHalfDay: boolean;
  halfDayPeriod?: string | null;
  reason?: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  reviewRemarks?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
}

const leaveStatusStyles: Record<LeaveRequestItem["status"], { label: string; className: string }> = {
  PENDING: { label: "Pending", className: "bg-amber-50 text-amber-800" },
  APPROVED: { label: "Approved", className: "bg-emerald-50 text-emerald-800" },
  REJECTED: { label: "Rejected", className: "bg-red-50 text-red-800" },
  CANCELLED: { label: "Cancelled", className: "bg-slate-100 text-slate-600" },
};

const leaveDateFormatter = new Intl.DateTimeFormat("en-US", {
  day: "2-digit", month: "short", year: "numeric", timeZone: "UTC",
});

function formatLeaveDate(date: string) {
  const parts = leaveDateFormatter.formatToParts(new Date(`${date}T00:00:00Z`));
  const { day, month, year } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${day} ${month} ${year}`;
}

function formatLeaveDays(request: LeaveRequestItem) {
  const days = request.isHalfDay ? 0.5 : request.totalDays;
  return `${days} ${days <= 1 ? "Day" : "Days"}`;
}

interface AttendanceHistoryRecord extends EmployeeCalendarDetailsData {
  id: string;
  attendanceDate: string;
  attendanceStatus: string;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  totalWorkingMinutes?: number | null;
  isLateCheckIn?: boolean;
  lateMinutes?: number;
  isEarlyCheckout?: boolean;
  earlyMinutes?: number;
  punctuality?: EmployeePunctualityReport;
  overtime?: EmployeeOvertimeResult;
  geofence?: EmployeeGeofenceResults;
  overtimeMinutes?: number;
  shiftName?: string;
  remarks?: string;
}

const overviewClock = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: true,
});
const overviewDate = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric",
});

function AttendanceClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const interval = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(interval);
  }, []);
  return <>
    <time dateTime={now.toISOString()} className="block text-3xl font-bold tracking-tight tabular-nums text-slate-900 sm:text-4xl">{overviewClock.format(now).toUpperCase()}</time>
    <p className="mt-1 text-sm text-slate-600">{overviewDate.format(now)}</p>
  </>;
}

function SwipePunch({ label, checkout, busy, onSubmit }: {
  label: string;
  checkout: boolean;
  busy: boolean;
  onSubmit: () => void;
}) {
  const drag = useRef<{ pointerId: number; start: number; travel: number } | null>(null);
  const [offset, setOffset] = useState(0);
  return (
    <div className="w-full max-w-xs space-y-2">
      <div aria-hidden="true" className={cn(
        "relative flex h-12 touch-none select-none items-center justify-center rounded-full border text-sm font-semibold",
        busy ? "cursor-wait opacity-60" : "cursor-grab active:cursor-grabbing",
        checkout ? "border-red-200 bg-red-50 text-red-700" : "border-blue-200 bg-blue-50 text-blue-700",
      )}
        onPointerDown={(event) => {
          if (busy || drag.current || event.button !== 0) return;
          const travel = event.currentTarget.clientWidth - 48;
          if (travel <= 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointerId: event.pointerId, start: event.clientX, travel };
        }}
        onPointerMove={(event) => {
          const active = drag.current;
          if (active?.pointerId !== event.pointerId) return;
          setOffset(Math.min(active.travel, Math.max(0, event.clientX - active.start)));
        }}
        onPointerUp={(event) => {
          const active = drag.current;
          if (active?.pointerId !== event.pointerId) return;
          drag.current = null;
          setOffset(0);
          if (!busy && event.clientX - active.start >= active.travel * 0.8) onSubmit();
        }}
        onLostPointerCapture={() => { drag.current = null; setOffset(0); }}>
        <span className={cn("pointer-events-none absolute left-1 grid size-10 place-items-center rounded-full text-white shadow-sm",
          checkout ? "bg-red-600" : "bg-blue-600")} style={{ transform: `translateX(${offset}px)` }}>
          <ChevronRight size={19} />
        </span>
        <span className="pointer-events-none pl-5">{busy ? "Saving…" : `Swipe to ${label}`}</span>
      </div>
      <button type="button" disabled={busy} onClick={onSubmit}
        className={cn("min-h-9 rounded px-2 text-sm font-semibold underline underline-offset-4 disabled:opacity-60",
          checkout ? "text-red-700" : "text-blue-700")}>{label}</button>
    </div>
  );
}

export function MyAttendancePage() {
  const { user, plan } = useAuth();
  const navigate = useNavigate();
  const businessOverview = plan?.name === "BUSINESS";
  const [detailsOpen, setDetailsOpen] = useState(false);
  const punchPending = useRef(false);
  const statusRequest = useRef(0);
  const [activeTab, setActiveTab] = useState<"CLOCK" | "LEAVE" | "HISTORY">("CLOCK");

  // Status State
  const [statusData, setStatusData] = useState<MyStatusData | null>(null);
  const standardPhotoRequired = plan?.name === "STANDARD" && user?.role === "EMPLOYEE";
  const checkInCapture = getPunchCaptureRequirements("check-in", statusData?.captureRequirements);
  const checkOutCapture = getPunchCaptureRequirements("check-out", statusData?.captureRequirements);
  const requiresPhoto = checkInCapture.selfie || standardPhotoRequired;
  const requiresCheckoutPhoto = checkOutCapture.selfie || standardPhotoRequired;
  const browserLocationCapture = businessOverview && !("__TAVATTAM_NATIVE_APP__" in window);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Live Timer State
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // Check In/Out Loading
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Leaves State
  const [leaveBalances, setLeaveBalances] = useState<LeaveBalance[]>([]);
  const [applicationPolicy, setApplicationPolicy] = useState<{ date: string; balances: LeaveBalance[]; nextPolicyDate: string | null } | null>(null);
  const [policyError, setPolicyError] = useState("");
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequestItem[]>([]);
  const [leaveDetailsId, setLeaveDetailsId] = useState<string | null>(null);
  const leaveDetails = leaveRequests.find(({ id }) => id === leaveDetailsId);
  const [applyModalOpen, setApplyModalOpen] = useState(false);
  const [applyLeaveTypeId, setApplyLeaveTypeId] = useState("");
  const [applyStartDate, setApplyStartDate] = useState(() => localIsoDate());
  const [applyEndDate, setApplyEndDate] = useState(() => localIsoDate());
  const [applyIsHalfDay, setApplyIsHalfDay] = useState(false);
  const [applyHalfDayPeriod, setApplyHalfDayPeriod] = useState<"FIRST_HALF" | "SECOND_HALF">("FIRST_HALF");
  const [applyReason, setApplyReason] = useState("");
  const [applyFiles, setApplyFiles] = useState<File[]>([]);
  const [applyAttachmentError, setApplyAttachmentError] = useState("");
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  // Attendance History State
  const [historyYear, setHistoryYear] = useState(() => new Date().getFullYear());
  const [historyMonth, setHistoryMonth] = useState(() => new Date().getMonth() + 1);
  const [historyRecords, setHistoryRecords] = useState<AttendanceHistoryRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Load Status Data
  const loadStatus = useCallback(async (background = false) => {
    const request = ++statusRequest.current;
    if (!background) {
      setLoading(true);
      setError(null);
    }
    try {
      const res = await api<MyStatusData & {
        todayAttendance: MyStatusData["attendance"];
      }>("/employee-attendance/my-status");
      if (request !== statusRequest.current) return;
      setError(null);
      setLeaveBalances(res.leaveBalances ?? []);
      setStatusData({
        ...res,
        attendance: res.todayAttendance,
      });
    } catch (err: any) {
      if (request === statusRequest.current && !background) setError(err?.message || "Failed to load attendance profile.");
    } finally {
      if (request === statusRequest.current) setLoading(false);
    }
  }, []);

  const refreshStatus = useCallback(() => {
    if (document.visibilityState === "visible" && !punchPending.current) void loadStatus(true);
  }, [loadStatus]);

  useEffect(() => {
    void loadStatus();
    return watchAttendanceState(refreshStatus);
  }, [loadStatus, refreshStatus]);

  useEffect(() => {
    if (!businessOverview || activeTab !== "CLOCK") return;
    return scheduleAttendanceRefresh(statusData?.refreshAt, refreshStatus);
  }, [activeTab, businessOverview, refreshStatus, statusData]);

  const loadLeaves = useCallback(async () => {
    try {
      const [{ items }, { balances }] = await Promise.all([
        api<{ items: LeaveRequestItem[] }>("/employee-attendance/leave/requests"),
        api<{ balances: LeaveBalance[] }>("/employee-attendance/leave/my-balances"),
      ]);
      setLeaveRequests(items);
      setLeaveBalances(balances);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load leave requests.");
    }
  }, []);

  useEffect(() => {
    if (activeTab !== "LEAVE") return;
    void loadLeaves();
    const refresh = () => { if (document.visibilityState === "visible") void loadLeaves(); };
    window.addEventListener("focus", refresh);
    const interval = window.setInterval(refresh, 30_000);
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(interval);
    };
  }, [activeTab, loadLeaves]);

  const loadedApplicationPolicy = applicationPolicy?.date === applyStartDate ? applicationPolicy : undefined;
  const applicationBalances = loadedApplicationPolicy?.balances ?? [];
  const selectedLeaveBalance = applicationBalances.find((balance) => balance.leaveTypeId === applyLeaveTypeId);
  const applyBlockedReason = (() => {
    if (!applyStartDate || (!applyIsHalfDay && !applyEndDate)) return "Select the required leave dates.";
    if (!applyIsHalfDay && applyEndDate < applyStartDate) return "The To date must be on or after the From date.";
    if (policyError) return policyError;
    if (!loadedApplicationPolicy) return "Loading leave policy…";
    if (!applicationBalances.length) return "No leave types are available for the selected date.";
    if (!selectedLeaveBalance) return "Select a leave type.";
    if (applyIsHalfDay && !selectedLeaveBalance.allowsHalfDay) return "This leave type requires a full-day application.";
    if ((applyIsHalfDay || applyStartDate === applyEndDate) && !selectedLeaveBalance.isUnlimited &&
      selectedLeaveBalance.remainingDays < (applyIsHalfDay ? 0.5 : 1)) {
      return `Insufficient balance for ${selectedLeaveBalance.name}.`;
    }
    if (applyReason.trim().length < 3) return "Enter a leave reason with at least 3 characters.";
    if (applyReason.trim().length > 500) return "Keep the leave reason to 500 characters or fewer.";
    return "";
  })();
  useEffect(() => {
    if (!applyModalOpen || !applyStartDate) return;
    let controller: AbortController | undefined;
    const refresh = () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      setPolicyError("");
      void api<{ balances: LeaveBalance[]; nextPolicyDate: string | null }>(
        `/employee-attendance/leave/my-balances?date=${encodeURIComponent(applyStartDate)}`, { signal: request.signal },
      ).then((policy) => {
        if (request.signal.aborted) return;
        setApplicationPolicy({ ...policy, date: applyStartDate });
        setApplyLeaveTypeId((current) => policy.balances.some((balance) => balance.leaveTypeId === current)
          ? current : policy.balances[0]?.leaveTypeId ?? "");
      }).catch((err) => {
        if (!request.signal.aborted) {
          setApplicationPolicy(null);
          setPolicyError(err instanceof Error ? err.message : "Could not load leave policy.");
        }
      });
    };
    refresh();
    const refreshIfVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refreshIfVisible);
    const interval = window.setInterval(refreshIfVisible, 30_000);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", refreshIfVisible);
      window.clearInterval(interval);
    };
  }, [applyModalOpen, applyStartDate]);

  useEffect(() => {
    if (selectedLeaveBalance && !selectedLeaveBalance.allowsHalfDay) setApplyIsHalfDay(false);
  }, [selectedLeaveBalance]);

  // Load History
  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const res = await api<{ history?: (AttendanceHistoryRecord & { status?: string })[]; items?: AttendanceHistoryRecord[] }>(
        `/employee-attendance/me?year=${historyYear}&month=${historyMonth}`
      );
      setHistoryRecords(res.history?.map((record) => ({
        ...record,
        attendanceStatus: record.status ?? record.attendanceStatus,
      })) ?? res.items ?? []);
    } catch (err) {
      // Ignore background load
    } finally {
      setLoadingHistory(false);
    }
  }, [historyYear, historyMonth]);

  useEffect(() => {
    if (activeTab === "HISTORY") {
      void loadHistory();
    }
  }, [activeTab, loadHistory]);

  // Running timer for an active check-in
  useEffect(() => {
    if (!statusData?.activeAttendanceId || !statusData.attendance?.checkInTime) {
      setElapsedSeconds(0);
      return;
    }

    const checkInDate = new Date(statusData.attendance.checkInTime);
    const updateTimer = () => {
      const diffMs = Math.max(0, Date.now() - checkInDate.getTime());
      setElapsedSeconds(Math.floor(diffMs / 1000));
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, [statusData?.activeAttendanceId, statusData?.attendance?.checkInTime]);

  // Format Timer Seconds into HH:MM:SS
  const formattedTimer = useMemo(() => {
    const hrs = Math.floor(elapsedSeconds / 3600);
    const mins = Math.floor((elapsedSeconds % 3600) / 60);
    const secs = elapsedSeconds % 60;
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }, [elapsedSeconds]);

  // Check-In Handler
  const handleCheckIn = async () => {
    if (punchPending.current || (businessOverview && statusData?.nextAction !== "CHECK_IN")) return;
    if (requiresPhoto || (browserLocationCapture && checkInCapture.location && checkInCapture.location !== "OFF")) {
      navigate("/employee-attendance?mode=self", businessOverview ? { state: { myAttendanceCapture: "check-in" } } : undefined);
      return;
    }
    punchPending.current = true;
    setActionLoading(true);
    setActionError(null);
    setActionSuccess(null);

    let lat: number | undefined;
    let lng: number | undefined;
    let accuracy: number | undefined;

    // Detect browser location
    if (statusData?.captureRequirements?.checkInLocation !== "OFF" && typeof navigator !== "undefined" && navigator.geolocation) {
      try {
        const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            timeout: 10000,
          });
        });
        lat = pos.coords.latitude;
        lng = pos.coords.longitude;
        accuracy = pos.coords.accuracy;
      } catch (geoErr: any) {
        if (statusData?.captureRequirements?.checkInLocation === "REQUIRED" ||
            (!statusData?.captureRequirements && !statusData?.geofenceCheckInEnabled &&
              (statusData?.settings?.verificationMode === "GPS" || statusData?.settings?.verificationMode === "GPS_AND_IP"))) {
          setActionError("GPS location access is required to check in. Please allow location in your browser.");
          punchPending.current = false;
          setActionLoading(false);
          return;
        }
      }
    }

    try {
      const res = await api<{
        success: boolean;
        message: string;
        attendanceRecord: any;
        trackingEligible?: boolean;
        attendance?: { id: string };
      }>("/employee-attendance/check-in", {
        method: "POST",
        body: JSON.stringify({
          latitude: lat,
          longitude: lng,
          accuracy,
        }),
      });

      setActionSuccess(res.message || "Checked in successfully! Shift started.");
      notifyTrackingPunch(res.trackingEligible, res.attendance?.id);
      notifyAttendanceChanged();
      setTimeout(() => setActionSuccess(null), 4000);
      await loadStatus();
    } catch (err: any) {
      if (businessOverview && err instanceof ApiClientError && err.code === "ALREADY_CHECKED_IN") await loadStatus();
      setActionError(err?.message || "Check-in failed. Please verify your workplace location or network.");
    } finally {
      punchPending.current = false;
      setActionLoading(false);
    }
  };

  // Check-Out Handler
  const handleCheckOut = async () => {
    if (punchPending.current || (businessOverview && !statusData?.activeAttendanceId)) return;
    if (requiresCheckoutPhoto || (browserLocationCapture && checkOutCapture.location && checkOutCapture.location !== "OFF")) {
      navigate("/employee-attendance?mode=self", businessOverview ? { state: { myAttendanceCapture: "check-out" } } : undefined);
      return;
    }
    if (!businessOverview && !confirm("Check out of your active shift?")) return;

    punchPending.current = true;
    setActionLoading(true);
    setActionError(null);
    setActionSuccess(null);

    let lat: number | undefined;
    let lng: number | undefined;
    let accuracy: number | undefined;

    if (statusData?.captureRequirements?.checkOutLocation !== "OFF" && typeof navigator !== "undefined" && navigator.geolocation) {
      try {
        const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            timeout: 8000,
          });
        });
        lat = pos.coords.latitude;
        lng = pos.coords.longitude;
        accuracy = pos.coords.accuracy;
      } catch (geoErr) {
        if (statusData?.captureRequirements?.checkOutLocation === "REQUIRED") {
          setActionError("GPS location access is required to check out. Please allow location in your browser.");
          punchPending.current = false;
          setActionLoading(false);
          return;
        }
      }
    }

    try {
      const res = await api<{
        success: boolean;
        message: string;
        alreadyCheckedOut?: boolean;
      }>("/employee-attendance/check-out", {
        method: "POST",
        body: JSON.stringify({
          attendanceId: statusData?.activeAttendanceId ?? undefined,
          latitude: lat,
          longitude: lng,
          accuracy,
        }),
      });

      if (!businessOverview) setStatusData((current) => current ? { ...current, activeAttendanceId: null } : current);
      setActionSuccess(res.alreadyCheckedOut ? "You have already checked out." : "Check Out Successful");
      notifyTrackingPunchEnded();
      notifyAttendanceCheckout();
      if (businessOverview) await loadStatus();
      setTimeout(() => setActionSuccess(null), 4000);
    } catch (err: any) {
      if (isClosedCheckout(err)) {
        if (!businessOverview) setStatusData((current) => current ? { ...current, activeAttendanceId: null } : current);
        setActionSuccess("Attendance refreshed. The check-in has ended.");
        notifyTrackingPunchEnded();
        notifyAttendanceCheckout();
        if (businessOverview) await loadStatus();
      } else setActionError(err?.message || "Check-out failed.");
    } finally {
      punchPending.current = false;
      setActionLoading(false);
    }
  };

  const punchOvertime = async (stop: boolean) => {
    if (punchPending.current || !statusData || (stop ? !statusData.activeOvertimeId : !statusData.canStartOvertime)) return;
    const action = stop ? "overtime-stop" : "overtime-start";
    const { selfie, location } = getPunchCaptureRequirements(action, statusData.overtimeCaptureRequirements);
    if (selfie || (browserLocationCapture && location && location !== "OFF")) {
      navigate("/employee-attendance?mode=self", { state: { myAttendanceCapture: action } });
      return;
    }
    punchPending.current = true;
    setActionLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      let coords: GeolocationCoordinates | undefined;
      if (location !== "OFF") {
        try {
          if (!navigator.geolocation) throw new Error("Location is unavailable.");
          const position = await new Promise<GeolocationPosition>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 10_000 });
          });
          coords = position.coords;
        } catch {
          if (location === "REQUIRED") throw new Error("Allow browser location access to record overtime.");
        }
      }
      const result = await api<{ trackingEligible?: boolean; activeOvertimeId?: string }>(`/employee-attendance/overtime-sessions/${stop ? "stop" : "start"}`, {
        method: "POST",
        body: JSON.stringify({ attendanceId: stop ? statusData.activeOvertimeId : undefined,
          latitude: coords?.latitude, longitude: coords?.longitude, accuracy: coords?.accuracy }),
      });
      setActionSuccess(stop ? "Overtime stopped." : "Overtime started.");
      if (stop) notifyTrackingPunchEnded();
      else notifyTrackingPunch(result.trackingEligible, result.activeOvertimeId);
      notifyAttendanceChanged();
      setTimeout(() => setActionSuccess(null), 4000);
      await loadStatus();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) await loadStatus();
      setActionError(err instanceof Error ? err.message : "Could not record overtime.");
    } finally {
      punchPending.current = false;
      setActionLoading(false);
    }
  };

  const closeApplyLeave = () => {
    if (applying) return;
    setApplyModalOpen(false);
    setApplicationPolicy(null);
    setApplyFiles([]);
    setApplyAttachmentError("");
    setApplyError(null);
  };

  // Apply Leave Submit
  const handleApplyLeave = async (e: FormEvent) => {
    e.preventDefault();
    if (applying || applyBlockedReason) return;

    setApplying(true);
    setApplyError(null);

    try {
      const application = JSON.stringify({
        leaveTypeId: applyLeaveTypeId,
        startDate: applyStartDate,
        endDate: applyIsHalfDay ? applyStartDate : applyEndDate,
        isHalfDay: applyIsHalfDay,
        halfDaySession: applyIsHalfDay ? applyHalfDayPeriod : undefined,
        reason: applyReason.trim(),
      });
      const form = new FormData();
      form.set("application", application);
      applyFiles.forEach((file) => form.append("attachments", file));
      await api("/employee-attendance/leave/apply", { method: "POST", body: applyFiles.length ? form : application });

      setApplyModalOpen(false);
      setApplicationPolicy(null);
      setApplyReason("");
      setApplyFiles([]);
      setApplyAttachmentError("");
      setActionSuccess("Leave request submitted successfully. Awaiting admin approval.");
      setTimeout(() => setActionSuccess(null), 4000);
      void loadLeaves();
    } catch (err: any) {
      setApplyError(err?.message || "Failed to submit leave application.");
    } finally {
      setApplying(false);
    }
  };

  const isCheckedIn = Boolean(statusData?.activeAttendanceId);
  const isOnOvertime = Boolean(statusData?.activeOvertimeId);
  const nextAction = statusData?.nextAction;
  const punchLabel = nextAction ? attendanceActionLabel[nextAction] : null;
  const isCheckedOut =
    statusData?.attendance &&
    statusData.attendance.status !== "ON_WORKING" &&
    Boolean(statusData.attendance.checkOutTime);

  const shift = statusData?.shift;
  const applicableShift = statusData?.assignedShift ?? shift;
  const attendance = statusData?.attendance;

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-12">
      {businessOverview ? (
        <>
          <header className="flex items-center justify-between gap-3">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">My Attendance</h1>
            {statusData?.employee && (
              <Button type="button" variant="secondary" className="h-9 shrink-0 px-3 text-blue-700"
                aria-haspopup="dialog" onClick={() => setDetailsOpen(true)}>
                <FileText className="h-4 w-4" aria-hidden="true" />
                Monthly Reports
              </Button>
            )}
          </header>
          <div className="flex gap-5 border-b border-slate-200" aria-label="Attendance sections">
            {([["CLOCK", "Overview"], ["LEAVE", "Leaves"]] as const).map(([tab, label]) => (
              <button type="button" key={tab} aria-pressed={activeTab === tab} onClick={() => setActiveTab(tab)}
                className="border-b-2 border-transparent px-1.5 pb-2 text-sm font-semibold text-slate-600 aria-pressed:border-blue-600 aria-pressed:text-blue-700">{label}</button>
            ))}
          </div>
        </>
      ) : <>
      {/* Mobile header */}
      <div className="flex items-start justify-between gap-3 lg:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-[#345CF4]/15 bg-[#345CF4]/[0.08] text-[#345CF4]"><Clock className="h-5 w-5" /></span>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold tracking-tight text-stone-900">My Attendance</h1>
            <p className="mt-0.5 text-[11px] leading-4 text-stone-500">Clock in/out, view shifts, manage leave and review history.</p>
          </div>
        </div>
        <Button variant="secondary" className="h-8 shrink-0 px-2.5 text-xs" onClick={() => void loadStatus()} disabled={loading} aria-label="Refresh attendance">
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
        </Button>
      </div>

      {/* Desktop header */}
      <div className="hidden flex-wrap items-center justify-between gap-4 lg:flex">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600 border border-blue-100 shadow-xs">
              <Clock className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-stone-900">
                {statusData?.employee?.fullName ? `${statusData.employee.fullName} — Attendance` : "My Attendance"}
              </h1>
              <p className="text-xs text-stone-500">
                {statusData?.employee?.fullName && <span className="font-semibold text-stone-700">{statusData.employee.fullName} • </span>}
                Clock in/out, view assigned shifts, manage leave applications, and view attendance history
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="secondary" className="h-8 px-3 text-xs" onClick={() => void loadStatus()} disabled={loading}>
            <RefreshCw className={cn("h-3.5 w-3.5 mr-1.5", loading && "animate-spin")} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Mobile navigation tabs */}
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#345CF4]/15 bg-white p-1 lg:hidden" role="tablist" aria-label="Attendance sections">
        {[
          { tab: "CLOCK" as const, label: "Today's Attendance", Icon: Timer },
          { tab: "LEAVE" as const, label: "Leave Management", Icon: Palmtree },
          { tab: "HISTORY" as const, label: "Monthly History", Icon: History },
        ].map(({ tab, label, Icon }) => (
          <button key={tab} type="button" role="tab" aria-selected={activeTab === tab} onClick={() => setActiveTab(tab)} className={cn("flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 text-center text-[9px] font-semibold leading-3 transition-colors", activeTab === tab ? "border-b-2 border-[#345CF4] bg-[#345CF4]/[0.08] text-[#345CF4]" : "border-b-2 border-transparent text-stone-500 hover:bg-stone-50") }>
            <Icon className="h-4 w-4" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Desktop navigation tabs */}
      <div className="hidden border-b border-stone-200 gap-6 lg:flex">
        <button
          type="button"
          onClick={() => setActiveTab("CLOCK")}
          className={cn(
            "pb-3 text-xs font-bold uppercase tracking-wider transition-colors border-b-2 flex items-center gap-2",
            activeTab === "CLOCK"
              ? "border-blue-600 text-blue-600"
              : "border-transparent text-stone-500 hover:text-stone-700"
          )}
        >
          <Timer className="h-4 w-4" />
          Today&apos;s Attendance
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("LEAVE")}
          className={cn(
            "pb-3 text-xs font-bold uppercase tracking-wider transition-colors border-b-2 flex items-center gap-2",
            activeTab === "LEAVE"
              ? "border-blue-600 text-blue-600"
              : "border-transparent text-stone-500 hover:text-stone-700"
          )}
        >
          <Palmtree className="h-4 w-4" />
          Leave Management
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("HISTORY")}
          className={cn(
            "pb-3 text-xs font-bold uppercase tracking-wider transition-colors border-b-2 flex items-center gap-2",
            activeTab === "HISTORY"
              ? "border-blue-600 text-blue-600"
              : "border-transparent text-stone-500 hover:text-stone-700"
          )}
        >
          <History className="h-4 w-4" />
          Monthly History
        </button>
      </div>

      </>}

      {actionSuccess && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-800">
          <CheckCircle2 className={cn("h-4 w-4 text-emerald-600 shrink-0", actionSuccess === "Check Out Successful" && "motion-safe:animate-bounce")} />
          <span role="status">{actionSuccess}</span>
        </div>
      )}

      {error && <ErrorNotice message={error} />}

      {businessOverview && activeTab === "CLOCK" && (
        <Card className="overflow-hidden border-slate-200 bg-white p-0">
          {loading && !statusData ? <p className="p-5 text-sm text-slate-600" role="status">Loading attendance…</p>
            : !statusData?.employee ? <p className="p-5 text-sm text-slate-600">No employee profile is linked to this account.</p>
            : <>
              <div className="flex flex-col gap-5 bg-blue-50/60 p-4 sm:flex-row sm:justify-between sm:p-6">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">{statusData.employee.fullName}</h2>
                  <p className="mt-1 text-sm text-slate-600">{[statusData.employee.designation, statusData.employee.departmentName].filter(Boolean).join(" · ")}</p>
                  <div className="mt-4"><AttendanceClock /></div>
                </div>
                <div className="w-full sm:max-w-xs sm:text-center">
                  <p className={cn("mb-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold",
                    isCheckedOut ? "bg-emerald-100 text-emerald-800" : "bg-white text-blue-800")}>
                    {isCheckedOut && <CheckCircle2 size={14} />}
                    {isOnOvertime ? "On Overtime" : isCheckedIn ? "On Working" : attendance ? attendanceStatusLabel(attendance.status) : "Not checked in"}
                  </p>
                  {punchLabel ? (
                    <SwipePunch key={punchLabel} label={punchLabel} checkout={isCheckedIn || isOnOvertime} busy={actionLoading || loading}
                      onSubmit={() => {
                        if (nextAction === "STOP_OT" || nextAction === "START_OT") void punchOvertime(nextAction === "STOP_OT");
                        else void (nextAction === "CHECK_OUT" ? handleCheckOut() : handleCheckIn());
                      }} />
                  ) : isCheckedOut ? <p className="text-sm text-slate-600">
                    {attendance?.attendanceDate ? `Attendance recorded for ${formatLeaveDate(attendance.attendanceDate)}.` : "Attendance completed."}
                  </p>
                    : null}
                </div>
              </div>
              {actionError && <div className="px-4 pt-3 sm:px-6"><ErrorNotice message={actionError} /></div>}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 p-4 sm:grid-cols-5 sm:p-6">
                {([
                  ["Check In", attendancePunchTime(attendance?.checkInTime)],
                  ["Check Out", attendancePunchTime(attendance?.checkOutTime)],
                  ["Working Hours", isCheckedIn && attendance?.checkInTime ? formattedTimer : attendanceHours(attendance?.totalWorkingMinutes)],
                  ["Assigned Shift", applicableShift ? <>
                    {applicableShift.name}
                    <span className="block text-xs font-normal text-slate-600">
                      {formatTime12(applicableShift.startTime)} – {formatTime12(applicableShift.endTime)}
                      {applicableShift.isOvernight && " (next day)"}
                    </span>
                  </> : "—"],
                  ["Workplace", statusData.captureRequirements?.anywhereGps ? "Anywhere" :
                    (statusData.locationConfig?.locations.map(({ name }) => name).filter(Boolean).join(", ") || statusData.workplace?.name || "—")],
                ] as const).map(([label, value]) => <div key={label} className="min-w-0">
                  <dt className="text-xs font-medium text-slate-600">{label}</dt><dd className="mt-1 break-words text-sm font-semibold tabular-nums text-slate-900">{value}</dd>
                </div>)}
              </dl>
            </>}
        </Card>
      )}
      {businessOverview && detailsOpen && statusData?.employee && <MyAttendanceDetails
        employee={{ name: statusData.employee.fullName, designation: statusData.employee.designation, department: statusData.employee.departmentName }}
        today={statusData.today} payrollEnabled={Boolean(plan?.features.includes("payroll_management"))} onClose={() => setDetailsOpen(false)} />}

      {/* TAB 1: CLOCK IN / CLOCK OUT & LIVE STATUS */}
      {!businessOverview && activeTab === "CLOCK" && (
        <div className="space-y-6">
          {/* Top Status Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Shift Card */}
            <Card className="p-4 bg-white shadow-xs border border-stone-200">
              <div className="flex items-center gap-3 mb-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                  <Clock className="h-4 w-4" />
                </span>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                    Assigned Shift
                  </span>
                  <h3 className="text-sm font-bold text-stone-900">{shift?.name || "Standard Shift"}</h3>
                </div>
              </div>
              <div className="space-y-1 text-xs text-stone-600 pt-1 border-t border-stone-100">
                <div className="flex justify-between">
                  <span>Shift Hours:</span>
                  <span className="font-semibold text-stone-800">
                    {shift?.startTime || "09:00"} – {shift?.endTime || "18:00"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Break:</span>
                  <span className="font-medium text-stone-700">{shift?.breakMinutes ?? 60} mins</span>
                </div>
                <div className="flex justify-between">
                  <span>Full / Half Day:</span>
                  <span className="font-medium text-stone-700">
                    {shift?.minFullDayHours ?? 8}h / {shift?.minHalfDayHours ?? 4}h
                  </span>
                </div>
              </div>
            </Card>

            {/* Workplace / Geofence Card */}
            <Card className="p-4 bg-white shadow-xs border border-stone-200">
              <div className="flex items-center gap-3 mb-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                  <MapPin className="h-4 w-4" />
                </span>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                    Workplace Location
                  </span>
                  <h3 className="text-sm font-bold text-stone-900 truncate">
                    {statusData?.workplace?.name || "Main Office / Anywhere"}
                  </h3>
                </div>
              </div>
              <div className="space-y-1 text-xs text-stone-600 pt-1 border-t border-stone-100">
                <div className="flex justify-between">
                  <span>Verification:</span>
                  <span className="font-semibold text-blue-700">
                    {statusData?.settings?.verificationMode || "GPS / IP"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Geofence Radius:</span>
                  <span className="font-medium text-stone-700">
                    {statusData?.workplace?.radiusMeters || statusData?.settings?.defaultRadiusMeters || 100} meters
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Tracking:</span>
                  <span className="font-medium text-stone-700">
                    {statusData?.settings?.trackingEnabled ? "Enabled during shift" : "Disabled"}
                  </span>
                </div>
              </div>
            </Card>

            {/* Working Status Card */}
            <Card className="p-4 bg-white shadow-xs border border-stone-200">
              <div className="flex items-center gap-3 mb-2">
                <span
                  className={cn(
                    "flex h-8 w-8 items-center justify-center rounded-lg",
                    isCheckedIn
                      ? "bg-emerald-50 text-emerald-600"
                      : isCheckedOut
                      ? "bg-blue-50 text-blue-600"
                      : "bg-stone-100 text-stone-500"
                  )}
                >
                  <UserCheck className="h-4 w-4" />
                </span>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                    Today&apos;s Status
                  </span>
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-bold uppercase",
                        isCheckedIn
                          ? "bg-emerald-100 text-emerald-800 animate-pulse"
                          : attendance?.status === "FULL_DAY"
                          ? "bg-emerald-100 text-emerald-800"
                          : attendance?.status === "HALF_DAY"
                          ? "bg-sky-100 text-sky-800"
                          : attendance?.status === "INSUFFICIENT_HOURS"
                          ? "bg-amber-100 text-amber-800"
                          : attendance?.status === "ON_LEAVE"
                          ? "bg-purple-100 text-purple-800"
                          : "bg-stone-100 text-stone-600"
                      )}
                    >
                      {isCheckedIn ? "● Currently Working" : (attendance?.status ? attendance.status.replace("_", " ") : "Not Checked In")}
                    </span>
                  </div>
                </div>
              </div>
              <div className="space-y-1 text-xs text-stone-600 pt-1 border-t border-stone-100">
                <div className="flex justify-between">
                  <span>Check In:</span>
                  <span className="font-semibold text-stone-800">
                    {attendance?.checkInTime
                      ? new Date(attendance.checkInTime).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })
                      : "—"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Check Out:</span>
                  <span className="font-semibold text-stone-800">
                    {attendance?.checkOutTime
                      ? new Date(attendance.checkOutTime).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })
                      : "—"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Working Hours:</span>
                  <span className="font-semibold text-emerald-700">
                    {attendance?.totalWorkingMinutes
                      ? `${Math.floor(attendance.totalWorkingMinutes / 60)}h ${
                          attendance.totalWorkingMinutes % 60
                        }m`
                      : isCheckedIn
                      ? formattedTimer
                      : "0h 0m"}
                  </span>
                </div>
              </div>
            </Card>
          </div>

          {/* Action Hero Section */}
          <Card className="p-8 bg-gradient-to-br from-white to-stone-50 shadow-sm border border-stone-200 text-center">
            {actionError && (
              <div className="mb-6 max-w-md mx-auto text-left">
                <ErrorNotice message={actionError} />
              </div>
            )}

            {!isCheckedIn && !isCheckedOut && (
              <div className="max-w-md mx-auto space-y-4">
                <div className="flex justify-center">
                  <span className="h-16 w-16 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center border border-blue-100 shadow-sm">
                    <Clock className="h-8 w-8" />
                  </span>
                </div>
                <div>
                  <h2 className="text-xl font-bold text-stone-900">Ready to start work?</h2>
                  <p className="text-xs text-stone-500 mt-1">
                    Click &ldquo;Check In&rdquo; below to record your attendance. Your device GPS location and workplace
                    geofence will be validated.
                  </p>
                </div>

                <div className="pt-2">
                  <Button
                    onClick={handleCheckIn}
                    disabled={actionLoading}
                    className="w-full sm:w-64 h-12 text-sm font-bold bg-blue-600 hover:bg-blue-700 shadow-sm"
                  >
                    {actionLoading ? (
                      <>
                        <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                        Verifying & Checking In...
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-5 w-5 mr-2" />
                        Check In Now
                      </>
                    )}
                  </Button>
                </div>

                <p className="text-[11px] text-stone-400">
                  Server timestamp will be recorded. Please ensure location services are enabled on your device.
                </p>
              </div>
            )}

            {isCheckedIn && (
              <div className="max-w-md mx-auto space-y-4">
                <div className="flex justify-center">
                  <span className="relative flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 border border-emerald-100 shadow-sm">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-2xl bg-emerald-400 opacity-20" />
                    <Hourglass className="h-8 w-8 animate-pulse text-emerald-600" />
                  </span>
                </div>

                <div>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                    <span className="h-2 w-2 rounded-full bg-emerald-600 animate-ping" />
                    Currently Working
                  </span>
                  <h2 className="text-3xl font-mono font-bold text-stone-900 mt-2">{formattedTimer}</h2>
                  <p className="text-xs text-stone-500 mt-1">
                    Checked in at{" "}
                    {attendance?.checkInTime &&
                      new Date(attendance.checkInTime).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    {!attendance?.punctuality && attendance?.isLateCheckIn && (
                      <span className="ml-2 text-red-600 font-semibold">
                        (Late by {attendance.lateMinutes} mins)
                      </span>
                    )}
                    <EmployeePunctualityDetails report={attendance?.punctuality} kind="late" />
                  </p>
                </div>

                <div className="pt-2">
                  <Button
                    variant="secondary"
                    onClick={handleCheckOut}
                    disabled={actionLoading}
                    className="w-full sm:w-64 h-12 text-sm font-bold border-red-300 text-red-700 hover:bg-red-50 hover:border-red-400 shadow-sm"
                  >
                    {actionLoading ? (
                      <>
                        <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                        Processing Check Out...
                      </>
                    ) : (
                      <>
                        <LogOut className="h-5 w-5 mr-2 text-red-600" />
                        Check Out
                      </>
                    )}
                  </Button>
                </div>
              </div>
            )}

            {isCheckedOut && (
              <div className="max-w-md mx-auto space-y-4">
                <div className="flex justify-center">
                  <span className="h-16 w-16 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center border border-blue-100 shadow-sm">
                    <CheckCircle2 className="h-8 w-8" />
                  </span>
                </div>
                <div>
                  <h2 className="text-xl font-bold text-stone-900">Attendance Completed for Today</h2>
                  <p className="text-xs text-stone-500 mt-1">
                    Your working session is concluded and hours are finalized according to your assigned shift rules.
                  </p>
                </div>

                <div className="rounded-xl border border-stone-200 bg-white p-4 text-xs space-y-2 text-left">
                  <div className="flex justify-between">
                    <span className="text-stone-500">Check In Time:</span>
                    <span className="font-semibold text-stone-800">
                      {attendance?.checkInTime && new Date(attendance.checkInTime).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-stone-500">Check Out Time:</span>
                    <span className="font-semibold text-stone-800">
                      {attendance?.checkOutTime && new Date(attendance.checkOutTime).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-stone-500">Total Net Working Hours:</span>
                    <span className="font-bold text-emerald-700">
                      {attendance?.totalWorkingMinutes
                        ? `${Math.floor(attendance.totalWorkingMinutes / 60)} hrs ${
                            attendance.totalWorkingMinutes % 60
                          } mins`
                        : "0 hrs"}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-stone-100 pt-2">
                    <span className="text-stone-500">Final Shift Status:</span>
                    <span className="font-bold text-blue-700">{attendance?.status}</span>
                  </div>
                  <EmployeePunctualityDetails report={attendance?.punctuality} />
                  <EmployeeOvertimeDetails overtime={attendance?.overtime} />
                  <EmployeeGeofenceDetails results={attendance?.geofence} />
                  <EmployeeCalendarDetails details={attendance} />
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {activeTab === "LEAVE" && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-slate-900">My Leave Balances &amp; Applications</h2>
            <Button className="h-8 px-3 text-xs" onClick={() => setApplyModalOpen(true)}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Apply for Leave
            </Button>
          </div>

          <div className="grid auto-rows-fr grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
            {leaveBalances.map((balance) => (
              <Card key={balance.leaveTypeId} className="flex min-w-0 flex-col gap-2 border border-blue-100 bg-white p-3 shadow-none">
                <h3 className="truncate text-sm font-semibold text-slate-900" title={balance.name}>{balance.name}</h3>
                <dl className="space-y-1.5">
                  <div>
                    <dt className="text-[11px] text-slate-500">Available Days</dt>
                    <dd className="text-lg font-bold tabular-nums text-blue-700">{balance.isUnlimited ? "Unlimited" : balance.remainingDays}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 border-t border-blue-50 pt-1.5 text-xs">
                    <dt className="text-slate-500">Total Allocation</dt>
                    <dd className="font-semibold tabular-nums text-slate-800">{balance.isUnlimited ? "Unlimited" : (balance.allocatedDays ?? balance.accruedDays)}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs">
                    <dt className="text-slate-500">Used Days</dt>
                    <dd className="font-semibold tabular-nums text-slate-800">{balance.usedDays}</dd>
                  </div>
                </dl>
              </Card>
            ))}
          </div>

          <Card className="min-w-0 space-y-3 border border-slate-200 bg-white p-3 sm:p-4">
            <h3 className="text-sm font-bold text-slate-900">Leave Applications History</h3>
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[39rem] table-fixed text-left text-xs text-slate-700">
                <colgroup>
                  <col className="w-[19%]" />
                  <col className="w-[15%]" />
                  <col className="w-[15%]" />
                  <col className="w-[10%]" />
                  <col className="w-[20%]" />
                  <col className="w-[12%]" />
                  <col className="w-[9%]" />
                </colgroup>
                <thead className="border-b border-slate-200 bg-slate-50 font-semibold">
                  <tr>
                    {["Leave Type", "From Date", "To Date", "Days", "Reason", "Status", "Actions"].map((column) => (
                      <th scope="col" className="whitespace-nowrap px-2.5 py-2 last:sticky last:right-0 last:bg-slate-50 last:text-center sm:px-3" key={column}>{column}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leaveRequests.length === 0 && (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">No leave requests submitted yet.</td></tr>
                  )}
                  {leaveRequests.map((request) => {
                    const status = leaveStatusStyles[request.status];
                    const reason = request.reason?.trim() ?? "";
                    const reasonPreview = reason.length > 64 ? `${reason.slice(0, 64).trimEnd()}…` : reason;
                    return (
                      <tr key={request.id} className="group hover:bg-blue-50/50">
                        <td className="truncate px-2.5 py-1.5 font-semibold text-slate-900 sm:px-3">{request.leaveTypeName}</td>
                        <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums sm:px-3">{formatLeaveDate(request.startDate)}</td>
                        <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums sm:px-3">{formatLeaveDate(request.endDate)}</td>
                        <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums sm:px-3">{formatLeaveDays(request)}</td>
                        <td className="truncate px-2.5 py-1.5 text-slate-600 sm:px-3">{reasonPreview || "—"}</td>
                        <td className="px-2.5 py-1.5 sm:px-3">
                          <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium", status.className)}>{status.label}</span>
                        </td>
                        <td className="sticky right-0 bg-white px-2 py-1 text-center group-hover:bg-blue-50">
                          <button type="button" title="View Details" aria-label="View Details"
                            onClick={() => setLeaveDetailsId(request.id)}
                            className="inline-grid size-7 place-items-center rounded-md text-blue-700 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-500">
                            <Eye size={16} aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <Dialog open={Boolean(leaveDetails)} onClose={() => setLeaveDetailsId(null)} title="Leave Application Details" className="max-w-lg">
            {leaveDetails && <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-slate-900">{leaveDetails.leaveTypeName}</h3>
                  <p className="text-xs text-slate-500">{leaveDetails.isPaid ? "Paid leave" : "Unpaid leave"}</p>
                  {leaveDetails.requestedLeaveTypeName && leaveDetails.requestedLeaveTypeName !== leaveDetails.leaveTypeName && (
                    <p className="mt-1 text-xs text-slate-500">Requested as {leaveDetails.requestedLeaveTypeName}</p>
                  )}
                </div>
                <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", leaveStatusStyles[leaveDetails.status].className)}>
                  {leaveStatusStyles[leaveDetails.status].label}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-2 rounded-lg bg-blue-50 p-3 text-xs sm:grid-cols-3">
                <div><dt className="text-slate-500">From Date</dt><dd className="font-medium">{formatLeaveDate(leaveDetails.startDate)}</dd></div>
                <div><dt className="text-slate-500">To Date</dt><dd className="font-medium">{formatLeaveDate(leaveDetails.endDate)}</dd></div>
                <div>
                  <dt className="text-slate-500">Days</dt><dd className="font-medium">{formatLeaveDays(leaveDetails)}</dd>
                  {leaveDetails.halfDayPeriod === "FIRST_HALF" && <dd className="text-slate-500">First Half</dd>}
                  {leaveDetails.halfDayPeriod === "SECOND_HALF" && <dd className="text-slate-500">Second Half</dd>}
                </div>
              </dl>
              <div>
                <h4 className="text-xs font-semibold text-slate-700">Reason</h4>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800">{leaveDetails.reason || "—"}</p>
              </div>
              {leaveDetails.attachments && leaveDetails.attachments.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-slate-700">Attachments</h4>
                  <LeaveAttachments requestId={leaveDetails.id} attachments={leaveDetails.attachments} />
                </div>
              )}
              {(leaveDetails.reviewRemarks || leaveDetails.reviewedByName) && (
                <div>
                  <h4 className="text-xs font-semibold text-slate-700">Admin Review Remarks</h4>
                  {leaveDetails.reviewRemarks && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800">{leaveDetails.reviewRemarks}</p>}
                  {leaveDetails.reviewedByName && <p className="mt-1 text-xs text-slate-500">Reviewed by {leaveDetails.reviewedByName}</p>}
                </div>
              )}
              <div className="flex justify-end border-t border-slate-100 pt-3">
                <Button type="button" variant="secondary" onClick={() => setLeaveDetailsId(null)}>Done</Button>
              </div>
            </div>}
          </Dialog>
        </section>
      )}

      {/* TAB 3: MONTHLY HISTORY */}
      {!businessOverview && activeTab === "HISTORY" && (
        <div className="hidden lg:block">
        <Card className="p-6 bg-white shadow-sm border border-stone-200 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-stone-900">Attendance Log</h2>
              <p className="text-xs text-stone-500">Review your past daily working records and finalized hours</p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={historyMonth}
                onChange={(e) => setHistoryMonth(Number(e.target.value))}
                className="rounded border border-stone-300 bg-white px-2.5 py-1 text-xs text-stone-800"
              >
                {[
                  "January",
                  "February",
                  "March",
                  "April",
                  "May",
                  "June",
                  "July",
                  "August",
                  "September",
                  "October",
                  "November",
                  "December",
                ].map((m, idx) => (
                  <option key={m} value={idx + 1}>
                    {m}
                  </option>
                ))}
              </select>
              <select
                value={historyYear}
                onChange={(e) => setHistoryYear(Number(e.target.value))}
                className="rounded border border-stone-300 bg-white px-2.5 py-1 text-xs text-stone-800"
              >
                {[historyYear - 1, historyYear, historyYear + 1].map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-stone-200">
            <table className="w-full text-left text-xs text-stone-700">
              <thead className="bg-stone-50 text-stone-600 font-semibold uppercase tracking-wider border-b border-stone-200">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Check In</th>
                  <th className="px-4 py-3">Check Out</th>
                  <th className="px-4 py-3">Working Hours</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Flags / Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 bg-white font-medium">
                {historyRecords.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-stone-400 italic">
                      No attendance records found for this period.
                    </td>
                  </tr>
                ) : (
                  historyRecords.map((rec) => (
                    <tr key={rec.id} className="hover:bg-stone-50/75 transition-colors">
                      <td className="px-4 py-3 font-semibold text-stone-900 font-mono">{rec.attendanceDate}</td>
                      <td className="px-4 py-3 text-stone-700">
                        {rec.checkInTime ? new Date(rec.checkInTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}
                      </td>
                      <td className="px-4 py-3 text-stone-700">
                        {rec.checkOutTime ? new Date(rec.checkOutTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}
                      </td>
                      <td className="px-4 py-3 font-semibold text-stone-800">
                        {rec.totalWorkingMinutes
                          ? `${Math.floor(rec.totalWorkingMinutes / 60)}h ${rec.totalWorkingMinutes % 60}m`
                          : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase",
                            rec.attendanceStatus === "FULL_DAY"
                              ? "bg-emerald-100 text-emerald-800"
                              : rec.attendanceStatus === "HALF_DAY"
                              ? "bg-sky-100 text-sky-800"
                              : rec.attendanceStatus === "ON_WORKING"
                              ? "bg-emerald-50 text-emerald-700 animate-pulse"
                              : rec.attendanceStatus === "INSUFFICIENT_HOURS"
                              ? "bg-amber-100 text-amber-800"
                              : rec.attendanceStatus === "ON_LEAVE"
                              ? "bg-purple-100 text-purple-800"
                              : "bg-stone-100 text-stone-600"
                          )}
                        >
                          {rec.attendanceStatus}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-stone-500">
                        <div className="flex flex-wrap items-center gap-1">
                          <EmployeePunctualityDetails report={rec.punctuality} />
                          <EmployeeOvertimeDetails overtime={rec.overtime} />
                          <EmployeeGeofenceDetails results={rec.geofence} />
                          <EmployeeCalendarDetails details={rec} />
                          {!rec.punctuality && rec.isLateCheckIn && (
                            <span className="rounded bg-red-100 px-1.5 py-0.2 text-[10px] font-semibold text-red-700">
                              Late ({rec.lateMinutes}m)
                            </span>
                          )}
                          {!rec.punctuality && rec.isEarlyCheckout && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[10px] font-semibold text-amber-700">
                              Early Exit ({rec.earlyMinutes}m)
                            </span>
                          )}
                          {rec.remarks && <span className="text-stone-400 text-[11px] truncate">{rec.remarks}</span>}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
        </div>
      )}

      {/* Mobile monthly history */}
      {!businessOverview && activeTab === "HISTORY" && (
        <div className="space-y-3 lg:hidden">
          <Card className="border-[#345CF4]/15 bg-[#345CF4]/[0.06] p-3 shadow-none">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2"><span className="grid h-8 w-8 place-items-center rounded-lg bg-[#E0EFFF] text-[#345CF4]"><Calendar size={16} /></span><h2 className="text-sm font-bold text-stone-900">Attendance Log</h2></div>
                <p className="mt-2 text-[11px] leading-4 text-stone-600">Review your past daily working records and finalized hours.</p>
              </div>
              <History size={22} className="shrink-0 text-[#345CF4]" aria-hidden="true" />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="grid min-w-0 gap-1 text-[10px] font-semibold uppercase tracking-wide text-stone-500">Month<select value={historyMonth} onChange={(e) => setHistoryMonth(Number(e.target.value))} className="h-9 min-w-0 rounded-lg border border-[#345CF4]/15 bg-white px-2 text-xs font-medium normal-case tracking-normal text-stone-800 focus:border-[#345CF4] focus:outline-none focus:ring-2 focus:ring-[#345CF4]/15">{["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, idx) => <option key={m} value={idx + 1}>{m}</option>)}</select></label>
              <label className="grid min-w-0 gap-1 text-[10px] font-semibold uppercase tracking-wide text-stone-500">Year<select value={historyYear} onChange={(e) => setHistoryYear(Number(e.target.value))} className="h-9 min-w-0 rounded-lg border border-[#345CF4]/15 bg-white px-2 text-xs font-medium normal-case tracking-normal text-stone-800 focus:border-[#345CF4] focus:outline-none focus:ring-2 focus:ring-[#345CF4]/15">{[historyYear - 1, historyYear, historyYear + 1].map((y) => <option key={y} value={y}>{y}</option>)}</select></label>
            </div>
          </Card>

          {historyRecords.length === 0 ? (
            <Card className="border border-stone-200 bg-white p-3 shadow-none"><div className="flex flex-col items-center justify-center py-12 text-center"><span className="grid h-14 w-14 place-items-center rounded-2xl bg-[#345CF4]/[0.08] text-[#345CF4]"><Calendar size={28} /></span><p className="mt-3 text-xs font-medium italic text-stone-500">No attendance records found for this period.</p></div></Card>
          ) : (
            <div className="space-y-2">
              {historyRecords.map((rec) => (
                <Card key={rec.id} className="border border-stone-200 bg-white p-3 shadow-none">
                  <div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="truncate text-sm font-semibold text-stone-900">{rec.attendanceDate}</p><div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-stone-500"><span>Check-in: {rec.checkInTime ? new Date(rec.checkInTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</span><span aria-hidden="true">·</span><span>Check-out: {rec.checkOutTime ? new Date(rec.checkOutTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</span></div></div><span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase", rec.attendanceStatus === "FULL_DAY" ? "bg-emerald-100 text-emerald-800" : rec.attendanceStatus === "HALF_DAY" ? "bg-sky-100 text-sky-800" : rec.attendanceStatus === "ON_WORKING" ? "bg-emerald-50 text-emerald-700" : rec.attendanceStatus === "INSUFFICIENT_HOURS" ? "bg-amber-100 text-amber-800" : rec.attendanceStatus === "ON_LEAVE" ? "bg-purple-100 text-purple-800" : "bg-stone-100 text-stone-600")}>{rec.attendanceStatus}</span></div>
                  <div className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-stone-50 px-2.5 py-2 text-xs"><span className="text-stone-500">Total working hours</span><span className="font-semibold text-stone-800">{rec.totalWorkingMinutes ? `${Math.floor(rec.totalWorkingMinutes / 60)}h ${rec.totalWorkingMinutes % 60}m` : "—"}</span></div>
                  {(rec.punctuality || rec.overtime || rec.geofence || rec.remarks || rec.isLateCheckIn || rec.isEarlyCheckout) && <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5 text-[10px] text-stone-500"><EmployeePunctualityDetails report={rec.punctuality} /><EmployeeOvertimeDetails overtime={rec.overtime} /><EmployeeGeofenceDetails results={rec.geofence} />{!rec.punctuality && rec.isLateCheckIn && <span className="rounded bg-red-100 px-1.5 py-0.5 font-semibold text-red-700">Late ({rec.lateMinutes}m)</span>}{!rec.punctuality && rec.isEarlyCheckout && <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-700">Early Exit ({rec.earlyMinutes}m)</span>}{rec.remarks && <span className="break-words text-stone-500">{rec.remarks}</span>}</div>}
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      <Dialog open={applyModalOpen} onClose={closeApplyLeave} title="Apply for Leave" className="max-w-lg">
        <form onSubmit={handleApplyLeave} noValidate className="space-y-3.5">
          {applyError && <ErrorNotice message={applyError} />}
          <div className="space-y-1">
            <label htmlFor="apply-leave-type" className="text-xs font-semibold text-slate-700">Leave Type</label>
            <ModernSelect id="apply-leave-type" value={applyLeaveTypeId} placeholder="Select leave type"
              disabled={!applicationBalances.length || applying}
              options={applicationBalances.map((balance) => ({
                value: balance.leaveTypeId,
                label: balance.isUnlimited && balance.code === "LOP"
                  ? balance.name
                  : `${balance.name} · ${balance.isUnlimited ? "Unlimited" : `${balance.remainingDays} days available`}`,
              }))}
              onChange={(id) => {
                setApplyLeaveTypeId(id);
                if (!applicationBalances.find((balance) => balance.leaveTypeId === id)?.allowsHalfDay) setApplyIsHalfDay(false);
              }} />
            {loadedApplicationPolicy?.nextPolicyDate && (
              <p className="text-xs text-slate-600">Your next leave policy takes effect on {loadedApplicationPolicy.nextPolicyDate}.</p>
            )}
          </div>

          <fieldset className="space-y-1">
            <legend className="text-xs font-semibold text-slate-700">Duration</legend>
            <div className="flex flex-wrap gap-2">
              {[false, true].map((half) => (
                <button type="button" key={String(half)} aria-pressed={applyIsHalfDay === half} onClick={() => setApplyIsHalfDay(half)}
                  disabled={half && !selectedLeaveBalance?.allowsHalfDay}
                  className={cn("rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-40",
                    applyIsHalfDay === half ? "border-blue-600 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-700")}>
                  {half ? "Half Day" : "Full Day"}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs font-semibold text-slate-700">
              {applyIsHalfDay ? "Date" : "From"}
              <Input type="date" value={applyStartDate} required onChange={(event) => {
                const date = event.target.value;
                // Match the loaded policy by date. An edit can resolve to the same
                // date, in which case the policy-loading effect does not rerun.
                setApplyStartDate(date);
                if (date > applyEndDate) setApplyEndDate(date);
              }} />
            </label>
            {applyIsHalfDay ? (
              <div className="space-y-1">
                <label htmlFor="apply-leave-half" className="text-xs font-semibold text-slate-700">Session</label>
                <ModernSelect id="apply-leave-half" value={applyHalfDayPeriod} placeholder="Select session"
                  options={[{ value: "FIRST_HALF", label: "First Half" }, { value: "SECOND_HALF", label: "Second Half" }]}
                  onChange={(value) => setApplyHalfDayPeriod(value === "SECOND_HALF" ? "SECOND_HALF" : "FIRST_HALF")} />
              </div>
            ) : (
              <label className="space-y-1 text-xs font-semibold text-slate-700">To
                <Input type="date" min={applyStartDate} value={applyEndDate} required onChange={(event) => setApplyEndDate(event.target.value)} />
              </label>
            )}
          </div>

          <label className="block space-y-1 text-xs font-semibold text-slate-700">
            Reason
            <textarea rows={3} required minLength={3} maxLength={500} value={applyReason} onChange={(event) => setApplyReason(event.target.value)}
              className="w-full rounded-lg border border-slate-300 p-2.5 text-sm font-normal focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
          </label>

          <div>
            <label className="block space-y-1 text-xs font-semibold text-slate-700">
              Supporting documents (optional)
              <input type="file" multiple accept={leaveAttachmentAccept} disabled={applying}
                className="block w-full rounded-lg border border-slate-200 p-1 text-xs file:mr-2 file:rounded-md file:border-0 file:bg-blue-50 file:px-2 file:py-1.5 file:text-blue-700"
                onChange={(event) => {
                  const selected = Array.from(event.target.files ?? []);
                  const valid = selected.filter((file) => file.size > 0 && file.size <= 10 * 1024 * 1024 &&
                    leaveAttachmentAccept.split(",").some((extension) => file.name.toLowerCase().endsWith(extension)));
                  setApplyFiles((files) => [...files, ...valid]);
                  setApplyAttachmentError(valid.length === selected.length ? "" :
                    "Unsupported, empty or oversized files were skipped. Use images, PDF, DOC or DOCX up to 10 MB per file.");
                  event.target.value = "";
                }} />
            </label>
            <p className="mt-1 text-xs text-slate-500">Images, PDF, DOC or DOCX · 10 MB per file</p>
            {applyAttachmentError && <p className="mt-1 text-xs text-red-700" role="status">{applyAttachmentError}</p>}
            <DraftLeaveAttachments files={applyFiles} onRemove={(file) => setApplyFiles((files) => files.filter((item) => item !== file))} />
          </div>

          {applyBlockedReason && !applying && <p id="apply-leave-validation" role="status" className="text-xs text-slate-600">{applyBlockedReason}</p>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            <Button type="button" variant="secondary" onClick={closeApplyLeave} disabled={applying}>Cancel</Button>
            <Button type="submit" disabled={applying || Boolean(applyBlockedReason)}
              aria-describedby={applyBlockedReason && !applying ? "apply-leave-validation" : undefined}>
              {applying ? "Applying…" : "Apply Leave"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
