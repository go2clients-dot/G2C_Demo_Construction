import { ApiError } from "../lib/http";
import { readAttendanceJson } from "./employee-leave-calendar.service";
import {
  allocationStart, groupVersionOn, hasAttendancePolicyTransitions, leaveGroupOn, nextAllocation, readEmployeeGroupBalances,
  readGroupVersions, readLeaveAssignments,
} from "./employee-leave-policy-groups.service";

const fingerprintSql = `SELECT json_array(
  (SELECT json_group_array(json_array(effective_on, group_id)) FROM employee_leave_policy_assignments WHERE employee_id = ?1),
  (SELECT json_group_array(json_array(effective_on, target_group_id, finalized_at, cancelled_at)) FROM employee_leave_policy_transition_schedule WHERE employee_id = ?1),
  (SELECT json_group_array(json_array(leave_type_id, year, allocated_days, used_days)) FROM employee_leave_balances WHERE employee_id = ?1),
  (SELECT json_group_array(json_array(leave_type_id, period_start, used_days)) FROM employee_leave_period_usage WHERE employee_id = ?1),
  (SELECT json_group_array(json_array(id, status, leave_type_id, policy_snapshot)) FROM leave_requests WHERE employee_id = ?1 AND status IN ('PENDING','APPROVED')),
  (SELECT json_group_array(json_array(group_id, effective_on, frequency, carry_existing_balance, carry_forward, leave_entries))
    FROM employee_leave_policy_versions WHERE group_id IN (SELECT group_id FROM employee_leave_policy_assignments WHERE employee_id = ?1 UNION SELECT ?2))
) AS fingerprint`;

type SourceBalance = {
  id: string; name: string; paid: boolean; available: number; protectedDays: number; period: string; periodEnd: string;
};

export async function readScheduledLeavePolicyChange(db: D1Database, employeeId: string) {
  if (!await hasAttendancePolicyTransitions(db)) return null;
  return db.prepare(`SELECT effective_on AS date, target_group_id AS targetId
    FROM employee_leave_policy_transition_schedule WHERE employee_id = ? AND finalized_at IS NULL AND cancelled_at IS NULL`)
    .bind(employeeId).first<{ date: string; targetId: string }>();
}

export function prepareCancelScheduledLeavePolicyChange(db: D1Database, employeeId: string, targetId: string) {
  return db.prepare(`UPDATE employee_leave_policy_transition_schedule SET cancelled_at = CURRENT_TIMESTAMP
    WHERE employee_id = ? AND target_group_id = ? AND finalized_at IS NULL AND cancelled_at IS NULL`).bind(employeeId, targetId);
}

export async function applyDueLeavePolicyChange(db: D1Database, employeeId: string, today: string) {
  const due = await readScheduledLeavePolicyChange(db, employeeId);
  if (!due || due.date > today) return;
  try {
    await db.batch([
      ...await prepareLeavePolicyChange(db, employeeId, due.targetId, due.date, true),
      db.prepare(`UPDATE employee_leave_policy_transition_schedule SET finalized_at = CURRENT_TIMESTAMP
        WHERE employee_id = ? AND effective_on = ? AND target_group_id = ? AND finalized_at IS NULL AND cancelled_at IS NULL`)
        .bind(employeeId, due.date, due.targetId),
    ]);
  } catch (error) {
    // Another request may have completed the same cutover.
    if (!(await readScheduledLeavePolicyChange(db, employeeId))) return;
    throw error;
  }
}

export async function processDueLeavePolicyChanges(db: D1Database, today: string) {
  if (!await hasAttendancePolicyTransitions(db)) return;
  const due = await db.prepare(`SELECT employee_id AS employeeId FROM employee_leave_policy_transition_schedule
    WHERE effective_on <= ? AND finalized_at IS NULL AND cancelled_at IS NULL ORDER BY effective_on, employee_id LIMIT 40`)
    .bind(today).all<{ employeeId: string }>();
  for (const { employeeId } of due.results) {
    try { await applyDueLeavePolicyChange(db, employeeId, today); }
    catch (error) { console.error("Scheduled leave policy transition needs reconciliation", { employeeId, error }); }
  }
}

