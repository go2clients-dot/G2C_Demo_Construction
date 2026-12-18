CREATE TABLE employee_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  role TEXT NOT NULL,
  form_data TEXT,
  documents TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  completed_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX employee_drafts_open_updated_idx ON employee_drafts(updated_at) WHERE completed_user_id IS NULL;
