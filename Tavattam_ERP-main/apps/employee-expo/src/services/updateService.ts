import * as Updates from "expo-updates";

export type UpdateState = "checking" | "up_to_date" | "downloading" | "ready" | "unavailable" | "failed" | "disabled" | "deferred";
export interface UpdateCheckResult { state: UpdateState; updated: boolean; message?: string; error?: string; }

const UPDATE_CHECK_TIMEOUT_MS = 5000;
const UPDATE_DOWNLOAD_TIMEOUT_MS = 10_000;
const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const UPDATE_RETRY_INTERVAL_MS = 30 * 1000;
let inFlight: Promise<UpdateCheckResult> | undefined;
let lastAttemptAt = 0;
let nextAttemptAt = 0;
let pendingUpdate = false;
let lastResult: UpdateCheckResult | undefined;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, errorMsg: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error(errorMsg)), timeoutMs);
    promise.then(resolve, reject).finally(() => { if (timeout) clearTimeout(timeout); });
  });
}

function remember(result: UpdateCheckResult) { lastResult = result; return result; }
export function hasDownloadedUpdate() { return pendingUpdate; }

export async function checkForCompatibleUpdate(force = false): Promise<UpdateCheckResult> {
  if (!Updates.isEnabled) return remember({ state: "disabled", updated: false, message: "Updates disabled in development environment" });
  if (inFlight) return inFlight;
  const now = Date.now();
  if (!force && now < nextAttemptAt) return lastResult ?? { state: "up_to_date", updated: false, message: "Update check deferred" };
  if (!force && now - lastAttemptAt < UPDATE_CHECK_INTERVAL_MS) return lastResult ?? { state: "up_to_date", updated: false, message: "Application is up to date" };

  lastAttemptAt = now;
  inFlight = (async () => {
    try {
      remember({ state: "checking", updated: false, message: "Checking for update" });
      const updateCheck = await withTimeout(Updates.checkForUpdateAsync(), UPDATE_CHECK_TIMEOUT_MS, "Update check timed out");
      if (!updateCheck.isAvailable) {
        nextAttemptAt = Date.now() + UPDATE_CHECK_INTERVAL_MS;
        return remember({ state: "up_to_date", updated: false, message: "Application is up to date" });
      }
      remember({ state: "downloading", updated: false, message: "Downloading application update" });
      const fetchResult = await withTimeout(Updates.fetchUpdateAsync(), UPDATE_DOWNLOAD_TIMEOUT_MS, "Update download timed out");
      if (!fetchResult.isNew) {
        nextAttemptAt = Date.now() + UPDATE_CHECK_INTERVAL_MS;
        return remember({ state: "unavailable", updated: false, message: "No compatible update was loaded" });
      }
      pendingUpdate = true;
      nextAttemptAt = Date.now() + UPDATE_CHECK_INTERVAL_MS;
      return remember({ state: "ready", updated: false, message: "Update ready to apply safely" });
    } catch (error) {
      nextAttemptAt = Date.now() + UPDATE_RETRY_INTERVAL_MS;
      const message = error instanceof Error ? error.message : "Unable to check for updates";
      console.warn("OTA update check skipped or failed:", message);
      return remember({ state: "failed", updated: false, error: message, message: "Unable to check for updates" });
    } finally { inFlight = undefined; }
  })();
  return inFlight;
}

export async function applyDownloadedUpdateIfSafe(safeToReload: boolean): Promise<UpdateCheckResult> {
  if (!pendingUpdate) return lastResult ?? { state: "up_to_date", updated: false, message: "No update is waiting" };
  if (!safeToReload) return remember({ state: "deferred", updated: false, message: "Update will apply when the application is idle" });
  try {
    await Updates.reloadAsync();
    pendingUpdate = false;
    return remember({ state: "ready", updated: true, message: "Update applied" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Update reload failed";
    return remember({ state: "failed", updated: false, error: message, message: "Update could not be applied; continuing with the current version" });
  }
}

/** Backward-compatible startup entry point. It never reloads during a check. */
export function checkAndApplyUpdates() { return checkForCompatibleUpdate(); }

export function resetUpdateServiceForTests() {
  inFlight = undefined; lastAttemptAt = 0; nextAttemptAt = 0; pendingUpdate = false; lastResult = undefined;
}
