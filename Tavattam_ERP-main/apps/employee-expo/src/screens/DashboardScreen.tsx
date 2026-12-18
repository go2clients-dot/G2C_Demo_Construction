import React, { useEffect, useRef, useState, useCallback } from "react";
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  AppState,
  Linking,
  PanResponder,
} from "react-native";
import { AttendanceCamera, attendancePunchLabel, type AttendanceCaptureRequest } from "../components/AttendanceCamera";
import {
  getMyAttendanceApi,
  logoutApi,
  submitAttendanceCaptureApi,
  submitOvertimeCaptureApi,
} from "../api/endpoints";
import {
  clearAuthSession,
} from "../storage/secureStore";
import {
  addTrackingStatusListener, beginNativeAttendanceTracking, endMobileTracking, recoverNativeAttendanceTracking,
  getTrackingStatusDetails, refreshMobileTracking, retryNativeAttendanceTracking, type TrackingStatus, type TrackingStatusDetails,
} from "../tracking/trackingTask";
import { applyDownloadedUpdateIfSafe } from "../services/updateService";
import {
  formatDisplayTime,
} from "../utils/dateUtils";
import type { AttendancePunchAction, AttendancePunchEvidence, AttendanceRecord, AttendanceSelfie, MyAttendanceResponse, UserProfile } from "../types/api";
import type { VersionStatus } from "../services/versionService";
import { prepareLocationPermissions, readLocationReadiness, requirementsFromAttendance, type LocationReadiness, type LocationReadinessRequirements, type ReadinessState } from "../services/locationReadiness";

interface DashboardScreenProps {
  user: UserProfile;
  onLogout: () => void;
  versionStatus?: VersionStatus;
}

const nextPunch = { CHECK_IN: "check-in", CHECK_OUT: "check-out", START_OT: "overtime-start", STOP_OT: "overtime-stop" } as const;

