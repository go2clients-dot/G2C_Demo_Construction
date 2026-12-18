import { assertIndependentEmploymentAction } from "../lib/employment-authorization";
import { prepareLeavePolicyChange, prepareLeavePolicyRemoval } from "../services/employee-leave-transitions.service";
import { currentLeavePolicyAssignments } from "../services/employee-leave-policy-groups.service";
import { getKolkataTodayIso } from "@tavattam/shared";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import { groupVersionOn, hasLeavePolicyGroups, readGroupVersions, type GroupLeave } from "../services/employee-leave-policy-groups.service";
import type { AppBindings } from "../types";

export const employeeLeavePolicyGroupRoutes = new Hono<AppBindings>();
const id = z.string().trim().min(1);


function deletionBlockReason(groupId: "g.id" | "?1") {
  return `CASE
    WHEN EXISTS (SELECT 1 FROM (${currentLeavePolicyAssignments}) a WHERE a.group_id = ${groupId})
      THEN 'Employees are assigned to this leave policy.'
    WHEN EXISTS (SELECT 1 FROM employee_leave_period_usage u JOIN leave_types t ON t.id = u.leave_type_id WHERE t.policy_group_id = ${groupId})
      OR EXISTS (SELECT 1 FROM employee_leave_balances b JOIN leave_types t ON t.id = b.leave_type_id WHERE t.policy_group_id = ${groupId})
      THEN 'This leave policy has existing leave balances.'
    WHEN EXISTS (SELECT 1 FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id WHERE t.policy_group_id = ${groupId})
      THEN 'This leave policy has historical leave requests.'
    WHEN EXISTS (SELECT 1 FROM employee_leave_policy_transition_schedule s WHERE s.target_group_id = ${groupId})
      THEN 'This leave policy has scheduled transition history.'
    WHEN EXISTS (SELECT 1 FROM employee_leave_policy_assignments a WHERE a.group_id = ${groupId})
      THEN 'This leave policy has employee assignment history.'
  END`;
}

employeeLeavePolicyGroupRoutes.use("*", async (context, next) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required.");
  if (!isAdministrativeRole(user.role) ||
    (context.req.method !== "GET" && user.role !== "SUPER_ADMIN" && !user.permissions.includes("settings.manage"))) {
    throw new ApiError(403, "FORBIDDEN", "Permission required to manage leave policies.");
  }
  if (!await hasLeavePolicyGroups(context.env.DB)) {
    throw new ApiError(503, "DATABASE_MIGRATION_REQUIRED", "Apply migration 0073 before using Leave Policy Groups.");
  }
  await next();
});

employeeLeavePolicyGroupRoutes.get("/", async (context) => {
  const db = context.env.DB;
  const today = getKolkataTodayIso();
  const activeAssignments = `SELECT a.employee_id, a.group_id FROM employee_leave_policy_assignments a
    WHERE a.effective_on = (SELECT MAX(v.effective_on) FROM employee_leave_policy_assignments v
      WHERE v.employee_id = a.employee_id AND v.effective_on <= ?1)`;
  const [groups, employees] = await Promise.all([
    db.prepare(`SELECT g.id, g.name, v.frequency, v.carry_forward AS carryForward, v.carry_existing_balance AS carryExistingBalance, v.leave_entries AS entries, v.effective_on AS effectiveOn,
      (SELECT COUNT(*) FROM employees e LEFT JOIN (${activeAssignments}) a ON a.employee_id = e.id
        WHERE a.group_id = g.id) AS employeeCount,
      ${deletionBlockReason("g.id")} AS deletionBlockReason
      FROM employee_leave_policy_groups g JOIN employee_leave_policy_versions v ON v.group_id = g.id
      AND v.effective_on = (SELECT MAX(previous.effective_on) FROM employee_leave_policy_versions previous WHERE previous.group_id = g.id)
      ORDER BY g.name COLLATE NOCASE`).bind(today).all<{ carryForward: number; carryExistingBalance: number; entries: string } & Record<string, unknown>>(),
    db.prepare(`SELECT e.id, u.display_name AS fullName, COALESCE(d.name, u.department) AS department,
      COALESCE(e.department_id, u.department_id) AS departmentId, a.group_id AS groupId
      FROM employees e JOIN users u ON u.id = e.user_id LEFT JOIN departments d ON d.id = COALESCE(e.department_id, u.department_id)
      LEFT JOIN (${activeAssignments}) a ON a.employee_id = e.id
      WHERE (e.employment_status = 'ACTIVE' AND u.is_active = 1) OR a.group_id IS NOT NULL
      ORDER BY u.display_name COLLATE NOCASE`).bind(today).all(),
  ]);
  return context.json({
    groups: (groups.results ?? []).map((group) => ({
      ...group, carryForward: Boolean(group.carryForward), carryExistingBalance: Boolean(group.carryExistingBalance), entries: JSON.parse(group.entries) as GroupLeave[],
    })),
    employees: employees.results ?? [],
  });
});

