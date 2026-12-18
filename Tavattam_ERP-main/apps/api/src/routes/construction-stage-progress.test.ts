import { requestFixtureLogin } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { hashPassword } from "../lib/crypto";
import { PLAN_TOKENS } from "../services/plan-validator.service";

const jpegBytes = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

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
    "0056_user_address.sql",
    "0057_user_profile_details_and_documents.sql",
    "0069_remove_internal_project_approval.sql",
    "0017_payroll_management.sql",
    "0018_manual_esi_configuration.sql",
    "0019_payroll_column_visibility_settings.sql",
    "0020_employee_attendance.sql",
    "0021_gps_employee_attendance.sql",
    "0022_construction_stage_progress_evidence.sql",
    "0050_client_portal_permissions.sql",
    "0054_stage_completion_guard.sql",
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
      for (const statement of statements) {
        const stmt = db.prepare(statement._query);
        const binds = (statement._bindings ?? []).map((v: any) =>
          typeof v === "boolean" ? (v ? 1 : 0) : v,
        );
        if (
          statement._query.trim().toUpperCase().startsWith("SELECT") ||
          statement._query.trim().toUpperCase().startsWith("PRAGMA")
        ) {
          results.push({ results: stmt.all(...binds) });
        } else {
          const info = stmt.run(...binds);
          results.push({ meta: { changes: Number(info.changes) } });
        }
      }
      return results;
    },
    async exec(sql: string): Promise<void> {
      db.exec(sql);
    },
  };
}

