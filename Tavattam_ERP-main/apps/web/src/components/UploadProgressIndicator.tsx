import { CheckCircle2, FileUp, LoaderCircle, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { UploadPreparationProgress } from "../lib/imageOptimization";

type ProgressState = UploadPreparationProgress & { phase: NonNullable<UploadPreparationProgress["phase"]> };

export function UploadProgressIndicator() {
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const dismissTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<UploadPreparationProgress>).detail;
      if (!detail?.phase) return;
      if (dismissTimer.current) window.clearTimeout(dismissTimer.current);
      setProgress((current) => ({ ...current, ...detail, phase: detail.phase! }));
      if (detail.phase === "complete" || detail.phase === "error") {
        dismissTimer.current = window.setTimeout(() => setProgress(null), detail.phase === "complete" ? 1800 : 5000);
      }
    };
    window.addEventListener("tavattam:upload-preparation-progress", receive);
    return () => {
      window.removeEventListener("tavattam:upload-preparation-progress", receive);
      if (dismissTimer.current) window.clearTimeout(dismissTimer.current);
    };
  }, []);

  if (!progress) return null;
  const optimizing = progress.phase === "optimizing";
  const done = progress.phase === "complete";
  const failed = progress.phase === "error";
  const percent = optimizing && progress.total ? Math.round(((progress.completed || 0) / progress.total) * 45) : done ? 100 : failed ? 100 : 70;
  return (
    <div role="status" aria-live="polite" className="fixed bottom-3 right-3 z-[120] w-[calc(100vw-1.5rem)] max-w-sm rounded-xl border border-stone-200 bg-white p-3 shadow-xl sm:bottom-5 sm:right-5">
      <div className="flex items-center gap-2.5">
        {done ? <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" /> : failed ? <XCircle className="h-5 w-5 shrink-0 text-red-600" /> : optimizing ? <LoaderCircle className="h-5 w-5 shrink-0 animate-spin text-[#345CF4]" /> : <FileUp className="h-5 w-5 shrink-0 text-[#345CF4]" />}
        <div className="min-w-0 flex-1"><p className="text-xs font-semibold text-stone-900">{done ? "Upload complete" : failed ? "Upload failed" : optimizing ? `Optimizing ${progress.completed || 0} of ${progress.total || 1}` : "Uploading files…"}</p>{progress.fileName && <p className="truncate text-[11px] text-stone-500">{progress.fileName}</p>}</div>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-stone-100"><div className={`h-full rounded-full transition-all ${failed ? "bg-red-500" : done ? "bg-emerald-500" : "bg-[#345CF4]"}`} style={{ width: `${percent}%` }} /></div>
    </div>
  );
}
