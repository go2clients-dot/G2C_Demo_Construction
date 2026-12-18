import type { TrackingGrant } from "../tracking/trackingQueue";
import { apiRequest, ApiResponse } from "./client";
import {
  AttendancePunchAction,
  AttendancePunchEvidence,
  AttendanceSelfie,
  LoginRequest,
  LoginResponse,
  MeResponse,
  MyAttendanceResponse,
  SelfAttendanceRequest,
  SelfAttendanceResponse,
} from "../types/api";

export async function loginApi(
  email: string,
  password: string,
  portal?: "EMPLOYEE" | "ADMIN" | "CLIENT"
): Promise<ApiResponse<LoginResponse>> {
  const body: LoginRequest = { email, password };
  if (portal) {
    body.portal = portal;
  }
  return apiRequest<LoginResponse>("auth/login", {
    method: "POST",
    body,
  });
}

export async function getMeApi(): Promise<ApiResponse<MeResponse>> {
  return apiRequest<MeResponse>("auth/me");
}

export async function getMyAttendanceApi(): Promise<
  ApiResponse<MyAttendanceResponse>
> {
  return apiRequest<MyAttendanceResponse>("employee-attendance/me");
}

export async function markSelfAttendanceApi(
  req: SelfAttendanceRequest
): Promise<ApiResponse<SelfAttendanceResponse>> {
  return apiRequest<SelfAttendanceResponse>("employee-attendance/self", {
    method: "POST",
    body: req,
  });
}

export async function uploadAttendancePhotoApi(
  capture: "check-in" | "check-out",
  photo: { uri: string; mimeType?: string | null; fileName?: string | null },
  attendanceId?: string,
): Promise<ApiResponse<{ reference: string }>> {
  const form = new FormData();
  form.append("capture", capture);
  if (attendanceId) form.append("attendanceId", attendanceId);
  form.append("photo", {
    uri: photo.uri,
    type: photo.mimeType || "image/jpeg",
    name: photo.fileName || `${capture}.jpg`,
  } as any);
  return apiRequest<{ reference: string }>("employee-attendance/attendance-photo", {
    method: "POST",
    body: form,
  });
}

export async function submitAttendanceCaptureApi(
  capture: "check-in" | "check-out",
  req: AttendancePunchEvidence,
  photo?: AttendanceSelfie,
): Promise<ApiResponse<SelfAttendanceResponse>> {
  return sendAttendanceCapture(`employee-attendance/${capture}`, req, photo);
}

export function submitOvertimeCaptureApi(
  action: "start" | "stop",
  req: AttendancePunchEvidence,
  photo?: AttendanceSelfie,
) {
  return sendAttendanceCapture(`employee-attendance/overtime-sessions/${action}`, req, photo);
}

function sendAttendanceCapture(path: string, req: AttendancePunchEvidence, photo?: AttendanceSelfie) {
  if (!photo) return apiRequest<SelfAttendanceResponse>(path, { method: "POST", body: req });
  const form = new FormData();
  for (const [key, value] of Object.entries(req)) {
    if (value !== undefined) form.append(key, String(value));
  }
  form.append("photo", {
    uri: photo.uri, type: photo.mimeType || "image/jpeg", name: photo.fileName || "attendance.jpg",
  } as any);
  return apiRequest<SelfAttendanceResponse>(path, { method: "POST", body: form });
}

export function verifyAttendanceCaptureApi(action: AttendancePunchAction, evidence: AttendancePunchEvidence) {
  return apiRequest<{ verified: boolean; statusLabel: string; authorizedLocationName?: string | null }>(
    `employee-attendance/capture-verification/${action}`, { method: "POST", body: evidence },
  );
}

export async function authorizeAttendanceTrackingApi(attendanceId: string, resume: boolean, sessionId?: string) {
  return apiRequest<{ grant: TrackingGrant | null }>("employee-tracking/mobile/authorize", {
    method: "POST", body: { attendanceId, resume, sessionId, adaptive: true },
  });
}

export async function logoutApi() {
  return apiRequest<void>("auth/logout", { method: "POST" });
}
