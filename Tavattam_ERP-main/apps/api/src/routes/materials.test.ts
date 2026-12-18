import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";
import {
  createAuthenticatedSession,
  createMockD1,
} from "./money-management.test";

function createMaterialsTestEnv() {
  const mockDb = createMockD1();
  for (const file of [
    "0025_employee_fund_request_description.sql",
    "0026_employee_fund_request_phase2.sql",
    "0027_employee_purchase_items.sql",
    "0029_material_master.sql",
    "0035_material_id_on_purchase_items.sql",
  ]) {
    const sql = readFileSync(
      resolve(process.cwd(), `packages/database/migrations/${file}`),
      "utf8",
    );
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) mockDb.raw.exec(trimmed);
    }
  }

  const r2Store = new Map<string, { body: ArrayBuffer; contentType: string }>();
  const mockDocuments = {
    async put(key: string, value: ArrayBuffer, opts?: any) {
      r2Store.set(key, {
        body: value,
        contentType: opts?.httpMetadata?.contentType || "application/octet-stream",
      });
    },
    async get(key: string) {
      const item = r2Store.get(key);
      if (!item) return null;
      return {
        body: item.body,
        httpMetadata: { contentType: item.contentType },
      };
    },
    async delete(key: string) {
      r2Store.delete(key);
    },
  };

  return {
    DB: mockDb as any,
    DOCUMENTS: mockDocuments as any,
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
  };
}

