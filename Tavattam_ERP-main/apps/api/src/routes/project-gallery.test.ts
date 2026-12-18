import { requestFixtureLogin } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { hashPassword } from "../lib/crypto";
import { PLAN_TOKENS } from "../services/plan-validator.service";

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  const migrationFiles = [
    "0000_watery_venom.sql",
    "0001_slimy_lilith.sql",
    "0002_financial_report_indexes.sql",
    "0003_master_financial_system.sql",
    "0004_site_supervisor_workflows.sql",
    "0005_department_management.sql",
    "0006_master_stages_and_project_types.sql",
    "0007_revised_stage_department_mapping.sql",
    "0008_department_expense_types.sql",
    "0009_labour_and_attendance.sql",
    "0010_vendor_management_and_site_expenses.sql",
    "0011_labour_payments_and_advances.sql",
    "0012_employee_fund_requests.sql",
    "0013_project_vendor.sql",
    "0014_system_backups.sql",
    "0015_project_drafts.sql",
    "0016_module_permissions.sql",
    "0017_payroll_management.sql",
    "0018_manual_esi_configuration.sql",
    "0019_payroll_column_visibility_settings.sql",
    "0020_employee_attendance.sql",
    "0021_gps_employee_attendance.sql",
    "0022_construction_stage_progress_evidence.sql",
    "0023_project_tasks_and_daily_updates.sql",
    "0056_user_address.sql",
    "0057_user_profile_details_and_documents.sql",
    "0069_remove_internal_project_approval.sql",
    "0024_project_gallery_image_approvals.sql",
    "0037_plan_table.sql",
    "0050_client_portal_permissions.sql",
  ];
  for (const file of migrationFiles) {
    const content = readFileSync(
      resolve(process.cwd(), `packages/database/migrations/${file}`),
      "utf8",
    );
    for (const stmt of content.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) db.exec(trimmed);
    }
  }

  return {
    raw: db,
    prepare(query: string): any {
      return {
        _query: query,
        _bindings: [] as any[],
        bind(...values: any[]) {
          const s = Object.create(this);
          s._bindings = values.map((v: any) =>
            typeof v === "boolean" ? (v ? 1 : 0) : v,
          );
          return s;
        },
        async first<T = any>(colName?: string): Promise<T | null> {
          const stmt = db.prepare(this._query);
          const row = stmt.get(...this._bindings) as any;
          if (!row) return null;
          if (colName) return row[colName] ?? null;
          return row as T;
        },
        async all<T = any>(): Promise<{ results: T[] }> {
          const stmt = db.prepare(this._query);
          const results = stmt.all(...this._bindings) as T[];
          return { results };
        },
        async run(): Promise<{ meta: { changes: number } }> {
          const stmt = db.prepare(this._query);
          const info = stmt.run(...this._bindings);
          return { meta: { changes: Number(info.changes) } };
        },
      };
    },
    async batch(statements: any[]): Promise<any[]> {
      const results: any[] = [];
      for (const s of statements) {
        results.push(await s.run());
      }
      return results;
    },
  };
}

