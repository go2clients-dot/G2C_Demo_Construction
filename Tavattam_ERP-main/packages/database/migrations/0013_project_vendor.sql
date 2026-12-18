ALTER TABLE `projects` ADD `vendor_id` text REFERENCES `vendors`(`id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `projects_vendor_id_idx` ON `projects` (`vendor_id`);