function supersedeLeaveAssignments(db: D1Database, employeeId: string, today: string, replaceToday: boolean) {
  const obsolete = `employee_id = ?1 AND (effective_on > ?2 OR (?3 = 1 AND effective_on = ?2))
    AND NOT EXISTS (SELECT 1 FROM employee_leave_balance_transitions t
      WHERE t.employee_id = employee_leave_policy_assignments.employee_id
        AND t.effective_on = employee_leave_policy_assignments.effective_on)`;
  return [
    db.prepare(`UPDATE employee_leave_policy_transition_schedule SET cancelled_at = CURRENT_TIMESTAMP
      WHERE employee_id = ? AND finalized_at IS NULL AND cancelled_at IS NULL`).bind(employeeId),
    db.prepare(`INSERT INTO employee_leave_policy_transition_schedule
      (id, employee_id, effective_on, target_group_id, cancelled_at)
      SELECT 'superseded:' || lower(hex(randomblob(16))), employee_id, effective_on, group_id, CURRENT_TIMESTAMP
      FROM employee_leave_policy_assignments WHERE group_id IS NOT NULL AND employee_id = ?1
        AND (effective_on > ?2 OR (?3 = 1 AND effective_on = ?2))`)
      .bind(employeeId, today, Number(replaceToday)),
    db.prepare(`DELETE FROM employee_leave_policy_assignments WHERE ${obsolete}`)
      .bind(employeeId, today, Number(replaceToday)),
  ];
}

function writeActiveLeaveAssignment(db: D1Database, employeeId: string, today: string, groupId: string | null) {
  return db.prepare(`INSERT INTO employee_leave_policy_assignments (employee_id, effective_on, group_id)
    VALUES (?, ?, ?) ON CONFLICT (employee_id, effective_on) DO UPDATE SET group_id = excluded.group_id`)
    .bind(employeeId, today, groupId);
}

async function readAssignmentFingerprint(db: D1Database, employeeId: string, targetId: string | null) {
  const current = await db.prepare(fingerprintSql).bind(employeeId, targetId).first<string>("fingerprint");
  return db.prepare(`SELECT CASE WHEN (${fingerprintSql.replace(" AS fingerprint", "")}) IS ?3 THEN 1 ELSE json('') END`)
    .bind(employeeId, targetId, current);
}

export async function prepareLeavePolicyRemoval(db: D1Database, employeeId: string, today: string, expectedGroup?: string) {
  const guard = await readAssignmentFingerprint(db, employeeId, null);
  const assignments = await readLeaveAssignments(db, employeeId);
  const source = leaveGroupOn(assignments, today);
  if (expectedGroup && source !== expectedGroup) {
    throw new ApiError(409, "LEAVE_ASSIGNMENT_CHANGED", "This employee's active leave policy changed. Refresh and try again.");
  }
  if (!source) return [];
  // Retain the existing assignment and balances on the day they were earned. The
  // unassignment stops further accrual; a later assignment reconciles the retained balance.
  return [
    guard,
    ...supersedeLeaveAssignments(db, employeeId, today, true),
    writeActiveLeaveAssignment(db, employeeId, today, null),
  ];
}

