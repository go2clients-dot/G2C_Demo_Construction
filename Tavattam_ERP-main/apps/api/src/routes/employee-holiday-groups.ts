import { assertIndependentEmploymentAction } from "../lib/employment-authorization";
import { getKolkataTodayIso } from "@tavattam/shared";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import type { AppBindings } from "../types";

export const employeeHolidayGroupRoutes = new Hono<AppBindings>();

const idSchema = z.string().trim().min(1);
const today = () => getKolkataTodayIso();
const currentAssignments = `SELECT a.employee_id, a.group_id, a.effective_on FROM employee_holiday_group_assignments a
  WHERE a.effective_on = (SELECT MAX(v.effective_on) FROM employee_holiday_group_assignments v WHERE v.employee_id = a.employee_id)`;

employeeHolidayGroupRoutes.use("*", async (context, next) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required.");
  if (!isAdministrativeRole(user.role) || (context.req.method !== "GET" && user.role !== "SUPER_ADMIN" && !user.permissions.includes("settings.manage"))) {
    throw new ApiError(403, "FORBIDDEN", "Permission required to manage holiday groups.");
  }
  const schema = await context.env.DB.prepare("SELECT 1 AS ready FROM sqlite_schema WHERE type = 'table' AND name = 'employee_holiday_groups'").first();
  if (!schema) throw new ApiError(503, "DATABASE_MIGRATION_REQUIRED", "Apply migration 0072 before using Holiday Groups.");
  await next();
});

employeeHolidayGroupRoutes.get("/", async (context) => {
  const db = context.env.DB;
  const [holidays, groups, employees] = await Promise.all([
    db.prepare(`SELECT id, name, holiday_date AS holidayDate, group_effective_on AS groupEffectiveOn
      FROM holiday_calendar ORDER BY holiday_date, name`).all(),
    db.prepare(`SELECT g.id, g.name, g.is_default AS isDefault, g.effective_on AS effectiveOn,
      (SELECT json_group_array(h.id) FROM holiday_calendar h WHERE h.id IN (SELECT value FROM json_each(g.holiday_ids))) AS holidayIds,
      (SELECT COUNT(*) FROM (${currentAssignments}) a WHERE a.group_id = g.id) AS employeeCount
      FROM employee_holiday_groups g WHERE g.is_active = 1 ORDER BY g.is_default DESC, g.name COLLATE NOCASE`)
      .all<{ id: string; name: string; isDefault: number; holidayIds: string; employeeCount: number }>(),
    db.prepare(`SELECT e.id, u.display_name AS fullName, COALESCE(d.name, u.department) AS department,
      COALESCE(e.department_id, u.department_id) AS departmentId, a.group_id AS groupId
      FROM employees e JOIN users u ON u.id = e.user_id
      LEFT JOIN departments d ON d.id = COALESCE(e.department_id, u.department_id)
      LEFT JOIN (${currentAssignments}) a ON a.employee_id = e.id
      WHERE (e.employment_status = 'ACTIVE' AND u.is_active = 1) OR a.group_id IS NOT NULL
      ORDER BY u.display_name COLLATE NOCASE`).all(),
  ]);
  return context.json({
    holidays: holidays.results ?? [],
    groups: (groups.results ?? []).map((group) => ({
      ...group, isDefault: Boolean(group.isDefault), holidayIds: JSON.parse(group.holidayIds) as string[],
    })),
    employees: employees.results ?? [],
  });
});

