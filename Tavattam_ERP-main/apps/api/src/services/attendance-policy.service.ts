import type { D1Database } from "@cloudflare/workers-types";
import {
  type AttendanceRule,
  type AttendanceRuleAssignment,
  type AttendanceRuleAssignmentInput,
  type AttendanceRuleHistoryItem,
} from "@tavattam/shared";
import { ApiError } from "../lib/http";

const ensuredDatabases = new WeakSet<D1Database>();

export async function ensureAttendanceSettingsTables(db: D1Database): Promise<void> {
  if (ensuredDatabases.has(db)) return;
  try {
    await db.batch([
      db.prepare(`
        CREATE TABLE IF NOT EXISTS attendance_rules (
          id text PRIMARY KEY NOT NULL,
          name text NOT NULL,
          is_active integer DEFAULT 1 NOT NULL,
          effective_date text NOT NULL,
          version integer DEFAULT 1 NOT NULL,
          previous_version_id text,
          standard_working_hours real DEFAULT 8.0 NOT NULL,
          shift_start_time text DEFAULT '09:00' NOT NULL,
          grace_time_minutes integer DEFAULT 15 NOT NULL,
          enable_late_deduction integer DEFAULT 0 NOT NULL,
          max_allowed_late_entries integer DEFAULT 2 NOT NULL,
          reset_period text DEFAULT 'MONTHLY' NOT NULL,
          enable_overtime integer DEFAULT 1 NOT NULL,
          require_ot_approval integer DEFAULT 0 NOT NULL,
          assignment_scope text DEFAULT 'ALL' NOT NULL,
          applies_to_employees integer DEFAULT 1 NOT NULL,
          applies_to_labours integer DEFAULT 1 NOT NULL,
          allow_manual_overrides integer DEFAULT 1 NOT NULL,
          created_by text,
          updated_by text,
          created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
          updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
          FOREIGN KEY (created_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action,
          FOREIGN KEY (updated_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
        )
      `),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS attendance_rule_assignments (
          id text PRIMARY KEY NOT NULL,
          rule_id text NOT NULL,
          target_type text NOT NULL,
          target_id text NOT NULL,
          created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
          updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
          FOREIGN KEY (rule_id) REFERENCES attendance_rules(id) ON UPDATE no action ON DELETE cascade
        )
      `),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS attendance_rule_history (
          id text PRIMARY KEY NOT NULL,
          rule_id text NOT NULL,
          version integer NOT NULL,
          snapshot_json text NOT NULL,
          changed_by text,
          change_reason text DEFAULT '' NOT NULL,
          created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
          FOREIGN KEY (rule_id) REFERENCES attendance_rules(id) ON UPDATE no action ON DELETE cascade,
          FOREIGN KEY (changed_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
        )
      `),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS attendance_deduction_audit_logs (
          id text PRIMARY KEY NOT NULL,
          target_type text NOT NULL,
          target_id text NOT NULL,
          attendance_date text NOT NULL,
          attendance_record_id text NOT NULL,
          action text NOT NULL,
          deduction_paise integer DEFAULT 0 NOT NULL,
          rule_id text,
          rule_version integer,
          performed_by text,
          reason text DEFAULT '' NOT NULL,
          created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
          FOREIGN KEY (rule_id) REFERENCES attendance_rules(id) ON UPDATE no action ON DELETE no action,
          FOREIGN KEY (performed_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
        )
      `),
    ]);

    // Ensure additive columns on existing attendance tables if needed
    const plaInfo = await db.prepare("PRAGMA table_info(project_labour_attendance)").all();
    const plaCols = new Set((plaInfo.results ?? []).map((c: any) => c.name));
    if (!plaCols.has("is_late")) {
      await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN is_late integer").run().catch(() => { });
    }
    if (!plaCols.has("arrival_time")) {
      await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN arrival_time text").run().catch(() => { });
    }
    if (!plaCols.has("late_chargeable")) {
      await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN late_chargeable integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }
    if (!plaCols.has("late_deduction_paise")) {
      await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN late_deduction_paise integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }
    if (!plaCols.has("late_excused")) {
      await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN late_excused integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }
    if (!plaCols.has("late_excuse_reason")) {
      await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN late_excuse_reason text").run().catch(() => { });
    }
    if (!plaCols.has("applied_rule_id")) {
      await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN applied_rule_id text REFERENCES attendance_rules(id)").run().catch(() => { });
    }
    if (!plaCols.has("applied_rule_version")) {
      await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN applied_rule_version integer").run().catch(() => { });
    }
    if (!plaCols.has("standard_hours_snapshot")) {
      await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN standard_hours_snapshot real DEFAULT 8.0 NOT NULL").run().catch(() => { });
    }

    const eraInfo = await db.prepare("PRAGMA table_info(employee_attendance_records)").all();
    const eraCols = new Set((eraInfo.results ?? []).map((c: any) => c.name));
    if (!eraCols.has("is_late")) {
      await db.prepare("ALTER TABLE employee_attendance_records ADD COLUMN is_late integer").run().catch(() => { });
    }
    if (!eraCols.has("arrival_time")) {
      await db.prepare("ALTER TABLE employee_attendance_records ADD COLUMN arrival_time text").run().catch(() => { });
    }
    if (!eraCols.has("late_chargeable")) {
      await db.prepare("ALTER TABLE employee_attendance_records ADD COLUMN late_chargeable integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }
    if (!eraCols.has("late_deduction_paise")) {
      await db.prepare("ALTER TABLE employee_attendance_records ADD COLUMN late_deduction_paise integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }
    if (!eraCols.has("late_excused")) {
      await db.prepare("ALTER TABLE employee_attendance_records ADD COLUMN late_excused integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }
    if (!eraCols.has("late_excuse_reason")) {
      await db.prepare("ALTER TABLE employee_attendance_records ADD COLUMN late_excuse_reason text").run().catch(() => { });
    }
    if (!eraCols.has("applied_rule_id")) {
      await db.prepare("ALTER TABLE employee_attendance_records ADD COLUMN applied_rule_id text REFERENCES attendance_rules(id)").run().catch(() => { });
    }
    if (!eraCols.has("applied_rule_version")) {
      await db.prepare("ALTER TABLE employee_attendance_records ADD COLUMN applied_rule_version integer").run().catch(() => { });
    }

    const peInfo = await db.prepare("PRAGMA table_info(payroll_entries)").all();
    const peCols = new Set((peInfo.results ?? []).map((c: any) => c.name));
    if (!peCols.has("overtime_earnings_paise")) {
      await db.prepare("ALTER TABLE payroll_entries ADD COLUMN overtime_earnings_paise integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }
    if (!peCols.has("late_deduction_paise")) {
      await db.prepare("ALTER TABLE payroll_entries ADD COLUMN late_deduction_paise integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }
    if (!peCols.has("qualifying_late_count")) {
      await db.prepare("ALTER TABLE payroll_entries ADD COLUMN qualifying_late_count integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }
    if (!peCols.has("chargeable_late_count")) {
      await db.prepare("ALTER TABLE payroll_entries ADD COLUMN chargeable_late_count integer DEFAULT 0 NOT NULL").run().catch(() => { });
    }

    ensuredDatabases.add(db);
  } catch { }
}

export function formatAttendanceRuleRow(row: any, assignments: AttendanceRuleAssignment[] = []): AttendanceRule {
  return {
    id: row.id,
    name: row.name,
    isActive: Boolean(row.is_active),
    effectiveDate: row.effective_date,
    version: Number(row.version ?? 1),
    previousVersionId: row.previous_version_id ?? null,
    standardWorkingHours: Number(row.standard_working_hours ?? 8.0),
    shiftStartTime: row.shift_start_time ?? "09:00",
    graceTimeMinutes: Number(row.grace_time_minutes ?? 15),
    enableLateDeduction: Boolean(row.enable_late_deduction),
    maxAllowedLateEntries: Number(row.max_allowed_late_entries ?? 2),
    resetPeriod: row.reset_period ?? "MONTHLY",
    enableOvertime: Boolean(row.enable_overtime),
    requireOtApproval: Boolean(row.require_ot_approval),
    assignmentScope: row.assignment_scope ?? "ALL",
    appliesToEmployees: Boolean(row.applies_to_employees),
    appliesToLabours: Boolean(row.applies_to_labours),
    allowManualOverrides: Boolean(row.allow_manual_overrides),
    createdBy: row.created_by ?? null,
    updatedBy: row.updated_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    assignments,
  };
}

export async function getRuleAssignments(db: D1Database, ruleId: string): Promise<AttendanceRuleAssignment[]> {
  const rows = await db
    .prepare("SELECT * FROM attendance_rule_assignments WHERE rule_id = ? ORDER BY target_type ASC, target_id ASC")
    .bind(ruleId)
    .all<any>();

  return (rows.results ?? []).map((r: any) => ({
    id: r.id,
    ruleId: r.rule_id,
    targetType: r.target_type,
    targetId: r.target_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function getRuleHistory(db: D1Database, ruleId: string): Promise<AttendanceRuleHistoryItem[]> {
  const rows = await db
    .prepare("SELECT * FROM attendance_rule_history WHERE rule_id = ? ORDER BY version DESC")
    .bind(ruleId)
    .all<any>();

  return (rows.results ?? []).map((r: any) => ({
    id: r.id,
    ruleId: r.rule_id,
    version: Number(r.version),
    snapshotJson: r.snapshot_json,
    changedBy: r.changed_by ?? null,
    changeReason: r.change_reason ?? "",
    createdAt: r.created_at,
  }));
}

export async function validateRuleAssignments(
  db: D1Database,
  scope: string,
  assignments: AttendanceRuleAssignmentInput[]
): Promise<void> {
  if (scope === "ALL") {
    return;
  }

  for (const a of assignments) {
    if (a.targetType === "DEPARTMENT") {
      const exists = await db
        .prepare("SELECT id FROM departments WHERE id = ?")
        .bind(a.targetId)
        .first();
      if (!exists) {
        throw new ApiError(400, "INVALID_ASSIGNMENT", `Department with ID "${a.targetId}" does not exist`);
      }
    } else if (a.targetType === "EMPLOYEE") {
      const exists = await db
        .prepare("SELECT id FROM employees WHERE id = ?")
        .bind(a.targetId)
        .first();
      if (!exists) {
        throw new ApiError(400, "INVALID_ASSIGNMENT", `Employee with ID "${a.targetId}" does not exist`);
      }
    } else if (a.targetType === "LABOUR") {
      const exists = await db
        .prepare("SELECT id FROM labours WHERE id = ?")
        .bind(a.targetId)
        .first();
      if (!exists) {
        throw new ApiError(400, "INVALID_ASSIGNMENT", `Labourer with ID "${a.targetId}" does not exist`);
      }
    }
  }
}

export async function checkConflictingRuleAssignments(
  db: D1Database,
  rule: {
    id?: string;
    effectiveDate: string;
    assignmentScope: string;
    appliesToEmployees: boolean;
    appliesToLabours: boolean;
    assignments: AttendanceRuleAssignmentInput[];
  }
): Promise<void> {
  const excludeIdClause = rule.id ? "AND r.id != ?" : "";
  const baseBindings = rule.id ? [rule.effectiveDate, rule.id] : [rule.effectiveDate];

  if (rule.assignmentScope === "ALL") {
    const query = `
      SELECT r.id, r.name, r.applies_to_employees, r.applies_to_labours
      FROM attendance_rules r
      WHERE r.is_active = 1
        AND r.assignment_scope = 'ALL'
        AND r.effective_date = ?
        ${excludeIdClause}
    `;
    const rows = await db.prepare(query).bind(...baseBindings).all<any>();
    for (const row of rows.results ?? []) {
      const empOverlap = rule.appliesToEmployees && Boolean(row.applies_to_employees);
      const labourOverlap = rule.appliesToLabours && Boolean(row.applies_to_labours);
      if (empOverlap || labourOverlap) {
        throw new ApiError(
          409,
          "CONFLICTING_RULE",
          `An active global attendance rule ("${row.name}") already applies on effective date ${rule.effectiveDate}`
        );
      }
    }
    return;
  }

  for (const a of rule.assignments) {
    const query = `
      SELECT r.id, r.name
      FROM attendance_rules r
      JOIN attendance_rule_assignments ra ON ra.rule_id = r.id
      WHERE r.is_active = 1
        AND r.effective_date = ?
        AND ra.target_type = ?
        AND ra.target_id = ?
        ${excludeIdClause}
      LIMIT 1
    `;
    const bindings = rule.id
      ? [rule.effectiveDate, a.targetType, a.targetId, rule.id]
      : [rule.effectiveDate, a.targetType, a.targetId];
    const conflict = await db.prepare(query).bind(...bindings).first<{ id: string; name: string }>();
    if (conflict) {
      throw new ApiError(
        409,
        "CONFLICTING_RULE",
        `Target ${a.targetType} "${a.targetId}" is already assigned to active rule "${conflict.name}" on effective date ${rule.effectiveDate}`
      );
    }
  }
}

export interface EffectiveRuleResolutionResult {
  resolved: boolean;
  ruleId: string | null;
  version: number | null;
  rule: AttendanceRule | null;
  source: "INDIVIDUAL" | "DEPARTMENT" | "GLOBAL" | "NONE";
}

function compareRulePrecedence(a: AttendanceRule, b: AttendanceRule): number {
  if (a.effectiveDate !== b.effectiveDate) {
    return a.effectiveDate > b.effectiveDate ? -1 : 1;
  }
  if (a.version !== b.version) {
    return a.version > b.version ? -1 : 1;
  }
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt > b.updatedAt ? -1 : 1;
  }
  return a.id.localeCompare(b.id);
}

/**
 * For a given attendance rule row from the DB, retrieves the effective rule configuration
 * as of a specific attendance date, considering both current state and historical snapshots.
 * Returns null if the rule was not yet effective on that date, or was inactive on that date,
 * or did not apply to the worker type on that date.
 */
async function getEffectiveRuleVersionForDate(
  db: D1Database,
  ruleRow: any,
  attendanceDate: string,
  subjectType: "EMPLOYEE" | "LABOUR"
): Promise<AttendanceRule | null> {
  const currentAssignments = await getRuleAssignments(db, ruleRow.id);
  const currentVersion = formatAttendanceRuleRow(ruleRow, currentAssignments);

  // Load all historical snapshots for this rule
  const historyRows = await db
    .prepare("SELECT version, snapshot_json FROM attendance_rule_history WHERE rule_id = ? ORDER BY version DESC")
    .bind(ruleRow.id)
    .all<{ version: number; snapshot_json: string }>();

  const versions: AttendanceRule[] = [currentVersion];
  for (const h of historyRows.results ?? []) {
    try {
      const parsed = JSON.parse(h.snapshot_json) as AttendanceRule;
      versions.push(parsed);
    } catch { }
  }

  // Filter versions whose effectiveDate <= attendanceDate
  const applicableVersions = versions.filter((v) => v.effectiveDate <= attendanceDate);
  if (applicableVersions.length === 0) {
    return null;
  }

  // Sort descending by effectiveDate, then by version
  applicableVersions.sort((a, b) => {
    if (a.effectiveDate !== b.effectiveDate) {
      return a.effectiveDate > b.effectiveDate ? -1 : 1;
    }
    return b.version - a.version;
  });

  const effectiveVersion = applicableVersions[0];
  if (!effectiveVersion || !effectiveVersion.isActive) {
    return null;
  }

  if (subjectType === "EMPLOYEE" && !effectiveVersion.appliesToEmployees) {
    return null;
  }
  if (subjectType === "LABOUR" && !effectiveVersion.appliesToLabours) {
    return null;
  }

  return effectiveVersion;
}

/**
 * Resolves the applicable attendance policy for an employee or labourer on a given date.
 * Priority order:
 * 1. Individual assignment (EMPLOYEE or LABOUR target)
 * 2. Department assignment (EMPLOYEE only)
 * 3. Global ("ALL") assignment
 * Conflict resolution among equal priority rules:
 * - Latest effective_date
 * - Highest version
 * - Most recent updated_at / id tiebreak
 */
export async function getEffectiveAttendanceRule(
  db: D1Database,
  input: {
    subjectId: string;
    subjectType: "EMPLOYEE" | "LABOUR";
    attendanceDate: string;
  }
): Promise<EffectiveRuleResolutionResult> {
  await ensureAttendanceSettingsTables(db);
  const { subjectId, subjectType, attendanceDate } = input;

  let departmentId: string | null = null;
  if (subjectType === "EMPLOYEE") {
    const emp = await db
      .prepare("SELECT id, department_id AS departmentId FROM employees WHERE id = ?")
      .bind(subjectId)
      .first<{ id: string; departmentId: string | null }>();
    if (!emp) {
      return { resolved: false, ruleId: null, version: null, rule: null, source: "NONE" };
    }
    departmentId = emp.departmentId;
  } else if (subjectType === "LABOUR") {
    const labour = await db
      .prepare("SELECT id FROM labours WHERE id = ?")
      .bind(subjectId)
      .first<{ id: string }>();
    if (!labour) {
      return { resolved: false, ruleId: null, version: null, rule: null, source: "NONE" };
    }
  }

  const allRules = await db.prepare("SELECT * FROM attendance_rules").all<any>();

  let bestIndividual: AttendanceRule | null = null;
  let bestDepartment: AttendanceRule | null = null;
  let bestGlobal: AttendanceRule | null = null;

  for (const r of allRules.results ?? []) {
    const eff = await getEffectiveRuleVersionForDate(db, r, attendanceDate, subjectType);
    if (!eff) continue;

    // Priority 1: Individual assignment
    const hasIndividualMatch = (eff.assignments ?? []).some(
      (a: AttendanceRuleAssignment) => a.targetType === subjectType && a.targetId === subjectId
    );
    if (hasIndividualMatch) {
      if (!bestIndividual || compareRulePrecedence(eff, bestIndividual) < 0) {
        bestIndividual = eff;
      }
    }

    // Priority 2: Department assignment (EMPLOYEE only)
    if (subjectType === "EMPLOYEE" && departmentId && eff.assignmentScope === "DEPARTMENT") {
      const hasDeptMatch = (eff.assignments ?? []).some(
        (a: AttendanceRuleAssignment) => a.targetType === "DEPARTMENT" && a.targetId === departmentId
      );
      if (hasDeptMatch) {
        if (!bestDepartment || compareRulePrecedence(eff, bestDepartment) < 0) {
          bestDepartment = eff;
        }
      }
    }

    // Priority 3: Global ("ALL") assignment
    if (eff.assignmentScope === "ALL") {
      if (!bestGlobal || compareRulePrecedence(eff, bestGlobal) < 0) {
        bestGlobal = eff;
      }
    }
  }

  if (bestIndividual) {
    return {
      resolved: true,
      ruleId: bestIndividual.id,
      version: bestIndividual.version,
      rule: bestIndividual,
      source: "INDIVIDUAL",
    };
  }

  if (bestDepartment) {
    return {
      resolved: true,
      ruleId: bestDepartment.id,
      version: bestDepartment.version,
      rule: bestDepartment,
      source: "DEPARTMENT",
    };
  }

  if (bestGlobal) {
    return {
      resolved: true,
      ruleId: bestGlobal.id,
      version: bestGlobal.version,
      rule: bestGlobal,
      source: "GLOBAL",
    };
  }

  return { resolved: false, ruleId: null, version: null, rule: null, source: "NONE" };
}

/**
 * Retrieves a historical version snapshot of an attendance rule.
 * If version matches current active row, returns current row.
 * If version < current row, retrieves snapshot from attendance_rule_history.
 */
export async function getHistoricalAttendanceRuleVersion(
  db: D1Database,
  ruleId: string,
  version: number
): Promise<AttendanceRule | null> {
  await ensureAttendanceSettingsTables(db);
  const current = await db
    .prepare("SELECT * FROM attendance_rules WHERE id = ?")
    .bind(ruleId)
    .first<any>();

  if (!current) return null;

  if (Number(current.version) === version) {
    const assignments = await getRuleAssignments(db, ruleId);
    return formatAttendanceRuleRow(current, assignments);
  }

  const historyRow = await db
    .prepare("SELECT snapshot_json FROM attendance_rule_history WHERE rule_id = ? AND version = ?")
    .bind(ruleId, version)
    .first<{ snapshot_json: string }>();

  if (historyRow) {
    try {
      return JSON.parse(historyRow.snapshot_json) as AttendanceRule;
    } catch {
      return null;
    }
  }

  return null;
}
