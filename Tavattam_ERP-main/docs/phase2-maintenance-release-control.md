# Phase P2 maintenance control

The existing `inWorkspaceRequest` guard is a D1-table drain for restore, reset, and plan-change jobs. It deliberately returns the request immediately when those tables are absent. It therefore cannot protect an older production Worker during a schema migration that introduces those tables.

The release orchestrator now refuses every execute path unless `RELEASE_MAINTENANCE_CONFIRMED=true` is supplied by a protected release environment. This prevents a backup or migration from starting without an independently verified maintenance control.

## Required production control before implementation can be enabled

Use a Cloudflare edge gate that is available to both the currently deployed and the new API Worker. A Durable Object is the preferred implementation because it provides serialized state and active-request draining. The gate must:

1. enter `DRAINING`, stop new mutating requests, and return HTTP 503 with a maintenance response;
2. allow existing requests to finish and reject new scheduled/background work;
3. retain `MAINTENANCE` after migration or deployment failure;
4. keep authentication and explicitly authorized release/recovery operations available;
5. transition to `OPEN` only after schema, integrity, API health, frontend smoke tests, and mobile release signaling succeed.

The repository now contains `MaintenanceGate`, a Durable Object binding with serialized `OPEN`, `DRAINING`, and `MAINTENANCE` states. API requests acquire/release leases, scheduled jobs acquire the same lease, and the release controller can begin draining, activate maintenance, or explicitly reopen the gate. The release orchestrator refuses execution until maintenance is confirmed.

This is not production-active. The compatibility API version containing this gate must be deployed and verified in front of the older API before database migration. Adding a binding only to a new Worker after migration would not protect the old Worker during the migration window.

Live maintenance mode was not activated.
