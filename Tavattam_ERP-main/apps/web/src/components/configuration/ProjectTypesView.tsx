import { MasterActions, MasterSearch, MasterStatus, MasterTable, masterAddClass, masterFilterClass, masterHeadingClass, masterListClass, masterRowClass, masterToolbarClass } from "./MasterTable";
import { useEffect, useState, type FormEvent } from "react";
import { Check, FolderTree, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useAuth } from "../../auth";
import { Button, Card, Dialog, Dropdown, ErrorNotice, Input } from "../ui";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";

export interface ProjectTypeItem {
  id: string;
  name: string;
  code: string;
  description: string;
  isActive: boolean;
  stages?: any[];
  stageTemplateIds?: string[];
}

export interface StageTemplateOption {
  id: string;
  name: string;
  code?: string;
  defaultOrder?: number;
}

function generateProjectTypeCode(name: string): string {
  const rawSlug = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30);
  return rawSlug.length >= 2 ? rawSlug : "PT";
}

export function ProjectTypesView() {
  const { user, plan } = useAuth();
  const isBasicPlan = !plan?.name || plan.name === "BASIC" || plan.name === "STANDARD";
  const isAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER";
  const isSuperAdmin = user?.role === "SUPER_ADMIN";

  const [items, setItems] = useState<ProjectTypeItem[]>([]);
  const [stageTemplates, setStageTemplates] = useState<StageTemplateOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successNotice, setSuccessNotice] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");

  // Add modal state
  const [openAdd, setOpenAdd] = useState(false);
  const [addName, setAddName] = useState("");
  const [addCode, setAddCode] = useState("");
  const [addDescription, setAddDescription] = useState("");
  const [addStageIds, setAddStageIds] = useState<string[]>([]);
  const [submittingAdd, setSubmittingAdd] = useState(false);
  const [addError, setAddError] = useState("");

  // Edit modal state
  const [editingItem, setEditingItem] = useState<ProjectTypeItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editCode, setEditCode] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editStageIds, setEditStageIds] = useState<string[]>([]);
  const [submittingEdit, setSubmittingEdit] = useState(false);
  const [editError, setEditError] = useState("");

  // Delete dialog state
  const [deletingItem, setDeletingItem] = useState<ProjectTypeItem | null>(null);
  const [deletingAssociatedProjects, setDeletingAssociatedProjects] = useState<Array<{ id: string; name: string; projectCode?: string }>>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [targetReassignId, setTargetReassignId] = useState("");
  const [submittingReassign, setSubmittingReassign] = useState(false);
  const [showReassignForm, setShowReassignForm] = useState(false);
  const [submittingDelete, setSubmittingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  // Toggling status state
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const loadData = async () => {
    try {
      setLoading(true);
      setError("");
      const [typesRes, stagesRes] = await Promise.all([
        api<{ items: ProjectTypeItem[] }>("/admin/project-types"),
        api<{ items: StageTemplateOption[] }>("/admin/stage-templates").catch(() => ({ items: [] })),
      ]);
      setItems(typesRes.items || []);
      setStageTemplates(stagesRes.items || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load project types");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const handleOpenAdd = () => {
    setAddName("");
    setAddCode("");
    setAddDescription("");
    setAddStageIds([]);
    setAddError("");
    setOpenAdd(true);
  };

  const handleSaveAdd = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = addName.trim();
    if (!trimmedName || trimmedName.length < 2) {
      setAddError("Project type name must be at least 2 characters.");
      return;
    }

    try {
      setSubmittingAdd(true);
      setAddError("");
      const autoCode = generateProjectTypeCode(trimmedName);
      await api("/admin/project-types", {
        method: "POST",
        body: JSON.stringify({
          name: trimmedName,
          code: isBasicPlan ? autoCode : (addCode.trim() ? addCode.trim().toUpperCase() : autoCode),
          description: addDescription.trim(),
          stageTemplateIds: isBasicPlan ? [] : addStageIds,
        }),
      });
      setSuccessNotice(`Project type "${trimmedName}" created successfully.`);
      setOpenAdd(false);
      await loadData();
    } catch (err: any) {
      setAddError(err?.message || "Failed to create project type.");
    } finally {
      setSubmittingAdd(false);
    }
  };

  const handleOpenEdit = (item: ProjectTypeItem) => {
    setEditingItem(item);
    setEditName(item.name);
    setEditCode(item.code || "");
    setEditDescription(item.description || "");
    setEditStageIds(item.stageTemplateIds || item.stages?.map((s) => s.id) || []);
    setEditError("");
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    const trimmedName = editName.trim();
    if (!trimmedName || trimmedName.length < 2) {
      setEditError("Project type name must be at least 2 characters.");
      return;
    }

    try {
      setSubmittingEdit(true);
      setEditError("");
      const autoCode = editingItem.code || generateProjectTypeCode(trimmedName);
      const preservedStageIds = editingItem.stageTemplateIds || editingItem.stages?.map((s) => s.id) || undefined;
      await api(`/admin/project-types/${editingItem.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: trimmedName,
          code: isBasicPlan ? autoCode : (editCode.trim() ? editCode.trim().toUpperCase() : autoCode),
          description: editDescription.trim(),
          stageTemplateIds: isBasicPlan ? preservedStageIds : editStageIds,
        }),
      });
      setSuccessNotice(`Project type "${trimmedName}" updated successfully.`);
      setEditingItem(null);
      await loadData();
    } catch (err: any) {
      setEditError(err?.message || "Failed to update project type.");
    } finally {
      setSubmittingEdit(false);
    }
  };

  const handleToggleStatus = async (item: ProjectTypeItem) => {
    const nextStatus = !item.isActive;
    try {
      setTogglingId(item.id);
      await api(`/admin/project-types/${item.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: nextStatus }),
      });
      setSuccessNotice(
        `Project type "${item.name}" set to ${nextStatus ? "Active" : "Inactive"}.`,
      );
      await loadData();
    } catch (err: any) {
      setError(err?.message || "Failed to toggle status.");
    } finally {
      setTogglingId(null);
    }
  };

  const handleOpenDelete = async (item: ProjectTypeItem) => {
    setDeletingItem(item);
    setDeleteError("");
    setDeletingAssociatedProjects([]);
    setShowReassignForm(false);
    setTargetReassignId("");
    setLoadingProjects(true);

    try {
      const res = await api<{ count: number; items: Array<{ id: string; name: string; projectCode?: string }> }>(
        `/admin/project-types/${item.id}/projects`,
      );
      setDeletingAssociatedProjects(res.items || []);
    } catch {
      setDeletingAssociatedProjects([]);
    } finally {
      setLoadingProjects(false);
    }
  };

  const handleDeactivateFromModal = async () => {
    if (!deletingItem) return;
    try {
      setSubmittingDelete(true);
      setDeleteError("");
      await api(`/admin/project-types/${deletingItem.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: false }),
      });
      setSuccessNotice(`Project type "${deletingItem.name}" deactivated successfully.`);
      setDeletingItem(null);
      await loadData();
    } catch (err: any) {
      setDeleteError(err?.message || "Failed to deactivate project type.");
    } finally {
      setSubmittingDelete(false);
    }
  };

  const handleReassignProjects = async () => {
    if (!deletingItem || !targetReassignId) return;
    try {
      setSubmittingReassign(true);
      setDeleteError("");
      const res = await api<{ success: boolean; message: string; reassignedCount: number }>(
        `/admin/project-types/${deletingItem.id}/reassign`,
        {
          method: "POST",
          body: JSON.stringify({ targetProjectTypeId: targetReassignId }),
        },
      );
      setSuccessNotice(res.message || "Projects reassigned successfully.");
      setDeletingAssociatedProjects([]);
      setShowReassignForm(false);
      await loadData();
    } catch (err: any) {
      setDeleteError(err?.message || "Failed to reassign projects.");
    } finally {
      setSubmittingReassign(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingItem) return;
    try {
      setSubmittingDelete(true);
      setDeleteError("");
      await api(`/admin/project-types/${deletingItem.id}`, {
        method: "DELETE",
      });
      setSuccessNotice(`Project type "${deletingItem.name}" deleted successfully.`);
      setDeletingItem(null);
      await loadData();
    } catch (err: any) {
      setDeleteError(err?.message || "Failed to delete project type.");
    } finally {
      setSubmittingDelete(false);
    }
  };

  const toggleStageSelection = (stageId: string, current: string[], setter: (val: string[]) => void) => {
    if (current.includes(stageId)) {
      setter(current.filter((id) => id !== stageId));
    } else {
      setter([...current, stageId]);
    }
  };

  const filteredItems = items.filter((item) => {
    if (statusFilter === "ACTIVE" && !item.isActive) return false;
    if (statusFilter === "INACTIVE" && item.isActive) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = item.name.toLowerCase().includes(q);
      const matchCode = item.code?.toLowerCase().includes(q);
      const matchDesc = item.description?.toLowerCase().includes(q);
      return matchName || matchCode || matchDesc;
    }
    return true;
  });

  const renderActions = (item: ProjectTypeItem) => <MasterActions name={item.name} active={item.isActive} onEdit={() => handleOpenEdit(item)}
      onToggle={(!item.isActive || !isBasicPlan) ? () => void handleToggleStatus(item) : undefined} toggleDisabled={togglingId === item.id}
      onDelete={isSuperAdmin ? () => void handleOpenDelete(item) : undefined} />;

  return (
    <div className={masterListClass}>
      {/* Header bar */}
      <div className={masterToolbarClass}>
        <div>
          <h2 className={masterHeadingClass}>
            Project Types
          </h2>
          {/* <p className="mt-1 text-xs sm:text-sm text-[#69768B]">
            Classifications for construction projects, templates, and stage sequences.
          </p> */}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => void loadData()}
            disabled={loading}
            className="h-9 gap-1.5 px-2.5 text-xs sm:px-3"
            title="Refresh list"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>

          {isAdmin && (
            <Button
              type="button"
              variant="primary"
              onClick={handleOpenAdd}
            className={masterAddClass}
            >
              <Plus size={16} />
              <span className="sm:inline">Add Project Type</span>
            </Button>
          )}
        </div>
      </div>

      {error && <ErrorNotice message={error} />}

      {successNotice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800 flex items-center justify-between">
          <span>{successNotice}</span>
          <button
            type="button"
            onClick={() => setSuccessNotice("")}
            className="text-emerald-700 hover:text-emerald-900 text-xs ml-3"
          >
            ✕
          </button>
        </div>
      )}

      {/* Filter and Search Bar */}
      <div className={masterFilterClass}>
        <MasterSearch
          placeholder={
            isBasicPlan
              ? "Search project types by name or description..."
              : "Search project types by name, code or description..."
          }
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <span className="text-[11px] font-medium text-[#69768B]">{filteredItems.length} records</span>
          <Dropdown value={statusFilter} onChange={(value) => setStatusFilter(value as "ALL" | "ACTIVE" | "INACTIVE")} ariaLabel="Filter project types by status" options={[{ value: "ALL", label: "All Status" }, { value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} className="w-36 shrink-0" />
        </div>
      </div>

      {/* List Card */}
      <div className="hidden lg:block">
        {loading && !items.length ? (
          <div className="py-12 text-center text-xs text-[#69768B]">
            Loading project classifications…
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="py-12 text-center">
            <FolderTree size={36} className="mx-auto text-slate-300 mb-2" />
            <p className="text-sm font-semibold text-[#17243B]">No Project Types Found</p>
            <p className="text-xs text-[#69768B] mt-1">
              {searchQuery ? "Try refining your search filter." : "Create your first project type."}
            </p>
          </div>
        ) : (
          <MasterTable>
            <thead>
              <tr>
                <th className="font-semibold">Type Name</th>
                {!isBasicPlan && <th className="font-semibold">Code</th>}
                <th className="font-semibold">Description</th>
                {!isBasicPlan && <th className="font-semibold">Linked Stages</th>}
                {!isBasicPlan && <th className="font-semibold text-center">Status</th>}
                {isAdmin && <th className="font-semibold text-right">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => (
                <tr key={item.id} className={masterRowClass}>
                  <td className="font-semibold text-[#17243B]">
                    <div className="flex items-center gap-2">
                      <span>{item.name}</span>
                      {isBasicPlan && !item.isActive && <MasterStatus active={false} />}
                    </div>
                  </td>
                  {!isBasicPlan && (
                    <td>
                      <span className="font-mono text-xs rounded bg-slate-100 px-1.5 py-0.5 text-slate-700">
                        {item.code || "—"}
                      </span>
                    </td>
                  )}
                  <td className="text-[#69768B] max-w-md">
                    {item.description || "—"}
                  </td>
                  {!isBasicPlan && (
                    <td>
                      <span className="inline-flex items-center rounded-full bg-blue-50 border border-blue-200 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                        {item.stages?.length || item.stageTemplateIds?.length || 0} Stages
                      </span>
                    </td>
                  )}
                  {!isBasicPlan && (
                    <td className="text-center">
                      <MasterStatus active={item.isActive} />
                    </td>
                  )}
                  {isAdmin && (
                    <td className="text-right">{renderActions(item)}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </MasterTable>
        )}
      </div>

      {!loading && filteredItems.length > 0 && (
        <div className="space-y-2 lg:hidden">
          {filteredItems.map((item) => {
            const stageCount = item.stages?.length || item.stageTemplateIds?.length || 0;
            return (
              <Card key={item.id} className="border-[#E5EAF2] p-3 shadow-xs">
                <div className="flex items-start gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-[#345CF4]"><FolderTree size={18} /></span>
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-[#17243B]">{item.name}</p><p className="mt-1 text-[11px] text-[#69768B]">Code: <span className="font-mono text-[#345CF4]">{item.code || "—"}</span></p></div>
                  <MasterStatus active={item.isActive} />
                  {isAdmin && renderActions(item)}
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#E5EAF2] pt-2.5 text-[11px] text-[#69768B]"><div><span className="block text-[10px] uppercase tracking-wide text-[#94A3B8]">Linked stages</span><span className="font-semibold text-[#17243B]">{stageCount}</span></div><div><span className="block text-[10px] uppercase tracking-wide text-[#94A3B8]">Description</span><span className="block break-words text-[#17243B]">{item.description || "—"}</span></div></div>
              </Card>
            );
          })}
        </div>
      )}
      {loading && !items.length && <Card className="border-[#E5EAF2] p-8 text-center text-xs text-[#69768B] shadow-xs lg:hidden">Loading project classifications…</Card>}
      {!loading && filteredItems.length === 0 && <Card className="border-[#E5EAF2] p-8 text-center shadow-xs lg:hidden"><FolderTree size={30} className="mx-auto mb-2 text-slate-300" /><p className="text-sm font-semibold text-[#17243B]">No Project Types Found</p><p className="mt-1 text-xs text-[#69768B]">{searchQuery ? "Try refining your search filter." : "Create your first project type."}</p></Card>}

      {/* Add Project Type Dialog */}
      <Dialog
        open={openAdd}
        onClose={() => !submittingAdd && setOpenAdd(false)}
        title="Add New Project Type"
        className={cn(isBasicPlan ? "max-w-md" : "max-w-lg")}
      >
        <form onSubmit={handleSaveAdd} className="space-y-4">
          {addError && <ErrorNotice message={addError} />}

          <div>
            <label className="block text-xs font-semibold text-[#17243B] mb-1">
              Type Name <span className="text-rose-500">*</span>
            </label>
            <Input
              value={addName}
              onChange={(e) => setAddName(e.target.value)}
              placeholder="e.g. Commercial Office Complex"
              required
              minLength={2}
            />
          </div>

          {!isBasicPlan && (
            <label className="block">
              <span className="label text-xs font-semibold text-[#17243B]">
                Code (Optional)
              </span>
              <Input
                value={addCode}
                onChange={(e) => setAddCode(e.target.value)}
                placeholder="e.g. COMM_OFFICE (auto-generated if empty)"
              />
              <span className="text-[11px] text-[#69768B]">Letters, numbers, hyphens, and underscores only.</span>
            </label>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#17243B] mb-1">
              Description <span className="text-[#69768B] font-normal">(Optional)</span>
            </label>
            <textarea
              value={addDescription}
              onChange={(e) => setAddDescription(e.target.value)}
              placeholder="Brief description of this classification..."
              rows={3}
              className="w-full rounded-xl border border-[#E5EAF2] bg-white p-3 text-xs text-[#17243B] focus:border-[#345CF4] focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#E5EAF2]">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setOpenAdd(false)}
              disabled={submittingAdd}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submittingAdd}
              className="bg-[#345CF4] hover:bg-[#2347D6] text-white"
            >
              {submittingAdd ? "Creating…" : "Create Project Type"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Edit Project Type Dialog */}
      <Dialog
        open={Boolean(editingItem)}
        onClose={() => !submittingEdit && setEditingItem(null)}
        title="Edit Project Type"
        className={cn(isBasicPlan ? "max-w-md" : "max-w-lg")}
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          {editError && <ErrorNotice message={editError} />}

          <div>
            <label className="block text-xs font-semibold text-[#17243B] mb-1">
              Type Name <span className="text-rose-500">*</span>
            </label>
            <Input
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              required
              minLength={2}
            />
          </div>

          {!isBasicPlan && (
            <label className="block">
              <span className="label text-xs font-semibold text-[#17243B]">
                Code (Optional)
              </span>
              <Input
                value={editCode}
                onChange={(e) => setEditCode(e.target.value)}
                placeholder="e.g. COMM_OFFICE"
              />
            </label>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#17243B] mb-1">
              Description <span className="text-[#69768B] font-normal">(Optional)</span>
            </label>
            <textarea
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              rows={3}
              className="w-full rounded-xl border border-[#E5EAF2] bg-white p-3 text-xs text-[#17243B] focus:border-[#345CF4] focus:outline-none"
            />
          </div>

          {!isBasicPlan && stageTemplates.length > 0 && (
            <div>
              <span className="label text-xs font-semibold text-[#17243B] block mb-1">
                Link Stage Templates
              </span>
              <div className="max-h-40 overflow-y-auto rounded-lg border border-[#E5EAF2] p-2 space-y-1">
                {stageTemplates.map((st) => {
                  const isChecked = editStageIds.includes(st.id);
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => toggleStageSelection(st.id, editStageIds, setEditStageIds)}
                      className={cn(
                        "w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs text-left transition-colors",
                        isChecked ? "bg-blue-50 text-[#345CF4] font-semibold" : "hover:bg-[#F5F7FB] text-[#17243B]",
                      )}
                    >
                      <span>{st.name}</span>
                      {isChecked && <Check size={14} className="text-[#345CF4]" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-[#E5EAF2]">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setEditingItem(null)}
              disabled={submittingEdit}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submittingEdit}
              className="bg-[#345CF4] hover:bg-[#2347D6] text-white"
            >
              {submittingEdit ? "Saving…" : "Save Changes"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(deletingItem)}
        onClose={() => !submittingDelete && !submittingReassign && setDeletingItem(null)}
        title={deletingAssociatedProjects.length > 0 ? "Project Type In Use" : "Confirm Delete Project Type"}
        className="max-w-md"
      >
        <div className="space-y-4">
          {deleteError && <ErrorNotice message={deleteError} />}

          {loadingProjects ? (
            <div className="py-6 text-center text-xs text-[#69768B]">
              Checking project references…
            </div>
          ) : deletingAssociatedProjects.length === 0 ? (
            <>
              <p className="text-xs text-[#69768B]">
                Are you sure you want to permanently delete the project type{" "}
                <strong className="text-[#17243B]">"{deletingItem?.name}"</strong>? This action cannot be undone.
              </p>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#E5EAF2]">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setDeletingItem(null)}
                  disabled={submittingDelete}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={() => void handleConfirmDelete()}
                  disabled={submittingDelete}
                  className="bg-rose-600 hover:bg-rose-700 text-white"
                >
                  {submittingDelete ? "Deleting…" : "Delete Permanently"}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-semibold mb-1">Cannot delete project type "{deletingItem?.name}"</p>
                <p>
                  Currently in use by <strong className="font-bold">{deletingAssociatedProjects.length}</strong> project{deletingAssociatedProjects.length > 1 ? "s" : ""}. Deactivate it instead to prevent new projects from selecting it while preserving existing project data.
                </p>
              </div>

              <div>
                <span className="text-[11px] font-semibold text-[#69768B] uppercase tracking-wider block mb-1.5">
                  Associated Project{deletingAssociatedProjects.length > 1 ? "s" : ""} ({deletingAssociatedProjects.length}):
                </span>
                <div className="max-h-32 overflow-y-auto rounded-lg border border-[#E5EAF2] bg-[#F5F7FB] p-2 space-y-1">
                  {deletingAssociatedProjects.map((p) => (
                    <div key={p.id} className="text-xs text-[#17243B] flex items-center justify-between">
                      <span className="font-medium truncate">{p.name}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Reassignment Option */}
              <div className="pt-2 border-t border-[#E5EAF2]">
                <button
                  type="button"
                  onClick={() => setShowReassignForm((prev) => !prev)}
                  className="text-xs font-semibold text-[#345CF4] hover:underline flex items-center gap-1"
                >
                  {showReassignForm ? "Hide reassignment option" : "Reassign projects to another type to allow deletion →"}
                </button>

                {showReassignForm && (
                  <div className="mt-2.5 p-3 rounded-xl border border-blue-100 bg-blue-50/50 space-y-2.5">
                    <p className="text-[11px] text-[#69768B]">
                      Reassign all {deletingAssociatedProjects.length} associated projects to an active project type to allow permanent deletion:
                    </p>
                    <select
                      value={targetReassignId}
                      onChange={(e) => setTargetReassignId(e.target.value)}
                      className="w-full rounded-lg border border-[#E5EAF2] bg-white px-3 py-1.5 text-xs font-medium text-[#17243B] focus:border-[#345CF4] focus:outline-none"
                    >
                      <option value="">Select target project type...</option>
                      {items
                        .filter((t) => t.id !== deletingItem?.id && t.isActive)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                    </select>
                    <Button
                      type="button"
                      disabled={!targetReassignId || submittingReassign}
                      onClick={() => void handleReassignProjects()}
                      className="w-full bg-[#345CF4] hover:bg-[#2347D6] text-white text-xs py-1.5"
                    >
                      {submittingReassign ? "Reassigning…" : "Reassign Projects & Clear References"}
                    </Button>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#E5EAF2]">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setDeletingItem(null)}
                  disabled={submittingDelete || submittingReassign}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={() => void handleDeactivateFromModal()}
                  disabled={submittingDelete || submittingReassign}
                  className="bg-amber-600 hover:bg-amber-700 text-white"
                >
                  Deactivate Instead
                </Button>
              </div>
            </>
          )}
        </div>
      </Dialog>
    </div>
  );
}
