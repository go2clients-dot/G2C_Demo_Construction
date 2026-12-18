# Architecture

## Shape

The repository is a modular monolith with four workspaces:

- `apps/web`: browser client and role-specific screens.
- `apps/api`: Hono controllers, middleware, policies and Cloudflare bindings.
- `packages/shared`: Zod request contracts, enums and integer-money utilities.
- `packages/database`: Drizzle schema and immutable SQL migrations.

The API is the trust boundary. Browser routing and hidden controls are usability features only; every protected query is scoped again by the authenticated user and their client/project assignment.

## Runtime boundaries

D1 contains structured records and metadata. R2 contains private file bodies under project/document/version keys. The browser never receives D1 credentials, R2 bindings or a public bucket URL. Downloads pass through an authorized Worker route.

Business modules should continue to move from route handlers into `services`, `repositories` and `policies` as workflows grow. Financial conditional writes should remain close to explicitly reviewed D1 SQL.

## Environment isolation

Wrangler declares local, staging and production bindings independently. Placeholder remote IDs must be replaced during authorized infrastructure setup. Secrets are configured with Wrangler and are never committed.
