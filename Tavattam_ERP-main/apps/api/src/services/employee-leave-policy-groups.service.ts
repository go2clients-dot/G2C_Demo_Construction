import { ApiError } from "../lib/http";

export type LeaveFrequency = "MONTHLY" | "YEARLY";
export type GroupLeave = { id: string; name: string; days: number; isPaid: boolean; allowsHalfDay: boolean; transitionEligible?: boolean };
export type GroupVersion = { effectiveOn: string; frequency: LeaveFrequency; carryForward: boolean; carryExistingBalance: boolean; entries: GroupLeave[] };
type Assignment = { effectiveOn: string; groupId: string | null; reconciled?: number };
type PeriodUsage = { period: string; days: number };
type OpeningCredit = { period: string; days: number; protectedDays: number; id: string; effectiveOn: string };

export async function hasAttendancePolicyTransitions(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'employee_leave_policy_transition_schedule' AND type = 'table'").first());
}

async function readOpeningCredits(db: D1Database, employeeId: string, groupId: string) {
  if (!await hasAttendancePolicyTransitions(db)) return [];
  const result = await db.prepare(`SELECT i.target_period AS period, i.transferred_days AS days,
      i.protected_days AS protectedDays, i.target_type_id AS id, i.effective_on AS effectiveOn
    FROM employee_leave_balance_transition_items i
    JOIN employee_leave_balance_transitions t USING (employee_id, effective_on)
    WHERE i.employee_id = ?1 AND t.target_group_id = ?2 AND i.transferred_days > 0
    UNION ALL
    SELECT r.released_period, r.transferred_days, r.protected_days, r.target_type_id, r.released_on
    FROM employee_leave_transition_reservations r
    JOIN employee_leave_balance_transitions t USING (employee_id, effective_on)
    WHERE r.employee_id = ?1 AND t.target_group_id = ?2 AND r.transferred_days > 0`)
    .bind(employeeId, groupId).all<OpeningCredit>();
  return result.results ?? [];
}

export async function hasLeavePolicyGroups(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'employee_leave_policy_groups'").first());
}

export function allocationStart(date: string, frequency: LeaveFrequency) {
  return frequency === "MONTHLY" ? date.slice(0, 7) + "-01" : date.slice(0, 4) + "-01-01";
}

export function nextAllocation(date: string, frequency: LeaveFrequency) {
  const start = new Date(allocationStart(date, frequency));
  start.setUTCMonth(start.getUTCMonth() + (frequency === "MONTHLY" ? 1 : 12));
  return start.toISOString().slice(0, 10);
}

export async function readGroupVersions(db: D1Database, groupId: string): Promise<GroupVersion[]> {
  const migrated = await hasAttendancePolicyTransitions(db);
  const result = await db.prepare(`SELECT effective_on AS effectiveOn, frequency, carry_forward AS carryForward,
    ${migrated ? "carry_existing_balance" : "0"} AS carryExistingBalance, leave_entries AS entries
    FROM employee_leave_policy_versions WHERE group_id = ? ORDER BY effective_on DESC`)
    .bind(groupId).all<{ effectiveOn: string; frequency: LeaveFrequency; carryForward: number; carryExistingBalance: number; entries: string }>();
  return (result.results ?? []).map((row) => ({ ...row, carryForward: Boolean(row.carryForward), carryExistingBalance: Boolean(row.carryExistingBalance), entries: JSON.parse(row.entries) }));
}

export async function readLeaveAssignments(db: D1Database, employeeId: string) {
  if (!await hasLeavePolicyGroups(db)) return [];
  const migrated = await hasAttendancePolicyTransitions(db);
  const result = await db.prepare(`SELECT a.effective_on AS effectiveOn, a.group_id AS groupId,
    ${migrated ? "t.effective_on IS NOT NULL" : "0"} AS reconciled
    FROM employee_leave_policy_assignments a
    ${migrated ? "LEFT JOIN employee_leave_balance_transitions t USING (employee_id, effective_on)" : ""}
    WHERE a.employee_id = ? ORDER BY a.effective_on DESC`).bind(employeeId).all<Assignment>();
  return result.results ?? [];
}