employeeLeavePolicyGroupRoutes.post("/", async (context) => {
  const input = await parseJson(context, z.object({
    id: id.optional(), sourceGroupId: id.optional(), name: z.string().trim().min(2).max(120),
    frequency: z.enum(["MONTHLY", "YEARLY"]),
    allowHalfDayLeave: z.boolean().optional(),
    entries: z.array(z.object({ id: id.optional(), name: z.string().trim().min(2).max(120),
      days: z.number().min(0).max(366) })).min(1).max(50),
  }));
  if (input.id && input.sourceGroupId) throw new ApiError(422, "INVALID_LEAVE_POLICY", "Create a copy or edit a policy.");
  if (new Set(input.entries.map((row) => row.name.toLowerCase())).size !== input.entries.length) {
    throw new ApiError(422, "DUPLICATE_LEAVE_TYPE", "Use each leave name only once in a policy.");
  }
  const db = context.env.DB;
  const today = getKolkataTodayIso();
  const groupId = input.id ?? crypto.randomUUID();
  const sourceId = input.id ?? input.sourceGroupId;
  const versions = sourceId ? await readGroupVersions(db, sourceId) : [];
  if (sourceId && !versions.length) throw new ApiError(404, "LEAVE_POLICY_NOT_FOUND", "Leave policy not found.");
  const current = groupVersionOn(versions, today);
  const lastRequestEnd = input.id ? await db.prepare(`SELECT MAX(r.end_date) AS lastDate FROM leave_requests r
    JOIN leave_types t ON t.id = r.leave_type_id WHERE t.policy_group_id = ? AND r.status IN ('PENDING', 'APPROVED') AND r.end_date >= ?`)
    .bind(groupId, today).first<string>("lastDate") : null;
  const effectiveOn = today;
  if (input.id && versions.some((version) => version.effectiveOn > today)) {
    throw new ApiError(409, "LEAVE_POLICY_ALREADY_SCHEDULED", "This policy has a previously scheduled version. Create a new policy to make an immediate change.");
  }
  if (lastRequestEnd && lastRequestEnd >= effectiveOn) {
    throw new ApiError(409, "LEAVE_POLICY_COMMITMENTS", "A pending or approved request already uses the allocation being changed.");
  }
  const known = new Map(versions[0]?.entries.map((entry) => [entry.id, entry]));
  const savedHalfDayFlags = new Set([...known.values()].map((entry) => entry.allowsHalfDay));
  const savedHalfDay = savedHalfDayFlags.size === 1 ? savedHalfDayFlags.values().next().value : undefined;
  const submittedIds = input.entries.flatMap((entry) => entry.id ? [entry.id] : []);
  if (submittedIds.some((typeId) => !known.has(typeId)) || new Set(submittedIds).size !== submittedIds.length) {
    throw new ApiError(422, "INVALID_LEAVE_TYPE", "Refresh the policy and select valid leave rows.");
  }
  if (input.id && current && await db.prepare(`SELECT 1 FROM employee_leave_policy_assignments
    WHERE group_id = ? AND effective_on <= ? LIMIT 1`).bind(groupId, today).first()) {
    if (input.frequency !== current.frequency || current.entries.some((entry) => !entry.transitionEligible &&
      (input.entries.find(({ id }) => id === entry.id)?.days ?? -1) < entry.days)) {
      throw new ApiError(409, "LEAVE_POLICY_PROTECTED_CHANGE",
        "Create and assign a new policy to change the allocation frequency or reduce protected leave.");
    }
  }
  if (input.id && await db.prepare(`SELECT 1 FROM employee_leave_balance_transition_items i
    JOIN leave_types t ON t.id = i.target_type_id WHERE t.policy_group_id = ?
      AND i.protected_days > 0 AND i.target_type_id NOT IN (SELECT value FROM json_each(?)) LIMIT 1`)
    .bind(groupId, JSON.stringify(submittedIds)).first()) {
    throw new ApiError(409, "PROTECTED_LEAVE_CATEGORY_REQUIRED", "Keep categories that hold protected balances.");
  }
  if (input.id && await db.prepare(`SELECT 1 FROM employee_leave_transition_reservations r
    JOIN leave_requests lr ON lr.id = r.request_id
    JOIN leave_types t ON t.id = r.target_type_id
    JOIN employee_leave_balance_transitions x ON x.employee_id = r.employee_id AND x.effective_on = r.effective_on
    WHERE t.policy_group_id = ? AND r.target_type_id NOT IN (SELECT value FROM json_each(?))
      AND ((lr.status = 'PENDING' AND (r.protected_days > 0 OR x.carry_existing_balance = 1))
        OR (r.released_on IS NOT NULL AND r.protected_days > 0)) LIMIT 1`)
    .bind(groupId, JSON.stringify(submittedIds)).first()) {
    throw new ApiError(409, "LEAVE_RESERVATION_CATEGORY_REQUIRED", "Keep categories with protected or transferable leave reservations.");
  }
  const legacy = await db.prepare(`SELECT name, is_paid AS isPaid, allows_half_day AS allowsHalfDay
    FROM leave_types WHERE policy_group_id IS NULL ORDER BY is_active DESC, id`)
    .all<{ name: string; isPaid: number; allowsHalfDay: number }>();
  const entries = input.entries.map((entry): GroupLeave => {
    const existing = entry.id ? known.get(entry.id) : undefined;
    const rule = existing ?? legacy.results?.find((item) => item.name.trim().toLowerCase() === entry.name.toLowerCase());
    return { id: input.id && entry.id ? entry.id : crypto.randomUUID(), name: entry.name, days: entry.days,
      isPaid: rule ? Boolean(rule.isPaid) : true,
      transitionEligible: Boolean(input.id && existing?.transitionEligible),
      allowsHalfDay: input.allowHalfDayLeave ?? existing?.allowsHalfDay ?? savedHalfDay ?? (rule ? Boolean(rule.allowsHalfDay) : true) };
  });
  try {
    await db.batch([
      input.id ? db.prepare("UPDATE employee_leave_policy_groups SET name = ? WHERE id = ?").bind(input.name, groupId)
        : db.prepare("INSERT INTO employee_leave_policy_groups (name, id) VALUES (?, ?)").bind(input.name, groupId),
      db.prepare(`INSERT INTO leave_types (id, code, name, annual_allowance, is_paid, allows_half_day, policy_group_id)
        SELECT json_extract(value, '$.id'), 'GROUP-' || json_extract(value, '$.id'), json_extract(value, '$.name'),
          json_extract(value, '$.days'), json_extract(value, '$.isPaid'), json_extract(value, '$.allowsHalfDay'), ?
        FROM json_each(?) WHERE 1 ON CONFLICT(id) DO NOTHING`).bind(groupId, JSON.stringify(entries)),
      db.prepare(`INSERT INTO employee_leave_policy_versions (group_id, effective_on, frequency, carry_forward, leave_entries, carry_existing_balance)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(group_id, effective_on) DO UPDATE SET frequency = excluded.frequency,
        carry_forward = excluded.carry_forward, carry_existing_balance = excluded.carry_existing_balance, leave_entries = excluded.leave_entries`)
        .bind(groupId, effectiveOn, input.frequency, Number(Boolean(input.id && current?.carryForward)), JSON.stringify(entries), 0),
    ]);
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes("UNIQUE constraint failed: employee_leave_policy_groups.name")) throw err;
    throw new ApiError(409, "LEAVE_POLICY_NAME_IN_USE", "A policy with this name already exists.");
  }
  return context.json({ id: groupId, effectiveOn }, input.id ? 200 : 201);
});

