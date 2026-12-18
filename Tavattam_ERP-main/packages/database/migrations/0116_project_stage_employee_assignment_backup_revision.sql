CREATE TRIGGER "erp_backup_insert_project_stage_employee_assignments" AFTER INSERT ON "project_stage_employee_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_update_project_stage_employee_assignments" AFTER UPDATE ON "project_stage_employee_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_delete_project_stage_employee_assignments" AFTER DELETE ON "project_stage_employee_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
