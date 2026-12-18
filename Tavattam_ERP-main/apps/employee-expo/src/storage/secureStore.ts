import * as SecureStore from "expo-secure-store";
import { UserProfile } from "../types/api";

const KEY_SESSION_COOKIE = "tavattam_session_cookie";
const KEY_CSRF_TOKEN = "tavattam_csrf_token";
const KEY_USER_PROFILE = "tavattam_user_profile";
const KEY_ACTIVE_SESSION_ID = "tavattam_active_session_id";
const KEY_CUTOFF_TIME = "tavattam_cutoff_time";
const KEY_LAST_GPS_UPDATE = "tavattam_last_gps_update";

export interface SessionData {
  cookie: string | null;
  csrfToken: string | null;
  user: UserProfile | null;
}

export async function saveAuthSession(
  cookie: string,
  csrfToken: string,
  user?: UserProfile
): Promise<void> {
  await SecureStore.setItemAsync(KEY_SESSION_COOKIE, cookie);
  await SecureStore.setItemAsync(KEY_CSRF_TOKEN, csrfToken);
  if (user) {
    await SecureStore.setItemAsync(KEY_USER_PROFILE, JSON.stringify(user));
  }
}

export async function getAuthSession(): Promise<SessionData> {
  try {
    const cookie = await SecureStore.getItemAsync(KEY_SESSION_COOKIE);
    const csrfToken = await SecureStore.getItemAsync(KEY_CSRF_TOKEN);
    const userJson = await SecureStore.getItemAsync(KEY_USER_PROFILE);
    const user = userJson ? (JSON.parse(userJson) as UserProfile) : null;
    return { cookie, csrfToken, user };
  } catch {
    return { cookie: null, csrfToken: null, user: null };
  }
}

export async function clearAuthSession(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY_SESSION_COOKIE);
  await SecureStore.deleteItemAsync(KEY_CSRF_TOKEN);
  await SecureStore.deleteItemAsync(KEY_USER_PROFILE);
  await SecureStore.deleteItemAsync(KEY_ACTIVE_SESSION_ID);
  await SecureStore.deleteItemAsync(KEY_LAST_GPS_UPDATE);
}

export async function saveActiveTrackingState(
  sessionId: string,
  cutoffTime: string = "22:00"
): Promise<void> {
  await SecureStore.setItemAsync(KEY_ACTIVE_SESSION_ID, sessionId);
  await SecureStore.setItemAsync(KEY_CUTOFF_TIME, cutoffTime);
}

export async function getActiveTrackingState(): Promise<{
  sessionId: string | null;
  cutoffTime: string;
}> {
  try {
    const sessionId = await SecureStore.getItemAsync(KEY_ACTIVE_SESSION_ID);
    const cutoffTime = (await SecureStore.getItemAsync(KEY_CUTOFF_TIME)) || "22:00";
    return { sessionId, cutoffTime };
  } catch {
    return { sessionId: null, cutoffTime: "22:00" };
  }
}

export async function saveLastGpsUpdate(timeDisplay: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_LAST_GPS_UPDATE, timeDisplay);
}

export async function getLastGpsUpdate(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(KEY_LAST_GPS_UPDATE);
  } catch {
    return null;
  }
}

// Accessible to authorized background work after the device's first unlock, without migrating via iCloud.
const trackingOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
export interface TrackingStorage {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
}

export const trackingStorage: TrackingStorage = {
  get: (key: string) => SecureStore.getItemAsync(key, trackingOptions),
  set: (key: string, value: string) => SecureStore.setItemAsync(key, value, trackingOptions),
  remove: (key: string) => SecureStore.deleteItemAsync(key, trackingOptions),
};
