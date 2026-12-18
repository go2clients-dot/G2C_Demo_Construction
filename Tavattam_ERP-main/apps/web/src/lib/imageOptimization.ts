/**
 * Centralized Client-Side Image Optimization Utility
 * 
 * Automatically crops, resizes, and converts common raster images (JPG, PNG, WebP, AVIF, HEIC)
 * to WebP format before upload to optimize storage, bandwidth, and edge performance.
 */

export interface ImageOptimizationOptions {
  /** Maximum width or height in pixels. Default: 512 for profiles, 1024 for logos, 1920 for site photos */
  maxDimension?: number;
  /** WebP compression quality between 0.1 and 1.0. Default: 0.82 */
  quality?: number;
  /** When true, crops the image from center into a 1:1 square aspect ratio */
  cropSquare?: boolean;
  /** Preserve source pixel dimensions. Recommended for plans and technical evidence. */
  preserveResolution?: boolean;
}

export interface OptimizedImageResult {
  blob: Blob;
  file: File;
  dataUrl: string;
  width: number;
  height: number;
  originalSize: number;
  optimizedSize: number;
  format: "image/webp";
}

/** Standard preset configurations */
export const IMAGE_PRESETS = {
  PROFILE_PHOTO: { maxDimension: 512, quality: 0.85, cropSquare: true },
  COMPANY_LOGO: { maxDimension: 1024, quality: 0.90, cropSquare: false },
  PROJECT_PHOTO: { quality: 0.88, cropSquare: false, preserveResolution: true },
  INSPECTION_EVIDENCE: { quality: 0.88, cropSquare: false, preserveResolution: true },
  MAP_AVATAR: { maxDimension: 512, quality: 0.85, cropSquare: true },
} as const;

export const SUPPORTED_UPLOAD_ACCEPT = ".jpg,.jpeg,.png,.webp,.heic,.heif,.gif,.bmp,.tif,.tiff,.avif,.pdf,.doc,.docx,.txt,.rtf,.odt,.xls,.xlsx,.csv,.ods,.ppt,.pptx,.odp";
export const SUPPORTED_IMAGE_ACCEPT = "image/*,.heic,.heif,.gif,.bmp,.tif,.tiff,.avif";

const ALLOWED_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "avif", "heic", "heif", "gif", "bmp", "tif", "tiff"]);
const ALLOWED_MIME_PREFIXES = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/heic", "image/heif", "image/gif", "image/bmp", "image/x-ms-bmp", "image/tiff"];

/**
 * Validates whether a file is an accepted image format.
 */
export function validateImageFile(file: File): { valid: boolean; error?: string } {
  if (!file) {
    return { valid: false, error: "No file provided" };
  }

  // Reject document and vector formats explicitly to protect them
  if (
    file.type === "application/pdf" ||
    file.type === "image/svg+xml" ||
    file.name.toLowerCase().endsWith(".pdf") ||
    file.name.toLowerCase().endsWith(".svg")
  ) {
    return {
      valid: false,
      error: "Document and vector formats (PDF, SVG) cannot be processed by the image optimizer.",
    };
  }

  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  const mimeType = file.type.toLowerCase();

  const mimeMatch = ALLOWED_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
  const extMatch = ALLOWED_EXTENSIONS.has(ext);

  if (!mimeMatch && !extMatch) {
    return {
      valid: false,
      error: `Unsupported image format "${file.type || ext}". Supported formats: JPG, JPEG, PNG, WebP, HEIC, HEIF, GIF, BMP, TIFF and AVIF.`,
    };
  }

  const maxUploadBytes = 15 * 1024 * 1024; // 15MB client-side input limit
  if (file.size > maxUploadBytes) {
    return {
      valid: false,
      error: "Image file is too large. Please select an image under 15MB.",
    };
  }

  return { valid: true };
}

/**
 * Loads an image from a File or Blob into an HTMLImageElement
 */
function loadImageElement(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to load and decode image content. The file may be corrupted or not a valid image."));
    };
    img.src = url;
  });
}

/**
 * Resizes, crops, and optimizes an image file into a WebP Blob and File
 */