function createMockR2() {
  const store = new Map<string, { body: Uint8Array; meta: any }>();
  return {
    async put(key: string, value: any, options?: any) {
      const buf =
        value instanceof Uint8Array
          ? value
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : typeof value === "string"
              ? new TextEncoder().encode(value)
              : new Uint8Array(await value.arrayBuffer());
      store.set(key, { body: buf, meta: options });
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: item.body,
        httpMetadata: item.meta?.httpMetadata || {},
        customMetadata: item.meta?.customMetadata || {},
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

async function setupGalleryTestFixture(plan: keyof typeof PLAN_TOKENS = "BUSINESS") {
  const db = createMockD1();
  db.raw.prepare('INSERT INTO "Plan" (plan_token) VALUES (?)').run(PLAN_TOKENS[plan]);
  const r2 = createMockR2();
  const passwordHash = await hashPassword("Valid-Pass-1234!");

  const env = {
    DB: db,
    DOCUMENTS: r2,
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
    SESSION_SECRET: "test-secret-at-least-32-chars-long!",
    JWT_SECRET: "test-secret-key-123456789012345678901234567890",
  };

  // Seed Users
  // 1. Admin
  db.raw.exec(`
    INSERT INTO users (id, email, password_hash, password_changed_at, role, display_name, must_change_password)
    VALUES ('usr_admin_gal', 'gal_admin@tavattam.com', '${passwordHash}', CURRENT_TIMESTAMP, 'ADMIN', 'Gallery Admin', 0);
    INSERT INTO user_module_permissions (id, user_id, module_id)
    VALUES ('ump_gal_01', 'usr_admin_gal', 'projects');
    INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, salary_paise, joining_date, employment_status)
    VALUES ('emp_admin_gal', 'usr_admin_gal', 'EMP-GAL-ADMIN', 'Gallery Admin', 'gal_admin@tavattam.com', '9876543213', 'Administrator', 100000, '2026-01-01', 'ACTIVE');
  `);

  // 2. Client 1 (Assigned to Project 1)
  db.raw.exec(`
    INSERT INTO users (id, email, password_hash, password_changed_at, role, display_name, must_change_password)
    VALUES ('usr_client_gal1', 'client1@tavattam.com', '${passwordHash}', CURRENT_TIMESTAMP, 'CLIENT', 'Client Alpha', 0);
    INSERT INTO clients (id, client_code, full_name, email, contact_number, user_id)
    VALUES ('cli_gal_01', 'CL-GAL1', 'Client Alpha', 'client1@tavattam.com', '9876543210', 'usr_client_gal1');
  `);

  // 3. Client 2 (Assigned to another project)
  db.raw.exec(`
    INSERT INTO users (id, email, password_hash, password_changed_at, role, display_name, must_change_password)
    VALUES ('usr_client_gal2', 'client2@tavattam.com', '${passwordHash}', CURRENT_TIMESTAMP, 'CLIENT', 'Client Beta', 0);
    INSERT INTO clients (id, client_code, full_name, email, contact_number, user_id)
    VALUES ('cli_gal_02', 'CL-GAL2', 'Client Beta', 'client2@tavattam.com', '9876543211', 'usr_client_gal2');
  `);

  // 4. Employee (Site supervisor)
  db.raw.exec(`
    INSERT INTO users (id, email, password_hash, password_changed_at, role, display_name, must_change_password)
    VALUES ('usr_emp_gal', 'emp_gal@tavattam.com', '${passwordHash}', CURRENT_TIMESTAMP, 'SITE_SUPERVISOR', 'Supervisor Sam', 0);
    INSERT INTO employees (id, user_id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status)
    VALUES ('emp_gal_01', 'usr_emp_gal', 'EMP-GAL1', 'Supervisor Sam', 'emp_gal@tavattam.com', '9876543212', 'SITE_SUPERVISOR', '2026-01-01', 'ACTIVE');
  `);

  // Seed Project
  db.raw.exec(`
    INSERT INTO project_types (id, name, code) VALUES ('pt_01', 'Residential Villa', 'RES-VIL');
    INSERT INTO projects (id, name, project_code, project_type, project_type_id, address, agreed_value_paise, status, created_by)
    VALUES ('p_gal_01', 'Villa Horizon', 'PRJ-GAL-01', 'RESIDENTIAL', 'pt_01', '123 Ocean View', 50000000, 'ACTIVE', 'usr_admin_gal');

    INSERT INTO project_clients (project_id, client_id, is_primary)
    VALUES ('p_gal_01', 'cli_gal_01', 1);

    INSERT INTO project_stages (id, project_id, name_snapshot, sequence, status)
    VALUES 
      ('stg_gal_01', 'p_gal_01', 'Foundation Works', 1, 'COMPLETED'),
      ('stg_gal_02', 'p_gal_01', 'Structural Framing', 2, 'IN_PROGRESS');
  `);

  // Store fake images in R2
  await r2.put("r2/photo1.jpg", new Uint8Array([1, 2, 3]));
  await r2.put("r2/photo2.jpg", new Uint8Array([4, 5, 6]));
  await r2.put("r2/photo3.jpg", new Uint8Array([7, 8, 9]));

  // Seed Photo Records:
  // 1. Task Photo in Stage 1
  db.raw.exec(`
    INSERT INTO project_tasks (id, project_id, project_stage_id, title, status, created_by)
    VALUES ('task_01', 'p_gal_01', 'stg_gal_01', 'Poured Concrete Footings', 'COMPLETED', 'usr_emp_gal');

    INSERT INTO daily_task_updates (id, project_id, project_stage_id, task_id, employee_id, employee_name, title, submission_date, created_by, created_at)
    VALUES ('dtu_01', 'p_gal_01', 'stg_gal_01', 'task_01', 'emp_gal_01', 'Supervisor Sam', 'Concrete cured inspection', '2026-11-01', 'usr_emp_gal', '2026-11-01 10:00:00');

    INSERT INTO daily_task_photos (id, daily_task_id, project_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by, created_at)
    VALUES ('photo_task_01', 'dtu_01', 'p_gal_01', 'r2/photo1.jpg', 'footing_pour.jpg', 'image/jpeg', 1024, 'chk1', 'usr_emp_gal', '2026-11-01 10:05:00');
  `);

  // 2. Stage Completion Evidence in Stage 1
  db.raw.exec(`
    INSERT INTO stage_completion_submissions (id, project_id, project_stage_id, idempotency_key, status, submitted_by, submitted_at, actual_completion_date, remarks)
    VALUES ('sub_01', 'p_gal_01', 'stg_gal_01', 'idem_01', 'AWAITING_APPROVAL', 'usr_emp_gal', '2026-11-02 12:00:00', '2026-11-02', 'Foundation complete and inspected');

    INSERT INTO stage_completion_evidence (id, submission_id, project_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by, created_at)
    VALUES ('photo_evid_01', 'sub_01', 'p_gal_01', 'r2/photo2.jpg', 'foundation_signoff.jpg', 'image/jpeg', 2048, 'chk2', 'usr_emp_gal', '2026-11-02 12:10:00');
  `);

  // 3. Stage Progress Photo in Stage 2
  db.raw.exec(`
    INSERT INTO stage_progress_photos (id, project_id, project_stage_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by, created_at)
    VALUES ('photo_prog_01', 'p_gal_01', 'stg_gal_02', 'r2/photo3.jpg', 'column_rebar.jpg', 'image/jpeg', 3072, 'chk3', 'usr_emp_gal', '2026-11-05 15:00:00');
  `);

  // Login headers helper
  const login = async (email: string) => {
    const res = await requestFixtureLogin(app, env, { email, password: "Valid-Pass-1234!" });
    const cookie = res.headers.get("set-cookie") ?? "";
    const match = cookie.match(/tavattam_session=([^;]+)/);
    const sessionCookie = match ? match[1] : "";
    const body = (await res.json()) as any;
    return {
      "Content-Type": "application/json",
      Cookie: `tavattam_session=${sessionCookie}`,
      "X-CSRF-Token": body.csrfToken || "",
    };
  };

  const adminHeaders = await login("gal_admin@tavattam.com");
  const client1Headers = await login("client1@tavattam.com");
  const client2Headers = await login("client2@tavattam.com");
  const empHeaders = await login("emp_gal@tavattam.com");

  return {
    env,
    db,
    r2,
    projectId: "p_gal_01",
    adminHeaders,
    client1Headers,
    client2Headers,
    empHeaders,
  };
}

describe("Project Gallery with Per-Image Client Visibility Approval", () => {
  it("blocks gallery lists and direct image URLs when the current database permission is disabled", async () => {
    const fix = await setupGalleryTestFixture();
    fix.db.raw.prepare("UPDATE client_portal_permissions SET enabled=0 WHERE client_id='cli_gal_01' AND permission_key='gallery_images'").run();

    expect((await app.request(`/api/projects/${fix.projectId}/gallery`, { headers: fix.client1Headers }, fix.env)).status).toBe(403);
    expect((await app.request(`/api/projects/${fix.projectId}/gallery/photos/photo_task_01`, { headers: fix.client1Headers }, fix.env)).status).toBe(403);
    expect((await app.request(`/api/projects/${fix.projectId}/gallery`, { headers: fix.adminHeaders }, fix.env)).status).toBe(200);
  });

  it.each(["BASIC", "STANDARD", "BUSINESS"] as const)("enforces project gallery access on %s", async (plan) => {
    const fix = await setupGalleryTestFixture(plan);
    const path = `/api/projects/${fix.projectId}/gallery`;
    expect((await app.request(path, { headers: fix.empHeaders }, fix.env)).status).toBe(404);

    fix.db.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('gallery-assignment', ?, 'emp_gal_01', 'SITE_SUPERVISOR', 'usr_admin_gal')
    `).run(fix.projectId);

    for (const [headers, count] of [
      [fix.adminHeaders, 3],
      [fix.empHeaders, 3],
      [fix.client1Headers, 0],
    ] as const) {
      const projects = await app.request("/api/projects?page=1&pageSize=100", { headers }, fix.env);
      expect(projects.status).toBe(200);
      expect((await projects.json<{ items: { id: string }[] }>()).items.map((project) => project.id))
        .toContain(fix.projectId);

      const response = await app.request(path, { headers }, fix.env);
      expect(response.status).toBe(200);
      expect((await response.json<{ images: unknown[] }>()).images).toHaveLength(count);
    }
    expect((await app.request(path, { headers: fix.client2Headers }, fix.env)).status).toBe(403);
  });
  it("1. Admin can view all project photos (task photos, evidence, progress photos)", async () => {
    const fix = await setupGalleryTestFixture();

    const res = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery`,
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );
    expect(res.status).toBe(200);

    const body = await res.json<any>();
    expect(body.projectId).toBe(fix.projectId);
    expect(body.projectName).toBe("Villa Horizon");
    expect(body.stages.length).toBe(2);
    expect(body.totalCount).toBe(3);

    // Initial state: none are client visible
    expect(body.approvedCount).toBe(0);
    for (const img of body.images) {
      expect(img.isClientApproved).toBe(false);
      expect(img.url).toContain(`/api/projects/${fix.projectId}/gallery/photos/`);
    }

    // Verify ordering: Stage 1 photos first, then Stage 2
    expect(body.images[0].stageSequence).toBe(1);
    expect(body.images[1].stageSequence).toBe(1);
    expect(body.images[2].stageSequence).toBe(2);
  });

  it("2. Initial state: Client sees 0 photos when none are approved", async () => {
    const fix = await setupGalleryTestFixture();

    const res = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery`,
      { method: "GET", headers: fix.client1Headers },
      fix.env,
    );
    expect(res.status).toBe(200);

    const body = await res.json<any>();
    expect(body.totalCount).toBe(0);
    expect(body.images.length).toBe(0);
  });

  it("3. Unapproved images are inaccessible through direct image URLs for client (404)", async () => {
    const fix = await setupGalleryTestFixture();

    // Direct gallery photo endpoint
    const res1 = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_task_01`,
      { method: "GET", headers: fix.client1Headers },
      fix.env,
    );
    expect(res1.status).toBe(404);

    // Direct tasks photo endpoint
    const res2 = await app.request(
      `http://localhost/api/tasks/photos/photo_task_01`,
      { method: "GET", headers: fix.client1Headers },
      fix.env,
    );
    expect(res2.status).toBe(404);
  });

  it("keeps standalone progress photos internal despite manual gallery approval", async () => {
    const fix = await setupGalleryTestFixture();
    const base = `http://localhost/api/projects/${fix.projectId}`;
    const approval = await app.request(`${base}/gallery/photos/photo_prog_01/approve`,
      { method: "POST", headers: fix.adminHeaders }, fix.env);
    expect(approval.status).toBe(200);
    const options = { headers: fix.client1Headers };
    const gallery = await app.request(`${base}/gallery`, options, fix.env);
    expect((await gallery.json<any>()).images).toEqual([]);
    for (const path of ["gallery/photos", "stage-photos"]) {
      expect((await app.request(`${base}/${path}/photo_prog_01`, options, fix.env)).status).toBe(404);
    }
    expect((await app.request(`${base}/gallery/photos/photo_prog_01`, { headers: fix.adminHeaders }, fix.env)).status).toBe(200);
  });

  it("4. Task photos stay internal even with a legacy client approval", async () => {
    const fix = await setupGalleryTestFixture();

    // Approve photo_task_01
    const approveRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_task_01/approve`,
      { method: "POST", headers: fix.adminHeaders },
      fix.env,
    );
    expect(approveRes.status).toBe(200);
    const approveBody = await approveRes.json<any>();
    expect(approveBody.success).toBe(true);
    expect(approveBody.isClientApproved).toBe(true);
    expect(approveBody.approvedBy).toBe("Gallery Admin");

    // Admin gallery view shows 1 approved, 2 not approved
    const adminGalleryRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery`,
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );
    const adminGallery = await adminGalleryRes.json<any>();
    expect(adminGallery.approvedCount).toBe(1);
    expect(adminGallery.totalCount).toBe(3);

    const taskPhoto = adminGallery.images.find((img: any) => img.id === "photo_task_01");
    expect(taskPhoto.isClientApproved).toBe(true);
    expect(taskPhoto.approvedByName).toBe("Gallery Admin");

    const evidPhoto = adminGallery.images.find((img: any) => img.id === "photo_evid_01");
    expect(evidPhoto.isClientApproved).toBe(false);

    // A manual approval cannot publish a task photo.
    const clientGalleryRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery`,
      { method: "GET", headers: fix.client1Headers },
      fix.env,
    );
    const clientGallery = await clientGalleryRes.json<any>();
    expect(clientGallery.images).toEqual([]);

    for (const path of [
      `/api/projects/${fix.projectId}/gallery/photos/photo_task_01`,
      "/api/tasks/photos/photo_task_01",
    ]) {
      const streamRes = await app.request(`http://localhost${path}`, { headers: fix.client1Headers }, fix.env);
      expect(streamRes.status).toBe(404);
    }

    // Other unapproved photos still return 404 for Client 1
    const streamUnapproved = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_evid_01`,
      { method: "GET", headers: fix.client1Headers },
      fix.env,
    );
    expect(streamUnapproved.status).toBe(404);
  });

  it("5. Revoking approval removes client visibility immediately", async () => {
    const fix = await setupGalleryTestFixture();

    // 1. Approve
    await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_task_01/approve`,
      { method: "POST", headers: fix.adminHeaders },
      fix.env,
    );

    // 2. Revoke
    const revokeRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_task_01/revoke`,
      { method: "POST", headers: fix.adminHeaders },
      fix.env,
    );
    expect(revokeRes.status).toBe(200);
    const revokeBody = await revokeRes.json<any>();
    expect(revokeBody.isClientApproved).toBe(false);

    // Client can no longer see the image in the gallery
    const clientGalleryRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery`,
      { method: "GET", headers: fix.client1Headers },
      fix.env,
    );
    const clientGallery = await clientGalleryRes.json<any>();
    expect(clientGallery.images.length).toBe(0);

    // Client direct streaming now returns 404
    const streamRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_task_01`,
      { method: "GET", headers: fix.client1Headers },
      fix.env,
    );
    expect(streamRes.status).toBe(404);
  });

  it.each(["AWAITING_APPROVAL", "RETURNED"])("keeps %s completion evidence private despite a manual image approval", async (status) => {
    const fix = await setupGalleryTestFixture();
    fix.db.raw.prepare("UPDATE stage_completion_submissions SET status = ? WHERE id = 'sub_01'").run(status);
    const projectPath = `http://localhost/api/projects/${fix.projectId}`;
    const approve = await app.request(
      `${projectPath}/gallery/photos/photo_evid_01/approve`,
      { method: "POST", headers: fix.adminHeaders },
      fix.env,
    );
    expect(approve.status).toBe(200);

    const options = { headers: fix.client1Headers };
    const gallery = await app.request(`${projectPath}/gallery`, options, fix.env);
    expect((await gallery.json<any>()).images).toEqual([]);
    for (const path of ["gallery/photos", "stage-photos"]) {
      const photo = await app.request(`${projectPath}/${path}/photo_evid_01`, options, fix.env);
      expect(photo.status).toBe(404);
    }
  });

  it("6. Unauthorized users cannot approve or revoke image visibility (403)", async () => {
    const fix = await setupGalleryTestFixture();

    // Client attempts to approve
    const clientApproveRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_task_01/approve`,
      { method: "POST", headers: fix.client1Headers },
      fix.env,
    );
    expect(clientApproveRes.status).toBe(403);

    // Site supervisor attempts to approve
    const empApproveRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_task_01/approve`,
      { method: "POST", headers: fix.empHeaders },
      fix.env,
    );
    expect(empApproveRes.status).toBe(403);
  });

  it("7. Client isolation: unassigned Client 2 cannot access project gallery or photos", async () => {
    const fix = await setupGalleryTestFixture();

    // Admin approves photo
    await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_task_01/approve`,
      { method: "POST", headers: fix.adminHeaders },
      fix.env,
    );

    // Client 2 accesses gallery
    const client2GalRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery`,
      { method: "GET", headers: fix.client2Headers },
      fix.env,
    );
    expect(client2GalRes.status).toBe(403);

    // Client 2 attempts to stream approved photo
    const client2PhotoRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos/photo_task_01`,
      { method: "GET", headers: fix.client2Headers },
      fix.env,
    );
    expect(client2PhotoRes.status).toBe(403);
  });

  it("8. Upload new photos to gallery via POST /gallery/photos", async () => {
    const fix = await setupGalleryTestFixture();
    const validPng = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (character) => character.charCodeAt(0));

    // Client cannot upload
    const clientForm = new FormData();
    clientForm.append("stageId", "stg_gal_01");
    clientForm.append("photos", new File([validPng], "test.png", { type: "image/png" }));
    const clientUploadRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos`,
      {
        method: "POST",
        headers: {
          Cookie: fix.client1Headers.Cookie,
          "X-CSRF-Token": fix.client1Headers["X-CSRF-Token"],
        },
        body: clientForm,
      },
      fix.env,
    );
    expect(clientUploadRes.status).toBe(403);

    // Admin uploads two photos
    const adminForm = new FormData();
    adminForm.append("stageId", "stg_gal_01");
    adminForm.append("title", "Living Room Elevation");
    adminForm.append("description", "Front view inspection");
    adminForm.append("photos", new File([validPng], "pic1.png", { type: "image/png" }));
    adminForm.append("photos", new File([validPng], "pic2.png", { type: "image/png" }));

    const uploadRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery/photos`,
      {
        method: "POST",
        headers: {
          Cookie: fix.adminHeaders.Cookie,
          "X-CSRF-Token": fix.adminHeaders["X-CSRF-Token"],
        },
        body: adminForm,
      },
      fix.env,
    );
    expect(uploadRes.status).toBe(201);
    const uploadBody = await uploadRes.json<any>();
    expect(uploadBody.success).toBe(true);
    expect(uploadBody.count).toBe(2);
    expect(uploadBody.photos.length).toBe(2);

    // Check that photos now appear in gallery
    const galRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/gallery`,
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );
    const gal = await galRes.json<any>();
    expect(gal.totalCount).toBe(5); // 3 original + 2 uploaded

    const uploaded = gal.images.filter((img: any) => img.taskTitle === "Living Room Elevation");
    expect(uploaded.length).toBe(2);
    expect(uploaded[0].stageId).toBe("stg_gal_01");
  });
});