function createMockR2() {
  const store = new Map<string, { bytes: Uint8Array; metadata: any }>();
  return {
    async put(key: string, value: any, options?: any) {
      const bytes = new Uint8Array(value);
      store.set(key, { bytes, metadata: options?.customMetadata ?? {} });
      return { key, size: bytes.length };
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: item.bytes,
        httpMetadata: { contentType: "image/jpeg" },
        customMetadata: item.metadata,
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

describe("Construction Stage Progress, Evidence & Admin Approval", () => {
  async function setupFixture() {
    const mockDb = createMockD1();
    const mockR2 = createMockR2();
    const env = {
      DB: mockDb,
      DOCUMENTS: mockR2,
      ENVIRONMENT: "development",
      WEB_ORIGIN: "http://localhost:5173",
      SESSION_SECRET: "test-secret-at-least-32-chars-long!",
    };

    const adminUserId = crypto.randomUUID();
    const supervisorUserId = crypto.randomUUID();
    const clientUserId = crypto.randomUUID();
    const clientId = crypto.randomUUID();
    const supervisorEmpId = crypto.randomUUID();
    const projectId = crypto.randomUUID();
    const stage1Id = crypto.randomUUID();
    const stage2Id = crypto.randomUUID();
    const stage3Id = crypto.randomUUID();

    const passwordHash = await hashPassword("Password123!");

    // Users
    mockDb.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES
        ('${adminUserId}', 'admin@test.com', '${passwordHash}', 'SUPER_ADMIN', 'Super Admin', 1, 0),
        ('${supervisorUserId}', 'supervisor@test.com', '${passwordHash}', 'SITE_SUPERVISOR', 'Site Supervisor', 1, 0),
        ('${clientUserId}', 'client@test.com', '${passwordHash}', 'CLIENT', 'Client User', 1, 0);
    `);

    // Client & Employee
    mockDb.raw.exec(`
      INSERT INTO clients (id, user_id, client_code, full_name, email, contact_number)
      VALUES ('${clientId}', '${clientUserId}', 'CL-100', 'Client User', 'client@test.com', '9876543210');

      INSERT INTO employees (id, user_id, employee_code, full_name, designation, email, contact_number, joining_date, employment_status)
      VALUES ('${supervisorEmpId}', '${supervisorUserId}', 'EMP-100', 'Site Supervisor', 'SITE_SUPERVISOR', 'supervisor@test.com', '9876543211', '2026-01-01', 'ACTIVE');
    `);

    // Project & Assignment
    mockDb.raw.exec(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('${projectId}', 'PRJ-100', 'Villa Alpha', 'Villa description', 'RESIDENTIAL', 'Chennai', 500000000, 'ACTIVE', '${adminUserId}');

      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES ('${projectId}', '${clientId}', 1);

      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('${crypto.randomUUID()}', '${projectId}', '${supervisorEmpId}', 'SITE_SUPERVISOR', '${adminUserId}');
    `);

    // 3 Stages: Stage 1 (Base), Stage 2 (Wall), Stage 3 (Roof)
    mockDb.raw.exec(`
      INSERT INTO project_stages (id, project_id, name_snapshot, sequence, status)
      VALUES
        ('${stage1Id}', '${projectId}', 'Base & Foundation', 1, 'ACTIVE'),
        ('${stage2Id}', '${projectId}', 'Wall Masonry', 2, 'ACTIVE'),
        ('${stage3Id}', '${projectId}', 'Roof & Slab', 3, 'ACTIVE');
    `);
    for (const stageId of [stage1Id, stage2Id, stage3Id]) {
      const templateId = crypto.randomUUID();
      mockDb.raw.prepare("INSERT INTO stage_templates (id, name, default_order, is_active) VALUES (?, ?, 1, 1)").run(templateId, stageId);
      mockDb.raw.prepare("UPDATE project_stages SET stage_template_id = ? WHERE id = ?").run(templateId, stageId);
      mockDb.raw.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES (?, ?, ?)").run(crypto.randomUUID(), supervisorEmpId, templateId);
    }

    // Helper to log in
    async function login(email: string) {
      const res = await requestFixtureLogin(app, env, { email, password: "Password123!" });
      const cookie = res.headers.get("set-cookie") ?? "";
      const body = (await res.json<any>());
      return { Cookie: cookie, "X-CSRF-Token": body.csrfToken };
    }

    const adminHeaders = await login("admin@test.com");
    const supervisorHeaders = await login("supervisor@test.com");
    const clientHeaders = await login("client@test.com");

    return {
      env,
      mockDb,
      mockR2,
      adminHeaders,
      supervisorHeaders,
      clientHeaders,
      projectId,
      stage1Id,
      stage2Id,
      stage3Id,
      adminUserId,
      supervisorUserId,
      clientUserId,
    };
  }

  it("1. Concurrent Stage Updates: employee can submit progress on Stage 2 while Stage 1 is unfinished", async () => {
    const fix = await setupFixture();

    const form = new FormData();
    form.append("description", "Wall bricklaying 50% completed today with mortar inspection");
    form.append("remarks", "Clear weather, progress on schedule");
    form.append(
      "photos",
      new File([jpegBytes()], "wall_brick.jpg", { type: "image/jpeg" }),
    );

    const res = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/progress`,
      {
        method: "POST",
        headers: fix.supervisorHeaders,
        body: form,
      },
      fix.env,
    );

    expect(res.status).toBe(201);
    const data = await res.json<any>();
    expect(data.status).toBe("PENDING_REVIEW");
    expect(data.photosCount).toBe(1);

    // Verify in database: progress update recorded, photo recorded with is_approved = 0
    const updateRow = (await fix.mockDb.prepare(
      "SELECT * FROM stage_progress_updates WHERE id = ?",
    ).bind(data.id).first()) as any;
    expect(updateRow).not.toBeNull();
    expect(updateRow.description).toContain("Wall bricklaying");

    const photoRow = (await fix.mockDb.prepare(
      "SELECT * FROM stage_progress_photos WHERE progress_update_id = ?",
    ).bind(data.id).first()) as any;
    expect(photoRow).not.toBeNull();
    expect(photoRow.file_name).toBe("wall_brick.jpg");
    expect(photoRow.is_approved).toBe(0); // Unapproved initially
  });

  it("2. Construction Stages Overview: returns concurrent stages and latest progress", async () => {
    const fix = await setupFixture();

    // Submit progress on Stage 2
    const form = new FormData();
    form.append("description", "Wall reinforcement installed");
    form.append(
      "photos",
      new File([jpegBytes()], "reinforce.jpg", { type: "image/jpeg" }),
    );
    await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/progress`,
      { method: "POST", headers: fix.supervisorHeaders, body: form },
      fix.env,
    );

    const res = await app.request(
      `http://localhost/api/site/construction-stages?projectId=${fix.projectId}`,
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );

    expect(res.status).toBe(200);
    const data = await res.json<any>();
    expect(data.items.length).toBe(3);

    const stage2 = data.items.find((s: any) => s.id === fix.stage2Id);
    expect(stage2).toBeDefined();
    expect(stage2.displayStatus).toBe("IN_PROGRESS");
    expect(stage2.photoCount).toBe(1);
    expect(stage2.latestProgressUpdate.description).toBe("Wall reinforcement installed");
  });

  it("3. Completion Request: requires photograph and prevents duplicate pending submissions", async () => {
    const fix = await setupFixture();

    // 3a. Completion request without photo when evidence field is present fails with 422
    const emptyForm = new FormData();
    emptyForm.append("actualCompletionDate", "2026-11-05");
    emptyForm.append("remarks", "Ready for completion check");
    emptyForm.append("idempotencyKey", crypto.randomUUID());
    emptyForm.append("evidence", ""); // Empty evidence field

    const failRes = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/submissions`,
      { method: "POST", headers: fix.supervisorHeaders, body: emptyForm },
      fix.env,
    );
    expect(failRes.status).toBe(422);
    const failData = await failRes.json<any>();
    expect(failData.error?.code).toBe("PHOTO_REQUIRED");

    // 3b. Completion request with photo succeeds with 201
    const validForm = new FormData();
    validForm.append("actualCompletionDate", "2026-11-05");
    validForm.append("remarks", "All walls completed as per structural drawing");
    validForm.append("idempotencyKey", crypto.randomUUID());
    validForm.append(
      "evidence",
      new File([jpegBytes()], "wall_complete.jpg", { type: "image/jpeg" }),
    );

    const submitRes = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/submissions`,
      { method: "POST", headers: fix.supervisorHeaders, body: validForm },
      fix.env,
    );
    expect(submitRes.status).toBe(201);
    const submitData = await submitRes.json<any>();
    expect(submitData.status).toBe("AWAITING_APPROVAL");

    // 3c. Duplicate pending completion request is prevented with 409
    const dupForm = new FormData();
    dupForm.append("actualCompletionDate", "2026-11-05");
    dupForm.append("remarks", "Second submission attempt");
    dupForm.append("idempotencyKey", crypto.randomUUID());
    dupForm.append(
      "evidence",
      new File([jpegBytes()], "dup.jpg", { type: "image/jpeg" }),
    );

    const dupRes = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/submissions`,
      { method: "POST", headers: fix.supervisorHeaders, body: dupForm },
      fix.env,
    );
    expect(dupRes.status).toBe(409);
    const dupData = await dupRes.json<any>();
    expect(dupData.error?.code).toBe("DUPLICATE_SUBMISSION");
  });

  it("4. Admin Review: prevents self-approval, approves completion, and activates client visibility", async () => {
    const fix = await setupFixture();

    // Supervisor submits completion for Stage 2
    const form = new FormData();
    form.append("actualCompletionDate", "2026-11-05");
    form.append("remarks", "Wall inspection verified");
    form.append("idempotencyKey", crypto.randomUUID());
    form.append(
      "evidence",
      new File([jpegBytes()], "evidence.jpg", { type: "image/jpeg" }),
    );

    const submitRes = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/submissions`,
      { method: "POST", headers: fix.supervisorHeaders, body: form },
      fix.env,
    );
    const submitBody = await submitRes.json<any>();
        const submissionId = submitBody.id;

    // 4a. Supervisor cannot approve their own submission
    const selfApproveRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionId}`,
      {
        method: "POST",
        headers: { ...fix.supervisorHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "I approve my own work",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      fix.env,
    );
    expect(selfApproveRes.status).toBe(403);

    // 4b. Admin approves completion and forwards it to the client
    const adminReviewRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionId}`,
      {
        method: "POST",
        headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "Quality checked and verified by engineer",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      fix.env,
    );
    expect(adminReviewRes.status).toBe(200);

    // 4c. Admin uses the emergency final approval on behalf of the client
    const adminApproveRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionId}`,
      {
        method: "POST",
        headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          onBehalfOfClient: true,
          remarks: "Client unavailable; approved on behalf of client",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      fix.env,
    );
    expect(adminApproveRes.status).toBe(200);

    // Verify Stage 2 is COMPLETED
    const stage2Row = (await fix.mockDb.prepare(
      "SELECT status, completed_at, completion_notes FROM project_stages WHERE id = ?",
    ).bind(fix.stage2Id).first()) as any;
    expect(stage2Row.status).toBe("COMPLETED");
    expect(stage2Row.completed_at).toBe("2026-11-05");

    // Verify photos are now marked is_approved = 1
    const approvedPhotos = (await fix.mockDb.prepare(
      "SELECT COUNT(*) count FROM stage_progress_photos WHERE project_stage_id = ? AND is_approved = 1",
    ).bind(fix.stage2Id).first()) as any;
    expect(Number(approvedPhotos.count)).toBeGreaterThan(0);

    // 4c. Verify Client sees approved completed stage and approved photos
    const clientProjectRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}`,
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    );
    expect(clientProjectRes.status).toBe(200);
    const clientData = await clientProjectRes.json<any>();
    const clientStage2 = clientData.stages.find((s: any) => s.id === fix.stage2Id);
    expect(clientStage2.status).toBe("COMPLETED");
    expect(clientStage2.approvedPhotos.length).toBeGreaterThan(0);

    // 4d. Client Dashboard shows Construction Progress
    const clientDashRes = await app.request(
      "http://localhost/api/projects/client-dashboard",
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    );
    expect(clientDashRes.status).toBe(200);
    const clientDash = await clientDashRes.json<any>();
    expect(clientDash.constructionProgress).toBeDefined();
    expect(clientDash.constructionProgress.completedStages).toBe(1);
    expect(clientDash.constructionProgress.recentlyApprovedStages.length).toBe(1);
    expect(clientDash.constructionProgress.recentlyApprovedStages[0].stageName).toBe("Wall Masonry");
  });

  it("5. Admin Dashboard: lists pending stage completion approvals with photo counts", async () => {
    const fix = await setupFixture();

    // Submit completion for Stage 1
    const form = new FormData();
    form.append("actualCompletionDate", "2026-11-05");
    form.append("remarks", "Foundation curing complete");
    form.append("idempotencyKey", crypto.randomUUID());
    form.append(
      "evidence",
      new File([jpegBytes()], "base_photo.jpg", { type: "image/jpeg" }),
    );

    await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage1Id}/submissions`,
      { method: "POST", headers: fix.supervisorHeaders, body: form },
      fix.env,
    );

    const pendingRes = await app.request(
      "http://localhost/api/admin/pending-stage-approvals",
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );

    expect(pendingRes.status).toBe(200);
    const data = await pendingRes.json<any>();
    expect(data.items.length).toBe(1);
    expect(data.items[0].projectName).toBe("Villa Alpha");
    expect(data.items[0].stageName).toBe("Base & Foundation");
    expect(data.items[0].photoCount).toBe(1);
  });

  it("6. Client Dashboard & Project Details: Approved stages and photographs visibility lifecycle", async () => {
    const fix = await setupFixture();

    // Create Client 2 who should NOT be able to view Client 1's project/photos
    const client2UserId = crypto.randomUUID();
    const client2Id = crypto.randomUUID();
    const passwordHash = await hashPassword("Password123!");
    fix.mockDb.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES ('${client2UserId}', 'client2@test.com', '${passwordHash}', 'CLIENT', 'Client Two', 1, 0);
      INSERT INTO clients (id, user_id, client_code, full_name, email, contact_number)
      VALUES ('${client2Id}', '${client2UserId}', 'CL-200', 'Client Two', 'client2@test.com', '9876543299');
    `);

    // Helper for Client 2 login
    const loginRes2 = await requestFixtureLogin(app, fix.env, { email: "client2@test.com", password: "Password123!", portal: "CLIENT" });
    const client2Cookie = loginRes2.headers.get("set-cookie")?.split(";")[0] ?? "";
    const client2Token = (await loginRes2.json<any>()).csrfToken;
    const client2Headers = { Cookie: client2Cookie, "X-CSRF-Token": client2Token };

    // Step 1: Employee submits progress update with photo for Stage 2
    const progForm = new FormData();
    progForm.append("description", "Wall brickwork in progress");
    progForm.append("remarks", "50% of wall complete");
    progForm.append("photos", new File([jpegBytes()], "brickwork_mid.jpg", { type: "image/jpeg" }));

    const progRes = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/progress`,
      { method: "POST", headers: fix.supervisorHeaders, body: progForm },
      fix.env,
    );
    expect(progRes.status).toBe(201);
    const progData = await progRes.json<any>();

    // Step 2: Verification: Submitted progress is strictly HIDDEN from client before approval
    const preDashRes = await app.request(
      "http://localhost/api/projects/client-dashboard",
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    );
    const preDash = await preDashRes.json<any>();
    expect(preDash.constructionProgress.completedStages).toBe(0);
    expect(preDash.constructionProgress.recentlyApprovedStages.length).toBe(0);

    // Unapproved photo streaming fails for client (404)
    const unapprovedPhotoRow = (await fix.mockDb.prepare(
      "SELECT id FROM stage_progress_photos WHERE progress_update_id = ?",
    ).bind(progData.id).first()) as any;
    expect(unapprovedPhotoRow).toBeDefined();

    const unapprovedStreamRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/stage-photos/${unapprovedPhotoRow.id}`,
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    );
    expect(unapprovedStreamRes.status).toBe(404);
    // A standalone progress photo is private even with the legacy approval flag.
    fix.mockDb.raw.prepare("UPDATE stage_progress_photos SET is_approved=1 WHERE id=?").run(unapprovedPhotoRow.id);

    // Step 3: Employee submits stage completion request
    const compForm = new FormData();
    compForm.append("actualCompletionDate", "2026-11-05");
    compForm.append("remarks", "Masonry finished according to structural specs");
    compForm.append("idempotencyKey", crypto.randomUUID());
    compForm.append("evidence", new File([jpegBytes()], "wall_final.jpg", { type: "image/jpeg" }));

    const compRes = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/submissions`,
      { method: "POST", headers: fix.supervisorHeaders, body: compForm },
      fix.env,
    );
    expect(compRes.status).toBe(201);
    const submissionId = (await compRes.json<any>()).id;

    // Step 4: Admin reviews and approves stage completion
    const evidence: { id: string } | null = await fix.mockDb.prepare(
      "SELECT id FROM stage_completion_evidence WHERE submission_id = ?",
    ).bind(submissionId).first();
    if (!evidence) throw new Error("Expected completion evidence");
    const galleryPath = `http://localhost/api/projects/${fix.projectId}/gallery`;
    const clientOptions = { headers: fix.clientHeaders };
    const pendingGallery = await app.request(galleryPath, clientOptions, fix.env);
    expect((await pendingGallery.json<any>()).images).toEqual([]);
    const galleryPhotoPath = `${galleryPath}/photos/${evidence.id}`;
    expect((await app.request(galleryPhotoPath, clientOptions, fix.env)).status).toBe(404);
    const approveRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionId}`,
      {
        method: "POST",
        headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          onBehalfOfClient: true,
          remarks: "Verified and approved by Chief Project Engineer",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      fix.env,
    );
    expect(approveRes.status).toBe(200);

    // Step 5: Client Dashboard immediately displays approved stage & photographs
    const approvedGallery = await app.request(galleryPath, clientOptions, fix.env);
    expect((await approvedGallery.json<any>()).images).toEqual([
      expect.objectContaining({ id: evidence.id, stageId: fix.stage2Id, imageType: "STAGE_EVIDENCE" }),
    ]);
    expect((await app.request(galleryPhotoPath, clientOptions, fix.env)).status).toBe(200);
    const postDashRes = await app.request(
      "http://localhost/api/projects/client-dashboard",
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    );
    expect(postDashRes.status).toBe(200);
    const postDash = await postDashRes.json<any>();

    // 5a. Progress summary
    expect(postDash.constructionProgress.completedStages).toBe(1);
    expect(postDash.constructionProgress.totalStages).toBe(3);
    expect(postDash.constructionProgress.progressPercent).toBe(33);
    expect(postDash.constructionProgress.projectProgress).toBeDefined();
    expect(postDash.constructionProgress.projectProgress[0].projectName).toBe("Villa Alpha");
    expect(postDash.constructionProgress.projectProgress[0].completedStages).toBe(1);

    // 5b. Approved stage card details
    expect(postDash.constructionProgress.recentlyApprovedStages.length).toBe(1);
    const appStage = postDash.constructionProgress.recentlyApprovedStages[0];
    expect(appStage.stageName).toBe("Wall Masonry");
    expect(appStage.projectName).toBe("Villa Alpha");
    expect(appStage.status).toBe("Completed");
    expect(appStage.completionDate).toBe("2026-11-05");
    expect(appStage).not.toHaveProperty("remarks");
    expect(appStage).not.toHaveProperty("description");
    expect(appStage.photos.length).toBeGreaterThan(0);
    expect(appStage.photos.filter((photo: { id: string }) => photo.id === evidence.id)).toHaveLength(1);
    expect(appStage.photos.map((photo: { id: string }) => photo.id)).not.toContain(unapprovedPhotoRow.id);
    expect(appStage.photos[0].url).toContain(`/api/projects/${fix.projectId}/stage-photos/`);

    // Step 6: Client streams full-size approved photo
    const photoId = appStage.photos[0].id;
    const photoStreamRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/stage-photos/${photoId}`,
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    );
    expect(photoStreamRes.status).toBe(200);
    expect(photoStreamRes.headers.get("content-type")).toBe("image/jpeg");

    // Step 7: Client Project Details returns only the client-facing stage fields and photos.
    const projectDetailRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}`,
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    );
    expect(projectDetailRes.status).toBe(200);
    const projectDetail = await projectDetailRes.json<any>();
    expect(projectDetail.project).not.toHaveProperty("estimated_cost_paise");
    expect(projectDetail.project).not.toHaveProperty("vendor_id");
    expect(projectDetail.project).not.toHaveProperty("created_by");
    expect(projectDetail).toMatchObject({ accounts: [], transfers: [], expenses: [], activity: [] });
    const detailStage = projectDetail.stages.find((s: any) => s.id === fix.stage2Id);
    expect(detailStage.status).toBe("COMPLETED");
    expect(detailStage.approvedPhotos.length).toBeGreaterThan(0);
    expect(detailStage.approvedPhotos.map((photo: { id: string }) => photo.id)).toEqual([evidence.id]);
    expect(detailStage).not.toHaveProperty("approvedRemarks");

    // Step 8: Client isolation - Client 2 is strictly forbidden from accessing Project or Photos
    const client2ProjectRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}`,
      { method: "GET", headers: client2Headers },
      fix.env,
    );
    expect(client2ProjectRes.status).toBe(404);

    const client2PhotoRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}/stage-photos/${photoId}`,
      { method: "GET", headers: client2Headers },
      fix.env,
    );
    expect(client2PhotoRes.status).toBe(403);

    // Step 9: When a new progress update is added to another stage, previously approved evidence remains visible
    const newProgForm = new FormData();
    newProgForm.append("description", "Roof slab centering");
    newProgForm.append("photos", new File([jpegBytes()], "roof_draft.jpg", { type: "image/jpeg" }));

    await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage3Id}/progress`,
      { method: "POST", headers: fix.supervisorHeaders, body: newProgForm },
      fix.env,
    );

    const recheckDash = await (await app.request(
      "http://localhost/api/projects/client-dashboard",
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    )).json<any>();
    expect(recheckDash.constructionProgress.completedStages).toBe(1);
    expect(recheckDash.constructionProgress.recentlyApprovedStages[0].stageName).toBe("Wall Masonry");
  });

  it("7. Standard allows assigned employees to submit completion and exposes pending approval metadata", async () => {
    const fix = await setupFixture();
    fix.mockDb.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);

    // Initially 0 pending stage approvals
    const listBeforeRes = await app.request(
      "http://localhost/api/projects",
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );
    expect(listBeforeRes.status).toBe(200);
    const listBefore = await listBeforeRes.json<any>();
    const projBefore = listBefore.items.find((p: any) => p.id === fix.projectId);
    expect(projBefore.pendingStageApprovalsCount).toBe(0);

    const taskRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: { ...fix.supervisorHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: fix.projectId, projectStageId: fix.stage2Id, title: "Open masonry task" }),
      },
      fix.env,
    );
    expect(taskRes.status).toBe(201);

    // The existing completion guard rejects the request until tasks are finished.
    const compForm = new FormData();
    compForm.append("actualCompletionDate", "2026-11-05");
    compForm.append("remarks", "Masonry ready for review");
    compForm.append("idempotencyKey", crypto.randomUUID());
    compForm.append(
      "evidence",
      new File([jpegBytes()], "masonry_review.jpg", { type: "image/jpeg" }),
    );
    const submitUrl = `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/submissions`;
    const submitCompletion = () => app.request(submitUrl, {
      method: "POST", headers: fix.supervisorHeaders, body: compForm,
    }, fix.env);
    const blocked = await submitCompletion();
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: { code: "STAGE_TASKS_PENDING" } });
    const task = await taskRes.json<{ id: string }>();
    fix.mockDb.raw.prepare("UPDATE project_tasks SET status = 'COMPLETED' WHERE id = ?").run(task.id);
    const compRes = await submitCompletion();
    expect(compRes.status).toBe(201);
    const submissionId = (await compRes.json<any>()).id;

    compForm.set("idempotencyKey", crypto.randomUUID());
    const saved = await fix.mockDb.prepare(
      "SELECT remarks, actual_completion_date, status FROM stage_completion_submissions WHERE id = ?",
    ).bind(submissionId).first();
    expect(saved).toEqual({
      remarks: "Masonry ready for review",
      actual_completion_date: "2026-11-05",
      status: "AWAITING_APPROVAL",
    });
    const photo = await fix.mockDb.prepare(
      "SELECT r2_key, file_name, size_bytes FROM stage_completion_evidence WHERE submission_id = ?",
    ).bind(submissionId).first();
    expect(photo).toMatchObject({ file_name: "masonry_review.jpg", size_bytes: jpegBytes().byteLength });
    const storedPhoto = await fix.env.DOCUMENTS.get(photo.r2_key);
    expect(storedPhoto?.body).toEqual(jpegBytes());

    const duplicateRes = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/submissions`,
      { method: "POST", headers: fix.supervisorHeaders, body: compForm },
      fix.env,
    );
    expect(duplicateRes.status).toBe(409);

    // Projects listing shows pendingStageApprovalsCount = 1 for Admin, 0 for Client
    const listPendingRes = await app.request(
      "http://localhost/api/projects",
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );
    const listPending = await listPendingRes.json<any>();
    const projPending = listPending.items.find((p: any) => p.id === fix.projectId);
    expect(projPending.pendingStageApprovalsCount).toBe(1);

    const clientListRes = await app.request(
      "http://localhost/api/projects",
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    );
    const clientList = await clientListRes.json<any>();
    const clientProj = clientList.items.find((p: any) => p.id === fix.projectId);
    expect(clientProj.pendingStageApprovalsCount).toBe(0);

    // Project Details attaches pendingCompletionSubmission ONLY to Stage 2 for Admin (and hides from Client)
    const detailAdminRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}`,
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );
    const detailAdmin = await detailAdminRes.json<any>();
    const stage1Admin = detailAdmin.stages.find((s: any) => s.id === fix.stage1Id);
    const stage2Admin = detailAdmin.stages.find((s: any) => s.id === fix.stage2Id);
    expect(stage1Admin.hasPendingCompletionRequest).toBe(false);
    expect(stage1Admin.pendingCompletionSubmission).toBeNull();
    expect(stage2Admin.hasPendingCompletionRequest).toBe(true);
    expect(stage2Admin.pendingCompletionSubmission?.id).toBe(submissionId);
    expect(stage2Admin.pendingCompletionSubmission?.remarks).toBe("Masonry ready for review");

    const detailClientRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}`,
      { method: "GET", headers: fix.clientHeaders },
      fix.env,
    );
    const detailClient = await detailClientRes.json<any>();
    const stage2Client = detailClient.stages.find((s: any) => s.id === fix.stage2Id);
    expect(stage2Client).not.toHaveProperty("pendingCompletionSubmission");
    expect(stage2Client).not.toHaveProperty("progressDescription");
    expect(stage2Client.approvedPhotos).toEqual([]);

    const internalStageDetails = await app.request(
      `http://localhost/api/site/stages/submissions/${submissionId}/details`,
      { headers: fix.clientHeaders },
      fix.env,
    );
    expect(internalStageDetails.status).toBe(404);

    // Approve submission -> pendingStageApprovalsCount returns to 0 and Stage 2 becomes COMPLETED
    const approveRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionId}`,
      {
        method: "POST",
        headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "Approved",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      fix.env,
    );
    expect(approveRes.status).toBe(200);
    expect(await approveRes.json<any>()).toMatchObject({ status: "AWAITING_CLIENT_APPROVAL" });

    const pendingClientStageDetails = await app.request(
      `http://localhost/api/site/stages/submissions/${submissionId}/details`,
      { headers: fix.clientHeaders },
      fix.env,
    );
    expect(pendingClientStageDetails.status).toBe(200);
    expect((await pendingClientStageDetails.json<any>()).status).toBe("AWAITING_CLIENT_APPROVAL");

    const clientApprovals = await app.request(
      "http://localhost/api/projects/client-approvals",
      { headers: fix.clientHeaders },
      fix.env,
    );
    const clientApprovalItems = (await clientApprovals.json<any>()).items;
    expect(clientApprovalItems).toContainEqual(expect.objectContaining({ id: submissionId, type: "STAGE_COMPLETION" }));

    const clientApproveRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionId}`,
      {
        method: "POST",
        headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "Approved by assigned client",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      fix.env,
    );
    expect(clientApproveRes.status).toBe(200);

    const listAfterRes = await app.request(
      "http://localhost/api/projects",
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );
    const listAfter = await listAfterRes.json<any>();
    const projAfter = listAfter.items.find((p: any) => p.id === fix.projectId);
    expect(projAfter.pendingStageApprovalsCount).toBe(0);

    const detailAfterRes = await app.request(
      `http://localhost/api/projects/${fix.projectId}`,
      { method: "GET", headers: fix.adminHeaders },
      fix.env,
    );
    const detailAfter = await detailAfterRes.json<any>();
    const stage2After = detailAfter.stages.find((s: any) => s.id === fix.stage2Id);
    expect(stage2After.hasPendingCompletionRequest).toBe(false);
    expect(stage2After.pendingCompletionSubmission).toBeNull();
    expect(stage2After.status).toBe("COMPLETED");

    const completedClientStageDetails = await app.request(
      `http://localhost/api/site/stages/submissions/${submissionId}/details`,
      { headers: fix.clientHeaders },
      fix.env,
    );
    expect(completedClientStageDetails.status).toBe(200);
    expect((await completedClientStageDetails.json<any>()).status).toBe("APPROVED");

    const stageUrl = `http://localhost/api/projects/${fix.projectId}/stages/${fix.stage2Id}`;
    const requestKey = crypto.randomUUID();
    const reopen = (headers: typeof fix.adminHeaders, reason = "Correct masonry finish") =>
      app.request(`${stageUrl}/rework`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ reason, idempotencyKey: requestKey }),
      }, fix.env);
    expect((await reopen(fix.clientHeaders)).status).toBe(403);
    expect((await reopen(fix.adminHeaders, "  ")).status).toBe(422);
    const template = fix.mockDb.raw.prepare("SELECT stage_template_id FROM project_stages WHERE id=?")
      .get(fix.stage2Id) as { stage_template_id: string };
    const assignment = fix.mockDb.raw.prepare("SELECT id, employee_id FROM employee_stage_assignments WHERE stage_template_id=?")
      .get(template.stage_template_id) as { id: string; employee_id: string };
    fix.mockDb.raw.prepare("DELETE FROM employee_stage_assignments WHERE id=?").run(assignment.id);
    expect((await reopen(fix.supervisorHeaders)).status).toBe(403);
    fix.mockDb.raw.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES (?, ?, ?)")
      .run(assignment.id, assignment.employee_id, template.stage_template_id);
    expect((await reopen(fix.supervisorHeaders)).status).toBe(403);
    expect((await reopen(fix.adminHeaders)).status).toBe(200);
    expect((await reopen(fix.adminHeaders)).status).toBe(409);
    expect(fix.mockDb.raw.prepare(
      "SELECT notes FROM activity_logs WHERE target_id=? AND action_type='PROJECT_STAGE_REWORKED'",
    ).all(fix.stage2Id)).toEqual([{ notes: "Correct masonry finish" }]);
    expect(fix.mockDb.raw.prepare("SELECT status FROM project_tasks WHERE id=?").get(task.id)).toEqual({ status: "COMPLETED" });
    expect(fix.mockDb.raw.prepare("SELECT status FROM stage_completion_submissions WHERE id=?").get(submissionId)).toEqual({ status: "APPROVED" });

    const getClientStage = async () => {
      const res = await app.request(`http://localhost/api/projects/${fix.projectId}`, { headers: fix.clientHeaders }, fix.env);
      return (await res.json<any>()).stages.find((s: any) => s.id === fix.stage2Id);
    };
    expect(await getClientStage()).toMatchObject({ status: "IN_PROGRESS", completedAt: null, approvedPhotos: [] });
    const oldEvidence = fix.mockDb.raw.prepare(
      "SELECT id FROM stage_completion_evidence WHERE submission_id=?",
    ).get(submissionId) as { id: string };
    const oldPhotoUrl = `http://localhost/api/projects/${fix.projectId}/stage-photos/${oldEvidence.id}`;
    expect((await app.request(oldPhotoUrl, { headers: fix.clientHeaders }, fix.env)).status).toBe(404);
    expect((await app.request(oldPhotoUrl, { headers: fix.adminHeaders }, fix.env)).status).toBe(200);

    compForm.set("idempotencyKey", crypto.randomUUID());
    const reworkTask = await app.request("http://localhost/api/tasks", {
      method: "POST",
      headers: { ...fix.supervisorHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: fix.projectId, projectStageId: fix.stage2Id, title: "Fix finish" }),
    }, fix.env);
    expect(reworkTask.status).toBe(201);
    expect((await submitCompletion()).status).toBe(409);
    const reworkTaskItem = await reworkTask.json<{ id: string }>();
    fix.mockDb.raw.prepare("UPDATE project_tasks SET status='COMPLETED' WHERE id=?").run(reworkTaskItem.id);
    const resubmission = await submitCompletion();
    expect(resubmission.status).toBe(201);
    const newSubmission = await resubmission.json<{ id: string }>();
    const adminReapproval = await app.request(`http://localhost/api/site/reviews/stages/${newSubmission.id}`, {
      method: "POST",
      headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE", remarks: "Rework reviewed", idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    expect(adminReapproval.status).toBe(200);
    const reapproval = await app.request(`http://localhost/api/site/reviews/stages/${newSubmission.id}`, {
      method: "POST",
      headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE", onBehalfOfClient: true, remarks: "Rework approved", idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    expect(reapproval.status).toBe(200);
    expect(await getClientStage()).toMatchObject({
      status: "COMPLETED", startedAt: expect.any(String), completedAt: "2026-11-05",
      approvedPhotos: expect.arrayContaining([expect.objectContaining({ fileName: "masonry_review.jpg" })]),
    });
    expect((await reopen(fix.adminHeaders)).status).toBe(409);
  });

  it("keeps multiple pending stage requests mapped to their own stage and workflow state", async () => {
    const fix = await setupFixture();
    fix.mockDb.raw.exec(`
      CREATE TABLE IF NOT EXISTS project_tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        project_stage_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT
      );
    `);
    const submissions = [
      { id: crypto.randomUUID(), stageId: fix.stage1Id, status: "AWAITING_APPROVAL", stageStatus: "AWAITING_ADMIN_APPROVAL" },
      { id: crypto.randomUUID(), stageId: fix.stage2Id, status: "AWAITING_CLIENT_APPROVAL", stageStatus: "AWAITING_CLIENT_APPROVAL" },
      { id: crypto.randomUUID(), stageId: fix.stage3Id, status: "AWAITING_CLIENT_APPROVAL", stageStatus: "AWAITING_CLIENT_APPROVAL" },
    ];

    for (const submission of submissions) {
      fix.mockDb.raw.prepare(
        `INSERT INTO stage_completion_submissions
          (id, project_id, project_stage_id, submitted_by, actual_completion_date, remarks, idempotency_key, status)
         VALUES (?, ?, ?, ?, '2026-11-05', 'Completion submitted for review', ?, ?)`,
      ).run(submission.id, fix.projectId, submission.stageId, fix.supervisorUserId, crypto.randomUUID(), submission.status);
      fix.mockDb.raw.prepare("UPDATE project_stages SET status=? WHERE id=?")
        .run(submission.stageStatus, submission.stageId);
    }

    const decide = (submissionId: string, decision: "APPROVE" | "REDO", onBehalfOfClient = false) =>
      app.request(`http://localhost/api/site/reviews/stages/${submissionId}`, {
        method: "POST",
        headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ decision, onBehalfOfClient, remarks: "Reviewed by administrator", idempotencyKey: crypto.randomUUID() }),
      }, fix.env);

    const firstSubmission = submissions[0]!;
    const secondSubmission = submissions[1]!;
    const thirdSubmission = submissions[2]!;
    const withdraw = () => app.request(
      `http://localhost/api/site/reviews/stages/${firstSubmission.id}/withdraw-client-approval`,
      { method: "POST", headers: fix.adminHeaders },
      fix.env,
    );

    // A withdrawal reopens the same submission for admin review. It must be
    // possible to send that submission to the client repeatedly without
    // creating a second active request or colliding with historic idempotency.
    expect((await decide(firstSubmission.id, "APPROVE")).status).toBe(200);
    expect((await withdraw()).status).toBe(200);
    const withdrawnClientApproval = await app.request(
      `http://localhost/api/site/reviews/stages/${firstSubmission.id}`,
      {
        method: "POST",
        headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "APPROVE", remarks: "Client approval", idempotencyKey: crypto.randomUUID() }),
      },
      fix.env,
    );
    expect(withdrawnClientApproval.status).toBe(409);
    expect((await decide(firstSubmission.id, "APPROVE")).status).toBe(200);
    expect((await withdraw()).status).toBe(200);
    expect((await decide(firstSubmission.id, "APPROVE")).status).toBe(200);
    expect((await decide(secondSubmission.id, "APPROVE", true)).status).toBe(200);
    expect((await decide(thirdSubmission.id, "REDO")).status).toBe(200);

    const clientApproved = await app.request(
      `http://localhost/api/site/reviews/stages/${firstSubmission.id}`,
      {
        method: "POST",
        headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "APPROVE", remarks: "Client approval", idempotencyKey: crypto.randomUUID() }),
      },
      fix.env,
    );
    expect(clientApproved.status).toBe(200);

    expect(fix.mockDb.raw.prepare("SELECT status FROM stage_completion_submissions WHERE id=?").get(firstSubmission.id))
      .toEqual({ status: "APPROVED" });
    expect(fix.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id=?").get(firstSubmission.stageId))
      .toEqual({ status: "COMPLETED" });
    expect(fix.mockDb.raw.prepare("SELECT COUNT(*) AS count FROM stage_completion_submissions WHERE project_stage_id=?").get(firstSubmission.stageId))
      .toEqual({ count: 1 });
    expect(fix.mockDb.raw.prepare("SELECT status FROM stage_completion_submissions WHERE id=?").get(secondSubmission.id))
      .toEqual({ status: "APPROVED" });
    expect(fix.mockDb.raw.prepare("SELECT status FROM stage_completion_submissions WHERE id=?").get(thirdSubmission.id))
      .toEqual({ status: "REDO_REQUIRED" });
  });

  it("8. Client rejection moves the stage to rework and preserves unpublished evidence and reason", async () => {
    const fix = await setupFixture();
    const form = new FormData();
    form.set("actualCompletionDate", "2026-11-05");
    form.set("remarks", "Masonry completion submitted for client review");
    form.set("idempotencyKey", crypto.randomUUID());
    form.set("evidence", new File([jpegBytes()], "client-review.jpg", { type: "image/jpeg" }));
    const submitted = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/submissions`,
      { method: "POST", headers: fix.supervisorHeaders, body: form },
      fix.env,
    );
    expect(submitted.status).toBe(201);
    const submission = await submitted.json<{ id: string }>();

    const adminApproved = await app.request(`http://localhost/api/site/reviews/stages/${submission.id}`, {
      method: "POST",
      headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE", remarks: "Admin quality approval", idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    expect(adminApproved.status).toBe(200);

    const toggleRework = fix.mockDb.raw.prepare(`UPDATE client_portal_permissions SET enabled=?
      WHERE permission_key='stage_redo_request' AND client_id=(SELECT client_id FROM project_clients WHERE project_id=? AND is_primary=1)`);
    toggleRework.run(0, fix.projectId);
    for (const decision of ["RETURN", "REDO"]) {
      const denied = await app.request(`http://localhost/api/site/reviews/stages/${submission.id}`, {
        method: "POST",
        headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ decision, remarks: "Review again", idempotencyKey: crypto.randomUUID() }),
      }, fix.env);
      expect(denied.status).toBe(403);
    }
    toggleRework.run(1, fix.projectId);

    const rejected = await app.request(`http://localhost/api/site/reviews/stages/${submission.id}`, {
      method: "POST",
      headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "RETURN", remarks: "Finish alignment must be corrected", idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    expect(rejected.status).toBe(200);

    expect(fix.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id=?").get(fix.stage2Id)).toMatchObject({ status: "REWORK" });
    expect(fix.mockDb.raw.prepare("SELECT status,return_reason FROM stage_completion_submissions WHERE id=?").get(submission.id)).toMatchObject({
      status: "RETURNED",
      return_reason: "Finish alignment must be corrected",
    });
    expect(fix.mockDb.raw.prepare("SELECT is_approved FROM stage_progress_photos WHERE submission_id=?").get(submission.id)).toMatchObject({ is_approved: 0 });
  });

  it("completes internally without a client request when stage approval is disabled", async () => {
    const fix = await setupFixture();
    fix.mockDb.raw.prepare(`UPDATE client_portal_permissions SET enabled=0
      WHERE client_id=(SELECT client_id FROM project_clients WHERE project_id=? AND is_primary=1)
        AND permission_key='stage_approval'`).run(fix.projectId);

    const form = new FormData();
    form.set("actualCompletionDate", "2026-11-05");
    form.set("remarks", "Internal-only completion");
    form.set("idempotencyKey", crypto.randomUUID());
    form.set("evidence", new File([jpegBytes()], "internal-only.jpg", { type: "image/jpeg" }));
    const submitted = await app.request(
      `http://localhost/api/site/stages/${fix.projectId}/${fix.stage2Id}/submissions`,
      { method: "POST", headers: fix.supervisorHeaders, body: form },
      fix.env,
    );
    expect(submitted.status).toBe(201);
    const submission = await submitted.json<{ id: string }>();

    const approved = await app.request(`http://localhost/api/site/reviews/stages/${submission.id}`, {
      method: "POST",
      headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE", remarks: "Internal approval", idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ status: "APPROVED" });
    expect(fix.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id=?").get(fix.stage2Id)).toEqual({ status: "COMPLETED" });
    expect(fix.mockDb.raw.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND type='STAGE_CLIENT_APPROVAL_REQUIRED'").get(fix.clientUserId)).toEqual({ count: 0 });

    const clientAttempt = await app.request(`http://localhost/api/site/reviews/stages/${submission.id}`, {
      method: "POST",
      headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE", remarks: "Not permitted", idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    expect(clientAttempt.status).toBe(403);
  });

  it("applies the dynamic policy to direct administrator stage completion", async () => {
    const enabled = await setupFixture();
    const complete = (fix: Awaited<ReturnType<typeof setupFixture>>) => app.request(
      `http://localhost/api/projects/${fix.projectId}/stages/${fix.stage1Id}/complete`,
      {
        method: "POST",
        headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ completionDate: "2026-11-05", notes: "Direct administrator completion", idempotencyKey: crypto.randomUUID() }),
      },
      fix.env,
    );

    const sentToClient = await complete(enabled);
    expect(sentToClient.status).toBe(200);
    expect(await sentToClient.json()).toMatchObject({ status: "AWAITING_CLIENT_APPROVAL" });
    expect(enabled.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id=?").get(enabled.stage1Id)).toEqual({ status: "AWAITING_CLIENT_APPROVAL" });

    const disabled = await setupFixture();
    disabled.mockDb.raw.prepare(`UPDATE client_portal_permissions SET enabled=0
      WHERE client_id=(SELECT client_id FROM project_clients WHERE project_id=? AND is_primary=1)
        AND permission_key='stage_approval'`).run(disabled.projectId);
    const completed = await complete(disabled);
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({ status: "COMPLETED" });
    expect(disabled.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id=?").get(disabled.stage1Id)).toEqual({ status: "COMPLETED" });
  });

  it("returns client-safe stage statuses, recorded dates, and full-stage task and working-day totals", async () => {
    const fix = await setupFixture();
    const { raw } = fix.mockDb;
    raw.exec(readFileSync(resolve(process.cwd(), "packages/database/migrations/0023_project_tasks_and_daily_updates.sql"), "utf8"));
    const insertTask = raw.prepare(
      "INSERT INTO project_tasks (id, project_id, project_stage_id, title, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const [title, status] of [["Formwork", "COMPLETED"], ["Reinforcement", "COMPLETED"], ["Inspection", "IN_PROGRESS"]] as const) {
      insertTask.run(crypto.randomUUID(), fix.projectId, fix.stage1Id, title, status, fix.adminUserId, "2026-11-02 04:00:00");
    }
    insertTask.run(crypto.randomUUID(), fix.projectId, fix.stage2Id, "Other stage task", "COMPLETED", fix.adminUserId, "2026-10-28 04:00:00");
    const employee = raw.prepare("SELECT id FROM employees WHERE user_id=?").get(fix.supervisorUserId) as { id: string };
    const insertUpdate = raw.prepare(
      `INSERT INTO daily_task_updates (id, project_id, project_stage_id, employee_id, employee_name, title, submission_date, created_by)
       VALUES (?, ?, ?, ?, 'Supervisor', 'Progress', ?, ?)`,
    );
    for (const day of ["2026-11-02", "2026-11-03", "2026-11-03", "2026-11-06"]) {
      insertUpdate.run(crypto.randomUUID(), fix.projectId, fix.stage1Id, employee.id, day, fix.supervisorUserId);
    }
    const submissionId = crypto.randomUUID();
    raw.prepare(
      `INSERT INTO stage_completion_submissions
       (id, project_id, project_stage_id, submitted_by, actual_completion_date, submitted_at, remarks, idempotency_key, status)
       VALUES (?, ?, ?, ?, '2026-11-05', '2026-11-05 06:30:00', 'Completion notes', ?, 'AWAITING_APPROVAL')`,
    ).run(submissionId, fix.projectId, fix.stage1Id, fix.supervisorUserId, crypto.randomUUID());
    const evidenceId = crypto.randomUUID();
    raw.prepare(
      `INSERT INTO stage_completion_evidence
       (id, submission_id, project_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by)
       VALUES (?, ?, ?, 'private-key', 'concrete.jpg', 'image/jpeg', 10, 'fixture-checksum', ?)`,
    ).run(evidenceId, submissionId, fix.projectId, fix.supervisorUserId);
    const getStages = async (headers = fix.clientHeaders) => {
      const response = await app.request(`/api/projects/${fix.projectId}`, { headers }, fix.env);
      expect(response.status).toBe(200);
      return (await response.json<any>()).stages;
    };
    const setStatus = (stageStatus: string, submissionStatus: string) => {
      raw.prepare("UPDATE project_stages SET status=? WHERE id=?").run(stageStatus, fix.stage1Id);
      raw.prepare("UPDATE stage_completion_submissions SET status=? WHERE id=?").run(submissionStatus, submissionId);
    };

    setStatus("AWAITING_ADMIN_APPROVAL", "AWAITING_APPROVAL");
    const [internal, historical, untouched] = await getStages();
    expect(internal).toMatchObject({
      status: "IN_PROGRESS", taskCount: 3, completedTaskCount: 2, workingDaysCount: 3,
      startedAt: "2026-11-02", completionRequestSubmittedAt: null, hasVisibleCompletionRequest: false,
    });
    expect(internal).not.toHaveProperty("pendingCompletionSubmission");
    expect(internal).not.toHaveProperty("latestCompletionSubmissionStatus");
    expect(internal).not.toHaveProperty("clientCompletionAttachments");
    expect(historical).toMatchObject({ status: "IN_PROGRESS", workingDaysCount: null, taskCount: 1 });
    expect(untouched).toMatchObject({ status: "NOT_STARTED", startedAt: null, workingDaysCount: 0, taskCount: 0, completedTaskCount: 0 });
    expect((await getStages(fix.adminHeaders))[0]).toMatchObject({
      status: "AWAITING_ADMIN_APPROVAL", pendingCompletionSubmission: { id: submissionId, status: "AWAITING_APPROVAL" },
    });

    setStatus("AWAITING_CLIENT_APPROVAL", "AWAITING_CLIENT_APPROVAL");
    const [approval] = await getStages();
    expect(approval).toMatchObject({
      status: "AWAITING_CLIENT_APPROVAL", workingDaysCount: 2,
      completionRequestSubmittedAt: "2026-11-05 06:30:00", hasVisibleCompletionRequest: true,
      pendingCompletionSubmission: { id: submissionId },
      clientCompletionAttachments: [{ id: evidenceId, fileName: "concrete.jpg" }],
    });
    expect(approval.clientCompletionAttachments[0]).not.toHaveProperty("r2Key");

    raw.prepare("UPDATE project_clients SET is_primary=0 WHERE project_id=?").run(fix.projectId);
    const [observer] = await getStages();
    expect(observer.status).toBe("IN_PROGRESS");
    expect(observer).not.toHaveProperty("pendingCompletionSubmission");
    raw.prepare("UPDATE project_clients SET is_primary=1 WHERE project_id=?").run(fix.projectId);

    setStatus("PENDING_REDO_REVIEW", "PENDING_REDO_REVIEW");
    const [redo] = await getStages();
    expect(redo).toMatchObject({ status: "IN_PROGRESS", clientCompletionAttachments: [{ id: evidenceId }] });
    expect(redo).not.toHaveProperty("pendingCompletionSubmission");

    setStatus("COMPLETED", "APPROVED");
    const [completed] = await getStages();
    expect(completed).toMatchObject({
      status: "COMPLETED", completionRequestSubmittedAt: "2026-11-05 06:30:00", completedSubmissionId: submissionId, workingDaysCount: 2,
    });
  });

  it("supports repeated client redo reviews and preserves their complete history", async () => {
    const fix = await setupFixture();
    fix.mockDb.raw.exec(`
      CREATE TABLE IF NOT EXISTS project_tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_stage_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT, assigned_employee_id TEXT, assigned_labour_id TEXT);
      CREATE TABLE IF NOT EXISTS daily_task_updates (project_id TEXT, project_stage_id TEXT, submission_date TEXT, employee_id TEXT);
      CREATE TABLE IF NOT EXISTS project_task_assignments (task_id TEXT, employee_id TEXT);
      CREATE TABLE IF NOT EXISTS project_task_labour_assignments (task_id TEXT, labour_id TEXT);
    `);
    const submission = { id: crypto.randomUUID() };
    fix.mockDb.raw.prepare(`INSERT INTO stage_completion_submissions
      (id,project_id,project_stage_id,submitted_by,actual_completion_date,remarks,idempotency_key,status,reviewed_by,reviewed_at,review_remarks)
      VALUES (?,?,?,?,?,?,?,'AWAITING_CLIENT_APPROVAL',?,CURRENT_TIMESTAMP,'Ready for client')`)
      .run(submission.id, fix.projectId, fix.stage1Id, fix.supervisorUserId, "2026-11-05", "Completion for repeated redo review", crypto.randomUUID(), fix.adminUserId);
    fix.mockDb.raw.prepare("UPDATE project_stages SET status='AWAITING_CLIENT_APPROVAL' WHERE id=?").run(fix.stage1Id);

    const requestRedo = (reason: string) => app.request(`http://localhost/api/site/reviews/stages/${submission.id}`, {
      method: "POST", headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "REDO", remarks: reason, idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    const decideRedo = (decision: "ACCEPT" | "REJECT", remarks: string) => app.request(`http://localhost/api/site/reviews/stages/${submission.id}/client-redo-decision`, {
      method: "POST", headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision, remarks, idempotencyKey: crypto.randomUUID() }),
    }, fix.env);

    expect((await requestRedo("First client reason")).status).toBe(200);
    expect((await decideRedo("REJECT", "First rejection note")).status).toBe(200);
    expect((await requestRedo("Second client reason")).status).toBe(200);
    expect((await decideRedo("REJECT", "Second rejection note")).status).toBe(200);
    expect((await requestRedo("Third client reason")).status).toBe(200);
    expect((await decideRedo("ACCEPT", "Accepted on third review")).status).toBe(200);

    expect(fix.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id=?").get(fix.stage1Id)).toEqual({ status: "IN_PROGRESS" });

    // Represents the authorized employee's next completion submission after
    // rework and its normal admin handoff to the client.
    const resubmissionId = crypto.randomUUID();
    fix.mockDb.raw.prepare(`INSERT INTO stage_completion_submissions
      (id,project_id,project_stage_id,submitted_by,actual_completion_date,remarks,idempotency_key,status,reviewed_by,reviewed_at,review_remarks)
      VALUES (?,?,?,?,?,?,?,'AWAITING_CLIENT_APPROVAL',?,CURRENT_TIMESTAMP,'Resubmission ready for client')`)
      .run(resubmissionId, fix.projectId, fix.stage1Id, fix.supervisorUserId, "2026-11-06", "Corrected completion", crypto.randomUUID(), fix.adminUserId);
    fix.mockDb.raw.prepare("UPDATE project_stages SET status='AWAITING_CLIENT_APPROVAL' WHERE id=?").run(fix.stage1Id);
    const clientApproval = await app.request(`http://localhost/api/site/reviews/stages/${resubmissionId}`, {
      method: "POST", headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE", remarks: "Approved after corrections", idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    expect(clientApproval.status).toBe(200);

    const details = await app.request(`http://localhost/api/site/stages/submissions/${resubmissionId}/details`, { headers: fix.adminHeaders }, fix.env);
    expect(details.status).toBe(200);
    expect((await details.json<any>()).redoHistory).toMatchObject([
      { requestNumber: 1, reason: "First client reason", decision: "REJECTED", decisionNotes: "First rejection note" },
      { requestNumber: 2, reason: "Second client reason", decision: "REJECTED", decisionNotes: "Second rejection note" },
      { requestNumber: 3, reason: "Third client reason", decision: "ACCEPTED", decisionNotes: "Accepted on third review" },
    ]);
    expect(fix.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id=?").get(fix.stage1Id)).toEqual({ status: "COMPLETED" });
  });

  it("allows approval again after a redo request is rejected on the same submission", async () => {
    const fix = await setupFixture();
    fix.mockDb.raw.exec(`
      CREATE TABLE IF NOT EXISTS project_tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_stage_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT, assigned_employee_id TEXT, assigned_labour_id TEXT);
      CREATE TABLE IF NOT EXISTS daily_task_updates (project_id TEXT, project_stage_id TEXT, submission_date TEXT, employee_id TEXT);
    `);
    const submissionId = crypto.randomUUID();
    fix.mockDb.raw.prepare(`INSERT INTO stage_completion_submissions
      (id,project_id,project_stage_id,submitted_by,actual_completion_date,remarks,idempotency_key,status,reviewed_by,reviewed_at,review_remarks)
      VALUES (?,?,?,?,?,?,?,'APPROVED',?,CURRENT_TIMESTAMP,'Previously approved')`)
      .run(submissionId, fix.projectId, fix.stage1Id, fix.supervisorUserId, "2026-11-05", "Previously approved completion", crypto.randomUUID(), fix.adminUserId);
    fix.mockDb.raw.prepare("UPDATE project_stages SET status='COMPLETED' WHERE id=?").run(fix.stage1Id);
    fix.mockDb.raw.prepare("INSERT INTO stage_completion_records (submission_id,project_id,completed_by,completion_source) VALUES (?,?,?,'CLIENT')")
      .run(submissionId, fix.projectId, fix.clientUserId);
    fix.mockDb.raw.prepare("INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,?,?,?)")
      .run(crypto.randomUUID(), "DECIDE_STAGE_COMPLETION", fix.clientUserId, submissionId);

    const requestRedo = await app.request(`http://localhost/api/site/reviews/stages/${submissionId}`, {
      method: "POST", headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "REDO", remarks: "Needs another review", idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    expect(requestRedo.status).toBe(200);
    const rejectRedo = await app.request(`http://localhost/api/site/reviews/stages/${submissionId}/client-redo-decision`, {
      method: "POST", headers: { ...fix.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "REJECT", remarks: "Keep the completed work", idempotencyKey: crypto.randomUUID() }),
    }, fix.env);
    expect(rejectRedo.status).toBe(200);

    const approvalKey = crypto.randomUUID();
    const approval = await app.request(`http://localhost/api/site/reviews/stages/${submissionId}`, {
      method: "POST", headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE", remarks: "Approved again", idempotencyKey: approvalKey }),
    }, fix.env);
    expect(approval.status).toBe(200);
    expect(fix.mockDb.raw.prepare("SELECT status FROM stage_completion_submissions WHERE id=?").get(submissionId)).toEqual({ status: "APPROVED" });
    expect(fix.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id=?").get(fix.stage1Id)).toEqual({ status: "COMPLETED" });
    expect(fix.mockDb.raw.prepare("SELECT COUNT(*) count FROM stage_completion_records WHERE submission_id=?").get(submissionId)).toEqual({ count: 1 });

    const duplicate = await app.request(`http://localhost/api/site/reviews/stages/${submissionId}`, {
      method: "POST", headers: { ...fix.clientHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "APPROVE", remarks: "Approved again", idempotencyKey: approvalKey }),
    }, fix.env);
    expect(duplicate.status).toBe(409);
  });
});
