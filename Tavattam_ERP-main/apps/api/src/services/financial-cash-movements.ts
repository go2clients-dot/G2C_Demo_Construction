// Classify cash using the underlying business records; account IDs identify
// where cash was held and do not determine the project or company classification.
export function cashMovementsSql(options: { employee: boolean; paymentKind: boolean; payroll: boolean; funding: boolean; module: boolean; expenseMethod: boolean; workerAdvances?: boolean }) {
  const advance = options.paymentKind ? "ep.payment_kind = 'ADVANCE'" : "0";
  // Employee disbursements use the same primary key for their expense mirror.
  return `
    SELECT 'cp-' || cp.id AS id, cp.project_id AS projectId, cp.payment_date AS date,
      'CLIENT_PAYMENT' AS type, 'Client Payment' AS category, cp.amount_paise AS amountPaise,
      'INFLOW' AS direction, COALESCE(NULLIF(cp.notes, ''), 'Client payment received') AS description,
      COALESCE(NULLIF(cp.transaction_reference, ''), cp.id) AS reference, c.full_name AS counterparty, NULL AS expenseId,
      cp.payment_mode AS paymentMode, cp.created_at AS createdAt, COALESCE(cp.decided_by, cp.submitted_by) AS actorId
    FROM client_payment_submissions cp LEFT JOIN clients c ON c.id = cp.client_id
    WHERE cp.status = 'CONFIRMED'

    UNION ALL
    SELECT 'exp-' || e.id, e.project_id, e.expense_date, 'DIRECT_EXPENSE', e.category,
      MAX(0, CASE WHEN e.amount_paid_paise > 0 THEN e.amount_paid_paise
               WHEN e.payment_status = 'PAID' THEN e.amount_paise ELSE 0 END
        - COALESCE((SELECT SUM(vp.amount_paise) FROM vendor_payments vp WHERE vp.expense_id = e.id), 0)),
      'OUTFLOW', e.description, COALESCE(NULLIF(e.reference, ''), e.id), e.payee_name, e.id, ${options.expenseMethod ? "e.payment_method" : "NULL"}, e.created_at, e.created_by
    FROM expenses e
    WHERE e.settlement_type = 'SITE_FUNDS' AND e.payment_status IN ('PAID', 'PARTIALLY_PAID')
      AND e.corrected_by_id IS NULL
      ${options.employee ? `AND NOT EXISTS (SELECT 1 FROM employee_payments ep WHERE ep.id = e.id)` : ""}
      AND NOT EXISTS (SELECT 1 FROM ledger_entries le WHERE le.reference_id = e.id AND le.direction = 'DEBIT'
        AND le.reference_type IN ('EMPLOYEE_PAYMENT', 'PAYROLL_PAYMENT'))

    UNION ALL
    SELECT 'ven-' || vp.id, e.project_id, vp.payment_date, 'VENDOR_PAYMENT', e.category, vp.amount_paise,
      'OUTFLOW', e.description, COALESCE(NULLIF(vp.reference, ''), vp.id), v.name, e.id, vp.payment_mode, vp.created_at, vp.recorded_by
    FROM vendor_payments vp JOIN expenses e ON e.id = vp.expense_id JOIN vendors v ON v.id = vp.vendor_id
    WHERE vp.funding_source <> 'SUPERVISOR_PERSONAL'

    UNION ALL
    SELECT 'lab-' || lp.id, lp.project_id, lp.payment_date, 'LABOUR_PAYMENT', 'Labour Wages', lp.amount_paise-lp.advance_paise,
      'OUTFLOW', 'Labour wage payment', COALESCE(NULLIF(lp.reference, ''), lp.id), l.name, NULL, lp.payment_mode, lp.created_at, lp.recorded_by
    FROM labour_payments lp LEFT JOIN labours l ON l.id = lp.labour_id
    WHERE lp.funding_source <> 'SUPERVISOR_PERSONAL' AND lp.amount_paise > lp.advance_paise

    UNION ALL
    SELECT 'lab-advance-' || lp.id, lp.project_id, lp.payment_date, 'LABOUR_PAYMENT', 'Labour Advances', lp.advance_paise,
      'OUTFLOW', 'Labour advance', COALESCE(NULLIF(lp.reference, ''), lp.id), l.name, NULL, lp.payment_mode, lp.created_at, lp.recorded_by
    FROM labour_payments lp LEFT JOIN labours l ON l.id = lp.labour_id
    WHERE lp.funding_source <> 'SUPERVISOR_PERSONAL' AND lp.advance_paise > 0

    ${options.workerAdvances ? `UNION ALL
    SELECT 'worker-advance-' || a.id, NULL, a.payment_date, 'LABOUR_ADVANCE', 'Labour Advances', a.amount_paise,
      'OUTFLOW', 'Labour advance', a.reference, l.name, NULL, a.payment_mode, a.created_at, a.recorded_by
    FROM labour_worker_advances a JOIN labours l ON l.id=a.labour_id` : ""}

    UNION ALL
    SELECT 'rem-' || rp.id, rp.project_id, rp.payment_date, 'REIMBURSEMENT', COALESCE(e.category, 'Reimbursement'),
      rp.amount_paise, 'OUTFLOW', rc.description, COALESCE(NULLIF(rp.reference, ''), rp.id), u.display_name, rc.expense_id, rp.payment_mode, rp.created_at, rp.recorded_by
    FROM reimbursement_payments rp JOIN reimbursement_claims rc ON rc.id = rp.reimbursement_claim_id
    LEFT JOIN expenses e ON e.id = rc.expense_id LEFT JOIN users u ON u.id = rc.requester_user_id

    ${options.employee ? `UNION ALL
    SELECT 'emp-' || ep.id, NULL, ep.payment_date,
      CASE WHEN ${advance} THEN 'SALARY_ADVANCE' ELSE 'EMPLOYEE_SALARY' END,
      CASE WHEN ${advance} THEN 'Employee Advance' ELSE 'Employee Salary' END,
      ep.amount_paise, 'OUTFLOW', CASE WHEN ${advance} THEN 'Salary advance' ELSE 'Salary payment' END,
      COALESCE(NULLIF(ep.reference, ''), ep.id), e.full_name, NULL, ep.payment_mode, ep.created_at, ep.recorded_by
    FROM employee_payments ep JOIN employees e ON e.id = ep.employee_id` : ""}

    ${options.payroll ? `UNION ALL
    SELECT 'payroll-' || pp.id, NULL, pp.payment_date, 'PAYROLL_PAYMENT', 'Employee Salary', pp.amount_paise,
      'OUTFLOW', 'Payroll disbursement', COALESCE(NULLIF(pp.reference_number, ''), pp.id), e.full_name, NULL, pp.payment_method, pp.created_at, pp.recorded_by
    FROM payroll_payments pp JOIN employees e ON e.id = pp.employee_id` : ""}

    ${options.funding ? `UNION ALL
    SELECT 'funding-' || cf.id, NULL, cf.funding_date, 'COMPANY_FUNDING', 'Company Funding', cf.amount_paise,
      'FUNDING', 'Direct company funding', COALESCE(NULLIF(cf.reference, ''), cf.id), cf.funding_source, NULL, cf.payment_method, cf.created_at, cf.recorded_by
    FROM company_wallet_fundings cf` : ""}

    ${options.module ? `UNION ALL
    SELECT 'legacy-' || le.id, le.project_id, COALESCE(t.payment_date, date(le.created_at)),
      'DIRECT_EXPENSE', 'Legacy Payment', le.amount_paise, 'OUTFLOW', le.description,
      COALESCE(NULLIF(t.transaction_reference, ''), le.reference_id), u.display_name, NULL, t.payment_method, le.created_at, le.created_by
    FROM ledger_entries le LEFT JOIN simple_payment_transactions t ON t.id = le.reference_id
    LEFT JOIN users u ON u.id = t.recipient_user_id
    WHERE le.direction = 'DEBIT' AND le.transaction_type = 'EXPENSE' AND le.reference_type = 'PAYMENT_MODULE'` : ""}
  `;
}
