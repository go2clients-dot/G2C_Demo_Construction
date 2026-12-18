import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

const timestamps = {
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
};

export const departments = sqliteTable("departments", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull(),
  description: text("description").notNull().default(""),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [
  uniqueIndex("departments_code_active_unique").on(table.code).where(sql`is_active = 1`),
  uniqueIndex("departments_name_active_unique").on(table.name).where(sql`is_active = 1`),
  index("departments_is_active_idx").on(table.isActive),
]);

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  passwordHash: text("password_hash").notNull(),
  passwordVersion: integer("password_version").notNull().default(1),
  passwordChangedAt: text("password_changed_at"),
  role: text("role", { enum: ["SUPER_ADMIN", "OWNER", "ADMIN", "PROJECT_MANAGER", "ARCHITECT", "SITE_ENGINEER", "ACCOUNTS", "EMPLOYEE", "CIVIL_ENGINEER", "CLIENT", "SITE_SUPERVISOR"] }).notNull(),
  displayName: text("display_name").notNull(),
  department: text("department"),
  departmentId: text("department_id").references(() => departments.id),
  address: text("address"),
  emergencyContactNumber: text("emergency_contact_number"),
  bankAccountHolderName: text("bank_account_holder_name"),
  bankAccountNumber: text("bank_account_number"),
  bankName: text("bank_name"),
  bankIfscCode: text("bank_ifsc_code"),
  bankBranchName: text("bank_branch_name"),
  mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(true),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  lastSuccessfulLoginAt: text("last_successful_login_at"),
  avatarUrl: text("avatar_url"),
  avatarR2Key: text("avatar_r2_key"),
  ...timestamps,
}, (table) => [
  uniqueIndex("users_email_unique").on(table.email),
  index("users_role_idx").on(table.role),
  index("users_department_id_idx").on(table.departmentId),
]);

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull(),
  csrfToken: text("csrf_token").notNull(),
  expiresAt: text("expires_at").notNull(),
  idleExpiresAt: text("idle_expires_at"),
  lastSeenAt: text("last_seen_at").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("sessions_token_hash_unique").on(table.tokenHash), index("sessions_user_idx").on(table.userId), index("sessions_expiry_idx").on(table.expiresAt)]);

export const passwordResetTokens = sqliteTable("password_reset_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  createdBy: text("created_by").references(() => users.id),
}, (table) => [
  uniqueIndex("password_reset_tokens_token_hash_unique").on(table.tokenHash),
  index("password_reset_tokens_user_idx").on(table.userId),
]);

export const loginAttempts = sqliteTable("login_attempts", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  ipHash: text("ip_hash").notNull(),
  succeeded: integer("succeeded", { mode: "boolean" }).notNull(),
  attemptedAt: text("attempted_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("login_attempts_lookup_idx").on(table.email, table.ipHash, table.attemptedAt)]);

export const securityAuditLogs = sqliteTable("security_audit_logs", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").references(() => users.id),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  outcome: text("outcome", { enum: ["SUCCESS", "FAILURE"] }).notNull(),
  ipHash: text("ip_hash"),
  contextJson: text("context_json"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("security_audit_actor_idx").on(table.actorId, table.createdAt), index("security_audit_action_idx").on(table.action, table.createdAt)]);

export const employees = sqliteTable("employees", {
  id: text("id").primaryKey(),
  employeeCode: text("employee_code").notNull(),
  userId: text("user_id").references(() => users.id),
  departmentId: text("department_id").references(() => departments.id),
  fullName: text("full_name").notNull(),
  email: text("email").notNull(),
  contactNumber: text("contact_number").notNull(),
  designation: text("designation").notNull(),
  salaryPaise: integer("salary_paise"),
  joiningDate: text("joining_date").notNull(),
  employmentStatus: text("employment_status", { enum: ["ACTIVE", "INACTIVE"] }).notNull().default("ACTIVE"),
  assignedShiftId: text("assigned_shift_id"),
  attendanceWorkplaceIds: text("attendance_workplace_ids"),
  attendanceGpsEnabled: integer("attendance_gps_enabled", { mode: "boolean" }),
  attendanceSelfieEnabled: integer("attendance_selfie_enabled", { mode: "boolean" }),
  attendanceIpEnabled: integer("attendance_ip_enabled", { mode: "boolean" }),
  ...timestamps,
}, (table) => [
  uniqueIndex("employees_code_unique").on(table.employeeCode),
  uniqueIndex("employees_email_unique").on(table.email),
  uniqueIndex("employees_user_unique").on(table.userId),
  index("employees_department_id_idx").on(table.departmentId),
  check("employees_attendance_workplace_ids_array", sql`${table.attendanceWorkplaceIds} IS NULL OR
    (json_valid(${table.attendanceWorkplaceIds}) AND json_type(${table.attendanceWorkplaceIds}) = 'array')`),
]);

export const clients = sqliteTable("clients", {
  id: text("id").primaryKey(),
  clientCode: text("client_code").notNull(),
  userId: text("user_id").references(() => users.id),
  fullName: text("full_name").notNull(),
  email: text("email").notNull(),
  contactNumber: text("contact_number").notNull(),
  ...timestamps,
}, (table) => [uniqueIndex("clients_code_unique").on(table.clientCode), uniqueIndex("clients_email_unique").on(table.email), uniqueIndex("clients_user_unique").on(table.userId)]);

export const projectTypes = sqliteTable("project_types", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull(),
  description: text("description").notNull().default(""),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [
  uniqueIndex("project_types_code_unique").on(table.code),
  uniqueIndex("project_types_name_unique").on(table.name),
  index("project_types_is_active_idx").on(table.isActive),
]);

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  projectCode: text("project_code").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  projectType: text("project_type").notNull(),
  projectTypeId: text("project_type_id").references(() => projectTypes.id),
  vendorId: text("vendor_id").references(() => vendors.id),
  address: text("address").notNull(),
  siteLatitude: real("site_latitude"),
  siteLongitude: real("site_longitude"),
  siteInformation: text("site_information").notNull().default(""),
  clientRequirements: text("client_requirements").notNull().default(""),
  clientBudgetPaise: integer("client_budget_paise"),
  estimatedCostPaise: integer("estimated_cost_paise"),
  agreedValuePaise: integer("agreed_value_paise").notNull(),
  stageAssignmentMode: text("stage_assignment_mode", { enum: ["LEGACY", "EXPLICIT"] }).notNull().default("LEGACY"),
  status: text("status").notNull().default("AWAITING_CLIENT_APPROVAL"),
  expectedStartDate: text("expected_start_date"),
  expectedCompletionDate: text("expected_completion_date"),
  approvedAt: text("approved_at"),
  internalApprovedAt: text("internal_approved_at"),
  internalApprovedBy: text("internal_approved_by").references(() => users.id),
  completedAt: text("completed_at"),
  constructionCompletedAt: text("construction_completed_at"),
  createdBy: text("created_by").notNull().references(() => users.id),
  ...timestamps,
}, (table) => [
  uniqueIndex("projects_code_unique").on(table.projectCode),
  index("projects_status_idx").on(table.status),
  index("projects_name_idx").on(table.name),
  index("projects_project_type_id_idx").on(table.projectTypeId),
  index("projects_vendor_id_idx").on(table.vendorId),
]);

