import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  Flag,
  Maximize2,
  User,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, API_URL } from "../lib/api";
import { cn } from "../lib/utils";
import { formatDate, formatDateTime, toLocalIsoDate } from "../lib/dates";
import {
  collectTaskPhotos,
  computeCompletedStageDateRange,
  extractStageCompletionData as extractStageCompletionDataBase,
  filterStageCompletionRecordsByDate,
  isCompletedStage,
  validateStageCompletionReadiness,
  type StageCompletionPhoto,
  type StageCompletionRecord,
  type TaskEvidencePhoto,
} from "../lib/stageCompletion";
import { Badge, Button } from "./ui";
import { getStageApprovalBadgeValue } from "./ConnectedStageCards";

export {
  collectTaskPhotos,
  computeCompletedStageDateRange,
  filterStageCompletionRecordsByDate,
  isCompletedStage,
  validateStageCompletionReadiness,
  type StageCompletionPhoto,
  type StageCompletionRecord,
  type TaskEvidencePhoto,
};

export type ImagePreviewDetails = {
  activityName?: string;
  description?: string;
  uploadedAt?: string;
  contentType?: string;
  fileName?: string;
};

export function extractStageCompletionData(
  siteData: { history?: any[]; evidence?: any[]; photos?: any[] } | null | undefined,
  stageId: string,
  subStages?: Array<{ id: string }>,
) {
  return extractStageCompletionDataBase(siteData, stageId, subStages, API_URL);
}

/**
 * Shared responsive photo thumbnail strip embedded inside Task and Stage Completion cards.
 * Renders nothing if no images exist. Clicking any thumbnail invokes `onSelectPhoto(index)`.
 */
