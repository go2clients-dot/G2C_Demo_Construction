import { describe, expect, it } from "vitest";
import {
  buildCalendarMonthGrid,
  formatRangeDisplayDate,
  shiftCalendarMonth,
  shiftIsoDate,
} from "./dates";
import {
  collectTaskPhotos,
  computeCompletedStageDateRange,
  extractStageCompletionData,
  filterStageCompletionRecordsByDate,
  isCompletedStage,
  validateStageCompletionReadiness,
} from "./stageCompletion";

describe("stageCompletion helpers", () => {
  it("associates stage completion evidence with completion records and excludes them from siteProgressPhotos", () => {
    const siteData = {
      history: [
        {
          id: "sub-1",
          projectStageId: "stage-1",
          projectSubStageId: null,
          stageName: "Foundation",
          status: "AWAITING_APPROVAL",
          actualCompletionDate: "2026-11-12",
          remarks: "Ready for inspection",
          submittedAt: "2026-11-12 04:30:00",
          submittedBy: "Ramesh Kumar",
        },
        {
          id: "sub-2",
          projectStageId: "stage-1",
          projectSubStageId: "substage-1",
          stageName: "Foundation",
          subStageName: "Footing Concrete",
          status: "APPROVED",
          actualCompletionDate: "2026-11-08",
          remarks: "Approved earlier",
          submittedAt: "2026-11-08 10:00:00",
          submittedBy: "Suresh",
          reviewedAt: "2026-11-09 09:00:00",
          reviewedBy: "Admin Engineer",
          reviewRemarks: "Looks solid",
        },
      ],
      evidence: [
        {
          id: "ev-1",
          submissionId: "sub-1",
          projectStageId: "stage-1",
          fileName: "completion-proof.jpg",
          createdAt: "2026-11-12 04:30:00",
        },
        {
          id: "ev-2",
          submissionId: "sub-2",
          projectStageId: "stage-1",
          projectSubStageId: "substage-1",
          fileName: "footing.jpg",
          createdAt: "2026-11-08 10:00:00",
        },
      ],
      photos: [
        {
          id: "ev-1",
          projectStageId: "stage-1",
          submissionId: "sub-1",
          fileName: "completion-proof.jpg",
          createdAt: "2026-11-12 04:30:00",
        },
        {
          id: "prog-linked",
          projectStageId: "stage-1",
          submissionId: "sub-1",
          progressUpdateId: "upd-1",
          fileName: "attached-existing.jpg",
          createdAt: "2026-11-11 08:00:00",
        },
        {
          id: "prog-standalone",
          projectStageId: "stage-1",
          submissionId: null,
          progressUpdateId: "upd-2",
          fileName: "daily-site.jpg",
          createdAt: "2026-11-12 03:00:00",
        },
      ],
    };

    const { completionRecords, siteProgressPhotos } = extractStageCompletionData(
      siteData,
      "stage-1",
      [{ id: "substage-1" }],
      "https://api.example.test",
    );

    expect(completionRecords).toHaveLength(2);
    const [first, second] = completionRecords;
    expect(first?.id).toBe("sub-1");
    expect(first?.status).toBe("AWAITING_APPROVAL");
    expect(first?.submittedBy).toBe("Ramesh Kumar");
    expect(first?.photos.map((p) => p.id)).toEqual(["ev-1", "prog-linked"]);
    expect(first?.photos[0]?.url).toBe("https://api.example.test/api/site/stage-evidence/ev-1");
    expect(first?.photos[1]?.url).toBe("https://api.example.test/api/site/stage-photos/prog-linked");

    expect(second?.id).toBe("sub-2");
    expect(second?.subStageName).toBe("Footing Concrete");
    expect(second?.reviewedBy).toBe("Admin Engineer");
    expect(second?.photos.map((p) => p.id)).toEqual(["ev-2"]);

    expect(siteProgressPhotos.map((p) => p.id)).toEqual(["prog-standalone"]);
  });

  it("filters historical stage completion records inclusively by From/To dates", () => {
    const { completionRecords } = extractStageCompletionData(
      {
        history: [
          {
            id: "sub-old",
            projectStageId: "stage-1",
            status: "APPROVED",
            actualCompletionDate: "2026-11-05",
            submittedAt: "2026-11-05 11:00:00",
            submittedBy: "Worker A",
          },
          {
            id: "sub-late-utc",
            projectStageId: "stage-1",
            status: "AWAITING_APPROVAL",
            actualCompletionDate: "2026-11-12",
            submittedAt: "2026-11-11 20:00:00",
            submittedBy: "Worker B",
          },
        ],
        evidence: [],
        photos: [],
      },
      "stage-1",
    );

    const nov5 = filterStageCompletionRecordsByDate(completionRecords, "2026-11-05", "2026-11-05");
    expect(nov5.map((r) => r.id)).toEqual(["sub-old"]);

    const nov12 = filterStageCompletionRecordsByDate(completionRecords, "2026-11-12", "2026-11-12");
    expect(nov12.map((r) => r.id)).toEqual(["sub-late-utc"]);

    const fullRange = filterStageCompletionRecordsByDate(completionRecords, "2026-11-01", "2026-11-12");
    expect(fullRange).toHaveLength(2);
  });

  it("identifies completed stages and auto-computes full historical range including completion records", () => {
    expect(isCompletedStage({ status: "COMPLETED" })).toBe(true);
    expect(isCompletedStage({ status: "ACTIVE", displayStatus: "COMPLETED" })).toBe(true);
    expect(isCompletedStage({ status: "ACTIVE", completedAt: "2026-11-09 10:00:00" })).toBe(true);
    expect(isCompletedStage({ status: "ACTIVE", displayStatus: "IN_PROGRESS" })).toBe(false);

    const range = computeCompletedStageDateRange({
      stage: {
        id: "st-1",
        createdAt: "2026-10-01 06:00:00",
        completedAt: "2026-11-09 12:00:00",
      },
      tasks: [
        {
          id: "t-1",
          originalAssignedDate: "2026-10-05",
          dueDate: "2026-10-05",
          createdAt: "2026-10-05 09:00:00",
          completedAt: "2026-10-08 16:00:00",
        },
        {
          id: "t-2",
          dueDate: "2026-10-20",
          createdAt: "2026-10-20 08:00:00",
        },
      ],
      dailyUpdates: [
        {
          id: "u-1",
          submissionDate: "2026-10-12",
          createdAt: "2026-10-12 10:00:00",
        },
      ],
      completionRecords: [
        {
          id: "sub-1",
          projectStageId: "st-1",
          status: "APPROVED",
          actualCompletionDate: "2026-11-08",
          submittedAt: "2026-11-08 18:00:00",
          reviewedAt: "2026-11-10 05:00:00",
          photos: [],
        },
      ],
      fallbackDate: "2026-11-12",
    });

    // From = earliest task work date (2026-10-05), To = latest recorded/review date (2026-11-10 > 2026-11-09 completion)
    expect(range).toEqual({
      fromDate: "2026-10-05",
      toDate: "2026-11-10",
    });
  });

  it("handles completed stages with no tasks using stage start/completion dates and safe fallback", () => {
    const withStageDates = computeCompletedStageDateRange({
      stage: {
        id: "st-empty",
        createdAt: "2026-10-14 07:00:00",
        completedAt: "2026-10-28 11:00:00",
      },
      tasks: [],
      dailyUpdates: [],
      completionRecords: [],
      fallbackDate: "2026-11-12",
    });

    expect(withStageDates).toEqual({
      fromDate: "2026-10-14",
      toDate: "2026-10-28",
    });

    const missingDatesFallback = computeCompletedStageDateRange({
      stage: { id: "st-nodates" },
      tasks: [],
      dailyUpdates: [],
      completionRecords: [],
      fallbackDate: "2026-11-12",
    });

    expect(missingDatesFallback).toEqual({
      fromDate: "2026-11-12",
      toDate: "2026-11-12",
    });
  });

  it("builds timezone-safe calendar grids and formatted date labels", () => {
    expect(formatRangeDisplayDate("2026-11-09")).toBe("09 Nov 2026");
    expect(shiftCalendarMonth(2026, 0, -1)).toEqual({ year: 2025, month: 11 });
    expect(shiftCalendarMonth(2026, 11, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftIsoDate("2026-11-01", -1)).toBe("2026-10-31");
    expect(shiftIsoDate("2026-11-30", 1)).toBe("2026-12-01");

    const novGrid = buildCalendarMonthGrid(2026, 10); // Nov 2026 (Nov 1 is Sunday)
    expect(novGrid).toHaveLength(42);
    expect(novGrid[0]).toEqual({
      isoDate: "2026-11-01",
      dayOfMonth: 1,
      inCurrentMonth: true,
    });
    expect(novGrid[29]).toEqual({
      isoDate: "2026-11-30",
      dayOfMonth: 30,
      inCurrentMonth: true,
    });
  });

  it("collects and deduplicates task photos across direct task photos and linked daily updates", () => {
    const photos = collectTaskPhotos(
      [
        { id: "p-1", fileName: "slab-1.jpg" },
        { id: "p-2", fileName: "slab-2.jpg" },
      ],
      [
        {
          id: "upd-1",
          createdAt: "2026-11-10 09:00:00",
          photos: [
            { id: "p-2", fileName: "slab-2.jpg" },
            { id: "p-3", fileName: "slab-3.jpg" },
          ],
        },
      ],
      "http://localhost:8787",
    );

      expect(photos.map(({ id, fileName, url, createdAt }) => ({ id, fileName, url, createdAt }))).toEqual([
        {
          id: "p-1",
          fileName: "slab-1.jpg",
          url: "http://localhost:8787/api/tasks/photos/p-1",
          createdAt: null,
        },
        {
          id: "p-2",
          fileName: "slab-2.jpg",
          url: "http://localhost:8787/api/tasks/photos/p-2",
          createdAt: null,
        },
        {
          id: "p-3",
          fileName: "slab-3.jpg",
          url: "http://localhost:8787/api/tasks/photos/p-3",
          createdAt: "2026-11-10 09:00:00",
        },
      ]);
  });

  it("preserves per-photo description and employee attribution without mixing updates", () => {
    const photos = collectTaskPhotos(
      [],
      [
        {
          id: "upd-tony",
          employeeName: "Tony",
          submissionDate: "2026-11-12",
          remarks: "First-floor cleaning completed.",
          photos: [{ id: "p-tony", fileName: "tony.jpg" }],
        },
        {
          id: "upd-faiyaz",
          employeeName: "Faiyaz",
          submissionDate: "2026-11-12",
          remarks: "Second-floor cleaning work in progress.",
          photos: [{ id: "p-faiyaz", fileName: "faiyaz.jpg" }],
        },
        {
          id: "upd-empty",
          employeeName: "Tony",
          submissionDate: "2026-11-12",
          remarks: "",
          photos: [{ id: "p-empty", fileName: "empty.jpg" }],
        },
      ],
      "http://localhost:8787",
    );

    expect(photos).toEqual([
      {
        id: "p-tony",
        fileName: "tony.jpg",
        url: "http://localhost:8787/api/tasks/photos/p-tony",
        createdAt: "2026-11-12",
        employeeName: "Tony",
        submissionDate: "2026-11-12",
        description: "First-floor cleaning completed.",
      },
      {
        id: "p-faiyaz",
        fileName: "faiyaz.jpg",
        url: "http://localhost:8787/api/tasks/photos/p-faiyaz",
        createdAt: "2026-11-12",
        employeeName: "Faiyaz",
        submissionDate: "2026-11-12",
        description: "Second-floor cleaning work in progress.",
      },
      {
        id: "p-empty",
        fileName: "empty.jpg",
        url: "http://localhost:8787/api/tasks/photos/p-empty",
        createdAt: "2026-11-12",
        employeeName: "Tony",
        submissionDate: "2026-11-12",
        description: null,
      },
    ]);
  });

  it("validates stage completion readiness: disables when tasks are incomplete and enables when completed", () => {
    // 1. Incomplete regular task -> blocked with clear message
    const withIncomplete = validateStageCompletionReadiness(
      { status: "ACTIVE", displayStatus: "IN_PROGRESS" },
      [
        { status: "COMPLETED", isDailyUpdateTask: false },
        { status: "IN_PROGRESS", isDailyUpdateTask: false },
      ],
    );
    expect(withIncomplete.canRequest).toBe(false);
    expect(withIncomplete.hasIncompleteTasks).toBe(true);
    expect(withIncomplete.message).toBe(
      "Complete all pending tasks before requesting stage completion.",
    );

    // 2. All regular tasks completed -> allowed immediately
    const withAllCompleted = validateStageCompletionReadiness(
      { status: "ACTIVE", displayStatus: "IN_PROGRESS" },
      [
        { status: "COMPLETED", isDailyUpdateTask: false },
        { status: "COMPLETED", isDailyUpdateTask: false },
      ],
    );
    expect(withAllCompleted.canRequest).toBe(true);
    expect(withAllCompleted.hasIncompleteTasks).toBe(false);
    expect(withAllCompleted.message).toBeUndefined();

    // 3. Stage is Not Started / Locked -> disabled
    const lockedStage = validateStageCompletionReadiness(
      { status: "LOCKED", displayStatus: "NOT_STARTED" },
      [],
    );
    expect(lockedStage.canRequest).toBe(false);
    expect(lockedStage.hasIncompleteTasks).toBe(false);

    // 4. Daily update tasks do not block stage completion
    const withDailyUpdatesOnly = validateStageCompletionReadiness(
      { status: "ACTIVE", displayStatus: "IN_PROGRESS" },
      [
        { status: "COMPLETED", isDailyUpdateTask: true },
      ],
    );
    expect(withDailyUpdatesOnly.canRequest).toBe(true);
    expect(withDailyUpdatesOnly.hasIncompleteTasks).toBe(false);
  });
});
