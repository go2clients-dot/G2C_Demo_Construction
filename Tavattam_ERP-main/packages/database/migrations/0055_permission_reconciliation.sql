ALTER TABLE approval_requests ADD COLUMN superseded_by_request_id text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS approval_requests_superseded_by_idx ON approval_requests(superseded_by_request_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS client_permission_reconciliations (
  id text PRIMARY KEY NOT NULL,
  change_id text NOT NULL,
  client_id text NOT NULL,
  project_id text NOT NULL,
  permission_key text NOT NULL,
  previous_enabled integer NOT NULL CHECK (previous_enabled IN (0,1)),
  new_enabled integer NOT NULL CHECK (new_enabled IN (0,1)),
  changed_by text NOT NULL,
  affected_request_id text,
  previous_workflow_status text,
  resulting_workflow_status text,
  reason text NOT NULL,
  details_json text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (client_id) REFERENCES clients(id),
  FOREIGN KEY (project_id) REFERENCES projects(id),
  FOREIGN KEY (changed_by) REFERENCES users(id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS client_permission_reconciliation_effect_idx
  ON client_permission_reconciliations(project_id,permission_key,affected_request_id,resulting_workflow_status)
  WHERE affected_request_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS client_permission_reconciliation_project_idx
  ON client_permission_reconciliations(project_id,created_at);
