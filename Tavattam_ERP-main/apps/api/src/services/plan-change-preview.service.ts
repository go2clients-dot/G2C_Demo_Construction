import { attendanceCheckoutDeadline, openAttendancePunch } from "./employee-attendance-session.service";
import { hasUnreconciledPayrollRecovery } from "./salary-wallet.service";

// Separate compound statements keep the review within D1 SQL limits.
const walletDependencies = `
  WITH
  wallet_obligations(amount) AS (
    SELECT COALESCE(approved_amount_paise,requested_amount_paise)
    FROM employee_fund_requests WHERE status='APPROVED' AND fund_transfer_id IS NULL
    UNION ALL
    SELECT amount_paise-COALESCE(amount_reimbursed_paise,0) FROM reimbursement_claims
    WHERE status='APPROVED' AND amount_paise>COALESCE(amount_reimbursed_paise,0)
      AND NOT EXISTS (SELECT 1 FROM fund_transfers t WHERE t.reimbursement_claim_id=reimbursement_claims.id AND t.status='PENDING_RECEIPT')
  )
  SELECT 'pendingTransfers' AS code,COUNT(*) AS count,COALESCE(SUM(amount_paise),0) AS amountPaise
    FROM fund_transfers WHERE status='PENDING_RECEIPT'
  UNION ALL SELECT 'reservedFunds',COUNT(*),COALESCE(SUM(reserved_paise),0) FROM financial_accounts WHERE reserved_paise>0
  UNION ALL SELECT 'employeeFunds',COUNT(*),COALESCE(SUM(available_paise),0)
    FROM financial_accounts WHERE holder_type='EMPLOYEE' AND available_paise>0
  UNION ALL SELECT 'walletObligations',COUNT(*),COALESCE(SUM(amount),0) FROM wallet_obligations
  UNION ALL SELECT 'openVendorBills',COUNT(*),COALESCE(SUM(amount_paise-amount_paid_paise),0)
    FROM expenses WHERE vendor_id IS NOT NULL AND corrected_by_id IS NULL AND payment_status IN ('UNPAID','PARTIALLY_PAID')
      AND amount_paise>amount_paid_paise
`;

const walletBalanceDependencies = `
  SELECT 'companyFunds' AS code,COUNT(*) AS count,COALESCE(SUM(available_paise),0) AS amountPaise
    FROM financial_accounts WHERE holder_type='COMPANY' AND available_paise>0
  UNION ALL SELECT 'negativeBalances',COUNT(*),COALESCE(SUM(MIN(available_paise,0)+MIN(reserved_paise,0)),0)
    FROM financial_accounts WHERE available_paise<0 OR reserved_paise<0
`;

const sessionDependencies = `
  WITH
  open_attendance AS (
    SELECT ${attendanceCheckoutDeadline} > unixepoch(?1) AS active FROM employee_attendance_records ear
    LEFT JOIN shifts s ON s.id=ear.shift_id WHERE ${openAttendancePunch} AND julianday(ear.check_in_time)<=julianday(?1)
  ),
  open_overtime AS (
    SELECT julianday(authorized_until)>julianday(?1) AS active FROM employee_overtime_sessions
    WHERE ended_at IS NULL AND julianday(started_at)<=julianday(?1)
  )
  SELECT 'activeAttendance' AS code,COUNT(*) AS count,NULL AS amountPaise FROM open_attendance WHERE active=1
  UNION ALL SELECT 'activeOvertime',COUNT(*),NULL FROM open_overtime WHERE active=1
  UNION ALL SELECT 'unfinishedSessions',(SELECT COUNT(*) FROM open_attendance WHERE active IS NOT 1)
    +(SELECT COUNT(*) FROM open_overtime WHERE active IS NOT 1),NULL
  UNION ALL SELECT 'activeTracking',COUNT(*),NULL FROM employee_tracking_sessions
    WHERE session_status='ACTIVE' AND julianday(configured_cutoff_at)>julianday(?1)
`;

