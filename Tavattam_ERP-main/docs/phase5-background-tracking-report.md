# Phase P5 — Background Tracking Reliability Report

Date: 2026-12-08  
Scope: local code and mocked verification only. No APK, device, deployment, database, or operational-record changes were made.

## Outcome

The existing native path is structurally independent of the WebView while the background task is registered: Expo TaskManager receives location callbacks, Android uses an Expo foreground service notification, and the task persists its grant, consent, state, and queue in device secure storage. Permission checks are sequential and the task stops when authorization, permission, device location, or the lease is no longer valid.

The prior report of one point over approximately 11 minutes cannot be assigned to a single cause from the available evidence. Plausible causes include an Android provider/OS delivery gap, battery/background restrictions, loss of permission or device location, poor-accuracy rejection, adaptive sampling decisions, network unavailability, or a task interruption. The previous implementation did not leave enough reason-level evidence to distinguish these cases.

This phase adds bounded diagnostics and reason classification. The next physical run can distinguish provider delivery from filtering, adaptive skipping, queueing, upload success/failure, HTTP authorization rejection, permission/location interruption, and queue overflow. Diagnostics contain timestamps, event kinds, counts, queue/batch sizes, and HTTP status only. They do not contain coordinates, employee identifiers, permits, tokens, or response bodies.

## Targeted changes

- `apps/employee-expo/src/tracking/trackingDiagnostics.ts` — bounded 100-entry diagnostic ring buffer with fail-open storage behavior.
- `apps/employee-expo/src/tracking/trackingQueue.ts` — shared rejection classification for stale, duplicate, authorization-window, invalid-coordinate, invalid-accuracy, and other invalid samples. Existing 120-point capacity and 24-hour retention are unchanged.
- `apps/employee-expo/src/tracking/trackingTask.ts` — records provider, filtering, adaptive, queue, sync, authorization, permission, location-service, and provider-interruption events. User status now distinguishes Synchronizing and Offline—points queued. Logout clears the diagnostic trail.
- `apps/employee-expo/src/tracking/trackingDiagnostics.test.ts` — boundedness, privacy shape, and storage-failure coverage.
- `apps/employee-expo/src/tracking/trackingTask.test.ts` — updated expected synchronization state text.

No GPS sampling thresholds, reporting intervals, route/map APIs, attendance/OT rules, server permit rules, or subscription restrictions were changed.

## Queue and recovery assessment

The existing queue is per signed permit, FIFO, bounded to 120 points, removes points older than 24 hours, retains points after offline or non-successful uploads, batches up to 50, and acknowledges only after a successful response. Different permits are not combined. Logout clears queued data; ordinary reopen/retry preserves it. Existing recovery revalidates the stored consent/session against the server and does not create a new session merely because the app was reopened.

The existing code does not promise recovery after an explicit Android force-stop. That remains an OS limitation and is covered as a separate physical-test result.

## Verification

- Employee Expo TypeScript check: passed.
- Mobile tracking, queue, adaptive sampling, and diagnostics tests: 23 passed.
- API employee-tracking worker regression: 1 passed.
- Physical Android verification: not performed in this environment; therefore screen-lock, other-app, battery-policy, walking/vehicle, offline/reconnect, permission-revocation, and force-stop behavior remain unverified.

