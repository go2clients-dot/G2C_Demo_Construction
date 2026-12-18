import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index";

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
    "0036_expand_vendor_details.sql",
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
        async run(): Promise<{ success: boolean }> {
          const stmt = db.prepare(this._query);
          stmt.run(...this._bindings);
          return { success: true };
        },
      };
    },
    async batch(statements: any[]) {
      db.exec("BEGIN TRANSACTION;");
      try {
        const results = [];
        for (const s of statements) {
          const stmt = db.prepare(s._query);
          stmt.run(...s._bindings);
          results.push({ success: true });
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
    BOOTSTRAP_ADMIN_EMAIL: "admin@local.test",
    BOOTSTRAP_ADMIN_PASSWORD: "Admin-Bootstrap-2026!",
  };
}

function parseCookie(cookieHeader: string | null): string {
  if (!cookieHeader) return "";
  const match = cookieHeader.match(/tavattam_session=([^;]+)/);
  return match ? match[1]! : "";
}

async function loginAdmin(env: any) {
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
  const loginRes = await requestFixtureLogin(app, env, {
        email: "admin@local.test",
        password: "Admin-Bootstrap-2026!",
      });
  const loginData = (await loginRes.json()) as any;
  const cookie = parseCookie(loginRes.headers.get("Set-Cookie"));

  await app.request(
    "http://localhost/api/auth/password",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `tavattam_session=${cookie}`,
        "X-CSRF-Token": loginData.csrfToken,
      },
      body: JSON.stringify({
        currentPassword: "Admin-Bootstrap-2026!",
        newPassword: "Admin-Permanent-2026!",
      }),
    },
    env,
  );

  const finalLogin = await requestFixtureLogin(app, env, {
        email: "admin@local.test",
        password: "Admin-Permanent-2026!",
      });
  const finalData = (await finalLogin.json()) as any;
  return {
    cookie: parseCookie(finalLogin.headers.get("Set-Cookie")),
    csrfToken: finalData.csrfToken,
    user: finalData.user,
  };
}

