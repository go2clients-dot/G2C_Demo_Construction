import { createMiddleware } from "hono/factory";
import { matchedRoutes } from "hono/route";
import { beginRequestAudit, writeSecurityAudit } from "../lib/security-audit";
import type { AppBindings } from "../types";

const dedicatedLogin = "/api/auth/super-admin/login";
const privateLog = "/api/admin/activity-log";
const opaqueId = /^(?:[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}|(?:[a-z]{1,12}_)?[\da-f]{12,64})$/i;
const safeCode = /^[A-Z][A-Z_0-9]{0,79}$/;
const progressRoute = /\/(?:advance|progress|active)$/;
const sensitiveRoute = /\/(?:download|export|login-history|payslips?|salary-statement|documents\/[^/]+\/file)(?:\/|$)/;

async function auditResponse(response: Response, outcome: string) {
  if (!response.headers.get("Content-Type")?.includes("application/json")) return null;
  const reader = response.clone().body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let content = "";
  try {
    while (content.length < 8192) {
      const chunk = await reader.read();
      if (chunk.done) {
        const body = JSON.parse(content + decoder.decode());
        const record = body.payment ?? body.transaction ?? body;
        return {
          failureCode: outcome === "FAILURE" && typeof body.error?.code === "string" && safeCode.test(body.error.code) ? body.error.code : null,
          recordId: typeof record.id === "string" && opaqueId.test(record.id) ? record.id : null,
          replayed: body.replayed === true || record.replayed === true,
        };
      }
      content += decoder.decode(chunk.value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    // Do not wait on cancellation of a cloned stream. The live response still owns its branch.
    void reader.cancel().catch(() => undefined);
  }
  return null;
}

export const auditSuperAdminRequests = createMiddleware<AppBindings>(async (context, next) => {
  const method = context.req.method;
  const path = context.req.path;
  const mutation = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
  if (["HEAD","OPTIONS"].includes(method) || (path.startsWith(privateLog) && !mutation)) return next();

  const request = beginRequestAudit(context.req);
  await next();

  const actor = context.get("user");
  const signIn = path === dedicatedLogin && method === "POST";
  if (actor?.role !== "SUPER_ADMIN" && !signIn) return;
  const status = context.res.status;
  const failure = status >= 400;
  const outcome = failure ? "FAILURE" : "SUCCESS";
  const route = matchedRoutes(context).filter(entry => entry.method===method && !entry.path.includes("*")).at(-1)?.path ?? "";
  // Record intentional exports and reads of protected documents. Skip routine views and polling.
  const disposition = context.res.headers.get("Content-Disposition");
  const sensitiveRead = method === "GET" && (Boolean(disposition) || sensitiveRoute.test(path) ||
    /^\/api\/admin\/users\/[^/]+$/.test(path) ||
    (path.startsWith("/api/payroll/") && context.req.query("format") === "csv"));
  if (!mutation && !sensitiveRead) return;
  if (mutation && progressRoute.test(path)) return;
  if (!failure && (
      ["/api/admin/reset-data","/api/admin/plan-management/activate"].includes(path.replace(/\/$/,"")) ||
      /^\/api\/admin\/plan-management\/[^/]+\/cancel$/.test(path) ||
      route === "/api/admin/projects/:projectId/clients/:clientId/permissions" ||
      route.endsWith("/permissions/impact"))) return;
  if (!failure && status >= 300) return;

  try {
    const candidates = [...request.recorded].filter(([, result]) => result === outcome).map(([id]) => id);
    if (candidates.length && await context.env.DB.prepare(
      "SELECT 1 FROM security_audit_logs WHERE id IN (SELECT value FROM json_each(?)) LIMIT 1",
    ).bind(JSON.stringify(candidates)).first()) return;
    const body = mutation || failure ? await auditResponse(context.res,outcome) : null;
    if (!failure && body?.replayed) return;
    const scope = route.startsWith("/api/") && !route.includes("*")
      ? route.split("/").filter(Boolean).slice(1).filter(part => !part.startsWith(":"))
      : [];
    const [section, module] = scope;
    const businessArea = section==="admin" ? module : section;
    const operation = scope.join("_").toUpperCase().replaceAll("-","_");
    const targetId = body?.recordId ?? Object.values(context.req.param()).find((value): value is string => typeof value === "string" && opaqueId.test(value));
    await writeSecurityAudit(context,{
      actorId:actor?.id,
      action:signIn ? "AUTH_LOGIN" : sensitiveRead ? /^attachment/i.test(disposition ?? "") ? "SENSITIVE_EXPORT" : "SENSITIVE_DATA_ACCESSED"
        : operation ? method + "_" + operation : "ADMIN_REQUEST_REJECTED",
      targetType:(businessArea ?? (signIn ? "USER" : "API")).toUpperCase().replaceAll("-","_"),
      targetId,
      outcome,
      context:{
        method, httpStatus:status, route:scope.length ? route : null,
        failureCode:failure ? body?.failureCode ?? "HTTP_" + status : null,
        ...(signIn ? {portal:"SUPER_ADMIN"} : {}),
      },
    });
  } catch {
    // Response and committed financial records must remain authoritative.
    console.warn("Super Admin activity audit was unavailable.");
  }
});