export function DashboardScreen({ user, onLogout, versionStatus }: DashboardScreenProps) {
  const [loading, setLoading] = useState(false);
  const [tracking, setTracking] = useState<TrackingStatus>({ label: "", active: false });
  const [trackingDetails, setTrackingDetails] = useState<TrackingStatusDetails | null>(null);
  const [attendance, setAttendance] = useState<AttendanceRecord | null>(null);
  const [attendancePolicy, setAttendancePolicy] = useState<MyAttendanceResponse | null>(null);
  const [locationRequirements, setLocationRequirements] = useState<LocationReadinessRequirements>({ needsForeground: false, needsPrecise: false, needsBackground: false });
  const [locationReadiness, setLocationReadiness] = useState<LocationReadiness | null>(null);
  const [preparingLocation, setPreparingLocation] = useState(false);
  const [capture, setCapture] = useState<AttendanceCaptureRequest | null>(null);
  const [attendanceMessage, setAttendanceMessage] = useState("");
  const captureOpen = useRef(false);
  const punchPending = useRef(false);
  const locationRequirementsRef = useRef(locationRequirements);

  const refreshLocationReadiness = useCallback(async (requirements = locationRequirements) => {
    const next = await readLocationReadiness(requirements);
    setLocationReadiness(next);
    return next;
  }, [locationRequirements]);

  // Load dashboard data from backend
  const refreshDashboard = useCallback(async () => {
    setLoading(true);
    let readinessRequirements = locationRequirementsRef.current;
    try {
      // 1. Check Attendance Status
      const attRes = await getMyAttendanceApi();
      if (attRes.status === 401) {
        await endMobileTracking(true);
        await clearAuthSession();
        onLogout();
        return;
      }
      if (attRes.ok && attRes.data) {
        const todayRec =
          attRes.data.todayAttendance || attRes.data.todayRecord || null;
        setAttendance(todayRec);
        setAttendancePolicy(attRes.data);
        const nextRequirements = requirementsFromAttendance(attRes.data.captureRequirements, attRes.data.overtimeCaptureRequirements);
        readinessRequirements = nextRequirements;
        locationRequirementsRef.current = nextRequirements;
        setLocationRequirements(nextRequirements);
        setLocationReadiness(await readLocationReadiness(nextRequirements));
        const activeId = attRes.data.activeOvertimeId ?? attRes.data.activeAttendanceId;
        const requirements = attRes.data.activeOvertimeId ? attRes.data.overtimeCaptureRequirements : attRes.data.captureRequirements;
        if (activeId && requirements?.anywhereGps && user.employeeId) {
          if (AppState.currentState === "active") void recoverNativeAttendanceTracking(user.employeeId, activeId).catch(() => undefined);
        } else if (activeId === null || requirements?.anywhereGps === false) {
          await endMobileTracking();
        }
      }

    } catch {
      // Offline fallback
    } finally {
      setLoading(false);
      await refreshLocationReadiness(readinessRequirements);
      const nextTrackingDetails = await getTrackingStatusDetails();
      setTrackingDetails(nextTrackingDetails);
      if (!captureOpen.current && !punchPending.current && nextTrackingDetails.state === "Stopped" && nextTrackingDetails.pendingPoints === 0) {
        void applyDownloadedUpdateIfSafe(true);
      }
    }
  }, [onLogout, refreshLocationReadiness, user.employeeId]);

  useEffect(() => {
    void refreshDashboard();

    // Check permissions and app state on foreground focus
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void refreshDashboard();
      }
    });

    return () => {
      subscription.remove();
    };
  }, [refreshDashboard]);

  const prepareLocation = async () => {
    setPreparingLocation(true);
    try {
      const next = await prepareLocationPermissions(locationRequirements);
      setLocationReadiness(next);
    } finally {
      setPreparingLocation(false);
    }
  };

  useEffect(() => {
    const unsubscribe = addTrackingStatusListener(setTracking);
    const check = () => { if (AppState.currentState === "active") void refreshMobileTracking().finally(async () => setTrackingDetails(await getTrackingStatusDetails())); };
    const timer = setInterval(check, 30_000);
    void getTrackingStatusDetails().then(setTrackingDetails);
    return () => { clearInterval(timer); unsubscribe(); };
  }, []);

  const requirements = attendancePolicy?.captureRequirements;
  const activeAttendanceId = attendancePolicy?.activeAttendanceId;
  const activeOvertimeId = attendancePolicy?.activeOvertimeId;
  const activeTrackingId = activeOvertimeId ?? activeAttendanceId;
  const trackingRequirements = activeOvertimeId ? attendancePolicy?.overtimeCaptureRequirements : requirements;
  const capturePolicy = (action: AttendancePunchAction) => action.startsWith("overtime-") ? attendancePolicy?.overtimeCaptureRequirements : requirements;
  const isWorking = activeAttendanceId === undefined
    ? Boolean(attendance?.checkInTime && !attendance.checkOutTime)
    : Boolean(activeAttendanceId);
  const attendanceStatus = attendance?.status?.replaceAll("_", " ").toLowerCase();

  const refreshTracking = async () => {
    await refreshDashboard();
    const activeRequirements = activeOvertimeId ? attendancePolicy?.overtimeCaptureRequirements : attendancePolicy?.captureRequirements;
    if (activeTrackingId && activeRequirements?.anywhereGps && user.employeeId) {
      await retryNativeAttendanceTracking(user.employeeId, activeTrackingId).catch(() => undefined);
    }
    await refreshMobileTracking().catch(() => undefined);
    setTrackingDetails(await getTrackingStatusDetails());
  };

  const closeCapture = () => {
    captureOpen.current = false;
    setCapture(null);
  };

  const submitPunch = async (request: AttendanceCaptureRequest, evidence: AttendancePunchEvidence, photo?: AttendanceSelfie) => {
    if (punchPending.current) return;
    punchPending.current = true;
    setLoading(true);
    const { action } = request;
    const isStart = action === "check-in" || action === "overtime-start";
    const payload = { ...evidence, attendanceId: request.attendanceId };
    try {
      const response = action === "overtime-start" || action === "overtime-stop"
        ? await submitOvertimeCaptureApi(isStart ? "start" : "stop", payload, photo)
        : await submitAttendanceCaptureApi(action, payload, photo);
      if (!response.ok || !response.data?.success) {
        if (response.status === 401) await refreshDashboard();
        throw new Error(response.error || "Attendance could not be saved. Try again.");
      }
      closeCapture();
      setAttendanceMessage(response.data.message || `${attendancePunchLabel[action]} successful.`);
      if (!isStart) await endMobileTracking().catch(() => undefined);
      const startedId = response.data.activeOvertimeId ?? response.data.attendance?.id;
      if (isStart && (response.data.trackingEligible ?? capturePolicy(action)?.anywhereGps) &&
        startedId && !response.data.alreadyActive && user.employeeId) {
        beginNativeAttendanceTracking(user.employeeId, startedId);
      }
      await refreshDashboard();
    } finally {
      punchPending.current = false;
      setLoading(false);
    }
  };

  const serverAction = attendancePolicy?.nextAction;
  const punchAction: AttendancePunchAction | undefined = serverAction !== undefined
    ? serverAction ? nextPunch[serverAction] : undefined
    : activeOvertimeId ? "overtime-stop"
      : isWorking ? "check-out"
        : attendancePolicy?.canStartOvertime ? "overtime-start"
          : attendancePolicy?.hasEmployeeProfile && !attendance?.checkInTime ? "check-in" : undefined;

  const beginPunch = async () => {
    if (!punchAction || loading || preparingLocation || captureOpen.current || punchPending.current) return;
    const policy = capturePolicy(punchAction);
    const needsLocation = policy?.checkInLocation === "REQUIRED" || policy?.checkOutLocation === "REQUIRED";
    if (needsLocation && !locationReadiness?.ready) {
      setPreparingLocation(true);
      setAttendanceMessage("Allow location access to verify this attendance action.");
      try {
        const next = await prepareLocationPermissions(locationRequirements);
        setLocationReadiness(next);
        if (!next.ready) {
          setAttendanceMessage(next.canOpenSettings
            ? "Location access is required. Retry permission or open device settings to continue."
            : "Location access is required before attendance can start.");
          return;
        }
      } finally {
        setPreparingLocation(false);
      }
    }
    const isStart = punchAction === "check-in" || punchAction === "overtime-start";
    captureOpen.current = true;
    setAttendanceMessage("");
    setCapture({
      action: punchAction,
      attendanceId: punchAction === "overtime-stop" ? activeOvertimeId ?? undefined :
        punchAction === "check-out" ? activeAttendanceId ?? undefined : undefined,
      location: (isStart ? policy?.checkInLocation : policy?.checkOutLocation) ?? "REQUIRED",
      selfie: (isStart ? policy?.selfieRequired : policy?.checkOutSelfieRequired ?? policy?.selfieRequired) !== false,
    });
  };

  const swipePunch = PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => !loading && gesture.dx > 14 && gesture.dx > Math.abs(gesture.dy) * 2,
    onPanResponderRelease: (_, gesture) => { if (gesture.dx >= 44) beginPunch(); },
  });

  const handleLogout = async () => {
    await endMobileTracking(true);
    try {
      await Promise.race([logoutApi(), new Promise((resolve) => setTimeout(resolve, 3000))]);
    } finally {
      await clearAuthSession();
      onLogout();
    }
  };

  const checkInTime = attendance?.checkInTime ?? attendance?.inTime ?? attendance?.createdAt;
  const inTimeFormatted = checkInTime ? formatDisplayTime(checkInTime) : null;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Top Header */}
      <View style={styles.topHeader}>
        <View style={styles.profileCol}>
          <Text style={styles.employeeName}>{user.displayName}</Text>
          <Text style={styles.employeeCode}>
            {user.employeeCode || "EMP"} · {user.role}
          </Text>
        </View>
        <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
          <Text style={styles.logoutBtnText}>Logout</Text>
        </TouchableOpacity>
      </View>

      {versionStatus?.isOptionalUpdate && versionStatus.apkUrl && <NativeUpdateNotice versionStatus={versionStatus} />}

      {locationReadiness && (locationRequirements.needsForeground || locationRequirements.needsBackground) && <LocationReadinessCard
        readiness={locationReadiness}
        preparing={preparingLocation}
        onPrepare={() => void prepareLocation()}
        onRefresh={() => void refreshLocationReadiness()}
        onSettings={() => void Linking.openSettings()}
      />}

      {activeTrackingId && trackingRequirements?.anywhereGps && trackingDetails && <TrackingStatusCard
        details={trackingDetails} readiness={locationReadiness} onRefresh={() => void refreshTracking()} refreshing={loading} />}

      {/* 1. Today's Attendance Card */}
      <View style={styles.card}>
        <Text style={styles.cardHeader}>Today's Attendance</Text>
        <View style={styles.attendanceRow}>
          <View style={styles.attendanceInfo}>
            <Text
              style={[
                styles.attendanceStatusText,
                (isWorking || attendance?.status === "PRESENT" || attendance?.status === "FULL_DAY")
                  ? styles.statusGreen
                  : styles.statusAmber,
              ]}
            >
              {activeOvertimeId ? "On Overtime" : isWorking ? `On Working (IN: ${inTimeFormatted || "Marked"})`
                : attendanceStatus ? attendanceStatus.charAt(0).toUpperCase() + attendanceStatus.slice(1)
                : "Not Marked for Today"}
            </Text>
            <Text style={styles.attendanceSiteText}>
              {attendance?.authorizedLocationName ||
                attendance?.locationType ||
                "No workplace location recorded"}
            </Text>
          </View>

          {punchAction && <View {...swipePunch.panHandlers}>
            <TouchableOpacity accessibilityRole="button" style={styles.markInBtn} onPress={beginPunch} disabled={loading}>
              <Text style={styles.markInBtnText}>{attendancePunchLabel[punchAction]}</Text>
            </TouchableOpacity>
          </View>}
        </View>
        {!!tracking.label && <View style={{ marginTop: 12 }}>
          <Text accessibilityLiveRegion="polite">{tracking.label}</Text>
          {tracking.retry && <TouchableOpacity onPress={() => {
            if (!user.employeeId || !activeTrackingId) return;
            void refreshTracking();
          }}><Text style={{ color: "#0052FF", marginTop: 6 }}>Retry background tracking</Text></TouchableOpacity>}
        </View>}
        {!!attendanceMessage && <Text accessibilityLiveRegion="polite" style={styles.attendanceMessage}>{attendanceMessage}</Text>}
      </View>

      {capture && <AttendanceCamera request={capture} onClose={() => { closeCapture(); void refreshDashboard(); }}
        onConfirm={(evidence, photo) => submitPunch(capture, evidence, photo)} />}
    </ScrollView>
  );
}

