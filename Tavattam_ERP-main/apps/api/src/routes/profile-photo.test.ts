import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { userRoutes } from "./users";
import { authRoutes } from "./auth";
import { adminRoutes } from "./admin";

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY NOT NULL,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      avatar_r2_key TEXT,
      is_active INTEGER DEFAULT 1 NOT NULL,
      must_change_password INTEGER DEFAULT 0 NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_audit_logs (
      id TEXT PRIMARY KEY NOT NULL,
      actor_id TEXT,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      outcome TEXT NOT NULL,
      ip_hash TEXT,
      context_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
    );

    INSERT INTO users (id, email, password_hash, role, display_name)
    VALUES ('user_1', 'user1@tavattam.com', 'hash1', 'EMPLOYEE', 'Ravi Kumar');

    INSERT INTO users (id, email, password_hash, role, display_name)
    VALUES ('user_2', 'user2@tavattam.com', 'hash2', 'EMPLOYEE', 'Priya Sharma');

    INSERT INTO users (id, email, password_hash, role, display_name)
    VALUES ('admin_1', 'admin@tavattam.com', 'hash3', 'ADMIN', 'Site Administrator');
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
    async batch(statements: any[]) {
      for (const stmt of statements) {
        await stmt.run();
      }
      return [];
    },
  };
}

// Minimal valid WebP binary header: RIFF + 4 bytes size + WEBP + VP8
function createFakeWebPFile(name = "test.webp"): File {
  const buffer = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x24, 0x00, 0x00, 0x00, // file length
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x56, 0x50, 0x38, 0x20, // VP8
    0x18, 0x00, 0x00, 0x00,
    0x30, 0x01, 0x00, 0x9d,
    0x01, 0x2a, 0x20, 0x00,
    0x20, 0x00, 0x02, 0x00,
  ]);
  return new File([buffer], name, { type: "image/webp" });
}

function buildTestApp(db: any, currentUser: any, r2Bucket?: any) {
  const app = new Hono<{ Bindings: any; Variables: any }>();
  app.use("*", async (c, next) => {
    c.env = {
      DB: db,
      DOCUMENTS: r2Bucket,
      ENVIRONMENT: "development",
    };
    c.set("user", currentUser);
    c.set("csrfToken", "test-csrf-token");
    await next();
  });

  app.route("/api/users", userRoutes);
  app.route("/api/auth", authRoutes);
  app.route("/api/admin", adminRoutes);

  app.onError((error: any, context) => {
    const status = error.status || 500;
    return context.json(
      {
        error: {
          code: error.code || "INTERNAL_ERROR",
          message: error.message,
        },
      },
      status
    );
  });

  return app;
}

