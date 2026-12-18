import { ATTENDANCE_EDGE_IP, directAttendanceEdgeIp } from "@tavattam/shared";

export interface ServiceBindingFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS?: ServiceBindingFetcher;
  API?: ServiceBindingFetcher;
  DEPLOYED_COMMIT?: string;
}

function withDeploymentRevision(response: Response, env: WorkerEnv) {
  if (!env.DEPLOYED_COMMIT) return response;
  const headers = new Headers(response.headers);
  headers.set("X-Deployment-Revision", env.DEPLOYED_COMMIT);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    // Route /api/* requests to the bound API worker
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      if (!env.API) {
        return new Response(
          JSON.stringify({
            error: {
              code: "SERVICE_UNAVAILABLE",
              message: "API service binding is not configured",
            },
          }),
          {
            status: 503,
            headers: { "Content-Type": "application/json" },
          }
        );
      }

      try {
        // Forward the request directly to the API worker.
        // This preserves the HTTP method, headers (including Cookie and X-CSRF-Token),
        // and streaming request body, while returning the exact response (including Set-Cookie).
        if (/^\/api\/employee-attendance\/(?:check-in|check-out|self|self-verify|settings\/current-ip|overtime-sessions\/(?:start|stop)|capture-verification\/(?:check-in|check-out|overtime-start|overtime-stop))$/.test(url.pathname)) {
          const incoming = request as Request & { cf?: Record<string, unknown> };
          // Carry the verified edge value in binding metadata, which HTTP clients cannot set.
          const init = { cf: { ...incoming.cf, [ATTENDANCE_EDGE_IP]: directAttendanceEdgeIp(incoming) } };
          return withDeploymentRevision(await env.API.fetch(new Request(request, init as RequestInit)), env);
        }
        return withDeploymentRevision(await env.API.fetch(request), env);
      } catch (error) {
        console.error("API proxy error:", error);
        return withDeploymentRevision(new Response(
          JSON.stringify({
            error: {
              code: "PROXY_ERROR",
              message: "Failed to communicate with API worker",
            },
          }),
          {
            status: 502,
            headers: { "Content-Type": "application/json" },
          }
        ), env);
      }
    }

    if (!env.ASSETS) {
      return withDeploymentRevision(new Response("Not Found", { status: 404 }), env);
    }

    // Ensure missing /assets/* requests return an actual 404 rather than HTML via SPA fallback
    if (url.pathname.startsWith("/assets/")) {
      const assetRes = await env.ASSETS.fetch(request);
      const contentType = assetRes.headers.get("content-type") || "";

      if (contentType.includes("text/html")) {
        return withDeploymentRevision(new Response("Asset Not Found", {
          status: 404,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
          },
        }), env);
      }

      return withDeploymentRevision(assetRes, env);
    }

    // Fall back to static asset serving and SPA routing for application routes
    const pageRes = await env.ASSETS.fetch(request);
    const contentType = pageRes.headers.get("content-type") || "";

    // Configure HTML to revalidate appropriately so updated asset references take effect immediately
    if (contentType.includes("text/html")) {
      const headers = new Headers(pageRes.headers);
      headers.set("Cache-Control", "no-cache, must-revalidate");
      headers.set("Pragma", "no-cache");
      return withDeploymentRevision(new Response(pageRes.body, {
        status: pageRes.status,
        headers,
      }), env);
    }

    return withDeploymentRevision(pageRes, env);
  },
};
