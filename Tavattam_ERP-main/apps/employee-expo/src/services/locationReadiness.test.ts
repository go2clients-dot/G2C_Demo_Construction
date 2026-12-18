import { describe, expect, it, vi } from "vitest";

vi.mock("expo-location", () => ({
  getForegroundPermissionsAsync: async () => ({ granted: false, canAskAgain: true, accuracy: "fine" }),
  requestForegroundPermissionsAsync: async () => ({ granted: true, canAskAgain: true, accuracy: "fine" }),
  getBackgroundPermissionsAsync: async () => ({ granted: false, canAskAgain: true }),
  requestBackgroundPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
  hasServicesEnabledAsync: async () => true,
}));
vi.mock("expo-task-manager", () => ({ isAvailableAsync: async () => true }));
import { prepareLocationPermissions, readLocationReadiness, requirementsFromAttendance, type LocationProvider } from "./locationReadiness";

function provider(overrides: Partial<LocationProvider> = {}): LocationProvider {
  const foreground = { granted: false, canAskAgain: true, accuracy: "fine" } as any;
  const background = { granted: false, canAskAgain: true } as any;
  return {
    getForegroundPermissionsAsync: async () => foreground,
    requestForegroundPermissionsAsync: async () => Object.assign(foreground, { granted: true }),
    getBackgroundPermissionsAsync: async () => background,
    requestBackgroundPermissionsAsync: async () => Object.assign(background, { granted: true }),
    hasServicesEnabledAsync: async () => true,
    isTaskManagerAvailableAsync: async () => true,
    ...overrides,
  };
}

describe("location readiness", () => {
  it("does not require or request location when GPS and tracking are disabled", async () => {
    const requirements = requirementsFromAttendance({ selfieRequired: false, checkInLocation: "OFF", checkOutLocation: "OFF" });
    const result = await readLocationReadiness(requirements, provider());
    expect(result.ready).toBe(true);
    expect(result.foreground).toBe("Not Required");
  });

  it("requests foreground then background permissions only for live tracking", async () => {
    const requests = requirementsFromAttendance({ selfieRequired: false, checkInLocation: "REQUIRED", checkOutLocation: "REQUIRED", anywhereGps: true });
    const foreground = vi.fn(async () => ({ granted: true, canAskAgain: true, accuracy: "fine" } as any));
    const background = vi.fn(async () => ({ granted: true, canAskAgain: true } as any));
    const p = provider({ getForegroundPermissionsAsync: foreground, requestForegroundPermissionsAsync: foreground, getBackgroundPermissionsAsync: background, requestBackgroundPermissionsAsync: background });
    const result = await prepareLocationPermissions(requests, p);
    expect(foreground).toHaveBeenCalled();
    expect(background).toHaveBeenCalled();
    expect(result.ready).toBe(true);
  });

  it("reports approximate location as settings required", async () => {
    const result = await readLocationReadiness(
      { needsForeground: true, needsPrecise: true, needsBackground: false },
      provider({ getForegroundPermissionsAsync: async () => ({ granted: true, canAskAgain: false, accuracy: "coarse" } as any) }),
    );
    expect(result.precise).toBe("Settings Required");
    expect(result.ready).toBe(false);
  });

  it("treats Android reduced accuracy as requiring precise location", async () => {
    const result = await readLocationReadiness(
      { needsForeground: true, needsPrecise: true, needsBackground: false },
      provider({ getForegroundPermissionsAsync: async () => ({ granted: true, canAskAgain: false, accuracy: "reduced" } as any) }),
    );
    expect(result.precise).toBe("Settings Required");
    expect(result.ready).toBe(false);
  });
});
