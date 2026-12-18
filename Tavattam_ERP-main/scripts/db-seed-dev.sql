-- ==============================================================================
-- TAVATTAM ERP DEV DATABASE FRESH SEED DATASET
-- TARGET: Cloudflare D1 tavattam-erp-dev (0e63618d-aa3c-4b17-9f40-9214f2c5b38d)
-- DEFAULT PASSWORD FOR TEST PERSONAS: DevPass123!
-- HASH FORMAT: PBKDF2-SHA256 (apps/api/src/lib/crypto.ts compatible)
-- ==============================================================================

-- 1. Departments
INSERT INTO departments (id, name, code, description, is_active)
VALUES ('dept_accounts', 'Accounts & Finance', 'ACCOUNTS', 'Finance and accounting management', 1);

-- 2. Users (Password: DevPass123!)
INSERT INTO users (id, email, password_hash, role, display_name, must_change_password, is_active, department_id) VALUES
('usr_test_civil_001', 'ramesh.civil@example.com', 'pbkdf2-sha256-v1$100000$CpRFxM2Pu5byjv0BywvA2g==$LKM+1e62b9xDIb49ebzvqDAVvbKo+oaxJihG4LVX2X4=', 'CIVIL_ENGINEER', 'Ramesh Kannan', 0, 1, 'dept_civil'),
('usr_test_site_002', 'senthil.site@example.com', 'pbkdf2-sha256-v1$100000$CpRFxM2Pu5byjv0BywvA2g==$LKM+1e62b9xDIb49ebzvqDAVvbKo+oaxJihG4LVX2X4=', 'SITE_SUPERVISOR', 'Senthil Kumar', 0, 1, 'dept_civil'),
('usr_test_accounts_003', 'priya.accounts@example.com', 'pbkdf2-sha256-v1$100000$CpRFxM2Pu5byjv0BywvA2g==$LKM+1e62b9xDIb49ebzvqDAVvbKo+oaxJihG4LVX2X4=', 'ACCOUNTS', 'Priya Murugan', 0, 1, 'dept_accounts'),
('usr_test_client_001', 'arumugam.client@example.com', 'pbkdf2-sha256-v1$100000$CpRFxM2Pu5byjv0BywvA2g==$LKM+1e62b9xDIb49ebzvqDAVvbKo+oaxJihG4LVX2X4=', 'CLIENT', 'Arumugam Builders', 0, 1, NULL);

-- 3. Employees
INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, salary_paise, joining_date, employment_status, department_id) VALUES
('emp_test_civil_001', 'EMP-2026-001', 'usr_test_civil_001', 'Ramesh Kannan', 'ramesh.civil@example.com', '9840112233', 'Senior Civil Engineer', 6000000, '2026-01-15', 'ACTIVE', 'dept_civil'),
('emp_test_site_002', 'EMP-2026-002', 'usr_test_site_002', 'Senthil Kumar', 'senthil.site@example.com', '9840223344', 'Site Supervisor', 4000000, '2026-02-01', 'ACTIVE', 'dept_civil'),
('emp_test_accounts_003', 'EMP-2026-003', 'usr_test_accounts_003', 'Priya Murugan', 'priya.accounts@example.com', '9840334455', 'Accounts Officer', 4500000, '2026-03-01', 'ACTIVE', 'dept_accounts');

-- 4. Clients
INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES
('cl_test_001', 'CL-2026-001', 'usr_test_client_001', 'Arumugam Builders', 'arumugam.client@example.com', '9840998877');

-- 5. Vendors
INSERT INTO vendors (id, name, vendor_type, vendor_type_id, description, is_active, created_by) VALUES
('vn_test_steel_001', 'Royal Steel Suppliers', 'BUILDING_MATERIALS', 'vt_bld_mat', 'TMT steel bars and structural steel', 1, '2166f8ff-76c3-45f3-a051-c3407c834fc9'),
('vn_test_elec_002', 'Kaveri Electricals & Hardware', 'ELECTRICAL', 'vt_electrical', 'Wiring and electrical fittings', 1, '2166f8ff-76c3-45f3-a051-c3407c834fc9');

