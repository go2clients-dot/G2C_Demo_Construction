import { ApiError } from "../lib/http";

export async function hasSalaryDateOwnership(db: D1Database) {
  return Boolean(await db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'employee_salary_date_ownership'",
  ).first());
}

export function salaryDateSourceAllowed(employee: string, date: string, source: "STANDARD" | "BUSINESS") {
  return `NOT EXISTS (SELECT 1 FROM employee_salary_date_ownership sd
    WHERE sd.employee_id = ${employee} AND sd.attendance_date = ${date} AND sd.source <> '${source}')`;
}

// Existing finalized entries and ambiguous month-only obligations stay protected.
export function businessSalaryDateAvailable(employee: string, date: string) {
  return `${salaryDateSourceAllowed(employee, date, "BUSINESS")}
    AND NOT EXISTS (SELECT 1 FROM employee_salary_date_reconciliation sr
      WHERE sr.employee_id = ${employee} AND sr.period IN ('*', substr(${date},1,7)))`;
}

export async function assertBusinessSalaryDate(db: D1Database, employeeId: string, date: string) {
  if (!await hasSalaryDateOwnership(db)) return;
  const allowed = await db.prepare(`SELECT ${businessSalaryDateAvailable("?1", "?2")} AS allowed`)
    .bind(employeeId, date).first<number>("allowed");
  if (!allowed) throw new ApiError(409, "SALARY_DATE_PROTECTED", "This attendance date uses a different salary workflow or requires reconciliation.");
}

export async function hasUnifiedSalarySettlement(db: D1Database) {
  return Boolean(await db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'employee_salary_daily_allocations'",
  ).first());
}

export function salaryDateNotFrozen(employee: string, date: string) {
  return `NOT EXISTS (SELECT 1 FROM employee_salary_date_protection sd
    WHERE sd.employee_id=${employee} AND sd.attendance_date=${date} AND sd.dated_settled=1)`;
}
