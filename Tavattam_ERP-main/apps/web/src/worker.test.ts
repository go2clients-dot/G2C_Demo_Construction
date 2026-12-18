import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import worker, { type WorkerEnv } from "./worker";

describe("Frontend Worker & Same-Origin API Proxy", () => {
  it("1. Proxies /api/* requests to env.API with preserved method, headers, and body", async () => {
    let capturedRequest: Request | null = null;

    const mockApi = {
      fetch: vi.fn(async (req: Request | string) => {
        capturedRequest = req as Request;
        return new Response(JSON.stringify({ csrfToken: "csrf-test-token-123" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": "tavattam_session=test-token-abc; Path=/; HttpOnly; SameSite=Strict; Secure",
          },
        });
      }),
    };

    const env: WorkerEnv = {
      API: mockApi,
    };

    const clientRequest = new Request("https://g2c-demo-construction-dev.workers.dev/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Cookie": "prior_cookie=old-val",
        "X-CSRF-Token": "prior-csrf",
      },
      body: JSON.stringify({ identifier: "admin@test.local", password: "Password123!" }),
    });

    const response = await worker.fetch(clientRequest, env);

    expect(mockApi.fetch).toHaveBeenCalledTimes(1);
    expect(capturedRequest).not.toBeNull();
    expect(capturedRequest!.method).toBe("POST");
    expect(new URL(capturedRequest!.url).pathname).toBe("/api/auth/login");
    expect(capturedRequest!.headers.get("Cookie")).toBe("prior_cookie=old-val");
    expect(capturedRequest!.headers.get("X-CSRF-Token")).toBe("prior-csrf");
    expect(capturedRequest!.headers.get("Content-Type")).toBe("application/json");

    // Verify response status and Set-Cookie preservation
    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toBe(
      "tavattam_session=test-token-abc; Path=/; HttpOnly; SameSite=Strict; Secure"
    );
    const body = (await response.json()) as { csrfToken: string };
    expect(body.csrfToken).toBe("csrf-test-token-123");
  });

  it("2. Preserves GET requests, query parameters and credentials on authenticated endpoints", async () => {
    let capturedUrl = "";
    let capturedCookie = "";

    const mockApi = {
      fetch: vi.fn(async (req: Request | string) => {
        const r = req as Request;
        capturedUrl = r.url;
        capturedCookie = r.headers.get("Cookie") ?? "";
        return new Response(JSON.stringify({ user: { id: "user-1", email: "admin@test.local" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    };

    const env: WorkerEnv = { API: mockApi };

    const req = new Request("https://g2c-demo-construction-dev.workers.dev/api/projects?status=ACTIVE&search=villa", {
      method: "GET",
      headers: {
        Cookie: "tavattam_session=session-xyz-987",
      },
    });

    const response = await worker.fetch(req, env);

    expect(response.status).toBe(200);
    expect(capturedUrl).toBe("https://g2c-demo-construction-dev.workers.dev/api/projects?status=ACTIVE&search=villa");
    expect(capturedCookie).toBe("tavattam_session=session-xyz-987");
  });

  it("3. Returns 503 SERVICE_UNAVAILABLE when API service binding is missing", async () => {
    const env: WorkerEnv = {}; // No API binding

    const req = new Request("https://g2c-demo-construction-dev.workers.dev/api/health", { method: "GET" });
    const response = await worker.fetch(req, env);

    expect(response.status).toBe(503);
    const body = (await response.json()) as any;
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
  });

  it("4. Returns 502 PROXY_ERROR when API service binding fetch throws", async () => {
    const env: WorkerEnv = {
      API: {
        fetch: vi.fn(async () => {
          throw new Error("Downstream worker timeout or connection drop");
        }),
      },
    };

    const req = new Request("https://g2c-demo-construction-dev.workers.dev/api/health", { method: "GET" });
    const response = await worker.fetch(req, env);

    expect(response.status).toBe(502);
    const body = (await response.json()) as any;
    expect(body.error.code).toBe("PROXY_ERROR");
  });

  it("5. Non-API requests fall back to env.ASSETS for static asset serving and SPA routing", async () => {
    let capturedAssetPath = "";

    const mockAssets = {
      fetch: vi.fn(async (req: Request | string) => {
        const r = req as Request;
        capturedAssetPath = new URL(r.url).pathname;
        if (capturedAssetPath === "/assets/index.js") {
          return new Response("console.log('app');", {
            status: 200,
            headers: { "Content-Type": "application/javascript" },
          });
        }
        // SPA fallback returns index.html for client-side routes
        return new Response("<!DOCTYPE html><html><body><div id='root'></div></body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }),
    };

    const env: WorkerEnv = {
      ASSETS: mockAssets,
      API: { fetch: vi.fn() },
    };

    // Static asset fetch
    const assetReq = new Request("https://g2c-demo-construction-dev.workers.dev/assets/index.js", { method: "GET" });
    const assetRes = await worker.fetch(assetReq, env);
    expect(assetRes.status).toBe(200);
    expect(capturedAssetPath).toBe("/assets/index.js");

    // Client-side SPA route (e.g. /login or /dashboard)
    const spaReq = new Request("https://g2c-demo-construction-dev.workers.dev/dashboard/projects", { method: "GET" });
    const spaRes = await worker.fetch(spaReq, env);
    expect(spaRes.status).toBe(200);
    expect(capturedAssetPath).toBe("/dashboard/projects");
    const html = await spaRes.text();
    expect(html).toContain("<div id='root'></div>");
  });

  it("6. Returns 404 when non-API route is requested and env.ASSETS is missing", async () => {
    const env: WorkerEnv = {};
    const req = new Request("https://g2c-demo-construction-dev.workers.dev/some-unknown-path", { method: "GET" });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(404);
  });
});

function parseJsonc(content: string) {
  let inString = false;
  let inComment = false;
  let inMultiComment = false;
  let result = "";

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1];

    if (inComment) {
      if (ch === "\n") {
        inComment = false;
        result += ch;
      }
      continue;
    }

    if (inMultiComment) {
      if (ch === "*" && next === "/") {
        inMultiComment = false;
        i++;
      }
      continue;
    }

    if (inString) {
      result += ch;
      if (ch === "\\" && next) {
        result += next;
        i++;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      inComment = true;
      i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      inMultiComment = true;
      i++;
      continue;
    }

    result += ch;
  }

  result = result.replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(result);
}

describe("Environment Isolation & Binding Verification", () => {
  it("7. Ensures frontend wrangler configuration enforces strict environment isolation", () => {
    const webConfigContent = readFileSync(resolve(process.cwd(), "apps/web/wrangler.jsonc"), "utf8");
    const webConfig = parseJsonc(webConfigContent);

    // Verify main worker entrypoint and assets config
    expect(webConfig.main).toBe("src/worker.ts");
    expect(webConfig.assets.directory).toBe("./dist");
    expect(webConfig.assets.binding).toBe("ASSETS");
    expect(webConfig.assets.not_found_handling).toBe("single-page-application");
    expect(
      webConfig.assets.run_worker_first === true ||
        (Array.isArray(webConfig.assets.run_worker_first) &&
          webConfig.assets.run_worker_first.includes("/api/*"))
    ).toBe(true);

    // Verify Testing environment (dev) calls only g2c-demo-construction-api-dev
    const devService = webConfig.env.dev.services.find((s: any) => s.binding === "API");
    expect(webConfig.env.dev.name).toBe("g2c-demo-construction-dev");
    expect(devService).toBeDefined();
    expect(devService.service).toBe("g2c-demo-construction-api-dev");

    // Verify Production environment calls only g2c-demo-construction-api
    const prodService = webConfig.env.production.services.find((s: any) => s.binding === "API");
    expect(webConfig.env.production.name).toBe("g2c-demo-construction");
    expect(prodService).toBeDefined();
    expect(prodService.service).toBe("g2c-demo-construction-api");

    // Verify NO D1 database or R2 bucket bindings on the frontend worker
    expect(webConfig.d1_databases).toBeUndefined();
    expect(webConfig.r2_buckets).toBeUndefined();
    expect(webConfig.env.dev.d1_databases).toBeUndefined();
    expect(webConfig.env.dev.r2_buckets).toBeUndefined();
    expect(webConfig.env.production.d1_databases).toBeUndefined();
    expect(webConfig.env.production.r2_buckets).toBeUndefined();
  });

  it("8. Ensures API wrangler configuration keeps D1 and R2 strictly isolated per environment", () => {
    const apiConfigContent = readFileSync(resolve(process.cwd(), "apps/api/wrangler.jsonc"), "utf8");
    const apiConfig = parseJsonc(apiConfigContent);

    // Dev API Worker uses dev D1 and dev R2
    const devD1 = apiConfig.env.dev.d1_databases.find((d: any) => d.binding === "DB");
    expect(apiConfig.env.dev.name).toBe("g2c-demo-construction-api-dev");
    expect(apiConfig.env.dev.vars.WEB_ORIGIN).toBe("https://g2c-demo-construction-dev.go2clients.workers.dev");
    expect(devD1.database_name).toBe("g2c-demo-construction-db-dev");
    expect(devD1.database_id).toBe("74aa3ee1-f90f-4ea6-807e-e464da4192ee");
    const devR2 = apiConfig.env.dev.r2_buckets.find((r: any) => r.binding === "DOCUMENTS");
    expect(devR2.bucket_name).toBe("g2c-demo-construction-assets-dev");

    // Production API Worker uses live D1 and live R2
    const prodD1 = apiConfig.env.production.d1_databases.find((d: any) => d.binding === "DB");
    expect(apiConfig.env.production.name).toBe("g2c-demo-construction-api");
    expect(apiConfig.env.production.vars.WEB_ORIGIN).toBe("https://g2c-demo-construction.go2clients.workers.dev");
    expect(prodD1.database_name).toBe("g2c-demo-construction-db");
    expect(prodD1.database_id).toBe("7cbe5765-1c66-481f-9b3f-7d6f9da2bca9");
    const prodR2 = apiConfig.env.production.r2_buckets.find((r: any) => r.binding === "DOCUMENTS");
    expect(prodR2.bucket_name).toBe("g2c-demo-construction-assets");
    expect(devD1.database_id).not.toBe(prodD1.database_id);
    expect(devR2.bucket_name).not.toBe(prodR2.bucket_name);
  });
});