export const projectActivationRecords = sqliteTable("project_activation_records", {
  projectId: text("project_id").primaryKey().references(() => projects.id, { onDelete: "cascade" }),
  activatedBy: text("activated_by").notNull().references(() => users.id),
  activationSource: text("activation_source").notNull(),
  activatedAt: text("activated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("project_activation_records_actor_idx").on(table.activatedBy)]);

export const employeeDrafts = sqliteTable("employee_drafts", {
  id: text("id").primaryKey().notNull(),
  role: text("role").notNull(),
  formData: text("form_data"),
  documents: text("documents").notNull().default("[]"),
  version: integer("version").notNull().default(1),
  completedUserId: text("completed_user_id").references(() => users.id, { onDelete: "cascade" }),
  updatedAt: timestamps.updatedAt,
}, (table) => [
  index("employee_drafts_open_updated_idx").on(table.updatedAt).where(sql`completed_user_id IS NULL`),
]);

export const projectDrafts = sqliteTable("project_drafts", {
  id: text("id").primaryKey(),
  name: text("name").notNull().default("Untitled Project"),
  projectCode: text("project_code").notNull(),
  step: integer("step").notNull().default(0),
  formData: text("form_data").notNull(),
  createdBy: text("created_by").notNull().references(() => users.id),
  ...timestamps,
}, (table) => [
  index("project_drafts_created_by_idx").on(table.createdBy),
  index("project_drafts_updated_at_idx").on(table.updatedAt),
]);

export const projectClients = sqliteTable("project_clients", {
  projectId: text("project_id").references(() => projects.id),
  clientId: text("client_id").notNull().references(() => clients.id),
  isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [primaryKey({ columns: [table.projectId, table.clientId] }), index("project_clients_client_idx").on(table.clientId)]);

export const clientPortalPermissions = sqliteTable("client_portal_permissions", {
  clientId: text("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  permissionKey: text("permission_key").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  changedBy: text("changed_by").references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  primaryKey({ columns: [table.clientId, table.permissionKey] }),
  index("client_portal_permissions_client_idx").on(table.clientId),
]);

export const projectClientPermissionOverrides = sqliteTable("project_client_permission_overrides", {
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  clientId: text("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  permissionKey: text("permission_key").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  changedBy: text("changed_by").references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.clientId, table.permissionKey] }),
  foreignKey({
    columns: [table.projectId, table.clientId],
    foreignColumns: [projectClients.projectId, projectClients.clientId],
    name: "project_client_permission_overrides_assignment_fk",
  }).onDelete("cascade"),
  index("project_client_permission_overrides_client_idx").on(table.clientId),
]);

export const stageTemplates = sqliteTable("stage_templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull().default(""),
  description: text("description").notNull().default(""),
  defaultOrder: integer("default_order").notNull(),
  departmentId: text("department_id").references(() => departments.id),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [
  uniqueIndex("stage_templates_name_unique").on(table.name),
  index("stage_templates_order_idx").on(table.defaultOrder),
  index("stage_templates_department_id_idx").on(table.departmentId),
]);

export const projectTypeStages = sqliteTable("project_type_stages", {
  projectTypeId: text("project_type_id").notNull().references(() => projectTypes.id),
  stageTemplateId: text("stage_template_id").notNull().references(() => stageTemplates.id),
  defaultOrder: integer("default_order").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  primaryKey({ columns: [table.projectTypeId, table.stageTemplateId] }),
  index("project_type_stages_type_order_idx").on(table.projectTypeId, table.defaultOrder),
]);

export const stageTemplateDepartments = sqliteTable("stage_template_departments", {
  stageTemplateId: text("stage_template_id").notNull().references(() => stageTemplates.id),
  departmentId: text("department_id").notNull().references(() => departments.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  primaryKey({ columns: [table.stageTemplateId, table.departmentId] }),
  index("stage_template_departments_dept_idx").on(table.departmentId),
]);

export const subStageTemplates = sqliteTable("sub_stage_templates", {
  id: text("id").primaryKey(),
  masterStageId: text("master_stage_id").notNull().references(() => stageTemplates.id),
  name: text("name").notNull(),
  code: text("code").notNull().default(""),
  description: text("description").notNull().default(""),
  defaultOrder: integer("default_order").notNull().default(1),
  departmentId: text("department_id").references(() => departments.id),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [
  index("sub_stage_templates_master_order_idx").on(table.masterStageId, table.defaultOrder),
  index("sub_stage_templates_department_idx").on(table.departmentId),
  index("sub_stage_templates_is_active_idx").on(table.isActive),
]);

export const subStageTemplateDepartments = sqliteTable("sub_stage_template_departments", {
  subStageTemplateId: text("sub_stage_template_id").notNull().references(() => subStageTemplates.id),
  departmentId: text("department_id").notNull().references(() => departments.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  primaryKey({ columns: [table.subStageTemplateId, table.departmentId] }),
  index("sub_stage_template_departments_dept_idx").on(table.departmentId),
]);

export const employeeStageAssignments = sqliteTable("employee_stage_assignments", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  stageTemplateId: text("stage_template_id").notNull().references(() => stageTemplates.id),
  subStageTemplateId: text("sub_stage_template_id").references(() => subStageTemplates.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("employee_stage_assignments_emp_idx").on(table.employeeId),
  index("employee_stage_assignments_stage_idx").on(table.stageTemplateId),
]);

export const projectDepartments = sqliteTable("project_departments", {
  projectId: text("project_id").notNull().references(() => projects.id),
  departmentId: text("department_id").notNull().references(() => departments.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.departmentId] }),
  index("project_departments_dept_idx").on(table.departmentId),
]);

export const projectStages = sqliteTable("project_stages", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  stageTemplateId: text("stage_template_id").references(() => stageTemplates.id),
  nameSnapshot: text("name_snapshot").notNull(),
  descriptionSnapshot: text("description_snapshot").notNull().default(""),
  sequence: integer("sequence").notNull(),
  status: text("status", { enum: ["LOCKED", "ACTIVE", "COMPLETED", "SKIPPED"] }).notNull().default("LOCKED"),
  completedAt: text("completed_at"),
  completedBy: text("completed_by").references(() => users.id),
  completionNotes: text("completion_notes"),
  ...timestamps,
}, (table) => [
  uniqueIndex("project_stages_sequence_unique").on(table.projectId, table.sequence),
  uniqueIndex("project_stages_template_unique").on(table.projectId, table.stageTemplateId),
  index("project_stages_status_idx").on(table.projectId, table.status),
]);

export const projectSubStages = sqliteTable("project_sub_stages", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  projectStageId: text("project_stage_id").notNull().references(() => projectStages.id),
  subStageTemplateId: text("sub_stage_template_id").references(() => subStageTemplates.id),
  nameSnapshot: text("name_snapshot").notNull(),
  descriptionSnapshot: text("description_snapshot").notNull().default(""),
  sequence: integer("sequence").notNull(),
  status: text("status", { enum: ["LOCKED", "ACTIVE", "COMPLETED", "SKIPPED"] }).notNull().default("LOCKED"),
  departmentId: text("department_id").references(() => departments.id),
  completedAt: text("completed_at"),
  completedBy: text("completed_by").references(() => users.id),
  completionNotes: text("completion_notes"),
  ...timestamps,
}, (table) => [
  uniqueIndex("project_sub_stages_seq_unique").on(table.projectStageId, table.sequence),
  index("project_sub_stages_project_status_idx").on(table.projectId, table.status),
  index("project_sub_stages_stage_status_idx").on(table.projectStageId, table.status),
  index("project_sub_stages_department_idx").on(table.departmentId),
]);

export const projectAssignments = sqliteTable("project_employee_assignments", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  role: text("role", { enum: ["PROJECT_MANAGER", "ARCHITECT", "SITE_ENGINEER", "CIVIL_ENGINEER", "SITE_SUPERVISOR", "ACCOUNTS", "EMPLOYEE"] }).notNull(),
  assignedAt: text("assigned_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  removedAt: text("removed_at"),
  assignedBy: text("assigned_by").notNull().references(() => users.id),
}, (table) => [uniqueIndex("project_assignment_unique").on(table.projectId, table.employeeId, table.role), index("project_assignment_employee_idx").on(table.employeeId, table.removedAt)]);

export const projectStageEmployeeAssignments = sqliteTable("project_stage_employee_assignments", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  projectStageId: text("project_stage_id").notNull().references(() => projectStages.id),
  projectSubStageId: text("project_sub_stage_id").references(() => projectSubStages.id),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  assignmentType: text("assignment_type", { enum: ["PRIMARY", "MEMBER"] }).notNull(),
  assignedBy: text("assigned_by").notNull().references(() => users.id),
  assignedAt: text("assigned_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  removedAt: text("removed_at"),
}, (table) => [
  index("project_stage_employee_assignments_project_idx").on(table.projectId, table.removedAt),
  index("project_stage_employee_assignments_stage_idx").on(table.projectStageId, table.removedAt),
  index("project_stage_employee_assignments_employee_idx").on(table.employeeId, table.removedAt),
  uniqueIndex("project_stage_employee_assignments_active_unit_employee_unique")
    .on(table.projectStageId, sql`coalesce(${table.projectSubStageId}, '')`, table.employeeId)
    .where(sql`${table.removedAt} IS NULL`),
  uniqueIndex("project_stage_employee_assignments_active_primary_unique")
    .on(table.projectStageId, sql`coalesce(${table.projectSubStageId}, '')`)
    .where(sql`${table.removedAt} IS NULL AND ${table.assignmentType} = 'PRIMARY'`),
]);

export const financialAccounts = sqliteTable("financial_accounts", {
  id: text("id").primaryKey(),
  projectId: text("project_id").references(() => projects.id),
  holderType: text("holder_type", { enum: ["COMPANY", "EMPLOYEE"] }).notNull(),
  holderEmployeeId: text("holder_employee_id").references(() => employees.id),
  name: text("name").notNull(),
  availablePaise: integer("available_paise").notNull().default(0),
  reservedPaise: integer("reserved_paise").notNull().default(0),
  ...timestamps,
}, (table) => [uniqueIndex("financial_account_holder_unique").on(table.projectId, table.holderType, table.holderEmployeeId), index("financial_accounts_project_idx").on(table.projectId),
  uniqueIndex("financial_accounts_company_scope_unique").on(table.holderType).where(sql`${table.projectId} IS NULL AND ${table.holderType} = 'COMPANY'`),
  uniqueIndex("financial_accounts_employee_scope_unique").on(table.holderEmployeeId).where(sql`${table.projectId} IS NULL AND ${table.holderType} = 'EMPLOYEE'`),
  check("financial_accounts_company_scope", sql`${table.projectId} IS NOT NULL OR (${table.holderType} = 'COMPANY' AND ${table.holderEmployeeId} IS NULL) OR (${table.holderType} = 'EMPLOYEE' AND ${table.holderEmployeeId} IS NOT NULL)`)]);

export const companyWalletFundings = sqliteTable("company_wallet_fundings", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => financialAccounts.id),
  amountPaise: integer("amount_paise").notNull(),
  fundingDate: text("funding_date").notNull(),
  paymentMethod: text("payment_method", { enum: ["BANK_TRANSFER", "UPI", "CASH", "CHEQUE"] }),
  fundingSource: text("funding_source").notNull(),
  reference: text("reference").notNull().default(""),
  documentReference: text("document_reference").notNull().default(""),
  recordedBy: text("recorded_by").notNull().references(() => users.id),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  check("company_wallet_funding_amount_positive", sql`${table.amountPaise} > 0`),
  check("company_wallet_funding_payment_method", sql`${table.paymentMethod} IN ('BANK_TRANSFER', 'UPI', 'CASH', 'CHEQUE')`),
  uniqueIndex("company_wallet_funding_payment_reference").on(sql`lower(trim(${table.reference}))`)
    .where(sql`length(trim(${table.reference})) > 0`),
  uniqueIndex("company_wallet_funding_document_reference").on(sql`lower(trim(${table.documentReference}))`)
    .where(sql`length(trim(${table.documentReference})) > 0`),
]);

export const paymentRequests = sqliteTable("payment_requests", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  requesterUserId: text("requester_user_id").notNull().references(() => users.id),
  targetRole: text("target_role", { enum: ["CLIENT", "COMPANY", "CIVIL_ENGINEER"] }).notNull(),
  targetUserId: text("target_user_id").references(() => users.id),
  amountPaise: integer("amount_paise").notNull(),
  fulfilledAmountPaise: integer("fulfilled_amount_paise").notNull().default(0),
  purpose: text("purpose").notNull(),
  description: text("description").notNull().default(""),
  dueDate: text("due_date"),
  status: text("status", { enum: ["PENDING", "PARTIALLY_FULFILLED", "FULFILLED", "REJECTED", "CANCELLED"] }).notNull().default("PENDING"),
  decisionReason: text("decision_reason"),
  decidedBy: text("decided_by").references(() => users.id),
  decidedAt: text("decided_at"),
  ...timestamps,
}, (table) => [
  index("payment_requests_project_status_idx").on(table.projectId, table.status),
  index("payment_requests_target_role_idx").on(table.targetRole, table.status),
]);

export const clientPayments = sqliteTable("client_payment_submissions", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  clientId: text("client_id").notNull().references(() => clients.id),
  amountPaise: integer("amount_paise").notNull(),
  paymentDate: text("payment_date").notNull(),
  paymentMode: text("payment_mode").notNull(),
  transactionReference: text("transaction_reference").notNull().default(""),
  notes: text("notes").notNull().default(""),
  status: text("status", { enum: ["PENDING_CONFIRMATION", "CONFIRMED", "REJECTED", "DISPUTED"] }).notNull().default("PENDING_CONFIRMATION"),
  intendedRecipientType: text("intended_recipient_type", { enum: ["COMPANY", "CIVIL_ENGINEER"] }).notNull().default("COMPANY"),
  intendedRecipientEmployeeId: text("intended_recipient_employee_id").references(() => employees.id),
  paymentRequestId: text("payment_request_id").references(() => paymentRequests.id),
  receiptR2Key: text("receipt_r2_key"),
  receiptFileName: text("receipt_file_name"),
  receivingAccountId: text("receiving_account_id").references(() => financialAccounts.id),
  submittedBy: text("submitted_by").notNull().references(() => users.id),
  decidedBy: text("decided_by").references(() => users.id),
  decidedAt: text("decided_at"),
  decisionReason: text("decision_reason"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("client_payments_project_status_idx").on(table.projectId, table.status),
  index("client_payments_date_status_idx").on(table.status, table.paymentDate),
  index("client_payments_project_date_idx").on(table.projectId, table.paymentDate),
]);

export const fundTransfers = sqliteTable("fund_transfers", {
  id: text("id").primaryKey(),
  projectId: text("project_id").references(() => projects.id),
  fromAccountId: text("from_account_id").notNull().references(() => financialAccounts.id),
  toAccountId: text("to_account_id").notNull().references(() => financialAccounts.id),
  legacyFromAccountId: text("legacy_from_account_id").references(() => financialAccounts.id),
  legacyToAccountId: text("legacy_to_account_id").references(() => financialAccounts.id),
  amountPaise: integer("amount_paise").notNull(),
  transferDate: text("transfer_date").notNull(),
  paymentMode: text("payment_mode").notNull(),
  reference: text("reference").notNull().default(""),
  notes: text("notes").notNull().default(""),
  status: text("status", { enum: ["PENDING_RECEIPT", "CONFIRMED", "REJECTED", "CANCELLED"] }).notNull().default("PENDING_RECEIPT"),
  paymentRequestId: text("payment_request_id").references(() => paymentRequests.id),
  reimbursementClaimId: text("reimbursement_claim_id").references((): AnySQLiteColumn => reimbursementClaims.id),
  transferType: text("transfer_type", { enum: ["COMPANY_TO_ENGINEER", "ENGINEER_TO_SUPERVISOR", "SUPERVISOR_TO_ENGINEER", "ENGINEER_TO_COMPANY", "INTERNAL"] }).notNull().default("INTERNAL"),
  initiatedBy: text("initiated_by").notNull().references(() => users.id),
  decidedBy: text("decided_by").references(() => users.id),
  decidedAt: text("decided_at"),
  decisionReason: text("decision_reason"),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("fund_transfers_idempotency_unique").on(table.idempotencyKey),
  uniqueIndex("fund_transfer_reimbursement_unique").on(table.reimbursementClaimId)
    .where(sql`${table.reimbursementClaimId} IS NOT NULL`),
  index("fund_transfers_project_status_idx").on(table.projectId, table.status),
]);

export const ledgerEntries = sqliteTable("ledger_entries", {
  id: text("id").primaryKey(),
  projectId: text("project_id").references(() => projects.id),
  accountId: text("account_id").notNull().references(() => financialAccounts.id),
  transactionType: text("transaction_type").notNull(),
  direction: text("direction", { enum: ["CREDIT", "DEBIT"] }).notNull(),
  amountPaise: integer("amount_paise").notNull(),
  referenceType: text("reference_type").notNull(),
  referenceId: text("reference_id").notNull(),
  reversalOfId: text("reversal_of_id"),
  description: text("description").notNull(),
  createdBy: text("created_by").notNull().references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("ledger_reference_direction_unique").on(table.referenceType, table.referenceId, table.accountId, table.direction), index("ledger_project_idx").on(table.projectId, table.createdAt), index("ledger_account_idx").on(table.accountId, table.createdAt)]);

export const idempotencyRecords = sqliteTable("idempotency_records", {
  key: text("key").primaryKey(),
  operation: text("operation").notNull(),
  actorId: text("actor_id").notNull().references(() => users.id),
  requestHash: text("request_hash").notNull(),
  responseJson: text("response_json"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("idempotency_operation_target_unique").on(table.operation, table.requestHash)]);

export const expenseTypes = sqliteTable("expense_types", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull().default(""),
  description: text("description").notNull().default(""),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [
  uniqueIndex("expense_types_code_unique").on(table.code),
  uniqueIndex("expense_types_name_unique").on(table.name),
  index("expense_types_is_active_idx").on(table.isActive),
]);

export const expenseTypeDepartments = sqliteTable("expense_type_departments", {
  expenseTypeId: text("expense_type_id").notNull().references(() => expenseTypes.id),
  departmentId: text("department_id").notNull().references(() => departments.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  primaryKey({ columns: [table.expenseTypeId, table.departmentId] }),
  index("expense_type_departments_dept_idx").on(table.departmentId),
]);

export const vendorTypes = sqliteTable("vendor_types", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull(),
  description: text("description").notNull().default(""),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [
  uniqueIndex("vendor_types_code_unique").on(table.code),
  uniqueIndex("vendor_types_name_unique").on(table.name),
  index("vendor_types_is_active_idx").on(table.isActive),
]);

export const vendors = sqliteTable("vendors", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  vendorType: text("vendor_type").notNull(),
  vendorTypeId: text("vendor_type_id").references(() => vendorTypes.id),
  description: text("description").notNull().default(""),
  shopName: text("shop_name"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  pincode: text("pincode"),
  contactPerson: text("contact_person"),
  phone: text("phone"),
  email: text("email"),
  gstin: text("gstin"),
  googleMapsUrl: text("google_maps_url"),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdBy: text("created_by").notNull().references(() => users.id),
  ...timestamps,
}, (table) => [
  uniqueIndex("vendors_name_unique").on(table.name),
  index("vendors_is_active_idx").on(table.isActive),
  index("vendors_type_idx").on(table.vendorType),
]);

export const expenses = sqliteTable("expenses", {
  id: text("id").primaryKey(),
  projectId: text("project_id").references(() => projects.id),
  projectStageId: text("project_stage_id").references(() => projectStages.id),
  accountId: text("account_id").references(() => financialAccounts.id),
  expenseTypeId: text("expense_type_id").references(() => expenseTypes.id),
  vendorId: text("vendor_id").references(() => vendors.id),
  expenseType: text("expense_type", { enum: ["MATERIAL", "OTHER"] }).notNull().default("MATERIAL"),
  paymentType: text("payment_type", { enum: ["EXPENSE", "ADVANCE_GIVEN", "OTHER_MOVEMENT"] }).notNull().default("EXPENSE"),
  paymentMethod: text("payment_method").default("CASH"),
  category: text("category").notNull(),
  description: text("description").notNull(),
  notes: text("notes").default(""),
  amountPaise: integer("amount_paise").notNull(),
  amountPaidPaise: integer("amount_paid_paise").notNull().default(0),
  settlementType: text("settlement_type", { enum: ["SITE_FUNDS", "SUPERVISOR_PERSONAL", "UNPAID_VENDOR"] }).notNull().default("SITE_FUNDS"),
  paymentStatus: text("payment_status", { enum: ["PAID", "PARTIALLY_PAID", "UNPAID"] }).notNull(),
  reimbursementClaimId: text("reimbursement_claim_id"),
  expenseDate: text("expense_date").notNull(),
  payeeName: text("payee_name"),
  reference: text("reference").notNull().default(""),
  receiptR2Key: text("receipt_r2_key"),
  receiptFileName: text("receipt_file_name"),
  createdBy: text("created_by").notNull().references(() => users.id),
  correctedById: text("corrected_by_id"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("expenses_project_idx").on(table.projectId, table.expenseDate),
  index("expenses_company_idx").on(table.projectId, table.expenseDate),
  index("expenses_status_date_idx").on(table.paymentStatus, table.expenseDate),
  index("expenses_category_date_idx").on(table.category, table.expenseDate),
  index("expenses_expense_type_id_idx").on(table.expenseTypeId),
  index("expenses_vendor_idx").on(table.vendorId),
  index("expenses_settlement_type_idx").on(table.settlementType),
]);

export const materials = sqliteTable("materials", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  unit: text("unit").notNull(),
  description: text("description").notNull().default(""),
  status: text("status", { enum: ["ACTIVE", "INACTIVE"] }).notNull().default("ACTIVE"),
  createdBy: text("created_by").references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("materials_status_idx").on(table.status),
]);

export const employeePurchaseItems = sqliteTable("employee_purchase_items", {
  id: text("id").primaryKey(),
  expenseId: text("expense_id").notNull().references(() => expenses.id, { onDelete: "cascade" }),
  materialId: text("material_id").references(() => materials.id),
  materialName: text("material_name").notNull(),
  quantity: real("quantity").notNull(),
  unit: text("unit").notNull(),
  unitPricePaise: integer("unit_price_paise").notNull(),
  totalPaise: integer("total_paise").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("employee_purchase_items_expense_idx").on(table.expenseId),
]);

export const documents = sqliteTable("project_documents", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  category: text("category").notNull(),
  title: text("title").notNull(),
  currentVersion: integer("current_version").notNull().default(1),
  createdBy: text("created_by").notNull().references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const documentVersions = sqliteTable("document_versions", {
  id: text("id").primaryKey(),
  documentId: text("document_id").notNull().references(() => documents.id),
  version: integer("version").notNull(),
  r2Key: text("r2_key").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  checksum: text("checksum").notNull(),
  notes: text("notes").notNull().default(""),
  uploadedBy: text("uploaded_by").notNull().references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("document_versions_unique").on(table.documentId, table.version), uniqueIndex("document_versions_r2_key_unique").on(table.r2Key)]);

export const userDocuments = sqliteTable("user_documents", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  r2Key: text("r2_key").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  checksum: text("checksum").notNull(),
  uploadedBy: text("uploaded_by").notNull().references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("user_documents_r2_key_unique").on(table.r2Key),
  index("user_documents_user_idx").on(table.userId, table.createdAt),
]);

export const approvalRequests = sqliteTable("approval_requests", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  documentVersionId: text("document_version_id").references(() => documentVersions.id),
  type: text("type").notNull(),
  status: text("status", { enum: ["PENDING", "APPROVED", "REDO_REQUIRED", "REJECTED", "REVISION_REQUESTED", "CANCELLED"] }).notNull().default("PENDING"),
  requestedBy: text("requested_by").notNull().references(() => users.id),
  assignedApproverId: text("assigned_approver_id").references(() => users.id),
  notes: text("notes").notNull().default(""),
  decidedBy: text("decided_by").references(() => users.id),
  decidedAt: text("decided_at"),
  decisionNotes: text("decision_notes"),
  supersededByRequestId: text("superseded_by_request_id"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("approval_requests_project_status_idx").on(table.projectId, table.status), index("approval_requests_superseded_by_idx").on(table.supersededByRequestId)]);

export const clientPermissionReconciliations = sqliteTable("client_permission_reconciliations", {
  id: text("id").primaryKey(),
  changeId: text("change_id").notNull(),
  clientId: text("client_id").notNull().references(() => clients.id),
  projectId: text("project_id").notNull().references(() => projects.id),
  permissionKey: text("permission_key").notNull(),
  previousEnabled: integer("previous_enabled", { mode: "boolean" }).notNull(),
  newEnabled: integer("new_enabled", { mode: "boolean" }).notNull(),
  changedBy: text("changed_by").notNull().references(() => users.id),
  affectedRequestId: text("affected_request_id"),
  previousWorkflowStatus: text("previous_workflow_status"),
  resultingWorkflowStatus: text("resulting_workflow_status"),
  reason: text("reason").notNull(),
  detailsJson: text("details_json"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("client_permission_reconciliation_project_idx").on(table.projectId, table.createdAt)]);

export const activityLogs = sqliteTable("activity_logs", {
  id: text("id").primaryKey(),
  projectId: text("project_id").references(() => projects.id),
  actorId: text("actor_id").notNull().references(() => users.id),
  actionType: text("action_type").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  beforeJson: text("before_json"),
  afterJson: text("after_json"),
  notes: text("notes"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("activity_logs_project_idx").on(table.projectId, table.createdAt), index("activity_logs_actor_idx").on(table.actorId, table.createdAt)]);

export const stageCompletionSubmissions = sqliteTable("stage_completion_submissions", {
  id: text("id").primaryKey(), projectId: text("project_id").notNull().references(() => projects.id),
  projectStageId: text("project_stage_id").notNull().references(() => projectStages.id),
  projectSubStageId: text("project_sub_stage_id").references(() => projectSubStages.id),
  submittedBy: text("submitted_by").notNull().references(() => users.id), actualCompletionDate: text("actual_completion_date").notNull(),
  remarks: text("remarks").notNull(), status: text("status", { enum: ["AWAITING_APPROVAL", "AWAITING_CLIENT_APPROVAL", "PENDING_REDO_REVIEW", "APPROVED", "REDO_REQUIRED", "RETURNED", "CANCELLED"] }).notNull().default("AWAITING_APPROVAL"),
  reviewedBy: text("reviewed_by").references(() => users.id), reviewedAt: text("reviewed_at"), reviewRemarks: text("review_remarks"), returnReason: text("return_reason"),
  idempotencyKey: text("idempotency_key").notNull(), submittedAt: text("submitted_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("stage_submission_idempotency_unique").on(table.idempotencyKey),
  index("stage_submission_queue_idx").on(table.projectId, table.status),
  index("stage_submission_sub_stage_idx").on(table.projectSubStageId),
]);

export const stageCompletionRecords = sqliteTable("stage_completion_records", {
  submissionId: text("submission_id").primaryKey().references(() => stageCompletionSubmissions.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  completedBy: text("completed_by").notNull().references(() => users.id),
  completionSource: text("completion_source").notNull(),
  completedAt: text("completed_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("stage_completion_records_project_idx").on(table.projectId, table.completedAt)]);

export const stageCompletionEvidence = sqliteTable("stage_completion_evidence", {
  id: text("id").primaryKey(), submissionId: text("submission_id").notNull().references(() => stageCompletionSubmissions.id),
  projectId: text("project_id").notNull().references(() => projects.id), r2Key: text("r2_key").notNull(), fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(), sizeBytes: integer("size_bytes").notNull(), checksum: text("checksum").notNull(),
  uploadedBy: text("uploaded_by").notNull().references(() => users.id), createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("stage_evidence_r2_unique").on(table.r2Key), index("stage_evidence_submission_idx").on(table.submissionId)]);

export const stageProgressUpdates = sqliteTable("stage_progress_updates", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  projectStageId: text("project_stage_id").notNull().references(() => projectStages.id),
  projectSubStageId: text("project_sub_stage_id").references(() => projectSubStages.id),
  submittedBy: text("submitted_by").notNull().references(() => users.id),
  description: text("description").notNull(),
  remarks: text("remarks").notNull().default(""),
  status: text("status", { enum: ["PENDING_REVIEW", "REVIEWED"] }).notNull().default("PENDING_REVIEW"),
  submittedAt: text("submitted_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  reviewedBy: text("reviewed_by").references(() => users.id),
  reviewedAt: text("reviewed_at"),
  reviewNotes: text("review_notes"),
}, (table) => [
  index("stage_progress_project_idx").on(table.projectId, table.projectStageId),
  index("stage_progress_status_idx").on(table.status),
]);

export const stageProgressPhotos = sqliteTable("stage_progress_photos", {
  id: text("id").primaryKey(),
  progressUpdateId: text("progress_update_id").references(() => stageProgressUpdates.id),
  submissionId: text("submission_id").references(() => stageCompletionSubmissions.id),
  projectId: text("project_id").notNull().references(() => projects.id),
  projectStageId: text("project_stage_id").notNull().references(() => projectStages.id),
  projectSubStageId: text("project_sub_stage_id").references(() => projectSubStages.id),
  r2Key: text("r2_key").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  checksum: text("checksum").notNull(),
  uploadedBy: text("uploaded_by").notNull().references(() => users.id),
  isApproved: integer("is_approved").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("stage_progress_photos_r2_unique").on(table.r2Key),
  index("stage_progress_photos_stage_idx").on(table.projectStageId, table.isApproved),
  index("stage_progress_photos_update_idx").on(table.progressUpdateId),
]);

export const reimbursementClaims = sqliteTable("reimbursement_claims", {
  id: text("id").primaryKey(), projectId: text("project_id").notNull().references(() => projects.id), projectStageId: text("project_stage_id").references(() => projectStages.id),
  expenseTypeId: text("expense_type_id").references(() => expenseTypes.id),
  expenseId: text("expense_id").references(() => expenses.id),
  labourPaymentId: text("labour_payment_id").references(() => labourPayments.id),
  requesterUserId: text("requester_user_id").notNull().references(() => users.id), category: text("category").notNull(), description: text("description").notNull(),
  amountPaise: integer("amount_paise").notNull(),
  amountReimbursedPaise: integer("amount_reimbursed_paise").notNull().default(0),
  expenseDate: text("expense_date").notNull(),
  status: text("status", { enum: ["PENDING", "APPROVED", "REJECTED", "PAID"] }).notNull().default("PENDING"),
  reimbursementStatus: text("reimbursement_status", { enum: ["PENDING", "PARTIALLY_REIMBURSED", "FULLY_REIMBURSED"] }).notNull().default("PENDING"),
  receiptR2Key: text("receipt_r2_key").notNull(), receiptFileName: text("receipt_file_name").notNull(), receiptContentType: text("receipt_content_type").notNull(), receiptSizeBytes: integer("receipt_size_bytes").notNull(),
  reviewedBy: text("reviewed_by").references(() => users.id), reviewedAt: text("reviewed_at"), reviewRemarks: text("review_remarks"), paidBy: text("paid_by").references(() => users.id), paidAt: text("paid_at"),
  idempotencyKey: text("idempotency_key").notNull(), ...timestamps,
}, (table) => [
  uniqueIndex("reimbursement_idempotency_unique").on(table.idempotencyKey),
  index("reimbursement_project_status_idx").on(table.projectId, table.status),
  index("reimbursement_expense_type_id_idx").on(table.expenseTypeId),
  index("reimbursement_claims_expense_idx").on(table.expenseId),
  index("reimbursement_claims_reimb_status_idx").on(table.reimbursementStatus),
  index("reimbursement_claims_labour_payment_idx").on(table.labourPaymentId),
]);

export const vendorPayments = sqliteTable("vendor_payments", {
  id: text("id").primaryKey(),
  expenseId: text("expense_id").notNull().references(() => expenses.id),
  vendorId: text("vendor_id").notNull().references(() => vendors.id),
  projectId: text("project_id").references(() => projects.id),
  sourceAccountId: text("source_account_id").references(() => financialAccounts.id),
  fundingSource: text("funding_source", { enum: ["FINANCIAL_ACCOUNT", "SUPERVISOR_PERSONAL"] }).notNull().default("FINANCIAL_ACCOUNT"),
  amountPaise: integer("amount_paise").notNull(),
  paymentDate: text("payment_date").notNull(),
  paymentMode: text("payment_mode").notNull(),
  reference: text("reference").notNull().default(""),
  notes: text("notes").notNull().default(""),
  receiptR2Key: text("receipt_r2_key"),
  receiptFileName: text("receipt_file_name"),
  receiptContentType: text("receipt_content_type"),
  receiptSizeBytes: integer("receipt_size_bytes"),
  recordedBy: text("recorded_by").notNull().references(() => users.id),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("vendor_payments_expense_idx").on(table.expenseId),
  index("vendor_payments_vendor_idx").on(table.vendorId),
  index("vendor_payments_project_idx").on(table.projectId),
  uniqueIndex("vendor_payments_idempotency_unique").on(table.idempotencyKey),
]);

export const reimbursementPayments = sqliteTable("reimbursement_payments", {
  id: text("id").primaryKey(),
  reimbursementClaimId: text("reimbursement_claim_id").notNull().references(() => reimbursementClaims.id),
  projectId: text("project_id").notNull().references(() => projects.id),
  sourceAccountId: text("source_account_id").references(() => financialAccounts.id),
  amountPaise: integer("amount_paise").notNull(),
  paymentDate: text("payment_date").notNull(),
  paymentMode: text("payment_mode").notNull(),
  reference: text("reference").notNull().default(""),
  notes: text("notes").notNull().default(""),
  receiptR2Key: text("receipt_r2_key"),
  receiptFileName: text("receipt_file_name"),
  receiptContentType: text("receipt_content_type"),
  receiptSizeBytes: integer("receipt_size_bytes"),
  recordedBy: text("recorded_by").notNull().references(() => users.id),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("reimbursement_payments_claim_idx").on(table.reimbursementClaimId),
  index("reimbursement_payments_project_idx").on(table.projectId),
  uniqueIndex("reimbursement_payments_idempotency_unique").on(table.idempotencyKey),
]);

export const dailySiteReports = sqliteTable("daily_site_reports", {
  id: text("id").primaryKey(), projectId: text("project_id").notNull().references(() => projects.id), projectStageId: text("project_stage_id").references(() => projectStages.id),
  reportDate: text("report_date").notNull(), workCompleted: text("work_completed").notNull(), workInProgress: text("work_in_progress").notNull(), labourCount: integer("labour_count").notNull().default(0), workforceSummary: text("workforce_summary").notNull().default(""),
  materialsNotes: text("materials_notes").notNull().default(""), equipmentNotes: text("equipment_notes").notNull().default(""), issuesDelays: text("issues_delays").notNull().default(""), nextDayPlan: text("next_day_plan").notNull(),
  status: text("status", { enum: ["DRAFT", "SUBMITTED", "REVIEWED", "RETURNED"] }).notNull().default("DRAFT"), createdBy: text("created_by").notNull().references(() => users.id),
  supersedesReportId: text("supersedes_report_id"), submittedAt: text("submitted_at"), reviewedBy: text("reviewed_by").references(() => users.id), reviewedAt: text("reviewed_at"), reviewComments: text("review_comments"), returnReason: text("return_reason"), ...timestamps,
}, (table) => [index("site_reports_project_date_idx").on(table.projectId, table.reportDate), index("site_reports_status_idx").on(table.status, table.createdAt)]);

export const siteReportPhotos = sqliteTable("site_report_photos", {
  id: text("id").primaryKey(), reportId: text("report_id").notNull().references(() => dailySiteReports.id), projectId: text("project_id").notNull().references(() => projects.id),
  projectStageId: text("project_stage_id").references(() => projectStages.id), r2Key: text("r2_key").notNull(), fileName: text("file_name").notNull(), contentType: text("content_type").notNull(), sizeBytes: integer("size_bytes").notNull(), checksum: text("checksum").notNull(),
  uploadedBy: text("uploaded_by").notNull().references(() => users.id), createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("site_report_photo_r2_unique").on(table.r2Key), index("site_report_photo_report_idx").on(table.reportId)]);

export const notifications = sqliteTable("notifications", {
  id: text("id").primaryKey(), userId: text("user_id").notNull().references(() => users.id), projectId: text("project_id").references(() => projects.id),
  type: text("type").notNull(), title: text("title").notNull(), message: text("message").notNull(), targetPath: text("target_path"), readAt: text("read_at"), createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("notifications_user_read_idx").on(table.userId, table.readAt, table.createdAt)]);

export const labourRoles = sqliteTable("labour_roles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  status: text("status", { enum: ["ACTIVE", "INACTIVE"] }).notNull().default("ACTIVE"),
  createdBy: text("created_by").references(() => users.id),
  ...timestamps,
}, (table) => [
  uniqueIndex("labour_roles_name_unique").on(sql`LOWER(TRIM(${table.name}))`),
  index("labour_roles_status_idx").on(table.status),
]);

export const labours = sqliteTable("labours", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  age: integer("age"),
  phoneNumber: text("phone_number").notNull(),
  aadhaarPhotoKey: text("aadhaar_photo_key"),
  aadhaarPhotoUrl: text("aadhaar_photo_url"),
  labourType: text("labour_type", { enum: ["TEMPORARY", "PERMANENT"] }).notNull().default("TEMPORARY"),
  status: text("status", { enum: ["ACTIVE", "INACTIVE"] }).notNull().default("ACTIVE"),
  dailyWagePaise: integer("daily_wage_paise").notNull(),
  overtimePercentage: integer("overtime_percentage").notNull().default(100),
  roleId: text("role_id").references(() => labourRoles.id),
  createdBy: text("created_by").notNull().references(() => users.id),
  ...timestamps,
}, (table) => [
  index("labours_phone_idx").on(table.phoneNumber),
  index("labours_status_idx").on(table.status),
  index("labours_role_idx").on(table.roleId),
]);

export const labourProjectAssignments = sqliteTable("labour_project_assignments", {
  id: text("id").primaryKey(),
  labourId: text("labour_id").notNull().references(() => labours.id),
  projectId: text("project_id").notNull().references(() => projects.id),
  assignedBy: text("assigned_by").notNull().references(() => users.id),
  assignedAt: text("assigned_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
}, (table) => [
  uniqueIndex("labour_project_unique").on(table.labourId, table.projectId),
  index("labour_project_project_idx").on(table.projectId),
  index("labour_project_labour_idx").on(table.labourId),
]);

export const projectLabourAttendance = sqliteTable("project_labour_attendance", {
  id: text("id").primaryKey(),
  labourId: text("labour_id").notNull().references(() => labours.id),
  projectId: text("project_id").notNull().references(() => projects.id),
  attendanceDate: text("attendance_date").notNull(),
  attendanceSession: text("attendance_session", { enum: ["UNMARKED", "FULL_DAY", "HALF_DAY_MORNING", "HALF_DAY_AFTERNOON", "ABSENT", "HOLIDAY"] }).notNull(),
  overtimeHours: real("overtime_hours").notNull().default(0),
  overtimeMultiplier: text("overtime_multiplier", { enum: ["NONE", "HALF_DAY", "FULL_DAY", "1.5X", "2X", "2.5X", "0.5X", "1X", "ONE_AND_HALF", "DOUBLE", "TWO_AND_HALF"] }).notNull().default("NONE"),
  overtimeFixedPaise: integer("overtime_fixed_paise"),
  overtimePercentageSnapshot: integer("overtime_percentage_snapshot").notNull().default(100),
  dailyWagePaiseSnapshot: integer("daily_wage_paise_snapshot").notNull(),
  baseWagePaise: integer("base_wage_paise").notNull(),
  overtimeWagePaise: integer("overtime_wage_paise").notNull().default(0),
  totalWagePaise: integer("total_wage_paise").notNull(),
  notes: text("notes").notNull().default(""),
  recordedBy: text("recorded_by").notNull().references(() => users.id),
  ...timestamps,
}, (table) => [
  uniqueIndex("labour_attendance_unique").on(table.labourId, table.projectId, table.attendanceDate),
  index("labour_attendance_project_date_idx").on(table.projectId, table.attendanceDate),
  index("labour_attendance_labour_date_idx").on(table.labourId, table.attendanceDate),
  index("labour_attendance_date_idx").on(table.attendanceDate),
]);

export const labourAttendanceHistory = sqliteTable("labour_attendance_history", {
  id: text("id").primaryKey(),
  attendanceId: text("attendance_id").notNull().references(() => projectLabourAttendance.id),
  labourId: text("labour_id").notNull().references(() => labours.id),
  projectId: text("project_id").notNull().references(() => projects.id),
  attendanceDate: text("attendance_date").notNull(),
  previousSession: text("previous_session"),
  newSession: text("new_session").notNull(),
  previousOvertimeHours: real("previous_overtime_hours"),
  newOvertimeHours: real("new_overtime_hours").notNull().default(0),
  previousOvertimeMultiplier: text("previous_overtime_multiplier"),
  newOvertimeMultiplier: text("new_overtime_multiplier").notNull().default("NONE"),
  previousOvertimeFixedPaise: integer("previous_overtime_fixed_paise"),
  newOvertimeFixedPaise: integer("new_overtime_fixed_paise"),
  previousWagePaise: integer("previous_wage_paise"),
  newWagePaise: integer("new_wage_paise").notNull(),
  changedBy: text("changed_by").notNull().references(() => users.id),
  changeReason: text("change_reason").notNull().default(""),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("labour_attendance_history_attendance_idx").on(table.attendanceId),
  index("labour_attendance_history_labour_idx").on(table.labourId, table.attendanceDate),
]);

export const employeeSalarySettlementPeriods = sqliteTable("employee_salary_settlement_periods", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  salaryYear: integer("salary_year").notNull(),
  salaryMonth: integer("salary_month").notNull(),
  owner: text("owner", { enum: ["STANDARD", "BUSINESS", "RECONCILIATION"] }).notNull(),
  monthlySalaryPaise: integer("monthly_salary_paise"),
  joiningDate: text("joining_date"),
  legacyEarnedPaise: integer("legacy_earned_paise"),
  legacyStandard: integer("legacy_standard", { mode: "boolean" }).notNull().default(false),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.salaryYear, table.salaryMonth] }),
]);

export const employeeSalaryDateOwnership = sqliteTable("employee_salary_date_ownership", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "restrict" }),
  attendanceDate: text("attendance_date").notNull(),
  source: text("source", { enum: ["STANDARD", "BUSINESS"] }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.attendanceDate] }),
  check("employee_salary_ownership_date", sql`date(${table.attendanceDate}) IS NOT NULL AND date(${table.attendanceDate}) = ${table.attendanceDate}`),
  check("employee_salary_ownership_source", sql`${table.source} IN ('STANDARD', 'BUSINESS')`),
]);

export const employeeSalaryPlanTransitions = sqliteTable("employee_salary_plan_transitions", {
  id: integer("id").primaryKey(),
  plan: text("plan", { enum: ["BASIC", "STANDARD", "BUSINESS"] }).notNull(),
  observedAt: text("observed_at").notNull(),
  effectiveDate: text("effective_date").notNull(),
});

export const employeeSalaryDateReconciliation = sqliteTable("employee_salary_date_reconciliation", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "restrict" }),
  period: text("period").notNull(),
  reason: text("reason", { enum: ["OVERLAPPING_ATTENDANCE", "UNALLOCATED_STANDARD_PAYMENT",
    "FINALIZED_BUSINESS_PERIOD", "LEGACY_STANDARD_PERIOD", "MIXED_LEGACY_PERIOD"] }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.period, table.reason] }),
]);

