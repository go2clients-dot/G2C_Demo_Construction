import { Context } from "hono";
import { formatDateIso, getKolkataDateParts, hasWorkspaceModule } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { getActivePlan } from "../services/plan-validator.service";
import { getDaysInMonth } from "../services/payroll";
import { findActiveAttendance } from "./employee-attendance";
import type { AppBindings } from "../types";

export async function handleEmployeeDashboard(context: Context<AppBindings>) {
  const user = context.get("user");
  if (!user) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  }
  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients cannot access the employee dashboard");
  }

  const { year, month, day } = getKolkataDateParts();
  const todayIso = formatDateIso(year, month, day);
  const calendarDays = getDaysInMonth(year, month);
  const monthPrefix = `${year}-${String(month).padStart(2, "0")}`;
  const startOfMonth = `${monthPrefix}-01`;
  const endOfMonth = `${monthPrefix}-${String(calendarDays).padStart(2, "0")}`;

  const planInfo = await getActivePlan(context);
  if (!planInfo.valid || !planInfo.features.includes("dashboard") || !hasWorkspaceModule(user, "dashboard")) {
    throw new ApiError(403, "MODULE_ACCESS_DENIED", "Dashboard access is required.");
  }
  const features = new Set(planInfo.features || []);

  const hasAttendanceAccess = features.has("employee_attendance_automation");
  const hasExpenseAccess = features.has("company_expenses") || features.has("expenses");
  const hasProjectAccess = features.has("projects");

  // 1. Resolve employee record
  let employeeId = user.employeeId;
  let employeeRow: any = null;

  if (employeeId) {
    employeeRow = await context.env.DB.prepare(
      `SELECT e.id, e.employee_code as employeeCode, e.full_name as fullName,
              e.designation, e.department_id as departmentId, d.name as departmentName
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       WHERE e.id = ? AND COALESCE(e.employment_status, 'ACTIVE') = 'ACTIVE'`,
    ).bind(employeeId).first<any>();
  }

  if (!employeeRow && user.id) {
    employeeRow = await context.env.DB.prepare(
      `SELECT e.id, e.employee_code as employeeCode, e.full_name as fullName,
              e.designation, e.department_id as departmentId, d.name as departmentName
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       WHERE e.user_id = ? AND COALESCE(e.employment_status, 'ACTIVE') = 'ACTIVE'`,
    ).bind(user.id).first<any>();
    if (employeeRow) {
      employeeId = employeeRow.id;
    }
  }

  // 2. Attendance metrics
  let todayAttendance: any = null;
  let activeAttendanceId: string | null = null;
  let monthAttendance = {
    presentDays: 0,
    eligibleWorkingDays: calendarDays,
    absentDays: 0,
    leaveDays: 0,
  };

  if (hasAttendanceAccess && employeeId) {
    const [activePunch, todayRec, monthRecs] = await Promise.all([
      findActiveAttendance(context.env.DB, employeeId, todayIso),
      context.env.DB.prepare(
        `SELECT id, status, check_in_time as checkInTime, check_out_time as checkOutTime,
                attendance_date as attendanceDate, authorized_location_name as authorizedLocationName,
                attendance_source as attendanceSource
         FROM employee_attendance_records
         WHERE employee_id = ? AND attendance_date = ?`,
      ).bind(employeeId, todayIso).first<any>(),
      context.env.DB.prepare(
        `SELECT status, attendance_date as attendanceDate
         FROM employee_attendance_records
         WHERE employee_id = ? AND attendance_date >= ? AND attendance_date <= ?`,
      ).bind(employeeId, startOfMonth, endOfMonth).all<{ status: string; attendanceDate: string }>(),
    ]);

    activeAttendanceId = activePunch?.id ?? null;
    todayAttendance = activePunch ? {
      id: activePunch.id, status: activePunch.status, checkInTime: activePunch.check_in_time,
      checkOutTime: activePunch.check_out_time, attendanceDate: activePunch.attendance_date,
      authorizedLocationName: activePunch.authorized_location_name, attendanceSource: activePunch.attendance_source,
    } : todayRec ?? null;

    let present = 0;
    let absent = 0;
    let leave = 0;

    for (const r of monthRecs.results ?? []) {
      switch (r.status) {
        case "FULL_DAY":
        case "PRESENT":
          present += 1;
          break;
        case "HALF_DAY":
        case "HALF_DAY_FIRST_HALF":
        case "HALF_DAY_SECOND_HALF":
          present += 0.5;
          break;
        case "ABSENT":
        case "INSUFFICIENT_HOURS":
        case "MISSING_CHECKOUT":
          if (r.attendanceDate <= todayIso) {
            absent += 1;
          }
          break;
        case "PAID_LEAVE":
        case "UNPAID_LEAVE":
        case "ON_LEAVE":
          leave += 1;
          break;
        default:
          break;
      }
    }

    monthAttendance.presentDays = present;
    monthAttendance.absentDays = absent;
    monthAttendance.leaveDays = leave;
  }

  // 3. Assigned Projects & Stages
  let projectsList: any[] = [];
  let stagesList: any[] = [];
  let assignedStagesCount = 0;

  if (hasProjectAccess && employeeId) {
    const deptId = employeeRow?.departmentId || null;
    const [assignedProjectsRes, explicitStageAssignmentsRes, projectStageAssignmentsRes] = await Promise.all([
      context.env.DB.prepare(
        `SELECT p.id, p.project_code as projectCode, p.name, p.status, p.stage_assignment_mode as stageAssignmentMode,
                COALESCE(
                  (SELECT d.name FROM departments d
                   JOIN project_departments pd ON pd.department_id = d.id
                   WHERE pd.project_id = p.id AND (? IS NOT NULL AND d.id = ?)
                   LIMIT 1),
                  (SELECT d.name FROM departments d
                   JOIN project_departments pd ON pd.department_id = d.id
                   WHERE pd.project_id = p.id
                   LIMIT 1),
                  'Civil'
                ) as departmentName
         FROM projects p
         JOIN project_employee_assignments pea ON pea.project_id = p.id AND pea.employee_id = ? AND pea.removed_at IS NULL
         WHERE p.status != 'CANCELLED'
         ORDER BY p.updated_at DESC`,
      ).bind(deptId, deptId, employeeId).all<any>(),
      context.env.DB.prepare(
        `SELECT stage_template_id as stageTemplateId
         FROM employee_stage_assignments
         WHERE employee_id = ?`,
      ).bind(employeeId).all<{ stageTemplateId: string }>(),
      context.env.DB.prepare(
        `SELECT psa.project_id projectId, psa.project_stage_id projectStageId
         FROM project_stage_employee_assignments psa
         JOIN projects p ON p.id=psa.project_id AND p.stage_assignment_mode='EXPLICIT'
         WHERE psa.employee_id=? AND psa.removed_at IS NULL`,
      ).bind(employeeId).all<{ projectId: string; projectStageId: string }>(),
    ]);

    projectsList = (assignedProjectsRes.results ?? []).map((p) => ({
      id: p.id,
      projectCode: p.projectCode,
      name: p.name,
      status: p.status,
      bannerR2Key: p.bannerR2Key ?? null,
      departmentName: p.departmentName || "Civil",
      stageAssignmentMode: p.stageAssignmentMode || "LEGACY",
    }));

    const explicitTemplates = new Set(
      (explicitStageAssignmentsRes.results ?? [])
        .map((r) => r.stageTemplateId)
        .filter(Boolean),
    );
    const explicitProjectStageIds = new Set(
      (projectStageAssignmentsRes.results ?? []).map((row) => `${row.projectId}:${row.projectStageId}`),
    );
    const projectModes = new Map(projectsList.map((project) => [project.id, project.stageAssignmentMode]));

    if (projectsList.length > 0) {
      const [stagesRes, subStagesRes] = await Promise.all([
        context.env.DB.prepare(
          `SELECT ps.id, ps.project_id as projectId, p.name as projectName,
                  ps.name_snapshot as stageName, ps.sequence, ps.status,
                  ps.stage_template_id as stageTemplateId,
                  COALESCE(d.name, 'Civil') as departmentName
           FROM project_stages ps
           JOIN projects p ON p.id = ps.project_id
           JOIN project_employee_assignments pea ON pea.project_id = p.id AND pea.employee_id = ? AND pea.removed_at IS NULL
           LEFT JOIN stage_templates st ON st.id = ps.stage_template_id
           LEFT JOIN departments d ON d.id = st.department_id
           WHERE p.status != 'CANCELLED'
           ORDER BY ps.sequence ASC`,
        ).bind(employeeId).all<any>(),
        context.env.DB.prepare(
          `SELECT pss.project_stage_id as projectStageId, pss.status
           FROM project_sub_stages pss
           WHERE pss.project_id IN (
             SELECT project_id FROM project_employee_assignments WHERE employee_id = ? AND removed_at IS NULL
           )`,
        ).bind(employeeId).all<any>(),
      ]);

      const subStagesByStageId = new Map<string, Array<{ status: string }>>();
      for (const sub of subStagesRes.results ?? []) {
        if (!subStagesByStageId.has(sub.projectStageId)) {
          subStagesByStageId.set(sub.projectStageId, []);
        }
        subStagesByStageId.get(sub.projectStageId)!.push(sub);
      }

      for (const s of stagesRes.results ?? []) {
        if (projectModes.get(s.projectId) === "EXPLICIT") {
          if (!explicitProjectStageIds.has(`${s.projectId}:${s.id}`)) continue;
        } else if (explicitTemplates.size > 0 && s.stageTemplateId && !explicitTemplates.has(s.stageTemplateId)) {
          continue;
        }

        const subs = subStagesByStageId.get(s.id) ?? [];
        let completionPercentage = 0;
        if (subs.length > 0) {
          const completedSubs = subs.filter((sub) => sub.status === "COMPLETED").length;
          completionPercentage = Math.round((completedSubs / subs.length) * 100);
        } else {
          if (s.status === "COMPLETED") {
            completionPercentage = 100;
          } else if (s.status === "ACTIVE" || s.status === "IN_PROGRESS") {
            completionPercentage = 60;
          } else if (s.status === "AWAITING_APPROVAL") {
            completionPercentage = 90;
          } else {
            completionPercentage = 0;
          }
        }

        stagesList.push({
          id: s.id,
          projectId: s.projectId,
          projectName: s.projectName,
          stageName: s.stageName,
          departmentName: s.departmentName,
          sequence: s.sequence,
          status: s.status,
          completionPercentage,
        });
      }

      assignedStagesCount = stagesList.length;
    }
  }

  // 4. Expenses
  let monthExpensesTotalPaise = 0;
  let recentExpenses: any[] = [];

  if (hasExpenseAccess && user.id) {
    const [monthExpRes, recentExpRes] = await Promise.all([
      context.env.DB.prepare(
        `SELECT COALESCE(SUM(amount_paise), 0) as totalPaise
         FROM expenses
         WHERE created_by = ? AND expense_date >= ? AND expense_date <= ?`,
      ).bind(user.id, startOfMonth, endOfMonth).first<{ totalPaise: number }>(),
      context.env.DB.prepare(
        `SELECT e.id, e.description, e.amount_paise as amountPaise,
                e.expense_date as expenseDate, p.name as projectName
         FROM expenses e
         LEFT JOIN projects p ON p.id = e.project_id
         WHERE e.created_by = ?
         ORDER BY e.expense_date DESC, e.created_at DESC
         LIMIT 3`,
      ).bind(user.id).all<any>(),
    ]);

    monthExpensesTotalPaise = Number(monthExpRes?.totalPaise ?? 0);
    recentExpenses = (recentExpRes.results ?? []).map((exp) => ({
      id: exp.id,
      description: exp.description || "Expense",
      amountPaise: Number(exp.amountPaise ?? 0),
      expenseDate: exp.expenseDate,
      projectName: exp.projectName || null,
    }));
  }

  return context.json({
    employee: employeeRow
      ? {
          id: employeeRow.id,
          fullName: employeeRow.fullName || user.displayName,
          employeeCode: employeeRow.employeeCode,
          designation: employeeRow.designation || user.role,
          departmentId: employeeRow.departmentId || null,
          departmentName: employeeRow.departmentName || null,
        }
      : null,
    todayAttendance,
    activeAttendanceId,
    assignedStagesCount,
    monthAttendance,
    monthExpensesTotalPaise,
    stages: stagesList,
    projects: projectsList,
    recentExpenses,
    entitlements: {
      hasAttendance: hasAttendanceAccess,
      hasExpenses: hasExpenseAccess,
      hasProjects: hasProjectAccess,
    },
  });
}
