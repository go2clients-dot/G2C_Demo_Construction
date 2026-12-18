import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Linking, Modal, Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native";
import * as FileSystem from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import { verifyAttendanceCaptureApi } from "../api/endpoints";
import type { AttendanceLocationMode, AttendancePunchAction, AttendancePunchEvidence, AttendanceSelfie } from "../types/api";

export const attendancePunchLabel: Record<AttendancePunchAction, string> = {
  "check-in": "Check In", "check-out": "Check Out", "overtime-start": "Start OT", "overtime-stop": "Stop OT",
};
export interface AttendanceCaptureRequest { action: AttendancePunchAction; attendanceId?: string; location: AttendanceLocationMode; selfie: boolean; }
interface Props { request: AttendanceCaptureRequest; onClose: () => void; onConfirm: (evidence: AttendancePunchEvidence, photo?: AttendanceSelfie) => Promise<void>; }
type LocationState = { status: string; evidence?: AttendancePunchEvidence; accepted?: boolean; place?: string; permissionDenied?: boolean; servicesDisabled?: boolean; };

const confirmationFreshnessMs = 30_000;
const discardPhoto = (photo?: AttendanceSelfie | null) => { if (photo?.uri.startsWith("file://")) void FileSystem.deleteAsync(photo.uri, { idempotent: true }).catch(() => {}); };
function freshEvidence(evidence?: AttendancePunchEvidence) { const observedAt = evidence?.observedAt; if (!observedAt) return false; return Date.now() - Date.parse(observedAt) < confirmationFreshnessMs; }
function validReading(reading: Location.LocationObject) { const { latitude, longitude, accuracy } = reading.coords; return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && Boolean(latitude || longitude) && accuracy !== null && Number.isFinite(accuracy) && accuracy > 0 && Number.isFinite(reading.timestamp); }
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number) { let timer: ReturnType<typeof setTimeout> | undefined; try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("GPS request timed out.")), timeoutMs); })]); } finally { if (timer) clearTimeout(timer); } }
async function acquireCurrentLocation() {
  let lastError: unknown;
  const attempts: Array<{ accuracy: Location.Accuracy; timeoutMs: number }> = [{ accuracy: Location.Accuracy.Balanced, timeoutMs: 10_000 }, { accuracy: Location.Accuracy.High, timeoutMs: 15_000 }];
  for (const [index, attempt] of attempts.entries()) { try { const reading = await withTimeout(Location.getCurrentPositionAsync({ accuracy: attempt.accuracy }), attempt.timeoutMs); if (validReading(reading)) return reading; throw new Error("GPS returned an invalid reading."); } catch (error) { lastError = error; if (index < attempts.length - 1) await new Promise((resolve) => setTimeout(resolve, 700)); } }
  throw new Error(lastError instanceof Error && lastError.message.includes("timed out") ? "GPS is temporarily unavailable. Move to an open area and tap Retry." : "A valid location could not be obtained. Tap Retry and try again.");
}

