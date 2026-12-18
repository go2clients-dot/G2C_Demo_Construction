import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { adminRoutes } from "./admin";

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
      updated_by TEXT
    );
  `);

  return {
    raw: db,
    prepare(query: string) {
      return {
        _query: query,
        _bindings: [] as any[],
        bind(...values: any[]) {
          const s = Object.create(this);
          s._bindings = values.map((v: any) => (typeof v === "boolean" ? (v ? 1 : 0) : v));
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
  };
}

function buildTestApp(db: any, currentUser: any) {
  const app = new Hono<{ Bindings: any; Variables: any }>();
  app.use("*", async (c, next) => {
    c.env = {
      DB: db,
      ENVIRONMENT: "development",
    };
    c.set("user", currentUser);
    await next();
  });
  app.onError((error: any, context) => {
    const message = error instanceof Error ? error.message : String(error);
    const status = error?.status || 500;
    return context.json({ error: { code: error.code || "API_ERROR", message } }, status);
  });
  app.route("/api/admin", adminRoutes);
  return app;
}

describe("Company Branding API", () => {
  const adminUser = {
    id: "usr_admin_1",
    role: "ADMIN",
    email: "admin@tavattam.com",
    permissions: ["settings.manage"],
  };

  const employeeUser = {
    id: "usr_emp_1",
    role: "EMPLOYEE",
    email: "emp@tavattam.com",
    permissions: [],
  };

  it("1. returns default branding when no custom branding is configured", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, employeeUser);

    const res = await app.request("http://localhost/api/admin/branding");
    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body.companyName).toBe("G2C Construction");
    expect(body.companySubtitle).toBe("CONSTRUCTION MANAGEMENT ERP");
    expect(body.logoUrl).toBeNull();
    expect(body.hasCustomLogo).toBe(false);
  });

  it("2. allows authorized administrator to update company name and subtitle", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, adminUser);

    const res = await app.request("http://localhost/api/admin/branding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companyName: "Acme Infra",
        companySubtitle: "Enterprise Builders",
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body.success).toBe(true);
    expect(body.branding.companyName).toBe("Acme Infra");
    expect(body.branding.companySubtitle).toBe("Enterprise Builders");

    // Verify persistence in system_settings table
    const getRes = await app.request("http://localhost/api/admin/branding");
    const getBody = await getRes.json<any>();
    expect(getBody.companyName).toBe("Acme Infra");
    expect(getBody.companySubtitle).toBe("Enterprise Builders");
  });

  it("3. rejects branding updates from non-administrator employees", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, employeeUser);

    const res = await app.request("http://localhost/api/admin/branding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companyName: "Hacked Name",
      }),
    });

    expect(res.status).toBe(403);
    const body = await res.json<any>();
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("4. handles multipart form logo upload and retrieves logo", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, adminUser);

    const formData = new FormData();
    formData.append("companyName", "Mega Builders");
    formData.append("companySubtitle", "Commercial Projects");
    const dummyPng = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "logo.png", {
      type: "image/png",
    });
    formData.append("logo", dummyPng);

    const postRes = await app.request("http://localhost/api/admin/branding", {
      method: "POST",
      body: formData,
    });

    expect(postRes.status).toBe(200);
    const postBody = await postRes.json<any>();
    expect(postBody.branding.companyName).toBe("Mega Builders");
    expect(postBody.branding.hasCustomLogo).toBe(true);
    expect(postBody.branding.logoUrl).toContain("/api/admin/branding/logo");

    // Fetch the uploaded logo
    const logoRes = await app.request("http://localhost/api/admin/branding/logo");
    expect(logoRes.status).toBe(200);
    expect(logoRes.headers.get("Content-Type")).toBe("image/png");
  });

  it("5. rejects unsupported logo file types", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, adminUser);

    const formData = new FormData();
    formData.append("companyName", "Test Corp");
    const badFile = new File(["dummy text"], "test.txt", { type: "text/plain" });
    formData.append("logo", badFile);

    const res = await app.request("http://localhost/api/admin/branding", {
      method: "POST",
      body: formData,
    });

    expect(res.status).toBe(422);
    const body = await res.json<any>();
    expect(body.error.code).toBe("INVALID_FILE_TYPE");
  });

  it("6. supports removing the custom logo and reverting to default icon", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, adminUser);

    // First upload a logo
    const formData = new FormData();
    formData.append("companyName", "Apex Corp");
    const dummyPng = new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (c) => c.charCodeAt(0))], "logo.png", { type: "image/png" });
    formData.append("logo", dummyPng);
    await app.request("http://localhost/api/admin/branding", { method: "POST", body: formData });

    // Remove the logo
    const removeRes = await app.request("http://localhost/api/admin/branding/logo", {
      method: "DELETE",
    });
    expect(removeRes.status).toBe(200);

    const getRes = await app.request("http://localhost/api/admin/branding");
    const getBody = await getRes.json<any>();
    expect(getBody.hasCustomLogo).toBe(false);
    expect(getBody.logoUrl).toBeNull();
    expect(getBody.companyName).toBe("Apex Corp");
  });
});
