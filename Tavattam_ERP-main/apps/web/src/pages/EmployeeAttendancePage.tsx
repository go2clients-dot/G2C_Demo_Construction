import { useLocation, useNavigate } from "react-router-dom";
import { selectionPillClassName } from "../components/ui";
import { DailyAttendanceAdjustmentDialog, type DailyAttendanceAdjustment } from "../components/attendance/DailyAttendanceAdjustmentDialog";
import type { AttendanceFine } from "@tavattam/shared";
import { hasWorkspaceModule } from "@tavattam/shared";
import {
  AlertCircle,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  Camera,
  Edit2,
  Eye,
  ExternalLink,
  FileBarChart2,
  FileText,
  History,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  MapPin,
  Navigation,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
  Wallet,
} from "lucide-react";
import { lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getKolkataTodayIso,
  type LiveEmployeeTrackingResponse,
  type EmployeeAttendanceMode,
  type EmployeeAttendanceStatus,
  type EmployeeAttendanceCaptureRequirements,
  type EmployeeGeofencePunch,
  type EmployeeGeofenceResult,
  type EmployeeOvertimeResult,
  type OvertimeMultiplier,
  type WorkingTimeRange,
} from "@tavattam/shared";
import { useAuth } from "../auth";
import { EmployeePunctualityDetails } from "../components/attendance/EmployeePunctualityDetails";
import { canViewTeamLocation } from "../lib/employee-tracking-access";
import { LegacyTrackingLink } from "../components/attendance/LegacyTrackingLink";
import { EmployeeGeofenceDetails } from "../components/attendance/EmployeeGeofenceDetails";
import { EmployeeGeofenceReviewDialog } from "../components/attendance/EmployeeGeofenceReviewDialog";
import { AutomatedAttendanceLog, AutomatedAttendancePeriod, attendanceStatusLabel, type AttendanceLogSection } from "../components/attendance/AutomatedAttendanceLog";
import { EmployeeOvertimeDetails } from "../components/attendance/EmployeeOvertimeDetails";
import { EmployeeCalendarDetails } from "../components/attendance/EmployeeCalendarDetails";
import { WorkedExcludedTimeCorrection, type WorkingHoursCorrectionData } from "../components/attendance/WorkedExcludedTimeCorrection";
import { ManualAttendanceEntryDialog, type ManualAttendanceAction } from "../components/attendance/ManualAttendanceEntryDialog";
import { EmployeeOvertimeReviewDialog } from "../components/attendance/EmployeeOvertimeReviewDialog";
import { Button, Card, Dialog, Input } from "../components/ui";
import { isClosedCheckout, notifyAttendanceChanged, notifyAttendanceCheckout, watchAttendanceCheckout } from "../lib/attendanceRefresh";
import { api, API_URL, ApiClientError } from "../lib/api";
import { formatDate, formatDateTime, localIsoDate } from "../lib/dates";
import { BusinessEmployeeSalaryPanel } from "../components/attendance/BusinessEmployeeSalaryPanel";
import { BusinessEmployeeAttendanceDialog, businessEmployeeTabs, type BusinessEmployeeTab } from "../components/attendance/BusinessEmployeeAttendanceDialog";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import { ModernSelect } from "./NewProjectPage";
import { RouteModuleBoundary } from "../components/RouteModuleBoundary";
import { AttendanceLocationCapture, AttendanceSelfieCapture, getPunchCaptureRequirements, type AttendanceCaptureAction } from "../components/attendance/AttendanceSelfieCapture";
import { cn } from "../lib/utils";
import { notifyTrackingPunch, notifyTrackingPunchEnded } from "../lib/browserAttendanceTracking";
import { requestCurrentBrowserGps } from "../lib/attendanceLocation";

function formatTimeOnly(value?: string | null): string {
  if (!value) return "—";
  try {
    const date = new Date(value.endsWith("Z") ? value : `${value.replace(" ", "T")}Z`);
    return Number.isNaN(date.getTime())
      ? value
      : date.toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        });
  } catch {
    return value;
  }
}

type PrimaryAttendanceStatus =
  | "UNMARKED"
  | "FULL_DAY"
  | "HALF_DAY"
  | "HALF_DAY_FIRST_HALF"
  | "HALF_DAY_SECOND_HALF"
  | "ABSENT"
  | "PAID_LEAVE"
  | "UNPAID_LEAVE"
  | "ON_WORKING"
  | "INSUFFICIENT_HOURS"
  | "MISSING_CHECKOUT"
  | "ON_LEAVE";

export const FAST_EDIT_STATUSES = [
  {
    status: "FULL_DAY",
    label: "Present",
    activeClass: "bg-emerald-600 text-white border-emerald-600 font-semibold shadow-xs hover:bg-emerald-700",
  },
  {
    status: "HALF_DAY",
    label: "Half Day",
    activeClass: "bg-blue-600 text-white border-blue-600 font-semibold shadow-xs hover:bg-blue-700",
  },
  {
    status: "ABSENT",
    label: "Absent",
    activeClass: "bg-rose-600 text-white border-rose-600 font-semibold shadow-xs hover:bg-rose-700",
  },
  {
    status: "PAID_LEAVE",
    label: "Paid Leave",
    activeClass: "bg-amber-600 text-white border-amber-600 font-semibold shadow-xs hover:bg-amber-700",
  },
  {
    status: "UNPAID_LEAVE",
    label: "Unpaid Leave",
    activeClass: "bg-red-600 text-white border-red-600 font-semibold shadow-xs hover:bg-red-700",
  },
] as const;

export function getStandardDropdownValue(emp: any): string {
  const isManuallyAssigned =
    emp.attendance?.verificationStatus === "ADMIN_OVERRIDE" ||
    emp.attendance?.verificationStatus === "ADMIN_MANUAL" ||
    emp.attendance?.verificationStatus === "ADMIN_RECORDED" ||
    emp.attendance?.attendanceSource === "LEAVE_APPROVAL";
  if (!isManuallyAssigned) return "UNMARKED";
  const st = emp.attendance?.status;
  if (!st || st === "UNMARKED" || st === "ON_WORKING") return "UNMARKED";
  if (st === "PRESENT" || st === "FULL_DAY") return "FULL_DAY";
  if (st === "HALF_DAY" || st === "HALF_DAY_FIRST_HALF" || st === "HALF_DAY_SECOND_HALF") return "HALF_DAY";
  if (st === "ABSENT") return "ABSENT";
  if (st === "PAID_LEAVE" || st === "ON_LEAVE") return "PAID_LEAVE";
  if (st === "UNPAID_LEAVE") return "UNPAID_LEAVE";
  return "UNMARKED";
}

export function getStandardStatusLabel(statusVal: string): string {
  switch (statusVal) {
    case "FULL_DAY":
      return "Present";
    case "ABSENT":
      return "Absent";
    case "HALF_DAY":
    case "HALF_DAY_FIRST_HALF":
    case "HALF_DAY_SECOND_HALF":
      return "Half Day";
    case "PAID_LEAVE":
      return "Paid Leave";
    case "UNPAID_LEAVE":
      return "Unpaid Leave";
    default:
      return "Unmarked";
  }
}

const dailyStatusOptions: { value: PrimaryAttendanceStatus; label: string }[] = [
  { value: "FULL_DAY", label: "Present" }, { value: "ABSENT", label: "Absent" },
  { value: "HALF_DAY_FIRST_HALF", label: "First Half" }, { value: "HALF_DAY_SECOND_HALF", label: "Second Half" },
  { value: "PAID_LEAVE", label: "Paid Leave" }, { value: "UNPAID_LEAVE", label: "Unpaid Leave" },
];

function formatDailyDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return hours ? `${hours}h${remainder ? ` ${remainder}m` : ""}` : `${remainder}m`;
}

type LocalEmployeeEntry = {
  status: PrimaryAttendanceStatus | null;
  overtimeMinutes: number;
  overtimeMultiplier: OvertimeMultiplier;
  remarks: string;
  isDirty: boolean;
};

const STATUS_OPTIONS: {
  value: PrimaryAttendanceStatus;
  label: string;
  shortLabel: string;
  activeClass: string;
}[] = [
    {
      value: "ON_WORKING",
      label: "Currently Working",
      shortLabel: "Working",
      activeClass: "bg-amber-600 text-white shadow-xs",
    },
    {
      value: "FULL_DAY",
      label: "Full Day Present",
      shortLabel: "Full Day",
      activeClass: "bg-emerald-600 text-white shadow-xs",
    },
    {
      value: "HALF_DAY",
      label: "Half Day Present",
      shortLabel: "Half Day",
      activeClass: "bg-sky-600 text-white shadow-xs",
    },
    {
      value: "ABSENT",
      label: "Absent",
      shortLabel: "Absent",
      activeClass: "bg-stone-700 text-white shadow-xs",
    },
    {
      value: "PAID_LEAVE",
      label: "Paid Leave",
      shortLabel: "Paid Leave",
      activeClass: "bg-amber-600 text-white shadow-xs",
    },
    {
      value: "UNPAID_LEAVE",
      label: "Unpaid Leave",
      shortLabel: "Unpaid Leave",
      activeClass: "bg-red-600 text-white shadow-xs",
    },
  ];

const MONTHS = [
  { value: 1, label: "January" },
  { value: 2, label: "February" },
  { value: 3, label: "March" },
  { value: 4, label: "April" },
  { value: 5, label: "May" },
  { value: 6, label: "June" },
  { value: 7, label: "July" },
  { value: 8, label: "August" },
  { value: 9, label: "September" },
  { value: 10, label: "October" },
  { value: 11, label: "November" },
  { value: 12, label: "December" },
];

