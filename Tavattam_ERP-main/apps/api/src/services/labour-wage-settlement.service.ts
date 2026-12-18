import { hasLabourFines } from "./labour-fines.service";
import { formatCurrencyInr } from "@tavattam/shared";
import { sha256 } from "../lib/crypto";
import { ApiError } from "../lib/http";

export async function hasLabourWageAllocations(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='labour_wage_settlement_allocations'").first());
}

export function labourSettledWageSql(hasAllocations: boolean, payment = "labour_payments") {
  return hasAllocations ? `COALESCE((SELECT SUM(a.cash_paise + a.advance_offset_paise)
    FROM labour_wage_settlement_allocations a WHERE a.payment_id = ${payment}.id), ${payment}.wage_settlement_paise)`
    : `${payment}.wage_settlement_paise`;
}

type WageRow = { id: string; projectId: string; date: string; earnings: number; settled: number };
const eligibleRows = `SELECT id,project_id AS projectId,attendance_date AS date,earnings_paise AS earnings,settled_paise AS settled
  FROM labour_attendance_wage_settlement WHERE labour_id=? AND project_id IN (SELECT value FROM json_each(?))
  AND attendance_date<=? AND earnings_paise>settled_paise AND historical_lock=0
  ORDER BY attendance_date,project_id,id`;

export async function readLabourWageQuote(db: D1Database, labourId: string, projects: string[], cutoff: string) {
  const scope = JSON.stringify(projects);
  const finesEnabled = await hasLabourFines(db);
  const [rows, unresolved] = await db.batch<WageRow | { projectId: string }>([
    db.prepare(eligibleRows).bind(labourId, scope, cutoff),
    db.prepare(`SELECT DISTINCT project_id AS projectId FROM labour_unallocated_wage_payments
      WHERE labour_id=? AND project_id IN (SELECT value FROM json_each(?))`).bind(labourId, scope),
  ]);
  const blocked = new Set((unresolved?.results ?? []).map(row => String(row.projectId)));
  const quoted = (rows?.results ?? []) as WageRow[];
  const eligible = quoted.filter(row => !blocked.has(row.projectId));
  const due = new Map<string, number>();
  for (const row of eligible) due.set(row.projectId, (due.get(row.projectId) ?? 0) + row.earnings - row.settled);

  function plan(projectId: string, cash: number, offset: number) {
    const allocations: Array<[string, string, number, number, number]> = [];
    let remaining = cash + offset;
    let recovery = offset;
    for (const row of eligible) {
      if (remaining === 0) break;
      if (row.projectId !== projectId) continue;
      const amount = Math.min(row.earnings - row.settled, remaining);
      const recovered = Math.min(amount, recovery);
      allocations.push([row.id, row.date, row.earnings, amount - recovered, recovered]);
      recovery -= recovered;
      remaining -= amount;
    }
    if (remaining || recovery) throw new ApiError(409, "LABOUR_WAGE_BALANCE_CHANGED", "Eligible labour wages changed. Refresh and try again.");
    return allocations;
  }

  return {
    eligible, due, blocked,
    assertUnchanged: db.prepare(`
      INSERT INTO labour_wage_settlement_allocations (payment_id,attendance_id,attendance_date,project_id,earnings_paise,cash_paise,advance_offset_paise)
      SELECT '', '', '', '', 0, 0, 0
      WHERE (SELECT json_group_array(json_array(id,projectId,date,earnings,settled)) FROM (${eligibleRows}))<>?
        OR (SELECT json_group_array(project_id) FROM (
          SELECT DISTINCT project_id FROM labour_unallocated_wage_payments WHERE labour_id=?
            AND project_id IN (SELECT value FROM json_each(?)) ORDER BY project_id
        ))<>?
    `).bind(
      labourId, scope, cutoff,
      JSON.stringify(quoted.map(row => [row.id, row.projectId, row.date, row.earnings, row.settled])),
      labourId, scope, JSON.stringify([...blocked].sort()),
    ),
    plan,
    async assertFineSettlementDate(attendanceIds: string[]) {
      if (!finesEnabled || !attendanceIds.length) return;
      const invalid = await db.prepare(`SELECT 1 FROM labour_fine_amounts f
        WHERE f.attendance_id IN (SELECT value FROM json_each(?)) AND f.applied_paise>0
          AND ? NOT BETWEEN f.cleared_on AND f.recover_by
          AND NOT EXISTS (SELECT 1 FROM labour_wage_settlement_allocations s WHERE s.attendance_id=f.attendance_id)
        LIMIT 1`).bind(JSON.stringify(attendanceIds), cutoff).first();
      if (invalid) throw new ApiError(409, "LABOUR_FINE_SETTLEMENT_CHANGED", "Choose a payment date within the fine recovery window.");
    },
    allocate(paymentId: string, projectId: string, cash: number, offset: number) {
      const allocations = plan(projectId, cash, offset);
      return db.prepare(`
        INSERT INTO labour_wage_settlement_allocations (payment_id,attendance_id,attendance_date,project_id,
          earnings_paise,cash_paise,advance_offset_paise${finesEnabled ? ",fine_deduction_paise" : ""})
        SELECT p.id,json_extract(j.value,'$[0]'),json_extract(j.value,'$[1]'),p.project_id,
          json_extract(j.value,'$[2]'),json_extract(j.value,'$[3]'),json_extract(j.value,'$[4]')
          ${finesEnabled ? ",COALESCE((SELECT applied_paise FROM labour_fine_amounts f WHERE f.attendance_id=json_extract(j.value,'$[0]')),0)" : ""}
        FROM labour_payments p CROSS JOIN json_each(?) j WHERE p.id=?
      `).bind(JSON.stringify(allocations), paymentId);

    },
  };
}

export function unresolvedLabourWages() {
  return new ApiError(409, "LABOUR_WAGE_RECONCILIATION_REQUIRED",
    "Earlier wages for this project need reconciliation before another wage settlement.");
}


type LabourWageQuote = Awaited<ReturnType<typeof readLabourWageQuote>>;
type WagePaymentPortion = { projectId: string; amountPaise: number; advanceRecoveredPaise: number };

export function labourWagePaymentExceedsPayable(amountPaise: number, netPayablePaise: number) {
  const excessPaise = amountPaise - netPayablePaise;
  return new ApiError(400, "LABOUR_WAGE_EXCEEDS_PAYABLE",
    `Payment exceeds outstanding wages by ${formatCurrencyInr(excessPaise)}. Use Advance Payment for the excess.`,
    { excessPaise, netPayablePaise });
}

export async function labourWagePaymentConfirmation(
  quote: LabourWageQuote, actorId: string, labourId: string, paymentDate: string, portions: WagePaymentPortion[],
) {
  const allocations = portions.flatMap(portion => quote.plan(portion.projectId, portion.amountPaise, portion.advanceRecoveredPaise)
    .map(([id, date, earningsPaise, cashPaise, offsetPaise]) => ({
      id, date, projectId: portion.projectId, earningsPaise, cashPaise, offsetPaise,
    })));
  await quote.assertFineSettlementDate(allocations.map(allocation => allocation.id));
  const unlocked = new Set(quote.eligible.filter(row => row.settled === 0).map(row => row.id));
  return {
    token: await sha256(JSON.stringify([actorId, labourId, paymentDate, allocations, quote.eligible])),
    datesToLock: allocations.filter(allocation => unlocked.has(allocation.id))
      .map(({ id, date, projectId }) => ({ id, date, projectId })),
  };
}