export async function prepareLeavePolicyChange(db: D1Database, employeeId: string, targetId: string, today: string, finalizing = false) {
  const verifyUnchanged = await readAssignmentFingerprint(db, employeeId, targetId);
  const [assignments, versions] = await Promise.all([
    readLeaveAssignments(db, employeeId), readGroupVersions(db, targetId),
  ]);
  if (!versions.length) throw new ApiError(404, "LEAVE_POLICY_NOT_FOUND", "Leave policy not found.");
  const active = assignments.find((assignment) => assignment.effectiveOn <= today);
  const archived = active?.groupId === null ? await db.prepare(`
    SELECT target_group_id AS groupId FROM employee_leave_policy_transition_schedule
    WHERE employee_id = ? AND effective_on = ? AND id LIKE 'superseded:%' ORDER BY rowid DESC LIMIT 1`)
    .bind(employeeId, active.effectiveOn).first<{ groupId: string }>() : null;
  const previous = !active?.groupId ? assignments.find((assignment) => assignment.groupId && assignment.effectiveOn < today) : undefined;
  const sourceId = active?.groupId ?? (archived ? archived.groupId : previous?.groupId) ?? null;
  if (active?.groupId === targetId) {
    return finalizing ? [] : [verifyUnchanged, ...supersedeLeaveAssignments(db, employeeId, today, false)];
  }

  const startsOn = today;
  const target = groupVersionOn(versions, startsOn);
  if (!target) throw new ApiError(409, "LEAVE_POLICY_NOT_ACTIVE", "This previously scheduled policy has not started. Select an active policy.");
  const carryExistingBalance = finalizing && target.carryExistingBalance;
  const previousDay = new Date(Date.parse(active?.groupId === null ? active.effectiveOn : today) - 86_400_000).toISOString().slice(0, 10);
  const sourceDate = archived && active ? active.effectiveOn
    : sourceId && leaveGroupOn(assignments, previousDay) === sourceId ? previousDay : today;
  const sourceTimeline = archived ? [{ effectiveOn: sourceDate, groupId: sourceId },
    ...assignments.filter((assignment) => assignment.effectiveOn < sourceDate)] : assignments;
  const usedLegacy = sourceId ? [] : (await db.prepare(`
    SELECT t.id, t.name, t.is_paid AS paid, b.year, b.allocated_days AS allocated, b.used_days AS used
    FROM employee_leave_balances b JOIN leave_types t ON t.id = b.leave_type_id
    WHERE b.employee_id = ?1 AND t.policy_group_id IS NULL AND b.year = (
      SELECT MAX(year) FROM employee_leave_balances WHERE employee_id = b.employee_id
        AND leave_type_id = b.leave_type_id AND year <= ?2)
  `).bind(employeeId, Number(today.slice(0, 4))).all<{
    id: string; name: string; paid: number; year: number; allocated: number; used: number;
  }>()).results;
  const sourceBalances: SourceBalance[] = sourceId
    ? (await readEmployeeGroupBalances(db, employeeId, sourceId, sourceDate, sourceTimeline))
      .filter(({ entry }) => entry.isPaid || entry.days > 0)
      .map(({ entry, frequency, accruedDays, usedDays, protectedRemaining }) => ({
        id: entry.id, name: entry.name, paid: entry.isPaid, period: allocationStart(sourceDate, frequency),
        periodEnd: nextAllocation(sourceDate, frequency), available: Math.max(0, accruedDays - usedDays),
        protectedDays: entry.transitionEligible ? protectedRemaining : Math.max(0, accruedDays - usedDays),
      }))
    : usedLegacy.map(({ id, name, paid, year, allocated, used }) => ({
      id, name, paid: Boolean(paid), available: Math.max(0, allocated - used), protectedDays: Math.max(0, allocated - used),
      period: `${year}-01-01`, periodEnd: `${year + 1}-01-01`,
    }));

  const pending = (await db.prepare(`SELECT id, leave_type_id AS typeId, start_date AS startDate,
    end_date AS endDate, total_days AS units, is_half_day AS half, policy_snapshot AS policy
    FROM leave_requests WHERE employee_id = ? AND status = 'PENDING' ORDER BY created_at, id`).bind(employeeId).all<{
      id: string; typeId: string; startDate: string; endDate: string; units: number; half: number; policy: string | null;
    }>()).results;
  const provisional = !finalizing && active?.effectiveOn === today && active.groupId === sourceId &&
    !pending.some((request) => sourceBalances.some(({ id }) => id === request.typeId)) &&
    !await db.prepare(`SELECT 1 FROM employee_leave_period_usage u JOIN leave_types lt ON lt.id = u.leave_type_id
      WHERE u.employee_id = ? AND lt.policy_group_id = ? AND u.used_days > 0 LIMIT 1`).bind(employeeId, sourceId).first() &&
    !await db.prepare(`SELECT 1 FROM employee_leave_balance_transition_items
      WHERE employee_id = ? AND effective_on = ? AND (transferred_days > 0 OR expired_days > 0 OR reserved_days > 0) LIMIT 1`)
      .bind(employeeId, today).first();
  const superseded = finalizing ? [] : supersedeLeaveAssignments(db, employeeId, today, true);
  if (active?.groupId === null && sourceId === targetId) {
    return [verifyUnchanged, ...superseded, writeActiveLeaveAssignment(db, employeeId, today, targetId)];
  }
  if (!sourceId && !usedLegacy.length) {
    return [verifyUnchanged, ...superseded, writeActiveLeaveAssignment(db, employeeId, today, targetId)];
  }
  if (assignments.some(({ groupId, effectiveOn }) => groupId === targetId && effectiveOn < today)) {
    throw new ApiError(409, "LEAVE_ALLOCATION_ALREADY_TRANSITIONED", "Reusing a previously assigned policy requires a balance reconciliation.");
  }
  const outstandingCredits = await db.prepare(`SELECT 1 FROM employee_leave_transition_reservations r
    JOIN leave_requests lr ON lr.id = r.request_id AND lr.status = 'PENDING'
    JOIN employee_leave_balance_transitions t USING (employee_id, effective_on)
    WHERE r.employee_id = ? AND r.released_on IS NULL
      AND (r.protected_days > 0 OR t.carry_existing_balance = 1) LIMIT 1`).bind(employeeId).first();
  if (outstandingCredits) throw new ApiError(409, "LEAVE_TRANSITION_PENDING_RESERVATIONS",
    "Resolve pending leave with a reserved balance before moving to another leave policy.");

  const reservations: { requestId: string; sourceTypeId: string; targetTypeId: string | null; days: number; protectedDays: number }[] = [];
  const sourcePeriod = sourceBalances.map(({ period }) => period).sort()[0];
  const targetPeriod = allocationStart(startsOn, target.frequency);
  const prior = await db.prepare(`SELECT 1 FROM employee_leave_balance_transitions
    WHERE employee_id = ?1 AND (effective_on >= ?2 OR (
      substr(effective_on, 1, 4) = substr(?2, 1, 4) AND (source_group_id IS NULL OR EXISTS (
        SELECT 1 FROM employee_leave_policy_versions WHERE group_id IN (source_group_id, target_group_id)
          AND effective_on <= employee_leave_balance_transitions.effective_on AND frequency = 'YEARLY'
      )))) LIMIT 1`)
    .bind(employeeId, sourcePeriod && sourcePeriod < targetPeriod ? sourcePeriod : targetPeriod).first();
  const reusableToday = prior && provisional && await db.prepare(`SELECT 1 FROM employee_leave_balance_transitions
    WHERE employee_id = ? AND effective_on = ?`).bind(employeeId, today).first();
  if (prior && !reusableToday) {
    throw new ApiError(409, "LEAVE_ALLOCATION_ALREADY_TRANSITIONED", "This allocation period already has a reconciled policy transition.");
  }

  const items = sourceBalances.map((source) => {
    const match = target.entries.find((entry) => entry.name.trim().toLowerCase() === source.name.trim().toLowerCase() &&
      entry.isPaid === source.paid && (entry.isPaid || entry.days > 0));
    let unused = source.available;
    let protectedDays = Math.min(unused, source.protectedDays);
    for (const request of pending) {
      if (request.typeId !== source.id) continue;
      const dates = readAttendanceJson<{ dates?: string[] }>(request.policy)?.dates;
      const units = dates ? dates.filter((date) => date >= source.period && date < source.periodEnd).length * (request.half ? 0.5 : 1)
        : request.endDate >= source.period && request.startDate < source.periodEnd ? request.units : 0;
      const days = Math.min(unused, units);
      if (days <= 0) continue;
      const protectedReserved = Math.min(days, protectedDays, Math.max(0, days - (unused - protectedDays)));
      unused = Math.max(0, unused - days);
      protectedDays = Math.max(0, protectedDays - protectedReserved);
      reservations.push({ requestId: request.id, sourceTypeId: source.id, days, protectedDays: protectedReserved, targetTypeId: match?.id ?? null });
    }
    const reserved = source.available - unused;
    if (provisional && match && source.period === targetPeriod) {
      // The matching part of today's unused grant is already covered by the replacement entitlement.
      const overlap = Math.min(unused, match.days);
      unused -= overlap;
      protectedDays = Math.max(0, protectedDays - overlap);
    }
    if (source.protectedDays > 0 && !match) throw new ApiError(409, "PROTECTED_LEAVE_CATEGORY_REQUIRED",
      `Add a matching ${source.name} category to preserve the employee's protected leave balance.`);
    const transferred = match && carryExistingBalance ? unused : protectedDays;
    const expired = Math.max(0, unused - transferred);
    if (!match && carryExistingBalance && source.available > 0) {
      throw new ApiError(409, "LEAVE_TRANSFER_CATEGORY_REQUIRED", `Add a matching ${source.name} category to transfer the unused balance.`);
    }
    return { id: source.id, period: source.period, targetId: transferred ? match!.id : null,
      targetPeriod: transferred ? targetPeriod : null, transferred, protectedDays, expired, reserved };
  });

  if (reusableToday) {
    if (items.some((item) => item.transferred > 0 || item.expired > 0 || item.reserved > 0)) {
      throw new ApiError(409, "LEAVE_ALLOCATION_ALREADY_TRANSITIONED", "The replacement would change a balance already reconciled today.");
    }
    return [
      verifyUnchanged, ...superseded, writeActiveLeaveAssignment(db, employeeId, today, targetId),
      db.prepare(`UPDATE employee_leave_balance_transitions SET target_group_id = ?
        WHERE employee_id = ? AND effective_on = ?`).bind(targetId, employeeId, today),
    ];
  }

  return [
    verifyUnchanged,
    ...superseded,
    writeActiveLeaveAssignment(db, employeeId, today, targetId),
    db.prepare(`INSERT INTO employee_leave_balance_transitions
      (employee_id, effective_on, source_group_id, target_group_id, carry_existing_balance) VALUES (?, ?, ?, ?, ?)`)
      .bind(employeeId, today, sourceId, targetId, Number(carryExistingBalance)),
    db.prepare(`INSERT INTO employee_leave_balance_transition_items
      (employee_id, effective_on, source_type_id, source_period, target_type_id, target_period,
       transferred_days, protected_days, expired_days, reserved_days)
      SELECT ?1, ?2, json_extract(value,'$.id'), json_extract(value,'$.period'), json_extract(value,'$.targetId'),
        json_extract(value,'$.targetPeriod'), json_extract(value,'$.transferred'), json_extract(value,'$.protectedDays'),
        json_extract(value,'$.expired'), json_extract(value,'$.reserved')
      FROM json_each(?3)`).bind(employeeId, today, JSON.stringify(items)),
    db.prepare(`INSERT INTO employee_leave_transition_reservations
      (request_id, employee_id, effective_on, source_type_id, target_type_id, reserved_days, protected_days)
      SELECT json_extract(value, '$.requestId'), ?1, ?2, json_extract(value, '$.sourceTypeId'),
        json_extract(value, '$.targetTypeId'), json_extract(value, '$.days'), json_extract(value, '$.protectedDays')
      FROM json_each(?3)`).bind(employeeId, today, JSON.stringify(reservations)),
  ];
}

