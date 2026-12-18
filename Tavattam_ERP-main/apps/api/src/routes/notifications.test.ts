import { requestFixtureLogin } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import { hashPassword } from "../lib/crypto";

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

describe("Centralized Notification System Tests", () => {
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
    const clientUserId = crypto.randomUUID();
    const otherClientUserId = crypto.randomUUID();
    const employeeUserId = crypto.randomUUID();
    const otherEmployeeUserId = crypto.randomUUID();

    const clientId = crypto.randomUUID();
    const otherClientId = crypto.randomUUID();
    const employeeId = crypto.randomUUID();
    const otherEmployeeId = crypto.randomUUID();

    const projectId = crypto.randomUUID();
    const otherProjectId = crypto.randomUUID();
    const stageId = crypto.randomUUID();

    const passwordHash = await hashPassword("Password123!");

    // Users
    mockDb.raw.exec(`
      INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
      VALUES
        ('${adminUserId}', 'admin@test.com', '${passwordHash}', 'SUPER_ADMIN', 'Super Admin', 1, 0),
        ('${clientUserId}', 'client@test.com', '${passwordHash}', 'CLIENT', 'Alice Client', 1, 0),
        ('${otherClientUserId}', 'otherclient@test.com', '${passwordHash}', 'CLIENT', 'Bob Client', 1, 0),
        ('${employeeUserId}', 'emp@test.com', '${passwordHash}', 'EMPLOYEE', 'John Employee', 1, 0),
        ('${otherEmployeeUserId}', 'otheremp@test.com', '${passwordHash}', 'EMPLOYEE', 'Other Employee', 1, 0);
    `);

    // Clients
    mockDb.raw.exec(`
      INSERT INTO clients (id, user_id, client_code, full_name, email, contact_number)
      VALUES
        ('${clientId}', '${clientUserId}', 'CL-001', 'Alice Client', 'client@test.com', '9876543210'),
        ('${otherClientId}', '${otherClientUserId}', 'CL-002', 'Bob Client', 'otherclient@test.com', '9876543211');
    `);

    // Employees
    mockDb.raw.exec(`
      INSERT INTO employees (id, user_id, employee_code, full_name, designation, email, contact_number, joining_date, employment_status)
      VALUES
        ('${employeeId}', '${employeeUserId}', 'EMP-001', 'John Employee', 'Site Engineer', 'emp@test.com', '9876543212', '2026-01-01', 'ACTIVE'),
        ('${otherEmployeeId}', '${otherEmployeeUserId}', 'EMP-002', 'Other Employee', 'Technician', 'otheremp@test.com', '9876543213', '2026-01-01', 'ACTIVE');
    `);

    // Projects
    mockDb.raw.exec(`
      INSERT INTO projects (id, project_code, name, description, project_type, address, agreed_value_paise, status, created_by)
      VALUES
        ('${projectId}', 'PRJ-ALPHA', 'Alpha Villa', 'Villa project', 'RESIDENTIAL', 'Goa', 100000000, 'ACTIVE', '${adminUserId}'),
        ('${otherProjectId}', 'PRJ-BETA', 'Beta Tower', 'Tower project', 'COMMERCIAL', 'Pune', 200000000, 'ACTIVE', '${adminUserId}');
    `);

    // Map client to Alpha Villa
    mockDb.raw.exec(`
      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES ('${projectId}', '${clientId}', 1);
    `);

    // Map other client to Beta Tower
    mockDb.raw.exec(`
      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES ('${otherProjectId}', '${otherClientId}', 1);
    `);

    // Stages
    mockDb.raw.exec(`
      INSERT INTO project_stages (id, project_id, name_snapshot, sequence, status)
      VALUES ('${stageId}', '${projectId}', 'Foundation Work', 1, 'ACTIVE');
    `);
    const stageTemplateId = crypto.randomUUID();
    mockDb.raw.prepare("INSERT INTO stage_templates (id, name, default_order, is_active) VALUES (?, 'Fixture Foundation', 1, 1)")
      .run(stageTemplateId);
    mockDb.raw.prepare("UPDATE project_stages SET stage_template_id=? WHERE id=?").run(stageTemplateId, stageId);
    mockDb.raw.prepare("INSERT INTO employee_stage_assignments (id, employee_id, stage_template_id) VALUES (?, ?, ?)")
      .run(crypto.randomUUID(), employeeId, stageTemplateId);

    // Permissions
    mockDb.raw.exec(`
      INSERT INTO user_module_permissions (id, user_id, module_id)
      VALUES
        ('${crypto.randomUUID()}', '${employeeUserId}', 'projects'),
        ('${crypto.randomUUID()}', '${employeeUserId}', 'update_task'),
        ('${crypto.randomUUID()}', '${otherEmployeeUserId}', 'projects');
    `);

    async function login(email: string) {
      const res = await requestFixtureLogin(app, env, { email, password: "Password123!" });
      const cookie = res.headers.get("set-cookie") ?? "";
      const match = cookie.match(/tavattam_session=([^;]+)/);
      const sessionCookie = match ? match[1] : "";
      const body = (await res.json()) as any;
      return {
        cookie: sessionCookie,
        csrfToken: body.csrfToken,
        user: body.user,
      };
    }

    return {
      mockDb,
      env,
      adminUserId,
      clientUserId,
      otherClientUserId,
      employeeUserId,
      otherEmployeeUserId,
      employeeId,
      otherEmployeeId,
      projectId,
      otherProjectId,
      stageId,
      login,
    };
  }

  it("1. Notification API endpoint allows authenticated users to fetch notifications and unreadCount", async () => {
    const f = await setupFixture();
    const empAuth = await f.login("emp@test.com");

    // Initially 0 notifications
    const res = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: {
          Cookie: `tavattam_session=${empAuth.cookie}`,
        },
      },
      f.env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.items).toEqual([]);
    expect(body.unreadCount).toBe(0);
    expect(body.totalCount).toBe(0);
  });

  it("2. Task assignment creates notification for assigned employee (Criteria 5)", async () => {
    const f = await setupFixture();
    const adminAuth = await f.login("admin@test.com");

    // Assign John Employee to Alpha Villa project first
    f.mockDb.raw.exec(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('${crypto.randomUUID()}', '${f.projectId}', '${f.employeeId}', 'EMPLOYEE', '${f.adminUserId}');
    `);

    // Create a task assigned to John Employee
    const createTaskRes = await app.request(
      "http://localhost/api/tasks",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminAuth.cookie}`,
          "X-CSRF-Token": adminAuth.csrfToken,
        },
        body: JSON.stringify({
          projectId: f.projectId,
          projectStageId: f.stageId,
          title: "Install Main Switchboard",
          description: "Connect the incoming cable to main switchboard",
          priority: "HIGH",
          employeeIds: [f.employeeId],
        }),
      },
      f.env,
    );
    expect(createTaskRes.status).toBe(201);
    const task = (await createTaskRes.json()) as any;

    // Check John Employee's notifications
    const empAuth = await f.login("emp@test.com");
    const notifRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    expect(notifRes.status).toBe(200);
    const notifBody = (await notifRes.json()) as any;
    expect(notifBody.items.length).toBe(1);
    expect(notifBody.unreadCount).toBe(1);
    expect(notifBody.items[0].type).toBe("TASK_ASSIGNED");
    expect(notifBody.items[0].title).toContain("New Task Assigned");
    expect(notifBody.items[0].message).toContain("Install Main Switchboard");
    expect(notifBody.items[0].projectName).toBe("Alpha Villa");
  });

  it("3. User isolation: Other employees do not see John Employee's notifications (Criteria 11)", async () => {
    const f = await setupFixture();
    // Insert notification directly for employeeUserId
    f.mockDb.raw.exec(`
      INSERT INTO notifications (id, user_id, project_id, type, title, message, target_path)
      VALUES ('n_1', '${f.employeeUserId}', '${f.projectId}', 'TASK_ASSIGNED', 'Secret Task', 'Details', '/update-task');
    `);

    // Check Other Employee's notifications
    const otherAuth = await f.login("otheremp@test.com");
    const res = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${otherAuth.cookie}` },
      },
      f.env,
    );
    const body = (await res.json()) as any;
    expect(body.items).toEqual([]);
    expect(body.unreadCount).toBe(0);
  });

  it("4. Mark single notification as read and update unread count (Criteria 13 & 14)", async () => {
    const f = await setupFixture();
    f.mockDb.raw.exec(`
      INSERT INTO notifications (id, user_id, project_id, type, title, message, target_path)
      VALUES
        ('n_read_1', '${f.employeeUserId}', '${f.projectId}', 'TASK_ASSIGNED', 'Task 1', 'Message 1', '/update-task'),
        ('n_read_2', '${f.employeeUserId}', '${f.projectId}', 'TASK_ASSIGNED', 'Task 2', 'Message 2', '/update-task');
    `);

    const empAuth = await f.login("emp@test.com");

    // Verify 2 unread
    let res = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    let body = (await res.json()) as any;
    expect(body.unreadCount).toBe(2);

    // Mark n_read_1 as read
    const markRes = await app.request(
      "http://localhost/api/notifications/n_read_1/read",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${empAuth.cookie}`,
          "X-CSRF-Token": empAuth.csrfToken,
        },
      },
      f.env,
    );
    expect(markRes.status).toBe(200);

    // Verify unread count is now 1
    res = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    body = (await res.json()) as any;
    expect(body.unreadCount).toBe(1);

    // Filter status=unread returns only 1 item
    res = await app.request(
      "http://localhost/api/notifications?status=unread",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    body = (await res.json()) as any;
    expect(body.items.length).toBe(1);
    expect(body.items[0].id).toBe("n_read_2");

    // Filter status=read returns only 1 item
    res = await app.request(
      "http://localhost/api/notifications?status=read",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    body = (await res.json()) as any;
    expect(body.items.length).toBe(1);
    expect(body.items[0].id).toBe("n_read_1");
  });

  it("5. Mark all as read clears unread count for user (Criteria 13 & 14)", async () => {
    const f = await setupFixture();
    f.mockDb.raw.exec(`
      INSERT INTO notifications (id, user_id, project_id, type, title, message, target_path)
      VALUES
        ('n_all_1', '${f.employeeUserId}', '${f.projectId}', 'STAGE_ACTIVATED', 'Stage 1', 'Msg', '/stages'),
        ('n_all_2', '${f.employeeUserId}', '${f.projectId}', 'STAGE_ACTIVATED', 'Stage 2', 'Msg', '/stages');
    `);

    const empAuth = await f.login("emp@test.com");

    const readAllRes = await app.request(
      "http://localhost/api/notifications/read-all",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${empAuth.cookie}`,
          "X-CSRF-Token": empAuth.csrfToken,
        },
      },
      f.env,
    );
    expect(readAllRes.status).toBe(200);

    const checkRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    const body = (await checkRes.json()) as any;
    expect(body.unreadCount).toBe(0);
    expect(body.items.every((it: any) => it.readAt !== null)).toBe(true);
  });

  it("6. Client isolation: Clients only receive notifications for their own projects (Criteria 12)", async () => {
    const f = await setupFixture();

    // Notification on Alpha Villa (Alice Client)
    f.mockDb.raw.exec(`
      INSERT INTO notifications (id, user_id, project_id, type, title, message, target_path)
      VALUES ('notif_alice', '${f.clientUserId}', '${f.projectId}', 'MONEY_REQUEST', 'Payment Due', 'Rs 50000', '/projects');
    `);

    // Notification on Beta Tower (Bob Client)
    f.mockDb.raw.exec(`
      INSERT INTO notifications (id, user_id, project_id, type, title, message, target_path)
      VALUES ('notif_bob', '${f.otherClientUserId}', '${f.otherProjectId}', 'MONEY_REQUEST', 'Payment Due', 'Rs 90000', '/projects');
    `);

    // Alice fetches her notifications
    const aliceAuth = await f.login("client@test.com");
    const aliceRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${aliceAuth.cookie}` },
      },
      f.env,
    );
    const aliceBody = (await aliceRes.json()) as any;
    expect(aliceBody.items.length).toBe(1);
    expect(aliceBody.items[0].id).toBe("notif_alice");
    expect(aliceBody.items[0].projectName).toBe("Alpha Villa");

    // Bob fetches his notifications
    const bobAuth = await f.login("otherclient@test.com");
    const bobRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${bobAuth.cookie}` },
      },
      f.env,
    );
    const bobBody = (await bobRes.json()) as any;
    expect(bobBody.items.length).toBe(1);
    expect(bobBody.items[0].id).toBe("notif_bob");
    expect(bobBody.items[0].projectName).toBe("Beta Tower");
  });

  it("7. Project money request generates MONEY_REQUEST notification to assigned client (Criteria 1)", async () => {
    const f = await setupFixture();
    const adminAuth = await f.login("admin@test.com");

    const reqRes = await app.request(
      `http://localhost/api/projects/${f.projectId}/payment-requests`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminAuth.cookie}`,
          "X-CSRF-Token": adminAuth.csrfToken,
        },
        body: JSON.stringify({
          targetRole: "CLIENT",
          targetUserId: f.clientUserId,
          amountPaise: 5000000, // Rs. 50,000
          purpose: "Foundation milestone payment",
          description: "Required before brickwork commences",
        }),
      },
      f.env,
    );
    expect(reqRes.status).toBe(201);

    // Verify Alice Client received the notification
    const aliceAuth = await f.login("client@test.com");
    const notifRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${aliceAuth.cookie}` },
      },
      f.env,
    );
    const body = (await notifRes.json()) as any;
    expect(body.items.length).toBe(1);
    expect(body.items[0].type).toBe("MONEY_REQUEST");
    expect(body.items[0].title).toBe("Money Request: Alpha Villa");
    expect(body.items[0].message).toContain("Foundation milestone payment");
  });

  it("8. Client payment submission notifies Admins (Criteria 2)", async () => {
    const f = await setupFixture();
    const aliceAuth = await f.login("client@test.com");

    const submitRes = await app.request(
      `http://localhost/api/projects/${f.projectId}/payments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${aliceAuth.cookie}`,
          "X-CSRF-Token": aliceAuth.csrfToken,
        },
        body: JSON.stringify({
          amountPaise: 5000000,
          paymentDate: "2026-11-06",
          paymentMode: "BANK_TRANSFER",
          transactionReference: "NEFT-998877",
          intendedRecipientType: "COMPANY",
        }),
      },
      f.env,
    );
    expect(submitRes.status).toBe(201);
    const payment = (await submitRes.json()) as any;

    // Verify Admin received PAYMENT_SUBMITTED notification
    const adminAuth = await f.login("admin@test.com");
    const adminNotifRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${adminAuth.cookie}` },
      },
      f.env,
    );
    const adminNotif = (await adminNotifRes.json()) as any;
    expect(adminNotif.items.some((it: any) => it.type === "PAYMENT_SUBMITTED")).toBe(true);
  });

  it("9. Payment confirmation notifies client (Criteria 3)", async () => {
    const f = await setupFixture();
    const aliceAuth = await f.login("client@test.com");
    const submitRes = await app.request(
      `http://localhost/api/projects/${f.projectId}/payments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${aliceAuth.cookie}`,
          "X-CSRF-Token": aliceAuth.csrfToken,
        },
        body: JSON.stringify({
          amountPaise: 5000000,
          paymentDate: "2026-11-06",
          paymentMode: "BANK_TRANSFER",
          transactionReference: "REF-TEST-9",
          intendedRecipientType: "COMPANY",
        }),
      },
      f.env,
    );
    expect(submitRes.status).toBe(201);
    const { id: paymentId } = (await submitRes.json()) as any;

    // Admin approves payment
    const adminAuth = await f.login("admin@test.com");
    const confirmRes = await app.request(
      `http://localhost/api/projects/${f.projectId}/payments/${paymentId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminAuth.cookie}`,
          "X-CSRF-Token": adminAuth.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Payment verified in company account",
        }),
      },
      f.env,
    );
    expect(confirmRes.status).toBe(200);

    // Verify Alice Client received PAYMENT_VERIFIED notification
    const notifRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${aliceAuth.cookie}` },
      },
      f.env,
    );
    const body = (await notifRes.json()) as any;
    expect(body.items.some((it: any) => it.type === "PAYMENT_VERIFIED")).toBe(true);
  });

  it("10. Payment rejection notifies client (Criteria 4)", async () => {
    const f = await setupFixture();
    const aliceAuth = await f.login("client@test.com");
    const submitRes = await app.request(
      `http://localhost/api/projects/${f.projectId}/payments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${aliceAuth.cookie}`,
          "X-CSRF-Token": aliceAuth.csrfToken,
        },
        body: JSON.stringify({
          amountPaise: 2500000,
          paymentDate: "2026-11-06",
          paymentMode: "BANK_TRANSFER",
          transactionReference: "REF-TEST-10",
          intendedRecipientType: "COMPANY",
        }),
      },
      f.env,
    );
    expect(submitRes.status).toBe(201);
    const { id: paymentId } = (await submitRes.json()) as any;

    // Admin rejects payment
    const adminAuth = await f.login("admin@test.com");
    const rejectRes = await app.request(
      `http://localhost/api/projects/${f.projectId}/payments/${paymentId}/reject`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminAuth.cookie}`,
          "X-CSRF-Token": adminAuth.csrfToken,
        },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          reason: "Transaction reference not found in bank statement",
        }),
      },
      f.env,
    );
    expect(rejectRes.status).toBe(200);

    // Verify Alice Client received PAYMENT_REJECTED notification
    const notifRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${aliceAuth.cookie}` },
      },
      f.env,
    );
    const body = (await notifRes.json()) as any;
    const rejNotif = body.items.find((it: any) => it.type === "PAYMENT_REJECTED");
    expect(rejNotif).toBeDefined();
    expect(rejNotif.message).toContain("Transaction reference not found");
  });

  it("11. Task completion notifies task creator (Criteria 6)", async () => {
    const f = await setupFixture();
    const adminAuth = await f.login("admin@test.com");

    // Assign John Employee
    f.mockDb.raw.exec(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('${crypto.randomUUID()}', '${f.projectId}', '${f.employeeId}', 'EMPLOYEE', '${f.adminUserId}');
    `);

    // Create task
    const taskId = crypto.randomUUID();
    const updateId = crypto.randomUUID();
    const photoId = crypto.randomUUID();
    f.mockDb.raw.exec(`
      INSERT INTO project_tasks (
        id, project_id, project_stage_id, title, description, status, created_by
      ) VALUES (
        '${taskId}', '${f.projectId}', '${f.stageId}', 'Plinth Inspection', '', 'IN_PROGRESS', '${f.adminUserId}'
      );
      INSERT INTO project_task_assignments (id, task_id, employee_id, assigned_by)
      VALUES ('${crypto.randomUUID()}', '${taskId}', '${f.employeeId}', '${f.adminUserId}');
      INSERT INTO daily_task_updates (id, project_id, project_stage_id, task_id, employee_id, employee_name, title, remarks, submission_date, created_by)
      VALUES ('${updateId}', '${f.projectId}', '${f.stageId}', '${taskId}', '${f.employeeId}', 'John Employee', 'Plinth Progress', 'Done', '2026-03-15', '${f.adminUserId}');
      INSERT INTO daily_task_photos (id, daily_task_id, project_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by)
      VALUES ('${photoId}', '${updateId}', '${f.projectId}', 'photos/evidence.jpg', 'evidence.jpg', 'image/jpeg', 12345, 'hash123', '${f.adminUserId}');
    `);

    // Complete task as John Employee
    const empAuth = await f.login("emp@test.com");
    const completeRes = await app.request(
      `http://localhost/api/tasks/${taskId}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${empAuth.cookie}`,
          "X-CSRF-Token": empAuth.csrfToken,
        },
        body: JSON.stringify({
          remarks: "Inspection done successfully",
        }),
      },
      f.env,
    );
    expect(completeRes.status).toBe(200);

    // Check task creator (Admin) notifications
    const adminNotifRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${adminAuth.cookie}` },
      },
      f.env,
    );
    const adminBody = (await adminNotifRes.json()) as any;
    expect(adminBody.items.some((it: any) => it.type === "TASK_COMPLETED")).toBe(true);
  });

  it("12. Employee project assignment and removal generates notifications (Criteria 7 & 8)", async () => {
    const f = await setupFixture();
    const adminAuth = await f.login("admin@test.com");

    // Assign Other Employee to Alpha Villa project via projects update API
    const assignRes = await app.request(
      `http://localhost/api/projects/${f.projectId}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminAuth.cookie}`,
          "X-CSRF-Token": adminAuth.csrfToken,
        },
        body: JSON.stringify({
          assignments: [
            { employeeId: f.otherEmployeeId, role: "EMPLOYEE" },
          ],
        }),
      },
      f.env,
    );
    expect(assignRes.status).toBe(200);

    // Verify Other Employee received PROJECT_ASSIGNED notification
    const otherAuth = await f.login("otheremp@test.com");
    let notifRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${otherAuth.cookie}` },
      },
      f.env,
    );
    let notifBody = (await notifRes.json()) as any;
    expect(notifBody.items.some((it: any) => it.type === "PROJECT_ASSIGNED")).toBe(true);

    // Now remove Other Employee from the project by assigning only John Employee
    const removeRes = await app.request(
      `http://localhost/api/projects/${f.projectId}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminAuth.cookie}`,
          "X-CSRF-Token": adminAuth.csrfToken,
        },
        body: JSON.stringify({
          assignments: [
            { employeeId: f.employeeId, role: "EMPLOYEE" },
          ],
        }),
      },
      f.env,
    );
    expect(removeRes.status).toBe(200);

    // Verify Other Employee received PROJECT_REMOVED notification
    notifRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${otherAuth.cookie}` },
      },
      f.env,
    );
    notifBody = (await notifRes.json()) as any;
    expect(notifBody.items.some((it: any) => it.type === "PROJECT_REMOVED")).toBe(true);
  });

  it("13. Stage completion approval notifies submitter and next stage unlocks (Criteria 9 & 10)", async () => {
    const f = await setupFixture();

    // Insert locked next stage
    const nextStageId = crypto.randomUUID();
    f.mockDb.raw.exec(`
      INSERT INTO project_stages (id, project_id, name_snapshot, sequence, status)
      VALUES ('${nextStageId}', '${f.projectId}', 'Brick Masonry', 2, 'LOCKED');
    `);

    // Insert stage submission pending approval and align stage status
    const submissionId = crypto.randomUUID();
    f.mockDb.raw.exec(`
      UPDATE project_stages SET status = 'AWAITING_ADMIN_APPROVAL' WHERE id = '${f.stageId}';
      INSERT INTO stage_completion_submissions (
        id, project_id, project_stage_id, submitted_by, actual_completion_date, remarks, status, idempotency_key
      ) VALUES (
        '${submissionId}', '${f.projectId}', '${f.stageId}', '${f.employeeUserId}', '2026-11-06', 'Foundation completed', 'AWAITING_APPROVAL', '${crypto.randomUUID()}'
      );
    `);

    // Admin approves stage completion and forwards to client
    const adminAuth = await f.login("admin@test.com");
    const reviewRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionId}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${adminAuth.cookie}`,
          "X-CSRF-Token": adminAuth.csrfToken,
        },
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "Great quality workmanship",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      f.env,
    );
    expect(reviewRes.status).toBe(200);

    // Primary client gives final stage approval -> completes stage, unlocks next stage, and notifies submitter
    const clientAuth = await f.login("client@test.com");
    const clientReviewRes = await app.request(
      `http://localhost/api/site/reviews/stages/${submissionId}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${clientAuth.cookie}`,
          "X-CSRF-Token": clientAuth.csrfToken,
        },
        body: JSON.stringify({
          decision: "APPROVE",
          remarks: "Client verified foundation work",
          idempotencyKey: crypto.randomUUID(),
        }),
      },
      f.env,
    );
    expect(clientReviewRes.status).toBe(200);

    const unlockedNext = f.mockDb.raw.prepare("SELECT status FROM project_stages WHERE id = ?").get(nextStageId) as any;
    expect(unlockedNext.status).toBe("ACTIVE");

    // Verify John Employee (submitter) received STAGE_APPROVED notification
    const empAuth = await f.login("emp@test.com");
    const notifRes = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    const body = (await notifRes.json()) as any;
    expect(body.items.some((it: any) => it.type === "STAGE_APPROVED")).toBe(true);
  });

  it("14. Unread count is accurate and updates correctly on multiple operations (Criteria 14)", async () => {
    const f = await setupFixture();
    const empAuth = await f.login("emp@test.com");

    // Insert 5 notifications
    for (let i = 1; i <= 5; i++) {
      f.mockDb.raw.exec(`
        INSERT INTO notifications (id, user_id, project_id, type, title, message, target_path)
        VALUES ('notif_batch_${i}', '${f.employeeUserId}', '${f.projectId}', 'TASK_ASSIGNED', 'Task ${i}', 'Message ${i}', '/update-task');
      `);
    }

    // Verify initial unreadCount = 5
    let res = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    let body = (await res.json()) as any;
    expect(body.unreadCount).toBe(5);
    expect(body.totalCount).toBe(5);

    // Read 2 of them
    await app.request(
      "http://localhost/api/notifications/notif_batch_1/read",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${empAuth.cookie}`,
          "X-CSRF-Token": empAuth.csrfToken,
        },
      },
      f.env,
    );
    await app.request(
      "http://localhost/api/notifications/notif_batch_2/read",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${empAuth.cookie}`,
          "X-CSRF-Token": empAuth.csrfToken,
        },
      },
      f.env,
    );

    // Verify unreadCount = 3
    res = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    body = (await res.json()) as any;
    expect(body.unreadCount).toBe(3);
    expect(body.totalCount).toBe(5);

    // Pagination test: limit 2
    res = await app.request(
      "http://localhost/api/notifications?limit=2",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    body = (await res.json()) as any;
    expect(body.items.length).toBe(2);
    expect(body.unreadCount).toBe(3);
    expect(body.totalCount).toBe(5);

    // Mark all as read
    await app.request(
      "http://localhost/api/notifications/read-all",
      {
        method: "POST",
        headers: {
          Cookie: `tavattam_session=${empAuth.cookie}`,
          "X-CSRF-Token": empAuth.csrfToken,
        },
      },
      f.env,
    );

    // Verify unreadCount = 0
    res = await app.request(
      "http://localhost/api/notifications",
      {
        method: "GET",
        headers: { Cookie: `tavattam_session=${empAuth.cookie}` },
      },
      f.env,
    );
    body = (await res.json()) as any;
    expect(body.unreadCount).toBe(0);
  });
});
