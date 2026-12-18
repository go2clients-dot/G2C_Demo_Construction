import { toLocalIsoDate } from "./dates";

export interface StageCompletionPhoto {
  id: string;
  url: string;
  fileName: string;
  contentType?: string;
  createdAt?: string | null;
}

export interface StageCompletionRecord {
  id: string;
  projectStageId: string;
  projectSubStageId?: string | null;
  stageName?: string;
  subStageName?: string | null;
  status: string;
  actualCompletionDate?: string | null;
  remarks?: string | null;
  submittedAt?: string | null;
  submittedBy?: string | null;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  reviewRemarks?: string | null;
  returnReason?: string | null;
  photos: StageCompletionPhoto[];
}

/**
 * Separates stage completion submissions (and their evidence photos) from
 * standalone site progress photos returned by GET /api/site/stages/:projectId.
 */
export function extractStageCompletionData(
  siteData: { history?: any[]; evidence?: any[]; photos?: any[] } | null | undefined,
  stageId: string,
  subStages?: Array<{ id: string }>,
  apiBaseUrl = "",
): {
  completionRecords: StageCompletionRecord[];
  siteProgressPhotos: any[];
} {
  if (!siteData) {
    return { completionRecords: [], siteProgressPhotos: [] };
  }

  const subStageIds = new Set((subStages ?? []).map((s) => s.id));
  const belongsToStage = (row: any) =>
    row?.projectStageId === stageId ||
    Boolean(row?.projectSubStageId && subStageIds.has(row.projectSubStageId));

  const evidenceRows = (siteData.evidence ?? []).filter(belongsToStage);
  const evidenceIds = new Set<string>(evidenceRows.map((e: any) => String(e.id)));
  const photosBySubmission = new Map<string, StageCompletionPhoto[]>();

  const pushPhoto = (submissionId: string, photo: StageCompletionPhoto) => {
    const list = photosBySubmission.get(submissionId) ?? [];
    if (!list.some((existing) => existing.id === photo.id)) {
      list.push(photo);
      photosBySubmission.set(submissionId, list);
    }
  };

  for (const e of evidenceRows) {
    if (!e.submissionId) continue;
    pushPhoto(e.submissionId, {
      id: e.id,
      url: `${apiBaseUrl}/api/site/stage-evidence/${e.id}`,
      fileName: e.fileName || "Completion Evidence",
      contentType: e.contentType || undefined,
      createdAt: e.createdAt || e.submittedAt || null,
    });
  }

  // Stage progress photos linked to a completion submission (either newly uploaded or attached via existingPhotoIds)
  // belong to that completion record rather than the standalone Site Progress Photos grid.
  const allStagePhotos = (siteData.photos ?? []).filter(belongsToStage);
  const siteProgressPhotos: any[] = [];

  for (const p of allStagePhotos) {
    if (p.submissionId || evidenceIds.has(String(p.id))) {
      if (p.submissionId && !evidenceIds.has(String(p.id))) {
        pushPhoto(p.submissionId, {
          id: p.id,
          url: `${apiBaseUrl}/api/site/stage-photos/${p.id}`,
          fileName: p.fileName || "Completion Evidence",
          contentType: p.contentType || undefined,
          createdAt: p.createdAt || null,
        });
      }
    } else {
      siteProgressPhotos.push(p);
    }
  }

  const seenSubmissionIds = new Set<string>();
  const completionRecords: StageCompletionRecord[] = [];

  for (const h of siteData.history ?? []) {
    if (!belongsToStage(h) || seenSubmissionIds.has(h.id)) continue;
    seenSubmissionIds.add(h.id);
    completionRecords.push({
      id: h.id,
      projectStageId: h.projectStageId || stageId,
      projectSubStageId: h.projectSubStageId || null,
      stageName: h.stageName,
      subStageName: h.subStageName || null,
      status: h.status || "AWAITING_APPROVAL",
      actualCompletionDate: h.actualCompletionDate || null,
      remarks: h.remarks || null,
      submittedAt: h.submittedAt || null,
      submittedBy: h.submittedBy || null,
      reviewedAt: h.reviewedAt || null,
      reviewedBy: h.reviewedBy || null,
      reviewRemarks: h.reviewRemarks || null,
      returnReason: h.returnReason || null,
      photos: photosBySubmission.get(h.id) ?? [],
    });
  }

  // Fallback for any orphaned evidence whose submission row was omitted from history
  for (const e of evidenceRows) {
    if (!e.submissionId || seenSubmissionIds.has(e.submissionId)) continue;
    seenSubmissionIds.add(e.submissionId);
    completionRecords.push({
      id: e.submissionId,
      projectStageId: e.projectStageId || stageId,
      projectSubStageId: e.projectSubStageId || null,
      status: e.submissionStatus || "AWAITING_APPROVAL",
      actualCompletionDate: e.actualCompletionDate || null,
      remarks: e.submissionRemarks || null,
      submittedAt: e.submittedAt || e.createdAt || null,
      submittedBy: e.submittedByName || null,
      photos: photosBySubmission.get(e.submissionId) ?? [],
    });
  }

  completionRecords.sort((a, b) => {
    const tA = new Date(a.submittedAt || a.actualCompletionDate || 0).getTime();
    const tB = new Date(b.submittedAt || b.actualCompletionDate || 0).getTime();
    return tB - tA;
  });

  return { completionRecords, siteProgressPhotos };
}