function formatOvertimeDisplay(minutes: number): string {
  if (!minutes || minutes <= 0) return "0h";
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${mins}m`;
}

export function renderAttendanceStatusBadge(status?: string | null) {
  if (!status || status === "NOT_CHECKED_IN" || status === "UNMARKED") {
    return (
      <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-medium text-stone-600 border border-stone-200">
        {status === "UNMARKED" ? "Unmarked" : "Not Checked In"}
      </span>
    );
  }
  switch (status) {
    case "ON_WORKING":
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 border border-emerald-200">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
          Currently Working
        </span>
      );
    case "HOLIDAY":
    case "WEEKLY_OFF":
      return <span className="inline-flex rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-800">
        {status === "HOLIDAY" ? "Holiday" : "Weekly Off"}
      </span>;
    case "FULL_DAY":
      return (
        <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 border border-emerald-200">
          Full Day
        </span>
      );
    case "HALF_DAY":
      return (
        <span className="inline-flex items-center rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold text-sky-800 border border-sky-200">
          Half Day
        </span>
      );
    case "HALF_DAY_FIRST_HALF":
      return (
        <span className="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-800 border border-blue-200">
          First Half
        </span>
      );
    case "HALF_DAY_SECOND_HALF":
      return (
        <span className="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-800 border border-blue-200">
          Second Half
        </span>
      );
    case "INSUFFICIENT_HOURS":
      return (
        <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700 border border-stone-200">
          Absent
        </span>
      );
    case "MISSING_CHECKOUT":
      return (
        <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700 border border-stone-200">
          Missing Out
        </span>
      );
    case "ON_LEAVE":
    case "PAID_LEAVE":
      return (
        <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 border border-amber-200">
          Paid Leave
        </span>
      );
    case "UNPAID_LEAVE":
      return (
        <span className="inline-flex items-center rounded-full bg-red-50 px-2.5 py-0.5 text-[11px] font-semibold text-red-800 border border-red-200">
          Unpaid Leave
        </span>
      );
    case "ABSENT":
      return (
        <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700 border border-stone-200">
          Absent
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-medium text-stone-700 border border-stone-200">
          {status}
        </span>
      );
  }
}

const EmployeeTrackingPanel = lazy(() => import("../components/attendance/EmployeeTrackingViewer")
  .then(({ EmployeeTrackingPanel }) => ({ default: EmployeeTrackingPanel })));

export function EmployeeAttendancePage() {
  const { search } = useLocation();
  if (new URLSearchParams(search).get("mode")?.toUpperCase() === "TRACKING") return <LegacyTrackingLink />;
  return <EmployeeAttendanceWorkspace />;
}


const captureLabels: Record<AttendanceCaptureAction, string> = {
  "check-in": "Check In", "check-out": "Check Out", "overtime-start": "Start OT", "overtime-stop": "Stop OT",
};

function EmployeeAttendanceWorkspace() {
  const { user, plan } = useAuth();
  const { state } = useLocation();
  const navigate = useNavigate();
  const isStandardPlan = Boolean(plan?.valid && plan.name === "STANDARD" && !plan.developmentAttendanceMode);
  const showPunctualitySummary = Boolean(plan?.valid && plan.features.includes("employee_attendance_automation"));
  const businessDaily = Boolean(plan?.valid && plan.name === "BUSINESS" && showPunctualitySummary);
  const canViewLocation = businessDaily && Boolean(plan?.features.includes("employee_tracking") && canViewTeamLocation(user));
  const canViewCompanyLocation = canViewLocation && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER");
  const canUsePayroll = Boolean(businessDaily && plan?.features.includes("payroll_management") && user?.permissions.includes("payroll.view"));
  const canPaySalary = canUsePayroll && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") &&
    Boolean(user.permissions.includes("payroll.payments.record"));
  const isStandardEmployee = isStandardPlan && user?.role === "EMPLOYEE";

  const [employeePopup, setEmployeePopup] = useState<{
    employee: { id: string; name: string; department?: string | null; designation?: string | null };
    tab: BusinessEmployeeTab; date: string; calendarPeriod: string; salaryPeriod: string; canTrack: boolean; paymentVisited: boolean;
  }>();
  const [attendanceEditor, setAttendanceEditor] = useState<{ employeeId: string; date: string; kind: AttendanceLogSection }>();
  const [popupBusy, setPopupBusy] = useState(false);
  const [popupRevision, setPopupRevision] = useState(0);
  const [attendanceStatusFilter, setAttendanceStatusFilter] = useState("");
  const [automatedLog, setAutomatedLog] = useState<{ employeeId: string; date: string; fromPeriod?: boolean }>();
  const [automatedPeriod, setAutomatedPeriod] = useState<{ employeeId: string; name: string; period: string }>();
  const [locationEvidence, setLocationEvidence] = useState<{ date: string; employees: Set<string> }>();
  const [standardDetailsEmp, setStandardDetailsEmp] = useState<any | null>(null);
  const [enlargedPhoto, setEnlargedPhoto] = useState<{
    employeeName: string;
    photos: Array<{ url: string; label: "Check In Photo" | "Check Out Photo" }>;
    index: number; embedded?: boolean;
  } | null>(null);

  const openAttendancePhoto = (kind: "check-in" | "check-out", employee: any, embedded = false) => {
    const attendance = employee?.attendance;
    if (!attendance?.id) return;
    const photos: Array<{ url: string; label: "Check In Photo" | "Check Out Photo" }> = [];
    if (attendance.hasCheckInPhoto) photos.push({ url: `${API_URL}/api/employee-attendance/records/${attendance.id}/check-in/photo`, label: "Check In Photo" });
    if (attendance.hasCheckOutPhoto) photos.push({ url: `${API_URL}/api/employee-attendance/records/${attendance.id}/check-out/photo`, label: "Check Out Photo" });
    const index = Math.max(0, photos.findIndex((photo) => photo.label === (kind === "check-in" ? "Check In Photo" : "Check Out Photo")));
    setEnlargedPhoto({ employeeName: employee.fullName, photos, index, embedded });
  };

  const canManageAttendance = Boolean(user && hasWorkspaceModule(user, "attendance_workspace") && (
    user?.role === "SUPER_ADMIN" ||
    user?.role === "ADMIN" ||
    user?.role === "PROJECT_MANAGER" ||
    user?.role === "CIVIL_ENGINEER" ||
    user?.role === "SITE_ENGINEER" ||
    user?.role === "SITE_SUPERVISOR" || user.modules?.includes("attendance_workspace")));

  const attendanceTabs = [
    ["DAILY", "Daily Attendance"], ["SUMMARY", "Monthly Summary"],
  ] as const;

  const [viewMode, setViewMode] = useState<"DAILY" | "SUMMARY" | "SELF">(() => {
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.search);
      const m = p.get("mode")?.toUpperCase();
      if (m === "SELF" || m === "MY") return "SELF";
      if (m === "SUMMARY" && canManageAttendance && !businessDaily) return "SUMMARY";
      if (m === "DAILY" && canManageAttendance) return "DAILY";
    }
    return canManageAttendance ? "DAILY" : "SELF";
  });

  useEffect(() => {
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.search);
      const m = p.get("mode")?.toUpperCase();
      if (m === "SELF" || m === "MY") setViewMode("SELF");
    }
  }, []);
  const [selectedDate, setSelectedDate] = useState(() => businessDaily ? getKolkataTodayIso() : localIsoDate());
  const showDaily = viewMode === "DAILY" || (businessDaily && canManageAttendance && viewMode !== "SELF");
  const [summaryYear, setSummaryYear] = useState(() => new Date().getFullYear());
  const [summaryMonth, setSummaryMonth] = useState(() => new Date().getMonth() + 1);

  useEffect(() => {
    if (!showDaily || !canViewLocation || canViewCompanyLocation || !selectedDate || selectedDate > getKolkataTodayIso()) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ date: selectedDate });
    void api<LiveEmployeeTrackingResponse>(`/employee-tracking/live?${params}`, {
      signal: controller.signal, cache: "no-store",
    }).then((snapshot) => {
      if (!controller.signal.aborted) setLocationEvidence({
        date: selectedDate,
        employees: new Set(snapshot.items.map((item) => item.employeeId)),
      });
    }).catch(() => {
      if (!controller.signal.aborted) setLocationEvidence(undefined);
    });
    return () => controller.abort();
  }, [canViewCompanyLocation, canViewLocation, selectedDate, showDaily]);

  const [departmentFilter, setDepartmentFilter] = useState<string>("ALL");
  const [shiftFilter, setShiftFilter] = useState<string>("ALL");
  const [searchTerm, setSearchTerm] = useState("");
  const [entries, setEntries] = useState<Record<string, LocalEmployeeEntry>>({});
  const [feedbackMsg, setFeedbackMsg] = useState<{
    type: "success" | "error";
    text: string;
    checkout?: boolean;
  } | null>(null);

  // Daily attendance state
  const [dailyData, setDailyData] = useState<{
    date: string;
    year: number;
    month: number;
    departments: { id: string; name: string; code: string }[];
    shifts?: { id: string; name: string; code: string }[];
    employees: any[];
    attendanceMode: EmployeeAttendanceMode;
  } | null>(null);
  const isManualMode = dailyData?.attendanceMode === "MANUAL";
  const [loadingDaily, setLoadingDaily] = useState(false);
  const [dailyError, setDailyError] = useState<string | null>(null);

  // Monthly summary state
  const [summaryData, setSummaryData] = useState<{
    year: number;
    month: number;
    calendarDays: number;
    defaultWeeklyOffDays: number;
    defaultScheduledWorkingDays: number;
    items: any[];
    summary: {
      totalEmployees: number;
      completeCount: number;
      incompleteCount: number;
      isPeriodComplete: boolean;
    };
  } | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  // Save & Correction state
  const [isSavingAll, setIsSavingAll] = useState(false);
  const [savingEmployeeId, setSavingEmployeeId] = useState<string | null>(null);
  const [dailyAdjustment, setDailyAdjustment] = useState<{ emp: any; entry: DailyAttendanceAdjustment; canEdit: boolean } | null>(null);
  const [manualAction, setManualAction] = useState<(ManualAttendanceAction & { embedded?: boolean }) | null>(null);
  const [overtimeReview, setOvertimeReview] = useState<{
    attendanceId: string;
    fullName: string;
    overtime: EmployeeOvertimeResult;
  } | null>(null);
  const [geofenceReview, setGeofenceReview] = useState<{
    attendanceId: string; fullName: string; stage: EmployeeGeofencePunch; result: EmployeeGeofenceResult; embedded?: boolean;
  } | null>(null);
  const [workedTimeItem, setWorkedTimeItem] = useState<{ attendanceId: string; fullName: string; data: WorkingHoursCorrectionData; embedded?: boolean } | null>(null);
  const [workedTimeReason, setWorkedTimeReason] = useState("");
  const [workedTimeError, setWorkedTimeError] = useState("");
  const [savingWorkedTime, setSavingWorkedTime] = useState(false);
  // History modal state
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Self GPS Attendance state
  const [selfData, setSelfData] = useState<{
    hasEmployeeProfile: boolean;
    today: string;
    employee: {
      id: string;
      employeeCode: string;
      fullName: string;
      email: string;
      designation: string;
      departmentId: string | null;
      department: string;
      role: string;
    } | null;
    locationConfig: {
      locationType: "PROJECT" | "OFFICE";
      isConfigured: boolean;
      allowedRadiusMeters: number;
      maxAccuracyMeters: number;
      locations: {
        locationType: "PROJECT" | "OFFICE";
        projectId: string | null;
        projectCode: string | null;
        name: string;
        address: string;
        isConfigured: boolean;
      }[];
    } | null;
    todayAttendance: any | null;
    geofenceCheckInEnabled?: boolean;
    captureRequirements?: EmployeeAttendanceCaptureRequirements;
    activeAttendanceId: string | null;
    activeOvertimeId?: string | null;
    canStartOvertime?: boolean;
    overtimeCaptureRequirements?: EmployeeAttendanceCaptureRequirements;
    history: any[];
  } | null>(null);
  const [loadingSelf, setLoadingSelf] = useState(false);
  const [selfError, setSelfError] = useState<string | null>(null);
  const [selfRemarks, setSelfRemarks] = useState("");
  const [gpsCheckResult, setGpsCheckResult] = useState<{
    verified: boolean;
    statusLabel: string;
    distanceMeters: number;
    allowedRadiusMeters: number;
    accuracyMeters: number;
    authorizedLocationType: "PROJECT" | "OFFICE";
    authorizedProjectId: string | null;
    authorizedLocationName: string;
    authorizedLocationAddress: string;
    message: string;
  } | null>(null);
  const [isCheckingGps, setIsCheckingGps] = useState(false);
  const [isMarkingSelfGps, setIsMarkingSelfGps] = useState(false);
  const [isCheckingIn, setIsCheckingIn] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const requestedCapture = businessDaily && viewMode === "SELF" ? state?.myAttendanceCapture : undefined;
  const openedRequestedCapture = useRef(false);
  const captureSubmissionPending = useRef(false);
  const [captureAction, setCaptureAction] = useState<AttendanceCaptureAction | null>(null);
  const checkInLocation = selfData?.captureRequirements?.checkInLocation;
  const checkOutLocation = selfData?.captureRequirements?.checkOutLocation;
  const getCapture = (action: AttendanceCaptureAction) => isStandardEmployee
    ? { selfie: true, location: "REQUIRED" as const }
    : getPunchCaptureRequirements(action, action.startsWith("overtime-") ? selfData?.overtimeCaptureRequirements : selfData?.captureRequirements);
  const selectedCapture = captureAction && getCapture(captureAction);
  const captureAttendanceId = captureAction === "check-out" ? selfData?.activeAttendanceId ?? undefined :
    captureAction === "overtime-stop" ? selfData?.activeOvertimeId ?? undefined : undefined;
  const browserLocationCapture = !("__TAVATTAM_NATIVE_APP__" in window);
  const anywhereGps = selfData?.captureRequirements?.anywhereGps;
  const gpsLocationEnabled = checkInLocation !== "OFF";
  const requiresConfiguredLocation = checkInLocation === undefined || (checkInLocation === "REQUIRED" && !anywhereGps);
  const [captureError, setCaptureError] = useState("");
  const [selectedHistoryRecord, setSelectedHistoryRecord] = useState<any | null>(null);

  useEffect(() => {
    const isWorking = Boolean(selfData?.activeAttendanceId);
    const checkInIso = selfData?.todayAttendance?.checkInTime;
    if (!isWorking || !checkInIso) {
      setElapsedSeconds(0);
      return;
    }
    const update = () => {
      const diff = Math.max(
        0,
        Math.floor((Date.now() - new Date(checkInIso).getTime()) / 1000),
      );
      setElapsedSeconds(diff);
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [
    selfData?.activeAttendanceId,
    selfData?.todayAttendance?.checkInTime,
    selfData?.todayAttendance?.checkOutTime,
  ]);

  const formattedWorkingTimer = useMemo(() => {
    const hrs = Math.floor(elapsedSeconds / 3600);
    const mins = Math.floor((elapsedSeconds % 3600) / 60);
    const secs = elapsedSeconds % 60;
    return `${hrs}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
  }, [elapsedSeconds]);

  const fetchSelfAttendance = useCallback(async () => {
    setLoadingSelf(true);
    setSelfError(null);
    try {
      const res = await api<any>("/employee-attendance/me");
      setSelfData(res);
    } catch (err) {
      setSelfError(
        err instanceof ApiClientError
          ? err.message
          : "Failed to load your attendance profile.",
      );
    } finally {
      setLoadingSelf(false);
    }
  }, []);

  const beginAttendanceCapture = useCallback((action: AttendanceCaptureAction) => {
    setCaptureError("");
    setCaptureAction(action);
  }, []);

  useEffect(() => {
    if ((requestedCapture !== "check-in" && requestedCapture !== "check-out" &&
        requestedCapture !== "overtime-start" && requestedCapture !== "overtime-stop") ||
        openedRequestedCapture.current || !selfData || loadingSelf) return;
    openedRequestedCapture.current = true;
    const eligible = requestedCapture === "overtime-start" ? selfData.canStartOvertime :
      requestedCapture === "overtime-stop" ? selfData.activeOvertimeId :
      Boolean(selfData.activeAttendanceId) === (requestedCapture === "check-out") && !selfData.activeOvertimeId;
    if (selfData.hasEmployeeProfile && eligible) {
      void beginAttendanceCapture(requestedCapture);
    } else {
      navigate("/my-attendance", { replace: true });
    }
  }, [requestedCapture, selfData, loadingSelf, beginAttendanceCapture, navigate]);

  const closeCapture = () => setCaptureAction(null);

  const finishCheckout = async (alreadyClosed: boolean) => {
    setSelfData((current) => current ? { ...current, activeAttendanceId: null } : current);
    setFeedbackMsg({ type: "success", text: alreadyClosed ? "Attendance refreshed. You have already checked out or the check-in has ended." : "Check Out Successful",
      checkout: !alreadyClosed });
    setSelfRemarks("");
    notifyTrackingPunchEnded();
    notifyAttendanceCheckout();
    await fetchSelfAttendance();
  };

  const submitAttendanceCapture = async (capturePhoto?: File, capturePosition?: GeolocationPosition, captureAddress = "") => {
    if (captureSubmissionPending.current || !captureAction || !selectedCapture || (selectedCapture.selfie && !capturePhoto)) return;
    captureSubmissionPending.current = true;
    const isCheckIn = captureAction === "check-in" || captureAction === "overtime-start";
    isCheckIn ? setIsCheckingIn(true) : setIsCheckingOut(true);
    setCaptureError("");
    try {
      const evidence = {
        attendanceId: captureAttendanceId,
        latitude: capturePosition?.coords.latitude,
        longitude: capturePosition?.coords.longitude,
        accuracy: capturePosition?.coords.accuracy,
        address: captureAddress,
      };
      if (captureAction === "overtime-start" || captureAction === "overtime-stop") {
        let body: BodyInit = JSON.stringify(evidence);
        if (capturePhoto) {
          const form = new FormData();
          form.set("photo", capturePhoto);
          for (const [key, value] of Object.entries(evidence)) {
            if (value !== undefined) form.set(key, String(value));
          }
          body = form;
        }
        const result = await api<{ trackingEligible?: boolean; activeOvertimeId?: string }>(
          `/employee-attendance/overtime-sessions/${isCheckIn ? "start" : "stop"}`, { method: "POST", body },
        );
        closeCapture();
        if (isCheckIn) notifyTrackingPunch(result.trackingEligible, result.activeOvertimeId);
        else notifyTrackingPunchEnded();
        notifyAttendanceChanged();
        navigate("/my-attendance", { replace: true });
        return;
      }
      let photoReference: string | undefined;
      if (capturePhoto) {
        const upload = new FormData();
        upload.set("capture", captureAction);
        upload.set("photo", capturePhoto);
        if (captureAttendanceId) upload.set("attendanceId", captureAttendanceId);
        const uploaded = await api<{ reference: string }>("/employee-attendance/attendance-photo", {
          method: "POST",
          body: upload,
        });
        photoReference = uploaded.reference;
      }
      const response = await api<any>(`/employee-attendance/${captureAction}`, {
        method: "POST",
        body: JSON.stringify({ ...evidence, photoReference, remarks: selfRemarks.trim() }),
      });
      closeCapture();
      if (!isCheckIn) {
        await finishCheckout(Boolean(response.alreadyCheckedOut));
      } else {
        setFeedbackMsg({ type: "success", text: response.message || "Checked in successfully." });
        notifyTrackingPunch(response.trackingEligible, response.attendance?.id);
        await fetchSelfAttendance();
        notifyAttendanceChanged();
      }
      if (requestedCapture) navigate("/my-attendance", { replace: true });
    } catch (error) {
      if (!isCheckIn && isClosedCheckout(error)) {
        closeCapture();
        await finishCheckout(true);
        if (requestedCapture) navigate("/my-attendance", { replace: true });
      } else {
        setCaptureError(error instanceof ApiClientError ? error.message : "Attendance could not be recorded. Try again.");
      }
    } finally {
      captureSubmissionPending.current = false;
      isCheckIn ? setIsCheckingIn(false) : setIsCheckingOut(false);
    }
  };

  const handleCheckMyGpsLocation = async () => {
    setIsCheckingGps(true);
    setFeedbackMsg(null);
    setSelfError(null);
    try {
      const allowedRadius = selfData?.locationConfig?.allowedRadiusMeters ?? 50;
      const pos = await requestCurrentBrowserGps();
      if (!selfData?.captureRequirements && pos.coords.accuracy > allowedRadius) {
        throw new Error(
          `GPS accuracy is too low (±${Math.round(pos.coords.accuracy)} meters; required within ±${allowedRadius} meters). Please move to an open area and click Retry Location.`,
        );
      }
      const res = await api<any>("/employee-attendance/self-verify", {
        method: "POST",
        body: JSON.stringify({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          observedAt: pos.timestamp || Date.now(),
        }),
      });
      setGpsCheckResult(res);
      if (!res.verified) {
        setFeedbackMsg({
          type: "error",
          text: `Attendance verification failed. You must be within ${allowedRadius} meters of your company office or assigned project site.`,
        });
      } else {
        setFeedbackMsg({
          type: "success",
          text: res.message,
        });
      }
    } catch (err: any) {
      setFeedbackMsg({
        type: "error",
        text:
          err instanceof ApiClientError
            ? err.message
            : err?.message || "Unable to verify GPS location.",
      });
    } finally {
      setIsCheckingGps(false);
    }
  };

  const handleCheckIn = async () => {
    if (captureSubmissionPending.current || isCheckingIn || isCheckingOut) return;
    if (getCapture("check-in").selfie || (browserLocationCapture && checkInLocation && checkInLocation !== "OFF")) {
      return beginAttendanceCapture("check-in");
    }
    setIsCheckingIn(true);
    setFeedbackMsg(null);
    setSelfError(null);
    try {
      const allowedRadius = selfData?.locationConfig?.allowedRadiusMeters ?? 50;
      const maxAccuracy = selfData?.locationConfig?.maxAccuracyMeters ?? 100;
      const serverGeofence = selfData?.geofenceCheckInEnabled;
      const pos = checkInLocation === "OFF" ? null : await requestCurrentBrowserGps().catch((error) => {
        if (checkInLocation === "REQUIRED" || (!serverGeofence && checkInLocation === undefined)) throw error;
        return null;
      });
      if (!serverGeofence && requiresConfiguredLocation && pos && pos.coords.accuracy > maxAccuracy) {
        throw new Error(
          `GPS accuracy is too low (±${Math.round(pos.coords.accuracy)} meters; required within ±${maxAccuracy} meters). Please move to an open area and click Retry Location.`,
        );
      }
      const res = await api<any>("/employee-attendance/check-in", {
        method: "POST",
        body: JSON.stringify({
          latitude: pos?.coords.latitude,
          longitude: pos?.coords.longitude,
          accuracy: pos?.coords.accuracy,
          remarks: selfRemarks.trim(),
        }),
      });
      setGpsCheckResult(serverGeofence || !pos || res.attendance?.distanceMeters == null ? null : {
        verified: true,
        statusLabel: "Within Authorized Location",
        distanceMeters: res.attendance?.distanceMeters ?? 0,
        allowedRadiusMeters: res.attendance?.allowedRadiusMeters ?? allowedRadius,
        accuracyMeters: Math.round(pos?.coords.accuracy ?? 0),
        authorizedLocationType: res.attendance?.authorizedLocationType ?? "OFFICE",
        authorizedProjectId: res.attendance?.authorizedProjectId ?? null,
        authorizedLocationName: res.attendance?.authorizedLocationName ?? "Workplace Location",
        authorizedLocationAddress: "",
        message: "Within Authorized Location",
      });
      setSelfRemarks("");
      setFeedbackMsg({
        type: "success",
        text: res.message || "Checked in successfully! Status: Currently Working.",
      });
      notifyTrackingPunch(res.trackingEligible, res.attendance?.id);
      await fetchSelfAttendance();
      notifyAttendanceChanged();
      if (canManageAttendance) {
        await fetchDailyAttendance(selectedDate);
      }
    } catch (err: any) {
      const details = err instanceof ApiClientError ? (err.details as any) : null;
      if (details && details.distanceMeters !== undefined) {
        const allowedRadius = selfData?.locationConfig?.allowedRadiusMeters ?? 50;
        setGpsCheckResult({
          verified: false,
          statusLabel: "Outside Authorized Location",
          distanceMeters: Number(details.distanceMeters),
          allowedRadiusMeters: Number(details.allowedRadiusMeters ?? allowedRadius),
          accuracyMeters: 0,
          authorizedLocationType: details.authorizedLocationType ?? "OFFICE",
          authorizedProjectId: details.authorizedProjectId ?? null,
          authorizedLocationName: details.authorizedLocationName ?? "Authorized Location",
          authorizedLocationAddress: "",
          message: err.message,
        });
      }
      setFeedbackMsg({
        type: "error",
        text:
          err instanceof ApiClientError
            ? err.message
            : err?.message || "Failed to check in.",
      });
    } finally {
      setIsCheckingIn(false);
    }
  };

  const handleCheckOut = async () => {
    if (captureSubmissionPending.current || isCheckingIn || isCheckingOut) return;
    if (getCapture("check-out").selfie || (browserLocationCapture && checkOutLocation && checkOutLocation !== "OFF")) {
      return beginAttendanceCapture("check-out");
    }
    if (checkOutLocation !== "OFF" &&
      !confirm(
        "Are you sure you want to Check Out for today? Your attendance status will be calculated based on your worked duration.",
      )
    ) {
      return;
    }
    setIsCheckingOut(true);
    setFeedbackMsg(null);
    setSelfError(null);
    try {
      let lat: number | undefined;
      let lng: number | undefined;
      let acc: number | undefined;
      try {
        const pos = checkOutLocation === "OFF" ? undefined : await requestCurrentBrowserGps();
        lat = pos?.coords.latitude;
        lng = pos?.coords.longitude;
        acc = pos?.coords.accuracy;
      } catch (error) {
        if (checkOutLocation === "REQUIRED") throw error;
      }
      const res = await api<any>("/employee-attendance/check-out", {
        method: "POST",
        body: JSON.stringify({
          attendanceId: selfData?.activeAttendanceId ?? undefined,
          latitude: lat,
          longitude: lng,
          accuracy: acc,
          remarks: selfRemarks.trim(),
        }),
      });
      await finishCheckout(Boolean(res.alreadyCheckedOut));
    } catch (error) {
      if (isClosedCheckout(error)) await finishCheckout(true);
      else setFeedbackMsg({
        type: "error",
        text: error instanceof ApiClientError ? error.message : "Failed to check out.",
      });
    } finally {
      setIsCheckingOut(false);
    }
  };

  const handleMarkMyGpsAttendance = handleCheckIn;

  const dailyRequest = useRef(0);
  const fetchDailyAttendance = useCallback(async (dateStr: string, background = false) => {
    const request = ++dailyRequest.current;
    if (!background) setLoadingDaily(true);
    setDailyError(null);
    try {
      const data = await api<{
        date: string;
        year: number;
        month: number;
        departments: { id: string; name: string; code: string }[];
        employees: any[];
        attendanceMode: EmployeeAttendanceMode;
    }> (`/employee-attendance?date=${encodeURIComponent(dateStr)}`);
    if (request !== dailyRequest.current) return;
    setDailyData(data);
    setStandardDetailsEmp((prev: any) => {
      if (!prev) return null;
      const fresh = data.employees?.find((e: any) => e.id === prev.id);
      return fresh || prev;
    });

    const initial: Record<string, LocalEmployeeEntry> = {};
    for (const emp of data.employees ?? []) {
      if (emp.attendance) {
        const mult = (emp.attendance.overtimeMultiplier ||
          (emp.attendance.overtimeMinutes >= 360
            ? "FULL_DAY"
            : emp.attendance.overtimeMinutes >= 120
            ? "HALF_DAY"
            : "NONE")) as OvertimeMultiplier;
        initial[emp.id] = {
          status: emp.attendance.status as PrimaryAttendanceStatus,
          overtimeMinutes: Number(emp.attendance.overtimeMinutes ?? 0),
          overtimeMultiplier: mult,
          remarks: emp.attendance.remarks ?? "",
          isDirty: false,
        };
      } else {
        // Do NOT assume missing attendance automatically means absent or present
        initial[emp.id] = {
          status: null,
          overtimeMinutes: 0,
          overtimeMultiplier: "NONE",
          remarks: "",
          isDirty: false,
        };
      }
    }
    if (!background) setEntries(initial);
  } catch (err) {
    if (request !== dailyRequest.current || background) return;
    setDailyError(
      err instanceof ApiClientError
        ? err.message
        : "Failed to load employee attendance records.",
    );
  } finally {
    if (request === dailyRequest.current) setLoadingDaily(false);
  }
}, []);

