import { useState, useEffect, useRef, useMemo } from "react";
import {
  ListTodo,
  Plus,
  CalendarPlus,
  Calendar,
  Clock,
  User,
  Users,
  HardHat,
  Building,
  CheckCircle2,
  AlertCircle,
  Camera,
  Upload,
  X,
  Search,
  Filter,
  Eye,
  Check,
  Edit,
  ChevronRight,
  MessageSquare,
  Sparkles,
  RotateCcw,
  Activity,
  CheckCheck,
  Kanban,
  FileText,
} from "lucide-react";
import { useAuth } from "../auth";
import { Button, Card, Badge, Input, EmptyState, ErrorNotice } from "../components/ui";
import { api, API_URL } from "../lib/api";
import { formatDate, formatDateTime, localIsoDate } from "../lib/dates";

interface TaskItem {
  id: string;
  projectId: string;
  projectName: string;
  projectCode: string;
  projectStageId: string;
  stageName: string;
  title: string;
  description: string;
  dueDate?: string | null;
  priority: "LOW" | "MEDIUM" | "HIGH";
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED";
  isCarriedForward?: boolean;
  originalAssignedDate?: string;
  createdBy: string;
  createdByName: string;
  completedAt?: string | null;
  completedByName?: string | null;
  reopenedAt?: string | null;
  reopenedByName?: string | null;
  reopenedReason?: string | null;
  createdAt: string;
  updatedAt: string;
  assignedEmployees: Array<{
    id?: string;
    employeeId: string;
    fullName: string;
    employeeCode: string;
    designation: string;
    departmentName?: string;
    completedAt?: string | null;
    completedBy?: string | null;
    completedByName?: string | null;
  }>;
  completedAssigneesCount?: number;
  totalAssigneesCount?: number;
  latestUpdate?: {
    id: string;
    title: string;
    remarks: string;
    employeeName: string;
    submissionDate: string;
    createdAt: string;
  } | null;
}

interface DailyUpdateItem {
  id: string;
  projectId: string;
  projectName: string;
  projectCode: string;
  projectStageId: string;
  stageName: string;
  taskId?: string | null;
  taskTitle?: string | null;
  employeeId: string;
  employeeName: string;
  title: string;
  remarks: string;
  submissionDate: string;
  createdAt: string;
  createdByName: string;
  photos: Array<{
    id: string;
    fileName: string;
    contentType: string;
    sizeBytes: number;
    createdAt: string;
  }>;
}

