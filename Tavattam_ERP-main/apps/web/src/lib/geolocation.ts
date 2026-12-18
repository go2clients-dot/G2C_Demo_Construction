/**
 * Browser geolocation helper used by the Project Create/Edit "Use Current Location"
 * action. Wraps navigator.geolocation.getCurrentPosition with:
 *  - secure-context and Permissions-Policy pre-checks
 *  - a single low-accuracy retry when high-accuracy positioning times out or is unavailable
 *  - specific, user-facing error messages per failure reason
 *  - validation of the returned coordinates and accuracy
 */

export type LocationErrorReason =
  | "PERMISSION_DENIED"
  | "POSITION_UNAVAILABLE"
  | "TIMEOUT"
  | "UNSUPPORTED"
  | "POLICY_BLOCKED"
  | "INSECURE_CONTEXT"
  | "INVALID_COORDINATES";

export const LOCATION_ERROR_MESSAGES: Record<LocationErrorReason, string> = {
  PERMISSION_DENIED:
    "Location access is blocked. Enable location permission for this website in your browser settings and try again.",
  POSITION_UNAVAILABLE:
    "Your device could not determine its current location. Check that location services are enabled.",
  TIMEOUT:
    "Location detection timed out. Please try again or enter coordinates manually.",
  UNSUPPORTED: "Your browser does not support location detection.",
  POLICY_BLOCKED:
    "Location access is restricted by the browser or site configuration.",
  INSECURE_CONTEXT:
    "Location access is restricted by the browser or site configuration. Location detection requires the ERP to be opened over HTTPS (or localhost).",
  INVALID_COORDINATES:
    "The browser returned invalid coordinates. Please try again or enter coordinates manually.",
};

/** Accuracy (meters) above which the administrator is warned that the fix is imprecise. */
export const POOR_ACCURACY_THRESHOLD_METERS = 100;

export const HIGH_ACCURACY_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  timeout: 15000,
  maximumAge: 0,
};

export const LOW_ACCURACY_OPTIONS: PositionOptions = {
  enableHighAccuracy: false,
  timeout: 15000,
  maximumAge: 0,
};

// GeolocationPositionError codes (spec-defined constants).
const PERMISSION_DENIED_CODE = 1;
const POSITION_UNAVAILABLE_CODE = 2;
const TIMEOUT_CODE = 3;

export class LocationDetectionError extends Error {
  readonly reason: LocationErrorReason;
  /** Raw browser error message, kept for diagnostics only. */
  readonly browserMessage?: string;

  constructor(reason: LocationErrorReason, browserMessage?: string) {
    super(LOCATION_ERROR_MESSAGES[reason]);
    this.name = "LocationDetectionError";
    this.reason = reason;
    this.browserMessage = browserMessage;
  }
}

export interface DetectedLocation {
  latitude: number;
  longitude: number;
  /** Reported accuracy radius in meters, or null if the browser did not report a usable value. */
  accuracy: number | null;
  /** True when the high-accuracy attempt failed and the low-accuracy retry succeeded. */
  usedLowAccuracyFallback: boolean;
}

type GeolocationLike = Pick<Geolocation, "getCurrentPosition">;

export interface LocationEnvironment {
  geolocation?: GeolocationLike | null;
  /** window.isSecureContext; undefined when unknown. */
  isSecureContext?: boolean;
  /** Result of the Permissions-Policy check; undefined when the browser cannot report it. */
  policyAllowsGeolocation?: boolean;
}

export function getBrowserLocationEnvironment(): LocationEnvironment {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {};
  }
  const doc = document as Document & {
    permissionsPolicy?: { allowsFeature?: (feature: string) => boolean };
    featurePolicy?: { allowsFeature?: (feature: string) => boolean };
  };
  let policyAllowsGeolocation: boolean | undefined;
  try {
    const policy = doc.permissionsPolicy ?? doc.featurePolicy;
    if (policy && typeof policy.allowsFeature === "function") {
      policyAllowsGeolocation = policy.allowsFeature("geolocation");
    }
  } catch {
    policyAllowsGeolocation = undefined;
  }
  return {
    geolocation: navigator.geolocation ?? null,
    isSecureContext: window.isSecureContext,
    policyAllowsGeolocation,
  };
}

function mapErrorCode(code: number): LocationErrorReason {
  if (code === PERMISSION_DENIED_CODE) return "PERMISSION_DENIED";
  if (code === TIMEOUT_CODE) return "TIMEOUT";
  if (code === POSITION_UNAVAILABLE_CODE) return "POSITION_UNAVAILABLE";
  return "POSITION_UNAVAILABLE";
}

export function validateCoordinates(
  latitude: unknown,
  longitude: unknown,
): boolean {
  if (typeof latitude !== "number" || typeof longitude !== "number") return false;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  if (latitude < -90 || latitude > 90) return false;
  if (longitude < -180 || longitude > 180) return false;
  // (0, 0) "Null Island" is a well-known bogus fix returned by faulty providers.
  if (latitude === 0 && longitude === 0) return false;
  return true;
}

function requestPosition(
  geolocation: GeolocationLike,
  options: PositionOptions,
): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    try {
      geolocation.getCurrentPosition(resolve, reject, options);
    } catch (error) {
      reject(error);
    }
  });
}

function toLocationError(error: unknown): LocationDetectionError {
  if (error instanceof LocationDetectionError) return error;
  if (error && typeof error === "object" && "code" in error) {
    const { code, message } = error as { code: number; message?: string };
    return new LocationDetectionError(mapErrorCode(Number(code)), message);
  }
  return new LocationDetectionError(
    "POSITION_UNAVAILABLE",
    error instanceof Error ? error.message : undefined,
  );
}

function toDetectedLocation(
  position: GeolocationPosition,
  usedLowAccuracyFallback: boolean,
): DetectedLocation {
  const { latitude, longitude, accuracy } = position.coords;
  if (!validateCoordinates(latitude, longitude)) {
    throw new LocationDetectionError("INVALID_COORDINATES");
  }
  return {
    latitude,
    longitude,
    accuracy:
      typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0
        ? accuracy
        : null,
    usedLowAccuracyFallback,
  };
}

/**
 * Detects the device's current location. Tries high accuracy first and retries once with
 * low accuracy only on TIMEOUT / POSITION_UNAVAILABLE. Never retries on permission denial.
 * Rejects with a LocationDetectionError carrying a user-facing message.
 */
export async function detectCurrentLocation(
  env: LocationEnvironment = getBrowserLocationEnvironment(),
): Promise<DetectedLocation> {
  if (!env.geolocation || typeof env.geolocation.getCurrentPosition !== "function") {
    throw new LocationDetectionError("UNSUPPORTED");
  }
  if (env.isSecureContext === false) {
    throw new LocationDetectionError("INSECURE_CONTEXT");
  }
  if (env.policyAllowsGeolocation === false) {
    throw new LocationDetectionError("POLICY_BLOCKED");
  }

  try {
    const position = await requestPosition(env.geolocation, HIGH_ACCURACY_OPTIONS);
    return toDetectedLocation(position, false);
  } catch (firstError) {
    const first = toLocationError(firstError);
    if (first.reason !== "TIMEOUT" && first.reason !== "POSITION_UNAVAILABLE") {
      throw first;
    }
    try {
      const position = await requestPosition(env.geolocation, LOW_ACCURACY_OPTIONS);
      return toDetectedLocation(position, true);
    } catch (secondError) {
      throw toLocationError(secondError);
    }
  }
}

export function isPoorAccuracy(accuracy: number | null): boolean {
  return accuracy === null || accuracy > POOR_ACCURACY_THRESHOLD_METERS;
}
