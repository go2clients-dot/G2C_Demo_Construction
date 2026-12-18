import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { getKolkataTodayIso, type EmployeeAttendanceMode, type PlanFeature, type PlanType } from "@tavattam/shared";
import { hasUnifiedSalarySettlement } from "./employee-salary-date.service";
import { ApiError } from "../lib/http";
import { PLAN_FEATURE_CONFIG } from "../config/plan-features";
import type { AppBindings, Env } from "../types";
import { allowsDevelopmentAttendanceMode, developmentAttendanceFeatures, readDevelopmentAttendanceMode } from "./development-attendance-mode.service";
import { getRequestPerformance, measurePerformancePhase } from "../lib/performance-instrumentation";

export interface PlanValidationResult {
  valid: boolean;
  plan: PlanType | null;
  features: readonly PlanFeature[];
  developmentAttendanceMode?: EmployeeAttendanceMode;
  error?: string;
}

export const PLAN_TOKENS = {
  BASIC: "TVT-BASIC@2026#B101",
  STANDARD: "TVT-STANDARD@2026#S202",
  BUSINESS: "TVT-BUSINESS@2026#X303",
} as const;

const encoder = new TextEncoder();

/**
 * Constant-time string comparison using SHA-256 digest comparison.
 * Hashing both inputs with SHA-256 normalizes lengths to 32 bytes and ensures
 * comparison executes with constant-time bitwise operations, preventing timing attacks.
 */
export async function secureConstantTimeEqual(a: string, b: string): Promise<boolean> {
  const hashA = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(a)));
  const hashB = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(b)));
  let difference = 0;
  for (let i = 0; i < hashA.length; i++) {
    difference |= hashA[i]! ^ hashB[i]!;
  }
  return difference === 0;
}

/**
 * Validates the active plan by comparing the database activation key against
 * centralized hardcoded backend activation tokens.
 *
 * Rules:
 * - If DB value matches PLAN_TOKENS.BASIC => BASIC
 * - If DB value matches PLAN_TOKENS.STANDARD => STANDARD
 * - If DB value matches PLAN_TOKENS.BUSINESS => BUSINESS
 * - If value is missing, empty or invalid => invalid plan status
 * - Never default to BUSINESS or unlock paid features when validation fails
 */
export async function validateActivePlan(env: { DB: D1Database } | Env): Promise<PlanValidationResult> {
  // 1. Retrieve activation key from "Plan" table
  let dbRow: { plan_token?: string } | null = null;
  try {
    dbRow = await env.DB.prepare('SELECT plan_token FROM "Plan" LIMIT 1').first<{ plan_token: string }>();
  } catch {
    return {
      valid: false,
      plan: null,
      features: [],
      error: "PLAN_TABLE_ERROR",
    };
  }

  const dbToken = dbRow?.plan_token?.trim() || "";
  // Reject missing or empty database token
  if (!dbToken) {
    return {
      valid: false,
      plan: null,
      features: [],
      error: "PLAN_TOKEN_EMPTY_OR_MISSING",
    };
  }

  // 2. Constant-time secure comparison against hardcoded backend activation tokens
  const isBusiness = await secureConstantTimeEqual(dbToken, PLAN_TOKENS.BUSINESS);
  if (isBusiness) {
    return {
      valid: true,
      plan: "BUSINESS",
      features: PLAN_FEATURE_CONFIG.BUSINESS,
    };
  }

  const isStandard = await secureConstantTimeEqual(dbToken, PLAN_TOKENS.STANDARD);
  if (isStandard) {
    return {
      valid: true,
      plan: "STANDARD",
      features: PLAN_FEATURE_CONFIG.STANDARD,
    };
  }

  const isBasic = await secureConstantTimeEqual(dbToken, PLAN_TOKENS.BASIC);
  if (isBasic) {
    return {
      valid: true,
      plan: "BASIC",
      features: PLAN_FEATURE_CONFIG.BASIC,
    };
  }

  // 3. Activation key did not match any configured plan token
  return {
    valid: false,
    plan: null,
    features: [],
    error: "INVALID_PLAN_TOKEN",
  };
}

function readPlanTimeline(db: D1Database) {
  return db.prepare(`SELECT
    (SELECT plan FROM employee_salary_plan_transitions ORDER BY id DESC LIMIT 1) AS lastPlan,
    EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='erp_plan_change_jobs') AS managed,
    EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='employee_salary_daily_allocations') AS unified`)
    .first<{ lastPlan: PlanType | null; managed: number; unified: number }>()
    .catch((error) => {
      if (/no such table: (?:main\.)?employee_salary_plan_transitions\b/i.test(String(error))) return null;
      throw error;
    });
}

