import { hasPlanChangeSchema } from "../services/system-integrity.service";
import { assertIndependentEmploymentAction } from "../lib/employment-authorization";
import { hasDailySalarySettlement } from "../services/standard-salary-settlement.service";
import { applyDueLeavePolicyChange, prepareRejectedLeaveRelease, readScheduledLeavePolicyChange } from "../services/employee-leave-transitions.service";
import { hasWorkspaceModule } from "@tavattam/shared";
import {
  attendanceSettingsSchema,
  approvedAttendanceFineSchema, attendanceFineReasons, attendanceFineSchema, recordedAttendanceFinesSchema, effectiveWorkingMilliseconds,
  type AttendanceFine, type EmployeeLateCondition,
  employeeBackgroundTrackingUpdateSchema,
  calculateHaversineDistanceMeters,
  calculateEmployeeOvertime,
  calculateShiftAttendance,
  correctEmployeeAttendanceSchema,
  createLeaveRequestSchema,
  DEFAULT_EMPLOYEE_PUNCTUALITY_RULES,
  DEFAULT_EMPLOYEE_OVERTIME_RULES,
  DEFAULT_EMPLOYEE_GEOFENCE_RULES,
  EMPLOYEE_GEOFENCE_HEAD_OFFICE,
  employeeGeofenceRulesSchema,
  type EmployeeGeofenceAttempt,
  type EmployeeGeofenceResult,
  type EmployeeGeofenceResults,
  EMPLOYEE_ATTENDANCE_MAX_ACCURACY_METERS,
  EMPLOYEE_ATTENDANCE_MAX_AGE_MS,
  EMPLOYEE_ATTENDANCE_RADIUS_METERS,
  employeeCheckInSchema,
  employeeCheckOutSchema,
  employeeAttendanceModes,
  employeePunctualityRulesSchema,
  employeeOvertimeRulesSchema,
  employeeOvertimeSnapshotSchema,
  employeeOvertimeGroupSnapshotSchema,
  employeeWorkingHoursSnapshotSchema, workingHoursExclusions, workingHoursMidpoint, workingTimeRangeSchema,
  getKolkataTodayIso,
  getDirectRotationPeriod,
  getRotationShiftId,
  getShiftDurationMinutes,
  shiftDurationNetMinutes,
  getEmployeeShiftWindow,
  hasValidGpsCoordinates,
  holidaySchema,
  leaveTypeSchema,
  officeAttendanceLocationSchema,
  overtimeMinutesToMultiplier,
  overtimeMultiplierToHours,
  overtimeMultiplierToValue,
  type OvertimeMultiplier,
  recordEmployeeAttendanceSchema,
  type RecordEmployeeAttendanceInput,
  reviewLeaveRequestSchema,
  selfGpsAttendanceSchema,
  shiftSchema,
  shiftRotationSchema,
  shiftDays,
  workplaceLocationSchema,
  type EmployeeAttendanceCaptureRequirements,
  type EmployeeAttendanceMode,
  type EmployeeApprovedLeave,
  type EmployeeCalendarDay,
  type PayrollAttendanceBreakdown,
  type EmployeeOvertimeResult,
  type EmployeePunctualityReport,
  type EmployeeOvertimeRules,
  type EmployeeOvertimeStatus,
} from "@tavattam/shared";
import {
  employeeGeofenceMessages,
  geofenceDenial,
  readEmployeeGeofenceRules,
  recordBlockedGeofenceAttempt,
  type EmployeeGeofenceSnapshot,
} from "../services/employee-geofence.service";
import { canManageAttendanceSettings, readAttendanceWorkplaceIds, readEmployeePunchVerification, resolveEmployeeAttendanceMode } from "../services/employee-attendance-configuration.service";
import { createNotification, getEmployeeUserId } from "../lib/notifications";
import { prepareR2Upload } from "../lib/image-processing";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { ApiError, parseJson } from "../lib/http";
import { hasPermission, isAdministrativeRole } from "../lib/permissions";
import { getActivePlan, requirePlanFeature, validateActivePlan, type PlanValidationResult } from "../services/plan-validator.service";
import {
  getEmployeePunctualityReports,
  parseEmployeePunctualityRules,
  readEmployeePunctualityRules,
  resolvePunchPunctualityRules,
} from "../services/employee-punctuality.service";
import {
  approvedLeaveStatus,
  classifyEmployeeDay,
  countEmployeeNonworkingDays,
  getEmployeeLeaveAllowance,
  readEmployeeHolidayCalendar,
  isEligibleForLeave,
  leaveDateRange,
  readAttendanceJson,
  readLeavePolicy,
  splitApprovedHalfDay,
  type LeavePolicySnapshot,
} from "../services/employee-leave-calendar.service";
import {
  calculateEmployeeSalary,
  getDaysInMonth,
  getPayrollAttendanceDayTotals,
} from "../services/payroll";
import { readPayrollEmployeeSnapshot } from "../services/payroll-reporting.service";
import { collectPayrollOvertime, creditGroupHolidaysToManualAggregate, isManualPayrollAggregateComplete, resolveMonthlyPayrollAttendance, type MonthlyPayrollAttendanceRow } from "../services/payroll-attendance.service";
import { getPeriodPayrollSettings, getPeriodSalary, payrollMonth, payrollSettingsSnapshot } from "../services/payroll-configuration.service";
import {
  getBackgroundTrackingSettings,
  saveBackgroundTrackingSettings,
  stopTrackingSession,
} from "../services/employee-tracking.service";
import { attendanceCheckoutDeadline, openAttendancePunch, overnightShift, shiftSnapshot } from "../services/employee-attendance-session.service";
import type { AppBindings, AuthUser } from "../types";
import { employeeHolidayGroupRoutes } from "./employee-holiday-groups";
import { employeeLeavePolicyGroupRoutes } from "./employee-leave-policy-groups";
import { calculateAssignedOvertime, evaluateOvertimeDuration, readAssignedOvertimePolicy, readOvertimePolicyResult, weeklyOvertimeReviewMinutes } from "../services/employee-overtime-policies.service";
import { snapshotEmployeeWorkingHours } from "../services/employee-working-hours.service";
import { employeeEarlyDeparturePolicyRoutes, employeeLatePolicyRoutes, employeeOvertimePolicyRoutes, employeeWorkingHoursPolicyRoutes } from "./employee-late-policies";
import { collectPunctualityPolicyReviews, snapshotEmployeePunctualityPolicies, readEmployeeLatePolicy } from "../services/employee-late-policies.service";
import {
  groupVersionOn, hasAttendancePolicyTransitions, hasLeavePolicyGroups, leaveGroupOn, legacyCarryAvailableOn, readEmployeeGroupBalances, readGroupedLeaveAllowance, readGroupVersions, readLeaveAssignments,
} from "../services/employee-leave-policy-groups.service";

import { employeePunchCaptureRequirements, isApprovedPunchIp, trustedPunchIp, verifyEmployeePunch } from "../services/employee-punch-verification.service";

import { sha256 } from "../lib/crypto";

import {
  activeOvertimeSession, additionalOvertimeMinutes, hasOvertimeSessions, listOvertimeSessions,
  overtimeSessionDetails, overtimeWindowEnd, type OvertimeSession,
} from "../services/employee-overtime-sessions.service";
import { assertBusinessSalaryDate, businessSalaryDateAvailable, hasSalaryDateOwnership, salaryDateNotFrozen, hasUnifiedSalarySettlement } from "../services/employee-salary-date.service";
import { automatedPayrollVersionMatches, refreshAutomatedAttendancePayroll } from "../services/automated-attendance-sync.service";
import { writeAutomatedPayrollDrafts } from "../services/payroll-drafts.service";

export const employeeAttendanceRoutes = new Hono<AppBindings>();

const ensuredDatabases = new WeakSet<D1Database>();
const protectedAttendanceDecision = `(
  verification_status IN ('ADMIN_OVERRIDE', 'ADMIN_MANUAL', 'ADMIN_RECORDED')
  OR attendance_source = 'LEAVE_APPROVAL'
  OR (CASE WHEN json_valid(shift_snapshot) THEN json_extract(shift_snapshot, '$.dailyStatusOverride') END) = 1
)`;
const manualAttendanceOverride = `(verification_status IN ('ADMIN_OVERRIDE', 'ADMIN_RECORDED')
  OR (CASE WHEN json_valid(shift_snapshot) THEN json_extract(shift_snapshot, '$.dailyStatusOverride') END) = 1
  OR (verification_status = 'ADMIN_MANUAL' AND attendance_source = 'ADMIN'))`;
const activeAttendanceDate = `(ear.attendance_date = ?1
  OR (ear.attendance_date = date(?1, '-1 day') AND ${overnightShift}))`;
const automatedAttendancePunch = "COALESCE(ear.check_in_mode, CASE WHEN ear.status = 'ON_WORKING' THEN 'AUTOMATED' END, 'MANUAL') = 'AUTOMATED'";
const beforeAutomatedCheckoutDeadline = `(NOT (${automatedAttendancePunch}) OR ${attendanceCheckoutDeadline} > unixepoch(?))`;
const attendancePayrollUnfinalized = `NOT EXISTS (
  SELECT 1 FROM payroll_entries pe
  WHERE pe.employee_id = ear.employee_id
    AND pe.year = CAST(substr(ear.attendance_date, 1, 4) AS INTEGER)
    AND pe.month = CAST(substr(ear.attendance_date, 6, 2) AS INTEGER)
    AND pe.status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')
)`;
const attendancePayrollUnlocked = `${attendancePayrollUnfinalized} AND (NOT (${automatedAttendancePunch}) OR NOT EXISTS (
  SELECT 1 FROM employee_salary_settlement_periods sp
  WHERE sp.employee_id = ear.employee_id
    AND sp.salary_year = CAST(substr(ear.attendance_date, 1, 4) AS INTEGER)
    AND sp.salary_month = CAST(substr(ear.attendance_date, 6, 2) AS INTEGER)
    AND sp.owner <> 'BUSINESS'
))`;
const blockedGeofenceCheckout = `EXISTS (
  SELECT 1 FROM employee_attendance_gps_attempts ga
  WHERE ga.employee_id = ear.employee_id AND ga.attendance_date = ear.attendance_date
    AND ga.geofence_evidence IS NOT NULL
    AND json_extract(ga.geofence_evidence, '$.stage') = 'checkOut'
    AND julianday(json_extract(ga.geofence_evidence, '$.at')) >= julianday(ear.check_in_time)
)`;
const missedCheckoutStatus = (automated: string) => `CASE
  WHEN NOT COALESCE(${manualAttendanceOverride}, 0) AND approved_leave IS NOT NULL THEN
    CASE WHEN json_extract(approved_leave, '$.isPaid') THEN 'PAID_LEAVE' ELSE 'UNPAID_LEAVE' END
  WHEN ${protectedAttendanceDecision} THEN ear.status
  WHEN json_extract(${shiftSnapshot}, '$.calendarDay.kind') IN ('HOLIDAY', 'WEEKLY_OFF')
    THEN json_extract(${shiftSnapshot}, '$.calendarDay.kind')
  WHEN ${automated}
    THEN CASE WHEN ${blockedGeofenceCheckout} THEN 'UNMARKED' ELSE 'MISSING_CHECKOUT' END
  ELSE ear.status
END`;
const visibleSelfAttendanceStatus = `CASE WHEN ${openAttendancePunch} AND ${automatedAttendancePunch}
  AND ${attendanceCheckoutDeadline} <= unixepoch(?1) THEN ${missedCheckoutStatus(automatedAttendancePunch)} ELSE ear.status END`;
const overtimeExcludedAttendance = "status IN ('HOLIDAY', 'WEEKLY_OFF', 'PAID_LEAVE', 'UNPAID_LEAVE', 'ON_LEAVE', 'ON_LEAVE_HALF_DAY')";

function canReviewEmployeeAttendance(user: AuthUser) {
  return isAdministrativeRole(user.role) || hasPermission(user.role, "attendance.manage") ||
    user.permissions.includes("attendance.manage") || user.modules?.includes("attendance_workspace");
}

interface OvertimeColumns {
  overtimeActualMinutes: number | null;
  overtimeEligibleMinutes: number | null;
  overtimeApprovedMinutes: number | null;
  overtimeReviewStatus: EmployeeOvertimeStatus | null;
}

const overtimeColumns = `
  overtime_actual_minutes AS overtimeActualMinutes,
  overtime_eligible_minutes AS overtimeEligibleMinutes,
  overtime_approved_minutes AS overtimeApprovedMinutes,
  overtime_review_status AS overtimeReviewStatus
`;

function formatEmployeeOvertime(row: OvertimeColumns & { shiftSnapshot?: string | null }): EmployeeOvertimeResult | undefined {
  if (row.overtimeActualMinutes == null) return undefined;
  return {
    actualMinutes: row.overtimeActualMinutes,
    eligibleMinutes: row.overtimeEligibleMinutes ?? 0,
    approvedMinutes: row.overtimeApprovedMinutes ?? 0,
    status: row.overtimeReviewStatus,
    ...(readOvertimePolicyResult(row.shiftSnapshot)?.result?.statutoryReview ? { statutoryReview: true } : {}),
  };
}

function formatStoredEmployeeOvertime(row: {
  shift_snapshot?: string | null;
  overtime_actual_minutes: number | null;
  overtime_eligible_minutes: number | null;
  overtime_approved_minutes: number | null;
  overtime_review_status: EmployeeOvertimeStatus | null;
}) {
  return formatEmployeeOvertime({
    shiftSnapshot: row.shift_snapshot,
    overtimeActualMinutes: row.overtime_actual_minutes,
    overtimeEligibleMinutes: row.overtime_eligible_minutes,
    overtimeApprovedMinutes: row.overtime_approved_minutes,
    overtimeReviewStatus: row.overtime_review_status,
  });
}

function readOvertimeRules(json: string | null | undefined): EmployeeOvertimeRules | undefined {
  if (!json) return undefined;
  try {
    const result = employeeOvertimeRulesSchema.safeParse(JSON.parse(json));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export function findActiveAttendance(db: D1Database, employeeId: string, today: string, attendanceId?: string, now = new Date()) {
  return db.prepare(
    `SELECT ear.*, ${attendanceCheckoutDeadline} AS checkout_deadline FROM employee_attendance_records ear
     LEFT JOIN shifts s ON s.id = ear.shift_id
     WHERE ${activeAttendanceDate} AND ear.employee_id = ?2
       AND (?3 IS NULL OR ear.id = ?3) AND ${openAttendancePunch} AND ${beforeAutomatedCheckoutDeadline}
     ORDER BY ear.attendance_date DESC LIMIT 1`,
  ).bind(today, employeeId, attendanceId ?? null, now.toISOString()).first<any>();
}

function getSessionAttendanceMode(plan: PlanValidationResult, record: {
  check_in_mode?: EmployeeAttendanceMode | null;
  status: string;
}, currentMode: EmployeeAttendanceMode): EmployeeAttendanceMode {
  // Pre-migration open rows carry the original mode in their transient status.
  const mode = record.check_in_mode ??
    (record.status === "ON_WORKING" ? "AUTOMATED" : record.status === "UNMARKED" ? "MANUAL" : currentMode);
  return plan.valid && mode === "AUTOMATED" ? "AUTOMATED" : resolveEmployeeAttendanceMode(plan, mode);
}

async function ensureEmployeeAttendanceTables(db: D1Database) {
  if (ensuredDatabases.has(db)) return;
  try {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS office_attendance_settings (
        id text PRIMARY KEY DEFAULT 'default' NOT NULL,
        office_name text DEFAULT '' NOT NULL,
        office_address text DEFAULT '' NOT NULL,
        latitude real,
        longitude real,
        radius_meters integer DEFAULT 50 NOT NULL,
        max_accuracy_meters integer DEFAULT 50 NOT NULL,
        allow_self_attendance integer DEFAULT 1 NOT NULL,
        updated_by text,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (updated_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS workplace_locations (
        id text PRIMARY KEY NOT NULL,
        name text NOT NULL,
        address text DEFAULT '' NOT NULL,
        latitude real NOT NULL,
        longitude real NOT NULL,
        radius_meters integer DEFAULT 200 NOT NULL,
        is_active integer DEFAULT 1 NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS attendance_settings (
        id text PRIMARY KEY NOT NULL,
        verification_mode text DEFAULT 'GPS' NOT NULL,
        allowed_ips text DEFAULT '[]' NOT NULL,
        default_radius_meters integer DEFAULT 200 NOT NULL,
        max_accuracy_meters integer DEFAULT 100 NOT NULL,
        tracking_interval_seconds integer DEFAULT 300 NOT NULL,
        tracking_enabled integer DEFAULT 1 NOT NULL,
        updated_by text,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (updated_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS shifts (
        id text PRIMARY KEY NOT NULL,
        name text NOT NULL,
        code text NOT NULL,
        start_time text NOT NULL,
        end_time text NOT NULL,
        working_days text DEFAULT '["MON","TUE","WED","THU","FRI","SAT"]' NOT NULL,
        break_duration_minutes integer DEFAULT 60 NOT NULL,
        min_hours_full_day real DEFAULT 8.0 NOT NULL,
        min_hours_half_day real DEFAULT 4.0 NOT NULL,
        grace_late_minutes integer DEFAULT 15 NOT NULL,
        early_checkout_minutes integer DEFAULT 15 NOT NULL,
        is_overnight integer DEFAULT 0 NOT NULL,
        overtime_enabled integer DEFAULT 0 NOT NULL,
        min_overtime_minutes integer DEFAULT 30 NOT NULL,
        department_id text,
        is_active integer DEFAULT 1 NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE no action ON DELETE no action
      )`),
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS shifts_code_unique ON shifts (code)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS leave_types (
        id text PRIMARY KEY NOT NULL,
        name text NOT NULL,
        code text NOT NULL,
        description text DEFAULT '' NOT NULL,
        annual_allowance real DEFAULT 12 NOT NULL,
        is_paid integer DEFAULT 1 NOT NULL,
        allows_half_day integer DEFAULT 1 NOT NULL,
        allow_carry_forward integer DEFAULT 0 NOT NULL,
        max_carry_forward_days real DEFAULT 0 NOT NULL,
        is_active integer DEFAULT 1 NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS leave_types_code_unique ON leave_types (code)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS holiday_calendar (
        id text PRIMARY KEY NOT NULL,
        name text NOT NULL,
        holiday_date text NOT NULL,
        year integer NOT NULL,
        is_optional integer DEFAULT 0 NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS holiday_calendar_date_unique ON holiday_calendar (holiday_date)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS leave_requests (
        id text PRIMARY KEY NOT NULL,
        employee_id text NOT NULL,
        leave_type_id text NOT NULL,
        start_date text NOT NULL,
        end_date text NOT NULL,
        is_half_day integer DEFAULT 0 NOT NULL,
        half_day_session text,
        total_days real DEFAULT 1.0 NOT NULL,
        reason text DEFAULT '' NOT NULL,
        status text DEFAULT 'PENDING' NOT NULL,
        reviewed_by text,
        review_remarks text DEFAULT '' NOT NULL,
        reviewed_at text,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY (leave_type_id) REFERENCES leave_types(id) ON UPDATE no action ON DELETE no action,
        FOREIGN KEY (reviewed_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS employee_leave_balances (
        id text PRIMARY KEY NOT NULL,
        employee_id text NOT NULL,
        leave_type_id text NOT NULL,
        year integer NOT NULL,
        allocated_days real DEFAULT 0 NOT NULL,
        used_days real DEFAULT 0 NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY (leave_type_id) REFERENCES leave_types(id) ON UPDATE no action ON DELETE cascade
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS employee_attendance_records (
        id text PRIMARY KEY NOT NULL,
        employee_id text NOT NULL,
        attendance_date text NOT NULL,
        status text NOT NULL,
        overtime_minutes integer DEFAULT 0 NOT NULL,
        remarks text DEFAULT '' NOT NULL,
        marked_by text NOT NULL,
        attendance_source text DEFAULT 'ADMIN' NOT NULL,
        gps_latitude real,
        gps_longitude real,
        gps_accuracy_meters real,
        authorized_location_type text,
        authorized_project_id text,
        authorized_location_name text,
        authorized_latitude_snapshot real,
        authorized_longitude_snapshot real,
        distance_meters real,
        gps_verified_at text,
        verification_status text DEFAULT 'ADMIN_MANUAL' NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY (marked_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
      )`),
      db.prepare(
        `CREATE UNIQUE INDEX IF NOT EXISTS employee_attendance_emp_date_unique ON employee_attendance_records (employee_id, attendance_date)`,
      ),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS employee_attendance_date_idx ON employee_attendance_records (attendance_date)`,
      ),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS employee_attendance_emp_idx ON employee_attendance_records (employee_id)`,
      ),
      db.prepare(`CREATE TABLE IF NOT EXISTS employee_attendance_history (
        id text PRIMARY KEY NOT NULL,
        attendance_id text NOT NULL,
        employee_id text NOT NULL,
        attendance_date text NOT NULL,
        previous_status text,
        new_status text NOT NULL,
        previous_overtime_minutes integer DEFAULT 0,
        new_overtime_minutes integer DEFAULT 0 NOT NULL,
        previous_remarks text DEFAULT '',
        new_remarks text DEFAULT '' NOT NULL,
        change_reason text DEFAULT '' NOT NULL,
        changed_by text NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (attendance_id) REFERENCES employee_attendance_records(id) ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY (changed_by) REFERENCES users(id) ON UPDATE no action ON DELETE no action
      )`),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS employee_attendance_history_att_idx ON employee_attendance_history (attendance_id)`,
      ),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS employee_attendance_history_emp_date_idx ON employee_attendance_history (employee_id, attendance_date)`,
      ),
      db.prepare(`CREATE TABLE IF NOT EXISTS employee_attendance_gps_attempts (
        id text PRIMARY KEY NOT NULL,
        employee_id text NOT NULL,
        user_id text NOT NULL,
        attendance_date text NOT NULL,
        submitted_latitude real,
        submitted_longitude real,
        submitted_accuracy real,
        authorized_location_type text,
        authorized_project_id text,
        authorized_location_name text,
        distance_meters real,
        allowed_radius_meters integer DEFAULT 50 NOT NULL,
        outcome text NOT NULL,
        rejection_reason text DEFAULT '' NOT NULL,
        attempted_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE no action ON DELETE cascade
      )`),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS emp_att_gps_attempts_emp_time_idx ON employee_attendance_gps_attempts (employee_id, attempted_at)`,
      ),
    ]);

    const [projColsRes, earColsRes, empColsRes] = await Promise.all([
      db.prepare("PRAGMA table_info(projects)").all<{ name: string }>(),
      db.prepare("PRAGMA table_info(employee_attendance_records)").all<{ name: string }>(),
      db.prepare("PRAGMA table_info(employees)").all<{ name: string }>(),
    ]);
    const projCols = new Set((projColsRes.results ?? []).map((c) => c.name));
    if (!projCols.has("site_latitude")) {
      await db.prepare("ALTER TABLE projects ADD COLUMN site_latitude real").run();
    }
    if (!projCols.has("site_longitude")) {
      await db.prepare("ALTER TABLE projects ADD COLUMN site_longitude real").run();
    }

    const empCols = new Set((empColsRes.results ?? []).map((c) => c.name));
    if (!empCols.has("assigned_shift_id")) {
      try {
        await db.prepare("ALTER TABLE employees ADD COLUMN assigned_shift_id text").run();
      } catch {}
    }

    const earCols = new Set((earColsRes.results ?? []).map((c) => c.name));
    const requiredEarAlterations: [string, string][] = [
      ["attendance_source", "ALTER TABLE employee_attendance_records ADD COLUMN attendance_source text DEFAULT 'ADMIN' NOT NULL"],
      ["gps_latitude", "ALTER TABLE employee_attendance_records ADD COLUMN gps_latitude real"],
      ["gps_longitude", "ALTER TABLE employee_attendance_records ADD COLUMN gps_longitude real"],
      ["gps_accuracy_meters", "ALTER TABLE employee_attendance_records ADD COLUMN gps_accuracy_meters real"],
      ["authorized_location_type", "ALTER TABLE employee_attendance_records ADD COLUMN authorized_location_type text"],
      ["authorized_project_id", "ALTER TABLE employee_attendance_records ADD COLUMN authorized_project_id text"],
      ["authorized_location_name", "ALTER TABLE employee_attendance_records ADD COLUMN authorized_location_name text"],
      ["authorized_latitude_snapshot", "ALTER TABLE employee_attendance_records ADD COLUMN authorized_latitude_snapshot real"],
      ["authorized_longitude_snapshot", "ALTER TABLE employee_attendance_records ADD COLUMN authorized_longitude_snapshot real"],
      ["distance_meters", "ALTER TABLE employee_attendance_records ADD COLUMN distance_meters real"],
      ["gps_verified_at", "ALTER TABLE employee_attendance_records ADD COLUMN gps_verified_at text"],
      ["verification_status", "ALTER TABLE employee_attendance_records ADD COLUMN verification_status text DEFAULT 'ADMIN_MANUAL' NOT NULL"],
      ["overtime_multiplier", "ALTER TABLE employee_attendance_records ADD COLUMN overtime_multiplier text DEFAULT 'NONE' NOT NULL"],
      ["check_in_time", "ALTER TABLE employee_attendance_records ADD COLUMN check_in_time text"],
      ["check_out_time", "ALTER TABLE employee_attendance_records ADD COLUMN check_out_time text"],
      ["check_in_ip", "ALTER TABLE employee_attendance_records ADD COLUMN check_in_ip text"],
      ["check_out_ip", "ALTER TABLE employee_attendance_records ADD COLUMN check_out_ip text"],
      ["check_in_latitude", "ALTER TABLE employee_attendance_records ADD COLUMN check_in_latitude real"],
      ["check_in_longitude", "ALTER TABLE employee_attendance_records ADD COLUMN check_in_longitude real"],
      ["check_out_latitude", "ALTER TABLE employee_attendance_records ADD COLUMN check_out_latitude real"],
      ["check_out_longitude", "ALTER TABLE employee_attendance_records ADD COLUMN check_out_longitude real"],
      ["total_working_minutes", "ALTER TABLE employee_attendance_records ADD COLUMN total_working_minutes integer DEFAULT 0 NOT NULL"],
      ["is_late_check_in", "ALTER TABLE employee_attendance_records ADD COLUMN is_late_check_in integer DEFAULT 0 NOT NULL"],
      ["late_minutes", "ALTER TABLE employee_attendance_records ADD COLUMN late_minutes integer DEFAULT 0 NOT NULL"],
      ["is_early_checkout", "ALTER TABLE employee_attendance_records ADD COLUMN is_early_checkout integer DEFAULT 0 NOT NULL"],
      ["early_minutes", "ALTER TABLE employee_attendance_records ADD COLUMN early_minutes integer DEFAULT 0 NOT NULL"],
      ["shift_id", "ALTER TABLE employee_attendance_records ADD COLUMN shift_id text"],
      ["shift_snapshot", "ALTER TABLE employee_attendance_records ADD COLUMN shift_snapshot text"],
      ["check_in_photo_r2_key", "ALTER TABLE employee_attendance_records ADD COLUMN check_in_photo_r2_key text"],
      ["check_out_photo_r2_key", "ALTER TABLE employee_attendance_records ADD COLUMN check_out_photo_r2_key text"],
      ["check_in_address", "ALTER TABLE employee_attendance_records ADD COLUMN check_in_address text"],
      ["check_out_address", "ALTER TABLE employee_attendance_records ADD COLUMN check_out_address text"],
    ];
    for (const [colName, ddl] of requiredEarAlterations) {
      if (!earCols.has(colName)) {
        try {
          await db.prepare(ddl).run();
        } catch {
          // Ignore if column already exists
        }
      }
    }

    try {
      const eahColsRes = await db.prepare("PRAGMA table_info(employee_attendance_history)").all<{ name: string }>();
      const eahCols = new Set((eahColsRes.results ?? []).map((c) => c.name));
      if (!eahCols.has("previous_overtime_multiplier")) {
        await db.prepare("ALTER TABLE employee_attendance_history ADD COLUMN previous_overtime_multiplier text").run();
      }
      if (!eahCols.has("new_overtime_multiplier")) {
        await db.prepare("ALTER TABLE employee_attendance_history ADD COLUMN new_overtime_multiplier text DEFAULT 'NONE' NOT NULL").run();
      }
    } catch {
      // Non-blocking
    }

    await ensurePayrollOvertimeDays(db);

    ensuredDatabases.add(db);
  } catch {
    // Proceed normally if D1 batch encounters read-only or schema state
  }
}

export async function allowHistoricalBusinessAttendance(context: Context<AppBindings>) {
  if (!await hasUnifiedSalarySettlement(context.env.DB)) return false;
  const { method, path } = context.req;
  const user = context.get("user");
  const db = context.env.DB;
  if (user.employeeId && method === "POST" && [
    "/api/employee-attendance/check-out", "/api/employee-attendance/attendance-photo",
    "/api/employee-attendance/overtime-sessions/stop", "/api/employee-attendance/capture-verification/check-out",
    "/api/employee-attendance/capture-verification/overtime-stop",
  ].includes(path)) {
    const now = new Date();
    if (path.endsWith("/overtime-sessions/stop") || path.endsWith("/overtime-stop")) {
      return Boolean(await activeOvertimeSession(db,user.employeeId,now.toISOString()));
    }
    const record = await findActiveAttendance(db,user.employeeId,getKolkataTodayIso(now),undefined,now);
    if (record?.check_in_mode !== "AUTOMATED") return false;
    return !path.endsWith("/attendance-photo") || (await context.req.raw.clone().formData().catch(() => null))?.get("capture") === "check-out";
  }
  if (method === "GET" && path === "/api/employee-attendance/me" && user.employeeId) {
    return Boolean(await db.prepare("SELECT 1 FROM employee_salary_date_ownership WHERE employee_id=? AND source='BUSINESS'")
      .bind(user.employeeId).first());
  }
  const calendar = path.match(/^\/api\/employee-attendance\/periods\/([^/]+)\/(\d{4}-\d{2})$/);
  if (method === "GET" && calendar) {
    return Boolean(await db.prepare("SELECT 1 FROM employee_salary_date_ownership WHERE employee_id=? AND substr(attendance_date,1,7)=? AND source='BUSINESS'")
      .bind(calendar[1],calendar[2]).first());
  }
  if (method === "GET" && path === "/api/employee-attendance/my-status" && user.employeeId) {
    const now = new Date();
    return (await findActiveAttendance(db,user.employeeId,getKolkataTodayIso(now),undefined,now))?.check_in_mode === "AUTOMATED" ||
      Boolean(await activeOvertimeSession(db,user.employeeId,now.toISOString()));
  }
  const daily = path.match(/^\/api\/employee-attendance\/daily\/([^/]+)\/(\d{4}-\d{2}-\d{2})\/(log|overtime-sessions)$/);
  if (daily && ((method === "GET" && daily[3] === "log") || (method === "PATCH" && daily[3] === "overtime-sessions"))) {
    return Boolean(await db.prepare("SELECT 1 FROM employee_salary_date_ownership WHERE employee_id=? AND attendance_date=? AND source='BUSINESS'")
      .bind(daily[1],daily[2]).first());
  }
  return false;
}

employeeAttendanceRoutes.use("*", async (context, next) => {
  await ensureEmployeeAttendanceTables(context.env.DB);
  await next();
});

employeeAttendanceRoutes.route("/leave/holiday-groups", employeeHolidayGroupRoutes);
employeeAttendanceRoutes.route("/leave/policy-groups", employeeLeavePolicyGroupRoutes);
employeeAttendanceRoutes.route("/late-policies", employeeLatePolicyRoutes);
employeeAttendanceRoutes.route("/early-departure-policies", employeeEarlyDeparturePolicyRoutes);
employeeAttendanceRoutes.route("/overtime-policies", employeeOvertimePolicyRoutes);
employeeAttendanceRoutes.route("/working-hours-policies", employeeWorkingHoursPolicyRoutes);

async function writeActivityLog(
  db: D1Database,
  input: {
    actorId: string;
    action: string;
    entityType: string;
    entityId: string;
    summary: string;
    metadata?: Record<string, unknown>;
  },
) {
  try {
    await db
      .prepare(
        "INSERT INTO activity_logs (id, actor_id, action, entity_type, entity_id, summary, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        input.actorId,
        input.action,
        input.entityType,
        input.entityId,
        input.summary,
        JSON.stringify(input.metadata ?? {}),
      )
      .run();
  } catch {
    // Non-blocking audit log
  }
}

async function recordPayrollAuditLog(
  db: D1Database,
  entityType: string,
  entityId: string,
  action: string,
  actorId: string,
  details: Record<string, unknown>,
) {
  await db
    .prepare(
      "INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(crypto.randomUUID(), entityType, entityId, action, actorId, JSON.stringify(details))
    .run();
}

/**
 * Validates that a YYYY-MM-DD string represents a real calendar date.
 */
function parseAndValidateDate(dateStr: string): { year: number; month: number; day: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new ApiError(400, "INVALID_DATE", "Attendance date must be in YYYY-MM-DD format");
  }
  const [yStr, mStr, dStr] = dateStr.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);

  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new ApiError(400, "INVALID_DATE", "Invalid attendance date values");
  }

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    throw new ApiError(400, "INVALID_DATE", `Date "${dateStr}" is not a valid calendar date`);
  }

  return {
    year,
    month,
    day,
  };
}

/**
 * Enforces role and assignment-based access for Employee Attendance.
 * - SUPER_ADMIN & ADMIN: Full access (returns null for unrestricted employee scope).
 * - Authorized Supervisors/Managers (PROJECT_MANAGER, CIVIL_ENGINEER, SITE_ENGINEER, SITE_SUPERVISOR):
 *   Must have attendance permissions and module access, and can only access employees
 *   explicitly assigned to their active projects.
 * - Regular EMPLOYEE, ACCOUNTS, CLIENT: 403 Forbidden.
 */
export async function resolveAuthorizedEmployeeScope(
  context: Context<AppBindings>,
  requireWrite = false,
): Promise<Set<string> | null> {
  const user = context.get("user");
  if (user && !hasWorkspaceModule(user, "attendance_workspace")) {
    throw new ApiError(403, "MODULE_ACCESS_DENIED", "Employee Attendance access is required.");
  }
  if (!user) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  }

  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients do not have access to employee attendance");
  }

  if (isAdministrativeRole(user.role)) {
    return null; // Full access to all regular employees
  }

  // Must hold attendance management/recording permission
  const canManage = hasPermission(user.role, "attendance.manage") || user.permissions.includes("attendance.manage") ||
    user.modules?.includes("attendance_workspace");
  const canRecord = hasPermission(user.role, "attendance.record") || user.permissions.includes("attendance.record");
  if (!canManage && !canRecord) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to access Employee Attendance");
  }

  if (requireWrite && !canManage && !canRecord) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to record Employee Attendance");
  }

  // Check module access if modules array is populated on session user
  if (Array.isArray(user.modules)) {
    const hasRelevantModule =
      user.modules.includes("attendance_workspace") || user.modules.includes("labour_attendance") ||
      user.modules.includes("user_management") ||
      user.modules.includes("payroll_management");
    if (!hasRelevantModule) {
      throw new ApiError(403, "FORBIDDEN", "Access to the Attendance module is not enabled for your account");
    }
  }

  // Resolve supervisor's own employee record and active project assignments
  const selfEmp = await context.env.DB.prepare(
    "SELECT id, department_id FROM employees WHERE user_id = ? AND employment_status = 'ACTIVE'",
  )
    .bind(user.id)
    .first<{ id: string; department_id: string | null }>();

  const projectRows = await context.env.DB.prepare(
    `SELECT DISTINCT pea.project_id as id
     FROM project_employee_assignments pea
     WHERE pea.employee_id = ? AND pea.removed_at IS NULL`,
  )
    .bind(selfEmp?.id ?? "__none__")
    .all<{ id: string }>();

  const projectIds = (projectRows.results ?? []).map((r) => r.id);
  if (projectIds.length === 0) {
    // Supervisor has no assigned projects -> cannot manage any employees
    return new Set<string>();
  }

  const placeholders = projectIds.map(() => "?").join(", ");
  const assignedEmployees = await context.env.DB.prepare(
    `SELECT DISTINCT pea.employee_id
     FROM project_employee_assignments pea
     WHERE pea.project_id IN (${placeholders})
       AND pea.removed_at IS NULL`,
  )
    .bind(...projectIds)
    .all<{ employee_id: string }>();

  const allowedIds = new Set<string>();
  for (const row of assignedEmployees.results ?? []) {
    if (row.employee_id) allowedIds.add(row.employee_id);
  }
  return allowedIds;
}

/**
 * Checks whether an employee's payroll for a given (year, month) is finalized/locked.
 */
async function isEmployeePayrollLocked(
  db: D1Database,
  employeeId: string,
  year: number,
  month: number,
): Promise<{ locked: boolean; status: string | null }> {
  const entry = await db
    .prepare(
      "SELECT status FROM payroll_entries WHERE employee_id = ? AND year = ? AND month = ?",
    )
    .bind(employeeId, year, month)
    .first<{ status: string }>();

  if (entry && ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(entry.status)) {
    return { locked: true, status: entry.status };
  }
  return { locked: false, status: entry?.status ?? null };
}

type MonthlyAttendancePunch = Parameters<typeof collectPayrollOvertime>[0][number] & {
  attendance_date: string;
  verification_status?: string | null;
  checkout_expired_at?: string | null;
  overtime_minutes?: number;
};

function recordedMonthCalendar(records: MonthlyAttendancePunch[], saved: MonthlyPayrollAttendanceRow | null, fallback: boolean) {
  const savedMode = readAttendanceJson<{ mode?: EmployeeAttendanceMode }>(saved?.attendance_breakdown_json)?.mode;
  if (records.some((row) => row.check_in_mode === "AUTOMATED")) return true;
  if (records.some((row) => row.check_in_mode === "MANUAL" || readShiftSnapshot(row.shift_snapshot)?.manualSchedule)) return false;
  // A saved aggregate or calendar reflects the period's own workflow.
  return savedMode ? savedMode === "AUTOMATED" : saved && !records.length ? false : fallback;
}

function hasDatedManualAttendance(records: MonthlyAttendancePunch[]) {
  return records.some((row) => Boolean(readShiftSnapshot(row.shift_snapshot)?.manualSchedule));
}

function overlapsManualAggregate(records: MonthlyAttendancePunch[], saved: MonthlyPayrollAttendanceRow | null) {
  return Boolean(saved && !saved.attendance_breakdown_json &&
    records.some((row) => row.check_in_mode === "AUTOMATED" || readShiftSnapshot(row.shift_snapshot)?.manualSchedule));
}

// Resolve the monthly attendance input without changing attendance or payroll records.
export async function readEmployeeMonthlyPayrollAttendance(
  db: D1Database,
  employeeId: string,
  year: number,
  month: number,
  planInfo?: PlanValidationResult,
  automatedPayroll = false,
) {
  const totalMonthDays = getDaysInMonth(year, month);
  const monthPrefix = `${year}-${String(month).padStart(2, "0")}`;
  const startDate = `${monthPrefix}-01`;
  const endDate = `${monthPrefix}-${String(totalMonthDays).padStart(2, "0")}`;

  const dailyRows = await db
    .prepare(
      `SELECT *
       FROM employee_attendance_records
       WHERE employee_id = ?
         AND attendance_date >= ?
         AND attendance_date <= ?`,
    )
    .bind(employeeId, startDate, endDate)
    .all<MonthlyAttendancePunch>();

  const plan = planInfo ?? await validateActivePlan({ DB: db });
  const records = dailyRows.results ?? [];
  const canUsePolicies = plan.valid && plan.features.includes("employee_attendance_automation");
  const [existingAtt, joiningDate, shift, calendar, fallback] = await Promise.all([
    db.prepare("SELECT * FROM payroll_attendance WHERE employee_id = ? AND year = ? AND month = ?")
      .bind(employeeId, year, month).first<MonthlyPayrollAttendanceRow>(),
    automatedPayroll || plan.features.includes("employee_attendance")
      ? db.prepare("SELECT joining_date FROM employees WHERE id = ?").bind(employeeId).first<string>("joining_date") : null,
    canUsePolicies ? getEmployeeShift(db, employeeId) : undefined,
    plan.features.includes("employee_attendance")
      ? readEmployeeHolidayCalendar(db, startDate, endDate, employeeId) : undefined,
    usesAutomatedMonthCalendar(db, plan),
  ]);
  const automatedCalendar = canUsePolicies && recordedMonthCalendar(records, existingAtt, fallback);
  const datedCalendar = canUsePolicies && hasDatedManualAttendance(records);
  const holidays = calendar?.forEmployee(employeeId, automatedCalendar);
  return calculateMonthlyAttendance({
    employeeId, year, month, startDate, endDate, totalMonthDays, automatedCalendar, datedCalendar, automatedPayroll,
    joiningDate: automatedCalendar || datedCalendar || automatedPayroll || holidays?.size ? joiningDate : undefined,
    dailyRecords: records, existingAtt, workingDaysForDate: shift && (automatedCalendar || datedCalendar) ? (date) => shiftWorkingDaysOnDate(shift, date) : undefined, holidays,
  });
}

function calculateMonthlyAttendance({
  employeeId, year, month, startDate, endDate, totalMonthDays, automatedCalendar, datedCalendar = false, automatedPayroll, joiningDate,
  dailyRecords, existingAtt, workingDaysForDate, holidays,
}: {
  employeeId: string; year: number; month: number; startDate: string; endDate: string; totalMonthDays: number;
  automatedCalendar: boolean; datedCalendar?: boolean; automatedPayroll?: boolean; joiningDate?: string | null; dailyRecords: MonthlyAttendancePunch[];
  existingAtt: MonthlyPayrollAttendanceRow | null; workingDaysForDate?: (date: string) => string[] | undefined; holidays?: Map<string, string>;
}) {
  const employmentStart = joiningDate && joiningDate > startDate ? joiningDate : startDate;
  const dates = leaveDateRange(employmentStart, endDate);
  const records = dailyRecords.filter((row) => row.attendance_date >= employmentStart);

  let presentDays = 0;
  let halfDays = 0;
  let absentDays = 0;
  let paidLeaveDays = 0;
  let unpaidLeaveOnlyDays = 0;
  let combinedHalfDays = 0;
  let insufficientHoursDays = 0;
  let overtimeMinutes = 0;
  let overtimeDays = 0;

  for (const r of records) {
    overtimeMinutes += Number(r.overtime_minutes ?? 0);
    const otMult = r.overtime_multiplier;
    if (otMult && otMult !== "NONE") {
      overtimeDays += overtimeMultiplierToValue(otMult);
    }
    const recordSnapshot = datedCalendar ? readShiftSnapshot(r.shift_snapshot) : undefined;
    const creditedNonworking = recordSnapshot?.manualSchedule && !r.approved_leave &&
      (recordSnapshot.calendarDay?.kind === "HOLIDAY" || recordSnapshot.calendarDay?.kind === "WEEKLY_OFF");
    if (creditedNonworking) continue;
    const split = splitApprovedHalfDay(r.approved_leave, r.status, recordSnapshot?.manualSchedule ? undefined : r.verification_status);
    if (split) {
      halfDays += split.worked;
      combinedHalfDays += split.worked;
      paidLeaveDays += split.paid;
      unpaidLeaveOnlyDays += split.unpaid;
      continue;
    }
    switch (r.status) {
      case "FULL_DAY":
        presentDays += 1;
        break;
      case "HALF_DAY":
      case "HALF_DAY_FIRST_HALF":
      case "HALF_DAY_SECOND_HALF":
        halfDays += 1;
        break;
      case "ABSENT":
        absentDays += 1;
        break;
      case "INSUFFICIENT_HOURS":
        if (automatedCalendar) insufficientHoursDays += 1;
        else absentDays += 1;
        break;
      case "MISSING_CHECKOUT":
        if (!automatedCalendar && !automatedPayroll) absentDays += 1;
        break;
      case "PAID_LEAVE":
      case "ON_LEAVE":
        paidLeaveDays += 1;
        break;
      case "UNPAID_LEAVE":
        unpaidLeaveOnlyDays += 1;
        break;
    }
  }

  const today = getKolkataTodayIso();
  const savedCalendar = readAttendanceJson<{ calendarSnapshot?: Record<string, EmployeeCalendarDay["kind"]> }>(
    existingAtt?.attendance_breakdown_json)?.calendarSnapshot ?? {};
  const calendarSnapshot: Record<string, EmployeeCalendarDay["kind"]> = {};
  if ((automatedCalendar || datedCalendar) && (records.length || Object.keys(savedCalendar).length)) {
    for (const date of dates) {
      if (date < today) calendarSnapshot[date] = (datedCalendar ? savedCalendar[date] : undefined) ??
        (holidays?.has(date) ? "HOLIDAY" : savedCalendar[date] ??
          classifyEmployeeDay(date, { workingDays: workingDaysForDate?.(date) }).kind);
    }
  }
  const calendar = countEmployeeNonworkingDays(dates, records.map((row) => ({
    date: row.attendance_date,
    status: datedCalendar && !row.approved_leave && readShiftSnapshot(row.shift_snapshot)?.manualSchedule
      ? readShiftSnapshot(row.shift_snapshot)?.calendarDay?.kind === "WORKDAY" ? row.status
        : readShiftSnapshot(row.shift_snapshot)?.calendarDay?.kind ?? row.status
      : row.status,
    snapshot: row.shift_snapshot,
  })), workingDaysForDate, holidays, calendarSnapshot);
  const holidayDays = automatedCalendar || datedCalendar || records.length ? calendar.holidayDays : Math.max(Number(existingAtt?.holiday_days ?? 0), calendar.holidayDays);
  const weeklyOffDays = calendar.weeklyOffDays;
  const otherPaidDays = Number(existingAtt?.other_paid_days ?? 0);

  const scheduledWorkingDays = Math.max(0, dates.length - holidayDays - weeklyOffDays);
  const markedWorkingDays =
    presentDays + halfDays + absentDays + insufficientHoursDays + paidLeaveDays + unpaidLeaveOnlyDays - combinedHalfDays * 0.5;
  const unresolvedPunches = records.filter((row) => row.status === "MISSING_CHECKOUT" ||
    (row.check_in_time && !row.check_out_time && !row.checkout_expired_at)).length;
  const unresolvedDays = Math.max(automatedCalendar || datedCalendar || automatedPayroll ? unresolvedPunches : 0, scheduledWorkingDays - markedWorkingDays);
  const completionStatus = dates.length > 0 && unresolvedDays === 0 && (scheduledWorkingDays > 0 || automatedCalendar || datedCalendar)
    ? "COMPLETE" : "INCOMPLETE";
  const totalUnpaidDays = unpaidLeaveOnlyDays + absentDays + insufficientHoursDays;
  const policyReviews = automatedCalendar ? collectPunctualityPolicyReviews(records) : undefined;
  const recordedFines = new Map(records.map((record) => [record.attendance_date, readDailyFines(record.shift_snapshot)]));
  const attendanceFineReviews = records.flatMap((record) => {
    const fines = recordedFines.get(record.attendance_date) ?? {};
    const day = readShiftSnapshot(record.shift_snapshot)?.calendarDay?.kind ?? "WORKDAY";
    if (record.approved_leave || day !== "WORKDAY" || ["PAID_LEAVE", "UNPAID_LEAVE", "ON_LEAVE", "HOLIDAY", "WEEKLY_OFF"].includes(record.status)) return [];
    return Object.values(fines).flatMap((fine) => {
      if (!fine || fine.deduction === "NONE") return [];
      if (record.check_in_mode === "AUTOMATED" && fine.reason !== "OTHER") {
        const reviews = fine.reason === "LATE_ARRIVAL" ? policyReviews?.late : policyReviews?.early;
        if (!reviews?.some((review) => review.date === record.attendance_date && matchesFinePolicy(fine, review.minutes, review.condition))) return [];
      }
      return [{ ...fine, date: record.attendance_date }];
    });
  });
  const approvedAttendanceFines = automatedCalendar ? records.flatMap((record) => {
    if (record.check_in_mode !== "AUTOMATED" || !record.check_out_time || record.approved_leave) return [];
    const current = readApprovedAttendanceFines(record.shift_snapshot);
    return Object.values(current).flatMap((approval) => attendanceFineReviews.some((fine) =>
      fine.date === record.attendance_date && fine.reason === approval.reason && fine.deduction === "FIXED" &&
      approval.amountPaise <= (fine.fixedAmountPaise ?? 0))
      ? [{ ...approval, date: record.attendance_date }] : []);
  }) : [];
  const lateReviews = policyReviews?.late.filter(({ date }) => !Object.hasOwn(recordedFines.get(date) ?? {}, "LATE_ARRIVAL"));
  const earlyReviews = policyReviews?.early.filter(({ date }) => !Object.hasOwn(recordedFines.get(date) ?? {}, "EARLY_DEPARTURE"));
  const breakdown = {
    mode: automatedCalendar ? "AUTOMATED" as const : "MANUAL" as const,
    ...(datedCalendar && { datedCalendar: true }),
    unpaidLeaveDays: unpaidLeaveOnlyDays,
    absentDays,
    insufficientHoursDays,
    unresolvedDays,
    unpaidHalfDayUnits: (halfDays - combinedHalfDays) * 0.5,
    ...(dates.length !== totalMonthDays ? { employmentDays: dates.length } : {}),
    overtime: automatedCalendar || datedCalendar ? collectPayrollOvertime(records) : undefined,
    ...(attendanceFineReviews.length ? { attendanceFineReviews } : {}),
    ...(approvedAttendanceFines.length ? { approvedAttendanceFines } : {}),
    ...(lateReviews?.length ? { latePolicyReviews: lateReviews } : {}),
    ...(earlyReviews?.length ? { earlyDeparturePolicyReviews: earlyReviews } : {}),
  };
  const { payableDays } = getPayrollAttendanceDayTotals({
    presentDays, paidLeaveDays, unpaidLeaveDays: totalUnpaidDays, halfDays,
    holidayDays, weeklyOffDays, otherPaidDays, breakdown,
  }, totalMonthDays);

  const notes = `Synced from Employee Attendance: ${presentDays}P, ${halfDays}HD, ${absentDays}A, ${paidLeaveDays}PL, ${unpaidLeaveOnlyDays}UL (${completionStatus})`;
  const attendance = {
    employee_id: employeeId, year, month, total_month_days: totalMonthDays,
    present_days: presentDays, paid_leave_days: paidLeaveDays, unpaid_leave_days: totalUnpaidDays,
    absent_days: absentDays, half_days: halfDays, holiday_days: holidayDays, weekly_off_days: weeklyOffDays,
    other_paid_days: otherPaidDays, payable_days: payableDays, overtime_minutes: overtimeMinutes,
    overtime_days: overtimeDays, marked_working_days: markedWorkingDays, scheduled_working_days: scheduledWorkingDays,
    completion_status: completionStatus, notes, attendance_breakdown_json: JSON.stringify({
      ...breakdown, ...(automatedCalendar || datedCalendar ? { calendarSnapshot } : {}),
    }),
  } satisfies MonthlyPayrollAttendanceRow;
  const manualHolidayCount = !automatedCalendar && !records.length && holidays
    ? dates.filter((date) => holidays.has(date)).length : 0;
  return {
    attendance, existingAtt: creditGroupHolidaysToManualAggregate(existingAtt, manualHolidayCount),
    unresolvedPunches, hasDailyRecords: records.length > 0, automatedCalendar,
    manualAggregateOverlap: overlapsManualAggregate(records, existingAtt),
    unpaidLeaveOnlyDays,
    employmentDays: dates.length !== totalMonthDays ? dates.length : undefined,
  };
}

const payrollOvertimeReady = new WeakMap<D1Database, Promise<void>>();

function ensurePayrollOvertimeDays(db: D1Database) {
  const existing = payrollOvertimeReady.get(db);
  if (existing) return existing;
  const ready = (async () => {
    const columns = await db.prepare("PRAGMA table_info(payroll_attendance)").all<{name: string}>();
    if (columns.results.some(({ name }) => name === "overtime_days")) return;
    try {
      await db.prepare("ALTER TABLE payroll_attendance ADD COLUMN overtime_days real DEFAULT 0 NOT NULL").run();
    } catch (error) {
      if (!/duplicate column name: overtime_days/i.test(String(error))) throw error;
    }
  })().catch((error) => {
    payrollOvertimeReady.delete(db);
    throw error;
  });
  payrollOvertimeReady.set(db, ready);
  return ready;
}

export async function syncEmployeeMonthlyPayrollAttendance(
  db: D1Database,
  employeeId: string,
  year: number,
  month: number,
  actorId: string,
  scheduledCutoff = false,
  plan?: PlanValidationResult,
  syncRevision?: string,
) {
  // Never overwrite or recalculate finalized payroll
  const lockState = await isEmployeePayrollLocked(db, employeeId, year, month);
  if (lockState.locked) {
    return { synced: false, reason: "PAYROLL_LOCKED", status: lockState.status };
  }

  const storedPeriod = `${year}-${String(month).padStart(2, "0")}`;
  if (syncRevision && await db.prepare(`SELECT 1 FROM employee_salary_settlement_periods
    WHERE employee_id = ? AND salary_year = ? AND salary_month = ? AND owner <> 'BUSINESS'`)
    .bind(employeeId, year, month).first()) return { synced: false, reason: "SETTLED_ELSEWHERE" };

  const { attendance, existingAtt, manualAggregateOverlap, automatedCalendar, hasDailyRecords, unpaidLeaveOnlyDays } =
    await readEmployeeMonthlyPayrollAttendance(db, employeeId, year, month, plan);
  if (manualAggregateOverlap || (!hasDailyRecords && existingAtt && !automatedCalendar)) {
    return { synced: false, reason: "EXISTING_AGGREGATE" };
  }
  const {
    total_month_days: totalMonthDays, present_days: presentDays, paid_leave_days: paidLeaveDays,
    unpaid_leave_days: totalUnpaidDays, absent_days: absentDays, half_days: halfDays,
    holiday_days: holidayDays, weekly_off_days: weeklyOffDays, other_paid_days: otherPaidDays,
    payable_days: payableDays, overtime_minutes: overtimeMinutes, overtime_days: overtimeDays,
    marked_working_days: markedWorkingDays, scheduled_working_days: scheduledWorkingDays,
    completion_status: completionStatus, notes, attendance_breakdown_json: breakdownJson,
  } = attendance;

  await ensurePayrollOvertimeDays(db);
  const savedAttendance = await db.prepare(`
    INSERT INTO payroll_attendance (
      id, employee_id, year, month, total_month_days, present_days, paid_leave_days,
      unpaid_leave_days, absent_days, half_days, holiday_days, weekly_off_days, other_paid_days,
      payable_days, overtime_minutes, overtime_days, marked_working_days, scheduled_working_days,
      completion_status, notes, attendance_breakdown_json
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM payroll_entries WHERE employee_id = ? AND year = ? AND month = ?
      AND status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID'))
    ${syncRevision ? `AND ${automatedPayrollVersionMatches("?", "?")}
      AND NOT EXISTS (SELECT 1 FROM employee_salary_settlement_periods WHERE employee_id = ?
        AND salary_year = ? AND salary_month = ? AND owner <> 'BUSINESS')` : ""}
    ON CONFLICT(employee_id, year, month) DO UPDATE SET
      total_month_days = excluded.total_month_days,
      present_days = excluded.present_days,
      paid_leave_days = excluded.paid_leave_days,
      unpaid_leave_days = excluded.unpaid_leave_days,
      absent_days = excluded.absent_days,
      half_days = excluded.half_days,
      holiday_days = excluded.holiday_days,
      weekly_off_days = excluded.weekly_off_days,
      other_paid_days = excluded.other_paid_days,
      payable_days = excluded.payable_days,
      overtime_minutes = excluded.overtime_minutes,
      overtime_days = excluded.overtime_days,
      marked_working_days = excluded.marked_working_days,
      scheduled_working_days = excluded.scheduled_working_days,
      completion_status = excluded.completion_status,
      notes = excluded.notes,
      attendance_breakdown_json = excluded.attendance_breakdown_json,
      updated_at = CURRENT_TIMESTAMP
    RETURNING *
  `).bind(
    `patt_${crypto.randomUUID()}`, employeeId, year, month, totalMonthDays, presentDays, paidLeaveDays,
    totalUnpaidDays, absentDays, halfDays, holidayDays, weeklyOffDays, otherPaidDays, payableDays,
    overtimeMinutes, overtimeDays, markedWorkingDays, scheduledWorkingDays, completionStatus, notes,
    breakdownJson ?? null,
    employeeId, year, month,
    ...(syncRevision ? [employeeId, storedPeriod, syncRevision, employeeId, year, month] : []),
  ).first<MonthlyPayrollAttendanceRow>();
  if (!savedAttendance) return { synced: false, reason: syncRevision ? "INPUT_CHANGED" : "PAYROLL_LOCKED" };

  const monthly = resolveMonthlyPayrollAttendance(savedAttendance, { employeeId, year, month }, {
    automated: automatedCalendar, hasDailyRecords,
  });

  // If a DRAFT or CALCULATED payroll entry already exists for this employee & month, recalculate it
  const existingEntry = await db
    .prepare(
      "SELECT * FROM payroll_entries WHERE employee_id = ? AND year = ? AND month = ?",
    )
    .bind(employeeId, year, month)
    .first<any>();

  if (!monthly.blocked && existingEntry && ["DRAFT", "CALCULATED"].includes(existingEntry.status)) {
    const period = payrollMonth(year, month);
    const [settings, configInput] = await Promise.all([
      getPeriodPayrollSettings(db, period),
      getPeriodSalary(db, employeeId, period),
    ]);

    if (syncRevision && plan && settings.automatedPayrollEnabled) {
      const actorName = await db.prepare("SELECT display_name FROM users WHERE id = ?").bind(actorId).first<string>("display_name");
      const draft = await writeAutomatedPayrollDrafts(db, { year, month }, settings, plan,
        { id: actorId, displayName: actorName ?? "Attendance sync" }, "RECALCULATE", employeeId, syncRevision);
      if (draft.skipped.some(({ reasons }) => reasons.some(({ code }) => code === "DRAFT_CHANGED"))) {
        return { synced: false, reason: "INPUT_CHANGED" };
      }
    }
    if (configInput && !settings.automatedPayrollEnabled && (!syncRevision || !existingEntry.paid_amount_paise)) {
      const calc = calculateEmployeeSalary(configInput, monthly.attendance, settings, year, month);

      const applicableSettings = payrollSettingsSnapshot(settings, employeeId);
      const snapshotJson = JSON.stringify({
        employeeSnapshot: await readPayrollEmployeeSnapshot(db, employeeId),
        calculatedAt: new Date().toISOString(),
        calculatedBy: scheduledCutoff ? "SCHEDULED_MISSED_CHECKOUT" : actorId,
        source: "EMPLOYEE_ATTENDANCE_SYNC",
        completionStatus,
        attendanceSnapshot: monthly.attendance,
        absentDays,
        unpaidLeaveOnlyDays,
        overtimeMinutes,
        overtimeDays,
        settings: applicableSettings,
        config: configInput,
        result: calc,
        settingsSnapshot: applicableSettings,
        configSnapshot: configInput,
        breakdown: calc,
        ...(syncRevision && { attendanceSyncRevision: syncRevision }),
      });

      const paidSoFar = existingEntry.paid_amount_paise ?? 0;
      const newBalance = Math.max(0, calc.netPayablePaise - paidSoFar);

      const alreadyCalculated = syncRevision && readAttendanceJson<{ attendanceSyncRevision?: string }>(
        existingEntry.calculation_snapshot_json)?.attendanceSyncRevision === syncRevision;
      const recalc = alreadyCalculated ? null : await db
        .prepare(
          `UPDATE payroll_entries SET
            calendar_days = ?, payable_days = ?, present_days = ?, paid_leave_days = ?,
            unpaid_leave_days = ?, half_days = ?, holiday_days = ?, weekly_off_days = ?, other_paid_days = ?,
            monthly_gross_paise = ?, basic_paise = ?, da_paise = ?, hra_paise = ?, other_allowances_paise = ?,
            daily_salary_paise = ?, unpaid_deduction_paise = ?, earned_gross_paise = ?,
            pf_mode = ?, pf_wage_paise = ?, employee_pf_paise = ?, employer_pf_paise = ?,
            esi_applicable = ?, employee_esi_paise = ?, employer_esi_paise = ?,
            professional_tax_paise = ?, advance_recovery_paise = ?, other_deductions_paise = ?,
            total_deductions_paise = ?, net_payable_paise = ?, balance_paise = ?,
            calculation_snapshot_json = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status IN ('DRAFT', 'CALCULATED')
             ${syncRevision ? `AND paid_amount_paise = 0 AND calculation_snapshot_json IS ?
               AND ${automatedPayrollVersionMatches("payroll_entries.employee_id", "printf('%04d-%02d',year,month)")} ` : ""}`,
        )
        .bind(
          calc.calendarDays,
          calc.payableDays,
          calc.presentDays,
          calc.paidLeaveDays,
          calc.unpaidLeaveDays,
          calc.halfDays,
          calc.holidayDays,
          calc.weeklyOffDays,
          calc.otherPaidDays,
          calc.monthlyGrossPaise,
          calc.basicPaise,
          calc.daPaise,
          calc.hraPaise,
          calc.otherAllowancesPaise,
          calc.dailySalaryPaise,
          calc.unpaidDeductionPaise,
          calc.earnedGrossPaise,
          calc.pfMode,
          calc.pfWagePaise,
          calc.employeePfPaise,
          calc.employerPfPaise,
          calc.esiApplicable ? 1 : 0,
          calc.employeeEsiPaise,
          calc.employerEsiPaise,
          calc.professionalTaxPaise,
          calc.advanceRecoveryPaise,
          calc.otherDeductionsPaise,
          calc.totalDeductionsPaise,
          calc.netPayablePaise,
          newBalance,
          snapshotJson,
          existingEntry.id,
          ...(syncRevision ? [existingEntry.calculation_snapshot_json, syncRevision] : []),
        )
        .run();

      if (recalc?.meta.changes === 0) return { synced: false, reason: syncRevision ? "INPUT_CHANGED" : "PAYROLL_LOCKED" };

      // Recompute parent payroll_run totals
      if (existingEntry.payroll_run_id) {
        const totals = await db
          .prepare(
            `SELECT
              COUNT(*) as cnt,
              COALESCE(SUM(earned_gross_paise), 0) as gross,
              COALESCE(SUM(total_deductions_paise), 0) as ded,
              COALESCE(SUM(net_payable_paise), 0) as net,
              COALESCE(SUM(paid_amount_paise), 0) as paid
             FROM payroll_entries
             WHERE payroll_run_id = ?`,
          )
          .bind(existingEntry.payroll_run_id)
          .first<{ cnt: number; gross: number; ded: number; net: number; paid: number }>();

        await db
          .prepare(
            `UPDATE payroll_runs SET
              total_employees = ?,
              total_gross_paise = ?,
              total_deductions_paise = ?,
              total_net_paise = ?,
              total_paid_paise = ?,
              updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status IN ('DRAFT', 'CALCULATED')`,
          )
          .bind(
            totals?.cnt ?? 0,
            totals?.gross ?? 0,
            totals?.ded ?? 0,
            totals?.net ?? 0,
            totals?.paid ?? 0,
            existingEntry.payroll_run_id,
          )
          .run();
      }

      if (!alreadyCalculated) await recordPayrollAuditLog(
        db,
        "PAYROLL_ENTRY",
        existingEntry.id,
        "AUTO_RECALCULATED_FROM_ATTENDANCE",
        actorId,
        {
          employeeId,
          year,
          month,
          presentDays,
          halfDays,
          absentDays,
          paidLeaveDays,
          unpaidLeaveDays: unpaidLeaveOnlyDays,
          payableDays: calc.payableDays,
          netPayablePaise: calc.netPayablePaise,
          completionStatus,
          ...(scheduledCutoff ? { source: "SCHEDULED_MISSED_CHECKOUT" } : {}),
        },
      );
    }
  }

  return {
    synced: true,
    year,
    month,
    totalMonthDays,
    scheduledWorkingDays,
    markedWorkingDays,
    unmarkedWorkingDays: Math.max(0, scheduledWorkingDays - markedWorkingDays),
    presentDays,
    halfDays,
    absentDays,
    paidLeaveDays,
    unpaidLeaveDays: unpaidLeaveOnlyDays,
    weeklyOffDays,
    holidayDays,
    payableDays,
    overtimeMinutes,
    completionStatus,
  };
}

// ==========================================
// GPS SELF-ATTENDANCE HELPERS & ENDPOINTS
// ==========================================

export interface AuthorizedAttendanceLocation {
  locationType: "PROJECT" | "OFFICE";
  projectId: string | null;
  projectCode: string | null;
  name: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  isConfigured: boolean;
  radiusMeters?: number;
  officeLocationId?: string;
}

export interface EmployeeAuthorizedLocationResolution {
  locationType: "PROJECT" | "OFFICE";
  locations: AuthorizedAttendanceLocation[];
  configuredLocations: AuthorizedAttendanceLocation[];
  isConfigured: boolean;
  allowedRadiusMeters: number;
  maxAccuracyMeters: number;
  allowSelfAttendance?: boolean;
}

export async function resolveEmployeeAuthorizedLocations(
  db: D1Database,
  employeeId: string,
  plan?: PlanValidationResult,
  attendanceMode?: EmployeeAttendanceMode,
): Promise<EmployeeAuthorizedLocationResolution> {
  const [assignedProjectsRes, officeRow, workplaceIds] = await Promise.all([
    db
      .prepare(
        `SELECT DISTINCT
          p.id as projectId,
          p.project_code as projectCode,
          p.name as projectName,
          p.address as projectAddress,
          p.status as projectStatus,
          p.site_latitude as siteLatitude,
          p.site_longitude as siteLongitude
         FROM project_employee_assignments pea
         INNER JOIN projects p ON p.id = pea.project_id
         WHERE pea.employee_id = ?
           AND pea.removed_at IS NULL
           AND p.status NOT IN ('COMPLETED', 'CANCELLED', 'DRAFT')
         ORDER BY p.created_at DESC`,
      )
      .bind(employeeId)
      .all<{
        projectId: string;
        projectCode: string;
        projectName: string;
        projectAddress: string;
        projectStatus: string;
        siteLatitude: number | null;
        siteLongitude: number | null;
      }>(),
    db
      .prepare("SELECT * FROM office_attendance_settings WHERE id = 'default'")
      .first<{
        id: string;
        office_name: string;
        office_address: string;
        latitude: number | null;
        longitude: number | null;
        radius_meters: number;
        max_accuracy_meters: number;
        allow_self_attendance: number;
      }>(),
    plan ? readAttendanceWorkplaceIds(db, employeeId, plan, attendanceMode) : null,
  ]);

  const allowedRadiusMeters = Math.max(
    1,
    Number(
      officeRow?.radius_meters !== null &&
      officeRow?.radius_meters !== undefined &&
      Number(officeRow.radius_meters) > 0
        ? officeRow.radius_meters
        : EMPLOYEE_ATTENDANCE_RADIUS_METERS,
    ),
  );
  const maxAccuracyMeters = Math.max(
    allowedRadiusMeters,
    Number(officeRow?.max_accuracy_meters ?? EMPLOYEE_ATTENDANCE_MAX_ACCURACY_METERS),
  );

  const officeLat =
    officeRow?.latitude !== null && officeRow?.latitude !== undefined
      ? Number(officeRow.latitude)
      : null;
  const officeLng =
    officeRow?.longitude !== null && officeRow?.longitude !== undefined
      ? Number(officeRow.longitude)
      : null;
  const isOfficeConfigured = hasValidGpsCoordinates(officeLat, officeLng);

  const officeLocation: AuthorizedAttendanceLocation = {
    locationType: "OFFICE",
    projectId: null,
    projectCode: null,
    officeLocationId: EMPLOYEE_GEOFENCE_HEAD_OFFICE,
    name: officeRow?.office_name?.trim() || "Company Head Office",
    address: officeRow?.office_address?.trim() || "",
    latitude: isOfficeConfigured ? officeLat : null,
    longitude: isOfficeConfigured ? officeLng : null,
    isConfigured: isOfficeConfigured,
  };

  const assignedProjects = assignedProjectsRes.results ?? [];
  const projectLocations: AuthorizedAttendanceLocation[] = assignedProjects.map((p) => {
    const lat = p.siteLatitude !== null && p.siteLatitude !== undefined ? Number(p.siteLatitude) : null;
    const lng = p.siteLongitude !== null && p.siteLongitude !== undefined ? Number(p.siteLongitude) : null;
    const isConfigured = hasValidGpsCoordinates(lat, lng);
    return {
      locationType: "PROJECT",
      projectId: p.projectId,
      projectCode: p.projectCode,
      name: p.projectName,
      address: p.projectAddress || "",
      latitude: isConfigured ? lat : null,
      longitude: isConfigured ? lng : null,
      isConfigured,
    };
  });

  const workplaceRows = await db
    .prepare("SELECT * FROM workplace_locations WHERE is_active = 1")
    .all<any>()
    .catch(() => ({ results: [] }));

  const workplaceLocs: AuthorizedAttendanceLocation[] = (workplaceRows.results ?? []).map((wp: any) => {
    const lat = wp.latitude !== null && wp.latitude !== undefined ? Number(wp.latitude) : null;
    const lng = wp.longitude !== null && wp.longitude !== undefined ? Number(wp.longitude) : null;
    const isConfigured = hasValidGpsCoordinates(lat, lng);
    return {
      locationType: "OFFICE" as const,
      projectId: null,
      projectCode: null,
      officeLocationId: wp.id,
      name: wp.name,
      address: wp.address || "",
      latitude: isConfigured ? lat : null,
      longitude: isConfigured ? lng : null,
      isConfigured,
      radiusMeters: Number(wp.radius_meters) || undefined,
    };
  });

  // An employee is allowed to mark attendance from workplace location(s), company office, or assigned project site(s)
  const officeLocations = [officeLocation, ...workplaceLocs];
  const permittedOffices = workplaceIds === null ? officeLocations :
    officeLocations.filter(({ officeLocationId }) => officeLocationId !== undefined && workplaceIds.includes(officeLocationId));
  const allLocations = [...permittedOffices, ...projectLocations];
  const configuredLocations = allLocations.filter((l) => l.isConfigured);

  return {
    locationType: assignedProjects.length > 0 ? "PROJECT" : "OFFICE",
    locations: allLocations,
    configuredLocations,
    isConfigured: configuredLocations.length > 0,
    allowedRadiusMeters,
    maxAccuracyMeters,
    allowSelfAttendance: officeRow?.allow_self_attendance == null || Boolean(officeRow.allow_self_attendance),
  };
}

async function recordGpsAttempt(
  db: D1Database,
  input: {
    employeeId: string;
    userId: string;
    attendanceDate: string;
    submittedLatitude: number | null;
    submittedLongitude: number | null;
    submittedAccuracy: number | null;
    authorizedLocationType: string | null;
    authorizedProjectId: string | null;
    authorizedLocationName: string | null;
    distanceMeters: number | null;
    allowedRadiusMeters?: number;
    outcome:
      | "VERIFIED"
      | "OUTSIDE_RADIUS"
      | "LOW_ACCURACY"
      | "MISSING_CONFIG"
      | "STALE_COORDS"
      | "DUPLICATE"
      | "REJECTED";
    rejectionReason: string;
  },
) {
  try {
    await db
      .prepare(
        `INSERT INTO employee_attendance_gps_attempts (
          id, employee_id, user_id, attendance_date,
          submitted_latitude, submitted_longitude, submitted_accuracy,
          authorized_location_type, authorized_project_id, authorized_location_name,
          distance_meters, allowed_radius_meters, outcome, rejection_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `egps_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
        input.employeeId,
        input.userId,
        input.attendanceDate,
        input.submittedLatitude,
        input.submittedLongitude,
        input.submittedAccuracy,
        input.authorizedLocationType,
        input.authorizedProjectId,
        input.authorizedLocationName,
        input.distanceMeters,
        input.allowedRadiusMeters ?? EMPLOYEE_ATTENDANCE_RADIUS_METERS,
        input.outcome,
        input.rejectionReason,
      )
      .run();
  } catch {
    // Non-blocking attempt log
  }
}

async function assertEmployeeSelfIdentity(context: Context<AppBindings>) {
  const user = context.get("user");
  if (!user) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  }
  if (user.role === "CLIENT") {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Clients do not have access to Employee Attendance",
    );
  }

  const empRow = await context.env.DB.prepare(
    `SELECT
      e.id,
      e.employee_code as employeeCode,
      e.user_id as userId,
      COALESCE(e.full_name, u.display_name) as fullName,
      COALESCE(e.email, u.email) as email,
      e.contact_number as contactNumber,
      COALESCE(e.designation, u.role) as designation,
      COALESCE(e.employment_status, 'ACTIVE') as employmentStatus,
      COALESCE(e.department_id, u.department_id) as departmentId,
      COALESCE(d.name, u.department, 'Unassigned') as departmentName,
      u.is_active as userActive,
      u.role
     FROM employees e
     INNER JOIN users u ON u.id = e.user_id
     LEFT JOIN departments d ON d.id = COALESCE(e.department_id, u.department_id)
     WHERE e.user_id = ? AND u.role NOT IN ('SUPER_ADMIN', 'OWNER')`,
  )
    .bind(user.id)
    .first<{
      id: string;
      employeeCode: string;
      userId: string;
      fullName: string;
      email: string;
      contactNumber: string;
      designation: string;
      employmentStatus: string;
      departmentId: string | null;
      departmentName: string;
      userActive: number;
      role: string;
    }>();

  return { user, empRow };
}

// ==========================================
// 0A. GET & PUT /api/employee-attendance/office-location
// Configure Company Office Attendance Location (SUPER_ADMIN & ADMIN)
// ==========================================
employeeAttendanceRoutes.get("/office-location", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients cannot access office location settings");
  }

  const row = await context.env.DB.prepare(
    `SELECT o.*, u.display_name as updatedByName
     FROM office_attendance_settings o
     LEFT JOIN users u ON u.id = o.updated_by
     WHERE o.id = 'default'`,
  ).first<any>();

  const lat = row?.latitude !== null && row?.latitude !== undefined ? Number(row.latitude) : null;
  const lng = row?.longitude !== null && row?.longitude !== undefined ? Number(row.longitude) : null;
  const isConfigured = hasValidGpsCoordinates(lat, lng);
  const radiusMeters = Number(row?.radius_meters ?? EMPLOYEE_ATTENDANCE_RADIUS_METERS);

  return context.json({
    officeName: row?.office_name ?? "",
    officeAddress: row?.office_address ?? "",
    latitude: isConfigured ? lat : null,
    longitude: isConfigured ? lng : null,
    radiusMeters,
    maxAccuracyMeters: Number(
      row?.max_accuracy_meters ?? EMPLOYEE_ATTENDANCE_MAX_ACCURACY_METERS,
    ),
    allowSelfAttendance:
      row?.allow_self_attendance !== undefined
        ? Boolean(row.allow_self_attendance)
        : true,
    isConfigured,
    updatedAt: row?.updated_at ?? null,
    updatedBy: row?.updated_by ?? null,
    updatedByName: row?.updatedByName ?? null,
  });
});

employeeAttendanceRoutes.put("/office-location", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Only administrators can modify authorized GPS locations.",
    );
  }
  if (user.role !== "SUPER_ADMIN" && !user.permissions?.includes("settings.manage")) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Permission required to manage settings.",
    );
  }

  const input = await parseJson(context, officeAttendanceLocationSchema);
  if (!hasValidGpsCoordinates(input.latitude, input.longitude)) {
    throw new ApiError(
      422,
      "INVALID_GPS_COORDINATES",
      "Please provide valid non-zero GPS latitude (-90 to 90) and longitude (-180 to 180).",
    );
  }

  const lat = Number(input.latitude.toFixed(6));
  const lng = Number(input.longitude.toFixed(6));
  const storedOfficeRadius = input.radiusMeters === undefined ? await context.env.DB.prepare(
    "SELECT radius_meters FROM office_attendance_settings WHERE id = 'default'",
  ).first<number>("radius_meters") : undefined;
  const radiusMeters = await resolveAttendanceSettingsRadius(context.env.DB, input.radiusMeters ?? storedOfficeRadius);
  const maxAccuracyMeters = input.maxAccuracyMeters ?? EMPLOYEE_ATTENDANCE_MAX_ACCURACY_METERS;
  const allowSelfAttendance = input.allowSelfAttendance !== false;

  await context.env.DB.prepare(
    `INSERT INTO office_attendance_settings (
      id, office_name, office_address, latitude, longitude,
      radius_meters, max_accuracy_meters, allow_self_attendance, updated_by, updated_at
    ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET
      office_name = excluded.office_name,
      office_address = excluded.office_address,
      latitude = excluded.latitude,
      longitude = excluded.longitude,
      radius_meters = excluded.radius_meters,
      max_accuracy_meters = excluded.max_accuracy_meters,
      allow_self_attendance = excluded.allow_self_attendance,
      updated_by = excluded.updated_by,
      updated_at = CURRENT_TIMESTAMP`,
  )
    .bind(
      input.officeName,
      input.officeAddress,
      lat,
      lng,
      radiusMeters,
      maxAccuracyMeters,
      allowSelfAttendance ? 1 : 0,
      user.id,
    )
    .run();

  try {
    await context.env.DB.prepare(
      `UPDATE attendance_settings
       SET default_radius_meters = ?, max_accuracy_meters = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = 'default'`,
    ).bind(radiusMeters, maxAccuracyMeters, user.id).run();
  } catch {}

  await writeActivityLog(context.env.DB, {
    actorId: user.id,
    action: "OFFICE_ATTENDANCE_LOCATION_UPDATED",
    entityType: "office_attendance_settings",
    entityId: "default",
    summary: `Updated office attendance GPS location: ${input.officeName} (${lat}, ${lng})`,
    metadata: {
      officeName: input.officeName,
      officeAddress: input.officeAddress,
      latitude: lat,
      longitude: lng,
      radiusMeters,
    },
  });

  return context.json({
    success: true,
    officeName: input.officeName,
    officeAddress: input.officeAddress,
    latitude: lat,
    longitude: lng,
    radiusMeters,
    maxAccuracyMeters,
    allowSelfAttendance,
    isConfigured: true,
  });
});

function extractClientIp(context: Context): string {
  const cfIp = context.req.header("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const xff = context.req.header("x-forwarded-for");
  if (xff) return xff.split(",")[0]?.trim() || "127.0.0.1";
  const realIp = context.req.header("x-real-ip");
  if (realIp) return realIp.trim();
  return "127.0.0.1";
}

function isPublicAttendanceIp(ip: string): boolean {
  const address = ip.replace(/^::ffff:(?=\d+\.)/i, "");
  if (z.ipv4().safeParse(address).success) {
    const [first = 0, second = 0] = address.split(".").map(Number);
    return first > 0 && first < 224 && first !== 10 && first !== 127 &&
      !(first === 100 && second >= 64 && second <= 127) &&
      !(first === 169 && second === 254) &&
      !(first === 172 && second >= 16 && second <= 31) &&
      !(first === 192 && second === 168);
  }
  return /^[23]/.test(address) && z.ipv6().safeParse(address).success;
}

employeeAttendanceRoutes.get("/settings/current-ip", (context) => {
  requireAttendanceSettingsManager(context);
  context.header("Cache-Control", "private, no-store");
  const localOrigin = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i;
  if (localOrigin.test(context.req.url) ||
      (context.env.ENVIRONMENT === "development" && localOrigin.test(context.env.WEB_ORIGIN))) {
    throw new ApiError(404, "PUBLIC_IP_UNAVAILABLE", "Public IP detection is unavailable in local development.");
  }

  const ip = trustedPunchIp(context.req.raw);
  if (!ip || !isPublicAttendanceIp(ip)) {
    throw new ApiError(404, "PUBLIC_IP_UNAVAILABLE", "Could not detect a public IP address. Enter it manually.");
  }
  return context.json({ ip });
});

function isClientIpAllowed(clientIp: string, allowedIps: string[]): boolean {
  if (!allowedIps || allowedIps.length === 0) return true;
  const ip = clientIp.trim();
  for (const allowed of allowedIps) {
    const a = allowed.trim();
    if (!a) continue;
    if (a === "*" || a === ip) return true;
    if (ip.startsWith(a)) return true;
    if (ip === "127.0.0.1" && (a === "localhost" || a === "127.0.0.1")) return true;
  }
  return false;
}

function formatShiftRow(row: any) {
  let workingDays: string[] = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];
  try {
    if (typeof row.working_days === "string") {
      workingDays = JSON.parse(row.working_days);
    } else if (Array.isArray(row.working_days)) {
      workingDays = row.working_days;
    }
  } catch {}
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    startTime: row.start_time,
    endTime: row.end_time,
    workingDays,
    rotation: shiftRotationSchema.safeParse(readAttendanceJson(row.rotation_schedule)).data ?? null,
    breakDurationMinutes: Number(row.break_duration_minutes ?? 60),
    minHoursFullDay: Number(row.min_hours_full_day ?? 8.0),
    minHoursHalfDay: Number(row.min_hours_half_day ?? 4.0),
    graceLateMinutes: Number(row.grace_late_minutes ?? 15),
    earlyCheckoutMinutes: Number(row.early_checkout_minutes ?? 15),
    isOvernight: Boolean(row.is_overnight),
    overtimeEnabled: Boolean(row.overtime_enabled),
    minOvertimeMinutes: Number(row.min_overtime_minutes ?? 30),
    departmentId: row.department_id ?? null,
    departmentName: row.department_name ?? null,
    employeeCount: Number(row.employee_count ?? 0),
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readShiftSnapshot(snapshot: string | null | undefined) {
  if (!snapshot) return null;
  try {
    const data = JSON.parse(snapshot);
    if (!data || typeof data !== "object") return null;
    const { punctualityRules, overtimeRules, overtimePolicy, overtimePolicyResult: _overtimePolicyResult, workingHoursPolicy, workedExcluded: _workedExcluded, manualSchedule, manualOvertime, calendarDay, geofence, latePolicy, earlyDeparturePolicy,
      overtimeSessionWorkflow, dailyFines: _dailyFines, dailyOvertime: _dailyOvertime, dailyStatusOverride: _dailyStatusOverride, originalPunches: _originalPunches, punchCorrectionRevision: _punchCorrectionRevision, approvedFines: _approvedFines, ...shift } = data;
    if (typeof shift?.name === "string" && typeof shift.startTime === "string" && typeof shift.endTime === "string") {
      return {
        shift: shift as EmployeeShift,
        overtimeSessionWorkflow: overtimeSessionWorkflow === true,
        punctualityRules: parseEmployeePunctualityRules(punctualityRules),
        latePolicy,
        earlyDeparturePolicy,
        manualSchedule: z.object({ scheduledMinutes: z.number().int().nonnegative() }).safeParse(manualSchedule).data,
        manualOvertime: z.number().int().nonnegative().safeParse(manualOvertime).data,
        workingHours: employeeWorkingHoursSnapshotSchema.safeParse(workingHoursPolicy).data,
        workedExcluded: workingTimeRangeSchema.array().safeParse(_workedExcluded).data,
        overtimePolicy: employeeOvertimeGroupSnapshotSchema.safeParse(overtimePolicy).data,
        overtimeRules: employeeOvertimeSnapshotSchema.safeParse(overtimeRules).data,
        calendarDay: calendarDay as EmployeeCalendarDay | undefined,
        geofence: geofence as EmployeeGeofenceSnapshot | undefined,
      };
    }
  } catch {}
  return null;
}

async function getEmployeeShift(db: D1Database, employeeId: string, departmentId?: string | null) {
  const emp = await db
    .prepare(`SELECT e.assigned_shift_id, COALESCE(e.department_id, u.department_id) AS department_id
      FROM employees e LEFT JOIN users u ON u.id = e.user_id WHERE e.id = ?`)
    .bind(employeeId)
    .first<any>();
  if (emp?.assigned_shift_id) {
    const shift = await db
      .prepare("SELECT * FROM shifts WHERE id = ? AND is_active = 1")
      .bind(emp.assigned_shift_id)
      .first<any>();
    if (shift) return formatShiftRow(shift);
  }
  const deptId = departmentId || emp?.department_id;
  if (deptId) {
    const deptShift = await db
      .prepare("SELECT * FROM shifts WHERE department_id = ? AND is_active = 1 ORDER BY created_at ASC, id ASC")
      .bind(deptId)
      .first<any>();
    if (deptShift) return formatShiftRow(deptShift);
  }
  const generalShift = await db
    .prepare("SELECT * FROM shifts WHERE is_active = 1 ORDER BY (code = 'GEN') DESC, created_at ASC, id ASC")
    .first<any>();
  if (generalShift) return formatShiftRow(generalShift);
  return {
    id: "default_shift",
    name: "General Shift",
    code: "GEN",
    rotation: null,
    startTime: "09:00",
    endTime: "18:00",
    workingDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT"],
    breakDurationMinutes: 60,
    minHoursFullDay: 8.0,
    minHoursHalfDay: 4.0,
    graceLateMinutes: 15,
    earlyCheckoutMinutes: 15,
    isOvernight: false,
    overtimeEnabled: true,
    minOvertimeMinutes: 30,
    departmentId: null,
    departmentName: null,
    employeeCount: 0,
    createdAt: null,
    updatedAt: null,
    isActive: true,
  };
}

type EmployeeShift = ReturnType<typeof formatShiftRow> & { attendanceCalculationBasis?: "SHIFT_DURATION" };

function shiftWorkingDaysOnDate(shift: EmployeeShift, date: string) {
  return getDirectRotationPeriod(shift.rotation, date)?.workingDays ?? shift.workingDays;
}

function resolveShiftTiming(shift: EmployeeShift, date: string, fixed?: EmployeeShift) {
  const period = getDirectRotationPeriod(shift.rotation, date);
  if (period) return { ...shift, ...period, isOvernight: period.endTime < period.startTime };
  return applyFixedShiftTiming(shift, fixed);
}

function applyFixedShiftTiming(shift: EmployeeShift, fixed: EmployeeShift | undefined) {
  if (!fixed || fixed.rotation || !fixed.isActive) return shift;
  return {
    ...shift,
    startTime: fixed.startTime, endTime: fixed.endTime, isOvernight: fixed.isOvernight,
    breakDurationMinutes: fixed.breakDurationMinutes, minHoursFullDay: fixed.minHoursFullDay,
    minHoursHalfDay: fixed.minHoursHalfDay, graceLateMinutes: fixed.graceLateMinutes,
    earlyCheckoutMinutes: fixed.earlyCheckoutMinutes, overtimeEnabled: fixed.overtimeEnabled,
    minOvertimeMinutes: fixed.minOvertimeMinutes,
  };
}

async function resolveDatedShift(db: D1Database, shift: EmployeeShift, date: string) {
  const fixedId = shift.rotation && getRotationShiftId(shift.rotation, date);
  const fixed = fixedId ? await db.prepare("SELECT * FROM shifts WHERE id = ?").bind(fixedId).first() : null;
  return resolveShiftTiming(shift, date, fixed ? formatShiftRow(fixed) : undefined);
}

async function resolvePunchShift(db: D1Database, shift: EmployeeShift, now: Date, automated: boolean) {
  const today = getKolkataTodayIso(now);
  if (automated) {
    const yesterday = getKolkataTodayIso(new Date(now.getTime() - 86400000));
    const previous = await resolveDatedShift(db, shift, yesterday);
    if ((previous.isOvernight || previous.endTime < previous.startTime) && now.getTime() < getEmployeeShiftWindow(yesterday, previous).endsAt) {
      return { shift: previous, attendanceDate: yesterday };
    }
  }
  return { shift: await resolveDatedShift(db, shift, today), attendanceDate: today };
}

function regularPunchAlreadyRecorded(record: {
  check_in_time?: string | null; check_out_time?: string | null; status: string; shift_snapshot?: string | null;
} | null | undefined) {
  return Boolean(record && (record.check_in_time || record.check_out_time ||
    ["FULL_DAY", "HALF_DAY", "INSUFFICIENT_HOURS"].includes(record.status) ||
    readShiftSnapshot(record.shift_snapshot)?.manualOvertime !== undefined));
}

async function resolveNextRegularPunch(db: D1Database, employeeId: string, assignedShift: EmployeeShift,
  now: Date, window: Awaited<ReturnType<typeof resolvePunchShift>>) {
  const today = getKolkataTodayIso(now);
  if (window.attendanceDate === today) return window;
  const previous = await readCorrectionRecord(db, employeeId, window.attendanceDate);
  // A prior completed or expired record keeps its original date. After
  // midnight, an eligible regular punch belongs to the new date.
  return regularPunchAlreadyRecorded(previous)
    ? { shift: await resolveDatedShift(db, assignedShift, today), attendanceDate: today }
    : window;
}

function readStoredAttendanceRadius(db: D1Database) {
  return db.prepare(
    `SELECT COALESCE(
      (SELECT default_radius_meters FROM attendance_settings WHERE id = 'default'),
      (SELECT radius_meters FROM office_attendance_settings WHERE id = 'default')
    ) AS radius`,
  ).first<number>("radius");
}

async function resolveAttendanceSettingsRadius(db: D1Database, requestedRadius: unknown): Promise<number> {
  const storedRadius = requestedRadius == null ? await readStoredAttendanceRadius(db) : undefined;
  const parsedRadius = attendanceSettingsSchema.shape.defaultRadiusMeters.safeParse(requestedRadius ?? storedRadius ?? undefined);
  if (!parsedRadius.success) {
    throw new ApiError(422, "VALIDATION_ERROR", parsedRadius.error.issues[0]?.message ?? "Invalid GPS radius.");
  }
  return parsedRadius.data;
}


async function getEmployeeAttendanceMode(
  _db: D1Database,
  plan: PlanValidationResult,
): Promise<EmployeeAttendanceMode> {
  return resolveEmployeeAttendanceMode(plan);
}

export async function usesAutomatedMonthCalendar(db: D1Database, plan: PlanValidationResult, hasAutomatedPunch = false) {
  return plan.valid && plan.features.includes("employee_attendance_automation") &&
    (hasAutomatedPunch || await getEmployeeAttendanceMode(db, plan) === "AUTOMATED");
}

// GET /api/employee-attendance/settings
employeeAttendanceRoutes.get("/settings", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients cannot access attendance settings");
  }

  const [officeRow, attSetRow, wpCountRes, planInfo] = await Promise.all([
    context.env.DB.prepare(
      `SELECT o.*, u.display_name as updatedByName
       FROM office_attendance_settings o
       LEFT JOIN users u ON u.id = o.updated_by
       WHERE o.id = 'default'`,
    ).first<any>(),
    context.env.DB.prepare(
      "SELECT * FROM attendance_settings WHERE id = 'default'",
    ).first<any>(),
    context.env.DB.prepare(
      "SELECT COUNT(*) as count FROM workplace_locations WHERE is_active = 1",
    ).first<{ count: number }>().catch(() => ({ count: 0 })),
    getActivePlan(context),
  ]);

  const defaultRadius = Number(attSetRow?.default_radius_meters ?? officeRow?.radius_meters ?? EMPLOYEE_ATTENDANCE_RADIUS_METERS);

  let allowedIps: string[] = [];
  try {
    if (attSetRow?.allowed_ips) {
      allowedIps = JSON.parse(attSetRow.allowed_ips);
    }
  } catch {}

  return context.json({
    attendanceMode: resolveEmployeeAttendanceMode(planInfo),
    ...(planInfo.features.includes("employee_attendance_automation") && {
      punctualityRules: readEmployeePunctualityRules(attSetRow?.punctuality_rules) ?? DEFAULT_EMPLOYEE_PUNCTUALITY_RULES,
      overtimeRules: readOvertimeRules(attSetRow?.overtime_rules) ?? DEFAULT_EMPLOYEE_OVERTIME_RULES,
      ...(canManageAttendanceSettings(user) && {
        ...(planInfo.features.includes("employee_tracking") && { backgroundTracking: await getBackgroundTrackingSettings(context.env.DB) }),
        geofenceRules: readEmployeeGeofenceRules(attSetRow?.geofence_rules) ?? DEFAULT_EMPLOYEE_GEOFENCE_RULES,
      }),
    }),
    radiusMeters: defaultRadius,
    defaultRadiusMeters: defaultRadius,
    verificationMode: attSetRow?.verification_mode ?? "GPS",
    allowedIps,
    selfieAttendanceEnabled: Boolean(attSetRow?.selfie_attendance_enabled),
    maxAccuracyMeters: Number(attSetRow?.max_accuracy_meters ?? officeRow?.max_accuracy_meters ?? EMPLOYEE_ATTENDANCE_MAX_ACCURACY_METERS),
    trackingIntervalSeconds: Number(attSetRow?.tracking_interval_seconds ?? 300),
    trackingEnabled: false,
    workplaceLocationsCount: wpCountRes?.count ?? 0,
    allowSelfAttendance: officeRow?.allow_self_attendance !== undefined ? Boolean(officeRow.allow_self_attendance) : true,
    updatedAt: attSetRow?.updated_at ?? officeRow?.updated_at ?? null,
    updatedBy: attSetRow?.updated_by ?? officeRow?.updated_by ?? null,
    updatedByName: officeRow?.updatedByName ?? null,
  });
});

// PUT /api/employee-attendance/settings
employeeAttendanceRoutes.put("/settings", async (context) => {
  const user = requireAttendanceSettingsManager(context);

  const rawBody = (await context.req.json().catch(() => ({}))) ?? {};
  const planInfo = await getActivePlan(context);
  const allowsAutomation = planInfo.features.includes("employee_attendance_automation");
  if (rawBody.backgroundTracking !== undefined) {
    if (!allowsAutomation || !planInfo.valid || !planInfo.features.includes("employee_tracking")) {
      throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Background location tracking requires the Business plan.");
    }
    const input = employeeBackgroundTrackingUpdateSchema.safeParse(rawBody.backgroundTracking);
    if (!input.success || Object.keys(rawBody).length !== 1) {
      throw new ApiError(422, "INVALID_TRACKING_SETTINGS", input.success
        ? "Provide valid background tracking settings in a separate update."
        : input.error.issues[0]?.message ?? "Provide valid background tracking settings.");
    }
    if (input.data.enabled && input.data.employeeIds?.length) {
      const selected = await context.env.DB.prepare(`SELECT COUNT(*) AS count FROM employees e
        JOIN users u ON u.id = e.user_id
        WHERE e.id IN (SELECT value FROM json_each(?)) AND e.employment_status = 'ACTIVE' AND u.is_active = 1 AND u.role <> 'CLIENT'`)
        .bind(JSON.stringify(input.data.employeeIds)).first<{ count: number }>();
      if (selected?.count !== input.data.employeeIds.length) {
        throw new ApiError(422, "INVALID_TRACKING_EMPLOYEES", "Select eligible active employees.");
      }
    }
    const backgroundTracking = await saveBackgroundTrackingSettings(context.env.DB, input.data, user.id);
    await writeActivityLog(context.env.DB, {
      actorId: user.id, action: "EMPLOYEE_TRACKING_SETTINGS_UPDATED", entityType: "employee_tracking_settings",
      entityId: "default", summary: "Updated mobile location tracking eligibility and settings",
    });
    return context.json({ success: true, backgroundTracking });
  }
  const requestedMode = z.enum(employeeAttendanceModes).optional().safeParse(rawBody.attendanceMode);
  if (!requestedMode.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "Attendance mode must be MANUAL or AUTOMATED.");
  }
  const attendanceMode = requestedMode.data;
  if (attendanceMode === "MANUAL") {
    throw new ApiError(422, "ATTENDANCE_MODE_PLAN_MANAGED", "The active subscription plan determines the attendance mode.");
  }

  if (rawBody.punctualityRules !== undefined && !allowsAutomation) {
    throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Late arrival and early departure rules require the Business plan.");
  }
  const requestedRules = employeePunctualityRulesSchema.optional().safeParse(rawBody.punctualityRules);
  if (!requestedRules.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "Provide valid rules for late arrivals and early departures.", requestedRules.error.flatten().fieldErrors);
  }
  const punctualityRules = requestedRules.data;

  if (rawBody.overtimeRules !== undefined && !allowsAutomation) {
    throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Overtime automation requires the Business plan.");
  }
  const requestedOvertime = employeeOvertimeRulesSchema.optional().safeParse(rawBody.overtimeRules);
  if (!requestedOvertime.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "Provide valid employee overtime rules.", requestedOvertime.error.flatten().fieldErrors);
  }
  const overtimeRules = requestedOvertime.data;

  if (rawBody.geofenceRules !== undefined && !allowsAutomation) {
    throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Employee geofencing requires the Business plan.");
  }
  const requestedGeofence = employeeGeofenceRulesSchema.optional().safeParse(rawBody.geofenceRules);
  if (!requestedGeofence.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "Provide valid geofence settings.", requestedGeofence.error.flatten().fieldErrors);
  }
  const geofenceRules = requestedGeofence.data;

  const requestedSelfieAttendance = z.boolean().optional().safeParse(rawBody.selfieAttendanceEnabled);
  if (!requestedSelfieAttendance.success) throw new ApiError(422, "VALIDATION_ERROR", "Provide a valid selfie attendance setting.");
  const selfieAttendanceEnabled = requestedSelfieAttendance.data;
  if (selfieAttendanceEnabled !== undefined && !allowsAutomation) {
    throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Selfie attendance settings require automated attendance.");
  }

  const updateAutomationSetting = (column: "punctuality_rules" | "overtime_rules" | "geofence_rules" | "selfie_attendance_enabled", value: string | number) =>
    context.env.DB.prepare(
        `INSERT INTO attendance_settings (
           id, ${column}, updated_by, default_radius_meters, max_accuracy_meters
         ) VALUES (
           'default', ?, ?,
           COALESCE((SELECT radius_meters FROM office_attendance_settings WHERE id = 'default'), ?),
           MAX(
             COALESCE((SELECT radius_meters FROM office_attendance_settings WHERE id = 'default' AND radius_meters > 0), ?),
             COALESCE((SELECT max_accuracy_meters FROM office_attendance_settings WHERE id = 'default'), ?)
           )
         )
         ON CONFLICT(id) DO UPDATE SET
           ${column} = excluded.${column},
           updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
      ).bind(
        value,
        user.id,
        EMPLOYEE_ATTENDANCE_RADIUS_METERS,
        EMPLOYEE_ATTENDANCE_RADIUS_METERS,
        EMPLOYEE_ATTENDANCE_MAX_ACCURACY_METERS,
      );
  const automationUpdates: D1PreparedStatement[] = [];
  if (punctualityRules) automationUpdates.push(updateAutomationSetting("punctuality_rules", JSON.stringify(punctualityRules)));
  if (overtimeRules) automationUpdates.push(updateAutomationSetting("overtime_rules", JSON.stringify(overtimeRules)));
  if (geofenceRules) automationUpdates.push(updateAutomationSetting("geofence_rules", JSON.stringify(geofenceRules)));
  if (selfieAttendanceEnabled !== undefined) automationUpdates.push(updateAutomationSetting("selfie_attendance_enabled", Number(selfieAttendanceEnabled)));
  if ((attendanceMode || punctualityRules || overtimeRules || geofenceRules || selfieAttendanceEnabled !== undefined) &&
      Object.keys(rawBody).every((key) => ["attendanceMode", "punctualityRules", "overtimeRules", "geofenceRules", "selfieAttendanceEnabled"].includes(key))) {
    if (automationUpdates.length) {
      await context.env.DB.batch(automationUpdates);
      await writeActivityLog(context.env.DB, {
        actorId: user.id,
        action: "ATTENDANCE_SETTINGS_UPDATED",
        entityType: "attendance_settings",
        entityId: "default",
        summary: "Updated employee attendance automation settings",
        metadata: { attendanceMode, punctualityRules, overtimeRules, geofenceRules },
      });
    }
    return context.json({ success: true, attendanceMode, punctualityRules, overtimeRules, geofenceRules, selfieAttendanceEnabled });
  }
  const radius = await resolveAttendanceSettingsRadius(context.env.DB, rawBody.defaultRadiusMeters ?? rawBody.radiusMeters);

  const verificationMode = ["GPS", "IP", "GPS_AND_IP", "GPS_OR_IP", "ANYWHERE"].includes(rawBody.verificationMode)
    ? rawBody.verificationMode
    : (rawBody.verificationMode ?? "GPS");
  const allowedIps = Array.isArray(rawBody.allowedIps)
    ? rawBody.allowedIps.map(String).map((s: string) => s.trim()).filter(Boolean)
    : [];
  const maxAccuracy = Math.min(1000, Math.max(5, Number(rawBody.maxAccuracyMeters ?? 100)));
  const trackingInterval = Math.min(3600, Math.max(30, Number(rawBody.trackingIntervalSeconds ?? 300)));
  const trackingEnabled = false;

  await context.env.DB.batch([
    context.env.DB.prepare(
      `INSERT INTO office_attendance_settings (
        id, office_name, office_address, radius_meters, max_accuracy_meters, updated_by, updated_at
      ) VALUES ('default', '', '', ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(id) DO UPDATE SET
        radius_meters = excluded.radius_meters,
        max_accuracy_meters = excluded.max_accuracy_meters,
        updated_by = excluded.updated_by,
        updated_at = CURRENT_TIMESTAMP`,
    ).bind(radius, maxAccuracy, user.id),
    context.env.DB.prepare(
      `INSERT INTO attendance_settings (
        id, verification_mode, allowed_ips, default_radius_meters, max_accuracy_meters, tracking_interval_seconds, tracking_enabled, updated_by, updated_at
      ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(id) DO UPDATE SET
        verification_mode = excluded.verification_mode,
        allowed_ips = excluded.allowed_ips,
        default_radius_meters = excluded.default_radius_meters,
        max_accuracy_meters = excluded.max_accuracy_meters,
        tracking_interval_seconds = excluded.tracking_interval_seconds,
        tracking_enabled = excluded.tracking_enabled,
        updated_by = excluded.updated_by,
        updated_at = CURRENT_TIMESTAMP`,
    ).bind(
      verificationMode,
      JSON.stringify(allowedIps),
      radius,
      maxAccuracy,
      trackingInterval,
      trackingEnabled ? 1 : 0,
      user.id,
    ),
    ...automationUpdates,
  ]);

  await writeActivityLog(context.env.DB, {
    actorId: user.id,
    action: "ATTENDANCE_SETTINGS_UPDATED",
    entityType: "attendance_settings",
    entityId: "default",
    summary: `Updated attendance settings: mode ${verificationMode}, radius ${radius}m, tracking=${trackingEnabled}`,
    metadata: { radiusMeters: radius, verificationMode, allowedIps, trackingEnabled, attendanceMode, punctualityRules, overtimeRules, geofenceRules },
  });

  return context.json({
    success: true,
    attendanceMode: attendanceMode ?? await getEmployeeAttendanceMode(context.env.DB, planInfo),
    punctualityRules,
    overtimeRules,
    geofenceRules,
    selfieAttendanceEnabled,
    radiusMeters: radius,
    defaultRadiusMeters: radius,
    verificationMode,
    allowedIps,
    maxAccuracyMeters: maxAccuracy,
    trackingIntervalSeconds: trackingInterval,
    trackingEnabled,
  });
});

// ==========================================
// WORKPLACE LOCATIONS (CRUD)
// ==========================================
employeeAttendanceRoutes.get("/workplace-locations", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");

  const [rows, storedRadius] = await Promise.all([
    context.env.DB.prepare("SELECT * FROM workplace_locations ORDER BY is_active DESC, name ASC").all<any>(),
    readStoredAttendanceRadius(context.env.DB),
  ]);
  const defaultRadius = storedRadius ?? EMPLOYEE_ATTENDANCE_RADIUS_METERS;

  const items = (rows.results ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    address: r.address || "",
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    radiusMeters: Number(r.radius_meters) || defaultRadius,
    radiusOverrideMeters: Number(r.radius_meters) || null,
    isActive: Boolean(r.is_active),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));

  return context.json({ items });
});

employeeAttendanceRoutes.post("/workplace-locations", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only administrators can manage workplace locations.");
  }

  const input = await parseJson(context, workplaceLocationSchema);
  const id = crypto.randomUUID();

  // The existing non-null column uses zero to represent an inherited radius.
  await context.env.DB.prepare(
    `INSERT INTO workplace_locations (id, name, address, latitude, longitude, radius_meters, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      input.name,
      input.address || "",
      input.latitude,
      input.longitude,
      input.radiusMeters ?? 0,
      input.isActive !== false ? 1 : 0,
    )
    .run();

  await writeActivityLog(context.env.DB, {
    actorId: user.id,
    action: "WORKPLACE_LOCATION_CREATED",
    entityType: "workplace_locations",
    entityId: id,
    summary: `Created workplace location ${input.name}`,
    metadata: { name: input.name, latitude: input.latitude, longitude: input.longitude },
  });

  return context.json({ success: true, id }, 201);
});

employeeAttendanceRoutes.put("/workplace-locations/:id", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only administrators can manage workplace locations.");
  }

  const id = context.req.param("id");
  const input = await parseJson(context, workplaceLocationSchema);

  await context.env.DB.prepare(
    `UPDATE workplace_locations
     SET name = ?, address = ?, latitude = ?, longitude = ?, radius_meters = COALESCE(?, radius_meters), is_active = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
  )
    .bind(
      input.name,
      input.address || "",
      input.latitude,
      input.longitude,
      input.radiusMeters === null ? 0 : (input.radiusMeters ?? null),
      input.isActive !== false ? 1 : 0,
      id,
    )
    .run();

  return context.json({ success: true, id });
});

employeeAttendanceRoutes.delete("/workplace-locations/:id", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only administrators can manage workplace locations.");
  }

  const id = context.req.param("id");
  await context.env.DB.prepare("DELETE FROM workplace_locations WHERE id = ?").bind(id).run();

  return context.json({ success: true });
});

// ==========================================
// SHIFT MANAGEMENT (CRUD & ASSIGNMENT)
// ==========================================
employeeAttendanceRoutes.get("/shifts", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");

  const rows = await context.env.DB.prepare(
    `SELECT s.*, d.name as department_name,
            (SELECT COUNT(*) FROM employees e WHERE e.assigned_shift_id = s.id) as employee_count
     FROM shifts s
     LEFT JOIN departments d ON d.id = s.department_id
     ORDER BY s.is_active DESC, s.name ASC`,
  ).all<any>();

  const items = (rows.results ?? []).map(formatShiftRow);
  return context.json({ items, shifts: items });
});


function requireAttendanceSettingsManager(context: Context<AppBindings>) {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!canManageAttendanceSettings(user)) {
    throw new ApiError(403, "FORBIDDEN", "Permission required to manage attendance settings.");
  }
  return user;
}

async function validateShiftIdentity(db: D1Database, name: string, code: string, id?: string) {
  const matches = await db.prepare(
    "SELECT name, code FROM shifts WHERE (LOWER(TRIM(name)) = LOWER(?) OR UPPER(code) = ?) AND (? IS NULL OR id != ?)",
  ).bind(name, code, id ?? null, id ?? null).all<{ name: string; code: string }>();
  if (matches.results?.some((shift) => shift.name.trim().toLowerCase() === name.toLowerCase())) {
    throw new ApiError(409, "DUPLICATE_NAME", "A shift with this name already exists.");
  }
  if (matches.results?.length) {
    throw new ApiError(409, "DUPLICATE_CODE", "A shift with this code already exists. Enter a different code.");
  }
}

async function parseShiftWrite(context: Context<AppBindings>, existing?: EmployeeShift) {
  const body = await parseJson(context, z.record(z.string(), z.unknown()));
  const automated = resolveEmployeeAttendanceMode(await getActivePlan(context)) === "AUTOMATED";
  const rotation = body.rotation === undefined ? existing?.rotation : shiftRotationSchema.safeParse(body.rotation).data;
  const periods = rotation && "periods" in rotation ? rotation.periods : undefined;
  const startTime = body.startTime ?? existing?.startTime ?? periods?.[0]?.startTime ?? (body.rotation ? "09:00" : undefined);
  const endTime = body.endTime ?? existing?.endTime ?? periods?.[0]?.endTime ?? (body.rotation ? "18:00" : undefined);
  // Legacy columns remain available for manual attendance and historical snapshots.
  const baseDuration = typeof startTime === "string" && typeof endTime === "string" ? getShiftDurationMinutes(startTime, endTime) : 0;
  const duration = Math.min(baseDuration, ...(periods?.map((period) => getShiftDurationMinutes(period.startTime, period.endTime)) ?? []));
  const breakDurationMinutes = automated ? 0 : Math.min(60, Math.max(0, duration - 60));
  const minHoursFullDay = Math.max(1, automated ? duration / 60 : Math.min(8, (duration - breakDurationMinutes) / 60));
  const result = shiftSchema.safeParse({
    workingDays: periods?.[0]?.workingDays ?? shiftDays.slice(0, 6), breakDurationMinutes, minHoursFullDay,
    minHoursHalfDay: automated ? minHoursFullDay / 2 : Math.min(4, minHoursFullDay / 2),
    ...existing,
    ...body,
    startTime,
    endTime,
    attendanceCalculationBasis: automated ? "SHIFT_DURATION" : undefined,
    isOvernight: body.isOvernight ?? (body.startTime === undefined && body.endTime === undefined ? existing?.isOvernight : false),
  });
  if (!result.success) {
    throw new ApiError(422, "VALIDATION_ERROR", result.error.issues[0]?.message ?? "Check the shift details.", result.error.flatten().fieldErrors);
  }
  return { input: result.data, fields: new Set(Object.keys(body)) };
}

async function writeShift(statement: D1PreparedStatement) {
  try {
    return await statement.run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("Shift rotation requires active fixed shifts.")) {
      throw new ApiError(422, "INVALID_SHIFT_ROTATION", "Select an active fixed shift for each week.");
    }
    if (message.includes("Shift is used by an active rotation.")) {
      throw new ApiError(409, "SHIFT_USED_IN_ROTATION", "Update the active rotations that use this shift first.");
    }
    if (message.includes("rotation_schedule") && (message.includes("no such column") || message.includes("no column named"))) {
      throw new ApiError(503, "DATABASE_MIGRATION_REQUIRED", "Apply migration 0071 before saving rotational shifts.");
    }
    throw error;
  }
}

employeeAttendanceRoutes.post("/shifts", async (context) => {
  requireAttendanceSettingsManager(context);

  const { input } = await parseShiftWrite(context);
  const id = crypto.randomUUID();
  const code = input.code?.toUpperCase() ?? `SHIFT-${id.toUpperCase()}`;
  await validateShiftIdentity(context.env.DB, input.name, code);
  const rotation = input.rotation ? JSON.stringify(input.rotation) : null;

  await writeShift(context.env.DB.prepare(
    `INSERT INTO shifts (
      id, name, code, start_time, end_time, working_days, break_duration_minutes,
      min_hours_full_day, min_hours_half_day, grace_late_minutes, early_checkout_minutes,
      is_overnight, overtime_enabled, min_overtime_minutes, department_id, is_active${rotation ? ", rotation_schedule" : ""}
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${rotation ? ", ?" : ""})`,
  )
    .bind(
      id,
      input.name,
      code,
      input.startTime,
      input.endTime,
      JSON.stringify(input.workingDays),
      input.breakDurationMinutes,
      input.minHoursFullDay,
      input.minHoursHalfDay,
      input.graceLateMinutes,
      input.earlyCheckoutMinutes,
      input.isOvernight ? 1 : 0,
      input.overtimeEnabled ? 1 : 0,
      input.minOvertimeMinutes,
      input.departmentId ?? null,
      input.isActive ? 1 : 0,
      ...(rotation ? [rotation] : []),
    ));

  return context.json({ success: true, id }, 201);
});

employeeAttendanceRoutes.put("/shifts/:id", async (context) => {
  requireAttendanceSettingsManager(context);

  const id = context.req.param("id");
  const existing = await context.env.DB.prepare("SELECT * FROM shifts WHERE id = ?").bind(id).first();
  if (!existing) throw new ApiError(404, "SHIFT_NOT_FOUND", "Shift not found.");
  const { input, fields } = await parseShiftWrite(context, formatShiftRow(existing));
  if (existing.rotation_schedule === undefined && input.rotation == null) fields.delete("rotation");

  const code = input.code?.toUpperCase() ?? String(existing.code);
  await validateShiftIdentity(context.env.DB, input.name, code, id);

  const timingChanged = fields.has("startTime") || fields.has("endTime");
  const changes = ([
    ["name", "name", input.name],
    ["code", "code", code],
    ["startTime", "start_time", input.startTime],
    ["endTime", "end_time", input.endTime],
    ["workingDays", "working_days", JSON.stringify(input.workingDays)],
    ["breakDurationMinutes", "break_duration_minutes", input.breakDurationMinutes],
    ["minHoursFullDay", "min_hours_full_day", input.minHoursFullDay],
    ["minHoursHalfDay", "min_hours_half_day", input.minHoursHalfDay],
    ["graceLateMinutes", "grace_late_minutes", input.graceLateMinutes],
    ["earlyCheckoutMinutes", "early_checkout_minutes", input.earlyCheckoutMinutes],
    ["isOvernight", "is_overnight", Number(input.isOvernight)],
    ["overtimeEnabled", "overtime_enabled", Number(input.overtimeEnabled)],
    ["minOvertimeMinutes", "min_overtime_minutes", input.minOvertimeMinutes],
    ["departmentId", "department_id", input.departmentId ?? null],
    ["isActive", "is_active", Number(input.isActive)],
    ["rotation", "rotation_schedule", input.rotation ? JSON.stringify(input.rotation) : null],
  ] as const).filter(([field]) => fields.has(field) || (field === "isOvernight" && timingChanged));
  if (changes.length) {
    // Timing and working-hours edits validate against each other. Reject a stale calculation
    // policy if one of those values changed between validation and this write.
    const timingColumns = ["start_time", "end_time", "break_duration_minutes", "min_hours_full_day", "min_hours_half_day",
      ...(existing.rotation_schedule === undefined ? [] : ["rotation_schedule"])];
    const timingGuard = changes.some(([, column]) => timingColumns.includes(column));
    const result = await writeShift(context.env.DB.prepare(`UPDATE shifts
      SET ${changes.map(([, column]) => `${column} = ?`).join(", ")}, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? ${timingGuard ? timingColumns.map((column) => `AND ${column} IS ?`).join(" ") : ""}`)
      .bind(...changes.map(([, , value]) => value), id, ...(timingGuard ? timingColumns.map((column) => existing[column]) : [])));
    if (!result.meta.changes) throw new ApiError(409, "SHIFT_CHANGED", "This shift changed while you were editing it. Refresh and try again.");
  }
  return context.json({ success: true, id });
});

employeeAttendanceRoutes.patch("/shifts/:id/status", async (context) => {
  requireAttendanceSettingsManager(context);

  const id = context.req.param("id");
  const { isActive } = await parseJson(context, z.object({ isActive: z.boolean() }));
  const result = await writeShift(context.env.DB.prepare(
    "UPDATE shifts SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).bind(isActive ? 1 : 0, id));

  if (!result.meta.changes) throw new ApiError(404, "SHIFT_NOT_FOUND", "Shift not found.");
  return context.json({ success: true, id, isActive });
});

employeeAttendanceRoutes.delete("/shifts/:id", async (context) => {
  requireAttendanceSettingsManager(context);

  const id = context.req.param("id");
  await writeShift(context.env.DB.prepare("UPDATE shifts SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(id));

  return context.json({ success: true });
});

employeeAttendanceRoutes.post("/shifts/assign", async (context) => {
  requireAttendanceSettingsManager(context);

  const id = z.string().trim().min(1);
  const body = await parseJson(context, z.object({
    shiftId: id.nullable(),
    employeeId: id.optional(),
    employeeIds: z.array(id).default([]),
    unassignEmployeeIds: z.array(id).optional(),
    departmentId: id.nullable().optional(),
    updateDepartmentEmployees: z.boolean().optional(),
  }));
  const { shiftId, departmentId } = body;
  const employeeIds = [...new Set(body.employeeId ? [body.employeeId, ...body.employeeIds] : body.employeeIds)];
  const actor = context.get("user");
  assertIndependentEmploymentAction(actor, ...employeeIds, ...(body.unassignEmployeeIds ?? []));
  const db = context.env.DB;
  if (actor?.role === "ADMIN" && actor.employeeId && departmentId && body.updateDepartmentEmployees) {
    const ownDepartment = await db.prepare("SELECT id FROM employees WHERE id = ? AND department_id = ?")
      .bind(actor.employeeId, departmentId).first<{ id: string }>();
    assertIndependentEmploymentAction(actor, ownDepartment?.id);
  }
  if (body.unassignEmployeeIds !== undefined) {
    const unassignIds = [...new Set(body.unassignEmployeeIds)];
    if (!shiftId || body.employeeId || body.departmentId !== undefined || body.updateDepartmentEmployees !== undefined) {
      throw new ApiError(422, "VALIDATION_ERROR", "Save employee selections for a single shift.");
    }
    if ((!employeeIds.length && !unassignIds.length) || employeeIds.some((employeeId) => unassignIds.includes(employeeId))) {
      throw new ApiError(422, "VALIDATION_ERROR", "Select assignment changes without overlapping employees.");
    }

    // Validate all changes in the same statement as the update to prevent partial saves and stale reassignments.
    const result = await db.prepare(`
      WITH target(id) AS (VALUES (?)),
        changes(employee_id, assigning) AS (
          SELECT value, 1 FROM json_each(?)
          UNION ALL
          SELECT value, 0 FROM json_each(?)
        )
      UPDATE employees
      SET assigned_shift_id = CASE
        WHEN id IN (SELECT employee_id FROM changes WHERE assigning = 1) THEN (SELECT id FROM target)
        ELSE NULL
      END
      WHERE id IN (
        SELECT employee_id FROM changes
        WHERE EXISTS (SELECT 1 FROM shifts JOIN target ON shifts.id = target.id WHERE shifts.is_active = 1)
          AND NOT EXISTS (
            SELECT 1 FROM changes change
            LEFT JOIN employees current ON current.id = change.employee_id
            CROSS JOIN target
            WHERE current.id IS NULL
              OR (change.assigning = 1 AND current.assigned_shift_id IS NOT NULL AND current.assigned_shift_id != target.id)
              OR (change.assigning = 0 AND current.assigned_shift_id IS NOT target.id)
          )
      )`
    ).bind(shiftId, JSON.stringify(employeeIds), JSON.stringify(unassignIds)).run();
    if (!result.meta.changes) {
      if (!await db.prepare("SELECT id FROM shifts WHERE id = ? AND is_active = 1").bind(shiftId).first()) {
        throw new ApiError(422, "INVALID_SHIFT", "Select an active shift.");
      }
      throw new ApiError(409, "SHIFT_ASSIGNMENT_CONFLICT", "Employee shift assignments changed. Review the current assignments and try again.");
    }
    return context.json({ success: true });
  }
  if (!employeeIds.length && !departmentId) {
    throw new ApiError(422, "VALIDATION_ERROR", "Select employees or a department.");
  }
  if (shiftId && !await db.prepare("SELECT id FROM shifts WHERE id = ? AND is_active = 1").bind(shiftId).first()) {
    throw new ApiError(422, "INVALID_SHIFT", "Select an active shift.");
  }

  const statements: D1PreparedStatement[] = [];
  if (departmentId) {
    if (shiftId) {
      statements.push(db.prepare(
        "UPDATE shifts SET department_id = ? WHERE id = ?",
      ).bind(departmentId, shiftId));
    }
    if (body.updateDepartmentEmployees) {
      statements.push(db.prepare(
        "UPDATE employees SET assigned_shift_id = ? WHERE department_id = ?",
      ).bind(shiftId, departmentId));
    }
  }

  if (employeeIds.length > 0) {
    const selectedIds = JSON.stringify(employeeIds);
    const selection = "id IN (SELECT value FROM json_each(?))";
    const match = await db.prepare(`SELECT COUNT(*) AS count FROM employees WHERE ${selection}`)
      .bind(selectedIds).first<{ count: number }>();
    if (Number(match?.count) !== employeeIds.length) {
      throw new ApiError(422, "INVALID_EMPLOYEE", "One or more selected employees could not be found.");
    }
    statements.push(db.prepare(`UPDATE employees SET assigned_shift_id = ? WHERE ${selection}`)
      .bind(shiftId, selectedIds));
  }

  if (statements.length === 0) throw new ApiError(422, "VALIDATION_ERROR", "Select a shift or employees to update.");
  await db.batch(statements);
  return context.json({ success: true });
});

// ==========================================
// EMPLOYEE SELF-ATTENDANCE: MY STATUS & CHECK-IN / CHECK-OUT
// ==========================================
async function parseAttendanceCapture(
  context: Context<AppBindings>,
  schema: typeof employeeCheckInSchema | typeof employeeCheckOutSchema,
) {
  if (!context.req.header("content-type")?.includes("multipart/form-data")) {
    const input = await parseJson(context, schema);
    return { input, photo: null, address: input.address };
  }

  const form = await context.req.formData();
  const numberOrUndefined = (name: string) => {
    const raw = form.get(name);
    return raw === null || raw === "" ? undefined : Number(raw);
  };
  const input = schema.parse({
    attendanceId: form.get("attendanceId") ?? undefined,
    latitude: numberOrUndefined("latitude"),
    longitude: numberOrUndefined("longitude"),
    accuracy: numberOrUndefined("accuracy"),
    remarks: String(form.get("remarks") ?? ""),
  });
  const candidate = form.get("photo");
  const photo = candidate instanceof File ? candidate : null;
  if (photo && (!photo.type.startsWith("image/") || photo.size > 5 * 1024 * 1024)) {
    throw new ApiError(422, "INVALID_ATTENDANCE_PHOTO", "Capture a JPG, PNG, or WebP photo smaller than 5 MB.");
  }
  return {
    input,
    photo,
    address: String(form.get("address") ?? "").trim().slice(0, 500),
  };
}

employeeAttendanceRoutes.post("/attendance-photo", async (context) => {
  const { user, empRow } = await assertEmployeeSelfIdentity(context);
  const planInfo = await getActivePlan(context);
  const standardEmployee = planInfo.plan === "STANDARD" && !planInfo.developmentAttendanceMode && user.role === "EMPLOYEE";
  if (!empRow) throw new ApiError(403, "FORBIDDEN", "Attendance photo upload is unavailable.");
  if (!context.req.header("content-type")?.includes("multipart/form-data")) {
    throw new ApiError(400, "BAD_REQUEST", "Expected a camera photo upload.");
  }
  const form = await context.req.formData();
  const capture = form.get("capture");
  const candidate = form.get("photo");
  if ((capture !== "check-in" && capture !== "check-out") || !(candidate instanceof File)) {
    throw new ApiError(422, "INVALID_ATTENDANCE_PHOTO", "A valid attendance camera photo is required.");
  }
  if (!candidate.type.startsWith("image/") || candidate.size > 5 * 1024 * 1024) {
    throw new ApiError(422, "INVALID_ATTENDANCE_PHOTO", "Capture a JPG, PNG, or WebP photo smaller than 5 MB.");
  }
  const now = new Date();
  const today = getKolkataTodayIso(now);
  const rawAttendanceId = form.get("attendanceId");
  const active = capture === "check-out"
    ? await findActiveAttendance(context.env.DB, empRow.id, today, typeof rawAttendanceId === "string" ? rawAttendanceId : undefined)
    : null;
  const isStandardEmployee = standardEmployee && active?.check_in_mode !== "AUTOMATED";
  let punchDate = active?.attendance_date ?? today;
  if (!isStandardEmployee) {
    const settings = planInfo.valid && (planInfo.features.includes("employee_attendance_automation") || active?.check_in_mode === "AUTOMATED")
      ? await context.env.DB.prepare("SELECT * FROM attendance_settings WHERE id = 'default'").first<any>() : null;
    const mode = resolveEmployeeAttendanceMode(planInfo);
    const automated = (active ? getSessionAttendanceMode(planInfo, active, mode) : mode) === "AUTOMATED";
    if (!(await readEmployeePunchVerification(context.env.DB, settings, automated, empRow.id)).selfieRequired) {
      throw new ApiError(403, "FORBIDDEN", "Attendance photo upload is unavailable.");
    }
    if (capture === "check-out" && !active) {
      throw new ApiError(400, "NOT_CHECKED_IN", "There is no active check-in to check out.");
    }
    if (capture === "check-in") {
      const shift = await getEmployeeShift(context.env.DB, empRow.id, empRow.departmentId);
      punchDate = (await resolvePunchShift(context.env.DB, shift, now, automated)).attendanceDate;
    }
  }
  const reference = await storeAttendancePhoto(context, empRow.id, punchDate, capture, candidate);
  return context.json({ reference }, 201);
});

async function storeAttendancePhoto(
  context: Context<AppBindings>,
  employeeId: string,
  attendanceDate: string,
  capture: "check-in" | "check-out",
  photo: File,
) {
  const prepared = await prepareR2Upload(context.env.IMAGES, photo, `attendance/${employeeId}/${attendanceDate}/${capture}-${crypto.randomUUID()}`);
  if (!prepared.convertedImage) throw new ApiError(422, "INVALID_ATTENDANCE_PHOTO", "The attendance photo is not a valid supported image");
  await context.env.DOCUMENTS.put(prepared.r2Key, prepared.body, {
    httpMetadata: { contentType: prepared.contentType },
    customMetadata: { employeeId, attendanceDate, capture },
  });
  return prepared.r2Key;
}

function punchWorkplacePolicy(settings: any, locations: EmployeeAuthorizedLocationResolution, exempt: boolean,
  rules?: ReturnType<typeof readEmployeeGeofenceRules>): EmployeeGeofenceSnapshot {
  const enabledRules = rules?.enabled ? rules : undefined;
  const radius = Number(settings?.default_radius_meters ?? locations.allowedRadiusMeters);
  return {
    validateCheckIn: Boolean(enabledRules?.validateCheckIn),
    validateCheckOut: Boolean(enabledRules?.validateCheckOut),
    outsideAction: enabledRules?.outsideAction ?? "RESTRICT",
    exempt,
    maxAccuracyMeters: Number(settings?.max_accuracy_meters ?? locations.maxAccuracyMeters),
    locations: locations.configuredLocations.filter((location) => !enabledRules || (location.locationType === "PROJECT"
      ? enabledRules.allowAssignedProjects
      : enabledRules.allowOfficeLocations && (enabledRules.officeLocationIds === null ||
        enabledRules.officeLocationIds.includes(location.officeLocationId ?? "")))).map((location) => ({
      name: location.name, type: location.locationType, projectId: location.projectId,
      officeLocationId: location.officeLocationId, latitude: location.latitude!, longitude: location.longitude!,
      radiusMeters: location.radiusMeters ?? ((location.locationType === "PROJECT" ||
        location.officeLocationId === EMPLOYEE_GEOFENCE_HEAD_OFFICE) ? enabledRules?.radiusMeters ?? radius : radius),
    })),
  };
}

function assertSelfAttendanceAllowed(locations: EmployeeAuthorizedLocationResolution) {
  if (locations.allowSelfAttendance === false) {
    throw new ApiError(403, "SELF_ATTENDANCE_DISABLED", "Employee self-attendance is disabled. Contact your attendance administrator.");
  }
}

function punchLocationPreview(context: Context<AppBindings>, workplace?: string | null, geofence?: EmployeeGeofenceResult) {
  context.header("Cache-Control", "private, no-store");
  return context.json({
    verified: true,
    statusLabel: geofence ? employeeGeofenceMessages[geofence.status] : workplace ? "Workplace verified" : "Verification passed",
    authorizedLocationName: workplace ?? geofence?.location?.name ?? null,
  });
}

async function readEmployeeLeaveBalances(db: D1Database, employeeId: string, date: string, business: boolean) {
  const leaveBalancesRes = await db.prepare(
      `SELECT lt.*, lt.id as leaveTypeId, lt.is_paid as isPaid, lt.annual_allowance AS annualAllowance,
              lt.allows_half_day AS allowsHalfDay,
              COALESCE(elb.allocated_days, lt.annual_allowance) as allocatedDays,
              COALESCE(elb.used_days, 0) as usedDays
       FROM leave_types lt
       LEFT JOIN employee_leave_balances elb ON elb.leave_type_id = lt.id AND elb.employee_id = ? AND elb.year = ?
       WHERE lt.is_active = 1
       ORDER BY lt.name ASC`,
    ).bind(employeeId, Number(date.split("-")[0])).all<any>();
  const leaveAssignments = await readLeaveAssignments(db, employeeId);
  if (business && leaveAssignments.find((assignment) => assignment.effectiveOn <= date)?.groupId === null) {
    return { balances: [], nextPolicyDate: null };
  }
  const leaveGroupId = leaveGroupOn(leaveAssignments, date);
  const grouped = leaveGroupId
    ? await readEmployeeGroupBalances(db, employeeId, leaveGroupId, date, leaveAssignments) : [];
  const carryWindow = legacyCarryAvailableOn(leaveAssignments, date);
  const leaveBalances = await Promise.all((leaveBalancesRes.results ?? []).filter((b) =>
    !b.policy_group_id && (!business || isEligibleForLeave(readLeavePolicy(b.policy_config), employeeId))
  ).map(async (balance) => {
    const unlimited = !balance.isPaid && Number(balance.annualAllowance) === 0;
    const carryOnly = Boolean(leaveGroupId && carryWindow && balance.allow_carry_forward && !unlimited);
    if (leaveGroupId && !carryOnly) return null;
    const allowance = business || carryOnly
      ? await getEmployeeLeaveAllowance(db, employeeId, balance.leaveTypeId, date, {
          annualAllowance: carryOnly ? 0 : Number(balance.annualAllowance),
          accrual: carryOnly ? "ANNUAL" : readLeavePolicy(balance.policy_config).accrual,
          allowCarryForward: Boolean(balance.allow_carry_forward), maxCarryForwardDays: Number(balance.max_carry_forward_days),
        })
      : { allocatedDays: balance.allocatedDays, accruedDays: balance.allocatedDays, usedDays: balance.usedDays, carriedDays: 0 };
    if (carryOnly && allowance.carriedDays <= allowance.usedDays) return null;
    return {
      leaveTypeId: balance.leaveTypeId, name: carryOnly ? `${balance.name} (carried balance)` : balance.name, code: balance.code,
      isPaid: Boolean(balance.isPaid), allowsHalfDay: Boolean(balance.allowsHalfDay), ...allowance,
      isUnlimited: business && !balance.isPaid && Number(balance.annualAllowance) === 0,
      remainingDays: Math.max(0, allowance.accruedDays - allowance.usedDays),
    };
  })).then((balances) => balances.filter((balance) => balance !== null));
  leaveBalances.unshift(...grouped.map(({ entry, allocatedDays, accruedDays, usedDays, carriedDays }) => ({
    leaveTypeId: entry.id, name: entry.name, code: `GROUP-${entry.id}`, isPaid: entry.isPaid, allowsHalfDay: entry.allowsHalfDay,
    allocatedDays, accruedDays, usedDays, carriedDays, isUnlimited: !entry.isPaid && entry.days === 0,
    remainingDays: Math.max(0, accruedDays - usedDays),
  })));
  const nextAssignment = leaveAssignments.filter((assignment) => assignment.effectiveOn > date).at(-1);
  return { balances: leaveBalances, nextPolicyDate: nextAssignment?.groupId ? nextAssignment.effectiveOn : null };
}

employeeAttendanceRoutes.get("/leave/my-balances", requirePlanFeature("employee_attendance_automation"), async (context) => {
  const { empRow } = await assertEmployeeSelfIdentity(context);
  if (!empRow) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "No employee profile found.");
  const date = context.req.query("date") || getKolkataTodayIso();
  parseAndValidateDate(date);
  const db = context.env.DB;
  await applyDueLeavePolicyChange(db, empRow.id, getKolkataTodayIso());
  const [balances, scheduled] = await Promise.all([
    readEmployeeLeaveBalances(db, empRow.id, date, true), readScheduledLeavePolicyChange(db, empRow.id),
  ]);
  context.header("Cache-Control", "private, no-store");
  return context.json(scheduled && date >= scheduled.date ? { balances: [], nextPolicyDate: scheduled.date } :
    { ...balances, nextPolicyDate: balances.nextPolicyDate ?? scheduled?.date ?? null });
});

employeeAttendanceRoutes.get("/my-status", async (context) => {
  const { empRow } = await assertEmployeeSelfIdentity(context);
  const now = new Date();
  const todayIso = getKolkataTodayIso(now);

  if (!empRow) {
    return context.json({
      hasEmployeeProfile: false,
      today: todayIso,
      employee: null,
      assignedShift: null,
      workplaceLocations: [],
      todayAttendance: null,
      activeAttendanceId: null,
      activeTracking: null,
      leaveBalances: [],
      recentLeaveRequests: [],
      recentHistory: [],
    });
  }

  const plan = await getActivePlan(context);
  const automated = resolveEmployeeAttendanceMode(plan) === "AUTOMATED";
  const [activeAttendance, assignedShift] = await Promise.all([
    findActiveAttendance(context.env.DB, empRow.id, todayIso, undefined, now),
    getEmployeeShift(context.env.DB, empRow.id, empRow.departmentId),
  ]);
  const snapshotShift = readShiftSnapshot(activeAttendance?.shift_snapshot)?.shift;
  const overnightWindow = await resolvePunchShift(context.env.DB, assignedShift, now, automated);
  const [activeOvertime, overtimeOrigin, regularPunch] = await Promise.all([
    automated || await hasUnifiedSalarySettlement(context.env.DB)
      ? activeOvertimeSession(context.env.DB, empRow.id, now.toISOString()) : null,
    automated && !activeAttendance ? readOvertimeOrigin(context.env.DB, empRow.id, overnightWindow, now) : null,
    activeAttendance ? null : resolveNextRegularPunch(context.env.DB, empRow.id, assignedShift, now, overnightWindow),
  ]);
  const overtimeRecord = activeOvertime
    ? await context.env.DB.prepare("SELECT * FROM employee_attendance_records WHERE id=? AND employee_id=?")
      .bind(activeOvertime.attendanceId, empRow.id).first<any>() : overtimeOrigin?.record;
  const canStartOvertime = automated && !activeAttendance && !activeOvertime && Boolean(overtimeOrigin) &&
    await hasOvertimeSessions(context.env.DB);
  const punchShift = activeAttendance ? {
    shift: snapshotShift ?? await resolveDatedShift(context.env.DB, assignedShift, activeAttendance.attendance_date),
    attendanceDate: activeAttendance.attendance_date,
  } : overtimeRecord ? {
    shift: readShiftSnapshot(overtimeRecord.shift_snapshot)?.shift ?? overnightWindow.shift,
    attendanceDate: overtimeRecord.attendance_date,
  } : regularPunch!;
  const [locationConfig, attSetRow, todayRecord, leave, recentLeavesRes, historyRes] = await Promise.all([
    resolveEmployeeAuthorizedLocations(context.env.DB, empRow.id, plan),
    context.env.DB.prepare("SELECT * FROM attendance_settings WHERE id = 'default'").first<any>(),
    activeAttendance ?? context.env.DB.prepare(
      `SELECT ear.*, ${visibleSelfAttendanceStatus} AS displayStatus FROM employee_attendance_records ear
       LEFT JOIN shifts s ON s.id = ear.shift_id WHERE ear.employee_id = ?2 AND ear.attendance_date = ?3`,
    ).bind(now.toISOString(), empRow.id, punchShift.attendanceDate).first<any>(),
    readEmployeeLeaveBalances(context.env.DB, empRow.id, todayIso, plan.features.includes("employee_attendance_automation")),
    context.env.DB.prepare(
      `SELECT lr.*, COALESCE(json_extract(lr.policy_snapshot, '$.name'), lt.name) as leaveTypeName, lt.code as leaveTypeCode
       FROM leave_requests lr
       JOIN leave_types lt ON lt.id = lr.leave_type_id
       WHERE lr.employee_id = ?
       ORDER BY lr.created_at DESC
       LIMIT 10`,
    ).bind(empRow.id).all<any>(),
    context.env.DB.prepare(
      `SELECT ear.*, s.name as shiftName, ${visibleSelfAttendanceStatus} AS displayStatus
       FROM employee_attendance_records ear
       LEFT JOIN shifts s ON s.id = ear.shift_id
       WHERE ear.employee_id = ?2
       ORDER BY ear.attendance_date DESC
       LIMIT 30`,
    ).bind(now.toISOString(), empRow.id).all<any>(),
  ]);

  let allowedIps: string[] = [];
  try {
    if (attSetRow?.allowed_ips) allowedIps = JSON.parse(attSetRow.allowed_ips);
  } catch {}

  const business = plan.features.includes("employee_attendance_automation");
  const geofenceRules = automated
    ? readEmployeeGeofenceRules(attSetRow?.geofence_rules) : undefined;
  const verification = await readEmployeePunchVerification(context.env.DB, attSetRow, automated, empRow.id);
  const checkoutAutomated = activeAttendance ? getSessionAttendanceMode(plan, activeAttendance, automated ? "AUTOMATED" : "MANUAL") === "AUTOMATED" : automated;
  const checkoutVerification = checkoutAutomated === automated ? verification
    : await readEmployeePunchVerification(context.env.DB, attSetRow, checkoutAutomated, empRow.id);
  const geofenceCheckInEnabled = Boolean(geofenceRules?.enabled && geofenceRules.validateCheckIn && !verification.geofenceExempt);
  const geofenceCheckOut = readShiftSnapshot(activeAttendance?.shift_snapshot)?.geofence;
  const reports = todayRecord && plan.features.includes("employee_attendance_automation")
    ? await getEmployeePunctualityReports(context.env.DB, todayRecord.attendance_date, todayRecord.attendance_date, empRow.id)
    : null;

  const overtimeVerification = activeOvertime && !automated
    ? await readEmployeePunchVerification(context.env.DB,attSetRow,true,empRow.id) : verification;
  const overtimeGeofence = activeOvertime && !automated ? readEmployeeGeofenceRules(attSetRow?.geofence_rules) : geofenceRules;
  const salaryDateProtected = automated && !activeAttendance && await hasSalaryDateOwnership(context.env.DB) &&
    !await context.env.DB.prepare(`SELECT ${businessSalaryDateAvailable("?1", "?2")} AND ${salaryDateNotFrozen("?1","?2")} AS allowed`)
      .bind(empRow.id, punchShift.attendanceDate).first<number>("allowed");
  const period = parseAndValidateDate(punchShift.attendanceDate);
  const canCheckIn = automated && !activeAttendance && !overtimeRecord && !regularPunchAlreadyRecorded(todayRecord) &&
    !salaryDateProtected && locationConfig.allowSelfAttendance !== false && empRow.employmentStatus === "ACTIVE" &&
    Number(empRow.userActive) === 1 &&
    !(await isEmployeePayrollLocked(context.env.DB, empRow.id, period.year, period.month)).locked;
  const nextAction = activeOvertime ? "STOP_OT" : activeAttendance ? "CHECK_OUT" :
    canStartOvertime ? "START_OT" : canCheckIn ? "CHECK_IN" : null;
  const midnight = Date.parse(`${todayIso}T00:00:00+05:30`) + 86_400_000;
  const overnightEnd = getEmployeeShiftWindow(overnightWindow.attendanceDate, overnightWindow.shift).endsAt;
  const snapshotEnd = overtimeOrigin && overtimeWindowEnd(overtimeOrigin.record.attendance_date,
    readShiftSnapshot(overtimeOrigin.record.shift_snapshot)?.shift ?? overnightWindow.shift);
  const refreshAt = Math.min(...[midnight, overnightEnd, activeOvertime ? Date.parse(activeOvertime.authorizedUntil) : 0,
    snapshotEnd || 0, overtimeOrigin?.nextStart ?? Infinity, Number(activeAttendance?.checkout_deadline ?? 0) * 1000]
    .filter(boundary => boundary > now.getTime()));
  return context.json({
    hasEmployeeProfile: true,
    today: todayIso,
    employee: {
      id: empRow.id,
      fullName: empRow.fullName,
      employeeCode: empRow.employeeCode,
      designation: empRow.designation,
      departmentId: empRow.departmentId,
      departmentName: empRow.departmentName,
    },
    activeOvertimeId: activeOvertime?.id ?? null,
    canStartOvertime,
    ...(automated && { salaryDateProtected, nextAction, refreshAt: new Date(refreshAt).toISOString() }),
    ...((activeOvertime || canStartOvertime) && { overtimeCaptureRequirements: employeePunchCaptureRequirements(overtimeVerification, overtimeVerification,
      geofenceCheckInEnabled, Boolean(overtimeGeofence?.enabled && overtimeGeofence.validateCheckOut && !overtimeVerification.geofenceExempt)) }),
    assignedShift: punchShift.shift,
    activeAttendanceId: activeAttendance?.id ?? null,
    locationConfig,
    settings: {
      verificationMode: verification.verificationMode,
      allowedIps,
      defaultRadiusMeters: Number(attSetRow?.default_radius_meters ?? locationConfig.allowedRadiusMeters),
      maxAccuracyMeters: Number(attSetRow?.max_accuracy_meters ?? locationConfig.maxAccuracyMeters),
      trackingIntervalSeconds: Number(attSetRow?.tracking_interval_seconds ?? 300),
      trackingEnabled: false,
    },
    geofenceCheckInEnabled,
    ...((automated || checkoutAutomated) && { captureRequirements: employeePunchCaptureRequirements(verification,
      checkoutVerification, geofenceCheckInEnabled, Boolean(geofenceCheckOut?.validateCheckOut &&
        !geofenceCheckOut.exempt && !checkoutVerification.geofenceExempt)) }),
    todayAttendance: todayRecord ? {
      id: todayRecord.id,
      geofence: business ? readAttendanceJson<EmployeeGeofenceResults>(todayRecord.geofence_results) : undefined,
      attendanceDate: todayRecord.attendance_date,
      status: todayRecord.displayStatus ?? todayRecord.status,
      checkInTime: todayRecord.check_in_time,
      checkOutTime: todayRecord.check_out_time,
      totalWorkingMinutes: Number(todayRecord.total_working_minutes ?? 0),
      isLateCheckIn: Boolean(todayRecord.is_late_check_in),
      lateMinutes: Number(todayRecord.late_minutes ?? 0),
      isEarlyCheckout: Boolean(todayRecord.is_early_checkout),
      earlyMinutes: Number(todayRecord.early_minutes ?? 0),
      punctuality: reports?.get(todayRecord.id),
      overtimeMinutes: Number(todayRecord.overtime_minutes ?? 0),
      overtime: plan.features.includes("employee_attendance_automation") ? formatStoredEmployeeOvertime(todayRecord) : undefined,
      remarks: todayRecord.remarks,
      attendanceSource: todayRecord.attendance_source,
      approvedLeave: business ? readAttendanceJson<EmployeeApprovedLeave>(todayRecord.approved_leave) : undefined,
      calendarDay: business ? readShiftSnapshot(todayRecord.shift_snapshot)?.calendarDay : undefined,
      holidayWorkMinutes: business ? todayRecord.holiday_work_minutes : undefined,
      weeklyOffWorkMinutes: business ? todayRecord.weekly_off_work_minutes : undefined,
    } : null,
    activeTracking: null,
    leaveBalances: leave.balances,
    recentLeaveRequests: recentLeavesRes.results ?? [],
    recentHistory: (historyRes.results ?? []).map(({ geofence_results, shift_snapshot, displayStatus, ...record }) => ({
      ...record,
      status: displayStatus ?? record.status,
      shift_snapshot,
      geofence: business ? readAttendanceJson<EmployeeGeofenceResults>(geofence_results) : undefined,
    })),
  });
});

async function checkInEmployee(context: Context<AppBindings>, preview = false) {
  const { user, empRow } = await assertEmployeeSelfIdentity(context);
  if (!empRow) {
    throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "No employee profile linked to current account.");
  }
  if (Number(empRow.userActive) !== 1 || empRow.employmentStatus !== "ACTIVE") {
    throw new ApiError(403, "ACCOUNT_INACTIVE", "Your employee account is inactive.");
  }

  const now = new Date();
  const todayIso = getKolkataTodayIso(now);
  const nowIso = now.toISOString();
  const legacyClientIp = extractClientIp(context);
  const planInfo = await getActivePlan(context);
  const isStandardEmployee = planInfo.plan === "STANDARD" && !planInfo.developmentAttendanceMode && user.role === "EMPLOYEE";
  const active = await findActiveAttendance(context.env.DB, empRow.id, todayIso);
  if (active) {
    if (preview) throw new ApiError(409, "ALREADY_CHECKED_IN", "You are already checked in.");
    return context.json({ success: true, alreadyActive: true, record: active, message: "You are already checked in." });
  }
  if (resolveEmployeeAttendanceMode(planInfo) === "AUTOMATED" && await activeOvertimeSession(context.env.DB, empRow.id, nowIso)) {
    throw new ApiError(409, "OVERTIME_SESSION_ACTIVE", "Stop overtime before checking in.");
  }
  const capture = await parseAttendanceCapture(context, employeeCheckInSchema);
  const input = capture.input;
  if (isStandardEmployee && (!hasValidGpsCoordinates(input.latitude, input.longitude) || (!preview && !capture.photo && !input.photoReference))) {
    throw new ApiError(422, "ATTENDANCE_CAPTURE_REQUIRED", "Current location and a camera photo are required to check in.");
  }

  const [attSettings, assignedShift] = await Promise.all([
    context.env.DB.prepare("SELECT * FROM attendance_settings WHERE id = 'default'").first<any>(),
    getEmployeeShift(context.env.DB, empRow.id, empRow.departmentId),
  ]);
  const sharedPolicies = planInfo.features.includes("employee_attendance_automation");
  const regularWindow = await resolvePunchShift(context.env.DB, assignedShift, now, sharedPolicies);
  const { shift: assignedPunchShift, attendanceDate } = sharedPolicies
    ? await resolveNextRegularPunch(context.env.DB, empRow.id, assignedShift, now, regularWindow) : regularWindow;
  const [existingRecord, holidays] = await Promise.all([
    context.env.DB.prepare(
      "SELECT * FROM employee_attendance_records WHERE employee_id = ? AND attendance_date = ?",
    ).bind(empRow.id, attendanceDate).first<any>(),
    readEmployeeHolidayCalendar(context.env.DB, attendanceDate, attendanceDate, empRow.id),
  ]);
  const savedSchedule = readShiftSnapshot(existingRecord?.shift_snapshot);
  const attendanceMode = resolveEmployeeAttendanceMode(planInfo,
    existingRecord?.check_in_time ? existingRecord.check_in_mode : undefined);
  const automated = attendanceMode === "AUTOMATED";
  const locationConfig = await resolveEmployeeAuthorizedLocations(context.env.DB, empRow.id, planInfo, attendanceMode);
  const keepManualSchedule = sharedPolicies && attendanceMode === "MANUAL" && Boolean(savedSchedule?.manualSchedule);
  const shift: EmployeeShift = automated ? { ...assignedPunchShift, attendanceCalculationBasis: "SHIFT_DURATION" }
    : keepManualSchedule && savedSchedule ? savedSchedule.shift : assignedPunchShift;
  const punctualityRules = automated ? readEmployeePunctualityRules(attSettings?.punctuality_rules) : undefined;
  const [overtimePolicy, workingHours] = keepManualSchedule
    ? [savedSchedule?.overtimePolicy, savedSchedule?.workingHours]
    : sharedPolicies ? await Promise.all([
      readAssignedOvertimePolicy(context.env.DB, empRow.id, attendanceDate),
      snapshotEmployeeWorkingHours(context.env.DB, empRow.id, attendanceDate, shift),
    ]) : [undefined, undefined];
  const overtimeSessionWorkflow = automated && await hasOvertimeSessions(context.env.DB);
  const configuredOvertime = automated && !overtimePolicy && !overtimeSessionWorkflow ? readOvertimeRules(attSettings?.overtime_rules) : undefined;
  const overtimeRules = configuredOvertime ? employeeOvertimeSnapshotSchema.parse({
    ...configuredOvertime,
    employeeEligible: configuredOvertime.eligibility === "ALL_EMPLOYEES" ||
      (configuredOvertime.eligibility === "SHIFT_ENABLED" && Boolean(shift.overtimeEnabled)) ||
      (configuredOvertime.eligibility === "SELECTED_EMPLOYEES" && configuredOvertime.employeeIds.includes(empRow.id)),
  }) : undefined;
  const holiday = holidays.forEmployee(empRow.id, automated).get(attendanceDate);
  const calendarDay = (keepManualSchedule ? savedSchedule?.calendarDay : undefined) ??
    (sharedPolicies || holiday ? classifyEmployeeDay(attendanceDate, shift, holiday) : undefined);
  const approvedLeave = readAttendanceJson<EmployeeApprovedLeave>(existingRecord?.approved_leave);

  if (existingRecord) {
    if (readShiftSnapshot(existingRecord.shift_snapshot)?.manualOvertime !== undefined) {
      throw new ApiError(409, "ATTENDANCE_ALREADY_MARKED", "Attendance for this date has already been recorded by a manager.");
    }
    if (!automated && existingRecord.check_in_time && !existingRecord.checkout_expired_at && !existingRecord.check_out_time &&
        existingRecord.status !== "MISSING_CHECKOUT") {
      if (preview) throw new ApiError(409, "ALREADY_CHECKED_IN", "You are already checked in.");
      return context.json({ success: true, alreadyActive: true, record: existingRecord, message: "You are already checked in." });
    }
    if (regularPunchAlreadyRecorded(existingRecord)) {
      throw new ApiError(409, "ALREADY_CHECKED_IN", "You have already completed attendance for this shift.");
    }
  }

  if (automated) {
    await assertBusinessSalaryDate(context.env.DB, empRow.id, attendanceDate);
    if (await hasUnifiedSalarySettlement(context.env.DB) && !await context.env.DB.prepare(
      `SELECT ${salaryDateNotFrozen("?1","?2")} AS editable`,
    ).bind(empRow.id,attendanceDate).first<number>("editable")) {
      throw new ApiError(409, "ATTENDANCE_LOCKED", "Salary settlement protects this attendance date.");
    }
  }
  const governedPeriod = parseAndValidateDate(attendanceDate);
  const payrollLock = await isEmployeePayrollLocked(context.env.DB, empRow.id, governedPeriod.year, governedPeriod.month);
  if (payrollLock.locked) throw new ApiError(400, "ATTENDANCE_LOCKED", `Cannot check in: payroll is already ${payrollLock.status}.`);

  const verification = await readEmployeePunchVerification(context.env.DB, attSettings, automated, empRow.id);
  const { verificationMode } = verification;
  if (automated) assertSelfAttendanceAllowed(locationConfig);
  if (!preview && verification.selfieRequired && !capture.photo && !input.photoReference) {
    throw new ApiError(422, "ATTENDANCE_SELFIE_REQUIRED", "Take a selfie to check in.");
  }

  const clientIp = automated ? trustedPunchIp(context.req.raw) : legacyClientIp;
  const geofenceRules = automated ? readEmployeeGeofenceRules(attSettings?.geofence_rules) : undefined;
  const workplace = punchWorkplacePolicy(attSettings, locationConfig, verification.geofenceExempt, geofenceRules);
  const allowedRadius = Number(attSettings?.default_radius_meters ?? locationConfig.allowedRadiusMeters);
  const maxAccuracy = workplace.maxAccuracyMeters;
  const geofence = geofenceRules?.enabled && !verification.liveTracking ? workplace : undefined;
  let checkInGeofence: EmployeeGeofenceResult | undefined;
  let verifiedLocation: { name: string; locationType: string; projectId: string | null } | undefined;
  let minDistanceMeters: number | null = null;

  if (automated && !isStandardEmployee) {
    const result = verifyEmployeePunch(verification, input, isApprovedPunchIp(clientIp, attSettings?.allowed_ips),
      workplace, geofence?.validateCheckIn ? geofence : undefined);
    if (result.blocked && geofence) {
      if (!preview) await recordBlockedGeofenceAttempt(context.env.DB, empRow.id, user.id, attendanceDate,
        { stage: "checkIn", at: nowIso, result: result.blocked }, geofence);
      const denial = geofenceDenial(result.blocked);
      throw new ApiError(denial.status, denial.code, employeeGeofenceMessages[result.blocked.status], { geofence: result.blocked });
    }
    checkInGeofence = result.geofence;
    const match = result.workplace?.location;
    if (match) verifiedLocation = { ...match, locationType: match.type };
    minDistanceMeters = result.workplace?.distanceMeters ?? null;
  } else if (!isStandardEmployee) {
    let allowedIps: string[] = [];
    try { allowedIps = JSON.parse(attSettings?.allowed_ips ?? "[]"); } catch {}
    const isIpVerified = isClientIpAllowed(legacyClientIp, allowedIps);
    let isGpsVerified = false;
    const hasGps = hasValidGpsCoordinates(input.latitude, input.longitude);
    if (hasGps && (input.accuracy == null || input.accuracy <= maxAccuracy)) {
      for (const loc of locationConfig.configuredLocations) {
        const distance = calculateHaversineDistanceMeters(input.latitude!, input.longitude!, loc.latitude!, loc.longitude!);
        if (minDistanceMeters === null || distance < minDistanceMeters) minDistanceMeters = distance;
        if (distance <= (loc.radiusMeters ?? allowedRadius)) {
          isGpsVerified = true;
          verifiedLocation = loc;
          break;
        }
      }
    }
    if (verificationMode === "GPS") {
      if (!hasGps) {
        throw new ApiError(422, "GPS_REQUIRED", "GPS coordinates are required to check in.");
      }
      if (input.accuracy && input.accuracy > maxAccuracy) {
        throw new ApiError(422, "INSUFFICIENT_GPS_ACCURACY", `GPS accuracy is too low (${Math.round(input.accuracy)}m). Max allowed is ${maxAccuracy}m.`);
      }
      if (!isGpsVerified) {
        throw new ApiError(403, "OUTSIDE_WORKPLACE", `You are outside approved workplace locations (${minDistanceMeters !== null ? Math.round(minDistanceMeters) + "m away" : "location not verified"}).`);
      }
    } else if (verificationMode === "IP") {
      if (!isIpVerified) {
        throw new ApiError(403, "UNAPPROVED_IP", `Your IP address (${legacyClientIp}) is not on the approved workplace network.`);
      }
    } else if (verificationMode === "GPS_AND_IP") {
      if (!isIpVerified) {
        throw new ApiError(403, "UNAPPROVED_IP", `Your IP address (${legacyClientIp}) is not approved.`);
      }
      if (!isGpsVerified) {
        throw new ApiError(403, "OUTSIDE_WORKPLACE", "GPS verification failed. You must be at an approved workplace location.");
      }
    } else if (verificationMode === "GPS_OR_IP") {
      if (!isGpsVerified && !isIpVerified) {
        throw new ApiError(403, "VERIFICATION_FAILED", "Verification failed. Connect to approved office Wi-Fi or check in within workplace GPS radius.");
      }
    }
  }

  if (preview) return punchLocationPreview(context, verifiedLocation?.name, checkInGeofence);

  const punctualityPolicies = automated && calendarDay?.kind === "WORKDAY" && !approvedLeave
    ? await snapshotEmployeePunctualityPolicies(context.env.DB, empRow.id, attendanceDate, now.getTime(), shift, workingHours)
    : undefined;
  const shiftCalc = calculateShiftAttendance({
    checkInTime: nowIso,
    shift,
    attendanceDateIso: attendanceDate,
    workingHours,
    punctualityRules: automated && (calendarDay?.kind !== "WORKDAY" || approvedLeave)
      ? DEFAULT_EMPLOYEE_PUNCTUALITY_RULES
      : resolvePunchPunctualityRules(punctualityRules, shift, punctualityPolicies),
  });

  const recordId = existingRecord?.id || crypto.randomUUID();
  const remarks = input.remarks ? input.remarks.trim() : (shiftCalc.isLate ? `Late arrival (${shiftCalc.lateMinutes}m)` : "");
  const expectedCheckInPrefix = `attendance/${empRow.id}/${attendanceDate}/check-in-`;
  if (input.photoReference && !input.photoReference.startsWith(expectedCheckInPrefix)) {
    throw new ApiError(422, "INVALID_ATTENDANCE_PHOTO", "The check-in photo reference is invalid.");
  }
  if (input.photoReference && !(await context.env.DOCUMENTS.get(input.photoReference))) {
    throw new ApiError(422, "INVALID_ATTENDANCE_PHOTO", "The uploaded check-in photo could not be found.");
  }
  const checkInPhotoKey = capture.photo
    ? await storeAttendancePhoto(context, empRow.id, attendanceDate, "check-in", capture.photo)
    : input.photoReference ?? null;

  const checkInStatus = attendanceMode === "AUTOMATED" ? "ON_WORKING" : "UNMARKED";

  const checkedIn = await context.env.DB.prepare(
    `INSERT INTO employee_attendance_records (
      id, employee_id, attendance_date, status, overtime_minutes, overtime_multiplier,
      remarks, marked_by, attendance_source, gps_latitude, gps_longitude, gps_accuracy_meters,
      authorized_location_type, authorized_project_id, authorized_location_name,
      distance_meters, gps_verified_at, verification_status,
      check_in_time, check_in_mode, check_in_ip, check_in_latitude, check_in_longitude,
      is_late_check_in, late_minutes, shift_id, shift_snapshot,
      check_in_photo_r2_key, check_in_address, geofence_results, updated_at
    ) SELECT
      ?, ?, ?, ?, 0, 'NONE',
      ?, ?, 'EMPLOYEE_PORTAL', ?, ?, ?,
      ?, ?, ?,
      ?, ?, 'VERIFIED',
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, CURRENT_TIMESTAMP
    WHERE NOT EXISTS (
      SELECT 1 FROM payroll_entries
      WHERE employee_id = ? AND year = ? AND month = ?
        AND status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')
    )
    ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
      status = CASE
        WHEN excluded.check_in_mode = 'AUTOMATED' AND json_extract(approved_leave, '$.units') = 0.5
             AND NOT COALESCE(${manualAttendanceOverride}, 0) THEN 'ON_WORKING'
        WHEN ${protectedAttendanceDecision} THEN status
        ELSE ?
      END,
      check_in_time = excluded.check_in_time,
      check_in_mode = excluded.check_in_mode,
      check_in_ip = excluded.check_in_ip,
      check_in_latitude = excluded.check_in_latitude,
      check_in_longitude = excluded.check_in_longitude,
      gps_latitude = excluded.gps_latitude,
      gps_longitude = excluded.gps_longitude,
      gps_accuracy_meters = excluded.gps_accuracy_meters,
      authorized_location_type = CASE WHEN excluded.geofence_results IS NOT NULL
        THEN excluded.authorized_location_type ELSE employee_attendance_records.authorized_location_type END,
      authorized_project_id = CASE WHEN excluded.geofence_results IS NOT NULL
        THEN excluded.authorized_project_id ELSE employee_attendance_records.authorized_project_id END,
      authorized_location_name = excluded.authorized_location_name,
      distance_meters = excluded.distance_meters,
      is_late_check_in = excluded.is_late_check_in,
      late_minutes = excluded.late_minutes,
      shift_id = excluded.shift_id,
      shift_snapshot = CASE WHEN json_valid(employee_attendance_records.shift_snapshot)
        THEN json_patch(excluded.shift_snapshot, json_object(
          'dailyFines', json_extract(employee_attendance_records.shift_snapshot, '$.dailyFines'),
          'dailyStatusOverride', json_extract(employee_attendance_records.shift_snapshot, '$.dailyStatusOverride'),
          'originalPunches', json_extract(employee_attendance_records.shift_snapshot, '$.originalPunches')))
        ELSE excluded.shift_snapshot END,
      check_in_photo_r2_key = excluded.check_in_photo_r2_key,
      check_in_address = excluded.check_in_address,
      geofence_results = excluded.geofence_results,
      updated_at = CURRENT_TIMESTAMP
    WHERE employee_attendance_records.check_in_time IS NULL
      AND employee_attendance_records.check_out_time IS NULL
      AND employee_attendance_records.shift_snapshot IS ?
      AND employee_attendance_records.check_in_mode IS ?
    RETURNING status`,
  )
    .bind(
      recordId,
      empRow.id,
      attendanceDate,
      checkInStatus,
      remarks,
      user.id,
      input.latitude ?? null,
      input.longitude ?? null,
      input.accuracy ?? null,
      (isStandardEmployee || verification.liveTracking) ? "CAPTURED" : verifiedLocation?.locationType ?? "OFFICE",
      verifiedLocation?.projectId ?? null,
      (isStandardEmployee || verification.liveTracking) ? capture.address || "Captured location" : verifiedLocation?.name ?? "Workplace Location",
      minDistanceMeters,
      nowIso,
      nowIso,
      attendanceMode,
      clientIp,
      input.latitude ?? null,
      input.longitude ?? null,
      shiftCalc.isLate ? 1 : 0,
      shiftCalc.lateMinutes,
      shift.id,
      keepManualSchedule ? existingRecord.shift_snapshot : JSON.stringify({ ...shift, punctualityRules, overtimeRules, overtimePolicy, workingHoursPolicy: workingHours, calendarDay, geofence,
        ...(overtimeSessionWorkflow && { overtimeSessionWorkflow }),
        ...(!automated && sharedPolicies && { manualSchedule: { scheduledMinutes: scheduledMinutesForShift(shift, attendanceDate, workingHours) } }),
        ...punctualityPolicies }),
      checkInPhotoKey,
      capture.address || input.address || null,
      checkInGeofence ? JSON.stringify({ checkIn: checkInGeofence }) : null,
      empRow.id,
      governedPeriod.year,
      governedPeriod.month,
      checkInStatus,
      existingRecord?.shift_snapshot ?? null,
      existingRecord?.check_in_mode ?? null,
    )
    .first<{ status: string }>().catch(async (error: unknown) => {
      if (error instanceof Error && error.message.includes("OVERTIME_SESSION_CONFLICT")) {
        if (capture.photo && checkInPhotoKey) {
          try { await context.env.DOCUMENTS.delete(checkInPhotoKey); } catch {}
        }
        throw new ApiError(409, "OVERTIME_SESSION_ACTIVE", "Stop overtime before checking in.");
      }
      throw error;
    });

  if (!checkedIn) {
    if (capture.photo && checkInPhotoKey) {
      try { await context.env.DOCUMENTS.delete(checkInPhotoKey); } catch {}
    }
    const record = await findActiveAttendance(context.env.DB, empRow.id, todayIso);
    if (record) {
      return context.json({ success: true, alreadyActive: true, record, message: "You are already checked in." });
    }
    const lock = await isEmployeePayrollLocked(context.env.DB, empRow.id, governedPeriod.year, governedPeriod.month);
    if (lock.locked) throw new ApiError(400, "ATTENDANCE_LOCKED", `Cannot check in: payroll is already ${lock.status}.`);
    throw new ApiError(409, "ALREADY_CHECKED_IN", "You have already completed attendance for today.");
  }
  const status = checkedIn.status;

  return context.json({
    success: true,
    status,
    checkInTime: nowIso,
    shift,
    isLate: shiftCalc.isLate,
    lateMinutes: shiftCalc.lateMinutes,
    trackingSession: null,
    ...(automated && { trackingEligible: verification.liveTracking }),
    attendance: {
      id: recordId,
      attendanceDate,
      status,
      checkInTime: nowIso,
      authorizedLocationName: (isStandardEmployee || verification.liveTracking) ? capture.address || "Captured location" : verifiedLocation?.name ?? "Workplace Location",
      authorizedLocationType: (isStandardEmployee || verification.liveTracking) ? "CAPTURED" : verifiedLocation?.locationType ?? "OFFICE",
      distanceMeters: minDistanceMeters,
      allowedRadiusMeters: allowedRadius,
      verificationStatus: "VERIFIED",
    },
    geofence: checkInGeofence,
    message: checkInGeofence && checkInGeofence.status !== "INSIDE" && checkInGeofence.status !== "EXEMPT"
      ? `Checked in. ${employeeGeofenceMessages[checkInGeofence.status]}` : attendanceMode === "MANUAL"
      ? "Checked in successfully."
      : (shiftCalc.isLate
          ? `Checked in (Late by ${shiftCalc.lateMinutes} mins). Status: On Working.`
          : "Checked in successfully. Status: On Working."),
  });
}

employeeAttendanceRoutes.post("/check-in", (context) => checkInEmployee(context));

async function checkOutEmployee(context: Context<AppBindings>, preview = false) {
  const { user, empRow } = await assertEmployeeSelfIdentity(context);
  if (!empRow) {
    throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "No employee profile found.");
  }

  const now = new Date();
  const todayIso = getKolkataTodayIso(now);
  const nowIso = now.toISOString();
  const legacyClientIp = extractClientIp(context);
  const planInfo = await getActivePlan(context);
  const standardEmployee = planInfo.plan === "STANDARD" && !planInfo.developmentAttendanceMode && user.role === "EMPLOYEE";
  const capture = await parseAttendanceCapture(context, employeeCheckOutSchema);
  const input = capture.input;
  const attendanceId = "attendanceId" in input && typeof input.attendanceId === "string" ? input.attendanceId : undefined;
  const alreadyCheckedOut = (record: Parameters<typeof formatStoredEmployeeOvertime>[0]) => context.json({
    success: true, alreadyCheckedOut: true, record,
    overtime: planInfo.features.includes("employee_attendance_automation") ? formatStoredEmployeeOvertime(record) : undefined,
    message: "You have already checked out.",
  });
  const record = await findActiveAttendance(context.env.DB, empRow.id, todayIso, attendanceId, now);
  if (!record) {
    const completed = await context.env.DB.prepare(
      `SELECT * FROM employee_attendance_records
       WHERE employee_id = ?1 AND check_in_time IS NOT NULL AND check_out_time IS NOT NULL
         AND ((?2 IS NOT NULL AND id = ?2)
           OR (?2 IS NULL AND date(check_out_time, '+330 minutes') = ?3))
       ORDER BY check_out_time DESC LIMIT 1`,
    ).bind(empRow.id, attendanceId ?? null, todayIso).first<Parameters<typeof formatStoredEmployeeOvertime>[0]>();
    if (completed && !preview) return alreadyCheckedOut(completed);
    throw new ApiError(400, "NOT_CHECKED_IN", "There is no active check-in to check out.");
  }
  const isStandardEmployee = standardEmployee && record.check_in_mode !== "AUTOMATED";
  if (isStandardEmployee && (!hasValidGpsCoordinates(input.latitude, input.longitude) || (!preview && !capture.photo && !input.photoReference))) {
    throw new ApiError(422, "ATTENDANCE_CAPTURE_REQUIRED", "Current location and a camera photo are required to check out.");
  }

  const snapshot = readShiftSnapshot(record.shift_snapshot);
  const attendanceDate = record.attendance_date;
  const shift = snapshot?.shift ?? await resolveDatedShift(context.env.DB,
    await getEmployeeShift(context.env.DB, empRow.id, empRow.departmentId), attendanceDate);
  const { year, month } = parseAndValidateDate(attendanceDate);
  const [settings, payrollLock] = await Promise.all([
    planInfo.valid && (planInfo.features.includes("employee_attendance_automation") || record.check_in_mode === "AUTOMATED")
      ? context.env.DB.prepare("SELECT * FROM attendance_settings WHERE id = 'default'").first<any>() : null,
    isEmployeePayrollLocked(context.env.DB, empRow.id, year, month),
  ]);
  if (payrollLock.locked) {
    throw new ApiError(400, "ATTENDANCE_LOCKED", `Cannot check out: payroll is already ${payrollLock.status}.`);
  }
  const currentMode = resolveEmployeeAttendanceMode(planInfo);
  const isAutomated = getSessionAttendanceMode(planInfo, record, currentMode) === "AUTOMATED";
  const verification = await readEmployeePunchVerification(context.env.DB, settings, isAutomated, empRow.id);
  const clientIp = isAutomated ? trustedPunchIp(context.req.raw) : legacyClientIp;
  let checkOutGeofence: EmployeeGeofenceResult | undefined;
  if (isAutomated && !isStandardEmployee) {
    const locations = await resolveEmployeeAuthorizedLocations(context.env.DB, empRow.id, planInfo, "AUTOMATED");
    assertSelfAttendanceAllowed(locations);
    if (!preview && verification.selfieRequired && !capture.photo && !input.photoReference) {
      throw new ApiError(422, "ATTENDANCE_SELFIE_REQUIRED", "Take a selfie to check out.");
    }
    const workplace = punchWorkplacePolicy(settings, locations, verification.geofenceExempt, readEmployeeGeofenceRules(settings?.geofence_rules));
    const frozen = snapshot?.geofence;
    const geofence = !verification.liveTracking && frozen?.validateCheckOut
      ? { ...frozen, exempt: frozen.exempt || verification.geofenceExempt } : undefined;
    const result = verifyEmployeePunch(verification, input, isApprovedPunchIp(clientIp, settings?.allowed_ips), workplace, geofence);
    if (result.blocked && geofence) {
      if (!preview) await recordBlockedGeofenceAttempt(context.env.DB, empRow.id, user.id, attendanceDate,
        { stage: "checkOut", at: nowIso, result: result.blocked }, geofence);
      const denial = geofenceDenial(result.blocked);
      throw new ApiError(denial.status, denial.code, employeeGeofenceMessages[result.blocked.status], { geofence: result.blocked });
    }
    checkOutGeofence = result.geofence;
    if (preview) return punchLocationPreview(context, result.workplace?.location?.name, result.geofence);
  } else if (!preview && (await readEmployeePunchVerification(context.env.DB, settings, currentMode === "AUTOMATED", empRow.id)).selfieRequired &&
      !capture.photo && !input.photoReference) {
    throw new ApiError(422, "ATTENDANCE_SELFIE_REQUIRED", "Take a selfie to check out.");
  }
  if (preview) return punchLocationPreview(context);

  const calendarDay = isAutomated || snapshot?.manualSchedule || snapshot?.calendarDay?.kind === "HOLIDAY" ? snapshot?.calendarDay : undefined;
  const nonWorkingDay = calendarDay?.kind === "HOLIDAY" || calendarDay?.kind === "WEEKLY_OFF";
  const savedLeave = readAttendanceJson<EmployeeApprovedLeave>(record.approved_leave);
  const approvedLeave = isAutomated || calendarDay?.kind === "HOLIDAY" || savedLeave?.units === 0.5 ? savedLeave : undefined;
  const punctualityRules = nonWorkingDay || approvedLeave ? DEFAULT_EMPLOYEE_PUNCTUALITY_RULES
    : isAutomated ? resolvePunchPunctualityRules(snapshot?.punctualityRules, shift, snapshot ?? undefined)
      : snapshot?.punctualityRules && DEFAULT_EMPLOYEE_PUNCTUALITY_RULES;
  const workingHours = isAutomated || snapshot?.manualSchedule ? snapshot?.workingHours : undefined;
  const calc = calculateShiftAttendance({
    workingHours,
    checkInTime: record.check_in_time,
    checkOutTime: nowIso,
    shift,
    attendanceDateIso: attendanceDate,
    punctualityRules,
  });

  const sessionWorkflow = isAutomated && snapshot?.overtimeSessionWorkflow === true;
  const overtimeRules = isAutomated && !sessionWorkflow ? snapshot?.overtimeRules : undefined;
  const overtimePolicy = isAutomated ? snapshot?.overtimePolicy : undefined;
  const dayType = calendarDay?.kind ?? "WORKDAY";
  const statutoryMinutes = sessionWorkflow && !overtimePolicy ? dayType === "WORKDAY"
    ? Math.max(0, calc.totalWorkingMinutes - 480, await weeklyOvertimeReviewMinutes(context.env.DB, empRow.id, attendanceDate, calc.totalWorkingMinutes))
    : calc.totalWorkingMinutes : 0;
  const statutory = statutoryMinutes > 0
    ? evaluateOvertimeDuration(manualStatutoryOvertime, dayType, 0, statutoryMinutes, true) : undefined;
  const policyOvertime = overtimePolicy ? await calculateAssignedOvertime(context.env.DB, {
    employeeId: empRow.id, date: attendanceDate, checkIn: record.check_in_time, checkOut: nowIso,
    shift, workingHours, netMinutes: calc.totalWorkingMinutes, dayType, policy: overtimePolicy, sessionWorkflow,
    requiresEntitlementReview: Boolean(approvedLeave) ||
      (calendarDay?.kind === "HOLIDAY" && classifyEmployeeDay(attendanceDate, shift).kind === "WEEKLY_OFF"),
  }) : statutory;
  const overtime = policyOvertime ?? (overtimeRules ? calculateEmployeeOvertime({
    attendanceDate,
    checkInTime: record.check_in_time,
    checkOutTime: nowIso,
    totalWorkingMinutes: calc.totalWorkingMinutes,
    shift,
    rules: overtimeRules,
    workingHours,
    isNonWorkingDay: nonWorkingDay,
  }) : undefined);
  // Governed overtime is tracked separately from the legacy, payroll-facing fields.
  const overtimeMinutes = isAutomated && !sessionWorkflow && !overtimeRules && !overtimePolicy && !nonWorkingDay && !approvedLeave ? calc.overtimeMinutes : 0;
  const otMultiplier = overtimeMinutes >= 240 ? "FULL_DAY" : overtimeMinutes >= 120 ? "HALF_DAY" : "NONE";
  const calculatedStatus = approvedLeave
    ? approvedLeaveStatus(approvedLeave, attendanceDate, isAutomated || calendarDay?.kind === "HOLIDAY" ? shift : undefined,
        record.check_in_time, nowIso, calc.totalWorkingMinutes, workingHours)
    : nonWorkingDay
      ? calendarDay.kind
      : isAutomated ? (calc.status === "INSUFFICIENT_HOURS" ? "ABSENT" : calc.status) : "UNMARKED";
  const expectedCheckOutPrefix = `attendance/${empRow.id}/${attendanceDate}/check-out-`;
  if (input.photoReference && !input.photoReference.startsWith(expectedCheckOutPrefix)) {
    throw new ApiError(422, "INVALID_ATTENDANCE_PHOTO", "The check-out photo reference is invalid.");
  }
  if (input.photoReference && !(await context.env.DOCUMENTS.get(input.photoReference))) {
    throw new ApiError(422, "INVALID_ATTENDANCE_PHOTO", "The uploaded check-out photo could not be found.");
  }
  const checkOutPhotoKey = capture.photo
    ? await storeAttendancePhoto(context, empRow.id, attendanceDate, "check-out", capture.photo)
    : input.photoReference ?? null;

  const policyResult = policyOvertime ? JSON.stringify({
    overtimePolicyResult: policyOvertime.policyResult, ...(statutory && { overtimePolicy: manualStatutoryOvertime }),
  }) : null;
  // Closing an existing punch records attendance evidence. Standard salary ownership
  // still prevents payroll synchronization and settlement for that month.
  const checkedOut = await context.env.DB.prepare(
    `UPDATE employee_attendance_records AS ear SET
      check_out_time = ?,
      check_out_ip = ?,
      check_out_latitude = ?,
      check_out_longitude = ?,
      check_out_photo_r2_key = ?,
      check_out_address = ?,
      geofence_results = CASE WHEN ? IS NOT NULL
        THEN json_set(COALESCE(geofence_results, '{}'), '$.checkOut', json(?)) ELSE geofence_results END,
      status = CASE
        WHEN ? AND NOT COALESCE(${manualAttendanceOverride}, 0) THEN ?
        WHEN ${protectedAttendanceDecision} THEN status ELSE ? END,
      total_working_minutes = ?,
      holiday_work_minutes = ?,
      weekly_off_work_minutes = ?,
      is_early_checkout = ?,
      early_minutes = ?,
      overtime_minutes = CASE WHEN ${protectedAttendanceDecision} THEN overtime_minutes ELSE ? END,
      overtime_multiplier = CASE WHEN ${protectedAttendanceDecision} THEN overtime_multiplier ELSE ? END,
      shift_snapshot = CASE WHEN ? IS NOT NULL THEN json_patch(shift_snapshot, json(?)) ELSE shift_snapshot END,
      overtime_actual_minutes = ?,
      overtime_eligible_minutes = CASE WHEN ? IS NULL AND (${protectedAttendanceDecision} OR ${overtimeExcludedAttendance}) THEN
        CASE WHEN ? IS NOT NULL THEN 0 END ELSE ? END,
      overtime_approved_minutes = CASE WHEN ? IS NULL AND (${protectedAttendanceDecision} OR ${overtimeExcludedAttendance}) THEN
        CASE WHEN ? IS NOT NULL THEN 0 END ELSE ? END,
      overtime_review_status = CASE WHEN ? IS NULL AND (${protectedAttendanceDecision} OR ${overtimeExcludedAttendance}) THEN NULL ELSE ? END,
      updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND approved_leave IS ? AND ${openAttendancePunch} AND ${attendancePayrollUnfinalized}
       AND (NOT (${automatedAttendancePunch}) OR NOT EXISTS (
         SELECT 1 FROM employee_salary_settlement_periods sp WHERE sp.employee_id = ear.employee_id
           AND printf('%04d-%02d', sp.salary_year, sp.salary_month) = substr(ear.attendance_date, 1, 7)
           AND sp.owner = 'RECONCILIATION'
       ))
       AND (? = 0 OR EXISTS (
         SELECT 1 FROM employee_attendance_records ear LEFT JOIN shifts s ON s.id = ear.shift_id
         WHERE ear.id = ? AND ${attendanceCheckoutDeadline} > unixepoch(?)
       ))
     RETURNING status, overtime_minutes, shift_snapshot AS shiftSnapshot, ${overtimeColumns}`,
  )
    .bind(
      nowIso,
      clientIp,
      input.latitude ?? null,
      input.longitude ?? null,
      checkOutPhotoKey,
      capture.address || input.address || null,
      checkOutGeofence ? JSON.stringify(checkOutGeofence) : null,
      checkOutGeofence ? JSON.stringify(checkOutGeofence) : null,
      approvedLeave ? 1 : 0,
      calculatedStatus,
      calculatedStatus,
      calc.totalWorkingMinutes,
      calendarDay?.kind === "HOLIDAY" ? calc.totalWorkingMinutes : null,
      calendarDay?.kind === "WEEKLY_OFF" ? calc.totalWorkingMinutes : null,
      calc.isEarly ? 1 : 0,
      calc.earlyMinutes,
      overtimeMinutes,
      otMultiplier,
      policyResult,
      policyResult,
      overtime?.actualMinutes ?? null,
      policyResult,
      overtime?.actualMinutes ?? null,
      overtime?.eligibleMinutes ?? null,
      policyResult,
      overtime?.actualMinutes ?? null,
      overtime?.approvedMinutes ?? null,
      policyResult,
      overtime?.status ?? null,
      record.id,
      record.approved_leave ?? null,
      Number(isAutomated),
      record.id,
      nowIso,
    )
    .first<OvertimeColumns & { status: string; overtime_minutes: number; shiftSnapshot: string | null }>();

  if (!checkedOut) {
    if (capture.photo && checkOutPhotoKey) {
      try { await context.env.DOCUMENTS.delete(checkOutPhotoKey); } catch {}
    }
    const latest = await context.env.DB.prepare("SELECT * FROM employee_attendance_records WHERE id = ?")
      .bind(record.id).first<Parameters<typeof formatStoredEmployeeOvertime>[0] & { check_out_time: string | null }>();
    if (latest?.check_out_time) return alreadyCheckedOut(latest);
    const lock = await isEmployeePayrollLocked(context.env.DB, empRow.id, year, month);
    if (lock.locked) {
      throw new ApiError(400, "ATTENDANCE_LOCKED", `Cannot check out: payroll is already ${lock.status}.`);
    }
    if (isAutomated && await context.env.DB.prepare(`SELECT 1 FROM employee_salary_settlement_periods
      WHERE employee_id = ? AND salary_year = ? AND salary_month = ? AND owner = 'RECONCILIATION'`)
      .bind(empRow.id, year, month).first()) {
      throw new ApiError(409, "SALARY_PERIOD_RECONCILIATION_REQUIRED", "This salary period requires reconciliation before checkout.");
    }
    if (latest && await findActiveAttendance(context.env.DB, empRow.id, getKolkataTodayIso(), record.id)) {
      throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance changed while checking out. Refresh and try again.");
    }
    throw new ApiError(409, "ATTENDANCE_SESSION_CLOSED", "This check-in is no longer active.");
  }
  const finalStatus = checkedOut.status;

  try {
    const activeSession = await context.env.DB.prepare(
      `SELECT id FROM employee_tracking_sessions
       WHERE employee_id = ? AND session_status = 'ACTIVE'
         AND (attendance_id = ? OR (attendance_id IS NULL AND session_date = ?))
         ${await hasOvertimeSessions(context.env.DB) ? 'AND overtime_session_id IS NULL' : ''}`,
    ).bind(empRow.id, record.id, attendanceDate).first<{ id: string }>();
    if (activeSession?.id) {
      await stopTrackingSession(context.env.DB, activeSession.id, "ATTENDANCE_CHECKOUT", user.id);
    }
  } catch {}

  if (isAutomated || calendarDay?.kind === "HOLIDAY" || approvedLeave?.units === 0.5) {
    try {
      if (isAutomated) await refreshAutomatedAttendancePayroll(context.env.DB, empRow.id, attendanceDate, planInfo, user.id);
      else await syncEmployeeMonthlyPayrollAttendance(context.env.DB, empRow.id, year, month, user.id, false, planInfo);
    } catch {}
  }

  return context.json({
    success: true,
    status: finalStatus,
    checkInTime: record.check_in_time,
    checkOutTime: nowIso,
    totalWorkingMinutes: calc.totalWorkingMinutes,
    workingHours: calc.workingHours,
    isEarly: calc.isEarly,
    earlyMinutes: calc.earlyMinutes,
    isOvertime: checkedOut.overtime_minutes > 0 || (checkedOut.overtimeActualMinutes ?? 0) > 0,
    overtimeMinutes: checkedOut.overtime_minutes,
    overtime: formatEmployeeOvertime(checkedOut),
    calendarDay,
    approvedLeave,
    holidayWorkMinutes: calendarDay?.kind === "HOLIDAY" ? calc.totalWorkingMinutes : null,
    weeklyOffWorkMinutes: calendarDay?.kind === "WEEKLY_OFF" ? calc.totalWorkingMinutes : null,
    attendance: {
      id: record.id,
      attendanceDate,
      status: finalStatus,
      checkInTime: record.check_in_time,
      checkOutTime: nowIso,
      totalWorkingMinutes: calc.totalWorkingMinutes,
    },
    geofence: checkOutGeofence,
    message: checkOutGeofence && checkOutGeofence.status !== "INSIDE" && checkOutGeofence.status !== "EXEMPT"
      ? `Checked out. ${employeeGeofenceMessages[checkOutGeofence.status]}`
      : `Checked out successfully. Total working hours: ${calc.workingHours}h (${finalStatus.replace("_", " ")}).`,
  });
}

employeeAttendanceRoutes.post("/check-out", (context) => checkOutEmployee(context));

employeeAttendanceRoutes.patch("/:id/overtime-review", requirePlanFeature("employee_attendance_automation"), async (context) => {
  const user = context.get("user");
  if (!user || !canReviewEmployeeAttendance(user)) {
    throw new ApiError(403, "FORBIDDEN", "Attendance management permission is required to review overtime.");
  }
  const scope = await resolveAuthorizedEmployeeScope(context, true);
  const id = context.req.param("id");
  const { decision, reason, verifiedMinutes } = await parseJson(context, z.object({
    decision: z.enum(["APPROVED", "REJECTED"]),
    verifiedMinutes: z.number().int().positive().optional(),
    reason: z.string().trim().min(3).max(500),
  }));
  const db = context.env.DB;
  const record = await db.prepare(
    `SELECT ear.employee_id AS employeeId, e.user_id AS userId, ear.attendance_date AS attendanceDate, ear.shift_snapshot AS shiftSnapshot, ear.check_in_mode = 'AUTOMATED' AS automated,
            ${overtimeColumns}
     FROM employee_attendance_records ear JOIN employees e ON e.id = ear.employee_id WHERE ear.id = ?`,
  ).bind(id).first<OvertimeColumns & { employeeId: string; userId: string; attendanceDate: string; shiftSnapshot: string | null; automated: number }>();
  if (!record) throw new ApiError(404, "NOT_FOUND", "Attendance record not found.");
  if (user.id === record.userId || (scope && !scope.has(record.employeeId))) {
    throw new ApiError(403, "FORBIDDEN", "You cannot review overtime for this employee.");
  }
  const overtime = formatEmployeeOvertime(record);
  if (!overtime || overtime.status !== "PENDING") {
    throw new ApiError(409, "OVERTIME_NOT_PENDING", "This overtime is no longer pending review.");
  }
  const policyResult = readOvertimePolicyResult(record.shiftSnapshot);
  if (verifiedMinutes !== undefined && (!overtime.statutoryReview || decision !== "APPROVED" || verifiedMinutes > overtime.eligibleMinutes)) {
    throw new ApiError(422, "INVALID_OVERTIME_MINUTES", "Enter confirmed payable minutes within the eligible overtime.");
  }
  const approvedMinutes = decision === "APPROVED" ? verifiedMinutes ?? overtime.eligibleMinutes : 0;
  const reviewable = `ear.id = ? AND overtime_review_status = 'PENDING'
    AND overtime_eligible_minutes = ? AND ${attendancePayrollUnlocked}
    ${decision === "APPROVED" && !policyResult?.result ? `AND approved_leave IS NULL AND (NOT (${overtimeExcludedAttendance})
      OR (status IN ('HOLIDAY', 'WEEKLY_OFF') AND COALESCE(holiday_work_minutes, weekly_off_work_minutes, 0) > 0))` : ""}`;
  // Both statements use the same guard and run in one D1 transaction.
  const [, update] = await db.batch([
    db.prepare(
      `INSERT INTO employee_attendance_history (
         id, attendance_id, employee_id, attendance_date, previous_status, new_status,
         previous_overtime_minutes, new_overtime_minutes, previous_remarks, new_remarks, change_reason, changed_by
       )
       SELECT ?, ear.id, ear.employee_id, ear.attendance_date, ear.status, ear.status,
              COALESCE(overtime_approved_minutes, 0), ?, remarks, remarks, ?, ?
       FROM employee_attendance_records ear WHERE ${reviewable}`,
    ).bind(crypto.randomUUID(), approvedMinutes, `Overtime ${decision.toLowerCase()}: ${reason}`, user.id, id, overtime.eligibleMinutes),
    db.prepare(
      `UPDATE employee_attendance_records AS ear
       SET overtime_approved_minutes = ?, overtime_review_status = ?, updated_at = CURRENT_TIMESTAMP
       WHERE ${reviewable}`,
    ).bind(approvedMinutes, decision, id, overtime.eligibleMinutes),
  ]);
  if (!update?.meta.changes) {
    const { year, month } = parseAndValidateDate(record.attendanceDate);
    const lock = await isEmployeePayrollLocked(db, record.employeeId, year, month);
    if (lock.locked) throw new ApiError(400, "ATTENDANCE_LOCKED", `Cannot review overtime: payroll is already ${lock.status}.`);
    throw new ApiError(409, "OVERTIME_NOT_REVIEWABLE", "This overtime is no longer available for that decision.");
  }
  const { year, month } = parseAndValidateDate(record.attendanceDate);
  const settings = await getPeriodPayrollSettings(db, payrollMonth(year, month));
  if (settings.overtimePaymentRules?.enabled || policyResult || record.automated) {
    try {
      const plan = await getActivePlan(context);
      if (record.automated) await refreshAutomatedAttendancePayroll(db, record.employeeId, record.attendanceDate, plan, user.id);
      else await syncEmployeeMonthlyPayrollAttendance(db, record.employeeId, year, month, user.id, false, plan);
    } catch (error) {
      // The audited decision is already committed. Payroll refresh and approval re-read it.
      console.error("Unable to refresh payroll after overtime review", error);
    }
  }
  return context.json({ success: true, overtime: { ...overtime, approvedMinutes, status: decision } });
});

employeeAttendanceRoutes.patch("/:id/geofence-review", requirePlanFeature("employee_attendance_automation"), async (context) => {
  const user = context.get("user");
  if (!user || !canReviewEmployeeAttendance(user)) {
    throw new ApiError(403, "FORBIDDEN", "Attendance management permission is required to review geofence results.");
  }
  const scope = await resolveAuthorizedEmployeeScope(context, true);
  const id = context.req.param("id");
  const { stage, note } = await parseJson(context, z.object({
    stage: z.enum(["checkIn", "checkOut"]),
    note: z.string().trim().min(3).max(500),
  }));
  const db = context.env.DB;
  const record = await db.prepare(
    `SELECT ear.employee_id AS employeeId, e.user_id AS userId, ear.attendance_date AS attendanceDate
       FROM employee_attendance_records ear JOIN employees e ON e.id = ear.employee_id WHERE ear.id = ?`,
  ).bind(id).first<{ employeeId: string; userId: string; attendanceDate: string }>();
  if (!record) throw new ApiError(404, "NOT_FOUND", "Attendance record not found.");
  if (user.id === record.userId || (scope && !scope.has(record.employeeId))) {
    throw new ApiError(403, "FORBIDDEN", "You cannot review this employee's geofence results.");
  }

  const path = `$.${stage}`;
  const reviewable = `ear.id = ? AND json_extract(geofence_results, ?) = 'REVIEW_REQUIRED'
    AND json_type(geofence_results, ?) IS NULL AND ${attendancePayrollUnlocked}`;
  const where = [id, `${path}.status`, `${path}.review`];
  const review = { reviewedAt: new Date().toISOString(), reviewedBy: user.id, note };
  const label = stage === "checkIn" ? "check-in" : "checkout";
  const [, updated] = await db.batch([
    db.prepare(
      `INSERT INTO employee_attendance_history (
         id, attendance_id, employee_id, attendance_date, previous_status, new_status,
         previous_overtime_minutes, new_overtime_minutes, previous_remarks, new_remarks, change_reason, changed_by
       )
       SELECT ?, ear.id, ear.employee_id, ear.attendance_date, ear.status, ear.status,
              overtime_minutes, overtime_minutes, remarks, remarks, ?, ?
       FROM employee_attendance_records ear WHERE ${reviewable}`,
    ).bind(crypto.randomUUID(), `Geofence ${label} reviewed: ${note}`, user.id, ...where),
    db.prepare(
      `UPDATE employee_attendance_records AS ear
       SET geofence_results = json_set(geofence_results, ?, json(?)), updated_at = CURRENT_TIMESTAMP
       WHERE ${reviewable}`,
    ).bind(`${path}.review`, JSON.stringify(review), ...where),
  ]);
  if (!updated?.meta.changes) {
    const { year, month } = parseAndValidateDate(record.attendanceDate);
    const lock = await isEmployeePayrollLocked(db, record.employeeId, year, month);
    if (lock.locked) throw new ApiError(400, "ATTENDANCE_LOCKED", `Cannot review geofence results: payroll is already ${lock.status}.`);
    throw new ApiError(409, "GEOFENCE_NOT_PENDING", "This geofence result is no longer pending review.");
  }
  return context.json({ success: true, review });
});

// ==========================================
// LIVE ATTENDANCE & AUTOMATIC CUTOFF
// ==========================================
employeeAttendanceRoutes.get("/live", async (context) => {
  const scope = await resolveAuthorizedEmployeeScope(context);
  if (scope?.size === 0) return context.json({ count: 0, items: [] });

  const plan = await getActivePlan(context);
  const showGeofence = plan.features.includes("employee_attendance_automation");
  const todayIso = getKolkataTodayIso();
  const employeeIds = scope ? [...scope] : [];
  const employeeScope = scope ? `AND ear.employee_id IN (${employeeIds.map(() => "?").join(", ")})` : "";
  const rows = await context.env.DB.prepare(
    `SELECT ear.id, ear.employee_id as employeeId, ear.attendance_date as attendanceDate,
            ear.status, ear.check_in_time as checkInTime,
            ${showGeofence ? "ear.geofence_results AS geofenceJson," : ""}
            ear.check_in_latitude as latitude, ear.check_in_latitude as checkInLatitude,
            ear.check_in_longitude as longitude, ear.check_in_longitude as checkInLongitude,
            ear.authorized_location_name as workplaceName,
            ear.is_late_check_in as isLate, ear.late_minutes as lateMinutes,
            e.full_name as fullName, e.employee_code as employeeCode, e.designation,
            d.name as departmentName,
            COALESCE(json_extract(${shiftSnapshot}, '$.name'), s.name) as shiftName,
            COALESCE(json_extract(${shiftSnapshot}, '$.startTime'), s.start_time) as shiftStartTime,
            COALESCE(json_extract(${shiftSnapshot}, '$.endTime'), s.end_time) as shiftEndTime
     FROM employee_attendance_records ear
     INNER JOIN employees e ON e.id = ear.employee_id
     LEFT JOIN departments d ON d.id = e.department_id
     LEFT JOIN shifts s ON s.id = ear.shift_id
     WHERE ${activeAttendanceDate} AND ${openAttendancePunch} AND ${beforeAutomatedCheckoutDeadline}
       AND e.employment_status = 'ACTIVE' ${employeeScope}
     ORDER BY ear.attendance_date DESC, ear.check_in_time ASC`,
  ).bind(todayIso, new Date().toISOString(), ...employeeIds).all<any>();

  const seen = new Set<string>();
  const items = (rows.results ?? []).filter((row) => {
    if (seen.has(row.employeeId)) return false;
    seen.add(row.employeeId);
    return true;
  }).map(({ geofenceJson, ...r }) => {
    const elapsedMinutes = r.checkInTime
      ? Math.max(0, Math.floor((new Date().getTime() - new Date(r.checkInTime).getTime()) / 60000))
      : 0;
    return {
      ...r,
      geofence: readAttendanceJson<EmployeeGeofenceResults>(geofenceJson),
      elapsedMinutes,
      isLate: Boolean(r.isLate),
    };
  });

  return context.json({ count: items.length, items });
});

employeeAttendanceRoutes.post("/missing-checkout-cutoff", async (context) => {
  const scope = await resolveAuthorizedEmployeeScope(context, true);
  const result = await processMissedEmployeeCheckouts(context.env.DB, await getActivePlan(context), scope, context.get("user").id);
  return context.json(result);
});

export async function processMissedEmployeeCheckouts(
  db: D1Database,
  plan: PlanValidationResult,
  scope: Set<string> | null = null,
  actorId?: string,
) {
  if (scope?.size === 0) return { success: true, updatedCount: 0 };
  const employeeIds = scope ? [...scope] : [];
  const employeeScope = scope ? `AND ear.employee_id IN (${employeeIds.map(() => "?").join(", ")})` : "";
  const allowsAutomation = plan.features.includes("employee_attendance_automation");
  const now = new Date().toISOString();
  const automatedPunch = "COALESCE(check_in_mode, CASE WHEN status = 'ON_WORKING' THEN 'AUTOMATED' END) = 'AUTOMATED'";
  const closeAttendance = db.prepare(
    `UPDATE employee_attendance_records AS ear
     SET checkout_expired_at = ?, updated_at = CURRENT_TIMESTAMP,
         checkout_payroll_sync_pending = CASE WHEN ? AND ${automatedPunch} THEN 1 ELSE 0 END,
         status = ${missedCheckoutStatus(`? AND ${automatedPunch}`)}
     WHERE ${openAttendancePunch}
       AND ${attendancePayrollUnlocked}
       ${actorId === undefined ? `AND ${automatedPunch}` : ""}
       AND ear.id IN (
         SELECT ear.id FROM employee_attendance_records ear
         LEFT JOIN shifts s ON s.id = ear.shift_id
         WHERE ear.attendance_date < date(?, '+330 minutes') ${employeeScope}
           AND ${attendanceCheckoutDeadline} <= unixepoch(?)
       )`,
  ).bind(now, Number(allowsAutomation), Number(allowsAutomation), now, ...employeeIds, now);
  const [res] = await db.batch([
    closeAttendance,
    db.prepare(
      `UPDATE employee_tracking_sessions AS tr
       SET session_status = 'COMPLETED', stop_reason = 'ATTENDANCE_WINDOW_ENDED',
           actual_end_time = MIN(configured_cutoff_at, ?), updated_at = CURRENT_TIMESTAMP
       WHERE tr.mobile_tracking = 1 AND tr.session_status = 'ACTIVE'
         AND EXISTS (SELECT 1 FROM employee_attendance_records ear WHERE ear.id = tr.attendance_id
           AND ear.checkout_expired_at = ? ${employeeScope})`,
    ).bind(now, now, ...employeeIds),
  ]);

  // Keep the legacy pending marker until the shared payroll job completes. The INSERT
  // also picks up any expired punches that were waiting when the outbox was introduced.
  if (allowsAutomation) {
    const pending = await db.prepare(
      `SELECT ear.employee_id AS employeeId, substr(ear.attendance_date, 1, 7) AS period, MAX(ear.marked_by) AS markedBy
       FROM employee_attendance_records ear
       WHERE ear.checkout_payroll_sync_pending = 1 AND ${attendancePayrollUnlocked} ${employeeScope}
       GROUP BY ear.employee_id, substr(ear.attendance_date, 1, 7)`,
    ).bind(...employeeIds).all<{ employeeId: string; period: string; markedBy: string }>();
    for (const { employeeId, period, markedBy } of pending.results) {
      await db.prepare(`INSERT INTO automated_attendance_payroll_sync(employee_id, period, revision, actor_id)
        VALUES (?, ?, ?, ?) ON CONFLICT(employee_id, period) DO NOTHING`)
        .bind(employeeId, period, crypto.randomUUID(), actorId ?? markedBy).run();
      await refreshAutomatedAttendancePayroll(db, employeeId, period, plan, actorId ?? markedBy);
    }
  }

  return { success: true, updatedCount: res?.meta.changes ?? 0 };
}

// ==========================================
// LEAVE SETTINGS & MANAGEMENT
// ==========================================
employeeAttendanceRoutes.get("/leave/types", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");

  const plan = await getActivePlan(context);
  const business = plan.features.includes("employee_attendance_automation");
  const isAdmin = isAdministrativeRole(user.role);
  const [rows, employee] = await Promise.all([
    context.env.DB.prepare(
    "SELECT * FROM leave_types ORDER BY is_active DESC, name ASC",
    ).all<any>(),
    !isAdmin
      ? context.env.DB.prepare("SELECT id FROM employees WHERE user_id = ?").bind(user.id).first<{ id: string }>()
      : null,
  ]);

  const today = getKolkataTodayIso();
  const assignments = employee ? await readLeaveAssignments(context.env.DB, employee.id) : [];
  const groupId = leaveGroupOn(assignments, today);
  const carryWindow = legacyCarryAvailableOn(assignments, today);
  const items = (await Promise.all((rows.results ?? []).filter((r) =>
    !r.policy_group_id &&
    (!business || isAdmin || (r.is_active && employee && isEligibleForLeave(readLeavePolicy(r.policy_config), employee.id)))
  ).map(async (r) => {
    const unlimited = !r.is_paid && Number(r.annual_allowance) === 0;
    const carryOnly = Boolean(groupId && carryWindow && r.allow_carry_forward && !unlimited);
    const carry = carryOnly && employee ? await getEmployeeLeaveAllowance(context.env.DB, employee.id, r.id, today, {
      annualAllowance: 0, accrual: "ANNUAL", allowCarryForward: true, maxCarryForwardDays: Number(r.max_carry_forward_days ?? 0),
    }) : undefined;
    if (groupId && (!carry || carry.carriedDays <= carry.usedDays)) return null;
    return {
      id: r.id,
      name: carry ? `${r.name} (carried balance)` : r.name,
      code: r.code,
      description: r.description || "",
      annualAllowance: carry?.allocatedDays ?? Number(r.annual_allowance),
      isPaid: Boolean(r.is_paid),
      allowsHalfDay: Boolean(r.allows_half_day),
      allowCarryForward: Boolean(r.allow_carry_forward),
      maxCarryForwardDays: Number(r.max_carry_forward_days ?? 0),
      isActive: Boolean(r.is_active),
      policy: business && isAdmin ? readLeavePolicy(r.policy_config) : undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }))).filter((item) => item !== null);
  if (groupId) {
    const active = groupVersionOn(await readGroupVersions(context.env.DB, groupId), today);
    items.unshift(...(active?.entries ?? []).map((entry) => ({
      id: entry.id, name: entry.name, code: `GROUP-${entry.id}`, description: "", annualAllowance: entry.days,
      isPaid: entry.isPaid, allowsHalfDay: entry.allowsHalfDay, allowCarryForward: active!.carryForward,
      maxCarryForwardDays: 0, isActive: true, policy: undefined, createdAt: undefined, updatedAt: undefined,
    })));
  }

  return context.json({ items });
});

employeeAttendanceRoutes.post("/leave/types", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only administrators can configure leave types.");
  }

  const input = await parseJson(context, leaveTypeSchema);
  const plan = await getActivePlan(context);
  const business = plan.features.includes("employee_attendance_automation");
  if (business) requireAttendanceSettingsManager(context);
  if (input.policy && !business) {
    throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Extended employee leave policies require the Business plan.");
  }
  const existing = await context.env.DB.prepare("SELECT id FROM leave_types WHERE code = ?").bind(input.code.toUpperCase()).first<{ id: string }>();
  if (existing && input.id && existing.id !== input.id) throw new ApiError(409, "LEAVE_CODE_IN_USE", "This leave code is already used.");
  const id = input.id || existing?.id || crypto.randomUUID();
  const groupType = await context.env.DB.prepare("SELECT * FROM leave_types WHERE id = ?").bind(id)
    .first<{ policy_group_id?: string }>();
  if (groupType?.policy_group_id) throw new ApiError(409, "LEAVE_POLICY_GROUP_MANAGED", "Edit this leave type in its policy group.");
  const fields = [
    input.name, input.code.toUpperCase(), input.description, input.annualAllowance,
    input.isPaid ? 1 : 0, input.allowsHalfDay ? 1 : 0, input.allowCarryForward ? 1 : 0,
    input.maxCarryForwardDays, input.isActive ? 1 : 0,
    input.policy ? JSON.stringify(input.policy) : null,
  ];

  await context.env.DB.prepare(
    `INSERT INTO leave_types (
      name, code, description, annual_allowance, is_paid, allows_half_day, allow_carry_forward,
      max_carry_forward_days, is_active, policy_config, id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      code = excluded.code,
      description = excluded.description,
      annual_allowance = excluded.annual_allowance,
      is_paid = excluded.is_paid,
      allows_half_day = excluded.allows_half_day,
      allow_carry_forward = excluded.allow_carry_forward,
      max_carry_forward_days = excluded.max_carry_forward_days,
      is_active = excluded.is_active,
      policy_config = COALESCE(excluded.policy_config, leave_types.policy_config),
      updated_at = CURRENT_TIMESTAMP`,
  ).bind(...fields, id)
    .run();

  return context.json({ success: true, id });
});

employeeAttendanceRoutes.delete("/leave/types/:id", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only administrators can delete leave types.");
  }
  if ((await getActivePlan(context)).features.includes("employee_attendance_automation")) {
    requireAttendanceSettingsManager(context);
  }

  const id = context.req.param("id");
  const groupType = await context.env.DB.prepare("SELECT * FROM leave_types WHERE id = ?").bind(id)
    .first<{ policy_group_id?: string }>();
  if (groupType?.policy_group_id) throw new ApiError(409, "LEAVE_POLICY_GROUP_MANAGED", "Edit this leave type in its policy group.");
  await context.env.DB.prepare("UPDATE leave_types SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(id).run();

  return context.json({ success: true });
});

employeeAttendanceRoutes.get("/leave/holidays", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");

  const year = Number(context.req.query("year") || new Date().getFullYear());
  const rows = await context.env.DB.prepare(
    "SELECT *, holiday_date AS holidayDate, is_optional AS isOptional FROM holiday_calendar WHERE year = ? ORDER BY holiday_date ASC",
  ).bind(year).all<any>();

  return context.json({ items: (rows.results ?? []).map((row) => ({ ...row, isOptional: Boolean(row.isOptional) })) });
});

employeeAttendanceRoutes.post("/leave/holidays", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only administrators can configure holidays.");
  }
  if ((await getActivePlan(context)).features.includes("employee_attendance_automation")) {
    requireAttendanceSettingsManager(context);
  }

  const input = await parseJson(context, holidaySchema);
  const { year } = parseAndValidateDate(input.holidayDate);
  if (input.year !== year) throw new ApiError(422, "INVALID_DATE", "Holiday year must match the holiday date.");
  const matching = await context.env.DB.prepare("SELECT * FROM holiday_calendar WHERE holiday_date = ? OR id = ?")
    .bind(input.holidayDate, input.id ?? null).all<{ id: string; holiday_date: string; group_effective_on?: string | null }>();
  const existing = matching.results?.find((row) => row.holiday_date === input.holidayDate);
  if (matching.results?.some((row) => row.group_effective_on)) {
    throw new ApiError(409, "HOLIDAY_GROUP_MANAGED", "Edit this holiday in Holiday Calendar.");
  }
  if (existing && input.id && existing.id !== input.id) throw new ApiError(409, "HOLIDAY_DATE_IN_USE", "There is already a holiday on this date.");
  const id = input.id || existing?.id || crypto.randomUUID();

  await context.env.DB.prepare(
    `INSERT INTO holiday_calendar (id, name, holiday_date, year, is_optional)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       holiday_date = excluded.holiday_date,
       year = excluded.year,
       is_optional = excluded.is_optional,
       updated_at = CURRENT_TIMESTAMP`,
  )
    .bind(id, input.name, input.holidayDate, input.year, input.isOptional ? 1 : 0)
    .run();

  return context.json({ success: true, id }, 201);
});

employeeAttendanceRoutes.delete("/leave/holidays/:id", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only administrators can delete holidays.");
  }
  if ((await getActivePlan(context)).features.includes("employee_attendance_automation")) {
    requireAttendanceSettingsManager(context);
  }

  const id = context.req.param("id");
  const holiday = await context.env.DB.prepare("SELECT * FROM holiday_calendar WHERE id = ?").bind(id)
    .first<{ group_effective_on?: string | null }>();
  if (holiday?.group_effective_on) throw new ApiError(409, "HOLIDAY_GROUP_MANAGED", "Delete this holiday in Holiday Calendar.");
  await context.env.DB.prepare("DELETE FROM holiday_calendar WHERE id = ?").bind(id).run();
  return context.json({ success: true });
});

type LeaveAttachment = { id: string; key: string; name: string; contentType: string };
type LeaveRequestSnapshot = LeavePolicySnapshot & {
  requestedType?: { id: string; name: string };
  attachments?: LeaveAttachment[];
};

function canReviewLeave(user: AuthUser) {
  return isAdministrativeRole(user.role) && hasWorkspaceModule(user, "leave_approvals");
}

employeeAttendanceRoutes.get("/leave/requests", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");

  const isAdmin = canReviewLeave(user);
  const statusParam = context.req.query("status")?.trim();
  const employeeIdParam = context.req.query("employeeId")?.trim();

  let query = `
    SELECT lr.id, lr.employee_id, lr.leave_type_id, lr.start_date, lr.end_date,
           lr.is_half_day, lr.half_day_session, lr.total_days, lr.reason, lr.status,
           lr.reviewed_by, lr.review_remarks, lr.reviewed_at, lr.created_at, lr.updated_at,
           lr.employee_id AS employeeId, lr.leave_type_id AS leaveTypeId, lr.start_date AS startDate,
           lr.end_date AS endDate, lr.is_half_day AS isHalfDay, lr.half_day_session AS halfDayPeriod,
           lr.total_days AS totalDays, lr.review_remarks AS reviewRemarks, lr.reviewed_at AS reviewedAt,
           lr.created_at AS createdAt, lr.policy_snapshot AS snapshot,
           COALESCE(json_extract(lr.policy_snapshot, '$.name'), lt.name) as leaveTypeName,
           lt.code as leaveTypeCode, COALESCE(json_extract(lr.policy_snapshot, '$.isPaid'), lt.is_paid) as isPaid,
           e.full_name as employeeName, e.employee_code as employeeCode, e.designation,
           d.name as departmentName, u.display_name as reviewedByName
    FROM leave_requests lr
    JOIN leave_types lt ON lt.id = lr.leave_type_id
    JOIN employees e ON e.id = lr.employee_id
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN users u ON u.id = lr.reviewed_by
    WHERE 1=1
  `;
  const params: unknown[] = [];

  if (!isAdmin) {
    const emp = await context.env.DB.prepare("SELECT id FROM employees WHERE user_id = ?").bind(user.id).first<{ id: string }>();
    if (!emp) {
      return context.json({ items: [] });
    }
    query += " AND lr.employee_id = ?";
    params.push(emp.id);
  } else if (employeeIdParam) {
    query += " AND lr.employee_id = ?";
    params.push(employeeIdParam);
  }

  if (statusParam) {
    query += " AND lr.status = ?";
    params.push(statusParam.toUpperCase());
  }

  query += " ORDER BY lr.created_at DESC";

  const rows = await context.env.DB.prepare(query).bind(...params).all<any>();
  context.header("Cache-Control", "private, no-store");
  return context.json({ items: (rows.results ?? []).map(({ snapshot, ...row }) => {
    const policy = readAttendanceJson<LeaveRequestSnapshot>(snapshot);
    return { ...row, isPaid: Boolean(row.isPaid), isHalfDay: Boolean(row.isHalfDay),
      requestedLeaveTypeId: policy?.requestedType?.id ?? row.leaveTypeId,
      requestedLeaveTypeName: policy?.requestedType?.name ?? row.leaveTypeName,
      attachments: (policy?.attachments ?? []).map(({ id, name, contentType }) => ({ id, name, contentType })),
    };
  }) });
});

employeeAttendanceRoutes.get("/leave/requests/:id/attachments/:attachmentId", async (context) => {
  const user = context.get("user");
  const db = context.env.DB;
  const row = await db.prepare(`SELECT lr.policy_snapshot AS snapshot, e.user_id AS owner
    FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.id = ?`)
    .bind(context.req.param("id")).first<{ snapshot: string | null; owner: string | null }>();
  if (!row || (row.owner !== user.id && !canReviewLeave(user))) throw new ApiError(404, "NOT_FOUND", "Attachment not found.");
  const attachment = readAttendanceJson<LeaveRequestSnapshot>(row.snapshot)?.attachments?.find(({ id }) => id === context.req.param("attachmentId"));
  if (!attachment) throw new ApiError(404, "NOT_FOUND", "Attachment not found.");
  const object = await context.env.DOCUMENTS.get(attachment.key);
  if (!object) throw new ApiError(404, "NOT_FOUND", "Attachment not found.");
  const inline = attachment.contentType.startsWith("image/") || attachment.contentType === "application/pdf";
  return new Response(object.body, { headers: {
    "Content-Type": attachment.contentType,
    "Content-Disposition": `${inline && context.req.query("download") !== "1" ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  } });
});

function leavePeriods(dates: string[], halfDay: boolean) {
  const periods = new Map<number, { year: number; throughDate: string; days: number }>();
  for (const date of dates) {
    const year = Number(date.slice(0, 4));
    const period = periods.get(year) ?? { year, throughDate: date, days: 0 };
    period.throughDate = date;
    period.days += halfDay ? 0.5 : 1;
    periods.set(year, period);
  }
  return [...periods.values()];
}

employeeAttendanceRoutes.post("/leave/apply", async (context) => {
  const { empRow } = await assertEmployeeSelfIdentity(context);
  if (!empRow) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "No employee profile found.");

  if (!context.req.header("Content-Type")?.startsWith("multipart/form-data")) {
    return createEmployeeLeaveRequest(context, empRow, await parseJson(context, createLeaveRequestSchema));
  }
  if (!(await getActivePlan(context)).features.includes("employee_attendance_automation")) {
    throw new ApiError(403, "LEAVE_ATTACHMENTS_UNAVAILABLE", "Attachments are available with automated attendance.");
  }
  const form = await context.req.formData().catch(() => { throw new ApiError(422, "INVALID_APPLICATION", "Invalid leave application form."); });
  let application: unknown;
  try { application = JSON.parse(String(form.get("application"))); }
  catch { throw new ApiError(422, "INVALID_APPLICATION", "Invalid leave application form."); }
  const parsed = createLeaveRequestSchema.safeParse(application);
  if (!parsed.success) throw new ApiError(422, "INVALID_APPLICATION", parsed.error.issues[0]?.message ?? "Invalid leave application.");
  const attachments = form.getAll("attachments");
  if (attachments.some((file) => !(file instanceof File) || !file.size || file.size > 10 * 1024 * 1024 ||
      !/\.(?:jpe?g|png|webp|gif|heic|heif|bmp|tiff?|avif|pdf|docx?)$/i.test(file.name))) {
    throw new ApiError(422, "INVALID_LEAVE_ATTACHMENT", "Use images, PDF, DOC or DOCX up to 10 MB per file.");
  }
  return createEmployeeLeaveRequest(context, empRow, parsed.data, undefined, attachments as File[]);
});

employeeAttendanceRoutes.get("/leave/manual-options", requirePlanFeature("employee_attendance_automation"), async (context) => {
  const query = z.object({ employeeId: z.string().min(1), date: z.string(), isPaid: z.enum(["true", "false"]) })
    .safeParse(context.req.query());
  if (!query.success) throw new ApiError(422, "INVALID_LEAVE_OPTIONS", "Provide an employee, date and leave category.");
  const { employeeId, date, isPaid } = query.data;
  parseAndValidateDate(date);
  assertIndependentEmploymentAction(context.get("user"), employeeId);
  const allowed = await resolveAuthorizedEmployeeScope(context, true);
  if (allowed && !allowed.has(employeeId)) throw new ApiError(403, "FORBIDDEN", "Attendance is outside your scope.");
  const db = context.env.DB;
  const paid = isPaid === "true";
  const [currentMode, recorded] = await Promise.all([
    getActivePlan(context).then((plan) => getEmployeeAttendanceMode(db, plan)),
    db.prepare("SELECT check_in_mode, shift_snapshot FROM employee_attendance_records WHERE employee_id = ? AND attendance_date = ?")
      .bind(employeeId, date).first<{ check_in_mode: EmployeeAttendanceMode | null; shift_snapshot: string | null }>(),
  ]);
  if (automatedModeForRecord(recorded, currentMode) === "AUTOMATED") {
    const { balances } = await readEmployeeLeaveBalances(db, employeeId, date, true);
    return context.json({ items: balances.filter((balance) => balance.isPaid === paid)
      .map((balance) => ({ id: balance.leaveTypeId, name: balance.name })) });
  }
  const grouped = await hasLeavePolicyGroups(db);
  const groupId = grouped ? leaveGroupOn(await readLeaveAssignments(db, employeeId), date) : null;
  const version = groupId ? groupVersionOn(await readGroupVersions(db, groupId), date) : undefined;
  const items = (version?.entries ?? []).filter((entry) => entry.isPaid === paid).map(({ id, name }) => ({ id, name }));
  const legacy = await db.prepare(`SELECT id, name, policy_config FROM leave_types
    WHERE is_active = 1 AND is_paid = ? ${grouped ? "AND policy_group_id IS NULL" : ""}
    ${groupId ? "AND is_paid = 0 AND annual_allowance = 0" : ""} ORDER BY name`)
    .bind(Number(paid)).all<{ id: string; name: string; policy_config: string | null }>();
  for (const row of legacy.results ?? []) {
    if (isEligibleForLeave(readLeavePolicy(row.policy_config), employeeId)) items.push({ id: row.id, name: row.name });
  }
  return context.json({ items });
});

employeeAttendanceRoutes.post("/leave/manual", requirePlanFeature("employee_attendance_automation"), async (context) => {
  const { employeeId, date, leaveTypeId, reason, isPaid, dailyReview } = await parseJson(context, z.object({
    employeeId: z.string().min(1), date: z.string(), leaveTypeId: z.string().min(1),
    reason: createLeaveRequestSchema.shape.reason, isPaid: z.boolean(), dailyReview: z.literal(true).optional(),
  }));
  const allowed = await resolveAuthorizedEmployeeScope(context, true);
  if (allowed && !allowed.has(employeeId)) throw new ApiError(403, "FORBIDDEN", "Attendance is outside your scope.");
  const db = context.env.DB;
  const { year, month } = parseAndValidateDate(date);
  const [currentMode, recorded] = await Promise.all([
    getEmployeeAttendanceMode(db, await getActivePlan(context)),
    db.prepare("SELECT check_in_mode, shift_snapshot FROM employee_attendance_records WHERE employee_id = ? AND attendance_date = ?")
      .bind(employeeId, date).first<{ check_in_mode: EmployeeAttendanceMode | null; shift_snapshot: string | null }>(),
  ]);
  const recordedMode = automatedModeForRecord(recorded, currentMode);
  if (recordedMode !== "MANUAL" && !(dailyReview && canReviewEmployeeAttendance(context.get("user")))) {
    throw new ApiError(409, "ATTENDANCE_MODE_CHANGED", "This date is not available for manual leave marking.");
  }
  const employee = await db.prepare(`SELECT e.id, e.employment_status AS employmentStatus,
    COALESCE(e.department_id, u.department_id) AS departmentId, u.is_active AS userActive
    FROM employees e JOIN users u ON u.id = e.user_id WHERE e.id = ? AND u.role NOT IN ('CLIENT','SUPER_ADMIN','OWNER')`)
    .bind(employeeId).first<LeaveRequestEmployee>();
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  if ((await isEmployeePayrollLocked(db, employeeId, year, month)).locked) {
    throw new ApiError(409, "ATTENDANCE_LOCKED", "Payroll is already finalized for this date.");
  }
  if (recordedMode === "AUTOMATED" && (await readMonthlyAttendanceLock(db, employeeId, date.slice(0, 7)))?.action === "LOCK") {
    throw new ApiError(409, "ATTENDANCE_LOCKED", "Automated attendance is locked for this period.");
  }
  return createEmployeeLeaveRequest(context, employee, createLeaveRequestSchema.parse({
    leaveTypeId, startDate: date, endDate: date, reason,
  }), isPaid, [], recordedMode !== "AUTOMATED");
});

type LeaveRequestEmployee = { id: string; departmentId?: string | null; employmentStatus: string; userActive: number };
async function validateEmployeeLeaveSelection(
  context: Context<AppBindings>, empRow: LeaveRequestEmployee, input: Omit<z.infer<typeof createLeaveRequestSchema>, "reason">,
  requestedDates?: string[], allowLegacyUnpaid = false,
) {
  parseAndValidateDate(input.startDate);
  parseAndValidateDate(input.endDate);
  if (input.startDate > input.endDate) {
    throw new ApiError(422, "INVALID_DATES", "Start date cannot be after end date.");
  }

  const db = context.env.DB;
  await applyDueLeavePolicyChange(db, empRow.id, getKolkataTodayIso());
  const scheduled = await readScheduledLeavePolicyChange(db, empRow.id);
  if (scheduled && input.endDate >= scheduled.date) {
    throw new ApiError(409, "LEAVE_POLICY_TRANSITION_SCHEDULED", `The new leave allowance is available on ${scheduled.date}.`);
  }
  const [plan, type, groupsAvailable] = await Promise.all([
    getActivePlan(context),
    db.prepare("SELECT * FROM leave_types WHERE id = ?").bind(input.leaveTypeId).first<any>(),
    hasLeavePolicyGroups(db),
  ]);
  if (!type || !type.is_active) throw new ApiError(422, "INVALID_LEAVE_TYPE", "Select an active leave type.");
  const business = plan.features.includes("employee_attendance_automation");
  const groupId = type.policy_group_id as string | null | undefined;
  const transitionsAvailable = business && await hasAttendancePolicyTransitions(db);
  if (transitionsAvailable && await db.prepare(`SELECT 1 FROM employee_leave_balance_transitions
    WHERE employee_id = ? AND source_group_id IS ? AND effective_on > ? LIMIT 1`)
    .bind(empRow.id, groupId ?? null, input.startDate).first()) {
    throw new ApiError(409, "LEAVE_POLICY_TRANSITIONED", "New requests cannot use a reconciled prior leave policy.");
  }
  const limitedLegacyType = Boolean(type.is_paid) || Number(type.annual_allowance) > 0;
  const checkGroup = groupsAvailable && (Boolean(groupId) || limitedLegacyType || (business && !allowLegacyUnpaid));
  let dates = requestedDates ?? leaveDateRange(input.startDate, input.endDate);
  const assignments = checkGroup ? await readLeaveAssignments(db, empRow.id) : [];
  if (business && !allowLegacyUnpaid && assignments.find((assignment) => assignment.effectiveOn <= input.startDate)?.groupId === null) {
    throw new ApiError(422, "LEAVE_POLICY_NOT_ASSIGNED", "Assign a leave policy before applying for this date.");
  }
  const activeGroup = leaveGroupOn(assignments, input.startDate);
  const carryOnly = !groupId && Boolean(activeGroup && limitedLegacyType && type.allow_carry_forward && checkGroup &&
    dates.every((date) => legacyCarryAvailableOn(assignments, date)));
  const expectedGroup = carryOnly ? activeGroup : groupId ?? null;
  if (checkGroup && dates.some((date) => leaveGroupOn(assignments, date) !== expectedGroup)) {
    throw new ApiError(403, "LEAVE_NOT_ELIGIBLE", "This leave type is unavailable under your policy for the selected dates.");
  }
  let policySnapshot: LeavePolicySnapshot | undefined;

  if (business || groupId || carryOnly) {
    if (empRow.employmentStatus !== "ACTIVE" || Number(empRow.userActive) !== 1) {
      throw new ApiError(403, "ACCOUNT_INACTIVE", "Only active employees can apply for leave.");
    }
    const policy = readLeavePolicy(type.policy_config);
    if (!isEligibleForLeave(policy, empRow.id)) {
      throw new ApiError(403, "LEAVE_NOT_ELIGIBLE", "This leave policy does not apply to your employee profile.");
    }
    if (input.isHalfDay && ((!groupId && !type.allows_half_day) || input.startDate !== input.endDate || !input.halfDaySession)) {
      throw new ApiError(422, "INVALID_HALF_DAY", "Choose a single date and a half-day session on an eligible leave type.");
    }
    const automated = await getEmployeeAttendanceMode(db, plan) === "AUTOMATED";
    if (!requestedDates) {
      const [shift, calendar, marked] = await Promise.all([
        business ? getEmployeeShift(db, empRow.id, empRow.departmentId) : undefined,
        readEmployeeHolidayCalendar(db, input.startDate, input.endDate, empRow.id),
        db.prepare(`SELECT attendance_date AS date, shift_snapshot AS snapshot FROM employee_attendance_records
          WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?`).bind(empRow.id, input.startDate, input.endDate)
          .all<{ date: string; snapshot: string | null }>(),
      ]);
      const holidays = calendar.forEmployee(empRow.id, automated);
      const recordedDays = new Map(marked.results?.map((row) => [row.date, readShiftSnapshot(row.snapshot)?.calendarDay?.kind]));
      dates = dates.filter((date) => (recordedDays.get(date) ??
        classifyEmployeeDay(date, { workingDays: shift ? shiftWorkingDaysOnDate(shift, date) : undefined }, holidays.get(date)).kind) === "WORKDAY");
    }
    if (!dates.length) throw new ApiError(422, "NO_WORKING_DAYS", "Select a period with at least one scheduled working day.");
    policySnapshot = {
      name: type.name, isPaid: Boolean(type.is_paid), annualAllowance: Number(type.annual_allowance),
      accrual: policy.accrual, eligibility: policy.eligibility,
      allowCarryForward: Boolean(type.allow_carry_forward),
      maxCarryForwardDays: Number(type.max_carry_forward_days), dates, manualAttendance: business && !automated,
    };
    if (groupId) {
      const { entry, frequency, carryForward } = await readGroupedLeaveAllowance(db, empRow.id, groupId, input.leaveTypeId, dates, input.isHalfDay);
      if (input.isHalfDay && !entry.allowsHalfDay) {
        throw new ApiError(422, "INVALID_HALF_DAY", "This leave policy allows full-day leave only.");
      }
      policySnapshot = { ...policySnapshot, name: entry.name, isPaid: entry.isPaid, annualAllowance: entry.days,
        accrual: frequency === "YEARLY" ? "ANNUAL" : "MONTHLY", allowCarryForward: carryForward, groupId };
    } else if (policySnapshot.isPaid || policySnapshot.annualAllowance > 0 || carryOnly) {
      if (carryOnly) policySnapshot = { ...policySnapshot, carryOnly: true, annualAllowance: 0, accrual: "ANNUAL" };
      for (const period of leavePeriods(dates, input.isHalfDay)) {
        const allowance = await getEmployeeLeaveAllowance(db, empRow.id, input.leaveTypeId, period.throughDate, policySnapshot);
        if (allowance.usedDays + period.days > allowance.accruedDays) {
          throw new ApiError(422, "INSUFFICIENT_LEAVE_BALANCE", "The requested days exceed your available leave balance.");
        }
      }
    }
  }

  return { dates, type, policySnapshot, checkGroup, expectedGroup, transitionsAvailable };
}

async function createEmployeeLeaveRequest(
  context: Context<AppBindings>, empRow: LeaveRequestEmployee, input: z.infer<typeof createLeaveRequestSchema>,
  expectedPaid?: boolean, files: File[] = [], allowLegacyUnpaid = false,
) {
  const db = context.env.DB;
  const { dates, type, policySnapshot, checkGroup, expectedGroup, transitionsAvailable } = await validateEmployeeLeaveSelection(context, empRow, input, undefined, allowLegacyUnpaid);
  if (expectedPaid !== undefined && expectedPaid !== (policySnapshot?.isPaid ?? Boolean(type.is_paid))) {
    throw new ApiError(422, "INVALID_LEAVE_TYPE", "Select a leave type matching the attendance marking.");
  }

  const id = crypto.randomUUID();
  const attachments: LeaveAttachment[] = [];
  try {
    for (const file of files) {
      const attachmentId = crypto.randomUUID();
      const prepared = await prepareR2Upload(context.env.IMAGES, file, `employee-leave/${id}/${attachmentId}`);
      await context.env.DOCUMENTS.put(prepared.r2Key, prepared.body, { httpMetadata: { contentType: prepared.contentType } });
      attachments.push({ id: attachmentId, key: prepared.r2Key, name: prepared.fileName, contentType: prepared.contentType });
    }
    const result = await db.prepare(
      `INSERT INTO leave_requests (
        id, employee_id, leave_type_id, start_date, end_date, is_half_day, half_day_session, total_days, reason, status, policy_snapshot
      ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?
      WHERE NOT EXISTS (
        SELECT 1 FROM leave_requests WHERE employee_id = ? AND status IN ('PENDING', 'APPROVED')
          AND start_date <= ? AND end_date >= ?
      ) ${transitionsAvailable ? `AND NOT EXISTS (
        SELECT 1 FROM employee_leave_balance_transitions
        WHERE employee_id = ? AND source_group_id IS ? AND effective_on > ?
      ) AND NOT EXISTS (SELECT 1 FROM employee_leave_policy_transition_schedule
        WHERE employee_id = ? AND finalized_at IS NULL AND cancelled_at IS NULL AND effective_on <= ?)` : ""} ${checkGroup ? `AND NOT EXISTS (
        SELECT 1 FROM json_each(?) day WHERE ? IS NOT (
          SELECT a.group_id FROM employee_leave_policy_assignments a
          WHERE a.employee_id = ? AND a.effective_on <= day.value ORDER BY a.effective_on DESC LIMIT 1
        )
      )` : ""}`,
    ).bind(
      id, empRow.id, input.leaveTypeId, input.startDate, input.endDate, input.isHalfDay ? 1 : 0,
      input.halfDaySession ?? null, input.isHalfDay ? 0.5 : dates.length, input.reason,
      policySnapshot ? JSON.stringify({ ...policySnapshot, ...(attachments.length && { attachments }) }) : null, empRow.id, input.endDate, input.startDate,
      ...(transitionsAvailable ? [empRow.id, policySnapshot?.groupId ?? null, input.startDate, empRow.id, input.endDate] : []),
      ...(checkGroup ? [JSON.stringify(dates), expectedGroup, empRow.id] : []),
    ).run();

    if (!result.meta.changes) {
      throw new ApiError(409, "LEAVE_OVERLAP", "You already have a pending or approved leave request covering these dates.");
    }
  } catch (error) {
    // An uncertain database response may still have committed the request.
    if (attachments.length) {
      const saved = await db.prepare("SELECT id FROM leave_requests WHERE id = ?").bind(id).first().catch(() => true);
      if (!saved) await Promise.allSettled(attachments.map(({ key }) => context.env.DOCUMENTS.delete(key)));
    }
    throw error;
  }
  if (expectedPaid !== undefined) {
    await writeActivityLog(db, {
      actorId: context.get("user").id, action: "EMPLOYEE_MANUAL_LEAVE_REQUESTED", entityType: "leave_request",
      entityId: id, summary: "Recorded manual leave for approval", metadata: { employeeId: empRow.id, date: input.startDate },
    });
  }
  return context.json({ success: true, id }, 201);
}

employeeAttendanceRoutes.get("/leave/requests/:id/approval-types", requirePlanFeature("employee_attendance_automation"), async (context) => {
  if (!canReviewLeave(context.get("user"))) throw new ApiError(403, "FORBIDDEN", "Only administrators can review leave requests.");
  const db = context.env.DB;
  const request = await db.prepare(`SELECT lr.employee_id AS employeeId, lr.start_date AS startDate, lr.is_half_day AS halfDay,
    lr.leave_type_id AS requestedTypeId, COALESCE(json_extract(lr.policy_snapshot, '$.name'), lt.name) AS requestedTypeName
    FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.id = ? AND lr.status = 'PENDING'`)
    .bind(context.req.param("id")).first<{ employeeId: string; startDate: string; halfDay: number; requestedTypeId: string; requestedTypeName: string }>();
  if (!request) throw new ApiError(404, "NOT_FOUND", "Pending leave request not found.");
  await applyDueLeavePolicyChange(db, request.employeeId, getKolkataTodayIso());
  const { balances } = await readEmployeeLeaveBalances(db, request.employeeId, request.startDate, true);
  const items = balances.filter((balance) => !request.halfDay || balance.allowsHalfDay)
    .map((balance) => ({ id: balance.leaveTypeId, name: balance.name }));
  if (!items.some(({ id }) => id === request.requestedTypeId)) {
    items.unshift({ id: request.requestedTypeId, name: request.requestedTypeName });
  }
  context.header("Cache-Control", "private, no-store");
  return context.json({ items });
});

async function notifyLeaveDecision(db: D1Database, employeeId: string, requestId: string, status: "APPROVED" | "REJECTED", name: string) {
  const userId = await getEmployeeUserId(db, employeeId);
  if (userId) await createNotification(db, { userId, type: `LEAVE_${status}`, title: `Leave ${status.toLowerCase()}`,
    message: status === "APPROVED" ? `Your leave request was approved as ${name}.` : `Your ${name} request was rejected.`,
    targetPath: "/my-attendance", dedupeKey: `leave-review-${requestId}` });
}

employeeAttendanceRoutes.post("/leave/requests/:id/review", async (context) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (!canReviewLeave(user)) throw new ApiError(403, "FORBIDDEN", "Only administrators can review leave requests.");

  const id = context.req.param("id");
  const input = await parseJson(context, reviewLeaveRequestSchema.extend({ approvedLeaveTypeId: z.string().trim().min(1).optional() }));
  const db = context.env.DB;
  const req = await db.prepare(
    `SELECT lr.*, lt.is_paid AS isPaid, lt.name AS leaveTypeName, lt.annual_allowance AS annualAllowance
     FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.id = ?`,
  ).bind(id).first<any>();
  if (!req) throw new ApiError(404, "NOT_FOUND", "Leave request not found");
  assertIndependentEmploymentAction(user, req.employee_id);
  if (req.status !== "PENDING") throw new ApiError(409, "ALREADY_REVIEWED", "This leave request has already been reviewed.");

  const plan = await getActivePlan(context);
  const business = plan.features.includes("employee_attendance_automation");
  const requested = readAttendanceJson<LeaveRequestSnapshot>(req.policy_snapshot);
  const requestedType = { id: req.leave_type_id as string, name: requested?.name ?? String(req.leaveTypeName) };
  const notify = async (name: string) => {
    if (business) await notifyLeaveDecision(db, req.employee_id, id, input.status, name).catch((error) => {
      console.error("Leave decision notification failed", error);
    });
  };
  const now = new Date().toISOString();
  if (input.status === "REJECTED") {
    const date = getKolkataTodayIso();
    const transitionsAvailable = await hasAttendancePolicyTransitions(db);
    if (transitionsAvailable) await applyDueLeavePolicyChange(db, req.employee_id, date);
    const reviewToken = crypto.randomUUID();
    const release = transitionsAvailable ? await prepareRejectedLeaveRelease(db, id, reviewToken, date) : undefined;
    const [result] = await db.batch([
      db.prepare(`UPDATE leave_requests SET status = 'REJECTED', reviewed_by = ?, review_remarks = ?, reviewed_at = ?,
        review_token = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'PENDING'
        ${transitionsAvailable && !release ? `AND NOT EXISTS (
          SELECT 1 FROM employee_leave_transition_reservations WHERE request_id = leave_requests.id AND released_on IS NULL
        )` : ""}`)
        .bind(user.id, input.reviewRemarks, now, reviewToken, id),
      ...(release ? [release] : []),
    ]);
    if (!result?.meta.changes) throw new ApiError(409, "LEAVE_REVIEW_CONFLICT", "The request or its reserved leave balance changed. Refresh and retry.");
    await notify(requestedType.name);
    return context.json({ success: true, status: input.status });
  }

  if (business) await applyDueLeavePolicyChange(db, req.employee_id, getKolkataTodayIso());
  const dates = requested?.dates ?? leaveDateRange(req.start_date, req.end_date);
  const months = [...new Set(dates.map((date) => date.slice(0, 7)))];
  const finalTypeId = input.approvedLeaveTypeId ?? requestedType.id;
  let policy = requested;
  let finalSnapshot = req.policy_snapshot;
  let selectedGroup: { expectedGroup: string | null } | undefined;
  if (finalTypeId !== requestedType.id) {
    if (!business) throw new ApiError(422, "LEAVE_TYPE_CHANGE_UNAVAILABLE", "This request cannot change leave type.");
    const employee = await db.prepare(`SELECT e.id, e.department_id AS departmentId, e.employment_status AS employmentStatus,
      u.is_active AS userActive FROM employees e JOIN users u ON u.id = e.user_id WHERE e.id = ?`).bind(req.employee_id).first<LeaveRequestEmployee>();
    if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
    const selection = await validateEmployeeLeaveSelection(context, employee, {
      leaveTypeId: finalTypeId, startDate: req.start_date, endDate: req.end_date, isHalfDay: Boolean(req.is_half_day),
      halfDaySession: req.half_day_session,
    }, dates);
    policy = { ...selection.policySnapshot!, manualAttendance: requested?.manualAttendance ?? selection.policySnapshot?.manualAttendance,
      requestedType, attachments: requested?.attachments };
    finalSnapshot = JSON.stringify(policy);
    if (selection.checkGroup) selectedGroup = { expectedGroup: selection.expectedGroup };
  }
  const currentMode = await getEmployeeAttendanceMode(db, plan);
  const commitmentCutover = policy?.groupId && finalTypeId === requestedType.id && await hasAttendancePolicyTransitions(db)
    ? await db.prepare(`SELECT MIN(effective_on) AS date FROM (
        SELECT effective_on FROM employee_leave_balance_transitions
        WHERE employee_id = ?1 AND source_group_id = ?2 AND datetime(created_at) >= datetime(?3)
        UNION ALL
        SELECT effective_on FROM employee_leave_policy_transition_schedule WHERE employee_id = ?1
          AND target_group_id = ?2 AND id LIKE 'superseded:%' AND datetime(cancelled_at) >= datetime(?3)
          AND effective_on <= ?4
        UNION ALL
        SELECT a.effective_on FROM employee_leave_policy_assignments a WHERE a.employee_id = ?1 AND a.group_id IS NULL
          AND (SELECT group_id FROM employee_leave_policy_assignments WHERE employee_id = ?1 AND effective_on < a.effective_on
               ORDER BY effective_on DESC LIMIT 1) = ?2 AND a.effective_on <= ?4
      )`).bind(req.employee_id, policy.groupId, req.created_at, req.end_date).first<string>("date")
    : null;
  const groupUsage = policy?.groupId
    ? await readGroupedLeaveAllowance(db, req.employee_id, policy.groupId, finalTypeId, dates, Boolean(req.is_half_day), true, commitmentCutover ?? undefined)
    : undefined;
  const periods = groupUsage ? [] : policy ? leavePeriods(dates, Boolean(req.is_half_day)) :
    [{ year: Number(req.start_date.slice(0, 4)), throughDate: req.end_date, days: Number(req.total_days) }];
  const carryUsage = policy?.carryOnly ? await db.prepare(`SELECT COALESCE(SUM(used_days), 0) AS total
    FROM employee_leave_balances WHERE employee_id = ? AND leave_type_id = ?`)
    .bind(req.employee_id, finalTypeId).first<number>("total") : null;
  const periodRows = await Promise.all(periods.map(async (period) => {
    const allowance = policy ? await getEmployeeLeaveAllowance(db, req.employee_id, finalTypeId, period.throughDate, policy) : null;
    const isLimited = policy && (policy.isPaid || policy.annualAllowance > 0 || policy.carryOnly);
    return {
      year: period.year, days: period.days, allocatedDays: allowance?.allocatedDays ?? Number(req.annualAllowance),
      maxUsed: isLimited && allowance ? allowance.accruedDays - period.days : null,
    };
  }));
  const balances = JSON.stringify(periodRows);
  const existing = await db.prepare(
    "SELECT * FROM employee_attendance_records WHERE employee_id = ? AND attendance_date IN (SELECT value FROM json_each(?))",
  ).bind(req.employee_id, JSON.stringify(dates)).all<any>();
  const byDate = new Map(existing.results?.map((row) => [row.attendance_date, row]));
  const salaryDatesEnabled = await hasSalaryDateOwnership(db);
  const approvedDays = await Promise.all(dates.map(async (date) => {
    const record = byDate.get(date);
    const snapshot = readShiftSnapshot(record?.shift_snapshot);
    const leaveMode = record?.check_in_mode ?? (snapshot?.manualSchedule ? "MANUAL"
      : policy?.manualAttendance === undefined ? currentMode : policy.manualAttendance ? "MANUAL" : "AUTOMATED");
    const entitled = plan.features.includes("employee_attendance_automation");
    const manual = entitled && leaveMode === "MANUAL";
    const automated = entitled && leaveMode === "AUTOMATED";
    const leave: EmployeeApprovedLeave = {
      requestId: id, name: policy?.name ?? req.leaveTypeName, isPaid: policy?.isPaid ?? Boolean(req.isPaid),
      units: req.is_half_day ? 0.5 : 1, session: req.half_day_session,
    };
    const manualSchedule = manual && !snapshot?.manualSchedule ? await resolveManualSchedule(db, req.employee_id, date) : undefined;
    const recordedHalf = manual && leave.units === 0.5 && record?.status?.startsWith("HALF_DAY");
    const workedHalf = leave.session === "FIRST_HALF" ? "HALF_DAY_SECOND_HALF" : "HALF_DAY_FIRST_HALF";
    if (manual && (record?.status === "FULL_DAY" ||
        (recordedHalf && record?.status !== "HALF_DAY" && record?.status !== workedHalf) ||
        (leave.units === 1 && (record?.status?.startsWith("HALF_DAY") || (snapshot?.manualOvertime ?? 0) > 0)))) {
      throw new ApiError(409, "LEAVE_ATTENDANCE_CONFLICT", "Resolve the recorded work before approving this leave.");
    }
    return {
      date,
      status: recordedHalf ? workedHalf : approvedLeaveStatus(leave, date, automated ? snapshot?.shift : undefined,
        record?.check_in_time, record?.check_out_time, record?.total_working_minutes,
        automated ? snapshot?.workingHours : undefined, snapshot?.workedExcluded),
      metadata: automated || manual || (policy?.groupId && leave.units === 0.5) ? JSON.stringify(leave) : null,
      manual: Boolean(manual),
      automated,
      recordedMode: manual ? "MANUAL" : automated && (salaryDatesEnabled || policy?.manualAttendance === false) ? "AUTOMATED" : null,
      snapshot: manual && (record?.shift_snapshot || manualSchedule) ? record?.shift_snapshot ?? JSON.stringify(manualSchedule) : null,
      checkOutTime: record?.check_out_time ?? null,
      checkInMode: record?.check_in_mode ?? null,
      previousStatus: record?.status ?? null, previousSnapshot: record?.shift_snapshot ?? null,
      recordId: crypto.randomUUID(),
    };
  }));

  const automatedMonths = [...new Set(approvedDays.filter((day) => day.automated).map((day) => day.date.slice(0, 7)))];
  const checkAutomatedLocks = async () => {
    for (const day of approvedDays.filter((entry) => entry.automated)) {
      const month = day.date.slice(0, 7);
      if (salaryDatesEnabled) await assertBusinessSalaryDate(db, req.employee_id, day.date);
      const { year, month: monthNumber } = parseAndValidateDate(`${month}-01`);
      const [editable, lock] = await Promise.all([
        db.prepare(`SELECT ${salaryDatesEnabled ? businessSalaryDateProtection("?1", "?2") : periodPayrollProtection} AS editable`)
          .bind(...(salaryDatesEnabled ? [req.employee_id, day.date] : [req.employee_id, month, year, monthNumber])).first<number>("editable"),
        readMonthlyAttendanceLock(db, req.employee_id, month),
      ]);
      if (!editable || lock?.action === "LOCK") {
        throw new ApiError(409, "ATTENDANCE_LOCKED", `Cannot approve leave: attendance or payroll for ${month} is protected.`);
      }
    }
  };
  await checkAutomatedLocks();

  // A per-review token lets every write share the same atomic approval transition.
  const token = crypto.randomUUID();
  const approvalTokenGuard = "EXISTS (SELECT 1 FROM leave_requests WHERE id = ? AND review_token = ?)";
  const preserveManual = "excluded.check_in_mode IS NOT 'MANUAL' AND (employee_attendance_records.verification_status IN ('ADMIN_OVERRIDE', 'ADMIN_RECORDED') OR (employee_attendance_records.attendance_source = 'ADMIN' AND COALESCE(employee_attendance_records.verification_status, '') NOT IN ('ADMIN_PUNCH_CORRECTION','ADMIN_NO_SHOW','AUTO_NO_SHOW') AND employee_attendance_records.status NOT IN ('UNMARKED', 'ON_WORKING')))";
  const [approved] = await db.batch([
    db.prepare(
      `UPDATE leave_requests SET status = 'APPROVED', reviewed_by = ?, review_remarks = ?, reviewed_at = ?,
         review_token = ?, leave_type_id = ?, policy_snapshot = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'PENDING' AND leave_type_id = ? AND policy_snapshot IS ?
         ${selectedGroup ? `AND NOT EXISTS (SELECT 1 FROM json_each(?) day WHERE ? IS NOT (
           SELECT a.group_id FROM employee_leave_policy_assignments a
           WHERE a.employee_id = leave_requests.employee_id AND a.effective_on <= day.value ORDER BY a.effective_on DESC LIMIT 1
         ))` : ""}
         AND NOT EXISTS (
           SELECT 1 FROM payroll_entries WHERE employee_id = ?
             AND printf('%04d-%02d', year, month) IN (SELECT value FROM json_each(?))
             AND status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')
         )
         ${automatedMonths.length ? `AND NOT EXISTS (
           SELECT 1 FROM json_each(?) period
           WHERE (SELECT action FROM automated_attendance_period_events
             WHERE employee_id = leave_requests.employee_id AND automated_attendance_period_events.period = period.value
             ORDER BY id DESC LIMIT 1) = 'LOCK'
           OR EXISTS (SELECT 1 FROM payroll_entries
             WHERE employee_id = leave_requests.employee_id AND printf('%04d-%02d', year, month) = period.value
               AND paid_amount_paise > 0)
           ${salaryDatesEnabled ? "" : `OR EXISTS (SELECT 1 FROM employee_salary_settlement_periods
             WHERE employee_id = leave_requests.employee_id AND printf('%04d-%02d', salary_year, salary_month) = period.value
               AND owner <> 'BUSINESS')`}
         )` : ""}
         ${salaryDatesEnabled && automatedMonths.length ? `AND NOT EXISTS (
           SELECT 1 FROM json_each(?) day WHERE NOT (${businessSalaryDateProtection("leave_requests.employee_id", "day.value")})
         )` : ""}
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?) p LEFT JOIN employee_leave_balances b
             ON b.employee_id = ? AND b.leave_type_id = ? AND b.year = json_extract(p.value, '$.year')
           WHERE COALESCE(b.used_days, 0) > json_extract(p.value, '$.maxUsed')
         )
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?) d LEFT JOIN employee_attendance_records ear
             ON ear.employee_id = ? AND ear.attendance_date = json_extract(d.value, '$.date')
           WHERE ear.check_out_time IS NOT json_extract(d.value, '$.checkOutTime')
              OR ear.check_in_mode IS NOT json_extract(d.value, '$.checkInMode')
              OR (json_extract(d.value, '$.manual') AND (ear.status IS NOT json_extract(d.value, '$.previousStatus')
                OR ear.shift_snapshot IS NOT json_extract(d.value, '$.previousSnapshot')))
         )
         ${groupUsage ? `AND ? = (SELECT COALESCE(SUM(used_days), 0) FROM employee_leave_period_usage
           WHERE employee_id = ? AND leave_type_id = ?)` : ""}
         ${policy?.carryOnly ? `AND ? = (SELECT COALESCE(SUM(used_days), 0) FROM employee_leave_balances
           WHERE employee_id = ? AND leave_type_id = ?)` : ""}
         ${!groupUsage && !policy?.carryOnly ? `AND NOT EXISTS (SELECT 1 FROM leave_requests later
           WHERE later.employee_id = leave_requests.employee_id AND later.leave_type_id = ?
             AND later.status = 'APPROVED' AND json_extract(later.policy_snapshot, '$.carryOnly') = 1
             AND substr(later.start_date, 1, 4) > substr(leave_requests.start_date, 1, 4))` : ""}`,
    ).bind(user.id, input.reviewRemarks, now, token, finalTypeId, finalSnapshot, id, requestedType.id, req.policy_snapshot,
      ...(selectedGroup ? [JSON.stringify(dates), selectedGroup.expectedGroup] : []), req.employee_id, JSON.stringify(months),
      ...(automatedMonths.length ? [JSON.stringify(automatedMonths)] : []),
      ...(salaryDatesEnabled && automatedMonths.length ? [JSON.stringify(approvedDays.filter((day) => day.automated).map(({ date }) => date))] : []), balances, req.employee_id, finalTypeId, JSON.stringify(approvedDays), req.employee_id,
      ...(groupUsage ? [groupUsage.usageTotal, req.employee_id, finalTypeId] : []),
      ...(policy?.carryOnly ? [carryUsage, req.employee_id, finalTypeId] : []),
      ...(!groupUsage && !policy?.carryOnly ? [finalTypeId] : [])),
    groupUsage ? db.prepare(`
      INSERT INTO employee_leave_period_usage (employee_id, leave_type_id, period_start, used_days)
      SELECT ?, ?, json_extract(value, '$.period'), json_extract(value, '$.days')
      FROM json_each(?) WHERE ${approvalTokenGuard}
      ON CONFLICT(employee_id, leave_type_id, period_start) DO UPDATE SET used_days = used_days + excluded.used_days`
    ).bind(req.employee_id, finalTypeId, JSON.stringify(groupUsage.periods), id, token) : db.prepare(
      `INSERT INTO employee_leave_balances (id, employee_id, leave_type_id, year, allocated_days, used_days)
       SELECT lower(hex(randomblob(16))), ?, ?, json_extract(value, '$.year'), json_extract(value, '$.allocatedDays'), json_extract(value, '$.days')
       FROM json_each(?) WHERE ${approvalTokenGuard}
       ON CONFLICT(employee_id, leave_type_id, year) DO UPDATE SET
         allocated_days = CASE WHEN ? THEN excluded.allocated_days ELSE employee_leave_balances.allocated_days END,
         used_days = employee_leave_balances.used_days + excluded.used_days, updated_at = CURRENT_TIMESTAMP`,
    ).bind(req.employee_id, finalTypeId, balances, id, token, policy ? 1 : 0),
    db.prepare(
      `INSERT INTO employee_attendance_records (
         id, employee_id, attendance_date, status, overtime_minutes, overtime_multiplier, remarks,
         marked_by, attendance_source, verification_status, approved_leave, check_in_mode, shift_snapshot
       )
       SELECT json_extract(value, '$.recordId'), ?, json_extract(value, '$.date'), json_extract(value, '$.status'),
              0, 'NONE', ?, ?, 'LEAVE_APPROVAL', 'ADMIN_MANUAL', json_extract(value, '$.metadata'),
              json_extract(value, '$.recordedMode'), json_extract(value, '$.snapshot')
       FROM json_each(?) WHERE ${approvalTokenGuard}
       ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
         status = CASE WHEN ${preserveManual} THEN employee_attendance_records.status
           WHEN excluded.check_in_mode IS NOT 'MANUAL' AND employee_attendance_records.check_in_time IS NOT NULL
             AND employee_attendance_records.check_out_time IS NULL AND json_extract(excluded.approved_leave, '$.units') = 0.5 THEN 'ON_WORKING'
           ELSE excluded.status END,
         approved_leave = excluded.approved_leave,
         check_in_mode = COALESCE(employee_attendance_records.check_in_mode, excluded.check_in_mode),
         shift_snapshot = COALESCE(employee_attendance_records.shift_snapshot, excluded.shift_snapshot),
         remarks = CASE WHEN ${preserveManual} THEN employee_attendance_records.remarks ELSE excluded.remarks END,
         attendance_source = CASE WHEN ${preserveManual} THEN employee_attendance_records.attendance_source ELSE 'LEAVE_APPROVAL' END,
         updated_at = CURRENT_TIMESTAMP`,
    ).bind(req.employee_id, `Approved ${policy?.name ?? req.leaveTypeName}: ${req.reason}`, user.id, JSON.stringify(approvedDays), id, token),
  ]);

  if (!approved?.meta.changes) {
    await checkAutomatedLocks();
    for (const month of months) {
      const lock = await isEmployeePayrollLocked(db, req.employee_id, Number(month.slice(0, 4)), Number(month.slice(5, 7)));
      if (lock.locked) throw new ApiError(400, "ATTENDANCE_LOCKED", `Cannot approve leave: payroll for ${month} is already ${lock.status}.`);
    }
    throw new ApiError(409, "LEAVE_APPROVAL_CONFLICT", "Leave balance, review status, or attendance changed. Refresh before approving.");
  }

  for (const month of months) {
    try {
      if (approvedDays.some((day) => day.date.startsWith(month) && day.recordedMode === "AUTOMATED")) {
        await refreshAutomatedAttendancePayroll(db, req.employee_id, month, plan, user.id);
      } else {
        await syncEmployeeMonthlyPayrollAttendance(db, req.employee_id, Number(month.slice(0, 4)), Number(month.slice(5, 7)), user.id, false, plan);
      }
    } catch {}
  }
  await notify(policy?.name ?? requestedType.name);
  return context.json({ success: true, status: input.status });
});

// ==========================================
// 0B. GET /api/employee-attendance/me
// Fetch current authenticated employee's self-attendance status,
// authorized work location(s), and personal attendance history
// ==========================================
employeeAttendanceRoutes.get("/me", async (context) => {
  const { empRow } = await assertEmployeeSelfIdentity(context);
  const { year, month } = context.req.query();
  const requestedMonth = year || month ? z.object({
    year: z.string().regex(/^\d{4}$/).refine((value) => Number(value) >= 2000 && Number(value) <= 2100),
    month: z.string().regex(/^(0?[1-9]|1[0-2])$/),
  }).safeParse({ year, month }) : null;
  if (requestedMonth && !requestedMonth.success) throw new ApiError(422, "INVALID_ATTENDANCE_PERIOD", "Select a valid attendance month.");
  const historyPeriod = requestedMonth?.success ? `${requestedMonth.data.year}-${requestedMonth.data.month.padStart(2, "0")}` : null;
  const now = new Date();
  const todayIso = getKolkataTodayIso(now);

  if (!empRow) {
    return context.json({
      hasEmployeeProfile: false,
      today: todayIso,
      employee: null,
      locationConfig: null,
      todayAttendance: null,
      activeAttendanceId: null,
      history: [],
    });
  }

  if (Number(empRow.userActive) !== 1 || empRow.employmentStatus !== "ACTIVE") {
    throw new ApiError(
      403,
      "ACCOUNT_INACTIVE",
      "Your employee account is inactive. Contact administrator.",
    );
  }

  const plan = await getActivePlan(context);
  const canViewOvertime = plan.features.includes("employee_attendance_automation");
  const activeAttendance = await findActiveAttendance(context.env.DB, empRow.id, todayIso);
  const [locationConfig, todayRecord, historyRes, settings] = await Promise.all([
    resolveEmployeeAuthorizedLocations(context.env.DB, empRow.id, plan),
    context.env.DB.prepare(
      `SELECT
        ear.id,
        ear.employee_id as employeeId,
        ear.attendance_date as attendanceDate,
        ${visibleSelfAttendanceStatus} AS status,
        ear.overtime_minutes as overtimeMinutes,
        ${canViewOvertime ? `${overtimeColumns}, ear.approved_leave AS approvedLeaveJson, ear.shift_snapshot AS shiftSnapshot,
          ear.geofence_results AS geofenceJson,
          ear.holiday_work_minutes AS holidayWorkMinutes, ear.weekly_off_work_minutes AS weeklyOffWorkMinutes,` : ""}
        ear.remarks,
        ear.marked_by as markedBy,
        u.display_name as markedByName,
        ear.attendance_source as attendanceSource,
        ear.gps_latitude as gpsLatitude,
        ear.gps_longitude as gpsLongitude,
        ear.gps_accuracy_meters as gpsAccuracyMeters,
        ear.authorized_location_type as authorizedLocationType,
        ear.authorized_project_id as authorizedProjectId,
        ear.authorized_location_name as authorizedLocationName,
        ear.distance_meters as distanceMeters,
        ear.gps_verified_at as gpsVerifiedAt,
        ear.verification_status as verificationStatus,
        ear.check_in_time as checkInTime,
        ear.check_out_time as checkOutTime,
        ear.check_in_latitude as checkInLatitude,
        ear.check_in_longitude as checkInLongitude,
        ear.check_out_latitude as checkOutLatitude,
        ear.check_out_longitude as checkOutLongitude,
        ear.check_in_address as checkInAddress,
        ear.check_out_address as checkOutAddress,
        CASE WHEN ear.check_in_photo_r2_key IS NOT NULL THEN 1 ELSE 0 END as hasCheckInPhoto,
        CASE WHEN ear.check_out_photo_r2_key IS NOT NULL THEN 1 ELSE 0 END as hasCheckOutPhoto,
        ear.total_working_minutes as totalWorkingMinutes,
        ear.is_late_check_in as isLateCheckIn,
        ear.late_minutes as lateMinutes,
        ear.is_early_checkout as isEarlyCheckout,
        ear.early_minutes as earlyMinutes,
        ear.created_at as createdAt,
        ear.updated_at as updatedAt
       FROM employee_attendance_records ear
       LEFT JOIN users u ON u.id = ear.marked_by
       LEFT JOIN shifts s ON s.id = ear.shift_id
       WHERE ear.employee_id = ?2 AND ear.attendance_date = ?3`,
    )
      .bind(now.toISOString(), empRow.id, activeAttendance?.attendance_date ?? todayIso)
      .first<any>(),
    context.env.DB.prepare(
      `SELECT
        ear.id,
        ear.employee_id as employeeId,
        ear.attendance_date as attendanceDate,
        ${visibleSelfAttendanceStatus} AS status,
        ear.overtime_minutes as overtimeMinutes,
        ${canViewOvertime ? `${overtimeColumns}, ear.approved_leave AS approvedLeaveJson, ear.shift_snapshot AS shiftSnapshot,
          ear.geofence_results AS geofenceJson,
          ear.holiday_work_minutes AS holidayWorkMinutes, ear.weekly_off_work_minutes AS weeklyOffWorkMinutes,` : ""}
        ear.remarks,
        ear.marked_by as markedBy,
        u.display_name as markedByName,
        ear.attendance_source as attendanceSource,
        ear.authorized_location_type as authorizedLocationType,
        ear.authorized_project_id as authorizedProjectId,
        ear.authorized_location_name as authorizedLocationName,
        ear.distance_meters as distanceMeters,
        ear.gps_verified_at as gpsVerifiedAt,
        ear.verification_status as verificationStatus,
        ear.check_in_time as checkInTime,
        ear.check_out_time as checkOutTime,
        ear.check_in_latitude as checkInLatitude,
        ear.check_in_longitude as checkInLongitude,
        ear.check_out_latitude as checkOutLatitude,
        ear.check_out_longitude as checkOutLongitude,
        ear.check_in_address as checkInAddress,
        ear.check_out_address as checkOutAddress,
        CASE WHEN ear.check_in_photo_r2_key IS NOT NULL THEN 1 ELSE 0 END as hasCheckInPhoto,
        CASE WHEN ear.check_out_photo_r2_key IS NOT NULL THEN 1 ELSE 0 END as hasCheckOutPhoto,
        ear.total_working_minutes as totalWorkingMinutes,
        ear.is_late_check_in as isLateCheckIn,
        ear.late_minutes as lateMinutes,
        ear.is_early_checkout as isEarlyCheckout,
        ear.early_minutes as earlyMinutes,
        ear.created_at as createdAt
       FROM employee_attendance_records ear
       LEFT JOIN users u ON u.id = ear.marked_by
       LEFT JOIN shifts s ON s.id = ear.shift_id
       WHERE ear.employee_id = ?2 AND (?3 IS NULL OR substr(ear.attendance_date, 1, 7) = ?3)
       ORDER BY ear.attendance_date DESC
       LIMIT 60`,
    )
      .bind(now.toISOString(), empRow.id, historyPeriod)
      .all<any>(),
    canViewOvertime ? context.env.DB.prepare("SELECT * FROM attendance_settings WHERE id = 'default'").first<any>() : null,
  ]);

  const automated = resolveEmployeeAttendanceMode(plan) === "AUTOMATED";
  const geofenceRules = automated ? readEmployeeGeofenceRules(settings?.geofence_rules) : undefined;
  const verification = await readEmployeePunchVerification(context.env.DB, settings, automated, empRow.id);
  const checkoutAutomated = activeAttendance ? getSessionAttendanceMode(plan, activeAttendance, automated ? "AUTOMATED" : "MANUAL") === "AUTOMATED" : automated;
  const checkoutVerification = checkoutAutomated === automated ? verification
    : await readEmployeePunchVerification(context.env.DB, settings, checkoutAutomated, empRow.id);
  const geofenceCheckInEnabled = Boolean(geofenceRules?.enabled && geofenceRules.validateCheckIn && !verification.geofenceExempt);
  const geofenceCheckOut = readShiftSnapshot(activeAttendance?.shift_snapshot)?.geofence;
  const history = historyRes.results ?? [];
  const firstDate = history.at(-1)?.attendanceDate ?? todayIso;
  const lastDate = history[0]?.attendanceDate ?? todayIso;
  const reports = plan.features.includes("employee_attendance_automation")
    ? await getEmployeePunctualityReports(context.env.DB, firstDate, lastDate, empRow.id)
    : null;

  const activeOvertime = automated ? await activeOvertimeSession(context.env.DB, empRow.id, now.toISOString()) : null;
  const canStartOvertime = automated && !activeAttendance && !activeOvertime && await hasOvertimeSessions(context.env.DB) &&
    Boolean(await readOvertimeOrigin(context.env.DB, empRow.id,
      await resolvePunchShift(context.env.DB, await getEmployeeShift(context.env.DB, empRow.id, empRow.departmentId), now, true), now));
  return context.json({
    hasEmployeeProfile: true,
    today: todayIso,
    employee: {
      id: empRow.id,
      employeeCode: empRow.employeeCode,
      fullName: empRow.fullName,
      email: empRow.email,
      designation: empRow.designation,
      departmentId: empRow.departmentId,
      department: empRow.departmentName,
      role: empRow.role,
    },
    locationConfig: {
      locationType: locationConfig.locationType,
      isConfigured: locationConfig.isConfigured,
      allowedRadiusMeters: locationConfig.allowedRadiusMeters,
      maxAccuracyMeters: locationConfig.maxAccuracyMeters,
      locations: locationConfig.locations.map((loc) => ({
        locationType: loc.locationType,
        projectId: loc.projectId,
        projectCode: loc.projectCode,
        name: loc.name,
        address: loc.address,
        isConfigured: loc.isConfigured,
      })),
    },
    activeOvertimeId: activeOvertime?.id ?? null,
    canStartOvertime,
    ...((activeOvertime || canStartOvertime) && { overtimeCaptureRequirements: employeePunchCaptureRequirements(verification, verification,
      geofenceCheckInEnabled, Boolean(geofenceRules?.enabled && geofenceRules.validateCheckOut && !verification.geofenceExempt)) }),
    geofenceCheckInEnabled,
    ...((automated || checkoutAutomated) && { captureRequirements: employeePunchCaptureRequirements(verification,
      checkoutVerification, geofenceCheckInEnabled, Boolean(geofenceCheckOut?.validateCheckOut &&
        !geofenceCheckOut.exempt && !checkoutVerification.geofenceExempt)) }),
    todayAttendance: todayRecord ? {
      ...todayRecord,
      approvedLeaveJson: undefined, shiftSnapshot: undefined, geofenceJson: undefined,
      geofence: readAttendanceJson<EmployeeGeofenceResults>(todayRecord.geofenceJson),
      approvedLeave: readAttendanceJson<EmployeeApprovedLeave>(todayRecord.approvedLeaveJson),
      calendarDay: readShiftSnapshot(todayRecord.shiftSnapshot)?.calendarDay,
      hasCheckInPhoto: Boolean(todayRecord.hasCheckInPhoto),
      hasCheckOutPhoto: Boolean(todayRecord.hasCheckOutPhoto),
      punctuality: reports?.get(todayRecord.id),
      overtime: canViewOvertime ? formatEmployeeOvertime(todayRecord) : undefined,
    } : null,
    activeAttendanceId: activeAttendance?.id ?? null,
    history: history.map((record) => ({
      punctuality: reports?.get(record.id),
      overtime: canViewOvertime ? formatEmployeeOvertime(record) : undefined,
      ...record,
      approvedLeaveJson: undefined, shiftSnapshot: undefined, geofenceJson: undefined,
      geofence: readAttendanceJson<EmployeeGeofenceResults>(record.geofenceJson),
      approvedLeave: readAttendanceJson<EmployeeApprovedLeave>(record.approvedLeaveJson),
      calendarDay: readShiftSnapshot(record.shiftSnapshot)?.calendarDay,
      hasCheckInPhoto: Boolean(record.hasCheckInPhoto),
      hasCheckOutPhoto: Boolean(record.hasCheckOutPhoto),
    })),
  });
});

employeeAttendanceRoutes.get("/records/:recordId/:capture/photo", async (context) => {
  const user = context.get("user");
  const capture = context.req.param("capture");
  if (capture !== "check-in" && capture !== "check-out") {
    throw new ApiError(404, "PHOTO_NOT_FOUND", "Attendance photo not found.");
  }
  const record = await context.env.DB.prepare(
    `SELECT ear.employee_id as employeeId, e.user_id as employeeUserId, ear.check_in_mode AS mode,
            ear.check_in_photo_r2_key as checkInPhotoKey,
            ear.check_out_photo_r2_key as checkOutPhotoKey
       FROM employee_attendance_records ear
       JOIN employees e ON e.id = ear.employee_id
      WHERE ear.id = ?`,
  ).bind(context.req.param("recordId")).first<any>();
  const reviewerScope = record?.mode === "AUTOMATED" && !isAdministrativeRole(user.role) &&
    record.employeeUserId !== user.id && canReviewEmployeeAttendance(user) && hasWorkspaceModule(user, "attendance_workspace")
    ? await resolveAuthorizedEmployeeScope(context) : undefined;
  if (!record || (record.employeeUserId !== user.id &&
    !(isAdministrativeRole(user.role) && hasWorkspaceModule(user, "attendance_workspace")) &&
    !reviewerScope?.has(record.employeeId))) {
    throw new ApiError(404, "PHOTO_NOT_FOUND", "Attendance photo not found.");
  }
  const key = capture === "check-in" ? record.checkInPhotoKey : record.checkOutPhotoKey;
  if (!key) throw new ApiError(404, "PHOTO_NOT_FOUND", "Attendance photo not found.");
  const object = await context.env.DOCUMENTS.get(key);
  if (!object) throw new ApiError(404, "PHOTO_NOT_FOUND", "Attendance photo not found.");
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(object.body, { headers });
});

// ==========================================
// 0C. POST /api/employee-attendance/self-verify & POST /api/employee-attendance/self
// Preview the GPS verification result without marking attendance.
// ==========================================
employeeAttendanceRoutes.post("/self-verify", async (context) => {
  const { user, empRow } = await assertEmployeeSelfIdentity(context);
  if (!empRow) {
    throw new ApiError(
      403,
      "EMPLOYEE_PROFILE_REQUIRED",
      "No regular employee profile is linked to your account.",
    );
  }

  if (Number(empRow.userActive) !== 1 || empRow.employmentStatus !== "ACTIVE") {
    throw new ApiError(
      403,
      "ACCOUNT_INACTIVE",
      "Inactive or disabled employees cannot mark attendance.",
    );
  }

  const todayIso = getKolkataTodayIso();
  const input = await parseJson(context, selfGpsAttendanceSchema);

  // Security check: Employee cannot mark attendance for another employee
  if (input.employeeId && input.employeeId !== empRow.id) {
    await recordGpsAttempt(context.env.DB, {
      employeeId: empRow.id,
      userId: user.id,
      attendanceDate: todayIso,
      submittedLatitude: input.latitude,
      submittedLongitude: input.longitude,
      submittedAccuracy: input.accuracy,
      authorizedLocationType: null,
      authorizedProjectId: null,
      authorizedLocationName: null,
      distanceMeters: null,
      outcome: "REJECTED",
      rejectionReason: `Spoofed employeeId attempt (${input.employeeId})`,
    });
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Employees can mark attendance only for themselves.",
    );
  }

  // Rate limit repeated failed GPS attempts (max 10 failed attempts in 15 minutes)
  const countRecentFailures = (timestamp: "attempted_at" | "created_at") => context.env.DB.prepare(
    `SELECT COUNT(*) as count
     FROM employee_attendance_gps_attempts
     WHERE employee_id = ?
       AND outcome NOT IN ('VERIFIED', 'GEOFENCE_BLOCKED')
       AND ${timestamp} >= datetime('now', '-15 minutes')`,
  ).bind(empRow.id).first<{ count: number }>();
  const recentFailures = await countRecentFailures("attempted_at").catch(() => countRecentFailures("created_at"));

  if (Number(recentFailures?.count ?? 0) >= 10) {
    throw new ApiError(
      429,
      "TOO_MANY_ATTEMPTS",
      "Too many failed GPS attendance attempts. Please wait 15 minutes before trying again.",
    );
  }

  const existingToday = await context.env.DB.prepare(
    "SELECT id FROM employee_attendance_records WHERE employee_id = ? AND attendance_date = ?",
  ).bind(empRow.id, todayIso).first();

  // Validate coordinate sanity (reject Null Island 0,0)
  if (!hasValidGpsCoordinates(input.latitude, input.longitude)) {
    await recordGpsAttempt(context.env.DB, {
      employeeId: empRow.id,
      userId: user.id,
      attendanceDate: todayIso,
      submittedLatitude: input.latitude,
      submittedLongitude: input.longitude,
      submittedAccuracy: input.accuracy,
      authorizedLocationType: null,
      authorizedProjectId: null,
      authorizedLocationName: null,
      distanceMeters: null,
      outcome: "REJECTED",
      rejectionReason: "Invalid or Null-Island (0,0) GPS coordinates",
    });
    throw new ApiError(
      400,
      "INVALID_GPS_COORDINATES",
      "Invalid GPS coordinates received. Please enable high-accuracy location services.",
    );
  }

  // Validate timestamp freshness (reject readings older than 120 seconds or > 30s in future)
  const observedMs =
    typeof input.observedAt === "number"
      ? input.observedAt
      : Date.parse(String(input.observedAt));

  if (!Number.isFinite(observedMs)) {
    throw new ApiError(
      400,
      "INVALID_GPS_TIMESTAMP",
      "A valid GPS observation timestamp is required.",
    );
  }

  const ageMs = Date.now() - observedMs;
  if (ageMs > EMPLOYEE_ATTENDANCE_MAX_AGE_MS || ageMs < -30_000) {
    await recordGpsAttempt(context.env.DB, {
      employeeId: empRow.id,
      userId: user.id,
      attendanceDate: todayIso,
      submittedLatitude: input.latitude,
      submittedLongitude: input.longitude,
      submittedAccuracy: input.accuracy,
      authorizedLocationType: null,
      authorizedProjectId: null,
      authorizedLocationName: null,
      distanceMeters: null,
      outcome: "STALE_COORDS",
      rejectionReason: `Stale GPS reading (ageMs=${Math.round(ageMs)})`,
    });
    throw new ApiError(
      400,
      "STALE_GPS_READING",
      "GPS location reading has expired. Please refresh your location and try again.",
    );
  }

  // Resolve employee's authorized work location(s) from database
  const planInfo = await getActivePlan(context);
  const locationConfig = await resolveEmployeeAuthorizedLocations(context.env.DB, empRow.id, planInfo);

  if (resolveEmployeeAttendanceMode(planInfo) === "AUTOMATED") {
    assertSelfAttendanceAllowed(locationConfig);
    const settings = await context.env.DB.prepare("SELECT * FROM attendance_settings WHERE id = 'default'").first<any>();
    const verification = await readEmployeePunchVerification(context.env.DB, settings, true, empRow.id);
    const workplace = punchWorkplacePolicy(settings, locationConfig, verification.geofenceExempt, readEmployeeGeofenceRules(settings?.geofence_rules));
    const result = verifyEmployeePunch(verification, input, isApprovedPunchIp(trustedPunchIp(context.req.raw), settings?.allowed_ips),
      workplace, workplace.validateCheckIn && !verification.liveTracking ? workplace : undefined, true);
    const evidence = result.blocked ?? result.workplace;
    return context.json({
      verified: !result.blocked,
      statusLabel: evidence ? employeeGeofenceMessages[evidence.status] : "Verification passed",
      distanceMeters: evidence?.distanceMeters ?? null,
      allowedRadiusMeters: evidence?.location?.radiusMeters ?? locationConfig.allowedRadiusMeters,
      accuracyMeters: input.accuracy,
      authorizedLocationType: evidence?.location?.type ?? null,
      authorizedProjectId: evidence?.location?.projectId ?? null,
      authorizedLocationName: evidence?.location?.name ?? null,
      alreadyMarkedToday: Boolean(existingToday),
      message: evidence ? employeeGeofenceMessages[evidence.status] : "Verification passed.",
    });
  }

  // Case D: Missing GPS Configuration -> block attendance
  if (!locationConfig.isConfigured || locationConfig.configuredLocations.length === 0) {
    await recordGpsAttempt(context.env.DB, {
      employeeId: empRow.id,
      userId: user.id,
      attendanceDate: todayIso,
      submittedLatitude: input.latitude,
      submittedLongitude: input.longitude,
      submittedAccuracy: input.accuracy,
      authorizedLocationType: locationConfig.locationType,
      authorizedProjectId: locationConfig.locations[0]?.projectId ?? null,
      authorizedLocationName: locationConfig.locations[0]?.name ?? null,
      distanceMeters: null,
      outcome: "MISSING_CONFIG",
      rejectionReason: "Attendance location not configured",
    });
    throw new ApiError(
      422,
      "LOCATION_NOT_CONFIGURED",
      "Attendance location not configured. Contact administrator.",
    );
  }

  // Validate GPS accuracy threshold
  if (input.accuracy > locationConfig.maxAccuracyMeters) {
    await recordGpsAttempt(context.env.DB, {
      employeeId: empRow.id,
      userId: user.id,
      attendanceDate: todayIso,
      submittedLatitude: input.latitude,
      submittedLongitude: input.longitude,
      submittedAccuracy: input.accuracy,
      authorizedLocationType: locationConfig.locationType,
      authorizedProjectId: locationConfig.configuredLocations[0]?.projectId ?? null,
      authorizedLocationName: locationConfig.configuredLocations[0]?.name ?? null,
      distanceMeters: null,
      outcome: "LOW_ACCURACY",
      rejectionReason: `Insufficient GPS accuracy: ${Math.round(input.accuracy)}m > ${locationConfig.maxAccuracyMeters}m`,
    });
    throw new ApiError(
      400,
      "INSUFFICIENT_GPS_ACCURACY",
      `GPS accuracy is too low (±${Math.round(input.accuracy)} meters; required within ±${locationConfig.maxAccuracyMeters} meters). Please move to an open area and try again.`,
    );
  }

  // Calculate geodesic Haversine distance to all configured authorized locations on the server
  let closestLocation = locationConfig.configuredLocations[0]!;
  let minDistance = calculateHaversineDistanceMeters(
    input.latitude,
    input.longitude,
    closestLocation.latitude!,
    closestLocation.longitude!,
  );

  for (let i = 1; i < locationConfig.configuredLocations.length; i++) {
    const candidate = locationConfig.configuredLocations[i]!;
    const dist = calculateHaversineDistanceMeters(
      input.latitude,
      input.longitude,
      candidate.latitude!,
      candidate.longitude!,
    );
    if (dist < minDistance) {
      minDistance = dist;
      closestLocation = candidate;
    }
  }

  const distanceMeters = Math.round(minDistance * 10) / 10;
  const allowedRadiusMeters = locationConfig.allowedRadiusMeters;
  const isWithinRadius = distanceMeters <= allowedRadiusMeters;

  return context.json({
    verified: isWithinRadius,
    statusLabel: isWithinRadius
      ? "Within Authorized Location"
      : "Outside Authorized Location",
    distanceMeters,
    allowedRadiusMeters,
    accuracyMeters: Math.round(input.accuracy * 10) / 10,
    authorizedLocationType: closestLocation.locationType,
    authorizedProjectId: closestLocation.projectId,
    authorizedLocationName: closestLocation.name,
    authorizedLocationAddress: closestLocation.address,
    alreadyMarkedToday: Boolean(existingToday),
    message: isWithinRadius
      ? `Verified within ${allowedRadiusMeters} meters (${distanceMeters} meters from ${closestLocation.name}).`
      : `Attendance verification failed. You must be within ${allowedRadiusMeters} meters of your company office or assigned project site.`,
  });
});

// Legacy clients enter the same punch flow and must meet the same capture policy.
employeeAttendanceRoutes.post("/self", (context) => checkInEmployee(context));

// ==========================================
// 1. GET /api/employee-attendance
// Fetch active regular employees + attendance for a selected date
// ==========================================
employeeAttendanceRoutes.get("/", async (context) => {
  const allowedEmployeeIds = await resolveAuthorizedEmployeeScope(context, false);
  const user = context.get("user");
  const planInfo = await getActivePlan(context);
  const canViewOvertime = planInfo.features.includes("employee_attendance_automation");
  const canReviewOvertime = canViewOvertime && canReviewEmployeeAttendance(user);
  const attendanceMode = await getEmployeeAttendanceMode(context.env.DB, planInfo);
  const isAutomated = attendanceMode === "AUTOMATED";
  const isStandardPlan = planInfo.plan === "STANDARD" && !planInfo.developmentAttendanceMode;
  const dateParam =
    context.req.query("date") || getKolkataTodayIso();
  const departmentId = context.req.query("departmentId")?.trim() || "";
  const search = context.req.query("search")?.trim().toLowerCase() || "";

  const { year, month } = parseAndValidateDate(dateParam);
  const reports = planInfo.features.includes("employee_attendance_automation")
    ? await getEmployeePunctualityReports(context.env.DB, dateParam, dateParam)
    : null;

  const [holidays, approvedLeaves] = await Promise.all([
    readEmployeeHolidayCalendar(context.env.DB, dateParam, dateParam),
    context.env.DB.prepare(
      `SELECT lr.employee_id AS employeeId,
              COALESCE(json_extract(lr.policy_snapshot, '$.isPaid'), lt.is_paid) AS isPaid
       FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
       WHERE lr.status = 'APPROVED' AND ?1 BETWEEN lr.start_date AND lr.end_date
         AND (lr.policy_snapshot IS NULL OR ?1 IN (SELECT value FROM json_each(lr.policy_snapshot, '$.dates')))`,
    ).bind(dateParam).all<{ employeeId: string; isPaid: number }>(),
  ]);
  const approvedByEmployee = new Map(approvedLeaves?.results?.map((row) => [row.employeeId, row.isPaid ? "PAID_LEAVE" : "UNPAID_LEAVE"]));
  const blockedPunches = new Map<string, Partial<Record<EmployeeGeofenceAttempt["stage"], EmployeeGeofenceAttempt>>>();
  if (canViewOvertime) {
    const attempts = await context.env.DB.prepare(
      `SELECT employee_id AS employeeId, geofence_evidence AS evidence
       FROM employee_attendance_gps_attempts
       WHERE attendance_date = ? AND geofence_evidence IS NOT NULL
       ORDER BY json_extract(geofence_evidence, '$.at') DESC`,
    ).bind(dateParam).all<{ employeeId: string; evidence: string }>();
    for (const { employeeId, evidence } of attempts.results ?? []) {
      const attempt = readAttendanceJson<EmployeeGeofenceAttempt>(evidence);
      if (!attempt) continue;
      const punches = blockedPunches.get(employeeId) ?? {};
      punches[attempt.stage] ??= { stage: attempt.stage, at: attempt.at, result: attempt.result };
      blockedPunches.set(employeeId, punches);
    }
  }

  // Fetch all active regular employees (excluding daily-wage labours and clients)
  let projectAssignmentsRes: { results?: Array<{ employeeId: string; projectId: string; projectName: string; clientName: string }> } = { results: [] };
  let allProjectsRes: { results?: Array<{ id: string; projectName: string; clientName: string }> } = { results: [] };
  try {
    const [paRes, apRes] = await Promise.all([
      context.env.DB.prepare(
        `SELECT
          pea.employee_id as employeeId,
          pea.project_id as projectId,
          p.name as projectName,
          COALESCE(c.full_name, '') as clientName
         FROM project_employee_assignments pea
         JOIN projects p ON p.id = pea.project_id
         LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
         LEFT JOIN clients c ON c.id = pc.client_id
         WHERE pea.removed_at IS NULL
         ORDER BY pea.assigned_at DESC`,
      ).all<{ employeeId: string; projectId: string; projectName: string; clientName: string }>(),
      context.env.DB.prepare(
        `SELECT
          p.id,
          p.name as projectName,
          COALESCE(c.full_name, '') as clientName
         FROM projects p
         LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
         LEFT JOIN clients c ON c.id = pc.client_id`,
      ).all<{ id: string; projectName: string; clientName: string }>(),
    ]);
    projectAssignmentsRes = paRes;
    allProjectsRes = apRes;
  } catch {
    // Non-blocking if tables are not initialized
  }

  const [employeesRes, departmentsRes, attendanceRes, lockedEntriesRes, shiftsRes, attendanceLocked] =
    await Promise.all([
      context.env.DB.prepare(
        `SELECT
          e.id,
          e.employee_code as employeeCode,
          e.user_id as userId,
          COALESCE(e.full_name, u.display_name) as fullName,
          COALESCE(e.email, u.email) as email,
          e.contact_number as contactNumber,
          COALESCE(e.designation, u.role) as designation,
          e.joining_date as joiningDate,
          COALESCE(e.employment_status, 'ACTIVE') as employmentStatus,
          COALESCE(e.department_id, u.department_id) as departmentId,
          COALESCE(d.name, u.department, 'Unassigned') as departmentName,
          d.code as departmentCode,
          e.assigned_shift_id as assignedShiftId,
          u.role
         FROM employees e
         INNER JOIN users u ON u.id = e.user_id
         LEFT JOIN departments d ON d.id = COALESCE(e.department_id, u.department_id)
         WHERE u.is_active = 1
           AND COALESCE(e.employment_status, 'ACTIVE') = 'ACTIVE'
           AND u.role NOT IN ('CLIENT','SUPER_ADMIN','OWNER')
         ORDER BY e.employee_code ASC`,
      ).all<any>(),
      context.env.DB.prepare(
        "SELECT id, name, code FROM departments WHERE is_active = 1 ORDER BY name ASC",
      ).all<{ id: string; name: string; code: string }>(),
      context.env.DB.prepare(
        `SELECT
          ear.id,
          ear.employee_id as employeeId,
          ear.attendance_date as attendanceDate,
          ear.status,
          ear.overtime_minutes as overtimeMinutes,
          ear.overtime_multiplier as overtimeMultiplier,
          ${canViewOvertime ? `${overtimeColumns}, ear.geofence_results AS geofenceJson,` : ""}
          ear.remarks,
          ear.marked_by as markedBy,
          u.display_name as markedByName,
          ear.attendance_source as attendanceSource,
          ear.gps_latitude as gpsLatitude,
          ear.gps_longitude as gpsLongitude,
          ear.gps_accuracy_meters as gpsAccuracyMeters,
          ear.authorized_location_type as authorizedLocationType,
          ear.authorized_project_id as authorizedProjectId,
          ear.authorized_location_name as authorizedLocationName,
          ear.distance_meters as distanceMeters,
          ear.gps_verified_at as gpsVerifiedAt,
          ear.verification_status as verificationStatus,
          ear.check_in_time as checkInTime,
          ear.check_out_time as checkOutTime,
          ear.check_in_latitude as checkInLatitude,
          ear.check_in_longitude as checkInLongitude,
          ear.check_out_latitude as checkOutLatitude,
          ear.check_out_longitude as checkOutLongitude,
          ear.check_in_address as checkInAddress,
          ear.check_out_address as checkOutAddress,
          CASE WHEN ear.check_in_photo_r2_key IS NOT NULL THEN 1 ELSE 0 END as hasCheckInPhoto,
          CASE WHEN ear.check_out_photo_r2_key IS NOT NULL THEN 1 ELSE 0 END as hasCheckOutPhoto,
          ear.total_working_minutes as totalWorkingMinutes,
          ear.is_late_check_in as isLateCheckIn,
          ear.late_minutes as lateMinutes,
          ear.is_early_checkout as isEarlyCheckout,
          ear.early_minutes as earlyMinutes,
          ear.shift_id as shiftId,
          ear.shift_snapshot as shiftSnapshot, ear.check_in_mode as checkInMode,
          ear.approved_leave AS approvedLeaveJson,
          ear.holiday_work_minutes AS holidayWorkMinutes,
          ear.weekly_off_work_minutes AS weeklyOffWorkMinutes,
          ${attendanceCheckoutDeadline} as checkoutDeadline,
          ear.created_at as createdAt,
          ear.updated_at as updatedAt
         FROM employee_attendance_records ear
         LEFT JOIN users u ON u.id = ear.marked_by
         LEFT JOIN shifts s ON s.id = ear.shift_id
         WHERE ear.attendance_date = ?`,
      )
        .bind(dateParam)
        .all<any>(),
      context.env.DB.prepare(
        `SELECT employee_id as employeeId, status
         FROM payroll_entries
         WHERE year = ? AND month = ?
           AND status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')`,
      )
        .bind(year, month)
        .all<{ employeeId: string; status: string }>(),
      context.env.DB.prepare(
        "SELECT * FROM shifts WHERE is_active = 1 ORDER BY created_at ASC, id ASC",
      ).all<any>(),
      canViewOvertime ? context.env.DB.prepare(`SELECT e.employee_id AS id FROM automated_attendance_period_events e
        WHERE e.period = ? AND e.action = 'LOCK' AND e.id = (SELECT latest.id FROM automated_attendance_period_events latest
          WHERE latest.employee_id = e.employee_id AND latest.period = e.period ORDER BY latest.id DESC LIMIT 1)`)
        .bind(dateParam.slice(0, 7)).all<{ id: string }>() : undefined,
    ]);
  const attendanceLockedIds = new Set(attendanceLocked?.results.map(({ id }) => id));

  const shiftMap = new Map<string, any>();
  const deptShiftMap = new Map<string, any>();
  let generalShift: any = null;
  for (const s of shiftsRes.results ?? []) {
    const formatted = formatShiftRow(s);
    shiftMap.set(s.id, formatted);
    if (s.department_id && !deptShiftMap.has(s.department_id)) {
      deptShiftMap.set(s.department_id, formatted);
    }
    if (s.code === "GEN" || !generalShift) {
      generalShift = formatted;
    }
  }
  if (!generalShift) {
    generalShift = {
      id: "default_shift",
      name: "Standard Shift",
      code: "GEN",
      startTime: "09:00",
      endTime: "18:00",
      minHoursFullDay: 8.0,
      minHoursHalfDay: 4.0,
      breakDurationMinutes: 60,
      graceLateMinutes: 15,
      earlyCheckoutMinutes: 15,
      isOvernight: false,
      overtimeEnabled: true,
      minOvertimeMinutes: 30,
      isActive: true,
    };
  }

  const todayIso = getKolkataTodayIso();
  const isToday = dateParam === todayIso;
  const isPast = dateParam < todayIso;

  const projectMap = new Map<string, { projectName: string; clientName: string }>();
  for (const p of allProjectsRes.results ?? []) {
    projectMap.set(p.id, { projectName: p.projectName, clientName: p.clientName });
  }

  const assignedProjectsByEmp = new Map<string, { projectId: string; projectName: string; clientName: string }>();
  for (const pa of projectAssignmentsRes.results ?? []) {
    if (!assignedProjectsByEmp.has(pa.employeeId)) {
      assignedProjectsByEmp.set(pa.employeeId, pa);
    }
  }

  const attByEmployee = new Map<string, any>();
  for (const row of attendanceRes.results ?? []) {
    attByEmployee.set(row.employeeId, row);
  }

  const lockedByEmployee = new Map<string, string>();
  for (const row of lockedEntriesRes.results ?? []) {
    lockedByEmployee.set(row.employeeId, row.status);
  }

  // Deduplicate by employee.id and apply role scoping + filters
  const seenEmployeeIds = new Set<string>();
  const items: any[] = [];

  for (const emp of employeesRes.results ?? []) {
    if (seenEmployeeIds.has(emp.id)) continue;
    seenEmployeeIds.add(emp.id);

    if (allowedEmployeeIds !== null && !allowedEmployeeIds.has(emp.id)) {
      continue;
    }

    if (departmentId && emp.departmentId !== departmentId) {
      continue;
    }

    if (search) {
      const hay = `${emp.fullName} ${emp.employeeCode} ${emp.departmentName} ${emp.departmentCode ?? ""} ${emp.designation}`.toLowerCase();
      if (!hay.includes(search)) {
        continue;
      }
    }

    const att = attByEmployee.get(emp.id) ?? null;
    const denied = blockedPunches.get(emp.id);
    const deniedCheckout = denied?.checkOut;
    const checkoutBlocked = deniedCheckout && att?.checkInTime && !att.checkOutTime &&
      Date.parse(deniedCheckout.at) >= Date.parse(att.checkInTime);
    const latestBlockedPunch = deniedCheckout ?? denied?.checkIn;
    const lockedStatus = lockedByEmployee.get(emp.id) ?? null;

    // Resolve attendance location and client name
    const empAssigned = assignedProjectsByEmp.get(emp.id);
    let clientName = "N/A — Office";
    let locationName = "Office";

    if (att) {
      if (att.authorizedLocationType === "OFFICE") {
        locationName = "Office";
        clientName = "N/A — Office";
      } else if (att.authorizedProjectId) {
        const proj = projectMap.get(att.authorizedProjectId);
        locationName = proj?.projectName || att.authorizedLocationName || "Site";
        clientName = (proj?.clientName && proj.clientName.trim()) ? proj.clientName : "N/A — Office";
      } else if (empAssigned) {
        locationName = empAssigned.projectName;
        clientName = (empAssigned.clientName && empAssigned.clientName.trim()) ? empAssigned.clientName : "N/A — Office";
      } else {
        locationName = "Office";
        clientName = "N/A — Office";
      }
    } else {
      if (empAssigned) {
        locationName = empAssigned.projectName;
        clientName = (empAssigned.clientName && empAssigned.clientName.trim()) ? empAssigned.clientName : "N/A — Office";
      } else {
        locationName = "Office";
        clientName = "N/A — Office";
      }
    }

    const isGpsVerified = Boolean(
      att && att.attendanceSource === "SELF_GPS" && att.verificationStatus === "VERIFIED",
    );

    const overtimeMultiplier: OvertimeMultiplier = att
      ? (att.overtimeMultiplier || overtimeMinutesToMultiplier(att.overtimeMinutes))
      : "NONE";

    const snapshot = readShiftSnapshot(att?.shiftSnapshot);
    const assignedShift = (emp.assignedShiftId && shiftMap.get(emp.assignedShiftId))
      || (emp.departmentId && deptShiftMap.get(emp.departmentId))
      || generalShift;
    const fixedId = assignedShift.rotation && getRotationShiftId(assignedShift.rotation, dateParam);
    const empShift = snapshot?.shift ?? resolveShiftTiming(assignedShift, dateParam, fixedId ? shiftMap.get(fixedId) : undefined);

    const holiday = holidays.forEmployee(emp.id, isAutomated).get(dateParam);
    const calendarDay = snapshot?.calendarDay ?? ((canViewOvertime || holiday) && !att
      ? classifyEmployeeDay(dateParam, empShift, holiday) : undefined);
    const approvedLeave = readAttendanceJson<EmployeeApprovedLeave>(att?.approvedLeaveJson);

    let calculatedStatus = "NOT_CHECKED_IN";
    if (isStandardPlan) {
      if (att) {
        const isManuallyAssigned = att.verificationStatus === "ADMIN_OVERRIDE" ||
          att.verificationStatus === "ADMIN_MANUAL" || att.verificationStatus === "ADMIN_RECORDED" ||
          att.attendanceSource === "LEAVE_APPROVAL";
        if ((isManuallyAssigned || snapshot?.calendarDay?.kind === "HOLIDAY") && att.status && att.status !== "UNMARKED" && att.status !== "ON_WORKING") {
          calculatedStatus = att.status;
        } else {
          calculatedStatus = "UNMARKED";
        }
      } else {
        calculatedStatus = holiday ? approvedByEmployee.get(emp.id) ?? "HOLIDAY" : "UNMARKED";
      }
    } else if (att) {
      if (att.status === "ON_WORKING") {
        if (isPast && (att.checkoutDeadline == null || Date.now() >= att.checkoutDeadline * 1000)) {
          calculatedStatus = approvedLeave ? approvedLeaveStatus(approvedLeave, dateParam) :
            calendarDay?.kind === "HOLIDAY" || calendarDay?.kind === "WEEKLY_OFF" ? calendarDay.kind : checkoutBlocked ? "UNMARKED" : "MISSING_CHECKOUT";
        } else {
          calculatedStatus = "ON_WORKING";
        }
      } else {
        calculatedStatus = att.status === "INSUFFICIENT_HOURS" ? "ABSENT" : att.status;
      }
    } else if (!isAutomated) {
      calculatedStatus = approvedByEmployee.get(emp.id) ??
        (calendarDay?.kind === "HOLIDAY" || calendarDay?.kind === "WEEKLY_OFF" ? calendarDay.kind : "UNMARKED");
    } else if (holiday && holidays.hasGroupHolidays && approvedByEmployee.has(emp.id)) {
      calculatedStatus = approvedByEmployee.get(emp.id)!;
    } else if (calendarDay?.kind === "HOLIDAY" || calendarDay?.kind === "WEEKLY_OFF") {
      calculatedStatus = calendarDay.kind;
    } else if (approvedByEmployee.has(emp.id)) {
      calculatedStatus = approvedByEmployee.get(emp.id) ?? "NOT_CHECKED_IN";
    } else if (!denied?.checkIn && isPast && Date.now() >= noShowWindowEnd(dateParam, empShift)) {
      calculatedStatus = "ABSENT";
    }

    let dailyStatus = calculatedStatus;
    if (calculatedStatus === "HALF_DAY" && att?.checkInTime && att.checkOutTime) {
      const { startsAt, endsAt } = getEmployeeShiftWindow(dateParam, empShift);
      const exclusions = snapshot?.workingHours ? workingHoursExclusions(snapshot.workingHours.intervals, startsAt, endsAt) : [];
      const midpoint = workingHoursMidpoint(startsAt, endsAt, exclusions);
      const from = Date.parse(att.checkInTime);
      const to = Date.parse(att.checkOutTime);
      const first = effectiveWorkingMilliseconds(Math.max(from, startsAt), Math.min(to, midpoint), exclusions);
      const second = effectiveWorkingMilliseconds(Math.max(from, midpoint), Math.min(to, endsAt), exclusions);
      if (first !== second) dailyStatus = first > second ? "HALF_DAY_FIRST_HALF" : "HALF_DAY_SECOND_HALF";
    }

    const rowMode = att?.checkInMode ?? (snapshot?.manualSchedule ? "MANUAL" : attendanceMode);
    const periodLocked = rowMode === "AUTOMATED" && attendanceLockedIds.has(emp.id);
    items.push({
      id: emp.id,
      employeeId: emp.id,
      employeeCode: emp.employeeCode,
      userId: emp.userId,
      fullName: emp.fullName,
      email: emp.email,
      contactNumber: emp.contactNumber,
      departmentId: emp.departmentId,
      department: emp.departmentName,
      departmentCode: emp.departmentCode,
      designation: emp.designation,
      joiningDate: emp.joiningDate,
      role: emp.role,
      clientName,
      attendanceLocation: locationName,
      isGpsVerified,
      distanceMeters: att?.distanceMeters !== null && att?.distanceMeters !== undefined ? Number(att.distanceMeters) : null,
      isPayrollLocked: Boolean(lockedStatus),
      payrollLockStatus: lockedStatus,
      attendanceMode: rowMode,
      isAttendanceLocked: periodLocked,
      calculatedStatus, dailyStatus,
      latestBlockedPunch,
      calendarDay: canViewOvertime ? calendarDay : undefined,
      canEnterManualOvertime: canViewOvertime && user.id !== emp.userId && !lockedStatus && Boolean(snapshot?.manualSchedule || (!isAutomated && !att)),
      canCorrectDaily: canReviewEmployeeAttendance(user) && user.id !== emp.userId && !lockedStatus && !periodLocked,
      canRequestManualLeave: canViewOvertime && !lockedStatus && !approvedLeave,
      shift: empShift,
      shiftName: empShift.name,
      shiftStartTime: empShift.startTime,
      shiftEndTime: empShift.endTime,
      checkInTime: att?.checkInTime ?? null,
      checkOutTime: att?.checkOutTime ?? null,
      totalWorkingMinutes: Number(att?.totalWorkingMinutes ?? 0),
      attendance: att
        ? {
          id: att.id,
          status: att.status,
          calculatedStatus,
          overtimeMinutes: Number(att.overtimeMinutes ?? 0),
          overtimeHours: Number(((att.overtimeMinutes ?? 0) / 60).toFixed(2)),
          overtimeMultiplier,
          overtime: canViewOvertime ? formatEmployeeOvertime(att) : undefined,
          manualOvertimeMinutes: canViewOvertime ? snapshot?.manualOvertime : undefined,
          geofence: readAttendanceJson<EmployeeGeofenceResults>(att.geofenceJson),
          canReviewGeofence: canReviewOvertime && !lockedStatus && !periodLocked && user.id !== emp.userId,
          canReviewOvertime: canReviewOvertime && att.overtimeReviewStatus === "PENDING" &&
            !lockedStatus && !periodLocked && user.id !== emp.userId,
          clientName,
          attendanceLocation: locationName,
          isGpsVerified,
          remarks: att.remarks ?? "",
          markedBy: att.markedBy,
          markedByName: att.markedByName ?? "Administrator",
          attendanceSource: att.attendanceSource ?? "ADMIN",
          checkInTime: att.checkInTime ?? null,
          checkOutTime: att.checkOutTime ?? null,
          checkInLatitude: att.checkInLatitude ?? null,
          checkInLongitude: att.checkInLongitude ?? null,
          checkOutLatitude: att.checkOutLatitude ?? null,
          checkOutLongitude: att.checkOutLongitude ?? null,
          checkInAddress: att.checkInAddress ?? null,
          checkOutAddress: att.checkOutAddress ?? null,
          hasCheckInPhoto: Boolean(att.hasCheckInPhoto),
          hasCheckOutPhoto: Boolean(att.hasCheckOutPhoto),
          totalWorkingMinutes: Number(att.totalWorkingMinutes ?? 0),
          isLateCheckIn: Boolean(att.isLateCheckIn),
          lateMinutes: Number(att.lateMinutes ?? 0),
          isEarlyCheckout: Boolean(att.isEarlyCheckout),
          earlyMinutes: Number(att.earlyMinutes ?? 0),
          punctuality: reports?.get(att.id),
          fines: effectiveDailyFines(att.shiftSnapshot, reports?.get(att.id), att.status, att.checkOutTime),
          hasApprovedFine: Object.keys(readApprovedAttendanceFines(att.shiftSnapshot)).length > 0,
          overtimeDuration: readAttendanceJson<{ dailyOvertime?: number }>(att.shiftSnapshot)?.dailyOvertime,
          workingHoursCorrection: canReviewOvertime && !lockedStatus && user.id !== emp.userId &&
            snapshot?.workingHours && att.checkInTime && att.checkOutTime ? {
            excluded: workingHoursExclusions(snapshot.workingHours.intervals, Date.parse(att.checkInTime), Date.parse(att.checkOutTime)),
            worked: snapshot.workedExcluded ?? [],
          } : undefined,
          approvedLeave: canViewOvertime ? approvedLeave : undefined,
          holidayWorkMinutes: canViewOvertime ? att.holidayWorkMinutes : undefined,
          weeklyOffWorkMinutes: canViewOvertime ? att.weeklyOffWorkMinutes : undefined,
          shiftId: att.shiftId ?? null,
          gpsLatitude: att.gpsLatitude ?? null,
          gpsLongitude: att.gpsLongitude ?? null,
          gpsAccuracyMeters: att.gpsAccuracyMeters ?? null,
          authorizedLocationType: att.authorizedLocationType ?? null,
          authorizedProjectId: att.authorizedProjectId ?? null,
          authorizedLocationName: att.authorizedLocationName ?? null,
          distanceMeters: att.distanceMeters !== null && att.distanceMeters !== undefined ? Number(att.distanceMeters) : null,
          gpsVerifiedAt: att.gpsVerifiedAt ?? null,
          verificationStatus: att.verificationStatus ?? "ADMIN_MANUAL",
          createdAt: att.createdAt,
          updatedAt: att.updatedAt,
        }
        : null,
    });
  }

  // Compute daily KPI summary (only from marked records; unmarked are NOT assumed absent)
  let markedCount = 0;
  let onWorking = 0;
  let fullDay = 0;
  let halfDay = 0;
  let insufficientHours = 0;
  let missingCheckout = 0;
  let absent = 0;
  let paidLeave = 0;
  let unpaidLeave = 0;
  let notCheckedIn = 0;
  let lateCount = 0;
  let totalOvertimeMinutes = 0;
  let unmarked = 0;

  for (const item of items) {
    if (isStandardPlan) {
      const st = item.calculatedStatus;
      if (st === "FULL_DAY" || st === "PRESENT") {
        fullDay += 1;
        markedCount += 1;
      } else if (st === "HALF_DAY" || st === "HALF_DAY_FIRST_HALF" || st === "HALF_DAY_SECOND_HALF") {
        halfDay += 1;
        markedCount += 1;
      } else if (st === "ABSENT") {
        absent += 1;
        markedCount += 1;
      } else if (st === "PAID_LEAVE" || st === "ON_LEAVE") {
        paidLeave += 1;
        markedCount += 1;
      } else if (st === "UNPAID_LEAVE") {
        unpaidLeave += 1;
        markedCount += 1;
      } else {
        unmarked += 1;
      }
      continue;
    }

    if (item.attendance) {
      if (item.attendance.status !== "UNMARKED") {
        markedCount += 1;
      }
      totalOvertimeMinutes += Number(item.attendance.overtimeMinutes ?? 0);
      if (item.attendance.isLateCheckIn) {
        lateCount += 1;
      }
      switch (item.attendance.status) {
        case "ON_WORKING":
          onWorking += 1;
          break;
        case "FULL_DAY":
          fullDay += 1;
          break;
        case "HALF_DAY":
        case "HALF_DAY_FIRST_HALF":
        case "HALF_DAY_SECOND_HALF":
          halfDay += 1;
          break;
        case "INSUFFICIENT_HOURS":
          insufficientHours += 1;
          break;
        case "MISSING_CHECKOUT":
          missingCheckout += 1;
          break;
        case "ABSENT":
          absent += 1;
          break;
        case "ON_LEAVE":
        case "PAID_LEAVE":
          paidLeave += 1;
          break;
        case "UNPAID_LEAVE":
          unpaidLeave += 1;
          break;
      }
    } else {
      if (item.calculatedStatus === "NOT_CHECKED_IN") {
        notCheckedIn += 1;
      }
    }
  }

  return context.json({
    date: dateParam,
    attendanceMode,
    year,
    month,
    departments: departmentsRes.results ?? [],
    employees: items,
    summary: {
      totalEmployees: items.length,
      markedCount,
      unmarkedCount: isStandardPlan ? unmarked : Math.max(0, items.length - markedCount),
      unmarked: isStandardPlan ? unmarked : Math.max(0, items.length - markedCount),
      onWorking: isStandardPlan ? 0 : onWorking,
      fullDay,
      halfDay,
      insufficientHours: isStandardPlan ? 0 : insufficientHours,
      missingCheckout: isStandardPlan ? 0 : missingCheckout,
      absent,
      paidLeave,
      unpaidLeave,
      notCheckedIn: isStandardPlan ? 0 : notCheckedIn,
      lateCount: isStandardPlan ? 0 : lateCount,
      totalOvertimeMinutes: isStandardPlan ? 0 : totalOvertimeMinutes,
    },
  });
});

// ==========================================
// 2. POST /api/employee-attendance
// Save individual or bulk ("Save All") employee attendance for a selected date
// ==========================================
type ManualAttendanceInput = Pick<RecordEmployeeAttendanceInput["entries"][number],
  "status" | "manualOvertimeMinutes" | "remarks" | "overtimeMultiplier" | "overtimeMinutes">;

type ManualAttendanceRecord = {
  id: string;
  status: string;
  remarks: string | null;
  overtime_minutes: number;
  overtime_multiplier?: OvertimeMultiplier;
  overtime_actual_minutes: number | null;
  overtime_review_status?: string | null;
  total_working_minutes?: number | null;
  approved_leave?: string | null;
  check_in_mode?: EmployeeAttendanceMode | null;
  check_in_time?: string | null;
  check_out_time?: string | null;
  shift_snapshot?: string | null;
};

function scheduledMinutesForShift(shift: EmployeeShift, date: string, policy?: { scheduledMinutes: number }) {
  const { startsAt, endsAt } = getEmployeeShiftWindow(date, shift);
  return shiftDurationNetMinutes(shift, policy) ?? Math.max(0, Math.round((endsAt - startsAt) / 60_000) - shift.breakDurationMinutes);
}

async function resolveManualSchedule(db: D1Database, employeeId: string, date: string) {
  const [shift, holidays, overtimePolicy] = await Promise.all([
    getEmployeeShift(db, employeeId).then((assigned) => resolveDatedShift(db, assigned, date)),
    readEmployeeHolidayCalendar(db, date, date, employeeId),
    readAssignedOvertimePolicy(db, employeeId, date),
  ]);
  const workingHoursPolicy = await snapshotEmployeeWorkingHours(db, employeeId, date, shift);
  const calendarDay = classifyEmployeeDay(date, shift, holidays.forEmployee(employeeId, false).get(date));
  return {
    ...shift, calendarDay, workingHoursPolicy, overtimePolicy,
    manualSchedule: { scheduledMinutes: scheduledMinutesForShift(shift, date, workingHoursPolicy) },
  };
}

function readDailyFines(snapshot: string | null | undefined) {
  return recordedAttendanceFinesSchema.safeParse(readAttendanceJson<{ dailyFines?: unknown }>(snapshot)?.dailyFines).data ?? {};
}

function readApprovedAttendanceFines(snapshot: string | null | undefined) {
  const raw = readAttendanceJson<{ approvedFines?: unknown }>(snapshot);
  return z.partialRecord(z.enum(attendanceFineReasons), approvedAttendanceFineSchema).safeParse(raw?.approvedFines).data ?? {};
}

function matchesFinePolicy(fine: AttendanceFine, minutes: number, condition: EmployeeLateCondition) {
  return fine.minutes === minutes && fine.deduction === condition.deduction &&
    fine.leaveDays === condition.leaveDays && fine.fixedAmountPaise === condition.fixedAmountPaise;
}

function effectiveDailyFines(
  snapshot: string | null | undefined,
  report: EmployeePunctualityReport | undefined,
  status: string, checkOut: string | null,
) {
  const saved = readDailyFines(snapshot);
  const proposals: AttendanceFine[] = [];
  for (const reason of attendanceFineReasons) {
    if (Object.hasOwn(saved, reason)) {
      const fine = saved[reason];
      if (fine) proposals.push(fine);
      continue;
    }
    if (status !== "FULL_DAY" || !checkOut) continue;
    const decision = reason === "LATE_ARRIVAL" ? report?.latePolicy : reason === "EARLY_DEPARTURE" ? report?.earlyDeparturePolicy : undefined;
    if (decision?.status === "REVIEW_REQUIRED" && decision.condition) {
      const { deduction, leaveDays, fixedAmountPaise } = decision.condition;
      proposals.push({ reason, minutes: decision.minutes, deduction, leaveDays, fixedAmountPaise, note: "" });
    }
  }
  return proposals;
}

type AttendanceCorrectionRecord = ManualAttendanceRecord & {
  verification_status: string | null;
  attendance_source: string;
  checkout_expired_at: string | null;
  checkout_deadline: number | null;
  overtime_review_status: EmployeeOvertimeStatus | null;
  overtime_eligible_minutes: number | null;
  overtime_approved_minutes: number | null;
  late_minutes: number;
  early_minutes: number;
};

function correctionRevision(record: AttendanceCorrectionRecord | null) {
  if (!record) return null;
  return sha256(JSON.stringify([
    record.id, record.status, record.shift_snapshot, record.approved_leave, record.check_in_mode, record.check_in_time, record.check_out_time,
    record.checkout_expired_at, record.verification_status, record.overtime_actual_minutes, record.overtime_review_status,
    record.overtime_eligible_minutes, record.overtime_approved_minutes, record.total_working_minutes,
  ]));
}

function automatedModeForRecord(
  record: Pick<ManualAttendanceRecord, "check_in_mode" | "shift_snapshot"> | null | undefined,
  fallback: EmployeeAttendanceMode,
) {
  return record?.check_in_mode ?? (readShiftSnapshot(record?.shift_snapshot)?.manualSchedule ? "MANUAL" : fallback);
}

function readMonthlyAttendanceLock(db: D1Database, employeeId: string, period: string) {
  return db.prepare(`SELECT e.id, e.action, e.reason, e.created_at AS createdAt, u.display_name AS actor
    FROM automated_attendance_period_events e JOIN users u ON u.id = e.actor_id
    WHERE e.employee_id = ? AND e.period = ? ORDER BY e.id DESC LIMIT 1`)
    .bind(employeeId, period).first<{ id: number; action: "LOCK" | "UNLOCK"; reason: string; createdAt: string; actor: string }>();
}

function readCorrectionRecord(db: D1Database, employeeId: string, date: string) {
  return db.prepare(`SELECT ear.*, ${attendanceCheckoutDeadline} AS checkout_deadline, ${visibleSelfAttendanceStatus} AS display_status FROM employee_attendance_records ear
    LEFT JOIN shifts s ON s.id = ear.shift_id WHERE ear.employee_id = ?2 AND ear.attendance_date = ?3`)
    .bind(new Date().toISOString(), employeeId, date).first<AttendanceCorrectionRecord & {
      employee_id: string; attendance_date: string; display_status: string; check_in_photo_r2_key: string | null; check_out_photo_r2_key: string | null; geofence_results: string | null;
      check_in_latitude: number | null; check_in_longitude: number | null; check_out_latitude: number | null; check_out_longitude: number | null;
    }>();
}

async function readAutomatedCorrectionSchedule(db: D1Database, employeeId: string, date: string, checkIn?: string | null) {
  const { manualSchedule, ...schedule } = await resolveManualSchedule(db, employeeId, date);
  const { workingHoursPolicy, overtimePolicy, ...timing } = schedule;
  const shift: EmployeeShift = { ...timing, attendanceCalculationBasis: "SHIFT_DURATION" };
  const [calendar, settings] = await Promise.all([
    readEmployeeHolidayCalendar(db, date, date, employeeId),
    db.prepare("SELECT punctuality_rules, overtime_rules FROM attendance_settings WHERE id = 'default'")
      .first<{ punctuality_rules: string | null; overtime_rules: string | null }>(),
  ]);
  const calendarDay = classifyEmployeeDay(date, shift, calendar.forEmployee(employeeId, true).get(date));
  const overtimeRules = !overtimePolicy ? readOvertimeRules(settings?.overtime_rules) : undefined;
  const punctuality = checkIn && calendarDay.kind === "WORKDAY"
    ? await snapshotEmployeePunctualityPolicies(db, employeeId, date, Date.parse(checkIn), shift, workingHoursPolicy) : undefined;
  return {
    shift, workingHours: workingHoursPolicy, calendarDay, overtimePolicy, overtimeSessionWorkflow: await hasOvertimeSessions(db),
    punctualityRules: readEmployeePunctualityRules(settings?.punctuality_rules),
    overtimeRules: overtimeRules ? employeeOvertimeSnapshotSchema.parse({
      ...overtimeRules, employeeEligible: overtimeRules.eligibility === "ALL_EMPLOYEES" ||
        (overtimeRules.eligibility === "SHIFT_ENABLED" && Boolean(shift.overtimeEnabled)) ||
        (overtimeRules.eligibility === "SELECTED_EMPLOYEES" && overtimeRules.employeeIds.includes(employeeId)),
    }) : undefined,
    workedExcluded: undefined, ...punctuality,
  };
}

employeeAttendanceRoutes.get("/daily/:employeeId/:date/log", async (context) => {
  const { employeeId, date } = context.req.param();
  const { year, month } = parseAndValidateDate(date);
  const allowed = await resolveAuthorizedEmployeeScope(context);
  if (allowed && !allowed.has(employeeId)) throw new ApiError(403, "FORBIDDEN", "Attendance is outside your scope.");
  const db = context.env.DB;
  const user = context.get("user");
  const plan = await getActivePlan(context);
  const unified = await hasUnifiedSalarySettlement(db);
  const [employee, record, lock, payroll, history, payrollEditable] = await Promise.all([
    db.prepare(`SELECT e.full_name AS fullName, e.employee_code AS code, e.designation, e.joining_date AS joiningDate,
      e.user_id AS userId, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id
      WHERE e.id = ?`).bind(employeeId)
      .first<{ fullName: string; code: string; designation: string; joiningDate: string; userId: string; department: string | null }>(),
    readCorrectionRecord(db, employeeId, date),
    readMonthlyAttendanceLock(db, employeeId, date.slice(0, 7)),
    isEmployeePayrollLocked(db, employeeId, year, month),
    db.prepare(`SELECT h.id, h.previous_status AS previousStatus, h.new_status AS status, h.change_reason AS reason,
      h.punch_correction AS punchCorrection, h.created_at AS createdAt, COALESCE(u.display_name, h.changed_by) AS actor
      FROM employee_attendance_history h LEFT JOIN users u ON u.id = h.changed_by
      WHERE h.employee_id = ? AND h.attendance_date = ? ORDER BY julianday(h.created_at) DESC, h.rowid DESC`)
      .bind(employeeId, date).all<{ id: string; previousStatus: string; status: string; reason: string;
        punchCorrection: string | null; createdAt: string; actor: string }>(),
    db.prepare(`SELECT ${unified ? businessSalaryDateProtection("?1","?2") : periodPayrollProtection} AS editable`)
      .bind(...(unified ? [employeeId,date] : [employeeId,date.slice(0,7),year,month])).first<number>("editable"),
  ]);
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  if (automatedModeForRecord(record, await getEmployeeAttendanceMode(db, plan)) !== "AUTOMATED") {
    throw new ApiError(404, "AUTOMATED_ATTENDANCE_UNAVAILABLE", "This date uses manual attendance.");
  }
  const snapshot = readShiftSnapshot(record?.shift_snapshot);
  const shift = snapshot?.shift ?? await resolveDatedShift(db, await getEmployeeShift(db, employeeId), date);
  const before = readAttendanceJson<{ originalPunches?: { checkIn: string | null; checkOut: string | null } }>(record?.shift_snapshot);
  const checkIn = record?.check_in_time ?? null;
  const checkOut = record?.check_out_time ?? null;
  const original = before?.originalPunches ?? { checkIn, checkOut };
  const expired = Boolean(checkIn && !checkOut && (record?.checkout_expired_at ||
    (record?.checkout_deadline != null && record.checkout_deadline <= Date.now() / 1000)));
  const active = Boolean(checkIn && !checkOut && !expired && record?.status !== "MISSING_CHECKOUT");
  const schedule = record ? null : await readEmployeeHolidayCalendar(db, date, date, employeeId);
  const calendarDay = schedule ? classifyEmployeeDay(date, shift, schedule.forEmployee(employeeId, true).get(date)) : null;
  const blocked = !record && await db.prepare(`SELECT 1 FROM employee_attendance_gps_attempts WHERE employee_id = ? AND attendance_date = ?
    AND json_extract(geofence_evidence, '$.stage') = 'checkIn' LIMIT 1`).bind(employeeId, date).first();
  const status = record ? (record.display_status === "INSUFFICIENT_HOURS" ? "ABSENT" : record.display_status)
    : calendarDay?.kind === "WEEKLY_OFF" || calendarDay?.kind === "HOLIDAY" ? calendarDay.kind
      : !blocked && date >= employee.joiningDate && Date.now() >= noShowWindowEnd(date, shift) ? "ABSENT" : "NOT_CHECKED_IN";
  const grossMinutes = checkIn && checkOut ? Math.max(0, Math.floor((Date.parse(checkOut) - Date.parse(checkIn)) / 60000)) : null;
  const netMinutes = record?.total_working_minutes ?? 0;
  const report = record ? (await getEmployeePunctualityReports(db, date, date, employeeId)).get(record.id) : undefined;
  const scheduledEnd = getEmployeeShiftWindow(date, shift).endsAt;
  const overtimeOverride = readAttendanceJson<{ dailyOvertime?: number }>(record?.shift_snapshot)?.dailyOvertime;
  const payrollProtected = payroll.locked || !payrollEditable;
  const canShowOvertime = Boolean(record?.check_out_time && snapshot?.overtimePolicy &&
    snapshot.overtimePolicy.id !== manualStatutoryOvertime.id && await hasOvertimeSessions(db));
  const additional = canShowOvertime && record ? await listOvertimeSessions(db, record.id) : [];
  const regularOvertime = canShowOvertime && checkIn && checkOut && snapshot ? (() => {
    const window = getEmployeeShiftWindow(date, shift);
    const start = Date.parse(checkIn);
    const end = Date.parse(checkOut);
    const exclusions = snapshot.workingHours ? workingHoursExclusions(snapshot.workingHours.intervals, start, end) : [];
    const early = effectiveWorkingMilliseconds(start, Math.min(end, window.startsAt), exclusions, snapshot.workedExcluded);
    const late = effectiveWorkingMilliseconds(Math.max(start, window.endsAt), end, exclusions, snapshot.workedExcluded);
    return { earlyMinutes: snapshot.overtimePolicy?.includeEarlyArrival ? Math.floor(early / 60_000) : 0, lateMinutes: Math.floor(late / 60_000) };
  })() : undefined;
  return context.json({
    id: record?.id ?? null, date, employee, shift: { name: shift.name, startTime: shift.startTime, endTime: shift.endTime,
      breakMinutes: shift.breakDurationMinutes },
    original, checkIn, checkOut, grossMinutes, netMinutes,
    excludedMinutes: grossMinutes == null ? null : Math.max(0, grossMinutes - netMinutes),
    status, active, lateMinutes: record?.late_minutes ?? 0, earlyMinutes: record?.early_minutes ?? 0,
    overtime: record ? formatStoredEmployeeOvertime(record) : undefined,
    ...(canShowOvertime && { overtimeSessions: additional.map((session) => overtimeSessionDetails(session, snapshot?.workingHours)),
      regularOvertime, canEditOvertimeSessions: canReviewEmployeeAttendance(user) && user.id !== employee.userId &&
        !payrollProtected && lock?.action !== "LOCK" }),
    overtimeOverride: overtimeOverride ?? null,
    fineOverrides: readDailyFines(record?.shift_snapshot),
    fines: effectiveDailyFines(record?.shift_snapshot, report, status, checkOut),
    approvedFines: readApprovedAttendanceFines(record?.shift_snapshot),
    canApproveFines: isAdministrativeRole(user.role) && user.permissions.includes("payroll.approve") &&
      user.id !== employee.userId && !active && !payrollProtected && lock?.action !== "LOCK",
    geofence: readAttendanceJson<EmployeeGeofenceResults>(record?.geofence_results),
    evidence: {
      checkIn: { photo: Boolean(record?.check_in_photo_r2_key), latitude: record?.check_in_latitude ?? null, longitude: record?.check_in_longitude ?? null },
      checkOut: { photo: Boolean(record?.check_out_photo_r2_key), latitude: record?.check_out_latitude ?? null, longitude: record?.check_out_longitude ?? null },
    },
    history: history.results.map(({ punchCorrection, ...item }) => ({ ...item, correction: readAttendanceJson(punchCorrection) })),
    revision: await correctionRevision(record),
    canConfirmNoShow: canReviewEmployeeAttendance(user) && user.id !== employee.userId && !payrollProtected && !record?.approved_leave &&
      lock?.action !== "LOCK" && (!record || record.verification_status === "AUTO_NO_SHOW" ||
        (!record.check_in_time && !record.check_out_time && ["UNMARKED", "NOT_CHECKED_IN"].includes(record.status))) &&
      (!calendarDay || calendarDay.kind === "WORKDAY") && date >= employee.joiningDate && Date.now() >= noShowWindowEnd(date, shift),
    lock: { attendance: lock?.action === "LOCK", payroll: payroll.locked ? payroll.status : payrollProtected ? "SALARY_SETTLEMENT" : null },
    canCorrect: canReviewEmployeeAttendance(user) && user.id !== employee.userId && !active && !payrollProtected &&
      lock?.action !== "LOCK" && date <= getKolkataTodayIso() && date >= employee.joiningDate && (Boolean(record) || Date.now() >= scheduledEnd),
  });
});

const periodPayrollProtection = `
  NOT EXISTS (SELECT 1 FROM payroll_entries WHERE employee_id = ?1 AND year = ?3 AND month = ?4
    AND (status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID') OR paid_amount_paise > 0))
  AND NOT EXISTS (SELECT 1 FROM employee_salary_settlement_periods WHERE employee_id = ?1 AND salary_year = ?3
    AND salary_month = ?4 AND owner <> 'BUSINESS')`;
function businessSalaryDateProtection(employee: string, date: string) {
  return `${businessSalaryDateAvailable(employee, date)} AND ${salaryDateNotFrozen(employee,date)}
    AND NOT EXISTS (SELECT 1 FROM payroll_entries pe WHERE pe.employee_id = ${employee}
      AND printf('%04d-%02d',pe.year,pe.month) = substr(${date},1,7)
      AND (pe.status IN ('APPROVED','PARTIALLY_PAID','PAID') OR pe.paid_amount_paise > 0))`;
}

type AdditionalOvertimeRecord = NonNullable<Awaited<ReturnType<typeof readCorrectionRecord>>>;
type OvertimeEvidence = { photo?: string | null; latitude?: number | null; longitude?: number | null; address?: string; geofence?: EmployeeGeofenceResult };

async function canStartAdditionalOvertime(db: D1Database, record: AdditionalOvertimeRecord, date: string, now: Date) {
  const snapshot = readShiftSnapshot(record.shift_snapshot);
  if (!snapshot?.overtimePolicy || snapshot.overtimePolicy.id === manualStatutoryOvertime.id ||
      !record.check_out_time || Date.parse(record.check_out_time) > now.getTime() ||
      overtimeWindowEnd(date, snapshot.shift) <= now.getTime()) return false;
  const salaryDatesEnabled = await hasSalaryDateOwnership(db);
  const { year, month } = parseAndValidateDate(date);
  const [assigned, editable, lock] = await Promise.all([
    readAssignedOvertimePolicy(db, record.employee_id, date),
    db.prepare(`SELECT ${salaryDatesEnabled ? businessSalaryDateProtection("?1", "?2") : periodPayrollProtection} AS editable`)
      .bind(...(salaryDatesEnabled ? [record.employee_id, date] : [record.employee_id, date.slice(0, 7), year, month])).first<number>("editable"),
    readMonthlyAttendanceLock(db, record.employee_id, date.slice(0, 7)),
  ]);
  return assigned?.id === snapshot.overtimePolicy.id && Boolean(editable) && lock?.action !== "LOCK";
}

async function readOvertimeOrigin(db: D1Database, employeeId: string,
  punch: Awaited<ReturnType<typeof resolvePunchShift>>, now: Date) {
  const { attendanceDate, shift } = punch;
  const regular = await readCorrectionRecord(db, employeeId, attendanceDate);
  const eligible = async (record: AdditionalOvertimeRecord | null) => record?.check_in_mode === "AUTOMATED" &&
    await canStartAdditionalOvertime(db, record, record.attendance_date, now);
  if (regular?.check_in_time || regular?.check_out_time) {
    return await eligible(regular) ? { record: regular!, nextStart: Infinity } : null;
  }

  // A completed overnight shift can be followed by OT before the next scheduled IN.
  const nextStart = getEmployeeShiftWindow(attendanceDate, shift).startsAt;
  if (now.getTime() >= nextStart || attendanceDate !== getKolkataTodayIso(now)) return null;
  const priorDate = new Date(Date.parse(attendanceDate) - 86_400_000).toISOString().slice(0, 10);
  const prior = await readCorrectionRecord(db, employeeId, priorDate);
  if (!prior?.check_out_time || getKolkataTodayIso(new Date(prior.check_out_time)) !== attendanceDate) return null;
  return await eligible(prior) ? { record: prior, nextStart } : null;
}

const overtimePeriodEditable = (salaryDatesEnabled: boolean) => `${salaryDatesEnabled
  ? businessSalaryDateProtection("ear.employee_id", "ear.attendance_date") : attendancePayrollUnlocked}
  AND NOT EXISTS (SELECT 1 FROM payroll_entries pe WHERE pe.employee_id = ear.employee_id
    AND pe.year = CAST(substr(ear.attendance_date, 1, 4) AS INTEGER)
    AND pe.month = CAST(substr(ear.attendance_date, 6, 2) AS INTEGER) AND pe.paid_amount_paise > 0)
  AND COALESCE((SELECT action FROM automated_attendance_period_events
    WHERE employee_id = ear.employee_id AND period = substr(ear.attendance_date, 1, 7) ORDER BY id DESC LIMIT 1), 'UNLOCK') <> 'LOCK'`;

async function saveOvertimeSession(context: Context<AppBindings>, record: AdditionalOvertimeRecord,
  session: OvertimeSession, previous: OvertimeSession | undefined, reason: string,
  evidence: OvertimeEvidence | null = null, projectId: string | null = null) {
  const db = context.env.DB;
  const snapshot = readShiftSnapshot(record.shift_snapshot);
  const raw = readAttendanceJson<Record<string, unknown>>(record.shift_snapshot);
  if (!snapshot?.overtimePolicy || !raw || !record.check_in_time || !record.check_out_time) {
    throw new ApiError(409, "OVERTIME_NOT_AVAILABLE", "A completed automated attendance record and an assigned overtime policy are required.");
  }
  const date = record.attendance_date;
  const actor = context.get("user").id;
  const sessions = await listOvertimeSessions(db, record.id);
  const additionalMinutes = additionalOvertimeMinutes([...sessions.filter(({ id }) => id !== session.id), session], snapshot.workingHours);
  if (!session.endedAt && previous) throw new ApiError(422, "OVERTIME_END_REQUIRED", "Enter the actual end time.");
  const result = session.endedAt ? await calculateAssignedOvertime(db, {
    employeeId: record.employee_id, date, checkIn: record.check_in_time, checkOut: record.check_out_time,
    shift: snapshot.shift, workingHours: snapshot.workingHours, workedExcluded: snapshot.workedExcluded,
    netMinutes: record.total_working_minutes ?? 0, dayType: snapshot.calendarDay?.kind ?? "WORKDAY",
    policy: snapshot.overtimePolicy, sessionWorkflow: true, additionalMinutes, requiresEntitlementReview: false,
  }) : null;
  const totalMinutes = (record.total_working_minutes ?? 0) + additionalMinutes;
  const mayRemove = (snapshot.calendarDay?.kind ?? "WORKDAY") === "WORKDAY" &&
    totalMinutes <= 480 && await weeklyOvertimeReviewMinutes(db, record.employee_id, date, totalMinutes) === 0;
  const keepRemoval = raw.dailyOvertime === 0 && mayRemove && !result?.policyResult.statutoryReview;
  const updatedSnapshot = JSON.stringify({
    ...raw, overtimeSessionWorkflow: true, overtimeSessionRevision: session.revision, additionalOvertimeMinutes: additionalMinutes,
    ...(result && { overtimePolicyResult: result.policyResult, ...(keepRemoval ? {} : { dailyOvertime: undefined }) }),
  });
  const updateParent = db.prepare(`UPDATE employee_attendance_records AS ear SET shift_snapshot = ?, updated_at = CURRENT_TIMESTAMP
    ${result ? ", overtime_actual_minutes = ?, overtime_eligible_minutes = ?, overtime_approved_minutes = ?, overtime_review_status = ?, overtime_minutes = 0, overtime_multiplier = 'NONE'" : ""}
    WHERE id = ? AND shift_snapshot IS ? AND check_in_time IS ? AND check_out_time IS ?
      AND overtime_review_status IS ? AND overtime_approved_minutes IS ? AND ${overtimePeriodEditable(await hasSalaryDateOwnership(db))}
      AND (? IS NULL OR EXISTS (SELECT 1 FROM employee_overtime_sessions WHERE id = ? AND revision = ?))`)
    .bind(updatedSnapshot, ...(result ? [result.actualMinutes, keepRemoval ? 0 : result.eligibleMinutes,
      keepRemoval ? 0 : result.approvedMinutes, keepRemoval ? null : result.status] : []),
      record.id, record.shift_snapshot ?? null, record.check_in_time, record.check_out_time,
      record.overtime_review_status ?? null, record.overtime_approved_minutes ?? null, previous?.id ?? null, previous?.id ?? null, previous?.revision ?? null);
  const write = previous ? db.prepare(`UPDATE employee_overtime_sessions
    SET started_at = ?, ended_at = ?, end_evidence = COALESCE(end_evidence, ?), revision = ?
    WHERE id = ? AND revision = ? AND changes() > 0`)
    .bind(session.startedAt, session.endedAt, evidence ? JSON.stringify(evidence) : null, session.revision, session.id, previous.revision)
    : db.prepare(`INSERT INTO employee_overtime_sessions (id, attendance_id, employee_id, started_at, ended_at, authorized_until,
      start_evidence, project_id, revision) SELECT ?,?,?,?,?,?,?,?,? WHERE changes() > 0`)
      .bind(session.id, record.id, record.employee_id, session.startedAt, session.endedAt, session.authorizedUntil,
        evidence ? JSON.stringify(evidence) : null, projectId, session.revision);
  const audit = JSON.stringify({ sessionId: session.id,
    previous: previous && { start: previous.startedAt, end: previous.endedAt },
    current: { start: session.startedAt, end: session.endedAt }, reason });
  try {
    const [parent, saved] = await db.batch([updateParent, write, db.prepare(`INSERT INTO employee_attendance_history
      (id, attendance_id, employee_id, attendance_date, previous_status, new_status, previous_overtime_minutes,
       new_overtime_minutes, change_reason, changed_by) SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes() > 0`)
      .bind(crypto.randomUUID(), record.id, record.employee_id, date, record.status, record.status,
        record.overtime_actual_minutes ?? 0, result?.actualMinutes ?? record.overtime_actual_minutes ?? 0, audit, actor)]);
    if (!parent?.meta.changes || !saved?.meta.changes) {
      throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance or payroll protection changed. Refresh and try again.");
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("OVERTIME_SESSION_CONFLICT")) {
      throw new ApiError(409, "OVERTIME_SESSION_CONFLICT", "Overtime cannot overlap regular attendance or another overtime session.");
    }
    throw error;
  }
  if (session.endedAt) {
    try {
      await refreshAutomatedAttendancePayroll(db, record.employee_id, date, await getActivePlan(context), actor);
    } catch { /* The existing attendance outbox retries the payroll sync. */ }
  }
}

async function handleAdditionalOvertime(context: Context<AppBindings>, stop: boolean, preview = false) {
  const { empRow } = await assertEmployeeSelfIdentity(context);
  const db = context.env.DB;
  const plan = await getActivePlan(context);
  if (!empRow || (!stop && resolveEmployeeAttendanceMode(plan) !== "AUTOMATED") || !await hasOvertimeSessions(db)) {
    throw new ApiError(409, "OVERTIME_NOT_AVAILABLE", "Additional overtime is unavailable.");
  }
  if (Number(empRow.userActive) !== 1 || empRow.employmentStatus !== "ACTIVE") {
    throw new ApiError(403, "ACCOUNT_INACTIVE", "Your employee account is inactive.");
  }
  const now = new Date();
  const nowIso = now.toISOString();
  const today = getKolkataTodayIso(now);
  const capture = await parseAttendanceCapture(context, stop ? employeeCheckOutSchema : employeeCheckInSchema);
  const requestedId = "attendanceId" in capture.input ? capture.input.attendanceId : undefined;
  if (stop && !requestedId) throw new ApiError(422, "OVERTIME_SESSION_REQUIRED", "Select the active overtime session to stop.");
  const active = await activeOvertimeSession(db, empRow.id, nowIso);
  if (stop && requestedId && active?.id !== requestedId) {
    const ended = await db.prepare("SELECT id FROM employee_overtime_sessions WHERE employee_id = ? AND id = ? AND ended_at IS NOT NULL")
      .bind(empRow.id, requestedId).first();
    if (ended && !preview) return context.json({ success: true, alreadyStopped: true });
    throw new ApiError(409, "OVERTIME_NOT_ACTIVE", "The overtime session is unavailable or needs its actual ending time entered by an administrator.");
  }
  if (stop && !active) throw new ApiError(409, "OVERTIME_NOT_ACTIVE", "There is no active overtime session.");
  if (!stop && active) {
    if (preview) throw new ApiError(409, "OVERTIME_SESSION_ACTIVE", "Overtime is already active.");
    return context.json({ success: true, activeOvertimeId: active.id, alreadyActive: true });
  }
  if (await findActiveAttendance(db, empRow.id, today, undefined, now)) {
    throw new ApiError(409, "ATTENDANCE_SESSION_ACTIVE", "Complete regular attendance before starting overtime.");
  }
  const activeDate = active
    ? await db.prepare("SELECT attendance_date FROM employee_attendance_records WHERE id = ?").bind(active.attendanceId).first<string>("attendance_date")
    : null;
  const origin = !active ? await readOvertimeOrigin(db, empRow.id,
    await resolvePunchShift(db, await getEmployeeShift(db, empRow.id, empRow.departmentId), now, true), now) : null;
  const record = activeDate ? await readCorrectionRecord(db, empRow.id, activeDate) : origin?.record;
  const snapshot = readShiftSnapshot(record?.shift_snapshot);
  if (!record || !snapshot) {
    throw new ApiError(409, "OVERTIME_NOT_AVAILABLE", "Additional overtime requires eligible completed attendance.");
  }
  const date = record.attendance_date;
  const settings = await db.prepare("SELECT * FROM attendance_settings WHERE id = 'default'").first<any>();
  const [locations, verification] = await Promise.all([
    resolveEmployeeAuthorizedLocations(db, empRow.id, plan, "AUTOMATED"),
    readEmployeePunchVerification(db, settings, true, empRow.id),
  ]);
  assertSelfAttendanceAllowed(locations);
  if (!preview && verification.selfieRequired && !capture.photo) {
    throw new ApiError(422, "ATTENDANCE_SELFIE_REQUIRED", "Take a selfie to record overtime.");
  }
  const workplace = punchWorkplacePolicy(settings, locations, verification.geofenceExempt, readEmployeeGeofenceRules(settings?.geofence_rules));
  const fence = !verification.liveTracking && (stop ? workplace.validateCheckOut : workplace.validateCheckIn) ? workplace : undefined;
  const result = verifyEmployeePunch(verification, capture.input, isApprovedPunchIp(trustedPunchIp(context.req.raw), settings?.allowed_ips), workplace, fence);
  if (result.blocked) {
    const denial = geofenceDenial(result.blocked);
    throw new ApiError(denial.status, denial.code, employeeGeofenceMessages[result.blocked.status]);
  }
  if (preview) return punchLocationPreview(context, result.workplace?.location?.name, result.geofence);
  const photo = capture.photo ? await storeAttendancePhoto(context, empRow.id, date, stop ? "check-out" : "check-in", capture.photo) : null;
  const evidence = { photo, latitude: capture.input.latitude, longitude: capture.input.longitude, address: capture.address, geofence: result.geofence };
  const session: OvertimeSession = active
    ? { ...active, endedAt: nowIso, revision: crypto.randomUUID() }
    : { id: crypto.randomUUID(), attendanceId: record.id, startedAt: nowIso, endedAt: null,
      authorizedUntil: new Date(Math.min(overtimeWindowEnd(date, snapshot.shift), origin?.nextStart ?? Infinity)).toISOString(), revision: crypto.randomUUID() };
  try {
    await saveOvertimeSession(context, record, session, active ?? undefined, stop ? "Overtime stopped" : "Overtime started", evidence,
      result.workplace?.location?.projectId ?? null);
  } catch (error) {
    if (photo) { try { await context.env.DOCUMENTS.delete(photo); } catch {} }
    throw error;
  }
  return context.json({ success: true, activeOvertimeId: stop ? null : session.id,
    ...(!stop && { trackingEligible: verification.liveTracking }) });
}

employeeAttendanceRoutes.post("/overtime-sessions/start", (context) => handleAdditionalOvertime(context, false));
employeeAttendanceRoutes.post("/overtime-sessions/stop", (context) => handleAdditionalOvertime(context, true));

// These routes stop at verification. Older servers reject them without recording a punch.
employeeAttendanceRoutes.post("/capture-verification/check-in", (context) => checkInEmployee(context, true));
employeeAttendanceRoutes.post("/capture-verification/check-out", (context) => checkOutEmployee(context, true));
employeeAttendanceRoutes.post("/capture-verification/overtime-start", (context) => handleAdditionalOvertime(context, false, true));
employeeAttendanceRoutes.post("/capture-verification/overtime-stop", (context) => handleAdditionalOvertime(context, true, true));

employeeAttendanceRoutes.patch("/daily/:employeeId/:date/overtime-sessions", async (context) => {
  const { employeeId, date } = context.req.param();
  const scope = await resolveAuthorizedEmployeeScope(context);
  const user = context.get("user");
  if (!canReviewEmployeeAttendance(user) || user.employeeId === employeeId || (scope && !scope.has(employeeId))) {
    throw new ApiError(403, "FORBIDDEN", "You are not authorized to correct these overtime sessions.");
  }
  const db = context.env.DB;
  const record = await readCorrectionRecord(db, employeeId, date);
  const snapshot = readShiftSnapshot(record?.shift_snapshot);
  if (!await hasOvertimeSessions(db) || !record || record.check_in_mode !== "AUTOMATED" || !snapshot?.overtimePolicy ||
      snapshot.overtimePolicy.id === manualStatutoryOvertime.id || !record.check_out_time) {
    throw new ApiError(409, "OVERTIME_NOT_AVAILABLE", "This record is unavailable for overtime corrections.");
  }
  const input = await parseJson(context, z.object({
    id: z.string().optional(), revision: z.string().optional(),
    start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }),
    reason: z.string().trim().min(3).max(300),
  }));
  const previous = input.id ? (await listOvertimeSessions(db, record.id)).find(({ id }) => id === input.id) : undefined;
  if (input.id && (!previous || previous.revision !== input.revision)) {
    throw new ApiError(409, "ATTENDANCE_CHANGED", "Overtime changed. Reload the attendance log.");
  }
  if (!(await getActivePlan(context)).features.includes("employee_attendance_automation") &&
    (!previous || previous.endedAt || Date.parse(input.start) !== Date.parse(previous.startedAt))) {
    throw new ApiError(403, "OVERTIME_CLOSURE_ONLY", "Enter the actual end time for an open overtime session.");
  }
  const end = Date.parse(input.end);
  const start = Date.parse(input.start);
  const deadline = previous ? Date.parse(previous.authorizedUntil) : overtimeWindowEnd(date, snapshot.shift);
  if (start < Date.parse(record.check_out_time) || start >= deadline || end <= start || end > Date.now()) {
    throw new ApiError(422, "INVALID_OVERTIME_TIMES", "Enter actual overtime after regular checkout, with a start inside the authorized working window.");
  }
  await saveOvertimeSession(context, record, {
    id: previous?.id ?? crypto.randomUUID(), attendanceId: record.id, startedAt: new Date(start).toISOString(),
    endedAt: new Date(end).toISOString(), authorizedUntil: new Date(deadline).toISOString(), revision: crypto.randomUUID(),
  }, previous, input.reason);
  return context.json({ success: true });
});

const periodPunchFingerprint = `SELECT json_group_array(revision) FROM (
  SELECT json_array(id, status, check_in_time, check_out_time, check_in_mode, shift_snapshot, approved_leave,
    checkout_expired_at, overtime_review_status, overtime_approved_minutes, updated_at) AS revision
  FROM employee_attendance_records WHERE employee_id = ?1 AND substr(attendance_date, 1, 7) = ?2
  ORDER BY attendance_date
)`;

employeeAttendanceRoutes.get("/periods/:employeeId/:period", async (context) => {
  const { employeeId, period } = context.req.param();
  const { year, month } = parseAndValidateDate(`${period}-01`);
  const allowed = await resolveAuthorizedEmployeeScope(context);
  if (allowed && !allowed.has(employeeId)) throw new ApiError(403, "FORBIDDEN", "Attendance is outside your scope.");
  const db = context.env.DB;
  const plan = await getActivePlan(context);
  const calendar = context.req.query("calendar") === "1";
  const unified = await hasUnifiedSalarySettlement(db);
  const [history, records, payroll, employee, settlements] = await Promise.all([
    db.prepare(`SELECT e.action, e.reason, e.created_at AS createdAt, u.display_name AS actor
      FROM automated_attendance_period_events e JOIN users u ON u.id = e.actor_id
      WHERE e.employee_id = ? AND e.period = ? ORDER BY e.id DESC`).bind(employeeId, period).all(),
    db.prepare(`SELECT attendance_date AS date, check_in_time AS checkIn, check_out_time AS checkOut, ${visibleSelfAttendanceStatus} AS status,
      total_working_minutes AS netMinutes, ear.check_in_mode, ear.shift_snapshot FROM employee_attendance_records ear
      LEFT JOIN shifts s ON s.id = ear.shift_id
      WHERE ear.employee_id = ?2 AND substr(ear.attendance_date, 1, 7) = ?3 ORDER BY ear.attendance_date`).bind(new Date().toISOString(), employeeId, period).all<
        ManualAttendanceRecord & { date: string; checkIn: string | null; checkOut: string | null; netMinutes: number }>(),
    db.prepare(`SELECT ${periodPayrollProtection} AS editable`).bind(employeeId, period, year, month).first<number>("editable"),
    db.prepare("SELECT user_id AS userId, joining_date AS joiningDate FROM employees WHERE id = ?")
      .bind(employeeId).first<{ userId: string; joiningDate: string | null }>(),
    calendar && await hasDailySalarySettlement(db) ? db.prepare(`SELECT attendance_date AS date
      FROM ${unified ? "employee_salary_date_protection" : "standard_salary_settled_days"} WHERE employee_id = ? AND attendance_date >= ? || '-01'
        AND attendance_date < date(? || '-01', '+1 month') AND ${unified ? "(dated_settled=1 OR standard_settled_paise>0)" : "settled_paise>0"}`)
      .bind(employeeId, period, period).all<{ date: string }>() : null,
  ]);
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  const fallback = await getEmployeeAttendanceMode(db, plan);
  const eligible = records.results.every((row) => automatedModeForRecord(row, fallback) === "AUTOMATED");
  const automated = records.results.some((row) => row.check_in_mode === "AUTOMATED") || fallback === "AUTOMATED";
  if (!automated && !calendar) {
    throw new ApiError(404, "AUTOMATED_ATTENDANCE_UNAVAILABLE", "This period uses manual attendance.");
  }
  const locked = history.results[0]?.action === "LOCK";
  return context.json({ locked, history: history.results, payrollProtected: !payroll,
    joiningDate: employee.joiningDate, settledDates: settlements?.results.map(({ date }) => date) ?? [],
    canManageLock: automated && isAdministrativeRole(context.get("user").role) && context.get("user").id !== employee.userId && Boolean(payroll) && (locked || (eligible && period < getKolkataTodayIso().slice(0, 7))),
    records: records.results.map(({ date, checkIn, checkOut, status, netMinutes, ...row }) =>
      ({ date, checkIn, checkOut, status, netMinutes, automated: automatedModeForRecord(row, fallback) === "AUTOMATED" })),
  });
});

employeeAttendanceRoutes.post("/periods/:employeeId/:period", async (context) => {
  const user = context.get("user");
  await resolveAuthorizedEmployeeScope(context, true);
  if (!isAdministrativeRole(user.role)) throw new ApiError(403, "FORBIDDEN", "Administrator access is required to lock attendance.");
  const { employeeId, period } = context.req.param();
  const { year, month } = parseAndValidateDate(`${period}-01`);
  const { action, reason } = await parseJson(context, z.object({
    action: z.enum(["LOCK", "UNLOCK"]), reason: z.string().trim().max(350).default(""),
  }));
  if (action === "UNLOCK" && reason.length < 3) throw new ApiError(422, "REASON_REQUIRED", "Enter a reason for unlocking.");
  const db = context.env.DB;
  const [previous, payroll, employee, plan] = await Promise.all([
    readMonthlyAttendanceLock(db, employeeId, period),
    db.prepare(`SELECT ${periodPayrollProtection} AS editable`).bind(employeeId, period, year, month).first<number>("editable"),
    db.prepare("SELECT user_id AS userId FROM employees WHERE id = ?").bind(employeeId).first<{ userId: string }>(),
    getActivePlan(context),
  ]);
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  if (employee.userId === user.id) throw new ApiError(403, "FORBIDDEN", "You cannot lock or unlock your own attendance.");
  if (!payroll) throw new ApiError(409, "ATTENDANCE_LOCKED", "This period is protected by payroll or salary settlement.");
  if ((previous?.action === "LOCK") === (action === "LOCK")) {
    throw new ApiError(409, "ATTENDANCE_CHANGED", "Reload the current attendance lock before changing it.");
  }
  let fingerprint: string | null = null;
  let policyRevision: number | null = null;
  if (action === "LOCK") {
    if (period >= getKolkataTodayIso().slice(0, 7)) throw new ApiError(422, "ATTENDANCE_INCOMPLETE", "Lock a completed calendar month.");
    [fingerprint, policyRevision] = await Promise.all([
      db.prepare(`SELECT (${periodPunchFingerprint}) AS revision`).bind(employeeId, period).first<string>("revision"),
      db.prepare("SELECT revision FROM payroll_approval_revision WHERE id = 1").first<number>("revision"),
    ]);
    if (await hasOvertimeSessions(db) && await db.prepare(`SELECT 1 FROM employee_overtime_sessions ot
      JOIN employee_attendance_records ear ON ear.id = ot.attendance_id
      WHERE ot.employee_id = ? AND substr(ear.attendance_date, 1, 7) = ? AND ot.ended_at IS NULL LIMIT 1`)
      .bind(employeeId, period).first()) {
      throw new ApiError(422, "OVERTIME_CHECKOUT_REQUIRED", "Record the actual end time of unfinished overtime before locking attendance.");
    }
    const [attendance, unresolved] = await Promise.all([
      readEmployeeMonthlyPayrollAttendance(db, employeeId, year, month, plan),
      db.prepare(`SELECT EXISTS (SELECT 1 FROM employee_attendance_records ear
        WHERE employee_id = ?1 AND substr(attendance_date, 1, 7) = ?2 AND (
         check_in_mode = 'MANUAL' OR json_type(${shiftSnapshot}, '$.manualSchedule') = 'object'
         OR status IN ('ON_WORKING','UNMARKED','MISSING_CHECKOUT','NOT_CHECKED_IN')
         OR (check_in_time IS NULL) <> (check_out_time IS NULL)
         OR (check_in_time IS NULL AND status IN ('PRESENT','FULL_DAY','HALF_DAY','HALF_DAY_FIRST_HALF','HALF_DAY_SECOND_HALF')
           AND approved_leave IS NULL)
         OR overtime_review_status = 'PENDING'
        )) AS unresolved`).bind(employeeId, period).first<number>("unresolved"),
    ]);
    if (!attendance.automatedCalendar || !attendance.hasDailyRecords || attendance.manualAggregateOverlap ||
        attendance.attendance.completion_status !== "COMPLETE" || unresolved) {
      throw new ApiError(422, "ATTENDANCE_INCOMPLETE", "Resolve incomplete days, missing punches and pending overtime before locking automated attendance.");
    }
  }
  const result = await db.prepare(`INSERT INTO automated_attendance_period_events (employee_id, period, action, reason, actor_id)
    SELECT ?1, ?2, ?5, ?6, ?7 WHERE ${periodPayrollProtection}
      AND (SELECT id FROM automated_attendance_period_events WHERE employee_id = ?1 AND period = ?2 ORDER BY id DESC LIMIT 1) IS ?8
      AND (?5 = 'UNLOCK' OR ((${periodPunchFingerprint}) IS ?9
        AND (SELECT revision FROM payroll_approval_revision WHERE id = 1) IS ?10))`)
    .bind(employeeId, period, year, month, action, reason, user.id, previous?.id ?? null, fingerprint, policyRevision).run();
  if (!result.meta.changes) throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance or payroll changed. Reload the period and try again.");
  return context.json({ locked: action === "LOCK" });
});

const noShowEmployee = `SELECT e.id, e.user_id AS userId, e.joining_date AS joiningDate, e.department_id AS departmentId
  FROM employees e JOIN users u ON u.id = e.user_id
  WHERE e.employment_status = 'ACTIVE' AND u.is_active = 1 AND u.role NOT IN ('CLIENT','OWNER','SUPER_ADMIN')`;
type NoShowEmployee = { id: string; userId: string; joiningDate: string; departmentId: string | null };

async function writeAutomatedNoShow(db: D1Database, employee: NoShowEmployee, date: string,
  shift: EmployeeShift, calendarDay: EmployeeCalendarDay, actor?: { id: string; reason: string }) {
  const unified = await hasUnifiedSalarySettlement(db);
  const authoritative = unified && await hasPlanChangeSchema(db);
  const window = authoritative ? getEmployeeShiftWindow(date,shift) : null;
  if (window && (!Number.isFinite(window.startsAt) || !Number.isFinite(window.endsAt))) return false;
  if (employee.joiningDate > date || (calendarDay.kind !== "WORKDAY" && (!unified || actor))) return false;
  const status = calendarDay.kind === "WORKDAY" ? "ABSENT" : calendarDay.kind;
  const { year, month } = parseAndValidateDate(date);
  const period = date.slice(0, 7);
  const id = crypto.randomUUID();
  const snapshot = JSON.stringify({ ...shift, calendarDay,
    ...(status === "ABSENT" && { noShow: actor ? "CONFIRMED" : "WINDOW_EXPIRED" }),
  });
  const source = actor ? "ADMIN_NO_SHOW" : status === "ABSENT" ? "AUTO_NO_SHOW" : "AUTO_CALENDAR";
  const write = db.prepare(`INSERT INTO employee_attendance_records
    (id, employee_id, attendance_date, status, check_in_mode, attendance_source, verification_status, marked_by, shift_id, shift_snapshot, remarks)
    SELECT ?1, ?2, ?3, ?13, 'AUTOMATED', 'ADMIN', ?4, ?5, ?6, ?7, ?8
    WHERE NOT EXISTS (SELECT 1 FROM payroll_entries WHERE employee_id = ?2 AND year = ?9 AND month = ?10
      AND (status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID') OR paid_amount_paise > 0))
    AND ${unified ? businessSalaryDateProtection("?2","?3") : `NOT EXISTS (SELECT 1 FROM employee_salary_settlement_periods
      WHERE employee_id = ?2 AND salary_year = ?9 AND salary_month = ?10 AND owner <> 'BUSINESS')`}
    ${authoritative ? `AND (SELECT plan FROM employee_salary_plan_transitions
      WHERE julianday(observed_at)<=julianday(?14) ORDER BY julianday(observed_at) DESC,id DESC LIMIT 1)='BUSINESS'
      AND NOT EXISTS (SELECT 1 FROM employee_salary_plan_transitions WHERE plan<>'BUSINESS'
        AND julianday(observed_at)>julianday(?14) AND julianday(observed_at)<julianday(?15))` : unified ? `AND (?13='ABSENT' OR EXISTS (
      SELECT 1 FROM employee_salary_plan_transitions t WHERE t.id=(SELECT id FROM employee_salary_plan_transitions
        WHERE effective_date<=?3 ORDER BY id DESC LIMIT 1) AND t.plan='BUSINESS'))` : ""}
    AND NOT EXISTS (SELECT 1 FROM employee_attendance_records ear WHERE employee_id = ?2 AND substr(attendance_date, 1, 7) = ?11
      AND (check_in_mode = 'MANUAL' OR json_type(${shiftSnapshot}, '$.manualSchedule') = 'object'))
    AND NOT EXISTS (SELECT 1 FROM payroll_attendance WHERE employee_id = ?2 AND year = ?9 AND month = ?10
      AND json_extract(CASE WHEN json_valid(attendance_breakdown_json) THEN attendance_breakdown_json END, '$.mode') = 'MANUAL'
      AND marked_working_days > 0)
    AND COALESCE((SELECT action FROM automated_attendance_period_events WHERE employee_id = ?2 AND period = ?11
      ORDER BY id DESC LIMIT 1), 'UNLOCK') <> 'LOCK'
    AND NOT EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.employee_id = ?2 AND lr.status = 'APPROVED'
      AND ?3 BETWEEN lr.start_date AND lr.end_date
      AND (lr.policy_snapshot IS NULL OR ?3 IN (SELECT value FROM json_each(lr.policy_snapshot, '$.dates'))))
    AND (?12 = 1 OR NOT EXISTS (SELECT 1 FROM employee_attendance_gps_attempts
      WHERE employee_id = ?2 AND attendance_date = ?3 AND outcome = 'GEOFENCE_BLOCKED'))
    ON CONFLICT(employee_id, attendance_date) DO UPDATE SET status = excluded.status,
      verification_status = excluded.verification_status,
      shift_snapshot = excluded.shift_snapshot, marked_by = excluded.marked_by, remarks = excluded.remarks, updated_at = CURRENT_TIMESTAMP
    WHERE employee_attendance_records.check_in_mode = 'AUTOMATED'
      AND employee_attendance_records.check_in_time IS NULL AND employee_attendance_records.check_out_time IS NULL
      AND employee_attendance_records.approved_leave IS NULL
      AND ((?12 = 1 AND employee_attendance_records.verification_status = 'AUTO_NO_SHOW' AND employee_attendance_records.status = 'ABSENT')
        OR (employee_attendance_records.status IN ('NOT_CHECKED_IN','UNMARKED') AND
          COALESCE(employee_attendance_records.verification_status, '') NOT IN ('ADMIN_OVERRIDE','ADMIN_MANUAL','ADMIN_RECORDED')))`)
    .bind(id, employee.id, date, source, actor?.id ?? employee.userId, shift.id, snapshot,
      actor?.reason ?? (status === "ABSENT" ? "No punch after the attendance window" : ""), year, month, period, Number(Boolean(actor)), status, ...(window ? [new Date(window.startsAt).toISOString(),new Date(window.endsAt).toISOString()] : []));
  if (!actor) return (await write.run()).meta.changes > 0;
  const [saved] = await db.batch([write, db.prepare(`INSERT INTO employee_attendance_history
      (id, attendance_id, employee_id, attendance_date, new_status, change_reason, changed_by)
    SELECT ?, id, employee_id, attendance_date, status, ?, ? FROM employee_attendance_records
    WHERE employee_id = ? AND attendance_date = ? AND changes() > 0`)
    .bind(crypto.randomUUID(), actor.reason, actor.id, employee.id, date)]);
  return Boolean(saved?.meta.changes);
}

function noShowWindowEnd(date: string, shift: EmployeeShift) {
  const midnight = Date.parse(`${date}T00:00:00+05:30`);
  return midnight + (shift.isOvernight || shift.endTime < shift.startTime ? 2 : 1) * 86_400_000;
}

employeeAttendanceRoutes.post("/daily/:employeeId/:date/no-show", async (context) => {
  const user = context.get("user");
  const { employeeId, date } = context.req.param();
  parseAndValidateDate(date);
  const { reason } = await parseJson(context, z.object({ reason: z.string().trim().min(3).max(350) }));
  const scope = await resolveAuthorizedEmployeeScope(context, true);
  if (!canReviewEmployeeAttendance(user) || (scope && !scope.has(employeeId))) {
    throw new ApiError(403, "FORBIDDEN", "Attendance management permission is required.");
  }
  const db = context.env.DB;
  const plan = await getActivePlan(context);
  const employee = await db.prepare(`${noShowEmployee} AND e.id = ?`).bind(employeeId).first<NoShowEmployee>();
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  if (employee.userId === user.id) throw new ApiError(403, "FORBIDDEN", "You cannot confirm your own attendance.");
  if (await getEmployeeAttendanceMode(db, plan) !== "AUTOMATED") {
    throw new ApiError(409, "ATTENDANCE_MODE_CHANGED", "This date is not available for automated no-show confirmation.");
  }
  const [shift, holidays] = await Promise.all([
    getEmployeeShift(db, employeeId, employee.departmentId).then((assigned) => resolveDatedShift(db, assigned, date)),
    readEmployeeHolidayCalendar(db, date, date, employeeId),
  ]);
  if (Date.now() < noShowWindowEnd(date, shift)) {
    throw new ApiError(409, "ATTENDANCE_WINDOW_OPEN", "Wait until the attendance window closes before confirming a no-show.");
  }
  const day = classifyEmployeeDay(date, shift, holidays.forEmployee(employeeId, true).get(date));
  if (!await writeAutomatedNoShow(db, employee, date, shift, day, { id: user.id, reason })) {
    throw new ApiError(409, "NO_SHOW_UNAVAILABLE", "Only an eligible working day without punches or leave can be confirmed.");
  }
  return context.json({ success: true, payrollSync: await refreshAutomatedAttendancePayroll(db, employeeId, date, plan, user.id) });
});

export async function processAutomatedAttendanceNoShows(db: D1Database, plan: PlanValidationResult) {
  const authoritative = await hasPlanChangeSchema(db);
  if (!authoritative && await getEmployeeAttendanceMode(db, plan) !== "AUTOMATED") {
    const today = getKolkataTodayIso();
    await db.prepare(`UPDATE automated_attendance_no_show_cursor SET attendance_date = ?, last_employee_id = ''
      WHERE attendance_date < ?`).bind(today, today).run();
    return;
  }
  const cursors = await db.prepare("SELECT kind, attendance_date, last_employee_id FROM automated_attendance_no_show_cursor")
    .all<{ kind: "DAY" | "OVERNIGHT"; attendance_date: string; last_employee_id: string }>();
  const now = Date.now();
  for (const cursor of cursors.results) {
    const date = cursor.attendance_date;
    const windowEnd = Date.parse(`${date}T00:00:00+05:30`) + (cursor.kind === "OVERNIGHT" ? 2 : 1) * 86_400_000;
    if (now < windowEnd) continue;
    if (authoritative) {
      const eligibility = await db.prepare(`SELECT
        (SELECT plan FROM employee_salary_plan_transitions WHERE effective_date<? ORDER BY id DESC LIMIT 1) previous,
        (SELECT MIN(effective_date) FROM employee_salary_plan_transitions WHERE plan='BUSINESS' AND effective_date>=?) next`)
        .bind(date,date).first<{previous:string|null;next:string|null}>();
      if (eligibility?.previous !== "BUSINESS" && eligibility?.next !== date) {
        const today = getKolkataTodayIso(new Date(now));
        const next = eligibility?.next && eligibility.next < today ? eligibility.next : today;
        await db.prepare(`UPDATE automated_attendance_no_show_cursor SET attendance_date=?,last_employee_id=''
          WHERE kind=? AND attendance_date=? AND last_employee_id=?`).bind(next,cursor.kind,date,cursor.last_employee_id).run();
        continue;
      }
    }

    const [employees, holidays] = await Promise.all([
      db.prepare(`${noShowEmployee} AND e.joining_date <= ? AND e.id > ? ORDER BY e.id LIMIT 60`)
        .bind(date, cursor.last_employee_id).all<NoShowEmployee>(),
      readEmployeeHolidayCalendar(db, date, date),
    ]);
    for (const employee of employees.results) {
      const shift = await resolveDatedShift(db, await getEmployeeShift(db, employee.id, employee.departmentId), date);
      if (noShowWindowEnd(date, shift) !== windowEnd) continue;
      await writeAutomatedNoShow(db, employee, date, shift,
        classifyEmployeeDay(date, shift, holidays.forEmployee(employee.id, true).get(date)));
    }
    const nextDay = employees.results.length < 60;
    await db.prepare(`UPDATE automated_attendance_no_show_cursor SET attendance_date = ?, last_employee_id = ?
      WHERE kind = ? AND attendance_date = ? AND last_employee_id = ?`)
      .bind(nextDay ? getKolkataTodayIso(new Date(Date.parse(`${date}T12:00:00+05:30`) + 86_400_000)) : date,
        nextDay ? "" : employees.results.at(-1)!.id, cursor.kind, date, cursor.last_employee_id).run();
  }
}

employeeAttendanceRoutes.post("/daily/:employeeId/:date/fine-approval", async (context) => {
  const user = context.get("user");
  await resolveAuthorizedEmployeeScope(context, true);
  if (!isAdministrativeRole(user.role) || !user.permissions.includes("payroll.approve")) {
    throw new ApiError(403, "FORBIDDEN", "Payroll approval permission is required.");
  }
  const { employeeId, date } = context.req.param();
  const { year, month } = parseAndValidateDate(date);
  const input = await parseJson(context, z.object({
    expectedRevision: z.string().length(44),
    excludesExistingDeductions: z.literal(true).optional(),
    reason: z.enum(attendanceFineReasons), reviewNote: z.string().trim().min(3).max(350),
    clearance: approvedAttendanceFineSchema.omit({ reason: true }).nullable(),
  }));
  const db = context.env.DB;
  const unified = await hasUnifiedSalarySettlement(db);
  const [record, employee, periodProtection] = await Promise.all([
    readCorrectionRecord(db, employeeId, date),
    db.prepare("SELECT user_id FROM employees WHERE id = ?").bind(employeeId).first<string>("user_id"),
    db.prepare(`SELECT ${unified ? businessSalaryDateProtection("?1","?2") : periodPayrollProtection} AS editable`).bind(...(unified ? [employeeId,date] : [employeeId,date.slice(0,7),year,month])).first<number>("editable"),
  ]);
  if (!employee || employee === user.id) throw new ApiError(403, "FORBIDDEN", "You cannot approve your own attendance fine.");
  if (!periodProtection || (await readMonthlyAttendanceLock(db, employeeId, date.slice(0, 7)))?.action === "LOCK") {
    throw new ApiError(409, "ATTENDANCE_LOCKED", "Attendance or payroll is already protected for this period.");
  }
  if (!record || record.check_in_mode !== "AUTOMATED" || record.approved_leave || !record.check_out_time) {
    throw new ApiError(422, "FINE_UNAVAILABLE", "Fine approval requires closed automated attendance on an eligible day.");
  }
  if (input.expectedRevision !== await correctionRevision(record)) {
    throw new ApiError(409, "ATTENDANCE_CHANGED", "Reload the log and review the current attendance.");
  }
  const prior = readApprovedAttendanceFines(record.shift_snapshot);
  const clearance = input.clearance;
  const recorded = readDailyFines(record.shift_snapshot);
  if (clearance) {
    if (!input.excludesExistingDeductions) {
      throw new ApiError(422, "FINE_CLEARANCE_INVALID", "Confirm this incident is not already included in another salary deduction.");
    }
    const report = (await getEmployeePunctualityReports(db, date, date, employeeId)).get(record.id);
    const proposal = effectiveDailyFines(record.shift_snapshot, report, record.status, record.check_out_time)
      .find(({ reason }) => reason === input.reason);
    const today = getKolkataTodayIso();
    const lastRecoveryDay = getKolkataTodayIso(new Date(Date.parse(`${date}T12:00:00+05:30`) + 90 * 86_400_000));
    if (proposal?.deduction !== "FIXED" || clearance.amountPaise > (proposal.fixedAmountPaise ?? 0) ||
        clearance.amountPaise > clearance.maximumFinePaise || clearance.clearedOn < date || clearance.clearedOn > today ||
        clearance.recoverBy < today || clearance.recoverBy > lastRecoveryDay) {
      throw new ApiError(422, "FINE_CLEARANCE_INVALID", "Use a valid documented clearance within the fixed proposal amount and recovery window.");
    }
    const normalized = clearance.clearanceReference.toLowerCase();
    if (Object.entries(prior).some(([reason, fine]) => reason !== input.reason && fine.clearanceReference.toLowerCase() === normalized)) {
      throw new ApiError(409, "FINE_CLEARANCE_USED", "This clearance already covers another attendance fine.");
    }
    recorded[input.reason] = proposal;
    prior[input.reason] = { ...clearance, reason: input.reason };
  } else {
    if (!prior[input.reason]) throw new ApiError(409, "FINE_UNAVAILABLE", "This attendance fine has no approval to revoke.");
    delete prior[input.reason];
  }
  const next = JSON.stringify({ ...readAttendanceJson<Record<string, unknown>>(record.shift_snapshot), approvedFines: prior,
    dailyFines: recorded, punchCorrectionRevision: crypto.randomUUID() });
  const audit = clearance ? `Approved fixed attendance fine · ${clearance.clearanceReference} · ${clearance.amountPaise} paise · ${input.reviewNote}`
    : `Revoked attendance fine approval · ${input.reason} · ${input.reviewNote}`;
  const [saved] = await db.batch([
    db.prepare(`UPDATE employee_attendance_records AS ear
      SET shift_snapshot = ?5, updated_at = CURRENT_TIMESTAMP
      WHERE employee_id = ?1 AND attendance_date = ?6 AND shift_snapshot IS ?7 AND ${unified ? businessSalaryDateProtection("?1","?6") : periodPayrollProtection}
      AND ?2 IS NOT NULL AND ?3 IS NOT NULL AND ?4 IS NOT NULL
      AND (?8 IS NULL OR NOT EXISTS (SELECT 1 FROM manual_employee_fine_clearances manual
        WHERE manual.employee_id = ?1 AND lower(manual.evidence_reference) = lower(?8)
          AND manual.recovered_payment_id IS NOT NULL))
      AND (?8 IS NULL OR NOT EXISTS (
        SELECT 1 FROM employee_attendance_records other, json_each(CASE WHEN json_valid(other.shift_snapshot) THEN other.shift_snapshot END, '$.approvedFines') approval
        WHERE other.employee_id = ?1 AND other.id <> ear.id AND json_valid(other.shift_snapshot)
          AND lower(json_extract(approval.value, '$.clearanceReference')) = lower(?8)
      ))`).bind(employeeId, date.slice(0, 7), year, month, next, date, record.shift_snapshot, clearance?.clearanceReference ?? null),
    db.prepare(`INSERT INTO employee_attendance_history
      (id, attendance_id, employee_id, attendance_date, previous_status, new_status, change_reason, changed_by)
      SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`)
      .bind(crypto.randomUUID(), record.id, employeeId, date, record.status, record.status, audit, user.id),
  ]);
  if (!saved?.meta.changes) throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance changed or the clearance is already recorded.");
  return context.json({ success: true, payrollSync: await refreshAutomatedAttendancePayroll(db, employeeId, date, await getActivePlan(context), user.id) });
});

const dailyAdjustmentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("punches"),
    checkIn: z.iso.datetime().nullable().optional(),
    checkOut: z.iso.datetime().nullable().optional(),
    expectedRevision: z.string().length(44).nullable().optional(),
    note: z.string().trim().min(3).max(350),
  }),
  z.object({ kind: z.literal("status"),
    status: z.enum(["UNMARKED", "FULL_DAY", "ABSENT", "HALF_DAY", "HALF_DAY_FIRST_HALF", "HALF_DAY_SECOND_HALF", "PAID_LEAVE", "UNPAID_LEAVE"]),
    note: z.string().trim().min(3).max(350) }),
  z.object({ kind: z.literal("overtime"), minutes: z.number().int().min(0).max(1440), note: z.string().trim().min(3).max(350) }),
  z.object({ kind: z.literal("fine"), reason: z.enum(attendanceFineReasons), fine: attendanceFineSchema.nullable() }),
  z.object({ kind: z.literal("overtime-automatic"), expectedRevision: z.string().length(44) }),
  z.object({ kind: z.literal("fine-automatic"), reason: z.enum(attendanceFineReasons), expectedRevision: z.string().length(44) }),
]);

employeeAttendanceRoutes.patch("/daily/:employeeId/:date", (context) => adjustDailyAttendance(context, false));
employeeAttendanceRoutes.post("/daily/:employeeId/:date/preview", (context) => adjustDailyAttendance(context, true));

async function adjustDailyAttendance(context: Context<AppBindings>, preview: boolean) {
  const user = context.get("user");
  const allowed = await resolveAuthorizedEmployeeScope(context, true);
  const employeeId = context.req.param("employeeId")!;
  const date = context.req.param("date")!;
  const { year, month } = parseAndValidateDate(date);
  assertIndependentEmploymentAction(user, employeeId);
  const change = await parseJson(context, dailyAdjustmentSchema);
  if ((change.kind !== "status" && !canReviewEmployeeAttendance(user)) || (allowed && !allowed.has(employeeId))) {
    throw new ApiError(403, "FORBIDDEN", "Attendance management permission is required for this employee.");
  }
  const db = context.env.DB;
  const [employee, record, lock, plan] = await Promise.all([
    db.prepare("SELECT user_id, joining_date FROM employees WHERE id = ? AND employment_status = 'ACTIVE'")
      .bind(employeeId).first<{ user_id: string; joining_date: string }>(),
    readCorrectionRecord(db, employeeId, date),
    isEmployeePayrollLocked(db, employeeId, year, month),
    getActivePlan(context),
  ]);
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  if (change.kind !== "status" && user.id === employee.user_id) throw new ApiError(403, "FORBIDDEN", "You cannot correct your own attendance.");
  if (lock.locked) throw new ApiError(409, "ATTENDANCE_LOCKED", "Payroll is already finalized for this attendance.");
  if (date > getKolkataTodayIso() || (employee.joining_date && date < employee.joining_date)) {
    throw new ApiError(422, "INVALID_ATTENDANCE_DATE", "Select an attendance date during employment that has already started.");
  }

  const existing = readShiftSnapshot(record?.shift_snapshot);
  const snapshot = readAttendanceJson<Record<string, unknown>>(record?.shift_snapshot) ?? {};
  const mode = automatedModeForRecord(record, await getEmployeeAttendanceMode(db, plan));
  const automated = mode === "AUTOMATED";
  if (preview && (!automated || change.kind !== "punches")) {
    throw new ApiError(422, "PREVIEW_UNAVAILABLE", "Preview is available for automated punch corrections.");
  }
  if (automated && change.kind === "status") {
    throw new ApiError(422, "AUTOMATED_STATUS_CALCULATED", "Correct the punch times to recalculate automated attendance.");
  }
  const unified = automated && await hasUnifiedSalarySettlement(db);
  const dateProtection = unified ? businessSalaryDateProtection("ear.employee_id","ear.attendance_date") : attendancePayrollUnlocked;
  if (automated && !await db.prepare(`SELECT ${unified ? businessSalaryDateProtection("?1","?2") : periodPayrollProtection} AS editable`)
    .bind(...(unified ? [employeeId,date] : [employeeId,date.slice(0,7),year,month])).first<number>("editable")) {
    throw new ApiError(409, "ATTENDANCE_LOCKED", "This attendance date is protected by salary settlement.");
  }
  if (automated && (await readMonthlyAttendanceLock(db, employeeId, date.slice(0, 7)))?.action === "LOCK") {
    throw new ApiError(409, "ATTENDANCE_LOCKED", "Automated attendance is locked for this period.");
  }
  const restoringAutomatic = change.kind === "overtime-automatic" || change.kind === "fine-automatic";
  if (restoringAutomatic && (!automated || !record?.check_in_time || !record.check_out_time)) {
    throw new ApiError(422, "AUTOMATIC_ADJUSTMENT_UNAVAILABLE", "Automatic adjustments require a closed automated attendance record.");
  }
  if (automated && (change.kind === "punches" || restoringAutomatic) && change.expectedRevision !== await correctionRevision(record)) {
    throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance changed. Reload the log before making another correction.");
  }
  const schedule = existing ? { ...existing, shift: existing.shift, workingHours: existing.workingHours, calendarDay: existing.calendarDay }
    : (automated
    ? await readAutomatedCorrectionSchedule(db, employeeId, date, change.kind === "punches" ? change.checkIn : undefined)
    : await resolveManualSchedule(db, employeeId, date).then(({ workingHoursPolicy, calendarDay, overtimePolicy, ...shift }) => ({
        shift, workingHours: workingHoursPolicy, calendarDay, overtimePolicy,
        punctualityRules: undefined, overtimeRules: undefined, workedExcluded: undefined,
      })));
  const { shift, workingHours } = schedule;
  const dayType = existing?.calendarDay?.kind ??
    (record?.status === "HOLIDAY" || record?.status === "WEEKLY_OFF" ? record.status : schedule.calendarDay?.kind ?? "WORKDAY");
  const leave = readAttendanceJson<EmployeeApprovedLeave>(record?.approved_leave);
  let status = record?.status ?? (leave ? approvedLeaveStatus(leave, date) : dayType === "WORKDAY" ? "UNMARKED" : dayType);
  let checkIn = record?.check_in_time ?? null;
  let checkOut = record?.check_out_time ?? null;
  let workingMinutes = record?.total_working_minutes ?? 0;
  let overtime: EmployeeOvertimeResult | undefined;
  let overtimeChanged = false;
  let calculation: ReturnType<typeof calculateShiftAttendance> | undefined;
  let legacyMinutes = record?.overtime_minutes ?? 0;
  let legacyMultiplier = record?.overtime_multiplier ?? "NONE";
  let audit: string;
  let punchCorrection: string | null = null;
  const nextSnapshot: Record<string, unknown> = {
    ...shift, workingHoursPolicy: workingHours, calendarDay: schedule.calendarDay, overtimePolicy: schedule.overtimePolicy,
    ...(automated && !existing ? { punctualityRules: schedule.punctualityRules, overtimeRules: schedule.overtimeRules,
      overtimeSessionWorkflow: "overtimeSessionWorkflow" in schedule && schedule.overtimeSessionWorkflow,
      latePolicy: "latePolicy" in schedule ? schedule.latePolicy : undefined,
      earlyDeparturePolicy: "earlyDeparturePolicy" in schedule ? schedule.earlyDeparturePolicy : undefined } : {}),
    ...snapshot,
  };
  if (!automated && !nextSnapshot.manualSchedule) {
    nextSnapshot.manualSchedule = { scheduledMinutes: scheduledMinutesForShift(shift, date, workingHours) };
  }

  async function calculateAutomaticOvertime(
    start: string | null, end: string | null, workedExcluded: typeof schedule.workedExcluded,
    fallbackMinutes: number, statutoryMinutes = 0,
  ): Promise<EmployeeOvertimeResult | undefined> {
    delete nextSnapshot.dailyOvertime;
    delete nextSnapshot.overtimePolicyResult;
    const policy = schedule.overtimePolicy?.id === manualStatutoryOvertime.id ? undefined : schedule.overtimePolicy;
    if (!policy) delete nextSnapshot.overtimePolicy;
    if (!start || !end) return;
    if (policy) {
      const extras = record?.id ? await listOvertimeSessions(db, record.id) : [];
      const sessionWorkflow = extras.length > 0 || ("overtimeSessionWorkflow" in schedule && schedule.overtimeSessionWorkflow === true);
      const result = await calculateAssignedOvertime(db, {
        employeeId, date, checkIn: start, checkOut: end, shift, workingHours, workedExcluded,
        netMinutes: workingMinutes, dayType, policy, requiresEntitlementReview: !sessionWorkflow,
        sessionWorkflow, additionalMinutes: additionalOvertimeMinutes(extras, workingHours),
      });
      nextSnapshot.overtimePolicyResult = result.policyResult;
      return result;
    }
    const enrolled = "overtimeSessionWorkflow" in schedule && schedule.overtimeSessionWorkflow === true;
    if (enrolled) {
      fallbackMinutes = 0;
      statutoryMinutes = dayType === "WORKDAY"
        ? Math.max(statutoryMinutes, workingMinutes - 480, await weeklyOvertimeReviewMinutes(db, employeeId, date, workingMinutes))
        : workingMinutes;
    }
    const configured = !enrolled && schedule.overtimeRules ? calculateEmployeeOvertime({
      attendanceDate: date, checkInTime: start, checkOutTime: end, shift, workingHours, workedExcluded,
      totalWorkingMinutes: workingMinutes, rules: { ...schedule.overtimeRules, requiresApproval: true },
      isNonWorkingDay: dayType !== "WORKDAY",
    }) : undefined;
    if (configured && configured.eligibleMinutes >= statutoryMinutes) return configured;
    const reviewMinutes = Math.max(fallbackMinutes, statutoryMinutes);
    if (!reviewMinutes) return;
    const result = evaluateOvertimeDuration(manualStatutoryOvertime, dayType, configured?.actualMinutes ?? fallbackMinutes, reviewMinutes, true);
    nextSnapshot.overtimePolicy = manualStatutoryOvertime;
    nextSnapshot.overtimePolicyResult = result.policyResult;
    return result;
  }

  if (change.kind === "status") {
    const requested = change.status;
    if (leave) {
      const leaveStatus = leave.isPaid ? "PAID_LEAVE" : "UNPAID_LEAVE";
      const otherHalf = leave.session === "FIRST_HALF" ? "HALF_DAY_SECOND_HALF" : "HALF_DAY_FIRST_HALF";
      if (leave.units === 0.5 && (requested === otherHalf || requested === "HALF_DAY")) status = otherHalf;
      else if (leave.units === 1 && requested === leaveStatus) status = leaveStatus;
      else throw new ApiError(422, "LEAVE_ATTENDANCE_CONFLICT", "Preserve approved leave and mark only an available worked half.");
    } else if (dayType !== "WORKDAY") {
      throw new ApiError(422, "NON_WORKING_DAY", "Attendance status is protected for holidays and weekly offs.");
    } else {
      if (plan.features.includes("employee_attendance_automation") && (requested === "PAID_LEAVE" || requested === "UNPAID_LEAVE")) {
        throw new ApiError(422, "LEAVE_APPROVAL_REQUIRED", "Use the leave request flow to mark paid or unpaid leave.");
      }
      status = requested;
    }
    nextSnapshot.dailyStatusOverride = status !== "UNMARKED";
    if (!automated && !checkIn) {
      const scheduled = scheduledMinutesForShift(shift, date, workingHours);
      const manualOvertime = existing?.manualOvertime ?? 0;
      workingMinutes = (status === "FULL_DAY" ? scheduled : status.startsWith("HALF_DAY") ? Math.floor(scheduled / 2) : 0) + manualOvertime;
      if (manualOvertime || schedule.overtimePolicy || workingMinutes > 480) {
        const policy = schedule.overtimePolicy ?? manualStatutoryOvertime;
        const minimum = Math.max(manualOvertime, workingMinutes - 480, await weeklyOvertimeReviewMinutes(db, employeeId, date, workingMinutes));
        if (minimum !== (record?.overtime_actual_minutes ?? 0)) {
          const result = evaluateOvertimeDuration(policy, dayType, manualOvertime, minimum, true);
          overtime = result;
          overtimeChanged = true;
          nextSnapshot.manualOvertime = manualOvertime;
          nextSnapshot.overtimePolicy = policy;
          nextSnapshot.overtimePolicyResult = result.policyResult;
          legacyMinutes = 0;
          legacyMultiplier = "NONE";
        }
      }
    }
    audit = change.note;
  } else if (change.kind === "fine-automatic") {
    const fines = readDailyFines(record?.shift_snapshot);
    if (!Object.hasOwn(fines, change.reason)) return context.json({ success: true });
    const previous = fines[change.reason];
    delete fines[change.reason];
    const approved = readApprovedAttendanceFines(record?.shift_snapshot);
    delete approved[change.reason];
    nextSnapshot.dailyFines = fines;
    nextSnapshot.approvedFines = approved;
    audit = `Restored automatic fine: ${change.reason} · ${JSON.stringify({ previous })}`;
  } else if (change.kind === "overtime-automatic") {
    if (snapshot.dailyOvertime === undefined) return context.json({ success: true });
    const fallbackMinutes = calculateShiftAttendance({
      checkInTime: checkIn!, checkOutTime: checkOut!, attendanceDateIso: date, shift, workingHours, workedExcluded: schedule.workedExcluded,
    }).overtimeMinutes;
    const statutoryMinutes = dayType === "WORKDAY"
      ? Math.min(workingMinutes, Math.max(0, workingMinutes - 480, await weeklyOvertimeReviewMinutes(db, employeeId, date, workingMinutes)))
      : workingMinutes;
    overtime = await calculateAutomaticOvertime(checkIn, checkOut, schedule.workedExcluded, fallbackMinutes, statutoryMinutes);
    overtimeChanged = true;
    legacyMinutes = 0;
    legacyMultiplier = "NONE";
    audit = `Restored automatic overtime (previous adjustment: ${snapshot.dailyOvertime} min)`;
  } else if (change.kind === "fine") {
    if (change.fine && change.reason !== change.fine.reason) throw new ApiError(422, "INVALID_FINE", "The fine reason must match.");
    if (change.fine && (leave || dayType !== "WORKDAY" || ["PAID_LEAVE", "UNPAID_LEAVE", "HOLIDAY", "WEEKLY_OFF"].includes(status))) {
      throw new ApiError(422, "FINE_UNAVAILABLE", "Fines are unavailable on approved leave and non-working days.");
    }
    if (change.fine && automated && change.reason !== "OTHER") {
      const report = (await getEmployeePunctualityReports(db, date, date, employeeId)).get(record?.id ?? "");
      const decision = change.reason === "LATE_ARRIVAL" ? report?.latePolicy : report?.earlyDeparturePolicy;
      const condition = decision?.condition;
      if (decision?.status !== "REVIEW_REQUIRED" || !condition || status !== "FULL_DAY" || !checkOut ||
          !matchesFinePolicy(change.fine, decision.minutes, condition)) {
        throw new ApiError(422, "FINE_POLICY_MISMATCH", "Use the deduction and duration from the applicable attendance policy. Correct punch times first if needed.");
      }
    }
    const prior = readDailyFines(record?.shift_snapshot);
    nextSnapshot.dailyFines = { ...prior, [change.reason]: change.fine };
    if (automated) {
      const approved = readApprovedAttendanceFines(record?.shift_snapshot);
      delete approved[change.reason];
      nextSnapshot.approvedFines = approved;
    }
    audit = `Fine ${change.fine ? "proposed" : "removed"}: ${change.reason} · ${JSON.stringify({ previous: prior[change.reason], current: change.fine })}`;
  } else if (change.kind === "punches") {
    if (!automated && (change.checkIn === undefined || change.checkOut === undefined)) {
      throw new ApiError(422, "PUNCH_REQUIRED", "Provide both punch fields.");
    }
    const nextCheckIn = change.checkIn === undefined ? checkIn : change.checkIn;
    const nextCheckOut = change.checkOut === undefined ? checkOut : change.checkOut;
    const inTime = nextCheckIn ? Date.parse(nextCheckIn) : null;
    const outTime = nextCheckOut ? Date.parse(nextCheckOut) : null;
    const shiftWindow = getEmployeeShiftWindow(date, shift);
    const nextDate = getKolkataTodayIso(new Date(shiftWindow.startsAt + 86_400_000));
    const isOnShiftDate = (value: number) => {
      const day = getKolkataTodayIso(new Date(value));
      return day === date || ((shift.isOvernight || shift.endTime < shift.startTime) && day === nextDate);
    };
    if ((inTime !== null && (!Number.isFinite(inTime) || !isOnShiftDate(inTime) || inTime > Date.now())) ||
        (outTime !== null && (inTime === null || !Number.isFinite(outTime) || !isOnShiftDate(outTime) || outTime > Date.now() ||
          outTime <= inTime || outTime - inTime > 86_400_000))) {
      throw new ApiError(422, "INVALID_PUNCH_TIMES", "Enter valid punch times for this shift, with check-out after check-in.");
    }
    if (automated && record?.check_in_time && !record.check_out_time && !record.checkout_expired_at &&
        record.status !== "MISSING_CHECKOUT" && (record.checkout_deadline === null || Date.now() < record.checkout_deadline * 1000)) {
      throw new ApiError(409, "ATTENDANCE_SESSION_ACTIVE", "Close or resolve the employee’s active attendance session before correcting its punches.");
    }
    if (automated && (!nextCheckIn || !nextCheckOut)) {
      throw new ApiError(422, "PUNCH_REQUIRED", "Provide both punch times. Captured punches cannot be removed.");
    }
    if (automated && checkIn === nextCheckIn && checkOut === nextCheckOut) {
      throw new ApiError(422, "PUNCH_UNCHANGED", "Change at least one punch time.");
    }
    nextSnapshot.originalPunches ??= { checkIn, checkOut };
    if (automated) {
      if (!checkIn && !checkOut && date >= getKolkataTodayIso() && Date.now() < shiftWindow.endsAt) {
        throw new ApiError(409, "ATTENDANCE_SESSION_ACTIVE", "Correct missing punches after the scheduled shift or when the session has expired.");
      }
      delete nextSnapshot.dailyStatusOverride;
      const previous = { checkIn, checkOut };
      const current = { checkIn: nextCheckIn, checkOut: nextCheckOut };
      nextSnapshot.punchCorrectionRevision = crypto.randomUUID();
      punchCorrection = JSON.stringify({ previous, current, entered: { checkIn: !checkIn, checkOut: !checkOut } });
    }
    audit = automated ? change.note
      : `Punch correction (${checkIn ?? "—"} / ${checkOut ?? "—"} → ${nextCheckIn ?? "—"} / ${nextCheckOut ?? "—"}): ${change.note}`;
    checkIn = nextCheckIn;
    checkOut = nextCheckOut;
    const workedExcluded = schedule.workedExcluded?.filter((range) => inTime !== null && outTime !== null &&
      range.start >= inTime && range.end <= outTime);
    nextSnapshot.workedExcluded = workedExcluded;
    if (automated && inTime !== null && existing?.latePolicy) {
      const policy = readEmployeeLatePolicy(existing.latePolicy);
      if (policy) {
        const elapsed = workingHours ? effectiveWorkingMilliseconds(shiftWindow.startsAt, Math.min(inTime, shiftWindow.endsAt),
          workingHoursExclusions(workingHours.intervals, shiftWindow.startsAt, shiftWindow.endsAt)) : inTime - shiftWindow.startsAt;
        nextSnapshot.latePolicy = { ...policy, minutesLate: Math.max(0, Math.min(1440, Math.floor(elapsed / 60_000))) };
      }
    }
    calculation = checkIn ? calculateShiftAttendance({
      checkInTime: checkIn, checkOutTime: checkOut, attendanceDateIso: date, shift, workingHours, workedExcluded,
      punctualityRules: automated && dayType === "WORKDAY" && !leave
        ? resolvePunchPunctualityRules(schedule.punctualityRules, shift, nextSnapshot) : DEFAULT_EMPLOYEE_PUNCTUALITY_RULES,
    }) : undefined;
    const scheduled = scheduledMinutesForShift(shift, date, workingHours);
    workingMinutes = calculation?.totalWorkingMinutes ?? (!automated && !checkIn
      ? status === "FULL_DAY" ? scheduled : status.startsWith("HALF_DAY") ? Math.floor(scheduled / 2) : 0 : 0);
    if (leave) status = approvedLeaveStatus(leave, date, shift, checkIn ?? undefined, checkOut ?? undefined, workingMinutes, workingHours, workedExcluded);
    else if (dayType !== "WORKDAY") status = dayType;
    else if (automated) {
      status = checkIn && checkOut ? (calculation?.status === "INSUFFICIENT_HOURS" ? "ABSENT" : calculation?.status ?? "UNMARKED")
        : checkIn ? "MISSING_CHECKOUT" : "UNMARKED";
    }
    if (automated) {
      const fines = readDailyFines(record?.shift_snapshot);
      const approved = readApprovedAttendanceFines(record?.shift_snapshot);
      if (status !== record?.status || calculation?.lateMinutes !== record?.late_minutes) {
        delete fines.LATE_ARRIVAL;
        delete approved.LATE_ARRIVAL;
      }
      if (status !== record?.status || calculation?.earlyMinutes !== record?.early_minutes) {
        delete fines.EARLY_DEPARTURE;
        delete approved.EARLY_DEPARTURE;
      }
      if (status !== record?.status) delete approved.OTHER;
      nextSnapshot.approvedFines = approved;
      nextSnapshot.dailyFines = fines;
      overtime = await calculateAutomaticOvertime(checkIn, checkOut, workedExcluded, calculation?.overtimeMinutes ?? 0);
      overtimeChanged = true;
      if (record?.overtime_actual_minutes === (overtime?.actualMinutes ?? null) &&
          record?.overtime_eligible_minutes === (overtime?.eligibleMinutes ?? null) &&
          JSON.stringify(snapshot.overtimePolicyResult) === JSON.stringify(nextSnapshot.overtimePolicyResult) &&
          snapshot.dailyOvertime === undefined) {
        overtimeChanged = false;
        if (overtime) overtime = { ...overtime, approvedMinutes: record.overtime_approved_minutes ?? 0,
          status: record.overtime_review_status as EmployeeOvertimeStatus };
      }
      legacyMinutes = 0;
      legacyMultiplier = "NONE";
    } else if (existing?.manualOvertime !== undefined) {
      const minutes = checkIn ? (checkOut ? Math.min(existing.manualOvertime, workingMinutes) : 0) : existing.manualOvertime;
      if (!checkIn) workingMinutes += minutes;
      const policy = schedule.overtimePolicy ?? manualStatutoryOvertime;
      const statutory = Math.min(workingMinutes, dayType === "WORKDAY"
        ? Math.max(0, workingMinutes - 480, await weeklyOvertimeReviewMinutes(db, employeeId, date, workingMinutes)) : workingMinutes);
      const result = evaluateOvertimeDuration(policy, dayType, minutes, Math.max(minutes, statutory), true);
      overtime = result;
      overtimeChanged = true;
      nextSnapshot.manualOvertime = minutes;
      nextSnapshot.dailyOvertime = minutes;
      nextSnapshot.overtimePolicy = policy;
      nextSnapshot.overtimePolicyResult = result.policyResult;
    }
  } else {
    if ((automated && !checkOut) || (checkOut && change.minutes > workingMinutes)) {
      throw new ApiError(422, "INVALID_OVERTIME_MINUTES", "Overtime must fit within a closed session’s working time.");
    }
    if (checkIn && !checkOut && change.minutes) {
      throw new ApiError(422, "INVALID_OVERTIME_MINUTES", "Close the attendance session before recording overtime.");
    }
    const policy = schedule.overtimePolicy ?? manualStatutoryOvertime;
    const priorMinutes = Number(nextSnapshot.dailyOvertime ?? existing?.manualOvertime ?? record?.overtime_actual_minutes ?? legacyMinutes);
    if (!automated && !checkIn) {
      const scheduled = scheduledMinutesForShift(shift, date, workingHours);
      workingMinutes = (status === "FULL_DAY" ? scheduled : status.startsWith("HALF_DAY") ? Math.floor(scheduled / 2) : 0) + change.minutes;
    }
    const extras = automated && record?.id ? await listOvertimeSessions(db, record.id) : [];
    const totalWork = workingMinutes + additionalOvertimeMinutes(extras, workingHours);
    const statutory = Math.min(totalWork, dayType === "WORKDAY"
      ? Math.max(0, totalWork - 480, await weeklyOvertimeReviewMinutes(db, employeeId, date, totalWork)) : totalWork);
    const result = evaluateOvertimeDuration(policy, dayType, change.minutes, Math.max(change.minutes, statutory), true);
    overtime = result;
    overtimeChanged = true;
    nextSnapshot.dailyOvertime = change.minutes;
    nextSnapshot.overtimePolicy = policy;
    nextSnapshot.overtimePolicyResult = result.policyResult;
    if (!automated) nextSnapshot.manualOvertime = change.minutes;
    legacyMinutes = 0;
    legacyMultiplier = "NONE";
    audit = `Overtime correction (${priorMinutes} → ${change.minutes} min): ${change.note}`;
  }

  if (preview && calculation) {
    const grossMinutes = checkIn && checkOut ? Math.floor((Date.parse(checkOut) - Date.parse(checkIn)) / 60_000) : 0;
    return context.json({ status, grossMinutes, netMinutes: workingMinutes, excludedMinutes: Math.max(0, grossMinutes - workingMinutes),
      lateMinutes: calculation.lateMinutes, earlyMinutes: calculation.earlyMinutes, overtime });
  }

  const id = record?.id ?? crypto.randomUUID();
  const values = [
    status, JSON.stringify(nextSnapshot), workingMinutes, checkIn, checkOut,
    legacyMinutes, legacyMultiplier,
    Number(overtimeChanged), overtime?.actualMinutes ?? null,
    Number(overtimeChanged), overtime?.eligibleMinutes ?? null,
    Number(overtimeChanged), overtime?.approvedMinutes ?? null,
    Number(overtimeChanged), overtime?.status ?? null,
    user.id,
    change.kind === "status" && !automated ? "ADMIN_OVERRIDE"
      : punchCorrection && record?.verification_status !== "VERIFIED" ? "ADMIN_PUNCH_CORRECTION" : null,
  ] as const;
  const write = record ? db.prepare(
    `UPDATE employee_attendance_records AS ear SET status = ?, shift_snapshot = ?, total_working_minutes = ?,
       check_in_time = ?, check_out_time = ?, overtime_minutes = ?, overtime_multiplier = ?,
       overtime_actual_minutes = CASE WHEN ? THEN ? ELSE overtime_actual_minutes END,
       overtime_eligible_minutes = CASE WHEN ? THEN ? ELSE overtime_eligible_minutes END,
       overtime_approved_minutes = CASE WHEN ? THEN ? ELSE overtime_approved_minutes END,
       overtime_review_status = CASE WHEN ? THEN ? ELSE overtime_review_status END,
       marked_by = ?, verification_status = COALESCE(?, verification_status), updated_at = CURRENT_TIMESTAMP,
       check_in_mode = CASE WHEN ? THEN 'AUTOMATED' ELSE check_in_mode END,
       is_late_check_in = COALESCE(?, is_late_check_in), late_minutes = COALESCE(?, late_minutes),
       is_early_checkout = COALESCE(?, is_early_checkout), early_minutes = COALESCE(?, early_minutes),
       holiday_work_minutes = CASE WHEN ? = 'HOLIDAY' THEN ? ELSE holiday_work_minutes END,
       weekly_off_work_minutes = CASE WHEN ? = 'WEEKLY_OFF' THEN ? ELSE weekly_off_work_minutes END
     WHERE ear.id = ? AND shift_snapshot IS ? AND status = ? AND approved_leave IS ?
       AND check_in_time IS ? AND check_out_time IS ? AND overtime_review_status IS ?
       AND (? = 0 OR (check_in_mode IS ? AND checkout_expired_at IS ? AND overtime_approved_minutes IS ? AND overtime_eligible_minutes IS ?
         AND overtime_actual_minutes IS ? AND verification_status IS ? AND total_working_minutes IS ?))
       AND ${dateProtection}`,
  ).bind(...values, Number(Boolean(punchCorrection)),
    change.kind === "punches" ? Number(Boolean(calculation?.isLate)) : null, change.kind === "punches" ? calculation?.lateMinutes ?? 0 : null,
    change.kind === "punches" ? Number(Boolean(calculation?.isEarly)) : null, change.kind === "punches" ? calculation?.earlyMinutes ?? 0 : null,
    dayType, workingMinutes, dayType, workingMinutes, id, record.shift_snapshot ?? null, record.status, record.approved_leave ?? null,
    record.check_in_time ?? null, record.check_out_time ?? null, record.overtime_review_status ?? null,
    Number(Boolean(punchCorrection) || restoringAutomatic), record.check_in_mode ?? null, record.checkout_expired_at ?? null, record.overtime_approved_minutes ?? null,
    record.overtime_eligible_minutes ?? null, record.overtime_actual_minutes ?? null, record.verification_status ?? null, record.total_working_minutes ?? null)
    : db.prepare(
      `INSERT INTO employee_attendance_records (id, employee_id, attendance_date, status, shift_id, shift_snapshot,
        check_in_mode, verification_status, attendance_source, marked_by, total_working_minutes, check_in_time, check_out_time,
        overtime_actual_minutes, overtime_eligible_minutes, overtime_approved_minutes, overtime_review_status)
       SELECT ?,?,?,?,?,?,?,?,'ADMIN',?,?,?,?,?,?,?,?
       WHERE NOT EXISTS (SELECT 1 FROM payroll_entries WHERE employee_id = ? AND year = ? AND month = ?
         AND status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID'))
         ${unified ? `AND ${businessSalaryDateProtection("?2","?3")}` : automated ? `AND NOT EXISTS (SELECT 1 FROM employee_salary_settlement_periods
           WHERE employee_id = ? AND salary_year = ? AND salary_month = ? AND owner <> 'BUSINESS')` : ""}
       ON CONFLICT(employee_id, attendance_date) DO NOTHING`,
    ).bind(id, employeeId, date, status, shift.id, JSON.stringify(nextSnapshot), mode,
      change.kind === "status" ? "ADMIN_OVERRIDE" : punchCorrection ? "ADMIN_PUNCH_CORRECTION" : null, user.id, workingMinutes, checkIn, checkOut,
      overtime?.actualMinutes ?? null, overtime?.eligibleMinutes ?? null, overtime?.approvedMinutes ?? null, overtime?.status ?? null,
      employeeId, year, month, ...(automated && !unified ? [employeeId, year, month] : []));
  const historyColumns = punchCorrection ? ", punch_correction, created_at" : "";
  const historyValues = punchCorrection ? [punchCorrection, new Date().toISOString()] : [];
  const [saved] = await db.batch([write, db.prepare(
    `INSERT INTO employee_attendance_history (id, attendance_id, employee_id, attendance_date, previous_status, new_status,
       previous_overtime_minutes, new_overtime_minutes, previous_remarks, new_remarks, change_reason, changed_by${historyColumns})
     SELECT ?,?,?,?,?,?,?,?,?,?,?,?${punchCorrection ? ",?,?" : ""} WHERE changes() > 0`,
  ).bind(crypto.randomUUID(), id, employeeId, date, record?.status ?? "UNMARKED", status,
    record?.overtime_actual_minutes ?? record?.overtime_minutes ?? 0,
    overtimeChanged ? overtime?.actualMinutes ?? legacyMinutes : record?.overtime_actual_minutes ?? legacyMinutes,
    record?.remarks ?? "", record?.remarks ?? "", audit, user.id, ...historyValues)]);
  if (!saved?.meta.changes) throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance or its payroll lock changed. Refresh and try again.");
  if (!automated) {
    await syncEmployeeMonthlyPayrollAttendance(db, employeeId, year, month, user.id, false, plan);
    return context.json({ success: true });
  }
  const payrollSync = await refreshAutomatedAttendancePayroll(db, employeeId, date, plan, user.id)
    .catch((error) => {
      console.error("Attendance corrected but payroll input refresh failed", error);
      return { synced: false, reason: "SYNC_FAILED" };
    });
  return context.json({ success: true, payrollSync });
}

const noManualOvertimeRate = [{ comparison: "GT", minutes: 0, payment: "NONE" }] as const;
const manualStatutoryOvertime = employeeOvertimeGroupSnapshotSchema.parse({
  id: "manual-statutory", name: "Manual overtime review", includeEarlyArrival: false, requiresApproval: true,
  conditions: { WORKDAY: noManualOvertimeRate, WEEKLY_OFF: noManualOvertimeRate, HOLIDAY: noManualOvertimeRate },
});

async function prepareManualAttendance(
  db: D1Database, allowNew: boolean, employeeId: string, date: string, id: string, entry: ManualAttendanceInput,
  existing: ManualAttendanceRecord | undefined, actor: string, reason: string,
): Promise<D1PreparedStatement[] | undefined> {
  const before = readShiftSnapshot(existing?.shift_snapshot);
  const leave = readAttendanceJson<EmployeeApprovedLeave>(existing?.approved_leave);
  const manual = Boolean(before?.manualSchedule) ||
    (allowNew && (!existing || Boolean(leave && !existing.check_in_time && !existing.shift_snapshot)));
  if (!manual) {
    if (entry.manualOvertimeMinutes !== undefined) {
      throw new ApiError(409, "MANUAL_OVERTIME_UNAVAILABLE", "Duration entry is available for policy-based manual attendance.");
    }
    return undefined;
  }

  const schedule = before?.manualSchedule
    ? JSON.parse(existing!.shift_snapshot!) as Awaited<ReturnType<typeof resolveManualSchedule>> & { manualOvertime?: number }
    : await resolveManualSchedule(db, employeeId, date);
  const dayType = schedule.calendarDay.kind;
  const leaveStatus = leave?.isPaid ? "PAID_LEAVE" : "UNPAID_LEAVE";
  let status = entry.status;
  if (status === "PAID_LEAVE" || status === "UNPAID_LEAVE" || status === "ON_LEAVE") {
    if (!leave || status !== leaveStatus) {
      throw new ApiError(422, "LEAVE_APPROVAL_REQUIRED", "Record a leave request using the employee’s eligible leave type.");
    }
  } else if (leave?.units === 0.5 && status.startsWith("HALF_DAY")) {
    const workedHalf = leave.session === "FIRST_HALF" ? "HALF_DAY_SECOND_HALF" : "HALF_DAY_FIRST_HALF";
    if (status !== "HALF_DAY" && status !== workedHalf) {
      throw new ApiError(422, "LEAVE_HALF_CONFLICT", "Mark the half of the shift outside the approved leave.");
    }
    status = workedHalf;
  } else if (leave) {
    throw new ApiError(422, "LEAVE_ATTENDANCE_CONFLICT", "Preserve the approved leave and mark only the remaining worked half.");
  }

  if (dayType !== "WORKDAY" && !leave) status = dayType;
  const scheduled = schedule.manualSchedule.scheduledMinutes;
  const workedMinutes = status === "FULL_DAY" ? scheduled : status.startsWith("HALF_DAY") ? Math.floor(scheduled / 2) : 0;
  const previousMinutes = before?.manualOvertime;
  const enteredMinutes = entry.manualOvertimeMinutes ??
    (previousMinutes === undefined
      ? (entry.overtimeMultiplier ? Math.round(overtimeMultiplierToHours(entry.overtimeMultiplier) * 60) : entry.overtimeMinutes)
      : previousMinutes);
  const minutes = status === "ABSENT" || status === "UNMARKED" || status === "PAID_LEAVE" || status === "UNPAID_LEAVE" ? 0 : enteredMinutes;
  if (entry.manualOvertimeMinutes && (!minutes || (existing?.check_in_time && !existing.check_out_time))) {
    throw new ApiError(422, "INVALID_MANUAL_OVERTIME", "Record overtime for worked time after any open punch is closed.");
  }
  const overtimeChanged = previousMinutes !== minutes || existing?.status !== status;
  const recordedWork = workedMinutes || minutes;
  const netWork = recordedWork ? existing?.check_out_time
    ? Math.max(Number(existing.total_working_minutes ?? 0), minutes) : workedMinutes + minutes : 0;
  const statutoryMinutes = overtimeChanged && dayType === "WORKDAY" && netWork > 0
    ? Math.max(netWork - 8 * 60, await weeklyOvertimeReviewMinutes(db, employeeId, date, netWork)) : 0;
  const policy = schedule.overtimePolicy ?? (Math.max(minutes, statutoryMinutes) > 0 ? manualStatutoryOvertime : undefined);
  const result = overtimeChanged && policy ? evaluateOvertimeDuration(policy, dayType, minutes, Math.max(minutes, statutoryMinutes),
    !scheduled || Boolean(leave) || (minutes > 0 && entry.manualOvertimeMinutes === undefined && previousMinutes === undefined) ||
    (dayType === "HOLIDAY" && classifyEmployeeDay(date, schedule).kind === "WEEKLY_OFF")) : undefined;
  const nextSnapshot = overtimeChanged ? JSON.stringify({
    ...schedule, overtimePolicy: policy, manualOvertime: minutes, overtimePolicyResult: result?.policyResult,
  }) : existing!.shift_snapshot!;
  const netMinutes = existing?.check_in_time ? null : workedMinutes + minutes;
  const remarks = entry.remarks ?? "";
  const statusOfReview = overtimeChanged ? result?.status ?? null : existing?.overtime_review_status ?? null;

  const write = existing ? db.prepare(
    `UPDATE employee_attendance_records AS ear SET status = ?, remarks = ?, marked_by = ?, verification_status = 'ADMIN_OVERRIDE',
      shift_id = ?, shift_snapshot = ?, total_working_minutes = COALESCE(?, total_working_minutes),
      holiday_work_minutes = CASE WHEN ? = 'HOLIDAY' THEN ? ELSE holiday_work_minutes END,
      weekly_off_work_minutes = CASE WHEN ? = 'WEEKLY_OFF' THEN ? ELSE weekly_off_work_minutes END,
      overtime_minutes = 0, overtime_multiplier = 'NONE',
      overtime_actual_minutes = CASE WHEN ? THEN ? ELSE overtime_actual_minutes END,
      overtime_eligible_minutes = CASE WHEN ? THEN ? ELSE overtime_eligible_minutes END,
      overtime_approved_minutes = CASE WHEN ? THEN ? ELSE overtime_approved_minutes END,
      overtime_review_status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND shift_snapshot IS ? AND approved_leave IS ? AND overtime_review_status IS ? AND status = ?
        AND check_in_time IS ? AND check_out_time IS ? AND ${attendancePayrollUnlocked}`,
  ).bind(status, remarks, actor, schedule.id, nextSnapshot, netMinutes,
    dayType, minutes, dayType, minutes, Number(overtimeChanged), result?.actualMinutes ?? null,
    Number(overtimeChanged), result?.eligibleMinutes ?? null, Number(overtimeChanged), result?.approvedMinutes ?? null,
    statusOfReview, id, existing.shift_snapshot ?? null, existing.approved_leave ?? null, existing.overtime_review_status ?? null,
    existing.status, existing.check_in_time ?? null, existing.check_out_time ?? null)
    : db.prepare(
      `INSERT INTO employee_attendance_records (
        id, employee_id, attendance_date, status, remarks, marked_by, verification_status, check_in_mode, shift_id, shift_snapshot,
        total_working_minutes, holiday_work_minutes, weekly_off_work_minutes,
        overtime_actual_minutes, overtime_eligible_minutes, overtime_approved_minutes, overtime_review_status
      ) SELECT ?,?,?,?,?,?,'ADMIN_OVERRIDE','MANUAL',?,?,?,?,?,?,?,?,?
      WHERE NOT EXISTS (SELECT 1 FROM payroll_entries WHERE employee_id = ? AND year = ? AND month = ?
        AND status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID'))
      ON CONFLICT(employee_id, attendance_date) DO NOTHING`,
    ).bind(id, employeeId, date, status, remarks, actor, schedule.id, nextSnapshot, netMinutes,
      dayType === "HOLIDAY" ? minutes : null, dayType === "WEEKLY_OFF" ? minutes : null,
      result?.actualMinutes ?? null, result?.eligibleMinutes ?? null, result?.approvedMinutes ?? null, statusOfReview,
      employeeId, Number(date.slice(0, 4)), Number(date.slice(5, 7)));

  return [write, db.prepare(
    `INSERT INTO employee_attendance_history (
      id, attendance_id, employee_id, attendance_date, previous_status, new_status,
      previous_overtime_minutes, new_overtime_minutes, previous_overtime_multiplier, new_overtime_multiplier,
      previous_remarks, new_remarks, change_reason, changed_by
    ) SELECT ?,?,?,?,?,?,?,?,?,'NONE',?,?,?,? WHERE changes() > 0`,
  ).bind(crypto.randomUUID(), id, employeeId, date, existing?.status ?? "NOT_CHECKED_IN", status,
    previousMinutes ?? existing?.overtime_minutes ?? 0, minutes, existing?.overtime_multiplier ?? "NONE",
    existing?.remarks ?? "", remarks, reason, actor)];
}

employeeAttendanceRoutes.post("/", async (context) => {
  const user = context.get("user");
  const allowedEmployeeIds = await resolveAuthorizedEmployeeScope(context, true);
  const input = await parseJson(context, recordEmployeeAttendanceSchema);

  const { year, month } = parseAndValidateDate(input.date);

  // Reject duplicate employee entries within the same request payload
  const payloadIds = new Set<string>();
  for (const entry of input.entries) {
    if (payloadIds.has(entry.employeeId)) {
      throw new ApiError(
        400,
        "DUPLICATE_ATTENDANCE",
        `Duplicate attendance entry for employee "${entry.employeeId}" on date ${input.date}`,
      );
    }
    payloadIds.add(entry.employeeId);
  }

  // Validate all target employees exist and are active regular employees (not labours)
  const employeeIds = Array.from(payloadIds);
  assertIndependentEmploymentAction(user, ...employeeIds);
  const placeholders = employeeIds.map(() => "?").join(", ");
  const validEmployeesRes = await context.env.DB.prepare(
    `SELECT e.id, e.user_id, COALESCE(e.full_name, u.display_name) as full_name, e.employee_code
     FROM employees e
     INNER JOIN users u ON u.id = e.user_id
     WHERE e.id IN(${ placeholders })
       AND u.is_active = 1
       AND COALESCE(e.employment_status, 'ACTIVE') = 'ACTIVE'
       AND u.role NOT IN ('CLIENT','SUPER_ADMIN','OWNER')`,
  )
    .bind(...employeeIds)
    .all<{ id: string; user_id: string; full_name: string; employee_code: string }>();

  const validEmpMap = new Map<string, { id: string; user_id: string; full_name: string; employee_code: string }>();
  for (const emp of validEmployeesRes.results ?? []) {
    validEmpMap.set(emp.id, emp);
  }

  for (const entry of input.entries) {
    if (!validEmpMap.has(entry.employeeId)) {
      throw new ApiError(
        400,
        "INVALID_EMPLOYEE",
        `Employee "${entry.employeeId}" is not an active regular employee`,
      );
    }
    if (allowedEmployeeIds !== null && !allowedEmployeeIds.has(entry.employeeId)) {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "You are not authorized to record attendance for employees outside your assigned scope",
      );
    }
  }

  // Check if any target employee has finalized/locked payroll for this month
  for (const entry of input.entries) {
    const lock = await isEmployeePayrollLocked(
      context.env.DB,
      entry.employeeId,
      year,
      month,
    );
    if (lock.locked) {
      const emp = validEmpMap.get(entry.employeeId)!;
      throw new ApiError(
        400,
        "ATTENDANCE_LOCKED",
        `Cannot modify attendance for ${ emp.full_name }(${ emp.employee_code }): Payroll for ${ year } - ${ String(month).padStart(2, "0") } is already ${ lock.status }.`,
      );
    }
  }

  // Fetch existing attendance records for this date to track edits in audit history
  const existingRowsRes = await context.env.DB.prepare(
    `SELECT * FROM employee_attendance_records WHERE attendance_date = ? AND employee_id IN (${placeholders})`,
  ).bind(input.date, ...employeeIds).all<ManualAttendanceRecord & { employee_id: string }>();
  const existingByEmp = new Map(existingRowsRes.results?.map((row) => [row.employee_id, row]));
  const plan = await getActivePlan(context);
  const manualEntitled = plan.features.includes("employee_attendance_automation");
  const currentMode = await getEmployeeAttendanceMode(context.env.DB, plan);
  const allowNewManual = manualEntitled && currentMode === "MANUAL";
  const manualWrites: number[] = [];

  const batchStmts: D1PreparedStatement[] = [];
  const affectedEmployeeIds = new Set<string>();

  for (const entry of input.entries) {
    const existing = existingByEmp.get(entry.employeeId);
    if (entry.manualOvertimeMinutes !== undefined && validEmpMap.get(entry.employeeId)?.user_id === user.id) {
      throw new ApiError(403, "FORBIDDEN", "You cannot enter your own policy-based overtime.");
    }
    const manual = manualEntitled ? await prepareManualAttendance(context.env.DB, allowNewManual, entry.employeeId, input.date,
      existing?.id ?? crypto.randomUUID(), entry, existing, user.id, input.changeReason || "Updated via Employee Attendance") : undefined;
    if (!manualEntitled && entry.manualOvertimeMinutes !== undefined) {
      throw new ApiError(403, "FORBIDDEN", "The active plan does not include overtime policies.");
    }
    if (manual) {
      manualWrites.push(batchStmts.length);
      batchStmts.push(...manual);
      affectedEmployeeIds.add(entry.employeeId);
      continue;
    }
    if (automatedModeForRecord(existing, currentMode) === "AUTOMATED") {
      throw new ApiError(422, "AUTOMATED_STATUS_CALCULATED", "Correct the punch times to recalculate automated attendance.");
    }
    let overtimeMultiplier: OvertimeMultiplier = "NONE";
    let overtimeMinutes = 0;
    if (entry.overtimeMultiplier !== undefined) {
      overtimeMultiplier = entry.overtimeMultiplier;
      overtimeMinutes = Math.round(overtimeMultiplierToHours(entry.overtimeMultiplier) * 60);
    } else {
      overtimeMinutes = Math.max(0, Math.round(entry.overtimeMinutes ?? 0));
      overtimeMultiplier = overtimeMinutesToMultiplier(overtimeMinutes);
    }
    const remarks = (entry.remarks ?? "").trim();
    if (existing && existing.overtime_actual_minutes != null) {
      overtimeMinutes = existing.overtime_minutes;
      overtimeMultiplier = existing.overtime_multiplier ?? "NONE";
    }

    if (existing) {
      const hasChanged =
        existing.status !== entry.status ||
        Number(existing.overtime_minutes ?? 0) !== overtimeMinutes ||
        (existing.overtime_multiplier ?? "NONE") !== overtimeMultiplier ||
        (existing.remarks ?? "") !== remarks;

      if (hasChanged) {
        batchStmts.push(
          context.env.DB.prepare(
            `UPDATE employee_attendance_records
             SET status = ?,
                 overtime_minutes = ?,
                 overtime_multiplier = ?,
                 remarks = ?,
                 marked_by = ?,
                 verification_status = 'ADMIN_OVERRIDE',
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
          ).bind(entry.status, overtimeMinutes, overtimeMultiplier, remarks, user.id, existing.id),
        );

        batchStmts.push(
          context.env.DB.prepare(
            `INSERT INTO employee_attendance_history (
              id, attendance_id, employee_id, attendance_date,
              previous_status, new_status,
              previous_overtime_minutes, new_overtime_minutes,
              previous_overtime_multiplier, new_overtime_multiplier,
              previous_remarks, new_remarks,
              change_reason, changed_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
            `eah_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
            existing.id,
            entry.employeeId,
            input.date,
            existing.status,
            entry.status,
            existing.overtime_minutes ?? 0,
            overtimeMinutes,
            existing.overtime_multiplier ?? "NONE",
            overtimeMultiplier,
            existing.remarks ?? "",
            remarks,
            input.changeReason || remarks || "Updated via Employee Attendance",
            user.id,
          ),
        );
      }
      affectedEmployeeIds.add(entry.employeeId);
    } else {
      const newId = `ear_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      batchStmts.push(
        context.env.DB.prepare(
          `INSERT INTO employee_attendance_records (
            id, employee_id, attendance_date, status, overtime_minutes, overtime_multiplier, remarks, marked_by, verification_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ADMIN_OVERRIDE')
          ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
            status = excluded.status,
            overtime_minutes = excluded.overtime_minutes,
            overtime_multiplier = excluded.overtime_multiplier,
            remarks = excluded.remarks,
            marked_by = excluded.marked_by,
            verification_status = 'ADMIN_OVERRIDE',
            updated_at = CURRENT_TIMESTAMP`,
        ).bind(
          newId,
          entry.employeeId,
          input.date,
          entry.status,
          overtimeMinutes,
          overtimeMultiplier,
          remarks,
          user.id,
        ),
      );
      if (input.changeReason) {
        batchStmts.push(
          context.env.DB.prepare(
            `INSERT INTO employee_attendance_history (
              id, attendance_id, employee_id, attendance_date,
              previous_status, new_status,
              previous_overtime_minutes, new_overtime_minutes,
              previous_overtime_multiplier, new_overtime_multiplier,
              previous_remarks, new_remarks,
              change_reason, changed_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
            `eah_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
            newId,
            entry.employeeId,
            input.date,
            "NOT_CHECKED_IN",
            entry.status,
            0,
            overtimeMinutes,
            "NONE",
            overtimeMultiplier,
            "",
            remarks,
            input.changeReason,
            user.id,
          ),
        );
      }
      affectedEmployeeIds.add(entry.employeeId);
    }
  }

  if (batchStmts.length > 0) {
    const results = await context.env.DB.batch(batchStmts);
    if (manualWrites.some((index) => !results[index]?.meta.changes)) {
      throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance or the payroll lock changed. Refresh and try again.");
    }
  }

  // Synchronize monthly payroll attendance and draft/calculated payroll entries
  const syncedSummaries = [];
  for (const empId of affectedEmployeeIds) {
    const syncResult = await syncEmployeeMonthlyPayrollAttendance(
      context.env.DB,
      empId,
      year,
      month,
      user.id,
      false,
      plan,
    );
    syncedSummaries.push({ employeeId: empId, ...syncResult });
  }

  await writeActivityLog(context.env.DB, {
    actorId: user.id,
    action: "EMPLOYEE_ATTENDANCE_RECORDED",
    entityType: "employee_attendance",
    entityId: input.date,
    summary: `Recorded employee attendance for ${ input.entries.length } employee(s) on ${ input.date } `,
    metadata: {
      date: input.date,
      count: input.entries.length,
    },
  });

  return context.json({
    success: true,
    date: input.date,
    recordedCount: input.entries.length,
    payrollSync: syncedSummaries,
  });
});

// Recalculate a closed punch using its saved schedule. Corrections are manager-entered work,
// never a live break event or a change to the employee's scheduled wage basis.
employeeAttendanceRoutes.patch("/:id/worked-excluded-time", requirePlanFeature("employee_attendance_automation"), async (context) => {
  const user = context.get("user");
  if (!user || !canReviewEmployeeAttendance(user)) {
    throw new ApiError(403, "FORBIDDEN", "Attendance management permission is required to correct worked time.");
  }
  const allowed = await resolveAuthorizedEmployeeScope(context, true);
  const id = context.req.param("id");
  const db = context.env.DB;
  const input = await parseJson(context, z.object({
    worked: workingTimeRangeSchema.array().max(40),
    reason: z.string().trim().min(3).max(500),
  }));
  const record = await db.prepare(
    `SELECT ear.*, e.user_id AS employee_user_id FROM employee_attendance_records ear
     JOIN employees e ON e.id = ear.employee_id WHERE ear.id = ?`,
  ).bind(id).first<{
    employee_id: string; employee_user_id: string; attendance_date: string;
    check_in_mode: string; check_in_time: string | null; check_out_time: string | null;
    status: string; verification_status: string | null; attendance_source: string | null;
    shift_snapshot: string | null; approved_leave: string | null;
    total_working_minutes: number; overtime_minutes: number; overtime_multiplier: string;
    overtime_review_status: string | null; overtime_approved_minutes: number | null; remarks: string;
  }>();
  if (!record) throw new ApiError(404, "NOT_FOUND", "Attendance record not found.");
  if (user.id === record.employee_user_id || (allowed && !allowed.has(record.employee_id))) {
    throw new ApiError(403, "FORBIDDEN", "You are not authorized to correct worked time for this employee.");
  }
  const { year, month } = parseAndValidateDate(record.attendance_date);
  const lock = await isEmployeePayrollLocked(db, record.employee_id, year, month);
  if (lock.locked) throw new ApiError(409, "ATTENDANCE_LOCKED", "Payroll has already been finalized for this attendance.");
  const snapshot = readShiftSnapshot(record.shift_snapshot);
  if (!snapshot?.workingHours || record.check_in_mode !== "AUTOMATED" || !record.check_in_time || !record.check_out_time) {
    throw new ApiError(409, "WORKED_TIME_UNAVAILABLE", "Only closed attendance with a break policy can be corrected.");
  }
  const { shift, workingHours, overtimePolicy, overtimeRules, calendarDay } = snapshot;
  const date = record.attendance_date;
  const exclusions = workingHoursExclusions(workingHours.intervals, Date.parse(record.check_in_time), Date.parse(record.check_out_time));
  const worked = [...input.worked].sort((a, b) => a.start - b.start);
  if (worked.some((range, index) => !exclusions.some((exclusion) => range.start >= exclusion.start && range.end <= exclusion.end) ||
      (index > 0 && range.start < worked[index - 1]!.end))) {
    throw new ApiError(422, "INVALID_WORKED_TIME", "Each worked interval must be within an excluded period of this attendance, without overlap.");
  }
  if (JSON.stringify(worked) === JSON.stringify(snapshot.workedExcluded ?? [])) return context.json({ success: true });
  const leave = readAttendanceJson<EmployeeApprovedLeave>(record.approved_leave);
  const offDay = calendarDay?.kind === "HOLIDAY" || calendarDay?.kind === "WEEKLY_OFF";
  const calc = calculateShiftAttendance({
    checkInTime: record.check_in_time, checkOutTime: record.check_out_time, attendanceDateIso: date,
    shift, workingHours, workedExcluded: worked,
  });
  const extraOvertime = await listOvertimeSessions(db, id);
  const policyOvertime = overtimePolicy ? await calculateAssignedOvertime(db, {
    employeeId: record.employee_id, date, checkIn: record.check_in_time, checkOut: record.check_out_time,
    shift, workingHours, workedExcluded: worked, netMinutes: calc.totalWorkingMinutes,
    dayType: calendarDay?.kind ?? "WORKDAY", policy: overtimePolicy,
    sessionWorkflow: snapshot.overtimeSessionWorkflow, additionalMinutes: additionalOvertimeMinutes(extraOvertime, workingHours),
    requiresEntitlementReview: !snapshot.overtimeSessionWorkflow,
  }) : undefined;
  const overtime = policyOvertime ?? (overtimeRules ? calculateEmployeeOvertime({
    attendanceDate: date, checkInTime: record.check_in_time, checkOutTime: record.check_out_time,
    shift, workingHours, workedExcluded: worked, totalWorkingMinutes: calc.totalWorkingMinutes,
    rules: { ...overtimeRules, requiresApproval: true }, isNonWorkingDay: offDay,
  }) : undefined);
  const stored = readAttendanceJson<{ dailyStatusOverride?: boolean }>(record.shift_snapshot);
  const status = stored?.dailyStatusOverride || ["ADMIN_OVERRIDE", "ADMIN_MANUAL", "ADMIN_RECORDED"].includes(record.verification_status ?? "") ? record.status
    : leave ? approvedLeaveStatus(leave, date, shift, record.check_in_time, record.check_out_time, calc.totalWorkingMinutes, workingHours, worked)
      : offDay ? calendarDay.kind : calc.status === "INSUFFICIENT_HOURS" ? "ABSENT" : calc.status;
  const legacyMinutes = overtime || offDay || leave ? 0 : calc.overtimeMinutes;
  const legacyMultiplier = legacyMinutes >= 240 ? "FULL_DAY" : legacyMinutes >= 120 ? "HALF_DAY" : "NONE";
  const correctedSnapshot = JSON.stringify({
    ...JSON.parse(record.shift_snapshot!), workedExcluded: worked, dailyOvertime: undefined, overtimePolicyResult: policyOvertime?.policyResult,
  });
  const guard = `ear.id = ? AND ear.shift_snapshot = ? AND ear.status = ? AND ear.verification_status IS ?
    AND ear.approved_leave IS ? AND ear.overtime_review_status IS ? AND ear.overtime_approved_minutes IS ?
    AND ${attendancePayrollUnlocked}`;
  const key = [id, record.shift_snapshot, record.status, record.verification_status,
    record.approved_leave, record.overtime_review_status, record.overtime_approved_minutes];
  const [, saved] = await db.batch([
    db.prepare(
      `INSERT INTO employee_attendance_history (
        id, attendance_id, employee_id, attendance_date, previous_status, new_status,
        previous_overtime_minutes, new_overtime_minutes, previous_remarks, new_remarks, change_reason, changed_by
       )
       SELECT ?, ear.id, ear.employee_id, ear.attendance_date, ear.status, ?,
        COALESCE(ear.overtime_approved_minutes, ear.overtime_minutes), ?, ear.remarks, ear.remarks, ?, ?
       FROM employee_attendance_records ear WHERE ${guard}`,
    ).bind(crypto.randomUUID(), status, legacyMinutes,
      `Excluded time correction (${record.total_working_minutes} → ${calc.totalWorkingMinutes} working min): ${input.reason}`, user.id, ...key),
    db.prepare(
      `UPDATE employee_attendance_records AS ear SET shift_snapshot = ?, status = ?, total_working_minutes = ?,
        holiday_work_minutes = ?, weekly_off_work_minutes = ?, overtime_minutes = ?, overtime_multiplier = ?,
        overtime_actual_minutes = ?, overtime_eligible_minutes = ?, overtime_approved_minutes = ?,
        overtime_review_status = ?, updated_at = CURRENT_TIMESTAMP WHERE ${guard}`,
    ).bind(correctedSnapshot, status, calc.totalWorkingMinutes,
      calendarDay?.kind === "HOLIDAY" ? calc.totalWorkingMinutes : null,
      calendarDay?.kind === "WEEKLY_OFF" ? calc.totalWorkingMinutes : null,
      legacyMinutes, legacyMultiplier, overtime?.actualMinutes ?? null, overtime?.eligibleMinutes ?? null,
      overtime?.approvedMinutes ?? null, overtime?.status ?? null, ...key),
  ]);
  if (!saved?.meta.changes) throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance changed. Refresh it before correcting worked time.");
  await refreshAutomatedAttendancePayroll(db, record.employee_id, date, await getActivePlan(context), user.id);
  await writeActivityLog(db, {
    actorId: user.id, action: "EMPLOYEE_ATTENDANCE_CORRECTED", entityType: "employee_attendance", entityId: id,
    summary: "Corrected work during excluded time", metadata: { previous: snapshot.workedExcluded ?? [], worked, reason: input.reason },
  });
  return context.json({ success: true, totalWorkingMinutes: calc.totalWorkingMinutes, status });
});

// ==========================================
// 3. PATCH /api/employee-attendance/:id
// Authorized correction of historical attendance with mandatory audit reason
// ==========================================
employeeAttendanceRoutes.patch("/:id", async (context) => {
  const user = context.get("user");
  const allowedEmployeeIds = await resolveAuthorizedEmployeeScope(context, true);
  const attendanceId = context.req.param("id");
  const input = await parseJson(context, correctEmployeeAttendanceSchema);

  const existing = await context.env.DB.prepare(
    `SELECT ear.*, e.full_name, e.employee_code, e.user_id AS employee_user_id
     FROM employee_attendance_records ear
     INNER JOIN employees e ON e.id = ear.employee_id
     WHERE ear.id = ? `,
  )
    .bind(attendanceId)
    .first<any>();

  if (!existing) {
    throw new ApiError(404, "NOT_FOUND", "Employee attendance record not found");
  }

  assertIndependentEmploymentAction(user, existing.employee_id);
  if (allowedEmployeeIds !== null && !allowedEmployeeIds.has(existing.employee_id)) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "You are not authorized to correct attendance for this employee",
    );
  }

  const { year, month } = parseAndValidateDate(existing.attendance_date);
  const lock = await isEmployeePayrollLocked(
    context.env.DB,
    existing.employee_id,
    year,
    month,
  );
  if (lock.locked) {
    throw new ApiError(
      400,
      "ATTENDANCE_LOCKED",
      `Cannot correct attendance for ${ existing.full_name }: Payroll for ${ year } - ${ String(month).padStart(2, "0") } is already ${ lock.status }.`,
    );
  }

  if (input.manualOvertimeMinutes !== undefined && existing.employee_user_id === user.id) {
    throw new ApiError(403, "FORBIDDEN", "You cannot enter your own policy-based overtime.");
  }
  const plan = await getActivePlan(context);
  const manualEntitled = plan.features.includes("employee_attendance_automation");
  const currentMode = await getEmployeeAttendanceMode(context.env.DB, plan);
  const allowNewManual = manualEntitled && currentMode === "MANUAL";
  const manual = manualEntitled ? await prepareManualAttendance(context.env.DB, allowNewManual, existing.employee_id, existing.attendance_date,
    attendanceId, input, existing, user.id, input.changeReason) : undefined;
  if (!manualEntitled && input.manualOvertimeMinutes !== undefined) {
    throw new ApiError(403, "FORBIDDEN", "The active plan does not include overtime policies.");
  }
  if (manual) {
    const [write] = await context.env.DB.batch(manual);
    if (!write?.meta.changes) throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance or the payroll lock changed. Refresh and try again.");
    const payrollSync = await syncEmployeeMonthlyPayrollAttendance(context.env.DB, existing.employee_id, year, month, user.id, false, plan);
    return context.json({ success: true, payrollSync });
  }

  if (automatedModeForRecord(existing, currentMode) === "AUTOMATED") {
    throw new ApiError(422, "AUTOMATED_STATUS_CALCULATED", "Correct the punch times to recalculate automated attendance.");
  }

  let overtimeMultiplier: OvertimeMultiplier = "NONE";
  let overtimeMinutes = 0;
  if (input.overtimeMultiplier !== undefined) {
    overtimeMultiplier = input.overtimeMultiplier;
    overtimeMinutes = Math.round(overtimeMultiplierToHours(input.overtimeMultiplier) * 60);
  } else {
    overtimeMinutes = Math.max(0, Math.round(input.overtimeMinutes ?? 0));
    overtimeMultiplier = overtimeMinutesToMultiplier(overtimeMinutes);
  }
  if (existing.overtime_actual_minutes != null) {
    overtimeMinutes = existing.overtime_minutes;
    overtimeMultiplier = existing.overtime_multiplier ?? "NONE";
  }
  const remarks = (input.remarks ?? "").trim();

  await context.env.DB.batch([
    context.env.DB.prepare(
      `UPDATE employee_attendance_records
       SET status = ?,
           overtime_minutes = ?,
           overtime_multiplier = ?,
           remarks = ?,
           marked_by = ?,
           verification_status = 'ADMIN_OVERRIDE',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
    ).bind(input.status, overtimeMinutes, overtimeMultiplier, remarks, user.id, attendanceId),
    context.env.DB.prepare(
      `INSERT INTO employee_attendance_history (
        id, attendance_id, employee_id, attendance_date,
        previous_status, new_status,
        previous_overtime_minutes, new_overtime_minutes,
        previous_overtime_multiplier, new_overtime_multiplier,
        previous_remarks, new_remarks,
        change_reason, changed_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      `eah_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
      attendanceId,
      existing.employee_id,
      existing.attendance_date,
      existing.status,
      input.status,
      existing.overtime_minutes ?? 0,
      overtimeMinutes,
      existing.overtime_multiplier ?? "NONE",
      overtimeMultiplier,
      existing.remarks ?? "",
      remarks,
      input.changeReason.trim(),
      user.id,
    ),
  ]);

  const syncResult = await syncEmployeeMonthlyPayrollAttendance(
    context.env.DB,
    existing.employee_id,
    year,
    month,
    user.id,
    false,
    plan,
  );

  await writeActivityLog(context.env.DB, {
    actorId: user.id,
    action: "EMPLOYEE_ATTENDANCE_CORRECTED",
    entityType: "employee_attendance",
    entityId: attendanceId,
    summary: `Corrected attendance for ${ existing.full_name } on ${ existing.attendance_date }: ${ existing.status } -> ${ input.status } `,
    metadata: {
      attendanceId,
      employeeId: existing.employee_id,
      date: existing.attendance_date,
      previousStatus: existing.status,
      newStatus: input.status,
      changeReason: input.changeReason,
    },
  });

  return context.json({
    success: true,
    payrollSync: syncResult,
  });
});

// ==========================================
// 4. GET /api/employee-attendance/history
// Fetch audit history for employee attendance corrections
// ==========================================
employeeAttendanceRoutes.get("/history", async (context) => {
  const allowedEmployeeIds = await resolveAuthorizedEmployeeScope(context, false);
  const dateParam = context.req.query("date")?.trim();
  const employeeIdParam = context.req.query("employeeId")?.trim();
  const yearParam = context.req.query("year");
  const monthParam = context.req.query("month");

  let query = `
  SELECT
  h.id,
    h.attendance_id as attendanceId,
    h.employee_id as employeeId,
    e.full_name as employeeName,
    e.employee_code as employeeCode,
    h.attendance_date as attendanceDate,
    h.previous_status as previousStatus,
    h.new_status as newStatus,
    h.previous_overtime_minutes as previousOvertimeMinutes,
    h.new_overtime_minutes as newOvertimeMinutes,
    h.previous_remarks as previousRemarks,
    h.new_remarks as newRemarks,
    h.change_reason as changeReason,
    h.changed_by as changedBy,
    u.display_name as changedByName,
    h.created_at as createdAt
    FROM employee_attendance_history h
    INNER JOIN employees e ON e.id = h.employee_id
    LEFT JOIN users u ON u.id = h.changed_by
    WHERE 1 = 1
    `;
  const params: unknown[] = [];

  if (dateParam) {
    query += " AND h.attendance_date = ?";
    params.push(dateParam);
  }
  if (employeeIdParam) {
    query += " AND h.employee_id = ?";
    params.push(employeeIdParam);
  }
  if (yearParam && monthParam) {
    const prefix = `${yearParam}-${String(monthParam).padStart(2, "0")}`;
    query += " AND h.attendance_date LIKE ?";
    params.push(`${prefix}%`);
  }

  query += " ORDER BY h.created_at DESC, h.id DESC LIMIT 200";

  const rows = await context.env.DB.prepare(query).bind(...params).all<any>();
  const filtered = (rows.results ?? []).filter(
    (r) => allowedEmployeeIds === null || allowedEmployeeIds.has(r.employeeId),
  );

  return context.json({ items: filtered });
});

// ==========================================
// 5. GET /api/employee-attendance/summary
// Monthly attendance summary with completion status & payroll readiness
// ==========================================
employeeAttendanceRoutes.get("/summary", async (context) => {
  const allowedEmployeeIds = await resolveAuthorizedEmployeeScope(context, false);
  const now = new Date();
  const year = Number(context.req.query("year") || now.getFullYear());
  const month = Number(context.req.query("month") || now.getMonth() + 1);
  const departmentId = context.req.query("departmentId")?.trim() || "";
  const search = context.req.query("search")?.trim().toLowerCase() || "";

  if (year < 2000 || year > 2100 || month < 1 || month > 12) {
    throw new ApiError(400, "INVALID_PERIOD", "Valid year and month are required");
  }

  const calendarDays = getDaysInMonth(year, month);
  const monthPrefix = `${year}-${String(month).padStart(2, "0")}`;
  const startDate = `${monthPrefix}-01`;
  const endDate = `${monthPrefix}-${String(calendarDays).padStart(2, "0")}`;

  const plan = await getActivePlan(context);
  const canViewOvertime = plan.features.includes("employee_attendance_automation");
  const reports = plan.features.includes("employee_attendance_automation")
    ? await getEmployeePunctualityReports(context.env.DB, startDate, endDate)
    : null;

  const db = context.env.DB;
  const [employeesRes, dailyRecordsRes, finalizedRes, payrollSettings, storedAttendance, holidays, automatedMode, shiftsRes] = await Promise.all([
    context.env.DB.prepare(
      `SELECT
  e.id,
    e.employee_code as employeeCode,
    COALESCE(e.full_name, u.display_name) as fullName,
    COALESCE(e.designation, u.role) as designation,
    COALESCE(e.department_id, u.department_id) as departmentId,
    COALESCE(d.name, u.department, 'Unassigned') as departmentName,
    d.code as departmentCode, e.joining_date AS joiningDate,
    COALESCE(
      (SELECT id FROM shifts WHERE id = e.assigned_shift_id AND is_active = 1),
      (SELECT id FROM shifts WHERE department_id = COALESCE(e.department_id, u.department_id)
       AND is_active = 1 ORDER BY created_at ASC, id ASC LIMIT 1),
      (SELECT id FROM shifts WHERE is_active = 1 ORDER BY (code = 'GEN') DESC, created_at ASC, id ASC LIMIT 1)
    ) AS effectiveShiftId
       FROM employees e
       INNER JOIN users u ON u.id = e.user_id
       LEFT JOIN departments d ON d.id = COALESCE(e.department_id, u.department_id)
       WHERE u.is_active = 1
         AND COALESCE(e.employment_status, 'ACTIVE') = 'ACTIVE'
         AND u.role NOT IN ('CLIENT','SUPER_ADMIN','OWNER')
       ORDER BY e.employee_code ASC`,
    ).all<any>(),
    db.prepare(`SELECT id, employee_id, attendance_date, status, check_in_mode, check_in_time, check_out_time, attendance_source,
        checkout_expired_at, overtime_minutes, overtime_multiplier, approved_leave, shift_snapshot, verification_status
        ${canViewOvertime ? `, ${overtimeColumns}, overtime_review_status, overtime_approved_minutes,
          holiday_work_minutes, weekly_off_work_minutes` : ""}
      FROM employee_attendance_records WHERE attendance_date BETWEEN ? AND ?`)
      .bind(startDate, endDate).all<MonthlyAttendancePunch & OvertimeColumns & { id: string; employee_id: string }>(),
    canViewOvertime ? db.prepare(`SELECT pe.*, pa.attendance_breakdown_json,
        pa.scheduled_working_days, pa.marked_working_days, pa.absent_days, pa.overtime_minutes, pa.overtime_days
      FROM payroll_entries pe LEFT JOIN payroll_attendance pa
        ON pa.employee_id = pe.employee_id AND pa.year = pe.year AND pa.month = pe.month
      WHERE pe.year = ? AND pe.month = ? AND pe.status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')`)
      .bind(year, month).all<MonthlyPayrollAttendanceRow & { calendar_days: number; calculation_snapshot_json: string | null }>() : undefined,
    canViewOvertime ? getPeriodPayrollSettings(db, payrollMonth(year, month)) : undefined,
    db.prepare("SELECT * FROM payroll_attendance WHERE year = ? AND month = ?").bind(year, month).all<MonthlyPayrollAttendanceRow>(),
    readEmployeeHolidayCalendar(db, startDate, endDate),
    usesAutomatedMonthCalendar(db, plan),
    canViewOvertime ? db.prepare("SELECT * FROM shifts WHERE is_active = 1").all() : undefined,
  ]);
  const shiftsById = new Map(shiftsRes?.results?.map((row) => [row.id, formatShiftRow(row)]));

  const dailyByEmp = new Map<string, NonNullable<typeof dailyRecordsRes.results>>();
  for (const row of dailyRecordsRes.results ?? []) {
    if (!dailyByEmp.has(row.employee_id)) dailyByEmp.set(row.employee_id, []);
    dailyByEmp.get(row.employee_id)!.push(row);
  }

  const finalizedByEmp = new Map(finalizedRes?.results?.map((entry) => [entry.employee_id, entry]));
  const attendanceByEmp = new Map(storedAttendance.results?.map((entry) => [entry.employee_id, entry]));
  const seenIds = new Set<string>();
  const items: any[] = [];

  let completeCount = 0;
  let incompleteCount = 0;

  for (const emp of employeesRes.results ?? []) {
    if (seenIds.has(emp.id)) continue;
    seenIds.add(emp.id);

    if (allowedEmployeeIds !== null && !allowedEmployeeIds.has(emp.id)) {
      continue;
    }
    if (departmentId && emp.departmentId !== departmentId) {
      continue;
    }
    if (search) {
      const hay = `${ emp.fullName } ${ emp.employeeCode } ${ emp.departmentName } ${ emp.designation } `.toLowerCase();
      if (!hay.includes(search)) continue;
    }

    const empRecords = dailyByEmp.get(emp.id) ?? [];
    const punctuality = reports ? empRecords.map((record) => reports.get(record.id)).find(Boolean) : undefined;
    const overtimeSummary = { actualMinutes: 0, eligibleMinutes: 0, approvedMinutes: 0, pendingCount: 0 };
    let hasOvertimeResults = false;

    let holidayWorkMinutes = 0;
    let weeklyOffWorkMinutes = 0;
    for (const record of empRecords) {
      const overtime = canViewOvertime ? formatEmployeeOvertime(record) : undefined;
      if (overtime) {
        hasOvertimeResults = true;
        overtimeSummary.actualMinutes += overtime.actualMinutes;
        overtimeSummary.eligibleMinutes += overtime.eligibleMinutes;
        overtimeSummary.approvedMinutes += overtime.approvedMinutes;
        if (overtime.status === "PENDING") overtimeSummary.pendingCount += 1;
      }
      holidayWorkMinutes += record.holiday_work_minutes ?? 0;
      weeklyOffWorkMinutes += record.weekly_off_work_minutes ?? 0;
    }

    const finalized = finalizedByEmp.get(emp.id);
    const existingAtt = attendanceByEmp.get(emp.id) ?? null;
    const automatedCalendar = canViewOvertime && recordedMonthCalendar(empRecords, existingAtt, automatedMode);
    const datedCalendar = canViewOvertime && hasDatedManualAttendance(empRecords);
    const assignedShift = shiftsById.get(emp.effectiveShiftId);
    const employeeHolidays = holidays.forEmployee(emp.id, automatedCalendar);
    const source = finalized ? undefined : calculateMonthlyAttendance({
      employeeId: emp.id, year, month, startDate, endDate, totalMonthDays: calendarDays, automatedCalendar, datedCalendar,
      automatedPayroll: payrollSettings?.automatedPayrollEnabled,
      joiningDate: automatedCalendar || datedCalendar || payrollSettings?.automatedPayrollEnabled || employeeHolidays.size ? emp.joiningDate : undefined,
      dailyRecords: empRecords, existingAtt,
      workingDaysForDate: automatedCalendar || datedCalendar
        ? (date) => assignedShift ? shiftWorkingDaysOnDate(assignedShift, date) : shiftDays.slice(0, 6)
        : undefined,
      holidays: employeeHolidays,
    });
    const useDaily = !source?.manualAggregateOverlap && Boolean(source?.hasDailyRecords || source?.automatedCalendar || (employeeHolidays.size && !source?.existingAtt));
    const saved = finalized ? readAttendanceJson<{ attendanceSnapshot?: { breakdown?: PayrollAttendanceBreakdown } }>(
      finalized.calculation_snapshot_json)?.attendanceSnapshot?.breakdown : undefined;
    const input = finalized ? {
      ...finalized, total_month_days: finalized.calendar_days, completion_status: "COMPLETE",
      attendance_breakdown_json: saved ? JSON.stringify(saved) : finalized.attendance_breakdown_json,
    } : useDaily ? source?.attendance : source?.existingAtt ?? undefined;
    const { attendance, breakdown } = resolveMonthlyPayrollAttendance(input, { employeeId: emp.id, year, month }, {
      automated: Boolean(source?.automatedCalendar), hasDailyRecords: useDaily, employmentDays: source?.employmentDays,
    });
    const { presentDays = 0, halfDays = 0, paidLeaveDays = 0, holidayDays = 0, weeklyOffDays = 0, overtimeMinutes = 0 } = attendance ?? {};
    const { unpaidLeaveDays, absentDays } = breakdown;
    const totalScheduledWorkingDays = Math.max(0, (breakdown.employmentDays ?? calendarDays) - holidayDays - weeklyOffDays);
    const markedWorkingDays = finalized && finalized.marked_working_days != null
      ? finalized.marked_working_days
      : useDaily ? input?.marked_working_days ?? 0
      : presentDays + halfDays + paidLeaveDays + unpaidLeaveDays + absentDays;
    const unmarkedWorkingDays = finalized ? 0 : useDaily ? breakdown.unresolvedDays : Math.max(0, totalScheduledWorkingDays - markedWorkingDays);
    const aggregateComplete = payrollSettings?.automatedPayrollEnabled ? isManualPayrollAggregateComplete(attendance)
      : unmarkedWorkingDays === 0 && totalScheduledWorkingDays > 0;
    const completionStatus = finalized ? "COMPLETE" : useDaily ? input?.completion_status ?? "INCOMPLETE"
      : aggregateComplete ? "COMPLETE" : "INCOMPLETE";
    if (completionStatus === "COMPLETE") completeCount++;
    else incompleteCount++;
    const payableDays = finalized?.payable_days ?? (attendance ? getPayrollAttendanceDayTotals(attendance, calendarDays).payableDays : 0);

    items.push({
      employeeId: emp.id,
      automated: automatedCalendar,
      overtime: hasOvertimeResults ? overtimeSummary : undefined,
      punctuality: punctuality && { late: punctuality.late.monthlyCount, early: punctuality.early.monthlyCount },
      employeeCode: emp.employeeCode,
      fullName: emp.fullName,
      departmentId: emp.departmentId,
      department: emp.departmentName,
      departmentCode: emp.departmentCode,
      designation: emp.designation,
      calendarDays,
      weeklyOffDays,
      holidayWorkMinutes,
      weeklyOffWorkMinutes,
      holidayDays,
      totalScheduledWorkingDays,
      presentDays,
      halfDays,
      absentDays,
      paidLeaveDays,
      unpaidLeaveDays,
      markedWorkingDays,
      unmarkedWorkingDays,
      unresolvedPunches: source?.automatedCalendar || payrollSettings?.automatedPayrollEnabled ? source?.unresolvedPunches ?? 0 : 0,
      payableDays,
      overtimeMinutes,
      overtimeHours: Number((overtimeMinutes / 60).toFixed(2)),
      completionStatus,
      completionLabel:
        completionStatus === "COMPLETE"
          ? "Attendance Complete"
          : "Attendance Incomplete",
    });
  }

  return context.json({
    year,
    month,
    calendarDays,
    defaultWeeklyOffDays: 0,
    defaultScheduledWorkingDays: calendarDays,
    items,
    summary: {
      totalEmployees: items.length,
      completeCount,
      incompleteCount,
      isPeriodComplete: items.length > 0 && incompleteCount === 0,
    },
  });
});