employeeHolidayGroupRoutes.post("/calendar", async (context) => {
  const input = await parseJson(context, z.object({
    id: idSchema.optional(), name: z.string().trim().min(2).max(120),
    holidayDate: z.iso.date().refine((date) => date >= "2020-01-01" && date <= "2100-12-31", "Select a date from 2020 to 2100."),
    migrateToGroup: z.boolean().optional(),
  }));
  const db = context.env.DB;
  const effectiveOn = today();
  const existing = input.id ? await db.prepare("SELECT holiday_date FROM holiday_calendar WHERE id = ?")
    .bind(input.id).first<{ holiday_date: string }>() : null;
  if (input.id && !existing) throw new ApiError(404, "HOLIDAY_NOT_FOUND", "Holiday not found.");
  if ((!existing || input.holidayDate !== existing.holiday_date) &&
    (input.holidayDate < effectiveOn || (existing && existing.holiday_date < effectiveOn))) {
    throw new ApiError(422, "PAST_HOLIDAY", "A past holiday date cannot be added or changed.");
  }
  if (input.migrateToGroup && existing && existing.holiday_date < effectiveOn) {
    throw new ApiError(422, "PAST_HOLIDAY", "Past holidays retain their original eligibility.");
  }
  const id = input.id ?? crypto.randomUUID();
  const year = Number(input.holidayDate.slice(0, 4));
  try {
    if (existing) {
      await db.prepare(`UPDATE holiday_calendar SET name = ?, holiday_date = ?, year = ?,
        group_effective_on = COALESCE(group_effective_on, ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(input.name, input.holidayDate, year, input.migrateToGroup ? effectiveOn : null, id).run();
    } else {
      await db.prepare(`INSERT INTO holiday_calendar (id, name, holiday_date, year, is_optional, group_effective_on)
        VALUES (?, ?, ?, ?, 0, ?)`).bind(id, input.name, input.holidayDate, year, effectiveOn).run();
    }
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes("UNIQUE constraint failed: holiday_calendar.holiday_date")) throw err;
    throw new ApiError(409, "HOLIDAY_DATE_IN_USE", "There is already a holiday on this date.");
  }
  return context.json({ id }, existing ? 200 : 201);
});

employeeHolidayGroupRoutes.delete("/calendar/:id", async (context) => {
  const result = await context.env.DB.prepare("DELETE FROM holiday_calendar WHERE id = ? AND holiday_date >= ?")
    .bind(context.req.param("id"), today()).run();
  if (!result.meta.changes) throw new ApiError(409, "HOLIDAY_UNAVAILABLE", "Only upcoming holidays can be deleted.");
  return context.json({ success: true });
});

employeeHolidayGroupRoutes.post("/", async (context) => {
  const input = await parseJson(context, z.object({
    id: idSchema.optional(), name: z.string().trim().min(2).max(120),
    holidayIds: z.array(idSchema), isDefault: z.boolean(), effectiveOn: z.iso.date().optional(),
  }));
  const db = context.env.DB;
  const id = input.id ?? crypto.randomUUID();
  const todayIso = today();
  const holidayIds = [...new Set(input.holidayIds)];
  const ids = JSON.stringify(holidayIds);
  const [validHolidays, group] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM holiday_calendar WHERE id IN (SELECT value FROM json_each(?))")
      .bind(ids).first<number>("count"),
    input.id ? db.prepare("SELECT effective_on AS effectiveOn FROM employee_holiday_groups WHERE id = ? AND is_active = 1")
      .bind(id).first<{ effectiveOn: string }>() : null,
  ]);
  if (Number(validHolidays) !== holidayIds.length) throw new ApiError(422, "INVALID_HOLIDAY", "One or more holidays are unavailable.");
  if (input.id && !group) throw new ApiError(404, "HOLIDAY_GROUP_NOT_FOUND", "Holiday group not found.");
  const effectiveOn = input.id ? [todayIso, group?.effectiveOn ?? todayIso].sort().at(-1)! : input.effectiveOn ?? todayIso;
  if (effectiveOn < todayIso) throw new ApiError(422, "INVALID_EFFECTIVE_DATE", "Select today or a future effective date.");
  if (input.isDefault && effectiveOn > todayIso) {
    throw new ApiError(422, "FUTURE_DEFAULT_HOLIDAY_GROUP", "Select a default holiday group once its effective date has arrived.");
  }
  const clearPreviousDefault = input.isDefault ? [db.prepare(`UPDATE employee_holiday_groups SET is_default = 0, effective_on = ?1
    WHERE is_active = 1 AND is_default = 1 AND id != ?2
      AND (?3 = 0 OR EXISTS (SELECT 1 FROM employee_holiday_groups WHERE id = ?2 AND is_active = 1))`)
    .bind(effectiveOn, id, Number(Boolean(input.id)))] : [];
  const save = input.id ? db.prepare(`UPDATE employee_holiday_groups
    SET name = ?, holiday_ids = ?, is_default = ?, effective_on = ? WHERE id = ? AND is_active = 1`)
    .bind(input.name, ids, Number(input.isDefault), effectiveOn, id)
    : db.prepare(`INSERT INTO employee_holiday_groups (name, holiday_ids, is_default, effective_on, id)
      VALUES (?, ?, ?, ?, ?)`).bind(input.name, ids, Number(input.isDefault), effectiveOn, id);
  try {
    const results = await db.batch([...clearPreviousDefault, save]);
    if (!results.at(-1)?.meta.changes) throw new ApiError(409, "HOLIDAY_GROUP_CHANGED", "This group changed. Refresh and try again.");
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes("UNIQUE constraint failed")) throw err;
    throw new ApiError(409, "HOLIDAY_GROUP_NAME_IN_USE", "A holiday group with this name already exists.");
  }
  return context.json({ id }, input.id ? 200 : 201);
});

employeeHolidayGroupRoutes.delete("/:id", async (context) => {
  const result = await context.env.DB.prepare(`UPDATE employee_holiday_groups SET is_active = 0, is_default = 0, effective_on = MAX(effective_on, ?1)
    WHERE id = ?2 AND is_active = 1 AND NOT EXISTS (SELECT 1 FROM (${currentAssignments}) a WHERE a.group_id = ?2)`)
    .bind(today(), context.req.param("id")).run();
  if (!result.meta.changes) throw new ApiError(409, "HOLIDAY_GROUP_IN_USE", "Clear or reassign the employees before deleting this group.");
  return context.json({ success: true });
});

employeeHolidayGroupRoutes.post("/:id/assign", async (context) => {
  const input = await parseJson(context, z.object({ employeeIds: z.array(idSchema), unassignEmployeeIds: z.array(idSchema) }));
  assertIndependentEmploymentAction(context.get("user"), ...input.employeeIds, ...input.unassignEmployeeIds);
  const additions = new Set(input.employeeIds);
  const removals = new Set(input.unassignEmployeeIds);
  if ((!additions.size && !removals.size) || [...removals].some((id) => additions.has(id))) {
    throw new ApiError(422, "INVALID_ASSIGNMENTS", "Select employees to add or remove without overlap.");
  }
  const result = await context.env.DB.prepare(`
    WITH changes(employee_id, assigning) AS (
      SELECT value, 1 FROM json_each(?3) UNION ALL SELECT value, 0 FROM json_each(?4)
    )
    INSERT INTO employee_holiday_group_assignments (employee_id, effective_on, group_id)
    SELECT employee_id, CASE WHEN assigning = 1 THEN MAX(?2, (SELECT MIN(effective_on)
        FROM employee_holiday_group_versions WHERE group_id = ?1))
      ELSE MAX(?2, COALESCE((SELECT effective_on FROM (${currentAssignments}) a WHERE a.employee_id = changes.employee_id), ?2)) END,
      CASE WHEN assigning = 1 THEN ?1 ELSE NULL END
    FROM changes
    WHERE EXISTS (SELECT 1 FROM employee_holiday_groups WHERE id = ?1 AND is_active = 1)
      AND NOT EXISTS (
        SELECT 1 FROM changes c
        LEFT JOIN employees e ON e.id = c.employee_id
        LEFT JOIN (${currentAssignments}) a ON a.employee_id = c.employee_id
        WHERE e.id IS NULL OR (c.assigning = 1 AND a.group_id IS NOT NULL AND a.group_id != ?1)
          OR (c.assigning = 0 AND a.group_id IS NOT ?1)
      )
    ON CONFLICT (employee_id, effective_on) DO UPDATE SET group_id = excluded.group_id
  `).bind(context.req.param("id"), today(), JSON.stringify([...additions]), JSON.stringify([...removals])).run();
  if (!result.meta.changes) throw new ApiError(409, "HOLIDAY_ASSIGNMENT_CONFLICT", "Holiday assignments changed. Refresh and try again.");
  return context.json({ success: true });
});
