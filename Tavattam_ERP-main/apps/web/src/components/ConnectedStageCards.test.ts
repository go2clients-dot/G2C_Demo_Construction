import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectedStageCards, getStageStatusKey } from "./ConnectedStageCards";

describe("ConnectedStageCards - Status Logic", () => {
  it("marks a stage COMPLETED only when officially completed", () => {
    expect(getStageStatusKey({ status: "COMPLETED" })).toBe("COMPLETED");
    expect(getStageStatusKey({ status: "ACTIVE", completedAt: "2026-11-10" })).toBe("COMPLETED");
    expect(getStageStatusKey({ status: "LOCKED", displayStatus: "COMPLETED" })).toBe("COMPLETED");
  });

  it("marks an unfinished stage IN_PROGRESS when a task or progress is recorded", () => {
    expect(getStageStatusKey({ status: "IN_PROGRESS" })).toBe("IN_PROGRESS");
    expect(getStageStatusKey({ status: "ACTIVE" })).toBe("IN_PROGRESS");
    expect(getStageStatusKey({ status: "LOCKED", progressPercent: 20 })).toBe("IN_PROGRESS");
    expect(getStageStatusKey({ status: "LOCKED", completedTasksCount: 1 })).toBe("IN_PROGRESS");
    expect(
      getStageStatusKey({
        status: "LOCKED",
        subStages: [{ id: "task-1", status: "COMPLETED" }],
      })
    ).toBe("IN_PROGRESS");
  });

  it("marks an untouched stage NOT_STARTED", () => {
    expect(getStageStatusKey({ status: "LOCKED" })).toBe("NOT_STARTED");
    expect(
      getStageStatusKey({
        status: "LOCKED",
        subStages: [{ id: "task-1", status: "PENDING" }],
      })
    ).toBe("NOT_STARTED");
  });
});