const payrollDependencies = `
  WITH
  finalized_salary AS (
    SELECT employee_id,printf('%04d-%02d',year,month) period,
      MAX(0,net_payable_paise-COALESCE((SELECT SUM(amount_paise) FROM payroll_payments WHERE payroll_entry_id=p.id),0)) due
    FROM payroll_entries p WHERE status IN ('APPROVED','PARTIALLY_PAID','PAID')
  ),
  dated_salary(employee_id,attendance_date,due) AS (
    SELECT f.employee_id,f.attendance_date,f.net_paise-
      CASE d.source WHEN 'STANDARD' THEN COALESCE(s.settled_paise,0)
      ELSE COALESCE((SELECT SUM(a.cash_paise+a.advance_offset_paise) FROM employee_salary_daily_allocations a
        WHERE a.employee_id=f.employee_id AND a.attendance_date=f.attendance_date),0) END
    FROM employee_salary_frozen_days f JOIN employee_salary_date_ownership d USING(employee_id,attendance_date)
    LEFT JOIN standard_salary_settled_days s USING(employee_id,attendance_date)
    UNION ALL
    SELECT d.employee_id,d.attendance_date,d.net_paise-COALESCE(s.settled_paise,0)
    FROM standard_salary_daily_earnings d LEFT JOIN standard_salary_settled_days s USING(employee_id,attendance_date)
    WHERE NOT EXISTS (SELECT 1 FROM employee_salary_frozen_days f WHERE f.employee_id=d.employee_id AND f.attendance_date=d.attendance_date)
  ),
  salary_due(employee_id,due) AS (
    SELECT employee_id,due FROM finalized_salary WHERE due>0 AND period<=substr(?1,1,7)
    UNION ALL
    SELECT d.employee_id,d.due FROM dated_salary d WHERE d.due>0 AND d.attendance_date<=?1
      AND NOT EXISTS (SELECT 1 FROM finalized_salary p WHERE p.employee_id=d.employee_id AND p.period=substr(d.attendance_date,1,7))
      AND NOT EXISTS (SELECT 1 FROM employee_salary_date_reconciliation r WHERE r.employee_id=d.employee_id
        AND r.period IN ('*',substr(d.attendance_date,1,7)) AND r.reason<>'FINALIZED_BUSINESS_PERIOD')
  )
  SELECT 'salaryDue' AS code,COUNT(DISTINCT employee_id) AS count,COALESCE(SUM(due),0) AS amountPaise FROM salary_due
  UNION ALL SELECT 'salaryReview',COUNT(DISTINCT d.employee_id),NULL
    FROM employee_salary_date_ownership d JOIN employee_attendance_records ear USING(employee_id,attendance_date)
    WHERE d.source='BUSINESS' AND d.attendance_date<=?1
      AND (ear.status NOT IN ('ABSENT','UNPAID_LEAVE','UNMARKED','NOT_CHECKED_IN')
        OR EXISTS (SELECT 1 FROM employee_overtime_sessions ot WHERE ot.attendance_id=ear.id))
      AND NOT EXISTS (SELECT 1 FROM employee_salary_frozen_days f WHERE f.employee_id=d.employee_id AND f.attendance_date=d.attendance_date)
      AND NOT EXISTS (SELECT 1 FROM finalized_salary p WHERE p.employee_id=d.employee_id AND p.period=substr(d.attendance_date,1,7))
  UNION ALL SELECT 'labourDue',COUNT(DISTINCT labour_id),COALESCE(SUM(earnings_paise-settled_paise),0)
    FROM labour_attendance_wage_settlement WHERE attendance_date<=?1 AND historical_lock=0 AND earnings_paise>settled_paise
`;

const reconciliationDependencies = `
  SELECT 'salaryReconciliation' AS code,COUNT(*) AS count,NULL AS amountPaise FROM (
    SELECT DISTINCT employee_id,period FROM employee_salary_date_reconciliation WHERE reason<>'FINALIZED_BUSINESS_PERIOD')
  UNION ALL SELECT 'advanceReconciliation',COUNT(*),NULL FROM employees e WHERE ${hasUnreconciledPayrollRecovery("e.id")}
  UNION ALL SELECT 'labourReconciliation',COUNT(*),NULL FROM labour_unallocated_wage_payments
`;

export async function readPlanChangeDependencies(db: D1Database, now: string, businessDate: string) {
  const checks = await db.batch<{ code: string; count: number; amountPaise: number | null }>([
    db.prepare(walletDependencies),
    db.prepare(walletBalanceDependencies),
    db.prepare(sessionDependencies).bind(now),
    db.prepare(payrollDependencies).bind(businessDate),
    db.prepare(reconciliationDependencies),
  ]);
  return checks.flatMap(check => check.results).filter(dependency => dependency.count > 0);
}