-- 6. Projects (With vendor_id from migration 0013)
INSERT INTO projects (id, project_code, name, description, project_type, project_type_id, address, site_information, client_requirements, client_budget_paise, estimated_cost_paise, agreed_value_paise, status, expected_start_date, expected_completion_date, created_by, vendor_id) VALUES
('prj_test_001', 'PRJ-2026-001', 'Green Valley Villa', 'G+2 Residential Villa Construction', 'Residential', 'pt_residential', 'Plot 42, Green Valley Enclave, Coimbatore', 'Soil tested, Water connection available', 'Standard high grade finish', 800000000, 720000000, 750000000, 'IN_PROGRESS', '2026-11-01', '2027-05-31', '2166f8ff-76c3-45f3-a051-c3407c834fc9', 'vn_test_steel_001');

-- 7. Project Client and Department Associations
INSERT INTO project_clients (project_id, client_id, is_primary) VALUES ('prj_test_001', 'cl_test_001', 1);
INSERT INTO project_departments (project_id, department_id) VALUES ('prj_test_001', 'dept_civil'), ('prj_test_001', 'dept_accounts');

-- 8. Project Employee Assignments
INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_at, assigned_by) VALUES
('pea_test_001', 'prj_test_001', 'emp_test_civil_001', 'CIVIL_ENGINEER', '2026-11-01 09:00:00', '2166f8ff-76c3-45f3-a051-c3407c834fc9'),
('pea_test_002', 'prj_test_001', 'emp_test_site_002', 'SITE_SUPERVISOR', '2026-11-01 09:00:00', '2166f8ff-76c3-45f3-a051-c3407c834fc9');

-- 9. Project Stages & Sub-stages (Using existing stage template: painting)
INSERT INTO project_stages (id, project_id, stage_template_id, name_snapshot, description_snapshot, sequence, status) VALUES
('pstg_test_001', 'prj_test_001', '82f67bf1-063a-4d11-bf5c-e498501366ca', 'Painting Stage', 'Wall preparation and painting', 1, 'IN_PROGRESS');

INSERT INTO project_sub_stages (id, project_id, project_stage_id, sub_stage_template_id, name_snapshot, description_snapshot, sequence, status, department_id) VALUES
('psstg_test_001', 'prj_test_001', 'pstg_test_001', '0b4e94e5-4476-478d-99b6-8d6f56693f4b', 'Wall Preparation', 'Surface plastering and smoothing', 1, 'IN_PROGRESS', 'dept_civil');

-- 10. Labours & Labour Project Assignments
INSERT INTO labours (id, name, age, phone_number, labour_type, status, daily_wage_paise, overtime_percentage, created_by) VALUES
('lbr_test_001', 'Muthu M', 34, '9840778811', 'MASON', 'ACTIVE', 90000, 150, '2166f8ff-76c3-45f3-a051-c3407c834fc9'),
('lbr_test_002', 'Ravi K', 28, '9840778822', 'HELPER', 'ACTIVE', 60000, 150, '2166f8ff-76c3-45f3-a051-c3407c834fc9');

INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, assigned_at, is_active) VALUES
('lpa_test_001', 'lbr_test_001', 'prj_test_001', '2166f8ff-76c3-45f3-a051-c3407c834fc9', '2026-11-01 08:00:00', 1),
('lpa_test_002', 'lbr_test_002', 'prj_test_001', '2166f8ff-76c3-45f3-a051-c3407c834fc9', '2026-11-01 08:00:00', 1);

-- 11. Labour Attendance
INSERT INTO project_labour_attendance (id, labour_id, project_id, attendance_date, attendance_session, overtime_hours, overtime_percentage_snapshot, daily_wage_paise_snapshot, base_wage_paise, overtime_wage_paise, total_wage_paise, notes, recorded_by) VALUES
('pla_test_001', 'lbr_test_001', 'prj_test_001', '2026-11-02', 'FULL_DAY', 0, 150, 90000, 90000, 0, 90000, 'Regular masonry work', 'usr_test_site_002'),
('pla_test_002', 'lbr_test_002', 'prj_test_001', '2026-11-02', 'FULL_DAY', 0, 150, 60000, 60000, 0, 60000, 'Helper masonry support', 'usr_test_site_002');

-- 12. Financial Accounts
INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise) VALUES
('facc_test_company', 'prj_test_001', 'COMPANY', NULL, 'Site Company Cash Account', 5000000, 0),
('facc_test_supervisor', 'prj_test_001', 'EMPLOYEE', 'emp_test_site_002', 'Supervisor Site Imprest', 1500000, 0);

