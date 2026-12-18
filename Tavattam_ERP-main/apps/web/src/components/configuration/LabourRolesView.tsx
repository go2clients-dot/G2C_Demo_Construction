import { MasterActions, MasterSearch, MasterStatus, MasterTable, masterAddClass, masterFilterClass, masterHeadingClass, masterListClass, masterRowClass, masterToolbarClass } from "./MasterTable";
import { useEffect, useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, HardHat, Plus, RefreshCw, Trash2, Users } from "lucide-react";
import type { LabourRoleItem } from "@tavattam/shared";
import { useAuth } from "../../auth";
import { Badge, Button, Card, Dialog, Dropdown, ErrorNotice, Input } from "../ui";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";

export function LabourRolesView() {
  const { user } = useAuth();
  const isAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER";

  const [roles, setRoles] = useState<LabourRoleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successNotice, setSuccessNotice] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");

  // Add / Edit Modal
  const [showModal, setShowModal] = useState(false);
  const [editingItem, setEditingItem] = useState<LabourRoleItem | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");

  // Status toggle in progress
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Delete modal
  const [deletingItem, setDeletingItem] = useState<LabourRoleItem | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);

  const loadRoles = async () => {
    try {
      setLoading(true);
      setError("");
      const res = await api<{ items: LabourRoleItem[] }>("/labour-roles");
      setRoles(res.items || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load labour roles");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRoles();
  }, []);

  const handleOpenAdd = () => {
    setEditingItem(null);
    setName("");
    setDescription("");
    setStatus("ACTIVE");
    setFormError("");
    setShowModal(true);
  };

  const handleOpenEdit = (item: LabourRoleItem) => {
    setEditingItem(item);
    setName(item.name);
    setDescription(item.description || "");
    setStatus(item.status);
    setFormError("");
    setShowModal(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length < 2) {
      setFormError("Role name must be at least 2 characters.");
      return;
    }

    // Client-side case-insensitive duplicate check
    const duplicate = roles.find(
      (r) =>
        r.name.trim().toLowerCase() === trimmedName.toLowerCase() &&
        (!editingItem || r.id !== editingItem.id),
    );
    if (duplicate) {
      setFormError(`A labour role with the name "${duplicate.name}" already exists.`);
      return;
    }

    setSubmitting(true);
    setFormError("");

    try {
      if (editingItem) {
        await api(`/labour-roles/${editingItem.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: trimmedName,
            description: description.trim(),
            status,
          }),
        });
        setSuccessNotice(`Role "${trimmedName}" updated successfully.`);
      } else {
        await api("/labour-roles", {
          method: "POST",
          body: JSON.stringify({
            name: trimmedName,
            description: description.trim(),
          }),
        });
        setSuccessNotice(`Role "${trimmedName}" created successfully.`);
      }

      setShowModal(false);
      await loadRoles();
    } catch (err: any) {
      setFormError(err?.message || "Failed to save labour role");
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (item: LabourRoleItem) => {
    try {
      setTogglingId(item.id);
      setError("");
      const newStatus = item.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
      await api(`/labour-roles/${item.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: newStatus }),
      });
      setSuccessNotice(
        `Role "${item.name}" ${newStatus === "ACTIVE" ? "activated" : "deactivated"} successfully.`,
      );
      await loadRoles();
    } catch (err: any) {
      setError(err?.message || "Failed to update role status");
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingItem) return;

    try {
      setDeleting(true);
      setDeleteError("");
      await api(`/labour-roles/${deletingItem.id}`, {
        method: "DELETE",
      });
      setSuccessNotice(`Labour role "${deletingItem.name}" deleted successfully.`);
      setDeletingItem(null);
      await loadRoles();
    } catch (err: any) {
      setDeleteError(err?.message || "Failed to delete labour role");
    } finally {
      setDeleting(false);
    }
  };

  const filteredRoles = roles.filter((item) => {
    const matchesSearch =
      !searchQuery.trim() ||
      item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.description.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesStatus =
      statusFilter === "ALL" || item.status === statusFilter;

    return matchesSearch && matchesStatus;
  });

  const renderActions = (item: LabourRoleItem) => <MasterActions name={item.name} active={item.status === "ACTIVE"} onEdit={() => handleOpenEdit(item)}
      onToggle={() => void handleToggleStatus(item)} toggleDisabled={togglingId === item.id}
      onDelete={() => { setDeletingItem(item); setDeleteError(""); }} />;

  return (
    <div className={masterListClass}>
      {/* Header section */}
      <div className={masterToolbarClass}>
        <div>
          <div className="flex items-center gap-2">
            <h2 className={masterHeadingClass}>Labour Roles</h2>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-[#69768B]">
              {roles.length}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#69768B]">
            Configure occupational classifications (e.g. Mason, Helper, Welder) for the construction workforce.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="secondary"
            onClick={() => void loadRoles()}
            className="h-9 px-2.5 text-xs font-semibold"
            title="Refresh roles"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </Button>

          <Button
            type="button"
            variant="primary"
            onClick={handleOpenAdd}
            className={masterAddClass}
          >
            <Plus size={15} />
            <span>Add Role</span>
          </Button>
        </div>
      </div>

      {error && <ErrorNotice message={error} />}

      {successNotice && (
        <div className="flex items-center justify-between rounded-xl bg-emerald-50 border border-emerald-200/80 p-3 text-xs text-emerald-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
            <span className="font-medium">{successNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessNotice("")}
            className="text-xs font-semibold text-emerald-700 hover:text-emerald-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter bar */}
      <div className={masterFilterClass}>
        <MasterSearch
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search roles by name or description…"
        />
        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <span className="text-[11px] font-medium text-[#69768B]">{filteredRoles.length} records</span>
          <Dropdown value={statusFilter} onChange={(value) => setStatusFilter(value as "ALL" | "ACTIVE" | "INACTIVE")} ariaLabel="Filter labour roles by status" options={[{ value: "ALL", label: `All Roles (${roles.length})` }, { value: "ACTIVE", label: `Active (${roles.filter((r) => r.status === "ACTIVE").length})` }, { value: "INACTIVE", label: `Inactive (${roles.filter((r) => r.status === "INACTIVE").length})` }]} className="w-36 shrink-0" />
        </div>
      </div>

      {/* Roles table */}
      <div className="hidden lg:block">
        {loading && roles.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#69768B]">
            <RefreshCw size={18} className="mx-auto mb-2 animate-spin text-[#345CF4]" />
            Loading labour roles…
          </div>
        ) : filteredRoles.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#69768B]">
            <HardHat size={24} className="mx-auto mb-2 text-stone-300" />
            <p className="font-semibold text-stone-700">No labour roles found</p>
            <p className="mt-1 text-stone-400">
              {searchQuery || statusFilter !== "ALL"
                ? "Try adjusting your search query or status filter."
                : 'Click "+ Add Role" to create your first occupational role.'}
            </p>
          </div>
        ) : (
          <MasterTable>
            <thead>
              <tr>
                <th>Role Name</th>
                <th>Description</th>
                <th>Assigned Labourers</th>
                <th className="text-center">Status</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredRoles.map((item) => {
                const isActive = item.status === "ACTIVE";
                const count = item.labourerCount ?? 0;

                return (
                  <tr
                    key={item.id}
                    className={masterRowClass}
                  >
                    {/* Name */}
                    <td className="font-semibold text-[#17243B]">
                      <div className="flex items-center gap-2">
                        <div className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#345CF4]/10 text-[#345CF4]">
                          <HardHat size={14} />
                        </div>
                        <span>{item.name}</span>
                      </div>
                    </td>

                    {/* Description */}
                    <td className="text-[#69768B]">
                      {item.description || <span className="text-stone-300">—</span>}
                    </td>

                    {/* Assigned labourers */}
                    <td>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        <Users size={12} className="text-slate-400" />
                        <span>{count} {count === 1 ? "worker" : "workers"}</span>
                      </span>
                    </td>

                    <td className="text-center"><MasterStatus active={isActive} /></td>

                    {/* Actions */}
                    <td className="text-right">{renderActions(item)}</td>
                  </tr>
                );
              })}
            </tbody>
          </MasterTable>
        )}
      </div>

      {!loading && filteredRoles.length > 0 && <div className="space-y-2 lg:hidden">{filteredRoles.map((item) => { const isActive = item.status === "ACTIVE"; const count = item.labourerCount ?? 0; return <Card key={item.id} className="border-[#E5EAF2] p-3 shadow-xs"><div className="flex items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-[#345CF4]"><HardHat size={18} /></span><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-[#17243B]">{item.name}</p><p className="mt-1 flex items-center gap-1 text-[11px] text-[#69768B]"><Users size={12} />{count} {count === 1 ? "assigned labourer" : "assigned labourers"}</p></div><MasterStatus active={isActive} />{renderActions(item)}</div><div className="mt-3 border-t border-[#E5EAF2] pt-2.5 text-[11px] text-[#69768B]"><span className="text-[10px] uppercase tracking-wide text-[#94A3B8]">Description</span><p className="mt-0.5 break-words text-[#17243B]">{item.description || "—"}</p></div></Card>; })}</div>}
      {!loading && filteredRoles.length === 0 && <Card className="border-[#E5EAF2] p-8 text-center text-xs text-[#69768B] shadow-xs lg:hidden"><HardHat size={28} className="mx-auto mb-2 text-stone-300" />No labour roles found.</Card>}

      {/* Add / Edit Role Modal */}
      <Dialog
        open={showModal}
        title={editingItem ? `Edit Role — ${editingItem.name}` : "Add New Labour Role"}
        onClose={() => setShowModal(false)}
      >
        <form onSubmit={handleSave} className="space-y-4">
          {formError && <ErrorNotice message={formError} />}

          <div>
            <label className="block text-xs font-semibold text-[#17243B] mb-1">
              Role Name *
            </label>
            <Input
              required
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (formError) setFormError("");
              }}
              placeholder="e.g. Mason, Welder, Electrician"
              maxLength={60}
              className="h-10 text-xs"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#17243B] mb-1">
              Description (Optional)
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief details about the occupational responsibilities…"
              maxLength={500}
              rows={3}
              className="w-full rounded-xl border border-[#E5EAF2] p-2.5 text-xs text-[#17243B] focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]"
            />
          </div>

          {editingItem && (
            <div>
              <label className="block text-xs font-semibold text-[#17243B] mb-1">
                Status
              </label>
              <Dropdown
                value={status}
                onChange={(value) => setStatus(value as "ACTIVE" | "INACTIVE")}
                ariaLabel="Labour role status"
                options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]}
              />
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E5EAF2]">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowModal(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting}
              className="bg-[#345CF4] hover:bg-[#2347D6] text-white"
            >
              {submitting ? "Saving…" : editingItem ? "Update Role" : "Create Role"}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Delete Role Modal with Assignment Check */}
      {deletingItem && (
        <Dialog
          open={Boolean(deletingItem)}
          title={`Delete Role — ${deletingItem.name}`}
          onClose={() => {
            if (!deleting) {
              setDeletingItem(null);
              setDeleteError("");
            }
          }}
        >
          <div className="space-y-4">
            {deleteError ? (
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-800">
                <div className="flex items-start gap-2">
                  <AlertCircle size={16} className="text-rose-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">{deleteError}</p>
                    <p className="text-[11px] text-rose-600">
                      Roles currently assigned to labourers cannot be permanently deleted. You can deactivate the role instead so no new assignments are permitted.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#69768B]">
                Are you sure you want to delete the labour role{" "}
                <strong className="text-[#17243B]">"{deletingItem.name}"</strong>?
                {deletingItem.labourerCount && deletingItem.labourerCount > 0 ? (
                  <span className="block mt-2 font-medium text-amber-700">
                    Warning: This role is currently assigned to {deletingItem.labourerCount} worker(s). Deletion will be blocked.
                  </span>
                ) : null}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E5EAF2]">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setDeletingItem(null);
                  setDeleteError("");
                }}
                disabled={deleting}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
              >
                {deleting ? "Deleting…" : "Confirm Delete"}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