export function leaveGroupOn(assignments: Assignment[], date: string) {
  return assignments.find((assignment) => assignment.effectiveOn <= date)?.groupId ?? null;
}

export function legacyCarryAvailableOn(assignments: Assignment[], date: string) {
  const index = assignments.findIndex((assignment) => assignment.effectiveOn <= date);
  const active = assignments[index];
  return Boolean(active?.groupId && !active.reconciled && active.effectiveOn.slice(0, 4) === date.slice(0, 4) &&
    !assignments[index + 1]?.groupId);
}

export function groupVersionOn(versions: GroupVersion[], date: string) {
  return versions.find((version) => version.effectiveOn <= date);
}

// Allowances are derived from each covered calendar period. Only approved usage is persisted.
export async function readGroupedLeaveAllowance(
  db: D1Database, employeeId: string, groupId: string, leaveTypeId: string,
  dates: string[], halfDay = false, requested = true, grandfatheredBefore?: string,
) {
  const [assignments, versions, usage, credits] = await Promise.all([
    readLeaveAssignments(db, employeeId),
    readGroupVersions(db, groupId),
    db.prepare(`SELECT period_start AS period, used_days AS days FROM employee_leave_period_usage
      WHERE employee_id = ? AND leave_type_id = ? ORDER BY period_start`)
      .bind(employeeId, leaveTypeId).all<PeriodUsage>(),
    readOpeningCredits(db, employeeId, groupId),
  ]);
  const historical = grandfatheredBefore ? assignments.filter((assignment) => assignment.effectiveOn < grandfatheredBefore) : assignments;
  // A superseded same-day or future assignment can still own a pending request.
  const timeline = grandfatheredBefore && dates.some((date) => leaveGroupOn(historical, date) !== groupId)
    ? [{ effectiveOn: dates[0]!, groupId }, ...historical.filter(({ effectiveOn }) => effectiveOn < dates[0]!)] : historical;
  return evaluateAllowance(groupId, leaveTypeId, dates, timeline, versions, usage.results ?? [], credits, halfDay, requested);
}

export async function readEmployeeGroupBalances(
  db: D1Database, employeeId: string, groupId: string, date: string, assignments: Assignment[],
) {
  const [versions, usage, credits] = await Promise.all([
    readGroupVersions(db, groupId),
    db.prepare(`SELECT u.period_start AS period, u.used_days AS days, u.leave_type_id AS id
      FROM employee_leave_period_usage u JOIN leave_types t ON t.id = u.leave_type_id
      WHERE u.employee_id = ? AND t.policy_group_id = ?`).bind(employeeId, groupId).all<PeriodUsage & { id: string }>(),
    readOpeningCredits(db, employeeId, groupId),
  ]);
  return (groupVersionOn(versions, date)?.entries ?? []).map(({ id }) =>
    evaluateAllowance(groupId, id, [date], assignments, versions, (usage.results ?? []).filter((row) => row.id === id), credits, false, false));
}

