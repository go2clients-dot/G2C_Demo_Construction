import { getKolkataTodayIso, PLAN_FEATURE_CONFIG, planTypes, type PlanType } from "@tavattam/shared";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError, parseJson } from "../lib/http";
import { writeSecurityAudit } from "../lib/security-audit";
import { requireRole } from "../middleware/auth";
import { readPlanChangeDependencies } from "../services/plan-change-preview.service";
import { activePlanChange, advancePlanChange, blockingDependencies, cancelPlanChange, requestPlanChange } from "../services/plan-change.service";
import { getActivePlan } from "../services/plan-validator.service";
import type { AppBindings } from "../types";

export const planManagementRoutes = new Hono<AppBindings>();

planManagementRoutes.use("*", async (context, next) => {
  context.header("Cache-Control", "private, no-store");
  if (context.req.method !== "GET" && context.get("user").role !== "SUPER_ADMIN") {
    await writeSecurityAudit(context, {
      actorId: context.get("user").id, action: "PLAN_CHANGE_PREVIEW", targetType: "ERP_PLAN",
      outcome: "FAILURE", context: { code: "FORBIDDEN" },
    });
  }
  return requireRole("SUPER_ADMIN")(context, next);
});

planManagementRoutes.get("/", async context => {
  const plan = await getActivePlan(context);
  const lastObserved = await context.env.DB.prepare(
    "SELECT plan,observed_at AS observedAt,effective_date AS businessDate FROM employee_salary_plan_transitions ORDER BY id DESC LIMIT 1",
  ).first<{plan:PlanType; observedAt:string; businessDate:string}>();
  return context.json({
    activePlan: plan.plan, plans: planTypes.map(id => ({ id, features: PLAN_FEATURE_CONFIG[id] })),
    ...await activePlanChange(context,context.get("user").id),
    lastObserved, developmentAttendanceMode: plan.developmentAttendanceMode ?? null,
  });
});

const previewInput = z.strictObject({ currentPlan: z.enum(planTypes).nullable(), requestedPlan: z.enum(planTypes) });

planManagementRoutes.post("/preview", async context => {
  const audit = { actorId: context.get("user").id, action: "PLAN_CHANGE_PREVIEW", targetType: "ERP_PLAN" };
  let requestedPlan: PlanType | null = null;
  let currentPlan: PlanType | null = null;
  try {
    const input = await parseJson(context, previewInput);
    requestedPlan = input.requestedPlan;
    const plan = await getActivePlan(context);
    currentPlan = plan.plan;
    if (currentPlan !== input.currentPlan) {
      throw new ApiError(409, "PLAN_PREVIEW_STALE", "The active plan changed. Reload Plan Management and review again.");
    }
    if (!currentPlan || !plan.valid) {
      throw new ApiError(409, "PLAN_INACTIVE", "An active plan is required to review a plan change.");
    }
    if (requestedPlan === currentPlan) {
      throw new ApiError(422, "PLAN_UNCHANGED", "Select a different plan to review its impact.");
    }
    const direction = planTypes.indexOf(requestedPlan) > planTypes.indexOf(currentPlan) ? "upgrade" : "downgrade";
    const features = PLAN_FEATURE_CONFIG[currentPlan];
    const requestedFeatures = PLAN_FEATURE_CONFIG[requestedPlan];
    const gained = requestedFeatures.filter(feature => !features.includes(feature));
    const lost = features.filter(feature => !requestedFeatures.includes(feature));
    const now = new Date();
    const previewedAt = now.toISOString();
    const businessDate = getKolkataTodayIso(now);
    const dependencies = await readPlanChangeDependencies(context.env.DB, previewedAt, businessDate);
    const blockers = blockingDependencies(currentPlan,requestedPlan,dependencies);
    const state = await activePlanChange(context,audit.actorId);
    await writeSecurityAudit(context, {
      ...audit, outcome: "SUCCESS",
      context: { currentPlan, requestedPlan, direction, dependencyTypes: dependencies.length,
        validation: blockers.length ? "BLOCKED" : "ELIGIBLE_FOR_RECHECK",
        businessDate, activationAllowed: state.configured && blockers.length===0 },
    });
    return context.json({
      currentPlan, requestedPlan, direction, gained, lost, dependencies, previewedAt, businessDate,
      blockers, activationAllowed: state.configured && blockers.length===0, effectiveAt: null, effectiveBusinessDate: null,
    });
  } catch (error) {
    await writeSecurityAudit(context, {
      ...audit, outcome: "FAILURE",
      context: { currentPlan, requestedPlan, code: error instanceof ApiError ? error.code : "PLAN_PREVIEW_ERROR" },
    });
    throw error;
  }
});

const activationInput = z.strictObject({
  requestId: z.uuid(),
  currentPlan: z.enum(planTypes),
  requestedPlan: z.enum(planTypes),
  password: z.string().min(1).max(128),
  confirmation: z.literal("CHANGE PLAN"),
  reason: z.string().trim().min(1).max(500),
});

planManagementRoutes.post("/activate", async context => {
  const actorId = context.get("user").id;
  let currentPlan: PlanType | null = null;
  let requestedPlan: PlanType | null = null;
  try {
    const input = await parseJson(context, activationInput);
    currentPlan = input.currentPlan;
    requestedPlan = input.requestedPlan;
    return context.json(await requestPlanChange(context,actorId,input),202);
  } catch (error) {
    await writeSecurityAudit(context,{
      actorId,action:"PLAN_CHANGE_REJECTED",targetType:"ERP_PLAN",outcome:"FAILURE",
      context:{currentPlan,requestedPlan,code:error instanceof ApiError ? error.code : "PLAN_CHANGE_ERROR"},
    });
    throw error;
  }
});

planManagementRoutes.post("/:id/advance", async context => {
  const result = z.uuid().safeParse(context.req.param("id"));
  if (!result.success) throw new ApiError(404,"PLAN_CHANGE_NOT_FOUND","Plan change not found.");
  return context.json(await advancePlanChange(context,context.get("user").id,result.data));
});

planManagementRoutes.post("/:id/cancel", async context => {
  const result = z.uuid().safeParse(context.req.param("id"));
  if (!result.success) throw new ApiError(404,"PLAN_CHANGE_NOT_FOUND","Plan change not found.");
  return context.json(await cancelPlanChange(context,context.get("user").id,result.data));
});
