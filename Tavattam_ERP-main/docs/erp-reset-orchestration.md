# ERP Reset server-side orchestration

Safe Reset Data now runs through a Cloudflare Workflow named per environment:

| Environment | Workflow | Binding | Worker |
| --- | --- | --- | --- |
| Local | `g2c-erp-reset-local` | `ERP_RESET_WORKFLOW` | `g2c-construction-api-local` |
| Dev | `tavattam-erp-reset-dev` | `ERP_RESET_WORKFLOW` | `tavattam-api-dev` |
| Production | `tavattam-erp-reset-production` | `ERP_RESET_WORKFLOW` | `tavattam-api` |

The Workflow receives only the reset job ID. It invokes the existing
checkpoint runner one bounded step at a time. The authoritative state remains
in `erp_reset_jobs`, its checkpoint, and the existing D1/R2 safety checks.
Reset Data does not create, verify, read, delete, or retain a reset-specific
backup. Workflow delivery or restart resumes from the persisted checkpoint
instead of replaying a reset from the beginning.

The reset API creates the Workflow instance with the reset job ID as its
idempotent instance ID. Duplicate start requests reuse an existing healthy
instance. Errored or terminated instances are restarted against the persisted
job. A five-minute scheduled recovery pass also discovers unfinished jobs,
including jobs created before server-side orchestration was installed.

If Workflow creation fails, the new job is safely marked `FAILED` while it is
still in `DRAINING`; no database or storage reset stage is started. The
frontend only submits the authenticated reset request and polls `/active` for
the backend's actual phase and progress.

## Deployment prerequisites

Deploy the API Worker with the matching environment block in
`apps/api/wrangler.jsonc`. Wrangler creates or updates the named Workflow
definition as part of the Worker deployment; no D1 migration is required.
The existing environment-specific D1 database, documents R2 bucket, Durable
Object, and runtime secrets remain the only application resources used by the
reset. Historical backup buckets and objects are intentionally preserved but
are no longer application bindings or reset targets.

Do not reuse a Workflow name between Dev and Production. Do not point either
environment's Workflow binding at the other environment's Worker or storage.

Cloudflare Workflows persist step results and support durable sleep/retry. The
account plan determines the available step, CPU, state-retention, and execution
limits. Workflow step and storage billing may apply on paid plans; confirm the
account's current pricing and limits before activation. No new resource has
been created by this local change.
