ALTER TABLE attendance_settings ADD COLUMN geofence_rules text CHECK (geofence_rules IS NULL OR json_valid(geofence_rules));
--> statement-breakpoint
ALTER TABLE employee_attendance_records ADD COLUMN geofence_results text CHECK (geofence_results IS NULL OR json_valid(geofence_results));
--> statement-breakpoint
ALTER TABLE employee_attendance_gps_attempts ADD COLUMN geofence_evidence text CHECK (geofence_evidence IS NULL OR json_valid(geofence_evidence));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_attendance_geofence_attempts_date
  ON employee_attendance_gps_attempts (attendance_date, employee_id) WHERE geofence_evidence IS NOT NULL;
