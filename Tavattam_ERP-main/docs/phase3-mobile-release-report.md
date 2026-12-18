# Phase P3 mobile release verification

## Expo dependency

The reported `expo-camera` failure was caused by an incomplete local workspace installation, not an incompatible SDK declaration. `apps/employee-expo/package.json` and the repository lockfile already declare `expo-camera ~16.0.18`, compatible with Expo SDK 52. The package was absent from `node_modules`, so the Expo plugin and TypeScript resolver failed.

The workspace was repaired with the existing npm package manager. `npm ls` now resolves `expo-camera@16.0.18` and `expo@52.0.49` under the Expo 52-compatible ranges. No Expo SDK upgrade was made.

## Native capability inventory

| Capability | Evidence | Result |
|---|---|---|
| Camera/selfie capture | `expo-camera`, `AttendanceCamera`, CAMERA permission | Present |
| Foreground/precise location | `expo-location`, coarse/fine permissions | Present |
| Background location | location plugin, background permission, iOS location mode | Present |
| Android foreground service | `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, location plugin | Present |
| Persistent tracking notification | `expo-notifications`, notification plugin | Present |
| Image selection | `expo-image-picker` | Present |
| File downloads/sharing | `expo-file-system`, `expo-sharing` | Present |
| Secure storage | `expo-secure-store` | Present |
| Offline GPS queue | tracking storage and queue implementation | Present |
| Background task execution | `expo-task-manager`, registered tracking task | Present |
| OTA updates | `expo-updates`, EAS channels and update URL | Present |

`expo-document-picker` is not required by the current mobile implementation. File/document flows are handled by the WebView and download/sharing services. It was not added speculatively.

Expo config validation originally emitted `RECORD_AUDIO` because `expo-image-picker` defaults its microphone permission to enabled unless explicitly set to false. The image-picker plugin now sets `microphonePermission: false`; public config validation no longer emits `RECORD_AUDIO`.

## Runtime strategy

The existing `runtimeVersion.policy = appVersion` strategy is retained. It is the safest explicit strategy for this app because:

- JavaScript-only changes can be OTA-published only to binaries with the same app version/runtime.
- Native dependency, permission, plugin, manifest, SDK, or native-source changes are classified as APK-required.
- Web-only, API-only, database-only, and unrelated lockfile changes do not require an APK.
- Production APK 1.2.0/versionCode 3 cannot receive an OTA built for runtime 1.2.1. A consolidated replacement APK is required before production JavaScript moves to runtime 1.2.1.

The native bridge no longer reports hardcoded `1.1.0`; it reports `Constants.expoConfig.version` and Android `versionCode`.

## Version reporting

- Development app: version `1.2.1`, versionCode `4`.
- Existing production APK: version `1.2.0`, versionCode `3`.
- Development API fallback metadata: `1.2.1` / `4`.
- Production API fallback metadata: `1.2.0` / `3`.
- Mobile API request headers and mandatory-update checks use the authoritative Expo config values.

The R2-published mobile metadata remains authoritative when available.

## Native change detection

`scripts/detect-mobile-native-change.mjs` classifies only evidence that can affect the native binary: native source, Expo config plugins, native assets, EAS build profiles, native app configuration fields, native dependency manifest changes, and lockfile changes involving native packages. Shared JavaScript and unrelated lockfile changes are not automatically treated as native.

The unsafe `force_ota` override was removed. Native-incompatible changes cannot be forced into an OTA path.

## Environment isolation

- EAS `preview` channel maps to the `dev` API/web endpoints.
- EAS `production` channel maps to the production API/web endpoints.
- CI requires `dev` for preview and `main` for production.
- Mobile publication requires a successful controlled Phase P2 release for the exact commit.
- Development and production use the same Android package identifier, `com.tavattam.erp.tracking`; installing one APK can replace the other. The identifier was not changed because that would require an explicitly approved product/install migration.

## Verification status

Passed locally:

- Mobile TypeScript check.
- Expo public configuration validation.
- Expo dependency resolution for all implemented capabilities.
- Native change detector dry runs for native and non-native historical changes.
- Native bridge version-reporting test.

Not performed by policy:

- APK build.
- EAS OTA publication.
- Deployment.
- Production release automation.

## Readiness

Phase P3 is **PARTIALLY READY**. Local dependency, configuration, runtime, version-reporting, and native-change safety corrections are complete. Remaining blockers are the mandatory Phase P2 production verification items, the one-time consolidated production APK replacement for runtime 1.2.1, and manual Cloudflare/EAS release-channel confirmation.
