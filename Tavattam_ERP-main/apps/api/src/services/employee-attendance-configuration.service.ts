import { prepareLeavePolicyChange, prepareLeavePolicyRemoval } from "./employee-leave-transitions.service";
import {
  EMPLOYEE_GEOFENCE_HEAD_OFFICE, EMPLOYEE_GPS_WORKPLACE_REQUIRED_MESSAGE, EMPLOYEE_SHIFT_REQUIRED_MESSAGE,
  getKolkataTodayIso, hasValidGpsCoordinates,
  type AttendanceAssignmentField, type AttendanceVerificationMode, type EmployeeAttendanceConfiguration,
  type EmployeeAttendanceConfigurationForm, type EmployeeAttendanceMode,
} from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import type { AppBindings } from "../types";
import { readEmployeeGeofenceRules } from "./employee-geofence.service";
import { prepareLeavePolicyAssignments } from "./employee-leave-policy-groups.service";
import { closeIneligibleMobileTrackingSessions, getBackgroundTrackingSettings } from "./employee-tracking.service";
import type { PlanValidationResult } from "./plan-validator.service";

const assignments = {
  shiftId: { table: "shifts" },
  breakPolicyId: { table: "employee_working_hours_policies", assignments: "employee_working_hours_policy_assignments" },
  holidayGroupId: { table: "employee_holiday_groups", dated: "employee_holiday_group_assignments" },
  leavePolicyId: { table: "employee_leave_policy_groups", dated: "employee_leave_policy_assignments" },
  overtimePolicyId: { table: "employee_overtime_policies", assignments: "employee_overtime_policy_assignments" },
  latePolicyId: { table: "employee_late_policies", assignments: "employee_late_policy_assignments", automated: true },
  earlyDeparturePolicyId: { table: "employee_early_departure_policies", assignments: "employee_early_departure_policy_assignments", automated: true },
} satisfies Record<AttendanceAssignmentField, { table: string; assignments?: string; dated?: string; automated?: boolean }>;

type AssignmentStorage = { table: string; assignments?: string; dated?: string; automated?: boolean };
const policyFields = Object.entries(assignments) as [AttendanceAssignmentField, AssignmentStorage][];
type AttendanceSettings = {
  verification_mode?: AttendanceVerificationMode | null;
  geofence_rules?: string | null;
  selfie_attendance_enabled?: number;
};

const verificationColumns = {
  gpsAttendance: "attendance_gps_enabled",
  selfieAttendance: "attendance_selfie_enabled",
  ipAttendance: "attendance_ip_enabled",
} as const;
type VerificationKey = keyof typeof verificationColumns;
type VerificationOverrides = Pick<EmployeeAttendanceConfiguration, VerificationKey>;
const verificationKeys = Object.keys(verificationColumns) as VerificationKey[];

export async function readEmployeeVerificationOverrides(db: D1Database, employeeId?: string): Promise<VerificationOverrides> {
  if (!employeeId) return {};
  const values = await db.prepare(`SELECT attendance_gps_enabled gpsAttendance, attendance_selfie_enabled selfieAttendance,
    attendance_ip_enabled ipAttendance FROM employees WHERE id = ?`).bind(employeeId)
    .first<Record<VerificationKey, number | null>>().catch((error) => {
      if (error instanceof Error && /no such column: attendance_(gps|selfie|ip)_enabled/i.test(error.message)) return null;
      throw error;
    });
  if (!values) return {};
  return Object.fromEntries(verificationKeys.filter((key) => values[key] != null).map((key) => [key, Boolean(values[key])]));
}

