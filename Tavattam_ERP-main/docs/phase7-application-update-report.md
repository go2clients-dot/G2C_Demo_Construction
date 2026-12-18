# Phase P7 — Automatic Application Updates and Native APK Update Experience

Date: 2026-12-08  
Branch: `dev`  
Scope: local implementation and automated verification only. No APK build, OTA publication, deployment, database migration, commit, or push was performed.

## Readiness

**PARTIALLY READY.** The update workflow is implemented and automated tests pass. Physical Android update, rollback, APK installation, signing continuity, and real EAS channel tests remain unverified.

## Previous workflow and confirmed defects

- `app.json` deliberately used `checkAutomatically: "NEVER"`, so Expo did not perform automatic checks.
- `updateService.ts` checked and downloaded an update during startup, then immediately called `Updates.reloadAsync()`.
- That reload could interrupt attendance capture, permission preparation, active native tracking, or pending queue synchronization.
- Update checks had no shared in-flight deduplication or bounded retry schedule.
- The native version service distinguished mandatory minimum version from the latest version, but the employee app did not expose a supported optional APK update state.
- APK URLs were not validated at the mobile boundary for HTTPS before being opened.

## Implemented workflow

### OTA updates

- Startup and authenticated app-return checks use the existing Expo Updates channel/runtime mechanism.
- Checks are deduplicated, bounded to one request chain, throttled to five minutes, and retried after 30 seconds following failure.
- Compatible updates are downloaded but not reloaded immediately.
- A downloaded update is applied only through `applyDownloadedUpdateIfSafe(true)`.
- Reload is deferred while the native tracking session is active, interrupted, waiting for GPS, offline with queued points, synchronizing, or otherwise has pending GPS data.
- A queued update survives ordinary app operation because it is held by Expo Updates and no forced reload occurs.
- Authentication and tracking persistence remain in SecureStore; the existing queue and native task registration are unchanged.

### Native APK updates

- Installed version and Android versionCode continue to come from `expo-constants`, not JavaScript literals.
- The existing `/api/mobile/version` endpoint remains authoritative.
- Optional updates are surfaced once per dashboard session with current/latest version information and `Update Now` / `Later` actions.
- Mandatory updates continue using the existing blocking screen with installed, required, latest, release-note, download, and retry information.
- Only HTTPS APK links are accepted by the mobile version service.
- Minimum version changes remain an explicit server/release decision; a higher latest version is not automatically treated as mandatory.

## Runtime and release safety

- `runtimeVersion.policy: "appVersion"` remains unchanged.
- Expo update URL and EAS preview/production channel separation remain unchanged.
- Native versionCode remains `4`; no native configuration or dependency was changed.
- Existing native-change detection and controlled release workflow remain unchanged and were not enabled or executed in this phase.
- No release is published automatically by this implementation.

## Modified files

- `apps/employee-expo/App.tsx`
- `apps/employee-expo/src/services/updateService.ts`
- `apps/employee-expo/src/services/versionService.ts`
- `apps/employee-expo/src/screens/DashboardScreen.tsx`
- `apps/employee-expo/src/services/updateService.test.ts`
- `apps/employee-expo/src/services/versionService.test.ts`
- `docs/phase7-application-update-report.md`

All existing Phase P2–P6 uncommitted changes were preserved.

## Verification

- Employee Expo TypeScript check: passed.
- OTA/update/version/tracking focused tests: 20 passed.
- Native version API regression tests: 15 passed.
- Expo config validation: passed; runtime policy is `appVersion`, update check policy remains controlled (`NEVER`), and installed Android versionCode is `4`.
- Physical Android update and rollback behavior: not verified.
- Real EAS preview/production channel isolation: not published or physically verified.
- APK signing/install continuity: not verified because APK builds are explicitly out of scope.

## Required physical Android tests

Use a disposable employee account and test attendance records. Verify startup with no update, compatible OTA download without reload, update-ready state during active tracking, deferred reload after checkout, queued GPS synchronization before reload, offline retry, failed download recovery, optional APK Later/Update Now behavior, mandatory APK download/retry, Android installation confirmation, signing/package continuity, versionCode enforcement, authentication/session restoration, queue timestamps, and rollback to the last working compatible bundle. Do not claim these behaviors are verified from mocked providers.