/**
 * Filters stage completion records inclusively by [fromDate, toDate] using
 * either the reported completion date or submission date.
 */
export function filterStageCompletionRecordsByDate(
  records: StageCompletionRecord[],
  fromDate: string,
  toDate: string,
): StageCompletionRecord[] {
  return records.filter((record) => {
    const completionDay = toLocalIsoDate(record.actualCompletionDate);
    const submittedDay = toLocalIsoDate(record.submittedAt);
    const matchesCompletion = Boolean(
      completionDay && completionDay >= fromDate && completionDay <= toDate,
    );
    const matchesSubmitted = Boolean(
      submittedDay && submittedDay >= fromDate && submittedDay <= toDate,
    );
    return matchesCompletion || matchesSubmitted;
  });
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function pushValidDate(bucket: string[], raw?: string | null) {
  const normalized = toLocalIsoDate(raw);
  if (normalized && ISO_DATE_RE.test(normalized)) {
    bucket.push(normalized);
  }
}

export function isCompletedStage(
  stage:
    | {
        status?: string | null;
        displayStatus?: string | null;
        completedAt?: string | null;
        completed_at?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!stage) return false;
  return (
    stage.status === "COMPLETED" ||
    stage.displayStatus === "COMPLETED" ||
    Boolean(stage.completedAt || stage.completed_at)
  );
}

/**
 * Computes the historical [fromDate, toDate] range for a completed stage:
 * - From Date: earliest recorded task/completion work date for the stage (or stage start date if none).
 * - To Date: stage completion date, or the latest relevant recorded date if later.
 */
export function computeCompletedStageDateRange({
  stage,
  tasks = [],
  dailyUpdates = [],
  completionRecords = [],
  siteProgressPhotos = [],
  progressUpdates = [],
  siteStage,
  fallbackDate,
}: {
  stage: {
    id?: string;
    completedAt?: string | null;
    completed_at?: string | null;
    createdAt?: string | null;
    created_at?: string | null;
    startedAt?: string | null;
    startDate?: string | null;
    subStages?: Array<{ id: string; completedAt?: string | null; createdAt?: string | null }>;
  };
  tasks?: any[];
  dailyUpdates?: any[];
  completionRecords?: StageCompletionRecord[];
  siteProgressPhotos?: any[];
  progressUpdates?: any[];
  siteStage?: {
    completedAt?: string | null;
    createdAt?: string | null;
  } | null;
  fallbackDate: string;
}): { fromDate: string; toDate: string } {
  const safeFallback = ISO_DATE_RE.test(fallbackDate)
    ? fallbackDate
    : toLocalIsoDate(new Date().toISOString());
  const workDates: string[] = [];

  for (const t of tasks) {
    pushValidDate(workDates, t?.originalAssignedDate);
    pushValidDate(workDates, t?.dueDate);
    pushValidDate(workDates, t?.createdAt);
    pushValidDate(workDates, t?.completedAt);
    pushValidDate(workDates, t?.latestUpdate?.submissionDate);
    pushValidDate(workDates, t?.latestUpdate?.createdAt);
  }

  for (const u of dailyUpdates) {
    pushValidDate(workDates, u?.submissionDate);
    pushValidDate(workDates, u?.createdAt);
  }

  for (const r of completionRecords) {
    pushValidDate(workDates, r?.actualCompletionDate);
    pushValidDate(workDates, r?.submittedAt);
    pushValidDate(workDates, r?.reviewedAt);
  }

  const activityDates: string[] = [];
  for (const p of siteProgressPhotos) {
    pushValidDate(activityDates, p?.createdAt);
  }
  for (const u of progressUpdates) {
    pushValidDate(activityDates, u?.createdAt);
    pushValidDate(activityDates, u?.submittedAt);
  }

  const completionDates: string[] = [];
  pushValidDate(completionDates, stage?.completedAt);
  pushValidDate(completionDates, stage?.completed_at);
  pushValidDate(completionDates, siteStage?.completedAt);
  for (const sub of stage?.subStages ?? []) {
    pushValidDate(completionDates, sub?.completedAt);
  }

  const startDates: string[] = [];
  pushValidDate(startDates, stage?.startedAt);
  pushValidDate(startDates, stage?.startDate);
  pushValidDate(startDates, stage?.createdAt);
  pushValidDate(startDates, stage?.created_at);
  pushValidDate(startDates, siteStage?.createdAt);
  for (const sub of stage?.subStages ?? []) {
    pushValidDate(startDates, sub?.createdAt);
  }

  if (workDates.length > 0) {
    workDates.sort();
    const earliestWork = workDates[0]!;
    const allEndCandidates = [...workDates, ...completionDates, ...activityDates].sort();
    const latestRelevant = allEndCandidates[allEndCandidates.length - 1] ?? earliestWork;
    return {
      fromDate: earliestWork <= latestRelevant ? earliestWork : latestRelevant,
      toDate: latestRelevant,
    };
  }

  // Fallback for completed stages without task or completion request records
  const startCandidates = [...startDates, ...activityDates].sort();
  const endCandidates = [...completionDates, ...activityDates].sort();
  const rawFrom = startCandidates[0] ?? endCandidates[0] ?? safeFallback;
  const rawTo = endCandidates[endCandidates.length - 1] ?? rawFrom ?? safeFallback;

  return {
    fromDate: rawFrom <= rawTo ? rawFrom : rawTo,
    toDate: rawTo >= rawFrom ? rawTo : rawFrom,
  };
}

export interface TaskEvidencePhoto {
  id: string;
  fileName?: string;
  contentType?: string;
  url: string;
  createdAt?: string | null;
  employeeName?: string | null;
  submissionDate?: string | null;
  description?: string | null;
}

/**
 * Collects unique, display-ready photo items from task-level photos and linked daily updates.
 * Preserves existing photo IDs/URLs without duplicating records.
 */
export function collectTaskPhotos(
  rawPhotos: any[] | null | undefined,
  linkedUpdates: any[] | null | undefined,
  apiUrl = "",
): TaskEvidencePhoto[] {
  const seen = new Set<string>();
  const collected: TaskEvidencePhoto[] = [];

  const appendPhoto = (
    p: any,
    fallbackCreatedAt?: string | null,
    fallbackEmployeeName?: string | null,
    fallbackSubmissionDate?: string | null,
    fallbackDescription?: string | null,
  ) => {
    if (!p) return;
    const rawId = p.id ? String(p.id) : "";
    const resolvedUrl =
      typeof p.url === "string" && p.url.trim()
        ? p.url.trim()
        : rawId
          ? `${apiUrl}/api/tasks/photos/${rawId}`
          : "";
    if (!resolvedUrl) return;
    const dedupeKey = rawId || resolvedUrl;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const rawDesc =
      (typeof p.description === "string" && p.description.trim()) ||
      (typeof p.remarks === "string" && p.remarks.trim()) ||
      (typeof fallbackDescription === "string" && fallbackDescription.trim()) ||
      null;
    collected.push({
      id: rawId || resolvedUrl,
      fileName: p.fileName || p.file_name || undefined,
      contentType: p.contentType || p.content_type || undefined,
      url: resolvedUrl,
      createdAt: p.createdAt || p.created_at || fallbackCreatedAt || null,
      employeeName:
        p.employeeName || p.uploadedByName || fallbackEmployeeName || null,
      submissionDate: p.submissionDate || fallbackSubmissionDate || null,
      description: rawDesc,
    });
  };

  if (Array.isArray(rawPhotos)) {
    for (const p of rawPhotos) {
      appendPhoto(p);
    }
  }

  if (Array.isArray(linkedUpdates)) {
    for (const update of linkedUpdates) {
      if (Array.isArray(update?.photos)) {
        const submitter = update?.employeeName || update?.createdByName || null;
        const subDate = update?.submissionDate || null;
        const desc = typeof update?.remarks === "string" ? update.remarks.trim() || null : null;
        for (const p of update.photos) {
          appendPhoto(
            p,
            update?.createdAt || update?.submissionDate || null,
            submitter,
            subDate,
            desc,
          );
        }
      }
    }
  }

  return collected;
}

/**
 * Evaluates whether stage completion can be requested based on stage status and tasks.
 * If any regular task is incomplete, returns canRequest=false with an informative message.
 */
export function validateStageCompletionReadiness(
  stage: { status?: string; displayStatus?: string },
  tasks: Array<{ status?: string; isDailyUpdateTask?: boolean }>,
): {
  canRequest: boolean;
  hasIncompleteTasks: boolean;
  message?: string;
} {
  const regularTasks = tasks.filter((t) => !t.isDailyUpdateTask);
  const hasIncompleteTasks = regularTasks.some((t) => t.status !== "COMPLETED");
  const isNotStarted = stage.status === "LOCKED" || stage.displayStatus === "NOT_STARTED";

  if (hasIncompleteTasks) {
    return {
      canRequest: false,
      hasIncompleteTasks: true,
      message: "Complete all pending tasks before requesting stage completion.",
    };
  }

  if (isNotStarted) {
    return {
      canRequest: false,
      hasIncompleteTasks: false,
    };
  }

  return {
    canRequest: true,
    hasIncompleteTasks: false,
  };
}