function evaluateAllowance(
  groupId: string, leaveTypeId: string, dates: string[], assignments: Assignment[], versions: GroupVersion[],
  usage: PeriodUsage[], credits: OpeningCredit[], halfDay: boolean, requested: boolean,
) {
  const first = dates[0];
  const last = dates.at(-1);
  const version = first && groupVersionOn(versions, first);
  const entry = version && version.entries.find(({ id }) => id === leaveTypeId);
  if (!first || !last || !version || !entry || dates.some((date) => leaveGroupOn(assignments, date) !== groupId ||
    groupVersionOn(versions, date)?.effectiveOn !== version.effectiveOn)) {
    throw new ApiError(422, "LEAVE_POLICY_CHANGED", "Select dates covered by one allocation rule for this leave type.");
  }

  const requestedDays = new Map<string, number>();
  for (const date of dates) {
    const period = allocationStart(date, version.frequency);
    requestedDays.set(period, (requestedDays.get(period) ?? 0) + (requested ? (halfDay ? 0.5 : 1) : 0));
  }
  const used = new Map(usage.map(({ period, days }) => [period, Number(days)]));
  const usageTotal = [...used.values()].reduce((sum, value) => sum + value, 0);
  const throughDate = requested ? [last, ...used.keys()].sort().at(-1)! : last;
  const firstAssignment = assignments.filter(({ groupId: id }) => id === groupId).at(-1)!;
  const initialVersion = groupVersionOn(versions, firstAssignment.effectiveOn) ?? version;
  let period = allocationStart(firstAssignment.effectiveOn, initialVersion.frequency);
  let remaining = 0;
  let canCarry = false;
  let protectedRemaining = 0;
  const balance = { accruedDays: 0, carriedDays: 0, usedDays: 0, protectedRemaining: 0 };
  for (; period <= throughDate;) {
    const coveredDate = period < firstAssignment.effectiveOn ? firstAssignment.effectiveOn : period;
    const periodStartRules = groupVersionOn(versions, coveredDate) ?? initialVersion;
    const periodEnd = nextAllocation(period, periodStartRules.frequency);
    const lastDay = new Date(Date.parse(periodEnd) - 86_400_000).toISOString().slice(0, 10);
    const rules = groupVersionOn(versions, last < periodEnd && last >= period ? last : lastDay) ?? periodStartRules;
    const leave = leaveGroupOn(assignments, coveredDate) === groupId && rules.entries.find(({ id }) => id === leaveTypeId);
    const opening = credits.filter((credit) => credit.id === leaveTypeId && credit.period === period &&
      credit.effectiveOn <= (period === allocationStart(last, rules.frequency) ? last : throughDate));
    const protectedCredit = opening.reduce((total, credit) => total + credit.protectedDays, 0);
    const discretionaryCredit = opening.reduce((total, credit) => total + credit.days - credit.protectedDays, 0);
    protectedRemaining += protectedCredit;
    const carriedDays = (leave && rules.carryForward && canCarry ? remaining : 0) + discretionaryCredit + protectedRemaining;
    const accruedDays = leave ? leave.days + carriedDays : 0;
    const usedDays = used.get(period) ?? 0;
    const debit = requestedDays.get(period) ?? 0;
    if (requested && leave && (leave.isPaid || leave.days > 0) && usedDays + debit - accruedDays > 1e-9) {
      throw new ApiError(422, "INSUFFICIENT_LEAVE_BALANCE", "The requested days exceed your available leave balance.");
    }
    const discretionary = Math.max(0, accruedDays - protectedRemaining);
    remaining = Math.max(0, discretionary - usedDays - debit);
    protectedRemaining = Math.max(0, protectedRemaining - Math.max(0, usedDays + debit - discretionary));
    if (period <= last) Object.assign(balance, { accruedDays, carriedDays, usedDays, protectedRemaining });
    canCarry = Boolean(leave && rules.carryForward);
    period = nextAllocation(period, rules.frequency);
  }
  return {
    entry, frequency: version.frequency, carryForward: version.carryForward, usageTotal,
    allocatedDays: entry.days, ...balance,
    periods: [...requestedDays].map(([period, days]) => ({ period, days })),
  };
}

export const currentLeavePolicyAssignments = `SELECT a.employee_id, a.group_id, a.effective_on FROM employee_leave_policy_assignments a
  WHERE a.effective_on = (SELECT MAX(v.effective_on) FROM employee_leave_policy_assignments v WHERE v.employee_id = a.employee_id)`;

