# Expo EAS Workflows

Expo's GitHub integration triggers the existing project from `main` (and the
preview workflow from `dev`). The workflow waits for the matching Cloudflare
health revision and selects skip, OTA, or native APK from cumulative mobile
changes. Website/backend-only commits skip mobile work.

The production Android package is `com.tavattam.erp.tracking`. Existing EAS
identity, signing credentials, keystore, version history, release API, and
Super Admin approval remain in use. Installed apps check and download OTA
updates in the background and apply them only when attendance, tracking, and
queued synchronization are idle.

Manual setup:

1. In Expo project `e5919f27-a970-4f0d-9f09-616d4b57e974` under
   `go2clients-app`, connect GitHub repository `paperooffice-maker/Tavattam_ERP`.
2. Add `MOBILE_RELEASE_UPLOAD_SECRET` and
   `EXPECTED_ANDROID_CERT_FINGERPRINT` to Expo `production` and `preview`
   environments without committing values. Add the GitHub fine-grained token
   as `MOBILE_BASELINE_GITHUB_TOKEN` in `production`, scoped to repository
   contents read/write for `paperooffice-maker/Tavattam_ERP`.
3. Verify a production run reaches the Cloudflare revision check and then
   either publishes OTA or stages a validated APK.

The durable baseline branch is `mobile-production-baseline`. The production
workflow advances it through the GitHub API only after the Cloudflare revision
check and the selected skip, OTA, or APK path succeeds; do not build an APK for
every push.
