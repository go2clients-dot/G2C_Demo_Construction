// Installation and recovery data is kept. Some mixed tables have explicit
// row-level cleanup in the reset service, including user security audit references.
export const VERIFIED_SYSTEM_TABLES = new Set([
  "Plan",
  "activity_logs",
  "d1_migrations",
  "erp_plan_change_jobs",
  "erp_reset_jobs",
  "erp_restore_guard",
  "login_attempts",
  "security_audit_logs",
  "sessions",
  "user_module_permissions",
  "users",
]);

export const RESET_DEFAULT_TABLES = new Set([
  "attendance_settings",
  "automated_attendance_no_show_cursor",
  "employee_tracking_settings",
  "employee_salary_plan_transitions",
  "expense_types",
  "financial_accounts",
  "leave_types",
  "office_attendance_settings",
  "payroll_approval_revision",
  "project_types",
  "shifts",
  "vendor_types",
]);

export const VERIFIED_OPERATIONAL_TABLES = new Set([
  "approval_requests",
  "attendance_deduction_audit_logs",
  "attendance_rule_assignments",
  "attendance_rule_history",
  "attendance_rules",
  "automated_attendance_payroll_sync",
  "automated_attendance_period_events",
  "boq_estimate_versions",
  "boq_estimates",
  "boq_items",
  "boq_measurements",
  "boq_sections",
  "client_payment_submissions",
  "client_permission_reconciliations",
  "client_portal_permissions",
  "clients",
  "company_wallet_fundings",
  "daily_site_reports",
  "daily_task_photos",
  "daily_task_updates",
  "departments",
  "document_versions",
  "employee_attendance_gps_attempts",
  "employee_attendance_history",
  "employee_attendance_records",
  "employee_drafts",
  "employee_early_departure_policies",
  "employee_early_departure_policy_assignments",
  "employee_fund_requests",
  "employee_holiday_group_assignments",
  "employee_holiday_group_versions",
  "employee_holiday_groups",
  "employee_late_policies",
  "employee_late_policy_assignments",
  "employee_leave_balance_transition_items",
  "employee_leave_balance_transitions",
  "employee_leave_balances",
  "employee_leave_period_usage",
  "employee_leave_policy_assignments",
  "employee_leave_policy_groups",
  "employee_leave_policy_transition_schedule",
  "employee_leave_policy_versions",
  "employee_leave_transition_reservations",
  "employee_overtime_policies",
  "employee_overtime_policy_assignments",
  "employee_overtime_sessions",
  "employee_payments",
  "employee_payroll_config",
  "employee_payroll_config_history",
  "employee_purchase_items",
  "employee_salary_daily_allocations",
  "employee_salary_date_ownership",
  "employee_salary_date_reconciliation",
  "employee_salary_frozen_days",
  "employee_salary_source_revisions",
  "employee_salary_settlement_periods",
  "employee_stage_assignments",
  "employee_tracking_points",
  "employee_tracking_sessions",
  "employee_wallet_consolidation",
  "employee_working_hours_policies",
  "employee_working_hours_policy_assignments",
  "employees",
  "expense_type_departments",
  "expenses",
  "fund_transfers",
  "holiday_calendar",
  "idempotency_records",
  "labour_advance_recoveries",
  "labour_advances",
  "labour_attendance_fines",
  "labour_attendance_history",
  "labour_fine_clearances",
  "labour_fine_history",
  "labour_payments",
  "labour_project_assignments",
  "labour_roles",
  "labour_wage_settlement_allocations",
  "labour_worker_advance_allocations",
  "labour_worker_advances",
  "labours",
  "leave_requests",
  "ledger_entries",
  "ledger_entries_new",
  "manual_employee_fine_clearances",
  "materials",
  "notifications",
  "password_reset_tokens",
  "payment_requests",
  "payroll_attendance",
  "payroll_audit_logs",
  "payroll_cancelled_payment_requests",
  "payroll_entries",
  "payroll_payments",
  "payroll_runs",
  "payroll_settings",
  "project_activation_records",
  "project_client_permission_overrides",
  "project_clients",
  "project_departments",
  "project_documents",
  "project_drafts",
  "project_employee_assignments",
  "project_stage_employee_assignments",
  "project_image_client_approvals",
  "project_labour_attendance",
  "project_stages",
  "project_sub_stages",
  "project_task_assignments",
  "project_task_labour_assignments",
  "project_tasks",
  "project_type_stages",
  "projects",
  "reimbursement_claims",
  "reimbursement_payments",
  "simple_payment_requests",
  "simple_payment_transactions",
  "site_report_photos",
  "stage_completion_evidence",
  "stage_completion_records",
  "stage_completion_submissions",
  "stage_progress_photos",
  "stage_progress_updates",
  "stage_template_departments",
  "stage_templates",
  "standard_employee_attendance",
  "standard_salary_daily_allocations",
  "sub_stage_template_departments",
  "sub_stage_templates",
  "task_activity_logs",
  "system_settings",
  "user_documents",
  "vendor_payments",
  "vendors",
  "workplace_locations",
]);

export const VERIFIED_INTERNAL_TABLES = new Set(["_cf_KV", "_cf_METADATA"]);

// These tables are never part of the destructive reset set.  `users` is a
// mixed table and is handled separately by the reset service so that only the
// initiating Super Admin survives.  Plan data and the reset/migration
// bookkeeping are intentionally preserved. Historical plan-change jobs are
// resettable metadata and are handled as a separate safe infrastructure set.
export const PROTECTED_BOQ_TABLES = new Set([
  "boq_templates",
  "boq_template_items",
  "boq_custom_library_items",
]);

export const PROTECTED_RESET_TABLES = new Set([
  "Plan",
  "d1_migrations",
  "erp_reset_jobs",
  "erp_restore_guard",
  "security_audit_logs",
  "users",
  // BOQ menu configuration and library values are reusable system data. The
  // Reset Data action must preserve them while clearing estimates and other
  // operational records.
  ...PROTECTED_BOQ_TABLES,
  ...VERIFIED_INTERNAL_TABLES,
]);

// ERP-prefixed application state is normally treated as infrastructure and
// rejected until classified. This job table is deliberately resettable: its
// historical rows do not define the active plan and are safe to clear after
// active plan changes have been excluded.
export const RESETTABLE_INFRASTRUCTURE_TABLES = new Set(["erp_plan_change_jobs"]);

export function getResettableSchemaTables(tables: Iterable<string>) {
  return [...tables].filter(table => !PROTECTED_RESET_TABLES.has(table) &&
    !table.startsWith("sqlite_"));
}

export function getUnclassifiedSchemaTables(tables: Iterable<string>) {
  // Unknown application tables are resettable by default.  Names reserved
  // for SQLite, Cloudflare internals, or ERP infrastructure remain fail-closed
  // until explicitly classified so metadata can never be deleted accidentally.
  return [...tables].filter(table =>
    (table.startsWith("_") && !VERIFIED_INTERNAL_TABLES.has(table)) ||
    (table.startsWith("erp_") && !PROTECTED_RESET_TABLES.has(table) &&
      !RESETTABLE_INFRASTRUCTURE_TABLES.has(table)));
}
