CREATE TABLE IF NOT EXISTS `stage_progress_updates` (
  `id` text PRIMARY KEY NOT NULL,
  `project_id` text NOT NULL,
  `project_stage_id` text NOT NULL,
  `project_sub_stage_id` text,
  `submitted_by` text NOT NULL,
  `description` text NOT NULL,
  `remarks` text DEFAULT '' NOT NULL,
  `status` text DEFAULT 'PENDING_REVIEW' NOT NULL,
  `submitted_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `reviewed_by` text,
  `reviewed_at` text,
  `review_notes` text,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`),
  FOREIGN KEY (`project_stage_id`) REFERENCES `project_stages`(`id`),
  FOREIGN KEY (`project_sub_stage_id`) REFERENCES `project_sub_stages`(`id`),
  FOREIGN KEY (`submitted_by`) REFERENCES `users`(`id`),
  FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `stage_progress_project_idx` ON `stage_progress_updates` (`project_id`, `project_stage_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `stage_progress_status_idx` ON `stage_progress_updates` (`status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `stage_progress_photos` (
  `id` text PRIMARY KEY NOT NULL,
  `progress_update_id` text,
  `submission_id` text,
  `project_id` text NOT NULL,
  `project_stage_id` text NOT NULL,
  `project_sub_stage_id` text,
  `r2_key` text NOT NULL,
  `file_name` text NOT NULL,
  `content_type` text NOT NULL,
  `size_bytes` integer NOT NULL,
  `checksum` text NOT NULL,
  `uploaded_by` text NOT NULL,
  `is_approved` integer DEFAULT 0 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`progress_update_id`) REFERENCES `stage_progress_updates`(`id`),
  FOREIGN KEY (`submission_id`) REFERENCES `stage_completion_submissions`(`id`),
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`),
  FOREIGN KEY (`project_stage_id`) REFERENCES `project_stages`(`id`),
  FOREIGN KEY (`project_sub_stage_id`) REFERENCES `project_sub_stages`(`id`),
  FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `stage_progress_photos_stage_idx` ON `stage_progress_photos` (`project_stage_id`, `is_approved`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `stage_progress_photos_update_idx` ON `stage_progress_photos` (`progress_update_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `stage_progress_photos_r2_unique` ON `stage_progress_photos` (`r2_key`);

