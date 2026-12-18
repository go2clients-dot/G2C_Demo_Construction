ALTER TABLE users ADD COLUMN emergency_contact_number TEXT;
ALTER TABLE users ADD COLUMN bank_account_number TEXT;
ALTER TABLE users ADD COLUMN bank_name TEXT;
ALTER TABLE users ADD COLUMN bank_ifsc_code TEXT;
ALTER TABLE users ADD COLUMN bank_branch_name TEXT;
--> statement-breakpoint
CREATE TABLE `user_documents` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE CASCADE,
  `r2_key` text NOT NULL,
  `file_name` text NOT NULL,
  `content_type` text NOT NULL,
  `size_bytes` integer NOT NULL,
  `checksum` text NOT NULL,
  `uploaded_by` text NOT NULL REFERENCES `users`(`id`),
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_documents_r2_key_unique` ON `user_documents` (`r2_key`);
--> statement-breakpoint
CREATE INDEX `user_documents_user_idx` ON `user_documents` (`user_id`, `created_at`);