function companyVerification(settings?: AttendanceSettings | null, automated = false) {
  const mode = settings?.verification_mode ?? "GPS";
  const geofence = automated ? readEmployeeGeofenceRules(settings?.geofence_rules) : undefined;
  const modeUsesGps = mode === "GPS" || mode === "GPS_AND_IP" || mode === "GPS_OR_IP";
  const modeUsesIp = mode === "IP" || mode === "GPS_AND_IP" || mode === "GPS_OR_IP";
  return {
    mode, modeUsesGps, modeUsesIp, geofence,
    gpsAttendance: automated && (modeUsesGps || Boolean(geofence?.enabled && (geofence.validateCheckIn || geofence.validateCheckOut))),
    ipAttendance: automated && modeUsesIp,
    selfieAttendance: automated && Boolean(settings?.selfie_attendance_enabled),
  };
}

export function resolveEmployeeVerification(settings: AttendanceSettings | null, automated: boolean, employeeId: string | undefined,
  overrides: VerificationOverrides, liveTracking = false) {
  const company = companyVerification(settings, automated);
  const gpsDisabled = company.gpsAttendance && overrides.gpsAttendance === false;
  const ipDisabled = company.ipAttendance && overrides.ipAttendance === false;
  const hasGps = company.modeUsesGps && !gpsDisabled;
  const hasIp = company.modeUsesIp && !ipDisabled;
  const verificationMode: AttendanceVerificationMode = hasGps && hasIp ? company.mode
    : hasGps ? "GPS" : hasIp ? "IP" : "ANYWHERE";
  const legacyExempt = Boolean(company.geofence?.enabled && employeeId && company.geofence.exemptEmployeeIds.includes(employeeId));
  return {
    verificationMode: liveTracking ? "ANYWHERE" as const : verificationMode,
    geofenceExempt: liveTracking || gpsDisabled || legacyExempt,
    liveTracking,
    gpsDisabled,
    selfieRequired: company.selfieAttendance && overrides.selfieAttendance !== false,
  };
}


export async function readEmployeePunchVerification(db: D1Database, settings: AttendanceSettings | null, automated: boolean, employeeId: string) {
  if (!automated) return resolveEmployeeVerification(settings, false, employeeId, {});
  const [overrides, tracking] = await Promise.all([
    readEmployeeVerificationOverrides(db, employeeId),
    getBackgroundTrackingSettings(db),
  ]);
  return resolveEmployeeVerification(settings, true, employeeId, overrides, tracking.enabled && tracking.employeeIds.includes(employeeId));
}

export function canManageAttendanceSettings(user: AppBindings["Variables"]["user"]) {
  return isAdministrativeRole(user.role) && (user.role === "SUPER_ADMIN" || user.permissions.includes("settings.manage"));
}

export function resolveEmployeeAttendanceMode(plan: PlanValidationResult, configuredMode?: EmployeeAttendanceMode | null): EmployeeAttendanceMode {
  return plan.valid && plan.features.includes("employee_attendance_automation") ? configuredMode ?? "AUTOMATED" : "MANUAL";
}

function usesWorkplaces(settings?: AttendanceSettings | null) {
  const verification = settings?.verification_mode ?? "GPS";
  return ["GPS", "GPS_AND_IP", "GPS_OR_IP"].includes(verification) ||
    Boolean(readEmployeeGeofenceRules(settings?.geofence_rules)?.enabled);
}

export async function readAttendanceWorkplaceIds(
  db: D1Database, employeeId: string, plan: PlanValidationResult, recordedMode?: EmployeeAttendanceMode,
): Promise<string[] | null> {
  if (!plan.valid || !plan.features.includes("employee_attendance_automation")) return null;
  const row = await db.prepare(`SELECT e.attendance_workplace_ids AS workplaceIds,
    a.verification_mode, a.geofence_rules FROM employees e
    LEFT JOIN attendance_settings a ON a.id = 'default' WHERE e.id = ?`).bind(employeeId)
    .first<AttendanceSettings & { workplaceIds: string | null }>().catch((error) => {
      // Older deployments have no overrides and continue to inherit company locations.
      if (error instanceof Error && /no such (?:column: e\.attendance_workplace_ids|table: attendance_settings)/i.test(error.message)) return null;
      throw error;
    });
  if (!row?.workplaceIds || resolveEmployeeAttendanceMode(plan, recordedMode) !== "AUTOMATED" || !usesWorkplaces(row)) {
    return null;
  }
  return JSON.parse(row.workplaceIds) as string[];
}