export const standardEmployeeAttendance = sqliteTable("standard_employee_attendance", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  attendanceDate: text("attendance_date").notNull(),
  status: text("status", { enum: ["FULL_DAY", "ABSENT", "HALF_DAY_FIRST_HALF", "HALF_DAY_SECOND_HALF", "WEEKLY_OFF", "HOLIDAY"] }),
  overtimeRate: integer("ot_rate"),
  overtimeFixedPaise: integer("ot_fixed_paise"),
  fineRate: integer("fine_rate"),
  fineFixedPaise: integer("fine_fixed_paise"),
  fineReason: text("fine_reason"),
  fineProposedBy: text("fine_proposed_by").references(() => users.id),
  fineApprovedBy: text("fine_approved_by").references(() => users.id),
  fineValidatedBy: text("fine_validated_by").references(() => users.id),
  fineClearanceReference: text("fine_clearance_reference"),
  fineReviewNote: text("fine_review_note"),
  fineReviewLimitPaise: integer("fine_review_limit_paise"),
  fineApprovedAt: text("fine_approved_at"),
  updatedBy: text("updated_by").notNull().references(() => users.id),
  revision: integer("revision").notNull().default(1),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.attendanceDate] }),
  index("standard_employee_attendance_by_date").on(table.attendanceDate),
  check("standard_fine_within_limits", sql`${table.fineApprovedAt} IS NULL OR ${table.fineApprovedBy} IS NOT NULL OR ${table.fineValidatedBy} IS NOT NULL`),
]);

