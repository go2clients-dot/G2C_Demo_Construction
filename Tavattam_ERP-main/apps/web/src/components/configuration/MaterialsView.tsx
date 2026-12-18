import { MasterActions, MasterSearch, MasterStatus, MasterTable, masterAddClass, masterFilterClass, masterHeadingClass, masterListClass, masterRowClass, masterToolbarClass } from "./MasterTable";
import { useEffect, useState, type FormEvent } from "react";
import { Package, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { MaterialItem } from "@tavattam/shared";
import { useAuth } from "../../auth";
import { Button, Card, Dialog, Dropdown, ErrorNotice, Input } from "../ui";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";

const STANDARD_UNITS = [
  "Nos",
  "Bags",
  "Kg",
  "Tonne",
  "Sq.Ft",
  "Cu.Ft",
  "Litre",
  "Metre",
  "Bundle",
  "Brass",
  "Trip",
  "Load",
  "Box",
  "Roll",
];

export function MaterialsView() {
  const { user } = useAuth();
  const isAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER";
  const canCreate = isAdmin || Boolean(user?.permissions?.includes("expenses.create")) || Boolean(user?.permissions?.includes("settings.manage"));
  const canManage = isAdmin || Boolean(user?.permissions?.includes("settings.manage"));

  const [materials, setMaterials] = useState<MaterialItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successNotice, setSuccessNotice] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");

  // Add / Edit Modal state
  const [showModal, setShowModal] = useState(false);
  const [editingItem, setEditingItem] = useState<MaterialItem | null>(null);
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("Nos");
  const [customUnit, setCustomUnit] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadMaterials = async () => {
    try {
      setLoading(true);
      setError("");
      const res = await api<{ items: MaterialItem[] }>("/materials");
      setMaterials(res.items || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load materials catalog");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMaterials();
  }, []);

  const handleOpenAdd = () => {
    setEditingItem(null);
    setName("");
    setUnit("Nos");
    setCustomUnit("");
    setDescription("");
    setStatus("ACTIVE");
    setFormError("");
    setShowModal(true);
  };

  const handleOpenEdit = (item: MaterialItem) => {
    setEditingItem(item);
    setName(item.name);
    if (STANDARD_UNITS.includes(item.unit)) {
      setUnit(item.unit);
      setCustomUnit("");
    } else {
      setUnit("Other");
      setCustomUnit(item.unit);
    }
    setDescription(item.description || "");
    setStatus(item.status);
    setFormError("");
    setShowModal(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length < 2) {
      setFormError("Material name must be at least 2 characters.");
      return;
    }

    const finalUnit = (unit === "Other" ? customUnit.trim() : unit).trim();
    if (!finalUnit) {
      setFormError("Unit of measurement is required.");
      return;
    }

    try {
      setSubmitting(true);
      setFormError("");

      if (editingItem) {
        await api(`/materials/${editingItem.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: trimmedName,
            unit: finalUnit,
            description: description.trim(),
            status,
          }),
        });
        setSuccessNotice(`Material "${trimmedName}" updated successfully.`);
      } else {
        await api("/materials", {
          method: "POST",
          body: JSON.stringify({
            name: trimmedName,
            unit: finalUnit,
            description: description.trim(),
          }),
        });
        setSuccessNotice(`Material "${trimmedName}" created successfully.`);
      }

      setShowModal(false);
      await loadMaterials();
      window.dispatchEvent(new Event("tavattam:materials-updated"));
    } catch (err: any) {
      setFormError(err?.message || "Failed to save material.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (item: MaterialItem) => {
    const nextStatus = item.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    try {
      setTogglingId(item.id);
      await api(`/materials/${item.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextStatus }),
      });
      setSuccessNotice(
        `Material "${item.name}" set to ${nextStatus === "ACTIVE" ? "Active" : "Inactive"}.`,
      );
      await loadMaterials();
      window.dispatchEvent(new Event("tavattam:materials-updated"));
    } catch (err: any) {
      setError(err?.message || "Failed to update material status.");
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async (item: MaterialItem) => {
    if (!window.confirm(`Delete material "${item.name}"?`)) return;
    try {
      setDeletingId(item.id);
      setError("");
      await api(`/materials/${item.id}`, { method: "DELETE" });
      setSuccessNotice(`Material "${item.name}" deleted successfully.`);
      await loadMaterials();
      window.dispatchEvent(new Event("tavattam:materials-updated"));
    } catch (err: any) {
      setError(err?.message || "Failed to delete material.");
    } finally {
      setDeletingId(null);
    }
  };

  const filteredMaterials = materials.filter((m) => {
    if (statusFilter === "ACTIVE" && m.status !== "ACTIVE") return false;
    if (statusFilter === "INACTIVE" && m.status === "ACTIVE") return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = m.name.toLowerCase().includes(q);
      const matchUnit = m.unit.toLowerCase().includes(q);
      const matchDesc = m.description?.toLowerCase().includes(q);
      return matchName || matchUnit || matchDesc;
    }
    return true;
  });

  const renderActions = (item: MaterialItem) => <MasterActions name={item.name} active={item.status === "ACTIVE"} onEdit={() => handleOpenEdit(item)}
      onToggle={() => void handleToggleStatus(item)} toggleDisabled={togglingId === item.id}
      onDelete={() => void handleDelete(item)} deleteDisabled={deletingId === item.id} />;

  return (
    <div className={masterListClass}>
      {/* Header bar */}
      <div className={masterToolbarClass}>
        <div>
          <h2 className={masterHeadingClass}>
            Materials
          </h2>
          <p className="mt-1 text-xs sm:text-sm text-[#69768B]">
            Catalog of construction materials, item descriptions, and measurement units.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => void loadMaterials()}
            disabled={loading}
            className="h-9 gap-1.5 px-2.5 text-xs sm:px-3"
            title="Refresh list"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>

          {canCreate && (
            <Button
              type="button"
              variant="primary"
              onClick={handleOpenAdd}
            className={masterAddClass}
            >
              <Plus size={16} />
              <span>Add Material</span>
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
          placeholder="Search materials by name, unit or description..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <span className="text-[11px] font-medium text-[#69768B]">{filteredMaterials.length} records</span>
          <Dropdown value={statusFilter} onChange={(value) => setStatusFilter(value as "ALL" | "ACTIVE" | "INACTIVE")} ariaLabel="Filter materials by status" options={[{ value: "ALL", label: "All Status" }, { value: "ACTIVE", label: "Active Only" }, { value: "INACTIVE", label: "Inactive Only" }]} className="w-36 shrink-0" />
        </div>
      </div>

      {/* List Card */}
      <div className="hidden lg:block">
        {loading && !materials.length ? (
          <div className="py-12 text-center text-xs text-[#69768B]">
            Loading materials catalog…
          </div>
        ) : filteredMaterials.length === 0 ? (
          <div className="py-12 text-center">
            <Package size={36} className="mx-auto text-slate-300 mb-2" />
            <p className="text-sm font-semibold text-[#17243B]">No Materials Found</p>
            <p className="text-xs text-[#69768B] mt-1">
              {searchQuery ? "Try refining your search filter." : "Add your first construction material."}
            </p>
          </div>
        ) : (
          <MasterTable>
            <thead>
              <tr>
                <th className="font-semibold">Material Name</th>
                <th className="font-semibold">Unit of Measure</th>
                <th className="font-semibold">Description</th>
                <th className="font-semibold text-center">Status</th>
                {canManage && <th className="font-semibold text-right">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {filteredMaterials.map((item) => (
                <tr key={item.id} className={masterRowClass}>
                  <td className="font-semibold text-[#17243B]">
                    {item.name}
                  </td>
                  <td>
                    <span className="font-mono text-xs rounded bg-stone-100 px-2 py-0.5 text-stone-700">
                      {item.unit}
                    </span>
                  </td>
                  <td className="text-[#69768B] max-w-xs truncate">
                    {item.description || "—"}
                  </td>
                  <td className="text-center">
                    <MasterStatus active={item.status === "ACTIVE"} />
                  </td>
                  {canManage && (
                    <td className="text-right">{renderActions(item)}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </MasterTable>
        )}
      </div>

      {!loading && filteredMaterials.length > 0 && <div className="space-y-2 lg:hidden">{filteredMaterials.map((item) => <Card key={item.id} className="border-[#E5EAF2] p-3 shadow-xs"><div className="flex items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-[#345CF4]"><Package size={18} /></span><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-[#17243B]">{item.name}</p><p className="mt-1 text-[11px] text-[#69768B]">Unit: <span className="font-semibold text-[#17243B]">{item.unit}</span></p></div><MasterStatus active={item.status === "ACTIVE"} />{canManage && renderActions(item)}</div><div className="mt-3 border-t border-[#E5EAF2] pt-2.5 text-[11px] text-[#69768B]"><span className="text-[10px] uppercase tracking-wide text-[#94A3B8]">Description</span><p className="mt-0.5 break-words text-[#17243B]">{item.description || "—"}</p></div></Card>)}</div>}
      {!loading && filteredMaterials.length === 0 && <Card className="border-[#E5EAF2] p-8 text-center text-xs text-[#69768B] shadow-xs lg:hidden"><Package size={28} className="mx-auto mb-2 text-slate-300" />No materials found.</Card>}

      {/* Add / Edit Material Dialog */}
      <Dialog
        open={showModal}
        onClose={() => !submitting && setShowModal(false)}
        title={editingItem ? "Edit Material" : "Add New Material"}
        className="max-w-md"
      >
        <form onSubmit={handleSave} className="space-y-4">
          {formError && <ErrorNotice message={formError} />}

          <label className="block">
            <span className="label text-xs font-semibold text-[#17243B]">
              Material Name <span className="text-rose-500">*</span>
            </span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. 53 Grade OPC Cement, TMT Rebars 12mm"
              required
              minLength={2}
            />
          </label>

          <div>
            <span className="label text-xs font-semibold text-[#17243B] block mb-1">
              Unit of Measurement <span className="text-rose-500">*</span>
            </span>
            <div className="grid grid-cols-2 gap-2">
              <Dropdown
                value={unit}
                onChange={setUnit}
                ariaLabel="Unit of measurement"
                withinDialog
                options={[
                  ...STANDARD_UNITS.map((u) => ({ value: u, label: u })),
                  { value: "Other", label: "Other (Custom unit)" },
                ]}
                className="min-w-0"
              />

              {unit === "Other" && (
                <Input
                  value={customUnit}
                  onChange={(e) => setCustomUnit(e.target.value)}
                  placeholder="Enter custom unit"
                  required
                />
              )}
            </div>
          </div>

          <label className="block">
            <span className="label text-xs font-semibold text-[#17243B]">
              Description (Optional)
            </span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Manufacturer, specifications, or notes..."
              rows={3}
              className="w-full rounded-xl border border-[#E5EAF2] bg-white p-3 text-xs text-[#17243B] focus:border-[#345CF4] focus:outline-none"
            />
          </label>

          {editingItem && (
            <div>
              <span className="label text-xs font-semibold text-[#17243B] block mb-1">
                Status
              </span>
              <Dropdown
                value={status}
                onChange={(value) => setStatus(value as "ACTIVE" | "INACTIVE")}
                ariaLabel="Material status"
                options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]}
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-[#E5EAF2]">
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
              {submitting ? "Saving…" : editingItem ? "Save Changes" : "Create Material"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
