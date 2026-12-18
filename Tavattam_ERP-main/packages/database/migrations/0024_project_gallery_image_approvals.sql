CREATE TABLE IF NOT EXISTS `project_image_client_approvals` (
  `id` text PRIMARY KEY NOT NULL,
  `project_id` text NOT NULL,
  `image_id` text NOT NULL,
  `image_type` text NOT NULL,
  `is_approved` integer DEFAULT 1 NOT NULL,
  `approved_by` text NOT NULL,
  `approved_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `revoked_by` text,
  `revoked_at` text,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`),
  FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`),
  FOREIGN KEY (`revoked_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `project_image_approvals_img_idx` ON `project_image_client_approvals` (`image_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_image_approvals_proj_idx` ON `project_image_client_approvals` (`project_id`, `is_approved`);

