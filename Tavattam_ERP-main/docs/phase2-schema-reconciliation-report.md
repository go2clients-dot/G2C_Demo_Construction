# Phase P2 schema reconciliation

This report is based on read-only exports of the current development D1 database (`.tmp/dev-current.sql`), the historical production snapshot `prod-backup-before-phase7.sql` with repository migrations applied in an isolated SQLite copy, and the disposable SQLite database produced by all 119 repository migrations.

## Result

The isolated production snapshot after pending migrations matches the fresh repository-migration schema except for `table:d1_migrations`. That table is the Cloudflare D1 migration ledger and is intentionally present in the remote export but is not created by the repository migration files. No corrective migration is required for production reconciliation.

The current development export does not match the repository schema. The migration ledger must not be treated as proof that every object exists: the development database contains runtime-created compatibility objects and also has schema drift.

## Comparison counts

| Comparison | Objects left/right | Missing on right | Extra on right | Definition differences | Table-structure differences |
|---|---:|---:|---:|---:|---:|
| Development vs migrated production | 1062 / 1079 | 3 | 20 | 51 | 19 |
| Development vs fresh repository schema | 1062 / 1078 | 4 | 20 | 51 | 20 |
| Migrated production vs fresh repository schema | 1079 / 1078 | 1 | 0 | 0 | 1 |

## Classified differences

### Expected or inspection-only

- `table:d1_migrations` exists in D1 exports and is absent from the fresh repository database. This is the Cloudflare-managed migration ledger.
- Backtick quoting, whitespace, and declaration ordering account for the majority of definition differences. The comparison tool now separately inspects columns, foreign keys, indexes, and index columns so these are not treated as migration drift.
- `password_reset_tokens` is created lazily by `password-reset.service.ts`, not by a repository migration.
- `stage_prog_updates_proj_idx` and `stage_prog_photos_proj_stage_idx` are created lazily by the site-operations compatibility path.

### Genuine development drift or runtime compatibility drift

- `table:simple_payment_requests`: development contains `paid_amount_paise INTEGER DEFAULT 0 NOT NULL`; the repository/fresh and migrated-production definitions do not. The payments route contains a guarded `ALTER TABLE ... ADD COLUMN paid_amount_paise` compatibility patch.
- `table:employee_attendance_records`: development uses `verification_status DEFAULT 'ADMIN_MANUAL'`; the repository/fresh and migrated-production definition uses `DEFAULT 'ADMIN_RECORDED'`. The attendance route explicitly accepts and normalizes both values, so this is a compatibility difference, not a reason to rewrite production history.
- The development export lacks several repository indexes that are present in the migrated-production/fresh schema, including the unique/index family from migrations `0020`, `0022`, `0023`, and `0028`. The exact names are emitted by `scripts/compare-schema-snapshots.mjs`; these are not safe to repair with a blind migration until the development ledger and object inventory are reconciled.

The directly missing objects are `index:stage_prog_photos_proj_stage_idx`, `index:stage_prog_updates_proj_idx`, and `table:password_reset_tokens`. The migrated-production/fresh-only index names are `daily_task_photos_proj_idx`, `materials_status_idx`, `project_task_assignments_task_idx`, `project_tasks_priority_idx`, `simple_payment_requests_num_unique`, `simple_payment_requests_project_idx`, `simple_payment_requests_recipient_idx`, `simple_payment_requests_requester_idx`, `simple_payment_tx_date_idx`, `simple_payment_tx_idempotency_unique`, `simple_payment_tx_payer_idx`, `simple_payment_tx_project_idx`, `simple_payment_tx_recipient_idx`, `simple_payment_tx_ref_unique`, `simple_payment_tx_request_idx`, `stage_progress_photos_r2_unique`, `stage_progress_photos_stage_idx`, `stage_progress_photos_update_idx`, `stage_progress_project_idx`, and `stage_progress_status_idx`.

## Corrective migration decision

No new production reconciliation migration was created. The migrated production snapshot is already repository-equivalent, and adding a migration to normalize development-only compatibility columns/defaults would risk changing live semantics. The safe next action is a separately approved development-database repair procedure that inventories each missing object, verifies existing data, and creates only missing indexes/columns with idempotent statements.

## Remaining schema blocker

The development database is not a clean reference schema even though its D1 ledger reports no pending migrations. This must be resolved before treating development as a release rehearsal environment. Production itself does not have a repository-schema mismatch in the isolated comparison.