const fetchMonthlySummary = useCallback(async (year: number, month: number) => {
  setLoadingSummary(true);
  setSummaryError(null);
  try {
    const data = await api<{
      year: number;
      month: number;
      calendarDays: number;
      defaultWeeklyOffDays: number;
      defaultScheduledWorkingDays: number;
      items: any[];
      summary: {
        totalEmployees: number;
        completeCount: number;
        incompleteCount: number;
        isPeriodComplete: boolean;
      };
  }> (`/employee-attendance/summary?year=${year}&month=${month}`);
  setSummaryData(data);
} catch (err) {
  setSummaryError(
    err instanceof ApiClientError
      ? err.message
      : "Failed to load monthly attendance summary.",
  );
} finally {
  setLoadingSummary(false);
}
  }, []);

const fetchAuditHistory = useCallback(async (dateStr: string) => {
  setLoadingHistory(true);
  setHistoryError(null);
  try {
    const res = await api<{ items: any[] }>(
      `/employee-attendance/history?date=${encodeURIComponent(dateStr)}`,
    );
    setHistoryItems(res.items ?? []);
  } catch (err) {
    setHistoryError(
      err instanceof ApiClientError
        ? err.message
        : "Failed to load attendance audit history.",
    );
  } finally {
    setLoadingHistory(false);
  }
}, []);

useEffect(() => {
  if (canManageAttendance) {
    void fetchDailyAttendance(selectedDate);
  }
}, [selectedDate, canManageAttendance, fetchDailyAttendance]);

useEffect(() => {
  if (viewMode === "SUMMARY" && canManageAttendance) {
    void fetchMonthlySummary(summaryYear, summaryMonth);
  }
}, [viewMode, summaryYear, summaryMonth, canManageAttendance, fetchMonthlySummary]);

useEffect(() => {
  if (viewMode === "SELF" || !canManageAttendance) {
    void fetchSelfAttendance();
  }
}, [viewMode, canManageAttendance, fetchSelfAttendance]);

useEffect(() => {
  if (!canManageAttendance || viewMode === "SELF") return;
  const refresh = () => {
    if (document.visibilityState !== "visible") return;
    if (showDaily) void fetchDailyAttendance(selectedDate, true);
    if (viewMode === "SUMMARY") void fetchMonthlySummary(summaryYear, summaryMonth);
  };
  const stopWatching = watchAttendanceCheckout(refresh);
  document.addEventListener("visibilitychange", refresh);
  const timer = businessDaily && showDaily ? window.setInterval(refresh, 15_000) : undefined;
  return () => {
    stopWatching();
    document.removeEventListener("visibilitychange", refresh);
    window.clearInterval(timer);
  };
}, [businessDaily, canManageAttendance, fetchDailyAttendance, fetchMonthlySummary, selectedDate, summaryMonth, summaryYear, showDaily, viewMode]);

useEffect(() => {
  if (historyModalOpen && canManageAttendance) {
    void fetchAuditHistory(selectedDate);
  }
}, [historyModalOpen, selectedDate, canManageAttendance, fetchAuditHistory]);

const handleEntryChange = (
  employeeId: string,
  field: keyof LocalEmployeeEntry,
  value: any,
) => {
  setEntries((prev) => {
    const current = prev[employeeId] || {
      status: null,
      overtimeMinutes: 0,
      overtimeMultiplier: "NONE",
      remarks: "",
      isDirty: false,
    };
    const updated = { ...current, [field]: value, isDirty: true };
    if (
      field === "status" &&
      (value === "ABSENT" || value === "PAID_LEAVE" || value === "UNPAID_LEAVE")
    ) {
      updated.overtimeMinutes = 0;
      updated.overtimeMultiplier = "NONE";
    }
    if (field === "overtimeMultiplier") {
      updated.overtimeMinutes =
        value === "FULL_DAY" ? 480 : value === "HALF_DAY" ? 240 : 0;
    }
    return {
      ...prev,
      [employeeId]: updated,
    };
  });
};

const handleSaveSingle = async (employeeId: string) => {
  const entry = entries[employeeId];
  if (!entry || !entry.status) {
    setFeedbackMsg({
      type: "error",
      text: "Please select an attendance status before saving.",
    });
    return;
  }

  setSavingEmployeeId(employeeId);
  setFeedbackMsg(null);
  try {
      await api("/employee-attendance", {
        method: "POST",
        body: JSON.stringify({
          date: selectedDate,
          entries: [
            {
              employeeId,
              status: entry.status,
              overtimeMultiplier: entry.overtimeMultiplier || "NONE",
              overtimeMinutes: Number(entry.overtimeMinutes || 0),
              remarks: entry.remarks || "",
            },
          ],
        }),
      });
      setFeedbackMsg({
        type: "success",
        text: "Employee attendance saved and synced with Payroll Management.",
      });
      await fetchDailyAttendance(selectedDate);
      if(viewMode === "SUMMARY") {
      await fetchMonthlySummary(summaryYear, summaryMonth);
    }
  } catch (err) {
    setFeedbackMsg({
      type: "error",
      text:
        err instanceof ApiClientError
          ? err.message
          : "Failed to save employee attendance.",
    });
  } finally {
    setSavingEmployeeId(null);
  }
};

