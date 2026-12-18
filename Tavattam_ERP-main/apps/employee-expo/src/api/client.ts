import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { clearAuthSession, getAuthSession, saveAuthSession } from "../storage/secureStore";

export const DEV_API_URL = "https://g2c-demo-construction-api-dev.go2clients.workers.dev/api";
export const PROD_API_URL = "https://demo.go2clients.com/api";

export const DEV_WEB_URL = "https://g2c-demo-construction-dev.go2clients.workers.dev";
export const PROD_WEB_URL = "https://demo.go2clients.com";

export function getBaseWebUrl(): string {
  // 1. Explicit environment variable set at build/bundle time
  if (process.env.EXPO_PUBLIC_WEB_URL) {
    return process.env.EXPO_PUBLIC_WEB_URL;
  }

  // 2. Channel-based resolution from EAS Update / EAS Build
  if (Updates.channel === "production") {
    return PROD_WEB_URL;
  }
  if (Updates.channel === "preview") {
    return DEV_WEB_URL;
  }

  // 3. Fallback based on API URL or app.json extra config
  if (process.env.EXPO_PUBLIC_API_URL) {
    try {
      const url = new URL(process.env.EXPO_PUBLIC_API_URL);
      return url.origin;
    } catch {}
  }

  const extraWebUrl = Constants.expoConfig?.extra?.webUrl;
  if (extraWebUrl) {
    return extraWebUrl;
  }

  const extraApiUrl = Constants.expoConfig?.extra?.apiUrl;
  if (extraApiUrl) {
    try {
      const url = new URL(extraApiUrl);
      return url.origin;
    } catch {}
  }

  return DEV_WEB_URL;
}

export function getBaseApiUrl(): string {
  // 1. Explicit environment variable set at build/bundle time
  if (process.env.EXPO_PUBLIC_API_URL) {
    return process.env.EXPO_PUBLIC_API_URL;
  }

  // 2. Channel-based resolution from EAS Update / EAS Build
  if (Updates.channel === "production") {
    return PROD_API_URL;
  }
  if (Updates.channel === "preview") {
    return DEV_API_URL;
  }

  // 3. Safe fallback: release binaries must never silently use DEV services.
  return __DEV__ ? DEV_API_URL : PROD_API_URL;
}

export interface ApiResponse<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
  isUpgradeRequired?: boolean;
}

export async function apiRequest<T>(
  endpoint: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: any;
    headers?: Record<string, string>;
  } = {}
): Promise<ApiResponse<T>> {
  const baseUrl = getBaseApiUrl();
  const url = `${baseUrl.replace(/\/$/, "")}/${endpoint.replace(/^\//, "")}`;

  const versionCode = Constants.expoConfig?.android?.versionCode ?? 1;
  const versionName = Constants.expoConfig?.version ?? "1.0.0";

  const session = await getAuthSession();
  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-App-Platform": "android",
    "X-App-Version": versionName,
    "X-App-Version-Code": String(versionCode),
    ...(options.headers || {}),
  };

  if (session.cookie) {
    headers["Cookie"] = `tavattam_session=${session.cookie}`;
  }

  if (session.csrfToken) {
    headers["X-CSRF-Token"] = session.csrfToken;
  }

  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  if (options.body && options.method !== "GET" && !isFormData) {
    headers["Content-Type"] = "application/json";
  }

  try {
    const response = await fetch(url, {
      method: options.method || "GET",
      headers,
      body: options.body ? (isFormData ? options.body : JSON.stringify(options.body)) : undefined,
    });

    // Capture the HttpOnly session cookie from authentication responses. The
    // native client cannot read this cookie from JavaScript after the request,
    // so persist it together with the CSRF token returned by /auth/login.
    const setCookie = response.headers.get("set-cookie");
    const sessionCookie = setCookie?.match(/(?:^|,\s*)tavattam_session=([^;]+)/)?.[1]?.trim() || null;

    if (!response.ok) {
      if (response.status === 401 && endpoint.replace(/^\//, "") !== "auth/login") {
        await clearAuthSession();
      }
      let errorMsg = `Request failed (${response.status})`;
      let isUpgradeRequired = response.status === 426;

      try {
        const errJson = await response.json();
        errorMsg = errJson?.error?.message || errJson?.message || errorMsg;
        if (errJson?.error?.code === "UPGRADE_REQUIRED") {
          isUpgradeRequired = true;
        }
      } catch {
        // Fallback to status text
      }

      return {
        ok: false,
        status: response.status,
        data: null,
        error: errorMsg,
        isUpgradeRequired,
      };
    }

    const json = await response.json();
    if (sessionCookie && endpoint.replace(/^\//, "") === "auth/login" && typeof json?.csrfToken === "string") {
      await saveAuthSession(sessionCookie, json.csrfToken, json.user || undefined);
    } else if (sessionCookie && session.csrfToken) {
      await saveAuthSession(sessionCookie, session.csrfToken, session.user || undefined);
    }
    return {
      ok: true,
      status: response.status,
      data: json as T,
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err?.message || "Network request failed. Cannot connect to ERP API.",
    };
  }
}
