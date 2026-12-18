import { adminResetDataSchema } from "@tavattam/shared";
import { Hono } from "hono";
import { z } from "zod";
import { verifyPassword } from "../lib/crypto";
import { ApiError, parseJson } from "../lib/http";
import { writeSecurityAudit } from "../lib/security-audit";
import { requireRole } from "../middleware/auth";
import { hasResetSchema } from "../services/system-integrity.service";
import { activeReset, advanceReset, latestReset, resetState, startReset } from "../services/erp-reset.service";
import { failResetScheduling } from "../services/erp-reset.service";
import type { AppBindings } from "../types";

export const resetRoutes = new Hono<AppBindings>();
resetRoutes.use("*", requireRole("SUPER_ADMIN"), async (context, next) => {
  context.header("Cache-Control", "private, no-store");
  await next();
});

resetRoutes.get("/active", async context => {
  const configured = await hasResetSchema(context.env.DB) && Boolean(await context.env.DB.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='view' AND name='erp_owner_unclassified_admins'",
  ).first());
  const job = configured ? await activeReset(context.env) : null;
  const owner = Boolean(job && job.actor_id === context.get("user").id);
  const terminal = configured && !job ? await latestReset(context.env, context.get("user").id) : null;
  return context.json({ configured, active: Boolean(job), reset: owner && job ? await resetState(context.env, job) : terminal ? await resetState(context.env, terminal) : null,
    production: context.env.ENVIRONMENT?.toLowerCase() === "production" });
});

resetRoutes.post("/", async context => {
  const actorId = context.get("user").id;
  const environment = context.env.ENVIRONMENT?.toLowerCase();
  if (environment !== "development" && environment !== "production") {
    throw new ApiError(403, "RESET_PROHIBITED", "Data reset is unavailable in this environment.");
  }
  try {
    const input = await parseJson(context, adminResetDataSchema);
    if (environment === "production" && (input.confirmEnvironment ?? input.environmentConfirmation) !== "PRODUCTION") {
      throw new ApiError(400, "CONFIRMATION_REQUIRED", "Type PRODUCTION to confirm a reset in this environment.");
    }
    if (environment === "production" && (process.env.VITEST || process.env.NODE_ENV === "test") &&
      context.env.ALLOW_TEST_RESET_SIMULATION !== "true") {
      throw new ApiError(403, "RESET_PROHIBITED", "Production reset cannot execute during automated testing.");
    }
    const passwordHash = await context.env.DB.prepare("SELECT password_hash FROM users WHERE id=? AND role='SUPER_ADMIN' AND is_active=1")
      .bind(actorId).first<string>("password_hash");
    if (!passwordHash || !await verifyPassword(input.password, passwordHash)) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "Enter your current Super Admin password.");
    }
    const state = await startReset(context, actorId, input.requestId);
    if (state.phase !== "COMPLETE" && state.phase !== "FAILED") {
      try {
        // Keep the Workflow-only module out of non-Worker test/runtime paths
        // that only inspect reset routes.
        const { ensureResetWorkflow } = await import("../services/erp-reset-orchestrator");
        await ensureResetWorkflow(context.env, state.id);
      } catch (error) {
        await failResetScheduling(context, state.id, "The reset could not be scheduled for server-side execution. No reset data was changed.");
        throw error instanceof ApiError ? error : new ApiError(503, "RESET_ORCHESTRATION_UNAVAILABLE", "The reset could not be scheduled for server-side execution.");
      }
    }
    return context.json(state, 202);
  } catch (error) {
    // A repeated or unauthorized start must not invalidate a running reset.
    if (!await activeReset(context.env)) {
      await writeSecurityAudit(context, { actorId, action: "ERP_RESET_START_REJECTED", targetType: "ERP_RESET", outcome: "FAILURE",
        context: { code: error instanceof ApiError ? error.code : "RESET_START_ERROR" } });
    }
    throw error;
  }
});

resetRoutes.post("/:id/advance", async context => {
  const id = z.uuid().safeParse(context.req.param("id"));
  if (!id.success) throw new ApiError(404, "RESET_NOT_FOUND", "Reset operation not found.");
  return context.json(await advanceReset(context, id.data, context.get("user").id));
});
