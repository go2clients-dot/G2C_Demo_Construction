import React from "react";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { Dialog, Button } from "./ui";
import { cn } from "../lib/utils";

interface ConfirmDeleteDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title?: string;
  recordName?: string;
  recordType?: string;
  confirmMessage?: string;
  warningMessage?: string;
  loading?: boolean;
  error?: string | null;
  className?: string;
}

export function ConfirmDeleteDialog({
  open,
  onClose,
  onConfirm,
  title,
  recordName,
  recordType = "record",
  confirmMessage,
  warningMessage,
  loading = false,
  error = null,
  className,
}: ConfirmDeleteDialogProps) {
  const displayTitle = title || `Delete ${recordType.charAt(0).toUpperCase() + recordType.slice(1)}`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={displayTitle}
      className={cn("rounded-[24px] [&>div>div:first-child]:rounded-t-[24px] [&>div>div:first-child]:overflow-hidden", className)}
    >
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E05252]/10 text-[#E05252]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-[#17243B]">
              {recordName ? `Delete "${recordName}"?` : displayTitle}
            </h3>
            <p className="mt-1 text-sm text-[#69768B]">
              {confirmMessage || `Are you sure you want to permanently delete this ${recordType}? This action cannot be undone.`}
            </p>
            {warningMessage && (
              <div className="mt-2.5 rounded-lg bg-[#E6A23C]/10 p-2.5 text-xs text-[#b87612] border border-[#E6A23C]/25">
                {warningMessage}
              </div>
            )}
          </div>
        </div>

        {error && (
          <div className="rounded-lg bg-[#E05252]/10 p-3 text-xs text-[#E05252] border border-[#E05252]/25">
            {error}
          </div>
        )}

        <div className="mt-6 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={loading}
            className="w-full sm:w-auto"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="danger"
            onClick={onConfirm}
            disabled={loading}
            className="w-full sm:w-auto flex items-center justify-center gap-1.5"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Deleting...</span>
              </>
            ) : (
              <>
                <Trash2 className="h-4 w-4" />
                <span>Delete</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function DeleteButton({
  onClick,
  onDelete,
  disabled,
  title,
  label = "Delete",
  iconSize = 14,
  className,
}: {
  onClick?: (e: React.MouseEvent) => void;
  onDelete?: (e: React.MouseEvent) => void;
  disabled?: boolean;
  title?: string;
  label?: string;
  iconSize?: number;
  className?: string;
}) {
  const handler = onClick || onDelete;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        handler?.(e);
      }}
      disabled={disabled}
      title={title || label}
      className={cn(
        "inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 hover:text-red-700 disabled:opacity-50 transition-colors",
        className,
      )}
    >
      <Trash2 size={iconSize} className="shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
