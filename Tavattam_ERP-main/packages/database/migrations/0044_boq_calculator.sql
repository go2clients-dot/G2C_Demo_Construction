PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS `boq_templates` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `project_type` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `is_default` integer NOT NULL DEFAULT 0,
  `is_active` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS `boq_template_items` (
  `id` text PRIMARY KEY NOT NULL,
  `template_id` text NOT NULL REFERENCES `boq_templates`(`id`) ON DELETE CASCADE,
  `category_code` text NOT NULL,
  `category_name` text NOT NULL,
  `item_code` text NOT NULL,
  `name` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `unit` text NOT NULL,
  `formula_type` text NOT NULL,
  `formula_expression` text,
  `measurement_fields_json` text NOT NULL DEFAULT '[]',
  `allows_deductions` integer NOT NULL DEFAULT 0,
  `display_order` integer NOT NULL DEFAULT 0,
  `created_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS `boq_estimates` (
  `id` text PRIMARY KEY NOT NULL,
  `reference_number` text NOT NULL,
  `client_id` text NOT NULL REFERENCES `clients`(`id`),
  `project_type` text NOT NULL,
  `status` text NOT NULL DEFAULT 'DRAFT',
  `estimate_date` text NOT NULL,
  `subtotal_paise` integer NOT NULL DEFAULT 0,
  `gst_percent` real,
  `contingency_percent` real,
  `overhead_percent` real,
  `discount_percent` real,
  `grand_total_paise` integer NOT NULL DEFAULT 0,
  `created_by` text NOT NULL REFERENCES `users`(`id`),
  `finalized_at` text,
  `created_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS `boq_sections` (
  `id` text PRIMARY KEY NOT NULL,
  `estimate_id` text NOT NULL REFERENCES `boq_estimates`(`id`) ON DELETE CASCADE,
  `code` text NOT NULL,
  `name` text NOT NULL,
  `display_order` integer NOT NULL DEFAULT 0,
  `subtotal_paise` integer NOT NULL DEFAULT 0,
  `created_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS `boq_items` (
  `id` text PRIMARY KEY NOT NULL,
  `section_id` text NOT NULL REFERENCES `boq_sections`(`id`) ON DELETE CASCADE,
  `item_code` text NOT NULL,
  `name` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `unit` text NOT NULL,
  `formula_type` text NOT NULL,
  `formula_expression` text,
  `measurement_fields_json` text NOT NULL DEFAULT '[]',
  `quantity` real NOT NULL DEFAULT 0,
  `rate_paise` integer,
  `amount_paise` integer,
  `display_order` integer NOT NULL DEFAULT 0,
  `is_custom` integer NOT NULL DEFAULT 0,
  `created_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS `boq_measurements` (
  `id` text PRIMARY KEY NOT NULL,
  `item_id` text NOT NULL REFERENCES `boq_items`(`id`) ON DELETE CASCADE,
  `kind` text NOT NULL DEFAULT 'ADDITION',
  `label` text NOT NULL DEFAULT '',
  `length_unit` text NOT NULL DEFAULT 'm',
  `values_json` text NOT NULL,
  `calculated_quantity` real NOT NULL DEFAULT 0,
  `display_order` integer NOT NULL DEFAULT 0,
  `created_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS `boq_templates_project_type_default_unique` ON `boq_templates` (`project_type`) WHERE `is_default` = 1 AND `is_active` = 1;
CREATE UNIQUE INDEX IF NOT EXISTS `boq_template_item_code_unique` ON `boq_template_items` (`template_id`, `item_code`);
CREATE UNIQUE INDEX IF NOT EXISTS `boq_estimates_reference_unique` ON `boq_estimates` (`reference_number`);
CREATE INDEX IF NOT EXISTS `boq_estimates_client_idx` ON `boq_estimates` (`client_id`, `updated_at`);
CREATE INDEX IF NOT EXISTS `boq_estimates_status_idx` ON `boq_estimates` (`status`, `updated_at`);
CREATE UNIQUE INDEX IF NOT EXISTS `boq_sections_estimate_code_unique` ON `boq_sections` (`estimate_id`, `code`);
CREATE INDEX IF NOT EXISTS `boq_items_section_idx` ON `boq_items` (`section_id`, `display_order`);
CREATE INDEX IF NOT EXISTS `boq_measurements_item_idx` ON `boq_measurements` (`item_id`, `display_order`);

INSERT OR IGNORE INTO `boq_templates` (`id`, `name`, `project_type`, `description`, `is_default`) VALUES
('boq_tpl_residential', 'Residential Building Standard BOQ', 'Residential Building', 'Standard building construction work items', 1),
('boq_tpl_commercial', 'Commercial Building Standard BOQ', 'Commercial Building', 'Standard commercial construction work items', 1),
('boq_tpl_industrial', 'Industrial Building Standard BOQ', 'Industrial Building', 'Standard industrial construction work items', 1),
('boq_tpl_renovation', 'Renovation Standard BOQ', 'Renovation', 'Standard renovation work items', 1),
('boq_tpl_custom', 'Custom Project Standard BOQ', 'Custom Project', 'General construction work items', 1);

-- Template rows are idempotently copied to every project type. A VALUES CTE
-- avoids Cloudflare D1's compound-SELECT limit while retaining one seed source.
WITH `default_items` (`category_code`,`category_name`,`item_code`,`name`,`description`,`unit`,`formula_type`,`fields`,`deductions`,`sort_order`) AS (VALUES
  ('A','Earthwork','A.1','Earthwork Excavation','Excavation in soil to required lines and levels, including dressing and disposal within site.','m³','COUNT_LWH','["number","length","width","depth"]',1,101),
  ('A','Earthwork','A.2','Earth Filling and Compaction','Approved earth filling in layers, watered and mechanically compacted.','m³','COUNT_LWH','["number","length","width","depth"]',1,102),
  ('A','Earthwork','A.3','Backfilling Around Foundation','Selected excavated earth returned around foundations and compacted in layers.','m³','COUNT_LWH','["number","length","width","depth"]',1,103),
  ('A','Earthwork','A.4','Disposal of Surplus Earth','Loading and disposal of surplus excavated material to an approved location.','m³','COUNT_LWH','["number","length","width","depth"]',0,104),
  ('B','Foundation Works','B.1','Plain Cement Concrete (PCC)','PCC levelling course below foundations, complete to specified thickness.','m³','COUNT_LWH','["number","length","width","thickness"]',1,201),
  ('B','Foundation Works','B.2','RCC Footing','Reinforced cement concrete in isolated or combined footings, excluding reinforcement.','m³','COUNT_LWH','["number","length","width","depth"]',1,202),
  ('B','Foundation Works','B.3','Foundation Masonry','Stone or block masonry in foundation and plinth in specified mortar.','m³','COUNT_LWH','["number","length","width","height"]',1,203),
  ('C','RCC Works','C.1','Columns','RCC columns including placing, vibrating and curing; reinforcement and formwork measured separately.','m³','COUNT_LWH','["number","length","width","height"]',1,301),
  ('C','RCC Works','C.2','Beams','RCC beams including placing, vibrating and curing; reinforcement and formwork measured separately.','m³','COUNT_LWH','["number","length","width","height"]',1,302),
  ('C','RCC Works','C.3','Roof Slabs','RCC roof slab including placing, vibrating and curing.','m³','COUNT_LWH','["number","length","width","thickness"]',1,303),
  ('C','RCC Works','C.4','Lintels','RCC lintels over openings, excluding reinforcement and formwork.','m³','COUNT_LWH','["number","length","width","height"]',1,304),
  ('C','RCC Works','C.5','Staircases','RCC waist slab and landings measured by concrete volume.','m³','COUNT_LWH','["number","length","width","thickness"]',1,305),
  ('D','Reinforcement and Formwork','D.1','Reinforcement Steel','Cutting, bending, placing and binding reinforcement; weight calculated from actual bar diameter and cutting length.','kg','REINFORCEMENT','["diameter","quantity","cuttingLength"]',0,401),
  ('D','Reinforcement and Formwork','D.2','Foundation Formwork','Centering and shuttering to sides of footings and foundations.','m²','COUNT_LH','["number","length","height"]',1,402),
  ('D','Reinforcement and Formwork','D.3','Column, Beam and Slab Formwork','Centering, shuttering, propping and removal for RCC members.','m²','COUNT_LW','["number","length","width"]',1,403),
  ('E','Masonry Works','E.1','External Wall Masonry','Brick or block masonry in external walls in specified mortar.','m³','COUNT_LWH','["number","length","width","height"]',1,501),
  ('E','Masonry Works','E.2','Internal Partition Masonry','Brick or block masonry in internal partitions.','m²','COUNT_LH','["number","length","height"]',1,502),
  ('F','Plastering Works','F.1','Internal Wall Plaster','Cement plaster to internal wall surfaces including scaffolding and curing.','m²','COUNT_LH','["number","length","height"]',1,601),
  ('F','Plastering Works','F.2','External Wall Plaster','Weather-resistant cement plaster to external wall surfaces.','m²','COUNT_LH','["number","length","height"]',1,602),
  ('G','Waterproofing Works','G.1','Terrace Waterproofing','Approved waterproofing treatment to terrace including protective screed.','m²','COUNT_LW','["number","length","width"]',1,701),
  ('G','Waterproofing Works','G.2','Toilet Waterproofing','Waterproofing treatment to toilet floors and wet-area upturns.','m²','COUNT_LW','["number","length","width"]',1,702),
  ('H','Flooring and Tiling','H.1','Floor Tiling','Supply and laying of specified floor tiles including adhesive, joints and cleaning.','m²','COUNT_LW','["number","length","width"]',1,801),
  ('H','Flooring and Tiling','H.2','Wall Tiling','Supply and fixing of wall tiles including adhesive and grouting.','m²','COUNT_LH','["number","length","height"]',1,802),
  ('I','Doors and Windows','I.1','Doors','Supply and installation of complete door units including frame, shutter and standard hardware.','No.','MANUAL','["quantity"]',0,901),
  ('I','Doors and Windows','I.2','Windows and Ventilators','Supply and installation of complete window or ventilator units including glazing and hardware.','m²','COUNT_LH','["number","length","height"]',0,902),
  ('J','Painting Works','J.1','Internal Painting','Surface preparation, primer and approved coats of interior paint.','m²','COUNT_LH','["number","length","height"]',1,1001),
  ('J','Painting Works','J.2','External Painting','Surface preparation, primer and approved coats of exterior-grade paint.','m²','COUNT_LH','["number","length","height"]',1,1002),
  ('K','Plumbing and Sanitary Works','K.1','Water Supply Piping','Supply, laying, jointing and testing of water supply pipework.','m','COUNT_L','["number","length"]',0,1101),
  ('K','Plumbing and Sanitary Works','K.2','Sanitary Fixtures','Supply, fixing, connection and testing of sanitary fixtures.','No.','MANUAL','["quantity"]',0,1102),
  ('L','Electrical Works','L.1','Conduit and Wiring','Supply and installation of conduit, wiring and accessories by measured circuit length.','m','COUNT_L','["number","length"]',0,1201),
  ('L','Electrical Works','L.2','Electrical Points','Complete light, fan, socket or power points including accessories.','Point','MANUAL','["quantity"]',0,1202),
  ('M','External Development Works','M.1','External Paving','Prepared sub-base and approved paving to external areas.','m²','COUNT_LW','["number","length","width"]',1,1301),
  ('M','External Development Works','M.2','Stormwater Drain','Excavation and construction of stormwater drain to specified section.','m','COUNT_L','["number","length"]',0,1302),
  ('N','Miscellaneous Works','N.1','Site Cleaning and Handover','Final removal of debris, cleaning and preparation for handover.','LS','MANUAL','["quantity"]',0,1401),
  ('N','Miscellaneous Works','N.2','Provisional Miscellaneous Work','Approved miscellaneous work not included elsewhere, measured as an entered quantity.','LS','MANUAL','["quantity"]',0,1402)
)
INSERT OR IGNORE INTO `boq_template_items` (`id`,`template_id`,`category_code`,`category_name`,`item_code`,`name`,`description`,`unit`,`formula_type`,`measurement_fields_json`,`allows_deductions`,`display_order`)
SELECT 'boq_ti_' || substr(t.id,9) || '_' || i.item_code, t.id, i.category_code, i.category_name, i.item_code, i.name, i.description, i.unit, i.formula_type, i.fields, i.deductions, i.sort_order
FROM `boq_templates` t CROSS JOIN `default_items` i;