export function UpdateTaskPage() {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<"tasks" | "history">("tasks");
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [dailyUpdates, setDailyUpdates] = useState<DailyUpdateItem[]>([]);
  const [projects, setProjects] = useState<Array<{ id: string; name: string; projectCode?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [projectFilter, setProjectFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [priorityFilter, setPriorityFilter] = useState("ALL");
  const [searchTerm, setSearchTerm] = useState("");
  const [employeeFilter, setEmployeeFilter] = useState("ALL");
  const [dateFilter, setDateFilter] = useState("");

  // Modals
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskItem | null>(null);
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null);
  const [todayUpdateTarget, setTodayUpdateTarget] = useState<{
    projectId: string;
    projectName: string;
    projectStageId: string;
    stageName: string;
    taskId?: string;
    taskTitle?: string;
  } | null>(null);
  const [previewPhoto, setPreviewPhoto] = useState<{ url: string; fileName?: string; contentType?: string } | null>(null);

  const canCreateTask = Boolean(user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER" || user?.permissions.includes("tasks.create"));
  const canSubmitUpdate = Boolean(user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER" || user?.permissions.includes("tasks.submit_update"));
  const canEditTask = Boolean(user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER" || user?.permissions.includes("tasks.edit"));
  const canCompleteTask = Boolean(user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER" || user?.permissions.includes("tasks.complete"));

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);

      // Load tasks
      const tasksRes = (await api("/tasks")) as any;
      const normalizedTasks = (tasksRes.items ?? []).map((t: TaskItem) =>
        t.status === "PENDING" ? { ...t, status: "IN_PROGRESS" as const } : t
      );
      setTasks(normalizedTasks);

      // Load daily updates
      const historyRes = (await api("/tasks/daily-updates")) as any;
      setDailyUpdates(historyRes.items ?? []);

      // Load project options
      const projRes = (await api("/tasks/projects")) as any;
      setProjects(projRes.items ?? []);
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to load tasks and updates");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Filter tasks with automatic unfinished task carry-forward
  const filteredTasks: TaskItem[] = useMemo(() => {
    return tasks
      .map((t) => {
        const assignedDate = t.dueDate || (t.createdAt ? t.createdAt.slice(0, 10) : "");
        const completedDate = t.completedAt ? t.completedAt.slice(0, 10) : null;
        const targetDate = dateFilter || localIsoDate();

        // If dateFilter is explicitly set:
        if (dateFilter) {
          if (!assignedDate || assignedDate > dateFilter) return null;
          // Completed tasks must not carry forward to dates after their completion date
          if (t.status === "COMPLETED" && completedDate && completedDate < dateFilter) {
            return null;
          }
        }

        const isCarriedForward = Boolean(
          assignedDate &&
          assignedDate < targetDate &&
          (t.status !== "COMPLETED" || (completedDate && completedDate >= targetDate))
        );

        let effectiveStatus = t.status === "PENDING" ? "IN_PROGRESS" : t.status;
        if (dateFilter && t.status === "COMPLETED" && completedDate && completedDate > dateFilter) {
          effectiveStatus = "IN_PROGRESS";
        }

        return {
          ...t,
          status: effectiveStatus,
          isCarriedForward,
          originalAssignedDate: assignedDate,
        };
      })
      .filter((t): t is NonNullable<typeof t> => {
        if (!t) return false;
        if (projectFilter !== "ALL" && t.projectId !== projectFilter) return false;
        if (statusFilter !== "ALL" && t.status !== statusFilter) return false;
        if (priorityFilter !== "ALL" && t.priority !== priorityFilter) return false;
        if (searchTerm) {
          const q = searchTerm.toLowerCase();
          const matchTitle = t.title.toLowerCase().includes(q);
          const matchDesc = t.description?.toLowerCase().includes(q);
          const matchStage = t.stageName.toLowerCase().includes(q);
          const matchProj = t.projectName.toLowerCase().includes(q);
          const matchEmp = t.assignedEmployees.some((e) => e.fullName.toLowerCase().includes(q));
          if (!matchTitle && !matchDesc && !matchStage && !matchProj && !matchEmp) return false;
        }
        return true;
      });
  }, [tasks, dateFilter, projectFilter, statusFilter, priorityFilter, searchTerm]);

  // Filter daily updates
  const filteredUpdates = dailyUpdates.filter((u) => {
    if (projectFilter !== "ALL" && u.projectId !== projectFilter) return false;
    if (employeeFilter !== "ALL" && u.employeeId !== employeeFilter) return false;
    if (dateFilter && u.submissionDate !== dateFilter) return false;
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      const matchTitle = u.title.toLowerCase().includes(q);
      const matchRemarks = u.remarks?.toLowerCase().includes(q);
      const matchEmp = u.employeeName.toLowerCase().includes(q);
      const matchStage = u.stageName.toLowerCase().includes(q);
      const matchTask = u.taskTitle?.toLowerCase().includes(q);
      if (!matchTitle && !matchRemarks && !matchEmp && !matchStage && !matchTask) return false;
    }
    return true;
  });

  // Unique employees in history for dropdown
  const historyEmployees = Array.from(
    new Map(dailyUpdates.map((u) => [u.employeeId, u.employeeName])).entries()
  );

  const handleQuickComplete = async (taskId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm("Are you sure you want to mark this task as completed?")) return;
    try {
      await api(`/tasks/${taskId}/complete`, { method: "POST" });
      loadData();
    } catch (err: any) {
      alert(err?.error?.message || err?.message || "Failed to complete task");
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#E5EAF2] pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-[#101C32] rounded-xl text-[#D6A85B] border border-[#D6A85B]/30 shadow-xs">
              <ListTodo className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">Update Task</h1>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {canSubmitUpdate && (
            <Button
              variant="secondary"
              onClick={() => {
                if (projects.length > 0) {
                  // Default to first project or trigger modal
                  setTodayUpdateTarget({
                    projectId: projects[0]!.id,
                    projectName: projects[0]!.name,
                    projectStageId: "",
                    stageName: "",
                  });
                } else {
                  alert("No active projects available");
                }
              }}
              className="text-xs h-9 px-3 border-[#E5EAF2] bg-white text-[#17243B] hover:bg-[#F5F7FB]"
            >
              <CalendarPlus className="w-4 h-4 mr-1 text-[#345CF4]" />
              Add Today Task
            </Button>
          )}

          {canCreateTask && (
            <Button
              variant="primary"
              onClick={() => setCreateModalOpen(true)}
              className="text-xs h-9 px-4 font-bold"
            >
              <Plus className="w-4 h-4 mr-1" />
              Create Task
            </Button>
          )}
        </div>
      </div>

      {error && <ErrorNotice message={error} />}

      {/* Tab Navigation */}
      <div className="flex items-center gap-1 border-b border-[#E5EAF2] text-xs font-semibold">
        <button
          onClick={() => setActiveTab("tasks")}
          className={`flex items-center gap-2 px-4 py-2.5 border-b-2 transition-all ${activeTab === "tasks"
              ? "border-[#345CF4] text-[#345CF4] font-bold"
              : "border-transparent text-[#69768B] hover:text-[#17243B]"
            }`}
        >
          <Kanban className="w-4 h-4" />
          <span>Task List</span>
          <span className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] bg-[#345CF4]/10 text-[#345CF4] font-bold">
            {filteredTasks.length}
          </span>
        </button>

        <button
          onClick={() => setActiveTab("history")}
          className={`flex items-center gap-2 px-4 py-2.5 border-b-2 transition-all ${activeTab === "history"
              ? "border-[#345CF4] text-[#345CF4] font-bold"
              : "border-transparent text-[#69768B] hover:text-[#17243B]"
            }`}
        >
          <Calendar className="w-4 h-4" />
          <span>Daily Updates History</span>
          <span className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] bg-[#345CF4]/10 text-[#345CF4] font-bold">
            {filteredUpdates.length}
          </span>
        </button>
      </div>

      {/* TAB 1: Kanban Board */}
      {activeTab === "tasks" && (
        <div className="space-y-4">
          {/* Filters Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3 p-3 bg-stone-50 rounded-xl border border-stone-200 text-xs">
            {/* Search */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-stone-400" />
              <input
                type="text"
                placeholder="Search tasks, stages, staff..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-8 pr-2.5 py-1.5 bg-white border border-stone-200 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900"
              />
            </div>

            {/* Project Filter */}
            <div>
              <select
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                className="w-full py-1.5 px-2 bg-white border border-stone-200 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="ALL">All Projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Status / Column Filter */}
            <div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="w-full py-1.5 px-2 bg-white border border-stone-200 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="ALL">All Statuses (Kanban View)</option>
                <option value="IN_PROGRESS">
                  In Progress ({filteredTasks.filter((t) => t.status === "IN_PROGRESS" || t.status === "PENDING").length})
                </option>
                <option value="COMPLETED">
                  Completed ({filteredTasks.filter((t) => t.status === "COMPLETED").length})
                </option>
              </select>
            </div>

            {/* Priority Filter */}
            <div>
              <select
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value)}
                className="w-full py-1.5 px-2 bg-white border border-stone-200 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="ALL">All Priorities</option>
                <option value="HIGH">High Priority</option>
                <option value="MEDIUM">Medium Priority</option>
                <option value="LOW">Low Priority</option>
              </select>
            </div>

            {/* Date / Carry-Forward Filter */}
            <div className="relative">
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="w-full py-1.5 px-2 bg-white border border-stone-200 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900 font-mono text-xs cursor-pointer"
                title="Filter tasks by date (assigned & carried forward)"
              />
              {dateFilter && (
                <button
                  type="button"
                  onClick={() => setDateFilter("")}
                  className="absolute right-2 top-1.5 text-stone-400 hover:text-stone-700 text-sm font-bold"
                  title="Clear date filter"
                >
                  &times;
                </button>
              )}
            </div>
          </div>

          {/* Mobile Segmented Column Switcher */}
          <div className="flex sm:hidden overflow-x-auto gap-1.5 p-1 bg-stone-100 rounded-xl text-xs font-semibold">
            <button
              onClick={() => setStatusFilter("ALL")}
              className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition ${statusFilter === "ALL" ? "bg-white text-stone-900 shadow-xs" : "text-stone-600 hover:text-stone-900"
                }`}
            >
              All Columns ({filteredTasks.length})
            </button>
            <button
              onClick={() => setStatusFilter("IN_PROGRESS")}
              className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition flex items-center gap-1.5 ${statusFilter === "IN_PROGRESS" ? "bg-white text-stone-900 shadow-xs" : "text-stone-600 hover:text-stone-900"
                }`}
            >
              <span className="w-2 h-2 rounded-full bg-blue-500" />
              In Progress ({filteredTasks.filter((t) => t.status === "IN_PROGRESS" || t.status === "PENDING").length})
            </button>
            <button
              onClick={() => setStatusFilter("COMPLETED")}
              className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition flex items-center gap-1.5 ${statusFilter === "COMPLETED" ? "bg-white text-stone-900 shadow-xs" : "text-stone-600 hover:text-stone-900"
                }`}
            >
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              Completed ({filteredTasks.filter((t) => t.status === "COMPLETED").length})
            </button>
          </div>

          {/* Kanban Board Columns - Evenly Distributed 2 Columns */}
          {loading ? (
            <div className="py-20 text-center text-stone-400 text-xs flex flex-col items-center justify-center gap-2">
              <Kanban className="w-8 h-8 animate-pulse text-stone-300" />
              <span>Loading Task...</span>
            </div>
          ) : (
            <div className="flex sm:grid sm:grid-cols-2 gap-4.5 overflow-x-auto pb-4 snap-x snap-mandatory items-start">
              {/* Column 1: In Progress */}
              {(statusFilter === "ALL" || statusFilter === "IN_PROGRESS") && (
                <div className="min-w-[280px] sm:min-w-0 flex-1 snap-start">
                  <KanbanColumn
                    title="In Progress"
                    count={filteredTasks.filter((t) => t.status === "IN_PROGRESS" || t.status === "PENDING").length}
                    dotColor="bg-blue-500"
                    headerClass="text-blue-900"
                    badgeClass="bg-blue-100 text-blue-800"
                    emptyLabel="No tasks in progress"
                    tasks={filteredTasks.filter((t) => t.status === "IN_PROGRESS" || t.status === "PENDING")}
                    canCreate={canCreateTask}
                    onQuickAdd={() => setCreateModalOpen(true)}
                    onSelectTask={(id) => setDetailTaskId(id)}
                    onEditTask={(t, e) => {
                      e.stopPropagation();
                      setEditingTask(t);
                    }}
                    onCompleteTask={(id, e) => handleQuickComplete(id, e)}
                    onAddUpdate={(t, e) => {
                      e.stopPropagation();
                      setTodayUpdateTarget({
                        projectId: t.projectId,
                        projectName: t.projectName,
                        projectStageId: t.projectStageId,
                        stageName: t.stageName,
                        taskId: t.id,
                        taskTitle: t.title,
                      });
                    }}
                    canEdit={canEditTask}
                    canComplete={canCompleteTask}
                    canSubmitUpdate={canSubmitUpdate}
                  />
                </div>
              )}

              {/* Column 2: Completed */}
              {(statusFilter === "ALL" || statusFilter === "COMPLETED") && (
                <div className="min-w-[280px] sm:min-w-0 flex-1 snap-start">
                  <KanbanColumn
                    title="Completed"
                    count={filteredTasks.filter((t) => t.status === "COMPLETED").length}
                    dotColor="bg-emerald-500"
                    headerClass="text-emerald-900"
                    badgeClass="bg-emerald-100 text-emerald-800"
                    emptyLabel="No completed tasks yet"
                    tasks={filteredTasks.filter((t) => t.status === "COMPLETED")}
                    canCreate={false}
                    onSelectTask={(id) => setDetailTaskId(id)}
                    onEditTask={(t, e) => {
                      e.stopPropagation();
                      setEditingTask(t);
                    }}
                    onCompleteTask={(id, e) => handleQuickComplete(id, e)}
                    onAddUpdate={(t, e) => {
                      e.stopPropagation();
                      setTodayUpdateTarget({
                        projectId: t.projectId,
                        projectName: t.projectName,
                        projectStageId: t.projectStageId,
                        stageName: t.stageName,
                        taskId: t.id,
                        taskTitle: t.title,
                      });
                    }}
                    canEdit={canEditTask}
                    canComplete={canCompleteTask}
                    canSubmitUpdate={canSubmitUpdate}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Daily Updates History */}
      {activeTab === "history" && (
        <div className="space-y-4">
          {/* History Filters Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 p-3 bg-stone-50 rounded-xl border border-stone-200 text-xs">
            {/* Search */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-stone-400" />
              <input
                type="text"
                placeholder="Search daily updates, remarks..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-8 pr-2.5 py-1.5 bg-white border border-stone-200 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900"
              />
            </div>

            {/* Project Filter */}
            <div>
              <select
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                className="w-full py-1.5 px-2 bg-white border border-stone-200 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="ALL">All Projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Employee Filter */}
            <div>
              <select
                value={employeeFilter}
                onChange={(e) => setEmployeeFilter(e.target.value)}
                className="w-full py-1.5 px-2 bg-white border border-stone-200 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="ALL">All Employees</option>
                {historyEmployees.map(([empId, empName]) => (
                  <option key={empId} value={empId}>
                    {empName}
                  </option>
                ))}
              </select>
            </div>

            {/* Date Filter */}
            <div>
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="w-full py-1.5 px-2 bg-white border border-stone-200 rounded-md focus:outline-none focus:ring-1 focus:ring-stone-900"
              />
            </div>
          </div>

          {/* History Feed */}
          {loading ? (
            <div className="py-16 text-center text-stone-400 text-xs">
              Loading daily task updates...
            </div>
          ) : filteredUpdates.length === 0 ? (
            <Card className="p-8 text-center bg-white rounded-xl border border-stone-200">
              <Camera className="w-10 h-10 mx-auto mb-2 text-stone-300" />
              <h3 className="text-sm font-semibold text-stone-800">No daily updates recorded</h3>
              <p className="text-xs text-stone-500 mt-1 max-w-sm mx-auto">
                {searchTerm || projectFilter !== "ALL" || dateFilter
                  ? "No updates match the selected filters."
                  : "Daily work updates and site photographs submitted by employees will appear here in chronological order."}
              </p>
            </Card>
          ) : (
            <div className="space-y-3">
              {filteredUpdates.map((u) => (
                <Card
                  key={u.id}
                  className="p-4 bg-white rounded-xl border border-stone-200 shadow-sm hover:shadow transition"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 border-b border-stone-100 pb-3 mb-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-stone-900 text-sm">{u.title}</span>
                        {u.taskTitle && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-medium">
                            Task: {u.taskTitle}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 text-xs text-stone-500 mt-1">
                        <span className="flex items-center gap-1 font-medium text-stone-700">
                          <User className="w-3.5 h-3.5 text-stone-400" />
                          {u.employeeName}
                        </span>
                        <span>•</span>
                        <span className="flex items-center gap-1">
                          <Building className="w-3.5 h-3.5 text-stone-400" />
                          {u.projectName}
                        </span>
                        <span>•</span>
                        <span className="flex items-center gap-1">
                          <HardHat className="w-3.5 h-3.5 text-stone-400" />
                          {u.stageName}
                        </span>
                      </div>
                    </div>

                    <div className="text-right text-[11px] text-stone-400 shrink-0">
                      <div className="font-semibold text-stone-700">{formatDate(u.submissionDate)}</div>
                      <div>{formatDateTime(u.createdAt)}</div>
                    </div>
                  </div>

                  {u.remarks && (
                    <div className="mb-3 text-xs text-stone-600 bg-stone-50 p-2.5 rounded-lg border border-stone-200">
                      <span className="font-semibold text-stone-700 mr-1.5">Remarks:</span>
                      {u.remarks}
                    </div>
                  )}

                  {/* Photographs Gallery */}
                  {u.photos && u.photos.length > 0 && (
                    <div>
                      <span className="text-[11px] font-semibold text-stone-500 block mb-2">
                        Photographs ({u.photos.length})
                      </span>
                      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                        {u.photos.map((photo) => {
                          const url = `${API_URL}/api/tasks/photos/${photo.id}`;
                          return (
                            <div
                              key={photo.id}
                              onClick={() => setPreviewPhoto({ url, fileName: photo.fileName, contentType: photo.contentType })}
                              className="group relative rounded-lg overflow-hidden border border-stone-200 aspect-square bg-stone-100 cursor-pointer shadow-sm hover:shadow transition"
                            >
                              {photo.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(photo.fileName || "") ? <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#345CF4]"><FileText className="h-7 w-7" /><span className="text-[10px] font-semibold">Document</span></div> : <img src={url} alt={photo.fileName} className="w-full h-full object-cover" />}
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                                <Eye className="w-5 h-5" />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* MODAL 1: Create Task Modal */}
      {createModalOpen && (
        <CreateTaskModal
          projects={projects}
          onClose={() => setCreateModalOpen(false)}
          onSuccess={() => {
            setCreateModalOpen(false);
            loadData();
          }}
        />
      )}

      {/* MODAL 2: Edit Task Modal */}
      {editingTask && (
        <EditTaskModal
          task={editingTask}
          onClose={() => setEditingTask(null)}
          onSuccess={() => {
            setEditingTask(null);
            loadData();
          }}
        />
      )}

      {/* MODAL 3: Task Detail & History Modal */}
      {detailTaskId && (
        <TaskDetailModal
          taskId={detailTaskId}
          onClose={() => setDetailTaskId(null)}
          onEdit={() => {
            const t = tasks.find((item) => item.id === detailTaskId);
            if (t) {
              setDetailTaskId(null);
              setEditingTask(t);
            }
          }}
          onAddUpdate={(t) => {
            setDetailTaskId(null);
            setTodayUpdateTarget({
              projectId: t.projectId,
              projectName: t.projectName,
              projectStageId: t.projectStageId,
              stageName: t.stageName,
              taskId: t.id,
              taskTitle: t.title,
            });
          }}
          onPreviewPhoto={(url, fileName, contentType) => setPreviewPhoto({ url, fileName, contentType })}
          canEdit={canEditTask}
          canComplete={canCompleteTask}
          canSubmitUpdate={canSubmitUpdate}
          onTaskCompleted={() => loadData()}
        />
      )}

      {/* MODAL 4: Submit Today Task Modal */}
      {todayUpdateTarget && (
        <TodayTaskSubmitModal
          target={todayUpdateTarget}
          projects={projects}
          onClose={() => setTodayUpdateTarget(null)}
          onSuccess={() => {
            setTodayUpdateTarget(null);
            loadData();
          }}
        />
      )}

      {/* Lightbox Photo Preview */}
      {previewPhoto && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setPreviewPhoto(null)}
        >
          <div className="erp-modal-surface relative max-w-4xl max-h-[90vh] flex flex-col items-center">
            <button
              onClick={() => setPreviewPhoto(null)}
              className="absolute -top-10 right-0 text-white hover:text-stone-300 p-1"
            >
              <X className="w-6 h-6" />
            </button>
            {previewPhoto.contentType === "application/pdf" || /\.pdf$/i.test(previewPhoto.fileName || "") ? <iframe src={previewPhoto.url} title={previewPhoto.fileName || "PDF preview"} className="h-[80vh] w-[80vw] max-w-4xl rounded-md bg-white" onClick={(e) => e.stopPropagation()} /> : /\.(docx?)$/i.test(previewPhoto.fileName || "") || /wordprocessingml|msword/i.test(previewPhoto.contentType || "") ? <div className="flex h-64 w-80 flex-col items-center justify-center gap-3 rounded-md bg-white text-stone-700"><FileText className="h-14 w-14 text-[#345CF4]" /><span className="font-semibold">Word document</span><a href={previewPhoto.url} download={previewPhoto.fileName} className="rounded-lg bg-[#0055FF] px-3 py-2 text-xs font-semibold text-white">Download</a></div> : <img src={previewPhoto.url} alt="Site Task Photo" className="max-h-[85vh] max-w-full rounded-md shadow-2xl object-contain" onClick={(e) => e.stopPropagation()} />}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component: KanbanColumn
// ---------------------------------------------------------------------------
function KanbanColumn({
  title,
  count,
  dotColor,
  headerClass,
  badgeClass,
  emptyLabel,
  tasks,
  canCreate,
  onQuickAdd,
  onSelectTask,
  onEditTask,
  onCompleteTask,
  onAddUpdate,
  canEdit,
  canComplete,
  canSubmitUpdate,
}: {
  title: string;
  count: number;
  dotColor: string;
  headerClass: string;
  badgeClass: string;
  emptyLabel: string;
  tasks: TaskItem[];
  canCreate?: boolean;
  onQuickAdd?: () => void;
  onSelectTask: (taskId: string) => void;
  onEditTask: (task: TaskItem, e: React.MouseEvent) => void;
  onCompleteTask: (taskId: string, e: React.MouseEvent) => void;
  onAddUpdate: (task: TaskItem, e: React.MouseEvent) => void;
  canEdit: boolean;
  canComplete: boolean;
  canSubmitUpdate: boolean;
}) {
  return (
    <div className="flex flex-col bg-stone-100/70 rounded-2xl p-3 border border-stone-200/80 min-h-[500px]">
      {/* Column Header */}
      <div className="flex items-center justify-between mb-3 px-1">
        <div className="flex items-center gap-2">
          <span className={`w-2.5 h-2.5 rounded-full ${dotColor} shrink-0`} />
          <h3 className={`text-xs font-bold uppercase tracking-wider ${headerClass}`}>
            {title}
          </h3>
          <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${badgeClass}`}>
            {count}
          </span>
        </div>

        {canCreate && onQuickAdd && (
          <button
            type="button"
            onClick={onQuickAdd}
            className="p-1 text-stone-500 hover:text-stone-900 hover:bg-stone-200 rounded-md transition"
            title="Create Task"
          >
            <Plus className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Cards container */}
      <div className="space-y-3 flex-1">
        {tasks.length === 0 ? (
          <div className="border-2 border-dashed border-stone-200 rounded-xl p-6 text-center text-xs text-stone-400 flex flex-col items-center justify-center min-h-[140px] my-auto">
            <span>{emptyLabel}</span>
          </div>
        ) : (
          tasks.map((task) => (
            <KanbanCard
              key={task.id}
              task={task}
              onSelect={() => onSelectTask(task.id)}
              onEdit={(e) => onEditTask(task, e)}
              onComplete={(e) => onCompleteTask(task.id, e)}
              onUpdateToday={(e) => onAddUpdate(task, e)}
              canEdit={canEdit}
              canComplete={canComplete}
              canSubmitUpdate={canSubmitUpdate}
            />
          ))
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component: KanbanCard (ClickUp-Inspired compact design)
// ---------------------------------------------------------------------------
function KanbanCard({
  task,
  onSelect,
  onEdit,
  onComplete,
  onUpdateToday,
  canEdit,
  canComplete,
  canSubmitUpdate,
}: {
  task: TaskItem;
  onSelect: () => void;
  onEdit: (e: React.MouseEvent) => void;
  onComplete: (e: React.MouseEvent) => void;
  onUpdateToday: (e: React.MouseEvent) => void;
  canEdit: boolean;
  canComplete: boolean;
  canSubmitUpdate: boolean;
}) {
  const isCompleted = task.status === "COMPLETED";

  const priorityBadgeColor =
    task.priority === "HIGH"
      ? "bg-red-50 text-red-700 border-red-200"
      : task.priority === "MEDIUM"
        ? "bg-amber-50 text-amber-700 border-amber-200"
        : "bg-stone-50 text-stone-600 border-stone-200";

  const isOverdue =
    task.dueDate &&
    !isCompleted &&
    new Date(task.dueDate).getTime() < new Date().setHours(0, 0, 0, 0);

  const completedCount = task.completedAssigneesCount ?? 0;
  const totalCount = task.totalAssigneesCount ?? task.assignedEmployees?.length ?? 0;

  return (
    <div
      onClick={onSelect}
      className="group relative bg-white rounded-xl border border-stone-200/90 hover:border-amber-400 p-3.5 shadow-xs hover:shadow-md transition-all duration-150 cursor-pointer flex flex-col justify-between space-y-3"
    >
      <div className="space-y-2">
        {/* Top Tag Row */}
        <div className="flex items-center justify-between gap-1.5 text-[10px]">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className={`font-bold px-2 py-0.5 rounded-md border ${priorityBadgeColor}`}>
              {task.priority}
            </span>
            {task.isCarriedForward && (
              <span className="font-bold px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                Carried Forward
              </span>
            )}
          </div>
          <span className="inline-flex items-center gap-1 font-medium text-stone-500 bg-stone-50 px-2 py-0.5 rounded-md border border-stone-200 truncate max-w-[140px]">
            <HardHat className="w-3 h-3 shrink-0 text-stone-400" />
            <span className="truncate">{task.stageName}</span>
          </span>
        </div>

        {/* Task Title */}
        <h4 className="font-semibold text-stone-900 group-hover:text-amber-900 text-xs sm:text-sm leading-snug line-clamp-2">
          {task.title}
        </h4>

        {/* Project Tag */}
        <div className="flex items-center gap-1 text-[11px] text-stone-500 font-medium truncate">
          <Building className="w-3 h-3 shrink-0 text-stone-400" />
          <span className="truncate text-stone-700">{task.projectName}</span>
        </div>

        {/* Multi-assignee completion indicator if multiple */}
        {totalCount > 1 && (
          <div className="flex items-center gap-1.5 text-[10px] bg-stone-50 px-2 py-1 rounded-md border border-stone-200">
            <Users className="w-3 h-3 text-stone-400" />
            <span className="text-stone-600">
              Progress: <strong className="text-stone-900">{completedCount} of {totalCount}</strong> finished
            </span>
            {completedCount === totalCount && (
              <CheckCircle2 className="w-3 h-3 text-emerald-600 ml-auto" />
            )}
          </div>
        )}

        {/* Latest Work Update Pill */}
        {task.latestUpdate && (
          <div className="text-[10px] bg-amber-50/70 text-amber-900 px-2 py-1 rounded-md border border-amber-200/60 truncate flex items-center gap-1.5">
            <Camera className="w-3 h-3 text-amber-600 shrink-0" />
            <span className="truncate">
              <strong>{task.latestUpdate.employeeName}:</strong> {task.latestUpdate.title}
            </span>
          </div>
        )}
      </div>

      {/* Footer Info Row */}
      <div className="pt-2 border-t border-stone-100 flex items-center justify-between gap-2 text-[11px]">
        {/* Due Date or Date */}
        <div className="flex items-center gap-1 text-stone-500">
          <Clock className={`w-3 h-3 ${isOverdue ? "text-red-500" : "text-stone-400"}`} />
          {task.dueDate ? (
            <span className={`text-[10px] font-medium ${isOverdue ? "text-red-600 font-bold" : "text-stone-600"}`}>
              {isOverdue ? "Overdue: " : "Due: "}{formatDate(task.dueDate)}
            </span>
          ) : (
            <span className="text-[10px] text-stone-400">Created: {formatDate(task.createdAt)}</span>
          )}
        </div>

        {/* Quick Card Actions */}
        <div className="flex items-center gap-1">
          {!isCompleted && canSubmitUpdate && (
            <button
              type="button"
              onClick={onUpdateToday}
              title="Add Daily Update"
              className="p-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded border border-amber-200 transition"
            >
              <Camera className="w-3.5 h-3.5" />
            </button>
          )}

          {!isCompleted && canComplete && (
            <button
              type="button"
              onClick={onComplete}
              title="Mark Complete"
              className="p-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded border border-emerald-200 transition"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
          )}

          {canEdit && (
            <button
              type="button"
              onClick={onEdit}
              title="Edit Task"
              className="p-1 bg-stone-100 hover:bg-stone-200 text-stone-700 rounded transition"
            >
              <Edit className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Assigned Avatars / Initials */}
        <div className="flex items-center -space-x-1.5 overflow-hidden ml-auto">
          {task.assignedEmployees.slice(0, 3).map((emp) => {
            const initial = (emp.fullName || "?").charAt(0).toUpperCase();
            const isEmpDone = Boolean(emp.completedAt);
            return (
              <div
                key={emp.employeeId}
                title={`${emp.fullName} (${emp.employeeCode})${isEmpDone ? " - Completed" : " - In Progress"}`}
                className={`relative w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold border-2 border-white shadow-xs ${isEmpDone ? "bg-emerald-100 text-emerald-800" : "bg-stone-200 text-stone-700"
                  }`}
              >
                {initial}
                {isEmpDone && (
                  <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-1 ring-white" />
                )}
              </div>
            );
          })}
          {task.assignedEmployees.length > 3 && (
            <div className="w-6 h-6 rounded-full bg-stone-100 border-2 border-white flex items-center justify-center text-[9px] font-bold text-stone-500 shadow-xs">
              +{task.assignedEmployees.length - 3}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL: CreateTaskModal
// ---------------------------------------------------------------------------
function CreateTaskModal({
  projects,
  onClose,
  onSuccess,
}: {
  projects: Array<{ id: string; name: string; projectCode?: string }>;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [projectId, setProjectId] = useState(projects[0]?.id || "");
  const [stages, setStages] = useState<any[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  const [loadingContext, setLoadingContext] = useState(false);

  const [projectStageId, setProjectStageId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [selectedEmpIds, setSelectedEmpIds] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState<"LOW" | "MEDIUM" | "HIGH">("MEDIUM");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync initial projectId if projects loaded or changed
  useEffect(() => {
    if (!projectId && projects.length > 0 && projects[0]) {
      setProjectId(projects[0].id);
    }
  }, [projects, projectId]);

  // Load stages & assigned employees when projectId changes
  useEffect(() => {
    if (!projectId) {
      setStages([]);
      setEmployees([]);
      setProjectStageId("");
      setSelectedEmpIds([]);
      return;
    }
    let cancelled = false;
    const fetchContext = async () => {
      try {
        setLoadingContext(true);
        setError(null);
        const res = (await api(`/tasks/project-context/${projectId}`)) as any;
        if (!cancelled) {
          const loadedStages = res.stages ?? [];
          const loadedEmployees = res.employees ?? [];
          setStages(loadedStages);
          setEmployees(loadedEmployees);
          if (loadedStages.length > 0) {
            setProjectStageId(loadedStages[0].id);
          } else {
            setProjectStageId("");
          }
          setSelectedEmpIds([]);
        }
      } catch (err: any) {
        if (!cancelled) setError(err?.error?.message || err?.message || "Failed to load project stages and employees");
      } finally {
        if (!cancelled) setLoadingContext(false);
      }
    };
    fetchContext();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const toggleEmployee = (empId: string) => {
    setSelectedEmpIds((prev) =>
      prev.includes(empId) ? prev.filter((id) => id !== empId) : [...prev, empId]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId) {
      setError("Please select a project.");
      return;
    }
    if (!projectStageId) {
      setError("Please select a construction stage.");
      return;
    }
    if (!title.trim()) {
      setError("Task title is required.");
      return;
    }
    if (selectedEmpIds.length === 0) {
      setError("Please assign at least one employee to this task.");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);

      await api("/tasks", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          projectStageId,
          title: title.trim(),
          description: description.trim(),
          employeeIds: selectedEmpIds,
          dueDate: dueDate || null,
          priority,
        }),
      });

      onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to create task");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="erp-modal-surface bg-white max-w-lg w-full p-6 shadow-2xl relative my-8 border border-stone-200">
        <button onClick={onClose} className="absolute top-4 right-4 text-stone-400 hover:text-stone-700 p-1">
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <div className="p-2.5 bg-stone-900 rounded-lg text-white">
            <Plus className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-stone-900">Create Project Task</h2>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Project Selection */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Project <span className="text-red-500">*</span>
            </label>
            <select
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value);
                setProjectStageId("");
                setSelectedEmpIds([]);
              }}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
              required
            >
              {projects.length === 0 ? (
                <option value="">No authorized projects available</option>
              ) : (
                projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Construction Stage Selection */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Construction Stage <span className="text-red-500">*</span>
            </label>
            <select
              value={projectStageId}
              onChange={(e) => setProjectStageId(e.target.value)}
              disabled={loadingContext || stages.length === 0}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
              required
            >
              {loadingContext ? (
                <option value="">Loading stages...</option>
              ) : stages.length === 0 ? (
                <option value="">No stages available on this project</option>
              ) : (
                stages.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name} ({st.status})
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Task Title */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Task Title <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              placeholder="e.g. Electrical Conduit Laying & Distribution Box Check"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
              required
            />
          </div>

          {/* Task Description */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Description (Optional)
            </label>
            <textarea
              rows={2}
              placeholder="Provide specific instructions, specifications, or reference drawings..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>

          {/* Assigned Employee(s) Multi-Select */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-semibold text-stone-700">
                Assign Employees <span className="text-red-500">*</span>
              </label>
              <span className="text-[10px] text-stone-400">
                {selectedEmpIds.length} employee{selectedEmpIds.length === 1 ? "" : "s"} selected
              </span>
            </div>

            {loadingContext ? (
              <p className="text-xs text-stone-400 py-2">Loading assigned project team...</p>
            ) : employees.length === 0 ? (
              <p className="text-xs text-amber-700 bg-amber-50 p-2.5 rounded-lg border border-amber-200">
                No active employees are assigned to this project. You must assign employees to the project before allocating tasks.
              </p>
            ) : (
              <div className="max-h-36 overflow-y-auto border border-stone-200 rounded-lg p-2 space-y-1 bg-stone-50/50">
                {employees.map((emp) => {
                  const isChecked = selectedEmpIds.includes(emp.id);
                  return (
                    <label
                      key={emp.id}
                      className="flex items-center gap-2 p-1.5 hover:bg-stone-100 rounded cursor-pointer text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleEmployee(emp.id)}
                        className="rounded border-stone-300 text-stone-900 focus:ring-stone-900"
                      />
                      <span className="font-medium text-stone-800">{emp.fullName}</span>
                      {emp.employeeCode && (
                        <span className="text-[10px] text-stone-400 font-mono">({emp.employeeCode})</span>
                      )}
                      {emp.departmentName && (
                        <span className="text-[10px] px-1.5 py-0.5 bg-blue-50 text-blue-700 rounded font-medium">
                          {emp.departmentName}
                        </span>
                      )}
                      {emp.role && (
                        <span className="text-[9px] px-1.5 py-0.5 bg-stone-200 text-stone-600 rounded">
                          {emp.role}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* Priority & Due Date */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as any)}
                className="w-full text-xs border border-stone-300 rounded-md p-2.5 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Due Date (Optional)
              </label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full text-xs border border-stone-300 rounded-md p-2 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
              />
            </div>
          </div>

          {/* Submit Actions */}
          <div className="flex items-center justify-end gap-2 pt-3 border-t border-stone-200">
            <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || employees.length === 0}
              className="bg-stone-900 hover:bg-stone-800 text-white text-xs h-9 px-4"
            >
              {submitting ? "Creating Task..." : "Create Task"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL: EditTaskModal
// ---------------------------------------------------------------------------
function EditTaskModal({
  task,
  onClose,
  onSuccess,
}: {
  task: TaskItem;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description || "");
  const [priority, setPriority] = useState(task.priority);
  const [status, setStatus] = useState(task.status);
  const [dueDate, setDueDate] = useState(task.dueDate || "");
  const [selectedEmpIds, setSelectedEmpIds] = useState<string[]>(
    task.assignedEmployees.map((e) => e.employeeId)
  );
  const [employees, setEmployees] = useState<any[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const fetchTeam = async () => {
      try {
        const res = (await api(`/tasks/project-context/${task.projectId}`)) as any;
        if (!cancelled && res.employees) {
          setEmployees(res.employees);
        }
      } catch {
        // Continue
      }
    };
    fetchTeam();
    return () => {
      cancelled = true;
    };
  }, [task.projectId]);

  const toggleEmployee = (empId: string) => {
    setSelectedEmpIds((prev) =>
      prev.includes(empId) ? prev.filter((id) => id !== empId) : [...prev, empId]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Task title is required.");
      return;
    }
    if (selectedEmpIds.length === 0) {
      setError("At least one employee must remain assigned to this task.");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);

      await api(`/tasks/${task.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          priority,
          status,
          dueDate: dueDate || null,
          employeeIds: selectedEmpIds,
        }),
      });

      onSuccess();
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to update task");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="erp-modal-surface bg-white max-w-lg w-full p-6 shadow-2xl relative my-8 border border-stone-200">
        <button onClick={onClose} className="absolute top-4 right-4 text-stone-400 hover:text-stone-700 p-1">
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <div className="p-2.5 bg-stone-100 rounded-lg text-stone-800">
            <Edit className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-stone-900">Edit Task</h2>
            <p className="text-xs text-stone-500">{task.projectName} • {task.stageName}</p>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Task Title <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Description (Optional)
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as any)}
                className="w-full text-xs border border-stone-300 rounded-md p-2 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as any)}
                className="w-full text-xs border border-stone-300 rounded-md p-2 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="PENDING">Pending</option>
                <option value="IN_PROGRESS">In Progress</option>
                <option value="COMPLETED">Completed</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">Due Date</label>
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>

          {/* Assigned Employees */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Assigned Employees ({selectedEmpIds.length} selected)
            </label>
            <div className="max-h-32 overflow-y-auto border border-stone-200 rounded-lg p-2 space-y-1 bg-stone-50/50">
              {employees.map((emp) => {
                const isChecked = selectedEmpIds.includes(emp.id);
                return (
                  <label
                    key={emp.id}
                    className="flex items-center gap-2 p-1.5 hover:bg-stone-100 rounded cursor-pointer text-xs"
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleEmployee(emp.id)}
                      className="rounded border-stone-300 text-stone-900 focus:ring-stone-900"
                    />
                    <span className="font-medium text-stone-800">{emp.fullName}</span>
                    <span className="text-[10px] text-stone-400 font-mono">({emp.employeeCode})</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-stone-200">
            <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting}
              className="bg-stone-900 hover:bg-stone-800 text-white text-xs h-9 px-4"
            >
              {submitting ? "Saving..." : "Save Changes"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL: TaskDetailModal
// ---------------------------------------------------------------------------
function TaskDetailModal({
  taskId,
  onClose,
  onEdit,
  onAddUpdate,
  onPreviewPhoto,
  canEdit,
  canComplete,
  canSubmitUpdate,
  onTaskCompleted,
}: {
  taskId: string;
  onClose: () => void;
  onEdit: () => void;
  onAddUpdate: (task: TaskItem) => void;
  onPreviewPhoto: (url: string, fileName?: string, contentType?: string) => void;
  canEdit: boolean;
  canComplete: boolean;
  canSubmitUpdate: boolean;
  onTaskCompleted: () => void;
}) {
  const { user } = useAuth();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [completing, setCompleting] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [showReopenDialog, setShowReopenDialog] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [activeModalTab, setActiveModalTab] = useState<"updates" | "activity">("updates");
  const [error, setError] = useState<string | null>(null);

  const fetchDetail = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api(`/tasks/${taskId}`);
      setData(res);
    } catch (err: any) {
      setError(err?.error?.message || err?.message || "Failed to load task details");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDetail();
  }, [taskId]);

  const task = data?.task;
  const updates = data?.dailyUpdates ?? [];
  const activityHistory = data?.activityHistory ?? [];
  const isCompleted = task?.status === "COMPLETED";

  // Check if current user is an assigned employee
  const myAssignment = task?.assignedEmployees?.find(
    (e: any) => e.employeeId === user?.employeeId || e.employeeId === user?.id
  );
  const isAssigned = Boolean(myAssignment);
  const isMyWorkDone = Boolean(myAssignment?.completedAt);

  // Complete specific employee's assignment or whole task
  const handleCompleteAssignment = async (targetEmpId?: string, completeAll = false) => {
    try {
      setCompleting(true);
      await api(`/tasks/${taskId}/complete`, {
        method: "POST",
        body: JSON.stringify({
          employeeId: targetEmpId,
          completeAll,
        }),
      });
      onTaskCompleted();
      fetchDetail();
    } catch (err: any) {
      alert(err?.error?.message || err?.message || "Failed to complete work");
    } finally {
      setCompleting(false);
    }
  };

  // Reopen completed task
  const handleReopenTask = async () => {
    try {
      setReopening(true);
      await api(`/tasks/${taskId}/reopen`, {
        method: "POST",
        body: JSON.stringify({ reason: reopenReason.trim() }),
      });
      setShowReopenDialog(false);
      setReopenReason("");
      onTaskCompleted();
      fetchDetail();
    } catch (err: any) {
      alert(err?.error?.message || err?.message || "Failed to reopen task");
    } finally {
      setReopening(false);
    }
  };

  if (loading) {
    return (
      <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
        <div className="erp-modal-surface bg-white p-8 max-w-sm w-full text-center text-xs text-stone-500 shadow-xl flex flex-col items-center gap-3">
          <Clock className="w-6 h-6 animate-spin text-stone-400" />
          <span>Loading task details, team assignments, and history...</span>
        </div>
      </div>
    );
  }

  if (!task) return null;

  const completedCount = task.completedAssigneesCount ?? 0;
  const totalCount = task.totalAssigneesCount ?? task.assignedEmployees?.length ?? 0;
  const progressPercent = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="erp-modal-surface bg-white max-w-2xl w-full p-6 shadow-2xl relative my-8 border border-stone-200 text-stone-800">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-stone-400 hover:text-stone-700 p-1.5 rounded-lg hover:bg-stone-100 transition"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Task Header */}
        <div className="mb-4 pr-8">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${task.priority === "HIGH"
                  ? "bg-red-50 text-red-700 border-red-200"
                  : task.priority === "MEDIUM"
                    ? "bg-amber-50 text-amber-700 border-amber-200"
                    : "bg-stone-50 text-stone-700 border-stone-200"
                }`}
            >
              {task.priority} PRIORITY
            </span>

            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${task.status === "COMPLETED"
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                  : task.status === "IN_PROGRESS"
                    ? "bg-blue-50 text-blue-800 border-blue-200"
                    : "bg-stone-100 text-stone-700 border-stone-200"
                }`}
            >
              {task.status === "PENDING" ? "TO DO" : task.status.replace("_", " ")}
            </span>

            {task.reopenedAt && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 flex items-center gap-1">
                <RotateCcw className="w-3 h-3" /> Reopened
              </span>
            )}

            {task.isCarriedForward && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                Carried Forward from {formatDate(task.originalAssignedDate || task.dueDate || task.createdAt)}
              </span>
            )}
          </div>

          <h2 className="text-xl font-bold text-stone-900 leading-snug">{task.title}</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 mt-1.5">
            <span className="inline-flex items-center gap-1 font-medium text-stone-700">
              <Building className="w-3.5 h-3.5 text-stone-400" />
              {task.projectName}
            </span>
            <span>•</span>
            <span className="inline-flex items-center gap-1 font-medium text-stone-700">
              <HardHat className="w-3.5 h-3.5 text-stone-400" />
              {task.stageName}
            </span>
          </div>
        </div>

        {/* Reopened Banner if applicable */}
        {task.reopenedAt && (
          <div className="p-3 bg-purple-50/70 rounded-xl border border-purple-200 text-xs text-purple-900 mb-4 flex items-start gap-2">
            <RotateCcw className="w-4 h-4 text-purple-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">
                Task was reopened on {formatDateTime(task.reopenedAt)}
              </span>
              {task.reopenedReason && (
                <p className="text-purple-800 mt-0.5 italic">"{task.reopenedReason}"</p>
              )}
            </div>
          </div>
        )}

        {task.description && (
          <p className="text-xs text-stone-600 bg-stone-50 p-3 rounded-xl border border-stone-200 mb-4 whitespace-pre-wrap">
            {task.description}
          </p>
        )}

        {/* Metadata Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs p-3 bg-stone-50 rounded-xl border border-stone-200 mb-5">
          <div>
            <span className="text-stone-400 block text-[10px] uppercase font-bold">Created Date</span>
            <span className="font-semibold text-stone-800">{formatDate(task.createdAt)}</span>
          </div>
          <div>
            <span className="text-stone-400 block text-[10px] uppercase font-bold">Due Date</span>
            <span className={`font-semibold ${task.dueDate ? "text-stone-800" : "text-stone-400 italic"}`}>
              {task.dueDate ? formatDate(task.dueDate) : "None"}
            </span>
          </div>
          <div>
            <span className="text-stone-400 block text-[10px] uppercase font-bold">Created By</span>
            <span className="font-semibold text-stone-800">{task.createdByName}</span>
          </div>
          <div>
            <span className="text-stone-400 block text-[10px] uppercase font-bold">Overall Status</span>
            <span className="font-semibold text-stone-800">
              {task.status === "COMPLETED"
                ? `Completed ${task.completedByName ? `by ${task.completedByName}` : ""}`
                : "In Progress"}
            </span>
          </div>
        </div>

        {/* Assigned Team Members & Per-Employee Completion */}
        <div className="mb-5 p-3.5 bg-stone-50 rounded-xl border border-stone-200">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-stone-800 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-stone-500" />
              Assigned Team Progress: <span className="text-amber-800">{completedCount} of {totalCount} completed</span>
            </span>
            <span className="text-[11px] font-bold text-stone-600">{progressPercent}%</span>
          </div>

          {/* Progress Bar */}
          <div className="w-full bg-stone-200 h-1.5 rounded-full overflow-hidden mb-3">
            <div
              className={`h-full transition-all duration-300 ${progressPercent === 100 ? "bg-emerald-500" : "bg-blue-500"
                }`}
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          {/* Employee List with individual completion state */}
          <div className="space-y-1.5">
            {task.assignedEmployees?.map((emp: any) => {
              const isEmpDone = Boolean(emp.completedAt);
              const isCurrentEmp =
                emp.employeeId === user?.employeeId || emp.employeeId === user?.id;

              return (
                <div
                  key={emp.employeeId}
                  className="flex items-center justify-between p-2 bg-white rounded-lg border border-stone-200 text-xs"
                >
                  <div className="flex items-center gap-2 truncate">
                    <div
                      className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${isEmpDone ? "bg-emerald-100 text-emerald-800" : "bg-stone-100 text-stone-700"
                        }`}
                    >
                      {(emp.fullName || "?").charAt(0).toUpperCase()}
                    </div>
                    <div className="truncate">
                      <span className="font-semibold text-stone-900 mr-1.5">{emp.fullName}</span>
                      <span className="text-stone-400 font-mono text-[10px]">({emp.employeeCode})</span>
                      {emp.departmentName && (
                        <span className="ml-1.5 text-[9px] px-1.5 py-0.5 bg-blue-50 text-blue-700 rounded font-medium">
                          {emp.departmentName}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {isEmpDone ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                        Completed
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
                        <Clock className="w-3 h-3 text-amber-600" />
                        In Progress
                      </span>
                    )}

                    {/* Button for current employee to mark their own work completed */}
                    {!isEmpDone && !isCompleted && (isCurrentEmp || canComplete) && (
                      <Button
                        variant="secondary"
                        disabled={completing}
                        onClick={() => handleCompleteAssignment(emp.employeeId)}
                        className="text-[10px] h-6 px-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300"
                      >
                        <Check className="w-3 h-3 mr-0.5" />
                        {isCurrentEmp ? "Mark My Work Done" : "Mark Done"}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Action Buttons Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-stone-100 rounded-xl mb-5">
          <div className="flex flex-wrap items-center gap-2">
            {!isCompleted && canSubmitUpdate && (
              <Button
                variant="primary"
                onClick={() => onAddUpdate(task)}
                className="bg-amber-600 hover:bg-amber-700 text-white text-xs h-8 px-3"
              >
                <Camera className="w-3.5 h-3.5 mr-1" />
                Submit Daily Update
              </Button>
            )}

            {!isCompleted && isAssigned && !isMyWorkDone && (
              <Button
                variant="secondary"
                disabled={completing}
                onClick={() => handleCompleteAssignment(myAssignment.employeeId)}
                className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8 px-3"
              >
                <Check className="w-3.5 h-3.5 mr-1" />
                {completing ? "Saving..." : "Mark My Work Completed"}
              </Button>
            )}

            {!isCompleted && canComplete && (
              <Button
                variant="secondary"
                disabled={completing}
                onClick={() => handleCompleteAssignment(undefined, true)}
                className="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300 text-xs h-8 px-3"
              >
                <CheckCheck className="w-3.5 h-3.5 mr-1 text-emerald-600" />
                {completing ? "Completing..." : "Mark All Completed"}
              </Button>
            )}

            {isCompleted && user?.permissions.includes("tasks.edit") && (user.role === "OWNER" || user.role === "ADMIN" || user.role === "SUPER_ADMIN") && (
              <Button
                variant="secondary"
                onClick={() => setShowReopenDialog(true)}
                className="bg-purple-50 hover:bg-purple-100 text-purple-800 border-purple-200 text-xs h-8 px-3"
              >
                <RotateCcw className="w-3.5 h-3.5 mr-1 text-purple-600" />
                Reopen Task
              </Button>
            )}
          </div>

          {canEdit && (
            <Button variant="ghost" onClick={onEdit} className="text-xs h-8 px-3 text-stone-700">
              <Edit className="w-3.5 h-3.5 mr-1" />
              Edit Details
            </Button>
          )}
        </div>

        {/* Inline Reopen Dialog */}
        {showReopenDialog && (
          <div className="p-3.5 bg-purple-50 rounded-xl border border-purple-200 mb-5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-purple-900 flex items-center gap-1.5">
                <RotateCcw className="w-3.5 h-3.5 text-purple-600" />
                Reopen Completed Task
              </span>
              <button
                type="button"
                onClick={() => setShowReopenDialog(false)}
                className="text-purple-400 hover:text-purple-700 text-xs"
              >
                Cancel
              </button>
            </div>
            <p className="text-[11px] text-purple-700">
              Provide a reason for reopening this task. It will be returned to In Progress and previous history will be preserved.
            </p>
            <input
              type="text"
              placeholder="e.g. Additional inspection or electrical rework required"
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              className="w-full text-xs p-2 bg-white border border-purple-200 rounded-md focus:outline-none focus:ring-1 focus:ring-purple-700"
            />
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => setShowReopenDialog(false)}
                className="text-xs h-7 px-2.5"
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={reopening}
                onClick={handleReopenTask}
                className="bg-purple-700 hover:bg-purple-800 text-white text-xs h-7 px-3"
              >
                {reopening ? "Reopening..." : "Confirm Reopen"}
              </Button>
            </div>
          </div>
        )}

        {/* Modal Section Tabs */}
        <div className="flex items-center gap-2 border-b border-stone-200 text-xs font-medium mb-3">
          <button
            type="button"
            onClick={() => setActiveModalTab("updates")}
            className={`flex items-center gap-1.5 px-3 py-2 border-b-2 font-semibold transition ${activeModalTab === "updates"
                ? "border-amber-600 text-amber-700"
                : "border-transparent text-stone-500 hover:text-stone-800"
              }`}
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Daily Photo Updates</span>
            <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-stone-100 font-bold">
              {updates.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveModalTab("activity")}
            className={`flex items-center gap-1.5 px-3 py-2 border-b-2 font-semibold transition ${activeModalTab === "activity"
                ? "border-amber-600 text-amber-700"
                : "border-transparent text-stone-500 hover:text-stone-800"
              }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Activity History</span>
            <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-stone-100 font-bold">
              {activityHistory.length}
            </span>
          </button>
        </div>

        {/* TAB 1: Daily Updates with Photos */}
        {activeModalTab === "updates" && (
          <div>
            {updates.length === 0 ? (
              <p className="text-xs text-stone-400 italic p-6 text-center bg-stone-50 rounded-xl border border-stone-200">
                No daily updates submitted against this task yet.
              </p>
            ) : (
              <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
                {updates.map((upd: any) => (
                  <div key={upd.id} className="p-3 bg-stone-50 rounded-xl border border-stone-200 text-xs">
                    <div className="flex items-center justify-between font-semibold text-stone-900 mb-1">
                      <span>{upd.title}</span>
                      <span className="text-[10px] text-stone-400 font-normal">
                        {formatDate(upd.submissionDate)} • {formatDateTime(upd.createdAt)}
                      </span>
                    </div>
                    <div className="text-stone-500 text-[11px] mb-2">
                      Submitted by: <strong className="text-stone-700">{upd.employeeName}</strong>
                    </div>

                    {upd.remarks && (
                      <p className="text-stone-700 bg-white p-2 rounded-lg border border-stone-200 mb-2">
                        {upd.remarks}
                      </p>
                    )}

                    {upd.photos && upd.photos.length > 0 && (
                      <div className="grid grid-cols-4 gap-2 pt-1">
                        {upd.photos.map((photo: any) => {
                          const url = `${API_URL}/api/tasks/photos/${photo.id}`;
                          return (
                            <div
                              key={photo.id}
                              onClick={() => onPreviewPhoto(url, photo.fileName, photo.contentType)}
                              className="relative group rounded-lg overflow-hidden aspect-square border border-stone-200 cursor-pointer bg-stone-200"
                            >
                              {photo.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(photo.fileName || "") ? <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#345CF4]"><FileText className="h-7 w-7" /><span className="text-[10px] font-semibold">Document</span></div> : <img src={url} alt={photo.fileName} className="w-full h-full object-cover group-hover:scale-105 transition duration-150" />}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: Chronological Activity History */}
        {activeModalTab === "activity" && (
          <div>
            {activityHistory.length === 0 ? (
              <p className="text-xs text-stone-400 italic p-6 text-center bg-stone-50 rounded-xl border border-stone-200">
                No recorded activity on this task yet.
              </p>
            ) : (
              <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                {activityHistory.map((item: any) => {
                  let badgeDot = "bg-stone-400";
                  if (item.action === "CREATED") badgeDot = "bg-blue-500";
                  else if (item.action === "STATUS_CHANGED") badgeDot = "bg-amber-500";
                  else if (item.action === "TASK_COMPLETED" || item.action === "EMPLOYEE_COMPLETED")
                    badgeDot = "bg-emerald-500";
                  else if (item.action === "REOPENED") badgeDot = "bg-purple-500";

                  return (
                    <div
                      key={item.id}
                      className="p-2.5 bg-stone-50 rounded-lg border border-stone-200 text-xs flex items-start gap-2.5"
                    >
                      <span className={`w-2 h-2 rounded-full ${badgeDot} shrink-0 mt-1.5`} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1 mb-0.5">
                          <span className="font-semibold text-stone-900 truncate">
                            {item.actorName}
                          </span>
                          <span className="text-[10px] text-stone-400 shrink-0">
                            {formatDateTime(item.createdAt)}
                          </span>
                        </div>
                        <p className="text-stone-600 text-[11px] leading-relaxed">
                          {item.details || item.action}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end pt-4 border-t border-stone-200 mt-5">
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MODAL: TodayTaskSubmitModal (Standalone modal with project/stage selector)
// ---------------------------------------------------------------------------
function TodayTaskSubmitModal({
  target,
  projects,
  onClose,
  onSuccess,
}: {
  target: {
    projectId: string;
    projectName: string;
    projectStageId: string;
    stageName: string;
    taskId?: string;
    taskTitle?: string;
  };
  projects: Array<{ id: string; name: string; projectCode?: string }>;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { user } = useAuth();
  const [projectId, setProjectId] = useState(target.projectId);
  const [stages, setStages] = useState<any[]>([]);
  const [stageId, setStageId] = useState(target.projectStageId);
  const [taskId, setTaskId] = useState(target.taskId || "");
  const [assignedTasks, setAssignedTasks] = useState<any[]>([]);

  const [title, setTitle] = useState("");
  const [remarks, setRemarks] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  // Auto title generator
  const today = new Date();
  const day = String(today.getDate()).padStart(2, "0");
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const year = today.getFullYear();
  const autoTitlePlaceholder = `${user?.displayName || "Employee"} - ${day}-${month}-${year}`;

  // Load stages when project changes
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    const fetchStages = async () => {
      try {
        const res = (await api(`/tasks/project-context/${projectId}`)) as any;
        if (!cancelled && res.stages) {
          setStages(res.stages);
          if (!stageId && res.stages.length > 0) {
            setStageId(res.stages[0].id);
          }
        }
      } catch {
        // Continue
      }
    };
    fetchStages();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // Load tasks for this stage
  useEffect(() => {
    if (!projectId || !stageId) return;
    let cancelled = false;
    const fetchTasks = async () => {
      try {
        const res = (await api(`/tasks?projectId=${projectId}&stageId=${stageId}&assignedToMe=true`)) as any;
        if (!cancelled && res.items) {
          setAssignedTasks(res.items);
        }
      } catch {
        // Continue
      }
    };
    fetchTasks();
    return () => {
      cancelled = true;
    };
  }, [projectId, stageId]);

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
    if (files.length === 0) {
      setError("Please capture or upload at least one photograph of today's work.");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);

      const form = new FormData();
      form.append("projectId", projectId);
      form.append("projectStageId", stageId);
      if (taskId) form.append("taskId", taskId);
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
        <button onClick={onClose} className="absolute top-4 right-4 text-stone-400 hover:text-stone-700 p-1">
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
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Project</label>
              <select
                value={projectId}
                onChange={(e) => {
                  setProjectId(e.target.value);
                  setStageId("");
                  setTaskId("");
                }}
                className="w-full text-xs border border-stone-300 rounded-md p-2 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
                required
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Construction Stage</label>
              <select
                value={stageId}
                onChange={(e) => setStageId(e.target.value)}
                className="w-full text-xs border border-stone-300 rounded-md p-2 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
                required
              >
                {stages.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Assigned Task (Optional)
            </label>
            <select
              value={taskId}
              onChange={(e) => setTaskId(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 bg-white focus:outline-none focus:ring-1 focus:ring-stone-900"
            >
              <option value="">-- General Work (No Specific Task) --</option>
              {assignedTasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} [{t.priority}] — {t.status}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-semibold text-stone-700">Task Title (Optional)</label>
              <span className="text-[10px] text-stone-400">Defaults to: {autoTitlePlaceholder}</span>
            </div>
            <input
              type="text"
              placeholder={autoTitlePlaceholder}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>

          {/* Photo Section */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Photographs <span className="text-red-500">*</span>
            </label>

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
                className="flex items-center justify-center gap-2 p-2.5 border border-stone-300 rounded-lg hover:bg-stone-50 text-xs font-medium text-stone-700 transition"
              >
                <Camera className="w-4 h-4 text-amber-600" />
                Capture Photo
              </button>
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="flex items-center justify-center gap-2 p-2.5 border border-stone-300 rounded-lg hover:bg-stone-50 text-xs font-medium text-stone-700 transition"
              >
                <Upload className="w-4 h-4 text-stone-600" />
                Upload Photo
              </button>
            </div>

            {previews.length > 0 ? (
              <div className="grid grid-cols-4 gap-2 mt-3">
                {previews.map((src, i) => (
                  <div key={i} className="relative group rounded-md overflow-hidden border border-stone-200 aspect-square">
                    {files[i]?.type === "application/pdf" || files[i]?.type.includes("word") || /\.(pdf|docx?)$/i.test(files[i]?.name || "") ? <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#345CF4]"><FileText className="h-7 w-7" /><span className="text-[10px] font-semibold">Document</span></div> : <img src={src} alt="Preview" className="w-full h-full object-cover" />}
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

          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">Remarks (Optional)</label>
            <textarea
              rows={2}
              placeholder="Notes or site observations..."
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              className="w-full text-xs border border-stone-300 rounded-md p-2.5 focus:outline-none focus:ring-1 focus:ring-stone-900"
            />
          </div>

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
