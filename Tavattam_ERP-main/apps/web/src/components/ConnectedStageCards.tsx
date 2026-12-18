import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "../lib/utils";

export type StageStatusKey = "COMPLETED" | "IN_PROGRESS" | "NOT_STARTED";

export function getStageApprovalStatusLabel(stage: any): "Pending Admin Approval" | "Pending Client Approval" | "Pending Redo Review" | null {
  const workflowStatus =
    stage.pendingCompletionSubmission?.status ||
    (stage.status === "AWAITING_CLIENT_APPROVAL" || stage.status === "AWAITING_ADMIN_APPROVAL" || stage.status === "AWAITING_APPROVAL"
      ? stage.status
      : stage.displayStatus);

  if (workflowStatus === "AWAITING_CLIENT_APPROVAL") return "Pending Client Approval";
  if (workflowStatus === "PENDING_REDO_REVIEW") return "Pending Redo Review";
  if (workflowStatus === "AWAITING_ADMIN_APPROVAL" || workflowStatus === "AWAITING_APPROVAL") return "Pending Admin Approval";
  return null;
}

export function getStageApprovalBadgeValue(stage: any): "PENDING_ADMIN_APPROVAL" | "PENDING_CLIENT_APPROVAL" | "PENDING_REDO_REVIEW" | null {
  const label = getStageApprovalStatusLabel(stage);
  return label === "Pending Client Approval"
    ? "PENDING_CLIENT_APPROVAL"
    : label === "Pending Redo Review"
      ? "PENDING_REDO_REVIEW"
    : label === "Pending Admin Approval"
      ? "PENDING_ADMIN_APPROVAL"
      : null;
}

export function getStageStatusKey(stage: any): StageStatusKey {
  if (
    stage.status === "COMPLETED" ||
    stage.displayStatus === "COMPLETED" ||
    Boolean(stage.completedAt || stage.completed_at)
  ) {
    return "COMPLETED";
  }

  const hasSubStageProgress =
    Array.isArray(stage.subStages) &&
    stage.subStages.some(
      (s: any) =>
        s.status === "COMPLETED" ||
        s.status === "IN_PROGRESS" ||
        Boolean(s.completedAt || s.completed_at)
    );
  const hasAssignedTasks =
    typeof stage.taskCount === "number"
      ? stage.taskCount > 0
      : typeof stage.totalTasksCount === "number"
        ? stage.totalTasksCount > 0
        : true;

  if (
    (stage.status === "IN_PROGRESS" && hasAssignedTasks) ||
    (stage.status === "ACTIVE" && hasAssignedTasks) ||
    stage.displayStatus === "IN_PROGRESS" ||
    (typeof stage.progressPercent === "number" && stage.progressPercent > 0) ||
    (typeof stage.completedTasksCount === "number" && stage.completedTasksCount > 0) ||
    hasSubStageProgress
  ) {
    return "IN_PROGRESS";
  }

  return "NOT_STARTED";
}

export interface StageCardItem {
  id: string;
  sequence?: number;
  name?: string;
  stageName?: string;
  name_snapshot?: string;
  nameSnapshot?: string;
  status: string;
  displayStatus?: string;
  completedAt?: string | null;
  completed_at?: string | null;
  subStages?: any[];
  photoCount?: number;
  description?: string;
  departmentName?: string;
  [key: string]: any;
}

export interface ConnectedStageCardsProps {
  stages: any[];
  projectId?: string;
  projectName?: string;
  selectedStageId?: string | null;
  onSelectStage?: (stage: any) => void;
  onOpenGallery?: (stage: any) => void;
  canReviewRequests?: boolean;
  onReviewRequest?: (stage: any) => void;
  isReviewModalOpen?: boolean;
  renderExpandedPanel?: (stage: any) => React.ReactNode;
  compact?: boolean;
  className?: string;
  showConnectors?: boolean;
  groupByDepartment?: boolean;
  preferredDepartmentName?: string | null;
  clientApprovalAnimationOnly?: boolean;
  clientApprovalInteractionOnly?: boolean;
  neutralCards?: boolean;
}

