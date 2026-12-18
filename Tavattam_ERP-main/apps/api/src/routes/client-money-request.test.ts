import { describe, expect, it } from "vitest";
import app from "../index";
import { createTestEnv, createAuthenticatedSession } from "./money-management.test";

describe("Client Money Request & Automated Notifications", () => {
  it("does not notify the client before internal project approval", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT", {
      email: "client-notif@test.com",
      displayName: "Notification Client",
    });

    // Create a stage template
    const stageTemplateId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO stage_templates (id, name, default_order, is_active)
      VALUES (?, 'Site Preparation', 1, 1)
    `).run(stageTemplateId);

    // Create an employee
    const empId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO employees (id, employee_code, full_name, email, contact_number, designation, joining_date, employment_status)
      VALUES (?, 'EMP-NOTIF-1', 'Engineer One', 'eng-notif@test.com', '9876543210', 'Civil Engineer', '2026-01-01', 'ACTIVE')
    `).run(empId);

    // Admin creates project
    const createRes = await app.request("/api/projects", {
      method: "POST",
      headers: {
        ...admin.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Sunrise Villa",
        projectType: "Residential",
        projectTypeId: "pt_residential",
        address: "Calicut, Kerala",
        siteLatitude: 11.2588,
        siteLongitude: 75.7804,
        agreedValuePaise: 50000000, // ₹5,00,000
        expectedStartDate: "2026-11-01",
        expectedCompletionDate: "2027-11-01",
        client: {
          existingClientId: client.clientId,
          fullName: "Notification Client",
          email: "client-notif@test.com",
          contactNumber: "9876543210",
        },
        stageTemplateIds: [stageTemplateId],
        assignments: [
          { employeeId: empId, role: "CIVIL_ENGINEER" },
        ],
      }),
    }, env);

    expect(createRes.status).toBe(201);
    const projData = await createRes.json<any>();
    expect(projData.id).toBeDefined();

    // Creation is internal-pending; client notification is deferred until
    // authorized internal approval.
    const notifs = await app.request("/api/notifications", {
      headers: client.headers,
    }, env);
    expect(notifs.status).toBe(200);
    const notifData = await notifs.json<any>();
    const projectNotif = notifData.items.find((n: any) => n.type === "PROJECT_CREATED");
    expect(projectNotif).toBeUndefined();
  });

  it("enforces financial validation, limits, notifications, and money management integration for client money requests", async () => {
    const env = createTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const client = await createAuthenticatedSession(env, "CLIENT", {
      email: "acme@test.com",
      displayName: "Acme Corp",
    });
    const engineer = await createAuthenticatedSession(env, "CIVIL_ENGINEER");
    const supervisor = await createAuthenticatedSession(env, "SITE_SUPERVISOR");

    // Create project: ₹10,00,000 agreed value (100,000,000 paise)
    const projId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES (?, 'PRJ-REQ-1', 'Skyline Tower', 'Commercial', 'Cochin', 100000000, 'ACTIVE', ?)
    `).run(projId, admin.userId);

    // Link client
    env.DB.raw.prepare(`
      INSERT INTO project_clients (project_id, client_id, is_primary)
      VALUES (?, ?, 1)
    `).run(projId, client.clientId);

    // Assign Engineer
    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'CIVIL_ENGINEER', ?)
    `).run(crypto.randomUUID(), projId, engineer.employeeId, admin.userId);

    // Assign Supervisor
    env.DB.raw.prepare(`
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES (?, ?, ?, 'SITE_SUPERVISOR', ?)
    `).run(crypto.randomUUID(), projId, supervisor.employeeId, admin.userId);

    // Record verified client payment of ₹4,00,000 (40,000,000 paise)
    // Outstanding balance is now ₹6,00,000 (60,000,000 paise)
    const compAccId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO financial_accounts (id, project_id, holder_type, name, available_paise, reserved_paise)
      VALUES (?, ?, 'COMPANY', 'Company Main Account', 0, 0)
    `).run(compAccId, projId);

    const payId = crypto.randomUUID();
    env.DB.raw.prepare(`
      INSERT INTO client_payment_submissions (id, project_id, client_id, amount_paise, payment_date, payment_mode, status, receiving_account_id, submitted_by)
      VALUES (?, ?, ?, 40000000, '2026-11-01', 'BANK_TRANSFER', 'CONFIRMED', ?, ?)
    `).run(payId, projId, client.clientId, compAccId, client.userId);

    // 1. Site Supervisor attempts to request money from CLIENT -> 403 Forbidden
    const supRes = await app.request(`/api/projects/${projId}/payment-requests`, {
      method: "POST",
      headers: {
        ...supervisor.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        targetRole: "CLIENT",
        amountPaise: 10000000,
        purpose: "Supervisor attempt",
      }),
    }, env);
    expect(supRes.status).toBe(403);

    // 2. Client attempts to request money -> 403 Forbidden
    const cliRes = await app.request(`/api/projects/${projId}/payment-requests`, {
      method: "POST",
      headers: {
        ...client.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        targetRole: "CLIENT",
        amountPaise: 10000000,
        purpose: "Client attempt",
      }),
    }, env);
    expect(cliRes.status).toBe(403);

    // 3. Admin attempts to request ₹7,00,000 (70,000,000 paise) which exceeds the outstanding ₹6,00,000 -> 422
    const overRes = await app.request(`/api/projects/${projId}/payment-requests`, {
      method: "POST",
      headers: {
        ...admin.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        targetRole: "CLIENT",
        amountPaise: 70000000,
        purpose: "Excessive request",
      }),
    }, env);
    expect(overRes.status).toBe(422);
    const overErr = await overRes.json<any>();
    expect(overErr.error.code).toBe("AMOUNT_EXCEEDS_OUTSTANDING_BALANCE");

    // 4. Valid Request: Admin requests ₹3,50,000 (35,000,000 paise) within outstanding balance -> 201 Created
    const req1Res = await app.request(`/api/projects/${projId}/payment-requests`, {
      method: "POST",
      headers: {
        ...admin.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        targetRole: "CLIENT",
        amountPaise: 35000000,
        purpose: "First Floor Slab Advance",
        description: "Milestone payment for slab casting",
      }),
    }, env);
    expect(req1Res.status).toBe(201);
    const req1 = await req1Res.json<any>();
    expect(req1.status).toBe("PENDING");
    expect(req1.fulfilled_amount_paise).toBe(0);

    // 5. Verify request creation does NOT increase total received or confirmed payments
    const mmRes1 = await app.request(`/api/money-management/projects/${projId}`, {
      headers: admin.headers,
    }, env);
    expect(mmRes1.status).toBe(200);
    const mmData1 = await mmRes1.json<any>();
    expect(mmData1.clientPayments.totalReceivedPaise).toBe(40000000); // Unchanged!
    expect(mmData1.clientPayments.outstandingPaise).toBe(60000000);   // Outstanding contract balance
    expect(mmData1.clientPayments.totalPendingRequestsPaise).toBe(35000000); // Covered by open request
    expect(mmData1.clientPayments.paymentRequests.length).toBe(1);
    expect(mmData1.clientPayments.paymentRequests[0].purpose).toBe("First Floor Slab Advance");

    // 6. Cumulative validation: Outstanding is 60,000,000, open requests is 35,000,000.
    // Available remaining is 25,000,000 (₹2,50,000).
    // Requesting ₹3,00,000 (30,000,000 paise) must be rejected with 422!
    const overReq2Res = await app.request(`/api/projects/${projId}/payment-requests`, {
      method: "POST",
      headers: {
        ...admin.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        targetRole: "CLIENT",
        amountPaise: 30000000,
        purpose: "Second excessive request",
      }),
    }, env);
    expect(overReq2Res.status).toBe(422);

    // 7. Requesting remaining ₹2,50,000 (25,000,000 paise) succeeds!
    const req2Res = await app.request(`/api/projects/${projId}/payment-requests`, {
      method: "POST",
      headers: {
        ...engineer.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        targetRole: "CLIENT",
        amountPaise: 25000000,
        purpose: "Plastering Advance",
      }),
    }, env);
    expect(req2Res.status).toBe(201);

    // 8. Now balance is fully reserved (35,000,000 + 25,000,000 = 60,000,000).
    // Any further request (even ₹1) must be rejected!
    const fullRes = await app.request(`/api/projects/${projId}/payment-requests`, {
      method: "POST",
      headers: {
        ...admin.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        targetRole: "CLIENT",
        amountPaise: 100,
        purpose: "Tiny request over limit",
      }),
    }, env);
    expect(fullRes.status).toBe(422);

    // 9. Verify client received MONEY_REQUEST notifications
    const clientNotifs = await app.request("/api/notifications", {
      headers: client.headers,
    }, env);
    const clientNotifData = await clientNotifs.json<any>();
    const moneyNotifs = clientNotifData.items.filter((n: any) => n.type === "MONEY_REQUEST");
    expect(moneyNotifs.length).toBeGreaterThanOrEqual(2);
    expect(moneyNotifs[0].message).toContain("Skyline Tower");
    expect(moneyNotifs[0].targetPath).toContain("/payments");

    // 10. Verify client isolation: other client cannot view these requests
    const otherClient = await createAuthenticatedSession(env, "CLIENT");
    const otherReqs = await app.request(`/api/projects/${projId}/payment-requests`, {
      headers: otherClient.headers,
    }, env);
    // Other client does not have access to this project -> 404 (PROJECT_NOT_FOUND)
    expect(otherReqs.status).toBe(404);

    const moneyRequests = (actor: typeof admin) => app.request("/api/payments/project-requests", {headers:actor.headers}, env);
    const first = {id:req1.id,projectId:projId,amountPaise:35000000,fulfilledPaise:0,status:"PENDING"};
    const req2 = await req2Res.json<{id:string}>();
    for (const actor of [admin,client]) {
      const response = await moneyRequests(actor);
      expect(response.status).toBe(200);
      const {items} = await response.json<{items:{id:string}[]}>();
      expect(items.map(row=>row.id).sort()).toEqual([req1.id,req2.id].sort());
      expect(items).toContainEqual(expect.objectContaining(first));
    }
    expect(await (await moneyRequests(otherClient)).json()).toEqual({items:[]});
  });
});