export const employeePayments = sqliteTable("employee_payments", {
  id: text("id").primaryKey(),
  paymentKind: text("payment_kind", { enum: ["SALARY", "ADVANCE"] }).notNull().default("SALARY"),
  unifiedSalaryPayment: integer("unified_salary_payment").notNull().default(0),
  advanceRecoveredPaise: integer("advance_recovered_paise").notNull().default(0),
  advanceRecoveryReference: text("advance_recovery_reference"),
  advanceRecoveryLimitPaise: integer("advance_recovery_limit_paise"),
  salaryYear: integer("salary_year"),
  salaryMonth: integer("salary_month"),
  monthlySalaryPaise: integer("monthly_salary_paise"),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  projectId: text("project_id").references(() => projects.id),
  sourceAccountId: text("source_account_id").references(() => financialAccounts.id),
  amountPaise: integer("amount_paise").notNull(),
  paymentDate: text("payment_date").notNull(),
  paymentMode: text("payment_mode", { enum: ["CASH", "BANK_TRANSFER", "UPI", "CHEQUE"] }).notNull(),
  reference: text("reference").notNull().default(""),
  notes: text("notes").notNull().default(""),
  recordedBy: text("recorded_by").notNull().references(() => users.id),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("employee_payments_project_employee_date_idx").on(table.projectId, table.employeeId, table.paymentDate),
  index("employee_payments_advance_project_idx").on(table.employeeId, table.projectId, table.paymentKind, table.paymentDate),
  index("employee_payments_salary_period_idx").on(table.employeeId, table.salaryYear, table.salaryMonth),
  index("employee_payments_employee_payment_date_idx").on(table.employeeId, table.paymentDate),
  check("employee_payments_unified_salary_check", sql`${table.unifiedSalaryPayment} IN (0,1) AND (${table.unifiedSalaryPayment}=0 OR ${table.paymentKind}='SALARY')`),
]);

export const employeeSalaryFrozenDays = sqliteTable("employee_salary_frozen_days", {
  employeeId: text("employee_id").notNull(),
  attendanceDate: text("attendance_date").notNull(),
  regularPaise: integer("regular_paise").notNull(),
  overtimePaise: integer("overtime_paise").notNull(),
  finePaise: integer("fine_paise").notNull(),
  monthlyDeductionPaise: integer("monthly_deduction_paise").notNull(),
  netPaise: integer("net_paise").notNull(),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.attendanceDate] }),
  foreignKey({ columns: [table.employeeId, table.attendanceDate],
    foreignColumns: [employeeSalaryDateOwnership.employeeId, employeeSalaryDateOwnership.attendanceDate] }),
  check("employee_salary_frozen_amounts_check", sql`${table.regularPaise} >= 0 AND ${table.overtimePaise} >= 0
    AND ${table.finePaise} >= 0 AND ${table.monthlyDeductionPaise} >= 0 AND ${table.netPaise} >= 0
    AND ${table.netPaise} = ${table.regularPaise} + ${table.overtimePaise} - ${table.finePaise} - ${table.monthlyDeductionPaise}`),
]);

export const employeeSalaryDailyAllocations = sqliteTable("employee_salary_daily_allocations", {
  paymentId: text("payment_id").notNull().references(() => employeePayments.id),
  employeeId: text("employee_id").notNull(),
  attendanceDate: text("attendance_date").notNull(),
  cashPaise: integer("cash_paise").notNull(),
  advanceOffsetPaise: integer("advance_offset_paise").notNull(),
}, (table) => [
  primaryKey({ columns: [table.paymentId, table.attendanceDate] }),
  foreignKey({ columns: [table.employeeId, table.attendanceDate],
    foreignColumns: [employeeSalaryFrozenDays.employeeId, employeeSalaryFrozenDays.attendanceDate] }),
  index("employee_salary_daily_allocations_by_day").on(table.employeeId, table.attendanceDate),
  check("employee_salary_daily_allocation_check", sql`${table.cashPaise} >= 0 AND ${table.advanceOffsetPaise} >= 0
    AND ${table.cashPaise} + ${table.advanceOffsetPaise} > 0`),
]);

export const employeeSalarySourceRevisions = sqliteTable("employee_salary_source_revisions", {
  scope: text("scope").primaryKey().notNull(),
  revision: integer("revision").notNull(),
});

export const manualEmployeeFineClearances = sqliteTable("manual_employee_fine_clearances", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  attendanceDate: text("attendance_date").notNull(),
  reason: text("reason").notNull(),
  evidenceReference: text("evidence_reference").notNull(),
  coveredAttendanceDates: text("covered_attendance_dates").notNull().default("[]"),
  coverageSourceDate: text("coverage_source_date"),
  statutoryWagesPaise: integer("statutory_wages_paise").notNull(),
  otherDeductionsPaise: integer("other_deductions_paise").notNull(),
  maximumFinePaise: integer("maximum_fine_paise").notNull(),
  clearedOn: text("cleared_on").notNull(),
  recoverBy: text("recover_by").notNull(),
  recoveredPaymentId: text("recovered_payment_id").references(() => employeePayments.id),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.attendanceDate] }),
]);

export const labourPayments = sqliteTable("labour_payments", {
  id: text("id").primaryKey(),
  labourId: text("labour_id").notNull().references(() => labours.id),
  projectId: text("project_id").notNull().references(() => projects.id),
  fundingSource: text("funding_source", { enum: ["FINANCIAL_ACCOUNT", "SUPERVISOR_PERSONAL"] }).notNull().default("FINANCIAL_ACCOUNT"),
  sourceAccountId: text("source_account_id").references(() => financialAccounts.id),
  amountPaise: integer("amount_paise").notNull(),
  wageSettlementPaise: integer("wage_settlement_paise").notNull().default(0),
  advancePaise: integer("advance_paise").notNull().default(0),
  advanceRecoveredPaise: integer("advance_recovered_paise").notNull().default(0),
  paymentDate: text("payment_date").notNull(),
  paymentMode: text("payment_mode").notNull(),
  reference: text("reference").notNull().default(""),
  notes: text("notes").notNull().default(""),
  receiptR2Key: text("receipt_r2_key"),
  receiptFileName: text("receipt_file_name"),
  receiptContentType: text("receipt_content_type"),
  receiptSizeBytes: integer("receipt_size_bytes"),
  recordedBy: text("recorded_by").notNull().references(() => users.id),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("labour_payments_idempotency_unique").on(table.idempotencyKey),
  index("labour_payments_labour_idx").on(table.labourId),
  index("labour_payments_project_idx").on(table.projectId),
  index("labour_payments_date_idx").on(table.paymentDate),
]);

export const labourWageSettlementAllocations = sqliteTable("labour_wage_settlement_allocations", {
  paymentId: text("payment_id").notNull().references(() => labourPayments.id),
  attendanceId: text("attendance_id").notNull().references(() => projectLabourAttendance.id),
  attendanceDate: text("attendance_date").notNull(),
  projectId: text("project_id").notNull().references(() => projects.id),
  earningsPaise: integer("earnings_paise").notNull(),
  cashPaise: integer("cash_paise").notNull(),
  advanceOffsetPaise: integer("advance_offset_paise").notNull(),
  fineDeductionPaise: integer("fine_deduction_paise").notNull().default(0),
}, (table) => [
  primaryKey({ columns: [table.paymentId, table.attendanceId] }),
  index("labour_wage_allocation_attendance_idx").on(table.attendanceId),
  check("labour_wage_allocation_positive_earnings", sql`${table.earningsPaise} > 0`),
  check("labour_wage_allocation_nonnegative_cash", sql`${table.cashPaise} >= 0`),
  check("labour_wage_allocation_nonnegative_offset", sql`${table.advanceOffsetPaise} >= 0`),
  check("labour_wage_allocation_valid_total", sql`${table.cashPaise} + ${table.advanceOffsetPaise} BETWEEN 1 AND ${table.earningsPaise}`),
]);

export const labourAdvances = sqliteTable("labour_advances", {
  id: text("id").primaryKey(),
  labourId: text("labour_id").notNull().references(() => labours.id),
  projectId: text("project_id").notNull().references(() => projects.id),
  paymentId: text("payment_id").notNull().references(() => labourPayments.id),
  originalAmountPaise: integer("original_amount_paise").notNull(),
  recoveredAmountPaise: integer("recovered_amount_paise").notNull().default(0),
  remainingAmountPaise: integer("remaining_amount_paise").notNull(),
  status: text("status", { enum: ["OPEN", "PARTIALLY_RECOVERED", "RECOVERED"] }).notNull().default("OPEN"),
  notes: text("notes").notNull().default(""),
  createdBy: text("created_by").notNull().references(() => users.id),
  ...timestamps,
}, (table) => [
  index("labour_advances_labour_project_idx").on(table.labourId, table.projectId),
  index("labour_advances_status_idx").on(table.status),
  index("labour_advances_payment_idx").on(table.paymentId),
]);

export const labourAdvanceRecoveries = sqliteTable("labour_advance_recoveries", {
  id: text("id").primaryKey(),
  advanceId: text("advance_id").notNull().references(() => labourAdvances.id),
  paymentId: text("payment_id").notNull().references(() => labourPayments.id),
  amountPaise: integer("amount_paise").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("labour_advance_recoveries_advance_idx").on(table.advanceId),
  index("labour_advance_recoveries_payment_idx").on(table.paymentId),
]);


