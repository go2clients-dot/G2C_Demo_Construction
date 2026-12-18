-- Reset Data no longer creates or verifies a recovery backup. Existing reset
-- jobs that were still in the old backup checkpoint are failed closed before
-- the old checkpoint and backup reference are removed from the schema.
UPDATE erp_reset_jobs
SET phase='FAILED', checkpoint='{"reason":"This reset was created by the retired backup-required workflow. No reset data was changed; start a new reset."}', updated_at=CURRENT_TIMESTAMP
WHERE phase='BACKUP';
--> statement-breakpoint
CREATE TABLE erp_reset_jobs_legacy AS
SELECT id,actor_id,request_id,phase,checkpoint,lease_id,lease_until,created_at,updated_at
FROM erp_reset_jobs;
--> statement-breakpoint
DROP TRIGGER IF EXISTS erp_reset_backup_protection;
--> statement-breakpoint
DROP TRIGGER IF EXISTS erp_reset_restore_exclusion;
--> statement-breakpoint
DROP TRIGGER IF EXISTS erp_reset_start_exclusion;
--> statement-breakpoint
DROP TRIGGER IF EXISTS erp_plan_change_reset_exclusion;
--> statement-breakpoint
DROP TABLE erp_reset_jobs;
--> statement-breakpoint
CREATE TABLE erp_reset_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  phase TEXT NOT NULL CONSTRAINT erp_reset_jobs_phase CHECK (phase IN ('DRAINING','DATABASE','FILES','BRANDING','DEFAULTS','VERIFY','COMPLETE','FAILED')),
  checkpoint TEXT NOT NULL DEFAULT '{}',
  lease_id TEXT,
  lease_until INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
INSERT INTO erp_reset_jobs(id,actor_id,request_id,phase,checkpoint,lease_id,lease_until,created_at,updated_at)
SELECT id,actor_id,request_id,phase,checkpoint,lease_id,lease_until,created_at,updated_at
FROM erp_reset_jobs_legacy;
--> statement-breakpoint
DROP TABLE erp_reset_jobs_legacy;
--> statement-breakpoint
CREATE UNIQUE INDEX erp_reset_jobs_maintenance ON erp_reset_jobs ((1))
  WHERE phase NOT IN ('COMPLETE','FAILED');
--> statement-breakpoint
CREATE TRIGGER erp_reset_restore_exclusion
BEFORE INSERT ON erp_restore_jobs
WHEN EXISTS (SELECT 1 FROM erp_reset_jobs WHERE phase NOT IN ('COMPLETE','FAILED'))
BEGIN
  SELECT RAISE(ABORT, 'ERP_RESET_IN_PROGRESS');
END;
--> statement-breakpoint
CREATE TRIGGER erp_reset_start_exclusion
BEFORE INSERT ON erp_reset_jobs
WHEN EXISTS (SELECT 1 FROM erp_restore_jobs WHERE phase NOT IN ('COMPLETE','FAILED'))
BEGIN
  SELECT RAISE(ABORT, 'ERP_RESTORE_IN_PROGRESS');
END;
--> statement-breakpoint
CREATE TRIGGER erp_plan_change_reset_exclusion
BEFORE INSERT ON erp_reset_jobs
WHEN EXISTS (SELECT 1 FROM erp_plan_change_jobs WHERE phase IN ('BACKUP','DRAINING') AND expires_at>unixepoch()*1000)
BEGIN
  SELECT RAISE(ABORT, 'ERP_PLAN_CHANGE_IN_PROGRESS');
END;