describe("Materials Master & Record Expense Integration", () => {
  it("denies access to clients for materials endpoints", async () => {
    const env = createMaterialsTestEnv();
    const client = await createAuthenticatedSession(env, "CLIENT");

    const res = await app.request("http://localhost/api/materials", {
      headers: client.headers,
    }, env);
    expect(res.status).toBe(403);
  });

  it("allows admin to create, edit, deactivate, and reject duplicates ignoring case and whitespace", async () => {
    const env = createMaterialsTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const emp = await createAuthenticatedSession(env, "EMPLOYEE");

    // 1. Admin creates material (testing route resolution across aliases)
    const createRes = await app.request("http://localhost/api/materials", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Pipe",
        unit: "Nos",
        description: "PVC Plumbing Pipe",
      }),
    }, env);
    expect(createRes.status).toBe(201);
    const pipeMat = await createRes.json() as any;
    expect(pipeMat.name).toBe("Pipe");
    expect(pipeMat.unit).toBe("Nos");
    expect(pipeMat.status).toBe("ACTIVE");

    // Also test alias route /api/api/materials
    const createRes2 = await app.request("http://localhost/api/api/materials", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "OPC 53 Cement",
        unit: "Bags",
        description: "Standard structural cement",
      }),
    }, env);
    expect(createRes2.status).toBe(201);
    const mat1 = await createRes2.json() as any;
    expect(mat1.name).toBe("OPC 53 Cement");
    expect(mat1.unit).toBe("Bags");
    expect(mat1.status).toBe("ACTIVE");

    // 2. Reject duplicate with different casing/whitespace
    const dupRes = await app.request("http://localhost/api/materials", {
      method: "POST",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "  opc 53 cement  ",
        unit: "Bags",
      }),
    }, env);
    expect(dupRes.status).toBe(409);

    const deleteUnusedRes = await app.request(`http://localhost/api/materials/${pipeMat.id}`, {
      method: "DELETE",
      headers: admin.headers,
    }, env);
    expect(deleteUnusedRes.status).toBe(200);

    // 3. Admin edits material
    const editRes = await app.request(`http://localhost/api/materials/${mat1.id}`, {
      method: "PATCH",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "OPC 53 Grade Cement",
        unit: "Bags",
        description: "Updated description",
      }),
    }, env);
    expect(editRes.status).toBe(200);
    const edited = await editRes.json() as any;
    expect(edited.name).toBe("OPC 53 Grade Cement");
    expect(edited.description).toBe("Updated description");

    // 4. Admin toggles status to INACTIVE
    const deactRes = await app.request(`http://localhost/api/materials/${mat1.id}/status`, {
      method: "PATCH",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "INACTIVE" }),
    }, env);
    expect(deactRes.status).toBe(200);
    const deact = await deactRes.json() as any;
    expect(deact.status).toBe("INACTIVE");

    // 5. Employee sees all or activeOnly
    const empActiveRes = await app.request("http://localhost/api/materials?activeOnly=true", {
      headers: emp.headers,
    }, env);
    expect(empActiveRes.status).toBe(200);
    const activeList = await empActiveRes.json() as any;
    expect(activeList.items.some((m: any) => m.id === mat1.id)).toBe(false);

    // Reactivate
    const actRes = await app.request(`http://localhost/api/materials/${mat1.id}/status`, {
      method: "PATCH",
      headers: { ...admin.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "ACTIVE" }),
    }, env);
    expect(actRes.status).toBe(200);

    const empActiveRes2 = await app.request("http://localhost/api/materials?activeOnly=true", {
      headers: emp.headers,
    }, env);
    const activeList2 = await empActiveRes2.json() as any;
    expect(activeList2.items.some((m: any) => m.id === mat1.id)).toBe(true);
  });

  it("integrates with expense recording, validates active material, and allows multiple line items", async () => {
    const env = createMaterialsTestEnv();
    const admin = await createAuthenticatedSession(env, "ADMIN");
    const emp = await createAuthenticatedSession(env, "EMPLOYEE");

    // Create project, vendor, account
    const projId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
         VALUES (?, 'PRJ-MAT', 'Materials Project', 'Residential', 'Site M', 100000000, 'IN_PROGRESS', ?)`,
      )
      .run(projId, admin.userId);

    env.DB.raw
      .prepare(
        `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
         VALUES (?, ?, ?, 'EMPLOYEE', ?)`,
      )
      .run(crypto.randomUUID(), projId, emp.employeeId, admin.userId);

    const vendorId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO vendors (id, name, vendor_type, description, is_active, created_by)
         VALUES (?, 'Apex Hardware', 'SUPPLIER', 'Site materials', 1, ?)`,
      )
      .run(vendorId, admin.userId);

    const empAccId = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
         VALUES (?, ?, 'EMPLOYEE', ?, 'Custody Acc', 25000000, 0)`,
      )
      .run(empAccId, projId, emp.employeeId);

    // Create 2 materials: 1 active, 1 inactive
    const mat1Id = crypto.randomUUID();
    const mat2Id = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO materials (id, name, unit, description, status, created_by)
         VALUES (?, 'TMT Steel 12mm', 'Ton', 'Grade Fe550', 'ACTIVE', ?)`,
      )
      .run(mat1Id, admin.userId);
    env.DB.raw
      .prepare(
        `INSERT INTO materials (id, name, unit, description, status, created_by)
         VALUES (?, 'River Sand', 'CFT', 'Washed coarse sand', 'INACTIVE', ?)`,
      )
      .run(mat2Id, admin.userId);

    // Attempt purchase with deactivated material -> rejected
    const formFail = new FormData();
    formFail.append(
      "payload",
      JSON.stringify({
        projectId: projId,
        vendorId,
        purchaseDate: "2026-11-13",
        notes: "Trying deactivated material",
        idempotencyKey: crypto.randomUUID(),
        items: [
          {
            materialId: mat2Id,
            materialName: "River Sand",
            quantity: 10,
            unit: "CFT",
            unitPricePaise: 5000,
          },
        ],
      }),
    );

    const failRes = await app.request("http://localhost/api/employee-money-management/purchases", {
      method: "POST",
      headers: emp.headers,
      body: formFail,
    }, env);
    expect(failRes.status).toBe(422);
    const failJson = await failRes.json() as any;
    expect(failJson.error.code).toBe("MATERIAL_INACTIVE");

    // Purchase with active material -> success with 2 line items
    const mat3Id = crypto.randomUUID();
    env.DB.raw
      .prepare(
        `INSERT INTO materials (id, name, unit, description, status, created_by)
         VALUES (?, 'Binding Wire', 'Kg', 'Steel wire', 'ACTIVE', ?)`,
      )
      .run(mat3Id, admin.userId);

    const formSuccess = new FormData();
    formSuccess.append(
      "payload",
      JSON.stringify({
        projectId: projId,
        vendorId,
        purchaseDate: "2026-11-13",
        notes: "Multiple active items",
        idempotencyKey: crypto.randomUUID(),
        items: [
          {
            materialId: mat1Id,
            materialName: "TMT Steel 12mm",
            quantity: 2,
            unit: "Ton",
            unitPricePaise: 6500000, // ₹65,000 * 2 = ₹1,30,000
          },
          {
            materialId: mat3Id,
            materialName: "Binding Wire",
            quantity: 15,
            unit: "Kg",
            unitPricePaise: 8000, // ₹80 * 15 = ₹1,200
          },
        ],
      }),
    );

    const successRes = await app.request("http://localhost/api/employee-money-management/purchases", {
      method: "POST",
      headers: emp.headers,
      body: formSuccess,
    }, env);
    expect(successRes.status).toBe(201);
    const purchaseData = await successRes.json() as any;
    expect(purchaseData.id).toBeDefined();
    expect(purchaseData.totalAmountPaise).toBe(13000000 + 120000);

    // Verify account balance deducted exactly once
    const accRow = env.DB.raw
      .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
      .get(empAccId) as any;
    expect(accRow.available_paise).toBe(25000000 - (13000000 + 120000));

    // Verify workspace query reads the purchase and items properly
    const wsRes = await app.request("http://localhost/api/employee-money-management/workspace", {
      headers: emp.headers,
    }, env);
    expect(wsRes.status).toBe(200);
    const wsData = await wsRes.json() as any;
    const recordedPur = wsData.purchases.find((p: any) => p.id === purchaseData.id);
    expect(recordedPur).toBeDefined();
    expect(recordedPur.items).toHaveLength(2);
    expect(recordedPur.items[0].materialName).toBe("TMT Steel 12mm");
    expect(recordedPur.items[1].materialName).toBe("Binding Wire");

    const deleteLinkedRes = await app.request(`http://localhost/api/materials/${mat1Id}`, {
      method: "DELETE",
      headers: admin.headers,
    }, env);
    expect(deleteLinkedRes.status).toBe(409);
    expect(await deleteLinkedRes.json()).toMatchObject({ error: { code: "MATERIAL_IN_USE" } });

    // -------------------------------------------------------------
    // Test: Bill-Only Expense (optional materials)
    // -------------------------------------------------------------
    // Bill-only without receipt -> 422 RECEIPT_REQUIRED
    const formBillNoReceipt = new FormData();
    formBillNoReceipt.append(
      "payload",
      JSON.stringify({
        projectId: projId,
        vendorId,
        purchaseDate: "2026-11-13",
        notes: "Missing receipt",
        amountPaise: 450000,
        items: [],
        idempotencyKey: crypto.randomUUID(),
      }),
    );
    const noRecRes = await app.request("http://localhost/api/employee-money-management/purchases", {
      method: "POST",
      headers: emp.headers,
      body: formBillNoReceipt,
    }, env);
    expect(noRecRes.status).toBe(422);
    const noRecJson = await noRecRes.json() as any;
    expect(noRecJson.error.code).toBe("RECEIPT_REQUIRED");

    // Bill-only with receipt -> succeeds, creates expense with amount, 0 fake items
    const formBillWithReceipt = new FormData();
    formBillWithReceipt.append(
      "payload",
      JSON.stringify({
        projectId: projId,
        vendorId,
        purchaseDate: "2026-11-13",
        notes: "Hardware Bill #4501",
        amountPaise: 500000, // ₹5,000
        items: [],
        idempotencyKey: crypto.randomUUID(),
      }),
    );
    formBillWithReceipt.append(
      "receipt",
      new File(["%PDF-1.4\n% test receipt\n"], "hardware_bill.pdf", {
        type: "application/pdf",
      }),
    );

    const prevBalance = (env.DB.raw
      .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
      .get(empAccId) as any).available_paise;

    const billRes = await app.request("http://localhost/api/employee-money-management/purchases", {
      method: "POST",
      headers: emp.headers,
      body: formBillWithReceipt,
    }, env);
    expect(billRes.status).toBe(201);
    const billData = await billRes.json() as any;
    expect(billData.totalAmountPaise).toBe(500000);

    // Balance deducted exactly once
    const newBalance = (env.DB.raw
      .prepare("SELECT available_paise FROM financial_accounts WHERE id = ?")
      .get(empAccId) as any).available_paise;
    expect(newBalance).toBe(prevBalance - 500000);

    // Verify workspace query reads bill expense with 0 fake items
    const wsRes2 = await app.request("http://localhost/api/employee-money-management/workspace", {
      headers: emp.headers,
    }, env);
    const wsData2 = await wsRes2.json() as any;
    const recordedBill = wsData2.purchases.find((p: any) => p.id === billData.id);
    expect(recordedBill).toBeDefined();
    expect(recordedBill.totalAmountPaise).toBe(500000);
    expect(recordedBill.items).toHaveLength(0);
  });
});
