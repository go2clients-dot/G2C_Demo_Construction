import { describe, expect, it } from "vitest";
import { normalizeProjectStageAssignments } from "./projectStageAssignments";

describe("normalizeProjectStageAssignments", () => {
  it("merges duplicate work units while preserving all employees", () => {
    expect(normalizeProjectStageAssignments([
      { stageTemplateId: "stage-a", subStageTemplateId: null, employeeIds: ["employee-1"] },
      { stageTemplateId: "stage-a", subStageTemplateId: null, employeeIds: ["employee-2", "employee-1"] },
    ])).toEqual([
      { stageTemplateId: "stage-a", subStageTemplateId: null, employeeIds: ["employee-1", "employee-2"] },
    ]);
  });

  it("keeps distinct stages and sub-stages separate", () => {
    expect(normalizeProjectStageAssignments([
      { stageTemplateId: "stage-a", employeeIds: ["employee-1"] },
      { stageTemplateId: "stage-b", employeeIds: ["employee-1"] },
      { stageTemplateId: "stage-a", subStageTemplateId: "sub-a", employeeIds: ["employee-2"] },
    ])).toEqual([
      { stageTemplateId: "stage-a", subStageTemplateId: null, employeeIds: ["employee-1"] },
      { stageTemplateId: "stage-b", subStageTemplateId: null, employeeIds: ["employee-1"] },
      { stageTemplateId: "stage-a", subStageTemplateId: "sub-a", employeeIds: ["employee-2"] },
    ]);
  });

  it("loads legacy primary/member draft entries without losing employees", () => {
    expect(normalizeProjectStageAssignments([
      { stageTemplateId: "stage-a", primaryEmployeeId: "employee-1", memberEmployeeIds: ["employee-2"] },
      { stageTemplateId: "stage-a", employeeIds: ["employee-2", "employee-3"] },
    ])).toEqual([
      { stageTemplateId: "stage-a", subStageTemplateId: null, employeeIds: ["employee-1", "employee-2", "employee-3"] },
    ]);
  });

  it("is idempotent", () => {
    const input = [
      { stageTemplateId: "stage-a", subStageTemplateId: null, employeeIds: ["employee-1", "employee-2"] },
      { stageTemplateId: "stage-b", subStageTemplateId: "sub-b", employeeIds: ["employee-3"] },
    ];
    const normalized = normalizeProjectStageAssignments(input);
    expect(normalizeProjectStageAssignments(normalized)).toEqual(normalized);
  });
});
