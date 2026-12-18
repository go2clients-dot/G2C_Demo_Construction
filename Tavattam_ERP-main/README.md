# Tavattam Constructions ERP

Production-oriented construction ERP foundation built as an npm-workspace modular monolith.

## Current implementation

- React, Vite, TypeScript, Tailwind CSS and reusable shadcn-style UI primitives.
- Hono API on Cloudflare Workers with D1 and private R2 bindings.
- Server-side sessions, HTTP-only cookies, CSRF validation, login throttling and backend RBAC.
- Admin employee/stage management with audited soft deactivation, and a six-step project creation workflow.
- Company-expense entry, password change with first-login enforcement, and session-wide sign-out.
- Project-scoped access for Admin, Client, Civil Engineer and Site Supervisor roles.
- Integer-paise ledger accounts, client payment confirmation, reserved fund transfers, recipient acknowledgment and paid/unpaid project expenses.
- Project stage activation/completion, immutable activity events, versioned private documents and two-way approval requests.
- Drizzle schema and version-controlled migration.

This is the first production foundation, not a claim that every PRD feature is complete. See [known decisions](docs/known-decisions.md) and the phase status below.

## Local setup

Requirements: Node.js 22+, npm, and a current Wrangler login for remote Cloudflare operations.

1. `npm install`
2. Copy `.env.example` to `apps/api/.dev.vars` and set strong local bootstrap values.
3. `npm run db:migrate:local`
4. Run both local development servers with `npm run dev:local`.
5. Open `http://localhost:5173`; the local API is available at `http://127.0.0.1:8787/api`.
6. Bootstrap once with `POST http://localhost:8787/api/auth/bootstrap` using the configured email/password, then sign in.

The combined runner prefixes output with `FRONTEND` and `BACKEND`. Press Ctrl+C once to stop both servers. The individual `npm run dev:web` and `npm run dev:api` commands remain available. The local API uses the D1 database initialized by `npm run db:migrate:local` and a local R2 bucket, with no Cloudflare login required.

To sign in with an existing shared development account, authenticate Wrangler with `XDG_CONFIG_HOME=.wrangler-config npx wrangler login` from the project root, then run `npm run dev`. This starts both servers with the shared Cloudflare development D1 and R2 bindings. `npm run dev:remote` is an alias, and `npm run dev:api:remote` starts just the shared API.

Do not reuse local data or secrets in staging/production. No production resource is created by this repository.

## Validation

- `npm run typecheck`
- `npm test`
- `npm run build`
- `npm run test:e2e` after installing Playwright browsers and starting the local services.

## Phase status

| Phase | Status | Included |
|---|---|---|
| Foundation | Implemented | Workspaces, Worker, D1, Drizzle, R2, validation, migration, environment split |
| Design & authentication | In progress | Responsive shell, login/session/RBAC/CSRF and required first-login password change; reset/recovery pending |
| Admin core | In progress | Dashboard, employees, audited employee/stage deactivation, projects and company-expense entry; full record editing pending |
| Collaboration | In progress | Project workspace, private upload/download, immutable revisions and approval UI; richer revision notes/notifications pending |
| Financial workflows | In progress | Collection confirmation/rejection, reserved transfers, recipient confirmation/rejection, paid/unpaid expenses and ledger guards; correction/reversal UI pending |
| Release readiness | In progress | Unit, API workflow, responsive Playwright E2E and CI/deploy workflows; security review, backup drill and staging UAT pending |