async function capabilities(db: D1Database, plan: PlanValidationResult, checkWorkplaceStorage = false) {
  const automation = plan.valid && plan.features.includes("employee_attendance_automation");
  const [schema, settings, workforceColumns] = await Promise.all([
    db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all<{ name: string }>(),
    automation ? db.prepare("SELECT * FROM attendance_settings WHERE id = 'default'").first<AttendanceSettings>() : null,
    automation || checkWorkplaceStorage ? db.prepare("PRAGMA table_info(employees)").all<{ name: string }>() : null,
  ]);
  const tables = new Set(schema.results?.map(({ name }) => name));
  const automated = automation;
  const geofence = automated ? readEmployeeGeofenceRules(settings?.geofence_rules) : undefined;
  const tracking = automated && plan.features.includes("employee_tracking") && tables.has("employee_tracking_settings")
    ? await getBackgroundTrackingSettings(db) : undefined;
  const workplaceStorage = Boolean(workforceColumns?.results?.some(({ name }) => name === "attendance_workplace_ids"));
  const workplaces = automated && usesWorkplaces(settings) && workplaceStorage;
  const available = policyFields.filter(([, storage]) => automated && tables.has(storage.table) &&
    (!storage.assignments || tables.has(storage.assignments)) && (!storage.dated || tables.has(storage.dated)));
  return { available, geofence, tracking, workplaces, workplaceStorage, verification: companyVerification(settings, automated), settings, automated };
}

async function workplaceOptions(db: D1Database) {
  const [head, offices] = await Promise.all([
    db.prepare("SELECT office_name AS name, latitude, longitude FROM office_attendance_settings WHERE id = 'default'")
      .first<{ name: string; latitude: number | null; longitude: number | null }>(),
    db.prepare("SELECT id, name, latitude, longitude FROM workplace_locations WHERE is_active = 1 ORDER BY name COLLATE NOCASE")
      .all<{ id: string; name: string; latitude: number | null; longitude: number | null }>(),
  ]);
  const locations = offices.results ?? [];
  return head && hasValidGpsCoordinates(head.latitude, head.longitude)
    ? [{ id: EMPLOYEE_GEOFENCE_HEAD_OFFICE, name: head.name?.trim() || "Company Head Office", latitude: head.latitude, longitude: head.longitude }, ...locations]
    : locations;
}

async function assignedAttendanceProjects(db: D1Database, employeeId: string) {
  const { results } = await db.prepare(`SELECT DISTINCT p.id, p.name, p.site_latitude latitude, p.site_longitude longitude
    FROM projects p JOIN project_employee_assignments a ON a.project_id = p.id
    WHERE a.employee_id = ? AND a.removed_at IS NULL AND p.status NOT IN ('COMPLETED', 'CANCELLED', 'DRAFT')
    ORDER BY p.name COLLATE NOCASE`).bind(employeeId)
    .all<{ id: string; name: string; latitude: number | null; longitude: number | null }>();
  return results;
}

function eligibleAttendanceOffices(
  offices: Awaited<ReturnType<typeof workplaceOptions>>, rules: ReturnType<typeof readEmployeeGeofenceRules>,
) {
  return offices.filter(({ id, latitude, longitude }) => hasValidGpsCoordinates(latitude, longitude) &&
    (!rules?.enabled || (rules.allowOfficeLocations && (rules.officeLocationIds === null || rules.officeLocationIds.includes(id)))));
}

function hasEligibleAttendanceProject(
  projects: Awaited<ReturnType<typeof assignedAttendanceProjects>>, rules: ReturnType<typeof readEmployeeGeofenceRules>,
) {
  return (!rules?.enabled || rules.allowAssignedProjects) &&
    projects.some(({ latitude, longitude }) => hasValidGpsCoordinates(latitude, longitude));
}

