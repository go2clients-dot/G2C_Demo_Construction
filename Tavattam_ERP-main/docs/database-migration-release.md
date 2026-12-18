# Database migration and release procedure

Wrangler D1 migrations are the deployed source of truth. The migration filenames and the target D1 `d1_migrations` ledger are historical records and must not be renamed or rewritten.

## Creating future migrations

1. Inspect the target D1 ledger before generating a migration.
2. Use `npm run db:generate` only from a clean, schema-reviewed branch.
3. Preserve every generated filename once it has been applied anywhere.
4. Review duplicate numeric prefixes explicitly; filename order is numeric, then lexical.
5. Run `npm run db:verify:migrations:isolated` and the affected application tests.
6. Run the release preflight against the intended environment.

The Drizzle journal is historical metadata for generation and is not a replacement for D1's applied ledger. It must not be regenerated wholesale. Any journal reconciliation requires a separate reviewed change that preserves all applied migration identities.

## Release order

`release-orchestrator.mjs` validates the branch-to-resource mapping, reads the D1 ledger, applies only pending migrations, verifies the ledger and foreign-key integrity, deploys the API Worker, checks `/api/health`, deploys the frontend Worker, and checks the frontend URL.

Production execution requires both:

- `RELEASE_APPROVED=true`, supplied only by the protected production environment.
- `RELEASE_EXECUTION_APPROVED=true`, supplied by the release job after all checks pass.
- `RELEASE_AUTOMATION_ENABLED=true`, enabled only after the Cloudflare dashboard Git integration has been checked and any competing automatic Worker builds have been disabled or made non-deploying.

Direct calls to `deploy-cloudflare-build.mjs` are blocked unless the orchestrator has supplied `RELEASE_DATABASE_VERIFIED=true`.

## Cloudflare recovery

Application-level backup and restore are not part of deployment. Cloudflare-managed
D1, R2 and Worker recovery remain outside the application and existing historical
backup buckets are preserved without application bindings.
