import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Pencil,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { useAuth } from "../auth";
import { Button, Card, ErrorNotice } from "../components/ui";
import { api } from "../lib/api";
import { cn } from "../lib/utils";
import {
  DEFAULT_SIDEBAR_MODULES,
  DEFAULT_SIDEBAR_ORDER,
  DEFAULT_SIDEBAR_LABELS,
  type SidebarModuleDefinition,
} from "../config/sidebarModules";

export function AlignSidebarPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [modules, setModules] = useState<SidebarModuleDefinition[]>(DEFAULT_SIDEBAR_MODULES);
  const [savedOrder, setSavedOrder] = useState<string[]>(DEFAULT_SIDEBAR_ORDER);
  const [savedLabels, setSavedLabels] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  // Inline rename state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [inputError, setInputError] = useState("");

  // Drag and drop state
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  // Check if current editor order or labels differ from saved state
  const currentOrder = modules.map((m) => m.id);
  const isOrderDirty = JSON.stringify(currentOrder) !== JSON.stringify(savedOrder);
  const isLabelsDirty = modules.some((m) => {
    const baseline = savedLabels[m.id] ?? DEFAULT_SIDEBAR_LABELS[m.id] ?? m.label;
    return m.label.trim() !== baseline.trim();
  });
  const isDirty = isOrderDirty || isLabelsDirty;

  // Load existing saved order and custom labels on mount
  useEffect(() => {
    let active = true;
    setLoading(true);
    api<{ order: string[] | null; labels?: Record<string, string> }>("/admin/sidebar-order")
      .then((res) => {
        if (!active) return;
        const initialOrder = res.order && res.order.length > 0 ? res.order : DEFAULT_SIDEBAR_ORDER;
        const loadedLabels = res.labels && typeof res.labels === "object" ? res.labels : {};
        setSavedOrder(initialOrder);
        setSavedLabels(loadedLabels);

        // Apply loaded custom labels and sort modules by initialOrder
        const sorted = [...DEFAULT_SIDEBAR_MODULES]
          .map((m) => {
            const custom = loadedLabels[m.id]?.trim();
            return {
              ...m,
              label: custom && custom.length > 0 ? custom : m.label,
            };
          })
          .sort((a, b) => {
            const idxA = initialOrder.indexOf(a.id);
            const idxB = initialOrder.indexOf(b.id);
            const posA = idxA === -1 ? 9999 : idxA;
            const posB = idxB === -1 ? 9999 : idxB;
            return posA - posB;
          });
        setModules(sorted);
      })
      .catch((err: any) => {
        if (!active) return;
        setError(err?.message || "Failed to load current sidebar navigation configuration");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // Prevent accidental navigation with unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [isDirty]);

  if (user?.role !== "SUPER_ADMIN") {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <ErrorNotice message="Access denied. Only Super Administrators can configure sidebar navigation." />
      </div>
    );
  }

  // Rename handlers
  const handleStartEdit = (item: SidebarModuleDefinition) => {
    setEditingId(item.id);
    setEditingText(item.label);
    setInputError("");
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditingText("");
    setInputError("");
  };

  const handleSaveEdit = (id: string) => {
    const trimmed = editingText.trim();
    if (!trimmed) {
      setInputError("Module name cannot be empty.");
      return;
    }
    if (trimmed.length > 50) {
      setInputError("Module name must be 50 characters or less.");
      return;
    }

    setModules((prev) =>
      prev.map((m) => (m.id === id ? { ...m, label: trimmed } : m)),
    );
    setEditingId(null);
    setEditingText("");
    setInputError("");
    setError("");
    setSuccessMessage("");
  };

  // Move item up by 1 position
  const handleMoveUp = (index: number) => {
    if (index <= 0) return;
    setError("");
    setSuccessMessage("");
    setModules((prev) => {
      const next = [...prev];
      const target = next[index - 1];
      const current = next[index];
      if (!target || !current) return prev;
      next[index - 1] = current;
      next[index] = target;
      return next;
    });
  };

  // Move item down by 1 position
  const handleMoveDown = (index: number) => {
    if (index >= modules.length - 1) return;
    setError("");
    setSuccessMessage("");
    setModules((prev) => {
      const next = [...prev];
      const target = next[index + 1];
      const current = next[index];
      if (!target || !current) return prev;
      next[index + 1] = current;
      next[index] = target;
      return next;
    });
  };

  // Drag handlers
  const handleDragStart = (index: number, e: React.DragEvent) => {
    if (editingId !== null) return;
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", index.toString());
  };

  const handleDragOver = (index: number, e: React.DragEvent) => {
    if (editingId !== null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverIndex !== index) {
      setDragOverIndex(index);
    }
  };

  const handleDragLeave = () => {
    // Left drag zone
  };

  const handleDrop = (targetIndex: number, e: React.DragEvent) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === targetIndex) {
      setDraggedIndex(null);
      setDragOverIndex(null);
      return;
    }

    setError("");
    setSuccessMessage("");
    setModules((prev) => {
      const next = [...prev];
      const removed = next[draggedIndex];
      if (!removed) return prev;
      next.splice(draggedIndex, 1);
      next.splice(targetIndex, 0, removed);
      return next;
    });

    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  // Reset editor list to default setup-to-operation sequence and default labels
  const handleResetToDefault = () => {
    setEditingId(null);
    setEditingText("");
    setInputError("");
    setError("");
    setSuccessMessage("");
    setModules(DEFAULT_SIDEBAR_MODULES);
  };

  // Revert changes back to last saved order and labels
  const handleRevertChanges = () => {
    setEditingId(null);
    setEditingText("");
    setInputError("");
    setError("");
    setSuccessMessage("");
    const reverted = [...DEFAULT_SIDEBAR_MODULES]
      .map((m) => {
        const custom = savedLabels[m.id]?.trim();
        return {
          ...m,
          label: custom && custom.length > 0 ? custom : m.label,
        };
      })
      .sort((a, b) => {
        const idxA = savedOrder.indexOf(a.id);
        const idxB = savedOrder.indexOf(b.id);
        const posA = idxA === -1 ? 9999 : idxA;
        const posB = idxB === -1 ? 9999 : idxB;
        return posA - posB;
      });
    setModules(reverted);
  };

  // Save changes to backend
  const handleSaveChanges = async () => {
    // If an item is currently being edited, commit it if valid
    let currentModules = modules;
    if (editingId) {
      const trimmed = editingText.trim();
      if (!trimmed) {
        setInputError("Module name cannot be empty.");
        return;
      }
      if (trimmed.length > 50) {
        setInputError("Module name must be 50 characters or less.");
        return;
      }
      currentModules = modules.map((m) => (m.id === editingId ? { ...m, label: trimmed } : m));
      setModules(currentModules);
      setEditingId(null);
      setEditingText("");
      setInputError("");
    }

    setError("");
    setSuccessMessage("");
    setSaving(true);

    const orderToSave = currentModules.map((m) => m.id);
    const labelsToSave: Record<string, string> = {};
    for (const m of currentModules) {
      labelsToSave[m.id] = m.label.trim();
    }

    try {
      const res = await api<{
        success: boolean;
        message: string;
        order: string[];
        labels: Record<string, string>;
      }>("/admin/sidebar-order", {
        method: "PUT",
        body: JSON.stringify({ order: orderToSave, labels: labelsToSave }),
      });

      setSavedOrder(res.order);
      setSavedLabels(res.labels ?? {});
      setSuccessMessage("Sidebar navigation order and custom module names saved successfully. Active navigation updated across the ERP.");

      // Broadcast update event so layout updates in real time
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("sidebar-settings-updated", {
            detail: { order: res.order, labels: res.labels ?? {} },
          }),
        );
        window.dispatchEvent(
          new CustomEvent("sidebar-order-updated", {
            detail: { order: res.order, labels: res.labels ?? {} },
          }),
        );
      }
    } catch (err: any) {
      setError(err?.message || "Failed to save sidebar navigation settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={cn("space-y-6 mx-auto", embedded ? "w-full max-w-full" : "max-w-5xl pb-12")}>
      {/* Page Header */}
      {!embedded ? (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-stone-200 pb-5">
          <div>
            <nav className="mb-2 flex items-center gap-1.5 text-xs text-[#69768B]">
              <Link to="/settings" className="hover:text-[#345CF4] transition-colors font-medium">
                Settings
              </Link>
              <span>/</span>
              <span className="text-[#17243B] font-semibold">Navigation Alignment</span>
            </nav>
            <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">
              Align Sidebar
            </h1>
          </div>

          {/* Global Action Buttons */}
          <div className="flex items-center gap-2.5 self-start sm:self-auto">
            <Button
              type="button"
              variant="secondary"
              onClick={handleResetToDefault}
              disabled={saving || loading}
              className="text-stone-700 hover:text-stone-900 border-stone-300"
              title="Restore default sequence and original module names"
            >
              <RotateCcw className="h-4 w-4 mr-1.5 text-stone-500" />
              Reset to Default
            </Button>

            <Button
              type="button"
              variant="primary"
              onClick={handleSaveChanges}
              disabled={saving || loading || !isDirty}
              className="bg-[#345CF4] hover:bg-[#2849c7] text-white font-semibold shadow-sm disabled:opacity-50"
            >
              {saving ? (
                <>
                  <RotateCcw className="h-4 w-4 mr-1.5 animate-spin" />
                  Saving Changes...
                </>
              ) : (
                <>
                  <Save className="h-4 w-4 mr-1.5" />
                  Save Changes
                </>
              )}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-stone-200 pb-4">
          <p className="text-xs text-stone-500">Drag modules to reorder or click the edit icon to rename navigation labels.</p>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <Button
              type="button"
              variant="secondary"
              onClick={handleResetToDefault}
              disabled={saving || loading}
              className="text-stone-700 hover:text-stone-900 border-stone-300 text-xs h-9"
              title="Restore default sequence and original module names"
            >
              <RotateCcw className="h-3.5 w-3.5 mr-1.5 text-stone-500" />
              Reset to Default
            </Button>

            <Button
              type="button"
              variant="primary"
              onClick={handleSaveChanges}
              disabled={saving || loading || !isDirty}
              className="bg-[#345CF4] hover:bg-[#2849c7] text-white font-semibold text-xs h-9 shadow-sm disabled:opacity-50"
            >
              {saving ? (
                <>
                  <RotateCcw className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  Saving Changes...
                </>
              ) : (
                <>
                  <Save className="h-3.5 w-3.5 mr-1.5" />
                  Save Changes
                </>
              )}
            </Button>
          </div>
        </div>
      )}

      {/* Notifications & Status Banner */}
      {error && <ErrorNotice message={error} />}

      {successMessage && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-emerald-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 flex-shrink-0" />
            <span className="text-sm font-medium">{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage("")}
            className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {isDirty && !successMessage && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-amber-900 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="relative flex h-2.5 w-2.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-500"></span>
            </span>
            <span className="text-sm font-medium">
              You have unsaved changes in module ordering or names. Click <strong>Save Changes</strong> above to apply them.
            </span>
          </div>
          <button
            type="button"
            onClick={handleRevertChanges}
            className="text-xs font-semibold text-amber-800 hover:text-amber-950 underline"
          >
            Revert
          </button>
        </div>
      )}

      {/* Main Draggable List Card */}
      <Card className="p-0 bg-white border border-stone-200 shadow-sm overflow-hidden">
        <div className="bg-stone-50/80 px-5 py-3 border-b border-stone-200 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-stone-500">
          <div className="flex items-center gap-4">
            <span className="w-12 text-center">Order</span>
            <span>Module Name & Route</span>
          </div>
          <span>Adjust Position</span>
        </div>

        {loading ? (
          <div className="p-12 text-center text-stone-500 space-y-3">
            <RotateCcw className="h-6 w-6 animate-spin mx-auto text-[#345CF4]" />
            <p className="text-sm font-medium">Loading sidebar navigation modules...</p>
          </div>
        ) : (
          <ul className="divide-y divide-stone-100">
            {modules.map((item, index) => {
              const Icon = item.icon;
              const isBeingDragged = draggedIndex === index;
              const isOver = dragOverIndex === index;
              const isFirst = index === 0;
              const isLast = index === modules.length - 1;
              const isEditing = editingId === item.id;
              const defaultName = DEFAULT_SIDEBAR_LABELS[item.id] ?? item.label;
              const isRenamed = item.label !== defaultName;

              return (
                <li
                  key={item.id}
                  draggable={editingId === null}
                  onDragStart={(e) => handleDragStart(index, e)}
                  onDragOver={(e) => handleDragOver(index, e)}
                  onDragLeave={handleDragLeave}
                  onDrop={(e) => handleDrop(index, e)}
                  onDragEnd={handleDragEnd}
                  className={`group relative flex items-center justify-between px-4 py-3 sm:px-5 transition-all select-none ${
                    isBeingDragged
                      ? "opacity-30 bg-[#345CF4]/10 border-2 border-dashed border-[#345CF4]"
                      : isOver
                        ? "bg-blue-50/70 border-t-2 border-t-[#345CF4]"
                        : "bg-white hover:bg-stone-50/80"
                  }`}
                >
                  <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-1 mr-3">
                    {/* Drag Handle */}
                    <div
                      className={`p-1.5 -ml-1 text-stone-400 rounded transition-colors ${
                        editingId === null
                          ? "cursor-grab active:cursor-grabbing hover:text-stone-700 group-hover:text-stone-600"
                          : "opacity-30 cursor-not-allowed"
                      }`}
                      title={editingId === null ? "Drag to rearrange" : "Finish editing to drag"}
                    >
                      <GripVertical className="h-4 w-4" />
                    </div>

                    {/* Numeric Position Badge */}
                    <div className="flex h-7 w-7 items-center justify-center rounded-md bg-stone-100 font-mono text-xs font-bold text-stone-600 group-hover:bg-[#345CF4]/10 group-hover:text-[#345CF4] transition-colors flex-shrink-0">
                      {index + 1}
                    </div>

                    {/* Module Icon */}
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-stone-100 text-stone-700 group-hover:bg-blue-50 group-hover:text-[#345CF4] transition-colors flex-shrink-0">
                      <Icon className="h-4 w-4" />
                    </div>

                    {/* Module Details & Inline Rename */}
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleSaveEdit(item.id);
                          }}
                          className="space-y-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <input
                              type="text"
                              value={editingText}
                              onChange={(e) => {
                                setEditingText(e.target.value);
                                if (inputError) setInputError("");
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  e.preventDefault();
                                  handleCancelEdit();
                                }
                              }}
                              autoFocus
                              maxLength={50}
                              className={`h-8 rounded border px-2.5 text-sm font-semibold text-stone-900 shadow-sm focus:outline-none focus:ring-2 max-w-xs ${
                                inputError
                                  ? "border-red-400 focus:border-red-500 focus:ring-red-200"
                                  : "border-stone-300 focus:border-[#345CF4] focus:ring-[#345CF4]/20"
                              }`}
                              placeholder="Module name"
                            />
                            <button
                              type="submit"
                              title="Save Name"
                              aria-label="Save Name"
                              className="flex h-8 w-8 items-center justify-center rounded bg-emerald-600 text-white hover:bg-emerald-700 transition-colors shadow-sm"
                            >
                              <Check className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={handleCancelEdit}
                              title="Cancel"
                              aria-label="Cancel"
                              className="flex h-8 w-8 items-center justify-center rounded border border-stone-300 bg-white text-stone-600 hover:bg-stone-100 hover:text-stone-900 transition-colors shadow-sm"
                            >
                              <X className="h-4 w-4" />
                            </button>
                            <span className="text-[11px] text-stone-400 font-mono">
                              (Original: {defaultName})
                            </span>
                          </div>
                          {inputError && (
                            <p className="text-xs font-medium text-red-600">{inputError}</p>
                          )}
                        </form>
                      ) : (
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-stone-900 text-sm">
                              {item.label}
                            </span>
                            {isRenamed && (
                              <span
                                className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#345CF4]"
                                title={`Original name: ${defaultName}`}
                              >
                                Renamed
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleStartEdit(item);
                              }}
                              title={`Rename "${item.label}"`}
                              aria-label={`Rename "${item.label}"`}
                              className="p-1 text-stone-400 hover:text-[#345CF4] hover:bg-blue-50 rounded transition-colors"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] text-stone-600">
                              {item.to}
                            </span>
                          </div>
                          <p className="text-xs text-stone-500 truncate hidden sm:block">
                            {item.description}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Move Up / Move Down Accessible Buttons */}
                  <div className="flex items-center gap-1 -mr-1 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => handleMoveUp(index)}
                      disabled={isFirst || saving || editingId !== null}
                      title={`Move ${item.label} up`}
                      aria-label={`Move ${item.label} up`}
                      className="flex h-8 w-8 items-center justify-center rounded border border-stone-200 bg-white text-stone-600 hover:bg-stone-100 hover:text-stone-900 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronUp className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveDown(index)}
                      disabled={isLast || saving || editingId !== null}
                      title={`Move ${item.label} down`}
                      aria-label={`Move ${item.label} down`}
                      className="flex h-8 w-8 items-center justify-center rounded border border-stone-200 bg-white text-stone-600 hover:bg-stone-100 hover:text-stone-900 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronDown className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="bg-stone-50 px-5 py-3 border-t border-stone-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-stone-500">
          <span>
            Showing <strong>{modules.length}</strong> active ERP sidebar modules. Click the <kbd className="px-1.5 py-0.5 rounded bg-white border border-stone-300 font-sans text-[10px]">✎</kbd> icon to rename.
          </span>
          <span>
            Keyboard & mobile accessible: use the <kbd className="px-1.5 py-0.5 rounded bg-white border border-stone-300 font-mono text-[10px]">▲</kbd> and <kbd className="px-1.5 py-0.5 rounded bg-white border border-stone-300 font-mono text-[10px]">▼</kbd> buttons to reorder.
          </span>
        </div>
      </Card>
    </div>
  );
}