export const employeeFundRequests = sqliteTable("employee_fund_requests", {
  id: text("id").primaryKey(),
  projectId: text("project_id").references(() => projects.id),
  reservedAccountId: text("reserved_account_id").references(() => financialAccounts.id),
  requesterEmployeeId: text("requester_employee_id").notNull().references(() => employees.id),
  requestedAmountPaise: integer("requested_amount_paise").notNull(),
  approvedAmountPaise: integer("approved_amount_paise"),
  purpose: text("purpose").notNull(),
  description: text("description"),
  status: text("status", { enum: ["PENDING", "APPROVED", "REJECTED", "CANCELLED", "DISBURSED"] }).notNull().default("PENDING"),
  reviewedBy: text("reviewed_by").references(() => users.id),
  reviewedAt: text("reviewed_at"),
  approvalReason: text("approval_reason"),
  rejectionReason: text("rejection_reason"),
  fundTransferId: text("fund_transfer_id").references(() => fundTransfers.id),
  disbursedAmountPaise: integer("disbursed_amount_paise"),
  disbursedBy: text("disbursed_by").references(() => users.id),
  disbursedAt: text("disbursed_at"),
  ...timestamps,
}, (table) => [
  index("employee_fund_requests_project_status_idx").on(table.projectId, table.status),
  index("employee_fund_requests_employee_idx").on(table.requesterEmployeeId),
  index("employee_fund_requests_status_idx").on(table.status),
]);

export const erpRestoreGuard = sqliteTable("erp_restore_guard", {
  id: integer("id").primaryKey(),
}, (table) => [check("erp_restore_guard_singleton", sql`${table.id} = 1`)]);

export const erpResetJobs = sqliteTable("erp_reset_jobs", {
  id: text("id").primaryKey().notNull(),
  actorId: text("actor_id").notNull(),
  requestId: text("request_id").notNull().unique(),
  phase: text("phase").notNull(),
  checkpoint: text("checkpoint").notNull().default("{}"),
  leaseId: text("lease_id"),
  leaseUntil: integer("lease_until"),
  ...timestamps,
}, (table) => [
  check("erp_reset_jobs_phase", sql`${table.phase} IN ('DRAINING','DATABASE','FILES','BRANDING','DEFAULTS','VERIFY','COMPLETE','FAILED')`),
  uniqueIndex("erp_reset_jobs_maintenance").on(sql`(1)`).where(sql`${table.phase} NOT IN ('COMPLETE','FAILED')`),
]);

export const userModulePermissions = sqliteTable("user_module_permissions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  moduleId: text("module_id").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("user_module_permissions_user_module_unique").on(table.userId, table.moduleId),
  index("user_module_permissions_user_idx").on(table.userId),
]);


// ==========================================
// PAYROLL MANAGEMENT TABLES
// ==========================================

export const payrollSettings = sqliteTable("payroll_settings", {
  id: text("id").primaryKey(),
  effectiveFrom: text("effective_from").notNull(),
  payrollDivisorMode: text("payroll_divisor_mode", { enum: ["CALENDAR_DAYS", "FIXED_30", "FIXED_26"] }).notNull().default("CALENDAR_DAYS"),
  customDivisor: integer("custom_divisor"),
  pfWageCeilingPaise: integer("pf_wage_ceiling_paise").notNull().default(1500000),
  pfEmployeeRatePercent: real("pf_employee_rate_percent").notNull().default(12.0),
  pfEmployerRatePercent: real("pf_employer_rate_percent").notNull().default(12.0),
  pfRestrictToCeiling: integer("pf_restrict_to_ceiling", { mode: "boolean" }).notNull().default(true),
  esiWageCeilingPaise: integer("esi_wage_ceiling_paise").notNull().default(2100000),
  esiEmployeeRatePercent: real("esi_employee_rate_percent").notNull().default(0.75),
  esiEmployerRatePercent: real("esi_employer_rate_percent").notNull().default(3.25),
  ptRulesJson: text("pt_rules_json").notNull().default("[]"),
  overtimePaymentRulesJson: text("overtime_payment_rules_json"),
  automatedPayrollEnabled: integer("automated_payroll_enabled", { mode: "boolean" }).notNull().default(false),
  showPfColumn: integer("show_pf_column", { mode: "boolean" }).notNull().default(true),
  showEsiColumn: integer("show_esi_column", { mode: "boolean" }).notNull().default(true),
  showPtColumn: integer("show_pt_column", { mode: "boolean" }).notNull().default(true),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdBy: text("created_by").references(() => users.id),
  updatedBy: text("updated_by").references(() => users.id),
  ...timestamps,
}, (table) => [
  index("payroll_settings_effective_idx").on(table.effectiveFrom, table.isActive),
]);

export const employeePayrollConfig = sqliteTable("employee_payroll_config", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  monthlyGrossPaise: integer("monthly_gross_paise").notNull(),
  basicSalaryPaise: integer("basic_salary_paise").notNull(),
  daPaise: integer("da_paise").notNull().default(0),
  hraPaise: integer("hra_paise").notNull().default(0),
  otherAllowancesPaise: integer("other_allowances_paise").notNull().default(0),
  effectiveDate: text("effective_date").notNull(),
  payrollStatus: text("payroll_status", { enum: ["ACTIVE", "INACTIVE"] }).notNull().default("ACTIVE"),
  pfMode: text("pf_mode", { enum: ["STATUTORY", "FIXED", "NOT_APPLICABLE"] }).notNull().default("STATUTORY"),
  fixedPfPaise: integer("fixed_pf_paise").notNull().default(0),
  esiMode: text("esi_mode", { enum: ["STATUTORY", "FIXED", "NOT_APPLICABLE"] }).notNull().default("STATUTORY"),
  fixedEsiPaise: integer("fixed_esi_paise").notNull().default(0),
  ptApplicable: integer("pt_applicable", { mode: "boolean" }).notNull().default(false),
  otherDeductionsPaise: integer("other_deductions_paise").notNull().default(0),
  salaryAdvanceRecoveryPaise: integer("salary_advance_recovery_paise").notNull().default(0),
  remarks: text("remarks").notNull().default(""),
  ...timestamps,
}, (table) => [
  uniqueIndex("employee_payroll_config_emp_unique").on(table.employeeId),
  index("employee_payroll_config_status_idx").on(table.payrollStatus),
]);

export const employeePayrollConfigHistory = sqliteTable("employee_payroll_config_history", {
  id: text("id").primaryKey(),
  configId: text("config_id").notNull().references(() => employeePayrollConfig.id),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  monthlyGrossPaise: integer("monthly_gross_paise").notNull(),
  basicSalaryPaise: integer("basic_salary_paise").notNull(),
  daPaise: integer("da_paise").notNull().default(0),
  hraPaise: integer("hra_paise").notNull().default(0),
  otherAllowancesPaise: integer("other_allowances_paise").notNull().default(0),
  effectiveDate: text("effective_date").notNull(),
  payrollStatus: text("payroll_status").notNull(),
  pfMode: text("pf_mode").notNull(),
  fixedPfPaise: integer("fixed_pf_paise").notNull().default(0),
  esiMode: text("esi_mode").notNull(),
  fixedEsiPaise: integer("fixed_esi_paise").notNull().default(0),
  ptApplicable: integer("pt_applicable", { mode: "boolean" }).notNull().default(false),
  otherDeductionsPaise: integer("other_deductions_paise").notNull().default(0),
  salaryAdvanceRecoveryPaise: integer("salary_advance_recovery_paise").notNull().default(0),
  changedBy: text("changed_by").notNull().references(() => users.id),
  changedAt: text("changed_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  changeReason: text("change_reason").notNull().default(""),
}, (table) => [
  index("employee_payroll_history_emp_idx").on(table.employeeId, table.changedAt),
]);

export const payrollAttendance = sqliteTable("payroll_attendance", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  totalMonthDays: real("total_month_days").notNull(),
  presentDays: real("present_days").notNull().default(0),
  paidLeaveDays: real("paid_leave_days").notNull().default(0),
  unpaidLeaveDays: real("unpaid_leave_days").notNull().default(0),
  halfDays: real("half_days").notNull().default(0),
  holidayDays: real("holiday_days").notNull().default(0),
  weeklyOffDays: real("weekly_off_days").notNull().default(0),
  otherPaidDays: real("other_paid_days").notNull().default(0),
  payableDays: real("payable_days").notNull().default(0),
  absentDays: real("absent_days").notNull().default(0),
  overtimeMinutes: integer("overtime_minutes").notNull().default(0),
  overtimeDays: real("overtime_days").notNull().default(0),
  markedWorkingDays: real("marked_working_days").notNull().default(0),
  scheduledWorkingDays: real("scheduled_working_days").notNull().default(0),
  completionStatus: text("completion_status", { enum: ["COMPLETE", "INCOMPLETE"] }).notNull().default("COMPLETE"),
  attendanceBreakdownJson: text("attendance_breakdown_json"),
  notes: text("notes").notNull().default(""),
  ...timestamps,
}, (table) => [
  uniqueIndex("payroll_attendance_emp_period_unique").on(table.employeeId, table.year, table.month),
  index("payroll_attendance_period_idx").on(table.year, table.month),
]);

export const payrollRuns = sqliteTable("payroll_runs", {
  id: text("id").primaryKey(),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  status: text("status", { enum: ["DRAFT", "CALCULATED", "APPROVED", "PARTIALLY_PAID", "PAID"] }).notNull().default("DRAFT"),
  totalGrossPaise: integer("total_gross_paise").notNull().default(0),
  totalDeductionsPaise: integer("total_deductions_paise").notNull().default(0),
  totalNetPaise: integer("total_net_paise").notNull().default(0),
  totalPaidPaise: integer("total_paid_paise").notNull().default(0),
  totalEmployees: integer("total_employees").notNull().default(0),
  approvedBy: text("approved_by").references(() => users.id),
  approvedAt: text("approved_at"),
  createdBy: text("created_by").notNull().references(() => users.id),
  ...timestamps,
}, (table) => [
  uniqueIndex("payroll_runs_period_unique").on(table.year, table.month),
  index("payroll_runs_status_idx").on(table.status),
]);

export const payrollEntries = sqliteTable("payroll_entries", {
  id: text("id").primaryKey(),
  payrollRunId: text("payroll_run_id").notNull().references(() => payrollRuns.id),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  status: text("status", { enum: ["DRAFT", "CALCULATED", "APPROVED", "PARTIALLY_PAID", "PAID"] }).notNull().default("DRAFT"),
  // Attendance Snapshot
  calendarDays: real("calendar_days").notNull(),
  payableDays: real("payable_days").notNull(),
  presentDays: real("present_days").notNull(),
  paidLeaveDays: real("paid_leave_days").notNull(),
  unpaidLeaveDays: real("unpaid_leave_days").notNull(),
  halfDays: real("half_days").notNull().default(0),
  holidayDays: real("holiday_days").notNull().default(0),
  weeklyOffDays: real("weekly_off_days").notNull().default(0),
  otherPaidDays: real("other_paid_days").notNull().default(0),
  // Earnings Snapshot
  monthlyGrossPaise: integer("monthly_gross_paise").notNull(),
  basicPaise: integer("basic_paise").notNull(),
  daPaise: integer("da_paise").notNull().default(0),
  hraPaise: integer("hra_paise").notNull().default(0),
  otherAllowancesPaise: integer("other_allowances_paise").notNull().default(0),
  dailySalaryPaise: integer("daily_salary_paise").notNull(),
  unpaidDeductionPaise: integer("unpaid_deduction_paise").notNull(),
  earnedGrossPaise: integer("earned_gross_paise").notNull(),
  // Deductions Snapshot
  pfMode: text("pf_mode").notNull(),
  pfWagePaise: integer("pf_wage_paise").notNull().default(0),
  employeePfPaise: integer("employee_pf_paise").notNull().default(0),
  employerPfPaise: integer("employer_pf_paise").notNull().default(0),
  esiApplicable: integer("esi_applicable", { mode: "boolean" }).notNull().default(false),
  employeeEsiPaise: integer("employee_esi_paise").notNull().default(0),
  employerEsiPaise: integer("employer_esi_paise").notNull().default(0),
  professionalTaxPaise: integer("professional_tax_paise").notNull().default(0),
  advanceRecoveryPaise: integer("advance_recovery_paise").notNull().default(0),
  otherDeductionsPaise: integer("other_deductions_paise").notNull().default(0),
  totalDeductionsPaise: integer("total_deductions_paise").notNull(),
  // Totals & Disbursement
  netPayablePaise: integer("net_payable_paise").notNull(),
  paidAmountPaise: integer("paid_amount_paise").notNull().default(0),
  balancePaise: integer("balance_paise").notNull(),
  calculationSnapshotJson: text("calculation_snapshot_json"),
  ...timestamps,
}, (table) => [
  uniqueIndex("payroll_entries_emp_period_unique").on(table.employeeId, table.year, table.month),
  index("payroll_entries_run_idx").on(table.payrollRunId),
  index("payroll_entries_period_status_idx").on(table.year, table.month, table.status),
]);

export const payrollPayments = sqliteTable("payroll_payments", {
  id: text("id").primaryKey(),
  payrollEntryId: text("payroll_entry_id").notNull().references(() => payrollEntries.id),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  amountPaise: integer("amount_paise").notNull(),
  paymentDate: text("payment_date").notNull(),
  paymentMethod: text("payment_method").notNull(),
  referenceNumber: text("reference_number").notNull().default(""),
  notes: text("notes").notNull().default(""),
  idempotencyKey: text("idempotency_key"),
  resultJson: text("result_json"),
  sourceAccountId: text("source_account_id").references(() => financialAccounts.id),
  advanceRecoveredPaise: integer("advance_recovered_paise").notNull().default(0),
  recordedBy: text("recorded_by").notNull().references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("payroll_payments_idempotency_unique").on(table.idempotencyKey),
  uniqueIndex("payroll_payments_entry_recovery_unique").on(table.payrollEntryId).where(sql`${table.advanceRecoveredPaise} > 0`),
  check("payroll_payments_advance_recovery_valid", sql`${table.advanceRecoveredPaise} >= 0 AND
    (${table.advanceRecoveredPaise} = 0 OR ${table.sourceAccountId} IS NOT NULL)`),
  index("payroll_payments_entry_idx").on(table.payrollEntryId),
  index("payroll_payments_emp_period_idx").on(table.employeeId, table.year, table.month),
]);

export const payrollApprovalRevision = sqliteTable("payroll_approval_revision", {
  id: integer("id").primaryKey(),
  revision: integer("revision").notNull(),
}, (table) => [check("payroll_approval_revision_singleton", sql`${table.id} = 1`)]);