export function prepareLeavePolicyAssignments(
  db: D1Database, groupId: string | null, today: string,
  additions: string[], removals: string[], replace = false, checkOnly = false,
) {
  // A cutover cannot write off accrued balances with the current schema. Existing
  // requests remain on their original category and are independent of assignment dates.
  return db.prepare(`
    WITH changes(employee_id, assigning) AS (
      SELECT value, 1 FROM json_each(?3) UNION ALL SELECT value, 0 FROM json_each(?4)
    ), target AS (
      SELECT MAX(?2, COALESCE(MIN(effective_on), ?2)) AS starts_on
      FROM employee_leave_policy_versions WHERE group_id = ?1
    ), candidates AS (
      SELECT c.*, e.id AS exists_id, latest.group_id AS latest_group, latest.effective_on AS latest_on,
        (
          SELECT a.group_id FROM employee_leave_policy_assignments a
          WHERE a.employee_id = c.employee_id AND a.effective_on <=
            CASE WHEN c.assigning = 1 THEN target.starts_on ELSE ?2 END
          ORDER BY a.effective_on DESC LIMIT 1
        ) AS source_group,
        CASE WHEN c.assigning = 1 THEN target.starts_on
          ELSE MAX(?2, COALESCE(latest.effective_on, ?2)) END AS starts_on
      FROM changes c CROSS JOIN target LEFT JOIN employees e ON e.id = c.employee_id
      LEFT JOIN (${currentLeavePolicyAssignments}) latest ON latest.employee_id = e.id
    ), eligible AS MATERIALIZED (
      SELECT c.*,
        CASE WHEN assigning = 1 THEN ?1
          WHEN latest_on > ?2 THEN source_group ELSE NULL END AS new_group
      FROM candidates c
    ), blocked AS (
      SELECT 1 FROM eligible x WHERE x.exists_id IS NULL
          OR (x.assigning = 1 AND x.latest_on > x.starts_on AND x.latest_group IS NOT ?1)
          OR (?5 = 0 AND x.assigning = 0 AND x.latest_group IS NOT ?1)
          OR (x.source_group IS NOT x.new_group AND (
            EXISTS (
              SELECT 1 FROM employee_leave_balances b JOIN leave_types t ON t.id = b.leave_type_id
              WHERE b.employee_id = x.employee_id AND t.policy_group_id IS NULL
                AND (b.allocated_days > b.used_days OR (b.year >= CAST(substr(x.starts_on, 1, 4) AS INTEGER)
                  AND (b.allocated_days > 0 OR b.used_days > 0)))
            ) OR EXISTS (
              SELECT 1 FROM employee_leave_policy_versions v JOIN json_each(v.leave_entries) entry
              WHERE v.group_id = x.source_group AND v.effective_on = (
                SELECT MAX(effective_on) FROM employee_leave_policy_versions
                WHERE group_id = x.source_group AND effective_on <= x.starts_on
              ) AND (json_extract(entry.value, '$.isPaid') OR json_extract(entry.value, '$.days') > 0)
            ) OR EXISTS (
              SELECT 1 FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
              WHERE r.employee_id = x.employee_id AND t.policy_group_id = x.source_group
                AND r.status = 'PENDING' AND r.end_date >= x.starts_on
            )
          ))
    )
    ${checkOnly ? "SELECT EXISTS(SELECT 1 FROM blocked) AS blocked" : `
    INSERT INTO employee_leave_policy_assignments (employee_id, effective_on, group_id)
    SELECT c.employee_id, c.starts_on, c.new_group FROM eligible c
    WHERE ((?5 = 1 AND ?1 IS NULL) OR EXISTS (SELECT 1 FROM employee_leave_policy_groups WHERE id = ?1))
      AND (c.source_group IS NOT c.new_group OR c.latest_group IS NOT c.new_group)
      AND NOT EXISTS (SELECT 1 FROM blocked)
    ON CONFLICT(employee_id, effective_on) DO UPDATE SET group_id = excluded.group_id
    WHERE employee_leave_policy_assignments.group_id IS NOT excluded.group_id`}`
  ).bind(groupId, today, JSON.stringify(additions), JSON.stringify(removals), Number(replace));
}
