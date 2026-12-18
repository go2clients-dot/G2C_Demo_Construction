import {
  Loader2,
  Eye,
  CalendarCheck,
  FileText,
  Wallet,
  Phone,
  Plus,
  RefreshCw,
  ShieldAlert,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  formatInr,
  getKolkataTodayIso,
  hasWorkspaceModule,
  workspaceModuleFeatures,
  rupeesToPaise,
  type OvertimeMultiplier,
  overtimeMultiplierToHours,
} from "@tavattam/shared";
import { useAuth } from "../auth";
import { Button, Card, Dialog, ErrorNotice, Input } from "../components/ui";
import { api, ApiClientError } from "../lib/api";

import { LabourAttendanceButtons, labourAttendanceOptions, labourPillClass, WageLockIcon, wageLockMessage, type LabourAttendanceStatus } from "../components/attendance/LabourAttendanceControls";
import { LabourRecordDialog, type LabourRecordTab } from "../components/attendance/LabourRecordDialog";
import { LabourOvertimeDialog } from "../components/attendance/LabourOvertimeDialog";
import { LabourFineDialog, type LabourFine } from "../components/attendance/LabourFineDialog";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import { ModernSelect } from "./NewProjectPage";

const LABOUR_OVERTIME_OPTIONS = [
  { value: "NONE", label: "No OT" },
  { value: "0.5X", label: "0.5X — Half Day Extra" },
  { value: "1X", label: "1X — Full Day Extra" },
  { value: "1.5X", label: "1.5X — One and Half Day Extra" },
  { value: "2X", label: "2X — Double Day Extra" },
  { value: "2.5X", label: "2.5X — Two and Half Day Extra" },
] as const;

interface ProjectItem {
  id: string;
  name: string;
  projectCode: string;
  clientName?: string;
  assignedLabourersCount?: number;
  status?: string;
}

interface CrossProjectAttendance {
  projectId: string;
  projectName: string;
  session: string;
}

interface AttendanceRecord {
  wageLocked?: boolean | number;
  fine?: LabourFine | null;
  id: string;
  session: LabourAttendanceStatus;
  overtimeHours: number;
  overtimeMultiplier?: OvertimeMultiplier;
  overtimeFixedPaise?: number | null;
  dailyWagePaiseSnapshot?: number;
  overtimePercentageSnapshot?: number;
  clientName?: string;
  attendanceLocation?: string;
  baseWagePaise: number;
  overtimeWagePaise: number;
  totalWagePaise: number;
  notes?: string;
  updatedAt?: string;
}

interface AssignedLabourer {
  id: string;
  name: string;
  age?: number | null;
  phoneNumber: string;
  labourType: "TEMPORARY" | "PERMANENT";
  status: "ACTIVE" | "INACTIVE";
  dailyWagePaise: number;
  roleName?: string | null;
  overtimePercentage: number;
  clientName?: string;
  attendanceLocation?: string;
  attendance?: AttendanceRecord | null;
  crossProjectAttendance?: CrossProjectAttendance[];
  projectId?: string;
  projectName?: string;
  projectCode?: string;
  projectAssignedAt?: string;
}

type AttendanceChoice = LabourAttendanceStatus;
type LabourAttendanceDraft = {
  session: AttendanceChoice | null;
  overtimeHours: number;
  overtimeMultiplier: OvertimeMultiplier;
  overtimeFixedPaise?: number | null;
  notes: string;
};

function labourOtChanges(draft: LabourAttendanceDraft, previous?: AttendanceRecord | null) {
  const fixed = draft.overtimeFixedPaise ?? null;
  if (fixed === (previous?.overtimeFixedPaise ?? null)
    && draft.overtimeMultiplier === (previous?.overtimeMultiplier ?? "NONE")
    && draft.overtimeHours === (previous?.overtimeHours ?? 0)) return {};
  return fixed == null ? { overtimeFixedPaise: null, overtimeMultiplier: draft.overtimeMultiplier } : { overtimeFixedPaise: fixed };
}

function isSavedDraft(draft: LabourAttendanceDraft, previous?: AttendanceRecord | null) {
  return previous != null && previous.session === draft.session && !Object.keys(labourOtChanges(draft, previous)).length
    && (previous.notes ?? "") === draft.notes;
}

interface AttendanceHistoryItem {
  id: string;
  labourId: string;
  labourName: string;
  attendanceDate: string;
  previousSession?: string;
  newSession: string;
  previousOvertimeHours?: number;
  newOvertimeHours: number;
  previousWagePaise?: number;
  newWagePaise: number;
  changeReason: string;
  changedBy: string;
  createdAt: string;
}

