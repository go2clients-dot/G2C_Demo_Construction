import { useState, useRef, type ChangeEvent } from "react";
import { Camera, Trash2, Loader2, AlertCircle } from "lucide-react";
import { Button, Dialog } from "./ui";
import { prepareImageForUpload, IMAGE_PRESETS } from "../lib/imageOptimization";
import { api } from "../lib/api";

export interface ProfilePhotoUploadProps {
  currentAvatarUrl?: string | null;
  displayName: string;
  onPhotoUpdated: (newAvatarUrl: string | null) => void;
  className?: string;
  targetUserId?: string;
  size?: "sm" | "md" | "lg";
  compact?: boolean;
  desktopVertical?: boolean;
  desktopSubtitle?: string;
}

export function ProfilePhotoUpload({
  currentAvatarUrl,
  displayName,
  onPhotoUpdated,
  className = "",
  targetUserId,
  size = "md",
  compact = false,
  desktopVertical = false,
  desktopSubtitle,
}: ProfilePhotoUploadProps) {
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showConfirmRemove, setShowConfirmRemove] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [imageError, setImageError] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const getInitials = (name: string) => {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "U";
    if (parts.length === 1) return (parts[0]?.[0] || "U").toUpperCase();
    return ((parts[0]?.[0] || "") + (parts[parts.length - 1]?.[0] || "")).toUpperCase();
  };

  const avatarSizeClass =
    size === "sm" ? "h-16 w-16 text-lg" : size === "lg" ? "h-28 w-28 text-3xl" : "h-20 w-20 text-xl";

  const hasPhoto = Boolean(currentAvatarUrl && !imageError);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setError(null);
    setIsUploading(true);

    try {
      // 1. Client-side WebP optimization (resizes to 512x512, crops square, converts to WebP)
      const uploadFile = await prepareImageForUpload(file, IMAGE_PRESETS.PROFILE_PHOTO);

      // 2. Upload to backend
      const formData = new FormData();
      formData.append("file", uploadFile);

      const endpoint = targetUserId ? `/users/${targetUserId}/avatar` : `/auth/profile/photo`;

      const response = await api<{ success: boolean; avatarUrl: string }>(endpoint, {
        method: "POST",
        body: formData,
      });

      setImageError(false);
      onPhotoUpdated(response.avatarUrl);
    } catch (err) {
      console.error("Profile photo upload failed:", err);
      setError(err instanceof Error ? err.message : "Failed to upload profile photo");
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleRemovePhoto = async () => {
    setError(null);
    setIsRemoving(true);

    try {
      const endpoint = targetUserId ? `/users/${targetUserId}/avatar` : `/auth/profile/photo`;
      await api(endpoint, {
        method: "DELETE",
      });

      setImageError(false);
      setShowConfirmRemove(false);
      onPhotoUpdated(null);
    } catch (err) {
      console.error("Profile photo removal failed:", err);
      setError(err instanceof Error ? err.message : "Failed to remove profile photo");
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <div className={`space-y-3 ${className}`}>
      <div className={`flex flex-row items-center gap-3 ${desktopVertical ? "lg:flex-col lg:justify-center" : ""}`}>
        {/* Circular Avatar Preview Container */}
        <div className="relative group shrink-0">
          <div
            className={`relative overflow-hidden flex items-center justify-center font-bold select-none transition-all duration-200 ${compact ? "rounded-xl border border-blue-100 bg-blue-100 text-[#345CF4] shadow-none lg:rounded-full lg:border-2 lg:border-stone-200 lg:bg-stone-100 lg:text-stone-700 lg:shadow-sm" : "rounded-full border-2 border-stone-200 bg-stone-100 text-stone-700 shadow-sm"} ${avatarSizeClass}`}
          >
            {hasPhoto ? (
              <img
                src={currentAvatarUrl!}
                alt={displayName}
                className="h-full w-full object-cover"
                onError={() => setImageError(true)}
              />
            ) : (
              <span>{getInitials(displayName)}</span>
            )}

            {/* Hover overlay button to trigger file picker */}
            <button
              type="button"
              disabled={isUploading}
              onClick={() => fileInputRef.current?.click()}
              className="absolute inset-0 bg-stone-900/40 text-white opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center text-[10px] font-medium"
              title="Click to change photo"
            >
              <Camera size={size === "sm" ? 14 : 18} />
              <span className="mt-0.5">Change</span>
            </button>

            {/* Uploading Spinner Overlay */}
            {isUploading && (
              <div className="absolute inset-0 bg-stone-900/60 text-white flex flex-col items-center justify-center z-10">
                <Loader2 size={20} className="animate-spin text-amber-400" />
                <span className="text-[9px] mt-1 font-medium">Saving...</span>
              </div>
            )}
          </div>
        </div>

        {desktopVertical && (
          <div className="hidden text-center lg:block">
            <p className="break-words text-sm font-semibold text-stone-900">{displayName}</p>
            {desktopSubtitle && <p className="mt-0.5 break-words text-xs text-stone-500">{desktopSubtitle}</p>}
          </div>
        )}

        {/* Action Controls & Description */}
        <div className={`min-w-0 flex-1 space-y-1 ${desktopVertical ? "lg:w-full lg:text-center" : ""}`}>
          <div className={`flex flex-wrap items-center gap-2 ${desktopVertical ? "lg:flex-nowrap lg:justify-center" : ""}`}>
            <Button
              type="button"
              variant="secondary"
              disabled={isUploading || isRemoving}
              onClick={() => fileInputRef.current?.click()}
              className="h-9 whitespace-nowrap px-3 text-xs font-medium gap-1.5"
            >
              {isUploading ? (
                <>
                  <Loader2 size={13} className="animate-spin" /> Uploading...
                </>
              ) : hasPhoto ? (
                <>
                  <Camera size={13} /> Change photo
                </>
              ) : (
                <>
                  <Camera size={13} /> Change photo
                </>
              )}
            </Button>

            {hasPhoto && (
              <Button
                type="button"
                variant="secondary"
                disabled={isUploading || isRemoving}
                onClick={() => setShowConfirmRemove(true)}
                className="h-8 text-xs font-medium text-red-600 hover:text-red-700 hover:bg-red-50 border-red-200 gap-1.5"
              >
                <Trash2 size={13} /> Remove
              </Button>
            )}
          </div>

          <p className={`text-[11px] text-stone-500 leading-tight ${desktopVertical ? "lg:text-center" : ""}`}>
            {compact ? "JPG, PNG, WebP or HEIC · optimized automatically" : "Accepts JPG, PNG, WebP, AVIF, HEIC. Automatically optimized to WebP (512×512 max)."}
          </p>
        </div>

        {/* Hidden native file input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,.heic,.heif,.bmp,.tif,.tiff"
          onChange={handleFileChange}
          className="hidden"
          aria-label="Upload profile photo"
        />
      </div>

      {/* Error notification */}
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 flex items-start gap-2">
          <AlertCircle size={14} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Confirmation Dialog for Removal */}
      <Dialog
        open={showConfirmRemove}
        onClose={() => setShowConfirmRemove(false)}
        title="Remove Profile Photo"
      >
        <div className="space-y-4">
          <p className="text-sm text-stone-600">
            Are you sure you want to remove your profile photo? Your account will revert to displaying your default initials avatar.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowConfirmRemove(false)}
              disabled={isRemoving}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleRemovePhoto}
              disabled={isRemoving}
              className="bg-red-600 text-white hover:bg-red-700"
            >
              {isRemoving ? (
                <>
                  <Loader2 size={14} className="animate-spin" /> Removing...
                </>
              ) : (
                "Remove Photo"
              )}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