export const payrollCancelledPaymentRequests = sqliteTable("payroll_cancelled_payment_requests", {
  idempotencyKey: text("idempotency_key").primaryKey().notNull(),
  payrollEntryId: text("payroll_entry_id").notNull().references(() => payrollEntries.id),
  cancelledAt: text("cancelled_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const payrollAuditLogs = sqliteTable("payroll_audit_logs", {
  id: text("id").primaryKey(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  action: text("action").notNull(),
  actorId: text("actor_id").notNull().references(() => users.id),
  detailsJson: text("details_json").notNull().default("{}"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("payroll_audit_entity_idx").on(table.entityType, table.entityId),
]);


// ==========================================
// EMPLOYEE ATTENDANCE TABLES
// ==========================================

export const officeAttendanceSettings = sqliteTable("office_attendance_settings", {
  id: text("id").primaryKey().default("default"),
  officeName: text("office_name").notNull().default(""),
  officeAddress: text("office_address").notNull().default(""),
  latitude: real("latitude"),
  longitude: real("longitude"),
  radiusMeters: integer("radius_meters").notNull().default(50),
  maxAccuracyMeters: integer("max_accuracy_meters").notNull().default(50),
  allowSelfAttendance: integer("allow_self_attendance", { mode: "boolean" }).notNull().default(true),
  updatedBy: text("updated_by").references(() => users.id),
  ...timestamps,
});

export const employeeAttendanceRecords = sqliteTable("employee_attendance_records", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  attendanceDate: text("attendance_date").notNull(),
  status: text("status", { enum: ["ON_WORKING", "FULL_DAY", "HALF_DAY", "INSUFFICIENT_HOURS", "ABSENT", "ON_LEAVE", "PAID_LEAVE", "UNPAID_LEAVE", "MISSING_CHECKOUT", "HOLIDAY", "WEEKLY_OFF"] }).notNull(),
  overtimeMinutes: integer("overtime_minutes").notNull().default(0),
  overtimeActualMinutes: integer("overtime_actual_minutes"),
  overtimeEligibleMinutes: integer("overtime_eligible_minutes"),
  overtimeApprovedMinutes: integer("overtime_approved_minutes"),
  overtimeReviewStatus: text("overtime_review_status", { enum: ["PENDING", "APPROVED", "REJECTED"] }),
  overtimeMultiplier: text("overtime_multiplier", { enum: ["NONE", "HALF_DAY", "FULL_DAY", "1.5X", "2X", "2.5X", "0.5X", "1X", "ONE_AND_HALF", "DOUBLE", "TWO_AND_HALF"] }).notNull().default("NONE"),
  remarks: text("remarks").notNull().default(""),
  markedBy: text("marked_by").notNull().references(() => users.id),
  attendanceSource: text("attendance_source", { enum: ["ADMIN", "SELF_GPS", "EMPLOYEE_PORTAL", "LEAVE_APPROVAL"] }).notNull().default("ADMIN"),
  gpsLatitude: real("gps_latitude"),
  gpsLongitude: real("gps_longitude"),
  gpsAccuracyMeters: real("gps_accuracy_meters"),
  authorizedLocationType: text("authorized_location_type", { enum: ["PROJECT", "OFFICE"] }),
  authorizedProjectId: text("authorized_project_id").references(() => projects.id),
  authorizedLocationName: text("authorized_location_name"),
  authorizedLatitudeSnapshot: real("authorized_latitude_snapshot"),
  authorizedLongitudeSnapshot: real("authorized_longitude_snapshot"),
  distanceMeters: real("distance_meters"),
  gpsVerifiedAt: text("gps_verified_at"),
  verificationStatus: text("verification_status", { enum: ["VERIFIED", "ADMIN_MANUAL", "ADMIN_OVERRIDE", "ADMIN_PUNCH_CORRECTION", "ADMIN_NO_SHOW", "AUTO_NO_SHOW"] }).notNull().default("ADMIN_MANUAL"),
  checkInTime: text("check_in_time"),
  checkInMode: text("check_in_mode", { enum: ["MANUAL", "AUTOMATED"] }),
  checkOutTime: text("check_out_time"),
  checkoutExpiredAt: text("checkout_expired_at"),
  checkoutPayrollSyncPending: integer("checkout_payroll_sync_pending", { mode: "boolean" }).notNull().default(false),
  checkInIp: text("check_in_ip"),
  checkOutIp: text("check_out_ip"),
  checkInLatitude: real("check_in_latitude"),
  checkInLongitude: real("check_in_longitude"),
  checkOutLatitude: real("check_out_latitude"),
  checkOutLongitude: real("check_out_longitude"),
  totalWorkingMinutes: integer("total_working_minutes").notNull().default(0),
  approvedLeave: text("approved_leave"),
  holidayWorkMinutes: integer("holiday_work_minutes"),
  weeklyOffWorkMinutes: integer("weekly_off_work_minutes"),
  isLateCheckIn: integer("is_late_check_in", { mode: "boolean" }).notNull().default(false),
  lateMinutes: integer("late_minutes").notNull().default(0),
  isEarlyCheckout: integer("is_early_checkout", { mode: "boolean" }).notNull().default(false),
  earlyMinutes: integer("early_minutes").notNull().default(0),
  shiftId: text("shift_id"),
  shiftSnapshot: text("shift_snapshot"),
  geofenceResults: text("geofence_results"),
  ...timestamps,
}, (table) => [
  uniqueIndex("employee_attendance_emp_date_unique").on(table.employeeId, table.attendanceDate),
  index("emp_attendance_pending_cutoff_sync_idx").on(table.employeeId, table.attendanceDate)
    .where(sql`${table.checkoutPayrollSyncPending} = 1`),
  index("employee_attendance_date_idx").on(table.attendanceDate),
  index("employee_attendance_emp_idx").on(table.employeeId),
]);

export const employeeAttendanceGpsAttempts = sqliteTable("employee_attendance_gps_attempts", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  attendanceDate: text("attendance_date").notNull(),
  submittedLatitude: real("submitted_latitude"),
  submittedLongitude: real("submitted_longitude"),
  submittedAccuracy: real("submitted_accuracy"),
  authorizedLocationType: text("authorized_location_type"),
  authorizedProjectId: text("authorized_project_id"),
  authorizedLocationName: text("authorized_location_name"),
  distanceMeters: real("distance_meters"),
  allowedRadiusMeters: integer("allowed_radius_meters").notNull().default(500),
  outcome: text("outcome", { enum: ["VERIFIED", "OUTSIDE_RADIUS", "LOW_ACCURACY", "MISSING_CONFIG", "STALE_COORDS", "DUPLICATE", "REJECTED", "GEOFENCE_BLOCKED"] }).notNull(),
  rejectionReason: text("rejection_reason").notNull().default(""),
  geofenceEvidence: text("geofence_evidence"),
  attemptedAt: text("attempted_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("emp_att_gps_attempts_emp_time_idx").on(table.employeeId, table.attemptedAt),
  index("idx_attendance_geofence_attempts_date").on(table.attendanceDate, table.employeeId).where(sql`${table.geofenceEvidence} IS NOT NULL`),
]);

export const employeeAttendanceHistory = sqliteTable("employee_attendance_history", {
  id: text("id").primaryKey(),
  attendanceId: text("attendance_id").notNull().references(() => employeeAttendanceRecords.id, { onDelete: "cascade" }),
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  attendanceDate: text("attendance_date").notNull(),
  previousStatus: text("previous_status"),
  newStatus: text("new_status").notNull(),
  previousOvertimeMinutes: integer("previous_overtime_minutes").default(0),
  newOvertimeMinutes: integer("new_overtime_minutes").notNull().default(0),
  previousOvertimeMultiplier: text("previous_overtime_multiplier"),
  newOvertimeMultiplier: text("new_overtime_multiplier").notNull().default("NONE"),
  previousRemarks: text("previous_remarks").default(""),
  newRemarks: text("new_remarks").notNull().default(""),
  punchCorrection: text("punch_correction"),
  changeReason: text("change_reason").notNull().default(""),
  changedBy: text("changed_by").notNull().references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  check("employee_attendance_punch_correction_json", sql`${table.punchCorrection} IS NULL OR json_valid(${table.punchCorrection})`),
  index("employee_attendance_history_att_idx").on(table.attendanceId),
  index("employee_attendance_history_emp_date_idx").on(table.employeeId, table.attendanceDate),
]);

export const automatedAttendancePeriodEvents = sqliteTable("automated_attendance_period_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  period: text("period").notNull(),
  action: text("action", { enum: ["LOCK", "UNLOCK"] }).notNull(),
  reason: text("reason").notNull(),
  actorId: text("actor_id").notNull().references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("automated_attendance_period_events_lookup").on(table.employeeId, table.period, sql`${table.id} DESC`),
  check("automated_attendance_period_format", sql`length(${table.period}) = 7 AND ${table.period} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'`),
  check("automated_attendance_period_action", sql`${table.action} IN ('LOCK', 'UNLOCK')`),
  check("automated_attendance_period_reason", sql`${table.action} = 'LOCK' OR length(trim(${table.reason})) >= 3`),
]);

export const automatedAttendancePayrollSync = sqliteTable("automated_attendance_payroll_sync", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  period: text("period").notNull(),
  revision: text("revision").notNull(),
  actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
  attempts: integer("attempts").notNull().default(0),
  availableAt: integer("available_at").notNull().default(0),
  lastError: text("last_error"),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.period] }),
  index("automated_attendance_payroll_sync_due").on(table.availableAt, table.employeeId, table.period),
]);

export const automatedAttendanceNoShowCursor = sqliteTable("automated_attendance_no_show_cursor", {
  kind: text("kind", { enum: ["DAY", "OVERNIGHT"] }).primaryKey(),
  attendanceDate: text("attendance_date").notNull(),
  lastEmployeeId: text("last_employee_id").notNull().default(""),
}, (table) => [check("automated_attendance_no_show_cursor_kind", sql`${table.kind} IN ('DAY','OVERNIGHT')`)]);

// ==========================================
// PROJECT TASKS & DAILY TASK UPDATES
// ==========================================

export const projectTasks = sqliteTable("project_tasks", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  projectStageId: text("project_stage_id").notNull().references(() => projectStages.id),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  dueDate: text("due_date"),
  priority: text("priority", { enum: ["LOW", "MEDIUM", "HIGH"] }).notNull().default("MEDIUM"),
  status: text("status", { enum: ["PENDING", "IN_PROGRESS", "COMPLETED"] }).notNull().default("IN_PROGRESS"),
  createdBy: text("created_by").notNull().references(() => users.id),
  assignedToType: text("assigned_to_type", { enum: ["EMPLOYEE", "LABOUR"] }).notNull().default("EMPLOYEE"),
  assignedEmployeeId: text("assigned_employee_id").references(() => employees.id),
  assignedLabourId: text("assigned_labour_id").references(() => labours.id),
  completedAt: text("completed_at"),
  completedBy: text("completed_by").references(() => users.id),
  reopenedAt: text("reopened_at"),
  reopenedBy: text("reopened_by").references(() => users.id),
  reopenedReason: text("reopened_reason"),
  ...timestamps,
}, (table) => [
  index("project_tasks_project_idx").on(table.projectId),
  index("project_tasks_stage_idx").on(table.projectStageId),
  index("project_tasks_status_idx").on(table.status),
  index("project_tasks_priority_idx").on(table.priority),
  index("project_tasks_assigned_emp_idx").on(table.assignedEmployeeId),
  index("project_tasks_assigned_labour_idx").on(table.assignedLabourId),
]);

export const projectTaskAssignments = sqliteTable("project_task_assignments", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull().references(() => projectTasks.id, { onDelete: "cascade" }),
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  assignedBy: text("assigned_by").notNull().references(() => users.id),
  assignedAt: text("assigned_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  completedAt: text("completed_at"),
  completedBy: text("completed_by").references(() => users.id),
}, (table) => [
  uniqueIndex("project_task_assignment_unique").on(table.taskId, table.employeeId),
  index("project_task_assignments_emp_idx").on(table.employeeId),
  index("project_task_assignments_task_idx").on(table.taskId),
]);

export const taskActivityLogs = sqliteTable("task_activity_logs", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull().references(() => projectTasks.id, { onDelete: "cascade" }),
  action: text("action").notNull(),
  actorId: text("actor_id").notNull().references(() => users.id),
  actorName: text("actor_name").notNull(),
  details: text("details").notNull().default(""),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("task_activity_logs_task_idx").on(table.taskId, table.createdAt),
]);

export const dailyTaskUpdates = sqliteTable("daily_task_updates", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  projectStageId: text("project_stage_id").notNull().references(() => projectStages.id),
  taskId: text("task_id").references(() => projectTasks.id, { onDelete: "set null" }),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  employeeName: text("employee_name").notNull(),
  title: text("title").notNull(),
  remarks: text("remarks").notNull().default(""),
  submissionDate: text("submission_date").notNull(),
  createdBy: text("created_by").notNull().references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("daily_task_updates_project_idx").on(table.projectId),
  index("daily_task_updates_stage_idx").on(table.projectStageId),
  index("daily_task_updates_task_idx").on(table.taskId),
  index("daily_task_updates_employee_idx").on(table.employeeId),
  index("daily_task_updates_date_idx").on(table.submissionDate),
]);

export const dailyTaskPhotos = sqliteTable("daily_task_photos", {
  id: text("id").primaryKey(),
  dailyTaskId: text("daily_task_id").notNull().references(() => dailyTaskUpdates.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull().references(() => projects.id),
  r2Key: text("r2_key").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  checksum: text("checksum").notNull(),
  uploadedBy: text("uploaded_by").notNull().references(() => users.id),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("daily_task_photos_r2_unique").on(table.r2Key),
  index("daily_task_photos_task_idx").on(table.dailyTaskId),
  index("daily_task_photos_proj_idx").on(table.projectId),
]);

export const projectImageClientApprovals = sqliteTable("project_image_client_approvals", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  imageId: text("image_id").notNull(),
  imageType: text("image_type").notNull(),
  isApproved: integer("is_approved").notNull().default(1),
  approvedBy: text("approved_by").notNull().references(() => users.id),
  approvedAt: text("approved_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  revokedBy: text("revoked_by").references(() => users.id),
  revokedAt: text("revoked_at"),
}, (table) => [
  uniqueIndex("project_image_approvals_img_idx").on(table.imageId),
  index("project_image_approvals_proj_idx").on(table.projectId, table.isApproved),
]);

export const simplePaymentRequests = sqliteTable("simple_payment_requests", {
  id: text("id").primaryKey(),
  requestNumber: text("request_number").notNull(),
  requesterUserId: text("requester_user_id").notNull().references(() => users.id),
  requesterRole: text("requester_role").notNull(),
  recipientUserId: text("recipient_user_id").notNull().references(() => users.id),
  recipientRole: text("recipient_role").notNull(),
  projectId: text("project_id").references(() => projects.id),
  amountPaise: integer("amount_paise").notNull(),
  currency: text("currency").notNull().default("INR"),
  purpose: text("purpose").notNull(),
  notes: text("notes").notNull().default(""),
  status: text("status", { enum: ["PENDING", "AWAITING_VERIFICATION", "PAID", "REJECTED", "CANCELLED"] }).notNull().default("PENDING"),
  ...timestamps,
}, (table) => [
  uniqueIndex("simple_payment_requests_num_unique").on(table.requestNumber),
  index("simple_payment_requests_requester_idx").on(table.requesterUserId, table.status),
  index("simple_payment_requests_recipient_idx").on(table.recipientUserId, table.status),
  index("simple_payment_requests_project_idx").on(table.projectId),
]);

export const simplePaymentTransactions = sqliteTable("simple_payment_transactions", {
  id: text("id").primaryKey(),
  paymentReference: text("payment_reference").notNull(),
  paymentRequestId: text("payment_request_id").references(() => simplePaymentRequests.id),
  payerUserId: text("payer_user_id").notNull().references(() => users.id),
  payerRole: text("payer_role").notNull(),
  recipientUserId: text("recipient_user_id").notNull().references(() => users.id),
  recipientRole: text("recipient_role").notNull(),
  paymentType: text("payment_type", { enum: ["MONEY_RECEIVED", "MONEY_PAID"] }).notNull().default("MONEY_RECEIVED"),
  projectId: text("project_id").references(() => projects.id),
  amountPaise: integer("amount_paise").notNull(),
  currency: text("currency").notNull().default("INR"),
  paymentMethod: text("payment_method", { enum: ["UPI", "BANK_TRANSFER", "CASH"] }).notNull(),
  paymentDate: text("payment_date").notNull(),
  transactionReference: text("transaction_reference").notNull().default(""),
  proofR2Key: text("proof_r2_key"),
  proofFileName: text("proof_file_name"),
  notes: text("notes").notNull().default(""),
  status: text("status", { enum: ["AWAITING_VERIFICATION", "PAID", "REJECTED", "DISPUTED"] }).notNull().default("AWAITING_VERIFICATION"),
  verifiedBy: text("verified_by").references(() => users.id),
  verifiedAt: text("verified_at"),
  rejectionReason: text("rejection_reason"),
  idempotencyKey: text("idempotency_key"),
  ...timestamps,
}, (table) => [
  uniqueIndex("simple_payment_tx_ref_unique").on(table.paymentReference),
  uniqueIndex("simple_payment_tx_idempotency_unique").on(table.idempotencyKey),
  index("simple_payment_tx_payer_idx").on(table.payerUserId, table.status),
  index("simple_payment_tx_recipient_idx").on(table.recipientUserId, table.status),
  index("simple_payment_tx_request_idx").on(table.paymentRequestId),
  index("simple_payment_tx_project_idx").on(table.projectId),
  index("simple_payment_tx_date_idx").on(table.paymentDate),
]);

export const systemSettings = sqliteTable("system_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedBy: text("updated_by"),
});

