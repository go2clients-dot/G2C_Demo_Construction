PRAGMA foreign_keys = ON;

-- Add Preliminary Works to every active default template without duplicating rows.
INSERT OR IGNORE INTO `boq_template_items`
  (`id`,`template_id`,`category_code`,`category_name`,`item_code`,`name`,`description`,`unit`,`formula_type`,`measurement_fields_json`,`allows_deductions`,`display_order`)
SELECT 'boq_ti_' || substr(id,9) || '_P.1', id, 'P', 'Preliminary Works', 'P.1',
  'Site Clearing', 'Clearing the construction area of vegetation, rubbish and surface obstructions, including disposal within the specified lead.',
  'm²', 'COUNT_LW', '["number","length","width"]', 1, 1
FROM `boq_templates` WHERE `is_default` = 1 AND `is_active` = 1;

INSERT OR IGNORE INTO `boq_template_items`
  (`id`,`template_id`,`category_code`,`category_name`,`item_code`,`name`,`description`,`unit`,`formula_type`,`measurement_fields_json`,`allows_deductions`,`display_order`)
SELECT 'boq_ti_' || substr(id,9) || '_P.2', id, 'P', 'Preliminary Works', 'P.2',
  'Setting Out', 'Setting out building lines, grid references and levels from approved drawings and established benchmarks.',
  'm²', 'COUNT_LW', '["number","length","width"]', 1, 2
FROM `boq_templates` WHERE `is_default` = 1 AND `is_active` = 1;

INSERT OR IGNORE INTO `boq_template_items`
  (`id`,`template_id`,`category_code`,`category_name`,`item_code`,`name`,`description`,`unit`,`formula_type`,`measurement_fields_json`,`allows_deductions`,`display_order`)
SELECT 'boq_ti_' || substr(id,9) || '_P.3', id, 'P', 'Preliminary Works', 'P.3',
  'Mobilisation and Temporary Facilities', 'Mobilisation, temporary site office, safety arrangements, utilities and demobilisation as specified.',
  'LS', 'LUMP_SUM', '["quantity"]', 0, 3
FROM `boq_templates` WHERE `is_default` = 1 AND `is_active` = 1;

-- Refine item-specific methods while retaining stable template item IDs and codes.
UPDATE `boq_template_items` SET
  `formula_type` = 'WALL_VOLUME', `unit` = 'm³',
  `measurement_fields_json` = '["number","length","height","thickness"]',
  `updated_at` = CURRENT_TIMESTAMP
WHERE `item_code` IN ('B.3','E.1');

UPDATE `boq_template_items` SET
  `formula_type` = 'WALL_AREA', `unit` = 'm²',
  `measurement_fields_json` = '["number","length","height","faces"]',
  `updated_at` = CURRENT_TIMESTAMP
WHERE `item_code` IN ('E.2','F.1','F.2','J.1','J.2');

UPDATE `boq_template_items` SET
  `measurement_fields_json` = '["number","cuttingLength","diameter"]',
  `updated_at` = CURRENT_TIMESTAMP
WHERE `item_code` = 'D.1';

UPDATE `boq_template_items` SET `allows_deductions` = 1, `updated_at` = CURRENT_TIMESTAMP
WHERE `formula_type` <> 'LUMP_SUM';

-- A circular concrete item exposes the specialised formula without assuming dimensions.
INSERT OR IGNORE INTO `boq_template_items`
  (`id`,`template_id`,`category_code`,`category_name`,`item_code`,`name`,`description`,`unit`,`formula_type`,`measurement_fields_json`,`allows_deductions`,`display_order`)
SELECT 'boq_ti_' || substr(id,9) || '_C.6', id, 'C', 'RCC Works', 'C.6',
  'Circular RCC Members', 'Reinforced cement concrete in circular columns, pedestals or similar members; reinforcement and formwork measured separately.',
  'm³', 'CIRCULAR_VOLUME', '["number","radius","height"]', 1, 306
FROM `boq_templates` WHERE `is_default` = 1 AND `is_active` = 1;
