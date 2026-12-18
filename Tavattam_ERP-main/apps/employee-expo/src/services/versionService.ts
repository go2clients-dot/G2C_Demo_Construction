import Constants from "expo-constants";
import { getBaseApiUrl } from "../api/client";

export interface VersionStatus {
  isMandatoryUpdate: boolean;
  isOptionalUpdate: boolean;
  installedVersionCode: number;
  installedVersionName: string;
  minVersionCode: number;
  latestVersionCode: number;
  latestVersionName: string;
  apkUrl: string;
  releaseNotes?: string;
  error?: string;
}

export function getInstalledVersionInfo(): {
  versionCode: number;
  versionName: string;
} {
  const versionCode =
    Constants.expoConfig?.android?.versionCode ?? 1;
  const versionName =
    Constants.expoConfig?.version ?? "1.0.0";
  return { versionCode, versionName };
}

function verifiedApkUrl(value: unknown) {
  if (typeof value !== "string" || !value) return "";
  try { return new URL(value).protocol === "https:" ? value : ""; }
  catch { return ""; }
}

/**
 * Checks with the ERP API whether the installed APK meets the minimum required version.
 *
 * Rules:
 * 1. Safe offline handling: network errors do not block offline tracking or local usage.
 * 2. Compares integer Android version codes directly.
 * 3. Returns verified download URL from the backend configuration.
 */
export async function checkAppVersionRequirements(): Promise<VersionStatus> {
  const { versionCode, versionName } = getInstalledVersionInfo();
  const defaultStatus: VersionStatus = {
    isMandatoryUpdate: false,
    isOptionalUpdate: false,
    installedVersionCode: versionCode,
    installedVersionName: versionName,
    minVersionCode: 1,
    latestVersionCode: 1,
    latestVersionName: versionName,
    apkUrl: "",
  };

  try {
    const baseUrl = getBaseApiUrl();
    const url = `${baseUrl.replace(/\/$/, "")}/mobile/version?platform=android&versionCode=${versionCode}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-App-Platform": "android",
        "X-App-Version": versionName,
        "X-App-Version-Code": String(versionCode),
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      return defaultStatus;
    }

    const data = await response.json();
    const minVersionCode = Number.isInteger(Number(data.minVersionCode)) && Number(data.minVersionCode) > 0 ? Number(data.minVersionCode) : 1;
    const isMandatory = versionCode < minVersionCode;
    const latestVersionCode = Number.isInteger(Number(data.latestVersionCode)) && Number(data.latestVersionCode) > 0
      ? Number(data.latestVersionCode) : minVersionCode;

    return {
      isMandatoryUpdate: isMandatory,
      isOptionalUpdate: !isMandatory && latestVersionCode > versionCode,
      installedVersionCode: versionCode,
      installedVersionName: versionName,
      minVersionCode,
      latestVersionCode,
      latestVersionName: data.latestVersionName || versionName,
      apkUrl: verifiedApkUrl(data.apkUrl),
      releaseNotes: data.releaseNotes,
    };
  } catch (err: any) {
    // If offline or unreachable, do not trap the user; allow normal startup
    console.warn("Version verification check skipped:", err?.message || err);
    return {
      ...defaultStatus,
      error: err?.message || "Version check unreachable",
    };
  }
}