export function RecordPhotoThumbnails({
  photos,
  onSelectPhoto,
  onRemovePhoto,
  maxVisible,
}: {
  photos: Array<{ id?: string; url: string; fileName?: string; contentType?: string }>;
  onSelectPhoto: (photoIndex: number) => void;
  onRemovePhoto?: (photo: { id?: string; url: string; fileName?: string; contentType?: string }) => void;
  maxVisible?: number;
}) {
  if (!photos || photos.length === 0) return null;

  const visiblePhotos =
    typeof maxVisible === "number" ? photos.slice(0, maxVisible) : photos;
  const remainingCount = photos.length - visiblePhotos.length;

  return (
    <div className="pt-2 border-t border-stone-100">
      <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-1.5 sm:gap-2">
        {visiblePhotos.map((photo, index) => {
          const isOverflowTile = remainingCount > 0 && index === visiblePhotos.length - 1;
          return (
            <button
              key={photo.id || `${photo.url}-${index}`}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSelectPhoto(index);
              }}
              title={
                isOverflowTile
                  ? `View all ${photos.length} photos`
                  : photo.fileName || `View photo ${index + 1}`
              }
              className="group relative aspect-square rounded-md overflow-hidden border border-stone-200 bg-stone-100 hover:border-[#345CF4] focus:outline-none focus:ring-2 focus:ring-[#345CF4]/40 transition cursor-pointer"
            >
              {photo.contentType === "application/pdf" || /\.pdf$/i.test(photo.fileName || "") ? <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#345CF4]"><FileText className="h-6 w-6" /><span className="text-[9px] font-semibold">PDF</span></div> : <img src={photo.url} alt={photo.fileName || `Evidence photo ${index + 1}`} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200" loading="lazy" />}
              {isOverflowTile ? (
                <div className="absolute inset-0 bg-stone-950/60 flex items-center justify-center">
                  <span className="text-xs font-bold text-white tracking-tight">
                    +{remainingCount}
                  </span>
                </div>
              ) : (
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 flex items-center justify-center transition">
                  <Eye className="w-3.5 h-3.5 text-white opacity-0 group-hover:opacity-100 transition" />
                </div>
              )}
              {onRemovePhoto && photo.id && <span role="button" tabIndex={0} title="Remove attachment" aria-label="Remove attachment" onClick={(event) => { event.stopPropagation(); onRemovePhoto(photo); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); onRemovePhoto(photo); } }} className="absolute right-1 top-1 z-10 grid h-5 w-5 place-items-center rounded-full bg-white/90 text-rose-600 shadow-sm opacity-0 transition group-hover:opacity-100 focus:opacity-100"><X className="h-3 w-3" /></span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ProductImageGallery({
  photos,
  onPreviewPhoto,
}: {
  photos: Array<{ id?: string; url: string; fileName?: string; contentType?: string }>;
  onPreviewPhoto?: (url: string, allUrls: string[], index: number, details?: ImagePreviewDetails[]) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  if (!photos.length) return null;

  const safeIndex = Math.min(activeIndex, photos.length - 1);
  const activePhoto = photos[safeIndex]!;
  const allUrls = photos.map((photo) => photo.url);

  return (
    <div className="mx-auto w-full max-w-xl space-y-2.5">
      <div className="relative">
        <button type="button" onClick={() => onPreviewPhoto?.(activePhoto.url, allUrls, safeIndex, photos.map((photo) => ({ fileName: photo.fileName, contentType: photo.contentType })))} className="group flex h-[220px] w-full items-center justify-center overflow-hidden rounded-lg border border-stone-200 bg-stone-50 transition hover:border-[#345CF4] focus:outline-none focus:ring-2 focus:ring-[#345CF4]/40 sm:h-[280px]" title={activePhoto.fileName || `View image ${safeIndex + 1}`}>
          {activePhoto.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(activePhoto.fileName || "") ? <div className="flex flex-col items-center gap-2 text-[#345CF4]"><FileText className="h-12 w-12" /><span className="max-w-full truncate px-3 text-xs text-stone-600">{activePhoto.fileName || "Document"}</span></div> : <img src={activePhoto.url} alt={activePhoto.fileName || `Stage completion image ${safeIndex + 1}`} className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]" />}
        </button>
        {photos.length > 1 && <>
          <button type="button" aria-label="Previous stage completion image" onClick={() => setActiveIndex((safeIndex - 1 + photos.length) % photos.length)} className="absolute left-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-stone-700 shadow-md transition hover:bg-white hover:text-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/40 sm:h-9 sm:w-9"><ChevronLeft className="h-4 w-4 sm:h-5 sm:w-5" /></button>
          <button type="button" aria-label="Next stage completion image" onClick={() => setActiveIndex((safeIndex + 1) % photos.length)} className="absolute right-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-stone-700 shadow-md transition hover:bg-white hover:text-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/40 sm:h-9 sm:w-9"><ChevronRight className="h-4 w-4 sm:h-5 sm:w-5" /></button>
        </>}
      </div>
      {photos.length > 1 && (
        <div className="overflow-x-auto pb-1" aria-label="Stage completion image thumbnails">
          <div className="flex min-w-full w-max justify-center gap-2">
            {photos.map((photo, index) => (
              <button key={photo.id || `${photo.url}-${index}`} type="button" onClick={() => setActiveIndex(index)} aria-label={`Select stage completion image ${index + 1}`} aria-pressed={index === safeIndex} className={cn("h-14 w-14 shrink-0 overflow-hidden rounded-md border-2 bg-stone-50 transition focus:outline-none focus:ring-2 focus:ring-[#345CF4]/30 sm:h-16 sm:w-16", index === safeIndex ? "border-[#345CF4]" : "border-stone-200 hover:border-stone-400")}>
                {photo.contentType === "application/pdf" || /\.(pdf|docx?)$/i.test(photo.fileName || "") ? <FileText className="mx-auto h-6 w-6 text-[#345CF4]" /> : <img src={photo.url} alt="" className="h-full w-full object-cover" loading="lazy" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Shared centered modal shell supporting backdrop click, Escape key,
 * body scroll lock, and mobile-safe scrollable content area.
 */
function CenteredEvidenceDialog({
  icon,
  title,
  subtitle,
  onClose,
  pauseEscape = false,
  children,
}: {
  icon: ReactNode;
  title: string;
  subtitle?: string;
  onClose: () => void;
  pauseEscape?: boolean;
  children: ReactNode;
}) {
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    if (pauseEscape) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[aria-label="Image Preview Lightbox"]')) return;
      onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose, pauseEscape]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="erp-modal-surface bg-white max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-stone-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 flex items-start justify-between gap-3 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-stone-100 bg-white">
          <div className="flex items-center gap-3 min-w-0">
            <div className="shrink-0">{icon}</div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-stone-900 truncate">
                {title}
              </h2>
              {subtitle && (
                <p className="text-xs text-stone-500 truncate">{subtitle}</p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-stone-400 hover:text-stone-700 hover:bg-stone-100 transition cursor-pointer shrink-0"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-4">
          {children}
        </div>

        <div className="shrink-0 flex items-center justify-end px-4 py-3 sm:px-6 border-t border-stone-200 bg-stone-50/70">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            className="text-xs h-8 px-4 cursor-pointer"
          >
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Interactive large image viewer embedded inside the centered details modal.
 * Allows inspecting any selected thumbnail at a larger size without leaving the modal.
 */
function ModalPhotoViewer({
  photos,
  activeIndex,
  onChangeIndex,
  onOpenFullScreen,
}: {
  photos: Array<{ id?: string; url: string; fileName?: string }>;
  activeIndex: number;
  onChangeIndex: (nextIndex: number | null) => void;
  onOpenFullScreen?: (url: string, allUrls: string[], index: number) => void;
}) {
  if (photos.length === 0 || activeIndex < 0 || activeIndex >= photos.length) {
    return null;
  }

  const currentPhoto = photos[activeIndex]!;
  const allUrls = photos.map((p) => p.url);

  return (
    <div className="rounded-lg border border-stone-200 bg-stone-950 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-stone-900 text-stone-200 text-[11px]">
        <span className="truncate font-medium">
          {currentPhoto.fileName || `Photo ${activeIndex + 1} of ${photos.length}`}
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono text-stone-400">
            {activeIndex + 1} / {photos.length}
          </span>
          {onOpenFullScreen && (
            <button
              type="button"
              onClick={() => onOpenFullScreen(currentPhoto.url, allUrls, activeIndex)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white text-[10px] font-medium transition cursor-pointer"
              title="Open full screen preview"
            >
              <Maximize2 className="w-3 h-3" />
              <span className="hidden sm:inline">Full screen</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onChangeIndex(null)}
            className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white text-[10px] font-medium transition cursor-pointer"
          >
            All photos
          </button>
        </div>
      </div>

      <div className="relative flex items-center justify-center bg-stone-950 p-2 sm:p-3">
        {photos.length > 1 && (
          <button
            type="button"
            onClick={() =>
              onChangeIndex((activeIndex - 1 + photos.length) % photos.length)
            }
            className="absolute left-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-black/60 hover:bg-black/85 text-white border border-white/15 transition cursor-pointer"
            aria-label="Previous photo"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        )}

        <img
          src={currentPhoto.url}
          alt={currentPhoto.fileName || "Photo evidence preview"}
          className="max-h-[42vh] sm:max-h-[48vh] w-full object-contain rounded"
        />

        {photos.length > 1 && (
          <button
            type="button"
            onClick={() => onChangeIndex((activeIndex + 1) % photos.length)}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-black/60 hover:bg-black/85 text-white border border-white/15 transition cursor-pointer"
            aria-label="Next photo"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        )}
      </div>

      {photos.length > 1 && (
        <div className="flex items-center gap-1.5 px-3 py-2 bg-stone-900 border-t border-stone-800 overflow-x-auto">
          {photos.map((photo, idx) => (
            <button
              key={photo.id || `${photo.url}-${idx}`}
              type="button"
              onClick={() => onChangeIndex(idx)}
              className={`shrink-0 w-10 h-10 rounded overflow-hidden border-2 transition cursor-pointer ${
                idx === activeIndex
                  ? "border-[#345CF4] ring-1 ring-[#345CF4]"
                  : "border-transparent opacity-65 hover:opacity-100"
              }`}
              title={photo.fileName || `Photo ${idx + 1}`}
            >
              <img
                src={photo.url}
                alt={photo.fileName || `Thumbnail ${idx + 1}`}
                className="w-full h-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Shared compact accordion row for both regular tasks and Stage Completion records.
 * Collapsed state displays only title, status badge, and expand/collapse chevron.
 */
export function StageRecordAccordionRow({
  title,
  titleStrikethrough = false,
  leadingIcon,
  statusBadge,
  isExpanded,
  onToggle,
  children,
}: {
  title: string;
  titleStrikethrough?: boolean;
  leadingIcon?: ReactNode;
  statusBadge: ReactNode;
  isExpanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className={`w-full rounded-lg border transition-colors overflow-hidden ${
        isExpanded
          ? "border-[#345CF4]/45 bg-white shadow-xs"
          : "border-stone-200/90 bg-white hover:border-stone-300 hover:bg-stone-50/50 shadow-2xs"
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isExpanded}
        className="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 sm:px-3.5 sm:py-3 text-left cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {leadingIcon}
          <span
            className={`text-xs sm:text-sm font-semibold break-words min-w-0 ${
              titleStrikethrough ? "line-through text-stone-500" : "text-stone-900"
            }`}
          >
            {title}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {statusBadge}
          <ChevronDown
            className={`w-4 h-4 text-stone-400 transition-transform duration-200 ${
              isExpanded ? "rotate-180 text-[#345CF4]" : ""
            }`}
          />
        </div>
      </button>

      <div
        className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
          isExpanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
        }`}
      >
        <div className="overflow-hidden">
          {isExpanded && (
            <div className="px-3 pb-3 pt-2.5 sm:px-3.5 sm:pb-3.5 border-t border-stone-100 space-y-2.5 text-xs">
              {children}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function StageCompletionRecordCard({
  record,
  isExpanded,
  onToggle,
  onPreviewPhoto,
}: {
  record: StageCompletionRecord;
  isExpanded: boolean;
  onToggle: () => void;
  onPreviewPhoto: (url: string, allUrls?: string[], index?: number, details?: ImagePreviewDetails[]) => void;
}) {
  const completionDate = record.actualCompletionDate || "";
  const requestDate = record.submittedAt || "";
  const allUrls = record.photos.map((p) => p.url);

  return (
    <StageRecordAccordionRow
      title="Stage Completion"
      leadingIcon={<Flag className="w-3.5 h-3.5 text-[#345CF4] shrink-0" />}
      statusBadge={<Badge value={(getStageApprovalBadgeValue({ status: record.status }) ?? record.status) || "AWAITING_APPROVAL"} />}
      isExpanded={isExpanded}
      onToggle={onToggle}
    >
      {record.subStageName && (
        <div className="text-[11px] font-medium text-stone-700">
          Sub-stage: <span className="font-semibold">{record.subStageName}</span>
        </div>
      )}

      {record.remarks && (
        <p className="text-xs text-stone-700 leading-relaxed whitespace-pre-line break-words">
          {record.remarks}
        </p>
      )}

      {(record.returnReason || record.reviewRemarks) && (
        <div className="rounded-md bg-stone-50 border border-stone-200/80 px-2.5 py-2 text-[11px] text-stone-600">
          <span className="font-semibold text-stone-700">Approval Note: </span>
          <span className="whitespace-pre-line break-words">
            {record.returnReason || record.reviewRemarks}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-stone-500">
        {record.submittedBy && (
          <span className="inline-flex items-center gap-1 font-medium text-stone-700 min-w-0">
            <User className="w-3 h-3 text-stone-400 shrink-0" />
            <span className="break-words">{record.submittedBy}</span>
          </span>
        )}
        {requestDate && (
          <span className="inline-flex items-center gap-1 text-stone-500">
            <Calendar className="w-3 h-3 text-stone-400 shrink-0" />
            <span>Requested: {formatDateTime(requestDate)}</span>
          </span>
        )}
        {completionDate && (
          <span className="inline-flex items-center gap-1 font-mono text-stone-600">
            <Calendar className="w-3 h-3 text-stone-400 shrink-0" />
            <span>Completion: {formatDate(completionDate)}</span>
          </span>
        )}
        {record.reviewedBy && (
          <span
            className={`inline-flex items-center gap-1 font-medium ${
              ["REDO_REQUIRED", "RETURNED", "REJECTED"].includes(record.status) ? "text-amber-700" : "text-emerald-700"
            }`}
          >
            <CheckCircle2 className="w-3 h-3 shrink-0" />
            <span>
              {["REDO_REQUIRED", "RETURNED", "REJECTED"].includes(record.status) ? "Redo" : "Approved"} by {record.reviewedBy}
              {record.reviewedAt ? ` (${formatDate(record.reviewedAt)})` : ""}
            </span>
          </span>
        )}
      </div>

      <RecordPhotoThumbnails
        photos={record.photos}
        onSelectPhoto={(photoIndex) => {
          const target = record.photos[photoIndex];
          if (target) {
            onPreviewPhoto(target.url, allUrls, photoIndex, record.photos.map((photo) => ({ contentType: photo.contentType, fileName: photo.fileName })));
          }
        }}
      />
    </StageRecordAccordionRow>
  );
}

export function StageCompletionEvidenceModal({
  record,
  projectName,
  stageName,
  initialPhotoIndex = null,
  pauseEscape = false,
  onClose,
  onPreviewPhoto,
}: {
  record: StageCompletionRecord;
  projectName?: string;
  stageName?: string;
  initialPhotoIndex?: number | null;
  pauseEscape?: boolean;
  onClose: () => void;
  onPreviewPhoto?: (url: string, allUrls?: string[], index?: number) => void;
}) {
  const [activePhotoIndex, setActivePhotoIndex] = useState<number | null>(initialPhotoIndex);

  useEffect(() => {
    setActivePhotoIndex(initialPhotoIndex ?? null);
  }, [record.id, initialPhotoIndex]);

  const subtitle = `${stageName || record.stageName || "Stage"}${
    record.subStageName ? ` — ${record.subStageName}` : ""
  }`;

  return (
    <CenteredEvidenceDialog
      icon={
        <div className="p-2.5 bg-[#345CF4]/10 rounded-lg text-[#345CF4]">
          <Flag className="w-5 h-5" />
        </div>
      }
      title="Stage Completion Details"
      subtitle={subtitle}
      onClose={onClose}
      pauseEscape={pauseEscape}
    >
      {/* Enlarged Photo Preview (when a thumbnail is clicked) */}
      {activePhotoIndex !== null && record.photos.length > 0 && (
        <ModalPhotoViewer
          photos={record.photos}
          activeIndex={activePhotoIndex}
          onChangeIndex={setActivePhotoIndex}
          onOpenFullScreen={onPreviewPhoto}
        />
      )}

      {/* Completion Request Summary & Approval Details */}
      <div className="p-3.5 bg-stone-50 rounded-lg border border-stone-200 text-xs space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-stone-900">
            {projectName || "Stage Completion"}
          </span>
          <Badge value={(getStageApprovalBadgeValue({ status: record.status }) ?? record.status) || "AWAITING_APPROVAL"} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-stone-600 pt-1">
          {record.submittedBy && (
            <div>
              <span className="text-stone-400">Submitted by: </span>
              <span className="font-semibold text-stone-800">{record.submittedBy}</span>
            </div>
          )}
          {record.actualCompletionDate && (
            <div>
              <span className="text-stone-400">Completion Date: </span>
              <span className="font-semibold text-stone-800">
                {formatDate(record.actualCompletionDate)}
              </span>
            </div>
          )}
          {record.submittedAt && (
            <div>
              <span className="text-stone-400">Requested On: </span>
              <span className="font-semibold text-stone-800">
                {formatDateTime(record.submittedAt)}
              </span>
            </div>
          )}
          {record.reviewedBy && (
            <div>
              <span className="text-stone-400">
                {["REDO_REQUIRED", "RETURNED", "REJECTED"].includes(record.status) ? "Redo requested by: " : "Approved / Reviewed by: "}
              </span>
              <span className="font-semibold text-stone-800">
                {record.reviewedBy}
                {record.reviewedAt ? ` (${formatDateTime(record.reviewedAt)})` : ""}
              </span>
            </div>
          )}
        </div>

        {record.remarks && (
          <div className="pt-2 border-t border-stone-200/70">
            <span className="text-stone-400 block mb-0.5">Submission Remarks:</span>
            <p className="text-stone-700 whitespace-pre-line break-words">{record.remarks}</p>
          </div>
        )}

        {(record.returnReason || record.reviewRemarks) && (
          <div className="pt-2 border-t border-stone-200/70">
            <span className="text-stone-400 block mb-0.5">Approval / Review Notes:</span>
            <p className="text-stone-700 whitespace-pre-line break-words">
              {record.returnReason || record.reviewRemarks}
            </p>
          </div>
        )}
      </div>

      {/* Associated Photo Evidence Grid */}
      {record.photos.length === 0 ? (
        <div className="py-6 text-center text-xs text-stone-400 border border-dashed border-stone-200 rounded-lg">
          No completion photos attached to this request.
        </div>
      ) : (
        <div className="space-y-2">
          <h3 className="text-xs font-bold text-stone-700 uppercase tracking-wider">
            Submitted Photo Evidence ({record.photos.length})
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {record.photos.map((photo, index) => (
              <button
                key={photo.id}
                type="button"
                onClick={() => setActivePhotoIndex(index)}
                className={`group relative aspect-video rounded-lg overflow-hidden border transition cursor-pointer shadow-2xs text-left bg-stone-100 ${
                  activePhotoIndex === index
                    ? "border-[#345CF4] ring-2 ring-[#345CF4]/30"
                    : "border-stone-200 hover:border-[#345CF4]"
                }`}
                title={photo.fileName || "View larger photo"}
              >
                <img
                  src={photo.url}
                  alt={photo.fileName || "Stage Completion Evidence"}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                  loading="lazy"
                />
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 flex items-center justify-center transition">
                  <Eye className="w-4 h-4 text-white opacity-0 group-hover:opacity-100 transition" />
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </CenteredEvidenceDialog>
  );
}

export interface TaskEvidenceModalTask {
  id: string;
  projectName?: string;
  stageName?: string;
  title: string;
  description?: string;
  status?: string;
  dueDate?: string;
  taskDate?: string;
  originalAssignedDate?: string;
  submissionDate?: string;
  createdAt?: string;
  completedAt?: string;
  completedByName?: string;
  remarks?: string;
  isDailyUpdateTask?: boolean;
  photos?: any[];
  assignedEmployees?: Array<{
    id?: string;
    employeeId?: string;
    fullName?: string;
  }>;
}

/**
 * Shared centered modal displaying full task details, work date, assignees,
 * completion info, daily updates, and enlarged/grid photo evidence.
 */
export function SharedTaskEvidenceModal({
  task,
  initialPhotoIndex = null,
  pauseEscape = false,
  onClose,
  onPreviewPhoto,
}: {
  task: TaskEvidenceModalTask;
  initialPhotoIndex?: number | null;
  pauseEscape?: boolean;
  onClose: () => void;
  onPreviewPhoto?: (url: string, allUrls?: string[], index?: number) => void;
}) {
  const [details, setDetails] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [activePhotoIndex, setActivePhotoIndex] = useState<number | null>(initialPhotoIndex);

  useEffect(() => {
    setActivePhotoIndex(initialPhotoIndex ?? null);
  }, [task.id, initialPhotoIndex]);

  useEffect(() => {
    if (task.isDailyUpdateTask) {
      setDetails({
        task: {
          id: task.id,
          title: task.title,
          description: task.description,
          status: "COMPLETED",
          completedByName:
            task.completedByName || task.assignedEmployees?.[0]?.fullName || "Site Employee",
          completedAt: task.completedAt || task.createdAt,
        },
        dailyUpdates: [
          {
            id: task.id,
            title: task.title,
            remarks: task.remarks || task.description || "",
            employeeName:
              task.completedByName || task.assignedEmployees?.[0]?.fullName || "Site Employee",
            submissionDate: task.submissionDate || "",
            createdAt: task.createdAt,
            photos: task.photos || [],
          },
        ],
      });
      setLoading(false);
      return;
    }

    let cancelled = false;
    const loadDetails = async () => {
      try {
        setLoading(true);
        const res = await api<any>(`/tasks/${task.id}`);
        if (!cancelled) setDetails(res);
      } catch (err) {
        console.error("Failed to load task evidence", err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadDetails();
    return () => {
      cancelled = true;
    };
  }, [task.id, task.isDailyUpdateTask]);

  const taskData = details?.task || task;
  const dailyUpdates: any[] = details?.dailyUpdates || [];

  const allPhotos = useMemo(() => {
    const combinedRaw = [
      ...(Array.isArray(taskData?.photos) ? taskData.photos : []),
      ...(Array.isArray(task?.photos) ? task.photos : []),
    ];
    return collectTaskPhotos(combinedRaw, dailyUpdates, API_URL);
  }, [taskData?.photos, task?.photos, dailyUpdates]);

  const photoIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    allPhotos.forEach((p, idx) => {
      map.set(p.id, idx);
      map.set(p.url, idx);
    });
    return map;
  }, [allPhotos]);

  const assignedList =
    Array.isArray(taskData?.assignedEmployees) && taskData.assignedEmployees.length > 0
      ? taskData.assignedEmployees
      : Array.isArray(task.assignedEmployees)
        ? task.assignedEmployees
        : [];
  const assignedNames =
    assignedList.map((e: any) => e?.fullName).filter(Boolean).join(", ") || "Unassigned";

  const workDateRaw =
    task.taskDate ||
    taskData?.originalAssignedDate ||
    task.originalAssignedDate ||
    taskData?.submissionDate ||
    task.submissionDate ||
    taskData?.dueDate ||
    task.dueDate ||
    (taskData?.createdAt ? String(taskData.createdAt).slice(0, 10) : "") ||
    (task.createdAt ? String(task.createdAt).slice(0, 10) : "");

  const isCompleted = taskData?.status === "COMPLETED";

  return (
    <CenteredEvidenceDialog
      icon={
        <div
          className={`p-2.5 rounded-lg ${
            isCompleted ? "bg-emerald-100 text-emerald-800" : "bg-[#345CF4]/10 text-[#345CF4]"
          }`}
        >
          <CheckCircle2 className="w-5 h-5" />
        </div>
      }
      title={taskData?.title || task.title}
      subtitle={`${task.projectName ? `${task.projectName} • ` : ""}${task.stageName || "Stage"}`}
      onClose={onClose}
      pauseEscape={pauseEscape}
    >
      {/* Enlarged Photo Preview (when thumbnail clicked) */}
      {activePhotoIndex !== null && allPhotos.length > 0 && (
        <ModalPhotoViewer
          photos={allPhotos}
          activeIndex={activePhotoIndex}
          onChangeIndex={setActivePhotoIndex}
          onOpenFullScreen={onPreviewPhoto}
        />
      )}

      {/* Task Details Summary */}
      <div className="p-3.5 bg-stone-50 rounded-lg border border-stone-200 text-xs space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-stone-900 break-words">
            {taskData?.title || task.title}
          </span>
          <Badge value={taskData?.status || "IN_PROGRESS"} />
        </div>

        {(taskData?.description || task.description) && (
          <p className="text-stone-700 leading-relaxed whitespace-pre-line break-words">
            {taskData?.description || task.description}
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-stone-600 pt-1">
          <div>
            <span className="text-stone-400">Assigned to: </span>
            <span className="font-semibold text-stone-800">{assignedNames}</span>
          </div>
          {workDateRaw && (
            <div>
              <span className="text-stone-400">Work Date: </span>
              <span className="font-semibold text-stone-800 font-mono">
                {formatDate(workDateRaw)}
              </span>
            </div>
          )}
          {taskData?.completedByName && (
            <div>
              <span className="text-stone-400">Completed by: </span>
              <span className="font-semibold text-emerald-700">
                {taskData.completedByName}
              </span>
            </div>
          )}
          {taskData?.completedAt && (
            <div>
              <span className="text-stone-400">Completed on: </span>
              <span className="font-semibold text-emerald-700">
                {formatDateTime(taskData.completedAt)}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Updates & Photo Evidence */}
      {loading ? (
        <div className="py-8 text-center text-xs text-stone-500">
          Loading task details and photo evidence...
        </div>
      ) : dailyUpdates.length === 0 && allPhotos.length === 0 ? (
        <div className="py-6 text-center text-xs text-stone-400 border border-dashed border-stone-200 rounded-lg">
          No photo updates recorded for this task yet.
        </div>
      ) : (
        <div className="space-y-3">
          {dailyUpdates.length > 0 && (
            <div className="space-y-2.5">
              <h3 className="text-xs font-bold text-stone-700 uppercase tracking-wider">
                Photo Evidence & Updates ({dailyUpdates.length})
              </h3>
              {dailyUpdates.map((update: any) => {
                const updatePhotos = collectTaskPhotos(update.photos, [], API_URL);
                return (
                  <div
                    key={update.id}
                    className="p-3 rounded-lg border border-stone-200 bg-white space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-bold text-stone-900">
                        {update.employeeName || "Site Employee"}
                      </span>
                      <span className="text-stone-400 text-[11px]">
                        {formatDateTime(update.createdAt || update.submissionDate)}
                      </span>
                    </div>
                    {update.remarks && (
                      <p className="text-stone-700 bg-stone-50 p-2 rounded text-xs border border-stone-100 whitespace-pre-line break-words">
                        {update.remarks}
                      </p>
                    )}
                    {updatePhotos.length > 0 && (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                        {updatePhotos.map((photo) => {
                          const globalIdx =
                            photoIndexByKey.get(photo.id) ??
                            photoIndexByKey.get(photo.url) ??
                            0;
                          return (
                            <button
                              key={photo.id}
                              type="button"
                              onClick={() => setActivePhotoIndex(globalIdx)}
                              className={`group relative aspect-video rounded-md overflow-hidden border transition cursor-pointer bg-stone-100 ${
                                activePhotoIndex === globalIdx
                                  ? "border-[#345CF4] ring-2 ring-[#345CF4]/30"
                                  : "border-stone-200 hover:border-[#345CF4]"
                              }`}
                              title={photo.fileName || "View larger photo"}
                            >
                              <img
                                src={photo.url}
                                alt={photo.fileName || "Completion Evidence"}
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                                loading="lazy"
                              />
                              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 flex items-center justify-center transition">
                                <Eye className="w-4 h-4 text-white opacity-0 group-hover:opacity-100 transition" />
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {dailyUpdates.length === 0 && allPhotos.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-bold text-stone-700 uppercase tracking-wider">
                Attached Photos ({allPhotos.length})
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {allPhotos.map((photo, idx) => (
                  <button
                    key={photo.id}
                    type="button"
                    onClick={() => setActivePhotoIndex(idx)}
                    className={`group relative aspect-video rounded-md overflow-hidden border transition cursor-pointer bg-stone-100 ${
                      activePhotoIndex === idx
                        ? "border-[#345CF4] ring-2 ring-[#345CF4]/30"
                        : "border-stone-200 hover:border-[#345CF4]"
                    }`}
                  >
                    <img
                      src={photo.url}
                      alt={photo.fileName || "Task Photo"}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                      loading="lazy"
                    />
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 flex items-center justify-center transition">
                      <Eye className="w-4 h-4 text-white opacity-0 group-hover:opacity-100 transition" />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </CenteredEvidenceDialog>
  );
}

/**
 * Shared viewport-centered photo preview lightbox rendered via portal above all ERP chrome.
 * Supports Escape / Arrow navigation, backdrop click, top-right Close (X), and scroll-lock.
 */
export function ImagePreviewLightbox({
  lightboxState,
  onClose,
  onPrev,
  onNext,
}: {
  lightboxState: { urls: string[]; index: number; details?: ImagePreviewDetails[] } | null;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const sourceKey = lightboxState?.urls.join("\u0001") ?? "";

  useEffect(() => {
    if (lightboxState?.urls.length) setActiveIndex(lightboxState.index);
  }, [sourceKey]);

  useEffect(() => {
    if (!lightboxState || lightboxState.urls.length < 2) return;
    const previousIndex = (activeIndex - 1 + lightboxState.urls.length) % lightboxState.urls.length;
    const nextIndex = (activeIndex + 1) % lightboxState.urls.length;
    [lightboxState.urls[previousIndex], lightboxState.urls[nextIndex]].forEach((url) => {
      if (!url) return;
      const image = new Image();
      image.src = url;
    });
  }, [lightboxState?.urls, activeIndex]);

  const goPrevious = () => {
    if (!lightboxState || activeIndex === 0) return;
    setActiveIndex((current) => current - 1);
    onPrev();
  };

  const goNext = () => {
    if (!lightboxState || activeIndex >= lightboxState.urls.length - 1) return;
    setActiveIndex((current) => current + 1);
    onNext();
  };

  useEffect(() => {
    if (!lightboxState || lightboxState.urls.length === 0) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft" && lightboxState.urls.length > 1) {
        e.preventDefault();
        goPrevious();
      } else if (e.key === "ArrowRight" && lightboxState.urls.length > 1) {
        e.preventDefault();
        goNext();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [lightboxState, onClose, goPrevious, goNext]);

  if (!lightboxState || lightboxState.urls.length === 0) return null;
  const activeDetails = lightboxState.details?.[activeIndex];

  return createPortal(
    <div
      className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 select-none"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Image Preview Lightbox"
    >
      <div
        className="relative flex w-[90vw] max-w-[1000px] max-h-[90vh] flex-col items-center rounded-xl border border-white/15 bg-stone-950 p-2 shadow-2xl sm:p-3"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="absolute -top-3 -right-3 z-30 w-8 h-8 rounded-full bg-white text-stone-900 hover:bg-stone-100 shadow-lg border border-stone-200 flex items-center justify-center transition cursor-pointer"
          aria-label="Close preview (Esc)"
          title="Close preview (Esc)"
        >
          <X className="w-4 h-4" />
        </button>
        <a href={lightboxState.urls[activeIndex]} download={activeDetails?.fileName || undefined} className="absolute right-10 -top-3 z-30 inline-flex h-8 items-center rounded-full bg-white px-3 text-xs font-semibold text-stone-800 shadow-lg" onClick={(e) => e.stopPropagation()}>Download</a>

        <div className="relative flex h-[min(62vh,520px)] w-full items-center justify-center overflow-hidden rounded-lg sm:h-[min(68vh,680px)]">
          {lightboxState.urls.length > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                goPrevious();
              }}
              disabled={activeIndex === 0}
              className="absolute left-2 top-1/2 -translate-y-1/2 z-20 p-2 rounded-full bg-black/65 hover:bg-black/85 text-white border border-white/20 shadow-md transition cursor-pointer"
              aria-label="Previous image (Left arrow)"
              title="Previous image (Left arrow)"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}

          <div
            className="flex h-full w-full transition-transform duration-300 ease-in-out motion-reduce:transition-none"
            style={{ transform: `translateX(-${activeIndex * 100}%)` }}
          >
            {lightboxState.urls.map((url, index) => (
              <div key={`${url}-${index}`} className="flex h-full w-full shrink-0 items-center justify-center">
                {lightboxState.details?.[index]?.contentType === "application/pdf" || /\.pdf$/i.test(lightboxState.details?.[index]?.fileName || "") ? <iframe title={lightboxState.details?.[index]?.fileName || `PDF preview ${index + 1}`} src={url} className="h-full w-full rounded-lg bg-white" /> : /\.(docx?)$/i.test(lightboxState.details?.[index]?.fileName || "") || /wordprocessingml|msword/i.test(lightboxState.details?.[index]?.contentType || "") ? <div className="flex h-full w-full flex-col items-center justify-center gap-3 rounded-lg bg-white text-stone-600"><FileText className="h-14 w-14 text-[#345CF4]" /><span className="text-sm font-semibold">Word document</span><span className="text-xs text-stone-500">Use Download to open this file.</span></div> : <img src={url} alt={`Photo preview ${index + 1}`} className="h-full w-full object-contain" />}
              </div>
            ))}
          </div>

          {lightboxState.urls.length > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                goNext();
              }}
              disabled={activeIndex === lightboxState.urls.length - 1}
              className="absolute right-2 top-1/2 -translate-y-1/2 z-20 p-2 rounded-full bg-black/65 hover:bg-black/85 text-white border border-white/20 shadow-md transition cursor-pointer"
              aria-label="Next image (Right arrow)"
              title="Next image (Right arrow)"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          )}
        </div>

        {activeDetails && (activeDetails.activityName || activeDetails.description || activeDetails.uploadedAt) && (
          <div className="mt-2 w-full max-w-[min(100%,38rem)] rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-left text-xs text-stone-200 sm:px-3.5">
            {activeDetails.activityName && <p className="font-semibold text-white">{activeDetails.activityName}</p>}
            {activeDetails.description && <p className="mt-0.5 break-words leading-5 text-stone-300">{activeDetails.description}</p>}
            {activeDetails.uploadedAt && <p className="mt-1 text-[11px] text-stone-400">Uploaded {formatDateTime(activeDetails.uploadedAt)}</p>}
          </div>
        )}

        {lightboxState.urls.length > 1 && (
          <div className="mt-2 px-2.5 py-0.5 rounded-full bg-white/10 text-stone-200 text-xs font-medium">
            {activeIndex + 1} / {lightboxState.urls.length}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
