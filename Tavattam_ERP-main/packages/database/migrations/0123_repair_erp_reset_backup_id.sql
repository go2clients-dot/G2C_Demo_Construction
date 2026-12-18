-- Preserve compatibility with reset jobs created before the backup-free reset
-- workflow. The column is nullable because new reset jobs do not require a
-- recovery backup, but older deployed databases may still contain it.
ALTER TABLE erp_reset_jobs ADD COLUMN backup_id TEXT;