function LocationReadinessCard({ readiness, preparing, onPrepare, onRefresh, onSettings }: {
  readiness: LocationReadiness;
  preparing: boolean;
  onPrepare: () => void;
  onRefresh: () => void;
  onSettings: () => void;
}) {
  const status = (label: string, value: ReadinessState) => <View style={styles.readinessRow} key={label}>
    <Text style={styles.readinessLabel}>{label}</Text><Text style={[styles.readinessValue, value === "Ready" && styles.ready, value !== "Ready" && value !== "Not Required" && styles.needsAction]}>{value}</Text>
  </View>;
  return <View style={styles.readinessCard} accessibilityLiveRegion="polite">
    <Text style={styles.cardHeader}>Location readiness</Text>
    <Text style={styles.readinessIntro}>Location is used only for configured attendance verification and authorized live tracking. Granting access does not start tracking.</Text>
    {status("Foreground location", readiness.foreground)}
    {readiness.needsPrecise && status("Precise location", readiness.precise)}
    {readiness.needsBackground && status("Background location", readiness.background)}
    {status("Device location services", readiness.services)}
    {readiness.needsBackground && status("Background operation", readiness.backgroundOperation)}
    {readiness.needsBackground && <Text style={styles.readinessHint}>Live tracking starts only after an eligible attendance session and server authorization. Keep the foreground notification visible during tracking.</Text>}
    {!readiness.ready && readiness.precise === "Settings Required" && <Text style={styles.readinessHint}>Precise location is required for this attendance policy. Use Settings to change Android Location permission from Approximate to Precise.</Text>}
    {!readiness.ready && readiness.needsBackground && readiness.background !== "Ready" && <Text style={styles.readinessHint}>For live tracking, choose “Allow all the time” for location access where Android offers that option, then return to Tavattam and tap Check again.</Text>}
    <View style={styles.readinessActions}>
      {!readiness.ready && <TouchableOpacity accessibilityRole="button" style={styles.prepareBtn} onPress={onPrepare} disabled={preparing}>
        {preparing ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.prepareBtnText}>Enable location</Text>}
      </TouchableOpacity>}
      {readiness.canOpenSettings && <TouchableOpacity accessibilityRole="button" style={styles.settingsBtn} onPress={onSettings}><Text style={styles.settingsBtnText}>Open Settings</Text></TouchableOpacity>}
      <TouchableOpacity accessibilityRole="button" style={styles.refreshBtn} onPress={onRefresh}><Text style={styles.refreshBtnText}>Check again</Text></TouchableOpacity>
    </View>
  </View>;
}

