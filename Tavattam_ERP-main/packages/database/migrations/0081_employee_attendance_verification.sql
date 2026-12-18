ALTER TABLE employees ADD COLUMN attendance_gps_enabled INTEGER CHECK (attendance_gps_enabled IN (0, 1));
--> statement-breakpoint
ALTER TABLE employees ADD COLUMN attendance_selfie_enabled INTEGER CHECK (attendance_selfie_enabled IN (0, 1));
--> statement-breakpoint
ALTER TABLE employees ADD COLUMN attendance_ip_enabled INTEGER CHECK (attendance_ip_enabled IN (0, 1));
--> statement-breakpoint
ALTER TABLE attendance_settings ADD COLUMN selfie_attendance_enabled INTEGER NOT NULL DEFAULT 0 CHECK (selfie_attendance_enabled IN (0, 1));
