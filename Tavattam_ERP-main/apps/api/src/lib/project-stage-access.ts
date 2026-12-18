import { ApiError } from "./http";
import { isAdministrativeRole } from "./permissions";
import type { AuthUser } from "../types";

// The enclosing query supplies the project_stages row as ps.
export const legacyStageAssignmentSql = `EXISTS (
  SELECT 1 FROM project_employee_assignments pea
  JOIN employees e ON e.id = pea.employee_id
  JOIN projects p_access ON p_access.id = ps.project_id
  WHERE pea.project_id = ps.project_id AND pea.removed_at IS NULL AND e.user_id = ?
    AND e.employment_status = 'ACTIVE'
    AND EXISTS (
      SELECT 1 FROM employee_stage_assignments esa
      WHERE esa.employee_id=e.id AND esa.stage_template_id=ps.stage_template_id AND esa.sub_stage_template_id IS NULL
    )
)`;

export const stageAssignmentSql = `EXISTS (
  SELECT 1 FROM project_employee_assignments pea
  JOIN employees e ON e.id = pea.employee_id
  JOIN projects p_access ON p_access.id = ps.project_id
  WHERE pea.project_id = ps.project_id AND pea.removed_at IS NULL AND e.user_id = ?
    AND e.employment_status = 'ACTIVE'
    AND (
      (p_access.stage_assignment_mode = 'LEGACY' AND EXISTS (
        SELECT 1 FROM employee_stage_assignments esa
        WHERE esa.employee_id=e.id AND esa.stage_template_id=ps.stage_template_id AND esa.sub_stage_template_id IS NULL
      ))
      OR (p_access.stage_assignment_mode = 'EXPLICIT' AND EXISTS (
        SELECT 1 FROM project_stage_employee_assignments psa
        WHERE psa.project_id=ps.project_id AND psa.project_stage_id=ps.id
          AND psa.employee_id=e.id AND psa.removed_at IS NULL AND psa.project_sub_stage_id IS NULL
      ))
    )
)`;

export async function assertStageMutationAccess(db: D1Database, user: AuthUser, projectId: string, stageId: string) {
  if (isAdministrativeRole(user.role)) return;
  let allowed;
  try {
    allowed = user.role !== "CLIENT" && await db.prepare(
      `SELECT 1 FROM project_stages ps WHERE ${stageAssignmentSql} AND ps.id=? AND ps.project_id=?`,
    ).bind(user.id, stageId, projectId).first();
  } catch (error) {
    if (!String((error as Error)?.message ?? error).includes("no such table: project_stage_employee_assignments")) throw error;
    allowed = user.role !== "CLIENT" && await db.prepare(
      `SELECT 1 FROM project_stages ps JOIN project_employee_assignments pea ON pea.project_id=ps.project_id AND pea.removed_at IS NULL
       JOIN employees e ON e.id=pea.employee_id
       WHERE ps.id=? AND ps.project_id=? AND e.user_id=? AND e.employment_status='ACTIVE'
         AND EXISTS (SELECT 1 FROM employee_stage_assignments esa WHERE esa.employee_id=e.id AND esa.stage_template_id=ps.stage_template_id AND esa.sub_stage_template_id IS NULL)`,
    ).bind(stageId, projectId, user.id).first();
  }
  if (!allowed) throw new ApiError(403, "STAGE_INELIGIBLE", "You are not assigned to this project and stage");
}
