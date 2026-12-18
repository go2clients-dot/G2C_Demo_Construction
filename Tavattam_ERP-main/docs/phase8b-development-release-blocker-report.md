# Phase P8B — Controlled Development Release Blocker Report

Date: 2026-12-08  
Branch: `dev`  
Status: **READY FOR AUTHORIZED RELEASE; STOPPED BEFORE DEPLOYMENT AND APK BUILD**

## Blocking decision

The infrastructure-preservation instruction explicitly approves retaining the existing construction icon and splash assets for now. No asset replacement, infrastructure rename, or branding asset migration is required for P8B.

## Read-only checks completed

- Current branch: `dev`, tracking `origin/dev`.
- Existing pending P2–P8A changes are preserved; no files were staged, committed, pushed, deployed, or reset.
- Existing package identifiers, EAS project ID, update URL/channel, Cloudflare resource identifiers, D1/R2 bindings, and production configuration were not changed.
- P8A local checks remain valid: TypeScript checks, focused tests, web build, Expo config validation, DNS, and Node HTTPS checks passed.
- No Cloudflare credentials, EAS token, release-control secret, or mobile upload secret is available in the local environment. No remote mutation was attempted.
- Branding is no longer a blocker under the explicit instruction to retain the existing construction assets.

## Deployment findings

The controlled workflow is not safe to execute from this workspace yet:

1. Cloudflare Git integration and competing deployment triggers cannot be verified from local files. This requires the Cloudflare dashboard and GitHub repository settings.
2. `.github/workflows/release.yml` is configured to run on pushes to `dev` and requires the protected `RELEASE_AUTOMATION_ENABLED` secret. That secret is not present locally, and automation must remain disabled until the integration is verified as the single authoritative deployer.
3. The dev Wrangler configuration already declares the `MAINTENANCE_GATE` Durable Object binding, but actual deployed Worker support and the first Durable Object migration initialization cannot be assumed. The initial maintenance-capable Worker deployment must be performed through the controlled release workflow after dashboard verification.
4. The current dev API metadata still reports version 1.2.1/versionCode 4. It must be updated by the approved development release before an APK using version 1.2.2/versionCode 5 is distributed.

## Exact approval and dashboard actions required

An authorized release owner must:

1. In Cloudflare Workers & Pages, verify that `tavattam-api-dev` and `tavattam-erp-dev` are connected to the intended GitHub repository and `dev` branch.
2. Disable or make non-deploying any competing Cloudflare Git builds for those Workers; retain the repository controlled workflow as the sole release trigger.
3. Verify dev bindings: D1 `tavattam-erp-dev`, document R2 `tavattam-dev`, backup R2 `tavattam-erp-backups-dev`, and the `MAINTENANCE_GATE` Durable Object migration/binding.
4. Configure development-only protected secrets in GitHub Actions: Cloudflare API/account credentials, `RELEASE_CONTROL_SECRET`, `RELEASE_AUTOMATION_ENABLED=true` only after steps 1–3, `EXPO_TOKEN`, and the dev mobile upload secret. Do not expose their values in logs or local files.
5. Approve one controlled `dev` release using `npm run release:dev`; let its preflight, backup, migration ledger check, maintenance drain, Durable Object initialization, API deploy, API health check, frontend deploy, and frontend health check complete.
6. Approve one mobile workflow dispatch for `dev`/`preview` with `build_apk=true` only after the controlled release succeeds. Confirm no second mobile workflow is queued for the same commit.

No confirmation variables were set locally to bypass these controls.

## Not performed

- No Cloudflare deployment or migration.
- No EAS build or OTA publication.
- No APK upload or download-endpoint update.
- No production action.
- No physical Android testing.

## Genuine resume blockers

P8B can resume when Cloudflare dashboard verification, protected release secrets, explicit controlled-release approval, explicit single-APK EAS approval, and a physical-device testing path are available. Existing infrastructure must continue to be used exactly as configured.

