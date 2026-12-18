import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";

function createMockR2() {
  const store = new Map<string, { body: Uint8Array; metadata: any }>();
  return {
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: item.body,
        httpMetadata: item.metadata?.httpMetadata || {},
        customMetadata: item.metadata?.customMetadata || {},
        writeHttpMetadata(headers: Headers) {
          if (item.metadata?.httpMetadata?.contentType) {
            headers.set("content-type", item.metadata.httpMetadata.contentType);
          }
        },
      };
    },
    async put(key: string, body: any, options: any) {
      let bytes: Uint8Array;
      if (body instanceof Uint8Array) bytes = body;
      else if (typeof body === "string") bytes = new TextEncoder().encode(body);
      else if (body?.arrayBuffer) bytes = new Uint8Array(await body.arrayBuffer());
      else bytes = new Uint8Array();
      store.set(key, { body: bytes, metadata: options });
      return { key };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

interface MockPreparedStatement {
  _query: string;
  _bindings: any[];
  bind(...values: any[]): MockPreparedStatement;
  first<T = any>(colName?: string): Promise<T | null>;
  all<T = any>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta: { changes: number } }>;
}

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
    "0022_construction_stage_progress_evidence.sql",
    "0023_project_tasks_and_daily_updates.sql",
    "0056_user_address.sql",
    "0057_user_profile_details_and_documents.sql",
    "0069_remove_internal_project_approval.sql",
    "0050_client_portal_permissions.sql",
    "0051_dynamic_project_approval.sql",
    "0052_project_activation_guard.sql",
    "0053_project_internal_approval_default.sql",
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
    prepare(query: string): MockPreparedStatement {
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
        async run(): Promise<{ success: boolean; meta: { changes: number } }> {
          const stmt = db.prepare(this._query);
          const info = stmt.run(...this._bindings);
          return { success: true, meta: { changes: Number(info.changes) } };
        },
      };
    },
    async batch(statements: any[]) {
      db.exec("BEGIN TRANSACTION;");
      try {
        const results = [];
        for (const s of statements) {
          const stmt = db.prepare(s._query);
          const info = stmt.run(...s._bindings);
          results.push({ success: true, meta: { changes: Number(info.changes) } });
        }
        db.exec("COMMIT;");
        return results;
      } catch (err) {
        db.exec("ROLLBACK;");
        throw err;
      }
    },
    async exec(query: string) {
      db.exec(query);
      return { count: 1, duration: 0 };
    },
  };
}

function createTestEnv() {
  const mockDb = createMockD1();
  const mockDocuments = createMockR2();
  const mockImages = createMockR2();
  return {
    DB: mockDb as unknown as (D1Database & { raw: DatabaseSync }),
    DOCUMENTS: mockDocuments as any,
    IMAGES: mockImages as any,
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
    BOOTSTRAP_ADMIN_EMAIL: "admin@local.test",
    BOOTSTRAP_ADMIN_PASSWORD: "Admin-Bootstrap-2026!",
  };
}

function parseCookie(cookieHeader: string | null): string {
  if (!cookieHeader) return "";
  const match = cookieHeader.match(/tavattam_session=([^;]+)/);
  return match ? match[1]! : "";
}

async function loginHelper(
  env: any,
  identifier: string,
  password: string,
  portal?: "ADMIN" | "EMPLOYEE" | "CLIENT",
) {
  const res = await requestFixtureLogin(app, env, { identifier, password, portal });
  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json =
    res.status === 200
      ? ((await res.json()) as { csrfToken: string })
      : null;
  return {
    status: res.status,
    res,
    cookie,
    csrfToken: json?.csrfToken ?? "",
  };
}