employeeLeavePolicyGroupRoutes.delete("/:id", async (context) => {
  const db = context.env.DB;
  const groupId = context.req.param("id");
  const blocked = deletionBlockReason("?1");
  // Each delete checks the same references inside the transaction, including concurrent assignments.
  const [, , deleted] = await db.batch([
    db.prepare(`DELETE FROM employee_leave_policy_versions WHERE group_id = ?1 AND (${blocked}) IS NULL`).bind(groupId),
    db.prepare(`DELETE FROM leave_types WHERE policy_group_id = ?1 AND (${blocked}) IS NULL`).bind(groupId),
    db.prepare(`DELETE FROM employee_leave_policy_groups WHERE id = ?1 AND (${blocked}) IS NULL`).bind(groupId),
  ]);
  if (!deleted?.meta.changes) {
    const policy = await db.prepare(`SELECT ${blocked} AS reason FROM employee_leave_policy_groups WHERE id = ?1`)
      .bind(groupId).first<{ reason: string | null }>();
    if (!policy) throw new ApiError(404, "LEAVE_POLICY_NOT_FOUND", "Leave policy not found.");
    throw new ApiError(409, "LEAVE_POLICY_IN_USE", policy.reason ?? "This leave policy could not be deleted. Refresh and try again.");
  }
  return context.json({ success: true });
});

