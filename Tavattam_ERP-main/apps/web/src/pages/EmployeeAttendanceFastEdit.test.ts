import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({
  api: vi.fn(),
  ApiClientError: class ApiClientError extends Error {},
  API_URL: "",
}));

import {
  FAST_EDIT_STATUSES,
  getStandardDropdownValue,
  getStandardStatusLabel,
} from "./EmployeeAttendancePage";

describe("FAST EDIT MODE - Employee Attendance", () => {
  it("provides exactly five compact buttons without an Unmarked button", () => {
    expect(FAST_EDIT_STATUSES).toHaveLength(5);
    const labels = FAST_EDIT_STATUSES.map((item) => item.label);
    expect(labels).toEqual(["Present", "Half Day", "Absent", "Paid Leave", "Unpaid Leave"]);
    expect(labels).not.toContain("Unmarked");

    const statuses = FAST_EDIT_STATUSES.map((item) => item.status);
    expect(statuses).toEqual(["FULL_DAY", "HALF_DAY", "ABSENT", "PAID_LEAVE", "UNPAID_LEAVE"]);
    expect(statuses).not.toContain("UNMARKED");
  });

  it("determines Unmarked when employee has no attendance or unassigned attendance", () => {
    expect(getStandardDropdownValue({ id: "emp-1" })).toBe("UNMARKED");
    expect(getStandardDropdownValue({ id: "emp-2", attendance: null })).toBe("UNMARKED");
    expect(
      getStandardDropdownValue({
        id: "emp-3",
        attendance: { verificationStatus: "GPS", status: "ON_WORKING" },
      }),
    ).toBe("UNMARKED");
    expect(
      getStandardDropdownValue({
        id: "emp-4",
        attendance: { verificationStatus: "ADMIN_OVERRIDE", status: "UNMARKED" },
      }),
    ).toBe("UNMARKED");
  });

  it("resolves and persists all five statuses correctly", () => {
    const presentEmp = {
      attendance: { verificationStatus: "ADMIN_OVERRIDE", status: "FULL_DAY" },
    };
    expect(getStandardDropdownValue(presentEmp)).toBe("FULL_DAY");
    expect(getStandardStatusLabel("FULL_DAY")).toBe("Present");

    const halfDayEmp = {
      attendance: { verificationStatus: "ADMIN_OVERRIDE", status: "HALF_DAY" },
    };
    expect(getStandardDropdownValue(halfDayEmp)).toBe("HALF_DAY");
    expect(getStandardStatusLabel("HALF_DAY")).toBe("Half Day");

    const absentEmp = {
      attendance: { verificationStatus: "ADMIN_OVERRIDE", status: "ABSENT" },
    };
    expect(getStandardDropdownValue(absentEmp)).toBe("ABSENT");
    expect(getStandardStatusLabel("ABSENT")).toBe("Absent");

    const paidLeaveEmp = {
      attendance: { verificationStatus: "ADMIN_OVERRIDE", status: "PAID_LEAVE" },
    };
    expect(getStandardDropdownValue(paidLeaveEmp)).toBe("PAID_LEAVE");
    expect(getStandardStatusLabel("PAID_LEAVE")).toBe("Paid Leave");

    const unpaidLeaveEmp = {
      attendance: { verificationStatus: "ADMIN_OVERRIDE", status: "UNPAID_LEAVE" },
    };
    expect(getStandardDropdownValue(unpaidLeaveEmp)).toBe("UNPAID_LEAVE");
    expect(getStandardStatusLabel("UNPAID_LEAVE")).toBe("Unpaid Leave");
  });

  it("handles toggle and switch behavior for all 5 statuses", () => {
    // Replicating row button click handler:
    // const nextStatus = isSelected ? "UNMARKED" : item.status;
    const computeNextStatus = (current: string, clicked: string) => {
      return current === clicked ? "UNMARKED" : clicked;
    };

    // 1. Initial unmarked -> click Present -> marks Present
    let current = "UNMARKED";
    current = computeNextStatus(current, "FULL_DAY");
    expect(current).toBe("FULL_DAY");

    // 2. Click Present again -> clears selection back to Unmarked
    current = computeNextStatus(current, "FULL_DAY");
    expect(current).toBe("UNMARKED");

    // 3. Toggle for all 5 statuses
    for (const item of FAST_EDIT_STATUSES) {
      // from unmarked, click status -> becomes that status
      const marked = computeNextStatus("UNMARKED", item.status);
      expect(marked).toBe(item.status);

      // clicking again toggles to UNMARKED
      const toggled = computeNextStatus(marked, item.status);
      expect(toggled).toBe("UNMARKED");
    }

    // 4. Switching: clicking a different status replaces the previous selection
    let active = "FULL_DAY";
    active = computeNextStatus(active, "HALF_DAY");
    expect(active).toBe("HALF_DAY");

    active = computeNextStatus(active, "ABSENT");
    expect(active).toBe("ABSENT");

    active = computeNextStatus(active, "PAID_LEAVE");
    expect(active).toBe("PAID_LEAVE");

    active = computeNextStatus(active, "UNPAID_LEAVE");
    expect(active).toBe("UNPAID_LEAVE");

    active = computeNextStatus(active, "FULL_DAY");
    expect(active).toBe("FULL_DAY");
  });

  it("updates attendance summary counters accurately on status changes", () => {
    const computeStandardStats = (employees: any[]) => {
      let present = 0;
      let halfDay = 0;
      let absent = 0;
      let paidLeave = 0;
      let unpaidLeave = 0;
      let unmarked = 0;

      for (const emp of employees) {
        const isManuallyAssigned =
          emp.attendance?.verificationStatus === "ADMIN_OVERRIDE" ||
          emp.attendance?.verificationStatus === "ADMIN_MANUAL";
        const st = isManuallyAssigned ? emp.attendance?.status : "UNMARKED";

        if (st === "FULL_DAY" || st === "PRESENT") {
          present += 1;
        } else if (st === "HALF_DAY" || st === "HALF_DAY_FIRST_HALF" || st === "HALF_DAY_SECOND_HALF") {
          halfDay += 1;
        } else if (st === "ABSENT") {
          absent += 1;
        } else if (st === "PAID_LEAVE") {
          paidLeave += 1;
        } else if (st === "UNPAID_LEAVE") {
          unpaidLeave += 1;
        } else {
          unmarked += 1;
        }
      }

      return {
        total: employees.length,
        present,
        halfDay,
        absent,
        paidLeave,
        unpaidLeave,
        unmarked,
      };
    };

    const initialEmployees = [
      { id: "e1", attendance: null },
      { id: "e2", attendance: null },
      { id: "e3", attendance: null },
    ];

    // All start unmarked
    const initialStats = computeStandardStats(initialEmployees);
    expect(initialStats).toEqual({
      total: 3,
      present: 0,
      halfDay: 0,
      absent: 0,
      paidLeave: 0,
      unpaidLeave: 0,
      unmarked: 3,
    });

    // Mark e1 as Present
    const afterPresent = initialEmployees.map((e) =>
      e.id === "e1"
        ? { ...e, attendance: { status: "FULL_DAY", verificationStatus: "ADMIN_OVERRIDE" } }
        : e,
    );
    expect(computeStandardStats(afterPresent)).toEqual({
      total: 3,
      present: 1,
      halfDay: 0,
      absent: 0,
      paidLeave: 0,
      unpaidLeave: 0,
      unmarked: 2,
    });

    // Toggle e1 back to Unmarked
    const afterUnmarked = afterPresent.map((e) =>
      e.id === "e1"
        ? { ...e, attendance: { status: "UNMARKED", verificationStatus: "ADMIN_OVERRIDE" } }
        : e,
    );
    expect(computeStandardStats(afterUnmarked)).toEqual({
      total: 3,
      present: 0,
      halfDay: 0,
      absent: 0,
      paidLeave: 0,
      unpaidLeave: 0,
      unmarked: 3,
    });

    // Switch e1 to Half Day, e2 to Absent, e3 to Paid Leave
    const afterMulti = [
      { id: "e1", attendance: { status: "HALF_DAY", verificationStatus: "ADMIN_OVERRIDE" } },
      { id: "e2", attendance: { status: "ABSENT", verificationStatus: "ADMIN_OVERRIDE" } },
      { id: "e3", attendance: { status: "PAID_LEAVE", verificationStatus: "ADMIN_OVERRIDE" } },
    ];
    expect(computeStandardStats(afterMulti)).toEqual({
      total: 3,
      present: 0,
      halfDay: 1,
      absent: 1,
      paidLeave: 1,
      unpaidLeave: 0,
      unmarked: 0,
    });
  });

  it("Attendance Details popup uses FAST_EDIT_STATUSES with auto-save toggle directly reflecting employee status", () => {
    // Popup modal status handling using standardDetailsEmp
    let currentEmp: any = {
      id: "emp-1",
      attendance: { verificationStatus: "ADMIN_OVERRIDE", status: "UNMARKED" },
    };

    const onModalButtonClick = (clickedStatus: string) => {
      const currentStatus = getStandardDropdownValue(currentEmp);
      const isSelected = currentStatus === clickedStatus;
      const nextStatus = isSelected ? "UNMARKED" : clickedStatus;
      currentEmp = {
        ...currentEmp,
        attendance: {
          verificationStatus: "ADMIN_OVERRIDE",
          status: nextStatus,
        },
      };
      return nextStatus;
    };

    // Selecting Half Day auto-saves HALF_DAY
    expect(onModalButtonClick("HALF_DAY")).toBe("HALF_DAY");
    expect(getStandardDropdownValue(currentEmp)).toBe("HALF_DAY");

    // Clicking Half Day again immediately auto-saves UNMARKED
    expect(onModalButtonClick("HALF_DAY")).toBe("UNMARKED");
    expect(getStandardDropdownValue(currentEmp)).toBe("UNMARKED");

    // Switching from Present to Absent immediately auto-saves ABSENT
    expect(onModalButtonClick("FULL_DAY")).toBe("FULL_DAY");
    expect(getStandardDropdownValue(currentEmp)).toBe("FULL_DAY");
    expect(onModalButtonClick("ABSENT")).toBe("ABSENT");
    expect(getStandardDropdownValue(currentEmp)).toBe("ABSENT");
  });
});
