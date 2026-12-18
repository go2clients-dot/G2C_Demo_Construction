import type { EmployeeAttendanceCaptureRequirements } from "@tavattam/shared";

export interface LoginRequest {
  email: string;
  password: string;
  portal?: "EMPLOYEE" | "ADMIN" | "CLIENT";
}

export interface LoginResponse {
  csrfToken: string;
  user?: UserProfile;
}

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  role: string;
  employeeId?: string | null;
  employeeCode?: string | null;
  department?: string | null;
  permissions?: string[];
}

export interface MeResponse {
  user: UserProfile;
  csrfToken: string;
}

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  attendanceDate: string;
  status: "PRESENT" | "ABSENT" | "HALF_DAY" | "ON_LEAVE" | string;
  inTime?: string | null;
  outTime?: string | null;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  createdAt?: string | null;
  authorizedLocationName?: string | null;
  authorizedLocationType?: string | null;
  locationType?: string | null;
  gpsLatitude?: number | null;
  gpsLongitude?: number | null;
  gpsAccuracyMeters?: number | null;
}

export interface MyAttendanceResponse {
  hasEmployeeProfile: boolean;
  today?: string;
  employee?: {
    id: string;
    employeeCode: string;
    fullName: string;
    designation?: string;
    department?: string;
  } | null;
  todayAttendance?: AttendanceRecord | null;
  todayRecord?: AttendanceRecord | null;
  activeAttendanceId?: string | null;
  activeOvertimeId?: string | null;
  canStartOvertime?: boolean;
  nextAction?: "CHECK_IN" | "CHECK_OUT" | "START_OT" | "STOP_OT" | null;
  overtimeCaptureRequirements?: EmployeeAttendanceCaptureRequirements;
  captureRequirements?: EmployeeAttendanceCaptureRequirements;
  history?: AttendanceRecord[];
}

export type AttendancePunchAction = "check-in" | "check-out" | "overtime-start" | "overtime-stop";
export type AttendanceLocationMode = EmployeeAttendanceCaptureRequirements["checkInLocation"];
export type AttendancePunchEvidence = Partial<SelfAttendanceRequest> & { attendanceId?: string };
export type AttendanceSelfie = { uri: string; mimeType?: string | null; fileName?: string | null };

export interface SelfAttendanceRequest {
  latitude: number;
  longitude: number;
  accuracy: number;
  observedAt: string;
  remarks?: string;
  photoReference?: string;
  address?: string;
}

export interface SelfAttendanceResponse {
  success: boolean;
  alreadyActive?: boolean;
  activeOvertimeId?: string | null;
  trackingEligible?: boolean;
  attendance?: { id: string };
  record?: AttendanceRecord;
  message?: string;
}

export interface TrackingSession {
  id: string;
  employeeId: string;
  sessionDate: string;
  startedAt: string;
  configuredCutoffAt: string;
  sessionStatus: "ACTIVE" | "COMPLETED" | "EXPIRED" | "FORCE_STOPPED";
  totalDistanceMeters: number;
  pointCount: number;
  lastRecordedAt?: string | null;
}

export interface TrackingSettings {
  isEnabled?: boolean;
  reportingIntervalSeconds?: number;
  movementThresholdMeters?: number;
  accuracyThresholdMeters?: number;
  dailyCutoffTime?: string;
}

export interface ActiveTrackingSessionResponse {
  hasActiveSession: boolean;
  session?: TrackingSession | null;
  settings?: TrackingSettings | null;
}

export interface GpsPointPayload {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  recordedAt: string;
  speedMps?: number | null;
  headingDegrees?: number | null;
  locationSource?: string;
}

export interface SubmitPointsRequest {
  sessionId?: string;
  points: GpsPointPayload[];
}

export interface SubmitPointsResponse {
  success: boolean;
  pointsRecorded: number;
  totalDistanceMeters: number;
  pointCount: number;
  reason?: string;
  sessionId?: string;
}
