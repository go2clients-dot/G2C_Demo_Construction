import { useEffect, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  User,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { Dialog } from "./ui";
import { cn } from "../lib/utils";

export interface ActionRequiredItem {
  id: string;
  title: string;
  actionType: string;
  status: string;
  statusLabel: string;
  date?: string | null;
  targetPath: string;
  urgency?: "normal" | "overdue" | "critical";
  details?: string;
  submittedBy?: string | null;
}

interface ActionRequiredModalProps {
  open: boolean;
  moduleId: string | null;
  moduleName: string;
  onClose: () => void;
  onActionComplete?: () => void;
}

export function ActionRequiredModal({
  open,
  moduleId,
  moduleName,
  onClose,
  onActionComplete,
}: ActionRequiredModalProps) {
  const navigate = useNavigate();
  const [items, setItems] = useState<ActionRequiredItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchItems = useCallback(async () => {
    if (!moduleId || !open) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api<{
        moduleId: string;
        moduleName: string;
        total: number;
        items: ActionRequiredItem[];
      }>(`/action-required/${moduleId}`);
      setItems(res.items || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load actionable items");
    } finally {
      setLoading(false);
    }
  }, [moduleId, open]);

  useEffect(() => {
    if (open && moduleId) {
      void fetchItems();
    } else {
      setItems([]);
    }
  }, [open, moduleId, fetchItems]);

  const handleOpenRecord = (targetPath: string) => {
    onClose();
    if (targetPath) {
      navigate(targetPath);
    }
    window.dispatchEvent(new CustomEvent("action-required-updated"));
    onActionComplete?.();
  };

  const titleText = `${moduleName || "Module"} — Action Required`;

  return (
    <Dialog open={open} onClose={onClose} title={titleText} className="w-[min(38rem,calc(100%-2rem))]">
      <div className="w-full space-y-4 pt-1">
        {/* Header subtitle and Refresh */}
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <p className="text-xs text-slate-500">
            {items.length === 1
              ? "1 pending item requires your action"
              : `${items.length} pending items require your action`}
          </p>
          <button
            type="button"
            onClick={() => void fetchItems()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors disabled:opacity-50"
            title="Refresh action items"
          >
            <RefreshCw size={12} className={cn("shrink-0", loading && "animate-spin")} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Error Notice */}
        {error && (
          <div className="flex items-center gap-2 rounded-lg bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700">
            <AlertCircle size={15} className="shrink-0 text-rose-600" />
            <span className="flex-1">{error}</span>
          </div>
        )}

        {/* Loading State */}
        {loading && items.length === 0 && (
          <div className="space-y-3 py-4">
            {[1, 2].map((i) => (
              <div
                key={i}
                className="animate-pulse rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 space-y-2.5"
              >
                <div className="flex justify-between items-center">
                  <div className="h-4 w-40 bg-slate-200 rounded" />
                  <div className="h-4 w-16 bg-slate-200 rounded" />
                </div>
                <div className="h-3 w-3/4 bg-slate-200 rounded" />
              </div>
            ))}
          </div>
        )}

        {/* Empty State */}
        {!loading && items.length === 0 && !error && (
          <div className="py-8 text-center">
            <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-full bg-emerald-50 text-emerald-600 border border-emerald-100">
              <CheckCircle2 size={24} />
            </div>
            <h4 className="text-sm font-semibold text-slate-900">All Caught Up!</h4>
            <p className="mt-1 text-xs text-slate-500 max-w-xs mx-auto">
              There are currently no unresolved actionable requests for this module.
            </p>
          </div>
        )}

        {/* Items List */}
        {items.length > 0 && (
          <div className="max-h-[60vh] overflow-y-auto space-y-2.5 pr-1">
            {items.map((item) => {
              const isOverdue = item.urgency === "overdue";
              return (
                <div
                  key={item.id}
                  className={cn(
                    "group rounded-xl border p-3.5 transition-all duration-150 hover:shadow-xs",
                    isOverdue
                      ? "border-rose-200 bg-rose-50/30 hover:border-rose-300"
                      : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/40",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                          {item.actionType}
                        </span>
                        <span
                          className={cn(
                            "inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold",
                            isOverdue
                              ? "bg-rose-100 text-rose-800"
                              : "bg-amber-100 text-amber-800",
                          )}
                        >
                          {item.statusLabel}
                        </span>
                      </div>
                      <h4 className="text-sm font-semibold text-slate-900 truncate">
                        {item.title}
                      </h4>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleOpenRecord(item.targetPath)}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-[#101C32] px-2.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-[#1E335A] transition-colors"
                      title="Open Record"
                    >
                      <span>View</span>
                      <ArrowRight size={12} />
                    </button>
                  </div>

                  {item.details && (
                    <p className="mt-1.5 text-xs text-slate-600 line-clamp-2">
                      {item.details}
                    </p>
                  )}

                  <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 border-t border-slate-100/80 pt-2">
                    {item.date && (
                      <div className="flex items-center gap-1">
                        <Calendar size={12} className="text-slate-400" />
                        <span>{item.date}</span>
                      </div>
                    )}
                    {item.submittedBy && (
                      <div className="flex items-center gap-1">
                        <User size={12} className="text-slate-400" />
                        <span>By {item.submittedBy}</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </Dialog>
  );
}
