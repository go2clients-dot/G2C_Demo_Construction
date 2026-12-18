# Phase P6 — Live Location Refresh, Status, and Session Recovery

Date: 2026-12-08  
Branch: `dev`  
Scope: local implementation and automated verification only. No database, deployment, APK, OTA, commit, or push was performed.

## Readiness

**PARTIALLY READY.** The scoped implementation and automated checks pass. Authenticated rendered verification and physical Android verification remain blocked because the local disposable database did not contain an authorized fixture account. The documented repository account `admin@test.local / Password123!` was rejected, and no database reset or account mutation was permitted.

## Implemented behavior

### Live Location management page

- Added a compact Refresh control beside the Live Location heading.
- Reused the existing guarded polling controller; manual refresh cannot overlap an in-flight request and does not create another interval.
- Preserves URL-selected employee/date, search, filters, map viewport key, and playback state.
- Refreshes the overview and signals the selected employee timeline to reload without remounting the playback component.
- Records the actual browser time of the last successful response only from `onData`; failed requests do not update it.
- Displays separate values for dashboard refresh, selected employee location receipt, and tracking heartbeat. It does not claim that dashboard refresh captures a device GPS point.
- Existing 30-second polling and visibility pause behavior remain unchanged.

### Employee tracking status

- Added a compact native status card using persisted session state, native-task running state, queue count, last captured time, last synchronized time, P4 readiness values, and known interruption reasons.
- Status mapping supports `Starting`, `Live`, `Waiting for GPS`, `Offline — Points Queued`, `Synchronizing`, `Permission Required`, `Interrupted`, `Authorization Expired`, and `Stopped` without claiming a live state from attendance alone.
- Refresh Tracking rechecks the current attendance response, existing permissions/readiness, existing authorized session, native task, and eligible queued synchronization. It does not create attendance or tracking sessions.
- Existing checkout, logout, permit validation, queue capacity, retention, GPS sampling, route reconstruction, and Google Roads behavior are preserved.

## Modified files

- `apps/web/src/components/attendance/LiveEmployeeTrackingPanel.tsx`
- `apps/web/src/components/attendance/EmployeeTrackingViewer.tsx`
- `apps/web/src/components/attendance/liveTrackingModel.test.ts`
- `apps/employee-expo/src/tracking/trackingTask.ts`
- `apps/employee-expo/src/screens/DashboardScreen.tsx`
- `docs/phase6-live-location-refresh-report.md`
- `docs/phase6-auth-blocker-desktop.png`
- `docs/phase6-auth-blocker-mobile.png`

Existing Phase P2–P5 uncommitted changes were preserved.

## Verification

- Web TypeScript check: passed.
- Employee Expo TypeScript check: passed.
- Focused web/mobile tracking and readiness tests: 31 passed.
- Refresh overlap/deduplication test: passed.
- Browser target: local `http://localhost:5174` launched successfully.
- Authenticated Live Location render: not completed; local account was rejected.
- Desktop/mobile authenticated screenshots: not available. The captured screenshots show only the login blocker and are not evidence that authenticated modules passed.
- Physical Android testing: not performed.

## Remaining verification

Provide an authorized local Owner/Admin browser session or disposable fixture credentials, then verify the management refresh, selected route/timeline refresh, timestamps, mobile employee status card, permission recovery, offline queue synchronization, checkout/logout guards, and desktop/mobile layouts. No untested authenticated module should be marked passed.
