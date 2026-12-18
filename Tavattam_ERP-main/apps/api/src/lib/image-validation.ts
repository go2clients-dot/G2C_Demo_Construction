import { ApiError } from "./http";

export interface ImageValidationResult {
  valid: boolean;
  format?: "webp" | "png" | "jpeg";
  contentType?: string;
  error?: string;
}

/** Maximum file size in bytes: 5 MB */
export const MAX_IMAGE_FILE_SIZE = 5 * 1024 * 1024;

/**
 * Validates the binary header (magic bytes) of an uploaded image file.
 * Rejects executables, scripts, corrupted files, and non-image binaries disguised as images.
 */
export function validateImageMagicBytes(buffer: ArrayBuffer): ImageValidationResult {
  if (!buffer || buffer.byteLength < 12) {
    return { valid: false, error: "Uploaded file is too small or empty to be a valid image" };
  }

  const bytes = new Uint8Array(buffer);

  // 1. WebP: RIFF (bytes 0..3) + file size (4..7) + WEBP (8..11)
  if (
    bytes[0] === 0x52 && // 'R'
    bytes[1] === 0x49 && // 'I'
    bytes[2] === 0x46 && // 'F'
    bytes[3] === 0x46 && // 'F'
    bytes[8] === 0x57 && // 'W'
    bytes[9] === 0x45 && // 'E'
    bytes[10] === 0x42 && // 'B'
    bytes[11] === 0x50 // 'P'
  ) {
    return { valid: true, format: "webp", contentType: "image/webp" };
  }

  // 2. PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { valid: true, format: "png", contentType: "image/png" };
  }

  // 3. JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { valid: true, format: "jpeg", contentType: "image/jpeg" };
  }

  return {
    valid: false,
    error: "File content does not match a supported image format. Supported formats: WebP, PNG, JPEG.",
  };
}

/**
 * Asserts that an uploaded file is valid within limits and has authentic image magic bytes.
 */
export async function assertValidImageUpload(
  file: File | Blob,
  maxBytes = MAX_IMAGE_FILE_SIZE
): Promise<{ buffer: ArrayBuffer; format: "webp" | "png" | "jpeg"; contentType: string }> {
  if (!file || file.size === 0) {
    throw new ApiError(422, "EMPTY_FILE", "Please select an image file to upload");
  }

  if (file.size > maxBytes) {
    throw new ApiError(422, "FILE_TOO_LARGE", `Image file size must be under ${Math.round(maxBytes / (1024 * 1024))} MB`);
  }

  const buffer = await file.arrayBuffer();
  const validation = validateImageMagicBytes(buffer);

  if (!validation.valid || !validation.contentType || !validation.format) {
    throw new ApiError(422, "INVALID_IMAGE_FILE", validation.error || "Uploaded file is not a valid image");
  }

  return {
    buffer,
    format: validation.format,
    contentType: validation.contentType,
  };
}