describe("Expanded Vendor Details API & Validation", () => {
  it("rejects a vendor without the mandatory shop location", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    const res = await app.request(
      "http://localhost/api/vendors",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          name: "Minimal Vendor Ltd",
          vendorType: "BUILDING_MATERIALS",
        }),
      },
      env,
    );

    expect(res.status).toBe(422);
  });

  it("creates a vendor with all 10 expanded fields and validates uppercase GSTIN", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    const fullVendorPayload = {
      name: "Sri Lakshmi Enterprises",
      vendorType: "ELECTRICAL",
      description: "Primary electrical wiring contractor and wholesaler",
      shopName: "Sri Lakshmi Electricals & Hardware",
      address: "No 42, Trunk Road, Poonamallee",
      city: "Chennai",
      state: "Tamil Nadu",
      pincode: "600056",
      contactPerson: "Ramesh Kumar",
      phone: "9840123456",
      email: "contact@lakshmienterprises.com",
      gstin: "33aaaaa0000a1z5", // lower-case to verify uppercase normalization
      googleMapsUrl: "https://maps.google.com/?q=13.0489,80.1147",
    };

    const res = await app.request(
      "http://localhost/api/vendors",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify(fullVendorPayload),
      },
      env,
    );

    expect(res.status).toBe(201);
    const data = (await res.json()) as any;
    expect(data.vendor.name).toBe(fullVendorPayload.name);
    expect(data.vendor.shopName).toBe(fullVendorPayload.shopName);
    expect(data.vendor.address).toBe(fullVendorPayload.address);
    expect(data.vendor.city).toBe(fullVendorPayload.city);
    expect(data.vendor.state).toBe(fullVendorPayload.state);
    expect(data.vendor.pincode).toBe("600056");
    expect(data.vendor.contactPerson).toBe("Ramesh Kumar");
    expect(data.vendor.phone).toBe("9840123456");
    expect(data.vendor.email).toBe("contact@lakshmienterprises.com");
    expect(data.vendor.gstin).toBe("33AAAAA0000A1Z5"); // verified uppercase
    expect(data.vendor.googleMapsUrl).toBe(fullVendorPayload.googleMapsUrl);

    // Fetch single vendor via GET /api/vendors/:vendorId
    const getRes = await app.request(
      `http://localhost/api/vendors/${data.vendor.id}`,
      {
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
        },
      },
      env,
    );
    expect(getRes.status).toBe(200);
    const getData = (await getRes.json()) as any;
    expect(getData.vendor.shopName).toBe("Sri Lakshmi Electricals & Hardware");
    expect(getData.vendor.gstin).toBe("33AAAAA0000A1Z5");

    // Fetch list via GET /api/admin/vendors
    const adminListRes = await app.request(
      "http://localhost/api/admin/vendors",
      {
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
        },
      },
      env,
    );
    expect(adminListRes.status).toBe(200);
    const adminListData = (await adminListRes.json()) as any;
    const found = adminListData.items.find((v: any) => v.id === data.vendor.id);
    expect(found).toBeDefined();
    expect(found.shopName).toBe("Sri Lakshmi Electricals & Hardware");
    expect(found.city).toBe("Chennai");
  });

  it("rejects invalid phone number and invalid GSTIN format", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Invalid phone
    const resBadPhone = await app.request(
      "http://localhost/api/vendors",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          name: "Invalid Phone Co",
          vendorType: "HARDWARE",
          phone: "12345", // invalid
        }),
      },
      env,
    );
    expect(resBadPhone.status).toBe(422);

    // Invalid GSTIN
    const resBadGST = await app.request(
      "http://localhost/api/vendors",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          name: "Invalid GST Co",
          vendorType: "HARDWARE",
          gstin: "INVALID_GST", // not 15 chars
        }),
      },
      env,
    );
    expect(resBadGST.status).toBe(422);
  });

  it("accepts and normalizes formatted Indian vendor mobile and landline numbers", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    for (const [name, phone, normalized] of [
      ["Formatted Mobile Vendor", "+91 98401-23456", "9840123456"],
      ["Landline Vendor", "044-2345 6789", "4423456789"],
    ]) {
      const res = await app.request(
        "http://localhost/api/vendors",
        {
          method: "POST",
          headers: {
            Cookie: `tavattam_session=${admin.cookie}`,
            "Content-Type": "application/json",
            "X-CSRF-Token": admin.csrfToken,
          },
          body: JSON.stringify({ name, vendorType: "HARDWARE", phone, address: "Shop 12, Chennai" }),
        },
        env,
      );
      expect(res.status).toBe(201);
      expect(((await res.json()) as any).vendor.phone).toBe(normalized);
    }
  });

  it("updates vendor profile fields via PATCH /api/admin/vendors/:vendorId", async () => {
    const env = createTestEnv();
    const admin = await loginAdmin(env);

    // Create initial vendor
    const createRes = await app.request(
      "http://localhost/api/vendors",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          name: "Original Name",
          vendorType: "PLUMBING",
          address: "12 Main Road, Chennai",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as any;

    // Update with expanded fields
    const patchRes = await app.request(
      `http://localhost/api/admin/vendors/${created.vendor.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: `tavattam_session=${admin.cookie}`,
          "X-CSRF-Token": admin.csrfToken,
        },
        body: JSON.stringify({
          shopName: "Updated Shop Name",
          city: "Bengaluru",
          state: "Karnataka",
          pincode: "560001",
          phone: "9123456789",
          email: "support@updatedshop.com",
        }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);

    // Verify updated vendor
    const getRes = await app.request(
      `http://localhost/api/vendors/${created.vendor.id}`,
      {
        headers: {
          Cookie: `tavattam_session=${admin.cookie}`,
        },
      },
      env,
    );
    expect(getRes.status).toBe(200);
    const updated = (await getRes.json()) as any;
    expect(updated.vendor.shopName).toBe("Updated Shop Name");
    expect(updated.vendor.city).toBe("Bengaluru");
    expect(updated.vendor.state).toBe("Karnataka");
    expect(updated.vendor.pincode).toBe("560001");
    expect(updated.vendor.phone).toBe("9123456789");
    expect(updated.vendor.email).toBe("support@updatedshop.com");
  });
});
