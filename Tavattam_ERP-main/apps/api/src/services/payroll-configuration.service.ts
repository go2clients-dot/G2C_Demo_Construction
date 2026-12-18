import {
  DEFAULT_PAYROLL_SETTINGS,
  payrollOvertimePaymentRulesSchema,
  type PayrollOvertimePaymentRules,
  type EmployeePayrollConfigData,
  type EmployeePayrollConfigInput,
  type PayrollSettingsData,
} from "@tavattam/shared";

export const BASE_SALARY_DATE = "0001-01-01";

const payrollMonthFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
});

export function payrollMonth(year?: number, month?: number) {
  if (year === undefined || month === undefined) {
    const parts = payrollMonthFormatter.formatToParts(new Date());
    year ??= Number(parts.find(({ type }) => type === "year")?.value);
    month ??= Number(parts.find(({ type }) => type === "month")?.value);
  }
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

const salaryColumns = [
  "monthly_gross_paise", "basic_salary_paise", "da_paise", "hra_paise", "other_allowances_paise",
  "effective_date", "payroll_status", "pf_mode", "fixed_pf_paise", "esi_mode", "fixed_esi_paise",
  "pt_applicable", "other_deductions_paise", "salary_advance_recovery_paise",
];
const salaryColumnList = salaryColumns.join(", ");

// Old records can have mid-month dates. They apply to their recorded month.
function salaryForPeriod(employeeOnly: boolean) {
  const employeeFilter = employeeOnly ? "AND employee_id = ?" : "";
  return `WITH salary_versions AS (
  SELECT id, employee_id, ${salaryColumnList}, rowid AS revision_order
  FROM employee_payroll_config_history
  WHERE substr(effective_date, 1, 7) <= substr(?, 1, 7) ${employeeFilter}
  UNION ALL
  SELECT c.id, c.employee_id, ${salaryColumnList}, 0
  FROM employee_payroll_config c
  WHERE substr(c.effective_date, 1, 7) <= substr(?, 1, 7) ${employeeFilter}
    AND NOT EXISTS (SELECT 1 FROM employee_payroll_config_history h WHERE h.config_id = c.id)
), ranked_salary AS (
  SELECT *, ROW_NUMBER() OVER (
    PARTITION BY employee_id ORDER BY substr(effective_date, 1, 7) DESC, revision_order DESC
  ) AS rank
  FROM salary_versions
), period_salary AS (
  SELECT v.*, c.remarks
  FROM ranked_salary v
  JOIN employee_payroll_config c ON c.employee_id = v.employee_id
  WHERE v.rank = 1
)`;
}

export const periodSalary = salaryForPeriod(false);

export const salarySelection = `
  c.id AS configId,
  c.monthly_gross_paise AS monthlyGrossPaise,
  c.basic_salary_paise AS basicSalaryPaise,
  c.da_paise AS daPaise,
  c.hra_paise AS hraPaise,
  c.other_allowances_paise AS otherAllowancesPaise,
  c.effective_date AS effectiveDate,
  c.payroll_status AS payrollStatus,
  c.pf_mode AS pfMode,
  c.fixed_pf_paise AS fixedPfPaise,
  c.esi_mode AS esiMode,
  c.fixed_esi_paise AS fixedEsiPaise,
  c.pt_applicable AS ptApplicable,
  c.other_deductions_paise AS otherDeductionsPaise,
  c.salary_advance_recovery_paise AS salaryAdvanceRecoveryPaise,
  c.remarks`;

type SalaryRow = Partial<EmployeePayrollConfigData> & {
  configId?: string | null;
  employeeSalaryPaise?: number | null;
  joiningDate?: string;
};

export function salaryConfigFromRow(employeeId: string, row: SalaryRow) {
  const gross = Number(row.monthlyGrossPaise ?? row.employeeSalaryPaise ?? 0);
  const basic = Number(row.basicSalaryPaise ?? Math.round(gross * 0.5));
  const da = Number(row.daPaise ?? 0);
  const hra = Number(row.hraPaise ?? Math.round(gross * 0.25));
  return {
    employeeId,
    versionId: row.effectiveDate === BASE_SALARY_DATE ? null : row.configId ?? null,
    monthlyGrossPaise: gross,
    basicSalaryPaise: basic,
    daPaise: da,
    hraPaise: hra,
    otherAllowancesPaise: Number(row.otherAllowancesPaise ?? Math.max(0, gross - basic - da - hra)),
    effectiveDate: row.effectiveDate && row.effectiveDate !== BASE_SALARY_DATE ? row.effectiveDate : row.joiningDate ?? BASE_SALARY_DATE,
    payrollStatus: row.payrollStatus ?? "ACTIVE",
    pfMode: row.pfMode ?? "STATUTORY",
    fixedPfPaise: Number(row.fixedPfPaise ?? 0),
    esiMode: row.esiMode ?? "STATUTORY",
    fixedEsiPaise: Number(row.fixedEsiPaise ?? 0),
    ptApplicable: Boolean(row.ptApplicable),
    otherDeductionsPaise: Number(row.otherDeductionsPaise ?? 0),
    salaryAdvanceRecoveryPaise: Number(row.salaryAdvanceRecoveryPaise ?? 0),
    remarks: row.remarks ?? "",
  } satisfies EmployeePayrollConfigData & { versionId: string | null };
}

export async function getPeriodSalary(db: D1Database, employeeId: string, period: string) {
  const row = await db.prepare(`${salaryForPeriod(true)}
    SELECT e.salary_paise AS employeeSalaryPaise, e.joining_date AS joiningDate, ${salarySelection}
    FROM employees e LEFT JOIN period_salary c ON c.employee_id = e.id
    WHERE e.id = ?`).bind(period, employeeId, period, employeeId, employeeId).first<SalaryRow>();
  return row ? salaryConfigFromRow(employeeId, row) : null;
}

export async function saveSalaryRevision(db: D1Database, input: EmployeePayrollConfigInput, actorId: string) {
  const { employeeId } = input;
  const currentPeriod = payrollMonth();
  const revision = db.prepare(`INSERT INTO employee_payroll_config_history (
    id, config_id, employee_id, ${salaryColumnList}, changed_by, change_reason
  ) SELECT ?, id, employee_id, ${salaryColumns.map(() => "?").join(", ")}, ?, ?
    FROM employee_payroll_config WHERE employee_id = ?`).bind(
    crypto.randomUUID(), input.monthlyGrossPaise, input.basicSalaryPaise, input.daPaise, input.hraPaise,
    input.otherAllowancesPaise, input.effectiveDate, input.payrollStatus, input.pfMode, input.fixedPfPaise,
    input.esiMode, input.fixedEsiPaise, input.ptApplicable ? 1 : 0, input.otherDeductionsPaise,
    input.salaryAdvanceRecoveryPaise, actorId, input.changeReason || "Configuration updated", employeeId,
  );

  await db.batch([
    // Preserve the existing fallback before saving the employee's first explicit revision.
    db.prepare(`INSERT INTO employee_payroll_config (id, employee_id, monthly_gross_paise,
        basic_salary_paise, hra_paise, other_allowances_paise, effective_date)
      SELECT ?, id, gross, basic, hra, MAX(0, gross - basic - hra), ?
      FROM (SELECT id, COALESCE(salary_paise, 0) AS gross, ROUND(COALESCE(salary_paise, 0) * 0.5) AS basic,
        ROUND(COALESCE(salary_paise, 0) * 0.25) AS hra FROM employees WHERE id = ?)
      WHERE NOT EXISTS (SELECT 1 FROM employee_payroll_config WHERE employee_id = ?)`)
      .bind(crypto.randomUUID(), BASE_SALARY_DATE, employeeId, employeeId),
    db.prepare(`INSERT INTO employee_payroll_config_history (
        id, config_id, employee_id, ${salaryColumnList}, changed_by, change_reason
      ) SELECT ?, c.id, c.employee_id, ${salaryColumnList}, ?, 'Previous configuration'
      FROM employee_payroll_config c WHERE c.employee_id = ?
        AND NOT EXISTS (SELECT 1 FROM employee_payroll_config_history h WHERE h.config_id = c.id)`)
      .bind(crypto.randomUUID(), actorId, employeeId),
    revision,
    // Keep the existing employee master salary in sync for revisions already in force.
    db.prepare(`UPDATE employee_payroll_config AS c SET (${salaryColumnList}) = (
        SELECT ${salaryColumnList} FROM employee_payroll_config_history h
        WHERE h.config_id = c.id AND substr(h.effective_date, 1, 7) <= substr(?, 1, 7)
        ORDER BY substr(h.effective_date, 1, 7) DESC, h.rowid DESC LIMIT 1
      ), updated_at = CURRENT_TIMESTAMP
      WHERE c.employee_id = ? AND EXISTS (
        SELECT 1 FROM employee_payroll_config_history h
        WHERE h.config_id = c.id AND substr(h.effective_date, 1, 7) <= substr(?, 1, 7)
      )`).bind(currentPeriod, employeeId, currentPeriod),
    db.prepare(`UPDATE employee_payroll_config SET remarks = ? WHERE employee_id = ?`)
      .bind(input.remarks, employeeId),
    db.prepare(`UPDATE employees SET salary_paise = (
      SELECT monthly_gross_paise FROM employee_payroll_config WHERE employee_id = ?
    ), updated_at = CURRENT_TIMESTAMP WHERE id = ? AND EXISTS (
      SELECT 1 FROM employee_payroll_config WHERE employee_id = ? AND effective_date <> ?
    )`).bind(employeeId, employeeId, employeeId, BASE_SALARY_DATE),
  ]);

  return db.prepare("SELECT id FROM employee_payroll_config WHERE employee_id = ?")
    .bind(employeeId).first<string>("id");
}

function readOvertimePaymentRules(json: string | null | undefined): PayrollOvertimePaymentRules | undefined {
  if (!json) return undefined;
  try {
    return payrollOvertimePaymentRulesSchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}

export function payrollSettingsSnapshot<T extends PayrollSettingsData>(settings: T, employeeId: string) {
  const rules = settings.overtimePaymentRules;
  return rules ? { ...settings, overtimePaymentRules: {
    ...rules,
    employeeOverrides: rules.employeeOverrides.filter((override) => override.employeeId === employeeId),
  } } : settings;
}

export async function getPeriodPayrollSettings(db: D1Database, period: string): Promise<PayrollSettingsData & { versionId: string | null }> {
  // Older saves cleared is_active on superseded versions. An explicit disable is recorded in its audit event.
  const row = await db.prepare(`SELECT s.*, EXISTS (
    SELECT 1 FROM payroll_audit_logs a
    WHERE a.entity_type = 'PAYROLL_SETTINGS' AND a.entity_id = s.id AND a.action = 'CONFIG_SAVED'
      AND CASE WHEN json_valid(a.details_json) THEN json_extract(a.details_json, '$.isActive') = 0 ELSE 0 END
  ) AS explicitly_disabled
  FROM payroll_settings s WHERE substr(s.effective_from, 1, 7) <= substr(?, 1, 7)
  ORDER BY substr(s.effective_from, 1, 7) DESC, s.rowid DESC LIMIT 1`).bind(period).first<any>();

  if (!row || row.explicitly_disabled) return { ...DEFAULT_PAYROLL_SETTINGS, versionId: row?.id ?? null };
  return {
    versionId: row.id,
    effectiveFrom: row.effective_from,
    payrollDivisorMode: row.payroll_divisor_mode,
    customDivisor: row.custom_divisor,
    pfWageCeilingPaise: Number(row.pf_wage_ceiling_paise ?? DEFAULT_PAYROLL_SETTINGS.pfWageCeilingPaise),
    pfEmployeeRatePercent: Number(row.pf_employee_rate_percent ?? DEFAULT_PAYROLL_SETTINGS.pfEmployeeRatePercent),
    pfEmployerRatePercent: Number(row.pf_employer_rate_percent ?? DEFAULT_PAYROLL_SETTINGS.pfEmployerRatePercent),
    pfRestrictToCeiling: Boolean(row.pf_restrict_to_ceiling),
    esiWageCeilingPaise: Number(row.esi_wage_ceiling_paise ?? DEFAULT_PAYROLL_SETTINGS.esiWageCeilingPaise),
    esiEmployeeRatePercent: Number(row.esi_employee_rate_percent ?? DEFAULT_PAYROLL_SETTINGS.esiEmployeeRatePercent),
    esiEmployerRatePercent: Number(row.esi_employer_rate_percent ?? DEFAULT_PAYROLL_SETTINGS.esiEmployerRatePercent),
    ptRulesJson: row.pt_rules_json || DEFAULT_PAYROLL_SETTINGS.ptRulesJson,
    automatedPayrollEnabled: Boolean(row.automated_payroll_enabled),
    overtimePaymentRules: readOvertimePaymentRules(row.overtime_payment_rules_json) ?? DEFAULT_PAYROLL_SETTINGS.overtimePaymentRules,
    showPfColumn: row.show_pf_column == null ? true : Boolean(row.show_pf_column),
    showEsiColumn: row.show_esi_column == null ? true : Boolean(row.show_esi_column),
    showPtColumn: row.show_pt_column == null ? true : Boolean(row.show_pt_column),
    isActive: true,
  };
}