export async function getEffectivePlan(env: Env, observeChanges = true): Promise<PlanValidationResult> {
  const validated = await validateActivePlan(env);
  const [mode, state] = await Promise.all([
    validated.valid && allowsDevelopmentAttendanceMode(env) ? readDevelopmentAttendanceMode(env.DB) : undefined,
    validated.valid && observeChanges ? readPlanTimeline(env.DB) : null,
  ]);
  const plan = mode ? { ...validated, features: developmentAttendanceFeatures(validated.features, mode), developmentAttendanceMode: mode } : validated;
  if (!observeChanges) return plan;
  if (plan.valid && plan.plan) {
    if (!state) return plan;

    const now = new Date().toISOString();
    const writes: D1PreparedStatement[] = [];
    // Managed installations record transitions in the plan change transaction.
    if (state.managed ? state.lastPlan === null : state.lastPlan !== plan.plan) {
      const timelineCondition = state.managed
        ? "NOT EXISTS (SELECT 1 FROM employee_salary_plan_transitions) AND ?1 IS NOT NULL"
        : "(SELECT plan FROM employee_salary_plan_transitions ORDER BY id DESC LIMIT 1) IS NOT ?1";
      writes.push(env.DB.prepare(`INSERT INTO employee_salary_plan_transitions(plan, observed_at, effective_date)
        SELECT ?1,?2,?3 WHERE ${timelineCondition}
          AND TRIM((SELECT plan_token FROM "Plan" LIMIT 1)) = ?4`)
        .bind(plan.plan, now, getKolkataTodayIso(new Date(now)), PLAN_TOKENS[plan.plan]));
    }
    if (!plan.features.includes("employee_tracking") && state.unified) {
      writes.push(env.DB.prepare(`UPDATE employee_tracking_sessions
        SET session_status='COMPLETED',stop_reason='MODE_CHANGED',
          actual_end_time=MIN(configured_cutoff_at,?),updated_at=CURRENT_TIMESTAMP
        WHERE session_status='ACTIVE' AND mobile_tracking=1
          AND TRIM((SELECT plan_token FROM "Plan" LIMIT 1))=?`).bind(now,PLAN_TOKENS[plan.plan]));
    }
    if (writes.length > 1) await env.DB.batch(writes);
    else if (writes[0]) await writes[0].run();
  }
  if (!plan.valid && plan.error !== "PLAN_TABLE_ERROR" && await hasUnifiedSalarySettlement(env.DB)) {
    await env.DB.prepare(`UPDATE employee_tracking_sessions SET session_status='COMPLETED',stop_reason='MODE_CHANGED',
      actual_end_time=MIN(configured_cutoff_at,?),updated_at=CURRENT_TIMESTAMP
      WHERE session_status='ACTIVE' AND mobile_tracking=1 AND NOT EXISTS (
        SELECT 1 FROM (SELECT TRIM(plan_token) AS token FROM "Plan" LIMIT 1) WHERE token IN (?,?,?))`)
      .bind(new Date().toISOString(),PLAN_TOKENS.BASIC,PLAN_TOKENS.STANDARD,PLAN_TOKENS.BUSINESS).run();
  }
  return plan;
}

/**
 * Returns the resolved plan for the current request context, caching it in
 * context variables for the duration of the request.
 */
export function getActivePlan(context: Context<AppBindings>): Promise<PlanValidationResult> {
  const pending = context.get("planResolution");
  if (pending) return pending;
  const resolution = measurePerformancePhase(getRequestPerformance(context), "plan_validation", () => getEffectivePlan(context.env, context.get("observePlanChanges") !== false)).catch((error) => {
    context.set("planResolution", undefined);
    throw error;
  });
  context.set("planResolution", resolution);
  return resolution;
}

/**
 * Backend guard requiring a specific feature to be available in the active subscription plan.
 * Throws HTTP 403 when the feature is unavailable or the plan is invalid.
 */
export function requirePlanFeature(featureId: PlanFeature) {
  return createMiddleware<AppBindings>(async (context, next) => {
    const planInfo = await getActivePlan(context);
    if (!planInfo.valid || !planInfo.features.includes(featureId)) {
      throw new ApiError(
        403,
        "PLAN_FEATURE_UNAVAILABLE",
        `The feature '${featureId}' is not available under your active subscription plan.`,
        { feature: featureId, currentPlan: planInfo.plan },
      );
    }
    await next();
  });
}

/**
 * Backend guard requiring at least one of the specified features to be available.
 */
export function requireAnyPlanFeature(...featureIds: PlanFeature[]) {
  return createMiddleware<AppBindings>(async (context, next) => {
    const planInfo = await getActivePlan(context);
    const hasAny = planInfo.valid && featureIds.some((f) => planInfo.features.includes(f));
    if (!hasAny) {
      throw new ApiError(
        403,
        "PLAN_FEATURE_UNAVAILABLE",
        `Access to this resource requires one of the following plan features: [${featureIds.join(", ")}].`,
        { requiredFeatures: featureIds, currentPlan: planInfo.plan },
      );
    }
    await next();
  });
}
