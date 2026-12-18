ALTER TABLE `employee_purchase_items` ADD COLUMN `material_id` text REFERENCES `materials`(`id`);
