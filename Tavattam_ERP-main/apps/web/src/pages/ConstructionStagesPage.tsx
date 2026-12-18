import { useState, useEffect, useRef, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  HardHat,
  CheckCircle2,
  Clock,
  AlertCircle,
  Camera,
  Upload,
  X,
  Eye,
  Filter,
  Search,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ArrowLeft,
  User,
  Building,
  Calendar,
  CalendarPlus,
  FileText,
  Paperclip,
  RotateCcw,
  Sparkles,
  CheckSquare,
  Square,
  Plus,
  Pencil,
  Loader2,
} from "lucide-react";
import { useAuth } from "../auth";
import { Badge, Button, Card, Input } from "../components/ui";
import { ConnectedStageCards } from "../components/ConnectedStageCards";
import {
  collectTaskPhotos,
  computeCompletedStageDateRange,
  extractStageCompletionData,
  ImagePreviewLightbox,
  isCompletedStage,
  RecordPhotoThumbnails,
  StageCompletionRecordCard,
  StageRecordAccordionRow,
  type StageCompletionRecord,
  type ImagePreviewDetails,
  validateStageCompletionReadiness,
} from "../components/StageCompletionRecords";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import { api, API_URL } from "../lib/api";
import { formatDate, formatDateTime, localIsoDate, toLocalIsoDate } from "../lib/dates";
import { cn } from "../lib/utils";

interface SubStage {
  id: string;
  projectId: string;
  projectStageId: string;
  name: string;
  description: string;
  sequence: number;
  status: string;
  departmentId?: string;
  departmentName?: string;
  completedAt?: string;
  completionNotes?: string;
  completedByName?: string;
}

interface AssignedStaff {
  projectId: string;
  fullName: string;
  role: string;
  departmentName?: string;
}

interface ProgressUpdate {
  id: string;
  projectId: string;
  projectStageId: string;
  projectSubStageId?: string;
  description: string;
  remarks?: string;
  status: string;
  createdAt: string;
  submittedByName?: string;
}

export interface PendingSubmission {
  id: string;
  projectId: string;
  projectStageId: string;
  projectSubStageId?: string;
  status: string;
  actualCompletionDate: string;
  remarks: string;
  submittedAt: string;
  submittedById: string;
  submittedByName: string;
}

interface StageItem {
  id: string;
  projectId: string;
  projectName: string;
  projectCode: string;
  clientName: string;
  stageName: string;
  stageDescription?: string;
  sequence: number;
  status: string;
  displayStatus: string;
  createdAt?: string;
  completedAt?: string;
  completionNotes?: string;
  completedByName?: string;
  subStages: SubStage[];
  assignedStaff: AssignedStaff[];
  latestProgressUpdate?: ProgressUpdate | null;
  photoCount: number;
  pendingSubmission?: PendingSubmission | null;
  canUpdate: boolean;
  canApprove: boolean;
}

interface StageTaskEmployee {
  id: string;
  employeeId: string;
  fullName: string;
  employeeCode?: string;
  designation?: string;
  completedAt?: string | null;
  completedBy?: string | null;
}

export interface StageTaskItem {
  id: string;
  projectId: string;
  projectName: string;
  projectCode: string;
  projectStageId: string;
  stageName: string;
  title: string;
  description?: string;
  dueDate?: string;
  priority: "LOW" | "MEDIUM" | "HIGH";
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED";
  assignedEmployees: StageTaskEmployee[];
  assignedToType?: "EMPLOYEE" | "LABOUR";
  assignedEmployeeId?: string | null;
  assignedLabourId?: string | null;
  assignedLabourName?: string | null;
  assignedNames?: string[];
  createdBy?: string;
  createdByName?: string;
  completedAssigneesCount: number;
  totalAssigneesCount: number;
  latestUpdate?: {
    id: string;
    title: string;
    remarks?: string;
    employeeName: string;
    submissionDate: string;
  } | null;
  isDailyUpdateTask?: boolean;
  photos?: any[];
  photoCount?: number;
  remarks?: string;
  submissionDate?: string;
  taskDate?: string;
  isCarriedForward?: boolean;
  carriedForwardAt?: string | null;
  reopenedAt?: string | null;
  originalAssignedDate?: string;
  createdAt?: string;
  completedAt?: string;
  completedByName?: string;
}

function buildTasksByStage(
  tasks: StageTaskItem[],
  dailyUpdates: any[],
): Record<string, StageTaskItem[]> {
  const byStage: Record<string, StageTaskItem[]> = {};
  const updatesByTaskId = new Map<string, any[]>();

  for (const u of dailyUpdates) {
    if (u.taskId) {
      const list = updatesByTaskId.get(u.taskId) ?? [];
      list.push(u);
      updatesByTaskId.set(u.taskId, list);
    }
  }

  const taskIdSet = new Set<string>();
  for (const raw of tasks) {
    taskIdSet.add(raw.id);
    const linkedUpdates = updatesByTaskId.get(raw.id) ?? [];
    const photos = collectTaskPhotos(raw.photos, linkedUpdates, API_URL);
    const t: StageTaskItem = {
      ...raw,
      status: raw.status === "PENDING" ? "IN_PROGRESS" : raw.status,
      photos,
      photoCount: photos.length,
      taskDate:
        raw.originalAssignedDate ||
        raw.dueDate ||
        (raw.createdAt ? raw.createdAt.slice(0, 10) : ""),
    };
    const list = byStage[t.projectStageId] ?? [];
    list.push(t);
    byStage[t.projectStageId] = list;
  }

  for (const u of dailyUpdates) {
    if (!u.taskId || !taskIdSet.has(u.taskId)) {
      const taskDate =
        u.submissionDate || (u.createdAt ? String(u.createdAt).slice(0, 10) : "");
      const photos = collectTaskPhotos(u.photos, [], API_URL);
      const dailyTaskItem: StageTaskItem = {
        id: u.taskId || u.id,
        projectId: u.projectId,
        projectName: u.projectName,
        projectCode: u.projectCode || "",
        projectStageId: u.projectStageId,
        stageName: u.stageName,
        title: u.taskTitle || u.title || `${u.employeeName || "Employee"} - ${u.submissionDate}`,
        description: u.remarks || "",
        priority: "MEDIUM",
        status: "COMPLETED",
        completedAt: u.createdAt,
        completedByName: u.employeeName || u.createdByName || "Site Employee",
        assignedEmployees: [
          {
            id: u.employeeId || u.id,
            employeeId: u.employeeId || u.id,
            fullName: u.employeeName || u.createdByName || "Site Employee",
            employeeCode: "",
            designation: "",
            completedAt: u.createdAt,
            completedBy: null,
          },
        ],
        completedAssigneesCount: 1,
        totalAssigneesCount: 1,
        isDailyUpdateTask: true,
        photos,
        photoCount: photos.length,
        remarks: u.remarks || "",
        submissionDate: u.submissionDate,
        taskDate,
        createdAt: u.createdAt,
      };
      const list = byStage[u.projectStageId] ?? [];
      list.push(dailyTaskItem);
      byStage[u.projectStageId] = list;
    }
  }

  return byStage;
}

function getStageDurationLabel(tasks: StageTaskItem[]): string {
  const assignedDates = tasks
    .filter((task) => !task.isDailyUpdateTask)
    .map(
      (task) =>
        task.originalAssignedDate ||
        task.taskDate ||
        task.dueDate ||
        task.createdAt,
    )
    .filter((value): value is string => Boolean(value))
    .map((value) => new Date(`${value.slice(0, 10)}T00:00:00Z`).getTime())
    .filter(Number.isFinite);

  if (assignedDates.length === 0) return "0 Days";

  const firstDate = Math.min(...assignedDates);
  const lastDate = Math.max(...assignedDates);
  const days = Math.floor((lastDate - firstDate) / 86_400_000) + 1;
  return days === 1 ? "1 Day" : `${days} Days`;
}

