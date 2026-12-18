-- Keep these triggers in the same migration as any future recoverable table.
-- Captured table writes and their revision increments commit together in D1.
-- Runtime credentials and backup catalogue writes are outside the recovery dataset.
CREATE TABLE erp_backup_source_revision (
  id INTEGER PRIMARY KEY,
  revision INTEGER NOT NULL,
  CONSTRAINT erp_backup_source_revision_singleton CHECK (id = 1)
);
INSERT INTO erp_backup_source_revision (id, revision) VALUES (1, 0);

CREATE TRIGGER "erp_backup_insert_Plan" AFTER INSERT ON "Plan"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_Plan" AFTER UPDATE ON "Plan"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_Plan" AFTER DELETE ON "Plan"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_activity_logs" AFTER INSERT ON "activity_logs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_activity_logs" AFTER UPDATE ON "activity_logs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_activity_logs" AFTER DELETE ON "activity_logs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_approval_requests" AFTER INSERT ON "approval_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_approval_requests" AFTER UPDATE ON "approval_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_approval_requests" AFTER DELETE ON "approval_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_attendance_settings" AFTER INSERT ON "attendance_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_attendance_settings" AFTER UPDATE ON "attendance_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_attendance_settings" AFTER DELETE ON "attendance_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_automated_attendance_no_show_cursor" AFTER INSERT ON "automated_attendance_no_show_cursor"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_automated_attendance_no_show_cursor" AFTER UPDATE ON "automated_attendance_no_show_cursor"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_automated_attendance_no_show_cursor" AFTER DELETE ON "automated_attendance_no_show_cursor"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_automated_attendance_payroll_sync" AFTER INSERT ON "automated_attendance_payroll_sync"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_automated_attendance_payroll_sync" AFTER UPDATE ON "automated_attendance_payroll_sync"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_automated_attendance_payroll_sync" AFTER DELETE ON "automated_attendance_payroll_sync"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_automated_attendance_period_events" AFTER INSERT ON "automated_attendance_period_events"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_automated_attendance_period_events" AFTER UPDATE ON "automated_attendance_period_events"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_automated_attendance_period_events" AFTER DELETE ON "automated_attendance_period_events"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_boq_custom_library_items" AFTER INSERT ON "boq_custom_library_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_boq_custom_library_items" AFTER UPDATE ON "boq_custom_library_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_boq_custom_library_items" AFTER DELETE ON "boq_custom_library_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_boq_estimate_versions" AFTER INSERT ON "boq_estimate_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_boq_estimate_versions" AFTER UPDATE ON "boq_estimate_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_boq_estimate_versions" AFTER DELETE ON "boq_estimate_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_boq_estimates" AFTER INSERT ON "boq_estimates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_boq_estimates" AFTER UPDATE ON "boq_estimates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_boq_estimates" AFTER DELETE ON "boq_estimates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_boq_items" AFTER INSERT ON "boq_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_boq_items" AFTER UPDATE ON "boq_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_boq_items" AFTER DELETE ON "boq_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_boq_measurements" AFTER INSERT ON "boq_measurements"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_boq_measurements" AFTER UPDATE ON "boq_measurements"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_boq_measurements" AFTER DELETE ON "boq_measurements"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_boq_sections" AFTER INSERT ON "boq_sections"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_boq_sections" AFTER UPDATE ON "boq_sections"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_boq_sections" AFTER DELETE ON "boq_sections"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_boq_template_items" AFTER INSERT ON "boq_template_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_boq_template_items" AFTER UPDATE ON "boq_template_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_boq_template_items" AFTER DELETE ON "boq_template_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_boq_templates" AFTER INSERT ON "boq_templates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_boq_templates" AFTER UPDATE ON "boq_templates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_boq_templates" AFTER DELETE ON "boq_templates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_client_payment_submissions" AFTER INSERT ON "client_payment_submissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_client_payment_submissions" AFTER UPDATE ON "client_payment_submissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_client_payment_submissions" AFTER DELETE ON "client_payment_submissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_client_permission_reconciliations" AFTER INSERT ON "client_permission_reconciliations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_client_permission_reconciliations" AFTER UPDATE ON "client_permission_reconciliations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_client_permission_reconciliations" AFTER DELETE ON "client_permission_reconciliations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_client_portal_permissions" AFTER INSERT ON "client_portal_permissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_client_portal_permissions" AFTER UPDATE ON "client_portal_permissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_client_portal_permissions" AFTER DELETE ON "client_portal_permissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_clients" AFTER INSERT ON "clients"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_clients" AFTER UPDATE ON "clients"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_clients" AFTER DELETE ON "clients"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_company_wallet_fundings" AFTER INSERT ON "company_wallet_fundings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_company_wallet_fundings" AFTER UPDATE ON "company_wallet_fundings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_company_wallet_fundings" AFTER DELETE ON "company_wallet_fundings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_daily_site_reports" AFTER INSERT ON "daily_site_reports"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_daily_site_reports" AFTER UPDATE ON "daily_site_reports"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_daily_site_reports" AFTER DELETE ON "daily_site_reports"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_daily_task_photos" AFTER INSERT ON "daily_task_photos"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_daily_task_photos" AFTER UPDATE ON "daily_task_photos"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_daily_task_photos" AFTER DELETE ON "daily_task_photos"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_daily_task_updates" AFTER INSERT ON "daily_task_updates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_daily_task_updates" AFTER UPDATE ON "daily_task_updates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_daily_task_updates" AFTER DELETE ON "daily_task_updates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_departments" AFTER INSERT ON "departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_departments" AFTER UPDATE ON "departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_departments" AFTER DELETE ON "departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_document_versions" AFTER INSERT ON "document_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_document_versions" AFTER UPDATE ON "document_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_document_versions" AFTER DELETE ON "document_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_attendance_gps_attempts" AFTER INSERT ON "employee_attendance_gps_attempts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_attendance_gps_attempts" AFTER UPDATE ON "employee_attendance_gps_attempts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_attendance_gps_attempts" AFTER DELETE ON "employee_attendance_gps_attempts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_attendance_history" AFTER INSERT ON "employee_attendance_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_attendance_history" AFTER UPDATE ON "employee_attendance_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_attendance_history" AFTER DELETE ON "employee_attendance_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_attendance_records" AFTER INSERT ON "employee_attendance_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_attendance_records" AFTER UPDATE ON "employee_attendance_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_attendance_records" AFTER DELETE ON "employee_attendance_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_drafts" AFTER INSERT ON "employee_drafts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_drafts" AFTER UPDATE ON "employee_drafts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_drafts" AFTER DELETE ON "employee_drafts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_early_departure_policies" AFTER INSERT ON "employee_early_departure_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_early_departure_policies" AFTER UPDATE ON "employee_early_departure_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_early_departure_policies" AFTER DELETE ON "employee_early_departure_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_early_departure_policy_assignments" AFTER INSERT ON "employee_early_departure_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_early_departure_policy_assignments" AFTER UPDATE ON "employee_early_departure_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_early_departure_policy_assignments" AFTER DELETE ON "employee_early_departure_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_fund_requests" AFTER INSERT ON "employee_fund_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_fund_requests" AFTER UPDATE ON "employee_fund_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_fund_requests" AFTER DELETE ON "employee_fund_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_holiday_group_assignments" AFTER INSERT ON "employee_holiday_group_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_holiday_group_assignments" AFTER UPDATE ON "employee_holiday_group_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_holiday_group_assignments" AFTER DELETE ON "employee_holiday_group_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_holiday_group_versions" AFTER INSERT ON "employee_holiday_group_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_holiday_group_versions" AFTER UPDATE ON "employee_holiday_group_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_holiday_group_versions" AFTER DELETE ON "employee_holiday_group_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_holiday_groups" AFTER INSERT ON "employee_holiday_groups"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_holiday_groups" AFTER UPDATE ON "employee_holiday_groups"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_holiday_groups" AFTER DELETE ON "employee_holiday_groups"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_late_policies" AFTER INSERT ON "employee_late_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_late_policies" AFTER UPDATE ON "employee_late_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_late_policies" AFTER DELETE ON "employee_late_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_late_policy_assignments" AFTER INSERT ON "employee_late_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_late_policy_assignments" AFTER UPDATE ON "employee_late_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_late_policy_assignments" AFTER DELETE ON "employee_late_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_leave_balance_transition_items" AFTER INSERT ON "employee_leave_balance_transition_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_leave_balance_transition_items" AFTER UPDATE ON "employee_leave_balance_transition_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_leave_balance_transition_items" AFTER DELETE ON "employee_leave_balance_transition_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_leave_balance_transitions" AFTER INSERT ON "employee_leave_balance_transitions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_leave_balance_transitions" AFTER UPDATE ON "employee_leave_balance_transitions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_leave_balance_transitions" AFTER DELETE ON "employee_leave_balance_transitions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_leave_balances" AFTER INSERT ON "employee_leave_balances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_leave_balances" AFTER UPDATE ON "employee_leave_balances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_leave_balances" AFTER DELETE ON "employee_leave_balances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_leave_period_usage" AFTER INSERT ON "employee_leave_period_usage"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_leave_period_usage" AFTER UPDATE ON "employee_leave_period_usage"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_leave_period_usage" AFTER DELETE ON "employee_leave_period_usage"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_leave_policy_assignments" AFTER INSERT ON "employee_leave_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_leave_policy_assignments" AFTER UPDATE ON "employee_leave_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_leave_policy_assignments" AFTER DELETE ON "employee_leave_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_leave_policy_groups" AFTER INSERT ON "employee_leave_policy_groups"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_leave_policy_groups" AFTER UPDATE ON "employee_leave_policy_groups"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_leave_policy_groups" AFTER DELETE ON "employee_leave_policy_groups"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_leave_policy_transition_schedule" AFTER INSERT ON "employee_leave_policy_transition_schedule"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_leave_policy_transition_schedule" AFTER UPDATE ON "employee_leave_policy_transition_schedule"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_leave_policy_transition_schedule" AFTER DELETE ON "employee_leave_policy_transition_schedule"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_leave_policy_versions" AFTER INSERT ON "employee_leave_policy_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_leave_policy_versions" AFTER UPDATE ON "employee_leave_policy_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_leave_policy_versions" AFTER DELETE ON "employee_leave_policy_versions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_leave_transition_reservations" AFTER INSERT ON "employee_leave_transition_reservations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_leave_transition_reservations" AFTER UPDATE ON "employee_leave_transition_reservations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_leave_transition_reservations" AFTER DELETE ON "employee_leave_transition_reservations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_overtime_policies" AFTER INSERT ON "employee_overtime_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_overtime_policies" AFTER UPDATE ON "employee_overtime_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_overtime_policies" AFTER DELETE ON "employee_overtime_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_overtime_policy_assignments" AFTER INSERT ON "employee_overtime_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_overtime_policy_assignments" AFTER UPDATE ON "employee_overtime_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_overtime_policy_assignments" AFTER DELETE ON "employee_overtime_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_overtime_sessions" AFTER INSERT ON "employee_overtime_sessions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_overtime_sessions" AFTER UPDATE ON "employee_overtime_sessions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_overtime_sessions" AFTER DELETE ON "employee_overtime_sessions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_payments" AFTER INSERT ON "employee_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_payments" AFTER UPDATE ON "employee_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_payments" AFTER DELETE ON "employee_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_payroll_config" AFTER INSERT ON "employee_payroll_config"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_payroll_config" AFTER UPDATE ON "employee_payroll_config"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_payroll_config" AFTER DELETE ON "employee_payroll_config"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_payroll_config_history" AFTER INSERT ON "employee_payroll_config_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_payroll_config_history" AFTER UPDATE ON "employee_payroll_config_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_payroll_config_history" AFTER DELETE ON "employee_payroll_config_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_purchase_items" AFTER INSERT ON "employee_purchase_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_purchase_items" AFTER UPDATE ON "employee_purchase_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_purchase_items" AFTER DELETE ON "employee_purchase_items"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_salary_daily_allocations" AFTER INSERT ON "employee_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_salary_daily_allocations" AFTER UPDATE ON "employee_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_salary_daily_allocations" AFTER DELETE ON "employee_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_salary_date_ownership" AFTER INSERT ON "employee_salary_date_ownership"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_salary_date_ownership" AFTER UPDATE ON "employee_salary_date_ownership"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_salary_date_ownership" AFTER DELETE ON "employee_salary_date_ownership"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_salary_date_reconciliation" AFTER INSERT ON "employee_salary_date_reconciliation"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_salary_date_reconciliation" AFTER UPDATE ON "employee_salary_date_reconciliation"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_salary_date_reconciliation" AFTER DELETE ON "employee_salary_date_reconciliation"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_salary_frozen_days" AFTER INSERT ON "employee_salary_frozen_days"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_salary_frozen_days" AFTER UPDATE ON "employee_salary_frozen_days"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_salary_frozen_days" AFTER DELETE ON "employee_salary_frozen_days"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_salary_plan_transitions" AFTER INSERT ON "employee_salary_plan_transitions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_salary_plan_transitions" AFTER UPDATE ON "employee_salary_plan_transitions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_salary_plan_transitions" AFTER DELETE ON "employee_salary_plan_transitions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_salary_settlement_periods" AFTER INSERT ON "employee_salary_settlement_periods"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_salary_settlement_periods" AFTER UPDATE ON "employee_salary_settlement_periods"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_salary_settlement_periods" AFTER DELETE ON "employee_salary_settlement_periods"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_salary_source_revisions" AFTER INSERT ON "employee_salary_source_revisions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_salary_source_revisions" AFTER UPDATE ON "employee_salary_source_revisions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_salary_source_revisions" AFTER DELETE ON "employee_salary_source_revisions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_stage_assignments" AFTER INSERT ON "employee_stage_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_stage_assignments" AFTER UPDATE ON "employee_stage_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_stage_assignments" AFTER DELETE ON "employee_stage_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_tracking_points" AFTER INSERT ON "employee_tracking_points"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_tracking_points" AFTER UPDATE ON "employee_tracking_points"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_tracking_points" AFTER DELETE ON "employee_tracking_points"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_tracking_sessions" AFTER INSERT ON "employee_tracking_sessions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_tracking_sessions" AFTER UPDATE ON "employee_tracking_sessions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_tracking_sessions" AFTER DELETE ON "employee_tracking_sessions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_tracking_settings" AFTER INSERT ON "employee_tracking_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_tracking_settings" AFTER UPDATE ON "employee_tracking_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_tracking_settings" AFTER DELETE ON "employee_tracking_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_wallet_consolidation" AFTER INSERT ON "employee_wallet_consolidation"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_wallet_consolidation" AFTER UPDATE ON "employee_wallet_consolidation"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_wallet_consolidation" AFTER DELETE ON "employee_wallet_consolidation"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_working_hours_policies" AFTER INSERT ON "employee_working_hours_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_working_hours_policies" AFTER UPDATE ON "employee_working_hours_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_working_hours_policies" AFTER DELETE ON "employee_working_hours_policies"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employee_working_hours_policy_assignments" AFTER INSERT ON "employee_working_hours_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employee_working_hours_policy_assignments" AFTER UPDATE ON "employee_working_hours_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employee_working_hours_policy_assignments" AFTER DELETE ON "employee_working_hours_policy_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_employees" AFTER INSERT ON "employees"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_employees" AFTER UPDATE ON "employees"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_employees" AFTER DELETE ON "employees"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_expense_type_departments" AFTER INSERT ON "expense_type_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_expense_type_departments" AFTER UPDATE ON "expense_type_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_expense_type_departments" AFTER DELETE ON "expense_type_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_expense_types" AFTER INSERT ON "expense_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_expense_types" AFTER UPDATE ON "expense_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_expense_types" AFTER DELETE ON "expense_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_expenses" AFTER INSERT ON "expenses"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_expenses" AFTER UPDATE ON "expenses"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_expenses" AFTER DELETE ON "expenses"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_financial_accounts" AFTER INSERT ON "financial_accounts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_financial_accounts" AFTER UPDATE ON "financial_accounts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_financial_accounts" AFTER DELETE ON "financial_accounts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_fund_transfers" AFTER INSERT ON "fund_transfers"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_fund_transfers" AFTER UPDATE ON "fund_transfers"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_fund_transfers" AFTER DELETE ON "fund_transfers"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_holiday_calendar" AFTER INSERT ON "holiday_calendar"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_holiday_calendar" AFTER UPDATE ON "holiday_calendar"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_holiday_calendar" AFTER DELETE ON "holiday_calendar"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_idempotency_records" AFTER INSERT ON "idempotency_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_idempotency_records" AFTER UPDATE ON "idempotency_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_idempotency_records" AFTER DELETE ON "idempotency_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_advance_recoveries" AFTER INSERT ON "labour_advance_recoveries"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_advance_recoveries" AFTER UPDATE ON "labour_advance_recoveries"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_advance_recoveries" AFTER DELETE ON "labour_advance_recoveries"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_advances" AFTER INSERT ON "labour_advances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_advances" AFTER UPDATE ON "labour_advances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_advances" AFTER DELETE ON "labour_advances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_attendance_fines" AFTER INSERT ON "labour_attendance_fines"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_attendance_fines" AFTER UPDATE ON "labour_attendance_fines"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_attendance_fines" AFTER DELETE ON "labour_attendance_fines"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_attendance_history" AFTER INSERT ON "labour_attendance_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_attendance_history" AFTER UPDATE ON "labour_attendance_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_attendance_history" AFTER DELETE ON "labour_attendance_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_fine_clearances" AFTER INSERT ON "labour_fine_clearances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_fine_clearances" AFTER UPDATE ON "labour_fine_clearances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_fine_clearances" AFTER DELETE ON "labour_fine_clearances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_fine_history" AFTER INSERT ON "labour_fine_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_fine_history" AFTER UPDATE ON "labour_fine_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_fine_history" AFTER DELETE ON "labour_fine_history"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_payments" AFTER INSERT ON "labour_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_payments" AFTER UPDATE ON "labour_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_payments" AFTER DELETE ON "labour_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_project_assignments" AFTER INSERT ON "labour_project_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_project_assignments" AFTER UPDATE ON "labour_project_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_project_assignments" AFTER DELETE ON "labour_project_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_roles" AFTER INSERT ON "labour_roles"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_roles" AFTER UPDATE ON "labour_roles"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_roles" AFTER DELETE ON "labour_roles"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_wage_settlement_allocations" AFTER INSERT ON "labour_wage_settlement_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_wage_settlement_allocations" AFTER UPDATE ON "labour_wage_settlement_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_wage_settlement_allocations" AFTER DELETE ON "labour_wage_settlement_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_worker_advance_allocations" AFTER INSERT ON "labour_worker_advance_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_worker_advance_allocations" AFTER UPDATE ON "labour_worker_advance_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_worker_advance_allocations" AFTER DELETE ON "labour_worker_advance_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labour_worker_advances" AFTER INSERT ON "labour_worker_advances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labour_worker_advances" AFTER UPDATE ON "labour_worker_advances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labour_worker_advances" AFTER DELETE ON "labour_worker_advances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_labours" AFTER INSERT ON "labours"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_labours" AFTER UPDATE ON "labours"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_labours" AFTER DELETE ON "labours"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_leave_requests" AFTER INSERT ON "leave_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_leave_requests" AFTER UPDATE ON "leave_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_leave_requests" AFTER DELETE ON "leave_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_leave_types" AFTER INSERT ON "leave_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_leave_types" AFTER UPDATE ON "leave_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_leave_types" AFTER DELETE ON "leave_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_ledger_entries" AFTER INSERT ON "ledger_entries"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_ledger_entries" AFTER UPDATE ON "ledger_entries"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_ledger_entries" AFTER DELETE ON "ledger_entries"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_login_attempts" AFTER INSERT ON "login_attempts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_login_attempts" AFTER UPDATE ON "login_attempts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_login_attempts" AFTER DELETE ON "login_attempts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_manual_employee_fine_clearances" AFTER INSERT ON "manual_employee_fine_clearances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_manual_employee_fine_clearances" AFTER UPDATE ON "manual_employee_fine_clearances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_manual_employee_fine_clearances" AFTER DELETE ON "manual_employee_fine_clearances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_materials" AFTER INSERT ON "materials"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_materials" AFTER UPDATE ON "materials"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_materials" AFTER DELETE ON "materials"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_notifications" AFTER INSERT ON "notifications"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_notifications" AFTER UPDATE ON "notifications"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_notifications" AFTER DELETE ON "notifications"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_office_attendance_settings" AFTER INSERT ON "office_attendance_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_office_attendance_settings" AFTER UPDATE ON "office_attendance_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_office_attendance_settings" AFTER DELETE ON "office_attendance_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_payment_requests" AFTER INSERT ON "payment_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_payment_requests" AFTER UPDATE ON "payment_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_payment_requests" AFTER DELETE ON "payment_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_payroll_approval_revision" AFTER INSERT ON "payroll_approval_revision"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_payroll_approval_revision" AFTER UPDATE ON "payroll_approval_revision"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_payroll_approval_revision" AFTER DELETE ON "payroll_approval_revision"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_payroll_attendance" AFTER INSERT ON "payroll_attendance"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_payroll_attendance" AFTER UPDATE ON "payroll_attendance"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_payroll_attendance" AFTER DELETE ON "payroll_attendance"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_payroll_audit_logs" AFTER INSERT ON "payroll_audit_logs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_payroll_audit_logs" AFTER UPDATE ON "payroll_audit_logs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_payroll_audit_logs" AFTER DELETE ON "payroll_audit_logs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_payroll_cancelled_payment_requests" AFTER INSERT ON "payroll_cancelled_payment_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_payroll_cancelled_payment_requests" AFTER UPDATE ON "payroll_cancelled_payment_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_payroll_cancelled_payment_requests" AFTER DELETE ON "payroll_cancelled_payment_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_payroll_entries" AFTER INSERT ON "payroll_entries"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_payroll_entries" AFTER UPDATE ON "payroll_entries"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_payroll_entries" AFTER DELETE ON "payroll_entries"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_payroll_payments" AFTER INSERT ON "payroll_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_payroll_payments" AFTER UPDATE ON "payroll_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_payroll_payments" AFTER DELETE ON "payroll_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_payroll_runs" AFTER INSERT ON "payroll_runs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_payroll_runs" AFTER UPDATE ON "payroll_runs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_payroll_runs" AFTER DELETE ON "payroll_runs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_payroll_settings" AFTER INSERT ON "payroll_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_payroll_settings" AFTER UPDATE ON "payroll_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_payroll_settings" AFTER DELETE ON "payroll_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_activation_records" AFTER INSERT ON "project_activation_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_activation_records" AFTER UPDATE ON "project_activation_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_activation_records" AFTER DELETE ON "project_activation_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_client_permission_overrides" AFTER INSERT ON "project_client_permission_overrides"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_client_permission_overrides" AFTER UPDATE ON "project_client_permission_overrides"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_client_permission_overrides" AFTER DELETE ON "project_client_permission_overrides"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_clients" AFTER INSERT ON "project_clients"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_clients" AFTER UPDATE ON "project_clients"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_clients" AFTER DELETE ON "project_clients"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_departments" AFTER INSERT ON "project_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_departments" AFTER UPDATE ON "project_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_departments" AFTER DELETE ON "project_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_documents" AFTER INSERT ON "project_documents"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_documents" AFTER UPDATE ON "project_documents"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_documents" AFTER DELETE ON "project_documents"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_drafts" AFTER INSERT ON "project_drafts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_drafts" AFTER UPDATE ON "project_drafts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_drafts" AFTER DELETE ON "project_drafts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_employee_assignments" AFTER INSERT ON "project_employee_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_employee_assignments" AFTER UPDATE ON "project_employee_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_employee_assignments" AFTER DELETE ON "project_employee_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_image_client_approvals" AFTER INSERT ON "project_image_client_approvals"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_image_client_approvals" AFTER UPDATE ON "project_image_client_approvals"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_image_client_approvals" AFTER DELETE ON "project_image_client_approvals"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_labour_attendance" AFTER INSERT ON "project_labour_attendance"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_labour_attendance" AFTER UPDATE ON "project_labour_attendance"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_labour_attendance" AFTER DELETE ON "project_labour_attendance"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_stages" AFTER INSERT ON "project_stages"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_stages" AFTER UPDATE ON "project_stages"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_stages" AFTER DELETE ON "project_stages"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_sub_stages" AFTER INSERT ON "project_sub_stages"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_sub_stages" AFTER UPDATE ON "project_sub_stages"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_sub_stages" AFTER DELETE ON "project_sub_stages"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_task_assignments" AFTER INSERT ON "project_task_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_task_assignments" AFTER UPDATE ON "project_task_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_task_assignments" AFTER DELETE ON "project_task_assignments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_tasks" AFTER INSERT ON "project_tasks"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_tasks" AFTER UPDATE ON "project_tasks"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_tasks" AFTER DELETE ON "project_tasks"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_type_stages" AFTER INSERT ON "project_type_stages"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_type_stages" AFTER UPDATE ON "project_type_stages"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_type_stages" AFTER DELETE ON "project_type_stages"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_project_types" AFTER INSERT ON "project_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_project_types" AFTER UPDATE ON "project_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_project_types" AFTER DELETE ON "project_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_projects" AFTER INSERT ON "projects"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_projects" AFTER UPDATE ON "projects"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_projects" AFTER DELETE ON "projects"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_reimbursement_claims" AFTER INSERT ON "reimbursement_claims"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_reimbursement_claims" AFTER UPDATE ON "reimbursement_claims"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_reimbursement_claims" AFTER DELETE ON "reimbursement_claims"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_reimbursement_payments" AFTER INSERT ON "reimbursement_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_reimbursement_payments" AFTER UPDATE ON "reimbursement_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_reimbursement_payments" AFTER DELETE ON "reimbursement_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_security_audit_logs" AFTER INSERT ON "security_audit_logs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_security_audit_logs" AFTER UPDATE ON "security_audit_logs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_security_audit_logs" AFTER DELETE ON "security_audit_logs"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_shifts" AFTER INSERT ON "shifts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_shifts" AFTER UPDATE ON "shifts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_shifts" AFTER DELETE ON "shifts"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_simple_payment_requests" AFTER INSERT ON "simple_payment_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_simple_payment_requests" AFTER UPDATE ON "simple_payment_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_simple_payment_requests" AFTER DELETE ON "simple_payment_requests"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_simple_payment_transactions" AFTER INSERT ON "simple_payment_transactions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_simple_payment_transactions" AFTER UPDATE ON "simple_payment_transactions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_simple_payment_transactions" AFTER DELETE ON "simple_payment_transactions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_site_report_photos" AFTER INSERT ON "site_report_photos"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_site_report_photos" AFTER UPDATE ON "site_report_photos"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_site_report_photos" AFTER DELETE ON "site_report_photos"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_stage_completion_evidence" AFTER INSERT ON "stage_completion_evidence"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_stage_completion_evidence" AFTER UPDATE ON "stage_completion_evidence"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_stage_completion_evidence" AFTER DELETE ON "stage_completion_evidence"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_stage_completion_records" AFTER INSERT ON "stage_completion_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_stage_completion_records" AFTER UPDATE ON "stage_completion_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_stage_completion_records" AFTER DELETE ON "stage_completion_records"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_stage_completion_submissions" AFTER INSERT ON "stage_completion_submissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_stage_completion_submissions" AFTER UPDATE ON "stage_completion_submissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_stage_completion_submissions" AFTER DELETE ON "stage_completion_submissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_stage_progress_photos" AFTER INSERT ON "stage_progress_photos"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_stage_progress_photos" AFTER UPDATE ON "stage_progress_photos"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_stage_progress_photos" AFTER DELETE ON "stage_progress_photos"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_stage_progress_updates" AFTER INSERT ON "stage_progress_updates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_stage_progress_updates" AFTER UPDATE ON "stage_progress_updates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_stage_progress_updates" AFTER DELETE ON "stage_progress_updates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_stage_template_departments" AFTER INSERT ON "stage_template_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_stage_template_departments" AFTER UPDATE ON "stage_template_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_stage_template_departments" AFTER DELETE ON "stage_template_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_stage_templates" AFTER INSERT ON "stage_templates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_stage_templates" AFTER UPDATE ON "stage_templates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_stage_templates" AFTER DELETE ON "stage_templates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_standard_employee_attendance" AFTER INSERT ON "standard_employee_attendance"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_standard_employee_attendance" AFTER UPDATE ON "standard_employee_attendance"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_standard_employee_attendance" AFTER DELETE ON "standard_employee_attendance"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_standard_salary_daily_allocations" AFTER INSERT ON "standard_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_standard_salary_daily_allocations" AFTER UPDATE ON "standard_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_standard_salary_daily_allocations" AFTER DELETE ON "standard_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_sub_stage_template_departments" AFTER INSERT ON "sub_stage_template_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_sub_stage_template_departments" AFTER UPDATE ON "sub_stage_template_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_sub_stage_template_departments" AFTER DELETE ON "sub_stage_template_departments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_sub_stage_templates" AFTER INSERT ON "sub_stage_templates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_sub_stage_templates" AFTER UPDATE ON "sub_stage_templates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_sub_stage_templates" AFTER DELETE ON "sub_stage_templates"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_system_settings" AFTER INSERT ON "system_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_system_settings" AFTER UPDATE ON "system_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_system_settings" AFTER DELETE ON "system_settings"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_user_documents" AFTER INSERT ON "user_documents"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_user_documents" AFTER UPDATE ON "user_documents"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_user_documents" AFTER DELETE ON "user_documents"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_user_module_permissions" AFTER INSERT ON "user_module_permissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_user_module_permissions" AFTER UPDATE ON "user_module_permissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_user_module_permissions" AFTER DELETE ON "user_module_permissions"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_users" AFTER INSERT ON "users"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_users" AFTER UPDATE ON "users"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_users" AFTER DELETE ON "users"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_vendor_payments" AFTER INSERT ON "vendor_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_vendor_payments" AFTER UPDATE ON "vendor_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_vendor_payments" AFTER DELETE ON "vendor_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_vendor_types" AFTER INSERT ON "vendor_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_vendor_types" AFTER UPDATE ON "vendor_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_vendor_types" AFTER DELETE ON "vendor_types"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_vendors" AFTER INSERT ON "vendors"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_vendors" AFTER UPDATE ON "vendors"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_vendors" AFTER DELETE ON "vendors"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;

CREATE TRIGGER "erp_backup_insert_workplace_locations" AFTER INSERT ON "workplace_locations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_update_workplace_locations" AFTER UPDATE ON "workplace_locations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER "erp_backup_delete_workplace_locations" AFTER DELETE ON "workplace_locations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
