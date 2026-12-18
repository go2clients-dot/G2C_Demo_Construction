import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import { Camera, Check, CircleAlert, CircleCheck, Loader2, RefreshCw, SwitchCamera } from "lucide-react";
import { EMPLOYEE_ATTENDANCE_MAX_AGE_MS, type EmployeeAttendanceCaptureRequirements } from "@tavattam/shared";
import { api } from "../../lib/api";
import { requestCurrentBrowserGps } from "../../lib/attendanceLocation";
import { reverseGeocodeLocation } from "../../lib/mapLocation";
import { Button } from "../ui";

export type AttendanceCaptureAction = "check-in" | "check-out" | "overtime-start" | "overtime-stop";
type LocationMode = "REQUIRED" | "OPTIONAL" | "OFF";
export function getPunchCaptureRequirements(action: AttendanceCaptureAction, policy?: EmployeeAttendanceCaptureRequirements) {
  const ending = action === "check-out" || action === "overtime-stop";
  return {
    selfie: Boolean(ending ? policy?.checkOutSelfieRequired ?? policy?.selfieRequired : policy?.selfieRequired),
    location: ending ? policy?.checkOutLocation : policy?.checkInLocation,
  };
}

type LocationCheck = {
  status: "fetching" | "verified" | "failed" | "expired";
  position?: GeolocationPosition;
  message?: string;
  improvingAccuracy?: number;
};

interface LocationOptions {
  action: AttendanceCaptureAction;
  mode: LocationMode;
  attendanceId?: string;
  maxAccuracyMeters?: number;
}

function useAttendanceLocation({ action, mode, attendanceId, maxAccuracyMeters }: LocationOptions) {
  const request = useRef<AbortController>();
  const locationGeneration = useRef<AbortController>();
  const [check, setCheck] = useState<LocationCheck>({ status: "fetching" });
  const [address, setAddress] = useState("");

  const refresh = useCallback(async () => {
    if (mode === "OFF") return;
    const controller = new AbortController();
    locationGeneration.current?.abort();
    locationGeneration.current = controller;
    request.current = controller;
    const signal = controller.signal;
    setCheck({ status: "fetching" });
    setAddress("");
    let position: GeolocationPosition | undefined;
    let gpsMessage: string | undefined;
    let verificationTimer: number | undefined;
    try {
      try {
        position = await requestCurrentBrowserGps({
          signal,
          maxAccuracyMeters,
          onProgress: (improvingAccuracy) => setCheck({ status: "fetching", improvingAccuracy }),
        });
      } catch (cause) {
        gpsMessage = cause instanceof Error ? cause.message : "GPS location is unavailable.";
        if (mode === "REQUIRED") throw cause;
      }
      if (signal.aborted) return;
      setCheck({ status: "fetching", position, message: "Verifying Location…" });
      if (position) {
        const { latitude, longitude } = position.coords;
        void reverseGeocodeLocation(latitude, longitude, { signal })
          .then((value) => { if (!signal.aborted) setAddress(value); }).catch(() => {});
      }
      verificationTimer = window.setTimeout(() => {
        setCheck({ status: "failed", position, message: "Location verification timed out. Refresh to try again." });
        controller.abort();
      }, 15_000);
      const verification = await api<{ verified: boolean; statusLabel?: string }>("/employee-attendance/capture-verification/" + action, {
        method: "POST", signal,
        body: JSON.stringify({
          attendanceId, latitude: position?.coords.latitude, longitude: position?.coords.longitude, accuracy: position?.coords.accuracy,
        }),
      });
      if (signal.aborted) return;
      if (!verification.verified) throw new Error(verification.statusLabel || "Location could not be verified.");
      setCheck({ status: "verified", position, message: gpsMessage
        ? `Attendance verified without GPS. ${gpsMessage}` : verification.statusLabel || "Location verified" });
    } catch (cause) {
      if (signal.aborted) return;
      const message = cause instanceof Error ? cause.message : "Location could not be verified. Refresh to try again.";
      setCheck({ status: "failed", position, message: gpsMessage && gpsMessage !== message ? `${gpsMessage} ${message}` : message });
    } finally {
      window.clearTimeout(verificationTimer);
      if (request.current === controller) request.current = undefined;
    }
  }, [action, attendanceId, maxAccuracyMeters, mode]);
  useEffect(() => {
    const start = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(start);
      request.current?.abort();
      request.current = undefined;
      locationGeneration.current?.abort();
    };
  }, [refresh]);

  useEffect(() => {
    if (check.status !== "verified" || !check.position) return;
    const timer = window.setTimeout(() => setCheck({ status: "expired", message: "GPS reading expired. Refresh your location to continue." }),
      Math.max(0, check.position.timestamp + EMPLOYEE_ATTENDANCE_MAX_AGE_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [check]);

  const canConfirm = mode === "OFF" || check.status === "verified";
  const confirmLocation = (submit: (position?: GeolocationPosition, address?: string) => void) => {
    if (!canConfirm || request.current) return;
    if (mode === "OFF") {
      submit();
      return;
    }
    if (check.position && Date.now() - check.position.timestamp >= EMPLOYEE_ATTENDANCE_MAX_AGE_MS) {
      void refresh();
      return;
    }
    locationGeneration.current?.abort();
    submit(check.position, address || undefined);
  };

  return { check, address, refresh, canConfirm, confirmLocation };
}

function AttendanceLocationPanel({ location, busy, compact = false }: {
  location: ReturnType<typeof useAttendanceLocation>;
  busy: boolean;
  compact?: boolean;
}) {
  const { check, address, refresh } = location;
  const current = check.position?.coords;
  const fetching = check.status === "fetching";
  const accepted = check.status === "verified";
  const verified = accepted && (!compact || (current && (
    check.message === "Workplace verified" || check.message === "Within a permitted workplace." ||
    check.message === "Verification passed" || check.message === "Location verified"
  )));
  const StatusIcon = fetching ? Loader2 : verified ? CircleCheck : CircleAlert;
  return <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
    <div className={compact ? "space-y-2" : "flex items-center justify-between gap-2"}>
      <p role="status" className={`flex items-start gap-1.5 text-xs font-semibold ${verified ? "text-emerald-700" : fetching ? "text-slate-600" : accepted ? "text-amber-800" : "text-red-700"}`}>
        {compact && <StatusIcon className={`size-4 shrink-0 ${fetching ? "animate-spin" : ""}`} aria-hidden="true" />}
        <span>{fetching
          ? check.message || (check.improvingAccuracy !== undefined ? `Improving GPS accuracy… ±${Math.round(check.improvingAccuracy)} m` : "Fetching Location…")
          : compact && verified && current ? "Location Verified" : check.message}</span>
      </p>
      {compact && current && <div className="space-y-1 break-words text-sm text-slate-700">
        <p>{address || `${current.latitude.toFixed(6)}, ${current.longitude.toFixed(6)}`}</p>
        <p className="text-xs text-slate-600">GPS accuracy ±{Math.round(current.accuracy)} m</p>
      </div>}
      <Button type="button" variant="secondary" disabled={busy} onClick={() => void refresh()}
        className="h-8 shrink-0 gap-1.5 px-2 text-xs">
        <RefreshCw className={`size-3.5 ${fetching ? "animate-spin" : ""}`} aria-hidden="true" />Refresh Location
      </Button>
    </div>
    {!compact && current && <p className="mt-1 break-words text-xs text-slate-700">
      {address || `${current.latitude.toFixed(6)}, ${current.longitude.toFixed(6)}`} · Accuracy ±{Math.round(current.accuracy)} m
    </p>}
  </div>;
}

const punchDateTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short",
});

