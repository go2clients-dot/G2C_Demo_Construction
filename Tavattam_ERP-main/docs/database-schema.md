# Database schema

The initial schema contains 20 normalized tables grouped below.

- Identity: `users`, `sessions`, `login_attempts`, `employees`, `clients`.
- Project core: `projects`, `project_clients`, `project_employee_assignments`, `stage_templates`, `project_stages`.
- Finance: `financial_accounts`, `client_payment_submissions`, `fund_transfers`, `ledger_entries`, `expenses`, `idempotency_records`.
- Collaboration: `project_documents`, `document_versions`, `approval_requests`, `activity_logs`.

Money is stored in integer paise. Confirmed financial records have no destructive cascade. Project stages snapshot the template name and description, so later master edits cannot rewrite project history.

The migration source is [0000_watery_venom.sql](../packages/database/migrations/0000_watery_venom.sql). Generated migration and Drizzle metadata are immutable after deployment; future changes append migrations.
