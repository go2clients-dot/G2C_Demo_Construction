# Cloudflare Workers Builds

Workers Builds deploys the existing API and frontend Workers. It does not
create replacement Workers, D1 databases, R2 buckets, routes, or bindings.

Configure connected builds independently for the existing resources:

| Worker Build project | Branch | Build command | Deploy command |
| --- | --- | --- | --- |
| `tavattam-api-dev` | `dev` | `npm ci && npm run build:api` | `npm run release:dev` |
| `tavattam-api` | `main` | `npm ci && npm run build:api` | `npm run release:production` |

The API Worker Build is the single branch-triggered build. Its release command
applies pending D1 migrations, deploys the API, verifies `/api/health`, then
deploys and smoke-tests the existing frontend Worker through its service
binding. Do not configure a second frontend push build or a GitHub Actions
deploy; that would duplicate the deployment.

Set `WORKERS_CI_BRANCH` and `REQUIRE_GOOGLE_MAPS_API_KEY=true` per branch, and
store the matching `VITE_GOOGLE_MAPS_API_KEY` as a secret build variable. The
frontend build records a non-secret, commit-bound Maps attestation so the
separate deploy command can verify the build even when Workers Builds does not
forward build variables into that command. Keep runtime secrets in the Worker
environment and preserve `erp.tavattam.com`.

Workers Builds settings are Cloudflare dashboard/API state, not Wrangler state.
