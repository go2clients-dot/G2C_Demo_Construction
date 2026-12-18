import type { MiddlewareHandler } from "hono";
import type { AppBindings } from "../types";
import { getMinimumMobileVersionCode } from "../routes/mobile-version";

/**
 * Client Version Enforcement Middleware
 *
 * Rules:
 * 1. Does NOT interfere with web users (requests without Android platform / version code headers).
 * 2. Does NOT substitute or bypass authentication (authentication middleware runs first).
 * 3. Compares integer Android version code against MIN_ANDROID_VERSION_CODE.
 * 4. Returns 426 Upgrade Required if an Android client is below the required minimum version.
 */
export const enforceClientVersion: MiddlewareHandler<AppBindings> = async (
  context,
  next
) => {
  const platformHeader = context.req.header("x-app-platform");
  const versionCodeHeader = context.req.header("x-app-version-code");

  // Non-mobile or web browser requests pass through untouched
  const isAndroidClient =
    platformHeader?.toLowerCase() === "android" || Boolean(versionCodeHeader);

  if (!isAndroidClient) {
    return await next();
  }

  const env = context.env;
  const minVersionCode = await getMinimumMobileVersionCode(env);

  // If minVersionCode is 1 (the initial base version), allow without strict header checking
  if (minVersionCode <= 1) {
    return await next();
  }

  const clientVersionCode = versionCodeHeader
    ? parseInt(versionCodeHeader, 10)
    : NaN;

  if (isNaN(clientVersionCode) || clientVersionCode < minVersionCode) {
    const apkUrl =
      env.ANDROID_APK_DOWNLOAD_URL ||
      `${env.WEB_ORIGIN}/api/mobile/download`;

    return context.json(
      {
        error: {
          code: "UPGRADE_REQUIRED",
          message:
            "A new version of G2C Construction is available. Please update the application to continue.",
          minVersionCode,
          currentVersionCode: isNaN(clientVersionCode) ? null : clientVersionCode,
          downloadUrl: apkUrl,
        },
      },
      426
    );
  }

  return await next();
};
