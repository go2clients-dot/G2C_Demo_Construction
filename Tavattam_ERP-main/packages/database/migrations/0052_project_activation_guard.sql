CREATE TABLE IF NOT EXISTS project_activation_records (
  project_id text PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  activated_by text NOT NULL REFERENCES users(id),
  activation_source text NOT NULL,
  activated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS project_activation_records_actor_idx ON project_activation_records(activated_by);