export async function loadEmployeeAttendanceConfiguration(db: D1Database, plan: PlanValidationResult, employeeId?: string):
Promise<EmployeeAttendanceConfigurationForm> {
  const current = await capabilities(db, plan);
  const options: EmployeeAttendanceConfigurationForm["options"] = {};
  const values: EmployeeAttendanceConfiguration = {};
  let leaveEffectiveOn: string | undefined;
  await Promise.all(current.available.map(async ([key, storage]) => {
    const active = key === "leavePolicyId" ? "" : "WHERE is_active = 1";
    const [catalog, saved] = await Promise.all([
      db.prepare(`SELECT id, name FROM ${storage.table} ${active} ORDER BY name COLLATE NOCASE`)
        .all<{ id: string; name: string }>(),
      !employeeId ? null : key === "leavePolicyId" ? db.prepare(`SELECT group_id AS id, effective_on AS effectiveOn
        FROM employee_leave_policy_assignments WHERE employee_id = ? AND effective_on <= ?
        ORDER BY effective_on DESC LIMIT 1`).bind(employeeId, getKolkataTodayIso()).first<{ id: string | null; effectiveOn?: string }>()
      : storage.dated ? db.prepare(`SELECT group_id AS id, effective_on AS effectiveOn
        FROM ${storage.dated} WHERE employee_id = ? ORDER BY effective_on DESC LIMIT 1`)
        .bind(employeeId).first<{ id: string | null; effectiveOn?: string }>()
      : storage.assignments ? db.prepare(`SELECT policy_id AS id, effective_on AS effectiveOn FROM ${storage.assignments} WHERE employee_id = ? ORDER BY effective_on DESC LIMIT 1`)
        .bind(employeeId).first<{ id: string | null; effectiveOn?: string }>()
      : db.prepare("SELECT assigned_shift_id AS id FROM employees WHERE id = ?").bind(employeeId)
        .first<{ id: string | null; effectiveOn?: string }>(),
    ]);
    options[key] = catalog.results ?? [];
    values[key] = saved?.id ?? null;
    if (key === "leavePolicyId") leaveEffectiveOn = saved?.effectiveOn;
  }));
  if (current.geofence?.enabled) values.geofenceExempt = Boolean(employeeId && current.geofence.exemptEmployeeIds.includes(employeeId));
  const overrides = current.automated ? await readEmployeeVerificationOverrides(db, employeeId) : {};
  const verification = resolveEmployeeVerification(current.settings, current.automated, employeeId, overrides);
  if (current.verification.gpsAttendance) values.gpsAttendance = !verification.gpsDisabled;
  if (current.verification.selfieAttendance) values.selfieAttendance = verification.selfieRequired;
  if (current.verification.ipAttendance) values.ipAttendance = overrides.ipAttendance !== false;
  if (current.tracking?.enabled) values.liveGpsTracking = Boolean(employeeId && current.tracking.employeeIds.includes(employeeId));
  if (!current.workplaces) return { options, values, leaveEffectiveOn };

  const [workplaces, inherited, saved] = await Promise.all([
    workplaceOptions(db),
    employeeId ? assignedAttendanceProjects(db, employeeId) : [],
    employeeId ? readAttendanceWorkplaceIds(db, employeeId, plan) : [],
  ]);
  values.workplaceIds = saved;
  return {
    options, values, leaveEffectiveOn,
    workplaceLocations: workplaces.map(({ id, name }) => ({ id, name })),
    inheritedProjects: inherited.map(({ id, name }) => ({ id, name })),
    eligibleWorkplaceIds: eligibleAttendanceOffices(workplaces, current.geofence).map(({ id }) => id),
    hasEligibleProjectLocation: hasEligibleAttendanceProject(inherited, current.geofence),
  };
}

