export type ProjectStageAssignment = {
  stageTemplateId: string;
  subStageTemplateId?: string | null;
  employeeIds: string[];
};

type RawProjectStageAssignment = Partial<ProjectStageAssignment> & {
  primaryEmployeeId?: unknown;
  memberEmployeeIds?: unknown;
};

/** Normalize form and draft state before it reaches the strict API schema. */
export function normalizeProjectStageAssignments(value: unknown): ProjectStageAssignment[] {
  if (!Array.isArray(value)) return [];

  const merged = new Map<string, ProjectStageAssignment>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const assignment = raw as RawProjectStageAssignment;
    if (!assignment.stageTemplateId) continue;

    const stageTemplateId = String(assignment.stageTemplateId);
    const subStageTemplateId = assignment.subStageTemplateId ? String(assignment.subStageTemplateId) : null;
    const legacyEmployeeIds = [
      typeof assignment.primaryEmployeeId === "string" ? assignment.primaryEmployeeId : null,
      ...(Array.isArray(assignment.memberEmployeeIds)
        ? assignment.memberEmployeeIds.filter((id): id is string => typeof id === "string")
        : []),
    ].filter((id): id is string => Boolean(id));
    const employeeIds = [
      ...(Array.isArray(assignment.employeeIds)
        ? assignment.employeeIds.filter((id): id is string => typeof id === "string" && id.length > 0)
        : []),
      ...legacyEmployeeIds,
    ];
    const key = `${stageTemplateId}:${subStageTemplateId ?? ""}`;
    const existing = merged.get(key);

    if (existing) {
      existing.employeeIds = [...new Set([...existing.employeeIds, ...employeeIds])];
    } else {
      merged.set(key, {
        stageTemplateId,
        subStageTemplateId,
        employeeIds: [...new Set(employeeIds)],
      });
    }
  }

  return [...merged.values()];
}