export const employeeTrackingSettings = sqliteTable("employee_tracking_settings", {
  id: text("id").primaryKey(),
  isEnabled: integer("is_enabled", { mode: "boolean" }).notNull().default(true),
  mobileEnabled: integer("mobile_enabled", { mode: "boolean" }).notNull().default(false),
  eligibleEmployeeIds: text("eligible_employee_ids").notNull().default("[]"),
  trackingStartEvent: text("tracking_start_event").notNull().default("ATTENDANCE_IN"),
  dailyCutoffTime: text("daily_cutoff_time").notNull().default("22:00"),
  reportingIntervalSeconds: integer("reporting_interval_seconds").notNull().default(300),
  trackingDistanceMeters: integer("tracking_distance_meters").notNull().default(50),
  movementThresholdMeters: integer("movement_threshold_meters").notNull().default(20),
  accuracyThresholdMeters: integer("accuracy_threshold_meters").notNull().default(100),
  retentionDays: integer("retention_days").notNull().default(90),
  stopOnAttendanceOut: integer("stop_on_attendance_out", { mode: "boolean" }).notNull().default(true),
  authorizedRoles: text("authorized_roles").notNull().default('["SUPER_ADMIN","ADMIN","PROJECT_MANAGER","SITE_SUPERVISOR"]'),
  updatedBy: text("updated_by").references(() => users.id),
  ...timestamps,
});

export const employeeOvertimeSessions = sqliteTable("employee_overtime_sessions", {
  id: text("id").primaryKey().notNull(),
  attendanceId: text("attendance_id").notNull().references(() => employeeAttendanceRecords.id, { onDelete: "restrict" }),
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "restrict" }),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
  authorizedUntil: text("authorized_until").notNull(),
  startEvidence: text("start_evidence"),
  endEvidence: text("end_evidence"),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  revision: text("revision").notNull(),
}, (table) => [
  index("employee_overtime_sessions_attendance").on(table.attendanceId, table.startedAt),
  index("employee_overtime_sessions_employee").on(table.employeeId, table.authorizedUntil).where(sql`${table.endedAt} IS NULL`),
  check("employee_overtime_start_evidence_json", sql`${table.startEvidence} IS NULL OR json_valid(${table.startEvidence})`),
  check("employee_overtime_end_evidence_json", sql`${table.endEvidence} IS NULL OR json_valid(${table.endEvidence})`),
  check("employee_overtime_start_window", sql`julianday(${table.startedAt}) IS NOT NULL AND julianday(${table.authorizedUntil}) IS NOT NULL AND julianday(${table.startedAt}) < julianday(${table.authorizedUntil})`),
  check("employee_overtime_end_window", sql`${table.endedAt} IS NULL OR (julianday(${table.endedAt}) IS NOT NULL AND julianday(${table.endedAt}) > julianday(${table.startedAt}))`),
]);

export const employeeTrackingSessions = sqliteTable("employee_tracking_sessions", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  overtimeSessionId: text("overtime_session_id").references(() => employeeOvertimeSessions.id, { onDelete: "restrict" }),
  attendanceId: text("attendance_id").references(() => employeeAttendanceRecords.id, { onDelete: "set null" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  sessionDate: text("session_date").notNull(),
  startedAt: text("started_at").notNull(),
  configuredCutoffAt: text("configured_cutoff_at").notNull(),
  actualEndTime: text("actual_end_time"),
  sessionStatus: text("session_status", { enum: ["ACTIVE", "COMPLETED", "EXPIRED", "FORCE_STOPPED"] }).notNull().default("ACTIVE"),
  stopReason: text("stop_reason"),
  mobileTracking: integer("mobile_tracking", { mode: "boolean" }).notNull().default(false),
  mobileAuthSessionId: text("mobile_auth_session_id"),
  lastInterruption: text("last_interruption"),
  lastInterruptionAt: text("last_interruption_at"),
  lastHeartbeatAt: text("last_heartbeat_at"),
  lastLocationSample: text("last_location_sample"),
  ingestRevision: integer("ingest_revision").notNull().default(0),
  stoppedBy: text("stopped_by").references(() => users.id, { onDelete: "set null" }),
  totalDistanceMeters: real("total_distance_meters").notNull().default(0),
  pointCount: integer("point_count").notNull().default(0),
  lastRecordedAt: text("last_recorded_at"),
  ...timestamps,
}, (table) => [
  uniqueIndex("emp_tracking_sessions_emp_date_idx").on(table.employeeId, table.sessionDate).where(sql`${table.overtimeSessionId} IS NULL`),
  uniqueIndex("emp_tracking_sessions_overtime_idx").on(table.overtimeSessionId).where(sql`${table.overtimeSessionId} IS NOT NULL`),
  index("emp_tracking_sessions_date_status_idx").on(table.sessionDate, table.sessionStatus),
  index("emp_tracking_sessions_att_idx").on(table.attendanceId),
  index("emp_tracking_sessions_proj_idx").on(table.projectId),
]);

export const employeeTrackingPoints = sqliteTable("employee_tracking_points", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => employeeTrackingSessions.id, { onDelete: "cascade" }),
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  latitude: real("latitude").notNull(),
  longitude: real("longitude").notNull(),
  accuracyMeters: real("accuracy_meters").notNull(),
  recordedAt: text("recorded_at").notNull(),
  receivedAt: text("received_at").notNull(),
  locationSource: text("location_source").notNull().default("GPS"),
  speedMps: real("speed_mps"),
  headingDegrees: real("heading_degrees"),
  distanceFromPrevMeters: real("distance_from_prev_meters").notNull().default(0),
  isGapStart: integer("is_gap_start", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("emp_tracking_pts_session_time_idx").on(table.sessionId, table.recordedAt),
  index("emp_tracking_pts_emp_time_idx").on(table.employeeId, table.recordedAt),
  index("emp_tracking_retention_idx").on(sql`julianday(${table.recordedAt})`),
]);

// ==========================================
// WORKPLACE LOCATIONS & ATTENDANCE SETTINGS
// ==========================================

export const workplaceLocations = sqliteTable("workplace_locations", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  address: text("address").notNull().default(""),
  latitude: real("latitude").notNull(),
  longitude: real("longitude").notNull(),
  radiusMeters: integer("radius_meters").notNull().default(200),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [
  index("workplace_locations_active_idx").on(table.isActive),
]);

export const attendanceSettings = sqliteTable("attendance_settings", {
  id: text("id").primaryKey(),
  attendanceMode: text("attendance_mode", { enum: ["MANUAL", "AUTOMATED"] }),
  punctualityRules: text("punctuality_rules"),
  overtimeRules: text("overtime_rules"),
  geofenceRules: text("geofence_rules"),
  selfieAttendanceEnabled: integer("selfie_attendance_enabled", { mode: "boolean" }).notNull().default(false),
  verificationMode: text("verification_mode", { enum: ["GPS", "IP", "GPS_AND_IP", "GPS_OR_IP", "ANYWHERE"] }).notNull().default("GPS"),
  allowedIps: text("allowed_ips").notNull().default("[]"),
  defaultRadiusMeters: integer("default_radius_meters").notNull().default(200),
  maxAccuracyMeters: integer("max_accuracy_meters").notNull().default(100),
  trackingIntervalSeconds: integer("tracking_interval_seconds").notNull().default(300),
  trackingEnabled: integer("tracking_enabled", { mode: "boolean" }).notNull().default(true),
  updatedBy: text("updated_by").references(() => users.id),
  ...timestamps,
});

// ==========================================
// SHIFT MANAGEMENT
// ==========================================

export const shifts = sqliteTable("shifts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull(),
  rotationSchedule: text("rotation_schedule"),
  startTime: text("start_time").notNull(), // "HH:MM" e.g. "09:00"
  endTime: text("end_time").notNull(),     // "HH:MM" e.g. "18:00"
  workingDays: text("working_days").notNull().default('["MON","TUE","WED","THU","FRI","SAT"]'),
  breakDurationMinutes: integer("break_duration_minutes").notNull().default(60),
  minHoursFullDay: real("min_hours_full_day").notNull().default(8.0),
  minHoursHalfDay: real("min_hours_half_day").notNull().default(4.0),
  graceLateMinutes: integer("grace_late_minutes").notNull().default(15),
  earlyCheckoutMinutes: integer("early_checkout_minutes").notNull().default(15),
  isOvernight: integer("is_overnight", { mode: "boolean" }).notNull().default(false),
  overtimeEnabled: integer("overtime_enabled", { mode: "boolean" }).notNull().default(false),
  minOvertimeMinutes: integer("min_overtime_minutes").notNull().default(30),
  departmentId: text("department_id").references(() => departments.id),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [
  uniqueIndex("shifts_code_unique").on(table.code),
  index("shifts_is_active_idx").on(table.isActive),
  index("shifts_department_id_idx").on(table.departmentId),
]);

// ==========================================
// LEAVE SETTINGS & MANAGEMENT
// ==========================================

export const employeeLatePolicies = sqliteTable("employee_late_policies", {
  id: text("id").primaryKey().notNull(),
  name: text("name").notNull(),
  allowedOccurrences: integer("allowed_occurrences").notNull(),
  conditions: text("conditions").notNull(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  effectiveOn: text("effective_on").notNull().default("0001-01-01"),
}, (table) => [
  uniqueIndex("employee_late_policies_name").on(sql`${table.name} COLLATE NOCASE`).where(sql`${table.isActive} = 1`),
  check("employee_late_policies_occurrences", sql`${table.allowedOccurrences} BETWEEN 0 AND 31`),
  check("employee_late_policies_conditions", sql`json_valid(${table.conditions}) AND json_type(${table.conditions}) = 'array'`),
]);

export const employeeLatePolicyAssignments = sqliteTable("employee_late_policy_assignments", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  effectiveOn: text("effective_on").notNull().default("0001-01-01"),
  policyId: text("policy_id").references(() => employeeLatePolicies.id),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.effectiveOn] }),
  index("employee_late_policy_assignments_policy").on(table.policyId),
]);

export const employeeEarlyDeparturePolicies = sqliteTable("employee_early_departure_policies", {
  id: text("id").primaryKey().notNull(),
  name: text("name").notNull(),
  allowedOccurrences: integer("allowed_occurrences").notNull(),
  conditions: text("conditions").notNull(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  effectiveOn: text("effective_on").notNull().default("0001-01-01"),
}, (table) => [
  uniqueIndex("employee_early_departure_policies_name").on(sql`${table.name} COLLATE NOCASE`).where(sql`${table.isActive} = 1`),
  check("employee_early_departure_policies_occurrences", sql`${table.allowedOccurrences} BETWEEN 0 AND 31`),
  check("employee_early_departure_policies_conditions", sql`json_valid(${table.conditions}) AND json_type(${table.conditions}) = 'array'`),
]);

export const employeeEarlyDeparturePolicyAssignments = sqliteTable("employee_early_departure_policy_assignments", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  effectiveOn: text("effective_on").notNull().default("0001-01-01"),
  policyId: text("policy_id").references(() => employeeEarlyDeparturePolicies.id),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.effectiveOn] }),
  index("employee_early_departure_policy_assignments_policy").on(table.policyId),
]);

export const employeeOvertimePolicies = sqliteTable("employee_overtime_policies", {
  id: text("id").primaryKey().notNull(),
  name: text("name").notNull(),
  conditions: text("conditions").notNull(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  effectiveOn: text("effective_on").notNull().default("0001-01-01"),
}, (table) => [
  uniqueIndex("employee_overtime_policies_name").on(sql`${table.name} COLLATE NOCASE`).where(sql`${table.isActive} = 1`),
  check("employee_overtime_policies_conditions", sql`json_valid(${table.conditions}) AND json_type(${table.conditions}) = 'object'`),
]);

export const employeeOvertimePolicyAssignments = sqliteTable("employee_overtime_policy_assignments", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  effectiveOn: text("effective_on").notNull().default("0001-01-01"),
  policyId: text("policy_id").references(() => employeeOvertimePolicies.id),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.effectiveOn] }),
  index("employee_overtime_policy_assignments_policy").on(table.policyId),
]);

export const employeeWorkingHoursPolicies = sqliteTable("employee_working_hours_policies", {
  id: text("id").primaryKey().notNull(),
  name: text("name").notNull(),
  conditions: text("conditions").notNull(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  effectiveOn: text("effective_on").notNull().default("0001-01-01"),
}, (table) => [
  uniqueIndex("employee_working_hours_policies_name").on(sql`${table.name} COLLATE NOCASE`).where(sql`${table.isActive} = 1`),
  check("employee_working_hours_policies_conditions", sql`json_valid(${table.conditions}) AND json_type(${table.conditions}) = 'object'`),
]);

export const employeeWorkingHoursPolicyAssignments = sqliteTable("employee_working_hours_policy_assignments", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  effectiveOn: text("effective_on").notNull().default("0001-01-01"),
  policyId: text("policy_id").references(() => employeeWorkingHoursPolicies.id),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.effectiveOn] }),
  index("employee_working_hours_policy_assignments_policy").on(table.policyId),
]);

export const employeeLeavePolicyGroups = sqliteTable("employee_leave_policy_groups", {
  id: text("id").primaryKey().notNull(),
  name: text("name").notNull(),
}, (table) => [uniqueIndex("employee_leave_policy_groups_name").on(sql`${table.name} COLLATE NOCASE`)]);

export const leaveTypes = sqliteTable("leave_types", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  code: text("code").notNull(),
  description: text("description").notNull().default(""),
  annualAllowance: real("annual_allowance").notNull().default(12),
  isPaid: integer("is_paid", { mode: "boolean" }).notNull().default(true),
  allowsHalfDay: integer("allows_half_day", { mode: "boolean" }).notNull().default(true),
  allowCarryForward: integer("allow_carry_forward", { mode: "boolean" }).notNull().default(false),
  maxCarryForwardDays: real("max_carry_forward_days").notNull().default(0),
  policyConfig: text("policy_config"),
  policyGroupId: text("policy_group_id").references(() => employeeLeavePolicyGroups.id),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [
  uniqueIndex("leave_types_code_unique").on(table.code),
  index("leave_types_active_idx").on(table.isActive),
]);

export const employeeLeavePolicyVersions = sqliteTable("employee_leave_policy_versions", {
  groupId: text("group_id").notNull().references(() => employeeLeavePolicyGroups.id),
  effectiveOn: text("effective_on").notNull(),
  frequency: text("frequency", { enum: ["MONTHLY", "YEARLY"] }).notNull(),
  carryForward: integer("carry_forward", { mode: "boolean" }).notNull(),
  carryExistingBalance: integer("carry_existing_balance", { mode: "boolean" }).notNull().default(false),
  leaveEntries: text("leave_entries").notNull(),
}, (table) => [
  primaryKey({ columns: [table.groupId, table.effectiveOn] }),
  check("employee_leave_policy_frequency", sql`${table.frequency} IN ('MONTHLY', 'YEARLY')`),
  check("employee_leave_policy_entries", sql`json_valid(${table.leaveEntries}) AND json_type(${table.leaveEntries}) = 'array'`),
]);

