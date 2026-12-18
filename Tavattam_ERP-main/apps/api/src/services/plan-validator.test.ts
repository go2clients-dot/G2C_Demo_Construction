import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  validateActivePlan,
  getActivePlan,
  requirePlanFeature,
  requireAnyPlanFeature,
  secureConstantTimeEqual,
  PLAN_TOKENS,
} from "./plan-validator.service";
import { PLAN_FEATURE_CONFIG } from "../config/plan-features";
import { requireModule, requireRole } from "../middleware/auth";
import { ApiError } from "../lib/http";
import type { AppBindings, Env, AuthUser } from "../types";

function createTestDatabase() {
  const db = new DatabaseSync(":memory:");

  // Apply baseline schema migrations
  const m0 = readFileSync(
    resolve(process.cwd(), "packages/database/migrations/0000_watery_venom.sql"),
    "utf8"
  );
  for (const stmt of m0.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) db.exec(trimmed);
  }

  // Apply Plan table migration 0037
  const m37 = readFileSync(
    resolve(process.cwd(), "packages/database/migrations/0037_plan_table.sql"),
    "utf8"
  );
  for (const stmt of m37.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) db.exec(trimmed);
  }

  return db;
}

function createMockD1(db: DatabaseSync): D1Database {
  return {
    prepare(query: string) {
      return {
        bind(...params: unknown[]) {
          return {
            async first<T = unknown>(col?: string): Promise<T | null> {
              const stmt = db.prepare(query);
              const row = stmt.get(...(params as any[])) as any;
              if (!row) return null;
              if (col) return row[col] ?? null;
              return row as T;
            },
            async all<T = unknown>(): Promise<{ results: T[] }> {
              const stmt = db.prepare(query);
              const rows = stmt.all(...(params as any[])) as any[];
              return { results: rows as T[] };
            },
            async run(): Promise<{ success: boolean }> {
              const stmt = db.prepare(query);
              stmt.run(...(params as any[]));
              return { success: true };
            },
          };
        },
        async first<T = unknown>(col?: string): Promise<T | null> {
          const stmt = db.prepare(query);
          const row = stmt.get() as any;
          if (!row) return null;
          if (col) return row[col] ?? null;
          return row as T;
        },
        async all<T = unknown>(): Promise<{ results: T[] }> {
          const stmt = db.prepare(query);
          const rows = stmt.all() as any[];
          return { results: rows as T[] };
        },
        async run(): Promise<{ success: boolean }> {
          const stmt = db.prepare(query);
          stmt.run();
          return { success: true };
        },
      } as unknown as D1PreparedStatement;
    },
    async batch() {
      return [];
    },
    async exec(query: string) {
      db.exec(query);
      return { count: 1, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
  } as unknown as D1Database;
}

describe("Plan-Based Feature Access System — Verification", () => {
  describe("1. Database Level Enforcement (Migration 0037)", () => {
    it("Plan table has exactly one column: plan_token", () => {
      const db = createTestDatabase();
      const columns = db.prepare("PRAGMA table_info('Plan')").all() as any[];
      expect(columns).toHaveLength(1);
      expect(columns[0].name).toBe("plan_token");
      expect(columns[0].type.toUpperCase()).toBe("TEXT");
      expect(columns[0].notnull).toBe(1);
    });

    it("Allows exactly one active record; rejects second INSERT at database level", () => {
      const db = createTestDatabase();

      // First insert succeeds
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BASIC}')`);
      const count = db.prepare('SELECT COUNT(*) as c FROM "Plan"').get() as any;
      expect(count.c).toBe(1);

      // Second insert must be aborted by the database trigger
      expect(() => {
        db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.STANDARD}')`);
      }).toThrow(/Only one plan record is allowed in the Plan table/);

      // Row count remains 1
      const countAfter = db.prepare('SELECT COUNT(*) as c FROM "Plan"').get() as any;
      expect(countAfter.c).toBe(1);
    });

    it("Allows in-place UPDATE of the single record", () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BASIC}')`);

      db.exec(`UPDATE "Plan" SET plan_token = '${PLAN_TOKENS.BUSINESS}'`);
      const row = db.prepare('SELECT plan_token FROM "Plan"').get() as any;
      expect(row.plan_token).toBe(PLAN_TOKENS.BUSINESS);
    });

    it("Allows DELETE and re-insert of a new record", () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BASIC}')`);
      db.exec('DELETE FROM "Plan"');

      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.STANDARD}')`);
      const row = db.prepare('SELECT plan_token FROM "Plan"').get() as any;
      expect(row.plan_token).toBe(PLAN_TOKENS.STANDARD);
    });
  });

  describe("2. Backend Plan Validation Logic", () => {
    it("Resolves Basic activation key to BASIC", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BASIC}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;

      const result = await validateActivePlan(env);
      expect(result.valid).toBe(true);
      expect(result.plan).toBe("BASIC");
      expect(result.features).toEqual(PLAN_FEATURE_CONFIG.BASIC);
      expect(result.features).toContain("dashboard");
      expect(result.features).toContain("projects");
      expect(result.features).not.toContain("payroll_management");
      expect(result.features).not.toContain("employee_attendance_automation");
    });

    it("Resolves Standard activation key to STANDARD", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.STANDARD}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;

      const result = await validateActivePlan(env);
      expect(result.valid).toBe(true);
      expect(result.plan).toBe("STANDARD");
      expect(result.features).toEqual(PLAN_FEATURE_CONFIG.STANDARD);
      expect(result.features).toContain("departments");
      expect(result.features).toContain("labour_management");
      expect(result.features).not.toContain("payroll_management");
      expect(result.features).not.toContain("employee_tracking");
      expect(result.features).not.toContain("employee_attendance_automation");
    });

    it("Resolves Business activation key to BUSINESS", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BUSINESS}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;

      const result = await validateActivePlan(env);
      expect(result.valid).toBe(true);
      expect(result.plan).toBe("BUSINESS");
      expect(result.features).toEqual(PLAN_FEATURE_CONFIG.BUSINESS);
      expect(result.features).toContain("payroll_management");
      expect(result.features).toContain("employee_tracking");
      expect(result.features).toContain("employee_attendance_automation");
      expect(result.features).toContain("money_management");
    });

    it("Rejects invalid activation keys and never defaults to BUSINESS", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('totally-invalid-key-999')`);
      const env = { DB: createMockD1(db) } as unknown as Env;

      const result = await validateActivePlan(env);
      expect(result.valid).toBe(false);
      expect(result.plan).toBeNull();
      expect(result.features).toEqual([]);
      expect(result.error).toBe("INVALID_PLAN_TOKEN");
    });

    it("Rejects empty or whitespace-only database activation key", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('   ')`);
      const env = { DB: createMockD1(db) } as unknown as Env;

      const result = await validateActivePlan(env);
      expect(result.valid).toBe(false);
      expect(result.plan).toBeNull();
      expect(result.features).toEqual([]);
      expect(result.error).toBe("PLAN_TOKEN_EMPTY_OR_MISSING");
    });

    it("Rejects missing database record (empty Plan table)", async () => {
      const db = createTestDatabase();
      const env = { DB: createMockD1(db) } as unknown as Env;

      const result = await validateActivePlan(env);
      expect(result.valid).toBe(false);
      expect(result.plan).toBeNull();
      expect(result.features).toEqual([]);
      expect(result.error).toBe("PLAN_TOKEN_EMPTY_OR_MISSING");
    });

    it("Works independently without any Cloudflare Worker plan secrets in env", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BUSINESS}')`);

      // Environment contains ONLY the DB binding, zero plan secret keys
      const envWithoutSecrets = {
        DB: createMockD1(db),
      } as unknown as Env;

      const result = await validateActivePlan(envWithoutSecrets);
      expect(result.valid).toBe(true);
      expect(result.plan).toBe("BUSINESS");
      expect(result.features).toEqual(PLAN_FEATURE_CONFIG.BUSINESS);
    });

    it("Reflects plan upgrade/downgrade immediately without stale caching", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BASIC}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;

      // 1. Initially Basic
      const res1 = await validateActivePlan(env);
      expect(res1.plan).toBe("BASIC");

      // 2. Upgraded to Standard in DB
      db.exec(`UPDATE "Plan" SET plan_token = '${PLAN_TOKENS.STANDARD}'`);
      const res2 = await validateActivePlan(env);
      expect(res2.plan).toBe("STANDARD");

      // 3. Upgraded to Business in DB
      db.exec(`UPDATE "Plan" SET plan_token = '${PLAN_TOKENS.BUSINESS}'`);
      const res3 = await validateActivePlan(env);
      expect(res3.plan).toBe("BUSINESS");

      // 4. Downgraded to Basic in DB
      db.exec(`UPDATE "Plan" SET plan_token = '${PLAN_TOKENS.BASIC}'`);
      const res4 = await validateActivePlan(env);
      expect(res4.plan).toBe("BASIC");
    });

    it("Existing business data remains unaffected when changing plans", async () => {
      const db = createTestDatabase();
      // Insert business data in users table
      db.exec(`
        INSERT INTO users (id, email, password_hash, role, display_name, must_change_password)
        VALUES ('user-biz-1', 'lead.architect@tavattam.com', 'hash123', 'ARCHITECT', 'Lead Architect', 0);
      `);
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BUSINESS}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;

      // Plan is Business
      const businessPlan = await validateActivePlan(env);
      expect(businessPlan.plan).toBe("BUSINESS");

      // Downgrade to Basic
      db.exec(`UPDATE "Plan" SET plan_token = '${PLAN_TOKENS.BASIC}'`);
      const basicPlan = await validateActivePlan(env);
      expect(basicPlan.plan).toBe("BASIC");

      // User data is intact
      const userRow = db.prepare("SELECT * FROM users WHERE id = 'user-biz-1'").get() as any;
      expect(userRow).toBeTruthy();
      expect(userRow.display_name).toBe("Lead Architect");
      expect(userRow.role).toBe("ARCHITECT");

      // Upgrade back to Business
      db.exec(`UPDATE "Plan" SET plan_token = '${PLAN_TOKENS.BUSINESS}'`);
      const restoredUser = db.prepare("SELECT * FROM users WHERE id = 'user-biz-1'").get() as any;
      expect(restoredUser.display_name).toBe("Lead Architect");
    });
  });

  describe("3. Timing-Safe Comparison Utility", () => {
    it("Accurately matches identical strings and rejects different strings", async () => {
      expect(await secureConstantTimeEqual("my-secret-key-123", "my-secret-key-123")).toBe(true);
      expect(await secureConstantTimeEqual("my-secret-key-123", "my-secret-key-124")).toBe(false);
      expect(await secureConstantTimeEqual("short", "much-longer-string-comparison")).toBe(false);
      expect(await secureConstantTimeEqual("", "")).toBe(true);
      expect(await secureConstantTimeEqual("a", "")).toBe(false);
    });
  });

  describe("4. Backend Feature Protection & Authorization Enforcement", () => {
    function createMockApp(env: Env, userRole: AuthUser["role"] = "ADMIN", userModules: any[] = ["projects", "payroll_management", "money_management"]) {
      const app = new Hono<AppBindings>();

      const mockUser: AuthUser = {
        id: "test-user-1",
        email: "admin@tavattam.com",
        displayName: "Test Admin",
        role: userRole,
        permissions: ["projects.read" as any, "users.read" as any],
        modules: userModules,
        department: null,
        mustChangePassword: false,
        employeeId: null,
        employeeCode: null,
        clientId: null,
      };

      app.use("*", async (c, next) => {
        c.set("user", mockUser);
        c.set("sessionId", "session-1");
        c.set("csrfToken", "csrf-1");
        await next();
      });

      app.onError((error, c) => {
        if (error instanceof ApiError) {
          return c.json({ error: { code: error.code, message: error.message } }, error.status as any);
        }
        return c.json({ error: { code: "INTERNAL_ERROR", message: (error as Error).message } }, 500);
      });

      // Protected route guarded by requirePlanFeature
      app.get("/api/payroll/records", requirePlanFeature("payroll_management"), (c) => {
        return c.json({ allowed: true });
      });

      // Route guarded by requireModule (checks both Plan Permission AND User Role Permission)
      app.get("/api/projects", requireModule("projects"), (c) => {
        return c.json({ allowed: true });
      });

      // Essential auth endpoint
      app.get("/api/auth/me", async (c) => {
        const planInfo = await getActivePlan(c);
        return c.json({
          user: c.get("user"),
          csrfToken: c.get("csrfToken"),
          plan: {
            name: planInfo.plan,
            features: planInfo.features,
            valid: planInfo.valid,
          },
        });
      });

      return app;
    }

    it("Blocks direct API access to restricted features with HTTP 403 on BASIC plan", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BASIC}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;
      const app = createMockApp(env, "SUPER_ADMIN"); // Even SUPER_ADMIN is guarded by plan features

      // Payroll is not in BASIC plan
      const res = await app.request("/api/payroll/records", {}, env);
      expect(res.status).toBe(403);
      const data = await res.json() as any;
      expect(data.error.code).toBe("PLAN_FEATURE_UNAVAILABLE");
    });

    it("Allows direct API access to permitted features on BASIC plan", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BASIC}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;
      const app = createMockApp(env, "ADMIN");

      // Projects is in BASIC plan
      const res = await app.request("/api/projects", {}, env);
      expect(res.status).toBe(200);
      const data = await res.json() as any;
      expect(data.allowed).toBe(true);
    });

    it("Allows direct API access to business features on BUSINESS plan", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BUSINESS}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;
      const app = createMockApp(env, "ADMIN");

      // Payroll is allowed on BUSINESS plan
      const res = await app.request("/api/payroll/records", {}, env);
      expect(res.status).toBe(200);
      const data = await res.json() as any;
      expect(data.allowed).toBe(true);
    });

    it("Plan permission satisfies AND condition: user without role permission is still blocked", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BUSINESS}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;
      // User has employee role and does NOT have 'projects' module assigned
      const app = createMockApp(env, "EMPLOYEE", []);

      const res = await app.request("/api/projects", {}, env);
      expect(res.status).toBe(403);
      const data = await res.json() as any;
      expect(data.error.code).toBe("MODULE_ACCESS_DENIED");
    });

    it("Essential auth endpoints remain accessible when activation key is invalid", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('invalid-key')`);
      const env = { DB: createMockD1(db) } as unknown as Env;
      const app = createMockApp(env, "ADMIN");

      const res = await app.request("/api/auth/me", {}, env);
      expect(res.status).toBe(200);
      const data = await res.json() as any;
      expect(data.user).toBeTruthy();
      expect(data.plan.valid).toBe(false);
      expect(data.plan.name).toBeNull();
      expect(data.plan.features).toEqual([]);
    });

    it("Never exposes activation keys in /auth/me API response", async () => {
      const db = createTestDatabase();
      db.exec(`INSERT INTO "Plan" (plan_token) VALUES ('${PLAN_TOKENS.BUSINESS}')`);
      const env = { DB: createMockD1(db) } as unknown as Env;
      const app = createMockApp(env, "ADMIN");

      const res = await app.request("/api/auth/me", {}, env);
      expect(res.status).toBe(200);
      const rawText = await res.text();

      // Ensure hardcoded plan tokens are strictly absent from API response
      expect(rawText).not.toContain(PLAN_TOKENS.BASIC);
      expect(rawText).not.toContain(PLAN_TOKENS.STANDARD);
      expect(rawText).not.toContain(PLAN_TOKENS.BUSINESS);
    });
  });
});
