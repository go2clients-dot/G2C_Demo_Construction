-- Installation-local controls. Recovery packages never replace these tables.
CREATE TABLE erp_backup_lifecycle_settings (
  id INTEGER PRIMARY KEY CONSTRAINT erp_backup_lifecycle_settings_singleton CHECK (id = 1),
  enabled INTEGER NOT NULL CONSTRAINT erp_backup_lifecycle_settings_enabled CHECK (enabled IN (0, 1)),
  frequency TEXT NOT NULL CONSTRAINT erp_backup_lifecycle_settings_frequency CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY')),
  backup_time TEXT NOT NULL CONSTRAINT erp_backup_lifecycle_settings_time CHECK (backup_time GLOB '[0-2][0-9]:[0-5][0-9]' AND backup_time < '24:00'),
  time_zone TEXT NOT NULL,
  retention_days INTEGER NOT NULL CONSTRAINT erp_backup_lifecycle_settings_retention CHECK (retention_days IN (7, 30, 90)),
  actor_id TEXT NOT NULL
);
--> statement-breakpoint

CREATE TABLE erp_backup_lifecycle_slots (
  slot TEXT PRIMARY KEY NOT NULL,
  backup_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  lease_id TEXT,
  lease_until INTEGER
);
--> statement-breakpoint

CREATE TABLE erp_backup_lifecycle_deletions (
  backup_id TEXT PRIMARY KEY NOT NULL REFERENCES system_backups(id),
  actor_id TEXT,
  source TEXT NOT NULL CONSTRAINT erp_backup_lifecycle_deletions_source CHECK (source IN ('MANUAL', 'RETENTION')),
  failure TEXT,
  completed_at TEXT
);
--> statement-breakpoint

CREATE TABLE erp_backup_lifecycle_leases (
  id TEXT PRIMARY KEY NOT NULL,
  backup_id TEXT NOT NULL REFERENCES system_backups(id),
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX erp_backup_lifecycle_leases_backup ON erp_backup_lifecycle_leases (backup_id, expires_at);
--> statement-breakpoint

CREATE TRIGGER erp_backup_lifecycle_restore_source
BEFORE INSERT ON erp_restore_jobs
WHEN NOT EXISTS (SELECT 1 FROM system_backups WHERE id = NEW.backup_id AND status = 'VERIFIED')
BEGIN
  SELECT RAISE(ABORT, 'ERP_BACKUP_SOURCE_UNAVAILABLE');
END;
--> statement-breakpoint

-- A terminated cron invocation must not leave an eternal restore drain blocker.
ALTER TABLE erp_restore_requests ADD COLUMN expires_at INTEGER;
