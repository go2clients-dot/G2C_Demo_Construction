-- Keep the existing master and register free-form types used by legacy vendors.
INSERT INTO vendor_types (id, name, code, description, is_active)
SELECT lower(hex(randomblob(16))), legacy.name, 'VT_' || upper(hex(randomblob(16))), '', 1
FROM (
  SELECT MIN(TRIM(vendor_type)) AS name
  FROM vendors
  WHERE vendor_type_id IS NULL AND TRIM(vendor_type) <> ''
  GROUP BY TRIM(vendor_type) COLLATE NOCASE
) AS legacy
WHERE NOT EXISTS (
  SELECT 1 FROM vendor_types
  WHERE TRIM(name) = legacy.name COLLATE NOCASE OR code = legacy.name COLLATE NOCASE
);

-- Preserve existing associations and the original free-form value.
UPDATE vendors
SET vendor_type_id = COALESCE(
  (SELECT id FROM vendor_types WHERE code = TRIM(vendors.vendor_type) COLLATE NOCASE),
  (SELECT id FROM vendor_types WHERE TRIM(name) = TRIM(vendors.vendor_type) COLLATE NOCASE ORDER BY id LIMIT 1)
)
WHERE vendor_type_id IS NULL AND TRIM(vendor_type) <> '';