export function AttendanceLocationCapture({ busy, error, onSubmit, ...options }: LocationOptions & {
  busy: boolean;
  error: string;
  onSubmit: (position?: GeolocationPosition, address?: string) => void;
}) {
  const location = useAttendanceLocation(options);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <div className="space-y-3">
    {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    <time dateTime={now.toISOString()} className="block text-sm font-medium text-slate-600">{punchDateTime.format(now)}</time>
    <AttendanceLocationPanel location={location} busy={busy} compact />
    <Button type="button" className="w-full" disabled={busy || !location.canConfirm}
      onClick={() => { if (!busy) location.confirmLocation(onSubmit); }}>
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
      {busy ? "Marking Attendance…" : "Mark Attendance"}
    </Button>
  </div>;
}

interface Props extends LocationOptions {
  label: string;
  busy: boolean;
  error: string;
  onClose?: () => void;
  onSubmit: (photo: File, position?: GeolocationPosition, address?: string) => void;
}

export function AttendanceSelfieCapture({ action, label, mode, attendanceId, maxAccuracyMeters, busy, error, onClose, onSubmit }: Props) {
  const location = useAttendanceLocation({ action, mode, attendanceId, maxAccuracyMeters });
  const [photo, setPhoto] = useState<{ file: File; preview: string }>();
  const [cameraState, setCameraState] = useState<"opening" | "ready" | "fallback">("opening");
  const [cameraError, setCameraError] = useState("");
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const video = useRef<HTMLVideoElement>(null);
  const takingPhoto = useRef(false);
  const currentPhoto = useRef<string>();
  useEffect(() => {
    if (photo) return;
    let closed = false;
    let stream: MediaStream | undefined;
    setCameraState("opening");
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState("fallback");
      return;
    }
    const start = window.setTimeout(() => {
      void navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facingMode } }, audio: false }).then((media) => {
        if (closed || !video.current) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = media;
        video.current.srcObject = media;
      }).catch(() => { if (!closed) setCameraState("fallback"); });
    }, 0);
    return () => {
      closed = true;
      window.clearTimeout(start);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [facingMode, photo]);

  useEffect(() => () => { if (currentPhoto.current) URL.revokeObjectURL(currentPhoto.current); }, []);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);

  const savePhoto = (file: File) => {
    if (currentPhoto.current) URL.revokeObjectURL(currentPhoto.current);
    currentPhoto.current = URL.createObjectURL(file);
    setCameraError("");
    setPhoto({ file, preview: currentPhoto.current });
  };

  const takePhoto = () => {
    const source = video.current;
    if (!source?.videoWidth || takingPhoto.current || cameraState !== "ready") return;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1280 / Math.max(source.videoWidth, source.videoHeight));
    canvas.width = Math.round(source.videoWidth * scale);
    canvas.height = Math.round(source.videoHeight * scale);
    const context = canvas.getContext("2d");
    if (!context) { setCameraError("Could not capture the selfie. Try opening the device camera."); setCameraState("fallback"); return; }
    if (facingMode === "user") {
      context.translate(canvas.width, 0);
      context.scale(-1, 1);
    }
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    takingPhoto.current = true;
    canvas.toBlob((blob) => {
      takingPhoto.current = false;
      if (!source.isConnected) return;
      if (blob) savePhoto(new File([blob], "attendance-selfie.jpg", { type: "image/jpeg" }));
      else setCameraError("Could not capture the selfie. Try again.");
    }, "image/jpeg", 0.85);
  };

  const choosePhoto = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) savePhoto(file);
    event.target.value = "";
  };

  const submit = () => {
    if (!busy && photo) location.confirmLocation((position, address) => onSubmit(photo.file, position, address));
  };

  const locationStatus = location.check.status === "verified"
    ? "Location verified"
    : location.check.message || (location.check.improvingAccuracy !== undefined
      ? `Getting location · ±${Math.round(location.check.improvingAccuracy)} m`
      : "Getting your location…");

  const cameraSurface = <div className="fixed inset-0 z-[110] flex h-[100dvh] w-full flex-col overflow-hidden bg-black px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-[calc(1rem+env(safe-area-inset-top))] text-white sm:px-6">
    <div className="relative flex shrink-0 items-center justify-center pb-3">
      {onClose && <button type="button" aria-label="Close attendance camera" onClick={onClose} disabled={busy}
        className="absolute left-0 grid size-10 place-items-center rounded-full text-2xl text-white/85 hover:bg-white/10">×</button>}
      <h2 className="text-center text-lg font-bold">{photo ? "Review Photo" : label}</h2>
    </div>
    {mode !== "OFF" && <div role="status" className={`mx-auto inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ${location.check.status === "verified" ? "bg-emerald-500/20 text-emerald-300" : "bg-white/10 text-white/80"}`}>
      {location.check.status === "verified" ? <CircleCheck className="size-4" aria-hidden="true" /> : <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
      {locationStatus}
    </div>}
    {(error || cameraError) && <p role="alert" className="shrink-0 rounded-lg bg-red-950 px-3 py-2 text-sm text-red-200">{error || cameraError}</p>}
    {photo ? <img src={photo.preview} alt="Attendance selfie" className="min-h-0 w-full flex-1 object-contain" />
      : <div className="relative min-h-0 flex-1 overflow-hidden bg-black text-white">
        <video ref={video} autoPlay muted playsInline aria-label="Front camera preview"
          className={`absolute inset-0 h-full w-full object-contain ${facingMode === "user" ? "-scale-x-100" : ""}`}
          onCanPlay={() => setCameraState((state) => state === "fallback" ? state : "ready")}
          onError={() => setCameraState("fallback")} />
        {cameraState === "ready" ? null
          : cameraState === "opening" ? <p role="status" className="z-10 flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" />Opening camera…</p>
            : <label className="z-10 flex cursor-pointer items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus-within:ring-2 focus-within:ring-blue-400">
              <Camera className="size-4" aria-hidden="true" /> Open Device Camera
              <input type="file" accept="image/*" capture="user" className="sr-only" onChange={choosePhoto} />
            </label>}
      </div>}
    {photo ? <div className="flex w-full shrink-0 justify-between gap-3 pt-3">
      <Button type="button" variant="secondary" disabled={busy} onClick={() => {
        if (currentPhoto.current) URL.revokeObjectURL(currentPhoto.current);
        currentPhoto.current = undefined;
        setPhoto(undefined);
      }} className="h-11 min-w-32">Retake</Button>
      <Button type="button" aria-label={`Confirm ${label}`} disabled={busy || !location.canConfirm} onClick={submit} className="h-11 min-w-32 bg-blue-600 hover:bg-blue-500">
        {busy ? <Loader2 className="size-5 animate-spin" aria-label="Saving attendance" /> : "Use Photo"}
      </Button>
    </div> : cameraState === "ready" && <div className="flex justify-center">
      <button type="button" aria-label="Switch camera" onClick={() => setFacingMode((value) => value === "user" ? "environment" : "user")} className="mr-5 grid size-12 place-items-center rounded-full border border-white/40 bg-white/10 text-white">
        <SwitchCamera className="size-5" aria-hidden="true" />
      </button>
      <button type="button" aria-label="Capture selfie" onClick={takePhoto} className="grid size-20 place-items-center rounded-full border-4 border-white bg-white p-1">
        <span className="size-full rounded-full bg-black" />
      </button>
    </div>}
  </div>;

  return createPortal(cameraSurface, document.body);
}