export async function prepareRejectedLeaveRelease(db: D1Database, requestId: string, reviewToken: string, date: string) {
  if (!await hasAttendancePolicyTransitions(db)) return undefined;
  const reservation = await db.prepare(`SELECT t.target_group_id AS groupId, t.carry_existing_balance AS carry,
      r.reserved_days AS reserved, r.protected_days AS protected
    FROM employee_leave_transition_reservations r JOIN employee_leave_balance_transitions t USING (employee_id, effective_on)
    WHERE r.request_id = ? AND r.released_on IS NULL`).bind(requestId)
    .first<{ groupId: string; carry: number; reserved: number; protected: number }>();
  if (!reservation) return undefined;

  const transferred = reservation.carry ? reservation.reserved : reservation.protected;
  const version = transferred ? groupVersionOn(await readGroupVersions(db, reservation.groupId), date) : undefined;
  if (transferred && !version) throw new ApiError(409, "LEAVE_RELEASE_POLICY_UNAVAILABLE", "The leave policy for this reservation could not be resolved.");
  const period = version ? allocationStart(date, version.frequency) : null;
  return db.prepare(`UPDATE employee_leave_transition_reservations SET released_on = ?, released_period = ?,
    transferred_days = ?, expired_days = reserved_days - ?
    WHERE request_id = ? AND released_on IS NULL
      AND EXISTS (SELECT 1 FROM leave_requests WHERE id = ? AND status = 'REJECTED' AND review_token = ?)`)
    .bind(date, period, transferred, transferred, requestId, requestId, reviewToken);
}