function TrackingStatusCard({ details, readiness, onRefresh, refreshing }: {
  details: TrackingStatusDetails;
  readiness: LocationReadiness | null;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const displayTime = (value?: number) => value ? formatDisplayTime(new Date(value)) : "Not available";
  const interruption = details.interruption === "PERMISSION_DENIED" ? "Background or foreground permission is required."
    : details.interruption === "LOCATION_DISABLED" ? "Device location services are disabled."
    : details.interruption === "STALE" ? "Waiting for a fresh GPS fix."
    : details.interruption === "OFFLINE_QUEUE_FULL" ? "Offline queue is full; older points may have expired."
    : details.interruption === "PROVIDER_INTERRUPTED" ? "The native location provider was interrupted."
    : undefined;
  return <View style={styles.trackingCard} accessibilityLiveRegion="polite">
    <View style={styles.trackingCardHeader}>
      <View><Text style={styles.cardHeader}>Tracking status</Text><Text style={styles.trackingState}>{details.state}</Text></View>
      <TouchableOpacity accessibilityRole="button" style={styles.trackingRefreshBtn} onPress={onRefresh} disabled={refreshing}>
        {refreshing ? <ActivityIndicator color="#0052FF" size="small" /> : <Text style={styles.trackingRefreshText}>Refresh tracking</Text>}
      </TouchableOpacity>
    </View>
    <View style={styles.trackingGrid}>
      <Text style={styles.trackingLabel}>Foreground permission</Text><Text style={styles.trackingValue}>{readiness?.foreground ?? "Checking"}</Text>
      <Text style={styles.trackingLabel}>Background permission</Text><Text style={styles.trackingValue}>{readiness?.background ?? "Checking"}</Text>
      <Text style={styles.trackingLabel}>Device GPS</Text><Text style={styles.trackingValue}>{readiness?.services ?? "Checking"}</Text>
      <Text style={styles.trackingLabel}>Last captured</Text><Text style={styles.trackingValue}>{displayTime(details.lastCapturedAt)}</Text>
      <Text style={styles.trackingLabel}>Last synchronized</Text><Text style={styles.trackingValue}>{displayTime(details.lastSynchronizedAt)}</Text>
      <Text style={styles.trackingLabel}>Queued points</Text><Text style={styles.trackingValue}>{details.pendingPoints}</Text>
    </View>
    {interruption && <Text style={styles.trackingHint}>{interruption}</Text>}
  </View>;
}

function NativeUpdateNotice({ versionStatus }: { versionStatus: VersionStatus }) {
  const [visible, setVisible] = useState(true);
  if (!visible) return null;
  return <View style={styles.updateNotice} accessibilityLiveRegion="polite">
    <View style={styles.updateNoticeCopy}>
      <Text style={styles.updateNoticeTitle}>Application update available</Text>
      <Text style={styles.updateNoticeText}>Version {versionStatus.latestVersionName} (Build {versionStatus.latestVersionCode}) is available. Your current version remains supported.</Text>
    </View>
    <View style={styles.updateNoticeActions}>
      <TouchableOpacity accessibilityRole="button" style={styles.updateLaterButton} onPress={() => setVisible(false)}>
        <Text style={styles.updateLaterText}>Later</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" style={styles.updateNowButton} onPress={() => void Linking.openURL(versionStatus.apkUrl)}>
        <Text style={styles.updateNowText}>Update Now</Text>
      </TouchableOpacity>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F5F5F5",
  },
  content: {
    padding: 20,
    paddingTop: 48,
  },
  topHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 20,
  },
  profileCol: {
    flex: 1,
  },
  employeeName: {
    fontSize: 22,
    fontWeight: "600",
    color: "#0F172A",
    letterSpacing: -0.2,
  },
  employeeCode: {
    fontSize: 12,
    color: "#64748B",
    marginTop: 2,
    fontWeight: "500",
  },
  logoutBtn: {
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: "#FFFFFF",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.02,
    shadowRadius: 2,
    elevation: 1,
  },
  logoutBtnText: {
    fontSize: 12,
    fontWeight: "500",
    color: "#475569",
  },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    marginBottom: 14,
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  cardHeader: {
    fontSize: 13,
    fontWeight: "500",
    color: "#64748B",
    textTransform: "uppercase",
    letterSpacing: 0.3,
    marginBottom: 12,
  },
  attendanceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  attendanceInfo: {
    flex: 1,
  },
  attendanceStatusText: {
    fontSize: 15,
    fontWeight: "600",
  },
  statusGreen: {
    color: "#16A34A",
  },
  statusAmber: {
    color: "#D97706",
  },
  attendanceMessage: { color: "#087858", marginTop: 12, fontSize: 13, fontWeight: "600" },
  attendanceSiteText: {
    fontSize: 12,
    color: "#94A3B8",
    marginTop: 3,
  },
  markInBtn: {
    backgroundColor: "#0052FF",
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 12,
    marginLeft: 10,
    shadowColor: "#0052FF",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  markInBtnText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "500",
  },
  statusBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    marginBottom: 14,
  },
  statusBadgeLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  metricsGrid: {
    flexDirection: "row",
    marginTop: 8,
  },
  metricItem: {
    flex: 1,
  },
  metricLabel: {
    fontSize: 12,
    color: "#94A3B8",
    marginBottom: 2,
    fontWeight: "400",
  },
  metricValue: {
    fontSize: 16,
    fontWeight: "600",
    color: "#0F172A",
  },
  metricValueSub: {
    fontSize: 13,
    fontWeight: "500",
    color: "#334155",
  },
  accuracyPillText: {
    fontSize: 11,
    fontWeight: "500",
    color: "#0052FF",
    marginTop: 2,
  },
  warningBanner: {
    backgroundColor: "#FFFBEB",
    borderColor: "#FCD34D",
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
  },
  warningBannerTitle: {
    fontSize: 13,
    fontWeight: "600",
    color: "#92400E",
    marginBottom: 3,
  },
  warningBannerText: {
    fontSize: 12,
    color: "#B45309",
    lineHeight: 18,
  },
  readinessCard: { backgroundColor: "#FFFFFF", borderRadius: 16, padding: 16, borderWidth: 1, borderColor: "#C8D9F2", marginBottom: 14 },
  readinessIntro: { color: "#52647B", fontSize: 12, lineHeight: 18, marginBottom: 10 },
  readinessRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 5 },
  readinessLabel: { color: "#52647B", fontSize: 12 },
  readinessValue: { color: "#754609", fontSize: 12, fontWeight: "700" },
  ready: { color: "#087858" },
  needsAction: { color: "#A46211" },
  readinessHint: { color: "#52647B", fontSize: 11, lineHeight: 16, marginTop: 8 },
  readinessActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  trackingCard: {
    backgroundColor: "#FFFFFF", borderRadius: 14, padding: 16, marginBottom: 16,
    borderWidth: 1, borderColor: "#DBEAFE",
  },
  trackingCardHeader: {
    flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12, marginBottom: 12,
  },
  trackingState: { color: "#0052FF", fontSize: 15, fontWeight: "700", marginTop: 3 },
  trackingRefreshBtn: { minHeight: 36, justifyContent: "center", paddingHorizontal: 10, borderRadius: 9, backgroundColor: "#EFF6FF" },
  trackingRefreshText: { color: "#0052FF", fontSize: 12, fontWeight: "700" },
  trackingGrid: { gap: 7 },
  trackingLabel: { color: "#64748B", fontSize: 12 },
  trackingValue: { color: "#0F172A", fontSize: 13, fontWeight: "600", marginTop: -4 },
  trackingHint: { color: "#9A3412", fontSize: 12, lineHeight: 17, marginTop: 10 },
  updateNotice: {
    backgroundColor: "#EFF6FF", borderColor: "#BFDBFE", borderWidth: 1, borderRadius: 14,
    padding: 14, marginBottom: 16, gap: 10,
  },
  updateNoticeCopy: { gap: 4 },
  updateNoticeTitle: { color: "#17243B", fontSize: 14, fontWeight: "700" },
  updateNoticeText: { color: "#475569", fontSize: 12, lineHeight: 17 },
  updateNoticeActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  updateLaterButton: { paddingHorizontal: 10, paddingVertical: 8 },
  updateLaterText: { color: "#475569", fontSize: 12, fontWeight: "700" },
  updateNowButton: { backgroundColor: "#0052FF", borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8 },
  updateNowText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  prepareBtn: { backgroundColor: "#0052FF", borderRadius: 10, minHeight: 40, paddingHorizontal: 14, alignItems: "center", justifyContent: "center" },
  prepareBtnText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  settingsBtn: { borderWidth: 1, borderColor: "#C8D9F2", borderRadius: 10, minHeight: 40, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  settingsBtnText: { color: "#0052CC", fontSize: 12, fontWeight: "700" },
  refreshBtn: {
    height: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.02,
    shadowRadius: 2,
    elevation: 1,
  },
  refreshBtnText: {
    fontSize: 14,
    fontWeight: "500",
    color: "#0052FF",
  },
  versionNote: {
    textAlign: "center",
    fontSize: 11,
    color: "#94A3B8",
    marginTop: 20,
    marginBottom: 10,
  },
});