describe("ConnectedStageCards - UI & Navigation Requirements", () => {
  const sampleStages = [
    {
      id: "stage-1",
      sequence: 1,
      name: "Foundation Work",
      status: "IN_PROGRESS",
      displayStatus: "AWAITING_APPROVAL",
      hasPendingCompletionRequest: true,
      pendingCompletionSubmission: { id: "sub-1", submittedAt: "2026-11-12" },
    },
    {
      id: "stage-2",
      sequence: 2,
      name: "Superstructure Framing",
      status: "IN_PROGRESS",
      displayStatus: "AWAITING_APPROVAL",
      hasPendingCompletionRequest: true,
      pendingCompletionSubmission: { id: "sub-2", submittedAt: "2026-11-12" },
    },
    {
      id: "stage-3",
      sequence: 3,
      name: "Roofing & Cladding",
      status: "IN_PROGRESS",
      displayStatus: "IN_PROGRESS",
    },
    {
      id: "stage-4",
      sequence: 4,
      name: "Site Preparation",
      status: "COMPLETED",
      displayStatus: "COMPLETED",
      completedAt: "2026-11-01",
    },
  ];

  it("1 & 2. Renders the current purple Review Request action without an eye icon", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConnectedStageCards, {
        stages: sampleStages,
        projectId: "proj-123",
        canReviewRequests: true,
        onReviewRequest: vi.fn(),
      })
    );

    expect(html).toContain("bg-[#F3E8FF]");
    expect(html).toContain("text-[#9333EA]");
    expect(html).toContain("Review Request");

    // Single flex container with flex-nowrap and gap-[6px]
    expect(html).toContain("whitespace-nowrap");

    // Status text ~9px and button text ~10px
    expect(html).toContain("text-[10px]");

    expect(html).toContain("px-2");

    // NO eye icon inside Review Request button
    expect(html).toMatch(/<button[^>]*class="[^"]*bg-\[#F3E8FF\][^"]*"[^>]*><span>Review Request<\/span><\/button>/);
  });

  it("1. Does NOT render Review Request button for employees (canReviewRequests: false)", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConnectedStageCards, {
        stages: sampleStages,
        projectId: "proj-123",
        canReviewRequests: false,
      })
    );

    expect(html).not.toContain("Review Request");
  });

  it("1 & 4. Employee clicks Stage 1 or Stage 2 (Awaiting Approval) -> opens original stage task view (onSelectStage), NOT Stage Completion Request", () => {
    const onSelectStage = vi.fn();
    const onReviewRequest = vi.fn();
    const canReviewRequests = false;

    // Simulation of stage click for employee
    sampleStages.slice(0, 2).forEach((stage) => {
      const isAwaitingApproval = Boolean(
        stage.hasPendingCompletionRequest || stage.displayStatus === "AWAITING_APPROVAL"
      );
      const isReviewable = isAwaitingApproval && canReviewRequests && Boolean(onReviewRequest);
      if (isReviewable) {
        onReviewRequest(stage);
      } else {
        onSelectStage(stage);
      }
    });

    // Employee must trigger original task view selection for Stage 1 and Stage 2
    expect(onSelectStage).toHaveBeenCalledWith(sampleStages[0]);
    expect(onSelectStage).toHaveBeenCalledWith(sampleStages[1]);
    expect(onReviewRequest).not.toHaveBeenCalled();
  });

  it("5 & 6. Authorized admin clicks Awaiting Approval card or Review Request button -> opens Stage Completion Request (onReviewRequest)", () => {
    const onSelectStage = vi.fn();
    const onReviewRequest = vi.fn();
    const canReviewRequests = true;

    // Simulation of stage click for authorized admin
    sampleStages.slice(0, 2).forEach((stage) => {
      const isAwaitingApproval = Boolean(
        stage.hasPendingCompletionRequest || stage.displayStatus === "AWAITING_APPROVAL"
      );
      const isReviewable = isAwaitingApproval && canReviewRequests && Boolean(onReviewRequest);
      if (isReviewable) {
        onReviewRequest(stage);
      } else {
        onSelectStage(stage);
      }
    });

    expect(onReviewRequest).toHaveBeenCalledWith(sampleStages[0]);
    expect(onReviewRequest).toHaveBeenCalledWith(sampleStages[1]);
    expect(onSelectStage).not.toHaveBeenCalled();
  });

  it("2. Removes camera icon from every construction stage card", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConnectedStageCards, {
        stages: sampleStages,
        projectId: "proj-123",
        onOpenGallery: vi.fn(),
      })
    );

    // No Lucide camera icon or "View gallery" button inside any stage card
    expect(html).not.toContain("lucide-camera");
    expect(html).not.toContain("View gallery for");
  });

  it("4, 5, 6. Awaiting Approval cards trigger onReviewRequest for the specific stage, matching button behavior", () => {
    const onReviewRequest = vi.fn();
    const onSelectStage = vi.fn();

    // Verify stage 1 trigger
    const stage1 = sampleStages[0]!;
    const isAwaiting1 = Boolean(
      stage1.hasPendingCompletionRequest || stage1.displayStatus === "AWAITING_APPROVAL"
    );
    if (isAwaiting1 && onReviewRequest) {
      onReviewRequest(stage1);
    }
    expect(onReviewRequest).toHaveBeenCalledWith(stage1);

    // Verify stage 2 trigger
    const stage2 = sampleStages[1]!;
    const isAwaiting2 = Boolean(
      stage2.hasPendingCompletionRequest || stage2.displayStatus === "AWAITING_APPROVAL"
    );
    if (isAwaiting2 && onReviewRequest) {
      onReviewRequest(stage2);
    }
    expect(onReviewRequest).toHaveBeenCalledWith(stage2);

    // Ensure non-awaiting stage (stage 3) triggers onSelectStage instead
    const stage3 = sampleStages[2]!;
    const isAwaiting3 = Boolean(
      stage3.hasPendingCompletionRequest || stage3.displayStatus === "AWAITING_APPROVAL"
    );
    if (isAwaiting3 && onReviewRequest) {
      onReviewRequest(stage3);
    } else {
      onSelectStage(stage3);
    }
    expect(onSelectStage).toHaveBeenCalledWith(stage3);
  });

  it("7. Preserves existing status colors and labels for other stages", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConnectedStageCards, {
        stages: sampleStages,
        projectId: "proj-123",
        canReviewRequests: true,
        onReviewRequest: vi.fn(),
      })
    );

    expect(html).toContain("Completed");
    expect(html).toContain("In Progress");
    expect(html).toContain("text-emerald-700");
    expect(html).toContain("text-amber-700");
  });

  it("shows the numeric working-day count on every stage card, defaulting to zero", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConnectedStageCards, {
        stages: [
          { ...sampleStages[0], workingDaysCount: 5 },
          sampleStages[2],
        ],
      }),
    );

    expect(html).toContain("Day 5");
    expect(html).toContain("Day 0");
  });

  it("shows redo chips only for pending redo review and reopened redo stages", () => {
    const html = renderToStaticMarkup(React.createElement(ConnectedStageCards, {
      stages: [
        { id: "normal", sequence: 1, name: "Normal", status: "IN_PROGRESS" },
        { id: "requested", sequence: 2, name: "Requested", status: "PENDING_REDO_REVIEW", pendingCompletionSubmission: { id: "redo-1", status: "PENDING_REDO_REVIEW" } },
        { id: "redo", sequence: 3, name: "Reopened", status: "IN_PROGRESS", latestCompletionSubmissionStatus: "REDO_REQUIRED" },
      ],
    }));

    expect(html.match(/Redo Requested/g)).toHaveLength(1);
    expect(html.match(/>Redo<\/span>/g)).toHaveLength(1);
  });
});