export async function optimizeImageToWebP(
  input: File | Blob,
  options: ImageOptimizationOptions = {}
): Promise<OptimizedImageResult> {
  const originalSize = input.size;
  const fileName = input instanceof File ? input.name : "image.webp";

  // Validate format
  if (input instanceof File) {
    const validation = validateImageFile(input);
    if (!validation.valid) {
      throw new Error(validation.error);
    }
  }

  // Load image element (browsers automatically handle EXIF orientation on modern img elements)
  const img = await loadImageElement(input);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;

  if (srcWidth === 0 || srcHeight === 0) {
    throw new Error("Invalid image dimensions (0x0). The file could not be decoded.");
  }

  const { maxDimension = 512, quality = 0.82, cropSquare = false, preserveResolution = false } = options;

  let sx = 0;
  let sy = 0;
  let sWidth = srcWidth;
  let sHeight = srcHeight;

  if (cropSquare) {
    const minDim = Math.min(srcWidth, srcHeight);
    sx = (srcWidth - minDim) / 2;
    sy = (srcHeight - minDim) / 2;
    sWidth = minDim;
    sHeight = minDim;
  }

  // Calculate target dimensions without upscaling
  let targetWidth = sWidth;
  let targetHeight = sHeight;

  if (!preserveResolution && (targetWidth > maxDimension || targetHeight > maxDimension)) {
    if (targetWidth >= targetHeight) {
      targetHeight = Math.round((targetHeight * maxDimension) / targetWidth);
      targetWidth = maxDimension;
    } else {
      targetWidth = Math.round((targetWidth * maxDimension) / targetHeight);
      targetHeight = maxDimension;
    }
  }

  targetWidth = Math.max(1, Math.round(targetWidth));
  targetHeight = Math.max(1, Math.round(targetHeight));

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to obtain 2D canvas rendering context for image optimization.");
  }

  // Draw smooth scaled image
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, targetWidth, targetHeight);

  // Convert to WebP blob
  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) {
          resolve(result);
        } else {
          // Fallback if browser does not support image/webp export: export png
          canvas.toBlob(
            (fallbackResult) => {
              if (fallbackResult) resolve(fallbackResult);
              else reject(new Error("Canvas failed to export image blob"));
            },
            "image/png"
          );
        }
      },
      "image/webp",
      quality
    );
  });

  const baseName = fileName.replace(/\.[^/.]+$/, "");
  const outputFileName = `${baseName}.webp`;
  const optimizedFile = new File([blob], outputFileName, { type: "image/webp" });
  const dataUrl = canvas.toDataURL("image/webp", quality);

  return {
    blob,
    file: optimizedFile,
    dataUrl,
    width: targetWidth,
    height: targetHeight,
    originalSize,
    optimizedSize: blob.size,
    format: "image/webp",
  };
}

/** Uses browser optimization when available; the backend remains authoritative for formats browsers cannot decode. */
export async function prepareImageForUpload(file: File, options: ImageOptimizationOptions): Promise<File> {
  const validation = validateImageFile(file);
  if (!validation.valid) throw new Error(validation.error);
  if (file.type === "image/gif" || file.name.toLowerCase().endsWith(".gif")) return file;
  if (file.type === "image/webp" || file.name.toLowerCase().endsWith(".webp")) return file;
  try {
    const optimized = await optimizeImageToWebP(file, options);
    return optimized.file.type === "image/webp" && optimized.optimizedSize < file.size ? optimized.file : file;
  } catch {
    return file;
  }
}

export interface UploadPreparationProgress {
  uploadId?: string;
  phase?: "optimizing" | "uploading" | "complete" | "error";
  completed: number;
  total: number;
  fileName: string;
  originalSize: number;
  uploadSize: number;
}

/** Shared multi-file preparation used by attachment workflows. Documents pass through byte-for-byte. */
export async function prepareFilesForUpload(files: File[], onProgress?: (progress: UploadPreparationProgress) => void) {
  const prepared: File[] = [];
  for (const [index, file] of files.entries()) {
    const validation = validateImageFile(file);
    const upload = validation.valid ? await prepareImageForUpload(file, IMAGE_PRESETS.PROJECT_PHOTO) : file;
    prepared.push(upload);
    onProgress?.({ completed: index + 1, total: files.length, fileName: file.name, originalSize: file.size, uploadSize: upload.size });
  }
  return prepared;
}

export async function prepareFormDataForUpload(form: FormData, uploadId?: string) {
  const entries = Array.from(form.entries());
  const files = entries.filter((entry): entry is [string, File] => entry[1] instanceof File && entry[1].size > 0);
  if (!files.length) return form;
  const prepared = new FormData();
  let completed = 0;
  for (const [name, value] of entries) {
    if (!(value instanceof File) || value.size === 0) {
      prepared.append(name, value);
      continue;
    }
    const [upload] = await prepareFilesForUpload([value]);
    prepared.append(name, upload!, upload!.name);
    completed += 1;
    window.dispatchEvent(new CustomEvent<UploadPreparationProgress>("tavattam:upload-preparation-progress", {
      detail: { uploadId, phase: "optimizing", completed, total: files.length, fileName: value.name, originalSize: value.size, uploadSize: upload!.size },
    }));
  }
  return prepared;
}
