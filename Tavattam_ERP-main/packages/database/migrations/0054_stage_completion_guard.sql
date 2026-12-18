CREATE TABLE IF NOT EXISTS stage_completion_records (
  submission_id text PRIMARY KEY NOT NULL REFERENCES stage_completion_submissions(id) ON DELETE CASCADE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  completed_by text NOT NULL REFERENCES users(id),
  completion_source text NOT NULL,
  completed_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS stage_completion_records_project_idx ON stage_completion_records(project_id,completed_at);
