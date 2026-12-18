import { describe, expect, it } from "vitest";
import { groupLabourAssignmentsById } from "./labourAttendanceGrouping";

describe("All Projects labour grouping", () => {
  it("groups multiple project assignments by labour ID while keeping same-name labourers independent", () => {
    const rows = [
      { id: "labour-a", name: "Ramesh", projectId: "project-1" },
      { id: "labour-a", name: "Ramesh", projectId: "project-2" },
      { id: "labour-b", name: "Ramesh", projectId: "project-1" },
    ];

    const groups = groupLabourAssignmentsById(rows);

    expect(groups.size).toBe(2);
    expect(groups.get("labour-a")?.assignments.map((row) => row.projectId)).toEqual([
      "project-1",
      "project-2",
    ]);
    expect(groups.get("labour-b")?.assignments).toEqual([
      { id: "labour-b", name: "Ramesh", projectId: "project-1" },
    ]);
  });
});
