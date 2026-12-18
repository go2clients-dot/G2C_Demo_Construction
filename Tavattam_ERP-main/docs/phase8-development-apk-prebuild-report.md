# Phase P8 — Development APK Pre-build Report

Date: 2026-12-08
Branch: `dev`
Status: **BLOCKED BEFORE APK BUILD**

## Scope

This phase performed read-only pre-build checks for the consolidated development Android APK. No APK build, EAS Update publication, Cloudflare deployment, database operation, commit, push, or production release was performed.

## Checks completed

| Check | Result |
| --- | --- |
| Isolated clean install | Passed. `npm ci --ignore-scripts` completed in `.p8-clean-install`; the working installation was not changed. |
| Dependency resolution | Passed. Expo 52.0.49, React Native 0.76.9, and expo-camera 16.0.18 resolved from the lockfile. |
| Expo config validation | Passed. SDK 52, update URL, preview channel configuration, Android package, version, runtime policy, camera configuration, and permissions resolved successfully. |
| TypeScript | Passed for `@tavattam/web` and `@tavattam/employee-expo`. |
| Targeted regression tests | Passed: 8 files, 48 tests. |
| Existing mobile/API focused checks | Passed from the preceding P7 verification: mobile update/version/tracking checks 20/20 and API mobile-version checks 15/15. |
| Formatting diff check | Passed; Git reported only the existing LF/CRLF normalization warning for `updateService.ts`. |
| Branch | Confirmed `dev`, tracking `origin/dev`. |
| EAS access/history | Read-only access passed. Latest preview Android build is 1.2.1, versionCode 4, runtime 1.2.1, build ID `7e197167-a85a-4383-be10-a245f33d47d4`. |
| Preview OTA history | Read-only access passed. Current preview OTA entries use runtime 1.2.0. No new P8 OTA was published. |
| Physical Android device | Not available. `adb` is not installed in this environment, so no physical install, permission prompt, background tracking, offline recovery, or OTA reload test was performed. |
| Dev backend reachability | The two unauthenticated read-only probes could not complete because the TLS connection closed unexpectedly. No authenticated or mutating request was attempted. |

## Current native release metadata

`apps/employee-expo/app.json` currently declares:

- App name: `Tavattam`
- Version: `1.2.1`
- Android versionCode: `4`
- Runtime policy: `appVersion`
- EAS update check: `NEVER` (the application performs its own controlled checks)
- Android package: `com.tavattam.erp.tracking`
- Preview build profile: internal APK on the `preview` channel

The proposed P8 values of version `1.2.2` and versionCode `5` have not been applied or built.

## Blocking findings

1. **Branding is unresolved.** The native app configuration, login screen, update screens, error screens, tracking notification, location disclosure, and download dialogs still use Tavattam branding. No G2C Construction branding is present in the native app. The requested brief requires this to be reported before building; changing it now would be an unapproved source change.
2. **Physical verification cannot be completed here.** There is no Android device/ADB access. An APK without device verification would not satisfy P8’s physical verification requirement.
3. **Build approval is not present in this turn.** EAS build creation is an external release action and was intentionally not started.
4. **Dev backend probes were inconclusive.** The TLS connection closed before either unauthenticated endpoint returned a response; this is not treated as a passing backend verification.

## Unchanged protections

The resolved Expo configuration contains the existing location, background-location, foreground-service, notification, and camera permissions. The camera/image-picker configuration explicitly disables microphone/audio recording; no `RECORD_AUDIO` permission was resolved. Subscription/runtime logic and existing source changes were not altered during P8.

## Required inputs to continue

Please confirm whether the APK should retain the existing Tavattam branding or whether G2C Construction native branding must be implemented first. To complete P8 after that decision, provide:

- explicit approval to create one EAS development/preview APK;
- an accessible physical Android device with ADB, or a person/device session for install and verification;
- authorized dev test credentials for the required Owner/Employee flows; and
- a reachable dev API environment if the backend probe continues to fail.

Until these are supplied, there is no APK link, EAS build ID for P8, checksum, physical-device result, or deployment status to report.

