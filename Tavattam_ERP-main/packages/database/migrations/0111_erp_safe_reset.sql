-- Durable maintenance state. Reset and restore must never run at the same time.
CREATE TABLE erp_reset_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL,
  backup_id TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL UNIQUE,
  phase TEXT NOT NULL CONSTRAINT erp_reset_jobs_phase CHECK (phase IN ('DRAINING','BACKUP','DATABASE','FILES','BRANDING','DEFAULTS','VERIFY','COMPLETE','FAILED')),
  checkpoint TEXT NOT NULL DEFAULT '{}',
  lease_id TEXT,
  lease_until INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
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
CREATE TRIGGER erp_reset_backup_protection
BEFORE UPDATE OF status ON system_backups
WHEN NEW.status IN ('DELETING','DELETED') AND EXISTS (
  SELECT 1 FROM erp_reset_jobs WHERE backup_id=OLD.id AND phase NOT IN ('COMPLETE','FAILED')
)
BEGIN
  SELECT RAISE(ABORT, 'ERP_RESET_BACKUP_IN_USE');
END;
--> statement-breakpoint

-- These tables previously existed only after the matching feature was opened.
-- Register their writes in the existing backup revision tracker.
CREATE TABLE IF NOT EXISTS task_activity_logs (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_insert_task_activity_logs AFTER INSERT ON task_activity_logs
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_update_task_activity_logs AFTER UPDATE ON task_activity_logs
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_delete_task_activity_logs AFTER DELETE ON task_activity_logs
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS project_task_labour_assignments (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL,
  labour_id TEXT NOT NULL,
  assigned_by TEXT NOT NULL,
  assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_insert_project_task_labour_assignments AFTER INSERT ON project_task_labour_assignments
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_update_project_task_labour_assignments AFTER UPDATE ON project_task_labour_assignments
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_delete_project_task_labour_assignments AFTER DELETE ON project_task_labour_assignments
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS attendance_rules (
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL,
  is_active integer DEFAULT 1 NOT NULL,
  effective_date text NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  previous_version_id text,
  standard_working_hours real DEFAULT 8.0 NOT NULL,
  shift_start_time text DEFAULT '09:00' NOT NULL,
  grace_time_minutes integer DEFAULT 15 NOT NULL,
  enable_late_deduction integer DEFAULT 0 NOT NULL,
  max_allowed_late_entries integer DEFAULT 2 NOT NULL,
  reset_period text DEFAULT 'MONTHLY' NOT NULL,
  enable_overtime integer DEFAULT 1 NOT NULL,
  require_ot_approval integer DEFAULT 0 NOT NULL,
  assignment_scope text DEFAULT 'ALL' NOT NULL,
  applies_to_employees integer DEFAULT 1 NOT NULL,
  applies_to_labours integer DEFAULT 1 NOT NULL,
  allow_manual_overrides integer DEFAULT 1 NOT NULL,
  created_by text,
  updated_by text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (updated_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_insert_attendance_rules AFTER INSERT ON attendance_rules
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_update_attendance_rules AFTER UPDATE ON attendance_rules
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_delete_attendance_rules AFTER DELETE ON attendance_rules
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS attendance_rule_assignments (
  id text PRIMARY KEY NOT NULL,
  rule_id text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (rule_id) REFERENCES attendance_rules(id) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_insert_attendance_rule_assignments AFTER INSERT ON attendance_rule_assignments
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_update_attendance_rule_assignments AFTER UPDATE ON attendance_rule_assignments
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_delete_attendance_rule_assignments AFTER DELETE ON attendance_rule_assignments
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS attendance_rule_history (
  id text PRIMARY KEY NOT NULL,
  rule_id text NOT NULL,
  version integer NOT NULL,
  snapshot_json text NOT NULL,
  changed_by text,
  change_reason text DEFAULT '' NOT NULL,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (rule_id) REFERENCES attendance_rules(id) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (changed_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_insert_attendance_rule_history AFTER INSERT ON attendance_rule_history
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_update_attendance_rule_history AFTER UPDATE ON attendance_rule_history
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_delete_attendance_rule_history AFTER DELETE ON attendance_rule_history
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS attendance_deduction_audit_logs (
  id text PRIMARY KEY NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  attendance_date text NOT NULL,
  attendance_record_id text NOT NULL,
  action text NOT NULL,
  deduction_paise integer DEFAULT 0 NOT NULL,
  rule_id text,
  rule_version integer,
  performed_by text,
  reason text DEFAULT '' NOT NULL,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (rule_id) REFERENCES attendance_rules(id) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (performed_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_insert_attendance_deduction_audit_logs AFTER INSERT ON attendance_deduction_audit_logs
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_update_attendance_deduction_audit_logs AFTER UPDATE ON attendance_deduction_audit_logs
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS erp_backup_delete_attendance_deduction_audit_logs AFTER DELETE ON attendance_deduction_audit_logs
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id=1; END;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS task_activity_logs_task_idx ON task_activity_logs (task_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS project_task_labour_task_idx ON project_task_labour_assignments (task_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS project_task_labour_labour_idx ON project_task_labour_assignments (labour_id);
