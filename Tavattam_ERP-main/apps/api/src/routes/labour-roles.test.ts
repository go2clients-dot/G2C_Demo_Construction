import { describe, expect, it } from "vitest";
import app from "../index";
import { createAuthenticatedSession, createMockD1 } from "./money-management.test";

function createLabourRolesTestEnv() {
  const mockDb = createMockD1();

  return {
    DB: mockDb as any,
    DOCUMENTS: {
      put: async () => {},
      get: async () => null,
      delete: async () => {},
    } as any,
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
  };
}

describe("Labour Roles Management API", () => {
  it("allows admin to create, list, edit, toggle, and delete labour roles", async () => {
    const env = createLabourRolesTestEnv();
    const adminSession = await createAuthenticatedSession(env, "SUPER_ADMIN");
    const adminHeaders = {
      ...adminSession.headers,
      "Content-Type": "application/json",
    };

    // 1. Create a labour role
    const createRes = await app.request(
      "http://localhost/api/labour-roles",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Mason",
          description: "Brick and concrete work",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const createData = (await createRes.json()) as any;
    expect(createData.item.name).toBe("Mason");
    expect(createData.item.status).toBe("ACTIVE");
    const masonId = createData.item.id;

    // 2. Prevent case-insensitive duplicate role name
    const dupRes = await app.request(
      "http://localhost/api/labour-roles",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "  mason  ",
        }),
      },
      env,
    );
    expect(dupRes.status).toBe(409);
    const dupData = (await dupRes.json()) as any;
    expect(dupData.error.code).toBe("ROLE_EXISTS");

    // 3. Create a second role (Helper)
    const helperRes = await app.request(
      "http://localhost/api/labour-roles",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Helper",
          description: "General assistance",
        }),
      },
      env,
    );
    expect(helperRes.status).toBe(201);
    const helperId = ((await helperRes.json()) as any).item.id;

    // 4. List all roles
    const listRes = await app.request(
      "http://localhost/api/labour-roles",
      {
        method: "GET",
        headers: adminHeaders,
      },
      env,
    );
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as any;
    expect(listData.items.length).toBe(2);

    // 5. Deactivate Helper role
    const toggleRes = await app.request(
      `http://localhost/api/labour-roles/${helperId}/status`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ status: "INACTIVE" }),
      },
      env,
    );
    expect(toggleRes.status).toBe(200);
    const toggleData = (await toggleRes.json()) as any;
    expect(toggleData.item.status).toBe("INACTIVE");

    // 6. Test activeOnly filter
    const activeOnlyRes = await app.request(
      "http://localhost/api/labour-roles?activeOnly=true",
      {
        method: "GET",
        headers: adminHeaders,
      },
      env,
    );
    expect(activeOnlyRes.status).toBe(200);
    const activeData = (await activeOnlyRes.json()) as any;
    expect(activeData.items.length).toBe(1);
    expect(activeData.items[0].name).toBe("Mason");

    // 7. Edit Mason role description
    const editRes = await app.request(
      `http://localhost/api/labour-roles/${masonId}`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          description: "Updated brickwork description",
        }),
      },
      env,
    );
    expect(editRes.status).toBe(200);
    const editData = (await editRes.json()) as any;
    expect(editData.item.description).toBe("Updated brickwork description");

    // 8. Assign Mason role to a labourer
    env.DB.raw.prepare(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, created_by, status)
      VALUES ('proj_1', 'PRJ-001', 'Project Alpha', 'RESIDENTIAL', 'Site Address', 1000000, ?, 'ACTIVE')
    `).run(adminSession.userId);

    const labourCreateRes = await app.request(
      "http://localhost/api/labours",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Ramesh Kumar",
          phoneNumber: "9876543210",
          dailyWagePaise: 80000,
          roleId: masonId,
          projectIds: ["proj_1"],
        }),
      },
      env,
    );
    expect(labourCreateRes.status).toBe(201);
    const labourData = (await labourCreateRes.json()) as any;
    expect(labourData.labour.roleId).toBe(masonId);
    expect(labourData.labour.roleName).toBe("Mason");

    // 9. Prevent deletion of role assigned to existing labourers
    const deleteBlockedRes = await app.request(
      `http://localhost/api/labour-roles/${masonId}`,
      {
        method: "DELETE",
        headers: adminHeaders,
      },
      env,
    );
    expect(deleteBlockedRes.status).toBe(400);
    const deleteBlockedData = (await deleteBlockedRes.json()) as any;
    expect(deleteBlockedData.error.code).toBe("CANNOT_DELETE_REFERENCED");

    // 10. Allow deletion of unassigned role (Helper)
    const deleteHelperRes = await app.request(
      `http://localhost/api/labour-roles/${helperId}`,
      {
        method: "DELETE",
        headers: adminHeaders,
      },
      env,
    );
    expect(deleteHelperRes.status).toBe(200);
    const deleteHelperData = (await deleteHelperRes.json()) as any;
    expect(deleteHelperData.success).toBe(true);
  });
});
