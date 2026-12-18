import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import type { EmployeeAttendanceCaptureRequirements } from "@tavattam/shared";

export type ReadinessState = "Ready" | "Permission Required" | "Permission Denied" | "Location Disabled" | "Settings Required" | "Not Required";

export type LocationReadinessRequirements = {
  needsForeground: boolean;
  needsPrecise: boolean;
  needsBackground: boolean;
};

export type LocationReadiness = LocationReadinessRequirements & {
  foreground: ReadinessState;
  precise: ReadinessState;
  background: ReadinessState;
  services: ReadinessState;
  backgroundOperation: ReadinessState;
  canOpenSettings: boolean;
  ready: boolean;
};

type Permission = Awaited<ReturnType<typeof Location.getForegroundPermissionsAsync>>;

export type LocationProvider = {
  getForegroundPermissionsAsync: () => Promise<Permission>;
  requestForegroundPermissionsAsync: () => Promise<Permission>;
  getBackgroundPermissionsAsync: () => Promise<Awaited<ReturnType<typeof Location.getBackgroundPermissionsAsync>>>;
  requestBackgroundPermissionsAsync: () => Promise<Awaited<ReturnType<typeof Location.requestBackgroundPermissionsAsync>>>;
  hasServicesEnabledAsync: () => Promise<boolean>;
  isTaskManagerAvailableAsync: () => Promise<boolean>;
};

const nativeProvider: LocationProvider = {
  getForegroundPermissionsAsync: () => Location.getForegroundPermissionsAsync(),
  requestForegroundPermissionsAsync: () => Location.requestForegroundPermissionsAsync(),
  getBackgroundPermissionsAsync: () => Location.getBackgroundPermissionsAsync(),
  requestBackgroundPermissionsAsync: () => Location.requestBackgroundPermissionsAsync(),
  hasServicesEnabledAsync: () => Location.hasServicesEnabledAsync(),
  isTaskManagerAvailableAsync: async () => typeof TaskManager.isAvailableAsync !== "undefined" ? TaskManager.isAvailableAsync() : false,
};

export function requirementsFromAttendance(
  capture?: EmployeeAttendanceCaptureRequirements,
  overtime?: EmployeeAttendanceCaptureRequirements,
): LocationReadinessRequirements {
  const all = [capture, overtime].filter(Boolean) as EmployeeAttendanceCaptureRequirements[];
  const needsBackground = all.some((value) => value.anywhereGps === true);
  const needsForeground = needsBackground || all.some((value) => value.checkInLocation !== "OFF" || value.checkOutLocation !== "OFF");
  const needsPrecise = all.some((value) => value.checkInLocation === "REQUIRED" || value.checkOutLocation === "REQUIRED");
  return { needsForeground, needsPrecise, needsBackground };
}

function permissionState(permission: Permission, needs: boolean): ReadinessState {
  if (!needs) return "Not Required";
  if (permission.granted) return "Ready";
  return permission.canAskAgain ? "Permission Required" : "Permission Denied";
}

function preciseState(permission: Permission, needs: boolean): ReadinessState {
  if (!needs) return "Not Required";
  if (!permission.granted) return permission.canAskAgain ? "Permission Required" : "Permission Denied";
  const accuracy = String((permission as Permission & { accuracy?: string }).accuracy ?? "").toLowerCase();
  return ["coarse", "reduced"].includes(accuracy) ? "Settings Required" : "Ready";
}

export async function readLocationReadiness(
  requirements: LocationReadinessRequirements,
  provider: LocationProvider = nativeProvider,
): Promise<LocationReadiness> {
  if (!requirements.needsForeground && !requirements.needsBackground) {
    return {
      ...requirements,
      foreground: "Not Required",
      precise: "Not Required",
      background: "Not Required",
      services: "Not Required",
      backgroundOperation: "Not Required",
      canOpenSettings: false,
      ready: true,
    };
  }

  const [foreground, services] = await Promise.all([
    provider.getForegroundPermissionsAsync(),
    provider.hasServicesEnabledAsync(),
  ]);
  const background = requirements.needsBackground ? await provider.getBackgroundPermissionsAsync() : null;
  const taskAvailable = requirements.needsBackground ? await provider.isTaskManagerAvailableAsync() : true;
  const foregroundState = permissionState(foreground, requirements.needsForeground);
  const precise = preciseState(foreground, requirements.needsPrecise);
  const backgroundState = !requirements.needsBackground
    ? "Not Required"
    : !foreground.granted
      ? "Permission Required"
      : permissionState(background!, true);
  const servicesState: ReadinessState = services ? "Ready" : "Location Disabled";
  const backgroundOperation: ReadinessState = !requirements.needsBackground
    ? "Not Required"
    : taskAvailable ? "Ready" : "Settings Required";
  const ready = services && foregroundState === "Ready" && precise === "Ready" && backgroundState === "Ready" && backgroundOperation === "Ready";
  return {
    ...requirements,
    foreground: foregroundState,
    precise,
    background: backgroundState,
    services: servicesState,
    backgroundOperation,
    canOpenSettings: !services || foregroundState !== "Ready" || precise !== "Ready" || backgroundState !== "Ready" || backgroundOperation !== "Ready",
    ready,
  };
}

export async function prepareLocationPermissions(
  requirements: LocationReadinessRequirements,
  provider: LocationProvider = nativeProvider,
): Promise<LocationReadiness> {
  if (!requirements.needsForeground && !requirements.needsBackground) return readLocationReadiness(requirements, provider);
  let foreground = await provider.getForegroundPermissionsAsync();
  if (requirements.needsForeground && !foreground.granted && foreground.canAskAgain) {
    foreground = await provider.requestForegroundPermissionsAsync();
  }
  if (requirements.needsBackground && foreground.granted) {
    const background = await provider.getBackgroundPermissionsAsync();
    if (!background.granted && background.canAskAgain) await provider.requestBackgroundPermissionsAsync();
  }
  // Re-read all native state after requests; Android can return to settings
  // with a different precise/background result than the request response.
  return readLocationReadiness(requirements, provider);
}
