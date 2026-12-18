-- Restore infrastructure is deliberately excluded from backup data and is never replaced.
CREATE TABLE erp_restore_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  backup_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  checkpoint TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX erp_restore_jobs_maintenance ON erp_restore_jobs ((1))
  WHERE phase NOT IN ('COMPLETE', 'FAILED');
CREATE TABLE erp_restore_requests (
  id TEXT PRIMARY KEY NOT NULL
);
CREATE TABLE erp_restore_rows (
  job_id TEXT NOT NULL REFERENCES erp_restore_jobs(id),
  table_name TEXT NOT NULL,
  part INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (job_id, table_name, part),
  CONSTRAINT erp_restore_rows_payload_json CHECK (json_valid(payload))
);
CREATE TABLE erp_restore_guard (
  id INTEGER PRIMARY KEY,
  CONSTRAINT erp_restore_guard_singleton CHECK (id = 1)
);