describe("PHASE 5: Document Approval and Payment Interaction Permissions", () => {
  async function setupPhase5Fixture() {
    const env = createTestEnv();

    // 1. Bootstrap Admin
    await requireFixtureStatus(await app.request(
      "http://localhost/api/auth/bootstrap",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "admin@local.test",
          password: "Admin-Bootstrap-2026!",
        }),
      },
      env,
    ), 201, "bootstrap");

    const bLogin = await loginHelper(
      env,
      "admin@local.test",
      "Admin-Bootstrap-2026!",
      "ADMIN",
    );

    await app.request(
      "http://localhost/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${bLogin.cookie}`,
          "X-CSRF-Token": bLogin.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: "Admin-Bootstrap-2026!",
          newPassword: "Admin-Permanent-2026!",
        }),
      },
      env,
    );

    const adminLogin = await loginHelper(
      env,
      "admin@local.test",
      "Admin-Permanent-2026!",
      "ADMIN",
    );

    // 2. Create Project Type & Stage Template
    const ptRes = await app.request("http://localhost/api/admin/project-types", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${adminLogin.cookie}`,
        "X-CSRF-Token": adminLogin.csrfToken,
      },
      body: JSON.stringify({ name: "Residential P5", code: "RES_P5", description: "Phase 5 testing" }),
    }, env);
    const pt = await ptRes.json<any>();

    const stageRes = await app.request(
      "http://localhost/api/admin/stage-templates",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminLogin.cookie}`,
          "X-CSRF-Token": adminLogin.csrfToken,
        },
        body: JSON.stringify({
          name: "Civil Structure",
          description: "Structure work",
          defaultOrder: 1,
        }),
      },
      env,
    );
    const stage = await stageRes.json<any>();

    // 3. Create Civil Engineer User & Employee
    const empRes = await app.request(
      "http://localhost/api/admin/users",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminLogin.cookie}`,
          "X-CSRF-Token": adminLogin.csrfToken,
        },
        body: JSON.stringify({
          salaryPaise: 100000,
          fullName: "Engineer Ramesh",
          email: "engineer@local.test",
          role: "CIVIL_ENGINEER",
          contactNumber: "9876543210",
          designation: "Civil Engineer",
          joiningDate: "2026-01-01",
          password: "Engineer-Pass-2026!",
        }),
      },
      env,
    );
    const empData = await empRes.json<any>();

    const ceLogin = await loginHelper(
      env,
      "engineer@local.test",
      "Engineer-Pass-2026!",
      "EMPLOYEE",
    );

    // 4. Create Project with Primary Client Alice
    const projRes = await app.request(
      "http://localhost/api/projects",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminLogin.cookie}`,
          "X-CSRF-Token": adminLogin.csrfToken,
        },
        body: JSON.stringify({
          name: "Phase 5 Residency",
          description: "Testing phase 5 permissions",
          projectType: "RESIDENTIAL",
          projectTypeId: pt.id,
          address: "10 Residency Road, Bangalore",
          siteLatitude: 12.9716,
          siteLongitude: 77.5946,
          agreedValuePaise: 10000000,
          expectedStartDate: "2026-11-01",
          expectedCompletionDate: "2027-11-01",
          departmentIds: [],
          stageTemplateIds: [stage.id],
          assignments: [{ employeeId: empData.employeeId, role: "CIVIL_ENGINEER" }],
          client: {
            fullName: "Alice Client",
            email: "alice@local.test",
            contactNumber: "9123456789",
            temporaryPassword: "Client-Pass-2026!",
          },
        }),
      },
      env,
    );
    const projData = await projRes.json<any>();
    const projectId = projData.id;

    // Set project status to IN_PROGRESS and approved
    env.DB.raw.prepare(`
      UPDATE projects
      SET status = 'IN_PROGRESS', internal_approved_at = CURRENT_TIMESTAMP, approved_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(projectId);

    // Get Client A ids
    const clientARow = await env.DB.prepare(
      "SELECT id clientId, user_id userId FROM clients WHERE email = 'alice@local.test'",
    ).first<{ clientId: string; userId: string }>();
    const clientAId = clientARow!.clientId;
    const clientAUserId = clientARow!.userId;

    const clientALogin = await loginHelper(
      env,
      "alice@local.test",
      "Client-Pass-2026!",
      "CLIENT",
    );

    // 5. Create Secondary Client Bob
    const bobRes = await app.request(
      "http://localhost/api/admin/clients",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminLogin.cookie}`,
          "X-CSRF-Token": adminLogin.csrfToken,
        },
        body: JSON.stringify({
          fullName: "Bob Client",
          email: "bob@local.test",
          contactNumber: "9123456780",
          password: "Client-Pass-2026!",
        }),
      },
      env,
    );
    const bobData = await bobRes.json<any>();
    const clientBId = bobData.clientId;
    const clientBUserId = bobData.id;

    // Attach Client B to the project as secondary client (is_primary = 0)
    env.DB.raw.prepare(
      "INSERT INTO project_clients (project_id, client_id, is_primary) VALUES (?, ?, 0)",
    ).run(projectId, clientBId);

    const clientBLogin = await loginHelper(
      env,
      "bob@local.test",
      "Client-Pass-2026!",
      "CLIENT",
    );

    // 6. Create Document & Version
    const adminUser = await env.DB.prepare("SELECT id FROM users WHERE email='admin@local.test'").first<{ id: string }>();
    const docId = crypto.randomUUID();
    const docVerId = crypto.randomUUID();
    const fileR2Key = "documents/test-drawing.pdf";
    await env.DOCUMENTS.put(fileR2Key, "sample drawing file content", {
      httpMetadata: { contentType: "application/pdf" },
    });
    env.DB.raw.exec(`
      INSERT INTO project_documents (id, project_id, title, category, created_by)
      VALUES ('${docId}', '${projectId}', 'Ground Floor Architectural Plan', 'ARCHITECTURAL_DRAWING', '${adminUser!.id}');
      INSERT INTO document_versions (id, document_id, version, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by)
      VALUES ('${docVerId}', '${docId}', 1, '${fileR2Key}', 'ground_floor_plan.pdf', 'application/pdf', 28, 'chk-12345', '${adminUser!.id}');
    `);

    return {
      env,
      adminLogin,
      ceLogin,
      clientALogin,
      clientBLogin,
      projectId,
      docId,
      docVerId,
      clientAId,
      clientBId,
      clientAUserId,
      clientBUserId,
      ceUserId: empData.id,
    };
  }

  type DocumentFixture = Awaited<ReturnType<typeof setupPhase5Fixture>>;

  function documentRequest(fix: DocumentFixture, actor: DocumentFixture["adminLogin"], suffix: string, body?: object) {
    return app.request(`http://localhost/api/projects/${fix.projectId}${suffix}`, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${actor.cookie}`,
        "X-CSRF-Token": actor.csrfToken,
      },
      body: body && JSON.stringify(body),
    }, fix.env);
  }

  async function expectClientDocumentDenied(response: Response) {
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CLIENT_PORTAL_PERMISSION_DENIED" } });
  }

  describe("1. Document review stays internal", () => {
    it("routes a document to the internal reviewer even with historical client approval enabled", async () => {
      const fix = await setupPhase5Fixture();
      fix.env.DB.raw.prepare(`UPDATE client_portal_permissions SET enabled = 1
        WHERE client_id = ? AND permission_key = 'document_drawing_approval'`).run(fix.clientAId);

      const created = await documentRequest(fix, fix.adminLogin, "/approvals", {
        documentVersionId: fix.docVerId,
        type: "DOCUMENT_APPROVAL",
        notes: "Review drawing",
        assignedApproverId: null,
      });
      expect(created.status).toBe(201);
      const { id } = await created.json<{ id: string }>();
      const db = fix.env.DB.raw;
      expect(db.prepare("SELECT assigned_approver_id, status FROM approval_requests WHERE id = ?").get(id))
        .toEqual({ assigned_approver_id: fix.ceUserId, status: "PENDING" });
      expect(db.prepare("SELECT id FROM notifications WHERE project_id = ? AND type = 'DOCUMENT_CLIENT_APPROVAL_REQUIRED'").all(fix.projectId))
        .toEqual([]);

      await expectClientDocumentDenied(await documentRequest(fix, fix.clientALogin, `/approvals/${id}/decision`, {
        status: "APPROVED", notes: "Client direct call", idempotencyKey: crypto.randomUUID(),
      }));
      expect(db.prepare("SELECT status, decided_by FROM approval_requests WHERE id = ?").get(id))
        .toEqual({ status: "PENDING", decided_by: null });
    });

    it("when disabled: routes to internal review without client notification, and client direct decision is rejected with 403", async () => {
      const fix = await setupPhase5Fixture();

      // Disable document_drawing_approval for Client A
      fix.env.DB.raw.exec(`
        UPDATE client_portal_permissions
        SET enabled = 0
        WHERE client_id = '${fix.clientAId}' AND permission_key = 'document_drawing_approval';
      `);

      // Admin requests approval
      const createRes = await app.request(
        `http://localhost/api/projects/${fix.projectId}/approvals`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `tavattam_session=${fix.adminLogin.cookie}`,
            "X-CSRF-Token": fix.adminLogin.csrfToken,
          },
          body: JSON.stringify({
            documentVersionId: fix.docVerId,
            type: "DOCUMENT_APPROVAL",
            notes: "Internal engineering review required",
            assignedApproverId: null,
          }),
        },
        fix.env,
      );
      expect(createRes.status).toBe(201);
      const approvalData = (await createRes.json()) as { id: string; status: string };

      // Verify approval request was assigned internally (to the Civil Engineer)
      const ar = await fix.env.DB.prepare(
        "SELECT assigned_approver_id FROM approval_requests WHERE id = ?",
      ).bind(approvalData.id).first<{ assigned_approver_id: string }>();
      expect(ar?.assigned_approver_id).toBe(fix.ceUserId);

      // Verify NO client notification was created
      const clientNotif = await fix.env.DB.prepare(
        "SELECT id FROM notifications WHERE user_id = ? AND type = 'DOCUMENT_CLIENT_APPROVAL_REQUIRED'",
      ).bind(fix.clientAUserId).first();
      expect(clientNotif).toBeNull();

      // Verify request is NOT in client-approvals
      const clientApprovalsRes = await app.request(
        "http://localhost/api/projects/client-approvals",
        {
          headers: {
            Cookie: `tavattam_session=${fix.clientALogin.cookie}`,
          },
        },
        fix.env,
      );
      const clientApprovals = (await clientApprovalsRes.json()) as { items: any[] };
      expect(clientApprovals.items.some((i) => i.id === approvalData.id)).toBe(false);

      // If client attempts direct decision, it is rejected with 403 CLIENT_PORTAL_PERMISSION_DENIED
      const directDecisionRes = await app.request(
        `http://localhost/api/projects/${fix.projectId}/approvals/${approvalData.id}/decision`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `tavattam_session=${fix.clientALogin.cookie}`,
            "X-CSRF-Token": fix.clientALogin.csrfToken,
          },
          body: JSON.stringify({
            status: "APPROVED",
            notes: "Trying to approve directly",
            idempotencyKey: crypto.randomUUID(),
          }),
        },
        fix.env,
      );
      expect(directDecisionRes.status).toBe(403);
      const err = (await directDecisionRes.json()) as { error?: { code?: string } };
      expect(["CLIENT_PORTAL_PERMISSION_DENIED", "APPROVAL_FORBIDDEN"]).toContain(err.error?.code);

      // Internal user (Civil Engineer) CAN decide the approval
      const ceDecisionRes = await app.request(
        `http://localhost/api/projects/${fix.projectId}/approvals/${approvalData.id}/decision`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `tavattam_session=${fix.ceLogin.cookie}`,
            "X-CSRF-Token": fix.ceLogin.csrfToken,
          },
          body: JSON.stringify({
            status: "APPROVED",
            notes: "Internal review approved by site engineer",
            idempotencyKey: crypto.randomUUID(),
          }),
        },
        fix.env,
      );
      expect(ceDecisionRes.status).toBe(200);
    });
  });

  // --------------------------------------------------------------------------
  // Requirement 2: Document Change Requests
  // --------------------------------------------------------------------------
  describe("2. Document change requests", () => {
    it.each([1, 0])("denies client change requests with the historical permission set to %i", async (enabled) => {
      const fix = await setupPhase5Fixture();
      fix.env.DB.raw.prepare(`UPDATE client_portal_permissions SET enabled = ?
        WHERE client_id = ? AND permission_key = 'request_document_changes'`).run(enabled, fix.clientAId);
      const count = () => fix.env.DB.raw.prepare("SELECT count(*) AS count FROM approval_requests WHERE project_id = ?").get(fix.projectId);
      const before = count();
      await expectClientDocumentDenied(await documentRequest(fix, fix.clientALogin, "/approvals", {
        documentVersionId: fix.docVerId, type: "CHANGE_REQUEST", notes: "Change the doorway",
        assignedApproverId: fix.ceUserId,
      }));
      expect(count()).toEqual(before);
    });
  });

  describe("3. Internal document visibility and downloads", () => {
    it("keeps document metadata private with the legacy client permission enabled", async () => {
      const fix = await setupPhase5Fixture();
      fix.env.DB.raw.prepare(`UPDATE client_portal_permissions SET enabled = 1
        WHERE client_id = ? AND permission_key = 'documents_drawings'`).run(fix.clientAId);
      await expectClientDocumentDenied(await documentRequest(fix, fix.clientALogin, "/documents"));
      const admin = await documentRequest(fix, fix.adminLogin, "/documents");
      expect(admin.status).toBe(200);
      expect(await admin.json()).toMatchObject({ items: [{ id: fix.docId, versionId: fix.docVerId }] });
    });

    it("denies direct client attachment downloads and allows authorized internal downloads", async () => {
      const fix = await setupPhase5Fixture();
      fix.env.DB.raw.prepare(`UPDATE client_portal_permissions SET enabled = 1
        WHERE client_id = ? AND permission_key IN ('documents_drawings','download_documents')`).run(fix.clientAId);
      const path = `/documents/${fix.docId}/download`;
      await expectClientDocumentDenied(await documentRequest(fix, fix.clientALogin, path));
      const admin = await documentRequest(fix, fix.adminLogin, path);
      expect(admin.status).toBe(200);
      expect(admin.headers.get("Cache-Control")).toBe("private, no-store");
      expect(admin.headers.get("Content-Disposition")).toContain("ground_floor_plan.pdf");
      expect((await admin.arrayBuffer()).byteLength).toBeGreaterThan(0);
    });
  });

  describe("4 & 5. Payment Permission Enforcement and Workflow", () => {
    it("when make_payments_submit_proof is disabled: rejects payment submissions and proof uploads", async () => {
      const fix = await setupPhase5Fixture();

      fix.env.DB.raw.exec(`
        UPDATE client_portal_permissions
        SET enabled = 0
        WHERE client_id = '${fix.clientAId}' AND permission_key = 'make_payments_submit_proof';
      `);

      // 1. POST /api/projects/:projectId/payments
      const payRes = await app.request(
        `http://localhost/api/projects/${fix.projectId}/payments`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `tavattam_session=${fix.clientALogin.cookie}`,
            "X-CSRF-Token": fix.clientALogin.csrfToken,
          },
          body: JSON.stringify({
            amountPaise: 5000000,
            paymentDate: "2026-11-29",
            paymentMode: "BANK_TRANSFER",
            transactionReference: "REF-UNAUTH-01",
            intendedRecipientType: "COMPANY",
          }),
        },
        fix.env,
      );
      expect(payRes.status).toBe(403);
      const payErr = (await payRes.json()) as { error?: { code?: string; details?: { permission?: string } } };
      expect(payErr.error?.code).toBe("CLIENT_PORTAL_PERMISSION_DENIED");
      expect(payErr.error?.details?.permission).toBe("make_payments_submit_proof");

      // 2. POST /api/projects/:projectId/payments/proof
      const formData = new FormData();
      formData.append(
        "file",
        new File(["dummy receipt data"], "receipt.png", { type: "image/png" }),
      );
      const proofRes = await app.request(
        `http://localhost/api/projects/${fix.projectId}/payments/proof`,
        {
          method: "POST",
          headers: {
            Cookie: `tavattam_session=${fix.clientALogin.cookie}`,
            "X-CSRF-Token": fix.clientALogin.csrfToken,
          },
          body: formData,
        },
        fix.env,
      );
      expect(proofRes.status).toBe(403);
      const proofErr = (await proofRes.json()) as { error?: { code?: string; details?: { permission?: string } } };
      expect(proofErr.error?.code).toBe("CLIENT_PORTAL_PERMISSION_DENIED");
      expect(proofErr.error?.details?.permission).toBe("make_payments_submit_proof");

      // 3. POST /api/payments/transactions
      const txRes = await app.request(
        "http://localhost/api/payments/transactions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `tavattam_session=${fix.clientALogin.cookie}`,
            "X-CSRF-Token": fix.clientALogin.csrfToken,
          },
          body: JSON.stringify({
            projectId: fix.projectId,
            recipientUserId: fix.ceUserId,
            amountPaise: 2500000,
            paymentMethod: "BANK_TRANSFER",
            transactionReference: "TX-UNAUTH-02",
            paymentDate: "2026-11-29",
            notes: "Test transaction",
          }),
        },
        fix.env,
      );
      expect(txRes.status).toBe(403);
      const txErr = (await txRes.json()) as { error?: { code?: string; details?: { permission?: string } } };
      expect(txErr.error?.code).toBe("CLIENT_PORTAL_PERMISSION_DENIED");
      expect(txErr.error?.details?.permission).toBe("make_payments_submit_proof");

      // 4. POST /api/payments/proof
      const payProofRes = await app.request(
        `http://localhost/api/payments/proof?projectId=${fix.projectId}`,
        {
          method: "POST",
          headers: {
            Cookie: `tavattam_session=${fix.clientALogin.cookie}`,
            "X-CSRF-Token": fix.clientALogin.csrfToken,
          },
          body: formData,
        },
        fix.env,
      );
      expect(payProofRes.status).toBe(403);
      const payProofErr = (await payProofRes.json()) as { error?: { code?: string } };
      expect(payProofErr.error?.code).toBe("CLIENT_PORTAL_PERMISSION_DENIED");
    });

    it("when view_payment_requests is disabled: hides requests from client and suppresses client notifications", async () => {
      const fix = await setupPhase5Fixture();

      fix.env.DB.raw.prepare(`UPDATE client_portal_permissions SET enabled = 1
        WHERE client_id = ? AND permission_key = 'project_details'`).run(fix.clientAId);
      // Disable view_payment_requests for Client A
      fix.env.DB.raw.exec(`
        UPDATE client_portal_permissions
        SET enabled = 0
        WHERE client_id = '${fix.clientAId}' AND permission_key = 'view_payment_requests';
      `);

      // Admin creates payment request
      const createReqRes = await app.request(
        `http://localhost/api/projects/${fix.projectId}/payment-requests`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `tavattam_session=${fix.adminLogin.cookie}`,
            "X-CSRF-Token": fix.adminLogin.csrfToken,
          },
          body: JSON.stringify({
            targetRole: "CLIENT",
            amountPaise: 1500000,
            purpose: "Foundation milestone payment request",
            description: "Stage 1 payment",
          }),
        },
        fix.env,
      );
      expect(createReqRes.status).toBe(201);
      const reqData = (await createReqRes.json()) as { id: string };

      // Verify NO client notification was created for Client A
      const notif = await fix.env.DB.prepare(
        "SELECT id FROM notifications WHERE user_id = ? AND type = 'PAYMENT_REQUEST_CREATED'",
      ).bind(fix.clientAUserId).first();
      expect(notif).toBeNull();

      // Client requests list returns empty
      const clientRequestsRes = await app.request(
        "http://localhost/api/payments/requests",
        {
          headers: {
            Cookie: `tavattam_session=${fix.clientALogin.cookie}`,
          },
        },
        fix.env,
      );
      expect(clientRequestsRes.status).toBe(200);
      const clientReqs = (await clientRequestsRes.json()) as { items: any[] };
      expect(clientReqs.items).toEqual([]);

      // Client project detail returns paymentRequests: []
      const projectDetailRes = await app.request(
        `http://localhost/api/projects/${fix.projectId}`,
        {
          headers: {
            Cookie: `tavattam_session=${fix.clientALogin.cookie}`,
          },
        },
        fix.env,
      );
      expect(projectDetailRes.status).toBe(200);
      const projDetail = (await projectDetailRes.json()) as { paymentRequests?: any[] };
      expect(projDetail.paymentRequests).toEqual([]);

      // But Admin CAN see the payment request on project detail
      const adminProjRes = await app.request(
        `http://localhost/api/projects/${fix.projectId}`,
        {
          headers: {
            Cookie: `tavattam_session=${fix.adminLogin.cookie}`,
          },
        },
        fix.env,
      );
      const adminDetail = (await adminProjRes.json()) as { paymentRequests?: any[] };
      expect(adminDetail.paymentRequests?.some((r) => r.id === reqData.id)).toBe(true);
    });

    it("preserves internal user payment recording and verification workflow", async () => {
      const fix = await setupPhase5Fixture();

      // Admin records an internal transaction directly
      const adminTxRes = await app.request(
        "http://localhost/api/payments/record",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `tavattam_session=${fix.adminLogin.cookie}`,
            "X-CSRF-Token": fix.adminLogin.csrfToken,
          },
          body: JSON.stringify({
            paymentType: "MONEY_RECEIVED",
            projectId: fix.projectId,
            partnerUserId: fix.clientAUserId,
            amountPaise: 2000000,
            paymentMethod: "BANK_TRANSFER",
            paymentDate: "2026-11-29",
            transactionReference: "ADM-VERIFY-01",
            notes: "Direct verified payment by admin",
          }),
        },
        fix.env,
      );
      expect(adminTxRes.status).toBe(201);
      const tx = (await adminTxRes.json()) as { transaction?: { id: string } };
      expect(tx.transaction?.id).toBeTruthy();
    });
  });

  // --------------------------------------------------------------------------
  // Requirement 7: Multiple-Client Projects
  // --------------------------------------------------------------------------
  describe("7. Multiple-Client Projects", () => {
    it("keeps historical client-assigned document approvals private and unchanged", async () => {
      const fix = await setupPhase5Fixture();
      const db = fix.env.DB.raw;
      const id = crypto.randomUUID();
      const adminId = db.prepare("SELECT id FROM users WHERE role = 'SUPER_ADMIN'").get() as { id: string };
      db.prepare(`INSERT INTO approval_requests
        (id, project_id, document_version_id, type, requested_by, assigned_approver_id)
        VALUES (?, ?, ?, 'DOCUMENT_APPROVAL', ?, ?)`).run(id, fix.projectId, fix.docVerId, adminId.id, fix.clientAUserId);

      for (const client of [fix.clientALogin, fix.clientBLogin]) {
        const list = await app.request("http://localhost/api/projects/client-approvals", {
          headers: { Cookie: `tavattam_session=${client.cookie}` },
        }, fix.env);
        expect(list.status).toBe(200);
        expect((await list.json<{ items: { id: string }[] }>()).items).not.toContainEqual(expect.objectContaining({ id }));
        await expectClientDocumentDenied(await documentRequest(fix, client, `/approvals/${id}/decision`, {
          status: "APPROVED", notes: "Client direct call", idempotencyKey: crypto.randomUUID(),
        }));
      }
      expect(db.prepare("SELECT status, assigned_approver_id, decided_by FROM approval_requests WHERE id = ?").get(id))
        .toEqual({ status: "PENDING", assigned_approver_id: fix.clientAUserId, decided_by: null });
    });
  });
});
