# Phase P8A — Branding and Development Connectivity Report

Date: 2026-12-08  
Branch: `dev`  
Status: **READY FOR CONFIGURATION REVIEW; APK BUILD STILL BLOCKED**

## Branding corrections applied locally

Customer-facing defaults now use the exact product name **G2C Construction** in:

- web document title, metadata, error fallback, login, reset-password, sidebar fallback, and company-branding defaults;
- client portal payment/project messaging, report export filenames, and payroll payslip footer/filename defaults;
- browser attendance location disclosure;
- native app display name, login/error/update screens, download dialogs, location permission explanations, tracking notification, and tracking disclosure;
- API update-required messages, mobile release notes, payment recipient labels, password-reset email copy, and default payroll/report branding;
- API company-branding defaults and the affected company-branding test fixture.

Configured company branding remains dynamic. Existing customer company names stored in the database are not overwritten; reports and financial documents continue to use configured branding when present.

## Logo and asset status

The existing native assets are construction imagery used by the current icon, adaptive icon, splash, and notification icon. They contain no G2C Construction wordmark and there is no repository metadata identifying them as an approved G2C logo. No new official logo was invented or substituted.

Remaining asset needed for a fully approved brand package: an approved G2C Construction logo/wordmark set, including launcher-safe foreground artwork, splash artwork, notification artwork, and web logo artwork if the existing construction mark is not approved for reuse.

## Preserved infrastructure

The following were intentionally unchanged:

- Android package and iOS bundle identifiers: `com.tavattam.erp.tracking`;
- Expo slug, EAS project ID, owner, update URL, preview channel, signing configuration, and update channel behavior;
- development/production API and web domains, Cloudflare Worker bindings, D1/R2 identifiers, authentication/storage keys, migration files, and internal event/bridge identifiers.

## Development connectivity findings

DNS resolution succeeds for both development and production Worker hostnames and returns Cloudflare addresses. Node.js HTTPS fetch with normal certificate verification succeeds:

- development frontend: HTTP 200;
- `/api/mobile/version`: HTTP 200, currently reports latest versionCode 4/version 1.2.1 because the new release has not been deployed;
- `/api/auth/me`: HTTP 401 `AUTH_REQUIRED`, which confirms the API is reachable and enforcing authentication.

The earlier PowerShell request failure was local connectivity, not a Worker or certificate failure. The environment exposes `HTTP_PROXY`, `HTTPS_PROXY`, and `ALL_PROXY` as `http://127.0.0.1:9`; the proxy refuses the connection. `curl` with that proxy fails before TLS. A direct curl attempt also encountered a local Windows Schannel credential error. Node.js, which does not use that broken proxy in this environment, completed the TLS handshake and verified the HTTPS endpoints. TLS verification was not disabled and HTTP was not used.

## Development backend compatibility

The P2–P7 API changes relevant to the APK include attendance configuration/authorization, location readiness and tracking/recovery, live tracking refresh, mobile version metadata, maintenance handling, and release-control support. They are present in the working tree but have not been deployed during P8A.

Safe development deployment procedure, when separately approved:

1. Confirm `dev` and verify the dev resource mapping with `scripts/verify-deployment-config.mjs`.
2. Run the existing isolated migration and affected regression checks; do not modify production or historical migrations.
3. Use `scripts/release-orchestrator.mjs` for the dev release so backup, migration-ledger verification, maintenance gating, API deployment, API health check, frontend deployment, and frontend health check remain controlled.
4. Confirm the dev API exposes attendance configuration, tracking authorization/recovery, live refresh, mobile version metadata, APK metadata, and maintenance responses.
5. Build the APK only after the backend and frontend checks pass; do not publish an OTA update as part of this phase.

Direct Worker deployment and release automation remain disabled. No database, Cloudflare Worker, R2 object, or OTA channel was changed.

## Proposed consolidated APK configuration

Focused Expo config validation passes with:

- application name: `G2C Construction`;
- version: `1.2.2`;
- Android versionCode: `5`;
- runtime policy resolving to `1.2.2`;
- existing preview/internal APK profile and `preview` channel;
- development environment URLs selected by the existing channel logic;
- existing Android package and EAS project/signing identity;
- existing location, background location, foreground service, notification, and camera permissions;
- microphone/audio recording remains disabled.

## Verification

- Web TypeScript: passed.
- Employee Expo TypeScript: passed.
- API TypeScript: passed.
- Web production build: passed. The local build logged `VITE_GOOGLE_MAPS_API_KEY: KEY_MISSING` because the local shell does not define that optional build secret; it did not fail and no deployment was attempted.
- Expo public config validation: passed.
- Focused branding/mobile/update/payslip tests: 5 files, 27 tests passed.
- DNS and Node HTTPS probes: passed as described above.
- Physical Android testing: not performed; no device or ADB is available.

## Remaining blockers

1. Approved G2C logo assets are still required for final asset sign-off unless the existing construction mark is explicitly approved.
2. The dev backend must be deployed through the controlled procedure before testing P2–P7 behavior against it. No deployment was authorized or performed.
3. A physical Android device/ADB session and explicit APK build approval are required for P8 physical verification.

