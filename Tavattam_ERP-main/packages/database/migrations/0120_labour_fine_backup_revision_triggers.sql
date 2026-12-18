-- Rebuild migrations 0117-0119 preserve labour fine data but recreate the
-- backup revision triggers that were attached to the original table.
CREATE TRIGGER "erp_backup_insert_labour_attendance_fines" AFTER INSERT ON "labour_attendance_fines"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_attendance_fines" AFTER UPDATE ON "labour_attendance_fines"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_attendance_fines" AFTER DELETE ON "labour_attendance_fines"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