const handleSaveAll = async () => {
  const list = dailyData?.employees ?? [];
  const payloadEntries = list
    .filter((emp) => !emp.isPayrollLocked && entries[emp.id]?.status)
    .map((emp) => ({
      employeeId: emp.id,
      status: entries[emp.id]!.status!,
      overtimeMultiplier: entries[emp.id]?.overtimeMultiplier || "NONE",
      overtimeMinutes: Number(entries[emp.id]?.overtimeMinutes || 0),
      remarks: entries[emp.id]?.remarks || "",
    }));

  if (payloadEntries.length === 0) {
    setFeedbackMsg({
      type: "error",
      text: "Mark attendance for at least one employee before clicking Save All.",
    });
    return;
  }

  setIsSavingAll(true);
  setFeedbackMsg(null);
  try {
      await api("/employee-attendance", {
        method: "POST",
        body: JSON.stringify({
          date: selectedDate,
          entries: payloadEntries,
        }),
      });
      setFeedbackMsg({
        type: "success",
        text: `Saved attendance for ${payloadEntries.length
    } employee(s) and updated monthly payroll summaries.`,
      });
      await fetchDailyAttendance(selectedDate);
      if (viewMode === "SUMMARY") {
        await fetchMonthlySummary(summaryYear, summaryMonth);
      }
    } catch (err) {
      setFeedbackMsg({
        type: "error",
        text:
          err instanceof ApiClientError
            ? err.message
            : "Failed to save employee attendance.",
      });
    } finally {
      setIsSavingAll(false);
    }
  };

  const openWorkedTimeCorrection = (emp: any, embedded = false) => {
    setWorkedTimeReason("");
    setWorkedTimeError("");
    setWorkedTimeItem({ attendanceId: emp.attendance.id, fullName: emp.fullName, data: emp.attendance.workingHoursCorrection, embedded });
  };

  const handleSaveWorkedExcluded = async (worked: WorkingTimeRange[]) => {
    if (!workedTimeItem || savingWorkedTime || workedTimeReason.trim().length < 3) return;
    setSavingWorkedTime(true);
    setWorkedTimeError("");
    try {
      await api(`/employee-attendance/${workedTimeItem.attendanceId}/worked-excluded-time`, {
        method: "PATCH",
        body: JSON.stringify({ worked, reason: workedTimeReason.trim() }),
      });
      setWorkedTimeItem(null);
      setFeedbackMsg({ type: "success", text: "Worked time corrected." });
      setPopupRevision((value) => value + 1);
      await fetchDailyAttendance(selectedDate);
      if (historyModalOpen) await fetchAuditHistory(selectedDate);
    } catch (error) {
      setWorkedTimeError(error instanceof Error ? error.message : "Could not save worked time.");
    } finally {
      setSavingWorkedTime(false);
    }
  };

  const handleSelectEmployeeAttendance = async (
    emp: any,
    targetStatus: PrimaryAttendanceStatus,
    embedded = false,
  ) => {
    if (emp.isPayrollLocked || savingEmployeeId === emp.id) return;

    if (emp.canRequestManualLeave && (targetStatus === "PAID_LEAVE" || targetStatus === "UNPAID_LEAVE")) {
      setManualAction({ kind: "leave", employeeId: emp.id, fullName: emp.fullName, date: selectedDate,
        isPaid: targetStatus === "PAID_LEAVE", embedded });
      return;
    }

    setSavingEmployeeId(emp.id);
    setFeedbackMsg(null);
    try {
      await api(`/employee-attendance/daily/${encodeURIComponent(emp.id)}/${selectedDate}`, {
        method: "PATCH",
        body: JSON.stringify({ kind: "status", status: targetStatus, note: "Administrator attendance correction" }),
      });
      if (standardDetailsEmp?.id === emp.id) setStandardDetailsEmp(null);
      await fetchDailyAttendance(selectedDate);
      if (viewMode === "SUMMARY") {
        await fetchMonthlySummary(summaryYear, summaryMonth);
      }
    } catch (err) {
      setFeedbackMsg({
        type: "error",
        text: err instanceof ApiClientError ? err.message : "Failed to update employee attendance.",
      });
    } finally {
      setSavingEmployeeId(null);
    }
  };

  const departments = dailyData?.departments ?? [];

  const filteredEmployees = useMemo(() => {
    const list = dailyData?.employees ?? [];
    return list.filter((emp) => {
      if (
        departmentFilter !== "ALL" &&
        emp.departmentId !== departmentFilter &&
        emp.department !== departmentFilter
      ) {
        return false;
      }
      if (
        shiftFilter !== "ALL" &&
        emp.shiftId !== shiftFilter &&
        emp.attendance?.shiftId !== shiftFilter
      ) {
        return false;
      }
      if (businessDaily && attendanceStatusFilter) {
        const status = emp.dailyStatus || emp.calculatedStatus || emp.attendance?.status || "UNMARKED";
        const group = status === "PRESENT" ? "FULL_DAY" : status.startsWith("HALF_DAY") ? "HALF_DAY" : status === "ON_LEAVE" ? "PAID_LEAVE" : status;
        if (group !== attendanceStatusFilter) return false;
      }
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const matchesName = emp.fullName?.toLowerCase().includes(q);
        const matchesCode = emp.employeeCode?.toLowerCase().includes(q);
        const matchesDept = emp.department?.toLowerCase().includes(q);
        const matchesDesig = emp.designation?.toLowerCase().includes(q);
        if (!matchesName && !matchesCode && !matchesDept && !matchesDesig) {
          return false;
        }
      }
      return true;
    });
  }, [dailyData?.employees, departmentFilter, shiftFilter, searchTerm, businessDaily, attendanceStatusFilter]);

  const filteredSummaryItems = useMemo(() => {
    const list = summaryData?.items ?? [];
    return list.filter((item) => {
      if (
        departmentFilter !== "ALL" &&
        item.departmentId !== departmentFilter &&
        item.department !== departmentFilter
      ) {
        return false;
      }
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const matchesName = item.fullName?.toLowerCase().includes(q);
        const matchesCode = item.employeeCode?.toLowerCase().includes(q);
        const matchesDept = item.department?.toLowerCase().includes(q);
        const matchesDesig = item.designation?.toLowerCase().includes(q);
        if (!matchesName && !matchesCode && !matchesDept && !matchesDesig) {
          return false;
        }
      }
      return true;
    });
  }, [summaryData?.items, departmentFilter, searchTerm]);

  const handleMarkUnmarkedAsPresent = () => {
    setEntries((prev) => {
      const next = { ...prev };
      for (const emp of filteredEmployees) {
        if (emp.isPayrollLocked) continue;
        const curr = next[emp.id];
        if (!curr || !curr.status) {
          next[emp.id] = {
            status: "FULL_DAY",
            overtimeMinutes: curr?.overtimeMinutes ?? 0,
            overtimeMultiplier: curr?.overtimeMultiplier ?? "NONE",
            remarks: curr?.remarks ?? "",
            isDirty: true,
          };
        }
      }
      return next;
    });
  };

  const shiftDate = (days: number) => {
    const d = new Date(`${ selectedDate }T00:00:00`);
    d.setDate(d.getDate() + days);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    setSelectedDate(`${yyyy}-${mm}-${dd}`);
  };

  const liveStats = useMemo(() => {
    const list = dailyData?.employees ?? [];
    let marked = 0;
    let unmarked = 0;
    let fullDay = 0;
    let halfDay = 0;
    let absent = 0;
    let paidLeave = 0;
    let unpaidLeave = 0;
    let onWorking = 0;
    let missingCheckout = 0;
    let notCheckedIn = 0;
    let totalOvertimeMinutes = 0;

    for (const emp of list) {
      const st = emp.calculatedStatus || emp.attendance?.status || "NOT_CHECKED_IN";
      if (emp.attendance && emp.attendance.status !== "UNMARKED") {
        marked += 1;
        totalOvertimeMinutes += Number(emp.attendance.overtimeMinutes || 0) + (emp.attendance.overtime?.approvedMinutes ?? 0);
      } else {
        unmarked += 1;
      }
      if (st === "FULL_DAY") fullDay += 1;
      else if (st === "HALF_DAY") halfDay += 1;
      else if (st === "ABSENT" || st === "INSUFFICIENT_HOURS") absent += 1;
      else if (st === "PAID_LEAVE" || st === "ON_LEAVE") paidLeave += 1;
      else if (st === "UNPAID_LEAVE") unpaidLeave += 1;
      else if (st === "ON_WORKING") onWorking += 1;
      else if (st === "MISSING_CHECKOUT") {
        missingCheckout += 1;
        absent += 1;
      } else if (st === "NOT_CHECKED_IN") {
        notCheckedIn += 1;
      }
    }

    return {
      total: list.length,
      marked,
      unmarked,
      fullDay,
      halfDay,
      absent,
      paidLeave,
      unpaidLeave,
      onWorking,
      missingCheckout,
      notCheckedIn,
      totalOvertimeMinutes,
    };
  }, [dailyData?.employees]);

  const standardStats = useMemo(() => {
    const list = dailyData?.employees ?? [];
    let present = 0;
    let halfDay = 0;
    let absent = 0;
    let paidLeave = 0;
    let unpaidLeave = 0;
    let unmarked = 0;

    for (const emp of list) {
      const st = getStandardDropdownValue(emp);

      if (st === "FULL_DAY") {
        present += 1;
      } else if (st === "HALF_DAY") {
        halfDay += 1;
      } else if (st === "ABSENT") {
        absent += 1;
      } else if (st === "PAID_LEAVE") {
        paidLeave += 1;
      } else if (st === "UNPAID_LEAVE") {
        unpaidLeave += 1;
      } else {
        unmarked += 1;
      }
    }

    return {
      total: list.length,
      present,
      halfDay,
      absent,
      paidLeave,
      unpaidLeave,
      unmarked,
    };
  }, [dailyData?.employees]);

  const openStandardDetails = (emp: any) => {
    setStandardDetailsEmp(emp);
  };

  const businessWorkspace = businessDaily && canManageAttendance && showDaily;
  const businessToday = getKolkataTodayIso();

  function legacyAttendanceDetails(employee: any, embedded = false) {
    return (
    <div className="space-y-3 text-xs">
      {/* Header info */}
      <div className="rounded-lg bg-stone-50 p-2.5 sm:p-3 border border-stone-200 flex flex-wrap items-center justify-between gap-2">
        {!embedded && <div>
          <span className="font-bold text-stone-900 text-sm block">
            {employee.fullName}
          </span>
          <span className="text-stone-500 text-xs">
            {employee.department || "General"}
          </span>
        </div>}
        <div className="text-right">
          <span className="text-[11px] font-semibold text-stone-400 uppercase tracking-wider block">
            Attendance Date
          </span>
          <span className="font-semibold text-stone-800 text-xs">
            {formatDate(selectedDate)}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* Check In Section */}
        <div className="rounded-lg border border-stone-200 bg-stone-50/50 p-2.5 sm:p-3 space-y-2">
          <div className="flex items-center gap-1.5 font-semibold text-xs text-emerald-700">
            <LogIn className="h-4 w-4" />
            <span>Check In Evidence</span>
          </div>

          {employee.attendance?.hasCheckInPhoto && employee.attendance?.id ? (
            <div className="relative group">
              <img
                src={`${API_URL}/api/employee-attendance/records/${employee.attendance.id}/check-in/photo`}
                alt="Check In Photo"
                onClick={() => openAttendancePhoto("check-in", employee, embedded)}
                className="h-36 sm:h-40 w-full rounded-md object-cover bg-stone-900 cursor-pointer border border-stone-200 group-hover:opacity-90 transition-opacity"
              />
              <span className="absolute bottom-1.5 right-1.5 bg-black/70 text-white text-[10px] px-1.5 py-0.5 rounded pointer-events-none">
                Click to enlarge
              </span>
            </div>
          ) : (
            <div className="h-36 sm:h-40 w-full rounded-md bg-stone-100 border border-stone-200 flex flex-col items-center justify-center text-stone-400 text-xs">
              <Camera className="h-6 w-6 mb-1 text-stone-300" />
              <span>No photo captured</span>
            </div>
          )}

          <div className="space-y-1 text-xs">
            <div>
              <span className="text-stone-500 font-medium">Recorded Time: </span>
              <span className="font-semibold text-stone-800">
                {employee.attendance?.checkInTime
                  ? formatDateTime(employee.attendance.checkInTime)
                  : "Not checked in"}
              </span>
            </div>
            <div>
              <span className="text-stone-500 font-medium">Location Address: </span>
              <span className="text-stone-700">
                {employee.attendance?.checkInAddress || "—"}
              </span>
            </div>
            {employee.attendance?.checkInLatitude != null &&
              employee.attendance?.checkInLongitude != null && (
                <div className="pt-0.5">
                  <a
                    href={`https://www.google.com/maps?q=${employee.attendance.checkInLatitude},${employee.attendance.checkInLongitude}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-800 hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>View on Google Maps</span>
                  </a>
                </div>
              )}
          </div>
        </div>

        {/* Check Out Section */}
        <div className="rounded-lg border border-stone-200 bg-stone-50/50 p-2.5 sm:p-3 space-y-2">
          <div className="flex items-center gap-1.5 font-semibold text-xs text-blue-700">
            <LogOut className="h-4 w-4" />
            <span>Check Out Evidence</span>
          </div>

          {employee.attendance?.hasCheckOutPhoto && employee.attendance?.id ? (
            <div className="relative group">
              <img
                src={`${API_URL}/api/employee-attendance/records/${employee.attendance.id}/check-out/photo`}
                alt="Check Out Photo"
                onClick={() => openAttendancePhoto("check-out", employee, embedded)}
                className="h-36 sm:h-40 w-full rounded-md object-cover bg-stone-900 cursor-pointer border border-stone-200 group-hover:opacity-90 transition-opacity"
              />
              <span className="absolute bottom-1.5 right-1.5 bg-black/70 text-white text-[10px] px-1.5 py-0.5 rounded pointer-events-none">
                Click to enlarge
              </span>
            </div>
          ) : (
            <div className="h-36 sm:h-40 w-full rounded-md bg-stone-100 border border-stone-200 flex flex-col items-center justify-center text-stone-400 text-xs">
              <Camera className="h-6 w-6 mb-1 text-stone-300" />
              <span>No photo captured</span>
            </div>
          )}

          <div className="space-y-1 text-xs">
            <div>
              <span className="text-stone-500 font-medium">Recorded Time: </span>
              <span className="font-semibold text-stone-800">
                {employee.attendance?.checkOutTime
                  ? formatDateTime(employee.attendance.checkOutTime)
                  : "Not checked out"}
              </span>
            </div>
            <div>
              <span className="text-stone-500 font-medium">Location Address: </span>
              <span className="text-stone-700">
                {employee.attendance?.checkOutAddress || "—"}
              </span>
            </div>
            {employee.attendance?.checkOutLatitude != null &&
              employee.attendance?.checkOutLongitude != null && (
                <div className="pt-0.5">
                  <a
                    href={`https://www.google.com/maps?q=${employee.attendance.checkOutLatitude},${employee.attendance.checkOutLongitude}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-800 hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>View on Google Maps</span>
                  </a>
                </div>
              )}
          </div>
        </div>
      </div>

      {/* Attendance Status Selection */}
      <div className="pt-2.5 border-t border-stone-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <span className="text-xs font-semibold text-stone-700 whitespace-nowrap">
          Assign Attendance:
        </span>
        <div className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap">
          {FAST_EDIT_STATUSES.map((item) => {
            const currentStatus = getStandardDropdownValue(employee);
            const isSelected = currentStatus === item.status;
            const isSaving = savingEmployeeId === employee.id;
            const isLocked = Boolean(employee.isPayrollLocked);

            return (
              <button
                key={item.status}
                type="button"
                disabled={isLocked || isSaving}
                onClick={() => {
                  const nextStatus = isSelected ? "UNMARKED" : item.status;
                  void handleSelectEmployeeAttendance(employee, nextStatus, embedded);
                }}
                className={cn(
                  "h-8 px-3 text-xs rounded border transition-colors cursor-pointer select-none whitespace-nowrap inline-flex items-center justify-center flex-1 sm:flex-initial",
                  isSelected
                    ? item.activeClass
                    : "bg-white text-stone-700 border-stone-200 hover:bg-stone-50 hover:text-stone-900 hover:border-stone-300 font-medium",
                  (isLocked || isSaving) && "opacity-60 cursor-not-allowed",
                )}
                title={isSelected ? `Currently ${item.label} (click to unmark)` : `Mark ${item.label}`}
              >
                {item.label}
              </button>
            );
          })}
          {savingEmployeeId === employee.id && (
            <Loader2 size={15} className="animate-spin text-stone-400 shrink-0 ml-1" />
          )}
        </div>
      </div>
    </div>
    );
  }

  const attendancePhotoContent = enlargedPhoto && (
    <div className="space-y-3">
      <div className="relative flex min-h-48 items-center justify-center overflow-hidden rounded-lg bg-black sm:min-h-64">
        <img
          src={enlargedPhoto.photos[enlargedPhoto.index]?.url}
          alt={`${enlargedPhoto.photos[enlargedPhoto.index]?.label ?? "Attendance Photo"} — ${enlargedPhoto.employeeName}`}
          className="max-h-[60dvh] max-w-full object-contain"
        />
        {enlargedPhoto.photos.length > 1 && (
          <>
            <button type="button" aria-label="Previous attendance photo" disabled={enlargedPhoto.index === 0} onClick={() => setEnlargedPhoto((current) => current ? { ...current, index: Math.max(0, current.index - 1) } : null)} className="absolute left-2 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-black/65 text-white shadow-lg transition hover:bg-black/80 disabled:cursor-not-allowed disabled:opacity-30 sm:left-3 sm:h-11 sm:w-11"><ChevronLeft className="h-5 w-5 sm:h-6 sm:w-6" /></button>
            <button type="button" aria-label="Next attendance photo" disabled={enlargedPhoto.index === enlargedPhoto.photos.length - 1} onClick={() => setEnlargedPhoto((current) => current ? { ...current, index: Math.min(current.photos.length - 1, current.index + 1) } : null)} className="absolute right-2 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-black/65 text-white shadow-lg transition hover:bg-black/80 disabled:cursor-not-allowed disabled:opacity-30 sm:right-3 sm:h-11 sm:w-11"><ChevronRight className="h-5 w-5 sm:h-6 sm:w-6" /></button>
          </>
        )}
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-stone-500">{enlargedPhoto.index + 1}/{enlargedPhoto.photos.length}</span>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setEnlargedPhoto(null)}
          className="h-8 px-3 text-xs"
        >
          Close
        </Button>
      </div>
    </div>
  );

  const geofenceReviewContent = geofenceReview && (
    <EmployeeGeofenceReviewDialog {...geofenceReview}
      onBusy={geofenceReview.embedded ? setPopupBusy : undefined}
      onClose={() => setGeofenceReview(null)}
      onReviewed={() => { setGeofenceReview(null); void fetchDailyAttendance(selectedDate); }} />
  );
  const manualLeaveContent = manualAction && (
    <ManualAttendanceEntryDialog entry={manualAction} embedded={manualAction.embedded}
      onBusy={manualAction.embedded ? setPopupBusy : undefined} onClose={() => setManualAction(null)} onSaved={() => {
        setFeedbackMsg({ type: "success", text: "Leave sent for approval." });
        setManualAction(null);
        void fetchDailyAttendance(selectedDate);
      }} />
  );
  const workedTimeContent = workedTimeItem && (
    <div className="space-y-3">
      {workedTimeItem.embedded && <h3 className="font-semibold">Correct Worked Time</h3>}
      <WorkedExcludedTimeCorrection key={workedTimeItem.attendanceId} data={workedTimeItem.data}
        reason={workedTimeReason} onReasonChange={setWorkedTimeReason} saving={savingWorkedTime}
        onSave={(worked) => void handleSaveWorkedExcluded(worked)} />
      {workedTimeError && <p role="alert" className="text-xs text-red-700">{workedTimeError}</p>}
      {workedTimeItem.embedded && <Button type="button" variant="secondary" disabled={savingWorkedTime}
        onClick={() => setWorkedTimeItem(null)}>Back to log</Button>}
    </div>
  );

  function logEvidence(employeeId: string, date: string, embedded = false) {
    if (!businessDaily || date !== dailyData?.date) return;
    const employee = dailyData.employees.find((item) => item.id === employeeId);
    if (!employee) return;
    const attendance = employee.attendance;
    return {
      blocked: employee.latestBlockedPunch,
      onReview: attendance?.canReviewGeofence ? (stage: EmployeeGeofencePunch, result: EmployeeGeofenceResult) => {
        if (!embedded) setAutomatedLog(undefined);
        setGeofenceReview({ attendanceId: attendance.id, fullName: employee.fullName, stage, result, embedded });
      } : undefined,
      onWorkedTime: !employee.isPayrollLocked && !employee.isAttendanceLocked && attendance?.workingHoursCorrection?.excluded.length
        ? () => { if (!embedded) setAutomatedLog(undefined); openWorkedTimeCorrection(employee, embedded); } : undefined,
    };
  }

  function refreshAttendanceLog() {
    setPopupRevision((value) => value + 1);
    void fetchDailyAttendance(selectedDate);
    if (viewMode === "SUMMARY") void fetchMonthlySummary(summaryYear, summaryMonth);
    if (historyModalOpen) void fetchAuditHistory(selectedDate);
  }

  const availableEmployeeTabs = businessEmployeeTabs.filter((tab) => {
    if (tab === "Payment") return canPaySalary;
    if (tab === "Salary Statement") return canUsePayroll;
    if (tab === "Live Tracking") return canViewLocation && employeePopup?.canTrack && employeePopup.date <= businessToday;
    return true;
  });
  const popupTab = employeePopup && (availableEmployeeTabs.includes(employeePopup.tab) ? employeePopup.tab : "Attendance Log");
  const legacyPopupEmployee = employeePopup?.date === dailyData?.date && dailyData
    ? dailyData.employees.find((employee) => employee.id === employeePopup?.employee.id &&
      (employee.attendanceMode ?? dailyData.attendanceMode) === "MANUAL")
    : undefined;

  function closeEmployeePopup() {
    setEmployeePopup(undefined);
    if (geofenceReview?.embedded) setGeofenceReview(null);
    if (workedTimeItem?.embedded) setWorkedTimeItem(null);
    if (manualAction?.embedded) setManualAction(null);
    if (enlargedPhoto?.embedded) setEnlargedPhoto(null);
  }

  function changeSalaryPeriod(salaryPeriod: string) {
    setEmployeePopup((current) => current && { ...current, salaryPeriod });
  }

  function changePopupDate(date: string, tab?: BusinessEmployeeTab) {
    setEmployeePopup((current) => {
      if (!current) return current;
      const period = date.slice(0, 7);
      const newMonth = period !== current.date.slice(0, 7);
      return { ...current, date, tab: tab ?? current.tab,
        calendarPeriod: newMonth ? period : current.calendarPeriod,
        salaryPeriod: newMonth ? period : current.salaryPeriod };
    });
  }

  return (
    <div className={businessWorkspace ? "space-y-4" : "space-y-5"}>
      <div className={businessWorkspace ? "flex flex-wrap items-end justify-between gap-3" :
        "flex flex-col gap-3 border-b border-[#E5EAF2] pb-4 sm:flex-row sm:items-center sm:justify-between"}>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className={businessWorkspace ? "text-lg font-semibold text-stone-900" :
            "text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl"}>Employee Attendance</h1>
        </div>
        {businessWorkspace && <TaskDateRangeControls idPrefix="business-attendance" fromDate={selectedDate} toDate={selectedDate}
          maxDate={businessToday} minDate="2000-01-01" todayDate={businessToday} singleDate
          disabled={Boolean(savingEmployeeId)} onChangeRange={(date) => { if (date) setSelectedDate(date); }} />}
      </div>

      {businessWorkspace && employeePopup && popupTab && (
        <BusinessEmployeeAttendanceDialog employee={employeePopup.employee} availableTabs={availableEmployeeTabs}
          tab={popupTab} onTabChange={(tab) => setEmployeePopup((current) => current && ({
            ...current, tab, paymentVisited: current.paymentVisited || tab === "Payment",
          }))}
          busy={popupBusy || Boolean(workedTimeItem?.embedded && savingWorkedTime) || savingEmployeeId === employeePopup.employee.id}
          onClose={closeEmployeePopup}>
          {popupTab === "Attendance Log" && (
            geofenceReview?.embedded ? geofenceReviewContent
              : workedTimeItem?.embedded ? workedTimeContent
              : manualAction?.embedded ? manualLeaveContent
              : enlargedPhoto?.embedded ? attendancePhotoContent
              : legacyPopupEmployee ? legacyAttendanceDetails(legacyPopupEmployee, true)
              : <AutomatedAttendanceLog embedded employeeId={employeePopup.employee.id} date={employeePopup.date}
                  onDateChange={changePopupDate} dailyEvidence={logEvidence(employeePopup.employee.id, employeePopup.date, true)}
                  onBusy={setPopupBusy} onSaved={refreshAttendanceLog} onClose={closeEmployeePopup} />
          )}
          {popupTab === "Attendance" && (
            <AutomatedAttendancePeriod key={employeePopup.calendarPeriod} embedded employeeId={employeePopup.employee.id}
              name={employeePopup.employee.name} period={employeePopup.calendarPeriod} onClose={closeEmployeePopup}
              onBusy={setPopupBusy} onSaved={refreshAttendanceLog} onLog={(date) => changePopupDate(date, "Attendance Log")}
              onPeriodChange={(calendarPeriod) => setEmployeePopup({ ...employeePopup, calendarPeriod })} />
          )}
          {user && canPaySalary && employeePopup.paymentVisited && (
            <div hidden={popupTab !== "Payment"}>
              <BusinessEmployeeSalaryPanel mode="payment" employee={employeePopup.employee} userId={user.id}
                period={employeePopup.salaryPeriod} attendanceRevision={popupRevision} onPeriodChange={changeSalaryPeriod}
                onBusy={setPopupBusy} onClose={closeEmployeePopup} onViewStatement={salaryPeriod =>
                  setEmployeePopup(current => current && { ...current, salaryPeriod, tab: "Salary Statement" })} />
            </div>
          )}
          {user && popupTab === "Salary Statement" && (
            <BusinessEmployeeSalaryPanel mode="statement" employee={employeePopup.employee} userId={user.id}
              period={employeePopup.salaryPeriod} attendanceRevision={popupRevision} onPeriodChange={changeSalaryPeriod}
              onBusy={setPopupBusy} onClose={closeEmployeePopup} />
          )}
          {popupTab === "Live Tracking" && (
            <RouteModuleBoundary><EmployeeTrackingPanel employeeId={employeePopup.employee.id} employeeName={employeePopup.employee.name}
              date={employeePopup.date} onDateChange={changePopupDate} /></RouteModuleBoundary>
          )}
        </BusinessEmployeeAttendanceDialog>
      )}

      {attendanceEditor && <AutomatedAttendanceLog employeeId={attendanceEditor.employeeId} date={attendanceEditor.date}
        editOnly={attendanceEditor.kind} onClose={() => setAttendanceEditor(undefined)} onSaved={(notice) => {
          refreshAttendanceLog();
          setFeedbackMsg({ type: "success", text: notice ?? "Attendance updated." });
        }} />}

      {/* Feedback Banner */}
      {feedbackMsg && (
        <div
          className={cn(
            "rounded-md border px-4 py-3 text-xs flex items-center justify-between",
            feedbackMsg.type === "error"
              ? "border-red-200 bg-red-50 text-red-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-800",
          )}
        >
          <span role={feedbackMsg.checkout ? "status" : undefined} className="inline-flex items-center gap-2">
            {feedbackMsg.checkout && <CheckCircle2 className="size-5 text-green-600 motion-safe:animate-bounce" aria-hidden="true" />}
            {feedbackMsg.text}
          </span>
          <button
            type="button"
            onClick={() => setFeedbackMsg(null)}
            className="underline ml-4"
          >
            Dismiss
          </button>
        </div>
      )}

      {captureAction && selectedCapture && <div role="dialog" aria-modal="true" aria-label={captureLabels[captureAction]}
        className="fixed inset-0 z-[100] overflow-y-auto bg-black text-white">
        <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-[calc(1.25rem+env(safe-area-inset-top))] sm:px-6">
          <div className="relative flex items-center justify-center border-b border-white/15 pb-4">
            <button type="button" aria-label="Close attendance capture" disabled={captureSubmissionPending.current}
              onClick={() => { if (!captureSubmissionPending.current) { closeCapture(); if (requestedCapture) navigate("/my-attendance", { replace: true }); } }}
              className="absolute left-0 grid size-10 place-items-center rounded-full text-2xl text-white/80 hover:bg-white/10">×</button>
          </div>
          <div className="flex flex-1 items-center justify-center py-5">
            <div className="w-full max-w-2xl">
              {selectedCapture.selfie
                ? <AttendanceSelfieCapture key={captureAction} action={captureAction} label={captureLabels[captureAction]}
                    mode={selectedCapture.location ?? "OPTIONAL"} attendanceId={captureAttendanceId}
                    maxAccuracyMeters={selfData?.locationConfig?.maxAccuracyMeters}
                    busy={isCheckingIn || isCheckingOut} error={captureError}
                    onClose={() => { if (!captureSubmissionPending.current) { closeCapture(); if (requestedCapture) navigate("/my-attendance", { replace: true }); } }}
                    onSubmit={submitAttendanceCapture} />
                : <AttendanceLocationCapture key={captureAction} action={captureAction} mode={selectedCapture.location ?? "OPTIONAL"}
                    attendanceId={captureAttendanceId} maxAccuracyMeters={selfData?.locationConfig?.maxAccuracyMeters}
                    busy={isCheckingIn || isCheckingOut} error={captureError}
                    onSubmit={(position, address) => void submitAttendanceCapture(undefined, position, address)} />}
            </div>
          </div>
        </div>
      </div>}

      <Dialog
        open={Boolean(selectedHistoryRecord)}
        onClose={() => setSelectedHistoryRecord(null)}
        title="Attendance Details"
      >
        {selectedHistoryRecord && (
          <div className="space-y-4 text-sm">
            <div><strong>Status:</strong> {selectedHistoryRecord.status?.replaceAll("_", " ")}</div>
            <div><strong>Check In:</strong> {formatDateTime(selectedHistoryRecord.checkInTime)}</div>
            <div><strong>Location:</strong> {selectedHistoryRecord.checkInAddress || `${selectedHistoryRecord.checkInLatitude ?? "—"}, ${selectedHistoryRecord.checkInLongitude ?? "—"}`}</div>
            {selectedHistoryRecord.hasCheckInPhoto && <img src={`${API_URL}/api/employee-attendance/records/${selectedHistoryRecord.id}/check-in/photo`} alt="Check-in capture" className="max-h-64 w-full rounded-lg bg-black object-contain" />}
            <div><strong>Check Out:</strong> {formatDateTime(selectedHistoryRecord.checkOutTime)}</div>
            <div><strong>Location:</strong> {selectedHistoryRecord.checkOutAddress || `${selectedHistoryRecord.checkOutLatitude ?? "—"}, ${selectedHistoryRecord.checkOutLongitude ?? "—"}`}</div>
            {selectedHistoryRecord.hasCheckOutPhoto && <img src={`${API_URL}/api/employee-attendance/records/${selectedHistoryRecord.id}/check-out/photo`} alt="Check-out capture" className="max-h-64 w-full rounded-lg bg-black object-contain" />}
            <div><strong>Working Duration:</strong> {selectedHistoryRecord.totalWorkingMinutes ? `${Math.floor(selectedHistoryRecord.totalWorkingMinutes / 60)}h ${selectedHistoryRecord.totalWorkingMinutes % 60}m` : "—"}</div>
                <EmployeeOvertimeDetails overtime={selectedHistoryRecord.overtime} />
                <EmployeeGeofenceDetails results={selectedHistoryRecord.geofence} />
                <EmployeeCalendarDetails details={selectedHistoryRecord} />
          </div>
        )}
      </Dialog>

      {geofenceReview && !geofenceReview.embedded && geofenceReviewContent}
      {overtimeReview && (
        <EmployeeOvertimeReviewDialog
          {...overtimeReview}
          onClose={() => setOvertimeReview(null)}
          onReviewed={() => {
            setOvertimeReview(null);
            void fetchDailyAttendance(selectedDate);
            if (historyModalOpen) void fetchAuditHistory(selectedDate);
          }}
        />
      )}

      {automatedLog ? (
        <AutomatedAttendanceLog key={`${automatedLog.employeeId}/${automatedLog.date}`} {...automatedLog}
          back={automatedLog.fromPeriod ? () => setAutomatedLog(undefined) : undefined}
          dailyEvidence={logEvidence(automatedLog.employeeId, automatedLog.date)}
          onClose={() => { setAutomatedLog(undefined); setAutomatedPeriod(undefined); }}
          onSaved={refreshAttendanceLog} />
      ) : automatedPeriod && (
        <AutomatedAttendancePeriod key={`${automatedPeriod.employeeId}/${automatedPeriod.period}`} {...automatedPeriod}
          onClose={() => setAutomatedPeriod(undefined)}
          onSaved={() => { void fetchMonthlySummary(summaryYear, summaryMonth); void fetchDailyAttendance(selectedDate); }}
          onLog={(date) => setAutomatedLog({ employeeId: automatedPeriod.employeeId, date, fromPeriod: true })} />
      )}

      {dailyAdjustment && (
        <DailyAttendanceAdjustmentDialog entry={dailyAdjustment.entry} employeeId={dailyAdjustment.emp.id}
          fullName={dailyAdjustment.emp.fullName} date={selectedDate} canEdit={dailyAdjustment.canEdit}
          onClose={() => setDailyAdjustment(null)} onSaved={() => {
            setDailyAdjustment(null);
            setFeedbackMsg({ type: "success", text: "Attendance updated." });
            void fetchDailyAttendance(selectedDate);
          }}
          onReview={dailyAdjustment.entry.kind === "overtime" && dailyAdjustment.emp.attendance?.canReviewOvertime ? () => {
            const { emp } = dailyAdjustment;
            setDailyAdjustment(null);
            setOvertimeReview({ attendanceId: emp.attendance.id, fullName: emp.fullName, overtime: emp.attendance.overtime });
          } : undefined} />
      )}
      {manualAction && !manualAction.embedded && manualLeaveContent}

      {workedTimeItem && !workedTimeItem.embedded && (
        <Dialog open title={`Correct Worked Time · ${workedTimeItem.fullName}`}
          onClose={() => { if (!savingWorkedTime) setWorkedTimeItem(null); }}>
          {workedTimeContent}
        </Dialog>
      )}

      {/* ========================================================= */}
      {/* VIEW 0: MY ATTENDANCE (GPS SELF-ATTENDANCE)               */}
      {/* ========================================================= */}
      {viewMode === "SELF" && isStandardEmployee && (
        <div className="space-y-5">
          {loadingSelf ? (
            <div className="py-6 text-sm text-stone-500">Loading attendance…</div>
          ) : selfError ? (
            <div className="text-sm text-red-700">{selfError}</div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 max-w-lg">
                <Button
                  type="button"
                  onClick={() => void beginAttendanceCapture("check-in")}
                  disabled={Boolean(selfData?.todayAttendance?.checkInTime) || isCheckingIn || isCheckingOut}
                  className="h-14 bg-emerald-600 text-base font-bold hover:bg-emerald-700"
                >
                  <LogIn className="mr-2 h-5 w-5" /> Check In
                </Button>
                <Button
                  type="button"
                  onClick={() => void beginAttendanceCapture("check-out")}
                  disabled={!selfData?.activeAttendanceId || isCheckingIn || isCheckingOut}
                  className="h-14 bg-blue-600 text-base font-bold hover:bg-blue-700"
                >
                  <LogOut className="mr-2 h-5 w-5" /> Check Out
                </Button>
              </div>

              <section className="space-y-3">
                <h2 className="text-lg font-bold text-stone-900">Attendance History</h2>
              <div className="overflow-x-auto border border-stone-200 rounded-lg">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead className="bg-stone-50 text-xs uppercase text-stone-500">
                    <tr>
                      <th className="px-4 py-3">Date</th>
                      <th className="px-4 py-3">Check In Time</th>
                      <th className="px-4 py-3">Check Out Time</th>
                      <th className="px-4 py-3">Working Hours</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-center">View</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200">
                    {(selfData?.history ?? []).length === 0 ? (
                      <tr><td colSpan={6} className="px-4 py-8 text-center text-stone-500">No attendance records found.</td></tr>
                    ) : (selfData?.history ?? []).map((record: any) => (
                      <tr key={record.id}>
                        <td className="px-4 py-3 font-medium">{formatDate(record.attendanceDate)}</td>
                        <td className="px-4 py-3">{formatTimeOnly(record.checkInTime)}</td>
                        <td className="px-4 py-3">{formatTimeOnly(record.checkOutTime)}</td>
                        <td className="px-4 py-3">{record.totalWorkingMinutes ? `${Math.floor(record.totalWorkingMinutes / 60)}h ${record.totalWorkingMinutes % 60}m` : record.status === "ON_WORKING" ? formattedWorkingTimer : "—"}</td>
                        <td className="px-4 py-3">{record.status?.replaceAll("_", " ")}</td>
                        <td className="px-4 py-3 text-center">
                          <button type="button" aria-label={`View attendance for ${record.attendanceDate}`} onClick={() => setSelectedHistoryRecord(record)} className="rounded p-2 text-blue-600 hover:bg-blue-50">
                            <Eye className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </section>
            </>
          )}
        </div>
      )}

      {viewMode === "SELF" && !isStandardEmployee && (
        <div className="space-y-5">
          {loadingSelf ? (
            <Card className="p-8 text-center text-sm text-stone-500">
              Loading your attendance profile and authorized GPS location...
            </Card>
          ) : selfError ? (
            <Card className="p-6 border border-red-200 bg-red-50/40">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-red-900">
                      Unable to load self-attendance
                    </h3>
                    <p className="text-xs text-red-700 mt-0.5">{selfError}</p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  className="h-9 px-4 text-xs"
                  onClick={() => void fetchSelfAttendance()}
                >
                  Retry
                </Button>
              </div>
            </Card>
          ) : !selfData?.hasEmployeeProfile || !selfData.employee ? (
            <Card className="p-8 text-center space-y-2">
              <UserCheck className="h-8 w-8 text-stone-400 mx-auto" />
              <h3 className="text-sm font-semibold text-stone-800">
                No Regular Employee Profile Linked
              </h3>
              <p className="text-xs text-stone-500 max-w-md mx-auto">
                Your user account ({user?.email}) does not have an active regular employee profile in User Management. Please contact an administrator.
              </p>
            </Card>
          ) : (
            <>
              {/* Self-Attendance Main Card */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Left Column: Employee & Authorized Location Info */}
                <Card className="lg:col-span-5 p-5 bg-white space-y-4 border border-stone-200/80">
                  <div className="flex items-start justify-between border-b border-stone-100 pb-3.5">
                    <div>
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400">
                        My Attendance Profile
                      </span>
                      <h2 className="text-base font-bold text-stone-900 mt-0.5">
                        {selfData.employee.fullName}
                      </h2>
                      <p className="text-xs text-stone-500 font-mono mt-0.5">
                        {selfData.employee.employeeCode} • {selfData.employee.designation}
                      </p>
                    </div>
                    <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-1 text-xs font-semibold text-stone-700">
                      {formatDate(selfData.today)}
                    </span>
                  </div>

                  <div className="space-y-3 text-xs">
                    <div className="flex items-center justify-between py-1.5 border-b border-stone-100">
                      <span className="text-stone-500">Department</span>
                      <span className="font-semibold text-stone-800">
                        {selfData.employee.department || "Unassigned"}
                      </span>
                    </div>

                    <div className="flex items-center justify-between py-1.5 border-b border-stone-100">
                      <span className="text-stone-500">Work Location Type</span>
                      <span className="inline-flex items-center gap-1 font-semibold text-stone-900">
                        <Building2 className="h-3.5 w-3.5 text-stone-500" />
                        {selfData.locationConfig?.locationType === "PROJECT"
                          ? "Assigned Project Site"
                          : "Company Office"}
                      </span>
                    </div>

                    <div className="space-y-1.5 pt-1">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400 block">
                        Authorized Attendance Location(s)
                      </span>
                      {(selfData.locationConfig?.locations ?? []).map((loc, idx) => (
                        <div
                          key={loc.projectId || `office-${idx}`}
                          className="rounded-lg border border-stone-200 bg-stone-50/70 p-3 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-stone-900">
                              {loc.name}
                            </span>
                            <span
                              className={cn(
                                "inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold",
                                loc.isConfigured
                                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                  : "bg-amber-50 text-amber-800 border border-amber-200",
                              )}
                            >
                              {loc.isConfigured ? "GPS Ready" : "No GPS Coords"}
                            </span>
                          </div>
                          {loc.address && (
                            <p className="text-[11px] text-stone-500">{loc.address}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </Card>

                {/* Right Column: GPS Verification & Mark My Attendance */}
                <Card className="lg:col-span-7 p-5 bg-white space-y-4 border border-stone-200/80">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3.5">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <MapPin className="h-5 w-5" />
                      </span>
                      <div>
                        <h2 className="text-base font-bold text-stone-900">
                          {gpsLocationEnabled ? "GPS Location Verification" : "Attendance Verification"}
                        </h2>
                        {gpsLocationEnabled && <p className="text-xs text-stone-500">
                          {anywhereGps ? "GPS is captured at check-in and checkout from any location." : selfData.geofenceCheckInEnabled || selfData.todayAttendance?.geofence?.checkIn
                            ? "Location is checked against your permitted workplaces when you punch."
                            : `Physical presence within ${selfData.locationConfig?.allowedRadiusMeters ?? 50} meters of your company office or assigned project location is required`}
                        </p>}
                      </div>
                    </div>

                    {gpsLocationEnabled && !anywhereGps && !(selfData.geofenceCheckInEnabled || selfData.todayAttendance?.geofence?.checkIn) && (
                      <span className="inline-flex items-center rounded-full bg-stone-100 px-3 py-1 text-xs font-semibold text-stone-800">
                        Allowed Radius: {selfData.locationConfig?.allowedRadiusMeters ?? 50} meters
                      </span>
                    )}
                  </div>

                  {gpsLocationEnabled && !anywhereGps && !(selfData.geofenceCheckInEnabled || selfData.todayAttendance?.geofence?.checkIn) && <>
                    {/* Missing GPS Configuration Warning (Case D) */}
                    {requiresConfiguredLocation && !selfData.locationConfig?.isConfigured && (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900 flex items-start gap-3">
                        <AlertCircle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold text-sm">
                            Attendance location not configured. Contact administrator.
                          </p>
                          <p className="mt-1 text-amber-800">
                            Your assigned {selfData.locationConfig?.locationType === "PROJECT" ? "project site" : "company office"} does not have valid GPS coordinates configured yet. Self-attendance is blocked until an administrator configures the location coordinates.
                          </p>
                        </div>
                      </div>
                    )}

                    {/* GPS Verification Status Box */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-lg border border-stone-200 bg-stone-50/60 p-3">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                          Authorized Location
                        </span>
                        <p className="text-xs font-bold text-stone-900 mt-1 truncate">
                          {gpsCheckResult?.authorizedLocationName ||
                            selfData.todayAttendance?.authorizedLocationName ||
                            selfData.locationConfig?.locations[0]?.name ||
                            "Not Configured"}
                        </p>
                      </div>

                      <div className="rounded-lg border border-stone-200 bg-stone-50/60 p-3">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                          Distance from Location
                        </span>
                        <p className="text-sm font-bold text-stone-900 mt-1">
                          {gpsCheckResult?.distanceMeters !== undefined
                            ? `${gpsCheckResult.distanceMeters} meters`
                            : selfData.todayAttendance?.distanceMeters !== null &&
                                selfData.todayAttendance?.distanceMeters !== undefined
                              ? `${selfData.todayAttendance.distanceMeters} meters`
                              : "Not checked yet"}
                        </p>
                        <span className="text-[10px] text-stone-500">
                          Allowed Radius: {selfData.locationConfig?.allowedRadiusMeters ?? 50} meters
                        </span>
                      </div>

                      <div className="rounded-lg border border-stone-200 bg-stone-50/60 p-3">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                          Verification Status
                        </span>
                        <div className="mt-1">
                          {!selfData.locationConfig?.isConfigured ? (
                            <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                              Location Not Configured
                            </span>
                          ) : selfData.todayAttendance?.verificationStatus === "VERIFIED" ||
                            gpsCheckResult?.verified === true ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Within Authorized Location
                            </span>
                          ) : gpsCheckResult?.verified === false ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-semibold text-red-800">
                              <AlertCircle className="h-3.5 w-3.5" />
                              Outside Authorized Location
                            </span>
                          ) : selfData.todayAttendance ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-800">
                              Marked by Admin
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-stone-200 px-2.5 py-0.5 text-xs font-medium text-stone-700">
                              Awaiting GPS Check
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Outside Radius Warning */}
                    {gpsCheckResult && !gpsCheckResult.verified && (
                      <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-xs text-red-800 flex items-start justify-between gap-2.5">
                        <div className="flex items-start gap-2.5">
                          <AlertCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                          <div>
                            <p className="font-semibold">
                              Attendance verification failed. You must be within {gpsCheckResult.allowedRadiusMeters ?? selfData.locationConfig?.allowedRadiusMeters ?? 50} meters of your company office or assigned project site.
                            </p>
                            <p className="mt-0.5 text-red-700">
                              Current distance from <strong>{gpsCheckResult.authorizedLocationName}</strong>:{" "}
                              <strong>{gpsCheckResult.distanceMeters} meters</strong> (Allowed Radius: {gpsCheckResult.allowedRadiusMeters ?? selfData.locationConfig?.allowedRadiusMeters ?? 50} meters).
                            </p>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={isCheckingGps || isMarkingSelfGps}
                          onClick={() => void handleCheckMyGpsLocation()}
                          className="h-7 px-2 text-xs border-red-300 text-red-800 hover:bg-red-100 flex items-center gap-1 shrink-0"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Retry Location
                        </Button>
                      </div>
                    )}

                  </>}

                  {/* Today's Attendance Status & Check In/Out Controls */}
                  {(() => {
                    const todayRecord = selfData.todayAttendance;
                    const isCheckedIn = Boolean(todayRecord?.checkInTime);
                    const isCheckedOut = Boolean(todayRecord?.checkOutTime);
                    const isCurrentlyWorking = Boolean(selfData.activeAttendanceId);

                    return (
                      <div className="space-y-4 pt-1">
                        {/* Dynamic Today's Attendance Card */}
                        <div
                          className={cn(
                            "rounded-xl border p-4 space-y-3 transition-colors",
                            isCurrentlyWorking
                              ? "border-amber-300 bg-amber-50/60"
                              : isCheckedOut
                              ? "border-blue-200 bg-blue-50/50"
                              : todayRecord && !isCheckedIn
                              ? "border-emerald-200 bg-emerald-50/50"
                              : "border-stone-200 bg-stone-50/70",
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-stone-200/60">
                            <div className="flex items-center gap-2">
                              <Clock
                                className={cn(
                                  "h-5 w-5",
                                  isCurrentlyWorking
                                    ? "text-amber-600 animate-pulse"
                                    : isCheckedOut
                                    ? "text-blue-600"
                                    : "text-stone-500",
                                )}
                              />
                              <span className="text-sm font-bold text-stone-900">
                                Today&apos;s Attendance Status
                              </span>
                            </div>

                            <div>
                              {isCurrentlyWorking ? (
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 border border-amber-300 px-3 py-1 text-xs font-bold text-amber-900 shadow-xs">
                                  <span className="h-2 w-2 rounded-full bg-amber-500 animate-ping" />
                                  Currently Working
                                </span>
                              ) : isCheckedOut ? (
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3 py-1 text-xs font-bold text-white shadow-xs">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  Checked Out
                                </span>
                              ) : todayRecord && !isCheckedIn ? (
                                <span className="inline-flex items-center rounded-full bg-emerald-600 px-3 py-1 text-xs font-semibold text-white shadow-xs">
                                  {STATUS_OPTIONS.find((o) => o.value === todayRecord.status)?.label ||
                                    todayRecord.status}
                                </span>
                              ) : (
                                <span className="inline-flex items-center rounded-full bg-stone-200 px-3 py-1 text-xs font-medium text-stone-700">
                                  Not Checked In
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-1 text-xs">
                            {/* Check-In Time */}
                            <div className="bg-white/80 rounded-lg p-2.5 border border-stone-200/70">
                              <span className="text-[10px] uppercase font-semibold text-stone-400 block tracking-wider">
                                Check-In Time
                              </span>
                              <span className="text-xs font-bold text-stone-900 mt-0.5 block font-mono">
                                {formatTimeOnly(todayRecord?.checkInTime)}
                              </span>
                              {todayRecord?.punctuality ? (
                                <EmployeePunctualityDetails report={todayRecord.punctuality} kind="late" />
                              ) : todayRecord?.isLateCheckIn ? (
                                <span className="text-[10px] text-red-600 font-semibold block mt-0.5">
                                  Late ({todayRecord.lateMinutes}m)
                                </span>
                              ) : todayRecord?.checkInTime ? (
                                <span className="text-[10px] text-emerald-700 font-medium block mt-0.5">
                                  On time
                                </span>
                              ) : (
                                <span className="text-[10px] text-stone-400 block mt-0.5">
                                  Awaiting
                                </span>
                              )}
                            </div>

                            {/* Check-Out Time */}
                            <div className="bg-white/80 rounded-lg p-2.5 border border-stone-200/70">
                              <span className="text-[10px] uppercase font-semibold text-stone-400 block tracking-wider">
                                Check-Out Time
                              </span>
                              <span className="text-xs font-bold text-stone-900 mt-0.5 block font-mono">
                                {formatTimeOnly(todayRecord?.checkOutTime)}
                              </span>
                              {todayRecord?.punctuality ? (
                                <EmployeePunctualityDetails report={todayRecord.punctuality} kind="early" />
                              ) : todayRecord?.isEarlyCheckout ? (
                                <span className="text-[10px] text-amber-600 font-semibold block mt-0.5">
                                  Early ({todayRecord.earlyMinutes}m)
                                </span>
                              ) : isCheckedOut ? (
                                <span className="text-[10px] text-emerald-700 font-medium block mt-0.5">
                                  Completed
                                </span>
                              ) : isCurrentlyWorking ? (
                                <span className="text-[10px] text-amber-700 font-medium block mt-0.5">
                                  In progress
                                </span>
                              ) : (
                                <span className="text-[10px] text-stone-400 block mt-0.5">
                                  —
                                </span>
                              )}
                            </div>

                            {/* Total Working Hours */}
                            <div className="bg-white/80 rounded-lg p-2.5 border border-stone-200/70">
                              <span className="text-[10px] uppercase font-semibold text-stone-400 block tracking-wider">
                                Working Hours
                              </span>
                              <span className="text-xs font-bold mt-0.5 block font-mono">
                                {isCurrentlyWorking ? (
                                  <span className="text-amber-800 font-bold">
                                    {formattedWorkingTimer}
                                  </span>
                                ) : isCheckedOut &&
                                  todayRecord?.totalWorkingMinutes !== undefined ? (
                                  <span className="text-emerald-800">
                                    {Math.floor(todayRecord.totalWorkingMinutes / 60)}h{" "}
                                    {todayRecord.totalWorkingMinutes % 60}m
                                  </span>
                                ) : (
                                  <span className="text-stone-400">0h 0m</span>
                                )}
                              </span>
                              <span className="text-[10px] text-stone-500 block mt-0.5">
                                {isCurrentlyWorking
                                  ? "Live Session"
                                  : isCheckedOut
                                  ? "Final Duration"
                                  : "Not started"}
                              </span>
                            </div>

                            {/* Final Attendance Status */}
                            <div className="bg-white/80 rounded-lg p-2.5 border border-stone-200/70">
                              <span className="text-[10px] uppercase font-semibold text-stone-400 block tracking-wider">
                                Final Status
                              </span>
                              <div className="mt-0.5">
                                {isCheckedOut ? (
                                  <span className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-bold bg-emerald-600 text-white shadow-xs">
                                    {todayRecord?.status === "UNMARKED" ? "Unmarked" :
                                      STATUS_OPTIONS.find((o) => o.value === todayRecord?.status)?.label ||
                                      todayRecord?.status?.replace("_", " ")}
                                  </span>
                                ) : isCurrentlyWorking ? (
                                  <span className="text-[11px] text-amber-700 font-semibold block">
                                    Pending Checkout
                                  </span>
                                ) : todayRecord && !isCheckedIn ? (
                                  <span className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold bg-emerald-100 text-emerald-800">
                                    {STATUS_OPTIONS.find((o) => o.value === todayRecord.status)
                                      ?.label || todayRecord.status}
                                  </span>
                                ) : (
                                  <span className="text-stone-400">—</span>
                                )}
                              </div>
                              <span className="text-[10px] text-stone-500 block mt-0.5">
                                {isCheckedOut && todayRecord?.status === "UNMARKED"
                                  ? "Awaiting manual marking"
                                  : isCheckedOut
                                  ? "Shift Calculated"
                                  : isCurrentlyWorking
                                  ? "Rules apply"
                                  : "Pending"}
                              </span>
                              <EmployeeOvertimeDetails overtime={todayRecord?.overtime} />
                              <EmployeeGeofenceDetails results={todayRecord?.geofence} />
                              <EmployeeCalendarDetails details={todayRecord} />
                            </div>

                            {/* GPS Verification Result */}
                            <div className="col-span-2 sm:col-span-1 bg-white/80 rounded-lg p-2.5 border border-stone-200/70">
                              <span className="text-[10px] uppercase font-semibold text-stone-400 block tracking-wider">
                                Verification
                              </span>
                              <span className="text-xs font-bold text-stone-800 mt-0.5 block truncate">
                                {todayRecord?.verificationStatus === "VERIFIED" ||
                                todayRecord?.attendanceSource === "SELF_GPS" ? (
                                  <span className="text-emerald-700 flex items-center gap-1 font-semibold">
                                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                    GPS Verified
                                  </span>
                                ) : gpsCheckResult?.verified ? (
                                  <span className="text-emerald-700 flex items-center gap-1 font-semibold">
                                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                    Within Geofence
                                  </span>
                                ) : todayRecord?.markedByName ? (
                                  <span className="text-stone-700 truncate block">
                                    By {todayRecord.markedByName}
                                  </span>
                                ) : (
                                  <span className="text-stone-400">Awaiting Check</span>
                                )}
                              </span>
                              <span className="text-[10px] text-stone-500 block mt-0.5 truncate">
                                {todayRecord?.authorizedLocationName ||
                                  gpsCheckResult?.authorizedLocationName ||
                                  "Office / Site"}
                                {todayRecord?.distanceMeters !== null &&
                                todayRecord?.distanceMeters !== undefined
                                  ? ` (${todayRecord.distanceMeters}m)`
                                  : gpsCheckResult?.distanceMeters !== undefined
                                  ? ` (${gpsCheckResult.distanceMeters}m)`
                                  : ""}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Remarks & Action Buttons */}
                        <div className="space-y-3 pt-1">
                          <div>
                            <label className="block text-xs font-medium text-stone-700 mb-1">
                              Optional Remarks
                            </label>
                            <Input
                              placeholder="Add any site or shift remarks (optional)..."
                              value={selfRemarks}
                              onChange={(e) => setSelfRemarks(e.target.value)}
                              disabled={
                                (requiresConfiguredLocation && !selfData.geofenceCheckInEnabled && !selfData.locationConfig?.isConfigured) ||
                                isCheckedOut ||
                                isCheckingIn ||
                                isCheckingOut
                              }
                            />
                          </div>

                          <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                            {gpsLocationEnabled && !selfData.geofenceCheckInEnabled && <Button
                              type="button"
                              variant="secondary"
                              onClick={() => void handleCheckMyGpsLocation()}
                              disabled={
                                !selfData.locationConfig?.isConfigured ||
                                isCheckingGps ||
                                isCheckingIn ||
                                isCheckingOut
                              }
                            >
                              <Navigation className="h-4 w-4 mr-1.5" />
                              {isCheckingGps ? "Checking GPS..." : "Check GPS Location"}
                            </Button>}

                            <Button
                              type="button"
                              onClick={() => void handleCheckIn()}
                              disabled={
                                (requiresConfiguredLocation && !selfData.geofenceCheckInEnabled && !selfData.locationConfig?.isConfigured) ||
                                isCheckingIn ||
                                isCheckingOut ||
                                isCheckingGps ||
                                isCurrentlyWorking ||
                                isCheckedOut ||
                                Boolean(todayRecord?.checkInTime) ||
                                (requiresConfiguredLocation && !selfData.geofenceCheckInEnabled && gpsCheckResult !== null && !gpsCheckResult.verified)
                              }
                              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs h-9 px-4 rounded-lg flex items-center gap-1.5 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {isCheckingIn ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                                  Checking In...
                                </>
                              ) : (
                                <>
                                  <LogIn className="h-4 w-4 mr-1.5" />
                                  Check In
                                </>
                              )}
                            </Button>

                            <Button
                              type="button"
                              onClick={() => void handleCheckOut()}
                              disabled={
                                !isCurrentlyWorking ||
                                isCheckingOut ||
                                isCheckingIn ||
                                isCheckingGps
                              }
                              className="bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs h-9 px-4 rounded-lg flex items-center gap-1.5 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {isCheckingOut ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                                  Checking Out...
                                </>
                              ) : (
                                <>
                                  <LogOut className="h-4 w-4 mr-1.5" />
                                  Check Out
                                </>
                              )}
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </Card>
              </div>

              {/* My Attendance History Table */}
              <Card className="overflow-hidden border border-stone-200/80 bg-white">
                <div className="px-4 py-3 border-b border-stone-200 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-stone-900">
                      My Attendance History
                    </h3>
                    <p className="text-xs text-stone-500">
                      Showing your personal attendance records (last 60 days)
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-stone-200 bg-stone-50 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                        <th className="py-2.5 px-4">Date</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-3">Check In</th>
                        <th className="py-2.5 px-3">Check Out</th>
                        <th className="py-2.5 px-3">Working Duration</th>
                        <th className="py-2.5 px-3">Verification / Source</th>
                        <th className="py-2.5 px-3">Authorized Location</th>
                        <th className="py-2.5 px-3">Distance</th>
                        <th className="py-2.5 px-4">Remarks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200/70 text-xs">
                      {(selfData.history ?? []).length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-8 text-center text-stone-500">
                            No attendance records found yet.
                          </td>
                        </tr>
                      ) : (
                        (selfData.history ?? []).map((rec: any) => {
                          const stOpt = STATUS_OPTIONS.find((o) => o.value === rec.status);
                          return (
                            <tr key={rec.id} className="hover:bg-stone-50/70">
                              <td className="py-2.5 px-4 font-semibold text-stone-900">
                                {formatDate(rec.attendanceDate)}
                              </td>
                              <td className="py-2.5 px-3">
                                <span
                                  className={cn(
                                    "inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold",
                                    stOpt ? stOpt.activeClass : "bg-stone-200 text-stone-800",
                                  )}
                                >
                                  {stOpt ? stOpt.label : rec.status}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-stone-800 font-mono text-[11px]">
                                {formatTimeOnly(rec.checkInTime)}
                                {rec.punctuality ? (
                                  <EmployeePunctualityDetails report={rec.punctuality} kind="late" />
                                ) : rec.isLateCheckIn ? (
                                  <span className="text-[10px] text-red-600 block">
                                    Late ({rec.lateMinutes}m)
                                  </span>
                                ) : null}
                              </td>
                              <td className="py-2.5 px-3 text-stone-800 font-mono text-[11px]">
                                {formatTimeOnly(rec.checkOutTime)}
                                {rec.punctuality ? (
                                  <EmployeePunctualityDetails report={rec.punctuality} kind="early" />
                                ) : rec.isEarlyCheckout ? (
                                  <span className="text-[10px] text-amber-600 block">
                                    Early ({rec.earlyMinutes}m)
                                  </span>
                                ) : null}
                              </td>
                              <td className="py-2.5 px-3 font-semibold text-emerald-800 font-mono text-[11px]">
                                {rec.totalWorkingMinutes !== null &&
                                rec.totalWorkingMinutes !== undefined &&
                                rec.totalWorkingMinutes > 0
                                  ? `${Math.floor(rec.totalWorkingMinutes / 60)}h ${
                                      rec.totalWorkingMinutes % 60
                                    }m`
                                  : rec.status === "ON_WORKING"
                                  ? "Currently Working"
                                  : "—"}
                                <EmployeeOvertimeDetails overtime={rec.overtime} />
                                <EmployeeGeofenceDetails results={rec.geofence} />
                                <EmployeeCalendarDetails details={rec} />
                              </td>
                              <td className="py-2.5 px-3">
                                {rec.attendanceSource === "SELF_GPS" ||
                                rec.verificationStatus === "VERIFIED" ? (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 border border-emerald-200">
                                    <MapPin className="h-3 w-3" />
                                    GPS Verified
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-medium text-stone-700">
                                    Admin ({rec.markedByName || "Administrator"})
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-stone-700">
                                {rec.authorizedLocationName
                                  ? rec.authorizedLocationType === "OFFICE"
                                    ? "Office"
                                    : rec.authorizedLocationType === "CAPTURED" ? rec.authorizedLocationName : `Project Site — ${rec.authorizedLocationName}`
                                  : "—"}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-stone-700">
                                {rec.distanceMeters !== null && rec.distanceMeters !== undefined
                                  ? `${rec.distanceMeters}m`
                                  : "—"}
                              </td>
                              <td className="py-2.5 px-4 text-stone-600">
                                {rec.remarks || "—"}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        </div>
      )}

      {!businessDaily && viewMode !== "SELF" && canManageAttendance && plan?.features.includes("employee_attendance_automation") && (
        <nav className="flex flex-wrap gap-1 border-b border-stone-200" aria-label="Employee attendance views">
          {attendanceTabs.map(([mode, label]) => (
            <button type="button" key={mode} aria-current={viewMode === mode ? "page" : undefined}
              onClick={() => setViewMode(mode)} className={cn("border-b-2 px-3 py-2 text-sm font-semibold",
                viewMode === mode ? "border-emerald-700 text-emerald-800" : "border-transparent text-stone-600 hover:bg-stone-100")}>
              {label}
            </button>
          ))}
        </nav>
      )}

      {businessWorkspace && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))]">
          <Input type="search" aria-label="Search Employee" placeholder="Search Employee" className="h-10 rounded-[11px]"
            value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} />
          <div className="min-w-0">
            <label htmlFor="business-attendance-department" className="sr-only">Department</label>
            <ModernSelect id="business-attendance-department" value={departmentFilter} placeholder="All Departments"
              options={[{ value: "ALL", label: "All Departments" }, ...departments.map(({ id, name }) => ({ value: id, label: name }))]}
              onChange={setDepartmentFilter} />
          </div>
          <div className="min-w-0">
            <label htmlFor="business-attendance-shift" className="sr-only">Shift</label>
            <ModernSelect id="business-attendance-shift" value={shiftFilter} placeholder="All Shifts"
              options={[{ value: "ALL", label: "All Shifts" }, ...(dailyData?.shifts ?? []).map(({ id, name }) => ({ value: id, label: name }))]}
              onChange={setShiftFilter} />
          </div>
          <div className="min-w-0">
            <label htmlFor="business-attendance-status" className="sr-only">Attendance Status</label>
            <ModernSelect id="business-attendance-status" value={attendanceStatusFilter} placeholder="All Statuses" onChange={setAttendanceStatusFilter}
              options={[{ value: "", label: "All Statuses" }, ...[
                ["FULL_DAY", "Present"], ["HALF_DAY", "Half Day"], ["ABSENT", "Absent"], ["ON_WORKING", "On Working"],
                ["MISSING_CHECKOUT", "Missing Checkout"], ["NOT_CHECKED_IN", "Not Checked In"], ["INSUFFICIENT_HOURS", "Insufficient Hours"],
                ["PAID_LEAVE", "Paid Leave"], ["UNPAID_LEAVE", "Unpaid Leave"], ["HOLIDAY", "Holiday"], ["WEEKLY_OFF", "Weekly Off"],
                ["UNMARKED", "Unmarked"],
              ].map(([value, label]) => ({ value: value!, label: label! }))]} />
          </div>
        </div>
      )}

      {/* Top Filter & Date Controls Bar */}
      {!businessWorkspace && viewMode !== "SELF" && (
      <Card className={cn("bg-white", businessDaily && viewMode === "DAILY" ? "p-2.5" : "p-3.5")}>
        <div className={cn("grid items-end md:grid-cols-12", businessDaily && viewMode === "DAILY" ? "gap-2.5 sm:grid-cols-2" : "gap-3")}>
          {viewMode === "DAILY" ? (
            <div className="md:col-span-4">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500 mb-1">
                Attendance Date
              </label>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="secondary"
                  className="h-9 px-2.5"
                  onClick={() => shiftDate(-1)}
                  title="Previous Day"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <div className="relative flex-1">
                  <Input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="h-9 text-xs"
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  className="h-9 px-2.5"
                  onClick={() => shiftDate(1)}
                  title="Next Day"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
                {selectedDate !== localIsoDate() && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-9 text-xs px-2 text-amber-700 hover:bg-amber-50"
                    onClick={() => setSelectedDate(localIsoDate())}
                  >
                    Today
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="md:col-span-4 grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500 mb-1">
                  Month
                </label>
                <select
                  className="field h-9 text-xs w-full"
                  value={String(summaryMonth)}
                  onChange={(e) => setSummaryMonth(Number(e.target.value))}
                >
                  {MONTHS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500 mb-1">
                  Year
                </label>
                <select
                  className="field h-9 text-xs w-full"
                  value={String(summaryYear)}
                  onChange={(e) => setSummaryYear(Number(e.target.value))}
                >
                  {[2024, 2025, 2026, 2027].map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* Department Filter */}
          <div className={businessDaily && viewMode === "DAILY" ? "md:col-span-2" : isStandardPlan ? "md:col-span-4" : "md:col-span-3"}>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500 mb-1">
              Department Filter
            </label>
            <select
              className="field h-9 text-xs w-full"
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
            >
              <option value="ALL">All Departments</option>
              {departments.map((dept) => (
                <option key={dept.id} value={dept.id}>
                  {dept.name} ({dept.code})
                </option>
              ))}
            </select>
          </div>

          {/* Shift Filter */}
          {!isStandardPlan && (
            <div className={businessDaily && viewMode === "DAILY" ? "md:col-span-2" : "md:col-span-3"}>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500 mb-1">
                Shift Filter
              </label>
              <select
                className="field h-9 text-xs w-full"
                value={shiftFilter}
                onChange={(e) => setShiftFilter(e.target.value)}
              >
                <option value="ALL">All Shifts</option>
                {dailyData?.shifts?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Search */}
          <div className={isStandardPlan || (businessDaily && viewMode === "DAILY") ? "md:col-span-4" : "md:col-span-3"}>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500 mb-1">
              Search Employee
            </label>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                placeholder="Search name or department..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-8 h-9 text-xs"
              />
            </div>
          </div>
        </div>
      </Card>
      )}

      {/* ========================================================= */}
      {/* VIEW 1: DAILY ATTENDANCE MARKING                          */}
      {/* ========================================================= */}
      {showDaily && (
        <>
          {/* KPI Summary Strip */}
          {businessDaily ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
              {([
                ["Employees", liveStats.total], ["Present", liveStats.fullDay], ["Half Day", liveStats.halfDay],
                ["Absent", liveStats.absent], ["Paid Leave", liveStats.paidLeave], ["Unpaid Leave", liveStats.unpaidLeave],
                ["On Working", liveStats.onWorking],
                ["Unmarked", liveStats.unmarked],
              ] as const).map(([label, count]) => <Card key={label} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="text-xs text-slate-600">{label}</span>
                <span className="font-semibold tabular-nums text-slate-900">{dailyError || (loadingDaily && !dailyData) ? "—" : count}</span>
              </Card>)}
            </div>
          ) : isStandardPlan ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                    Total Employees
                  </p>
                  <p className="text-lg font-bold text-stone-900 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : standardStats.total}
                  </p>
                </div>
                <div className="h-8 w-8 rounded-lg bg-stone-100 flex items-center justify-center text-stone-600">
                  <Users className="h-4 w-4" />
                </div>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-600">
                    Present
                  </p>
                  <p className="text-lg font-bold text-emerald-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : standardStats.present}
                  </p>
                </div>
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                  Present
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-sky-600">
                    Half Day
                  </p>
                  <p className="text-lg font-bold text-sky-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : standardStats.halfDay}
                  </p>
                </div>
                <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800">
                  Half Day
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                    Absent
                  </p>
                  <p className="text-lg font-bold text-stone-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : standardStats.absent}
                  </p>
                </div>
                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                  Absent
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-600">
                    Paid Leave
                  </p>
                  <p className="text-lg font-bold text-amber-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : standardStats.paidLeave}
                  </p>
                </div>
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  Paid
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-red-600">
                    Unpaid Leave
                  </p>
                  <p className="text-lg font-bold text-red-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : standardStats.unpaidLeave}
                  </p>
                </div>
                <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-800">
                  Unpaid
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                    Unmarked
                  </p>
                  <p className="text-lg font-bold text-stone-900 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : standardStats.unmarked}
                  </p>
                </div>
                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-600">
                  Unmarked
                </span>
              </Card>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                    Regular Staff
                  </p>
                  <p className="text-lg font-bold text-stone-900 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : liveStats.total}
                  </p>
                </div>
                <div className="h-8 w-8 rounded-lg bg-stone-100 flex items-center justify-center text-stone-600">
                  <Users className="h-4 w-4" />
                </div>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-600">
                    Full Day Present
                  </p>
                  <p className="text-lg font-bold text-emerald-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : liveStats.fullDay}
                  </p>
                </div>
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                  1.0d
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-sky-600">
                    Half Day
                  </p>
                  <p className="text-lg font-bold text-sky-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : liveStats.halfDay}
                  </p>
                </div>
                <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800">
                  0.5d
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                    Absent
                  </p>
                  <p className="text-lg font-bold text-stone-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : liveStats.absent}
                  </p>
                </div>
                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                  Unpaid
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-600">
                    Paid Leave
                  </p>
                  <p className="text-lg font-bold text-amber-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : liveStats.paidLeave}
                  </p>
                </div>
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  Paid
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-red-600">
                    Unpaid Leave
                  </p>
                  <p className="text-lg font-bold text-red-700 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? "—" : liveStats.unpaidLeave}
                  </p>
                </div>
                <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-800">
                  Deduct
                </span>
              </Card>

              <Card className="p-3 bg-white flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                    Overtime / Unmarked
                  </p>
                  <p className="text-sm font-bold text-stone-900 mt-0.5">
                    {dailyError || (loadingDaily && !dailyData) ? (
                      "—"
                    ) : (
                      <>
                        {formatOvertimeDisplay(liveStats.totalOvertimeMinutes)}{" "}
                        <span className="text-xs font-normal text-stone-500">
                          ({liveStats.unmarked} unmarked)
                        </span>
                      </>
                    )}
                  </p>
                </div>
                <Clock className="h-4 w-4 text-amber-600" />
              </Card>
            </div>
          )}

          {/* Attendance Sheet Table */}
          {loadingDaily ? (
            <Card className="p-8 text-center text-sm text-stone-500">
              Loading regular employees and attendance records...
            </Card>
          ) : dailyError ? (
            <Card className="p-6 border border-red-200 bg-red-50/40">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-red-900">
                      Failed to load employee attendance
                    </h3>
                    <p className="text-xs text-red-700 mt-0.5">{dailyError}</p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  className="h-9 px-4 text-xs shrink-0"
                  onClick={() => void fetchDailyAttendance(selectedDate)}
                >
                  Retry
                </Button>
              </div>
            </Card>
          ) : filteredEmployees.length === 0 ? (
            <Card className="p-10 text-center">
              <Users className="h-8 w-8 text-stone-400 mx-auto mb-2" />
              <h3 className="text-sm font-semibold text-stone-800">
                No employees found.
              </h3>
            </Card>
          ) : (
            <Card className="overflow-hidden border border-stone-200/80">
              <div className="overflow-x-auto">
                <table className={cn("w-full text-left text-xs", businessDaily ? "min-w-[10rem] sm:table-fixed" : "min-w-[720px]")}>
                  <thead className={cn("border-b border-stone-200 bg-stone-50 text-stone-600", businessDaily && "sr-only sm:not-sr-only")}>
                    <tr>
                      {businessDaily ? <>
                        <th scope="col" className="w-36 px-3 py-2 font-semibold lg:w-[22%]">Employee</th>
                        <th scope="col" className="w-24 whitespace-nowrap px-2 py-2 font-semibold lg:w-[13%]">Check In</th>
                        <th scope="col" className="w-24 whitespace-nowrap px-2 py-2 font-semibold lg:w-[13%]">Check Out</th>
                        <th scope="col" className="px-3 py-2 font-semibold">Attendance</th>
                        <th scope="col" className="w-44 px-3 py-2 text-right font-semibold lg:w-48">Actions</th>
                      </> :
                        ["Employee", "Shift & Department", "Check In / Out", "Working Hours", "Attendance"].map((label) =>
                          <th key={label} scope="col" className="px-3 py-2.5 font-semibold">{label}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200/70">
                    {filteredEmployees.map((emp) => {
                      const attendance = emp.attendance;
                      const status = emp.dailyStatus || emp.calculatedStatus || attendance?.status || "UNMARKED";
                      const checkIn = attendance?.checkInTime ?? emp.checkInTime;
                      const checkOut = attendance?.checkOutTime ?? emp.checkOutTime;
                      const workingMinutes = attendance?.totalWorkingMinutes ?? emp.totalWorkingMinutes ?? 0;
                      const overtimeMinutes = attendance?.overtimeDuration || attendance?.manualOvertimeMinutes ||
                        attendance?.overtime?.approvedMinutes || attendance?.overtime?.eligibleMinutes || attendance?.overtimeMinutes || 0;
                      const fines = (attendance?.fines ?? []) as AttendanceFine[];
                      const fineMinutes = fines.reduce((sum, fine) => sum + fine.minutes, 0);
                      const saving = savingEmployeeId === emp.id;
                      const automated = (emp.attendanceMode ?? dailyData?.attendanceMode) === "AUTOMATED";
                      const locked = Boolean(emp.isPayrollLocked || (automated && emp.isAttendanceLocked));
                      const openLog = () => setAutomatedLog({ employeeId: emp.id, date: selectedDate });
                      const canEdit = Boolean(emp.canCorrectDaily ?? (canManageAttendance && emp.userId !== user?.id && !locked));
                      const open = (entry: DailyAttendanceAdjustment) => setDailyAdjustment({ emp, entry, canEdit });
                      const pill = cn(selectionPillClassName, "min-h-8 px-3 py-1 whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-65");
                      if (businessDaily) {
                        const actionStyle = "inline-flex size-6 shrink-0 min-[380px]:size-7 items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-600 shadow-xs transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:ring-2 focus-visible:ring-blue-600";
                        const statusStyle = "whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold";
                        const attendanceStyle = cn(statusStyle, "border-blue-600 bg-blue-600 text-white hover:bg-blue-700");
                        const adjustmentStyle = cn(statusStyle, "border-slate-200 bg-white text-slate-700 hover:bg-blue-50",
                          "aria-pressed:border-blue-600 aria-pressed:bg-blue-600 aria-pressed:text-white disabled:opacity-60");
                        const overtimeApplied = automated
                          ? (attendance?.overtime?.approvedMinutes ?? (attendance?.overtimeDuration || attendance?.overtimeMinutes) ?? 0) > 0
                          : overtimeMinutes > 0;
                        const fineApplied = automated ? Boolean(attendance?.hasApprovedFine) : fines.length > 0;
                        const showLocation = canViewLocation && selectedDate <= getKolkataTodayIso() &&
                          (canViewCompanyLocation || (locationEvidence?.date === selectedDate && locationEvidence.employees.has(emp.id)));
                        const editAttendance = (kind: AttendanceLogSection) => setAttendanceEditor({ employeeId: emp.id, date: selectedDate, kind });
                        const openEmployee = (tab: BusinessEmployeeTab) => {
                          const period = selectedDate.slice(0, 7);
                          setEmployeePopup({
                            employee: { id: emp.id, name: emp.fullName, designation: emp.designation, department: emp.department },
                            tab, date: selectedDate, calendarPeriod: period, salaryPeriod: period,
                            canTrack: Boolean(showLocation), paymentVisited: tab === "Payment",
                          });
                        };
                        return (
                          <tr key={emp.id} className="grid grid-cols-2 items-center gap-x-2 gap-y-1 px-2 py-2 min-[380px]:grid-cols-[minmax(0,1fr)_auto_auto] sm:table-row sm:p-0">
                            <th scope="row" className="col-span-2 min-w-0 px-1 text-left align-middle font-medium min-[380px]:col-span-1 sm:px-3 sm:py-2">
                              <button type="button" onClick={() => openEmployee("Attendance")}
                                className="break-words text-sm font-medium text-blue-700 hover:underline">{emp.fullName}</button>
                              <span className="block break-words text-xs font-normal text-slate-600">
                                {[emp.designation, emp.department].filter(Boolean).join(" · ")}
                              </span>
                              {locked && <span title={emp.isPayrollLocked ? "Payroll locked" : "Attendance locked"}
                                className="mt-0.5 inline-flex items-center gap-1 text-xs text-slate-500">
                                <Lock size={12} aria-hidden="true" /> {emp.isPayrollLocked ? "Payroll locked" : "Attendance locked"}
                              </span>}
                            </th>
                            {([["Check In", checkIn], ["Check Out", checkOut]] as const).map(([label, time]) => (
                              <td key={label} className="whitespace-nowrap px-1 align-middle tabular-nums sm:px-2 sm:py-2">
                                <span className="block text-[10px] text-slate-500 sm:hidden">{label}</span>
                                <button type="button" aria-label={`Open ${label} for ${emp.fullName}`}
                                  className="text-left text-slate-700 enabled:hover:text-blue-700 disabled:text-slate-500"
                                  disabled={!automated && (!canEdit || saving)}
                                  onClick={automated ? () => editAttendance("punches") : () => open({ kind: "punches", checkIn, checkOut })}>
                                  {formatTimeOnly(time)}
                                </button>
                              </td>
                            ))}
                            <td className="col-span-full px-1 align-middle sm:px-3 sm:py-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {automated ? (
                                  <button type="button" title="View automated attendance log" className={attendanceStyle}
                                    onClick={() => editAttendance("punches")}>{status === "FULL_DAY" ? "Present" : attendanceStatusLabel(status)}</button>
                                ) : dailyStatusOptions.map(({ value, label }) => (
                                  <button key={value} type="button" disabled={locked || saving} aria-pressed={status === value ||
                                      (value === "FULL_DAY" && status === "PRESENT") || (value === "PAID_LEAVE" && status === "ON_LEAVE")}
                                    onClick={() => void handleSelectEmployeeAttendance(emp, value)} className={adjustmentStyle}>{label}</button>
                                ))}
                                <button type="button" title="Overtime" disabled={saving || (!automated && !canEdit && !overtimeMinutes)}
                                  aria-pressed={overtimeApplied} className={adjustmentStyle}
                                  onClick={() => automated ? editAttendance("overtime")
                                    : open({ kind: "overtime", minutes: overtimeMinutes, overtime: attendance?.overtime })}>OT</button>
                                <button type="button" title="Fines" disabled={saving || (!automated && !canEdit && !fines.length)}
                                  aria-pressed={fineApplied} className={adjustmentStyle}
                                  onClick={() => automated ? editAttendance("fine") : open({ kind: "fine", fines })}>Fine</button>
                              </div>
                            </td>
                            <td className="col-span-full px-1 align-middle sm:px-3 sm:py-2">
                              <div className="flex flex-nowrap items-center gap-0.5 min-[380px]:gap-1 sm:justify-end">
                                <button type="button" className={actionStyle} title="Attendance Log" aria-label={`Attendance Log for ${emp.fullName}`}
                                  onClick={() => openEmployee("Attendance Log")}><History size={14} aria-hidden="true" /></button>
                                {canPaySalary && <button type="button" className={actionStyle} title="Payment"
                                  aria-label={`Payment for ${emp.fullName}`} onClick={() => openEmployee("Payment")}>
                                  <Wallet size={14} aria-hidden="true" />
                                </button>}
                                {canUsePayroll && <button type="button" className={actionStyle} title="Salary Statement"
                                  aria-label={`Salary Statement for ${emp.fullName}`} onClick={() => openEmployee("Salary Statement")}>
                                  <FileText size={14} aria-hidden="true" />
                                </button>}
                                {showLocation && <button type="button" className={actionStyle} title="Live Tracking"
                                  aria-label={`Live Tracking for ${emp.fullName}`}
                                  onClick={() => openEmployee("Live Tracking")}>
                                  <MapPin size={14} aria-hidden="true" />
                                </button>}
                                <button type="button" className={actionStyle} title="View Attendance"
                                  aria-label={`View Attendance for ${emp.fullName}`} onClick={() => openEmployee("Attendance")}>
                                  <Eye size={14} aria-hidden="true" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      }
                      return (
                        <tr key={emp.id} className="align-top">
                          <td className="min-w-36 px-3 py-2.5">
                            <button type="button" className="text-left font-semibold text-slate-900 hover:underline"
                              onClick={automated ? openLog : () => openStandardDetails(emp)}>{emp.fullName}</button>
                            <div className="text-stone-500">{emp.employeeCode}</div>
                            {locked && <span className="mt-0.5 flex items-center gap-1 text-stone-600"><Lock size={11} /> {emp.isPayrollLocked ? "Payroll locked" : "Attendance locked"}</span>}
                          </td>
                          <td className="min-w-32 px-3 py-2.5">
                            <div className="font-medium text-slate-800">{emp.shiftName || "—"}</div>
                            <div className="text-stone-500">{emp.department || "General"}</div>
                          </td>
                          <td className="min-w-29 px-3 py-2.5">
                            <button type="button" aria-label={`Edit check in and out for ${emp.fullName}`} disabled={!automated && (!canEdit || saving)}
                              onClick={automated ? openLog : () => open({ kind: "punches", checkIn, checkOut })}
                              className="text-left tabular-nums text-slate-800 enabled:hover:text-blue-700 enabled:hover:underline">
                              <span className="block">In {formatTimeOnly(checkIn)}</span>
                              <span className="block">Out {formatTimeOnly(checkOut)}</span>
                            </button>
                          </td>
                          <td className="min-w-22 px-3 py-2.5 font-medium tabular-nums">
                            {workingMinutes || checkOut ? formatDailyDuration(workingMinutes) : "—"}
                            {!locked && attendance?.workingHoursCorrection?.excluded.length > 0 && <button type="button"
                              onClick={() => openWorkedTimeCorrection(emp)} className="block pt-1 text-xs text-blue-700 hover:underline">Correct worked time</button>}
                          </td>
                          <td className="min-w-64 px-3 py-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {automated ? <button type="button" onClick={openLog} className="rounded border border-blue-200 bg-blue-50 px-3 py-2 font-medium text-blue-800 hover:underline">
                                {attendanceStatusLabel(status)}
                              </button> : dailyStatusOptions.map(({ value, label }) => (
                                <button key={value} type="button" disabled={locked || saving} aria-pressed={status === value ||
                                  (value === "FULL_DAY" && status === "PRESENT") || (value === "PAID_LEAVE" && status === "ON_LEAVE")}
                                  onClick={() => void handleSelectEmployeeAttendance(emp, value)} className={pill}>{label}</button>
                              ))}
                              <button type="button" disabled={saving || (!canEdit && !overtimeMinutes)} aria-pressed={overtimeMinutes > 0}
                                onClick={() => open({ kind: "overtime", minutes: overtimeMinutes, overtime: attendance?.overtime })}
                                className={cn(pill, "aria-pressed:border-emerald-600 aria-pressed:bg-emerald-600 aria-pressed:hover:bg-emerald-700")}>
                                {overtimeMinutes ? `OT · ${formatDailyDuration(overtimeMinutes)}` : "OT"}
                              </button>
                              <button type="button" disabled={saving || (!canEdit && !fines.length)} aria-pressed={fines.length > 0}
                                onClick={() => open({ kind: "fine", fines })}
                                className={cn(pill, "aria-pressed:border-amber-400 aria-pressed:bg-amber-100 aria-pressed:text-amber-900 aria-pressed:hover:bg-amber-200")}>
                                {fineMinutes ? `Fine · ${formatDailyDuration(fineMinutes)}` : "Fine"}
                              </button>
                              {saving && <Loader2 size={13} className="animate-spin text-stone-400" />}
                            </div>
                            {!automated && !dailyStatusOptions.some(({ value }) => value === status) && status !== "PRESENT" &&
                              <div className="mt-1 text-stone-500">{status.replaceAll("_", " ").toLowerCase().replace(/^./, (first: string) => first.toUpperCase())}</div>}
                            <EmployeeGeofenceDetails results={attendance?.geofence} blocked={emp.latestBlockedPunch}
                              onReview={attendance?.canReviewGeofence ? (stage, result) => setGeofenceReview({
                                attendanceId: attendance.id, fullName: emp.fullName, stage, result,
                              }) : undefined} />
                            <EmployeeCalendarDetails details={{ ...attendance, calendarDay: emp.calendarDay }} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}

      {/* ========================================================= */}
      {/* VIEW 2: MONTHLY ATTENDANCE SUMMARY                        */}
      {/* ========================================================= */}
      {!businessDaily && viewMode === "SUMMARY" && (
        <div className="space-y-4">
          {summaryData && !summaryData.summary.isPeriodComplete && (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  <strong>Attendance Incomplete:</strong>{" "}
                  {summaryData.summary.incompleteCount} of{" "}
                  {summaryData.summary.totalEmployees} regular employees have unmarked working days for{" "}
                  {MONTHS.find((m) => m.value === summaryMonth)?.label} {summaryYear}. Payroll cannot be finalized on incomplete attendance.
                </span>
              </div>
              <Button
                variant="secondary"
                className="h-8 px-3 text-xs shrink-0"
                onClick={() => setViewMode("DAILY")}
              >
                Mark Daily Attendance
              </Button>
            </div>
          )}

          {/* Monthly Summary KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <Card className="p-3.5 bg-white">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                Calendar Days
              </p>
              <p className="text-lg font-bold text-stone-900 mt-0.5">
                {summaryData?.calendarDays ?? "-"} Days
              </p>
              <p className="text-[11px] text-stone-500">
                {MONTHS.find((m) => m.value === summaryMonth)?.label} {summaryYear}
              </p>
            </Card>

            <Card className="p-3.5 bg-white">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                Attendance Days
              </p>
              <p className="text-lg font-bold text-stone-900 mt-0.5">
                {summaryData?.defaultScheduledWorkingDays ?? "-"} Days
              </p>
              <p className="text-[11px] text-stone-500">
                All calendar days are treated equally
              </p>
            </Card>

            <Card className="p-3.5 bg-white">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-600">
                Attendance Complete
              </p>
              <p className="text-lg font-bold text-emerald-700 mt-0.5">
                {summaryData?.summary.completeCount ?? 0} Staff
              </p>
              <p className="text-[11px] text-stone-500">Ready for Payroll</p>
            </Card>

            <Card className="p-3.5 bg-white">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-600">
                Attendance Incomplete
              </p>
              <p className="text-lg font-bold text-amber-700 mt-0.5">
                {summaryData?.summary.incompleteCount ?? 0} Staff
              </p>
              <p className="text-[11px] text-stone-500">Unmarked working days remain</p>
            </Card>

            <Card className="p-3.5 bg-white">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                Period Status
              </p>
              <div className="mt-1">
                {summaryData?.summary.isPeriodComplete ? (
                  <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                    Complete
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                    <AlertCircle className="h-3.5 w-3.5 mr-1" />
                    Attendance Incomplete
                  </span>
                )}
              </div>
              <p className="text-[11px] text-stone-500 mt-1">
                Synced with Payroll Engine
              </p>
            </Card>
          </div>

          {/* Monthly Summary Table */}
          <Card className="overflow-hidden border border-stone-200/80">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    <th className="py-2.5 px-3.5">Employee</th>
                    <th className="py-2.5 px-3">Department</th>
                    <th className="py-2.5 px-2.5 text-center">Scheduled Days</th>
                    <th className="py-2.5 px-2.5 text-center">Holidays</th>
                    <th className="py-2.5 px-2.5 text-center">Present</th>
                    <th className="py-2.5 px-2.5 text-center">Half Days</th>
                    <th className="py-2.5 px-2.5 text-center">Absent</th>
                    <th className="py-2.5 px-2.5 text-center">Paid Leave</th>
                    <th className="py-2.5 px-2.5 text-center">Unpaid Leave</th>
                    <th className="py-2.5 px-2.5 text-center">Overtime</th>
                    {showPunctualitySummary && <th className="py-2.5 px-2.5 text-center">Punctuality</th>}
                    <th className="py-2.5 px-3.5 text-right">Completion Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200/70 text-xs">
                  {loadingSummary ? (
                    <tr>
                      <td colSpan={showPunctualitySummary ? 12 : 11} className="py-8 text-center text-stone-500">
                        Calculating monthly employee attendance summary...
                      </td>
                    </tr>
                  ) : summaryError ? (
                    <tr>
                      <td colSpan={showPunctualitySummary ? 12 : 11} className="py-6 px-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50/40 p-4">
                          <div className="flex items-start gap-3">
                            <AlertCircle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
                            <div>
                              <h3 className="text-sm font-semibold text-red-900">
                                Failed to load monthly attendance summary
                              </h3>
                              <p className="text-xs text-red-700 mt-0.5">
                                {summaryError}
                              </p>
                            </div>
                          </div>
                          <Button
                            type="button"
                            variant="secondary"
                            className="h-8 px-3.5 text-xs shrink-0"
                            onClick={() =>
                              void fetchMonthlySummary(summaryYear, summaryMonth)
                            }
                          >
                            Retry
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ) : filteredSummaryItems.length === 0 ? (
                    <tr>
                      <td colSpan={showPunctualitySummary ? 12 : 11} className="py-8 text-center text-stone-500">
                        No employees found.
                      </td>
                    </tr>
                  ) : (
                    filteredSummaryItems.map((item) => (
                      <tr key={item.employeeId} className="hover:bg-stone-50/70">
                        <td className="py-2.5 px-3.5">
                          {item.automated ? <button type="button" className="text-left font-semibold text-blue-800 hover:underline"
                            onClick={() => setAutomatedPeriod({ employeeId: item.employeeId, name: item.fullName,
                              period: `${summaryYear}-${String(summaryMonth).padStart(2, "0")}` })}>
                            {item.fullName}
                          </button> : <div className="font-semibold text-stone-900">{item.fullName}</div>}
                          <div className="font-mono text-[11px] text-stone-500">
                            {item.employeeCode} • {item.designation}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-stone-700">
                          {item.department || "Unassigned"}
                        </td>
                        <td className="py-2.5 px-2.5 text-center font-semibold text-stone-900">
                          {item.totalScheduledWorkingDays}
                          <div className="text-[11px] font-normal text-stone-600">{item.payableDays} payable</div>
                        </td>
                        <td className="py-2.5 px-2.5 text-center text-stone-600">
                          {item.holidayDays}
                          {item.weeklyOffDays > 0 && <div className="text-[11px]">{item.weeklyOffDays} weekly offs</div>}
                          {item.holidayWorkMinutes > 0 && <div className="text-[11px]">{formatOvertimeDisplay(item.holidayWorkMinutes)} holiday work</div>}
                          {item.weeklyOffWorkMinutes > 0 && <div className="text-[11px]">{formatOvertimeDisplay(item.weeklyOffWorkMinutes)} weekly-off work</div>}
                        </td>
                        <td className="py-2.5 px-2.5 text-center font-semibold text-emerald-700">
                          {item.presentDays}
                        </td>
                        <td className="py-2.5 px-2.5 text-center font-semibold text-sky-700">
                          {item.halfDays}
                        </td>
                        <td className="py-2.5 px-2.5 text-center font-semibold text-stone-700">
                          {item.absentDays}
                        </td>
                        <td className="py-2.5 px-2.5 text-center font-semibold text-amber-700">
                          {item.paidLeaveDays}
                        </td>
                        <td className="py-2.5 px-2.5 text-center font-semibold text-red-700">
                          {item.unpaidLeaveDays}
                        </td>
                        <td className="py-2.5 px-2.5 text-center text-stone-700">
                          {(!item.overtime || item.overtimeMinutes > 0) && formatOvertimeDisplay(item.overtimeMinutes)}
                          {item.overtime && (
                            <div className="text-[11px] text-stone-600">
                              {item.overtime.actualMinutes}m actual · {item.overtime.eligibleMinutes}m eligible · {item.overtime.approvedMinutes}m approved
                              {item.overtime.pendingCount > 0 && <div>{item.overtime.pendingCount} pending</div>}
                            </div>
                          )}
                        </td>
                        {showPunctualitySummary && (
                          <td className="py-2.5 px-2.5 text-center text-stone-700">
                            {item.punctuality ? `Late ${item.punctuality.late} · Early ${item.punctuality.early}` : "—"}
                          </td>
                        )}
                        <td className="py-2.5 px-3.5 text-right">
                          {item.completionStatus === "COMPLETE" ? (
                            <span className="inline-flex rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-800">
                              Attendance Complete
                            </span>
                          ) : (
                            <div className="inline-flex flex-col items-end">
                              <span className="inline-flex rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
                                Attendance Incomplete
                              </span>
                              <span className="text-[10px] text-stone-500 mt-0.5">
                                {item.markedWorkingDays}/{item.totalScheduledWorkingDays} days marked
                              </span>
                              {item.unresolvedPunches > 0 && <span className="text-[11px] text-amber-800">
                                {item.unresolvedPunches} unresolved {item.unresolvedPunches === 1 ? "checkout" : "checkouts"}
                              </span>}
                            </div>
                          )}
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

      {/* ========================================================= */}
      {/* MODAL 2: ATTENDANCE AUDIT HISTORY                         */}
      {/* ========================================================= */}
      <Dialog
        open={historyModalOpen}
        onClose={() => setHistoryModalOpen(false)}
        title={`Employee Attendance Audit History(${ formatDate(selectedDate) })`}
      >
        <div className="space-y-3 max-h-96 overflow-y-auto">
          {loadingHistory ? (
            <p className="text-xs text-stone-500 py-4 text-center">
              Loading audit history...
            </p>
          ) : historyError ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50/40 p-3.5">
              <div className="text-xs text-red-800">{historyError}</div>
              <Button
                type="button"
                variant="secondary"
                className="h-8 px-3 text-xs shrink-0"
                onClick={() => void fetchAuditHistory(selectedDate)}
              >
                Retry
              </Button>
            </div>
          ) : historyItems.length === 0 ? (
            <p className="text-xs text-stone-500 py-6 text-center">
              No attendance corrections recorded for this date.
            </p>
          ) : (
            historyItems.map((h: any) => (
              <div
                key={h.id}
                className="p-3 rounded-lg border border-stone-200 bg-stone-50/70 text-xs space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-stone-900">
                    {h.employeeName} ({h.employeeCode})
                  </span>
                  <span className="text-[11px] text-stone-500">
                    {formatDateTime(h.createdAt)}
                  </span>
                </div>
                <div className="text-stone-700">
                  Status: <strong>{h.previousStatus || "None"}</strong> →{" "}
                  <strong className="text-amber-700">{h.newStatus}</strong>
                  {(h.previousOvertimeMinutes > 0 || h.newOvertimeMinutes > 0) && (
                    <span className="ml-2">
                      (OT: {h.previousOvertimeMinutes}m → {h.newOvertimeMinutes}m)
                    </span>
                  )}
                </div>
                <div className="text-stone-600">
                  <strong>Reason:</strong> {h.changeReason}
                </div>
                <div className="text-[11px] text-stone-400">
                  Changed by {h.changedByName || "Administrator"}
                </div>
              </div>
            ))
          )}
        </div>
      </Dialog>

      {/* ========================================================= */}
      {/* MODAL 5: STANDARD PLAN ATTENDANCE DETAILS & MARKING       */}
      {/* ========================================================= */}
      {standardDetailsEmp && (
        <Dialog
          open={Boolean(standardDetailsEmp)}
          onClose={() => setStandardDetailsEmp(null)}
          title={`Attendance Details — ${standardDetailsEmp.fullName}`}
          className="max-w-2xl"
        >
          {legacyAttendanceDetails(standardDetailsEmp)}
        </Dialog>
      )}

      {/* ========================================================= */}
      {/* MODAL 6: ENLARGED ATTENDANCE PHOTO LIGHTBOX               */}
      {/* ========================================================= */}
      {enlargedPhoto && !enlargedPhoto.embedded && (
        <Dialog
          open={Boolean(enlargedPhoto)}
          onClose={() => setEnlargedPhoto(null)}
          title={`${enlargedPhoto.photos[enlargedPhoto.index]?.label ?? "Attendance Photo"} — ${enlargedPhoto.employeeName}`}
          className="max-w-2xl"
        >
          {attendancePhotoContent}
        </Dialog>
      )}
    </div>
  );
}