export function AttendanceCamera({ request, onClose, onConfirm }: Props) {
  const mounted = useRef(true); const currentPhoto = useRef<AttendanceSelfie | null>(null); const submitting = useRef(false); const locationAsked = useRef(false); const cameraOpening = useRef(false);
  const [photo, setPhoto] = useState<AttendanceSelfie | null>(null); const [isSubmitting, setIsSubmitting] = useState(false); const [isOpeningCamera, setIsOpeningCamera] = useState(false); const [error, setError] = useState("");
  const [location, setLocation] = useState<LocationState>({ status: request.location === "OFF" ? "Attendance checks ready" : "Getting your location…" }); const [locationAttempt, setLocationAttempt] = useState(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; discardPhoto(currentPhoto.current); }; }, []);

  const openCamera = useCallback(async () => {
    if (!request.selfie || cameraOpening.current || currentPhoto.current || !mounted.current) return;
    cameraOpening.current = true; setIsOpeningCamera(true); setError("");
    try {
      let permission = await ImagePicker.getCameraPermissionsAsync(); if (!permission.granted && permission.canAskAgain) permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) { setError("Camera access is required to capture the attendance photo. Enable it in device settings and retry."); return; }
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, cameraType: ImagePicker.CameraType.front, allowsEditing: false, quality: 0.8 });
      if (result.canceled || !result.assets?.[0]?.uri) { setError("Camera canceled. Your attendance was not submitted."); return; }
      const asset = result.assets[0]; const next: AttendanceSelfie = { uri: asset.uri, mimeType: asset.mimeType ?? "image/jpeg", fileName: asset.fileName ?? "attendance.jpg" }; currentPhoto.current = next; setPhoto(next);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The device camera could not be opened. Tap Open Camera to retry."); }
    finally { cameraOpening.current = false; if (mounted.current) setIsOpeningCamera(false); }
  }, [request.selfie]);

  const validateLocation = useCallback(async () => {
    if (request.location === "OFF") { const evidence: AttendancePunchEvidence = { attendanceId: request.attendanceId }; const result = await verifyAttendanceCaptureApi(request.action, evidence); if (!result.ok || !result.data?.verified) throw new Error(result.error || "Attendance verification could not be completed."); setLocation({ status: result.data.statusLabel, evidence, accepted: true }); return; }
    let permission = await Location.getForegroundPermissionsAsync();
    if (!permission.granted) { if (permission.canAskAgain && !locationAsked.current) { locationAsked.current = true; permission = await Location.requestForegroundPermissionsAsync(); } if (!permission.granted) throw Object.assign(new Error("Location access is denied. Enable it in device settings and tap Retry."), { permissionDenied: true }); }
    if (!(await Location.hasServicesEnabledAsync())) throw Object.assign(new Error("Device location services are off. Turn them on and tap Retry."), { servicesDisabled: true });
    const reading = await acquireCurrentLocation(); const evidence: AttendancePunchEvidence = { attendanceId: request.attendanceId, latitude: reading.coords.latitude, longitude: reading.coords.longitude, accuracy: reading.coords.accuracy!, observedAt: new Date(reading.timestamp).toISOString() };
    const result = await verifyAttendanceCaptureApi(request.action, evidence); if (!result.ok || !result.data?.verified) throw new Error(result.error || "Attendance location could not be verified.");
    const accepted: LocationState = { status: result.data.statusLabel, evidence, accepted: true, place: result.data.authorizedLocationName ?? undefined }; setLocation(accepted);
    void Location.reverseGeocodeAsync({ latitude: evidence.latitude!, longitude: evidence.longitude! }).then(([address]) => { if (!address || !mounted.current) return; const place = [...new Set([address.street, address.district, address.city].filter(Boolean))].join(", "); if (place) setLocation((previous) => previous.evidence === evidence ? { ...previous, place, evidence: { ...evidence, address: place } } : previous); }).catch(() => {});
  }, [request.action, request.attendanceId, request.location]);

  const runLocation = useCallback(async () => { if (!mounted.current) return; setError(""); setLocation((previous) => ({ ...previous, status: request.location === "OFF" ? "Checking attendance rules…" : "Getting your location…", accepted: false, permissionDenied: false, servicesDisabled: false })); try { await validateLocation(); if (request.selfie && !currentPhoto.current && Platform.OS !== "web") await openCamera(); } catch (cause) { if (!mounted.current) return; const failure = cause as Error & { permissionDenied?: boolean; servicesDisabled?: boolean }; setLocation((previous) => ({ ...previous, status: failure.message || "Location could not be verified.", accepted: false, permissionDenied: failure.permissionDenied, servicesDisabled: failure.servicesDisabled })); } }, [openCamera, request.location, request.selfie, validateLocation]);
  useEffect(() => { void runLocation(); }, [locationAttempt, runLocation]);

  const retake = () => { if (submitting.current) return; discardPhoto(currentPhoto.current); currentPhoto.current = null; setPhoto(null); void openCamera(); };
  const confirm = async () => { if (submitting.current || !location.accepted || (request.selfie && !currentPhoto.current)) return; if (!freshEvidence(location.evidence)) { setError("Your location check expired. Refreshing it before submission…"); discardPhoto(currentPhoto.current); currentPhoto.current = null; setPhoto(null); setLocationAttempt((value) => value + 1); return; } submitting.current = true; setIsSubmitting(true); try { await onConfirm(location.evidence!, currentPhoto.current ?? undefined); } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "Attendance could not be saved. Try again."); } finally { submitting.current = false; if (mounted.current) setIsSubmitting(false); } };

  if (photo) return <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={retake}>
    <SafeAreaView style={styles.reviewScreen}>
      <View style={styles.reviewContent}>
        <Text style={styles.reviewTitle}>Review Photo</Text>
        <View style={styles.locationBadge}><View style={styles.locationDot} /><Text style={styles.locationText}>Location verified</Text></View>
        <Image accessibilityLabel="Captured attendance photo" source={{ uri: photo.uri }} resizeMode="contain" style={styles.photo} />
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}><Pressable accessibilityRole="button" onPress={retake} disabled={isSubmitting} style={styles.secondary}><Text style={styles.secondaryText}>Retake</Text></Pressable><Pressable accessibilityRole="button" onPress={() => void confirm()} disabled={isSubmitting} style={styles.primary}>{isSubmitting ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.primaryText}>Use Photo</Text>}</Pressable></View>
      </View>
    </SafeAreaView>
  </Modal>;
  return <View style={styles.statusPanel} accessibilityLiveRegion="polite">{!location.accepted || isOpeningCamera ? <ActivityIndicator color="#0052FF" /> : null}<Text style={styles.statusTitle}>{location.accepted ? "Location verified" : location.status}</Text>{error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}{location.accepted && request.selfie ? <Pressable accessibilityRole="button" onPress={() => void openCamera()} disabled={isOpeningCamera} style={styles.primary}><Text style={styles.primaryText}>{isOpeningCamera ? "Opening Camera…" : "Open Camera"}</Text></Pressable> : null}{!location.accepted && (location.permissionDenied || location.servicesDisabled) ? <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings()} style={styles.settings}><Text style={styles.settingsText}>Open Settings</Text></Pressable> : null}{!location.accepted && <Pressable accessibilityRole="button" onPress={() => setLocationAttempt((value) => value + 1)} disabled={isOpeningCamera} style={styles.primary}><Text style={styles.primaryText}>Retry</Text></Pressable>}<Pressable accessibilityRole="button" onPress={onClose} disabled={isSubmitting || isOpeningCamera} style={styles.cancel}><Text style={styles.cancelText}>Cancel</Text></Pressable></View>;
}

