# Phase P4 location readiness report

## Previous workflow root cause

The employee app only checked foreground permission and approximate-location state after loading the dashboard. It did not provide a reusable readiness model or employee-facing preparation flow. Background permission checks were embedded in the tracking start path, which runs only after an authorized attendance session, so employees could reach attendance without preparing the native permissions needed for later tracking recovery.

## New workflow

After employee authentication, `/employee-attendance/me` remains the source of truth for the employee’s effective attendance and tracking configuration. The app derives native requirements from the returned capture requirements and then reads native state without starting tracking. The same check runs when the dashboard refreshes, when the app returns to the foreground, and after the employee returns from settings.

The employee-only dashboard now shows a compact Location Readiness section when GPS or live tracking is applicable. It reports only relevant states and provides Enable location, Open Settings, and Check again actions. Granting permission does not start tracking.

Permission requests are sequential:

1. Foreground permission is requested first.
2. Precise-location state is read from the native permission result; approximate access is reported as `Settings Required` when precision is required.
3. Background permission is requested only for live tracking and only after foreground permission is granted.
4. Device location services and task-manager availability are rechecked after requests and app resume.

The preparation service never calls `startLocationUpdatesAsync`. Tracking still starts only through the existing authorized attendance/tracking flow.

## Requirement matrix

| Employee configuration | Foreground | Precise | Background | Tracking start |
|---|---|---|---|---|
| GPS and live tracking disabled | Not required | Not required | Not required | Existing behavior unchanged |
| GPS attendance only | Required | Required only for `REQUIRED` GPS policy | Not required | Existing attendance flow |
| Live tracking enabled | Required | Required where attendance policy requires it | Required after foreground | Existing server authorization and active session only |

## Safety and limitations

- Permission revocation is detected on the next dashboard refresh/app resume.
- Existing active sessions continue through the existing recovery mechanism; no duplicate tracking session is created by readiness checks.
- Missing background permission does not introduce a new attendance rejection rule. The existing server attendance policy remains authoritative.
- The app can detect Expo task-manager availability and foreground-service configuration, but it cannot reliably detect every manufacturer-specific battery restriction using the current native capabilities. The UI therefore gives conservative foreground-notification/background-operation guidance and does not claim battery exemption.
- Physical Android verification is still required for precise-vs-approximate settings, Android background permission settings, manufacturer battery restrictions, and return-from-settings behavior.

## Verification

Simulated/native-provider tests passed:

- GPS and tracking disabled: no location requirement.
- GPS attendance only: foreground-only preparation.
- Live tracking: sequential foreground/background preparation.
- Approximate location: `Settings Required`.
- Existing tracking task suite.
- Existing native bridge suite.
- Mobile TypeScript check.

No APK build, OTA publication, database migration, deployment, or production activation was performed.

## Readiness

Phase P4 is **PARTIALLY READY**. The local preparation workflow and mocked verification are implemented. Physical Android testing and the previously recorded P2/P3 production release blockers remain mandatory before production use.