export function ProjectAttendancePage() {
  const { user, plan } = useAuth();
  const canViewStatement = Boolean(user && plan?.valid && hasWorkspaceModule(user, "labour_payments")
    && plan.features.includes(workspaceModuleFeatures.labour_payments));
  const canPayLabour = canViewStatement && Boolean(user && (
    ["SUPER_ADMIN", "ADMIN", "CIVIL_ENGINEER", "ACCOUNTS", "SITE_SUPERVISOR"].includes(user.role)
    || user.permissions.includes("payments.create")
  ));
  const [labourRecord, setLabourRecord] = useState<{ labour: AssignedLabourer; tab: LabourRecordTab }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const projectStorageKey = user ? `labour-attendance-project:${user.id}` : "";
  const [fineLabour, setFineLabour] = useState<AssignedLabourer>();
  const isAttendanceAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER";
  const today = getKolkataTodayIso();

  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [directProject, setDirectProject] = useState<ProjectItem | null>(null);

  const [rememberedProjectId, setRememberedProjectId] = useState("");
  const requestedProjectId = searchParams.get("projectId");
  const selectedProjectId = projects.find(project => project.id === requestedProjectId)?.id
    ?? projects.find(project => project.id === rememberedProjectId)?.id ?? projects[0]?.id ?? "";

  const [selectedDate, setSelectedDate] = useState<string>(
    searchParams.get("date") || today,
  );

  const [loadedScope, setLoadedScope] = useState("");
  const [labourers, setLabourers] = useState<AssignedLabourer[]>([]);
  const [attendanceEntries, setAttendanceEntries] = useState<
    Record<
      string,
      LabourAttendanceDraft
    >
  >({});

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [batchSaving, setBatchSaving] = useState(false);

  // Sequence tracking per rowKey
  const saveSequenceRef = useRef<Record<string, number>>({});
  const [saveStatusMap, setSaveStatusMap] = useState<
    Record<string, { status: "saving" | "saved" | "error"; error?: string }>
  >({});

  const [overtimeLabour, setOvertimeLabour] = useState<AssignedLabourer | null>(null);

  // Add Labour Modal (inside Site Supervisor workflow)
  const [openAddLabour, setOpenAddLabour] = useState(false);
  const [addName, setAddName] = useState("");
  const [addAge, setAddAge] = useState("");
  const [addPhone, setAddPhone] = useState("");
  const [addType, setAddType] = useState<"TEMPORARY" | "PERMANENT">("TEMPORARY");
  const [addWageRupees, setAddWageRupees] = useState("");
  const [addOtPercent, setAddOtPercent] = useState("100");
  const [addError, setAddError] = useState("");
  const [addSubmitting, setAddSubmitting] = useState(false);

  // Duplicate prompt modal
  const [duplicateModalOpen, setDuplicateModalOpen] = useState(false);
  const [duplicateLabour, setDuplicateLabour] = useState<any | null>(null);
  const [duplicateMessage, setDuplicateMessage] = useState("");

  // Correction / History Modal
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<AttendanceHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Correction Drawer / Modal
  const [correctingLabourer, setCorrectingLabourer] = useState<AssignedLabourer | null>(null);
  const [correctSession, setCorrectSession] = useState<LabourAttendanceStatus>("FULL_DAY");
  const [payHoliday, setPayHoliday] = useState(false);
  const [correctOtMultiplier, setCorrectOtMultiplier] = useState<OvertimeMultiplier | "FIXED">("NONE");
  const [correctOtAmount, setCorrectOtAmount] = useState("");
  const [correctOtChanged, setCorrectOtChanged] = useState(false);
  const [correctReason, setCorrectReason] = useState("");
  const [correctSubmitting, setCorrectSubmitting] = useState(false);
  const [correctError, setCorrectError] = useState("");

  // Helper: rowKey uniquely identifies each project-labour row
  function labourName(labour: AssignedLabourer, assignment = labour) {
    return <div className="min-w-0">
      <button type="button" className="max-w-full truncate text-left text-sm font-semibold text-blue-700 hover:underline"
        onClick={() => setLabourRecord({ labour, tab: "Attendance" })}>{labour.name}</button>
      <p className="truncate text-[11px] text-slate-600">{[labour.roleName, `${formatInr(assignment.attendance?.dailyWagePaiseSnapshot ?? labour.dailyWagePaise)} / day`].filter(Boolean).join(" · ")}</p>
    </div>;
  }

  function labourActions(labour: AssignedLabourer) {
    const actions = [
      { tab: "Attendance", label: "View Attendance", Icon: Eye, show: true },
      { tab: "Payment", label: "Payment", Icon: Wallet, show: canPayLabour },
      { tab: "Wage Statement", label: "Wage Statement", Icon: FileText, show: canViewStatement },
    ] as const;
    return <div className="flex shrink-0 items-center justify-end gap-1">
      {actions.filter(action => action.show).map(({ tab, label, Icon }) =>
        <button key={tab} type="button" title={label} aria-label={label}
          className="grid size-7 place-items-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
          onClick={() => setLabourRecord({ labour, tab })}><Icon size={14} /></button>)}
    </div>;
  }

  const getRowKey = (l: { id: string; projectId?: string }) =>
    `${l.projectId || selectedProjectId}_${l.id}`;

  // The server scopes this list to projects the signed-in user can access.
  useEffect(() => {
    const controller = new AbortController();
    async function loadProjects() {
      setLoadingProjects(true);
      try {
        const first = await api<{ items: ProjectItem[]; totalPages?: number }>(
          "/projects?status=ACTIVE&pageSize=100", { signal: controller.signal },
        );
        const remaining = await Promise.all(Array.from({ length: Math.max(0, (first.totalPages ?? 1) - 1) }, (_, index) =>
          api<{ items: ProjectItem[] }>(`/projects?status=ACTIVE&pageSize=100&page=${index + 2}`, { signal: controller.signal }),
        ));
        if (!controller.signal.aborted) setProjects([first, ...remaining].flatMap(page => page.items).filter(project => project.status === "ACTIVE"));
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Failed to load projects");
      } finally {
        if (!controller.signal.aborted) setLoadingProjects(false);
      }
    }
    void loadProjects();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!projectStorageKey) return;
    try {
      setRememberedProjectId(localStorage.getItem(projectStorageKey) ?? "");
    } catch {
      setRememberedProjectId("");
    }
  }, [projectStorageKey]);

  useEffect(() => {
    if (loadingProjects || !projectStorageKey || !selectedProjectId) return;
    setRememberedProjectId(selectedProjectId);
    try {
      localStorage.setItem(projectStorageKey, selectedProjectId);
    } catch {
      // Project selection still works when browser storage is unavailable.
    }
  }, [loadingProjects, projectStorageKey, selectedProjectId]);

  useEffect(() => {
    setSelectedDate(searchParams.get("date") || today);
  }, [searchParams, today]);

  // Reset transient messages when changing project or date
  useEffect(() => {
    setError("");
    setSuccessMessage("");
  }, [selectedProjectId, selectedDate]);

  // 2. Fetch project attendance when selected project, date, or projects list changes
  const attendanceLoadVersion = useRef(0);
  const loadAttendance = async () => {
    const version = ++attendanceLoadVersion.current;
    if (!selectedProjectId) {
      setLabourers([]);
      setAttendanceEntries({});
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    setSuccessMessage("");
    try {
      const res = await api<{ project: ProjectItem; date: string; labourers: AssignedLabourer[] }>(
        `/projects/${selectedProjectId}/attendance?date=${selectedDate}`,
      );
      if (version !== attendanceLoadVersion.current) return;
      if (res.project) setDirectProject(res.project);
      const assignedList = (res.labourers ?? []).map(labour => ({
        ...labour, projectId: selectedProjectId, projectName: res.project?.name, projectCode: res.project?.projectCode,
      }));

      setLabourers(assignedList);
      setLoadedScope(`${selectedProjectId}:${selectedDate}`);

      // Populate draft entries
      const initialMap: Record<
        string,
        LabourAttendanceDraft
      > = {};

      for (const l of assignedList) {
        const rowKey = getRowKey(l);
        if (l.attendance) {
          const mult = (l.attendance.overtimeMultiplier ||
            (l.attendance.overtimeHours >= 6
              ? "FULL_DAY"
              : l.attendance.overtimeHours >= 2
                ? "HALF_DAY"
                : "NONE")) as OvertimeMultiplier;
          initialMap[rowKey] = {
            session: l.attendance.session,
            overtimeHours: l.attendance.overtimeHours || 0,
            overtimeMultiplier: mult,
            overtimeFixedPaise: l.attendance.overtimeFixedPaise,
            notes: l.attendance.notes || "",
          };
        } else {
          initialMap[rowKey] = {
            session: null,
            overtimeHours: 0,
            overtimeMultiplier: "NONE",
            notes: "",
          };
        }
      }

      setAttendanceEntries(initialMap);
      setSaveStatusMap({});
      saveSequenceRef.current = {};
    } catch (err: any) {
      if (version === attendanceLoadVersion.current) setError(err.message || "Failed to load attendance");
    } finally {
      if (version === attendanceLoadVersion.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!loadingProjects) {
      void loadAttendance();
    }
  }, [selectedProjectId, selectedDate, loadingProjects]);

  const updateDraftEntry = (
    rowKey: string,
    updates: Partial<LabourAttendanceDraft>,
  ) => {
    const current = attendanceEntries[rowKey] || {
      session: null,
      overtimeHours: 0,
      overtimeMultiplier: "NONE" as OvertimeMultiplier,
      notes: "",
    };
    const newSession = updates.session !== undefined ? updates.session : current.session;
    let newMultiplier = updates.overtimeMultiplier ?? current.overtimeMultiplier;
    let newHours = updates.overtimeHours ?? current.overtimeHours;
    if (newSession === "ABSENT" || newSession === null) {
      newMultiplier = "NONE";
      newHours = 0;
    }
    const updated = {
      session: newSession,
      overtimeHours: newHours,
      overtimeMultiplier: newMultiplier,
      overtimeFixedPaise: newSession === null || newSession === "ABSENT" ? null
        : updates.overtimeFixedPaise !== undefined ? updates.overtimeFixedPaise : current.overtimeFixedPaise,
      notes: updates.notes !== undefined ? updates.notes : current.notes,
    };
    setAttendanceEntries((prev) => ({
      ...prev,
      [rowKey]: updated,
    }));
    return updated;
  };

  // Direct attendance status selection handler with immediate auto-save
  const handleSelectAttendance = async (
    l: AssignedLabourer,
    targetSession: LabourAttendanceStatus,
  ) => {
    if (l.attendance?.wageLocked || (l.attendance?.session === "HOLIDAY" && l.attendance.baseWagePaise > 0)) return;
    const rowKey = getRowKey(l);
    const current = attendanceEntries[rowKey] || {
      session: null,
      overtimeHours: 0,
      overtimeMultiplier: "NONE" as OvertimeMultiplier,
      notes: "",
    };
    const nextSession = current.session === targetSession ? null : targetSession;

    const crossAttendance = l.crossProjectAttendance ?? [];
    const crossFull = crossAttendance.some((c) => c.session === "FULL_DAY");
    const crossMorning = crossAttendance.some((c) => c.session === "HALF_DAY_MORNING");
    const crossAfternoon = crossAttendance.some((c) => c.session === "HALF_DAY_AFTERNOON");

    if (nextSession === "FULL_DAY" && (crossFull || crossMorning || crossAfternoon)) {
      setError(`Cannot mark Present: ${l.name} already has attendance on another project.`);
      return;
    }
    if (nextSession === "HALF_DAY_MORNING" && (crossFull || crossMorning)) {
      setError(`Cannot mark First Half: ${l.name} already marked for morning on another project.`);
      return;
    }
    if (nextSession === "HALF_DAY_AFTERNOON" && (crossFull || crossAfternoon)) {
      setError(`Cannot mark Second Half: ${l.name} already marked for afternoon on another project.`);
      return;
    }

    setError("");

    // Clicking the selected status clears it; a different status replaces it.
    const nextMultiplier =
      nextSession === "ABSENT" || nextSession === null
        ? ("NONE" as OvertimeMultiplier)
        : (current.overtimeMultiplier || "NONE");
    const nextHours = nextSession === "ABSENT" || nextSession === null ? 0 : current.overtimeHours;

    const updated = {
      session: nextSession,
      overtimeMultiplier: nextMultiplier,
      overtimeHours: nextHours,
      overtimeFixedPaise: nextSession === "ABSENT" || nextSession === null ? null : current.overtimeFixedPaise,
      notes: current.notes || "",
    };

    const draft = updateDraftEntry(rowKey, updated);
    await saveLabourAttendance(l, draft);
  };

  // Overtime selection handler with immediate auto-save
  const handleSelectOt = async (l: AssignedLabourer, targetMultiplier: OvertimeMultiplier, fixed: number | null = null) => {
    if (l.attendance?.wageLocked) return;
    const rowKey = getRowKey(l);
    const current = attendanceEntries[rowKey];
    if (!current || !current.session || current.session === "ABSENT") return;

    const hours = overtimeMultiplierToHours(targetMultiplier);
    const updated = {
      session: current.session,
      overtimeHours: hours,
      overtimeMultiplier: targetMultiplier,
      overtimeFixedPaise: fixed,
      notes: current.notes || "",
    };

    updateDraftEntry(rowKey, updated);
    return saveLabourAttendance(l, updated, true);
  };

  const saveLabourAttendance = async (
    l: AssignedLabourer,
    entryToSave: LabourAttendanceDraft,
    showErrorInDialog = false,
  ) => {
    if (l.attendance?.wageLocked) return false;
    const targetProjectId = l.projectId || selectedProjectId;
    if (!targetProjectId) return false;

    const rowKey = getRowKey(l);
    const nextSeq = (saveSequenceRef.current[rowKey] || 0) + 1;
    saveSequenceRef.current[rowKey] = nextSeq;

    setSaveStatusMap((prev) => ({
      ...prev,
      [rowKey]: { status: "saving" },
    }));
    setError("");

    try {
      const res = await api<{
        success: boolean;
        count?: number;
        savedCount?: number;
        entries?: Array<{
          id: string;
          labourId: string;
          session: any;
          overtimeHours: number;
          overtimeMultiplier: OvertimeMultiplier;
          overtimeFixedPaise: number | null;
          dailyWagePaiseSnapshot: number;
          overtimePercentageSnapshot: number;
          baseWagePaise: number;
          overtimeWagePaise: number;
          totalWagePaise: number;
        }>;
        records?: Array<{
          id: string;
          labourId: string;
          session: any;
          overtimeHours: number;
          overtimeMultiplier: OvertimeMultiplier;
          overtimeFixedPaise: number | null;
          dailyWagePaiseSnapshot: number;
          overtimePercentageSnapshot: number;
          baseWagePaise: number;
          overtimeWagePaise: number;
          totalWagePaise: number;
        }>;
      }>(`/projects/${targetProjectId}/attendance`, {
        method: "POST",
        body: JSON.stringify({
          date: selectedDate,
          entries: [
            {
              labourId: l.id,
              session: entryToSave.session ?? "UNMARKED",
              ...labourOtChanges(entryToSave, l.attendance),
              notes: entryToSave.notes || "",
            },
          ],
        }),
      });

      if (saveSequenceRef.current[rowKey] !== nextSeq) {
        return false;
      }

      const recList = res.entries || res.records || [];
      const rec = recList.find((r) => r.labourId === l.id) || recList[0];

      setLabourers((prev) =>
        prev.map((item) => {
          if (getRowKey(item) !== rowKey) return item;
          if (entryToSave.session === null) {
            return { ...item, attendance: null };
          }

          return {
            ...item,
            attendance: {
              id: rec?.id || item.attendance?.id || "",
              fine: item.attendance?.fine,
              session: entryToSave.session!,
              overtimeHours: rec?.overtimeHours ?? entryToSave.overtimeHours,
              overtimeMultiplier: rec?.overtimeMultiplier ?? entryToSave.overtimeMultiplier,
              overtimeFixedPaise: rec ? rec.overtimeFixedPaise : entryToSave.overtimeFixedPaise,
              dailyWagePaiseSnapshot: rec?.dailyWagePaiseSnapshot ?? item.attendance?.dailyWagePaiseSnapshot,
              overtimePercentageSnapshot: rec?.overtimePercentageSnapshot ?? item.attendance?.overtimePercentageSnapshot,
              notes: entryToSave.notes || "",
              baseWagePaise: rec?.baseWagePaise ?? item.attendance?.baseWagePaise ?? 0,
              overtimeWagePaise: rec?.overtimeWagePaise ?? item.attendance?.overtimeWagePaise ?? 0,
              totalWagePaise: rec?.totalWagePaise ?? item.attendance?.totalWagePaise ?? 0,
              attendanceLocation: item.attendance?.attendanceLocation || item.projectName || currentProject?.name,
            },
          };
        }),
      );

      setSaveStatusMap((prev) => ({
        ...prev,
        [rowKey]: { status: "saved" },
      }));
      setError("");
      setSuccessMessage(`Attendance saved for ${l.name}.`);
      return true;
    } catch (err: any) {
      if (saveSequenceRef.current[rowKey] !== nextSeq) return false;
      const prevEntry = l.attendance
        ? {
            session: l.attendance.session,
            overtimeHours: l.attendance.overtimeHours,
            overtimeMultiplier: (l.attendance.overtimeMultiplier || "NONE") as OvertimeMultiplier,
            overtimeFixedPaise: l.attendance.overtimeFixedPaise ?? null,
            notes: l.attendance.notes || "",
          }
        : {
            session: null,
            overtimeHours: 0,
            overtimeMultiplier: "NONE" as OvertimeMultiplier,
            overtimeFixedPaise: null,
            notes: "",
          };
      updateDraftEntry(rowKey, prevEntry);
      if (err instanceof ApiClientError && err.code === "ATTENDANCE_PAYMENT_FINALIZED") {
        setLabourers(current => current.map(item => getRowKey(item) === rowKey && item.attendance
          ? { ...item, attendance: { ...item.attendance, wageLocked: true } }
          : item));
      }
      setSaveStatusMap((prev) => ({
        ...prev,
        [rowKey]: { status: "error", error: err.message },
      }));
      setError(err.message || "Failed to save attendance");
      if (showErrorInDialog) throw err;
      return false;
    }
  };

  // Batch Save all unsaved selected attendance entries
  const saveAllAttendance = async () => {
    setBatchSaving(true);
    setError("");
    setSuccessMessage("");

    try {
      const projectBatches: Record<
        string,
        Array<{
          labourId: string;
          session: any;
          overtimeHours?: number;
          overtimeMultiplier?: OvertimeMultiplier;
          overtimeFixedPaise?: number | null;
          notes: string;
        }>
      > = {};

      let totalEntries = 0;

      for (const l of labourers) {
        const rowKey = getRowKey(l);
        const draft = attendanceEntries[rowKey];
        if (!draft || !draft.session) continue;

        const isSaved = isSavedDraft(draft, l.attendance);

        if (!isSaved) {
          const pid = l.projectId || selectedProjectId;
          if (!pid) continue;
          if (!projectBatches[pid]) projectBatches[pid] = [];
          projectBatches[pid].push({
            labourId: l.id,
            session: draft.session,
            ...labourOtChanges(draft, l.attendance),
            notes: draft.notes || "",
          });
          totalEntries++;
        }
      }

      if (totalEntries === 0) {
        setBatchSaving(false);
        return;
      }

      await Promise.all(
        Object.entries(projectBatches).map(([pid, entries]) =>
          api(`/projects/${pid}/attendance`, {
            method: "POST",
            body: JSON.stringify({
              date: selectedDate,
              entries,
            }),
          }),
        ),
      );

      await loadAttendance();
      setSuccessMessage(`Successfully saved attendance records.`);
    } catch (err: any) {
      setError(err.message || "Failed to save all attendance records");
    } finally {
      setBatchSaving(false);
    }
  };

  const unsavedEntriesCount = useMemo(() => {
    let count = 0;
    for (const l of labourers) {
      const rowKey = getRowKey(l);
      const draft = attendanceEntries[rowKey];
      if (!draft || !draft.session) continue;
      const isSaved = isSavedDraft(draft, l.attendance);
      if (!isSaved) {
        count++;
      }
    }
    return count;
  }, [labourers, attendanceEntries, selectedProjectId]);

  const isAnySaving = useMemo(
    () => batchSaving || Object.values(saveStatusMap).some((s) => s.status === "saving"),
    [batchSaving, saveStatusMap],
  );


  const currentProject = projects.find(project => project.id === selectedProjectId)
    ?? (directProject?.id === selectedProjectId ? directProject : null);
  const roster = loadedScope === `${selectedProjectId}:${selectedDate}` ? labourers : [];
  const query = search.trim().toLowerCase();
  const attendanceTableRows = roster.filter(labour => {
    if (query && ![labour.name, labour.roleName, labour.phoneNumber].some(value => value?.toLowerCase().includes(query))) return false;
    if (statusFilter === "ALL") return true;
    const session = attendanceEntries[getRowKey(labour)]?.session ?? null;
    return statusFilter === "UNMARKED" ? session === null : session === statusFilter;
  });

  function overtimeButton(labour: AssignedLabourer, draft: LabourAttendanceDraft, saving: boolean) {
    const locked = Boolean(labour.attendance?.wageLocked);
    const canRecord = Boolean(draft.session && draft.session !== "ABSENT" && labour.attendance);
    const recorded = Boolean(draft.overtimeFixedPaise || draft.overtimeMultiplier !== "NONE" || labour.attendance?.overtimeWagePaise);
    return <button type="button" aria-pressed={recorded}
      disabled={locked || !canRecord || saving} onClick={() => setOvertimeLabour(labour)}
      className={labourPillClass(recorded)} title={locked ? wageLockMessage : "Select Overtime (OT)"}>OT</button>;
  }

  function holidayPayButton(labour: AssignedLabourer, disabled: boolean) {
    if (!isAttendanceAdmin || disabled || labour.attendance?.session !== "HOLIDAY") return null;
    return <button type="button" aria-label="Holiday pay" title="Holiday pay"
      className="grid size-7 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
      onClick={() => handleOpenCorrection(labour)}><CalendarCheck size={14} /></button>;
  }

  function fineButton(labour: AssignedLabourer, disabled: boolean) {
    return <button type="button" aria-pressed={Boolean(labour.attendance?.fine)}
      title={!isAttendanceAdmin ? "An administrator can record fines" : !labour.attendance ? "Mark attendance before recording a fine" : undefined}
      disabled={disabled || !isAttendanceAdmin || !labour.attendance?.id}
      className={labourPillClass(Boolean(labour.attendance?.fine))}
      onClick={() => setFineLabour(labour)}>Fine</button>;
  }

  // Add Labour handlers
  const handleAddLabourSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) {
      setAddError("Please select a specific project from the dropdown to assign new workers.");
      return;
    }
    setAddError("");
    setAddSubmitting(true);
    try {
      const wageNum = parseFloat(addWageRupees);
      if (isNaN(wageNum) || wageNum < 0) {
        throw new Error("Please enter a valid wage amount in rupees");
      }
      const otNum = parseInt(addOtPercent, 10);
      if (isNaN(otNum) || otNum < 0) {
        throw new Error("Please enter a valid overtime percentage");
      }

      await api("/labours", {
        method: "POST",
        body: JSON.stringify({
          name: addName.trim(),
          age: addAge ? parseInt(addAge, 10) : null,
          phoneNumber: addPhone.trim(),
          labourType: addType,
          status: "ACTIVE",
          dailyWagePaise: Math.round(wageNum * 100),
          overtimePercentage: otNum,
          projectIds: [selectedProjectId],
        }),
      });

      setOpenAddLabour(false);
      resetAddLabourForm();
      await loadAttendance();
    } catch (err: any) {
      if (err.code === "LABOUR_EXISTS_UNASSIGNED") {
        const existingLabour = err.details?.existingLabour || (err as any).existingLabour;
        setDuplicateLabour(existingLabour);
        setDuplicateMessage(
          err.message ||
            `A labour profile for "${addName.trim()}" already exists. Assign them to this project?`,
        );
        setDuplicateModalOpen(true);
      } else {
        setAddError(err.message || "Failed to add labourer to project");
      }
    } finally {
      setAddSubmitting(false);
    }
  };

  const handleConfirmDuplicateAssign = async () => {
    if (!duplicateLabour?.id || !selectedProjectId) return;
    try {
      setAddSubmitting(true);
      await api(`/labours/${duplicateLabour.id}/assign-project`, {
        method: "POST",
        body: JSON.stringify({ projectId: selectedProjectId }),
      });
      setDuplicateModalOpen(false);
      setDuplicateLabour(null);
      setOpenAddLabour(false);
      resetAddLabourForm();
      await loadAttendance();
    } catch (err: any) {
      setAddError(err.message || "Failed to assign existing worker");
    } finally {
      setAddSubmitting(false);
    }
  };

  const resetAddLabourForm = () => {
    setAddName("");
    setAddAge("");
    setAddPhone("");
    setAddType("TEMPORARY");
    setAddWageRupees("");
    setAddOtPercent("100");
    setAddError("");
  };

  // Correction handling
  const handleOpenCorrection = (l: AssignedLabourer) => {
    if (l.attendance?.wageLocked) return;
    setCorrectingLabourer(l);
    setCorrectSession(l.attendance?.session || "FULL_DAY");
    setPayHoliday(l.attendance?.session === "HOLIDAY" && l.attendance.baseWagePaise > 0);
    const mult = (l.attendance?.overtimeMultiplier ||
      ((l.attendance?.overtimeHours || 0) >= 6
        ? "FULL_DAY"
        : (l.attendance?.overtimeHours || 0) >= 2
          ? "HALF_DAY"
          : "NONE")) as OvertimeMultiplier;
    const fixed = l.attendance?.overtimeFixedPaise;
    setCorrectOtMultiplier(fixed == null ? mult : "FIXED");
    setCorrectOtAmount(fixed == null ? "" : String(fixed / 100));
    setCorrectOtChanged(false);
    setCorrectReason("");
    setCorrectError("");
  };

  const handleCorrectionSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!correctingLabourer || !correctingLabourer.attendance?.id) return;
    const targetPid = correctingLabourer.projectId || selectedProjectId;
    if (!targetPid) return;

    setCorrectSubmitting(true);
    setCorrectError("");
    try {
      const overtimeChange = !correctOtChanged || correctSession === "ABSENT" ? {}
        : correctOtMultiplier === "FIXED" ? { overtimeFixedPaise: rupeesToPaise(correctOtAmount) }
        : { overtimeMultiplier: correctOtMultiplier, overtimeFixedPaise: null };

      await api(
        `/projects/${targetPid}/attendance/${correctingLabourer.attendance.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            session: correctSession,
            ...overtimeChange,
            ...(isAttendanceAdmin && correctSession === "HOLIDAY" ? { payHoliday } : {}),
            changeReason: correctReason.trim(),
          }),
        },
      );

      setCorrectingLabourer(null);
      await loadAttendance();
      setSuccessMessage(`Audit correction saved for ${correctingLabourer.name}.`);
    } catch (err: any) {
      setCorrectError(err.message || "Failed to save correction");
    } finally {
      setCorrectSubmitting(false);
    }
  };

  const handleOpenHistory = async () => {
    setHistoryLoading(true);
    setHistoryOpen(true);
    try {
      const res = await api<{ items: AttendanceHistoryItem[] }>(
        `/projects/${selectedProjectId}/attendance/history?date=${selectedDate}`,
      );
      setHistoryItems(res.items || []);
    } catch (err: any) {
      setError(err.message || "Failed to load audit history");
    } finally {
      setHistoryLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-lg font-semibold text-stone-900">Labour Attendance</h1>
        <div className="flex flex-wrap items-center gap-2">
          {unsavedEntriesCount > 0 && !isAnySaving && <Button variant="secondary" onClick={() => void saveAllAttendance()}>
            Save Attendance
          </Button>}
          <TaskDateRangeControls idPrefix="labour-attendance-date" fromDate={selectedDate} toDate={selectedDate}
            maxDate={today} minDate="2000-01-01" todayDate={today} singleDate disabled={isAnySaving}
            onChangeRange={date => {
              setSelectedDate(date);
              setSearchParams({ projectId: selectedProjectId, date });
            }} />
        </div>
      </div>
      {error && <p className="text-xs font-medium text-red-700" role="alert">{error}</p>}
      <p className="sr-only" role="status">{isAnySaving ? "Saving attendance…" : successMessage}</p>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Input type="search" aria-label="Search Labour" placeholder="Search Labour" value={search}
          className="h-10 rounded-[11px] sm:col-span-2 lg:col-span-1" onChange={event => setSearch(event.target.value)} />
        <div className="min-w-0">
          <label htmlFor="labour-attendance-project" className="sr-only">Project</label>
          <ModernSelect id="labour-attendance-project" value={selectedProjectId} placeholder="Select Project" disabled={isAnySaving || loadingProjects}
            options={projects.map(project => ({ value: project.id, label: project.name }))}
            onChange={projectId => {
              setRememberedProjectId(projectId);
              setSearchParams({ projectId, date: selectedDate });
            }} />
        </div>
        <div className="min-w-0">
          <label htmlFor="labour-attendance-status" className="sr-only">Attendance Status</label>
          <ModernSelect id="labour-attendance-status" value={statusFilter} placeholder="All"
            options={[{ value: "ALL", label: "All" }, ...labourAttendanceOptions.map(([value, label]) => ({ value, label })), { value: "UNMARKED", label: "Unmarked" }]}
            onChange={setStatusFilter} />
        </div>
      </div>

      {!selectedProjectId && !loadingProjects && !error && (
        <p className="py-3 text-sm text-stone-600">No active projects available.</p>
      )}
      {selectedProjectId && <>
      {/* Attendance Entries Table */}
      <Card className="hidden lg:block">
        {loading ? (
          <div className="py-16 text-center text-sm text-stone-500">
            Loading attendance sheet…
          </div>
        ) : !attendanceTableRows.length ? (
          <p className="p-4 text-sm text-stone-600">{roster.length ? "No labourers match the filters." : "No labourers found for this date."}</p>
        ) : (
          <div className="overflow-x-auto 2xl:overflow-visible">
            <table className="w-full min-w-[705px] table-fixed text-left text-sm">
              <colgroup><col className="w-36 xl:w-40" /><col /><col className="w-32" /><col className="w-28" /></colgroup>
              <thead className="border-b border-stone-200 bg-stone-50 text-xs text-stone-600">
                <tr>
                  <th scope="col" className="px-3 py-2">Labour Name</th>
                  <th scope="col" className="px-2 py-2">Attendance</th>
                  <th scope="col" className="px-2 py-2">Adjustments</th>
                  <th scope="col" className="px-2 py-2 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200">
                {attendanceTableRows.map((l) => {
                  const rowKey = getRowKey(l);
                  const currentDraft = attendanceEntries[rowKey] || {
                    session: null,
                    overtimeHours: 0,
                    overtimeMultiplier: "NONE" as OvertimeMultiplier,
                    notes: "",
                  };

                  const crossAttendance = (l.crossProjectAttendance || []).filter(
                    (cross) =>
                      cross.session === "FULL_DAY" ||
                      cross.session === "HALF_DAY_MORNING" ||
                      cross.session === "HALF_DAY_AFTERNOON",
                  );
                  const fullDayConflict = crossAttendance.length > 0;
                  const firstHalfConflict = crossAttendance.some(
                    (cross) => cross.session === "FULL_DAY" || cross.session === "HALF_DAY_MORNING",
                  );
                  const secondHalfConflict = crossAttendance.some(
                    (cross) => cross.session === "FULL_DAY" || cross.session === "HALF_DAY_AFTERNOON",
                  );

                  const wageLocked = Boolean(l.attendance?.wageLocked);
                  const isRowSaving = saveStatusMap[rowKey]?.status === "saving";

                  return (
                      <tr key={rowKey} className={`transition-colors ${currentDraft.session ? "hover:bg-slate-50" : "bg-amber-50/70 hover:bg-amber-50"}`}>
                        <td className="px-3 py-2 align-middle">{labourName(l)}</td>

                        <td className="px-2 py-2 align-middle">
                          <LabourAttendanceButtons noWrap status={currentDraft.session} disabled={wageLocked || isRowSaving
                            || (l.attendance?.session === "HOLIDAY" && l.attendance.baseWagePaise > 0)}
                            conflicts={{ FULL_DAY: fullDayConflict, HALF_DAY_MORNING: firstHalfConflict, HALF_DAY_AFTERNOON: secondHalfConflict }}
                            onChange={status => void handleSelectAttendance(l, status)} />
                        </td>

                        <td className="px-2 py-2 align-middle">
                          <div className="flex items-center gap-1.5">
                            {overtimeButton(l, currentDraft, isRowSaving)}
                            {fineButton(l, wageLocked || isRowSaving)}
                            {holidayPayButton(l, wageLocked || isRowSaving)}
                            {wageLocked && <WageLockIcon />}
                          </div>
                        </td>
                        <td className="px-2 py-2 align-middle">{labourActions(l)}</td>
                      </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Mobile attendance cards */}
      <div className="space-y-3 lg:hidden">
        {loading ? (
          <Card className="py-12 text-center text-sm text-stone-500">Loading attendance sheet…</Card>
        ) : !attendanceTableRows.length ? (
          <Card className="p-4 text-sm text-stone-600">{roster.length ? "No labourers match the filters." : "No labourers found for this date."}</Card>
        ) : attendanceTableRows.map((l) => {
          const assignment = l;
          const rowKey = getRowKey(l);
          const currentDraft = attendanceEntries[rowKey] || {
            session: null,
            overtimeHours: 0,
            overtimeMultiplier: "NONE" as OvertimeMultiplier,
            notes: "",
          };
          const currentSession = currentDraft.session;
          const crossAttendance = (assignment?.crossProjectAttendance || []).filter(
            (cross) => cross.session === "FULL_DAY" || cross.session === "HALF_DAY_MORNING" || cross.session === "HALF_DAY_AFTERNOON",
          );
          const fullDayConflict = crossAttendance.length > 0;
          const firstHalfConflict = crossAttendance.some((cross) => cross.session === "FULL_DAY" || cross.session === "HALF_DAY_MORNING");
          const secondHalfConflict = crossAttendance.some((cross) => cross.session === "FULL_DAY" || cross.session === "HALF_DAY_AFTERNOON");
          const isRowSaving = saveStatusMap[rowKey]?.status === "saving";
          const wageLocked = Boolean(assignment?.attendance?.wageLocked);


          return (
            <Card key={l.id} className={`border border-stone-200/80 p-3 shadow-none ${currentSession ? "bg-white" : "bg-amber-50/70"}`}>
              <div className="flex min-w-0 items-start justify-between gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-sm font-bold text-[#345CF4]">
                  {l.name.split(" ").filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || <Users size={16} />}
                </div>
                <div className="min-w-0 flex-1">
                  {labourName(l, assignment)}
                </div>
                {labourActions(l)}
                {isRowSaving && <Loader2 size={15} className="mt-1 shrink-0 animate-spin text-stone-400" />}
              </div>

              <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
                <LabourAttendanceButtons status={currentSession} disabled={!assignment || wageLocked || isRowSaving
                  || (assignment.attendance?.session === "HOLIDAY" && assignment.attendance.baseWagePaise > 0)}
                  conflicts={{ FULL_DAY: fullDayConflict, HALF_DAY_MORNING: firstHalfConflict, HALF_DAY_AFTERNOON: secondHalfConflict }}
                  onChange={status => { if (assignment) void handleSelectAttendance(assignment, status); }} />
                {overtimeButton(l, currentDraft, isRowSaving)}
                {fineButton(l, wageLocked || isRowSaving)}
                {holidayPayButton(l, wageLocked || isRowSaving)}

                {wageLocked && <WageLockIcon />}
              </div>
            </Card>
          );
        })}
      </div>
      </>}
      {labourRecord && <LabourRecordDialog labour={labourRecord.labour} initialDate={selectedDate}
        initialProjectId={selectedProjectId}
        initialTab={labourRecord.tab} canViewStatement={canViewStatement} canPay={canPayLabour}
        onClose={() => setLabourRecord(undefined)} onChanged={() => void loadAttendance()} />}


      {fineLabour?.attendance && <LabourFineDialog name={fineLabour.name} date={selectedDate} projectId={selectedProjectId}
        attendanceId={fineLabour.attendance.id} fine={fineLabour.attendance.fine ?? null}
        onClose={() => setFineLabour(undefined)} onSaved={fine => {
          setFineLabour(current => current?.attendance ? { ...current, attendance: { ...current.attendance, fine } } : current);
          void loadAttendance();
        }} />}

      {/* SUPERVISOR ADD LABOUR MODAL */}
      <Dialog
        open={openAddLabour}
        title={`Add Labour to ${currentProject?.name || "Project"}`}
        onClose={() => setOpenAddLabour(false)}
      >
        <form onSubmit={handleAddLabourSubmit} className="space-y-4">
          <div className="p-3 bg-stone-50 border border-stone-200 rounded-md text-xs text-stone-600">
            This labourer will be automatically assigned to <strong>{currentProject?.name}</strong>.
            Manual project selection is not required.
          </div>

          {addError && <ErrorNotice message={addError} />}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Full Name *
              </label>
              <Input
                required
                value={addName}
                onChange={(e) => setAddName(e.target.value)}
                placeholder="e.g. Manikandan"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Age
              </label>
              <Input
                type="number"
                min={16}
                max={100}
                value={addAge}
                onChange={(e) => setAddAge(e.target.value)}
                placeholder="e.g. 29"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Phone Number *
              </label>
              <Input
                required
                value={addPhone}
                onChange={(e) => setAddPhone(e.target.value)}
                placeholder="e.g. 9876543210"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Labour Type
              </label>
              <select
                value={addType}
                onChange={(e) => setAddType(e.target.value as any)}
                className="w-full h-10 rounded-md border border-stone-300 bg-white px-3 text-sm text-stone-800 focus:outline-none focus:ring-2 focus:ring-stone-900"
              >
                <option value="TEMPORARY">Temporary</option>
                <option value="PERMANENT">Permanent</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Daily Wage Amount (₹) *
              </label>
              <Input
                required
                type="number"
                min={0}
                step={1}
                value={addWageRupees}
                onChange={(e) => setAddWageRupees(e.target.value)}
                placeholder="e.g. 850"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Overtime Percentage (%)
              </label>
              <Input
                required
                type="number"
                min={0}
                max={500}
                value={addOtPercent}
                onChange={(e) => setAddOtPercent(e.target.value)}
                placeholder="100"
              />
            </div>
          </div>

          <div className="mt-5 flex justify-end gap-3 pt-3 border-t border-stone-200">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setOpenAddLabour(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={addSubmitting}>
              {addSubmitting ? "Adding…" : "Add & Show in Attendance"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* DUPLICATE EXISTING LABOUR DIALOG */}
      <Dialog
        open={duplicateModalOpen}
        title="Existing Worker Profile Found"
        onClose={() => setDuplicateModalOpen(false)}
      >
        <div className="space-y-4">
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-sm text-amber-900">
            {duplicateMessage}
          </div>

          {duplicateLabour && (
            <div className="p-3 bg-stone-50 rounded-md text-xs space-y-1 text-stone-700">
              <div>
                <strong>Name:</strong> {duplicateLabour.name}
              </div>
              <div>
                <strong>Phone:</strong> {duplicateLabour.phoneNumber}
              </div>
              <div>
                <strong>Daily Wage:</strong> {formatInr(duplicateLabour.dailyWagePaise)}
              </div>
            </div>
          )}

          <p className="text-xs text-stone-500">
            Assigning this existing worker directly attaches them to{" "}
            <strong>{currentProject?.name}</strong> so attendance can be recorded immediately.
          </p>

          <div className="flex justify-end gap-3 pt-3 border-t border-stone-200">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setDuplicateModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => void handleConfirmDuplicateAssign()}
              disabled={addSubmitting}
            >
              {addSubmitting ? "Assigning…" : "Assign Existing Worker"}
            </Button>
          </div>
        </div>
      </Dialog>

      {overtimeLabour?.attendance && <LabourOvertimeDialog name={overtimeLabour.name} date={selectedDate}
        overtime={overtimeLabour.attendance} locked={Boolean(overtimeLabour.attendance.wageLocked)}
        onClose={() => setOvertimeLabour(null)}
        onSave={async (multiplier, fixed) => Boolean(await handleSelectOt(overtimeLabour, multiplier, fixed))} />}

      <Dialog
        open={Boolean(correctingLabourer)}
        title={`Audit Correction: ${correctingLabourer?.name}`}
        onClose={() => setCorrectingLabourer(null)}
      >
        <form onSubmit={handleCorrectionSubmit} className="space-y-4">
          <p className="text-xs text-stone-500">
            Correcting attendance on <strong>{selectedDate}</strong> requires a mandatory reason
            which will be preserved in the audit log.
          </p>

          {correctError && <ErrorNotice message={correctError} />}

          <div>
            <label htmlFor="labour-correct-session" className="block text-xs font-medium text-stone-700 mb-1">
              Corrected Attendance Session
            </label>
            <ModernSelect id="labour-correct-session" value={correctSession}
              placeholder="Attendance status" options={labourAttendanceOptions.map(([value, label]) => ({ value, label }))}
              onChange={value => setCorrectSession(value as LabourAttendanceStatus)} />
          </div>
          {correctSession === "HOLIDAY" && isAttendanceAdmin && (
            <label className="flex items-center gap-2 text-sm text-stone-700">
              <input type="checkbox" checked={payHoliday} onChange={event => setPayHoliday(event.target.checked)} />
              Pay the recorded daily wage for this holiday
            </label>
          )}

          <div>
            <label htmlFor="labour-correct-ot" className="block text-xs font-medium text-stone-700 mb-1">
              Overtime Multiplier
            </label>
            <ModernSelect id="labour-correct-ot" value={correctOtMultiplier} disabled={correctSession === "ABSENT"}
              placeholder="Overtime multiplier" options={[...LABOUR_OVERTIME_OPTIONS, { value: "FIXED", label: "Fixed amount" }]}
              onChange={value => { setCorrectOtMultiplier(value as OvertimeMultiplier | "FIXED"); setCorrectOtChanged(true); }} />
            {correctOtMultiplier === "FIXED" && correctSession !== "ABSENT" && <label className="mt-2 block text-xs">
              Fixed OT amount (₹)
              <Input type="number" min="0.01" step="0.01" required value={correctOtAmount} onChange={event => {
                setCorrectOtAmount(event.target.value);
                setCorrectOtChanged(true);
              }} />
            </label>}
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              Reason for Correction *
            </label>
            <textarea
              required
              rows={3}
              value={correctReason}
              onChange={(e) => setCorrectReason(e.target.value)}
              placeholder="e.g. Worker left early due to sudden rain / punch recorded erroneously"
              className="w-full rounded-md border border-stone-300 p-2.5 text-sm text-stone-800 focus:outline-none focus:ring-2 focus:ring-stone-900"
            />
          </div>

          <div className="flex justify-end gap-3 pt-3 border-t border-stone-200">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setCorrectingLabourer(null)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={correctSubmitting}>
              {correctSubmitting ? "Submitting…" : "Submit Correction"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* AUDIT HISTORY MODAL */}
      <Dialog
        open={historyOpen}
        title={`Attendance Audit History - ${currentProject?.name}`}
        onClose={() => setHistoryOpen(false)}
      >
        <div className="space-y-4">
          <p className="text-xs text-stone-500">
            Logged corrections and adjustment audit trails for {currentProject?.name} on{" "}
            <strong>{selectedDate}</strong>:
          </p>

          {historyLoading ? (
            <div className="py-8 text-center text-sm text-stone-500">
              Loading audit logs…
            </div>
          ) : historyItems.length === 0 ? (
            <div className="py-8 text-center text-xs text-stone-400 italic">
              No corrections have been recorded for this date.
            </div>
          ) : (
            <div className="max-h-80 overflow-y-auto divide-y divide-stone-100 rounded-md border border-stone-200">
              {historyItems.map((h) => (
                <div key={h.id} className="p-3 text-xs space-y-1 bg-white hover:bg-stone-50">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-stone-900">{h.labourName}</span>
                    <span className="text-[11px] text-stone-400">{h.createdAt}</span>
                  </div>
                  <div className="text-stone-600">
                    Changed from{" "}
                    <span className="font-semibold text-stone-700">
                      {h.previousSession || "UNSET"}
                    </span>{" "}
                    to{" "}
                    <span className="font-semibold text-stone-900">{h.newSession}</span>
                  </div>
                  <div className="text-stone-600">
                    Wage: {formatInr(h.previousWagePaise || 0)} →{" "}
                    <strong>{formatInr(h.newWagePaise)}</strong>
                  </div>
                  <div className="p-1.5 rounded bg-amber-50/70 border border-amber-100 text-amber-900 mt-1">
                    <strong>Reason:</strong> {h.changeReason}
                  </div>
                  <div className="text-[11px] text-stone-400">
                    Logged by {h.changedBy}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end pt-3 border-t border-stone-200">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setHistoryOpen(false)}
            >
              Close
            </Button>
          </div>
        </div>
      </Dialog>

    </div>
  );
}
