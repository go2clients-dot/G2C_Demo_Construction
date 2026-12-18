import { z } from "zod";

export const labourFineSchema = z.strictObject({
  fine: z.union([
    z.strictObject({ rate: z.union([z.literal(1), z.literal(2), z.literal(3)]), reason: z.string().trim().min(1).max(500) }),
    z.strictObject({ fixedPaise: z.number().int().positive().max(100000000000), reason: z.string().trim().min(1).max(500) }),
  ]).nullable(),
});

export async function hasLabourFines(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='labour_fine_amounts'").first());
}

export function labourFineSelect(enabled: boolean, attendanceId: string) {
  return enabled ? `(SELECT json_object('rate',f.rate,'fixedPaise',f.fixed_paise,'reason',f.reason,
    'recordedPaise',f.recorded_paise,'approvedPaise',f.approved_paise,'maximumPaise',f.maximum_paise,
    'appliedPaise',f.applied_paise,
    'authorizedPaise',CASE WHEN f.applied_paise>0 THEN f.applied_paise ELSE 0 END,
    'deductedPaise',COALESCE((SELECT MAX(s.fine_deduction_paise) FROM labour_wage_settlement_allocations s WHERE s.attendance_id=f.attendance_id),0),
    'clearanceReference',f.clearance_reference,'clearedOn',f.cleared_on,'recoverBy',f.recover_by,
    'status',CASE
      WHEN COALESCE((SELECT MAX(s.fine_deduction_paise) FROM labour_wage_settlement_allocations s WHERE s.attendance_id=f.attendance_id),0)>0 THEN 'DEDUCTED'
      WHEN f.applied_paise>0 THEN 'AUTHORIZED'
      WHEN f.recorded_paise>f.maximum_paise THEN 'EXCEEDS_LIMIT'
      ELSE 'INELIGIBLE' END)
    FROM labour_fine_amounts f WHERE f.attendance_id=${attendanceId})` : "NULL";
}

export function labourNetWageSql(enabled: boolean, attendance: string) {
  return enabled
    ? `(${attendance}.total_wage_paise-COALESCE((SELECT applied_paise FROM labour_fine_amounts f WHERE f.attendance_id=${attendance}.id),0))`
    : `${attendance}.total_wage_paise`;
}
