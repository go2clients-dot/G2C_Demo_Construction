const DEFAULT_MOVEMENT_THRESHOLD_METERS = 20.0;
const DEFAULT_ACCURACY_THRESHOLD_METERS = 60.0; // Filter coarse / cell-tower fixes
const DEFAULT_REPORTING_INTERVAL_SEC = 300;
const MAX_VALID_SPEED_MPS = 45.0; // ~162 km/h
const MIN_SPEED_FOR_TURN_MPS = 0.8; // ~2.9 km/h - requires active movement to detect a turn
const TURN_HEADING_DELTA_DEGREES = 25.0;
const TURN_MIN_DISTANCE_METERS = 14.0; // Minimum displacement to confirm road turn
const STATIONARY_SPEED_THRESHOLD_MPS = 0.6; // Below 0.6 m/s is stationary

export interface FilterResult {
  shouldSubmit: boolean;
  locationSource: string;
  distanceMeters: number;
  isAnomaly?: boolean;
}

export class MovementFilter {
  private lastRecordedLat: number | null = null;
  private lastRecordedLng: number | null = null;
  private lastRecordedTimeMs: number = 0;
  private lastRecordedHeading: number | null = null;
  private lastReportedAccuracy: number = 15;

  constructor(
    private movementThresholdMeters: number = DEFAULT_MOVEMENT_THRESHOLD_METERS,
    private accuracyThresholdMeters: number = DEFAULT_ACCURACY_THRESHOLD_METERS,
    private reportingIntervalSec: number = DEFAULT_REPORTING_INTERVAL_SEC
  ) {}

  public updateThresholds(
    movementMeters?: number,
    accuracyMeters?: number,
    intervalSec?: number
  ): void {
    if (movementMeters && movementMeters > 0)
      this.movementThresholdMeters = movementMeters;
    if (accuracyMeters && accuracyMeters > 0)
      this.accuracyThresholdMeters = accuracyMeters;
    if (intervalSec && intervalSec > 0)
      this.reportingIntervalSec = intervalSec;
  }

