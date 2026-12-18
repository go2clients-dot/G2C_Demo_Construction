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
          s._bindings = values.map((v: any) => typeof v === "boolean" ? (v ? 1 : 0) : v);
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

describe("Sidebar Navigation Order API", () => {
  const superAdmin = { id: "usr_super_1", role: "SUPER_ADMIN", email: "admin@tavattam.com" };
  const regularEmployee = { id: "usr_emp_1", role: "SITE_ENGINEER", email: "engineer@tavattam.com" };

  it("returns null order when no custom order has been saved", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, regularEmployee);

    const res = await app.request("/api/admin/sidebar-order");
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.order).toBeNull();
  });

  it("blocks non-SUPER_ADMIN users from saving custom sidebar order", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, regularEmployee);

    const res = await app.request("/api/admin/sidebar-order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order: ["dashboard", "projects", "labours"] }),
    });

    expect(res.status).toBe(403);
  });

  it("allows SUPER_ADMIN to save custom sidebar order and persists it", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, superAdmin);

    const newOrder = [
      "projects",
      "dashboard",
      "departments",
      "labour_management",
      "payroll_management",
    ];

    const putRes = await app.request("/api/admin/sidebar-order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order: newOrder }),
    });

    expect(putRes.status).toBe(200);
    const putBody = await putRes.json() as any;
    expect(putBody.success).toBe(true);
    expect(putBody.order).toEqual(newOrder);

    // Any authenticated user should now read this order
    const empApp = buildTestApp(db, regularEmployee);
    const getRes = await empApp.request("/api/admin/sidebar-order");
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json() as any;
    expect(getBody.order).toEqual(newOrder);
  });

  it("allows SUPER_ADMIN to reset sidebar order to default", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, superAdmin);

    // Save an order first
    await app.request("/api/admin/sidebar-order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order: ["dashboard", "projects"] }),
    });

    // Reset via DELETE
    const delRes = await app.request("/api/admin/sidebar-order", {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    const delBody = await delRes.json() as any;
    expect(delBody.order).toBeNull();
    expect(delBody.labels).toEqual({});

    // Verify GET returns null
    const getRes = await app.request("/api/admin/sidebar-order");
    const getBody = await getRes.json() as any;
    expect(getBody.order).toBeNull();
    expect(getBody.labels).toEqual({});
  });

  it("allows SUPER_ADMIN to save custom module labels and blocks non-super-admins", async () => {
    const db = createMockD1();
    const app = buildTestApp(db, superAdmin);

    const customLabels = {
      user_management: "Employees",
      labour_management: "Labours & Payments",
      manage_stages: "Project Stages",
      money_management: "Company Wallet",
    };

    const putRes = await app.request("/api/admin/sidebar-order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        order: ["dashboard", "user_management", "labour_management"],
        labels: customLabels,
      }),
    });

    expect(putRes.status).toBe(200);
    const putBody = await putRes.json() as any;
    expect(putBody.success).toBe(true);
    expect(putBody.labels).toEqual(customLabels);

    // Regular employee can read the updated labels
    const empApp = buildTestApp(db, regularEmployee);
    const getRes = await empApp.request("/api/admin/sidebar-order");
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json() as any;
    expect(getBody.labels).toEqual(customLabels);

    // Regular employee cannot update labels
    const unauthPutRes = await empApp.request("/api/admin/sidebar-order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        order: ["dashboard"],
        labels: { user_management: "Hacked" },
      }),
    });
    expect(unauthPutRes.status).toBe(403);
  });
});