/** Shared stage task creation eligibility & permission check used by Construction Stages and Project Details. */
export function canCreateTaskForStageForUser(
  user: { role?: string; permissions?: string[] } | null | undefined,
  st: {
    status?: string;
    displayStatus?: string;
    pendingSubmission?: { status?: string } | null;
    pendingCompletionSubmission?: { status?: string } | null;
    completedAt?: string | null;
    completed_at?: string | null;
  },
): boolean {
  // 1. Clients cannot create tasks
  if (!user || user.role === "CLIENT") return false;

  const pendingApprovalStatuses = [
    "AWAITING_APPROVAL",
    "AWAITING_ADMIN_APPROVAL",
    "AWAITING_CLIENT_APPROVAL",
  ];
  const pendingSubmissionStatus = st.pendingCompletionSubmission?.status || st.pendingSubmission?.status;

  // 2. Stage eligibility: completed, skipped, or approval-pending stages do not allow task creation
  if (
    st.status === "COMPLETED" ||
    st.displayStatus === "COMPLETED" ||
    st.status === "SKIPPED" ||
    pendingApprovalStatuses.includes(st.status || "") ||
    pendingApprovalStatuses.includes(st.displayStatus || "") ||
    pendingApprovalStatuses.includes(pendingSubmissionStatus || "") ||
    Boolean(st.completedAt || st.completed_at)
  ) {
    return false;
  }

  // 3. User authorization: employee roles or explicit task creation permission
  const rawRole = (user.role ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const isAuthorizedRole = [
    "SUPER_ADMIN",
    "ADMIN",
    "PROJECT_MANAGER",
    "MANAGER",
    "CIVIL_ENGINEER",
    "CIVIL",
    "SITE_ENGINEER",
    "ENGINEER",
    "SITE_SUPERVISOR",
    "SUPERVISOR",
    "ARCHITECT",
    "ARCHITECTURE",
    "EMPLOYEE",
  ].includes(rawRole);

  const hasTaskCreatePerm = Boolean(user.permissions?.includes("tasks.create"));

  return isAuthorizedRole || hasTaskCreatePerm;
}

export function ConstructionStagesPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stages, setStages] = useState<StageItem[]>([]);
  const [projects, setProjects] = useState<Array<{ id: string; name: string; projectCode: string }>>([]);
  const [stats, setStats] = useState({ total: 0, active: 0, pendingApproval: 0, completed: 0 });
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);

  // Stage tasks state (stageTasks powers stage-card status; expandedStageTasks powers date-filtered details)
  const todayString = useMemo(() => localIsoDate(), []);
  const [taskFromDate, setTaskFromDate] = useState<string>(() => localIsoDate());
  const [taskToDate, setTaskToDate] = useState<string>(() => localIsoDate());
  const [stageTasks, setStageTasks] = useState<Record<string, StageTaskItem[]>>({});
  const [expandedStageTasks, setExpandedStageTasks] = useState<StageTaskItem[]>([]);
  const [, setExpandedCompletionRecords] = useState<StageCompletionRecord[]>([]);
  const [loadingExpandedTasks, setLoadingExpandedTasks] = useState(false);
  const [completeTaskModalItem, setCompleteTaskModalItem] = useState<{ task: StageTaskItem; stage: StageItem } | null>(null);
  const [expandedRecordKey, setExpandedRecordKey] = useState<string | null>(null);

  // Filters
  const [selectedProject, setSelectedProject] = useState(searchParams.get("projectId") || "ALL");
  const [selectedTab, setSelectedTab] = useState<"ALL" | "PENDING" | "COMPLETED">(
    (searchParams.get("tab") as any) || "ALL"
  );
  const [searchTerm, setSearchTerm] = useState("");

  // Modals state
  const [progressModalStage, setProgressModalStage] = useState<StageItem | null>(null);
  const [completionModalStage, setCompletionModalStage] = useState<StageItem | null>(null);
  const [reviewModalSubmission, setReviewModalSubmission] = useState<{ stage: StageItem; submission: PendingSubmission } | null>(null);
  const [galleryModalStage, setGalleryModalStage] = useState<StageItem | null>(null);
  const [todayTaskModalStage, setTodayTaskModalStage] = useState<StageItem | null>(null);
  const [createTaskModalStage, setCreateTaskModalStage] = useState<StageItem | null>(null);
  const isTodayTaskView = taskFromDate === todayString && taskToDate === todayString;
  const [previewLightbox, setPreviewLightbox] = useState<{
    urls: string[];
    index: number;
    details?: ImagePreviewDetails[];
  } | null>(null);
  const stagesAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isTodayTaskView) setCreateTaskModalStage(null);
  }, [isTodayTaskView]);

  const openPhotoPreview = (url: string, allUrls?: string[], index?: number, details?: ImagePreviewDetails[]) => {
    const urls = allUrls && allUrls.length > 0 ? allUrls : [url];
    const initialIndex =
      index !== undefined && index >= 0 && index < urls.length
        ? index
        : Math.max(0, urls.indexOf(url));
    setPreviewLightbox({
      urls,
      index: initialIndex >= 0 ? initialIndex : 0,
      details,
    });
  };

  const isAdminOrEngineer = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER" || user?.role === "CIVIL_ENGINEER";

  const canCreateTaskForStage = (st: StageItem) => st.canUpdate && canCreateTaskForStageForUser(user, st);

  // Group stages by project
  const groupedProjects = useMemo(() => {
    const map = new Map<
      string,
      {
        projectId: string;
        projectName: string;
        clientName?: string;
        stages: StageItem[];
      }
    >();
    const order: string[] = [];

    for (const st of stages) {
      if (!map.has(st.projectId)) {
        map.set(st.projectId, {
          projectId: st.projectId,
          projectName: st.projectName,
          clientName: st.clientName,
          stages: [],
        });
        order.push(st.projectId);
      }
      map.get(st.projectId)!.stages.push(st);
    }

    return order.map((pId) => {
      const group = map.get(pId)!;
      group.stages.sort((a, b) => a.sequence - b.sequence);
      return group;
    });
  }, [stages]);

  const fetchTasks = async () => {
    try {
      const params = new URLSearchParams();
      if (selectedProject !== "ALL") params.set("projectId", selectedProject);

      const [tasksRes, dailyUpdatesRes] = await Promise.all([
        api<{ items: StageTaskItem[] }>(`/tasks?${params.toString()}`),
        api<{ items: any[] }>(`/tasks/daily-updates?${params.toString()}`),
      ]);

      setStageTasks(buildTasksByStage(tasksRes.items ?? [], dailyUpdatesRes.items ?? []));
    } catch (err) {
      console.error("Failed to load stage tasks", err);
    }
  };

  const prevExpandedStageIdRef = useRef<string | null>(null);
  const skipNextExpandedFetchKeyRef = useRef<string | null>(null);
  const activeExpandedRequestIdRef = useRef(0);

  const fetchExpandedStageTasks = async (
    stageId: string,
    projectId: string,
    from = taskFromDate,
    to = taskToDate,
    subStages?: Array<{ id: string }>,
    options?: { autoComputeCompletedRange?: boolean; stage?: StageItem },
  ) => {
    const requestId = ++activeExpandedRequestIdRef.current;
    setLoadingExpandedTasks(true);
    try {
      const sitePromise = api<any>(`/site/stages/${projectId}`);

      if (options?.autoComputeCompletedRange && options.stage) {
        const discoveryParams = new URLSearchParams({
          projectId,
          stageId,
        });
        const [allTasksRes, allDailyUpdatesRes, siteRes] = await Promise.allSettled([
          api<{ items: StageTaskItem[] }>(`/tasks?${discoveryParams.toString()}`),
          api<{ items: any[] }>(`/tasks/daily-updates?${discoveryParams.toString()}`),
          sitePromise,
        ]);

        if (requestId !== activeExpandedRequestIdRef.current) return;

        const allTasksItems =
          allTasksRes.status === "fulfilled" ? (allTasksRes.value.items ?? []) : [];
        const allDailyItems =
          allDailyUpdatesRes.status === "fulfilled" ? (allDailyUpdatesRes.value.items ?? []) : [];

        let nextCompletionRecords: StageCompletionRecord[] = [];
        let nextSitePhotos: any[] = [];
        let matchingSiteStage: { completedAt?: string | null; createdAt?: string | null } | null = null;
        if (siteRes.status === "fulfilled" && siteRes.value) {
          const extracted = extractStageCompletionData(siteRes.value, stageId, subStages);
          nextCompletionRecords = extracted.completionRecords;
          nextSitePhotos = extracted.siteProgressPhotos;
          if (Array.isArray(siteRes.value.stages)) {
            matchingSiteStage =
              siteRes.value.stages.find((item: any) => item.id === stageId) ?? null;
          }
        }

        const computedRange = computeCompletedStageDateRange({
          stage: options.stage,
          tasks: allTasksItems,
          dailyUpdates: allDailyItems,
          completionRecords: nextCompletionRecords,
          siteProgressPhotos: nextSitePhotos,
          progressUpdates: options.stage.latestProgressUpdate
            ? [options.stage.latestProgressUpdate]
            : [],
          siteStage: matchingSiteStage,
          fallbackDate: todayString,
        });

        const rangeParams = new URLSearchParams({
          projectId,
          stageId,
          fromDate: computedRange.fromDate,
          toDate: computedRange.toDate,
        });
        const [filteredTasksRes, filteredDailyRes] = await Promise.allSettled([
          api<{ items: StageTaskItem[] }>(`/tasks?${rangeParams.toString()}`),
          api<{ items: any[] }>(`/tasks/daily-updates?${rangeParams.toString()}`),
        ]);

        if (requestId !== activeExpandedRequestIdRef.current) return;

        const rangeTaskItems =
          filteredTasksRes.status === "fulfilled" ? (filteredTasksRes.value.items ?? []) : allTasksItems;
        const rangeDailyItems =
          filteredDailyRes.status === "fulfilled" ? (filteredDailyRes.value.items ?? []) : allDailyItems;
        const grouped = buildTasksByStage(rangeTaskItems, rangeDailyItems);

        setExpandedStageTasks(grouped[stageId] ?? []);
        setExpandedCompletionRecords(nextCompletionRecords);

        if (computedRange.fromDate !== from || computedRange.toDate !== to) {
          skipNextExpandedFetchKeyRef.current = `${stageId}:${computedRange.fromDate}:${computedRange.toDate}`;
          setTaskFromDate(computedRange.fromDate);
          setTaskToDate(computedRange.toDate);
        }
        return;
      }

      const params = new URLSearchParams({
        projectId,
        stageId,
        fromDate: from,
        toDate: to,
      });

      const [tasksRes, dailyUpdatesRes, siteRes] = await Promise.allSettled([
        api<{ items: StageTaskItem[] }>(`/tasks?${params.toString()}`),
        api<{ items: any[] }>(`/tasks/daily-updates?${params.toString()}`),
        sitePromise,
      ]);

      if (requestId !== activeExpandedRequestIdRef.current) return;

      const tasksItems = tasksRes.status === "fulfilled" ? (tasksRes.value.items ?? []) : [];
      const dailyItems = dailyUpdatesRes.status === "fulfilled" ? (dailyUpdatesRes.value.items ?? []) : [];
      const grouped = buildTasksByStage(tasksItems, dailyItems);
      setExpandedStageTasks(grouped[stageId] ?? []);

      if (siteRes.status === "fulfilled" && siteRes.value) {
        const { completionRecords } = extractStageCompletionData(siteRes.value, stageId, subStages);
        setExpandedCompletionRecords(completionRecords);
      } else {
        setExpandedCompletionRecords([]);
      }
    } catch (err) {
      if (requestId !== activeExpandedRequestIdRef.current) return;
      console.error("Failed to load stage tasks for selected dates", err);
      setExpandedStageTasks([]);
      setExpandedCompletionRecords([]);
    } finally {
      if (requestId === activeExpandedRequestIdRef.current) {
        setLoadingExpandedTasks(false);
      }
    }
  };

  const fetchStages = async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      if (selectedProject !== "ALL") params.set("projectId", selectedProject);
      if (selectedTab === "PENDING") params.set("status", "AWAITING_APPROVAL");
      if (selectedTab === "COMPLETED") params.set("status", "COMPLETED");
      if (searchTerm.trim()) params.set("search", searchTerm.trim());

      const res = await api<{
        items: StageItem[];
        projects: Array<{ id: string; name: string; projectCode: string }>;
        pendingApprovalsCount: number;
        stats: { total: number; active: number; pendingApproval: number; completed: number };
      }>(`/site/construction-stages?${params.toString()}`);

      setStages(res.items);
      setProjects(res.projects);
      setPendingApprovalsCount(res.pendingApprovalsCount);
      setStats(res.stats);
    } catch (err) {
      console.error("Failed to load construction stages", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStages();
    fetchTasks();
  }, [selectedProject, selectedTab, searchTerm]);

  // Sync selectedProject with searchParams on back/forward navigation
  useEffect(() => {
    const pId = searchParams.get("projectId") || "ALL";
    if (pId !== selectedProject) {
      setSelectedProject(pId);
    }
  }, [searchParams]);

  // Handle auto-open review modal from query param (e.g. from Dashboard review link)
  useEffect(() => {
    const reviewSubmissionId = searchParams.get("reviewSubmissionId");
    if (reviewSubmissionId && stages.length > 0) {
      for (const st of stages) {
        if (st.pendingSubmission && st.pendingSubmission.id === reviewSubmissionId) {
          setReviewModalSubmission({ stage: st, submission: st.pendingSubmission });
          const next = new URLSearchParams(searchParams);
          next.set("projectId", st.projectId);
          next.set("stageId", st.id);
          setSearchParams(next);
          break;
        }
      }
    }
  }, [searchParams, stages]);

  const handleTabChange = (tab: "ALL" | "PENDING" | "COMPLETED") => {
    setSelectedTab(tab);
    const newParams = new URLSearchParams(searchParams);
    if (tab === "ALL") newParams.delete("tab");
    else newParams.set("tab", tab);
    setSearchParams(newParams);
  };

  // Active navigation IDs from search params
  const navStageId = searchParams.get("stageId");
  const navProjectId = searchParams.get("projectId");

  // Scroll to targeted stage card when navigating with stageId
  useEffect(() => {
    if (navStageId && !loading && stages.length > 0) {
      const timer = setTimeout(() => {
        const el = document.getElementById(`stage-card-${navStageId}`) || document.getElementById(`stage-${navStageId}`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
        }
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [navStageId, loading, stages]);

  // Current active expanded stage ID (for accordion row expansion)
  // Safely collapses if filtered out or not found
  const expandedStageId = useMemo(() => {
    if (!navStageId) return null;
    return stages.find((s) => s.id === navStageId)?.id || null;
  }, [navStageId, stages]);

  // Current active project group (Level 2: Stages List)
  const currentProjectGroup = useMemo(() => {
    const targetId =
      (navProjectId && navProjectId !== "ALL" ? navProjectId : null) ||
      (expandedStageId ? stages.find((s) => s.id === expandedStageId)?.projectId : null);
    if (!targetId) return null;
    return groupedProjects.find((g) => g.projectId === targetId) || null;
  }, [expandedStageId, navProjectId, stages, groupedProjects]);

  // Active expanded stage item (only expanded when explicitly selected or opened via stageId URL param)
  const expandedStage = useMemo(() => {
    if (!currentProjectGroup || !expandedStageId) return null;
    return currentProjectGroup.stages.find((s) => s.id === expandedStageId) || null;
  }, [currentProjectGroup, expandedStageId]);

  useEffect(() => {
    setExpandedRecordKey(null);
    if (!expandedStage) {
      prevExpandedStageIdRef.current = null;
      skipNextExpandedFetchKeyRef.current = null;
      activeExpandedRequestIdRef.current += 1;
      setExpandedStageTasks([]);
      setExpandedCompletionRecords([]);
      return;
    }

    const fetchKey = `${expandedStage.id}:${taskFromDate}:${taskToDate}`;
    if (skipNextExpandedFetchKeyRef.current === fetchKey) {
      skipNextExpandedFetchKeyRef.current = null;
      return;
    }

    if (prevExpandedStageIdRef.current !== expandedStage.id) {
      prevExpandedStageIdRef.current = expandedStage.id;

      if (isCompletedStage(expandedStage)) {
        fetchExpandedStageTasks(
          expandedStage.id,
          expandedStage.projectId,
          taskFromDate,
          taskToDate,
          expandedStage.subStages,
          { autoComputeCompletedRange: true, stage: expandedStage },
        );
        return;
      }

      if (taskFromDate !== todayString || taskToDate !== todayString) {
        setTaskFromDate(todayString);
        setTaskToDate(todayString);
        return;
      }
    }

    fetchExpandedStageTasks(
      expandedStage.id,
      expandedStage.projectId,
      taskFromDate,
      taskToDate,
      expandedStage.subStages,
    );
  }, [expandedStage?.id, expandedStage?.projectId, taskFromDate, taskToDate, todayString]);

  const filteredCompletionRecords: StageCompletionRecord[] = [];

  // Active navigation level:
  // 1: Project Cards Grid
  // 2: Stages Accordion for Selected Project
  const activeLevel = useMemo<1 | 2>(() => {
    if (currentProjectGroup) return 2;
    return 1;
  }, [currentProjectGroup]);

  const hasOpenModal = Boolean(
    progressModalStage ||
      completionModalStage ||
      reviewModalSubmission ||
      galleryModalStage ||
      createTaskModalStage ||
      todayTaskModalStage ||
      completeTaskModalItem ||
      previewLightbox
  );

  // Close expanded stage panel when clicking outside stage cards and expanded details panel
  useEffect(() => {
    if (!expandedStage || hasOpenModal) return;

    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (stagesAreaRef.current && stagesAreaRef.current.contains(target)) {
        return;
      }
      const next = new URLSearchParams(searchParams);
      if (next.has("stageId")) {
        next.delete("stageId");
        setSearchParams(next);
      }
    };

    document.addEventListener("pointerdown", handleOutsidePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointerDown);
    };
  }, [expandedStage, hasOpenModal, searchParams, setSearchParams]);

  // Navigation action handlers
  const navigateToProjects = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("stageId");
    next.delete("projectId");
    setSearchParams(next);
    setSelectedProject("ALL");
  };

  const selectProject = (pId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("projectId", pId);
    next.delete("stageId");
    setSearchParams(next);
    setSelectedProject(pId);
  };

  const toggleStage = (sId: string) => {
    const next = new URLSearchParams(searchParams);
    if (expandedStageId === sId) {
      next.delete("stageId");
    } else {
      next.set("stageId", sId);
    }
    setSearchParams(next);
  };

  const getStageStatusKey = (st: StageItem): "COMPLETED" | "IN_PROGRESS" | "NOT_STARTED" => {
    if (st.status === "COMPLETED" || Boolean(st.completedAt)) {
      return "COMPLETED";
    }

    const tasks = stageTasks[st.id] ?? [];
    const hasCompletedTask = tasks.some(
      (t) => t.status === "COMPLETED" || Boolean(t.completedAt) || (t.completedAssigneesCount ?? 0) > 0
    );
    const hasProgress =
      Boolean(st.latestProgressUpdate) ||
      Boolean(st.pendingSubmission) ||
      (st.photoCount ?? 0) > 0 ||
      (st.subStages ?? []).some((sub) => sub.status === "COMPLETED" || Boolean(sub.completedAt));

    if (hasCompletedTask || hasProgress) {
      return "IN_PROGRESS";
    }

    return "NOT_STARTED";
  };

  const getStatusBadge = (st: StageItem) => {
    const statusKey = getStageStatusKey(st);
    if (statusKey === "COMPLETED") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
          <CheckCircle2 className="w-3 h-3" /> Completed
        </span>
      );
    }
    if (statusKey === "IN_PROGRESS") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
          <Clock className="w-3 h-3" /> In Progress
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-stone-100 text-stone-600 border border-stone-200">
        Not Started
      </span>
    );
  };

  const renderStageDetailsContent = (st: StageItem) => (
    <div className="pt-3.5 border-t border-stone-100 space-y-3">
      <div className="space-y-2 flex-1 min-w-0">

        {st.completedAt && (
          <div className="text-xs text-emerald-700 font-medium flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              Completed: {formatDate(st.completedAt)}
              {st.completedByName && ` by ${st.completedByName}`}
            </span>
          </div>
        )}

        {st.stageDescription && (
          <p className="text-xs text-stone-600 leading-relaxed">{st.stageDescription}</p>
        )}

        {/* Sub-stages if any */}
        {st.subStages && st.subStages.length > 0 && (
          <div className="mt-2 pt-2 border-t border-stone-100">
            <span className="text-[10px] font-semibold text-stone-500 uppercase tracking-wider block mb-1.5">
              Sub-Stages ({st.subStages.length}):
            </span>
            <div className="flex flex-wrap gap-1.5">
              {st.subStages.map((sub) => (
                <div
                  key={sub.id}
                  className={`text-xs px-2.5 py-1 rounded-md border flex items-center gap-1.5 ${sub.status === "COMPLETED"
                      ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                      : "bg-stone-50 text-stone-700 border-stone-200"
                    }`}
                >
                  <span className="font-medium truncate max-w-[200px]">{sub.name}</span>
                  {sub.departmentName && (
                    <span className="text-[10px] text-stone-500 bg-white px-1.5 py-0.5 rounded border border-stone-200 shrink-0">
                      {sub.departmentName}
                    </span>
                  )}
                  {sub.status === "COMPLETED" ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  ) : (
                    <span className="text-[10px] text-stone-400 shrink-0">• Ready</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Assigned Stage Tasks & Date-Range History (Full Width) */}
        {(() => {
          const isStageCompleted = isCompletedStage(st);

          return (
            <div className="mt-3 pt-3 border-t border-stone-100 space-y-2.5">
              <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs text-stone-700">
                  <Calendar className="w-4 h-4 text-[#345CF4] shrink-0" />
                  <span className="font-bold text-stone-900">
                    Task Records ({expandedStageTasks.length + filteredCompletionRecords.length})
                  </span>
                  {taskFromDate === todayString && taskToDate === todayString ? (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Today
                    </span>
                  ) : (
                    <>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                        {taskFromDate === taskToDate
                          ? formatDate(taskFromDate)
                          : `${formatDate(taskFromDate)} - ${formatDate(taskToDate)}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setTaskFromDate(todayString);
                          setTaskToDate(todayString);
                        }}
                        className="text-[11px] font-semibold text-[#345CF4] hover:underline cursor-pointer"
                      >
                        Reset to Today
                      </button>
                    </>
                  )}
                  {isTodayTaskView && canCreateTaskForStage(st) && (
                    <button
                      type="button"
                      onClick={() => setCreateTaskModalStage(st)}
                      title="Add Task"
                      aria-label="Add Task"
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold text-stone-800 bg-stone-100 hover:bg-stone-200 rounded-md transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Task</span>
                    </button>
                  )}
                </div>

                <TaskDateRangeControls
                  idPrefix={`construction-stage-${st.id}`}
                  fromDate={taskFromDate}
                  toDate={taskToDate}
                  maxDate={taskToDate > todayString ? taskToDate : todayString}
                  todayDate={todayString}
                  onChangeRange={(nextFrom, nextTo) => {
                    setTaskFromDate(nextFrom);
                    setTaskToDate(nextTo);
                  }}
                />
              </div>

              {loadingExpandedTasks ? (
                <div className="py-5 text-center text-xs text-stone-500">
                  <Loader2 className="w-4 h-4 animate-spin mx-auto mb-1 text-[#345CF4]" />
                  <span>Loading task records...</span>
                </div>
              ) : expandedStageTasks.length === 0 && filteredCompletionRecords.length === 0 ? (
                <div className="py-5 text-center rounded-lg border border-dashed border-stone-200 bg-stone-50/70 px-3">
                  <p className="text-xs font-medium text-stone-600">
                    No task records found for{" "}
                    {taskFromDate === taskToDate
                      ? formatDate(taskFromDate)
                      : `${formatDate(taskFromDate)} to ${formatDate(taskToDate)}`}
                    .
                  </p>
                  {(taskFromDate !== todayString || taskToDate !== todayString) && (
                    <button
                      type="button"
                      onClick={() => {
                        setTaskFromDate(todayString);
                        setTaskToDate(todayString);
                      }}
                      className="mt-1.5 text-xs text-[#345CF4] hover:underline font-semibold cursor-pointer"
                    >
                      Reset to Today ({formatDate(todayString)})
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredCompletionRecords.map((record) => {
                    const rowKey = `completion-${record.id}`;
                    return (
                      <StageCompletionRecordCard
                        key={rowKey}
                        record={record}
                        isExpanded={expandedRecordKey === rowKey}
                        onToggle={() =>
                          setExpandedRecordKey((prev) => (prev === rowKey ? null : rowKey))
                        }
                        onPreviewPhoto={openPhotoPreview}
                      />
                    );
                  })}
                  {expandedStageTasks.map((task) => {
                    const rowKey = `task-${task.id}`;
                    const isFullyCompleted = task.status === "COMPLETED";
                    const myAssignment = task.assignedEmployees.find(
                      (e) => e.employeeId === user?.employeeId || e.id === user?.employeeId
                    );
                    const isMyWorkDone = Boolean(myAssignment?.completedAt);
                    const isDone = isFullyCompleted || isMyWorkDone;
                    const isLabour = task.assignedToType === "LABOUR";
                    const assigneeText = isLabour
                      ? (task.assignedLabourName ? `${task.assignedLabourName} (Labour)` : "Labour")
                      : (task.assignedEmployees && task.assignedEmployees.length > 0
                          ? task.assignedEmployees.map((e) => e.fullName).join(", ")
                          : (task.assignedNames && task.assignedNames.length > 0
                              ? task.assignedNames.join(", ")
                              : "Unassigned"));

                    const isManager =
                      user?.role === "SUPER_ADMIN" ||
                      user?.role === "ADMIN" ||
                      user?.role === "CIVIL_ENGINEER";
                    const canComplete = st.canUpdate && !isStageCompleted && (isManager || Boolean(myAssignment) || isLabour);
                    const displayDate =
                      task.taskDate ||
                      task.originalAssignedDate ||
                      task.submissionDate ||
                      task.dueDate ||
                      (task.createdAt ? task.createdAt.slice(0, 10) : "");
                    const taskPhotos = collectTaskPhotos(task.photos, [], API_URL);
                    const allTaskPhotoUrls = taskPhotos.map((p) => p.url);

                    return (
                      <StageRecordAccordionRow
                        key={rowKey}
                        title={task.title}
                        titleStrikethrough={isDone}
                        statusBadge={
                          isFullyCompleted ? (
                            <Badge value="COMPLETED" />
                          ) : isMyWorkDone ? (
                            <span className="inline-flex items-center text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Your Work Done
                            </span>
                          ) : (
                            <Badge value={task.status || "IN_PROGRESS"} />
                          )
                        }
                        isExpanded={expandedRecordKey === rowKey}
                        onToggle={() =>
                          setExpandedRecordKey((prev) => (prev === rowKey ? null : rowKey))
                        }
                      >
                        {(task.description || task.latestUpdate?.remarks) && (
                          <p className="text-xs text-stone-600 leading-relaxed whitespace-pre-line break-words">
                            {task.description || task.latestUpdate?.remarks}
                          </p>
                        )}

                        {task.isCarriedForward && task.originalAssignedDate && (
                          <div>
                            <span className="inline-flex items-center text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                              Carried Forward ({formatDate(task.originalAssignedDate)})
                            </span>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-stone-500">
                          <span className="text-stone-600 inline-flex items-center gap-1 font-medium min-w-0">
                            <User className="w-3 h-3 text-stone-400 shrink-0" />
                            <span className="break-words">
                              {assigneeText}
                              {task.createdByName && task.createdByName !== assigneeText && (
                                <span className="text-stone-400 font-normal ml-1">
                                  (Created by {task.createdByName})
                                </span>
                              )}
                            </span>
                            {task.totalAssigneesCount > 1 && (
                              <span className="text-[10px] text-stone-400 font-normal shrink-0">
                                ({task.completedAssigneesCount}/{task.totalAssigneesCount})
                              </span>
                            )}
                          </span>
                          {displayDate && (
                            <span className="inline-flex items-center gap-1 font-mono text-stone-500">
                              <Calendar className="w-3 h-3 text-stone-400 shrink-0" />
                              {formatDate(displayDate)}
                            </span>
                          )}
                          {task.photoCount ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const first = taskPhotos[0];
                                if (first) openPhotoPreview(first.url, allTaskPhotoUrls, 0, taskPhotos.map((photo) => ({ contentType: photo.contentType, fileName: photo.fileName })));
                              }}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#345CF4] hover:text-[#2148d8]"
                              title={`View ${task.photoCount} attachment${task.photoCount === 1 ? "" : "s"}`}
                              aria-label={`View ${task.photoCount} attachment${task.photoCount === 1 ? "" : "s"}`}
                            >
                              <Paperclip className="h-3.5 w-3.5" />
                              {task.photoCount}
                            </button>
                          ) : null}
                          {isFullyCompleted && (task.completedAt || task.completedByName) && (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                              <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                              <span>
                                Completed
                                {task.completedAt ? ` ${formatDate(task.completedAt)}` : ""}
                                {task.completedByName ? ` by ${task.completedByName}` : ""}
                              </span>
                            </span>
                          )}
                          {!isDone && canComplete && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setCompleteTaskModalItem({ task, stage: st });
                              }}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 hover:underline cursor-pointer"
                            >
                              <CheckSquare className="w-3.5 h-3.5" />
                              Complete Task
                            </button>
                          )}
                        </div>

                        <RecordPhotoThumbnails
                          photos={taskPhotos}
                          onRemovePhoto={task.status !== "COMPLETED" && !isStageCompleted ? async (photo) => {
                            if (!photo.id || !window.confirm("Remove this attachment?")) return;
                            try {
                              await api(`/tasks/photos/${photo.id}`, { method: "DELETE" });
                              setExpandedStageTasks((current) => current.map((item) => item.id === task.id ? { ...item, photos: (item.photos ?? []).filter((entry: any) => entry.id !== photo.id), photoCount: Math.max(0, Number(item.photoCount ?? 0) - 1) } : item));
                            } catch (err: any) {
                              setLoadError(err?.error?.message || err?.message || "Unable to remove attachment");
                            }
                          } : undefined}
                          onSelectPhoto={(photoIndex) => {
                            const target = taskPhotos[photoIndex];
                            if (target) {
                              openPhotoPreview(target.url, allTaskPhotoUrls, photoIndex, taskPhotos.map((photo) => ({ contentType: photo.contentType, fileName: photo.fileName })));
                            }
                          }}
                        />
                      </StageRecordAccordionRow>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}

        {/* Latest Progress Update Banner */}
        {st.latestProgressUpdate && (
          <div className="mt-2.5 p-3 rounded-lg bg-stone-50 border border-stone-200 text-xs text-stone-700 flex items-start gap-2">
            <FileText className="w-4 h-4 text-stone-400 shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-1 flex-wrap">
                <span className="font-semibold text-stone-900 text-xs truncate">
                  Latest Progress Update
                  {st.latestProgressUpdate.submittedByName && ` by ${st.latestProgressUpdate.submittedByName}`}
                </span>
                <span className="text-[10px] text-stone-400 shrink-0">
                  {formatDateTime(st.latestProgressUpdate.createdAt)}
                </span>
              </div>
              <p className="text-stone-600 mt-1 text-xs break-words">{st.latestProgressUpdate.description}</p>
              {st.latestProgressUpdate.remarks && (
                <p className="text-stone-500 text-[11px] italic mt-0.5 break-words">Remarks: {st.latestProgressUpdate.remarks}</p>
              )}
            </div>
          </div>
        )}

        {/* Pending Completion Request Banner */}
        {st.pendingSubmission && (
          <div className="mt-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
            <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-1 flex-wrap">
                <span className="font-bold text-amber-950 text-xs truncate">
                  Completion Requested by {st.pendingSubmission.submittedByName}
                </span>
                <span className="text-[10px] text-amber-700 shrink-0">
                  {formatDateTime(st.pendingSubmission.submittedAt)}
                </span>
              </div>
              <p className="mt-1 font-medium text-xs break-words">Remarks: {st.pendingSubmission.remarks}</p>
              <p className="text-[11px] text-amber-700 mt-0.5">
                Actual Completion: {formatDate(st.pendingSubmission.actualCompletionDate)}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Actions & Photo Evidence Row */}
      {(() => {
        const stageTasksList = stageTasks[st.id] ?? [];
        const regularTasksMap = new Map<string, StageTaskItem>();
        for (const task of stageTasksList) {
          if (!task.isDailyUpdateTask) {
            regularTasksMap.set(task.id, task);
          }
        }
        if (expandedStage?.id === st.id) {
          for (const task of expandedStageTasks) {
            if (!task.isDailyUpdateTask) {
              regularTasksMap.set(task.id, task);
            }
          }
        }
        const allRegularTasks = Array.from(regularTasksMap.values());
        const { canRequest, hasIncompleteTasks, message } = validateStageCompletionReadiness(
          st,
          allRegularTasks,
        );
        const isCompletionDisabled = !canRequest;

        return (
          <div className="pt-3 border-t border-stone-100 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {/* Photo Evidence button */}
              <Button
                variant="ghost"
                onClick={() => setGalleryModalStage(st)}
                className="text-xs h-8 px-2.5 text-stone-600 hover:text-stone-900 border border-stone-200 bg-stone-50"
              >
                <Camera className="w-3.5 h-3.5 text-stone-500 mr-1.5" />
                <span>{st.photoCount} Photos</span>
              </Button>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Admin/Engineer Review Button */}
                {st.canApprove && st.pendingSubmission && (
                  <Button
                    onClick={() =>
                      setReviewModalSubmission({
                        stage: st,
                        submission: st.pendingSubmission!,
                      })
                    }
                    className="bg-amber-700 hover:bg-amber-800 text-white text-xs h-8 px-3"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                    Review Request
                  </Button>
                )}
                {st.pendingSubmission && st.pendingSubmission.submittedById === user?.id && !(user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") && (
                  <Button
                    variant="secondary"
                    onClick={() => setCompletionModalStage(st)}
                    className="text-xs h-8 px-3 border-blue-200 text-[#345CF4] hover:bg-blue-50"
                  >
                    Completion Request Sent <Pencil className="ml-1.5 h-3.5 w-3.5" />
                  </Button>
                )}

                {/* Employee Update Progress Button */}
                {st.canUpdate && (
                  <Button
                    variant="secondary"
                    onClick={() => setProgressModalStage(st)}
                    className="text-xs h-8 px-3"
                  >
                    <Upload className="w-3.5 h-3.5 mr-1.5" />
                    Update Progress
                  </Button>
                )}

                {/* Employee Request Completion Button */}
                {st.canUpdate && !st.pendingSubmission && (
                  <Button
                    variant="primary"
                    disabled={isCompletionDisabled}
                    onClick={() => {
                      if (!isCompletionDisabled) {
                        setCompletionModalStage(st);
                      }
                    }}
                    className={cn(
                      "text-xs h-8 px-3",
                      isCompletionDisabled && "opacity-60 cursor-not-allowed hover:bg-[#345CF4]"
                    )}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                    Request Stage Completion
                  </Button>
                )}
              </div>
            </div>
            {st.canUpdate && !st.pendingSubmission && hasIncompleteTasks && (
              <p className="text-xs text-amber-700 font-medium text-right mt-1.5">
                Complete all pending tasks before requesting stage completion.
              </p>
            )}
          </div>
        );
      })()}
    </div>
  );

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto pb-16 px-2 sm:px-4">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#E5EAF2] pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-[#101C32] text-[#D6A85B] rounded-xl border border-[#D6A85B]/30 shadow-xs">
              <HardHat className="w-5 h-5" />
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">
              Construction Stages
            </h1>
          </div>
        </div>
      </div>

      {/* KPI Stats Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card className="p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#69768B] uppercase tracking-wider">Total Stages</span>
            <HardHat className="w-4 h-4 text-[#8F9CAE]" />
          </div>
          <p className="text-3xl font-extrabold text-[#17243B] mt-2">{stats.total}</p>
        </Card>

        <Card className="p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#345CF4] uppercase tracking-wider">In Progress</span>
            <Sparkles className="w-4 h-4 text-[#345CF4]" />
          </div>
          <p className="text-3xl font-extrabold text-[#345CF4] mt-2">{stats.active}</p>
        </Card>

        <Card className="p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#b87612] uppercase tracking-wider">Pending Approval</span>
            <Clock className="w-4 h-4 text-[#E6A23C]" />
          </div>
          <p className="text-3xl font-extrabold text-[#b87612] mt-2 flex items-center gap-2">
            {stats.pendingApproval}
            {stats.pendingApproval > 0 && (
              <span className="text-xs bg-[#E6A23C]/12 text-[#b87612] border border-[#E6A23C]/25 px-2 py-0.5 rounded-full font-bold">
                Action Req.
              </span>
            )}
          </p>
        </Card>

        <Card className="p-5 bg-white border border-[#E5EAF2] rounded-2xl shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#16A085] uppercase tracking-wider">Completed</span>
            <CheckCircle2 className="w-4 h-4 text-[#16A085]" />
          </div>
          <p className="text-3xl font-extrabold text-[#16A085] mt-2">{stats.completed}</p>
        </Card>
      </div>

      {/* Filters and Navigation */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-white p-3 rounded-2xl border border-[#E5EAF2] shadow-xs">
        {/* Navigation Tabs */}
        <div className="flex items-center space-x-1.5 border-b sm:border-b-0 pb-2 sm:pb-0">
          <button
            onClick={() => handleTabChange("ALL")}
            className={`px-3.5 py-1.5 text-xs font-bold rounded-xl transition-all ${selectedTab === "ALL" ? "bg-[#345CF4] text-white shadow-sm shadow-[#345CF4]/25" : "text-[#69768B] hover:bg-[#F5F7FB] hover:text-[#17243B]"
              }`}
          >
            All Stages
          </button>
          <button
            onClick={() => handleTabChange("PENDING")}
            className={`px-3.5 py-1.5 text-xs font-bold rounded-xl transition-all flex items-center gap-1.5 ${selectedTab === "PENDING" ? "bg-[#345CF4] text-white shadow-sm shadow-[#345CF4]/25" : "text-[#69768B] hover:bg-[#F5F7FB] hover:text-[#17243B]"
              }`}
          >
            Pending Approvals
            {pendingApprovalsCount > 0 && (
              <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold ${selectedTab === "PENDING" ? "bg-white text-[#345CF4]" : "bg-[#E6A23C]/12 text-[#b87612]"
                }`}>
                {pendingApprovalsCount}
              </span>
            )}
          </button>
          <button
            onClick={() => handleTabChange("COMPLETED")}
            className={`px-3.5 py-1.5 text-xs font-bold rounded-xl transition-all ${selectedTab === "COMPLETED" ? "bg-[#345CF4] text-white shadow-sm shadow-[#345CF4]/25" : "text-[#69768B] hover:bg-[#F5F7FB] hover:text-[#17243B]"
              }`}
          >
            Completed
          </button>
        </div>

        {/* Project Selector & Search */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative min-w-[200px]">
            <select
              value={selectedProject}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedProject(val);
                const p = new URLSearchParams(searchParams);
                p.delete("stageId");
                if (val === "ALL") p.delete("projectId");
                else p.set("projectId", val);
                setSearchParams(p);
              }}
              className="w-full text-xs border border-stone-300 rounded-md py-1.5 pl-3 pr-8 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
            >
              <option value="ALL">All Authorized Projects</option>
              {projects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.name}
                </option>
              ))}
            </select>
          </div>

          <div className="relative flex-1 sm:w-48">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400" />
            <input
              type="text"
              placeholder="Search stage or project..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full text-xs pl-8 pr-3 py-1.5 border border-stone-300 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>
        </div>
      </div>

      {/* Stage Items List */}
      {loading ? (
        <div className="py-16 text-center text-stone-400">
          <HardHat className="w-8 h-8 mx-auto animate-bounce mb-2 opacity-50" />
          <p className="text-sm">Loading construction stages...</p>
        </div>
      ) : stages.length === 0 ? (
        <Card className="p-12 text-center bg-white border border-stone-200">
          <HardHat className="w-12 h-12 mx-auto text-stone-300 mb-3" />
          <h3 className="text-base font-semibold text-stone-800">No Construction Stages Found</h3>
          <p className="text-sm text-stone-500 mt-1 max-w-md mx-auto">
            {selectedTab === "PENDING"
              ? "There are no pending completion requests awaiting review."
              : selectedTab === "COMPLETED"
                ? "No construction stages have been completed yet."
                : "No stages match the current filter criteria."}
          </p>
        </Card>
      ) : activeLevel === 2 ? (
        /* LEVEL TWO — Stages Accordion for Selected Project */
        <div className="space-y-4">
          {/* Breadcrumb & Navigation Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-white border border-stone-200 rounded-xl shadow-xs">
            <div className="flex items-center gap-3">
              <Button
                variant="secondary"
                onClick={navigateToProjects}
                className="text-xs h-8 px-2.5 border-stone-200 hover:bg-stone-100"
              >
                <ArrowLeft className="w-3.5 h-3.5 mr-1.5" />
                Back to Projects
              </Button>
              <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-stone-500">
                <button
                  type="button"
                  onClick={navigateToProjects}
                  className="hover:text-stone-900 transition-colors font-medium cursor-pointer"
                >
                  Construction Stages
                </button>
                <ChevronRight className="w-3.5 h-3.5 text-stone-400" />
                <span className="font-bold text-stone-900">
                  {currentProjectGroup?.projectName || "Selected Project"}
                </span>
              </nav>
            </div>

            {currentProjectGroup && (
              <div className="text-xs text-stone-600 font-medium">
                {currentProjectGroup.stages.filter((s) => s.status === "COMPLETED" || s.displayStatus === "COMPLETED").length} of {currentProjectGroup.stages.length} Stages Completed
              </div>
            )}
          </div>

          {currentProjectGroup ? (
            <div ref={stagesAreaRef}>
              <ConnectedStageCards
                stages={currentProjectGroup.stages.map((stage) => ({
                  ...stage,
                  durationLabel: getStageDurationLabel(stageTasks[stage.id] ?? []),
                }))}
                projectId={currentProjectGroup.projectId}
                projectName={currentProjectGroup.projectName}
                selectedStageId={expandedStage?.id}
                showConnectors={false}
                onSelectStage={(st) => toggleStage(st.id)}
                onOpenGallery={(st) => setGalleryModalStage(st as any)}
                renderExpandedPanel={(selectedStage) => (
                  <div
                    id={`stage-${selectedStage.id}`}
                    className="rounded-2xl border border-stone-200 bg-white p-4 sm:p-5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-stone-100 mb-3.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-xs font-bold px-2.5 py-1 rounded-md bg-[#345CF4]/10 text-[#345CF4] shrink-0">
                          Stage {selectedStage.sequence}
                        </span>
                        <div className="flex min-w-0 items-center gap-2">
                          <h3 className="min-w-0 truncate text-base font-bold text-stone-900 sm:text-lg">
                            {selectedStage.stageName}
                          </h3>
                          <span className="shrink-0 text-xs font-semibold text-stone-500">
                            {getStageDurationLabel(stageTasks[selectedStage.id] ?? [])}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        {getStatusBadge(selectedStage)}
                        <button
                          type="button"
                          onClick={() => setGalleryModalStage(selectedStage)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 text-stone-700 transition cursor-pointer"
                        >
                          <Camera className="w-3.5 h-3.5 text-stone-500" />
                          <span>Gallery ({selectedStage.photoCount || 0})</span>
                        </button>
                      </div>
                    </div>

                    {renderStageDetailsContent(selectedStage)}
                  </div>
                )}
              />
            </div>
          ) : (
            <Card className="p-8 text-center bg-white border border-stone-200">
              <p className="text-sm text-stone-500">Project not found or does not match current filter criteria.</p>
              <Button variant="secondary" onClick={navigateToProjects} className="mt-3 text-xs">
                <ArrowLeft className="w-3.5 h-3.5 mr-1.5" /> Back to Projects
              </Button>
            </Card>
          )}
        </div>
      ) : (
        /* LEVEL ONE — Project Cards */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {groupedProjects.map((group) => {
            const totalStages = group.stages.length;
            const completedStages = group.stages.filter(
              (s) => s.status === "COMPLETED" || s.displayStatus === "COMPLETED"
            ).length;
            const progressPct =
              totalStages > 0 ? Math.round((completedStages / totalStages) * 100) : 0;
            const pendingCount = group.stages.filter(
              (s) => s.displayStatus === "AWAITING_APPROVAL"
            ).length;

            return (
              <div
                key={group.projectId}
                onClick={() => selectProject(group.projectId)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    selectProject(group.projectId);
                  }
                }}
                tabIndex={0}
                role="button"
                aria-label={`Open project ${group.projectName}`}
                className="p-4 sm:p-5 bg-white border border-stone-200 hover:border-[#345CF4]/40 hover:shadow-md transition-all rounded-xl cursor-pointer group flex flex-col justify-between focus:outline-none focus:ring-2 focus:ring-[#345CF4]"
              >
                <div>
                  {/* Header: Project Name & Chevron */}
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="p-2 rounded-lg bg-blue-50 text-[#345CF4] border border-blue-100 shrink-0">
                        <Building className="w-4 h-4 text-[#345CF4]" />
                      </div>
                      <div className="min-w-0">
                        <h2 className="text-sm sm:text-base font-bold text-stone-900 group-hover:text-[#345CF4] transition-colors truncate">
                          {group.projectName}
                        </h2>
                        {group.clientName && (
                          <p className="text-[11px] text-stone-500 truncate flex items-center gap-1 mt-0.5">
                            <User className="w-3 h-3 text-stone-400 shrink-0" />
                            Client: {group.clientName}
                          </p>
                        )}
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-stone-400 group-hover:text-[#345CF4] group-hover:translate-x-0.5 transition-all shrink-0 mt-1" />
                  </div>

                  {/* Pending Approval tag if any */}
                  {pendingCount > 0 && (
                    <div className="mt-2.5">
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                        <Clock className="w-2.5 h-2.5 animate-pulse" />
                        {pendingCount} {pendingCount === 1 ? "stage" : "stages"} pending approval
                      </span>
                    </div>
                  )}
                </div>

                {/* Progress Indicator */}
                <div className="mt-4 pt-3 border-t border-stone-100">
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="text-stone-600 font-medium">
                      {completedStages} of {totalStages} {totalStages === 1 ? "Stage" : "Stages"} Completed
                    </span>
                    <span className="font-bold text-[#345CF4]">{progressPct}%</span>
                  </div>
                  <div className="w-full bg-stone-100 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-[#345CF4] h-1.5 rounded-full transition-all duration-300"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* MODAL 1: Update Progress Modal */}
      {progressModalStage && (
        <ProgressUpdateModal
          stage={progressModalStage}
          onClose={() => setProgressModalStage(null)}
          onSuccess={() => {
            setProgressModalStage(null);
            fetchStages();
          }}
        />
      )}

      {/* MODAL 2: Request Completion Modal */}
      {completionModalStage && (
        <RequestCompletionModal
          stage={completionModalStage}
          submission={completionModalStage.pendingSubmission}
          onClose={() => setCompletionModalStage(null)}
          onSuccess={() => {
            const targetStage = completionModalStage;
            setCompletionModalStage(null);
            fetchStages();
            if (expandedStage?.id === targetStage.id) {
              fetchExpandedStageTasks(
                targetStage.id,
                targetStage.projectId,
                taskFromDate,
                taskToDate,
                targetStage.subStages,
              );
            }
          }}
        />
      )}

      {/* MODAL 3: Admin Review Submission Modal */}
      {reviewModalSubmission && (
        <ReviewSubmissionModal
          stage={reviewModalSubmission.stage}
          submission={reviewModalSubmission.submission}
          onClose={() => setReviewModalSubmission(null)}
          onSuccess={() => {
            const targetStage = reviewModalSubmission.stage;
            setReviewModalSubmission(null);
            fetchStages();
            if (expandedStage?.id === targetStage.id) {
              fetchExpandedStageTasks(
                targetStage.id,
                targetStage.projectId,
                taskFromDate,
                taskToDate,
                targetStage.subStages,
              );
            }
          }}
        />
      )}

      {/* MODAL 4: Photo Gallery Modal */}
      {galleryModalStage && (
        <PhotoGalleryModal
          stage={galleryModalStage}
          onClose={() => setGalleryModalStage(null)}
          onPreview={(url, allUrls, index, details) => openPhotoPreview(url, allUrls, index, details)}
        />
      )}

      {/* Compact Add Task Modal (Title-only) */}
      {createTaskModalStage && (
        <CreateStageTaskModal
          stage={createTaskModalStage}
          onClose={() => setCreateTaskModalStage(null)}
          onSuccess={async () => {
            const targetStage = createTaskModalStage;
            setCreateTaskModalStage(null);
            await Promise.all([fetchStages(), fetchTasks()]);
            if (expandedStage?.id === targetStage.id) {
              if (taskToDate < todayString) {
                setTaskToDate(todayString);
              } else {
                await fetchExpandedStageTasks(targetStage.id, targetStage.projectId);
              }
            }
          }}
        />
      )}

      {/* MODAL 5: Add Today Task Modal */}
      {todayTaskModalStage && (
        <AddTodayTaskModal
          stage={todayTaskModalStage}
          onClose={() => setTodayTaskModalStage(null)}
          onSuccess={() => {
            const targetStage = todayTaskModalStage;
            setTodayTaskModalStage(null);
            fetchStages();
            fetchTasks();
            if (expandedStage?.id === targetStage.id) {
              if (taskToDate < todayString) {
                setTaskToDate(todayString);
              } else {
                fetchExpandedStageTasks(targetStage.id, targetStage.projectId);
              }
            }
          }}
        />
      )}

      {/* MODAL 6: Complete Assigned Task Modal */}
      {completeTaskModalItem && (
        <CompleteTaskModal
          task={completeTaskModalItem.task}
          stage={completeTaskModalItem.stage}
          onClose={() => setCompleteTaskModalItem(null)}
          onSuccess={() => {
            const targetStage = completeTaskModalItem.stage;
            setCompleteTaskModalItem(null);
            fetchStages();
            fetchTasks();
            if (expandedStage?.id === targetStage.id) {
              fetchExpandedStageTasks(targetStage.id, targetStage.projectId);
            }
          }}
        />
      )}

      {/* Full-size Photo Preview Lightbox (shared viewport modal) */}
      <ImagePreviewLightbox
        lightboxState={previewLightbox}
        onClose={() => setPreviewLightbox(null)}
        onPrev={() =>
          setPreviewLightbox((prev) =>
            prev
              ? { ...prev, index: (prev.index - 1 + prev.urls.length) % prev.urls.length }
              : null,
          )
        }
        onNext={() =>
          setPreviewLightbox((prev) =>
            prev ? { ...prev, index: (prev.index + 1) % prev.urls.length } : null,
          )
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL 1: Progress Update Modal
// ---------------------------------------------------------------------------
function ProgressUpdateModal({
  stage,
  onClose,
  onSuccess,
}: {
  stage: StageItem;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [description, setDescription] = useState("");
  const [remarks, setRemarks] = useState("");
  const [selectedSubStageId, setSelectedSubStageId] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFiles = (newFiles: FileList | null) => {
    if (!newFiles) return;
    setError(null);
    const valid: File[] = [];
    const validPreviews: string[] = [];

    const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream", "application/zip"];
    for (let i = 0; i < newFiles.length; i++) {
      const f = newFiles[i];
      if (!f) continue;
      if (!f) continue;
      const extension = f.name.split(".").pop()?.toLowerCase() || "";
      if (!allowed.includes(f.type) && !["jpg", "jpeg", "png", "webp", "pdf", "doc", "docx"].includes(extension)) {
        setError("Only JPG, JPEG, PNG, WebP, PDF, DOC and DOCX attachments are supported.");
        return;
      }
      if (f.size > 10 * 1024 * 1024) {
        setError("Each attachment must be smaller than 10 MB.");
        return;
      }
      valid.push(f);
      validPreviews.push(URL.createObjectURL(f));
    }

    setFiles((prev) => [...prev, ...valid]);
    setPreviews((prev) => [...prev, ...validPreviews]);
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
    setPreviews((prev) => {
      if (prev[idx]) URL.revokeObjectURL(prev[idx]!);
      return prev.filter((_, i) => i !== idx);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim() || description.trim().length < 2) {
      setError("Please provide a valid progress description.");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const form = new FormData();
      form.append("description", description.trim());
      if (remarks.trim()) form.append("remarks", remarks.trim());
      if (selectedSubStageId) form.append("subStageId", selectedSubStageId);
      for (const f of files) {
        form.append("photos", f);
      }

      await api(`/site/stages/${stage.projectId}/${stage.id}/progress`, { method: "POST", body: form });
      onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to submit stage progress update");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="erp-modal-surface bg-white max-w-lg w-full p-6 shadow-xl relative my-8">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-stone-400 hover:text-stone-700"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2 mb-4">
          <div className="p-2 bg-stone-100 rounded-md">
            <Upload className="w-5 h-5 text-stone-800" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-stone-900">Update Stage Progress</h2>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-md flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3 p-3 bg-stone-50 rounded-md border border-stone-200 text-xs">
            <div>
              <span className="text-stone-400 block font-medium">Project</span>
              <span className="font-bold text-stone-800">{stage.projectName}</span>
            </div>
            <div>
              <span className="text-stone-400 block font-medium">Stage</span>
              <span className="font-bold text-stone-800">{stage.stageName}</span>
            </div>
          </div>

          {stage.subStages && stage.subStages.length > 0 && (
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Sub-Stage (Optional)
              </label>
              <select
                value={selectedSubStageId}
                onChange={(e) => setSelectedSubStageId(e.target.value)}
                className="w-full text-xs border border-stone-300 rounded-md p-2 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="">Entire Stage / General Progress</option>
                {stage.subStages.map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {sub.name} {sub.departmentName ? `(${sub.departmentName})` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Progress Description <span className="text-red-500">*</span>
            </label>
            <textarea
              rows={3}
              placeholder="Describe current work done, status of materials, and activities completed..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Remarks (Optional)
            </label>
            <input
              type="text"
              placeholder="Any additional notes or site observations..."
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2 focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>

          {/* Photo Upload with Previews */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Upload Site Photographs
            </label>
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-stone-300 rounded-md p-4 text-center cursor-pointer hover:border-stone-400 bg-stone-50/50 transition-colors"
            >
              <Camera className="w-6 h-6 mx-auto text-stone-400 mb-1" />
              <p className="text-xs text-stone-600 font-medium">Click to select site photographs</p>
              <p className="text-[11px] text-stone-400 mt-0.5">JPG, PNG, or WEBP up to 10 MB each</p>
              <input
                ref={fileInputRef}
                type="file"
                multiple
accept="image/jpeg,image/png,image/webp,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx"
                onChange={(e) => handleFiles(e.target.files)}
                className="hidden"
              />
            </div>

            {previews.length > 0 && (
              <div className="grid grid-cols-4 gap-2 mt-3">
                {previews.map((src, i) => (
                  <div key={i} className="relative group rounded-md overflow-hidden border border-stone-200 aspect-square">
                    {files[i]?.type === "application/pdf" || files[i]?.type.includes("word") ? <div className="flex h-full w-full items-center justify-center text-[#345CF4]"><FileText className="h-7 w-7" /></div> : <img src={src} alt="Preview" className="w-full h-full object-cover" />}
                    <button
                      type="button"
                      onClick={() => removeFile(i)}
                      className="absolute top-1 right-1 bg-black/70 text-white rounded-full p-1 opacity-80 hover:opacity-100"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-stone-200">
            <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Uploading..." : "Submit Progress Update"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL 2: Request Completion Modal
// ---------------------------------------------------------------------------
export function RequestCompletionModal({
  stage,
  submission = null,
  adminCompletion = false,
  onClose,
  onSuccess,
}: {
  stage: {
    id: string;
    projectId: string;
    projectName: string;
    stageName: string;
    subStages?: Array<{
      id: string;
      name: string;
      status: string;
      departmentName?: string | null;
    }>;
  };
  submission?: PendingSubmission | null;
  adminCompletion?: boolean;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const isEditing = Boolean(submission?.id);
  const [actualCompletionDate, setActualCompletionDate] = useState(localIsoDate());
  const [remarks, setRemarks] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [existingEvidence, setExistingEvidence] = useState<Array<{ id: string; fileName?: string; contentType?: string }>>([]);
  const [attachmentPreview, setAttachmentPreview] = useState<{ urls: string[]; index: number; details: ImagePreviewDetails[] } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{
    stageName: string;
    departmentName: string;
    startDate: string | null;
    endDate: string | null;
    totalWorkingDays: number;
    totalTasks: number;
    completedTasks: number;
    pendingTasks: number;
    totalEmployees: number;
    totalLabourers: number;
    hasPendingRequest: boolean;
    clientStageApprovalRequired: boolean;
  } | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const captureInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    setLoadingSummary(true);
    const request = submission?.id
      ? api<any>(`/site/stages/submissions/${submission.id}/details`)
      : api<any>(`/site/stages/${stage.projectId}/${stage.id}/completion-summary`);
    request
      .then((result) => {
        if (!active) return;
        if (submission?.id) {
          setRemarks(result.remarks || "");
          setActualCompletionDate(result.actualCompletionDate || localIsoDate());
          setExistingEvidence(result.evidence || []);
          setSummary({
            stageName: result.stageName || stage.stageName,
            departmentName: result.departmentName || "General",
            ...result.summary,
            hasPendingRequest: true,
          });
        } else {
          setSummary(result);
        }
      })
      .catch((err: any) => {
        if (active) setError(err?.error?.message || err?.message || "Unable to calculate the stage completion summary");
      })
      .finally(() => {
        if (active) setLoadingSummary(false);
      });
    return () => {
      active = false;
    };
  }, [stage.id, stage.projectId, stage.stageName, submission?.id]);

  const handleFiles = (newFiles: FileList | null) => {
    if (!newFiles) return;
    setError(null);
    const valid: File[] = [];
    const validPreviews: string[] = [];

    const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream", "application/zip"];
    for (let i = 0; i < newFiles.length; i++) {
      const f = newFiles[i];
      if (!f) continue;
      const extension = f.name.split(".").pop()?.toLowerCase() || "";
      if (!allowed.includes(f.type) && !["jpg", "jpeg", "png", "webp", "pdf", "doc", "docx"].includes(extension)) {
        setError("Only JPG, JPEG, PNG, WebP, PDF, DOC and DOCX attachments are supported.");
        return;
      }
      if (f.size > 10 * 1024 * 1024) {
        setError("Each photo must be smaller than 10 MB.");
        return;
      }
      valid.push(f);
      validPreviews.push(URL.createObjectURL(f));
    }

    setFiles((prev) => [...prev, ...valid]);
    setPreviews((prev) => [...prev, ...validPreviews]);
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
    setPreviews((prev) => {
      if (prev[idx]) URL.revokeObjectURL(prev[idx]!);
      return prev.filter((_, i) => i !== idx);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const adminCompletionAction = adminCompletion ? submitter?.value : undefined;
    if (!remarks.trim() || remarks.trim().length < 2) {
      setError("Please provide final notes (minimum 2 characters).");
      return;
    }
    if (!summary || summary.pendingTasks > 0) {
      setError("Complete all pending tasks before requesting stage completion.");
      return;
    }
    if (summary.hasPendingRequest && !isEditing) {
      setError("A completion request is already pending approval for this stage.");
      return;
    }
    if (files.length + existingEvidence.length === 0) {
      setError("At least one stage attachment is required to request stage completion.");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const form = new FormData();
      form.append("actualCompletionDate", actualCompletionDate);
      form.append("remarks", remarks.trim());
      form.append("idempotencyKey", crypto.randomUUID());
      if (adminCompletionAction) form.append("adminCompletionAction", adminCompletionAction);
      if (isEditing) form.append("retainedEvidenceIds", JSON.stringify(existingEvidence.map((item) => item.id)));
      for (const f of files) {
        form.append("evidence", f);
      }

      await api(
        isEditing ? `/site/stages/submissions/${submission!.id}` : `/site/stages/${stage.projectId}/${stage.id}/submissions`,
        { method: isEditing ? "PUT" : "POST", body: form },
      );
      onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to submit completion request");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelRequest = async () => {
    if (!submission?.id || submitting) return;
    if (!window.confirm("Cancel this stage completion request?")) return;
    try {
      setSubmitting(true);
      setError(null);
      await api(`/site/stages/submissions/${submission.id}/cancel`, { method: "POST" });
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to cancel completion request");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/50 p-3 sm:p-4">
      <div className="erp-modal-surface relative my-4 max-h-[calc(100vh-1.5rem)] w-full max-w-2xl overflow-y-auto bg-white p-4 shadow-xl sm:my-8 sm:p-6">
        <button
          onClick={onClose}
          className="absolute right-4 top-4 rounded-md p-1 text-stone-400 transition hover:bg-stone-100 hover:text-stone-700"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="mb-5 flex items-center gap-2.5 pr-8">
          <div className="rounded-lg bg-blue-50 p-2.5">
            <CheckCircle2 className="h-5 w-5 text-[#345CF4]" />
          </div>
          <div>
            <h2 className="text-base font-bold text-stone-900 sm:text-lg">Stage Completion Summary</h2>
            <p className="text-[11px] text-stone-500">{isEditing ? "Update your pending completion request." : "Review the completed stage details before submitting."}</p>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-md flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 sm:space-y-5">
          <div className="rounded-xl border border-blue-100 bg-blue-50/40 p-3 sm:p-4">
            {loadingSummary ? (
              <p className="py-4 text-center text-xs text-stone-500">Calculating stage summary...</p>
            ) : summary ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
                {[
                  ["Stage", summary.stageName],
                  ["Department", summary.departmentName],
                  ["Start Date", summary.startDate ? formatDate(toLocalIsoDate(summary.startDate)) : "N/A"],
                  ["End Date", summary.endDate ? formatDate(toLocalIsoDate(summary.endDate)) : "N/A"],
                  ["Working days", summary.totalWorkingDays],
                  ["Total tasks", summary.totalTasks],
                  ["Employees involved", summary.totalEmployees],
                  ["Labourers involved", summary.totalLabourers],
                ].map(([label, value]) => (
                  <div key={String(label)} className="min-w-0 rounded-lg border border-blue-100/80 bg-white/80 px-2.5 py-2.5 sm:px-3">
                    <span className="block text-[10px] font-medium uppercase tracking-wide text-stone-400">{label}</span>
                    <span className="mt-0.5 block break-words text-sm font-bold leading-5 text-stone-800">{value}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {summary && summary.pendingTasks > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
              {summary.pendingTasks} pending task{summary.pendingTasks === 1 ? " remains" : "s remain"}. Complete all tasks before submitting this request.
            </div>
          )}
          {summary?.hasPendingRequest && !isEditing && (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
              A completion request is already pending approval for this stage.
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">
              Final Notes <span className="text-red-500">*</span>
            </label>
            <textarea
              rows={4}
              placeholder="Add final completion notes, quality checks, and verification details..."
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              className="w-full resize-none rounded-xl border border-stone-200 bg-stone-50/50 px-3 py-2.5 text-xs text-stone-900 placeholder:text-stone-400 focus:border-[#345CF4] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#345CF4]/15"
              required
            />
          </div>

          {/* Photo Evidence is REQUIRED for Completion */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">
              Stage Completion Attachments <span className="text-red-500">*</span>
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button type="button" onClick={() => fileInputRef.current?.click()} className="flex items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50/60 px-3 py-2.5 text-xs font-semibold text-[#345CF4] transition hover:border-[#345CF4]/50 hover:bg-blue-50">
                <Upload className="h-4 w-4" /> Upload Files
              </button>
              <button type="button" onClick={() => captureInputRef.current?.click()} className="flex items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50/60 px-3 py-2.5 text-xs font-semibold text-[#345CF4] transition hover:border-[#345CF4]/50 hover:bg-blue-50">
                <Camera className="h-4 w-4" /> Capture Image
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
accept="image/jpeg,image/png,image/webp,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx"
                onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }}
                className="hidden"
              />
              <input ref={captureInputRef} type="file" multiple accept="image/*" capture="environment" onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }} className="hidden" />
            </div>

            {previews.length > 0 && (
              <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
                {previews.map((src, i) => (
                  <div key={i} className="group relative aspect-square overflow-hidden rounded-lg border border-stone-200 bg-stone-50">
                    {files[i]?.type === "application/pdf" || files[i]?.type.includes("word") ? <div className="flex h-full w-full items-center justify-center text-[#345CF4]"><FileText className="h-7 w-7" /></div> : <img src={src} alt={`Final picture ${i + 1}`} className="h-full w-full object-cover" />}
                    <button
                      type="button"
                      onClick={() => removeFile(i)}
                      aria-label={`Remove final picture ${i + 1}`}
                      className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-white transition hover:bg-red-600"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {existingEvidence.length > 0 && (
              <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
                {existingEvidence.map((photo, i) => {
                  const url = `${API_URL}/api/site/stage-evidence/${photo.id}`;
                  const isDocument = photo.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(photo.fileName || "");
                  return (
                  <div key={photo.id} className="group relative aspect-square overflow-hidden rounded-lg border border-stone-200 bg-stone-50">
                    <button type="button" className="h-full w-full" onClick={() => setAttachmentPreview({ urls: existingEvidence.map((item) => `${API_URL}/api/site/stage-evidence/${item.id}`), index: i, details: existingEvidence.map((item) => ({ fileName: item.fileName, contentType: item.contentType })) })}>
                      {isDocument ? <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#345CF4]"><FileText className="h-7 w-7" /><span className="max-w-full truncate px-1 text-[10px] text-stone-600">{photo.fileName || "Document"}</span></div> : <img src={url} alt={photo.fileName || `Stage attachment ${i + 1}`} className="h-full w-full object-cover" />}
                    </button>
                    <button type="button" onClick={() => setExistingEvidence((current) => current.filter((item) => item.id !== photo.id))} aria-label={`Remove final picture ${i + 1}`} className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-white transition hover:bg-red-600">
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-stone-100 pt-4 sm:flex-row sm:items-center sm:justify-end">
            {isEditing && (
              <Button type="button" variant="secondary" onClick={() => void handleCancelRequest()} disabled={submitting} className="h-9 border border-red-200 bg-white px-4 text-xs font-semibold text-red-700 hover:bg-red-50 sm:mr-auto">
                Cancel Request
              </Button>
            )}
            {!isEditing && !adminCompletion && (
              <Button type="button" variant="secondary" onClick={onClose} disabled={submitting} className="h-9 border border-stone-300 bg-white px-4 text-xs font-semibold text-stone-700 hover:bg-stone-50">
                Cancel
              </Button>
            )}
            {adminCompletion && !isEditing ? <>
              <Button type="button" variant="secondary" onClick={onClose} disabled={submitting} className="h-8 px-4 text-xs font-semibold border-stone-300 text-stone-700 hover:bg-stone-50">
                Cancel
              </Button>
              <Button type="submit" value="SEND_TO_CLIENT" disabled={submitting || loadingSummary || !summary || summary.pendingTasks > 0 || summary.hasPendingRequest} className="h-8 px-4 text-xs font-semibold bg-[#345CF4] hover:bg-[#2347D6] text-white">
                {submitting ? "Saving..." : "Complete & Send to Client"}
              </Button>
              <Button type="submit" value="APPROVE_ON_BEHALF" disabled={submitting || loadingSummary || !summary || summary.pendingTasks > 0 || summary.hasPendingRequest} className="h-8 px-4 text-xs font-semibold bg-[#345CF4] hover:bg-[#2347D6] text-white">
                {submitting ? "Saving..." : "Complete & Approve on Behalf of Client"}
              </Button>
            </> : (
              <Button type="submit" disabled={submitting || loadingSummary || !summary || summary.pendingTasks > 0 || (summary.hasPendingRequest && !isEditing)} className="h-9 bg-[#345CF4] px-4 text-xs font-semibold text-white hover:bg-[#2347D6]">
                {submitting ? "Submitting..." : isEditing ? "Update Request" : "Submit Request"}
              </Button>
            )}
          </div>
        </form>
      </div>
      <ImagePreviewLightbox
        lightboxState={attachmentPreview}
        onClose={() => setAttachmentPreview(null)}
        onPrev={() => setAttachmentPreview((current) => current ? { ...current, index: Math.max(0, current.index - 1) } : null)}
        onNext={() => setAttachmentPreview((current) => current ? { ...current, index: Math.min(current.urls.length - 1, current.index + 1) } : null)}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL 3: Admin Review Submission Modal
// ---------------------------------------------------------------------------
function ReviewSubmissionModal({
  stage,
  submission,
  onClose,
  onSuccess,
}: {
  stage: StageItem;
  submission: PendingSubmission;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { user } = useAuth();
  const canReviewNormally = submission.status === "AWAITING_APPROVAL" && submission.submittedById !== user?.id;
  const [evidencePhotos, setEvidencePhotos] = useState<any[]>([]);
  const [historyUpdates, setHistoryUpdates] = useState<any[]>([]);
  const [loadingDetails, setLoadingDetails] = useState(true);
  const [rejectionReason, setRejectionReason] = useState("");
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [evidencePreview, setEvidencePreview] = useState<{ urls: string[]; index: number; details: ImagePreviewDetails[] } | null>(null);

  useEffect(() => {
    const loadDetails = async () => {
      try {
        setLoadingDetails(true);
        const res = await api<any>(`/site/stages/${stage.projectId}`);
        const photos = (res.photos ?? []).filter((p: any) => p.projectStageId === stage.id);
        const evidence = (res.evidence ?? []).filter((e: any) => e.submissionId === submission.id);
        const updates = (res.progressUpdates ?? []).filter((u: any) => u.projectStageId === stage.id);

        setEvidencePhotos([...photos, ...evidence]);
        setHistoryUpdates(updates);
      } catch (err) {
        console.error("Failed to load submission details", err);
      } finally {
        setLoadingDetails(false);
      }
    };
    loadDetails();
  }, [stage.id, stage.projectId, submission.id]);

  const handleDecision = async (decision: "APPROVE" | "REDO", overrideReason?: string) => {
    if (decision === "REDO" && (!rejectionReason.trim() || rejectionReason.trim().length < 2)) {
      setError("Please provide a redo reason (minimum 2 characters).");
      return;
    }

    try {
      setProcessing(true);
      setError(null);
      await api(`/site/reviews/stages/${submission.id}`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          remarks: decision === "APPROVE" ? overrideReason ?? "Approved by administrator" : rejectionReason.trim(),
          idempotencyKey: crypto.randomUUID(),
          onBehalfOfClient: Boolean(overrideReason),
        }),
      });
      window.dispatchEvent(new CustomEvent("action-required-updated"));
      onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to process review decision");
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="erp-modal-surface bg-white max-w-2xl w-full p-6 shadow-xl relative my-8">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-stone-400 hover:text-stone-700"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2 mb-4">
          <div className="p-2 bg-amber-100 rounded-md">
            <Clock className="w-5 h-5 text-amber-800" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-stone-900">Review Stage Completion Request</h2>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-md flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          {/* Metadata Card */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 bg-stone-50 rounded-md border border-stone-200 text-xs">
            <div>
              <span className="text-stone-400 block font-medium">Project</span>
              <span className="font-bold text-stone-800">{stage.projectName}</span>
            </div>
            <div>
              <span className="text-stone-400 block font-medium">Client</span>
              <span className="font-bold text-stone-800">{stage.clientName}</span>
            </div>
            <div>
              <span className="text-stone-400 block font-medium">Stage</span>
              <span className="font-bold text-stone-800">{stage.stageName}</span>
            </div>
            <div>
              <span className="text-stone-400 block font-medium">Submitted By</span>
              <span className="font-bold text-stone-800">{submission.submittedByName}</span>
            </div>
          </div>

          <div className="p-3 bg-amber-50/60 rounded-md border border-amber-200 text-xs space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-bold text-amber-950">Employee Completion Remarks:</span>
              <span className="text-amber-700 text-[11px]">
                Completed on {formatDate(submission.actualCompletionDate)}
              </span>
            </div>
            <p className="text-amber-900">{submission.remarks}</p>
          </div>

          {/* Stage completion attachment gallery */}
          <div>
            <h4 className="text-xs font-bold text-stone-800 uppercase tracking-wider mb-2 flex items-center gap-1.5">
              <Camera className="w-3.5 h-3.5 text-stone-500" />
              Stage Completion Attachments ({evidencePhotos.length})
            </h4>

            {loadingDetails ? (
              <p className="text-xs text-stone-400 py-4 text-center">Loading evidence photos...</p>
            ) : evidencePhotos.length === 0 ? (
              <p className="text-xs text-stone-500 italic p-3 bg-stone-50 rounded border border-stone-200 text-center">
                No attachments attached to this request.
              </p>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-48 overflow-y-auto p-1">
                {evidencePhotos.map((photo, i) => {
                  const url = photo.submissionId
                    ? `${API_URL}/api/site/stage-evidence/${photo.id}`
                    : `${API_URL}/api/site/stage-photos/${photo.id}`;
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setEvidencePreview({
                        urls: evidencePhotos.map((item) => item.submissionId ? `${API_URL}/api/site/stage-evidence/${item.id}` : `${API_URL}/api/site/stage-photos/${item.id}`),
                        index: i,
                        details: evidencePhotos.map((item) => ({ fileName: item.fileName, contentType: item.contentType })),
                      })}
                      className="group relative rounded-md overflow-hidden border border-stone-200 aspect-square block bg-stone-100"
                    >
                      {photo.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(photo.fileName || "") ? <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1 text-[#345CF4]"><FileText className="h-7 w-7" /><span className="max-w-full truncate text-[10px] text-stone-600">{photo.fileName || "Document"}</span></div> : <img src={url} alt={photo.fileName} className="w-full h-full object-cover" />}
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-[10px] font-medium p-1 text-center">
                        View Attachment
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Historical Updates */}
          {historyUpdates.length > 0 && (
            <div>
              <h4 className="text-xs font-bold text-stone-800 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-stone-500" />
                Historical Updates ({historyUpdates.length})
              </h4>
              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {historyUpdates.map((upd, i) => (
                  <div key={i} className="p-2 bg-stone-50 rounded border border-stone-200 text-xs">
                    <div className="flex items-center justify-between text-stone-500 text-[10px]">
                      <span>{upd.submittedBy}</span>
                      <span>{formatDateTime(upd.createdAt)}</span>
                    </div>
                    <p className="text-stone-800 mt-0.5">{upd.description}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Redo reason input */}
          {showRejectForm && (
            <div className="p-3 bg-red-50 rounded-md border border-red-200 space-y-2">
              <label className="block text-xs font-bold text-red-800">
                Reason for Redo <span className="text-red-600">*</span>
              </label>
              <textarea
                rows={2}
                placeholder="Explain what work needs to be completed or corrected..."
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                className="w-full text-xs border border-red-300 rounded p-2 focus:outline-none focus:ring-1 focus:ring-red-600 bg-white"
                required
              />
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-between pt-3 border-t border-stone-200">
            <Button type="button" variant="ghost" onClick={onClose} disabled={processing}>
              Cancel
            </Button>

            <div className="flex items-center gap-2">
              {canReviewNormally && (!showRejectForm ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setShowRejectForm(true)}
                  disabled={processing}
                  className="text-red-700 hover:bg-red-50"
                >
                  Request Redo
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="danger"
                  onClick={() => handleDecision("REDO")}
                  disabled={processing}
                >
                  {processing ? "Submitting..." : "Confirm Request Redo"}
                </Button>
              ))}

              {canReviewNormally && <Button
                type="button"
                onClick={() => handleDecision("APPROVE")}
                disabled={processing}
                className="bg-emerald-700 hover:bg-emerald-800 text-white"
              >
                {processing ? "Approving..." : "Approve Completion"}
              </Button>}
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  const reason = window.prompt("Enter a reason for approving this stage on behalf of the client.")?.trim();
                  if (reason) void handleDecision("APPROVE", reason);
                }}
                disabled={processing}
                className="border-emerald-300 text-emerald-700 hover:bg-emerald-50"
              >
                Approve on Behalf of Client
              </Button>
            </div>
          </div>
        </div>
      </div>
      <ImagePreviewLightbox
        lightboxState={evidencePreview}
        onClose={() => setEvidencePreview(null)}
        onPrev={() => setEvidencePreview((current) => current ? { ...current, index: Math.max(0, current.index - 1) } : null)}
        onNext={() => setEvidencePreview((current) => current ? { ...current, index: Math.min(current.urls.length - 1, current.index + 1) } : null)}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL 4: Photo Gallery Modal
// ---------------------------------------------------------------------------
export function PhotoGalleryModal({
  stage,
  onClose,
  onPreview,
}: {
  stage: { id: string; projectId: string; stageName?: string; sequence?: number; projectName?: string } | any;
  onClose: () => void;
  onPreview: (url: string, allUrls?: string[], index?: number, details?: ImagePreviewDetails[]) => void;
}) {
  const [photos, setPhotos] = useState<
    Array<{
      id: string;
      fileName: string;
      createdAt: string;
      taskName: string;
      description?: string;
      isApproved?: boolean;
      url: string;
    }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const fetchPhotos = async () => {
      try {
        setLoading(true);
        setLoadError(null);
        const projectId = stage.projectId || stage.project_id;
        const stageId = stage.id || stage.stageId || stage.projectStageId;
        if (!projectId || !stageId) throw new Error("Stage gallery identifiers are unavailable");
        const historyParams = new URLSearchParams({ projectId, stageId, stageGallery: "true" });
        const taskUpdatesRes = await api<{ items: any[] }>(
          `/tasks/daily-updates?${historyParams.toString()}`,
        );

        const taskPhotos: any[] = [];
        for (const u of taskUpdatesRes.items ?? []) {
          if ((u.projectStageId || u.project_stage_id) === stageId) {
            for (const tp of collectTaskPhotos(u.photos, [], API_URL)) {
              taskPhotos.push({
                id: tp.id,
                fileName: tp.fileName || "Task Update Photo",
                createdAt: u.submissionDate || tp.submissionDate || tp.createdAt || u.createdAt,
                taskName: u.taskTitle || u.title || u.taskName || "Task Update",
                description: u.remarks || undefined,
                isApproved: false,
                url: tp.url,
              });
            }
          }
        }

        setPhotos(taskPhotos);
      } catch (err) {
        console.error("Failed to load stage photos", err);
        setPhotos([]);
        setLoadError(err instanceof Error ? err.message : "Unable to load stage images");
      } finally {
        setLoading(false);
      }
    };
    fetchPhotos();
  }, [stage.id, stage.projectId, stage.project_id, stage.stageId, stage.projectStageId]);

  // Group photos by date, newest date first
  const dateGroups = useMemo(() => {
    const sorted = [...photos].sort((a, b) => {
      const timeA = new Date(a.createdAt || 0).getTime();
      const timeB = new Date(b.createdAt || 0).getTime();
      return timeB - timeA;
    });

    const groupsMap = new Map<string, typeof photos>();
    for (const photo of sorted) {
      const dateKey = (photo.createdAt || "").slice(0, 10) || "Unknown Date";
      if (!groupsMap.has(dateKey)) {
        groupsMap.set(dateKey, []);
      }
      groupsMap.get(dateKey)!.push(photo);
    }

    return Array.from(groupsMap.entries()).reverse().map(([dateStr, items], dayIndex) => ({
        dateStr,
        displayDate: dateStr !== "Unknown Date" ? formatDate(dateStr) : "Earlier Uploads",
        dayNumber: dayIndex + 1,
        items,
      }));
  }, [photos]);

  const stageGalleryPhotos = useMemo(
    () => dateGroups.flatMap((group) => group.items),
    [dateGroups],
  );
  const departmentName = stage.departmentName || stage.department_name || stage.department?.name;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="erp-modal-surface bg-white max-w-3xl w-full p-5 sm:p-6 shadow-2xl relative my-8 border border-stone-200">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-stone-400 hover:text-stone-700 p-1.5 rounded-lg hover:bg-stone-100 transition cursor-pointer"
          aria-label="Close Gallery"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5 pr-10">
          <div className="p-2.5 bg-[#345CF4]/10 rounded-xl text-[#345CF4] shrink-0">
            <Camera className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-stone-100 text-stone-700 uppercase tracking-wider">
                Stage {stage.sequence}
              </span>
              <h2 className="min-w-0 text-base font-bold text-stone-900 sm:text-lg">
                {stage.stageName || stage.name || stage.name_snapshot || "Stage"} — Gallery
              </h2>
              {departmentName && (
                <span className="max-w-[11rem] truncate rounded border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] font-semibold text-stone-600" title={departmentName}>
                  {departmentName}
                </span>
              )}
            </div>
            <p className="text-xs text-stone-500 truncate mt-0.5">
              {(stage.projectName || "")} {photos.length > 0 && `• ${photos.length} ${photos.length === 1 ? "image" : "images"}`}
            </p>
          </div>
        </div>

        {loading ? (
          <div className="py-16 text-center text-stone-400">
            <Loader2 className="w-6 h-6 mx-auto mb-2 animate-spin text-[#345CF4]" />
            <p className="text-xs font-medium">Loading photographs…</p>
          </div>
        ) : loadError ? (
          <div className="py-16 text-center text-stone-500">
            <Camera className="w-10 h-10 mx-auto mb-2 opacity-30 text-stone-400" />
            <p className="text-sm font-semibold text-stone-700">Unable to load stage images</p>
            <p className="mt-1 text-xs text-stone-400">{loadError}</p>
          </div>
        ) : photos.length === 0 ? (
          <div className="py-16 text-center text-stone-400">
            <Camera className="w-10 h-10 mx-auto mb-2 opacity-30 text-stone-400" />
            <p className="text-sm font-semibold text-stone-700">No images available</p>
            <p className="text-xs text-stone-400 mt-1">
              Photos submitted with this stage's task updates will appear here.
            </p>
          </div>
        ) : (
          <div className="space-y-6 max-h-[60vh] overflow-y-auto pr-1">
            {dateGroups.map((group) => (
              <div key={group.dateStr} className="space-y-2.5">
                <div className="sticky top-0 z-10 bg-white/95 backdrop-blur-xs py-1.5 border-b border-stone-100 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-3.5 h-3.5 text-[#345CF4]" />
                    <span className="text-xs font-bold text-stone-800">Day {group.dayNumber} · {group.displayDate}</span>
                  </div>
                  <span className="text-[11px] font-medium text-stone-400">
                    {group.items.length} {group.items.length === 1 ? "image" : "images"}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                  {group.items.map((p) => (
                    <div key={p.id} className="min-w-0">
                      <div
                        role="button"
                        tabIndex={0}
                      onClick={() => {
                          const imageUrls = stageGalleryPhotos.map((item) => item.url);
                          const details = stageGalleryPhotos.map((item) => ({ activityName: item.taskName, description: item.description, uploadedAt: item.createdAt }));
                          onPreview(p.url, imageUrls, stageGalleryPhotos.indexOf(p), details);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                            const imageUrls = stageGalleryPhotos.map((item) => item.url);
                            const details = stageGalleryPhotos.map((item) => ({ activityName: item.taskName, description: item.description, uploadedAt: item.createdAt }));
                            onPreview(p.url, imageUrls, stageGalleryPhotos.indexOf(p), details);
                        }
                      }}
                        className="group relative aspect-square cursor-pointer overflow-hidden rounded-xl border border-stone-200 bg-stone-100 shadow-2xs transition-all hover:border-[#345CF4]/50 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-[#345CF4]"
                    >
                      <img
                        src={p.url}
                        alt={p.fileName}
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                        loading="lazy"
                      />
                      </div>
                      <p className="mt-1 truncate text-[11px] font-medium text-stone-600" title={p.taskName}>{p.taskName}</p>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="flex justify-end pt-4 border-t border-stone-200 mt-4">
          <Button variant="secondary" onClick={onClose} className="text-xs h-8 px-4 font-semibold">
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Compact Add Task Modal (Role-based assignment)
// ---------------------------------------------------------------------------
export function CreateStageTaskModal({
  stage,
  onClose,
  onSuccess,
}: {
  stage: { id: string; projectId: string; projectName: string; stageName: string };
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [assigneeOption, setAssigneeOption] = useState<string>("MYSELF");
  const [selectedLabourIds, setSelectedLabourIds] = useState<string[]>([]);
  const [assigneeData, setAssigneeData] = useState<{
    isAdmin: boolean;
    myself: { id: string; name: string } | null;
    employees: Array<{ id: string; fullName: string; designation?: string }>;
    labourers: Array<{ id: string; name: string; roleName?: string }>;
  } | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loadAssignees = async () => {
      try {
        setLoadingOptions(true);
        const res = await api<{
          isAdmin: boolean;
          myself: { id: string; name: string } | null;
          employees: Array<{ id: string; fullName: string; designation?: string }>;
          labourers: Array<{ id: string; name: string; roleName?: string }>;
        }>(`/tasks/assignee-options?projectId=${stage.projectId}&stageId=${stage.id}`);

        if (!cancelled && res) {
          setAssigneeData(res);
          if (res.isAdmin) {
            if (res.employees && res.employees.length > 0 && res.employees[0]) {
              setAssigneeOption(`EMP:${res.employees[0].id}`);
            } else {
              setAssigneeOption("");
            }
          } else {
            setAssigneeOption("MYSELF");
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          console.error("Failed to load assignee options", err);
          setError(err?.error?.message || err?.message || "Failed to load assignee options");
        }
      } finally {
        if (!cancelled) setLoadingOptions(false);
      }
    };
    loadAssignees();
    return () => {
      cancelled = true;
    };
  }, [stage.projectId, stage.id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Task title is required");
      return;
    }

    let assignedType: "EMPLOYEE" | "LABOUR" = "EMPLOYEE";
    let assignedEmployeeId: string | null = null;
    let assignedLabourId: string | null = null;
    let assignedLabourIds: string[] = [];

    if (assigneeData?.isAdmin) {
      if (assigneeOption.startsWith("EMP:")) {
        assignedType = "EMPLOYEE";
        assignedEmployeeId = assigneeOption.replace("EMP:", "");
      } else {
        setError("Please select an assigned employee");
        return;
      }
    } else {
      if (selectedLabourIds.length > 0) {
        assignedType = "LABOUR";
        assignedLabourIds = selectedLabourIds;
        assignedLabourId = selectedLabourIds[0] ?? null;
      } else {
        assignedType = "EMPLOYEE";
        assignedEmployeeId = assigneeData?.myself?.id || null;
      }
    }

    try {
      setSubmitting(true);
      setError(null);

      await api("/tasks", {
        method: "POST",
        body: JSON.stringify({
          projectId: stage.projectId,
          projectStageId: stage.id,
          title: trimmedTitle,
          assignedType,
          assignedEmployeeId,
          assignedLabourId,
          assignedLabourIds,
          employeeIds: assignedEmployeeId ? [assignedEmployeeId] : [],
        }),
      });

      await onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to create task");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-3 sm:p-4">
      <div className="erp-modal-surface bg-white max-w-sm sm:max-w-md w-full p-5 sm:p-6 shadow-2xl relative border border-stone-200 animate-in fade-in zoom-in-95 duration-150">
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          className="absolute top-4 right-4 text-stone-400 hover:text-stone-700 p-1 rounded-md transition-colors cursor-pointer"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="mb-4">
          <h2 className="text-base sm:text-lg font-bold text-stone-900">Add Task</h2>
          <p className="text-xs text-stone-500 mt-0.5 truncate">
            {stage.stageName} • {stage.projectName}
          </p>
        </div>

        {error && (
          <div className="p-3 bg-red-50 text-red-700 text-xs rounded-lg border border-red-200 mb-4 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
            <span className="flex-1 leading-relaxed break-words">{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1.5">
              Task Title <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              autoFocus
              value={title}
              disabled={submitting}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Enter task title"
              className="w-full text-xs sm:text-sm border border-stone-300 rounded-md p-2.5 bg-white text-stone-900 placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-[#345CF4] focus:border-[#345CF4] disabled:opacity-50"
            />
          </div>

          {loadingOptions ? (
            <div className="flex items-center gap-2 p-2.5 text-xs text-stone-500 border border-stone-300 rounded-md bg-stone-50">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#345CF4]" />
              <span>Loading eligible assignees...</span>
            </div>
          ) : assigneeData?.isAdmin ? (
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                Assign To <span className="text-red-500">*</span>
              </label>
              <select
                value={assigneeOption}
                disabled={submitting}
                onChange={(e) => setAssigneeOption(e.target.value)}
                className="w-full text-xs sm:text-sm border border-stone-300 rounded-md p-2.5 bg-white text-stone-900 focus:outline-none focus:ring-2 focus:ring-[#345CF4] focus:border-[#345CF4] disabled:opacity-50"
              >
                {assigneeData.employees && assigneeData.employees.length > 0 ? (
                  assigneeData.employees.map((emp) => (
                    <option key={emp.id} value={`EMP:${emp.id}`}>
                      {emp.fullName}{emp.designation ? ` (${emp.designation})` : ""}
                    </option>
                  ))
                ) : (
                  <option value="" disabled>No active employees assigned to this stage</option>
                )}
              </select>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Assign Labourers
              </label>
              <p className="text-[11px] text-stone-500 mb-2">
                Select labourers or leave blank to assign to yourself.
              </p>
              {assigneeData?.labourers && assigneeData.labourers.length > 0 ? (
                <div className="max-h-44 overflow-y-auto border border-stone-200 rounded-md p-2 space-y-1.5 bg-stone-50/50">
                  {assigneeData.labourers.map((labour) => {
                    const isChecked = selectedLabourIds.includes(labour.id);
                    return (
                      <label
                        key={labour.id}
                        className="flex items-center gap-2.5 p-1.5 rounded hover:bg-stone-100 cursor-pointer text-xs text-stone-800 transition-colors"
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={submitting}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedLabourIds((prev) => [...prev, labour.id]);
                            } else {
                              setSelectedLabourIds((prev) => prev.filter((id) => id !== labour.id));
                            }
                          }}
                          className="rounded border-stone-300 text-[#345CF4] focus:ring-[#345CF4] h-3.5 w-3.5 cursor-pointer"
                        />
                        <span className="font-medium text-stone-800">
                          {labour.name}
                        </span>
                        {labour.roleName && (
                          <span className="text-[11px] text-stone-500">
                            ({labour.roleName})
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              ) : (
                <div className="p-2.5 rounded-md border border-stone-200 bg-stone-50 text-xs text-stone-500">
                  No labourers assigned to this project. This task will be assigned to you.
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-stone-100">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={submitting}
              className="text-xs h-9 px-4 cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || !title.trim() || (assigneeData?.isAdmin && !assigneeOption)}
              className="text-xs h-9 px-4 bg-[#345CF4] hover:bg-[#2347D6] text-white font-medium cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  Adding...
                </>
              ) : (
                "Add Task"
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL 5: Add Today Task Modal
// ---------------------------------------------------------------------------
export function AddTodayTaskModal({
  stage,
  onClose,
  onSuccess,
}: {
  stage: { id: string; projectId: string; projectName: string; stageName: string };
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { user } = useAuth();
  const [title, setTitle] = useState("");
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const [remarks, setRemarks] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [assignedTasks, setAssignedTasks] = useState<any[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  // Generate today date in DD-MM-YYYY format
  const today = new Date();
  const day = String(today.getDate()).padStart(2, "0");
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const year = today.getFullYear();
  const formattedToday = `${day}-${month}-${year}`;
  const autoTitlePlaceholder = `${user?.displayName || "Employee"} - ${formattedToday}`;

  // Fetch tasks assigned to this employee for this project & stage
  useEffect(() => {
    let cancelled = false;
    const loadAssignedTasks = async () => {
      try {
        setLoadingTasks(true);
        const isManager =
          user?.role === "SUPER_ADMIN" ||
          user?.role === "ADMIN" ||
          user?.role === "CIVIL_ENGINEER";
        const query = isManager
          ? `/tasks?projectId=${stage.projectId}&stageId=${stage.id}`
          : `/tasks?projectId=${stage.projectId}&stageId=${stage.id}&assignedToMe=true`;
        const res = (await api(query)) as any;
        if (!cancelled && res.items) {
          const activeTasks = res.items.filter((t: any) => t.status !== "COMPLETED");
          setAssignedTasks(activeTasks);
          if (activeTasks.length === 1 && !selectedTaskId) {
            setSelectedTaskId(activeTasks[0].id);
          }
        }
      } catch {
        // Silently continue if tasks cannot be loaded
      } finally {
        if (!cancelled) setLoadingTasks(false);
      }
    };
    loadAssignedTasks();
    return () => {
      cancelled = true;
    };
  }, [stage.projectId, stage.id, user?.role]);

  const handleFiles = (newFiles: FileList | null) => {
    if (!newFiles) return;
    setError(null);
    const valid: File[] = [];
    const validPreviews: string[] = [];
    const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream", "application/zip"];

    for (let i = 0; i < newFiles.length; i++) {
      const f = newFiles[i];
      if (!f) continue;
      const extension = f.name.split(".").pop()?.toLowerCase() || "";
      if (!allowed.includes(f.type) && !["jpg", "jpeg", "png", "webp", "pdf", "doc", "docx"].includes(extension)) {
        setError("Only JPG, JPEG, PNG, WebP, PDF, DOC and DOCX attachments are supported.");
        return;
      }
      if (f.size > 10 * 1024 * 1024) {
        setError("Each photo must be smaller than 10 MB.");
        return;
      }
      valid.push(f);
      validPreviews.push(URL.createObjectURL(f));
    }

    setFiles((prev) => [...prev, ...valid]);
    setPreviews((prev) => [...prev, ...validPreviews]);
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
    setPreviews((prev) => {
      if (prev[idx]) URL.revokeObjectURL(prev[idx]!);
      return prev.filter((_, i) => i !== idx);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (files.length === 0) {
      setError("Please capture or upload at least one photograph of today's work.");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);

      const form = new FormData();
      form.append("projectId", stage.projectId);
      form.append("projectStageId", stage.id);
      if (selectedTaskId) form.append("taskId", selectedTaskId);
      if (title.trim()) form.append("title", title.trim());
      if (remarks.trim()) form.append("remarks", remarks.trim());

      for (const f of files) {
        form.append("photos", f);
      }

      await api("/tasks/daily-updates", { method: "POST", body: form });
      onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to submit daily task update");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="erp-modal-surface bg-white max-w-lg w-full p-6 shadow-2xl relative my-8 border border-stone-200">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-stone-400 hover:text-stone-700 p-1"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <div className="p-2.5 bg-amber-100 rounded-lg text-amber-800">
            <CalendarPlus className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-stone-900">Add Today Task</h2>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Automatically Selected Project and Stage */}
          <div className="grid grid-cols-2 gap-3 p-3 bg-stone-50 rounded-lg border border-stone-200 text-xs">
            <div>
              <span className="text-stone-400 block font-medium">Project</span>
              <span className="font-bold text-stone-800 truncate block">{stage.projectName}</span>
            </div>
            <div>
              <span className="text-stone-400 block font-medium">Construction Stage</span>
              <span className="font-bold text-stone-800 truncate block">{stage.stageName}</span>
            </div>
          </div>

          {/* Task Title (Optional, with automatic fallback) */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-semibold text-stone-700">
                Task Title (Optional)
              </label>
              <span className="text-[10px] text-stone-400">
                Defaults to: <span className="font-mono text-stone-600">{autoTitlePlaceholder}</span>
              </span>
            </div>
            <input
              type="text"
              placeholder={autoTitlePlaceholder}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>

          {/* Assigned Task Selection (Optional) */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Assigned Task (Optional)
            </label>
            <select
              value={selectedTaskId}
              onChange={(e) => setSelectedTaskId(e.target.value)}
              disabled={loadingTasks}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
            >
              <option value="">-- General Stage Work (No Specific Task) --</option>
              {assignedTasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} [{t.priority}] — {t.status}
                </option>
              ))}
            </select>
            {assignedTasks.length === 0 && !loadingTasks && (
              <p className="text-[11px] text-stone-400 mt-1">
                No tasks currently assigned to you on this stage. Update will be recorded as general work.
              </p>
            )}
          </div>

          {/* Photo Capture & Upload (Required) */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Task Photographs <span className="text-red-500">*</span>
            </label>

            {/* Hidden native inputs for mobile camera and gallery */}
            <input
              ref={cameraInputRef}
              type="file"
accept="image/jpeg,image/png,image/webp,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                handleFiles(e.target.files);
                if (e.target) e.target.value = "";
              }}
            />
            <input
              ref={galleryInputRef}
              type="file"
              multiple
accept="image/jpeg,image/png,image/webp,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx"
              className="hidden"
              onChange={(e) => {
                handleFiles(e.target.files);
                if (e.target) e.target.value = "";
              }}
            />

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="flex items-center justify-center gap-2 p-3 border border-stone-300 rounded-lg hover:bg-stone-50 text-xs font-medium text-stone-700 transition"
              >
                <Camera className="w-4 h-4 text-amber-600" />
                Capture Photo
              </button>
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="flex items-center justify-center gap-2 p-3 border border-stone-300 rounded-lg hover:bg-stone-50 text-xs font-medium text-stone-700 transition"
              >
                <Upload className="w-4 h-4 text-stone-600" />
                Upload Photo
              </button>
            </div>

            {/* Thumbnails preview */}
            {previews.length > 0 ? (
              <div className="grid grid-cols-4 gap-2 mt-3">
                {previews.map((src, i) => (
                  <div key={i} className="relative group rounded-md overflow-hidden border border-stone-200 aspect-square">
                    {files[i]?.type === "application/pdf" || files[i]?.type.includes("word") ? <div className="flex h-full w-full items-center justify-center text-[#345CF4]"><FileText className="h-7 w-7" /></div> : <img src={src} alt="Work preview" className="w-full h-full object-cover" />}
                    <button
                      type="button"
                      onClick={() => removeFile(i)}
                      className="absolute top-1 right-1 bg-black/70 text-white rounded-full p-1 opacity-80 hover:opacity-100"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-amber-700/80 mt-1 font-medium">
                At least one photograph is required.
              </p>
            )}
          </div>

          {/* Remarks (Optional) */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Remarks (Optional)
            </label>
            <textarea
              rows={2}
              placeholder="Any comments, observations, or specifics on completed work..."
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>

          {/* Submit Actions */}
          <div className="flex items-center justify-end gap-2 pt-3 border-t border-stone-200">
            <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || files.length === 0}
              className="bg-amber-600 hover:bg-amber-700 text-white text-xs h-9 px-4"
            >
              {submitting ? "Uploading & Saving..." : "Submit Task"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL 6: Complete Assigned Task Modal (with Photo Proof)
// ---------------------------------------------------------------------------
export function CompleteTaskModal({
  task,
  stage,
  onClose,
  onSuccess,
}: {
  task: StageTaskItem;
  stage: StageItem;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { user } = useAuth();
  const [remarks, setRemarks] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const handleFiles = (newFiles: FileList | null) => {
    if (!newFiles) return;
    setError(null);
    const valid: File[] = [];
    const validPreviews: string[] = [];
    const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream", "application/zip"];

    for (let i = 0; i < newFiles.length; i++) {
      const f = newFiles[i];
      if (!f) continue;
      const extension = f.name.split(".").pop()?.toLowerCase() || "";
      if (!allowed.includes(f.type) && !["jpg", "jpeg", "png", "webp", "pdf", "doc", "docx"].includes(extension)) {
        setError("Only JPG, JPEG, PNG, WebP, PDF, DOC and DOCX attachments are supported.");
        return;
      }
      if (f.size > 10 * 1024 * 1024) {
        setError("Each file must be smaller than 10 MB.");
        return;
      }
      valid.push(f);
      validPreviews.push(URL.createObjectURL(f));
    }

    setFiles((prev) => [...prev, ...valid]);
    setPreviews((prev) => [...prev, ...validPreviews]);
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
    setPreviews((prev) => {
      if (prev[idx]) URL.revokeObjectURL(prev[idx]!);
      return prev.filter((_, i) => i !== idx);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (files.length === 0) {
      setError("Please capture an image or upload at least one valid file to complete this task.");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);

      // 1. Upload photo(s) as daily task update linked to this task
      const form = new FormData();
      form.append("projectId", task.projectId);
      form.append("projectStageId", task.projectStageId);
      form.append("taskId", task.id);
      form.append("title", `${task.title} - Completion Proof`);
      if (remarks.trim()) form.append("remarks", remarks.trim());

      for (const f of files) {
        form.append("photos", f);
      }

      await api("/tasks/daily-updates", { method: "POST", body: form });

      // 2. Mark assigned work completed
      const isManager =
        user?.role === "SUPER_ADMIN" ||
        user?.role === "ADMIN" ||
        user?.role === "CIVIL_ENGINEER";

      await api(`/tasks/${task.id}/complete`, {
        method: "POST",
        body: JSON.stringify({ completeAll: isManager }),
      });

      onSuccess();
    } catch (err: any) {
      console.error("Failed to complete task", err);
      setError(err?.error?.message || err?.message || "Failed to complete task. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const isLabour = task.assignedToType === "LABOUR";
  const assigneeText = isLabour
    ? (task.assignedLabourName ? `${task.assignedLabourName} (Labour)` : "Labour")
    : (task.assignedEmployees?.map((e) => e.fullName).join(", ") || (task.assignedNames && task.assignedNames.join(", ")) || user?.displayName || "Employee");

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="erp-modal-surface bg-white max-w-lg w-full p-6 shadow-2xl relative my-8 border border-stone-200">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-stone-400 hover:text-stone-700 p-1"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <div className="p-2.5 bg-emerald-100 rounded-lg text-emerald-800">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-stone-900">Complete Task with Attachment</h2>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Selected Task & Context */}
          <div className="p-3 bg-stone-50 rounded-lg border border-stone-200 space-y-2 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="text-stone-400 block font-medium">Task</span>
                <span className="font-bold text-stone-900 text-sm">{task.title}</span>
              </div>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-stone-200 text-stone-700 uppercase">
                {task.priority} Priority
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-stone-200/60">
              <div>
                <span className="text-stone-400 block font-medium">Project</span>
                <span className="font-semibold text-stone-800 truncate block">
                  {stage.projectName}
                </span>
              </div>
              <div>
                <span className="text-stone-400 block font-medium">Construction Stage</span>
                <span className="font-semibold text-stone-800 truncate block">{stage.stageName}</span>
              </div>
            </div>
            <div>
              <span className="text-stone-400 block font-medium">Assigned To</span>
              <span className="font-medium text-stone-700">
                {assigneeText}
                {task.createdByName && task.createdByName !== assigneeText && (
                  <span className="text-stone-400 font-normal ml-1">
                    (Created by {task.createdByName})
                  </span>
                )}
              </span>
            </div>
          </div>

          {/* Photo Capture & Upload (Required) */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Completion Files <span className="text-red-500">*</span>
            </label>

            {/* Hidden native inputs for mobile camera and gallery */}
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                handleFiles(e.target.files);
                if (e.target) e.target.value = "";
              }}
            />
            <input
              ref={galleryInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx"
              className="hidden"
              onChange={(e) => {
                handleFiles(e.target.files);
                if (e.target) e.target.value = "";
              }}
            />

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="flex items-center justify-center gap-2 p-3 border border-stone-300 rounded-lg hover:bg-stone-50 text-xs font-medium text-stone-700 transition"
              >
                <Camera className="w-4 h-4 text-emerald-600" />
                Capture Image
              </button>
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="flex items-center justify-center gap-2 p-3 border border-stone-300 rounded-lg hover:bg-stone-50 text-xs font-medium text-stone-700 transition"
              >
                <Upload className="w-4 h-4 text-stone-600" />
                Upload File
              </button>
            </div>

            {/* Thumbnails preview */}
            {previews.length > 0 ? (
              <div className="grid grid-cols-4 gap-2 mt-3">
                {previews.map((src, i) => (
                  <div key={i} className="relative group rounded-md overflow-hidden border border-stone-200 aspect-square">
                    {files[i]?.type === "application/pdf" || files[i]?.type.includes("word") || /\.(pdf|docx?)$/i.test(files[i]?.name || "") ? <div className="flex h-full w-full items-center justify-center text-[#345CF4]"><FileText className="h-7 w-7" /></div> : <img src={src} alt="Completion preview" className="w-full h-full object-cover" />}
                    <button
                      type="button"
                      onClick={() => removeFile(i)}
                      className="absolute top-1 right-1 bg-black/70 text-white rounded-full p-1 opacity-80 hover:opacity-100"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-amber-700 mt-1 font-medium">
                Add at least one image or document to verify task completion.
              </p>
            )}
          </div>

          {/* Remarks (Optional) */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Completion Remarks (Optional)
            </label>
            <textarea
              rows={2}
              placeholder="Enter work description..."
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>

          {/* Submit Actions */}
          <div className="flex items-center justify-end gap-2 pt-3 border-t border-stone-200">
            <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || files.length === 0}
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-9 px-4 font-semibold"
            >
              {submitting ? "Uploading & Completing..." : "Complete Task"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// MODAL 7: Task Completion Evidence Modal (shared implementation)
// ---------------------------------------------------------------------------
export { SharedTaskEvidenceModal as TaskEvidenceModal } from "../components/StageCompletionRecords";
