-- Installation-local operation history and a short concurrency gate at commit.
CREATE TABLE erp_plan_change_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL,
  password_version INTEGER NOT NULL,
  previous_plan TEXT NOT NULL CHECK (previous_plan IN ('BASIC','STANDARD','BUSINESS')),
  requested_plan TEXT NOT NULL CHECK (requested_plan IN ('BASIC','STANDARD','BUSINESS') AND requested_plan <> previous_plan),
  reason TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('DRAINING','COMPLETE','FAILED','CANCELLED')),
  expires_at INTEGER NOT NULL,
  lease_id TEXT,
  lease_until INTEGER,
  failure TEXT,
  effective_at TEXT,
  business_date TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE UNIQUE INDEX erp_plan_change_jobs_singleton ON erp_plan_change_jobs ((1)) WHERE phase = 'DRAINING';
--> statement-breakpoint
CREATE TRIGGER erp_plan_change_recovery_exclusion BEFORE INSERT ON erp_plan_change_jobs
WHEN EXISTS (SELECT 1 FROM erp_reset_jobs WHERE phase NOT IN ('COMPLETE','FAILED'))
BEGIN
  SELECT RAISE(ABORT, 'ERP_RECOVERY_IN_PROGRESS');
END;
--> statement-breakpoint
CREATE TRIGGER erp_plan_change_reset_exclusion BEFORE INSERT ON erp_reset_jobs
WHEN EXISTS (SELECT 1 FROM erp_plan_change_jobs WHERE phase = 'DRAINING' AND expires_at>unixepoch()*1000)
BEGIN
  SELECT RAISE(ABORT, 'ERP_PLAN_CHANGE_IN_PROGRESS');
END;
--> statement-breakpoint
