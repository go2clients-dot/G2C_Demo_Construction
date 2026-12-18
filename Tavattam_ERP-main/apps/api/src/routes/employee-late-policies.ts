import { assertIndependentEmploymentAction } from "../lib/employment-authorization";
import { employeeLatePolicySchema, employeeOvertimeGroupSchema, employeeWorkingHoursPolicySchema, getKolkataTodayIso } from "@tavattam/shared";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import { requirePlanFeature } from "../services/plan-validator.service";
import type { AppBindings } from "../types";
import { punctualityPolicyStorage, hasPunctualityPolicyGroups, type PunctualityPolicyKind } from "../services/employee-late-policies.service";

const identifier = z.string().trim().min(1);

function createPolicyRoutes(kind: PunctualityPolicyKind | "overtime" | "working-hours") {
  const routes = new Hono<AppBindings>();
  const overtime = kind === "overtime";
  const workingHours = kind === "working-hours";
  const groupedConfiguration = overtime || workingHours;
  const { policies, assignments, snapshotKey } = workingHours
    ? { policies: "employee_working_hours_policies", assignments: "employee_working_hours_policy_assignments", snapshotKey: "workingHoursPolicy" }
    : overtime
    ? { policies: "employee_overtime_policies", assignments: "employee_overtime_policy_assignments", snapshotKey: "overtimePolicy" }
    : punctualityPolicyStorage[kind];
  const label = workingHours ? "Break" : overtime ? "Overtime" : kind === "late" ? "Late" : "Early Departure";
  const prefix = workingHours ? "WORKING_HOURS" : overtime ? "OVERTIME" : kind === "late" ? "LATE" : "EARLY_DEPARTURE";
  const migration = workingHours ? "0077" : overtime ? "0076" : kind === "late" ? "0074" : "0075";
  const latest = `SELECT a.* FROM ${assignments} a WHERE a.effective_on = (
    SELECT MAX(effective_on) FROM ${assignments} WHERE employee_id = a.employee_id)`;
  const blockReason = (policyId: "p.id" | "?1") => `CASE
    WHEN EXISTS (SELECT 1 FROM ${assignments} a WHERE a.policy_id = ${policyId}
      AND (a.effective_on >= date('now', '+330 minutes') OR a.effective_on = (
        SELECT MAX(effective_on) FROM ${assignments}
        WHERE employee_id = a.employee_id AND effective_on <= date('now', '+330 minutes')
      )))
      THEN 'Employees are assigned to this policy.'
    WHEN EXISTS (SELECT 1 FROM employee_attendance_records WHERE
      CASE WHEN json_valid(shift_snapshot) THEN json_extract(shift_snapshot, '$.${snapshotKey}.id') END = ${policyId})
      OR EXISTS (SELECT 1 FROM ${assignments} WHERE policy_id = ${policyId})
      THEN 'Attendance history uses this policy.'
    END`;

  routes.use("*", requirePlanFeature("employee_attendance_automation"), async (context, next) => {
    const user = context.get("user");
    if (!user || !isAdministrativeRole(user.role) ||
      (context.req.method !== "GET" && user.role !== "SUPER_ADMIN" && !user.permissions.includes("settings.manage"))) {
      throw new ApiError(403, "FORBIDDEN", `Permission required to manage ${label.toLowerCase()} policies.`);
    }
    const ready = groupedConfiguration
      ? await context.env.DB.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").bind(policies).first()
      : await hasPunctualityPolicyGroups(context.env.DB, kind);
    if (!ready) {
      throw new ApiError(503, "DATABASE_MIGRATION_REQUIRED", `Apply migration ${migration} before using ${label} Policies.`);
    }
    await next();
  });

  routes.get("/", async (context) => {
    const db = context.env.DB;
    const [groups, employees] = await Promise.all([
      db.prepare(`SELECT p.id, p.name, p.effective_on AS effectiveOn, ${groupedConfiguration ? "" : "p.allowed_occurrences AS allowedOccurrences,"} p.conditions,
        (SELECT COUNT(*) FROM (${latest}) a WHERE a.policy_id = p.id) AS employeeCount,
        ${blockReason("p.id")} AS deletionBlockReason FROM ${policies} p WHERE p.is_active = 1 ORDER BY p.name COLLATE NOCASE`)
        .all<{ conditions: string } & Record<string, unknown>>(),
      db.prepare(`SELECT e.id, u.display_name AS fullName, COALESCE(d.name, u.department) AS department,
        COALESCE(e.department_id, u.department_id) AS departmentId, a.policy_id AS groupId FROM employees e JOIN users u ON u.id = e.user_id
        LEFT JOIN departments d ON d.id = COALESCE(e.department_id, u.department_id)
        LEFT JOIN (${latest}) a ON a.employee_id = e.id
        WHERE (e.employment_status = 'ACTIVE' AND u.is_active = 1) OR a.policy_id IS NOT NULL ORDER BY u.display_name COLLATE NOCASE`).all(),
    ]);
    return context.json({
      groups: (groups.results ?? []).map(({ conditions, ...row }) => {
        const settings = JSON.parse(conditions);
        if (workingHours) return { ...row, ...employeeWorkingHoursPolicySchema.parse({ ...row, ...settings }) };
        return overtime ? { ...row, ...settings } : { ...row, conditions: settings };
      }),
      employees: employees.results ?? [],
    });
  });

  routes.post("/", async (context) => {
    const input = workingHours
      ? await parseJson(context, employeeWorkingHoursPolicySchema.safeExtend({ id: identifier.optional(), effectiveOn: z.iso.date().optional() }))
      : overtime
      ? await parseJson(context, employeeOvertimeGroupSchema.extend({ id: identifier.optional(), effectiveOn: z.iso.date().optional() }))
      : await parseJson(context, employeeLatePolicySchema.safeExtend({ id: identifier.optional(), effectiveOn: z.iso.date().optional() }));
    const db = context.env.DB;
    const id = input.id ?? crypto.randomUUID();
    const today = getKolkataTodayIso();
    const effectiveOn = input.effectiveOn ?? today;
    if (!input.id && effectiveOn < today) throw new ApiError(422, "INVALID_EFFECTIVE_DATE", "Select today or a future effective date.");
    try {
      const settings = "allowedOccurrences" in input ? input.conditions : "intervals" in input ? { intervals: input.intervals } : {
        includeEarlyArrival: input.includeEarlyArrival, requiresApproval: input.requiresApproval, conditions: input.conditions,
      };
      const limit = "allowedOccurrences" in input ? [input.allowedOccurrences] : [];
      const result = await (input.id ? db.prepare(`UPDATE ${policies} SET name = ?, ${groupedConfiguration ? "" : "allowed_occurrences = ?,"} conditions = ?
        WHERE id = ? AND is_active = 1`) : db.prepare(`INSERT INTO ${policies} (name, ${groupedConfiguration ? "" : "allowed_occurrences,"} conditions, effective_on, id)
        VALUES (?, ${groupedConfiguration ? "" : "?,"} ?, ?, ?)`))
        .bind(input.name, ...limit, JSON.stringify(settings), ...(input.id ? [] : [effectiveOn]), id).run();
      if (!result.meta.changes) throw new ApiError(404, `${prefix}_POLICY_NOT_FOUND`, `${label} policy not found.`);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes(`UNIQUE constraint failed: ${policies}.name`)) throw error;
      throw new ApiError(409, `${prefix}_POLICY_NAME_IN_USE`, `A ${label.toLowerCase()} policy with this name already exists.`);
    }
    return context.json({ id }, input.id ? 200 : 201);
  });

  routes.delete("/:id", async (context) => {
    const db = context.env.DB;
    const id = context.req.param("id");
    const result = await db.prepare(`UPDATE ${policies} SET is_active = 0
      WHERE id = ?1 AND is_active = 1 AND (${blockReason("?1")}) IS NULL`).bind(id).run();
    if (!result.meta.changes) {
      const row = await db.prepare(`SELECT ${blockReason("?1")} AS reason FROM ${policies} WHERE id = ?1 AND is_active = 1`)
        .bind(id).first<{ reason: string }>();
      if (!row) throw new ApiError(404, `${prefix}_POLICY_NOT_FOUND`, `${label} policy not found.`);
      throw new ApiError(409, `${prefix}_POLICY_IN_USE`, row.reason);
    }
    return context.json({ success: true });
  });

  routes.post("/:id/assign", async (context) => {
    const body = await parseJson(context, z.object({ employeeIds: z.array(identifier), unassignEmployeeIds: z.array(identifier) }));
    assertIndependentEmploymentAction(context.get("user"), ...body.employeeIds, ...body.unassignEmployeeIds);
    const additions = [...new Set(body.employeeIds)];
    const removals = [...new Set(body.unassignEmployeeIds)];
    if ((!additions.length && !removals.length) || removals.some((id) => additions.includes(id))) {
      throw new ApiError(422, "INVALID_ASSIGNMENTS", "Select employees to add or remove without overlap.");
    }
    const db = context.env.DB;
    const id = context.req.param("id");
    const today = getKolkataTodayIso();
    const result = await db.prepare(`WITH changes(employee_id, assigning) AS (
        SELECT value, 1 FROM json_each(?2) UNION ALL SELECT value, 0 FROM json_each(?3)
      ), selected AS (
        SELECT c.*, e.id AS employee, a.policy_id, a.effective_on
        FROM changes c LEFT JOIN employees e ON e.id = c.employee_id LEFT JOIN (${latest}) a ON a.employee_id = c.employee_id
      )
      INSERT INTO ${assignments} (employee_id, effective_on, policy_id)
      SELECT s.employee_id,
        CASE WHEN s.assigning THEN MAX(?4, (SELECT effective_on FROM ${policies} WHERE id = ?1))
          ELSE MAX(?4, s.effective_on) END,
        CASE WHEN s.assigning THEN ?1 WHEN s.effective_on > ?4 THEN (
          SELECT policy_id FROM ${assignments} WHERE employee_id = s.employee_id AND effective_on <= ?4
          ORDER BY effective_on DESC LIMIT 1
        ) END
      FROM selected s WHERE EXISTS (SELECT 1 FROM ${policies} WHERE id = ?1 AND is_active = 1)
        AND NOT EXISTS (SELECT 1 FROM selected x WHERE x.employee IS NULL
          OR (x.assigning = 1 AND x.policy_id IS NOT NULL AND x.policy_id != ?1)
          OR (x.assigning = 0 AND x.policy_id IS NOT ?1))
        AND (NOT s.assigning OR s.policy_id IS NOT ?1)
      ON CONFLICT(employee_id, effective_on) DO UPDATE SET policy_id = excluded.policy_id`)
      .bind(id, JSON.stringify(additions), JSON.stringify(removals), today).run();
    if (!result.meta.changes) {
      throw new ApiError(409, `${prefix}_ASSIGNMENT_CONFLICT`, `${label} policy assignments changed. Refresh and try again.`);
    }
    return context.json({ success: true });
  });
  return routes;
}

export const employeeLatePolicyRoutes = createPolicyRoutes("late");
export const employeeEarlyDeparturePolicyRoutes = createPolicyRoutes("early");
export const employeeOvertimePolicyRoutes = createPolicyRoutes("overtime");

export const employeeWorkingHoursPolicyRoutes = createPolicyRoutes("working-hours");
