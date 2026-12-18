export type CapturedPoint = {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  capturedAt: number;
  speed?: number;
  heading?: number;
  stationaryEvidence?: boolean;
  gapBefore?: boolean;
  vehicleEvidence?: boolean;
};

const STATIONARY_RADIUS_METERS = 24;
const STATIONARY_AFTER_MS = 120_000;
const STATIONARY_CONFIRMATION_MS = 60_000;
const TRAVEL_GAP_MS = 45_000;
const LOCATION_GAP_MS = 90_000;
const MAX_SPEED_METERS_PER_SECOND = 65;
const VEHICLE_EVIDENCE_MS = 60_000;

type Motion = "searching" | "travelling" | "stationary";
export type MotionFix = CapturedPoint & { speed?: number; heading?: number };
export type SamplingState = {
  motion: Motion;
  lastValid: CapturedPoint;
  anchor: CapturedPoint;
  lastRecorded: MotionFix;
  stationarySince: number;
  observations: number;
  lastConfirmationAt?: number;
  lastVehicleMotionAt?: number;
};
export type SamplingRejection = "stale" | "implausible" | "adaptive_skipped";

export function providerInterval(motion?: Motion) {
  if (motion === "travelling") return 1;
  if (motion === "stationary") return 10;
  return 1;
}

function distance(a: CapturedPoint, b: CapturedPoint) {
  const radians = Math.PI / 180;
  const latitude = (b.latitude - a.latitude) * radians;
  const longitude = (b.longitude - a.longitude) * radians;
  const h = Math.sin(latitude / 2) ** 2 +
    Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians) * Math.sin(longitude / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function routePoint({ latitude, longitude, accuracyMeters, capturedAt, speed, heading }: MotionFix): CapturedPoint {
  return {
    latitude,
    longitude,
    accuracyMeters,
    capturedAt,
    ...(speed !== undefined && Number.isFinite(speed) && speed >= 0 ? { speed } : {}),
    ...(heading !== undefined && Number.isFinite(heading) && heading >= 0 ? { heading } : {}),
  };
}

export function sampleLocation(fix: MotionFix, previous?: SamplingState): { state?: SamplingState; point?: CapturedPoint; rejection?: SamplingRejection } {
  if (fix.accuracyMeters > 45) return { state: previous, rejection: "adaptive_skipped" };
  if (previous && fix.capturedAt <= previous.lastValid.capturedAt) {
    return { state: previous, rejection: "stale" };
  }
  if (previous && distance(previous.lastValid, fix) > previous.lastValid.accuracyMeters + fix.accuracyMeters +
      (fix.capturedAt - previous.lastValid.capturedAt) / 1000 * MAX_SPEED_METERS_PER_SECOND) {
    return { state: previous, rejection: "implausible" };
  }

  const point = routePoint(fix);
  const gap = previous && fix.capturedAt - previous.lastValid.capturedAt >
    (previous.motion === "travelling" ? TRAVEL_GAP_MS : LOCATION_GAP_MS);
  if (!previous || gap) {
    return { point: gap ? { ...point, gapBefore: true } : point, state: { motion: "searching", lastValid: point, anchor: point, lastRecorded: fix,
      stationarySince: fix.capturedAt, observations: 1 } };
  }

  const state = { ...previous, lastValid: point };
  const distanceFromAnchor = distance(previous.anchor, fix);
  const uncertainty = previous.anchor.accuracyMeters + fix.accuracyMeters;
  const reliableStationary = fix.accuracyMeters <= 25 && previous.anchor.accuracyMeters <= 25;
  const speed = fix.speed ?? -1;
  const reliableSpeed = speed >= 2 && speed <= MAX_SPEED_METERS_PER_SECOND && fix.accuracyMeters <= 20;
  const moved = distanceFromAnchor > Math.max(reliableSpeed ? 8 : STATIONARY_RADIUS_METERS, uncertainty);
  const headingChange = fix.heading !== undefined && previous.lastRecorded.heading !== undefined
    ? Math.abs(((fix.heading - previous.lastRecorded.heading + 540) % 360) - 180) : 0;
  const turn = reliableSpeed && headingChange >= 30;
  const elapsed = fix.capturedAt - previous.lastRecorded.capturedAt;
  const displacement = distance(previous.lastRecorded, fix);
  const reliableDisplacement = displacement > previous.lastRecorded.accuracyMeters + fix.accuracyMeters;
  const measuredSpeed = displacement / (elapsed / 1000);
  if (reliableSpeed && speed >= 7 && measuredSpeed >= 5 && reliableDisplacement) {
    state.lastVehicleMotionAt = fix.capturedAt;
  }
  const vehicleEvidence = state.lastVehicleMotionAt !== undefined &&
    fix.capturedAt - state.lastVehicleMotionAt <= VEHICLE_EVIDENCE_MS && fix.accuracyMeters <= 20 &&
    (reliableDisplacement || (fix.accuracyMeters <= 10 && displacement >= 3)) && measuredSpeed >= 1;

  if (moved) {
    state.motion = "travelling";
    state.stationarySince = fix.capturedAt;
    state.observations = 1;
    state.anchor = point;
  } else if (reliableStationary && distanceFromAnchor <= STATIONARY_RADIUS_METERS && !reliableSpeed) {
    state.observations++;
    if (state.observations >= 3 && fix.capturedAt - state.stationarySince >= STATIONARY_AFTER_MS) {
      state.motion = "stationary";
      state.lastVehicleMotionAt = undefined;
    }
    if (fix.capturedAt - state.stationarySince >= 30_000 &&
        fix.capturedAt - (state.lastConfirmationAt ?? 0) >= STATIONARY_CONFIRMATION_MS) {
      state.lastConfirmationAt = fix.capturedAt;
      state.lastRecorded = fix;
      return { state, point: { ...point, stationaryEvidence: true } };
    }
  } else {
    if (!reliableSpeed) state.anchor = point;
    state.stationarySince = fix.capturedAt;
    state.observations = 1;
    if (state.motion === "stationary") state.motion = "searching";
  }

  const fast = reliableSpeed && speed >= 16 && measuredSpeed >= 12;
  // Target 1-second (1000 ms) sampling during active movement while suppressing stationary GPS drift.
  const minIntervalMs = fast || turn || vehicleEvidence || reliableSpeed ? 900 : 2_000;
  const minDisplacementMeters = fast ? 5 : turn || vehicleEvidence ? 2 : reliableSpeed ? 2 : 5;
  const genuineStep = (reliableDisplacement && displacement >= minDisplacementMeters) ||
    (fix.accuracyMeters <= 25 && reliableSpeed && displacement >= minDisplacementMeters);
  const recordMotion = (moved || vehicleEvidence || (state.motion === "travelling" && reliableSpeed)) &&
    elapsed >= minIntervalMs &&
    genuineStep;
  if (recordMotion) {
    state.lastRecorded = fix;
    return { state, point: vehicleEvidence ? { ...point, vehicleEvidence: true } : point };
  }
  return { state, rejection: "adaptive_skipped" };
}
