import { calculateHaversineDistanceMeters, hasValidGpsCoordinates } from "@tavattam/shared";

const BALANCED_ACQUISITION_MS = 8_000;
const ACCURATE_ACQUISITION_MS = 15_000;
const TARGET_ACCURACY_METERS = 10;
const MAX_PLAUSIBLE_SPEED = 45;

type AcquisitionOptions = {
  signal?: AbortSignal;
  maxAccuracyMeters?: number;
  onProgress?: (accuracyMeters: number) => void;
};

function distanceBetween(a: GeolocationPosition, b: GeolocationPosition) {
  return calculateHaversineDistanceMeters(a.coords.latitude, a.coords.longitude, b.coords.latitude, b.coords.longitude);
}

function uncertaintyBetween(a: GeolocationPosition, b: GeolocationPosition) {
  return a.coords.accuracy + b.coords.accuracy;
}

function consistentFixes(a: GeolocationPosition, b: GeolocationPosition) {
  const elapsedSeconds = (b.timestamp - a.timestamp) / 1000;
  return distanceBetween(a, b) <= uncertaintyBetween(a, b) + MAX_PLAUSIBLE_SPEED * elapsedSeconds;
}

function requestBrowserGpsAttempt({ signal, maxAccuracyMeters, onProgress, enableHighAccuracy, acquisitionMs }: AcquisitionOptions & {
  enableHighAccuracy: boolean;
  acquisitionMs: number;
}): Promise<GeolocationPosition> {
  const target = maxAccuracyMeters && maxAccuracyMeters > 0
    ? Math.min(TARGET_ACCURACY_METERS, maxAccuracyMeters) : TARGET_ACCURACY_METERS;
  return new Promise((resolve, reject) => {
    const geolocation = navigator.geolocation;
    if (!geolocation?.watchPosition) {
      reject(new Error("Location unavailable in this browser. Enable device location and use a secure connection."));
      return;
    }

    const started = Date.now();
    let last: GeolocationPosition | undefined;
    let best: GeolocationPosition | undefined;
    let displaced: GeolocationPosition | undefined;
    let latestTimestamp = -Infinity;
    let sawStaleReading = false;
    let agreed = false;
    let settled = false;
    let watchId: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let providerUnavailable = false;

    const finish = (value: GeolocationPosition | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (watchId !== undefined) geolocation.clearWatch(watchId);
      signal?.removeEventListener("abort", abort);
      if (value instanceof Error) reject(value);
      else resolve(value);
    };
    const abort = () => finish(new DOMException("Location acquisition cancelled.", "AbortError"));
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => {
      if (best && (agreed || !displaced)) finish(best);
      else if (displaced) finish(new Error("GPS readings were unstable. Move to an open area, stay still and refresh."));
      else if (sawStaleReading) finish(new Error("The device returned an old GPS reading. Refresh to request a fresh location."));
      else if (providerUnavailable) finish(new Error("Location unavailable. Turn on device location and refresh."));
      else finish(new Error("GPS request timed out. Move to an open area and refresh."));
    }, acquisitionMs);

    try {
      watchId = geolocation.watchPosition((fix) => {
        if (settled) return;
        if (!Number.isFinite(fix.timestamp) || fix.timestamp < started || fix.timestamp > Date.now()) {
          sawStaleReading = true;
          return;
        }
        if (fix.timestamp <= latestTimestamp) return;
        const { latitude, longitude, accuracy } = fix.coords;
        if (!hasValidGpsCoordinates(latitude, longitude) || !Number.isFinite(accuracy) || accuracy <= 0) return;
        latestTimestamp = fix.timestamp;

        let previous = last;
        if (last && !consistentFixes(last, fix)) {
          // A single jump is unreliable. A second consistent fix can replace a bad initial reading.
          if (!displaced || !consistentFixes(displaced, fix)) {
            displaced = fix;
            return;
          }
          previous = displaced;
          best = displaced;
        }
        agreed = Boolean(last);
        displaced = undefined;
        last = fix;

        // Keep a better earlier observation only while its uncertainty still overlaps the current fix.
        if (!best || accuracy <= best.coords.accuracy || distanceBetween(best, fix) > uncertaintyBetween(best, fix)) {
          best = fix;
        }
        onProgress?.(best.coords.accuracy);
        // The target ends acquisition early. Lower accuracy still goes through the configured server policy.
        if (previous && previous.coords.accuracy <= target && accuracy <= target) {
          finish(best);
        }
      }, (error) => {
        if (error.code === 1) {
          finish(new Error("Location permission denied. Allow location access in your browser and refresh."));
        } else if (error.code === 2) {
          // The provider may recover before the acquisition deadline.
          providerUnavailable = true;
        }
      }, { enableHighAccuracy, maximumAge: 0, timeout: acquisitionMs });
      if (settled) geolocation.clearWatch(watchId);
    } catch {
      finish(new Error("Location unavailable. Turn on device location and refresh."));
    }
  });
}

export async function requestCurrentBrowserGps(options: AcquisitionOptions = {}): Promise<GeolocationPosition> {
  try {
    // Let Chrome use network-assisted positioning first; this is substantially
    // more reliable indoors than starting with a satellite-only request.
    return await requestBrowserGpsAttempt({ ...options, enableHighAccuracy: false, acquisitionMs: BALANCED_ACQUISITION_MS });
  } catch (firstError) {
    if (options.signal?.aborted || (firstError instanceof Error && /permission denied|cancelled/i.test(firstError.message))) throw firstError;
    // If the balanced fix did not meet the configured target, give the OS one
    // bounded high-accuracy retry. No cached position is accepted.
    return requestBrowserGpsAttempt({ ...options, enableHighAccuracy: true, acquisitionMs: ACCURATE_ACQUISITION_MS });
  }
}
