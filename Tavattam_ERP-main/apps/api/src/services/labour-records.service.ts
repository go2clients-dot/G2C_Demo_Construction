import { hasScopedWorkerAdvances, hasWorkerAdvances, ownWorkerAdvanceCashSql } from "./labour-worker-advances.service";
import { hasLabourFines, labourFineSelect, labourNetWageSql } from "./labour-fines.service";
import { ApiError } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import type { AuthUser } from "../types";
import { hasLabourWageAllocations } from "./labour-wage-settlement.service";

export async function getLabourRecordProjects(db: D1Database, user: AuthUser, labourId: string) {
  const admin = isAdministrativeRole(user.role);
  if (user.role === "CLIENT") throw new ApiError(403, "FORBIDDEN", "Labour records are internal.");
  const projects = await db.prepare(`
    SELECT p.id, p.name, lpa.assigned_at AS assignedAt,
      COALESCE(lpa.is_active,0) AS active,
      p.status NOT IN ('DRAFT','CANCELLED') AS payable,
      EXISTS (SELECT 1 FROM project_employee_assignments pea WHERE pea.project_id=p.id
        AND (pea.employee_id=? OR pea.employee_id=(SELECT id FROM employees WHERE user_id=?))
        AND pea.removed_at IS NULL AND pea.role='SITE_SUPERVISOR') AS supervisorAssignment
    FROM projects p
    LEFT JOIN labour_project_assignments lpa ON lpa.project_id=p.id AND lpa.labour_id=?
    WHERE (lpa.id IS NOT NULL
      OR EXISTS (SELECT 1 FROM project_labour_attendance a WHERE a.project_id=p.id AND a.labour_id=?)
      OR EXISTS (SELECT 1 FROM labour_payments lp WHERE lp.project_id=p.id AND lp.labour_id=?))
    AND (? OR EXISTS (SELECT 1 FROM project_employee_assignments pea WHERE pea.project_id=p.id
      AND (pea.employee_id=? OR pea.employee_id=(SELECT id FROM employees WHERE user_id=?))
      AND pea.removed_at IS NULL AND (? <> 'SITE_SUPERVISOR' OR pea.role='SITE_SUPERVISOR')))
    ORDER BY p.name,p.id
  `).bind(user.employeeId ?? "", user.id, labourId, labourId, labourId, Number(admin),
    user.employeeId ?? "", user.id, user.role)
    .all<{ id: string; name: string; assignedAt: string | null; active: number; payable: number; supervisorAssignment: number }>();
  if (!projects.results.length) throw new ApiError(404, "LABOUR_NOT_FOUND", "Labour records were not found in your projects.");
  return projects.results.map(({ supervisorAssignment, ...project }) => ({
    ...project, canEdit: Boolean(project.active && (user.role !== "SITE_SUPERVISOR" || supervisorAssignment)),
  }));
}

export async function readLabourAttendanceHistory(db: D1Database, labourId: string, projectIds: string[], from: string, to: string) {
  const [settlement, fines] = await Promise.all([hasLabourWageAllocations(db), hasLabourFines(db)]);
  const result = await db.prepare(`
    SELECT a.id, a.project_id AS projectId, a.attendance_date AS date, a.attendance_session AS session,
      a.overtime_hours AS overtimeHours, a.overtime_multiplier AS overtimeMultiplier, a.overtime_fixed_paise AS overtimeFixedPaise,
      a.base_wage_paise AS baseWagePaise, a.overtime_wage_paise AS overtimeWagePaise, a.notes,
      ${labourFineSelect(fines, "a.id")} AS fineJson,
      ${settlement
        ? "EXISTS (SELECT 1 FROM labour_attendance_wage_settlement s WHERE s.id=a.id AND (s.settled_paise>0 OR s.historical_lock=1))"
        : "EXISTS (SELECT 1 FROM labour_payments p WHERE p.project_id=a.project_id AND p.labour_id=a.labour_id AND p.payment_date>=a.attendance_date AND p.wage_settlement_paise>0)"} AS wageLocked
    FROM project_labour_attendance a WHERE a.labour_id=? AND a.project_id IN (SELECT value FROM json_each(?))
      AND a.attendance_date BETWEEN ? AND ? AND a.attendance_session <> 'UNMARKED'
    ORDER BY a.attendance_date,a.project_id,a.id
  `).bind(labourId, JSON.stringify(projectIds), from, to).all<Record<string, unknown> & { fineJson: string | null }>();
  return result.results.map(({ fineJson, ...row }) => ({ ...row, fine: fineJson ? JSON.parse(fineJson) : null }));
}