employeeLeavePolicyGroupRoutes.post("/:id/assign", async (context) => {
  const changes = await parseJson(context, z.object({ employeeIds: z.array(id), unassignEmployeeIds: z.array(id) }));
  assertIndependentEmploymentAction(context.get("user"), ...changes.employeeIds, ...changes.unassignEmployeeIds);
  const additions = new Set(changes.employeeIds);
  const removals = new Set(changes.unassignEmployeeIds);
  if ((!additions.size && !removals.size) || [...removals].some((employeeId) => additions.has(employeeId))) {
    throw new ApiError(422, "INVALID_ASSIGNMENTS", "Select employees to add or remove without overlap.");
  }
  const groupId = context.req.param("id");
  const today = getKolkataTodayIso();
  const db = context.env.DB;
  const statements: D1PreparedStatement[] = [];
  for (const employeeId of additions) {
    if (!await db.prepare("SELECT 1 FROM employees WHERE id = ?").bind(employeeId).first()) {
      throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "An employee no longer exists.");
    }
    statements.push(...await prepareLeavePolicyChange(db, employeeId, groupId, today));
  }
  for (const employeeId of removals) {
    statements.push(...await prepareLeavePolicyRemoval(db, employeeId, today, groupId));
  }
  try {
    if (statements.length) await db.batch(statements);
  } catch (error) {
    if (!(error instanceof Error) || !/malformed JSON|UNIQUE constraint failed/.test(error.message)) throw error;
    throw new ApiError(409, "LEAVE_ASSIGNMENT_CONFLICT", "Leave balances or assignments changed. Refresh and retry.");
  }
  return context.json({ success: true });
});
