ALTER TABLE projects ADD COLUMN internal_approved_at text;
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN internal_approved_by text REFERENCES users(id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS projects_internal_approved_by_idx ON projects(internal_approved_by);
