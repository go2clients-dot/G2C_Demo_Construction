PRAGMA foreign_keys = ON;

ALTER TABLE `boq_items` ADD COLUMN `material_rate_paise` integer;
ALTER TABLE `boq_items` ADD COLUMN `labour_rate_paise` integer;

-- Finalized BOQs keep their reference number when edited. The API archives
-- the complete finalized document here before replacing the live record.
CREATE TABLE IF NOT EXISTS `boq_estimate_versions` (
  `id` text PRIMARY KEY NOT NULL,
  `estimate_id` text NOT NULL REFERENCES `boq_estimates`(`id`),
  `version_number` integer NOT NULL,
  `reference_number` text NOT NULL,
  `snapshot_json` text NOT NULL,
  `finalized_at` text NOT NULL,
  `archived_by` text NOT NULL REFERENCES `users`(`id`),
  `archived_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS `boq_estimate_versions_number_unique` ON `boq_estimate_versions` (`estimate_id`, `version_number`);
CREATE INDEX IF NOT EXISTS `boq_estimate_versions_reference_idx` ON `boq_estimate_versions` (`reference_number`);
