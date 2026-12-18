ALTER TABLE employee_tracking_settings ADD COLUMN tracking_distance_meters integer NOT NULL DEFAULT 50 CHECK (tracking_distance_meters >= 25);
--> statement-breakpoint
ALTER TABLE employee_tracking_sessions ADD COLUMN last_heartbeat_at text;
--> statement-breakpoint
ALTER TABLE employee_tracking_sessions ADD COLUMN last_location_sample text;
--> statement-breakpoint
ALTER TABLE employee_tracking_sessions ADD COLUMN ingest_revision integer NOT NULL DEFAULT 0;
