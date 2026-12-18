import { ApiError } from "./http";

export const DEFAULT_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export type UploadKind = "static-image" | "animated-image" | "document";

export interface ValidatedUpload {
  buffer: ArrayBuffer;
  kind: UploadKind;
  extension: string;
  contentType: string;
}

const MIME_BY_EXTENSION: Record<string, string[]> = {
  jpg: ["image/jpeg"], jpeg: ["image/jpeg"], png: ["image/png"], webp: ["image/webp"],
  heic: ["image/heic", "image/heif"], heif: ["image/heif", "image/heic"], gif: ["image/gif"],
  bmp: ["image/bmp", "image/x-ms-bmp"], tif: ["image/tiff"], tiff: ["image/tiff"], avif: ["image/avif"],
  pdf: ["application/pdf"], doc: ["application/msword", "application/octet-stream"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip"],
  txt: ["text/plain"], rtf: ["application/rtf", "text/rtf"], odt: ["application/vnd.oasis.opendocument.text", "application/zip"],
  xls: ["application/vnd.ms-excel", "application/octet-stream"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/zip"],
  csv: ["text/csv", "text/plain", "application/csv"], ods: ["application/vnd.oasis.opendocument.spreadsheet", "application/zip"],
  ppt: ["application/vnd.ms-powerpoint", "application/octet-stream"],
  pptx: ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/zip"],
  odp: ["application/vnd.oasis.opendocument.presentation", "application/zip"],
};

const STATIC_IMAGES = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "bmp", "tif", "tiff", "avif"]);
const ANIMATED_IMAGES = new Set(["gif"]);
const ZIP_DOCUMENTS = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp"]);
const OLE_DOCUMENTS = new Set(["doc", "xls", "ppt"]);
const TEXT_DOCUMENTS = new Set(["txt", "csv"]);

function extensionOf(name: string) {
  return name.split(".").pop()?.trim().toLowerCase() || "";
}

function starts(bytes: Uint8Array, signature: number[]) {
  return signature.every((value, index) => bytes[index] === value);
}

function isIsoBmff(bytes: Uint8Array, brands: string[]) {
  if (bytes.length < 12 || String.fromCharCode(...bytes.slice(4, 8)) !== "ftyp") return false;
  const brand = String.fromCharCode(...bytes.slice(8, 12));
  return brands.includes(brand);
}

function signatureMatches(extension: string, bytes: Uint8Array) {
  if (["jpg", "jpeg"].includes(extension)) return starts(bytes, [0xff, 0xd8, 0xff]);
  if (extension === "png") return starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (extension === "webp") return starts(bytes, [0x52, 0x49, 0x46, 0x46]) && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  if (extension === "gif") return String.fromCharCode(...bytes.slice(0, 6)) === "GIF87a" || String.fromCharCode(...bytes.slice(0, 6)) === "GIF89a";
  if (extension === "bmp") return starts(bytes, [0x42, 0x4d]);
  if (["tif", "tiff"].includes(extension)) return starts(bytes, [0x49, 0x49, 0x2a, 0x00]) || starts(bytes, [0x4d, 0x4d, 0x00, 0x2a]);
  if (["heic", "heif"].includes(extension)) return isIsoBmff(bytes, ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);
  if (extension === "avif") return isIsoBmff(bytes, ["avif", "avis"]);
  if (extension === "pdf") return starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]);
  if (extension === "rtf") return String.fromCharCode(...bytes.slice(0, 5)) === "{\\rtf";
  if (ZIP_DOCUMENTS.has(extension)) return starts(bytes, [0x50, 0x4b, 0x03, 0x04]) || starts(bytes, [0x50, 0x4b, 0x05, 0x06]);
  if (OLE_DOCUMENTS.has(extension)) return starts(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  if (TEXT_DOCUMENTS.has(extension)) return !bytes.slice(0, 4096).some((byte) => byte === 0);
  return false;
}

export async function validateUploadFile(file: File, maxBytes = DEFAULT_MAX_UPLOAD_BYTES): Promise<ValidatedUpload> {
  if (!(file instanceof File) || file.size <= 0) throw new ApiError(422, "EMPTY_FILE", "Please select a non-empty file");
  if (file.size > maxBytes) throw new ApiError(422, "FILE_TOO_LARGE", `Files must be ${Math.round(maxBytes / 1024 / 1024)} MB or smaller`);
  const extension = extensionOf(file.name);
  const allowedMimes = MIME_BY_EXTENSION[extension];
  if (!allowedMimes) throw new ApiError(422, "FILE_NOT_ALLOWED", "Unsupported file type");
  const claimedMime = file.type.toLowerCase().split(";")[0];
  if (claimedMime && claimedMime !== "application/octet-stream" && !allowedMimes.includes(claimedMime)) {
    throw new ApiError(422, "FILE_TYPE_MISMATCH", "The file extension and content type do not match");
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (!signatureMatches(extension, bytes)) throw new ApiError(422, "INVALID_FILE_SIGNATURE", "The file contents do not match its extension");
  const kind: UploadKind = STATIC_IMAGES.has(extension) ? "static-image" : ANIMATED_IMAGES.has(extension) ? "animated-image" : "document";
  return { buffer, kind, extension, contentType: allowedMimes[0]! };
}

export function safeStorageSegment(value: string) {
  const safe = value.normalize("NFKC").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 120);
  return safe || crypto.randomUUID();
}