  public evaluateFix(
    lat: number,
    lng: number,
    accuracyMeters: number,
    timestampMs: number,
    sensorSpeedMps?: number | null,
    sensorHeadingDegrees?: number | null
  ): FilterResult {
    // Step 1: Accuracy Filter — reject coarse, cellular triangulation, or degraded fixes
    if (accuracyMeters > this.accuracyThresholdMeters) {
      return {
        shouldSubmit: false,
        locationSource: "POOR_ACCURACY",
        distanceMeters: 0,
      };
    }

    const lastLat = this.lastRecordedLat;
    const lastLng = this.lastRecordedLng;

    // Step 2: First point of session establishes route origin
    if (lastLat === null || lastLng === null) {
      this.recordSuccess(lat, lng, timestampMs, sensorHeadingDegrees ?? null, accuracyMeters);
      return {
        shouldSubmit: true,
        locationSource: "INITIAL_FIX",
        distanceMeters: 0,
      };
    }

    const dist = calculateDistanceMeters(lastLat, lastLng, lat, lng);
    const timeDiffSec =
      this.lastRecordedTimeMs > 0
        ? Math.max(0.2, (timestampMs - this.lastRecordedTimeMs) / 1000)
        : 9999;

    // Step 3: Anomaly & Teleport Filter (> 45 m/s and dist > 150m)
    const calculatedSpeed = timeDiffSec > 0 ? dist / timeDiffSec : 0;
    if (calculatedSpeed > MAX_VALID_SPEED_MPS && dist > 150.0) {
      return {
        shouldSubmit: false,
        locationSource: "VELOCITY_JUMP",
        distanceMeters: dist,
        isAnomaly: true,
      };
    }

    // Step 4: Stationary Drift Suppression (Deadband)
    // GPS noise wanders naturally by 8-15m when sitting still. If displacement is within
    // the uncertainty circle (0.75 * accuracy or 12m) and speed is near zero, it is stationary jitter.
    const effectiveSpeed = typeof sensorSpeedMps === "number" && !isNaN(sensorSpeedMps) && sensorSpeedMps >= 0
      ? sensorSpeedMps
      : calculatedSpeed;
    const stationaryNoiseRadius = Math.max(12.0, Math.min(accuracyMeters, this.lastReportedAccuracy) * 0.75);
    const isStationaryDrift = dist < stationaryNoiseRadius && effectiveSpeed < STATIONARY_SPEED_THRESHOLD_MPS;

    // Step 5: Bearing & Turn Detection
    // Turns can ONLY be detected when the employee is actively travelling (speed >= 0.8 m/s).
    // Resting sensors have random compass drift that must NOT trigger fake turns.
    const effectiveHeading =
      sensorHeadingDegrees ?? calculateBearing(lastLat, lastLng, lat, lng);
    let isTurn = false;
    if (
      !isStationaryDrift &&
      effectiveSpeed >= MIN_SPEED_FOR_TURN_MPS &&
      this.lastRecordedHeading !== null &&
      effectiveHeading !== null &&
      dist >= TURN_MIN_DISTANCE_METERS
    ) {
      const delta = calculateHeadingDelta(
        this.lastRecordedHeading,
        effectiveHeading
      );
      // Driving turns require >= 25 deg at >= 15m; walking turns require >= 35 deg at >= 12m
      const minHeadingDelta = effectiveSpeed >= 3.0 ? TURN_HEADING_DELTA_DEGREES : 35.0;
      if (delta >= minHeadingDelta) {
        isTurn = true;
      }
    }

    // Step 6: Movement Classification
    if (isTurn) {
      this.recordSuccess(lat, lng, timestampMs, effectiveHeading, accuracyMeters);
      return {
        shouldSubmit: true,
        locationSource: "TURN_DETECTED",
        distanceMeters: dist,
      };
    }

    // Vehicle Driving Track (Speed >= 3.5 m/s / ~12.6 km/h, distance >= 20m or 15s interval)
    if (effectiveSpeed >= 3.5 && (dist >= 20.0 || (dist >= 12.0 && timeDiffSec >= 15))) {
      this.recordSuccess(lat, lng, timestampMs, effectiveHeading, accuracyMeters);
      return {
        shouldSubmit: true,
        locationSource: "DRIVING_TRACK",
        distanceMeters: dist,
      };
    }

    // Walking Track (Genuine movement outside stationary noise radius)
    if (!isStationaryDrift && dist >= this.movementThresholdMeters) {
      this.recordSuccess(lat, lng, timestampMs, effectiveHeading, accuracyMeters);
      return {
        shouldSubmit: true,
        locationSource: "WALKING_TRACK",
        distanceMeters: dist,
      };
    }

    // Step 7: Stationary Keepalive (Heartbeat without false distance accumulation)
    // When employee remains still, send periodic heartbeat so dashboard stays informed,
    // but report distanceMeters as 0 to prevent false distance accumulation.
    if (timeDiffSec >= this.reportingIntervalSec) {
      if (isStationaryDrift) {
        // Update time without shifting recorded coordinate anchor to avoid spiderweb route
        this.lastRecordedTimeMs = timestampMs;
        this.lastReportedAccuracy = accuracyMeters;
        return {
          shouldSubmit: true,
          locationSource: "STATIONARY_KEEPALIVE",
          distanceMeters: 0,
        };
      } else {
        this.recordSuccess(lat, lng, timestampMs, effectiveHeading, accuracyMeters);
        return {
          shouldSubmit: true,
          locationSource: "STATIONARY_KEEPALIVE",
          distanceMeters: dist,
        };
      }
    }

    return {
      shouldSubmit: false,
      locationSource: "BELOW_THRESHOLD",
      distanceMeters: dist,
    };
  }

  private recordSuccess(
    lat: number,
    lng: number,
    timeMs: number,
    heading: number | null,
    accuracyMeters: number
  ): void {
    this.lastRecordedLat = lat;
    this.lastRecordedLng = lng;
    this.lastRecordedTimeMs = timeMs;
    this.lastReportedAccuracy = accuracyMeters;
    if (heading !== null) {
      this.lastRecordedHeading = heading;
    }
  }
}

export function calculateDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000; // Earth radius in meters
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function calculateBearing(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(deltaLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(deltaLambda);
  const theta = Math.atan2(y, x);
  return ((theta * 180) / Math.PI + 360) % 360;
}

export function calculateHeadingDelta(h1: number, h2: number): number {
  const diff = Math.abs(h1 - h2) % 360;
  return diff > 180 ? 360 - diff : diff;
}