export function ConnectedStageCards({
  stages,
  projectId = "",
  projectName = "",
  selectedStageId = null,
  onSelectStage,
  onOpenGallery,
  canReviewRequests = false,
  onReviewRequest,
  isReviewModalOpen = false,
  renderExpandedPanel,
  compact = false,
  className,
  showConnectors = true,
  groupByDepartment = false,
  preferredDepartmentName = null,
  clientApprovalAnimationOnly = false,
  clientApprovalInteractionOnly = false,
  neutralCards = false,
}: ConnectedStageCardsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState<number>(3);
  const uniqueId = useId().replace(/:/g, "_");

  // Determine responsive column count based on actual container width
  useEffect(() => {
    const update = () => {
      if (!containerRef.current) return;
      const width = containerRef.current.offsetWidth;
      if (width < 600) {
        setCols(1);
      } else if (width < 900) {
        setCols(2);
      } else {
        setCols(3);
      }
    };

    update();
    window.addEventListener("resize", update);

    let ro: ResizeObserver | null = null;
    if (containerRef.current && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => update());
      ro.observe(containerRef.current);
    }

    return () => {
      window.removeEventListener("resize", update);
      ro?.disconnect();
    };
  }, []);

  // Split stages into rows based on current column count
  const rows = useMemo(() => {
    const sorted = stages.slice().sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    const result: StageCardItem[][] = [];
    for (let i = 0; i < sorted.length; i += cols) {
      result.push(sorted.slice(i, i + cols));
    }
    return result;
  }, [stages, cols]);

  if (!stages || stages.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[#E5EAF2] bg-[#F8FAFC]/60 py-4 px-3 text-center">
        <span className="text-xs text-[#8F9CAE]">No assigned construction stages</span>
      </div>
    );
  }

  if (groupByDepartment) {
    const grouped = stages
      .slice()
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
      .reduce<Array<{ name: string; stages: any[] }>>((sections, stage) => {
        const departmentName = stage.departmentName || "General";
        let section = sections.find((item) => item.name === departmentName);
        if (!section) {
          section = { name: departmentName, stages: [] };
          sections.push(section);
        }
        section.stages.push(stage);
        return sections;
      }, []);
    if (preferredDepartmentName) {
      const preferred = preferredDepartmentName.trim().toLocaleLowerCase();
      grouped.sort((left, right) => {
        const leftPreferred = left.name.trim().toLocaleLowerCase() === preferred;
        const rightPreferred = right.name.trim().toLocaleLowerCase() === preferred;
        return leftPreferred === rightPreferred ? 0 : leftPreferred ? -1 : 1;
      });
    }

    return (
      <div className={cn("w-full space-y-7", className)}>
        {grouped.map((section) => (
          <section key={section.name} className="space-y-3">
            <h3 className="text-sm font-medium text-stone-800">{section.name}</h3>
            <ConnectedStageCards
              stages={section.stages}
              projectId={projectId}
              projectName={projectName}
              selectedStageId={selectedStageId}
              onSelectStage={onSelectStage}
              onOpenGallery={onOpenGallery}
              canReviewRequests={canReviewRequests}
              onReviewRequest={onReviewRequest}
              isReviewModalOpen={isReviewModalOpen}
              renderExpandedPanel={renderExpandedPanel}
              compact={compact}
              showConnectors={showConnectors}
              clientApprovalAnimationOnly={clientApprovalAnimationOnly}
              clientApprovalInteractionOnly={clientApprovalInteractionOnly}
              neutralCards={neutralCards}
            />
          </section>
        ))}
      </div>
    );
  }

  return (
    <div ref={containerRef} className={cn("w-full space-y-4", className)}>
      {rows.map((rowItems, rowIndex) => {
        const isLastRow = rowIndex === rows.length - 1;
        // Check if selected stage is in this row
        const selectedStageInThisRow = rowItems.find(
          (s) => s.id === selectedStageId &&
            (!clientApprovalInteractionOnly || getStageApprovalStatusLabel(s) === "Pending Client Approval"),
        );

        // Connector coordinates for moving to next row:
        // Last card in this row: column index (rowItems.length - 1)
        const lastColIndex = rowItems.length - 1;
        const startXPercent = ((lastColIndex + 0.5) / cols) * 100;
        const endXPercent = (0.5 / cols) * 100;

        return (
          <React.Fragment key={`stage-row-${rowIndex}`}>
            {/* The Stage Cards Row */}
            <div
              className={cn(
                "grid gap-4 items-stretch",
                cols === 1 && "grid-cols-1",
                cols === 2 && "grid-cols-2",
                cols === 3 && "grid-cols-3"
              )}
            >
              {rowItems.map((st, colIndex) => {
                const statusKey = getStageStatusKey(st);
                const isCompleted = statusKey === "COMPLETED";
                const isRejected =
                  st.status === "REJECTED" ||
                  st.displayStatus === "REJECTED" ||
                  st.status === "REWORK" ||
                  st.displayStatus === "REWORK";
                const isAwaitingApproval =
                  clientApprovalAnimationOnly ? st.status === "AWAITING_CLIENT_APPROVAL" : !isCompleted &&
                  Boolean(
                    st.status === "AWAITING_APPROVAL" ||
                    st.status === "AWAITING_ADMIN_APPROVAL" ||
                    st.status === "AWAITING_CLIENT_APPROVAL" ||
                    st.hasPendingCompletionRequest ||
                      st.displayStatus === "AWAITING_APPROVAL" ||
                      st.displayStatus === "AWAITING_ADMIN_APPROVAL" ||
                      st.displayStatus === "AWAITING_CLIENT_APPROVAL" ||
                      st.pendingCompletionSubmission,
                  );
                const approvalStatusLabel = clientApprovalAnimationOnly
                  ? isAwaitingApproval ? "Awaiting Your Approval" : null
                  : getStageApprovalStatusLabel(st);
                const isAwaitingClientApproval = clientApprovalAnimationOnly ? isAwaitingApproval : approvalStatusLabel === "Pending Client Approval";
                const isPendingRedoReview = approvalStatusLabel === "Pending Redo Review";
                const redoBadgeLabel = clientApprovalAnimationOnly ? null : isPendingRedoReview
                  ? "Redo Requested"
                  : ["REDO_REQUIRED", "RETURNED"].includes(st.latestCompletionSubmissionStatus)
                    ? "Redo"
                    : null;
                const isInteractive = !clientApprovalInteractionOnly || isAwaitingClientApproval;
                const isSelected = isInteractive && selectedStageId === st.id;
                const isReviewable = isAwaitingApproval && canReviewRequests && Boolean(onReviewRequest);
                const isInProgress = statusKey === "IN_PROGRESS" && !isAwaitingApproval && !isRejected;
                const isNotStarted = statusKey === "NOT_STARTED" && !isAwaitingApproval;
                const stageName =
                  st.name || st.stageName || st.name_snapshot || st.nameSnapshot || "Unnamed Stage";
                const hasNextInSameRow = colIndex < rowItems.length - 1;

                return (
                  <div key={st.id} className="relative flex flex-col">
                    <div
                      id={`stage-card-${st.id}`}
                      role={isInteractive ? "button" : undefined}
                      tabIndex={isInteractive ? 0 : undefined}
                      aria-expanded={isInteractive ? isSelected : undefined}
                      aria-label={`Stage ${st.sequence}: ${stageName}`}
                      onClick={() => {
                        if (!isInteractive) return;
                        if (isReviewable) {
                          onReviewRequest?.(st);
                        } else {
                          onSelectStage?.(st);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (!isInteractive) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          if (isReviewable) {
                            onReviewRequest?.(st);
                          } else {
                            onSelectStage?.(st);
                          }
                        }
                      }}
                      className={cn(
                        "group relative flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all select-none w-full h-full min-h-[118px]",
                        isInteractive && "cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#345CF4] hover:-translate-y-0.5 hover:shadow-xs",
                        !isInteractive && "cursor-default",
                        (clientApprovalAnimationOnly ? isAwaitingClientApproval : isAwaitingApproval) &&
                          !isReviewModalOpen && "animate-pending-stage-bounce",
                        compact && "p-2.5 min-h-[96px]",
                        neutralCards
                          ? "border-[#E5EAF2] bg-white shadow-none hover:border-[#345CF4]/40 hover:bg-white"
                          : isCompleted
                          ? "border-emerald-300 bg-emerald-50/60 shadow-[0_0_16px_rgba(16,185,129,0.14)] hover:border-emerald-400 hover:bg-emerald-50/80"
                          : isAwaitingClientApproval
                          ? "border-sky-400 bg-sky-50/80 shadow-[0_0_16px_rgba(14,165,233,0.16)] hover:border-sky-500 hover:bg-sky-100/70"
                          : isPendingRedoReview
                          ? "border-rose-300 bg-rose-50/80 shadow-[0_0_16px_rgba(244,63,94,0.14)] hover:border-rose-400 hover:bg-rose-100/70"
                          : isAwaitingApproval
                          ? "border-purple-300 bg-purple-50/70 shadow-[0_0_16px_rgba(168,85,247,0.14)] hover:border-purple-400 hover:bg-purple-50"
                          : isRejected
                          ? "border-orange-300 bg-orange-50/70 shadow-[0_0_16px_rgba(249,115,22,0.14)] hover:border-orange-400 hover:bg-orange-50"
                          : isInProgress
                          ? "border-amber-300 bg-amber-50/70 shadow-[0_0_16px_rgba(245,158,11,0.15)] hover:border-amber-400 hover:bg-amber-50"
                          : "border-red-200 bg-red-50/60 shadow-[0_0_16px_rgba(239,68,68,0.12)] hover:border-red-300 hover:bg-red-50/80",
                        isSelected && "ring-2 ring-[#345CF4]/30 ring-offset-1"
                      )}
                    >
                      {/* Top row: Stage number */}
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className={cn(
                            "text-[11px] font-bold px-2 py-0.5 rounded-md uppercase tracking-wider",
                            compact && "text-[10px] px-1.5 py-0.2",
                            isCompleted
                              ? "bg-emerald-100 text-emerald-800"
                              : isAwaitingClientApproval
                              ? "bg-sky-100 text-sky-800"
                              : isPendingRedoReview
                              ? "bg-rose-100 text-rose-800"
                              : isAwaitingApproval
                              ? "bg-purple-100 text-purple-800"
                              : isRejected
                              ? "bg-orange-100 text-orange-800"
                              : isInProgress
                              ? "bg-amber-100 text-amber-800"
                              : "bg-red-100 text-red-700"
                          )}
                        >
                          Stage {st.sequence}
                        </span>
                        <div className="flex min-w-0 shrink-0 items-center gap-1.5">
                          {redoBadgeLabel && (
                            <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-rose-300 bg-rose-100 px-2 text-[9px] font-bold uppercase leading-none tracking-tight text-rose-700">
                              {redoBadgeLabel}
                            </span>
                          )}
                          {(!clientApprovalAnimationOnly || st.workingDaysCount != null) && (
                            <span className="shrink-0 whitespace-nowrap font-semibold leading-none text-stone-500" style={{ fontSize: "12px" }}>
                              Day {st.workingDaysCount ?? 0}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Stage Name */}
                      <div className="my-1.5">
                        <h4
                          className={cn(
                            "text-xs sm:text-sm font-bold leading-snug line-clamp-2 break-words transition-colors",
                            compact && "text-xs",
                            isCompleted
                              ? "text-emerald-950 group-hover:text-emerald-800"
                              : isAwaitingClientApproval
                              ? "text-sky-950 group-hover:text-sky-800"
                              : isPendingRedoReview
                              ? "text-rose-950 group-hover:text-rose-800"
                              : isAwaitingApproval
                              ? "text-purple-950 group-hover:text-purple-800"
                              : isRejected
                              ? "text-orange-900"
                              : isInProgress
                              ? "text-amber-950 group-hover:text-amber-800"
                              : "text-stone-900 group-hover:text-[#345CF4]"
                          )}
                          title={stageName}
                        >
                          {stageName}
                        </h4>
                      </div>

                      {/* Status Indicator Bar */}
                      <div className={cn("flex min-w-0 flex-nowrap items-center justify-between gap-2 border-t border-black/[0.04]", neutralCards && "mt-1 rounded-lg border-0 px-2 py-1", neutralCards && (isCompleted ? "bg-emerald-50" : isInProgress ? "bg-blue-50" : isRejected ? "bg-rose-50" : "bg-slate-50"))}>
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span
                            className={cn(
                              "h-1.5 w-1.5 rounded-full shrink-0",
                              isCompleted
                                ? "bg-emerald-500"
                                : isAwaitingClientApproval
                                ? "bg-sky-500"
                                : isPendingRedoReview
                                ? "bg-rose-500"
                                : isAwaitingApproval
                                ? "bg-purple-500"
                                : isRejected
                                ? "bg-orange-500"
                                : isInProgress
                                ? "bg-amber-500"
                                : "bg-red-500"
                            )}
                          />
                          <span
                            className={cn(
                              "text-[9px] font-bold uppercase tracking-tight leading-tight whitespace-nowrap",
                              isCompleted
                                ? "text-emerald-700"
                                : isAwaitingClientApproval
                                ? "text-sky-700"
                                : isPendingRedoReview
                                ? "text-rose-700"
                                : isAwaitingApproval
                                ? "text-purple-700"
                                : isRejected
                                ? "text-orange-700"
                                : isInProgress
                                ? "text-amber-700"
                                : "text-red-700"
                            )}
                          >
                            {isCompleted
                              ? "Completed"
                              : isAwaitingApproval
                              ? approvalStatusLabel || "Pending Admin Approval"
                              : isRejected
                              ? st.status === "REWORK" || st.displayStatus === "REWORK"
                                ? "Rework"
                                : "Rejected"
                              : isInProgress
                              ? "In Progress"
                              : "Not Started"}
                          </span>
                        </div>

                        {isReviewable ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onReviewRequest?.(st);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.stopPropagation();
                                onReviewRequest?.(st);
                              }
                            }}
                            className={cn("inline-flex h-6 min-w-[84px] shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full border px-2 text-[10px] font-medium leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1", isPendingRedoReview ? "border-rose-300 bg-rose-100 text-rose-700 hover:bg-rose-200 focus-visible:ring-rose-300" : "border-[#D8B4FE] bg-[#F3E8FF] text-[#9333EA] hover:border-[#C084FC] hover:bg-[#E9D5FF] focus-visible:ring-[#C084FC]")}
                          >
                            <span>{isPendingRedoReview ? "Review Redo Request" : "Review Request"}</span>
                          </button>
                        ) : (
                          st.subStages &&
                          st.subStages.length > 0 && (
                            <span className="text-[10px] font-medium text-stone-400 shrink-0">
                              {st.subStages.filter((s: any) => s.status === "COMPLETED" || s.completedAt).length}/
                              {st.subStages.length} tasks
                            </span>
                          )
                        )}
                      </div>
                    </div>

                    {/* Horizontal Connector to next card in the same row */}
                    {showConnectors && hasNextInSameRow && (
                      <div
                        className="hidden sm:flex absolute -right-4 top-1/2 -translate-y-1/2 w-4 items-center justify-center z-10 pointer-events-none"
                        aria-hidden="true"
                      >
                        <div className="h-[2px] w-full bg-slate-400 relative">
                          <div className="absolute -right-0.5 top-1/2 -translate-y-1/2 w-0 h-0 border-y-[4px] border-y-transparent border-l-[5px] border-l-slate-400" />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Expanded Stage Details Panel directly below the active row */}
            {selectedStageInThisRow && renderExpandedPanel && (
              <div className="w-full my-2 animate-in fade-in slide-in-from-top-2 duration-200">
                {renderExpandedPanel(selectedStageInThisRow)}
              </div>
            )}

            {/* Inter-Row Connector linking end of this row to start of next row */}
            {showConnectors && !isLastRow && (
              <div
                className="w-full h-8 my-1 relative pointer-events-none select-none"
                aria-hidden="true"
              >
                <svg className="w-full h-full overflow-visible" preserveAspectRatio="none">
                  <defs>
                    <marker
                      id={`stage-arrow-down-${uniqueId}-${rowIndex}`}
                      viewBox="0 0 10 10"
                      refX="5"
                      refY="7"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 0 L 10 0 L 5 8 z" fill="#94A3B8" />
                    </marker>
                  </defs>
                  {cols === 1 ? (
                    // On mobile (1 col), straight vertical down arrow
                    <path
                      d="M 50% 0 L 50% 26"
                      fill="none"
                      stroke="#94A3B8"
                      strokeWidth="2"
                      markerEnd={`url(#stage-arrow-down-${uniqueId}-${rowIndex})`}
                    />
                  ) : (
                    // On multi-column (2 or 3 cols), drops from last card, travels left, points down into first card of next row
                    <path
                      d={`M ${startXPercent}% 0 L ${startXPercent}% 14 L ${endXPercent}% 14 L ${endXPercent}% 26`}
                      fill="none"
                      stroke="#94A3B8"
                      strokeWidth="2"
                      markerEnd={`url(#stage-arrow-down-${uniqueId}-${rowIndex})`}
                    />
                  )}
                </svg>
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