export const employeeLeavePolicyAssignments = sqliteTable("employee_leave_policy_assignments", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  effectiveOn: text("effective_on").notNull(),
  groupId: text("group_id").references(() => employeeLeavePolicyGroups.id),
}, (table) => [primaryKey({ columns: [table.employeeId, table.effectiveOn] })]);

export const employeeLeaveBalanceTransitions = sqliteTable("employee_leave_balance_transitions", {
  employeeId: text("employee_id").notNull().references(() => employees.id),
  effectiveOn: text("effective_on").notNull(),
  sourceGroupId: text("source_group_id").references(() => employeeLeavePolicyGroups.id),
  targetGroupId: text("target_group_id").notNull().references(() => employeeLeavePolicyGroups.id),
  carryExistingBalance: integer("carry_existing_balance", { mode: "boolean" }).notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.effectiveOn] }),
  foreignKey({ columns: [table.employeeId, table.effectiveOn],
    foreignColumns: [employeeLeavePolicyAssignments.employeeId, employeeLeavePolicyAssignments.effectiveOn] }),
  check("employee_leave_transition_carry", sql`${table.carryExistingBalance} IN (0, 1)`),
]);

export const employeeLeaveBalanceTransitionItems = sqliteTable("employee_leave_balance_transition_items", {
  employeeId: text("employee_id").notNull(),
  effectiveOn: text("effective_on").notNull(),
  sourceTypeId: text("source_type_id").notNull().references(() => leaveTypes.id),
  targetTypeId: text("target_type_id").references(() => leaveTypes.id),
  targetPeriod: text("target_period"),
  transferredDays: real("transferred_days").notNull().default(0),
  protectedDays: real("protected_days").notNull().default(0),
  expiredDays: real("expired_days").notNull().default(0),
  reservedDays: real("reserved_days").notNull().default(0),
  sourcePeriod: text("source_period").notNull(),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.effectiveOn, table.sourceTypeId] }),
  foreignKey({ columns: [table.employeeId, table.effectiveOn],
    foreignColumns: [employeeLeaveBalanceTransitions.employeeId, employeeLeaveBalanceTransitions.effectiveOn] }),
  index("employee_leave_transition_items_target").on(table.employeeId, table.targetTypeId, table.targetPeriod),
  check("employee_leave_transition_amounts", sql`${table.transferredDays} >= 0 AND ${table.expiredDays} >= 0
    AND ${table.reservedDays} >= 0 AND ${table.protectedDays} BETWEEN 0 AND ${table.transferredDays}`),
  check("employee_leave_transition_target", sql`(${table.transferredDays} = 0 AND ${table.targetTypeId} IS NULL AND ${table.targetPeriod} IS NULL)
    OR (${table.transferredDays} > 0 AND ${table.targetTypeId} IS NOT NULL AND ${table.targetPeriod} IS NOT NULL)`),
]);

export const employeeLeavePolicyTransitionSchedule = sqliteTable("employee_leave_policy_transition_schedule", {
  id: text("id").primaryKey().notNull(),
  employeeId: text("employee_id").notNull().references(() => employees.id),
  effectiveOn: text("effective_on").notNull(),
  targetGroupId: text("target_group_id").notNull().references(() => employeeLeavePolicyGroups.id),
  finalizedAt: text("finalized_at"),
  cancelledAt: text("cancelled_at"),
}, (table) => [
  uniqueIndex("employee_leave_one_pending_transition").on(table.employeeId).where(sql`${table.finalizedAt} IS NULL AND ${table.cancelledAt} IS NULL`),
  index("employee_leave_pending_transition_date").on(table.effectiveOn, table.employeeId).where(sql`${table.finalizedAt} IS NULL AND ${table.cancelledAt} IS NULL`),
]);

export const employeeLeaveTransitionReservations = sqliteTable("employee_leave_transition_reservations", {
  requestId: text("request_id").primaryKey().notNull().references(() => leaveRequests.id),
  employeeId: text("employee_id").notNull(),
  effectiveOn: text("effective_on").notNull(),
  sourceTypeId: text("source_type_id").notNull(),
  targetTypeId: text("target_type_id").references(() => leaveTypes.id),
  reservedDays: real("reserved_days").notNull(),
  protectedDays: real("protected_days").notNull(),
  releasedOn: text("released_on"),
  releasedPeriod: text("released_period"),
  transferredDays: real("transferred_days").notNull().default(0),
  expiredDays: real("expired_days").notNull().default(0),
}, (table) => [
  foreignKey({ columns: [table.employeeId, table.effectiveOn, table.sourceTypeId],
    foreignColumns: [employeeLeaveBalanceTransitionItems.employeeId, employeeLeaveBalanceTransitionItems.effectiveOn, employeeLeaveBalanceTransitionItems.sourceTypeId] }),
  index("employee_leave_reservations_target").on(table.employeeId, table.targetTypeId, table.releasedPeriod),
  check("employee_leave_reservation_amounts", sql`${table.reservedDays} > 0
    AND ${table.protectedDays} BETWEEN 0 AND ${table.reservedDays}
    AND ${table.transferredDays} BETWEEN 0 AND ${table.reservedDays}
    AND ${table.expiredDays} BETWEEN 0 AND ${table.reservedDays}`),
  check("employee_leave_reservation_release", sql`
    (${table.releasedOn} IS NULL AND ${table.releasedPeriod} IS NULL AND ${table.transferredDays} = 0 AND ${table.expiredDays} = 0)
    OR (${table.releasedOn} IS NOT NULL AND abs(${table.transferredDays} + ${table.expiredDays} - ${table.reservedDays}) < 0.000000001
      AND ${table.transferredDays} >= ${table.protectedDays}
      AND ((${table.transferredDays} = 0 AND ${table.releasedPeriod} IS NULL)
        OR (${table.transferredDays} > 0 AND ${table.targetTypeId} IS NOT NULL AND ${table.releasedPeriod} IS NOT NULL)))`),
]);

export const employeeLeavePeriodUsage = sqliteTable("employee_leave_period_usage", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  leaveTypeId: text("leave_type_id").notNull().references(() => leaveTypes.id),
  periodStart: text("period_start").notNull(),
  usedDays: real("used_days").notNull(),
}, (table) => [
  primaryKey({ columns: [table.employeeId, table.leaveTypeId, table.periodStart] }),
  check("employee_leave_period_used_days", sql`${table.usedDays} >= 0`),
]);

export const holidayCalendar = sqliteTable("holiday_calendar", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  holidayDate: text("holiday_date").notNull(), // "YYYY-MM-DD"
  year: integer("year").notNull(),
  isOptional: integer("is_optional", { mode: "boolean" }).notNull().default(false),
  groupEffectiveOn: text("group_effective_on"),
  ...timestamps,
}, (table) => [
  uniqueIndex("holiday_calendar_date_unique").on(table.holidayDate),
  index("holiday_calendar_year_idx").on(table.year),
]);

export const employeeHolidayGroups = sqliteTable("employee_holiday_groups", {
  id: text("id").primaryKey().notNull(),
  name: text("name").notNull(),
  holidayIds: text("holiday_ids").notNull(),
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  effectiveOn: text("effective_on").notNull(),
}, (table) => [
  uniqueIndex("employee_holiday_groups_name").on(sql`${table.name} COLLATE NOCASE`).where(sql`${table.isActive} = 1`),
  uniqueIndex("employee_holiday_groups_default").on(table.isDefault).where(sql`${table.isActive} = 1 AND ${table.isDefault} = 1`),
  check("employee_holiday_groups_holiday_ids", sql`json_valid(${table.holidayIds}) AND json_type(${table.holidayIds}) = 'array'`),
]);

export const employeeHolidayGroupVersions = sqliteTable("employee_holiday_group_versions", {
  groupId: text("group_id").notNull().references(() => employeeHolidayGroups.id),
  effectiveOn: text("effective_on").notNull(),
  holidayIds: text("holiday_ids").notNull(),
  isDefault: integer("is_default", { mode: "boolean" }).notNull(),
  isActive: integer("is_active", { mode: "boolean" }).notNull(),
}, (table) => [primaryKey({ columns: [table.groupId, table.effectiveOn] })]);

export const employeeHolidayGroupAssignments = sqliteTable("employee_holiday_group_assignments", {
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  effectiveOn: text("effective_on").notNull(),
  groupId: text("group_id").references(() => employeeHolidayGroups.id),
}, (table) => [primaryKey({ columns: [table.employeeId, table.effectiveOn] })]);

export const leaveRequests = sqliteTable("leave_requests", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  leaveTypeId: text("leave_type_id").notNull().references(() => leaveTypes.id),
  startDate: text("start_date").notNull(), // "YYYY-MM-DD"
  endDate: text("end_date").notNull(),     // "YYYY-MM-DD"
  isHalfDay: integer("is_half_day", { mode: "boolean" }).notNull().default(false),
  halfDaySession: text("half_day_session", { enum: ["FIRST_HALF", "SECOND_HALF"] }),
  totalDays: real("total_days").notNull().default(1.0),
  reason: text("reason").notNull().default(""),
  status: text("status", { enum: ["PENDING", "APPROVED", "REJECTED", "CANCELLED"] }).notNull().default("PENDING"),
  reviewedBy: text("reviewed_by").references(() => users.id),
  reviewRemarks: text("review_remarks").notNull().default(""),
  reviewedAt: text("reviewed_at"),
  policySnapshot: text("policy_snapshot"),
  reviewToken: text("review_token"),
  ...timestamps,
}, (table) => [
  index("leave_requests_emp_status_idx").on(table.employeeId, table.status),
  index("leave_requests_dates_idx").on(table.startDate, table.endDate),
]);

export const employeeLeaveBalances = sqliteTable("employee_leave_balances", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  leaveTypeId: text("leave_type_id").notNull().references(() => leaveTypes.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  allocatedDays: real("allocated_days").notNull().default(0),
  usedDays: real("used_days").notNull().default(0),
  ...timestamps,
}, (table) => [
  uniqueIndex("emp_leave_balances_unique").on(table.employeeId, table.leaveTypeId, table.year),
  index("emp_leave_balances_year_idx").on(table.year),
]);

// ==========================================
// BOQ CALCULATOR
// ==========================================

export const boqTemplates = sqliteTable("boq_templates", {
  id: text("id").primaryKey(), name: text("name").notNull(), projectType: text("project_type").notNull(),
  description: text("description").notNull().default(""), isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true), ...timestamps,
}, (table) => [index("boq_templates_project_type_idx").on(table.projectType, table.isActive)]);

export const boqTemplateItems = sqliteTable("boq_template_items", {
  id: text("id").primaryKey(), templateId: text("template_id").notNull().references(() => boqTemplates.id, { onDelete: "cascade" }),
  categoryCode: text("category_code").notNull(), categoryName: text("category_name").notNull(), itemCode: text("item_code").notNull(),
  name: text("name").notNull(), description: text("description").notNull().default(""), unit: text("unit").notNull(),
  formulaType: text("formula_type").notNull(), formulaExpression: text("formula_expression"), measurementFieldsJson: text("measurement_fields_json").notNull().default("[]"),
  allowsDeductions: integer("allows_deductions", { mode: "boolean" }).notNull().default(false), displayOrder: integer("display_order").notNull().default(0), ...timestamps,
}, (table) => [index("boq_template_items_template_idx").on(table.templateId, table.displayOrder)]);

export const boqCustomLibraryItems = sqliteTable("boq_custom_library_items", {
  id: text("id").primaryKey(), categoryCode: text("category_code").notNull(), categoryName: text("category_name").notNull(), itemCode: text("item_code").notNull(),
  name: text("name").notNull(), description: text("description").notNull().default(""), unit: text("unit").notNull(), formulaType: text("formula_type").notNull(),
  formulaExpression: text("formula_expression"), measurementFieldsJson: text("measurement_fields_json").notNull().default("[]"), variableUnitsJson: text("variable_units_json").notNull().default("{}"),
  createdBy: text("created_by").notNull().references(() => users.id), ...timestamps,
}, (table) => [index("boq_custom_library_category_idx").on(table.categoryName, table.createdAt)]);

export const boqEstimates = sqliteTable("boq_estimates", {
  id: text("id").primaryKey(), referenceNumber: text("reference_number").notNull(), clientId: text("client_id").notNull().references(() => clients.id),
  projectType: text("project_type").notNull(), status: text("status", { enum: ["DRAFT", "FINALIZED"] }).notNull().default("DRAFT"), estimateDate: text("estimate_date").notNull(),
  subtotalPaise: integer("subtotal_paise").notNull().default(0), gstPercent: real("gst_percent"), contingencyPercent: real("contingency_percent"),
  overheadPercent: real("overhead_percent"), contractorProfitPercent: real("contractor_profit_percent"), discountPercent: real("discount_percent"), grandTotalPaise: integer("grand_total_paise").notNull().default(0),
  createdBy: text("created_by").notNull().references(() => users.id), finalizedAt: text("finalized_at"), ...timestamps,
}, (table) => [uniqueIndex("boq_estimates_reference_unique").on(table.referenceNumber), index("boq_estimates_client_idx").on(table.clientId, table.updatedAt)]);

export const boqEstimateVersions = sqliteTable("boq_estimate_versions", {
  id: text("id").primaryKey(), estimateId: text("estimate_id").notNull().references(() => boqEstimates.id), versionNumber: integer("version_number").notNull(),
  referenceNumber: text("reference_number").notNull(), snapshotJson: text("snapshot_json").notNull(), finalizedAt: text("finalized_at").notNull(),
  archivedBy: text("archived_by").notNull().references(() => users.id), archivedAt: text("archived_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("boq_estimate_versions_number_unique").on(table.estimateId, table.versionNumber), index("boq_estimate_versions_reference_idx").on(table.referenceNumber)]);

export const boqSections = sqliteTable("boq_sections", {
  id: text("id").primaryKey(), estimateId: text("estimate_id").notNull().references(() => boqEstimates.id, { onDelete: "cascade" }),
  code: text("code").notNull(), name: text("name").notNull(), displayOrder: integer("display_order").notNull().default(0), subtotalPaise: integer("subtotal_paise").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("boq_sections_estimate_idx").on(table.estimateId, table.displayOrder)]);

export const boqItems = sqliteTable("boq_items", {
  id: text("id").primaryKey(), sectionId: text("section_id").notNull().references(() => boqSections.id, { onDelete: "cascade" }), itemCode: text("item_code").notNull(),
  name: text("name").notNull(), description: text("description").notNull().default(""), unit: text("unit").notNull(), formulaType: text("formula_type").notNull(),
  formulaExpression: text("formula_expression"), measurementFieldsJson: text("measurement_fields_json").notNull().default("[]"), variableUnitsJson: text("variable_units_json").notNull().default("{}"), quantity: real("quantity").notNull().default(0),
  ratePaise: integer("rate_paise"), materialRatePaise: integer("material_rate_paise"), labourRatePaise: integer("labour_rate_paise"), amountPaise: integer("amount_paise"), displayOrder: integer("display_order").notNull().default(0),
  isCustom: integer("is_custom", { mode: "boolean" }).notNull().default(false), createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("boq_items_section_idx").on(table.sectionId, table.displayOrder)]);

export const boqMeasurements = sqliteTable("boq_measurements", {
  id: text("id").primaryKey(), itemId: text("item_id").notNull().references(() => boqItems.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["ADDITION", "DEDUCTION"] }).notNull().default("ADDITION"), label: text("label").notNull().default(""),
  lengthUnit: text("length_unit").notNull().default("m"), valuesJson: text("values_json").notNull(), calculatedQuantity: real("calculated_quantity").notNull().default(0),
  displayOrder: integer("display_order").notNull().default(0), createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("boq_measurements_item_idx").on(table.itemId, table.displayOrder)]);

export const plan = sqliteTable("Plan", {
  planToken: text("plan_token").notNull(),
});




