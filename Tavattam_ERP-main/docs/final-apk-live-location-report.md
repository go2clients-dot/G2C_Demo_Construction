# Final APK Workflow and Automatic Live Location Report

Date: 2026-12-08  
Status: **LOCALLY VERIFIED; NO APK/OTA/DEPLOYMENT EXECUTED**

## APK workflow verification

The existing workflow configuration was reviewed without changing infrastructure:

- `dev` maps to the development API/frontend and `preview` EAS channel.
- `main` maps to production API/frontend and `production` EAS channel.
- Controlled release completion is required before the mobile workflow proceeds.
- Web/API/database-only changes do not set `NATIVE_CHANGED` and therefore do not trigger an APK build.
- Compatible JavaScript-only changes publish OTA to the branch-specific channel.
- Native source, Expo native configuration, native assets, EAS profile, or native dependency changes require an APK path.
- `app.json` version `1.2.2`/versionCode `5` is treated as a native release change and uses the existing preview APK profile.
- Failed validation/release jobs prevent dependent mobile steps through workflow dependencies and release-signal checks.
- The existing concurrency groups and controlled-release signal prevent ordinary duplicate release paths; no workflow was enabled or dispatched.
- Optional and mandatory update logic remains in the existing mobile update services; no minimum production version was raised.

No APK was built merely to verify these decisions.

## Automatic Live Location behavior

The existing polling controller now chooses its next refresh interval from recorded server data:

- **5 seconds** when at least one live employee has a non-stationary recorded fix.
- **15 seconds** when live employees have only stationary recorded fixes.
- **30 seconds** when no live fixes are available or for idle/error recovery.

Additional behavior:

- No overlapping requests; in-flight requests are deduplicated.
- Hidden tabs abort/pause polling; visibility return refreshes immediately.
- Failed requests use bounded 5/10/20/30-second retry backoff.
- Live status continues to use recorded fix/heartbeat freshness and existing stale rules.
- The map instance, selected employee, filters, date, viewport, zoom, playback, and Roads data are preserved.
- Marker positions interpolate for 450ms between successive recorded coordinates; no estimated or artificial GPS positions are created.
- Historical routes continue using existing incremental Roads batching/deduplication.
- Manual Refresh remains available.

## Modified files

- `apps/web/src/components/attendance/liveTrackingModel.ts`
- `apps/web/src/components/attendance/LiveEmployeeTrackingPanel.tsx`
- `apps/web/src/components/attendance/EmployeeTrackingViewer.tsx`
- `apps/web/src/components/attendance/LiveEmployeeTrackingMap.tsx`
- `apps/web/src/components/attendance/liveTrackingModel.test.ts`
- `apps/api/src/services/employee-live-tracking.service.ts`
- `packages/shared/src/index.ts`

## Verification results

- Live Location model suite: 17/17 passed.
- Focused API employee-tracking plus web Live Location tests: 45/45 passed.
- Web TypeScript check: passed.
- API TypeScript check: passed.
- `git diff --check`: passed, with only the existing LF/CRLF normalization warning in `updateService.ts`.

No attendance calculations, payroll, financial logic, database migrations, infrastructure identifiers, device GPS sampling, APK build, OTA publication, or deployment was changed or executed.

