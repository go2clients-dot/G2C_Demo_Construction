# Tavattam ERP deployment

Cloudflare Workers Builds is the only automatic deployment system. Connect the
existing Workers to `paperooffice-maker/Tavattam_ERP`:

- `dev` deploys `tavattam-api-dev`, then `tavattam-erp-dev`.
- `main` deploys `tavattam-api`, then `tavattam-erp`.
- `apps/api/wrangler.jsonc` remains the source of truth for the existing D1,
  R2, service, image, workflow, domain, and release-approval bindings.
- `erp.tavattam.com` remains on the production frontend route.

The API Workers Build runs `npm run release:dev` or `npm run release:production`.
That command validates branch/resource isolation, applies pending D1 migrations,
deploys the API, verifies `/api/health`, deploys the frontend, and runs smoke
tests. It never creates a backup or enters application-wide maintenance mode.

Build-time `VITE_GOOGLE_MAPS_API_KEY` is a Cloudflare secret build variable and
must be configured separately for `dev` and `main`. Runtime secrets remain
Worker secrets; no secret belongs in the repository or browser bundle except
the intentionally public Maps build value.

Expo EAS Workflows owns mobile releases. See
[`eas-mobile-workflows.md`](./eas-mobile-workflows.md).

## Reset and recovery

Reset Data is a Super Admin-only destructive operation requiring password
verification, exact confirmation text, and an additional production
confirmation. It uses the short-lived `erp_reset_jobs` lock, deletes business
rows in foreign-key-safe batches, clears operational `DOCUMENTS` files,
preserves historical recovery artifacts, the `Plan` row and approved APK
artifacts, and verifies schema integrity before completion. It creates no
backup and does not reseed business defaults.

Cloudflare-managed Worker/D1/R2 recovery remains outside the application. Do
not run a production reset during development or deployment verification.

## Focused checks

```text
npm run lint
npm run typecheck
npm test
npm run build:api
npm run build:web
npm run verify:deployment -- --environment dev --branch dev
npm run verify:deployment -- --environment production --branch main
```