export async function prepareEmployeeAttendanceConfiguration(
  db: D1Database, plan: PlanValidationResult, user: AppBindings["Variables"]["user"], employeeId: string,
  input: EmployeeAttendanceConfiguration = {}, formSave?: "create" | "edit", assignedShiftId?: string | null,
  verificationDefaultsOff = false,
): Promise<D1PreparedStatement[]> {
  const hasChanges = Object.keys(input).length > 0;
  if (!plan.valid || !plan.features.includes("employee_attendance_automation")) {
    if (hasChanges || assignedShiftId != null) {
      throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Attendance configuration requires the Business plan.");
    }
    return [];
  }
  if (!formSave && !hasChanges) return [];
  if (hasChanges && !canManageAttendanceSettings(user)) {
    throw new ApiError(403, "FORBIDDEN", "Permission required to manage employee attendance assignments.");
  }
  if (input.gpsAttendance === true && input.liveGpsTracking === true) {
    throw new ApiError(422, "ATTENDANCE_VERIFICATION_CONFLICT",
      "GPS Location Attendance and Live GPS Tracking cannot be enabled together.");
  }
  const current = await capabilities(db, plan, formSave === "create");
  if (formSave === "create" && verificationDefaultsOff) {
    input = { ...input };
    for (const key of verificationKeys) {
      if (current.verification[key] && input[key] === undefined) input[key] = false;
    }
    if (current.geofence?.enabled && input.geofenceExempt === undefined) {
      input.geofenceExempt = true;
    }
  }
  const available = new Map(current.available);
  if (formSave && available.has("shiftId")) {
    const shiftId = input.shiftId !== undefined ? input.shiftId
      : assignedShiftId !== undefined ? assignedShiftId
      : formSave === "edit" ? await db.prepare("SELECT assigned_shift_id FROM employees WHERE id = ?")
        .bind(employeeId).first<string>("assigned_shift_id") : null;
    if (!shiftId || !await db.prepare("SELECT 1 FROM shifts WHERE id = ? AND is_active = 1").bind(shiftId).first()) {
      throw new ApiError(422, "EMPLOYEE_SHIFT_REQUIRED", EMPLOYEE_SHIFT_REQUIRED_MESSAGE);
    }
  }
  const statements: D1PreparedStatement[] = [];
  const today = getKolkataTodayIso();
  for (const [key] of policyFields) {
    const value = input[key];
    if (value === undefined) continue;
    const storage = available.get(key);
    if (!storage) throw new ApiError(403, "ATTENDANCE_SETTING_UNAVAILABLE", "An attendance policy is unavailable for the current plan or mode.");
    const active = key === "leavePolicyId" ? "" : "AND is_active = 1";
    if (value !== null && !await db.prepare(`SELECT 1 FROM ${storage.table} WHERE id = ? ${active}`).bind(value).first()) {
      throw new ApiError(422, "INVALID_ATTENDANCE_POLICY", "Select an active attendance policy.");
    }
    // Recheck the catalog inside the employee save transaction. An invalidated selection rolls back the batch.
    if (value !== null) statements.push(db.prepare(
      `SELECT CASE WHEN EXISTS (SELECT 1 FROM ${storage.table} WHERE id = ? ${active}) THEN 1 ELSE json('') END`,
    ).bind(value));
    if (key === "shiftId") {
      statements.push(db.prepare("UPDATE employees SET assigned_shift_id = ? WHERE id = ?").bind(value, employeeId));
    } else if (key === "leavePolicyId") {
      const exists = await db.prepare("SELECT 1 FROM employees WHERE id = ?").bind(employeeId).first();
      if (value !== null) {
        if (exists) statements.push(...await prepareLeavePolicyChange(db, employeeId, value, today));
        else statements.push(prepareLeavePolicyAssignments(db, value, today, [employeeId], [], true));
      } else if (exists) {
        statements.push(...await prepareLeavePolicyRemoval(db, employeeId, today));
      }
    } else if (storage.dated) {
      statements.push(db.prepare(`WITH latest AS (
          SELECT group_id, effective_on FROM employee_holiday_group_assignments WHERE employee_id = ?1
          ORDER BY effective_on DESC LIMIT 1
        )
        INSERT INTO employee_holiday_group_assignments (employee_id, effective_on, group_id)
        SELECT ?1,
          CASE WHEN ?3 IS NOT NULL THEN MAX(?2, (SELECT MIN(effective_on) FROM employee_holiday_group_versions WHERE group_id = ?3))
            ELSE MAX(?2, COALESCE((SELECT effective_on FROM latest), ?2)) END,
          CASE WHEN ?3 IS NULL AND (SELECT effective_on FROM latest) > ?2 THEN (
            SELECT group_id FROM employee_holiday_group_assignments WHERE employee_id = ?1 AND effective_on <= ?2
            ORDER BY effective_on DESC LIMIT 1
          ) ELSE ?3 END
        WHERE (SELECT group_id FROM latest) IS NOT ?3
        ON CONFLICT(employee_id, effective_on) DO UPDATE SET group_id = excluded.group_id`).bind(employeeId, today, value));
    } else if (storage.assignments) {
      statements.push(
        db.prepare(`DELETE FROM ${storage.assignments} WHERE employee_id = ?1 AND effective_on > ?2
          AND policy_id IS NOT ?3`).bind(employeeId, today, value),
        db.prepare(`INSERT INTO ${storage.assignments} (employee_id, effective_on, policy_id)
          SELECT ?1, CASE WHEN ?3 IS NULL THEN ?2 ELSE MAX(?2, (SELECT effective_on FROM ${storage.table} WHERE id = ?3)) END, ?3
          WHERE (SELECT policy_id FROM ${storage.assignments} WHERE employee_id = ?1 ORDER BY effective_on DESC LIMIT 1) IS NOT ?3
          ON CONFLICT(employee_id, effective_on) DO UPDATE SET policy_id = excluded.policy_id`).bind(employeeId, today, value),
      );
    }
  }

  const previousWorkplaces = current.workplaces && formSave !== "create" && (formSave || input.workplaceIds?.length)
    ? await readAttendanceWorkplaceIds(db, employeeId, plan) : null;
  const workplaceIds = formSave && (formSave === "create" || input.workplaceIds !== undefined)
    ? input.workplaceIds ?? [] : input.workplaceIds;
  if (input.workplaceIds !== undefined && !current.workplaces) {
    throw new ApiError(403, "ATTENDANCE_SETTING_UNAVAILABLE", "Workplace selection is unavailable for the current settings.");
  }
  const offices = workplaceIds?.length || (formSave && current.verification.gpsAttendance) ? await workplaceOptions(db) : [];
  if (workplaceIds?.some((id) => !offices.some((office) => office.id === id) && !previousWorkplaces?.includes(id))) {
    throw new ApiError(422, "INVALID_WORKPLACE", "Select an active workplace.");
  }
  if (workplaceIds !== undefined && current.workplaceStorage) {
    statements.push(db.prepare("UPDATE employees SET attendance_workplace_ids = ? WHERE id = ?")
      .bind(workplaceIds === null ? null : JSON.stringify([...new Set(workplaceIds)]), employeeId));
  }

  const savedOverrides = (formSave && current.verification.gpsAttendance) || (current.geofence?.enabled && input.geofenceExempt !== undefined)
    ? (formSave === "create" ? {} : await readEmployeeVerificationOverrides(db, employeeId))
    : undefined;
  if (formSave && current.verification.gpsAttendance) {
    const saved = resolveEmployeeVerification(current.settings, current.automated, employeeId, savedOverrides ?? {});
    const gpsEnabled = input.gpsAttendance ?? !saved.gpsDisabled;
    const tracksAnywhere = current.tracking?.enabled && (input.liveGpsTracking ?? current.tracking.employeeIds.includes(employeeId));
    if (gpsEnabled && !tracksAnywhere) {
      const effectiveOffices = workplaceIds ?? previousWorkplaces;
      const eligibleOffice = eligibleAttendanceOffices(offices, current.geofence)
        .some(({ id }) => effectiveOffices === null || effectiveOffices.includes(id));
      const eligibleProject = !eligibleOffice && formSave === "edit" &&
        hasEligibleAttendanceProject(await assignedAttendanceProjects(db, employeeId), current.geofence);
      if (!eligibleOffice && !eligibleProject) {
        throw new ApiError(422, "GPS_WORKPLACE_REQUIRED", EMPLOYEE_GPS_WORKPLACE_REQUIRED_MESSAGE);
      }
    }
  }

  for (const key of verificationKeys) {
    const value = input[key];
    if (value === undefined) continue;
    if (!current.verification[key]) {
      throw new ApiError(403, "ATTENDANCE_SETTING_UNAVAILABLE", "This attendance method is disabled in company settings.");
    }
    statements.push(db.prepare(`UPDATE employees SET ${verificationColumns[key]} = ? WHERE id = ?`)
      .bind(Number(value), employeeId));
  }

  if (input.geofenceExempt !== undefined && !current.geofence?.enabled) {
    throw new ApiError(403, "ATTENDANCE_SETTING_UNAVAILABLE", "Company geofencing is disabled.");
  }
  const effectiveGpsEnabled = input.gpsAttendance ?? (savedOverrides?.gpsAttendance !== false);
  if (input.geofenceExempt === false && !effectiveGpsEnabled) {
    throw new ApiError(422, "GEOFENCE_REQUIRES_GPS", "Geofencing attendance requires GPS Location Attendance.");
  }
  if (current.geofence?.enabled && input.geofenceExempt !== undefined) {
    statements.push(db.prepare(`UPDATE attendance_settings
      SET geofence_rules = json_set(geofence_rules, '$.exemptEmployeeIds', json((
        SELECT json_group_array(value) FROM (
          SELECT value FROM json_each(geofence_rules, '$.exemptEmployeeIds') WHERE value != ?1
          UNION SELECT ?1 WHERE ?2 = 1
        )
      ))), updated_at = CURRENT_TIMESTAMP, updated_by = ?3 WHERE id = 'default'`)
      .bind(employeeId, Number(input.geofenceExempt), user.id));
  }
  if (input.liveGpsTracking !== undefined) {
    if (!current.tracking?.enabled) throw new ApiError(403, "ATTENDANCE_SETTING_UNAVAILABLE", "Company live GPS tracking is disabled.");
    statements.push(db.prepare(`UPDATE employee_tracking_settings SET eligible_employee_ids = (
      SELECT json_group_array(value) FROM (
        SELECT value FROM json_each(eligible_employee_ids) WHERE value != ?1
        UNION SELECT ?1 WHERE ?2 = 1
      )
    ), updated_at = CURRENT_TIMESTAMP, updated_by = ?3 WHERE id = 'default'`)
      .bind(employeeId, Number(input.liveGpsTracking), user.id));
    if (!input.liveGpsTracking) statements.push(closeIneligibleMobileTrackingSessions(db, employeeId));
    if (input.liveGpsTracking && current.verification.gpsAttendance) {
      statements.push(db.prepare("UPDATE employees SET attendance_gps_enabled = 0 WHERE id = ?").bind(employeeId));
    }
  } else if (input.gpsAttendance === true && current.tracking?.enabled) {
    statements.push(db.prepare(`UPDATE employee_tracking_settings SET eligible_employee_ids = (
      SELECT json_group_array(value) FROM json_each(eligible_employee_ids) WHERE value != ?1
    ), updated_at = CURRENT_TIMESTAMP, updated_by = ?2 WHERE id = 'default'`).bind(employeeId, user.id));
    statements.push(closeIneligibleMobileTrackingSessions(db, employeeId));
  }
  return statements;
}