export async function readLabourWageStatement(
  db: D1Database, labourId: string, projectIds: string[], from: string, to: string, workerCashAccess?: { actorId: string; all: boolean },
) {
  const [fines, workers] = await Promise.all([hasLabourFines(db), hasWorkerAdvances(db)]);
  const showOwnCash = workers && workerCashAccess && !workerCashAccess.all && await hasScopedWorkerAdvances(db);
  const scope = JSON.stringify(projectIds);
  type Movement = { date: string; projectId: string | null; project: string | null; kind: "ATTENDANCE" | "WAGE_PAYMENT" | "ADVANCE";
    status: string | null; notes: string | null; wagePaise: number; overtimePaise: number; finePaise: number; paidPaise: number; attributedPaise: number };
  const attributed = workers ? `COALESCE((
    SELECT SUM(amount_paise) FROM labour_worker_advance_allocations WHERE payment_id=lp.id
      AND advance_id NOT IN (SELECT id FROM worker_cash)
  ),0)` : "0";
  const { results } = await db.prepare(`
    WITH scope AS (SELECT value AS id FROM json_each(?)),
    ${workers ? `worker_cash AS (
      SELECT a.* FROM labour_worker_advances a WHERE a.labour_id=? AND a.payment_date<=?
        AND (${showOwnCash ? ownWorkerAdvanceCashSql() : workerCashAccess?.all ? "1" : "0"})
    ),` : ""}
    attendance AS (
      SELECT a.*,p.name AS project FROM project_labour_attendance a JOIN projects p ON p.id=a.project_id
      WHERE a.labour_id=? AND a.project_id IN (SELECT id FROM scope) AND a.attendance_date<=?
        AND a.attendance_session<>'UNMARKED'
    ), payments AS (
      SELECT lp.*,p.name AS project,${attributed} AS attributed FROM labour_payments lp JOIN projects p ON p.id=lp.project_id
      WHERE lp.labour_id=? AND lp.project_id IN (SELECT id FROM scope) AND lp.payment_date<=?
    ), movements AS (
      SELECT attendance_date AS date,project_id AS projectId,project,'ATTENDANCE' AS kind,attendance_session AS status,
        base_wage_paise AS wagePaise,overtime_wage_paise AS overtimePaise,
        ${fines ? "COALESCE((SELECT applied_paise FROM labour_fine_amounts f WHERE f.attendance_id=a.id),0)" : "0"} AS finePaise,
        0 AS paidPaise,0 AS attributedPaise,0 AS ordering,created_at,id,NULL AS notes
      FROM attendance a
      UNION ALL SELECT payment_date,project_id,project,'WAGE_PAYMENT',NULL,0,0,0,amount_paise-advance_paise,attributed,1,created_at,id,notes
        FROM payments WHERE amount_paise>advance_paise OR attributed>0
      UNION ALL SELECT payment_date,project_id,project,'ADVANCE',NULL,0,0,0,advance_paise,0,2,created_at,id,notes FROM payments WHERE advance_paise>0
      ${workers && workerCashAccess ? `
        UNION ALL SELECT payment_date,NULL,NULL,'ADVANCE',NULL,0,0,0,amount_paise,0,2,created_at,id,notes
        FROM worker_cash` : ""}
    ), opening AS (
      SELECT COALESCE(SUM(wagePaise+overtimePaise-finePaise-paidPaise-attributedPaise),0) AS balance
      FROM movements WHERE date<?
    )
    SELECT NULL AS date,NULL AS projectId,NULL AS project,'OPENING' AS kind,NULL AS status,0 AS wagePaise,0 AS overtimePaise,
      0 AS finePaise,balance AS paidPaise,0 AS attributedPaise,-1 AS ordering,'' AS created_at,'' AS id,NULL AS notes FROM opening
    UNION ALL
    SELECT * FROM movements WHERE date>=? ORDER BY date,ordering,created_at,id
  `).bind(scope, ...(workers ? [labourId, to, ...(showOwnCash ? [workerCashAccess!.actorId, scope] : [])] : []),
    labourId, to, labourId, to, from, from)
    .all<Movement>();
  const [opening, ...period] = results;
  const openingPaise = opening?.paidPaise ?? 0;
  let closingPaise = openingPaise;
  const totals = { wagePaise: 0, overtimePaise: 0, finePaise: 0, earnedPaise: 0, wagesPaidPaise: 0, advancesPaidPaise: 0, attributedPaise: 0 };
  const rows = period.map(({ date, projectId, project, kind, status, notes, wagePaise, overtimePaise, finePaise, paidPaise: cashPaise, attributedPaise }) => {
    const movement = { date, projectId, project, kind, status, notes, wagePaise, overtimePaise, finePaise, paidPaise: cashPaise, attributedPaise };
    const totalPaise = movement.wagePaise + movement.overtimePaise - movement.finePaise;
    const paidPaise = movement.paidPaise + movement.attributedPaise;
    totals.wagePaise += movement.wagePaise;
    totals.overtimePaise += movement.overtimePaise;
    totals.finePaise += movement.finePaise;
    totals.earnedPaise += totalPaise;
    totals.attributedPaise += movement.attributedPaise;
    if (movement.kind === "WAGE_PAYMENT") totals.wagesPaidPaise += paidPaise;
    if (movement.kind === "ADVANCE") totals.advancesPaidPaise += paidPaise;
    closingPaise += totalPaise - paidPaise;
    return { ...movement, paidPaise, totalPaise, runningBalancePaise: closingPaise };
  });
  return { openingPaise, ...totals, totalPaidPaise: totals.wagesPaidPaise + totals.advancesPaidPaise, closingPaise, rows };
}
