-- ==============================================================================
-- TAVATTAM ERP DEV DATABASE TARGETED CLEANUP SCRIPT
-- TARGET: Cloudflare D1 tavattam-erp-dev (0e63618d-aa3c-4b17-9f40-9214f2c5b38d)
-- SAFETY: Foreign-key verified. SUPER_ADMIN, Master Config & Retained Logs Preserved.
-- ==============================================================================

-- 1. Break circular / cross foreign key dependencies
UPDATE expenses SET reimbursement_claim_id = NULL;
UPDATE reimbursement_claims SET expense_id = NULL, labour_payment_id = NULL;

-- 2. Delete project documents and versions
DELETE FROM document_versions WHERE document_id IN (SELECT id FROM project_documents);
DELETE FROM project_documents WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

-- 3. Delete stage completion submissions
DELETE FROM stage_completion_submissions WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

-- 4. Delete labour attendance, history, advances, payments, assignments, and labours
DELETE FROM labour_attendance_history;
DELETE FROM project_labour_attendance;
DELETE FROM labour_advances;
DELETE FROM labour_payments;
DELETE FROM labour_project_assignments;
DELETE FROM labours;

-- 5. Delete expenses, reimbursements, and financial accounts
DELETE FROM expenses;
DELETE FROM reimbursement_claims;
DELETE FROM financial_accounts WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

-- 6. Delete stage assignments, sub-stages, stages, project employee assignments, clients, departments, logs, and projects
DELETE FROM employee_stage_assignments WHERE employee_id IN (
  '7db39a20-8e63-4c77-8585-9e044e11c143',
  '87e89a59-b3dc-4a97-b121-05ab9447a4b0',
  'a5a3fd5c-2be7-49e7-9052-42a4fc08dc6c',
  '34412d27-ab70-467d-93b8-8ab7c9a10ae1'
);

DELETE FROM project_sub_stages WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

DELETE FROM project_stages WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

DELETE FROM project_employee_assignments WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

DELETE FROM project_clients WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

DELETE FROM project_departments WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

DELETE FROM activity_logs WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

DELETE FROM notifications WHERE project_id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

DELETE FROM projects WHERE id IN (
  '0cfef1fe-d8c3-41d6-9a6b-f963c2e98180',
  'ee0629c8-9f27-45e1-a3f3-e9ba1e6d20e1',
  '48195a3f-452c-49ce-afb2-1eeccd2452bf',
  'e352f70c-85c7-472a-92eb-c14330e2c2b4'
);

-- 7. Delete vendors
DELETE FROM activity_logs WHERE target_type = 'VENDOR';
DELETE FROM vendors;

-- 8. Delete test employees and clients
DELETE FROM employees WHERE id IN (
  '7db39a20-8e63-4c77-8585-9e044e11c143',
  '87e89a59-b3dc-4a97-b121-05ab9447a4b0',
  'a5a3fd5c-2be7-49e7-9052-42a4fc08dc6c',
  '34412d27-ab70-467d-93b8-8ab7c9a10ae1'
);

DELETE FROM clients WHERE id IN (
  '1c2ad79a-0865-4830-a474-fa3801d86b33',
  '059b6343-9f89-41f8-8e98-369321a607ae',
  '91cf3ccd-08d8-4985-a5c1-bdaf621f0639',
  '88d799a3-2b6a-40e6-b3b3-405952679e58'
);

-- 9. Delete test user operational logs
DELETE FROM notifications WHERE user_id IN (
  'b57c3d0a-9fd9-4d8f-b7b0-ece500cbd2ea',
  'bddd46a8-6a73-44df-a144-baf3edfe34df',
  'd9195d19-401e-4acc-a9b5-85cfffec9e88',
  'bc154142-73cf-4a76-9ebc-9c991783f831',
  'e00f4392-919b-4385-b6dc-d059cc16a68f',
  '3b5b65b3-a82d-4cab-a074-dbb4312673b7',
  '473d1db0-4511-4565-9f07-0afaee86e336',
  '828907f2-5d53-452b-bfc1-f5855327e0ca'
);

DELETE FROM idempotency_records WHERE actor_id IN (
  'b57c3d0a-9fd9-4d8f-b7b0-ece500cbd2ea',
  'bddd46a8-6a73-44df-a144-baf3edfe34df',
  'd9195d19-401e-4acc-a9b5-85cfffec9e88',
  'bc154142-73cf-4a76-9ebc-9c991783f831',
  'e00f4392-919b-4385-b6dc-d059cc16a68f',
  '3b5b65b3-a82d-4cab-a074-dbb4312673b7',
  '473d1db0-4511-4565-9f07-0afaee86e336',
  '828907f2-5d53-452b-bfc1-f5855327e0ca'
);

DELETE FROM login_attempts WHERE email != 'go2clientswork@gmail.com';

DELETE FROM security_audit_logs WHERE actor_id IN (
  'b57c3d0a-9fd9-4d8f-b7b0-ece500cbd2ea',
  'bddd46a8-6a73-44df-a144-baf3edfe34df',
  'd9195d19-401e-4acc-a9b5-85cfffec9e88',
  'bc154142-73cf-4a76-9ebc-9c991783f831',
  'e00f4392-919b-4385-b6dc-d059cc16a68f',
  '3b5b65b3-a82d-4cab-a074-dbb4312673b7',
  '473d1db0-4511-4565-9f07-0afaee86e336',
  '828907f2-5d53-452b-bfc1-f5855327e0ca'
);

-- 10. Explicitly delete verified test users (Preserving SUPER_ADMIN 2166f8ff-76c3-45f3-a051-c3407c834fc9)
DELETE FROM users WHERE id IN (
  'b57c3d0a-9fd9-4d8f-b7b0-ece500cbd2ea',
  'bddd46a8-6a73-44df-a144-baf3edfe34df',
  'd9195d19-401e-4acc-a9b5-85cfffec9e88',
  'bc154142-73cf-4a76-9ebc-9c991783f831',
  'e00f4392-919b-4385-b6dc-d059cc16a68f',
  '3b5b65b3-a82d-4cab-a074-dbb4312673b7',
  '473d1db0-4511-4565-9f07-0afaee86e336',
  '828907f2-5d53-452b-bfc1-f5855327e0ca'
);

-- 11. Delete test departments (Preserving dept_arch, dept_civil)
DELETE FROM departments WHERE id IN (
  'dept_4357d69f0cb012b3',
  'dept_b9a6c9a0322569ca',
  'a0f65390-5bfe-40d1-b154-c24b6b7e1dcd'
);