describe("Profile Photo & Avatar Upload System", () => {
  it("allows user to upload and save profile photo in WebP format", async () => {
    const db = createMockD1();
    const user = { id: "user_1", role: "EMPLOYEE", permissions: [], modules: ["dashboard"] };
    const app = buildTestApp(db, user);

    const formData = new FormData();
    formData.append("file", createFakeWebPFile());

    const res = await app.request("http://localhost/api/auth/profile/photo", {
      method: "POST",
      headers: { "X-CSRF-Token": "test-csrf-token" },
      body: formData,
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.success).toBe(true);
    expect(body.avatarUrl).toContain("/api/users/user_1/avatar");

    const row = await db.prepare("SELECT avatar_url, avatar_r2_key FROM users WHERE id = 'user_1'").first<any>();
    expect(row.avatar_url).toContain("/api/users/user_1/avatar");
    expect(row.avatar_r2_key).toBeDefined();
  });

  it("serves the uploaded avatar image with correct Content-Type header", async () => {
    const db = createMockD1();
    const user = { id: "user_1", role: "EMPLOYEE", permissions: [], modules: ["dashboard"] };
    const app = buildTestApp(db, user);

    // Upload photo first
    const formData = new FormData();
    formData.append("file", createFakeWebPFile());
    await app.request("http://localhost/api/auth/profile/photo", {
      method: "POST",
      headers: { "X-CSRF-Token": "test-csrf-token" },
      body: formData,
    });

    // Request avatar image
    const getRes = await app.request("http://localhost/api/users/user_1/avatar");
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Content-Type")).toBe("image/webp");
    expect(getRes.headers.get("Cache-Control")).toContain("private");
  });

  it("allows user to remove their profile photo", async () => {
    const db = createMockD1();
    const user = { id: "user_1", role: "EMPLOYEE", permissions: [], modules: ["dashboard"] };
    const app = buildTestApp(db, user);

    // Upload
    const formData = new FormData();
    formData.append("file", createFakeWebPFile());
    await app.request("http://localhost/api/auth/profile/photo", {
      method: "POST",
      headers: { "X-CSRF-Token": "test-csrf-token" },
      body: formData,
    });

    // Delete
    const delRes = await app.request("http://localhost/api/auth/profile/photo", {
      method: "DELETE",
      headers: { "X-CSRF-Token": "test-csrf-token" },
    });
    expect(delRes.status).toBe(200);
    const body = (await delRes.json()) as any;
    expect(body.success).toBe(true);

    const row = await db.prepare("SELECT avatar_url, avatar_r2_key FROM users WHERE id = 'user_1'").first<any>();
    expect(row.avatar_url).toBeNull();
    expect(row.avatar_r2_key).toBeNull();

    // Subsequent retrieval should 404
    const getRes = await app.request("http://localhost/api/users/user_1/avatar");
    expect(getRes.status).toBe(404);
  });

  it("rejects non-image files disguised as images with 422 error", async () => {
    const db = createMockD1();
    const user = { id: "user_1", role: "EMPLOYEE", permissions: [], modules: ["dashboard"] };
    const app = buildTestApp(db, user);

    // Text file pretending to be webp
    const fakeFile = new File([new TextEncoder().encode("Hello world this is not an image")], "avatar.webp", {
      type: "image/webp",
    });

    const formData = new FormData();
    formData.append("file", fakeFile);

    const res = await app.request("http://localhost/api/auth/profile/photo", {
      method: "POST",
      headers: { "X-CSRF-Token": "test-csrf-token" },
      body: formData,
    });

    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe("INVALID_IMAGE_FILE");
  });

  it("prevents unauthorized user from updating another user's avatar", async () => {
    const db = createMockD1();
    const user = { id: "user_1", role: "EMPLOYEE", permissions: [], modules: ["dashboard"] };
    const app = buildTestApp(db, user);

    const formData = new FormData();
    formData.append("file", createFakeWebPFile());

    // user_1 attempts to modify user_2's avatar
    const res = await app.request("http://localhost/api/users/user_2/avatar", {
      method: "POST",
      headers: { "X-CSRF-Token": "test-csrf-token" },
      body: formData,
    });

    expect(res.status).toBe(403);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("allows administrators with users.update permission to update another user's avatar", async () => {
    const db = createMockD1();
    const admin = { id: "admin_1", role: "ADMIN", permissions: ["users.update"], modules: ["user_management"] };
    const app = buildTestApp(db, admin);

    const formData = new FormData();
    formData.append("file", createFakeWebPFile());

    // Admin updates user_2's avatar via admin route
    const res = await app.request("http://localhost/api/admin/users/user_2/avatar", {
      method: "POST",
      headers: { "X-CSRF-Token": "test-csrf-token" },
      body: formData,
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.success).toBe(true);

    const row = await db.prepare("SELECT avatar_url FROM users WHERE id = 'user_2'").first<any>();
    expect(row.avatar_url).toContain("/api/users/user_2/avatar");
  });

  it("stores and deletes objects in Cloudflare R2 bucket when DOCUMENTS binding is available", async () => {
    const db = createMockD1();
    const user = { id: "user_1", role: "EMPLOYEE", permissions: [], modules: ["dashboard"] };

    const mockR2Store = new Map<string, { body: ArrayBuffer; httpMetadata: any }>();
    const mockR2 = {
      async put(key: string, value: ArrayBuffer, options: any) {
        mockR2Store.set(key, { body: value, httpMetadata: options?.httpMetadata });
      },
      async get(key: string) {
        const item = mockR2Store.get(key);
        if (!item) return null;
        return {
          body: item.body,
          httpMetadata: item.httpMetadata,
          httpEtag: "test-etag",
        };
      },
      async delete(key: string) {
        mockR2Store.delete(key);
      },
    };

    const app = buildTestApp(db, user, mockR2);

    // Upload
    const formData = new FormData();
    formData.append("file", createFakeWebPFile());
    const uploadRes = await app.request("http://localhost/api/auth/profile/photo", {
      method: "POST",
      headers: { "X-CSRF-Token": "test-csrf-token" },
      body: formData,
    });
    expect(uploadRes.status).toBe(200);

    expect(mockR2Store.size).toBe(1);
    const key = Array.from(mockR2Store.keys())[0]!;
    expect(key).toContain("avatars/user_1_");

    // Fetch via GET
    const getRes = await app.request("http://localhost/api/users/user_1/avatar");
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Content-Type")).toBe("image/webp");

    // Delete
    const delRes = await app.request("http://localhost/api/auth/profile/photo", {
      method: "DELETE",
      headers: { "X-CSRF-Token": "test-csrf-token" },
    });
    expect(delRes.status).toBe(200);
    expect(mockR2Store.size).toBe(0);
  });
});
