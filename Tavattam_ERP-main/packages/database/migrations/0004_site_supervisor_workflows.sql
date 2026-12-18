ALTER TABLE `projects` ADD `construction_completed_at` text;
--> statement-breakpoint
ALTER TABLE `fund_transfers` ADD `reimbursement_claim_id` text REFERENCES `reimbursement_claims`(`id`);
--> statement-breakpoint
CREATE TABLE `stage_completion_submissions` (
  `id` text PRIMARY KEY NOT NULL, `project_id` text NOT NULL, `project_stage_id` text NOT NULL,
  `submitted_by` text NOT NULL, `actual_completion_date` text NOT NULL, `remarks` text NOT NULL,
  `status` text DEFAULT 'AWAITING_APPROVAL' NOT NULL, `reviewed_by` text, `reviewed_at` text,
  `review_remarks` text, `return_reason` text, `idempotency_key` text NOT NULL,
  `submitted_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`), FOREIGN KEY (`project_stage_id`) REFERENCES `project_stages`(`id`),
  FOREIGN KEY (`submitted_by`) REFERENCES `users`(`id`), FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stage_submission_idempotency_unique` ON `stage_completion_submissions` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX `stage_submission_queue_idx` ON `stage_completion_submissions` (`project_id`,`status`);
--> statement-breakpoint
CREATE UNIQUE INDEX `stage_submission_one_open_idx` ON `stage_completion_submissions` (`project_stage_id`) WHERE `status`='AWAITING_APPROVAL';
--> statement-breakpoint
CREATE TABLE `stage_completion_evidence` (
  `id` text PRIMARY KEY NOT NULL, `submission_id` text NOT NULL, `project_id` text NOT NULL, `r2_key` text NOT NULL,
  `file_name` text NOT NULL, `content_type` text NOT NULL, `size_bytes` integer NOT NULL, `checksum` text NOT NULL,
  `uploaded_by` text NOT NULL, `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`submission_id`) REFERENCES `stage_completion_submissions`(`id`), FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`), FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stage_evidence_r2_unique` ON `stage_completion_evidence` (`r2_key`);
--> statement-breakpoint
CREATE INDEX `stage_evidence_submission_idx` ON `stage_completion_evidence` (`submission_id`);
--> statement-breakpoint
CREATE TABLE `reimbursement_claims` (
  `id` text PRIMARY KEY NOT NULL, `project_id` text NOT NULL, `project_stage_id` text, `requester_user_id` text NOT NULL,
  `category` text NOT NULL, `description` text NOT NULL, `amount_paise` integer NOT NULL, `expense_date` text NOT NULL,
  `status` text DEFAULT 'PENDING' NOT NULL, `receipt_r2_key` text NOT NULL, `receipt_file_name` text NOT NULL,
  `receipt_content_type` text NOT NULL, `receipt_size_bytes` integer NOT NULL, `reviewed_by` text, `reviewed_at` text,
  `review_remarks` text, `paid_by` text, `paid_at` text, `idempotency_key` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL, `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`), FOREIGN KEY (`project_stage_id`) REFERENCES `project_stages`(`id`),
  FOREIGN KEY (`requester_user_id`) REFERENCES `users`(`id`), FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`), FOREIGN KEY (`paid_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reimbursement_idempotency_unique` ON `reimbursement_claims` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX `reimbursement_project_status_idx` ON `reimbursement_claims` (`project_id`,`status`);
--> statement-breakpoint
CREATE UNIQUE INDEX `fund_transfer_reimbursement_unique` ON `fund_transfers` (`reimbursement_claim_id`) WHERE `reimbursement_claim_id` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `daily_site_reports` (
  `id` text PRIMARY KEY NOT NULL, `project_id` text NOT NULL, `project_stage_id` text, `report_date` text NOT NULL,
  `work_completed` text NOT NULL, `work_in_progress` text NOT NULL, `labour_count` integer DEFAULT 0 NOT NULL,
  `workforce_summary` text DEFAULT '' NOT NULL, `materials_notes` text DEFAULT '' NOT NULL, `equipment_notes` text DEFAULT '' NOT NULL,
  `issues_delays` text DEFAULT '' NOT NULL, `next_day_plan` text NOT NULL, `status` text DEFAULT 'DRAFT' NOT NULL,
  `created_by` text NOT NULL, `supersedes_report_id` text, `submitted_at` text, `reviewed_by` text, `reviewed_at` text,
  `review_comments` text, `return_reason` text, `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL, `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`), FOREIGN KEY (`project_stage_id`) REFERENCES `project_stages`(`id`),
  FOREIGN KEY (`created_by`) REFERENCES `users`(`id`), FOREIGN KEY (`supersedes_report_id`) REFERENCES `daily_site_reports`(`id`), FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE INDEX `site_reports_project_date_idx` ON `daily_site_reports` (`project_id`,`report_date`);
--> statement-breakpoint
CREATE INDEX `site_reports_status_idx` ON `daily_site_reports` (`status`,`created_at`);
--> statement-breakpoint
CREATE TABLE `site_report_photos` (
  `id` text PRIMARY KEY NOT NULL, `report_id` text NOT NULL, `project_id` text NOT NULL, `project_stage_id` text,
  `r2_key` text NOT NULL, `file_name` text NOT NULL, `content_type` text NOT NULL, `size_bytes` integer NOT NULL,
  `checksum` text NOT NULL, `uploaded_by` text NOT NULL, `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`report_id`) REFERENCES `daily_site_reports`(`id`), FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`),
  FOREIGN KEY (`project_stage_id`) REFERENCES `project_stages`(`id`), FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_report_photo_r2_unique` ON `site_report_photos` (`r2_key`);
--> statement-breakpoint
CREATE INDEX `site_report_photo_report_idx` ON `site_report_photos` (`report_id`);
--> statement-breakpoint
CREATE TABLE `notifications` (
  `id` text PRIMARY KEY NOT NULL, `user_id` text NOT NULL, `project_id` text, `type` text NOT NULL,
  `title` text NOT NULL, `message` text NOT NULL, `target_path` text, `read_at` text, `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`), FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`)
);
--> statement-breakpoint
CREATE INDEX `notifications_user_read_idx` ON `notifications` (`user_id`,`read_at`,`created_at`);
--> statement-breakpoint
ALTER TABLE `activity_logs` RENAME TO `activity_logs_legacy`;
--> statement-breakpoint
CREATE TABLE `activity_logs` (
  `id` text PRIMARY KEY NOT NULL, `project_id` text, `actor_id` text NOT NULL, `action_type` text NOT NULL,
  `target_type` text NOT NULL, `target_id` text NOT NULL, `before_json` text, `after_json` text, `notes` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`), FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
INSERT INTO `activity_logs` SELECT * FROM `activity_logs_legacy`;
--> statement-breakpoint
DROP TABLE `activity_logs_legacy`;
--> statement-breakpoint
CREATE INDEX `activity_logs_project_idx` ON `activity_logs` (`project_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `activity_logs_actor_idx` ON `activity_logs` (`actor_id`,`created_at`);