const styles = StyleSheet.create({ statusPanel: { alignItems: "center", justifyContent: "center", gap: 12, paddingVertical: 24, paddingHorizontal: 20 }, statusTitle: { color: "#17243B", fontSize: 14, fontWeight: "700", textAlign: "center" }, reviewScreen: { flex: 1, backgroundColor: "#000000" }, reviewContent: { flex: 1, alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14 }, reviewTitle: { color: "#FFFFFF", fontSize: 20, fontWeight: "700" }, locationBadge: { flexDirection: "row", alignItems: "center", gap: 7, borderRadius: 18, backgroundColor: "#123D2A", paddingHorizontal: 12, paddingVertical: 6 }, locationDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#45D483" }, locationText: { color: "#A8F0C5", fontSize: 12, fontWeight: "700" }, photo: { flex: 1, width: "100%", backgroundColor: "#000000" }, actions: { width: "100%", flexDirection: "row", justifyContent: "space-between", gap: 12, paddingTop: 4 }, primary: { flex: 1, minHeight: 48, borderRadius: 24, backgroundColor: "#0052FF", alignItems: "center", justifyContent: "center", paddingHorizontal: 18 }, primaryText: { color: "#FFFFFF", fontSize: 14, fontWeight: "700" }, secondary: { flex: 1, minHeight: 48, borderRadius: 24, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center", paddingHorizontal: 18 }, secondaryText: { color: "#17243B", fontSize: 14, fontWeight: "700" }, settings: { minHeight: 40, justifyContent: "center", paddingHorizontal: 12 }, settingsText: { color: "#0052FF", fontSize: 13, fontWeight: "700" }, cancel: { minHeight: 40, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" }, cancelText: { color: "#52647B", fontSize: 13, fontWeight: "600" }, error: { color: "#B42318", fontSize: 13, textAlign: "center", maxWidth: 320 } });
